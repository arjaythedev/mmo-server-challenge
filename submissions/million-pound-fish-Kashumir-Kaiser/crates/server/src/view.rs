//! Stable subject phases and cache-friendly visibility snapshots.
use crate::{game::{Player,PlayerCold,spatial_index::SpatialIndex}, kernels::{Dispatch, LANES}};
use rayon::prelude::*;
use std::collections::{HashMap,HashSet};
use std::sync::Arc;
use tide::proto::*;

// The clock is read only for the selected viewer cohort. Borrow the sample
// after the operation so production code retains its normal field borrows.
macro_rules! measure_view {
    ($view:expr, $field:ident, $work:expr) => {{
        let start = $view.tile_sample.as_ref().map(|_| std::time::Instant::now());
        let result = $work;
        if let Some(start) = start {
            $view.tile_sample.as_mut().unwrap().$field += start.elapsed().as_nanos() as u64;
        }
        result
    }};
}
mod tile;
mod reuse;
mod survey;

const SIDE: usize = 400;
const PHASES: usize = 4;
// Conservative cell-pair bounds. Authoritative coordinates are finite
// f32 in [0,10000]. The rounded x/25 cell calculation differs from exact
// division by much less than one world unit, including cell 399 at 10000.
// Thus a coordinate in cell c lies in [25*c-1,25*(c+1)+1].
// The extremal differences below are exact small integers. IEEE-754
// subtraction, nonnegative squaring and addition are monotone on these
// intervals, so both bounds also enclose the actual f32 kernel result.
// No sqrt, division or per-subject coordinates are needed for a full band.
const BAND_DELTA: usize = 8;
#[derive(Clone, Copy)]
struct RowBand { outer: i8, full: i8 }
const fn axis_bounds(delta: i32) -> (i32,i32) {
    let lo=(delta-1)*25-2;
    (if lo>0 {lo}else{0},(delta+1)*25+2)
}
const fn build_bands(outer_sq:i32,entry_sq:i32)->[RowBand;BAND_DELTA+1] {
    let mut bands=[RowBand{outer:-1,full:-1};BAND_DELTA+1];
    let mut dy=0;
    while dy<=BAND_DELTA {
        let (ylo,yhi)=axis_bounds(dy as i32);
        let mut dx=0;
        while dx<=BAND_DELTA {
            let (xlo,xhi)=axis_bounds(dx as i32);
            if xlo*xlo+ylo*ylo<=outer_sq {bands[dy].outer=dx as i8;}
            if xhi*xhi+yhi*yhi<=entry_sq {bands[dy].full=dx as i8;}
            dx+=1;
        }
        dy+=1;
    }
    bands
}
const NEAR_BANDS:[RowBand;BAND_DELTA+1]=build_bands(2500,2500);
const FAR_BANDS:[RowBand;BAND_DELTA+1]=build_bands(24025,22500);

#[derive(Clone,Copy,Debug)]
enum CellBounds { Off, On, Subcell }
impl Default for CellBounds {
    fn default()->Self {
        match std::env::var("TIDE_CELL_BOUNDS").as_deref().unwrap_or("off") {
            "off"=>Self::Off,
            "on"=>Self::On,
            "subcell"=>Self::Subcell,
            value=>panic!("unknown TIDE_CELL_BOUNDS={value}; use off, on or subcell"),
        }
    }
}
impl CellBounds {
    fn enabled(self)->bool { !matches!(self,Self::Off) }
    fn name(self)->&'static str {match self{Self::Off=>"off",Self::On=>"on",Self::Subcell=>"subcell"}}
}

// A tighter conservative table uses the viewer's exact integer-floor
// five-unit subcell. A viewer in subcell s of base cell c lies in the
// closed interval [25*c+5*s,25*c+5*s+5]. The subject cell still uses the
// original rounded f32 grid classification, padded by one at each end.
// Integer extrema bound the rounded f32 operations by monotonicity.
// No viewer coordinate is replaced by its subcell in the exact kernel.
const SUB_SIDE:usize=5;
const SIGNED_BANDS:usize=2*BAND_DELTA+1;
#[derive(Clone,Copy)]
struct SignedBand {outer_lo:i8,outer_hi:i8,full_lo:i8,full_hi:i8}
const EMPTY_BAND:SignedBand=SignedBand{outer_lo:9,outer_hi:-9,full_lo:9,full_hi:-9};
const fn sub_axis_bounds(sub:usize,delta:i32)->(i32,i32) {
    let v0=5*sub as i32;let v1=v0+5;
    let s0=25*delta-1;let s1=25*(delta+1)+1;
    let low=if s0>v1{s0-v1}else if v0>s1{v0-s1}else{0};
    let a=v0-s1;let b=s0-v1;
    let a=if a<0{-a}else{a};let b=if b<0{-b}else{b};
    (low,if a>b{a}else{b})
}
const fn build_sub_bands(outer_sq:i32,entry_sq:i32)->[[SignedBand;SIGNED_BANDS];SUB_SIDE*SUB_SIDE] {
    let mut out=[[EMPTY_BAND;SIGNED_BANDS];SUB_SIDE*SUB_SIDE];
    let mut s=0;
    while s<SUB_SIDE*SUB_SIDE {
        let mut y=0;
        while y<SIGNED_BANDS {
            let (yl,yh)=sub_axis_bounds(s/SUB_SIDE,y as i32-BAND_DELTA as i32);
            let mut x=0;
            while x<SIGNED_BANDS {
                let d=x as i32-BAND_DELTA as i32;
                let (xl,xh)=sub_axis_bounds(s%SUB_SIDE,d);
                let band=&mut out[s][y];
                if xl*xl+yl*yl<=outer_sq {
                    if d<band.outer_lo as i32{band.outer_lo=d as i8;}
                    if d>band.outer_hi as i32{band.outer_hi=d as i8;}
                }
                if xh*xh+yh*yh<=entry_sq {
                    if d<band.full_lo as i32{band.full_lo=d as i8;}
                    if d>band.full_hi as i32{band.full_hi=d as i8;}
                }
                x+=1;
            }
            y+=1;
        }
        s+=1;
    }
    out
}
const SUB_NEAR:[[SignedBand;SIGNED_BANDS];SUB_SIDE*SUB_SIDE]=build_sub_bands(2500,2500);
const SUB_FAR:[[SignedBand;SIGNED_BANDS];SUB_SIDE*SUB_SIDE]=build_sub_bands(24025,22500);
#[inline]
fn subcell(v:f32)->(usize,usize) {
    // The final subcell includes the exact world edge at 10000.
    let sub=(v as usize).min(9999)/5;
    (sub/SUB_SIDE,sub%SUB_SIDE)
}
#[inline]
fn signed_columns(cx:usize,lo:i8,hi:i8)->Option<(usize,usize)> {
    if lo>hi{return None;}
    let lo=(cx as i32+lo as i32).max(0);
    let hi=(cx as i32+hi as i32).min(SIDE as i32-1);
    if lo>hi{None}else{Some((lo as usize,hi as usize))}
}

// Preserve row order. The exact path is one span. In dense rows, split
// into at most three spans (boundary/full/boundary). Empty spans are
// skipped, and membership/hysteresis still runs for every accepted ID.
#[inline]
fn full_columns(cx:usize, delta:i8)->Option<(usize,usize)> {
    if delta<0 {return None;}
    let d=delta as usize;
    Some((cx.saturating_sub(d),(cx+d).min(SIDE-1)))
}
#[inline]
fn all_lanes(n:usize)->u16 {
    debug_assert!((1..=LANES).contains(&n));
    ((1u32<<n)-1) as u16
}

// The three non-due phases have the identical coordinate window.
#[derive(Clone,Copy)]
struct Window {
    lo:usize,hi:usize,ly:u32,hy:u32,radius_sq:f32,
}
impl Window {
    #[inline]
    fn new(x:f32,y:f32,radius:f32)->Self {
        Self {lo:cell(x-radius) as usize,hi:cell(x+radius) as usize,
            ly:cell(y-radius),hy:cell(y+radius),radius_sq:radius*radius}
    }
}

// Cap the dense allocation independently of lifetime connection count.
// Higher stable IDs use the sparse fallback; IDs are never aliased to slots.
const DENSE_IDS: u32 = 65_536;

#[derive(Clone, Copy)]
struct Record {
    key: u32,
    slot: usize,
    id: u32,
    x: f32,
    y: f32,
    flags: u8,
}

// Only the sortable key and identity move through the sort. The full
// position/flags are gathered once from the authoritative slot afterward.
#[derive(Clone, Copy)]
#[repr(C)]
struct CompactRecord {
    key: u32,
    id: u32,
    slot: usize,
}
impl CompactRecord {
    #[inline]
    fn flags(self, p: &Player) -> u8 {
        // Survey keys are base cells. The legacy subject phase adds
        // a whole number of grids and does not affect surface type.
        p.flags_in_cell(self.key as usize % (SIDE * SIDE))
    }
    #[inline]
    fn new(slot:usize,p:&Player,phased:bool)->Self {
        let base=cell(p.y)*SIDE as u32+cell(p.x);
        let key=if phased{(p.id%PHASES as u32)*(SIDE*SIDE) as u32+base}else{base};
        Self{key,id:p.id,slot}
    }
    #[inline]
    fn from_cell(slot:usize,p:&Player,base:u32,phased:bool)->Self{
        let key=if phased{(p.id%PHASES as u32)*(SIDE*SIDE) as u32+base}else{base};
        Self{key,id:p.id,slot}
    }
    #[inline]
    fn order(self)->(u32,u32) {(self.key,self.id)}
}
// 20 key bits (640000 cells), 24 identity bits, 20 slot bits. Sorting
// the unsigned integer orders by cell then identity. Limits apply only
// to this representation, never to admissions or identity lifetime.
const PACK_SLOT_BITS:u32=20;
const PACK_ID_BITS:u32=24;
const PACK_SLOT_MASK:u64=(1<<PACK_SLOT_BITS)-1;
const PACK_ID_MASK:u64=(1<<PACK_ID_BITS)-1;
const PACK_KEY_SHIFT:u32=PACK_SLOT_BITS+PACK_ID_BITS;
#[inline]
fn pack_record(r:CompactRecord)->Option<u64> {
    if r.key>=1<<20 || r.id as u64>PACK_ID_MASK || r.slot as u64>PACK_SLOT_MASK {
        return None;
    }
    Some((u64::from(r.key)<<PACK_KEY_SHIFT)|(u64::from(r.id)<<PACK_SLOT_BITS)|r.slot as u64)
}
#[inline]
fn unpack_record(r:u64)->CompactRecord {
    CompactRecord{key:(r>>PACK_KEY_SHIFT) as u32,
        id:((r>>PACK_SLOT_BITS)&PACK_ID_MASK) as u32,slot:(r&PACK_SLOT_MASK) as usize}
}

#[derive(Clone,Copy,Debug)]
enum GridRecord { Full, Compact, Incremental, Packed }
impl Default for GridRecord {
    fn default()->Self {
        match std::env::var("TIDE_GRID_RECORD").as_deref().unwrap_or("full") {
            "full"=>Self::Full,"compact"=>Self::Compact,"incremental"=>Self::Incremental,"packed"=>Self::Packed,
            value=>panic!("unknown TIDE_GRID_RECORD={value}; use full, compact, incremental or packed"),
        }
    }
}
impl GridRecord {
    fn name(self)->&'static str {
        match self {Self::Full=>"full",Self::Compact=>"compact",Self::Incremental=>"incremental",Self::Packed=>"packed"}
    }
}

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum IncrementalMode{Reference,Lazy,Reuse}
impl Default for IncrementalMode{
    fn default()->Self{
        match std::env::var("TIDE_GRID_INCREMENTAL").as_deref().unwrap_or("reference"){
            "reference"=>Self::Reference,"lazy"=>Self::Lazy,"reuse"=>Self::Reuse,
            v=>panic!("unknown TIDE_GRID_INCREMENTAL={v}; use reference, lazy or reuse"),
        }
    }
}
impl IncrementalMode {
    fn name(self)->&'static str {
        match self{Self::Reference=>"reference",Self::Lazy=>"lazy",Self::Reuse=>"reuse"}
    }
}

// Reuse the already-sorted subsequence whose keys have not changed. Sort
// only movers/new identities and merge the two sorted subsequences. The
// identity check is essential: a newly joined player can reuse a slot.
#[derive(Default)]
struct IncrementalScratch {
    retained: Vec<CompactRecord>,
    moved: Vec<CompactRecord>,
    removed_rows:Vec<usize>,
    seen: Vec<bool>,
}
impl IncrementalScratch {
    fn rebuild<'a>(&mut self, records:&mut Vec<CompactRecord>, players:&'a[Option<Player>],
                   live:impl Iterator<Item=(usize,&'a Player)>,phased:bool) {
        self.retained.clear();self.moved.clear();
        self.seen.resize(players.len(),false);
        self.seen.fill(false);
        for &old in records.iter() {
            let Some(p)=players.get(old.slot).and_then(Option::as_ref) else {continue;};
            if p.id!=old.id {continue;}
            self.seen[old.slot]=true;
            let new=CompactRecord::new(old.slot,p,phased);
            if old.key==new.key {self.retained.push(new);}
            else {self.moved.push(new);}
        }
        for (slot,p) in live {
            if !self.seen[slot] {self.moved.push(CompactRecord::new(slot,p,phased));}
        }
        self.merge(records);
    }

    // Return true only when the entire sorted (key,id,slot) sequence is
    // provably unchanged. The old records contain unique live slots;
    // a valid old record matches both current identity and cell key.
    // Consequently if every old record is valid and the exact live
    // population equals its length, no unrepresented player can exist.
    fn rebuild_lazy<'a>(&mut self,records:&mut Vec<CompactRecord>,
                        players:&'a[Option<Player>],
                        live:impl Iterator<Item=(usize,&'a Player)>+Clone,
                        live_count:Option<usize>,mut changes:Option<&mut RowChanges>,phased:bool)->bool {
        let count=live_count.unwrap_or_else(||live.clone().count());
        let mut prefix=0;
        for &old in records.iter(){
            let Some(p)=players.get(old.slot).and_then(Option::as_ref)else{break;};
            if p.id!=old.id||CompactRecord::new(old.slot,p,phased).key!=old.key{break;}
            prefix+=1;
        }
        if prefix==records.len()&&prefix==count {
            // No scratch writes, seen clearing or newcomer walk.
            return true;
        }
        if let Some(changes)=changes.as_deref_mut(){changes.clear();}
        self.retained.clear();self.moved.clear();
        self.retained.extend_from_slice(&records[..prefix]);
        for &old in &records[prefix..] {
            let Some(p)=players.get(old.slot).and_then(Option::as_ref).filter(|p|p.id==old.id)else{
                if let Some(changes)=changes.as_deref_mut(){changes.mark(old.key,-1);}
                continue;
            };
            let new=CompactRecord::new(old.slot,p,phased);
            if old.key==new.key{self.retained.push(new);}
            else{
                if let Some(changes)=changes.as_deref_mut(){
                    changes.mark(old.key,-1);changes.mark(new.key,1);
                }
                self.moved.push(new);
            }
        }
        let represented=self.retained.len()+self.moved.len();
        debug_assert!(represented<=count);
        // Every retained/moved old row identifies a distinct current
        // player. Equal cardinality proves coverage; only a genuine
        // unrepresented identity needs a seen map or newcomer pass.
        if represented<count {
            self.seen.resize(players.len(),false);self.seen.fill(false);
            for r in self.retained.iter().chain(&self.moved){self.seen[r.slot]=true;}
            for (slot,p) in live {
                if !self.seen[slot]{
                    let new=CompactRecord::new(slot,p,phased);
                    if let Some(changes)=changes.as_deref_mut(){changes.mark(new.key,1);}
                    self.moved.push(new);
                }
            }
        }
        debug_assert_eq!(self.retained.len()+self.moved.len(),count);
        self.merge(records);
        false
    }

    // The journal contains every changed slot exactly once, including
    // disconnect/rejoin at the same coordinate. Unmarked old records
    // retain their full (key,id,slot) identity by the world invariant.
    // Only dirty slots are dereferenced and rebuilt. A quiet publication
    // need not even traverse the old record array.
    fn rebuild_events(&mut self,records:&mut Vec<CompactRecord>,players:&[Option<Player>],
                      spatial:&SpatialIndex,mut changes:Option<&mut RowChanges>,phased:bool,
                      slot_rows:Option<&[usize]>)->bool{
        if spatial.changed().is_empty(){return true;}
        if let Some(changes)=changes.as_deref_mut(){changes.clear();}
        self.retained.clear();self.moved.clear();
        if let Some(slot_rows)=slot_rows{
            self.removed_rows.clear();
            for &slot in spatial.changed(){
                let Some(&row)=slot_rows.get(slot)else{continue;};
                if row<records.len()&&records[row].slot==slot{self.removed_rows.push(row);}
            }
            self.removed_rows.sort_unstable();
            let mut start=0;
            for &row in &self.removed_rows{
                if row<start{continue;}
                if let Some(changes)=changes.as_deref_mut(){changes.mark(records[row].key,-1);}
                self.retained.extend_from_slice(&records[start..row]);
                start=row+1;
            }
            self.retained.extend_from_slice(&records[start..]);
        }else{
            for &old in records.iter(){
                if spatial.is_dirty(old.slot){
                    if let Some(changes)=changes.as_deref_mut(){changes.mark(old.key,-1);}
                }else{self.retained.push(old);}
            }
        }
        for &slot in spatial.changed(){
            if let Some(p)=players[slot].as_ref(){
                let base=spatial.base_cell(slot).expect("indexed live slot");
                let new=CompactRecord::from_cell(slot,p,base,phased);
                debug_assert_eq!(new.key,CompactRecord::new(slot,p,phased).key);
                if let Some(changes)=changes.as_deref_mut(){changes.mark(new.key,1);}
                self.moved.push(new);
            }else{debug_assert_eq!(spatial.base_cell(slot),None);}
        }
        self.merge(records);
        debug_assert_eq!(records.len(),players.iter().flatten().count());
        false
    }

    fn merge(&mut self,records:&mut Vec<CompactRecord>) {
        // The retained subsequence is already sorted. With no moved
        // or newly joined records, the merge is an identity (or simply
        // deletion of missing rows). Avoid a second full record copy.
        if self.moved.is_empty() {
            if self.retained.len()!=records.len(){std::mem::swap(records,&mut self.retained);}
            return;
        }
        // Total ordering is intentional: eligible BMI2 blocks require
        // ascending identity. It also makes the merge deterministic.
        // Small journals do not need to enter Rayon's parallel sort.
        if self.moved.len()<=128{self.moved.sort_unstable_by_key(|r|r.order());}
        else{self.moved.par_sort_unstable_by_key(|r|r.order());}
        if self.retained.is_empty() {
            std::mem::swap(records,&mut self.moved);
            return;
        }
        records.clear();
        records.reserve(self.retained.len()+self.moved.len());
        // A sparse mover set can partition the sorted retained rows
        // into bulk-copy spans. Upper bounds reproduce the reference's
        // retained-first tie rule. For dense changes the linear merge
        // below avoids binary searches and short copies.
        if self.moved.len()<=128&&self.moved.len().saturating_mul(32)<=self.retained.len(){
            Self::merge_sparse(records,&self.retained,&self.moved);
            return;
        }
        let (mut i,mut j)=(0,0);
        while i<self.retained.len()&&j<self.moved.len() {
            if self.retained[i].order()<=self.moved[j].order() {
                records.push(self.retained[i]);i+=1;
            } else {records.push(self.moved[j]);j+=1;}
        }
        records.extend_from_slice(&self.retained[i..]);
        records.extend_from_slice(&self.moved[j..]);
    }

    fn merge_sparse(out:&mut Vec<CompactRecord>,retained:&[CompactRecord],moved:&[CompactRecord]){
        let mut at=0;
        for &row in moved{
            let stop=at+retained[at..].partition_point(|r|r.order()<=row.order());
            out.extend_from_slice(&retained[at..stop]);
            out.push(row);
            at=stop;
        }
        out.extend_from_slice(&retained[at..]);
    }
}

// S_INFO is immutable for the lifetime of a player identity. Keep its
// pre-encoded bytes in a separate cold array, not the Player hot record.
#[derive(Default)]
struct InfoFrame { id:u32, len:u8, bytes:[u8;24] }
impl InfoFrame {
    fn refresh(&mut self,id:u32,name:&str) {
        assert!(name.len()<=16);
        let n=name.len();
        self.id=id;self.len=(8+n) as u8;
        self.bytes[..2].copy_from_slice(&((6+n) as u16).to_le_bytes());
        self.bytes[2]=S_INFO;
        self.bytes[3..7].copy_from_slice(&id.to_le_bytes());
        self.bytes[7]=n as u8;
        self.bytes[8..8+n].copy_from_slice(name.as_bytes());
    }
    fn append(&self,out:&mut Vec<u8>) {out.extend_from_slice(&self.bytes[..self.len as usize]);}
}
#[derive(Clone,Copy,Debug)]
enum InfoCache { Off, On }
impl Default for InfoCache {
    fn default()->Self {
        match std::env::var("TIDE_INFO_CACHE").as_deref().unwrap_or("off") {
            "off"=>Self::Off,"on"=>Self::On,
            value=>panic!("unknown TIDE_INFO_CACHE={value}; use off or on"),
        }
    }
}
impl InfoCache {
    fn enabled(self)->bool {matches!(self,Self::On)}
}

#[derive(Clone, Copy, Debug)]
enum GridSort {
    Comparison,
    Radix,
    RadixFused,
    Hierarchical,
    RadixParallel,
    HierarchicalParallel,
}

impl Default for GridSort {
    fn default() -> Self {
        match std::env::var("TIDE_GRID_SORT").as_deref().unwrap_or("comparison") {
            "comparison" => Self::Comparison,
            "radix" => Self::Radix,
            "radix-fused" => Self::RadixFused,
            "hierarchical" => Self::Hierarchical,
            "radix-parallel" => Self::RadixParallel,
            "hierarchical-parallel" => Self::HierarchicalParallel,
            value => panic!("unknown TIDE_GRID_SORT={value}; use comparison, radix, radix-fused, hierarchical, radix-parallel or hierarchical-parallel"),
        }
    }
}

// The key range is 0..640000 (< 2^20). Two stable 10-bit passes are
// sufficient; only 1024 counters rather than the whole cell key space.
fn radix_pass<T:Copy>(src:&[T],dst:&mut[T],shift:u32,key:impl Fn(T)->u32) {
    let mut offsets=[0usize;1024];
    for &p in src {offsets[((key(p)>>shift)&1023) as usize]+=1;}
    let mut at=0;
    for n in &mut offsets {let count=*n;*n=at;at+=count;}
    for &p in src {
        let i=((key(p)>>shift)&1023) as usize;
        dst[offsets[i]]=p;offsets[i]+=1;
    }
}
fn radix_sort_by_key<T:Copy>(records:&mut[T],scratch:&mut Vec<T>,key:impl Fn(T)->u32+Copy) {
    if records.len()<2{return;}
    debug_assert!(records.iter().all(|&p|key(p)<1<<20));
    scratch.resize(records.len(),records[0]);
    radix_pass(records,scratch,0,key);
    radix_pass(scratch,records,10,key);
}
fn radix_sort(records:&mut[Record],scratch:&mut Vec<Record>) {
    radix_sort_by_key(records,scratch,|p|p.key);
}

// Both digit histograms are invariant under the first stable scatter.
// Count them together, then reuse them for the two scatters. A constant
// digit is the identity permutation and needs no scatter at all.
fn radix_sort_fused<T:Copy>(records:&mut[T],scratch:&mut Vec<T>,key:impl Fn(T)->u32+Copy) {
    let n=records.len();
    if n<2{return;}
    let mut low=[0usize;1024];
    let mut high=[0usize;1024];
    let first=key(records[0]);
    for &r in records.iter() {
        let k=key(r);
        debug_assert!(k<1<<20);
        low[(k&1023) as usize]+=1;
        high[(k>>10) as usize]+=1;
    }
    let use_low=low[(first&1023) as usize]!=n;
    let use_high=high[(first>>10) as usize]!=n;
    if !use_low&&!use_high{return;}
    scratch.resize(n,records[0]);
    #[inline]
    fn scatter<T:Copy>(src:&[T],dst:&mut[T],counts:&mut[usize;1024],shift:u32,key:impl Fn(T)->u32) {
        let mut at=0;
        for count in counts.iter_mut(){let n=*count;*count=at;at+=n;}
        for &r in src {
            let d=((key(r)>>shift)&1023) as usize;
            dst[counts[d]]=r;
            counts[d]+=1;
        }
    }
    if use_low {
        scatter(records,scratch,&mut low,0,key);
        if use_high{scatter(scratch,records,&mut high,10,key);}
        else{records.copy_from_slice(scratch);}
    }else{
        scatter(records,scratch,&mut high,10,key);
        records.copy_from_slice(scratch);
    }
}

// The linear key is exactly row*SIDE+column. Stable row bucketing
// followed by stable sorting within each row is a stable key sort.
// Do not clear a 640000-entry histogram: count just 1600 rows and
// reuse a 400-entry column histogram across nonempty large rows.
fn hierarchical_sort<T:Copy>(records:&mut[T],scratch:&mut Vec<T>,key:impl Fn(T)->u32+Copy) {
    let n=records.len();
    if n<2{return;}
    let mut rows=[0usize;PHASES*SIDE];
    let mut prev=key(records[0]);
    let mut sorted=true;
    for &r in records.iter() {
        let k=key(r);
        debug_assert!((k as usize)<PHASES*SIDE*SIDE);
        rows[k as usize/SIDE]+=1;
        sorted&=prev<=k;prev=k;
    }
    if sorted{return;}
    scratch.resize(n,records[0]);
    let mut at=0;
    for count in &mut rows {let n=*count;*count=at;at+=n;}
    for &r in records.iter() {
        let row=key(r) as usize/SIDE;
        scratch[rows[row]]=r;rows[row]+=1;
    }
    // The mutated row cursors are now the exclusive row endpoints.
    let mut start=0;
    let mut cols=[0usize;SIDE];
    for (row,end) in rows.into_iter().enumerate() {
        if start==end{continue;}
        let src=&scratch[start..end];
        let dst=&mut records[start..end];
        if src.windows(2).all(|w|key(w[0])<=key(w[1])) {
            dst.copy_from_slice(src);
        }else if src.len()<=16 {
            // Small rows: stable insertion, no full column histogram.
            dst.copy_from_slice(src);
            for i in 1..dst.len() {
                let r=dst[i];let k=key(r);let mut j=i;
                while j>0&&key(dst[j-1])>k{dst[j]=dst[j-1];j-=1;}
                dst[j]=r;
            }
        }else{
            let base=row*SIDE;
            let (mut lo,mut hi)=(SIDE-1,0);
            for &r in src {
                let col=key(r) as usize-base;
                cols[col]+=1;lo=lo.min(col);hi=hi.max(col);
            }
            let mut offset=0;
            for count in &mut cols[lo..=hi]{let n=*count;*count=offset;offset+=n;}
            for &r in src {
                let col=key(r) as usize-base;
                dst[cols[col]]=r;cols[col]+=1;
            }
            // Reset only the span actually used by this row.
            cols[lo..=hi].fill(0);
        }
        start=end;
    }
    debug_assert_eq!(start,n);
}

// A parallel stable counting pass uses the original contiguous input
// chunk order, regardless of which Rayon worker executes each chunk.
// H[c,d] is the count for chunk c, digit d. Its write interval starts at
// sum_{e<d} sum_j H[j,e] + sum_{j<c} H[j,d]. These intervals partition
// exactly [0,n), so neither scheduling nor collisions can change order.
struct ScatterTarget<T> {
    ptr:*mut T,
    len:usize,
}
 // SAFETY: only the private counting pass creates this target. Its
 // exclusive destination borrow outlives the synchronous parallel join;
 // the computed chunk/digit intervals are pairwise disjoint. T:Send
 // permits transferring Copy values into those intervals.
unsafe impl<T:Send> Sync for ScatterTarget<T> {}
impl<T:Copy> ScatterTarget<T> {
    #[inline]
    unsafe fn write(&self,at:usize,value:T) {
        debug_assert!(at<self.len);
        // SAFETY: caller owns the unique assigned position within the
        // initialized destination slice. Copy types have no destructor.
        unsafe{self.ptr.add(at).write(value);}
    }
}
fn parallel_counting_pass<T:Copy+Send+Sync,const BINS:usize>(
    src:&[T],dst:&mut[T],hist:&mut Vec<[usize;BINS]>,ends:&mut[usize;BINS],
    chunk_len:usize,digit:impl Fn(T)->usize+Copy+Send+Sync,
)->bool {
    assert_eq!(src.len(),dst.len());
    debug_assert!(chunk_len>0);
    if src.is_empty(){ends.fill(0);return false;}
    hist.resize(src.len().div_ceil(chunk_len),[0;BINS]);
    hist.par_iter_mut().zip(src.par_chunks(chunk_len)).for_each(|(h,chunk)|{
        h.fill(0);
        for &r in chunk {h[digit(r)]+=1;}
    });
    let mut at=0;
    let mut occupied=0;
    for d in 0..BINS {
        let start=at;
        for h in hist.iter_mut(){
            let count=h[d];h[d]=at;at+=count;
        }
        ends[d]=at;
        occupied+=usize::from(at!=start);
    }
    assert_eq!(at,src.len());
    if occupied<=1{return false;} // identity permutation, dst untouched
    let target=ScatterTarget{ptr:dst.as_mut_ptr(),len:dst.len()};
    hist.par_iter_mut().zip(src.par_chunks(chunk_len)).for_each(|(h,chunk)|{
        for &r in chunk {
            let d=digit(r);
            let at=h[d];h[d]+=1;
            // SAFETY: the histogram was computed from this same immutable
            // chunk with the same pure digit function. Prefix-assigned
            // intervals are disjoint. Each cursor advances exactly its
            // count, so the address is initialized, in bounds and unique.
            unsafe{target.write(at,r);}
        }
    });
    true
}
struct ParallelSortScratch {
    radix:Vec<[usize;1024]>,
    rows:Vec<[usize;PHASES*SIDE]>,
    min:usize,
}
impl Default for ParallelSortScratch {
    fn default()->Self {
        let min=std::env::var("TIDE_GRID_SORT_MIN").ok().map(|v|v.parse::<usize>()
            .expect("TIDE_GRID_SORT_MIN integer")).unwrap_or(4096);
        assert!((1..=1_048_576).contains(&min),"TIDE_GRID_SORT_MIN must be 1..=1048576");
        Self{radix:Vec::new(),rows:Vec::new(),min}
    }
}
impl ParallelSortScratch {
    #[inline]
    fn chunk_len(&self,n:usize)->Option<usize> {
        let workers=rayon::current_num_threads().min(n.div_ceil(512));
        if n<self.min||workers<2{None}else{Some(n.div_ceil(workers))}
    }
    fn radix<T:Copy+Send+Sync>(&mut self,records:&mut[T],scratch:&mut Vec<T>,
                              key:impl Fn(T)->u32+Copy+Send+Sync) {
        let Some(chunk)=self.chunk_len(records.len())else{
            radix_sort_fused(records,scratch,key);return;
        };
        scratch.resize(records.len(),records[0]);
        let mut ends=[0usize;1024];
        let low=parallel_counting_pass(records,scratch,&mut self.radix,&mut ends,chunk,
            |r|(key(r)&1023) as usize);
        if low {
            let high=parallel_counting_pass(scratch,records,&mut self.radix,&mut ends,chunk,
                |r|(key(r)>>10) as usize);
            if !high{records.copy_from_slice(scratch);}
        }else{
            let high=parallel_counting_pass(records,scratch,&mut self.radix,&mut ends,chunk,
                |r|(key(r)>>10) as usize);
            if high{records.copy_from_slice(scratch);}
        }
    }
    fn hierarchical<T:Copy+Send+Sync>(&mut self,records:&mut[T],scratch:&mut Vec<T>,
                                     key:impl Fn(T)->u32+Copy+Send+Sync) {
        let Some(chunk)=self.chunk_len(records.len())else{
            hierarchical_sort(records,scratch,key);return;
        };
        // The sorted fast path also avoids histogram and scatter work.
        if records.windows(2).all(|w|key(w[0])<=key(w[1])){return;}
        scratch.resize(records.len(),records[0]);
        let mut ends=[0usize;PHASES*SIDE];
        let changed=parallel_counting_pass(records,scratch,&mut self.rows,&mut ends,chunk,
            |r|key(r) as usize/SIDE);
        if !changed {
            // All records are in a single row. Parallel row subdivision
            // cannot help, but the sequential column sort is linear.
            hierarchical_sort(records,scratch,key);return;
        }
        // Use safe disjoint row slices after the parallel row scatter.
        // Balance by population, not by the number of grid rows.
        sort_row_ranges(scratch,records,&ends,0,0,chunk,key);
    }
}
// ends are absolute exclusive offsets. The slice pair is exactly
// [base,ends.last()], and first_row is the first row represented by ends.
fn sort_row_ranges<T:Copy+Send+Sync>(
    src:&[T],dst:&mut[T],ends:&[usize],base:usize,first_row:usize,target:usize,
    key:impl Fn(T)->u32+Copy+Send+Sync,
) {
    debug_assert_eq!(src.len(),dst.len());
    debug_assert_eq!(ends.last().copied().unwrap_or(base)-base,src.len());
    if src.is_empty(){return;}
    if ends.len()>1&&src.len()>target {
        let mid=base+src.len()/2;
        let split=ends.partition_point(|&end|end<mid).saturating_add(1).clamp(1,ends.len()-1);
        let cut=ends[split-1]-base;
        if cut>0&&cut<src.len() {
            let (a,b)=src.split_at(cut);let (x,y)=dst.split_at_mut(cut);
            rayon::join(
                ||sort_row_ranges(a,x,&ends[..split],base,first_row,target,key),
                ||sort_row_ranges(b,y,&ends[split..],base+cut,first_row+split,target,key),
            );
            return;
        }
    }
    let mut cols=[0usize;SIDE];
    let mut start=0;
    for (row,&end) in ends.iter().enumerate(){
        let end=end-base;
        if start==end{continue;}
        let a=&src[start..end];let b=&mut dst[start..end];
        if a.windows(2).all(|w|key(w[0])<=key(w[1])) {
            b.copy_from_slice(a);
        }else if a.len()<=16 {
            b.copy_from_slice(a);
            for i in 1..b.len(){
                let r=b[i];let k=key(r);let mut j=i;
                while j>0&&key(b[j-1])>k {b[j]=b[j-1];j-=1;}
                b[j]=r;
            }
        }else{
            let row_key=(first_row+row)*SIDE;
            let (mut lo,mut hi)=(SIDE-1,0);
            for &r in a {
                let col=key(r) as usize-row_key;
                cols[col]+=1;lo=lo.min(col);hi=hi.max(col);
            }
            let mut at=0;
            for count in &mut cols[lo..=hi]{let n=*count;*count=at;at+=n;}
            for &r in a{
                let col=key(r) as usize-row_key;
                b[cols[col]]=r;cols[col]+=1;
            }
            cols[lo..=hi].fill(0);
        }
        start=end;
    }
}

#[derive(Clone, Copy, Debug)]
enum GridLookup { Binary, Direct, Bitmap, Persistent }
impl Default for GridLookup {
    fn default() -> Self {
        match std::env::var("TIDE_GRID_LOOKUP").as_deref().unwrap_or("direct") {
            "binary" => Self::Binary,
            "direct" => Self::Direct,
            "bitmap" => Self::Bitmap,
            "persistent" => Self::Persistent,
            value => panic!("unknown TIDE_GRID_LOOKUP={value}; use binary, direct, bitmap or persistent"),
        }
    }
}

// Prefix offsets only across the occupied column span of each nonempty row.
// Empty rows need no offsets; dense hotspot rows need only their local span.
// This bounds storage to (SIDE+1)*PHASES*SIDE entries, not per viewer.
#[derive(Clone, Copy, Default)]
struct RowLookup {
    first: usize,
    span: usize,
    offset: usize,
}

#[derive(Default)]
struct CellLookup {
    rows: Vec<RowLookup>,
    offsets: Vec<usize>,
}

impl CellLookup {
    fn rebuild(&mut self, keys: &[u32], rows: &[usize]) {
        self.rows.clear();
        self.offsets.clear();
        for (row, pair) in rows.windows(2).enumerate() {
            let (start, end) = (pair[0], pair[1]);
            let offset = self.offsets.len();
            if start == end {
                self.rows.push(RowLookup { first: 0, span: 0, offset });
                continue;
            }
            let row_key = row * SIDE;
            let first = keys[start] as usize - row_key;
            let stop = keys[end - 1] as usize - row_key + 1;
            let mut at = start;
            for col in first..=stop {
                while at < end && (keys[at] as usize) < row_key + col { at += 1; }
                self.offsets.push(at);
            }
            self.rows.push(RowLookup { first, span: stop - first, offset });
        }
    }

    #[inline]
    fn range(&self, rows: &[usize], row: usize, lo: usize, hi: usize) -> (usize, usize) {
        let r = self.rows[row];
        if r.span == 0 { return (rows[row], rows[row]); }
        let a = r.offset + lo.saturating_sub(r.first).min(r.span);
        let b = r.offset + (hi + 1).saturating_sub(r.first).min(r.span);
        (self.offsets[a], self.offsets[b])
    }
}

// Each occupied column contributes exactly one offset, regardless of the
// distance to the next occupied column. Rank (number of set column bits
// below a boundary) locates the first sorted record at/after that boundary.
// Seven 64-bit words cover all 400 columns, including the exclusive end.
const COLUMN_WORDS:usize=SIDE.div_ceil(64);
#[derive(Default)]
struct BitmapRow {
    occupied:[u64;COLUMN_WORDS],
    prefix:[u16;COLUMN_WORDS],
    offset:usize,
}
impl BitmapRow {
    #[inline]
    fn rank(&self,col:usize)->usize {
        debug_assert!(col<=SIDE);
        let word=col/64;
        let bit=col%64;
        self.prefix[word] as usize+
            (self.occupied[word]&((1u64<<bit)-1)).count_ones() as usize
    }
}
#[derive(Default)]
struct BitmapLookup {
    rows:Vec<BitmapRow>,
    offsets:Vec<usize>,
    // Absolute next nonempty row; 1600 is the sentinel. Bounded by the
    // fixed 4*400 grid rows, independent of player count or identity.
    next_nonempty:Vec<u16>,
}
impl BitmapLookup {
    fn rebuild(&mut self,keys:&[u32],rows:&[usize]) {
        self.rows.clear();self.offsets.clear();
        for (row,pair) in rows.windows(2).enumerate() {
            let (start,end)=(pair[0],pair[1]);
            let mut info=BitmapRow{offset:self.offsets.len(),..Default::default()};
            let mut previous=None;
            for i in start..end {
                let col=keys[i] as usize-row*SIDE;
                if previous==Some(col){continue;}
                previous=Some(col);
                info.occupied[col/64]|=1u64<<(col%64);
                self.offsets.push(i);
            }
            let mut count=0u16;
            for (prefix,bits) in info.prefix.iter_mut().zip(info.occupied) {
                *prefix=count;count+=bits.count_ones() as u16;
            }
            // A sentinel for rank==number of occupied columns, including
            // empty rows. No player-count narrowing or dropped cells.
            self.offsets.push(end);
            self.rows.push(info);
        }
        self.next_nonempty.resize(rows.len(),0);
        let mut next=(rows.len()-1) as u16;
        self.next_nonempty[rows.len()-1]=next;
        for row in (0..rows.len()-1).rev() {
            if rows[row]!=rows[row+1]{next=row as u16;}
            self.next_nonempty[row]=next;
        }
    }
    #[inline]
    fn range(&self,row:usize,lo:usize,hi:usize)->(usize,usize) {
        let r=&self.rows[row];
        (self.offsets[r.offset+r.rank(lo)],self.offsets[r.offset+r.rank(hi+1)])
    }
}
// Relative offsets make row metadata independent of changes to every
// preceding row. Compare complete sorted key slices, not a hash or
// just the population count: equal slices prove equal column ranges.
// This never reuses positions, flags, identities or encoded STATE data.
#[derive(Default)]
struct PersistentRow {
    rank:BitmapRow,
    offsets:Vec<usize>,
}
impl PersistentRow {
    fn rebuild(&mut self,row:usize,keys:&[u32]) {
        self.rank=BitmapRow::default();self.offsets.clear();
        let base=row*SIDE;
        let mut previous=None;
        for (i,&key) in keys.iter().enumerate() {
            let col=key as usize-base;
            if previous==Some(col){continue;}
            previous=Some(col);
            self.rank.occupied[col/64]|=1u64<<(col%64);
            self.offsets.push(i);
        }
        let mut count=0u16;
        for (prefix,bits) in self.rank.prefix.iter_mut().zip(self.rank.occupied) {
            *prefix=count;count+=bits.count_ones() as u16;
        }
        self.offsets.push(keys.len());
    }
}
// Exact change journal, populated only while reconciling old/new
// incremental identities. One bit per phase row and a signed net
// population delta. A same-row column move sets the bit with delta zero.
const GRID_ROWS:usize=PHASES*SIDE;
const DIRTY_WORDS:usize=GRID_ROWS.div_ceil(64);
struct RowChanges {
    bits:[u64;DIRTY_WORDS],
    delta:[isize;GRID_ROWS],
}
impl Default for RowChanges {
    fn default()->Self{Self{bits:[0;DIRTY_WORDS],delta:[0;GRID_ROWS]}}
}
impl RowChanges {
    #[inline]
    fn mark(&mut self,key:u32,delta:isize){
        let row=key as usize/SIDE;
        self.bits[row/64]|=1u64<<(row%64);
        self.delta[row]+=delta;
    }
    fn clear(&mut self){
        // Only reset previously touched deltas; do not clear a large
        // per-row array on every tick with sparse changes.
        for (word,mask) in self.bits.iter_mut().enumerate(){
            let mut bits=std::mem::take(mask);
            while bits!=0 {
                let row=word*64+bits.trailing_zeros() as usize;
                bits&=bits-1;self.delta[row]=0;
            }
        }
    }
    fn rows(&self)->impl Iterator<Item=usize>+'_ {
        self.bits.iter().copied().enumerate().flat_map(|(word,mut bits)|{
            std::iter::from_fn(move||{
                if bits==0{return None;}
                let row=word*64+bits.trailing_zeros() as usize;
                bits&=bits-1;Some(row)
            })
        })
    }
    // Old prefix end of row r plus all deltas at rows <= r is the
    // new prefix end. Change only the runs of endpoints with nonzero
    // accumulated shift. The row directory stays exact even when many
    // players move within a row or two row deltas cancel.
    fn apply(&self,rows:&mut[usize],new_len:usize){
        assert_eq!(rows.len(),GRID_ROWS+1);
        let mut shift=0isize;let mut from=1;
        for row in self.rows(){
            let end=row+1;
            if shift!=0 {
                for at in &mut rows[from..end]{
                    *at=at.checked_add_signed(shift).expect("valid row delta");
                }
            }
            shift+=self.delta[row];from=end;
        }
        if shift!=0{
            for at in &mut rows[from..]{
                *at=at.checked_add_signed(shift).expect("valid final row delta");
            }
        }
        assert_eq!(rows[GRID_ROWS],new_len);
        debug_assert!(rows.windows(2).all(|w|w[0]<=w[1]));
    }
}
struct DirtyRows(Option<Box<RowChanges>>);
impl Default for DirtyRows {
    fn default()->Self{
        match std::env::var("TIDE_GRID_DIRTY_ROWS").as_deref().unwrap_or("off"){
            "off"=>Self(None),"on"=>Self(Some(Box::default())),
            v=>panic!("unknown TIDE_GRID_DIRTY_ROWS={v}; use off or on"),
        }
    }
}

#[derive(Default)]
struct PersistentLookup {
    rows:Vec<PersistentRow>,
    next_nonempty:Vec<u16>,
    previous_keys:Vec<u32>,
    previous_rows:Vec<usize>,
    initialized:bool,
}
impl PersistentLookup {
    // Exchange the previous published key/row vectors with the reusable
    // scratch vectors before publishing the new snapshot. No copy of N
    // keys and no references to a mutable authoritative player row.
    fn capture(&mut self,keys:&mut Vec<u32>,rows:&mut Vec<usize>) {
        std::mem::swap(keys,&mut self.previous_keys);
        std::mem::swap(rows,&mut self.previous_rows);
    }
    fn rebuild(&mut self,keys:&[u32],rows:&[usize])->usize {
        let comparable=self.initialized&&self.previous_rows.len()==rows.len()
            &&self.previous_rows.last().copied()==Some(self.previous_keys.len());
        self.rows.resize_with(rows.len()-1,PersistentRow::default);
        let mut rebuilt=0;
        for (row,pair) in rows.windows(2).enumerate() {
            let new=&keys[pair[0]..pair[1]];
            if comparable {
                let old=&self.previous_keys[self.previous_rows[row]..self.previous_rows[row+1]];
                if old==new{continue;}
            }
            self.rows[row].rebuild(row,new);
            rebuilt+=1;
        }
        // Recompute the small fixed next-row directory only when rows
        // changed between empty and nonempty (or on initial publication).
        if !comparable||self.next_nonempty.len()!=rows.len()
            ||rows.windows(2).zip(self.previous_rows.windows(2))
                .any(|(a,b)|(a[0]==a[1])!=(b[0]==b[1])) {
            self.next_nonempty.resize(rows.len(),0);
            let mut next=(rows.len()-1) as u16;
            self.next_nonempty[rows.len()-1]=next;
            for row in (0..rows.len()-1).rev(){
                if rows[row]!=rows[row+1]{next=row as u16;}
                self.next_nonempty[row]=next;
            }
        }
        self.initialized=true;
        rebuilt
    }
    // The caller has maintained row prefixes from the exact old/new
    // identity journal. A row with no journal entries has an identical
    // multiset of column keys, hence identical sorted relative offsets.
    fn rebuild_changed(&mut self,keys:&[u32],rows:&[usize],changes:&RowChanges)->usize{
        debug_assert!(self.initialized);
        debug_assert_eq!(self.rows.len(),GRID_ROWS);
        let mut rebuilt=0;
        let mut occupancy_changed=false;
        for row in changes.rows(){
            let new=&keys[rows[row]..rows[row+1]];
            let old_empty=self.rows[row].offsets.last().copied()==Some(0);
            occupancy_changed|=old_empty!=new.is_empty();
            self.rows[row].rebuild(row,new);
            rebuilt+=1;
        }
        if occupancy_changed{
            let mut next=GRID_ROWS as u16;
            self.next_nonempty[GRID_ROWS]=next;
            for row in (0..GRID_ROWS).rev(){
                if rows[row]!=rows[row+1]{next=row as u16;}
                self.next_nonempty[row]=next;
            }
        }
        rebuilt
    }
    #[inline]
    fn range(&self,rows:&[usize],row:usize,lo:usize,hi:usize)->(usize,usize) {
        let info=&self.rows[row];let base=rows[row];
        (base+info.offsets[info.rank.rank(lo)],base+info.offsets[info.rank.rank(hi+1)])
    }
}

// Default backends retain the linear row traversal. Bitmap mode jumps over
// empty rows but yields every nonempty row in precisely the original order.
struct ScanRows<'a> {
    next:usize,end:usize,occupied:Option<&'a[u16]>,
}
impl Iterator for ScanRows<'_> {
    type Item=usize;
    #[inline]
    fn next(&mut self)->Option<usize> {
        if self.next>=self.end{return None;}
        let row=self.occupied.map_or(self.next,|rows|rows[self.next] as usize);
        if row>=self.end{self.next=self.end;return None;}
        self.next=row+1;
        Some(row)
    }
}

#[inline]
fn binary_range(keys: &[u32], rows: &[usize], row: usize, lo: usize, hi: usize) -> (usize, usize) {
    let start = rows[row];
    let keys = &keys[start..rows[row + 1]];
    let lo = (row * SIDE + lo) as u32;
    let hi = (row * SIDE + hi) as u32;
    (start + keys.partition_point(|&key| key < lo),
     start + keys.partition_point(|&key| key <= hi))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MembershipMode { Lanes, Mask, Grouped, Word, WordRuns }
impl MembershipMode {
    fn select(name: &str) -> Option<Self> {
        match name {
            "lanes" => Some(Self::Lanes),
            "mask" => Some(Self::Mask),
            "grouped" => Some(Self::Grouped),
            "word" | "word-runs" => {
                #[cfg(target_arch = "x86_64")]
                if std::is_x86_feature_detected!("bmi2") {
                    return Some(if name=="word" {Self::Word}else{Self::WordRuns});
                }
                None
            }
            _ => None,
        }
    }
    fn name(self) -> &'static str {
        match self { Self::Lanes=>"lanes",Self::Mask=>"mask",Self::Grouped=>"grouped",Self::Word=>"word",Self::WordRuns=>"word-runs" }
    }
    fn ordered(self)->bool {matches!(self,Self::Word|Self::WordRuns)}
}
impl Default for MembershipMode {
    fn default() -> Self {
        let name = std::env::var("TIDE_MEMBERSHIP").unwrap_or_else(|_| "mask".into());
        Self::select(&name).unwrap_or_else(|| panic!("unsupported TIDE_MEMBERSHIP={name}; use lanes, mask, grouped, word or word-runs (BMI2)"))
    }
}

// A block is eligible only when all IDs are unique, ascending, dense,
// in one phase and one word. PDEP/PEXT then map ordered lane bits to and
// from the identity word without any per-player bitset lookups.
#[derive(Clone, Copy, Default)]
struct WordBlock {
    word: usize,
    bits: u64,
}
impl WordBlock {
    fn from_ids(ids: &[u32]) -> Self {
        if ids.len() != LANES || ids[0] >= DENSE_IDS { return Self::default(); }
        let (word, _) = Membership::dense_location(ids[0]);
        let phase = ids[0] % PHASES as u32;
        let mut bits = 0u64;
        let mut prev = None;
        for &id in ids {
            if id >= DENSE_IDS || id % PHASES as u32 != phase || prev.is_some_and(|p| p >= id) {
                return Self::default();
            }
            let (w,bit) = Membership::dense_location(id);
            if w != word { return Self::default(); }
            bits |= bit;
            prev = Some(id);
        }
        Self { word, bits }
    }
}

// Per-start suffix metadata for ordered, same-cell, same-word runs.
// Unlike aligned WordBlock, a run can begin at any sorted index and have
// 8..16 lanes. The fallback distance skips up to one SIMD block without
// crossing the start of a profitable run. Build once per tick, not viewer.
const WORD_RUN_MIN:usize=8;
#[derive(Clone,Copy,Default)]
#[repr(C)]
struct WordRun {
    bits:u64,
    word:u16,
    len:u8,
    fallback:u8,
}
impl WordRun {
    fn block(self)->WordBlock {WordBlock{word:self.word as usize,bits:self.bits}}
    fn rebuild(out:&mut Vec<Self>,ids:&[u32],keys:&[u32]) {
        out.resize(ids.len(),Self::default());
        let mut next=Self::default();
        for i in (0..ids.len()).rev() {
            let id=ids[i];
            let mut r=Self{fallback:if next.len as usize>=WORD_RUN_MIN {1}
                else {(next.fallback+1).min(LANES as u8)},..Self::default()};
            if id<DENSE_IDS {
                let (word,bit)=Membership::dense_location(id);
                r.word=word as u16;r.bits=bit;r.len=1;
                if i+1<ids.len() && keys[i]==keys[i+1] && id<ids[i+1]
                    && id%PHASES as u32==ids[i+1]%PHASES as u32
                    && r.word==next.word && next.len>0 && next.len<LANES as u8 {
                    r.bits|=next.bits;r.len+=next.len;
                }
            }
            out[i]=r;next=r;
        }
    }
}

// WordRun's same-cell recurrence cannot cross a phase-row boundary.
// Its fallback distance can depend on the next row, but every caller
// clips block width to the current row's candidate span. Replacing
// the cross-row suffix with a sentinel changes only widths that would
// extend beyond that span, and the clipped result is identical.
#[derive(Clone,Copy,PartialEq,Eq)]
enum WordRunLayout{Flat,Rows}
impl Default for WordRunLayout{
    fn default()->Self{
        match std::env::var("TIDE_WORD_RUN_LAYOUT").as_deref().unwrap_or("flat"){
            "flat"=>Self::Flat,"rows"=>Self::Rows,
            v=>panic!("unknown TIDE_WORD_RUN_LAYOUT={v}; use flat or rows"),
        }
    }
}
impl WordRunLayout{
    fn name(self)->&'static str{match self{Self::Flat=>"flat",Self::Rows=>"rows"}}
}
#[derive(Default)]
struct RowWordRuns{
    rows:Vec<Vec<WordRun>>,
}
impl RowWordRuns{
    fn rebuild_row(out:&mut Vec<WordRun>,ids:&[u32],keys:&[u32]){
        WordRun::rebuild(out,ids,keys);
        // Historical occupancy can migrate across many rows. Retain
        // small allocations for reuse, but trim large vacant tails.
        let n=out.len();
        if out.capacity()>n.saturating_mul(4).saturating_add(64){
            if n==0{*out=Vec::new();}
            else{out.shrink_to(n.max(64));}
        }
    }
    fn rebuild(&mut self,ids:&[u32],keys:&[u32],prefixes:&[usize],
               changes:Option<&RowChanges>)->usize{
        debug_assert_eq!(ids.len(),keys.len());
        debug_assert_eq!(prefixes.len(),GRID_ROWS+1);
        let can_reuse=self.rows.len()==GRID_ROWS;
        self.rows.resize_with(GRID_ROWS,Vec::new);
        if let Some(changes)=changes.filter(|_|can_reuse){
            let mut rebuilt=0;
            for row in changes.rows(){
                let span=prefixes[row]..prefixes[row+1];
                Self::rebuild_row(&mut self.rows[row],&ids[span.clone()],&keys[span]);
                rebuilt+=1;
            }
            return rebuilt;
        }
        for (row,out) in self.rows.iter_mut().enumerate(){
            let span=prefixes[row]..prefixes[row+1];
            Self::rebuild_row(out,&ids[span.clone()],&keys[span]);
        }
        GRID_ROWS
    }
    #[inline]
    fn at(&self,row:usize,offset:usize)->WordRun{self.rows[row][offset]}
}

#[derive(Clone,Copy)]
struct GatherPrefetch(usize);
impl Default for GatherPrefetch {
    fn default()->Self {
        let distance=std::env::var("TIDE_GRID_PREFETCH").ok().map(|v|v.parse::<usize>()
            .expect("TIDE_GRID_PREFETCH integer")).unwrap_or(0);
        assert!(matches!(distance,0|4|8|16|32),"TIDE_GRID_PREFETCH must be 0, 4, 8, 16 or 32");
        Self(distance)
    }
}
// Address formation remains within a live allocation. The instruction is
// only a cache hint; it has no effect on row contents or visibility.
#[inline]
fn prefetch_row<T>(rows:&[T],slot:usize) {
    #[cfg(target_arch="x86_64")]
    if let Some(row)=rows.get(slot) {
        // SAFETY: row is an initialized live reference, and prefetch is
        // supported on x86_64. No pointer dereference or mutation in asm.
        unsafe {
            use std::arch::x86_64::{_mm_prefetch,_MM_HINT_T0};
            _mm_prefetch::<_MM_HINT_T0>((row as *const T).cast::<i8>());
        }
    }
    #[cfg(not(target_arch="x86_64"))]
    let _=(rows,slot);
}

#[cfg(target_arch="x86_64")]
#[inline(always)]
pub(crate) fn prefetch_ref<T>(value:&T) {
    use std::arch::x86_64::{_mm_prefetch,_MM_HINT_T0};
    // SAFETY: the reference is live and initialized. This is a read hint only.
    unsafe { _mm_prefetch::<_MM_HINT_T0>(std::ptr::from_ref(value).cast()); }
}

// A snapshot's output arrays are indexed by sorted position, so
// disjoint mutable slices allow safe parallel publication without locks,
// atomics, temporary per-worker copies, or unsafely initialized vectors.
#[derive(Clone,Copy)]
struct WordFast(bool);
impl Default for WordFast {
    fn default()->Self {
        Self(match std::env::var("TIDE_WORD_FAST").as_deref().unwrap_or("off") {
            "off"=>false,"on"=>true,v=>panic!("unknown TIDE_WORD_FAST={v}; use off or on"),
        })
    }
}
#[derive(Clone,Copy)]
struct SnapshotParallel(usize);
impl Default for SnapshotParallel {
    fn default()->Self {
        let n=std::env::var("TIDE_GRID_PARALLEL").ok().map(|s|s.parse::<usize>()
            .expect("TIDE_GRID_PARALLEL integer")).unwrap_or(0);
        assert!(matches!(n,0|1024|4096|8192),"TIDE_GRID_PARALLEL must be 0, 1024, 4096 or 8192");
        Self(n)
    }
}
#[derive(Clone,Copy)]
enum SnapshotSource<'a> {
    Full(&'a[Record]),Compact(&'a[CompactRecord]),Packed(&'a[u64]),
}
impl SnapshotSource<'_> {
    #[inline]
    fn len(self)->usize {
        match self {Self::Full(r)=>r.len(),Self::Compact(r)=>r.len(),Self::Packed(r)=>r.len()}
    }
    #[inline]
    fn record(self,i:usize,players:&[Option<Player>])->Record {
        let r=match self {
            Self::Full(r)=>return r[i],
            Self::Compact(r)=>r[i],
            Self::Packed(r)=>unpack_record(r[i]),
        };
        let p=players[r.slot].as_ref().expect("live snapshot row");
        debug_assert_eq!(p.id,r.id);
        Record{key:r.key,slot:r.slot,id:r.id,x:p.x,y:p.y,flags:r.flags(p)}
    }
}
#[inline]
fn encode_state_record(p:Record)->[u8;13] {
    let mut wire=[0;13];
    wire[..4].copy_from_slice(&p.id.to_le_bytes());
    wire[4..8].copy_from_slice(&p.x.to_le_bytes());
    wire[8..12].copy_from_slice(&p.y.to_le_bytes());
    wire[12]=p.flags;
    wire
}

#[inline]
fn reusable_wire_row(old:&[u8;13],record:CompactRecord,p:&Player)->bool{
    u32::from_le_bytes([old[0],old[1],old[2],old[3]])==record.id&&
        u32::from_le_bytes([old[4],old[5],old[6],old[7]])==p.x.to_bits()&&
        u32::from_le_bytes([old[8],old[9],old[10],old[11]])==p.y.to_bits()&&
        old[12]==record.flags(p)
}

fn publish_incremental_delta(compact:&[CompactRecord],players:&[Option<Player>],cold:&[Option<PlayerCold>],
    prior_slots:&[usize],prior_wire:&[[u8;13]],info_enabled:bool,info:&mut Vec<InfoFrame>,
    keys:&mut Vec<u32>,xs:&mut Vec<f32>,ys:&mut Vec<f32>,ids:&mut Vec<u32>,slots:&mut Vec<usize>,
    wire:&mut Vec<[u8;13]>,parallel:bool){
    let n=compact.len();
    if parallel{
        keys.resize(n,0);xs.resize(n,0.);ys.resize(n,0.);
        ids.resize(n,0);slots.resize(n,0);wire.resize(n,[0;13]);
        (compact,keys.as_mut_slice(),xs.as_mut_slice(),ys.as_mut_slice(),ids.as_mut_slice(),
            slots.as_mut_slice(),wire.as_mut_slice())
            .into_par_iter().with_min_len(512)
            .for_each(|(&r,key,x,y,id,slot,bytes)|{
                let p=players[r.slot].as_ref().expect("live snapshot row");
                let old=prior_slots.get(r.slot).and_then(|&row|prior_wire.get(row))
                    .filter(|old|reusable_wire_row(old,r,p));
                *key=r.key;*x=p.x;*y=p.y;*id=r.id;*slot=r.slot;
                *bytes=old.copied().unwrap_or_else(||encode_state_record(Record{
                    key:r.key,slot:r.slot,id:r.id,x:p.x,y:p.y,flags:r.flags(p)}));
            });
        if info_enabled{
            info.resize_with(players.len(),InfoFrame::default);
            info.par_iter_mut().zip(players.par_iter()).zip(cold.par_iter())
                .with_min_len(512).for_each(|((frame,p),c)|{
                    if let Some(p)=p{
                        if frame.id!=p.id||frame.len==0{
                            frame.refresh(p.id,&c.as_ref().expect("live cold row").name);
                        }
                    }
                });
        }
        return;
    }
    keys.clear();xs.clear();ys.clear();ids.clear();slots.clear();wire.clear();
    keys.reserve(n);xs.reserve(n);ys.reserve(n);ids.reserve(n);slots.reserve(n);wire.reserve(n);
    if info_enabled{info.resize_with(players.len(),InfoFrame::default);}
    for &r in compact{
        let p=players[r.slot].as_ref().expect("live snapshot row");
        let old=prior_slots.get(r.slot).and_then(|&row|prior_wire.get(row))
            .filter(|old|reusable_wire_row(old,r,p));
        keys.push(r.key);xs.push(p.x);ys.push(p.y);ids.push(r.id);slots.push(r.slot);
        wire.push(old.copied().unwrap_or_else(||encode_state_record(Record{
            key:r.key,slot:r.slot,id:r.id,x:p.x,y:p.y,flags:r.flags(p)})));
        if info_enabled{
            let frame=&mut info[r.slot];
            if frame.id!=r.id||frame.len==0{
                frame.refresh(r.id,&cold[r.slot].as_ref().expect("live cold row").name);
            }
        }
    }
}

// Geometry depends on coordinates, the immutable subject snapshot, and
// the due phase, not the viewer's identity or previous membership.
// Share only bit-identical coordinates: no quantization or fuzzy reuse.
#[derive(Clone,Copy)]
struct GeometryBlock {
    base:usize,
    len:u8,
    phase:u8,
    outer:u16,
    entry:u16,
    use_group:bool,
}
#[derive(Clone,Copy)]
struct GeometryPlan {start:usize,end:usize,candidates:usize}
#[derive(Default)]
struct SharedGeometry {
    tick:Option<u32>,
    counts:HashMap<u64,usize>,
    plans:HashMap<u64,GeometryPlan>,
    blocks:Vec<GeometryBlock>,
}
const MAX_SHARED_BLOCKS:usize=262_144;
const MAX_SHARED_PLANS:usize=16_384;
#[derive(Clone,Copy)]
struct SharedThreshold(usize);
impl Default for SharedThreshold {
    fn default()->Self {
        let n=std::env::var("TIDE_SHARED_AOI").ok().map(|v|v.parse::<usize>()
            .expect("TIDE_SHARED_AOI integer")).unwrap_or(0);
        assert!(n==0||(2..=64).contains(&n),"TIDE_SHARED_AOI must be 0 or 2..=64");
        Self(n)
    }
}
#[inline]
fn position_key(x:f32,y:f32)->u64 {
    ((x.to_bits() as u64)<<32)|y.to_bits() as u64
}

// Different positions can have the same exact rectangular query
// windows and the same conservative band class. That is sufficient
// for sharing the ordered candidate-block plan, NOT the final masks.
// Each axis packs four 9-bit window endpoints, a 9-bit base-cell anchor
// and (for Subcell) a 3-bit subcell. No hash collisions are trusted.
#[derive(Clone,Copy,PartialEq,Eq,Hash)]
struct GroupKey(u64,u64);
#[inline]
fn group_axis(v:f32,bounds:CellBounds)->u64 {
    let mut key=u64::from(cell(v-50.)) |
        (u64::from(cell(v+50.))<<9) |
        (u64::from(cell(v-155.))<<18) |
        (u64::from(cell(v+155.))<<27);
    match bounds {
        CellBounds::Off=>{},
        CellBounds::On=>key|=u64::from(cell(v))<<36,
        CellBounds::Subcell=>{
            let (c,s)=subcell(v);
            key|=(c as u64)<<36|(s as u64)<<45;
        }
    }
    key
}
#[inline]
fn group_key(x:f32,y:f32,bounds:CellBounds)->GroupKey {
    GroupKey(group_axis(x,bounds),group_axis(y,bounds))
}
#[derive(Clone,Copy)]
struct ViewerExtent {
    min_x:f32,max_x:f32,min_y:f32,max_y:f32,
    count:usize,
}
impl ViewerExtent {
    fn new(x:f32,y:f32)->Self {Self{min_x:x,max_x:x,min_y:y,max_y:y,count:1}}
    fn add(&mut self,x:f32,y:f32) {
        self.min_x=self.min_x.min(x);self.max_x=self.max_x.max(x);
        self.min_y=self.min_y.min(y);self.max_y=self.max_y.max(y);
        self.count+=1;
    }
    #[inline]
    fn contains(self,x:f32,y:f32)->bool {
        x>=self.min_x&&x<=self.max_x&&y>=self.min_y&&y<=self.max_y
    }
    // For each axis, correctly rounded subject-minus-viewer subtraction
    // is monotone in the viewer coordinate. The absolute extrema occur
    // at the endpoints (or zero for the minimum when inside the interval).
    // Nonnegative squaring and addition are also monotone in IEEE f32.
    // These bounds therefore enclose the actual, non-FMA distance kernel,
    // including cases exactly on the visibility/hysteresis thresholds.
    #[inline]
    fn axis(subject:f32,lo:f32,hi:f32)->(f32,f32) {
        let a=(subject-lo).abs();let b=(subject-hi).abs();
        let near=if subject<lo{a}else if subject>hi{b}else{0.};
        (near,a.max(b))
    }
    #[inline]
    fn distance(self,x:f32,y:f32)->(f32,f32) {
        let (xl,xh)=Self::axis(x,self.min_x,self.max_x);
        let (yl,yh)=Self::axis(y,self.min_y,self.max_y);
        (xl*xl+yl*yl,xh*xh+yh*yh)
    }
}
#[derive(Clone,Copy)]
struct GroupBlock {
    fixed:GeometryBlock,
    uncertain:u16,
}
impl GroupBlock {
    fn classify(mut block:GeometryBlock,accepted:bool,extent:ViewerExtent,
                xs:&[f32],ys:&[f32],radius_sq:f32)->Self {
        let mut uncertain=0;
        if accepted {
            let bits=all_lanes(block.len as usize);
            block.outer=bits;block.entry=bits;
        }else{
            let entry_sq=radius_sq.min(crate::kernels::ENTRY_SQ);
            let base=block.base;
            for lane in 0..block.len as usize {
                let (lo,hi)=extent.distance(xs[base+lane],ys[base+lane]);
                let bit=1u16<<lane;
                if hi<=entry_sq {block.outer|=bit;block.entry|=bit;}
                else if lo>radius_sq { /* definitively outside */ }
                else if hi<=radius_sq&&lo>entry_sq {block.outer|=bit;}
                else {uncertain|=bit;}
            }
        }
        Self{fixed:block,uncertain}
    }
    #[inline]
    fn resolve(self,grid:&Grid,px:f32,py:f32,tick:u32)->GeometryBlock {
        let mut b=self.fixed;
        if self.uncertain==0{return b;}
        let r2=if b.phase as usize==tick as usize%PHASES{24025.}else{2500.};
        if self.uncertain.count_ones()<=4 {
            // Sparse uncertainty avoids a full vector load/compare. The
            // exact operations are identical to candidate_masks.
            let mut bits=self.uncertain;
            while bits!=0 {
                let lane=bits.trailing_zeros() as usize;
                let bit=1u16<<lane;bits&=bits-1;
                let i=b.base+lane;
                let dx=grid.xs[i]-px;let dy=grid.ys[i]-py;
                let d=dx*dx+dy*dy;
                if d<=r2 {
                    b.outer|=bit;
                    if d<=crate::kernels::ENTRY_SQ {b.entry|=bit;}
                }
            }
        }else{
            // For dense uncertainty, use the unchanged dispatched SIMD
            // kernel on the complete original block.
            let end=b.base+b.len as usize;
            (b.outer,b.entry)=grid.kernel.masks(&grid.xs[b.base..end],&grid.ys[b.base..end],px,py,r2);
        }
        b
    }
}
#[derive(Clone,Copy)]
struct GroupPlan {range:GeometryPlan,extent:ViewerExtent}
#[derive(Default)]
struct GroupGeometry {
    tick:Option<u32>,
    extents:HashMap<GroupKey,ViewerExtent>,
    plans:HashMap<GroupKey,GroupPlan>,
    blocks:Vec<GroupBlock>,
}
#[derive(Clone,Copy)]
struct GroupThreshold(usize);
impl Default for GroupThreshold {
    fn default()->Self {
        let n=std::env::var("TIDE_GROUP_AOI").ok().map(|v|v.parse::<usize>()
            .expect("TIDE_GROUP_AOI integer")).unwrap_or(0);
        assert!(n==0||(2..=64).contains(&n),"TIDE_GROUP_AOI must be 0 or 2..=64");
        Self(n)
    }
}

// 0 preserves the existing per-membership-block dispatch. Wider spans
// classify 32/64 positions at once without changing the membership walk.
#[derive(Clone,Copy)]
struct AoiBatch(usize);
impl Default for AoiBatch {
    fn default()->Self{
        let n=std::env::var("TIDE_AOI_BATCH").ok().map(|s|s.parse::<usize>()
            .expect("TIDE_AOI_BATCH integer")).unwrap_or(0);
        assert!(matches!(n,0|32|64),"TIDE_AOI_BATCH must be 0, 32 or 64");
        Self(n)
    }
}
// Unconsumed low bits correspond exactly to the next subject in the
// original span. A variable-width membership block can straddle a
// kernel batch boundary; consume its old tail plus the new prefix.
struct MaskCursor {
    outer:u64,entry:u64,available:usize,loaded:usize,
}
impl MaskCursor {
    fn new(start:usize)->Self{Self{outer:0,entry:0,available:0,loaded:start}}
    #[inline]
    fn take(&mut self,len:usize,stop:usize,batch:usize,
            mut load:impl FnMut(usize,usize)->(u64,u64))->(u16,u16){
        debug_assert!((1..=LANES).contains(&len));
        if self.available<len {
            let old=self.available;
            let end=(self.loaded+batch).min(stop);
            debug_assert!(end-self.loaded>=len-old);
            let (a,b)=load(self.loaded,end);
            let need=len-old;
            let bits=all_lanes(need) as u64;
            let outer=(self.outer|((a&bits)<<old)) as u16;
            let entry=(self.entry|((b&bits)<<old)) as u16;
            self.outer=a>>need;self.entry=b>>need;
            self.available=end-self.loaded-need;self.loaded=end;
            (outer,entry)
        }else{
            let bits=all_lanes(len) as u64;
            let outer=(self.outer&bits) as u16;let entry=(self.entry&bits) as u16;
            self.outer>>=len;self.entry>>=len;self.available-=len;
            (outer,entry)
        }
    }
}

// The simulation owns a mutable Vec until publishing a tick. In move
// mode queued senders hold the same immutable allocation, not a copy.
// Grid readers continue to see the published wire rows. Before the next
// rebuild, only exclusive allocations are recovered for writing.
const RETIRED_WIRE_LIMIT:usize=4;
#[derive(Default)]
pub(crate) struct WireRows {
    rows:Vec<[u8;13]>,
    published:Option<Arc<Vec<[u8;13]>>>,
    retired:Vec<Arc<Vec<[u8;13]>>>,
}
impl std::ops::Deref for WireRows {
    type Target=Vec<[u8;13]>;
    #[inline]
    fn deref(&self)->&Self::Target{
        self.published.as_deref().unwrap_or(&self.rows)
    }
}
impl WireRows {
    pub(crate) fn publish(&mut self)->Arc<Vec<[u8;13]>> {
        if let Some(rows)=&self.published{return Arc::clone(rows);}
        let rows=Arc::new(std::mem::take(&mut self.rows));
        self.published=Some(Arc::clone(&rows));
        rows
    }
    fn recover(&mut self,rows:Vec<[u8;13]>) {
        if rows.capacity()>self.rows.capacity(){self.rows=rows;}
    }
    fn recover_retired(&mut self) {
        let mut i=0;
        while i<self.retired.len() {
            let previous=self.retired.swap_remove(i);
            match Arc::try_unwrap(previous){
                Ok(rows)=>self.recover(rows),
                Err(previous)=>{
                    // Reinsert at the same index; examine each original
                    // entry exactly once even when none are available.
                    self.retired.push(previous);
                    let last=self.retired.len()-1;
                    self.retired.swap(i,last);i+=1;
                }
            }
        }
    }
    fn begin_rebuild(&mut self) {
        // No retirement work on the original Vec-only path.
        if self.published.is_none()&&self.retired.is_empty(){return;}
        self.recover_retired();
        if let Some(previous)=self.published.take() {
            match Arc::try_unwrap(previous){
                Ok(rows)=>self.recover(rows),
                Err(previous)=>{
                    // Dropping an extra retained reference never drops
                    // queued data. Other owners keep it live. Bound the
                    // number of snapshots retained solely for recycling.
                    if self.retired.len()<RETIRED_WIRE_LIMIT{self.retired.push(previous);}
                }
            }
        }
    }

    // Caller proves identical ordered identity/layout. If no payload
    // changed, preserve the entire publication, including its Arc.
    // Otherwise take exclusive ownership or copy the old bytes once
    // into a recycled allocation before patching. Queued readers can
    // never observe mutations of the snapshot they already own.
    fn patch_rows(&mut self,changed:&[(usize,[u8;13])]){
        if changed.is_empty(){return;}
        if let Some(previous)=self.published.take(){
            self.recover_retired();
            match Arc::try_unwrap(previous){
                Ok(rows)=>self.rows=rows,
                Err(previous)=>{
                    self.rows.clear();
                    self.rows.extend_from_slice(previous.as_slice());
                    if self.retired.len()<RETIRED_WIRE_LIMIT{self.retired.push(previous);}
                }
            }
        }
        for &(i,bytes) in changed{self.rows[i]=bytes;}
    }

    // All rows in [0, prefix) have already been validated against this
    // publication. Retain unchanged prefix bytes, apply its exact delta,
    // then let the caller overwrite every row in [prefix, len).
    // With outstanding readers only the preserved prefix is copied.
    fn begin_suffix_refresh(&mut self,prefix:usize,changed:&[(usize,[u8;13])]){
        let len=self.len();
        assert!(prefix<=len);
        if let Some(previous)=self.published.take(){
            self.recover_retired();
            match Arc::try_unwrap(previous){
                Ok(rows)=>self.rows=rows,
                Err(previous)=>{
                    self.rows.clear();
                    self.rows.extend_from_slice(&previous[..prefix]);
                    self.rows.resize(len,[0;13]);
                    if self.retired.len()<RETIRED_WIRE_LIMIT{self.retired.push(previous);}
                }
            }
        }
        for &(i,bytes) in changed{
            debug_assert!(i<prefix);
            self.rows[i]=bytes;
        }
        debug_assert_eq!(self.rows.len(),len);
    }
}

struct WireDenseSuffix(bool);
impl Default for WireDenseSuffix{
    fn default()->Self{
        Self(match std::env::var("TIDE_WIRE_DENSE_SUFFIX").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_WIRE_DENSE_SUFFIX={v}; use off or on"),
        })
    }
}

struct WireReuse(bool);
impl Default for WireReuse{
    fn default()->Self{
        Self(match std::env::var("TIDE_WIRE_REUSE").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_WIRE_REUSE={v}; use off or on"),
        })
    }
}

struct StateCount(bool);
impl Default for StateCount {
    fn default()->Self {
        match std::env::var("TIDE_STATE_COUNT").as_deref().unwrap_or("runs") {
            "runs"=>Self(false),"mask"=>Self(true),
            v=>panic!("unknown TIDE_STATE_COUNT={v}; use runs or mask"),
        }
    }
}

#[derive(Clone,Copy,Default)]
pub(crate) struct StateSelection{pub(crate) base:usize,pub(crate) end:usize,pub(crate) bits:u64}
impl StateSelection{
    // Coalesce consecutive accepted cells before any packet path walks
    // them. A masked cell or the viewer's own row always breaks the span.
    #[inline]
    fn append_span(items:&mut Vec<Self>,base:usize,end:usize){
        if let Some(last)=items.last_mut(){
            if last.bits==0&&last.end==base{
                last.end=end;
                return;
            }
        }
        items.push(Self{base,end,bits:0});
    }
    pub(crate) fn for_each_run(items:&[Self],mut emit:impl FnMut(std::ops::Range<usize>)){
        for item in items{
            if item.bits==0{
                if item.base<item.end{emit(item.base..item.end);}
                continue;
            }
            let mut bits=item.bits;
            while bits!=0{
                let first=bits.trailing_zeros() as usize;
                let len=(bits>>first).trailing_ones() as usize;
                let start=item.base+first;
                emit(start..(start+len).min(item.end));
                let stop=first+len;
                bits=if stop==64{0}else{bits&(u64::MAX<<stop)};
            }
        }
    }
    pub(crate) fn count(items:&[Self])->usize{
        items.iter().map(|item|if item.bits==0{item.end-item.base}else{item.bits.count_ones() as usize}).sum()
    }
    pub(crate) fn classify(items:&[Self],frame_capacity:usize)->(usize,usize){
        assert!(frame_capacity>0);
        let mut total_runs=0;let mut last_end=None;
        let mut frame_used=0;let mut frame_runs=0;let mut maximum=0;
        Self::for_each_run(items,|run|{
            let continued=last_end==Some(run.start);
            if !continued{total_runs+=1;}
            let mut at=run.start;
            while at<run.end{
                if frame_used==0||!continued&&at==run.start{frame_runs+=1;}
                let take=(run.end-at).min(frame_capacity-frame_used);
                at+=take;frame_used+=take;
                if frame_used==frame_capacity{
                    maximum=maximum.max(frame_runs);
                    frame_used=0;frame_runs=0;
                }
            }
            last_end=Some(run.end);
        });
        (total_runs,maximum.max(frame_runs))
    }
    pub(crate) fn expand(items:&[Self],runs:&mut Vec<std::ops::Range<usize>>){
        Self::for_each_run(items,|run|{
            if let Some(last)=runs.last_mut().filter(|last|last.end==run.start){last.end=run.end;}
            else{runs.push(run);}
        });
    }
}

// Gather selection geometry as the survey emits spans and masks. Packet
// dispatch then reuses these totals instead of walking all mask runs again.
#[derive(Default)]
pub(crate) struct SelectionStats{
    runs:usize,
    frame_used:usize,
    frame_runs:usize,
    max_frame_runs:usize,
    last_end:Option<usize>,
}
impl SelectionStats{
    #[inline]
    pub(crate) fn push_span(&mut self,start:usize,end:usize,capacity:usize){
        if start>=end{return;}
        let continued=self.last_end==Some(start);
        self.runs+=usize::from(!continued);
        self.frame_runs+=usize::from(self.frame_used==0||!continued);
        self.frame_used+=end-start;
        if self.frame_used>=capacity{
            // Every further packet touched by this span has just one run.
            self.max_frame_runs=self.max_frame_runs.max(self.frame_runs);
            self.frame_used%=capacity;
            self.frame_runs=usize::from(self.frame_used!=0);
        }
        self.last_end=Some(end);
    }
    // Count transitions in parallel within a packet. A sequence that
    // crosses a packet boundary is one global run but counts in both
    // packets. Split only at the selected row that fills the packet.
    #[inline]
    pub(crate) fn push_mask(&mut self,base:usize,end:usize,mut bits:u64,capacity:usize){
        debug_assert!(capacity!=0&&end>=base&&end-base<=64);
        debug_assert!(bits==0||64-bits.leading_zeros() as usize<=end-base);
        let mut count=bits.count_ones() as usize;
        while count!=0{
            let room=capacity-self.frame_used;
            let part=if count<=room{bits}else{Self::first_selected(bits,room)};
            let start=base+part.trailing_zeros() as usize;
            let continued=self.last_end==Some(start);
            let runs=(part&!(part<<1)).count_ones() as usize;
            self.runs+=runs-usize::from(continued);
            self.frame_runs+=runs-usize::from(continued&&self.frame_used!=0);
            self.last_end=Some(base+(64-part.leading_zeros() as usize));
            self.frame_used+=count.min(room);
            if self.frame_used==capacity{
                self.max_frame_runs=self.max_frame_runs.max(self.frame_runs);
                self.frame_used=0;self.frame_runs=0;
            }
            if count<=room{break;}
            bits^=part;
            count-=room;
        }
    }
    #[inline]
    fn first_selected(bits:u64,n:usize)->u64{
        debug_assert!(n>0&&n<bits.count_ones() as usize);
        #[cfg(all(target_arch="x86_64",target_feature="bmi2"))]
        // SAFETY: the native build targets BMI2. The strict count bound
        // above also makes n < 64, so no full-width shift is possible.
        unsafe{std::arch::x86_64::_pdep_u64((1u64<<n)-1,bits)}
        #[cfg(not(all(target_arch="x86_64",target_feature="bmi2")))]
        {
            let mut tail=bits;
            for _ in 0..n{tail&=tail-1;}
            bits^tail
        }
    }
    pub(crate) fn run_count(&self)->usize{self.runs}
    pub(crate) fn max_runs_per_frame(&self)->usize{
        self.max_frame_runs.max(self.frame_runs)
    }
}

// Borrowed publication certificate. Queued UDP plans clone the owner,
// never a borrowed slice. The contiguous fallback still uses bytes.
pub(crate) struct CommonPrefix<'a>{
    pub(crate) bytes:&'a[u8],
    pub(crate) owner:Option<&'a Arc<Vec<u8>>>,
    pub(crate) start:usize,
    pub(crate) rows:usize,
}
#[derive(Default)]
pub struct Grid {
    // Sort scratch (cold to the viewer scan).
    records: Vec<Record>,
    radix_scratch: Vec<Record>,
    parallel_sort:ParallelSortScratch,
    compact: Vec<CompactRecord>,
    survey_order:survey::PublicationOrder,
    compact_scratch: Vec<CompactRecord>,
    packed:Vec<u64>,
    packed_scratch:Vec<u64>,
    incremental: IncrementalScratch,
    incremental_mode:IncrementalMode,
    dirty_rows:DirtyRows,
    #[cfg(test)]
    dirty_publications:usize,
    structural_ready:bool,
    // Changes only when the ordered (key,id,slot) publication changes
    // or is rebuilt without an exact reuse certificate.
    layout_epoch:u64,
    wire_reuse:WireReuse,
    wire_dense_suffix:WireDenseSuffix,
    #[cfg(test)]
    wire_dense_prefix_rows:usize,
    wire_changes:Vec<(usize,[u8;13])>,
    // A certificate for this rebuild only, set after a complete
    // incremental wire refresh. A skipped/dense rebuild is not a delta.
    geometry_publication:u64,
    geometry_delta_valid:bool,
    view_delta:reuse::Delta,
    view_bulk_replay:reuse::BulkReplay,
    #[cfg(test)]
    wire_quiet_reuses:usize,
    spatial_epoch:Option<u64>,
    #[cfg(test)]
    event_reuses:usize,
    #[cfg(test)]
    structural_reuses:usize,
    record_mode: GridRecord,
    gather_prefetch:GatherPrefetch,
    snapshot_parallel:SnapshotParallel,
    info_cache: InfoCache,
    info: Vec<InfoFrame>,
    sort: GridSort,
    lookup: GridLookup,
    cells: CellLookup,
    bitmap: BitmapLookup,
    persistent:PersistentLookup,
    kernel: Dispatch,
    aoi_batch:AoiBatch,
    state_count:StateCount,
    membership: MembershipMode,
    word_fast:WordFast,
    cell_bounds: CellBounds,
    shared_threshold:SharedThreshold,
    shared:SharedGeometry,
    group_threshold:GroupThreshold,
    grouped:GroupGeometry,
    tile_threshold:tile::TileThreshold,
    tile_bulk:tile::BulkMode,
    tile_bulk_union:tile::BulkUnionMode,
    tile_hybrid:tile::HybridMode,
    tile_common_scatter:tile::CommonScatterMode,
    tile_symmetric:tile::SymMode,
    tile_state_order:tile::StateOrder,
    tile_preparation:tile::Preparation,
    tile_extent_delta:tile::ExtentDelta,
    tile_extent_lookup:tile::ExtentLookup,
    tile_horizon:tile::HorizonMode,
    view_reuse:reuse::Mode,
    reuse_geometry:reuse::Geometry,
    tiles:tile::TileCache,
    survey:survey::SurveyGrid,
    word_blocks: Vec<WordBlock>,
    word_runs: Vec<WordRun>,
    word_run_layout:WordRunLayout,
    row_word_runs:RowWordRuns,
    #[cfg(test)]
    word_rows_rebuilt:usize,
    keys: Vec<u32>,
    xs: Vec<f32>,
    ys: Vec<f32>,
    ids: Vec<u32>,
    slots: Vec<usize>,
    pub(crate) wire: WireRows,
    rows: Vec<usize>,
}
impl Grid {
    pub fn configuration(&self) -> (&'static str, &'static str, &'static str, &'static str) {
        (self.kernel.name(), match self.sort {
            GridSort::Comparison => "comparison",
            GridSort::Radix => "radix",
            GridSort::RadixFused => "radix-fused",
            GridSort::Hierarchical => "hierarchical",
            GridSort::RadixParallel => "radix-parallel",
            GridSort::HierarchicalParallel => "hierarchical-parallel",
        }, match self.lookup {
            GridLookup::Binary => "binary",
            GridLookup::Direct => "direct",
            GridLookup::Bitmap => "bitmap",
            GridLookup::Persistent => "persistent",
        }, self.membership.name())
    }

    pub(crate) fn wire_reuse_name(&self)->&'static str{if self.wire_reuse.0{"on"}else{"off"}}
    #[cfg(test)]
    pub(crate) fn force_wire_reuse(&mut self,on:bool){self.wire_reuse=WireReuse(on);}
    #[cfg(test)]
    pub(crate) fn force_wire_dense_suffix(&mut self,on:bool){self.wire_dense_suffix=WireDenseSuffix(on);}
    #[cfg(test)]
    pub(crate) fn wire_dense_prefix_rows(&self)->usize{self.wire_dense_prefix_rows}
    #[cfg(test)]
    pub(crate) fn wire_quiet_reuses(&self)->usize{self.wire_quiet_reuses}
    pub(crate) fn view_reuse_name(&self)->&'static str{self.view_reuse.name()}
    #[cfg(test)]
    pub(crate) fn force_view_reuse(&mut self,on:bool){
        self.view_reuse=reuse::Mode::force(on);
        self.reuse_geometry.invalidate();
    }
    #[cfg(test)]
    pub(crate) fn force_geometry_delta(&mut self,on:bool){self.view_delta=reuse::Delta(on);}
    #[cfg(test)]
    pub(crate) fn force_bulk_replay(&mut self,on:bool){self.view_bulk_replay=reuse::BulkReplay(on);}
    #[cfg(test)]
    pub(crate) fn geometry_delta_publications(&self)->usize{self.reuse_geometry.delta_publications()}
    #[cfg(test)]
    pub(crate) fn neighborhood_revision(&self,x:f32,y:f32)->u64{self.reuse_geometry.revision(x,y)}
    pub(crate) fn aoi_batch_size(&self)->usize{self.aoi_batch.0}
    pub(crate) fn counts_state(&self)->bool{self.state_count.0}
    #[cfg(test)]
    pub(crate) fn force_state_count(&mut self,on:bool){self.state_count=StateCount(on);}
    #[cfg(test)]
    pub(crate) fn force_aoi_batch(&mut self,n:usize){self.aoi_batch=AoiBatch(n);self.shared.tick=None;self.grouped.tick=None;}
    pub(crate) fn shared_threshold(&self)->usize {self.shared_threshold.0}
    pub(crate) fn group_threshold(&self)->usize {self.group_threshold.0}
    #[cfg(test)]
    pub(crate) fn force_group_aoi(&mut self,n:usize){self.group_threshold=GroupThreshold(n);self.grouped.tick=None;}
    #[cfg(test)]
    pub(crate) fn group_plan_count(&self)->usize {self.grouped.plans.len()}
    #[cfg(test)]
    pub(crate) fn force_shared(&mut self,n:usize){self.shared_threshold=SharedThreshold(n);self.shared.tick=None;self.grouped.tick=None;}
    pub(crate) fn record_name(&self)->&'static str {self.record_mode.name()}
    pub(crate) fn incremental_name(&self)->&'static str{self.incremental_mode.name()}
    pub(crate) fn dirty_rows_name(&self)->&'static str{if self.dirty_rows.0.is_some(){"on"}else{"off"}}
    pub(crate) fn word_run_layout_name(&self)->&'static str{self.word_run_layout.name()}
    #[cfg(test)]
    pub(crate) fn force_word_run_layout(&mut self,rows:bool){self.word_run_layout=if rows{WordRunLayout::Rows}else{WordRunLayout::Flat};self.structural_ready=false;}
    #[cfg(test)]
    pub(crate) fn word_rows_rebuilt(&self)->usize{self.word_rows_rebuilt}
    #[cfg(test)]
    pub(crate) fn force_dirty_rows(&mut self,on:bool){self.dirty_rows=DirtyRows(if on{Some(Box::default())}else{None});self.structural_ready=false;}
    #[cfg(test)]
    pub(crate) fn dirty_publications(&self)->usize{self.dirty_publications}
    #[cfg(test)]
    pub(crate) fn force_incremental(&mut self,name:&str){
        self.incremental_mode=match name{"reference"=>IncrementalMode::Reference,"lazy"=>IncrementalMode::Lazy,"reuse"=>IncrementalMode::Reuse,_=>panic!("unknown incremental mode")};
        self.structural_ready=false;
    }
    #[cfg(test)]
    pub(crate) fn structural_reuses(&self)->usize{self.structural_reuses}
    #[cfg(test)]
    pub(crate) fn force_lookup(&mut self,name:&str){
        self.lookup=match name{"direct"=>GridLookup::Direct,"binary"=>GridLookup::Binary,"bitmap"=>GridLookup::Bitmap,"persistent"=>GridLookup::Persistent,_=>panic!("unknown lookup")};
        self.persistent=PersistentLookup::default();self.structural_ready=false;
        self.shared.tick=None;self.grouped.tick=None;
    }
    pub(crate) fn prefetch_distance(&self)->usize {self.gather_prefetch.0}
    pub(crate) fn parallel_threshold(&self)->usize{self.snapshot_parallel.0}
    #[cfg(test)]
    pub(crate) fn force_hierarchical(&mut self){self.sort=GridSort::Hierarchical;self.shared.tick=None;self.grouped.tick=None;}
    #[cfg(test)]
    pub(crate) fn force_persistent_lookup(&mut self){self.lookup=GridLookup::Persistent;self.persistent=PersistentLookup::default();self.structural_ready=false;self.shared.tick=None;self.grouped.tick=None;}
    #[cfg(test)]
    pub(crate) fn force_parallel(&mut self,n:usize){self.snapshot_parallel=SnapshotParallel(n);}
    #[cfg(test)]
    pub(crate) fn force_prefetch(&mut self,distance:usize){self.gather_prefetch=GatherPrefetch(distance);}
    pub(crate) fn storage_name(&self)->&'static str {WordLayout::configured().name()}
    pub(crate) fn info_cache_name(&self)->&'static str {
        if self.info_cache.enabled() {"on"} else {"off"}
    }
    #[cfg(test)]
    pub(crate) fn force_record(&mut self,name:&str) {
        self.record_mode=match name {"full"=>GridRecord::Full,"compact"=>GridRecord::Compact,
            "incremental"=>GridRecord::Incremental,"packed"=>GridRecord::Packed,_=>panic!("unknown record mode")};
        // Incremental input must already be sorted by (key,id).
        self.compact.clear();self.survey_order=Default::default();self.packed.clear();self.structural_ready=false;
    }
    #[cfg(test)]
    pub(crate) fn force_info_cache(&mut self,on:bool) {
        self.info_cache=if on {InfoCache::On}else{InfoCache::Off};
    }
    #[inline]
    fn append_info(&self,cold:&[Option<PlayerCold>],i:usize,out:&mut Vec<u8>) {
        let slot=self.slots[i];
        if self.info_cache.enabled() {
            debug_assert_eq!(self.info[slot].id,self.ids[i]);
            self.info[slot].append(out);
        } else {
            let at=begin(out,S_INFO);
            out.u32(self.ids[i]).str(&cold[slot].as_ref().unwrap().name);
            end(out,at);
        }
    }

    pub(crate) fn cell_bounds_name(&self)->&'static str {
        self.cell_bounds.name()
    }
    #[cfg(test)]
    pub(crate) fn force_cell_bounds(&mut self,on:bool) {
        self.cell_bounds=if on {CellBounds::On}else{CellBounds::Off};
        self.shared.tick=None;self.grouped.tick=None;
    }
    #[cfg(test)]
    pub(crate) fn force_subcell_bounds(&mut self){self.cell_bounds=CellBounds::Subcell;self.shared.tick=None;self.grouped.tick=None;}
    #[cfg(test)]
    pub(crate) fn force_membership(&mut self, name: &str) -> bool {
        if let Some(mode) = MembershipMode::select(name) {
            self.membership = mode;
            self.structural_ready=false;
            self.shared.tick=None;self.grouped.tick=None;
            true
        } else { false }
    }

    #[inline]
    fn range(&self, row: usize, lo: usize, hi: usize) -> (usize, usize) {
        match self.lookup {
            GridLookup::Binary => binary_range(&self.keys, &self.rows, row, lo, hi),
            GridLookup::Direct => self.cells.range(&self.rows, row, lo, hi),
            GridLookup::Bitmap => self.bitmap.range(row,lo,hi),
            GridLookup::Persistent => self.persistent.range(&self.rows,row,lo,hi),
        }
    }

    #[inline]
    fn scan_rows(&self,phase:usize,lo:u32,hi:u32)->ScanRows<'_> {
        ScanRows{next:phase*SIDE+lo as usize,end:phase*SIDE+hi as usize+1,
            occupied:match self.lookup{GridLookup::Bitmap=>Some(&self.bitmap.next_nonempty),
                GridLookup::Persistent=>Some(&self.persistent.next_nonempty),_=>None}}
    }

    // Only called on a chat submission. The published grid is from the
    // previous completed tick; recheck current position, layer and slot ID.
    // A just-connected or dev-teleported player may not be indexed until
    // the next rebuild. Bound even pathological crowds before sorting.
    pub fn chat_near(&self,players:&[Option<Player>],sender:u32,x:f32,y:f32,layer:u8)->Vec<u32>{
        use crate::chat::{LOCAL_RADIUS as R,LOCAL_LIMIT,CANDIDATE_LIMIT};
        let phases=if self.survey.enabled(){1}else{PHASES};
        if self.rows.len()!=phases*SIDE+1{return Vec::new();}
        let mut found=Vec::new();let mut examined=0;
        'phases:for phase in 0..phases{
            for cy in cell(y-R)..=cell(y+R){
                let row=phase*SIDE+cy as usize;
                let (a,b)=self.range(row,cell(x-R) as usize,cell(x+R) as usize);
                for i in a..b {
                    if examined>=CANDIDATE_LIMIT{break 'phases;}
                    examined+=1;
                    let Some(p)=players.get(self.slots[i]).and_then(Option::as_ref)else{continue;};
                    if p.id!=self.ids[i]||p.id==sender||p.mode()!=layer{continue;}
                    let d=(p.x-x).powi(2)+(p.y-y).powi(2);
                    if d<=R*R{found.push((d,p.id));}
                }
            }
        }
        found.sort_unstable_by(|a,b|a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        found.into_iter().take(LOCAL_LIMIT).map(|(_,id)|id).collect()
    }
    #[inline]
    fn snapshot_record(&mut self,p:Record,cold:&[Option<PlayerCold>]) {
        self.keys.push(p.key);
        self.xs.push(p.x);self.ys.push(p.y);
        self.ids.push(p.id);self.slots.push(p.slot);
        self.wire.rows.push(encode_state_record(p));
        if self.info_cache.enabled() {
            let info=&mut self.info[p.slot];
            if info.id!=p.id || info.len==0 {
                info.refresh(p.id,&cold[p.slot].as_ref().unwrap().name);
            }
        }
    }
    // Separate monomorphizations keep both the original non-prefetch
    // gather and the packed-vs-compact dispatch out of the inner loop.
    #[inline]
    fn gather_sorted<const PACKED:bool,const PREFETCH:bool>(&mut self,
                          players:&[Option<Player>],cold:&[Option<PlayerCold>]) {
        let len=if PACKED{self.packed.len()}else{self.compact.len()};
        let distance=self.gather_prefetch.0;
        let info=self.info_cache.enabled();
        for i in 0..len {
            if PREFETCH && distance<len-i {
                let ahead=i+distance;
                let slot=if PACKED{unpack_record(self.packed[ahead]).slot}else{self.compact[ahead].slot};
                prefetch_row(players,slot);
                if info{prefetch_row(&self.info,slot);}
            }
            let r=if PACKED{unpack_record(self.packed[i])}else{self.compact[i]};
            let p=players[r.slot].as_ref().unwrap();
            debug_assert_eq!(r.id,p.id);
            self.snapshot_record(Record{key:r.key,slot:r.slot,id:r.id,x:p.x,y:p.y,flags:r.flags(p)},cold);
        }
    }
    fn publish_parallel(&mut self,players:&[Option<Player>],cold:&[Option<PlayerCold>],packed:bool) {
        let source=match self.record_mode {
            GridRecord::Full=>SnapshotSource::Full(&self.records),
            GridRecord::Packed if packed=>SnapshotSource::Packed(&self.packed),
            _=>SnapshotSource::Compact(&self.compact),
        };
        let n=source.len();
        // Reuse initialized storage across ticks. Only newly grown tails
        // need initialization; every element is then overwritten.
        self.keys.resize(n,0);self.xs.resize(n,0.);self.ys.resize(n,0.);
        self.ids.resize(n,0);self.slots.resize(n,0);self.wire.rows.resize(n,[0;13]);
        // Zip all six parallel slices. Each Rayon item owns its exact
        // output position, so completion order cannot change wire order.
        let (keys,xs,ys,ids,slots,wire)=(&mut self.keys,&mut self.xs,&mut self.ys,
                                       &mut self.ids,&mut self.slots,&mut self.wire.rows);
        (keys.as_mut_slice(),xs.as_mut_slice(),ys.as_mut_slice(),
         ids.as_mut_slice(),slots.as_mut_slice(),wire.as_mut_slice())
            .into_par_iter().with_min_len(512).enumerate()
            .for_each(|(i,(key,x,y,id,slot,bytes))|{
                let p=source.record(i,players);
                *key=p.key;*x=p.x;*y=p.y;*id=p.id;*slot=p.slot;*bytes=encode_state_record(p);
            });
        self.refresh_info_parallel(players,cold);
    }
    fn refresh_info_parallel(&mut self,players:&[Option<Player>],cold:&[Option<PlayerCold>]) {
        if self.info_cache.enabled() {
            // The INFO cache is indexed by original slot rather than by
            // sort index. Process it separately using disjoint slots.
            self.info.resize_with(players.len(),InfoFrame::default);
            self.info.par_iter_mut().zip(players.par_iter()).zip(cold.par_iter())
                .with_min_len(512).for_each(|((info,p),c)|{
                    if let Some(p)=p {
                        if info.id!=p.id||info.len==0 {
                            info.refresh(p.id,&c.as_ref().expect("live cold row").name);
                        }
                    }
                });
        }
    }
    // No separate per-player wire cache. The already published sorted
    // snapshot contains the last flags, and xs/ys hold the exact last
    // coordinate bits. Identity equality is certified by layout reuse.
    // Sequence, names and TICK_END are not fields of a STATE record.
    fn refresh_wire_delta(&mut self,players:&[Option<Player>],cold:&[Option<PlayerCold>])->bool{
        self.wire_changes.clear();
        // Limit temporary delta storage and work during dense movement.
        // The original encoder overwrites all coordinates/wire rows on
        // fallback, so a partially updated scratch coordinate is safe.
        let limit=(self.compact.len()/4).max(128);
        let info=self.info_cache.enabled();
        if info{self.info.resize_with(players.len(),InfoFrame::default);}
        let mut prefix=self.compact.len();
        for (i,&r) in self.compact.iter().enumerate(){
            let p=players[r.slot].as_ref().expect("unchanged live slot");
            debug_assert_eq!(p.id,r.id);
            let flags=r.flags(p);
            let position_changed=p.x.to_bits()!=self.xs[i].to_bits()||p.y.to_bits()!=self.ys[i].to_bits();
            if position_changed||flags!=self.wire[i][12]{
                self.xs[i]=p.x;self.ys[i]=p.y;
                self.wire_changes.push((i,encode_state_record(Record{
                    key:r.key,id:r.id,slot:r.slot,x:p.x,y:p.y,flags})));
                // Only changed rows can cross the bound. Stationary
                // rows need no extra density test in the common path.
                if self.wire_changes.len()>limit{
                    if !self.wire_dense_suffix.0{self.wire_changes.clear();return false;}
                    if info{
                        let frame=&mut self.info[r.slot];
                        if frame.id!=r.id||frame.len==0{
                            frame.refresh(r.id,&cold[r.slot].as_ref().expect("live cold row").name);
                        }
                    }
                    prefix=i+1;
                    break;
                }
            }
            if info{
                let frame=&mut self.info[r.slot];
                if frame.id!=r.id||frame.len==0{
                    frame.refresh(r.id,&cold[r.slot].as_ref().expect("live cold row").name);
                }
            }
        }
        if self.wire_changes.len()>limit{
            // Dense continuation: every prefix row (including its INFO)
            // is already current. Do not scan or encode that prefix again.
            // The journal is incomplete, so geometry still uses its full
            // comparison path. This return means wire refresh completed,
            // NOT that a complete sparse geometry delta was published.
            self.wire.begin_suffix_refresh(prefix,&self.wire_changes);
            self.wire_changes.clear();
            for (i,&r) in self.compact.iter().enumerate().skip(prefix){
                let p=players[r.slot].as_ref().expect("unchanged live slot");
                debug_assert_eq!(p.id,r.id);
                self.xs[i]=p.x;self.ys[i]=p.y;
                self.wire.rows[i]=encode_state_record(Record{
                    key:r.key,id:r.id,slot:r.slot,x:p.x,y:p.y,flags:r.flags(p)});
                if info{
                    let frame=&mut self.info[r.slot];
                    if frame.id!=r.id||frame.len==0{
                        frame.refresh(r.id,&cold[r.slot].as_ref().expect("live cold row").name);
                    }
                }
            }
            #[cfg(test)]
            {self.wire_dense_prefix_rows+=prefix;}
            return true;
        }
        #[cfg(test)]
        if self.wire_changes.is_empty(){self.wire_quiet_reuses+=1;}
        self.wire.patch_rows(&self.wire_changes);
        self.geometry_delta_valid=true;
        true
    }

    // Geometry membership is rebuilt every tick from the fresh
    // positions, but structural directories depend only on the sorted
    // (key,id,slot) sequence. The caller has proved that sequence is
    // identical and that the previous directory publication is valid.
    fn refresh_unchanged(&mut self,players:&[Option<Player>],cold:&[Option<PlayerCold>]){
        let n=self.compact.len();
        debug_assert_eq!(self.keys.len(),n);
        debug_assert_eq!(self.ids.len(),n);
        debug_assert_eq!(self.slots.len(),n);
        debug_assert_eq!(self.rows.last().copied(),Some(n));
        if self.wire_reuse.0&&(self.snapshot_parallel.0==0||n<self.snapshot_parallel.0)&&
            self.refresh_wire_delta(players,cold){return;}
        self.wire.begin_rebuild();
        self.wire.rows.resize(n,[0;13]);
        #[inline]
        fn refresh(r:CompactRecord,players:&[Option<Player>],x:&mut f32,y:&mut f32,wire:&mut[u8;13]){
            let p=players[r.slot].as_ref().expect("unchanged live slot");
            debug_assert_eq!(p.id,r.id);
            *x=p.x;*y=p.y;
            *wire=encode_state_record(Record{key:r.key,id:r.id,slot:r.slot,x:p.x,y:p.y,flags:r.flags(p)});
        }
        if self.snapshot_parallel.0!=0&&n>=self.snapshot_parallel.0{
            (self.compact.as_slice(),self.xs.as_mut_slice(),self.ys.as_mut_slice(),self.wire.rows.as_mut_slice())
                .into_par_iter().with_min_len(512).for_each(|(&r,x,y,wire)|refresh(r,players,x,y,wire));
            self.refresh_info_parallel(players,cold);
        }else{
            let info=self.info_cache.enabled();
            if info{self.info.resize_with(players.len(),InfoFrame::default);}
            for (i,&r) in self.compact.iter().enumerate(){
                refresh(r,players,&mut self.xs[i],&mut self.ys[i],&mut self.wire.rows[i]);
                if info {
                    let frame=&mut self.info[r.slot];
                    if frame.id!=r.id||frame.len==0{
                        frame.refresh(r.id,&cold[r.slot].as_ref().expect("live cold row").name);
                    }
                }
            }
        }
    }
    pub(crate) fn rebuild(&mut self,players:&[Option<Player>],cold:&[Option<PlayerCold>]) {
        self.rebuild_rows(players,cold,players.iter().enumerate().filter_map(|(i,p)|Some((i,p.as_ref()?))),None,None);
    }
    pub(crate) fn rebuild_live(&mut self,players:&[Option<Player>],cold:&[Option<PlayerCold>],slots:&[usize]) {
        debug_assert!(slots.windows(2).all(|w|w[0]<w[1]));
        debug_assert_eq!(slots.len(),players.iter().flatten().count());
        self.rebuild_rows(players,cold,slots.iter().map(|&i|(i,players[i].as_ref().expect("live grid slot"))),Some(slots.len()),None);
    }
    pub(crate) fn rebuild_indexed(&mut self,players:&[Option<Player>],cold:&[Option<PlayerCold>],
                                 slots:Option<&[usize]>,spatial:&SpatialIndex){
        if let Some(slots)=slots{
            self.rebuild_rows(players,cold,slots.iter().map(|&i|(i,players[i].as_ref().expect("live grid slot"))),
                Some(slots.len()),Some(spatial));
        }else{
            self.rebuild_rows(players,cold,players.iter().enumerate().filter_map(|(i,p)|Some((i,p.as_ref()?))),
                None,Some(spatial));
        }
    }
    #[cfg(test)]
    pub(crate) fn event_reuses(&self)->usize{self.event_reuses}
    // Monomorphize the normal scan and live-slot iteration independently.
    // Both enumerate in ascending slot order, preserving stable tie order.
    fn rebuild_rows<'a>(&mut self,players:&'a[Option<Player>],cold:&[Option<PlayerCold>],
                       live:impl Iterator<Item=(usize,&'a Player)>+Clone,live_count:Option<usize>,spatial:Option<&SpatialIndex>) {
        debug_assert_eq!(players.len(),cold.len());
        self.geometry_publication=self.geometry_publication.checked_add(1).expect("geometry publication exhausted");
        self.geometry_delta_valid=false;
        let event_source=if self.incremental_mode==IncrementalMode::Reuse&&matches!(self.record_mode,GridRecord::Incremental){spatial}else{None};
        let event_delta=event_source.filter(|s|self.structural_ready&&
            self.spatial_epoch==Some(s.previous_epoch())&&
            (s.changed().is_empty()||s.changed().len().saturating_mul(4)<self.compact.len()));
        let prior_wire=if event_delta.is_some_and(|spatial|!spatial.changed().is_empty())
            &&self.survey.prior_slot_rows().is_some(){
            Some(self.wire.publish())
        }else{None};
        self.spatial_epoch=event_source.map(SpatialIndex::epoch);
        self.shared.tick=None;self.grouped.tick=None;self.tiles.invalidate();self.reuse_geometry.invalidate();
        let mut unchanged=false;
        // Only a valid, already published incremental/persistent grid
        // has the exact old prefixes required by the delta journal.
        let dirty_update=self.dirty_rows.0.is_some()&&self.structural_ready
            &&self.incremental_mode==IncrementalMode::Reuse
            &&matches!(self.record_mode,GridRecord::Incremental)
            &&matches!(self.lookup,GridLookup::Persistent)&&self.persistent.initialized
            &&!self.survey.enabled();
        let mut packed_active=false;
        if matches!(self.record_mode,GridRecord::Packed) {
            self.packed.clear();
            packed_active=true;
            for (slot,p) in live.clone() {
                if let Some(word)=pack_record(CompactRecord::new(slot,p,!self.survey.enabled())) {
                    self.packed.push(word);
                } else {
                    // Whole-snapshot fallback avoids merging incompatible
                    // orders and never truncates an ID or slot.
                    self.packed.clear();packed_active=false;break;
                }
            }
            if packed_active {
                match self.sort {
                    _ if self.survey.enabled()=>self.packed.par_sort_unstable_by_key(|&word|{
                        let r=unpack_record(word);
                        survey::sort_key(r,players,self.survey.split)
                    }),
                    // Key-only stable radix is sufficient for ordinary
                    // masks. BMI2 needs ascending identity in each cell.
                    GridSort::Radix if !self.membership.ordered()=>
                        radix_sort_by_key(&mut self.packed,&mut self.packed_scratch,|w|(w>>PACK_KEY_SHIFT) as u32),
                    GridSort::RadixFused if !self.membership.ordered()=>
                        radix_sort_fused(&mut self.packed,&mut self.packed_scratch,|w|(w>>PACK_KEY_SHIFT) as u32),
                    GridSort::Hierarchical if !self.membership.ordered()=>
                        hierarchical_sort(&mut self.packed,&mut self.packed_scratch,|w|(w>>PACK_KEY_SHIFT) as u32),
                    GridSort::RadixParallel if !self.membership.ordered()=>
                        self.parallel_sort.radix(&mut self.packed,&mut self.packed_scratch,|w|(w>>PACK_KEY_SHIFT) as u32),
                    GridSort::HierarchicalParallel if !self.membership.ordered()=>
                        self.parallel_sort.hierarchical(&mut self.packed,&mut self.packed_scratch,|w|(w>>PACK_KEY_SHIFT) as u32),
                    _=>self.packed.par_sort_unstable(),
                }
            }
        }
        match self.record_mode {
            GridRecord::Full=>{
                self.records.clear();
                for (slot,p) in live.clone() {
                    let r=CompactRecord::new(slot,p,!self.survey.enabled());
                    self.records.push(Record{key:r.key,slot,id:r.id,x:p.x,y:p.y,flags:r.flags(p)});
                }
                if self.survey.enabled(){
                    self.records.par_sort_unstable_by_key(|p|(p.key,survey::order_code(p.id,p.x,p.y,self.survey.split),p.id));
                }else{match self.sort {
                    GridSort::Comparison if self.membership.ordered()=>
                        self.records.par_sort_unstable_by_key(|p|(p.key,p.id)),
                    GridSort::Comparison=>self.records.par_sort_unstable_by_key(|p|p.key),
                    GridSort::Radix=>radix_sort(&mut self.records,&mut self.radix_scratch),
                    GridSort::RadixFused=>radix_sort_fused(&mut self.records,&mut self.radix_scratch,|p|p.key),
                    GridSort::Hierarchical=>hierarchical_sort(&mut self.records,&mut self.radix_scratch,|p|p.key),
                    GridSort::RadixParallel=>self.parallel_sort.radix(&mut self.records,&mut self.radix_scratch,|p|p.key),
                    GridSort::HierarchicalParallel=>self.parallel_sort.hierarchical(&mut self.records,&mut self.radix_scratch,|p|p.key),
                }}
            }
            GridRecord::Packed if packed_active=>{},
            GridRecord::Compact|GridRecord::Packed=>{
                self.compact.clear();
                for (slot,p) in live.clone() {
                    self.compact.push(CompactRecord::new(slot,p,!self.survey.enabled()));
                }
                if self.survey.enabled(){
                    self.compact.par_sort_unstable_by_key(|&r|survey::sort_key(r,players,self.survey.split));
                }else{match self.sort {
                    GridSort::Comparison if self.membership.ordered()=>
                        self.compact.par_sort_unstable_by_key(|p|p.order()),
                    GridSort::Comparison=>self.compact.par_sort_unstable_by_key(|p|p.key),
                    GridSort::Radix=>radix_sort_by_key(&mut self.compact,&mut self.compact_scratch,|p|p.key),
                    GridSort::RadixFused=>radix_sort_fused(&mut self.compact,&mut self.compact_scratch,|p|p.key),
                    GridSort::Hierarchical=>hierarchical_sort(&mut self.compact,&mut self.compact_scratch,|p|p.key),
                    GridSort::RadixParallel=>self.parallel_sort.radix(&mut self.compact,&mut self.compact_scratch,|p|p.key),
                    GridSort::HierarchicalParallel=>self.parallel_sort.hierarchical(&mut self.compact,&mut self.compact_scratch,|p|p.key),
                }}
            }
            GridRecord::Incremental=>{
                let phased=!self.survey.enabled();
                // Journal removals always address the (cell,id) array.
                // Wire reuse below always addresses the last published array.
                let records=if phased{&mut self.compact}else{&mut self.survey_order.canonical};
                if self.incremental_mode==IncrementalMode::Reference {
                    self.incremental.rebuild(records,players,live,phased);
                }else{
                    let changes=if dirty_update{self.dirty_rows.0.as_deref_mut()}else{None};
                    if let Some(spatial)=event_delta{
                        unchanged=self.incremental.rebuild_events(records,players,spatial,changes,phased,
                            (!phased).then_some(self.survey_order.slot_rows.as_slice()));
                        #[cfg(test)]
                        if unchanged{self.event_reuses+=1;}
                    }else{
                        // First publication or missed journal: the existing
                        // exact scan establishes a fresh structural baseline.
                        unchanged=self.incremental.rebuild_lazy(records,players,live,live_count,changes,phased);
                    }
                }
                if !phased{
                    unchanged=self.survey_order.publish(&mut self.compact,players,unchanged,self.survey.split);
                }
            }
        }
        if unchanged&&self.structural_ready&&self.incremental_mode==IncrementalMode::Reuse{
            self.refresh_unchanged(players,cold);
            #[cfg(test)]
            {self.structural_reuses+=1;}
            return;
        }
        self.layout_epoch=self.layout_epoch.checked_add(1).expect("layout epoch exhausted");
        // Capture only if a full structural publication will follow.
        // The previous rows remain valid across every reused tick.
        if !dirty_update&&matches!(self.lookup,GridLookup::Persistent){self.persistent.capture(&mut self.keys,&mut self.rows);}
        let n=match self.record_mode {
            GridRecord::Full=>self.records.len(),
            GridRecord::Packed if packed_active=>self.packed.len(),
            _=>self.compact.len(),
        };
        let prior_slots=prior_wire.as_ref().and_then(|_|self.survey.prior_slot_rows());
        self.wire.begin_rebuild();
        if self.snapshot_parallel.0!=0&&n>=self.snapshot_parallel.0 {
            if let (Some(old_wire),Some(prior_slots))=(prior_wire.as_ref(),prior_slots){
                publish_incremental_delta(&self.compact,players,cold,prior_slots,old_wire,
                    self.info_cache.enabled(),&mut self.info,&mut self.keys,&mut self.xs,&mut self.ys,
                    &mut self.ids,&mut self.slots,&mut self.wire.rows,true);
            }else{self.publish_parallel(players,cold,packed_active);}
        }else{
        self.keys.clear();self.xs.clear();self.ys.clear();
        self.ids.clear();self.slots.clear();self.wire.rows.clear();
        if self.info_cache.enabled() {
            self.info.resize_with(players.len(),InfoFrame::default);
        }
        let incremental_delta=matches!(self.record_mode,GridRecord::Incremental)&&
            prior_wire.as_ref().is_some()&&prior_slots.is_some();
        if incremental_delta{
            publish_incremental_delta(&self.compact,players,cold,prior_slots.unwrap(),
                prior_wire.as_ref().unwrap(),self.info_cache.enabled(),&mut self.info,
                &mut self.keys,&mut self.xs,&mut self.ys,&mut self.ids,&mut self.slots,
                &mut self.wire.rows,false);
        }else{match self.record_mode {
            GridRecord::Full=>{
                for i in 0..self.records.len() {
                    let p=self.records[i];
                    self.snapshot_record(p,cold);
                }
            }
            GridRecord::Packed if packed_active=>{
                if self.gather_prefetch.0==0 {self.gather_sorted::<true,false>(players,cold);}
                else{self.gather_sorted::<true,true>(players,cold);}
            }
            _=>{
                if self.gather_prefetch.0==0 {self.gather_sorted::<false,false>(players,cold);}
                else{self.gather_sorted::<false,true>(players,cold);}
            }
        }}
        } // sequential publication
        if dirty_update{
            let changes=self.dirty_rows.0.as_deref().expect("dirty row journal");
            changes.apply(&mut self.rows,self.keys.len());
            self.persistent.rebuild_changed(&self.keys,&self.rows,changes);
            #[cfg(test)]
            {self.dirty_publications+=1;}
        }else{
            self.rows.clear();
            let mut at = 0;
            let row_count=if self.survey.enabled(){SIDE}else{PHASES*SIDE};
            for row in 0..=row_count {
                while at < self.keys.len() && self.keys[at] < (row * SIDE) as u32 {
                    at += 1;
                }
                self.rows.push(at);
            }
            match self.lookup {
                GridLookup::Direct=>self.cells.rebuild(&self.keys,&self.rows),
                GridLookup::Bitmap=>self.bitmap.rebuild(&self.keys,&self.rows),
                GridLookup::Persistent=>{self.persistent.rebuild(&self.keys,&self.rows);}
                GridLookup::Binary=>{},
            }
        }
        self.word_blocks.clear();
        self.word_runs.clear();
        if self.survey.enabled(){
            // Temporal surveys consume aligned history, not dense-word
            // membership plans. Do not rebuild the unused metadata.
        }else if self.membership==MembershipMode::Word {
            self.word_blocks.extend(self.ids.chunks(LANES).map(WordBlock::from_ids));
        }else if self.membership==MembershipMode::WordRuns{
            if self.word_run_layout==WordRunLayout::Rows{
                let changes=if dirty_update{self.dirty_rows.0.as_deref()}else{None};
                let rebuilt=self.row_word_runs.rebuild(&self.ids,&self.keys,&self.rows,changes);
                #[cfg(test)]
                {self.word_rows_rebuilt+=rebuilt;}
                #[cfg(not(test))]
                let _=rebuilt;
            }else{
                WordRun::rebuild(&mut self.word_runs,&self.ids,&self.keys);
            }
        }
        self.structural_ready=matches!(self.record_mode,GridRecord::Incremental);
    }
}

fn cell(v: f32) -> u32 {
    ((v / 25.) as u32).min(SIDE as u32 - 1)
}

// Interleave the two nine-bit cell coordinates. No loss of precision in
// the ordering key, and no effect on authoritative positions or visibility.
#[inline]
pub(crate) fn base_cell(x:f32,y:f32)->u32{
    cell(y)*SIDE as u32+cell(x)
}
#[inline]
pub(crate) fn spatial_order(x:f32,y:f32)->u32{
    morton_axes(cell(x),cell(y))
}
#[inline]
pub(crate) fn spatial_order_cell(key:u32)->u32{
    morton_axes(key%SIDE as u32,key/SIDE as u32)
}
#[inline]
fn morton_axes(col:u32,row:u32)->u32{
    fn spread(mut n:u32)->u32 {
        n=(n|(n<<8))&0x00ff00ff;
        n=(n|(n<<4))&0x0f0f0f0f;
        n=(n|(n<<2))&0x33333333;
        (n|(n<<1))&0x55555555
    }
    spread(col)|(spread(row)<<1)
}

// One set is owned by exactly one stable subject phase. Dividing an ID by
// four is injective *within that phase*. High IDs use the exact original ID
// in the sparse set; no wrapping or slot reuse aliases a player.
// A viewer that knows one high-ID subject should not allocate every
// preceding word. Indexed storage keeps only occupied words, with a
// lazily allocated byte directory for direct lookup. The dense path
// remains the control and is preferable for sufficiently occupied sets.
const DENSE_WORDS:usize=DENSE_IDS as usize/PHASES/64;
const SMALL_WORDS:usize=8;
const ADAPTIVE_WORDS:usize=96;
const RANK_WORDS:usize=DENSE_WORDS.div_ceil(64);
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum WordLayout { Dense, Indexed, Adaptive, Window, Tagged, Ranked, RankedAdaptive }
impl WordLayout {
    fn configured()->Self {
        static MODE:std::sync::OnceLock<WordLayout>=std::sync::OnceLock::new();
        *MODE.get_or_init(||match std::env::var("TIDE_MEM_STORAGE").as_deref().unwrap_or("dense") {
            "dense"=>Self::Dense,"indexed"=>Self::Indexed,"adaptive"=>Self::Adaptive,"window"=>Self::Window,"tagged"=>Self::Tagged,
            "ranked"=>Self::Ranked,"ranked-adaptive"=>Self::RankedAdaptive,
            value=>panic!("unknown TIDE_MEM_STORAGE={value}; use dense, indexed, adaptive, window, tagged, ranked or ranked-adaptive"),
        })
    }
    fn name(self)->&'static str {
        match self {Self::Dense=>"dense",Self::Indexed=>"indexed",Self::Adaptive=>"adaptive",Self::Window=>"window",Self::Tagged=>"tagged",Self::Ranked=>"ranked",Self::RankedAdaptive=>"ranked-adaptive"}
    }
}

struct Membership {
    // Dense: indexed by word number. Indexed: packed in the same
    // insertion order as active_words, with a one-based directory.
    // Tagged: absolute word storage, directory bytes are generation
    // tags, first_word holds the nonzero current generation (1..255).
    // Inactive words may retain stale bits but are never observable.
    // Ranked: a lazy four-u64 occupancy prefix followed by nonzero
    // words in ascending absolute-word order. active_words still
    // stores first-insertion order for exact departures.
    bits:Vec<u64>,
    active_words:Vec<u16>,
    sparse:HashSet<u32>,
    directory:Option<Box<[u8;DENSE_WORDS]>>,
    layout:WordLayout,
    first_word:u16,
}
impl Default for Membership {
    fn default()->Self {Self::new(WordLayout::configured())}
}
impl Membership {
    fn new(layout:WordLayout)->Self {
        Self{bits:Vec::new(),active_words:Vec::new(),sparse:HashSet::new(),directory:None,layout,first_word:u16::from(layout==WordLayout::Tagged)}
    }
    #[inline]
    fn dense_location(id:u32)->(usize,u64) {
        let local=id as usize/PHASES;
        (local/64,1u64<<(local%64))
    }
    #[inline]
    fn packed_slot(&self,word:usize)->Option<usize> {
        if let Some(directory)=&self.directory {
            let slot=directory[word];
            if slot==0 {None}else{Some((slot-1) as usize)}
        }else{
            // At most eight occupied words before a directory is built.
            self.active_words.iter().position(|&w|w as usize==word)
        }
    }
    // The first RANK_WORDS u64s represent occupancy, not payload.
    // The rank of a word is the number of occupied words below it.
    // No directory allocation or per-entry key is required.
    #[inline]
    fn ranked_index(bits:&[u64],word:usize)->(usize,bool){
        debug_assert!(bits.len()>=RANK_WORDS&&word<DENSE_WORDS);
        let block=word/64;
        let bit=1u64<<(word%64);
        let mask=bits[block];
        let mut rank=(mask&(bit-1)).count_ones() as usize;
        for &previous in &bits[..block]{rank+=previous.count_ones() as usize;}
        (RANK_WORDS+rank,mask&bit!=0)
    }
    #[inline]
    fn ranked_word(bits:&[u64],word:usize)->u64{
        if bits.is_empty(){return 0;}
        let (index,present)=Self::ranked_index(bits,word);
        if present{bits[index]}else{0}
    }
    #[cold]
    fn promote_ranked(&mut self){
        let mut dense=vec![0;DENSE_WORDS];
        let mut index=RANK_WORDS;
        // Ascending occupancy iteration consumes each packed word
        // once. Do not reorder the separate active-word list.
        for block in 0..RANK_WORDS{
            let mut mask=self.bits[block];
            while mask!=0{
                let w=block*64+mask.trailing_zeros() as usize;
                mask&=mask-1;
                dense[w]=self.bits[index];index+=1;
            }
        }
        debug_assert_eq!(index,self.bits.len());
        self.bits=dense;
        self.layout=WordLayout::Dense;
    }
    #[inline]
    fn insert_ranked(&mut self,word:usize,bits:u64)->u64{
        debug_assert!(word<DENSE_WORDS&&bits!=0);
        if self.bits.is_empty(){self.bits.resize(RANK_WORDS,0);}
        let (index,present)=Self::ranked_index(&self.bits,word);
        if present{
            let old=self.bits[index];self.bits[index]=old|bits;return bits&!old;
        }
        if self.layout==WordLayout::RankedAdaptive&&self.active_words.len()>=ADAPTIVE_WORDS{
            self.promote_ranked();
            self.bits[word]=bits;self.active_words.push(word as u16);
            return bits;
        }
        // Inserting an absent word preserves sorted payload rank and
        // records its original first-insertion order independently.
        // Reserve before publishing the occupancy bit.
        self.bits.insert(index,bits);
        self.bits[word/64]|=1u64<<(word%64);
        self.active_words.push(word as u16);
        bits
    }
    #[inline]
    fn word(&self,word:usize)->u64 {
        if self.layout==WordLayout::Dense {
            self.bits.get(word).copied().unwrap_or(0)
        }else if matches!(self.layout,WordLayout::Ranked|WordLayout::RankedAdaptive){
            Self::ranked_word(&self.bits,word)
        }else if self.layout==WordLayout::Tagged {
            if self.directory.as_ref().is_some_and(|tags|tags[word]==self.first_word as u8){self.bits[word]}else{0}
        }else if self.layout==WordLayout::Window {
            word.checked_sub(self.first_word as usize).and_then(|i|self.bits.get(i)).copied().unwrap_or(0)
        }else{
            self.packed_slot(word).map_or(0,|i|self.bits[i])
        }
    }
    #[inline]
    fn contains(&self,id:u32)->bool {
        if id>=DENSE_IDS {return self.sparse.contains(&id);}
        let (word,bit)=Self::dense_location(id);
        self.word(word)&bit!=0
    }
    #[inline]
    fn insert(&mut self,id:u32)->bool {
        if id>=DENSE_IDS {return self.sparse.insert(id);}
        let (word,bit)=Self::dense_location(id);
        self.insert_word(word,bit)!=0
    }
    // Hot path for mask membership when both sets use the default dense
    // layout. Keep the same first-touch order as insert_word so departure
    // ordering and active_words clearing remain unchanged.
    #[inline]
    fn insert_dense(&mut self,id:u32)->bool {
        debug_assert_eq!(self.layout,WordLayout::Dense);
        debug_assert!(id<DENSE_IDS);
        let (word,bit)=Self::dense_location(id);
        self.insert_dense_word(word,bit)!=0
    }
    #[inline]
    fn insert_dense_word(&mut self,word:usize,bits:u64)->u64 {
        debug_assert_eq!(self.layout,WordLayout::Dense);
        debug_assert!(word<DENSE_WORDS);
        if bits==0{return 0;}
        if word>=self.bits.len(){self.bits.resize(word+1,0);}
        let old=self.bits[word];
        if old==0{self.active_words.push(word as u16);}
        self.bits[word]=old|bits;
        bits&!old
    }
    // Preserve active-word insertion order, including across promotion.
    // This maintains the order of emitted dense S_LEAVE identities.
    #[cold]
    fn promote(&mut self) {
        let mut dense=vec![0;DENSE_WORDS];
        for (&word,&bits) in self.active_words.iter().zip(&self.bits) {
            dense[word as usize]=bits;
        }
        self.bits=dense;
        self.directory=None;
        self.layout=WordLayout::Dense;
    }
    // Rebased dense storage: contiguous between minimum and maximum
    // touched word, rather than zero and maximum. Keep absolute active
    // word numbers and preserve their original insertion order.
    #[inline]
    fn insert_window(&mut self,word:usize,bits:u64)->u64 {
        debug_assert!(word<DENSE_WORDS&&bits!=0);
        if self.bits.is_empty(){self.first_word=word as u16;}
        let first=self.first_word as usize;
        if word<first {
            let shift=first-word;
            let len=self.bits.len();
            self.bits.resize(len+shift,0);
            self.bits.copy_within(..len,shift);
            self.bits[..shift].fill(0);
            self.first_word=word as u16;
        }
        let i=word-self.first_word as usize;
        if i>=self.bits.len(){self.bits.resize(i+1,0);}
        let old=self.bits[i];
        if old==0{self.active_words.push(word as u16);}
        self.bits[i]=old|bits;
        bits&!old
    }
    #[inline]
    fn insert_tagged(&mut self,word:usize,bits:u64)->u64{
        debug_assert!(word<DENSE_WORDS&&bits!=0);
        let tags=self.directory.get_or_insert_with(||Box::new([0;DENSE_WORDS]));
        let generation=self.first_word as u8;
        debug_assert_ne!(generation,0);
        if tags[word]==generation{
            let old=self.bits[word];
            self.bits[word]=old|bits;
            bits&!old
        }else{
            if word>=self.bits.len(){self.bits.resize(word+1,0);}
            self.active_words.push(word as u16);
            self.bits[word]=bits;tags[word]=generation;
            bits
        }
    }
    #[inline]
    fn insert_word(&mut self,word:usize,bits:u64)->u64 {
        if bits==0{return 0;}
        if matches!(self.layout,WordLayout::Ranked|WordLayout::RankedAdaptive){return self.insert_ranked(word,bits);}
        if self.layout==WordLayout::Tagged{return self.insert_tagged(word,bits);}
        if self.layout==WordLayout::Window{return self.insert_window(word,bits);}
        if self.layout!=WordLayout::Dense {
            if let Some(i)=self.packed_slot(word) {
                let old=self.bits[i];self.bits[i]=old|bits;return bits&!old;
            }
            let n=self.active_words.len();
            let limit=if self.layout==WordLayout::Adaptive {ADAPTIVE_WORDS}else{u8::MAX as usize};
            if n>=limit {
                // A byte directory can encode 255 nonzero slots. The
                // 256th word promotes losslessly, never truncating.
                self.promote();
            }else{
                if n>=SMALL_WORDS&&self.directory.is_none() {
                    let mut directory=Box::new([0;DENSE_WORDS]);
                    for (i,&w) in self.active_words.iter().enumerate() {
                        directory[w as usize]=(i+1) as u8;
                    }
                    self.directory=Some(directory);
                }
                if let Some(directory)=self.directory.as_mut(){directory[word]=(n+1) as u8;}
                self.active_words.push(word as u16);
                self.bits.push(bits);
                return bits;
            }
        }
        self.insert_dense_word(word,bits)
    }
    fn clear(&mut self) {
        static ADAPTIVE:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
        let adaptive=*ADAPTIVE.get_or_init(||match std::env::var("TIDE_MEM_CLEAR").as_deref().unwrap_or("reference"){
            "reference"=>false,"adaptive"=>true,
            v=>panic!("unknown TIDE_MEM_CLEAR={v}; use reference or adaptive"),
        });
        self.clear_with(adaptive);
    }
    fn clear_with(&mut self,adaptive:bool) {
        if self.layout==WordLayout::Dense {
            // Dense words not listed in active_words are already zero.
            // When enough words are live, prefer a contiguous zero-fill
            // instead of scattered stores plus active-word index loads.
            if adaptive&&!self.bits.is_empty()&&self.active_words.len()>=self.bits.len().div_ceil(2){
                self.bits.fill(0);
            }else{
                for &word in &self.active_words{self.bits[word as usize]=0;}
            }
        }else if self.layout==WordLayout::Tagged {
            // A generation is advanced only after nonempty dense use.
            // Before reusing a tag value, invalidate every old tag.
            // Keep the allocation and its old payload bytes untouched.
            if !self.active_words.is_empty(){
                if self.first_word==u8::MAX as u16{
                    self.directory.as_mut().expect("tagged membership").fill(0);
                    self.first_word=1;
                }else{self.first_word+=1;}
            }
        }else if matches!(self.layout,WordLayout::Ranked|WordLayout::RankedAdaptive){
            self.bits.clear();
        }else if self.layout==WordLayout::Window {
            self.bits.clear();self.first_word=0;
        }else{
            if let Some(directory)=self.directory.as_mut() {
                for &word in &self.active_words {directory[word as usize]=0;}
            }
            self.bits.clear();
        }
        self.active_words.clear();self.sparse.clear();
    }
    fn departures(&self,next:&Self,phase:usize,out:&mut Vec<u32>) {
        static MODE:std::sync::OnceLock<u8>=std::sync::OnceLock::new();
        let mode=*MODE.get_or_init(||match std::env::var("TIDE_MEM_DEPARTURES").as_deref().unwrap_or("reference"){
            "reference"=>0,"direct"=>1,"equal"=>2,
            v=>panic!("unknown TIDE_MEM_DEPARTURES={v}; use reference, direct or equal"),
        });
        if mode==2{self.departures_equal(next,phase,out);}
        else{self.departures_with(next,phase,out,mode==1);}
    }
    fn departures_equal(&self,next:&Self,phase:usize,out:&mut Vec<u32>){
        // Equality of all dense words proves there are no dense
        // departures, independently of their first-insertion order.
        // Only try a contiguous comparison for a sufficiently dense
        // set; sparse sets keep the active-word walk.
        if self.layout==WordLayout::Dense&&next.layout==WordLayout::Dense&&
            self.bits.len()>=16&&self.active_words.len()>=self.bits.len().div_ceil(2)&&
            self.active_words.len()==next.active_words.len()&&self.bits==next.bits{
            out.extend(self.sparse.difference(&next.sparse).copied());
            return;
        }
        self.departures_with(next,phase,out,true);
    }
    #[inline]
    fn emit_left(word:usize,mut left:u64,phase:usize,out:&mut Vec<u32>){
        while left!=0{
            let bit=left.trailing_zeros() as usize;left&=left-1;
            out.push(((word*64+bit)*PHASES+phase) as u32);
        }
    }
    fn departures_with(&self,next:&Self,phase:usize,out:&mut Vec<u32>,direct:bool){
        if direct{
            // Hoist the next set's storage selection out of the
            // active-word walk. The tagged directory is read only when
            // allocated, and an inactive tag never reveals stale bits.
            match next.layout{
                WordLayout::Dense=>self.departures_words(phase,out,|w|next.bits.get(w).copied().unwrap_or(0)),
                WordLayout::Ranked|WordLayout::RankedAdaptive=>{
                    if next.bits.is_empty(){self.departures_words(phase,out,|_|0);}
                    else{self.departures_words(phase,out,|w|Self::ranked_word(&next.bits,w));}
                }
                WordLayout::Tagged=>{
                    if let Some(tags)=next.directory.as_deref(){
                        let generation=next.first_word as u8;
                        self.departures_words(phase,out,|w|if tags[w]==generation{next.bits[w]}else{0});
                    }else{self.departures_words(phase,out,|_|0);}
                }
                WordLayout::Window=>{
                    let first=next.first_word as usize;
                    self.departures_words(phase,out,|w|w.checked_sub(first).and_then(|i|next.bits.get(i)).copied().unwrap_or(0));
                }
                WordLayout::Indexed|WordLayout::Adaptive=>{
                    if let Some(dir)=next.directory.as_deref(){
                        self.departures_words(phase,out,|w|{
                            let slot=dir[w] as usize;
                            if slot==0{0}else{next.bits[slot-1]}
                        });
                    }else if next.active_words.is_empty(){
                        self.departures_words(phase,out,|_|0);
                    }else{
                        self.departures_words(phase,out,|w|next.packed_slot(w).map_or(0,|i|next.bits[i]));
                    }
                }
            }
        }else{
            for &word in &self.active_words{
                let word=word as usize;
                Self::emit_left(word,self.word(word)&!next.word(word),phase,out);
            }
        }
        // Preserve the original sparse set traversal and exact order.
        out.extend(self.sparse.difference(&next.sparse).copied());
    }
    #[inline]
    fn departures_words(&self,phase:usize,out:&mut Vec<u32>,next_word:impl Fn(usize)->u64){
        // Old active_words lists only live, nonzero words. Dense and
        // tagged old words can be read directly, without rechecking
        // their validity. Packed old words are already in this order.
        match self.layout{
            WordLayout::Dense|WordLayout::Tagged=>{
                for &word in &self.active_words{
                    let w=word as usize;
                    Self::emit_left(w,self.bits[w]&!next_word(w),phase,out);
                }
            }
            WordLayout::Window=>{
                let first=self.first_word as usize;
                for &word in &self.active_words{
                    let w=word as usize;
                    Self::emit_left(w,self.bits[w-first]&!next_word(w),phase,out);
                }
            }
            WordLayout::Ranked|WordLayout::RankedAdaptive=>{
                for &word in &self.active_words{
                    let w=word as usize;
                    let (index,present)=Self::ranked_index(&self.bits,w);
                    debug_assert!(present);
                    Self::emit_left(w,self.bits[index]&!next_word(w),phase,out);
                }
            }
            WordLayout::Indexed|WordLayout::Adaptive=>{
                debug_assert_eq!(self.active_words.len(),self.bits.len());
                for (&word,&bits) in self.active_words.iter().zip(&self.bits){
                    let w=word as usize;
                    Self::emit_left(w,bits&!next_word(w),phase,out);
                }
            }
        }
    }
}

// Runs can cross adjacent SIMD blocks/rows. Build them from contiguous
// one-bit spans, not one append/check per accepted identity.
#[inline]
fn append_run(runs: &mut Vec<std::ops::Range<usize>>, start: usize, end: usize) {
    if let Some(last) = runs.last_mut() {
        if last.end == start { last.end = end; return; }
    }
    runs.push(start..end);
}
#[inline]
fn append_mask(runs: &mut Vec<std::ops::Range<usize>>, base: usize, mask: u16) {
    let mut bits = mask as u32;
    while bits != 0 {
        let first = bits.trailing_zeros();
        let len = (bits >> first).trailing_ones();
        append_run(runs,base + first as usize,base + (first + len) as usize);
        // Use u32 so a full 16-lane run never shifts by the type width.
        bits &= !(((1u32 << len) - 1) << first);
    }
}

#[inline]
fn lane_membership(
    ids: &[u32], self_id: u32, outer: u16, entry: u16,
    due: bool, known: &mut Membership, next: &mut Membership,
) -> (u16,u16) {
    lane_membership_inner::<false>(ids,self_id,outer,entry,due,known,next)
}

#[inline]
fn dense_mask_membership(
    ids:&[u32],self_id:u32,outer:u16,entry:u16,due:bool,
    known:&mut Membership,next:&mut Membership,
)->(u16,u16) {
    lane_membership_inner::<true>(ids,self_id,outer,entry,due,known,next)
}

#[inline]
fn lane_membership_inner<const DENSE:bool>(
    ids:&[u32],self_id:u32,mut outer:u16,entry:u16,due:bool,
    known:&mut Membership,next:&mut Membership,
)->(u16,u16) {
    let (mut visible,mut fresh) = (0,0);
    while outer != 0 {
        let lane = outer.trailing_zeros() as usize;
        let bit = 1u16 << lane;
        outer &= outer - 1;
        let id = ids[lane];
        if id == self_id { continue; }
        let new=if id>=DENSE_IDS {
            if due {
                let new=!known.sparse.contains(&id);
                if new&&entry&bit==0{continue;}
                next.sparse.insert(id);
                new
            }else{known.sparse.insert(id)}
        }else if DENSE {
            let(word,dense_bit)=Membership::dense_location(id);
            if due {
                let new=known.bits.get(word).copied().unwrap_or(0)&dense_bit==0;
                if new&&entry&bit==0{continue;}
                next.insert_dense(id);
                new
            }else{known.insert_dense(id)}
        }else if due {
            let new=!known.contains(id);
            if new&&entry&bit==0{continue;}
            next.insert(id);
            new
        }else{known.insert(id)};
        visible |= bit;
        if new { fresh |= bit; }
    }
    (visible,fresh)
}

// Portable grouped lane membership. A maximal consecutive run of accepted
// dense identities in one membership word needs one old-word read and one
// OR update, regardless of its lane order. Unlike PDEP/PEXT, this does not
// need ascending IDs or BMI2. Preserve first-visit order of active words.
// Sparse identities retain the exact original hash-set path.
#[inline]
fn grouped_membership<const DUE:bool>(
    ids:&[u32],self_id:u32,mut outer:u16,entry:u16,
    known:&mut Membership,next:&mut Membership,
)->(u16,u16) {
    let mut visible=0u16;
    let mut fresh=0u16;
    let mut word=usize::MAX;
    let mut old=0u64;
    let mut pending=0u64;
    while outer!=0 {
        let lane=outer.trailing_zeros() as usize;
        let lane_bit=1u16<<lane;
        outer&=outer-1;
        let id=ids[lane];
        if id==self_id{continue;}
        if id>=DENSE_IDS {
            // Sparse insertion cannot alias a dense word; retain the
            // normal sparse operation and its original event ordering.
            let new=if DUE {
                let new=!known.contains(id);
                if new&&entry&lane_bit==0{continue;}
                next.insert(id);new
            }else{known.insert(id)};
            visible|=lane_bit;
            if new{fresh|=lane_bit;}
            continue;
        }
        let (w,bit)=Membership::dense_location(id);
        if w!=word {
            if pending!=0 {
                if DUE{next.insert_word(word,pending);}
                else{known.insert_word(word,pending);}
            }
            word=w;
            old=known.word(w);
            pending=0;
        }
        // During a due scan, freshness is defined by the unchanged old
        // set. Otherwise include earlier insertions in the same run.
        let new=if DUE{old&bit==0}else{(old|pending)&bit==0};
        if DUE&&new&&entry&lane_bit==0{continue;}
        pending|=bit;
        visible|=lane_bit;
        if new{fresh|=lane_bit;}
    }
    if pending!=0 {
        if DUE{next.insert_word(word,pending);}
        else{known.insert_word(word,pending);}
    }
    (visible,fresh)
}

#[inline]
fn portable_membership(grouped:bool,ids:&[u32],self_id:u32,outer:u16,entry:u16,
                       due:bool,known:&mut Membership,next:&mut Membership)->(u16,u16) {
    if grouped {
        if due{grouped_membership::<true>(ids,self_id,outer,entry,known,next)}
        else{grouped_membership::<false>(ids,self_id,outer,entry,known,next)}
    }else if known.layout==WordLayout::Dense && next.layout==WordLayout::Dense {
        dense_mask_membership(ids,self_id,outer,entry,due,known,next)
    }else{lane_membership(ids,self_id,outer,entry,due,known,next)}
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "bmi2")]
unsafe fn word_membership(
    block: WordBlock, self_id: u32, phase: usize, outer: u16, entry: u16,
    due: bool, known: &mut Membership, next: &mut Membership,
) -> (u16,u16) {
    use std::arch::x86_64::{_pdep_u64,_pext_u64};
    let mut candidates = _pdep_u64(outer as u64,block.bits);
    if self_id < DENSE_IDS && self_id as usize % PHASES == phase {
        let (word,bit) = Membership::dense_location(self_id);
        if word == block.word { candidates &= !bit; }
    }
    let (visible,fresh) = if due {
        let old = known.word(block.word);
        let enter = _pdep_u64(entry as u64,block.bits);
        let visible = candidates & (old | enter);
        next.insert_word(block.word,visible);
        (visible,visible & !old)
    } else {
        (candidates,known.insert_word(block.word,candidates))
    };
    (_pext_u64(visible,block.bits) as u16,_pext_u64(fresh,block.bits) as u16)
}

// For a validated ordered block B, deposit(full,B)=B and
// extract(deposit(mask,B),B)=mask. If outer is a subset of entry,
// candidates intersect (old | entry) is exactly candidates, after
// self removal. Use these identities rather than issuing redundant
// BMI2 operations in steady-state dense and fully accepted bands.
#[cfg(target_arch="x86_64")]
#[target_feature(enable="bmi2")]
unsafe fn word_membership_fast(
    block:WordBlock,n:usize,self_id:u32,phase:usize,outer:u16,entry:u16,
    due:bool,known:&mut Membership,next:&mut Membership,
)->(u16,u16) {
    use std::arch::x86_64::{_pdep_u64,_pext_u64};
    let full=all_lanes(n);
    debug_assert_eq!(block.bits.count_ones(),n as u32);
    debug_assert_eq!((outer|entry)&!full,0);
    if outer==0{return (0,0);}
    let mut candidates=if outer==full{block.bits}else{_pdep_u64(outer as u64,block.bits)};
    let original=candidates;
    if self_id<DENSE_IDS&&self_id as usize%PHASES==phase {
        let (word,bit)=Membership::dense_location(self_id);
        if word==block.word{candidates&=!bit;}
    }
    if candidates==0{return (0,0);}
    let (visible,fresh)=if due {
        let old=known.word(block.word);
        let visible=if outer&!entry==0 {
            candidates
        }else if entry==0 {
            candidates&old
        }else{
            candidates&(old|_pdep_u64(entry as u64,block.bits))
        };
        next.insert_word(block.word,visible);
        (visible,visible&!old)
    }else{
        (candidates,known.insert_word(block.word,candidates))
    };
    let lanes=if visible==0{0}else if visible==original{outer}
        else if visible==block.bits{full}
        else{_pext_u64(visible,block.bits) as u16};
    let new=if fresh==0{0}else if fresh==visible{lanes}
        else{_pext_u64(fresh,block.bits) as u16};
    (lanes,new)
}

#[cfg(target_arch="x86_64")]
#[inline]
unsafe fn word_dispatch(fast:bool,block:WordBlock,n:usize,self_id:u32,phase:usize,
                        outer:u16,entry:u16,due:bool,known:&mut Membership,next:&mut Membership)->(u16,u16) {
    // SAFETY: the caller checked BMI2 and validated the block metadata.
    if fast{unsafe{word_membership_fast(block,n,self_id,phase,outer,entry,due,known,next)}}
    else{unsafe{word_membership(block,self_id,phase,outer,entry,due,known,next)}}
}

#[derive(Default)]
pub(crate) struct TileSample {
    pub(crate) geometry_ns: u64,
    pub(crate) membership_ns: u64,
    pub(crate) info_ns: u64,
    pub(crate) leave_ns: u64,
    pub(crate) run_ns: u64,
    pub(crate) cached_run_ns: u64,
    pub(crate) departures_ns: u64,
    pub(crate) exact_lanes: u64,
    pub(crate) shared_exact_lanes: u64,
    pub(crate) group_exact_lanes:u64,
    pub(crate) group_avoided_lanes:u64,
}
#[derive(Default)]
pub struct View {
    pub(crate) tile_sample: Option<Box<TileSample>>,
    pub(crate) work_hint:u64,
    // Four subject phases; zero is an unobserved phase. Compact hints
    // affect scheduling only and are reset with the authoritative View.
    phase_work_hint:[u32;PHASES],
    // Exact rolling port contributions. Zero means the cold 64-unit base.
    port_work_hint:[u32;PHASES],
    port_work_delta:i64,
    // Single fanout owner; reset with View on every slot replacement.
    pub(crate) quiet_tx:crate::udp::QuietTx,
    pub(crate) wire_cost:crate::udp::WireCost,
    known: [Membership; PHASES],
    due_next: Membership,
    left: Vec<u32>,
    pub events: Vec<u8>,
    pub(crate) held_bytes:usize,
    pub runs: Vec<std::ops::Range<usize>>,
    pub(crate) selection:Vec<StateSelection>,
    pub(crate) selection_stats:SelectionStats,
    pub(crate) selection_mode:bool,
    pub(crate) selected_count:usize,
    pub(crate) selection_run_count:usize,
    pub(crate) state_count:usize,
    // Only set by the tile path after its common run prefix has been
    // appended. Reset before replay and every build/slot replacement.
    pub(crate) common_prefix:Option<(u32,usize)>,
    pub tail: Vec<u8>,
    partial_masks: Option<Box<tile::PartialMasks>>,
    reuse_plans:Option<Box<reuse::Plans>>,
    survey:survey::SurveyView,
    second_survey:Option<Box<survey::SurveyView>>,
    adaptive_survey:bool,
    quiet_surveys:u8,
    #[cfg(test)]
    pub(crate) reuse_hits:usize,
}
impl View {
    #[cfg(target_arch="x86_64")]
    #[inline(always)]
    pub(crate) fn prefetch_fields(&self){
        prefetch_ref(&self.survey);
        prefetch_ref(&self.selection);
        prefetch_ref(&self.events);
        prefetch_ref(&self.quiet_tx);
    }
    #[cfg(target_arch="x86_64")]
    #[inline(always)]
    pub(crate) fn prefetch_buffers(&self){
        // Empty Vecs may retain storage. Only hint real allocations and never
        // form references to the uninitialized spare capacity.
        fn buffer<T>(v:&Vec<T>){
            use std::arch::x86_64::{_mm_prefetch,_MM_HINT_T0};
            if v.capacity()!=0 && std::mem::size_of::<T>()!=0 {
                // SAFETY: first byte of a live allocation, no load or store.
                unsafe { _mm_prefetch::<_MM_HINT_T0>(v.as_ptr().cast()); }
            }
        }
        buffer(&self.selection);
        buffer(&self.runs);
        buffer(&self.events);
        buffer(&self.tail);
    }
    pub(crate) fn selection(&self)->Option<&[StateSelection]>{self.selection_mode.then_some(&self.selection)}
    pub(crate) fn split_active(&self)->bool{self.second_survey.is_some()}
    pub(crate) fn set_survey_phase(&mut self,phase:u8){
        assert!((phase as usize)<PHASES);
        self.survey.phase=Some(phase);
    }
    #[inline]
    pub(crate) fn record_spatial_work(&mut self,tick:u32,cost:u64,phase_specific:bool){
        if phase_specific{
            self.phase_work_hint[tick as usize%PHASES]=cost.clamp(64,u32::MAX as u64) as u32;
        }
        // Keep the aggregate estimate for cold phases and the old scheduler.
        self.work_hint=if self.work_hint==0{cost}else{
            self.work_hint.saturating_mul(3).saturating_add(cost)/4
        };
    }
    #[inline]
    pub(crate) fn record_port_work(&mut self,tick:u32,cost:u64){
        let phase=tick as usize%PHASES;
        let old=self.port_work_hint[phase].max(64) as i64;
        let new=cost.clamp(64,u32::MAX as u64) as u32;
        self.port_work_hint[phase]=new;
        self.port_work_delta=new as i64-old;
    }
    #[inline]
    pub(crate) fn take_port_work_delta(&mut self)->i64{
        std::mem::take(&mut self.port_work_delta)
    }
    pub(crate) fn port_work_contributions(&self)->[u64;PHASES]{
        self.port_work_hint.map(|cost|cost.max(64) as u64)
    }
    #[inline]
    pub(crate) fn spatial_work_hint(&self,tick:u32,phase_specific:bool)->u64{
        if phase_specific{
            let hint=self.phase_work_hint[tick as usize%PHASES];
            if hint!=0{return hint as u64;}
        }
        self.work_hint.max(64)
    }
    pub(crate) fn near_records(&self, p: &Player, grid: &Grid) -> usize {
        let mut count=0;
        let mut inspect=|run:std::ops::Range<usize>|{
            count+=run.filter(|&i|{
                let dx=grid.xs[i]-p.x;let dy=grid.ys[i]-p.y;
                dx*dx+dy*dy<=2500.0
            }).count();
        };
        if let Some(selection)=self.selection(){StateSelection::for_each_run(selection,&mut inspect);}
        else{for run in &self.runs{inspect(run.clone());}}
        count
    }
    pub(crate) fn partial_counts(&self) -> (u64,u64) {
        self.partial_masks.as_ref().map_or((0,0), |cache| cache.counts())
    }
}
impl Grid {
    #[cfg(test)]
    pub(crate) fn force_partial_reuse(&mut self) { self.view_reuse = reuse::Mode::Partial; }
    // In adaptive mode the two ID bands are needed only when a viewer
    // has two committed histories. Otherwise sort by subcell and ID alone.
    // PublicationOrder rechecks codes even on an empty movement journal.
    pub(crate) fn select_survey_order(&mut self,needs_bands:bool){
        if self.survey.adaptive{self.survey.split=needs_bands;}
    }
    pub(crate) fn survey_name(&self)->&'static str{
        if self.survey.adaptive{"survey-adaptive"}else if self.survey.split{"survey-split"}
        else if self.survey.enabled(){"survey"}else{"off"}
    }
    pub(crate) fn survey_retire(&mut self,id:u32,slot:usize,tick:u32){self.survey.retire(id,slot,tick);}
    pub(crate) fn survey_id_retired(&self,id:u32,tick:u32)->bool{self.survey.retired_recently(id,tick)}
    #[cfg(test)]
    pub(crate) fn force_survey(&mut self,on:bool){self.survey=survey::SurveyGrid::new(on);}
    #[cfg(test)]
    pub(crate) fn force_split_survey(&mut self){self.force_survey(true);self.survey.split=true;}
    #[cfg(test)]
    pub(crate) fn force_adaptive_survey(&mut self){self.force_split_survey();self.survey.adaptive=true;}
    pub(crate) fn positions(&self)->impl Iterator<Item=(f32,f32)>+'_ {
        self.xs.iter().copied().zip(self.ys.iter().copied())
    }
    pub(crate) fn convergence(&mut self,active:bool){
        self.survey.converging=self.survey.combine && active;
    }
    #[cfg(test)]
    pub(crate) fn force_convergence(&mut self,active:bool){
        self.survey.combine=true;
        self.convergence(active);
    }
    pub(crate) fn prepare_shared(&mut self,tick:u32) {
        if self.survey.enabled(){
            self.survey.prepare(&self.keys,&self.xs,&self.ys,&self.ids,&self.slots,tick,self.layout_epoch);
            return;
        }
        self.prepare_exact(tick);
        self.prepare_grouped(tick);
        self.prepare_tiles(tick);
        if self.view_reuse.enabled(){
            let mut geometry=std::mem::take(&mut self.reuse_geometry);
            geometry.prepare(self,tick);
            self.reuse_geometry=geometry;
        }
    }
    fn prepare_exact(&mut self,tick:u32) {
        let threshold=self.shared_threshold.0;
        if threshold==0{return;}
        let mut cache=std::mem::take(&mut self.shared);
        cache.tick=None;cache.counts.clear();cache.plans.clear();cache.blocks.clear();
        for (&x,&y) in self.xs.iter().zip(&self.ys) {
            *cache.counts.entry(position_key(x,y)).or_insert(0)+=1;
        }
        // Stable snapshot order selects which groups get the bounded
        // cache. Uncached groups use the exact same streaming scan.
        for (&x,&y) in self.xs.iter().zip(&self.ys) {
            let key=position_key(x,y);
            if cache.counts.remove(&key).unwrap_or(0)<threshold{continue;}
            if cache.plans.len()>=MAX_SHARED_PLANS||cache.blocks.len()>=MAX_SHARED_BLOCKS{break;}
            let start=cache.blocks.len();
            let mut overflow=false;
            let candidates=self.scan_geometry(x,y,tick,|block|{
                if cache.blocks.len()<MAX_SHARED_BLOCKS {cache.blocks.push(block);}
                else{overflow=true;}
            });
            if overflow{cache.blocks.truncate(start);break;}
            cache.plans.insert(key,GeometryPlan{start,end:cache.blocks.len(),candidates});
        }
        cache.counts.clear();
        cache.tick=Some(tick);self.shared=cache;
    }
    #[inline]
    fn shared_geometry(&self,x:f32,y:f32,tick:u32)->Option<(usize,&[GeometryBlock])> {
        if self.shared_threshold.0==0||self.shared.tick!=Some(tick){return None;}
        let plan=self.shared.plans.get(&position_key(x,y))?;
        Some((plan.candidates,&self.shared.blocks[plan.start..plan.end]))
    }
    fn prepare_grouped(&mut self,tick:u32) {
        let threshold=self.group_threshold.0;
        if threshold==0{return;}
        let mut cache=std::mem::take(&mut self.grouped);
        cache.tick=None;cache.extents.clear();cache.plans.clear();cache.blocks.clear();
        for (&x,&y) in self.xs.iter().zip(&self.ys) {
            // Exact shared geometry has priority, so avoid precomputing
            // group plans for viewers that already have exact masks.
            if self.shared_geometry(x,y,tick).is_some(){continue;}
            let key=group_key(x,y,self.cell_bounds);
            cache.extents.entry(key).and_modify(|e|e.add(x,y))
                .or_insert_with(||ViewerExtent::new(x,y));
        }
        // Deterministic cache selection in immutable snapshot order.
        for (&x,&y) in self.xs.iter().zip(&self.ys) {
            let key=group_key(x,y,self.cell_bounds);
            let Some(extent)=cache.extents.remove(&key)else{continue;};
            if extent.count<threshold{continue;}
            if cache.plans.len()>=MAX_SHARED_PLANS||cache.blocks.len()>=MAX_SHARED_BLOCKS{break;}
            let start=cache.blocks.len();
            let mut overflow=false;
            // The x and y axes of the plan key are independent. Using
            // both minimum coordinates gives the identical query windows
            // and band anchor even when their extrema came from different
            // viewers. All masks are bounded over the complete extent.
            debug_assert!(group_key(extent.min_x,extent.min_y,self.cell_bounds)==key);
            let candidates=self.scan_blocks(extent.min_x,extent.min_y,tick,|block,accepted,radius_sq|{
                let block=GroupBlock::classify(block,accepted,extent,&self.xs,&self.ys,radius_sq);
                if block.fixed.outer==0&&block.uncertain==0{return;}
                if cache.blocks.len()<MAX_SHARED_BLOCKS {cache.blocks.push(block);}
                else{overflow=true;}
            });
            if overflow{cache.blocks.truncate(start);break;}
            cache.plans.insert(key,GroupPlan{range:GeometryPlan{start,end:cache.blocks.len(),candidates},extent});
        }
        cache.extents.clear();
        cache.tick=Some(tick);self.grouped=cache;
    }
    #[inline]
    fn grouped_geometry(&self,x:f32,y:f32,tick:u32)->Option<(usize,&[GroupBlock])> {
        if self.group_threshold.0==0||self.grouped.tick!=Some(tick){return None;}
        let plan=self.grouped.plans.get(&group_key(x,y,self.cell_bounds))?;
        // The exact rectangle check is necessary even for a viewer with
        // the same query key that was not present when the cache was built.
        if !plan.extent.contains(x,y){return None;}
        Some((plan.range.candidates,&self.grouped.blocks[plan.range.start..plan.range.end]))
    }
    // Exact and grouped paths consume the identical ordered block plan.
    // The original path still classifies masks at the real coordinates.
    #[inline]
    fn scan_geometry(&self,px:f32,py:f32,tick:u32,mut visit:impl FnMut(GeometryBlock))->usize {
        let batch=self.aoi_batch.0;
        if batch==0{
            return self.scan_blocks(px,py,tick,|mut block,accepted,radius_sq|{
                self.classify_block(&mut block,accepted,px,py,radius_sq);
                if block.outer!=0{visit(block);}
            });
        }
        self.scan_spans(px,py,tick,|start,stop,accepted,phase,radius_sq|{
            // Keep original fast handling for whole-cell acceptances and
            // short rows. Never load an already accepted or excluded span.
            if accepted||stop-start<=LANES{
                self.walk_blocks(start,stop,phase,|mut block|{
                    self.classify_block(&mut block,accepted,px,py,radius_sq);
                    if block.outer!=0{visit(block);}
                });
            }else{
                let mut cursor=MaskCursor::new(start);
                self.walk_blocks(start,stop,phase,|mut block|{
                    debug_assert_eq!(cursor.loaded-cursor.available,block.base);
                    (block.outer,block.entry)=cursor.take(block.len as usize,stop,batch,|a,b|{
                        self.kernel.masks_wide(&self.xs[a..b],&self.ys[a..b],px,py,radius_sq)
                    });
                    if block.outer!=0{visit(block);}
                });
                debug_assert_eq!(cursor.loaded,stop);
                debug_assert_eq!(cursor.available,0);
            }
        })
    }
    #[inline]
    fn classify_block(&self,block:&mut GeometryBlock,accepted:bool,px:f32,py:f32,radius_sq:f32){
        let end=block.base+block.len as usize;
        (block.outer,block.entry)=if accepted{
            let bits=all_lanes(block.len as usize);(bits,bits)
        }else{self.kernel.masks(&self.xs[block.base..end],&self.ys[block.base..end],px,py,radius_sq)};
    }
    #[inline]
    fn word_run(&self,base:usize)->WordRun{
        if self.word_run_layout==WordRunLayout::Rows{
            let row=self.keys[base] as usize/SIDE;
            self.row_word_runs.at(row,base-self.rows[row])
        }else{self.word_runs[base]}
    }
    #[inline]
    fn walk_blocks(&self,start:usize,stop:usize,phase:usize,mut visit:impl FnMut(GeometryBlock)){
        let mut base=start;
        while base<stop {
            let mut use_group=false;
            let width=if self.membership==MembershipMode::Word{
                LANES-base%LANES
            }else if self.membership==MembershipMode::WordRuns{
                let group=self.word_run(base);
                use_group=group.len as usize>=WORD_RUN_MIN&&group.len as usize<=stop-base;
                if use_group{group.len as usize}else{group.fallback as usize}
            }else{LANES};
            let end_at=(base+width).min(stop);
            visit(GeometryBlock{base,len:(end_at-base) as u8,phase:phase as u8,outer:0,entry:0,use_group});
            base=end_at;
        }
    }
    #[inline]
    fn scan_blocks(&self,px:f32,py:f32,tick:u32,mut visit:impl FnMut(GeometryBlock,bool,f32))->usize{
        self.scan_spans(px,py,tick,|start,stop,accepted,phase,radius_sq|{
            self.walk_blocks(start,stop,phase,|block|visit(block,accepted,radius_sq));
        })
    }
    #[inline]
    fn scan_spans(&self,px:f32,py:f32,tick:u32,mut visit:impl FnMut(usize,usize,bool,usize,f32))->usize {
        let mut candidates = 0;
        let due = tick as usize % PHASES;
        let bounded=self.cell_bounds.enabled();
        let sub=matches!(self.cell_bounds,CellBounds::Subcell);
        let (cx,cy,sub_index)=if sub {
            let (cx,sx)=subcell(px);let (cy,sy)=subcell(py);
            (cx,cy,sy*SUB_SIDE+sx)
        }else if bounded{(cell(px) as usize,cell(py) as usize,0)}else{(0,0,0)};
        let near=Window::new(px,py,50.);
        let far=Window::new(px,py,155.);
        for phase in 0..PHASES {
            let is_due = phase == due;
            let Window{lo,hi,ly,hy,radius_sq}=if is_due {far}else{near};
            for row in self.scan_rows(phase,ly,hy) {
                let y=row%SIDE;
                let mut full=None;
                let (a,b)=if sub {
                    let dy=y as i32-cy as i32+BAND_DELTA as i32;
                    if (0..SIGNED_BANDS as i32).contains(&dy) {
                        let band=if is_due{SUB_FAR[sub_index][dy as usize]}else{SUB_NEAR[sub_index][dy as usize]};
                        let Some((left,right))=signed_columns(cx,band.outer_lo,band.outer_hi)else{continue;};
                        let (lo,hi)=(lo.max(left),hi.min(right));
                        if lo>hi{continue;}
                        full=signed_columns(cx,band.full_lo,band.full_hi);
                        self.range(row,lo,hi)
                    }else{self.range(row,lo,hi)}
                }else if bounded {
                    let dy=(y as usize).abs_diff(cy);
                    // The maximum legal 155-unit coordinate window crosses
                    // at most eight cell boundaries. Fall back defensively
                    // if an unexpected wider window is ever introduced.
                    if dy<=BAND_DELTA {
                        let band=if is_due {FAR_BANDS[dy]} else {NEAR_BANDS[dy]};
                        let Some((left,right))=full_columns(cx,band.outer) else {continue;};
                        let (lo,hi)=(lo.max(left),hi.min(right));
                        if lo>hi {continue;}
                        full=full_columns(cx,band.full);
                        self.range(row,lo,hi)
                    } else {self.range(row,lo,hi)}
                } else {self.range(row,lo,hi)};
                candidates += b - a;
                let mut spans=[(a,b,false),(b,b,false),(b,b,false)];
                let mut span_count=1;
                // In small rows the exact SIMD/scalar path is cheaper than
                // a second prefix lookup. Do not split them.
                if b-a>=LANES {
                    if let Some((left,right))=full {
                        let first=self.keys[a] as usize%SIDE;
                        let last=self.keys[b-1] as usize%SIDE;
                        if first>=left && last<=right {
                            spans[0].2=true;
                        } else if first<=right && last>=left {
                            let (fa,fb)=self.range(row,left,right);
                            let fa=fa.clamp(a,b);
                            let fb=fb.clamp(fa,b);
                            if fa<fb {
                                spans=[(a,fa,false),(fa,fb,true),(fb,b,false)];
                                span_count=3;
                            }
                        }
                    }
                }
                for &(start,stop,accepted) in &spans[..span_count] {
                    if start<stop{visit(start,stop,accepted,phase,radius_sq);}
                }
            }
        }
        candidates
    }
}

impl View {
    #[inline]
    fn apply_geometry<const COUNT:bool>(&mut self,self_id:u32,cold:&[Option<PlayerCold>],grid:&Grid,
                      tick:u32,block:GeometryBlock) {
        self.apply_geometry_mode::<COUNT,true>(self_id,cold,grid,tick,block);
    }
    // Fully accepted shared prefix tiles already have their output
    // runs published in the viewer-cell plan. Keep original membership
    // and reliable event processing, but do not rebuild those runs.
    #[inline]
    fn apply_geometry_mode<const COUNT:bool,const EMIT:bool>(&mut self,self_id:u32,
                      cold:&[Option<PlayerCold>],grid:&Grid,tick:u32,block:GeometryBlock) {
        measure_view!(self, membership_ns, {
        let GeometryBlock{base,len,phase,outer,entry,use_group}=block;
        let phase=phase as usize;
        let end_at=base+len as usize;
        let is_due=phase==tick as usize%PHASES;
        let known=&mut self.known[phase];
        if grid.membership == MembershipMode::Lanes {
            // Original per-lane construction, retained for A/B.
            let mut remaining = outer;
            while remaining != 0 {
                let lane = remaining.trailing_zeros() as usize;
                let bit = 1u16 << lane;
                remaining &= remaining - 1;
                let i = base + lane;
                let id = grid.ids[i];
                if id == self_id { continue; }
                let fresh = if is_due {
                    let fresh = !known.contains(id);
                    if fresh && entry & bit == 0 { continue; }
                    self.due_next.insert(id);
                    fresh
                } else { known.insert(id) };
                if fresh {
                    measure_view!(self, info_ns, grid.append_info(cold,i,&mut self.events));
                }
                if EMIT{measure_view!(self, run_ns, append_run(&mut self.runs,i,i+1));}
                if COUNT{self.state_count+=1;}
            }
        } else {
            // All word blocks were checked at grid rebuild. Word
            // mode is constructible only after detecting BMI2.
            #[cfg(target_arch = "x86_64")]
            let (visible,mut fresh) = if use_group {
                unsafe {word_dispatch(grid.word_fast.0,grid.word_run(base).block(),end_at-base,self_id,phase,
                    outer,entry,is_due,known,&mut self.due_next)}
            } else if grid.membership == MembershipMode::Word &&
                base % LANES == 0 && end_at - base == LANES &&
                grid.word_blocks[base / LANES].bits != 0
            {
                unsafe {word_dispatch(grid.word_fast.0,grid.word_blocks[base/LANES],end_at-base,self_id,phase,
                    outer,entry,is_due,known,&mut self.due_next)}
            } else {
                portable_membership(grid.membership==MembershipMode::Grouped,
                    &grid.ids[base..end_at],self_id,outer,entry,
                    is_due,known,&mut self.due_next)
            };
            #[cfg(not(target_arch = "x86_64"))]
            let (visible,mut fresh) = portable_membership(grid.membership==MembershipMode::Grouped,
                &grid.ids[base..end_at],self_id,outer,entry,
                is_due,known,&mut self.due_next);
            while fresh != 0 {
                let lane = fresh.trailing_zeros() as usize;
                fresh &= fresh - 1;
                let i = base + lane;
                measure_view!(self, info_ns, grid.append_info(cold,i,&mut self.events));
            }
            if EMIT{measure_view!(self, run_ns, append_mask(&mut self.runs,base,visible));}
            if COUNT{self.state_count+=visible.count_ones() as usize;}
        }
        });
    }
    pub(crate) fn build(
        &mut self,
        slot:usize,
        p: &Player,
        cold:&[Option<PlayerCold>],
        grid: &Grid,
        tick: u32,
    ) -> usize {
        self.build_delivery(slot,p,cold,grid,tick,None)
    }
    pub(crate) fn build_delivery(&mut self,slot:usize,p:&Player,cold:&[Option<PlayerCold>],
        grid:&Grid,tick:u32,delivery:Option<&mut crate::udp::Visibility>)->usize{
        if grid.counts_state(){self.build_mode::<true>(slot,p,cold,grid,tick,delivery)}
        else{self.build_mode::<false>(slot,p,cold,grid,tick,delivery)}
    }
    fn build_mode<const COUNT:bool>(&mut self,slot:usize,p:&Player,cold:&[Option<PlayerCold>],
        grid:&Grid,tick:u32,delivery:Option<&mut crate::udp::Visibility>)->usize {
        self.runs.clear();
        self.selection.clear();
        self.selection_stats=SelectionStats::default();
        self.wire_cost=Default::default();
        self.selection_mode=grid.survey.enabled();
        self.selected_count=0;
        self.selection_run_count=0;
        self.state_count=0;
        self.common_prefix=None;
        self.tail.clear();
        if grid.survey.enabled(){
            let candidates=survey::build::<COUNT>(self,p,cold,grid,slot,tick,delivery);
            self.selection_run_count=self.selection_stats.run_count();
            // TCP, queued UDP, single packets and reliable retries all
            // consume selections directly. Only the scatter path that
            // actually requires coalesced ranges expands them in send_tick.
            self.write_tail(p,tick);
            debug_assert_eq!(self.selected_count,StateSelection::count(&self.selection));
            debug_assert!(!COUNT||self.state_count==self.selected_count);
            #[cfg(test)]
            {
                let mut expanded=Vec::new();
                StateSelection::expand(&self.selection,&mut expanded);
                assert_eq!(expanded,self.runs);
                assert_eq!(self.selected_count,self.runs.iter().map(|r|r.len()).sum::<usize>());
            }
            return candidates;
        }
        if let Some(out)=delivery{
            // The optional subject-phase engine mutates its membership
            // while writing. Reserve its entire upper bound before it starts.
            let known=&self.known[tick as usize%PHASES];
            let old=known.active_words.len()*64+known.sparse.len();
            let bytes=grid.ids.len()*24+old*4+old.div_ceil(300)*9;
            if !self.quiet_tx.reserve_raw(&mut self.events,bytes,false){
                out.failed=true;
                return 0
            }
        }
        if grid.view_reuse.enabled(){
            if let Some(candidates)=self.reuse_begin::<COUNT>(p,grid,tick){
                // Membership is already at the fixed point. Only
                // current snapshot STATE runs and TICK_END are reused/
                // emitted; pending reliable gameplay events are intact.
                self.write_tail(p,tick);
                debug_assert!(!COUNT||self.state_count==self.runs.iter().map(|r|r.len()).sum::<usize>());
                return candidates;
            }
        }
        self.due_next.clear();
        self.left.clear();
        let due=tick as usize%PHASES;
        let candidates=if let Some((candidates,blocks))=grid.shared_geometry(p.x,p.y,tick) {
            for &block in blocks {self.apply_geometry::<COUNT>(p.id,cold,grid,tick,block);}
            candidates
        }else if let Some((candidates,pair_start,pairs,common))=grid.tile_geometry(p.x,p.y,tick) {
            self.apply_tiles::<COUNT>(p,cold,grid,tick,pair_start,pairs,common);
            candidates
        }else if let Some((candidates,blocks))=grid.grouped_geometry(p.x,p.y,tick) {
            for &block in blocks {
                let block=block.resolve(grid,p.x,p.y,tick);
                if block.outer!=0{self.apply_geometry::<COUNT>(p.id,cold,grid,tick,block);}
            }
            candidates
        }else{
            grid.scan_geometry(p.x,p.y,tick,|block|self.apply_geometry::<COUNT>(p.id,cold,grid,tick,block))
        };
        measure_view!(self, departures_ns, self.known[due].departures(&self.due_next, due, &mut self.left));
        std::mem::swap(&mut self.known[due], &mut self.due_next);
        measure_view!(self, leave_ns, for ids in self.left.chunks(300) {
            let at = begin(&mut self.events, S_LEAVE);
            self.events.u32(tick).u16(ids.len() as u16);
            for id in ids { self.events.u32(*id); }
            end(&mut self.events, at);
        });
        if grid.view_reuse.enabled(){self.reuse_finish::<COUNT>(p,grid,tick,candidates);}
        self.write_tail(p,tick);
        debug_assert!(!COUNT||self.state_count==self.runs.iter().map(|r|r.len()).sum::<usize>());
        candidates
    }
    #[inline]
    fn write_tail(&mut self,p:&Player,tick:u32){
        let at = begin(&mut self.tail, S_TICK_END);
        self.tail.u32(tick).u32(p.seq).f32(p.x).f32(p.y).u8(p.flags()).u8(p.layer);
        end(&mut self.tail, at);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn random_records(n: usize, crowded: bool) -> Vec<Record> {
        let mut rng = tide::rng::SplitMix64(42);
        (0..n).map(|slot| {
            let phase = (slot % 4) as u32;
            let (x,y) = if crowded {
                (190 + rng.below(21), 190 + rng.below(21))
            } else {
                (rng.below(400), rng.below(400))
            };
            Record { key: (phase * 400 + y) * 400 + x, slot, id: slot as u32 + 1,
                x: x as f32 * 25., y: y as f32 * 25., flags: phase as u8 }
        }).collect()
    }

    #[test]
    fn cached_info_frame_matches_protocol_encoder() {
        for id in [1,65_535,u32::MAX] {
            for name in ["A","Angler 123","ABCDEFGHIJKLMNOP"] {
                let mut expected=Vec::new();
                let at=begin(&mut expected,S_INFO);expected.u32(id).str(name);end(&mut expected,at);
                let mut cache=InfoFrame::default();cache.refresh(id,name);
                let mut actual=Vec::new();cache.append(&mut actual);
                assert_eq!(actual,expected);
            }
        }
    }

    #[test]
    fn wire_delta_preserves_unchanged_publication_and_old_queued_bytes(){
        let mut wire=WireRows::default();
        wire.rows=(0..512).map(|i|[i as u8;13]).collect();
        let old=wire.publish();
        wire.patch_rows(&[]);
        let same=wire.publish();
        assert!(Arc::ptr_eq(&old,&same));
        drop(same);
        wire.patch_rows(&[(3,[99;13]),(511,[17;13])]);
        assert_eq!(old[3],[3;13]);assert_eq!(old[511],[255;13]);
        assert_eq!(wire[3],[99;13]);assert_eq!(wire[511],[17;13]);
        assert_eq!(wire[4],[4;13]);
        let next=wire.publish();
        assert!(!Arc::ptr_eq(&old,&next));
        drop(old);drop(next);
        wire.patch_rows(&[(4,[21;13])]);
        assert_eq!(wire[4],[21;13]);
        assert_eq!(wire[3],[99;13]);
        assert!(wire.retired.len()<=RETIRED_WIRE_LIMIT);
    }

    #[test]
    fn wire_dense_suffix_preserves_validated_prefix_and_outstanding_readers(){
        for prefix in [0,1,129,511,512]{
            for owner in [0,1,2]{
                let mut wire=WireRows::default();
                let original:Vec<_>=(0..512).map(|i|[i as u8;13]).collect();
                wire.rows=original.clone();
                let prior=if owner==0{None}else{
                    let snapshot=wire.publish();
                    if owner==1{drop(snapshot);None}else{Some(snapshot)}
                };
                let ptr=wire.as_ptr();
                let changed:Vec<_>=(0..prefix).step_by(3).map(|i|(i,[99;13])).collect();
                let mut expected=original.clone();
                for &(i,bytes) in &changed{expected[i]=bytes;}
                for row in &mut expected[prefix..]{*row=[77;13];}
                wire.begin_suffix_refresh(prefix,&changed);
                for row in &mut wire.rows[prefix..]{*row=[77;13];}
                assert_eq!(wire.as_slice(),expected.as_slice());
                if let Some(prior)=prior{
                    assert_eq!(prior.as_slice(),original.as_slice());
                    assert_ne!(wire.as_ptr(),prior.as_ptr());
                }else{assert_eq!(wire.as_ptr(),ptr);}
                assert!(wire.retired.len()<=RETIRED_WIRE_LIMIT);
            }
        }
    }

    #[test]
    fn wire_publication_moves_the_allocation_and_reclaims_only_exclusive_rows(){
        let mut wire=WireRows::default();
        wire.rows=(0..1024).map(|i|[i as u8;13]).collect();
        let ptr=wire.rows.as_ptr();
        let old=wire.publish();
        assert_eq!(old.as_ptr(),ptr);
        assert_eq!(wire.as_ptr(),ptr);
        assert_eq!(wire.len(),1024);
        assert_eq!(wire.publish().as_ptr(),ptr);
        wire.begin_rebuild();
        assert_eq!(wire.retired.len(),1);
        assert!(wire.rows.is_empty());
        wire.rows.resize(512,[0xff;13]);
        assert_eq!(old[17],[17;13]);
        let current=wire.publish();
        assert_ne!(current.as_ptr(),old.as_ptr());
        drop(old);
        wire.begin_rebuild();
        assert_eq!(wire.rows.as_ptr(),ptr);
        assert_eq!(current[17],[0xff;13]);
        drop(current);
        wire.rows.clear();
        wire.begin_rebuild();
        assert!(wire.retired.is_empty());
        assert!(wire.rows.capacity()>=1024);
    }

    #[test]
    fn wire_retirement_bounds_recycling_without_touching_outstanding_ticks(){
        let mut wire=WireRows::default();
        let mut outstanding=Vec::new();
        for i in 0..32u8{
            wire.begin_rebuild();
            wire.rows.clear();wire.rows.resize(300+i as usize,[i;13]);
            outstanding.push(wire.publish());
            assert!(wire.retired.len()<=RETIRED_WIRE_LIMIT);
            for (j,snapshot) in outstanding.iter().enumerate(){
                assert_eq!(snapshot.len(),300+j);
                assert!(snapshot.iter().all(|r|*r==[j as u8;13]));
            }
        }
        drop(outstanding);
        wire.begin_rebuild();
        assert!(wire.retired.is_empty()&&wire.published.is_none());
        assert!(wire.rows.capacity()>=300);
    }

    #[test]
    fn wide_mask_cursor_preserves_variable_membership_block_boundaries(){
        let mut rng=tide::rng::SplitMix64(491);
        for batch in [32,64]{
            for start in [0usize,1,7,15,17,63]{
                for len in 1..300usize{
                    let stop=start+len;
                    let mut cursor=MaskCursor::new(start);
                    let mut base=start;
                    let mut loads=0;
                    while base<stop{
                        let n=(1+rng.below(16) as usize).min(stop-base);
                        let masks=cursor.take(n,stop,batch,|a,b|{
                            assert!(a>=start&&b<=stop&&b-a<=batch);
                            loads+=1;
                            let mut out=(0u64,0u64);
                            for i in a..b{
                                if i%3!=0{out.0|=1u64<<(i-a);}
                                if i%3!=0&&i%5!=0{out.1|=1u64<<(i-a);}
                            }
                            out
                        });
                        let mut expected=(0u16,0u16);
                        for i in base..base+n{
                            if i%3!=0{expected.0|=1u16<<(i-base);}
                            if i%3!=0&&i%5!=0{expected.1|=1u16<<(i-base);}
                        }
                        assert_eq!(masks,expected);
                        base+=n;
                    }
                    assert_eq!(cursor.available,0);
                    assert_eq!(cursor.loaded,stop);
                    assert_eq!(loads,len.div_ceil(batch));
                }
            }
        }
    }

    #[test]
    fn grouped_bounds_match_exact_masks_at_radius_edges() {
        let mut grid=Grid::default();
        let mut rng=tide::rng::SplitMix64(617);
        for i in 0..12000u32 {
            let x=if i%3==0{0.}else if i%3==1{9996.}else{5001.};
            let y=if i%2==0{5001.}else{9996.};
            let mut extent=ViewerExtent::new(x,y);
            extent.add((x+4.).min(10000.),(y+4.).min(10000.));
            let px=x+(rng.below(4001) as f32)/1000.;
            let py=y+(rng.below(4001) as f32)/1000.;
            let len=1+rng.below(16) as usize;
            grid.xs.clear();grid.ys.clear();
            let radius=if i%2==0{50.}else{155.};
            for lane in 0..len {
                let dx=if lane%3==0{radius}else if lane%3==1{150.}else{rng.below(321) as f32-160.};
                grid.xs.push((px+dx+(rng.below(17) as f32-8.)/1024.).clamp(0.,10000.));
                grid.ys.push((py+(rng.below(12001) as f32-6000.)/1000.).clamp(0.,10000.));
            }
            let phase=if i%2==0{1}else{0};
            let b=GeometryBlock{base:0,len:len as u8,phase,outer:0,entry:0,use_group:false};
            let cached=GroupBlock::classify(b,false,extent,&grid.xs,&grid.ys,radius*radius);
            let got=cached.resolve(&grid,px,py,0);
            let exact=crate::kernels::candidate_masks(&grid.xs,&grid.ys,px,py,radius*radius);
            assert_eq!((got.outer,got.entry),exact,"case={i}");
        }
    }

    #[test]
    fn subcell_bands_bound_exact_float_masks() {
        use crate::kernels::candidate_masks;
        let mut rng=tide::rng::SplitMix64(9124);
        for i in 0..250_000u32 {
            let px=(rng.below(10_000_001) as f32/1000.).min(10000.);
            let py=(rng.below(10_000_001) as f32/1000.).min(10000.);
            let (cx,sx)=subcell(px);let (cy,sy)=subcell(py);
            assert!(px>=((cx*25+sx*5) as f32)&&px<=((cx*25+sx*5+5) as f32));
            assert!(py>=((cy*25+sy*5) as f32)&&py<=((cy*25+sy*5+5) as f32));
            let scx=(cx as i32+rng.below(17) as i32-8).clamp(0,399);
            let scy=(cy as i32+rng.below(17) as i32-8).clamp(0,399);
            let x=(scx as f32*25.+rng.below(25001) as f32/1000.).min(10000.);
            let y=(scy as f32*25.+rng.below(25001) as f32/1000.).min(10000.);
            let dx=cell(x) as i32-cx as i32;
            let dy=cell(y) as i32-cy as i32+BAND_DELTA as i32;
            if !(0..SIGNED_BANDS as i32).contains(&dy)||dx.abs()>BAND_DELTA as i32{continue;}
            let (table,radius)=if i%2==0{(&SUB_NEAR,2500.)}else{(&SUB_FAR,24025.)};
            let b=table[sy*SUB_SIDE+sx][dy as usize];
            let (outer,entry)=candidate_masks(&[x],&[y],px,py,radius);
            if dx<b.outer_lo as i32||dx>b.outer_hi as i32{assert_eq!(outer,0);}
            if dx>=b.full_lo as i32&&dx<=b.full_hi as i32{assert_eq!((outer,entry),(1,1));}
        }
        assert_eq!(subcell(10000.),(399,4));
        assert_eq!(signed_columns(0,-8,-1),None);
        assert_eq!(signed_columns(399,1,8),None);
    }

    #[test]
    fn rebased_membership_uses_only_touched_span() {
        let mut set=Membership::new(WordLayout::Window);
        assert_eq!(set.insert_word(250,3),3);
        assert_eq!((set.first_word,set.bits.len()),(250,1));
        assert_eq!(set.insert_word(253,4),4);
        assert_eq!((set.first_word,set.bits.len()),(250,4));
        assert_eq!(set.insert_word(247,8),8);
        assert_eq!((set.first_word,set.bits.len()),(247,7));
        assert_eq!((set.word(247),set.word(250),set.word(253)),(8,3,4));
        assert_eq!(set.active_words,vec![250,253,247]);
        set.clear();
        assert_eq!(set.word(250),0);
        assert_eq!(set.insert_word(254,1),1);
        assert_eq!((set.first_word,set.bits.len()),(254,1));
    }

    #[test]
    fn cell_bounds_match_float_kernel_at_cell_edges() {
        use crate::kernels::candidate_masks;
        // Sample immediately below/on/above each cell boundary. Include
        // exact world edges, adjacent f32 values, and fractional positions.
        let mut samples=Vec::new();
        for c in 0..SIDE {
            let edge=(c*25) as f32;
            if edge>0. {samples.push(f32::from_bits(edge.to_bits()-1));}
            samples.extend([edge,f32::from_bits(edge.to_bits()+1),edge+0.125,edge+12.5,edge+24.875]);
        }
        samples.push(10000.);
        for &x in &samples {
            let c=cell(x) as i32;
            assert!(x>= (25*c-1) as f32 && x<= (25*(c+1)+1) as f32);
        }
        let mut rng=tide::rng::SplitMix64(387);
        for i in 0..200_000 {
            let px=samples[rng.below(samples.len() as u32) as usize];
            let py=samples[rng.below(samples.len() as u32) as usize];
            let cx=cell(px) as i32;let cy=cell(py) as i32;
            let sx=(cx+rng.below(17) as i32-8).clamp(0,399);
            let sy=(cy+rng.below(17) as i32-8).clamp(0,399);
            let x=(sx as f32*25.+rng.below(25601) as f32/1024.).min(10000.);
            let y=(sy as f32*25.+rng.below(25601) as f32/1024.).min(10000.);
            let dx=(cell(x) as i32-cx).unsigned_abs() as usize;
            let dy=(cell(y) as i32-cy).unsigned_abs() as usize;
            if dx>BAND_DELTA || dy>BAND_DELTA {continue;}
            let (table,radius)=if i%2==0 {(&NEAR_BANDS,2500.)}else{(&FAR_BANDS,24025.)};
            let (outer,entry)=candidate_masks(&[x],&[y],px,py,radius);
            let band=table[dy];
            if dx as i8>band.outer {assert_eq!(outer,0);}
            if dx as i8<=band.full {assert_eq!((outer,entry),(1,1));}
        }
    }

    #[test]
    fn mask_runs_match_all_lane_patterns() {
        let mut actual = Vec::new();
        let mut expected = Vec::new();
        for mask in 0..=u16::MAX {
            actual.clear(); expected.clear();
            append_run(&mut actual,0,7);
            append_run(&mut expected,0,7);
            append_mask(&mut actual,7,mask);
            for i in 0..LANES {
                if mask & (1u16 << i) != 0 { append_run(&mut expected,7+i,8+i); }
            }
            assert_eq!(actual,expected,"mask={mask}");
        }
    }

    #[test]
    fn grouped_membership_matches_lanes_with_mixed_words_and_sparse_ids() {
        let mut rng=tide::rng::SplitMix64(1804);
        for layout in [WordLayout::Dense,WordLayout::Indexed,WordLayout::Adaptive,WordLayout::Window,WordLayout::Tagged,WordLayout::Ranked,WordLayout::RankedAdaptive] {
            for trial in 0..4096 {
                let phase=trial%PHASES;
                let n=1+rng.below(LANES as u32) as usize;
                let base_word=rng.below(256);
                // Mix unordered same-word runs, other words, sparse IDs,
                // and repeated words separated by other candidates.
                let mut ids=Vec::new();
                for i in 0..n {
                    let word=if i%5<3{base_word}else{rng.below(256)};
                    let id=if i%7==6{DENSE_IDS+rng.below(1024)*4+phase as u32}
                        else{word*256+rng.below(64)*4+phase as u32};
                    ids.push(id);
                }
                let mut a=Membership::new(layout);
                let mut b=Membership::new(layout);
                let mut an=Membership::new(layout);
                let mut bn=Membership::new(layout);
                for &id in &ids {
                    if rng.below(2)==0{a.insert(id);b.insert(id);}
                    if rng.below(4)==0{an.insert(id);bn.insert(id);}
                }
                let outer=if trial%4==0{all_lanes(n)}else{all_lanes(n)&rng.below(65536) as u16};
                let due=trial%2==0;
                let entry=if due{outer&rng.below(65536) as u16}else{outer};
                let self_id=if trial%3==0{ids[rng.below(n as u32) as usize]}else{u32::MAX};
                let expected=lane_membership(&ids,self_id,outer,entry,due,&mut a,&mut an);
                let actual=portable_membership(true,&ids,self_id,outer,entry,due,&mut b,&mut bn);
                assert_eq!(actual,expected);
                for w in 0..DENSE_WORDS {
                    assert_eq!(a.word(w),b.word(w));
                    assert_eq!(an.word(w),bn.word(w));
                }
                assert_eq!(a.active_words,b.active_words);
                assert_eq!(an.active_words,bn.active_words);
                assert_eq!(a.sparse,b.sparse);
                assert_eq!(an.sparse,bn.sparse);
            }
        }
    }

    #[test]
    fn dense_mask_membership_matches_lane_order_and_state() {
        let mut rng=tide::rng::SplitMix64(73021);
        for trial in 0..4096 {
            let phase=trial%PHASES;
            let n=1+rng.below(LANES as u32) as usize;
            let mut ids=Vec::new();
            for i in 0..n {
                let id=if i%7==6{DENSE_IDS+rng.below(1024)*4+phase as u32}
                    else{rng.below(256)*256+rng.below(64)*4+phase as u32};
                ids.push(id);
            }
            let mut expected_known=Membership::new(WordLayout::Dense);
            let mut actual_known=Membership::new(WordLayout::Dense);
            let mut expected_next=Membership::new(WordLayout::Dense);
            let mut actual_next=Membership::new(WordLayout::Dense);
            for &id in &ids {
                if rng.below(2)==0{expected_known.insert(id);actual_known.insert(id);}
                if rng.below(4)==0{expected_next.insert(id);actual_next.insert(id);}
            }
            let outer=if trial%4==0{all_lanes(n)}else{all_lanes(n)&rng.below(65536) as u16};
            let due=trial%2==0;
            let entry=if due{outer&rng.below(65536) as u16}else{outer};
            let self_id=if trial%3==0{ids[rng.below(n as u32) as usize]}else{u32::MAX};
            let expected=lane_membership(&ids,self_id,outer,entry,due,
                &mut expected_known,&mut expected_next);
            let actual=dense_mask_membership(&ids,self_id,outer,entry,due,
                &mut actual_known,&mut actual_next);
            assert_eq!(actual,expected);
            assert_eq!(actual_known.bits,expected_known.bits);
            assert_eq!(actual_known.active_words,expected_known.active_words);
            assert_eq!(actual_known.sparse,expected_known.sparse);
            assert_eq!(actual_next.bits,expected_next.bits);
            assert_eq!(actual_next.active_words,expected_next.active_words);
            assert_eq!(actual_next.sparse,expected_next.sparse);
        }
    }

    #[cfg(target_arch = "x86_64")]
    #[test]
    fn bmi2_membership_matches_lane_reference() {
        if MembershipMode::select("word").is_none() { return; }
        let mut rng = tide::rng::SplitMix64(63);
        for phase in 0..PHASES {
            for _ in 0..5000 {
                // Sparse, ordered lane identities in one word, with holes.
                let word = rng.below(256) as usize;
                let mut slots = HashSet::new();
                while slots.len() < LANES { slots.insert(rng.below(64)); }
                let mut ids: Vec<_> = slots.into_iter()
                    .map(|slot| (word*256 + slot as usize*4 + phase) as u32).collect();
                ids.sort_unstable();
                let block = WordBlock::from_ids(&ids);
                assert_eq!(block.word,word);
                assert_eq!(block.bits.count_ones(),LANES as u32);
                let mut a = Membership::default();
                let mut b = Membership::default();
                for &id in &ids {
                    if rng.below(2) == 0 { a.insert(id); b.insert(id); }
                }
                let mut an = Membership::default();
                let mut bn = Membership::default();
                let self_id = ids[rng.below(LANES as u32) as usize];
                let outer = rng.below(65536) as u16;
                let entry = outer & rng.below(65536) as u16;
                let due = rng.below(2) == 0;
                let entry = if due { entry } else { outer };
                let expected = lane_membership(&ids,self_id,outer,entry,due,&mut a,&mut an);
                let actual = unsafe { word_membership(block,self_id,phase,outer,entry,due,&mut b,&mut bn) };
                assert_eq!(actual,expected);
                assert_eq!(a.word(word),b.word(word));
                assert_eq!(an.word(word),bn.word(word));
            }
        }
        let mut invalid: Vec<u32> = (0..16).map(|i| i*4).collect();
        invalid.swap(0,1);
        assert_eq!(WordBlock::from_ids(&invalid).bits,0);
        invalid.sort_unstable(); invalid[15] = DENSE_IDS;
        assert_eq!(WordBlock::from_ids(&invalid).bits,0);
    }

    #[cfg(target_arch="x86_64")]
    #[test]
    fn fast_word_matches_original_for_dense_partial_and_self_masks() {
        if MembershipMode::select("word").is_none(){return;}
        let mut rng=tide::rng::SplitMix64(964);
        for n in 8..=LANES {
            let full=all_lanes(n);
            for trial in 0..2048 {
                let phase=trial%PHASES;
                let word=rng.below(256) as usize;
                let mut slots=HashSet::new();
                while slots.len()<n{slots.insert(rng.below(64));}
                let mut ids:Vec<_>=slots.into_iter().map(|s|(word*256+s as usize*4+phase) as u32).collect();
                ids.sort_unstable();
                let bits=ids.iter().fold(0u64,|bits,&id|bits|Membership::dense_location(id).1);
                let block=WordBlock{word,bits};
                let mut a=Membership::new(WordLayout::Dense);
                let mut b=Membership::new(WordLayout::Dense);
                let mut an=Membership::new(WordLayout::Dense);
                let mut bn=Membership::new(WordLayout::Dense);
                for &id in &ids {
                    if trial%4==0||trial%4>1&&rng.below(2)==0 {a.insert(id);b.insert(id);}
                }
                let self_id=if trial%3==0{DENSE_IDS+1}else{ids[rng.below(n as u32) as usize]};
                let outer=match trial%4{0=>full,1=>0,_=>full&rng.below(65536) as u16};
                let due=trial%2==0;
                let entry=if !due||trial%3==0{outer}else if trial%3==1{0}
                    else{outer&rng.below(65536) as u16};
                let expected=unsafe{word_membership(block,self_id,phase,outer,entry,due,&mut a,&mut an)};
                let actual=unsafe{word_membership_fast(block,n,self_id,phase,outer,entry,due,&mut b,&mut bn)};
                assert_eq!(actual,expected);
                assert_eq!(a.word(word),b.word(word));
                assert_eq!(an.word(word),bn.word(word));
            }
        }
    }

    #[test]
    fn word_run_metadata_respects_cells_words_and_identity_order() {
        let ids:Vec<u32>=(0..40).map(|i|i*4+1).chain([DENSE_IDS+1,5,9,13]).collect();
        let keys:Vec<u32>=(0..ids.len()).map(|i|if i<20 {400}else{401}).collect();
        let mut runs=Vec::new();WordRun::rebuild(&mut runs,&ids,&keys);
        for (i,r) in runs.iter().enumerate() {
            assert!((1..=16).contains(&r.fallback));
            if r.len>0 {
                let end=i+r.len as usize;
                assert!(end<=ids.len());
                let mut bits=0;
                for j in i..end {
                    let (word,bit)=Membership::dense_location(ids[j]);
                    assert_eq!(word,r.word as usize);assert_eq!(keys[j],keys[i]);
                    if j>i {assert!(ids[j]>ids[j-1]);}
                    bits|=bit;
                }
                assert_eq!(bits,r.bits);
            }
        }
    }

    #[test]
    fn packed_record_roundtrip_and_order() {
        for key in [0,399,400,639999,(1<<20)-1] {
            for id in [1,65535,(1<<24)-1] {
                for slot in [0,100000,(1<<20)-1] {
                    let r=CompactRecord{key,id,slot};
                    let got=unpack_record(pack_record(r).unwrap());
                    assert_eq!((got.key,got.id,got.slot),(key,id,slot));
                }
            }
        }
        assert!(pack_record(CompactRecord{key:0,id:1<<24,slot:0}).is_none());
        assert!(pack_record(CompactRecord{key:0,id:1,slot:1<<20}).is_none());
        let mut rng=tide::rng::SplitMix64(87);
        let mut values:Vec<_>=(0..10000).map(|slot|CompactRecord{
            key:rng.below(640000),id:rng.below(1<<24),slot}).collect();
        let mut words:Vec<_>=values.iter().copied().map(|r|pack_record(r).unwrap()).collect();
        values.sort_unstable_by_key(|r|(r.key,r.id,r.slot));words.sort_unstable();
        for (r,w) in values.iter().zip(words) {
            let a=unpack_record(w);assert_eq!((a.key,a.id,a.slot),(r.key,r.id,r.slot));
        }
    }

    #[test]
    fn radix_preserves_records_and_orders_all_keys() {
        let mut scratch = Vec::new();
        for n in [0, 1, 2, 16, 1000, 16384] {
            for crowded in [false,true] {
                let mut records = random_records(n,crowded);
                if n >= 2 { records[0].key = 639999; records[1].key = 0; }
                let mut expected = records.clone();
                expected.sort_by_key(|p| p.key); // stable tie order
                radix_sort(&mut records, &mut scratch);
                for (a,b) in records.iter().zip(&expected) {
                    assert_eq!((a.key,a.slot,a.id,a.x.to_bits(),a.y.to_bits(),a.flags),
                        (b.key,b.slot,b.id,b.x.to_bits(),b.y.to_bits(),b.flags));
                }
                assert_eq!(records.len(), expected.len());
            }
        }
    }

    #[test]
    fn parallel_counting_pass_preserves_stable_chunk_order_and_constant_digit() {
        let pool=rayon::ThreadPoolBuilder::new().num_threads(4).build().unwrap();
        pool.install(||{
            let mut hist=Vec::new();let mut ends=[0usize;16];
            for n in [0,1,17,1023,4097]{
                for chunk in [1,7,128,1024]{
                    for constant in [false,true]{
                        let input:Vec<_>=(0..n).map(|i|(if constant{7}else{(i*37+i/7)%16},i)).collect();
                        let mut output=vec![(usize::MAX,usize::MAX);n];
                        let changed=parallel_counting_pass(&input,&mut output,&mut hist,&mut ends,chunk,|r|r.0);
                        let mut expected=input.clone();expected.sort_by_key(|r|r.0);
                        if changed{assert_eq!(output,expected);}
                        else{assert!(output.iter().all(|&r|r==(usize::MAX,usize::MAX)));assert_eq!(input,expected);}
                        for d in 0..16{assert_eq!(ends[d],input.iter().filter(|r|r.0<=d).count());}
                    }
                }
            }
        });
    }

    #[test]
    fn parallel_spatial_sorts_match_stable_reference_across_workers() {
        for workers in [1,2,4,8]{
            let pool=rayon::ThreadPoolBuilder::new().num_threads(workers).build().unwrap();
            pool.install(||{
                let mut parallel=ParallelSortScratch{radix:Vec::new(),rows:Vec::new(),min:1};
                let mut scratch=Vec::new();
                for n in [0,1,1023,1025,4097,16384]{
                    for mode in 0..7{
                        let mut initial=random_records(n,mode==0);
                        for (i,r) in initial.iter_mut().enumerate(){
                            r.key=match mode{
                                1=>((i*7919%625) as u32)<<10|7,
                                2=>300*1024+(i*7919%1024) as u32,
                                3=>639999,
                                4=>400*200+(i*37%400) as u32,
                                5=>if i%19==0{0}else{639999-(i%400) as u32},
                                _=>r.key,
                            };
                        }
                        let mut expected=initial.clone();expected.sort_by_key(|r|r.key);
                        for hierarchical in [false,true]{
                            let mut records=initial.clone();
                            if hierarchical{parallel.hierarchical(&mut records,&mut scratch,|r|r.key);}
                            else{parallel.radix(&mut records,&mut scratch,|r|r.key);}
                            assert_eq!(records.len(),expected.len());
                            for (a,b) in records.iter().zip(&expected){
                                assert_eq!((a.key,a.slot,a.id,a.x.to_bits(),a.y.to_bits(),a.flags),
                                    (b.key,b.slot,b.id,b.x.to_bits(),b.y.to_bits(),b.flags));
                            }
                        }
                    }
                }
            });
        }
    }

    #[test]
    fn hierarchical_sort_is_stable_across_sparse_dense_and_sorted_rows() {
        let mut scratch=Vec::new();
        for n in [0,1,2,15,16,17,500,16384] {
            for mode in 0..6 {
                let mut records=random_records(n,mode==0);
                for (i,r) in records.iter_mut().enumerate() {
                    r.key=match mode {
                        1=>((i*37)%400) as u32+400*17,
                        2=>639999,
                        3=>((i%1600)*400+(i*17)%400) as u32,
                        4=>((n-i)%640000) as u32,
                        _=>r.key,
                    };
                }
                if mode==5{records.sort_by_key(|r|r.key);}
                let mut expected=records.clone();expected.sort_by_key(|r|r.key);
                hierarchical_sort(&mut records,&mut scratch,|r|r.key);
                for (a,b) in records.iter().zip(&expected) {
                    assert_eq!((a.key,a.slot,a.id,a.x.to_bits(),a.y.to_bits(),a.flags),
                        (b.key,b.slot,b.id,b.x.to_bits(),b.y.to_bits(),b.flags));
                }
                assert_eq!(records.len(),expected.len());
            }
        }
    }

    #[test]
    fn ranked_membership_uses_exact_bitmap_rank_and_preserves_insertion_order(){
        for layout in [WordLayout::Ranked,WordLayout::RankedAdaptive]{
            let mut set=Membership::new(layout);
            let mut reference=Membership::new(WordLayout::Dense);
            assert!(set.bits.is_empty()&&set.directory.is_none());
            for (i,word) in (0..DENSE_WORDS).map(|i|(255+i*73)%DENSE_WORDS).enumerate(){
                let bits=(1u64<<(i%64))|1;
                assert_eq!(set.insert_word(word,bits),reference.insert_word(word,bits));
                assert_eq!(set.insert_word(word,bits),0);
                if i%7==0{assert_eq!(set.insert_word(word,u64::MAX),reference.insert_word(word,u64::MAX));}
                for w in 0..DENSE_WORDS{assert_eq!(set.word(w),reference.word(w));}
                assert_eq!(set.active_words,reference.active_words);
                assert!(set.directory.is_none());
                if matches!(set.layout,WordLayout::Ranked|WordLayout::RankedAdaptive){
                    assert_eq!(set.bits.len(),RANK_WORDS+i+1);
                    assert_eq!(set.bits[..RANK_WORDS].iter().map(|b|b.count_ones()).sum::<u32>() as usize,i+1);
                    let mut index=RANK_WORDS;
                    for w in 0..DENSE_WORDS{
                        let value=reference.word(w);
                        if value!=0{assert_eq!(set.bits[index],value);index+=1;}
                    }
                    assert_eq!(index,set.bits.len());
                }else{
                    assert_eq!(layout,WordLayout::RankedAdaptive);
                    assert!(i>=ADAPTIVE_WORDS);
                    assert_eq!(set.bits.len(),DENSE_WORDS);
                }
            }
            assert_eq!(set.layout,if layout==WordLayout::RankedAdaptive{WordLayout::Dense}else{layout});
            let mut next=Membership::new(WordLayout::Ranked);
            for w in (0..DENSE_WORDS).rev().step_by(5){next.insert_word(w,0x5555555555555555);}
            let (mut a,mut b)=(Vec::new(),Vec::new());
            set.departures_with(&next,3,&mut a,true);
            reference.departures_with(&next,3,&mut b,false);
            assert_eq!(a,b);
            let capacity=set.bits.capacity();
            set.clear();reference.clear();
            assert_eq!(set.bits.capacity(),capacity);
            for word in 0..DENSE_WORDS{assert_eq!(set.word(word),0);}
            for word in [255,0,63,64,127,128,191,192]{
                assert_eq!(set.insert_word(word,7),reference.insert_word(word,7));
            }
            assert_eq!(set.active_words,reference.active_words);
            for word in 0..DENSE_WORDS{assert_eq!(set.word(word),reference.word(word));}
        }
    }

    #[test]
    fn tagged_membership_invalidates_stale_words_across_generation_wrap(){
        let mut set=Membership::new(WordLayout::Tagged);
        let mut reference=Membership::new(WordLayout::Dense);
        let mut rng=tide::rng::SplitMix64(9207);
        for tick in 0..1024usize{
            // Many generations and both low/high words; ensure a word
            // from before wrap cannot be resurrected when not inserted.
            let words=[0,255,(tick*73)%256,(tick*31+17)%256];
            for &word in &words{
                let bits=1u64<<rng.below(64);
                assert_eq!(set.insert_word(word,bits),reference.insert_word(word,bits));
                assert_eq!(set.insert_word(word,bits|1),reference.insert_word(word,bits|1));
            }
            assert_eq!(set.active_words,reference.active_words);
            for word in 0..DENSE_WORDS{assert_eq!(set.word(word),reference.word(word));}
            let old=set.bits.clone();
            set.clear();reference.clear();
            assert_eq!(set.bits,old); // no payload zeroing even on tag wrap
            for word in 0..DENSE_WORDS{assert_eq!(set.word(word),0);}
            assert!((1..=255).contains(&set.first_word));
            if tick%7==0{let gen=set.first_word;set.clear();assert_eq!(gen,set.first_word);}
        }
    }

    #[test]
    fn adaptive_dense_clear_and_equal_departures_match_reference(){
        for span in [1usize,16,32,DENSE_WORDS]{
            for stride in [1usize,2,7]{
                let mut old=Membership::new(WordLayout::Dense);
                let mut next=Membership::new(WordLayout::Dense);
                for w in (0..span).rev().step_by(stride){old.insert_word(w,0x1001);}
                for w in (0..span).rev().step_by(stride){next.insert_word(w,0x1001);}
                old.insert(DENSE_IDS+1);next.insert(DENSE_IDS+2);
                for phase in 0..PHASES{
                    let mut want=vec![123];let mut actual=want.clone();
                    old.departures_with(&next,phase,&mut want,false);
                    old.departures_equal(&next,phase,&mut actual);
                    assert_eq!(actual,want);
                }
                // A changed word must take the ordered reference path.
                old.insert_word(span-1,0x80);
                next.insert_word(span-1,0x40);
                let mut want=Vec::new();let mut actual=Vec::new();
                old.departures_with(&next,0,&mut want,false);
                old.departures_equal(&next,0,&mut actual);
                assert_eq!(actual,want);
                old.clear_with(true);next.clear_with(false);
                assert!(old.bits.iter().all(|&w|w==0));
                assert!(next.bits.iter().all(|&w|w==0));
                assert!(old.active_words.is_empty()&&old.sparse.is_empty());
                assert!(next.active_words.is_empty()&&next.sparse.is_empty());
                assert_eq!(old.insert_word(span-1,0x80),0x80);
            }
        }
    }

    #[test]
    fn direct_departures_match_original_order_for_every_pair_of_layouts(){
        let layouts=[WordLayout::Dense,WordLayout::Indexed,WordLayout::Adaptive,WordLayout::Window,WordLayout::Tagged,WordLayout::Ranked,WordLayout::RankedAdaptive];
        let mut rng=tide::rng::SplitMix64(7169);
        for old_layout in layouts{
            for next_layout in layouts{
                let mut old=Membership::new(old_layout);
                let mut next=Membership::new(next_layout);
                let mut a=Vec::new();let mut b=Vec::new();
                for trial in 0..300{
                    old.clear();next.clear();
                    let phase=trial%PHASES;
                    let count=if trial%11==0{DENSE_WORDS}else{rng.below(40) as usize};
                    for i in 0..count{
                        let w=if count==DENSE_WORDS{(i*73+trial)%DENSE_WORDS}else{rng.below(DENSE_WORDS as u32) as usize};
                        let bits=(1u64<<rng.below(64))|(1u64<<rng.below(64));
                        old.insert_word(w,bits);
                        if i%3!=0{next.insert_word(w,bits&!(1u64<<rng.below(64)));}
                        if i%5==0{next.insert_word(w,1u64<<rng.below(64));}
                    }
                    for i in 0..17u32{
                        let id=DENSE_IDS+i*4+phase as u32;
                        if i%3!=0{old.insert(id);}
                        if i%4!=0{next.insert(id);}
                    }
                    a.clear();b.clear();
                    // Compare on the same hash sets: identical sparse
                    // iteration order, not independently randomized sets.
                    old.departures_with(&next,phase,&mut a,false);
                    old.departures_with(&next,phase,&mut b,true);
                    assert_eq!(a,b,"trial={trial}");
                    std::mem::swap(&mut old,&mut next);
                }
            }
        }
    }

    #[test]
    fn row_local_word_runs_match_flat_clipped_spans_after_dirty_updates(){
        let mut rng=tide::rng::SplitMix64(714);
        let mut data=Vec::<(u32,u32)>::new();
        let mut local=RowWordRuns::default();
        let mut changes=RowChanges::default();
        let mut flat=Vec::new();
        for tick in 0..160 {
            changes.clear();
            if tick==0{
                // Dense ascending runs, isolated/sparse IDs, row edges,
                // gaps and equal-column groups, including phase changes.
                for row in [0usize,1,2,399,400,401,800,1199,1599]{
                    let phase=(row/SIDE) as u32;
                    for i in 0..128u32{
                        let id=if i%23==0{DENSE_IDS+i*4+phase}else{i*4+phase};
                        let key=(row*SIDE) as u32+if i<64{0}else if i<112{17}else{399};
                        data.push((key,id));
                    }
                }
            }else{
                for _ in 0..1+rng.below(12){
                    if data.is_empty(){break;}
                    let i=rng.below(data.len() as u32) as usize;
                    let (key,id)=data.swap_remove(i);changes.mark(key,-1);
                    if rng.below(4)!=0{
                        let row=key as usize/SIDE;
                        let dest=(row/SIDE)*SIDE+(row%SIDE+1+rng.below(3) as usize)%SIDE;
                        let next=(dest*SIDE) as u32+rng.below(SIDE as u32);
                        data.push((next,id));changes.mark(next,1);
                    }
                }
                let row=rng.below(GRID_ROWS as u32) as usize;
                let key=(row*SIDE) as u32+rng.below(SIDE as u32);
                let id=DENSE_IDS+10000+tick*4+(row/SIDE) as u32;
                data.push((key,id));changes.mark(key,1);
            }
            data.sort_unstable();
            let keys:Vec<_>=data.iter().map(|r|r.0).collect();
            let ids:Vec<_>=data.iter().map(|r|r.1).collect();
            let prefixes:Vec<_>=(0..=GRID_ROWS).map(|row|keys.partition_point(|&k|k<(row*SIDE) as u32)).collect();
            WordRun::rebuild(&mut flat,&ids,&keys);
            let rebuilt=local.rebuild(&ids,&keys,&prefixes,(tick!=0).then_some(&changes));
            assert_eq!(rebuilt,if tick==0{GRID_ROWS}else{changes.rows().count()});
            for (row,pair) in prefixes.windows(2).enumerate(){
                let (a,b)=(pair[0],pair[1]);
                assert_eq!(local.rows[row].len(),b-a);
                for base in a..b {
                    let old=flat[base];let new=local.at(row,base-a);
                    assert_eq!((old.word,old.bits,old.len),(new.word,new.bits,new.len));
                    // Every possible clipped width (at most LANES)
                    // covers every candidate span including splits.
                    for remaining in 1..=(b-base).min(LANES){
                        let block=|r:WordRun|{
                            let grouped=r.len as usize>=WORD_RUN_MIN&&r.len as usize<=remaining;
                            let width=if grouped{r.len as usize}else{r.fallback as usize};
                            (grouped,width.min(remaining))
                        };
                        assert_eq!(block(old),block(new),"tick={tick} row={row} base={base}");
                    }
                }
            }
        }
    }

    #[test]
    fn sparse_record_merge_matches_reference_sort_and_retained_first_ties(){
        let mut rng=tide::rng::SplitMix64(0x9358);
        for trial in 0..512{
            let mut retained=Vec::new();
            let mut moved=Vec::new();
            for slot in 0..4096usize{
                let id=rng.below(512);
                let key=if trial%4==0{7}else{rng.below(512)};
                let row=CompactRecord{key,id,slot};
                if slot%97==trial%97{moved.push(row);}else{retained.push(row);}
            }
            // Stable per-source order also exercises synthetic equal
            // key/id ties, although live stable identities are unique.
            retained.sort_by_key(|r|r.order());
            moved.sort_by_key(|r|r.order());
            let mut expected=retained.clone();
            expected.extend_from_slice(&moved);
            expected.sort_by_key(|r|r.order());
            let mut actual=Vec::new();
            IncrementalScratch::merge_sparse(&mut actual,&retained,&moved);
            assert_eq!(actual.iter().map(|r|(r.key,r.id,r.slot)).collect::<Vec<_>>(),
                       expected.iter().map(|r|(r.key,r.id,r.slot)).collect::<Vec<_>>());
        }
    }

    #[test]
    fn journal_prefix_deltas_and_persistent_row_ranges_match_full_rebuild(){
        fn prefixes(keys:&[u32])->Vec<usize>{
            (0..=GRID_ROWS).map(|row|keys.partition_point(|&key|key<(row*SIDE) as u32)).collect()
        }
        let mut rng=tide::rng::SplitMix64(917);
        let mut keys:Vec<u32>=(0..1800).map(|_|rng.below((GRID_ROWS*SIDE) as u32)).collect();
        keys.sort_unstable();
        let mut rows=prefixes(&keys);
        let mut lookup=PersistentLookup::default();
        lookup.rebuild(&keys,&rows);
        let mut changes=RowChanges::default();
        for tick in 0..500{
            changes.clear();
            let count=1+rng.below(12);
            for i in 0..count{
                if !keys.is_empty()&&i%3!=1{
                    let index=rng.below(keys.len() as u32) as usize;
                    let old=keys.swap_remove(index);changes.mark(old,-1);
                    if i%3==0{
                        let new=if tick%2==0{old/SIDE as u32*SIDE as u32+rng.below(SIDE as u32)}
                            else{rng.below((GRID_ROWS*SIDE) as u32)};
                        keys.push(new);changes.mark(new,1);
                    }
                }else{
                    let new=if tick%7==0{(GRID_ROWS*SIDE-1) as u32}else{rng.below((GRID_ROWS*SIDE) as u32)};
                    keys.push(new);changes.mark(new,1);
                }
            }
            keys.sort_unstable();
            let expected=prefixes(&keys);
            changes.apply(&mut rows,keys.len());
            assert_eq!(rows,expected);
            let count=changes.rows().count();
            assert_eq!(lookup.rebuild_changed(&keys,&rows,&changes),count);
            let mut full=PersistentLookup::default();full.rebuild(&keys,&rows);
            assert_eq!(lookup.next_nonempty,full.next_nonempty);
            for row in 0..GRID_ROWS{
                for (lo,hi) in [(0,399),(63,64),(127,128),(255,399),(399,399)]{
                    assert_eq!(lookup.range(&rows,row,lo,hi),binary_range(&keys,&rows,row,lo,hi));
                }
            }
        }
    }

    #[test]
    fn persistent_rows_reuse_relative_offsets_after_other_rows_shift() {
        let mut lookup=PersistentLookup::default();
        let mut keys=Vec::new();let mut rows=Vec::new();
        let base=1200u32*400;
        for (i,mut next) in [
            vec![1,1,base+63,base+63,base+399,639999],
            vec![1,1,1,base+63,base+63,base+399,639999],
            vec![1,1,1,base+63,base+63,base+399,639999],
            vec![1,1,1,base+64,base+64,base+399,639999],
            vec![base+64,base+64,base+399,639999],
            vec![],
        ].into_iter().enumerate() {
            lookup.capture(&mut keys,&mut rows);
            std::mem::swap(&mut keys,&mut next);
            rows.clear();
            rows.extend((0..=PHASES*SIDE).map(|r|keys.partition_point(|&k|k<(r*SIDE) as u32)));
            let rebuilt=lookup.rebuild(&keys,&rows);
            assert_eq!(rebuilt,[PHASES*SIDE,1,0,1,1,2][i]);
            for row in 0..PHASES*SIDE {
                for (lo,hi) in [(0,0),(63,64),(64,64),(399,399),(0,399),(1,398)] {
                    assert_eq!(lookup.range(&rows,row,lo,hi),binary_range(&keys,&rows,row,lo,hi));
                }
                let expected=(row..PHASES*SIDE).find(|&r|rows[r]!=rows[r+1]).unwrap_or(PHASES*SIDE);
                assert_eq!(lookup.next_nonempty[row] as usize,expected);
            }
        }
    }

    #[test]
    fn fused_radix_matches_stable_reference_and_constant_digit_cases() {
        let mut scratch=Vec::new();
        for n in [0,1,2,17,4096,16384] {
            for mode in 0..5 {
                let mut records=random_records(n,mode==0);
                for (i,r) in records.iter_mut().enumerate() {
                    r.key=match mode {
                        1=>((i*7919%625) as u32)<<10 | 7, // constant low
                        2=>300*1024+(i*7919%1024) as u32, // constant high
                        3=>17, // both constant
                        _=>r.key,
                    };
                }
                let mut reference=records.clone();reference.sort_by_key(|r|r.key);
                radix_sort_fused(&mut records,&mut scratch,|r|r.key);
                assert_eq!(records.len(),reference.len());
                for (a,b) in records.iter().zip(reference) {
                    assert_eq!((a.key,a.id,a.slot,a.x.to_bits(),a.y.to_bits(),a.flags),
                               (b.key,b.id,b.slot,b.x.to_bits(),b.y.to_bits(),b.flags));
                }
            }
        }
    }

    #[test]
    #[ignore = "microbenchmark; run with --ignored --nocapture"]
    fn benchmark_grid_sort() {
        use std::{hint::black_box,time::Instant};
        for n in [2000, 10000, 20000, 50000] {
            for crowded in [false, true] {
                let initial = random_records(n,crowded);
                let mut records = initial.clone();
                let mut scratch = initial.clone();
                for radix in [false,true,true,false] {
                    let start = Instant::now();
                    for _ in 0..100 {
                        records.copy_from_slice(&initial);
                        if radix { radix_sort(&mut records, &mut scratch); }
                        else { records.par_sort_unstable_by_key(|p| p.key); }
                        black_box(&records);
                    }
                    assert!(records.windows(2).all(|w| w[0].key <= w[1].key));
                    eprintln!("grid_sort radix={radix} crowded={crowded} n={n} us/rebuild={:.2}",
                        start.elapsed().as_secs_f64()*1e6/100.);
                }
            }
        }
    }

    #[test]
    fn indexed_membership_promotes_and_clears_without_losing_identity() {
        for layout in [WordLayout::Dense,WordLayout::Indexed,WordLayout::Adaptive,WordLayout::Window,WordLayout::Tagged,WordLayout::Ranked,WordLayout::RankedAdaptive] {
            let mut set=Membership::new(layout);
            let mut control=Membership::new(WordLayout::Dense);
            let mut rng=tide::rng::SplitMix64(734);
            for tick in 0..12 {
                set.clear();control.clear();
                let count=if tick<3 {3}else if tick<6 {48}else{256};
                // A permutation exercises a full byte directory, then
                // promotion and clearing, with non-monotonic word order.
                for i in 0..count {
                    let w=(i*73+tick*31)%DENSE_WORDS;
                    let bits=1u64<<rng.below(64);
                    assert_eq!(set.insert_word(w,bits),control.insert_word(w,bits));
                    assert_eq!(set.insert_word(w,bits),0);
                    if i%7==0 {
                        assert_eq!(set.insert_word(w,u64::MAX),control.insert_word(w,u64::MAX));
                    }
                }
                for w in 0..DENSE_WORDS {assert_eq!(set.word(w),control.word(w));}
                assert_eq!(set.active_words,control.active_words);
                let mut next=Membership::new(layout);
                for w in (0..DENSE_WORDS).step_by(3){next.insert_word(w,0xffff);}
                let (mut a,mut b)=(Vec::new(),Vec::new());
                set.departures(&next,2,&mut a);control.departures(&next,2,&mut b);
                assert_eq!(a,b);
                assert_eq!(set.insert(DENSE_IDS+2),control.insert(DENSE_IDS+2));
                assert!(set.contains(DENSE_IDS+2));
            }
            set.clear();
            for w in 0..DENSE_WORDS {assert_eq!(set.word(w),0);}
            assert!(!set.contains(DENSE_IDS+2));
        }
    }

    #[test]
    fn phase_membership_matches_sets_and_departures() {
        let mut rng = tide::rng::SplitMix64(17);
        for phase in 0..PHASES {
            let mut old = Membership::default();
            let mut next = Membership::default();
            let mut reference = HashSet::new();
            for tick in 0..100 {
                next.clear();
                let mut expected = HashSet::new();
                for _ in 0..1000 {
                    let local = match rng.below(4) {
                        0 => rng.below(100),
                        1 => DENSE_IDS / 4 - 64 + rng.below(128),
                        2 => rng.below(DENSE_IDS / 4),
                        _ => (u32::MAX / 4) - rng.below(100),
                    };
                    let id = local * PHASES as u32 + phase as u32;
                    assert_eq!(old.contains(id), reference.contains(&id));
                    assert_eq!(next.insert(id), expected.insert(id));
                }
                let mut left = Vec::new();
                old.departures(&next, phase, &mut left);
                let actual: HashSet<_> = left.iter().copied().collect();
                assert_eq!(actual.len(), left.len(), "duplicate departures");
                assert_eq!(actual, reference.difference(&expected).copied().collect(),
                    "phase={phase}, tick={tick}");
                std::mem::swap(&mut old, &mut next);
                reference = expected;
                let header=if matches!(old.layout,WordLayout::Ranked|WordLayout::RankedAdaptive){RANK_WORDS}else{0};
                assert!(old.bits.len() <= DENSE_WORDS+header);
                assert!(old.active_words.len() <= old.bits.len());
            }
        }
    }

    #[test]
    fn cell_prefix_ranges_match_binary_search() {
        let mut rng = tide::rng::SplitMix64(23);
        let mut lookup = CellLookup::default();
        let mut bitmap=BitmapLookup::default();
        for n in [0, 1, 500, 16384] {
            for crowded in [false, true] {
                let mut records = random_records(n, crowded);
                if n >= 2 { records[0].key = 0; records[1].key = 639999; }
                records.sort_by_key(|p| p.key);
                let keys: Vec<_> = records.iter().map(|p| p.key).collect();
                let rows: Vec<_> = (0..=PHASES * SIDE)
                    .map(|row| keys.partition_point(|&k| k < (row * SIDE) as u32)).collect();
                lookup.rebuild(&keys, &rows);
                bitmap.rebuild(&keys,&rows);
                assert!(bitmap.offsets.len()<=keys.len()+PHASES*SIDE);
                for phase in 0..PHASES {
                    for (lo,hi) in [(0,399),(0,0),(399,399),(63,64),(123,153)] {
                        let start=phase*SIDE+lo;let end=phase*SIDE+hi+1;
                        let got:Vec<_>=ScanRows{next:start,end,occupied:Some(&bitmap.next_nonempty)}.collect();
                        let want:Vec<_>=(start..end).filter(|&r|rows[r]!=rows[r+1]).collect();
                        assert_eq!(got,want);
                    }
                }
                assert!(lookup.offsets.len() <= PHASES * SIDE * (SIDE + 1));
                for row in 0..PHASES * SIDE {
                    for (lo, hi) in [(0,0), (399,399), (0,399), (199,200), (49,50)] {
                        assert_eq!(lookup.range(&rows,row,lo,hi),
                            binary_range(&keys,&rows,row,lo,hi));
                        assert_eq!(bitmap.range(row,lo,hi),binary_range(&keys,&rows,row,lo,hi));
                    }
                    for _ in 0..40 {
                        let a = rng.below(SIDE as u32) as usize;
                        let b = rng.below(SIDE as u32) as usize;
                        let (lo,hi) = (a.min(b),a.max(b));
                        assert_eq!(lookup.range(&rows,row,lo,hi),
                            binary_range(&keys,&rows,row,lo,hi),
                            "n={n} crowded={crowded} row={row} lo={lo} hi={hi}");
                        assert_eq!(bitmap.range(row,lo,hi),binary_range(&keys,&rows,row,lo,hi));
                    }
                }
            }
        }
    }
}
