//! Counters the workers bump, printed as one line every 5 s by a side thread (spec 6.10).

use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Duration;

const EVERY: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Stats {
    pub players: AtomicU64,
    pub tx_bytes: AtomicU64,
    pub tx_pkts: AtomicU64,
    /// Extension frame bytes (0xA0-0xA4) queued on the reliable lane, against `tx_bytes` (all egress).
    pub ext_bytes: AtomicU64,
    pub eagain: AtomicU64,
    pub other_err: AtomicU64,
    pub resends: AtomicU64,
    /// Microseconds per tick for ingest, apply, send.
    phase_us: Mutex<[Vec<u32>; 3]>,
    /// `[game]` lines from phase 2 not yet printed, each after a newline; the side thread prints them after
    /// its own line, so the tick never waits on stderr.
    game_line: Mutex<String>,
}

impl Stats {
    pub fn phase(&self, i: usize, us: u32) {
        self.phase_us.lock().unwrap()[i].push(us);
    }

    pub fn push_game_line(&self, line: &str) {
        let mut g = self.game_line.lock().unwrap();
        g.push('\n');
        g.push_str(line);
    }

    pub fn print_forever(&self) {
        loop {
            std::thread::sleep(EVERY);
            eprintln!("{}", self.line(EVERY.as_secs_f64()));
        }
    }

    /// One report covering the last `secs`, then the `[game]` lines pushed since the last one; interval
    /// counters restart.
    fn line(&self, secs: f64) -> String {
        let mut ph = std::mem::take(&mut *self.phase_us.lock().unwrap());
        let game = std::mem::take(&mut *self.game_line.lock().unwrap());
        let ms = |v: &mut Vec<u32>| {
            if v.is_empty() {
                return "-".to_string();
            }
            v.sort_unstable();
            let q = |f: f64| v[((v.len() - 1) as f64 * f) as usize] as f64 / 1000.0;
            format!("{:.2}/{:.2}/{:.2}", q(0.5), q(0.99), q(1.0))
        };
        let tx = self.tx_bytes.swap(0, Relaxed);
        let ext = self.ext_bytes.swap(0, Relaxed);
        format!(
            "players {} | ms p50/p99/max ingest {} apply {} send {} | tx {:.2} MB/s {:.0} pkt/s | eagain {} other_err {} | resends {} | ext {:.1}%{game}",
            self.players.load(Relaxed),
            ms(&mut ph[0]),
            ms(&mut ph[1]),
            ms(&mut ph[2]),
            tx as f64 / secs / 1e6,
            self.tx_pkts.swap(0, Relaxed) as f64 / secs,
            self.eagain.swap(0, Relaxed),
            self.other_err.swap(0, Relaxed),
            self.resends.swap(0, Relaxed),
            if tx == 0 { 0.0 } else { 100.0 * ext as f64 / tx as f64 },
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
            s.phase(1, us * 10);
        }
        s.tx_bytes.store(10_000_000, Relaxed);
        s.tx_pkts.store(500, Relaxed);
        s.resends.store(3, Relaxed);
        let l = s.line(5.0);
        assert!(l.starts_with("players 7 |"), "{l}");
        assert!(l.contains("ingest - apply 0.50/0.99/1.00 send -"), "{l}");
        assert!(l.contains("tx 2.00 MB/s 100 pkt/s") && l.contains("resends 3") && l.contains("ext 0.0%"), "{l}");
        assert!(s.line(5.0).contains("apply - "), "samples restart each report");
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
