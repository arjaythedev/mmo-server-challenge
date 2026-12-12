//! Static inn services and purchased survey charts. No time simulation.
use serde::Deserialize;
use std::sync::OnceLock;
#[derive(Debug,Deserialize)]
pub struct Inn{pub id:u8,pub region:u8,cell:[i32;2],pub layer:u8,favors:[Favor;3]}
#[derive(Debug,Deserialize)]
struct Favor{species:u8,weight:u32,goal:u8,max_misses:u8,standing:u8,coins:u64,materials:u32}
#[derive(Clone,Copy,Debug,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum FavorAction{Accept,Abandon,Claim}
#[derive(Debug,Deserialize)]
pub struct Meal{pub item:u8,pub quantity:u8,pub coins:u64,pub rank:u8}
#[derive(Debug,Deserialize)]
pub struct Chapter{pub region:u8,pub chart_cost:u64,pub meal:Meal}
#[derive(Deserialize)]
struct Rules{window_ticks:u32,chart_standing:u8,radius:f32,inns:[Inn;7],chapters:[Chapter;5]}
fn rules()->&'static Rules{
    static DATA:OnceLock<Rules>=OnceLock::new();
    DATA.get_or_init(||{
        let r:Rules=serde_json::from_str(include_str!("../../../web/taverns.json")).expect("tavern rules");
        assert_eq!((r.window_ticks,r.chart_standing,r.radius),(6000,3,44.));
        for(i,d)in r.inns.iter().enumerate(){assert_eq!(d.id,i as u8);assert_eq!(d.region,if i<3{0}else{i as u8-2});assert_eq!(d.layer,if i<3{0}else{3});
            for (j,f) in d.favors.iter().enumerate(){
                let s=crate::species::definition(f.species).expect("favor species");
                assert!((1..=16).contains(&f.species)&&s.region==d.region&&f.weight>=s.min&&f.weight<=s.max);
                assert_eq!(f.standing,[0,3,8][j]);assert!((1..=3).contains(&f.goal)&&f.max_misses<=3&&f.coins<=130&&f.materials<=3);
            }
        }
        for(i,c)in r.chapters.iter().enumerate(){assert_eq!(c.region,i as u8);assert_eq!(c.chart_cost,[0,60,75,90,110][i]);assert!((4..=6).contains(&c.meal.item)&&c.meal.quantity==2&&c.meal.coins>0&&(1..=2).contains(&c.meal.rank));}
        r
    })
}
pub fn inn(id:u8)->Option<&'static Inn>{rules().inns.get(id as usize)}
pub fn chapter(region:u8)->Option<&'static Chapter>{rules().chapters.get(region as usize)}
pub fn position(d:&Inn)->(f32,f32){((d.cell[0] as f32+0.5)*25.,(d.cell[1] as f32+0.5)*25.)}
pub fn near(d:&Inn,x:f32,y:f32,layer:u8)->bool{let(a,b)=position(d);layer==d.layer&&(x-a).hypot(y-b)<=rules().radius}
pub fn window(tick:u32)->u32{tick/rules().window_ticks}
#[derive(Default,Debug)]
pub struct Book{charts:u8,meals:[Option<u32>;5],relationships:[u8;7],active_favor:Option<u8>,favor_count:u8,favor_revision:u32}
impl Book{
    pub fn charts(&self)->u8{self.charts}
    // Per-inn completed story chapters, one active favor per account.
    // Row: completed chapters, active inn (7 = none), local progress, revision.
    pub fn favor_row(&self,id:u8)->[u32;4]{
        let stage=self.relationships.get(id as usize).copied().unwrap_or(0);
        [u32::from(stage),u32::from(self.active_favor.unwrap_or(7)),u32::from(if self.active_favor==Some(id){self.favor_count}else{0}),self.favor_revision]
    }
    pub fn credit_favor(&mut self,e:crate::progression::Credit,misses:u32){
        let Some(id)=self.active_favor else{return;};
        // The check score must be verified and the owner must win. Tide
        // specimens count as their parent; mutations and other special fish do not.
        if !e.won||e.role!=1||!matches!(e.species,1..=16|22..=33)||crate::progression::reward(e)==0{return;}
        let d=inn(id).expect("active favor inn");
        let Some(f)=d.favors.get(self.relationships[id as usize] as usize)else{return;};
        if crate::species::family(e.species)==f.species&&e.weight>=f.weight&&misses<=u32::from(f.max_misses){
            self.favor_count=self.favor_count.saturating_add(1).min(f.goal);
        }
    }
    pub fn favor(&mut self,id:u8,stage:u8,revision:u32,action:FavorAction,licensed:bool,standing:u8,cash:&mut u64,materials:&mut u32)->Result<&'static str,&'static str>{
        let d=inn(id).ok_or("Unknown inn.")?;
        if !licensed{return Err("Earn the skiff license first.");}
        if revision!=self.favor_revision||stage!=self.relationships[id as usize]{return Err("Favor records changed. Refresh the inn board.");}
        let f=d.favors.get(stage as usize).ok_or("All personal stories completed.")?;
        let next=revision.checked_add(1).ok_or("Favor revision limit reached.")?;
        let result=match action{
            FavorAction::Accept=>{
                if self.active_favor.is_some(){return Err("Finish or abandon your active favor first.");}
                if standing<f.standing{return Err("Earn more local standing first.");}
                self.active_favor=Some(id);self.favor_count=0;"Personal favor accepted."
            }
            FavorAction::Abandon=>{
                if self.active_favor!=Some(id){return Err("This favor is not active.");}
                self.active_favor=None;self.favor_count=0;"Favor abandoned. Completed chapters are preserved."
            }
            FavorAction::Claim=>{
                if self.active_favor!=Some(id)||self.favor_count<f.goal{return Err("Complete the active favor first.");}
                let coins=cash.checked_add(f.coins).ok_or("Coin balance is full.")?;
                let mats=materials.checked_add(f.materials).ok_or("Material stock is full.")?;
                *cash=coins;*materials=mats;self.relationships[id as usize]+=1;self.active_favor=None;self.favor_count=0;
                "Personal story completed. Friendship increased."
            }
        };
        self.favor_revision=next;Ok(result)
    }
    pub fn served(&self,region:u8,tick:u32)->bool{self.meals.get(region as usize).is_some_and(|w|w.is_some_and(|n|n>=window(tick)))}
    pub fn buy_chart(&mut self,region:u8,licensed:bool,standing:u8,discovered:u8,cash:&mut u64)->Result<(),&'static str>{
        let c=chapter(region).filter(|c|c.chart_cost>0).ok_or("No secret survey chart in this region.")?;
        let bit=1u8<<(region-1);
        if !licensed||standing<rules().chart_standing{return Err("Earn a skiff license and 3 local standing first.");}
        if (self.charts|discovered)&bit!=0{return Err("You already know this ground.");}
        if *cash<c.chart_cost{return Err("Not enough coins for the survey.");}
        *cash-=c.chart_cost;self.charts|=bit;Ok(())
    }
    pub fn prepare_meal(&self,region:u8,requested:u32,tick:u32,licensed:bool,rank:u8,cash:u64)->Result<&'static Meal,&'static str>{
        let m=&chapter(region).ok_or("Unknown chapter.")?.meal;
        if requested!=window(tick){return Err("The provision window changed. Refresh the inn board.");}
        if !licensed||rank<m.rank{return Err("Skiff license or cultivation requirement not met.");}
        if self.served(region,tick){return Err("Already purchased this region's meal pack in this window.");}
        if cash<m.coins{return Err("Not enough coins.");}
        Ok(m)
    }
    pub fn complete_meal(&mut self,region:u8,tick:u32){self.meals[region as usize]=Some(window(tick));}
    #[cfg(feature="devtools")]
    pub fn dev_everything()->Self{Self{charts:15,..Self::default()}}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn personal_favors_require_distinct_acceptance_verified_progress_and_revision(){
        let mut b=Book::default();let(mut cash,mut mats)=(0,0);
        let e=crate::progression::Credit{species:1,weight:180,role:1,score:120,total:120,won:true,owner_won:true,discovery:false};
        b.credit_favor(e,0);assert_eq!(b.favor_row(0),[0,7,0,0]);
        assert!(b.favor(0,0,0,FavorAction::Accept,false,0,&mut cash,&mut mats).is_err());
        b.favor(0,0,0,FavorAction::Accept,true,0,&mut cash,&mut mats).unwrap();
        assert!(b.favor(1,0,1,FavorAction::Accept,true,99,&mut cash,&mut mats).is_err());
        assert!(b.favor(0,0,0,FavorAction::Abandon,true,0,&mut cash,&mut mats).is_err());
        for x in [crate::progression::Credit{species:2,..e},crate::progression::Credit{role:3,..e},crate::progression::Credit{won:false,..e},crate::progression::Credit{score:10,..e}]{
            b.credit_favor(x,0);
        }
        b.credit_favor(e,4);assert_eq!(b.favor_row(0),[0,0,0,1]);
        b.credit_favor(e,0);assert!(b.favor(0,0,1,FavorAction::Claim,true,0,&mut cash,&mut mats).is_err());
        for _ in 0..4{b.credit_favor(e,0);}
        assert_eq!(b.favor_row(0),[0,0,2,1]);assert_eq!(b.favor_row(1),[0,0,0,1]);
        let mut full=u64::MAX;assert!(b.favor(0,0,1,FavorAction::Claim,true,0,&mut full,&mut mats).is_err());
        b.favor(0,0,1,FavorAction::Claim,true,0,&mut cash,&mut mats).unwrap();
        assert_eq!((cash,mats),(15,1));assert_eq!(b.favor_row(0),[1,7,0,2]);
        assert!(b.favor(0,0,1,FavorAction::Claim,true,99,&mut cash,&mut mats).is_err());
        assert!(b.favor(0,1,2,FavorAction::Accept,true,2,&mut cash,&mut mats).is_err());
        b.favor(0,1,2,FavorAction::Accept,true,3,&mut cash,&mut mats).unwrap();
        b.favor(0,1,3,FavorAction::Abandon,true,3,&mut cash,&mut mats).unwrap();
        assert_eq!(b.favor_row(0),[1,7,0,4]);
        b.favor(3,0,4,FavorAction::Accept,true,0,&mut cash,&mut mats).unwrap();
        b.credit_favor(crate::progression::Credit{species:22,weight:300,..e},0);
        assert_eq!(b.favor_row(3),[0,3,1,5]);
    }
    #[test]
    fn inn_sites_are_walkable_and_chart_and_meal_gates_are_one_time(){
        let map=tide::map::TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        for d in &rules().inns{let(x,y)=position(d);assert!(map.allowed_at(x,y,d.layer));assert!(near(d,x,y,d.layer));assert!(!near(d,x+45.,y,d.layer));assert!(!near(d,x,y,1));}
        let mut b=Book::default();let mut cash=1000;
        assert!(b.buy_chart(0,true,99,0,&mut cash).is_err());
        for region in 1..5{
            let bit=1<<(region-1);let cost=chapter(region).unwrap().chart_cost;
            assert!(b.buy_chart(region,true,2,0,&mut cash).is_err());
            assert!(b.buy_chart(region,false,99,0,&mut cash).is_err());
            assert!(b.buy_chart(region,true,99,bit,&mut cash).is_err());
            let before=cash;b.buy_chart(region,true,3,0,&mut cash).unwrap();assert_eq!(cash,before-cost);
            assert!(b.buy_chart(region,true,3,0,&mut cash).is_err());assert_eq!(cash,before-cost);
        }
        assert_eq!(b.charts(),15);
        for region in 0..5{
            assert!(b.prepare_meal(region,0,6000,true,8,1000).is_err());
            assert!(b.prepare_meal(region,1,6000,false,8,1000).is_err());
            assert!(b.prepare_meal(region,1,6000,true,0,1000).is_err());
            assert!(b.prepare_meal(region,1,6000,true,8,0).is_err());
            assert!(b.prepare_meal(region,1,6000,true,8,1000).is_ok());b.complete_meal(region,6000);
            assert!(b.prepare_meal(region,1,6001,true,8,1000).is_err());assert!(b.prepare_meal(region,2,12000,true,8,1000).is_ok());
        }
    }
}
