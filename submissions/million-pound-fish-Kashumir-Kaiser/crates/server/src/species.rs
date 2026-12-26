//! Fish catalog and deterministic regional selection. Only evaluated at cast.
use serde::Deserialize;
use std::sync::OnceLock;
use tide::rng::SplitMix64;

pub const BASE_COUNT:usize=21;
pub const TIDE_COUNT:usize=33;
pub const MUTATION_COUNT:usize=41;
pub const FIELD_START:u8=54;
pub const COUNT:usize=57;
pub const FIELD_MASK:u8=15;
const TIDE_MASK:u32=(1u32<<(TIDE_COUNT-BASE_COUNT))-1;
pub const BASE_MASK:u32=(1u32<<BASE_COUNT)-1;
pub const EXTRA_MASK:u32=u32::MAX;
pub const LEVIATHAN:u8=17;
#[derive(Debug,Deserialize)]
pub struct Species{
    pub id:u8,
    pub region:u8,
    chance:u32,
    shoal_chance:u32,
    pub min:u32,
    pub max:u32,
    pub pulls:u32,
    price:u32,
    pub part_yield:u8,
    #[serde(default)] pub parent:Option<u8>,
    #[serde(default)] pub tide:Option<u8>,
    #[serde(default)] pub mutation_of:Option<u8>,
    #[serde(default)] pub depth_band:Option<u8>,
    #[serde(default)] pub roamer:bool,
    #[serde(default)] pub secret:bool,
}
fn catalog()->&'static [Species;COUNT]{
    static TABLE:OnceLock<[Species;COUNT]>=OnceLock::new();
    TABLE.get_or_init(||{
        let rows:Vec<Species>=serde_json::from_str(include_str!("../../../web/species.json")).expect("species catalog");
        let defs:[Species;COUNT]=rows.try_into().expect("species catalog count");
        for (i,s) in defs.iter().enumerate(){
            assert_eq!(s.id as usize,i+1);assert!(s.region<=5);
            assert!(s.min>0&&s.min<=s.max&&s.pulls>0);
            assert!((100..=200).contains(&s.price));
        }
        for r in 0..=5{
            assert_eq!(defs.iter().filter(|s|s.region==r).map(|s|s.chance).sum::<u32>(),100);
            assert_eq!(defs.iter().filter(|s|s.region==r).map(|s|s.shoal_chance).sum::<u32>(),100);
        }
        assert_eq!(defs[(LEVIATHAN-1) as usize].pulls,crate::balance::leviathan_pulls(0));
        for s in &defs[4..16]{assert!((1..=3).contains(&s.part_yield));}
        for s in &defs[17..BASE_COUNT]{assert_eq!(s.chance,0);assert_eq!(s.shoal_chance,0);assert_eq!(s.part_yield,6);}
        for (i,s) in defs[BASE_COUNT..TIDE_COUNT].iter().enumerate(){let p=&defs[4+i];assert_eq!(s.parent,Some(p.id));assert_eq!(s.tide,Some((i%3) as u8));assert_eq!((s.region,s.min,s.max,s.pulls,s.price,s.part_yield),(p.region,p.min,p.max,p.pulls,p.price,p.part_yield));assert_eq!((s.chance,s.shoal_chance),(0,0));}
        for (i,s) in defs[TIDE_COUNT..MUTATION_COUNT].iter().enumerate(){
            let parent=&defs[5+(i/2)*3+i%2];
            assert_eq!(s.mutation_of,Some(parent.id));assert_eq!(s.region,parent.region);
            assert!(s.parent.is_none()&&s.tide.is_none());assert_eq!((s.chance,s.shoal_chance),(0,0));
            assert!(s.min>=2000&&s.max<10_000&&s.pulls>parent.pulls);
            assert_eq!(s.part_yield,4+(i%2) as u8);
        }
        for band in &depths().bands{
            for &id in &band.species{
                let s=&defs[(id-1) as usize];
                assert_eq!(s.depth_band,Some(band.id));assert_eq!(s.region,5);
                assert_eq!((s.chance,s.shoal_chance,s.part_yield),(0,0,0));
                assert!(s.parent.is_none()&&s.tide.is_none()&&s.mutation_of.is_none());
                assert!(s.max<10_000);
            }
        }
        for s in &defs[49..53]{assert!(s.roamer&&s.min==s.max&&s.min>18_000&&s.max<1_000_000);assert_eq!((s.chance,s.shoal_chance),(0,0));assert!(s.part_yield>=6&&s.depth_band.is_none()&&s.mutation_of.is_none()&&s.parent.is_none());}
        for (i,s) in defs[53..].iter().enumerate(){assert!(s.secret&&!s.roamer&&s.region==i as u8+1&&s.max<10_000&&s.min>=3000&&s.part_yield>=5);assert_eq!((s.chance,s.shoal_chance),(0,0));assert!(s.parent.is_none()&&s.mutation_of.is_none()&&s.depth_band.is_none());}
        defs
    })
}
pub fn definition(id:u8)->Option<&'static Species>{
    id.checked_sub(1).and_then(|i|catalog().get(i as usize))
}
// Keep the original inventory mask intact; new discoveries have their own mask.
pub fn discovered(base:u32,extra:u32,id:u8)->bool{
    match id{1..=21=>base&(1u32<<(id-1))!=0,22..=53=>extra&(1u32<<(id-22))!=0,_=>false}
}
pub fn discover(base:&mut u32,extra:&mut u32,id:u8){
    match id{1..=21=>*base|=1u32<<(id-1),22..=53=>*extra|=1u32<<(id-22),_=>{}}
}
pub fn field_discovered(bits:u8,id:u8)->bool{(FIELD_START..=COUNT as u8).contains(&id)&&bits&(1<<(id-FIELD_START))!=0}
pub fn discover_field(bits:&mut u8,id:u8){if (FIELD_START..=COUNT as u8).contains(&id){*bits|=1<<(id-FIELD_START);}}
pub fn family(id:u8)->u8{if id<=BASE_COUNT as u8{id}else{definition(id).and_then(|s|s.parent).unwrap_or(id)}}
pub fn quest_discoveries(base:u32,extra:u32)->u32{base|((extra&TIDE_MASK)<<4)}
#[derive(Deserialize)]
struct Ecology{phase_ticks:u32,phases:[String;3],variant_divisor:u32}
fn ecology()->&'static Ecology{
    static RULES:OnceLock<Ecology>=OnceLock::new();
    RULES.get_or_init(||{
        let e:Ecology=serde_json::from_str(include_str!("../../../web/ecology.json")).expect("ecology rules");
        assert_eq!(e.phase_ticks,3600);assert_eq!(e.variant_divisor,3);assert!(e.phases.iter().all(|s|!s.is_empty()));e
    })
}
pub fn tide_at(tick:u32,region:u8)->Option<u8>{
    if !(1..=4).contains(&region){return None;}
    Some(((tick/ecology().phase_ticks+u32::from(region-1))%3) as u8)
}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub struct Catch{pub species:u8,pub weight:u32,pub value:u32,pub pulls:u32}
#[cfg(test)]
pub fn select(region:Option<u8>,shoal:bool,boss:bool,rng:&mut SplitMix64)->Catch{
    select_with_luck(region,shoal,boss,0,rng)
}
#[cfg(test)]
pub fn select_with_luck(region:Option<u8>,shoal:bool,boss:bool,rare_bonus:u32,rng:&mut SplitMix64)->Catch{
    select_with_bait(region,shoal,boss,rare_bonus,crate::supplies::Bias::default(),rng)
}
#[cfg(test)]
fn regional_odds(common:u32,uncommon:u32,luck:u32,bait:crate::supplies::Bias)->(u32,u32){
    conditioned_odds(common,uncommon,luck,bait,0)
}
#[cfg(test)]
fn conditioned_odds(common:u32,uncommon:u32,luck:u32,bait:crate::supplies::Bias,environment:u32)->(u32,u32){field_odds(common,uncommon,luck,bait,environment,0)}
fn field_odds(common:u32,uncommon:u32,luck:u32,bait:crate::supplies::Bias,environment:u32,event:u32)->(u32,u32){
    let rare_shift=common.min(luck.min(20)+bait.rare.min(18)+environment.min(20)+event.min(18));
    let uncommon_shift=(common-rare_shift).min(bait.uncommon.min(18));
    (common-rare_shift-uncommon_shift,uncommon+uncommon_shift)
}
#[cfg(test)]
pub fn select_with_bait(region:Option<u8>,shoal:bool,boss:bool,rare_bonus:u32,bait:crate::supplies::Bias,rng:&mut SplitMix64)->Catch{
    select_ecology(region,shoal,boss,rare_bonus,bait,None,rng)
}
#[cfg(test)]
pub fn select_ecology(region:Option<u8>,shoal:bool,boss:bool,rare_bonus:u32,bait:crate::supplies::Bias,tide:Option<u8>,rng:&mut SplitMix64)->Catch{
    select_cast(region,shoal,boss,rare_bonus,bait,tide,false,rng)
}
pub fn mutation_eligible(layer:u8,regional_shoal:bool,rank:u8,blank:u8)->bool{layer==1&&regional_shoal&&rank>=3&&blank>=2}
fn sale_value(s:&Species,weight:u32)->u32{if s.mutation_of.is_some(){500+weight/8}else if s.depth_band.is_some()||s.secret{(100+weight/8)*s.price/100}else{(10+weight/4)*s.price/100}}
// Exact results indexed by existing draws. Tables are immutable and
// derived from validated catalogs; formulas remain as control/fallback.
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct WeightResult {value:u32,pulls:u32}
fn weight_result(s:&Species,weight:u32)->WeightResult {
    WeightResult{value:sale_value(s,weight),pulls:crate::balance::regional_pulls(s.pulls,s.min,s.max,weight)}
}
fn open_result(defs:&[Species;COUNT],roll:u32,limit:u32)->Catch {
    let weight=10+roll;
    let mut percentile=roll*100/limit;
    let mut chosen=&defs[3];
    for s in &defs[..4] {
        if percentile<s.chance{chosen=s;break;}
        percentile-=s.chance;
    }
    Catch{species:chosen.id,weight,value:10+weight/4,pulls:crate::balance::open_pulls(weight)}
}
const WEIGHT_TABLE_BUDGET:usize=1<<20;
const MAX_WEIGHT_SPAN:usize=16384;
struct CatchTables {
    open:[Box<[Catch]>;2],
    weights:[Option<Box<[WeightResult]>>;COUNT],
    source:[usize;COUNT],
}
impl CatchTables {
    fn new()->Self {
        let defs=catalog();
        let open=[400u32,4000].map(|limit|{
            (0..limit).map(|roll|open_result(defs,roll,limit)).collect::<Vec<_>>().into_boxed_slice()
        });
        let mut weights:[Option<Box<[WeightResult]>>;COUNT]=std::array::from_fn(|_|None);
        let mut source:[usize;COUNT]=std::array::from_fn(|i|i);
        let mut bytes=0usize;
        for (i,s) in defs.iter().enumerate() {
            if let Some(parent)=s.parent.and_then(|p|p.checked_sub(1)).map(usize::from).filter(|&p|p<i) {
                let p=&defs[parent];
                if (s.min,s.max,s.pulls,s.price,s.mutation_of.is_some(),s.depth_band.is_some(),s.secret)==
                   (p.min,p.max,p.pulls,p.price,p.mutation_of.is_some(),p.depth_band.is_some(),p.secret) {
                    source[i]=source[parent];continue;
                }
            }
            let span=u64::from(s.max)-u64::from(s.min)+1;
            if span>MAX_WEIGHT_SPAN as u64 {continue;}
            let count=span as usize;
            let size=count*std::mem::size_of::<WeightResult>();
            if size>WEIGHT_TABLE_BUDGET.saturating_sub(bytes){continue;}
            weights[i]=Some((s.min..=s.max).map(|w|weight_result(s,w)).collect::<Vec<_>>().into_boxed_slice());
            bytes+=size;
        }
        Self{open,weights,source}
    }
    #[inline]
    fn reward(&self,s:&Species,weight:u32)->WeightResult {
        let i=self.source[usize::from(s.id-1)];
        if let Some(value)=self.weights[i].as_ref()
            .and_then(|table|weight.checked_sub(s.min).and_then(|w|table.get(w as usize))) {
            *value
        }else{weight_result(s,weight)}
    }
}
fn catch_tables()->&'static CatchTables {
    static TABLE:OnceLock<CatchTables>=OnceLock::new();
    TABLE.get_or_init(CatchTables::new)
}
#[inline]
fn regional_result(s:&Species,weight:u32)->Catch {
    let r=if crate::balance::tables_enabled(){catch_tables().reward(s,weight)}else{weight_result(s,weight)};
    Catch{species:s.id,weight,value:r.value,pulls:r.pulls}
}
pub(crate) fn warm_tables() {
    if crate::balance::tables_enabled(){let _=catch_tables();let _=crate::balance::rod_pulls(0,1);}
}

#[cfg(test)]
pub fn select_cast(region:Option<u8>,shoal:bool,boss:bool,rare_bonus:u32,bait:crate::supplies::Bias,tide:Option<u8>,mutations:bool,rng:&mut SplitMix64)->Catch{
    select_conditioned(region,shoal,boss,rare_bonus,bait,tide,mutations,0,rng)
}
#[cfg(test)]
pub fn select_conditioned(region:Option<u8>,shoal:bool,boss:bool,rare_bonus:u32,bait:crate::supplies::Bias,tide:Option<u8>,mutations:bool,environment:u32,rng:&mut SplitMix64)->Catch{
    select_field(region,shoal,boss,rare_bonus,bait,tide,mutations,environment,0,None,false,rng)
}
pub fn select_field(region:Option<u8>,shoal:bool,boss:bool,rare_bonus:u32,bait:crate::supplies::Bias,tide:Option<u8>,mutations:bool,environment:u32,event:u32,secret:Option<u8>,spirit_bait:bool,rng:&mut SplitMix64)->Catch{
    let defs=catalog();
    if boss{return Catch{species:LEVIATHAN,weight:1_000_000,value:10_000,pulls:crate::balance::leviathan_pulls(0)};}
    if let Some(r @ 1..=4)=region{
        let start=4+(r as usize-1)*3;
        // At a secret ground use a 100x100 outcome grid. Its high
        // two digits exactly preserve below(100) for the same PRNG draw;
        // the low two independently select the exclusive encounter.
        let secret=secret.filter(|&id|id==FIELD_START+r-1);
        let (roll,exclusive)=if let Some(id)=secret{
            let raw=rng.below(10_000);
            (raw/100,(raw%100<crate::field::secret_chance(spirit_bait)).then_some(id))
        }else{(rng.below(100),None)};
        let common=if shoal{defs[start].shoal_chance}else{defs[start].chance};
        let uncommon=if shoal{defs[start+1].shoal_chance}else{defs[start+1].chance};
        // Shift percentage points from common, not extra RNG draws.
        let (common,uncommon)=field_odds(common,uncommon,rare_bonus,bait,environment,event);
        let (band,lower,width)=if roll<common{(0,0,common)}else if roll<common+uncommon{(1,common,uncommon)}else{(2,common+uncommon,100-common-uncommon)};
        // Only substitute inside the existing rarity band; no extra RNG draw.
        let variant=tide==Some(band as u8)&&roll-lower>=width-width/ecology().variant_divisor;
        // Two disjoint points at the bottom of a shoal's rare band. Tide
        // specimens occupy its upper third, so they never lose probability.
        let mutation=mutations&&shoal&&band==2&&width>=6&&roll-lower<2;
        let chosen=&defs[if let Some(id)=exclusive{(id-1) as usize}else if mutation{TIDE_COUNT+(r as usize-1)*2+(roll-lower) as usize}else if variant{BASE_COUNT+(r as usize-1)*3+band}else{start+band}];
        let weight=chosen.min+rng.below(chosen.max-chosen.min+1);
        return regional_result(chosen,weight);
    }
    // Unbaited and premium-lure starter catches preserve their original draw.
    // Partition that single draw into four named species by percentile.
    let limit=if shoal{4000}else{400};
    let roll=rng.below(limit);
    open_roll(roll,shoal)
}

// Redistribute exactly twelve percentage points into the Bream band.
// Keep the same one draw, species weight bounds and payout calculation.
pub fn shrimp_catch(shoal:bool,rng:&mut SplitMix64)->Catch{
    let scale=if shoal{40}else{4};
    let roll=rng.below(100*scale);
    open_roll(if roll<12*scale{roll+55*scale}else{roll},shoal)
}
fn open_roll(roll:u32,shoal:bool)->Catch{
    let limit=if shoal{4000}else{400};
    let defs=catalog();
    if crate::balance::tables_enabled(){catch_tables().open[usize::from(shoal)][roll as usize]}
    else{open_result(defs,roll,limit)}
}
// Match the existing bathymetry using exact integer thresholds. No new map
// masks, periodic simulation, floating-point boundary disagreement or fish entities.
#[derive(Deserialize)]
struct DepthBand{id:u8,species:[u8;2],rare_chance:u32,sample:[i32;2]}
#[derive(Deserialize)]
struct Depths{center:[i32;2],radius:i32,lair_radius:i32,bands:[DepthBand;4]}
pub const LEVIATHAN_LAIR:u8=4;
fn classify_depth(d:&Depths,cx:i32,cy:i32)->Option<u8>{
    if !(0..400).contains(&cx)||!(0..400).contains(&cy){return None;}
    let dx=cx-d.center[0];let dy=cy-d.center[1];let d2=dx*dx+dy*dy;let r2=d.radius*d.radius;
    if d2>r2{return None;}
    Some(if d2<=d.lair_radius*d.lair_radius{LEVIATHAN_LAIR}
        else if 16*d2<=r2{3}else if 4*d2<=r2{2}else if 16*d2<=9*r2{1}else{0})
}
fn depths()->&'static Depths{
    static DATA:OnceLock<Depths>=OnceLock::new();
    DATA.get_or_init(||{
        let d:Depths=serde_json::from_str(include_str!("../../../web/depths.json")).expect("depth catalog");
        assert_eq!((d.center,d.radius,d.lair_radius),([42,42],34,3));
        for (i,b) in d.bands.iter().enumerate(){
            assert_eq!(b.id,i as u8);assert_eq!(b.species,[42+i as u8*2,43+i as u8*2]);
            assert!((10..=30).contains(&b.rare_chance));
            assert_eq!(classify_depth(&d,b.sample[0],b.sample[1]),Some(b.id));
        }
        d
    })
}
pub fn charted(seen:u32,band:u8)->bool{
    depths().bands.get(band as usize).is_some_and(|b|b.species.iter().any(|&id|discovered(0,seen,id)))
}
pub fn depth_zone(x:f32,y:f32)->Option<u8>{
    if !x.is_finite()||!y.is_finite()||x<0.||y<0.||x>=10000.||y>=10000.{return None;}
    classify_depth(depths(),(x/25.).floor() as i32,(y/25.).floor() as i32)
}
#[cfg(any(test,feature="devtools"))]
pub(crate) fn depth_sample(zone:u8)->Option<(f32,f32)>{
    let b=depths().bands.get(zone as usize)?;
    Some(((b.sample[0] as f32+0.5)*25.,(b.sample[1] as f32+0.5)*25.))
}
fn depth_rare_chance(base:u32,luck:u32,bait:crate::supplies::Bias)->u32{
    // Both types of specialized bait promote the rarer species in a two-fish pool.
    base+luck.min(20)+bait.uncommon.saturating_add(bait.rare).min(18)
}
#[cfg(test)]
pub fn select_depth(zone:u8,luck:u32,bait:crate::supplies::Bias,rng:&mut SplitMix64)->Option<Catch>{
    select_depth_conditioned(zone,luck,bait,0,rng)
}
pub fn select_depth_conditioned(zone:u8,luck:u32,bait:crate::supplies::Bias,environment:u32,rng:&mut SplitMix64)->Option<Catch>{
    if zone==LEVIATHAN_LAIR{return Some(Catch{species:LEVIATHAN,weight:1_000_000,value:10_000,pulls:crate::balance::leviathan_pulls(0)});}
    let band=depths().bands.get(zone as usize)?;
    let rare=(depth_rare_chance(band.rare_chance,luck,bait)+environment.min(20)).min(100);
    let index=if rng.below(100)>=100-rare{1}else{0};
    let s=definition(band.species[index])?;
    let weight=s.min+rng.below(s.max-s.min+1);
    Some(regional_result(s,weight))
}
#[cfg(feature="devtools")]
pub(crate) fn dev_sample(id:u8)->Option<(u32,u32,u8)>{
    let s=definition(id)?;
    if id==LEVIATHAN{return Some((1_000_000,10_000,id));}
    if let Some(b)=crate::bosses::by_species(id){return Some((b.weight,b.value,id));}
    if let Some(h)=crate::roamers::by_species(id){return Some((h.weight,h.value,id));}
    let weight=s.min+(s.max-s.min)/2;
    Some((weight,sale_value(s,weight),id))
}
pub fn regional_shoal(x:f32,y:f32,layer:u8)->bool{
    layer==1&&crate::harbor::islands().iter().any(|i|{
        let dx=x-(i.cx+i.edge+9) as f32*25.-12.5;let dy=y-i.cy as f32*25.-12.5;
        dx*dx+dy*dy<=75.*75.
    })
}
pub fn regional_drop(id:u8)->Option<(usize,u32)>{
    let s=definition(id)?;
    if (1..=4).contains(&s.region){Some(((s.region-1) as usize,s.part_yield as u32))}else{None}
}
pub fn blueprint(id:u8)->u8{
    let Some(s)=definition(id)else{return 0;};
    if (1..=4).contains(&s.region)&&s.part_yield==3{1u8<<(s.region-1)}else{0}
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn exact_tables_match_every_catalog_weight_and_open_roll() {
        let tables=CatchTables::new();let defs=catalog();
        for (i,limit) in [400u32,4000].into_iter().enumerate() {
            for roll in 0..limit {assert_eq!(tables.open[i][roll as usize],open_result(defs,roll,limit));}
        }
        let mut total=0usize;
        for (i,s) in defs.iter().enumerate() {
            if let Some(table)=&tables.weights[i] {total+=table.len()*std::mem::size_of::<WeightResult>();}
            for w in s.min..=s.max {assert_eq!(tables.reward(s,w),weight_result(s,w),"species {} weight {w}",s.id);}
        }
        assert!(total<=WEIGHT_TABLE_BUDGET);
        for i in BASE_COUNT..TIDE_COUNT {assert_eq!(tables.source[i],usize::from(defs[i].parent.unwrap()-1));}
    }
    #[test]
    fn tide_variants_keep_old_economy_and_rng(){
        use crate::supplies::Bias;
        for region in 1..=4{
            assert_eq!(tide_at(0,region),Some((region-1)%3));assert_eq!(tide_at(3600,region),Some(region%3));assert_eq!(tide_at(10800,region),tide_at(0,region));
            for phase in 0..3{for shoal in [false,true]{
                let mut a=SplitMix64(81);let mut b=SplitMix64(81);let mut seen=0;
                let bait=Bias{uncommon:0,rare:10};
                for _ in 0..10000{
                    let x=select_ecology(Some(region),shoal,false,8,bait,Some(phase),&mut a);
                    let y=select_with_bait(Some(region),shoal,false,8,bait,&mut b);
                    assert_eq!((family(x.species),x.weight,x.value,x.pulls),(y.species,y.weight,y.value,y.pulls));
                    assert_eq!(regional_drop(x.species),regional_drop(y.species));assert_eq!(blueprint(x.species),blueprint(y.species));
                    if x.species>21{assert_eq!(x.species,22+(region-1)*3+phase);seen+=1;}
                }
                assert!(seen>200);assert_eq!(a.0,b.0);
            }}
        }
        assert_eq!(tide_at(0,0),None);assert_eq!(tide_at(u32::MAX,5),None);
    }
    #[test]
    fn environment_shifts_only_ordinary_rarity_and_preserves_draw_count(){
        let bait=crate::supplies::Bias{uncommon:0,rare:10};
        assert_eq!(conditioned_odds(65,28,8,bait,20),(27,28));
        assert_eq!(conditioned_odds(55,30,20,crate::supplies::Bias{uncommon:18,rare:18},20),(0,30));
        for region in 1..=4{let mut a=SplitMix64(204);let mut b=SplitMix64(204);let mut old=0i32;let mut new=0i32;
            for _ in 0..10000{
                let x=select_conditioned(Some(region),false,false,8,bait,None,false,20,&mut a);
                let y=select_cast(Some(region),false,false,8,bait,None,false,&mut b);
                if x.species==7+(region-1)*3{new+=1;}if y.species==7+(region-1)*3{old+=1;}
            }
            assert!((new-old-2000).abs()<300);assert_eq!(a.0,b.0);
        }
        let(mut a,mut b)=(SplitMix64(93),SplitMix64(93));let mut old=0i32;let mut new=0i32;
        for _ in 0..10000{
            let x=select_depth_conditioned(0,0,bait,9,&mut a).unwrap();
            let y=select_depth(0,0,bait,&mut b).unwrap();
            if x.species==43{new+=1;}if y.species==43{old+=1;}
            assert_eq!(select_conditioned(None,false,false,8,bait,None,false,20,&mut a),select_cast(None,false,false,8,bait,None,false,&mut b));
            assert_eq!(select_conditioned(Some(1),true,true,8,bait,Some(1),true,20,&mut a),select_cast(Some(1),true,true,8,bait,Some(1),true,&mut b));
            assert_eq!(select_depth_conditioned(LEVIATHAN_LAIR,8,bait,20,&mut a),select_depth(LEVIATHAN_LAIR,8,bait,&mut b));
        }
        assert!((new-old-900).abs()<200);assert_eq!(a.0,b.0);
    }
    #[test]
    fn depth_zones_match_terrain_and_keep_leviathan_at_the_center(){
        let map=tide::map::TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        // Diveable terrain includes the practice reef, but only the
        // Leviathan Trench has underwater fishing zones. Read the same
        // reef definition as tools/map.py and the browser depth catalog.
        #[derive(Deserialize)]
        struct PracticeReef{center:[i32;2],radius:i32}
        #[derive(Deserialize)]
        struct PracticeCatalog{practice:PracticeReef}
        let reef=serde_json::from_str::<PracticeCatalog>(
            include_str!("../../../web/depths.json")).unwrap().practice;
        let mut counts=[0u32;5];
        let mut practice_count=0u32;
        assert!(!map.is_free(2));
        for cy in 0..400{for cx in 0..400{
            let x=(cx as f32+0.5)*25.;let y=(cy as f32+0.5)*25.;
            let zone=depth_zone(x,y);
            let dx=cx-reef.center[0];let dy=cy-reef.center[1];
            let practice=dx*dx+dy*dy<=reef.radius*reef.radius;
            assert_eq!(zone.is_some()||practice,map.allowed_at(x,y,2),
                "underwater terrain mismatch at cell ({cx},{cy})");
            if practice{
                assert_eq!(zone,None,"practice reef must not grant a fish pool");
                assert!(map.allowed_at(x,y,0),"practice reef must allow surfacing");
                practice_count+=1;
            }
            if let Some(z)=zone{counts[z as usize]+=1;}
        }}
        assert_eq!(practice_count,13);
        assert_eq!(counts.iter().sum::<u32>(),3625);
        assert!(counts.iter().all(|&n|n>0));assert_eq!(counts[4],29);
        assert_eq!(depth_zone(1050.,1050.),Some(LEVIATHAN_LAIR));
        for zone in 0..4{let(x,y)=depth_sample(zone).unwrap();assert_eq!(depth_zone(x,y),Some(zone));}
        assert_eq!(depth_zone(f32::NAN,1050.),None);assert_eq!(depth_zone(-1.,1050.),None);
        assert_eq!(depth_zone(10_000.,1050.),None);
    }
    #[test]
    fn underwater_pools_use_two_draws_bait_and_bounded_rewards(){
        let standard=crate::supplies::Bias::default();let chum=crate::supplies::Bias{uncommon:18,rare:0};
        for b in &depths().bands{
            let mut a=SplitMix64(175);let mut z=SplitMix64(175);let mut base=0;let mut biased=0;
            for _ in 0..10000{
                let plain=select_depth(b.id,0,standard,&mut a).unwrap();
                let special=select_depth(b.id,8,chum,&mut z).unwrap();
                for c in [plain,special]{
                    let s=definition(c.species).unwrap();assert_eq!(s.depth_band,Some(b.id));
                    assert!((s.min..=s.max).contains(&c.weight));
                    assert_eq!(c.value,(100+c.weight/8)*s.price/100);
                    assert!((s.pulls..=s.pulls+2).contains(&c.pulls));
                    assert_eq!(regional_drop(c.species),None);assert_eq!(blueprint(c.species),0);
                }
                base+=if plain.species==b.species[1]{1}else{0};biased+=if special.species==b.species[1]{1}else{0};
            }
            assert_eq!(a.0,z.0);
            assert!((base as i32-b.rare_chance as i32*100).abs()<250);
            assert!((biased as i32-base as i32-2600).abs()<250);
        }
        let mut rng=SplitMix64(1);let before=rng.0;
        assert!(select_depth(5,8,chum,&mut rng).is_none());
        assert_eq!(select_depth(LEVIATHAN_LAIR,8,chum,&mut rng).unwrap(),Catch{species:LEVIATHAN,weight:1_000_000,value:10_000,pulls:32});
        assert_eq!(rng.0,before);
    }
    #[test]
    fn mutations_are_shoal_gated_and_do_not_steal_tide_specimens_or_rng(){
        assert!(mutation_eligible(1,true,3,2));
        for (l,shoal,rank,blank) in [(0,true,3,2),(2,true,3,2),(3,true,3,2),(1,false,3,2),(1,true,2,2),(1,true,3,1)]{
            assert!(!mutation_eligible(l,shoal,rank,blank));
        }
        let bait=crate::supplies::Bias{uncommon:0,rare:18};
        for region in 1..=4{
            for tide in 0..3{
                let(mut a,mut b)=(SplitMix64(92),SplitMix64(92));let mut counts=[0;2];
                for _ in 0..20000{
                    let x=select_cast(Some(region),true,false,8,bait,Some(tide),true,&mut a);
                    let y=select_ecology(Some(region),true,false,8,bait,Some(tide),&mut b);
                    if x.species>TIDE_COUNT as u8{
                        let s=definition(x.species).unwrap();
                        assert_eq!(s.region,region);assert_eq!(y.species,7+(region-1)*3);
                        assert!(s.mutation_of.is_some());assert_eq!(family(x.species),x.species);
                        assert!((s.min..=s.max).contains(&x.weight));assert_eq!(x.value,500+x.weight/8);
                        assert_eq!(regional_drop(x.species),Some(((region-1) as usize,s.part_yield as u32)));
                        assert_eq!(blueprint(x.species),0);
                        counts[(x.species-34-(region-1)*2) as usize]+=1;
                    }else{assert_eq!(x,y);}
                }
                assert!(counts.iter().all(|&n|(120..280).contains(&n)));assert_eq!(a.0,b.0);
            }
        }
        let(mut a,mut b)=(SplitMix64(71),SplitMix64(71));
        for _ in 0..500{
            assert_eq!(select_cast(Some(1),false,false,8,bait,Some(2),true,&mut a),select_ecology(Some(1),false,false,8,bait,Some(2),&mut b));
            assert_eq!(select_cast(None,true,false,8,bait,None,true,&mut a),select_ecology(None,true,false,8,bait,None,&mut b));
            assert_eq!(select_cast(Some(1),true,true,8,bait,Some(2),true,&mut a),select_ecology(Some(1),true,true,8,bait,Some(2),&mut b));
        }
        assert_eq!(a.0,b.0);
    }
    #[test]
    fn secret_roll_is_independent_of_every_ordinary_rarity_outcome(){
        for spirit in [false,true]{
            let chance=crate::field::secret_chance(spirit);
            let mut exclusive=[0u32;100];let mut ordinary=[0u32;100];
            for raw in 0..10_000u32{
                if raw%100<chance{exclusive[(raw/100) as usize]+=1;}
                else{ordinary[(raw/100) as usize]+=1;}
            }
            assert_eq!(exclusive,[chance;100]);assert_eq!(ordinary,[100-chance;100]);
            let(mut a,mut b)=(SplitMix64(401),SplitMix64(401));
            for _ in 0..10000{assert_eq!(a.below(10_000)/100,b.below(100));}
            assert_eq!(a.0,b.0);
        }
    }
    #[test]
    fn spirit_bait_doubles_exclusive_roll_without_extra_rng(){
        let bait=crate::supplies::Bias{uncommon:0,rare:18};
        for region in 1..=4{
            let (mut a,mut b)=(SplitMix64(344),SplitMix64(344));
            let id=FIELD_START+region-1;let mut plain=0i32;let mut enhanced=0i32;
            for _ in 0..10000{
                let x=select_field(Some(region),false,false,0,bait,None,false,0,0,Some(id),false,&mut a);
                let y=select_field(Some(region),false,false,0,bait,None,false,0,0,Some(id),true,&mut b);
                if x.species==id{plain+=1;assert_eq!(y.species,id);}
                if y.species==id{enhanced+=1;}else{assert_eq!(x,y);}
            }
            assert!((plain-2000).abs()<250);assert!((enhanced-4000).abs()<300);assert_eq!(a.0,b.0);
        }
        let (mut a,mut b)=(SplitMix64(345),SplitMix64(345));
        for _ in 0..1000{
            assert_eq!(select_field(Some(1),true,false,0,bait,Some(1),true,0,0,None,false,&mut a),select_field(Some(1),true,false,0,bait,Some(1),true,0,0,None,true,&mut b));
        }
        assert_eq!(a.0,b.0);
    }
    #[test]
    fn field_events_preserve_rng_and_secret_fish_are_exactly_regional(){
        let bait=crate::supplies::Bias::default();
        assert_eq!(field_odds(65,28,0,bait,0,8),(57,28));
        assert_eq!(field_odds(65,28,0,bait,0,18),(47,28));
        for region in 1..=4{
            let(mut a,mut b)=(SplitMix64(311),SplitMix64(311));let mut secrets=0i32;let mut old=0i32;let mut boosted=0i32;
            for _ in 0..10000{
                let x=select_field(Some(region),false,false,0,bait,None,false,0,0,Some(FIELD_START+region-1),false,&mut a);
                let y=select_conditioned(Some(region),false,false,0,bait,None,false,0,&mut b);
                if x.species>=FIELD_START{
                    assert_eq!(x.species,FIELD_START+region-1);assert_eq!(family(x.species),x.species);
                    assert_eq!(blueprint(x.species),0);secrets+=1;
                }else{assert_eq!(x,y);}
                let x=select_field(Some(region),false,false,0,bait,None,false,0,18,None,false,&mut a);
                let y=select_conditioned(Some(region),false,false,0,bait,None,false,0,&mut b);
                if x.species==7+(region-1)*3{boosted+=1;}if y.species==7+(region-1)*3{old+=1;}
                assert!(x.species<FIELD_START);
            }
            assert!((secrets-2000).abs()<250);assert!((boosted-old-1800).abs()<250);assert_eq!(a.0,b.0);
        }
    }
    #[test]
    fn discovery_masks_are_separate(){
        let(mut base,mut extra)=(0,0);
        for id in 1..FIELD_START{assert!(!discovered(base,extra,id));discover(&mut base,&mut extra,id);assert!(discovered(base,extra,id));}
        let mut field=0;for id in FIELD_START..=COUNT as u8{assert!(!field_discovered(field,id));discover_field(&mut field,id);assert!(field_discovered(field,id));assert!(!discovered(base,extra,id));}assert_eq!(field,FIELD_MASK);assert!(!field_discovered(field,53));assert!(!field_discovered(field,58));
        assert_eq!((base,extra),(BASE_MASK,EXTRA_MASK));
        for id in [0,54,255]{discover(&mut base,&mut extra,id);assert!(!discovered(base,extra,id));}
        assert_eq!(quest_discoveries(0,1<<11),1<<15);assert!(!discovered(0,1<<11,16));assert!(discovered(0,1<<11,33));
        assert!(discovered(0,1<<19,41));assert_eq!(quest_discoveries(0,1<<19),0);
        assert!(discovered(0,1<<27,49));assert_eq!(quest_discoveries(0,1<<27),0);
    }
    #[test]
    fn bait_redistributes_only_regional_odds_and_never_affects_bosses(){
        use crate::supplies::Bias;
        assert_eq!(regional_odds(65,28,0,Bias{uncommon:18,rare:0}),(47,46));
        assert_eq!(regional_odds(65,28,8,Bias{uncommon:0,rare:10}),(47,28));
        assert_eq!(regional_odds(55,30,8,Bias{uncommon:0,rare:18}),(29,30));
        assert_eq!(regional_odds(55,30,20,Bias{uncommon:18,rare:18}),(0,47));
        for shoal in [false,true]{let mut a=SplitMix64(42);let mut b=SplitMix64(42);
            for _ in 0..1000{
                assert_eq!(select_with_bait(None,shoal,false,8,Bias{uncommon:18,rare:18},&mut a),select(None,shoal,false,&mut b));
            }
        }
        let mut a=SplitMix64(19);let mut b=SplitMix64(19);
        assert_eq!(select_with_bait(Some(1),true,true,8,Bias{uncommon:18,rare:18},&mut a),select(None,false,true,&mut b));
        assert_eq!(a.0,b.0);
        for region in 1..=4{let mut rng=SplitMix64(67);let mut rare=0;
            for _ in 0..10000{let f=select_with_bait(Some(region),true,false,8,Bias{uncommon:0,rare:18},&mut rng);assert_eq!(definition(f.species).unwrap().region,region);if f.species==7+(region-1)*3{rare+=1;}}
            assert!((3800..4400).contains(&rare));
        }
    }
    #[test]
    fn sounder_stacks_with_luck_and_bait_without_new_random_draws(){
        use crate::supplies::Bias;
        let bait=Bias{uncommon:0,rare:18};
        assert_eq!(regional_odds(65,28,8+5,bait),(34,28));
        assert_eq!(regional_odds(55,30,8+5,bait),(24,30));
        for shoal in [false,true]{
            let mut a=SplitMix64(58);let mut b=SplitMix64(58);
            for _ in 0..1000{
                assert_eq!(select_with_bait(None,shoal,false,13,bait,&mut a),select(None,shoal,false,&mut b));
            }
            assert_eq!(a.0,b.0);
        }
    }
    #[test]
    fn original_weights_and_rng_are_preserved(){
        for shoal in [false,true]{
            let mut a=SplitMix64(99);let mut b=SplitMix64(99);
            let mut seen=0u32;
            for _ in 0..10000{
                let fish=select(None,shoal,false,&mut a);
                let weight=10+b.below(if shoal{4000}else{400});
                assert_eq!(fish.weight,weight);assert_eq!(fish.value,10+weight/4);assert_eq!(fish.pulls,crate::balance::open_pulls(weight));if !shoal {assert_eq!(fish.pulls,3);}
                seen|=1u32<<(fish.species-1);
            }
            assert_eq!(seen,15);
        }
    }
    #[test]
    fn rare_shoals_are_boat_only_and_within_regional_waters(){
        let map=tide::map::TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        for i in crate::harbor::islands(){
            let x=(i.cx+i.edge+9) as f32*25.+12.5;let y=i.cy as f32*25.+12.5;
            for dx in [-75.,0.,75.]{
                assert!(map.allowed_at(x+dx,y,0));assert!(regional_shoal(x+dx,y,1));
                assert_eq!(crate::quest::region(x+dx,y,1),Some(i.id));
                assert!(!regional_shoal(x+dx,y,3));
            }
            assert!(!regional_shoal(x+75.1,y,1));
        }
    }
    #[test]
    fn luck_moves_common_odds_to_rare_without_affecting_open_water(){
        for shoal in [false,true] {
            let mut a=SplitMix64(42);let mut b=SplitMix64(42);
            for _ in 0..1000 {assert_eq!(select_with_luck(None,shoal,false,8,&mut a),select(None,shoal,false,&mut b));}
            for region in 1..=4 {
                let mut a=SplitMix64(43);let mut b=SplitMix64(43);
                let mut common=0;let mut rare=0;
                for _ in 0..10000 {
                    let old=select(Some(region),shoal,false,&mut a);
                    let new=select_with_luck(Some(region),shoal,false,8,&mut b);
                    let start=5+(region-1)*3;
                    if old.species==start { common+=1; }
                    if new.species==start { common-=1; }
                    if new.species==start+2 { rare+=1; }
                    if old.species==start+2 { rare-=1; }
                }
                assert!(common>500&&common<1100);assert!(rare>500&&rare<1100);
            }
        }
    }
    #[test]
    fn regional_catalog_weights_rarity_and_drops(){
        for region in 1..=4{
            for shoal in [false,true]{
                let mut rng=SplitMix64(31);let mut counts=[0u32;3];
                for _ in 0..20000{
                    let f=select(Some(region),shoal,false,&mut rng);
                    let s=definition(f.species).unwrap();assert_eq!(s.region,region);
                    assert!((s.min..=s.max).contains(&f.weight));assert_eq!(f.pulls,crate::balance::regional_pulls(s.pulls,s.min,s.max,f.weight));assert!((s.pulls..=s.pulls+2).contains(&f.pulls));
                    assert_eq!(regional_drop(f.species),Some(((region-1) as usize,s.part_yield as u32)));
                    counts[(s.part_yield-1) as usize]+=1;
                    assert_eq!(blueprint(f.species),if s.part_yield==3{1<<(region-1)}else{0});
                }
                assert!(counts[0]>counts[1]&&counts[1]>counts[2]);
                let target=if shoal{3000i32}else{1400};
                assert!((counts[2] as i32-target).abs()<400);
            }
        }
        let boss=select(None,false,true,&mut SplitMix64(1));
        assert_eq!(boss,Catch{species:LEVIATHAN,weight:1_000_000,value:10_000,pulls:32});
        assert_eq!(regional_drop(LEVIATHAN),None);assert_eq!(blueprint(LEVIATHAN),0);
    }
}

#[test]
fn live_shrimp_changes_open_water_odds_without_extra_draws(){
    for shoal in [false,true]{
        let mut changed=0;
        for seed in 0..10000{
            let mut a=SplitMix64(seed);let mut b=SplitMix64(seed);
            let basic=select(None,shoal,false,&mut a);
            let fresh=shrimp_catch(shoal,&mut b);
            assert_eq!(a.0,b.0);
            if basic!=fresh{
                changed+=1;
                assert_eq!((basic.species,fresh.species),(1,2));
                assert!(fresh.weight>basic.weight);
            }
        }
        assert!((1060..=1340).contains(&changed));
    }
}
