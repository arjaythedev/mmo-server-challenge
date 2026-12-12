//! Hidden grounds and moving feeding shoals. Cast-time calculations only.
use serde::Deserialize;
use std::sync::OnceLock;
#[derive(Debug,Deserialize)]
pub struct Ground{pub region:u8,pub species:u8,cell:[i32;2],rank:u8,blank:u8,mastery:usize,route:[[i32;2];3],offset:u32}
#[derive(Deserialize)]
struct Rules{secret_radius:f32,secret_chance:u32,spirit_chance:u32,shoal_radius:f32,cycle_ticks:u32,leg_ticks:u32,frenzy_ticks:u32,migration_bonus:u32,frenzy_bonus:u32,grounds:[Ground;4]}
fn rules()->&'static Rules{
    static DATA:OnceLock<Rules>=OnceLock::new();
    DATA.get_or_init(||{
        let r:Rules=serde_json::from_str(include_str!("../../../web/field-ecology.json")).expect("field ecology");
        assert_eq!((r.secret_radius,r.shoal_radius,r.secret_chance,r.spirit_chance),(50.,75.,20,40));
        assert_eq!((r.cycle_ticks,r.leg_ticks,r.frenzy_ticks),(4800,1200,400));
        assert_eq!((r.migration_bonus,r.frenzy_bonus),(8,18));
        for(i,g)in r.grounds.iter().enumerate(){
            assert_eq!((g.region,g.species,g.offset),(1+i as u8,54+i as u8,i as u32*1200));
            assert!((3..=4).contains(&g.rank)&&(2..=3).contains(&g.blank)&&(1..=2).contains(&g.mastery));
            assert!(g.route.iter().all(|p|*p!=g.cell));
        }
        r
    })
}
pub fn ground(region:u8)->Option<&'static Ground>{region.checked_sub(1).and_then(|i|rules().grounds.get(i as usize))}
pub fn bit(g:&Ground)->u8{1<<(g.region-1)}
fn position([x,y]:[i32;2])->(f32,f32){((x as f32+0.5)*25.,(y as f32+0.5)*25.)}
fn near(cell:[i32;2],x:f32,y:f32,radius:f32)->bool{let(px,py)=position(cell);(x-px).hypot(y-py)<=radius}
pub fn eligible(g:&Ground,license:bool,rank:u8,blank:u8,mastery:usize)->bool{license&&rank>=g.rank&&blank>=g.blank&&mastery>=g.mastery}
pub fn secret_at(region:u8,x:f32,y:f32,layer:u8)->Option<&'static Ground>{
    let g=ground(region)?;(layer==1&&near(g.cell,x,y,rules().secret_radius)).then_some(g)
}
pub fn secret_chance(spirit:bool)->u32{let r=rules();if spirit{r.spirit_chance}else{r.secret_chance}}
#[cfg(feature="devtools")]
pub(crate) fn dev_ground(region:u8)->Option<(f32,f32,u8)>{let(x,y)=position(ground(region)?.cell);Some((x,y,1))}
#[cfg(feature="devtools")]
pub(crate) fn dev_migration(region:u8,tick:u32)->Option<(f32,f32,u8)>{let(cell,_)=migration(ground(region)?,tick)?;let(x,y)=position(cell);Some((x,y,1))}
fn migration(g:&Ground,tick:u32)->Option<([i32;2],bool)>{
    let r=rules();let elapsed=((u64::from(tick)+u64::from(g.offset))%u64::from(r.cycle_ticks)) as u32;
    let cell=*g.route.get((elapsed/r.leg_ticks) as usize)?;
    Some((cell,elapsed%r.leg_ticks>=r.leg_ticks-r.frenzy_ticks))
}
pub fn migration_bonus(region:u8,x:f32,y:f32,layer:u8,tick:u32)->u32{
    if layer!=1{return 0;}
    let Some(g)=ground(region)else{return 0;};
    let Some((cell,frenzy))=migration(g,tick)else{return 0;};
    let r=rules();
    if !near(cell,x,y,r.shoal_radius){return 0;}
    if frenzy{r.frenzy_bonus}else{r.migration_bonus}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn hidden_grounds_and_migrations_stay_in_safe_regional_water(){
        let map=tide::map::TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        for g in &rules().grounds{
            let s=crate::species::definition(g.species).unwrap();
            assert!(s.secret&&s.region==g.region);
            let(x,y)=position(g.cell);assert!(secret_at(g.region,x,y,1).is_some());
            assert!(secret_at(g.region,x,y,2).is_none());assert!(secret_at(g.region,x+51.,y,1).is_none());
            assert!(eligible(g,true,g.rank,g.blank,g.mastery));assert!(!eligible(g,false,g.rank,g.blank,g.mastery));
            assert!(!eligible(g,true,g.rank-1,g.blank,g.mastery));assert!(!eligible(g,true,g.rank,g.blank-1,g.mastery));assert!(!eligible(g,true,g.rank,g.blank,g.mastery-1));
            for cell in std::iter::once(&g.cell).chain(g.route.iter()){
                let(x,y)=position(*cell);
                for(dx,dy)in [(0.,0.),(75.,0.),(-75.,0.),(0.,75.),(0.,-75.)]{
                    assert!(map.allowed_at(x+dx,y+dy,1));assert_eq!(crate::quest::region(x+dx,y+dy,1),Some(g.region));
                }
            }
            let start=(4800-g.offset)%4800;
            for leg in 0..3{
                let(x,y)=position(g.route[leg as usize]);let t=start+leg*1200;
                assert_eq!(migration_bonus(g.region,x,y,1,t),8);
                assert_eq!(migration_bonus(g.region,x,y,1,t+799),8);
                assert_eq!(migration_bonus(g.region,x,y,1,t+800),18);
                assert_eq!(migration_bonus(g.region,x,y,1,t+1199),18);
                assert_eq!(migration_bonus(g.region,x,y,1,t+1200),0);
                assert_eq!(migration_bonus(g.region,x,y,2,t),0);
                assert_eq!(migration_bonus(g.region,x+76.,y,1,t),0);
            }
            assert!(migration(g,start+3600).is_none());assert!(migration(g,start+4799).is_none());
            assert_eq!(migration(g,start+4800),Some((g.route[0],false)));
        }
    }
}
