//! RPG supplies and the fresh bait box. The core USE roll and reward stay separate.
//! All stock changes are checked and revision-bound; no periodic work.
use serde::{Deserialize,Serialize};
use std::sync::OnceLock;
pub const COUNT:usize=10;
// Fresh bait is separate from the ten tradable/craftable supplies.
pub const SHRIMP:u8=11;
const BOX_LIMIT:u8=6;
#[derive(Clone,Copy,Debug,PartialEq,Eq,Deserialize)]
#[serde(rename_all="snake_case")]
enum Kind{Bait,Focus,Endurance,Tension}
#[derive(Clone,Copy,Default,Debug,PartialEq,Eq)]
pub struct Bias{pub uncommon:u32,pub rare:u32}
#[derive(Debug,Deserialize)]
struct Item{
    id:u8,name:String,kind:Kind,coins:u64,min_rank:u8,
    #[serde(default)] uncommon:u32,
    #[serde(default)] rare:u32,
    #[serde(default)] amount:u8,
    #[serde(default)] spirit_region:u8,
}
#[derive(Deserialize)]
struct Catalog{max_stock:u8,encounter_limit:u8,items:[Item;COUNT]}
fn catalog()->&'static Catalog{
    static DATA:OnceLock<Catalog>=OnceLock::new();
    DATA.get_or_init(||{
        let c:Catalog=serde_json::from_str(include_str!("../../../web/supplies.json")).expect("supply catalog");
        assert_eq!((c.max_stock,c.encounter_limit),(99,2));
        for (i,d) in c.items.iter().enumerate(){
            assert_eq!(d.id as usize,i+1);assert!(!d.name.is_empty()&&d.min_rank<=8);assert_eq!(d.coins==0,i>=6);assert_eq!(d.spirit_region,if i>=6{(i-5) as u8}else{0});
            if d.kind==Kind::Bait{
                assert!((i<3||i>=6)&&d.amount==0&&d.uncommon+d.rare>0&&d.uncommon+d.rare<=18);
            }else{assert!((3..6).contains(&i)&&d.uncommon==0&&d.rare==0&&(1..=35).contains(&d.amount));}
        }
        c
    })
}
fn item(id:u8)->Option<&'static Item>{id.checked_sub(1).and_then(|i|catalog().items.get(i as usize))}
pub fn name(id:u8)->Option<&'static str>{if id==SHRIMP{return Some("Live shrimp");}item(id).map(|d|d.name.as_str())}
pub fn spirit_region(id:u8)->Option<u8>{item(id).and_then(|d|(d.spirit_region!=0).then_some(d.spirit_region))}
#[derive(Default,Debug)]
pub struct Stock{
    counts:[u8;COUNT],selected:u8,pub revision:u32,
    shrimp:u8,trap_ready:u32,deal:Option<u32>
}
#[derive(Clone,Copy,Debug,Serialize)]
pub struct Snapshot{pub stock:[u8;COUNT],pub bait:u8,pub revision:u32,pub shrimp:u8,pub trap_ready:u32,pub deal:Option<u32>}
impl Stock{
    pub fn snapshot(&self)->Snapshot{Snapshot{stock:self.counts,bait:self.selected,revision:self.revision,shrimp:self.shrimp,trap_ready:self.trap_ready,deal:self.deal}}
    fn next(&self,revision:u32)->Result<u32,&'static str>{
        if revision!=self.revision{return Err("Supply stock changed. Review your inventory.");}
        self.revision.checked_add(1).ok_or("Transaction limit reached.")
    }
    pub fn buy(&mut self,id:u8,quantity:u8,revision:u32,licensed:bool,rank:u8,cash:&mut u64)->Result<(),&'static str>{
        let next=self.next(revision)?;
        let d=item(id).ok_or("Unknown supply.")?;
        if d.spirit_region!=0{return Err("Craft this spirit bait at its home market.");}
        if !licensed||rank<d.min_rank{return Err("Skiff license or cultivation requirement not met.");}
        if !matches!(quantity,1|5){return Err("Buy one item or a pack of five.");}
        let slot=&mut self.counts[(id-1) as usize];
        let count=slot.checked_add(quantity).filter(|&n|n<=catalog().max_stock).ok_or("Supply stack is full.")?;
        let cost=d.coins*u64::from(quantity);
        if *cash<cost{return Err("Not enough coins.");}
        *cash-=cost;*slot=count;self.revision=next;Ok(())
    }
    // Association exchange is restricted to existing purchasable supplies.
    // The caller checks chapter rank and marks before this stock mutation.
    pub fn association_pack(&mut self,id:u8,quantity:u8,revision:u32,rank:u8)->Result<(),&'static str>{
        let next=self.next(revision)?;
        let d=item(id).ok_or("Unknown supply.")?;
        if d.spirit_region!=0||!(2..=3).contains(&quantity){return Err("Unknown association pack.");}
        if rank<d.min_rank{return Err("Cultivation rank too low for this supply.");}
        let slot=&mut self.counts[(id-1) as usize];
        let count=slot.checked_add(quantity).filter(|&n|n<=catalog().max_stock).ok_or("Supply stack is full.")?;
        *slot=count;self.revision=next;Ok(())
    }
    pub fn craft_bait(&mut self,id:u8,quantity:u8,revision:u32)->Result<(),&'static str>{
        let next=self.next(revision)?;
        if spirit_region(id).is_none()||quantity!=3{return Err("Unknown spirit bait recipe.");}
        let slot=&mut self.counts[(id-1) as usize];
        let count=slot.checked_add(quantity).filter(|&n|n<=catalog().max_stock).ok_or("Supply stack is full.")?;
        *slot=count;self.revision=next;Ok(())
    }
    pub fn select(&mut self,id:u8,revision:u32)->Result<(),&'static str>{
        let next=self.next(revision)?;
        if id==SHRIMP{
            if self.shrimp==0{return Err("Haul the trap for live shrimp.");}
        }else if id!=0{
            let d=item(id).ok_or("Unknown bait.")?;
            if d.kind!=Kind::Bait||self.counts[(id-1) as usize]==0{return Err("Choose a bait you own.");}
        }
        if id==self.selected{return Err("Bait is unchanged.");}
        self.selected=id;self.revision=next;Ok(())
    }
    pub fn pack_shrimp(&mut self,revision:u32,haul:Option<(u32,u8)>,tick:u32)->Result<u8,&'static str>{
        let next=self.next(revision)?;
        let (at,grade)=haul.ok_or("Pull your trap first.")?;
        if tick.wrapping_sub(at)>200{return Err("Pull your trap again.");}
        if at<self.trap_ready{return Err("Let the trap refill.");}
        let n=(1+grade.min(3)).min(BOX_LIMIT-self.shrimp);
        if n==0{return Err("The shrimp box is full.");}
        self.shrimp+=n;
        self.trap_ready=tick.saturating_add(600);
        if self.selected==0{self.selected=SHRIMP;}
        self.revision=next;
        Ok(n)
    }
    pub fn buy_shrimp(&mut self,revision:u32,window:u32,tick:u32,cash:&mut u64)->Result<(),&'static str>{
        let next=self.next(revision)?;
        let offer=crate::market_tides::buyer(tick,window).ok_or("The stall changed. Check the new offer.")?;
        if self.deal==Some(window){return Err("Already bought this bundle.");}
        if self.shrimp+offer.shrimp>BOX_LIMIT{return Err("Make room in the shrimp box first.");}
        if *cash<offer.cost{return Err("Not enough coins.");}
        *cash-=offer.cost;
        self.shrimp+=offer.shrimp;
        if self.selected==0{self.selected=SHRIMP;}
        self.deal=Some(window);
        self.revision=next;
        Ok(())
    }
    pub fn take_shrimp(&mut self)->bool{
        if self.selected!=SHRIMP||self.shrimp==0||self.revision==u32::MAX{return false;}
        self.shrimp-=1;
        if self.shrimp==0{self.selected=0;}
        self.revision+=1;
        true
    }
    // Called only after cast validation; ordinary regional and depth-zone casts spend
    // bait. Losing or abandoning that encounter does not refund the bait.
    #[cfg(test)]
    pub fn take_bait(&mut self,eligible:bool)->Option<(u8,Bias)>{self.take_bait_at(eligible,None)}
    pub fn take_bait_at(&mut self,eligible:bool,region:Option<u8>)->Option<(u8,Bias)>{
        if !eligible{return None;}
        let id=self.selected;let d=item(id)?;
        if d.spirit_region!=0&&region!=Some(d.spirit_region){return None;}
        if d.kind!=Kind::Bait{return None;}
        let next=self.revision.checked_add(1)?;
        let slot=&mut self.counts[(id-1) as usize];
        if *slot==0{return None;}
        *slot-=1;if *slot==0{self.selected=0;}
        self.revision=next;
        Some((id,Bias{uncommon:d.uncommon,rare:d.rare}))
    }
    pub fn recover(&mut self,id:u8,revision:u32,uses:&mut Uses,focus:&mut u8,line:&mut crate::combat::Line)->Result<u8,&'static str>{
        let next=self.next(revision)?;
        let d=item(id).ok_or("Unknown recovery item.")?;
        if d.kind==Kind::Bait{return Err("Bait is not a recovery item.");}
        if uses.this_round||uses.total>=uses.limit(){return Err("Recovery limit reached.");}
        let slot=&mut self.counts[(id-1) as usize];
        if *slot==0{return Err("You do not own this supply.");}
        let (target,max,subtract)=match d.kind{
            Kind::Focus=>(focus,crate::skills::MAX_FOCUS,false),
            Kind::Endurance=>(&mut line.endurance,line.endurance_max,false),
            Kind::Tension=>(&mut line.tension,0,true),
            Kind::Bait=>unreachable!(),
        };
        let before=*target;
        let after=if subtract{before.saturating_sub(d.amount)}else{before.saturating_add(d.amount).min(max)};
        if after==before{return Err("That resource does not need recovery.");}
        *target=after;*slot-=1;self.revision=next;uses.total+=1;uses.this_round=true;
        Ok(before.abs_diff(after))
    }
    #[cfg(feature="devtools")]
    pub fn dev_everything()->Self{Self{counts:[99;COUNT],..Default::default()}}
}
#[derive(Default,Debug)]
pub struct Uses{pub total:u8,pub this_round:bool,bonus:u8}
impl Uses{
    pub fn with_bonus(bonus:u8)->Self{Self{bonus:bonus.min(1),..Default::default()}}
    pub fn limit(&self)->u8{catalog().encounter_limit+self.bonus}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn craft_only_bait_is_regional_and_revision_safe(){
        let mut s=Stock::default();let mut cash=1000;
        assert!(s.buy(7,1,0,true,8,&mut cash).is_err());assert_eq!(cash,1000);
        assert!(s.craft_bait(1,3,0).is_err());assert!(s.craft_bait(7,5,0).is_err());
        s.craft_bait(7,3,0).unwrap();assert!(s.craft_bait(7,3,0).is_err());
        s.select(7,1).unwrap();assert!(s.take_bait_at(true,Some(2)).is_none());
        assert!(s.take_bait_at(true,None).is_none());assert!(s.take_bait_at(false,Some(1)).is_none());
        assert_eq!(s.take_bait_at(true,Some(1)),Some((7,Bias{uncommon:0,rare:18})));
        assert_eq!(s.counts[6],2);assert_eq!(s.revision,3);
        s.counts[6]=98;assert!(s.craft_bait(7,3,3).is_err());
    }
    #[test]
    fn purchases_and_bait_spending_are_bounded_and_replay_safe(){
        let mut s=Stock::default();let mut cash=1000;
        assert!(s.buy(1,1,0,false,8,&mut cash).is_err());
        assert!(s.buy(3,1,0,true,3,&mut cash).is_err());
        assert!(s.buy(1,0,0,true,8,&mut cash).is_err());
        assert!(s.buy(255,1,0,true,8,&mut cash).is_err());
        s.buy(1,5,0,true,8,&mut cash).unwrap();assert_eq!(cash,940);
        assert!(s.buy(1,5,0,true,8,&mut cash).is_err());
        assert!(s.select(4,1).is_err());s.select(1,1).unwrap();
        assert!(s.take_bait(false).is_none());assert_eq!(s.counts[0],5);
        for _ in 0..5{assert_eq!(s.take_bait(true),Some((1,Bias{uncommon:18,rare:0})));}
        assert_eq!((s.selected,s.counts[0],s.revision),(0,0,7));assert!(s.take_bait(true).is_none());
        s.counts[0]=98;assert!(s.buy(1,5,7,true,8,&mut cash).is_err());
        s.revision=u32::MAX;assert!(s.buy(1,1,u32::MAX,true,8,&mut cash).is_err());assert_eq!(cash,940);
    }
    #[test]
    fn medical_locker_allows_exactly_one_extra_recovery_across_rounds(){
        let mut s=Stock{counts:[5;COUNT],..Default::default()};
        let mut u=Uses::with_bonus(255);let mut focus=0;let mut l=crate::combat::Line::new(0);
        assert_eq!(u.limit(),3);
        for rev in 0..3{
            u.this_round=false;focus=0;assert_eq!(s.recover(4,rev,&mut u,&mut focus,&mut l),Ok(25));
            assert!(s.recover(4,rev+1,&mut u,&mut focus,&mut l).is_err());
        }
        u.this_round=false;focus=0;assert!(s.recover(4,3,&mut u,&mut focus,&mut l).is_err());
        assert_eq!((u.total,s.counts[3],s.revision),(3,2,3));
        assert_eq!(Uses::default().limit(),2);
    }
    #[test]
    fn recovery_is_actual_bounded_and_personal(){
        let mut s=Stock{counts:[1;COUNT],..Default::default()};let mut u=Uses::default();
        let mut focus=100;let mut l=crate::combat::Line::new(0);
        assert!(s.recover(4,0,&mut u,&mut focus,&mut l).is_err());
        assert!(s.recover(1,0,&mut u,&mut focus,&mut l).is_err());
        focus=90;assert_eq!(s.recover(4,0,&mut u,&mut focus,&mut l),Ok(10));
        assert_eq!((focus,s.counts[3],u.total),(100,0,1));
        l.endurance=50;assert!(s.recover(5,1,&mut u,&mut focus,&mut l).is_err());
        u.this_round=false;assert!(s.recover(5,0,&mut u,&mut focus,&mut l).is_err());
        assert_eq!(s.recover(5,1,&mut u,&mut focus,&mut l),Ok(35));assert_eq!(l.endurance,85);
        u.this_round=false;assert!(s.recover(6,2,&mut u,&mut focus,&mut l).is_err());assert_eq!(l.tension,20);
    }
}
