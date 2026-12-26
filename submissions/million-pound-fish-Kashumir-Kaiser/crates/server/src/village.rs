//! Local procurement. Static rotating requests and bounded per-account standing.
//! No NPC simulation, background restocks, extra fishing rolls or global stock.
use serde::Deserialize;
use std::sync::OnceLock;
const REGIONS:usize=5;
const TIERS:usize=3;
#[derive(Debug,Deserialize)]
pub struct Offer{pub id:u8,pub tier:u8,pub species:[u8;2],pub bonus:u32,pub materials:u32,pub standing:u8,pub required:u8}
#[derive(Debug,Deserialize)]
struct Village{region:u8,offers:[Offer;TIERS]}
#[derive(Deserialize)]
struct Catalog{window_ticks:u32,standing_cap:u8,villages:[Village;REGIONS]}
fn catalog()->&'static Catalog{
    static DATA:OnceLock<Catalog>=OnceLock::new();
    DATA.get_or_init(||{
        let c:Catalog=serde_json::from_str(include_str!("../../../web/village-services.json")).expect("village services");
        assert_eq!((c.window_ticks,c.standing_cap),(6000,99));
        for(i,v)in c.villages.iter().enumerate(){
            assert_eq!(v.region,i as u8);
            for(t,o)in v.offers.iter().enumerate(){
                assert_eq!((o.id,o.tier,o.standing,o.required),((i*TIERS+t+1) as u8,t as u8,t as u8+1,[0,3,8][t]));
                assert!(o.bonus>0&&o.bonus<=100&&o.materials<=2&&o.species[0]!=o.species[1]);
                for id in o.species{let s=crate::species::definition(id).expect("requested fish");assert_eq!(s.region,v.region);assert!(!s.roamer&&!s.secret&&id<34&&id!=17&&!(18..=21).contains(&id));}
            }
        }
        c
    })
}
pub fn window(tick:u32)->u32{tick/catalog().window_ticks}
pub fn offer(id:u8)->Option<(u8,&'static Offer)>{
    let i=id.checked_sub(1)? as usize;
    Some(((i/TIERS) as u8,catalog().villages.get(i/TIERS)?.offers.get(i%TIERS)?))
}
pub fn target(region:u8,o:&Offer,window:u32)->u8{o.species[((window%2+u32::from(region)+u32::from(o.tier))%2) as usize]}
static EMPTY_WINDOWS:[[Option<u32>;TIERS];REGIONS]=[[None;TIERS];REGIONS];
#[derive(Default,Debug)]
pub struct Book{standing:[u8;REGIONS],last:Option<Box<[[Option<u32>;TIERS];REGIONS]>>}
pub struct Delivery{pub cash:u64,pub materials:u32,pub standing:u8}
impl Book{
    #[inline]
    fn last(&self)->&[[Option<u32>;TIERS];REGIONS]{self.last.as_deref().unwrap_or(&EMPTY_WINDOWS)}
    pub fn standing(&self)->[u8;REGIONS]{self.standing}
    pub fn claimed(&self,region:u8,window:u32)->u8{
        self.last().get(region as usize).map_or(0,|rows|rows.iter().enumerate().fold(0u8,|mask,(i,w)|if *w==Some(window){mask|(1<<i)}else{mask}))
    }
    pub fn prepare(&self,region:u8,o:&Offer,licensed:bool,requested:u32,tick:u32,fish:(u32,u32,u8),cash:u64,materials:u32)->Result<Delivery,&'static str>{
        let current=window(tick);
        if requested!=current{return Err("The market's requests have rotated. Review the board.");}
        if !licensed{return Err("Finish the first-fish quest before taking village orders.");}
        if offer(o.id).map(|(r,_)|r)!=Some(region){return Err("Deliver to the requesting village market.");}
        let i=region as usize;let tier=o.tier as usize;
        if self.standing[i]<o.required{return Err("Earn more local standing first.");}
        if self.last()[i][tier].is_some_and(|w|w>=current){return Err("This order is already filled for the current market window.");}
        if fish.2!=target(region,o,current){return Err("Select the exact requested fish in your creel.");}
        let cash=cash.checked_add(u64::from(fish.1)+u64::from(o.bonus)).ok_or("Coin balance is full.")?;
        let materials=materials.checked_add(o.materials).ok_or("Material stock is full.")?;
        Ok(Delivery{cash,materials,standing:self.standing[i].saturating_add(o.standing).min(catalog().standing_cap)})
    }
    pub fn complete(&mut self,region:u8,o:&Offer,window:u32,d:&Delivery){
        self.standing[region as usize]=d.standing;self.last.get_or_insert_with(||Box::new(EMPTY_WINDOWS))[region as usize][o.tier as usize]=Some(window);
    }
    #[cfg(feature="devtools")]
    pub fn dev_everything()->Self{Self{standing:[99;REGIONS],..Self::default()}}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn market_windows_allocate_only_on_completion() {
        let mut b=Book::default();
        let (region,o)=offer(1).unwrap();
        assert_eq!(b.claimed(region,0),0);assert!(b.last.is_none());
        let fish=(100,10,target(region,o,0));
        assert!(b.prepare(region,o,false,0,0,fish,0,0).is_err());
        assert!(b.last.is_none());
        let delivered=b.prepare(region,o,true,0,0,fish,0,0).unwrap();
        b.complete(region,o,0,&delivered);
        assert!(b.last.is_some());
        assert_ne!(b.claimed(region,0),0);
    }
    #[test]
    fn local_orders_rotate_and_require_exact_species_and_standing(){
        let mut b=Book::default();
        for region in 0..5u8{
            let (_,o)=offer(region*3+1).unwrap();
            let (_,trusted)=offer(region*3+2).unwrap();
            let (_,patron)=offer(region*3+3).unwrap();
            for w in 0..3{
                let tick=w*6000;let fish=(200,50,target(region,o,w));
                assert_ne!(target(region,o,w),target(region,o,w+1));
                assert!(b.prepare(region,o,false,w,tick,fish,0,0).is_err());
                assert!(b.prepare((region+1)%5,o,true,w,tick,fish,0,0).is_err());
                assert!(b.prepare(region,o,true,w+1,tick,fish,0,0).is_err());
                assert!(b.prepare(region,o,true,w,tick,(200,50,0),0,0).is_err());
                assert!(b.prepare(region,trusted,true,w,tick,(200,50,target(region,trusted,w)),0,0).is_err());
                assert!(b.prepare(region,o,true,w,tick,fish,u64::MAX,0).is_err());
                let d=b.prepare(region,o,true,w,tick,fish,0,0).unwrap();assert_eq!(d.cash,50+u64::from(o.bonus));b.complete(region,o,w,&d);
                assert_eq!(b.claimed(region,w),1);
                assert!(b.prepare(region,o,true,w,tick,fish,0,0).is_err());
            }
            assert_eq!(b.standing()[region as usize],3);
            for w in 3..6{
                let fish=(200,50,target(region,trusted,w));let d=b.prepare(region,trusted,true,w,w*6000,fish,0,0).unwrap();b.complete(region,trusted,w,&d);
            }
            assert_eq!(b.standing()[region as usize],9);
            let w=6;let fish=(200,50,target(region,patron,w));
            assert!(b.prepare(region,patron,true,w,w*6000,fish,0,u32::MAX).is_err());
            let d=b.prepare(region,patron,true,w,w*6000,fish,0,0).unwrap();b.complete(region,patron,w,&d);
            assert_eq!(b.standing()[region as usize],12);
        }
        assert_eq!(b.standing(),[12;5]);assert!(offer(0).is_none()&&offer(16).is_none()&&offer(255).is_none());
        assert_eq!(window(u32::MAX),u32::MAX/6000);
    }
}
