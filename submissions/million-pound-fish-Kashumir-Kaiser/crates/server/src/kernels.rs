//! Visibility range classification: scalar reference and dispatched x86 SIMD.
pub const LANES: usize = 16;
pub const WIDE_LANES:usize=64;
pub const ENTRY_SQ: f32 = 150.0 * 150.0;

// Bit i denotes lane i; unused tail bits are always zero. Coordinates are
// finite, as guaranteed by authoritative movement. No FMA or fast-math:
// preserve the original two rounded products followed by addition.
#[inline]
pub fn candidate_masks(xs: &[f32], ys: &[f32], px: f32, py: f32, radius_sq: f32) -> (u16, u16) {
    nested_masks(xs,ys,px,py,radius_sq,ENTRY_SQ)
}

#[inline]
fn nested_masks(xs:&[f32],ys:&[f32],px:f32,py:f32,radius_sq:f32,inner_sq:f32)->(u16,u16) {
    debug_assert_eq!(xs.len(), ys.len());
    debug_assert!(xs.len() <= LANES);
    let mut outer = 0u16;
    let mut entry = 0u16;
    for (i, (&x, &y)) in xs.iter().zip(ys).enumerate() {
        let dx = x - px;
        let dy = y - py;
        let d = dx * dx + dy * dy;
        if d <= radius_sq {
            let bit = 1u16 << i;
            outer |= bit;
            if d <= inner_sq { entry |= bit; }
        }
    }
    (outer, entry)
}

// All selection happens outside the hot loop. Auto deliberately starts with
// AVX2, not AVX-512: wider vectors may change the all-core frequency.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Kernel {
    Scalar,
    Avx2,
    Avx2Asm,
    Avx512,
}

impl Kernel {
    fn supported(self) -> bool {
        match self {
            Self::Scalar => true,
            #[cfg(target_arch = "x86_64")]
            Self::Avx2 | Self::Avx2Asm => std::is_x86_feature_detected!("avx2"),
            #[cfg(target_arch = "x86_64")]
            Self::Avx512 => std::is_x86_feature_detected!("avx512f")
                && std::is_x86_feature_detected!("avx2"),
            #[cfg(not(target_arch = "x86_64"))]
            _ => false,
        }
    }

    #[inline]
    fn masks(self, xs: &[f32], ys: &[f32], px: f32, py: f32, radius_sq: f32) -> (u16, u16) {
        // These are also the safety bounds for the native loads below.
        assert_eq!(xs.len(), ys.len());
        assert!(xs.len() <= LANES);
        #[cfg(target_arch = "x86_64")]
        {
            // Only the validated dispatch type can call a feature-specific
            // function. Tests and benchmarks use select() too.
            if self == Self::Avx512 && xs.len() >= 8 {
                // SAFETY: AVX-512F detected. Masked loads access only
                // the valid lanes; 8..16 readable floats in each slice.
                return unsafe { x86::mask512(xs.as_ptr(), ys.as_ptr(), xs.len(), px, py, radius_sq) };
            }
            if self != Self::Scalar && xs.len() >= 8 {
                // SAFETY: AVX2 detected. Only complete 8-lane blocks are
                // read; the remainder uses the independent scalar path.
                let n = xs.len() & !7;
                let mut out=if self==Self::Avx2Asm {
                    unsafe {x86::mask256_asm(xs.as_ptr(),ys.as_ptr(),n,px,py,radius_sq)}
                }else{
                    unsafe {x86::mask256(xs.as_ptr(),ys.as_ptr(),n,px,py,radius_sq)}
                };
                if n < xs.len() {
                    let (a,b) = candidate_masks(&xs[n..],&ys[n..],px,py,radius_sq);
                    out.0 |= a << n;
                    out.1 |= b << n;
                }
                return out;
            }
        }
        candidate_masks(xs, ys, px, py, radius_sq)
    }
}

// Keep construction of a feature-specific kernel private. A caller cannot
// bypass the runtime feature check by constructing a public enum variant.
#[derive(Clone, Copy, Debug)]
pub struct Dispatch(Kernel);
impl Dispatch {
    pub fn select(request: &str) -> Result<Self, String> {
        let k = match request {
            "auto" => if Kernel::Avx2.supported() { Kernel::Avx2 } else { Kernel::Scalar },
            "scalar" => Kernel::Scalar,
            "avx2" => Kernel::Avx2,
            "avx2-asm" => Kernel::Avx2Asm,
            "avx512" => Kernel::Avx512,
            _ => return Err(format!("unknown TIDE_AOI={request}; use auto, scalar, avx2, avx2-asm or avx512")),
        };
        if !k.supported() { return Err(format!("TIDE_AOI={request} is not supported by this CPU/OS")); }
        Ok(Self(k))
    }

    #[inline]
    pub fn masks(self, xs: &[f32], ys: &[f32], px: f32, py: f32, radius_sq: f32) -> (u16, u16) {
        self.0.masks(xs, ys, px, py, radius_sq)
    }

    // Wider contiguous ranges share feature dispatch and broadcasts.
    // The mask ABI is independent of the membership block boundaries.
    #[inline]
    pub fn masks_wide(self,xs:&[f32],ys:&[f32],px:f32,py:f32,r2:f32)->(u64,u64) {
        self.nested_wide(xs,ys,px,py,r2,ENTRY_SQ)
    }

    // A full survey needs both the exact selection and its near subset.
    // Reuse the two rounded squares for both masks, including SIMD tails.
    #[inline]
    pub(crate) fn nested_wide(self,xs:&[f32],ys:&[f32],px:f32,py:f32,r2:f32,inner:f32)->(u64,u64) {
        assert_eq!(xs.len(),ys.len());
        assert!(xs.len()<=WIDE_LANES);
        let n=xs.len();
        #[cfg(target_arch="x86_64")]
        {
            if self.0==Kernel::Avx512&&n>=8 {
                // SAFETY: Dispatch checked AVX512F and AVX2. The native
                // loop loads only complete or explicitly masked vectors.
                return unsafe{x86::wide512(xs,ys,px,py,r2,inner)};
            }
            if self.0!=Kernel::Scalar&&n>=8 {
                // SAFETY: runtime AVX2 feature check and slice bounds.
                return unsafe{x86::wide256(xs,ys,px,py,r2,inner,self.0==Kernel::Avx2Asm)};
            }
        }
        let mut masks=(0u64,0u64);
        for (i,(x,y)) in xs.chunks(LANES).zip(ys.chunks(LANES)).enumerate(){
            let (a,b)=nested_masks(x,y,px,py,r2,inner);
            masks.0|=(a as u64)<<(i*LANES);
            masks.1|=(b as u64)<<(i*LANES);
        }
        masks
    }

    pub fn name(self) -> &'static str {
        match self.0 { Kernel::Scalar => "scalar", Kernel::Avx2 => "avx2", Kernel::Avx2Asm=>"avx2-asm", Kernel::Avx512 => "avx512" }
    }
}

impl Default for Dispatch {
    fn default() -> Self {
        let requested = std::env::var("TIDE_AOI").unwrap_or_else(|_| "auto".into());
        Self::select(&requested).unwrap_or_else(|e| panic!("{e}"))
    }
}

#[cfg(target_arch = "x86_64")]
mod x86 {
    use super::{ENTRY_SQ,nested_masks};
    use std::arch::x86_64::*;

    // The near radius is a subset of the entry radius. In this case the
    // outer mask *is* the entry mask; skip the redundant comparison.
    #[inline]
    #[target_feature(enable = "avx2")]
    unsafe fn mask8<const ONE: bool>(
        xs: *const f32, ys: *const f32, px: __m256, py: __m256,
        r2: __m256, entry2: __m256,
    ) -> (u16,u16) {
        let dx = _mm256_sub_ps(_mm256_loadu_ps(xs),px);
        let dy = _mm256_sub_ps(_mm256_loadu_ps(ys),py);
        let d = _mm256_add_ps(_mm256_mul_ps(dx,dx),_mm256_mul_ps(dy,dy));
        let outer = _mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d,r2)) as u16;
        let entry = if ONE { outer } else {
            (_mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d,entry2)) as u16) & outer
        };
        (outer,entry)
    }

    #[inline]
    #[target_feature(enable = "avx2")]
    unsafe fn mask256_inner<const ONE: bool>(
        xs: *const f32, ys: *const f32, n: usize, px: f32, py: f32, r2: f32,
    ) -> (u16,u16) {
        // Broadcast once for both complete vectors. Preserve the exact
        // two products and addition (no FMA/reciprocal approximations).
        let px = _mm256_set1_ps(px);
        let py = _mm256_set1_ps(py);
        let r2 = _mm256_set1_ps(r2);
        let entry2 = _mm256_set1_ps(ENTRY_SQ);
        let (a,b) = mask8::<ONE>(xs,ys,px,py,r2,entry2);
        if n == 16 {
            let (c,d) = mask8::<ONE>(xs.add(8),ys.add(8),px,py,r2,entry2);
            (a | (c << 8),b | (d << 8))
        } else { (a,b) }
    }

    #[target_feature(enable = "avx2")]
    pub unsafe fn mask256(
        xs: *const f32, ys: *const f32, n: usize, px: f32, py: f32, r2: f32,
    ) -> (u16,u16) {
        debug_assert!(n == 8 || n == 16);
        if r2 <= ENTRY_SQ {
            mask256_inner::<true>(xs,ys,n,px,py,r2)
        } else {
            mask256_inner::<false>(xs,ys,n,px,py,r2)
        }
    }

    // Hand-scheduled native alternative. Full 16-lane blocks interleave
    // independent x/y chains across both YMM vectors. The explicit
    // compare uses the same ordered <= predicate (0x12) as intrinsics.
    // No load beyond the provided complete vector(s), no FMA, no
    // approximate arithmetic, no assumptions about cache alignment.
    #[target_feature(enable="avx2")]
    pub unsafe fn mask256_asm(xs:*const f32,ys:*const f32,n:usize,
                              px:f32,py:f32,r2:f32)->(u16,u16) {
        debug_assert!(n==8||n==16);
        let px=_mm256_set1_ps(px);
        let py=_mm256_set1_ps(py);
        let r=_mm256_set1_ps(r2);
        let e=_mm256_set1_ps(ENTRY_SQ);
        if r2<=ENTRY_SQ {asm_vectors::<true>(xs,ys,n,px,py,r,e)}
        else{asm_vectors::<false>(xs,ys,n,px,py,r,e)}
    }

    #[inline]
    #[target_feature(enable="avx2")]
    unsafe fn asm_vectors<const ONE:bool>(xs:*const f32,ys:*const f32,n:usize,
        px:__m256,py:__m256,r:__m256,e:__m256)->(u16,u16) {
        use std::arch::asm;
        debug_assert!(n==8||n==16);
        let (a,b): (u32,u32);
        if n==16 {
            let (c,d):(u32,u32);
            // SAFETY: n==16, so both full vectors at byte offsets 0
            // and 32 are in bounds. Outputs are registers, and input
            // vectors cannot alias the early-clobber scratch registers.
            if ONE {
                asm!(
                    "vmovups {x0}, [{xs}]",
                    "vmovups {y0}, [{ys}]",
                    "vmovups {x1}, [{xs}+32]",
                    "vmovups {y1}, [{ys}+32]",
                    "vsubps {x0}, {x0}, {px}",
                    "vsubps {y0}, {y0}, {py}",
                    "vsubps {x1}, {x1}, {px}",
                    "vsubps {y1}, {y1}, {py}",
                    "vmulps {x0}, {x0}, {x0}",
                    "vmulps {y0}, {y0}, {y0}",
                    "vmulps {x1}, {x1}, {x1}",
                    "vmulps {y1}, {y1}, {y1}",
                    "vaddps {x0}, {x0}, {y0}",
                    "vaddps {x1}, {x1}, {y1}",
                    "vcmpps {x0}, {x0}, {r}, 18",
                    "vcmpps {x1}, {x1}, {r}, 18",
                    "vmovmskps {a:e}, {x0}",
                    "vmovmskps {c:e}, {x1}",
                    xs=in(reg)xs,ys=in(reg)ys,px=in(ymm_reg)px,py=in(ymm_reg)py,r=in(ymm_reg)r,
                    x0=out(ymm_reg)_,y0=out(ymm_reg)_,x1=out(ymm_reg)_,y1=out(ymm_reg)_,
                    a=lateout(reg)a,c=lateout(reg)c,
                    options(nostack,readonly),
                );
                let mask=(a|(c<<8)) as u16;
                return (mask,mask);
            }
            asm!(
                "vmovups {x0}, [{xs}]",
                "vmovups {y0}, [{ys}]",
                "vmovups {x1}, [{xs}+32]",
                "vmovups {y1}, [{ys}+32]",
                "vsubps {x0}, {x0}, {px}",
                "vsubps {y0}, {y0}, {py}",
                "vsubps {x1}, {x1}, {px}",
                "vsubps {y1}, {y1}, {py}",
                "vmulps {x0}, {x0}, {x0}",
                "vmulps {y0}, {y0}, {y0}",
                "vmulps {x1}, {x1}, {x1}",
                "vmulps {y1}, {y1}, {y1}",
                "vaddps {x0}, {x0}, {y0}",
                "vaddps {x1}, {x1}, {y1}",
                "vcmpps {y0}, {x0}, {r}, 18",
                "vcmpps {y1}, {x1}, {r}, 18",
                "vcmpps {x0}, {x0}, {e}, 18",
                "vcmpps {x1}, {x1}, {e}, 18",
                "vmovmskps {a:e}, {y0}",
                "vmovmskps {c:e}, {y1}",
                "vmovmskps {b:e}, {x0}",
                "vmovmskps {d:e}, {x1}",
                xs=in(reg)xs,ys=in(reg)ys,px=in(ymm_reg)px,py=in(ymm_reg)py,
                r=in(ymm_reg)r,e=in(ymm_reg)e,
                x0=out(ymm_reg)_,y0=out(ymm_reg)_,x1=out(ymm_reg)_,y1=out(ymm_reg)_,
                a=lateout(reg)a,b=lateout(reg)b,c=lateout(reg)c,d=lateout(reg)d,
                options(nostack,readonly),
            );
            let outer=(a|(c<<8)) as u16;
            return (outer,((b|(d<<8)) as u16)&outer);
        }
        // Eight-lane path. Scalar dispatch handles all incomplete tails.
        // For the near radius the second comparison is omitted entirely.
        if ONE {
            asm!(
                "vmovups {x}, [{xs}]",
                "vmovups {y}, [{ys}]",
                "vsubps {x}, {x}, {px}",
                "vsubps {y}, {y}, {py}",
                "vmulps {x}, {x}, {x}",
                "vmulps {y}, {y}, {y}",
                "vaddps {x}, {x}, {y}",
                "vcmpps {x}, {x}, {r}, 18",
                "vmovmskps {a:e}, {x}",
                xs=in(reg)xs,ys=in(reg)ys,px=in(ymm_reg)px,py=in(ymm_reg)py,r=in(ymm_reg)r,
                x=out(ymm_reg)_,y=out(ymm_reg)_,a=lateout(reg)a,
                options(nostack,readonly),
            );
            return (a as u16,a as u16);
        }
        asm!(
            "vmovups {x}, [{xs}]",
            "vmovups {y}, [{ys}]",
            "vsubps {x}, {x}, {px}",
            "vsubps {y}, {y}, {py}",
            "vmulps {x}, {x}, {x}",
            "vmulps {y}, {y}, {y}",
            "vaddps {x}, {x}, {y}",
            "vcmpps {y}, {x}, {r}, 18",
            "vcmpps {x}, {x}, {e}, 18",
            "vmovmskps {a:e}, {y}",
            "vmovmskps {b:e}, {x}",
            xs=in(reg)xs,ys=in(reg)ys,px=in(ymm_reg)px,py=in(ymm_reg)py,r=in(ymm_reg)r,e=in(ymm_reg)e,
            x=out(ymm_reg)_,y=out(ymm_reg)_,a=lateout(reg)a,b=lateout(reg)b,
            options(nostack,readonly),
        );
        (a as u16,(b&a) as u16)
    }

    // Same arithmetic as mask8/mask256, but coordinate and radius
    // broadcasts are loop invariants rather than per-membership-block.
    #[target_feature(enable="avx2")]
    pub unsafe fn wide256(xs:&[f32],ys:&[f32],px:f32,py:f32,r2:f32,inner:f32,assembly:bool)->(u64,u64) {
        if r2<=inner {
            if assembly{wide256_inner::<true,true>(xs,ys,px,py,r2,inner)}
            else{wide256_inner::<true,false>(xs,ys,px,py,r2,inner)}
        }else if assembly{wide256_inner::<false,true>(xs,ys,px,py,r2,inner)}
        else{wide256_inner::<false,false>(xs,ys,px,py,r2,inner)}
    }
    #[inline]
    #[target_feature(enable="avx2")]
    unsafe fn wide256_inner<const ONE:bool,const ASM:bool>(
        xs:&[f32],ys:&[f32],px:f32,py:f32,r2:f32,inner:f32
    )->(u64,u64) {
        let vx=_mm256_set1_ps(px);let vy=_mm256_set1_ps(py);
        let r=_mm256_set1_ps(r2);let e=_mm256_set1_ps(inner);
        let mut outer=0u64;let mut entry=0u64;let mut i=0;
        while xs.len()-i>=16 {
            let (a,b)=if ASM {
                asm_vectors::<ONE>(xs.as_ptr().add(i),ys.as_ptr().add(i),16,vx,vy,r,e)
            }else{
                let (a,b)=mask8::<ONE>(xs.as_ptr().add(i),ys.as_ptr().add(i),vx,vy,r,e);
                let (c,d)=mask8::<ONE>(xs.as_ptr().add(i+8),ys.as_ptr().add(i+8),vx,vy,r,e);
                (a|(c<<8),b|(d<<8))
            };
            outer|=(a as u64)<<i;entry|=(b as u64)<<i;i+=16;
        }
        if xs.len()-i>=8 {
            let (a,b)=if ASM {asm_vectors::<ONE>(xs.as_ptr().add(i),ys.as_ptr().add(i),8,vx,vy,r,e)}
                else{mask8::<ONE>(xs.as_ptr().add(i),ys.as_ptr().add(i),vx,vy,r,e)};
            outer|=(a as u64)<<i;entry|=(b as u64)<<i;i+=8;
        }
        // No shift by 64 and no load beyond the actual readable slice.
        if i<xs.len(){
            let (a,b)=nested_masks(&xs[i..],&ys[i..],px,py,r2,inner);
            outer|=(a as u64)<<i;entry|=(b as u64)<<i;
        }
        (outer,entry)
    }

    #[target_feature(enable="avx512f")]
    pub unsafe fn wide512(xs:&[f32],ys:&[f32],px:f32,py:f32,r2:f32,inner:f32)->(u64,u64) {
        if r2<=inner{wide512_inner::<true>(xs,ys,px,py,r2,inner)}
        else{wide512_inner::<false>(xs,ys,px,py,r2,inner)}
    }
    #[inline]
    #[target_feature(enable="avx512f")]
    unsafe fn wide512_inner<const ONE:bool>(xs:&[f32],ys:&[f32],px:f32,py:f32,r2:f32,inner:f32)->(u64,u64) {
        let vx=_mm512_set1_ps(px);let vy=_mm512_set1_ps(py);
        let r=_mm512_set1_ps(r2);let e=_mm512_set1_ps(inner);
        let mut masks=(0u64,0u64);
        let mut i=0;
        while xs.len()-i>=16 {
            let dx=_mm512_sub_ps(_mm512_loadu_ps(xs.as_ptr().add(i)),vx);
            let dy=_mm512_sub_ps(_mm512_loadu_ps(ys.as_ptr().add(i)),vy);
            let d=_mm512_add_ps(_mm512_mul_ps(dx,dx),_mm512_mul_ps(dy,dy));
            let a=_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d,r);
            let b=if ONE{a}else{_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d,e)&a};
            masks.0|=(a as u64)<<i;masks.1|=(b as u64)<<i;i+=16;
        }
        let tail=xs.len()-i;
        if tail>=8 {
            let valid=u16::MAX>>(16-tail);
            let dx=_mm512_sub_ps(_mm512_maskz_loadu_ps(valid,xs.as_ptr().add(i)),vx);
            let dy=_mm512_sub_ps(_mm512_maskz_loadu_ps(valid,ys.as_ptr().add(i)),vy);
            let d=_mm512_add_ps(_mm512_mul_ps(dx,dx),_mm512_mul_ps(dy,dy));
            let a=_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d,r)&valid;
            let b=if ONE{a}else{_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d,e)&a};
            masks.0|=(a as u64)<<i;masks.1|=(b as u64)<<i;
        }else if tail!=0{
            let (a,b)=nested_masks(&xs[i..],&ys[i..],px,py,r2,inner);
            masks.0|=(a as u64)<<i;masks.1|=(b as u64)<<i;
        }
        masks
    }

    #[target_feature(enable = "avx512f")]
    pub unsafe fn mask512(
        xs: *const f32, ys: *const f32, n: usize, px: f32, py: f32, r2: f32,
    ) -> (u16,u16) {
        debug_assert!((8..=16).contains(&n));
        let valid = u16::MAX >> (16-n);
        // Masked loads do not read masked-off memory. Full blocks use
        // ordinary unaligned loads. Mask off invalid lanes after compare.
        let (vx,vy) = if n == 16 {
            (_mm512_loadu_ps(xs),_mm512_loadu_ps(ys))
        } else {
            (_mm512_maskz_loadu_ps(valid,xs),_mm512_maskz_loadu_ps(valid,ys))
        };
        let dx = _mm512_sub_ps(vx,_mm512_set1_ps(px));
        let dy = _mm512_sub_ps(vy,_mm512_set1_ps(py));
        let d = _mm512_add_ps(_mm512_mul_ps(dx,dx),_mm512_mul_ps(dy,dy));
        let outer = _mm512_cmp_ps_mask::<_CMP_LE_OQ>(d,_mm512_set1_ps(r2)) & valid;
        let entry = if r2 <= ENTRY_SQ { outer } else {
            _mm512_cmp_ps_mask::<_CMP_LE_OQ>(d,_mm512_set1_ps(ENTRY_SQ)) & outer
        };
        (outer,entry)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wide_masks_match_independent_blocks_at_all_lengths_and_thresholds(){
        let mut rng=tide::rng::SplitMix64(982);
        for name in ["scalar","avx2","avx2-asm","avx512"]{
            let Ok(k)=Dispatch::select(name)else{continue;};
            for n in 0..=WIDE_LANES{
                for case in 0..96 {
                    let px=if case%3==0{0.}else if case%3==1{5000.}else{10000.};
                    let py=px;
                    let xs:Box<[f32]>=(0..n).map(|i|{
                        let d=match i%8{0=>50.,1=>150.,2=>155.,3=>-155.,_=>rng.below(401) as f32-200.};
                        (px+d+(rng.below(9) as f32-4.)/1024.).clamp(0.,10000.)
                    }).collect::<Vec<_>>().into_boxed_slice();
                    let ys:Box<[f32]>=(0..n).map(|i|if i%8<4{py}else{(py+rng.below(401) as f32-200.).clamp(0.,10000.)}).collect::<Vec<_>>().into_boxed_slice();
                    let full=k.masks_wide(&xs,&ys,px,py,ENTRY_SQ).0;
                    let near=k.masks_wide(&xs,&ys,px,py,2500.).0;
                    assert_eq!(k.nested_wide(&xs,&ys,px,py,ENTRY_SQ,2500.),(full,near),
                        "two distances {name} n={n} case={case}");
                    for r2 in [0.,2500.,ENTRY_SQ,f32::from_bits(ENTRY_SQ.to_bits()+1),24025.]{
                        let mut expected=(0u64,0u64);
                        for (i,(x,y)) in xs.chunks(LANES).zip(ys.chunks(LANES)).enumerate(){
                            let (a,b)=candidate_masks(x,y,px,py,r2);
                            expected.0|=(a as u64)<<(i*LANES);expected.1|=(b as u64)<<(i*LANES);
                        }
                        assert_eq!(k.masks_wide(&xs,&ys,px,py,r2),expected,"{name} n={n} case={case} r2={r2}");
                    }
                }
            }
        }
    }

    #[test]
    fn dispatch_boundaries_in_full_and_partial_vectors() {
        let xs = [0., 49.999, 50., 50.001, 149.999, 150., 150.001, 155.,
            155.001, -50., -150., -155., 90., 120., 93., 124.];
        let ys = [0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 120., 90., 124., 93.];
        for name in ["scalar", "avx2", "avx2-asm", "avx512"] {
            let Ok(kernel) = Dispatch::select(name) else { continue };
            for n in 0..=LANES {
                for r2 in [2500., 24025.] {
                    assert_eq!(kernel.masks(&xs[..n], &ys[..n], 0., 0., r2),
                        candidate_masks(&xs[..n], &ys[..n], 0., 0., r2), "{name} n={n}");
                }
            }
        }
        assert!(Dispatch::select("typo").is_err());
    }

    #[test]
    #[ignore = "microbenchmark; run with --ignored --nocapture"]
    fn benchmark_aoi_kernels() {
        use std::{hint::black_box, time::Instant};
        let mut rng = tide::rng::SplitMix64(42);
        let inputs: Vec<_> = (0..8192).map(|j| {
            let mut xs = [0.; LANES];
            let mut ys = [0.; LANES];
            for i in 0..LANES {
                xs[i] = 5000. + (rng.f64() as f32 - 0.5) * 350.;
                ys[i] = 5000. + (rng.f64() as f32 - 0.5) * 350.;
            }
            // Mix full blocks and tails, both radii.
            (xs, ys, if j % 4 == 0 { 1 + j % 15 } else { 16 },
                if j % 3 == 0 { 2500. } else { 24025. })
        }).collect();
        let expected = inputs.iter().map(|(x,y,n,r)| {
            let (a,b) = candidate_masks(&x[..*n], &y[..*n], 5000., 5000., *r);
            a as u64 + ((b as u64) << 16)
        }).sum::<u64>() * 128;
        let count = inputs.iter().map(|v| v.2).sum::<usize>() * 128;
        for name in ["scalar", "avx2", "avx2-asm", "avx512"] {
            let Ok(kernel) = Dispatch::select(name) else { continue };
            for _ in 0..3 {
                let start = Instant::now();
                let mut checksum = 0u64;
                for _ in 0..128 {
                    for (x,y,n,r) in black_box(&inputs) {
                        let (a,b) = kernel.masks(&x[..*n], &y[..*n], 5000., 5000., *r);
                        checksum += a as u64 + ((b as u64) << 16);
                    }
                }
                assert_eq!(black_box(checksum), expected);
                eprintln!("aoi={} candidates={} ns/candidate={:.3}", name, count,
                    start.elapsed().as_secs_f64() * 1e9 / count as f64);
            }
        }
    }

    #[test]
    fn optimized_tail_and_entry_radius_boundaries() {
        for name in ["scalar","avx2","avx2-asm","avx512"] {
            let Ok(kernel) = Dispatch::select(name) else { continue };
            for n in 0..=LANES {
                // Separate exact-size allocations, including partial vectors.
                let xs: Box<[f32]> = (0..n).map(|i| match i % 4 {
                    0 => 50., 1 => 150., 2 => 155., _ => 0.,
                }).collect::<Vec<_>>().into_boxed_slice();
                let ys = vec![0.;n].into_boxed_slice();
                for r2 in [0.,2500.,ENTRY_SQ,f32::from_bits(ENTRY_SQ.to_bits()+1),24025.] {
                    assert_eq!(kernel.masks(&xs,&ys,0.,0.,r2),
                        candidate_masks(&xs,&ys,0.,0.,r2),"{name} n={n} r2={r2}");
                }
            }
        }
    }

    #[test]
    fn inclusive_boundaries_and_partial_vectors() {
        let xs = [0., 49.999, 50., 50.001, 149.999, 150., 150.001, 155., 155.001];
        let ys = [0.; 9];
        assert_eq!(candidate_masks(&xs, &ys, 0., 0., 2500.), (0b111, 0b111));
        assert_eq!(candidate_masks(&xs, &ys, 0., 0., 24025.), (0b11111111, 0b111111));
        assert_eq!(candidate_masks(&[], &[], 0., 0., 24025.), (0, 0));
        assert_eq!(candidate_masks(&[90., 120.], &[120., 90.], 0., 0., 24025.), (3, 3));
    }
    #[test]
    fn scalar_masks_match_original_arithmetic() {
        let variants: Vec<_> = ["scalar", "avx2", "avx2-asm", "avx512"].into_iter()
            .filter_map(|name| Dispatch::select(name).ok()).collect();
        let mut rng = tide::rng::SplitMix64(42);
        for n in 0..=LANES {
            for _ in 0..1000 {
                let px = rng.f64() as f32 * 10000.;
                let py = rng.f64() as f32 * 10000.;
                let mut xs = [0.; LANES];
                let mut ys = [0.; LANES];
                for i in 0..n {
                    xs[i] = (px + (rng.f64() as f32 - 0.5) * 400.).clamp(0., 10000.);
                    ys[i] = (py + (rng.f64() as f32 - 0.5) * 400.).clamp(0., 10000.);
                }
                for radius in [50f32, 155.] {
                    let (outer, entry) = candidate_masks(&xs[..n], &ys[..n], px, py, radius * radius);
                    let mut want = (0u16, 0u16);
                    for i in 0..n {
                        let d = (xs[i] - px).powi(2) + (ys[i] - py).powi(2);
                        if d <= radius * radius {
                            want.0 |= 1 << i;
                            if d <= ENTRY_SQ { want.1 |= 1 << i; }
                        }
                    }
                    assert_eq!((outer, entry), want);
                    for kernel in &variants {
                        assert_eq!(kernel.masks(&xs[..n], &ys[..n], px, py, radius * radius),
                            want, "{} n={n} radius={radius}", kernel.name());
                    }
                }
            }
        }
    }
}
