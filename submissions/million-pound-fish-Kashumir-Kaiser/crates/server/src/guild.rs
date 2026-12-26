//! Guilds are a separate account-token roster using the existing invitation,
//! seat, leadership and revision machinery. Progress is credited once per
//! settled all-guild crew encounter. No background scans or automatic joins.
use std::{collections::HashMap,sync::OnceLock};
use serde::Deserialize;
use serde_json::{json,Value};
use crate::party::Manage;

pub const CAP:usize=8;
const XP_CAP:u32=1500;
const CATCH_CAP:u32=40;
#[derive(Debug,Deserialize)]
struct Tier{id:u8,xp:u32,catches:u32,legends:u8,contribution:u32,coins:u64,materials:u32}
#[derive(Deserialize)]
struct Rules{capacity:usize,tiers:[Tier;3]}
fn rules()->&'static Rules{
    static RULES:OnceLock<Rules>=OnceLock::new();
    RULES.get_or_init(||{
        let r:Rules=serde_json::from_str(include_str!("../../../web/guilds.json")).expect("guild catalog");
        assert_eq!(r.capacity,CAP);
        for(i,t)in r.tiers.iter().enumerate(){
            assert_eq!(t.id as usize,i+1);
            assert!(t.xp>0&&t.xp<=XP_CAP&&t.catches>0&&t.catches<=CATCH_CAP&&t.legends<=9&&t.contribution>0&&t.contribution<=t.xp);
            assert!(t.coins>0&&t.coins<=1200&&t.materials>0&&t.materials<=30);
            if i>0{let prev=&r.tiers[i-1];assert!(t.xp>prev.xp&&t.catches>prev.catches&&t.legends>=prev.legends&&t.contribution>prev.contribution);}
        }
        r
    })
}
#[derive(Default)]
pub struct Account{claimed:u8,read:Option<u32>,write:Option<u32>}
impl Account{
    pub fn allow(&mut self,tick:u32,write:bool)->bool{
        let last=if write{&mut self.write}else{&mut self.read};
        if last.is_some_and(|t|tick.saturating_sub(t)<20){return false;}
        *last=Some(tick);true
    }
}
// Seats are stable, nonzero, monotonically assigned IDs, not positions.
// At most CAP current seats may have contributions. Store exact IDs and
// capped XP in parallel fixed arrays: 48 payload bytes at CAP=8.
#[derive(Default)]
struct Contributions {
    seats:[u32;CAP],
    xp:[u16;CAP],
}
impl Contributions {
    fn get(&self,seat:u32)->u32 {
        self.seats.iter().position(|&s|s==seat&&s!=0).map_or(0,|i|u32::from(self.xp[i]))
    }
    fn add(&mut self,seat:u32,xp:u32)->bool {
        assert_ne!(seat,0);
        let i=self.seats.iter().position(|&s|s==seat).or_else(||self.seats.iter().position(|&s|s==0))
            .expect("guild contributions bounded by live roster");
        self.seats[i]=seat;
        let next=(u32::from(self.xp[i]).saturating_add(xp).min(XP_CAP)) as u16;
        let changed=self.xp[i]!=next;
        self.xp[i]=next;changed
    }
    fn retain(&mut self,seats:&[u32]) {
        for i in 0..CAP {
            if self.seats[i]!=0&&!seats.contains(&self.seats[i]) {
                self.seats[i]=0;self.xp[i]=0;
            }
        }
    }
}
const _:()=assert!(XP_CAP<=u16::MAX as u32);
struct Guild{name:String,xp:u32,catches:u32,legends:u16,contributions:Contributions}
impl Guild{
    fn new(name:String)->Self{Self{name,xp:0,catches:0,legends:0,contributions:Contributions::default()}}
    fn qualifies(&self,t:&Tier)->bool{self.xp>=t.xp&&self.catches>=t.catches&&self.legends.count_ones()>=u32::from(t.legends)}
    fn rank(&self)->u8{rules().tiers.iter().take_while(|t|self.qualifies(t)).count() as u8}
    fn contribution(&self,seat:u32)->u32{self.contributions.get(seat)}
}
pub struct Book{roster:crate::party::Book,guilds:HashMap<u32,Guild>,serial:u64}
impl Default for Book{
    fn default()->Self{Self{roster:crate::party::Book::with_capacity(CAP),guilds:HashMap::new(),serial:0}}
}
type Change=Result<Vec<u32>,&'static str>;
#[derive(Clone,Copy)]
pub struct Participant<'a>{pub key:&'a str,pub role:u8,pub score:u32,pub licensed:bool}
pub fn valid_name(name:&str)->bool{
    (3..=24).contains(&name.len())&&name.trim()==name&&name.bytes().all(|b|b.is_ascii_alphanumeric()||b==b' '||b==b'-'||b==b'_')&&name.bytes().any(|b|b.is_ascii_alphanumeric())
}
fn legend_bit(id:u8)->u16{match id{17..=21=>1u16<<(id-17),50..=53=>1u16<<(id-45),_=>0}}
impl Book{
    pub fn identity(&self,key:&str)->Option<(u32,u32)>{self.roster.identity(key)}
    fn bump(&mut self){self.serial=self.serial.saturating_add(1);}
    fn result(&mut self,r:Change)->Change{if r.is_ok(){self.bump();}r}
    pub fn connect(&mut self,key:&str,id:u32)->Vec<u32>{let n=self.roster.connect(key,id);if !n.is_empty(){self.bump();}n}
    pub fn disconnect(&mut self,key:&str)->Vec<u32>{let n=self.roster.disconnect(key);if !n.is_empty(){self.bump();}n}
    pub fn create(&mut self,key:&str,id:u32,name:String,tick:u32)->Change{
        if !valid_name(&name){return Err("Use 3–24 letters, digits, spaces, hyphens or underscores.");}
        let n=self.roster.create(key,id,tick)?;
        let guild=self.roster.id(key).expect("new guild");
        self.guilds.insert(guild,Guild::new(name));self.bump();Ok(n)
    }
    pub fn invite(&mut self,key:&str,guild:u32,revision:u32,target:&str,target_id:u32,from:u32,tick:u32)->Change{
        let r=self.roster.invite(key,guild,revision,target,target_id,from,tick);self.result(r)
    }
    pub fn inviter(&self,key:&str,guild:u32,nonce:u32)->Option<u32>{self.roster.inviter(key,guild,nonce)}
    pub fn answer(&mut self,key:&str,id:u32,guild:u32,nonce:u32,accept:bool,tick:u32)->Change{
        let r=self.roster.answer(key,id,guild,nonce,accept,tick);self.result(r)
    }
    pub fn manage(&mut self,key:&str,guild:u32,revision:u32,op:Manage,seat:Option<u32>)->Change{
        let n=self.roster.manage(key,guild,revision,op,seat)?;
        if let Some(seats)=self.roster.seats(guild){
            self.guilds.get_mut(&guild).expect("guild record").contributions.retain(&seats);
        }else{self.guilds.remove(&guild);}
        self.bump();Ok(n)
    }
    // Only the original cast's unchanged membership revision can qualify.
    // All 2–5 surviving anglers must belong to that guild and contribute
    // at least 5%; no rival, departure or snapped helper is accepted.
    pub fn credit(&mut self,ticket:(u32,u32),species:u8,weight:u32,owner_won:bool,departed:bool,members:&[Participant<'_>])->bool{
        if !owner_won||departed||!(2..=crate::party::CAP).contains(&members.len())||weight==0||weight>1_000_000||crate::species::definition(species).is_none(){return false;}
        let total=members.iter().map(|m|u64::from(m.score)).sum::<u64>();
        if members[0].role!=1||members[0].score<=10||total==0{return false;}
        let mut seats=[0u32;crate::party::CAP];
        for(i,m)in members.iter().enumerate(){
            if !m.licensed||i>0&&m.role!=2||u64::from(m.score)*20<total||self.identity(m.key)!=Some(ticket){return false;}
            let Some(seat)=self.roster.seat(m.key)else{return false;};
            if seats[..i].contains(&seat){return false;}
            seats[i]=seat;
        }
        let Some(g)=self.guilds.get_mut(&ticket.0)else{return false;};
        let bit=legend_bit(species);
        let xp=5+(weight/1000).min(35)+if bit!=0{30}else{0};
        let before=(g.xp,g.catches,g.legends);
        g.xp=g.xp.saturating_add(xp).min(XP_CAP);
        g.catches=g.catches.saturating_add(1).min(CATCH_CAP);g.legends|=bit;
        let mut changed=before!=(g.xp,g.catches,g.legends);
        for &seat in &seats[..members.len()]{
            changed|=g.contributions.add(seat,xp);
        }
        if changed{self.bump();}true
    }
    pub fn claim(&mut self,key:&str,guild:u32,revision:u32,tier:u8,licensed:bool,account:&mut Account,cash:&mut u64,materials:&mut u32)->Result<(),&'static str>{
        if !licensed{return Err("Earn your skiff license first.");}
        let t=tier.checked_sub(1).and_then(|i|rules().tiers.get(i as usize)).ok_or("Unknown guild milestone.")?;
        if self.identity(key)!=Some((guild,revision)){return Err("Guild roster changed. Refresh first.");}
        let g=self.guilds.get(&guild).ok_or("Guild no longer exists.")?;
        let bit=1u8<<(tier-1);
        if account.claimed&bit!=0{return Err("This account already claimed that guild milestone.");}
        if g.rank()<tier||g.contribution(self.roster.seat(key).unwrap())<t.contribution{return Err("Complete the guild milestone and your personal contribution first.");}
        let coins=cash.checked_add(t.coins).ok_or("Coin balance is full.")?;
        let stock=materials.checked_add(t.materials).ok_or("Material stock is full.")?;
        *cash=coins;*materials=stock;account.claimed|=bit;self.bump();Ok(())
    }
    pub fn view(&self,key:&str,account:&Account,licensed:bool,request:Option<u32>,message:Option<&str>)->Value{
        let message=message.map(|m|m.replace("party","guild").replace("Party","Guild"));
        let mut v=self.roster.view(key,request,message.as_deref());
        let id=self.roster.id(key).unwrap_or(0);
        let g=self.guilds.get(&id);
        let contribution=g.and_then(|g|self.roster.seat(key).map(|seat|g.contribution(seat))).unwrap_or(0);
        let progress=g.map(|g|[g.xp,g.catches,g.legends.count_ones(),contribution]).unwrap_or([0;4]);
        v["type"]=json!("guild_state");v["serial"]=json!(self.serial);v["guild"]=json!(id);
        v.as_object_mut().unwrap().remove("party");
        v["name"]=json!(g.map(|g|g.name.as_str()).unwrap_or(""));v["rank"]=json!(g.map_or(0,Guild::rank));
        v["progress"]=json!(progress);v["claimed"]=json!(account.claimed);v["licensed"]=json!(licensed);
        // Reuse the bounded roster wire format without ever exposing tokens.
        if let Some(incoming)=v["incoming"].as_object_mut(){
            if let Some(id)=incoming.remove("party").and_then(|v|v.as_u64()){
                incoming.insert("guild".into(),json!(id));
                incoming.insert("name".into(),json!(self.guilds.get(&(id as u32)).map(|g|g.name.as_str()).unwrap_or("")));
            }
        }
        v
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn fixed_contributions_keep_exact_seats_and_reset_removed_slots() {
        let mut c=Contributions::default();
        for seat in 1..=CAP as u32 {assert!(c.add(seat,seat*11));}
        assert_eq!(c.get(0),0);assert_eq!(c.get(999),0);
        c.retain(&[1,3,5,7]);
        for seat in [2,4,6,8]{assert_eq!(c.get(seat),0);}
        for seat in [100,200,300,u32::MAX] {
            assert!(c.add(seat,u32::MAX));assert_eq!(c.get(seat),XP_CAP);
            assert!(!c.add(seat,1));
        }
        assert_eq!(c.get(3),33);
    }
    fn member(key:&str,role:u8,score:u32)->Participant<'_>{Participant{key,role,score,licensed:true}}
    fn pair(b:&mut Book){b.create("private-a",1,"Tide Crew".into(),0).unwrap();b.invite("private-a",1,1,"private-b",2,1,1).unwrap();b.answer("private-b",2,1,1,true,2).unwrap();}
    #[test]
    fn guild_membership_is_separate_bounded_and_revision_safe(){
        let mut b=Book::default();assert!(b.create("private-a",1,"<script>".into(),0).is_err());pair(&mut b);
        for i in 3..=8{
            let key=format!("private-{i}");
            b.invite("private-a",1,i-1,&key,i,1,i*100).unwrap();
            b.answer(&key,i,1,i-1,true,i*100+1).unwrap();
        }
        assert!(b.invite("private-a",1,8,"private-nine",9,1,1000).is_err());
        assert!(b.manage("private-b",1,8,Manage::Kick,Some(1)).is_err());
        assert!(b.manage("private-a",1,7,Manage::Kick,Some(2)).is_err());
        let a=Account::default();let v=b.view("private-a",&a,true,None,None);
        assert_eq!(v["members"].as_array().unwrap().len(),8);assert!(!v.to_string().contains("private-"));assert!(serde_json::to_vec(&v).unwrap().len()<1000);
        b.disconnect("private-b");b.connect("private-b",22);
        b.manage("private-a",1,8,Manage::Transfer,Some(2)).unwrap();
        b.manage("private-b",1,9,Manage::Kick,Some(1)).unwrap();
        assert!(b.identity("private-a").is_none());
        b.manage("private-b",1,10,Manage::Disband,None).unwrap();assert!(b.guilds.is_empty());
    }
    #[test]
    fn crew_proof_and_account_rewards_resist_hopping_and_replays(){
        let mut b=Book::default();pair(&mut b);
        let a=member("private-a",1,95);let helper=member("private-b",2,5);
        for members in [vec![a],vec![a,Participant{role:3,..helper}],vec![a,Participant{score:4,..helper}],vec![a,Participant{key:"private-a",..helper}],vec![a,Participant{licensed:false,..helper}]]{
            assert!(!b.credit((1,2),18,10_000,true,false,&members));
        }
        assert!(!b.credit((1,1),18,10_000,true,false,&[a,helper]));
        assert!(!b.credit((1,2),18,10_000,false,false,&[a,helper]));
        assert!(!b.credit((1,2),18,10_000,true,true,&[a,helper]));
        assert_eq!(b.guilds[&1].xp,0);
        for _ in 0..5{assert!(b.credit((1,2),18,10_000,true,false,&[a,helper]));}
        assert_eq!((b.guilds[&1].xp,b.guilds[&1].catches,b.guilds[&1].rank()),(225,5,1));
        let mut account=Account::default();let(mut cash,mut mats)=(0,0);
        assert!(b.claim("private-a",1,1,1,true,&mut account,&mut cash,&mut mats).is_err());
        assert!(b.claim("private-a",1,2,1,false,&mut account,&mut cash,&mut mats).is_err());
        let mut full=u32::MAX;assert!(b.claim("private-a",1,2,1,true,&mut account,&mut cash,&mut full).is_err());assert_eq!((cash,account.claimed),(0,0));
        b.claim("private-a",1,2,1,true,&mut account,&mut cash,&mut mats).unwrap();
        assert!(b.claim("private-a",1,2,1,true,&mut account,&mut cash,&mut mats).is_err());
        for i in 0..40{assert!(b.credit((1,2),[18,19,20,21,50][i%5],100_000,true,false,&[a,helper]));}
        assert_eq!(b.guilds[&1].rank(),3);assert_eq!(b.guilds[&1].xp,1500);assert_eq!(b.guilds[&1].catches,40);
        b.claim("private-a",1,2,2,true,&mut account,&mut cash,&mut mats).unwrap();
        b.claim("private-a",1,2,3,true,&mut account,&mut cash,&mut mats).unwrap();
        assert_eq!((cash,mats,account.claimed),(1900,47,7));
        b.manage("private-a",1,2,Manage::Leave,None).unwrap();
        assert!(!b.credit((1,2),18,10000,true,false,&[a,helper]));
        b.invite("private-b",1,3,"private-a",1,2,200).unwrap();
        b.answer("private-a",1,1,2,true,201).unwrap();
        assert_eq!(b.view("private-a",&account,true,None,None)["progress"][3],0);
        assert!(b.claim("private-a",1,4,1,true,&mut account,&mut cash,&mut mats).is_err());
    }
}
