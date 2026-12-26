//! One-time codex collections. All proof comes from learned techniques and
//! existing settled proficiency; no duplicate counters or tick work.
use serde::Deserialize;
use std::sync::OnceLock;
use crate::progression::Record;
pub const COUNT:usize=7;
const ALL_SEALS:u8=0x3f;

#[derive(Debug,Deserialize)]
struct Definition{id:u8,required:u8,coins:u64,materials:u32,region:u8,parts:u32}
struct Catalog{defs:[Definition;COUNT],masks:[u32;COUNT]}
fn catalog()->&'static Catalog{
    static DATA:OnceLock<Catalog>=OnceLock::new();
    DATA.get_or_init(||{
        let defs:[Definition;COUNT]=serde_json::from_str(include_str!("../../../web/mastery-collections.json")).expect("mastery collection catalog");
        let mut masks=[0u32;COUNT];
        for id in 1..=crate::skills::COUNT as u8{
            let skill=crate::skills::definition(id).expect("skill");
            let group=crate::skills::collection_group(skill);
            assert!((1..=6).contains(&group));
            let bit=1u32<<(id-1);masks[(group-1) as usize]|=bit;masks[6]|=bit;
        }
        assert_eq!(masks[6],crate::skills::ALL_MASK);
        for(i,d)in defs.iter().enumerate(){
            assert_eq!(d.id as usize,i+1);
            assert_eq!(d.required,[6,6,6,6,4,4,32][i]);
            assert_eq!(u32::from(d.required),masks[i].count_ones());
            assert_eq!(d.region,if i<4{i as u8+1}else{0});
            assert!(d.coins>0&&d.coins<=1600&&d.materials>0&&d.materials<=40);
            assert!(if d.region==0{d.parts==0}else{d.parts>0&&d.parts<=7});
        }
        Catalog{defs,masks}
    })
}
#[derive(Default,Debug)]
pub struct Book{claimed:u8,last_claim:Option<u32>}
impl Book{
    pub fn claimed(&self)->u8{self.claimed}
    pub fn allow(&mut self,tick:u32)->bool{
        if self.last_claim.is_some_and(|last|tick.saturating_sub(last)<20){return false;}
        self.last_claim=Some(tick);true
    }
    pub fn claim(&mut self,id:u8,p:&Record,learned:u32,licensed:bool,cash:&mut u64,materials:&mut u32,parts:&mut [u32;4])->Result<(),&'static str>{
        let i=id.checked_sub(1).map(usize::from).filter(|&i|i<COUNT).ok_or("Unknown mastery collection.")?;
        if !licensed{return Err("Earn the skiff license first.");}
        let c=catalog();let d=&c.defs[i];let bit=1u8<<i;
        if self.claimed&bit!=0{return Err("This collection seal is already claimed.");}
        if id==7&&self.claimed&ALL_SEALS!=ALL_SEALS{return Err("Claim all six lineage seals first.");}
        let mask=c.masks[i];
        if learned&mask!=mask||p.mastered_mask(mask)!=mask{return Err("Learn and perfect every technique in this collection first.");}
        let coins=cash.checked_add(d.coins).ok_or("Coin balance is full.")?;
        let stock=materials.checked_add(d.materials).ok_or("Material stock is full.")?;
        let mut next_parts=*parts;
        if d.region!=0{
            let slot=(d.region-1) as usize;
            next_parts[slot]=next_parts[slot].checked_add(d.parts).ok_or("Regional part stock is full.")?;
        }
        *cash=coins;*materials=stock;*parts=next_parts;self.claimed|=bit;Ok(())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn group_masks_cover_every_exact_technique_once(){
        let c=catalog();let mut union=0;
        for(i,&mask)in c.masks[..6].iter().enumerate(){
            assert_eq!(mask&union,0);union|=mask;
            assert_eq!(mask.count_ones(),if i<4{6}else{4});
        }
        assert_eq!(union,crate::skills::ALL_MASK);
        assert_eq!(c.masks[0],(1<<0)|(1<<4)|(1<<8)|(1<<12)|(1<<16)|(1<<20));
        assert_eq!(c.masks[4],0x0f00_0000);assert_eq!(c.masks[5],0xf000_0000);
    }
    #[test]
    fn mastery_seals_require_both_unlock_and_perfection_and_pay_atomically(){
        let mut b=Book::default();let mut p=Record::default();
        let(mut cash,mut mats,mut parts)=(0,0,[0;4]);
        let all=crate::skills::ALL_MASK;
        assert!(b.claim(1,&p,all,true,&mut cash,&mut mats,&mut parts).is_err());
        p.technique_xp=[75;crate::skills::COUNT];
        assert!(b.claim(0,&p,all,true,&mut cash,&mut mats,&mut parts).is_err());
        assert!(b.claim(8,&p,all,true,&mut cash,&mut mats,&mut parts).is_err());
        assert!(b.claim(1,&p,all,false,&mut cash,&mut mats,&mut parts).is_err());
        assert!(b.claim(1,&p,all&!1,true,&mut cash,&mut mats,&mut parts).is_err());
        p.technique_xp[0]=74;assert!(b.claim(1,&p,all,true,&mut cash,&mut mats,&mut parts).is_err());p.technique_xp[0]=75;
        assert!(b.claim(7,&p,all,true,&mut cash,&mut mats,&mut parts).is_err());
        let mut full=[u32::MAX,0,0,0];assert!(b.claim(1,&p,all,true,&mut cash,&mut mats,&mut full).is_err());
        assert_eq!((cash,mats,full,b.claimed()),(0,0,[u32::MAX,0,0,0],0));
        for id in 1..=7{b.claim(id,&p,all,true,&mut cash,&mut mats,&mut parts).unwrap();assert!(b.claim(id,&p,all,true,&mut cash,&mut mats,&mut parts).is_err());}
        assert_eq!((cash,mats,parts,b.claimed()),(4700,120,[4,5,6,7],127));
        assert!(b.allow(0));assert!(!b.allow(19));assert!(b.allow(20));
    }
}
