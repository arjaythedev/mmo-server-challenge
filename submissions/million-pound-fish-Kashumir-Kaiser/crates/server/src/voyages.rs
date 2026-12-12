//! Repeatable session-day/week contracts. Only settled fishing encounters earn
//! progress; windows are derived from authoritative ticks, never scanned or reset on tick.
use serde::Deserialize;
use std::sync::OnceLock;
use crate::progression::Credit;

#[derive(Debug,Deserialize)]
struct Goal{goal:u8,coins:u64,materials:u32}
#[derive(Debug,Deserialize)]
struct Bounty{species:u8,#[serde(flatten)] reward:Goal}
#[derive(Deserialize)]
struct Catalog{day_ticks:u32,week_ticks:u32,daily:[Goal;2],weekly:Goal,bounties:[Bounty;9]}
fn catalog()->&'static Catalog{
    static DATA:OnceLock<Catalog>=OnceLock::new();
    DATA.get_or_init(||{
        let c:Catalog=serde_json::from_str(include_str!("../../../web/voyages.json")).expect("voyage catalog");
        assert_eq!(c.day_ticks,36000);assert_eq!(c.week_ticks,c.day_ticks*7);
        assert_eq!((c.daily[0].goal,c.daily[1].goal,c.weekly.goal),(6,3,12));
        for (i,b) in c.bounties.iter().enumerate(){
            assert_eq!(b.species,[18,19,20,21,50,51,52,53,17][i]);
            assert_eq!(b.reward.goal,1);assert!(crate::species::definition(b.species).is_some());
        }
        for g in c.daily.iter().chain(std::iter::once(&c.weekly)).chain(c.bounties.iter().map(|b|&b.reward)){
            assert!(g.coins>0&&g.coins<=650&&g.materials>0&&g.materials<=12);
        }
        assert!(crate::species::COUNT<=64);c
    })
}
fn day(tick:u32)->u32{tick/catalog().day_ticks}
fn week(tick:u32)->u32{tick/catalog().week_ticks}
fn region(window:u32)->u8{(window%6) as u8}
fn bounty(window:u32)->&'static Bounty{&catalog().bounties[(window%9) as usize]}
fn goal(slot:u8,tick:u32)->Option<&'static Goal>{
    let c=catalog();match slot{0|1=>c.daily.get(slot as usize),2=>Some(&c.weekly),3=>Some(&bounty(week(tick)).reward),_=>None}
}
#[derive(Default,Debug)]
struct Daily{window:u32,counts:[u8;2],claimed:u8}
#[derive(Default,Debug)]
struct Weekly{window:u32,species:u64,bounty:u8,claimed:u8}
#[derive(Default,Debug)]
pub struct Book{daily:Daily,weekly:Weekly,last_read:Option<u32>,last_claim:Option<u32>}
impl Book{
    pub fn allow(&mut self,tick:u32,claim:bool)->bool{
        let last=if claim{&mut self.last_claim}else{&mut self.last_read};
        if last.is_some_and(|t|tick.saturating_sub(t)<20){return false;}
        *last=Some(tick);true
    }
    fn sync_day(&mut self,w:u32){if self.daily.window!=w{self.daily=Daily{window:w,..Default::default()};}}
    fn sync_week(&mut self,w:u32){if self.weekly.window!=w{self.weekly=Weekly{window:w,..Default::default()};}}
    pub fn rows(&self,tick:u32)->[(u8,bool);4]{
        let mut out=[(0,false);4];
        if self.daily.window==day(tick){
            for (i,row) in out[..2].iter_mut().enumerate(){*row=(self.daily.counts[i],self.daily.claimed&(1<<i)!=0);}
        }
        if self.weekly.window==week(tick){
            out[2]=(self.weekly.species.count_ones() as u8,self.weekly.claimed&1!=0);
            out[3]=(self.weekly.bounty,self.weekly.claimed&2!=0);
        }
        out
    }
    // Only the original owner can earn personal catch goals. Bounties also
    // accept meaningful invited assistance on an owner victory. Losing rivals,
    // stolen fish, traded fish, duels and cancelled lines cannot count.
    pub fn credit(&mut self,e:Credit,misses:u8,cast_tick:u32,tick:u32){
        if !e.owner_won||!(e.role==1&&e.won||e.role==2&&!e.won)||cast_tick>tick{return;}
        if crate::progression::reward(e)==0{return;}
        let w=day(tick);
        if e.role==1&&day(cast_tick)==w{
            self.sync_day(w);
            let c=catalog();
            self.daily.counts[0]=self.daily.counts[0].saturating_add(1).min(c.daily[0].goal);
            if misses==0&&crate::species::definition(e.species).is_some_and(|s|s.region==region(w)){
                self.daily.counts[1]=self.daily.counts[1].saturating_add(1).min(c.daily[1].goal);
            }
        }
        let w=week(tick);
        if week(cast_tick)!=w{return;}
        self.sync_week(w);
        if e.role==1&&self.weekly.species.count_ones()<u32::from(catalog().weekly.goal){
            // reward() has already validated the exact nonzero species ID.
            self.weekly.species|=1u64<<(e.species-1);
        }
        if e.species==bounty(w).species{self.weekly.bounty=1;}
    }
    pub fn claim(&mut self,slot:u8,requested:u32,tick:u32,licensed:bool,cash:&mut u64,materials:&mut u32)->Result<(),&'static str>{
        let g=goal(slot,tick).ok_or("Unknown voyage contract.")?;
        if !licensed{return Err("Earn the skiff license first.");}
        let current=if slot<2{day(tick)}else{week(tick)};
        if requested!=current{return Err("That voyage window has expired. Review the new board.");}
        let (progress,claimed)=self.rows(tick)[slot as usize];
        if claimed{return Err("This voyage reward was already claimed.");}
        if progress<g.goal{return Err("Complete the contract first.");}
        let coins=cash.checked_add(g.coins).ok_or("Coin balance is full.")?;
        let stock=materials.checked_add(g.materials).ok_or("Material stock is full.")?;
        if slot<2{self.daily.claimed|=1<<slot;}else{self.weekly.claimed|=1<<(slot-2);}
        *cash=coins;*materials=stock;Ok(())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn e(species:u8)->Credit{Credit{species,weight:100,role:1,score:150,total:150,won:true,owner_won:true,discovery:false}}
    #[test]
    fn voyage_rotation_and_exact_species_progress_are_bounded(){
        let mut b=Book::default();
        for _ in 0..30{b.credit(e(1),0,0,1);}
        assert_eq!(b.rows(1),[(6,false),(3,false),(1,false),(0,false)]);
        for id in 2..=crate::species::COUNT as u8{b.credit(e(id),1,0,1);}
        assert_eq!(b.rows(1),[(6,false),(3,false),(12,false),(1,false)]);
        let next=catalog().day_ticks;
        assert_eq!(b.rows(next),[(0,false),(0,false),(12,false),(1,false)]);
        b.credit(e(5),0,next-1,next);
        assert_eq!(b.rows(next)[0],(0,false));
        b.credit(e(5),1,next,next);assert_eq!(b.rows(next)[1],(0,false));
        b.credit(e(5),0,next,next);assert_eq!(b.rows(next)[1],(1,false));
        let next=catalog().week_ticks;
        b.credit(e(19),0,next-1,next);assert_eq!(b.rows(next),[(0,false);4]);
        b.credit(e(18),0,next,next);assert_eq!(b.rows(next)[3],(0,false));
        b.credit(e(19),0,next,next);assert_eq!(b.rows(next)[3],(1,false));
        for i in 0..9{assert_eq!(bounty(i).species,[18,19,20,21,50,51,52,53,17][i as usize]);}
        assert_eq!(bounty(9).species,18);
        for i in 0..12{assert_eq!(region(i),i as u8%6);}
    }
    #[test]
    fn claim_is_licensed_current_atomic_and_once_per_window(){
        let mut b=Book::default();let(mut coins,mut mats)=(0,0);
        assert!(!b.allow(0,false)||!b.allow(19,false));assert!(b.allow(20,false));assert!(b.allow(20,true));
        for bad in [Credit{score:10,..e(18)},Credit{role:3,..e(18)},Credit{role:2,won:false,owner_won:false,..e(18)},Credit{role:2,won:false,score:4,total:100,..e(18)},Credit{species:255,..e(18)}]{
            b.credit(bad,0,0,1);
        }
        assert_eq!(b.rows(1),[(0,false);4]);
        b.credit(Credit{role:2,won:false,score:5,total:100,..e(18)},0,0,1);
        assert_eq!(b.rows(1),[(0,false),(0,false),(0,false),(1,false)]);
        for i in 1..=12{b.credit(e(i),0,0,1);}
        assert!(b.claim(0,0,1,false,&mut coins,&mut mats).is_err());
        let mut full=u32::MAX;assert!(b.claim(0,0,1,true,&mut coins,&mut full).is_err());
        assert_eq!(coins,0);assert!(!b.rows(1)[0].1);
        for slot in 0..4{b.claim(slot,0,1,true,&mut coins,&mut mats).unwrap();assert!(b.claim(slot,0,1,true,&mut coins,&mut mats).is_err());}
        assert_eq!((coins,mats),(840,19));
        assert!(b.claim(255,0,1,true,&mut coins,&mut mats).is_err());
        let day=catalog().day_ticks;
        for _ in 0..6{b.credit(e(5),0,day,day);}
        assert!(b.claim(0,0,day,true,&mut coins,&mut mats).is_err());
        b.claim(0,1,day,true,&mut coins,&mut mats).unwrap();
        assert!(b.rows(day)[2].1&&b.rows(day)[3].1);
    }
}
