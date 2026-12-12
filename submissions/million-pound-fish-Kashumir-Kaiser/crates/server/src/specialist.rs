//! Local service locations and alternative material recipes.
use serde::Deserialize;
use std::sync::OnceLock;
#[derive(Clone,Copy,Debug,PartialEq,Eq,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Kind{Rod,Bait,Forge,Medicine,Shipyard}
#[derive(Clone,Copy,Debug,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Service{Commission,Collect,Forge,Refine,Produce,BuySkiff,InstallSkiff}
#[derive(Debug,Deserialize)]
pub struct Site{pub id:u8,pub region:u8,pub kind:Kind,cell:[i32;2],pub layer:u8}
#[derive(Debug,Deserialize)]
pub struct Recipe{pub id:u8,pub item:u8,pub quantity:u8,pub coins:u64,pub materials:u32,pub rank:u8,pub kind:Kind}
#[derive(Deserialize)]
struct Rules{radius:f32,labor_percent:u64,sites:[Site;6],recipes:[Recipe;6]}
fn rules()->&'static Rules{
    static DATA:OnceLock<Rules>=OnceLock::new();
    DATA.get_or_init(||{
        let r:Rules=serde_json::from_str(include_str!("../../../web/specialists.json")).expect("specialist catalog");
        assert_eq!((r.radius,r.labor_percent),(36.,90));
        for(i,d)in r.sites.iter().enumerate(){assert_eq!(d.id,i as u8);assert_eq!(d.region,[0,0,1,2,3,4][i]);assert_eq!(d.layer,if i<2{0}else{3});assert_eq!(d.kind,[Kind::Rod,Kind::Bait,Kind::Forge,Kind::Medicine,Kind::Shipyard,Kind::Forge][i]);}
        for(i,d)in r.recipes.iter().enumerate(){assert_eq!((d.id,d.item,d.quantity),(i as u8+1,i as u8+1,3));assert_eq!(d.rank,[1,2,4,1,2,2][i]);assert_eq!(d.kind,if i<3{Kind::Bait}else{Kind::Medicine});assert!(d.materials>0&&d.coins>0);}
        r
    })
}
pub fn site(id:u8)->Option<&'static Site>{rules().sites.get(id as usize)}
pub fn recipe(id:u8)->Option<&'static Recipe>{rules().recipes.get(id.checked_sub(1)? as usize)}
pub fn position(d:&Site)->(f32,f32){((d.cell[0] as f32+0.5)*25.,(d.cell[1] as f32+0.5)*25.)}
pub fn near(d:&Site,x:f32,y:f32,layer:u8)->bool{let(a,b)=position(d);layer==d.layer&&(x-a).hypot(y-b)<=rules().radius}
pub fn labor(coins:u64)->u64{(coins*rules().labor_percent).div_ceil(100)}
pub fn allowed(kind:Kind,service:Service)->bool{matches!((kind,service),
    (Kind::Rod,Service::Commission|Service::Collect)|(Kind::Forge,Service::Forge|Service::Refine)|
    (Kind::Bait|Kind::Medicine,Service::Produce)|(Kind::Shipyard,Service::BuySkiff|Service::InstallSkiff))}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn specialists_are_on_legal_terrain_and_services_cannot_cross(){
        let map=tide::map::TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        for d in &rules().sites{let(x,y)=position(d);assert!(map.allowed_at(x,y,d.layer));assert!(near(d,x,y,d.layer));assert!(!near(d,x+37.,y,d.layer));assert!(!near(d,x,y,1));}
        assert_eq!((labor(0),labor(75),labor(1100)),(0,68,990));
        assert!(!allowed(Kind::Forge,Service::BuySkiff));assert!(!allowed(Kind::Bait,Service::Forge));assert!(!allowed(Kind::Medicine,Service::Collect));
        assert!(site(6).is_none());assert!(recipe(0).is_none());assert!(recipe(7).is_none());
    }
}
