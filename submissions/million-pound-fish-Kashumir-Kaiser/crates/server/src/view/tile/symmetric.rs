//! Optional reciprocal mixed-tile geometry. Evaluate a rectangular
//! pair once with the exact SIMD kernel; transpose its two mask planes
//! into the reverse direction. Only equal-radius reciprocal mixed pairs
//! qualify. Membership, INFO, departures and packet order remain local.
use super::*;

const MIN_SIDE:usize=8;
const MAX_TESTS:usize=524_288;
const MAX_WORDS:usize=262_144; // 4 MiB of packed geometry.

#[derive(Clone,Copy,Default)]
pub(super) struct MaskWord{outer:u64,entry:u64}
#[derive(Clone,Copy)]
struct Matrix{start:usize,stride:usize,viewer_start:usize,viewer_end:usize}

#[derive(Default)]
pub(super) struct SymCache{
    refs:Vec<[u32;PHASES]>,
    matrices:Vec<Matrix>,
    words:Vec<MaskWord>,
}
impl SymCache{
    pub(super) fn clear(&mut self){
        self.refs.clear();self.matrices.clear();self.words.clear();
    }
    #[cfg(test)]
    pub(super) fn count(&self)->usize{self.matrices.len()/2}

    #[inline]
    fn plan(c:&TileCache,t:SubjectTile)->Option<GeometryPlan>{
        let cell=t.key as usize%(SIDE*SIDE);
        let i=*c.directory.get(cell)? as usize;
        c.plans.get(i).filter(|p|p.key as usize==cell).map(|p|p.range)
    }

    pub(super) fn rebuild(&mut self,c:&TileCache,grid:&Grid,due:usize){
        self.clear();
        self.refs.resize(c.pairs.len(),[NO_PLAN;PHASES]);
        let mut tests=0usize;
        for (ai,&a) in c.subjects.iter().enumerate(){
            if a.end-a.start<MIN_SIDE{continue;}
            let Some(ap)=Self::plan(c,a)else{continue;};
            let aphase=a.key as usize/(SIDE*SIDE);
            for pi in ap.start..ap.end{
                let p=c.pairs[pi];
                if p.class!=Class::Mixed{continue;}
                let bi=p.tile as usize;
                // The diagonal is always inside 50 units. Process
                // every unordered distinct pair at most once.
                if bi<=ai{continue;}
                let b=c.subjects[bi];
                if b.end-b.start<MIN_SIDE{continue;}
                let bphase=b.key as usize/(SIDE*SIDE);
                if (aphase==due)!=(bphase==due){continue;}
                let Some(bp)=Self::plan(c,b)else{continue;};
                let Ok(offset)=c.pairs[bp.start..bp.end].binary_search_by_key(&(ai as u32),|p|p.tile)
                    else{continue;};
                let reverse=bp.start+offset;
                if c.pairs[reverse].class!=Class::Mixed{continue;}
                let an=a.end-a.start;
                let bn=b.end-b.start;
                let (Some(cost),Some(forward_words),Some(reverse_words))=
                    (an.checked_mul(bn),an.checked_mul(bn.div_ceil(64)),bn.checked_mul(an.div_ceil(64)))
                    else{continue;};
                if cost>MAX_TESTS-tests{continue;}
                if forward_words>MAX_WORDS-self.words.len(){continue;}
                if reverse_words>MAX_WORDS-self.words.len()-forward_words{continue;}
                let forward=Matrix{start:self.words.len(),stride:bn.div_ceil(64),viewer_start:a.start,viewer_end:a.end};
                let back=Matrix{start:forward.start+forward_words,stride:an.div_ceil(64),viewer_start:b.start,viewer_end:b.end};
                self.words.resize(back.start+reverse_words,MaskWord::default());
                let index=self.matrices.len() as u32;
                self.matrices.push(forward);self.matrices.push(back);
                self.refs[pi][aphase]=index;
                self.refs[reverse][bphase]=index+1;
                let r2=if bphase==due{24025.}else{2500.};
                self.fill(grid,a,b,forward,back,r2);
                tests+=cost;
                if tests==MAX_TESTS{return;}
            }
        }
    }

    fn fill(&mut self,grid:&Grid,a:SubjectTile,b:SubjectTile,f:Matrix,r:Matrix,r2:f32){
        let near=r2<=crate::kernels::ENTRY_SQ;
        for i in (a.start..a.end).step_by(64){
            let ni=(a.end-i).min(64);
            for j in (b.start..b.end).step_by(64){
                let nj=(b.end-j).min(64);
                let mut outer=[0u64;64];
                let mut entry=[0u64;64];
                for k in 0..ni{
                    let (o,e)=grid.kernel.masks_wide(&grid.xs[j..j+nj],&grid.ys[j..j+nj],
                                                     grid.xs[i+k],grid.ys[i+k],r2);
                    outer[k]=o;entry[k]=e;
                    self.words[f.start+(i+k-a.start)*f.stride+(j-b.start)/64]=MaskWord{outer:o,entry:e};
                }
                // Zero-pad the rectangle to a power-of-two square.
                // SWAR transpose avoids walking individual set bits.
                let side=ni.max(nj).next_power_of_two();
                transpose(&mut outer,side);
                if !near{transpose(&mut entry,side);}
                for k in 0..nj{
                    self.words[r.start+(j+k-b.start)*r.stride+(i-a.start)/64]=
                        MaskWord{outer:outer[k],entry:if near{outer[k]}else{entry[k]}};
                }
            }
        }
    }

    #[inline]
    pub(super) fn row(&self,pair:usize,phase:usize,viewer:usize)->Option<&[MaskWord]>{
        let index=self.refs.get(pair)?[phase] as usize;
        let m=self.matrices.get(index)?;
        if viewer<m.viewer_start||viewer>=m.viewer_end{return None;}
        let start=m.start+(viewer-m.viewer_start)*m.stride;
        Some(&self.words[start..start+m.stride])
    }
}

// LSB-first matrix transpose: exchange off-diagonal bit squares at
// each power of two. No allocations or individual pair visits.
#[inline]
fn transpose(rows:&mut[u64;64],side:usize){
    debug_assert!(side.is_power_of_two()&&side<=64);
    let mut shift=side/2;
    if shift==0{return;}
    let mut mask=(1u64<<shift)-1;
    while shift!=0{
        for k in 0..side{
            if k&shift!=0{continue;}
            let t=((rows[k]>>shift)^rows[k+shift])&mask;
            rows[k]^=t<<shift;rows[k+shift]^=t;
        }
        shift/=2;
        if shift!=0{mask^=mask<<shift;}
    }
}

#[inline]
pub(super) fn slice_masks(row:&[MaskWord],offset:usize,len:usize)->(u16,u16){
    let index=offset/64;
    let shift=offset%64;
    let mut outer=row[index].outer>>shift;
    let mut entry=row[index].entry>>shift;
    if shift+len>64{
        outer|=row[index+1].outer<<(64-shift);
        entry|=row[index+1].entry<<(64-shift);
    }
    let valid=all_lanes(len);
    (outer as u16&valid,entry as u16&valid)
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn tile_symmetric_transpose_matches_lsb_reference(){
        let mut rng=tide::rng::SplitMix64(77543);
        for side in [1usize,2,4,8,16,32,64]{
            for _ in 0..100{
                let mut rows=[0u64;64];
                let mut want=[0u64;64];
                for i in 0..side{
                    for j in 0..side{
                        if rng.below(2)==0{rows[i]|=1u64<<j;want[j]|=1u64<<i;}
                    }
                }
                transpose(&mut rows,side);
                assert_eq!(rows,want,"side={side}");
            }
        }
    }
    #[test]
    fn tile_symmetric_mask_slices_cross_word_boundaries(){
        let row=[MaskWord{outer:0x76f3_b121_5834_120a,entry:0x0441_0020_0004_1000},
                 MaskWord{outer:0x32aa_67f3_aa55_cc23,entry:0x0020_2001_0005_0021}];
        for offset in 0..128{
            for len in 1..=16.min(128-offset){
                let (mut outer,mut entry)=(0,0);
                for lane in 0..len{
                    let i=offset+lane;
                    outer|=(((row[i/64].outer>>(i%64))&1) as u16)<<lane;
                    entry|=(((row[i/64].entry>>(i%64))&1) as u16)<<lane;
                }
                assert_eq!(slice_masks(&row,offset,len),(outer,entry));
            }
        }
    }
}
