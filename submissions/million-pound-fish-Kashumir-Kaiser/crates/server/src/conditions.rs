//! Authoritative fishing conditions, evaluated only for eligible casts.
//! This is the same deterministic weather field rendered by weather-art.js.
//! Uses no RNG, player state, timers, network packets or simulation work.
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Deserialize)]
struct Rules{
    tick_ms:u32,day_ticks:u32,phase_starts:[u32;4],phase_bonus:[u32;4],
    weather_bonus:[u32;5],favored_weather:[u8;4],affinity_bonus:u32,
    max_bonus:u32,depth_scale:[u32;4],
}
fn rules()->&'static Rules{
    static DATA:OnceLock<Rules>=OnceLock::new();
    DATA.get_or_init(||{
        let r:Rules=serde_json::from_str(include_str!("../../../web/conditions.json")).expect("fishing conditions");
        assert_eq!((r.tick_ms,r.day_ticks),(50,14400));
        assert_eq!(r.phase_starts,[2880,4320,10080,12096]);
        assert!(r.favored_weather.iter().all(|&m|m<5));
        assert!(r.phase_bonus.iter().chain(r.weather_bonus.iter()).all(|&v|v<=20));
        assert!(r.affinity_bonus<=20&&r.max_bonus<=20&&r.depth_scale.iter().all(|&v|v<=100));
        r
    })
}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
#[repr(u8)]
pub enum Weather{Clear=0,Cloudy=1,Rain=2,Fog=3,Storm=4}
pub fn phase_at(tick:u32)->usize{
    let r=rules();let t=tick%r.day_ticks;let [a,b,c,d]=r.phase_starts;
    if t<a||t>=d{0}else if t<b{1}else if t<c{2}else{3}
}
fn hash(x:i32,y:i32,z:i32)->u32{
    let h=(x.wrapping_add(79) as u32).wrapping_mul(374761393)
        ^(y.wrapping_add(53) as u32).wrapping_mul(668265263)
        ^(z.wrapping_add(11) as u32).wrapping_mul(2246822519);
    let h=(h^(h>>13)).wrapping_mul(1274126177);
    h^(h>>16)
}
fn clamp(v:f64)->f64{v.clamp(0.,1.)}
fn smooth(v:f64)->f64{let t=clamp(v);t*t*(3.-2.*t)}
fn ramp(a:f64,b:f64,t:f64)->f64{smooth((t-a)/(b-a))}
fn mix(a:f64,b:f64,t:f64)->f64{a+(b-a)*t}
fn field(clock:f64,x:f64,y:f64,salt:i32)->f64{
    let t=clock/105000.;let u=x/2400.-t*0.20;let v=y/2400.+t*0.09;
    let a=u.floor() as i32;let b=v.floor() as i32;let k=t.floor() as i32;
    let f=smooth(u-f64::from(a));let g=smooth(v-f64::from(b));let s=smooth(t-f64::from(k));
    let n=|i:i32,j:i32,q:i32|f64::from(hash(i+salt,j-salt,q))/4294967295.;
    let slice=|q:i32|mix(mix(n(a,b,q),n(a+1,b,q),f),mix(n(a,b+1,q),n(a+1,b+1,q),f),g);
    mix(slice(k),slice(k+1),s)
}
pub fn weather_at(tick:u32,x:f32,y:f32)->Weather{
    let clock=f64::from(tick)*f64::from(rules().tick_ms);
    let x=f64::from(x);let y=f64::from(y);
    let front=field(clock,x,y,19);let instability=field(clock+32000.,x+900.,y-1200.,71);
    let cloud=0.08+0.92*ramp(0.25,0.76,front);
    let rain=ramp(0.52,0.86,front)*(0.62+0.38*instability);
    let storm=ramp(0.68,0.91,front)*ramp(0.38,0.72,instability);
    let fog=ramp(0.43,0.65,front)*(1.-ramp(0.23,0.59,instability))*(1.-rain*0.9);
    if storm>0.24{Weather::Storm}else if rain>0.26{Weather::Rain}
    else if fog>0.32{Weather::Fog}else if cloud>0.46{Weather::Cloudy}else{Weather::Clear}
}
fn modifier(phase:usize,weather:Weather,region:Option<u8>,depth:Option<u8>)->u32{
    let r=rules();let mode=weather as usize;let base=r.phase_bonus[phase]+r.weather_bonus[mode];
    if let Some(z)=depth{
        return r.depth_scale.get(z as usize).map_or(0,|scale|base.min(r.max_bonus)*scale/100);
    }
    if let Some(id @ 1..=4)=region{
        let favored=r.favored_weather[(id-1) as usize] as usize==mode;
        return (base+if favored{r.affinity_bonus}else{0}).min(r.max_bonus);
    }
    0
}
pub fn cast_bonus(tick:u32,x:f32,y:f32,region:Option<u8>,depth:Option<u8>)->u32{
    // Deep zones and the lair, ordinary open water, and the starter island
    // skip the field altogether. Depth supersedes any surface region.
    match depth{
        Some(0|1)=>{},
        Some(_)=>return 0,
        None if !matches!(region,Some(1..=4))=>return 0,
        None=>{},
    }
    modifier(phase_at(tick),weather_at(tick,x,y),region,depth)
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn synchronized_conditions_match_shared_fixtures(){
        let rows:Vec<(u32,f32,f32,u8,usize,u8,u32)>=serde_json::from_str(include_str!("../../../web/condition-fixtures.json")).unwrap();
        let mut modes=0u8;
        for (tick,x,y,region,phase,weather,bonus) in rows{
            assert_eq!(phase_at(tick),phase);
            assert_eq!(weather_at(tick,x,y) as u8,weather,"tick {tick} at {x},{y}");
            assert_eq!(cast_bonus(tick,x,y,Some(region),None),bonus);
            modes|=1<<weather;
        }
        assert_eq!(modes,31);
    }
    #[test]
    fn condition_bonus_is_bounded_and_depth_attenuated(){
        for phase in 0..4{for w in [Weather::Clear,Weather::Cloudy,Weather::Rain,Weather::Fog,Weather::Storm]{
            for r in 1..=4{assert!(modifier(phase,w,Some(r),None)<=20);}
            let base=rules().phase_bonus[phase]+rules().weather_bonus[w as usize];
            assert_eq!(modifier(phase,w,None,Some(0)),base/2);
            assert_eq!(modifier(phase,w,None,Some(1)),base/4);
            for z in 2..=5{assert_eq!(modifier(phase,w,Some(4),Some(z)),0);}
            assert_eq!(modifier(phase,w,None,None),0);
        }}
        assert_eq!(modifier(0,Weather::Storm,Some(4),None),20);
        assert_eq!(modifier(0,Weather::Storm,Some(1),None),18);
        assert_eq!(modifier(2,Weather::Clear,Some(1),None),4);
        assert_eq!(modifier(2,Weather::Clear,Some(2),None),0);
        for (t,p) in [(0,0),(2879,0),(2880,1),(4319,1),(4320,2),(10079,2),(10080,3),(12095,3),(12096,0),(14400,0)]{assert_eq!(phase_at(t),p);}
    }
}
