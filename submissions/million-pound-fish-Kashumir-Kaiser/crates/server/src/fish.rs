//! Event-driven fishing. Only active rounds have deadlines; commissions settle on claim.
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    io::Read,
};
use tide::rng::SplitMix64;
use crate::cold_account::{Cold,with_materialized};

#[derive(Clone, Copy)]
pub struct Place {
    pub x: f32,
    pub y: f32,
    pub layer: u8,
    pub still: bool,
}
impl Place {
    fn near(self, other: Self) -> bool {
        self.layer == other.layer && (self.x - other.x).hypot(self.y - other.y) <= 40.
    }
    fn village_head(self) -> bool {
        self.layer == 0 && crate::harbor::head(self.x,self.y)
    }
    fn shop(self) -> bool {
        (self.layer == 3 && crate::harbor::central_shop(self.x,self.y)) ||
            (self.layer == 0 && crate::harbor::market(self.x,self.y))
    }
    pub fn port(self) -> Option<u8> {
        crate::harbor::port_at(self.x,self.y,self.layer)
    }
    pub(crate) fn trap_spot(self) -> bool {
        self.still && (self.layer == 1 || self.dock())
    }
    fn dock(self) -> bool {
        if self.layer==3 {return crate::harbor::central_fishing_spot(self.x,self.y);}
        self.layer==0&&crate::harbor::fishing_spot(self.x,self.y)
    }
}

#[derive(Clone,Copy,Debug,Default,PartialEq,Eq,Deserialize,serde::Serialize)]
#[serde(rename_all="snake_case")]
pub enum Access{
    #[default] Public,
    Competitive,
    Private,
}
const MAX_DEPARTED:usize=16;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Action {
    Resume { token: Option<String> },
    Cast,
    CastBoss { boss:u8 },
    CastAscended { boss:u8, mode:Access },
    CastRoamer { species:u8, window:u32 },
    CastAccess { mode:Access, boss:Option<u8>, species:Option<u8>, window:Option<u32> },
    Invite { target: u32 },
    DeclineHelper { owner:u32, line:u64 },
    SafetyBoard { request:u32 },
    SafetySet { revision:u32, invites:bool, local_chat:bool, request:u32 },
    SafetyIgnore { revision:u32,target:u32,request:u32,#[serde(skip_deserializing)] name:String },
    SafetyUnignore { revision:u32,slot:u32,request:u32 },
    Chat { channel:crate::chat::Channel, party:Option<u32>, request:u32, text:String },
    DuelBoard { request:u32 },
    DuelInvite { target:u32, request:u32 },
    DuelAnswer { target:u32, nonce:u32, accept:bool, request:u32 },
    GuildBoard { request:u32 },
    GuildCreate { name:String, request:u32 },
    GuildInvite { guild:u32, revision:u32, target:u32, request:u32 },
    GuildAnswer { guild:u32, nonce:u32, accept:bool, request:u32 },
    GuildManage { guild:u32, revision:u32, operation:crate::party::Manage, seat:Option<u32>, request:u32 },
    GuildClaim { guild:u32, revision:u32, tier:u8, request:u32 },
    PartyBoard { request:u32 },
    PartyCreate { request:u32 },
    PartyInvite { party:u32, revision:u32, target:u32, request:u32 },
    PartyAnswer { party:u32, nonce:u32, accept:bool, request:u32 },
    PartyManage { party:u32, revision:u32, operation:crate::party::Manage, seat:Option<u32>, request:u32 },
    Join { target: u32 },
    InspectLine { target:u32, request:u32 },
    JoinAccess { target:u32, line:u64, role:u8 },
    Leave,
    Check { round: u64, log: Vec<[u16; 2]> },
    Travel { destination: u8, order: u32 },
    FinishTravel { order: u32, cancel: bool },
    FirstFish { turn_in: bool },
    MasterQuest { quest:u8, cycle:u32, turn_in:bool },
    LegendaryBoard { guest:u8, request:u32 },
    LegendaryTrial { guest:u8, state:u8, claim:bool, request:u32 },
    CrownClaim,
    PrestigeBoard { request:u32 },
    PrestigeStart { generation:u8, request:u32 },
    PrestigeClaim { generation:u8, request:u32 },
    ClaimMasteryCollection { collection:u8, request:u32 },
    BuySupplies { order:u32 },
    Bag { page: usize },
    Breakthrough { rank: u8 },
    SetBuild { revision:u32, attributes:[u8;5] },
    SetStance { revision:u32, school:u8 },
    MarketBag { page: usize, request: u32 },
    VillageBoard { region:u8, request:u32 },
    StarterBoard { village:u8, request:u32 },
    StarterDelivery { village:u8, window:u32, introduction:bool, revision:u32, supply_revision:Option<u32>, index:usize },
    TradeBoard { request:u32 },
    TradeCreel { page:usize, request:u32 },
    TradeInvite { target:u32, request:u32 },
    TradeAnswer { target:u32, trade:u32, revision:u32, accept:bool, request:u32 },
    TradeOffer { target:u32, trade:u32, revision:u32, coins:u32, materials:u32, fish:Option<crate::trade::Selection>, request:u32 },
    TradeConfirm { target:u32, trade:u32, revision:u32, request:u32 },
    TradeCancel { target:u32, trade:u32, request:u32 },
    ContractBoard { request:u32 },
    ContractPublish { party:u32, revision:u32, previous:u32, contract:u8, request:u32 },
    ContractSign { party:u32, revision:u32, nonce:u32, accept:bool, request:u32 },
    ContractClaim { contract:u8, request:u32 },
    RankingBoard { category:crate::ranking::Category, request:u32 },
    RankingEnroll { season:u32, category:crate::ranking::Category, request:u32, #[serde(skip_deserializing)] name:String },
    TournamentBoard { region:u8, request:u32 },
    TournamentEntry { region:u8, window:u32, claim:bool, request:u32 },
    FestivalBoard { region:u8, request:u32 },
    FestivalActivity { region:u8, window:u32, claim:bool, request:u32 },
    FestivalDeal { region:u8, window:u32, revision:u32, request:u32 },
    AssociationBoard { region:u8, request:u32 },
    TavernBoard { inn:u8, request:u32 },
    SpecialistWork { site:u8, service:crate::specialist::Service, target:u8, revision:u32, request:u32 },
    BuyChart { inn:u8, request:u32 },
    BuyInnMeal { inn:u8, window:u32, revision:u32, request:u32 },
    InnFavor { inn:u8, stage:u8, revision:u32, action:crate::tavern::FavorAction, request:u32 },
    JoinAssociation { region:u8, request:u32 },
    ClaimAssociation { region:u8, kind:u8, window:u32, request:u32 },
    RivalChallenge { region:u8, window:u32, claim:bool, request:u32 },
    ExchangeAssociation { region:u8, pack:u8, revision:u32, request:u32 },
    DeliverVillage { offer:u8, window:u32, revision:u32, index:usize },
    AtlasRecords { region:u8, request:u32 },
    CareerBoard { request:u32 },
    CareerClaim { achievement:u8, request:u32 },
    CareerEquip { title:u8, revision:u32, request:u32 },
    VoyageBoard { request:u32 },
    VoyageClaim { slot:u8, window:u32, request:u32 },
    ClaimCollection { collection:u8, request:u32, region:u8 },
    Sell { revision: u32, index: usize },
    MarketSale { revision:u32, index:usize, window:u32 },
    MarketBundle { revision:u32, window:u32 },
    PackShrimp { revision:u32, #[serde(skip_deserializing)] haul:Option<(u32,u8)> },
    Harvest { revision: u32, index: usize },
    Craft { part: String },
    Forge { fitting:u8 },
    EquipFitting { fitting:u8 },
    ForgeComponent { component:u8, revision:u32 },
    RefineComponent { component:u8, revision:u32 },
    EquipComponent { slot:u8, component:u8, revision:u32 },
    BuySkiffItem { item:u8, revision:u32 },
    EquipSkiffItem { slot:u8, item:u8, revision:u32 },
    BuySupply { item:u8, quantity:u8, revision:u32 },
    CraftSpirit { recipe:u8, revision:u32, target_revision:u32 },
    SelectBait { item:u8, revision:u32 },
    Recover { item:u8, revision:u32, round:u64 },
    EquipSkill { slot:u8, skill:u8 },
    UseSkill { round:u64, skill:u8 },
    Tactic { round:u64, tactic:crate::combat::Tactic },
    Claim,
    #[cfg(feature="devtools")]
    DevPreset { preset:crate::dev::Preset },
    #[cfg(feature="devtools")]
    DevJump { destination:u8 },
    #[cfg(feature="devtools")]
    DevSpeed { multiplier:u8 },
}
pub fn command(bytes: &[u8]) -> Option<Action> {
    serde_json::from_slice(bytes).ok()
}
impl Action {
    pub fn target(&self) -> Option<u32> {
        match self {
            Self::Invite { target } | Self::Join { target } | Self::PartyInvite { target,.. } | Self::GuildInvite { target,.. } | Self::DuelInvite { target,.. } | Self::DuelAnswer { target,.. } | Self::TradeInvite { target,.. } | Self::TradeAnswer { target,.. } | Self::TradeOffer { target,.. } | Self::TradeConfirm { target,.. } | Self::SafetyIgnore { target,.. } => Some(*target),
            _ => None,
        }
    }
}

#[derive(Default, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum FirstFish {
    #[default]
    Available,
    Active,
    Ready,
    Complete,
}

#[derive(Default)]
struct Gear {
    cash: u64,
    material: u32,
    blank: u8,
    line: u8,
    // Keep weight and value at the first two wire positions for older clients.
    bag: Vec<(u32, u32, u8)>,
    // Changes on every catch, trade and dev reset; stale positional requests cannot spend another fish.
    bag_revision: u32,
    progression: crate::progression::Record,
    crown:crate::progression::Crown,
    mastery_collections:crate::mastery_collections::Book,
    species_seen:u32,
    ecology_seen:u32,
    field_seen:u8,
    secret_grounds:u8,
    regional_parts:[u32;4],
    blueprints:u8,
    fittings:crate::equipment::Loadout,
    tackle:crate::tackle::Loadout,
    supplies:crate::supplies::Stock,
    spirit:crate::spirit::Stock,
    records:crate::records::Book,
    career:crate::career::Book,
    prestige:crate::prestige::Book,
    guild_account:Cold<crate::guild::Account>,
    voyages:crate::voyages::Book,
    village:crate::village::Book,
    association:crate::association::Book,
    tavern:Cold<crate::tavern::Book>,
    legendary:crate::legendary::Book,
    festivals:crate::festival::Book,
    starter:Cold<crate::starter_economy::Book>,
    chat:Cold<crate::chat::Rate>,
    duel:Cold<crate::duel::Record>,
    ranking_career:crate::ranking::Career,
    ranking_read:Option<u32>,
    contracts:Cold<crate::crew_contract::Book>,
    trade_rate:Cold<crate::trade::Rate>,
    safety:Cold<crate::social_safety::Safety>,
    skiff:crate::skiff::Rig,
    skill_loadout:crate::skills::Loadout,
    bosses:crate::bosses::Record,
    supply_orders:u32,
    landed: bool,
    first_fish: FirstFish,
    master_quests: crate::quest::Book,
    craft: Option<(bool, u32)>,
    check_order: [u8; 4],
    check_cursor: usize,
    last_check: Option<u8>,
    ferry_order:u32,
    ferry_ticket:Option<u8>,
}
struct Member {
    id: u32,
    role: u8,
    score: u32,
    answer: Option<(u16, u16)>,
    breaks: u8,
    misses:u8,
    guard_used:bool,
    // One credit per actually applied technique in each completed catch.
    applied_skills:u32,
    contract_phases:u8,
    skills:crate::skills::Encounter,
    combat:crate::combat::Line,
    recovery:crate::supplies::Uses,
}
// Both storage modes expose exactly the same admitted member order.
// Solo lines avoid a heap allocation in inline mode. Promote on the
// first join; retain the crew vector through subsequent rounds/leaves.
fn inline_members()->bool {
    static ON:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
    *ON.get_or_init(||match std::env::var("TIDE_FISH_MEMBERS").as_deref().unwrap_or("vec") {
        "vec"=>false,"inline"=>true,
        v=>panic!("unknown TIDE_FISH_MEMBERS={v}; use vec or inline"),
    })
}
enum Members {
    Solo(Member),
    Heap(Vec<Member>),
}
impl Members {
    fn solo(member:Member,inline:bool)->Self {
        if inline{Self::Solo(member)}else{Self::Heap(vec![member])}
    }
    fn push(&mut self,member:Member) {
        if let Self::Heap(rows)=self {rows.push(member);return;}
        let Self::Solo(owner)=std::mem::replace(self,Self::Heap(Vec::new())) else {unreachable!()};
        let mut rows=Vec::with_capacity(5);
        rows.push(owner);rows.push(member);*self=Self::Heap(rows);
    }
    fn retain(&mut self,mut keep:impl FnMut(&Member)->bool) {
        match self {
            Self::Solo(m)=>{if !keep(m){*self=Self::Heap(Vec::new());}}
            Self::Heap(rows)=>rows.retain(keep),
        }
    }
}
impl FromIterator<Member> for Members {
    fn from_iter<I:IntoIterator<Item=Member>>(rows:I)->Self {
        let mut rows=rows.into_iter();
        if !inline_members(){return Self::Heap(rows.collect());}
        let Some(first)=rows.next()else{return Self::Heap(Vec::new());};
        let mut result=Self::Solo(first);
        for m in rows{result.push(m);}
        result
    }
}
impl std::ops::Deref for Members {
    type Target=[Member];
    #[inline]
    fn deref(&self)->&[Member] {
        match self{Self::Solo(m)=>std::slice::from_ref(m),Self::Heap(rows)=>rows}
    }
}
impl std::ops::DerefMut for Members {
    #[inline]
    fn deref_mut(&mut self)->&mut[Member] {
        match self{Self::Solo(m)=>std::slice::from_mut(m),Self::Heap(rows)=>rows}
    }
}
impl<'a> IntoIterator for &'a Members {
    type Item=&'a Member;
    type IntoIter=std::slice::Iter<'a,Member>;
    fn into_iter(self)->Self::IntoIter{self.iter()}
}
impl<'a> IntoIterator for &'a mut Members {
    type Item=&'a mut Member;
    type IntoIter=std::slice::IterMut<'a,Member>;
    fn into_iter(self)->Self::IntoIter{self.iter_mut()}
}

// Account rows are append-only and never reclaimed or reused during
// this server session. SessionKey.slot therefore identifies exactly
// the same persistent account as its token, even after a reconnect.
// Store only the slot in compact mode, not a cloned token allocation.
enum DepartedAccounts {
    Tokens(HashSet<String>),
    Slots(Vec<usize>),
}
impl DepartedAccounts {
    fn new(slots:bool)->Self {
        if slots{Self::Slots(Vec::new())}else{Self::Tokens(HashSet::new())}
    }
    fn len(&self)->usize {
        match self{Self::Tokens(s)=>s.len(),Self::Slots(s)=>s.len()}
    }
    fn is_empty(&self)->bool{self.len()==0}
    fn contains(&self,sessions:&Sessions,id:u32)->bool {
        match self {
            Self::Tokens(s)=>sessions.get(&id).is_some_and(|token|s.contains(token)),
            Self::Slots(s)=>sessions.get_slot(&id).is_some_and(|slot|s.contains(&slot)),
        }
    }
    fn insert(&mut self,sessions:&Sessions,id:u32) {
        match self {
            Self::Tokens(s)=>{s.insert(sessions[&id].clone());}
            Self::Slots(s)=>{
                let slot=sessions.slot(&id);
                if !s.contains(&slot){s.push(slot);}
            }
        }
    }
}
impl Default for DepartedAccounts {
    fn default()->Self {
        static SLOTS:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
        Self::new(*SLOTS.get_or_init(||match std::env::var("TIDE_FISH_DEPARTED").as_deref().unwrap_or("tokens") {
            "tokens"=>false,"slots"=>true,
            v=>panic!("unknown TIDE_FISH_DEPARTED={v}; use tokens or slots"),
        }))
    }
}

// Small participant snapshots are consumed synchronously by crew,
// contract, guild and ranking rules. Only the initialized prefix is
// exposed, and every original member is mapped exactly once.
fn stack_crew_rows()->bool {
    static ON:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
    *ON.get_or_init(||match std::env::var("TIDE_FISH_CREW_SCRATCH").as_deref().unwrap_or("vec") {
        "vec"=>false,"stack"=>true,
        v=>panic!("unknown TIDE_FISH_CREW_SCRATCH={v}; use vec or stack"),
    })
}
enum CrewRows<T:Copy> {
    Heap(Vec<T>),
    Stack{rows:[T;5],len:usize},
}
impl<T:Copy> CrewRows<T> {
    fn build(members:&[Member],stack:bool,map:impl FnMut(&Member)->T)->Self {
        let mut iter=members.iter().map(map);
        if !stack||members.is_empty()||members.len()>5{return Self::Heap(iter.collect());}
        let first=iter.next().expect("nonempty crew");
        let mut rows=[first;5];
        for (slot,value) in rows[1..].iter_mut().zip(iter){*slot=value;}
        Self::Stack{rows,len:members.len()}
    }
}
impl<T:Copy> std::ops::Deref for CrewRows<T> {
    type Target=[T];
    fn deref(&self)->&[T] {
        match self{Self::Heap(rows)=>rows,Self::Stack{rows,len}=>&rows[..*len]}
    }
}

// An admitted owner plus at most four reservations fits in four
// pairs. Keep the full map semantics even for hypothetical wider input:
// promote rather than introducing another gameplay/storage limit.
fn inline_invites()->bool {
    static INLINE:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
    *INLINE.get_or_init(||match std::env::var("TIDE_FISH_INVITES").as_deref().unwrap_or("hash") {
        "hash"=>false,"inline"=>true,
        v=>panic!("unknown TIDE_FISH_INVITES={v}; use hash or inline"),
    })
}
enum Invitations {
    Hash(HashMap<u32,u32>),
    Inline{rows:[(u32,u32);4],len:usize},
}
impl Default for Invitations {
    fn default()->Self{Self::new(inline_invites())}
}
impl Invitations {
    fn new(inline:bool)->Self {
        if inline{Self::Inline{rows:[(0,0);4],len:0}}else{Self::Hash(HashMap::new())}
    }
    fn len(&self)->usize {
        match self{Self::Hash(m)=>m.len(),Self::Inline{len,..}=>*len}
    }
    fn is_empty(&self)->bool{self.len()==0}
    fn get(&self,key:&u32)->Option<&u32> {
        match self {
            Self::Hash(m)=>m.get(key),
            Self::Inline{rows,len}=>rows[..*len].iter().find(|r|r.0==*key).map(|r|&r.1),
        }
    }
    fn contains_key(&self,key:&u32)->bool{self.get(key).is_some()}
    fn insert(&mut self,key:u32,value:u32)->Option<u32> {
        match self {
            Self::Hash(m)=>m.insert(key,value),
            Self::Inline{rows,len}=>{
                if let Some(row)=rows[..*len].iter_mut().find(|r|r.0==key){
                    return Some(std::mem::replace(&mut row.1,value));
                }
                if *len<rows.len(){
                    rows[*len]=(key,value);*len+=1;return None;
                }
                let mut m=HashMap::with_capacity(*len+1);
                m.extend(rows[..*len].iter().copied());
                m.insert(key,value);*self=Self::Hash(m);None
            }
        }
    }
    fn remove(&mut self,key:&u32)->Option<u32> {
        match self {
            Self::Hash(m)=>m.remove(key),
            Self::Inline{rows,len}=>{
                let i=rows[..*len].iter().position(|r|r.0==*key)?;
                let value=rows[i].1;
                rows.copy_within(i+1..*len,i);*len-=1;Some(value)
            }
        }
    }
    fn retain(&mut self,mut keep:impl FnMut(&u32,&mut u32)->bool) {
        match self {
            Self::Hash(m)=>m.retain(keep),
            Self::Inline{rows,len}=>{
                let mut write=0;
                for read in 0..*len {
                    let (key,mut value)=rows[read];
                    if keep(&key,&mut value){rows[write]=(key,value);write+=1;}
                }
                *len=write;
            }
        }
    }
    fn iter(&self)->impl Iterator<Item=(&u32,&u32)> {
        let (map,rows):(Option<&HashMap<u32,u32>>,&[(u32,u32)])=match self {
            Self::Hash(m)=>(Some(m),&[]),
            Self::Inline{rows,len}=>(None,&rows[..*len]),
        };
        map.into_iter().flat_map(|m|m.iter()).chain(rows.iter().map(|(k,v)|(k,v)))
    }
    fn keys(&self)->impl Iterator<Item=&u32>{self.iter().map(|(k,_)|k)}
    fn values(&self)->impl Iterator<Item=&u32>{self.iter().map(|(_,v)|v)}
}
#[cfg(test)]
impl std::ops::Index<&u32> for Invitations {
    type Output=u32;
    fn index(&self,key:&u32)->&u32{self.get(key).expect("invitation")}
}

// A recipient can have any number of distinct inviting owners. The
// common singleton needs no second hash allocation. Promote when a
// second distinct owner arrives; equality is set equality, not order.
#[derive(Debug)]
enum InviteOwners {
    One(Option<u32>),
    Hash(HashSet<u32>),
}
impl Default for InviteOwners {
    fn default()->Self{Self::new(inline_invites())}
}
impl InviteOwners {
    fn new(inline:bool)->Self {
        if inline{Self::One(None)}else{Self::Hash(HashSet::new())}
    }
    fn len(&self)->usize {
        match self{Self::One(id)=>usize::from(id.is_some()),Self::Hash(m)=>m.len()}
    }
    fn is_empty(&self)->bool{self.len()==0}
    fn contains(&self,id:&u32)->bool {
        match self{Self::One(one)=>one.as_ref()==Some(id),Self::Hash(m)=>m.contains(id)}
    }
    fn insert(&mut self,id:u32)->bool {
        match self {
            Self::Hash(m)=>m.insert(id),
            Self::One(None)=>{*self=Self::One(Some(id));true}
            Self::One(Some(old)) if *old==id=>false,
            Self::One(Some(old))=>{
                let m=HashSet::from([*old,id]);*self=Self::Hash(m);true
            }
        }
    }
    fn remove(&mut self,id:&u32)->bool {
        match self {
            Self::Hash(m)=>m.remove(id),
            Self::One(one)=>{
                if one.as_ref()==Some(id){*one=None;true}else{false}
            }
        }
    }
    fn into_owners(self)->impl Iterator<Item=u32> {
        let (one,m)=match self {
            Self::One(one)=>(one,None),
            Self::Hash(m)=>(None,Some(m)),
        };
        one.into_iter().chain(m.into_iter().flatten())
    }
}
impl PartialEq for InviteOwners {
    fn eq(&self,other:&Self)->bool {
        if self.len()!=other.len(){return false;}
        match self {
            Self::One(one)=>one.as_ref().map_or(true,|id|other.contains(id)),
            Self::Hash(m)=>m.iter().all(|id|other.contains(id)),
        }
    }
}
impl Eq for InviteOwners {}

struct Fight {
    owner: u32,
    line:u64,
    cast_tick:u32,
    access:Access,
    duel:bool,
    tournament:Option<crate::tournament::Run>,
    ranking:Option<crate::ranking::Ticket>,
    contract:Option<crate::crew_contract::Run>,
    // Solo expedition proof: Some only when the owner accepted mastery before casting.
    mastery_phases:Option<u8>,
    ascended:bool,
    party:Option<u32>,
    guild:Option<(u32,u32)>,
    prestige:Option<u8>,
    place: Place,
    members: Members,
    invites: Invitations,
    departed: DepartedAccounts,
    weight: u32,
    value: u32,
    species:u8,
    region:Option<u8>,
    roamer_window:Option<u32>,
    remaining: u32,
    phase_max:u32,
    combat:Option<crate::combat::Profile>,
    combat_turn:u32,
    attack:crate::combat::Attack,
    round: u64,
    seed: u16,
    kind: u8,
    start: u32,
    end: u32,
    phase: u8,
}
// Layer-specific 64-unit bins: any neighbor within 40 units is in the
// 3x3 stencil. Retain the original hypot predicate at the boundary.
type CastCell = (u8, i32, i32);
#[derive(Default)]
struct CastIndex {
    cells: HashMap<CastCell, Vec<(u32, Place)>>,
}
impl CastIndex {
    #[inline]
    fn key(p: Place) -> CastCell {
        (p.layer, (p.x / 64.).floor() as i32, (p.y / 64.).floor() as i32)
    }
    fn occupied(&self, p: Place) -> bool {
        let (layer, x, y) = Self::key(p);
        for dy in -1..=1 {
            for dx in -1..=1 {
                if let Some(bin) = self.cells.get(&(layer, x + dx, y + dy)) {
                    if bin.iter().any(|&(_, other)| p.near(other)) { return true; }
                }
            }
        }
        false
    }
    fn insert(&mut self, owner: u32, p: Place) {
        self.cells.entry(Self::key(p)).or_default().push((owner, p));
    }
    fn remove(&mut self, owner: u32, p: Place) {
        let key = Self::key(p);
        if let Some(bin) = self.cells.get_mut(&key) {
            if let Some(i) = bin.iter().position(|&(id, _)| id == owner) {
                bin.swap_remove(i);
            } else { debug_assert!(false, "missing indexed cast"); }
            if bin.is_empty() { self.cells.remove(&key); }
        } else { debug_assert!(false, "missing indexed cast bin"); }
    }
}

// At most five members. Equal durations retain original join order.
fn rank_members(members: &[Member]) -> [usize; 5] {
    let mut ranks = [0, 1, 2, 3, 4];
    for i in 1..members.len() {
        let index = ranks[i];
        let time = members[index].answer.map_or(u16::MAX, |a| a.0);
        let mut j = i;
        while j > 0 && members[ranks[j - 1]].answer.map_or(u16::MAX, |a| a.0) > time {
            ranks[j] = ranks[j - 1];
            j -= 1;
        }
        ranks[j] = index;
    }
    ranks
}

// All u8 species have a direct counter, including test-fixture species.
// Counts, cast bins and reverse invitations are maintained only across
// externally visible encounter lifetime changes, not temporary round takes.
struct ActiveSpecies([usize; 256]);
impl Default for ActiveSpecies {
    fn default() -> Self { Self([0; 256]) }
}
impl ActiveSpecies {
    #[inline] fn contains(&self, species: u8) -> bool { self.0[species as usize] != 0 }
    #[inline] fn insert(&mut self, species: u8) { self.0[species as usize] += 1; }
    #[inline] fn remove(&mut self, species: u8) { self.0[species as usize] -= 1; }
}

type ReverseInvites = HashMap<u32, InviteOwners>;
fn unindex_invite(reverse: &mut ReverseInvites, target: u32, owner: u32) {
    if let Some(owners) = reverse.get_mut(&target) {
        owners.remove(&owner);
        if owners.is_empty() { reverse.remove(&target); }
    }
}
fn prune_invites(reverse: &mut ReverseInvites, f: &mut Fight, tick: u32) {
    let owner = f.owner;
    f.invites.retain(|&target, end| {
        if tick < *end { true } else { unindex_invite(reverse,target,owner); false }
    });
}

// Emit directly into a reliable extension frame. Preserve the existing
// JSON schema, including absent optional fight fields versus explicit nulls.
fn encode_fish_frame(mut bytes:Vec<u8>,message:&impl serde::Serialize)->Vec<u8> {
    bytes.clear();
    let at=tide::proto::begin(&mut bytes,0xb1);
    serde_json::to_writer(&mut bytes,message).unwrap();
    tide::proto::end(&mut bytes,at);
    bytes
}
fn fish_frame(message:&impl serde::Serialize)->Vec<u8> {
    encode_fish_frame(Vec::with_capacity(128),message)
}

fn recycle_replies()->bool {
    static ENABLED:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
    *ENABLED.get_or_init(||match std::env::var("TIDE_FISH_RECYCLE").as_deref().unwrap_or("off") {
        "off"=>false,"on"=>true,
        v=>panic!("unknown TIDE_FISH_RECYCLE={v}; use off or on"),
    })
}
const FRAME_POOL_BUDGET:usize=512<<10;
const FRAME_POOL_COUNT:usize=256;
const MAX_FRAME_CAPACITY:usize=8192;
const MAX_REPLY_ROWS:usize=4096;

#[derive(Default,Debug)]
struct FramePool {
    buffers:Vec<Vec<u8>>,
    bytes:usize,
}
impl FramePool {
    fn give(&mut self,mut bytes:Vec<u8>) {
        let cap=bytes.capacity();
        if cap==0||cap>MAX_FRAME_CAPACITY||self.buffers.len()>=FRAME_POOL_COUNT
            ||cap>FRAME_POOL_BUDGET.saturating_sub(self.bytes){return;}
        bytes.clear();self.bytes+=cap;self.buffers.push(bytes);
    }
    fn take(&mut self)->Vec<u8> {
        if let Some(mut b)=self.buffers.pop() {
            self.bytes-=b.capacity();b.clear();b
        }else{Vec::with_capacity(128)}
    }
    fn merge(&mut self,mut other:Self) {
        for b in other.buffers.drain(..){self.give(b);}
    }
}

// Production holds only encoded bytes, not intermediate JSON object trees.
// Existing gameplay tests retain their Value-based assertions; typed messages
// are decoded from the identical production encoder before those assertions.
#[derive(Default, Debug)]
pub struct FishOut {
    pool:FramePool,
    frames: Vec<(u32, Vec<u8>)>,
    publisher:Option<(std::sync::mpsc::SyncSender<Reply>,u32,usize)>,
    #[cfg(test)]
    values: Vec<(u32, Value)>,
    #[cfg(test)]
    raw_frames: bool,
}
impl FishOut {
    fn encoded() -> Self {
        Self {
            #[cfg(test)]
            raw_frames: true,
            ..Self::default()
        }
    }
    #[cfg(test)]
    fn collect_values(&self) -> bool { self.publisher.is_none() && !self.raw_frames }

    fn encode(&mut self,message:&impl serde::Serialize)->Vec<u8> {
        if recycle_replies(){encode_fish_frame(self.pool.take(),message)}else{fish_frame(message)}
    }
    fn emit(&mut self,id:u32,message:impl serde::Serialize) {
        let bytes=self.encode(&message);
        self.emit_frame(id,bytes);
    }
    fn copy_frame(&mut self,id:u32,source:&[u8]) {
        let bytes=if recycle_replies() {
            let mut bytes=self.pool.take();bytes.extend_from_slice(source);bytes
        }else{source.to_vec()};
        self.emit_frame(id,bytes);
    }
    fn reclaim(&mut self,storage:&mut ReplyStorage) {
        self.pool.merge(std::mem::take(&mut storage.pool));
        if self.frames.is_empty()&&storage.frames.capacity()>self.frames.capacity() {
            std::mem::swap(&mut self.frames,&mut storage.frames);
        }
    }
    // One serialization per identical fanout. Retain the original frame for
    // the last recipient, including the common case of a single recipient.
    fn emit_shared(&mut self, recipients: impl IntoIterator<Item = u32>, message: &impl serde::Serialize) {
        let mut ids = recipients.into_iter();
        let Some(mut pending) = ids.next() else { return };
        let frame = self.encode(message);
        for id in ids {
            self.copy_frame(pending, &frame);
            pending = id;
        }
        self.emit_frame(pending, frame);
    }
    fn emit_frame(&mut self, id: u32, mut bytes: Vec<u8>) {
        // Direct gameplay fixtures inspect JSON. Worker tests exercise the
        // same channel, frame limits and ownership transfers as production.
        #[cfg(test)]
        if self.collect_values() {
            assert_eq!(bytes[2], 0xb1);
            assert_eq!(u16::from_le_bytes([bytes[0], bytes[1]]) as usize, bytes.len()-2);
            self.values.push((id, serde_json::from_slice(&bytes[3..]).unwrap()));
            if recycle_replies(){self.pool.give(bytes);}
            return;
        }
        // Apply channel pressure during fanout, before an entire
        // world-sized reply can accumulate in the worker.
        if let Some((tx,tick,used))=&mut self.publisher {
            if bytes.capacity()>REPLY_BYTES{bytes.shrink_to_fit();}
            assert!(bytes.capacity()<=REPLY_BYTES);
            if self.frames.len()==REPLY_ROWS||*used+bytes.capacity()>REPLY_BYTES {
                let mut part=Reply::empty(*tick);
                part.frames=std::mem::take(&mut self.frames);
                if tx.send(part).is_err(){return}
                *used=0;
            }
            *used+=bytes.capacity();
        }
        self.frames.push((id,bytes));
    }
    // Compatibility path for less frequent messages still built with json!.
    fn push(&mut self, (id, message): (u32, Value)) {
        #[cfg(test)]
        if self.collect_values() {
            self.values.push((id, message));
            return;
        }
        self.emit(id, message);
    }
    fn take_frames(&mut self) -> Vec<(u32, Vec<u8>)> {
        #[cfg(test)]
        if self.collect_values() {
            return self.values.drain(..).map(|(id, value)| (id, fish_frame(&value))).collect();
        }
        std::mem::take(&mut self.frames)
    }
}
#[cfg(test)]
impl std::ops::Deref for FishOut {
    type Target = Vec<(u32, Value)>;
    fn deref(&self) -> &Self::Target { &self.values }
}
#[cfg(test)]
impl std::ops::DerefMut for FishOut {
    fn deref_mut(&mut self) -> &mut Self::Target { &mut self.values }
}

// Field order matches the existing serde_json object encoding. The
// transient message body is borrowed, including for the personal echo.
#[derive(serde::Serialize)]
struct ChatMessage<'a> {
    channel: crate::chat::Channel,
    delivered: Option<u8>,
    name: &'a str,
    party: Option<u32>,
    request: Option<u32>,
    sender: u32,
    serial: u64,
    text: &'a str,
    tick: u32,
    #[serde(rename = "type")] tag: &'static str,
}
#[derive(serde::Serialize)]
struct TokenMessage<'a> {
    token: &'a str,
    #[serde(rename = "type")] tag: &'static str,
}
#[derive(serde::Serialize)]
struct NoticeMessage<'a> {
    #[serde(rename = "type")] tag: &'static str,
    text: &'a str,
}
#[derive(serde::Serialize)]
struct RecordMessage<T> {
    #[serde(rename = "type")] tag: &'static str,
    record: T,
}
#[derive(serde::Serialize)]
struct QuestRows<'a> {
    #[serde(rename = "type")] tag: &'static str,
    rows: &'a [[u32;5]],
}
#[derive(serde::Serialize)]
struct InventoryMessage<'a> {
    #[serde(rename = "type")] tag: &'static str,
    quest: FirstFish,
    school_quests: &'a [[u32;5]],
    training_unlocks: u16,
    boss_permits: u8,
    boss_cleared: u8,
    boss_ready: [u32;4],
    supply_orders: u32,
    learned_skills: u32,
    skill_slots: [u8;4],
    species_seen: u32,
    regional_parts: [u32;4],
    blueprints: u8,
    fittings: u8,
    fitting: u8,
    kit: (u16,[u8;crate::tackle::SLOT_COUNT],u32,u8),
    refine: (u32,[u8;4]),
    boat: bool,
    deep: bool,
    ferry_fare: u64,
    ferry_order: u32,
    ferry_ticket: Option<u8>,
    cash: u64,
    material: u32,
    blank: u8,
    line: u8,
    count: usize,
    fish: Option<&'a (u32,u32,u8)>,
    finish: Option<u32>,
}
#[derive(serde::Serialize)]
struct BagMessage<'a> {
    #[serde(rename = "type")] tag: &'static str,
    page: usize,
    pages: usize,
    items: &'a [(u32,u32,u8)],
}
#[derive(serde::Serialize)]
struct SkillMessage {
    #[serde(rename = "type")] tag: &'static str,
    round: u64,
    focus: u8,
    ready: [u32;4],
    armed: u8,
    evolved: bool,
    streak: u8,
    ward: u8,
    last_applied: u8,
    damage: u8,
    misses: u8,
    damage_limit: u8,
}
#[derive(serde::Serialize)]
struct CombatMessage {
    stamina: u32,
    stamina_max: u32,
    intensity: u8,
    attack: crate::combat::Attack,
    line: crate::combat::Line,
    damage: u8,
    damage_limit: u8,
    recovery: [u8;2],
    recovery_limit: u8,
}
#[derive(serde::Serialize)]
struct CombatState {
    #[serde(rename = "type")] tag: &'static str,
    round: u64,
    #[serde(skip_serializing_if = "Option::is_none")] source: Option<&'static str>,
    combat: CombatMessage,
}
#[derive(serde::Serialize)]
struct FightMessage<'a> {
    #[serde(rename = "type")] tag: &'static str,
    owner: u32,
    members: &'a [[u32;3]],
    round: u64,
    seed: u16,
    kind: u8,
    phase: u8,
    start: u32,
    end: u32,
    remaining: u32,
    weight: u32,
    species: u8,
    boss: u8,
    #[serde(skip_serializing_if = "Option::is_none")] crew_plan: Option<&'a [[u32;2]]>,
    #[serde(skip_serializing_if = "Option::is_none")] access: Option<Access>,
    #[serde(skip_serializing_if = "Option::is_none")] line: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")] duel: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")] ascended: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")] contract_run: Option<(u8,u8,bool)>,
    #[serde(skip_serializing_if = "Option::is_none")] mastery_run: Option<(u8,bool)>,
    #[serde(skip_serializing_if = "Option::is_none")] combat: Option<CombatMessage>,
}
struct CrewPlan {
    rows: [[u32;2];5],
    len: usize,
}
impl CrewPlan {
    fn as_slice(&self) -> &[[u32;2]] { &self.rows[..self.len] }
}

// The server emits exactly 32 lowercase ASCII hex characters. This
// canonical encoding is a bijection with [u8;16]. Do not normalize
// uppercase, malformed or arbitrary fixture keys: retain exact string
// equality in a disjoint fallback map. Both maps keep the default
// randomized hasher, including for untrusted resume requests.
fn raw_account_token(key:&str)->Option<[u8;16]> {
    #[inline]
    fn nibble(c:u8)->Option<u8> {
        match c {b'0'..=b'9'=>Some(c-b'0'),b'a'..=b'f'=>Some(c-b'a'+10),_=>None}
    }
    let bytes=key.as_bytes();
    if bytes.len()!=32{return None;}
    let mut out=[0u8;16];
    for (o,pair) in out.iter_mut().zip(bytes.chunks_exact(2)){
        *o=(nibble(pair[0])?<<4)|nibble(pair[1])?;
    }
    Some(out)
}
enum AccountIndex {
    Text(HashMap<String,usize>),
    Raw{canonical:HashMap<[u8;16],usize>,other:HashMap<String,usize>},
}
impl Default for AccountIndex {
    fn default()->Self {
        match std::env::var("TIDE_ACCOUNT_KEYS").as_deref().unwrap_or("text"){
            "text"=>Self::new(false),"raw"=>Self::new(true),
            v=>panic!("unknown TIDE_ACCOUNT_KEYS={v}; use text or raw"),
        }
    }
}
impl AccountIndex {
    fn new(raw:bool)->Self {
        if raw{Self::Raw{canonical:HashMap::new(),other:HashMap::new()}}else{Self::Text(HashMap::new())}
    }
    fn get(&self,key:&str)->Option<usize> {
        match self {
            Self::Text(m)=>m.get(key).copied(),
            Self::Raw{canonical,other}=>match raw_account_token(key){
                Some(raw)=>canonical.get(&raw).copied(),None=>other.get(key).copied(),
            },
        }
    }
    fn insert(&mut self,key:String,slot:usize)->Option<usize> {
        match self {
            Self::Text(m)=>m.insert(key,slot),
            Self::Raw{canonical,other}=>match raw_account_token(&key){
                Some(raw)=>canonical.insert(raw,slot),None=>other.insert(key,slot),
            },
        }
    }
}

// Tokens remain the persistent identity for social systems. Sessions cache
// a stable integer slot, avoiding a second string hash on hot gear access.
#[derive(Default)]
struct Accounts {
    by_token: AccountIndex,
    rows: Vec<Gear>,
    online: Vec<bool>,
}
impl Accounts {
    fn slot(&self, key: &str) -> Option<usize> { self.by_token.get(key) }
    fn insert(&mut self, key: String, gear: Gear) -> usize {
        let slot = self.rows.len();
        assert!(self.by_token.insert(key,slot).is_none(), "duplicate account token");
        self.rows.push(gear);
        self.online.push(false);
        slot
    }
    fn get<K: AsRef<str> + ?Sized>(&self, key: &K) -> Option<&Gear> {
        self.slot(key.as_ref()).map(|slot| &self.rows[slot])
    }
    fn get_mut<K: AsRef<str> + ?Sized>(&mut self, key: &K) -> Option<&mut Gear> {
        let slot = self.slot(key.as_ref())?;
        Some(&mut self.rows[slot])
    }
}
impl<K: AsRef<str> + ?Sized> std::ops::Index<&K> for Accounts {
    type Output = Gear;
    fn index(&self, key: &K) -> &Gear { self.get(key).expect("account token") }
}
struct SessionKey {
    token: String,
    slot: usize,
}
// Player IDs are monotonic, but disconnected accounts may leave holes.
// A two-level direct directory allocates only live 256-ID pages. IDs
// outside the bounded directory use the ordinary hash map, not a cap.
const SESSION_PAGE_SHIFT:u32=8;
const SESSION_PAGE_SIZE:usize=1<<SESSION_PAGE_SHIFT;
const SESSION_DIRECT_LIMIT:u32=1<<20;
struct SessionPage {
    entries:Box<[Option<SessionKey>]>,
    live:usize,
}
impl SessionPage {
    fn new()->Self {
        Self{entries:(0..SESSION_PAGE_SIZE).map(|_|None).collect::<Vec<_>>().into_boxed_slice(),live:0}
    }
}
#[derive(Default)]
struct PagedSessions {
    pages:Vec<Option<Box<SessionPage>>>,
    overflow:HashMap<u32,SessionKey>,
}
impl PagedSessions {
    #[inline]
    fn address(id:u32)->(usize,usize) {
        ((id>>SESSION_PAGE_SHIFT) as usize,id as usize&(SESSION_PAGE_SIZE-1))
    }
    #[inline]
    fn get(&self,id:u32)->Option<&SessionKey> {
        if id>=SESSION_DIRECT_LIMIT{return self.overflow.get(&id);}
        let (page,offset)=Self::address(id);
        self.pages.get(page)?.as_ref()?.entries[offset].as_ref()
    }
    fn insert(&mut self,id:u32,key:SessionKey) {
        if id>=SESSION_DIRECT_LIMIT {
            assert!(self.overflow.insert(id,key).is_none(),"duplicate session");
            return;
        }
        let (page,offset)=Self::address(id);
        if page>=self.pages.len(){self.pages.resize_with(page+1,||None);}
        let p=self.pages[page].get_or_insert_with(||Box::new(SessionPage::new()));
        assert!(p.entries[offset].is_none(),"duplicate session");
        p.entries[offset]=Some(key);p.live+=1;
    }
    fn remove(&mut self,id:u32)->Option<SessionKey> {
        if id>=SESSION_DIRECT_LIMIT{return self.overflow.remove(&id);}
        let (page,offset)=Self::address(id);
        let entry=self.pages.get_mut(page)?;
        let p=entry.as_mut()?;
        let key=p.entries[offset].take()?;
        p.live-=1;
        if p.live==0{*entry=None;}
        Some(key)
    }
}
enum Sessions {
    Hash(HashMap<u32,SessionKey>),
    Paged(PagedSessions),
}
impl Default for Sessions {
    fn default()->Self {
        match std::env::var("TIDE_FISH_SESSIONS").as_deref().unwrap_or("hash") {
            "hash"=>Self::Hash(HashMap::new()),
            "paged"=>Self::Paged(PagedSessions::default()),
            value=>panic!("unknown TIDE_FISH_SESSIONS={value}; use hash or paged"),
        }
    }
}
impl Sessions {
    #[inline]
    fn entry(&self,id:&u32)->Option<&SessionKey> {
        match self {
            Self::Hash(map)=>map.get(id),
            Self::Paged(map)=>map.get(*id),
        }
    }
    fn get(&self,id:&u32)->Option<&String>{self.entry(id).map(|s|&s.token)}
    #[inline]
    fn get_slot(&self,id:&u32)->Option<usize>{self.entry(id).map(|s|s.slot)}
    #[inline]
    fn slot(&self,id:&u32)->usize{self.get_slot(id).expect("account session")}
    fn contains_key(&self,id:&u32)->bool{self.entry(id).is_some()}
    fn insert(&mut self,id:u32,token:String,slot:usize) {
        let key=SessionKey{token,slot};
        match self {
            Self::Hash(map)=>assert!(map.insert(id,key).is_none(),"duplicate session"),
            Self::Paged(map)=>map.insert(id,key),
        }
    }
    fn remove(&mut self,id:&u32)->Option<SessionKey> {
        match self {
            Self::Hash(map)=>map.remove(id),
            Self::Paged(map)=>map.remove(*id),
        }
    }
}
impl std::ops::Index<&u32> for Sessions {
    type Output=String;
    fn index(&self,id:&u32)->&String{self.get(id).expect("account session")}
}

// Preserve the reference total order (absolute deadline tick, round ID).
// Normal rounds schedule at tick+132 or tick+232. A 256-slot wheel
// therefore covers the ordinary active horizon, but full tick tags and
// exact overflow are required for overdue work or arbitrary tick jumps.
type DeadlineKey=(u32,u64);
type DeadlineEntry=(u64,Option<u32>);
const DEADLINE_WHEEL:usize=256;
const DEADLINE_POOL_COUNT:usize=16;
const DEADLINE_POOL_CAPACITY:usize=4096;

struct DeadlineBucket {
    entries:Vec<DeadlineEntry>,
    head:usize,
    live:usize,
}
impl DeadlineBucket {
    fn new(entries:Vec<DeadlineEntry>)->Self {
        debug_assert!(entries.is_empty());
        Self{entries,head:0,live:0}
    }
    #[inline]
    fn first(&self)->Option<(u64,u32)> {
        if self.live==0{return None;}
        let (round,owner)=self.entries[self.head];
        Some((round,owner.expect("live deadline head")))
    }
    fn insert(&mut self,round:u64,owner:u32)->Option<u32> {
        // Production round IDs increase globally: append is the common
        // path, with a general ordered insertion/replacement fallback.
        if self.entries.last().map_or(true,|r|r.0<round) {
            if self.live==0{self.head=self.entries.len();}
            self.entries.push((round,Some(owner)));self.live+=1;
            return None;
        }
        match self.entries.binary_search_by_key(&round,|r|r.0) {
            Ok(i)=>{
                let old=self.entries[i].1.replace(owner);
                if old.is_none(){self.live+=1;self.head=self.head.min(i);}
                old
            }
            Err(i)=>{
                self.entries.insert(i,(round,Some(owner)));
                self.head=self.head.min(i);self.live+=1;None
            }
        }
    }
    fn remove(&mut self,round:u64)->Option<u32> {
        let i=if self.first().is_some_and(|(r,_)|r==round){self.head}
            else{self.entries.binary_search_by_key(&round,|r|r.0).ok()?};
        let old=self.entries[i].1.take()?;
        self.live-=1;
        if self.live==0 {self.head=self.entries.len();return Some(old);}
        if i==self.head {
            while self.entries[self.head].1.is_none(){self.head+=1;}
        }
        // Keep at most 2*live+64 logical entries in a nonempty bucket.
        // Compact geometrically instead of shifting the tail on each
        // early completion or cancelled encounter. Stable retain.
        if self.entries.len()>self.live.saturating_mul(2).saturating_add(64) {
            self.entries.retain(|r|r.1.is_some());self.head=0;
        }
        Some(old)
    }
}
struct TimedBucket {tick:u32,bucket:DeadlineBucket}
struct BucketDeadlines {
    // Empty in bucket mode. In wheel mode the tree holds only absolute
    // ticks whose modulo slot is already occupied by a different tick.
    wheel:Vec<Option<TimedBucket>>,
    direct_ticks:BTreeSet<u32>,
    tree:BTreeMap<u32,DeadlineBucket>,
    pool:Vec<Vec<DeadlineEntry>>,
}
impl BucketDeadlines {
    fn new(wheel:bool)->Self {
        Self{
            wheel:if wheel{(0..DEADLINE_WHEEL).map(|_|None).collect()}else{Vec::new()},
            direct_ticks:BTreeSet::new(),tree:BTreeMap::new(),pool:Vec::new(),
        }
    }
    #[inline]
    fn slot(tick:u32)->usize {tick as usize&(DEADLINE_WHEEL-1)}
    fn bucket_mut(&mut self,tick:u32)->Option<&mut DeadlineBucket> {
        let slot=Self::slot(tick);
        if let Some(Some(entry))=self.wheel.get_mut(slot) {
            if entry.tick==tick{return Some(&mut entry.bucket);}
        }
        self.tree.get_mut(&tick)
    }
    #[inline]
    fn bucket(&self,tick:u32)->Option<&DeadlineBucket> {
        if let Some(Some(entry))=self.wheel.get(Self::slot(tick)) {
            if entry.tick==tick{return Some(&entry.bucket);}
        }
        self.tree.get(&tick)
    }
    fn first(&self)->Option<(DeadlineKey,u32)> {
        let tick=match (self.direct_ticks.first().copied(),self.tree.first_key_value().map(|(&t,_)|t)) {
            (Some(a),Some(b))=>a.min(b),
            (Some(a),None)|(None,Some(a))=>a,
            (None,None)=>return None,
        };
        let (round,owner)=self.bucket(tick).expect("indexed deadline bucket").first()
            .expect("nonempty deadline bucket");
        Some(((tick,round),owner))
    }
    fn insert(&mut self,(tick,round):DeadlineKey,owner:u32)->Option<u32> {
        if let Some(bucket)=self.bucket_mut(tick){return bucket.insert(round,owner);}
        let mut bucket=DeadlineBucket::new(self.pool.pop().unwrap_or_default());
        bucket.insert(round,owner);
        let index=Self::slot(tick);
        if let Some(slot)=self.wheel.get_mut(index) {
            if slot.is_none() {
                *slot=Some(TimedBucket{tick,bucket});
                debug_assert!(!self.direct_ticks.contains(&tick));
                self.direct_ticks.insert(tick);
                return None;
            }
        }
        self.tree.insert(tick,bucket);
        None
    }
    fn remove(&mut self,&(tick,round):&DeadlineKey)->Option<u32> {
        let bucket=self.bucket_mut(tick)?;
        let old=bucket.remove(round)?;
        if bucket.live!=0{return Some(old);}
        let index=Self::slot(tick);
        let mut entries=if self.wheel.get(index).and_then(Option::as_ref)
            .is_some_and(|entry|entry.tick==tick) {
            self.direct_ticks.remove(&tick);
            self.wheel[index].take().unwrap().bucket.entries
        }else{self.tree.remove(&tick).unwrap().entries};
        if self.pool.len()<DEADLINE_POOL_COUNT&&entries.capacity()<=DEADLINE_POOL_CAPACITY {
            entries.clear();self.pool.push(entries);
        }
        Some(old)
    }
}
enum Deadlines {
    Tree(BTreeMap<DeadlineKey,u32>),
    Buckets(BucketDeadlines),
}
impl Default for Deadlines {
    fn default()->Self {
        match std::env::var("TIDE_FISH_DEADLINES").as_deref().unwrap_or("tree") {
            "tree"=>Self::Tree(BTreeMap::new()),
            "bucket"=>Self::Buckets(BucketDeadlines::new(false)),
            "wheel"=>Self::Buckets(BucketDeadlines::new(true)),
            value=>panic!("unknown TIDE_FISH_DEADLINES={value}; use tree, bucket or wheel"),
        }
    }
}
impl Deadlines {
    #[inline]
    fn first(&self)->Option<(DeadlineKey,u32)> {
        match self {
            Self::Tree(m)=>m.first_key_value().map(|(&key,&owner)|(key,owner)),
            Self::Buckets(m)=>m.first(),
        }
    }
    fn insert(&mut self,key:DeadlineKey,owner:u32)->Option<u32> {
        match self{Self::Tree(m)=>m.insert(key,owner),Self::Buckets(m)=>m.insert(key,owner)}
    }
    fn remove(&mut self,key:&DeadlineKey)->Option<u32> {
        match self{Self::Tree(m)=>m.remove(key),Self::Buckets(m)=>m.remove(key)}
    }
    #[cfg(test)]
    fn is_empty(&self)->bool {self.first().is_none()}
}

#[derive(Default)]
pub struct Fishery {
    fights: HashMap<u32, Fight>,
    casts: CastIndex,
    active_species: ActiveSpecies,
    invited_by: ReverseInvites,
    pub roles: HashMap<u32, (u32, u8)>,
    pub changed: Vec<u32>,
    pub out: FishOut,
    next_round: u64,
    // Last successfully landed sighting per species; retained across account reconnects.
    roamer_claimed:[Option<u32>;4],
    deadlines: Deadlines,
    accounts: Accounts,
    parties:crate::party::Book,
    guilds:crate::guild::Book,
    chat_budget:crate::chat::Budget,
    duels:crate::duel::Book,
    tournaments:crate::tournament::Book,
    rankings:crate::ranking::Book,
    next_charter:u32,
    trades:crate::trade::Book,
    tokens: Sessions,
    random: Option<std::fs::File>,
    waiting: HashSet<u32>,
    #[cfg(feature="devtools")]
    dev_mode:bool,
}

// Keep the exact lowercase 32-character token encoding without 16 temporary Strings.
fn encode_token(raw: [u8; 16]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = Vec::with_capacity(32);
    for b in raw {
        out.push(HEX[(b >> 4) as usize]);
        out.push(HEX[(b & 15) as usize]);
    }
    String::from_utf8(out).expect("ASCII hex")
}
// Per-account four-check shuffle bag. Kind 1 (Trace) is retired.
// Across catches and boss phases,
// each bag contains every kind once, with no adjacent repeat at refill.
fn shuffle_checks(rng: &mut SplitMix64, previous: Option<u8>) -> [u8; 4] {
    let mut order = [0, 2, 3, 4];
    for i in (1..4).rev() {
        order.swap(i, rng.below((i + 1) as u32) as usize);
    }
    if Some(order[0]) == previous {
        order.swap(0, 1 + rng.below(3) as usize);
    }
    order
}
fn harvest_materials(weight: u32, species: u8) -> u32 {
    if species == crate::species::LEVIATHAN { 40 }
    else if let Some(h)=crate::roamers::by_species(species) { h.materials }
    else if crate::bosses::by_species(species).is_some() { 25 }
    else { (1 + weight / 200).min(12) }
}

mod expedition;

impl Gear {
    fn start_commission(&mut self,part:&str,tick:u32)->Result<(),&'static str>{
        let blank=part=="blank";
        let level=if blank{self.blank}else{self.line};
        let cost=crate::balance::upgrade(level).ok_or("This component is fully upgraded.")?;
        if (!blank&&part!="line")||self.craft.is_some(){return Err("Choose a component and claim any finished commission first.");}
        self.workshop_access(level)?;
        if self.cash<cost.coins||self.material<cost.materials{return Err("Not enough coins or materials for this upgrade.");}
        self.cash-=cost.coins;self.material-=cost.materials;self.craft=Some((blank,tick.saturating_add(100)));Ok(())
    }
    fn collect_commission(&mut self,tick:u32)->Result<(),&'static str>{
        let Some((blank,_end))=self.craft.filter(|(_,end)|tick>=*end)else{return Err("Commission is not ready.");};
        if blank{self.blank+=1;}else{self.line+=1;}
        self.craft=None;let gear=self.quest_gear();self.master_quests.credit(crate::quest::Event::Equipment(gear));Ok(())
    }
    fn commission_revision(&self)->u32{u32::from(self.blank)|(u32::from(self.line)<<8)}

    fn line_limit(&self)->u8{self.progression.line_limit(self.line).saturating_add(self.tackle.line_capacity())}
    fn starting_focus(&self,layer:u8)->u8{self.progression.starting_focus().saturating_add(self.tackle.start_focus()).saturating_add(self.skiff.effects(layer).focus).min(crate::skills::MAX_FOCUS)}
    fn combat_line(&self,layer:u8)->crate::combat::Line{
        let mut line=crate::combat::Line::with_tackle(self.progression.attributes[2],self.tackle.endurance(),self.tackle.reel_saving(),self.tackle.reel_relief()).with_attack_relief(self.tackle.attack_relief());
        line.tension=line.tension.saturating_sub(self.skiff.effects(layer).tension);line
    }
    fn learned_skills(&self)->u32{crate::skills::learned(&self.master_quests,&self.progression)}
    fn ascended_gate(&self,b:&crate::bosses::Boss)->Result<(),&'static str>{
        self.bosses.can_ascend(b,self.first_fish==FirstFish::Complete,self.progression.rank,self.blank,self.line,self.legendary.titles())
    }
    fn legendary_gate(&self,t:&crate::legendary::Trial)->crate::legendary::Gate{
        crate::legendary::Gate{license:self.first_fish==FirstFish::Complete,prior:self.master_quests.completed(t.prerequisite),grounds:self.secret_grounds,rank:self.progression.rank,learned:self.learned_skills()}
    }
    #[cfg(feature="devtools")]
    fn dev_supplies(&mut self){
        self.cash=1_000_000;
        self.material=10_000;
        self.regional_parts=[1_000;4];
    }
    #[cfg(feature="devtools")]
    fn dev_progression()->Self{
        let mut g=Self{first_fish:FirstFish::Complete,..Self::default()};
        g.dev_supplies();
        g
    }
    #[cfg(feature="devtools")]
    fn dev_everything()->Self{
        let mut g=Self::dev_progression();
        g.blank=4;g.line=4;g.landed=true;
        g.progression=crate::progression::Record::dev_everything();
        g.species_seen=crate::species::BASE_MASK;g.ecology_seen=crate::species::EXTRA_MASK;g.field_seen=crate::species::FIELD_MASK;g.secret_grounds=15;
        g.blueprints=15;
        g.master_quests.dev_complete();
        let unlocked=g.learned_skills();
        for id in 1..=4{
            g.fittings.forge(id,g.blueprints,g.blank,g.line,&mut g.cash,&mut g.material,&mut g.regional_parts).expect("dev fitting");
            g.skill_loadout.equip(id-1,id+8,unlocked).expect("dev technique");
            g.bosses.clear(crate::bosses::definition(id).expect("dev boss"));
        }
        g.fittings.equip(1).expect("dev active fitting");
        g.tackle=crate::tackle::Loadout::dev_everything();
        g.supplies=crate::supplies::Stock::dev_everything();g.spirit=crate::spirit::Stock::dev_everything();
        g.skiff=crate::skiff::Rig::dev_everything();
        g.bag=(1..=crate::species::COUNT as u8).filter_map(crate::species::dev_sample).collect();
        g.records=crate::records::Book::dev_everything(&g.bag);
        g.village=crate::village::Book::dev_everything();
        g.association=crate::association::Book::dev_everything();
        g.tavern=crate::tavern::Book::dev_everything().into();
        g.dev_supplies();
        g
    }
    #[cfg(feature="devtools")]
    fn dev_ascended()->Self{
        let mut g=Self::dev_everything();
        g.legendary=crate::legendary::Book::dev_mastered();
        g
    }
    #[cfg(feature="devtools")]
    fn dev_prestige()->Self{
        let mut g=Self::dev_ascended();
        // Seed prerequisites only in the isolated local test build. The
        // player must still start and complete new prestige cycles normally.
        for id in 1..=4{
            let b=crate::bosses::definition(id).expect("dev guardian");
            assert!(g.bosses.award_ascended(b,&mut g.cash,&mut g.regional_parts[(id-1) as usize]));
        }
        let proof=crate::progression::Credit{species:crate::species::LEVIATHAN,weight:1_000_000,role:1,score:150,total:150,won:true,owner_won:true,discovery:false};
        assert!(g.crown.credit_solo(proof,true));
        g.crown.claim(&g.progression,g.bosses.ascended(),true,&mut g.cash,&mut g.material,&mut g.regional_parts).expect("dev crown");
        let learned=g.learned_skills();
        for id in 1..=crate::mastery_collections::COUNT as u8{
            g.mastery_collections.claim(id,&g.progression,learned,true,&mut g.cash,&mut g.material,&mut g.regional_parts).expect("dev collection");
        }
        g.dev_supplies();
        g
    }
    fn can_hunt(&self,h:&crate::roamers::Hunt)->Result<(),&'static str>{
        crate::roamers::can_hunt(h,self.first_fish==FirstFish::Complete,self.progression.rank,self.blank,self.line,self.bosses.cleared(),self.progression.school_tier(h.region))
    }
    fn quest_gear(&self)->crate::quest::GearView{
        crate::quest::GearView{license:self.first_fish==FirstFish::Complete,blank:self.blank,line:self.line,species_seen:crate::species::quest_discoveries(self.species_seen,self.ecology_seen),fittings:self.fittings.owned(),boss_cleared:self.bosses.cleared()}
    }
    fn next_check(&mut self, rng: &mut SplitMix64) -> u8 {
        if self.check_cursor == 0 {
            self.check_order = shuffle_checks(rng, self.last_check);
        }
        let kind = self.check_order[self.check_cursor];
        self.check_cursor = (self.check_cursor + 1) % 4;
        self.last_check = Some(kind);
        kind
    }
}
// Recall opens 300 ms after the pattern is concealed at tick 20.
const MEMORY_INPUT_TICK: u16 = 26;
// 600 ms for client tick staleness, transport and worker delivery. The
// common round deadline still applies; it is not an extra playing window.
const CHECK_RECEIPT_GRACE: u32 = 12;
fn check_limit(kind: u8) -> u16 {
    if kind == 3 { 220 } else { 120 }
}
// Solvable 4x4 boards. Two cut indices split a Hamiltonian route into
// three disjoint paths. The seed selects a board and a dihedral symmetry.
// Only endpoints matter to validation; any legal full solution is accepted.
const FLOW_TEMPLATES: [[u8; 18]; 12] = [
    [5, 11, 0, 1, 2, 3, 7, 6, 10, 11, 15, 14, 13, 12, 8, 9, 5, 4],
    [5, 11, 0, 4, 5, 1, 2, 3, 7, 6, 10, 11, 15, 14, 13, 9, 8, 12],
    [6, 11, 0, 4, 8, 12, 13, 14, 15, 11, 7, 6, 10, 9, 5, 1, 2, 3],
    [4, 10, 1, 0, 4, 8, 12, 13, 14, 15, 11, 7, 3, 2, 6, 10, 9, 5],
    [4, 9, 2, 3, 7, 11, 15, 14, 10, 6, 5, 1, 0, 4, 8, 12, 13, 9],
    [5, 11, 3, 2, 1, 0, 4, 8, 12, 13, 9, 5, 6, 7, 11, 15, 14, 10],
    [4, 9, 3, 7, 11, 15, 14, 10, 6, 5, 9, 13, 12, 8, 4, 0, 1, 2],
    [4, 9, 4, 8, 12, 13, 14, 15, 11, 7, 3, 2, 6, 10, 9, 5, 1, 0],
    [5, 10, 6, 5, 9, 13, 12, 8, 4, 0, 1, 2, 3, 7, 11, 10, 14, 15],
    [4, 10, 8, 12, 13, 14, 15, 11, 7, 6, 10, 9, 5, 4, 0, 1, 2, 3],
    [4, 9, 11, 15, 14, 13, 12, 8, 4, 5, 9, 10, 6, 7, 3, 2, 1, 0],
    [4, 10, 14, 15, 11, 7, 3, 2, 1, 0, 4, 5, 6, 10, 9, 13, 12, 8],
];
// There are exactly 12 templates x 8 symmetries. Precompute the board's
// endpoint colors and opposite endpoints at compile time (~3 KiB).
// No runtime transform, scan of endpoint pairs or division for adjacency.
const FLOW_COUNT: usize = FLOW_TEMPLATES.len() * 8;
#[derive(Clone, Copy)]
struct FlowBoard {
    color: [u8;16],
    target: [u8;16],
}
const fn transform_cell(cell: u8, symmetry: usize) -> u8 {
    let mut x = cell % 4;
    let mut y = cell / 4;
    if symmetry & 4 != 0 { x = 3 - x; }
    let mut i = 0;
    while i < (symmetry & 3) {
        let old_x = x;
        x = 3 - y;
        y = old_x;
        i += 1;
    }
    y * 4 + x
}
const fn flow_boards() -> [FlowBoard; FLOW_COUNT] {
    let empty = FlowBoard { color: [3;16], target: [0;16] };
    let mut boards = [empty; FLOW_COUNT];
    let mut n = 0;
    while n < FLOW_COUNT {
        let t = FLOW_TEMPLATES[n % FLOW_TEMPLATES.len()];
        let symmetry = n / FLOW_TEMPLATES.len();
        let a = t[0] as usize;
        let b = t[1] as usize;
        let pairs = [[t[2],t[a+1]],[t[a+2],t[b+1]],[t[b+2],t[17]]];
        let mut c = 0;
        while c < 3 {
            let p = transform_cell(pairs[c][0],symmetry) as usize;
            let q = transform_cell(pairs[c][1],symmetry) as usize;
            boards[n].color[p] = c as u8;
            boards[n].color[q] = c as u8;
            boards[n].target[p] = q as u8;
            boards[n].target[q] = p as u8;
            c += 1;
        }
        n += 1;
    }
    boards
}
const FLOW_BOARDS: [FlowBoard; FLOW_COUNT] = flow_boards();

const fn neighbor_masks() -> [u16;16] {
    let mut masks = [0u16;16];
    let mut c = 0usize;
    while c < 16 {
        if c % 4 != 0 { masks[c] |= 1 << (c - 1); }
        if c % 4 != 3 { masks[c] |= 1 << (c + 1); }
        if c >= 4 { masks[c] |= 1 << (c - 4); }
        if c < 12 { masks[c] |= 1 << (c + 4); }
        c += 1;
    }
    masks
}
const NEIGHBORS: [u16;16] = neighbor_masks();

fn flow_valid(seed: u16, log: &[[u16; 2]]) -> bool {
    if log.len() != 16 { return false; }
    let board = &FLOW_BOARDS[seed as usize % FLOW_COUNT];
    let mut seen = 0u16;
    let mut color = 3u8; // no active path
    let mut target = 0u16;
    let mut prev = 0usize;
    let mut done = 0u8;
    for &[_, cell] in log {
        if cell >= 16 { return false; }
        let bit = 1u16 << cell;
        if seen & bit != 0 { return false; }
        seen |= bit;
        let endpoint = board.color[cell as usize];
        if color != 3 {
            if NEIGHBORS[prev] & bit == 0 { return false; }
            if cell == target {
                done |= 1 << color;
                color = 3;
            } else if endpoint != 3 {
                return false;
            }
        } else {
            if endpoint == 3 || done & (1 << endpoint) != 0 { return false; }
            color = endpoint;
            target = board.target[cell as usize] as u16;
        }
        prev = cell as usize;
    }
    color == 3 && done == 7 && seen == u16::MAX
}

#[cfg(test)]
fn flow_pairs(seed: u16) -> [[u16; 2]; 3] {
    let n = seed as usize;
    let t = FLOW_TEMPLATES[n % FLOW_TEMPLATES.len()];
    let symmetry = (n / FLOW_TEMPLATES.len()) % 8;
    let transform = |cell: u8| -> u16 {
        let mut x = (cell % 4) as u16;
        let mut y = (cell / 4) as u16;
        if symmetry & 4 != 0 { x = 3 - x; }
        for _ in 0..(symmetry & 3) { (x, y) = (3 - y, x); }
        y * 4 + x
    };
    let a = t[0] as usize;
    let b = t[1] as usize;
    [[transform(t[2]), transform(t[a+1])],
     [transform(t[a+2]), transform(t[b+1])],
     [transform(t[b+2]), transform(t[17])]]
}
#[cfg(test)]
fn reference_flow_valid(seed: u16, log: &[[u16; 2]]) -> bool {
    if log.len() != 16 { return false; }
    let pairs = flow_pairs(seed);
    let mut seen = 0u16;
    let mut active: Option<(usize, u16, u16)> = None;
    let mut done = 0u8;
    for &[_, cell] in log {
        if cell >= 16 || seen & (1u16 << cell) != 0 { return false; }
        seen |= 1u16 << cell;
        let endpoint = pairs.iter().position(|p| p.contains(&cell));
        if let Some((color, target, prev)) = active {
            if (prev % 4).abs_diff(cell % 4) + (prev / 4).abs_diff(cell / 4) != 1 { return false; }
            if cell == target {
                active = None; done |= 1 << color;
            } else {
                if endpoint.is_some() { return false; }
                active = Some((color, target, cell));
            }
        } else {
            let Some(color) = endpoint else { return false; };
            if done & (1 << color) != 0 { return false; }
            let target = if pairs[color][0] == cell { pairs[color][1] } else { pairs[color][0] };
            active = Some((color, target, cell));
        }
    }
    active.is_none() && done == 7 && seen == u16::MAX
}
// Four independently seeded zones, each with a small timing variation.
// Same seed produces the same schedule for every participant.
fn rhythm_targets(seed: u16) -> [[u16; 2]; 4] {
    let mut state = seed as u32 ^ 0x9e3779b9;
    let mut targets = [[0u16; 2]; 4];
    let mut previous = 12u16;
    for (i, target) in targets.iter_mut().enumerate() {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let mut zone = ((state >> 16) % 12) as u16;
        if zone == previous { zone = (zone + 1 + (state % 11) as u16) % 12; }
        previous = zone;
        *target = [26 + i as u16 * 26 + ((state >> 24) % 5) as u16, zone];
    }
    targets
}

fn verify_live(kind: u8, seed: u16, log: &[[u16; 2]], elapsed: u32) -> Option<(u16, u16)> {
    let last = log.last()?[0] as u32;
    if elapsed.saturating_sub(last) > CHECK_RECEIPT_GRACE { return None; }
    verify(kind, seed, log, elapsed)
}

fn verify(kind: u8, seed: u16, log: &[[u16; 2]], elapsed: u32) -> Option<(u16, u16)> {
    let expected = match kind { 0 => 1, 2 => 3, 3 => 16, 4 => 4, _ => return None };
    if log.len() != expected { return None; }
    let last = log.last()?[0];
    if last as u32 > elapsed + 1
        || last > check_limit(kind)
        || (kind >= 3 && log.first()?[0] < 3)
        || last < 3
        || log.windows(2).any(|w| if kind == 3 { w[1][0] < w[0][0] } else { w[1][0] <= w[0][0] })
    {
        return None;
    }
    let quality = match kind {
        0 if log.len() == 1 && log[0][1] == 0 => {
            let pos = (last as i32 * 3 + seed as i32) % 64;
            let diff = (pos - 32).unsigned_abs();
            if diff > 9 {
                return None;
            }
            150 - diff as u16 * 6
        }
        2 if log.len() == 3 => {
            for (i, [t, v]) in log.iter().enumerate() {
                if *v != ((seed / [1, 9, 81][i]) % 9) || *t < MEMORY_INPUT_TICK {
                    return None;
                }
            }
            150 - last.min(90) / 2
        }
        3 if flow_valid(seed, log) => 150 - last.min(180) / 3,
        4 if log.len() == 4 => {
            let mut error = 0u16;
            for (&[t, zone], [due, expected]) in log.iter().zip(rhythm_targets(seed)) {
                let diff = t.abs_diff(due);
                if zone != expected || diff > 5 { return None; }
                error += diff;
            }
            150 - error * 3
        }
        _ => return None,
    };
    Some((last, quality))
}

// An account snapshot depends only on gear. Keep tokens, invitations,
// party/guild updates and other per-session messages outside this encoder.
impl FishOut {
    fn snapshot(&mut self, id: u32, g: &Gear) {
        self.progression(id, g);
        self.inventory(id, g);
        self.supplies(id, g);
        self.relics(id, g);
        self.skiff(id, g);
        self.ecology(id, g);
        self.spirit(id, g);
        self.tavern_intel(id, g);
        self.legendary_titles(id, g);
    }

    fn fresh_snapshot(&mut self, id: u32) {
        // Encode from an isolated default, never from another player's
        // account. All ten extension frames retain their own wire boundaries.
        static DEFAULT: std::sync::OnceLock<Vec<Vec<u8>>> = std::sync::OnceLock::new();
        let frames = DEFAULT.get_or_init(|| {
            let mut out = FishOut::encoded();
            out.snapshot(0, &Gear::default());
            out.take_frames().into_iter().map(|(_, frame)| frame).collect()
        });
        for frame in frames {
            self.copy_frame(id, frame);
        }
    }
    fn progression(&mut self, id: u32, g: &Gear) {
        let p=&g.progression;
        self.emit(id, RecordMessage { tag: "progression", record: p });
    }
    fn inventory(&mut self, id: u32, g: &Gear) {
        let quests=g.master_quests.snapshot(g.quest_gear());
        // Keep the two messages in the original order and within REL_MAX.
        self.emit(id, QuestRows { tag: "tide_contracts", rows: &quests[crate::quest::BASE_COUNT..] });
        self.emit(id, InventoryMessage {
            tag: "inventory", quest: g.first_fish, school_quests: &quests[..crate::quest::BASE_COUNT],
            training_unlocks: g.master_quests.unlocks(), boss_permits: g.master_quests.permits(),
            boss_cleared: g.bosses.cleared(), boss_ready: g.bosses.ready(),
            supply_orders: g.supply_orders, learned_skills: g.learned_skills(),
            skill_slots: g.skill_loadout.slots(), species_seen: g.species_seen,
            regional_parts: g.regional_parts, blueprints: g.blueprints,
            fittings: g.fittings.owned(), fitting: g.fittings.equipped(),
            kit: g.tackle.snapshot(g.progression.rank), refine: g.tackle.refinement_snapshot(),
            boat: true, deep: g.first_fish==FirstFish::Complete&&g.blank>0,
            ferry_fare: crate::harbor::FERRY_FARE, ferry_order: g.ferry_order, ferry_ticket: g.ferry_ticket,
            cash: g.cash, material: g.material, blank: g.blank, line: g.line,
            count: g.bag.len(), fish: g.bag.last(), finish: g.craft.map(|v|v.1),
        });
    }
    fn supplies(&mut self, id: u32, g: &Gear) {
        let stock=g.supplies.snapshot();
        self.emit(id,RecordMessage{tag:"supplies",record:stock});
    }
    fn relics(&mut self, id: u32, g: &Gear) {
        let record=g.tackle.relic_snapshot();
        self.emit(id,RecordMessage{tag:"relics",record:record});
    }
    fn skiff(&mut self, id: u32, g: &Gear) {
        let record=g.skiff.snapshot();
        self.emit(id,RecordMessage{tag:"skiff",record:record});
    }
    fn ecology(&mut self, id: u32, g: &Gear) {
        self.push((id,json!({"type":"ecology","seen":g.ecology_seen,"field_seen":g.field_seen,"grounds":g.secret_grounds})));
    }
    fn spirit(&mut self, id: u32, g: &Gear) {
        let record=g.spirit.snapshot();
        self.emit(id,RecordMessage{tag:"spirit",record:record});
    }
    fn tavern_intel(&mut self, id: u32, g: &Gear) {
        let charts=g.tavern.charts();
        self.push((id,json!({"type":"tavern_intel","charts":charts})));
    }
    fn legendary_titles(&mut self, id: u32, g: &Gear) {
        self.push((id,json!({"type":"legendary_titles","titles":g.legendary.titles(),"ascended":g.bosses.ascended(),"career_title":g.career.active(),"mastery_collections":g.mastery_collections.claimed(),"crown":g.crown.mask(&g.progression,g.bosses.ascended(),g.first_fish==FirstFish::Complete)})));
    }
}

impl Fishery {
    pub fn role(&self, id: u32) -> u8 {
        self.roles.get(&id).map_or(0, |m| m.1)
    }
    #[cfg(test)]
    pub fn boat(&self, id:u32)->bool{self.tokens.get_slot(&id).is_some()}
    // The first-catch tutorial is still a progression milestone, not a
    // surface-transport entitlement. Keep the advanced gates independent.
    fn licensed(&self,id:u32)->bool{
        self.tokens.get_slot(&id).map(|slot| &self.accounts.rows[slot])
            .is_some_and(|g|g.first_fish==FirstFish::Complete)
    }
    #[cfg(test)]
    pub fn deep(&self, id: u32) -> bool {
        self.tokens.get_slot(&id).map(|slot| &self.accounts.rows[slot])
            .is_some_and(|g| g.first_fish == FirstFish::Complete && g.blank > 0)
    }
    #[cfg(test)]
    pub fn ferry(&self,id:u32)->bool{
        self.tokens.get_slot(&id).map(|slot| &self.accounts.rows[slot]).is_some_and(|g|g.ferry_ticket.is_some())
    }
    // The worker publishes these fields together; one session lookup
    // and one account row load replace three identical token-map probes.
    #[inline]
    fn player_flags(&self,id:u32)->(u32,u8,bool,bool,bool) {
        let role=self.role(id);
        let Some(slot)=self.tokens.get_slot(&id)else{return (id,role,false,false,false);};
        let g=&self.accounts.rows[slot];
        (id,role,true,g.first_fish==FirstFish::Complete&&g.blank>0,g.ferry_ticket.is_some())
    }
    // Both live session entries already carry the append-only account
    // row. Only the original token strings are used for ignore matching;
    // there is no reason to hash those strings again to fetch Gear.
    fn allowed_target(&self,from:u32,to:u32)->Option<&crate::social_safety::Safety>{
        let a=self.tokens.entry(&from)?;
        let b=self.tokens.entry(&to)?;
        let sa:&crate::social_safety::Safety=&self.accounts.rows[a.slot].safety;
        let sb:&crate::social_safety::Safety=&self.accounts.rows[b.slot].safety;
        if sa.ignores(&b.token)||sb.ignores(&a.token){None}else{Some(sb)}
    }
    #[cfg(test)]
    fn ignored_pair(&self,a:u32,b:u32)->bool{self.allowed_target(a,b).is_none()}
    fn permits_invite(&self,from:u32,to:u32)->bool{
        self.allowed_target(from,to).is_some_and(|s|s.invites)
    }
    fn can_invite(&self,from:u32,to:u32,tick:u32)->bool{
        self.allowed_target(from,to).is_some_and(|s|s.invites&&s.can_receive(tick))
    }
    fn received_invite(&mut self,to:u32,tick:u32){
        if let Some(slot)=self.tokens.get_slot(&to){self.accounts.rows[slot].safety.received(tick);}
    }
    fn safety_board(&mut self,id:u32,request:u32,message:Option<&str>){
        let s=&self.accounts.rows[self.tokens.slot(&id)].safety;
        self.out.push((id,json!({"type":"safety_board","request":request,"revision":s.revision,"invites":s.invites,"local_chat":s.local_chat,"ignored":s.ignored,"message":message})));
    }
    fn chat_reject(&mut self,id:u32,request:u32,reason:&str){
        self.out.push((id,json!({"type":"chat_result","request":request,"reason":reason})));
    }
    fn chat(&mut self,msg:crate::chat::Submission,tick:u32){
        use crate::chat::Channel;
        let crate::chat::Submission{sender,name,channel,party,request,text,mut nearby}=msg;
        // Chat must never implicitly create a new fishing account.
        let Some(session)=self.tokens.entry(&sender)else{return;};
        let key=&session.token;
        if !self.accounts.rows[session.slot].chat.send(tick){
            return self.chat_reject(sender,request,"Wait two seconds between messages.");
        }
        let clean=match crate::chat::text(&text){Ok(s)=>s,Err(reason)=>return self.chat_reject(sender,request,reason)};
        let mut recipients=match (channel,party){
            (Channel::Local,None)=>{nearby.truncate(crate::chat::LOCAL_LIMIT);nearby},
            (Channel::Party,Some(id))=>match self.parties.online_members(id,key){
                Some(members)=>members,
                None=>return self.chat_reject(sender,request,"Your party changed. Refresh the roster."),
            },
            _=>return self.chat_reject(sender,request,"Invalid chat channel."),
        };
        // The world supplies local IDs from its authoritative spatial index;
        // the party book supplies online connections from actual membership.
        recipients.sort_unstable();recipients.dedup();
        let mut event=ChatMessage {
            tag:"chat_message", serial:self.chat_budget.next(), sender, name:&name,
            channel, party, tick, text:clean, request:None, delivered:None,
        };
        // Compact the existing ID buffer in place. Fetch each target session
        // only once for both directions of ignore checks and rate accounting.
        recipients.retain(|&id| {
            if id==sender {return false;}
            let Some(target)=self.tokens.entry(&id) else {return false;};
            if self.accounts.rows[session.slot].safety.ignores(&target.token){return false;}
            let g=&mut self.accounts.rows[target.slot];
            if g.safety.ignores(key) || !self.chat_budget.available(tick) {return false;}
            if channel==Channel::Local && !g.safety.local_chat {return false;}
            if !g.chat.receive(tick){return false;}
            self.chat_budget.delivered();
            true
        });
        let delivered=recipients.len() as u8;
        self.out.emit_shared(recipients,&event);
        // Echo only after the bounded delivery attempt, never optimistically.
        event.request=Some(request);
        event.delivered=Some(delivered);
        self.out.emit(sender,event);
    }
    fn duel_board(&mut self,id:u32,request:Option<u32>,tick:u32,reason:Option<&str>){
        if let Some(slot)=self.tokens.get_slot(&id){
            let g=&self.accounts.rows[slot];
            self.out.push((id,json!({"type":"duel_board","request":request,"reason":reason,"offer":self.duels.current(id,tick),"record":g.duel.row(),"licensed":g.first_fish==FirstFish::Complete})));
        }
    }
    fn cancel_duel_offer(&mut self,id:u32){
        if let Some(o)=self.duels.clear(id){
            for target in [o.from,o.to]{self.out.push((target,json!({"type":"duel_cancel","nonce":o.nonce})));}
        }
    }
    fn duel_ready(&self,id:u32,place:Place,tick:u32)->bool{
        self.tokens.get_slot(&id).is_some_and(|slot|{
            let g=&self.accounts.rows[slot];
            g.first_fish==FirstFish::Complete&&g.ferry_ticket.is_none()&&g.duel.ready(tick)
                &&!self.roles.contains_key(&id)&&place.still&&(place.layer==1||place.dock())
        })
    }
    fn register_fight(&mut self, f: &Fight) {
        self.casts.insert(f.owner,f.place);
        self.active_species.insert(f.species);
        debug_assert!(f.invites.is_empty());
    }
    fn unregister_fight(&mut self, f: &Fight) {
        self.casts.remove(f.owner,f.place);
        self.active_species.remove(f.species);
        for &target in f.invites.keys() {
            unindex_invite(&mut self.invited_by,target,f.owner);
        }
    }
    // Fixture-only species overrides must keep the new direct count exact.
    #[cfg(test)]
    fn fixture_species(&mut self, owner: u32, species: u8) -> &mut Fight {
        let f = self.fights.get_mut(&owner).unwrap();
        self.active_species.remove(f.species);
        f.species = species;
        self.active_species.insert(species);
        f
    }
    fn duel_pair(&self,id:u32,place:Place,target:u32,target_place:Option<Place>,tick:u32)->bool{
        id!=target&&self.duel_ready(id,place,tick)&&target_place.is_some_and(|p|place.near(p)&&self.duel_ready(target,p,tick))
            && !self.casts.occupied(place) && !target_place.is_some_and(|p|self.casts.occupied(p))
    }
    fn begin_duel(&mut self,owner:u32,rival:u32,place:Place,tick:u32,rng:&mut SplitMix64){
        let members=[owner,rival].into_iter().enumerate().map(|(i,id)|Member{
            id,role:if i==0{1}else{3},score:0,answer:None,breaks:0,misses:0,guard_used:false,applied_skills:0,contract_phases:0,
            skills:Default::default(),combat:self.accounts.rows[self.tokens.slot(&id)].combat_line(place.layer),recovery:crate::supplies::Uses::with_bonus(0),
        }).collect();
        for (id,role) in [(owner,1),(rival,3)]{
            self.cancel_trade(id,"Trade cancelled by duel.");
            (&mut self.accounts.rows[self.tokens.slot(&id)]).duel.begin(tick);
            self.roles.insert(id,(owner,role));self.changed.push(id);
        }
        let f=Fight{owner,line:self.next_round+1,cast_tick:tick,access:Access::Competitive,duel:true,tournament:None,ranking:None,contract:None,mastery_phases:None,ascended:false,party:None,guild:None,prestige:None,place,members,
            invites:Invitations::default(),departed:DepartedAccounts::default(),weight:120,value:0,species:1,region:None,roamer_window:None,
            remaining:crate::duel::ROUNDS,phase_max:crate::duel::ROUNDS,combat:None,combat_turn:0,attack:crate::combat::Attack::Steady,
            round:0,seed:0,kind:0,start:0,end:0,phase:0};
        self.round(f,tick,rng);
    }
    fn finish_duel(&mut self,f:Fight,completed:bool){
        use crate::duel::Outcome;
        self.unregister_fight(&f);
        self.deadlines.remove(&(f.end,f.round));
        let a=&f.members[0];let b=&f.members[1];
        let outcomes=if completed{crate::duel::result(a.score,b.score,(crate::duel::ROUNDS as u8).saturating_sub(a.misses),(crate::duel::ROUNDS as u8).saturating_sub(b.misses))}else{[Outcome::Incomplete;2]};
        for (i,m) in f.members.iter().enumerate(){
            let other=&f.members[1-i];let record=&mut (&mut self.accounts.rows[self.tokens.slot(&m.id)]).duel;
            record.finish(outcomes[i]);
            self.roles.remove(&m.id);self.changed.push(m.id);
            self.out.push((m.id,json!({"type":"duel_result","line":f.line,"opponent":other.id,"outcome":outcomes[i],"score":m.score,"opponent_score":other.score,"completed":completed,"record":record.row()})));
        }
    }
    fn guild_state(&mut self,id:u32,request:Option<u32>,message:Option<&str>){
        if let Some(session)=self.tokens.entry(&id){
            let g=&self.accounts.rows[session.slot];
            self.out.push((id,self.guilds.view(&session.token,&g.guild_account,g.first_fish==FirstFish::Complete,request,message)));
        }
    }
    fn guild_updates(&mut self,mut recipients:Vec<u32>,except:Option<u32>){
        recipients.sort_unstable();recipients.dedup();
        for id in recipients{if Some(id)!=except{self.guild_state(id,None,None);}}
    }
    fn guild_result(&mut self,id:u32,request:u32,result:Result<Vec<u32>,&'static str>,message:&'static str){
        match result{
            Ok(recipients)=>{self.guild_updates(recipients,Some(id));self.guild_state(id,Some(request),Some(message));}
            Err(reason)=>self.guild_state(id,Some(request),Some(reason)),
        }
    }
    fn party_state(&mut self,id:u32,request:Option<u32>,message:Option<&str>){
        if let Some(key)=self.tokens.get(&id){
            self.out.push((id,self.parties.view(key,request,message)));
        }
    }
    fn party_updates(&mut self,mut recipients:Vec<u32>,except:Option<u32>){
        recipients.sort_unstable();recipients.dedup();
        for id in recipients{if Some(id)!=except{self.party_state(id,None,None);}}
    }
    fn party_result(&mut self,id:u32,request:u32,result:Result<Vec<u32>,&'static str>,message:&'static str){
        match result{
            Ok(recipients)=>{self.party_updates(recipients,Some(id));self.party_state(id,Some(request),Some(message));}
            Err(reason)=>self.party_state(id,Some(request),Some(reason)),
        }
    }
    fn notice(&mut self, id: u32, text: &str) {
        self.out.emit(id, NoticeMessage { tag: "notice", text })
    }
    fn inventory(&mut self, id: u32) {
        self.out.inventory(id, &self.accounts.rows[self.tokens.slot(&id)]);
    }
    fn ecology(&mut self, id: u32) {
        self.out.ecology(id, &self.accounts.rows[self.tokens.slot(&id)]);
    }
    fn skiff(&mut self, id: u32) {
        self.out.skiff(id, &self.accounts.rows[self.tokens.slot(&id)]);
    }
    fn relics(&mut self, id: u32) {
        self.out.relics(id, &self.accounts.rows[self.tokens.slot(&id)]);
    }
    fn legendary_titles(&mut self, id: u32) {
        self.out.legendary_titles(id, &self.accounts.rows[self.tokens.slot(&id)]);
    }
    fn legendary_board(&mut self,id:u32,t:&crate::legendary::Trial,request:u32){
        let g=&self.accounts.rows[self.tokens.slot(&id)];
        self.out.push((id,json!({"type":"legendary_board","guest":t.guest,"request":request,"state":g.legendary.state(t,g.legendary_gate(t))})));
    }
    fn tavern_intel(&mut self, id: u32) {
        self.out.tavern_intel(id, &self.accounts.rows[self.tokens.slot(&id)]);
    }
    fn tavern_board(&mut self,id:u32,d:&crate::tavern::Inn,request:u32,tick:u32){
        let g=&self.accounts.rows[self.tokens.slot(&id)];
        self.out.push((id,json!({"type":"tavern_board","inn":d.id,"request":request,"window":crate::tavern::window(tick),"standing":g.village.standing()[d.region as usize],"charts":g.tavern.charts(),"grounds":g.secret_grounds,"served":g.tavern.served(d.region,tick),"favor":g.tavern.favor_row(d.id)})));
    }
    fn association_board(&mut self,id:u32,region:u8,request:u32,tick:u32){
        let g=&self.accounts.rows[self.tokens.slot(&id)];
        self.out.push((id,json!({"type":"association_board","region":region,"request":request,"window":crate::association::window(tick),"rows":g.association.rows(tick),"standing":g.village.standing(),"rival":g.association.rival_row(region,tick)})));
    }
    fn trade_wallet(&self,id:u32)->crate::trade::Wallet<'_>{
        let g=&self.accounts.rows[self.tokens.slot(&id)];
        crate::trade::Wallet{cash:g.cash,materials:g.material,revision:g.bag_revision,bag:&g.bag}
    }
    fn trade_state(&mut self,id:u32,request:Option<u32>,tick:u32,message:Option<&str>){
        if let Some(slot)=self.tokens.get_slot(&id){
            let g=&self.accounts.rows[slot];
            self.out.push((id,json!({"type":"trade_state","request":request,"serial":self.trades.serial,"licensed":g.first_fish==FirstFish::Complete,
                "coins":g.cash.min(u64::from(crate::trade::MAX_COINS)),"materials":g.material.min(crate::trade::MAX_MATERIALS),
                "session":self.trades.current(id,tick),"message":message})));
        }
    }
    fn cancel_trade(&mut self,id:u32,reason:&str){
        if let Some(s)=self.trades.clear(id){
            for who in s.players{self.trade_state(who,None,0,Some(reason));}
        }
    }
    fn expire_trade(&mut self,id:u32,tick:u32){
        if let Some(s)=self.trades.expire(id,tick){
            for who in s.players{self.trade_state(who,None,tick,Some("Trade expired. Nothing was transferred."));}
        }
    }
    fn trade_ready(&self,id:u32,p:Place)->bool{
        p.still&&matches!(p.layer,0|3)&&!self.roles.contains_key(&id)&&self.tokens.get_slot(&id).is_some_and(|slot|{
            let g=&self.accounts.rows[slot];g.first_fish==FirstFish::Complete&&g.ferry_ticket.is_none()
        })
    }
    fn trade_pair(&self,id:u32,p:Place,target:u32,other:Option<Place>)->bool{
        id!=target&&self.trade_ready(id,p)&&other.is_some_and(|q|p.near(q)&&self.trade_ready(target,q))
    }
    fn trade_plan(&self,s:&crate::trade::Session)->Result<[crate::trade::Delta;2],&'static str>{
        crate::trade::plan([self.trade_wallet(s.players[0]),self.trade_wallet(s.players[1])],s.offers)
    }
    fn trade_apply(&mut self,s:&crate::trade::Session,deltas:[crate::trade::Delta;2]){
        // Both deltas were checked against the same worker-owned snapshot.
        // The worker is single-threaded; no commands interleave the two writes.
        for (id,d) in s.players.into_iter().zip(deltas){
            let g=&mut self.accounts.rows[self.tokens.slot(&id)];
            if let Some(slot)=d.remove{g.bag.remove(slot);}
            if let Some(item)=d.incoming{g.bag.push(item);}
            g.bag_revision=d.revision;g.cash=d.cash;g.material=d.materials;
        }
    }
    fn live_charter(&self,key:&str)->Option<crate::crew_contract::Charter>{
        let identity=self.parties.identity(key)?;
        let (leader,_)=self.parties.charter_roster(key)?;
        self.accounts.get(leader)?.contracts.charter.filter(|c|c.current(Some(identity)))
    }
    fn contract_start(&self,key:&str,species:u8)->Option<crate::crew_contract::Run>{
        let signed=self.accounts[key].contracts.signed?;
        if crate::crew_contract::definition(signed.contract)?.species!=species||self.live_charter(key)!=Some(signed){return None;}
        let (_,roster)=self.parties.charter_roster(key)?;
        let enrolled=roster.into_iter().filter(|k|self.accounts.get(*k).is_some_and(|g|g.first_fish==FirstFish::Complete&&g.contracts.signed==Some(signed))).map(str::to_owned).collect();
        crate::crew_contract::Run::start(signed,key,species,enrolled)
    }
    fn contract_board(&mut self,id:u32,request:u32,message:Option<&str>){
        let key=&self.tokens[&id];let g=&self.accounts[key];
        let (party,revision)=self.parties.identity(key).unwrap_or((0,0));
        let offer=self.live_charter(key);
        let roster=self.parties.charter_roster(key);
        let (leader,members,signed)=roster.map_or((false,0,0),|(leader,roster)|{
            let signed=offer.map_or(0,|c|roster.iter().filter(|k|self.accounts.get(**k).is_some_and(|a|a.contracts.signed==Some(c))).count());
            (leader==key.as_str(),roster.len(),signed)
        });
        self.out.push((id,json!({"type":"contract_board","request":request,"party":party,"revision":revision,"leader":leader,"members":members,
            "licensed":g.first_fish==FirstFish::Complete,"offer":offer,"signed":offer.is_some()&&g.contracts.signed==offer,"signers":signed,"masks":g.contracts.masks(),"message":message})));
    }
    fn contract_publish(&mut self,id:u32,party:u32,revision:u32,previous:u32,contract:u8)->Result<&'static str,&'static str>{
        let key=&self.tokens[&id];
        if self.parties.identity(key)!=Some((party,revision)){return Err("Party changed. Refresh the charter.");}
        let (leader,roster)=self.parties.charter_roster(key).ok_or("Create a party first.")?;
        if leader!=key.as_str(){return Err("Only the party leader can publish a charter.");}
        if self.live_charter(key).map_or(0,|c|c.nonce)!=previous{return Err("Charter changed. Refresh before publishing.");}
        if contract==0{
            if previous==0{return Err("No charter to close.");}
            let b=&mut self.accounts.get_mut(key).unwrap().contracts;b.charter=None;b.signed=None;
            return Ok("Charter closed. Earned rewards remain available.");
        }
        if roster.len()<2||self.accounts[key].first_fish!=FirstFish::Complete{return Err("A licensed leader and at least two party members are required.");}
        if crate::crew_contract::definition(contract).is_none(){return Err("Unknown contract.");}
        let nonce=self.next_charter.checked_add(1).ok_or("Charter ID limit reached.")?;
        self.next_charter=nonce;
        let charter=crate::crew_contract::Charter{party,revision,nonce,contract};
        let b=&mut self.accounts.get_mut(key).unwrap().contracts;b.charter=Some(charter);b.signed=Some(charter);
        Ok("Charter published and signed by the leader.")
    }
    fn contract_sign(&mut self,id:u32,party:u32,revision:u32,nonce:u32,accept:bool)->Result<&'static str,&'static str>{
        let key=&self.tokens[&id];let c=self.live_charter(key).filter(|c|c.identity()==(party,revision)&&c.nonce==nonce).ok_or("Charter changed. Refresh before signing.")?;
        let g=self.accounts.get_mut(key).unwrap();
        if accept&&g.first_fish!=FirstFish::Complete{return Err("Complete the first-catch tutorial before signing.");}
        if !accept&&g.contracts.signed!=Some(c){return Err("You have not signed this charter.");}
        g.contracts.signed=if accept{Some(c)}else{None};
        Ok(if accept{"Charter signed. Join a qualifying private line."}else{"Signature withdrawn."})
    }
    fn contract_changed(&mut self,id:u32){
        let key=&self.tokens[&id];
        if let Some((party,revision))=self.parties.identity(key){
            if let Some(ids)=self.parties.online_members(party,key){
                for other in ids.into_iter().filter(|&other|other!=id){
                    self.out.push((other,json!({"type":"contract_changed","party":party,"revision":revision})));
                }
            }
        }
    }
    fn contract_qualified(&self,f:&Fight,winner:u32)->Option<u8>{
        let run=f.contract.as_ref()?;
        let key=&self.tokens[&f.owner];
        let members=CrewRows::build(&f.members,stack_crew_rows(),|m|{
            let k=&self.tokens[&m.id];
            crate::crew_contract::Participant{key:k.as_str(),role:m.role,score:m.score,phases:m.contract_phases,
                signed:self.accounts[k].contracts.signed==Some(run.charter)&&self.parties.identity(k)==Some(run.charter.identity())}
        });
        if run.qualifies(self.live_charter(key),f.species,winner==f.owner,!f.departed.is_empty(),&members){Some(run.charter.contract)}else{None}
    }
    fn ranking_board(&mut self,id:u32,category:crate::ranking::Category,request:u32,tick:u32,message:Option<&str>){
        let key=&self.tokens[&id];let g=&self.accounts[key];
        let identity=self.parties.identity(key);
        let team_status=self.rankings.team_status(key,identity,tick);
        let team_ready=if category==crate::ranking::Category::Crew&&team_status==0{
            self.parties.ranking_roster(key).is_some_and(|(_,_,roster)|roster.iter().all(|k|self.accounts.get(k).is_some_and(|a|a.first_fish==FirstFish::Complete)))
        }else{false};
        self.out.push((id,json!({"type":"ranking_board","request":request,"season":crate::ranking::season(tick),"category":category,
            "eligible":g.first_fish==FirstFish::Complete,"team_status":team_status,"team_ready":team_ready,"career":g.ranking_career.row(),
            "board":self.rankings.board(key,category,tick),"message":message})));
    }
    fn tournament_board(&mut self,id:u32,region:u8,request:u32,tick:u32,message:Option<&str>){
        let key=&self.tokens[&id];let g=&self.accounts[key];let (window,phase,_)=crate::tournament::schedule(region,tick);
        self.out.push((id,json!({"type":"tournament_board","region":region,"request":request,"window":window,"phase":phase,
            "eligible":g.first_fish==FirstFish::Complete&&g.association.member(region),"board":self.tournaments.board(key,region,tick),"message":message})));
    }
    fn festival_board(&mut self,id:u32,region:u8,request:u32,tick:u32){
        let Some(s)=crate::festival::schedule(region,tick)else{return;};
        let g=&self.accounts.rows[self.tokens.slot(&id)];
        self.out.push((id,json!({"type":"festival_board","region":region,"request":request,"window":s.window,"active":s.active,"row":g.festivals.row(region,tick),"standing":g.village.standing()[region as usize]})));
    }
    fn starter_board(&mut self,id:u32,village:u8,request:u32,tick:u32){
        let g=&self.accounts.rows[self.tokens.slot(&id)];let w=crate::starter_economy::window(tick);
        self.out.push((id,json!({"type":"starter_board","village":village,"request":request,"window":w,"row":g.starter.row(village,w)})));
    }
    fn village_board(&mut self,id:u32,region:u8,request:u32,tick:u32){
        let book=&self.accounts.rows[self.tokens.slot(&id)].village;let window=crate::village::window(tick);
        self.out.push((id,json!({"type":"village_board","region":region,"request":request,"window":window,"standing":book.standing(),"claimed":book.claimed(region,window)})));
    }
    fn voyage_board(&mut self,id:u32,request:u32,tick:u32){
        let g=&self.accounts.rows[self.tokens.slot(&id)];
        self.out.push((id,json!({"type":"voyage_board","request":request,"tick":tick,"licensed":g.first_fish==FirstFish::Complete,"rows":g.voyages.rows(tick)})));
    }
    fn prestige_ready(g:&Gear)->bool{g.first_fish==FirstFish::Complete&&g.crown.mask(&g.progression,g.bosses.ascended(),true)==31&&g.mastery_collections.claimed()==127}
    fn prestige_board(&mut self,id:u32,request:u32,message:Option<&str>){
        let g=&self.accounts.rows[self.tokens.slot(&id)];
        self.out.push((id,json!({"type":"prestige_board","request":request,"qualified":Self::prestige_ready(g),"record":g.prestige.snapshot(),"message":message})));
    }
    fn career_board(&mut self,id:u32,request:u32){
        let g=&self.accounts.rows[self.tokens.slot(&id)];
        let totals=crate::career::Totals::from_records(&g.records,g.bosses.ascended());
        self.out.push((id,json!({"type":"career_board","request":request,"licensed":g.first_fish==FirstFish::Complete,"progress":g.career.progress(totals),"claimed":g.career.claimed(),"active":g.career.active(),"revision":g.career.revision()})));
    }
    fn atlas_records(&mut self,id:u32,region:u8,request:u32){
        if region>=6{return;}
        let book=&self.accounts.rows[self.tokens.slot(&id)].records;
        self.out.push((id,json!({"type":"atlas_records","region":region,"request":request,"rows":book.rows(region),"counts":book.counts(),"claimed":book.claimed(),"summary":book.summary()})));
    }
    fn spirit(&mut self, id: u32) {
        self.out.spirit(id, &self.accounts.rows[self.tokens.slot(&id)]);
    }
    fn supplies(&mut self, id: u32) {
        self.out.supplies(id, &self.accounts.rows[self.tokens.slot(&id)]);
    }
    fn progression(&mut self, id: u32) {
        self.out.progression(id, &self.accounts.rows[self.tokens.slot(&id)]);
    }
    fn skill_snapshot(round:u64,m:&Member,g:&Gear)->SkillMessage {
        SkillMessage { tag:"skill_state", round, focus:m.skills.focus, ready:m.skills.ready,
            armed:m.skills.armed, evolved:m.skills.armed_evolved, streak:m.skills.streak,
            ward:m.skills.ward, last_applied:m.skills.last_applied, damage:m.breaks,
            misses:m.misses, damage_limit:g.line_limit() }
    }
    fn combat_snapshot(f:&Fight,m:&Member,g:&Gear)->CombatMessage {
        CombatMessage { stamina:f.remaining, stamina_max:f.phase_max.max(f.remaining),
            intensity:f.combat.map_or(0,|p|p.intensity), attack:f.attack, line:m.combat,
            damage:m.breaks, damage_limit:g.line_limit(), recovery:[m.recovery.total,u8::from(m.recovery.this_round)],
            recovery_limit:m.recovery.limit() }
    }
    // Inspect and join use the same live admission rule. The line's mode and
    // party ID are fixed at cast. Party membership is checked again at joining.
    fn admission(&self,f:&Fight,id:u32,place:Place,tick:u32)->Result<u8,&'static str>{
        if f.duel{return Err("A consensual duel is closed to other anglers.");}
        if f.place.layer==2{
            let zone=crate::species::depth_zone(f.place.x,f.place.y).ok_or("Outside the trench.")?;
            self.accounts.rows[self.tokens.slot(&id)].depth_access(zone)?;
        }
        if self.roles.contains_key(&id){return Err("Leave your current line first.");}
        if !place.near(f.place){return Err("Move within 40 units on the same layer.");}
        let key=&self.tokens[&id];
        if f.departed.contains(&self.tokens,id){return Err("You have already left this encounter.");}
        if f.departed.len()>=MAX_DEPARTED{return Err("This line has reached its replacement limit.");}
        let invited=f.invites.get(&id).is_some_and(|&end|tick<end)&&self.permits_invite(f.owner,id);
        let reserved=f.invites.values().filter(|&&end|tick<end).count();
        if f.members.len()>=5||(!invited&&f.members.len()+reserved>=5){return Err("That line has no unreserved slot.");}
        match f.access{
            Access::Public=>Ok(if invited{2}else{3}),
            Access::Competitive=>Ok(3),
            Access::Private=>{
                let allied=f.party.is_some_and(|p|self.parties.contains(p,&self.tokens[&f.owner])&&self.parties.contains(p,key));
                if invited||allied{Ok(2)}else{Err("Private line. An owner invitation or membership in the original party is required.")}
            }
        }
    }
    fn inspect_line(&mut self,id:u32,place:Place,target:u32,request:u32,tick:u32){
        let result=self.fights.get(&target).filter(|f|place.near(f.place)).map(|f|{
            let (role,reason)=match self.admission(f,id,place,tick){Ok(role)=>(role,"Ready to join."),Err(reason)=>(0,reason)};
            json!({"type":"line_access","target":target,"request":request,"line":f.line,"mode":f.access,"role":role,"reason":reason,"slots":f.members.len(),"reserved":f.invites.values().filter(|&&end|tick<end).count()})
        }).unwrap_or_else(||json!({"type":"line_access","target":target,"request":request,"line":null,"mode":null,"role":0,"reason":"That line is gone or out of reach.","slots":0,"reserved":0}));
        self.out.push((id,result));
    }
    fn crew_plan(f:&Fight)->Option<CrewPlan>{
        if f.duel||!f.members.iter().any(|m|m.role==2)||!f.members.iter().any(|m|m.role!=3&&m.skills.armed!=0){return None;}
        let mut plan=CrewPlan { rows:[[0;2];5], len:0 };
        for m in f.members.iter().filter(|m|m.role!=3) {
            plan.rows[plan.len]=[m.id,u32::from(m.skills.armed)];plan.len+=1;
        }
        Some(plan)
    }
    fn broadcast(&mut self, f: &Fight) {
        let mut ranks = [[0u32;3];5];
        for (row,m) in ranks.iter_mut().zip(&f.members) {
            *row=[m.id,u32::from(m.role),m.score];
        }
        let members=&ranks[..f.members.len()];
        let boss=crate::bosses::by_species(f.species).map_or(0,|b|b.id);
        let plan=Self::crew_plan(f);
        let restricted=f.access!=Access::Public;
        // Only share an encoded frame when every optional field is common.
        // Skill messages remain recipient-specific and interleaved as before.
        let share=f.members.len()>1 && plan.is_none() && f.contract.is_none()
            && f.mastery_phases.is_none() && f.combat.is_none();
        let mut common:Option<Vec<u8>>=None;
        for (i,m) in f.members.iter().enumerate() {
            let g=&self.accounts.rows[self.tokens.slot(&m.id)];
            if common.is_some() {
                if i+1==f.members.len() {
                    self.out.emit_frame(m.id,common.take().unwrap());
                }else{
                    self.out.copy_frame(m.id,common.as_ref().unwrap());
                }
            } else {
                let message=FightMessage {
                tag:"fight",owner:f.owner,members,round:f.round,seed:f.seed,kind:f.kind,
                phase:f.phase,start:f.start,end:f.end,remaining:f.remaining,weight:f.weight,
                species:f.species,boss,
                crew_plan:if m.role!=3 {plan.as_ref().map(CrewPlan::as_slice)} else {None},
                access:restricted.then_some(f.access),line:restricted.then_some(f.line),
                duel:f.duel.then_some(true),ascended:f.ascended.then_some(true),
                contract_run:f.contract.as_ref().map(|run|(run.charter.contract,m.contract_phases,run.combo)),
                mastery_run:if m.id==f.owner {f.mastery_phases.map(|phases|(phases,f.members.len()==1&&f.departed.is_empty()&&m.misses==0))} else {None},
                combat:f.combat.is_some().then(||Self::combat_snapshot(f,m,g)),
                };
                if share {
                    let bytes=self.out.encode(&message);
                    self.out.copy_frame(m.id,&bytes);
                    common=Some(bytes);
                } else {
                    self.out.emit(m.id,message);
                }
            }
            if !f.duel&&(g.skill_loadout.any()||g.progression.attributes!=[0;5]||g.progression.stance!=0){
                self.out.emit(m.id,Self::skill_snapshot(f.round,m,g));
            }
        }
    }
    #[cfg(test)]
    fn legacy_skill_snapshot(round:u64,m:&Member,g:&Gear)->Value{
        json!({"type":"skill_state","round":round,"focus":m.skills.focus,"ready":m.skills.ready,"armed":m.skills.armed,"evolved":m.skills.armed_evolved,"streak":m.skills.streak,"ward":m.skills.ward,"last_applied":m.skills.last_applied,"damage":m.breaks,"misses":m.misses,"damage_limit":g.line_limit()})
    }
    #[cfg(test)]
    fn legacy_combat_snapshot(f:&Fight,m:&Member,g:&Gear)->Value{
        json!({"stamina":f.remaining,"stamina_max":f.phase_max.max(f.remaining),
            "intensity":f.combat.map_or(0,|p|p.intensity),"attack":f.attack,"line":m.combat,
            "damage":m.breaks,"damage_limit":g.line_limit(),"recovery":[m.recovery.total,u8::from(m.recovery.this_round)],"recovery_limit":m.recovery.limit()})
    }
    #[cfg(test)]
    fn legacy_crew_plan(f:&Fight)->Option<Vec<[u32;2]>>{
        if f.duel||!f.members.iter().any(|m|m.role==2)||!f.members.iter().any(|m|m.role!=3&&m.skills.armed!=0){return None;}
        Some(f.members.iter().filter(|m|m.role!=3).map(|m|[m.id,u32::from(m.skills.armed)]).collect())
    }
    #[cfg(test)]
    fn legacy_broadcast(&self, f: &Fight) -> Vec<(u32, Value)> {
        let mut out = Vec::new();
        let ranks: Vec<_> = f
            .members
            .iter()
            .map(|m| [m.id, m.role as u32, m.score])
            .collect();
        let msg = json!({"type":"fight","owner":f.owner,"members":ranks,"round":f.round,"seed":f.seed,"kind":f.kind,"phase":f.phase,"start":f.start,"end":f.end,"remaining":f.remaining,"weight":f.weight,"species":f.species,"boss":crate::bosses::by_species(f.species).map_or(0,|b|b.id)});
        let plan=Self::legacy_crew_plan(f);
        for m in &f.members {
            let g=&self.accounts.rows[self.tokens.slot(&m.id)];
            let mut personal=msg.clone();
            if m.role!=3{if let Some(plan)=&plan{personal["crew_plan"]=json!(plan);}}
            if f.access!=Access::Public{personal["access"]=json!(f.access);personal["line"]=json!(f.line);}
            if f.duel{personal["duel"]=json!(true);}
            if f.ascended{personal["ascended"]=json!(true);}
            if let Some(run)=&f.contract{personal["contract_run"]=json!([run.charter.contract,m.contract_phases,run.combo]);}
            if m.id==f.owner{if let Some(phases)=f.mastery_phases{personal["mastery_run"]=json!([phases,f.members.len()==1&&f.departed.is_empty()&&m.misses==0]);}}
            if f.combat.is_some(){personal["combat"]=Self::legacy_combat_snapshot(f,m,g);}
            out.push((m.id,personal));
            if !f.duel&&(g.skill_loadout.any()||g.progression.attributes!=[0;5]||g.progression.stance!=0){out.push((m.id,Self::legacy_skill_snapshot(f.round,m,g)));}
        }
        out
    }

    fn round(&mut self, mut f: Fight, tick: u32, rng: &mut SplitMix64) {
        if f.round == 0 { self.register_fight(&f); }
        self.next_round += 1;
        f.round = self.next_round;
        if f.duel{f.kind=crate::duel::CHECKS[(crate::duel::ROUNDS-f.remaining) as usize];}else{
            let gear = &mut self.accounts.rows[self.tokens.slot(&f.owner)];
            f.kind = gear.next_check(rng);
        }
        f.seed = rng.below(match f.kind { 0 => 64, 2 => 729, 3 | 4 => 65536, _ => unreachable!("retired check kind") }) as u16;
        f.attack=f.combat.map_or(crate::combat::Attack::Steady,|p|if f.ascended{p.attack_variant(f.phase,f.combat_turn,true)}else{p.attack(f.phase,f.combat_turn)});
        f.combat_turn=f.combat_turn.saturating_add(1);
        f.start = tick + 8;
        f.end = f.start + check_limit(f.kind) as u32 + 4;
        for m in &mut f.members {
            m.answer = None;
            m.combat.next_round();m.recovery.this_round=false;
        }
        self.deadlines.insert((f.end, f.round), f.owner);
        self.broadcast(&f);
        self.fights.insert(f.owner, f);
    }
    pub fn act(
        &mut self,
        id: u32,
        place: Place,
        target_place: Option<Place>,
        action: Action,
        tick: u32,
        shoal: bool,
        rng: &mut SplitMix64,
    ) {
        // The world handles chat via its separately bounded submission path.
        if matches!(&action,Action::Chat{..}){return;}
        if !self.tokens.contains_key(&id) {
            let requested = match &action {
                Action::Resume { token: Some(key) } => Some(key),
                _ => None,
            };
            let restored = requested.and_then(|key| self.accounts.slot(key));
            if requested.is_some() {
                if restored.is_some_and(|slot| self.accounts.online[slot]) {
                    self.waiting.insert(id);
                    self.out.push((id, json!({"type":"busy"})));
                    return;
                }
                self.waiting.remove(&id);
            }
            if self.waiting.contains(&id) { return; }

            let (key, slot) = if let Some(slot) = restored {
                (requested.expect("resume token").clone(), slot)
            } else {
                // Reuse OS entropy descriptor; never alias a saved account
                // even in the extremely unlikely event of a token collision.
                let key = loop {
                    let mut buf=[0u8;16];
                    self.random.get_or_insert_with(|| std::fs::File::open("/dev/urandom").expect("OS random"))
                        .read_exact(&mut buf).expect("OS random");
                    let key=encode_token(buf);
                    if self.accounts.slot(&key).is_none() { break key; }
                };
                #[cfg(not(feature="devtools"))]
                let gear=Gear::default();
                #[cfg(feature="devtools")]
                let gear=if self.dev_mode {Gear::dev_everything()} else {Gear::default()};
                let slot=self.accounts.insert(key.clone(),gear);
                (key,slot)
            };
            self.accounts.online[slot]=true;
            self.tokens.insert(id,key,slot);
            self.out.emit(id, TokenMessage{tag:"token",token:&self.tokens[&id]});
            // Only an existing party generates a reconnect push. Solo accounts
            // get their first party snapshot on demand when opening the social UI.
            let affected=self.parties.connect(&self.tokens[&id],id);
            self.party_updates(affected,None);
            let affected=self.guilds.connect(&self.tokens[&id],id);
            self.guild_updates(affected,None);
            #[cfg(feature="devtools")]
            if self.dev_mode{self.out.push((id,json!({"type":"dev_mode","enabled":true})));}
            let fresh = restored.is_none();
            #[cfg(feature="devtools")]
            let fresh = fresh && !self.dev_mode;
            if fresh {
                self.out.fresh_snapshot(id);
            } else {
                self.out.snapshot(id, &self.accounts.rows[slot]);
            }
            if matches!(action, Action::Resume { .. }) { return; }
        }
        match action {
            Action::Resume { .. } => self.out.snapshot(id, &self.accounts.rows[self.tokens.slot(&id)]),
            Action::Chat{..}=>unreachable!("chat uses dedicated input"),
            Action::SafetyBoard{request}|Action::SafetySet{request,..}|Action::SafetyIgnore{request,..}|Action::SafetyUnignore{request,..}=>{
                let key=&self.tokens[&id];
                if !self.accounts.get_mut(key).unwrap().safety.allow(tick){return self.notice(id,"Safety: Wait one second before another request.");}
                let result=match action{
                    Action::SafetyBoard{..}=>Ok("Social preferences synchronized."),
                    Action::SafetySet{revision,invites,local_chat,..}=>self.accounts.get_mut(key).unwrap().safety.set(revision,invites,local_chat).map(|_|"Social preferences saved."),
                    Action::SafetyIgnore{revision,target,name,..}=>{
                        if target==id||!target_place.is_some_and(|p|p.near(place)){Err("Choose a nearby angler on the same layer.")}
                        else if let Some(other)=self.tokens.get(&target).cloned(){self.accounts.get_mut(key).unwrap().safety.ignore(revision,&other,&name).map(|_|"Angler ignored.")}
                        else{Err("Angler unavailable.")}
                    }
                    Action::SafetyUnignore{revision,slot,..}=>self.accounts.get_mut(key).unwrap().safety.unignore(revision,slot).map(|_|"Ignore entry removed."),
                    _=>unreachable!(),
                };
                self.safety_board(id,request,Some(match result{Ok(s)|Err(s)=>s}));
            }
            Action::DuelBoard{request}=>self.duel_board(id,Some(request),tick,None),
            Action::DuelInvite{target,request}=>{
                if !(&mut self.accounts.rows[self.tokens.slot(&id)]).duel.invite(tick){return self.duel_board(id,Some(request),tick,Some("Wait five seconds between duel requests."));}
                if !self.can_invite(id,target,tick)||!self.duel_pair(id,place,target,target_place,tick){return self.duel_board(id,Some(request),tick,Some("Both anglers must accept invitations, be eligible and nearby."));}
                match self.duels.invite(id,target,tick){
                    Ok(_)=>{self.received_invite(target,tick);self.duel_board(target,None,tick,Some("A nearby angler challenges you."));self.duel_board(id,Some(request),tick,Some("Duel invitation sent."));}
                    Err(reason)=>self.duel_board(id,Some(request),tick,Some(reason)),
                }
            }
            Action::DuelAnswer{target,nonce,accept,request}=>{
                let offer=match self.duels.answer(id,target,nonce,accept,tick){
                    Ok(o)=>o,Err(reason)=>return self.duel_board(id,Some(request),tick,Some(reason)),
                };
                if !accept{
                    self.duels.clear(id);self.duel_board(target,None,tick,Some("Duel invitation declined or cancelled."));
                    return self.duel_board(id,Some(request),tick,Some("Duel invitation closed."));
                }
                if !self.permits_invite(target,id)||!self.duel_pair(id,place,target,target_place,tick){
                    self.duels.clear(id);self.duel_board(target,None,tick,Some("Duel unavailable. Invite again when ready."));
                    return self.duel_board(id,Some(request),tick,Some("Both anglers must still be eligible and nearby."));
                }
                self.duels.clear(id);
                self.begin_duel(offer.from,offer.to,target_place.expect("verified challenger"),tick,rng);
                self.duel_board(id,Some(request),tick,Some("Duel started."));self.duel_board(target,None,tick,Some("Duel started."));
            }
            Action::GuildBoard{request}|Action::GuildCreate{request,..}|Action::GuildInvite{request,..}|Action::GuildAnswer{request,..}|Action::GuildManage{request,..}|Action::GuildClaim{request,..}=>{
                let write=!matches!(&action,Action::GuildBoard{..});
                if !(&mut self.accounts.rows[self.tokens.slot(&id)]).guild_account.allow(tick,write){
                    return self.guild_state(id,Some(request),Some("Wait one second before another guild request."));
                }
                if !write{return self.guild_state(id,Some(request),None);}
                if !place.still||self.roles.contains_key(&id){return self.guild_state(id,Some(request),Some("Stand still outside fishing to manage your guild."));}
                let licensed=self.licensed(id);
                // Decline or leave is allowed even after a developer license reset.
                if !licensed&&!matches!(&action,Action::GuildAnswer{accept:false,..}|Action::GuildManage{operation:crate::party::Manage::Leave,..}){
                    return self.guild_state(id,Some(request),Some("Complete the first-catch tutorial first."));
                }
                match action{
                    Action::GuildCreate{name,..}=>{
                        let result=self.guilds.create(&self.tokens[&id],id,name,tick);
                        self.guild_result(id,request,result,"Guild founded.");
                    }
                    Action::GuildInvite{guild,revision,target,..}=>{
                        let result=if target==id||!self.can_invite(id,target,tick)||!target_place.is_some_and(|p|p.near(place))||!self.licensed(target){
                            Err("Invite a licensed angler within 40 world units on the same layer.")
                        }else if let Some(key)=self.tokens.get(&target){
                            self.guilds.invite(&self.tokens[&id],guild,revision,key,target,id,tick)
                        }else{Err("That angler is unavailable.")};
                        if result.is_ok(){self.received_invite(target,tick);}
                        self.guild_result(id,request,result,"Guild invitation sent.");
                    }
                    Action::GuildAnswer{guild,nonce,accept,..}=>{
                        if accept&&self.guilds.inviter(&self.tokens[&id],guild,nonce).is_some_and(|from|!self.permits_invite(from,id)){
                            let result=self.guilds.answer(&self.tokens[&id],id,guild,nonce,false,tick);
                            return self.guild_result(id,request,result,"Invitation no longer permitted.");
                        }
                        let result=self.guilds.answer(&self.tokens[&id],id,guild,nonce,accept,tick);
                        self.guild_result(id,request,result,if accept{"Joined the guild."}else{"Invitation declined."});
                    }
                    Action::GuildManage{guild,revision,operation,seat,..}=>{
                        let result=self.guilds.manage(&self.tokens[&id],guild,revision,operation,seat);
                        self.guild_result(id,request,result,match operation{
                            crate::party::Manage::Leave=>"Left the guild.",crate::party::Manage::Kick=>"Member removed.",crate::party::Manage::Transfer=>"Leadership transferred.",crate::party::Manage::Disband=>"Guild disbanded.",
                        });
                    }
                    Action::GuildClaim{guild,revision,tier,..}=>{
                        let key=&self.tokens[&id];let g=self.accounts.get_mut(key).unwrap();
                        let result=self.guilds.claim(key,guild,revision,tier,licensed,&mut g.guild_account,&mut g.cash,&mut g.material);
                        if result.is_ok(){self.inventory(id);}
                        self.guild_state(id,Some(request),Some(match result{Ok(())=>"Guild milestone reward claimed.",Err(reason)=>reason}));
                    }
                    _=>unreachable!(),
                }
            }
            Action::PartyBoard{request}=>self.party_state(id,Some(request),None),
            Action::PartyCreate{request}=>{
                let result=self.parties.create(&self.tokens[&id],id,tick);
                self.party_result(id,request,result,"Party formed.");
            }
            Action::PartyInvite{party,revision,target,request}=>{
                let result=if target==id||!self.can_invite(id,target,tick)||!target_place.is_some_and(|p|p.near(place)){
                    Err("Invite an angler within 40 world units on the same layer.")
                }else if let Some(key)=self.tokens.get(&target){
                    self.parties.invite(&self.tokens[&id],party,revision,key,target,id,tick)
                }else{Err("That angler has not connected to the fishing server.")};
                if result.is_ok(){self.received_invite(target,tick);}
                self.party_result(id,request,result,"Party invitation sent.");
            }
            Action::PartyAnswer{party,nonce,accept,request}=>{
                if accept&&self.parties.inviter(&self.tokens[&id],party,nonce).is_some_and(|from|!self.permits_invite(from,id)){
                    let result=self.parties.answer(&self.tokens[&id],id,party,nonce,false,tick);
                    return self.party_result(id,request,result,"Invitation no longer permitted.");
                }
                let result=self.parties.answer(&self.tokens[&id],id,party,nonce,accept,tick);
                self.party_result(id,request,result,if accept{"Joined the party."}else{"Invitation declined."});
            }
            Action::PartyManage{party,revision,operation,seat,request}=>{
                let result=self.parties.manage(&self.tokens[&id],party,revision,operation,seat);
                self.party_result(id,request,result,match operation{
                    crate::party::Manage::Leave=>"Left the party.",
                    crate::party::Manage::Kick=>"Member removed.",
                    crate::party::Manage::Transfer=>"Leadership transferred.",
                    crate::party::Manage::Disband=>"Party disbanded.",
                });
            }
            Action::SetStance { revision, school } => {
                if !place.still || self.roles.contains_key(&id) {
                    return self.notice(id,"Rank: Stand still outside a fishing encounter.");
                }
                let p=&mut (&mut self.accounts.rows[self.tokens.slot(&id)]).progression;
                if let Err(reason)=p.set_stance(revision,school){
                    self.progression(id);
                    return self.notice(id,&format!("Rank: {reason}"));
                }
                self.progression(id);
                self.notice(id,"Rank: School stance confirmed.");
            }
            Action::SetBuild { revision, attributes } => {
                if !place.still || self.roles.contains_key(&id) {
                    return self.notice(id,"Rank: Stand still outside a fishing encounter.");
                }
                let p=&mut (&mut self.accounts.rows[self.tokens.slot(&id)]).progression;
                if let Err(reason)=p.set_build(revision,attributes,place.shop()||place.village_head()) {
                    self.progression(id);
                    return self.notice(id,&format!("Rank: {reason}"));
                }
                self.progression(id);
                self.notice(id,"Rank: Attribute allocation confirmed.");
            }
            Action::Breakthrough { rank } => {
                if !place.still || self.roles.contains_key(&id) {
                    return self.notice(id,"Rank: Stand still outside a fishing encounter.");
                }
                let p=&mut (&mut self.accounts.rows[self.tokens.slot(&id)]).progression;
                if let Err(reason)=p.breakthrough(rank) {
                    return self.notice(id,&format!("Rank: {reason}"));
                }
                self.progression(id);self.inventory(id);
                if rank==8{self.legendary_titles(id);}
                self.notice(id,"Rank: Breakthrough achieved!");
            }
            #[cfg(feature="devtools")]
            Action::DevPreset { preset } => {
                if !self.dev_mode{return self.notice(id,"Developer mode disabled.");}
                if self.roles.contains_key(&id)||!place.still{return self.notice(id,"Dev: Stop and leave your line first.");}
                use crate::dev::Preset;
                if matches!(preset,Preset::Fresh)&&place.layer!=0{return self.notice(id,"Dev: Jump to Ternhaven before resetting to a new player.");}
                if matches!(preset,Preset::Progression)&&place.layer==2{return self.notice(id,"Dev: Surface or jump to a harbor before resetting progression.");}
                self.cancel_trade(id,"Trade cancelled by developer reset.");
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if matches!(preset,Preset::Bosses){
                    g.bosses=crate::bosses::Record::default();
                    self.inventory(id);self.legendary_titles(id);return self.notice(id,"Dev: First-clear records and boss cooldowns reset.");
                }
                let (ferry_order,supply_orders,bag_revision,build_revision,kit_revision,supplies_revision,skiff_revision)=(g.ferry_order,g.supply_orders,g.bag_revision,g.progression.build_revision,g.tackle.revision,g.supplies.revision,g.skiff.revision);
                let spirit_revision=g.spirit.revision;let chat=std::mem::take(&mut g.chat);let duel=std::mem::take(&mut g.duel);let ranking_career=g.ranking_career;let ranking_read=g.ranking_read;let contracts=std::mem::take(&mut g.contracts);let trade_rate=std::mem::take(&mut g.trade_rate);let safety=std::mem::take(&mut g.safety);let guild_account=std::mem::take(&mut g.guild_account);
                *g=match preset{
                    Preset::Everything=>Gear::dev_everything(),
                    Preset::Ascended=>Gear::dev_ascended(),
                    Preset::Prestige=>Gear::dev_prestige(),
                    Preset::Progression=>Gear::dev_progression(),
                    Preset::Fresh=>Gear::default(),
                    Preset::Bosses=>unreachable!(),
                };
                g.spirit.revision=spirit_revision.saturating_add(1);g.chat=chat;g.duel=duel;g.ranking_career=ranking_career;g.ranking_read=ranking_read;g.contracts=contracts;g.trade_rate=trade_rate;g.safety=safety;g.guild_account=guild_account;
                // Keep order generations monotonic across test resets.
                g.ferry_order=ferry_order;g.supply_orders=supply_orders;g.bag_revision=bag_revision.saturating_add(1);g.progression.build_revision=build_revision.saturating_add(1);g.tackle.revision=kit_revision.saturating_add(1);g.supplies.revision=supplies_revision.saturating_add(1);g.skiff.revision=skiff_revision.saturating_add(1);
                self.out.snapshot(id, &self.accounts.rows[self.tokens.slot(&id)]);
                self.notice(id,match preset{
                    Preset::Everything=>"Dev: Everything unlocked. Inventory replenished.",
                    Preset::Ascended=>"Dev: All legendary mastery seals earned; ascended challenges and their rewards are available.",
                    Preset::Prestige=>"Dev: Sovereign and mastery codices claimed; prestige cycles are available from level zero.",
                    Preset::Progression=>"Dev: Funded skiff account; school quests, gear and discoveries reset.",
                    Preset::Fresh=>"Dev: Fresh player progression restored.",
                    Preset::Bosses=>unreachable!(),
                });
            }
            #[cfg(feature="devtools")]
            Action::DevJump { destination:_ } => {
                if !self.dev_mode{return;}
                // Only the dev simulation path moves the player; this merely
                // cancels any stale ferry ticket after that validated move.
                (&mut self.accounts.rows[self.tokens.slot(&id)]).ferry_ticket=None;
                self.inventory(id);self.notice(id,"Dev: Arrived at test location.");
            }
            #[cfg(feature="devtools")]
            Action::DevSpeed { .. } => { /* consumed by the dev movement handler */ }
            Action::FirstFish { turn_in } => {
                if !place.village_head() && !(place.layer==1&&place.still) {
                    return self.notice(id, "Stop your skiff to call the fleet guide, or speak to a village head.");
                }
                let g = &mut self.accounts.rows[self.tokens.slot(&id)];
                g.first_fish = match (g.first_fish, turn_in) {
                    (FirstFish::Available, false) if g.landed || !g.bag.is_empty() => FirstFish::Ready,
                    (FirstFish::Available, false) => FirstFish::Active,
                    (FirstFish::Ready, true) => {
                        g.material = g.material.saturating_add(1);
                        FirstFish::Complete
                    }
                    (state, _) => state,
                };
                self.inventory(id)
            }
            Action::MasterQuest { quest,cycle,turn_in } => {
                let Some(q)=crate::quest::quest(quest) else {
                    return self.notice(id,"School training: Unknown quest.");
                };
                let m=crate::quest::giver(q);
                if !place.still||self.roles.contains_key(&id)||!crate::quest::near(m,place.x,place.y,place.layer) {
                    return self.notice(id,"School training: Stand beside the master on foot.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if g.first_fish!=FirstFish::Complete{
                    return self.notice(id,"School training: Complete the first-catch tutorial first.");
                }
                let gear=g.quest_gear();
                match g.master_quests.interact(q,cycle,turn_in,tick,gear){
                    Ok(Some(reward))=>{g.cash=g.cash.saturating_add(reward.coins);g.material=g.material.saturating_add(reward.materials);
                        let slot=(m.island-1) as usize;
                        g.regional_parts[slot]=g.regional_parts[slot].saturating_add(reward.parts);
                        let unlocked=g.learned_skills();
                        if q.id<=crate::skills::BASE_COUNT as u8{g.skill_loadout.auto_equip(q.id,unlocked);}
                    }
                    Ok(None)=>{}
                    Err(reason)=>{
                        let message=format!("School training: {reason}");
                        return self.notice(id,&message);
                    }
                }
                self.inventory(id);
            }
            Action::ClaimMasteryCollection{collection,request}=>{
                let result={
                    let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                    if !g.mastery_collections.allow(tick){Err("Wait one second before another claim.")}
                    else if !place.still||self.roles.contains_key(&id){Err("Stand still outside a fishing encounter.")}
                    else{
                        let learned=g.learned_skills();
                        g.mastery_collections.claim(collection,&g.progression,learned,g.first_fish==FirstFish::Complete,&mut g.cash,&mut g.material,&mut g.regional_parts)
                    }
                };
                if result.is_ok(){self.inventory(id);self.legendary_titles(id);}
                let claimed=self.accounts.rows[self.tokens.slot(&id)].mastery_collections.claimed();
                let (ok,message)=match result{Ok(())=>(true,"Mastery collection seal and reward claimed."),Err(reason)=>(false,reason)};
                self.out.push((id,json!({"type":"mastery_collection_result","request":request,"collection":collection,"claimed":claimed,"ok":ok,"message":message})));
            }
            Action::PrestigeBoard{request}|Action::PrestigeStart{request,..}|Action::PrestigeClaim{request,..}=>{
                let write=!matches!(&action,Action::PrestigeBoard{..});
                if !(&mut self.accounts.rows[self.tokens.slot(&id)]).prestige.allow(tick,write){return self.prestige_board(id,request,Some("Wait one second before another request."));}
                if !write{return self.prestige_board(id,request,None);}
                if !place.still||self.roles.contains_key(&id){return self.prestige_board(id,request,Some("Stand still outside fishing."));}
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let qualified=Self::prestige_ready(g);
                let result=match action{
                    Action::PrestigeStart{generation,..}=>g.prestige.start(generation,qualified),
                    Action::PrestigeClaim{generation,..}=>g.prestige.claim(generation,qualified,&mut g.cash,&mut g.material),
                    _=>unreachable!(),
                };
                if result.is_ok(){self.inventory(id);}
                self.prestige_board(id,request,Some(match result{Ok(())=>"Legacy record updated.",Err(e)=>e}));
            }
            Action::CrownClaim=>{
                if !place.still||self.roles.contains_key(&id){
                    self.legendary_titles(id);return self.notice(id,"Crown: Stand still outside a fishing encounter.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let result=g.crown.claim(&g.progression,g.bosses.ascended(),g.first_fish==FirstFish::Complete,&mut g.cash,&mut g.material,&mut g.regional_parts);
                if result.is_ok(){self.inventory(id);}
                self.legendary_titles(id);
                match result{Ok(())=>self.notice(id,"Crown: Ocean Sovereign recognized. Your title and rewards are recorded."),Err(reason)=>self.notice(id,&format!("Crown: {reason}"))}
            }
            Action::LegendaryBoard{guest,request}|Action::LegendaryTrial{guest,request,..}=>{
                let Some(t)=crate::legendary::definition(guest)else{return self.notice(id,"Legendary trial: Unknown guest.");};
                let m=crate::quest::definition(guest).expect("legendary guest");
                if !crate::quest::near(m,place.x,place.y,place.layer){return self.notice(id,"Legendary trial: Speak to the correct guest.");}
                if let Action::LegendaryTrial{state,claim,..}=action{
                    if !place.still||self.roles.contains_key(&id){return self.notice(id,"Legendary trial: Stand still beside the guest outside fishing.");}
                    let g=&mut self.accounts.rows[self.tokens.slot(&id)];let gate=g.legendary_gate(t);
                    let result=g.legendary.act(t,gate,state,claim,&mut g.cash,&mut g.material,&mut g.regional_parts[(t.region-1) as usize]);
                    if result.is_ok()&&claim{self.inventory(id);self.legendary_titles(id);}
                    self.legendary_board(id,t,request);
                    match result{Ok(message)=>self.notice(id,&format!("Legendary trial: {message}")),Err(reason)=>self.notice(id,&format!("Legendary trial: {reason}"))}
                }else{self.legendary_board(id,t,request);}
            }
            Action::BuySupplies { order } => {
                let merchant=crate::quest::definition(crate::quest::SUPPLY_MERCHANT).unwrap();
                if !place.still||self.roles.contains_key(&id)||!crate::quest::near(merchant,place.x,place.y,place.layer){
                    return self.notice(id,"Tackle merchant: Stand beside the merchant on foot.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if !g.master_quests.completed(crate::quest::SUPPLY_QUEST){return self.notice(id,"Tackle merchant: Complete Mountain Road Trial first.");}
                if order!=g.supply_orders{return self.notice(id,"Tackle merchant: Stock order changed. Reopen the shop.");}
                let Some(next)=g.supply_orders.checked_add(1)else{return self.notice(id,"Tackle merchant: Order limit reached.");};
                let Some(material)=g.material.checked_add(crate::quest::SUPPLY_MATERIALS)else{return self.notice(id,"Tackle merchant: Materials full.");};
                let Some(parts)=g.regional_parts[0].checked_add(crate::quest::SUPPLY_PARTS)else{return self.notice(id,"Tackle merchant: Regional parts full.");};
                if g.cash<crate::quest::SUPPLY_COST{return self.notice(id,"Tackle merchant: Not enough coins.");}
                g.cash-=crate::quest::SUPPLY_COST;g.material=material;g.regional_parts[0]=parts;g.supply_orders=next;
                self.inventory(id);self.notice(id,"Tackle merchant: Supply pack purchased.");
            }
            Action::Bag { page } => {
                let bag = &self.accounts.rows[self.tokens.slot(&id)].bag;
                let pages = bag.len().div_ceil(8).max(1);
                let page = page.min(pages - 1);
                let mut items=[(0u32,0u32,0u8);8];
                let mut len=0;
                for &fish in bag.iter().rev().skip(page * 8).take(8) {
                    items[len]=fish;len+=1;
                }
                self.out.emit(id,BagMessage{tag:"bag",page,pages,items:&items[..len]});
            }
            Action::VoyageBoard{request}|Action::VoyageClaim{request,..}=>{
                let claim=matches!(&action,Action::VoyageClaim{..});
                if !(&mut self.accounts.rows[self.tokens.slot(&id)]).voyages.allow(tick,claim){
                    return self.notice(id,"Voyage: Wait a moment before requesting again.");
                }
                if let Action::VoyageClaim{slot,window,..}=action{
                    let result=if !place.still||self.roles.contains_key(&id){Err("Stand still outside an encounter.")}else{
                        let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                        g.voyages.claim(slot,window,tick,g.first_fish==FirstFish::Complete,&mut g.cash,&mut g.material)
                    };
                    if result.is_ok(){self.inventory(id);}
                    self.voyage_board(id,request,tick);
                    match result{Ok(())=>self.notice(id,"Voyage: Contract reward claimed."),Err(reason)=>self.notice(id,&format!("Voyage: {reason}"))}
                }else{self.voyage_board(id,request,tick);}
            }
            Action::CareerBoard{request}|Action::CareerClaim{request,..}|Action::CareerEquip{request,..}=>{
                let write=!matches!(&action,Action::CareerBoard{..});
                let equip=matches!(&action,Action::CareerEquip{..});
                if !(&mut self.accounts.rows[self.tokens.slot(&id)]).career.allow(tick,write){
                    return self.notice(id,"Career: Wait one second before another request.");
                }
                if !write{return self.career_board(id,request);}
                let result=if !place.still||self.roles.contains_key(&id){Err("Stand still outside a fishing encounter.")}else{
                    let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                    let licensed=g.first_fish==FirstFish::Complete;
                    match action{
                        Action::CareerClaim{achievement,..}=>g.career.claim(achievement,crate::career::Totals::from_records(&g.records,g.bosses.ascended()),licensed,&mut g.cash,&mut g.material),
                        Action::CareerEquip{title,revision,..}=>g.career.equip(title,revision,licensed),
                        _=>unreachable!(),
                    }
                };
                if result.is_ok(){if equip{self.legendary_titles(id);}else{self.inventory(id);}}
                self.career_board(id,request);
                match result{Ok(())=>self.notice(id,"Career: Distinction updated."),Err(reason)=>self.notice(id,&format!("Career: {reason}"))}
            }
            Action::AtlasRecords{region,request}=>self.atlas_records(id,region,request),
            Action::ClaimCollection{collection,request,region}=>{
                if region>=6{return self.notice(id,"Atlas: Unknown habitat.");}
                let result=if !place.still||self.roles.contains_key(&id){Err("Stop and leave your fishing encounter first.")}else{
                    let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                    if g.first_fish!=FirstFish::Complete{Err("Complete the first-catch tutorial before claiming collections.")}else{g.records.claim(collection,&mut g.cash,&mut g.material)}
                };
                if result.is_ok(){self.inventory(id);}
                self.atlas_records(id,region,request);
                match result{Ok(())=>self.notice(id,"Atlas: Collection reward claimed."),Err(reason)=>self.notice(id,&format!("Atlas: {reason}"))}
            }
            Action::SpecialistWork{site,service,target,revision,request}=>{
                use crate::specialist::{Kind,Service};
                let d=crate::specialist::site(site);
                let denied=match d{
                    None=>Some("Unknown specialist."),
                    Some(d) if !place.still||self.roles.contains_key(&id)||!crate::specialist::near(d,place.x,place.y,place.layer)=>Some("Stand still near the correct specialist outside fishing."),
                    Some(d) if !crate::specialist::allowed(d.kind,service)=>Some("This specialist does not offer that service."),
                    _=>None
                };
                if let Some(message)=denied{self.out.push((id,json!({"type":"specialist_result","site":site,"request":request,"ok":false,"message":message})));return;}
                let d=d.unwrap();
                let result=(||->Result<&'static str,&'static str>{
                    let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                    let license=g.first_fish==FirstFish::Complete;
                    if d.kind!=Kind::Rod&&!license{return Err("Complete the first-catch tutorial first.");}
                    match service{
                        Service::Commission=>{
                            if revision!=g.commission_revision(){return Err("Rod changed. Review your commission.");}
                            let part=match target{1=>"blank",2=>"line",_=>return Err("Unknown rod component.")};
                            g.start_commission(part,tick)?;Ok("Rod commission started.")
                        }
                        Service::Collect=>{
                            if target!=0||revision!=g.commission_revision(){return Err("Rod changed. Review your commission.");}
                            g.collect_commission(tick)?;Ok("Rod commission collected.")
                        }
                        Service::Forge|Service::Refine=>{
                            let a=crate::tackle::Access{license,rank:g.progression.rank,blank:g.blank,line:g.line,blueprints:g.blueprints,boss_cleared:g.bosses.cleared(),region:d.region};
                            if matches!(service,Service::Forge){g.tackle.forge_local(target,revision,a,&mut g.cash,&mut g.material,&mut g.regional_parts)?;Ok("Local component forged. Equip it at any market.")}
                            else{g.tackle.refine_local(target,revision,a,&mut g.cash,&mut g.material,&mut g.regional_parts)?;Ok("Local component refined.")}
                        }
                        Service::Produce=>{
                            let r=crate::specialist::recipe(target).filter(|r|r.kind==d.kind).ok_or("Unknown recipe at this workshop.")?;
                            if g.progression.rank<r.rank{return Err("Cultivation rank too low.");}
                            if g.cash<r.coins||g.material<r.materials{return Err("Not enough coins or materials.");}
                            g.supplies.association_pack(r.item,r.quantity,revision,g.progression.rank)?;
                            g.cash-=r.coins;g.material-=r.materials;Ok("Supplies prepared.")
                        }
                        Service::BuySkiff|Service::InstallSkiff=>{
                            if g.ferry_ticket.is_some(){return Err("Finish or discard your ferry ticket first.");}
                            if matches!(service,Service::BuySkiff){g.skiff.buy_local(target,revision,license,g.progression.rank,&mut g.cash,&mut g.material)?;Ok("Skiff item purchased.")}
                            else{
                                let (slot,item)=match target{0=>(0,0),8=>(1,0),1..=4=>(0,target),5..=7=>(1,target),_=>return Err("Unknown skiff item.")};
                                g.skiff.equip(slot,item,revision,license)?;Ok("Skiff loadout updated.")
                            }
                        }
                    }
                })();
                // Reuse canonical snapshots: no specialist account data or periodic traffic.
                self.inventory(id);
                match service{
                    Service::Produce=>self.supplies(id),
                    Service::Forge|Service::Refine=>self.relics(id),
                    Service::BuySkiff|Service::InstallSkiff=>self.skiff(id),
                    _=>{}
                }
                let(ok,message)=match result{Ok(m)=>(true,m),Err(m)=>(false,m)};
                self.out.push((id,json!({"type":"specialist_result","site":site,"request":request,"ok":ok,"message":message})));
            }
            Action::TavernBoard{inn,request}=>{
                let Some(d)=crate::tavern::inn(inn)else{return self.notice(id,"Inn: Unknown tavern.");};
                if !crate::tavern::near(d,place.x,place.y,place.layer){return self.notice(id,"Inn: Move closer to the innkeeper.");}
                self.tavern_board(id,d,request,tick);
            }
            Action::BuyChart{inn,request}|Action::BuyInnMeal{inn,request,..}|Action::InnFavor{inn,request,..}=>{
                let Some(d)=crate::tavern::inn(inn)else{return self.notice(id,"Inn: Unknown tavern.");};
                if !place.still||self.roles.contains_key(&id)||!crate::tavern::near(d,place.x,place.y,place.layer){return self.notice(id,"Inn: Stand still near the innkeeper outside fishing.");}
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let license=g.first_fish==FirstFish::Complete;
                let meal=matches!(&action,Action::BuyInnMeal{..});
                let chart=matches!(&action,Action::BuyChart{..});
                let result=(||->Result<&'static str,&'static str>{
                    match action{
                        Action::BuyChart{..}=>{g.tavern.buy_chart(d.region,license,g.village.standing()[d.region as usize],g.secret_grounds,&mut g.cash)?;Ok("Survey purchased. Select the charted ground in your atlas.")}
                        Action::InnFavor{stage,revision,action,..}=>g.tavern.favor(d.id,stage,revision,action,license,g.village.standing()[d.region as usize],&mut g.cash,&mut g.material),
                        Action::BuyInnMeal{window,revision,..}=>{
                            let m=g.tavern.prepare_meal(d.region,window,tick,license,g.progression.rank,g.cash)?;
                            g.supplies.association_pack(m.item,m.quantity,revision,g.progression.rank)?;
                            g.cash-=m.coins;g.tavern.complete_meal(d.region,tick);Ok("Expedition provisions packed.")
                        }
                        _=>unreachable!()
                    }
                })();
                if result.is_ok(){self.inventory(id);if chart{self.tavern_intel(id);}}
                if meal{self.supplies(id);}
                self.tavern_board(id,d,request,tick);
                match result{Ok(message)=>self.notice(id,&format!("Inn: {message}")),Err(reason)=>self.notice(id,&format!("Inn: {reason}"))}
            }
            Action::AssociationBoard{region,request}=>{
                let actual=if place.shop(){Some(crate::quest::shop_region(place.x,place.y,place.layer).unwrap_or(0))}else{None};
                if actual!=Some(region){return self.notice(id,"Association: Visit the chapter's market.");}
                self.association_board(id,region,request,tick);
            }
            Action::JoinAssociation{region,request}|Action::ClaimAssociation{region,request,..}|Action::ExchangeAssociation{region,request,..}|Action::RivalChallenge{region,request,..}=>{
                if !place.shop()||!place.still||self.roles.contains_key(&id){return self.notice(id,"Association: Stand still at the chapter market outside fishing.");}
                let actual=crate::quest::shop_region(place.x,place.y,place.layer).unwrap_or(0);
                if region!=actual||region>=5{return self.notice(id,"Association: Visit the correct chapter market.");}
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let exchange=matches!(&action,Action::ExchangeAssociation{..});
                let result=(||->Result<&'static str,&'static str>{
                    if g.first_fish!=FirstFish::Complete{return Err("Complete the first-catch tutorial first.");}
                    match action{
                        Action::JoinAssociation{..}=>{g.association.join(region,true,g.village.standing()[region as usize])?;Ok("Chapter membership confirmed.")}
                        Action::ClaimAssociation{kind,window,..}=>{g.association.claim(region,kind,window,tick)?;Ok("Contribution marks earned.")}
                        Action::RivalChallenge{window,claim,..}=>{
                            if claim{g.association.claim_rival(region,window,tick)?;Ok("Rival record defeated. Contribution marks earned.")}
                            else{g.association.accept_rival(region,window,tick)?;Ok("Rival challenge accepted. Land a heavier qualifying local fish before the window ends.")}
                        }
                        Action::ExchangeAssociation{pack,revision,..}=>{
                            let p=crate::association::pack(region,pack).ok_or("Unknown pack.")?;
                            g.association.can_exchange(region,p)?;
                            g.supplies.association_pack(p.item,p.quantity,revision,g.progression.rank)?;
                            g.association.spend(region,p);Ok("Association provisions received.")
                        }
                        _=>unreachable!()
                    }
                })();
                if exchange{self.supplies(id);}
                self.association_board(id,region,request,tick);
                match result{Ok(message)=>self.notice(id,&format!("Association: {message}")),Err(reason)=>self.notice(id,&format!("Association: {reason}"))}
            }
            Action::TradeBoard{request}|Action::TradeCreel{request,..}|Action::TradeInvite{request,..}|Action::TradeAnswer{request,..}|Action::TradeOffer{request,..}|Action::TradeConfirm{request,..}|Action::TradeCancel{request,..}=>{
                let key=&self.tokens[&id];
                if !self.accounts.get_mut(key).unwrap().trade_rate.allow(tick){return self.notice(id,"Trade: Wait one second before another request.");}
                self.expire_trade(id,tick);
                match action{
                    Action::TradeBoard{..}=>self.trade_state(id,Some(request),tick,None),
                    Action::TradeCreel{page,..}=>{
                        let g=&self.accounts.rows[self.tokens.slot(&id)];
                        let pages=g.bag.len().div_ceil(8).max(1);let page=page.min(pages-1);
                        let items=g.bag.iter().rev().skip(page*8).take(8).copied().collect::<Vec<_>>();
                        self.out.push((id,json!({"type":"trade_creel","request":request,"revision":g.bag_revision,"page":page,"pages":pages,"items":items})));
                    }
                    Action::TradeInvite{target,..}=>{
                        let result=if !(&mut self.accounts.rows[self.tokens.slot(&id)]).trade_rate.invite(tick){Err("Wait five seconds between invitations.")}
                        else if !self.can_invite(id,target,tick)||!self.trade_pair(id,place,target,target_place){Err("Both anglers must accept invitations, be licensed and stand nearby on land.")}
                        else{self.expire_trade(target,tick);self.trades.invite(id,target,tick).map(|_|"Trade invitation sent.")};
                        if result.is_ok(){self.received_invite(target,tick);self.trade_state(target,None,tick,Some("A nearby angler wants to trade."));}
                        self.trade_state(id,Some(request),tick,Some(match result{Ok(s)|Err(s)=>s}));
                    }
                    Action::TradeCancel{target,trade,..}=>{
                        let result=self.trades.checked(id,target,trade,None,tick).map(|_|());
                        if result.is_ok(){self.trades.clear(id);self.trade_state(target,None,tick,Some("Trade cancelled. Nothing transferred."));}
                        self.trade_state(id,Some(request),tick,Some(result.err().unwrap_or("Trade cancelled. Nothing transferred.")));
                    }
                    Action::TradeAnswer{target,trade,revision,accept,..}=>{
                        let result=if accept&&(!self.permits_invite(target,id)||!self.trade_pair(id,place,target,target_place)){Err("Both anglers must still be nearby and stationary on land.")}
                        else{self.trades.answer(id,target,trade,revision,accept,tick).map(|_|if accept{"Trade opened. Review both offers."}else{"Trade declined."})};
                        if let Ok(s)=result{self.trade_state(target,None,tick,Some(s));}
                        self.trade_state(id,Some(request),tick,Some(match result{Ok(s)|Err(s)=>s}));
                    }
                    Action::TradeOffer{target,trade,revision,coins,materials,fish,..}=>{
                        let result=if !self.trade_pair(id,place,target,target_place){Err("Both anglers must still be nearby and stationary on land.")}
                        else{self.trade_wallet(id).offer(coins,materials,fish).and_then(|offer|self.trades.edit(id,target,trade,revision,offer,tick)).map(|_|"Offer updated. Both confirmations cleared.")};
                        if let Ok(s)=result{self.trade_state(target,None,tick,Some(s));}
                        self.trade_state(id,Some(request),tick,Some(match result{Ok(s)|Err(s)=>s}));
                    }
                    Action::TradeConfirm{target,trade,revision,..}=>{
                        let s=match self.trades.checked(id,target,trade,Some(revision),tick){
                            Ok(s) if s.accepted=>s.clone(),
                            Ok(_)=>return self.trade_state(id,Some(request),tick,Some("Accept the invitation first.")),
                            Err(reason)=>return self.trade_state(id,Some(request),tick,Some(reason)),
                        };
                        if !self.trade_pair(id,place,target,target_place){
                            self.trades.clear(id);self.trade_state(target,None,tick,Some("Trade cancelled: anglers no longer nearby and idle."));
                            return self.trade_state(id,Some(request),tick,Some("Trade cancelled: anglers no longer nearby and idle."));
                        }
                        let delta=match self.trade_plan(&s){
                            Ok(d)=>d,Err(reason)=>{
                                self.trades.clear(id);self.trade_state(target,None,tick,Some(reason));
                                return self.trade_state(id,Some(request),tick,Some(reason));
                            }
                        };
                        match self.trades.confirm(id,target,trade,revision,tick){
                            Ok(true)=>{
                                self.trade_apply(&s,delta);self.trades.clear(id);
                                self.inventory(id);self.inventory(target);
                                self.trade_state(target,None,tick,Some("Trade completed. Both offers transferred."));
                                self.trade_state(id,Some(request),tick,Some("Trade completed. Both offers transferred."));
                            }
                            Ok(false)=>{self.trade_state(target,None,tick,Some("Partner confirmed this exact offer."));self.trade_state(id,Some(request),tick,Some("Confirmed. Waiting for partner."));}
                            Err(reason)=>self.trade_state(id,Some(request),tick,Some(reason)),
                        }
                    }
                    _=>unreachable!()
                }
            }
            Action::ContractBoard{request}|Action::ContractPublish{request,..}|Action::ContractSign{request,..}|Action::ContractClaim{request,..}=>{
                let key=&self.tokens[&id];
                if !self.accounts.get_mut(key).unwrap().contracts.allow(tick){return self.notice(id,"Contract: Wait one second before requesting the board.");}
                if matches!(&action,Action::ContractBoard{..}){return self.contract_board(id,request,None);}
                if !place.still||self.roles.contains_key(&id){return self.contract_board(id,request,Some("Stand still outside a fishing encounter."));}
                let claim=matches!(&action,Action::ContractClaim{..});
                let result=match action{
                    Action::ContractPublish{party,revision,previous,contract,..}=>self.contract_publish(id,party,revision,previous,contract),
                    Action::ContractSign{party,revision,nonce,accept,..}=>self.contract_sign(id,party,revision,nonce,accept),
                    Action::ContractClaim{contract,..}=>{
                        let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                        g.contracts.claim(contract,&mut g.cash,&mut g.material).map(|_|"Personal contract reward claimed.")
                    }
                    _=>unreachable!()
                };
                if result.is_ok(){if claim{self.inventory(id);}else{self.contract_changed(id);}}
                self.contract_board(id,request,Some(match result{Ok(s)|Err(s)=>s}));
            }
            Action::RankingBoard{category,request}|Action::RankingEnroll{category,request,..}=>{
                let key=&self.tokens[&id];let g=self.accounts.get_mut(key).unwrap();
                // Drop excess board requests before doing any ranking sort.
                if g.ranking_read.is_some_and(|last|tick.saturating_sub(last)<20){return self.notice(id,"Ranking: Wait one second before refreshing.");}
                g.ranking_read=Some(tick);let licensed=g.first_fish==FirstFish::Complete;
                let message=match action{
                    Action::RankingEnroll{season,category,name,..}=>{
                        let result=if !place.still||self.roles.contains_key(&id){Err("Stop fishing and stand still before registering.")}
                        else if category==crate::ranking::Category::Crew{
                            match self.parties.ranking_roster(key){
                                Some((party,rev,roster)) if roster.iter().all(|k|self.accounts.get(k).is_some_and(|a|a.first_fish==FirstFish::Complete))=>
                                    self.rankings.enroll_team(party,rev,roster,&name,season,tick),
                                _=>Err("Only the leader of a two-to-five-member licensed party can register a crew."),
                            }
                        }else{self.rankings.enroll(key,&name,season,tick,licensed)};
                        Some(match result{Ok(())=>"Season registration confirmed.",Err(reason)=>reason})
                    }
                    _=>None
                };
                self.ranking_board(id,category,request,tick,message);
            }
            Action::TournamentBoard{region,request}|Action::TournamentEntry{region,request,..}=>{
                let actual=if place.shop(){Some(crate::quest::shop_region(place.x,place.y,place.layer).unwrap_or(0))}else{None};
                if region>=5||actual!=Some(region){return self.notice(id,"Tournament: Visit the correct regional market.");}
                if matches!(&action,Action::TournamentBoard{..}){return self.tournament_board(id,region,request,tick,None);}
                if !place.still||self.roles.contains_key(&id){return self.tournament_board(id,region,request,tick,Some("Stand still at the market outside fishing."));}
                let key=&self.tokens[&id];
                let g=self.accounts.get_mut(key).unwrap();
                let Action::TournamentEntry{window,claim,..}=action else{unreachable!()};
                let eligible=g.first_fish==FirstFish::Complete&&g.association.member(region);
                let result=if claim{
                    self.tournaments.claim(key,region,window,tick,&mut g.cash,&mut g.material).map(|rank|{g.ranking_career.podium();self.rankings.podium(key,rank,tick);"Tournament prize claimed."})
                }else{
                    self.tournaments.join(key,region,window,tick,eligible).map(|_|"Enrolled. Cast after the competition opens.")
                };
                if claim&&result.is_ok(){self.inventory(id);}
                self.tournament_board(id,region,request,tick,Some(match result{Ok(message)|Err(message)=>message}));
            }
            Action::FestivalBoard{region,request}|Action::FestivalActivity{region,request,..}|Action::FestivalDeal{region,request,..}=>{
                let actual=if place.shop(){Some(crate::quest::shop_region(place.x,place.y,place.layer).unwrap_or(0))}else{None};
                if region>=5||actual!=Some(region){return self.notice(id,"Festival: Visit the correct regional market.");}
                if matches!(&action,Action::FestivalBoard{..}){self.festival_board(id,region,request,tick);return;}
                if !place.still||self.roles.contains_key(&id){return self.notice(id,"Festival: Stand still at the market outside fishing.");}
                let deal=matches!(&action,Action::FestivalDeal{..});
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let license=g.first_fish==FirstFish::Complete;
                let result=(||->Result<&'static str,&'static str>{
                    match action{
                        Action::FestivalActivity{window,claim,..}=>{
                            if claim{
                                g.festivals.claim(region,window,tick,license,&mut g.cash,&mut g.material)?;
                                Ok("Festival reward claimed. Your participation has been recorded.")
                            }else{
                                g.festivals.join(region,window,tick,license)?;
                                Ok("Festival activity accepted. Catch qualifying local fish before the deadline.")
                            }
                        }
                        Action::FestivalDeal{window,revision,..}=>{
                            let d=g.festivals.prepare_deal(region,window,tick,license,g.village.standing()[region as usize],g.progression.rank,g.cash)?;
                            g.supplies.association_pack(d.item,d.quantity,revision,g.progression.rank)?;
                            g.cash-=d.coins;g.festivals.complete_deal(region,window);
                            Ok("Traveling merchant pack purchased.")
                        }
                        _=>unreachable!()
                    }
                })();
                if deal{self.supplies(id);}
                if result.is_ok(){self.inventory(id);}
                self.festival_board(id,region,request,tick);
                match result{Ok(message)=>self.notice(id,&format!("Festival: {message}")),Err(reason)=>self.notice(id,&format!("Festival: {reason}"))}
            }
            Action::StarterBoard{village,request}=>{
                if village>=3||place.layer!=0||crate::harbor::starter_market(place.x,place.y)!=Some(village){return self.notice(id,"Starter market: Visit the correct village market.");}
                self.starter_board(id,village,request,tick);
            }
            Action::StarterDelivery{village,window,introduction,revision,supply_revision,index}=>{
                if village>=3||place.layer!=0||crate::harbor::starter_market(place.x,place.y)!=Some(village)||!place.still||self.roles.contains_key(&id){return self.notice(id,"Starter market: Stand still at the correct village market outside fishing.");}
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let result=(||->Result<bool,&'static str>{
                    if revision!=g.bag_revision{return Err("Creel changed. Select the catch again.");}
                    let next=g.bag_revision.checked_add(1).ok_or("Transaction limit reached.")?;
                    let slot=g.bag.len().checked_sub(1).and_then(|last|last.checked_sub(index)).ok_or("That catch is no longer available.")?;
                    let d=g.starter.prepare(village,introduction,window,tick,g.first_fish==FirstFish::Complete,g.progression.rank,g.bag[slot],g.cash,g.material)?;
                    if d.item!=0{
                        let revision=supply_revision.ok_or("Synchronize supply stock first.")?;
                        g.supplies.association_pack(d.item,d.quantity,revision,g.progression.rank)?;
                    }
                    // All fallible checks are complete before consuming the catch.
                    g.bag.remove(slot);g.bag_revision=next;g.cash=d.cash;g.material=d.materials;g.starter.complete(village,introduction,window);
                    Ok(d.item!=0)
                })();
                match result{
                    Ok(barter)=>{if barter{self.supplies(id);}self.inventory(id);self.notice(id,if introduction{"Starter market: Introduction completed. Local trade unlocked."}else{"Starter market: Local order fulfilled."});}
                    Err(reason)=>{if supply_revision.is_some(){self.supplies(id);}self.notice(id,&format!("Starter market: {reason}"));}
                }
            }
            Action::VillageBoard{region,request}=>{
                // Reads need no stationary check, so opening the shop can
                // race the movement-stop packet without losing the board.
                let actual=if place.shop(){Some(crate::quest::shop_region(place.x,place.y,place.layer).unwrap_or(0))}else{None};
                if actual!=Some(region){return self.notice(id,"Village: Visit the requesting market to view its orders.");}
                self.village_board(id,region,request,tick);
            }
            Action::DeliverVillage{offer,window,revision,index}=>{
                if !place.shop()||!place.still||self.roles.contains_key(&id){return self.notice(id,"Village: Stand still at the market outside fishing.");}
                let region=crate::quest::shop_region(place.x,place.y,place.layer).unwrap_or(0);
                let Some((home,o))=crate::village::offer(offer)else{return self.notice(id,"Village: Unknown order.");};
                if home!=region{return self.notice(id,"Village: Deliver to the requesting village market.");}
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let result=(||->Result<(),&'static str>{
                    if revision!=g.bag_revision{return Err("Creel changed. Select the catch again.");}
                    let next=g.bag_revision.checked_add(1).ok_or("Transaction limit reached.")?;
                    let slot=g.bag.len().checked_sub(1).and_then(|last|last.checked_sub(index)).ok_or("That catch is no longer available.")?;
                    let d=g.village.prepare(region,o,g.first_fish==FirstFish::Complete,window,tick,g.bag[slot],g.cash,g.material)?;
                    g.bag.remove(slot);g.bag_revision=next;g.cash=d.cash;g.material=d.materials;g.village.complete(region,o,window,&d);Ok(())
                })();
                if result.is_ok(){self.inventory(id);}
                match result{Ok(())=>self.notice(id,"Village: Order delivered. Payment and local standing earned."),Err(reason)=>self.notice(id,&format!("Village: {reason}"))}
            }
            Action::MarketBag { page, request } => {
                // Like Bag, this is a bounded read of the player's own creel.
                // Only mutation needs a stationary market position. This
                // avoids racing the MOVE-stop packet when opening the shop.
                let g = &self.accounts.rows[self.tokens.slot(&id)];
                let pages = g.bag.len().div_ceil(8).max(1);
                let page = page.min(pages - 1);
                let items: Vec<_> = g.bag.iter().rev().skip(page * 8).take(8).map(|&(w,v,s)|
                    (w,v,s,harvest_materials(w,s),crate::species::regional_drop(s).map_or(0,|(_,amount)|amount))
                ).collect();
                self.out.push((id,json!({"type":"market_bag","request":request,"revision":g.bag_revision,
                    "page":page,"pages":pages,"items":items})));
            }
            Action::Travel { destination,order } => {
                let Some(origin)=place.port() else {return self.notice(id, "Ferry: Meet the ferry captain on foot at the pier.");};
                if !place.still || self.roles.contains_key(&id) {
                    return self.notice(id, "Ferry: Stop at the ferry captain before departing.");
                }
                if destination==origin || crate::harbor::arrival(destination).is_none() {
                    return self.notice(id, "Ferry: Choose a different available ferry destination.");
                }
                let fare=crate::harbor::fare(destination);
                let g = &mut self.accounts.rows[self.tokens.slot(&id)];
                if g.ferry_ticket.is_some(){
                    self.inventory(id);
                    return self.notice(id,"Ferry: Resume or discard your existing ticket first.");
                }
                if order!=g.ferry_order{
                    self.inventory(id);
                    return self.notice(id,"Ferry: Ticket order changed. Reopen the passage office.");
                }
                let Some(next)=g.ferry_order.checked_add(1)else{return self.notice(id,"Ferry: Ticket limit reached.");};
                if g.cash < fare {
                    return self.notice(id, "Ferry: Sell catches to afford the 25-coin ferry fare.");
                }
                g.cash -= fare;
                g.ferry_order=next;
                g.ferry_ticket=Some(destination);
                self.cancel_trade(id,"Trade cancelled by ferry departure.");
                self.inventory(id);
                self.notice(id, "Ferry: All aboard! We’re casting off.");
            }
            Action::FinishTravel { order,cancel } => {
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let Some(destination)=g.ferry_ticket else{return self.inventory(id);};
                if g.ferry_order!=order{return self.inventory(id);}
                if !cancel&&(!place.still||place.port()!=Some(destination)||self.roles.contains_key(&id)){
                    return self.notice(id,"Ferry: Stop beside the destination captain to complete passage.");
                }
                // An arrival only closes a ticket, and cannot move or unlock
                // a player. Cancellation does not refund a consumed fare.
                g.ferry_ticket=None;
                self.inventory(id);
                self.notice(id,if cancel{"Ferry: Ticket discarded."}else{"Ferry: We’re here. Mind the step onto the pier."});
            }
            cast @ (Action::Cast | Action::CastBoss{..} | Action::CastAscended{..} | Action::CastRoamer{..} | Action::CastAccess{..}) => {
                let ascended=matches!(&cast,Action::CastAscended{..});
                let (access,requested,hunt)=match cast{
                    Action::Cast=>(Access::Public,None,None),
                    Action::CastBoss{boss}=>(Access::Public,Some(boss),None),
                    Action::CastAscended{boss,mode}=>(mode,Some(boss),None),
                    Action::CastRoamer{species,window}=>(Access::Public,None,Some((species,window))),
                    Action::CastAccess{mode,boss,species,window}=>match (boss,species,window){
                        (None,None,None)=>(mode,None,None),
                        (Some(b),None,None)=>(mode,Some(b),None),
                        (None,Some(s),Some(w))=>(mode,None,Some((s,w))),
                        _=>return self.notice(id,"Encounter: Choose exactly one valid cast target."),
                    },
                    _=>unreachable!(),
                };
                let party=if access==Access::Private{self.parties.id(&self.tokens[&id])}else{None};
                let mut roamer_window=None;
                if self.roles.contains_key(&id)
                    || !place.still
                    || (!place.dock() && (place.layer == 0 || place.layer == 3))
                {
                    return self.notice(id, "Stop at a shore or pier, or cast from a boat.");
                }
                if self.casts.occupied(place) {
                    return self.notice(
                        id,
                        "A line is already in the water here. Select the angler to join.",
                    );
                }
                let region=crate::quest::region(place.x,place.y,place.layer);
                let dive_zone=if place.layer==2{
                    let Some(zone)=crate::species::depth_zone(place.x,place.y)else{return self.notice(id,"Dive: Fish inside the Leviathan Trench.");};Some(zone)
                }else{None};
                // Reject before bait, tournament entries, encounter allocation or RNG.
                if let Some(zone)=dive_zone{
                    if let Err(reason)=self.accounts.rows[self.tokens.slot(&id)].depth_access(zone){
                        return self.notice(id,reason);
                    }
                }
                let mut bait_spent=0;
                let mut new_ground=false;
                let fish=if let Some((species,window))=hunt{
                    let Some(h)=crate::roamers::by_species(species)else{return self.notice(id,"Giant hunt: Unknown fish.");};
                    let Some(s)=crate::roamers::sighting(h,tick)else{return self.notice(id,"Giant hunt: The fish has moved on.");};
                    if s.window!=window||!crate::roamers::near(s,place.x,place.y,place.layer)||region!=Some(h.region){return self.notice(id,"Giant hunt: Follow the current sighting and stop nearby.");}
                    if self.roamer_claimed[(species-50) as usize].is_some_and(|w|w>=window){return self.notice(id,"Giant hunt: This sighting has already been landed. Track the next migration.");}
                    if self.active_species.contains(species){return self.notice(id,"Giant hunt: Another crew has hooked this fish. Join their line or wait.");}
                    let g=&self.accounts.rows[self.tokens.slot(&id)];
                    if let Err(reason)=g.can_hunt(h){return self.notice(id,&format!("Giant hunt: {reason}"));}
                    roamer_window=Some(window);
                    crate::species::Catch{species,weight:h.weight,value:h.value,pulls:h.phases[0].pulls}
                }else if let Some(id_boss)=requested{
                    let Some(b)=crate::bosses::definition(id_boss)else{return self.notice(id,"Boss challenge: Unknown challenge.");};
                    if !crate::bosses::near(b,place.x,place.y,place.layer)||region!=Some(b.id){
                        return self.notice(id,"Boss challenge: Sail to the marked challenge waters and stop.");
                    }
                    if self.active_species.contains(b.species){
                        return self.notice(id,"Boss challenge: Another crew is challenging this boss. Join them or wait.");
                    }
                    let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                    if let Err(reason)=g.bosses.can_attempt(b,g.master_quests.permits(),tick){
                        return self.notice(id,&format!("Boss challenge: {reason}"));
                    }
                    if ascended{if let Err(reason)=g.ascended_gate(b){return self.notice(id,&format!("Boss challenge: {reason}"));}}
                    g.bosses.begin(b,tick);
                    crate::species::Catch{species:b.species,weight:b.weight,value:b.value,pulls:crate::bosses::phase(b,0,ascended).pulls}
                }else{
                    let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                    let eligible=if let Some(z)=dive_zone{z!=crate::species::LEVIATHAN_LAIR}else{region.is_some_and(|r|(1..=4).contains(&r))};
                    let fresh=dive_zone.is_none() && g.supplies.take_shrimp();
                    let bias=if fresh {
                        bait_spent=crate::supplies::SHRIMP;
                        crate::supplies::Bias{uncommon:12,rare:0}
                    }else if let Some((item,bias))=g.supplies.take_bait_at(eligible,if dive_zone.is_some(){None}else{region}){bait_spent=item;bias}else{Default::default()};
                    let local_shoal=crate::species::regional_shoal(place.x,place.y,place.layer);
                    let mutations=crate::species::mutation_eligible(place.layer,local_shoal,g.progression.rank,g.blank);
                    let environment=crate::conditions::cast_bonus(tick,place.x,place.y,region,dive_zone);
                    if let Some(zone)=dive_zone{
                        crate::species::select_depth_conditioned(zone,g.progression.rare_bonus(),bias,environment,rng).expect("validated depth zone")
                    }else if fresh && !matches!(region,Some(1..=4)){
                        crate::species::shrimp_catch(shoal||local_shoal,rng)
                    }else{
                        let mut event=0;let mut secret=None;
                        if let Some(r)=region{
                            if g.first_fish==FirstFish::Complete{
                                event=crate::field::migration_bonus(r,place.x,place.y,place.layer,tick);
                                if let Some(site)=crate::field::secret_at(r,place.x,place.y,place.layer){
                                    if crate::field::eligible(site,true,g.progression.rank,g.blank,g.progression.school_tier(r)){
                                        let bit=crate::field::bit(site);new_ground=g.secret_grounds&bit==0;g.secret_grounds|=bit;secret=Some(site.species);
                                    }
                                }
                            }
                        }
                        crate::species::select_field(region,shoal||local_shoal,false,g.progression.rare_bonus()+g.skiff.effects(place.layer).rare,bias,region.and_then(|r|crate::species::tide_at(tick,r)),mutations,environment,event,secret,crate::supplies::spirit_region(bait_spent)==region&&region.is_some(),rng)
                    }
                };
                let f = Fight {
                    owner: id,
                    line:self.next_round+1,
                    cast_tick:tick,
                    access,party,duel:false,
                    guild:self.guilds.identity(&self.tokens[&id]),
                    prestige:self.accounts.rows[self.tokens.slot(&id)].prestige.ticket(),
                    tournament:self.tournaments.start(&self.tokens[&id],fish.species,tick),
                    ranking:self.rankings.start(&self.tokens[&id],party.and_then(|_|self.parties.identity(&self.tokens[&id])),tick),
                    contract:if party.is_some(){self.contract_start(&self.tokens[&id],fish.species)}else{None},
                    mastery_phases:(!ascended&&self.accounts.rows[self.tokens.slot(&id)].legendary.mastery_target(fish.species)).then_some(0),
                    ascended,
                    place,
                    members: Members::solo(Member {
                        id,
                        role: 1,
                        score: 10,
                        answer: None,
                        breaks: 0,
                        misses:0,
                        guard_used:false,
                        applied_skills:0,
                        contract_phases:0,
                        skills:crate::skills::Encounter{focus:self.accounts.rows[self.tokens.slot(&id)].starting_focus(place.layer),..Default::default()},
                        combat:self.accounts.rows[self.tokens.slot(&id)].combat_line(place.layer),
                        recovery:crate::supplies::Uses::with_bonus(self.accounts.rows[self.tokens.slot(&id)].skiff.effects(place.layer).recovery),
                    },inline_members()),
                    invites: Invitations::default(),
                    departed: DepartedAccounts::default(),
                    weight:fish.weight,
                    value:fish.value,
                    species:fish.species,
                    region,
                    roamer_window,
                    remaining:fish.pulls,
                    phase_max:fish.pulls,
                    combat:crate::combat::Profile::for_species(fish.species).map(|mut profile|{if ascended{profile.intensity=4;}profile}),
                    combat_turn:0,
                    attack:crate::combat::Attack::Steady,
                    round: 0,
                    seed: 0,
                    kind: 0,
                    start: 0,
                    end: 0,
                    phase: 0,
                };
                self.cancel_duel_offer(id);
                self.cancel_trade(id,"Trade cancelled by fishing encounter.");
                self.roles.insert(id, (id, 1));
                self.changed.push(id);
                if requested.is_some(){self.inventory(id);}
                if new_ground{self.ecology(id);self.notice(id,"Discovery: You found a hidden cultivation fishing ground. Recorded in your atlas.");}
                if bait_spent!=0{self.supplies(id);self.notice(id,&format!("Supplies: Used {} for this cast.",crate::supplies::name(bait_spent).unwrap()));}
                self.round(f, tick, rng);
            }
            Action::Invite { target } => {
                if !self.can_invite(id,target,tick){return self.notice(id,"Encounter: Helper invitation unavailable.");}
                let Some(f) = self.fights.get_mut(&id) else {
                    return;
                };
                if f.access==Access::Competitive{return self.notice(id,"Encounter: Competitive lines do not allow helpers.");}
                prune_invites(&mut self.invited_by,f,tick);
                if target==id||self.roles.contains_key(&target)
                    || f.departed.contains(&self.tokens,target)
                    || !target_place.is_some_and(|p| p.near(f.place)&&p.near(place))
                    || f.departed.len()>=MAX_DEPARTED
                    || f.members.len() + f.invites.len() >= 5
                    || f.invites.contains_key(&target)
                {
                    return self.notice(id, "No nearby open slot.");
                }
                let expires=tick.saturating_add(crate::social_safety::HELPER_TICKS);
                f.invites.insert(target,expires);
                self.invited_by.entry(target).or_default().insert(id);
                self.out.push((target, json!({"type":"invite","owner":id,"line":f.line,"mode":f.access,"expires":expires})));
                self.received_invite(target,tick);
                self.notice(id, "A helper slot is reserved.");
            }
            Action::DeclineHelper{owner,line}=>{
                if let Some(f)=self.fights.get_mut(&owner){
                    if f.line==line && f.invites.remove(&id).is_some(){
                        unindex_invite(&mut self.invited_by,id,owner);
                    }
                }
            }
            Action::InspectLine{target,request}=>self.inspect_line(id,place,target,request,tick),
            Action::Join { target } | Action::JoinAccess { target,.. } => {
                if self.roles.contains_key(&id) || !place.still {
                    return self.notice(id, "Stand still to join a fight.");
                }
                let Some(mut f) = self.fights.remove(&target) else {
                    return self.notice(id, "That line is gone.");
                };
                prune_invites(&mut self.invited_by,&mut f,tick);
                let admission=self.admission(&f,id,place,tick).and_then(|role|match action{
                    Action::JoinAccess{line,role:expected,..} if line==f.line&&expected==role=>Ok(role),
                    Action::JoinAccess{..}=>Err("Line or access changed. Inspect the encounter again."),
                    Action::Join{..} if f.access==Access::Public=>Ok(role),
                    _=>Err("Inspect and confirm this restricted line before joining."),
                });
                let role=match admission{Ok(role)=>role,Err(reason)=>{
                    self.fights.insert(target,f);
                    return self.notice(id,&format!("Encounter: {reason}"));
                }};
                let regional_boss=crate::bosses::by_species(f.species);
                if let Some(b)=regional_boss{
                    let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                    if let Err(reason)=g.bosses.can_attempt(b,g.master_quests.permits(),tick){
                        self.fights.insert(target,f);
                        return self.notice(id,&format!("Boss challenge: {reason}"));
                    }
                    if f.ascended{if let Err(reason)=g.ascended_gate(b){self.fights.insert(target,f);return self.notice(id,&format!("Boss challenge: {reason}"));}}
                    g.bosses.begin(b,tick);
                }
                if let Some(h)=crate::roamers::by_species(f.species){
                    if let Err(reason)=self.accounts.rows[self.tokens.slot(&id)].can_hunt(h){self.fights.insert(target,f);return self.notice(id,&format!("Giant hunt: {reason}"));}
                }
                if f.invites.remove(&id).is_some(){unindex_invite(&mut self.invited_by,id,target);}
                // Any admitted second participant disqualifies this cast, even if they later leave.
                f.tournament=None;
                if f.contract.as_ref().is_some_and(|r|!r.includes(&self.tokens[&id])){f.contract=None;}
                if let Some(t)=&mut f.ranking{t.solo=false;}
                f.remaining += 1;
                f.phase_max=f.phase_max.saturating_add(1);
                f.members.push(Member {
                    id,
                    role,
                    score: 0,
                    answer: None,
                    breaks: 0,
                        misses:0,
                        guard_used:false,
                        applied_skills:0,
                        contract_phases:0,
                        skills:crate::skills::Encounter{focus:self.accounts.rows[self.tokens.slot(&id)].starting_focus(place.layer),..Default::default()},
                        combat:self.accounts.rows[self.tokens.slot(&id)].combat_line(place.layer),
                        recovery:crate::supplies::Uses::with_bonus(self.accounts.rows[self.tokens.slot(&id)].skiff.effects(place.layer).recovery),
                });
                self.cancel_duel_offer(id);
                self.cancel_trade(id,"Trade cancelled by fishing encounter.");
                self.roles.insert(id, (target, role));
                self.changed.push(id);
                if regional_boss.is_some(){self.inventory(id);}
                self.broadcast(&f);
                self.fights.insert(target, f);
            }
            Action::Leave => self.leave(id),
            Action::Check { round, log } => {
                let Some(&(owner, _)) = self.roles.get(&id) else {
                    return;
                };
                let f = self.fights.get_mut(&owner).unwrap();
                if round != f.round || tick < f.start || tick > f.end {
                    return;
                }
                let member = f.members.iter_mut().find(|m| m.id == id).unwrap();
                if member.answer.is_some() {
                    return;
                }
                member.answer =
                    Some(verify_live(f.kind, f.seed, &log, tick - f.start).unwrap_or((u16::MAX, 0)));
                if f.members.iter().all(|m| m.answer.is_some()) {
                    self.resolve(owner, tick, rng)
                }
            }
            Action::EquipSkill { slot,skill } => {
                if self.roles.contains_key(&id){return self.notice(id,"Technique: Change your loadout outside fishing encounters.");}
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let learned=g.learned_skills();
                if let Err(reason)=g.skill_loadout.equip(slot,skill,learned){return self.notice(id,&format!("Technique: {reason}"));}
                self.inventory(id);
            }
            Action::Tactic { round,tactic } => {
                let Some(&(owner,_))=self.roles.get(&id)else{return self.notice(id,"Combat: Cast a line first.");};
                let f=self.fights.get_mut(&owner).unwrap();
                if f.combat.is_none(){return self.notice(id,"Combat: This fish needs only ordinary reeling.");}
                if f.round!=round||tick>f.start.saturating_add(check_limit(f.kind) as u32){
                    return self.notice(id,"Combat: That fishing check has ended.");
                }
                let m=f.members.iter_mut().find(|m|m.id==id).unwrap();
                if m.answer.is_some()||!m.combat.select(tactic){
                    return self.notice(id,"Combat: Your tactic is already locked for this round.");
                }
                let m=f.members.iter().find(|m|m.id==id).unwrap();
                let g=&self.accounts.rows[self.tokens.slot(&id)];
                self.out.emit(id,CombatState{tag:"combat_state",round,source:None,combat:Self::combat_snapshot(f,m,g)});
            }
            Action::UseSkill { round,skill } => {
                let Some(&(owner,role))=self.roles.get(&id)else{return self.notice(id,"Technique: Cast a line first.");};
                let f=self.fights.get_mut(&owner).unwrap();
                if f.duel{return self.notice(id,"Duel: Techniques are disabled in precision duels.");}
                if round!=f.round||tick>f.start.saturating_add(check_limit(f.kind) as u32){
                    return self.notice(id,"Technique: That fishing check has ended.");
                }
                let m=f.members.iter_mut().find(|m|m.id==id).unwrap();
                if m.answer.is_some(){return self.notice(id,"Technique: Prepare before submitting the check.");}
                let g=&self.accounts.rows[self.tokens.slot(&id)];
                let learned=g.learned_skills();
                if let Err(reason)=crate::skills::check_context(skill,f.combat.is_some(),m.combat.opening){
                    return self.notice(id,&format!("Technique: {reason}"));
                }
                if let Err(reason)=m.skills.activate_with_mastery(&g.skill_loadout,learned,skill,role,tick,g.progression.technique_discount(skill),g.progression.technique_mastered(skill)){
                    return self.notice(id,&format!("Technique: {reason}"));
                }
                self.out.emit(id,Self::skill_snapshot(f.round,m,g));
                if role!=3{
                    if let Some(plan)=Self::crew_plan(f){
                        let msg=json!({"type":"crew_plan","round":f.round,"plans":plan.as_slice()});
                        self.out.emit_shared(f.members.iter().filter(|m|m.role!=3).map(|m|m.id),&msg);
                    }
                }
            }
            Action::BuySkiffItem { item,revision } => {
                if !place.still||!place.shop()||self.roles.contains_key(&id){
                    return self.notice(id,"Skiff: Stand still at a market outside a fishing encounter.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if g.ferry_ticket.is_some(){return self.notice(id,"Skiff: Finish or discard your ferry ticket first.");}
                if let Err(reason)=g.skiff.buy(item,revision,g.first_fish==FirstFish::Complete,g.progression.rank,&mut g.cash,&mut g.material){
                    self.skiff(id);self.inventory(id);return self.notice(id,&format!("Skiff: {reason}"));
                }
                self.inventory(id);self.skiff(id);self.notice(id,"Skiff: Item purchased. Install it at any market.");
            }
            Action::EquipSkiffItem { slot,item,revision } => {
                if !place.still||!place.shop()||self.roles.contains_key(&id){
                    return self.notice(id,"Skiff: Stand still at a market outside a fishing encounter.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if g.ferry_ticket.is_some(){return self.notice(id,"Skiff: Finish or discard your ferry ticket first.");}
                if let Err(reason)=g.skiff.equip(slot,item,revision,g.first_fish==FirstFish::Complete){
                    self.skiff(id);return self.notice(id,&format!("Skiff: {reason}"));
                }
                self.skiff(id);self.notice(id,"Skiff: Loadout updated.");
            }
            Action::CraftSpirit{recipe,revision,target_revision}=>{
                if !place.shop()||!place.still||self.roles.contains_key(&id){return self.notice(id,"Spirit: Stand still at the home market outside fishing.");}
                let Some(r)=crate::spirit::recipe(recipe)else{return self.notice(id,"Spirit: Unknown recipe.");};
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let region=crate::quest::shop_region(place.x,place.y,place.layer).unwrap_or(0);
                let license=g.first_fish==FirstFish::Complete;
                let result=(||->Result<(),&'static str>{
                    let next=g.spirit.prepare(r,revision,region,license,g.progression.rank)?;
                    match r.kind{
                        crate::spirit::Kind::Bait=>{
                            if g.cash<r.coins||g.material<r.materials{return Err("Not enough coins or materials.");}
                            g.supplies.craft_bait(r.target,r.output,target_revision)?;
                            g.cash-=r.coins;g.material-=r.materials;
                        }
                        crate::spirit::Kind::Component=>{
                            let a=crate::tackle::Access{license,rank:g.progression.rank,blank:g.blank,line:g.line,blueprints:g.blueprints,boss_cleared:g.bosses.cleared(),region};
                            g.tackle.forge_spirit(r.target,target_revision,a,&mut g.cash,&mut g.material,&mut g.regional_parts)?;
                        }
                    }
                    g.spirit.consume(r,next);Ok(())
                })();
                self.inventory(id);self.spirit(id);self.supplies(id);self.relics(id);
                match result{Ok(())=>self.notice(id,"Spirit: Recipe completed."),Err(reason)=>self.notice(id,&format!("Spirit: {reason}"))}
            }
            Action::BuySupply { item,quantity,revision } => {
                if !place.still||!place.shop()||self.roles.contains_key(&id){
                    return self.notice(id,"Supplies: Buy supplies at a market while stationary, outside a fight.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if let Err(reason)=g.supplies.buy(item,quantity,revision,g.first_fish==FirstFish::Complete,g.progression.rank,&mut g.cash){
                    self.supplies(id);return self.notice(id,&format!("Supplies: {reason}"));
                }
                self.inventory(id);self.supplies(id);self.notice(id,"Supplies: Purchase confirmed.");
            }
            Action::PackShrimp{revision,haul}=>{
                if !place.trap_spot() || self.roles.contains_key(&id){
                    return self.notice(id,"Supplies: Stop on a shore, pier or skiff to pull the trap.");
                }
                let stock=&mut self.accounts.rows[self.tokens.slot(&id)].supplies;
                let result=stock.pack_shrimp(revision,haul,tick);
                self.supplies(id);
                match result{
                    Ok(n)=>self.notice(id,&format!("Supplies: Hauled {n} live shrimp.")),
                    Err(reason)=>self.notice(id,&format!("Supplies: {reason}")),
                }
            }
            Action::MarketBundle{revision,window}=>{
                if !place.shop()||!place.still||self.roles.contains_key(&id){
                    return self.notice(id,"Market: Stand still at a market first.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let result=g.supplies.buy_shrimp(revision,window,tick,&mut g.cash);
                self.supplies(id);
                match result{
                    Ok(())=>{self.inventory(id);self.notice(id,"Market: Live shrimp added to your bait box.");}
                    Err(reason)=>self.notice(id,&format!("Market: {reason}")),
                }
            }
            Action::SelectBait { item,revision } => {
                if !place.still||self.roles.contains_key(&id){return self.notice(id,"Supplies: Stop and leave your line before changing bait.");}
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if let Err(reason)=g.supplies.select(item,revision){
                    self.supplies(id);return self.notice(id,&format!("Supplies: {reason}"));
                }
                self.supplies(id);self.notice(id,"Supplies: Bait selection confirmed.");
            }
            Action::Recover { item,revision,round } => {
                let Some(&(owner,_))=self.roles.get(&id)else{return self.notice(id,"Supplies: Recovery requires advanced fishing combat.");};
                let f=self.fights.get_mut(&owner).unwrap();
                if f.combat.is_none()||round!=f.round||tick>f.start.saturating_add(check_limit(f.kind) as u32){
                    return self.notice(id,"Supplies: Not an active advanced check.");
                }
                let m=f.members.iter_mut().find(|m|m.id==id).unwrap();
                if m.answer.is_some(){return self.notice(id,"Supplies: Recover before submitting your check.");}
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                match g.supplies.recover(item,revision,&mut m.recovery,&mut m.skills.focus,&mut m.combat){
                    Err(reason)=>{self.supplies(id);return self.notice(id,&format!("Supplies: {reason}"));},
                    Ok(amount)=>{
                        let m=f.members.iter().find(|m|m.id==id).unwrap();
                        self.out.emit(id,CombatState{tag:"combat_state",round,source:Some("supply"),combat:Self::combat_snapshot(f,m,g)});
                        self.out.emit(id,Self::skill_snapshot(round,m,g));
                        self.supplies(id);self.notice(id,&format!("Supplies: {} recovered {amount}.",crate::supplies::name(item).unwrap()));
                    }
                }
            }
            Action::ForgeComponent { component,revision } => {
                if !place.still||!place.shop()||self.roles.contains_key(&id){
                    return self.notice(id,"Tackle: Stand still at a market outside a fishing encounter.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let a=crate::tackle::Access{license:g.first_fish==FirstFish::Complete,rank:g.progression.rank,blank:g.blank,line:g.line,blueprints:g.blueprints,boss_cleared:g.bosses.cleared(),region:crate::quest::shop_region(place.x,place.y,place.layer).unwrap_or(0)};
                if let Err(reason)=g.tackle.forge(component,revision,a,&mut g.cash,&mut g.material,&mut g.regional_parts){
                    self.inventory(id);self.relics(id);return self.notice(id,&format!("Tackle: {reason}"));
                }
                self.inventory(id);self.relics(id);self.notice(id,"Tackle: Component crafted. Equip it at any market.");
            }
            Action::RefineComponent { component,revision } => {
                if !place.still||!place.shop()||self.roles.contains_key(&id){
                    return self.notice(id,"Tackle: Stand still at a market outside a fishing encounter.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                let a=crate::tackle::Access{license:g.first_fish==FirstFish::Complete,rank:g.progression.rank,blank:g.blank,line:g.line,blueprints:g.blueprints,boss_cleared:g.bosses.cleared(),region:crate::quest::shop_region(place.x,place.y,place.layer).unwrap_or(0)};
                if let Err(reason)=g.tackle.refine(component,revision,a,&mut g.cash,&mut g.material,&mut g.regional_parts){
                    self.inventory(id);self.relics(id);return self.notice(id,&format!("Tackle: {reason}"));
                }
                let level=g.tackle.level(component);
                self.inventory(id);self.relics(id);self.notice(id,&format!("Tackle: Refinement +{level} completed."));
            }
            Action::EquipComponent { slot,component,revision } => {
                if !place.still||!place.shop()||self.roles.contains_key(&id){
                    return self.notice(id,"Tackle: Stand still at a market outside a fishing encounter.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if let Err(reason)=g.tackle.equip(slot,component,revision){
                    self.inventory(id);self.relics(id);return self.notice(id,&format!("Tackle: {reason}"));
                }
                self.inventory(id);self.relics(id);self.notice(id,"Tackle: Component loadout updated.");
            }
            Action::Forge { fitting } => {
                let Some(def)=crate::equipment::definition(fitting)else{return self.notice(id,"Workshop: Unknown fitting.");};
                if !place.still||self.roles.contains_key(&id)||crate::quest::shop_region(place.x,place.y,place.layer)!=Some(def.region){
                    return self.notice(id,"Workshop: Forge this fitting at its island market while standing still.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if g.first_fish!=FirstFish::Complete{return self.notice(id,"Workshop: Complete the first-catch tutorial first.");}
                if let Err(reason)=g.fittings.forge(fitting,g.blueprints,g.blank,g.line,&mut g.cash,&mut g.material,&mut g.regional_parts){
                    return self.notice(id,&format!("Workshop: {reason}"));
                }
                let gear=g.quest_gear();g.master_quests.credit(crate::quest::Event::Equipment(gear));
                self.inventory(id);self.notice(id,"Workshop: Fitting forged. Equip it at any market.");
            }
            Action::EquipFitting { fitting } => {
                if !place.still||!place.shop()||self.roles.contains_key(&id){
                    return self.notice(id,"Workshop: Change fittings at a market when not fishing.");
                }
                let g=&mut self.accounts.rows[self.tokens.slot(&id)];
                if let Err(reason)=g.fittings.equip(fitting){return self.notice(id,&format!("Workshop: {reason}"));}
                self.inventory(id);self.notice(id,if fitting==0{"Workshop: Fitting removed."}else{"Workshop: Fitting equipped."});
            }
            Action::Sell { .. } | Action::MarketSale{..} | Action::Harvest { .. } | Action::Craft { .. } | Action::Claim => {
                if !place.shop() || !place.still || self.roles.contains_key(&id) {
                    return self.notice(id, "Market: Stand still at a market outside a fishing encounter.");
                }
                let g = &mut self.accounts.rows[self.tokens.slot(&id)];
                let mut spirit_changed=false;
                match action {
                    Action::Sell { revision, index } | Action::MarketSale{revision,index,..} | Action::Harvest { revision, index } => {
                        if revision != g.bag_revision {
                            return self.notice(id, "Market: Creel changed. Select the catch again.");
                        }
                        let Some(next) = g.bag_revision.checked_add(1) else {
                            return self.notice(id, "Market: Transaction limit reached.");
                        };
                        let Some(slot) = g.bag.len().checked_sub(1).and_then(|last| last.checked_sub(index)) else {
                            return self.notice(id, "Market: That catch is no longer available.");
                        };
                        let buyer=if let Action::MarketSale{window,..}=action {
                            let Some(b)=crate::market_tides::buyer(tick,window) else{
                                return self.notice(id,"Market: A new buyer arrived. Review the price and sell again.");
                            };
                            Some(b)
                        }else{None};
                        let (weight, value, species) = g.bag.remove(slot);
                        g.bag_revision = next;
                        if let Some(b)=buyer {
                            g.cash=g.cash.saturating_add(b.price(weight,value));
                        }else if matches!(action, Action::Sell { .. }) {
                            g.cash = g.cash.saturating_add(value as u64)
                        } else {
                            g.material = g.material.saturating_add(harvest_materials(weight, species));
                            spirit_changed=g.spirit.harvest(species);
                            if let Some((region,amount))=crate::species::regional_drop(species){g.regional_parts[region]=g.regional_parts[region].saturating_add(amount);}
                            if let Some(island)=crate::quest::shop_region(place.x,place.y,place.layer){
                                g.master_quests.credit(crate::quest::Event::Harvest{island,weight,species});
                            }
                        }
                    }
                    Action::Craft { part } => {
                        if let Err(reason)=g.start_commission(part.as_str(),tick){return self.notice(id,&format!("Workshop: {reason}"));}
                    }
                    Action::Claim => if let Err(reason)=g.collect_commission(tick){return self.notice(id,reason);},
                    _ => unreachable!(),
                }
                self.inventory(id);if spirit_changed{self.spirit(id);}
            }
        }
    }
    fn resolve(&mut self, owner: u32, tick: u32, rng: &mut SplitMix64) {
        let mut f = self.fights.remove(&owner).unwrap();
        self.deadlines.remove(&(f.end, f.round));
        if f.duel{
            for m in &mut f.members{
                let q=m.answer.map_or(0,|a|a.1).min(150);
                m.score+=u32::from(q);if q==0{m.misses+=1;}
            }
            f.remaining-=1;
            if f.remaining==0{self.finish_duel(f,true);}else{self.round(f,tick,rng);}
            return;
        }
        if let Some(run)=&mut f.tournament{run.check(f.members[0].answer.map_or(0,|a|a.1));}
        let combo=if f.members.len()>1&&f.members[0].skills.armed!=0&&f.members.iter().any(|m|m.role==2&&m.skills.armed!=0){
            let participants=CrewRows::build(&f.members,stack_crew_rows(),|m|crate::crew::Participant{id:m.id,role:m.role,skill:m.skills.armed,
                quality:m.answer.map_or(0,|a|a.1),tactic:m.combat.tactic,tension:m.combat.tension,endurance:m.combat.endurance,endurance_max:m.combat.endurance_max});
            crate::crew::choose(f.combat.is_some(),&participants)
        }else{None};
        if let Some(c)=combo{
            if let Some(run)=&mut f.contract{run.combo=true;}
            let msg=json!({"type":"crew_result","round":f.round,"combo":c.id,"owner":c.owner,"helper":c.helper});
            let allies=f.members.iter_mut().filter(|m|m.role!=3).map(|m|{
                c.recover(m.id,&mut m.combat);
                m.id
            });
            self.out.emit_shared(allies,&msg);
        }
        let ranks = rank_members(&f.members);
        let regional_boss=crate::bosses::by_species(f.species);
        let roamer=crate::roamers::by_species(f.species);
        let phase=regional_boss.map(|b|crate::bosses::phase(b,f.phase,f.ascended)).or_else(||roamer.map(|h|&h.phases[f.phase as usize]));
        let productive=|m:&Member|m.answer.is_some_and(|a|a.1>0)&&(f.combat.is_none()||m.combat.productive());
        let paired_hit=f.members.iter().any(|m|m.id==owner&&productive(m))&&f.members.iter().any(|m|m.role==2&&productive(m));
        let (crew_pct,owner_guard)=f.members.iter().fold((0u32,false),|(bonus,guard),m|{
            let (b,g)=m.skills.team(m.answer.map_or(0,|a|a.1));
            let b=if f.combat.is_some()&&!m.combat.productive(){0}else{b};
            (bonus.max(b),guard||g)
        });
        for (rank, &i) in ranks[..f.members.len()].iter().enumerate() {
            let m = &mut f.members[i];
            let g = &self.accounts.rows[self.tokens.slot(&m.id)];
            let q=m.answer.map_or(0,|a|a.1);
            let armed=m.skills.armed;
            let evolved=m.skills.armed_evolved;
            // No unlocked/equipped techniques: preserve the old calculation.
            let mut effect=crate::skills::Outcome::default();
            if g.skill_loadout.any()||g.progression.attributes!=[0;5]||g.progression.stance!=0{
                let streak=m.skills.streak;
                effect=m.skills.resolve(q);
                // Give each introductory technique a distinct use in solo fights.
                match armed {
                    1 if q>=125 && streak>=2 => effect.pulls+=1,
                    2 if q>=110 && f.combat.is_some()=>effect.renew=12,
                    3 if q>=115 && f.combat.is_some() && m.combat.productive()=>
                        m.combat.tension=m.combat.tension.saturating_sub(10),
                    4 if q>=130 && f.combat.is_some() && m.combat.productive() && m.combat.endurance>=5=>{
                        effect.fatigue=5;effect.pulls+=1;
                    }
                    _=>{}
                }
                if q>0 { m.skills.focus=m.skills.focus.saturating_add(g.progression.extra_focus()).min(crate::skills::MAX_FOCUS); }
            }
            if q>0 {
                let score=[100, 70, 50, 35, 25][rank] * q as u32 / 100;
                let (score,pulls)=crate::equipment::success(g.fittings.equipped(),m.role,q,score,crate::balance::rod_pulls(g.blank,q));
                let (score,pulls)=g.tackle.success(q,f.combat.is_some()&&m.combat.opening,score,pulls);
                let bonus=effect.score_pct+g.progression.control_pct()+g.progression.stance_score_pct(m.role,q,paired_hit)+combo.map_or(0,|c|c.score(m.id))+if m.role!=3{crew_pct}else{0};
                let score=score+score*bonus/100;
                let raw=pulls+effect.pulls+g.progression.strength_pulls(q)+g.progression.stance_pulls(q)+combo.map_or(0,|c|c.pulls(m.id));
                let effective=phase.map_or(raw,|p|p.effective_pulls(q,raw));
                if effect.repair>0||effect.relief>0||effect.renew>0{
                    // Credit only actual recovery of pre-existing damage or resources.
                    effect.applied=false;
                    if effect.repair>0&&m.breaks>0{
                        effect.applied=true;m.breaks=m.breaks.saturating_sub(effect.repair);
                    }
                    if f.combat.is_some(){
                        let before=(m.combat.tension,m.combat.endurance);
                        m.combat.tension=m.combat.tension.saturating_sub(effect.relief);
                        m.combat.endurance=m.combat.endurance.saturating_add(effect.renew).min(m.combat.endurance_max);
                        effect.applied|=before!=(m.combat.tension,m.combat.endurance);
                    }
                }
                // Forbidden backlash is separate from miss guards and repairs.
                m.breaks=m.breaks.saturating_add(effect.extra_damage);
                let (effective,score)=if let Some(profile)=f.combat{
                    m.combat.tension=m.combat.tension.saturating_add(effect.strain);
                    m.combat.endurance=m.combat.endurance.saturating_sub(effect.fatigue);
                    let result=m.combat.settle_attack(profile,f.attack,q,effective,m.id==owner&&owner_guard);
                    // A repair can only address damage incurred earlier.
                    m.breaks=m.breaks.saturating_add(result.damage);
                    if m.combat.reaction==crate::combat::Reaction::Countered{
                        if m.id==owner&&q>=110&&matches!((f.species,f.attack),
                            (18,crate::combat::Attack::DragonCrush)|(19,crate::combat::Attack::Mirror)|
                            (20,crate::combat::Attack::Bulwark)|(21,crate::combat::Attack::StormRend)){
                            if let Some(mask)=&mut f.mastery_phases{*mask|=1u8<<f.phase;}
                        }
                        m.skills.focus=m.skills.focus.saturating_add(g.tackle.counter_focus()).min(crate::skills::MAX_FOCUS);
                    }
                    // Release never awards contribution or pull damage, even
                    // when a phase bonus or offensive technique is prepared.
                    if !m.combat.productive()&&(effect.score_pct>0||effect.pulls>0||crate::skills::is_crew_score(armed)){effect.applied=false;}
                    (result.pulls,score*result.score_pct/100)
                }else{(effective,score)};
                if f.contract.is_some()&&q>=crate::crew_contract::QUALITY&&score>0&&effective>0{m.contract_phases|=1u8<<f.phase;}
                m.score=m.score.saturating_add(score);
                f.remaining=f.remaining.saturating_sub(effective);
            } else {
                m.misses=m.misses.saturating_add(1);
                // Skill wards and crew protection take priority over the
                // once-per-encounter fitting guard. Risk damage is separate.
                if !effect.guard&&!(m.id==owner&&owner_guard)&&!crate::equipment::absorb_miss(g.fittings.equipped(),&mut m.guard_used){
                    m.breaks=m.breaks.saturating_add(1);
                }
                m.breaks=m.breaks.saturating_add(effect.extra_damage+phase.map_or(0,|p|p.miss_damage));
                if let Some(profile)=f.combat{
                    m.combat.tension=m.combat.tension.saturating_add(effect.strain);
                    m.combat.endurance=m.combat.endurance.saturating_sub(effect.fatigue);
                    let result=m.combat.settle_attack(profile,f.attack,0,0,m.id==owner&&owner_guard);m.breaks=m.breaks.saturating_add(result.damage);
                }
            }
            if armed!=0{
                if effect.applied{m.applied_skills|=1u32<<(armed-1);if q>0{m.skills.last_applied=armed;}}
                self.out.push((m.id,json!({"type":"skill_result","round":f.round,"skill":armed,"applied":effect.applied,"evolved":evolved,"focus":m.skills.focus})));
            }
        }
        if let Some(p)=phase{if paired_hit{f.remaining=f.remaining.saturating_sub(p.crew_bonus);}}
        // All encounters settle line damage before advancing or paying out.
        let boss = regional_boss.is_some() || roamer.is_some() || f.species == crate::species::LEVIATHAN;
        if f.members[0].breaks >= self.accounts.rows[self.tokens.slot(&owner)].line_limit() {
            self.finish(f, if boss { "The boss snapped the owner's line." } else { "The owner's line snapped." });
            return;
        }
        let departed = &mut f.departed;
        f.members.retain(|m| {
            if m.breaks < self.accounts.rows[self.tokens.slot(&m.id)].line_limit() { return true; }
            departed.insert(&self.tokens,m.id);
            self.roles.remove(&m.id);
            self.changed.push(m.id);
            self.out.push((m.id, json!({"type":"ended","text":if boss {"The boss snapped your line."} else {"Your line snapped."}})));
            false
        });
        if crate::combat::heals_stamina(f.attack){
            let countered=f.members.iter().any(|m|m.combat.reaction==crate::combat::Reaction::Countered);
            f.remaining=crate::combat::recover_stamina(f.attack,f.remaining,f.phase_max,countered);
        }
        if f.remaining==0&&(regional_boss.is_some()||roamer.is_some())&&f.phase<2{
            f.phase+=1;
            let pulls=if let Some(h)=roamer{h.phases[f.phase as usize].pulls}else{crate::bosses::phase(regional_boss.unwrap(),f.phase,f.ascended).pulls};
            f.remaining=pulls+(f.members.len()-1) as u32;
            f.phase_max=f.remaining;
            f.combat_turn=0;
            self.round(f,tick,rng);return;
        }
        if f.remaining == 0 && f.species == crate::species::LEVIATHAN && f.phase < crate::balance::LEVIATHAN_PHASES-1 {
            f.phase += 1;
            f.remaining = crate::balance::leviathan_pulls(f.phase) + (f.members.len() - 1) as u32;
            f.phase_max=f.remaining;
            f.combat_turn=0;
            self.round(f, tick, rng);
            return;
        }
        if f.species==crate::species::LEVIATHAN&&f.phase==crate::balance::LEVIATHAN_PHASES-1{
            f.remaining=crate::combat::final_stamina(f.attack,f.remaining,f.members[0].combat.reaction==crate::combat::Reaction::Countered);
        }
        if f.remaining == 0 {
            self.unregister_fight(&f);
            if let Some(window)=f.roamer_window{self.roamer_claimed[(f.species-50) as usize]=Some(window);}
            let winner = f
                .members
                .iter()
                .enumerate()
                .filter(|(_,m)| m.role != 2)
                .max_by_key(|(index,m)| {
                    (m.score,m.id == owner,std::cmp::Reverse(*index))
                })
                .unwrap()
                .1.id;
            let total = f.members.iter().map(|m| m.score as u64).sum::<u64>().max(1);
            let region=f.region;
            // A guild expedition is a real shared catch, not a passive guild bonus.
            if let Some(ticket)=f.guild{
                if winner==owner&&f.departed.is_empty()&&f.members.len()>=2{
                    let participants=CrewRows::build(&f.members,stack_crew_rows(),|m|{
                        let key=&self.tokens[&m.id];
                        crate::guild::Participant{key,role:m.role,score:m.score,licensed:self.accounts[key].first_fish==FirstFish::Complete}
                    });
                    self.guilds.credit(ticket,f.species,f.weight,true,false,&participants);
                }
            }
            let contract=self.contract_qualified(&f,winner);
            let solo=f.members.len()==1&&f.departed.is_empty();
            let qualified_crew=boss&&winner==owner&&f.members[0].score>10&&f.members.iter().skip(1).any(|m|m.role==2&&m.score>0&&u64::from(m.score)*20>=total);
            let mut ranked_solo=false;let mut ranked_crew=false;
            if let Some(ticket)=f.ranking{
                if winner==owner&&f.members[0].score>10&&f.departed.is_empty(){
                    if f.members.len()==1{ranked_solo=self.rankings.solo_credit(&self.tokens[&owner],ticket,f.line,f.species,f.weight,tick);}
                    else if f.access==Access::Private&&f.members.iter().skip(1).all(|m|m.role==2&&m.score>0&&u64::from(m.score)*20>=total){
                        let members=CrewRows::build(&f.members,stack_crew_rows(),|m|self.tokens[&m.id].as_str());
                        ranked_crew=self.rankings.team_credit(ticket,self.parties.identity(&self.tokens[&owner]),&members,f.line,f.species,f.weight,tick);
                    }
                }
            }
            for m in &f.members {
                let g = &mut self.accounts.rows[self.tokens.slot(&m.id)];
                let discovery=m.id==winner&&!(if f.species>=crate::species::FIELD_START{crate::species::field_discovered(g.field_seen,f.species)}else{crate::species::discovered(g.species_seen,g.ecology_seen,f.species)});
                let mut cash = if m.id == winner {
                    g.bag.push((f.weight, f.value, f.species));
                    g.bag_revision = g.bag_revision.saturating_add(1);
                    crate::species::discover(&mut g.species_seen,&mut g.ecology_seen,f.species);
                    crate::species::discover_field(&mut g.field_seen,f.species);
                    g.blueprints|=crate::species::blueprint(f.species);
                    let gear=g.quest_gear();g.master_quests.credit(crate::quest::Event::Equipment(gear));
                    g.landed = true;
                    if g.first_fish == FirstFish::Active {
                        g.first_fish = FirstFish::Ready;
                    }
                    0
                } else {
                    let v = if m.score as u64 * 20 >= total {
                        (f.value as u64 * m.score as u64 / (2 * total)).max(1)
                    } else {
                        0
                    };
                    g.cash = g.cash.saturating_add(v);
                    v
                };
                let mut first_clear=false;let mut ascended_clear=false;
                let mut guardian_core=0;
                let mut abyssal_essence=false;let mut new_schematics=false;
                if f.species==crate::species::LEVIATHAN&&(m.score>(if m.role==1{10}else{0}))&&(m.id==winner||(m.role==2&&winner==owner&&m.score as u64*20>=total)){
                    let known=g.tackle.relic_snapshot().0!=0;
                    abyssal_essence=g.tackle.award_abyssal();new_schematics=abyssal_essence&&!known;
                }
                if let Some(b)=regional_boss{
                    if m.id==winner||(m.role==2&&winner==owner&&m.score>0&&m.score as u64*20>=total){
                        first_clear=g.bosses.clear(b);
                        if f.ascended&&winner==owner&&m.role!=3&&m.score>(if m.role==1{10}else{0}){
                            ascended_clear=g.bosses.award_ascended(b,&mut g.cash,&mut g.regional_parts[(b.id-1) as usize]);
                            if ascended_clear{cash=cash.saturating_add(b.ascended.coins);}
                        }
                        if g.tackle.award_core(b.id){guardian_core=b.id;}
                        if first_clear{
                            g.cash=g.cash.saturating_add(b.first_coins);
                            cash=cash.saturating_add(b.first_coins);
                            let slot=(b.id-1) as usize;
                            g.regional_parts[slot]=g.regional_parts[slot].saturating_add(b.first_parts);
                            let gear=g.quest_gear();g.master_quests.credit(crate::quest::Event::Equipment(gear));
                        }
                    }
                }
                if let Some(island)=region {
                    g.master_quests.credit(crate::quest::Event::Catch{island,catch:crate::quest::CatchEvent{won:m.id==winner,owner_won:winner==owner,weight:f.weight,species:f.species,breaks:m.misses,role:m.role,score:m.score,total}});
                    if m.applied_skills!=0&&(m.id==winner||(m.role==2&&winner==owner&&m.score>0&&m.score as u64*20>=total)){
                        g.master_quests.credit(crate::quest::Event::Technique{island,skills:m.applied_skills});
                    }
                }
                let before=(g.progression.xp,g.progression.catches,g.progression.shares,g.progression.best,g.progression.crew_best);
                let schools_before=g.progression.school_xp;
                let credit=crate::progression::Credit{
                    species:f.species,weight:f.weight,role:m.role,score:m.score,total,
                    won:m.id==winner,owner_won:winner==owner,discovery,
                };
                if let Some(contract)=contract{if g.contracts.earn(contract){self.out.push((m.id,json!({"type":"contract_earned","contract":contract,"line":f.line})));}}
                if ranked_solo&&m.id==owner{g.ranking_career.solo(f.weight);}
                if ranked_crew{g.ranking_career.crew();}
                let solo_crown=g.crown.credit_solo(credit,f.members.len()==1&&f.departed.is_empty());
                g.records.credit(credit);
                g.career.credit(credit,m.misses,solo,qualified_crew);
                if g.first_fish==FirstFish::Complete{g.prestige.credit(credit,solo,m.misses,f.ascended,f.prestige);}
                if g.first_fish==FirstFish::Complete{g.voyages.credit(credit,m.misses,f.cast_tick,tick);}
                g.association.credit(credit);
                g.association.credit_rival(credit,tick);
                // No active favor in an untouched tavern book: do not
                // allocate an optional record for every fishing catch.
                with_materialized(&mut g.tavern,|book|book.credit_favor(credit,u32::from(m.misses)));
                g.legendary.credit(credit,m.applied_skills);
                let proof=f.mastery_phases.map(|phases|crate::legendary::MasteryProof{
                    solo:f.members.len()==1&&f.departed.is_empty(),phases,misses:m.misses,skills:m.applied_skills,
                });
                if g.legendary.credit_expedition(credit,proof){
                    self.out.push((m.id,json!({"type":"notice","text":"Legendary trial: Expedition feat complete. Visit the guest to review your next objective."})));
                }
                g.festivals.credit(credit,m.misses,tick);
                if let Some(run)=f.tournament{self.tournaments.credit(&self.tokens[&m.id],run,f.line,credit,tick);}
                let xp=g.progression.credit(credit);
                // A catch with no applied skill cannot credit mastery. Its
                // inventory still calculates the current unlock mask below.
                let learned=if m.applied_skills==0 {0} else {g.learned_skills()};
                let mastered_before=g.progression.mastered_mask(m.applied_skills);
                let mastery_changed=g.progression.credit_mastery(credit,m.applied_skills,learned);
                let school_crown_changed=mastery_changed&&schools_before!=g.progression.school_xp&&g.progression.all_schools_mastered();
                let perfected=if mastery_changed{g.progression.mastered_mask(m.applied_skills)&!mastered_before}else{0};
                let changed=mastery_changed||before!=(g.progression.xp,g.progression.catches,g.progression.shares,g.progression.best,g.progression.crew_best);
                self.out.push((m.id,json!({"type":"payout","winner":winner,"weight":f.weight,"species":f.species,"score":m.score,"cash":cash,"first_clear":first_clear,"ascended_clear":ascended_clear,"xp":xp,"perfected":perfected,"guardian_core":guardian_core,"abyssal_essence":abyssal_essence,"new_schematics":new_schematics})));
                if changed { self.out.progression(m.id, g); }
                self.out.inventory(m.id, g);
                if guardian_core!=0||abyssal_essence{self.out.relics(m.id, g);}
                if ascended_clear||solo_crown||school_crown_changed{self.out.legendary_titles(m.id, g);}
                if discovery&&f.species>crate::species::BASE_COUNT as u8{self.out.ecology(m.id, g);}
                self.roles.remove(&m.id);
                self.changed.push(m.id);
            }
        } else {
            self.round(f, tick, rng);
        }
    }
    fn finish(&mut self, f: Fight, reason: &str) {
        if f.duel{return self.finish_duel(f,false);}
        self.unregister_fight(&f);
        self.deadlines.remove(&(f.end, f.round));
        for m in &f.members {
            self.roles.remove(&m.id);
            self.changed.push(m.id);
        }
        self.out.emit_shared(f.members.iter().map(|m|m.id),&NoticeMessage{tag:"ended",text:reason});
    }
    pub fn leave(&mut self, id: u32) {
        self.cancel_trade(id,"Trade cancelled. Angler left or changed layer.");
        self.cancel_duel_offer(id);
        let Some((owner, _)) = self.roles.remove(&id) else {
            return;
        };
        let mut f = self.fights.remove(&owner).unwrap();
        if f.duel{return self.finish_duel(f,false);}
        if id == owner {
            self.finish(f, "The owner reeled in.");
            return;
        }
        f.departed.insert(&self.tokens,id);
        f.members.retain(|m| m.id != id);
        self.changed.push(id);
        self.out
            .push((id, json!({"type":"ended","text":"You left the fight."})));
        self.broadcast(&f);
        self.fights.insert(owner, f);
    }
    pub fn disconnect(&mut self, id: u32) {
        self.leave(id);
        self.waiting.remove(&id);
        if let Some(session) = self.tokens.remove(&id) {
            self.accounts.online[session.slot]=false;
            let t=session.token;
            let affected=self.parties.disconnect(&t);
            self.party_updates(affected,None);
            let affected=self.guilds.disconnect(&t);
            self.guild_updates(affected,None);
        }
        if let Some(owners) = self.invited_by.remove(&id) {
            for owner in owners.into_owners() {
                if let Some(f) = self.fights.get_mut(&owner) { f.invites.remove(&id); }
            }
        }
    }
    pub fn advance(&mut self, tick: u32, rng: &mut SplitMix64) {
        while let Some(((end, _), owner)) = self.deadlines.first() {
            if end > tick {
                break;
            }
            self.resolve(owner, tick, rng)
        }
    }
}

/// The simulation publishes immutable input batches. Only the worker owns
/// accounts and fights. A deadline wakes it even if every angler stays silent.
pub enum Input {
    Act(u32, Place, Option<Place>, Action, bool),
    Chat(crate::chat::Submission),
    Leave(u32),
    Disconnect(u32),
}
pub(crate) const REPLY_ROWS:usize=256;
pub(crate) const REPLY_BYTES:usize=512<<10;
pub(crate) const REPLY_DRAIN:usize=8;
const WORK_ROWS:usize=4096;
const WORK_HEAP:usize=8<<20;
const WORK_DEPTH:usize=2;
const REPLY_DEPTH:usize=4;

pub struct Reply {
    pub(crate) tick:u32,
    final_chunk:bool,
    pub frames: Vec<(u32, Vec<u8>)>,
    pub players: Vec<(u32, u8, bool, bool, bool)>,
    deadline: Option<u32>,
    input_buffer: Vec<Input>,
    issued_buffer: Vec<u32>,
}
impl Reply{
    fn empty(tick:u32)->Self{
        Self{tick,frames:Vec::new(),players:Vec::new(),deadline:None,final_chunk:false,input_buffer:Vec::new(),issued_buffer:Vec::new()}
    }
}
type PlayerFlags=(u32,u8,bool,bool,bool);
#[derive(Default)]
struct ReplyStorage {
    frames:Vec<(u32,Vec<u8>)>,
    players:Vec<PlayerFlags>,
    pool:FramePool,
}
impl ReplyStorage {
    fn accept(&mut self,mut reply:Reply) {
        for (_,bytes) in reply.frames.drain(..){self.pool.give(bytes);}
        reply.players.clear();
        if reply.frames.capacity()<=MAX_REPLY_ROWS&&reply.frames.capacity()>self.frames.capacity(){
            self.frames=reply.frames;
        }
        if reply.players.capacity()<=MAX_REPLY_ROWS&&reply.players.capacity()>self.players.capacity(){
            self.players=reply.players;
        }
    }
}
struct WorkBatch {
    tick:u32,
    issued:Vec<u32>,
    inputs:Vec<Input>,
    recycled:ReplyStorage,
}
pub struct Worker {
    send:Option<std::sync::mpsc::SyncSender<WorkBatch>>,
    receive:Option<std::sync::mpsc::Receiver<Reply>>,
    seed:u64,
    pub inputs:Vec<Input>,
    issued:Vec<u32>,
    heap:usize,
    saturated:bool,
    epoch:u64,
    retired:std::collections::VecDeque<(u32,u32)>,
    deadline:Option<u32>,
    recycled:ReplyStorage,
}
impl Worker {
    // Core-only worlds allocate no worker channels or species tables. The
    // seed is captured at world creation to preserve the original RNG stream.
    pub fn new(seed:u64)->Self {
        Self{send:None,receive:None,seed,inputs:Vec::new(),issued:Vec::new(),heap:0,saturated:false,epoch:0,retired:Default::default(),deadline:None,
            recycled:ReplyStorage::default()}
    }
    fn start(&mut self) {
        if self.send.is_some(){return;}
        let seed=self.seed;
        let (send,commands)=std::sync::mpsc::sync_channel::<WorkBatch>(WORK_DEPTH);
        let (results, receive) = std::sync::mpsc::sync_channel::<Reply>(REPLY_DEPTH);
        std::thread::Builder::new()
            .name("fishery".into())
            .spawn(move || {
                crate::affinity::pin(crate::affinity::Role::Fish,0);
                crate::species::warm_tables();
                eprintln!("fishery account_layout={} gear_bytes={}",crate::cold_account::layout(),std::mem::size_of::<Gear>());
                let mut game = Fishery::default();
                #[cfg(feature="devtools")]
                {game.dev_mode=crate::dev::enabled();}
                let mut rng = SplitMix64(seed);
                for WorkBatch{tick,mut inputs,mut issued,mut recycled} in commands {
                    if recycle_replies(){game.out.reclaim(&mut recycled);}
                    game.out.publisher=Some((results.clone(),tick,0));
                    debug_assert_eq!(inputs.len(),issued.len());
                    for (input,tick) in inputs.drain(..).zip(issued.drain(..)) {
                        match input {
                            Input::Act(id, place, target, action, shoal) => {
                                game.act(id, place, target, action, tick, shoal, &mut rng);
                                game.changed.push(id);
                            }
                            Input::Chat(msg)=>game.chat(msg,tick),
                            Input::Leave(id) => game.leave(id),
                            Input::Disconnect(id) => game.disconnect(id),
                        }
                    }
                    game.advance(tick, &mut rng);
                    game.changed.sort_unstable();
                    game.changed.dedup();
                    // emit_frame has already bounded and sent every full
                    // prefix. Move its tail directly to the channel and fill
                    // spare rows with flags in sorted, deduplicated ID order.
                    let mut chunk=Reply::empty(tick);
                    chunk.frames=game.out.take_frames();
                    chunk.players=recycled.players;
                    for &id in &game.changed {
                        if chunk.frames.len()+chunk.players.len()==REPLY_ROWS {
                            if results.send(chunk).is_err(){return}
                            chunk=Reply::empty(tick);
                        }
                        chunk.players.push(game.player_flags(id));
                    }
                    game.changed.clear();
                    chunk.final_chunk=true;
                    chunk.deadline=game.deadlines.first().map(|((t, _), _)| t);
                    if inputs.capacity()<=WORK_ROWS{chunk.input_buffer=inputs;}
                    if issued.capacity()<=WORK_ROWS{chunk.issued_buffer=issued;}
                    if results.send(chunk).is_err(){break}
                }
            })
            .expect("start fishery");
        self.send=Some(send);
        self.receive=Some(receive);
    }
    // Leave/disconnect before the first extension event have no fishery
    // account, role, invitation or pending fight to clean up. After the
    // worker starts, forward EVERY input, including incoming-target cleanup.
    pub(crate) fn started(&self)->bool{self.send.is_some()}
    pub(crate) fn epoch(&self)->u64{self.epoch}
    pub(crate) fn retire(&mut self,tick:u32,id:u32,joined:u64){
        if self.send.is_none(){return}
        if self.room(1){self.push_at(tick,Input::Disconnect(id));}
        else if joined!=self.epoch{
            // No new actions may enter until these retirements drain.
            // At most the live population at the last action can qualify.
            self.retired.push_back((tick,id));
        }
    }
    pub(crate) fn room(&self,n:usize)->bool{
        self.retired.is_empty()&&!self.saturated&&self.inputs.len()+n<=WORK_ROWS&&self.heap+(256<<10)<=WORK_HEAP
    }
    #[cfg(test)]
    pub fn push(&mut self,input:Input){self.push_at(0,input);}
    pub(crate) fn push_at(&mut self,tick:u32,input:Input) {
        if self.send.is_none(){
            if !matches!(&input,Input::Act(..)|Input::Chat(..)){return;}
            self.start();
        }
        if matches!(&input,Input::Act(..)|Input::Chat(..)){self.epoch=self.epoch.wrapping_add(1);}
        self.heap+=match &input{
            Input::Chat(c)=>c.text.capacity()+c.name.capacity()+4*c.nearby.capacity(),
            Input::Act(_,_,_,a,_)=>match a{
                Action::Resume{token}=>token.as_ref().map_or(0,String::capacity),
                Action::SafetyIgnore{name,..}|Action::RankingEnroll{name,..}|Action::GuildCreate{name,..}=>name.capacity(),
                Action::Check{log,..}=>4*log.capacity(),
                Action::Craft{part}=>part.capacity(),
                Action::Chat{text,..}=>text.capacity(),
                _=>0,
            },
            _=>0,
        };
        self.issued.push(tick);
        self.inputs.push(input);
    }
    // Called only after the world has copied all frames and applied flags.
    // Returned capacity travels with the next ordinary input/deadline batch;
    // recycling never wakes the fishery or changes command/deadline order.
    pub fn recycle_reply(&mut self,reply:Reply) {
        if recycle_replies(){self.recycled.accept(reply);}
    }
    pub fn reply(&mut self) -> Option<Reply> {
        let mut r = self.receive.as_ref()?.try_recv().ok()?;
        if r.final_chunk{self.deadline=r.deadline;}
        // Keep the larger empty allocation when possible. A pending command
        // batch must never be overwritten or reordered.
        if self.inputs.is_empty() && r.input_buffer.capacity() > self.inputs.capacity() {
            std::mem::swap(&mut self.inputs, &mut r.input_buffer);
        }
        if self.issued.is_empty() && r.issued_buffer.capacity() > self.issued.capacity() {
            std::mem::swap(&mut self.issued, &mut r.issued_buffer);
        }
        Some(r)
    }
    pub fn flush(&mut self, tick: u32) {
        if self.send.is_none(){return;}
        while self.inputs.len()<WORK_ROWS{
            let Some((issued,id))=self.retired.pop_front()else{break};
            self.push_at(issued,Input::Disconnect(id));
        }
        if self.inputs.is_empty() && !self.deadline.is_some_and(|t| t <= tick) {
            self.saturated=false;
            return;
        }
        let batch=WorkBatch{tick,issued:std::mem::take(&mut self.issued),
            inputs:std::mem::take(&mut self.inputs),recycled:std::mem::take(&mut self.recycled)};
        match self.send.as_ref().unwrap().try_send(batch){
            Ok(())=>{self.deadline=None;self.heap=0;self.saturated=false;}
            Err(std::sync::mpsc::TrySendError::Full(batch))=>{
                self.saturated=true;
                self.inputs=batch.inputs;
                self.issued=batch.issued;
                self.recycled=batch.recycled;
            }
            Err(std::sync::mpsc::TrySendError::Disconnected(_))=>panic!("fishery worker exited"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fresh_snapshot_matches_live_bytes_and_never_replays_personal_state() {
        let mut out = FishOut::encoded();
        out.snapshot(77, &Gear::default());
        let live = out.take_frames();
        assert_eq!(live.len(), 10);
        out.fresh_snapshot(77);
        assert_eq!(out.take_frames(), live);
        assert!(live.iter().all(|(_, bytes)| bytes.len() <= tide::udp::REL_MAX));

        let mut game = Fishery::default();
        game.out = FishOut::encoded();
        let mut rng = SplitMix64(22);
        game.act(1, dock(), None, Action::Resume{token:None}, 0, false, &mut rng);
        let key = game.tokens[&1].clone();
        let first = game.out.take_frames();
        assert_eq!(first[0].1, fish_frame(&json!({"type":"token","token":key})));
        let gear = game.accounts.get_mut(&key).unwrap();
        gear.cash = 12345;
        gear.bag.push((753, 100, 2));
        let mut expected = FishOut::encoded();
        expected.snapshot(2, gear);

        game.disconnect(1);
        game.act(2, dock(), None, Action::Resume{token:Some(key.clone())}, 2, false, &mut rng);
        let resumed = game.out.take_frames();
        assert_eq!(resumed[0].1, first[0].1);
        assert_eq!(resumed[1..], expected.take_frames());
        game.act(77, dock(), None, Action::Resume{token:None}, 3, false, &mut rng);
        let next = game.out.take_frames();
        assert_ne!(next[0].1, first[0].1);
        assert_eq!(next[1..], live);
    }

    #[test]
    fn worker_keeps_frame_and_flag_order_across_channel_pressure() {
        let mut worker = Worker::new(601);
        let count = REPLY_ROWS as u32 + 1;
        for id in (1..=count).rev() {
            worker.push_at(10, Input::Act(id, dock(), None, Action::Resume{token:None}, false));
        }
        let input = worker.inputs.as_ptr();
        let issued = worker.issued.as_ptr();
        worker.flush(11);
        let mut frame_ids = Vec::new();
        let mut flags = Vec::new();
        let mut parts = 0;
        loop {
            let part = worker.receive.as_ref().unwrap()
                .recv_timeout(std::time::Duration::from_secs(10)).expect("fishery reply");
            parts += 1;
            assert_eq!(part.tick, 11);
            assert!(part.frames.len() + part.players.len() <= REPLY_ROWS);
            assert!(part.frames.iter().map(|(_, f)| f.capacity()).sum::<usize>() <= REPLY_BYTES);
            assert!(flags.is_empty() || part.frames.is_empty());
            frame_ids.extend(part.frames.iter().map(|(id, _)| *id));
            flags.extend_from_slice(&part.players);
            if part.final_chunk {
                assert_eq!(part.input_buffer.as_ptr(), input);
                assert_eq!(part.issued_buffer.as_ptr(), issued);
                assert!(part.input_buffer.is_empty() && part.issued_buffer.is_empty());
                break;
            }
            assert!(part.deadline.is_none());
            assert_eq!(part.input_buffer.capacity() + part.issued_buffer.capacity(), 0);
        }
        assert!(parts > REPLY_DEPTH);
        let expected: Vec<_> = (1..=count).rev().flat_map(|id| std::iter::repeat_n(id,11)).collect();
        assert_eq!(frame_ids, expected);
        assert_eq!(flags, (1..=count).map(|id|(id,0,true,false,false)).collect::<Vec<_>>());
    }

    #[test]
    fn bounded_frame_tail_flushes_by_capacity_and_preserves_exact_limit() {
        let (tx, rx) = std::sync::mpsc::sync_channel(2);
        let mut out = FishOut::default();
        out.publisher = Some((tx, 123, 0));
        let message = json!({"type":"notice","text":"hi"});
        for id in 1..=3 {
            out.emit_frame(id, encode_fish_frame(Vec::with_capacity(REPLY_BYTES/2), &message));
            if id <= 2 { assert!(rx.try_recv().is_err()); }
        }
        let prefix = rx.try_recv().unwrap();
        assert_eq!(prefix.tick, 123);
        assert!(!prefix.final_chunk);
        assert_eq!(prefix.frames.iter().map(|f|f.0).collect::<Vec<_>>(), [1,2]);
        assert_eq!(out.take_frames(), vec![(3, fish_frame(&message))]);
    }

    #[test]
    fn identical_fanout_serializes_once_and_keeps_echo_personal() {
        #[derive(Default)]
        struct Counted(std::cell::Cell<usize>);
        impl serde::Serialize for Counted {
            fn serialize<S: serde::Serializer>(&self, s:S) -> Result<S::Ok,S::Error> {
                self.0.set(self.0.get()+1);
                s.serialize_str("shared")
            }
        }
        let mut out = FishOut::encoded();
        let value = Counted::default();
        out.emit_shared([], &value);
        assert_eq!(value.0.get(), 0);
        out.emit_shared(1..=24, &value);
        assert_eq!(value.0.get(), 1);
        let frames = out.take_frames();
        assert_eq!(frames.len(), 24);
        for (i, (id, bytes)) in frames.iter().enumerate() {
            assert_eq!(*id, i as u32+1);
            assert_eq!(*bytes, fish_frame(&"shared"));
        }
        let mut game = Fishery::default();
        game.out = out;
        let mut rng = SplitMix64(901);
        for id in 1..=4 {
            game.act(id, dock(), None, Action::Resume{token:None}, 0, false, &mut rng);
        }
        game.out.take_frames();
        let message = "Gone fishing 🎣";
        game.chat(crate::chat::Submission{sender:1,name:"Sam".into(),channel:crate::chat::Channel::Local,
            party:None,request:130,text:format!("  {message}  "),nearby:vec![3,2,4,4,1]},11);
        let mut wire = json!({"type":"chat_message","serial":1,"sender":1,"name":"Sam",
            "channel":"local","party":null,"tick":11,"text":message,"request":null,"delivered":null});
        let mut expected = (2..=4).map(|id|(id,fish_frame(&wire))).collect::<Vec<_>>();
        wire["request"]=json!(130);
        wire["delivered"]=json!(3);
        expected.push((1,fish_frame(&wire)));
        assert_eq!(game.out.take_frames(), expected);
    }

    #[test]
    fn full_channel_preserves_issued_ticks_and_retirement_order(){
        let mut w=Worker::new(1);
        let (tx,rx)=std::sync::mpsc::sync_channel(1);
        w.send=Some(tx);
        w.push_at(100,Input::Leave(3));
        w.flush(101);
        w.push_at(102,Input::Leave(4));
        w.flush(103);
        assert!(!w.room(1));
        w.epoch=1;
        w.retire(104,5,0);
        w.retire(105,6,1);
        assert_eq!(w.retired.len(),1);
        assert_eq!(rx.try_recv().unwrap().issued,vec![100]);
        w.flush(106);
        let batch=rx.try_recv().unwrap();
        assert_eq!(batch.issued,vec![102,104]);
        assert!(matches!(batch.inputs.as_slice(),[Input::Leave(4),Input::Disconnect(5)]));
        assert!(w.room(1));
    }
    #[test]
    fn untouched_worker_cleanup_never_starts_fishery(){
        let mut worker=Worker::new(0x67_31);
        assert!(worker.send.is_none()&&worker.receive.is_none());
        worker.push(Input::Leave(111));
        worker.push(Input::Disconnect(111));
        worker.flush(44);
        assert!(worker.reply().is_none());
        assert!(worker.inputs.is_empty());
        assert!(worker.send.is_none()&&worker.receive.is_none());
    }
    #[test]
    fn inline_invitations_match_hash_through_expiry_promotion_and_replacement() {
        let mut rng=SplitMix64(617);
        for n in [4u32,5,32] {
            let mut reference=HashMap::new();
            let mut invites=Invitations::new(true);
            for step in 0..12000u32 {
                let id=rng.below(n);
                let end=if step%31==0{u32::MAX}else{rng.below(1024)};
                match step%5 {
                    0|1=>assert_eq!(invites.insert(id,end),reference.insert(id,end)),
                    2=>assert_eq!(invites.remove(&id),reference.remove(&id)),
                    3=>{
                        let keep=|_:&u32,v:&mut u32|{*v=v.saturating_add(1);*v>end};
                        invites.retain(keep);reference.retain(keep);
                    }
                    _=>assert_eq!(invites.get(&id),reference.get(&id)),
                }
                assert_eq!(invites.len(),reference.len());
                assert_eq!(invites.iter().map(|(&k,&v)|(k,v)).collect::<HashMap<_,_>>(),reference);
            }
        }
        let mut invites=Invitations::new(true);
        for id in [0,u32::MAX,17,31]{invites.insert(id,id);}
        assert!(matches!(&invites,Invitations::Inline{len:4,..}));
        invites.insert(99,1);
        assert!(matches!(&invites,Invitations::Hash(_)));
        assert_eq!(invites.remove(&u32::MAX),Some(u32::MAX));
        assert_eq!(invites[&0],0);
    }

    #[test]
    fn singleton_inviting_owners_match_hash_sets() {
        let mut compact=InviteOwners::new(true);
        let mut reference=InviteOwners::new(false);
        for owner in [0,0,u32::MAX,13,13,9] {
            assert_eq!(compact.insert(owner),reference.insert(owner));
            assert_eq!(compact,reference);
        }
        for owner in [0,9,17,13] {
            assert_eq!(compact.remove(&owner),reference.remove(&owner));
            assert_eq!(compact,reference);
        }
        assert_eq!(compact.into_owners().collect::<Vec<_>>(),vec![u32::MAX]);
        assert_eq!(reference.into_owners().collect::<Vec<_>>(),vec![u32::MAX]);
    }

    #[test]
    fn raw_account_keys_are_exact_lowercase_and_support_arbitrary_tokens() {
        let mut raw=AccountIndex::new(true);let mut text=AccountIndex::new(false);
        let mut rng=SplitMix64(851);
        let mut keys=Vec::new();
        for _ in 0..4096 {
            let bytes=std::array::from_fn(|_|rng.below(256) as u8);
            let token=encode_token(bytes);
            assert_eq!(raw_account_token(&token),Some(bytes));
            keys.push(token);
        }
        keys.extend(["0".repeat(32),"f".repeat(32),"F".repeat(32),"g".repeat(32),
            "a".repeat(31),"a".repeat(33),"é".repeat(16),"".into(),"fixture-1".into()]);
        for (i,key) in keys.iter().enumerate() {
            assert_eq!(raw.insert(key.clone(),i),text.insert(key.clone(),i));
        }
        for (i,key) in keys.iter().enumerate() {
            assert_eq!(raw.get(key),text.get(key));
            assert_eq!(raw.get(&key.to_uppercase()),text.get(&key.to_uppercase()));
            assert_eq!(raw.insert(key.clone(),i+10000),text.insert(key.clone(),i+10000));
        }
        assert_eq!(raw_account_token(&"F".repeat(32)),None);
        assert_eq!(raw_account_token(&"é".repeat(16)),None);
        for key in keys{assert_eq!(raw.get(&key),text.get(&key));}
    }

    #[test]
    fn raw_account_resume_and_inline_invites_keep_secondary_indexes_exact() {
        let mut g=Fishery::default();let mut rng=SplitMix64(19);
        g.accounts.by_token=AccountIndex::new(true);
        let at=dock();
        g.act(1,at,None,Action::Cast,0,false,&mut rng);
        g.fights.get_mut(&1).unwrap().invites=Invitations::new(true);
        for id in 2..=4{
            g.act(id,at,None,Action::Resume{token:None},1,false,&mut rng);
            g.invited_by.insert(id,InviteOwners::new(true));
            g.act(1,at,Some(at),Action::Invite{target:id},2,false,&mut rng);
        }
        assert_eq!(g.fights[&1].invites.len(),3);
        assert_fight_indexes(&g);
        let key=g.tokens[&2].clone();let slot=g.tokens.slot(&2);
        g.disconnect(2);
        assert!(!g.fights[&1].invites.contains_key(&2));assert_fight_indexes(&g);
        g.act(5,at,None,Action::Resume{token:Some(key.clone())},3,false,&mut rng);
        assert_eq!(g.tokens.slot(&5),slot);
        assert_eq!(g.tokens[&5],key);
        let line=g.fights[&1].line;
        g.act(3,at,None,Action::DeclineHelper{owner:1,line},4,false,&mut rng);
        assert!(!g.fights[&1].invites.contains_key(&3));assert_fight_indexes(&g);
        g.leave(1);
        assert!(g.invited_by.is_empty());assert_fight_indexes(&g);
    }

    #[test]
    fn inline_member_storage_keeps_order_and_mutable_state_through_promotion() {
        fn member(id:u32)->Member {
            Member{id,role:if id==1{1}else{2},score:id*10,answer:None,breaks:0,misses:0,guard_used:false,
                applied_skills:0,contract_phases:0,skills:Default::default(),
                combat:crate::combat::Line::new(0),recovery:crate::supplies::Uses::with_bonus(0)}
        }
        for inline in [false,true] {
            let mut rows=Members::solo(member(1),inline);
            assert_eq!(matches!(&rows,Members::Solo(_)),inline);
            rows[0].answer=Some((11,140));
            rows[0].combat.tension=17;
            rows[0].skills.ready[3]=99;
            rows.retain(|_|true);
            for id in 2..=5{rows.push(member(id));}
            assert!(matches!(&rows,Members::Heap(_)));
            assert_eq!(rows.iter().map(|m|m.id).collect::<Vec<_>>(),vec![1,2,3,4,5]);
            assert_eq!((rows[0].answer,rows[0].combat.tension,rows[0].skills.ready[3]),(Some((11,140)),17,99));
            for m in &mut rows{m.score+=3;}
            rows.retain(|m|m.id%2==1);
            assert_eq!(rows.iter().map(|m|(m.id,m.score)).collect::<Vec<_>>(),vec![(1,13),(3,33),(5,53)]);
            for stack in [false,true] {
                let mut calls=0;
                let snapshot=CrewRows::build(&rows,stack,|m|{calls+=1;(m.id,m.score)});
                assert_eq!(&*snapshot,&[(1,13),(3,33),(5,53)]);
                assert_eq!(calls,rows.len());
                assert_eq!(matches!(snapshot,CrewRows::Stack{..}),stack);
            }
            rows.retain(|m|m.id==1);
            rows.push(member(9));assert_eq!(rows[1].id,9);
        }
    }

    #[test]
    fn departed_slots_match_tokens_after_reconnect_and_distinct_accounts() {
        let mut sessions=Sessions::Hash(HashMap::new());
        let mut reference=DepartedAccounts::new(false);
        let mut compact=DepartedAccounts::new(true);
        for id in 0..40u32{sessions.insert(id,format!("account{id}"),id as usize);}
        for id in 0..30u32 {
            reference.insert(&sessions,id);compact.insert(&sessions,id);
            reference.insert(&sessions,id);compact.insert(&sessions,id);
            let session=sessions.remove(&id).unwrap();
            sessions.insert(id+100,session.token,session.slot);
            for target in 0..140 {
                assert_eq!(reference.contains(&sessions,target),compact.contains(&sessions,target));
            }
            assert_eq!(reference.len(),compact.len());
        }
        assert_eq!(compact.len(),30); // no new storage cap
        assert!(compact.contains(&sessions,100));
        assert!(!compact.contains(&sessions,39));
        assert!(!compact.contains(&sessions,0));
    }

    #[test]
    fn compact_fight_retains_departure_identity_and_deadline_after_join_leave() {
        for inline in [false,true] {
            let mut g=Fishery::default();let mut rng=SplitMix64(42);let at=dock();
            g.act(1,at,None,Action::Cast,0,false,&mut rng);
            {
                let f=g.fights.get_mut(&1).unwrap();
                // Force both storage paths without mutating global env.
                let old=std::mem::replace(&mut f.members,Members::Heap(Vec::new()));
                let m=match old{Members::Solo(m)=>m,Members::Heap(mut rows)=>rows.remove(0)};
                f.members=Members::solo(m,inline);
                f.departed=DepartedAccounts::new(inline);
            }
            let deadline=g.deadlines.first();
            g.act(2,at,None,Action::Resume{token:None},1,false,&mut rng);
            g.act(2,at,None,Action::Join{target:1},2,false,&mut rng);
            assert_eq!(g.fights[&1].members.len(),2);
            let token=g.tokens[&2].clone();
            g.disconnect(2);
            g.act(3,at,None,Action::Resume{token:Some(token)},3,false,&mut rng);
            assert!(g.fights[&1].departed.contains(&g.tokens,3));
            g.act(3,at,None,Action::Join{target:1},4,false,&mut rng);
            assert_eq!(g.role(3),0);
            assert_eq!(g.fights[&1].members.len(),1);
            assert_eq!(g.deadlines.first(),deadline);
            assert_fight_indexes(&g);
            g.leave(1);
            assert!(g.fights.is_empty()&&g.deadlines.is_empty());
        }
    }

    #[test]
    fn deadline_buckets_match_tree_through_collisions_and_cancellation() {
        for wheel in [false,true] {
            let mut scheduler=Deadlines::Buckets(BucketDeadlines::new(wheel));
            let mut reference=BTreeMap::new();
            let mut rng=SplitMix64(429);
            let mut history=Vec::new();
            for i in 0..30000u64 {
                let tick=match i%7 {
                    0=>0,1=>256,2=>512,3=>u32::MAX,4=>u32::MAX-256,
                    _=>100+rng.below(232),
                };
                let key=if i%11==0&&!history.is_empty() {
                    history[rng.below(history.len() as u32) as usize]
                }else{(tick,i)};
                match i%5 {
                    0|1|2=>{
                        let owner=if i%31==0{u32::MAX}else{i as u32};
                        assert_eq!(scheduler.insert(key,owner),reference.insert(key,owner));
                        history.push(key);
                    }
                    3=>{
                        let key=history[rng.below(history.len() as u32) as usize];
                        assert_eq!(scheduler.remove(&key),reference.remove(&key));
                    }
                    _=>{
                        if let Some((&key,&owner))=reference.first_key_value(){
                            assert_eq!(scheduler.first(),Some((key,owner)));
                            assert_eq!(scheduler.remove(&key),reference.remove(&key));
                        }
                    }
                }
                assert_eq!(scheduler.first(),reference.first_key_value().map(|(&k,&v)|(k,v)));
            }
            while let Some((&key,&owner))=reference.first_key_value(){
                assert_eq!(scheduler.first(),Some((key,owner)));
                assert_eq!(scheduler.remove(&key),reference.remove(&key));
                assert_eq!(scheduler.remove(&key),None);
            }
            assert!(scheduler.is_empty());
            if let Deadlines::Buckets(b)=scheduler {
                assert!(b.direct_ticks.is_empty()&&b.tree.is_empty());
                assert!(b.wheel.iter().all(Option::is_none));
                assert!(b.pool.len()<=DEADLINE_POOL_COUNT);
                assert!(b.pool.iter().all(|p|p.is_empty()&&p.capacity()<=DEADLINE_POOL_CAPACITY));
            }
        }
    }

    #[test]
    fn deadline_bucket_reclaims_tombstones_and_preserves_old_round_order() {
        let mut bucket=DeadlineBucket::new(Vec::new());
        for round in 0..10000u64{bucket.insert(round,round as u32);}
        for round in (0..10000u64).rev(){
            if round%1000!=0 {
                assert_eq!(bucket.remove(round),Some(round as u32));
                assert!(bucket.entries.len()<=2*bucket.live+64);
            }
        }
        assert_eq!(bucket.first(),Some((0,0)));
        assert_eq!(bucket.insert(1000,u32::MAX),Some(1000));
        for round in (0..10000u64).step_by(1000){
            assert_eq!(bucket.first().unwrap().0,round);
            assert_eq!(bucket.remove(round),Some(if round==1000{u32::MAX}else{round as u32}));
        }
        assert_eq!(bucket.first(),None);
    }

    #[test]
    fn fishing_deadline_backends_keep_rounds_and_cancellation_exact() {
        for wheel in [false,true] {
            let mut game=Fishery::default();
            game.deadlines=Deadlines::Buckets(BucketDeadlines::new(wheel));
            let mut rng=SplitMix64(72);
            let a=dock();let b=Place{x:a.x+60.,..a};
            game.act(1,a,None,Action::Cast,0,false,&mut rng);
            game.act(2,b,None,Action::Cast,0,false,&mut rng);
            assert_eq!(game.fights.len(),2);
            let first=game.fights.values().map(|f|((f.end,f.round),f.owner)).min().unwrap();
            assert_eq!(game.deadlines.first(),Some(first));
            game.advance(first.0.0-1,&mut rng);
            assert_eq!(game.deadlines.first(),Some(first));
            game.advance(first.0.0,&mut rng);
            assert_fight_indexes(&game);
            let next=game.fights.values().map(|f|((f.end,f.round),f.owner)).min();
            assert_eq!(game.deadlines.first(),next);
            game.leave(1);game.disconnect(2);
            assert!(game.fights.is_empty()&&game.deadlines.is_empty());
            assert_fight_indexes(&game);
        }
    }

    #[test]
    fn fish_reply_pool_reuses_initialized_frames_and_bounds_capacity() {
        let mut pool=FramePool::default();
        let bytes=Vec::with_capacity(256);
        let ptr=bytes.as_ptr();
        pool.give(bytes);
        let got=pool.take();
        assert_eq!(got.as_ptr(),ptr);
        let value=json!({"type":"notice","text":"test"});
        let encoded=encode_fish_frame(got,&value);
        assert_eq!(encoded,fish_frame(&value));
        pool.give(encoded);
        for _ in 0..1000{pool.give(Vec::with_capacity(MAX_FRAME_CAPACITY));}
        assert!(pool.bytes<=FRAME_POOL_BUDGET&&pool.buffers.len()<=FRAME_POOL_COUNT);
        let n=pool.bytes;
        pool.give(Vec::with_capacity(MAX_FRAME_CAPACITY+1));
        assert_eq!(pool.bytes,n);
        let mut game=Fishery::default();let mut rng=SplitMix64(45);
        game.act(1,dock(),None,Action::Resume{token:None},0,false,&mut rng);
        for id in [1,99] {
            assert_eq!(game.player_flags(id),(id,game.role(id),game.boat(id),game.deep(id),game.ferry(id)));
        }
    }

    #[test]
    fn paged_sessions_match_hash_and_release_empty_pages() {
        let mut a=Sessions::Hash(HashMap::new());
        let mut b=Sessions::Paged(PagedSessions::default());
        let ids=[0,1,255,256,257,511,512,65535,SESSION_DIRECT_LIMIT-1,
                 SESSION_DIRECT_LIMIT,SESSION_DIRECT_LIMIT+1,u32::MAX];
        for (i,&id) in ids.iter().enumerate() {
            for s in [&mut a,&mut b] {s.insert(id,format!("test-{i}"),i);}
            assert_eq!(a.get_slot(&id),b.get_slot(&id));
            assert_eq!(a.get(&id),b.get(&id));
        }
        for id in ids.into_iter().rev() {
            let x=a.remove(&id).unwrap();let y=b.remove(&id).unwrap();
            assert_eq!((x.slot,x.token),(y.slot,y.token));
            assert!(!b.contains_key(&id));assert!(b.remove(&id).is_none());
        }
        let Sessions::Paged(map)=&b else{unreachable!()};
        assert!(map.pages.iter().all(Option::is_none)&&map.overflow.is_empty());
        b.insert(256,"replacement".into(),999);
        assert_eq!(b.slot(&256),999);assert_eq!(b[&256],"replacement");
    }

    #[cfg(feature="compact-accounts")]
    #[test]
    fn compact_account_cold_records_are_lazy_isolated_and_persistent(){
        let mut game=Fishery::default();
        let mut rng=SplitMix64(1741);
        let at=dock();
        for id in 1..=2{game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);}
        let token=game.tokens[&1].clone();let other=game.tokens[&2].clone();
        let slot=game.tokens.slot(&1);
        for key in [&token,&other]{
            let g=&game.accounts[key];
            assert!(!g.safety.is_materialized());
            assert!(!g.tavern.is_materialized());
            assert!(!g.starter.is_materialized());
            assert!(!g.contracts.is_materialized());
            assert!(!g.guild_account.is_materialized());
            assert!(!g.chat.is_materialized());
            assert!(!g.trade_rate.is_materialized());
            assert!(!g.duel.is_materialized());
            assert_eq!(g.tavern.favor_row(0),[0,7,0,0]);
            assert_eq!(g.starter.row(0,0),[0,0,0]);
            assert_eq!(g.contracts.masks(),[0,0]);
            assert!(g.safety.invites&&g.safety.local_chat);
        }
        assert!(game.can_invite(1,2,0));
        {
            let g=&mut game.accounts.rows[slot];
            let mut called=false;
            with_materialized(&mut g.tavern,|_|called=true);
            assert!(!called&&!g.tavern.is_materialized());
            g.safety.set(0,false,false).unwrap();
            g.starter.complete(0,true,0);
            assert!(g.contracts.allow(10));assert!(!g.contracts.allow(11));
            assert!(g.guild_account.allow(10,false));assert!(!g.guild_account.allow(11,false));
            assert!(g.trade_rate.allow(10));assert!(!g.trade_rate.allow(11));
            assert!(g.chat.send(10));assert!(!g.chat.send(11));
            g.duel.begin(10);
            g.tavern.complete_meal(0,0);
            assert!(g.tavern.served(0,0));
            with_materialized(&mut g.tavern,|_|called=true);
            assert!(called);
        }
        // Force Gear Vec growth, then reconnect to the same account slot.
        for i in 0..1024{game.accounts.insert(format!("cold-fixture-{i}"),Gear::default());}
        game.disconnect(1);
        game.act(3,at,None,Action::Resume{token:Some(token.clone())},12,false,&mut rng);
        assert_eq!(game.tokens.slot(&3),slot);
        let g=&game.accounts[&token];
        assert!(!g.safety.invites&&!g.safety.local_chat);
        assert_eq!(g.safety.revision,1);
        assert_eq!(g.starter.row(0,0)[0],1);
        assert!(g.tavern.served(0,12));
        assert!(!g.duel.ready(12));
        assert!(g.contracts.is_materialized()&&g.guild_account.is_materialized());
        assert!(g.trade_rate.is_materialized()&&g.chat.is_materialized());
        let other=&game.accounts[&other];
        assert!(!other.safety.is_materialized()&&!other.tavern.is_materialized());
        assert!(other.safety.invites&&other.safety.local_chat);
        assert!(!other.starter.is_materialized()&&!other.contracts.is_materialized());
        assert!(!other.guild_account.is_materialized()&&!other.duel.is_materialized());
        assert!(!other.chat.is_materialized()&&!other.trade_rate.is_materialized());
    }

    #[test]
    fn account_slots_survive_growth_disconnect_and_resume() {
        let mut game=Fishery::default();let mut rng=SplitMix64(45);let at=dock();
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let token=game.tokens[&1].clone();
        let slot=game.tokens.slot(&1);
        game.accounts.rows[slot].cash=12345;
        game.accounts.rows[slot].bag.push((50,20,1));
        for i in 0..1024u32 {
            let key=format!("fixture-{i}");
            let index=game.accounts.insert(key.clone(),Gear::default());
            game.accounts.rows[index].cash=u64::from(i);
            assert_eq!(game.accounts.slot(&key),Some(index));
        }
        assert_eq!(game.accounts[&token].cash,12345);
        game.act(2,at,None,Action::Resume{token:Some(token.clone())},1,false,&mut rng);
        assert!(!game.tokens.contains_key(&2));
        assert!(game.waiting.contains(&2));
        game.disconnect(1);
        assert!(!game.accounts.online[slot]);
        game.act(2,at,None,Action::Resume{token:Some(token.clone())},2,false,&mut rng);
        assert_eq!(game.tokens.slot(&2),slot);
        assert_eq!(game.tokens[&2],token);
        assert!(game.accounts.online[slot]);
        assert_eq!(game.accounts.rows[slot].cash,12345);
        assert_eq!(game.accounts.rows[slot].bag,vec![(50,20,1)]);
        assert!(!game.waiting.contains(&2));
        game.disconnect(2);
        assert_eq!(game.accounts.slot(&token),Some(slot));
        assert!(!game.accounts.online[slot]);
        game.act(3,at,None,Action::Resume{token:Some("unknown".into())},3,false,&mut rng);
        assert_ne!(game.tokens.slot(&3),slot);
        assert_ne!(game.tokens[&3],token);
        assert_eq!(game.accounts.rows[game.tokens.slot(&3)].cash,0);
    }

    #[test]
    fn typed_broadcast_matches_v1_personal_payloads_and_order() {
        let mut game=Fishery::default();let mut rng=SplitMix64(92);let at=dock();
        game.act(1,at,None,Action::Cast,0,false,&mut rng);
        for id in 2..=3 {
            game.act(id,at,None,Action::Resume{token:None},1,false,&mut rng);
        }
        game.act(1,at,Some(at),Action::Invite{target:2},2,false,&mut rng);
        game.act(2,at,None,Action::Join{target:1},3,false,&mut rng);
        game.act(3,at,None,Action::Join{target:1},3,false,&mut rng);
        let mut f=game.fights.remove(&1).unwrap();
        assert_eq!(f.members.len(),3);
        for state in 0..16u8 {
            f.combat=if state&1!=0 {crate::combat::Profile::for_species(crate::species::LEVIATHAN)} else {None};
            f.access=if state&2!=0 {Access::Private}else{Access::Public};
            f.mastery_phases=(state&4!=0).then_some(2);
            f.members[0].skills.armed=if state&8!=0{1}else{0};
            f.members[1].skills.armed=if state&8!=0{2}else{0};
            f.ascended=state&1!=0;
            f.members[0].combat.tension=12;
            f.members[1].combat.tension=31;
            game.accounts.get_mut(&game.tokens[&2]).unwrap().progression.attributes[0]=1;
            let expected=game.legacy_broadcast(&f);
            game.out.clear();
            game.broadcast(&f);
            assert_eq!(game.out.as_slice(),expected.as_slice());
            let frames=game.out.take_frames();
            assert_eq!(frames.len(),expected.len());
            for ((id,bytes),(expected_id,value)) in frames.into_iter().zip(expected) {
                assert_eq!(id,expected_id);
                assert_eq!(bytes[2],0xb1);
                assert_eq!(serde_json::from_slice::<Value>(&bytes[3..]).unwrap(),value);
                assert!(bytes.len()<=tide::udp::REL_MAX);
            }
        }
        game.fights.insert(1,f);
        assert_fight_indexes(&game);
    }

    #[test]
    fn typed_inventory_and_bag_match_v1_json_schema() {
        let mut game=Fishery::default();let mut rng=SplitMix64(81);let at=dock();
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        for state in 0..2 {
            if state==1 {
                let g=game.accounts.get_mut(&key).unwrap();
                g.first_fish=FirstFish::Complete;g.cash=u64::MAX;g.material=u32::MAX;
                g.blank=4;g.line=4;g.ferry_ticket=Some(4);g.ferry_order=17;
                g.craft=Some((true,u32::MAX));g.bag=(0..10u32).map(|i|(i+100,i+10,1)).collect();
                g.master_quests.test_max_snapshot();
            }
            let g=&game.accounts[&key];
            let quests=g.master_quests.snapshot(g.quest_gear());
            let reference=json!({"type":"inventory","quest":g.first_fish,"school_quests":&quests[..crate::quest::BASE_COUNT],"training_unlocks":g.master_quests.unlocks(),"boss_permits":g.master_quests.permits(),"boss_cleared":g.bosses.cleared(),"boss_ready":g.bosses.ready(),"supply_orders":g.supply_orders,"learned_skills":g.learned_skills(),"skill_slots":g.skill_loadout.slots(),"species_seen":g.species_seen,"regional_parts":g.regional_parts,"blueprints":g.blueprints,"fittings":g.fittings.owned(),"fitting":g.fittings.equipped(),"kit":g.tackle.snapshot(g.progression.rank),"refine":g.tackle.refinement_snapshot(),"boat":true,"deep":g.first_fish==FirstFish::Complete&&g.blank>0,"ferry_fare":crate::harbor::FERRY_FARE,"ferry_order":g.ferry_order,"ferry_ticket":g.ferry_ticket,"cash":g.cash,"material":g.material,"blank":g.blank,"line":g.line,"count":g.bag.len(),"fish":g.bag.last(),"finish":g.craft.map(|v|v.1)});
            let extra=json!({"type":"tide_contracts","rows":&quests[crate::quest::BASE_COUNT..]});
            game.out.clear();game.inventory(1);
            assert_eq!(game.out[0],(1,extra));assert_eq!(game.out[1],(1,reference));
            for requested in [0,1,usize::MAX] {
                let bag=&game.accounts[&key].bag;
                let pages=bag.len().div_ceil(8).max(1);let page=requested.min(pages-1);
                let items:Vec<_>=bag.iter().rev().skip(page*8).take(8).collect();
                let expected=json!({"type":"bag","page":page,"pages":pages,"items":items});
                game.act(1,at,None,Action::Bag{page:requested},2,false,&mut rng);
                assert_eq!(game.out.last().unwrap().1,expected);
            }
        }
    }

    #[test]
    fn typed_fight_optional_fields_and_wire_types_match_reference() {
        // Mixed scalar types in tuple arrays are deliberate: do not turn
        // booleans into integers, or omitted optional fields into null.
        let ranks=[[1,1,10],[2,2,20],[3,3,30]];
        let plan=[[1,5],[2,6]];
        for bits in 0..64u32 {
            let restricted=bits&1!=0;let duel=bits&2!=0;let ascended=bits&4!=0;
            let contract=bits&8!=0;let mastery=bits&16!=0;let crew=bits&32!=0;
            let msg=FightMessage{
                tag:"fight",owner:1,members:&ranks,round:u64::MAX,seed:u16::MAX,kind:3,phase:1,
                start:10,end:230,remaining:7,weight:1000,species:18,boss:1,
                crew_plan:crew.then_some(plan.as_slice()),
                access:restricted.then_some(Access::Private),line:restricted.then_some(99),
                duel:duel.then_some(true),ascended:ascended.then_some(true),
                contract_run:contract.then_some((3,5,true)),mastery_run:mastery.then_some((2,false)),combat:None,
            };
            let mut expected=json!({"type":"fight","owner":1,"members":ranks,"round":u64::MAX,
                "seed":u16::MAX,"kind":3,"phase":1,"start":10,"end":230,"remaining":7,"weight":1000,"species":18,"boss":1});
            if restricted{expected["access"]=json!("private");expected["line"]=json!(99);}
            if duel{expected["duel"]=json!(true);}
            if ascended{expected["ascended"]=json!(true);}
            if contract{expected["contract_run"]=json!([3,5,true]);}
            if mastery{expected["mastery_run"]=json!([2,false]);}
            if crew{expected["crew_plan"]=json!(plan);}
            let bytes=fish_frame(&msg);
            assert_eq!(bytes[2],0xb1);
            assert_eq!(u16::from_le_bytes([bytes[0],bytes[1]]) as usize,bytes.len()-2);
            assert_eq!(serde_json::from_slice::<Value>(&bytes[3..]).unwrap(),expected);
            assert!(bytes.len()<=tide::udp::REL_MAX);
        }
    }

    #[test]
    fn cast_index_matches_scan_at_edges_and_after_removals() {
        let mut rng = SplitMix64(84);
        let mut index = CastIndex::default();
        let mut all = Vec::new();
        for id in 0..4096 {
            let p = Place {
                x: rng.below(10001) as f32, y: rng.below(10001) as f32,
                layer: rng.below(4) as u8, still: true,
            };
            index.insert(id, p);
            all.push((id, p));
        }
        for i in 0..12000 {
            let p = if i % 2 == 0 {
                let (_, p) = all[rng.below(all.len() as u32) as usize];
                Place { x: p.x + (rng.below(161) as f32 - 80.), ..p }
            } else {
                Place { x: rng.below(10001) as f32, y: rng.below(10001) as f32,
                    layer: rng.below(4) as u8, still: true }
            };
            assert_eq!(index.occupied(p), all.iter().any(|&(_, q)| p.near(q)));
            if i % 8 == 0 && all.len() > 1 {
                let (id,p) = all.swap_remove(rng.below(all.len() as u32) as usize);
                index.remove(id,p);
            }
        }
        for (id,p) in all { index.remove(id,p); }
        assert!(index.cells.is_empty());
        let p = Place { x: 63.75, y: 64., layer: 1, still: true };
        index.insert(7,p);
        assert!(index.occupied(Place { x: p.x + 40., ..p }));
        assert!(!index.occupied(Place { x: p.x + 40.01, ..p }));
        assert!(!index.occupied(Place { layer: 2, ..p }));
    }

    #[test]
    fn cast_bins_cover_inclusive_radius_across_every_cell_boundary() {
        // Valid world bounds and four movement layers. Include the nearest
        // representable f32 positions immediately around each 64-unit edge.
        for k in 1..=156 {
            let edge=(k*64) as f32;
            let below=f32::from_bits(edge.to_bits()-1);
            let above=f32::from_bits(edge.to_bits()+1);
            for x in [below,edge,above] {
                for y in [below,edge,above] {
                    let a=Place{x,y,layer:3,still:true};
                    let mut index=CastIndex::default();index.insert(1,a);
                    for dx in [-40.,-39.999,0.,39.999,40.,40.001] {
                        for dy in [-40.,-39.999,0.,39.999,40.,40.001] {
                            let b=Place{x:(x+dx).clamp(0.,10000.),y:(y+dy).clamp(0.,10000.),..a};
                            assert_eq!(index.occupied(b),a.near(b));
                        }
                    }
                }
            }
        }
    }

    // Check every secondary index against the authoritative map at stable
    // command boundaries; this also detects stale invitation owners.
    fn assert_fight_indexes(g: &Fishery) {
        let mut count = [0usize;256];
        let mut reverse = ReverseInvites::new();
        let mut casts = 0usize;
        for (&owner,f) in &g.fights {
            count[f.species as usize] += 1;
            assert!(g.casts.cells[&CastIndex::key(f.place)].iter().any(|&(id,_)|id==owner));
            for &target in f.invites.keys() { reverse.entry(target).or_default().insert(owner); }
            casts += 1;
        }
        assert_eq!(g.active_species.0,count);
        assert_eq!(g.invited_by,reverse);
        assert_eq!(g.casts.cells.values().map(Vec::len).sum::<usize>(),casts);
    }

    #[test]
    fn encounter_indexes_survive_rounds_join_decline_and_disconnect() {
        let mut g = Fishery::default();
        let mut rng = SplitMix64(42);
        let at = dock();
        g.act(1,at,None,Action::Cast,0,false,&mut rng);
        assert!(g.casts.occupied(at));
        assert_fight_indexes(&g);
        for id in 2..=4 {
            g.act(id,at,None,Action::Resume{token:None},1,false,&mut rng);
        }
        g.act(1,at,Some(at),Action::Invite{target:2},2,false,&mut rng);
        let line=g.fights[&1].line;
        assert_fight_indexes(&g);
        assert!(g.invited_by.contains_key(&2));
        g.act(2,at,None,Action::DeclineHelper{owner:1,line:line+1},3,false,&mut rng);
        assert!(g.invited_by.contains_key(&2));
        g.act(2,at,None,Action::DeclineHelper{owner:1,line},4,false,&mut rng);
        assert!(!g.invited_by.contains_key(&2));
        assert_fight_indexes(&g);
        g.act(1,at,Some(at),Action::Invite{target:3},5,false,&mut rng);
        assert_fight_indexes(&g);
        g.disconnect(3);
        assert!(!g.invited_by.contains_key(&3));
        assert_fight_indexes(&g);
        g.act(1,at,Some(at),Action::Invite{target:4},7,false,&mut rng);
        assert_fight_indexes(&g);
        g.act(4,at,None,Action::Join{target:1},8,false,&mut rng);
        assert_eq!(g.role(4),2);
        assert_fight_indexes(&g);
        // A normal round must not add a second entry to any index.
        let f=g.fixture_species(1,1);
        f.remaining=20;f.combat=None;
        f.members[0].answer=Some((10,150));f.members[1].answer=Some((11,150));
        g.resolve(1,20,&mut rng);
        assert!(g.fights.contains_key(&1));assert_fight_indexes(&g);
        g.leave(4);assert_fight_indexes(&g);
        g.leave(1);assert_fight_indexes(&g);
        assert!(!g.casts.occupied(at));assert!(!g.active_species.contains(1));
        assert!(g.fights.is_empty());
    }

    #[test]
    fn encounter_indexes_release_on_payout_and_expiry() {
        let mut g=Fishery::default();let mut rng=SplitMix64(84);let at=dock();
        g.act(1,at,None,Action::Cast,0,false,&mut rng);
        g.act(2,at,None,Action::Resume{token:None},1,false,&mut rng);
        g.act(3,at,None,Action::Resume{token:None},1,false,&mut rng);
        g.act(1,at,Some(at),Action::Invite{target:2},2,false,&mut rng);
        let expires=g.fights[&1].invites[&2];
        g.act(1,at,Some(at),Action::Invite{target:3},expires,false,&mut rng);
        assert!(!g.invited_by.contains_key(&2));assert_fight_indexes(&g);
        let f=g.fixture_species(1,1);f.remaining=1;f.combat=None;f.members[0].answer=Some((10,150));
        g.resolve(1,expires+20,&mut rng);
        assert!(g.fights.is_empty());assert_fight_indexes(&g);
    }

    #[test]
    fn species_counts_and_multi_owner_invitations_survive_single_owner_removal() {
        let mut g=Fishery::default();let mut rng=SplitMix64(19);
        let a=dock();let b=Place{x:a.x+60.,..a};let center=Place{x:a.x+30.,..a};
        g.act(1,a,None,Action::Cast,0,false,&mut rng);
        g.act(2,b,None,Action::Cast,0,false,&mut rng);
        g.act(9,center,None,Action::Resume{token:None},0,false,&mut rng);
        g.fixture_species(1,1);g.fixture_species(2,1);
        assert_eq!(g.active_species.0[1],2);
        for (id,p) in [(1,a),(2,b)] {
            g.act(id,p,Some(center),Action::Invite{target:9},1,false,&mut rng);
        }
        assert_eq!(g.invited_by[&9].len(),2);assert_fight_indexes(&g);
        g.leave(1);
        assert_eq!(g.active_species.0[1],1);assert!(!g.casts.occupied(a));
        assert!(g.casts.occupied(b));assert_eq!(g.invited_by[&9].len(),1);
        assert_fight_indexes(&g);
        g.disconnect(9);assert!(g.invited_by.is_empty());assert_fight_indexes(&g);
        g.leave(2);assert_fight_indexes(&g);assert!(!g.active_species.contains(1));
    }

    #[test]
    fn bounded_rank_sort_matches_stable_reference() {
        let mut g=Fishery::default();let mut rng=SplitMix64(72);let at=dock();
        g.act(1,at,None,Action::Cast,0,false,&mut rng);
        for id in 2..=5 {
            g.act(id,at,None,Action::Join{target:1},1,false,&mut rng);
        }
        let members=&mut g.fights.get_mut(&1).unwrap().members;
        assert_eq!(members.len(),5);
        for len in 1..=5 {
            for _ in 0..1000 {
                for m in &mut members[..len] {
                    m.answer=match rng.below(5){4=>None,n=>Some((n as u16,150))};
                }
                let mut reference:Vec<_>=(0..len).collect();
                reference.sort_by_key(|&i|members[i].answer.map_or(u16::MAX,|a|a.0));
                assert_eq!(&rank_members(&members[..len])[..len],reference.as_slice());
            }
        }
    }

    #[test]
    fn compile_time_flow_tables_match_all_seeds() {
        for seed in 0..=u16::MAX {
            let reference = flow_pairs(seed);
            let board = &FLOW_BOARDS[seed as usize % FLOW_COUNT];
            for cell in 0..16u16 {
                let color = reference.iter().position(|p| p.contains(&cell));
                assert_eq!(board.color[cell as usize],color.map_or(3,|c| c as u8));
                if let Some(c) = color {
                    let other = if reference[c][0] == cell { reference[c][1] } else { reference[c][0] };
                    assert_eq!(board.target[cell as usize] as u16,other);
                }
                for to in 0..16u16 {
                    let near = (cell % 4).abs_diff(to % 4) + (cell / 4).abs_diff(to / 4) == 1;
                    assert_eq!(NEIGHBORS[cell as usize] & (1 << to) != 0,near);
                }
            }
        }
    }

    #[test]
    fn compiled_flow_validator_matches_reference() {
        let mut rng = SplitMix64(789);
        for seed in 0..FLOW_COUNT as u16 {
            let t = FLOW_TEMPLATES[seed as usize % FLOW_TEMPLATES.len()];
            let symmetry = seed as usize / FLOW_TEMPLATES.len();
            let mut log: Vec<[u16; 2]> = t[2..].iter().enumerate()
                .map(|(i, &cell)| [3 + i as u16, transform_cell(cell, symmetry) as u16])
                .collect();
            assert!(reference_flow_valid(seed, &log));
            assert!(flow_valid(seed, &log));
            // The three paths can be traversed in either direction and in
            // any order; verify each of the 48 valid path-order variants.
            let a = t[0] as usize;
            let b = t[1] as usize;
            let paths = [&log[..a], &log[a..b], &log[b..]];
            for order in [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]] {
                for reverse in 0..8u8 {
                    let mut variant = Vec::with_capacity(16);
                    for i in order {
                        if reverse & (1 << i) != 0 {
                            variant.extend(paths[i].iter().rev().copied());
                        } else {
                            variant.extend(paths[i].iter().copied());
                        }
                    }
                    assert!(reference_flow_valid(seed, &variant));
                    assert!(flow_valid(seed, &variant));
                }
            }
            for i in 0..16 {
                let original = log[i][1];
                for cell in 0..=17u16 {
                    log[i][1] = cell;
                    assert_eq!(flow_valid(seed, &log), reference_flow_valid(seed, &log));
                }
                log[i][1] = original;
            }
            for _ in 0..128 {
                let mut random = log.clone();
                for i in (1..16).rev() {
                    random.swap(i, rng.below((i+1) as u32) as usize);
                }
                assert_eq!(flow_valid(seed, &random), reference_flow_valid(seed, &random));
            }
            assert!(!flow_valid(seed, &log[..15]));
        }
    }

    #[test]
    fn token_hex_matches_original_encoding() {
        for i in 0..=u8::MAX {
            let raw = std::array::from_fn(|n| i.wrapping_add(n as u8));
            let expected: String = raw.iter().map(|b| format!("{b:02x}")).collect();
            assert_eq!(encode_token(raw), expected);
        }
    }

    #[test]
    fn every_account_cycles_all_four_checks_without_repeats_across_catches() {
        let mut rng = SplitMix64(42);
        let mut gear = Gear::default();
        let mut previous = None;
        let mut orders = HashSet::new();
        for _ in 0..100 {
            let mut bag = [0u8; 4];
            for kind in &mut bag {
                *kind = gear.next_check(&mut rng);
                assert_ne!(Some(*kind), previous);
                previous = Some(*kind);
            }
            orders.insert(bag);
            bag.sort();
            assert_eq!(bag, [0, 2, 3, 4]);
        }
        assert!(orders.len() >= 16);
        // Owner state outlives each fight; a short catch cannot reset the bag.
        let mut game = Fishery::default();
        for i in 0..12 {
            game.act(1, dock(), None, Action::Cast, i, false, &mut rng);
            assert!([0, 2, 3, 4].contains(&game.fights[&1].kind));
            let token = game.tokens[&1].clone();
            assert_eq!(game.accounts[&token].check_cursor, ((i + 1) % 4) as usize);
            game.leave(1);
        }
    }

    #[test]
    fn fleet_guide_requires_a_stopped_skiff_and_pays_only_once(){
        let mut game=Fishery::default();
        let mut rng=SplitMix64(42);
        let mut place=Place{x:3000.,y:4775.,layer:1,still:false};
        game.act(1,place,None,Action::FirstFish{turn_in:false},0,false,&mut rng);
        let token=game.tokens[&1].clone();
        assert!(game.accounts[&token].first_fish==FirstFish::Available);
        place.still=true;
        game.act(1,place,None,Action::FirstFish{turn_in:false},1,false,&mut rng);
        assert!(game.accounts[&token].first_fish==FirstFish::Active);
        game.act(1,place,None,Action::Cast,2,false,&mut rng);
        let fight=game.fights.get_mut(&1).unwrap();
        fight.remaining=1;fight.members[0].answer=Some((10,150));
        game.resolve(1,20,&mut rng);
        for t in [21,22]{game.act(1,place,None,Action::FirstFish{turn_in:true},t,false,&mut rng);}
        assert!(game.accounts[&token].first_fish==FirstFish::Complete);
        assert_eq!(game.accounts[&token].material,1);
    }

    #[test]
    fn first_fish_credits_the_catch_and_rewards_once_at_the_head() {
        let mut game = Fishery::default();
        let mut rng = SplitMix64(42);
        let head = Place { x: 9437.5, y: 7712.5, ..dock() };
        let quest = |turn_in| Action::FirstFish { turn_in };
        game.act(1, dock(), None, quest(false), 0, false, &mut rng);
        let token = game.tokens[&1].clone();
        assert!(game.accounts[&token].first_fish == FirstFish::Available);
        game.act(1, head, None, quest(false), 1, false, &mut rng);
        assert!(game.accounts[&token].first_fish == FirstFish::Active);
        game.act(1, dock(), None, Action::Cast, 2, false, &mut rng);
        let f = game.fights.get_mut(&1).unwrap();
        f.remaining = 1;
        f.members[0].answer = Some((10, 150));
        game.resolve(1, 20, &mut rng);
        assert!(game.accounts[&token].first_fish == FirstFish::Ready);
        game.act(1, dock(), None, Action::Sell { revision: 1, index: 0 }, 21, false, &mut rng);
        game.act(1, dock(), None, quest(true), 22, false, &mut rng);
        assert_eq!(game.accounts[&token].material, 0);
        for tick in [23, 24] {
            game.act(1, head, None, quest(true), tick, false, &mut rng);
        }
        assert!(game.accounts[&token].first_fish == FirstFish::Complete);
        assert_eq!(game.accounts[&token].material, 1);
    }

    // Acceptance driver: all checks go through Action::Check and verify_live.
    // We supply authoritative locations directly at the worker boundary, so
    // this tests gameplay/economy, not physical travel or browser interaction.
    fn acceptance_log(kind:u8,seed:u16)->Vec<[u16;2]>{
        match kind{
            0=>vec![[(3u16..=66).find(|&t|(3*t+seed)%64==32).unwrap(),0]],
            2=>(0..3).map(|i|[26+i as u16,(seed/[1,9,81][i])%9]).collect(),
            3=>{
                let n=usize::from(seed);
                let template=FLOW_TEMPLATES[n%FLOW_TEMPLATES.len()];
                let symmetry=(n/FLOW_TEMPLATES.len())%8;
                template[2..].iter().enumerate().map(|(i,&cell)|{
                    let(mut x,mut y)=(u16::from(cell%4),u16::from(cell/4));
                    if symmetry&4!=0{x=3-x;}
                    for _ in 0..(symmetry&3){(x,y)=(3-y,x);}
                    [3+i as u16,y*4+x]
                }).collect()
            },
            4=>rhythm_targets(seed).to_vec(),
            _=>panic!("unexpected check kind {kind}"),
        }
    }
    fn acceptance_solo_catch(game:&mut Fishery,id:u32,at:Place,action:Action,skill:u8,tick:&mut u32,rng:&mut SplitMix64)->(u32,u32,u8){
        use crate::combat::{Attack,Tactic};
        let key=game.tokens[&id].clone();
        let before=game.accounts[&key].bag.len();
        game.out.clear();
        game.act(id,at,None,action,*tick,false,rng);
        assert_eq!(game.role(id),1,"cast rejected: {:?}",game.out);
        let fish={
            let f=&game.fights[&id];
            (f.weight,f.value,f.species)
        };
        let mut rounds=0;
        while game.fights.contains_key(&id){
            rounds+=1;
            assert!(rounds<=300,"solo catch stalled for species {}",fish.2);
            let (round,kind,seed,start,attack,line,advanced)={
                let f=&game.fights[&id];
                (f.round,f.kind,f.seed,f.start,f.attack,f.members[0].combat,f.combat.is_some())
            };
            let tactic=match attack{
                Attack::Surge|Attack::DragonCrush|Attack::Siphon=>Tactic::Brace,
                Attack::Dive|Attack::Lightning|Attack::Mirror|Attack::StormRend|Attack::AbyssalDrag|Attack::Rend=>Tactic::Release,
                Attack::FinalCast if line.endurance>=30&&line.tension<=62=>Tactic::Reel,
                Attack::FinalCast=>Tactic::Release,
                _ if line.endurance<20||line.tension>=70=>Tactic::Release,
                _=>Tactic::Reel,
            };
            if advanced{
                game.act(id,at,None,Action::Tactic{round,tactic},start-1,false,rng);
            }
            if rounds==1&&skill!=0{
                assert_ne!(tactic,Tactic::Release);
                game.act(id,at,None,Action::UseSkill{round,skill},start-1,false,rng);
                assert_eq!(game.fights[&id].members[0].skills.armed,skill);
            }
            let log=acceptance_log(kind,seed);
            let elapsed=u32::from(log.last().unwrap()[0]);
            assert!(verify_live(kind,seed,&log,elapsed).is_some_and(|(_,quality)|quality>=125));
            *tick=start+elapsed;
            game.act(id,at,None,Action::Check{round,log},*tick,false,rng);
        }
        *tick+=1;
        assert_eq!(game.role(id),0);
        assert!(game.deadlines.is_empty());
        let g=&game.accounts[&key];
        assert_eq!(g.bag.len(),before+1,"solo catch failed for species {}",fish.2);
        assert_eq!(g.bag.last(),Some(&fish));
        assert!(game.out.iter().any(|(who,v)|*who==id&&v["type"]=="payout"&&v["winner"]==id&&v["xp"].as_u64().unwrap_or(0)>0));
        if skill!=0{
            assert!(game.out.iter().any(|(who,v)|*who==id&&v["type"]=="skill_result"&&v["skill"]==skill&&v["applied"]==true));
        }
        fish
    }
    #[test]
    fn fresh_solo_angler_can_earn_all_twenty_school_chapters_and_guardian_permits(){
        let mut game=Fishery::default();
        let mut rng=SplitMix64(20261209);
        let mut tick=0u32;
        let starter=dock();
        let head=Place{x:9437.5,y:7712.5,..starter};
        game.act(1,head,None,Action::Resume{token:None},tick,false,&mut rng);
        let key=game.tokens[&1].clone();
        assert!(game.boat(1));assert_eq!(game.accounts[&key].cash,0);
        game.act(1,head,None,Action::FirstFish{turn_in:false},tick,false,&mut rng);
        acceptance_solo_catch(&mut game,1,starter,Action::Cast,0,&mut tick,&mut rng);
        game.act(1,head,None,Action::FirstFish{turn_in:true},tick,false,&mut rng);
        assert!(game.boat(1));
        // Fund the level-three rod and line through genuine starter catches.
        // No inventory, quest, XP, equipment or reward fields are seeded.
        assert!(starter.shop());
        let base=crate::balance::upgrade(0).unwrap();
        let second=crate::balance::upgrade(1).unwrap();
        let coins=2*(base.coins+second.coins)+crate::harbor::fare(1);
        let materials=2*(base.materials+second.materials);
        for _ in 0..100{
            let g=&game.accounts[&key];
            if g.cash>=coins&&g.material>=materials{break;}
            if g.bag.is_empty(){
                acceptance_solo_catch(&mut game,1,starter,Action::Cast,0,&mut tick,&mut rng);
            }
            let g=&game.accounts[&key];
            let revision=g.bag_revision;
            let action=if g.cash<coins{Action::Sell{revision,index:0}}else{Action::Harvest{revision,index:0}};
            game.act(1,starter,None,action,tick,false,&mut rng);
            tick+=1;
        }
        assert!(game.accounts[&key].cash>=coins&&game.accounts[&key].material>=materials);
        for part in ["blank","blank","line","line"]{
            game.act(1,starter,None,Action::Craft{part:part.into()},tick,false,&mut rng);
            assert!(game.accounts[&key].craft.is_some());
            tick+=100;
            game.act(1,starter,None,Action::Claim,tick,false,&mut rng);
            assert!(game.accounts[&key].craft.is_none());
            tick+=1;
        }
        assert_eq!((game.accounts[&key].blank,game.accounts[&key].line),(2,2));
        assert!(game.deep(1));
        for region in 1..=4u8{
            let(x,y)=crate::quest::position(crate::quest::definition(region).unwrap());
            let master=Place{x,y,layer:3,still:true};
            let(x,y,layer)=crate::harbor::arrival(region).unwrap();
            let pier=Place{x,y,layer,still:true};
            // The opening trip is paid for at the starter pier. The schools'
            // catches and commissions fund every subsequent crossing.
            let (x,y,layer)=crate::harbor::arrival(region-1).unwrap();
            let departure=Place{x,y,layer,still:true};
            let order=game.accounts[&key].ferry_order;
            let before=game.accounts[&key].cash;
            game.act(1,departure,None,Action::Travel{destination:region,order},tick,false,&mut rng);
            assert_eq!(game.accounts[&key].ferry_ticket,Some(region));
            assert_eq!(game.accounts[&key].cash,before-crate::harbor::fare(region));
            tick+=100;
            game.act(1,pier,None,Action::FinishTravel{order:order+1,cancel:false},tick,false,&mut rng);
            assert_eq!(game.accounts[&key].ferry_ticket,None);
            tick+=1;
            let island=&crate::harbor::islands()[(region-1) as usize];
            let shop=Place{x:(island.cx as f32+6.5)*25.,y:(island.cy as f32-1.5)*25.,layer:3,still:true};
            let chapters=[region,region+4,region+8,region+16,region+20];
            let bit=1u8<<(region-1);
            for (chapter,&quest) in chapters.iter().enumerate(){
                let index=(quest-1) as usize;
                let q=crate::quest::quest(quest).unwrap();
                let g=&game.accounts[&key];
                assert_eq!(g.master_quests.snapshot(g.quest_gear())[index][0],1,"quest {quest}");
                if chapter==0{
                    game.act(1,master,None,Action::MasterQuest{quest:chapters[4],cycle:0,turn_in:false},tick,false,&mut rng);
                    let g=&game.accounts[&key];
                    assert_eq!(g.master_quests.snapshot(g.quest_gear())[(chapters[4]-1) as usize][0],0);
                }
                game.act(1,master,None,Action::MasterQuest{quest,cycle:0,turn_in:false},tick,false,&mut rng);
                let skill=if chapter==3{region+8}else{0};
                if skill!=0{
                    game.act(1,master,None,Action::EquipSkill{slot:0,skill},tick,false,&mut rng);
                    assert_eq!(game.accounts[&key].skill_loadout.slots()[0],skill);
                }
                for _ in 0..200{
                    let g=&game.accounts[&key];
                    if g.master_quests.snapshot(g.quest_gear())[index][0]==3{break;}
                    acceptance_solo_catch(&mut game,1,pier,Action::Cast,skill,&mut tick,&mut rng);
                    // Jade's cooperation curriculum has genuine solo and
                    // local harvest alternatives. Use the newest catch only.
                    let revision=game.accounts[&key].bag_revision;
                    let action=if region==3{Action::Harvest{revision,index:0}}else{Action::Sell{revision,index:0}};
                    game.act(1,shop,None,action,tick,false,&mut rng);
                    tick+=1;
                }
                let g=&game.accounts[&key];
                assert_eq!(g.master_quests.snapshot(g.quest_gear())[index][0],3,"solo quest {quest} did not become ready");
                let before=(g.cash,g.material,g.regional_parts[(region-1) as usize]);
                game.act(1,master,None,Action::MasterQuest{quest,cycle:0,turn_in:true},tick,false,&mut rng);
                game.act(1,master,None,Action::MasterQuest{quest,cycle:0,turn_in:true},tick+1,false,&mut rng);
                tick+=2;
                let g=&game.accounts[&key];
                assert!(g.master_quests.completed(quest));
                assert_eq!((g.cash,g.material,g.regional_parts[(region-1) as usize]),(before.0+q.coins,before.1+q.materials,before.2+q.parts));
                assert_eq!(g.master_quests.permits()&bit,if chapter==4{bit}else{0});
            }
            let g=&game.accounts[&key];
            assert_eq!(g.learned_skills()&((1u32<<(region-1))|(1u32<<(region+3))|(1u32<<(region+7))),((1u32<<(region-1))|(1u32<<(region+3))|(1u32<<(region+7))));
        }
        assert_eq!(game.accounts[&key].master_quests.permits(),15);
        assert_eq!(game.accounts[&key].learned_skills()&0xfff,0xfff);
        assert_eq!(game.accounts[&key].progression.shares,0);
        // Use the actual earned permits, not test-granted permits.
        for boss in 1..=4{
            let b=crate::bosses::definition(boss).unwrap();
            let(x,y)=crate::bosses::position(b);
            let at=Place{x,y,layer:1,still:true};
            acceptance_solo_catch(&mut game,1,at,Action::CastBoss{boss},0,&mut tick,&mut rng);
            assert_ne!(game.accounts[&key].bosses.cleared()&crate::bosses::bit(b),0);
        }
        game.disconnect(1);
        game.act(2,head,None,Action::Resume{token:Some(key.clone())},tick,false,&mut rng);
        let g=&game.accounts[&key];
        assert_eq!(g.master_quests.permits(),15);
        assert_eq!(g.bosses.cleared(),15);
        assert_eq!(g.tackle.refinement_snapshot().1,[1;4]);
        assert_eq!(g.learned_skills()&0xfff,0xfff);
        assert_eq!(g.progression.shares,0);
    }
    #[test]
    fn master_quest_uses_real_catch_events_and_reconnects(){
        let mut game=Fishery::default();let mut rng=SplitMix64(77);
        let master=crate::quest::definition(1).unwrap();
        let (x,y)=crate::quest::position(master);
        let at_master=Place{x,y,layer:3,still:true};
        let action=|turn_in|Action::MasterQuest{quest:1,cycle:0,turn_in};
        game.act(1,at_master,None,action(false),0,false,&mut rng);
        let token=game.tokens[&1].clone();
        game.accounts.get_mut(&token).unwrap().first_fish=FirstFish::Complete;
        game.act(1,dock(),None,action(false),1,false,&mut rng);
        game.act(1,at_master,None,action(false),2,false,&mut rng);
        let (x,y,layer)=crate::harbor::arrival(1).unwrap();
        let pier=Place{x,y,layer,still:true};
        for tick in [3,30]{
            game.act(1,pier,None,Action::Cast,tick,false,&mut rng);
            let f=game.fights.get_mut(&1).unwrap();
            f.weight=250;f.remaining=1;f.members[0].answer=Some((10,100));
            game.resolve(1,tick+20,&mut rng);
        }
        game.act(1,pier,None,action(true),51,false,&mut rng);
        assert_eq!(game.accounts[&token].cash,0);
        game.disconnect(1);
        game.act(2,dock(),None,Action::Resume{token:Some(token.clone())},52,false,&mut rng);
        game.act(2,at_master,None,action(true),53,false,&mut rng);
        game.act(2,at_master,None,action(true),54,false,&mut rng);
        assert_eq!(game.accounts[&token].cash,25);
        assert_eq!(game.accounts[&token].material,2);
    }
    #[test]
    fn tide_contract_settlement_reconnect_and_claim_are_authoritative(){
        let mut game=Fishery::default();let mut rng=SplitMix64(149);
        let(x,y)=crate::quest::position(crate::quest::definition(5).unwrap());
        let guest=Place{x,y,layer:3,still:true};
        let(x,y,layer)=crate::harbor::arrival(1).unwrap();let pier=Place{x,y,layer,still:true};
        let action=|turn_in|Action::MasterQuest{quest:45,cycle:0,turn_in};
        game.act(1,guest,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;g.master_quests.test_complete(37);}
        game.act(1,pier,None,action(false),1,false,&mut rng);
        assert_eq!(game.accounts[&key].master_quests.snapshot(game.accounts[&key].quest_gear())[44][0],1);
        game.act(1,guest,None,action(false),2,false,&mut rng);
        game.act(1,pier,None,Action::Cast,3,false,&mut rng);
        {let f=game.fixture_species(1,23);f.weight=700;f.value=220;f.remaining=1;
            f.combat=crate::combat::Profile::for_species(23);f.attack=crate::combat::Attack::Steady;f.members[0].answer=Some((10,150));}
        game.resolve(1,23,&mut rng);
        assert_eq!(game.accounts[&key].master_quests.snapshot(game.accounts[&key].quest_gear())[44],[2,1,0,0,0]);
        let i=&crate::harbor::islands()[0];
        let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Harvest{revision:1,index:0},24,false,&mut rng);
        assert_eq!(game.accounts[&key].master_quests.snapshot(game.accounts[&key].quest_gear())[44],[3,1,1,0,0]);
        game.disconnect(1);
        game.act(2,guest,None,Action::Resume{token:Some(key.clone())},25,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="tide_contracts"&&v["rows"][0]==json!([3,1,1,0,0])));
        let g=&game.accounts[&key];let before=(g.cash,g.material,g.regional_parts[0]);
        game.act(2,guest,None,action(true),26,false,&mut rng);
        game.act(2,guest,None,action(true),27,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.regional_parts[0]),(before.0+75,before.1+3,before.2+2));
        assert_eq!(g.master_quests.snapshot(g.quest_gear())[44],[4,1,1,1,3626]);
    }
    #[test]
    fn cast_conditions_are_derived_from_authoritative_position_and_tick(){
        let mut game=Fishery::default();let mut rng=SplitMix64(221);
        let(x,y,layer)=crate::harbor::arrival(1).unwrap();let at=Place{x,y,layer,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;}
        let tick=1;let region=crate::quest::region(x,y,layer);assert_eq!(region,Some(1));
        let tide=crate::species::tide_at(tick,1);let env=crate::conditions::cast_bonus(tick,x,y,region,None);
        assert!(env>=8);
        let bait=crate::supplies::Bias::default();
        // Choose a seed from the changed probability interval; no guess about
        // a particular fixed seed or tide identity is needed.
        let(seed,expected)=(0..1000u64).find_map(|seed|{
            let a=crate::species::select_conditioned(region,false,false,0,bait,tide,false,env,&mut SplitMix64(seed));
            let b=crate::species::select_cast(region,false,false,0,bait,tide,false,&mut SplitMix64(seed));
            (a!=b).then_some((seed,a))
        }).expect("conditions must change some regional rolls");
        rng=SplitMix64(seed);
        game.act(1,at,None,Action::Cast,tick,false,&mut rng);
        let f=&game.fights[&1];
        assert_eq!((f.species,f.weight,f.value,f.remaining),(expected.species,expected.weight,expected.value,expected.pulls));
    }
    #[test]
    fn uncharted_band_blocks_cast_and_both_join_roles_without_spending_bait() {
        let mut game = Fishery::default();
        let mut rng = SplitMix64(11);
        let (x,y) = crate::species::depth_sample(1).unwrap();
        let place = Place { x, y, layer: 2, still: true };
        for id in 1..=2 {
            game.act(id, place, None, Action::Resume { token: None }, 0, false, &mut rng);
            game.accounts.get_mut(&game.tokens[&id]).unwrap().qualify_for_depths();
        }
        let key = game.tokens[&2].clone();
        let visitor = game.accounts.get_mut(&key).unwrap();
        visitor.ecology_seen = 0;
        visitor.cash = 1000;
        visitor.supplies.buy(2, 5, 0, true, 4, &mut visitor.cash).unwrap();
        visitor.supplies.select(2, 1).unwrap();
        let before = rng.0;
        game.act(2, place, None, Action::Cast, 1, false, &mut rng);
        assert_eq!(rng.0, before);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[1], 5);
        assert!(game.fights.is_empty());
        game.act(1, place, None, Action::Cast, 2, false, &mut rng);
        assert!(game.fights.contains_key(&1));
        game.act(2, place, None, Action::Join { target: 1 }, 3, false, &mut rng);
        assert_eq!(game.role(2), 0);
        game.act(1, place, Some(place), Action::Invite { target: 2 }, 4, false, &mut rng);
        game.act(2, place, None, Action::Join { target: 1 }, 5, false, &mut rng);
        assert_eq!(game.role(2), 0);
        let visitor = game.accounts.get_mut(&key).unwrap();
        crate::species::discover(&mut visitor.species_seen,&mut visitor.ecology_seen,42);
        game.act(2, place, None, Action::Join { target: 1 }, 6, false, &mut rng);
        assert_eq!(game.role(2), 2);
    }

    #[test]
    fn diving_uses_authoritative_depth_bait_and_separate_discovery(){
        let mut game=Fishery::default();let mut rng=SplitMix64(176);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;g.ecology_seen=0;g.cash=1000;
            g.supplies.buy(2,5,0,true,4,&mut g.cash).unwrap();g.supplies.select(2,1).unwrap();}
        let outside=Place{x:10.,y:10.,..at};
        game.act(1,outside,None,Action::Cast,1,false,&mut rng);
        assert!(!game.fights.contains_key(&1));assert_eq!(game.accounts[&key].supplies.snapshot().stock[1],5);
        for z in 0..4{
            let (x,y)=crate::species::depth_sample(z).unwrap();let place=Place{x,y,..at};
            let tick=2+u32::from(z)*30;
            game.act(1,place,None,Action::Cast,tick,false,&mut rng);
            {let f=game.fights.get_mut(&1).unwrap();assert_eq!(crate::species::definition(f.species).unwrap().depth_band,Some(z));
                assert_eq!(f.region,None);assert!(f.combat.is_some());assert_eq!(f.phase,0);
                f.remaining=1;f.attack=crate::combat::Attack::Steady;f.members[0].answer=Some((10,150));}
            game.act(1,place,None,Action::Cast,tick+1,false,&mut rng);
            game.resolve(1,tick+20,&mut rng);
            assert!(!game.fights.contains_key(&1));
            let g=&game.accounts[&key];assert_eq!(g.bag.len(),z as usize+1);assert_eq!(g.supplies.snapshot().stock[1],4-z);
            assert_eq!(g.tackle.relic_snapshot().0,0);assert_eq!(g.tackle.relic_snapshot().1,0);
        }
        let g=&game.accounts[&key];assert_eq!(g.ecology_seen.count_ones(),4);assert_eq!(g.species_seen,0);assert_eq!(g.quest_gear().species_seen,0);
        assert_eq!(g.blueprints,0);assert_eq!(g.regional_parts,[0;4]);let seen=g.ecology_seen;
        game.act(1,at,None,Action::Cast,125,false,&mut rng);
        assert_eq!(game.fights[&1].species,17);assert_eq!(game.fights[&1].remaining,crate::balance::leviathan_pulls(0));
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[1],1);
        game.act(1,at,None,Action::Leave,126,false,&mut rng);
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(key.clone())},127,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="ecology"&&v["seen"]==json!(seen)));
    }
    #[test]
    fn mutant_settlement_uses_own_identity_and_bounded_regeneration(){
        use crate::combat::{Attack,Profile,Tactic};
        let mut game=Fishery::default();let mut rng=SplitMix64(150);
        let(x,y,layer)=crate::harbor::arrival(4).unwrap();let at=Place{x,y,layer,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;}
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        {let f=game.fixture_species(1,41);f.weight=8000;f.value=1500;f.remaining=10;f.phase_max=25;
            f.combat=Profile::for_species(41);f.attack=Attack::Mend;
            f.members[0].combat.select(Tactic::Release);f.members[0].answer=Some((10,150));}
        game.resolve(1,21,&mut rng);assert_eq!(game.fights[&1].remaining,12);
        {let f=game.fights.get_mut(&1).unwrap();f.attack=Attack::Mend;f.members[0].answer=Some((10,150));}
        game.resolve(1,41,&mut rng);assert_eq!(game.fights[&1].remaining,7);
        {let f=game.fights.get_mut(&1).unwrap();f.attack=Attack::Mend;f.remaining=1;f.members[0].answer=Some((10,150));}
        game.resolve(1,61,&mut rng);
        let g=&game.accounts[&key];assert_eq!(g.bag.last(),Some(&(8000,1500,41)));assert_eq!(g.ecology_seen,1<<19);assert_eq!(g.species_seen,0);assert_eq!(g.blueprints,0);assert_eq!(g.quest_gear().species_seen,0);
        assert!(g.progression.xp>100);assert!(!game.fights.contains_key(&1));
        let i=&crate::harbor::islands()[3];let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Harvest{revision:1,index:0},62,false,&mut rng);
        assert_eq!(game.accounts[&key].regional_parts,[0,0,0,5]);
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(key.clone())},63,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="ecology"&&v["seen"]==json!(1<<19)));
    }
    #[test]
    fn highest_tide_id_settles_harvests_and_survives_reconnect(){
        let mut game=Fishery::default();let mut rng=SplitMix64(148);
        let (x,y,layer)=crate::harbor::arrival(4).unwrap();let at=Place{x,y,layer,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;}
        for tick in [1,30]{
            game.act(1,at,None,Action::Cast,tick,false,&mut rng);
            {let f=game.fixture_species(1,33);f.weight=1800;f.value=621;f.remaining=1;
                f.combat=crate::combat::Profile::for_species(33);f.attack=crate::combat::Attack::Steady;f.members[0].answer=Some((10,150));}
            game.resolve(1,tick+20,&mut rng);
        }
        let g=&game.accounts[&key];assert_eq!(g.species_seen,0);assert_eq!(g.ecology_seen,1<<11);assert_eq!(g.blueprints,8);
        assert_eq!(g.quest_gear().species_seen,1<<15);assert_eq!(g.bag.last(),Some(&(1800,621,33)));assert_eq!(g.progression.xp,160);
        let seen_updates=game.out.iter().filter(|(id,v)|*id==1&&v["type"]=="ecology"&&v["seen"]==json!(1<<11)).count();
        assert_eq!(seen_updates,1);
        let i=&crate::harbor::islands()[3];let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Harvest{revision:2,index:0},51,false,&mut rng);
        assert_eq!(game.accounts[&key].regional_parts,[0,0,0,3]);assert_eq!(game.accounts[&key].material,10);
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(key.clone())},52,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="ecology"&&v["seen"]==json!(1<<11)));
        assert_eq!(game.accounts[&key].species_seen,0);assert_eq!(game.accounts[&key].bag.len(),1);
    }
    #[test]
    fn regional_species_creel_and_harvest_are_authoritative(){
        let mut game=Fishery::default();let mut rng=SplitMix64(88);
        let (x,y,layer)=crate::harbor::arrival(1).unwrap();
        let pier=Place{x,y,layer,still:true};
        game.act(1,pier,None,Action::Resume{token:None},0,false,&mut rng);
        let token=game.tokens[&1].clone();
        game.accounts.get_mut(&token).unwrap().first_fish=FirstFish::Complete;
        game.act(1,pier,None,Action::Cast,1,false,&mut rng);
        let f=game.fixture_species(1,7);
        assert_eq!(f.region,Some(1));
        f.weight=1800;f.value=621;f.remaining=1;f.members[0].answer=Some((10,100));
        game.resolve(1,20,&mut rng);
        let g=&game.accounts[&token];
        assert_eq!(g.bag.last(),Some(&(1800,621,7)));
        assert_eq!(g.species_seen,1<<6);assert_eq!(g.blueprints,1);
        let i=&crate::harbor::islands()[0];
        let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Harvest { revision: 1, index: 0 },21,false,&mut rng);
        game.act(1,shop,None,Action::Harvest { revision: 1, index: 0 },22,false,&mut rng);
        let g=&game.accounts[&token];
        assert!(g.bag.is_empty());assert_eq!(g.material,10);assert_eq!(g.regional_parts,[3,0,0,0]);
        game.disconnect(1);
        game.act(2,dock(),None,Action::Resume{token:Some(token.clone())},23,false,&mut rng);
        assert_eq!(game.accounts[&token].regional_parts,[3,0,0,0]);
        assert_eq!(game.accounts[&token].blueprints,1);
    }
    #[test]
    fn packed_trap_uses_a_real_haul_and_spends_once_on_accepted_surface_casts(){
        let mut game=Fishery::default();
        let mut rng=SplitMix64(830);
        let spot=dock();
        game.act(1,spot,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        let fake=command(br#"{"op":"pack_shrimp","revision":0,"haul":[2,5]}"#).unwrap();
        assert!(matches!(&fake,Action::PackShrimp{haul:None,..}));
        game.act(1,spot,None,fake,2,false,&mut rng);
        let haul=|revision|Action::PackShrimp{revision,haul:Some((3,1))};
        game.act(1,Place{still:false,..spot},None,haul(0),3,false,&mut rng);
        game.act(1,spot,None,haul(0),4,false,&mut rng);
        game.act(1,spot,None,haul(1),5,false,&mut rng);
        let stock=game.accounts[&key].supplies.snapshot();
        assert_eq!((stock.shrimp,stock.bait,stock.revision),(2,11,1));
        game.act(1,Place{still:false,..spot},None,Action::Cast,6,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().shrimp,2);
        game.act(1,spot,None,Action::Cast,7,false,&mut rng);
        game.act(1,spot,None,Action::Cast,8,false,&mut rng);
        game.act(1,spot,None,Action::Leave,9,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().shrimp,1);
        game.act(1,spot,None,Action::Cast,10,false,&mut rng);
        let spent=game.accounts[&key].supplies.snapshot();
        assert_eq!((spent.shrimp,spent.bait,spent.revision),(0,0,3));
    }

    #[test]
    fn market_tides_reject_expired_prices_stale_sales_and_duplicate_bundles(){
        let mut game=Fishery::default();
        let mut rng=SplitMix64(401);
        let spot=dock();
        game.act(1,spot,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        game.accounts.get_mut(&key).unwrap().bag=vec![(300,100,2)];
        let sale=|window|Action::MarketSale{revision:0,index:0,window};
        game.act(1,spot,None,sale(0),1800,false,&mut rng);
        game.act(1,Place{still:false,..spot},None,sale(1),1801,false,&mut rng);
        assert_eq!(game.accounts[&key].bag.len(),1);
        for t in 1802..1804{game.act(1,spot,None,sale(1),t,false,&mut rng);}
        assert_eq!(game.accounts[&key].cash,125);
        assert!(game.accounts[&key].bag.is_empty());
        for (revision,window) in [(0,0),(1,1),(0,1),(0,1),(1,1)]{
            game.act(1,spot,None,Action::MarketBundle{revision,window},1805,false,&mut rng);
        }
        let account=&game.accounts[&key];
        assert_eq!(account.cash,117);
        assert_eq!(account.supplies.snapshot().shrimp,3);
    }

    #[test]
    fn market_selection_is_revision_bound_and_reconnect_safe() {
        let mut game=Fishery::default();
        let mut rng=SplitMix64(90);
        let shop=dock();
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let token=game.tokens[&1].clone();
        let g=game.accounts.get_mut(&token).unwrap();
        g.bag=vec![(100,35,1),(200,60,1),(300,85,2)];
        g.bag_revision=7;
        game.act(1,shop,None,Action::MarketBag{page:0,request:9},1,false,&mut rng);
        let reply=&game.out.last().unwrap().1;
        assert_eq!(reply["request"],9);assert_eq!(reply["revision"],7);
        assert_eq!(reply["items"][1],json!([200,60,1,2,0]));
        let sell=||Action::Sell{revision:7,index:1};
        game.act(1,Place{still:false,..shop},None,sell(),2,false,&mut rng);
        assert_eq!(game.accounts[&token].bag.len(),3);
        game.act(1,shop,None,Action::Sell{revision:7,index:usize::MAX},3,false,&mut rng);
        assert_eq!(game.accounts[&token].cash,0);
        game.act(1,shop,None,sell(),4,false,&mut rng);
        assert_eq!(game.accounts[&token].bag,vec![(100,35,1),(300,85,2)]);
        assert_eq!(game.accounts[&token].cash,60);
        game.act(1,shop,None,sell(),5,false,&mut rng);
        assert_eq!(game.accounts[&token].cash,60);
        game.disconnect(1);
        game.act(2,shop,None,Action::Resume{token:Some(token.clone())},6,false,&mut rng);
        game.act(2,shop,None,sell(),7,false,&mut rng);
        assert_eq!(game.accounts[&token].bag_revision,8);
        game.act(2,shop,None,Action::Cast,8,false,&mut rng);
        game.act(2,shop,None,Action::Harvest{revision:8,index:1},9,false,&mut rng);
        assert_eq!(game.accounts[&token].material,0);
        let f=game.fights.get_mut(&2).unwrap();
        f.remaining=1;f.members[0].answer=Some((10,150));
        game.resolve(2,20,&mut rng);
        game.act(2,shop,None,Action::Harvest{revision:8,index:1},21,false,&mut rng);
        assert_eq!(game.accounts[&token].bag_revision,9);
        assert_eq!(game.accounts[&token].material,0);
        game.act(2,shop,None,Action::Harvest{revision:9,index:2},22,false,&mut rng);
        assert_eq!(game.accounts[&token].material,1);
        assert_eq!(game.accounts[&token].bag.len(),2);
        assert_eq!(game.accounts[&token].bag_revision,10);
    }
    #[test]
    fn market_page_is_bounded_and_legacy_unaddressed_sales_rejected() {
        assert!(command(br#"{"op":"sell"}"#).is_none());
        assert!(command(br#"{"op":"harvest"}"#).is_none());
        let mut game=Fishery::default();let mut rng=SplitMix64(91);let shop=dock();
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let g=game.accounts.get_mut(&game.tokens[&1]).unwrap();
        g.bag=(1..=19).map(|w|(w,w,1)).collect();g.bag_revision=19;
        game.act(1,shop,None,Action::MarketBag{page:usize::MAX,request:1},1,false,&mut rng);
        let reply=&game.out.last().unwrap().1;
        assert_eq!(reply["page"],2);assert_eq!(reply["pages"],3);
        assert_eq!(reply["items"].as_array().unwrap().len(),3);
        assert_eq!(reply["items"][2][0],1);
        game.act(1,shop,None,Action::Sell{revision:19,index:18},2,false,&mut rng);
        assert_eq!(game.accounts[&game.tokens[&1]].bag[0].0,2);
    }
    #[test]
    fn supplies_spend_only_on_eligible_cast_and_recovery_is_round_bound(){
        let mut game=Fishery::default();let mut rng=SplitMix64(141);
        let i=&crate::harbor::islands()[0];
        let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;g.cash=1000;}
        game.act(1,shop,None,Action::BuySupply{item:2,quantity:5,revision:0},1,false,&mut rng);
        game.act(1,shop,None,Action::BuySupply{item:2,quantity:5,revision:0},2,false,&mut rng);
        game.act(1,shop,None,Action::BuySupply{item:5,quantity:5,revision:1},3,false,&mut rng);
        game.act(1,shop,None,Action::BuySupply{item:6,quantity:5,revision:2},4,false,&mut rng);
        game.act(1,shop,None,Action::SelectBait{item:2,revision:3},5,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,385);
        game.act(1,dock(),None,Action::Cast,6,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[1],5);
        let ordinary_round=game.fights[&1].round;
        game.act(1,dock(),None,Action::Recover{item:5,revision:4,round:ordinary_round},7,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[4],5);
        game.act(1,dock(),None,Action::Leave,8,false,&mut rng);
        let (x,y,layer)=crate::harbor::arrival(1).unwrap();let pier=Place{x,y,layer,still:true};
        game.act(1,pier,None,Action::Cast,9,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[1],4);
        game.act(1,pier,None,Action::Cast,10,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[1],4);
        game.act(1,pier,None,Action::Leave,11,false,&mut rng);
        let deep=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,deep,None,Action::Cast,12,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[1],4);
        let round=game.fights[&1].round;
        {let m=&mut game.fights.get_mut(&1).unwrap().members[0];m.combat.endurance=60;m.combat.tension=70;}
        game.act(1,deep,None,Action::Recover{item:5,revision:5,round:round+1},13,false,&mut rng);
        game.act(1,deep,None,Action::Recover{item:5,revision:5,round},14,false,&mut rng);
        game.act(1,deep,None,Action::Recover{item:6,revision:6,round},15,false,&mut rng);
        {let m=&game.fights[&1].members[0];assert_eq!((m.combat.endurance,m.combat.tension,m.recovery.total),(95,70,1));}
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[4],4);
        // A submitted check cannot be retroactively helped by a recovery item.
        {let f=game.fights.get_mut(&1).unwrap();f.remaining=1;f.members[0].answer=Some((10,150));}
        game.act(1,deep,None,Action::Recover{item:6,revision:6,round},16,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[5],5);
        game.resolve(1,40,&mut rng);
        let round=game.fights[&1].round;
        assert_eq!(game.fights[&1].phase,1);
        assert_eq!(game.fights[&1].members[0].recovery.total,1);
        assert!(!game.fights[&1].members[0].recovery.this_round);
        game.act(1,deep,None,Action::Recover{item:6,revision:6,round},41,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].recovery.total,2);
        {let m=&mut game.fights.get_mut(&1).unwrap().members[0];m.answer=Some((10,150));}
        game.resolve(1,60,&mut rng);
        let round=game.fights[&1].round;
        game.act(1,deep,None,Action::Recover{item:5,revision:7,round},61,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock,[0,4,0,0,4,4,0,0,0,0]);
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(key.clone())},62,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="supplies"&&v["record"]["revision"]==7));
    }
    #[test]
    fn refinement_market_gate_revision_and_reconnect_preserve_masterwork(){
        let mut game=Fishery::default();let mut rng=SplitMix64(142);
        let i=&crate::harbor::islands()[0];
        let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.progression.rank=5;
            g.blank=3;g.line=3;g.cash=2000;g.material=50;g.regional_parts=[20;4];
            g.bosses.clear(crate::bosses::definition(1).unwrap());}
        game.act(1,shop,None,Action::ForgeComponent{component:1,revision:0},1,false,&mut rng);
        game.act(1,dock(),None,Action::RefineComponent{component:1,revision:1},2,false,&mut rng);
        assert_eq!(game.accounts[&key].tackle.level(1),0);
        game.act(1,shop,None,Action::RefineComponent{component:1,revision:1},3,false,&mut rng);
        game.act(1,shop,None,Action::RefineComponent{component:1,revision:1},4,false,&mut rng);
        assert_eq!(game.accounts[&key].tackle.level(1),1);
        game.act(1,shop,None,Action::RefineComponent{component:1,revision:2},5,false,&mut rng);
        game.act(1,shop,None,Action::RefineComponent{component:1,revision:3},6,false,&mut rng);
        assert_eq!(game.accounts[&key].tackle.level(1),2);
        assert!(game.accounts.get_mut(&key).unwrap().tackle.award_core(1));
        let (x,y,layer)=crate::harbor::arrival(1).unwrap();let pier=Place{x,y,layer,still:true};
        game.act(1,pier,None,Action::Cast,7,false,&mut rng);
        game.act(1,shop,None,Action::RefineComponent{component:1,revision:4},8,false,&mut rng);
        assert_eq!(game.accounts[&key].tackle.level(1),2);
        game.act(1,pier,None,Action::Leave,9,false,&mut rng);
        game.act(1,shop,None,Action::RefineComponent{component:1,revision:4},10,false,&mut rng);
        game.act(1,shop,None,Action::EquipComponent{slot:0,component:1,revision:5},11,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.regional_parts[0]),(1040,14,6));
        assert_eq!(g.tackle.refinement_snapshot(),(3,[0;4]));assert_eq!(g.tackle.success(130,false,100,3),(100,4));
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(key.clone())},12,false,&mut rng);
        assert_eq!(game.accounts[&key].tackle.snapshot(5),(1,[1,0,0,0],6,5));
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="inventory"&&v["refine"]==json!([3,[0,0,0,0]])));
    }
    #[test]
    fn components_are_market_bound_and_survive_reconnect(){
        let mut game=Fishery::default();let mut rng=SplitMix64(140);
        let i=&crate::harbor::islands()[1];
        let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.progression.rank=4;
            g.blank=3;g.line=3;g.cash=2000;g.material=40;g.regional_parts=[20;4];g.blueprints=2;
            g.bosses.clear(crate::bosses::definition(2).unwrap());}
        game.act(1,dock(),None,Action::ForgeComponent{component:9,revision:0},1,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,2000);
        game.act(1,shop,None,Action::ForgeComponent{component:9,revision:0},2,false,&mut rng);
        game.act(1,shop,None,Action::ForgeComponent{component:9,revision:0},3,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,850);
        game.act(1,shop,None,Action::EquipComponent{slot:2,component:9,revision:1},4,false,&mut rng);
        assert_eq!(game.accounts[&key].line_limit(),8);
        let (x,y,layer)=crate::harbor::arrival(2).unwrap();let pier=Place{x,y,layer,still:true};
        game.act(1,pier,None,Action::Cast,5,false,&mut rng);
        game.act(1,shop,None,Action::EquipComponent{slot:2,component:0,revision:2},6,false,&mut rng);
        assert_eq!(game.accounts[&key].tackle.snapshot(4),(256,[0,0,9,0],2,4));
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(key.clone())},7,false,&mut rng);
        assert_eq!(game.accounts[&key].line_limit(),8);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="inventory"&&v["kit"]==json!([256,[0,0,9,0],2,4])));
    }
    #[test]
    fn forge_is_regional_equip_is_safe_and_guard_does_not_hide_misses(){
        let mut game=Fishery::default();let mut rng=SplitMix64(89);
        let i=&crate::harbor::islands()[1];
        let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let token=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&token).unwrap();g.first_fish=FirstFish::Complete;
            g.cash=200;g.material=8;g.regional_parts=[5;4];g.blueprints=2;g.line=1;
        }
        game.act(1,dock(),None,Action::Forge{fitting:2},1,false,&mut rng);
        assert_eq!(game.accounts[&token].cash,200);
        game.act(1,shop,None,Action::Forge{fitting:2},2,false,&mut rng);
        game.act(1,shop,None,Action::Forge{fitting:2},3,false,&mut rng);
        let g=&game.accounts[&token];assert_eq!(g.cash,50);assert_eq!(g.material,2);assert_eq!(g.regional_parts,[5,0,5,5]);assert_eq!(g.fittings.owned(),2);
        game.act(1,shop,None,Action::EquipFitting{fitting:2},4,false,&mut rng);
        let (x,y,layer)=crate::harbor::arrival(2).unwrap();let pier=Place{x,y,layer,still:true};
        game.act(1,pier,None,Action::Cast,5,false,&mut rng);
        game.act(1,shop,None,Action::EquipFitting{fitting:0},6,false,&mut rng);
        assert_eq!(game.accounts[&token].fittings.equipped(),2);
        game.resolve(1,20,&mut rng);let f=&game.fights[&1];
        assert_eq!(f.members[0].misses,1);assert_eq!(f.members[0].breaks,0);assert!(f.members[0].guard_used);
        game.resolve(1,40,&mut rng);let f=&game.fights[&1];
        assert_eq!(f.members[0].misses,2);assert_eq!(f.members[0].breaks,1);
        game.disconnect(1);
        game.act(2,dock(),None,Action::Resume{token:Some(token.clone())},41,false,&mut rng);
        assert_eq!(game.accounts[&token].fittings.equipped(),2);
    }
    #[test]
    fn techniques_unlock_via_quest_and_reject_replayed_or_late_activation(){
        let mut game=Fishery::default();let mut rng=SplitMix64(93);
        let m=crate::quest::definition(1).unwrap();let(x,y)=crate::quest::position(m);
        let place=Place{x,y,layer:3,still:true};
        game.act(1,place,None,Action::Resume{token:None},0,false,&mut rng);
        let token=game.tokens[&1].clone();
        game.accounts.get_mut(&token).unwrap().first_fish=FirstFish::Complete;
        game.act(1,place,None,Action::EquipSkill{slot:0,skill:1},1,false,&mut rng);
        assert_eq!(game.accounts[&token].skill_loadout.slots(),[0;4]);
        game.act(1,place,None,Action::MasterQuest{quest:1,cycle:0,turn_in:false},2,false,&mut rng);
        for _ in 0..2{
            game.accounts.get_mut(&token).unwrap().master_quests.credit(crate::quest::Event::Catch{island:1,catch:crate::quest::CatchEvent{won:true,owner_won:true,weight:300,species:5,breaks:0,role:1,score:120,total:120}});
        }
        game.act(1,place,None,Action::MasterQuest{quest:1,cycle:0,turn_in:true},3,false,&mut rng);
        assert_eq!(game.accounts[&token].skill_loadout.slots(),[1,0,0,0]);
        let(x,y,layer)=crate::harbor::arrival(1).unwrap();let pier=Place{x,y,layer,still:true};
        game.act(1,pier,None,Action::Cast,4,false,&mut rng);
        let round=game.fights[&1].round;
        game.act(1,pier,None,Action::UseSkill{round:round+1,skill:1},5,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].skills.focus,60);
        game.act(1,pier,None,Action::UseSkill{round,skill:1},5,false,&mut rng);
        game.act(1,pier,None,Action::UseSkill{round,skill:1},6,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].skills.focus,40);
        game.act(1,pier,None,Action::EquipSkill{slot:0,skill:0},7,false,&mut rng);
        assert_eq!(game.accounts[&token].skill_loadout.slots()[0],1);
        let f=game.fights.get_mut(&1).unwrap();f.remaining=3;f.members[0].answer=Some((10,100));
        game.act(1,pier,None,Action::UseSkill{round,skill:1},8,false,&mut rng);
        game.resolve(1,20,&mut rng);
        let f=&game.fights[&1];assert_eq!(f.members[0].score,135);assert_eq!(f.members[0].skills.focus,50);assert_eq!(f.remaining,2);
        let next=f.round;
        game.act(1,pier,None,Action::UseSkill{round:next,skill:1},21,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].skills.focus,50);
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(token.clone())},22,false,&mut rng);
        assert_eq!(game.accounts[&token].skill_loadout.slots()[0],1);
    }
    #[test]
    fn cooperative_techniques_never_stack_or_boost_intruders(){
        let mut game=Fishery::default();let mut rng=SplitMix64(94);let place=dock();
        game.act(2,place,None,Action::Resume{token:None},0,false,&mut rng);
        game.act(1,place,None,Action::Cast,0,false,&mut rng);
        game.act(1,place,Some(place),Action::Invite{target:2},1,false,&mut rng);
        game.act(2,place,None,Action::Join{target:1},2,false,&mut rng);
        game.act(3,place,None,Action::Join{target:1},3,false,&mut rng);
        assert_eq!(game.role(2),2);assert_eq!(game.role(3),3);
        // Inject learned loadouts for this resolution test; the separate
        // quest/action test covers actual unlock and equip authorization.
        for id in [1,2]{
            let g=game.accounts.get_mut(&game.tokens[&id]).unwrap();
            g.skill_loadout.equip(0,11,4095).unwrap();
            g.skill_loadout.equip(1,7,4095).unwrap();
        }
        {
            let f=game.fights.get_mut(&1).unwrap();f.remaining=20;
            for (i,m) in f.members.iter_mut().enumerate(){
                m.answer=Some((10+i as u16,100));
                if m.role!=3{
                    let l=&game.accounts[&game.tokens[&m.id]].skill_loadout;
                    m.skills.activate(l,4095,11,m.role,4).unwrap();
                }
            }
        }
        game.resolve(1,20,&mut rng);
        let f=&game.fights[&1];
        assert_eq!(f.members.iter().map(|m|m.score).collect::<Vec<_>>(),vec![135,87,50]);
        assert_eq!(f.remaining,17);
        // Same account and encounter, next round: only an invited helper's
        // verified Shared Line protects the owner, not an intruder.
        {
            let f=game.fights.get_mut(&1).unwrap();
            f.members[0].answer=Some((u16::MAX,0));
            f.members[1].answer=Some((10,100));
            f.members[2].answer=Some((u16::MAX,0));
            let helper=&mut f.members[1];helper.skills.focus=60;
            let l=&game.accounts[&game.tokens[&2]].skill_loadout;
            helper.skills.activate(l,4095,7,2,21).unwrap();
        }
        game.resolve(1,40,&mut rng);
        let f=&game.fights[&1];
        assert_eq!(f.members[0].breaks,0);assert_eq!(f.members[0].misses,1);
        assert_eq!(f.members[2].breaks,1);assert_eq!(f.members[2].misses,1);
        assert_eq!(f.remaining,16);
    }
    #[test]
    fn technique_trials_credit_completed_catches_not_abandoned_lines(){
        let mut game=Fishery::default();let mut rng=SplitMix64(95);
        let master=crate::quest::definition(1).unwrap();let(x,y)=crate::quest::position(master);
        let place=Place{x,y,layer:3,still:true};
        game.act(1,place,None,Action::Resume{token:None},0,false,&mut rng);
        let token=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&token).unwrap();g.first_fish=FirstFish::Complete;g.blank=1;g.line=1;
        }
        let catch=crate::quest::Event::Catch{island:1,catch:crate::quest::CatchEvent{won:true,owner_won:true,weight:500,species:6,breaks:0,role:1,score:150,total:150}};
        for id in [1,5,9]{
            game.act(1,place,None,Action::MasterQuest{quest:id,cycle:0,turn_in:false},1,false,&mut rng);
            for _ in 0..3{game.accounts.get_mut(&token).unwrap().master_quests.credit(catch);}
            game.act(1,place,None,Action::MasterQuest{quest:id,cycle:0,turn_in:true},2,false,&mut rng);
        }
        game.act(1,place,None,Action::MasterQuest{quest:17,cycle:0,turn_in:false},3,false,&mut rng);
        let(x,y,layer)=crate::harbor::arrival(1).unwrap();let pier=Place{x,y,layer,still:true};
        let progress=|game:&Fishery|{
            let g=&game.accounts[&token];g.master_quests.snapshot(g.quest_gear())[16]
        };
        assert_eq!(progress(&game)[0],2);
        game.act(1,pier,None,Action::Cast,4,false,&mut rng);
        let round=game.fights[&1].round;
        game.act(1,pier,None,Action::UseSkill{round,skill:9},5,false,&mut rng);
        {
            let f=game.fights.get_mut(&1).unwrap();f.remaining=20;f.members[0].answer=Some((10,100));
        }
        game.resolve(1,20,&mut rng);
        assert_eq!(game.fights[&1].members[0].applied_skills,1<<8);
        assert_eq!(progress(&game)[1],0);
        game.leave(1);assert_eq!(progress(&game)[1],0);
        for (i,tick) in [30,60,90].into_iter().enumerate(){
            game.act(1,pier,None,Action::Cast,tick,false,&mut rng);
            let round=game.fights[&1].round;
            game.act(1,pier,None,Action::UseSkill{round,skill:9},tick+1,false,&mut rng);
            {
                let f=game.fixture_species(1,6);f.remaining=1;f.weight=500;f.members[0].answer=Some((10,100));
            }
            game.resolve(1,tick+20,&mut rng);
            assert_eq!(progress(&game)[1],i as u32+1);
        }
        assert_eq!(progress(&game)[0],3);assert_eq!(progress(&game)[2],1);
        game.act(1,place,None,Action::MasterQuest{quest:17,cycle:0,turn_in:true},120,false,&mut rng);
        assert_eq!(progress(&game)[0],4);
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(token.clone())},121,false,&mut rng);
        assert_eq!(progress(&game)[0],4);
        let frame=game.out.iter().rev().find(|(id,v)|*id==2&&v["type"]=="inventory").unwrap();
        assert!(serde_json::to_vec(&frame.1).unwrap().len()+3<=tide::udp::REL_MAX);
    }
    #[test]
    fn specialist_work_reuses_progression_stock_and_revision_gates(){
        let mut game=Fishery::default();let mut rng=SplitMix64(438);
        let place=|id|{let d=crate::specialist::site(id).unwrap();let(x,y)=crate::specialist::position(d);Place{x,y,layer:d.layer,still:true}};
        use crate::specialist::Service;
        let rod=place(0);game.act(1,rod,None,Action::Resume{token:None},0,false,&mut rng);let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.cash=1000;g.material=100;}
        game.act(1,rod,None,Action::SpecialistWork{site:0,service:Service::Commission,target:1,revision:0,request:1},1,false,&mut rng);
        game.act(1,rod,None,Action::SpecialistWork{site:0,service:Service::Collect,target:0,revision:0,request:2},100,false,&mut rng);
        assert_eq!(game.accounts[&key].blank,0);
        game.act(1,rod,None,Action::SpecialistWork{site:0,service:Service::Collect,target:0,revision:0,request:3},101,false,&mut rng);
        assert_eq!(game.accounts[&key].blank,1);assert_eq!(game.accounts[&key].material,99);
        game.act(1,rod,None,Action::SpecialistWork{site:0,service:Service::Commission,target:1,revision:0,request:4},102,false,&mut rng);
        assert!(game.accounts[&key].craft.is_none());
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.progression.rank=4;}
        let bait=place(1);let med=place(3);let forge=place(2);let ship=place(4);
        game.act(1,med,None,Action::SpecialistWork{site:1,service:Service::Produce,target:1,revision:0,request:5},103,false,&mut rng);
        game.act(1,bait,None,Action::SpecialistWork{site:1,service:Service::Produce,target:4,revision:0,request:6},104,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock,[0;crate::supplies::COUNT]);
        game.act(1,bait,None,Action::SpecialistWork{site:1,service:Service::Produce,target:1,revision:0,request:7},105,false,&mut rng);
        game.act(1,bait,None,Action::SpecialistWork{site:1,service:Service::Produce,target:1,revision:0,request:8},106,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[0],3);assert_eq!(game.accounts[&key].cash,980);
        game.act(1,forge,None,Action::SpecialistWork{site:2,service:Service::Forge,target:4,revision:0,request:9},107,false,&mut rng);
        assert_eq!(game.accounts[&key].tackle.snapshot(4).0,0);
        game.act(1,forge,None,Action::SpecialistWork{site:2,service:Service::Forge,target:1,revision:0,request:10},108,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,908);assert_eq!(game.accounts[&key].tackle.snapshot(4).0,1);
        game.act(1,ship,None,Action::SpecialistWork{site:4,service:Service::BuySkiff,target:1,revision:0,request:11},109,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,674);
        game.act(1,ship,None,Action::SpecialistWork{site:4,service:Service::InstallSkiff,target:1,revision:1,request:12},110,false,&mut rng);
        assert_eq!(game.accounts[&key].skiff.snapshot(),(1,1,0,2));
    }
    #[test]
    fn legendary_trial_gate_and_claim_require_correct_guest_and_persist(){
        let mut game=Fishery::default();let mut rng=SplitMix64(433);
        let t=crate::legendary::definition(5).unwrap();let m=crate::quest::definition(5).unwrap();
        let(x,y)=crate::quest::position(m);let at=Place{x,y,layer:3,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.master_quests.test_complete(41);}
        game.act(1,at,None,Action::LegendaryBoard{guest:5,request:1},1,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==1&&v["type"]=="legendary_board"&&v["state"]==0));
        let gate=crate::legendary::Gate{license:true,prior:true,grounds:1,rank:t.rank,learned:1u32<<(t.skill-1)};
        let g=game.accounts.get_mut(&key).unwrap();
        g.legendary.act(t,gate,1,false,&mut g.cash,&mut g.material,&mut g.regional_parts[0]).unwrap();
        let e=crate::progression::Credit{species:t.secret,weight:t.weight,role:1,score:200,total:200,won:true,owner_won:true,discovery:false};
        g.legendary.credit(e,0);g.legendary.credit(crate::progression::Credit{species:t.boss,..e},gate.learned);
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key.clone())},2,false,&mut rng);
        game.act(2,at,None,Action::LegendaryBoard{guest:5,request:2},3,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="legendary_board"&&v["request"]==2&&v["state"]==4));
        let claim=||Action::LegendaryTrial{guest:5,state:4,claim:true,request:3};
        game.act(2,Place{x:x+100.,..at},None,claim(),4,false,&mut rng);
        game.act(2,Place{still:false,..at},None,claim(),5,false,&mut rng);
        assert_eq!(game.accounts[&key].legendary.titles(),0);
        game.act(2,at,None,claim(),6,false,&mut rng);game.act(2,at,None,claim(),7,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.regional_parts[0],g.legendary.titles()),(t.coins,t.materials,t.parts,1));
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="legendary_titles"&&v["titles"]==1));
    }
    #[test]
    fn solo_mastery_requires_actual_signature_counters_in_all_phases(){
        use crate::combat::{Attack,Tactic};
        let mut game=Fishery::default();let mut rng=SplitMix64(901);
        let t=crate::legendary::definition(5).unwrap();let b=crate::bosses::definition(1).unwrap();
        let(x,y)=crate::bosses::position(b);let at=Place{x,y,layer:1,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);let key=game.tokens[&1].clone();
        let gate=crate::legendary::Gate{license:true,prior:true,grounds:1,rank:t.rank,learned:1u32<<(t.skill-1)};
        let credit=crate::progression::Credit{species:t.secret,weight:t.weight,role:1,score:200,total:200,won:true,owner_won:true,discovery:false};
        {
            let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;g.master_quests.test_grant_permit(1);
            g.legendary.act(t,gate,1,false,&mut g.cash,&mut g.material,&mut g.regional_parts[0]).unwrap();
            g.legendary.credit(credit,0);g.legendary.credit(crate::progression::Credit{species:t.boss,..credit},gate.learned);
            g.legendary.act(t,gate,4,true,&mut g.cash,&mut g.material,&mut g.regional_parts[0]).unwrap();
            g.legendary.act(t,gate,5,false,&mut g.cash,&mut g.material,&mut g.regional_parts[0]).unwrap();
            assert!(g.legendary.credit_expedition(crate::progression::Credit{species:t.giant,..credit},None));
        }
        game.act(2,at,None,Action::Resume{token:None},0,false,&mut rng);
        game.accounts.get_mut(&game.tokens[&2]).unwrap().master_quests.test_grant_permit(1);
        for (attempt,joined) in [(1,true),(1801,false)]{
            game.act(1,at,None,Action::CastBoss{boss:1},attempt,false,&mut rng);
            assert_eq!(game.fights[&1].mastery_phases,Some(0));
            if joined{game.act(2,at,None,Action::Join{target:1},attempt+1,false,&mut rng);assert_ne!(game.role(2),0);game.leave(2);}
            for phase in 0..3u8{
                let f=game.fights.get_mut(&1).unwrap();assert_eq!(f.phase,phase);
                f.remaining=1;f.attack=Attack::DragonCrush;
                let m=&mut f.members[0];m.combat.select(Tactic::Brace);m.answer=Some((10,150));
                // Existing technique verification tests cover the applied-skill bit.
                m.applied_skills=gate.learned;
                game.resolve(1,attempt+10+u32::from(phase)*20,&mut rng);
                if phase<2{assert_eq!(game.fights[&1].mastery_phases,Some((1u8<<(phase+1))-1));}
            }
            assert_eq!(game.accounts[&key].legendary.state(t,gate),if joined{7}else{8});
        }
        game.disconnect(1);game.act(3,at,None,Action::Resume{token:Some(key.clone())},1900,false,&mut rng);
        assert_eq!(game.accounts[&key].legendary.state(t,gate),8);
    }
    #[test]
    fn inn_favor_uses_real_payout_progress_and_survives_reconnect(){
        use crate::tavern::FavorAction;
        let mut game=Fishery::default();let mut rng=SplitMix64(432);
        let d=crate::tavern::inn(3).unwrap();let(x,y)=crate::tavern::position(d);let at=Place{x,y,layer:d.layer,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;}
        let accept=||Action::InnFavor{inn:3,stage:0,revision:0,action:FavorAction::Accept,request:1};
        game.act(1,Place{x:x+100.,..at},None,accept(),1,false,&mut rng);
        assert_eq!(game.accounts[&key].tavern.favor_row(3),[0,7,0,0]);
        game.act(1,at,None,accept(),2,false,&mut rng);
        let i=&crate::harbor::islands()[0];let sea=Place{x:(i.cx as f32+i.edge as f32+9.5)*25.,y:(i.cy as f32+0.5)*25.,layer:1,still:true};
        for j in 0..2{
            let t=10+j*30;game.act(1,sea,None,Action::Cast,t,false,&mut rng);
            {let f=game.fixture_species(1,5);f.weight=300;f.remaining=1;f.attack=crate::combat::Attack::Steady;f.members[0].answer=Some((10,150));}
            game.resolve(1,t+20,&mut rng);
        }
        assert_eq!(game.accounts[&key].tavern.favor_row(3),[0,3,2,1]);
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key.clone())},80,false,&mut rng);
        game.act(2,at,None,Action::TavernBoard{inn:3,request:2},81,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="tavern_board"&&v["favor"]==json!([0,3,2,1])));
        let claim=||Action::InnFavor{inn:3,stage:0,revision:1,action:FavorAction::Claim,request:3};
        let before=(game.accounts[&key].cash,game.accounts[&key].material);
        game.act(2,at,None,claim(),82,false,&mut rng);game.act(2,at,None,claim(),83,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material),(before.0+35,before.1+1));assert_eq!(g.tavern.favor_row(3),[1,7,0,2]);
    }
    #[test]
    fn inn_chart_is_not_discovery_and_meals_are_revision_safe(){
        let mut game=Fishery::default();let mut rng=SplitMix64(431);
        let d=crate::tavern::inn(3).unwrap();let(x,y)=crate::tavern::position(d);let at=Place{x,y,layer:d.layer,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.progression.rank=2;g.cash=500;
            let (_,o)=crate::village::offer(4).unwrap();
            for w in 0..3{let v=g.village.prepare(1,o,true,w,w*6000,(300,85,crate::village::target(1,o,w)),0,0).unwrap();g.village.complete(1,o,w,&v);}
        }
        game.act(1,Place{x:x+100.,..at},None,Action::BuyChart{inn:3,request:1},12000,false,&mut rng);
        assert_eq!(game.accounts[&key].tavern.charts(),0);
        game.act(1,at,None,Action::BuyChart{inn:3,request:2},12001,false,&mut rng);
        game.act(1,at,None,Action::BuyChart{inn:3,request:2},12002,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.tavern.charts(),g.secret_grounds,g.field_seen),(440,1,0,0));
        game.act(1,at,None,Action::BuyInnMeal{inn:3,window:2,revision:99,request:3},12003,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,440);
        game.act(1,at,None,Action::BuyInnMeal{inn:3,window:2,revision:0,request:4},12004,false,&mut rng);
        game.act(1,at,None,Action::BuyInnMeal{inn:3,window:2,revision:1,request:5},12005,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!(g.cash,375);assert_eq!(g.supplies.snapshot().stock[4],2);assert!(g.tavern.served(1,12005));
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key)},12006,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="tavern_intel"&&v["charts"]==1));
    }
    #[test]
    fn association_membership_commissions_and_supply_exchange_are_server_owned(){
        let mut game=Fishery::default();let mut rng=SplitMix64(420);
        let i=&crate::harbor::islands()[0];let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);let key=game.tokens[&1].clone();
        game.act(1,shop,None,Action::JoinAssociation{region:1,request:1},1,false,&mut rng);
        assert!(!game.accounts[&key].association.member(1));
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.progression.rank=1;
            let (_,o)=crate::village::offer(4).unwrap();
            for w in 0..3{let d=g.village.prepare(1,o,true,w,w*6000,(300,85,crate::village::target(1,o,w)),0,0).unwrap();g.village.complete(1,o,w,&d);}
        }
        game.act(1,shop,None,Action::JoinAssociation{region:2,request:2},12000,false,&mut rng);
        assert!(!game.accounts[&key].association.member(2));
        game.act(1,shop,None,Action::JoinAssociation{region:1,request:3},12001,false,&mut rng);
        assert!(game.accounts[&key].association.member(1));
        let at=Place{x:(i.cx as f32+i.edge as f32+9.5)*25.,y:(i.cy as f32+0.5)*25.,layer:1,still:true};
        for j in 0..3{
            let t=12010+j*30;game.act(1,at,None,Action::Cast,t,false,&mut rng);
            {let f=game.fixture_species(1,5);f.weight=300;f.remaining=1;f.attack=crate::combat::Attack::Steady;f.members[0].answer=Some((10,150));}
            game.resolve(1,t+20,&mut rng);
        }
        assert_eq!(game.accounts[&key].association.rows(12100)[1],[1,0,0,3,0,0]);
        game.act(1,shop,None,Action::ClaimAssociation{region:1,kind:0,window:1,request:4},12110,false,&mut rng);
        game.act(1,shop,None,Action::ClaimAssociation{region:1,kind:0,window:1,request:4},12111,false,&mut rng);
        assert_eq!(game.accounts[&key].association.rows(12111)[1],[1,2,2,0,0,1]);
        game.act(1,shop,None,Action::ExchangeAssociation{region:1,pack:1,revision:99,request:5},12112,false,&mut rng);
        assert_eq!(game.accounts[&key].association.rows(12112)[1][2],2);
        game.act(1,shop,None,Action::ExchangeAssociation{region:1,pack:1,revision:0,request:6},12113,false,&mut rng);
        game.act(1,shop,None,Action::ExchangeAssociation{region:1,pack:1,revision:0,request:6},12114,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!(g.supplies.snapshot().stock[0],3);assert_eq!(g.association.rows(12114)[1],[1,2,0,0,0,1]);
        game.disconnect(1);game.act(2,shop,None,Action::Resume{token:Some(key)},12115,false,&mut rng);
        game.act(2,shop,None,Action::AssociationBoard{region:1,request:7},12116,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="association_board"&&v["request"]==7&&v["rows"][1]==json!([1,2,0,0,0,1])));
    }
    #[test]
    fn safety_preferences_apply_to_chat_invites_and_survive_reconnect(){
        let mut g=Fishery::default();let mut rng=SplitMix64(446);let at=dock();
        for id in 1..=3{g.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);let k=g.tokens[&id].clone();g.accounts.get_mut(&k).unwrap().first_fish=FirstFish::Complete;}
        let k=g.tokens[&2].clone();
        g.act(2,at,None,Action::SafetySet{revision:0,invites:false,local_chat:false,request:1},1,false,&mut rng);
        g.act(1,at,None,Action::PartyCreate{request:1},2,false,&mut rng);
        g.act(1,at,Some(at),Action::PartyInvite{party:1,revision:1,target:2,request:2},3,false,&mut rng);
        assert_eq!(g.parties.view(&k,None,None)["incoming"],Value::Null);
        g.act(1,at,Some(at),Action::DuelInvite{target:2,request:3},4,false,&mut rng);assert!(g.duels.current(2,4).is_none());
        g.act(1,at,Some(at),Action::TradeInvite{target:2,request:4},5,false,&mut rng);assert!(g.trades.current(2,5).is_none());
        g.act(1,at,None,Action::Cast,6,false,&mut rng);
        g.act(1,at,Some(at),Action::Invite{target:2},7,false,&mut rng);assert!(g.fights[&1].invites.is_empty());
        // Quiet mode is not immunity from an intentional public contest.
        let line=g.fights[&1].line;g.act(2,at,None,Action::JoinAccess{target:1,line,role:3},8,false,&mut rng);assert_eq!(g.role(2),3);g.leave(1);
        g.out.clear();
        g.chat(crate::chat::Submission{sender:1,name:"One".into(),channel:crate::chat::Channel::Local,party:None,request:1,text:"Hello".into(),nearby:vec![2,3]},10);
        assert!(!g.out.iter().any(|(id,v)|*id==2&&v["type"]=="chat_message"));
        assert!(g.out.iter().any(|(id,v)|*id==3&&v["type"]=="chat_message"));
        g.act(2,at,Some(at),Action::SafetyIgnore{revision:1,target:1,request:2,name:"One".into()},21,false,&mut rng);
        g.act(2,at,None,Action::SafetySet{revision:2,invites:true,local_chat:true,request:3},41,false,&mut rng);
        g.disconnect(2);g.act(9,at,None,Action::Resume{token:Some(k.clone())},42,false,&mut rng);
        assert!(g.ignored_pair(1,9));assert!(!g.permits_invite(1,9));assert!(!g.permits_invite(9,1));
        g.out.clear();g.act(9,at,None,Action::SafetyBoard{request:4},61,false,&mut rng);
        assert!(g.out.iter().any(|(id,v)|*id==9&&v["type"]=="safety_board"&&v["ignored"][0]["name"]=="One"));
        assert!(!g.out.iter().any(|(_,v)|v.to_string().contains(g.tokens[&1].as_str())));
        g.act(9,at,None,Action::SafetyUnignore{revision:3,slot:1,request:5},81,false,&mut rng);
        assert!(g.permits_invite(1,9));
    }
    #[test]
    fn helper_reservations_expire_and_decline_is_line_bound(){
        let mut g=Fishery::default();let mut rng=SplitMix64(447);let at=dock();
        for id in 1..=3{g.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);}
        g.act(1,at,None,Action::Cast,1,false,&mut rng);
        let line=g.fights[&1].line;g.act(1,at,Some(at),Action::Invite{target:2},2,false,&mut rng);
        assert_eq!(g.fights[&1].invites.get(&2),Some(&602));
        g.act(2,at,None,Action::DeclineHelper{owner:1,line:line+1},3,false,&mut rng);assert!(g.fights[&1].invites.contains_key(&2));
        g.act(3,at,None,Action::DeclineHelper{owner:1,line},4,false,&mut rng);assert!(g.fights[&1].invites.contains_key(&2));
        g.act(2,at,None,Action::DeclineHelper{owner:1,line},5,false,&mut rng);assert!(g.fights[&1].invites.is_empty());
        g.act(1,at,Some(at),Action::Invite{target:2},6,false,&mut rng);
        g.act(2,at,None,Action::InspectLine{target:1,request:1},606,false,&mut rng);
        assert!(g.out.iter().any(|(id,v)|*id==2&&v["type"]=="line_access"&&v["role"]==3&&v["reserved"]==0));
        g.act(2,at,None,Action::JoinAccess{target:1,line,role:2},607,false,&mut rng);assert_eq!(g.role(2),0);
        g.act(1,at,Some(at),Action::Invite{target:2},608,false,&mut rng);
        g.act(2,at,None,Action::JoinAccess{target:1,line,role:2},609,false,&mut rng);assert_eq!(g.role(2),2);
    }
    #[test]
    fn trades_require_dual_current_consent_and_settle_both_wallets_once(){
        let mut g=Fishery::default();let mut rng=SplitMix64(445);let at=dock();
        for id in 1..=3{
            g.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=g.tokens[&id].clone();let a=g.accounts.get_mut(&key).unwrap();
            a.first_fish=FirstFish::Complete;a.cash=100;a.material=10;a.bag_revision=7;
            a.bag=vec![(10000,2200,18),(100*id,10*id,id as u8)];
        }
        let keys=[g.tokens[&1].clone(),g.tokens[&2].clone()];
        g.act(1,at,Some(Place{x:at.x+41.,..at}),Action::TradeInvite{target:2,request:1},0,false,&mut rng);
        assert!(g.trades.current(1,0).is_none());
        g.act(1,at,Some(at),Action::TradeInvite{target:2,request:2},100,false,&mut rng);
        let trade=g.trades.current(1,100).unwrap().id;
        g.act(1,at,Some(at),Action::TradeAnswer{target:2,trade,revision:1,accept:true,request:3},120,false,&mut rng);
        assert!(!g.trades.current(1,120).unwrap().accepted);
        g.act(2,at,Some(at),Action::TradeAnswer{target:1,trade,revision:1,accept:true,request:1},121,false,&mut rng);
        let offer=|target,revision,coins,materials,index,request|Action::TradeOffer{target,trade,revision,coins,materials,fish:Some(crate::trade::Selection{revision:7,index}),request};
        g.act(1,at,Some(at),offer(2,2,10,2,1,4),140,false,&mut rng);assert_eq!(g.trades.current(1,140).unwrap().revision,2);
        g.act(1,at,Some(at),offer(2,2,10,2,0,5),160,false,&mut rng);
        g.act(2,at,Some(at),offer(1,3,30,3,0,2),161,false,&mut rng);
        g.act(1,at,Some(at),Action::TradeConfirm{target:2,trade,revision:4,request:6},180,false,&mut rng);
        assert_eq!(g.accounts[&keys[0]].cash,100);
        g.act(2,at,Some(at),offer(1,4,20,3,0,3),181,false,&mut rng);
        assert_eq!(g.trades.current(1,181).unwrap().confirmed,[false;2]);
        g.act(1,at,Some(at),Action::TradeConfirm{target:2,trade,revision:4,request:7},200,false,&mut rng);
        assert_eq!(g.trades.current(1,200).unwrap().confirmed,[false;2]);
        g.act(1,at,Some(at),Action::TradeConfirm{target:2,trade,revision:5,request:8},220,false,&mut rng);
        g.act(2,at,Some(at),Action::TradeConfirm{target:1,trade,revision:5,request:4},221,false,&mut rng);
        assert!(g.trades.current(1,221).is_none());
        let a=&g.accounts[&keys[0]];let b=&g.accounts[&keys[1]];
        assert_eq!((a.cash,b.cash,a.material,b.material,a.bag_revision,b.bag_revision),(110,90,11,9,8,8));
        assert_eq!(a.bag,vec![(10000,2200,18),(200,20,2)]);assert_eq!(b.bag,vec![(10000,2200,18),(100,10,1)]);
        assert_eq!((a.progression.xp,b.progression.xp),(0,0));assert_eq!((a.species_seen,b.species_seen),(0,0));
        g.act(2,at,Some(at),Action::TradeConfirm{target:1,trade,revision:5,request:5},241,false,&mut rng);
        assert_eq!(g.accounts[&keys[0]].cash,110);
        g.act(1,at,Some(at),Action::TradeInvite{target:2,request:9},300,false,&mut rng);
        let trade=g.trades.current(1,300).unwrap().id;
        g.act(2,at,Some(at),Action::TradeAnswer{target:1,trade,revision:1,accept:true,request:6},301,false,&mut rng);
        g.act(1,at,Some(at),Action::TradeOffer{target:2,trade,revision:2,coins:10,materials:0,fish:Some(crate::trade::Selection{revision:8,index:0}),request:10},320,false,&mut rng);
        g.act(1,at,Some(at),Action::TradeConfirm{target:2,trade,revision:3,request:11},340,false,&mut rng);
        g.accounts.get_mut(&keys[0]).unwrap().bag_revision=9;
        g.act(2,at,Some(at),Action::TradeConfirm{target:1,trade,revision:3,request:7},341,false,&mut rng);
        assert!(g.trades.current(1,341).is_none());assert_eq!(g.accounts[&keys[0]].cash,110);
        g.act(1,at,Some(at),Action::TradeInvite{target:2,request:12},400,false,&mut rng);
        assert!(g.trades.current(2,400).is_some());g.disconnect(1);
        assert!(g.trades.current(2,400).is_none());
        g.act(9,at,None,Action::Resume{token:Some(keys[0].clone())},401,false,&mut rng);
        g.act(9,at,Some(at),Action::TradeInvite{target:2,request:13},402,false,&mut rng);
        assert!(g.trades.current(9,402).is_none());assert_eq!(g.accounts[&keys[0]].cash,110);
    }
    #[test]
    fn crew_contract_charter_signatures_phases_and_claims_are_authoritative(){
        let mut game=Fishery::default();let mut rng=SplitMix64(444);
        let b=crate::bosses::definition(1).unwrap();let(x,y)=crate::bosses::position(b);
        let at=Place{x,y,layer:1,still:true};
        for id in 1..=3{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();let g=game.accounts.get_mut(&key).unwrap();
            g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;g.master_quests.test_grant_permit(1);
        }
        let a=game.tokens[&1].clone();let helper=game.tokens[&2].clone();let stranger=game.tokens[&3].clone();
        game.act(1,at,None,Action::PartyCreate{request:1},1,false,&mut rng);
        game.act(1,at,Some(at),Action::PartyInvite{party:1,revision:1,target:2,request:2},2,false,&mut rng);
        game.act(2,at,None,Action::PartyAnswer{party:1,nonce:1,accept:true,request:3},3,false,&mut rng);
        game.act(2,at,None,Action::ContractPublish{party:1,revision:2,previous:0,contract:1,request:1},20,false,&mut rng);
        assert!(game.live_charter(&a).is_none());
        game.act(1,at,None,Action::ContractPublish{party:1,revision:2,previous:0,contract:1,request:2},21,false,&mut rng);
        let c=game.live_charter(&a).unwrap();assert_eq!(c.contract,1);
        assert!(game.contract_start(&a,18).is_none());
        game.act(2,at,None,Action::ContractSign{party:1,revision:2,nonce:c.nonce+1,accept:true,request:3},40,false,&mut rng);
        assert!(game.contract_start(&a,18).is_none());
        game.act(2,at,None,Action::ContractSign{party:1,revision:2,nonce:c.nonce,accept:true,request:4},60,false,&mut rng);
        assert!(game.contract_start(&a,18).is_some());assert!(game.contract_start(&stranger,18).is_none());
        game.act(1,at,None,Action::CastAccess{mode:Access::Private,boss:Some(1),species:None,window:None},61,false,&mut rng);
        let line=game.fights[&1].line;assert!(game.fights[&1].contract.is_some());
        game.act(2,at,None,Action::JoinAccess{target:1,line,role:2},62,false,&mut rng);
        assert_eq!(game.role(2),2);
        for phase in 0..3{
            let (round,start)={let f=game.fights.get_mut(&1).unwrap();assert_eq!(f.phase,phase);
                f.remaining=1;f.kind=0;f.seed=2;f.attack=crate::combat::Attack::Steady;
                (f.round,f.start)};
            for id in [1,2]{game.act(id,at,None,Action::Check{round,log:vec![[10,0]]},start+10,false,&mut rng);}
            if phase<2{assert!(game.fights[&1].members.iter().all(|m|m.contract_phases==(1u8<<(phase+1))-1));}
        }
        assert_eq!(game.accounts[&a].contracts.masks(),[1,0]);assert_eq!(game.accounts[&helper].contracts.masks(),[1,0]);assert_eq!(game.accounts[&stranger].contracts.masks(),[0,0]);
        assert_eq!(game.out.iter().filter(|(_,v)|v["type"]=="contract_earned").count(),2);
        game.act(1,at,None,Action::PartyManage{party:1,revision:2,operation:crate::party::Manage::Disband,seat:None,request:5},200,false,&mut rng);
        assert!(game.live_charter(&a).is_none());
        game.disconnect(2);game.act(9,at,None,Action::Resume{token:Some(helper.clone())},201,false,&mut rng);
        let before=(game.accounts[&helper].cash,game.accounts[&helper].material);
        game.act(9,at,None,Action::ContractClaim{contract:1,request:6},202,false,&mut rng);
        game.act(9,at,None,Action::ContractClaim{contract:1,request:7},222,false,&mut rng);
        assert_eq!((game.accounts[&helper].cash,game.accounts[&helper].material),(before.0+120,before.1+3));
        assert_eq!(game.accounts[&helper].contracts.masks(),[0,1]);
        assert!(game.out.iter().any(|(id,v)|*id==9&&v["type"]=="contract_board"&&v["party"]==0&&v["masks"]==json!([0,1])));
        assert!(!game.out.iter().any(|(_,v)|v["type"]=="contract_board"&&v.to_string().contains(&helper)));
    }
    #[test]
    fn crew_combos_require_armed_verified_allies_and_report_only_to_the_crew(){
        let mut game=Fishery::default();let mut rng=SplitMix64(443);let at=dock();
        for id in 1..=4{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();let g=game.accounts.get_mut(&key).unwrap();
            g.first_fish=FirstFish::Complete;
            let skill=if id==2||id==3{3}else{1};
            g.master_quests.test_complete(skill);let learned=g.learned_skills();g.skill_loadout.equip(0,skill,learned).unwrap();
        }
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        for id in [2,3]{
            game.act(1,at,Some(at),Action::Invite{target:id},2,false,&mut rng);
            game.act(id,at,None,Action::Join{target:1},3,false,&mut rng);
        }
        game.act(4,at,None,Action::Join{target:1},4,false,&mut rng);
        {let f=game.fixture_species(1,1);f.remaining=100;f.phase_max=100;f.combat=None;f.kind=0;f.seed=2;}
        let (round,start)=(game.fights[&1].round,game.fights[&1].start);
        game.out.clear();
        for(id,skill)in [(1,1),(2,3),(3,3),(4,1)]{
            game.act(id,at,None,Action::UseSkill{round,skill},start-1,false,&mut rng);
        }
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="crew_plan"&&v["plans"]==json!([[1,1],[2,3],[3,3]])));
        assert!(!game.out.iter().any(|(id,v)|*id==4&&v["type"]=="crew_plan"));
        for id in 1..=4{game.act(id,at,None,Action::Check{round,log:vec![[10,0]]},start+10,false,&mut rng);}
        let f=&game.fights[&1];assert!(f.round>round);assert_eq!(f.remaining,95);
        let results=game.out.iter().filter(|(_,v)|v["type"]=="crew_result").collect::<Vec<_>>();
        assert_eq!(results.len(),3);assert!(results.iter().all(|(id,v)|*id!=4&&v["combo"]==3&&v["helper"]==2));
        assert!(f.members.iter().all(|m|m.skills.armed==0));
        let round=f.round;let start=f.start;
        {let f=game.fights.get_mut(&1).unwrap();f.kind=0;f.seed=2;}
        game.out.clear();
        for id in 1..=4{game.act(id,at,None,Action::Check{round,log:vec![[10,0]]},start+10,false,&mut rng);}
        assert!(!game.out.iter().any(|(_,v)|v["type"]=="crew_result"));
    }
    #[test]
    fn ranking_actions_solo_credit_and_crew_identity_are_authoritative(){
        use crate::ranking::Category;
        let mut game=Fishery::default();let mut rng=SplitMix64(442);let at=dock();
        for id in 1..=3{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();game.accounts.get_mut(&key).unwrap().first_fish=FirstFish::Complete;
        }
        let key=game.tokens[&1].clone();
        game.act(1,at,None,Action::RankingEnroll{season:0,category:Category::Biggest,request:1,name:"Fisher One".into()},1,false,&mut rng);
        game.act(1,at,None,Action::Cast,2,false,&mut rng);
        {let f=game.fixture_species(1,1);assert!(f.ranking.is_some());f.weight=200;f.remaining=1;f.combat=None;f.kind=0;f.seed=2;}
        let (round,start)=(game.fights[&1].round,game.fights[&1].start);
        game.act(1,at,None,Action::Check{round,log:vec![[10,0]]},start+10,false,&mut rng);
        assert_eq!(game.accounts[&key].ranking_career.row(),[1,200,0,0]);
        assert_eq!(game.rankings.board(&key,Category::Weight,30).own.unwrap().score,200);
        game.act(1,at,None,Action::PartyCreate{request:1},30,false,&mut rng);
        game.act(1,at,Some(at),Action::PartyInvite{party:1,revision:1,target:2,request:2},31,false,&mut rng);
        game.act(2,at,None,Action::PartyAnswer{party:1,nonce:1,accept:true,request:3},32,false,&mut rng);
        game.act(2,at,None,Action::RankingEnroll{season:0,category:Category::Crew,request:1,name:"Fisher Two".into()},33,false,&mut rng);
        assert_eq!(game.rankings.board(&key,Category::Crew,33).enrolled,0);
        game.act(1,at,None,Action::RankingEnroll{season:0,category:Category::Crew,request:2,name:"Fisher One".into()},34,false,&mut rng);
        assert_eq!(game.rankings.board(&key,Category::Crew,34).enrolled,1);
        game.act(1,at,None,Action::RankingBoard{category:Category::Crew,request:99},35,false,&mut rng);
        assert!(!game.out.iter().any(|(id,v)|*id==1&&v["type"]=="ranking_board"&&v["request"]==99));
        game.act(1,at,None,Action::CastAccess{mode:Access::Private,boss:None,species:None,window:None},40,false,&mut rng);
        let line=game.fights[&1].line;
        game.act(2,at,None,Action::JoinAccess{target:1,line,role:2},41,false,&mut rng);
        {let f=game.fixture_species(1,1);assert!(!f.ranking.unwrap().solo);assert_eq!(f.members.len(),2);
            f.weight=200;f.combat=None;f.remaining=1;f.kind=0;f.seed=2;}
        let (round,start)=(game.fights[&1].round,game.fights[&1].start);
        game.act(1,at,None,Action::Check{round,log:vec![[10,0]]},start+10,false,&mut rng);
        game.act(2,at,None,Action::Check{round,log:vec![[10,0]]},start+10,false,&mut rng);
        assert_eq!(game.accounts[&key].ranking_career.row(),[1,200,1,0]);
        assert_eq!(game.accounts[&game.tokens[&2]].ranking_career.crew,1);
        assert_eq!(game.rankings.board(&key,Category::Crew,70).own.unwrap().score,200);
        game.disconnect(1);game.act(9,at,None,Action::Resume{token:Some(key.clone())},80,false,&mut rng);
        assert_eq!(game.rankings.team_status(&key,game.parties.identity(&key),80),1);
        game.act(9,at,None,Action::PartyManage{party:1,revision:2,operation:crate::party::Manage::Transfer,seat:Some(2),request:4},81,false,&mut rng);
        assert_eq!(game.rankings.team_status(&key,game.parties.identity(&key),81),2);
        game.act(9,at,None,Action::RankingBoard{category:Category::Crew,request:3},82,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==9&&v["type"]=="ranking_board"&&v["team_status"]==2&&v["career"]==json!([1,200,1,0])));
        assert!(!game.out.iter().any(|(_,v)|v["type"]=="ranking_board"&&v.to_string().contains(&key)));
        assert_eq!(game.rankings.board(&key,Category::Crew,crate::ranking::SEASON_TICKS).enrolled,0);
        assert_eq!(game.accounts[&key].ranking_career.row(),[1,200,1,0]);
        let action:Action=serde_json::from_value(json!({"op":"ranking_enroll","season":0,"category":"biggest","request":1,"name":"Fake Champion"})).unwrap();
        assert!(matches!(action,Action::RankingEnroll{name,..} if name.is_empty()));
    }
    // Three consecutive tournament formats, using unmodified random catches
    // and real verifier logs. Set only the entry prerequisites, not scores.
    #[test]
    fn tournament_rotation_podiums_and_season_circuit_use_actual_solo_settlements(){
        use crate::tournament::{self,Format};
        use crate::ranking::{self,Category};
        let mut game=Fishery::default();let mut rng=SplitMix64(20261210);
        let at=dock();
        for id in 1..=4{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();
            let g=game.accounts.get_mut(&key).unwrap();
            g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;
            g.association.join(0,true,3).unwrap();
            game.act(id,at,None,Action::RankingEnroll{season:0,category:Category::Circuit,request:1,name:format!("Angler {id}")},1,false,&mut rng);
        }
        let keys:Vec<_>=(1..=4).map(|id|game.tokens[&id].clone()).collect();
        let mut points=[0u32;4];
        let mut podiums=[0u8;4];
        for window in 0..3u32{
            let base=window*tournament::CYCLE;
            let format=tournament::schedule(0,base).2;
            assert_eq!(format,[Format::Biggest,Format::Harvest,Format::Precision][window as usize]);
            for id in 1..=4{
                game.act(id,at,None,Action::TournamentEntry{region:0,window,claim:false,request:2},base+2,false,&mut rng);
                game.act(id,at,None,Action::TournamentEntry{region:0,window,claim:false,request:3},base+3,false,&mut rng);
            }
            assert_eq!(game.tournaments.board(&keys[0],0,base+3).entrants,4);
            let mut tick=base+tournament::ENROLL_END;
            let mut expected=[0u32;4];let mut reached=[0u32;4];
            for id in 1..=4{
                let slot=(id-1) as usize;
                let count=if id==4{2}else{3};
                let mut weights=Vec::new();let mut quality=Vec::new();
                for _ in 0..60{
                    if weights.len()==count{break;}
                    let (w,_,species)=acceptance_solo_catch(&mut game,id,at,Action::Cast,0,&mut tick,&mut rng);
                    assert!((1..=4).contains(&species));
                    if w<50{continue;}
                    weights.push(w);
                    // Recompute the actual accepted average from the fight
                    // messages, not from the tournament's stored score.
                    let checks:Vec<_>=game.out.iter().filter(|(who,v)|*who==id&&v["type"]=="fight").map(|(_,v)|{
                        let kind=v["kind"].as_u64().unwrap() as u8;
                        let seed=v["seed"].as_u64().unwrap() as u16;
                        let log=acceptance_log(kind,seed);
                        u32::from(verify(kind,seed,&log,u32::from(log.last().unwrap()[0])).unwrap().1)
                    }).collect();
                    assert!(!checks.is_empty());
                    quality.push(checks.iter().sum::<u32>()/checks.len() as u32);
                }
                assert_eq!(weights.len(),count);
                reached[slot]=tick-1;
                expected[slot]=match format{
                    Format::Biggest=>*weights.iter().max().unwrap(),
                    Format::Harvest=>weights.iter().sum(),
                    Format::Precision=>quality.iter().sum(),
                };
                let row=game.tournaments.board(&keys[slot],0,tick).personal.unwrap();
                assert_eq!((row.score,usize::from(row.catches)),(expected[slot],count));
                assert!(tick<base+tournament::FISH_END);
            }
            // A late cast that finishes during the prize period must not
            // increase the score or qualifying catch count.
            tick=base+tournament::FISH_END-1;
            acceptance_solo_catch(&mut game,1,at,Action::Cast,0,&mut tick,&mut rng);
            let board=game.tournaments.board(&keys[0],0,tick);
            assert_eq!(board.qualified,3);
            assert_eq!(board.personal.unwrap().catches,3);
            let mut order=[0usize,1,2];
            order.sort_by_key(|&i|(std::cmp::Reverse(expected[i]),reached[i],i));
            assert_eq!(board.leaders.iter().map(|s|s.entrant).collect::<Vec<_>>(),order.iter().map(|i|(*i+1) as u8).collect::<Vec<_>>());
            for (rank,slot) in order.into_iter().enumerate(){
                let id=slot as u32+1;let g=&game.accounts[&keys[slot]];
                let before=(g.cash,g.material);
                let prize=tournament::PRIZES[rank];
                for request in 4..=5{
                    game.act(id,at,None,Action::TournamentEntry{region:0,window,claim:true,request},tick,false,&mut rng);
                }
                let g=&game.accounts[&keys[slot]];
                assert_eq!((g.cash,g.material),(before.0+prize.0,before.1+prize.1));
                assert!(game.tournaments.board(&keys[slot],0,tick).personal.unwrap().claimed);
                points[slot]+=3-rank as u32;podiums[slot]+=1;
            }
            let before=(game.accounts[&keys[3]].cash,game.accounts[&keys[3]].material);
            game.act(4,at,None,Action::TournamentEntry{region:0,window,claim:true,request:6},tick,false,&mut rng);
            assert_eq!((game.accounts[&keys[3]].cash,game.accounts[&keys[3]].material),before);
            for (i,key) in keys.iter().enumerate(){
                let row=game.rankings.board(key,Category::Circuit,tick).own.unwrap();
                assert_eq!((row.score,row.count),(points[i],podiums[i]));
                assert_eq!(game.accounts[key].ranking_career.podiums,u32::from(podiums[i]));
            }
            assert_eq!(game.tournaments.board(&keys[0],0,base+tournament::CYCLE).entrants,0);
        }
        game.disconnect(1);
        game.act(9,at,None,Action::Resume{token:Some(keys[0].clone())},90000,false,&mut rng);
        assert_eq!(game.accounts[&keys[0]].ranking_career.podiums,3);
        assert_eq!(game.rankings.board(&keys[0],Category::Circuit,90000).own.unwrap().score,points[0]);
        let next=ranking::SEASON_TICKS;
        assert_eq!(game.rankings.board(&keys[0],Category::Circuit,next).enrolled,0);
        game.act(9,at,None,Action::RankingEnroll{season:1,category:Category::Circuit,request:7,name:"Next Season".into()},next,false,&mut rng);
        assert_eq!(game.rankings.board(&keys[0],Category::Circuit,next).own.unwrap().score,0);
        assert_eq!(game.accounts[&keys[0]].ranking_career.podiums,3);
    }
    #[test]
    fn tournament_market_and_cast_qualification_survive_reconnect(){
        let mut game=Fishery::default();let mut rng=SplitMix64(441);
        let shop=Place{x:9712.5,y:7637.5,layer:0,still:true};let at=dock();
        assert!(shop.shop());assert!(at.dock());
        for id in 1..=3{
            game.act(id,shop,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();let g=game.accounts.get_mut(&key).unwrap();
            g.first_fish=FirstFish::Complete;g.association.join(0,true,3).unwrap();
            game.act(id,shop,None,Action::TournamentEntry{region:0,window:0,claim:false,request:1},1,false,&mut rng);
        }
        let key=game.tokens[&1].clone();assert_eq!(game.tournaments.board(&key,0,1).entrants,3);
        game.act(1,shop,None,Action::RankingEnroll{season:0,category:crate::ranking::Category::Circuit,request:1,name:"Champion".into()},2,false,&mut rng);
        game.act(1,at,None,Action::Cast,5999,false,&mut rng);
        assert!(game.fights[&1].tournament.is_none());game.leave(1);
        for id in 1..=3{
            for n in 0..3{
                let t=6100+id*1000+n*100;
                game.act(id,at,None,Action::Cast,t,false,&mut rng);
                // Use a deterministic qualifying fish fixture while retaining
                // the actual cast-time tournament ticket and live verifier.
                let f=game.fixture_species(id,1);assert!(f.tournament.is_some());
                f.weight=200-id*10;f.remaining=1;f.combat=None;f.kind=0;f.seed=2;
                let round=f.round;let start=f.start;
                game.act(id,at,None,Action::Check{round,log:vec![[10,0]]},start+10,false,&mut rng);
                assert_eq!(game.role(id),0);
            }
        }
        assert_eq!(game.tournaments.board(&key,0,10000).personal.unwrap().rank,1);
        game.act(1,at,None,Action::Cast,11000,false,&mut rng);assert!(game.fights[&1].tournament.is_some());
        game.act(2,at,None,Action::Join{target:1},11001,false,&mut rng);
        assert!(game.fights[&1].tournament.is_none());game.leave(1);
        game.disconnect(1);game.act(9,shop,None,Action::Resume{token:Some(key.clone())},24000,false,&mut rng);
        assert_eq!(game.tournaments.board(&key,0,24000).personal.unwrap().catches,3);
        let before=(game.accounts[&key].cash,game.accounts[&key].material);
        for request in 2..4{game.act(9,shop,None,Action::TournamentEntry{region:0,window:0,claim:true,request},24001,false,&mut rng);}
        assert_eq!((game.accounts[&key].cash,game.accounts[&key].material),(before.0+120,before.1+4));
        assert!(game.tournaments.board(&key,0,24002).personal.unwrap().claimed);
        assert_eq!(game.accounts[&key].ranking_career.podiums,1);
        let circuit=game.rankings.board(&key,crate::ranking::Category::Circuit,24002).own.unwrap();
        assert_eq!((circuit.score,circuit.count,circuit.rank),(3,1,1));
    }
    #[test]
    fn festival_reward_and_merchant_pack_are_region_and_revision_safe(){
        let mut game=Fishery::default();let mut rng=SplitMix64(434);
        let i=&crate::harbor::islands()[0];let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);let key=game.tokens[&1].clone();
        let join=||Action::FestivalActivity{region:1,window:0,claim:false,request:1};
        game.act(1,shop,None,join(),1,false,&mut rng);assert_eq!(game.accounts[&key].festivals.row(1,1)[0],0);
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.progression.rank=2;g.cash=500;
            let (_,o)=crate::village::offer(4).unwrap();
            for w in 0..3{let d=g.village.prepare(1,o,true,w,w*6000,(300,85,crate::village::target(1,o,w)),0,0).unwrap();g.village.complete(1,o,w,&d);}
        }
        game.act(1,shop,None,Action::FestivalActivity{region:2,window:0,claim:false,request:2},2,false,&mut rng);
        assert_eq!(game.accounts[&key].festivals.row(2,2)[0],0);
        game.act(1,shop,None,join(),3,false,&mut rng);
        let e=crate::progression::Credit{species:6,weight:1000,role:1,score:150,total:150,won:true,owner_won:true,discovery:false};
        {let g=game.accounts.get_mut(&key).unwrap();g.festivals.credit(e,0,4);g.festivals.credit(e,1,5);}
        assert_eq!(game.accounts[&key].festivals.row(1,5),[2,2000,0,0]);
        let deal=|revision|Action::FestivalDeal{region:1,window:0,revision,request:3};
        game.act(1,shop,None,deal(99),6,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,500);assert_eq!(game.accounts[&key].festivals.row(1,6)[2],0);
        game.act(1,shop,None,deal(0),7,false,&mut rng);game.act(1,shop,None,deal(1),8,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.supplies.snapshot().stock[1]),(455,2));assert_eq!(g.festivals.row(1,8)[2],1);
        game.disconnect(1);game.act(2,shop,None,Action::Resume{token:Some(key.clone())},9,false,&mut rng);
        game.act(2,shop,None,Action::FestivalBoard{region:1,request:4},10,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="festival_board"&&v["row"]==json!([2,2000,1,0])));
        let claim=||Action::FestivalActivity{region:1,window:0,claim:true,request:5};
        game.act(2,Place{still:false,..shop},None,claim(),13200,false,&mut rng);
        assert_eq!(game.accounts[&key].festivals.row(1,13200)[0],2);
        game.act(2,shop,None,claim(),13201,false,&mut rng);game.act(2,shop,None,claim(),13202,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material),(520,2));assert_eq!(g.festivals.row(1,13202),[3,2000,1,1]);
    }
    #[test]
    fn duel_consent_verified_checks_and_isolated_settlement(){
        let mut g=Fishery::default();let mut rng=SplitMix64(440);let at=dock();
        for id in 1..=3{g.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);}
        for id in 1..=3{let key=g.tokens[&id].clone();g.accounts.get_mut(&key).unwrap().first_fish=FirstFish::Complete;}
        let invite=|target|Action::DuelInvite{target,request:1};
        let answer=|target,nonce,accept|Action::DuelAnswer{target,nonce,accept,request:2};
        g.act(1,at,Some(Place{x:at.x+41.,..at}),invite(2),0,false,&mut rng);
        assert!(g.duels.current(1,0).is_none());
        g.act(1,at,Some(at),invite(2),100,false,&mut rng);
        let o=g.duels.current(2,100).unwrap();
        g.act(1,at,Some(at),answer(2,o.nonce,true),101,false,&mut rng);assert!(g.fights.is_empty());
        g.act(3,at,Some(at),answer(1,o.nonce,true),102,false,&mut rng);assert!(g.fights.is_empty());
        g.act(2,at,Some(at),answer(1,o.nonce,true),103,false,&mut rng);
        assert_eq!((g.role(1),g.role(2)),(1,3));assert!(g.fights[&1].duel);
        assert_fight_indexes(&g);
        let line=g.fights[&1].line;
        g.act(3,at,None,Action::JoinAccess{target:1,line,role:3},104,false,&mut rng);assert_eq!(g.role(3),0);
        g.act(1,at,Some(at),Action::Invite{target:3},105,false,&mut rng);assert!(g.fights[&1].invites.is_empty());
        let mut kinds=vec![];
        // Use real live check submissions throughout, with deterministic seeds
        // and the same published solutions used by the cross-language vectors.
        {let f=g.fights.get_mut(&1).unwrap();f.seed=2;kinds.push(f.kind);}
        let round=g.fights[&1].round;let start=g.fights[&1].start;
        g.act(1,at,None,Action::Check{round,log:vec![[10,0]]},start+10,false,&mut rng);
        g.act(1,at,None,Action::Check{round,log:vec![[11,0]]},start+11,false,&mut rng);
        assert_eq!(g.fights[&1].members[0].answer,Some((10,150)));
        g.act(2,at,None,Action::Check{round,log:vec![[11,0]]},start+11,false,&mut rng);
        assert_eq!(g.fights[&1].members[0].score,150);assert_eq!(g.fights[&1].members[1].score,132);
        let vectors:Vec<(u8,u16,Vec<[u16;2]>,u32,u16)>=serde_json::from_str(include_str!("../../../tools/check-vectors.json")).unwrap();
        for (kind,a,b) in [
            (2,vec![[26,0],[27,0],[28,0]],vec![[30,0],[31,0],[32,0]]),
            (3,vectors.iter().find(|v|v.0==3&&v.1==0&&v.4==145).unwrap().2.clone(),vectors.iter().find(|v|v.0==3&&v.1==0&&v.4==132).unwrap().2.clone()),
            (4,vectors.iter().find(|v|v.0==4&&v.1==0&&v.4==150).unwrap().2.clone(),vectors.iter().find(|v|v.0==4&&v.1==0&&v.4==102).unwrap().2.clone()),
        ]{
            let (round,start)={let f=g.fights.get_mut(&1).unwrap();assert_eq!(f.kind,kind);kinds.push(f.kind);f.seed=0;(f.round,f.start)};
            let mut submissions=[(1,a),(2,b)];submissions.sort_by_key(|(_,log)|log.last().unwrap()[0]);
            for (id,log) in submissions{
                let elapsed=u32::from(log.last().unwrap()[0]);
                assert!(verify_live(kind,0,&log,elapsed).is_some());
                g.act(id,at,None,Action::Check{round,log},start+elapsed,false,&mut rng);
            }
        }
        assert_eq!(kinds,vec![0,2,3,4]);assert!(g.fights.is_empty());assert_eq!((g.role(1),g.role(2)),(0,0));
        assert_fight_indexes(&g);
        for id in [1,2]{let a=&g.accounts[&g.tokens[&id]];assert!(a.bag.is_empty());assert_eq!((a.cash,a.material,a.progression.xp,a.progression.catches),(0,0,0,0));}
        assert_eq!(g.accounts[&g.tokens[&1]].duel.row(),[1,0,0,0,1303]);
        assert_eq!(g.accounts[&g.tokens[&2]].duel.row(),[0,1,0,0,1303]);
        assert!(!g.out.iter().any(|(_,v)|v["type"]=="payout"));
        assert!(g.out.iter().any(|(id,v)|*id==1&&v["type"]=="duel_result"&&v["score"]==581&&v["opponent_score"]==500&&v["outcome"]=="win"));
        let key=g.tokens[&1].clone();g.disconnect(1);g.act(9,at,None,Action::Resume{token:Some(key.clone())},1300,false,&mut rng);
        g.act(9,at,None,Action::DuelBoard{request:3},1300,false,&mut rng);
        assert!(g.out.iter().any(|(id,v)|*id==9&&v["type"]=="duel_board"&&v["record"]==json!([1,0,0,0,1303])));
        g.act(9,at,Some(at),invite(2),1400,false,&mut rng);let o=g.duels.current(2,1400).unwrap();
        g.act(2,at,Some(at),answer(9,o.nonce,true),1401,false,&mut rng);
        g.disconnect(2);assert!(g.fights.is_empty());assert_eq!(g.role(9),0);assert_eq!(g.accounts[&key].duel.row(),[1,0,0,1,2601]);
        assert_fight_indexes(&g);
        assert!(g.out.iter().any(|(id,v)|*id==9&&v["type"]=="duel_result"&&v["outcome"]=="incomplete"));
    }
    #[test]
    fn chat_routes_only_authoritative_recipients_and_keeps_account_rate_on_resume(){
        use crate::chat::{Channel,Submission};
        let mut g=Fishery::default();let mut rng=SplitMix64(439);let at=dock();
        for id in 1..=4{g.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);}
        let submit=|sender,channel,party,request,nearby:Vec<u32>|Submission{sender,name:format!("Angler{sender}"),channel,party,request,text:"Gone fishing 🎣".into(),nearby};
        g.out.clear();
        g.chat(submit(1,Channel::Local,None,1,vec![2,2,3,99]),0);
        let delivered=g.out.iter().filter(|(_,v)|v["type"]=="chat_message").map(|(id,_)|*id).collect::<Vec<_>>();
        assert_eq!(delivered,vec![2,3,1]);assert_eq!(g.out.last().unwrap().1["delivered"],2);
        assert_eq!(g.out.last().unwrap().1["name"],"Angler1");
        assert!(!g.out.iter().any(|(_,v)|v.to_string().contains(&g.tokens[&1])));
        g.chat(submit(1,Channel::Local,None,2,vec![2]),1);
        assert_eq!(g.out.last().unwrap().1["type"],"chat_result");
        g.act(1,at,None,Action::PartyCreate{request:1},2,false,&mut rng);
        g.act(1,at,Some(at),Action::PartyInvite{party:1,revision:1,target:2,request:2},3,false,&mut rng);
        g.act(2,at,None,Action::PartyAnswer{party:1,nonce:1,accept:true,request:3},4,false,&mut rng);
        g.out.clear();g.chat(submit(1,Channel::Party,Some(1),3,vec![3,4]),40);
        assert_eq!(g.out.iter().map(|(id,_)|*id).collect::<Vec<_>>(),vec![2,1]);
        assert_eq!(g.out[0].1["party"],1);assert_eq!(g.out[0].1["request"],Value::Null);
        g.chat(submit(3,Channel::Party,Some(1),4,vec![]),41);
        assert_eq!(g.out.last().unwrap().1["type"],"chat_result");
        let key=g.tokens[&1].clone();g.disconnect(1);g.act(9,at,None,Action::Resume{token:Some(key)},42,false,&mut rng);
        g.out.clear();g.chat(submit(9,Channel::Party,Some(1),5,vec![]),79);
        assert_eq!(g.out.last().unwrap().1["type"],"chat_result");
        g.chat(submit(9,Channel::Party,Some(1),6,vec![]),80);
        assert_eq!(g.out.last().unwrap().1["delivered"],1);
        g.act(9,at,None,Action::PartyManage{party:1,revision:2,operation:crate::party::Manage::Disband,seat:None,request:7},81,false,&mut rng);
        g.out.clear();g.chat(submit(9,Channel::Party,Some(1),8,vec![]),120);
        assert_eq!(g.out.len(),1);assert_eq!(g.out[0].1["type"],"chat_result");
        g.chat(submit(999,Channel::Local,None,9,vec![2]),121);assert!(!g.tokens.contains_key(&999));
    }
    #[test]
    fn access_modes_preserve_roles_and_check_live_party_and_line_identity(){
        let mut game=Fishery::default();let mut rng=SplitMix64(437);let at=dock();
        for id in 1..=5{game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);}
        game.act(1,at,None,Action::PartyCreate{request:1},1,false,&mut rng);
        game.act(1,at,Some(at),Action::PartyInvite{party:1,revision:1,target:2,request:2},2,false,&mut rng);
        game.act(2,at,None,Action::PartyAnswer{party:1,nonce:1,accept:true,request:3},3,false,&mut rng);
        let cast=|mode|Action::CastAccess{mode,boss:None,species:None,window:None};
        game.act(1,at,None,cast(Access::Private),4,false,&mut rng);
        let line=game.fights[&1].line;
        assert_eq!(game.fights[&1].party,Some(1));
        game.act(3,at,None,Action::InspectLine{target:1,request:4},5,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==3&&v["type"]=="line_access"&&v["mode"]=="private"&&v["role"]==0));
        let join=|line,role|Action::JoinAccess{target:1,line,role};
        game.act(3,at,None,join(line,2),6,false,&mut rng);assert_eq!(game.role(3),0);
        game.act(2,at,None,Action::Join{target:1},7,false,&mut rng);assert_eq!(game.role(2),0);
        game.act(2,at,None,join(line+1,2),8,false,&mut rng);assert_eq!(game.role(2),0);
        game.act(2,at,None,join(line,3),9,false,&mut rng);assert_eq!(game.role(2),0);
        game.act(2,at,None,Action::InspectLine{target:1,request:5},10,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="line_access"&&v["role"]==2));
        game.act(2,at,None,join(line,2),11,false,&mut rng);assert_eq!(game.role(2),2);
        game.act(1,at,Some(at),Action::Invite{target:3},12,false,&mut rng);
        game.act(3,at,None,join(line,2),13,false,&mut rng);assert_eq!(game.role(3),2);
        let key=game.tokens[&2].clone();game.disconnect(2);
        game.act(9,at,None,Action::Resume{token:Some(key)},14,false,&mut rng);
        game.act(9,at,None,join(line,2),15,false,&mut rng);assert_eq!(game.role(9),0);
        game.act(1,at,None,Action::PartyManage{party:1,revision:2,operation:crate::party::Manage::Disband,seat:None,request:6},16,false,&mut rng);
        assert_eq!(game.role(3),2);game.act(4,at,None,join(line,2),17,false,&mut rng);assert_eq!(game.role(4),0);
        game.leave(1);
        game.act(1,at,None,cast(Access::Competitive),18,false,&mut rng);let second=game.fights[&1].line;
        assert_ne!(line,second);
        game.act(1,at,Some(at),Action::Invite{target:4},19,false,&mut rng);assert!(game.fights[&1].invites.is_empty());
        game.act(4,at,None,join(line,3),20,false,&mut rng);assert_eq!(game.role(4),0);
        game.act(4,at,None,join(second,2),21,false,&mut rng);assert_eq!(game.role(4),0);
        game.act(4,at,None,join(second,3),22,false,&mut rng);assert_eq!(game.role(4),3);
        game.leave(1);game.act(1,at,None,Action::Cast,23,false,&mut rng);
        assert_eq!(game.fights[&1].access,Access::Public);
        game.act(5,at,None,Action::Join{target:1},24,false,&mut rng);assert_eq!(game.role(5),3);
    }
    #[test]
    fn access_cast_rejects_mixed_targets_before_mutation_and_inspection_is_local(){
        let mut game=Fishery::default();let mut rng=SplitMix64(438);let at=dock();
        game.act(1,at,None,Action::CastAccess{mode:Access::Private,boss:Some(1),species:Some(50),window:Some(0)},0,false,&mut rng);
        assert!(game.fights.is_empty());
        game.act(1,at,None,Action::CastAccess{mode:Access::Private,boss:None,species:Some(50),window:None},1,false,&mut rng);
        assert!(game.fights.is_empty());
        game.act(1,at,None,Action::CastAccess{mode:Access::Private,boss:None,species:None,window:None},2,false,&mut rng);
        let line=game.fights[&1].line;
        game.act(2,Place{x:at.x+41.,..at},None,Action::InspectLine{target:1,request:8},3,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["request"]==8&&v["line"]==Value::Null));
        game.act(1,at,Some(at),Action::Invite{target:2},4,false,&mut rng);
        game.act(2,Place{still:false,..at},None,Action::JoinAccess{target:1,line,role:2},5,false,&mut rng);
        assert!(game.fights[&1].invites.contains_key(&2));assert_eq!(game.role(2),0);
        game.act(2,at,None,Action::JoinAccess{target:1,line,role:2},6,false,&mut rng);assert_eq!(game.role(2),2);
    }
    #[test]
    fn party_actions_check_proximity_and_restore_stable_members_on_resume(){
        let mut game=Fishery::default();let mut rng=SplitMix64(436);let at=dock();
        for id in [1,2,3]{game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);}
        let key=game.tokens[&2].clone();
        game.act(1,at,None,Action::PartyCreate{request:1},1,false,&mut rng);
        let invite=||Action::PartyInvite{party:1,revision:1,target:2,request:2};
        game.act(1,at,Some(Place{x:at.x+41.,..at}),invite(),2,false,&mut rng);
        assert_eq!(game.parties.view(&key,None,None)["incoming"],Value::Null);
        game.act(1,at,Some(Place{layer:3,..at}),invite(),3,false,&mut rng);
        assert_eq!(game.parties.view(&key,None,None)["incoming"],Value::Null);
        game.act(1,at,Some(at),invite(),4,false,&mut rng);
        assert_eq!(game.parties.view(&key,None,None)["incoming"]["nonce"],1);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="party_state"&&v["incoming"]["nonce"]==1));
        game.act(3,at,None,Action::PartyAnswer{party:1,nonce:1,accept:true,request:3},5,false,&mut rng);
        assert_eq!(game.parties.view(&game.tokens[&3],None,None)["party"],0);
        game.act(2,at,None,Action::PartyAnswer{party:1,nonce:1,accept:true,request:4},6,false,&mut rng);
        assert_eq!(game.parties.view(&key,None,None)["self_seat"],2);
        assert_eq!(game.role(1),0);assert_eq!(game.role(2),0);
        game.disconnect(2);
        assert_eq!(game.parties.view(&game.tokens[&1],None,None)["members"][1],json!([2,null]));
        game.act(9,at,None,Action::Resume{token:Some(key.clone())},7,false,&mut rng);
        assert_eq!(game.parties.view(&key,None,None)["members"][1],json!([2,9]));
        assert!(game.out.iter().any(|(id,v)|*id==9&&v["type"]=="party_state"&&v["self_seat"]==2));
        game.act(9,at,None,Action::PartyManage{party:1,revision:2,operation:crate::party::Manage::Kick,seat:Some(1),request:5},8,false,&mut rng);
        assert_eq!(game.parties.view(&key,None,None)["party"],1);
        game.act(1,at,None,Action::PartyManage{party:1,revision:2,operation:crate::party::Manage::Transfer,seat:Some(2),request:6},9,false,&mut rng);
        game.act(9,at,None,Action::PartyManage{party:1,revision:3,operation:crate::party::Manage::Disband,seat:None,request:7},10,false,&mut rng);
        assert_eq!(game.parties.view(&key,None,None)["party"],0);
        assert!(game.out.iter().any(|(id,v)|*id==1&&v["type"]=="party_state"&&v["party"]==0));
        assert!(!game.out.iter().any(|(_,v)|v["type"]=="party_state"&&v.to_string().contains(&key)));
    }
    #[test]
    fn starter_markets_isolate_local_deliveries_and_atomic_bait_barter(){
        let mut game=Fishery::default();let mut rng=SplitMix64(435);
        let north=Place{x:9162.5,y:6962.5,layer:0,still:true};
        let south=Place{x:9337.5,y:9237.5,layer:0,still:true};
        game.act(1,north,None,Action::Resume{token:None},0,false,&mut rng);let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.progression.rank=2;g.bag=vec![(400,100,3),(100,35,1),(100,35,1),(100,35,1)];}
        let send=|village,introduction,revision,supply_revision,index,window|Action::StarterDelivery{village,window,introduction,revision,supply_revision,index};
        game.act(1,north,None,send(2,true,0,None,0,0),1,false,&mut rng);
        assert_eq!(game.accounts[&key].bag.len(),4);
        game.act(1,north,None,send(1,true,0,None,0,0),2,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.bag.len(),g.starter.row(1,0)),(40,2,3,[1,0,0]));
        game.act(1,north,None,send(1,true,1,None,0,0),3,false,&mut rng);assert_eq!(game.accounts[&key].bag.len(),3);
        game.act(1,south,None,send(2,true,1,None,0,0),4,false,&mut rng);
        game.act(1,south,None,send(2,false,2,Some(99),0,0),5,false,&mut rng);
        assert_eq!(game.accounts[&key].bag.len(),2);assert_eq!(game.accounts[&key].starter.row(2,0),[1,0,0]);
        game.act(1,south,None,send(2,false,2,Some(0),0,0),6,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.bag.len(),g.supplies.snapshot().stock[0]),(83,3,1,2));
        game.act(1,south,None,send(2,false,3,Some(1),0,0),7,false,&mut rng);
        assert_eq!(game.accounts[&key].bag.len(),1);
        game.disconnect(1);game.act(2,south,None,Action::Resume{token:Some(key.clone())},12000,false,&mut rng);
        game.act(2,south,None,Action::StarterBoard{village:2,request:7},12001,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="starter_board"&&v["row"]==json!([1,0,1])));
        game.act(2,south,None,send(2,false,3,Some(1),0,1),12002,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.bag.len(),g.supplies.snapshot().stock[1]),(83,0,2));assert_eq!(g.starter.row(2,1),[1,1,2]);
    }
    #[test]
    fn village_delivery_consumes_only_one_selected_catch_and_survives_resume(){
        let mut game=Fishery::default();let mut rng=SplitMix64(404);
        let i=&crate::harbor::islands()[0];let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);let key=game.tokens[&1].clone();
        let (_,o)=crate::village::offer(4).unwrap();let target=crate::village::target(1,o,0);
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.bag=vec![(300,85,target),(300,85,target),(100,35,1)];}
        game.act(1,shop,None,Action::DeliverVillage{offer:4,window:0,revision:0,index:0},1,false,&mut rng);
        assert_eq!(game.accounts[&key].bag.len(),3);
        game.act(1,Place{still:false,..shop},None,Action::DeliverVillage{offer:4,window:0,revision:0,index:1},2,false,&mut rng);
        assert_eq!(game.accounts[&key].bag.len(),3);
        game.act(1,shop,None,Action::DeliverVillage{offer:4,window:0,revision:0,index:1},3,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.bag.len(),g.bag_revision,g.cash,g.village.standing()),(2,1,105,[0,1,0,0,0]));
        game.act(1,shop,None,Action::DeliverVillage{offer:4,window:0,revision:0,index:1},4,false,&mut rng);
        game.act(1,shop,None,Action::DeliverVillage{offer:4,window:0,revision:1,index:1},5,false,&mut rng);
        assert_eq!(game.accounts[&key].bag.len(),2);
        game.act(1,shop,None,Action::DeliverVillage{offer:4,window:0,revision:1,index:1},6000,false,&mut rng);
        assert_eq!(game.accounts[&key].bag.len(),2);
        game.disconnect(1);game.act(2,shop,None,Action::Resume{token:Some(key)},6001,false,&mut rng);
        game.act(2,shop,None,Action::VillageBoard{region:1,request:9},6002,false,&mut rng);
        let v=&game.out.iter().rev().find(|(id,v)|*id==2&&v["type"]=="village_board").unwrap().1;
        assert_eq!(v["standing"],json!([0,1,0,0,0]));assert_eq!(v["window"],1);assert_eq!(v["claimed"],0);
    }
    #[test]
    fn voyages_use_actual_settlement_and_account_windows(){
        let mut game=Fishery::default();let mut rng=SplitMix64(1007);let at=dock();
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();game.accounts.get_mut(&key).unwrap().first_fish=FirstFish::Complete;
        game.act(1,at,None,Action::VoyageClaim{slot:0,window:0,request:1},1,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,0);
        game.act(1,at,None,Action::Cast,2,false,&mut rng);game.leave(1);
        assert_eq!(game.accounts[&key].voyages.rows(2),[(0,false);4]);
        for i in 0..6{
            let tick=40+i*30;game.act(1,at,None,Action::Cast,tick,false,&mut rng);
            {let f=game.fights.get_mut(&1).unwrap();f.remaining=1;f.members[0].answer=Some((10,150));}
            game.resolve(1,tick+20,&mut rng);
        }
        assert_eq!(game.accounts[&key].voyages.rows(220)[0],(6,false));
        game.act(1,Place{still:false,..at},None,Action::VoyageClaim{slot:0,window:0,request:2},240,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,0);
        game.act(1,at,None,Action::VoyageClaim{slot:0,window:0,request:3},260,false,&mut rng);
        game.act(1,at,None,Action::VoyageClaim{slot:0,window:0,request:4},280,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,90);
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key.clone())},300,false,&mut rng);
        game.act(2,at,None,Action::VoyageBoard{request:5},301,false,&mut rng);
        let msg=&game.out.iter().rev().find(|(id,v)|*id==2&&v["type"]=="voyage_board").unwrap().1;
        assert_eq!(msg["rows"][0],json!([6,true]));
        game.act(2,at,None,Action::Cast,35999,false,&mut rng);
        {let f=game.fights.get_mut(&2).unwrap();f.remaining=1;f.members[0].answer=Some((10,150));}
        game.resolve(2,36020,&mut rng);
        assert_eq!(game.accounts[&key].voyages.rows(36020)[0],(0,false));
        assert_eq!(game.accounts[&key].cash,90);
    }
    // Complete a private two-person fight through the actual verifier.
    // Neither the phase stamina nor contribution scores are overwritten.
    fn acceptance_private_crew(game:&mut Fishery,at:Place,action:Action,combo:bool,tick:&mut u32,rng:&mut SplitMix64)->(u32,u32,u8){
        use crate::combat::{Attack,Tactic};
        let a=game.tokens[&1].clone();let b=game.tokens[&2].clone();
        let counts=(game.accounts[&a].bag.len(),game.accounts[&b].bag.len());
        game.out.clear();
        game.act(1,at,None,action,*tick,false,rng);
        assert_eq!(game.role(1),1,"crew cast failed: {:?}",game.out);
        let f=&game.fights[&1];
        let (line,fish)=(f.line,(f.weight,f.value,f.species));
        game.act(2,at,None,Action::JoinAccess{target:1,line,role:2},*tick+1,false,rng);
        assert_eq!(game.role(2),2);
        let mut rounds=0;
        while game.fights.contains_key(&1){
            rounds+=1;assert!(rounds<=300,"crew stalled: species {}",fish.2);
            let (round,kind,seed,start,attack,advanced,lines)={
                let f=&game.fights[&1];
                assert_eq!(f.members.len(),2,"crew lost a line");
                (f.round,f.kind,f.seed,f.start,f.attack,f.combat.is_some(),[f.members[0].combat,f.members[1].combat])
            };
            for (i,line) in lines.into_iter().enumerate(){
                let id=i as u32+1;
                let tactic=match attack{
                    Attack::Surge|Attack::DragonCrush|Attack::Siphon=>Tactic::Brace,
                    Attack::Dive|Attack::Lightning|Attack::Mirror|Attack::StormRend|Attack::AbyssalDrag|Attack::Rend=>Tactic::Release,
                    Attack::FinalCast if line.endurance>=30&&line.tension<=62=>Tactic::Reel,
                    Attack::FinalCast=>Tactic::Release,
                    _ if line.endurance<20||line.tension>=70=>Tactic::Release,
                    _=>Tactic::Reel,
                };
                if advanced{game.act(id,at,None,Action::Tactic{round,tactic},start-1,false,rng);}
                if rounds==1&&combo{
                    assert_eq!(tactic,Tactic::Reel);
                    let skill=if id==1{1}else{3};
                    game.act(id,at,None,Action::UseSkill{round,skill},start-1,false,rng);
                    assert_eq!(game.fights[&1].members[i].skills.armed,skill);
                }
            }
            let log=acceptance_log(kind,seed);
            *tick=start+u32::from(log.last().unwrap()[0]);
            for id in 1..=2{
                game.act(id,at,None,Action::Check{round,log:log.clone()},*tick,false,rng);
                game.act(id,at,None,Action::Check{round,log:log.clone()},*tick,false,rng);
            }
        }
        *tick+=1;
        assert!(game.roles.is_empty()&&game.deadlines.is_empty());
        assert_eq!(game.accounts[&a].bag.len(),counts.0+1);
        assert_eq!(game.accounts[&a].bag.last(),Some(&fish));
        assert_eq!(game.accounts[&b].bag.len(),counts.1);
        for id in 1..=2{
            let payouts:Vec<_>=game.out.iter().filter(|(who,v)|*who==id&&v["type"]=="payout").collect();
            assert_eq!(payouts.len(),1);
            assert_eq!(payouts[0].1["winner"],1);
            assert!(payouts[0].1["xp"].as_u64().unwrap()>0);
        }
        assert_eq!(game.out.iter().any(|(_,v)|v["type"]=="crew_result"),combo);
        fish
    }
    #[test]
    fn all_legendary_charters_guild_tiers_and_crew_ladder_settle_together(){
        use crate::{ranking::Category,crew_contract};
        let mut game=Fishery::default();let mut rng=SplitMix64(20261211);
        let dock=dock();
        for id in 1..=2{
            game.act(id,dock,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();let g=game.accounts.get_mut(&key).unwrap();
            g.qualify_for_depths();g.line=4;
            g.progression.rank=7;g.progression.school_xp=[150;4];
            for boss in 1..=4{g.master_quests.test_grant_permit(boss);}
            let skill=if id==1{1}else{3};
            g.master_quests.test_complete(skill);
            let learned=g.learned_skills();g.skill_loadout.equip(0,skill,learned).unwrap();
        }
        let keys=[game.tokens[&1].clone(),game.tokens[&2].clone()];
        game.act(1,dock,None,Action::PartyCreate{request:1},1,false,&mut rng);
        game.act(1,dock,Some(dock),Action::PartyInvite{party:1,revision:1,target:2,request:2},2,false,&mut rng);
        game.act(2,dock,None,Action::PartyAnswer{party:1,nonce:1,accept:true,request:3},3,false,&mut rng);
        game.act(1,dock,None,Action::GuildCreate{name:"Four Seas Crew".into(),request:1},4,false,&mut rng);
        game.act(1,dock,Some(dock),Action::GuildInvite{guild:1,revision:1,target:2,request:2},24,false,&mut rng);
        game.act(2,dock,None,Action::GuildAnswer{guild:1,nonce:1,accept:true,request:3},25,false,&mut rng);
        for key in &keys{
            assert_eq!(game.parties.identity(key),Some((1,2)));
            assert_eq!(game.guilds.identity(key),Some((1,2)));
        }
        game.act(1,dock,None,Action::RankingEnroll{season:0,category:Category::Crew,request:1,name:"Four Seas Crew".into()},30,false,&mut rng);
        assert_eq!(game.rankings.board(&keys[0],Category::Crew,30).enrolled,1);
        let mut tick=100u32;
        let mut mask=0u16;
        let mut catches=0u32;
        let mut team_weight=0u32;
        let mut guild_xp=0u32;
        let mut previous=0u32;
        for contract in 1..=crew_contract::COUNT as u8{
            let d=crew_contract::definition(contract).unwrap();
            game.act(1,dock,None,Action::ContractPublish{party:1,revision:2,previous,contract,request:u32::from(contract)},tick,false,&mut rng);
            let c=game.live_charter(&keys[0]).unwrap();
            assert_eq!(c.contract,contract);previous=c.nonce;
            game.act(2,dock,None,Action::ContractSign{party:1,revision:2,nonce:c.nonce,accept:true,request:u32::from(contract)},tick+1,false,&mut rng);
            tick+=2;
            assert!(game.contract_start(&keys[0],d.species).is_some());
            let (at,boss,species,window)=match d.species{
                18..=21=>{
                    let boss=d.species-17;
                    let(x,y)=crate::bosses::position(crate::bosses::definition(boss).unwrap());
                    (Place{x,y,layer:1,still:true},Some(boss),None,None)
                }
                50..=53=>{
                    let h=crate::roamers::by_species(d.species).unwrap();
                    let (when,s)=(tick..tick+4800).find_map(|t|crate::roamers::sighting(h,t).map(|s|(t,s))).unwrap();
                    tick=when;
                    (Place{x:s.x,y:s.y,layer:1,still:true},None,Some(d.species),Some(s.window))
                }
                17=>(Place{x:1050.,y:1050.,layer:2,still:true},None,None,None),
                _=>unreachable!(),
            };
            let cast=||Action::CastAccess{mode:Access::Private,boss,species,window};
            if d.species==17{
                // A genuine completed Leviathan without a combo still pays
                // ordinary rewards, but cannot complete its signed charter.
                let fish=acceptance_private_crew(&mut game,at,cast(),false,&mut tick,&mut rng);
                assert_eq!(fish.2,17);
                for key in &keys{assert_eq!(game.accounts[key].contracts.masks(),[mask,0]);}
                catches+=1;team_weight+=fish.0;guild_xp+=70;
            }
            let fish=acceptance_private_crew(&mut game,at,cast(),d.combo,&mut tick,&mut rng);
            assert_eq!(fish.2,d.species);
            catches+=1;team_weight+=fish.0;
            guild_xp+=35+(fish.0/1000).min(35);
            mask|=1u16<<(contract-1);
            for key in &keys{
                assert_eq!(game.accounts[key].contracts.masks(),[mask,0]);
                let row=game.rankings.board(key,Category::Crew,tick).own.unwrap();
                assert_eq!((row.score,u32::from(row.count)),(team_weight,catches));
                assert_eq!(game.accounts[key].ranking_career.crew,catches);
            }
            assert_eq!(game.out.iter().filter(|(_,v)|v["type"]=="contract_earned").count(),2);
            tick+=21;
        }
        assert_eq!(mask,511);
        // The guild has a larger lifetime catch budget than a ranked crew.
        // Repeat a normal guardian through its real cooldown and verifier.
        // Only the first thirty landings may increase seasonal team weight.
        let b=crate::bosses::definition(1).unwrap();let(x,y)=crate::bosses::position(b);
        let at=Place{x,y,layer:1,still:true};
        while catches<40{
            tick+=1801;
            let fish=acceptance_private_crew(&mut game,at,Action::CastAccess{mode:Access::Private,boss:Some(1),species:None,window:None},false,&mut tick,&mut rng);
            if catches<30{team_weight+=fish.0;}
            catches+=1;guild_xp=(guild_xp+35+(fish.0/1000).min(35)).min(1500);
            assert!(tick<crate::ranking::SEASON_TICKS);
            for key in &keys{
                let row=game.rankings.board(key,Category::Crew,tick).own.unwrap();
                assert_eq!((row.score,u32::from(row.count)),(team_weight,catches.min(30)));
                assert_eq!(game.accounts[key].ranking_career.crew,catches.min(30));
                assert_eq!(game.accounts[key].contracts.masks(),[511,0]);
            }
        }
        assert_eq!(guild_xp,1500);
        for key in &keys{
            let g=&game.accounts[key];
            let v=game.guilds.view(key,&g.guild_account,true,None,None);
            assert_eq!(v["rank"],3);
            assert_eq!(v["progress"],json!([1500,40,9,1500]));
        }
        // Personal claims are independent of the crew owner and survive
        // reconnect. Replay every contract and every guild milestone.
        game.disconnect(2);
        game.act(3,dock,None,Action::Resume{token:Some(keys[1].clone())},tick,false,&mut rng);
        assert_eq!(game.guilds.identity(&keys[1]),Some((1,2)));
        assert_eq!(game.parties.identity(&keys[1]),Some((1,2)));
        for (id,key) in [(1,&keys[0]),(3,&keys[1])]{
            for contract in 1..=crew_contract::COUNT as u8{
                let d=crew_contract::definition(contract).unwrap();
                let g=&game.accounts[key];let before=(g.cash,g.material);
                tick+=21;game.act(id,dock,None,Action::ContractClaim{contract,request:100},tick,false,&mut rng);
                tick+=21;game.act(id,dock,None,Action::ContractClaim{contract,request:101},tick,false,&mut rng);
                let g=&game.accounts[key];
                assert_eq!((g.cash,g.material),(before.0+d.coins,before.1+d.materials));
            }
            assert_eq!(game.accounts[key].contracts.masks(),[0,511]);
            for (tier,coins,materials) in [(1,200,5),(2,500,12),(3,1200,30)]{
                let g=&game.accounts[key];let before=(g.cash,g.material);
                tick+=21;game.act(id,dock,None,Action::GuildClaim{guild:1,revision:1,tier,request:102},tick,false,&mut rng);
                assert_eq!((game.accounts[key].cash,game.accounts[key].material),before);
                tick+=21;game.act(id,dock,None,Action::GuildClaim{guild:1,revision:2,tier,request:103},tick,false,&mut rng);
                tick+=21;game.act(id,dock,None,Action::GuildClaim{guild:1,revision:2,tier,request:104},tick,false,&mut rng);
                let g=&game.accounts[key];
                assert_eq!((g.cash,g.material),(before.0+coins,before.1+materials));
            }
            assert_eq!(game.guilds.view(key,&game.accounts[key].guild_account,true,None,None)["claimed"],7);
        }
    }
    #[test]
    fn guild_expeditions_are_separate_from_parties_and_credit_only_shared_settlement(){
        let mut game=Fishery::default();let mut rng=SplitMix64(1061);let at=dock();
        for id in 1..=2{game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);let k=game.tokens[&id].clone();game.accounts.get_mut(&k).unwrap().first_fish=FirstFish::Complete;}
        let key=game.tokens[&1].clone();
        game.act(1,at,None,Action::GuildCreate{name:"Tide Crew".into(),request:1},1,false,&mut rng);
        game.act(1,at,Some(at),Action::GuildInvite{guild:1,revision:1,target:2,request:2},21,false,&mut rng);
        game.act(2,at,None,Action::GuildAnswer{guild:1,nonce:1,accept:true,request:3},22,false,&mut rng);
        assert_eq!(game.guilds.identity(&key),Some((1,2)));assert!(game.parties.identity(&key).is_none());
        for (tick,helper,departed) in [(40,false,false),(80,true,true),(120,true,false)]{
            game.act(1,at,None,Action::Cast,tick,false,&mut rng);
            if helper{
                game.act(1,at,Some(at),Action::Invite{target:2},tick+1,false,&mut rng);
                game.act(2,at,None,Action::Join{target:1},tick+2,false,&mut rng);
                assert_eq!(game.role(2),2);
                if departed{game.leave(2);}
            }
            {let f=game.fixture_species(1,1);f.weight=200;f.remaining=1;
             for m in &mut f.members{m.answer=Some((10,150));}}
            game.resolve(1,tick+20,&mut rng);
        }
        game.act(1,at,None,Action::GuildBoard{request:4},160,false,&mut rng);
        let msg=&game.out.iter().rev().find(|(id,v)|*id==1&&v["type"]=="guild_state").unwrap().1;
        assert_eq!(msg["progress"],json!([5,1,0,5]));
        game.disconnect(1);game.act(3,at,None,Action::Resume{token:Some(key.clone())},180,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==3&&v["type"]=="guild_state"&&v["guild"]==1&&v["progress"]==json!([5,1,0,5])));
    }
    #[test]
    fn career_titles_claim_once_and_restore_with_the_account(){
        let mut game=Fishery::default();let mut rng=SplitMix64(1027);let at=dock();
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();game.accounts.get_mut(&key).unwrap().first_fish=FirstFish::Complete;
        game.act(1,at,None,Action::CareerClaim{achievement:1,request:1},1,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,0);
        for i in 0..10{
            let tick=40+i*30;game.act(1,at,None,Action::Cast,tick,false,&mut rng);
            {let f=game.fights.get_mut(&1).unwrap();f.remaining=1;f.members[0].answer=Some((10,150));}
            game.resolve(1,tick+20,&mut rng);
        }
        {let g=&game.accounts[&key];let progress=g.career.progress(crate::career::Totals::from_records(&g.records,g.bosses.ascended()));assert_eq!((progress[0],progress[8]),(10,10));}
        game.act(1,Place{still:false,..at},None,Action::CareerClaim{achievement:1,request:2},400,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,0);
        game.act(1,at,None,Action::CareerClaim{achievement:1,request:3},420,false,&mut rng);
        game.act(1,at,None,Action::CareerClaim{achievement:1,request:4},440,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,60);
        game.act(1,at,None,Action::CareerEquip{title:1,revision:0,request:5},460,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==1&&v["type"]=="legendary_titles"&&v["career_title"]==1));
        game.act(1,at,None,Action::CareerEquip{title:0,revision:0,request:6},480,false,&mut rng);
        assert_eq!(game.accounts[&key].career.active(),1);
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key.clone())},500,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="legendary_titles"&&v["career_title"]==1));
        game.act(2,at,None,Action::CareerBoard{request:7},501,false,&mut rng);
        let msg=&game.out.iter().rev().find(|(id,v)|*id==2&&v["type"]=="career_board").unwrap().1;
        assert_eq!(msg["claimed"],1);assert_eq!(msg["active"],1);assert_eq!(msg["revision"],1);
    }
    #[test]
    fn atlas_records_follow_settlement_not_creel_and_rewards_are_one_time(){
        let mut game=Fishery::default();let mut rng=SplitMix64(390);
        let at=dock();game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;}
        for species in 1..=4{
            let tick=1+u32::from(species)*30;
            game.act(1,at,None,Action::Cast,tick,false,&mut rng);
            {let f=game.fixture_species(1,species);f.weight=crate::species::definition(species).unwrap().max;f.remaining=1;f.attack=crate::combat::Attack::Steady;f.members[0].answer=Some((10,150));}
            game.resolve(1,tick+20,&mut rng);
        }
        assert_eq!(game.accounts[&key].records.counts(),[4,0,0,0,0,0,4]);
        let g=game.accounts.get_mut(&key).unwrap();g.bag.clear(); // a sale/harvest never erases a record
        let before=(g.cash,g.material);
        game.act(1,Place{still:false,..at},None,Action::ClaimCollection{collection:0,request:1,region:0},150,false,&mut rng);
        assert_eq!(game.accounts[&key].records.claimed(),0);
        game.act(1,at,None,Action::ClaimCollection{collection:0,request:2,region:0},151,false,&mut rng);
        game.act(1,at,None,Action::ClaimCollection{collection:0,request:2,region:0},152,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.records.claimed()),(before.0+100,before.1+5,1));
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key)},153,false,&mut rng);
        game.act(2,at,None,Action::AtlasRecords{region:0,request:3},154,false,&mut rng);
        let msg=&game.out.iter().rev().find(|(id,v)|*id==2&&v["type"]=="atlas_records").unwrap().1;
        assert_eq!(msg["request"],3);assert_eq!(msg["claimed"],1);assert_eq!(msg["counts"],json!([4,0,0,0,0,0,4]));
        assert_eq!(msg["rows"].as_array().unwrap().len(),4);
        assert_eq!(msg["rows"][3][1],1);
    }
    #[test]
    fn spirit_harvest_and_craft_are_atomic_and_reconnect_safe(){
        let mut game=Fishery::default();let mut rng=SplitMix64(342);
        let i=&crate::harbor::islands()[0];let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.progression.rank=8;g.cash=10000;g.material=100;g.blank=4;g.line=4;g.blueprints=15;g.regional_parts=[100;4];g.bag=vec![(800,200,23),(6000,1000,54),(6000,1000,54)];}
        game.act(1,shop,None,Action::Harvest{revision:0,index:2},1,false,&mut rng);
        game.act(1,shop,None,Action::Harvest{revision:0,index:2},2,false,&mut rng);
        assert_eq!(game.accounts[&key].spirit.revision,1);
        let craft=Action::CraftSpirit{recipe:1,revision:1,target_revision:0};
        game.act(1,shop,None,craft,3,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[6],3);
        game.act(1,shop,None,Action::CraftSpirit{recipe:1,revision:1,target_revision:0},4,false,&mut rng);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock[6],3);
        game.act(1,shop,None,Action::Harvest{revision:1,index:0},5,false,&mut rng);
        game.act(1,shop,None,Action::Harvest{revision:2,index:0},6,false,&mut rng);
        let g=&game.accounts[&key];let before=(g.cash,g.material,g.regional_parts,g.spirit.revision);
        game.act(1,shop,None,Action::CraftSpirit{recipe:5,revision:4,target_revision:0},7,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.regional_parts,g.spirit.revision),before);
        game.accounts.get_mut(&key).unwrap().bosses.clear(crate::bosses::definition(1).unwrap());
        game.act(1,shop,None,Action::CraftSpirit{recipe:5,revision:4,target_revision:0},8,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!(g.cash,before.0-825);assert_eq!(g.material,before.1-21);assert_eq!(g.regional_parts[0],before.2[0]-6);assert_eq!(g.spirit.revision,5);assert_eq!(g.tackle.snapshot(8).0,4);
        game.disconnect(1);game.act(2,shop,None,Action::Resume{token:Some(key)},9,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="spirit"&&v["record"]["revision"]==5));
    }
    #[test]
    fn hidden_ground_discovery_and_exclusive_catch_persist(){
        let mut game=Fishery::default();let mut rng=SplitMix64(313);
        let at=Place{x:3637.5,y:6387.5,layer:1,still:true};
        let site=crate::field::secret_at(1,at.x,at.y,1).unwrap();assert_eq!(site.species,54);
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        assert_eq!(game.accounts[&key].secret_grounds,0);assert_ne!(game.fights[&1].species,54);game.leave(1);
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;g.progression.rank=4;g.progression.school_xp=[30;4];}
        let seed=(0..1000u64).find(|&seed|{let mut r=SplitMix64(seed);r.below(10_000)%100<20}).unwrap();
        rng=SplitMix64(seed);
        game.act(1,at,None,Action::Cast,2,false,&mut rng);
        assert_eq!(game.accounts[&key].secret_grounds,1);assert_eq!(game.accounts[&key].field_seen,0);
        assert_eq!(game.fights[&1].species,54);
        {let f=game.fights.get_mut(&1).unwrap();f.remaining=1;f.attack=crate::combat::Attack::Steady;f.members[0].answer=Some((10,150));}
        game.resolve(1,22,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.field_seen,g.ecology_seen,g.species_seen),(1,0,0));assert_eq!(g.bag.last().unwrap().2,54);assert_eq!(g.blueprints,0);
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key)},23,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="ecology"&&v["field_seen"]==json!(1)&&v["grounds"]==json!(1)));
    }
    // Late-game fixtures seed prerequisites, but every successful hunt runs
    // all of its original phase stamina and server-verified checks.
    #[test]
    fn every_roaming_giant_is_solo_clearable_and_pays_exactly_one_sale_or_harvest(){
        for species in 50..=53u8{
            let h=crate::roamers::by_species(species).unwrap();
            let slot=usize::from(h.region-1);
            let mut game=Fishery::default();
            let mut rng=SplitMix64(850+u64::from(species));
            let start=(4800-u32::from(species-50)*1200)%4800;
            let sight=crate::roamers::sighting(h,start).unwrap();
            let at=Place{x:sight.x,y:sight.y,layer:1,still:true};
            let cast=||Action::CastRoamer{species,window:sight.window};
            for id in 1..=2{
                game.act(id,at,None,Action::Resume{token:None},start,false,&mut rng);
                game.act(id,at,None,cast(),start+1,false,&mut rng);
                assert!(!game.fights.contains_key(&id));
                let key=game.tokens[&id].clone();
                let g=game.accounts.get_mut(&key).unwrap();
                g.first_fish=FirstFish::Complete;
                g.blank=4;g.line=4;g.progression.rank=7;g.progression.school_xp=[150;4];
                for boss in 1..=4{g.bosses.clear(crate::bosses::definition(boss).unwrap());}
            }
            let key=game.tokens[&1].clone();
            game.act(1,at,None,Action::CastRoamer{species,window:sight.window+1},start+2,false,&mut rng);
            assert!(!game.fights.contains_key(&1));
            game.act(1,at,None,cast(),start+3,false,&mut rng);
            assert_eq!(game.role(1),1);
            game.act(2,at,None,cast(),start+4,false,&mut rng);
            assert!(!game.fights.contains_key(&2));
            game.disconnect(1);
            assert_eq!(game.roamer_claimed,[None;4]);
            assert!(game.fights.is_empty()&&game.deadlines.is_empty());
            assert_eq!(game.accounts[&key].progression.xp,0);
            game.act(3,at,None,Action::Resume{token:Some(key.clone())},start+5,false,&mut rng);
            let mut tick=start+6;
            assert_eq!(acceptance_solo_catch(&mut game,3,at,cast(),0,&mut tick,&mut rng),(h.weight,h.value,species));
            assert_eq!(game.roamer_claimed[slot],Some(sight.window));
            assert_eq!(game.roamer_claimed.iter().flatten().count(),1);
            // If the original migration is still visible, it remains globally
            // consumed even when a different eligible account tries to cast.
            if let Some(now)=crate::roamers::sighting(h,tick).filter(|s|s.window==sight.window){
                let current=Place{x:now.x,y:now.y,..at};
                game.act(2,current,None,cast(),tick,false,&mut rng);
                assert!(!game.fights.contains_key(&2));
            }
            let island=&crate::harbor::islands()[slot];
            let shop=Place{x:(island.cx as f32+6.5)*25.,y:(island.cy as f32-1.5)*25.,layer:3,still:true};
            let g=&game.accounts[&key];
            assert!(crate::species::discovered(g.species_seen,g.ecology_seen,species));
            assert_eq!(g.progression.best,h.weight);
            assert_eq!(g.records.rows(h.region).into_iter().find(|r|r.0==species),Some((species,1,h.weight,0,0,u64::from(h.weight))));
            assert_eq!(g.bosses.cleared(),15);
            assert_eq!(g.tackle.refinement_snapshot().1,[0;4]);
            assert_eq!(g.tackle.relic_snapshot().0,0);
            let revision=g.bag_revision;
            let before=(g.cash,g.material,g.regional_parts,g.progression.xp);
            let (drop_slot,parts)=crate::species::regional_drop(species).unwrap();
            assert_eq!(drop_slot,slot);
            game.act(3,shop,None,Action::Harvest{revision,index:0},tick+1,false,&mut rng);
            game.act(3,shop,None,Action::Harvest{revision,index:0},tick+2,false,&mut rng);
            game.act(3,shop,None,Action::Sell{revision,index:0},tick+3,false,&mut rng);
            let g=&game.accounts[&key];
            let mut expected=before.2;expected[slot]+=parts;
            assert!(g.bag.is_empty());
            assert_eq!((g.cash,g.material,g.regional_parts,g.progression.xp),(before.0,before.1+h.materials,expected,before.3));
            tick+=4;
            game.disconnect(3);
            game.act(4,shop,None,Action::Resume{token:Some(key.clone())},tick,false,&mut rng);
            let g=&game.accounts[&key];
            assert_eq!(g.records.rows(h.region).into_iter().find(|r|r.0==species).unwrap().1,1);
            assert!(g.bag.is_empty());
            // A later migration, unlike a replay, is a new shared opportunity.
            tick=start+((tick-start)/4800+1)*4800;
            let next=crate::roamers::sighting(h,tick).unwrap();
            assert!(next.window>sight.window);
            let next_at=Place{x:next.x,y:next.y,..at};
            acceptance_solo_catch(&mut game,4,next_at,Action::CastRoamer{species,window:next.window},0,&mut tick,&mut rng);
            assert_eq!(game.roamer_claimed[slot],Some(next.window));
            let g=&game.accounts[&key];
            let rev=g.bag_revision;let before=(g.cash,g.material,g.regional_parts,g.progression.xp);
            game.act(4,shop,None,Action::Sell{revision:rev,index:0},tick,false,&mut rng);
            game.act(4,shop,None,Action::Sell{revision:rev,index:0},tick+1,false,&mut rng);
            let g=&game.accounts[&key];
            assert_eq!((g.cash,g.material,g.regional_parts,g.progression.xp),(before.0+u64::from(h.value),before.1,before.2,before.3));
            assert!(g.bag.is_empty());
            assert_eq!(g.records.rows(h.region).into_iter().find(|r|r.0==species),Some((species,2,h.weight,0,0,2*u64::from(h.weight))));
        }
    }
    #[test]
    fn roaming_hunt_is_window_bound_shared_and_gated(){
        let mut game=Fishery::default();let mut rng=SplitMix64(237);
        let h=crate::roamers::by_species(50).unwrap();let s=crate::roamers::sighting(h,0).unwrap();
        let at=Place{x:s.x,y:s.y,layer:1,still:true};
        let cast=||Action::CastRoamer{species:50,window:s.window};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        game.act(1,at,None,cast(),1,false,&mut rng);assert!(!game.fights.contains_key(&1));
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;g.progression.rank=7;g.progression.school_xp=[150;4];g.bosses.clear(crate::bosses::definition(1).unwrap());}
        game.act(1,at,None,Action::CastRoamer{species:50,window:1},2,false,&mut rng);assert!(!game.fights.contains_key(&1));
        game.act(1,Place{x:at.x+100.,..at},None,cast(),3,false,&mut rng);assert!(!game.fights.contains_key(&1));
        game.act(1,at,None,Action::Cast,4,false,&mut rng);assert!(game.fights[&1].species<50);game.leave(1);
        game.act(1,at,None,cast(),5,false,&mut rng);assert_eq!(game.fights[&1].species,50);
        game.leave(1);assert_eq!(game.roamer_claimed,[None;4]); // failure can retry
        game.act(1,at,None,cast(),6,false,&mut rng);
        game.act(2,at,None,Action::Resume{token:None},7,false,&mut rng);
        game.act(2,at,None,Action::Join{target:1},8,false,&mut rng);assert_eq!(game.fights[&1].members.len(),1);
        let key2=game.tokens[&2].clone();
        {let g=game.accounts.get_mut(&key2).unwrap();g.first_fish=FirstFish::Complete;g.blank=4;g.line=4;g.progression.rank=7;g.progression.school_xp=[150;4];g.bosses.clear(crate::bosses::definition(1).unwrap());}
        game.act(2,at,None,Action::CastRoamer{species:50,window:s.window},9,false,&mut rng);assert!(!game.fights.contains_key(&2));
        for phase in 0..3{
            let f=game.fights.get_mut(&1).unwrap();assert_eq!(f.phase,phase);f.remaining=1;f.attack=crate::combat::Attack::Steady;f.members[0].answer=Some((10,150));
            game.resolve(1,20+u32::from(phase)*20,&mut rng);
            if phase<2{assert_eq!(game.fights[&1].remaining,h.phases[phase as usize+1].pulls);}
        }
        assert_eq!(game.roamer_claimed[0],Some(s.window));
        let g=&game.accounts[&key];assert_eq!(g.bag.last(),Some(&(h.weight,h.value,50)));
        assert_eq!(g.ecology_seen,1<<28);assert_eq!(g.bosses.cleared(),1);assert_eq!(g.tackle.relic_snapshot().0,0);
        game.act(2,at,None,cast(),100,false,&mut rng);assert!(!game.fights.contains_key(&2));
        game.disconnect(1);game.act(3,at,None,Action::Resume{token:Some(key)},101,false,&mut rng);
        game.act(3,at,None,cast(),102,false,&mut rng);assert!(!game.fights.contains_key(&3));
        game.act(3,at,None,Action::CastRoamer{species:50,window:1},4801,false,&mut rng);assert_eq!(game.fights[&3].species,50);
    }
    #[test]
    fn regional_challenge_requires_permit_and_never_spawns_as_an_ordinary_cast(){
        let mut game=Fishery::default();let mut rng=SplitMix64(96);
        let b=crate::bosses::definition(1).unwrap();let (x,y)=crate::bosses::position(b);
        let at=Place{x,y,layer:1,still:true};
        game.act(1,at,None,Action::CastBoss{boss:1},0,false,&mut rng);
        assert!(!game.fights.contains_key(&1));
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        assert!((5..=7).contains(&crate::species::family(game.fights[&1].species)));
        game.leave(1);
        // Seed a completed school for the encounter test; permit gating is
        // independently exercised by bosses::tests and quest::tests.
        let key=game.tokens[&1].clone();
        game.accounts.get_mut(&key).unwrap().master_quests.test_grant_permit(1);
        game.act(1,at,None,Action::CastBoss{boss:2},2,false,&mut rng);
        assert!(!game.fights.contains_key(&1));
        game.act(1,at,None,Action::CastBoss{boss:1},3,false,&mut rng);
        assert_eq!(game.fights[&1].species,18);assert_eq!(game.fights[&1].remaining,16);
        game.act(2,at,None,Action::Join{target:1},4,false,&mut rng);
        assert_eq!(game.role(2),0);
        for phase in 0..3{
            let f=game.fights.get_mut(&1).unwrap();
            assert_eq!(f.phase,phase);f.remaining=1;f.members[0].answer=Some((10,150));
            game.resolve(1,20+phase as u32*20,&mut rng);
        }
        let g=&game.accounts[&key];assert_eq!(g.bag.last(),Some(&(10000,2200,18)));
        assert_eq!(g.bosses.cleared(),1);assert_eq!(g.cash,200);assert_eq!(g.regional_parts[0],8);
        assert_eq!(g.tackle.refinement_snapshot().1,[1,0,0,0]);
        game.act(1,at,None,Action::CastBoss{boss:1},61,false,&mut rng);assert!(!game.fights.contains_key(&1));
        game.act(1,at,None,Action::CastBoss{boss:1},1803,false,&mut rng);
        for phase in 0..3{let f=game.fights.get_mut(&1).unwrap();f.remaining=1;f.members[0].answer=Some((10,150));game.resolve(1,1820+phase*20,&mut rng);}
        assert_eq!(game.accounts[&key].cash,200);
        assert_eq!(game.accounts[&key].regional_parts[0],8);assert_eq!(game.accounts[&key].bag.len(),2);
        assert_eq!(game.accounts[&key].tackle.refinement_snapshot().1,[2,0,0,0]);
    }
    #[test]
    fn regional_boss_paired_hits_and_surviving_crew_rewards(){
        let mut game=Fishery::default();let mut rng=SplitMix64(97);
        let b=crate::bosses::definition(3).unwrap();let(x,y)=crate::bosses::position(b);
        let at=Place{x,y,layer:1,still:true};
        for id in 1..=3{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();
            game.accounts.get_mut(&key).unwrap().master_quests.test_grant_permit(3);
        }
        game.act(1,at,None,Action::CastBoss{boss:3},1,false,&mut rng);
        game.act(1,at,Some(at),Action::Invite{target:2},2,false,&mut rng);
        game.act(2,at,None,Action::Join{target:1},3,false,&mut rng);
        game.act(3,at,None,Action::Join{target:1},4,false,&mut rng);
        assert_eq!(game.role(2),2);assert_eq!(game.role(3),3);
        {
            let f=game.fights.get_mut(&1).unwrap();f.phase=1;f.remaining=10;
            f.members[0].answer=Some((10,100));f.members[1].answer=Some((11,100));
            f.members[2].answer=Some((u16::MAX,0));f.members[2].breaks=2;f.members[2].score=1000;
        }
        game.resolve(1,20,&mut rng);
        assert_eq!(game.fights[&1].remaining,6);
        assert_eq!(game.fights[&1].members.len(),2);assert_eq!(game.role(3),0);
        {
            let f=game.fights.get_mut(&1).unwrap();f.phase=2;f.remaining=1;
            f.members[0].answer=Some((10,120));f.members[1].answer=Some((11,120));
        }
        game.resolve(1,40,&mut rng);
        let a=&game.accounts[&game.tokens[&1]];let h=&game.accounts[&game.tokens[&2]];let r=&game.accounts[&game.tokens[&3]];
        assert_eq!(a.bosses.cleared(),4);assert_eq!(h.bosses.cleared(),4);assert_eq!(r.bosses.cleared(),0);
        assert_eq!(a.regional_parts[2],8);assert_eq!(h.regional_parts[2],8);assert_eq!(r.regional_parts[2],0);
        assert_eq!(a.tackle.refinement_snapshot().1,[0,0,1,0]);assert_eq!(h.tackle.refinement_snapshot().1,[0,0,1,0]);assert_eq!(r.tackle.refinement_snapshot().1,[0;4]);
        assert_eq!(a.bag.last(),Some(&(15000,2800,20)));assert!(h.bag.is_empty());assert!(r.bag.is_empty());
    }
    #[test]
    fn guardian_cores_require_winner_or_qualified_surviving_invited_helper(){
        let mut game=Fishery::default();let mut rng=SplitMix64(143);
        let b=crate::bosses::definition(1).unwrap();let(x,y)=crate::bosses::position(b);
        let at=Place{x,y,layer:1,still:true};
        for id in 1..=4{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();game.accounts.get_mut(&key).unwrap().master_quests.test_grant_permit(1);
        }
        game.act(1,at,None,Action::CastBoss{boss:1},1,false,&mut rng);
        for id in [2,3]{game.act(1,at,Some(at),Action::Invite{target:id},2,false,&mut rng);game.act(id,at,None,Action::Join{target:1},3,false,&mut rng);}
        game.act(4,at,None,Action::Join{target:1},4,false,&mut rng);
        {let f=game.fights.get_mut(&1).unwrap();f.phase=2;f.remaining=1;
            for m in &mut f.members{m.score=if m.id==1{1000}else if m.id==3{0}else{100};m.answer=Some(if m.id==3{(u16::MAX,0)}else{(10+m.id as u16,150)});}
        }
        game.resolve(1,20,&mut rng);
        for id in 1..=4{
            let g=&game.accounts[&game.tokens[&id]];
            let qualified=id<=2;assert_eq!(g.tackle.refinement_snapshot().1[0],u8::from(qualified));
            assert_eq!(g.bosses.cleared(),u8::from(qualified));
            assert!(game.out.iter().any(|(who,v)|*who==id&&v["type"]=="payout"&&v["guardian_core"]==u8::from(qualified)));
        }
    }
    // Shorten phase stamina only: admission, phase transitions, combat
    // resolution, reward eligibility and account persistence use real paths.
    #[test]
    fn every_guardian_normal_and_ascended_rewards_are_role_bound_and_repeat_safe(){
        for boss in 1..=4 {
            let b=crate::bosses::definition(boss).unwrap();
            let (x,y)=crate::bosses::position(b);
            let at=Place{x,y,layer:1,still:true};
            for ascended in [false,true] {
                let mut game=Fishery::default();
                let mut rng=SplitMix64(150+u64::from(boss));
                for id in 1..=4 {
                    game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
                    let key=game.tokens[&id].clone();
                    let g=game.accounts.get_mut(&key).unwrap();
                    g.first_fish=FirstFish::Complete;
                    g.blank=4;g.line=4;g.progression.rank=7;
                    g.master_quests.test_grant_permit(boss);
                    if ascended {
                        g.bosses.clear(b);
                        g.legendary=crate::legendary::Book::dev_mastered();
                    }
                }
                let keys:Vec<_>=(1..=4).map(|id|game.tokens[&id].clone()).collect();
                let cast=||if ascended{Action::CastAscended{boss,mode:Access::Public}}else{Action::CastBoss{boss}};
                let bit=crate::bosses::bit(b);
                let slot=usize::from(boss-1);
                for (attempt,tick) in [1u32,2001].into_iter().enumerate(){
                    game.act(1,at,None,cast(),tick,false,&mut rng);
                    assert_eq!(game.fights[&1].ascended,ascended);
                    assert_eq!(game.fights[&1].remaining,crate::bosses::phase(b,0,ascended).pulls);
                    for id in [2,3] {
                        game.act(1,at,Some(at),Action::Invite{target:id},tick+1,false,&mut rng);
                        game.act(id,at,None,Action::Join{target:1},tick+2,false,&mut rng);
                        assert_eq!(game.role(id),2);
                    }
                    game.act(4,at,None,Action::Join{target:1},tick+3,false,&mut rng);
                    assert_eq!(game.role(4),3);
                    let before:Vec<_>=keys.iter().map(|key|{
                        let g=&game.accounts[key];
                        (g.cash,g.regional_parts,g.bag.len())
                    }).collect();
                    for phase in 0..3 {
                        let f=game.fights.get_mut(&1).unwrap();
                        assert_eq!(f.phase,phase);
                        f.remaining=1;
                        f.attack=crate::combat::Attack::Steady;
                        for m in &mut f.members {
                            // Owner > qualifying helper > rival > noncontributing helper.
                            m.score=match m.id{1=>1000,2=>200,3=>0,_=>100};
                            m.answer=Some(if m.id==3{(u16::MAX,0)}else{(10+m.id as u16,150)});
                        }
                        game.resolve(1,tick+20+u32::from(phase)*20,&mut rng);
                    }
                    assert!(!game.fights.contains_key(&1));
                    assert!(game.roles.is_empty());
                    assert!(game.deadlines.is_empty());
                    for (i,key) in keys.iter().enumerate(){
                        let g=&game.accounts[key];
                        let qualified=i<2;
                        let first=qualified&&!ascended&&attempt==0;
                        let awakened=qualified&&ascended&&attempt==0;
                        let parts=if first{b.first_parts}else if awakened{b.ascended.parts}else{0};
                        let bonus=if first{b.first_coins}else if awakened{b.ascended.coins}else{0};
                        assert_eq!(g.bosses.cleared(),if ascended||qualified{bit}else{0});
                        assert_eq!(g.bosses.ascended(),if ascended&&qualified{bit}else{0});
                        let mut cores=[0;4];if qualified{cores[slot]=attempt as u8+1;}
                        assert_eq!(g.tackle.refinement_snapshot().1,cores);
                        let mut expected_parts=before[i].1;expected_parts[slot]+=parts;
                        assert_eq!(g.regional_parts,expected_parts);
                        assert_eq!(g.bag.len(),before[i].2+usize::from(i==0));
                        if i==0{
                            assert_eq!(g.cash,before[i].0+bonus);
                            assert_eq!(g.bag.last(),Some(&(b.weight,b.value,b.species)));
                        }
                        let payout=game.out.iter().rev().find(|(id,v)|*id==i as u32+1&&v["type"]=="payout");
                        if let Some((_,v))=payout {
                            assert_eq!(v["first_clear"],first);
                            assert_eq!(v["ascended_clear"],awakened);
                            assert_eq!(v["guardian_core"],if qualified{boss}else{0});
                            assert_eq!(g.cash,before[i].0+v["cash"].as_u64().unwrap());
                        }else{assert_eq!(i,2);assert_eq!(g.cash,before[i].0);}
                    }
                    game.out.clear();
                    game.act(1,at,None,cast(),tick+61,false,&mut rng);
                    assert!(!game.fights.contains_key(&1));
                }
                game.disconnect(1);
                game.act(5,at,None,Action::Resume{token:Some(keys[0].clone())},4100,false,&mut rng);
                let g=&game.accounts[&keys[0]];
                assert_eq!(g.bosses.ascended(),if ascended{bit}else{0});
                assert_eq!(g.tackle.refinement_snapshot().1[slot],2);
                assert_eq!(g.bag.len(),2);
            }
        }
    }
    #[test]
    fn regional_final_counterattack_can_cancel_the_catch(){
        let mut game=Fishery::default();let mut rng=SplitMix64(98);
        let b=crate::bosses::definition(4).unwrap();let(x,y)=crate::bosses::position(b);
        let at=Place{x,y,layer:1,still:true};
        for id in 1..=2{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();
            game.accounts.get_mut(&key).unwrap().master_quests.test_grant_permit(4);
        }
        game.act(1,at,None,Action::CastBoss{boss:4},1,false,&mut rng);
        game.act(1,at,Some(at),Action::Invite{target:2},2,false,&mut rng);
        game.act(2,at,None,Action::Join{target:1},3,false,&mut rng);
        {
            let f=game.fights.get_mut(&1).unwrap();f.phase=2;f.remaining=1;
            f.members[0].breaks=1;f.members[0].answer=Some((u16::MAX,0));
            f.members[1].answer=Some((10,150));
        }
        game.resolve(1,20,&mut rng);assert!(!game.fights.contains_key(&1));
        for id in 1..=2{let g=&game.accounts[&game.tokens[&id]];assert_eq!(g.bosses.cleared(),0);assert_eq!(g.tackle.refinement_snapshot().1,[0;4]);assert!(g.bag.is_empty());assert_eq!(game.role(id),0);}
    }
    #[test]
    fn heartgrip_refunds_focus_only_for_verified_counter(){
        let mut game=Fishery::default();let mut rng=SplitMix64(146);
        let i=&crate::harbor::islands()[2];
        let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;g.progression.rank=6;
            g.cash=10000;g.material=200;g.regional_parts=[100;4];g.blueprints=4;g.bosses.clear(crate::bosses::definition(3).unwrap());
            for _ in 0..3{assert!(g.tackle.award_core(3));}assert!(g.tackle.award_abyssal());
            g.master_quests.test_complete(1);g.skill_loadout.equip(0,1,1).unwrap();
        }
        game.act(1,shop,None,Action::ForgeComponent{component:12,revision:4},1,false,&mut rng);
        for rev in 5..=7{game.act(1,shop,None,Action::RefineComponent{component:12,revision:rev},rev,false,&mut rng);}
        game.act(1,shop,None,Action::ForgeComponent{component:16,revision:8},8,false,&mut rng);
        game.act(1,shop,None,Action::EquipComponent{slot:3,component:16,revision:9},9,false,&mut rng);
        let deep=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,deep,None,Action::Cast,10,false,&mut rng);
        {let f=game.fights.get_mut(&1).unwrap();assert_eq!(f.members[0].skills.focus,72);assert_eq!(f.members[0].combat.endurance_max,118);
            f.attack=crate::combat::Attack::Dive;let m=&mut f.members[0];m.skills.focus=40;m.combat.select(crate::combat::Tactic::Release);m.answer=Some((10,150));}
        game.resolve(1,30,&mut rng);
        {let f=game.fights.get_mut(&1).unwrap();assert_eq!(f.members[0].skills.focus,63);assert!(f.members[0].combat.opening);
            f.attack=crate::combat::Attack::Dive;let m=&mut f.members[0];m.combat.select(crate::combat::Tactic::Release);m.answer=Some((u16::MAX,0));}
        game.resolve(1,50,&mut rng);assert_eq!(game.fights[&1].members[0].skills.focus,63);
    }
    #[test]
    fn leviathan_relics_require_qualified_surviving_contribution_and_repeat_clears(){
        let mut game=Fishery::default();let mut rng=SplitMix64(144);
        let deep=Place{x:1050.,y:1050.,layer:2,still:true};
        for id in 1..=4{
            game.act(id,deep,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();let g=game.accounts.get_mut(&key).unwrap();
            g.qualify_for_depths();g.line=4;
        }
        let key=game.tokens[&1].clone();
        for (round,tick) in [1u32,100].into_iter().enumerate(){
            game.act(1,deep,None,Action::Cast,tick,false,&mut rng);
            assert_eq!(game.fights[&1].species,crate::species::LEVIATHAN);
            for id in [2,3]{game.act(1,deep,Some(deep),Action::Invite{target:id},tick+1,false,&mut rng);game.act(id,deep,None,Action::Join{target:1},tick+2,false,&mut rng);}
            game.act(4,deep,None,Action::Join{target:1},tick+3,false,&mut rng);
            {let f=game.fights.get_mut(&1).unwrap();f.phase=4;f.remaining=1;f.attack=crate::combat::Attack::FinalCast;
                for m in &mut f.members{m.score=if m.id==1{1000}else if m.id==3{0}else{100};
                    m.answer=Some(if m.id==3{(u16::MAX,0)}else{(10+m.id as u16,150)});}
            }
            game.resolve(1,tick+20,&mut rng);
            for id in 1..=4{
                let g=&game.accounts[&game.tokens[&id]];let qualified=id<=2;
                assert_eq!(g.tackle.relic_snapshot(),if qualified{(15,round as u8+1,round as u32+1)}else{(0,0,0)});
                let payout=&game.out.iter().rev().find(|(who,v)|*who==id&&v["type"]=="payout").unwrap().1;
                assert_eq!(payout["abyssal_essence"],qualified);
                assert_eq!(payout["new_schematics"],qualified&&round==0);
            }
        }
        game.disconnect(1);game.act(5,deep,None,Action::Resume{token:Some(key.clone())},130,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==5&&v["type"]=="relics"&&v["record"]==json!([15,2,2])));
    }
    #[test]
    fn skiff_modules_are_market_bound_and_effects_are_surface_only(){
        let mut game=Fishery::default();let mut rng=SplitMix64(147);
        let i=&crate::harbor::islands()[0];
        let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;g.cash=2000;g.material=50;}
        let pier=Place{x:9812.5,..dock()};assert!(pier.dock());assert!(!pier.shop());
        game.act(1,pier,None,Action::BuySkiffItem{item:2,revision:0},1,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,2000);
        game.act(1,shop,None,Action::BuySkiffItem{item:2,revision:0},2,false,&mut rng);
        game.act(1,shop,None,Action::BuySkiffItem{item:2,revision:0},3,false,&mut rng);
        game.act(1,shop,None,Action::EquipSkiffItem{slot:0,item:2,revision:1},4,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.skiff.snapshot()),(1780,42,(2,2,0,2)));
        assert_eq!(g.combat_line(1).tension,12);
        for layer in [0,2,3]{assert_eq!(g.combat_line(layer).tension,20);}
        game.act(1,shop,None,Action::BuySkiffItem{item:3,revision:2},5,false,&mut rng);
        game.act(1,shop,None,Action::EquipSkiffItem{slot:0,item:3,revision:3},6,false,&mut rng);
        // Existing regional boss location is a valid surface-water cast point.
        let b=crate::bosses::definition(1).unwrap();let (x,y)=crate::bosses::position(b);
        let surface=Place{x,y,layer:1,still:true};
        game.act(1,surface,None,Action::Cast,7,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].recovery.limit(),3);
        assert_eq!(game.fights[&1].members[0].combat.tension,20);
        // The owner's locker does not grant the helper a third recovery.
        game.act(9,surface,None,Action::Resume{token:None},7,false,&mut rng);
        game.act(1,surface,Some(surface),Action::Invite{target:9},7,false,&mut rng);
        game.act(9,surface,None,Action::Join{target:1},7,false,&mut rng);
        assert_eq!(game.fights[&1].members[1].recovery.limit(),2);
        game.act(1,shop,None,Action::EquipSkiffItem{slot:0,item:2,revision:4},8,false,&mut rng);
        assert_eq!(game.accounts[&key].skiff.snapshot(),(6,3,0,4));
        game.act(1,surface,None,Action::Leave,9,false,&mut rng);
        let deep=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,deep,None,Action::Cast,10,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].recovery.limit(),2);
        game.act(1,deep,None,Action::Leave,11,false,&mut rng);
        game.accounts.get_mut(&key).unwrap().ferry_ticket=Some(1);
        game.act(1,shop,None,Action::BuySkiffItem{item:4,revision:4},12,false,&mut rng);
        game.act(1,shop,None,Action::EquipSkiffItem{slot:0,item:2,revision:4},12,false,&mut rng);
        assert_eq!(game.accounts[&key].skiff.snapshot(),(6,3,0,4));
        game.accounts.get_mut(&key).unwrap().ferry_ticket=None;
        game.act(1,shop,None,Action::BuySkiffItem{item:4,revision:4},12,false,&mut rng);
        game.act(1,shop,None,Action::EquipSkiffItem{slot:0,item:4,revision:5},13,false,&mut rng);
        game.act(1,shop,None,Action::BuySkiffItem{item:5,revision:6},14,false,&mut rng);
        game.act(1,shop,None,Action::EquipSkiffItem{slot:1,item:5,revision:7},15,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!(g.starting_focus(1),70);assert_eq!(g.starting_focus(2),60);
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(key.clone())},16,false,&mut rng);
        assert_eq!(game.accounts[&key].skiff.snapshot(),(30,4,5,8));
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="skiff"&&v["record"]==json!([30,4,5,8])));
    }
    #[test]
    fn mythical_component_crafting_and_equipping_are_market_bound_and_atomic(){
        let mut game=Fishery::default();let mut rng=SplitMix64(145);
        let i=&crate::harbor::islands()[0];
        let shop=Place{x:(i.cx as f32+6.5)*25.,y:(i.cy as f32-1.5)*25.,layer:3,still:true};
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.first_fish=FirstFish::Complete;g.progression.rank=6;g.blank=4;g.line=4;
            g.cash=10000;g.material=200;g.regional_parts=[100;4];g.blueprints=1;g.bosses.clear(crate::bosses::definition(1).unwrap());
            for _ in 0..3{assert!(g.tackle.award_core(1));}
            for _ in 0..2{assert!(g.tackle.award_abyssal());}
        }
        game.act(1,shop,None,Action::ForgeComponent{component:13,revision:5},1,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,10000);
        game.act(1,shop,None,Action::ForgeComponent{component:3,revision:5},2,false,&mut rng);
        for rev in 6..=8{game.act(1,shop,None,Action::RefineComponent{component:3,revision:rev},rev,false,&mut rng);}
        game.act(1,dock(),None,Action::ForgeComponent{component:13,revision:9},9,false,&mut rng);
        assert_eq!(game.accounts[&key].tackle.relic_snapshot(),(15,2,9));
        game.act(1,shop,None,Action::ForgeComponent{component:13,revision:9},10,false,&mut rng);
        game.act(1,shop,None,Action::ForgeComponent{component:13,revision:9},11,false,&mut rng);
        game.act(1,shop,None,Action::EquipComponent{slot:0,component:13,revision:10},12,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.regional_parts[0]),(3860,36,26));
        assert_eq!(g.tackle.snapshot(6),(4100,[13,0,0,0],11,6));assert_eq!(g.tackle.refinement_snapshot(),(48,[0;4]));
        assert_eq!(g.tackle.relic_snapshot(),(15,1,11));
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(key.clone())},13,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="relics"&&v["record"]==json!([15,1,11])));
        assert_eq!(game.accounts[&key].tackle.success(120,true,100,5),(100,7));
    }
    #[test]
    fn ordinary_and_leviathan_final_round_require_surviving_lines() {
        for species in [1, crate::species::LEVIATHAN] {
            for owner_snaps in [true, false] {
                let mut game = Fishery::default();
                let mut rng = SplitMix64(102);
                let at = dock();
                game.act(1, at, None, Action::Cast, 0, false, &mut rng);
                game.act(2, at, None, Action::Join { target: 1 }, 1, false, &mut rng);
                {
                    let f=game.fixture_species(1,species);
                    
                    f.weight = if species == crate::species::LEVIATHAN { 1_000_000 } else { 100 };
                    f.phase = if species==crate::species::LEVIATHAN{4}else{2};
                    if species==crate::species::LEVIATHAN{f.combat=crate::combat::Profile::for_species(species);f.attack=crate::combat::Attack::FinalCast;}
                    f.remaining = 1;
                    f.members[1].score = 10_000;
                    let snapped = if owner_snaps { 0 } else { 1 };
                    f.members[snapped].breaks = 2;
                    f.members[snapped].answer = Some((u16::MAX, 0));
                    f.members[1-snapped].answer = Some((10, 150));
                }
                game.resolve(1, 20, &mut rng);
                assert!(!game.fights.contains_key(&1));
                assert_eq!(game.role(1), 0);
                assert_eq!(game.role(2), 0);
                let owner = &game.accounts[&game.tokens[&1]];
                let rival = &game.accounts[&game.tokens[&2]];
                assert_eq!(owner.bag.len(), if owner_snaps { 0 } else { 1 });
                assert!(rival.bag.is_empty());
                assert_eq!(rival.cash, 0);
                assert_eq!(rival.tackle.relic_snapshot(),(0,0,0));
                assert_eq!(owner.tackle.relic_snapshot().1,u8::from(species==crate::species::LEVIATHAN&&!owner_snaps));
                assert!(!game.out.iter().any(|(id, m)| *id == 2 && m["type"] == "payout"));
            }
        }
    }
    #[test]
    fn advanced_skill_chain_uses_only_previous_applied_round(){
        let mut game=Fishery::default();let mut rng=SplitMix64(136);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;
            for id in [1,5,9,17]{g.master_quests.test_complete(id);}
            g.progression.school_xp[0]=30;g.progression.technique_xp[4]=15;
            let mask=g.learned_skills();g.skill_loadout.equip(0,5,mask).unwrap();g.skill_loadout.equip(1,13,mask).unwrap();g.skill_loadout.equip(2,17,mask).unwrap();
        }
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        let round=game.fights[&1].round;
        game.act(1,at,None,Action::UseSkill{round,skill:13},2,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].skills.armed,0);
        game.act(1,at,None,Action::UseSkill{round,skill:17},3,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].skills.armed,0);
        {let m=&mut game.fights.get_mut(&1).unwrap().members[0];m.skills.streak=2;}
        game.act(1,at,None,Action::UseSkill{round,skill:5},4,false,&mut rng);
        game.fights.get_mut(&1).unwrap().members[0].answer=Some((10,150));
        game.resolve(1,20,&mut rng);
        let round=game.fights[&1].round;assert_eq!(game.fights[&1].members[0].skills.last_applied,5);
        game.act(1,at,None,Action::UseSkill{round,skill:13},21,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].skills.armed,13);
        {let f=game.fights.get_mut(&1).unwrap();f.phase=4;f.attack=crate::combat::Attack::FinalCast;f.remaining=1;f.members[0].answer=Some((10,150));}
        game.resolve(1,40,&mut rng);
        assert_eq!(game.accounts[&key].progression.technique_xp[12],8);
        assert_eq!(game.accounts[&key].progression.technique_xp[4],23);
        assert_eq!(game.accounts[&key].bag.last().unwrap().2,17);
    }
    #[test]
    fn mastery_collection_claim_uses_real_unlocks_and_restores_on_resume(){
        let mut game=Fishery::default();let mut rng=SplitMix64(1043);let at=dock();
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&key).unwrap();
            g.first_fish=FirstFish::Complete;g.progression.rank=4;g.progression.school_xp=[150;4];g.progression.technique_xp=[75;crate::skills::COUNT];
            for q in [1,5,9,17]{g.master_quests.test_complete(q);}
        }
        let claim=|request|Action::ClaimMasteryCollection{collection:1,request};
        game.act(1,at,None,claim(1),20,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,0);
        {let g=game.accounts.get_mut(&key).unwrap();g.master_quests.test_complete(21);g.progression.technique_xp[20]=74;}
        game.act(1,at,None,claim(2),40,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,0);
        game.accounts.get_mut(&key).unwrap().progression.technique_xp[20]=75;
        game.act(1,Place{still:false,..at},None,claim(3),60,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,0);
        game.act(1,at,None,Action::Cast,80,false,&mut rng);
        game.act(1,at,None,claim(4),81,false,&mut rng);
        assert_eq!(game.accounts[&key].cash,0);game.leave(1);
        game.act(1,at,None,claim(5),101,false,&mut rng);
        game.act(1,at,None,claim(6),121,false,&mut rng);
        {let g=&game.accounts[&key];assert_eq!((g.cash,g.material,g.regional_parts,g.mastery_collections.claimed()),(300,8,[4,0,0,0],1));}
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key.clone())},140,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="legendary_titles"&&v["mastery_collections"]==1));
    }
    #[test]
    fn account_mastery_evolves_after_settlement_and_survives_reconnect(){
        let mut game=Fishery::default();let mut rng=SplitMix64(139);let at=dock();
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&key).unwrap();g.master_quests.test_complete(1);
            g.skill_loadout.equip(0,1,1).unwrap();g.progression.technique_xp[0]=74;
        }
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        let round=game.fights[&1].round;
        game.act(1,at,None,Action::UseSkill{round,skill:1},2,false,&mut rng);
        assert!(!game.fights[&1].members[0].skills.armed_evolved);
        {
            let f=game.fixture_species(1,1);f.weight=200;f.remaining=1;
            f.members[0].answer=Some((10,100));
        }
        game.resolve(1,20,&mut rng);
        assert_eq!(game.accounts[&key].progression.technique_xp[0],75);
        assert!(game.out.iter().any(|(id,v)|*id==1&&v["type"]=="payout"&&v["perfected"]==1));
        assert!(game.out.iter().any(|(id,v)|*id==1&&v["type"]=="skill_result"&&v["evolved"]==false));
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key.clone())},21,false,&mut rng);
        game.act(2,at,None,Action::Cast,22,false,&mut rng);
        let round=game.fights[&2].round;
        game.act(2,at,None,Action::UseSkill{round,skill:1},23,false,&mut rng);
        {
            let f=game.fights.get_mut(&2).unwrap();assert!(f.members[0].skills.armed_evolved);
            f.remaining=10;f.members[0].answer=Some((10,100));
        }
        game.resolve(2,40,&mut rng);
        assert_eq!(game.fights[&2].members[0].score,150);
        assert!(!game.fights[&2].members[0].skills.armed_evolved);
        assert!(game.out.iter().any(|(id,v)|*id==2&&v["type"]=="skill_result"&&v["evolved"]==true));
    }
    #[test]
    fn forbidden_backlash_settles_before_payout_and_bit_31_earns_mastery(){
        let mut game=Fishery::default();let mut rng=SplitMix64(138);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;
            for id in [4,8,12,20,24,42]{g.master_quests.test_complete(id);}
            g.progression.rank=7;g.progression.school_xp=[75,0,0,150];g.progression.technique_xp[11]=35;
            // Technique 24 must itself be learned, including its prerequisite.
            g.progression.technique_xp[23]=35;
            let mask=g.learned_skills();assert_ne!(mask&(1u32<<31),0);
            g.skill_loadout.equip(0,32,mask).unwrap();
        }
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        let round=game.fights[&1].round;
        {
            let f=game.fights.get_mut(&1).unwrap();f.phase=2;f.remaining=1;
            let m=&mut f.members[0];m.skills.focus=100;m.skills.streak=3;m.breaks=5;
        }
        game.act(1,at,None,Action::UseSkill{round,skill:32},2,false,&mut rng);
        game.fights.get_mut(&1).unwrap().members[0].answer=Some((10,144));
        game.resolve(1,20,&mut rng);
        assert!(!game.fights.contains_key(&1));assert!(game.accounts[&key].bag.is_empty());
        assert_eq!(game.accounts[&key].progression.technique_xp[31],0);
        game.act(1,at,None,Action::Cast,21,false,&mut rng);
        let round=game.fights[&1].round;
        {
            let f=game.fights.get_mut(&1).unwrap();f.phase=4;f.attack=crate::combat::Attack::FinalCast;f.remaining=1;
            let m=&mut f.members[0];m.skills.focus=100;m.skills.streak=3;
        }
        game.act(1,at,None,Action::UseSkill{round,skill:32},22,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].skills.armed,32);
        game.fights.get_mut(&1).unwrap().members[0].answer=Some((10,150));
        game.resolve(1,40,&mut rng);
        assert_eq!(game.accounts[&key].progression.technique_xp[31],8);
        assert_eq!(game.accounts[&key].bag.last().unwrap().2,17);
    }
    #[test]
    fn highest_technique_id_unlocks_equips_and_earns_mastery(){
        let mut game=Fishery::default();let mut rng=SplitMix64(137);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;
            for id in [4,8,12,20,24]{g.master_quests.test_complete(id);}
            g.progression.rank=4;g.progression.school_xp[3]=75;
            g.progression.technique_xp[11]=14;
        }
        game.act(1,at,None,Action::EquipSkill{slot:0,skill:24},1,false,&mut rng);
        assert_eq!(game.accounts[&key].skill_loadout.slots()[0],0);
        game.accounts.get_mut(&key).unwrap().progression.technique_xp[11]=15;
        game.act(1,at,None,Action::EquipSkill{slot:0,skill:24},2,false,&mut rng);
        assert_eq!(game.accounts[&key].skill_loadout.slots()[0],24);
        assert_ne!(game.accounts[&key].learned_skills()&(1u32<<23),0);
        game.act(1,at,None,Action::Cast,3,false,&mut rng);
        let round=game.fights[&1].round;
        {let f=game.fights.get_mut(&1).unwrap();f.phase=4;f.attack=crate::combat::Attack::FinalCast;f.remaining=1;
            let m=&mut f.members[0];m.skills.focus=100;m.skills.streak=1;}
        game.act(1,at,None,Action::UseSkill{round,skill:24},4,false,&mut rng);
        assert_eq!(game.fights[&1].members[0].skills.armed,24);
        game.fights.get_mut(&1).unwrap().members[0].answer=Some((10,150));
        game.resolve(1,20,&mut rng);
        assert_eq!(game.accounts[&key].progression.technique_xp[23],8);
        assert_eq!(game.accounts[&key].bag.last().unwrap().2,17);
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key.clone())},21,false,&mut rng);
        assert_eq!(game.accounts[&key].skill_loadout.slots()[0],24);
        assert_eq!(game.accounts[&key].progression.technique_xp[23],8);
    }
    #[test]
    fn attack_telegraph_and_opening_are_authoritative_personal_and_round_bound(){
        use crate::combat::{Attack,Tactic,Reaction};
        let mut game=Fishery::default();let mut rng=SplitMix64(134);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        for id in 1..=2{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();let g=game.accounts.get_mut(&key).unwrap();
            g.qualify_for_depths();g.line=4;
        }
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        game.act(1,at,Some(at),Action::Invite{target:2},2,false,&mut rng);
        game.act(2,at,None,Action::Join{target:1},3,false,&mut rng);
        for tick in [20,40]{
            let f=game.fights.get_mut(&1).unwrap();assert_eq!(f.attack,Attack::Steady);
            for m in &mut f.members{m.answer=Some((10,150));}
            game.resolve(1,tick,&mut rng);
        }
        let round=game.fights[&1].round;assert_eq!(game.fights[&1].attack,Attack::Dive);
        assert!(game.out.iter().any(|(id,m)|*id==1&&m["type"]=="fight"&&m["round"]==round&&m["combat"]["attack"]=="dive"));
        game.act(1,at,None,Action::Tactic{round,tactic:Tactic::Release},41,false,&mut rng);
        {
            let f=game.fights.get_mut(&1).unwrap();for m in &mut f.members{m.answer=Some((10,150));}
        }
        game.resolve(1,60,&mut rng);
        {
            let f=game.fights.get_mut(&1).unwrap();assert_eq!(f.attack,Attack::Steady);
            assert!(f.members[0].combat.opening);assert!(!f.members[1].combat.opening);
            assert_eq!(f.members[0].combat.reaction,Reaction::Countered);
            assert_eq!(f.members[1].combat.reaction,Reaction::Pressured);
            f.remaining=20;for m in &mut f.members{m.answer=Some((10,150));}
        }
        game.resolve(1,80,&mut rng);
        let f=&game.fights[&1];assert_eq!(f.remaining,20-2*crate::balance::rod_pulls(4,150)-1);
        assert_eq!(f.members[0].combat.reaction,Reaction::Exposed);assert!(!f.members[0].combat.opening);
    }
    #[test]
    fn combat_release_suppresses_offense_and_repairs_precede_overload(){
        use crate::combat::Tactic;
        let mut game=Fishery::default();let mut rng=SplitMix64(132);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;
            g.master_quests.test_complete(1);g.master_quests.test_complete(6);
            g.skill_loadout.equip(0,1,33).unwrap();g.skill_loadout.equip(1,6,33).unwrap();}
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        let round=game.fights[&1].round;
        game.act(1,at,None,Action::Tactic{round,tactic:Tactic::Release},2,false,&mut rng);
        game.act(1,at,None,Action::UseSkill{round,skill:1},3,false,&mut rng);
        game.fights.get_mut(&1).unwrap().members[0].answer=Some((10,150));
        game.resolve(1,20,&mut rng);
        {let f=&game.fights[&1];assert_eq!(f.remaining,crate::balance::leviathan_pulls(0));assert_eq!(f.members[0].score,10);assert_eq!(f.members[0].applied_skills,0);}
        let round=game.fights[&1].round;
        game.act(1,at,None,Action::UseSkill{round,skill:6},21,false,&mut rng);
        {let m=&mut game.fights.get_mut(&1).unwrap().members[0];m.combat.tension=95;m.answer=Some((10,150));}
        game.resolve(1,40,&mut rng);
        let f=&game.fights[&1];assert_eq!(f.members[0].breaks,1);
        assert!(f.members[0].combat.last_overload);assert_eq!(f.members[0].applied_skills,0);
    }
    #[test]
    fn combat_tactics_lock_and_resources_survive_phase_transitions(){
        use crate::combat::Tactic;
        let mut game=Fishery::default();let mut rng=SplitMix64(131);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;}
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        let round=game.fights[&1].round;
        game.act(1,at,None,Action::Tactic{round:round+1,tactic:Tactic::Release},2,false,&mut rng);
        assert!(!game.fights[&1].members[0].combat.chosen);
        game.act(1,at,None,Action::Tactic{round,tactic:Tactic::Release},3,false,&mut rng);
        game.act(1,at,None,Action::Tactic{round,tactic:Tactic::Reel},4,false,&mut rng);
        {
            let f=game.fights.get_mut(&1).unwrap();let m=&mut f.members[0];
            assert_eq!(m.combat.tactic,Tactic::Release);m.combat.tension=80;m.combat.endurance=10;m.answer=Some((10,150));
        }
        game.resolve(1,20,&mut rng);
        {let f=&game.fights[&1];assert_eq!(f.remaining,crate::balance::leviathan_pulls(0));assert_eq!(f.members[0].score,10);
            assert_eq!(f.members[0].combat.tension,45);assert_eq!(f.members[0].combat.endurance,40);
            assert!(!f.members[0].combat.chosen);}
        {
            let f=game.fights.get_mut(&1).unwrap();f.remaining=1;f.members[0].answer=Some((10,150));
        }
        game.resolve(1,40,&mut rng);
        {let f=&game.fights[&1];assert_eq!((f.phase,f.remaining,f.phase_max),(1,crate::balance::leviathan_pulls(1),crate::balance::leviathan_pulls(1)));
            assert_eq!((f.members[0].combat.tension,f.members[0].combat.endurance),(53,30));}
        {
            let f=game.fights.get_mut(&1).unwrap();f.phase=2;f.remaining=1;
            let m=&mut f.members[0];m.breaks=6;m.combat.tension=95;m.answer=Some((10,150));
        }
        game.resolve(1,60,&mut rng);assert!(!game.fights.contains_key(&1));assert!(game.accounts[&key].bag.is_empty());
        assert!(game.out.iter().any(|(id,m)|*id==1&&m["type"]=="ended"));
    }
    #[test]
    fn mastery_is_awarded_at_settlement_and_stance_cannot_change_midfight(){
        let mut game=Fishery::default();let mut rng=SplitMix64(126);let at=dock();
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&key).unwrap();
            g.master_quests.test_complete(1);
            g.skill_loadout.equip(0,1,1).unwrap();
            g.progression.school_xp[0]=9;
            g.progression.technique_xp[0]=4;
        }
        game.act(1,at,None,Action::SetStance{revision:0,school:1},1,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.stance,0);
        game.act(1,at,None,Action::Cast,2,false,&mut rng);
        {
            let f=game.fixture_species(1,1);f.weight=200;f.remaining=1;
            f.members[0].answer=Some((10,150));f.members[0].applied_skills=1;
        }
        game.resolve(1,20,&mut rng);
        assert_eq!(game.accounts[&key].progression.school_xp[0],10);
        assert_eq!(game.accounts[&key].progression.technique_xp[0],5);
        game.act(1,at,None,Action::SetStance{revision:0,school:1},21,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.stance,1);
        game.act(1,at,None,Action::Cast,22,false,&mut rng);
        game.act(1,at,None,Action::SetStance{revision:1,school:0},23,false,&mut rng);
        let round=game.fights[&1].round;
        game.act(1,at,None,Action::UseSkill{round,skill:1},24,false,&mut rng);
        {
            let f=game.fights.get_mut(&1).unwrap();
            assert_eq!(f.members[0].skills.focus,41);
            f.remaining=10;f.members[0].answer=Some((10,150));
        }
        game.resolve(1,40,&mut rng);
        assert_eq!(game.fights[&1].remaining,8);
        assert_eq!(game.accounts[&key].progression.stance,1);
        assert_eq!(game.accounts[&key].progression.school_xp[0],10);
        game.leave(1);
        assert_eq!(game.accounts[&key].progression.technique_xp[0],5);
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key.clone())},41,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.stance,1);
        assert_eq!(game.accounts[&key].progression.build_revision,1);
    }
    #[test]
    fn allocated_attributes_affect_encounters_but_not_failed_checks() {
        let mut game=Fishery::default();let mut rng=SplitMix64(125);let at=dock();
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&key).unwrap();
            g.progression.rank=8;
            g.skill_loadout.equip(0,1,1).unwrap();
        }
        game.act(1,at,None,Action::SetBuild{revision:0,attributes:[4,4,4,8,4]},1,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.attributes,[4,4,4,8,4]);
        game.act(1,at,None,Action::SetBuild{revision:0,attributes:[8,0,0,0,0]},2,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.build_revision,1);
        game.act(1,at,None,Action::Cast,3,false,&mut rng);
        game.act(1,at,None,Action::SetBuild{revision:1,attributes:[0;5]},4,false,&mut rng);
        {
            let f=game.fights.get_mut(&1).unwrap();
            assert_eq!(f.members[0].skills.focus,84);
            f.remaining=10;f.members[0].answer=Some((10,150));
            f.members[0].skills.focus=60;
        }
        game.resolve(1,20,&mut rng);
        let f=&game.fights[&1];
        assert_eq!(f.remaining,8);assert_eq!(f.members[0].score,178);
        assert_eq!(f.members[0].skills.focus,79);
        {
            let f=game.fights.get_mut(&1).unwrap();
            f.members[0].breaks=2;f.members[0].answer=Some((u16::MAX,0));
        }
        game.resolve(1,40,&mut rng);
        let f=&game.fights[&1];
        assert_eq!(f.remaining,8);assert_eq!(f.members[0].breaks,3);
        assert_eq!(f.members[0].misses,1);assert_eq!(f.members[0].score,178);
        game.resolve(1,60,&mut rng);
        assert!(!game.fights.contains_key(&1));
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(key.clone())},61,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.attributes,[4,4,4,8,4]);
    }
    #[test]
    fn completed_catches_credit_progression_and_reconnect_without_replay() {
        let mut game=Fishery::default();let mut rng=SplitMix64(120);let at=dock();
        game.act(2,at,None,Action::Resume{token:None},0,false,&mut rng);
        game.act(1,at,None,Action::Cast,0,false,&mut rng);
        game.act(1,at,Some(at),Action::Invite{target:2},1,false,&mut rng);
        game.act(2,at,None,Action::Join{target:1},2,false,&mut rng);
        game.act(3,at,None,Action::Join{target:1},3,false,&mut rng);
        let (round,start)={
            let f=game.fixture_species(1,1);
            f.weight=200;f.remaining=1;
            f.members[0].answer=Some((10,150));
            f.members[1].answer=Some((11,100));
            f.members[2].answer=Some((u16::MAX,0));
            (f.round,f.start)
        };
        game.resolve(1,20,&mut rng);
        let key=game.tokens[&1].clone();
        let helper=game.tokens[&2].clone();
        let rival=game.tokens[&3].clone();
        assert_eq!(game.accounts[&key].progression.xp,13);
        assert_eq!(game.accounts[&key].progression.best,200);
        assert_eq!(game.accounts[&key].progression.catches,1);
        assert!(game.accounts[&helper].progression.xp>0);
        assert_eq!(game.accounts[&helper].progression.crew_best,200);
        assert_eq!(game.accounts[&rival].progression.xp,0);
        game.act(1,at,None,Action::Check{round,log:vec![[10,0]]},start+10,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.xp,13);
        game.act(1,at,None,Action::Cast,30,false,&mut rng);
        game.leave(1);
        assert_eq!(game.accounts[&key].progression.xp,13);
        game.disconnect(1);
        game.act(4,at,None,Action::Resume{token:Some(key.clone())},31,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.xp,13);
        assert!(game.out.iter().any(|(id,m)|*id==4&&m["type"]=="progression"&&m["record"]["xp"]==13));
        game.act(4,at,None,Action::Breakthrough{rank:1},32,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.rank,0);
        game.accounts.get_mut(&key).unwrap().progression.xp=80;
        game.act(4,Place{still:false,..at},None,Action::Breakthrough{rank:1},33,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.rank,0);
        game.act(4,at,None,Action::Breakthrough{rank:1},34,false,&mut rng);
        game.act(4,at,None,Action::Breakthrough{rank:1},35,false,&mut rng);
        assert_eq!(game.accounts[&key].progression.rank,1);
        assert_eq!(game.accounts[&key].progression.xp,80);
    }
    #[test]
    fn commission_charges_the_shared_upgrade_price_exactly_once() {
        let mut game=Fishery::default();let mut rng=SplitMix64(103);let shop=dock();
        game.act(1,shop,None,Action::Resume{token:None},0,false,&mut rng);
        let token=game.tokens[&1].clone();
        let craft=||Action::Craft{part:"blank".into()};
        {
            let g=game.accounts.get_mut(&token).unwrap();
            let cost=crate::balance::upgrade(1).unwrap();
            g.blank=1;g.cash=cost.coins-1;g.material=cost.materials;
        }
        game.act(1,shop,None,craft(),1,false,&mut rng);
        assert!(game.accounts[&token].craft.is_none());
        game.accounts.get_mut(&token).unwrap().cash+=1;
        game.act(1,shop,None,craft(),2,false,&mut rng);
        game.act(1,shop,None,craft(),3,false,&mut rng);
        assert_eq!((game.accounts[&token].cash,game.accounts[&token].material),(0,0));
        game.act(1,shop,None,Action::Claim,101,false,&mut rng);
        assert_eq!(game.accounts[&token].blank,1);
        game.act(1,shop,None,Action::Claim,102,false,&mut rng);
        game.act(1,shop,None,Action::Claim,103,false,&mut rng);
        assert_eq!(game.accounts[&token].blank,2);
        assert!(game.accounts[&token].craft.is_none());
    }
    #[test]
    fn leviathan_phase_budgets_follow_shared_tuning() {
        let mut game=Fishery::default();let mut rng=SplitMix64(104);
        let place=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,place,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;}
        game.act(1,place,None,Action::Cast,1,false,&mut rng);
        assert_eq!(game.fights[&1].species,crate::species::LEVIATHAN);
        assert_eq!(game.fights[&1].remaining,crate::balance::leviathan_pulls(0));
        for phase in 0..crate::balance::LEVIATHAN_PHASES-1 {
            let pulls=crate::balance::leviathan_pulls(phase+1);
            let fight=game.fights.get_mut(&1).unwrap();
            assert_eq!(fight.phase,phase);fight.remaining=1;fight.members[0].answer=Some((10,150));
            game.resolve(1,20+u32::from(phase)*20,&mut rng);
            assert_eq!(game.fights[&1].remaining,pulls);
        }
        let fight=game.fights.get_mut(&1).unwrap();
        assert_eq!(fight.phase,4);fight.remaining=1;fight.members[0].answer=Some((10,150));
        game.resolve(1,100,&mut rng);
        assert_eq!(game.fights[&1].remaining,1);assert!(game.accounts[&key].bag.is_empty());
        {let f=game.fights.get_mut(&1).unwrap();assert_eq!(f.attack,crate::combat::Attack::FinalCast);f.members[0].answer=Some((10,150));}
        game.resolve(1,120,&mut rng);
        assert_eq!(game.accounts[&key].bag.last(),Some(&(1_000_000,10_000,17)));
    }
    #[test]
    fn leviathan_final_gate_requires_the_owner_not_a_helper_and_cannot_pay_early(){
        use crate::combat::{Attack,Tactic};
        let mut game=Fishery::default();let mut rng=SplitMix64(902);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        for id in 1..=2{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let key=game.tokens[&id].clone();let g=game.accounts.get_mut(&key).unwrap();
            g.qualify_for_depths();g.line=4;
        }
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        game.act(1,at,Some(at),Action::Invite{target:2},2,false,&mut rng);
        game.act(2,at,None,Action::Join{target:1},3,false,&mut rng);
        assert_eq!(game.role(2),2);
        let key=game.tokens[&1].clone();
        {
            let f=game.fights.get_mut(&1).unwrap();f.phase=4;f.remaining=1;f.attack=Attack::FinalCast;
            f.members[0].combat.select(Tactic::Release);
            for m in &mut f.members{m.answer=Some((10,150));}
        }
        game.resolve(1,20,&mut rng);
        assert_eq!(game.fights[&1].remaining,1);assert!(game.accounts[&key].bag.is_empty());
        assert_eq!(game.accounts[&key].tackle.relic_snapshot(),(0,0,0));
        {
            let f=game.fights.get_mut(&1).unwrap();f.attack=Attack::FinalCast;
            f.members[0].combat.endurance=29;
            for m in &mut f.members{m.answer=Some((10,150));}
        }
        game.resolve(1,40,&mut rng);
        assert_eq!(game.fights[&1].remaining,1);
        {
            let f=game.fights.get_mut(&1).unwrap();f.attack=Attack::FinalCast;
            f.members[0].combat.endurance=60;f.members[0].combat.tension=20;
            for m in &mut f.members{m.answer=Some((10,150));}
        }
        game.resolve(1,60,&mut rng);
        assert!(!game.fights.contains_key(&1));assert_eq!(game.accounts[&key].bag.last(),Some(&(1_000_000,10_000,17)));
        assert_eq!(game.accounts[&key].tackle.relic_snapshot().1,1);
    }
    #[test]
    fn crown_solo_proof_uses_settlement_and_claim_survives_reconnect(){
        use crate::combat::Attack;
        let mut game=Fishery::default();let mut rng=SplitMix64(906);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        for id in 1..=2{
            game.act(id,at,None,Action::Resume{token:None},0,false,&mut rng);
            let k=game.tokens[&id].clone();let g=game.accounts.get_mut(&k).unwrap();
            g.qualify_for_depths();g.line=4;
        }
        let key=game.tokens[&1].clone();
        {
            let g=game.accounts.get_mut(&key).unwrap();g.progression.rank=8;g.progression.school_xp=[150;4];
            for id in 1..=4{let b=crate::bosses::definition(id).unwrap();g.bosses.clear(b);assert!(g.bosses.award_ascended(b,&mut g.cash,&mut g.regional_parts[(id-1) as usize]));}
            assert_eq!(g.crown.mask(&g.progression,g.bosses.ascended(),true),7);
        }
        game.act(1,at,None,Action::CrownClaim,1,false,&mut rng);
        assert_eq!(game.accounts[&key].crown.mask(&game.accounts[&key].progression,15,true),7);
        for (tick,joined) in [(2,true),(50,false)]{
            game.act(1,at,None,Action::Cast,tick,false,&mut rng);
            if joined{game.act(2,at,None,Action::Join{target:1},tick+1,false,&mut rng);assert_ne!(game.role(2),0);game.leave(2);}
            game.act(1,at,None,Action::CrownClaim,tick+2,false,&mut rng);
            {let f=game.fights.get_mut(&1).unwrap();f.phase=4;f.remaining=1;f.attack=Attack::FinalCast;f.members[0].answer=Some((10,150));}
            game.resolve(1,tick+20,&mut rng);
            let g=&game.accounts[&key];assert_eq!(g.crown.mask(&g.progression,g.bosses.ascended(),true),if joined{7}else{15});
        }
        let before={let g=&game.accounts[&key];(g.cash,g.material,g.regional_parts)};
        game.act(1,at,None,Action::CrownClaim,80,false,&mut rng);
        let g=&game.accounts[&key];assert_eq!(g.crown.mask(&g.progression,15,true),31);
        assert_eq!((g.cash,g.material,g.regional_parts),(before.0+4000,before.1+60,before.2.map(|p|p+12)));
        game.act(1,at,None,Action::CrownClaim,81,false,&mut rng);
        game.disconnect(1);game.act(3,at,None,Action::Resume{token:Some(key.clone())},90,false,&mut rng);
        assert!(game.out.iter().any(|(id,v)|*id==3&&v["type"]=="legendary_titles"&&v["crown"]==31));
        let g=&game.accounts[&key];assert_eq!((g.cash,g.material),(before.0+4000,before.1+60));
    }
    #[test]
    fn giant_harvests_have_bounded_material_yields() {
        assert_eq!(harvest_materials(100, 1), 1);
        assert_eq!(harvest_materials(1800, 7), 10);
        assert_eq!(harvest_materials(4000, 4), 12);
        assert_eq!(harvest_materials(u32::MAX, 4), 12);
        for species in 18..=21 { assert_eq!(harvest_materials(18_000, species), 25); }
        assert_eq!(harvest_materials(1_000_000, crate::species::LEVIATHAN), 40);
    }
    #[test]
    fn guest_quest_and_merchant_are_location_and_replay_gated(){
        let mut game=Fishery::default();let mut rng=SplitMix64(99);
        let m=crate::quest::definition(5).unwrap();let(x,y)=crate::quest::position(m);
        let at=Place{x,y,layer:3,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let token=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&token).unwrap();g.first_fish=FirstFish::Complete;g.cash=200;g.master_quests.test_complete(5);}
        game.act(1,at,None,Action::BuySupplies{order:0},1,false,&mut rng);
        assert_eq!(game.accounts[&token].cash,200);
        let(x,y)=crate::quest::position(crate::quest::definition(1).unwrap());
        let wrong=Place{x,y,..at};
        game.act(1,wrong,None,Action::MasterQuest{quest:37,cycle:0,turn_in:false},2,false,&mut rng);
        assert_eq!(game.accounts[&token].master_quests.snapshot(game.accounts[&token].quest_gear())[36][0],1);
        game.act(1,at,None,Action::MasterQuest{quest:37,cycle:0,turn_in:false},3,false,&mut rng);
        let c=crate::quest::CatchEvent{won:true,owner_won:true,weight:700,species:6,breaks:0,role:1,score:150,total:150};
        for _ in 0..2{game.accounts.get_mut(&token).unwrap().master_quests.credit(crate::quest::Event::Catch{island:1,catch:c});}
        game.act(1,at,None,Action::MasterQuest{quest:37,cycle:0,turn_in:true},4,false,&mut rng);
        let cash=game.accounts[&token].cash;
        game.act(1,wrong,None,Action::BuySupplies{order:0},5,false,&mut rng);assert_eq!(game.accounts[&token].cash,cash);
        game.act(1,at,None,Action::BuySupplies{order:0},6,false,&mut rng);
        game.act(1,at,None,Action::BuySupplies{order:0},7,false,&mut rng);
        let g=&game.accounts[&token];assert_eq!(g.cash,cash-85);assert_eq!(g.supply_orders,1);assert_eq!(g.regional_parts[0],4);assert_eq!(g.material,5);
        game.disconnect(1);game.act(2,at,None,Action::Resume{token:Some(token.clone())},8,false,&mut rng);
        game.act(2,at,None,Action::BuySupplies{order:0},9,false,&mut rng);
        assert_eq!(game.accounts[&token].supply_orders,1);
    }
    #[test]
    fn live_checks_allow_bounded_delivery_delay_but_reject_backdating() {
        let log = [[10, 0]];
        assert_eq!(verify_live(0, 2, &log, 9), Some((10, 150)));
        assert_eq!(verify_live(0, 2, &log, 10 + CHECK_RECEIPT_GRACE), Some((10, 150)));
        assert_eq!(verify_live(0, 2, &log, 10 + CHECK_RECEIPT_GRACE + 1), None);
        assert_eq!(verify_live(0, 2, &log, 8), None);
        assert_eq!(verify_live(0, 2, &[[10,0],[11,0]], 11), None);
        // A valid shape and seed do not make an old submission valid.
        let mut game=Fishery::default();let mut rng=SplitMix64(121);let at=dock();
        game.act(1,at,None,Action::Cast,0,false,&mut rng);
        let (round,start)={
            let f=game.fights.get_mut(&1).unwrap();f.kind=0;f.seed=2;f.remaining=10;
            (f.round,f.start)
        };
        game.act(1,at,None,Action::Check{round,log:log.to_vec()},start+23,false,&mut rng);
        let f=&game.fights[&1];
        assert_eq!(f.members[0].score,10);assert_eq!(f.members[0].breaks,1);
        assert_eq!(f.remaining,10);assert_ne!(f.round,round);
        let (round,start)={
            let f=game.fights.get_mut(&1).unwrap();f.kind=0;f.seed=2;
            (f.round,f.start)
        };
        game.act(1,at,None,Action::Check{round,log:log.to_vec()},start+12,false,&mut rng);
        let f=&game.fights[&1];
        assert_eq!(f.members[0].score,160);assert_eq!(f.members[0].breaks,1);
        assert_eq!(f.remaining,9);
    }
    #[test]
    fn retired_trace_never_scores() {
        for seed in 0..729u16 {
            let log = [[26, seed % 9], [27, (seed / 9) % 9], [28, (seed / 81) % 9]];
            assert_eq!(verify(1, seed, &log, 28), None);
        }
    }
    #[test]
    fn starter_progression_and_paid_ferry() {
        let mut game=Fishery::default();let mut rng=SplitMix64(9);
        let head=Place{x:9437.5,y:7712.5,..dock()};
        let (x,y,layer)=crate::harbor::arrival(0).unwrap();let captain=Place{x,y,layer,..dock()};
        let buy=|destination,order|Action::Travel{destination,order};
        let finish=|order,cancel|Action::FinishTravel{order,cancel};
        game.act(1,captain,None,buy(1,0),0,false,&mut rng);
        let token=game.tokens[&1].clone();
        assert!(game.boat(1));assert!(!game.deep(1));assert_eq!(game.accounts[&token].ferry_ticket,None);
        // A fresh account can travel without tutorial completion, if it
        // can afford the passage. Preserve the separate paid-ferry rules.
        game.accounts.get_mut(&token).unwrap().cash=25;
        game.act(1,captain,None,buy(1,0),0,false,&mut rng);
        assert_eq!(game.accounts[&token].ferry_ticket,Some(1));
        game.act(1,captain,None,finish(1,true),0,false,&mut rng);
        assert_eq!(game.accounts[&token].cash,0);
        // Reset only the test order cursor for the original idempotence cases.
        game.accounts.get_mut(&token).unwrap().ferry_order=0;
        game.act(1,head,None,Action::FirstFish{turn_in:false},1,false,&mut rng);
        game.act(1,dock(),None,Action::Cast,2,false,&mut rng);
        let f=game.fights.get_mut(&1).unwrap();f.remaining=1;f.members[0].answer=Some((10,150));
        game.resolve(1,20,&mut rng);assert!(game.boat(1));
        game.act(1,head,None,Action::FirstFish{turn_in:true},21,false,&mut rng);
        assert!(game.boat(1));assert!(!game.deep(1));
        game.act(1,captain,None,buy(1,0),22,false,&mut rng);assert_eq!(game.accounts[&token].ferry_ticket,None);
        game.accounts.get_mut(&token).unwrap().cash=50;
        game.act(1,captain,None,buy(1,0),23,false,&mut rng);
        game.act(1,captain,None,buy(1,0),24,false,&mut rng);
        assert_eq!(game.accounts[&token].ferry_ticket,Some(1));assert_eq!(game.accounts[&token].ferry_order,1);assert_eq!(game.accounts[&token].cash,25);
        game.act(1,captain,None,finish(1,false),25,false,&mut rng);assert_eq!(game.accounts[&token].ferry_ticket,Some(1));
        // Reconnect at the starter spawn: the purchased crossing remains available.
        game.disconnect(1);game.act(2,head,None,Action::Resume{token:Some(token.clone())},26,false,&mut rng);
        assert_eq!(game.accounts[&token].ferry_ticket,Some(1));
        let (x,y,layer)=crate::harbor::arrival(1).unwrap();let central=Place{x,y,layer,still:true};
        game.act(2,central,None,finish(1,false),64,false,&mut rng);assert_eq!(game.accounts[&token].ferry_ticket,None);
        game.act(2,central,None,buy(1,1),65,false,&mut rng);
        game.act(2,central,None,buy(255,1),66,false,&mut rng);
        game.act(2,central,None,buy(2,0),67,false,&mut rng);assert_eq!(game.accounts[&token].cash,25);
        game.act(2,central,None,buy(2,1),68,false,&mut rng);
        assert_eq!(game.accounts[&token].cash,0);assert_eq!(game.accounts[&token].ferry_ticket,Some(2));
        game.act(2,central,None,finish(1,true),69,false,&mut rng);assert_eq!(game.accounts[&token].ferry_ticket,Some(2));
        let (x,y,layer)=crate::harbor::arrival(2).unwrap();let second=Place{x,y,layer,still:true};
        game.act(2,second,None,finish(2,false),107,false,&mut rng);
        game.act(2,second,None,buy(0,2),108,false,&mut rng);assert_eq!(game.accounts[&token].ferry_ticket,Some(0));assert_eq!(game.accounts[&token].cash,0);
        game.act(2,second,None,finish(3,true),109,false,&mut rng);assert_eq!(game.accounts[&token].ferry_ticket,None);
        game.accounts.get_mut(&token).unwrap().blank=1;assert!(game.deep(2));
        assert!(!Place{x:1250.+812.5,y:1250.+612.5,..dock()}.dock());
    }
    #[test]
    fn advanced_combat_snapshot_fits_reliable_lane(){
        let mut game=Fishery::default();let mut rng=SplitMix64(133);
        let at=Place{x:1050.,y:1050.,layer:2,still:true};
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        {let g=game.accounts.get_mut(&key).unwrap();g.qualify_for_depths();g.line=4;}
        game.act(1,at,None,Action::Cast,1,false,&mut rng);
        let mut frame=game.out.iter().rev().find(|(id,v)|*id==1&&v["type"]=="fight").unwrap().1.clone();
        assert_eq!(frame["combat"]["stamina"],crate::balance::leviathan_pulls(0));assert_eq!(frame["combat"]["line"]["endurance"],100);
        frame["round"]=json!(u64::MAX);frame["start"]=json!(u32::MAX);frame["end"]=json!(u32::MAX);
        frame["members"]=json!([[u32::MAX,1,u32::MAX],[u32::MAX-1,2,u32::MAX],[u32::MAX-2,2,u32::MAX],[u32::MAX-3,3,u32::MAX],[u32::MAX-4,3,u32::MAX]]);
        assert!(serde_json::to_vec(&frame).unwrap().len()+3<=tide::udp::REL_MAX);
    }
    #[test]
    fn maximum_progression_snapshot_fits_reliable_lane(){
        let mut game=Fishery::default();let mut rng=SplitMix64(87);
        game.act(1,dock(),None,Action::Resume{token:None},0,false,&mut rng);
        let p=&mut game.accounts.get_mut(&game.tokens[&1]).unwrap().progression;
        *p=crate::progression::Record{xp:u32::MAX,rank:8,catches:u32::MAX,shares:u32::MAX,best:u32::MAX,crew_best:u32::MAX,attributes:[8;5],build_revision:u32::MAX,school_xp:[u16::MAX;4],technique_xp:[u16::MAX;crate::skills::COUNT],stance:4};
        game.progression(1);
        let frame=&game.out.last().unwrap().1;
        assert!(serde_json::to_vec(frame).unwrap().len()+3<=tide::udp::REL_MAX);
    }
    #[test]
    fn skiff_snapshot_fits_reliable_lane(){
        let frame=json!({"type":"skiff","record":[127,4,7,u32::MAX]});
        assert!(serde_json::to_vec(&frame).unwrap().len()+3<=tide::udp::REL_MAX);
    }
    #[test]
    fn maximum_relic_snapshot_fits_reliable_lane(){
        let frame=json!({"type":"relics","record":[15,99,u32::MAX]});
        assert!(serde_json::to_vec(&frame).unwrap().len()+3<=tide::udp::REL_MAX);
    }
    #[test]
    fn maximum_inventory_snapshot_fits_reliable_lane(){
        let mut game=Fishery::default();let mut rng=SplitMix64(88);
        game.act(1,dock(),None,Action::Resume{token:None},0,false,&mut rng);
        let g=game.accounts.get_mut(&game.tokens[&1]).unwrap();
        g.master_quests.test_max_snapshot();
        g.progression.rank=8;g.progression.school_xp=[150;4];g.progression.technique_xp=[75;crate::skills::COUNT];
        g.first_fish=FirstFish::Complete;g.cash=u64::MAX;g.material=u32::MAX;
        g.blank=4;g.line=4;g.supply_orders=u32::MAX;g.ferry_order=u32::MAX;g.ferry_ticket=Some(4);
        g.regional_parts=[u32::MAX;4];g.species_seen=(1<<21)-1;g.blueprints=15;g.bag.push((1_000_000,10_000,17));g.craft=Some((true,u32::MAX));
        for b in 1..=4{let def=crate::bosses::definition(b).unwrap();g.bosses.begin(def,u32::MAX);g.bosses.clear(def);g.skill_loadout.equip(b-1,b+20,crate::skills::ALL_MASK).unwrap();}
        game.inventory(1);
        let extension=&game.out[game.out.len()-2].1;
        assert_eq!(extension["type"],"tide_contracts");
        assert_eq!(extension["rows"].as_array().unwrap().len(),crate::quest::COUNT-crate::quest::BASE_COUNT);
        assert!(serde_json::to_vec(extension).unwrap().len()+3<=tide::udp::REL_MAX);
        let mut frame=game.out.last().unwrap().1.clone();
        assert_eq!(frame["school_quests"].as_array().unwrap().len(),crate::quest::BASE_COUNT);
        frame["count"]=json!(u64::MAX);frame["kit"]=json!([65535,[13,14,15,16],u32::MAX,8]);frame["refine"]=json!([0x00ff_ffff,[99,99,99,99]]);
        let bytes=serde_json::to_vec(&frame).unwrap().len()+3;
        assert!(bytes<=tide::udp::REL_MAX,"inventory frame {bytes} exceeds REL_MAX");
    }
    #[cfg(feature="devtools")]
    #[test]
    fn dev_presets_unlock_and_reset_without_ordinary_account_changes(){
        use crate::dev::Preset;
        let mut game=Fishery{dev_mode:true,..Fishery::default()};
        let mut rng=SplitMix64(100);
        game.act(1,dock(),None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        let g=&game.accounts[&key];
        assert_eq!(g.cash,1_000_000);assert_eq!(g.material,10_000);
        assert_eq!(g.regional_parts,[1_000;4]);assert_eq!((g.blank,g.line),(4,4));
        assert_eq!(g.bag.len(),crate::species::COUNT);
        assert_eq!(g.records.counts(),[4,11,11,11,11,9,57]);assert_eq!(g.records.claimed(),0);assert_eq!(g.field_seen,15);assert_eq!(g.secret_grounds,15);
        assert_eq!(g.species_seen,crate::species::BASE_MASK);assert_eq!(g.ecology_seen,crate::species::EXTRA_MASK);
        assert_eq!(g.fittings.owned(),15);assert_eq!(g.blueprints,15);
        assert_eq!(g.tackle.snapshot(8),(65535,[0;4],0,8));
        assert_eq!(g.tackle.relic_snapshot(),(15,99,0));
        assert_eq!(g.skiff.snapshot(),(127,0,0,0));
        assert_eq!(g.tackle.refinement_snapshot(),(0,[99;4]));
        assert_eq!(g.supplies.snapshot().stock,[99;crate::supplies::COUNT]);
        assert_eq!(serde_json::to_value(g.spirit.snapshot()).unwrap()["stock"],json!(vec![99;12]));
        assert_eq!(g.learned_skills(),crate::skills::ALL_MASK);
        assert_eq!(g.skill_loadout.slots(),[9,10,11,12]);
        assert_eq!(g.master_quests.permits(),15);assert!(g.master_quests.completed(42));
        assert_eq!(g.bosses.cleared(),15);assert!(game.boat(1)&&game.deep(1));
        assert_eq!(g.progression.rank,8);assert_eq!(g.progression.xp,16000);
        assert_eq!(g.progression.school_xp,[150;4]);assert_eq!(g.progression.technique_xp,[75;crate::skills::COUNT]);assert_eq!(g.progression.stance,0);
        game.act(1,dock(),None,Action::DevPreset{preset:Preset::Bosses},1,false,&mut rng);
        assert_eq!(game.accounts[&key].bosses.cleared(),0);assert_eq!(game.accounts[&key].master_quests.permits(),15);
        assert_eq!(game.accounts[&key].skiff.snapshot(),(127,0,0,0));
        assert_eq!(game.accounts[&key].records.counts()[6],57);
        game.act(1,dock(),None,Action::DevPreset{preset:Preset::Progression},2,false,&mut rng);
        assert!(game.boat(1));assert!(!game.deep(1));assert_eq!(game.accounts[&key].master_quests.permits(),0);
        assert_eq!(game.accounts[&key].progression.xp,0);
        assert_eq!(game.accounts[&key].tackle.snapshot(0).0,0);
        assert_eq!((game.accounts[&key].species_seen,game.accounts[&key].ecology_seen),(0,0));
        assert_eq!(game.accounts[&key].records.counts(),[0;7]);assert_eq!(game.accounts[&key].records.claimed(),0);assert_eq!(game.accounts[&key].field_seen,0);assert_eq!(game.accounts[&key].secret_grounds,0);
        assert_eq!(game.accounts[&key].tackle.refinement_snapshot(),(0,[0;4]));
        assert_eq!(game.accounts[&key].skiff.snapshot(),(0,0,0,1));
        assert_eq!(game.accounts[&key].tackle.relic_snapshot().0,0);assert_eq!(game.accounts[&key].tackle.relic_snapshot().1,0);
        assert_eq!(game.accounts[&key].supplies.snapshot().stock,[0;crate::supplies::COUNT]);
        assert_eq!(game.accounts[&key].progression.school_xp,[0;4]);assert_eq!(game.accounts[&key].progression.technique_xp,[0;crate::skills::COUNT]);
        game.act(1,dock(),None,Action::DevPreset{preset:Preset::Fresh},3,false,&mut rng);
        assert!(game.boat(1));assert_eq!(game.accounts[&key].cash,0);
        game.disconnect(1);game.act(2,dock(),None,Action::Resume{token:Some(key.clone())},4,false,&mut rng);
        assert!(game.boat(2));assert_eq!(game.accounts[&key].cash,0);
        game.act(2,dock(),None,Action::DevPreset{preset:Preset::Everything},5,false,&mut rng);
        assert!(game.deep(2));assert_eq!(game.accounts[&key].bag.len(),crate::species::COUNT);
        let mut normal=Fishery::default();
        normal.act(1,dock(),None,Action::DevPreset{preset:Preset::Everything},0,false,&mut rng);
        assert!(normal.boat(1));assert_eq!(normal.accounts[&normal.tokens[&1]].cash,0);
    }
    #[cfg(feature="devtools")]
    #[test]
    fn dev_endgame_presets_unlock_the_correct_gates_without_preclaiming_the_target(){
        use crate::dev::Preset;
        let mut game=Fishery{dev_mode:true,..Fishery::default()};
        let mut rng=SplitMix64(771);
        let at=dock();
        game.act(1,at,None,Action::Resume{token:None},0,false,&mut rng);
        let key=game.tokens[&1].clone();
        assert_eq!(game.accounts[&key].legendary.titles(),0);
        game.act(1,at,None,Action::DevPreset{preset:Preset::Ascended},1,false,&mut rng);
        {
            let g=&game.accounts[&key];
            assert_eq!(g.legendary.titles(),255);
            assert_eq!(g.bosses.ascended(),0);
            assert_eq!(g.bosses.ready(),[0;4]);
            for id in 1..=4{assert!(g.ascended_gate(crate::bosses::definition(id).unwrap()).is_ok());}
            assert_eq!(g.mastery_collections.claimed(),0);
            assert!(!Fishery::prestige_ready(g));
        }
        game.act(1,at,None,Action::DevPreset{preset:Preset::Prestige},2,false,&mut rng);
        {
            let g=&game.accounts[&key];
            assert_eq!(g.legendary.titles(),255);
            assert_eq!(g.bosses.ascended(),15);
            assert_eq!(g.crown.mask(&g.progression,15,true),31);
            assert_eq!(g.mastery_collections.claimed(),127);
            assert_eq!(g.prestige.snapshot(),(0,false,0,0,0,0,0,0,0));
            assert!(Fishery::prestige_ready(g));
            assert_eq!((g.cash,g.material,g.regional_parts),(1_000_000,10_000,[1_000;4]));
        }
        game.act(1,at,None,Action::PrestigeStart{generation:0,request:1},3,false,&mut rng);
        assert_eq!(game.accounts[&key].prestige.ticket(),Some(1));
        game.act(1,at,None,Action::PrestigeClaim{generation:1,request:2},24,false,&mut rng);
        assert_eq!(game.accounts[&key].prestige.ticket(),Some(1));
        game.disconnect(1);
        game.act(2,at,None,Action::Resume{token:Some(key.clone())},25,false,&mut rng);
        assert_eq!(game.accounts[&key].prestige.ticket(),Some(1));
        game.act(2,at,None,Action::DevPreset{preset:Preset::Everything},26,false,&mut rng);
        assert_eq!(game.accounts[&key].legendary.titles(),0);
        assert_eq!(game.accounts[&key].prestige.ticket(),None);
    }
    #[cfg(not(feature="devtools"))]
    #[test]
    fn normal_binary_rejects_developer_operations(){
        assert!(command(br#"{"op":"dev_preset","preset":"everything"}"#).is_none());
        assert!(command(br#"{"op":"dev_preset","preset":"ascended"}"#).is_none());
        assert!(command(br#"{"op":"dev_preset","preset":"prestige"}"#).is_none());
        assert!(command(br#"{"op":"dev_jump","destination":1}"#).is_none());
        assert!(command(br#"{"op":"dev_speed","multiplier":16}"#).is_none());
    }
    #[test]
    fn check_vectors() {
        let cases: Vec<(u8, u16, Vec<[u16; 2]>, u32, u16)> =
            serde_json::from_str(include_str!("../../../tools/check-vectors.json")).unwrap();
        for (kind, seed, inputs, elapsed, expected) in cases {
            assert_eq!(
                verify(kind, seed, &inputs, elapsed).map_or(0, |v| v.1),
                expected
            )
        }
    }
    fn dock() -> Place {
        Place {
            x: 9712.5,
            y: 7637.5,
            layer: 0,
            still: true,
        }
    }
    #[test]
    fn shore_pier_and_launch_cells_are_fishable() {
        // The physical surface is layer 0 throughout. A wet launch and
        // open water put the angler in a skiff, even beside a dry pier.
        for (x, y, mode, is_dock, can_cast) in [
            (9675., 7625., 0, true, true),       // pier start
            (9812.5, 7637.5, 0, true, true),     // pier end
            (9824.9, 7649.9, 0, true, true),     // last dry corner
            (9825., 7637.5, 1, false, true),     // open water
            (9812.5, 7662.5, 1, false, true),    // starter slip
            (9712.5, 8262.5, 0, true, true),     // ferry deck on coast
            (9837.5, 7737.5, 0, true, true),     // shore
            (4962.5, 6137.5, 3, true, true),     // central pier
            (4962.5, 6162.5, 1, false, true),    // central slip
            (9512.5, 7637.5, 0, false, false),   // dry inland
        ] {
            let layer = crate::game::test_surface_mode(x,y);
            let at = Place { x, y, layer, still:true };
            assert_eq!(layer, mode, "mode at ({x}, {y})");
            assert_eq!(at.dock(), is_dock, "dock at ({x}, {y})");
            let mut game = Fishery::default();
            game.act(1, at, None, Action::Cast, 0, false, &mut SplitMix64(42));
            assert_eq!(game.fights.contains_key(&1), can_cast, "cast at ({x}, {y})");
        }
    }
    #[test]
    fn reserved_party_and_departures() {
        let mut g = Fishery::default();
        let mut rng = SplitMix64(0);
        g.act(1, dock(), None, Action::Cast, 0, false, &mut rng);
        for id in 2..=5 {
            g.act(id,dock(),None,Action::Resume{token:None},0,false,&mut rng);
            g.act(
                1,
                dock(),
                Some(dock()),
                Action::Invite { target: id },
                0,
                false,
                &mut rng,
            )
        }
        g.act(
            6,
            dock(),
            Some(dock()),
            Action::Join { target: 1 },
            1,
            false,
            &mut rng,
        );
        assert_eq!(g.role(6), 0);
        for id in 2..=5 {
            g.act(
                id,
                dock(),
                Some(dock()),
                Action::Join { target: 1 },
                1,
                false,
                &mut rng,
            );
            assert_eq!(g.role(id), 2)
        }
        assert_eq!(g.fights[&1].members.len(), 5);
        g.leave(2);
        g.act(
            2,
            dock(),
            Some(dock()),
            Action::Join { target: 1 },
            2,
            false,
            &mut rng,
        );
        assert_eq!(g.role(2), 0);
        g.act(
            6,
            dock(),
            Some(dock()),
            Action::Join { target: 1 },
            2,
            false,
            &mut rng,
        );
        assert_eq!(g.role(6), 3);
        g.disconnect(1);
        assert!(g.roles.is_empty());
        assert!(g.deadlines.is_empty());
    }
}
