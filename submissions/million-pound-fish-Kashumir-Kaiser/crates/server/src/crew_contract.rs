//! Account-bound legendary charters, with no global contract map or timers.
use serde::{Deserialize,Serialize};
use std::sync::OnceLock;
pub const COUNT:usize=9;
pub fn phase_mask(species:u8)->u8{if species==crate::species::LEVIATHAN{(1u8<<crate::balance::LEVIATHAN_PHASES)-1}else{7}}
pub const QUALITY:u16=100;
#[derive(Debug,Deserialize)]
pub struct Definition{pub id:u8,pub species:u8,pub coins:u64,pub materials:u32,pub combo:bool}
fn catalog()->&'static [Definition;COUNT]{
    static DATA:OnceLock<[Definition;COUNT]>=OnceLock::new();
    DATA.get_or_init(||{
        let defs:[Definition;COUNT]=serde_json::from_str(include_str!("../../../web/crew-contracts.json")).expect("crew contracts");
        for (i,d) in defs.iter().enumerate(){
            assert_eq!(d.id as usize,i+1);assert_eq!(d.species,[18,19,20,21,50,51,52,53,17][i]);
            assert!(crate::species::definition(d.species).is_some()&&d.coins>0&&d.materials>0);assert_eq!(d.combo,i>=6);
        }
        defs
    })
}
pub fn definition(id:u8)->Option<&'static Definition>{catalog().get(id.checked_sub(1)? as usize)}
#[derive(Clone,Copy,Debug,PartialEq,Eq,Serialize)]
pub struct Charter{pub party:u32,pub revision:u32,pub nonce:u32,pub contract:u8}
impl Charter{
    pub fn identity(self)->(u32,u32){(self.party,self.revision)}
    pub fn current(self,identity:Option<(u32,u32)>)->bool{identity==Some(self.identity())}
}
#[derive(Default)]
pub struct Book{pub charter:Option<Charter>,pub signed:Option<Charter>,earned:u16,claimed:u16,last_request:Option<u32>}
impl Book{
    pub fn allow(&mut self,tick:u32)->bool{
        if self.last_request.is_some_and(|t|tick.saturating_sub(t)<20){return false;}
        self.last_request=Some(tick);true
    }
    pub fn masks(&self)->[u16;2]{[self.earned,self.claimed]}
    pub fn earn(&mut self,id:u8)->bool{
        if definition(id).is_none(){return false;}
        let bit=1u16<<(id-1);
        if (self.earned|self.claimed)&bit!=0{return false;}
        self.earned|=bit;true
    }
    pub fn claim(&mut self,id:u8,cash:&mut u64,materials:&mut u32)->Result<(),&'static str>{
        let d=definition(id).ok_or("Unknown contract.")?;let bit=1u16<<(id-1);
        if self.claimed&bit!=0{return Err("Reward already claimed.");}
        if self.earned&bit==0{return Err("Complete a qualifying crew victory first.");}
        let next_cash=cash.checked_add(d.coins).ok_or("Coin balance is full.")?;
        let next_materials=materials.checked_add(d.materials).ok_or("Material stock is full.")?;
        *cash=next_cash;*materials=next_materials;self.earned&=!bit;self.claimed|=bit;Ok(())
    }
}
pub struct Run{pub charter:Charter,signed:Vec<String>,pub combo:bool}
#[derive(Clone,Copy)]
pub struct Participant<'a>{pub key:&'a str,pub role:u8,pub score:u32,pub phases:u8,pub signed:bool}
impl Run{
    pub fn start(charter:Charter,key:&str,species:u8,signed:Vec<String>)->Option<Self>{
        if definition(charter.contract)?.species!=species||!(2..=5).contains(&signed.len())||!signed.iter().any(|k|k==key){return None;}
        Some(Self{charter,signed,combo:false})
    }
    pub fn includes(&self,key:&str)->bool{self.signed.iter().any(|s|s==key)}
    pub fn qualifies(&self,live:Option<Charter>,species:u8,owner_won:bool,departed:bool,members:&[Participant<'_>])->bool{
        let Some(d)=definition(self.charter.contract)else{return false;};
        if live!=Some(self.charter)||d.species!=species||!owner_won||departed||!(2..=5).contains(&members.len())||d.combo&&!self.combo{return false;}
        if members[0].role!=1||members[0].score<=10||members[1..].iter().any(|m|m.role!=2){return false;}
        let total=members.iter().map(|m|u64::from(m.score)).sum::<u64>();
        let phases=phase_mask(species);
        members.iter().enumerate().all(|(i,m)|m.signed&&self.includes(m.key)&&m.phases&phases==phases&&m.score>0&&u64::from(m.score)*20>=total&&
            !members[..i].iter().any(|other|other.key==m.key))
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn charter(contract:u8)->Charter{Charter{party:1,revision:2,nonce:3,contract}}
    fn member(key:&str,role:u8,score:u32)->Participant<'_>{Participant{key,role,score,phases:7,signed:true}}
    #[test]
    fn all_contracts_require_precast_signers_all_phases_and_unchanged_charter(){
        for id in 1..=COUNT as u8{
            let d=definition(id).unwrap();let c=charter(id);
            assert!(Run::start(c,"a",d.species,vec!["a".into()]).is_none());
            let mut r=Run::start(c,"a",d.species,vec!["a".into(),"b".into()]).unwrap();
            let a=Participant{phases:phase_mask(d.species),..member("a",1,500)};let b=Participant{phases:phase_mask(d.species),..member("b",2,200)};
            assert_eq!(r.qualifies(Some(c),d.species,true,false,&[a,b]),!d.combo);
            r.combo=true;assert!(r.qualifies(Some(c),d.species,true,false,&[a,b]));
            if d.species==17{assert!(!r.qualifies(Some(c),d.species,true,false,&[a,Participant{phases:7,..b}]));assert!(!r.qualifies(Some(c),d.species,true,false,&[a,Participant{phases:15,..b}]));}
            assert!(!r.qualifies(Some(Charter{revision:3,..c}),d.species,true,false,&[a,b]));
            assert!(!r.qualifies(Some(Charter{nonce:4,..c}),d.species,true,false,&[a,b]));
            assert!(!r.qualifies(Some(c),d.species,false,false,&[a,b]));
            assert!(!r.qualifies(Some(c),d.species,true,true,&[a,b]));
            assert!(!r.qualifies(Some(c),d.species,true,false,&[a]));
            for bad in [Participant{phases:6,..b},Participant{score:1,..b},Participant{signed:false,..b},Participant{role:3,..b},Participant{key:"c",..b},Participant{key:"a",..b}]{
                assert!(!r.qualifies(Some(c),d.species,true,false,&[a,bad]));
            }
        }
    }
    #[test]
    fn rewards_are_independent_of_party_and_atomic_once_per_account(){
        let mut b=Book::default();let(mut cash,mut mats)=(0,0);
        assert!(b.allow(0));assert!(!b.allow(19));assert!(b.allow(20));
        assert!(!b.earn(0));assert!(b.claim(1,&mut cash,&mut mats).is_err());
        assert!(b.earn(1));assert!(!b.earn(1));assert_eq!(b.masks(),[1,0]);
        let mut full=u32::MAX;assert!(b.claim(1,&mut cash,&mut full).is_err());assert_eq!(cash,0);
        assert_eq!(b.masks(),[1,0]);b.claim(1,&mut cash,&mut mats).unwrap();
        assert_eq!((cash,mats),(120,3));assert_eq!(b.masks(),[0,1]);assert!(!b.earn(1));
        assert!(b.claim(1,&mut cash,&mut mats).is_err());assert_eq!((cash,mats),(120,3));
        assert!(b.earn(9));assert_eq!(b.masks(),[256,1]);
    }
}
