//! Startup tuning: disable transparent hugepages for this process and pin
//! Rayon workers physical-core-first (SMT-spread) within the allowed affinity set.

pub fn parse_thp_off(raw: Option<&str>) -> bool { raw.map_or(true, |s| s.trim() != "0") }
pub fn parse_pin_enabled(raw: Option<&str>) -> bool { raw.map_or(true, |s| s.trim() != "0") }

pub fn parse_cpu_list(raw: &str) -> Vec<usize> {
    let mut cpus = std::collections::BTreeSet::new();
    for token in raw.split(',') {
        let token = token.trim();
        if token.is_empty() {
            continue;
        }
        if let Some((a, b)) = token.split_once('-') {
            if let (Ok(lo), Ok(hi)) = (a.trim().parse::<usize>(), b.trim().parse::<usize>()) {
                if lo <= hi {
                    cpus.extend(lo..=hi);
                }
            }
        } else if let Ok(cpu) = token.parse::<usize>() {
            cpus.insert(cpu);
        }
    }
    cpus.into_iter().collect()
}

pub fn spread_pin_order(groups: &[Vec<usize>], allowed: Option<&[usize]>) -> Vec<usize> {
    let allowed_set: Option<std::collections::BTreeSet<usize>> =
        allowed.map(|a| a.iter().copied().collect());
    let mut uniq: Vec<Vec<usize>> = Vec::new();
    for group in groups {
        let mut filtered: Vec<usize> = group
            .iter()
            .copied()
            .filter(|c| allowed_set.as_ref().map_or(true, |s| s.contains(c)))
            .collect();
        filtered.sort_unstable();
        filtered.dedup();
        if !filtered.is_empty() && !uniq.contains(&filtered) {
            uniq.push(filtered);
        }
    }
    if uniq.is_empty() {
        return match allowed {
            Some(a) => {
                let mut v = a.to_vec();
                v.sort_unstable();
                v.dedup();
                v
            }
            None => Vec::new(),
        };
    }
    uniq.sort_by_key(|g| g.first().copied().unwrap_or(usize::MAX));
    let max_len = uniq.iter().map(|g| g.len()).max().unwrap_or(0);
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    for col in 0..max_len {
        for group in &uniq {
            if let Some(&cpu) = group.get(col) {
                if seen.insert(cpu) {
                    out.push(cpu);
                }
            }
        }
    }
    out
}

#[cfg(target_os = "linux")]
fn disable_thp() -> bool {
    unsafe { libc::prctl(libc::PR_SET_THP_DISABLE, 1, 0, 0, 0) == 0 }
}

#[cfg(not(target_os = "linux"))]
fn disable_thp() -> bool { false }

#[cfg(target_os = "linux")]
fn current_allowed_cpus() -> Vec<usize> {
    let mut set: libc::cpu_set_t = unsafe { std::mem::zeroed() };
    if unsafe { libc::sched_getaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &mut set) } != 0 {
        return Vec::new();
    }
    (0..libc::CPU_SETSIZE as usize)
        .filter(|&c| unsafe { libc::CPU_ISSET(c, &set) })
        .collect()
}

#[cfg(not(target_os = "linux"))]
fn current_allowed_cpus() -> Vec<usize> { Vec::new() }

#[cfg(target_os = "linux")]
fn read_sibling_groups() -> Vec<Vec<usize>> {
    let Ok(rd) = std::fs::read_dir("/sys/devices/system/cpu") else {
        return Vec::new();
    };
    let mut entries: Vec<(usize, std::path::PathBuf)> = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(idx) = name.strip_prefix("cpu").and_then(|s| s.parse::<usize>().ok()) else {
            continue;
        };
        entries.push((idx, entry.path()));
    }
    entries.sort_by_key(|(idx, _)| *idx);
    let mut groups = Vec::new();
    for (_, path) in entries {
        if let Ok(text) = std::fs::read_to_string(path.join("topology/thread_siblings_list")) {
            let group = parse_cpu_list(&text);
            if !group.is_empty() {
                groups.push(group);
            }
        }
    }
    groups
}

#[cfg(not(target_os = "linux"))]
fn read_sibling_groups() -> Vec<Vec<usize>> { Vec::new() }

#[cfg(target_os = "linux")]
fn pin_current_thread(cpu: usize) -> bool {
    if cpu >= libc::CPU_SETSIZE as usize {
        return false;
    }
    let mut set: libc::cpu_set_t = unsafe { std::mem::zeroed() };
    unsafe { libc::CPU_SET(cpu, &mut set) };
    unsafe { libc::sched_setaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &set) == 0 }
}

#[cfg(not(target_os = "linux"))]
fn pin_current_thread(_cpu: usize) -> bool { false }

#[derive(Clone, Debug)]
pub struct SysTune {
    pub thp_disabled: bool,
    pub pin_enabled: bool,
    pub pin_order: Vec<usize>,
}

impl SysTune {
    pub fn pin_worker(&self, idx: usize) -> bool {
        if !self.pin_enabled || self.pin_order.is_empty() {
            return false;
        }
        pin_current_thread(self.pin_order[idx % self.pin_order.len()])
    }
}

pub fn init() -> SysTune {
    let thp_off = parse_thp_off(std::env::var("TIDE_THP_OFF").ok().as_deref());
    let pin_enabled = parse_pin_enabled(std::env::var("TIDE_PIN").ok().as_deref());
    let thp_disabled = thp_off && disable_thp();
    let groups = read_sibling_groups();
    let allowed = current_allowed_cpus();
    let pin_order = spread_pin_order(&groups, (!allowed.is_empty()).then_some(&allowed));
    eprintln!(
        "sys_tune: thp_disabled={thp_disabled} pin_enabled={pin_enabled} siblings={groups:?} allowed={allowed:?} pin_order={pin_order:?}"
    );
    SysTune { thp_disabled, pin_enabled, pin_order }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_env_flags() {
        for parse in [parse_thp_off, parse_pin_enabled] {
            assert!(parse(None));
            assert!(parse(Some("1")));
            assert!(!parse(Some("0")));
            assert!(!parse(Some(" 0 ")));
            assert!(parse(Some("yes")));
        }
    }

    #[test]
    fn parse_cpu_list_cases() {
        assert_eq!(parse_cpu_list("0,4"), [0, 4]);
        assert_eq!(parse_cpu_list("0-1,4-5"), [0, 1, 4, 5]);
        assert_eq!(parse_cpu_list(" 2 \n"), [2]);
        assert_eq!(parse_cpu_list("0,2-2,5"), [0, 2, 5]);
        assert_eq!(parse_cpu_list("abc,,1-x"), Vec::<usize>::new());
    }

    #[test]
    fn spread_pin_order_cases() {
        let c6in = [
            parse_cpu_list("0,4"),
            parse_cpu_list("1,5"),
            parse_cpu_list("2,6"),
            parse_cpu_list("3,7"),
        ];
        assert_eq!(spread_pin_order(&c6in, None), [0, 1, 2, 3, 4, 5, 6, 7]);
        assert_eq!(spread_pin_order(&c6in, Some(&[0, 1, 4])), [0, 1, 4]);
        assert_eq!(spread_pin_order(&c6in, Some(&[0, 1])), [0, 1]);
        let duplicated = [
            parse_cpu_list("0,4"),
            parse_cpu_list("0,4"),
            parse_cpu_list("1,5"),
            parse_cpu_list("1,5"),
            parse_cpu_list("2,6"),
            parse_cpu_list("2,6"),
            parse_cpu_list("3,7"),
            parse_cpu_list("3,7"),
        ];
        assert_eq!(spread_pin_order(&duplicated, None), [0, 1, 2, 3, 4, 5, 6, 7]);
        let adjacent = [parse_cpu_list("0-1"), parse_cpu_list("2-3")];
        assert_eq!(spread_pin_order(&adjacent, None), [0, 2, 1, 3]);
        let non_smt = [parse_cpu_list("0"), parse_cpu_list("1"), parse_cpu_list("2"), parse_cpu_list("3")];
        assert_eq!(spread_pin_order(&non_smt, None), [0, 1, 2, 3]);
        assert_eq!(spread_pin_order(&[], Some(&[3, 1])), [1, 3]);
    }
}
