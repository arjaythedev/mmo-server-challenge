//! Low-overhead official-run system telemetry (Linux only): a detached thread
//! samples `/proc/stat`, `/proc/net/softnet_stat` and `/proc/net/snmp` every 5 s
//! and prints one compact delta line to stderr. Disable with `TIDE_SYS_LOG=0`.

use std::io::Write as _;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CpuSample {
    pub user: u64, pub nice: u64, pub system: u64, pub idle: u64,
    pub iowait: u64, pub irq: u64, pub softirq: u64, pub steal: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SoftnetSample { pub processed: u64, pub dropped: u64, pub time_squeeze: u64 }

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UdpSample {
    pub in_errors: u64, pub rcvbuf_errors: u64, pub sndbuf_errors: u64, pub out_datagrams: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SysSample { pub cpu: CpuSample, pub softnet: SoftnetSample, pub udp: UdpSample }

pub fn parse_sys_log_enabled(raw: Option<&str>) -> bool {
    raw.map_or(true, |s| s.trim() != "0")
}

pub fn parse_proc_stat_cpu(text: &str) -> Option<CpuSample> {
    let line = text.lines().find(|l| l.split_whitespace().next() == Some("cpu"))?;
    let mut fields = line.split_whitespace().skip(1);
    let mut next = || fields.next()?.parse::<u64>().ok();
    Some(CpuSample {
        user: next()?, nice: next()?, system: next()?, idle: next()?,
        iowait: next()?, irq: next()?, softirq: next()?, steal: next()?,
    })
}

pub fn parse_softnet_stat(text: &str) -> SoftnetSample {
    let mut sample = SoftnetSample::default();
    for line in text.lines() {
        let mut cols = line.split_whitespace();
        let (Some(p), Some(d), Some(s)) = (cols.next(), cols.next(), cols.next()) else { continue };
        let (Ok(p), Ok(d), Ok(s)) = (u64::from_str_radix(p, 16), u64::from_str_radix(d, 16), u64::from_str_radix(s, 16)) else { continue };
        sample.processed = sample.processed.saturating_add(p);
        sample.dropped = sample.dropped.saturating_add(d);
        sample.time_squeeze = sample.time_squeeze.saturating_add(s);
    }
    sample
}

const UDP_FIELDS: [&str; 4] = ["InErrors", "RcvbufErrors", "SndbufErrors", "OutDatagrams"];

pub fn parse_udp_snmp(text: &str) -> UdpSample {
    let mut sample = UdpSample::default();
    let mut headers: Vec<&str> = Vec::new();
    for line in text.lines() {
        let Some(rest) = line.trim_start().strip_prefix("Udp:") else { continue };
        let cols: Vec<&str> = rest.split_whitespace().collect();
        if cols.iter().any(|c| UDP_FIELDS.contains(c)) {
            headers = cols;
            continue;
        }
        for (name, value) in headers.iter().zip(cols.iter()) {
            let Ok(value) = value.parse::<u64>() else { continue };
            match *name {
                "InErrors" => sample.in_errors = value,
                "RcvbufErrors" => sample.rcvbuf_errors = value,
                "SndbufErrors" => sample.sndbuf_errors = value,
                "OutDatagrams" => sample.out_datagrams = value,
                _ => {}
            }
        }
        if !headers.is_empty() { break; }
    }
    sample
}

fn delta(cur: u64, prev: u64) -> u64 { cur.saturating_sub(prev) }

fn pct(part: u64, total: u64) -> f64 {
    if total == 0 { 0.0 } else { 100.0 * part as f64 / total as f64 }
}

pub fn format_delta_line(prev: &SysSample, cur: &SysSample) -> String {
    let (p, c) = (&prev.cpu, &cur.cpu);
    let d = [
        delta(c.user, p.user), delta(c.nice, p.nice), delta(c.system, p.system),
        delta(c.idle, p.idle), delta(c.iowait, p.iowait), delta(c.irq, p.irq),
        delta(c.softirq, p.softirq), delta(c.steal, p.steal),
    ];
    let total = d.iter().fold(0u64, |a, &v| a.saturating_add(v));
    let (u, s) = (d[0].saturating_add(d[1]), d[2].saturating_add(d[5]));
    let (idle, si, st) = (d[3].saturating_add(d[4]), d[6], d[7]);
    let (ps, cs) = (&prev.softnet, &cur.softnet);
    let (pd, pdrop, psq) = (delta(cs.processed, ps.processed), delta(cs.dropped, ps.dropped), delta(cs.time_squeeze, ps.time_squeeze));
    let (pu, cu) = (&prev.udp, &cur.udp);
    let (ie, rbe) = (delta(cu.in_errors, pu.in_errors), delta(cu.rcvbuf_errors, pu.rcvbuf_errors));
    let (sbe, out) = (delta(cu.sndbuf_errors, pu.sndbuf_errors), delta(cu.out_datagrams, pu.out_datagrams));
    format!(
        "sys | cpu u{:.1}% s{:.1}% i{:.1}% si{:.1}% st{:.1}% (ticks u{} n{} s{} i{} w{} q{} si{} st{}) | softnet p{pd} d{pdrop} sq{psq} | udp ie{ie} rbe{rbe} sbe{sbe} out{out}",
        pct(u, total), pct(s, total), pct(idle, total), pct(si, total), pct(st, total),
        d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7],
    )
}

/// Spawn the detached telemetry thread; no-op on non-Linux hosts or when `TIDE_SYS_LOG=0`.
pub fn spawn() {
    #[cfg(target_os = "linux")]
    spawn_linux();
}

#[cfg(target_os = "linux")]
fn spawn_linux() {
    let enabled = parse_sys_log_enabled(std::env::var("TIDE_SYS_LOG").ok().as_deref());
    if !enabled { return; }
    let _ = std::thread::Builder::new().name("sys-log".into()).spawn(|| {
        let mut prev: Option<SysSample> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(5));
            let Some(cur) = read_sample() else { continue };
            if let Some(p) = &prev {
                let _ = writeln!(std::io::stderr(), "{}", format_delta_line(p, &cur));
            }
            prev = Some(cur);
        }
    });
}

#[cfg(target_os = "linux")]
fn read_sample() -> Option<SysSample> {
    let stat = std::fs::read_to_string("/proc/stat").ok()?;
    let cpu = parse_proc_stat_cpu(&stat)?;
    let read = |path: &str| std::fs::read_to_string(path).unwrap_or_default();
    let softnet = parse_softnet_stat(&read("/proc/net/softnet_stat"));
    let udp = parse_udp_snmp(&read("/proc/net/snmp"));
    Some(SysSample { cpu, softnet, udp })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(u: u64, n: u64, s: u64, i: u64, w: u64, q: u64, si: u64, st: u64) -> CpuSample {
        CpuSample { user: u, nice: n, system: s, idle: i, iowait: w, irq: q, softirq: si, steal: st }
    }
    fn sn(processed: u64, dropped: u64, time_squeeze: u64) -> SoftnetSample { SoftnetSample { processed, dropped, time_squeeze } }
    fn udp(in_errors: u64, rcvbuf_errors: u64, sndbuf_errors: u64, out_datagrams: u64) -> UdpSample {
        UdpSample { in_errors, rcvbuf_errors, sndbuf_errors, out_datagrams }
    }
    fn sys(cpu: CpuSample, softnet: SoftnetSample, udp: UdpSample) -> SysSample { SysSample { cpu, softnet, udp } }

    #[test]
    fn parse_env() {
        assert!(parse_sys_log_enabled(None) && parse_sys_log_enabled(Some("1")) && parse_sys_log_enabled(Some("yes")));
        assert!(!parse_sys_log_enabled(Some("0")) && !parse_sys_log_enabled(Some(" 0 ")));
    }
    #[test]
    fn parse_stat_cpu() {
        let text = "cpu  10 2 3 100 4 5 6 7 0 0\ncpu0 6 1 1 50 2 2 3 3 0 0\nctxt 42\n";
        assert_eq!(parse_proc_stat_cpu(text), Some(c(10, 2, 3, 100, 4, 5, 6, 7)));
        assert_eq!(parse_proc_stat_cpu("cpu0 1 2 3 4 5 6 7 8"), None);
    }
    #[test]
    fn parse_softnet() {
        let text = "00000100 00000002 00000003 00000000\n0000000a 00000001 00000004 00000000\n";
        assert_eq!(parse_softnet_stat(text), sn(0x10a, 3, 7));
    }
    #[test]
    fn parse_udp() {
        let text = "Ip: Forwarding DefaultTTL InReceives\nIp: 2 64 12345\n\
                    Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors\n\
                    Udp: 900 12 5 800 3 4 1\n";
        assert_eq!(parse_udp_snmp(text), udp(5, 3, 4, 800));
    }
    #[test]
    fn format_delta() {
        let prev = sys(c(100, 10, 20, 500, 30, 5, 7, 3), sn(10, 2, 1), udp(1, 2, 3, 100));
        let cur = sys(c(110, 10, 24, 540, 34, 6, 9, 4), sn(25, 4, 3), udp(2, 3, 5, 140));
        assert_eq!(format_delta_line(&prev, &cur), "sys | cpu u16.1% s8.1% i71.0% si3.2% st1.6% (ticks u10 n0 s4 i40 w4 q1 si2 st1) | softnet p15 d2 sq2 | udp ie1 rbe1 sbe2 out40");
        let lower = sys(c(50, 5, 10, 400, 10, 1, 1, 1), sn(5, 1, 0), udp(0, 1, 1, 50));
        assert_eq!(format_delta_line(&prev, &lower), "sys | cpu u0.0% s0.0% i0.0% si0.0% st0.0% (ticks u0 n0 s0 i0 w0 q0 si0 st0) | softnet p0 d0 sq0 | udp ie0 rbe0 sbe0 out0");
    }
}
