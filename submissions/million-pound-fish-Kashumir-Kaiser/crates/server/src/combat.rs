//! Optional, round-driven fishing combat. Starter/common encounters retain
//! their original checks. All resources live on the active encounter only.
use serde::{Deserialize,Serialize};
use std::sync::OnceLock;

#[derive(Clone,Copy,Debug,PartialEq,Eq,Serialize,Deserialize,Default)]
#[serde(rename_all="snake_case")]
pub enum Tactic { #[default] Reel, Brace, Release }

#[derive(Clone,Copy,Debug,PartialEq,Eq,Serialize,Deserialize,Default)]
#[serde(rename_all="snake_case")]
pub enum Attack { #[default] Steady, Surge, Dive, Armor, Lightning, Siphon, Rend, Mend, DragonCrush, Mirror, Bulwark, StormRend, AbyssalDrag, FinalCast }
#[derive(Clone,Copy,Debug,PartialEq,Eq,Serialize,Default)]
#[serde(rename_all="snake_case")]
pub enum Reaction { #[default] None, Countered, Pressured, Exposed }
#[derive(Debug,Deserialize)]
struct ProfileDef {
    species:u8,
    intensity:u8,
    phases:Vec<Vec<Attack>>,
}
#[derive(Deserialize)]
struct Catalog { profiles:Vec<ProfileDef> }
// Compile the catalog into a bounded direct index at first use. No profile
// searches, phase Vec indirection or heap-allocated patterns in a round.
#[derive(Clone,Copy)]
struct CompiledProfile {
    intensity: u8,
    phase_count: u8,
    lengths: [u8;5],
    phases: [[Attack;4];5],
}
fn catalog()->&'static [Option<CompiledProfile>;256]{
    static DATA:OnceLock<[Option<CompiledProfile>;256]>=OnceLock::new();
    DATA.get_or_init(||{
        let c:Catalog=serde_json::from_str(include_str!("../../../web/combat.json")).expect("combat catalog");
        let mut seen=0u64;
        for p in &c.profiles{
            assert!((1..=crate::species::COUNT as u8).contains(&p.species));
            let bit=1u64<<(p.species-1);assert_eq!(seen&bit,0);seen|=bit;
            assert!((1..=4).contains(&p.intensity));
            assert_eq!(p.phases.len(),if p.species==17{crate::balance::LEVIATHAN_PHASES as usize}else if (18..=21).contains(&p.species)||(50..=53).contains(&p.species){3}else{1});
            assert!(p.phases.iter().all(|v|!v.is_empty()&&v.len()<=4&&v.iter().all(|&a|a!=Attack::Steady)));
        }
        assert_eq!(c.profiles.len(),37);
        let mut table=[None;256];
        for p in c.profiles {
            let mut compiled=CompiledProfile{intensity:p.intensity,phase_count:p.phases.len() as u8,lengths:[0;5],phases:[[Attack::Steady;4];5]};
            assert!(p.phases.len()<=compiled.phases.len());
            for (i,pattern) in p.phases.into_iter().enumerate() {
                compiled.lengths[i]=pattern.len() as u8;
                compiled.phases[i][..pattern.len()].copy_from_slice(&pattern);
            }
            table[p.species as usize]=Some(compiled);
        }
        table
    })
}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub struct Profile { pub intensity:u8, species:u8 }
impl Profile {
    pub fn for_species(species:u8)->Option<Self>{
        let species=crate::species::family(species);
        catalog()[species as usize].as_ref().map(|p|Self{species,intensity:p.intensity})
    }
    // No RNG calls: check seeds, catch weights and competition randomness
    // remain unchanged. A counter is always followed by a steady round.
    pub fn attack(self,phase:u8,turn:u32)->Attack{self.attack_variant(phase,turn,false)}
    pub fn attack_variant(self,phase:u8,turn:u32,ascended:bool)->Attack{
        let interval=if ascended||self.species==crate::species::LEVIATHAN&&phase>=2{2}else{3};
        let offset=if interval==2{1}else if self.intensity>=3{2}else{1};
        if turn%interval!=offset{return Attack::Steady;}
        let def=catalog()[self.species as usize].as_ref().expect("validated combat profile");
        let phase=(phase as usize).min(def.phase_count as usize-1);
        def.phases[phase][(turn/interval) as usize%def.lengths[phase] as usize]
    }
}
#[derive(Clone,Copy,Debug,Serialize)]
pub struct Line {
    pub tension:u8,
    pub endurance:u8,
    pub endurance_max:u8,
    pub tactic:Tactic,
    pub chosen:bool,
    pub last_overload:bool,
    pub last_exhausted:bool,
    pub opening:bool,
    pub reaction:Reaction,
    #[serde(skip)] reel_saving:u8,
    #[serde(skip)] reel_relief:u8,
    #[serde(skip)] attack_relief:u8,
}
impl Line {
    #[cfg(test)]
    pub fn new(endurance_points:u8)->Self{Self::with_tackle(endurance_points,0,0,0)}
    pub fn with_tackle(endurance_points:u8,extra_endurance:u8,reel_saving:u8,reel_relief:u8)->Self{
        let max=100+endurance_points.min(8)*5+extra_endurance.min(24);
        Self{tension:20,endurance:max,endurance_max:max,tactic:Tactic::Reel,chosen:false,last_overload:false,last_exhausted:false,opening:false,reaction:Reaction::None,reel_saving:reel_saving.min(3),reel_relief:reel_relief.min(6),attack_relief:0}
    }
    pub fn with_attack_relief(mut self,relief:u8)->Self{self.attack_relief=relief.min(6);self}
    pub fn select(&mut self,tactic:Tactic)->bool{
        if self.chosen{return false;}
        self.tactic=tactic;self.chosen=true;true
    }
    pub fn next_round(&mut self){self.tactic=Tactic::Reel;self.chosen=false;}
    pub fn productive(&self)->bool{self.tactic!=Tactic::Release}
    #[cfg(test)]
    pub fn settle(&mut self,profile:Profile,quality:u16,pulls:u32)->Resolution{
        self.settle_attack(profile,Attack::Steady,quality,pulls,false)
    }
    pub fn settle_attack(&mut self,profile:Profile,attack:Attack,quality:u16,pulls:u32,supported:bool)->Resolution{
        let mut r=Resolution{pulls:0,score_pct:0,damage:0};
        let opening=std::mem::take(&mut self.opening);
        self.reaction=Reaction::None;
        self.last_overload=false;self.last_exhausted=false;
        if quality==0{
            self.tension=self.tension.saturating_add(12+profile.intensity*4);
            self.endurance=self.endurance.saturating_sub(4);
        }else{
            match self.tactic{
                Tactic::Reel=>{
                    let cost=(6+profile.intensity).saturating_sub(self.reel_saving);
                    let exhausted=self.endurance<cost;
                    self.endurance=self.endurance.saturating_sub(cost);
                    self.tension=self.tension.saturating_add((profile.intensity*2+if quality<110{12}else{0}).saturating_sub(self.reel_relief));
                    self.last_exhausted=exhausted;
                    r.pulls=if exhausted{pulls.min(1)}else{pulls};
                    r.score_pct=if exhausted{50}else{100};
                }
                Tactic::Brace=>{
                    self.tension=self.tension.saturating_sub(12);
                    self.endurance=self.endurance.saturating_add(4).min(self.endurance_max);
                    r.pulls=pulls.div_ceil(2);r.score_pct=50;
                }
                Tactic::Release=>{
                    self.tension=self.tension.saturating_sub(35);
                    self.endurance=self.endurance.saturating_add(30).min(self.endurance_max);
                }
            }
        }
        // Openings last for exactly the following round; a miss, Release
        // or exhausted Reel forfeits the bonus. No shared/free crew damage.
        if opening&&quality>0&&r.pulls>0&&!self.last_exhausted{
            r.pulls=r.pulls.saturating_add(1);self.reaction=Reaction::Exposed;
        }
        if attack!=Attack::Steady{
            let countered=quality>0&&match attack{
                Attack::Steady=>false,
                Attack::Surge=>self.tactic==Tactic::Brace,
                Attack::Dive=>self.tactic==Tactic::Release,
                Attack::Armor=>self.tactic==Tactic::Reel&&quality>=120&&!self.last_exhausted,
                Attack::Lightning=>self.tactic==Tactic::Release||(self.tactic==Tactic::Brace&&quality>=110),
                Attack::Siphon=>self.tactic==Tactic::Brace&&quality>=110,
                Attack::Rend=>self.tactic==Tactic::Release||(self.tactic==Tactic::Brace&&quality>=120),
                Attack::Mend|Attack::Bulwark=>self.tactic==Tactic::Reel&&quality>=120&&!self.last_exhausted,
                Attack::DragonCrush=>self.tactic==Tactic::Brace&&quality>=110,
                Attack::Mirror=>self.tactic==Tactic::Release,
                Attack::StormRend=>self.tactic==Tactic::Release||(self.tactic==Tactic::Brace&&quality>=120),
                Attack::AbyssalDrag=>self.tactic==Tactic::Release&&quality>=100,
                Attack::FinalCast=>self.tactic==Tactic::Reel&&quality>=120&&!self.last_exhausted&&self.endurance>=20&&self.tension<=70&&r.pulls>0,
            };
            if countered{
                self.opening=true;self.reaction=Reaction::Countered;
                // The carp's downward slam can be redirected into the fish.
                if attack==Attack::DragonCrush&&r.pulls>0{r.pulls=r.pulls.saturating_add(2);}
            }
            else{
                let (tension,fatigue)=match attack{
                    Attack::Steady|Attack::Armor|Attack::Mend|Attack::Bulwark=>(0u8,0u8),
                    Attack::DragonCrush=>(22,8),
                    // Reflect only actual productive pull effort, before the cap.
                    Attack::Mirror=>((r.pulls.min(6)*4) as u8,0),
                    Attack::StormRend=>(20,12),
                    Attack::AbyssalDrag=>(18,28),
                    // Defensive recovery during the final trial is safe, but cannot finish it.
                    Attack::FinalCast=>(0,0),
                    Attack::Surge=>(18,0),Attack::Dive=>(6,12),Attack::Lightning=>(24,8),
                    Attack::Siphon=>(10,24),Attack::Rend=>(8,0),
                };
                // Shared Line's verified helper protection reduces incoming
                // attack tension, never the base tension or overload damage.
                let reduction=(if supported{8u8}else{0}).saturating_add(if quality>0{self.attack_relief}else{0});
                self.tension=self.tension.saturating_add(tension.saturating_sub(reduction));
                self.endurance=self.endurance.saturating_sub(fatigue);
                if matches!(attack,Attack::Armor|Attack::Mirror|Attack::Bulwark|Attack::FinalCast){r.pulls=r.pulls.min(1);}
                // Thunderjaw tears an already strained line even on a hit.
                // Overload below is a separate, existing damage source.
                if attack==Attack::Rend||(attack==Attack::StormRend&&self.tension>=70){r.damage=1;}
                self.reaction=Reaction::Pressured;
            }
        }
        // Pressure is independent of missed-check damage. A guard does not
        // protect against an overloaded line, even on a successful check.
        if self.tension>=100{self.tension=60;r.damage=r.damage.saturating_add(1);self.last_overload=true;}
        r
    }
}
// One shared recovery per completed round, never per crew member and never a resurrection.
pub fn heals_stamina(attack:Attack)->bool{matches!(attack,Attack::Mend|Attack::Bulwark)}
pub fn recover_stamina(attack:Attack,remaining:u32,max:u32,countered:bool)->u32{
    let recovery=match attack{Attack::Mend=>2,Attack::Bulwark=>3,_=>0};
    if recovery>0&&remaining>0&&!countered{remaining.saturating_add(recovery).min(max)}else{remaining}
}
// Final gate: evaluate after snapped lines are removed, using the current round only.
pub fn final_stamina(attack:Attack,remaining:u32,owner_countered:bool)->u32{
    if remaining==0&&!(attack==Attack::FinalCast&&owner_countered){1}else{remaining}
}
#[derive(Debug,PartialEq,Eq)]
pub struct Resolution{pub pulls:u32,pub score_pct:u32,pub damage:u8}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn indexed_combat_catalog_matches_original_for_every_species_and_attack_cycle() {
        let original:Catalog=serde_json::from_str(include_str!("../../../web/combat.json")).unwrap();
        for species in 0..=u8::MAX {
            let family=crate::species::family(species);
            let reference=original.profiles.iter().find(|p|p.species==family);
            let actual=Profile::for_species(species);
            assert_eq!(actual.is_some(),reference.is_some());
            let (Some(mut profile),Some(def))=(actual,reference) else {continue;};
            assert_eq!(profile.intensity,def.intensity);
            for intensity in 1..=4 {
                profile.intensity=intensity;
                for phase in [0,1,2,3,4,5,u8::MAX] {
                    for ascended in [false,true] {
                        for turn in (0..=96u32).chain([u32::MAX-2,u32::MAX-1,u32::MAX]) {
                            let interval=if ascended||family==crate::species::LEVIATHAN&&phase>=2{2}else{3};
                            let offset=if interval==2{1}else if intensity>=3{2}else{1};
                            let expected=if turn%interval!=offset {Attack::Steady}else{
                                let pattern=&def.phases[(phase as usize).min(def.phases.len()-1)];
                                pattern[(turn/interval) as usize%pattern.len()]
                            };
                            assert_eq!(profile.attack_variant(phase,turn,ascended),expected);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn mutated_attacks_counter_and_recover_once_without_reviving(){
        let p=Profile::for_species(41).unwrap();assert_eq!(p.intensity,3);
        for id in 34..=41{let q=Profile::for_species(id).unwrap();assert_ne!(q.attack(0,2),Attack::Steady);}
        let mut a=Line::new(0);let mut b=Line::new(0);b.select(Tactic::Brace);
        a.settle_attack(p,Attack::Siphon,120,5,false);b.settle_attack(p,Attack::Siphon,120,5,false);
        assert_eq!(a.endurance,67);assert_eq!(b.endurance,100);assert!(b.opening);
        let mut l=Line::new(0);l.select(Tactic::Brace);
        assert_eq!(l.settle_attack(p,Attack::Rend,119,5,false).damage,1);
        l.next_round();l.select(Tactic::Release);assert_eq!(l.settle_attack(p,Attack::Rend,150,5,false).damage,0);
        l.next_round();l.select(Tactic::Release);assert_eq!(l.settle_attack(p,Attack::Rend,0,0,false).damage,1);
        let mut l=Line::new(0);l.tension=95;
        assert_eq!(l.settle_attack(p,Attack::Rend,150,5,false).damage,2);
        let mut l=Line::new(0);l.settle_attack(p,Attack::Mend,120,5,false);assert!(l.opening);
        let mut l=Line::new(0);l.endurance=0;l.settle_attack(p,Attack::Mend,150,5,false);assert!(!l.opening);
        assert_eq!(recover_stamina(Attack::Mend,5,10,false),7);
        assert_eq!(recover_stamina(Attack::Mend,9,10,false),10);
        assert_eq!(recover_stamina(Attack::Mend,0,10,false),0);
        assert_eq!(recover_stamina(Attack::Mend,5,10,true),5);
        assert_eq!(recover_stamina(Attack::Rend,5,10,false),5);
    }
    #[test]
    fn regional_signature_attacks_require_distinct_verified_responses(){
        let carp=Profile::for_species(18).unwrap();
        let mut l=Line::new(0);
        assert_eq!(l.settle_attack(carp,Attack::DragonCrush,120,5,false).pulls,5);
        assert_eq!((l.tension,l.endurance,l.reaction),(48,83,Reaction::Pressured));
        let mut l=Line::new(0);l.select(Tactic::Brace);
        assert_eq!(l.settle_attack(carp,Attack::DragonCrush,110,5,false).pulls,5);
        assert_eq!((l.tension,l.endurance,l.reaction),(8,100,Reaction::Countered));
        assert!(l.opening);
        let mut l=Line::new(0);l.select(Tactic::Brace);
        l.settle_attack(carp,Attack::DragonCrush,109,5,false);
        assert_eq!(l.reaction,Reaction::Pressured);
        let koi=Profile::for_species(19).unwrap();
        let mut a=Line::new(0);let mut b=a;
        assert_eq!(a.settle_attack(koi,Attack::Mirror,150,5,false).pulls,1);
        assert_eq!(b.settle_attack(koi,Attack::Mirror,150,100,false).pulls,1);
        assert_eq!((a.tension,b.tension),(46,50));
        let mut l=Line::new(0);l.select(Tactic::Release);
        let r=l.settle_attack(koi,Attack::Mirror,150,5,false);
        assert_eq!((r.pulls,r.score_pct,l.reaction),(0,0,Reaction::Countered));
        let mut l=Line::new(0);l.select(Tactic::Release);
        l.settle_attack(koi,Attack::Mirror,0,5,false);assert!(!l.opening);
        let jade=Profile::for_species(20).unwrap();
        let mut l=Line::new(0);
        assert_eq!(l.settle_attack(jade,Attack::Bulwark,119,5,false).pulls,1);
        assert_eq!(l.reaction,Reaction::Pressured);
        let mut l=Line::new(0);
        assert_eq!(l.settle_attack(jade,Attack::Bulwark,120,5,false).pulls,5);
        assert!(l.opening);
        let mut l=Line::new(0);l.endurance=0;
        l.settle_attack(jade,Attack::Bulwark,150,5,false);
        assert_eq!(l.reaction,Reaction::Pressured);
        assert!(heals_stamina(Attack::Bulwark));
        assert_eq!(recover_stamina(Attack::Bulwark,5,10,false),8);
        assert_eq!(recover_stamina(Attack::Bulwark,9,10,false),10);
        assert_eq!(recover_stamina(Attack::Bulwark,5,10,true),5);
        assert_eq!(recover_stamina(Attack::Bulwark,0,10,false),0);
        let shark=Profile::for_species(21).unwrap();
        let mut l=Line::new(0);l.tension=55;
        assert_eq!(l.settle_attack(shark,Attack::StormRend,150,5,false).damage,1);
        assert_eq!((l.tension,l.endurance),(81,79));
        let mut l=Line::new(0);
        assert_eq!(l.settle_attack(shark,Attack::StormRend,150,5,false).damage,0);
        let mut l=Line::new(0);l.tension=90;l.select(Tactic::Release);
        assert_eq!(l.settle_attack(shark,Attack::StormRend,150,5,false).damage,0);
        assert!(l.opening);
        let mut l=Line::new(0);l.tension=90;l.select(Tactic::Release);
        assert_eq!(l.settle_attack(shark,Attack::StormRend,0,0,false).damage,2);
        assert!(!l.opening);
    }
    #[test]
    fn every_regional_phase_starts_its_own_signature_attack_cycle(){
        for (species,signature) in [(18,Attack::DragonCrush),(19,Attack::Mirror),(20,Attack::Bulwark),(21,Attack::StormRend)]{
            let p=Profile::for_species(species).unwrap();
            for phase in 0..3{assert_eq!(p.attack(phase,2),signature);assert_eq!(p.attack_variant(phase,1,true),signature);assert_eq!(p.attack_variant(phase,2,true),Attack::Steady);}
        }
    }
    #[test]
    fn mythical_spool_reduces_uncountered_attack_only_on_verified_hit(){
        let p=Profile::for_species(17).unwrap();
        let mut base=Line::new(0);let mut relic=base.with_attack_relief(6);
        base.settle_attack(p,Attack::Surge,150,5,false);relic.settle_attack(p,Attack::Surge,150,5,false);
        assert_eq!(base.tension-relic.tension,6);
        let mut a=Line::new(0);let mut b=a.with_attack_relief(6);
        assert_eq!(a.settle_attack(p,Attack::Lightning,0,0,false),b.settle_attack(p,Attack::Lightning,0,0,false));assert_eq!(a.tension,b.tension);
        let mut a=Line::new(0);let mut b=a.with_attack_relief(6);
        a.select(Tactic::Brace);b.select(Tactic::Brace);
        assert_eq!(a.settle_attack(p,Attack::Surge,150,5,false),b.settle_attack(p,Attack::Surge,150,5,false));assert_eq!(a.tension,b.tension);
        assert!(b.opening);assert_eq!(b.reaction,Reaction::Countered);
    }
    #[test]
    fn refined_component_caps_do_not_reduce_miss_pressure(){
        let p=Profile::for_species(17).unwrap();let mut l=Line::with_tackle(8,255,255,255);
        assert_eq!(l.endurance_max,164);l.settle(p,150,5);
        assert_eq!((l.tension,l.endurance),(22,157));l.next_round();l.settle(p,0,5);
        assert_eq!((l.tension,l.endurance),(50,153));
    }
    #[test]
    fn component_resource_bonuses_only_reduce_successful_reel_cost(){
        let p=Profile::for_species(17).unwrap();let mut l=Line::with_tackle(8,15,2,3);
        assert_eq!(l.endurance_max,155);
        l.settle(p,150,5);assert_eq!((l.tension,l.endurance),(25,147));
        l.next_round();l.settle(p,0,5);assert_eq!((l.tension,l.endurance),(53,143));
    }
    #[test]
    fn telegraphs_are_species_and_phase_specific_without_consecutive_attacks(){
        assert!(Profile::for_species(5).is_none());assert!(Profile::for_species(14).is_none());
        for id in 22..=crate::species::COUNT as u8{assert_eq!(Profile::for_species(id),Profile::for_species(crate::species::family(id)));}
        assert_eq!(Profile::for_species(6).unwrap().attack(0,1),Attack::Surge);
        assert_eq!(Profile::for_species(9).unwrap().attack(0,1),Attack::Dive);
        assert_eq!(Profile::for_species(13).unwrap().attack(0,1),Attack::Armor);
        assert_eq!(Profile::for_species(15).unwrap().attack(0,1),Attack::Lightning);
        let p=Profile::for_species(17).unwrap();
        assert_eq!(p.attack(0,2),Attack::Dive);assert_eq!(p.attack(1,2),Attack::AbyssalDrag);
        assert_eq!(p.attack(2,1),Attack::Lightning);assert_eq!(p.attack(2,2),Attack::Steady);
        assert_eq!(p.attack(2,3),Attack::Surge);
        assert_eq!(p.attack(3,0),Attack::Steady);assert_eq!(p.attack(3,1),Attack::Rend);assert_eq!(p.attack(3,3),Attack::Siphon);
        assert_eq!(p.attack(4,1),Attack::FinalCast);assert_eq!(p.attack(4,3),Attack::FinalCast);
        for species in 1..=crate::species::COUNT as u8{
            if let Some(p)=Profile::for_species(species){
                for phase in 0..(if species==17{crate::balance::LEVIATHAN_PHASES}else{3}){for turn in 0..100{
                    if p.attack(phase,turn)!=Attack::Steady{assert_eq!(p.attack(phase,turn+1),Attack::Steady);}
                }}
            }
        }
    }
    #[test]
    fn counters_open_one_personal_window_and_misses_cannot_counter(){
        let p=Profile::for_species(18).unwrap();let mut l=Line::new(0);
        l.select(Tactic::Brace);
        assert_eq!(l.settle_attack(p,Attack::Surge,120,5,false).pulls,3);
        assert!(l.opening);assert_eq!(l.reaction,Reaction::Countered);
        l.next_round();assert_eq!(l.settle_attack(p,Attack::Steady,120,5,false).pulls,6);
        assert!(!l.opening);assert_eq!(l.reaction,Reaction::Exposed);
        l.next_round();assert_eq!(l.settle_attack(p,Attack::Steady,120,5,false).pulls,5);
        l.next_round();l.select(Tactic::Release);
        assert_eq!(l.settle_attack(p,Attack::Dive,120,5,false).pulls,0);assert!(l.opening);
        l.next_round();l.settle_attack(p,Attack::Steady,0,5,false);assert!(!l.opening);
        l.next_round();l.select(Tactic::Brace);l.settle_attack(p,Attack::Surge,0,5,false);
        assert!(!l.opening);assert_eq!(l.reaction,Reaction::Pressured);
    }
    #[test]
    fn armor_lightning_and_helper_protection_have_distinct_effects(){
        let p=Profile::for_species(21).unwrap();
        let mut l=Line::new(0);assert_eq!(l.settle_attack(p,Attack::Armor,119,5,false).pulls,1);
        assert!(!l.opening);
        l.next_round();assert_eq!(l.settle_attack(p,Attack::Armor,120,5,false).pulls,5);assert!(l.opening);
        let mut a=Line::new(0);let mut b=a;
        a.settle_attack(p,Attack::Lightning,120,5,false);b.settle_attack(p,Attack::Lightning,120,5,true);
        assert_eq!(a.tension-b.tension,8);assert_eq!(a.endurance,b.endurance);assert!(!b.opening);
        let mut l=Line::new(0);l.select(Tactic::Brace);l.settle_attack(p,Attack::Lightning,109,5,false);assert!(!l.opening);
        l.next_round();l.select(Tactic::Brace);l.settle_attack(p,Attack::Lightning,110,5,false);assert!(l.opening);
    }
    #[test]
    fn deliberate_play_can_clear_every_boss_with_low_level_gear(){
        for species in 17..=21{
            let p=Profile::for_species(species).unwrap();
            let boss=crate::bosses::by_species(species);
            for (blank,quality) in [(1,120),(4,150)]{
                let mut l=Line::new(0);let mut rounds=0;
                for phase in 0..(if species==17{crate::balance::LEVIATHAN_PHASES}else{3}){
                    let rule=boss.map(|b|&b.phases[phase as usize]);
                    let mut remaining=rule.map_or_else(||crate::balance::leviathan_pulls(phase),|r|r.pulls);
                    let base=crate::balance::rod_pulls(blank,quality);
                    let pulls=rule.map_or(base,|r|r.effective_pulls(quality,base));
                    let mut turn=0;
                    while remaining>0{
                        rounds+=1;assert!(rounds<300,"species {species}, blank {blank}");l.next_round();
                        let attack=p.attack(phase,turn);turn+=1;
                        let tactic=match attack{
                            Attack::Surge|Attack::DragonCrush|Attack::Siphon=>Tactic::Brace,
                            Attack::Dive|Attack::Lightning|Attack::Mirror|Attack::StormRend|Attack::AbyssalDrag|Attack::Rend=>Tactic::Release,
                            Attack::FinalCast if l.endurance>=30&&l.tension<=62=>Tactic::Reel,
                            Attack::FinalCast=>Tactic::Release,
                            Attack::Bulwark if l.endurance>=6+p.intensity&&l.tension<70=>Tactic::Reel,
                            _ if l.endurance<20||l.tension>=70=>Tactic::Release,
                            _=>Tactic::Reel,
                        };l.select(tactic);
                        let r=l.settle_attack(p,attack,quality,pulls,false);
                        assert_eq!(r.damage,0,"species {species}, attack {attack:?}, blank {blank}");
                        remaining=recover_stamina(attack,remaining.saturating_sub(r.pulls),rule.map_or_else(||crate::balance::leviathan_pulls(phase),|r|r.pulls),l.reaction==Reaction::Countered);
                        if species==17&&phase==crate::balance::LEVIATHAN_PHASES-1{remaining=final_stamina(attack,remaining,l.reaction==Reaction::Countered);}
                    }
                }
            }
        }
    }
    #[test]
    fn resources_are_bounded_and_tactics_require_verified_hits(){
        let p=Profile::for_species(17).unwrap();let mut l=Line::new(8);
        assert_eq!(l.endurance,140);assert!(Profile::for_species(1).is_none());
        assert!(l.select(Tactic::Reel));assert!(!l.select(Tactic::Release));
        assert_eq!(l.settle(p,150,5),Resolution{pulls:5,score_pct:100,damage:0});
        assert_eq!((l.tension,l.endurance),(28,130));
        l.next_round();assert!(l.select(Tactic::Brace));
        assert_eq!(l.settle(p,100,5),Resolution{pulls:3,score_pct:50,damage:0});
        assert_eq!((l.tension,l.endurance),(16,134));
        l.next_round();l.select(Tactic::Release);
        assert_eq!(l.settle(p,150,5),Resolution{pulls:0,score_pct:0,damage:0});
        assert_eq!((l.tension,l.endurance),(0,140));
        l.next_round();l.select(Tactic::Release);
        assert_eq!(l.settle(p,0,5),Resolution{pulls:0,score_pct:0,damage:0});
        assert_eq!((l.tension,l.endurance),(28,136));
    }
    #[test]
    fn overload_and_exhaustion_do_not_disappear_after_a_hit(){
        let p=Profile::for_species(17).unwrap();let mut l=Line::new(0);
        l.tension=95;l.endurance=2;
        assert_eq!(l.settle(p,150,8),Resolution{pulls:1,score_pct:50,damage:1});
        assert!(l.last_overload&&l.last_exhausted);assert_eq!((l.tension,l.endurance),(60,0));
        l.next_round();assert_eq!(l.tactic,Tactic::Reel);assert!(!l.chosen);
        l.select(Tactic::Release);l.settle(p,150,8);
        assert_eq!((l.tension,l.endurance),(25,30));assert!(!l.last_overload&&!l.last_exhausted);
    }
    #[test]
    fn leviathan_descent_and_final_cast_require_verified_resource_control(){
        let p=Profile::for_species(17).unwrap();
        let mut l=Line::new(0);l.settle_attack(p,Attack::AbyssalDrag,150,5,false);
        assert_eq!((l.tension,l.endurance,l.reaction),(46,62,Reaction::Pressured));
        let mut l=Line::new(0);l.select(Tactic::Release);
        let r=l.settle_attack(p,Attack::AbyssalDrag,100,5,false);
        assert_eq!((r.pulls,r.score_pct,l.reaction),(0,0,Reaction::Countered));
        for (quality,endurance,tension,tactic,success) in [
            (120,30,62,Tactic::Reel,true),(119,100,20,Tactic::Reel,false),
            (150,29,20,Tactic::Reel,false),(150,100,63,Tactic::Reel,false),
            (150,100,20,Tactic::Brace,false),(150,100,20,Tactic::Release,false),
            (0,100,20,Tactic::Reel,false),(150,100,20,Tactic::Reel,true),
        ]{
            let mut l=Line::new(0);l.endurance=endurance;l.tension=tension;l.select(tactic);
            let r=l.settle_attack(p,Attack::FinalCast,quality,5,false);
            assert_eq!(l.reaction==Reaction::Countered,success);
            assert_eq!(final_stamina(Attack::FinalCast,0,success),u32::from(!success));
            if !success{assert!(r.pulls<=1);}
        }
        assert_eq!(final_stamina(Attack::Steady,0,true),1);
        assert_eq!(final_stamina(Attack::FinalCast,5,true),5);
        assert_eq!(final_stamina(Attack::FinalCast,0,false),1);
    }
}
