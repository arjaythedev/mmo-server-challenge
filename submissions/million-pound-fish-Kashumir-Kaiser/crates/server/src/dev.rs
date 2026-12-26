//! LOCAL TESTING ONLY. This module is absent from normal competition builds.
use std::sync::atomic::{AtomicBool, Ordering};
static ENABLED:AtomicBool=AtomicBool::new(false);
pub fn enable(){ENABLED.store(true,Ordering::Relaxed);}
pub fn enabled()->bool{ENABLED.load(Ordering::Relaxed)}

#[derive(Clone,Copy,serde::Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Preset{Everything,Progression,Fresh,Bosses,Ascended,Prestige}

// A local player's movement multiplier; ordinary core movement is untouched.
pub const SPEEDS:[u8;5]=[1,2,4,8,16];
pub fn valid_speed(speed:u8)->bool{SPEEDS.contains(&speed)}
pub fn step(map:&tide::map::TerrainMap,mut x:f32,mut y:f32,dir:(f32,f32),layer:u8,speed:u8)->(f32,f32){
    let steps=if valid_speed(speed){speed}else{1};
    for _ in 0..steps{
        let next=tide::core::step_terrain(map,x,y,dir.0,dir.1,layer);
        if next==(x,y){break;}
        (x,y)=next;
    }
    (x,y)
}

// Only known map locations, never coordinates supplied by a client.
pub fn destination(id:u8,tick:u32)->Option<(f32,f32,u8)>{
    match id{
        0..=4=>crate::harbor::arrival(id),
        5..=8=>crate::bosses::definition(id-4).map(|b|{let(x,y)=crate::bosses::position(b);(x,y,1)}),
        9=>Some((1062.5,1062.5,2)),
        10..=13=>crate::species::depth_sample(id-10).map(|(x,y)|(x,y,2)),
        14..=17=>crate::field::dev_ground(id-13),
        18..=21=>crate::field::dev_migration(id-17,tick),
        22..=25=>crate::roamers::by_species(id+28).and_then(|h|crate::roamers::sighting(h,tick)).map(|s|(s.x,s.y,1)),
        _=>None,
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn accelerated_steps_never_skip_blocked_cells(){
        let mut map=tide::map::TerrainMap::open();
        assert_eq!(step(&map,50.,110.,(1.,0.),0,16),(130.,110.));
        assert_eq!(step(&map,50.,110.,(1.,0.),0,1),(55.,110.));
        map.set(4,4,2);
        assert_eq!(step(&map,50.,110.,(1.,0.),0,16),(95.,110.));
        assert_eq!(step(&map,50.,110.,(1.,0.),0,255),(55.,110.));
        assert!(!valid_speed(0)&&!valid_speed(3)&&!valid_speed(255));
    }
    #[test]
    fn all_dev_destinations_are_valid_terrain(){
        let map=tide::map::TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        for id in 0..=17{let(x,y,l)=destination(id,0).unwrap();assert!(map.allowed_at(x,y,if l==2{2}else{0}));if (10..=13).contains(&id){assert_eq!(crate::species::depth_zone(x,y),Some(id-10));}if id>=14{assert!(crate::field::secret_at(id-13,x,y,l).is_some());}}
        for id in 18..=25{let mut active=0;for tick in 0..4800{if let Some((x,y,l))=destination(id,tick){assert!(map.allowed_at(x,y,if l==2{2}else{0}));assert_eq!(l,1);if id<22{assert!(crate::field::migration_bonus(id-17,x,y,l,tick)>0);}else{let h=crate::roamers::by_species(id+28).unwrap();assert!(crate::roamers::near(crate::roamers::sighting(h,tick).unwrap(),x,y,l));}active+=1;}}assert_eq!(active,3600);}
        assert!(destination(26,0).is_none());assert!(destination(255,0).is_none());
    }
}
