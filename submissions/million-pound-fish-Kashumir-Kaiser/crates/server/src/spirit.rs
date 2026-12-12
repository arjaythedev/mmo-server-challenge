//! Exact-species harvest ingredients and alternate crafting recipes.
//! All mutations are revision checked; no periodic work or item instances.
use serde::{Deserialize,Serialize};
use std::sync::OnceLock;
pub const COUNT:usize=12;
pub const CAP:u8=99;
#[derive(Clone,Copy,Debug,PartialEq,Eq,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Kind{Bait,Component}
#[derive(Debug,Deserialize)]
struct Ingredient{id:u8,species:u8,region:u8}
#[derive(Debug,Deserialize)]
pub struct Recipe{
    pub id:u8,pub kind:Kind,pub region:u8,pub target:u8,pub ingredient:u8,pub quantity:u8,
    pub output:u8,pub coins:u64,pub materials:u32,pub parts:u32,pub min_rank:u8,
}
#[derive(Deserialize)]
struct Catalog{cap:u8,ingredients:[Ingredient;COUNT],recipes:[Recipe;COUNT]}
fn catalog()->&'static Catalog{
    static DATA:OnceLock<Catalog>=OnceLock::new();
    DATA.get_or_init(||{
        let c:Catalog=serde_json::from_str(include_str!("../../../web/spirit-crafting.json")).expect("spirit crafting");
        assert_eq!(c.cap,CAP);
        for(i,d)in c.ingredients.iter().enumerate(){
            assert_eq!(d.id,i as u8+1);assert_eq!(d.region,(i%4) as u8+1);
            assert_eq!(crate::species::definition(d.species).unwrap().region,d.region);
        }
        for(i,r)in c.recipes.iter().enumerate(){
            assert_eq!(r.id,i as u8+1);assert_eq!(r.ingredient,r.id);assert_eq!(r.region,(i%4) as u8+1);
            assert!(r.quantity>0&&r.min_rank<=8);
            if i<4{
                assert_eq!(r.kind,Kind::Bait);assert_eq!(r.target,i as u8+7);
                assert_eq!(crate::supplies::spirit_region(r.target),Some(r.region));
                assert_eq!((r.output,r.quantity,r.coins,r.materials,r.parts),(3,1,30,2,0));
            }else{
                assert_eq!(r.kind,Kind::Component);let d=crate::tackle::definition(r.target).unwrap();
                assert_eq!((d.region,d.min_rank),(r.region,r.min_rank));assert_eq!(d.tier,if i<8{2}else{3});
                assert_eq!((r.output,r.quantity),(1,if i<8{2}else{1}));
                assert_eq!((r.coins,r.materials,r.parts),crate::tackle::spirit_cost(d));
            }
        }
        c
    })
}
pub fn recipe(id:u8)->Option<&'static Recipe>{id.checked_sub(1).and_then(|i|catalog().recipes.get(i as usize))}
pub fn ingredient_for(species:u8)->Option<u8>{catalog().ingredients.iter().find(|i|i.species==species).map(|i|i.id)}
#[derive(Default,Debug)]
pub struct Stock{counts:[u8;COUNT],pub revision:u32}
#[derive(Serialize)]
pub struct Snapshot{stock:[u8;COUNT],revision:u32}
impl Stock{
    pub fn snapshot(&self)->Snapshot{Snapshot{stock:self.counts,revision:self.revision}}
    pub fn harvest(&mut self,species:u8)->bool{
        let Some(id)=ingredient_for(species)else{return false;};
        let Some(next)=self.revision.checked_add(1)else{return false;};
        let slot=&mut self.counts[(id-1) as usize];
        if *slot>=CAP{return false;}
        *slot+=1;self.revision=next;true
    }
    pub fn prepare(&self,r:&Recipe,revision:u32,region:u8,licensed:bool,rank:u8)->Result<u32,&'static str>{
        if revision!=self.revision{return Err("Ingredient stock changed. Review the recipe.");}
        let next=self.revision.checked_add(1).ok_or("Transaction limit reached.")?;
        if region!=r.region{return Err("Craft this recipe at its home island market.");}
        if !licensed||rank<r.min_rank{return Err("Skiff license or cultivation requirement not met.");}
        if self.counts[(r.ingredient-1) as usize]<r.quantity{return Err("Harvest the required exact species first.");}
        Ok(next)
    }
    // Only called after all other costs and output gates have succeeded.
    pub fn consume(&mut self,r:&Recipe,next:u32){self.counts[(r.ingredient-1) as usize]-=r.quantity;self.revision=next;}
    #[cfg(feature="devtools")]
    pub fn dev_everything()->Self{Self{counts:[CAP;COUNT],revision:0}}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn exact_species_materials_and_revision_gates(){
        let mut s=Stock::default();
        for d in &catalog().ingredients{
            assert_eq!(ingredient_for(d.species),Some(d.id));assert!(s.harvest(d.species));
            assert_eq!(s.counts[(d.id-1) as usize],1);
        }
        for id in [0,1,5,17,34,49,255]{assert!(!s.harvest(id));}
        let r=recipe(1).unwrap();assert!(s.prepare(r,0,1,true,8).is_err());
        assert!(s.prepare(r,s.revision,2,true,8).is_err());
        assert!(s.prepare(r,s.revision,1,false,8).is_err());
        let n=s.prepare(r,s.revision,1,true,8).unwrap();s.consume(r,n);
        assert!(s.prepare(r,n,1,true,8).is_err());
        for _ in 0..CAP{assert!(s.harvest(23));}assert!(!s.harvest(23));
        s.revision=u32::MAX;assert!(!s.harvest(27));assert!(s.prepare(r,u32::MAX,1,true,8).is_err());
    }
}
