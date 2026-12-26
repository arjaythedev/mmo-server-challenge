//! Local festivals use server time and verified completed catches only.
//! No scheduler, global stock, new fish rolls, or tick-loop work.
use serde::Deserialize;
use std::sync::OnceLock;
use crate::progression::Credit;
const REGIONS:usize=5;
#[derive(Clone,Copy,Debug,Deserialize)]
#[serde(rename_all="snake_case")]
enum Kind{Haul,Precision}
#[derive(Debug,Deserialize)]
pub struct Deal{pub item:u8,pub quantity:u8,pub coins:u64,pub rank:u8}
#[derive(Debug,Deserialize)]
pub struct Event{kind:Kind,pub goal:u32,min_weight:u32,max_misses:u8,pub coins:u64,pub materials:u32,pub deal:Deal}
#[derive(Debug,Deserialize)]
struct Chapter{region:u8,offset_ticks:u32,events:[Event;2]}
#[derive(Deserialize)]
struct Rules{cycle_ticks:u32,active_ticks:u32,discount_percent:u64,deal_standing:u8,chapters:[Chapter;REGIONS]}
fn rules()->&'static Rules{
    static DATA:OnceLock<Rules>=OnceLock::new();
    DATA.get_or_init(||{
        let r:Rules=serde_json::from_str(include_str!("../../../web/festivals.json")).expect("festival catalog");
        assert_eq!((r.cycle_ticks,r.active_ticks,r.discount_percent,r.deal_standing),(24000,18000,80,3));
        for(i,c)in r.chapters.iter().enumerate(){
            assert_eq!((c.region,c.offset_ticks),(i as u8,i as u32*4800));
            for(j,e)in c.events.iter().enumerate(){
                assert!(e.min_weight>0&&e.coins>0&&e.coins<=75&&e.materials<=3);
                match (&e.kind,j){(Kind::Haul,0)=>assert!(e.goal>=e.min_weight&&e.goal<=2400&&e.max_misses==255),(Kind::Precision,1)=>assert!(e.goal==2&&e.max_misses==0),_=>panic!("festival kind order")}
                assert!((1..=6).contains(&e.deal.item)&&e.deal.quantity==2);
                let idx=(e.deal.item-1) as usize;
                let price=[12u64,28,65,35,45,50][idx];
                assert_eq!(e.deal.coins,(price*u64::from(e.deal.quantity)*r.discount_percent).div_ceil(100));
                assert_eq!(e.deal.rank,[1,2,4,1,2,2][idx]);
            }
        }
        r
    })
}
pub struct Schedule{pub window:u32,pub active:bool,pub event:&'static Event}
pub fn schedule(region:u8,tick:u32)->Option<Schedule>{
    let r=rules();let c=r.chapters.get(region as usize)?;
    let t=u64::from(tick)+u64::from(c.offset_ticks);
    let w=(t/u64::from(r.cycle_ticks)) as u32;
    Some(Schedule{window:w,active:t%u64::from(r.cycle_ticks)<u64::from(r.active_ticks),event:&c.events[(w%2) as usize]})
}
#[derive(Clone,Copy,Default,Debug)]
struct Progress{joined:u32,progress:u32,bought:u32,wins:u16,claimed:bool}
static EMPTY_ROWS:[Progress;REGIONS]=[Progress{joined:0,progress:0,bought:0,wins:0,claimed:false};REGIONS];
#[derive(Default,Debug)]
pub struct Book{rows:Option<Box<[Progress;REGIONS]>>,active:u8}
impl Book{
    #[inline]
    fn rows(&self)->&[Progress;REGIONS]{self.rows.as_deref().unwrap_or(&EMPTY_ROWS)}
    #[inline]
    fn rows_mut(&mut self)->&mut [Progress;REGIONS]{self.rows.get_or_insert_with(||Box::new(EMPTY_ROWS))}
    // Window+1 gives zero a natural unjoined/unpurchased sentinel.
    // Wire row: status, progress, purchased in this window, lifetime claims.
    // Status 0 unjoined, 1 joined, 2 ready, 3 claimed.
    pub fn row(&self,region:u8,tick:u32)->[u32;4]{
        let Some(s)=schedule(region,tick)else{return [0;4];};
        let p=&self.rows()[region as usize];let current=p.joined==s.window+1;
        let status=if !current{0}else if p.claimed{3}else if p.progress>=s.event.goal{2}else{1};
        [status,if current{p.progress}else{0},u32::from(p.bought==s.window+1),u32::from(p.wins)]
    }
    pub fn join(&mut self,region:u8,window:u32,tick:u32,licensed:bool)->Result<(),&'static str>{
        let s=schedule(region,tick).ok_or("Unknown festival.")?;
        if !licensed{return Err("Earn the skiff license first.");}
        if window!=s.window{return Err("Festival rotated. Refresh the board.");}
        if !s.active{return Err("This festival has entered its claim-only period.");}
        if self.rows()[region as usize].joined>=window+1{return Err("Already enrolled this festival.");}
        let p=&mut self.rows_mut()[region as usize];
        p.joined=window+1;p.progress=0;p.claimed=false;self.active|=1<<region;Ok(())
    }
    pub fn credit(&mut self,e:Credit,misses:u8,tick:u32){
        if self.active==0||!e.won||e.role!=1||!matches!(e.species,1..=16|22..=33){return;}
        let Some(fish)=crate::species::definition(e.species)else{return;};
        let region=fish.region;
        if region>=REGIONS as u8||self.active&(1<<region)==0{return;}
        let s=schedule(region,tick).expect("festival region");
        let p=&mut self.rows.as_deref_mut().expect("active festival storage")[region as usize];
        if p.joined!=s.window+1||!s.active||p.claimed{self.active&=!(1<<region);return;}
        let d=s.event;
        if e.weight<d.min_weight||misses>d.max_misses||crate::progression::reward(e)==0{return;}
        let amount=match d.kind{Kind::Haul=>e.weight,Kind::Precision=>1};
        p.progress=p.progress.saturating_add(amount).min(d.goal);
        if p.progress==d.goal{self.active&=!(1<<region);}
    }
    pub fn claim(&mut self,region:u8,window:u32,tick:u32,licensed:bool,cash:&mut u64,materials:&mut u32)->Result<(),&'static str>{
        let s=schedule(region,tick).ok_or("Unknown festival.")?;
        if !licensed{return Err("Earn the skiff license first.");}
        if window!=s.window{return Err("Festival rotated. Unclaimed rewards have expired.");}
        let p=&self.rows()[region as usize];
        if p.joined!=window+1||p.claimed||p.progress<s.event.goal{return Err("Complete the festival objective before claiming.");}
        let c=cash.checked_add(s.event.coins).ok_or("Coin balance is full.")?;
        let m=materials.checked_add(s.event.materials).ok_or("Material stock is full.")?;
        let p=&mut self.rows.as_deref_mut().expect("joined festival storage")[region as usize];
        *cash=c;*materials=m;p.claimed=true;p.wins=p.wins.saturating_add(1);self.active&=!(1<<region);Ok(())
    }
    pub fn prepare_deal(&self,region:u8,window:u32,tick:u32,licensed:bool,standing:u8,rank:u8,cash:u64)->Result<&'static Deal,&'static str>{
        let s=schedule(region,tick).ok_or("Unknown festival.")?;
        if !licensed{return Err("Earn the skiff license first.");}
        if window!=s.window||!s.active{return Err("The traveling merchant's offer has ended.");}
        if standing<rules().deal_standing{return Err("Earn 3 local standing first.");}
        if self.rows()[region as usize].bought>=window+1{return Err("Already purchased this festival's pack.");}
        let d=&s.event.deal;
        if rank<d.rank{return Err("Cultivation rank too low for this supply.");}
        if cash<d.coins{return Err("Not enough coins.");}
        Ok(d)
    }
    pub fn complete_deal(&mut self,region:u8,window:u32){self.rows_mut()[region as usize].bought=window+1;}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn festival_default_reads_and_rejected_claims_do_not_allocate() {
        let mut b=Book::default();
        let s=schedule(1,0).unwrap();
        let mut cash=0;let mut materials=0;
        assert_eq!(b.row(1,0),[0;4]);
        assert!(b.claim(1,s.window,0,true,&mut cash,&mut materials).is_err());
        b.credit(catch(5,1000),0,0);
        assert!(b.rows.is_none());
        b.complete_deal(1,s.window);
        assert!(b.rows.is_some());
        assert_eq!(b.row(1,0),[0,0,1,0]);
    }
    fn catch(species:u8,weight:u32)->Credit{Credit{species,weight,role:1,score:100,total:100,won:true,owner_won:true,discovery:false}}
    #[test]
    fn festival_windows_credit_and_grace_are_bounded(){
        let mut b=Book::default();
        let s=schedule(0,0).unwrap();assert_eq!(s.window,0);assert!(s.active);
        assert!(schedule(0,17999).unwrap().active);assert!(!schedule(0,18000).unwrap().active);
        assert_eq!(schedule(0,24000).unwrap().window,1);
        assert!(!schedule(4,0).unwrap().active);assert!(schedule(4,4800).unwrap().active);
        assert!(schedule(4,u32::MAX).is_some()&&schedule(5,0).is_none());
        let e=catch(1,200);
        b.credit(e,0,0);assert_eq!(b.row(0,0),[0;4]);
        assert!(b.join(0,0,0,false).is_err());assert!(b.join(0,1,0,true).is_err());
        b.join(0,0,0,true).unwrap();assert!(b.join(0,0,0,true).is_err());
        for e in [Credit{role:2,..e},Credit{role:3,..e},Credit{won:false,..e},Credit{score:10,..e},Credit{weight:49,..e},catch(5,300),catch(17,1000000)]{b.credit(e,0,1);}
        assert_eq!(b.row(0,1),[1,0,0,0]);
        for _ in 0..4{b.credit(e,1,2);}
        assert_eq!(b.row(0,2),[2,450,0,0]);
        let(mut cash,mut mats)=(0,0);
        let mut full=u64::MAX;assert!(b.claim(0,0,18000,true,&mut full,&mut mats).is_err());
        b.claim(0,0,18000,true,&mut cash,&mut mats).unwrap();assert_eq!((cash,mats),(25,1));
        assert!(b.claim(0,0,18001,true,&mut cash,&mut mats).is_err());
        assert_eq!(b.row(0,24000),[0,0,0,1]);
        b.join(0,1,24000,true).unwrap();b.credit(e,1,24001);assert_eq!(b.row(0,24001)[1],0);
        b.credit(e,0,24002);assert_eq!(b.row(0,24002)[1],1);
        b.credit(e,0,42000);assert_eq!(b.row(0,42000),[1,1,0,1]);
        assert!(b.claim(0,1,42000,true,&mut cash,&mut mats).is_err());
        assert!(b.claim(0,1,48000,true,&mut cash,&mut mats).is_err());
        assert!(b.join(0,2,66000,true).is_err());
    }
    #[test]
    fn merchant_gate_is_window_local_and_does_not_consume_stock_until_commit(){
        let mut b=Book::default();
        for(region,tick)in [(0,0),(1,0),(2,0),(3,0),(4,4800)]{
            let s=schedule(region,tick).unwrap();let w=s.window;let d=&s.event.deal;
            assert!(b.prepare_deal(region,w,tick,false,99,8,1000).is_err());
            assert!(b.prepare_deal(region,w,tick,true,2,8,1000).is_err());
            assert!(b.prepare_deal(region,w,tick,true,3,d.rank-1,1000).is_err());
            assert!(b.prepare_deal(region,w,tick,true,3,8,d.coins-1).is_err());
            assert!(b.prepare_deal(region,w+1,tick,true,3,8,1000).is_err());
            assert_eq!(b.prepare_deal(region,w,tick,true,3,8,1000).unwrap().item,d.item);
            assert_eq!(b.row(region,tick)[2],0);b.complete_deal(region,w);
            assert_eq!(b.row(region,tick)[2],1);assert!(b.prepare_deal(region,w,tick,true,3,8,1000).is_err());
            assert!(b.prepare_deal(region,w+1,tick+24000,true,3,8,1000).is_ok());
        }
    }
}
