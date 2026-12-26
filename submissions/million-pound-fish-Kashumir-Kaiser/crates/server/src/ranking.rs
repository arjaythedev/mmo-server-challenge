//! Opt-in season rankings, driven only by settled catches and claimed podiums.
//! No unbounded player scan, token disclosure, scheduler or economic rewards.
use std::{collections::HashMap,sync::Arc};
use serde::{Deserialize,Serialize};
pub const SEASON_TICKS:u32=crate::tournament::CYCLE*6;
pub const SOLO_CAP:usize=256;
pub const TEAM_CAP:usize=64;
pub const CATCH_CAP:usize=30;
#[derive(Clone,Copy,Debug,PartialEq,Eq,Serialize,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Category{Biggest,Weight,Circuit,Crew}
pub fn season(tick:u32)->u32{tick/SEASON_TICKS}
#[derive(Clone,Copy,Default,Debug)]
pub struct Career{pub solo:u32,pub best:u32,pub crew:u32,pub podiums:u32}
impl Career{
    pub fn solo(&mut self,w:u32){self.solo=self.solo.saturating_add(1);self.best=self.best.max(w);}
    pub fn crew(&mut self){self.crew=self.crew.saturating_add(1);}
    pub fn podium(&mut self){self.podiums=self.podiums.saturating_add(1);}
    pub fn row(self)->[u32;4]{[self.solo,self.best,self.crew,self.podiums]}
}
#[derive(Default)]
struct Solo{id:u32,name:String,best:u32,weight:u32,catches:u8,points:u32,podiums:u8,last_line:u64}
struct Team{id:u32,name:String,revision:u32,roster:Vec<Arc<str>>,weight:u32,lines:Vec<u64>}
#[derive(Clone,Copy,Debug)]
pub struct Ticket{season:u32,pub solo:bool,team:Option<(u32,u32)>}
#[derive(Default)]
pub struct Book{season:Option<u32>,solo:HashMap<String,Solo>,teams:HashMap<u32,Team>,team_by_account:HashMap<Arc<str>,u32>}
#[derive(Clone,Serialize)]
pub struct Row{pub id:u32,pub name:String,pub rank:u16,pub score:u32,pub count:u8}
#[derive(Serialize)]
pub struct Board{pub enrolled:usize,pub ranked:usize,pub own:Option<Row>,pub leaders:Vec<Row>}
// Borrow names for comparisons and clone only the at most eleven
// rows present in the response (own row plus ten leaders).
#[derive(Clone,Copy)]
struct Candidate<'a>{id:u32,name:&'a str,score:u32,count:u8}
impl Candidate<'_> {
    #[inline]
    fn key(self)->(std::cmp::Reverse<u32>,u32){(std::cmp::Reverse(self.score),self.id)}
    fn row(self,rank:u16)->Row {
        Row{id:self.id,name:self.name.to_owned(),rank,score:self.score,count:self.count}
    }
}
impl Solo {
    fn candidate(&self,category:Category)->Candidate<'_>{
        Candidate{id:self.id,name:&self.name,score:match category {
            Category::Biggest=>self.best,Category::Weight=>self.weight,
            Category::Circuit=>self.points,Category::Crew=>unreachable!(),
        },count:if category==Category::Circuit{self.podiums}else{self.catches}}
    }
}
impl Team {
    fn candidate(&self)->Candidate<'_>{
        Candidate{id:self.id,name:&self.name,score:self.weight,count:self.lines.len() as u8}
    }
}

fn top_board<'a>(rows:impl Iterator<Item=Candidate<'a>>,own:Option<Candidate<'a>>)->Board {
    const K:usize=10;
    let mut top=[None::<Candidate<'a>>;K];
    let mut enrolled=0;
    let mut ranked=0;
    let mut better=0usize;
    let own_key=own.filter(|r|r.score>0).map(Candidate::key);
    for r in rows {
        enrolled+=1;
        if r.score==0{continue;}
        ranked+=1;
        let key=r.key();
        if own_key.is_some_and(|own|key<own){better+=1;}
        // Reject the vast majority once the top ten are populated.
        if top[K-1].is_some_and(|last|key>=last.key()){continue;}
        let i=top.partition_point(|slot|slot.is_some_and(|entry|entry.key()<key));
        if i<K {
            top.copy_within(i..K-1,i+1);
            top[i]=Some(r);
        }
    }
    Board{enrolled,ranked,own:own.map(|r|r.row(if r.score==0{0}else{(better+1) as u16})),
        leaders:top.into_iter().flatten().enumerate().map(|(i,r)|r.row((i+1) as u16)).collect()}
}
fn use_top_board()->bool {
    static MODE:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
    *MODE.get_or_init(||match std::env::var("TIDE_RANK_BOARD").as_deref().unwrap_or("sort") {
        "sort"=>false,"top"=>true,
        v=>panic!("unknown TIDE_RANK_BOARD={v}; use sort or top"),
    })
}

fn clean_name(name:&str)->String{
    if name.is_empty()||name.len()>16||!name.bytes().all(|b|b.is_ascii_alphanumeric()||b" _-.".contains(&b)){
        "Angler".into()
    }else{name.to_owned()}
}
fn valid_catch(species:u8,weight:u32)->bool{
    weight>0&&crate::species::definition(species).is_some()
}
impl Book{
    fn current(&self,tick:u32)->bool{self.season==Some(season(tick))}
    fn reset_if_needed(&mut self,tick:u32){
        if !self.current(tick){self.season=Some(season(tick));self.solo.clear();self.teams.clear();self.team_by_account.clear();}
    }
    pub fn enroll(&mut self,key:&str,name:&str,requested:u32,tick:u32,eligible:bool)->Result<(),&'static str>{
        if requested!=season(tick){return Err("Season changed. Refresh rankings.");}
        if !eligible{return Err("Earn the skiff license first.");}
        self.reset_if_needed(tick);
        if self.solo.contains_key(key){return Err("Already registered for this season.");}
        if self.solo.len()>=SOLO_CAP{return Err("Individual ranking is full this season.");}
        self.solo.insert(key.to_owned(),Solo{id:(self.solo.len()+1) as u32,name:clean_name(name),..Default::default()});Ok(())
    }
    pub fn enroll_team(&mut self,id:u32,revision:u32,roster:Vec<String>,name:&str,requested:u32,tick:u32)->Result<(),&'static str>{
        if requested!=season(tick){return Err("Season changed. Refresh rankings.");}
        if id==0||revision==0||!(2..=5).contains(&roster.len()){return Err("A team needs two to five licensed members.");}
        self.reset_if_needed(tick);
        if self.teams.contains_key(&id){return Err("Party already registered. Roster changes cannot reset a seasonal entry.");}
        if self.teams.len()>=TEAM_CAP{return Err("Team ranking is full this season.");}
        if roster.iter().any(|k|self.team_by_account.contains_key(k.as_str())){return Err("A member already belongs to a ranked team this season.");}
        for (i,k) in roster.iter().enumerate(){if roster[..i].contains(k){return Err("Invalid team roster.");}}
        let roster:Vec<Arc<str>>=roster.into_iter().map(Arc::<str>::from).collect();
        for k in &roster{self.team_by_account.insert(k.clone(),id);}
        self.teams.insert(id,Team{id,name:clean_name(name),revision,roster,weight:0,lines:Vec::new()});Ok(())
    }
    pub fn team_status(&self,key:&str,live:Option<(u32,u32)>,tick:u32)->u8{
        if !self.current(tick){return 0;}
        let Some(id)=self.team_by_account.get(key)else{return 0;};
        let t=&self.teams[id];
        if live==Some((*id,t.revision)){1}else{2}
    }
    pub fn start(&self,key:&str,live_team:Option<(u32,u32)>,tick:u32)->Option<Ticket>{
        if !self.current(tick){return None;}
        let solo=self.solo.get(key).is_some_and(|r|usize::from(r.catches)<CATCH_CAP);
        let team=live_team.filter(|&(id,rev)|self.teams.get(&id).is_some_and(|t|t.revision==rev&&t.lines.len()<CATCH_CAP&&self.team_by_account.get(key)==Some(&id)));
        if !solo&&team.is_none(){return None;}
        Some(Ticket{season:season(tick),solo,team})
    }
    pub fn solo_credit(&mut self,key:&str,t:Ticket,line:u64,species:u8,w:u32,tick:u32)->bool{
        if !t.solo||t.season!=season(tick)||!self.current(tick)||!valid_catch(species,w){return false;}
        let Some(r)=self.solo.get_mut(key)else{return false;};
        if line<=r.last_line||usize::from(r.catches)>=CATCH_CAP{return false;}
        r.last_line=line;r.catches+=1;r.best=r.best.max(w);r.weight=r.weight.saturating_add(w);true
    }
    pub fn team_credit(&mut self,t:Ticket,live:Option<(u32,u32)>,members:&[&str],line:u64,species:u8,w:u32,tick:u32)->bool{
        if t.season!=season(tick)||!self.current(tick)||!valid_catch(species,w)||members.len()<2||members.len()>5||t.team!=live{return false;}
        let Some((id,rev))=t.team else{return false;};
        let Some(r)=self.teams.get_mut(&id)else{return false;};
        if r.revision!=rev||r.lines.len()>=CATCH_CAP||r.lines.contains(&line)||members.iter().any(|k|!r.roster.iter().any(|s|s.as_ref()==*k)){return false;}
        for (i,k) in members.iter().enumerate(){if members[..i].contains(k){return false;}}
        r.lines.push(line);r.weight=r.weight.saturating_add(w);true
    }
    // Caller is the atomic, one-time tournament claim path.
    pub fn podium(&mut self,key:&str,rank:u8,tick:u32){
        if !self.current(tick)||!(1..=3).contains(&rank){return;}
        if let Some(r)=self.solo.get_mut(key){
            r.podiums=r.podiums.saturating_add(1);r.points=r.points.saturating_add(4-u32::from(rank));
        }
    }
    pub fn board(&self,key:&str,category:Category,tick:u32)->Board{
        if use_top_board(){self.board_top(key,category,tick)}else{self.board_sorted(key,category,tick)}
    }
    fn board_top(&self,key:&str,category:Category,tick:u32)->Board{
        if !self.current(tick){return Board{enrolled:0,ranked:0,own:None,leaders:vec![]};}
        if category==Category::Crew {
            let own=self.team_by_account.get(key).and_then(|id|self.teams.get(id)).map(Team::candidate);
            top_board(self.teams.values().map(Team::candidate),own)
        }else{
            let own=self.solo.get(key).map(|r|r.candidate(category));
            top_board(self.solo.values().map(|r|r.candidate(category)),own)
        }
    }
    fn board_sorted(&self,key:&str,category:Category,tick:u32)->Board{
        if !self.current(tick){return Board{enrolled:0,ranked:0,own:None,leaders:vec![]};}
        let (own_id,mut rows)=if category==Category::Crew{
            (self.team_by_account.get(key).copied(),self.teams.values().map(|r|Row{id:r.id,name:r.name.clone(),rank:0,score:r.weight,count:r.lines.len() as u8}).collect::<Vec<_>>())
        }else{
            (self.solo.get(key).map(|r|r.id),self.solo.values().map(|r|Row{id:r.id,name:r.name.clone(),rank:0,score:match category{Category::Biggest=>r.best,Category::Weight=>r.weight,Category::Circuit=>r.points,Category::Crew=>unreachable!()},count:if category==Category::Circuit{r.podiums}else{r.catches}}).collect::<Vec<_>>())
        };
        rows.sort_unstable_by_key(|r|(std::cmp::Reverse(r.score),r.id));
        let ranked=rows.iter().take_while(|r|r.score>0).count();
        for(i,r)in rows[..ranked].iter_mut().enumerate(){r.rank=(i+1) as u16;}
        Board{enrolled:rows.len(),ranked,own:rows.iter().find(|r|Some(r.id)==own_id).cloned(),leaders:rows.into_iter().take(ranked.min(10)).collect()}
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn borrowed_top_board_matches_full_sort_for_every_rank_and_tie() {
        let mut b=Book::default();
        b.season=Some(0);
        for i in 0..SOLO_CAP {
            let id=i as u32+1;
            let key=format!("account-{id}");
            b.solo.insert(key,Solo{id,name:format!("Angler{id}"),
                best:((id*37)%29)*100,weight:((id*13)%31)*100,
                points:(id*11)%8,catches:(id%31) as u8,podiums:(id%4) as u8,last_line:0});
        }
        for i in 0..TEAM_CAP {
            let id=500+i as u32;
            let key:Arc<str>=Arc::from(format!("team-member-{id}"));
            b.team_by_account.insert(key.clone(),id);
            b.teams.insert(id,Team{id,name:format!("Team{id}"),revision:1,roster:vec![key],
                weight:((id*7)%15)*100,lines:vec![1; i%30]});
        }
        for category in [Category::Biggest,Category::Weight,Category::Circuit,Category::Crew] {
            for key in b.solo.keys().map(String::as_str).chain(b.team_by_account.keys().map(|k|k.as_ref())).chain(["missing"]) {
                let a=serde_json::to_value(b.board_sorted(key,category,0)).unwrap();
                let z=serde_json::to_value(b.board_top(key,category,0)).unwrap();
                assert_eq!(a,z,"{category:?}, {key}");
            }
            assert_eq!(serde_json::to_value(b.board_top("missing",category,SEASON_TICKS)).unwrap(),
                       serde_json::to_value(b.board_sorted("missing",category,SEASON_TICKS)).unwrap());
        }
    }

    #[test]
    fn solo_is_opt_in_capped_and_rolls_over_without_a_scheduler(){
        let mut b=Book::default();
        assert!(b.start("a",None,0).is_none());assert!(b.enroll("a","A",1,0,true).is_err());
        assert!(b.enroll("a","A",0,0,false).is_err());
        b.enroll("a","A",0,0,true).unwrap();b.enroll("b","<script>",0,0,true).unwrap();
        assert!(b.enroll("a","Changed",0,0,true).is_err());
        let t=b.start("a",None,1).unwrap();let other=b.start("b",None,1).unwrap();
        assert!(b.solo_credit("a",t,1,1,120,1));assert!(!b.solo_credit("a",t,1,1,120,1));
        assert!(b.solo_credit("b",other,2,2,300,2));assert!(!b.solo_credit("a",t,3,0,500,3));
        let r=b.board("a",Category::Biggest,4);assert_eq!(r.own.unwrap().rank,2);assert_eq!(r.leaders[0].name,"Angler");
        for line in 3..=31{assert!(b.solo_credit("a",t,line,1,100,4));}
        assert!(b.start("a",None,4).is_none());assert!(!b.solo_credit("a",t,32,1,100,4));
        assert_eq!(b.board("a",Category::Weight,4).own.unwrap().score,3020);
        b.podium("a",1,4);b.podium("a",3,4);b.podium("b",2,4);
        assert_eq!(b.board("a",Category::Circuit,4).own.unwrap().score,4);
        assert_eq!(b.board("a",Category::Weight,SEASON_TICKS).enrolled,0);
        b.enroll("a","A",1,SEASON_TICKS,true).unwrap();
        assert!(!b.solo_credit("a",t,33,1,100,SEASON_TICKS));
        for i in 1..SOLO_CAP{b.enroll(&format!("key{i}"),"Player",1,SEASON_TICKS,true).unwrap();}
        assert!(b.enroll("overflow","Player",1,SEASON_TICKS,true).is_err());
    }
    #[test]
    fn crew_identity_is_locked_and_credit_is_once_per_line(){
        let mut b=Book::default();
        b.enroll_team(3,2,vec!["a".into(),"b".into(),"c".into()],"A",0,0).unwrap();
        assert!(b.enroll_team(4,1,vec!["b".into(),"d".into()],"D",0,0).is_err());
        assert!(b.start("d",Some((3,2)),1).is_none());
        assert!(b.start("a",Some((3,3)),1).is_none());
        let t=b.start("a",Some((3,2)),1).unwrap();
        assert!(!b.team_credit(t,Some((3,3)),&["a","b"],1,1,100,1));
        assert!(!b.team_credit(t,Some((3,2)),&["a","d"],1,1,100,1));
        assert!(!b.team_credit(t,Some((3,2)),&["a","a"],1,1,100,1));
        assert!(!b.team_credit(t,Some((3,2)),&["a"],1,1,100,1));
        assert!(b.team_credit(t,Some((3,2)),&["a","b"],2,1,100,1));
        assert!(b.team_credit(t,Some((3,2)),&["a","c"],1,1,200,2)); // out-of-order completion
        assert!(!b.team_credit(t,Some((3,2)),&["a","b"],2,1,100,3));
        assert_eq!(b.board("b",Category::Crew,3).own.unwrap().score,300);
        assert_eq!(b.team_status("b",Some((3,2)),3),1);assert_eq!(b.team_status("b",Some((3,3)),3),2);
        assert_eq!(b.team_status("b",None,SEASON_TICKS),0);
        assert!(b.enroll_team(4,1,vec!["b".into(),"d".into()],"D",1,SEASON_TICKS).is_ok());
    }
}
