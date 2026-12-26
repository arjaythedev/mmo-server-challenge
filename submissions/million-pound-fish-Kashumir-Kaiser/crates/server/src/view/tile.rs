//! Dense spatial join: immutable subject cell extents, viewer-cell plans
//! and bulk membership on proven accepted tiles. The streaming scanner is
//! still the sparse/overflow fallback; no coordinate quantization on edges.
use super::*;
mod symmetric;
mod temporal;

const NO_PLAN:u32=u32::MAX;
const MAX_PAIRS:usize=1_048_576;
const MIN_BULK_ROWS:usize=8;
// Exact-position geometry is valuable only when multiple viewers reuse it.
// Bound preparation, snapshot memory and per-publication representative count.
const MIN_EXACT_VIEWERS:usize=4;
const MAX_EXACT_PLANS:usize=128;
const MAX_EXACT_BLOCKS:usize=65_536;
const MAX_EXACT_OFFSETS:usize=65_536;
// Prefix bytes are per immutable publication and bounded even for
// adversarially crowded configurations.
const MAX_COMMON_PREFIX_BYTES:usize=8*1024*1024;
const MIN_COMMON_PREFIX_ROWS:usize=64;
const MIN_GROUP_VIEWERS:usize=16;
const MAX_GROUP_PLANS:usize=256;
const MAX_GROUP_BLOCKS:usize=262_144;
const MAX_GROUP_OFFSETS:usize=262_144;
const MAX_GROUP_PREP_LANES:usize=131_072;
const MIN_SPLIT_VIEWERS:usize=64;
// Bound the publication-only union directory and shared word arena.
// No additional membership storage is retained per viewer.
const MAX_UNION_WORDS:usize=262_144;
const MAX_UNION_GROUPS:usize=65_536;

pub(super) struct CommonScatterMode(pub(super) bool);
impl Default for CommonScatterMode{
    fn default()->Self{
        Self(match std::env::var("TIDE_TX_COMMON_SCATTER").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TX_COMMON_SCATTER={v}; use off or on"),
        })
    }
}
pub(super) struct HybridMode(pub(super) bool);
impl Default for HybridMode{
    fn default()->Self{
        Self(match std::env::var("TIDE_TILE_HYBRID").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TILE_HYBRID={v}; use off or on"),
        })
    }
}
// Subject extents can consume the existing complete wire journal.
pub(super) struct ExtentDelta(pub(super) bool);
impl Default for ExtentDelta{
    fn default()->Self{
        Self(match std::env::var("TIDE_TILE_EXTENT_DELTA").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TILE_EXTENT_DELTA={v}; use off or on"),
        })
    }
}
pub(super) struct ExtentLookup(pub(super) bool);
impl Default for ExtentLookup{
    fn default()->Self{
        Self(match std::env::var("TIDE_TILE_EXTENT_LOOKUP").as_deref().unwrap_or("binary"){
            "binary"=>false,"adaptive"=>true,
            v=>panic!("unknown TIDE_TILE_EXTENT_LOOKUP={v}; use binary or adaptive"),
        })
    }
}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum ExtentPath{Reference,RankPersistent,RankBitmap,Binary,Merge}

// Worst-case comparisons of a lower-bound search in T entries:
// floor(log2 T)+1 = ceil(log2(T+1)), for T>0. Avoid T+1 overflow.
// Compare K*levels against T by division, never overflowing a product.
// Equality selects binary. This minimizes the modeled lookup bound,
// not elapsed cycles (rank, cache misses and branch costs differ).
#[inline]
fn extent_binary_levels(tiles:usize)->usize{
    (usize::BITS-tiles.leading_zeros()) as usize
}
#[inline]
fn extent_binary_cutoff(tiles:usize)->usize{
    if tiles==0{0}else{tiles/extent_binary_levels(tiles)}
}

// Called only if the number of changed rows could exceed the cutoff.
// Count distinct ordered cell keys, stopping as soon as the choice
// is settled. Repeated changed rows in a tile do not inflate K.
fn exceeds_extent_cutoff(keys:&[u32],changes:&[(usize,[u8;13])],cutoff:usize)->bool{
    if changes.len()<=cutoff{return false;}
    let mut last=None;
    let mut distinct=0usize;
    for &(row,_) in changes{
        let key=keys[row];
        if last!=Some(key){
            last=Some(key);
            distinct+=1;
            if distinct>cutoff{return true;}
        }
    }
    false
}
pub(super) struct BulkUnionMode(pub(super) bool);
impl Default for BulkUnionMode{
    fn default()->Self{
        Self(match std::env::var("TIDE_TILE_BULK_UNION").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TILE_BULK_UNION={v}; use off or on"),
        })
    }
}

fn split_groups_enabled()->bool{
    static ENABLED:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
    *ENABLED.get_or_init(||match std::env::var("TIDE_TILE_SUBGROUP").as_deref().unwrap_or("auto"){
        "auto"=>true,"off"=>false,
        mode=>panic!("unknown TIDE_TILE_SUBGROUP={mode}; use auto or off"),
    })
}
// Independent A/B selection of two zero-history geometry caches; retaining
// an explicit reference path lets the organizer compare preparation against
// saved per-viewer predicate work, rather than assuming every reuse wins.
#[derive(Clone,Copy,PartialEq,Eq)]
enum RepresentativeMode{Off,Exact,Grouped,Both}
impl RepresentativeMode{
    fn configured()->Self{
        static MODE:std::sync::OnceLock<RepresentativeMode>=std::sync::OnceLock::new();
        *MODE.get_or_init(||match std::env::var("TIDE_TILE_REPRESENTATIVES").as_deref().unwrap_or("both"){
            "off"=>Self::Off,"exact"=>Self::Exact,"grouped"=>Self::Grouped,"both"=>Self::Both,
            mode=>panic!("unknown TIDE_TILE_REPRESENTATIVES={mode}; use off, exact, grouped or both"),
        })
    }
    fn exact(self)->bool{matches!(self,Self::Exact|Self::Both)}
    fn grouped(self)->bool{matches!(self,Self::Grouped|Self::Both)}
    fn name(self)->&'static str{match self{Self::Off=>"off",Self::Exact=>"exact",Self::Grouped=>"grouped",Self::Both=>"both"}}
}

pub(super) struct TileThreshold(pub(super) usize);
impl Default for TileThreshold {
    fn default()->Self {
        let n=std::env::var("TIDE_TILE_AOI").ok().map(|v|v.parse::<usize>()
            .expect("TIDE_TILE_AOI integer")).unwrap_or(0);
        assert!(n==0||(2..=64).contains(&n),"TIDE_TILE_AOI must be 0 or 2..=64");
        Self(n)
    }
}

pub(super) struct BulkMode(pub(super) bool);
impl Default for BulkMode {
    fn default()->Self{
        Self(match std::env::var("TIDE_TILE_BULK").as_deref().unwrap_or("steady"){
            "steady"=>false,"partial"=>true,
            v=>panic!("unknown TIDE_TILE_BULK={v}; use steady or partial"),
        })
    }
}

pub(super) struct SymMode(pub(super) bool);
impl Default for SymMode {
    fn default()->Self{
        Self(match std::env::var("TIDE_TILE_SYMMETRIC").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TILE_SYMMETRIC={v}; use off or on"),
        })
    }
}
pub(super) struct StateOrder(pub(super) bool);
impl Default for StateOrder{
    fn default()->Self{
        Self(match std::env::var("TIDE_TILE_STATE_ORDER").as_deref().unwrap_or("reference"){
            "reference"=>false,"common-first"=>true,
            v=>panic!("unknown TIDE_TILE_STATE_ORDER={v}; use reference or common-first"),
        })
    }
}

pub(super) struct Preparation(pub(super) bool);
impl Default for Preparation{
    fn default()->Self{
        Self(match std::env::var("TIDE_TILE_PREP").as_deref().unwrap_or("reference"){
            "reference"=>false,"certified"=>true,
            v=>panic!("unknown TIDE_TILE_PREP={v}; use reference or certified"),
        })
    }
}

// Temporal certificates are deliberately independent of tile preparation
// and do not cache membership, wire bytes, flags, or due-phase cadence.
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub(super) enum HorizonMode{Off,Stationary,Guarded}
impl Default for HorizonMode{fn default()->Self{Self::configured()}}
impl HorizonMode{
    fn enabled(self)->bool{self!=Self::Off}
    fn name(self)->&'static str{match self{Self::Off=>"off",Self::Stationary=>"stationary",Self::Guarded=>"guarded"}}
}
impl HorizonMode{
    fn configured()->Self{
        match std::env::var("TIDE_TILE_HORIZON").as_deref().unwrap_or("off"){
            "off"=>Self::Off,"stationary"=>Self::Stationary,"guarded"=>Self::Guarded,
            v=>panic!("unknown TIDE_TILE_HORIZON={v}; use off, stationary or guarded"),
        }
    }
}

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
#[repr(u8)]
enum Class { Outside, Full, Shell, Mixed }

// Actual occupied bounding boxes are recomputed even on structurally
// reused grids. All coordinates are authoritative finite f32 values.
// Extremal rounded differences enclose every rounded subject-viewer
// subtraction; absolute value, nonnegative squaring and addition are
// monotone. In particular there is no FMA or approximation of 50/150/155.
#[inline]
fn axis_distance(s0:f32,s1:f32,v0:f32,v1:f32)->(f32,f32) {
    let a=s0-v1;
    let b=s1-v0;
    let lo=if a>0.{a}else if b<0.{-b}else{0.};
    (lo,a.abs().max(b.abs()))
}
#[inline]
fn classify(s:ViewerExtent,v:ViewerExtent,r2:f32)->Class {
    let (xl,xh)=axis_distance(s.min_x,s.max_x,v.min_x,v.max_x);
    let (yl,yh)=axis_distance(s.min_y,s.max_y,v.min_y,v.max_y);
    let lo=xl*xl+yl*yl;
    let hi=xh*xh+yh*yh;
    let entry=r2.min(crate::kernels::ENTRY_SQ);
    if lo>r2{Class::Outside}
    else if hi<=entry{Class::Full}
    else if lo>entry&&hi<=r2{Class::Shell}
    else{Class::Mixed}
}

// Integer extrema of two padded 25-unit cells. These are the same
// interval assumptions as the existing cell bands. A definite answer
// is invariant under arbitrary movement WITHIN both cells; only mixed
// pairs need fresh occupied-extents calculations. Two tiny tables cover
// the near phase and the due phase's entry/retention shell.
const fn class_table(outer:i32,entry:i32)->[[Class;BAND_DELTA+1];BAND_DELTA+1]{
    let mut table=[[Class::Mixed;BAND_DELTA+1];BAND_DELTA+1];
    let mut y=0;
    while y<=BAND_DELTA{
        let (yl,yh)=axis_bounds(y as i32);
        let mut x=0;
        while x<=BAND_DELTA{
            let (xl,xh)=axis_bounds(x as i32);
            let lo=xl*xl+yl*yl;let hi=xh*xh+yh*yh;
            table[y][x]=if lo>outer{Class::Outside}
                else if hi<=entry{Class::Full}
                else if lo>entry&&hi<=outer{Class::Shell}
                else{Class::Mixed};
            x+=1;
        }
        y+=1;
    }
    table
}
const NEAR_CLASS:[[Class;BAND_DELTA+1];BAND_DELTA+1]=class_table(2500,2500);
const FAR_CLASS:[[Class;BAND_DELTA+1];BAND_DELTA+1]=class_table(24025,22500);
#[inline]
fn coarse_class(subject:u32,viewer:u32,r2:f32)->Class{
    let subject=subject as usize%(SIDE*SIDE);
    let viewer=viewer as usize;
    let dx=(subject%SIDE).abs_diff(viewer%SIDE);
    let dy=(subject/SIDE).abs_diff(viewer/SIDE);
    if dx<=BAND_DELTA&&dy<=BAND_DELTA{
        let fixed=if r2==24025.{FAR_CLASS[dy][dx]}else{NEAR_CLASS[dy][dx]};
        return fixed;
    }
    Class::Mixed
}

#[cfg(test)]
fn certified_class(subject:u32,viewer:u32,s:ViewerExtent,v:ViewerExtent,r2:f32)->Class{
    let fixed=coarse_class(subject,viewer,r2);
    if fixed==Class::Mixed{classify(s,v,r2)}else{fixed}
}

// Five-unit bins use integer truncation, not the rounded cell division.
// Closed intervals [5*b,5*b+5] include the world endpoint in bin 1999.
// The two 33x33 byte tables cover every axis delta <=32; at delta >=33
// even the minimum separation exceeds the retention radius. Integer
// endpoints, squares and sums are exactly representable in binary32.
// As in classify(), this certificate assumes monotone RN-even native
// subtraction, nonnegative multiplication and addition; no FMA.
const BIN_DELTA:usize=32;
type Bin=(u16,u16);
#[inline]
fn bin_axis(x:f32)->u16{
    let (cell,part)=super::subcell(x);
    (cell*SUB_SIDE+part) as u16
}
#[inline]
fn occupied_bin(e:ViewerExtent)->Option<Bin>{
    if !(e.min_x>=0. && e.min_x<=e.max_x && e.max_x<=10000.
        && e.min_y>=0. && e.min_y<=e.max_y && e.max_y<=10000.){return None;}
    let x=bin_axis(e.min_x);let y=bin_axis(e.min_y);
    if x==bin_axis(e.max_x)&&y==bin_axis(e.max_y){Some((x,y))}else{None}
}
const fn bin_bounds(k:usize)->(i32,i32){
    let d=5*k as i32;
    (if d>=5{d-5}else{0},d+5)
}
const fn bin_table(outer:i32,entry:i32)->[[Class;BIN_DELTA+1];BIN_DELTA+1]{
    let mut table=[[Class::Mixed;BIN_DELTA+1];BIN_DELTA+1];
    let mut y=0;
    while y<=BIN_DELTA{
        let (yl,yh)=bin_bounds(y);
        let mut x=0;
        while x<=BIN_DELTA{
            let (xl,xh)=bin_bounds(x);
            let lo=xl*xl+yl*yl;let hi=xh*xh+yh*yh;
            table[y][x]=if lo>outer{Class::Outside}
                else if hi<=entry{Class::Full}
                else if lo>entry&&hi<=outer{Class::Shell}
                else{Class::Mixed};
            x+=1;
        }
        y+=1;
    }
    table
}
static BIN_NEAR:[[Class;BIN_DELTA+1];BIN_DELTA+1]=bin_table(2500,2500);
static BIN_FAR:[[Class;BIN_DELTA+1];BIN_DELTA+1]=bin_table(24025,22500);
#[inline]
fn bin_class(s:Bin,v:Bin,r2:f32)->Class{
    let dx=s.0.abs_diff(v.0) as usize;let dy=s.1.abs_diff(v.1) as usize;
    if dx>BIN_DELTA||dy>BIN_DELTA{return Class::Outside;}
    if r2==24025.{BIN_FAR[dy][dx]}else{BIN_NEAR[dy][dx]}
}
fn bin_lookup_enabled()->bool{
    static MODE:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
    *MODE.get_or_init(||match std::env::var("TIDE_TILE_BIN_LOOKUP").as_deref().unwrap_or("off"){
        "off"=>false,"on"=>true,
        v=>panic!("unknown TIDE_TILE_BIN_LOOKUP={v}; use off or on"),
    })
}

#[derive(Clone,Copy)]
struct TileWord {word:u16,first:u32,bits:u64}

#[derive(Clone,Copy)]
struct SubjectTile {
    key:u32,
    start:usize,
    end:usize,
    extent:ViewerExtent,
    word_start:usize,
    word_end:usize,
}

#[derive(Clone,Copy)]
pub(super) struct TilePair {tile:u32,class:Class}
#[derive(Clone,Copy)]
struct TilePlan {
    key:u32,range:GeometryPlan,extent:ViewerExtent,
    common_start:usize,common_end:usize,
    prefix_start:usize,prefix_end:usize,prefix_rows:usize,
}
// A plan's offset table is one longer than its number of tile pairs.
// Only mixed pairs have blocks. Coordinates are keyed by their exact f32
// bit patterns; an occupied cell alone does not establish mask equality.
#[derive(Clone,Copy)]
struct ExactTileMasks {pair_start:usize,pair_count:usize,offset_start:usize}
#[derive(Clone,Copy)]
struct GroupedTileMasks {pair_start:usize,pair_count:usize,offset_start:usize}

// Covers consecutive full, non-own tiles of one subject phase.
// Words are coalesced in first appearance order, not numerical order.
#[derive(Clone,Copy)]
struct BulkUnion{end:usize,phase:usize,start_word:usize,end_word:usize,rows:usize}

#[derive(Default)]
pub(super) struct TileCache {
    tick:Option<u32>,
    groups:HashMap<u32,ViewerExtent>,
    viewer_order:Vec<u32>,
    layout_epoch:Option<u64>,
    extent_publication:Option<u64>,
    #[cfg(test)]
    extent_rows_scanned:usize,
    dense_valid:bool,
    directory:Vec<u32>,
    plans:Vec<TilePlan>,
    pairs:Vec<TilePair>,
    common_runs:Vec<std::ops::Range<usize>>,
    common_bytes:Vec<u8>,
    common_owner:Option<Arc<Vec<u8>>>,
    common_retired:Vec<Arc<Vec<u8>>>,
    bulk_index:Vec<u32>,
    bulk_unions:Vec<BulkUnion>,
    bulk_words:Vec<TileWord>,
    subjects:Vec<SubjectTile>,
    // Kept separate so the disabled candidate does not enlarge SubjectTile.
    subject_bins:Vec<Option<Bin>>,
    row_tiles:Vec<usize>,
    words:Vec<TileWord>,
    // Second row per word, aligned with words. Only the word whose
    // first row is self can change order in the all-known own-tile path.
    word_seconds:Vec<u32>,
    dense_rows:Vec<u32>,
    exact_counts:HashMap<u64,usize>,
    exact_plans:HashMap<u64,ExactTileMasks>,
    exact_offsets:Vec<usize>,
    exact_blocks:Vec<GeometryBlock>,
    group_plans:HashMap<u32,GroupedTileMasks>,
    subgroup_plans:HashMap<u32,GroupedTileMasks>,
    // Scratch retained across publications; never read during fanout.
    subgroup_extents:HashMap<u32,ViewerExtent>,
    // The exact-position plans claim their viewers first. Residual
    // extents are recomputed per publication for the grouped fallback.
    group_remaining:HashMap<u32,ViewerExtent>,
    group_offsets:Vec<usize>,
    group_blocks:Vec<GroupBlock>,
    symmetric:symmetric::SymCache,
    temporal:temporal::TemporalCache,
}
impl TileCache {
    pub(super) fn invalidate(&mut self){self.tick=None;}

    // Keep at most two retired publication owners as allocation caches.
    // A live queued scatter plan may still reference either one. Never
    // mutate or copy it just to reclaim capacity.
    fn clear_common_bytes(&mut self){
        if let Some(owner)=self.common_owner.take(){
            match Arc::try_unwrap(owner){
                Ok(bytes)=>{if bytes.capacity()>self.common_bytes.capacity(){self.common_bytes=bytes;}}
                Err(owner)=>{if self.common_retired.len()<2{self.common_retired.push(owner);}}
            }
        }
        let mut i=0;
        while i<self.common_retired.len(){
            if Arc::strong_count(&self.common_retired[i])!=1{i+=1;continue;}
            let owner=self.common_retired.swap_remove(i);
            if let Some(bytes)=Arc::into_inner(owner){
                if bytes.capacity()>self.common_bytes.capacity(){self.common_bytes=bytes;}
            }
        }
        self.common_bytes.clear();
    }
    fn publish_common_bytes(&mut self){
        if !self.common_bytes.is_empty(){
            debug_assert!(self.common_owner.is_none());
            self.common_owner=Some(Arc::new(std::mem::take(&mut self.common_bytes)));
        }
    }
    fn common_slice(&self,start:usize,end:usize)->&[u8]{
        if let Some(owner)=&self.common_owner{&owner[start..end]}
        else{&self.common_bytes[start..end]}
    }
    fn clear_bulk_unions(&mut self){
        self.bulk_index.clear();self.bulk_unions.clear();self.bulk_words.clear();
    }

    // Merge only consecutive pairs so first-touch membership order
    // relative to mixed, shell and own-cell tiles is unchanged.
    // Admission requires real savings and rejects any duplicate ID.
    fn prepare_bulk_unions(&mut self){
        self.clear_bulk_unions();
        if self.words.is_empty(){return;}
        self.bulk_index.resize(self.pairs.len(),NO_PLAN);
        let mut slots=[0u16;DENSE_WORDS];
        for plan in &self.plans{
            let mut start=plan.range.start;
            while start<plan.range.end{
                let first=self.pairs[start];
                let tile=self.subjects[first.tile as usize];
                if !is_common(first.class,tile.key,plan.key)||tile.word_start==tile.word_end{
                    start+=1;continue;
                }
                let phase=tile.key as usize/(SIDE*SIDE);
                let mut end=start+1;
                while end<plan.range.end{
                    let p=self.pairs[end];let t=self.subjects[p.tile as usize];
                    if !is_common(p.class,t.key,plan.key)||t.word_start==t.word_end||
                        t.key as usize/(SIDE*SIDE)!=phase{break;}
                    end+=1;
                }
                if end-start<2{start=end;continue;}
                if self.bulk_unions.len()>=MAX_UNION_GROUPS{return;}
                let base=self.bulk_words.len();
                let mut original_words=0usize;
                let mut rows=0usize;
                let mut exact=true;
                for p in &self.pairs[start..end]{
                    let t=self.subjects[p.tile as usize];
                    rows+=t.end-t.start;
                    for &w in &self.words[t.word_start..t.word_end]{
                        original_words+=1;
                        let slot=&mut slots[w.word as usize];
                        if *slot==0{
                            if self.bulk_words.len()==MAX_UNION_WORDS{exact=false;break;}
                            self.bulk_words.push(w);
                            *slot=(self.bulk_words.len()-base) as u16;
                        }else{
                            let dst=&mut self.bulk_words[base+*slot as usize-1];
                            if dst.bits&w.bits!=0{exact=false;break;}
                            dst.bits|=w.bits;
                        }
                    }
                    if !exact{break;}
                }
                // The temporary directory is empty again even after a
                // failed/capacity-limited group. Never expose partial work.
                for w in &self.bulk_words[base..]{slots[w.word as usize]=0;}
                let merged=self.bulk_words.len()-base;
                if exact&&merged<original_words{
                    debug_assert_eq!(self.bulk_words[base..].iter()
                        .map(|w|w.bits.count_ones() as usize).sum::<usize>(),rows);
                    self.bulk_index[start]=self.bulk_unions.len() as u32;
                    self.bulk_unions.push(BulkUnion{end,phase,start_word:base,end_word:self.bulk_words.len(),rows});
                }else{self.bulk_words.truncate(base);}
                start=end;
                if self.bulk_words.len()>=MAX_UNION_WORDS{return;}
            }
        }
    }

    #[inline]
    fn bulk_union(&self,pair:usize)->Option<BulkUnion>{
        let index=*self.bulk_index.get(pair)? as usize;
        self.bulk_unions.get(index).copied()
    }

    // A temporal matrix is unnecessary if every actual viewer of
    // this tile will take an exact-position or interval representative.
    // Check the same ordered-pair identity as the consumer, not merely
    // a parent cell key. No membership or wire bytes are inferred.
    fn representative_covers(&self,plan:&TilePlan,grid:&Grid,t:SubjectTile)->bool{
        let same=|start:usize,count:usize|start==plan.range.start&&count==plan.range.end-plan.range.start;
        if self.group_plans.get(&plan.key).is_some_and(|p|same(p.pair_start,p.pair_count)){
            return true; // covers all residual viewers; exact plans cover the rest
        }
        if self.exact_plans.is_empty()&&self.subgroup_plans.is_empty(){return false;}
        (t.start..t.end).all(|row|{
            let x=grid.xs[row];let y=grid.ys[row];
            self.exact_plans.get(&position_key(x,y)).is_some_and(|p|same(p.pair_start,p.pair_count))||
            self.subgroup_plans.get(&viewer_quadrant_key(x,y)).is_some_and(|p|same(p.pair_start,p.pair_count))
        })
    }

    // Stable IDs are not slots. Only live snapshot rows are read,
    // either from the current tile's bitmap or with identity validation.
    fn rebuild_dense_rows(&mut self,grid:&Grid){
        self.dense_rows.resize(DENSE_IDS as usize,NO_PLAN);
        for (row,&id) in grid.ids.iter().enumerate(){
            if id<DENSE_IDS{self.dense_rows[id as usize]=row as u32;}
        }
        self.dense_valid=true;
    }
    #[inline]
    fn dense_row(&self,id:u32)->usize{self.dense_rows.get(id as usize).copied().unwrap_or(NO_PLAN) as usize}
    #[inline]
    fn word_rows(&self,phase:usize,word:usize,mut bits:u64,mut emit:impl FnMut(u32)){
        while bits!=0{
            let bit=bits.trailing_zeros() as usize;
            bits&=bits-1;
            emit(self.dense_rows[(word*64+bit)*PHASES+phase]);
        }
    }

    // One subject tile per occupied phase/cell. Each tile points into
    // the existing ordered grid, so there is no second STATE encoding.
    // Word summaries are ordered by first appearance, not word number:
    // this preserves the reference's first-touch LEAVE ordering.
    fn rebuild_subjects(&mut self,grid:&Grid) {
        self.layout_epoch=Some(grid.layout_epoch);self.dense_valid=false;
        self.extent_publication=Some(grid.geometry_publication);
        #[cfg(test)]
        {self.extent_rows_scanned+=grid.keys.len();}
        self.subjects.clear();
        self.words.clear();self.word_seconds.clear();
        let mut masks=[0u64;DENSE_WORDS];
        let mut touched=[0u16;DENSE_WORDS];
        let mut first=[0u32;DENSE_WORDS];
        let mut second=[u32::MAX;DENSE_WORDS];
        let mut start=0;
        while start<grid.keys.len(){
            let key=grid.keys[start];
            let mut end=start+1;
            let mut extent=ViewerExtent::new(grid.xs[start],grid.ys[start]);
            while end<grid.keys.len()&&grid.keys[end]==key {
                extent.add(grid.xs[end],grid.ys[end]);
                end+=1;
            }
            let word_start=self.words.len();
            if end-start>=MIN_BULK_ROWS {
                let mut n=0;
                let mut dense=true;
                for (offset,&id) in grid.ids[start..end].iter().enumerate() {
                    if id>=DENSE_IDS{dense=false;break;}
                    let (w,bit)=Membership::dense_location(id);
                    // Certify once at construction that every row maps
                    // to a distinct bit in its phase. Malformed/repeated
                    // identities cannot obtain a bulk summary.
                    if masks[w]&bit!=0{dense=false;break;}
                    if masks[w]==0{
                        touched[n]=w as u16;n+=1;
                        first[w]=(start+offset) as u32;second[w]=u32::MAX;
                    }else if second[w]==u32::MAX{
                        second[w]=(start+offset) as u32;
                    }
                    masks[w]|=bit;
                }
                // Only store summaries when at least two subject records
                // amortize each word. Scattered IDs use the normal path.
                if dense&&n*2<=end-start {
                    for &w in &touched[..n] {
                        self.words.push(TileWord{word:w,first:first[w as usize],bits:masks[w as usize]});
                        self.word_seconds.push(second[w as usize]);
                    }
                }
                for &w in &touched[..n]{masks[w as usize]=0;}
            }
            self.subjects.push(SubjectTile{key,start,end,extent,word_start,word_end:self.words.len()});
            start=end;
        }
        self.row_tiles.resize(GRID_ROWS+1,0);
        let mut at=0;
        for row in 0..=GRID_ROWS {
            while at<self.subjects.len()&&(self.subjects[at].key as usize/SIDE)<row{at+=1;}
            self.row_tiles[row]=at;
        }
    }

    #[inline]
    fn refresh_extent(t:&mut SubjectTile,grid:&Grid){
        let mut extent=ViewerExtent::new(grid.xs[t.start],grid.ys[t.start]);
        for i in t.start+1..t.end{extent.add(grid.xs[i],grid.ys[i]);}
        t.extent=extent;
    }
    fn extent_path(&self,grid:&Grid)->ExtentPath{
        if !grid.tile_extent_lookup.0{return ExtentPath::Reference;}
        // Existing grid rank tables already contain one bit per occupied
        // phase/cell. row_tiles[row] counts all tiles in preceding rows.
        // Their sum with rank(col) is exactly the subject tile ordinal.
        // There is no new row-to-tile vector, build pass or cache.
        if grid.structural_ready{
            match grid.lookup{
                GridLookup::Persistent if grid.persistent.initialized&&
                    grid.persistent.rows.len()==GRID_ROWS=>return ExtentPath::RankPersistent,
                GridLookup::Bitmap if grid.bitmap.rows.len()==GRID_ROWS=>return ExtentPath::RankBitmap,
                _=>{}
            }
        }
        let cutoff=extent_binary_cutoff(self.subjects.len());
        if exceeds_extent_cutoff(&grid.keys,&grid.wire_changes,cutoff){ExtentPath::Merge}
        else{ExtentPath::Binary}
    }
    #[inline]
    fn rank_tile(&self,grid:&Grid,row:usize,path:ExtentPath)->usize{
        let key=grid.keys[row] as usize;
        let phase_row=key/SIDE;
        let col=key%SIDE;
        let rank=match path{
            ExtentPath::RankPersistent=>grid.persistent.rows[phase_row].rank.rank(col),
            ExtentPath::RankBitmap=>grid.bitmap.rows[phase_row].rank(col),
            _=>unreachable!("rank lookup requires occupied-column index"),
        };
        let tile=self.row_tiles[phase_row]+rank;
        debug_assert!(tile<self.row_tiles[phase_row+1]);
        debug_assert_eq!(self.subjects[tile].key as usize,key);
        debug_assert!(self.subjects[tile].start<=row&&row<self.subjects[tile].end);
        tile
    }
    #[inline]
    fn locate_extent(&self,grid:&Grid,row:usize,next:usize,path:ExtentPath)->usize{
        match path{
            ExtentPath::Reference=>{
                let remaining=&self.subjects[next..];
                next+if remaining.first().is_some_and(|t|row<t.end){0}
                    else{remaining.partition_point(|t|t.end<=row)}
            }
            ExtentPath::RankPersistent|ExtentPath::RankBitmap=>{
                // Adjacent dirty tiles need not even read the rank table.
                if self.subjects.get(next).is_some_and(|t|row<t.end){next}
                else{self.rank_tile(grid,row,path)}
            }
            ExtentPath::Binary=>next+self.subjects[next..].partition_point(|t|t.end<=row),
            ExtentPath::Merge=>{
                // Monotone cursor: each examined tile is either skipped
                // permanently or refreshed once. At most T comparisons.
                let mut i=next;
                while self.subjects[i].end<=row{i+=1;}
                i
            }
        }
    }
    // The grid's exact structural reuse proof covers all row ranges,
    // phase/cell keys, IDs and slots. A complete immediate-successor
    // wire delta additionally covers every changed coordinate.
    // Preserve exactly the previous extents for all untouched tiles.
    fn refresh_subject_extents(&mut self,grid:&Grid){
        debug_assert_eq!(self.layout_epoch,Some(grid.layout_epoch));
        let delta=grid.tile_extent_delta.0&&grid.geometry_delta_valid&&
            self.extent_publication.and_then(|p|p.checked_add(1))==Some(grid.geometry_publication);
        if delta{
            // The journal is emitted in ascending row order, and the
            // subject tiles are disjoint, consecutive sorted row spans.
            // Jump over unaffected tiles. Recompute a dirty tile once,
            // even when many of its rows (or only its flags) changed.
            // Empty journals do not even select a lookup strategy.
            if grid.wire_changes.is_empty(){
                self.extent_publication=Some(grid.geometry_publication);
                return;
            }
            let path=self.extent_path(grid);
            let mut next=0usize;
            let mut covered_end=0usize;
            for &(row,_) in &grid.wire_changes{
                if row<covered_end{continue;}
                let index=self.locate_extent(grid,row,next,path);
                debug_assert!(index>=next);
                let t=&mut self.subjects[index];
                debug_assert!(t.start<=row&&row<t.end);
                Self::refresh_extent(t,grid);
                covered_end=t.end;
                next=index+1;
                #[cfg(test)]
                {self.extent_rows_scanned+=t.end-t.start;}
            }
        }else{
            for t in &mut self.subjects{Self::refresh_extent(t,grid);}
            #[cfg(test)]
            {self.extent_rows_scanned+=grid.keys.len();}
        }
        self.extent_publication=Some(grid.geometry_publication);
    }

    // One hash update per occupied phase/cell, not per player. The
    // first occurrence order matches the stable snapshot's row order.
    fn group_subjects(&mut self){
        self.viewer_order.clear();
        for t in &self.subjects{
            let key=t.key%(SIDE*SIDE) as u32;
            match self.groups.entry(key){
                std::collections::hash_map::Entry::Vacant(e)=>{
                    e.insert(t.extent);self.viewer_order.push(key);
                }
                std::collections::hash_map::Entry::Occupied(mut e)=>{
                    let g=e.get_mut();let s=t.extent;
                    g.min_x=g.min_x.min(s.min_x);g.max_x=g.max_x.max(s.max_x);
                    g.min_y=g.min_y.min(s.min_y);g.max_y=g.max_y.max(s.max_y);
                    g.count+=s.count;
                }
            }
        }
    }
}

#[inline]
fn viewer_cell(x:f32,y:f32)->u32 {cell(y)*SIDE as u32+cell(x)}

// A deterministic 2x2 partition INSIDE the already authoritative 25-unit
// viewer cell. Only the midpoint selects the subgroup; it never replaces
// exact native AOI masks or changes any network identity.
#[inline]
fn viewer_quadrant_key(x:f32,y:f32)->u32{
    let parent=viewer_cell(x,y);
    let col=parent%SIDE as u32;
    let row=parent/SIDE as u32;
    let right=u32::from(x>=(col as f32+0.5)*25.);
    let lower=u32::from(y>=(row as f32+0.5)*25.);
    (parent<<2)|(lower<<1)|right
}
#[inline]
fn is_common(class:Class,subject_key:u32,viewer_cell:u32)->bool{
    class==Class::Full&&subject_key%((SIDE*SIDE) as u32)!=viewer_cell
}

impl Grid {
    pub(crate) fn tile_threshold(&self)->usize{self.tile_threshold.0}
    pub(crate) fn tile_horizon_name(&self)->&'static str{self.tile_horizon.name()}
    #[cfg(test)]
    pub(crate) fn force_tile_horizon(&mut self,name:&str){
        self.tile_horizon=match name{"off"=>HorizonMode::Off,"stationary"=>HorizonMode::Stationary,"guarded"=>HorizonMode::Guarded,_=>panic!("unknown horizon mode")};
        self.tiles.temporal=temporal::TemporalCache::default();self.tiles.invalidate();
    }
    #[cfg(test)]
    pub(crate) fn tile_horizon_hits(&self)->usize{self.tiles.temporal.hits()}
    pub(crate) fn tile_preparation_name(&self)->&'static str{if self.tile_preparation.0{"certified"}else{"reference"}}
    #[cfg(test)]
    pub(crate) fn force_tile_preparation(&mut self,on:bool){self.tile_preparation=Preparation(on);self.tiles.invalidate();}
    #[cfg(test)]
    pub(crate) fn force_tile_extent_delta(&mut self,on:bool){self.tile_extent_delta=ExtentDelta(on);}
    #[cfg(test)]
    pub(crate) fn force_tile_extent_lookup(&mut self,on:bool){self.tile_extent_lookup=ExtentLookup(on);}
    #[cfg(test)]
    pub(crate) fn tile_extent_rows_scanned(&self)->usize{self.tiles.extent_rows_scanned}
    pub(crate) fn tile_bulk_name(&self)->&'static str{if self.tile_bulk.0{"partial"}else{"steady"}}
    fn effective_tile_representatives(&self)->RepresentativeMode{
        if self.view_reuse==super::reuse::Mode::Partial&&!self.tile_hybrid.0 {
            RepresentativeMode::Off
        }else{
            RepresentativeMode::configured()
        }
    }
    pub(crate) fn tile_representatives_name(&self)->&'static str{
        self.effective_tile_representatives().name()
    }
    pub(crate) fn tile_subgroup_name(&self)->&'static str{if split_groups_enabled(){"auto"}else{"off"}}
    pub(crate) fn tile_sym_name(&self)->&'static str{if self.tile_symmetric.0{"on"}else{"off"}}
    pub(crate) fn tile_state_order_name(&self)->&'static str{if self.tile_state_order.0{"common-first"}else{"reference"}}
    #[cfg(test)]
    pub(crate) fn force_tile_hybrid(&mut self,on:bool){self.tile_hybrid=HybridMode(on);self.tiles.invalidate();}
    #[cfg(test)]
    pub(crate) fn force_tile_bulk_union(&mut self,on:bool){self.tile_bulk_union=BulkUnionMode(on);self.tiles.invalidate();}
    #[cfg(test)]
    pub(crate) fn tile_bulk_union_count(&self)->usize{self.tiles.bulk_unions.len()}
    #[cfg(test)]
    pub(crate) fn force_tile_state_order(&mut self,on:bool){self.tile_state_order=StateOrder(on);self.tiles.invalidate();}
    #[cfg(test)]
    pub(crate) fn tile_common_count(&self,x:f32,y:f32,tick:u32)->usize{
        self.tile_geometry(x,y,tick).map_or(0,|(_,_,_,runs)|runs.iter().map(|r|r.len()).sum())
    }
    #[cfg(test)]
    pub(crate) fn force_tile_symmetric(&mut self,on:bool){self.tile_symmetric=SymMode(on);self.tiles.invalidate();}
    #[cfg(test)]
    pub(crate) fn tile_sym_count(&self)->usize{self.tiles.symmetric.count()}
    #[cfg(test)]
    pub(crate) fn force_tile_bulk(&mut self,on:bool){self.tile_bulk=BulkMode(on);self.tiles.invalidate();}
    #[cfg(test)]
    pub(crate) fn force_tile_aoi(&mut self,n:usize){self.tile_threshold=TileThreshold(n);self.tiles.invalidate();}
    #[cfg(test)]
    pub(crate) fn tile_plan_count(&self)->usize{self.tiles.plans.len()}
    #[cfg(test)]
    pub(crate) fn tile_bulk_ready(&self)->bool{!self.tiles.words.is_empty()}

    // Precompute authoritative mixed masks for repeated bit-identical
    // viewer positions. Full/shell regions already have the tile
    // certificates; there is no reason to recalculate their predicates.
    // The snapshot, phase, row order, IDs and coordinates are fresh each
    // publication. Nothing from this cache survives into the next tick.
    fn prepare_exact_tile_masks(&self,c:&mut TileCache,due:usize){
        c.exact_counts.clear();
        c.exact_plans.clear();
        c.exact_offsets.clear();
        c.exact_blocks.clear();
        if c.plans.iter().map(|p|p.extent.count).sum::<usize>()<256{return;}
        for (&x,&y) in self.xs.iter().zip(&self.ys){
            let cell=viewer_cell(x,y) as usize;
            let Some(&index)=c.directory.get(cell)else{continue;};
            let Some(plan)=c.plans.get(index as usize)else{continue;};
            if plan.key as usize!=cell||!plan.extent.contains(x,y){continue;}
            *c.exact_counts.entry(position_key(x,y)).or_insert(0)+=1;
        }
        let mut repeated:Vec<(usize,u64)>=c.exact_counts.iter()
            .filter_map(|(&key,&count)|(count>=MIN_EXACT_VIEWERS).then_some((count,key)))
            .collect();
        repeated.sort_unstable_by(|a,b|b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        for &(cnt,key) in repeated.iter().take(MAX_EXACT_PLANS){
            let x=f32::from_bits((key>>32) as u32);
            let y=f32::from_bits(key as u32);
            let cell=viewer_cell(x,y) as usize;
            let index=c.directory[cell] as usize;
            let plan=c.plans[index];
            let pair_count=plan.range.end-plan.range.start;
            if pair_count+1>MAX_EXACT_OFFSETS-c.exact_offsets.len(){continue;}
            // Compare modeled exact-lane work before materializing a
            // representative. Charged setup covers pair offsets and
            // one lookup per follower; fall back when the duplicated
            // geometry is too small to amortize those operations.
            let mixed_lanes=c.pairs[plan.range.start..plan.range.end].iter()
                .filter(|pair|pair.class==Class::Mixed)
                .map(|pair|{
                    let tile=c.subjects[pair.tile as usize];
                    tile.end-tile.start
                }).sum::<usize>();
            let independent_work=cnt.saturating_mul(mixed_lanes);
            let representative_work=mixed_lanes.saturating_add(pair_count*2)
                .saturating_add(cnt*4);
            if mixed_lanes<64||representative_work>=independent_work{continue;}
            let offset_start=c.exact_offsets.len();
            let block_start=c.exact_blocks.len();
            let mut overflow=false;
            for pair in &c.pairs[plan.range.start..plan.range.end]{
                c.exact_offsets.push(c.exact_blocks.len());
                if pair.class!=Class::Mixed{continue;}
                let subject=c.subjects[pair.tile as usize];
                let phase=subject.key as usize/(SIDE*SIDE);
                let radius_sq=if phase==due{24025.0}else{2500.0};
                self.walk_blocks(subject.start,subject.end,phase,|mut block|{
                    if overflow{return;}
                    self.classify_block(&mut block,false,x,y,radius_sq);
                    if block.outer!=0{
                        if c.exact_blocks.len()==MAX_EXACT_BLOCKS{overflow=true;}
                        else{c.exact_blocks.push(block);}
                    }
                });
                if overflow{break;}
            }
            if overflow{
                c.exact_offsets.truncate(offset_start);
                c.exact_blocks.truncate(block_start);
                continue;
            }
            c.exact_offsets.push(c.exact_blocks.len());
            c.exact_plans.insert(key,ExactTileMasks{
                pair_start:plan.range.start,pair_count,offset_start
            });
        }
        c.exact_counts.clear();
    }


    // Subdivision-wide interval geometry for different viewer coordinates.
    // GroupBlock::classify proves definite full, shell and outside bits
    // using occupied extrema; resolve() only evaluates uncertain lanes.
    // Predicted costs charge one mask construction, pair/offset setup,
    // and every follower's remaining exact work. Dense uncertain blocks
    // are charged their full lane count because resolve() does so.
    // A group-only cache is an immutable snapshot of interval-classified
    // blocks. Offsets locate precisely the source tile-pair sequence; the
    // real viewer retains its own membership, history, self exclusion,
    // reliable frames, and packet header.
    fn append_group_masks(&self,c:&mut TileCache,plan:TilePlan,
            extent:ViewerExtent,due:usize)->Option<(GroupedTileMasks,usize,usize)>{
        let pair_count=plan.range.end-plan.range.start;
        if pair_count+1>MAX_GROUP_OFFSETS.saturating_sub(c.group_offsets.len()){return None;}
        let offset_start=c.group_offsets.len();
        let block_start=c.group_blocks.len();
        let mut mixed_lanes=0usize;
        let mut unresolved_work=0usize;
        let mut overflow=false;
        for pair in &c.pairs[plan.range.start..plan.range.end]{
            c.group_offsets.push(c.group_blocks.len());
            if pair.class!=Class::Mixed{continue;}
            let subject=c.subjects[pair.tile as usize];
            mixed_lanes+=subject.end-subject.start;
            let phase=subject.key as usize/(SIDE*SIDE);
            let radius_sq=if phase==due{24025.0}else{2500.0};
            self.walk_blocks(subject.start,subject.end,phase,|block|{
                if overflow{return;}
                let fixed=GroupBlock::classify(block,false,extent,&self.xs,&self.ys,radius_sq);
                let unknown=fixed.uncertain.count_ones() as usize;
                unresolved_work+=if unknown>4{block.len as usize}else{unknown};
                if c.group_blocks.len()==MAX_GROUP_BLOCKS{overflow=true;}
                else{c.group_blocks.push(fixed);}
            });
            if overflow{break;}
        }
        if overflow{
            c.group_offsets.truncate(offset_start);
            c.group_blocks.truncate(block_start);
            return None;
        }
        c.group_offsets.push(c.group_blocks.len());
        Some((GroupedTileMasks{pair_start:plan.range.start,pair_count,offset_start},
            mixed_lanes,unresolved_work))
    }
    fn undo_group_masks(c:&mut TileCache,mask:GroupedTileMasks){
        let block_start=c.group_offsets[mask.offset_start];
        c.group_offsets.truncate(mask.offset_start);
        c.group_blocks.truncate(block_start);
    }
    // Conservative admission model, not a claim of measured CPU cycles:
    // one interval classification, unresolved exact lanes for each viewer,
    // and pair-offset/dispatch bookkeeping. A split is used only when
    // this estimate beats the exact independent fallback.
    #[inline]
    fn group_cost(followers:usize,mixed_lanes:usize,
                  unresolved:usize,pair_count:usize)->usize{
        mixed_lanes.saturating_mul(3)
            .saturating_add(unresolved.saturating_mul(followers))
            .saturating_add(pair_count.saturating_mul(2))
            .saturating_add(followers.saturating_mul(4))
    }

    // Compare independent, whole-cell and combined quadrant plans.
    // The split is a disjoint partition of exactly the uncovered viewers.
    // Prefer the unsplit plan on ties; never publish a partially built
    // candidate. The modeled work is not a calibrated cycle count.
    // Preparation/offset/block/plan caps limit the admitted search space.
    fn prepare_grouped_tile_masks(&self,c:&mut TileCache,due:usize){
        c.group_plans.clear();c.subgroup_plans.clear();
        c.group_offsets.clear();c.group_blocks.clear();
        let mut split_extents=std::mem::take(&mut c.subgroup_extents);
        split_extents.clear();
        let mut residual=std::mem::take(&mut c.group_remaining);
        residual.clear();
        let has_exact=!c.exact_plans.is_empty();
        let split=split_groups_enabled();
        // Only viewers WITHOUT an exact shared plan need grouped masks.
        // In an all-coincident hotspot this avoids rebuilding a second
        // (unused) expensive mixed-geometry representation every tick.
        // When no exact plan exists, reuse the already built cell extent
        // without an extra residual hash-table pass.
        if has_exact||split {
            for (&x,&y) in self.xs.iter().zip(&self.ys){
                let parent=viewer_cell(x,y);
                let Some(&index)=c.directory.get(parent as usize)else{continue;};
                let Some(plan)=c.plans.get(index as usize)else{continue;};
                if plan.key!=parent{continue;}
                if has_exact&&c.exact_plans.contains_key(&position_key(x,y)){continue;}
                if has_exact{
                    residual.entry(parent).and_modify(|v|v.add(x,y))
                        .or_insert_with(||ViewerExtent::new(x,y));
                }
                if split&&plan.extent.count>=MIN_SPLIT_VIEWERS&&
                    ((plan.extent.max_x-plan.extent.min_x)>=10.||
                     (plan.extent.max_y-plan.extent.min_y)>=10.){
                    let key=viewer_quadrant_key(x,y);
                    split_extents.entry(key).and_modify(|v|v.add(x,y))
                        .or_insert_with(||ViewerExtent::new(x,y));
                }
            }
        }
        let mut chosen=0usize;
        let mut prepared_lanes=0usize;
        for index in 0..c.plans.len(){
            if chosen>=MAX_GROUP_PLANS{break;}
            let plan=c.plans[index];
            let extent=if has_exact {
                let Some(e)=residual.get(&plan.key).copied()else{continue;};
                e
            }else{plan.extent};
            if extent.count<MIN_GROUP_VIEWERS{continue;}
            let pair_count=plan.range.end-plan.range.start;
            if pair_count+1>MAX_GROUP_OFFSETS.saturating_sub(c.group_offsets.len()){continue;}
            let potential=c.pairs[plan.range.start..plan.range.end].iter()
                .filter(|pair|pair.class==Class::Mixed)
                .map(|pair|{
                    let t=c.subjects[pair.tile as usize];
                    t.end-t.start
                }).sum::<usize>();
            if potential<64{continue;}
            if potential>MAX_GROUP_PREP_LANES.saturating_sub(prepared_lanes){break;}
            prepared_lanes+=potential;
            let Some((whole,mixed,unresolved))=
                self.append_group_masks(c,plan,extent,due)else{continue;};
            let base_offset=whole.offset_start;
            let base_block=c.group_offsets[base_offset];
            let independent=extent.count.saturating_mul(mixed);
            let whole_cost=Self::group_cost(extent.count,mixed,unresolved,pair_count);
            let keep_whole=whole_cost<independent;
            let best=whole_cost.min(independent);
            if !keep_whole{Self::undo_group_masks(c,whole);}
            let child_offset=c.group_offsets.len();
            let child_block=c.group_blocks.len();

            // Compute the cheapest possible split before doing interval
            // classification. Zero unresolved lanes is a lower bound.
            // Charge one additional lookup per uncovered viewer.
            let mut quarters=[None;4];
            let mut covered=0usize;
            let mut occupied=0usize;
            let mut trials=0usize;
            let mut lower=extent.count;
            if split&&extent.count>=MIN_SPLIT_VIEWERS{
                for q in 0..4u32{
                    let key=(plan.key<<2)|q;
                    let Some(e)=split_extents.get(&key).copied()else{continue;};
                    quarters[q as usize]=Some((key,e));
                    occupied+=1;
                    covered+=e.count;
                    let exact=e.count.saturating_mul(mixed);
                    let cost=Self::group_cost(e.count,mixed,0,pair_count);
                    let eligible=e.count>=MIN_GROUP_VIEWERS&&cost<exact;
                    trials+=usize::from(eligible);
                    lower=lower.saturating_add(if eligible{cost}else{exact});
                }
            }

            let mut children=[None;4];
            let mut child_count=0usize;
            let mut split_cost=extent.count;
            let mut complete=false;
            // Only admit a full candidate comparison if the worst-case
            // prep and number of resident child plans fit the remaining
            // budget. Memory cap failures also reject the entire split.
            if covered==extent.count&&occupied>=2&&trials!=0&&lower<best
                &&trials<=MAX_GROUP_PLANS-chosen
                &&potential.saturating_mul(trials)<=MAX_GROUP_PREP_LANES.saturating_sub(prepared_lanes){
                complete=true;
                for (key,e) in quarters.into_iter().flatten(){
                    let exact=e.count.saturating_mul(mixed);
                    if e.count<MIN_GROUP_VIEWERS||
                        Self::group_cost(e.count,mixed,0,pair_count)>=exact{
                        split_cost=split_cost.saturating_add(exact);
                        continue;
                    }
                    prepared_lanes+=potential;
                    let Some((sub,n,unknown))=self.append_group_masks(c,plan,e,due)else{
                        complete=false;break;
                    };
                    debug_assert_eq!(n,mixed);
                    let cost=Self::group_cost(e.count,n,unknown,pair_count);
                    if cost<exact{
                        children[child_count]=Some((key,sub));
                        child_count+=1;
                        split_cost=split_cost.saturating_add(cost);
                    }else{
                        Self::undo_group_masks(c,sub);
                        split_cost=split_cost.saturating_add(exact);
                    }
                }
            }

            if complete&&child_count!=0&&split_cost<best{
                // Children were built after the parent. If the parent
                // loses, compact the temporary suffix once and repair
                // its absolute block offsets. No recipient sees either
                // candidate until all indices have been fixed.
                let drop_offsets=child_offset-base_offset;
                let drop_blocks=child_block-base_block;
                if keep_whole{
                    let end=c.group_offsets.len();
                    c.group_offsets.copy_within(child_offset..end,base_offset);
                    c.group_offsets.truncate(end-drop_offsets);
                    for offset in &mut c.group_offsets[base_offset..]{*offset-=drop_blocks;}
                    let end=c.group_blocks.len();
                    c.group_blocks.copy_within(child_block..end,base_block);
                    c.group_blocks.truncate(end-drop_blocks);
                }
                for (key,mut sub) in children.into_iter().flatten(){
                    sub.offset_start-=drop_offsets;
                    c.subgroup_plans.insert(key,sub);
                }
                chosen+=child_count;
            }else{
                c.group_offsets.truncate(child_offset);
                c.group_blocks.truncate(child_block);
                if keep_whole{
                    c.group_plans.insert(plan.key,whole);
                    chosen+=1;
                }
            }
        }
        split_extents.clear();
        c.subgroup_extents=split_extents;
        residual.clear();
        c.group_remaining=residual;
    }

    pub(super) fn prepare_tiles(&mut self,tick:u32) {
        let threshold=self.tile_threshold.0;
        if threshold==0{return;}
        let mut c=std::mem::take(&mut self.tiles);
        c.tick=None;
        let certified=self.tile_preparation.0;
        let bin_lookup=certified&&bin_lookup_enabled();
        static COUNTERS:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
        let sampled=*COUNTERS.get_or_init(||std::env::var("TIDE_FANOUT_COUNTERS").as_deref()==Ok("1"))&&tick%101==0;
        let started=sampled.then(std::time::Instant::now);
        let (mut eligible,mut resolved,mut mixed_pair_lanes)=(0u64,0u64,0u64);
        if certified{
            // Only published keys can have a non-sentinel directory
            // entry. Clear those keys, including when the next tick is sparse.
            for plan in &c.plans{c.directory[plan.key as usize]=NO_PLAN;}
        }
        c.groups.clear();c.plans.clear();c.pairs.clear();c.common_runs.clear();c.clear_common_bytes();c.symmetric.clear();
        c.clear_bulk_unions();
        c.exact_plans.clear();c.exact_blocks.clear();c.exact_offsets.clear();
        c.group_plans.clear();c.subgroup_plans.clear();
        c.group_blocks.clear();c.group_offsets.clear();
        if certified{
            if c.layout_epoch==Some(self.layout_epoch){
                c.refresh_subject_extents(self);
            }else{c.rebuild_subjects(self);}
            c.group_subjects();
        }else{
            for (&x,&y) in self.xs.iter().zip(&self.ys) {
                c.groups.entry(viewer_cell(x,y)).and_modify(|e|e.add(x,y))
                    .or_insert_with(||ViewerExtent::new(x,y));
            }
        }
        // Reference avoids subject summaries entirely in sparse worlds;
        // certified amortizes them via tile aggregation and epoch reuse.
        if !c.groups.values().any(|e|e.count>=threshold){
            if !certified{
                // Reference sparse preparation discards plan keys; a
                // later switch in tests must not revive their entries.
                c.directory.fill(NO_PLAN);
            }
            c.temporal.clear_refs();
            if let Some(start)=started{
                eprintln!("tile_prep_sample tick={} bin={} us={} eligible=0 resolved=0 mixed_pair_lanes=0",tick,bin_lookup as u8,start.elapsed().as_micros());
            }
            c.groups.clear();c.tick=Some(tick);self.tiles=c;return;
        }
        if !certified{c.rebuild_subjects(self);}
        c.subject_bins.clear();
        if bin_lookup{
            c.subject_bins.extend(c.subjects.iter().map(|t|occupied_bin(t.extent)));
        }
        // The own-cell steady-state path also needs an exact ID-to-row index.
        if !certified||!c.dense_valid{c.rebuild_dense_rows(self);}
        c.directory.resize(SIDE*SIDE,NO_PLAN);
        if !certified{c.directory.fill(NO_PLAN);}
        let due=tick as usize%PHASES;
        // Stable snapshot order, bounded by a fixed pair budget. Union
        // query windows enclose ALL viewers in the actual occupied cell,
        // including when their exact rectangular windows differ.
        let viewer_count=if certified{c.viewer_order.len()}else{self.xs.len()};
        for i in 0..viewer_count {
            let key=if certified{c.viewer_order[i]}else{viewer_cell(self.xs[i],self.ys[i])};
            let Some(extent)=c.groups.remove(&key)else{continue;};
            if extent.count<threshold{continue;}
            if c.plans.len()>=MAX_SHARED_PLANS||c.pairs.len()>=MAX_PAIRS{break;}
            let viewer_bin=if bin_lookup{occupied_bin(extent)}else{None};
            let start=c.pairs.len();
            let mut candidates=0usize;
            let mut overflow=false;
            'phases: for phase in 0..PHASES {
                let radius=if phase==due{155.}else{50.};
                let lower=Window::new(extent.min_x,extent.min_y,radius);
                let upper=Window::new(extent.max_x,extent.max_y,radius);
                let r2=lower.radius_sq;
                for row in self.scan_rows(phase,lower.ly,upper.hy) {
                    let base=c.row_tiles[row];
                    let tiles=&c.subjects[base..c.row_tiles[row+1]];
                    let a=tiles.partition_point(|t|t.key as usize%SIDE<lower.lo);
                    let b=tiles.partition_point(|t|t.key as usize%SIDE<=upper.hi);
                    for (offset,t) in tiles[a..b].iter().enumerate() {
                        let mut class=if certified{coarse_class(t.key,key,r2)}else{Class::Mixed};
                        if class==Class::Mixed{
                            if let Some(v)=viewer_bin{
                                if let Some(s)=c.subject_bins[base+a+offset]{
                                    class=bin_class(s,v,r2);
                                    if sampled{
                                        eligible+=1;
                                        resolved+=(class!=Class::Mixed) as u64;
                                    }
                                }
                            }
                            if class==Class::Mixed{class=classify(t.extent,extent,r2);}
                        }
                        if sampled&&class==Class::Mixed{
                            // Upper bound on lane work represented by mixed
                            // pairs, not actual lanes executed by the scanner.
                            mixed_pair_lanes+=extent.count as u64*(t.end-t.start) as u64;
                        }
                        if class==Class::Outside{continue;}
                        if c.pairs.len()==MAX_PAIRS{overflow=true;break 'phases;}
                        candidates+=t.end-t.start;
                        c.pairs.push(TilePair{tile:(base+a+offset) as u32,class});
                    }
                }
            }
            if overflow{c.pairs.truncate(start);break;}
            // Every full, non-own-cell tile is common to ALL viewers
            // of this plan, regardless of viewer identity or history.
            // Exclude every phase of the own cell so the prefix is also
            // identical across the four viewer phases. Merge adjacent
            // ranges only inside the current plan, never across plans.
            let common_start=c.common_runs.len();
            if self.tile_state_order.0{
                for pair in &c.pairs[start..]{
                    let t=c.subjects[pair.tile as usize];
                    if !is_common(pair.class,t.key,key){continue;}
                    if c.common_runs.len()>common_start{
                        append_run(&mut c.common_runs,t.start,t.end);
                    }else{c.common_runs.push(t.start..t.end);}
                }
            }
            // Copy the common STATE records once for the publication.
            // Each viewer may have a different reliable prefix and packet
            // offset, but its first common_rows STATE ordinals are equal.
            let prefix_start=c.common_bytes.len();
            let mut prefix_rows=0usize;
            if extent.count>=32{
                let rows=c.common_runs[common_start..].iter().map(|r|r.len()).sum::<usize>();
                if rows>=MIN_COMMON_PREFIX_ROWS &&
                    rows<=MAX_COMMON_PREFIX_BYTES.saturating_sub(prefix_start)/13 {
                    for run in &c.common_runs[common_start..]{
                        c.common_bytes.extend_from_slice(self.wire[run.clone()].as_flattened());
                    }
                    prefix_rows=rows;
                }
            }
            c.directory[key as usize]=c.plans.len() as u32;
            c.plans.push(TilePlan{key,range:GeometryPlan{start,end:c.pairs.len(),candidates},extent,
                common_start,common_end:c.common_runs.len(),
                prefix_start,prefix_end:c.common_bytes.len(),prefix_rows});
        }
        c.groups.clear();
        if self.tile_bulk_union.0&&self.tile_state_order.0{c.prepare_bulk_unions();}
        // Historical partial mode selected one engine globally. The
        // hybrid mode uses cost-admitted representatives for covered
        // cohorts and temporal/word certificates only as fallbacks.
        let representatives=self.effective_tile_representatives();
        if representatives.exact(){self.prepare_exact_tile_masks(&mut c,due);}
        if representatives.grouped(){self.prepare_grouped_tile_masks(&mut c,due);}
        if sampled{
            eprintln!("tile_representative_sample tick={tick} exact={} exact_blocks={} exact_offsets={} whole_groups={} split_groups={} grouped_blocks={} grouped_offsets={}",
                c.exact_plans.len(),c.exact_blocks.len(),c.exact_offsets.len(),
                c.group_plans.len(),c.subgroup_plans.len(),
                c.group_blocks.len(),c.group_offsets.len());
        }
        if self.tile_horizon.enabled(){
            // Independent A/B modes: avoid building a second mixed
            // matrix cache on top of temporal certificates.
            let mut temporal=std::mem::take(&mut c.temporal);
            temporal.prepare(&c,self,due,self.tile_horizon);
            c.temporal=temporal;
        }else if self.tile_symmetric.0{
            let mut symmetric=std::mem::take(&mut c.symmetric);
            symmetric.rebuild(&c,self,due);
            c.symmetric=symmetric;
        }
        if let Some(start)=started{
            eprintln!("tile_prep_sample tick={} bin={} us={} eligible={} resolved={} mixed_pair_lanes={}",tick,bin_lookup as u8,start.elapsed().as_micros(),eligible,resolved,mixed_pair_lanes);
        }
        if self.tile_common_scatter.0{c.publish_common_bytes();}
        c.tick=Some(tick);self.tiles=c;
    }

    // The key is resolved after View::build commits a tile plan; callers
    // additionally validate its exact number of common STATE ordinals.
    #[inline]
    pub(crate) fn tile_common_prefix(&self,key:u32,tick:u32)->Option<(&[u8],usize)>{
        if self.tiles.tick!=Some(tick){return None;}
        let index=*self.tiles.directory.get(key as usize)? as usize;
        let plan=self.tiles.plans.get(index)?;
        if plan.key!=key||plan.prefix_rows==0{return None;}
        Some((self.tiles.common_slice(plan.prefix_start,plan.prefix_end),plan.prefix_rows))
    }

    // The View's common-prefix certificate is set only after appending
    // the exact shared runs. The same immutable publication supplies
    // raw prefix bytes, their owner and the number of STATE ordinals.
    #[inline]
    pub(crate) fn tile_owned_prefix(&self,key:u32,tick:u32)->Option<super::CommonPrefix<'_>>{
        if self.tiles.tick!=Some(tick){return None;}
        let index=*self.tiles.directory.get(key as usize)? as usize;
        let plan=self.tiles.plans.get(index)?;
        if plan.key!=key||plan.prefix_rows==0{return None;}
        Some(super::CommonPrefix{
            bytes:self.tiles.common_slice(plan.prefix_start,plan.prefix_end),
            owner:self.tiles.common_owner.as_ref(),start:plan.prefix_start,
            rows:plan.prefix_rows,
        })
    }

    #[inline]
    pub(super) fn tile_geometry(&self,x:f32,y:f32,tick:u32)->Option<(usize,usize,&[TilePair],&[std::ops::Range<usize>])>{
        if self.tile_threshold.0==0||self.tiles.tick!=Some(tick)||self.tiles.plans.is_empty(){return None;}
        let key=viewer_cell(x,y);
        let index=self.tiles.directory[key as usize] as usize;
        let plan=self.tiles.plans.get(index)?;
        if plan.key!=key||!plan.extent.contains(x,y){return None;}
        Some((plan.range.candidates,plan.range.start,&self.tiles.pairs[plan.range.start..plan.range.end],
              &self.tiles.common_runs[plan.common_start..plan.common_end]))
    }
}

// Keys identify ordered lanes relative to their subject cell. The geometry
// revision covers changes in identity, order and coordinate bits in that cell.
#[derive(Clone, Copy, PartialEq, Eq)]
struct LaneKey {
    revision: u64,
    cell: u32,
    offset: usize,
    len: u8,
    due: bool,
    x: u32,
    y: u32,
}
#[derive(Default)]
pub(super) struct PartialMasks {
    slots: [Option<(LaneKey, (u16,u16))>; 32],
    hit_lanes: u64,
    missed_lanes: u64,
}
impl PartialMasks {
    pub(super) fn counts(&self) -> (u64,u64) { (self.hit_lanes,self.missed_lanes) }
    fn resolve(&mut self, key: LaneKey, compute: impl FnOnce() -> (u16,u16)) -> (u16,u16) {
        let hash = (key.cell as usize).wrapping_mul(2654435761) ^
            (key.cell as usize / (SIDE*SIDE)).wrapping_mul(7) ^
            (key.offset / LANES).wrapping_mul(11) ^ (key.due as usize * 17);
        let slot = &mut self.slots[hash % 32];
        if let Some((previous, masks)) = *slot {
            if previous == key {
                self.hit_lanes += u64::from(key.len);
                return masks;
            }
        }
        let masks = compute();
        *slot = Some((key, masks));
        self.missed_lanes += u64::from(key.len);
        masks
    }
}

impl View {
    // Fast all-known group: one validation per unique membership word.
    // The complete group is checked BEFORE touching due_next. On a miss
    // the ordinary tile loop handles all INFO and retention transitions.
    #[inline]
    fn apply_known_union<const COUNT:bool>(&mut self,group:BulkUnion,grid:&Grid,due:usize)->bool{
        let known=&self.known[group.phase];
        if known.layout!=WordLayout::Dense||self.due_next.layout!=WordLayout::Dense{return false;}
        let words=&grid.tiles.bulk_words[group.start_word..group.end_word];
        if !words.iter().all(|w|known.bits.get(w.word as usize).copied().unwrap_or(0)&w.bits==w.bits){
            return false;
        }
        if group.phase==due{
            for w in words{self.due_next.insert_dense_word(w.word as usize,w.bits);}
        }
        // All group's STATE ranges are already in the shared common
        // prefix. Only count them, not append another copy.
        if COUNT{self.state_count+=group.rows;}
        true
    }

    // Own-cell geometry is fully accepted: padded cell diagonal 1458 < 2500.
    // Avoid a lane walk when all other identities are already known. The
    // self record must be omitted from STATE, due membership and INFO.
    // Ordering of a word first touched by the self row is repaired using
    // the first remaining row, preserving subsequent LEAVE order.
    #[inline]
    fn bulk_own_full<const COUNT:bool>(&mut self,t:SubjectTile,phase:usize,
            grid:&Grid,due:usize,self_id:u32,self_row:usize)->bool{
        if t.word_start==t.word_end||self_row<t.start||self_row>=t.end||
            grid.ids.get(self_row)!=Some(&self_id)||
            self.known[phase].layout!=WordLayout::Dense||
            self.due_next.layout!=WordLayout::Dense{return false;}
        let words=&grid.tiles.words[t.word_start..t.word_end];
        // rebuild_subjects certifies distinct bits and records first
        // and second occurrence in increasing row order. Layout epoch
        // reuse retains exactly those IDs and row ranges. No per-viewer
        // population count, scratch array or comparison sort is needed.
        debug_assert_eq!(words.iter().map(|w|w.bits.count_ones() as usize).sum::<usize>(),t.end-t.start);
        let (own_word,own_bit)=Membership::dense_location(self_id);
        let mut own=None;
        for (i,w) in words.iter().enumerate(){
            let word=w.word as usize;
            let known=self.known[phase].bits.get(word).copied().unwrap_or(0);
            let accepted=if word==own_word{
                if w.bits&own_bit==0||known&own_bit!=0{return false;}
                own=Some(i);w.bits&!own_bit
            }else{w.bits};
            if known&accepted!=accepted{return false;}
        }
        let Some(i)=own else{return false;};
        if phase==due{
            let w=words[i];
            let bits=w.bits&!own_bit;
            let first=if w.first as usize==self_row{
                grid.tiles.word_seconds[t.word_start+i]
            }else{w.first};
            debug_assert!(bits==0||first!=u32::MAX);
            // All unaffected first-touch keys are already increasing.
            // Remove the self word, then insert its repaired key once.
            // A word containing only self disappears altogether.
            let mut repair=if bits!=0{Some((first,w.word as usize,bits))}else{None};
            for (j,w) in words.iter().enumerate(){
                if j==i{continue;}
                if repair.is_some_and(|(first,_,_)|first<w.first){
                    let (_,word,bits)=repair.take().unwrap();
                    self.due_next.insert_dense_word(word,bits);
                }
                self.due_next.insert_dense_word(w.word as usize,w.bits);
            }
            if let Some((_,word,bits))=repair{
                self.due_next.insert_dense_word(word,bits);
            }
        }
        measure_view!(self,run_ns,{
            if t.start<self_row{append_run(&mut self.runs,t.start,self_row);}
            if self_row+1<t.end{append_run(&mut self.runs,self_row+1,t.end);}
        });
        if COUNT{self.state_count+=t.end-t.start-1;}
        true
    }

    // The steady-state dense fast path avoids visiting any subject ID
    // individually. If a fresh ID exists, use ordinary ordered membership
    // and INFO emission. If a shell tile has no known IDs, skip all of it.
    // Exclude the viewer's own cell/phase from bulk handling: this also
    // avoids changing the order of a first-touch word after self removal.
    #[inline]
    fn bulk_tile<const COUNT:bool,const EMIT:bool>(&mut self,t:SubjectTile,phase:usize,
                                   class:Class,grid:&Grid,due:usize)->bool{
        if t.word_start==t.word_end||class==Class::Mixed{return false;}
        let known=&self.known[phase];
        if known.layout!=WordLayout::Dense||self.due_next.layout!=WordLayout::Dense{return false;}
        let words=&grid.tiles.words[t.word_start..t.word_end];
        let mut all=true;
        let mut any=false;
        for w in words {
            let present=known.bits.get(w.word as usize).copied().unwrap_or(0)&w.bits;
            if present!=w.bits{
                if class==Class::Full{return false;}
                all=false;
            }
            any|=present!=0;
        }
        if !all{return class==Class::Shell&&!any;}
        if phase==due {
            for w in words{self.due_next.insert_dense_word(w.word as usize,w.bits);}
        }
        if EMIT{measure_view!(self, run_ns, append_run(&mut self.runs,t.start,t.end));}
        if COUNT{self.state_count+=t.end-t.start;}
        true
    }

    // Full tiles enumerate only fresh INFO records. A retention shell
    // enumerates the smaller of accepted/rejected rows. Publish words
    // in first-accepted-row order so LEAVE ordering stays identical.
    // The minority is bounded; larger sets use the original lane path.
    #[inline]
    fn bulk_partial<const COUNT:bool,const EMIT:bool>(&mut self,t:SubjectTile,phase:usize,class:Class,
                                      cold:&[Option<PlayerCold>],grid:&Grid,due:usize)->bool{
        if t.word_start==t.word_end||class==Class::Mixed{return false;}
        let known=&self.known[phase];
        if known.layout!=WordLayout::Dense||self.due_next.layout!=WordLayout::Dense{return false;}
        let words=&grid.tiles.words[t.word_start..t.word_end];
        let n=t.end-t.start;
        let mut present=0usize;
        for w in words{
            present+=(known.bits.get(w.word as usize).copied().unwrap_or(0)&w.bits).count_ones() as usize;
        }
        let missing=n-present;
        debug_assert!(self.left.is_empty());
        let limit=64usize.min(n/4);
        if class==Class::Full{
            if missing>limit{return false;}
            if missing!=0{
                for w in words{
                    let fresh=w.bits&!known.bits.get(w.word as usize).copied().unwrap_or(0);
                    grid.tiles.word_rows(phase,w.word as usize,fresh,|r|self.left.push(r));
                }
                self.left.sort_unstable();
                measure_view!(self, info_ns, for &r in &self.left{grid.append_info(cold,r as usize,&mut self.events);});
                self.left.clear();
            }
            if phase==due{
                for w in words{self.due_next.insert_dense_word(w.word as usize,w.bits);}
            }else if missing!=0{
                for w in words{self.known[phase].insert_dense_word(w.word as usize,w.bits);}
            }
            if EMIT{measure_view!(self, run_ns, append_run(&mut self.runs,t.start,t.end));}
            if COUNT{self.state_count+=n;}
            return true;
        }
        debug_assert!(class==Class::Shell&&phase==due);
        if present==0{return true;}
        if missing==0{
            for w in words{self.due_next.insert_dense_word(w.word as usize,w.bits);}
            if EMIT{measure_view!(self, run_ns, append_run(&mut self.runs,t.start,t.end));}
            if COUNT{self.state_count+=n;}
            return true;
        }
        if present.min(missing)>limit{return false;}
        let holes=missing<present;
        // Bounded stack scratch. No per-tile allocation.
        let mut pending=[TileWord{word:0,first:0,bits:0};DENSE_WORDS];
        let mut used=0;
        for w in words{
            let word=w.word as usize;
            let live=known.bits.get(word).copied().unwrap_or(0)&w.bits;
            let selected=if holes{w.bits&!live}else{live};
            grid.tiles.word_rows(phase,word,selected,|r|self.left.push(r));
            if live==0{continue;}
            let first_bit=Membership::dense_location(grid.ids[w.first as usize]).1;
            let first=if live&first_bit!=0{w.first}else{
                let mut first=u32::MAX;
                grid.tiles.word_rows(phase,word,live,|r|first=first.min(r));
                first
            };
            pending[used]=TileWord{word:w.word,first,bits:live};used+=1;
        }
        pending[..used].sort_unstable_by_key(|w|w.first);
        for w in &pending[..used]{self.due_next.insert_dense_word(w.word as usize,w.bits);}
        self.left.sort_unstable();
        measure_view!(self, run_ns, if EMIT&&holes{
            let mut start=t.start;
            for &r in &self.left{
                let r=r as usize;
                if start<r{append_run(&mut self.runs,start,r);}
                start=r+1;
            }
            if start<t.end{append_run(&mut self.runs,start,t.end);}
        }else if EMIT{
            for &r in &self.left{let r=r as usize;append_run(&mut self.runs,r,r+1);}
        });
        self.left.clear();
        if COUNT{self.state_count+=present;}
        true
    }

    pub(super) fn apply_tiles<const COUNT:bool>(&mut self,p:&Player,cold:&[Option<PlayerCold>],
                                               grid:&Grid,tick:u32,pair_start:usize,pairs:&[TilePair],
                                               common:&[std::ops::Range<usize>]){
        if common.is_empty(){
            if self.tile_sample.is_some() { self.apply_tiles_mode::<COUNT,false,true>(p,cold,grid,tick,pair_start,pairs); }
            else { self.apply_tiles_mode::<COUNT,false,false>(p,cold,grid,tick,pair_start,pairs); }
        }else{
            // One ordered run-list copy instead of reconstructing the
            // shared prefix for each viewer. No new per-view allocation.
            measure_view!(self, cached_run_ns, self.runs.extend_from_slice(common));
            let key=viewer_cell(p.x,p.y);
            // The plan itself owns both the run list and the byte prefix;
            // avoid a second O(number of runs) count on every viewer.
            if let Some((_,rows))=grid.tile_common_prefix(key,tick){
                self.common_prefix=Some((key,rows));
            }
            if self.tile_sample.is_some() { self.apply_tiles_mode::<COUNT,true,true>(p,cold,grid,tick,pair_start,pairs); }
            else { self.apply_tiles_mode::<COUNT,true,false>(p,cold,grid,tick,pair_start,pairs); }
        }
    }
    fn apply_tiles_mode<const COUNT:bool,const COMMON:bool,const PROFILE:bool>(&mut self,p:&Player,cold:&[Option<PlayerCold>],
                                               grid:&Grid,tick:u32,pair_start:usize,pairs:&[TilePair]){
        let due=tick as usize%PHASES;
        let vc=viewer_cell(p.x,p.y);
        let own_key=(p.id%PHASES as u32)*((SIDE*SIDE) as u32)+vc;
        let viewer_row=if grid.tiles.dense_valid{
            let r=grid.tiles.dense_row(p.id);
            if grid.ids.get(r)==Some(&p.id){r}else{usize::MAX}
        }else{usize::MAX};
        let viewer_phase=p.id as usize%PHASES;
        let exact=grid.tiles.exact_plans.get(&position_key(p.x,p.y))
            .filter(|plan|plan.pair_start==pair_start&&plan.pair_count==pairs.len());
        let grouped=grid.tiles.group_plans.get(&vc)
            .or_else(||grid.tiles.subgroup_plans.get(&viewer_quadrant_key(p.x,p.y)))
            .filter(|plan|plan.pair_start==pair_start&&plan.pair_count==pairs.len());
        let mut skip_until=0;
        for (offset,pair) in pairs.iter().enumerate() {
            if COMMON&&grid.tile_bulk_union.0{
                let absolute=pair_start+offset;
                if absolute<skip_until{continue;}
                if let Some(group)=grid.tiles.bulk_union(absolute){
                    let started=PROFILE.then(std::time::Instant::now);
                    let done=self.apply_known_union::<COUNT>(group,grid,due);
                    if let Some(started)=started{
                        self.tile_sample.as_mut().unwrap().membership_ns+=started.elapsed().as_nanos() as u64;
                    }
                    if done{skip_until=group.end;continue;}
                }
            }
            let t=grid.tiles.subjects[pair.tile as usize];
            let phase=t.key as usize/(SIDE*SIDE);
            let r2=if phase==due{24025.}else{2500.};
            let common=COMMON&&is_common(pair.class,t.key,vc);
            if pair.class==Class::Mixed {
                if let Some(plan)=exact{
                    let at=plan.offset_start+offset;
                    let start=grid.tiles.exact_offsets[at];
                    let stop=grid.tiles.exact_offsets[at+1];
                    if PROFILE{
                        self.tile_sample.as_mut().unwrap().shared_exact_lanes+=(t.end-t.start) as u64;
                    }
                    for &block in &grid.tiles.exact_blocks[start..stop]{
                        self.apply_geometry::<COUNT>(p.id,cold,grid,tick,block);
                    }
                    continue;
                }
                if let Some(plan)=grouped{
                    let at=plan.offset_start+offset;
                    let start=grid.tiles.group_offsets[at];
                    let stop=grid.tiles.group_offsets[at+1];
                    for &group in &grid.tiles.group_blocks[start..stop]{
                        if PROFILE{
                            let uncertain=group.uncertain.count_ones() as usize;
                            let evaluated=if uncertain>4{group.fixed.len as usize}else{uncertain};
                            self.tile_sample.as_mut().unwrap().group_exact_lanes+=evaluated as u64;
                            self.tile_sample.as_mut().unwrap().group_avoided_lanes+=
                                (group.fixed.len as usize-evaluated) as u64;
                        }
                        let block=group.resolve(grid,p.x,p.y,tick);
                        if block.outer!=0{
                            self.apply_geometry::<COUNT>(p.id,cold,grid,tick,block);
                        }
                    }
                    continue;
                }
            }
            if t.key==own_key&&pair.class==Class::Full&&viewer_row!=usize::MAX{
                let started=PROFILE.then(std::time::Instant::now);
                let done=self.bulk_own_full::<COUNT>(t,phase,grid,due,p.id,viewer_row);
                if let Some(started)=started{
                    self.tile_sample.as_mut().unwrap().membership_ns+=started.elapsed().as_nanos() as u64;
                }
                if done{continue;}
            }
            if t.key!=own_key{
                let started = PROFILE.then(std::time::Instant::now);
                let done=if common{
                    if grid.tile_bulk.0{self.bulk_partial::<COUNT,false>(t,phase,pair.class,cold,grid,due)}
                    else{self.bulk_tile::<COUNT,false>(t,phase,pair.class,grid,due)}
                }else if grid.tile_bulk.0{
                    self.bulk_partial::<COUNT,true>(t,phase,pair.class,cold,grid,due)
                }else{self.bulk_tile::<COUNT,true>(t,phase,pair.class,grid,due)};
                if let Some(started) = started { self.tile_sample.as_mut().unwrap().membership_ns += started.elapsed().as_nanos() as u64; }
                if done{continue;}
            }
            let shared=if pair.class==Class::Mixed&&viewer_row!=usize::MAX{
                grid.tiles.symmetric.row(pair_start+offset,viewer_phase,viewer_row)
            }else{None};
            let temporal=if grid.tile_horizon.enabled()&&pair.class==Class::Mixed&&viewer_row!=usize::MAX{
                grid.tiles.temporal.row(pair_start+offset,viewer_phase,viewer_row)
            }else{None};
            let epochs = if grid.view_reuse == super::reuse::Mode::Partial
                && pair.class == Class::Mixed && temporal.is_none() && shared.is_none()
                && t.end - t.start >= LANES {
                grid.reuse_geometry.word_epochs(tick, t.start, t.end)
            } else { None };
            let batch=grid.aoi_batch.0;
            let mut cursor=MaskCursor::new(t.start);
            grid.walk_blocks(t.start,t.end,phase,|mut b|{
                let started = PROFILE.then(std::time::Instant::now);
                match pair.class{
                    Class::Full=>{let bits=all_lanes(b.len as usize);b.outer=bits;b.entry=bits;}
                    Class::Shell=>{b.outer=all_lanes(b.len as usize);b.entry=0;}
                    Class::Mixed=>{
                        if let Some(row)=temporal{
                            // The temporal resolver handles every block in
                            // this tile, including uncertain lanes. Do not
                            // partially consume the ordinary MaskCursor.
                            let end=b.base+b.len as usize;
                            (b.outer,b.entry)=temporal::resolve(row,b.base-t.start,
                                &grid.xs[b.base..end],&grid.ys[b.base..end],p.x,p.y,r2,grid.kernel);
                        }else if let Some(row)=shared{
                            (b.outer,b.entry)=symmetric::slice_masks(row,b.base-t.start,b.len as usize);
                        }else if let Some(epochs) = epochs {
                            let offset = b.base - t.start;
                            let last = offset + usize::from(b.len) - 1;
                            let revision = epochs[offset / LANES * LANES].max(epochs[last / LANES * LANES]);
                            let key = LaneKey { revision, cell: t.key, offset: b.base-t.start,
                                len: b.len, due: phase == due, x: p.x.to_bits(), y: p.y.to_bits() };
                            let end = b.base + usize::from(b.len);
                            let cache = self.partial_masks.get_or_insert_with(Box::default);
                            (b.outer,b.entry) = cache.resolve(key, || grid.kernel.masks(
                                &grid.xs[b.base..end], &grid.ys[b.base..end], p.x, p.y, r2));
                        }else if batch!=0&&t.end-t.start>LANES{
                            (b.outer,b.entry)=cursor.take(b.len as usize,t.end,batch,|a,z| {
                                if PROFILE { self.tile_sample.as_mut().unwrap().exact_lanes += (z-a) as u64; }
                                grid.kernel.masks_wide(&grid.xs[a..z],&grid.ys[a..z],p.x,p.y,r2)
                            });
                        }else{
                            if PROFILE { self.tile_sample.as_mut().unwrap().exact_lanes += u64::from(b.len); }
                            grid.classify_block(&mut b,false,p.x,p.y,r2);
                        }
                    }
                    Class::Outside=>unreachable!(),
                }
                if let Some(started) = started { self.tile_sample.as_mut().unwrap().geometry_ns += started.elapsed().as_nanos() as u64; }
                if b.outer!=0{
                    if common{self.apply_geometry_mode::<COUNT,false>(p.id,cold,grid,tick,b);}
                    else{self.apply_geometry::<COUNT>(p.id,cold,grid,tick,b);}
                }
            });
        }
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn adaptive_extent_threshold_minimizes_lookup_bound_and_counts_distinct_tiles(){
        assert_eq!(extent_binary_cutoff(0),0);
        for tiles in 1..=256usize{
            let levels=extent_binary_levels(tiles);
            let cutoff=extent_binary_cutoff(tiles);
            for affected in 0..=tiles{
                let binary=affected*levels;
                let merge=tiles;
                let selected=if affected<=cutoff{binary}else{merge};
                assert_eq!(selected,binary.min(merge));
                assert_eq!(affected<=cutoff,binary<=merge);
                assert!(affected<=selected);
            }
        }
        let keys=[1,1,1,2,2,7,7,8];
        let changes:Vec<_>=(0..keys.len()).map(|i|(i,[0;13])).collect();
        for cutoff in 0..=9{
            assert_eq!(exceeds_extent_cutoff(&keys,&changes,cutoff),4>cutoff);
        }
        let duplicates=vec![(0,[0;13]),(1,[0;13]),(2,[0;13])];
        assert!(!exceeds_extent_cutoff(&keys,&duplicates,1));
        assert!(!exceeds_extent_cutoff(&keys,&[],0));
        assert!(exceeds_extent_cutoff(&keys,&duplicates,0));
    }

    #[test]
    fn adaptive_extent_rank_and_fallbacks_locate_identical_tiles(){
        let mut grid=Grid::default();
        grid.tile_extent_lookup=ExtentLookup(true);
        // Include gaps across bitmap words, empty rows and subject phases.
        let keys=[0u32,3,63,64,127,399,800,863,1001,
            (SIDE*SIDE) as u32+1,(SIDE*SIDE) as u32+399,
            (3*SIDE*SIDE) as u32+64];
        for (i,key) in keys.into_iter().enumerate(){
            let count=i%5+1;
            for j in 0..count{
                grid.keys.push(key);
                grid.ids.push(grid.ids.len() as u32+1);
                grid.xs.push((key as usize%SIDE) as f32*25.+j as f32);
                grid.ys.push((key as usize/SIDE%SIDE) as f32*25.+1.);
            }
        }
        grid.rows=(0..=GRID_ROWS).map(|row|
            grid.keys.partition_point(|&key|key<(row*SIDE) as u32)).collect();
        grid.structural_ready=true;
        grid.layout_epoch=1;grid.geometry_publication=1;
        grid.persistent.rebuild(&grid.keys,&grid.rows);
        grid.bitmap.rebuild(&grid.keys,&grid.rows);
        let mut cache=TileCache::default();
        cache.rebuild_subjects(&grid);
        let n=grid.keys.len();
        assert_eq!(cache.subjects.len(),keys.len());
        // Exact rank equality for every row, including the last bit of
        // a word and the first bit of the next.
        for row in 0..n{
            let expected=cache.subjects.partition_point(|t|t.end<=row);
            for mode in [ExtentPath::RankPersistent,ExtentPath::RankBitmap]{
                assert_eq!(cache.rank_tile(&grid,row,mode),expected);
            }
            for next in 0..=expected{
                for mode in [ExtentPath::Reference,ExtentPath::RankPersistent,
                    ExtentPath::RankBitmap,ExtentPath::Binary,ExtentPath::Merge]{
                    assert_eq!(cache.locate_extent(&grid,row,next,mode),expected);
                }
            }
        }
        grid.wire_changes=vec![(n-1,[0;13])];
        grid.lookup=GridLookup::Persistent;
        assert_eq!(cache.extent_path(&grid),ExtentPath::RankPersistent);
        grid.lookup=GridLookup::Bitmap;
        assert_eq!(cache.extent_path(&grid),ExtentPath::RankBitmap);
        grid.lookup=GridLookup::Direct;
        assert_eq!(cache.extent_path(&grid),ExtentPath::Binary);
        // K=4, T=12, L=4: 4*4>12. Merge wins the lookup bound.
        grid.wire_changes=cache.subjects.iter().take(4).map(|t|(t.start,[0;13])).collect();
        assert_eq!(cache.extent_path(&grid),ExtentPath::Merge);
        grid.wire_changes=cache.subjects.iter().take(3).map(|t|(t.start,[0;13])).collect();
        assert_eq!(cache.extent_path(&grid),ExtentPath::Binary);
        grid.lookup=GridLookup::Persistent;grid.structural_ready=false;
        assert_eq!(cache.extent_path(&grid),ExtentPath::Binary);
        grid.tile_extent_lookup=ExtentLookup(false);
        assert_eq!(cache.extent_path(&grid),ExtentPath::Reference);
    }

    #[test]
    fn extent_delta_recomputes_each_dirty_tile_once_and_preserves_exact_bounds(){
        let mut grid=Grid::default();
        grid.tile_extent_delta=ExtentDelta(true);
        grid.layout_epoch=1;grid.geometry_publication=1;
        grid.keys=[vec![1;4],vec![2;3],vec![5;4],vec![7;2]].concat();
        grid.ids=(1..=13u32).collect();
        grid.xs=vec![26.,27.,28.,29.,51.,52.,53.,126.,127.,128.,129.,176.,177.];
        grid.ys=vec![1.,2.,3.,4.,1.,2.,3.,4.,5.,6.,7.,8.,9.];
        let mut cache=TileCache::default();
        cache.rebuild_subjects(&grid);
        assert_eq!(cache.extent_rows_scanned,13);
        let exact=|c:&TileCache,g:&Grid|{
            for t in &c.subjects{
                let mut e=ViewerExtent::new(g.xs[t.start],g.ys[t.start]);
                for i in t.start+1..t.end{e.add(g.xs[i],g.ys[i]);}
                let a=t.extent;
                assert_eq!((a.min_x.to_bits(),a.max_x.to_bits(),a.min_y.to_bits(),a.max_y.to_bits(),a.count),
                    (e.min_x.to_bits(),e.max_x.to_bits(),e.min_y.to_bits(),e.max_y.to_bits(),e.count));
            }
        };
        grid.geometry_publication=2;grid.geometry_delta_valid=true;
        grid.xs[0]=27.5;grid.xs[3]=27.25;grid.ys[9]=8.5;
        grid.wire_changes=vec![(0,[0;13]),(3,[0;13]),(8,[0;13]),(9,[0;13])];
        cache.refresh_subject_extents(&grid);exact(&cache,&grid);
        assert_eq!(cache.extent_rows_scanned,13+4+4);
        grid.geometry_publication=3;grid.wire_changes.clear();
        cache.refresh_subject_extents(&grid);exact(&cache,&grid);
        assert_eq!(cache.extent_rows_scanned,21);
        // Missed publication: the current journal no longer proves
        // the cache covers the previous coordinate change.
        grid.geometry_publication=5;grid.xs[5]=54.;
        cache.refresh_subject_extents(&grid);exact(&cache,&grid);
        assert_eq!(cache.extent_rows_scanned,34);
        // Incomplete (dense) journal also forces a full refresh.
        grid.geometry_publication=6;grid.geometry_delta_valid=false;grid.xs[12]=179.;
        cache.refresh_subject_extents(&grid);exact(&cache,&grid);
        assert_eq!(cache.extent_rows_scanned,47);
        // A rebuilt layout has its own fresh publication baseline.
        grid.layout_epoch=2;grid.geometry_publication=7;
        cache.rebuild_subjects(&grid);exact(&cache,&grid);
        assert_eq!(cache.extent_rows_scanned,60);
        grid.geometry_publication=8;grid.geometry_delta_valid=true;
        grid.wire_changes=vec![(12,[0;13])];
        cache.refresh_subject_extents(&grid);exact(&cache,&grid);
        assert_eq!(cache.extent_rows_scanned,62);
    }

    #[test]
    fn common_prefix_publication_retains_old_owner_and_recovers_storage(){
        let mut cache=TileCache::default();
        cache.common_bytes.extend_from_slice(&[7;1024]);
        cache.publish_common_bytes();
        let queued=Arc::clone(cache.common_owner.as_ref().unwrap());
        assert_eq!(cache.common_slice(1,3),&[7,7]);
        cache.clear_common_bytes();
        assert_eq!(cache.common_retired.len(),1);
        cache.common_bytes.extend_from_slice(&[9;512]);
        cache.publish_common_bytes();
        assert_eq!(&queued[..],&[7;1024]);
        drop(queued);
        cache.clear_common_bytes();
        assert!(cache.common_retired.is_empty());
        assert!(cache.common_bytes.is_empty()&&cache.common_bytes.capacity()>=1024);
    }

    #[test]
    fn representative_coverage_checks_exact_pair_identity(){
        let mut grid=Grid::default();
        grid.xs=vec![100.,100.,101.,102.];grid.ys=vec![100.;4];
        let extent=ViewerExtent::new(100.,100.);
        let key=viewer_cell(100.,100.);
        let plan=TilePlan{key,range:GeometryPlan{start:3,end:8,candidates:20},extent,
            common_start:0,common_end:0,prefix_start:0,prefix_end:0,prefix_rows:0};
        let t=SubjectTile{key,start:0,end:4,extent,word_start:0,word_end:0};
        assert!(!grid.tiles.representative_covers(&plan,&grid,t));
        grid.tiles.exact_plans.insert(position_key(100.,100.),ExactTileMasks{
            pair_start:3,pair_count:5,offset_start:0});
        assert!(!grid.tiles.representative_covers(&plan,&grid,t));
        grid.tiles.subgroup_plans.insert(viewer_quadrant_key(101.,100.),GroupedTileMasks{
            pair_start:3,pair_count:5,offset_start:0});
        assert!(grid.tiles.representative_covers(&plan,&grid,t));
        grid.tiles.subgroup_plans.clear();
        grid.tiles.group_plans.insert(key,GroupedTileMasks{pair_start:2,pair_count:5,offset_start:0});
        assert!(!grid.tiles.representative_covers(&plan,&grid,t));
        grid.tiles.group_plans.insert(key,GroupedTileMasks{pair_start:3,pair_count:5,offset_start:0});
        assert!(grid.tiles.representative_covers(&plan,&grid,t));
    }

    #[test]
    fn bulk_union_preserves_first_touch_order_and_rejects_missing_ids(){
        let mut grid=Grid::default();
        let extent=ViewerExtent::new(100.,100.);
        let t=|key,start,end,word_start,word_end|SubjectTile{key,start,end,extent,word_start,word_end};
        grid.tiles.subjects=vec![t(1,0,3,0,2),t(2,3,6,2,4),t(3,6,9,4,6)];
        grid.tiles.words=vec![
            TileWord{word:7,first:0,bits:1},TileWord{word:2,first:1,bits:3},
            TileWord{word:2,first:3,bits:4},TileWord{word:9,first:4,bits:3},
            TileWord{word:7,first:6,bits:2},TileWord{word:9,first:7,bits:12},
        ];
        grid.tiles.pairs=(0..3).map(|tile|TilePair{tile,class:Class::Full}).collect();
        grid.tiles.plans.push(TilePlan{key:0,range:GeometryPlan{start:0,end:3,candidates:9},
            extent,common_start:0,common_end:0,prefix_start:0,prefix_end:0,prefix_rows:0});
        grid.tiles.prepare_bulk_unions();
        assert_eq!(grid.tiles.bulk_unions.len(),1);
        let group=grid.tiles.bulk_union(0).unwrap();
        assert_eq!(group.end,3);
        assert_eq!(grid.tiles.bulk_words.iter().map(|w|(w.word,w.bits)).collect::<Vec<_>>(),
            vec![(7,3),(2,7),(9,15)]);
        assert!(grid.tiles.bulk_union(1).is_none());
        let mut view=View::default();
        view.known[0]=Membership::new(WordLayout::Dense);
        view.due_next=Membership::new(WordLayout::Dense);
        view.known[0].insert_dense_word(7,3);
        view.known[0].insert_dense_word(2,7);
        view.known[0].insert_dense_word(9,7); // one missing bit
        view.due_next.insert_dense_word(5,1);
        assert!(!view.apply_known_union::<true>(group,&grid,0));
        assert_eq!(view.due_next.active_words,vec![5]);
        assert_eq!(view.state_count,0);
        view.known[0].insert_dense_word(9,8);
        let mut reference=Membership::new(WordLayout::Dense);
        reference.insert_dense_word(5,1);
        for w in &grid.tiles.words{reference.insert_dense_word(w.word as usize,w.bits);}
        assert!(view.apply_known_union::<true>(group,&grid,0));
        assert_eq!(view.due_next.bits,reference.bits);
        assert_eq!(view.due_next.active_words,reference.active_words);
        assert_eq!(view.state_count,9);
        // Different subject phase or own cell breaks a group.
        grid.tiles.subjects[1].key=0;
        grid.tiles.prepare_bulk_unions();
        assert!(grid.tiles.bulk_unions.is_empty());
        // Duplicate membership across adjacent tiles is not certified.
        grid.tiles.subjects[1].key=2;
        grid.tiles.words[2].bits=1;
        grid.tiles.prepare_bulk_unions();
        assert!(grid.tiles.bulk_unions.is_empty());
    }

    #[test]
    fn five_bin_certificates_bound_native_masks(){
        assert_eq!(std::mem::size_of_val(&BIN_NEAR)+std::mem::size_of_val(&BIN_FAR),2178);
        assert_eq!(bin_axis(10000.),1999);
        assert_eq!(bin_bounds(32).0,155);
        assert_eq!(bin_bounds(33).0,160);
        assert!(occupied_bin(ViewerExtent::new(10000.,10000.)).is_some());
        let mut crossing=ViewerExtent::new(4999.99,5000.);
        crossing.add(5000.,5000.);
        assert!(occupied_bin(crossing).is_none());
        // Every table entry and the one-axis overflow, using closed
        // endpoints (including adjacent representable values at 5-unit
        // boundaries) and both orientations. Definite classes must agree
        // with the unquantized native mask; Mixed is allowed to fall back.
        for r2 in [2500.,24025.]{
            for dx in 0..=33u16{
                for dy in 0..=33u16{
                    for (s,v) in [((1000+dx,1000+dy),(1000,1000)),
                                  ((1000,1000),(1000+dx,1000+dy))]{
                        let class=bin_class(s,v,r2);
                        let axis=|b:u16|{let lo=5.*b as f32;let hi=lo+5.;
                            [lo,f32::from_bits(lo.to_bits()+1),f32::from_bits(hi.to_bits()-1),hi]};
                        for sx in axis(s.0){for sy in axis(s.1){
                            for vx in axis(v.0){for vy in axis(v.1){
                                let exact=crate::kernels::candidate_masks(&[sx],&[sy],vx,vy,r2);
                                match class{
                                    Class::Full=>assert_eq!(exact,(1,1)),
                                    Class::Outside=>assert_eq!(exact,(0,0)),
                                    Class::Shell=>assert_eq!(exact,(1,0)),
                                    Class::Mixed=>{},
                                }
                            }}
                        }}
                    }
                }
            }
        }
        for phase in 0..4{
            let r2=if phase==0{24025.}else{2500.};
            for distance in [50.,150.,155.]{
                let cutoff:f32=5000.+distance;
                for x in [f32::from_bits(cutoff.to_bits()-1),cutoff,f32::from_bits(cutoff.to_bits()+1)]{
                    let s=ViewerExtent::new(x,5000.);
                    let v=ViewerExtent::new(5000.,5000.);
                    let fixed=bin_class(occupied_bin(s).unwrap(),occupied_bin(v).unwrap(),r2);
                    let chosen=if fixed==Class::Mixed{classify(s,v,r2)}else{fixed};
                    assert_eq!(chosen,classify(s,v,r2));
                }
            }
        }
    }
    #[test]
    fn static_classes_match_exact_occupied_extents(){
        for due in [false,true]{
            let r2=if due{24025.}else{2500.};
            for dy in -8i32..=8{
                for dx in -8i32..=8{
                    let viewer=200*SIDE as u32+200;
                    let subject=((200+dy) as u32)*SIDE as u32+(200+dx) as u32;
                    for a in [0.,0.001,12.5,24.999,25.]{
                        let v=ViewerExtent::new(5000.+a,5025.-a);
                        let mut s=ViewerExtent::new((200+dx) as f32*25.,(200+dy) as f32*25.);
                        s.add((200+dx) as f32*25.+25.,(200+dy) as f32*25.+25.);
                        assert_eq!(certified_class(subject,viewer,s,v,r2),classify(s,v,r2));
                    }
                }
            }
        }
    }
    #[test]
    fn tile_pair_bounds_match_exact_threshold_masks(){
        let mut rng=tide::rng::SplitMix64(0x57a1);
        let mut seen=[false;4];
        for i in 0..20000{
            let vx=if i%5==0{0.}else if i%5==1{9980.}else{5000.};
            let vy=5000.;
            let r=if i%2==0{50.}else{155.};
            let distance=match i%7{0=>0.,1=>50.,2=>150.,3=>155.,4=>151.,_=>rng.below(220) as f32};
            let spread=if i%7==4{0.25}else{12.};
            let sx:f32=(vx+distance).min(10000.);
            let mut v=ViewerExtent::new(vx,vy);
            v.add((vx+spread).min(10000.),vy+spread);
            let mut s=ViewerExtent::new(sx,vy);
            s.add((sx+spread).min(10000.),vy+spread);
            let class=classify(s,v,r*r);
            seen[class as usize]=true;
            for j in 0..8{
                let fx=rng.below(1025) as f32/1024.;
                let fy=rng.below(1025) as f32/1024.;
                let px=v.min_x+(v.max_x-v.min_x)*fx;
                let py=v.min_y+(v.max_y-v.min_y)*fy;
                let x=if j%2==0{s.min_x}else{s.max_x};
                let y=if j%3==0{s.min_y}else{s.max_y};
                let exact=crate::kernels::candidate_masks(&[x],&[y],px,py,r*r);
                match class{
                    Class::Outside=>assert_eq!(exact,(0,0)),
                    Class::Full=>assert_eq!(exact,(1,1)),
                    Class::Shell=>assert_eq!(exact,(1,0)),
                    Class::Mixed=>{},
                }
            }
        }
        assert!(seen.into_iter().all(|s|s));
    }
    #[test]
    fn grouped_fringe_masks_match_exact_native_geometry(){
        let mut grid=Grid::default();
        grid.xs=vec![100.25,100.75,145.,149.5,150.5,151.,152.,154.5,
                     155.,155.5,248.,249.,250.5,253.,255.,256.];
        grid.ys=vec![100.;16];
        let mut extent=ViewerExtent::new(100.25,100.);
        extent.add(100.75,100.);
        for (phase,tick,r2) in [(0u8,0u32,24025.0f32),(1u8,0u32,2500.0)]{
            let block=GeometryBlock{
                base:0,len:16,phase,outer:0,entry:0,use_group:false
            };
            let group=GroupBlock::classify(block,false,extent,
                &grid.xs,&grid.ys,r2);
            for vx in [100.25f32,100.5,100.75]{
                let got=group.resolve(&grid,vx,100.,tick);
                let expected=grid.kernel.masks(&grid.xs,&grid.ys,vx,100.,r2);
                assert_eq!((got.outer,got.entry),expected,
                    "phase={phase} x={vx} uncertain={}",group.uncertain);
            }
        }
    }


    #[test]
    fn quadrant_partition_encloses_members_and_never_merges_distinct_quarters(){
        // An exact group key belongs to one parent tile and one quadrant.
        // Native floating-point threshold conditions are unchanged.
        let tests=[
            (5000.25f32,5000.25f32),
            (5012.75,5000.25),
            (5000.25,5012.75),
            (5012.75,5012.75),
        ];
        let mut keys=[0u32;4];
        for (i,&(x,y)) in tests.iter().enumerate(){
            assert_eq!(viewer_cell(x,y),viewer_cell(tests[0].0,tests[0].1));
            keys[i]=viewer_quadrant_key(x,y);
            assert_eq!(keys[i]>>2,viewer_cell(x,y));
        }
        for i in 0..4{
            for j in 0..4{
                assert_eq!(keys[i]==keys[j],i==j);
            }
        }
        let mut extrema=ViewerExtent::new(tests[0].0,tests[0].1);
        for &(x,y) in &tests[1..]{extrema.add(x,y);}
        for &(x,y) in &tests{
            assert!(extrema.contains(x,y));
        }
    }

    #[test]
    fn subgroup_interval_masks_still_match_exact_boundary_kernel(){
        let mut grid=Grid::default();
        grid.xs=(0..16).map(|i| 5040.0 + i as f32 * 2.0).collect();
        grid.ys=(0..16).map(|i| 5040.0 + (i%4) as f32 * 2.0).collect();
        let mut extent=ViewerExtent::new(5000.5,5000.5);
        extent.add(5001.0,5001.0);
        for (phase,tick,r2) in [(0u8,0u32,24025f32),(1,0,2500f32)]{
            let b=GeometryBlock{base:0,len:16,phase,outer:0,entry:0,use_group:false};
            let group=GroupBlock::classify(b,false,extent,&grid.xs,&grid.ys,r2);
            for v in [5000.5f32,5000.75,5001.0]{
                let resolved=group.resolve(&grid,v,v,tick);
                let exact=grid.kernel.masks(&grid.xs,&grid.ys,v,v,r2);
                assert_eq!((resolved.outer,resolved.entry),exact);
            }
        }
    }


}
