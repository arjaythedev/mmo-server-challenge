//! Cooperative technique recipes; selected once per resolved round.
use crate::{combat::Tactic,skills};
use serde::Deserialize;
use std::sync::OnceLock;
#[derive(Clone,Copy,Debug,PartialEq,Eq,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Effect{Tension,Endurance,Pull,Score}
#[derive(Clone,Copy,Debug,PartialEq,Eq,Deserialize)]
#[serde(rename_all="snake_case")]
enum Mode{Offensive,Defensive}
#[derive(Debug,Deserialize)]
pub struct Recipe{
    pub id:u8,owner:Vec<u8>,helper:Vec<u8>,owner_quality:u16,helper_quality:u16,
    advanced_only:bool,tactic:Mode,pub effect:Effect,pub amount:u8,
}
fn catalog()->&'static [Recipe;4]{
    static DATA:OnceLock<[Recipe;4]>=OnceLock::new();
    DATA.get_or_init(||{
        let defs:[Recipe;4]=serde_json::from_str(include_str!("../../../web/crew-combos.json")).expect("crew recipe catalog");
        for(i,r)in defs.iter().enumerate(){
            assert_eq!(r.id as usize,i+1);
            assert!(!r.owner.is_empty()&&!r.helper.is_empty());
            assert!((100..=150).contains(&r.owner_quality)&&(100..=150).contains(&r.helper_quality));
            for &a in &r.owner{let s=skills::definition(a).unwrap();assert!(s.roles&2!=0);for &b in &r.helper{
                let h=skills::definition(b).unwrap();assert!(h.roles&4!=0&&s.school!=h.school);
            }}
            assert!(match r.effect{Effect::Tension=>r.advanced_only&&r.tactic==Mode::Defensive&&r.amount==15,Effect::Endurance=>r.advanced_only&&r.tactic==Mode::Defensive&&r.amount==12,Effect::Pull=>r.tactic==Mode::Offensive&&r.amount==1,Effect::Score=>r.tactic==Mode::Offensive&&r.amount==15});
        }
        defs
    })
}
#[derive(Clone,Copy,Debug)]
pub struct Participant{pub id:u32,pub role:u8,pub skill:u8,pub quality:u16,pub tactic:Tactic,pub tension:u8,pub endurance:u8,pub endurance_max:u8}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub struct Combo{pub id:u8,pub owner:u32,pub helper:u32,pub effect:Effect,pub amount:u8}
impl Combo{
    pub fn includes(self,id:u32)->bool{id==self.owner||id==self.helper}
    pub fn pulls(self,id:u32)->u32{if self.effect==Effect::Pull&&id==self.owner{u32::from(self.amount)}else{0}}
    pub fn score(self,id:u32)->u32{if self.effect==Effect::Score&&self.includes(id){u32::from(self.amount)}else{0}}
    // Apply only to existing pressure/resources, never line damage or focus.
    pub fn recover(self,id:u32,line:&mut crate::combat::Line){
        if !self.includes(id){return;}
        match self.effect{Effect::Tension=>line.tension=line.tension.saturating_sub(self.amount),
            Effect::Endurance=>line.endurance=line.endurance.saturating_add(self.amount).min(line.endurance_max),_=>{}}
    }
}
fn qualifies(p:Participant,ids:&[u8],quality:u16,advanced:bool,mode:Mode)->bool{
    ids.contains(&p.skill)&&p.quality>=quality&&skills::combo_quality(p.skill,p.quality)&&
        (!advanced||match mode{Mode::Offensive=>p.tactic==Tactic::Reel,Mode::Defensive=>p.tactic!=Tactic::Reel})
}
pub fn choose(advanced:bool,participants:&[Participant])->Option<Combo>{
    if participants.len()<2||participants.len()>5{return None;}
    let owner=*participants.iter().find(|p|p.role==1)?;
    // Catalog order is priority; earliest admitted eligible helper wins ties.
    // No stacking, no intruder participation, no additional minigame checks.
    for r in catalog(){
        if r.advanced_only&&!advanced||!qualifies(owner,&r.owner,r.owner_quality,advanced,r.tactic){continue;}
        if let Some(h)=participants.iter().copied().find(|p|p.id!=owner.id&&p.role==2&&qualifies(*p,&r.helper,r.helper_quality,advanced,r.tactic)&&match r.effect{
            Effect::Tension=>owner.tension>0||p.tension>0,
            Effect::Endurance=>owner.endurance<owner.endurance_max||p.endurance<p.endurance_max,
            _=>true,
        }){
            return Some(Combo{id:r.id,owner:owner.id,helper:h.id,effect:r.effect,amount:r.amount});
        }
    }
    None
}
#[cfg(test)]
mod tests{
    use super::*;
    fn p(id:u32,role:u8,skill:u8,quality:u16,tactic:Tactic)->Participant{Participant{id,role,skill,quality,tactic,tension:40,endurance:50,endurance_max:100}}
    #[test]
    fn all_four_recipes_require_compatible_roles_quality_and_tactics(){
        use Tactic::*;
        for (id,advanced,a,b,q,r,tactic) in [(1,true,2,7,100,100,Brace),(2,true,6,19,110,110,Release),(3,false,1,3,110,100,Reel),(4,true,12,5,120,110,Reel)]{
            let a=p(1,1,a,q,tactic);let b=p(2,2,b,r,tactic);
            let c=choose(advanced,&[a,b]).unwrap();assert_eq!(c.id,id);
            assert!(choose(advanced,&[a]).is_none());
            assert!(choose(advanced,&[a,Participant{role:3,..b}]).is_none());
            assert!(choose(advanced,&[a,Participant{skill:0,..b}]).is_none());
            assert!(choose(advanced,&[Participant{quality:0,..a},b]).is_none());
            assert!(choose(advanced,&[a,Participant{quality:r-1,..b}]).is_none());
            if advanced{let wrong=if tactic==Reel{Release}else{Reel};assert!(choose(advanced,&[a,Participant{tactic:wrong,..b}]).is_none());}
        }
        assert!(choose(false,&[p(1,1,2,150,Brace),p(2,2,7,150,Brace)]).is_none());
        // The native 140-quality Thunder Verdict gate cannot be bypassed.
        assert!(choose(true,&[p(1,1,24,139,Reel),p(2,2,5,150,Reel)]).is_none());
    }
    #[test]
    fn deterministic_pair_only_and_bounded_recovery(){
        use Tactic::*;
        let a=p(1,1,1,150,Reel);let b=p(2,2,3,150,Reel);
        let c=choose(false,&[a,b,p(3,2,11,150,Reel)]).unwrap();
        assert_eq!(c.helper,2);assert_eq!((c.pulls(1),c.pulls(2),c.score(1)),(1,0,0));
        let c=choose(false,&[p(1,1,4,150,Reel),p(2,2,1,150,Reel),p(3,2,1,150,Reel)]).unwrap();
        assert_eq!((c.score(1),c.score(2),c.score(3)),(15,15,0));
        let a=p(1,1,2,150,Brace);let b=p(2,2,7,150,Release);
        let c=choose(true,&[a,b]).unwrap();let mut line=crate::combat::Line::new(0);line.tension=8;c.recover(1,&mut line);assert_eq!(line.tension,0);
        assert!(choose(true,&[Participant{tension:0,..a},Participant{tension:0,..b}]).is_none());
        let c=choose(true,&[p(1,1,6,150,Brace),p(2,2,19,150,Release)]).unwrap();
        line.endurance=95;c.recover(2,&mut line);assert_eq!(line.endurance,100);
        line.endurance=80;c.recover(3,&mut line);assert_eq!(line.endurance,80);
    }
}
