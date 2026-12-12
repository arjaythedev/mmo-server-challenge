//! Nearby, two-party exchange. Offers are immutable at a confirmation revision.
//! No escrow, global market, timers or unbounded inventory scans.
use std::collections::HashMap;
use serde::{Deserialize,Serialize};
pub const MAX_COINS:u32=1000;
pub const MAX_MATERIALS:u32=100;
pub const RECEIVE_LIMIT:usize=256;
const INVITE_TICKS:u32=600;
const TRADE_TICKS:u32=2400;
pub type Item=(u32,u32,u8);
pub fn transferable(s:u8)->bool{matches!(s,1..=16|22..=33)}
#[derive(Clone,Copy,Debug,PartialEq,Eq,Serialize,Deserialize)]
pub struct Selection{pub revision:u32,pub index:u32}
#[derive(Clone,Copy,Debug,PartialEq,Eq,Serialize)]
pub struct Fish{pub selection:Selection,pub item:Item}
#[derive(Clone,Copy,Debug,Default,PartialEq,Eq,Serialize)]
pub struct Offer{pub coins:u32,pub materials:u32,pub fish:Option<Fish>}
impl Offer{fn empty(self)->bool{self.coins==0&&self.materials==0&&self.fish.is_none()}}
#[derive(Clone,Copy)]
pub struct Wallet<'a>{pub cash:u64,pub materials:u32,pub revision:u32,pub bag:&'a [Item]}
impl Wallet<'_>{
    fn select(self,s:Selection)->Result<(usize,Item),&'static str>{
        if s.revision!=self.revision{return Err("Creel changed. Select the catch again.");}
        let slot=self.bag.len().checked_sub(1).and_then(|i|i.checked_sub(s.index as usize)).ok_or("Catch unavailable.")?;
        let item=self.bag[slot];
        if !transferable(item.2){return Err("Only ordinary and tide-local catches can be traded.");}
        Ok((slot,item))
    }
    pub fn offer(self,coins:u32,materials:u32,fish:Option<Selection>)->Result<Offer,&'static str>{
        if coins>MAX_COINS||materials>MAX_MATERIALS{return Err("Offer exceeds trade limits.");}
        if self.cash<u64::from(coins)||self.materials<materials{return Err("Insufficient coins or materials.");}
        Ok(Offer{coins,materials,fish:fish.map(|s|self.select(s).map(|(_,item)|Fish{selection:s,item})).transpose()?})
    }
    fn validate(self,o:Offer)->Result<Option<usize>,&'static str>{
        let current=self.offer(o.coins,o.materials,o.fish.map(|f|f.selection))?;
        if current!=o{return Err("Offered catch changed. Start a new trade.");}
        o.fish.map(|f|self.select(f.selection).map(|(slot,_)|slot)).transpose()
    }
}
#[derive(Clone,Copy,Debug)]
pub struct Delta{pub cash:u64,pub materials:u32,pub revision:u32,pub remove:Option<usize>,pub incoming:Option<Item>}
pub fn plan(wallets:[Wallet<'_>;2],offers:[Offer;2])->Result<[Delta;2],&'static str>{
    if offers.iter().all(|o|o.empty()){return Err("Both offers are empty.");}
    let one=|i:usize|->Result<Delta,&'static str>{
        let w=wallets[i];let o=offers[i];let incoming=offers[1-i];
        let remove=w.validate(o)?;
        let cash=(w.cash-u64::from(o.coins)).checked_add(u64::from(incoming.coins)).ok_or("Recipient coin balance is full.")?;
        let materials=(w.materials-o.materials).checked_add(incoming.materials).ok_or("Recipient material stock is full.")?;
        if incoming.fish.is_some()&&w.bag.len()-(if remove.is_some(){1}else{0})>=RECEIVE_LIMIT{return Err("Recipient creel has no trade space (256 catches).");}
        let revision=if remove.is_some()||incoming.fish.is_some(){w.revision.checked_add(1).ok_or("Creel revision limit reached.")?}else{w.revision};
        Ok(Delta{cash,materials,revision,remove,incoming:incoming.fish.map(|f|f.item)})
    };
    Ok([one(0)?,one(1)?])
}
#[derive(Clone,Debug,Serialize)]
pub struct Session{pub id:u32,pub revision:u32,pub players:[u32;2],pub expires:u32,pub accepted:bool,pub offers:[Offer;2],pub confirmed:[bool;2]}
impl Session{
    pub fn side(&self,id:u32)->Option<usize>{self.players.iter().position(|&p|p==id)}
    pub fn other(&self,id:u32)->Option<u32>{Some(self.players[1-self.side(id)?])}
}
#[derive(Clone,Copy,Default)]
pub struct Rate{last:Option<u32>,invite:Option<u32>}
impl Rate{
    pub fn allow(&mut self,tick:u32)->bool{
        if self.last.is_some_and(|t|tick.saturating_sub(t)<20){return false;}self.last=Some(tick);true
    }
    pub fn invite(&mut self,tick:u32)->bool{
        if self.invite.is_some_and(|t|tick.saturating_sub(t)<100){return false;}self.invite=Some(tick);true
    }
}
#[derive(Default)]
pub struct Book{links:HashMap<u32,u32>,sessions:HashMap<u32,Session>,next:u32,pub serial:u64}
impl Book{
    fn changed(&mut self){self.serial=self.serial.saturating_add(1);}
    pub fn current(&self,id:u32,tick:u32)->Option<&Session>{self.sessions.get(self.links.get(&id)?).filter(|s|tick<s.expires)}
    pub fn clear(&mut self,id:u32)->Option<Session>{
        let s=self.sessions.remove(&self.links.remove(&id)?)?;
        if let Some(other)=s.other(id){self.links.remove(&other);}
        self.changed();Some(s)
    }
    pub fn expire(&mut self,id:u32,tick:u32)->Option<Session>{
        if self.links.contains_key(&id)&&self.current(id,tick).is_none(){self.clear(id)}else{None}
    }
    pub fn invite(&mut self,id:u32,target:u32,tick:u32)->Result<(),&'static str>{
        if id==target||self.links.contains_key(&id)||self.links.contains_key(&target){return Err("An angler already has a trade or invitation.");}
        let next=self.next.checked_add(1).ok_or("Trade ID limit reached.")?;
        let expires=tick.checked_add(INVITE_TICKS).ok_or("Server clock limit reached.")?;
        self.next=next;self.links.insert(id,next);self.links.insert(target,next);
        self.sessions.insert(next,Session{id:next,revision:1,players:[id,target],expires,accepted:false,offers:[Offer::default();2],confirmed:[false;2]});
        self.changed();Ok(())
    }
    pub fn checked(&self,id:u32,target:u32,trade:u32,revision:Option<u32>,tick:u32)->Result<&Session,&'static str>{
        let s=self.current(id,tick).filter(|s|s.id==trade&&s.other(id)==Some(target)).ok_or("Trade expired or changed.")?;
        if revision.is_some_and(|v|v!=s.revision){return Err("Offer changed. Review both sides again.");}
        Ok(s)
    }
    pub fn answer(&mut self,id:u32,target:u32,trade:u32,revision:u32,accept:bool,tick:u32)->Result<(),&'static str>{
        let s=self.checked(id,target,trade,Some(revision),tick)?;
        if s.accepted||s.players[1]!=id{return Err("Only the invited angler may answer.");}
        if !accept{self.clear(id);return Ok(());}
        let expires=tick.checked_add(TRADE_TICKS).ok_or("Server clock limit reached.")?;
        let s=self.sessions.get_mut(&trade).unwrap();s.accepted=true;s.revision=2;s.expires=expires;self.changed();Ok(())
    }
    pub fn edit(&mut self,id:u32,target:u32,trade:u32,revision:u32,offer:Offer,tick:u32)->Result<(),&'static str>{
        let s=self.checked(id,target,trade,Some(revision),tick)?;
        if !s.accepted{return Err("Accept the invitation first.");}
        let side=s.side(id).unwrap();
        let next=s.revision.checked_add(1).ok_or("Offer revision limit reached.")?;
        let s=self.sessions.get_mut(&trade).unwrap();s.offers[side]=offer;s.revision=next;s.confirmed=[false;2];self.changed();Ok(())
    }
    pub fn confirm(&mut self,id:u32,target:u32,trade:u32,revision:u32,tick:u32)->Result<bool,&'static str>{
        let s=self.checked(id,target,trade,Some(revision),tick)?;
        if !s.accepted{return Err("Accept the invitation first.");}
        if s.offers.iter().all(|o|o.empty()){return Err("Both offers are empty.");}
        let side=s.side(id).unwrap();if s.confirmed[side]{return Err("You already confirmed this offer.");}
        let s=self.sessions.get_mut(&trade).unwrap();s.confirmed[side]=true;let done=s.confirmed.iter().all(|&b|b);
        self.changed();Ok(done)
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn wallet(bag:&[Item],cash:u64,mats:u32,revision:u32)->Wallet<'_>{Wallet{cash,materials:mats,revision,bag}}
    #[test]
    fn consent_revision_expiration_and_cleanup(){
        let mut b=Book::default();b.invite(1,2,0).unwrap();
        assert!(b.invite(2,3,0).is_err());assert!(b.answer(1,2,1,1,true,1).is_err());
        assert!(b.answer(2,1,1,1,true,600).is_err());assert!(b.expire(1,600).is_some());
        b.invite(1,2,601).unwrap();b.answer(2,1,2,1,true,602).unwrap();
        let o=Offer{coins:10,..Default::default()};
        b.edit(1,2,2,2,o,603).unwrap();assert!(!b.confirm(1,2,2,3,604).unwrap());
        b.edit(2,1,2,3,o,605).unwrap();assert_eq!(b.current(1,605).unwrap().confirmed,[false;2]);
        assert!(b.confirm(2,1,2,3,606).is_err());assert!(!b.confirm(2,1,2,4,606).unwrap());
        assert!(b.confirm(2,1,2,4,607).is_err());assert!(b.confirm(1,2,2,4,608).unwrap());
        b.clear(2);assert!(b.current(1,609).is_none());assert!(b.current(2,609).is_none());
    }
    #[test]
    fn atomic_plan_checks_both_sides_and_preserves_exact_catches(){
        let a=[(100,10,1),(200,20,18),(300,30,22)];
        let b=[(400,40,2)];
        let w=[wallet(&a,50,5,7),wallet(&b,100,10,8)];
        assert!(w[0].offer(1,0,Some(Selection{revision:7,index:1})).is_err());
        assert!(w[0].offer(0,0,Some(Selection{revision:6,index:0})).is_err());
        let o=[w[0].offer(10,2,Some(Selection{revision:7,index:0})).unwrap(),w[1].offer(30,3,Some(Selection{revision:8,index:0})).unwrap()];
        let d=plan(w,o).unwrap();
        assert_eq!((d[0].cash,d[0].materials,d[0].revision,d[0].remove,d[0].incoming),(70,6,8,Some(2),Some(b[0])));
        assert_eq!((d[1].cash,d[1].materials,d[1].revision,d[1].remove,d[1].incoming),(80,9,9,Some(0),Some(a[2])));
        assert!(plan([wallet(&a,9,5,7),w[1]],o).is_err());assert!(plan([wallet(&a,50,5,8),w[1]],o).is_err());
        assert!(plan([wallet(&a,u64::MAX,5,7),w[1]],o).is_err());assert!(plan([wallet(&a,50,u32::MAX,7),w[1]],o).is_err());
        let full=vec![(100,10,1);RECEIVE_LIMIT];
        assert!(plan([w[0],wallet(&full,100,10,8)],[o[0],Offer::default()]).is_err());
        assert!(plan(w,[Offer::default();2]).is_err());
        assert_eq!(a[2],(300,30,22));assert_eq!(b[0],(400,40,2));
    }
    #[test]
    fn rate_limits_are_account_scoped(){
        let mut r=Rate::default();assert!(r.allow(0));assert!(!r.allow(19));assert!(r.allow(20));
        assert!(r.invite(20));assert!(!r.invite(119));assert!(r.invite(120));
    }
}
