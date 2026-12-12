//! Static impossibility only, never authorization. Exact legacy predicates
//! remain the source of truth. This is not a terrain or account permission map.
use std::sync::OnceLock;
pub const FISH:u16=1;
pub const SHOP:u16=2;
pub const HEAD:u16=4;
pub const PORT:u16=8;
const SIDE:usize=400;
const N:usize=4*SIDE*SIDE;
static MASKS:&[u8;2*N]=include_bytes!(concat!(env!("OUT_DIR"),"/interaction_masks.bin"));
static DISTANCES:&[u8;4*N]=include_bytes!(concat!(env!("OUT_DIR"),"/interaction_distances.bin"));
fn enabled()->bool{
    static MODE:OnceLock<bool>=OnceLock::new();
    *MODE.get_or_init(||match std::env::var("TIDE_INTERACTION_MAP").as_deref().unwrap_or("off"){
        "off"=>false,"on"=>true,
        v=>panic!("unknown TIDE_INTERACTION_MAP={v}; use off or on"),
    })
}
#[inline]
fn cell(x:f32,y:f32,layer:u8)->Option<usize>{
    // Fallback at inclusive world maximum, nonfinite values, and unknown
    // layers; no optimization may turn these into a different rejection.
    if layer>=4||!(0.0..10000.0).contains(&x)||!(0.0..10000.0).contains(&y){return None;}
    // Widen first, to avoid rounded f32 division changing the cell.
    let col=(f64::from(x)/25.) as usize;let row=(f64::from(y)/25.) as usize;
    Some(layer as usize*SIDE*SIDE+row*SIDE+col)
}
#[inline]
fn mask(i:usize)->u16{u16::from_le_bytes([MASKS[2*i],MASKS[2*i+1]])}
#[inline]
pub fn may(x:f32,y:f32,layer:u8,bit:u16)->bool{
    !enabled()||cell(x,y,layer).is_none_or(|i|mask(i)&bit!=0)
}
// Conservative same-layer horizon in ticks, NOT a permission or a clock.
// Each cell label is at most the actual Chebyshev cell distance; the
// closest possible coordinate gap is (d-1)*25. Six units/axis/tick includes
// a margin above nominal five for finite f32 movement. Do not cache across
// layer changes, teleports, speed overrides or catalog changes.
// Existing gameplay is already event-driven; no new periodic wake is needed.
#[allow(dead_code)]
pub fn earliest_ticks(x:f32,y:f32,layer:u8,bit:u16)->u16{
    let Some(i)=cell(x,y,layer)else{return 0;};
    let field=match bit{FISH=>0,SHOP=>1,HEAD=>2,PORT=>3,_=>return 0};
    u16::from(DISTANCES[field*N+i].saturating_sub(1))*25/6
}
