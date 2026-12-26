//! Account-scoped fishing cultivation. Only completed encounters mutate it.
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Deserialize)]
struct Rank {
    id: u8,
    xp: u32,
    weight: u32,
}
#[derive(Deserialize)]
pub struct AttributeRules {
    pub points_per_rank:u8,
    pub cap:u8,
    strength_step:u8,
    strength_quality:u16,
    control_pct:u32,
    endurance_step:u8,
    focus_start:u8,
    focus_regen_step:u8,
    luck_pct:u32,
}
#[derive(Deserialize)]
struct MasteryRules {
    school_thresholds:[u16;5],
    technique_thresholds:[u16;5],
    species_credit:Vec<u16>,
    focus_discount:[u8;5],
    dragon_quality:[u16;4],
    yin_damage:[u8;4],
    yin_focus:[u8;4],
    jade_score_pct:u32,
    storm_score_pct:u32,
    storm_quality:u16,
}
#[derive(Deserialize)]
struct CrownRules{rank:u8,coins:u64,materials:u32,parts:u32}
#[derive(Deserialize)]
struct Catalog {
    ranks: [Rank; 9],
    species_xp: Vec<u32>,
    weight_step: u32,
    weight_bonus_cap: u32,
    first_discovery_pct: u32,
    minimum_share_pct: u32,
    attributes: AttributeRules,
    mastery: MasteryRules,
    crown:CrownRules,
}
fn catalog() -> &'static Catalog {
    static DATA: OnceLock<Catalog> = OnceLock::new();
    DATA.get_or_init(|| {
        let c: Catalog = serde_json::from_str(include_str!("../../../web/progression.json")).expect("progression catalog");
        assert_eq!((c.ranks[0].xp,c.ranks[0].weight),(0,0));
        for (i,r) in c.ranks.iter().enumerate() { assert_eq!(usize::from(r.id), i); }
        assert!(c.ranks.windows(2).all(|w| w[0].xp < w[1].xp && w[0].weight < w[1].weight));
        assert_eq!(c.species_xp.len(),crate::species::COUNT);
        assert!(c.species_xp.iter().all(|&v| v > 0 && v <= 10_000));
        assert!(c.weight_step > 0 && c.weight_bonus_cap <= 100 && c.first_discovery_pct <= 100);
        assert!((1..=100).contains(&c.minimum_share_pct));
        let a=&c.attributes;
        assert!(a.points_per_rank>0 && a.points_per_rank<=8 && a.cap>0 && a.cap<=16);
        assert!(a.strength_step>0 && a.endurance_step>0 && a.focus_regen_step>0 && a.strength_quality<=150);
        assert!(u32::from(a.cap)*a.control_pct<=100 && u32::from(a.cap)*a.luck_pct<=20);
        assert!(u16::from(a.cap)*u16::from(a.focus_start)<=40);
        assert_eq!(c.crown.rank,c.ranks.last().unwrap().id);
        assert!(c.crown.coins>0&&c.crown.coins<=4000&&c.crown.materials>0&&c.crown.materials<=60&&c.crown.parts>0&&c.crown.parts<=12);
        let m=&c.mastery;
        for thresholds in [&m.school_thresholds,&m.technique_thresholds]{
            assert_eq!(thresholds[0],0);
            assert!(thresholds.windows(2).all(|w|w[0]<w[1]));
        }
        assert_eq!(m.species_credit.len(),crate::species::COUNT);
        assert!(m.species_credit.iter().all(|&v|v>0&&v<=20));
        assert_eq!(m.focus_discount[0],0);
        assert!(m.focus_discount.windows(2).all(|w|w[0]<=w[1])&&m.focus_discount[4]<=10);
        assert!(m.dragon_quality.iter().all(|&v|v>0&&v<=150)&&m.dragon_quality.windows(2).all(|w|w[0]>=w[1]));
        assert!(m.yin_damage.iter().all(|&v|v<=2)&&m.yin_focus.iter().all(|&v|v<=10));
        assert!(m.jade_score_pct<=10&&m.storm_score_pct<=10&&m.storm_quality>0&&m.storm_quality<=150);
        c
    })
}

#[derive(Default, Debug, Serialize)]
pub struct Record {
    pub xp: u32,
    pub rank: u8,
    pub catches: u32,
    pub shares: u32,
    pub best: u32,
    pub crew_best: u32,
    pub attributes: [u8;5],
    pub build_revision: u32,
    pub school_xp:[u16;4],
    pub technique_xp:[u16;crate::skills::COUNT],
    pub stance:u8,
}
#[derive(Clone, Copy)]
pub struct Credit {
    pub species: u8,
    pub weight: u32,
    pub role: u8,
    pub score: u32,
    pub total: u64,
    pub won: bool,
    pub owner_won: bool,
    pub discovery: bool,
}
pub fn reward(e: Credit) -> u32 {
    let c = catalog();
    let Some(base) = e.species.checked_sub(1).and_then(|i| c.species_xp.get(i as usize)) else { return 0; };
    // The owner's starting ten points are not a verified hit. The remaining
    // positive score comes exclusively from successful server-verified checks.
    if e.score <= (if e.role == 1 { 10 } else { 0 }) || e.total == 0 { return 0; }
    if !e.won && u64::from(e.score) * 100 < e.total.saturating_mul(u64::from(c.minimum_share_pct)) { return 0; }
    let base = *base + (e.weight / c.weight_step).min(c.weight_bonus_cap);
    if e.won {
        return base + if e.discovery { base * c.first_discovery_pct / 100 } else { 0 };
    }
    let share_pct = (u64::from(e.score) * 100 / e.total).min(100) as u32;
    // 23–80% for meaningful surviving non-winners. Losing rivals can earn
    // training XP, but only a winner or an invited successful crew gets records.
    (base * (20 + 60 * share_pct / 100) / 100).max(1)
}
// Account-bound proof of a truly solo Leviathan clear, plus an atomic one-time award.
#[derive(Default,Debug)]
pub struct Crown{solo:bool,claimed:bool}
impl Crown{
    pub const READY:u8=15;
    pub fn mask(&self,p:&Record,ascended:u8,license:bool)->u8{
        u8::from(license&&p.rank>=catalog().crown.rank)
            |(u8::from(p.all_schools_mastered())<<1)
            |(u8::from(ascended&15==15)<<2)
            |(u8::from(self.solo)<<3)
            |(u8::from(self.claimed)<<4)
    }
    // Only call after the owner's actual final gate and line-survival settlement.
    pub fn credit_solo(&mut self,e:Credit,solo:bool)->bool{
        if self.solo||!solo||e.species!=crate::species::LEVIATHAN||e.weight!=1_000_000||e.role!=1||!e.won||!e.owner_won||reward(e)==0{return false;}
        self.solo=true;true
    }
    pub fn claim(&mut self,p:&Record,ascended:u8,license:bool,cash:&mut u64,materials:&mut u32,parts:&mut [u32;4])->Result<(),&'static str>{
        if self.claimed{return Err("The Ocean Sovereign reward has already been claimed.");}
        if self.mask(p,ascended,license)!=Self::READY{return Err("Complete all four Ocean Sovereign requirements first.");}
        let c=&catalog().crown;
        let next_cash=cash.checked_add(c.coins).ok_or("Coin balance is full.")?;
        let next_materials=materials.checked_add(c.materials).ok_or("Material stock is full.")?;
        let mut next_parts=*parts;
        for part in &mut next_parts{*part=part.checked_add(c.parts).ok_or("Regional part stock is full.")?;}
        *cash=next_cash;*materials=next_materials;*parts=next_parts;self.claimed=true;Ok(())
    }
}
fn mastery_tier(xp:u16, thresholds:&[u16;5])->usize {
    thresholds.iter().rposition(|&v|v<=xp).unwrap_or(0)
}
impl Record {
    pub fn all_schools_mastered(&self)->bool{let cap=catalog().mastery.school_thresholds[4];self.school_xp.iter().all(|&xp|xp>=cap)}
    pub fn school_tier(&self,school:u8)->usize {
        school.checked_sub(1).and_then(|i|self.school_xp.get(i as usize))
            .map_or(0,|&xp|mastery_tier(xp,&catalog().mastery.school_thresholds))
    }
    fn active_tier(&self,school:u8)->Option<usize> {
        if self.stance!=school {return None;}
        self.school_tier(school).checked_sub(1)
    }
    pub fn technique_mastered(&self,id:u8)->bool {
        id.checked_sub(1).and_then(|i|self.technique_xp.get(i as usize))
            .is_some_and(|&xp|xp>=catalog().mastery.technique_thresholds[4])
    }
    // Only inspect techniques actually applied in this completed encounter.
    pub fn mastered_mask(&self,mut mask:u32)->u32 {
        let mut mastered=0;
        while mask!=0 {
            let i=mask.trailing_zeros();
            let bit=1u32<<i;
            mask&=!bit;
            if self.technique_mastered(i as u8+1){mastered|=bit;}
        }
        mastered
    }
    pub fn technique_discount(&self,id:u8)->u8 {
        let m=&catalog().mastery;
        id.checked_sub(1).and_then(|i|self.technique_xp.get(i as usize))
            .map_or(0,|&xp|m.focus_discount[mastery_tier(xp,&m.technique_thresholds)])
    }
    pub fn set_stance(&mut self,revision:u32,school:u8)->Result<(),&'static str>{
        if revision!=self.build_revision{return Err("Build changed. Try again with the updated allocation.");}
        if school!=0&&self.school_tier(school)==0{return Err("Reach Initiate mastery in that school first.");}
        if school==self.stance{return Err("School stance is unchanged.");}
        let next=self.build_revision.checked_add(1).ok_or("Build revision limit reached.")?;
        self.stance=school;self.build_revision=next;
        Ok(())
    }
    pub fn stance_pulls(&self,quality:u16)->u32 {
        self.active_tier(1).map_or(0,|i|u32::from(quality>=catalog().mastery.dragon_quality[i]))
    }
    fn stance_damage(&self)->u8 {
        self.active_tier(2).map_or(0,|i|catalog().mastery.yin_damage[i])
    }
    fn stance_focus(&self)->u8 {
        self.active_tier(2).map_or(0,|i|catalog().mastery.yin_focus[i])
    }
    pub fn stance_score_pct(&self,role:u8,quality:u16,paired_hit:bool)->u32 {
        if quality==0{return 0;}
        let m=&catalog().mastery;
        if paired_hit&&(role==1||role==2){
            if let Some(i)=self.active_tier(3){return (i as u32+1)*m.jade_score_pct;}
        }
        if quality>=m.storm_quality&&(role==1||role==3){
            if let Some(i)=self.active_tier(4){return (i as u32+1)*m.storm_score_pct;}
        }
        0
    }
    // Credit each actually applied, learned technique at most once per
    // completed catch, and each represented school at most once per catch.
    // Winning a catch or helping a winning owner is required; losing
    // challengers still receive ordinary XP but not school mastery.
    pub fn credit_mastery(&mut self,e:Credit,applied:u32,learned:u32)->bool{
        if applied&learned==0 || !(e.won||(e.role==2&&e.owner_won)) || reward(e)==0{return false;}
        let rules=&catalog().mastery;
        let Some(&gain)=e.species.checked_sub(1).and_then(|i|rules.species_credit.get(i as usize)) else{return false;};
        let mut schools=0u8;let mut changed=false;
        let mut mask=applied&learned;
        while mask!=0 {
            let i=mask.trailing_zeros() as usize;
            mask&=mask-1;
            let Some(skill)=crate::skills::definition(i as u8+1)else{continue;};
            schools|=1u8<<(skill.school-1);
            let xp=&mut self.technique_xp[i];
            let next=xp.saturating_add(gain).min(rules.technique_thresholds[4]);
            changed|=next!=*xp;*xp=next;
        }
        for i in 0..4{
            if schools&(1u8<<i)==0{continue;}
            let xp=&mut self.school_xp[i];
            let next=xp.saturating_add(gain).min(rules.school_thresholds[4]);
            changed|=next!=*xp;*xp=next;
        }
        changed
    }
    pub fn points(&self) -> u16 {
        u16::from(self.rank) * u16::from(catalog().attributes.points_per_rank)
    }
    pub fn set_build(&mut self, revision:u32, attributes:[u8;5], can_refund:bool) -> Result<(), &'static str> {
        if revision!=self.build_revision { return Err("Build changed. Try again with the updated allocation."); }
        if attributes.iter().any(|&v|v>catalog().attributes.cap) ||
            attributes.iter().map(|&v|u16::from(v)).sum::<u16>()>self.points() {
            return Err("Not enough attribute points or attribute cap exceeded.");
        }
        if attributes.iter().zip(self.attributes).any(|(&new,old)|new<old) && !can_refund {
            return Err("Visit a village head or market to refund points.");
        }
        if attributes==self.attributes { return Err("Build is unchanged."); }
        let next=self.build_revision.checked_add(1).ok_or("Build revision limit reached.")?;
        self.attributes=attributes; self.build_revision=next;
        Ok(())
    }
    pub fn strength_pulls(&self, quality:u16)->u32 {
        let a=&catalog().attributes;
        if quality>=a.strength_quality && quality>0 { u32::from(self.attributes[0]/a.strength_step) } else { 0 }
    }
    pub fn control_pct(&self)->u32 { u32::from(self.attributes[1])*catalog().attributes.control_pct }
    pub fn line_limit(&self,line:u8)->u8 { 3+line+self.attributes[2]/catalog().attributes.endurance_step+self.stance_damage() }
    pub fn starting_focus(&self)->u8 { crate::skills::START_FOCUS.saturating_add(self.attributes[3].saturating_mul(catalog().attributes.focus_start)).saturating_add(self.stance_focus()).min(crate::skills::MAX_FOCUS) }
    pub fn extra_focus(&self)->u8 { self.attributes[3]/catalog().attributes.focus_regen_step }
    pub fn rare_bonus(&self)->u32 { u32::from(self.attributes[4])*catalog().attributes.luck_pct }
    pub fn credit(&mut self, e: Credit) -> u32 {
        let earned = reward(e);
        if earned == 0 { return 0; }
        let old = self.xp;
        self.xp = self.xp.saturating_add(earned);
        if e.won {
            self.catches = self.catches.saturating_add(1);
            self.best = self.best.max(e.weight);
        } else {
            self.shares = self.shares.saturating_add(1);
            if e.role == 2 && e.owner_won { self.crew_best = self.crew_best.max(e.weight); }
        }
        self.xp - old
    }
    pub fn breakthrough(&mut self, requested: u8) -> Result<(), &'static str> {
        if requested != self.rank.saturating_add(1) { return Err("Choose your next rank only."); }
        let Some(next) = catalog().ranks.get(requested as usize) else { return Err("Highest rank reached."); };
        if self.xp < next.xp { return Err("Earn more fishing experience first."); }
        if self.best.max(self.crew_best) < next.weight { return Err("Land or help land a heavier catch first."); }
        self.rank = requested;
        Ok(())
    }
    #[cfg(feature="devtools")]
    pub fn dev_everything() -> Self {
        let last = catalog().ranks.last().unwrap();
        Self { xp: last.xp, rank: last.id, catches: crate::species::COUNT as u32, shares: 0, best: last.weight, school_xp:[catalog().mastery.school_thresholds[4];4], technique_xp:[catalog().mastery.technique_thresholds[4];crate::skills::COUNT], ..Self::default() }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Credit { Credit { species:1, weight:200, role:1, score:110, total:110, won:true, owner_won:true, discovery:false } }
    #[test]
    fn mastery_credit_is_qualified_bounded_and_per_school(){
        let mut p=Record::default();
        let e=Credit{species:7,weight:1800,..sample()};
        let same_school=(1<<0)|(1<<4);let mixed=same_school|(1<<1);
        assert!(!p.credit_mastery(e,mixed,0));
        assert!(!p.credit_mastery(Credit{role:3,won:false,score:50,total:100,..e},mixed,mixed));
        assert!(!p.credit_mastery(Credit{role:2,won:false,score:4,total:100,..e},mixed,mixed));
        assert!(!p.credit_mastery(Credit{score:10,..e},mixed,mixed));
        assert!(p.credit_mastery(e,mixed,mixed));
        assert_eq!(p.school_xp,[3,3,0,0]);
        assert_eq!(p.technique_xp[0],3);assert_eq!(p.technique_xp[4],3);
        assert!(p.credit_mastery(Credit{role:2,won:false,score:50,total:100,..e},mixed,same_school));
        assert_eq!(p.school_xp,[6,3,0,0]);assert_eq!(p.technique_xp[1],3);
        for _ in 0..100{p.credit_mastery(e,mixed,mixed);}
        assert_eq!(p.school_xp,[150,150,0,0]);assert_eq!(p.technique_xp[0],75);
        assert!(!p.credit_mastery(e,mixed,mixed));
        assert_eq!(p.technique_discount(1),4);assert_eq!(p.technique_discount(3),0);
        assert_eq!(p.technique_discount(0),0);assert_eq!(p.technique_discount(255),0);
        assert!(p.technique_mastered(1));assert!(!p.technique_mastered(3));
        p.technique_xp[31]=74;assert!(!p.technique_mastered(32));
        p.technique_xp[31]=75;assert!(p.technique_mastered(32));assert_eq!(p.mastered_mask(0x8000_0005),0x8000_0001);assert!(!p.technique_mastered(0));assert!(!p.technique_mastered(255));
    }
    #[test]
    fn one_active_school_stance_and_replay_safe_switches(){
        let mut p=Record::default();
        assert!(p.set_stance(0,1).is_err());
        assert!(p.set_stance(0,255).is_err());
        p.school_xp=[10,150,150,150];
        p.set_stance(0,1).unwrap();
        assert_eq!(p.stance_pulls(139),0);assert_eq!(p.stance_pulls(140),1);
        assert_eq!(p.stance_pulls(0),0);assert_eq!(p.line_limit(4),7);
        assert!(p.set_stance(0,2).is_err());
        p.set_stance(1,2).unwrap();
        assert_eq!(p.line_limit(4),9);assert_eq!(p.starting_focus(),68);assert_eq!(p.stance_pulls(150),0);
        p.set_stance(2,3).unwrap();
        assert_eq!(p.stance_score_pct(1,100,true),20);assert_eq!(p.stance_score_pct(2,100,true),20);
        assert_eq!(p.stance_score_pct(3,150,true),0);assert_eq!(p.stance_score_pct(1,100,false),0);
        p.set_stance(3,4).unwrap();
        assert_eq!(p.stance_score_pct(1,120,false),20);assert_eq!(p.stance_score_pct(3,120,true),20);
        assert_eq!(p.stance_score_pct(2,150,true),0);assert_eq!(p.stance_score_pct(1,119,true),0);
        p.set_stance(4,0).unwrap();assert_eq!(p.stance_score_pct(1,150,true),0);
        assert_eq!(p.school_xp,[10,150,150,150]);
    }
    #[test]
    fn allocation_budget_replay_refund_and_effects() {
        let mut p=Record::default();
        assert!(p.set_build(0,[1,0,0,0,0],true).is_err());
        p.rank=8;assert_eq!(p.points(),24);
        assert!(p.set_build(0,[9,0,0,0,0],true).is_err());
        assert!(p.set_build(0,[8,8,8,1,0],true).is_err());
        p.set_build(0,[8,8,8,0,0],false).unwrap();
        assert_eq!(p.strength_pulls(109),0);assert_eq!(p.strength_pulls(110),2);
        assert_eq!(p.control_pct(),24);assert_eq!(p.line_limit(4),9);
        assert!(p.set_build(0,[8,8,8,0,0],true).is_err());
        assert!(p.set_build(1,[0,0,0,8,8],false).is_err());
        p.set_build(1,[0,0,0,8,8],true).unwrap();
        assert_eq!(p.starting_focus(),84);assert_eq!(p.extra_focus(),4);assert_eq!(p.rare_bonus(),8);
        assert_eq!(p.line_limit(4),7);assert_eq!(p.strength_pulls(150),0);
        assert_eq!(p.build_revision,2);
    }
    #[test]
    fn credit_is_bounded_and_requires_real_contribution() {
        let e=sample();
        assert_eq!(reward(e),9);
        assert_eq!(reward(Credit{discovery:true,..e}),13);
        assert_eq!(reward(Credit{score:10,..e}),0);
        assert_eq!(reward(Credit{species:255,..e}),0);
        assert_eq!(reward(Credit{role:2,won:false,score:4,total:100,..e}),0);
        assert_eq!(reward(Credit{role:2,won:false,score:50,total:100,..e}),4);
        assert!(reward(Credit{species:17,weight:1_000_000,..e})>reward(Credit{species:18,weight:10_000,..e}));
        assert_eq!(reward(Credit{weight:u32::MAX,..e}),20);
    }
    #[test]
    fn crown_requires_personal_solo_proof_all_schools_rank_and_ascended_titles(){
        let mut c=Crown::default();let mut p=Record::default();let e=Credit{species:crate::species::LEVIATHAN,weight:1_000_000,role:1,score:150,total:150,won:true,owner_won:true,discovery:false};
        assert_eq!(c.mask(&p,0,false),0);
        for bad in [Credit{role:2,..e},Credit{role:3,..e},Credit{won:false,..e},Credit{owner_won:false,..e},Credit{score:10,..e},Credit{species:18,..e},Credit{weight:999_999,..e}]{assert!(!c.credit_solo(bad,true));}
        assert!(!c.credit_solo(e,false));assert!(c.credit_solo(e,true));assert!(!c.credit_solo(e,true));
        assert_eq!(c.mask(&p,0,true),8);
        p.rank=8;p.school_xp=[150;4];
        let(mut cash,mut mats,mut parts)=(0,0,[0;4]);
        assert_eq!(c.mask(&p,15,true),15);assert_eq!(c.mask(&p,7,true),11);assert_eq!(c.mask(&p,15,false),14);
        p.school_xp[0]=149;assert!(c.claim(&p,15,true,&mut cash,&mut mats,&mut parts).is_err());p.school_xp[0]=150;
        p.rank=7;assert!(c.claim(&p,15,true,&mut cash,&mut mats,&mut parts).is_err());p.rank=8;
        assert!(c.claim(&p,7,true,&mut cash,&mut mats,&mut parts).is_err());
        let mut full=[0,0,0,u32::MAX];assert!(c.claim(&p,15,true,&mut cash,&mut mats,&mut full).is_err());
        assert_eq!((cash,mats,full,c.mask(&p,15,true)),(0,0,[0,0,0,u32::MAX],15));
        c.claim(&p,15,true,&mut cash,&mut mats,&mut parts).unwrap();
        assert_eq!((cash,mats,parts,c.mask(&p,15,true)),(4000,60,[12;4],31));
        assert!(c.claim(&p,15,true,&mut cash,&mut mats,&mut parts).is_err());
        assert_eq!((cash,mats,parts),(4000,60,[12;4]));
    }
    #[test]
    fn every_rank_requires_exact_xp_and_weight_without_spending_xp() {
        for use_crew_record in [false, true] {
            let mut p = Record::default();
            assert_eq!(p.points(), 0);
            for next in &catalog().ranks[1..] {
                let prior = p.rank;
                p.xp = next.xp - 1;
                p.best = if use_crew_record { 0 } else { next.weight };
                p.crew_best = if use_crew_record { next.weight } else { 0 };
                assert!(p.breakthrough(next.id).is_err(), "rank {} XP boundary", next.id);
                assert_eq!(p.rank, prior);
                p.xp = next.xp;
                if use_crew_record { p.crew_best -= 1; } else { p.best -= 1; }
                assert!(p.breakthrough(next.id).is_err(), "rank {} weight boundary", next.id);
                assert_eq!(p.rank, prior);
                if use_crew_record { p.crew_best += 1; } else { p.best += 1; }
                assert!(p.breakthrough(next.id + 1).is_err(), "rank skip");
                p.breakthrough(next.id).unwrap();
                assert_eq!(p.rank, next.id);
                assert_eq!(p.xp, next.xp);
                assert_eq!(p.best.max(p.crew_best), next.weight);
                assert_eq!(p.points(), u16::from(next.id) * u16::from(catalog().attributes.points_per_rank));
                assert!(p.breakthrough(next.id).is_err(), "duplicate rank");
                assert_eq!(p.rank, next.id);
            }
            assert!(p.breakthrough(9).is_err());
            assert!(p.breakthrough(u8::MAX).is_err());
            assert_eq!(p.rank, 8);
            assert_eq!(p.points(), 24);
        }
    }
    #[test]
    fn ranks_require_both_conditions_and_cannot_skip() {
        let mut p=Record::default();
        assert!(p.breakthrough(1).is_err());
        p.xp=250;p.best=99;
        assert!(p.breakthrough(1).is_err());
        p.credit(Credit{role:3,won:false,score:50,total:100,weight:1000,..sample()});
        assert_eq!(p.crew_best,0);assert!(p.breakthrough(1).is_err());
        p.credit(Credit{role:2,won:false,score:50,total:100,weight:350,..sample()});
        assert_eq!(p.crew_best,350);
        assert!(p.breakthrough(2).is_err());
        assert!(p.breakthrough(1).is_ok());
        assert!(p.breakthrough(1).is_err());
        assert!(p.breakthrough(2).is_ok());
        assert_eq!(p.rank,2);
        assert_eq!(p.catches,0);assert_eq!(p.shares,2);
    }
}
