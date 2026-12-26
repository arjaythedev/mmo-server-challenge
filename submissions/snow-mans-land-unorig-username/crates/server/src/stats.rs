//! Counters the workers bump, printed as one line every 5 s by a side thread (spec 6.10).

use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Duration;

const EVERY: Duration = Duration::from_secs(5);
/// Sample rows: microseconds per tick for ingest and apply, then per worker tick for the send phase, its
/// view, pack and flush steps, the wake lateness and the wait for other workers' chunks of its table
/// before ingest; `SPREAD` is per tick.
const INGEST: usize = 0;
const APPLY: usize = 1;
const SEND: usize = 2;
const VIEW: usize = 3;
const PACK: usize = 4;
const FLUSH: usize = 5;
const LATE: usize = 6;
const SPREAD: usize = 7;
const WAIT: usize = 8;

/// One worker's send phase, summed over its clients: nanoseconds in visibility (`vis::view`, with the
/// per-client setup before it), in packing (frames, extension pushes, reliable lane, `pack_tick`,
/// queueing) and in `sendmmsg`, the STATE records built and the spans they were cut into, and the chunks
/// it sent from other workers' tables.
#[derive(Default, Debug, Clone, Copy)]
pub struct SendSplit {
    pub view: u64,
    pub pack: u64,
    pub flush: u64,
    pub records: u64,
    pub spans: u64,
    pub stolen: u64,
}

#[derive(Default)]
struct Samples {
    us: [Vec<u32>; 9],
    /// The tick whose send phases are coming in, with the shortest and longest so far (microseconds).
    open: Option<(u32, u32, u32)>,
    /// Each worker's slowest send phase this interval (microseconds), by worker index.
    wmax: Vec<u32>,
    /// Chunks sent by a worker other than their owner this interval.
    stolen: u64,
}

#[derive(Default)]
pub struct Stats {
    pub players: AtomicU64,
    pub tx_bytes: AtomicU64,
    pub tx_pkts: AtomicU64,
    /// Extension frame bytes (0xA0-0xA6) queued on the reliable lane, against `tx_bytes` (all egress).
    pub ext_bytes: AtomicU64,
    /// INFO and LEAVE frame bytes queued on the reliable lane, against `tx_bytes`.
    pub info_bytes: AtomicU64,
    pub leave_bytes: AtomicU64,
    pub eagain: AtomicU64,
    pub other_err: AtomicU64,
    /// GSO messages the kernel refused, sent again as single datagrams.
    pub gso_fallback: AtomicU64,
    pub resends: AtomicU64,
    samples: Mutex<Samples>,
    /// `[game]` lines from phase 2 not yet printed, each after a newline; the side thread prints them after
    /// its own line, so the tick never waits on stderr.
    game_line: Mutex<String>,
    /// Each worker's thread id, by worker index (0 until it registers), for its /proc schedstat.
    tids: Mutex<Vec<i32>>,
}

fn us(ns: u64) -> u32 {
    (ns / 1000).min(u32::MAX as u64) as u32
}

impl Stats {
    pub fn phase(&self, i: usize, us: u32) {
        self.samples.lock().unwrap().us[i].push(us);
    }

    /// Worker `w`'s send phase of `tick` (`total` ns, split as `sp`), how late it woke for the tick (`late`
    /// ns) and how long it then waited for its table's chunks (`wait` ns), in one lock. A tick's spread (longest minus shortest send phase) is recorded when the
    /// first send phase of a later tick arrives: the phase barriers keep every worker within one tick.
    pub fn send_phase(&self, w: usize, tick: u32, total: u64, late: u64, wait: u64, sp: &SendSplit) {
        let mut s = self.samples.lock().unwrap();
        for (i, ns) in [(SEND, total), (VIEW, sp.view), (PACK, sp.pack), (FLUSH, sp.flush), (LATE, late), (WAIT, wait)] {
            s.us[i].push(us(ns));
        }
        s.stolen += sp.stolen;
        let t = us(total);
        if s.wmax.len() <= w {
            s.wmax.resize(w + 1, 0);
        }
        s.wmax[w] = s.wmax[w].max(t);
        s.open = match s.open {
            Some((k, lo, hi)) if k == tick => Some((k, lo.min(t), hi.max(t))),
            prev => {
                if let Some((_, lo, hi)) = prev {
                    s.us[SPREAD].push(hi - lo);
                }
                Some((tick, t, t))
            }
        };
    }

    pub fn push_game_line(&self, line: &str) {
        let mut g = self.game_line.lock().unwrap();
        g.push('\n');
        g.push_str(line);
    }

    /// Called once by worker `w` on its own thread.
    pub fn register_worker(&self, w: usize) {
        let mut t = self.tids.lock().unwrap();
        if t.len() <= w {
            t.resize(w + 1, 0);
        }
        // SAFETY: gettid takes no arguments and only returns the caller's thread id.
        t[w] = unsafe { libc::syscall(libc::SYS_gettid) } as i32;
    }

    /// Per worker since the last call: ms runnable but waiting for its CPU (`rq`) and ms running (`run`)
    /// from /proc/self/task/<tid>/schedstat ("?" where the kernel keeps no schedstat), and how often another
    /// task took its CPU (`preempt`, nonvoluntary context switches, from status). A slow send phase with a
    /// big `rq` or `preempt` was sharing its CPU.
    fn sched(&self, prev: &mut Vec<[u64; 3]>) -> String {
        let tids = self.tids.lock().unwrap().clone();
        prev.resize(tids.len(), [0; 3]);
        let mut cols: [Vec<String>; 3] = Default::default();
        for (&t, p) in tids.iter().zip(prev.iter_mut()) {
            let read = |f: &str| if t == 0 { String::new() } else { std::fs::read_to_string(format!("/proc/self/task/{t}/{f}")).unwrap_or_default() };
            let ss: Vec<u64> = read("schedstat").split_whitespace().filter_map(|x| x.parse().ok()).collect();
            let nv: Option<u64> = read("status").lines().find_map(|l| l.strip_prefix("nonvoluntary_ctxt_switches:")).and_then(|v| v.trim().parse().ok());
            // a worker always has run time, so 0 means the kernel reports no schedstat
            let (run, rq) = (ss.first().copied().filter(|&v| v > 0), ss.get(1).copied().filter(|_| ss[0] > 0));
            let now = [rq, run, nv];
            for i in 0..3 {
                let per = if i < 2 { 1_000_000 } else { 1 }; // ns to ms; switches as counted
                cols[i].push(now[i].map_or("?".to_string(), |v| (v.saturating_sub(p[i]) / per).to_string()));
                p[i] = now[i].unwrap_or(0);
            }
        }
        format!("rq {} run {} preempt {}", cols[0].join(","), cols[1].join(","), cols[2].join(","))
    }

    pub fn print_forever(&self) {
        let mut prev = Vec::new(); // per worker: the last rq and run ns and preempt count read
        loop {
            std::thread::sleep(EVERY);
            let l = self.line(EVERY.as_secs_f64());
            let (head, game) = l.split_at(l.find('\n').unwrap_or(l.len()));
            // not eprintln!: a failed write must not panic, which with panic = "abort" would end the server
            let _ = writeln!(std::io::stderr(), "{head} | {}{game}", self.sched(&mut prev));
        }
    }

    /// One report covering the last `secs`, then the `[game]` lines pushed since the last one; interval
    /// counters restart.
    fn line(&self, secs: f64) -> String {
        let (mut ph, wmax, stolen) = {
            let mut s = self.samples.lock().unwrap();
            // the values restart, the vector stays: workers allocate nothing after the first report
            let wmax: Vec<String> = s.wmax.iter_mut().map(|v| format!("{:.0}", std::mem::take(v) as f64 / 1000.0)).collect();
            (std::mem::take(&mut s.us), if wmax.is_empty() { "-".to_string() } else { wmax.join(",") }, std::mem::take(&mut s.stolen))
        };
        let game = std::mem::take(&mut *self.game_line.lock().unwrap());
        let q = |v: &mut Vec<u32>, qs: &[f64]| {
            if v.is_empty() {
                return "-".to_string();
            }
            v.sort_unstable();
            qs.iter().map(|&f| format!("{:.2}", v[((v.len() - 1) as f64 * f) as usize] as f64 / 1000.0)).collect::<Vec<_>>().join("/")
        };
        let ms = |v: &mut Vec<u32>| q(v, &[0.5, 0.99, 1.0]);
        let p = |v: &mut Vec<u32>| q(v, &[0.5, 0.99]);
        let tx = self.tx_bytes.swap(0, Relaxed);
        let ext = self.ext_bytes.swap(0, Relaxed);
        let pct = |b: u64| if tx == 0 { 0.0 } else { 100.0 * b as f64 / tx as f64 };
        format!(
            "players {} | ms p50/p99/max ingest {} apply {} send {} | tx {:.2} MB/s {:.0} pkt/s | eagain {} other_err {} gso_fallback {} | resends {} | ext {:.1}% info {:.1}% leave {:.1}% | wmax {wmax} | send ms p50/p99 view {} pack {} flush {} spread {} late {} wait {} | stolen {stolen}{game}",
            self.players.load(Relaxed),
            ms(&mut ph[INGEST]),
            ms(&mut ph[APPLY]),
            ms(&mut ph[SEND]),
            tx as f64 / secs / 1e6,
            self.tx_pkts.swap(0, Relaxed) as f64 / secs,
            self.eagain.swap(0, Relaxed),
            self.other_err.swap(0, Relaxed),
            self.gso_fallback.swap(0, Relaxed),
            self.resends.swap(0, Relaxed),
            pct(ext),
            pct(self.info_bytes.swap(0, Relaxed)),
            pct(self.leave_bytes.swap(0, Relaxed)),
            p(&mut ph[VIEW]),
            p(&mut ph[PACK]),
            p(&mut ph[FLUSH]),
            p(&mut ph[SPREAD]),
            p(&mut ph[LATE]),
            p(&mut ph[WAIT]),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_percentiles_and_rates() {
        let s = Stats::default();
        s.players.store(7, Relaxed);
        for us in 1..=100 {
            s.phase(APPLY, us * 10);
        }
        s.tx_bytes.store(10_000_000, Relaxed);
        s.tx_pkts.store(500, Relaxed);
        s.resends.store(3, Relaxed);
        s.gso_fallback.store(2, Relaxed);
        let l = s.line(5.0);
        assert!(l.starts_with("players 7 |"), "{l}");
        assert!(l.contains("ingest - apply 0.50/0.99/1.00 send -"), "{l}");
        assert!(l.contains("tx 2.00 MB/s 100 pkt/s") && l.contains("other_err 0 gso_fallback 2 | resends 3") && l.contains("ext 0.0% info 0.0% leave 0.0% | wmax - |"), "{l}");
        assert!(l.ends_with("| send ms p50/p99 view - pack - flush - spread - late - wait - | stolen 0"), "{l}");
        assert!(s.line(5.0).contains("apply - "), "samples restart each report");
    }

    #[test]
    fn send_phase_split_spread_and_lateness() {
        let s = Stats::default();
        let ms = |v: u64| v * 1_000_000;
        // tick 5: workers 0 and 1 take 10 and 13 ms; tick 6 closes it and stays open (one worker so far)
        s.send_phase(0, 5, ms(10), 40_000, 0, &SendSplit { view: ms(4), pack: ms(2), flush: ms(3), records: 9, spans: 0, stolen: 0 });
        s.send_phase(1, 5, ms(13), 60_000, ms(2), &SendSplit { view: ms(6), pack: ms(2), flush: ms(5), records: 9, spans: 0, stolen: 3 });
        s.send_phase(0, 6, ms(11), 50_000, ms(2), &SendSplit { view: ms(5), pack: ms(2), flush: ms(4), records: 9, spans: 0, stolen: 1 });
        let l = s.line(5.0);
        assert!(l.contains("send 11.00/11.00/13.00 |") && l.contains("| wmax 11,13 |"), "{l}");
        assert!(l.ends_with("| send ms p50/p99 view 5.00/5.00 pack 2.00/2.00 flush 4.00/4.00 spread 3.00/3.00 late 0.05/0.05 wait 2.00/2.00 | stolen 4"), "{l}");
        // the open tick survives the report: tick 7 closes tick 6 with one worker, spread 0; maxima restart
        s.send_phase(0, 7, ms(11), 0, 0, &SendSplit::default());
        let l = s.line(5.0);
        assert!(l.contains("spread 0.00/0.00") && l.contains("| wmax 11,0 |") && l.ends_with("| stolen 0"), "{l}");
    }

    #[test]
    fn sched_reads_each_registered_worker() {
        let s = Stats::default();
        let mut prev = Vec::new();
        assert_eq!(s.sched(&mut prev), "rq  run  preempt ", "no workers yet");
        s.register_worker(1);
        let l = s.sched(&mut prev);
        assert!(l.starts_with("rq ?,") && l.contains(" run ?,") && l.contains(" preempt ?,"), "worker 0 never registered: {l}");
        // this thread's status always has the switch count; schedstat may read 0 0 0 (then "?")
        assert!(l.rsplit(',').next().unwrap().parse::<u64>().is_ok(), "{l}");
    }

    #[test]
    fn line_appends_game_line() {
        let s = Stats::default();
        assert!(!s.line(5.0).contains('\n'), "no game line yet");
        s.push_game_line("x");
        assert!(s.line(5.0).ends_with("\nx"));
        assert!(!s.line(5.0).contains('\n'), "each game line is printed once");
    }
}
