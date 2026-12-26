//! Persistent optional skiff customization. Nothing here changes movement,
//! core USE, ferry prices, terrain access, or periodic player broadcasts.
use serde::Deserialize;
use std::sync::OnceLock;
pub const COUNT:usize=7;
const ALL:u8=(1<<COUNT)-1;
#[derive(Clone,Copy,Debug,Default,Deserialize)]
#[serde(default)]
pub struct Effects{pub rare:u32,pub tension:u8,pub recovery:u8,pub focus:u8}
#[derive(Debug,Deserialize)]
struct Item{id:u8,slot:u8,coins:u64,materials:u32,min_rank:u8,#[serde(default)] effects:Effects}
fn catalog()->&'static [Item;COUNT]{
    static DATA:OnceLock<[Item;COUNT]>=OnceLock::new();
    DATA.get_or_init(||{
        let defs:[Item;COUNT]=serde_json::from_str(include_str!("../../../web/skiff.json")).expect("skiff catalog");
        for (i,d) in defs.iter().enumerate(){
            assert_eq!(d.id as usize,i+1);assert_eq!(d.slot,u8::from(i>=4));
            assert!(d.coins>0&&d.min_rank<=8);
            let e=d.effects;
            assert!(e.rare<=5&&e.tension<=8&&e.recovery<=1&&e.focus<=10);
            let count=u8::from(e.rare>0)+u8::from(e.tension>0)+u8::from(e.recovery>0)+u8::from(e.focus>0);
            assert_eq!(count,u8::from(d.slot==0));
            assert_eq!(d.materials>0,d.slot==0);
        }
        defs
    })
}
fn item(id:u8)->Option<&'static Item>{id.checked_sub(1).and_then(|i|catalog().get(i as usize))}
#[derive(Default,Debug)]
pub struct Rig{owned:u8,active:[u8;2],pub revision:u32}
impl Rig{
    pub fn snapshot(&self)->(u8,u8,u8,u32){(self.owned,self.active[0],self.active[1],self.revision)}
    fn owns(&self,id:u8)->bool{item(id).is_some()&&self.owned&(1u8<<(id-1))!=0}
    fn next(&self,revision:u32)->Result<u32,&'static str>{
        if revision!=self.revision{return Err("Skiff loadout changed. Review your equipment.");}
        self.revision.checked_add(1).ok_or("Transaction limit reached.")
    }
    pub fn buy(&mut self,id:u8,revision:u32,licensed:bool,rank:u8,cash:&mut u64,materials:&mut u32)->Result<(),&'static str>{self.buy_at(id,revision,licensed,rank,cash,materials,false)}
    pub fn buy_local(&mut self,id:u8,revision:u32,licensed:bool,rank:u8,cash:&mut u64,materials:&mut u32)->Result<(),&'static str>{self.buy_at(id,revision,licensed,rank,cash,materials,true)}
    fn buy_at(&mut self,id:u8,revision:u32,licensed:bool,rank:u8,cash:&mut u64,materials:&mut u32,local:bool)->Result<(),&'static str>{
        let next=self.next(revision)?;
        let d=item(id).ok_or("Unknown skiff item.")?;
        if !licensed||rank<d.min_rank{return Err("Skiff license or cultivation requirement not met.");}
        if self.owns(id){return Err("You already own this skiff item.");}
        let coins=if local{crate::specialist::labor(d.coins)}else{d.coins};
        if *cash<coins||*materials<d.materials{return Err("Not enough coins or materials.");}
        *cash-=coins;*materials-=d.materials;self.owned|=1u8<<(id-1);self.revision=next;Ok(())
    }
    pub fn equip(&mut self,slot:u8,id:u8,revision:u32,licensed:bool)->Result<(),&'static str>{
        let next=self.next(revision)?;
        if !licensed{return Err("Earn your skiff license first.");}
        if slot>=2{return Err("Unknown skiff slot.");}
        if id!=0&&(!self.owns(id)||item(id).unwrap().slot!=slot){return Err("Skiff item not owned or wrong slot.");}
        if self.active[slot as usize]==id{return Err("Skiff slot unchanged.");}
        self.active[slot as usize]=id;self.revision=next;Ok(())
    }
    // Snapshot on cast/join only. Docks, land and submerged encounters do
    // not benefit from a surface skiff utility.
    pub fn effects(&self,layer:u8)->Effects{
        if layer!=1{return Effects::default();}
        item(self.active[0]).map_or_else(Effects::default,|d|d.effects)
    }
    #[cfg(feature="devtools")]
    pub fn dev_everything()->Self{Self{owned:ALL,active:[0;2],revision:0}}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn purchases_and_slots_are_atomic_and_revision_bound(){
        let mut b=Rig::default();let(mut cash,mut mat)=(1000,40);
        for (licensed,rank,id,rev) in [(false,8,1,0),(true,1,1,0),(true,8,255,0),(true,8,1,1)]{
            assert!(b.buy(id,rev,licensed,rank,&mut cash,&mut mat).is_err());
        }
        assert_eq!((cash,mat,b.snapshot()),(1000,40,(0,0,0,0)));
        b.buy(1,0,true,2,&mut cash,&mut mat).unwrap();
        assert_eq!((cash,mat),(740,30));assert!(b.buy(1,0,true,8,&mut cash,&mut mat).is_err());
        assert!(b.buy(1,1,true,8,&mut cash,&mut mat).is_err());
        assert!(b.equip(1,1,1,true).is_err());assert!(b.equip(0,2,1,true).is_err());
        assert!(b.equip(0,1,1,false).is_err());b.equip(0,1,1,true).unwrap();
        b.buy(5,2,true,8,&mut cash,&mut mat).unwrap();b.equip(1,5,3,true).unwrap();
        assert_eq!(b.snapshot(),(17,1,5,4));assert_eq!((cash,mat),(660,30));
        assert_eq!(b.effects(1).rare,5);
        for l in [0,2,3]{assert_eq!(b.effects(l).rare,0);}
        assert!(b.equip(0,0,3,true).is_err());b.equip(0,0,4,true).unwrap();assert_eq!(b.snapshot(),(17,0,5,5));
    }
    #[test]
    fn shipyard_discount_retains_rank_material_and_revision_gates(){
        let mut b=Rig::default();let(mut cash,mut mat)=(500,10);
        assert!(b.buy_local(1,0,false,8,&mut cash,&mut mat).is_err());
        assert!(b.buy_local(1,0,true,1,&mut cash,&mut mat).is_err());
        assert!(b.buy_local(1,1,true,8,&mut cash,&mut mat).is_err());
        assert_eq!((cash,mat),(500,10));
        b.buy_local(1,0,true,2,&mut cash,&mut mat).unwrap();
        assert_eq!((cash,mat,b.snapshot()),(266,0,(1,0,0,1)));
        assert!(b.buy_local(2,1,true,8,&mut cash,&mut mat).is_err());
        b.equip(0,1,1,true).unwrap();
        assert_eq!(b.snapshot(),(1,1,0,2));
    }
    #[test]
    fn utilities_are_exclusive_and_trim_never_has_effects(){
        let mut b=Rig{owned:ALL,..Default::default()};
        for id in 1..=4{let revision=b.revision;b.equip(0,id,revision,true).unwrap();
            let e=b.effects(1);assert_eq!((e.rare,e.tension,e.recovery,e.focus),match id{1=>(5,0,0,0),2=>(0,8,0,0),3=>(0,0,1,0),_=>(0,0,0,10)});
            for layer in [0,2,3]{let e=b.effects(layer);assert_eq!((e.rare,e.tension,e.recovery,e.focus),(0,0,0,0));}
        }
        b.equip(1,7,4,true).unwrap();assert_eq!(b.effects(1).focus,10);assert!(b.equip(0,7,5,true).is_err());
        b.revision=u32::MAX;assert!(b.equip(0,0,u32::MAX,true).is_err());
    }
}
