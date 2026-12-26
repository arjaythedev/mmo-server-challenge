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

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn distance_certificates_have_zero_sources_and_conservative_neighbor_steps(){
        for (field,bit) in [FISH,SHOP,HEAD,PORT].into_iter().enumerate(){
            let dist=&DISTANCES[field*N..(field+1)*N];
            for (i,&d) in dist.iter().enumerate(){
                assert_eq!(d==0,mask(i)&bit!=0);
                let x=i%SIDE;let y=i/SIDE%SIDE;
                if x+1<SIDE{assert!(d.abs_diff(dist[i+1])<=1);}
                if y+1<SIDE{
                    assert!(d.abs_diff(dist[i+SIDE])<=1);
                    if x>0{assert!(d.abs_diff(dist[i+SIDE-1])<=1);}
                    if x+1<SIDE{assert!(d.abs_diff(dist[i+SIDE+1])<=1);}
                }
            }
        }
    }
    #[test]
    fn masks_include_catalog_boundary_samples(){
        // Direct catalog witnesses, independent of the runtime gate setting.
        let town:serde_json::Value=serde_json::from_str(include_str!("../../../web/starter-town.json")).unwrap();
        let islands:serde_json::Value=serde_json::from_str(include_str!("../../../web/central-islands.json")).unwrap();
        let point=|v:&serde_json::Value|(v[0].as_i64().unwrap() as f32,v[1].as_i64().unwrap() as f32);
        let circle=|x:f32,y:f32,l:u8,bit:u16,r:f32|{
            let (x,y)=((x+0.5)*25.,(y+0.5)*25.);
            for a in 0..360{
                let t=(a as f32).to_radians();
                for radius in [0.,r,r-0.001]{
                    let i=cell(x+radius*t.cos(),y+radius*t.sin(),l).unwrap();
                    assert_ne!(mask(i)&bit,0);
                }
            }
        };
        let rectangle=|x:f32,y:f32,l:u8|{
            for dx in [0.,0.001,12.5,24.999,25.]{
                for dy in [0.,0.001,12.5,24.999,25.]{
                    if let Some(i)=cell(x*25.+dx,y*25.+dy,l){assert_ne!(mask(i)&FISH,0);}
                }
            }
        };
        for s in town["settlements"].as_array().unwrap(){
            for (key,bit,r) in [("head",HEAD,44.),("market",SHOP,39.),("captain",PORT,26.)]{
                let (x,y)=point(&s[key]);circle(x,y,0,bit,r);
            }
        }
        for s in town["extraMarkets"].as_array().unwrap(){let(x,y)=point(s);circle(x,y,0,SHOP,39.);}
        for s in town["shoreFishing"].as_array().unwrap(){let(x,y)=point(s);rectangle(x,y,0);}
        for s in town["docks"].as_array().unwrap(){
            if s["fish"].as_bool().unwrap(){
                let y=s["row"].as_i64().unwrap() as f32;
                for x in s["start"].as_i64().unwrap()..=s["end"].as_i64().unwrap(){rectangle(x as f32,y,0);}
            }
        }
        for s in islands.as_array().unwrap(){
            let (x,y,e)=(s["cx"].as_i64().unwrap() as f32,s["cy"].as_i64().unwrap() as f32,s["edge"].as_i64().unwrap() as i32);
            circle(x+6.,y-2.,3,SHOP,39.);
            circle(x+e as f32+3.,y,3,PORT,26.);
            for d in 1..=5{rectangle(x+e as f32+d as f32,y,3);}
        }
        assert_eq!(earliest_ticks(10000.,0.,0,SHOP),0);
        assert_eq!(earliest_ticks(f32::NAN,0.,0,SHOP),0);
        assert!(earliest_ticks(5000.,5000.,0,SHOP)>0);
    }
}
