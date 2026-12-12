//! Explicit regional encounters. Static definitions are shared with the client.
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Debug,Deserialize)]
pub struct Phase {
    pub pulls:u32,
    quality:u16,
    weak_cap:u32,
    bonus:u32,
    pub miss_damage:u8,
    pub crew_bonus:u32,
}
impl Phase {
    pub fn effective_pulls(&self,quality:u16,pulls:u32)->u32{
        if quality==0{0}
        else if quality<self.quality{pulls.min(self.weak_cap)}
        else{pulls+self.bonus}
    }
}
#[derive(Debug,Deserialize)]
pub struct Ascended{
    pub rank:u8,pub blank:u8,pub line:u8,pub coins:u64,pub parts:u32,
    pub phases:[Phase;3],
}
#[derive(Debug,Deserialize)]
pub struct Boss {
    pub id:u8,
    pub species:u8,
    pub weight:u32,
    pub value:u32,
    offset:[i32;2],
    radius:f32,
    pub cooldown:u32,
    pub first_coins:u64,
    pub first_parts:u32,
    pub phases:[Phase;3],
    pub ascended:Ascended,
}
fn catalog()->&'static [Boss;4]{
    static TABLE:OnceLock<[Boss;4]>=OnceLock::new();
    TABLE.get_or_init(||{
        let defs:[Boss;4]=serde_json::from_str(include_str!("../../../web/bosses.json")).expect("regional bosses");
        for (i,b) in defs.iter().enumerate(){
            assert_eq!(b.id as usize,i+1);assert_eq!(b.species,b.id+17);
            let s=crate::species::definition(b.species).expect("boss species");
            assert_eq!(s.region,b.id);assert_eq!(s.min,b.weight);assert_eq!(s.max,b.weight);
            assert_eq!(s.pulls,b.phases[0].pulls);
            assert!(b.radius>0.&&b.radius<=75.&&b.cooldown>0);
            for p in &b.phases{assert!(p.pulls>0&&p.quality<=150&&p.weak_cap>0&&p.bonus<=2&&p.miss_damage<=1&&p.crew_bonus<=2);}
            let a=&b.ascended;assert_eq!((a.rank,a.blank,a.line),(7,4,4));assert!(a.coins>0&&a.coins<=680&&a.parts>0&&a.parts<=16);
            for (p,normal) in a.phases.iter().zip(&b.phases){assert!(p.pulls>normal.pulls&&p.pulls<=60&&(115..=125).contains(&p.quality)&&p.weak_cap==1&&p.bonus<=1&&p.miss_damage<=1&&p.crew_bonus<=2);}
        }
        defs
    })
}
pub fn definition(id:u8)->Option<&'static Boss>{id.checked_sub(1).and_then(|i|catalog().get(i as usize))}
pub fn by_species(species:u8)->Option<&'static Boss>{if (18..=21).contains(&species){definition(species-17)}else{None}}
pub fn position(b:&Boss)->(f32,f32){
    let i=crate::harbor::islands().iter().find(|i|i.id==b.id).expect("boss island");
    (((i.cx+i.edge+b.offset[0]) as f32+0.5)*25.,((i.cy+b.offset[1]) as f32+0.5)*25.)
}
pub fn near(b:&Boss,x:f32,y:f32,layer:u8)->bool{
    let (px,py)=position(b);layer==1&&(x-px).hypot(y-py)<=b.radius
}
pub fn bit(b:&Boss)->u8{1u8<<(b.id-1)}
pub fn phase(b:&Boss,phase:u8,ascended:bool)->&Phase{if ascended{&b.ascended.phases[phase as usize]}else{&b.phases[phase as usize]}}

#[derive(Default)]
pub struct Record{cleared:u8,ready:[u32;4],ascended:u8}
impl Record{
    pub fn cleared(&self)->u8{self.cleared}
    pub fn ready(&self)->[u32;4]{self.ready}
    pub fn ascended(&self)->u8{self.ascended}
    pub fn can_ascend(&self,b:&Boss,license:bool,rank:u8,blank:u8,line:u8,titles:u8)->Result<(),&'static str>{
        if !license{return Err("Earn the skiff license first.");}
        if self.cleared&bit(b)==0||titles&(bit(b)<<4)==0{return Err("Claim this guardian's legendary mastery seal first.");}
        let a=&b.ascended;
        if rank<a.rank||blank<a.blank||line<a.line{return Err("Reach Fishing Emperor with a fully upgraded rod and line.");}
        Ok(())
    }
    pub fn award_ascended(&mut self,b:&Boss,cash:&mut u64,parts:&mut u32)->bool{
        let bit=bit(b);if self.ascended&bit!=0{return false;}
        let (Some(c),Some(p))=(cash.checked_add(b.ascended.coins),parts.checked_add(b.ascended.parts))else{return false;};
        *cash=c;*parts=p;self.ascended|=bit;true
    }
    pub fn can_attempt(&self,b:&Boss,permits:u8,tick:u32)->Result<(),&'static str>{
        if permits&bit(b)==0{return Err("Complete the school's five main chapters first.");}
        if tick<self.ready[(b.id-1) as usize]{return Err("Your challenge is on cooldown.");}
        Ok(())
    }
    pub fn begin(&mut self,b:&Boss,tick:u32){self.ready[(b.id-1) as usize]=tick.saturating_add(b.cooldown);}
    pub fn clear(&mut self,b:&Boss)->bool{
        if self.cleared&bit(b)!=0{return false;}
        self.cleared|=bit(b);true
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn locations_and_phases(){
        let map=tide::map::TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        for b in catalog(){
            let(x,y)=position(b);
            for (dx,dy) in [(0.,0.),(50.,0.),(-50.,0.),(0.,50.),(0.,-50.)]{
                assert!(map.allowed_at(x+dx,y+dy,1));
                assert_eq!(crate::quest::region(x+dx,y+dy,1),Some(b.id));
                assert!(near(b,x+dx,y+dy,1));assert!(!near(b,x+dx,y+dy,3));
            }
            assert!(!near(b,x+50.1,y,1));
            assert_eq!(by_species(b.species).unwrap().id,b.id);
            for p in &b.phases{assert_eq!(p.effective_pulls(0,5),0);if p.quality>1{assert_eq!(p.effective_pulls(p.quality-1,8),p.weak_cap);}assert_eq!(p.effective_pulls(150,5),5+p.bonus);}
        }
        assert!(by_species(17).is_none());assert!(definition(0).is_none());assert!(definition(5).is_none());
    }
    #[test]
    fn ascended_gates_phases_and_once_only_rewards(){
        for b in catalog(){
            let mut r=Record::default();let seal=bit(b)<<4;
            assert!(r.can_ascend(b,true,7,4,4,seal).is_err());r.clear(b);
            assert!(r.can_ascend(b,true,7,4,4,seal).is_ok());
            for (license,rank,blank,line,titles) in [(false,7,4,4,seal),(true,6,4,4,seal),(true,7,3,4,seal),(true,7,4,3,seal),(true,7,4,4,bit(b))]{
                assert!(r.can_ascend(b,license,rank,blank,line,titles).is_err());
            }
            for i in 0..3{assert!(phase(b,i,true).pulls>phase(b,i,false).pulls);assert_eq!(phase(b,i,true).effective_pulls(114,5),1);}
            let(mut cash,mut parts)=(0,0);let mut full=u32::MAX;
            assert!(!r.award_ascended(b,&mut cash,&mut full));assert_eq!(r.ascended(),0);assert_eq!(cash,0);
            assert!(r.award_ascended(b,&mut cash,&mut parts));assert_eq!(r.ascended(),bit(b));
            assert!(!r.award_ascended(b,&mut cash,&mut parts));assert_eq!((cash,parts),(b.ascended.coins,b.ascended.parts));
        }
    }
    #[test]
    fn permit_cooldown_and_one_time_clear(){
        let b=definition(2).unwrap();let mut r=Record::default();
        assert!(r.can_attempt(b,1,0).is_err());assert!(r.can_attempt(b,2,0).is_ok());
        r.begin(b,10);assert!(r.can_attempt(b,2,1809).is_err());assert!(r.can_attempt(b,2,1810).is_ok());
        assert!(r.clear(b));assert!(!r.clear(b));assert_eq!(r.cleared(),2);assert_eq!(r.ready(),[0,1810,0,0]);
    }
}
