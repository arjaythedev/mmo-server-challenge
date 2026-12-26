//! Consensual precision duels. No economic rewards or progression credit.
use std::collections::HashMap;
use serde::Serialize;
pub const ROUNDS:u32=4;
pub const CHECKS:[u8;4]=[0,2,3,4];
const INVITE_TICKS:u32=600;
const INVITE_GAP:u32=100;
const MATCH_GAP:u32=1200;
#[derive(Clone,Copy,Debug,Serialize)]
pub struct Offer{pub from:u32,pub to:u32,pub nonce:u32,pub expires:u32}
impl Offer{
    pub fn other(self,id:u32)->u32{if id==self.from{self.to}else{self.from}}
}
#[derive(Default)]
pub struct Book{offers:HashMap<u32,Offer>,next:u32}
impl Book{
    pub fn current(&self,id:u32,tick:u32)->Option<Offer>{self.offers.get(&id).copied().filter(|o|tick<o.expires)}
    pub fn clear(&mut self,id:u32)->Option<Offer>{
        let o=self.offers.remove(&id)?;self.offers.remove(&o.other(id));Some(o)
    }
    pub fn invite(&mut self,from:u32,to:u32,tick:u32)->Result<Offer,&'static str>{
        if from==to||self.current(from,tick).is_some()||self.current(to,tick).is_some(){return Err("An angler already has an outstanding duel invitation.");}
        let nonce=self.next.checked_add(1).ok_or("Invitation limit reached.")?;
        let expires=tick.checked_add(INVITE_TICKS).ok_or("Server clock limit reached.")?;
        self.clear(from);self.clear(to);self.next=nonce;
        let o=Offer{from,to,nonce,expires};self.offers.insert(from,o);self.offers.insert(to,o);Ok(o)
    }
    pub fn answer(&self,id:u32,other:u32,nonce:u32,accept:bool,tick:u32)->Result<Offer,&'static str>{
        let o=self.current(id,tick).filter(|o|o.nonce==nonce&&o.other(id)==other).ok_or("Invitation expired or changed.")?;
        if accept&&o.to!=id{return Err("Only the invited angler can accept.");}
        Ok(o)
    }
}
#[derive(Clone,Copy,Default,Debug)]
pub struct Record{pub wins:u32,pub losses:u32,pub draws:u32,pub incomplete:u32,pub ready_at:u32,next_invite:u32}
impl Record{
    pub fn invite(&mut self,tick:u32)->bool{
        if tick<self.next_invite{return false;}self.next_invite=tick.saturating_add(INVITE_GAP);true
    }
    pub fn ready(&self,tick:u32)->bool{tick>=self.ready_at}
    pub fn begin(&mut self,tick:u32){self.ready_at=tick.saturating_add(MATCH_GAP);}
    pub fn row(&self)->[u32;5]{[self.wins,self.losses,self.draws,self.incomplete,self.ready_at]}
    pub fn finish(&mut self,outcome:Outcome){
        let n=match outcome{Outcome::Win=>&mut self.wins,Outcome::Loss=>&mut self.losses,Outcome::Draw=>&mut self.draws,Outcome::Incomplete=>&mut self.incomplete};
        *n=n.saturating_add(1);
    }
}
#[derive(Clone,Copy,Debug,PartialEq,Eq,Serialize)]
#[serde(rename_all="snake_case")]
pub enum Outcome{Win,Loss,Draw,Incomplete}
pub fn result(a:u32,b:u32,a_hits:u8,b_hits:u8)->[Outcome;2]{
    use Outcome::*;
    if a_hits<3||b_hits<3{return [Incomplete;2];}
    match a.cmp(&b){std::cmp::Ordering::Greater=>[Win,Loss],std::cmp::Ordering::Less=>[Loss,Win],std::cmp::Ordering::Equal=>[Draw;2]}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn consent_is_nonce_bound_expiring_and_exclusive(){
        let mut b=Book::default();let o=b.invite(1,2,0).unwrap();
        assert!(b.invite(1,3,0).is_err());assert!(b.invite(3,2,0).is_err());
        assert!(b.answer(1,2,o.nonce,true,1).is_err());assert!(b.answer(3,1,o.nonce,true,1).is_err());
        assert!(b.answer(2,1,o.nonce+1,true,1).is_err());assert!(b.answer(2,1,o.nonce,true,600).is_err());
        let next=b.invite(3,2,600).unwrap();assert!(b.current(1,600).is_none());
        assert_eq!(b.answer(2,3,next.nonce,true,601).unwrap().nonce,next.nonce);
        assert_eq!(b.clear(2).unwrap().from,3);assert!(b.current(3,601).is_none());
        assert!(b.invite(3,3,602).is_err());
    }
    #[test]
    fn only_two_verified_performances_record_a_result(){
        use Outcome::*;
        assert_eq!(result(600,599,4,4),[Win,Loss]);assert_eq!(result(400,401,3,3),[Loss,Win]);
        assert_eq!(result(450,450,3,4),[Draw,Draw]);assert_eq!(result(600,0,4,0),[Incomplete,Incomplete]);
        let mut r=Record::default();assert!(r.invite(0));assert!(!r.invite(99));assert!(r.invite(100));
        r.begin(100);assert!(!r.ready(1299));assert!(r.ready(1300));r.finish(Win);r.finish(Incomplete);
        assert_eq!(r.row(),[1,0,0,1,1300]);
    }
}
