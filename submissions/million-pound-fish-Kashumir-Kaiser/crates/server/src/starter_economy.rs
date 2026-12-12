//! Three distinct starter economies, layered over shared Ternhaven regional standing.
//! All transactions occur at a verified local market; no continuous NPC work.
use serde::Deserialize;
use std::sync::OnceLock;
#[derive(Debug,Deserialize)]
pub struct Intro{species:u8,min_weight:u32,bonus:u64,materials:u32}
#[derive(Debug,Deserialize)]
pub struct Order{species:u8,min_weight:u32,bonus:u64,materials:u32,item:u8,quantity:u8,rank:u8}
#[derive(Debug,Deserialize)]
struct Village{id:u8,intro:Intro,orders:[Order;2]}
#[derive(Deserialize)]
struct Catalog{window_ticks:u32,villages:[Village;3]}
fn rules()->&'static Catalog{
    static DATA:OnceLock<Catalog>=OnceLock::new();
    DATA.get_or_init(||{
        let c:Catalog=serde_json::from_str(include_str!("../../../web/starter-economy.json")).expect("starter economies");
        assert_eq!(c.window_ticks,12000);
        for(i,v)in c.villages.iter().enumerate(){
            assert_eq!(v.id,i as u8);
            assert_eq!(v.intro.species,1);assert!(v.intro.min_weight>=10&&v.intro.min_weight<=229&&v.intro.bonus<=12&&v.intro.materials<=2);
            for o in &v.orders{
                let s=crate::species::definition(o.species).expect("starter order species");
                assert!((1..=4).contains(&o.species)&&s.region==0&&o.min_weight>=s.min&&o.min_weight<=s.max);
                assert!(o.bonus<=32&&o.materials<=3);
                match i{0=>assert!(o.bonus>0&&o.materials==0&&o.item==0),1=>assert!(o.bonus==0&&o.materials>0&&o.item==0),2=>assert!(o.bonus==0&&o.materials==0&&matches!(o.item,1|2)&&o.quantity==2&&o.rank==o.item),_=>unreachable!()}
                if o.item==0{assert_eq!((o.quantity,o.rank),(0,0));}
            }
            assert_ne!(v.orders[0].species,v.orders[1].species);
        }
        c
    })
}
pub fn window(tick:u32)->u32{tick/rules().window_ticks}
fn order(v:&Village,w:u32)->&Order{&v.orders[((w%2+u32::from(v.id))%2) as usize]}
#[derive(Clone,Copy,Default,Debug)]
struct Progress{introduced:bool,last:u32,orders:u16}
#[derive(Default,Debug)]
pub struct Book{villages:[Progress;3]}
#[derive(Debug)]
pub struct Delivery{pub cash:u64,pub materials:u32,pub item:u8,pub quantity:u8}
impl Book{
    // Row: introduction complete, rotating order filled, lifetime rotating orders.
    pub fn row(&self,village:u8,w:u32)->[u32;3]{
        let Some(p)=self.villages.get(village as usize)else{return [0;3];};
        [u32::from(p.introduced),u32::from(p.last==w+1),u32::from(p.orders)]
    }
    pub fn prepare(&self,village:u8,intro:bool,requested:u32,tick:u32,licensed:bool,rank:u8,fish:(u32,u32,u8),cash:u64,materials:u32)->Result<Delivery,&'static str>{
        let v=rules().villages.get(village as usize).ok_or("Unknown starter village.")?;
        let w=window(tick);if requested!=w{return Err("Local requests rotated. Refresh the board.");}
        if !licensed{return Err("Earn the skiff license first.");}
        let p=&self.villages[village as usize];
        let(species,min,bonus,mats,item,quantity,required)=if intro{
            if p.introduced{return Err("This introductory delivery is already complete.");}
            let d=&v.intro;(d.species,d.min_weight,d.bonus,d.materials,0,0,0)
        }else{
            if !p.introduced{return Err("Complete the village introduction first.");}
            if p.last>=w+1{return Err("This local order is already filled for the window.");}
            let d=order(v,w);(d.species,d.min_weight,d.bonus,d.materials,d.item,d.quantity,d.rank)
        };
        if fish.2!=species||fish.0<min{return Err("Select the exact requested species and minimum weight.");}
        if rank<required{return Err("Cultivation rank too low for this barter.");}
        // Barter exchanges the fish for bait, not for both its sale price and bait.
        let payment=if item==0{u64::from(fish.1)+bonus}else{0};
        Ok(Delivery{cash:cash.checked_add(payment).ok_or("Coin balance is full.")?,materials:materials.checked_add(mats).ok_or("Material stock is full.")?,item,quantity})
    }
    pub fn complete(&mut self,village:u8,intro:bool,w:u32){
        let p=&mut self.villages[village as usize];
        if intro{p.introduced=true;}else{p.last=w+1;p.orders=p.orders.saturating_add(1);}
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn village_intro_and_trade_outputs_are_distinct_and_window_safe(){
        let mut b=Book::default();
        for v in &rules().villages{
            let id=v.id;let f=(80,35,1);
            assert!(b.prepare(id,true,0,0,false,8,f,0,0).is_err());
            assert!(b.prepare(id,true,1,0,true,8,f,0,0).is_err());
            assert!(b.prepare(id,true,0,0,true,8,(29,35,1),0,0).is_err());
            assert!(b.prepare(id,false,0,0,true,8,f,0,0).is_err());
            assert!(b.prepare(id,true,0,0,true,8,f,u64::MAX,0).is_err());
            let d=b.prepare(id,true,0,0,true,8,f,0,0).unwrap();
            assert_eq!((d.cash,d.materials),(35+v.intro.bonus,v.intro.materials));b.complete(id,true,0);
            assert!(b.prepare(id,true,0,0,true,8,f,0,0).is_err());
            for w in 0..2{
                let o=order(v,w);let f=(o.min_weight,85,o.species);let tick=w*12000;
                assert!(b.prepare(id,false,w,tick,true,8,(f.0,f.1,4),0,0).is_err());
                if o.rank>0{assert!(b.prepare(id,false,w,tick,true,o.rank-1,f,0,0).is_err());}
                let d=b.prepare(id,false,w,tick,true,8,f,0,0).unwrap();
                assert_eq!((d.cash,d.materials,d.item,d.quantity),(if o.item==0{85+o.bonus}else{0},o.materials,o.item,o.quantity));
                b.complete(id,false,w);assert_eq!(b.row(id,w),[1,1,w+1]);
                assert!(b.prepare(id,false,w,tick,true,8,f,0,0).is_err());
                assert_eq!(b.row(id,w+1),[1,0,w+1]);
            }
        }
        assert_eq!(b.row(3,0),[0;3]);assert!(b.prepare(3,true,0,0,true,8,(80,35,1),0,0).is_err());
    }
}
