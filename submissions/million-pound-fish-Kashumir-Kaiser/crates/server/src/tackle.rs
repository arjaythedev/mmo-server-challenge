//! Four optional component slots. Ownership is a bounded bitset; all
//! effects are evaluated only at encounter creation or check settlement.
use serde::Deserialize;
use std::sync::OnceLock;
pub const BASE_COUNT:usize=12;
pub const COUNT:usize=16;
pub const ALL_MASK:u16=u16::MAX >> (16-COUNT);
pub const SLOT_COUNT:usize=4;
pub const REFINE_MAX:u8=3;
pub const CORE_MAX:u8=99;
#[derive(Clone,Copy,Default,Debug,Deserialize)]
#[serde(default)]
pub struct Effects{
    pub pulls:u32,pub quality:u16,pub score_pct:u32,pub opening_pulls:u32,pub opening_score_pct:u32,pub opening_quality:u16,
    pub reel_saving:u8,pub reel_relief:u8,pub damage_limit:u8,pub focus:u8,pub endurance:u8,pub attack_relief:u8,pub counter_focus:u8,
}
#[derive(Debug,Deserialize)]
pub struct Refinement{
    pub coins:u64,pub materials:u32,pub parts:u32,pub cores:u8,pub min_rank:u8,
    effects:Effects,
}
#[derive(Debug,Deserialize)]
struct MythicRecipe{prerequisite:u8,cores:u8,essence:u8}
#[derive(Debug,Deserialize)]
pub struct Component{
    pub id:u8,pub slot:u8,pub tier:u8,pub region:u8,
    pub coins:u64,pub materials:u32,pub parts:u32,
    pub min_rank:u8,pub min_blank:u8,pub min_line:u8,
    pub effects:Effects,
    #[serde(default)] refinements:Vec<Refinement>,
    #[serde(default)] mythic:Option<MythicRecipe>,
}
fn validate_effect(slot:u8,e:Effects){
    assert!(e.pulls<=1&&e.opening_pulls<=1&&e.quality<=150&&e.opening_quality<=150&&e.score_pct<=24&&e.opening_score_pct<=24&&e.reel_saving<=3&&e.reel_relief<=6&&e.damage_limit<=3&&e.focus<=14&&e.endurance<=24&&e.attack_relief<=6&&e.counter_focus<=8);
    assert!(e.attack_relief==0||slot==2);assert!(e.counter_focus==0||slot==3);
    assert!(match slot{
        0=>e.score_pct==0&&e.opening_score_pct==0&&e.reel_relief==0&&e.damage_limit==0&&e.focus==0&&e.endurance==0,
        1=>e.pulls==0&&e.reel_saving==0&&e.reel_relief==0&&e.damage_limit==0&&e.focus==0&&e.endurance==0,
        2=>e.pulls==0&&e.score_pct==0&&e.opening_pulls==0&&e.opening_score_pct==0&&e.reel_saving==0&&e.focus==0&&e.endurance==0,
        3=>e.pulls==0&&e.score_pct==0&&e.opening_pulls==0&&e.opening_score_pct==0&&e.reel_saving==0&&e.reel_relief==0&&e.damage_limit==0,
        _=>false,
    });
}
fn catalog()->&'static [Component;COUNT]{
    static DATA:OnceLock<[Component;COUNT]>=OnceLock::new();
    DATA.get_or_init(||{
        let defs:[Component;COUNT]=serde_json::from_str(include_str!("../../../web/tackle.json")).expect("component catalog");
        for (i,d) in defs.iter().enumerate(){
            assert_eq!(d.id as usize,i+1);
            if i<BASE_COUNT{
                assert_eq!(d.slot as usize,i/3);assert_eq!(d.tier as usize,i%3);
                assert_eq!(d.refinements.len(),REFINE_MAX as usize);assert!(d.mythic.is_none());
            }else{
                assert_eq!(d.slot as usize,i-BASE_COUNT);assert_eq!(d.tier,3);assert!(d.refinements.is_empty());
                let m=d.mythic.as_ref().expect("mythical recipe");
                assert_eq!(m.prerequisite,3*(d.slot+1));assert_eq!((m.cores,m.essence),(2,1));
                assert_eq!(defs[(m.prerequisite-1) as usize].region,d.region);
                assert_eq!((d.min_rank,d.min_blank,d.min_line),(6,4,4));
            }
            assert!((1..=4).contains(&d.region)&&d.coins>0&&d.materials>0);
            assert_eq!(d.parts==0,d.tier==0);
            assert!(d.min_rank<=8&&d.min_blank<=4&&d.min_line<=4);
            validate_effect(d.slot,d.effects);
            for (i,r) in d.refinements.iter().enumerate(){
                assert!(r.coins>0&&r.materials>0&&r.parts>0&&r.min_rank>=d.min_rank&&r.min_rank<=8);
                assert_eq!(r.cores,u8::from(i==2));
                validate_effect(d.slot,r.effects);
            }
        }
        defs
    })
}
pub fn spirit_cost(d:&Component)->(u64,u32,u32){((d.coins*3).div_ceil(4),(d.materials*3).div_ceil(4),d.parts.div_ceil(2))}
pub fn definition(id:u8)->Option<&'static Component>{id.checked_sub(1).and_then(|i|catalog().get(i as usize))}
#[derive(Clone,Copy)]
pub struct Access{
    pub license:bool,pub rank:u8,pub blank:u8,pub line:u8,pub blueprints:u8,pub boss_cleared:u8,pub region:u8,
}
#[derive(Default,Debug)]
pub struct Loadout{owned:u16,active:[u8;SLOT_COUNT],pub revision:u32,refinement:u32,cores:[u8;4],abyssal:u8,schematics:bool}
impl Loadout{
    pub fn snapshot(&self,rank:u8)->(u16,[u8;SLOT_COUNT],u32,u8){(self.owned,self.active,self.revision,rank)}
    // Two bits per component; no growable item instances or per-tick work.
    pub fn refinement_snapshot(&self)->(u32,[u8;4]){(self.refinement,self.cores)}
    pub fn level(&self,id:u8)->u8{
        if !(1..=BASE_COUNT as u8).contains(&id){return 0;}
        ((self.refinement>>((id-1)*2))&3) as u8
    }
    // New stock travels separately from the nearly-full inventory frame.
    pub fn relic_snapshot(&self)->(u8,u8,u32){(if self.schematics{15}else{0},self.abyssal,self.revision)}
    pub fn award_abyssal(&mut self)->bool{
        if self.abyssal>=CORE_MAX{return false;}
        let Some(next)=self.revision.checked_add(1)else{return false;};
        self.abyssal+=1;self.schematics=true;self.revision=next;true
    }
    pub fn award_core(&mut self,region:u8)->bool{
        if !(1..=4).contains(&region){return false;}
        let slot=&mut self.cores[(region-1) as usize];
        if *slot>=CORE_MAX{return false;}
        let Some(next)=self.revision.checked_add(1)else{return false;};
        *slot+=1;self.revision=next;true
    }
    fn owns(&self,id:u8)->bool{definition(id).is_some()&&self.owned&(1u16<<(id-1))!=0}
    fn next(&self,revision:u32)->Result<u32,&'static str>{
        if revision!=self.revision{return Err("Loadout changed. Review your components.");}
        self.revision.checked_add(1).ok_or("Transaction limit reached.")
    }
    pub fn forge(&mut self,id:u8,revision:u32,a:Access,cash:&mut u64,material:&mut u32,parts:&mut [u32;4])->Result<(),&'static str>{self.forge_recipe(id,revision,a,cash,material,parts,false,false)}
    pub fn forge_spirit(&mut self,id:u8,revision:u32,a:Access,cash:&mut u64,material:&mut u32,parts:&mut [u32;4])->Result<(),&'static str>{self.forge_recipe(id,revision,a,cash,material,parts,true,false)}
    pub fn forge_local(&mut self,id:u8,revision:u32,a:Access,cash:&mut u64,material:&mut u32,parts:&mut [u32;4])->Result<(),&'static str>{self.forge_recipe(id,revision,a,cash,material,parts,false,true)}
    fn forge_recipe(&mut self,id:u8,revision:u32,a:Access,cash:&mut u64,material:&mut u32,parts:&mut [u32;4],spirit:bool,local_workshop:bool)->Result<(),&'static str>{
        let next=self.next(revision)?;
        let d=definition(id).ok_or("Unknown component.")?;
        if local_workshop&&(a.region!=d.region||d.mythic.is_some()){return Err("This workshop handles local non-mythical components only.");}
        if self.owns(id){return Err("You already own this component.");}
        if !a.license{return Err("Earn your skiff license first.");}
        if a.rank<d.min_rank||a.blank<d.min_blank||a.line<d.min_line{return Err("Cultivation or base gear requirement not met.");}
        let region=(d.region-1) as usize;let bit=1u8<<region;
        if d.tier>0{
            if a.region!=d.region{return Err("Forge this component at its home island market.");}
            if a.blueprints&bit==0{return Err("Discover the local rare fish blueprint first.");}
            if d.tier>=2&&a.boss_cleared&bit==0{return Err("Clear the local guardian first.");}
        }
        if let Some(m)=&d.mythic{
            if !self.schematics{return Err("Recover the Leviathan schematics first.");}
            if !self.owns(m.prerequisite)||self.level(m.prerequisite)!=REFINE_MAX{return Err("Create the required +3 legendary masterwork first.");}
            if self.cores[region]<m.cores||self.abyssal<m.essence{return Err("Not enough guardian cores or Leviathan essence.");}
        }
        if spirit&&d.tier<2{return Err("No spirit recipe for this component.");}
        let(coins,materials,local)=if spirit{spirit_cost(d)}else{(d.coins,d.materials,d.parts)};
        let coins=if local_workshop{crate::specialist::labor(coins)}else{coins};
        if *cash<coins||*material<materials||parts[region]<local{return Err("Not enough coins, materials or regional parts.");}
        *cash-=coins;*material-=materials;parts[region]-=local;
        if let Some(m)=&d.mythic{self.cores[region]-=m.cores;self.abyssal-=m.essence;}
        self.owned|=1u16<<(id-1);self.revision=next;Ok(())
    }
    pub fn refine(&mut self,id:u8,revision:u32,a:Access,cash:&mut u64,material:&mut u32,parts:&mut [u32;4])->Result<(),&'static str>{self.refine_recipe(id,revision,a,cash,material,parts,false)}
    pub fn refine_local(&mut self,id:u8,revision:u32,a:Access,cash:&mut u64,material:&mut u32,parts:&mut [u32;4])->Result<(),&'static str>{self.refine_recipe(id,revision,a,cash,material,parts,true)}
    fn refine_recipe(&mut self,id:u8,revision:u32,a:Access,cash:&mut u64,material:&mut u32,parts:&mut [u32;4],local_workshop:bool)->Result<(),&'static str>{
        let next=self.next(revision)?;
        let d=definition(id).ok_or("Unknown component.")?;
        if !self.owns(id){return Err("Craft this component first.");}
        if d.mythic.is_some(){return Err("Mythical equipment is already a completed artifact.");}
        let level=self.level(id);
        let r=d.refinements.get(level as usize).ok_or("Already a +3 masterwork.")?;
        if !a.license||a.rank<r.min_rank||a.blank<d.min_blank||a.line<d.min_line{return Err("Cultivation or base gear requirement not met.");}
        if a.region!=d.region{return Err("Refine at this component's home island market.");}
        let region=(d.region-1) as usize;
        // A core proves a qualifying clear; the boss record is also checked,
        // so reset-mode accounts can exercise the gate without losing stock.
        if r.cores>0&&a.boss_cleared&(1u8<<region)==0{return Err("Defeat the local guardian for masterwork refinement.");}
        let coins=if local_workshop{crate::specialist::labor(r.coins)}else{r.coins};
        if *cash<coins||*material<r.materials||parts[region]<r.parts||self.cores[region]<r.cores{return Err("Not enough coins, materials, regional parts or guardian cores.");}
        *cash-=coins;*material-=r.materials;parts[region]-=r.parts;self.cores[region]-=r.cores;
        let shift=(id-1)*2;
        self.refinement=(self.refinement&!(3u32<<shift))|(u32::from(level+1)<<shift);
        self.revision=next;Ok(())
    }
    pub fn equip(&mut self,slot:u8,id:u8,revision:u32)->Result<(),&'static str>{
        let next=self.next(revision)?;
        if slot as usize>=SLOT_COUNT{return Err("Unknown component slot.");}
        if id!=0&&(!self.owns(id)||definition(id).unwrap().slot!=slot){return Err("Component not owned or wrong slot.");}
        if self.active[slot as usize]==id{return Err("Component is unchanged.");}
        self.active[slot as usize]=id;self.revision=next;Ok(())
    }
    #[cfg(feature="devtools")]
    pub fn dev_everything()->Self{Self{owned:ALL_MASK,active:[0;SLOT_COUNT],revision:0,refinement:0,cores:[CORE_MAX;4],abyssal:CORE_MAX,schematics:true}}
    fn effect(&self,slot:usize)->Effects{
        let id=self.active[slot];
        definition(id).map_or_else(Effects::default,|d|if let Some(i)=self.level(id).checked_sub(1){d.refinements[i as usize].effects}else{d.effects})
    }
    pub fn line_capacity(&self)->u8{self.effect(2).damage_limit}
    pub fn start_focus(&self)->u8{self.effect(3).focus}
    pub fn endurance(&self)->u8{self.effect(3).endurance}
    pub fn reel_saving(&self)->u8{self.effect(0).reel_saving}
    pub fn reel_relief(&self)->u8{self.effect(2).reel_relief}
    pub fn attack_relief(&self)->u8{self.effect(2).attack_relief}
    pub fn counter_focus(&self)->u8{self.effect(3).counter_focus}
    pub fn success(&self,quality:u16,opening:bool,score:u32,pulls:u32)->(u32,u32){
        if quality==0{return (score,pulls);}
        let reel=self.effect(0);let hook=self.effect(1);
        let bonus=(if quality>=hook.quality{hook.score_pct}else{0})+(if opening&&quality>=hook.opening_quality{hook.opening_score_pct}else{0});
        let extra=(if quality>=reel.quality{reel.pulls}else{0})+(if opening&&quality>=reel.opening_quality{reel.opening_pulls}else{0})+(if opening&&quality>=hook.opening_quality{hook.opening_pulls}else{0});
        (score.saturating_add(score*bonus/100),pulls+extra)
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn access()->Access{Access{license:true,rank:8,blank:4,line:4,blueprints:15,boss_cleared:15,region:1}}
    #[test]
    fn forge_is_atomic_and_revision_safe(){
        let mut l=Loadout::default();let(mut cash,mut mat,mut parts)=(3000,100,[50;4]);
        let a=access();
        for denied in [Access{license:false,..a},Access{rank:3,..a},Access{blank:2,..a},Access{line:2,..a},Access{region:2,..a},Access{blueprints:0,..a},Access{boss_cleared:0,..a}]{
            assert!(l.forge(3,0,denied,&mut cash,&mut mat,&mut parts).is_err());
        }
        assert_eq!((cash,mat,parts),(3000,100,[50;4]));
        l.forge(3,0,a,&mut cash,&mut mat,&mut parts).unwrap();
        assert_eq!((cash,mat,parts),(1900,72,[38,50,50,50]));
        assert!(l.forge(3,0,a,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.forge(3,1,a,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.equip(1,3,1).is_err());assert!(l.equip(0,1,1).is_err());
        l.equip(0,3,1).unwrap();assert!(l.equip(0,0,1).is_err());
        assert_eq!(l.success(119,false,100,3),(100,3));
        assert_eq!(l.success(120,false,100,3),(100,4));assert_eq!(l.reel_saving(),1);
        l.equip(0,0,2).unwrap();assert_eq!(l.success(150,false,100,3),(100,3));
    }
    #[test]
    fn specialist_discount_changes_only_coin_cost_and_preserves_gates(){
        let mut l=Loadout::default();let(mut cash,mut mat,mut parts)=(5000,200,[100;4]);
        let a=access();
        for denied in [Access{license:false,..a},Access{rank:3,..a},Access{blank:2,..a},Access{line:2,..a},Access{region:2,..a},Access{blueprints:0,..a},Access{boss_cleared:0,..a}]{
            assert!(l.forge_local(3,0,denied,&mut cash,&mut mat,&mut parts).is_err());
        }
        assert!(l.forge_local(4,0,a,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.forge_local(13,0,a,&mut cash,&mut mat,&mut parts).is_err());
        assert_eq!((cash,mat,parts),(5000,200,[100;4]));
        l.forge_local(3,0,a,&mut cash,&mut mat,&mut parts).unwrap();
        assert_eq!((cash,mat,parts),(4010,172,[88,100,100,100]));
        assert!(l.forge_local(3,0,a,&mut cash,&mut mat,&mut parts).is_err());
        l.refine_local(3,1,a,&mut cash,&mut mat,&mut parts).unwrap();
        assert_eq!((cash,mat,parts[0]),(3686,154,82));
        l.refine_local(3,2,a,&mut cash,&mut mat,&mut parts).unwrap();
        assert!(l.refine_local(3,3,a,&mut cash,&mut mat,&mut parts).is_err());
        l.award_core(1);
        assert!(l.refine_local(3,4,Access{boss_cleared:0,..a},&mut cash,&mut mat,&mut parts).is_err());
        l.refine_local(3,4,a,&mut cash,&mut mat,&mut parts).unwrap();
        assert_eq!(l.level(3),3);
    }
    #[test]
    fn refinement_pays_once_and_masterwork_needs_a_guardian_core(){
        let mut l=Loadout{owned:4,..Default::default()};
        let a=access();let(mut cash,mut mat,mut parts)=(5000,200,[100;4]);
        assert!(l.refine(2,0,a,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.refine(3,0,Access{region:2,..a},&mut cash,&mut mat,&mut parts).is_err());
        l.refine(3,0,a,&mut cash,&mut mat,&mut parts).unwrap();
        assert_eq!(l.level(3),1);assert_eq!((cash,mat,parts[0]),(4640,182,94));
        assert!(l.refine(3,0,a,&mut cash,&mut mat,&mut parts).is_err());
        l.refine(3,1,a,&mut cash,&mut mat,&mut parts).unwrap();
        assert!(l.refine(3,2,a,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.award_core(1));assert_eq!(l.revision,3);
        assert!(l.refine(3,3,Access{boss_cleared:0,..a},&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.refine(3,3,Access{rank:4,..a},&mut cash,&mut mat,&mut parts).is_err());
        l.refine(3,3,a,&mut cash,&mut mat,&mut parts).unwrap();
        assert_eq!((cash,mat,parts[0]),(2360,104,58));
        assert_eq!(l.refinement_snapshot(),(3<<4,[0;4]));
        assert!(l.refine(3,4,a,&mut cash,&mut mat,&mut parts).is_err());
        l.equip(0,3,4).unwrap();assert_eq!(l.success(104,false,100,3),(100,3));assert_eq!(l.success(105,false,100,3),(100,4));
        l.equip(0,0,5).unwrap();assert_eq!(l.level(3),3);assert_eq!(l.success(150,false,100,3),(100,3));
        l.cores[0]=CORE_MAX;assert!(!l.award_core(1));assert!(!l.award_core(0));assert_eq!(l.revision,6);
    }
    #[test]
    fn every_component_refines_independently_and_uses_only_equipped_effects(){
        let mut l=Loadout{owned:(1u16<<BASE_COUNT)-1,cores:[99;4],..Default::default()};
        let(mut cash,mut mat,mut parts)=(100000,10000,[10000;4]);
        for id in 1..=BASE_COUNT as u8{
            let d=definition(id).unwrap();let a=Access{region:d.region,..access()};
            for level in 1..=REFINE_MAX{let revision=l.revision;l.refine(id,revision,a,&mut cash,&mut mat,&mut parts).unwrap();assert_eq!(l.level(id),level);}
        }
        assert_eq!(l.refinement_snapshot(),(0x00ff_ffff,[96;4]));
        for (slot,id) in [(0,2),(1,5),(2,8),(3,11)]{let rev=l.revision;l.equip(slot,id,rev).unwrap();}
        assert_eq!((l.reel_saving(),l.reel_relief(),l.endurance()),(3,6,24));
        assert_eq!(l.success(135,true,100,5),(115,7));
        assert_eq!(l.success(135,false,100,5),(100,6));
        assert_eq!(l.success(0,true,0,0),(0,0));
    }
    #[test]
    fn mythical_recipes_require_actual_masterwork_and_leviathan_schematics(){
        let mut l=Loadout{owned:4,cores:[3;4],..Default::default()};
        let a=access();let(mut cash,mut mat,mut parts)=(5000,100,[100;4]);
        assert!(l.forge(13,0,a,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.award_abyssal());assert_eq!(l.relic_snapshot(),(15,1,1));
        assert!(l.forge(13,1,a,&mut cash,&mut mat,&mut parts).is_err());
        l.refinement=3<<4;
        for denied in [Access{rank:5,..a},Access{blank:3,..a},Access{line:3,..a},Access{boss_cleared:0,..a},Access{blueprints:0,..a},Access{region:2,..a}]{
            assert!(l.forge(13,1,denied,&mut cash,&mut mat,&mut parts).is_err());
        }
        l.cores[0]=1;assert!(l.forge(13,1,a,&mut cash,&mut mat,&mut parts).is_err());
        l.cores[0]=3;assert_eq!((cash,mat,parts),(5000,100,[100;4]));
        l.forge(13,1,a,&mut cash,&mut mat,&mut parts).unwrap();
        assert_eq!((cash,mat,parts[0]),(2600,60,80));
        assert_eq!(l.refinement_snapshot(),(3<<4,[1,3,3,3]));
        assert_eq!(l.relic_snapshot(),(15,0,2));assert_eq!(l.level(3),3);
        assert!(l.owns(3)&&l.owns(13));assert!(l.forge(13,1,a,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.forge(13,2,a,&mut cash,&mut mat,&mut parts).is_err());
        assert!(l.refine(13,2,a,&mut cash,&mut mat,&mut parts).is_err());
        l.equip(0,13,2).unwrap();assert_eq!(l.reel_saving(),2);
        assert_eq!(l.success(119,true,100,4),(100,4));
        assert_eq!(l.success(120,false,100,4),(100,5));
        assert_eq!(l.success(120,true,100,4),(100,6));
        l.equip(0,3,3).unwrap();assert_eq!(l.success(120,true,100,4),(100,5));
    }
    #[test]
    fn all_four_mythical_slots_have_bounded_contextual_effects(){
        let mut l=Loadout{owned:ALL_MASK,..Default::default()};
        for (slot,id) in [(0,13),(1,14),(2,15),(3,16)]{let rev=l.revision;l.equip(slot,id,rev).unwrap();}
        assert_eq!(l.snapshot(8),(65535,[13,14,15,16],4,8));
        assert_eq!(l.success(0,true,0,0),(0,0));
        assert_eq!(l.success(109,true,100,5),(100,5));
        assert_eq!(l.success(120,false,100,5),(112,6));
        assert_eq!(l.success(120,true,100,5),(136,7));
        assert_eq!((l.line_capacity(),l.reel_relief(),l.attack_relief(),l.start_focus(),l.endurance(),l.counter_focus()),(2,4,6,12,18,8));
        assert_eq!(l.level(16),0);assert!(l.equip(0,16,4).is_err());
        for _ in 0..CORE_MAX{assert!(l.award_abyssal());}
        assert!(!l.award_abyssal());assert_eq!(l.relic_snapshot(),(15,99,103));
    }
    #[test]
    fn slots_are_exclusive_and_effects_have_context(){
        let mut l=Loadout{owned:(1u16<<BASE_COUNT)-1,active:[0;4],revision:0,..Default::default()};
        l.equip(0,3,0).unwrap();l.equip(1,5,1).unwrap();l.equip(2,9,2).unwrap();l.equip(3,12,3).unwrap();
        assert_eq!(l.snapshot(8),(4095,[3,5,9,12],4,8));
        assert_eq!((l.line_capacity(),l.start_focus(),l.endurance()),(2,8,10));
        assert_eq!(l.success(150,true,100,5),(100,7));assert_eq!(l.success(150,false,100,5),(100,6));
        assert_eq!(l.success(0,true,0,0),(0,0));
        l.equip(1,6,4).unwrap();assert_eq!(l.success(125,true,100,5),(118,6));
        l.equip(2,8,5).unwrap();assert_eq!((l.line_capacity(),l.reel_relief()),(0,3));
        l.equip(3,11,6).unwrap();assert_eq!((l.start_focus(),l.endurance()),(0,15));
    }
}
