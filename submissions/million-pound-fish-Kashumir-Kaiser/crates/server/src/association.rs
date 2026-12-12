//! Regional associations: bounded, server-verified catch commissions.
//! Progress persists until claimed; a claim is allowed once per 10-minute
//! window per kind and chapter. No NPC simulation or periodic account scans.
use serde::Deserialize;
use std::sync::OnceLock;
use crate::progression::Credit;
const REGIONS:usize=5;
#[derive(Debug,Deserialize)]
pub struct Pack{pub id:u8,pub required:u16,pub cost:u8,pub item:u8,pub quantity:u8}
#[derive(Debug,Deserialize)]
struct Chapter{region:u8,min_weight:u32,packs:[Pack;3],rivals:[Rival;2]}
#[derive(Debug,Deserialize)]
struct Rival{weight:u32,reward:u8}
#[derive(Debug,Deserialize)]
struct Commission{id:u8,goal:u8,reward:u8}
#[derive(Deserialize)]
struct Catalog{join_standing:u8,window_ticks:u32,mark_cap:u8,earned_cap:u16,chapters:[Chapter;REGIONS],commissions:[Commission;2]}
fn rules()->&'static Catalog{
    static DATA:OnceLock<Catalog>=OnceLock::new();
    DATA.get_or_init(||{
        let c:Catalog=serde_json::from_str(include_str!("../../../web/associations.json")).expect("association rules");
        assert_eq!((c.join_standing,c.window_ticks,c.mark_cap,c.earned_cap),(3,12000,99,u16::MAX));
        for(i,d)in c.chapters.iter().enumerate(){
            assert_eq!(d.region,i as u8);assert_eq!(d.min_weight,if i==0{50}else{200});
            assert!(d.rivals[0].weight>=d.min_weight&&d.rivals[0].weight<d.rivals[1].weight);
            assert!(d.rivals.iter().all(|r|r.reward==if i==0{2}else{3}));
            for(j,p)in d.packs.iter().enumerate(){
                assert_eq!((p.id,p.required,p.cost,p.quantity),(j as u8+1,[0,6,18][j],[2,3,5][j],[3,2,3][j]));
                assert!((1..=6).contains(&p.item));
            }
        }
        for(i,d)in c.commissions.iter().enumerate(){assert_eq!((d.id,d.goal,d.reward),(i as u8,[3,2][i],[2,3][i]));}
        c
    })
}
pub fn window(tick:u32)->u32{tick/rules().window_ticks}
pub fn pack(region:u8,id:u8)->Option<&'static Pack>{rules().chapters.get(region as usize)?.packs.get(id.checked_sub(1)? as usize)}
#[derive(Clone,Copy,Default,Debug)]
struct Progress{earned:u16,marks:u8,counts:[u8;2],claimed:[Option<u32>;2]}
#[derive(Clone,Copy,Default,Debug)]
struct RivalProgress{window:Option<u32>,best:u32,claimed:bool,wins:u16}
fn rival(region:u8,w:u32)->Option<&'static Rival>{let d=rules().chapters.get(region as usize)?;d.rivals.get(((w%2+u32::from(region))%2) as usize)}
// Membership and progress are independent: joining alone does not
// allocate either of the two progress arrays. Only a successful
// contribution or an accepted rival challenge needs private records.
static EMPTY_CHAPTERS:[Progress;REGIONS]=[Progress{earned:0,marks:0,counts:[0;2],claimed:[None;2]};REGIONS];
static EMPTY_RIVALS:[RivalProgress;REGIONS]=[RivalProgress{window:None,best:0,claimed:false,wins:0};REGIONS];
#[derive(Default,Debug)]
pub struct Book{membership:u8,chapters:Option<Box<[Progress;REGIONS]>>,rivals:Option<Box<[RivalProgress;REGIONS]>>}
impl Book{
    #[inline]
    fn chapters(&self)->&[Progress;REGIONS]{self.chapters.as_deref().unwrap_or(&EMPTY_CHAPTERS)}
    #[inline]
    fn chapters_mut(&mut self)->&mut [Progress;REGIONS]{self.chapters.get_or_insert_with(||Box::new(EMPTY_CHAPTERS))}
    #[inline]
    fn rivals(&self)->&[RivalProgress;REGIONS]{self.rivals.as_deref().unwrap_or(&EMPTY_RIVALS)}
    #[inline]
    fn rivals_mut(&mut self)->&mut [RivalProgress;REGIONS]{self.rivals.get_or_insert_with(||Box::new(EMPTY_RIVALS))}
    pub fn member(&self,region:u8)->bool{region<REGIONS as u8&&self.membership&(1<<region)!=0}
    pub fn join(&mut self,region:u8,licensed:bool,standing:u8)->Result<(),&'static str>{
        if region>=REGIONS as u8{return Err("Unknown chapter.");}
        if self.member(region){return Err("Already a member of this chapter.");}
        if !licensed||standing<rules().join_standing{return Err("Earn the skiff license and 3 local standing first.");}
        self.membership|=1<<region;Ok(())
    }
    pub fn credit(&mut self,e:Credit){
        if self.membership==0{return;}
        // Deliberate species-habitat attribution: starter species in open
        // water count for Ternhaven, trench species never count for a chapter.
        let Some(s)=crate::species::definition(e.species)else{return;};
        let r=s.region;if !self.member(r){return;}
        if e.weight<rules().chapters[r as usize].min_weight||crate::progression::reward(e)==0{return;}
        let kind=if e.role==1&&e.won{0}else if e.role==2&&!e.won&&e.owner_won{1}else{return;};
        let n=&mut self.chapters_mut()[r as usize].counts[kind];*n=n.saturating_add(1).min(rules().commissions[kind].goal);
    }
    // A rotating published NPC record, not a simulated player or extra fish roll.
    // Old windows expire lazily; progress and lifetime wins are bounded per chapter.
    pub fn rival_row(&self,region:u8,tick:u32)->[u32;4]{
        let w=window(tick);let Some(r)=rival(region,w)else{return [0;4];};
        let p=&self.rivals()[region as usize];
        if p.window!=Some(w){return [0,0,r.weight,u32::from(p.wins)];}
        let status=if p.claimed{3}else if p.best>r.weight{2}else{1};
        [status,p.best,r.weight,u32::from(p.wins)]
    }
    pub fn accept_rival(&mut self,region:u8,requested:u32,tick:u32)->Result<(),&'static str>{
        if !self.member(region){return Err("Join this association first.");}
        let w=window(tick);if requested!=w{return Err("Rival challenge rotated. Refresh the chapter.");}
        if self.rivals()[region as usize].window.is_some_and(|v|v>=w){return Err("Challenge already accepted this window.");}
        let p=&mut self.rivals_mut()[region as usize];
        p.window=Some(w);p.best=0;p.claimed=false;Ok(())
    }
    pub fn credit_rival(&mut self,e:Credit,tick:u32){
        if self.membership==0||!e.won||e.role!=1||crate::progression::reward(e)==0{return;}
        // Ordinary and tide-local species only: no bosses, roaming giants,
        // mutations or hidden-ground jackpots in a fair local record challenge.
        if !matches!(e.species,1..=16|22..=33){return;}
        let Some(s)=crate::species::definition(e.species)else{return;};
        if !self.member(s.region){return;}
        // Unaccepted rivals are immutable defaults; ordinary catch
        // events must not allocate them.
        let Some(rivals)=self.rivals.as_deref_mut()else{return;};
        let p=&mut rivals[s.region as usize];
        if p.window==Some(window(tick))&&!p.claimed{p.best=p.best.max(e.weight);}
    }
    pub fn claim_rival(&mut self,region:u8,requested:u32,tick:u32)->Result<(),&'static str>{
        if !self.member(region){return Err("Join this association first.");}
        let w=window(tick);if requested!=w{return Err("Rival challenge rotated. Refresh the chapter.");}
        let r=rival(region,w).ok_or("Unknown rival.")?;
        let i=region as usize;
        let p=&self.rivals()[i];
        if p.window!=Some(w)||p.claimed||p.best<=r.weight{return Err("Beat the rival's record before claiming.");}
        let marks=self.chapters()[i].marks.checked_add(r.reward).filter(|&n|n<=rules().mark_cap).ok_or("Spend some contribution marks first.")?;
        let c=&mut self.chapters_mut()[i];
        c.marks=marks;c.earned=c.earned.saturating_add(u16::from(r.reward));
        let p=&mut self.rivals.as_deref_mut().expect("accepted rival")[i];
        p.claimed=true;p.wins=p.wins.saturating_add(1);Ok(())
    }
    pub fn rows(&self,tick:u32)->[[u16;6];REGIONS]{
        let w=window(tick);
        std::array::from_fn(|i|{
            let p=&self.chapters()[i];let claimed=p.claimed.iter().enumerate().fold(0u16,|m,(j,v)|if v.is_some_and(|x|x>=w){m|(1<<j)}else{m});
            [u16::from(self.member(i as u8)),p.earned,u16::from(p.marks),u16::from(p.counts[0]),u16::from(p.counts[1]),claimed]
        })
    }
    pub fn claim(&mut self,region:u8,kind:u8,requested:u32,tick:u32)->Result<(),&'static str>{
        if !self.member(region){return Err("Join this association first.");}
        let w=window(tick);if requested!=w{return Err("Commission window changed. Refresh the board.");}
        let c=rules().commissions.get(kind as usize).ok_or("Unknown commission.")?;
        let i=region as usize;let j=kind as usize;
        let p=&self.chapters()[i];
        if p.claimed[j].is_some_and(|n|n>=w){return Err("Already claimed this commission in the current window.");}
        if p.counts[j]<c.goal{return Err("Complete the commission first.");}
        let marks=p.marks.checked_add(c.reward).filter(|&n|n<=rules().mark_cap).ok_or("Spend some contribution marks first.")?;
        let p=&mut self.chapters_mut()[i];
        p.marks=marks;p.earned=p.earned.saturating_add(u16::from(c.reward));p.counts[j]=0;p.claimed[j]=Some(w);Ok(())
    }
    pub fn can_exchange(&self,region:u8,p:&Pack)->Result<(),&'static str>{
        if !self.member(region){return Err("Join this association first.");}
        let c=&self.chapters()[region as usize];
        if c.earned<p.required{return Err("Higher association rank required.");}
        if c.marks<p.cost{return Err("Not enough contribution marks.");}
        Ok(())
    }
    pub fn spend(&mut self,region:u8,p:&Pack){self.chapters_mut()[region as usize].marks-=p.cost;}
    #[cfg(feature="devtools")]
    pub fn dev_everything()->Self{Self{membership:31,chapters:Some(Box::new([Progress{earned:99,marks:99,counts:[3,2],claimed:[None;2]};REGIONS])),rivals:None}}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn unopened_association_arrays_remain_unallocated() {
        let mut b=Book::default();
        let _=b.rows(0);let _=b.rival_row(1,0);
        assert!(b.chapters.is_none()&&b.rivals.is_none());
        b.join(1,true,3).unwrap();
        assert!(b.claim(1,0,window(0),0).is_err());
        assert!(b.claim_rival(1,window(0),0).is_err());
        b.credit_rival(catch(5),0);
        assert!(b.chapters.is_none()&&b.rivals.is_none());
        b.accept_rival(1,window(0),0).unwrap();
        assert!(b.rivals.is_some()&&b.chapters.is_none());
    }
    fn catch(species:u8)->Credit{Credit{species,weight:600,role:1,score:100,total:100,won:true,owner_won:true,discovery:false}}
    #[test]
    fn rivals_require_enrollment_acceptance_verified_owner_win_and_fresh_window(){
        let mut b=Book::default();let e=catch(5);let w=0;let tick=0;
        assert!(b.accept_rival(1,w,tick).is_err());b.join(1,true,3).unwrap();
        let target=b.rival_row(1,tick)[2];let e=Credit{weight:target+1,..e};
        b.credit_rival(e,tick);assert_eq!(b.rival_row(1,tick),[0,0,target,0]);
        assert!(b.accept_rival(1,1,tick).is_err());b.accept_rival(1,w,tick).unwrap();
        assert!(b.accept_rival(1,w,tick).is_err());
        for x in [Credit{role:3,..e},Credit{role:2,..e},Credit{won:false,..e},Credit{score:10,..e},Credit{species:18,..e},Credit{species:8,..e}]{
            b.credit_rival(x,tick);
        }
        assert_eq!(b.rival_row(1,tick),[1,0,target,0]);
        b.credit_rival(Credit{weight:target,..e},tick);assert_eq!(b.rival_row(1,tick)[0],1);
        b.credit_rival(e,tick);assert_eq!(b.rival_row(1,tick),[2,target+1,target,0]);
        b.chapters_mut()[1].marks=99;assert!(b.claim_rival(1,w,tick).is_err());
        b.chapters_mut()[1].marks=0;assert!(b.claim_rival(1,1,tick).is_err());
        b.claim_rival(1,w,tick).unwrap();assert!(b.claim_rival(1,w,tick).is_err());
        assert_eq!(b.rival_row(1,tick),[3,target+1,target,1]);assert_eq!(b.rows(tick)[1][1..3],[3,3]);
        assert_eq!(b.rival_row(1,12000)[0..2],[0,0]);assert!(b.claim_rival(1,w,12000).is_err());
        b.accept_rival(1,1,12000).unwrap();assert_eq!(b.rival_row(1,12000)[3],1);
        assert!(b.claim_rival(1,1,12000).is_err());
    }
    #[test]
    fn commissions_count_only_qualified_members_and_preserve_unclaimed_progress(){
        let mut b=Book::default();let e=catch(5);
        b.credit(e);assert_eq!(b.rows(0)[1],[0;6]);
        assert!(b.join(1,false,3).is_err());assert!(b.join(1,true,2).is_err());assert!(b.join(5,true,99).is_err());
        b.join(1,true,3).unwrap();assert!(b.join(1,true,3).is_err());
        for x in [Credit{score:10,..e},Credit{weight:199,..e},Credit{role:3,..e},catch(8),catch(17),Credit{role:2,won:false,owner_won:false,..e},Credit{role:2,won:false,score:4,..e}]{b.credit(x);}
        assert_eq!(b.rows(0)[1],[1,0,0,0,0,0]);
        for _ in 0..6{b.credit(e);b.credit(Credit{role:2,won:false,score:50,..e});}
        assert_eq!(b.rows(12000)[1],[1,0,0,3,2,0]);assert!(b.claim(1,0,0,12000).is_err());
        b.claim(1,0,1,12000).unwrap();b.claim(1,1,1,12000).unwrap();
        assert_eq!(b.rows(12000)[1],[1,5,5,0,0,3]);
        for _ in 0..3{b.credit(e);}assert!(b.claim(1,0,1,12001).is_err());
        b.claim(1,0,2,24000).unwrap();assert_eq!(b.rows(24000)[1],[1,7,7,0,0,1]);
        let p=pack(1,2).unwrap();b.can_exchange(1,p).unwrap();b.spend(1,p);
        assert_eq!(b.rows(24000)[1],[1,7,4,0,0,1]);assert!(b.can_exchange(1,pack(1,3).unwrap()).is_err());
        b.chapters_mut()[1].marks=99;b.chapters_mut()[1].counts[1]=2;
        assert!(b.claim(1,1,2,24000).is_err());assert_eq!(b.rows(24000)[1][4],2);
        assert!(pack(5,1).is_none()&&pack(0,0).is_none());assert!(b.claim(1,2,2,24000).is_err());
    }
}
