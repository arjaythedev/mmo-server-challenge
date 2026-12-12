//! Regional rod fittings. One slot per account; crafting and equipping are
//! workshop transactions. Only fishing resolution reads passive effects.
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Clone,Copy,Debug,PartialEq,Eq,Deserialize)]
#[serde(rename_all="snake_case")]
enum Effect{Power,Guard,HelperScore,ChallengerScore}
#[derive(Debug,Deserialize)]
pub struct Fitting{
    pub id:u8,
    pub region:u8,
    pub coins:u64,
    pub materials:u32,
    pub parts:u32,
    pub min_blank:u8,
    pub min_line:u8,
    effect:Effect,
    bonus:u32,
    quality:u16,
}
fn catalog()->&'static [Fitting;4]{
    static DATA:OnceLock<[Fitting;4]>=OnceLock::new();
    DATA.get_or_init(||{
        let defs:[Fitting;4]=serde_json::from_str(include_str!("../../../web/fittings.json")).expect("fitting definitions");
        for (i,d) in defs.iter().enumerate(){
            assert_eq!(d.id as usize,i+1);assert_eq!(d.region,d.id);
            assert!(d.min_blank<=4&&d.min_line<=4&&d.parts>0&&d.materials>0);
            match d.effect{
                Effect::Power|Effect::Guard=>assert_eq!(d.bonus,1),
                Effect::HelperScore|Effect::ChallengerScore=>assert!((1..=25).contains(&d.bonus)),
            }
        }
        defs
    })
}
pub fn definition(id:u8)->Option<&'static Fitting>{
    id.checked_sub(1).and_then(|i|catalog().get(i as usize))
}
#[derive(Default,Debug)]
pub struct Loadout{owned:u8,equipped:u8}
impl Loadout{
    pub fn owned(&self)->u8{self.owned}
    pub fn equipped(&self)->u8{self.equipped}
    pub fn owns(&self,id:u8)->bool{definition(id).is_some()&&self.owned&(1<<(id-1))!=0}
    pub fn forge(&mut self,id:u8,blueprints:u8,blank:u8,line:u8,cash:&mut u64,material:&mut u32,parts:&mut [u32;4])->Result<(),&'static str>{
        let d=definition(id).ok_or("Unknown fitting.")?;
        let bit=1u8<<(id-1);
        if self.owned&bit!=0{return Err("You already own this fitting.");}
        if blueprints&bit==0{return Err("Discover the rare regional fish to unlock this blueprint.");}
        if blank<d.min_blank||line<d.min_line{return Err("Upgrade your rod or line first.");}
        let slot=(d.region-1) as usize;
        if *cash<d.coins||*material<d.materials||parts[slot]<d.parts{return Err("Not enough coins or crafting parts.");}
        *cash-=d.coins;*material-=d.materials;parts[slot]-=d.parts;self.owned|=bit;
        Ok(())
    }
    pub fn equip(&mut self,id:u8)->Result<(),&'static str>{
        if id!=0&&!self.owns(id){return Err("You do not own this fitting.");}
        self.equipped=id;Ok(())
    }
}
// Bonus math remains bounded and deterministic. No extra RNG or tick work.
pub fn success(id:u8,role:u8,quality:u16,score:u32,pulls:u32)->(u32,u32){
    if quality==0{return (score,pulls);}
    let Some(d)=definition(id)else{return(score,pulls);};
    if quality<d.quality{return(score,pulls);}
    match d.effect{
        Effect::Power=>(score,pulls+d.bonus),
        Effect::HelperScore if role==2=>(score+score*d.bonus/100,pulls),
        Effect::ChallengerScore if role==1||role==3=>(score+score*d.bonus/100,pulls),
        _=>(score,pulls),
    }
}
pub fn absorb_miss(id:u8,used:&mut bool)->bool{
    if *used||id==0{return false;}
    if definition(id).map_or(false,|d|d.effect==Effect::Guard){*used=true;true}else{false}
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn forge_costs_and_one_slot(){
        let mut l=Loadout::default();let(mut cash,mut mat,mut parts)=(300,12,[5,5,5,5]);
        assert!(l.forge(0,15,1,1,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.forge(1,0,1,1,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.forge(1,1,0,1,&mut cash,&mut mat,&mut parts).is_err());
        assert_eq!((cash,mat,parts),(300,12,[5,5,5,5]));
        assert!(l.equip(1).is_err());
        l.forge(1,15,1,1,&mut cash,&mut mat,&mut parts).unwrap();
        assert_eq!((cash,mat,parts),(150,6,[0,5,5,5]));
        assert!(l.forge(1,15,1,1,&mut cash,&mut mat,&mut parts).is_err());
        l.forge(2,15,1,1,&mut cash,&mut mat,&mut parts).unwrap();
        assert_eq!(l.owned(),3);l.equip(1).unwrap();l.equip(2).unwrap();
        assert_eq!(l.equipped(),2);assert!(l.equip(255).is_err());
        l.equip(0).unwrap();assert_eq!(l.equipped(),0);
        assert_eq!((cash,mat,parts),(0,0,[0,0,5,5]));
    }
    #[test]
    fn passive_effects_do_not_stack_or_override_checks(){
        assert_eq!(success(0,1,150,150,2),(150,2));
        assert_eq!(success(1,1,119,100,2),(100,2));
        assert_eq!(success(1,1,120,100,2),(100,3));
        assert_eq!(success(1,1,0,0,2),(0,2));
        assert_eq!(success(3,2,100,70,2),(84,2));
        assert_eq!(success(3,3,100,70,2),(70,2));
        assert_eq!(success(4,2,150,100,2),(100,2));
        assert_eq!(success(4,3,99,100,2),(100,2));
        assert_eq!(success(4,3,100,100,2),(115,2));
        let mut used=false;
        assert!(!absorb_miss(1,&mut used));assert!(!used);
        assert!(absorb_miss(2,&mut used));assert!(used);assert!(!absorb_miss(2,&mut used));
    }
}
