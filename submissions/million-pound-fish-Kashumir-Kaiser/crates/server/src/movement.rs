//! Specialized scalar movement for the frozen terrain contract.
//! No approximate reciprocal, fast-math or changed collision priority.
//! Keep the common crate's step_terrain as the independent reference.
use tide::{core::core, map::TerrainMap};

const SIZE: f32 = 10000.0;
const STEP: f32 = 5.0;
const CELL: f32 = 25.0;
const GRID: usize = 400;

// Exactly representable 9/8. Together with STEP=5 and the bounded
// binary32 coordinate domain this permits the six-unit/axis envelope.
// Do not change authoritative normalization; reject only the shortcut.
const CERT_DIR_LIMIT:f32=1.125;
#[inline]
fn certifiable_direction(dir:(f32,f32))->bool{
    dir.0.abs()<=CERT_DIR_LIMIT&&dir.1.abs()<=CERT_DIR_LIMIT
}
#[inline]
pub(crate) fn collision_direction_changed(cache:&mut u32,dir:(f32,f32)){
    // Arbitrary turns inside the envelope preserve clearance. A new
    // direction outside it must discard all outstanding safe steps.
    if !certifiable_direction(dir){*cache=NO_CELL;}
}

#[derive(Clone,Copy,Debug)]
pub enum Movement { Reference, Specialized, Table, Cached, Region, Certified }
impl Movement {
    pub fn name(self)->&'static str {
        match self {Self::Reference=>"reference",Self::Specialized=>"specialized",Self::Table=>"table",Self::Cached=>"cached",Self::Region=>"region",Self::Certified=>"certified"}
    }
    pub fn cached(self)->bool {matches!(self,Self::Specialized|Self::Cached|Self::Region|Self::Certified)}
}

pub fn configured() -> Movement {
    let c = core();
    assert_eq!(c.world.size as f32, SIZE);
    assert_eq!(c.step() as f32, STEP);
    assert_eq!(c.terrain.cell as f32, CELL);
    assert_eq!(c.terrain.grid, GRID);
    match std::env::var("TIDE_MOVEMENT").as_deref().unwrap_or("specialized") {
        "specialized"=>Movement::Specialized,
        "reference"=>Movement::Reference,
        "table"=>Movement::Table,
        "cached"=>Movement::Cached,
        "region"=>Movement::Region,
        "certified"=>Movement::Certified,
        v=>panic!("unknown TIDE_MOVEMENT={v}; use specialized, reference, table, cached, region or certified"),
    }
}

#[inline]
fn cell(v: f32) -> usize {
    // Rust's float-to-unsigned cast saturates negatives to zero and
    // truncates positive values, so this equals floor().clamp() followed
    // by conversion for the authoritative f32 coordinates.
    ((v / CELL) as usize).min(GRID - 1)
}

// configured() verifies these constants against the immutable core once.
// Preserve step_pos's f32 operation order while avoiding a core lookup and
// speed / tick_hz calculation per mover on a fully open surface.
#[inline]
pub(crate) fn step_open(x: f32, y: f32, dx: f32, dy: f32) -> (f32, f32) {
    ((x + dx * STEP).clamp(0., SIZE), (y + dy * STEP).clamp(0., SIZE))
}

#[inline]
pub fn step(map: &TerrainMap, x: f32, y: f32, dx: f32, dy: f32, layer: u8) -> (f32, f32) {
    let (tx, ty) = step_open(x, y, dx, dy);
    let (col, row) = (cell(tx), cell(ty));
    if map.allowed(row * GRID + col, layer) { return (tx, ty); }
    // Same X-before-Y slide rule as the reference. Reuse the already
    // rounded proposed coordinates/cells instead of calculating them twice.
    if dx != 0. && map.allowed(cell(y) * GRID + col, layer) { return (tx, y); }
    if dy != 0. && map.allowed(row * GRID + cell(x), layer) { return (x, ty); }
    (x, y)
}

// Exact thresholds for the reference *rounded f32 division*. For each
// c=1..399, find the first representable nonnegative f32 whose reference
// cell is at least c. Positive finite f32 bit patterns are ordered by
// value, and division by positive 25 is monotone. Build once, not per tick.
// A region is passable for layer k iff every actual terrain cell in
// that region permits k. Partial regions at the world edge intersect
// only real cells. Parent masks are intersections of their child masks.
const REGION_SHIFT:usize=3;
const REGION_SIDE:usize=1<<REGION_SHIFT;
const COARSE_SHIFT:usize=5;
const FINE_COLS:usize=GRID.div_ceil(REGION_SIDE);
const COARSE_COLS:usize=GRID.div_ceil(1<<COARSE_SHIFT);
struct RegionMasks {
    fine:Vec<u8>,
    coarse:Vec<u8>,
}
impl RegionMasks {
    fn new(map:&TerrainMap)->Self {
        assert_eq!(map.grid,GRID);
        let mut fine=vec![15;FINE_COLS*FINE_COLS];
        let mut coarse=vec![15;COARSE_COLS*COARSE_COLS];
        for (row,line) in map.cells.chunks_exact(GRID).enumerate() {
            for (col,&mask) in line.iter().enumerate() {
                fine[(row>>REGION_SHIFT)*FINE_COLS+(col>>REGION_SHIFT)]&=mask;
            }
        }
        let ratio_shift=COARSE_SHIFT-REGION_SHIFT;
        for row in 0..FINE_COLS {
            for col in 0..FINE_COLS {
                coarse[(row>>ratio_shift)*COARSE_COLS+(col>>ratio_shift)]&=fine[row*FINE_COLS+col];
            }
        }
        Self{fine,coarse}
    }
    #[inline]
    fn permits<const SHIFT:usize>(masks:&[u8],width:usize,table:&AxisTable,
                                col:usize,row:usize,x:f32,y:f32,bit:u8)->bool {
        let c=col>>SHIFT;let r=row>>SHIFT;
        if masks[r*width+c]&bit==0 {return false;}
        let left=c<<SHIFT;let top=r<<SHIFT;
        let right=(left+(1<<SHIFT)).min(GRID);
        let bottom=(top+(1<<SHIFT)).min(GRID);
        // These are exact rounded-division thresholds, not approximate
        // geometric bounds. Check the *proposed* coordinates, never trust
        // that a cached hint or previous layer/position is still current.
        x>=table.lower[left]&&x<table.lower[right]&&
        y>=table.lower[top]&&y<table.lower[bottom]
    }
    #[inline]
    fn allows(&self,table:&AxisTable,col:usize,row:usize,x:f32,y:f32,layer:u8)->bool {
        if col>=GRID||row>=GRID||layer>=4{return false;}
        let bit=1u8<<layer;
        Self::permits::<COARSE_SHIFT>(&self.coarse,COARSE_COLS,table,col,row,x,y,bit)||
        Self::permits::<REGION_SHIFT>(&self.fine,FINE_COLS,table,col,row,x,y,bit)
    }
}

// At startup, label every cell by its capped eight-neighbor distance
// to forbidden terrain on each layer. This works for custom --terrain
// as well as the shipped map. Every blocked cell is zero, and adjacent
// labels differ by at most one. The local certificate implies a lower
// bound on the Chebyshev distance to ANY blocked cell.
const TERRAIN_CELLS:usize=GRID*GRID;
struct Clearance { labels:Vec<u8> }
impl Clearance{
    fn new(map:&TerrainMap)->Self{
        use std::collections::VecDeque;
        assert_eq!(map.grid,GRID);
        assert_eq!(map.cells.len(),TERRAIN_CELLS);
        let mut labels=vec![255u8;4*TERRAIN_CELLS];
        let mut queue=VecDeque::new();
        for layer in 0..4u8{
            let field=&mut labels[layer as usize*TERRAIN_CELLS..(layer as usize+1)*TERRAIN_CELLS];
            for (i,d) in field.iter_mut().enumerate(){
                if !map.allowed(i,layer){*d=0;queue.push_back(i);}
            }
            while let Some(i)=queue.pop_front(){
                let d=field[i].saturating_add(1);
                if d==255{continue;}
                let (x,y)=(i%GRID,i/GRID);
                for ny in y.saturating_sub(1)..=(y+1).min(GRID-1){
                    for nx in x.saturating_sub(1)..=(x+1).min(GRID-1){
                        let n=ny*GRID+nx;
                        if field[n]>d{field[n]=d;queue.push_back(n);}
                    }
                }
            }
            // Check the certificate rather than trusting the BFS producer.
            for (i,&d) in field.iter().enumerate(){
                assert_eq!(d==0,!map.allowed(i,layer));
                let (x,y)=(i%GRID,i/GRID);
                if x+1<GRID{assert!(d.abs_diff(field[i+1])<=1);}
                if y+1<GRID{
                    assert!(d.abs_diff(field[i+GRID])<=1);
                    if x>0{assert!(d.abs_diff(field[i+GRID-1])<=1);}
                    if x+1<GRID{assert!(d.abs_diff(field[i+GRID+1])<=1);}
                }
            }
        }
        Self{labels}
    }
    #[inline]
    fn safe_steps_cell(&self,col:usize,row:usize,layer:u8)->u32{
        if layer>=4{return 0;}
        let d=u32::from(self.labels[layer as usize*TERRAIN_CELLS+row*GRID+col]);
        // Rounded f32 cell intervals are padded by one unit per end.
        // Strictly less than the resulting gap is safe, including the
        // final certified step. Six units/axis/tick conservatively covers
        // a normalized five-unit f32 step. A saturated label only lowers
        // the bound. No direction assumption beyond that speed envelope.
        let gap=d.saturating_sub(1)*25;
        gap.saturating_sub(3)/6
    }
}

// For each actual source cell, pack nine destination permissions for each
// layer into a single immutable 36-bit neighborhood. Compile the table
// from the *parsed* map, including custom maps; never rely on scenery or
// guessed collision polygons. Source and target cells are selected using
// the same rounded f32 division thresholds as step_terrain.
struct BoundaryTransitions { packed:Vec<u64> }
impl BoundaryTransitions {
    fn new(map:&TerrainMap)->Self{
        assert_eq!(map.grid,GRID);
        assert_eq!(map.cells.len(),TERRAIN_CELLS);
        let mut packed=vec![0u64;TERRAIN_CELLS];
        for row in 0..GRID{
            for col in 0..GRID{
                let mut mask=0u64;
                for dr in -1isize..=1{
                    for dc in -1isize..=1{
                        let nr=row as isize+dr;
                        let nc=col as isize+dc;
                        if nr<0||nc<0||nr>=GRID as isize||nc>=GRID as isize{continue;}
                        let allowed=map.cells[nr as usize*GRID+nc as usize];
                        let bit=((dr+1)*3+(dc+1)) as u32;
                        for layer in 0..4u8{
                            if allowed&(1u8<<layer)!=0{
                                mask|=1u64<<(u32::from(layer)*9+bit);
                            }
                        }
                    }
                }
                packed[row*GRID+col]=mask;
            }
        }
        // Verify every of the 400*400*4 source-layer neighborhoods once.
        // An incorrect producer cannot silently change native collision.
        for row in 0..GRID{
            for col in 0..GRID{
                let entry=packed[row*GRID+col];
                for layer in 0..4u8{
                    let bits=((entry>>(u32::from(layer)*9))&0x1ff) as u16;
                    for dr in -1isize..=1{
                        for dc in -1isize..=1{
                            let nr=row as isize+dr;
                            let nc=col as isize+dc;
                            let expected=nr>=0&&nc>=0&&nr<GRID as isize&&nc<GRID as isize
                                &&map.allowed(nr as usize*GRID+nc as usize,layer);
                            let bit=((dr+1)*3+(dc+1)) as u32;
                            assert_eq!(bits&(1u16<<bit)!=0,expected);
                        }
                    }
                }
            }
        }
        Self{packed}
    }
    #[inline]
    fn masks(&self,sc:usize,sr:usize,tc:usize,tr:usize,layer:u8)->Option<(u16,u32,u32,u32)>{
        if layer>=4{return None;}
        let dc=tc as isize-sc as isize;
        let dr=tr as isize-sr as isize;
        if !(-1..=1).contains(&dc)||!(-1..=1).contains(&dr){return None;}
        let bits=((self.packed[sr*GRID+sc]>>(u32::from(layer)*9))&0x1ff) as u16;
        // Full target, source-row X slide and source-column Y slide.
        let full=((dr+1)*3+(dc+1)) as u32;
        let x_only=(3+(dc+1)) as u32;
        let y_only=((dr+1)*3+1) as u32;
        Some((bits,full,x_only,y_only))
    }
}

pub struct AxisTable {
    pub(crate) full_surface:bool,
    lower:[f32;GRID+1],
    regions:Option<RegionMasks>,
    clearance:Option<Clearance>,
    transitions:Option<BoundaryTransitions>,
}
impl AxisTable {
    pub fn new()->Self {
        let mut lower=[0.;GRID+1];
        for (c,bound) in lower.iter_mut().enumerate().take(GRID).skip(1) {
            let mut lo=0u32;let mut hi=SIZE.to_bits();
            while lo<hi {
                let mid=lo+(hi-lo)/2;
                if cell(f32::from_bits(mid))>=c {hi=mid;}else{lo=mid+1;}
            }
            *bound=f32::from_bits(lo);
            // Validate the threshold producer, not just its consumer.
            // Positive finite binary32 division is monotone. These two
            // adjacent witnesses pin the exact transition; the padded
            // nominal interval is used by collision and AOI certificates.
            assert!(lo>0);
            assert_eq!(cell(*bound),c);
            assert_eq!(cell(f32::from_bits(lo-1)),c-1);
            let nominal=c as f32*CELL;
            assert!(*bound>=nominal-1.&&*bound<=nominal);
        }
        lower[GRID]=f32::INFINITY; // the clamped final cell includes SIZE
        assert!(lower.windows(2).all(|w|w[0]<w[1]));
        assert_eq!(cell(0.),0);assert_eq!(cell(SIZE),GRID-1);
        Self{full_surface:false,lower,regions:None,clearance:None,transitions:None}
    }
    pub fn for_map(map:&TerrainMap,mode:Movement)->Self {
        let mut table=Self::new();
        table.full_surface=map.cells.iter().all(|m|m&1!=0);
        if matches!(mode,Movement::Region){table.regions=Some(RegionMasks::new(map));}
        if matches!(mode,Movement::Certified|Movement::Specialized){
            table.clearance=Some(Clearance::new(map));
            table.transitions=Some(BoundaryTransitions::new(map));
        }
        table
    }
    // A spatial journal already owns the previous base cell. Validate
    // its exact rounded-division interval before computing a fresh key.
    // This path is independent of the movement/collision certificate:
    // stale hints and teleports always fall back to the reference cell
    // function, and non-finite inputs cannot satisfy both comparisons.
    #[inline]
    pub(crate) fn spatial_cell(&self,key:u32,x:f32,y:f32)->u32{
        let k=key as usize;
        if k<GRID*GRID{
            let row=k/GRID;
            let col=k%GRID;
            if self.lower[col]<=x&&x<self.lower[col+1]&&
                self.lower[row]<=y&&y<self.lower[row+1]{
                debug_assert_eq!(key,crate::view::base_cell(x,y));
                return key;
            }
        }
        crate::view::base_cell(x,y)
    }
    // Exact rounded-division cell thresholds are already available
    // from AxisTable::new. On ordinary movement a coordinate either
    // stays or advances in the commanded direction (including slides
    // and clamps). Six units/axis/step bounds the rounded five-unit
    // step. Ignore a zero component or a clamped outward world edge.
    // Subtract one full unit before dividing, so the final certified
    // step is strictly inside the relevant boundary.
    #[inline]
    pub(crate) fn spatial_horizon(&self,key:u32,x:f32,y:f32,dir:(f32,f32))->u32{
        if !certifiable_direction(dir){return 0;}
        debug_assert!(x.is_finite()&&y.is_finite()&&(0. ..=SIZE).contains(&x)&&(0. ..=SIZE).contains(&y));
        let col=key as usize%GRID;let row=key as usize/GRID;
        let gap=|v:f32,c:usize,d:f32|->f64{
            if d>0.&&c+1<GRID{f64::from(self.lower[c+1])-f64::from(v)}
            else if d<0.&&c>0{f64::from(v)-f64::from(self.lower[c])}
            else{f64::INFINITY}
        };
        let distance=gap(x,col,dir.0).min(gap(y,row,dir.1));
        (((distance-1.).max(0.)/6.).floor().min(255.)) as u32
    }

    #[inline]
    fn locate(&self,v:f32)->usize {
        // The exact quotient's floor is floor(v)/25 for v>=0. The
        // rounded quotient can only cross upward over the next integer:
        // at q<=400 its rounding error is strictly less than 1.
        // The one precomputed comparison recovers that rounding case.
        debug_assert!(v.is_finite()&&(0. ..=SIZE).contains(&v));
        let c=((v as u32/25) as usize).min(GRID-1);
        if c<GRID-1&&v>=self.lower[c+1] {c+1}else{c}
    }
    #[inline]
    fn near(&self,v:f32,hint:usize)->usize {
        // A hint is never trusted without checking the exact interval.
        // Even a teleport or a reused slot cannot produce a wrong cell.
        if hint<GRID {
            if v>=self.lower[hint] {
                if v<self.lower[hint+1] {return hint;}
                if hint+1<GRID&&v<self.lower[hint+2] {return hint+1;}
            } else if hint>0&&v>=self.lower[hint-1] {return hint-1;}
        }
        self.locate(v)
    }
}

pub const NO_CELL:u32=u32::MAX;
#[inline]
fn cached_axes(cache:u32)->(usize,usize) {
    ((cache&511) as usize,(cache>>9) as usize)
}
#[inline]
fn save_axes(cache:&mut u32,col:usize,row:usize) {
    *cache=((row as u32)<<9)|col as u32;
}
#[inline]
pub fn step_indexed(map:&TerrainMap,table:&AxisTable,cache:&mut u32,use_cache:bool,
                    x:f32,y:f32,dx:f32,dy:f32,layer:u8)->(f32,f32) {
    let tx=(x+dx*STEP).clamp(0.,SIZE);
    let ty=(y+dy*STEP).clamp(0.,SIZE);
    let (hint_col,hint_row)=cached_axes(*cache);
    let locate=|v:f32,hint:usize|if use_cache{table.near(v,hint)}else{table.locate(v)};
    let col=locate(tx,hint_col);let row=locate(ty,hint_row);
    if map.allowed(row*GRID+col,layer) {
        if use_cache {save_axes(cache,col,row);}
        return (tx,ty);
    }
    // The original collision priority is full step, X slide, Y slide,
    // then no movement. Resolve the unchanged coordinate only if needed.
    if dx!=0. {
        let old_row=locate(y,hint_row);
        if map.allowed(old_row*GRID+col,layer) {
            if use_cache {save_axes(cache,col,old_row);}
            return (tx,y);
        }
    }
    if dy!=0. {
        let old_col=locate(x,hint_col);
        if map.allowed(row*GRID+old_col,layer) {
            if use_cache {save_axes(cache,old_col,row);}
            return (x,ty);
        }
    }
    if use_cache {save_axes(cache,locate(x,hint_col),locate(y,hint_row));}
    (x,y)
}

// In uniform regions (open sea, large land areas), exact target-cell
// permission follows from the intersection mask and four comparisons.
// The cache may continue to refer to an older cell within that region;
// subsequent accesses always verify the region/interval before accepting.
#[inline]
pub fn step_region(map:&TerrainMap,table:&AxisTable,cache:&mut u32,
                   x:f32,y:f32,dx:f32,dy:f32,layer:u8)->(f32,f32) {
    let tx=(x+dx*STEP).clamp(0.,SIZE);
    let ty=(y+dy*STEP).clamp(0.,SIZE);
    let (col,row)=cached_axes(*cache);
    if table.regions.as_ref().is_some_and(|r|r.allows(table,col,row,tx,ty,layer)) {
        return (tx,ty);
    }
    step_indexed(map,table,cache,true,x,y,dx,dy,layer)
}

// The existing u32 terrain-cache slot is repurposed: upper bits hold
// the layer, lower 16 hold remaining collision-free movement steps.
// All callers must use authoritative directions, immutable terrain,
// notify collision_direction_changed before changing direction and
// reset the cache on discontinuous position/layer/speed changes.
// Skipping idle ticks is conservative; only an executed step spends one.
#[inline]
pub fn step_certified(map:&TerrainMap,table:&AxisTable,cache:&mut u32,
                      x:f32,y:f32,dx:f32,dy:f32,layer:u8)->(f32,f32){
    let tag=u32::from(layer)<<16;
    if *cache>>16==u32::from(layer)&&(*cache&0xffff)!=0{
        debug_assert!(certifiable_direction((dx,dy)),"missed collision direction invalidation");
        *cache-=1;
        return step_open(x,y,dx,dy);
    }
    // Certify only finite, bounded inputs. Derive source cell once for
    // both clearance and the neighborhood table. Out-of-envelope moves
    // retain the independent authoritative reference.
    let source=if certifiable_direction((dx,dy))&&
        (0. ..=SIZE).contains(&x)&&(0. ..=SIZE).contains(&y)&&layer<4 {
        Some((table.locate(x),table.locate(y)))
    }else{None};
    let safe=source.and_then(|(col,row)|
        table.clearance.as_ref().map(|c|c.safe_steps_cell(col,row,layer))).unwrap_or(0);
    if safe!=0{
        *cache=tag|(safe-1);
        return step_open(x,y,dx,dy);
    }
    *cache=tag;
    if let (Some((sc,sr)),Some(transitions))=(source,table.transitions.as_ref()){
        // Use identical proposal arithmetic and exact rounded cells; the
        // table handles the local 3x3 neighborhood, including diagonals.
        let tx=(x+dx*STEP).clamp(0.,SIZE);
        let ty=(y+dy*STEP).clamp(0.,SIZE);
        let tc=table.locate(tx);
        let tr=table.locate(ty);
        if let Some((bits,full,x_slide,y_slide))=transitions.masks(sc,sr,tc,tr,layer){
            if bits&(1u16<<full)!=0{return (tx,ty);}
            if dx!=0.&&bits&(1u16<<x_slide)!=0{return (tx,y);}
            if dy!=0.&&bits&(1u16<<y_slide)!=0{return (x,ty);}
            return (x,y);
        }
    }
    // Exceptional movement, a missing table, or an unexpected crossing
    // retains full-step, X-slide, Y-slide then no-move priority.
    step(map,x,y,dx,dy,layer)
}

// An eight-lane stack AoSoA tile. The world retains one authoritative
// player row; this is ephemeral data, never a second position store.
pub const MOVE_LANES:usize=8;
#[derive(Default)]
pub struct MoveTile {
    pub x:[f32;MOVE_LANES],pub y:[f32;MOVE_LANES],
    pub dx:[f32;MOVE_LANES],pub dy:[f32;MOVE_LANES],
    pub layer:[u8;MOVE_LANES],
    pub active:u8,
}
impl MoveTile {
    pub fn set(&mut self,i:usize,x:f32,y:f32,dx:f32,dy:f32,layer:u8) {
        self.x[i]=x;self.y[i]=y;self.dx[i]=dx;self.dy[i]=dy;self.layer[i]=layer;
        self.active|=1<<i;
    }
}
pub fn avx2_available()->bool {
    #[cfg(target_arch="x86_64")]
    {std::is_x86_feature_detected!("avx2")}
    #[cfg(not(target_arch="x86_64"))]
    {false}
}
#[cfg(target_arch="x86_64")]
#[target_feature(enable="avx2")]
unsafe fn proposals8(input:&MoveTile,tx:&mut[f32;MOVE_LANES],ty:&mut[f32;MOVE_LANES],
                     cols:&mut[i32;MOVE_LANES],rows:&mut[i32;MOVE_LANES]) {
    use std::arch::x86_64::*;
    // SAFETY: every input/output array contains exactly eight lanes.
    // Unaligned loads/stores do not require special stack alignment.
    // Keep separate multiply/add (no FMA), and actual float division.
    // MIN/MAX return the second operand on equality: putting the
    // coordinate second preserves its signed zero like f32::clamp.
    unsafe {
        let zero=_mm256_setzero_ps();
        let size=_mm256_set1_ps(SIZE);
        let step=_mm256_set1_ps(STEP);
        let cell_width=_mm256_set1_ps(CELL);
        let last=_mm256_set1_epi32((GRID-1) as i32);
        let vx=_mm256_loadu_ps(input.x.as_ptr());
        let vy=_mm256_loadu_ps(input.y.as_ptr());
        let dx=_mm256_loadu_ps(input.dx.as_ptr());
        let dy=_mm256_loadu_ps(input.dy.as_ptr());
        let x=_mm256_min_ps(size,_mm256_max_ps(zero,_mm256_add_ps(vx,_mm256_mul_ps(dx,step))));
        let y=_mm256_min_ps(size,_mm256_max_ps(zero,_mm256_add_ps(vy,_mm256_mul_ps(dy,step))));
        let cx=_mm256_min_epi32(last,_mm256_cvttps_epi32(_mm256_div_ps(x,cell_width)));
        let cy=_mm256_min_epi32(last,_mm256_cvttps_epi32(_mm256_div_ps(y,cell_width)));
        _mm256_storeu_ps(tx.as_mut_ptr(),x);
        _mm256_storeu_ps(ty.as_mut_ptr(),y);
        _mm256_storeu_si256(cols.as_mut_ptr().cast(),cx);
        _mm256_storeu_si256(rows.as_mut_ptr().cast(),cy);
    }
}

// SAFETY contract: caller has checked AVX2 availability on x86_64.
// Active lanes contain finite, world-bounded coordinates and normalized
// finite directions (the same authoritative inputs as scalar movement).
// Inactive lanes are zero initialized and never alter player state.
pub unsafe fn step_tile(map:&TerrainMap,input:&MoveTile)->[(f32,f32);MOVE_LANES] {
    let mut out=[(0.,0.);MOVE_LANES];
    #[cfg(target_arch="x86_64")]
    {
        let (mut tx,mut ty)=([0.;MOVE_LANES],[0.;MOVE_LANES]);
        let (mut cols,mut rows)=([0;MOVE_LANES],[0;MOVE_LANES]);
        unsafe {proposals8(input,&mut tx,&mut ty,&mut cols,&mut rows);}
        let mut bits=input.active;
        while bits!=0 {
            let i=bits.trailing_zeros() as usize;bits&=bits-1;
            let (x,y,dx,dy,layer)=(input.x[i],input.y[i],input.dx[i],input.dy[i],input.layer[i]);
            let col=cols[i] as usize;let row=rows[i] as usize;
            // Exact scalar terrain mask and original slide order; only
            // the independent arithmetic and destination indices are SIMD.
            out[i]=if map.allowed(row*GRID+col,layer) {(tx[i],ty[i])}
                else if dx!=0.&&map.allowed(cell(y)*GRID+col,layer){(tx[i],y)}
                else if dy!=0.&&map.allowed(row*GRID+cell(x),layer){(x,ty[i])}
                else{(x,y)};
        }
    }
    #[cfg(not(target_arch="x86_64"))]
    for i in 0..MOVE_LANES {
        if input.active&(1<<i)!=0 {
            out[i]=step(map,input.x[i],input.y[i],input.dx[i],input.dy[i],input.layer[i]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tide::{core::{step_terrain, unit_dir}, rng::SplitMix64};

    #[test]
    fn open_surface_step_matches_core_at_edges_and_through_turns() {
        let map=TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        assert!(AxisTable::for_map(&map,Movement::Certified).full_surface);
        let check=|x,y,dx,dy|{
            let want=step_terrain(&map,x,y,dx,dy,0);
            let got=step_open(x,y,dx,dy);
            assert_eq!((got.0.to_bits(),got.1.to_bits()),(want.0.to_bits(),want.1.to_bits()));
            got
        };
        for i in 0..=GRID {
            let b=(i as f32*CELL).to_bits();
            for bits in [b.saturating_sub(1),b,b+1] {
                let x=f32::from_bits(bits).min(SIZE);
                for (dx,dy) in [(1.,-1.),(-1.,1.),(-0.,0.),unit_dir(-3.,4.)] {
                    check(x,SIZE-x,dx,dy);
                }
            }
        }
        check(-0.,0.,-0.,-0.);
        let mut rng=SplitMix64(0x5ea);
        let (mut x,mut y)=(7625.,4775.);
        for _ in 0..10_000 {
            let (dx,dy)=unit_dir(rng.below(2001) as f32-1000.,rng.below(2001) as f32-1000.);
            (x,y)=check(x,y,dx,dy);
        }
    }

    fn check_binary32_coordinate(table:&AxisTable,bits:u32){
        let x=f32::from_bits(bits);
        let c=cell(x);
        assert_eq!(table.locate(x),c);
        assert!(x>=table.lower[c]&&x<table.lower[c+1]);
        assert!(f64::from(x)>=c as f64*25.-1.);
        assert!(f64::from(x)<=(c+1) as f64*25.+1.);
        let low=(x-CERT_DIR_LIMIT*STEP).clamp(0.,SIZE);
        let high=(x+CERT_DIR_LIMIT*STEP).clamp(0.,SIZE);
        assert!(low<=x&&x<=high);
        assert!(f64::from(x)-f64::from(low)<=6.);
        assert!(f64::from(high)-f64::from(x)<=6.);
        assert_eq!((x+0.*STEP).clamp(0.,SIZE),x);
    }

    #[test]
    fn native_binary32_sampled(){
        let table=AxisTable::new();
        for b in (0..=SIZE.to_bits()).step_by(65537){check_binary32_coordinate(&table,b);}
        check_binary32_coordinate(&table,SIZE.to_bits());
        for c in 1..GRID{
            let b=table.lower[c].to_bits();
            for x in b-32..=b+32{check_binary32_coordinate(&table,x);}
        }
        // Numeric bounds deliberately ignore signed-zero representation.
        // Actual proposal parity is still checked bitwise below.
        assert_eq!(cell(-0.),0);
    }

    #[test]
    #[ignore = "1.176 billion coordinates; run only in release audit"]
    fn native_binary32_exhaustive(){
        let table=AxisTable::new();
        for b in 0..=SIZE.to_bits(){check_binary32_coordinate(&table,b);}
    }

    #[test]
    fn exceptional_direction_invalidates_clearance_and_spatial_certificates(){
        let map=TerrainMap::open();
        let table=AxisTable::for_map(&map,Movement::Certified);
        let mut cache=NO_CELL;
        let first=step_certified(&map,&table,&mut cache,5000.,5000.,1.,0.,0);
        assert!(cache&0xffff>0);
        for dir in [(0.,-1.),(CERT_DIR_LIMIT,0.),(-CERT_DIR_LIMIT,CERT_DIR_LIMIT)]{
            let old=cache;
            collision_direction_changed(&mut cache,dir);
            assert_eq!(cache,old);
        }
        let invalid=f32::from_bits(CERT_DIR_LIMIT.to_bits()+1);
        for dir in [(invalid,0.),(0.,-invalid),(f32::MAX,0.)]{
            cache=123;
            collision_direction_changed(&mut cache,dir);
            assert_eq!(cache,NO_CELL);
            let actual=step_certified(&map,&table,&mut cache,first.0,first.1,dir.0,dir.1,0);
            let expected=step_terrain(&map,first.0,first.1,dir.0,dir.1,0);
            assert_eq!((actual.0.to_bits(),actual.1.to_bits()),(expected.0.to_bits(),expected.1.to_bits()));
            assert_eq!(cache&0xffff,0);
            let key=(cell(first.1)*GRID+cell(first.0)) as u32;
            assert_eq!(table.spatial_horizon(key,first.0,first.1,dir),0);
        }
        assert!(!certifiable_direction((f32::NAN,0.)));
        assert!(!certifiable_direction((0.,f32::INFINITY)));
        let mut rng=SplitMix64(0x4543);
        for _ in 0..100_000{
            let dir=unit_dir(f32::from_bits(rng.below(u32::MAX)),f32::from_bits(rng.below(u32::MAX)));
            assert!(certifiable_direction(dir));
        }
    }

    #[test]
    fn clearance_horizon_matches_exact_movement_across_turns_layers_and_resets(){
        let map=TerrainMap::from_cells((0..GRID*GRID).map(|i|{
            let (x,y)=(i%GRID,i/GRID);
            if x==180||(120..145).contains(&y)&&(50..180).contains(&x){3}
            else if x>370{12}else if y>350{1}else{15}
        }).collect());
        let table=AxisTable::for_map(&map,Movement::Certified);
        let mut rng=SplitMix64(5532);
        let mut skipped=0;
        let mut checked=0;
        for trial in 0..96{
            let (mut x,mut y)=if trial%3==0{(4000.,5000.)}
                else{(rng.below(401) as f32*25.,rng.below(401) as f32*25.)};
            let mut cache=NO_CELL;
            let mut layer=(trial%4) as u8;
            for tick in 0..2400{
                if tick%311==0{layer=(layer+1)%4;}
                if tick%787==0{
                    x=rng.below(401) as f32*25.;
                    y=rng.below(401) as f32*25.;
                    cache=NO_CELL; // authoritative discontinuity
                }
                let (dx,dy)=if tick%29<20{unit_dir(1.,1.)}
                    else{unit_dir(rng.f64() as f32*2.-1.,rng.f64() as f32*2.-1.)};
                if cache>>16==u32::from(layer)&&(cache&0xffff)!=0{skipped+=1;}else{checked+=1;}
                let a=step_certified(&map,&table,&mut cache,x,y,dx,dy,layer);
                let b=step_terrain(&map,x,y,dx,dy,layer);
                assert_eq!((a.0.to_bits(),a.1.to_bits()),(b.0.to_bits(),b.1.to_bits()),
                    "trial={trial} tick={tick} layer={layer} cache={cache}");
                (x,y)=a;
            }
        }
        assert!(skipped>0&&checked>0);
        let open=TerrainMap::open();
        let table=AxisTable::for_map(&open,Movement::Certified);
        assert!(table.clearance.as_ref().unwrap().safe_steps_cell(cell(5000.),cell(5000.),0)>1000);
        assert_eq!(table.clearance.as_ref().unwrap().safe_steps_cell(cell(5000.),cell(5000.),1),0);
    }

    #[test]
    fn region_masks_match_reference_even_with_stale_hints_and_partial_edges() {
        let mut rng=SplitMix64(194);
        let map=TerrainMap::from_cells((0..GRID*GRID).map(|i|{
            let row=i/GRID;let col=i%GRID;
            if row<128 {15} else if col<96 {3} else if col>370 {12}
            else {((row/8+col/8)%15+1) as u8}
        }).collect());
        let table=AxisTable::for_map(&map,Movement::Region);
        let mut hint=NO_CELL;
        for i in 0..40_000 {
            let x=if i%2==0{rng.below(401) as f32*25.}else{rng.f64() as f32*SIZE};
            let y=if i%3==0{rng.below(401) as f32*25.}else{rng.f64() as f32*SIZE};
            let layer=rng.below(5) as u8;
            let (dx,dy)=unit_dir(rng.f64() as f32*2.-1.,rng.f64() as f32*2.-1.);
            if i%7==0 {hint=rng.below(512*512);}
            if i%11==0 {hint=NO_CELL;}
            if i%4==0 {save_axes(&mut hint,cell(x),cell(y));}
            let a=step_region(&map,&table,&mut hint,x,y,dx,dy,layer);
            let b=step_terrain(&map,x,y,dx,dy,layer);
            assert_eq!((a.0.to_bits(),a.1.to_bits()),(b.0.to_bits(),b.1.to_bits()));
        }
    }

    #[test]
    fn avx2_proposals_match_scalar_and_reference_bitwise() {
        if !avx2_available(){return;}
        let mut rng=SplitMix64(983);
        let map=TerrainMap::from_cells((0..GRID*GRID).map(|_|rng.below(16) as u8).collect());
        for trial in 0..12500 {
            let mut tile=MoveTile::default();
            for i in 0..MOVE_LANES {
                let coord=|r:&mut SplitMix64| {
                    let edge=r.below(401) as f32*25.;
                    if trial%3==0&&edge>0. {f32::from_bits(edge.to_bits()-1)}
                    else if trial%3==1 {edge}
                    else {r.f64() as f32*SIZE}
                };
                let (x,y)=(coord(&mut rng),coord(&mut rng));
                let (dx,dy)=unit_dir(rng.f64() as f32*2.-1.,rng.f64() as f32*2.-1.);
                if i%3!=0||trial%2==0 {tile.set(i,x,y,dx,dy,rng.below(4) as u8);}
            }
            let actual=unsafe {step_tile(&map,&tile)};
            for i in 0..MOVE_LANES {
                if tile.active&(1<<i)==0 {continue;}
                let expected=step_terrain(&map,tile.x[i],tile.y[i],tile.dx[i],tile.dy[i],tile.layer[i]);
                assert_eq!((actual[i].0.to_bits(),actual[i].1.to_bits()),(expected.0.to_bits(),expected.1.to_bits()));
            }
        }
    }

    #[test]
    fn table_thresholds_match_reference_at_every_boundary() {
        let table=AxisTable::new();
        for c in 1..GRID {
            let boundary=table.lower[c].to_bits();
            assert_eq!(cell(f32::from_bits(boundary-1)),c-1);
            assert_eq!(cell(f32::from_bits(boundary)),c);
            for bits in boundary-32..=boundary+32 {
                let v=f32::from_bits(bits);
                assert_eq!(table.locate(v),cell(v));
                for hint in [c-1,c,(c+1).min(GRID-1),0,399,511,usize::MAX] {
                    assert_eq!(table.near(v,hint),cell(v));
                }
            }
        }
        assert_eq!(table.locate(0.),0);assert_eq!(table.locate(SIZE),GRID-1);
    }

    #[test]
    fn spatial_cell_hint_matches_rounded_grid_including_stale_hints(){
        let table=AxisTable::new();
        let mut rng=SplitMix64(0x5639);
        for c in 1..GRID{
            let boundary=table.lower[c].to_bits();
            for bits in boundary-8..=boundary+8{
                let x=f32::from_bits(bits);
                let y=f32::from_bits(table.lower[GRID-c].to_bits());
                let want=crate::view::base_cell(x,y);
                for hint in [want,want.saturating_sub(1),want+1,
                    want.saturating_sub(GRID as u32),want+GRID as u32,
                    rng.below((GRID*GRID) as u32),u32::MAX]{
                    assert_eq!(table.spatial_cell(hint,x,y),want);
                }
            }
        }
        for x in [-1.,-0.,0.,SIZE,SIZE+1.,f32::INFINITY,f32::NEG_INFINITY,f32::NAN]{
            for y in [0.,SIZE,f32::NAN]{
                let want=crate::view::base_cell(x,y);
                assert_eq!(table.spatial_cell(want,x,y),want);
                assert_eq!(table.spatial_cell(u32::MAX,x,y),want);
            }
        }
    }

    #[test]
    fn specialized_matches_reference_bitwise() {
        let _ = configured(); // check compiled constants against core.json
        let mut rng = SplitMix64(9182);
        let map = TerrainMap::from_cells((0..GRID * GRID)
            .map(|_| rng.below(16) as u8).collect());
        let open = TerrainMap::open();
        let table=AxisTable::new();
        let mut cache=NO_CELL;
        let mut coords = vec![0., SIZE];
        for k in 1..=GRID {
            let v = k as f32 * CELL;
            coords.push(f32::from_bits(v.to_bits() - 1));
            coords.push(v);
            if v < SIZE { coords.push(f32::from_bits(v.to_bits() + 1)); }
        }
        let dirs = [
            (0.,0.), (1.,0.), (-1.,0.), (0.,1.), (0.,-1.),
            unit_dir(1.,1.), unit_dir(-1.,1.), unit_dir(1.,-1.), unit_dir(-1.,-1.),
        ];
        for m in [&map, &open] {
            for i in 0..100_000 {
                let (x,y) = if i % 2 == 0 {
                    (coords[rng.below(coords.len() as u32) as usize],
                     coords[rng.below(coords.len() as u32) as usize])
                } else {
                    (rng.f64() as f32 * SIZE, rng.f64() as f32 * SIZE)
                };
                let (dx,dy) = if i % 3 == 0 {
                    dirs[rng.below(dirs.len() as u32) as usize]
                } else {
                    unit_dir(rng.f64() as f32 * 2. - 1., rng.f64() as f32 * 2. - 1.)
                };
                let layer = rng.below(5) as u8;
                let a = step(m,x,y,dx,dy,layer);
                let b = step_terrain(m,x,y,dx,dy,layer);
                let t=step_indexed(m,&table,&mut cache,false,x,y,dx,dy,layer);
                let k=step_indexed(m,&table,&mut cache,true,x,y,dx,dy,layer);
                assert_eq!((t.0.to_bits(),t.1.to_bits()),(b.0.to_bits(),b.1.to_bits()));
                assert_eq!((k.0.to_bits(),k.1.to_bits()),(b.0.to_bits(),b.1.to_bits()));
                assert_eq!((a.0.to_bits(),a.1.to_bits()),(b.0.to_bits(),b.1.to_bits()),
                    "x={x} y={y} dx={dx} dy={dy} layer={layer}");
            }
        }
    }
    #[test]
    fn certified_neighbor_table_preserves_bundled_boundary_witness(){
        let map=TerrainMap::parse(include_str!("../../../terrain.txt"))
            .expect("bundled terrain");
        let table=AxisTable::for_map(&map,Movement::Specialized);
        assert!(table.full_surface);
        assert!(map.allowed(189*GRID+66,1));
        assert!(!map.allowed(189*GRID+67,1));
        // Anchor confinement is physical. A crossing at the same point
        // or the old village obstruction is unrestricted on the surface.
        for (x,y,layer,want) in [(1660.0f32,4737.5,1,1665.0f32),(1672.,4737.5,1,1672.),
                                  (1672.,4737.5,0,1677.),(7972.,6187.5,0,7977.)]{
            let mut cache=NO_CELL;
            let actual=step_certified(&map,&table,&mut cache,x,y,1.,0.,layer);
            let reference=step_terrain(&map,x,y,1.,0.,layer);
            assert_eq!(actual.0.to_bits(),want.to_bits());
            assert_eq!((actual.0.to_bits(),actual.1.to_bits()),
                (reference.0.to_bits(),reference.1.to_bits()));
        }
    }

    #[test]
    fn certified_boundary_transition_matches_reference_on_layer_changes(){
        let mut rng=SplitMix64(664_405);
        let map=TerrainMap::from_cells((0..GRID*GRID)
            .map(|_|rng.below(16) as u8).collect());
        let table=AxisTable::for_map(&map,Movement::Certified);
        for i in 0..6000u32{
            let x=if i%3==0{(rng.below(400)*25) as f32}
                else{rng.f64() as f32*SIZE};
            let y=if i%5==0{(rng.below(400)*25) as f32}
                else{rng.f64() as f32*SIZE};
            let (dx,dy)=unit_dir(rng.f64() as f32*2.-1.,
                rng.f64() as f32*2.-1.);
            let layer=rng.below(5) as u8;
            let mut cache=NO_CELL;
            let actual=step_certified(&map,&table,&mut cache,x,y,dx,dy,layer);
            let reference=step_terrain(&map,x,y,dx,dy,layer);
            assert_eq!((actual.0.to_bits(),actual.1.to_bits()),
                (reference.0.to_bits(),reference.1.to_bits()),
                "i={i} layer={layer} x={x} y={y} dx={dx} dy={dy}");
        }
    }


}
