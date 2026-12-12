//! Regional competitive events, evaluated lazily on requests and eligible catches.
//! Bounded entrants, no scheduler, no public account keys and no client scores.
use std::collections::HashMap;
use serde::Serialize;
use crate::progression::Credit;
pub const CYCLE:u32=30000;
pub const ENROLL_END:u32=6000;
pub const FISH_END:u32=24000;
pub const CAP:usize=64;
pub const MAX_CATCHES:u8=10;
pub const MIN_CATCHES:u8=3;
pub const PRIZES:[(u64,u32);3]=[(120,4),(70,2),(40,1)];
const REGIONS:usize=5;
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum Format{Biggest,Harvest,Precision}
pub fn schedule(region:u8,tick:u32)->(u32,u8,Format){
    let w=tick/CYCLE;
    let elapsed=tick%CYCLE;
    let phase=if elapsed<ENROLL_END{0}else if elapsed<FISH_END{1}else{2};
    let format=match (w+u32::from(region))%3{0=>Format::Biggest,1=>Format::Harvest,_=>Format::Precision};
    (w,phase,format)
}
fn fish_region(species:u8)->Option<u8>{
    if !matches!(species,1..=16|22..=33){return None;}
    crate::species::definition(species).map(|s|s.region).filter(|&r|r<REGIONS as u8)
}
fn minimum(region:u8)->u32{if region==0{50}else{200}}
#[derive(Clone,Copy,Debug)]
pub struct Ticket{region:u8,window:u32,seat:u8}
#[derive(Clone,Copy,Debug)]
pub struct Run{ticket:Ticket,sum:u32,checks:u32,missed:bool}
impl Run{
    pub fn check(&mut self,q:u16){
        self.checks=self.checks.saturating_add(1);self.sum=self.sum.saturating_add(u32::from(q.min(150)));
        self.missed|=q==0;
    }
}
#[derive(Default)]
struct Entry{seat:u8,score:u32,catches:u8,reached:u32,best:[u32;3],claimed:bool,last_line:u64}
#[derive(Default)]
struct Chapter{window:Option<u32>,entries:HashMap<String,Entry>}
#[derive(Default)]
pub struct Book{chapters:[Chapter;REGIONS]}
#[derive(Serialize)]
pub struct Standing{pub rank:u8,pub entrant:u8,pub score:u32,pub catches:u8}
#[derive(Serialize)]
pub struct Personal{pub entrant:u8,pub score:u32,pub catches:u8,pub rank:u8,pub claimed:bool}
#[derive(Serialize)]
pub struct Board{pub entrants:usize,pub qualified:usize,pub personal:Option<Personal>,pub leaders:Vec<Standing>}
fn ordered(c:&Chapter)->Vec<&Entry>{
    let mut entries:Vec<_>=c.entries.values().filter(|e|e.catches>=MIN_CATCHES).collect();
    entries.sort_unstable_by_key(|e|(std::cmp::Reverse(e.score),e.reached,e.seat));
    entries
}
impl Book{
    pub fn join(&mut self,key:&str,region:u8,requested:u32,tick:u32,eligible:bool)->Result<(),&'static str>{
        if region>=REGIONS as u8{return Err("Unknown tournament chapter.");}
        let (w,phase,_)=schedule(region,tick);
        if requested!=w||phase!=0{return Err("Enrollment is closed or the tournament rotated.");}
        if !eligible{return Err("Earn a skiff license and join this association chapter first.");}
        if self.chapters.iter().any(|c|c.window==Some(w)&&c.entries.contains_key(key)){return Err("Already enrolled in a regional tournament this cycle.");}
        let c=&mut self.chapters[region as usize];
        if c.window!=Some(w){c.entries.clear();c.window=Some(w);}
        if c.entries.len()>=CAP{return Err("This tournament is full.");}
        let seat=(c.entries.len()+1) as u8;
        c.entries.insert(key.to_owned(),Entry{seat,..Default::default()});Ok(())
    }
    pub fn start(&self,key:&str,species:u8,tick:u32)->Option<Run>{
        let region=fish_region(species)?;
        let(w,phase,_)=schedule(region,tick);
        if phase!=1{return None;}
        let c=&self.chapters[region as usize];
        if c.window!=Some(w){return None;}
        let e=c.entries.get(key)?;
        if e.catches>=MAX_CATCHES{return None;}
        Some(Run{ticket:Ticket{region,window:w,seat:e.seat},sum:0,checks:0,missed:false})
    }
    pub fn credit(&mut self,key:&str,run:Run,line:u64,e:Credit,tick:u32){
        let t=run.ticket;
        let(w,phase,format)=schedule(t.region,tick);
        if w!=t.window||phase!=1||fish_region(e.species)!=Some(t.region)||e.weight<minimum(t.region)
            ||!e.won||e.role!=1||run.checks==0||run.sum==0||crate::progression::reward(e)==0{return;}
        if format==Format::Precision&&run.missed{return;}
        let c=&mut self.chapters[t.region as usize];
        if c.window!=Some(w){return;}
        let Some(row)=c.entries.get_mut(key)else{return;};
        if row.seat!=t.seat||line<=row.last_line||row.catches>=MAX_CATCHES{return;}
        let old=row.score;
        row.last_line=line;row.catches+=1;
        row.score=match format{
            Format::Biggest=>row.score.max(e.weight),
            Format::Harvest=>row.score.saturating_add(e.weight),
            Format::Precision=>{
                let avg=run.sum/run.checks;
                if avg>row.best[0]{row.best[0]=avg;row.best.sort_unstable();}
                row.best.iter().sum()
            }
        };
        if row.score!=old||row.catches==MIN_CATCHES{row.reached=tick;}
    }
    pub fn board(&self,key:&str,region:u8,tick:u32)->Board{
        let empty=||Board{entrants:0,qualified:0,personal:None,leaders:vec![]};
        let Some(c)=self.chapters.get(region as usize)else{return empty();};
        if c.window!=Some(tick/CYCLE){return empty();}
        let order=ordered(c);
        let personal=c.entries.get(key).map(|e|Personal{entrant:e.seat,score:e.score,catches:e.catches,rank:order.iter().position(|r|r.seat==e.seat).map_or(0,|i|(i+1) as u8),claimed:e.claimed});
        Board{entrants:c.entries.len(),qualified:order.len(),personal,leaders:order.iter().take(10).enumerate().map(|(i,e)|Standing{rank:(i+1) as u8,entrant:e.seat,score:e.score,catches:e.catches}).collect()}
    }
    pub fn claim(&mut self,key:&str,region:u8,requested:u32,tick:u32,cash:&mut u64,mats:&mut u32)->Result<u8,&'static str>{
        if region>=REGIONS as u8{return Err("Unknown tournament chapter.");}
        let(w,phase,_)=schedule(region,tick);
        if w!=requested||phase!=2{return Err("Prizes can only be claimed in the current claim period.");}
        let b=self.board(key,region,tick);
        let e=b.personal.ok_or("You did not enroll.")?;
        if b.qualified<3{return Err("At least three qualified entrants are required for prizes.");}
        if e.claimed{return Err("Prize already claimed.");}
        let (coins,materials)=*PRIZES.get(e.rank.checked_sub(1).ok_or("Complete three qualifying catches first.")? as usize).ok_or("Only the top three receive prizes.")?;
        let next_cash=cash.checked_add(coins).ok_or("Coin balance is full.")?;
        let next_mats=mats.checked_add(materials).ok_or("Material stock is full.")?;
        *cash=next_cash;*mats=next_mats;
        self.chapters[region as usize].entries.get_mut(key).unwrap().claimed=true;Ok(e.rank)
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn credit(species:u8,weight:u32)->Credit{Credit{species,weight,role:1,score:150,total:150,won:true,owner_won:true,discovery:false}}
    fn run(b:&Book,key:&str,species:u8,tick:u32,q:u16)->Run{let mut r=b.start(key,species,tick).unwrap();r.check(q);r}
    #[test]
    fn bounded_windows_and_prizes_are_stable_and_atomic(){
        let mut b=Book::default();
        assert_eq!(schedule(0,5999),(0,0,Format::Biggest));assert_eq!(schedule(0,6000),(0,1,Format::Biggest));assert_eq!(schedule(0,24000),(0,2,Format::Biggest));
        assert!(b.join("a",0,0,0,false).is_err());assert!(b.join("a",0,1,0,true).is_err());
        for k in ["a","b","c","d"]{b.join(k,0,0,0,true).unwrap();}
        assert!(b.join("a",1,0,0,true).is_err());assert!(b.join("late",0,0,6000,true).is_err());
        assert!(b.start("a",1,5999).is_none());assert!(b.start("a",5,6000).is_none());
        for (k,weight) in [("a",200),("b",200),("c",180),("d",220)]{
            for n in 1..=if k=="d"{2}else{3}{
                let r=run(&b,k,1,6000,150);b.credit(k,r,n,credit(1,weight),6000+n as u32);
                b.credit(k,r,n,credit(1,weight),6000+n as u32);
            }
        }
        let board=b.board("a",0,24000);assert_eq!((board.entrants,board.qualified),(4,3));assert_eq!(board.personal.unwrap().rank,1);
        assert_eq!(board.leaders.iter().map(|e|e.entrant).collect::<Vec<_>>(),vec![1,2,3]);
        let(mut cash,mut mats)=(0,0);let mut full=u64::MAX;
        assert!(b.claim("a",0,0,23999,&mut cash,&mut mats).is_err());
        assert!(b.claim("a",0,0,24000,&mut full,&mut mats).is_err());
        assert_eq!(b.claim("a",0,0,24000,&mut cash,&mut mats),Ok(1));assert_eq!((cash,mats),(120,4));
        assert!(b.claim("a",0,0,24000,&mut cash,&mut mats).is_err());assert!(b.claim("d",0,0,24000,&mut cash,&mut mats).is_err());
        assert!(b.claim("b",0,0,30000,&mut cash,&mut mats).is_err());
        assert_eq!(b.board("a",0,30000).entrants,0);b.join("a",0,1,30000,true).unwrap();
        for i in 1..CAP{b.join(&format!("entrant{i}"),0,1,30000,true).unwrap();}
        assert!(b.join("overflow",0,1,30000,true).is_err());
    }
    #[test]
    fn formats_use_verified_solo_catches_and_clean_precision(){
        let mut b=Book::default();b.join("a",1,0,0,true).unwrap();b.join("b",2,0,0,true).unwrap();
        let r=run(&b,"a",6,6000,100);
        b.credit("a",r,1,Credit{role:2,..credit(6,500)},6001);
        b.credit("a",r,1,credit(6,199),6001);b.credit("a",r,1,credit(6,500),24000);
        assert_eq!(b.board("a",1,6001).personal.unwrap().catches,0);
        for n in 1..=10{b.credit("a",r,n,credit(6,500),6001+n as u32);}
        assert_eq!(b.board("a",1,6011).personal.unwrap().score,5000);assert!(b.start("a",6,6012).is_none());
        let mut bad=run(&b,"b",9,6000,150);bad.check(0);b.credit("b",bad,1,credit(9,500),6001);
        for (n,q) in [80,120,100,150].into_iter().enumerate(){let r=run(&b,"b",9,6000,q);b.credit("b",r,(n+2) as u64,credit(9,500),6002+n as u32);}
        let e=b.board("b",2,6010).personal.unwrap();assert_eq!((e.catches,e.score,e.rank),(4,370,1));
        let(mut cash,mut mats)=(0,0);assert!(b.claim("b",2,0,24000,&mut cash,&mut mats).is_err());
    }
}
