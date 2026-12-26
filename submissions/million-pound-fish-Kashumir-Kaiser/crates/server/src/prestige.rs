//! Non-destructive prestige cycles, and personal legendary trophy records.
use crate::progression::Credit;
use serde::Deserialize;
use std::sync::OnceLock;
#[derive(Deserialize)]
struct Tier{catches:u8,legends:u8,solo:u8,coins:u64,materials:u32}
fn tiers()->&'static [Tier;3]{
 static DATA:OnceLock<[Tier;3]>=OnceLock::new();
 DATA.get_or_init(||{
  let t:[Tier;3]=serde_json::from_str(include_str!("../../../web/prestige.json")).expect("prestige");
  for(i,v)in t.iter().enumerate(){assert_eq!(v.catches,(i as u8+1)*10);assert_eq!(v.legends,[2,4,9][i]);assert_eq!(v.solo,i as u8+1);assert!(v.coins<=2000&&v.materials<=40);}
  t
 })
}
fn bit(species:u8)->u16{match species{17..=21=>1<<(species-17),50..=53=>1<<(species-45),_=>0}}
#[derive(Default)]
pub struct Book{level:u8,active:bool,generation:u8,catches:u8,legends:u16,solo:u8,trophies:u16,perfect:u16,ascended:u8,last_read:Option<u32>,last_write:Option<u32>}
impl Book{
 pub fn allow(&mut self,tick:u32,write:bool)->bool{let t=if write{&mut self.last_write}else{&mut self.last_read};if t.is_some_and(|v|tick.saturating_sub(v)<20){return false;}*t=Some(tick);true}
 pub fn ticket(&self)->Option<u8>{self.active.then_some(self.generation)}
 pub fn snapshot(&self)->(u8,bool,u8,u8,u16,u8,u16,u16,u8){(self.level,self.active,self.generation,self.catches,self.legends,self.solo,self.trophies,self.perfect,self.ascended)}
 pub fn start(&mut self,expected:u8,qualified:bool)->Result<(),&'static str>{
  if !qualified{return Err("Claim Ocean Sovereign and all seven mastery codices first.");}
  if self.generation!=expected||self.active||self.level>=3{return Err("Prestige cycle changed or already complete.");}
  self.generation+=1;self.active=true;self.catches=0;self.legends=0;self.solo=0;Ok(())
 }
 pub fn credit(&mut self,e:Credit,solo:bool,misses:u8,ascended:bool,ticket:Option<u8>){
  if e.role!=1||!e.won||!e.owner_won||crate::progression::reward(e)==0{return;}
  let b=bit(e.species);
  self.trophies|=b;
  if solo&&misses==0{self.perfect|=b;}
  if ascended&&(18..=21).contains(&e.species){self.ascended|=1<<(e.species-18);}
  if !self.active||ticket!=Some(self.generation){return;}
  let t=&tiers()[self.level as usize];
  self.catches=self.catches.saturating_add(1).min(t.catches);
  self.legends|=b;
  if solo&&e.species==17{self.solo=self.solo.saturating_add(1).min(t.solo);}
 }
 pub fn claim(&mut self,expected:u8,qualified:bool,cash:&mut u64,material:&mut u32)->Result<(),&'static str>{
  if !qualified||!self.active||expected!=self.generation||self.level>=3{return Err("No matching eligible prestige cycle.");}
  let t=&tiers()[self.level as usize];
  if self.catches<t.catches||self.legends.count_ones()<u32::from(t.legends)||self.solo<t.solo{return Err("Complete all three legacy feats first.");}
  let coins=cash.checked_add(t.coins).ok_or("Coin balance is full.")?;let mats=material.checked_add(t.materials).ok_or("Material stock is full.")?;
  *cash=coins;*material=mats;self.level+=1;self.active=false;Ok(())
 }
}
#[cfg(test)]
mod tests{
 use super::*;
 fn e(species:u8)->Credit{Credit{species,weight:10000,role:1,score:150,total:150,won:true,owner_won:true,discovery:false}}
 #[test]fn cycles_require_new_casts_and_atomic_once_only_rewards(){
  let mut b=Book::default();let(mut cash,mut mats)=(0,0);
  b.credit(e(17),true,0,false,None);assert_eq!(b.trophies,1);assert_eq!(b.perfect,1);assert_eq!(b.solo,0);
  assert!(b.start(0,false).is_err());b.start(0,true).unwrap();assert!(b.start(0,true).is_err());
  b.credit(e(17),true,0,false,None);assert_eq!(b.catches,0);
  for i in 0..3{
   let ticket=b.ticket();let generation=b.generation;
   for species in [17,18,19,20,21,50,51,52,53]{b.credit(e(species),true,0,true,ticket);}
   for _ in 0..30{b.credit(e(17),true,0,false,ticket);}
   let mut full=u32::MAX;assert!(b.claim(generation,true,&mut cash,&mut full).is_err());
   assert_eq!(b.level,i);b.claim(generation,true,&mut cash,&mut mats).unwrap();assert!(b.claim(generation,true,&mut cash,&mut mats).is_err());
   if i<2{b.start(generation,true).unwrap();assert_eq!(b.catches,0);assert_eq!(b.legends,0);}
  }
  assert_eq!((b.level,cash,mats,b.trophies,b.perfect,b.ascended),(3,3500,70,511,511,15));assert!(b.start(3,true).is_err());
 }
}
