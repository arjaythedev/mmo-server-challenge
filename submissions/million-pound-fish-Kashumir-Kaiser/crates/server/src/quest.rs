//! Event-driven, data-defined school quests. No work in the simulation tick.
//! Stable IDs index compact, fixed-size account state. Reward cycles make
//! replayed accept/claim messages harmless, including repeatable commissions.
use serde::Deserialize;
use std::sync::OnceLock;
use crate::progress_store::ProgressRows;

// Preserve the established inventory frame; the four tide contracts use a separate frame.
pub const BASE_COUNT:usize=44;
pub const COUNT:usize=48;
pub const SUPPLY_QUEST:u8=37;
pub const SUPPLY_MERCHANT:u8=5;
pub const SUPPLY_COST:u64=85;
pub const SUPPLY_MATERIALS:u32=2;
pub const SUPPLY_PARTS:u32=2;
#[derive(Clone,Copy,Debug,Deserialize)]
#[serde(rename_all="snake_case")]
enum Kind { Catch, CrewOrSolo, Equipment, Harvest, Technique, Discovery, Fitting, BossClear }

#[derive(Debug,Deserialize)]
struct Objective{
    kind:Kind,
    goal:u8,
    #[serde(default)] min_weight:u32,
    #[serde(default)] species:Option<u8>,
    #[serde(default)] skill:Option<u8>,
    #[serde(default)] fitting:Option<u8>,
    #[serde(default)] max_misses:Option<u8>,
    #[serde(default)] min_score:u32,
    #[serde(default)] clean_alternative:Option<u32>,
    #[serde(default)] min_blank:u8,
    #[serde(default)] min_line:u8,
}

#[derive(Debug,Deserialize)]
pub struct Quest{
    pub id:u8,
    pub master:u8,
    #[serde(default)] giver:Option<u8>,
    prerequisites:Vec<u8>,
    objectives:Vec<Objective>,
    #[serde(default)] min_blank:u8,
    #[serde(default)] min_line:u8,
    pub coins:u64,
    pub materials:u32,
    #[serde(default)] pub parts:u32,
    #[serde(default)] permit:bool,
    #[serde(default)] unlock:Option<u8>,
    #[serde(default)] repeat_ticks:u32,
}

#[derive(Debug,Deserialize)]
pub struct Master{
    pub id:u8,
    pub island:u8,
    stand:[i32;2],
}

fn masters()->&'static [Master;8]{
    static MASTERS:OnceLock<[Master;8]>=OnceLock::new();
    MASTERS.get_or_init(||{
        let defs:[Master;8]=serde_json::from_str(include_str!("../../../web/masters.json")).expect("master definitions");
        for (i,m) in defs.iter().enumerate(){
            assert_eq!(m.id as usize,i+1);
            assert!(crate::harbor::islands().iter().any(|island|island.id==m.island));
        }
        defs
    })
}
pub fn definition(id:u8)->Option<&'static Master>{
    id.checked_sub(1).and_then(|i|masters().get(i as usize))
}
fn catalog()->&'static [Quest]{
    static QUESTS:OnceLock<Vec<Quest>>=OnceLock::new();
    QUESTS.get_or_init(||{
        let defs:Vec<Quest>=serde_json::from_str(include_str!("../../../web/quests.json")).expect("quest definitions");
        assert_eq!(defs.len(),COUNT);
        let mut unlocks=0u16;
        let mut permits=0u8;
        for (i,q) in defs.iter().enumerate(){
            assert_eq!(q.id as usize,i+1);
            assert!((1..=4).contains(&q.master));
            let giver=definition(q.giver.unwrap_or(q.master)).expect("quest giver");
            assert_eq!(giver.island,definition(q.master).unwrap().island);
            assert!((1..=2).contains(&q.objectives.len()));
            assert!(q.objectives.iter().all(|o|o.goal>0&&o.min_blank<=4&&o.min_line<=4&&o.species.map_or(true,|id|crate::species::definition(id).is_some())));
            for o in &q.objectives{
                match o.kind{
                    Kind::Technique=>assert!(o.skill.and_then(crate::skills::definition).is_some()),
                    Kind::Discovery=>assert!(o.species.is_some_and(|id|(1..=crate::species::BASE_COUNT as u8).contains(&id))&&o.goal==1),
                    Kind::Fitting=>assert!(o.fitting.and_then(crate::equipment::definition).is_some()&&o.goal==1),
                    Kind::BossClear=>assert!(o.goal<=4),
                    _=>{}
                }
            }
            if q.permit{
                let bit=1u8<<(q.master-1);
                assert_eq!(permits&bit,0);permits|=bit;
                assert_eq!(q.repeat_ticks,0);
            }
            assert!(q.min_blank<=4&&q.min_line<=4);
            assert!(q.prerequisites.iter().all(|&id|id>0&&id<q.id&&defs[id as usize-1].repeat_ticks==0));
            if let Some(id)=q.unlock{
                assert!((1..=16).contains(&id)&&q.repeat_ticks==0);
                let bit=1u16<<(id-1);assert_eq!(unlocks&bit,0);unlocks|=bit;
            }
        }
        assert_eq!(permits,15);
        defs
    })
}
pub fn quest(id:u8)->Option<&'static Quest>{
    id.checked_sub(1).and_then(|i|catalog().get(i as usize))
}
pub fn giver(q:&Quest)->&'static Master{definition(q.giver.unwrap_or(q.master)).expect("quest giver")}
pub fn position(m:&Master)->(f32,f32){
    let i=crate::harbor::islands().iter().find(|i|i.id==m.island).expect("master island");
    (((i.cx+m.stand[0]) as f32+0.5)*25.,((i.cy+m.stand[1]) as f32+0.5)*25.)
}
pub fn near(m:&Master,x:f32,y:f32,layer:u8)->bool{
    let (px,py)=position(m);layer==3&&(x-px).hypot(y-py)<=44.
}
// All four 900-unit fishing regions are disjoint. On foot, only piers count.
pub fn region(x:f32,y:f32,layer:u8)->Option<u8>{
    if layer!=1&&layer!=3{return None;}
    if layer==3&&!crate::harbor::central_pier(x,y){return None;}
    crate::harbor::islands().iter().find(|i|{
        let dx=x-(i.cx as f32+0.5)*25.;let dy=y-(i.cy as f32+0.5)*25.;
        dx*dx+dy*dy<=900.*900.
    }).map(|i|i.id)
}
pub fn shop_region(x:f32,y:f32,layer:u8)->Option<u8>{
    if layer!=3||!crate::interaction_map::may(x,y,layer,crate::interaction_map::SHOP){return None;}
    crate::harbor::islands().iter().find(|i|{
        let cx=(i.cx as f32+6.5)*25.;let cy=(i.cy as f32-1.5)*25.;
        (x-cx).hypot(y-cy)<=39.
    }).map(|i|i.id)
}

#[derive(Default,Clone,Copy,Debug,PartialEq,Eq)]
enum State{#[default] Unstarted,Active,Ready,Complete}
#[derive(Default,Clone,Copy,Debug)]
struct Progress{state:State,counts:[u8;2],cycle:u32,available_at:u32}

#[derive(Clone,Copy,Debug)]
pub struct GearView{pub license:bool,pub blank:u8,pub line:u8,pub species_seen:u32,pub fittings:u8,pub boss_cleared:u8}

// Untouched quest rows are shared immutable defaults. Neither
// snapshot reads nor rejected actions allocate progression rows.
static EMPTY_PROGRESS:Progress=Progress{
    state:State::Unstarted,counts:[0;2],cycle:0,available_at:0,
};
#[derive(Default)]
pub struct Book{
    progress:ProgressRows<Progress,COUNT>,
    active:u64,
    unlocks:u16,
    permits:u8,
}
impl Book {
    #[inline]
    fn progress_at(&self,i:usize)->&Progress {
        self.progress.get(i).unwrap_or(&EMPTY_PROGRESS)
    }
    #[inline]
    fn progress_mut(&mut self,i:usize)->&mut Progress {
        self.progress.entry(i)
    }
}
#[derive(Clone,Copy)]
pub struct CatchEvent{
    pub won:bool,
    pub owner_won:bool,
    pub weight:u32,
    pub species:u8,
    pub breaks:u8,
    pub role:u8,
    pub score:u32,
    pub total:u64,
}
#[derive(Clone,Copy)]
pub enum Event{
    Catch{island:u8,catch:CatchEvent},
    Harvest{island:u8,weight:u32,species:u8},
    Equipment(GearView),
    Technique{island:u8,skills:u32},
}
#[derive(Debug,PartialEq,Eq)]
pub struct Reward{pub coins:u64,pub materials:u32,pub parts:u32}

impl Book{
    fn eligible(&self,q:&Quest,g:GearView)->bool{
        g.license&&g.blank>=q.min_blank&&g.line>=q.min_line
            &&q.prerequisites.iter().all(|&id|self.progress_at(id as usize-1).state==State::Complete)
    }
    // Wire: [state, objective 1, objective 2, claim generation, cooldown tick].
    // State 0 locked, 1 available, 2 active, 3 ready, 4 complete.
    // A completed repeatable quest becomes available at its cooldown tick.
    pub fn snapshot(&self,g:GearView)->[[u32;5];COUNT]{
        std::array::from_fn(|i|{
            let p=*self.progress_at(i);
            let s=match p.state{
                State::Unstarted=>if self.eligible(&catalog()[i],g){1}else{0},
                State::Active=>2,State::Ready=>3,State::Complete=>4,
            };
            [s,p.counts[0] as u32,p.counts[1] as u32,p.cycle,p.available_at]
        })
    }
    pub fn unlocks(&self)->u16{self.unlocks}
    pub fn permits(&self)->u8{self.permits}
    #[cfg(feature="devtools")]
    pub(crate) fn dev_complete(&mut self){
        *self=Self::default();
        for (i,q) in catalog().iter().enumerate(){
            *self.progress_mut(i)=Progress{state:State::Complete,counts:[q.objectives[0].goal,q.objectives.get(1).map_or(0,|o|o.goal)],cycle:1,available_at:0};
            if let Some(id)=q.unlock{self.unlocks|=1u16<<(id-1);}
            if q.permit{self.permits|=1u8<<(q.master-1);}
        }
    }
    pub fn completed(&self,id:u8)->bool{id.checked_sub(1).and_then(|i|self.progress.get(i as usize)).is_some_and(|p|p.state==State::Complete)}
    #[cfg(test)]
    pub(crate) fn test_max_snapshot(&mut self){
        for (i,q) in catalog().iter().enumerate(){
            *self.progress_mut(i)=Progress{state:State::Complete,counts:[q.objectives[0].goal,q.objectives.get(1).map_or(0,|o|o.goal)],cycle:if q.repeat_ticks>0{u32::MAX}else{1},available_at:if q.repeat_ticks>0{u32::MAX}else{0}};
        }
        self.unlocks=u16::MAX;self.permits=15;
    }
    #[cfg(test)]
    pub(crate) fn test_complete(&mut self,id:u8){self.progress_mut((id-1) as usize).state=State::Complete;}
    #[cfg(test)]
    pub(crate) fn test_grant_permit(&mut self,id:u8){assert!((1..=4).contains(&id));self.permits|=1u8<<(id-1);}
    // Only the original twelve technique-granting quests participate.
    pub fn completed_mask(&self)->u16{
        (0..crate::skills::BASE_COUNT).fold(0,|mask,i|if self.progress_at(i).state==State::Complete{mask|(1u16<<i)}else{mask})
    }
    pub fn interact(&mut self,q:&Quest,cycle:u32,turn_in:bool,tick:u32,g:GearView)->Result<Option<Reward>,&'static str>{
        let i=(q.id-1) as usize;
        let p=*self.progress_at(i);
        if p.cycle!=cycle{return Err("Quest state changed. Reopen the quest to synchronize.");}
        if !self.eligible(q,g){return Err("Complete the prerequisite training and equipment requirements first.");}
        if turn_in{
            if p.state!=State::Ready{return Err("Finish every objective before reporting.");}
            let next=p.cycle.checked_add(1).ok_or("Commission limit reached.")?;
            let record=self.progress_mut(i);
            record.state=State::Complete;
            record.cycle=next;
            record.available_at=if q.repeat_ticks>0{tick.saturating_add(q.repeat_ticks)}else{0};
            self.active&=!(1u64<<i);
            if let Some(id)=q.unlock{self.unlocks|=1u16<<(id-1);}
            if q.permit{self.permits|=1u8<<(q.master-1);}
            return Ok(Some(Reward{coins:q.coins,materials:q.materials,parts:q.parts}));
        }
        match p.state{
            State::Unstarted=>{},
            State::Complete if q.repeat_ticks>0&&tick>=p.available_at=>{},
            State::Complete if q.repeat_ticks>0=>return Err("Commission is on cooldown."),
            State::Complete=>return Err("This training reward has already been claimed."),
            State::Active=>return Err("Finish your active objectives first."),
            State::Ready=>return Err("Report your success to claim the reward."),
        }
        *self.progress_mut(i)=Progress{state:State::Active,cycle:p.cycle,..Progress::default()};
        self.active|=1u64<<i;
        // Already-upgraded equipment is credited immediately, not purchased twice.
        self.credit(Event::Equipment(g));
        Ok(None)
    }
    pub fn credit(&mut self,event:Event){
        if self.active==0{return;}
        let defs=catalog();
        let mut pending=self.active;
        while pending!=0{
            let i=pending.trailing_zeros() as usize;
            pending&=pending-1;
            let q=&defs[i];
            let island=definition(q.master).expect("quest master").island;
            debug_assert!(self.progress.get(i).is_some());
            let p=self.progress_mut(i);
            for (slot,o) in q.objectives.iter().enumerate(){
                if p.counts[slot]>=o.goal{continue;}
                let amount=match (o.kind,event){
                    (Kind::Catch,Event::Catch{island:here,catch:c}) if here==island&&c.won&&o.clean_alternative.is_some()=>{
                        if o.species==Some(crate::species::family(c.species)){o.goal}
                        else{u8::from(c.breaks==0 && c.weight>=o.clean_alternative.unwrap())}
                    },
                    (Kind::Catch,Event::Catch{island:here,catch:c}) if here==island&&c.won
                        &&c.weight>=o.min_weight&&c.score>=o.min_score&&o.species.map_or(true,|id|id==c.species||id==crate::species::family(c.species))
                        &&o.max_misses.map_or(true,|n|c.breaks<=n)=>1,
                    (Kind::CrewOrSolo,Event::Catch{island:here,catch:c}) if here==island=>{
                        if c.role==2&&c.owner_won&&c.score>0&&c.score as u64*20>=c.total{o.goal}
                        else if c.won{1}else{0}
                    },
                    (Kind::Harvest,Event::Harvest{island:here,weight,species}) if here==island&&weight>=o.min_weight&&o.species.map_or(true,|id|id==species||id==crate::species::family(species))=>1,
                    (Kind::Equipment,Event::Equipment(g)) if g.blank>=o.min_blank&&g.line>=o.min_line=>o.goal,
                    (Kind::Technique,Event::Technique{island:here,skills}) if here==island&&o.skill.map_or(false,|id|skills&(1u32<<(id-1))!=0)=>1,
                    (Kind::Discovery,Event::Equipment(g)) if o.species.map_or(false,|id|g.species_seen&(1u32<<(id-1))!=0)=>o.goal,
                    (Kind::Fitting,Event::Equipment(g)) if o.fitting.map_or(false,|id|g.fittings&(1u8<<(id-1))!=0)=>o.goal,
                    (Kind::BossClear,Event::Equipment(g))=>((g.boss_cleared&15).count_ones().min(o.goal as u32) as u8).saturating_sub(p.counts[slot]),
                    _=>0,
                };
                p.counts[slot]=p.counts[slot].saturating_add(amount).min(o.goal);
            }
            if q.objectives.iter().enumerate().all(|(j,o)|p.counts[j]==o.goal){
                p.state=State::Ready;self.active&=!(1u64<<i);
            }
        }
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn untouched_books_share_defaults_and_only_valid_mutation_allocates() {
        let mut a=Book::default();let b=Book::default();
        let gear=GearView{license:false,blank:0,line:0,species_seen:0,fittings:0,boss_cleared:0};
        assert!(!a.progress.allocated()&&!b.progress.allocated());
        assert!(std::ptr::eq(a.progress_at(0),b.progress_at(0)));
        assert_eq!(a.snapshot(gear),b.snapshot(gear));
        a.credit(Event::Equipment(gear));
        assert!(a.interact(&catalog()[0],0,false,0,gear).is_err());
        assert!(!a.progress.allocated());
        a.test_complete(1);
        assert!(a.progress.allocated());assert!(a.completed(1));
        assert!(!b.completed(1)&&!b.progress.allocated());
        assert_eq!(b.completed_mask(),0);
        assert!(std::mem::size_of::<Book>()<std::mem::size_of::<[Progress;COUNT]>());
        a=Book::default();assert!(!a.progress.allocated());
    }

    fn gear()->GearView{GearView{license:true,blank:1,line:1,species_seen:0,fittings:0,boss_cleared:0}}
    fn caught()->CatchEvent{CatchEvent{won:true,owner_won:true,weight:400,species:6,breaks:0,role:1,score:150,total:150}}
    fn catch(b:&mut Book,island:u8,c:CatchEvent){b.credit(Event::Catch{island,catch:c});}
    fn accept(b:&mut Book,id:u8,cycle:u32,tick:u32,g:GearView){assert_eq!(b.interact(quest(id).unwrap(),cycle,false,tick,g),Ok(None));}
    fn claim(b:&mut Book,id:u8,cycle:u32,tick:u32,g:GearView)->Reward{b.interact(quest(id).unwrap(),cycle,true,tick,g).unwrap().unwrap()}
    #[test]
    fn sparse_quest_book_matches_dense_through_training_repeat_and_replays(){
        let mut a=Book{progress:ProgressRows::new(true),..Default::default()};
        let mut b=Book{progress:ProgressRows::new(false),..Default::default()};
        let g=gear();
        assert_eq!(a.snapshot(g),b.snapshot(g));
        for id in [1u8,5,9,13,13]{
            let q=quest(id).unwrap();
            let cycle=a.snapshot(g)[id as usize-1][3];
            let tick=if cycle==0{100}else{a.snapshot(g)[id as usize-1][4]};
            assert_eq!(a.interact(q,cycle,false,tick,g),b.interact(q,cycle,false,tick,g));
            for _ in 0..8{
                let event=Event::Catch{island:1,catch:caught()};
                a.credit(event);b.credit(event);
                assert_eq!(a.snapshot(g),b.snapshot(g));
            }
            assert_eq!(a.interact(q,cycle,true,tick,g),b.interact(q,cycle,true,tick,g));
            assert_eq!(a.interact(q,cycle,true,tick,g),b.interact(q,cycle,true,tick,g));
            assert_eq!(a.snapshot(g),b.snapshot(g));
            assert_eq!(a.completed_mask(),b.completed_mask());
            assert_eq!((a.unlocks(),a.permits()),(b.unlocks(),b.permits()));
        }
        assert!(a.progress.stored().len()<=4);
        // Grow in non-sequential order, across the promotion threshold.
        for i in (0..COUNT).rev(){
            let p=Progress{state:State::Complete,counts:[i as u8,1],cycle:u32::MAX,available_at:u32::MAX};
            *a.progress_mut(i)=p;*b.progress_mut(i)=p;
            assert_eq!(a.snapshot(g),b.snapshot(g));
        }
        assert_eq!(a.progress.stored().len(),COUNT);
        assert_eq!(a.completed_mask(),b.completed_mask());
    }

    #[test]
    fn catalog_and_master_geometry(){
        assert_eq!(catalog().len(),COUNT);
        let map=tide::map::TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        for m in masters(){
            let (x,y)=position(m);
            assert!(map.allowed_at(x,y,0));assert!(!map.allowed_at(x,y,3));
            assert!(near(m,x+44.,y,3));assert!(!near(m,x+44.1,y,3));assert!(!near(m,x,y,1));
            let (px,py,l)=crate::harbor::arrival(m.island).unwrap();assert_eq!(region(px,py,l),Some(m.island));
        }
        assert!(quest(0).is_none());assert!(quest(49).is_none());
        assert_eq!(region(1050.,1050.,2),None);assert_eq!(region(9712.5,7637.5,0),None);
        for (i,a) in crate::harbor::islands().iter().enumerate(){
            for b in &crate::harbor::islands()[i+1..]{
                assert!(((a.cx-b.cx) as f32*25.).hypot((a.cy-b.cy) as f32*25.)>1800.);
            }
        }
    }
    #[test]
    fn tide_family_counts_for_old_catch_harvest_and_discovery_quests(){
        let mut b=Book::default();let g=gear();
        for id in [1usize,5]{b.progress_mut(id-1).state=State::Complete;}
        accept(&mut b,9,0,0,g);
        catch(&mut b,1,CatchEvent{species:26,..caught()});
        catch(&mut b,1,CatchEvent{species:23,breaks:1,..caught()});
        assert_eq!(b.snapshot(g)[8][2],0);
        catch(&mut b,1,CatchEvent{species:23,..caught()});
        assert_eq!(b.snapshot(g)[8][2],1);assert_eq!(b.snapshot(g)[8][0],3);
        accept(&mut b,29,0,1,g);
        b.credit(Event::Harvest{island:2,weight:400,species:23});
        b.credit(Event::Harvest{island:1,weight:400,species:26});
        assert_eq!(b.snapshot(g)[28][1],0);
        for _ in 0..2{b.credit(Event::Harvest{island:1,weight:400,species:23});}
        assert_eq!(b.snapshot(g)[28][0],3);
        let seen=GearView{species_seen:crate::species::quest_discoveries(0,3),..g};
        accept(&mut b,25,0,2,seen);assert_eq!(b.snapshot(seen)[24][0],3);
    }
    #[test]
    fn chain_gear_and_replay_safe_commission(){
        let mut b=Book::default();let g=gear();
        assert_eq!(b.snapshot(GearView{license:false,..g})[0][0],0);
        assert_eq!(b.snapshot(g)[4][0],0);
        assert!(b.interact(quest(5).unwrap(),0,false,0,g).is_err());
        accept(&mut b,1,0,0,g);
        catch(&mut b,2,caught());
        catch(&mut b,1,CatchEvent{weight:199,..caught()});
        assert_eq!(b.snapshot(g)[0][1],0);
        catch(&mut b,1,caught());catch(&mut b,1,caught());
        assert_eq!(claim(&mut b,1,0,10,g),Reward{coins:25,materials:2,parts:0});
        assert!(b.interact(quest(1).unwrap(),0,true,11,g).is_err());
        let low=GearView{blank:0,..g};accept(&mut b,5,0,11,low);
        for _ in 0..3{catch(&mut b,1,caught());}
        assert_eq!(b.snapshot(low)[4][0],2);
        b.credit(Event::Equipment(g));assert_eq!(b.snapshot(g)[4][0],3);
        claim(&mut b,5,0,20,g);assert_eq!(b.snapshot(low)[8][0],0);
        accept(&mut b,9,0,21,g);
        for _ in 0..3{catch(&mut b,1,caught());}
        claim(&mut b,9,0,30,g);assert_eq!(b.unlocks(),1);
        accept(&mut b,13,0,31,g);catch(&mut b,1,caught());catch(&mut b,1,caught());
        claim(&mut b,13,0,40,g);
        assert!(b.interact(quest(13).unwrap(),1,false,1239,g).is_err());
        accept(&mut b,13,1,1240,g);catch(&mut b,1,caught());catch(&mut b,1,caught());
        assert!(b.interact(quest(13).unwrap(),0,true,1241,g).is_err());
        claim(&mut b,13,1,1241,g);assert_eq!(b.snapshot(g)[12][3],2);
    }
    #[test]
    fn flawless_local_catches_earn_one_guardian_mark_each(){
        let mut b=Book::default();
        b.test_complete(17);
        let g=GearView{blank:2,..gear()};
        accept(&mut b,21,0,1,g);
        catch(&mut b,2,caught());
        catch(&mut b,1,CatchEvent{weight:249,..caught()});
        catch(&mut b,1,CatchEvent{breaks:1,..caught()});
        catch(&mut b,1,CatchEvent{won:false,..caught()});
        assert_eq!(&b.snapshot(g)[20][..3],&[2,1,0]);
        for mark in 1..=4{
            catch(&mut b,1,CatchEvent{weight:250,..caught()});
            assert_eq!(&b.snapshot(g)[20][..3],&[if mark==4{3}else{2},1,mark]);
        }
        assert_eq!(b.permits(),0);
        assert_eq!(claim(&mut b,21,0,2,g),Reward{coins:180,materials:8,parts:3});
        assert_eq!(b.permits(),1);
    }
    #[test]
    fn advanced_school_chapters_and_optional_badges(){
        let mut b=Book::default();let g=gear();
        // Directly seed prior completed chapters for this focused test.
        for id in [1usize,5,9]{b.progress_mut(id-1).state=State::Complete;}
        assert_eq!(b.completed_mask(),(1<<0)|(1<<4)|(1<<8));
        assert!(b.interact(quest(21).unwrap(),0,false,0,g).is_err());
        accept(&mut b,17,0,1,g);
        b.credit(Event::Technique{island:2,skills:1<<8});
        b.credit(Event::Technique{island:1,skills:1<<7});
        assert_eq!(b.snapshot(g)[16][1],0);
        b.credit(Event::Technique{island:1,skills:1<<8});
        catch(&mut b,1,caught());
        assert_eq!(b.snapshot(g)[16][0],2);
        b.credit(Event::Technique{island:1,skills:1<<8});
        assert_eq!(&b.snapshot(g)[16][..3],&[2,2,1]);
        assert!(b.interact(quest(17).unwrap(),0,true,2,g).is_err());
        b.credit(Event::Technique{island:1,skills:1<<8});
        assert_eq!(&b.snapshot(g)[16][..3],&[3,3,1]);
        assert_eq!(claim(&mut b,17,0,2,g),Reward{coins:130,materials:7,parts:2});
        accept(&mut b,21,0,3,g);
        catch(&mut b,1,CatchEvent{species:7,weight:1600,..caught()});
        assert_eq!(&b.snapshot(g)[20][..3],&[2,0,4]);
        let upgraded=GearView{blank:2,..g};
        b.credit(Event::Equipment(upgraded));
        assert_eq!(b.snapshot(upgraded)[20][0],3);
        assert_eq!(b.permits(),0);
        assert_eq!(claim(&mut b,21,0,4,upgraded),Reward{coins:180,materials:8,parts:3});
        assert_eq!(b.permits(),1);
        assert!(b.interact(quest(21).unwrap(),0,true,5,upgraded).is_err());
        let known=GearView{species_seen:(1<<4)|(1<<5),..upgraded};
        accept(&mut b,25,0,6,known);
        assert_eq!(b.snapshot(known)[24][0],3);
        assert_eq!(claim(&mut b,25,0,7,known).parts,2);
        accept(&mut b,33,0,8,known);
        assert_eq!(b.snapshot(known)[32][0],2);
        b.credit(Event::Equipment(GearView{fittings:2,..known}));assert_eq!(b.snapshot(known)[32][0],2);
        let forged=GearView{fittings:1,..known};
        b.credit(Event::Equipment(forged));assert_eq!(b.snapshot(forged)[32][0],3);
        assert_eq!(claim(&mut b,33,0,9,forged).parts,3);
        // ID 36 must use the high activity bit without truncating the mask.
        b.progress_mut(11).state=State::Complete;
        accept(&mut b,36,0,10,forged);
        b.credit(Event::Equipment(GearView{fittings:8,..forged}));
        assert_eq!(b.snapshot(forged)[35][0],3);
        assert_eq!(b.completed_mask(),(1<<0)|(1<<4)|(1<<8)|(1<<11));
    }
    #[test]
    fn guest_quest_givers_and_secret_completion(){
        let mut b=Book::default();let g=gear();
        for q in &catalog()[36..]{assert_eq!(giver(q).id,q.master+4);assert_eq!(giver(q).island,q.master);}
        for id in [2usize,22,38]{b.progress_mut(id-1).state=State::Complete;}
        let partial=GearView{boss_cleared:3,..g};
        accept(&mut b,42,0,0,partial);assert_eq!(b.snapshot(partial)[41][1],2);
        b.credit(Event::Equipment(partial));assert_eq!(b.snapshot(partial)[41][1],2);
        let all=GearView{boss_cleared:15,species_seen:1<<16,..g};
        b.credit(Event::Equipment(all));assert_eq!(b.snapshot(all)[41][0],3);
        assert_eq!(claim(&mut b,42,0,1,all),Reward{coins:500,materials:12,parts:8});
        assert!(b.completed(42));assert!(!b.completed(45));
        assert!(b.interact(quest(42).unwrap(),0,true,2,all).is_err());
    }
    #[test]
    fn tide_contracts_require_exact_species_and_are_repeatable(){
        let g=gear();let mut b=Book::default();
        for id in 45..=48u8{
            let q=quest(id).unwrap();let i=(id-1) as usize;
            assert_eq!(giver(q).id,id-40);assert_eq!(q.repeat_ticks,3600);
            assert!(b.interact(q,0,false,0,g).is_err());
            b.test_complete(id-8);
            accept(&mut b,id,0,1,g);
            for o in &q.objectives{
                let species=o.species.unwrap();let parent=crate::species::family(species);
                assert!(species>crate::species::BASE_COUNT as u8);assert_ne!(parent,species);
                assert_eq!(crate::species::definition(species).unwrap().region,q.master);
                let c=CatchEvent{weight:o.min_weight.max(1800),species,score:o.min_score.max(200),..caught()};
                match o.kind{
                    Kind::Catch=>{
                        catch(&mut b,q.master,CatchEvent{species:parent,..c});
                        catch(&mut b,q.master%4+1,c);
                        catch(&mut b,q.master,CatchEvent{won:false,..c});
                        if let Some(max)=o.max_misses{catch(&mut b,q.master,CatchEvent{breaks:max+1,..c});}
                    }
                    Kind::Harvest=>{
                        b.credit(Event::Harvest{island:q.master,weight:c.weight,species:parent});
                        b.credit(Event::Harvest{island:q.master%4+1,weight:c.weight,species});
                    }
                    _=>panic!("unexpected tide objective")
                }
            }
            assert_eq!(b.snapshot(g)[i],[2,0,0,0,0]);
            for o in &q.objectives{
                let species=o.species.unwrap();let weight=o.min_weight.max(1800);
                for _ in 0..o.goal{match o.kind{
                    Kind::Catch=>catch(&mut b,q.master,CatchEvent{weight,species,score:o.min_score.max(200),..caught()}),
                    Kind::Harvest=>b.credit(Event::Harvest{island:q.master,weight,species}),
                    _=>unreachable!(),
                }}
            }
            assert_eq!(b.snapshot(g)[i][0],3);
            let reward=claim(&mut b,id,0,10,g);
            assert_eq!(reward,Reward{coins:q.coins,materials:q.materials,parts:q.parts});
            assert!(b.interact(q,0,true,11,g).is_err());
            assert!(b.interact(q,1,false,3609,g).is_err());
            accept(&mut b,id,1,3610,g);
            assert_eq!(b.snapshot(g)[i],[2,0,0,1,0]);
            assert!(b.interact(q,0,true,3611,g).is_err());
        }
    }
    #[test]
    fn crew_clean_and_regional_harvest(){
        let mut b=Book::default();let g=gear();
        accept(&mut b,2,0,0,g);accept(&mut b,3,0,0,g);accept(&mut b,4,0,0,g);
        catch(&mut b,2,CatchEvent{breaks:1,..caught()});assert_eq!(b.snapshot(g)[1][1],0);
        catch(&mut b,2,caught());catch(&mut b,2,caught());assert_eq!(b.snapshot(g)[1][0],3);
        catch(&mut b,3,CatchEvent{won:false,role:2,score:4,total:100,..caught()});
        catch(&mut b,3,CatchEvent{won:false,owner_won:false,role:2,score:80,total:100,..caught()});
        assert_eq!(b.snapshot(g)[2][1],0);
        catch(&mut b,3,CatchEvent{won:false,role:2,score:5,total:100,..caught()});
        claim(&mut b,3,0,1,g);accept(&mut b,7,0,2,g);
        catch(&mut b,3,caught());catch(&mut b,3,caught());
        b.credit(Event::Harvest{island:1,weight:400,species:11});assert_eq!(b.snapshot(g)[6][1],0);
        b.credit(Event::Harvest{island:3,weight:400,species:11});b.credit(Event::Harvest{island:3,weight:400,species:11});
        assert_eq!(b.snapshot(g)[6][0],3);
        catch(&mut b,4,CatchEvent{weight:349,..caught()});assert_eq!(b.snapshot(g)[3][1],0);
        catch(&mut b,4,caught());assert_eq!(b.snapshot(g)[3][0],3);
    }
}
