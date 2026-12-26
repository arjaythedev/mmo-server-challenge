//! Session-persistent, bounded parties. Account tokens never cross the party wire.
//! No periodic scans, movement changes, or implicit encounter membership.
use std::{collections::HashMap,sync::Arc};
use serde::Deserialize;
use serde_json::{json,Value};

pub const CAP:usize=5;
const INVITE_TICKS:u32=1200;
const INVITE_GAP:u32=100;

#[derive(Clone,Copy,Debug,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Manage{Leave,Kick,Transfer,Disband}
#[derive(Debug)]
struct Member{key:Arc<str>,seat:u32,online:Option<u32>}
#[derive(Debug)]
struct Invitation{key:Arc<str>,target:u32,from:u32,nonce:u32,expires:u32}
#[derive(Debug)]
struct Party{revision:u32,leader:u32,next_seat:u32,members:Vec<Member>,pending:Option<Invitation>,next_invite_at:u32}
impl Party{
    fn online(&self)->Vec<u32>{self.members.iter().filter_map(|m|m.online).collect()}
    fn member(&self,key:&str)->Option<&Member>{self.members.iter().find(|m|m.key.as_ref()==key)}
    fn leader(&self,key:&str)->bool{self.member(key).is_some_and(|m|m.seat==self.leader)}
}
#[derive(Default)]
pub struct Book{
    parties:HashMap<u32,Party>,
    membership:HashMap<Arc<str>,u32>,
    incoming:HashMap<Arc<str>,u32>,
    next_party:u32,
    next_invite:u32,
    serial:u64,
    capacity:usize,
}
type Change=Result<Vec<u32>,&'static str>;
impl Book{
    // Parties keep the original cap; guilds use the same audited membership primitives.
    pub(crate) fn with_capacity(capacity:usize)->Self{assert!((CAP..=8).contains(&capacity));Self{capacity,..Self::default()}}
    fn capacity(&self)->usize{if self.capacity==0{CAP}else{self.capacity}}
    pub(crate) fn seat(&self,key:&str)->Option<u32>{Some(self.parties.get(&self.id(key)?)?.member(key)?.seat)}
    pub(crate) fn seats(&self,id:u32)->Option<Vec<u32>>{Some(self.parties.get(&id)?.members.iter().map(|m|m.seat).collect())}
    pub fn id(&self,key:&str)->Option<u32>{self.membership.get(key).copied()}
    pub fn identity(&self,key:&str)->Option<(u32,u32)>{
        let id=self.id(key)?;Some((id,self.parties.get(&id)?.revision))
    }
    pub fn charter_roster(&self,key:&str)->Option<(&str,Vec<&str>)>{
        let p=self.parties.get(&self.id(key)?)?;
        let leader=p.members.iter().find(|m|m.seat==p.leader)?;
        Some((leader.key.as_ref(),p.members.iter().map(|m|m.key.as_ref()).collect()))
    }
    pub fn ranking_roster(&self,key:&str)->Option<(u32,u32,Vec<String>)>{
        let id=self.id(key)?;let p=self.parties.get(&id)?;
        if !p.leader(key)||p.members.len()<2{return None;}
        Some((id,p.revision,p.members.iter().map(|m|m.key.to_string()).collect()))
    }
    pub fn contains(&self,id:u32,key:&str)->bool{self.id(key)==Some(id)}
    pub fn online_members(&self,id:u32,key:&str)->Option<Vec<u32>>{
        if !self.contains(id,key){return None;}
        self.parties.get(&id).map(Party::online)
    }
    fn changed(&mut self){self.serial=self.serial.saturating_add(1);}
    // Invitations are lazily expired. At most one inbound per account and one
    // outbound per party; a disconnect, disband or membership change cancels it.
    fn clear(&mut self,id:u32,notify:&mut Vec<u32>){
        if let Some(p)=self.parties.get_mut(&id){
            if let Some(i)=p.pending.take(){
                self.incoming.remove(&i.key);
                notify.extend(p.online());notify.push(i.target);
            }
        }
    }
    pub fn view(&self,key:&str,request:Option<u32>,message:Option<&str>)->Value{
        let party=self.membership.get(key).copied();
        let invitation=self.incoming.get(key).and_then(|id|self.parties.get(id).and_then(|p|p.pending.as_ref().map(|i|json!({"party":id,"nonce":i.nonce,"from":i.from,"expires":i.expires}))));
        if let Some((id,p))=party.and_then(|id|self.parties.get(&id).map(|p|(id,p))){
            let me=p.member(key).expect("party index");
            let members:Vec<_>=p.members.iter().map(|m|json!([m.seat,m.online])).collect();
            let outgoing=p.pending.as_ref().map(|i|json!({"target":i.target,"expires":i.expires}));
            json!({"type":"party_state","serial":self.serial,"request":request,"message":message,"party":id,"revision":p.revision,
                "self_seat":me.seat,"leader":p.leader,"members":members,"incoming":invitation,"outgoing":outgoing})
        }else{
            json!({"type":"party_state","serial":self.serial,"request":request,"message":message,"party":0,"revision":0,
                "self_seat":0,"leader":0,"members":[],"incoming":invitation,"outgoing":null})
        }
    }
    pub fn connect(&mut self,key:&str,connection:u32)->Vec<u32>{
        let Some(id)=self.membership.get(key).copied()else{return vec![];};
        let p=self.parties.get_mut(&id).expect("party index");
        let m=p.members.iter_mut().find(|m|m.key.as_ref()==key).expect("party member");
        if m.online==Some(connection){return vec![];}
        m.online=Some(connection);
        let notify=p.online();self.changed();notify
    }
    pub fn disconnect(&mut self,key:&str)->Vec<u32>{
        let mut notify=vec![];
        if let Some(id)=self.incoming.get(key).copied(){self.clear(id,&mut notify);}
        if let Some(id)=self.membership.get(key).copied(){
            let p=self.parties.get_mut(&id).expect("party index");
            let m=p.members.iter_mut().find(|m|m.key.as_ref()==key).expect("party member");
            let leader=m.seat==p.leader;m.online=None;
            notify.extend(p.online());
            if leader{self.clear(id,&mut notify);}
            self.changed();
        }else if !notify.is_empty(){self.changed();}
        notify
    }
    pub fn create(&mut self,key:&str,connection:u32,tick:u32)->Change{
        if self.membership.contains_key(key){return Err("Leave your current party first.");}
        let mut notify=vec![connection];
        if let Some(id)=self.incoming.get(key).copied(){
            if self.parties.get(&id).and_then(|p|p.pending.as_ref()).is_some_and(|i|tick<i.expires){
                return Err("Accept or decline your invitation first.");
            }
            self.clear(id,&mut notify);
        }
        let id=self.next_party.checked_add(1).ok_or("Party ID limit reached.")?;
        self.next_party=id;
        let key:Arc<str>=Arc::from(key);
        self.parties.insert(id,Party{revision:1,leader:1,next_seat:2,members:vec![Member{key:key.clone(),seat:1,online:Some(connection)}],pending:None,next_invite_at:0});
        self.membership.insert(key,id);self.changed();Ok(notify)
    }
    fn checked(&self,key:&str,id:u32,revision:u32,leader:bool)->Result<&Party,&'static str>{
        if self.membership.get(key).copied()!=Some(id){return Err("You are not in that party.");}
        let p=self.parties.get(&id).ok_or("That party is gone.")?;
        if p.revision!=revision{return Err("Party membership changed. Review the roster.");}
        if leader&&!p.leader(key){return Err("Only the party leader can do that.");}
        Ok(p)
    }
    pub fn invite(&mut self,key:&str,id:u32,revision:u32,target:&str,target_connection:u32,from:u32,tick:u32)->Change{
        let p=self.checked(key,id,revision,true)?;
        if key==target||self.membership.contains_key(target){return Err("That angler already belongs to a party.");}
        if p.members.len()>=self.capacity(){return Err("Party is full.");}
        if p.pending.as_ref().is_some_and(|i|tick<i.expires){return Err("Wait for the current invitation to be answered.");}
        if tick<p.next_invite_at{return Err("Wait five seconds between invitations.");}
        if let Some(other)=self.incoming.get(target).copied(){
            if self.parties.get(&other).and_then(|p|p.pending.as_ref()).is_some_and(|i|tick<i.expires){
                return Err("That angler already has a pending invitation.");
            }
        }
        let nonce=self.next_invite.checked_add(1).ok_or("Invitation limit reached.")?;
        let expires=tick.checked_add(INVITE_TICKS).ok_or("Server clock limit reached.")?;
        let mut notify=vec![];
        self.clear(id,&mut notify);
        if let Some(other)=self.incoming.get(target).copied(){self.clear(other,&mut notify);}
        self.next_invite=nonce;
        let p=self.parties.get_mut(&id).unwrap();
        let target:Arc<str>=Arc::from(target);
        p.pending=Some(Invitation{key:target.clone(),target:target_connection,from,nonce,expires});
        p.next_invite_at=tick.saturating_add(INVITE_GAP);
        self.incoming.insert(target,id);notify.extend(p.online());notify.push(target_connection);
        self.changed();Ok(notify)
    }
    pub fn inviter(&self,key:&str,id:u32,nonce:u32)->Option<u32>{
        if self.incoming.get(key).copied()!=Some(id){return None;}
        let i=self.parties.get(&id)?.pending.as_ref()?;
        if i.key.as_ref()==key&&i.nonce==nonce{Some(i.from)}else{None}
    }
    pub fn answer(&mut self,key:&str,connection:u32,id:u32,nonce:u32,accept:bool,tick:u32)->Change{
        if self.incoming.get(key).copied()!=Some(id){return Err("No matching party invitation.");}
        let p=self.parties.get(&id).ok_or("Party no longer exists.")?;
        let i=p.pending.as_ref().filter(|i|i.key.as_ref()==key&&i.target==connection&&i.nonce==nonce).ok_or("Invitation changed.")?;
        if accept&&(tick>=i.expires||self.membership.contains_key(key)||p.members.len()>=self.capacity()){return Err("Invitation expired or party unavailable.");}
        let mut notify=vec![connection];
        if !accept{self.clear(id,&mut notify);self.changed();return Ok(notify);}
        let next=p.revision.checked_add(1).ok_or("Party revision limit reached.")?;
        let seat=p.next_seat;
        let next_seat=seat.checked_add(1).ok_or("Party member ID limit reached.")?;
        // Retain the already-validated invitation identity. Both new
        // membership references use that allocation; no token is copied.
        let key=i.key.clone();
        self.clear(id,&mut notify);
        let p=self.parties.get_mut(&id).unwrap();
        p.members.push(Member{key:key.clone(),seat,online:Some(connection)});p.next_seat=next_seat;p.revision=next;
        self.membership.insert(key,id);notify.extend(p.online());self.changed();Ok(notify)
    }
    pub fn manage(&mut self,key:&str,id:u32,revision:u32,op:Manage,seat:Option<u32>)->Change{
        let p=self.checked(key,id,revision,!matches!(op,Manage::Leave))?;
        let my_seat=p.member(key).unwrap().seat;
        let chosen=match op{
            Manage::Leave=>my_seat,
            Manage::Disband=>my_seat,
            Manage::Kick|Manage::Transfer=>{
                let seat=seat.ok_or("Choose a party member.")?;
                if seat==my_seat{return Err("Choose another party member.");}
                let m=p.members.iter().find(|m|m.seat==seat).ok_or("Member no longer belongs to this party.")?;
                if matches!(op,Manage::Transfer)&&m.online.is_none(){return Err("Choose an online member for leadership.");}
                seat
            }
        };
        let next=p.revision.checked_add(1).ok_or("Party revision limit reached.")?;
        let mut notify=p.online();self.clear(id,&mut notify);
        if matches!(op,Manage::Disband){
            let p=self.parties.remove(&id).unwrap();
            for m in p.members{self.membership.remove(&m.key);}
        }else{
            let p=self.parties.get_mut(&id).unwrap();
            p.revision=next;
            if matches!(op,Manage::Transfer){p.leader=chosen;}else{
                let i=p.members.iter().position(|m|m.seat==chosen).unwrap();
                let m=p.members.remove(i);self.membership.remove(&m.key);
                if p.members.is_empty(){self.parties.remove(&id);}
                else if p.leader==chosen{
                    p.leader=p.members.iter().find(|m|m.online.is_some()).unwrap_or(&p.members[0]).seat;
                }
            }
        }
        self.changed();Ok(notify)
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn roster_and_indexes_share_invitation_identity_without_leaking_tokens() {
        let mut b=Book::default();
        b.create("private-a",1,0).unwrap();
        assert!(Arc::ptr_eq(&b.parties[&1].members[0].key,b.membership.get_key_value("private-a").unwrap().0));
        b.invite("private-a",1,1,"private-b",2,1,0).unwrap();
        let invited=b.parties[&1].pending.as_ref().unwrap().key.clone();
        assert!(Arc::ptr_eq(&invited,b.incoming.get_key_value("private-b").unwrap().0));
        b.answer("private-b",2,1,1,true,1).unwrap();
        assert!(b.incoming.is_empty());
        assert!(Arc::ptr_eq(&invited,&b.parties[&1].members[1].key));
        assert!(Arc::ptr_eq(&invited,b.membership.get_key_value("private-b").unwrap().0));
        assert!(!b.view("private-b",None,None).to_string().contains("private-"));
        b.manage("private-a",1,2,Manage::Disband,None).unwrap();
        assert_eq!(Arc::strong_count(&invited),1);
    }
    #[test]
    fn parties_are_account_bound_bounded_and_replay_safe(){
        let mut b=Book::default();
        assert!(b.create("secret-a",10,0).is_ok());
        assert!(b.create("secret-a",10,1).is_err());
        assert!(b.invite("secret-a",1,1,"secret-a",10,10,0).is_err());
        b.invite("secret-a",1,1,"secret-b",20,10,0).unwrap();
        assert!(b.invite("secret-a",1,1,"secret-c",30,10,1).is_err());
        assert!(b.answer("secret-c",30,1,1,true,1).is_err());
        assert!(b.answer("secret-b",21,1,1,true,1).is_err());
        assert!(b.answer("secret-b",20,1,1,true,1200).is_err());
        b.answer("secret-b",20,1,1,false,1200).unwrap();
        b.invite("secret-a",1,1,"secret-b",20,10,1201).unwrap();
        assert!(b.answer("secret-b",20,1,1,true,1202).is_err());
        b.answer("secret-b",20,1,2,true,1202).unwrap();
        assert!(b.answer("secret-b",20,1,2,true,1203).is_err());
        assert!(b.invite("secret-b",1,2,"secret-c",30,20,1302).is_err());
        assert!(b.manage("secret-b",1,2,Manage::Kick,Some(1)).is_err());
        assert!(b.manage("secret-a",1,1,Manage::Kick,Some(2)).is_err());
        for (j,key) in ["secret-c","secret-d","secret-e"].into_iter().enumerate(){
            let tick=1400+j as u32*100;
            b.invite("secret-a",1,2+j as u32,key,30+j as u32,10,tick).unwrap();
            b.answer(key,30+j as u32,1,3+j as u32,true,tick+1).unwrap();
        }
        assert!(b.invite("secret-a",1,5,"secret-f",40,10,2000).is_err());
        let view=b.view("secret-a",None,None);
        assert_eq!(view["members"].as_array().unwrap().len(),5);
        assert!(!view.to_string().contains("secret-"));
        b.disconnect("secret-b");
        assert_eq!(b.view("secret-a",None,None)["members"][1],json!([2,null]));
        assert!(b.manage("secret-a",1,5,Manage::Transfer,Some(2)).is_err());
        b.connect("secret-b",99);
        assert_eq!(b.view("secret-b",None,None)["self_seat"],2);
        assert_eq!(b.view("secret-a",None,None)["members"][1],json!([2,99]));
        b.manage("secret-a",1,5,Manage::Transfer,Some(2)).unwrap();
        assert!(b.manage("secret-a",1,6,Manage::Kick,Some(3)).is_err());
        b.manage("secret-b",1,6,Manage::Kick,Some(3)).unwrap();
        assert_eq!(b.view("secret-c",None,None)["party"],0);
        b.manage("secret-b",1,7,Manage::Leave,None).unwrap();
        assert_eq!(b.view("secret-a",None,None)["leader"],1);
        b.manage("secret-a",1,8,Manage::Disband,None).unwrap();
        assert_eq!(b.parties.len(),0);assert!(b.membership.is_empty()&&b.incoming.is_empty());
    }
    #[test]
    fn disconnect_and_expired_invitations_do_not_reserve_forever(){
        let mut b=Book::default();b.create("a",1,0).unwrap();b.create("b",2,0).unwrap();
        b.invite("a",1,1,"c",3,1,10).unwrap();
        assert!(b.invite("b",2,1,"c",3,2,11).is_err());
        assert!(b.create("c",3,11).is_err());
        b.invite("b",2,1,"c",3,2,1210).unwrap();
        assert!(b.parties[&1].pending.is_none());
        assert!(b.answer("c",3,1,1,true,1211).is_err());
        b.disconnect("b");assert!(b.incoming.is_empty());
        b.connect("b",22);
        b.invite("b",2,1,"c",3,22,1400).unwrap();
        b.disconnect("c");assert!(b.parties[&2].pending.is_none());
        b.invite("b",2,1,"c",33,22,1500).unwrap();
        b.answer("c",33,2,4,true,1501).unwrap();
        b.disconnect("b");assert_eq!(b.view("c",None,None)["leader"],1);
        b.connect("b",222);b.manage("b",2,2,Manage::Leave,None).unwrap();
        assert_eq!(b.view("c",None,None)["leader"],2);
    }
}
