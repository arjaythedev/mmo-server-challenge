//! What an official run needs explained afterwards, one line every 5 s on stderr:
//! CPU per thread and for the box, softnet drops, UDP socket errors, and the ENA
//! "allowance exceeded" counters. Everything here is readable without root. Runs on
//! its own thread, so a slow read never delays a tick. Linux only.

use std::collections::BTreeMap;
use std::fs::read_to_string as read;
use std::time::{Duration, Instant};

type Counters = BTreeMap<String, u64>;

pub fn spawn() {
    let _ = std::thread::Builder::new().name("sys-log".into()).spawn(|| {
        let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as f64;
        let (mut last, mut at) = (sample(), Instant::now());
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let (now, t) = (sample(), Instant::now());
            eprintln!("{}", line(&last, &now, (t - at).as_secs_f64() * hz));
            (last, at) = (now, t);
        }
    });
}

/// Counters by "group name"; a missing file is just a missing group.
fn sample() -> Counters {
    let mut c = Counters::new();
    let num = |s: Option<&&str>| s.and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    for e in std::fs::read_dir("/proc/self/task").into_iter().flatten().flatten() {
        let Ok(s) = read(e.path().join("stat")) else { continue };
        let (Some(a), Some(b)) = (s.find('('), s.rfind(')')) else { continue };
        let f: Vec<&str> = s[b + 1..].split_whitespace().collect(); // f[0] = state (field 3)
        *c.entry(format!("cpu {}", &s[a + 1..b])).or_default() += num(f.get(11)) + num(f.get(12)); // utime, stime
    }
    if let Some(l) = read("/proc/stat").ok().as_deref().and_then(|s| s.lines().next()) {
        let f: Vec<&str> = l.split_whitespace().skip(1).collect();
        for (k, i) in [("idle", 3), ("softirq", 6), ("steal", 7)] {
            c.insert(format!("box {k}"), num(f.get(i)));
        }
        c.insert("all".into(), f.iter().take(8).map(|v| num(Some(v))).sum());
    }
    for l in read("/proc/net/softnet_stat").unwrap_or_default().lines() {
        let f: Vec<u64> = l.split_whitespace().map(|v| u64::from_str_radix(v, 16).unwrap_or(0)).collect();
        for (k, i) in [("drops", 1), ("squeezed", 2)] {
            *c.entry(format!("softnet {k}")).or_default() += f.get(i).copied().unwrap_or(0);
        }
    }
    let snmp = read("/proc/net/snmp").unwrap_or_default();
    let udp: Vec<Vec<&str>> = snmp.lines().filter(|l| l.starts_with("Udp:")).map(|l| l.split_whitespace().collect()).collect();
    if let [names, vals, ..] = &udp[..] {
        for (n, v) in names.iter().zip(vals).filter(|(n, _)| n.ends_with("bufErrors")) {
            c.insert(format!("udp {n}"), num(Some(v)));
        }
    }
    for e in std::fs::read_dir("/sys/class/net").into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        for (k, v) in nic_stats(&name) {
            if let Some(k) = k.strip_suffix("_allowance_exceeded") {
                *c.entry(format!("ena {k}")).or_default() += v;
            }
        }
    }
    c
}

fn line(last: &Counters, now: &Counters, jiffies: f64) -> String {
    let d = |k: &str| now.get(k).copied().unwrap_or(0).saturating_sub(last.get(k).copied().unwrap_or(0));
    let (mut out, mut group) = (String::from("sys:"), "");
    for k in now.keys() {
        let Some((g, n)) = k.split_once(' ') else { continue };
        if g != group {
            out += &format!("{} {g}", if group.is_empty() { "" } else { " |" });
            group = g;
        }
        out += &match g {
            "cpu" => format!(" {n} {:.0}%", d(k) as f64 * 100.0 / jiffies),
            "box" => format!(" {n} {:.0}%", d(k) as f64 * 100.0 / d("all").max(1) as f64),
            _ => format!(" {n} {}", d(k)),
        };
    }
    out
}

/// The NIC's own statistics (what `ethtool -S` prints), by ioctl: ETHTOOL_GSTATS
/// needs no privilege. Empty for a driver that has none.
fn nic_stats(nic: &str) -> Vec<(String, u64)> {
    const SIOCETHTOOL: u64 = 0x8946;
    const GDRVINFO: u32 = 0x03;
    const GSTRINGS: u32 = 0x1b;
    const GSTATS: u32 = 0x1d;
    #[repr(C)]
    struct IfReq {
        name: [u8; 16],
        data: *mut u32,
        pad: [u64; 2],
    }
    if nic == "lo" || nic.len() > 15 {
        return Vec::new();
    }
    let Ok(sock) = std::net::UdpSocket::bind("127.0.0.1:0") else { return Vec::new() };
    let call = |buf: &mut Vec<u32>| {
        use std::os::fd::AsRawFd;
        let mut r = IfReq { name: [0; 16], data: buf.as_mut_ptr(), pad: [0; 2] };
        r.name[..nic.len()].copy_from_slice(nic.as_bytes());
        unsafe { libc::ioctl(sock.as_raw_fd(), SIOCETHTOOL as _, &mut r) == 0 }
    };
    let mut info = vec![0u32; 64]; // struct ethtool_drvinfo is 196 bytes, n_stats at 180
    info[0] = GDRVINFO;
    if !call(&mut info) || info[45] == 0 || info[45] > 100_000 {
        return Vec::new();
    }
    let n = info[45] as usize;
    let mut names = vec![0u32; 3 + (n + 64) * 8]; // cmd, string set 1 (statistics), len, then 32 bytes each
    (names[0], names[1], names[2]) = (GSTRINGS, 1, n as u32);
    let mut vals = vec![0u32; 2 + (n + 64) * 2]; // cmd, n_stats, then u64 each
    (vals[0], vals[1]) = (GSTATS, n as u32);
    if !call(&mut names) || !call(&mut vals) {
        return Vec::new();
    }
    let text: Vec<u8> = names[3..].iter().flat_map(|w| w.to_ne_bytes()).collect();
    (0..n)
        .map(|i| {
            let s = &text[i * 32..i * 32 + 32];
            let s = &s[..s.iter().position(|&b| b == 0).unwrap_or(32)];
            let v = u64::from_ne_bytes([vals[2 + 2 * i].to_ne_bytes(), vals[3 + 2 * i].to_ne_bytes()].concat().try_into().unwrap());
            (String::from_utf8_lossy(s).into_owned(), v)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sys_line() {
        let a = sample();
        let t = Instant::now();
        while t.elapsed() < Duration::from_millis(300) {} // burn CPU so a thread shows it
        let l = line(&a, &sample(), 30.0);
        eprintln!("{l}\nuid {} eth0 {:?}", unsafe { libc::getuid() }, nic_stats("eth0").iter().take(3).collect::<Vec<_>>());
        for g in ["sys: box idle", "| cpu ", "| softnet drops", "| udp ", "SndbufErrors"] {
            assert!(l.contains(g), "{g} missing: {l}");
        }
    }
}
