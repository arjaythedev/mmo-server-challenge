//! Personal social preferences and bounded cross-system incoming invitation budget.
use serde::Serialize;
pub const IGNORE_CAP:usize=16;
pub const HELPER_TICKS:u32=600;
const WINDOW:u32=100;
const INCOMING_CAP:u8=4;
#[derive(Clone,Serialize)]
pub struct Ignored{pub slot:u32,pub name:String,#[serde(skip_serializing)] key:String}
pub struct Safety{
    pub revision:u32,pub invites:bool,pub local_chat:bool,pub ignored:Vec<Ignored>,
    next_slot:u32,window:u32,received:u8,last_request:Option<u32>,
}
impl Default for Safety{
    fn default()->Self{Self{revision:0,invites:true,local_chat:true,ignored:vec![],next_slot:0,window:0,received:0,last_request:None}}
}
impl Safety{
    pub fn ignores(&self,key:&str)->bool{self.ignored.iter().any(|r|r.key==key)}
    pub fn allow(&mut self,tick:u32)->bool{
        if self.last_request.is_some_and(|t|tick.saturating_sub(t)<20){return false;}
        self.last_request=Some(tick);true
    }
    pub fn can_receive(&self,tick:u32)->bool{self.window!=tick/WINDOW||self.received<INCOMING_CAP}
    pub fn received(&mut self,tick:u32){
        let w=tick/WINDOW;if self.window!=w{self.window=w;self.received=0;}
        self.received=self.received.saturating_add(1);
    }
    fn next(&self,revision:u32)->Result<u32,&'static str>{
        if revision!=self.revision{return Err("Social preferences changed. Refresh first.");}
        self.revision.checked_add(1).ok_or("Preference revision limit reached.")
    }
    pub fn set(&mut self,revision:u32,invites:bool,local_chat:bool)->Result<(),&'static str>{
        let next=self.next(revision)?;self.invites=invites;self.local_chat=local_chat;self.revision=next;Ok(())
    }
    pub fn ignore(&mut self,revision:u32,key:&str,name:&str)->Result<(),&'static str>{
        let next=self.next(revision)?;
        if self.ignores(key){return Err("Already ignored.");}
        if self.ignored.len()>=IGNORE_CAP{return Err("Ignore list full. Remove an entry first.");}
        let slot=self.next_slot.checked_add(1).ok_or("Ignore slot limit reached.")?;
        let clean=if !name.is_empty()&&name.len()<=16&&name.bytes().all(|b|b.is_ascii_alphanumeric()||b" _-.".contains(&b)){name}else{"Angler"};
        self.ignored.push(Ignored{slot,name:clean.to_owned(),key:key.to_owned()});self.next_slot=slot;self.revision=next;Ok(())
    }
    pub fn unignore(&mut self,revision:u32,slot:u32)->Result<(),&'static str>{
        let next=self.next(revision)?;
        let i=self.ignored.iter().position(|r|r.slot==slot).ok_or("Ignore entry not found.")?;
        self.ignored.remove(i);self.revision=next;Ok(())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn settings_revision_and_ignore_slots_are_bounded_and_private(){
        let mut s=Safety::default();assert!(s.invites&&s.local_chat);
        s.set(0,false,true).unwrap();assert!(s.set(0,true,false).is_err());
        for i in 0..16{s.ignore(s.revision,&format!("secret{i}"),"Fisher").unwrap();}
        assert!(s.ignore(s.revision,"overflow","Fisher").is_err());
        assert!(s.ignores("secret0"));assert!(!serde_json::to_string(&s.ignored).unwrap().contains("secret"));
        s.unignore(s.revision,1).unwrap();assert!(!s.ignores("secret0"));
        s.ignore(s.revision,"new","<img>").unwrap();assert_eq!(s.ignored.last().unwrap().slot,17);assert_eq!(s.ignored.last().unwrap().name,"Angler");
        assert!(s.unignore(s.revision,1).is_err());
    }
    #[test]fn receive_budget_spans_invitation_types_and_resets_lazily(){
        let mut s=Safety::default();for _ in 0..4{assert!(s.can_receive(99));s.received(99);}
        assert!(!s.can_receive(99));assert!(s.can_receive(100));s.received(100);assert!(s.can_receive(100));
        assert!(s.allow(0));assert!(!s.allow(19));assert!(s.allow(20));
    }
}
