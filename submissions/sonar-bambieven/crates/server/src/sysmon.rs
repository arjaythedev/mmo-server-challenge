//! Host telemetry for the official run (customer request 2026-12-16): a side thread prints one `host` line every
//! 5 s to stderr, which the bench keeps in each stage's server log. It separates "the NIC shaped us" (AWS ENA
//! allowance counters) from "our tick was slow" (the tick report's percentiles) and from kernel-side trouble (UDP
//! buffer errors, softnet drops and squeezes, softirq load, THP compaction stalls). At start it prints the box and
//! read-back settings once, so we can see that setup.sh took effect.
//!
//! Everything here reads /proc, /sys and one unprivileged ethtool ioctl (ETHTOOL_GSTATS, like `ethtool -S`); it
//! never touches the game, and a missing file or a NIC without these stats just leaves its field out.

use std::fs;
use std::time::{Duration, Instant};

const EVERY: Duration = Duration::from_secs(5);

/// Start the telemetry thread (`SONAR_SYSMON=0` turns it off).
pub fn start() {
    if std::env::var("SONAR_SYSMON").is_ok_and(|v| v == "0") {
        return;
    }
    let _ = std::thread::Builder::new().name("sysmon".into()).spawn(|| {
        // lowest priority: it must never compete with the tick
        unsafe { libc::setpriority(libc::PRIO_PROCESS, 0, 19) };
        let iface = default_iface();
        eprintln!("{}", host_header(iface.as_deref()));
        let mut nic = iface.as_deref().and_then(Ena::open);
        if let Some(e) = &nic {
            eprintln!("host: nic stats watched: {}", e.names.join(" "));
        }
        let mut prev = Sample::take(iface.as_deref(), nic.as_mut());
        let mut t = Instant::now();
        loop {
            std::thread::sleep(EVERY);
            let cur = Sample::take(iface.as_deref(), nic.as_mut());
            let secs = t.elapsed().as_secs_f64();
            t = Instant::now();
            eprintln!("{}", cur.line(&prev, secs, nic.as_ref()));
            prev = cur;
        }
    });
}

/// The interface of the default route (the one the bots' traffic uses on the bench box).
fn default_iface() -> Option<String> {
    let s = fs::read_to_string("/proc/net/route").ok()?;
    parse_default_iface(&s)
}

fn parse_default_iface(route: &str) -> Option<String> {
    route.lines().skip(1).find_map(|l| {
        let mut f = l.split_whitespace();
        let (name, dest) = (f.next()?, f.next()?);
        (dest == "00000000").then(|| name.to_string())
    })
}

fn read_trim(p: &str) -> String {
    fs::read_to_string(p).map(|s| s.trim().to_string()).unwrap_or_else(|_| "?".into())
}

/// One-time line: kernel, CPUs, NIC driver and queues, THP mode, and the settings setup.sh is meant to change.
fn host_header(iface: Option<&str>) -> String {
    let kernel = read_trim("/proc/sys/kernel/osrelease");
    let cpus = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0);
    let model = fs::read_to_string("/proc/cpuinfo")
        .ok()
        .and_then(|s| s.lines().find(|l| l.starts_with("model name")).map(|l| l.split(':').nth(1).unwrap_or("").trim().to_string()))
        .unwrap_or_default();
    let thp = read_trim("/sys/kernel/mm/transparent_hugepage/enabled");
    let mut s = format!("host: kernel {kernel} | {cpus} cpus ({model}) | thp {thp}");
    if let Some(i) = iface {
        let drv = fs::read_link(format!("/sys/class/net/{i}/device/driver"))
            .ok()
            .and_then(|p| p.file_name().map(|f| f.to_string_lossy().into_owned()))
            .unwrap_or_else(|| "?".into());
        let q = |pre: &str| {
            fs::read_dir(format!("/sys/class/net/{i}/queues"))
                .map(|d| d.flatten().filter(|e| e.file_name().to_string_lossy().starts_with(pre)).count())
                .unwrap_or(0)
        };
        let mtu = read_trim(&format!("/sys/class/net/{i}/mtu"));
        s += &format!(" | nic {i} driver {drv} mtu {mtu} queues rx {} tx {}", q("rx-"), q("tx-"));
    }
    let k = |p: &str| read_trim(&format!("/proc/sys/{p}"));
    s += &format!(
        "\nhost: sysctl rmem_max {} wmem_max {} netdev_budget {} netdev_budget_usecs {} netdev_max_backlog {} busy_poll {} busy_read {} udp_mem [{}]",
        k("net/core/rmem_max"),
        k("net/core/wmem_max"),
        k("net/core/netdev_budget"),
        k("net/core/netdev_budget_usecs"),
        k("net/core/netdev_max_backlog"),
        k("net/core/busy_poll"),
        k("net/core/busy_read"),
        k("net/ipv4/udp_mem"),
    );
    s
}

/// NIC driver statistics through the ethtool ioctl, kept to the counters that tell us about shaping and drops:
/// ENA's `*_allowance_exceeded`, plus any queue `stop`/`drop` totals the driver reports at the top level.
struct Ena {
    fd: i32,
    ifname: [u8; 16],
    n: usize,
    /// indexes of the watched counters in the driver's full stats array
    pick: Vec<usize>,
    names: Vec<String>,
    buf: Vec<u64>,
}

const SIOCETHTOOL: libc::c_ulong = 0x8946;
const ETHTOOL_GDRVINFO: u32 = 0x03;
const ETHTOOL_GSTRINGS: u32 = 0x1b;
const ETHTOOL_GSTATS: u32 = 0x1d;
const ETH_SS_STATS: u32 = 1;
const ETH_GSTRING_LEN: usize = 32;

#[repr(C)]
struct IfReq {
    name: [u8; 16],
    data: *mut libc::c_void,
    _pad: [u8; 16],
}

impl Ena {
    fn open(iface: &str) -> Option<Ena> {
        let mut ifname = [0u8; 16];
        let b = iface.as_bytes();
        if b.len() >= 16 {
            return None;
        }
        ifname[..b.len()].copy_from_slice(b);
        let fd = unsafe { libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, 0) };
        if fd < 0 {
            return None;
        }
        let mut e = Ena { fd, ifname, n: 0, pick: Vec::new(), names: Vec::new(), buf: Vec::new() };
        // struct ethtool_drvinfo: n_stats is the u32 at byte 180 of 196
        let mut info = [0u8; 196];
        info[..4].copy_from_slice(&ETHTOOL_GDRVINFO.to_ne_bytes());
        if !e.ioctl(info.as_mut_ptr()) {
            return None;
        }
        e.n = u32::from_ne_bytes(info[180..184].try_into().unwrap()) as usize;
        if e.n == 0 || e.n > 100_000 {
            return None;
        }
        // struct ethtool_gstrings: cmd, string_set, len, then len x 32-byte names
        let mut s = vec![0u8; 12 + e.n * ETH_GSTRING_LEN];
        s[..4].copy_from_slice(&ETHTOOL_GSTRINGS.to_ne_bytes());
        s[4..8].copy_from_slice(&ETH_SS_STATS.to_ne_bytes());
        s[8..12].copy_from_slice(&(e.n as u32).to_ne_bytes());
        if !e.ioctl(s.as_mut_ptr()) {
            return None;
        }
        for i in 0..e.n {
            let raw = &s[12 + i * ETH_GSTRING_LEN..12 + (i + 1) * ETH_GSTRING_LEN];
            let name = String::from_utf8_lossy(&raw[..raw.iter().position(|&c| c == 0).unwrap_or(raw.len())]).into_owned();
            if watched(&name) {
                e.pick.push(i);
                e.names.push(name);
            }
        }
        if e.pick.is_empty() {
            return None;
        }
        e.buf = vec![0u64; 1 + e.n];
        Some(e)
    }

    fn ioctl(&self, data: *mut u8) -> bool {
        let mut req = IfReq { name: self.ifname, data: data as *mut libc::c_void, _pad: [0; 16] };
        unsafe { libc::ioctl(self.fd, SIOCETHTOOL as _, &mut req as *mut IfReq) == 0 }
    }

    /// The watched counters now, in `names` order.
    fn read(&mut self, out: &mut Vec<u64>) {
        out.clear();
        // struct ethtool_stats: cmd, n_stats, then n_stats x u64
        let hdr = (ETHTOOL_GSTATS as u64) | ((self.n as u64) << 32);
        self.buf[0] = hdr;
        let p = self.buf.as_mut_ptr() as *mut u8;
        if self.ioctl(p) {
            out.extend(self.pick.iter().map(|&i| self.buf[1 + i]));
        }
    }
}

/// Driver counters worth a timeline: shaping (ENA), and top-level drops or queue stops.
fn watched(name: &str) -> bool {
    name.ends_with("_allowance_exceeded")
        || (!name.starts_with("queue_") && (name.contains("drop") || name.ends_with("queue_stop") || name.contains("tx_timeout")))
}

#[derive(Default)]
struct Sample {
    nic: Vec<u64>,
    /// /sys/class/net/<if>/statistics: tx_bytes tx_packets tx_dropped rx_bytes rx_packets rx_dropped
    dev: [u64; 6],
    /// /proc/net/snmp Udp: InDatagrams InErrors OutDatagrams RcvbufErrors SndbufErrors
    udp: [u64; 5],
    /// /proc/net/softnet_stat summed over CPUs: dropped, time_squeeze
    softnet: [u64; 2],
    /// /proc/stat cpu: user+nice, system, irq, softirq, idle+iowait, steal (jiffies)
    cpu: [u64; 6],
    /// this process: utime + stime (jiffies)
    proc_cpu: u64,
    rss_kb: u64,
    thp_kb: u64,
    /// /proc/vmstat: compact_stall, thp_fault_fallback, thp_collapse_alloc
    vm: [u64; 3],
}

impl Sample {
    fn take(iface: Option<&str>, nic: Option<&mut Ena>) -> Sample {
        let mut s = Sample::default();
        if let Some(e) = nic {
            e.read(&mut s.nic);
        }
        if let Some(i) = iface {
            for (k, f) in ["tx_bytes", "tx_packets", "tx_dropped", "rx_bytes", "rx_packets", "rx_dropped"].iter().enumerate() {
                s.dev[k] = read_trim(&format!("/sys/class/net/{i}/statistics/{f}")).parse().unwrap_or(0);
            }
        }
        if let Ok(t) = fs::read_to_string("/proc/net/snmp") {
            s.udp = parse_snmp_udp(&t);
        }
        if let Ok(t) = fs::read_to_string("/proc/net/softnet_stat") {
            s.softnet = parse_softnet(&t);
        }
        if let Ok(t) = fs::read_to_string("/proc/stat") {
            s.cpu = parse_stat_cpu(&t);
        }
        if let Ok(t) = fs::read_to_string("/proc/self/stat") {
            s.proc_cpu = parse_self_cpu(&t);
        }
        if let Ok(t) = fs::read_to_string("/proc/self/status") {
            s.rss_kb = kb_field(&t, "VmRSS:");
        }
        if let Ok(t) = fs::read_to_string("/proc/self/smaps_rollup") {
            s.thp_kb = kb_field(&t, "AnonHugePages:");
        }
        if let Ok(t) = fs::read_to_string("/proc/vmstat") {
            s.vm = parse_vmstat(&t);
        }
        s
    }

    fn line(&self, p: &Sample, secs: f64, nic: Option<&Ena>) -> String {
        let d = |a: u64, b: u64| a.saturating_sub(b);
        let hz = 100.0 * secs; // USER_HZ
        let mut s = String::from("host:");
        if let Some(e) = nic {
            if self.nic.len() == e.names.len() && p.nic.len() == e.names.len() {
                let parts: Vec<String> = e
                    .names
                    .iter()
                    .zip(self.nic.iter().zip(&p.nic))
                    .map(|(n, (a, b))| format!("{} +{}", n.trim_end_matches("_allowance_exceeded"), d(*a, *b)))
                    .collect();
                s += &format!(" nic {} |", parts.join(" "));
            }
        }
        let dv = |k: usize| d(self.dev[k], p.dev[k]) as f64 / secs;
        s += &format!(
            " link tx {:.0} Mbit/s {:.0} kpps drop +{} rx {:.0} Mbit/s {:.0} kpps drop +{} |",
            dv(0) * 8.0 / 1e6,
            dv(1) / 1e3,
            d(self.dev[2], p.dev[2]),
            dv(3) * 8.0 / 1e6,
            dv(4) / 1e3,
            d(self.dev[5], p.dev[5]),
        );
        let du = |k: usize| d(self.udp[k], p.udp[k]);
        s += &format!(
            " udp in {:.0}/s out {:.0}/s in-err +{} rcvbuf-err +{} sndbuf-err +{} | softnet drop +{} squeeze +{} |",
            du(0) as f64 / secs,
            du(2) as f64 / secs,
            du(1),
            du(3),
            du(4),
            d(self.softnet[0], p.softnet[0]),
            d(self.softnet[1], p.softnet[1]),
        );
        let dc = |k: usize| d(self.cpu[k], p.cpu[k]) as f64 / hz;
        s += &format!(
            " cores usr {:.2} sys {:.2} irq {:.2} softirq {:.2} idle {:.2} steal {:.2} (server {:.2}) |",
            dc(0),
            dc(1),
            dc(2),
            dc(3),
            dc(4),
            dc(5),
            d(self.proc_cpu, p.proc_cpu) as f64 / hz,
        );
        s += &format!(
            " rss {} MB thp {} MB | compact_stall +{} thp_fallback +{} thp_collapse +{}",
            self.rss_kb / 1024,
            self.thp_kb / 1024,
            d(self.vm[0], p.vm[0]),
            d(self.vm[1], p.vm[1]),
            d(self.vm[2], p.vm[2]),
        );
        s
    }
}

fn parse_snmp_udp(t: &str) -> [u64; 5] {
    let mut out = [0; 5];
    let mut it = t.lines().filter(|l| l.starts_with("Udp:"));
    if let (Some(h), Some(v)) = (it.next(), it.next()) {
        let hs: Vec<&str> = h.split_whitespace().collect();
        let vs: Vec<&str> = v.split_whitespace().collect();
        for (k, want) in ["InDatagrams", "InErrors", "OutDatagrams", "RcvbufErrors", "SndbufErrors"].iter().enumerate() {
            if let Some(i) = hs.iter().position(|h| h == want) {
                out[k] = vs.get(i).and_then(|v| v.parse().ok()).unwrap_or(0);
            }
        }
    }
    out
}

fn parse_softnet(t: &str) -> [u64; 2] {
    let mut out = [0; 2];
    for l in t.lines() {
        let f: Vec<&str> = l.split_whitespace().collect();
        if f.len() >= 3 {
            out[0] += u64::from_str_radix(f[1], 16).unwrap_or(0);
            out[1] += u64::from_str_radix(f[2], 16).unwrap_or(0);
        }
    }
    out
}

fn parse_stat_cpu(t: &str) -> [u64; 6] {
    let Some(l) = t.lines().find(|l| l.starts_with("cpu ")) else { return [0; 6] };
    let v: Vec<u64> = l.split_whitespace().skip(1).map(|x| x.parse().unwrap_or(0)).collect();
    let g = |i: usize| v.get(i).copied().unwrap_or(0);
    // user nice system idle iowait irq softirq steal
    [g(0) + g(1), g(2), g(5), g(6), g(3) + g(4), g(7)]
}

fn parse_self_cpu(t: &str) -> u64 {
    // fields after the ")" that ends comm: state is field 3, utime 14, stime 15
    let Some(rest) = t.rsplit_once(')').map(|(_, r)| r) else { return 0 };
    let f: Vec<&str> = rest.split_whitespace().collect();
    let g = |i: usize| f.get(i).and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
    g(11) + g(12)
}

fn kb_field(t: &str, key: &str) -> u64 {
    t.lines()
        .find(|l| l.starts_with(key))
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

fn parse_vmstat(t: &str) -> [u64; 3] {
    let mut out = [0; 3];
    for l in t.lines() {
        let mut f = l.split_whitespace();
        let (Some(k), Some(v)) = (f.next(), f.next()) else { continue };
        let i = match k {
            "compact_stall" => 0,
            "thp_fault_fallback" => 1,
            "thp_collapse_alloc" => 2,
            _ => continue,
        };
        out[i] = v.parse().unwrap_or(0);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_proc_files() {
        let route = "Iface\tDestination\tGateway\nens5\t0010A8C0\t00000000\nens5\t00000000\t0110A8C0\n";
        assert_eq!(parse_default_iface(route).as_deref(), Some("ens5"));
        let snmp = "Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors\nUdp: 10 1 2 30 4 5 0\n";
        assert_eq!(parse_snmp_udp(snmp), [10, 2, 30, 4, 5]);
        assert_eq!(parse_softnet("0000000a 00000002 00000003 0\n00000001 00000001 00000010 0\n"), [3, 19]);
        assert_eq!(parse_stat_cpu("cpu  1 2 3 4 5 6 7 8 0 0\ncpu0 1 1 1 1\n"), [3, 3, 6, 7, 9, 8]);
        let st = "42 (sonar server) R 1 2 3 4 5 6 7 8 9 10 111 222 0 0";
        assert_eq!(parse_self_cpu(st), 333);
        assert_eq!(kb_field("VmRSS:\t  51200 kB\n", "VmRSS:"), 51200);
        assert_eq!(parse_vmstat("compact_stall 7\nthp_fault_fallback 2\nthp_collapse_alloc 1\n"), [7, 2, 1]);
        assert!(watched("bw_out_allowance_exceeded") && watched("pps_allowance_exceeded") && !watched("queue_0_tx_drops"));
    }

    #[test]
    fn a_sample_line_reads_on_this_box() {
        let iface = default_iface();
        let mut nic = iface.as_deref().and_then(Ena::open);
        let a = Sample::take(iface.as_deref(), nic.as_mut());
        let b = Sample::take(iface.as_deref(), nic.as_mut());
        let l = b.line(&a, 1.0, nic.as_ref());
        assert!(l.starts_with("host:") && l.contains("udp in") && l.contains("cores usr"), "{l}");
        assert!(host_header(iface.as_deref()).starts_with("host: kernel"));
    }
}
