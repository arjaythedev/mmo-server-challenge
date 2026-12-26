//! Bounded, transient social chat. No history, scheduler or tick-loop scans.
use serde::{Deserialize,Serialize};

pub const MAX_BYTES:usize=160;
pub const LOCAL_RADIUS:f32=100.;
pub const LOCAL_LIMIT:usize=24;
pub const CANDIDATE_LIMIT:usize=384;
const SEND_GAP:u32=40;
const RECEIVE_WINDOW:u32=100;
const RECEIVE_LIMIT:u8=8;
const INGRESS_LIMIT:u8=12;
const DELIVERY_LIMIT:u8=96;

#[derive(Clone,Copy,Debug,PartialEq,Eq,Deserialize,Serialize)]
#[serde(rename_all="snake_case")]
pub enum Channel{Local,Party}
pub struct Submission{
    pub sender:u32,pub name:String,pub channel:Channel,pub party:Option<u32>,
    pub request:u32,pub text:String,pub nearby:Vec<u32>,
}
pub fn text(raw:&str)->Result<&str,&'static str>{
    if raw.len()>MAX_BYTES{return Err("Messages may contain at most 160 UTF-8 bytes.");}
    if raw.chars().any(|c|c.is_control()||matches!(c,'\u{061c}'|'\u{200b}'|'\u{200e}'|'\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}')){
        return Err("Use one line of ordinary text.");
    }
    let clean=raw.trim();
    if clean.is_empty(){return Err("Enter a message first.");}
    Ok(clean)
}
// This lives in the account, so a reconnect cannot reset the send limit.
#[derive(Clone,Copy,Default)]
pub struct Rate{last:Option<u32>,receive_window:u32,received:u8}
impl Rate{
    pub fn send(&mut self,tick:u32)->bool{
        if self.last.is_some_and(|t|tick.saturating_sub(t)<SEND_GAP){return false;}
        self.last=Some(tick);true
    }
    pub fn receive(&mut self,tick:u32)->bool{
        let w=tick/RECEIVE_WINDOW;
        if self.receive_window!=w{self.receive_window=w;self.received=0;}
        if self.received>=RECEIVE_LIMIT{return false;}
        self.received+=1;true
    }
}
// All counters reset lazily, only when chat is actually requested.
#[derive(Default)]
pub struct Ingress{tick:u32,count:u8}
impl Ingress{
    pub fn allow(&mut self,last:&mut Option<u32>,tick:u32)->bool{
        if last.is_some_and(|t|tick.saturating_sub(t)<20){return false;}
        if self.tick!=tick{self.tick=tick;self.count=0;}
        if self.count>=INGRESS_LIMIT{return false;}
        *last=Some(tick);self.count+=1;true
    }
}
#[derive(Default)]
pub struct Budget{tick:u32,delivered:u8,serial:u64}
impl Budget{
    pub fn next(&mut self)->u64{self.serial=self.serial.saturating_add(1);self.serial}
    pub fn available(&mut self,tick:u32)->bool{
        if self.tick!=tick{self.tick=tick;self.delivered=0;}
        self.delivered<DELIVERY_LIMIT
    }
    pub fn delivered(&mut self){self.delivered+=1;}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn text_is_byte_bounded_and_rejects_multiline_and_spoof_controls(){
        assert_eq!(text("  Gone fishing 🎣  "),Ok("Gone fishing 🎣"));
        assert!(text(&"é".repeat(80)).is_ok());assert!(text(&"é".repeat(81)).is_err());
        for s in ["","   ","a\nb","a\rb","a\tb","a\u{0000}b","a\u{202e}b","a\u{200b}b","a\u{2066}b","a\u{2028}b"]{assert!(text(s).is_err());}
        assert_eq!(text("<b>literal</b>"),Ok("<b>literal</b>"));
    }
    #[test]
    fn send_receive_and_ingress_limits_reset_only_at_their_boundaries(){
        let mut rate=Rate::default();assert!(rate.send(0));assert!(!rate.send(39));assert!(rate.send(40));
        for _ in 0..8{assert!(rate.receive(99));}assert!(!rate.receive(99));assert!(rate.receive(100));
        let mut ingress=Ingress::default();let mut last=None;
        assert!(ingress.allow(&mut last,1));assert!(!ingress.allow(&mut last,20));
        for _ in 0..11{assert!(ingress.allow(&mut None,1));}assert!(!ingress.allow(&mut None,1));
        assert!(ingress.allow(&mut last,21));
        let mut b=Budget::default();assert_eq!(b.next(),1);
        for _ in 0..96{assert!(b.available(2));b.delivered();}assert!(!b.available(2));assert!(b.available(3));assert_eq!(b.next(),2);
    }
}
