//! Optional Linux CPU placement, including opt-in SMT-aware layouts.
//! No RT policy or privilege escalation. Honor inherited CPU masks.
use std::sync::OnceLock;

#[derive(Clone, Copy)]
pub enum Role { Fan, Io, Send, Sim, Fish }
const NAMES: [&str;5] = ["TIDE_PIN_FAN","TIDE_PIN_IO","TIDE_PIN_SEND","TIDE_PIN_SIM","TIDE_PIN_FISH"];
static CONFIG: OnceLock<[Vec<usize>;5]> = OnceLock::new();

fn parse_list(text: &str, allowed: &[usize]) -> Result<Vec<usize>,String> {
    let mut result = Vec::new();
    if text.is_empty() || text == "off" { return Ok(result); }
    let max = allowed.iter().copied().max().ok_or("empty allowed CPU set")?;
    for part in text.split(',') {
        let parse = |s: &str| s.parse::<usize>().map_err(|_| format!("invalid CPU {s:?}"));
        let (lo,hi) = match part.split_once('-') {
            Some((a,b)) => (parse(a)?,parse(b)?),
            None => { let a = parse(part)?; (a,a) }
        };
        if lo > hi || hi > max { return Err(format!("invalid CPU range {part:?}")); }
        for cpu in lo..=hi {
            if !allowed.contains(&cpu) { return Err(format!("CPU {cpu} is not in the inherited CPU set")); }
            if result.contains(&cpu) { return Err(format!("duplicate CPU {cpu}")); }
            result.push(cpu);
        }
    }
    Ok(result)
}

#[cfg(target_os = "linux")]
fn allowed() -> std::io::Result<Vec<usize>> {
    // SAFETY: zeroed cpu_set_t is a valid empty set. The size supplied to
    // sched_getaffinity matches the allocation; CPU_ISSET indices are bounded.
    unsafe {
        let mut set: libc::cpu_set_t = std::mem::zeroed();
        if libc::sched_getaffinity(0,std::mem::size_of_val(&set),&mut set) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok((0..libc::CPU_SETSIZE as usize).filter(|&cpu| libc::CPU_ISSET(cpu,&set)).collect())
    }
}

// sysfs lists can contain siblings outside the inherited mask. Parse
// ranges without expanding untrusted/irrelevant CPU IDs; intersect only
// with the already validated sched_getaffinity result.
fn siblings_in_mask(text:&str,allowed:&[usize])->Result<Vec<usize>,String>{
    let mut cpus=Vec::new();
    for part in text.trim().split(','){
        let parse=|s:&str|s.parse::<usize>().map_err(|_|format!("invalid sibling CPU {s:?}"));
        let (lo,hi)=match part.split_once('-'){
            Some((a,b))=>(parse(a)?,parse(b)?),
            None=>{let n=parse(part)?;(n,n)}
        };
        if lo>hi{return Err(format!("invalid sibling range {part:?}"));}
        cpus.extend(allowed.iter().copied().filter(|&cpu|lo<=cpu&&cpu<=hi));
    }
    cpus.sort_unstable();cpus.dedup();
    if cpus.is_empty(){return Err("empty sibling intersection".into());}
    Ok(cpus)
}

// Group equal reciprocal sibling sets. Reject incomplete or inconsistent
// topology rather than guessing that adjacent vCPU numbers are siblings.
fn sibling_groups(allowed:&[usize],mut read:impl FnMut(usize)->Result<String,String>)
    ->Result<Vec<Vec<usize>>,String>{
    let mut groups:Vec<Vec<usize>>=Vec::new();
    let mut reports=Vec::with_capacity(allowed.len());
    for &cpu in allowed{
        let group=siblings_in_mask(&read(cpu)?,allowed)?;
        if !group.contains(&cpu){return Err(format!("CPU {cpu} missing from its sibling report"));}
        reports.push((cpu,group.clone()));
        if !groups.contains(&group){groups.push(group);}
    }
    for (cpu,group) in &reports{
        for &sibling in group{
            if !reports.iter().any(|(other,reported)|*other==sibling&&reported==group){
                return Err(format!("inconsistent sibling reports for CPU {cpu} and {sibling}"));
            }
        }
    }
    groups.sort_unstable_by_key(|g|g[0]);
    Ok(groups)
}

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum Layout{Off,Physical,Split}
impl Layout{
    fn configured()->Self{
        match std::env::var("TIDE_PIN_LAYOUT").as_deref().unwrap_or("off"){
            "off"=>Self::Off,"physical"=>Self::Physical,"split"=>Self::Split,
            v=>panic!("unknown TIDE_PIN_LAYOUT={v}; use off, physical or split"),
        }
    }
}

// Primary-first across cores, then second siblings, etc. This works
// for partial cpusets and irregular SMT widths, not just 0..7 numbering.
fn spread(groups:&[Vec<usize>])->Vec<usize>{
    let mut out=Vec::new();
    let width=groups.iter().map(Vec::len).max().unwrap_or(0);
    for sibling in 0..width{
        for group in groups{
            if let Some(&cpu)=group.get(sibling){out.push(cpu);}
        }
    }
    out
}

// Choose unique CPUs within each role's list. When a role has more
// threads than available service CPUs, pin() cycles that list.
// Account for every repeated thread in subsequent role placements.
fn assign_service(service:&[usize],loads:&mut[usize],count:usize)->Vec<usize>{
    if count==0{return Vec::new();}
    let mut indices:Vec<_>=(0..service.len()).collect();
    indices.sort_unstable_by_key(|&i|(loads[i],i));
    indices.truncate(count.min(service.len()));
    let n=indices.len();
    for (i,&index) in indices.iter().enumerate(){
        loads[index]=loads[index].saturating_add(count/n+usize::from(i<count%n));
    }
    indices.into_iter().map(|i|service[i]).collect()
}

fn automatic(groups:&[Vec<usize>],layout:Layout,reserved:usize,workers:usize,io:usize,senders:usize)
    ->Result<[Vec<usize>;5],String>{
    if groups.is_empty()||workers==0{return Err("empty topology or fan worker set".into());}
    let all=spread(groups);
    let (fan_pool,mut service)=if layout==Layout::Split{
        if reserved==0||reserved>=groups.len(){
            return Err(format!("split requires 1..{} reserved physical cores",groups.len().saturating_sub(1)));
        }
        let at=groups.len()-reserved;
        (spread(&groups[..at]),spread(&groups[at..]))
    }else{(all.clone(),Vec::new())};
    if workers>fan_pool.len(){
        return Err(format!("{workers} fan workers exceed {} available fan CPUs",fan_pool.len()));
    }
    let fan=fan_pool[..workers].to_vec();
    if layout==Layout::Physical{
        service=all.iter().copied().filter(|cpu|!fan.contains(cpu)).collect();
        // Explicit physical layout can use every logical CPU for fans.
        // In that case service roles must share CPUs; report this.
        if service.is_empty(){service=all;}
    }
    debug_assert!(!service.is_empty());
    let mut loads=vec![0usize;service.len()];
    let sim=assign_service(&service,&mut loads,1);
    let send=assign_service(&service,&mut loads,senders);
    let receive=assign_service(&service,&mut loads,io);
    let fish=assign_service(&service,&mut loads,1);
    Ok([fan,receive,send,sim,fish])
}

pub fn init(workers:usize,io:usize,senders:usize) {
    let layout=Layout::configured();
    let requests: [String;5] = std::array::from_fn(|i| std::env::var(NAMES[i]).unwrap_or_default());
    let manual=requests.iter().any(|s|!s.is_empty()&&s!="off");
    if layout==Layout::Off&&!manual{return;}
    assert!(layout==Layout::Off||!manual,"do not combine automatic TIDE_PIN_LAYOUT and manual TIDE_PIN_* lists");
    #[cfg(not(target_os = "linux"))]
    panic!("TIDE_PIN_* requires Linux");
    #[cfg(target_os = "linux")]
    {
        let allowed = allowed().expect("sched_getaffinity");
        let config=if layout==Layout::Off{
            std::array::from_fn(|i| {
                let cpus = parse_list(&requests[i],&allowed).unwrap_or_else(|e| panic!("{}: {e}",NAMES[i]));
                if matches!(i,3|4) && cpus.len() > 1 {panic!("{} accepts one CPU",NAMES[i]);}
                cpus
            })
        }else{
            let groups=sibling_groups(&allowed,|cpu|
                std::fs::read_to_string(format!("/sys/devices/system/cpu/cpu{cpu}/topology/thread_siblings_list"))
                    .map_err(|e|format!("CPU {cpu} topology: {e}")))
                .unwrap_or_else(|e|panic!("TIDE_PIN_LAYOUT: {e}; use explicit CPU lists or off"));
            let reserved=std::env::var("TIDE_PIN_SERVICE_CORES").ok().map(|v|v.parse::<usize>()
                .expect("TIDE_PIN_SERVICE_CORES integer")).unwrap_or(1);
            eprintln!("CPU layout={layout:?} allowed={allowed:?} SMT sibling groups={groups:?} fan={workers} io={io} send={senders}");
            automatic(&groups,layout,reserved,workers,io,senders)
                .unwrap_or_else(|e|panic!("TIDE_PIN_LAYOUT: {e}"))
        };
        for (i,cpus) in config.iter().enumerate(){
            if !cpus.is_empty(){eprintln!("{}={cpus:?}",NAMES[i]);}
        }
        if layout!=Layout::Off{
            let mut counts=std::collections::BTreeMap::new();
            for (role,n) in [workers,io,senders,1,1].into_iter().enumerate(){
                if config[role].is_empty(){continue;}
                for i in 0..n{*counts.entry(config[role][i%config[role].len()]).or_insert(0usize)+=1;}
            }
            eprintln!("CPU layout logical thread occupancy={counts:?}");
        }
        CONFIG.set(config).expect("affinity initialized once");
    }
}

pub fn pin(role: Role, index: usize) {
    let Some(config) = CONFIG.get() else { return; };
    let cpus = &config[role as usize];
    if cpus.is_empty() { return; }
    let cpu = cpus[index % cpus.len()];
    #[cfg(target_os = "linux")]
    unsafe {
        // CPU was validated against the original mask and CPU_SETSIZE.
        // pid=0 applies to the calling thread only.
        let mut set: libc::cpu_set_t = std::mem::zeroed();
        libc::CPU_SET(cpu,&mut set);
        if libc::sched_setaffinity(0,std::mem::size_of_val(&set),&set) != 0 {
            eprintln!("CPU affinity {} CPU {cpu}: {}",NAMES[role as usize],std::io::Error::last_os_error());
            std::process::exit(1);
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = cpu;
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cpu_layout_uses_reported_smt_groups_not_adjacent_numbers(){
        let allowed=[2,4,6,8,10,12,14,16];
        let groups=sibling_groups(&allowed,|cpu|Ok(match cpu{
            2|10=>"2,10,100",4|12=>"4,12",6|14=>"6,14",8|16=>"8,16",
            _=>unreachable!(),
        }.into())).unwrap();
        assert_eq!(groups,vec![vec![2,10],vec![4,12],vec![6,14],vec![8,16]]);
        let cfg=automatic(&groups,Layout::Physical,1,4,2,1).unwrap();
        assert_eq!(cfg[0],vec![2,4,6,8]);
        for cpu in cfg[1..].iter().flatten(){assert!([10,12,14,16].contains(cpu));}
        let split=automatic(&groups,Layout::Split,1,5,2,1).unwrap();
        assert_eq!(split[0],vec![2,4,6,10,12]);
        for cpu in split[1..].iter().flatten(){assert!([8,16].contains(cpu));}
        assert!(automatic(&groups,Layout::Split,1,7,2,1).is_err());
        assert!(automatic(&groups,Layout::Split,4,4,2,1).is_err());
        assert!(sibling_groups(&[2,10],|cpu|Ok(if cpu==2{"2,10"}else{"10"}.into())).is_err());
        assert_eq!(siblings_in_mask("0-16,1000",&[2,10]).unwrap(),vec![2,10]);
        assert!(siblings_in_mask("16-0",&allowed).is_err());
    }
    #[test]
    fn cpu_layout_handles_partial_smt_masks_and_oversubscribed_services(){
        let groups=vec![vec![2],vec![4,12],vec![6,14],vec![16]];
        assert_eq!(spread(&groups),vec![2,4,6,16,12,14]);
        let cfg=automatic(&groups,Layout::Physical,1,6,16,2).unwrap();
        assert_eq!(cfg[0],vec![2,4,6,16,12,14]);
        assert_eq!(cfg[1].len(),6);
        assert_eq!(cfg[2].len(),2);
        assert_eq!(cfg[3].len(),1);
        assert_eq!(cfg[4].len(),1);
        assert!(automatic(&groups,Layout::Physical,1,7,2,1).is_err());
    }
    #[test]
    fn cpu_lists_respect_noncontiguous_allowed_set() {
        let allowed = [2,3,4,8,11];
        assert_eq!(parse_list("8,2-4,11",&allowed).unwrap(),vec![8,2,3,4,11]);
        assert!(parse_list("off",&allowed).unwrap().is_empty());
        assert!(parse_list("",&allowed).unwrap().is_empty());
        for invalid in ["0","2-8","4-2","2,2","2,","x","2-99999999999999999999999"] {
            assert!(parse_list(invalid,&allowed).is_err(),"{invalid}");
        }
    }
}
