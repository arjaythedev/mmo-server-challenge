//! Scheduled offshore giant-fish sightings. No simulated world entities:
//! both clients and the server derive the route from the authoritative tick.
//! Live encounters and successful window claims are owned by Fishery.
use serde::Deserialize;
use std::sync::OnceLock;
use crate::bosses::Phase;
#[derive(Debug,Deserialize)]
pub struct Hunt{
    pub species:u8,pub region:u8,pub weight:u32,pub value:u32,
    parts:u8,pub materials:u32,rank:u8,blank:u8,line:u8,mastery:usize,cleared:u8,
    offset:u32,route:[[i32;2];4],pub phases:[Phase;3],
}
#[derive(Deserialize)]
struct Catalog{cycle_ticks:u32,leg_ticks:u32,radius:f32,hunts:[Hunt;4]}
fn catalog()->&'static Catalog{
    static DATA:OnceLock<Catalog>=OnceLock::new();
    DATA.get_or_init(||{
        let c:Catalog=serde_json::from_str(include_str!("../../../web/roamers.json")).expect("roaming hunt catalog");
        assert_eq!((c.cycle_ticks,c.leg_ticks),(4800,900));
        assert!(c.radius>0.&&c.radius<=75.);
        for (i,h) in c.hunts.iter().enumerate(){
            assert_eq!(h.species,50+i as u8);assert_eq!(h.region,1+i as u8);
            assert_eq!(h.offset,i as u32*1200);
            let s=crate::species::definition(h.species).expect("roaming species");
            assert!(s.roamer&&s.region==h.region&&s.part_yield==h.parts);
            assert_eq!((s.min,s.max,s.pulls),(h.weight,h.weight,h.phases[0].pulls));
            assert!(h.weight>18_000&&h.weight<1_000_000&&h.value>0&&h.materials<=40);
            assert!((5..=7).contains(&h.rank)&&(3..=4).contains(&h.blank)&&(3..=4).contains(&h.line)&&(2..=4).contains(&h.mastery));
            assert_eq!(h.cleared&(1<<(h.region-1)),1<<(h.region-1));
            assert!(h.phases.iter().all(|p|p.pulls>0&&p.miss_damage<=1&&p.crew_bonus<=2));
        }
        c
    })
}
pub fn by_species(species:u8)->Option<&'static Hunt>{
    if !(50..=53).contains(&species){return None;}
    catalog().hunts.get((species-50) as usize)
}
#[derive(Clone,Copy,Debug)]
pub struct Sighting{pub window:u32,pub x:f32,pub y:f32}
pub fn sighting(h:&Hunt,tick:u32)->Option<Sighting>{
    let c=catalog();let shifted=u64::from(tick)+u64::from(h.offset);
    let window=(shifted/u64::from(c.cycle_ticks)) as u32;
    let elapsed=(shifted%u64::from(c.cycle_ticks)) as u32;
    let &[x,y]=h.route.get((elapsed/c.leg_ticks) as usize)?;
    Some(Sighting{window,x:(x as f32+0.5)*25.,y:(y as f32+0.5)*25.})
}
pub fn near(s:Sighting,x:f32,y:f32,layer:u8)->bool{
    layer==1&&(x-s.x).hypot(y-s.y)<=catalog().radius
}
pub fn can_hunt(h:&Hunt,license:bool,rank:u8,blank:u8,line:u8,cleared:u8,mastery:usize)->Result<(),&'static str>{
    if !license{return Err("Earn your skiff license first.");}
    if cleared&h.cleared!=h.cleared{return Err("Clear the required regional guardians first.");}
    if rank<h.rank{return Err("Advance your cultivation rank first.");}
    if blank<h.blank||line<h.line{return Err("Upgrade your rod blank and line first.");}
    if mastery<h.mastery{return Err("Advance mastery of this fishing school first.");}
    Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn routes_windows_and_gates(){
        let map=tide::map::TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        for h in &catalog().hunts{
            let start=(4800-h.offset)%4800;
            for leg in 0..4{
                let s=sighting(h,start+leg*900).unwrap();
                assert!(near(s,s.x,s.y,1)&&!near(s,s.x,s.y,2));
                for(dx,dy)in [(0.,0.),(50.,0.),(-50.,0.),(0.,50.),(0.,-50.)]{
                    assert!(map.allowed_at(s.x+dx,s.y+dy,1));
                    assert_eq!(crate::quest::region(s.x+dx,s.y+dy,1),Some(h.region));
                }
                let next=sighting(h,start+leg*900+899).unwrap();
                assert_eq!((s.window,s.x,s.y),(next.window,next.x,next.y));
            }
            assert!(sighting(h,start+3600).is_none());assert!(sighting(h,start+4799).is_none());
            assert_eq!(sighting(h,start+4800).unwrap().window,sighting(h,start).unwrap().window+1);
            assert!(can_hunt(h,true,h.rank,h.blank,h.line,h.cleared,h.mastery).is_ok());
            for (licensed,rank,blank,line,cleared,mastery) in [(false,h.rank,h.blank,h.line,h.cleared,h.mastery),(true,h.rank-1,h.blank,h.line,h.cleared,h.mastery),(true,h.rank,h.blank-1,h.line,h.cleared,h.mastery),(true,h.rank,h.blank,h.line-1,h.cleared,h.mastery),(true,h.rank,h.blank,h.line,0,h.mastery),(true,h.rank,h.blank,h.line,h.cleared,h.mastery-1)]{
                assert!(can_hunt(h,licensed,rank,blank,line,cleared,mastery).is_err());
            }
            assert!(sighting(h,u32::MAX).map_or(true,|s|s.window>0));
        }
    }
}
