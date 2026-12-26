//! Lifetime career distinctions. Existing atlas totals are read only when a
//! career board is requested; additional proof is constant-size settlement state.
use serde::Deserialize;
use std::sync::OnceLock;
use crate::progression::Credit;
pub const COUNT:usize=16;
#[derive(Clone,Copy,Debug,Deserialize)]
#[serde(rename_all="snake_case")]
enum Metric{Landings,Weight,Species,Flawless,Assists,CrewBoss,SoloBoss,Legends,Ascended}
#[derive(Debug,Deserialize)]
struct Goal{id:u8,metric:Metric,goal:u64,coins:u64,materials:u32}
fn catalog()->&'static [Goal;COUNT]{
    static DATA:OnceLock<[Goal;COUNT]>=OnceLock::new();
    DATA.get_or_init(||{
        let defs:[Goal;COUNT]=serde_json::from_str(include_str!("../../../web/career.json")).expect("career achievements");
        for(i,g)in defs.iter().enumerate(){
            assert_eq!(usize::from(g.id),i+1);assert!(g.goal>0&&g.goal<=1_000_000);
            assert!(g.coins>0&&g.coins<=1000&&g.materials>0&&g.materials<=25);
        }
        defs
    })
}
#[derive(Clone,Copy,Default,Debug)]
pub struct Totals{pub landings:u64,pub weight:u64,pub species:u8,pub assists:u64,pub ascended:u8}
impl Totals{
    pub fn from_records(records:&crate::records::Book,ascended:u8)->Self{
        let (landings,_,assists,_,weight)=records.summary();
        Self{landings,weight,species:records.counts()[6],assists,ascended:ascended.count_ones() as u8}
    }
}
#[derive(Default,Debug)]
pub struct Book{flawless:u8,crew_boss:u8,solo_boss:u8,legends:u16,claimed:u16,active:u8,revision:u32,last_read:Option<u32>,last_write:Option<u32>}
fn legend_bit(species:u8)->u16{
    match species{17..=21=>1u16<<(species-17),50..=53=>1u16<<(species-45),_=>0}
}
impl Book{
    pub fn allow(&mut self,tick:u32,write:bool)->bool{
        let last=if write{&mut self.last_write}else{&mut self.last_read};
        if last.is_some_and(|t|tick.saturating_sub(t)<20){return false;}
        *last=Some(tick);true
    }
    pub fn active(&self)->u8{self.active}
    pub fn claimed(&self)->u16{self.claimed}
    pub fn revision(&self)->u32{self.revision}
    fn value(&self,g:&Goal,t:Totals)->u64{
        let value=match g.metric{
            Metric::Landings=>t.landings,Metric::Weight=>t.weight,Metric::Species=>u64::from(t.species),
            Metric::Flawless=>u64::from(self.flawless),Metric::Assists=>t.assists,Metric::CrewBoss=>u64::from(self.crew_boss),
            Metric::SoloBoss=>u64::from(self.solo_boss),Metric::Legends=>u64::from(self.legends.count_ones()),Metric::Ascended=>u64::from(t.ascended),
        };
        value.min(g.goal)
    }
    pub fn progress(&self,t:Totals)->[u64;COUNT]{
        std::array::from_fn(|i|self.value(&catalog()[i],t))
    }
    // Called only after line-survival checks and a successful catch. Owner
    // victories and surviving qualifying helpers are distinguished explicitly.
    pub fn credit(&mut self,e:Credit,misses:u8,solo:bool,crew:bool){
        if !e.owner_won||crate::progression::reward(e)==0{return;}
        let owner=e.role==1&&e.won;
        let helper=e.role==2&&!e.won;
        if !owner&&!helper{return;}
        let bit=legend_bit(e.species);
        if owner{
            if misses==0{self.flawless=self.flawless.saturating_add(1).min(50);}
            if bit!=0{
                self.legends|=bit;
                if solo{self.solo_boss=self.solo_boss.saturating_add(1).min(5);}
            }
        }
        if bit!=0&&crew{self.crew_boss=self.crew_boss.saturating_add(1).min(5);}
    }
    pub fn claim(&mut self,id:u8,t:Totals,licensed:bool,cash:&mut u64,materials:&mut u32)->Result<(),&'static str>{
        let g=id.checked_sub(1).and_then(|i|catalog().get(i as usize)).ok_or("Unknown achievement.")?;
        if !licensed{return Err("Earn the skiff license first.");}
        let bit=1u16<<(id-1);
        if self.claimed&bit!=0{return Err("This achievement reward is already claimed.");}
        if self.value(g,t)<g.goal{return Err("Complete the achievement first.");}
        let coins=cash.checked_add(g.coins).ok_or("Coin balance is full.")?;
        let stock=materials.checked_add(g.materials).ok_or("Material stock is full.")?;
        *cash=coins;*materials=stock;self.claimed|=bit;Ok(())
    }
    pub fn equip(&mut self,id:u8,expected:u32,licensed:bool)->Result<(),&'static str>{
        if expected!=self.revision{return Err("Title selection changed. Refresh the career board.");}
        if !licensed{return Err("Earn the skiff license first.");}
        if id as usize>COUNT||id!=0&&self.claimed&(1u16<<(id-1))==0{return Err("Claim that title first.");}
        if id==self.active{return Ok(());}
        let revision=self.revision.checked_add(1).ok_or("Title selection limit reached.")?;
        self.active=id;self.revision=revision;Ok(())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn e(species:u8)->Credit{Credit{species,weight:10_000,role:1,score:150,total:150,won:true,owner_won:true,discovery:false}}
    #[test]
    fn career_credits_only_real_owner_wins_and_qualified_crew(){
        let mut b=Book::default();
        for bad in [Credit{score:10,..e(18)},Credit{owner_won:false,..e(18)},Credit{role:3,..e(18)},Credit{species:255,..e(18)},Credit{role:2,won:false,score:4,total:100,..e(18)}]{
            b.credit(bad,0,true,true);
        }
        assert_eq!((b.flawless,b.crew_boss,b.solo_boss,b.legends),(0,0,0,0));
        b.credit(Credit{role:2,won:false,score:5,total:100,..e(18)},0,false,true);
        assert_eq!((b.flawless,b.crew_boss,b.solo_boss,b.legends),(0,1,0,0));
        b.credit(e(18),1,false,true);assert_eq!((b.flawless,b.crew_boss,b.solo_boss,b.legends),(0,2,0,2));
        for _ in 0..100{b.credit(e(18),0,true,false);}
        assert_eq!((b.flawless,b.crew_boss,b.solo_boss,b.legends),(50,2,5,2));
        for id in [17,19,20,21,50,51,52,53]{b.credit(e(id),1,false,true);}
        assert_eq!((b.crew_boss,b.legends.count_ones()),(5,9));
        assert_eq!(b.progress(Totals::default())[14],9);
    }
    #[test]
    fn career_rewards_and_titles_are_atomic_and_revision_safe(){
        let mut b=Book::default();let(mut coins,mut mats)=(0,0);
        let t=Totals{landings:200,weight:1_000_000,species:57,assists:20,ascended:4};
        assert!(b.claim(0,t,true,&mut coins,&mut mats).is_err());
        assert!(b.claim(1,t,false,&mut coins,&mut mats).is_err());
        assert!(b.claim(9,t,true,&mut coins,&mut mats).is_err());
        assert!(b.equip(1,0,true).is_err());assert!(b.equip(255,0,true).is_err());
        let mut full=u32::MAX;assert!(b.claim(1,t,true,&mut coins,&mut full).is_err());assert_eq!((coins,b.claimed()),(0,0));
        b.claim(1,t,true,&mut coins,&mut mats).unwrap();assert_eq!((coins,mats,b.claimed()),(60,2,1));
        assert!(b.claim(1,t,true,&mut coins,&mut mats).is_err());
        b.equip(1,0,true).unwrap();assert_eq!((b.active(),b.revision()),(1,1));
        assert!(b.equip(0,0,true).is_err());b.equip(0,1,true).unwrap();assert_eq!((b.active(),b.revision()),(0,2));
        b.flawless=50;b.crew_boss=5;b.solo_boss=5;b.legends=511;
        for id in 2..=COUNT as u8{b.claim(id,t,true,&mut coins,&mut mats).unwrap();}
        assert_eq!(b.claimed(),u16::MAX);
        assert!(b.allow(0,false));assert!(!b.allow(19,false));assert!(b.allow(20,false));assert!(b.allow(20,true));
        let msg=serde_json::json!({"type":"career_board","request":u32::MAX,"licensed":true,"progress":b.progress(t),"claimed":b.claimed(),"active":b.active(),"revision":b.revision()});
        assert!(serde_json::to_vec(&msg).unwrap().len()<400);
    }
}
