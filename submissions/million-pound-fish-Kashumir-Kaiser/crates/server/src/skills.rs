//! School techniques: unlocked by quests, fixed four-slot loadout, and
//! per-member encounter resources. Nothing runs in the core simulation tick.
use serde::Deserialize;
use std::sync::OnceLock;

pub const BASE_COUNT:usize=12;
pub const COUNT:usize=32;
pub const ALL_MASK:u32=u32::MAX >> (32-COUNT);
pub const START_FOCUS:u8=60;
pub const MAX_FOCUS:u8=100;
pub const HIT_FOCUS:u8=15;
#[derive(Clone,Copy,Debug,PartialEq,Eq,Deserialize)]
#[serde(rename_all="snake_case")]
enum Effect{Score,Guard,Pulls,Repair,OwnerGuard,StreakScore,Heaven,Ward,CrewScore,Risk,Relief,Renew,Ascension,Stillwater,RiskHeaven,Mountain,BloodPull,Breath,Gambit,PerfectCalm,Severing}
#[derive(Debug,Deserialize)]
struct Evolution{
    #[serde(default)] bonus:Option<u32>,
    #[serde(default)] extra_pulls:u32,
    #[serde(default)] guard_refund:u8,
    #[serde(default)] crew_score:u32,
}
#[derive(Debug,Deserialize)]
pub struct Skill{
    pub id:u8,
    pub school:u8,
    quest:u8,
    effect:Effect,
    bonus:u32,
    quality:u16,
    pub cost:u8,
    pub cooldown:u32,
    pub roles:u8,
    pub streak:u8,
    #[serde(default)] rank:u8,
    #[serde(default)] mastery:u16,
    #[serde(default)] prerequisite:u8,
    #[serde(default)] proficiency:u16,
    #[serde(default)] pub chain:u8,
    #[serde(default)] pub advanced:bool,
    #[serde(default)] pub opening:bool,
    #[serde(default)] lineage:u8,
    #[serde(default)] secondary_school:u8,
    #[serde(default)] secondary_mastery:u16,
    evolution:Evolution,
}
impl Skill{
    fn bonus_at(&self,evolved:bool)->u32{if evolved{self.evolution.bonus.unwrap_or(self.bonus)}else{self.bonus}}
}
fn catalog()->&'static [Skill;COUNT]{
    static DATA:OnceLock<[Skill;COUNT]>=OnceLock::new();
    DATA.get_or_init(||{
        let defs:[Skill;COUNT]=serde_json::from_str(include_str!("../../../web/skills.json")).expect("skill definitions");
        for (i,s) in defs.iter().enumerate(){
            assert_eq!(s.id as usize,i+1);assert!((1..=4).contains(&s.school));
            if i<BASE_COUNT{assert_eq!(s.quest,s.id);assert_eq!(s.rank,0);}
            else{
                assert!(s.rank>0&&s.rank<=8&&s.mastery>0&&s.mastery<=150);
                if s.lineage==0 {
                    assert!((17..=24).contains(&s.quest));
                    assert!((1..=BASE_COUNT as u8).contains(&s.prerequisite));
                    assert_eq!(s.secondary_school,0);assert_eq!(s.secondary_mastery,0);
                }else{
                    assert!((5..=6).contains(&s.lineage)&&matches!(s.quest,37|38|41|42|43|44)&&s.advanced);
                    assert!(s.prerequisite>0&&s.prerequisite<s.id);
                    assert!(s.secondary_school<=4&&s.secondary_school!=s.school&&s.secondary_mastery<=150);
                    assert_eq!(s.secondary_school==0,s.secondary_mastery==0);
                }
                assert!(s.proficiency<=75);
                assert_eq!(defs[s.prerequisite as usize-1].school,s.school);
                assert!(s.chain==0||((1..=BASE_COUNT as u8).contains(&s.chain)&&defs[s.chain as usize-1].school==s.school));
                assert!(!s.opening||s.advanced);
            }
            assert!(s.cost>0&&s.cost<=MAX_FOCUS&&s.cooldown>0&&s.roles&!14==0&&s.roles!=0);
            assert!(s.bonus<=100&&s.quality<=150&&s.streak<=3);
            let e=&s.evolution;
            assert!(e.bonus.is_some()||e.extra_pulls>0||e.guard_refund>0||e.crew_score>0);
            if let Some(b)=e.bonus{
                assert!(b>s.bonus&&b<=100);
                assert!(match s.effect{
                    Effect::Pulls|Effect::Mountain|Effect::BloodPull=>b<=5,
                    Effect::Repair|Effect::Ward=>b<=3,
                    Effect::Relief|Effect::Renew|Effect::Breath|Effect::Stillwater|Effect::PerfectCalm=>b<=50,
                    Effect::StreakScore=>b<=25,Effect::CrewScore=>b<=60,
                    Effect::Score|Effect::Risk|Effect::Ascension=>true,
                    _=>false,
                });
            }
            assert!(e.extra_pulls<=1&&(e.extra_pulls==0||matches!(s.effect,Effect::Heaven|Effect::Ascension|Effect::RiskHeaven|Effect::Gambit|Effect::Severing)));
            assert!(e.guard_refund<=8&&(e.guard_refund==0||s.effect==Effect::Guard));
            assert!(e.crew_score<=10&&(e.crew_score==0||s.effect==Effect::OwnerGuard));
        }
        defs
    })
}
// Collection membership follows the visible lineage grouping, not stance affinity.
pub fn collection_group(s:&Skill)->u8{if s.lineage==0{s.school}else{s.lineage}}
pub fn definition(id:u8)->Option<&'static Skill>{
    id.checked_sub(1).and_then(|i|catalog().get(i as usize))
}
pub fn unlocked(completed:u16)->u32{u32::from(completed)&((1u32<<BASE_COUNT)-1)}
fn owned(mask:u32,id:u8)->bool{(1..=COUNT as u8).contains(&id)&&mask&(1u32<<(id-1))!=0}
pub fn learned(book:&crate::quest::Book,p:&crate::progression::Record)->u32{
    let mut mask=unlocked(book.completed_mask());
    // Every advanced technique needs a positive rank and an earlier
    // technique, so an empty base mask cannot start an unlock chain.
    if mask==0 || p.rank==0 {return mask;}
    for s in &catalog()[BASE_COUNT..]{
        if p.rank>=s.rank&&p.school_xp[(s.school-1) as usize]>=s.mastery&&book.completed(s.quest)
            &&owned(mask,s.prerequisite)&&p.technique_xp[(s.prerequisite-1) as usize]>=s.proficiency
            &&(s.secondary_school==0||p.school_xp[(s.secondary_school-1) as usize]>=s.secondary_mastery){
            mask|=1u32<<(s.id-1);
        }
    }
    mask
}
// A combo requires the original technique's native quality gate too.
pub fn combo_quality(id:u8,quality:u16)->bool{quality>0&&definition(id).is_some_and(|s|quality>=s.quality)}
pub fn is_crew_score(id:u8)->bool{definition(id).is_some_and(|s|s.effect==Effect::CrewScore)}
pub fn check_context(id:u8,advanced:bool,opening:bool)->Result<(),&'static str>{
    let s=definition(id).ok_or("Unknown technique.")?;
    if s.advanced&&!advanced{return Err("This technique requires an advanced fish encounter.");}
    if s.opening&&!opening{return Err("Counter an attack to expose a personal opening first.");}
    Ok(())
}

#[derive(Default,Debug)]
pub struct Loadout([u8;4]);
impl Loadout{
    pub fn slots(&self)->[u8;4]{self.0}
    pub fn any(&self)->bool{self.0!=[0;4]}
    pub fn equip(&mut self,slot:u8,id:u8,mask:u32)->Result<(),&'static str>{
        if slot>=4{return Err("Unknown skill slot.");}
        if id!=0&&!owned(mask,id){return Err("Technique not learned. Check its quest, rank and mastery requirements in K.");}
        if id!=0{for s in &mut self.0{if *s==id{*s=0;}}}
        self.0[slot as usize]=id;Ok(())
    }
    pub fn auto_equip(&mut self,id:u8,mask:u32){
        if owned(mask,id)&&!self.0.contains(&id){
            if let Some(slot)=self.0.iter().position(|&s|s==0){let _=self.equip(slot as u8,id,mask);}
        }
    }
}
#[derive(Debug)]
pub struct Encounter{
    pub focus:u8,
    pub ready:[u32;4],
    pub armed:u8,
    pub streak:u8,
    pub ward:u8,
    // Only the immediately preceding verified, applied technique can chain.
    pub last_applied:u8,
    pub armed_evolved:bool,
}
impl Default for Encounter{
    fn default()->Self{Self{focus:START_FOCUS,ready:[0;4],armed:0,streak:0,ward:0,last_applied:0,armed_evolved:false}}
}
#[derive(Default,Clone,Copy,Debug)]
pub struct Outcome{
    pub score_pct:u32,
    pub pulls:u32,
    pub guard:bool,
    pub repair:u8,
    pub relief:u8,
    pub renew:u8,
    pub extra_damage:u8,
    pub strain:u8,
    pub fatigue:u8,
    pub applied:bool,
}
impl Encounter{
    #[cfg(test)]
    pub fn activate(&mut self,loadout:&Loadout,unlocked:u32,id:u8,role:u8,tick:u32)->Result<(),&'static str>{
        self.activate_with_discount(loadout,unlocked,id,role,tick,0)
    }
    #[cfg(test)]
    pub fn activate_with_discount(&mut self,loadout:&Loadout,unlocked:u32,id:u8,role:u8,tick:u32,discount:u8)->Result<(),&'static str>{
        self.activate_with_mastery(loadout,unlocked,id,role,tick,discount,false)
    }
    // Mastery comes from the authoritative account record, never a client flag.
    pub fn activate_with_mastery(&mut self,loadout:&Loadout,unlocked:u32,id:u8,role:u8,tick:u32,discount:u8,evolved:bool)->Result<(),&'static str>{
        let s=definition(id).ok_or("Unknown technique.")?;
        if !owned(unlocked,id){return Err("Technique not learned.");}
        let slot=loadout.0.iter().position(|&v|v==id).ok_or("Technique not equipped.")?;
        if self.armed!=0{return Err("Only one technique may be prepared per check.");}
        if role>3||s.roles&(1u8<<role)==0{return Err("Technique unavailable for your current fishing role.");}
        if self.streak<s.streak{return Err("Build a longer streak of successful checks first.");}
        if s.chain!=0&&self.last_applied!=s.chain{return Err("Apply the prerequisite technique in the immediately preceding successful check.");}
        if s.effect==Effect::Ward&&self.ward>0{return Err("A Taiji ward is already active.");}
        if tick<self.ready[slot]{return Err("Technique is on cooldown.");}
        let cost=s.cost.saturating_sub(discount).max(1);
        if self.focus<cost{return Err("Not enough focus.");}
        self.focus-=cost;self.ready[slot]=tick.saturating_add(s.cooldown);self.armed=id;self.armed_evolved=evolved;
        Ok(())
    }
    // Compute cooperative effects from verified answers before resolving any
    // member. No role may buff an intruder; multiple bonuses never stack.
    pub fn team(&self,quality:u16)->(u32,bool){
        let Some(s)=definition(self.armed)else{return (0,false);};
        if quality==0||quality<s.quality{return (0,false);}
        match s.effect{
            Effect::CrewScore=>(s.bonus_at(self.armed_evolved),false),
            Effect::OwnerGuard=>(if self.armed_evolved{s.evolution.crew_score}else{0},true),
            _=>(0,false),
        }
    }
    pub fn resolve(&mut self,quality:u16)->Outcome{
        let id=std::mem::take(&mut self.armed);
        let evolved=std::mem::take(&mut self.armed_evolved);
        self.last_applied=0;
        let mut o=Outcome::default();
        let hit=quality>0;
        if let Some(s)=definition(id){
            let qualified=hit&&quality>=s.quality;
            let bonus=s.bonus_at(evolved);
            match s.effect{
                Effect::Score if qualified=>{o.score_pct=bonus;o.applied=true;}
                Effect::Guard if !hit=>{o.guard=true;o.applied=true;if evolved{self.focus=self.focus.saturating_add(s.evolution.guard_refund).min(MAX_FOCUS);}}
                Effect::Pulls if qualified=>{o.pulls=bonus;o.applied=true;}
                Effect::Repair if qualified=>{o.repair=bonus as u8;o.applied=true;}
                Effect::OwnerGuard|Effect::CrewScore if qualified=>{o.applied=true;}
                Effect::StreakScore if qualified=>{o.score_pct=bonus*self.streak.min(3) as u32;o.applied=true;}
                Effect::Heaven if qualified=>{o.score_pct=bonus;o.pulls=2;o.applied=true;}
                Effect::Ward=>{self.ward=bonus as u8;o.applied=true;}
                Effect::Risk if qualified=>{o.score_pct=bonus;o.applied=true;}
                Effect::Risk if !hit=>{o.extra_damage=1;}
                Effect::Relief if qualified=>{o.relief=bonus as u8;o.applied=true;}
                Effect::Renew if qualified=>{o.renew=bonus as u8;o.applied=true;}
                Effect::Ascension if qualified=>{o.score_pct=bonus;o.pulls=3;o.applied=true;}
                Effect::Stillwater if qualified=>{o.relief=bonus as u8;o.repair=1;o.applied=true;}
                Effect::RiskHeaven if qualified=>{o.score_pct=bonus;o.pulls=2;o.applied=true;}
                Effect::RiskHeaven if !hit=>{o.extra_damage=2;}
                Effect::Mountain if qualified=>{o.pulls=bonus;o.strain=10;o.applied=true;}
                Effect::Breath if qualified=>{o.renew=bonus as u8;o.relief=15;o.applied=true;}
                Effect::PerfectCalm if qualified=>{o.relief=bonus as u8;o.renew=25;o.repair=1;o.applied=true;}
                Effect::BloodPull=>{
                    o.strain=25;o.fatigue=18;
                    if qualified{o.pulls=bonus;o.applied=true;}else{o.extra_damage=1;}
                }
                Effect::Gambit=>{
                    o.strain=20;o.fatigue=15;
                    if qualified{o.score_pct=bonus;o.pulls=2;o.applied=true;}else{o.extra_damage=1;}
                }
                Effect::Severing=>{
                    o.strain=35;o.fatigue=30;
                    if qualified{o.score_pct=bonus;o.pulls=4;o.applied=true;}else{o.extra_damage=2;}
                }
                _=>{}
            }
            if evolved&&qualified&&o.pulls>0{o.pulls=o.pulls.saturating_add(s.evolution.extra_pulls);}
        }
        if self.ward>0{
            if !hit{o.guard=true;}
            self.ward-=1;
        }
        // Weak hits still build a streak, but clean inputs refill focus faster.
        let restored=if quality>=120{HIT_FOCUS}else if quality>=100{10}else{6};
        if hit{self.focus=self.focus.saturating_add(restored).min(MAX_FOCUS);self.streak=self.streak.saturating_add(1).min(3);}
        else{self.streak=0;}
        o
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    fn outcome_for(id:u8,quality:u16,evolved:bool)->(Outcome,(u32,bool),u8,u8){
        let s=definition(id).unwrap();let mut e=Encounter::default();
        e.focus=100;e.streak=3;e.last_applied=s.chain;
        let mut l=Loadout::default();l.equip(0,id,ALL_MASK).unwrap();
        let role=(1u8..=3).find(|&r|s.roles&(1u8<<r)!=0).unwrap();
        e.activate_with_mastery(&l,ALL_MASK,id,role,0,0,evolved).unwrap();
        assert_eq!(e.armed_evolved,evolved);
        let team=e.team(quality);let out=e.resolve(quality);
        assert!(!e.armed_evolved);assert_eq!(e.armed,0);
        (out,team,e.focus,e.ward)
    }
    #[test]
    fn every_mastered_technique_improves_without_removing_gates_or_backlash(){
        for id in 1..=COUNT as u8{
            let s=definition(id).unwrap();
            let q=if s.effect==Effect::Guard||s.effect==Effect::Ward{0}else{150};
            let (base,base_team,base_focus,base_ward)=outcome_for(id,q,false);
            let (master,master_team,master_focus,master_ward)=outcome_for(id,q,true);
            assert_eq!((master.strain,master.fatigue,master.extra_damage),(base.strain,base.fatigue,base.extra_damage),"id {id}");
            assert!(master.applied);
            assert!(master.pulls>base.pulls||master.score_pct>base.score_pct||master.repair>base.repair||
                master.relief>base.relief||master.renew>base.renew||master_team.0>base_team.0||
                master_focus>base_focus||master_ward>base_ward,"no evolution on {id}");
            if s.quality>1{
                let (low,team,_,_)=outcome_for(id,s.quality-1,true);
                assert_eq!((low.pulls,low.score_pct,team.0),(0,0,0),"id {id} bypassed quality");
            }
        }
        for id in [26,28,32]{
            for q in [0,definition(id).unwrap().quality-1]{
                let (a,_,_,_)=outcome_for(id,q,false);let (b,_,_,_)=outcome_for(id,q,true);
                assert_eq!((a.strain,a.fatigue,a.extra_damage),(b.strain,b.fatigue,b.extra_damage));
                assert!(!b.applied);
            }
        }
    }
    #[test]
    fn perfected_ward_has_exactly_three_rounds_and_cannot_stack(){
        let mut l=Loadout::default();l.equip(0,10,ALL_MASK).unwrap();let mut e=Encounter::default();
        e.focus=100;e.activate_with_mastery(&l,ALL_MASK,10,1,0,4,true).unwrap();
        assert!(e.resolve(0).guard);assert_eq!(e.ward,2);
        e.focus=100;assert!(e.activate_with_mastery(&l,ALL_MASK,10,1,1000,4,true).is_err());
        assert!(e.resolve(0).guard);assert_eq!(e.ward,1);
        assert!(e.resolve(0).guard);assert_eq!(e.ward,0);
        assert!(!e.resolve(0).guard);
    }
    #[test]
    fn manuals_cross_school_requirements_and_unsigned_high_bit(){
        let mut b=crate::quest::Book::default();let mut p=crate::progression::Record::default();
        p.rank=8;p.school_xp=[150;4];p.technique_xp=[75;COUNT];
        for id in 1..=24{b.test_complete(id);}
        assert_eq!(learned(&b,&p),0x00ff_ffff);
        b.test_complete(37);assert!(owned(learned(&b,&p),25));assert!(!owned(learned(&b,&p),26));
        b.test_complete(41);p.school_xp[3]=29;assert!(!owned(learned(&b,&p),26));
        p.school_xp[3]=150;p.technique_xp[24]=14;assert!(!owned(learned(&b,&p),26));
        p.technique_xp[24]=15;assert!(owned(learned(&b,&p),26));
        b.test_complete(42);p.technique_xp[23]=34;assert!(!owned(learned(&b,&p),32));
        p.technique_xp[23]=35;assert!(owned(learned(&b,&p),32));
        for id in [38,43,44]{b.test_complete(id);}
        assert_eq!(learned(&b,&p),ALL_MASK);assert_eq!(ALL_MASK,u32::MAX);
        let mut l=Loadout::default();l.equip(0,32,ALL_MASK).unwrap();
        assert!(l.equip(1,32,0x7fff_ffff).is_err());
    }
    #[test]
    fn forbidden_cost_is_paid_on_hit_low_quality_and_miss(){
        let mut l=Loadout::default();l.equip(0,32,ALL_MASK).unwrap();
        for (quality,pulls,score,damage) in [(150,4,100,0),(144,0,0,2),(0,0,0,2)]{
            let mut e=Encounter::default();e.focus=100;e.streak=3;
            e.activate(&l,ALL_MASK,32,1,0).unwrap();
            let o=e.resolve(quality);
            assert_eq!((o.pulls,o.score_pct,o.extra_damage),(pulls,score,damage));
            assert_eq!((o.strain,o.fatigue),(35,30));assert_eq!(o.applied,quality>=145);
        }
    }
    #[test]
    fn advanced_unlocks_require_trial_rank_mastery_and_prerequisite_proficiency(){
        let mut book=crate::quest::Book::default();let mut p=crate::progression::Record::default();
        for id in [1,5,9,17,21]{book.test_complete(id);}
        assert_eq!(learned(&book,&p),0x111);
        p.rank=2;p.school_xp[0]=10;p.technique_xp[4]=4;
        assert!(!owned(learned(&book,&p),13));
        p.technique_xp[4]=5;assert!(owned(learned(&book,&p),13));
        assert!(!owned(learned(&book,&p),17));
        p.rank=3;p.school_xp[0]=30;p.technique_xp[4]=15;
        assert!(owned(learned(&book,&p),17));assert!(!owned(learned(&book,&p),21));
        p.rank=4;p.school_xp[0]=75;p.technique_xp[8]=15;
        assert!(owned(learned(&book,&p),21));assert!(!owned(learned(&book,&p),24));
        assert!(check_context(17,false,true).is_err());assert!(check_context(17,true,false).is_err());
        assert!(check_context(17,true,true).is_ok());assert!(check_context(13,false,false).is_ok());
    }
    #[test]
    fn advanced_chain_and_risk_effects_do_not_bypass_existing_gates(){
        let mut l=Loadout::default();let all=ALL_MASK;
        l.equip(0,13,all).unwrap();l.equip(1,24,all).unwrap();l.equip(2,18,all).unwrap();
        let mut e=Encounter::default();
        assert!(e.activate(&l,all,13,1,0).is_err());
        e.last_applied=5;e.activate(&l,all,13,1,0).unwrap();
        assert_eq!(e.resolve(110).pulls,2);assert_eq!(e.last_applied,0);
        e.focus=100;e.streak=1;e.activate(&l,all,24,1,1).unwrap();
        let o=e.resolve(0);assert_eq!(o.extra_damage,2);assert!(!o.applied);
        e.focus=100;e.streak=1;e.activate(&l,all,24,1,401).unwrap();
        let o=e.resolve(140);assert_eq!((o.pulls,o.score_pct),(2,100));
        e.focus=100;e.activate(&l,all,18,1,402).unwrap();assert_eq!(e.resolve(99).relief,0);
        e.focus=100;e.activate(&l,all,18,1,582).unwrap();assert_eq!(e.resolve(100).relief,25);
    }
    #[test]
    fn slots_unlocks_and_duplicate_move(){
        let mut l=Loadout::default();
        assert!(l.equip(0,9,0).is_err());assert!(l.equip(4,1,1).is_err());
        l.auto_equip(1,1);l.auto_equip(2,3);assert_eq!(l.slots(),[1,2,0,0]);
        l.equip(3,1,3).unwrap();assert_eq!(l.slots(),[0,2,0,1]);
        l.equip(3,0,3).unwrap();assert_eq!(l.slots(),[0,2,0,0]);
        assert_eq!(unlocked(u16::MAX),4095);
    }
    #[test]
    fn proficiency_reduces_cost_not_other_requirements(){
        let mut l=Loadout::default();l.equip(0,1,1).unwrap();
        let mut e=Encounter::default();e.focus=16;
        assert!(e.activate(&l,1,1,1,0).is_err());
        assert!(e.activate_with_discount(&l,0,1,1,0,4).is_err());
        e.activate_with_discount(&l,1,1,1,0,4).unwrap();
        assert_eq!(e.focus,0);assert_eq!(e.ready[0],100);
        assert!(!e.resolve(0).applied);
        e.focus=100;assert!(e.activate_with_discount(&l,1,1,1,99,4).is_err());
        assert!(e.activate_with_discount(&l,1,1,1,100,4).is_ok());
        assert_eq!(e.focus,84);
    }
    #[test]
    fn activation_focus_round_and_cooldown(){
        let mut l=Loadout::default();l.equip(0,1,1).unwrap();let mut e=Encounter::default();
        assert!(e.activate(&l,0,1,1,0).is_err());
        assert!(e.activate(&l,1,2,1,0).is_err());
        e.activate(&l,1,1,1,100).unwrap();assert_eq!(e.focus,40);
        assert!(e.activate(&l,1,1,1,101).is_err());
        let o=e.resolve(110);assert_eq!(o.score_pct,25);assert!(o.applied);assert_eq!(e.focus,50);
        assert!(e.activate(&l,1,1,1,199).is_err());
        e.activate(&l,1,1,1,200).unwrap();assert!(!e.resolve(0).applied);assert_eq!(e.focus,30);assert_eq!(e.streak,0);
        for _ in 0..10{e.resolve(100);}assert_eq!(e.focus,100);assert_eq!(e.streak,3);
        for (quality,gain) in [(0,0),(1,6),(99,6),(100,10),(119,10),(120,15),(150,15)]{
            let mut round=Encounter::default();
            round.resolve(quality);
            assert_eq!(round.focus,60+gain);
            assert_eq!(round.streak,u8::from(quality>0));
        }
    }
    #[test]
    fn guards_wards_role_limits_and_risky_check(){
        let mut l=Loadout::default();let all=4095;
        for (i,id) in [2,7,10,12].into_iter().enumerate(){l.equip(i as u8,id,all).unwrap();}
        let mut e=Encounter::default();
        assert!(e.activate(&l,all,7,1,0).is_err());
        e.activate(&l,all,7,2,0).unwrap();assert_eq!(e.team(0),(0,false));assert_eq!(e.team(100),(0,true));
        e.resolve(100);e.focus=100;
        e.activate(&l,all,10,1,1).unwrap();assert!(e.resolve(0).guard);assert_eq!(e.ward,1);
        assert!(e.activate(&l,all,10,1,500).is_err());assert!(e.resolve(0).guard);assert_eq!(e.ward,0);assert!(!e.resolve(0).guard);
        e.focus=100;e.activate(&l,all,12,3,1000).unwrap();let o=e.resolve(0);assert_eq!(o.extra_damage,1);assert_eq!(o.score_pct,0);
        e.focus=100;e.activate(&l,all,12,3,1260).unwrap();assert_eq!(e.resolve(119).score_pct,0);
        e.focus=100;e.activate(&l,all,12,3,1520).unwrap();assert_eq!(e.resolve(120).score_pct,80);
    }
    #[test]
    fn power_streak_and_team_bonuses(){
        let mut l=Loadout::default();let all=4095;
        for (i,id) in [5,8,9,11].into_iter().enumerate(){l.equip(i as u8,id,all).unwrap();}
        let mut e=Encounter::default();
        assert!(e.activate(&l,all,5,1,0).is_err());e.resolve(100);e.resolve(100);
        e.activate(&l,all,5,1,1).unwrap();assert_eq!(e.resolve(100).pulls,1);
        e.activate(&l,all,8,3,2).unwrap();assert_eq!(e.resolve(100).score_pct,60);
        e.focus=100;e.activate(&l,all,9,1,3).unwrap();let o=e.resolve(100);assert_eq!((o.score_pct,o.pulls),(100,2));
        e.focus=100;e.activate(&l,all,11,2,4).unwrap();assert_eq!(e.team(100),(25,false));assert!(e.resolve(100).applied);
    }
}
