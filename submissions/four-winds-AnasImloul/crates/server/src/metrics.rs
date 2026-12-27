//! Opt-in Prometheus endpoint: with METRICS_PORT set, one thread serves the text format over TCP.
//! Worker 0 publishes the tick numbers once a second from phase B, and every worker adds what it sent, by kind,
//! once a tick, so serving a scrape never touches a tick.

use crate::game::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::Duration;
use tide::proto::{S_HOTSPOT, S_INFO, S_LEAVE, S_REJECT, S_RESULT, S_WELCOME};

const PHASES: [&str; 4] = ["a", "b", "c", "done"];

/// Packed DATA bytes by kind. Player records are sampled and scaled, so totals are approximate.
pub const KINDS: [&str; 8] =
    ["datagram_header", "padding", "reliable_header", "reliable_resend", "state_header", "state_players", "tick_end", "unreliable_game"];
pub const DGRAM_HEADER: usize = 0;
pub const PADDING: usize = 1;
pub const REL_HEADER: usize = 2;
pub const REL_RESEND: usize = 3;
pub const STATE_HEADER: usize = 4;
pub const STATE_PLAYERS: usize = 5;
pub const TICK_END: usize = 6;
pub const UNRELIABLE_GAME: usize = 7;

/// Where phase C's time goes, summed over workers: all of it, building views, and handing batches to the kernel
/// (packing is the rest).
pub const PARTS: [&str; 3] = ["all", "view", "send"];
pub const PART_ALL: usize = 0;
pub const PART_VIEW: usize = 1;
pub const PART_SEND: usize = 2;

/// Full-scan slots (tick % FAR_EVERY), and why a viewer scanned in full: its own slot came round, its slot jumped, or
/// it is new.
pub const SLOTS: usize = crate::view::FAR_EVERY as usize;
pub const SCAN_WHY: [&str; 3] = ["turn", "jump", "new"];
pub const SCAN_TURN: usize = 0;
pub const SCAN_JUMP: usize = 1;
pub const SCAN_NEW: usize = 2;

/// One worker's bytes (and phase C time) since its last add.
pub struct Sent {
    pub kind: [u64; KINDS.len()],
    pub op: [u64; 256],
    pub info_monsters: u64,
    pub part_ns: [u64; PARTS.len()],
    pub slot_ns: [u64; SLOTS],
    pub scans: [[u64; SCAN_WHY.len()]; SLOTS],
    pub scan_sends: [u64; SLOTS],
}

impl Sent {
    pub fn new() -> Self {
        Sent {
            kind: [0; KINDS.len()],
            op: [0; 256],
            info_monsters: 0,
            part_ns: [0; PARTS.len()],
            slot_ns: [0; SLOTS],
            scans: [[0; SCAN_WHY.len()]; SLOTS],
            scan_sends: [0; SLOTS],
        }
    }
}

pub struct Metrics {
    ticks: AtomicU64,
    online: AtomicU64,
    phase_ns: [AtomicU64; 4],
    late: AtomicU64,
    bytes: AtomicU64,
    dgrams: AtomicU64,
    drops: AtomicU64,
    kind: [AtomicU64; KINDS.len()],
    op: Vec<AtomicU64>,
    info_monsters: AtomicU64,
    c_ns: [AtomicU64; C_STATS.len()],
    part_ns: [AtomicU64; PARTS.len()],
    slot_ns: [AtomicU64; SLOTS],
    scans: [[AtomicU64; SCAN_WHY.len()]; SLOTS],
    scan_sends: [AtomicU64; SLOTS],
    pub workers: AtomicU64,
}

/// Phase C per tick over the last second: the average worker's time, and how far the slowest worker was behind the
/// average (mean and worst over the ticks).
pub const C_STATS: [&str; 3] = ["mean", "spread_mean", "spread_max"];

impl Default for Metrics {
    fn default() -> Self {
        Metrics {
            ticks: AtomicU64::new(0),
            online: AtomicU64::new(0),
            phase_ns: Default::default(),
            late: AtomicU64::new(0),
            bytes: AtomicU64::new(0),
            dgrams: AtomicU64::new(0),
            drops: AtomicU64::new(0),
            kind: Default::default(),
            op: (0..256).map(|_| AtomicU64::new(0)).collect(),
            info_monsters: AtomicU64::new(0),
            c_ns: Default::default(),
            part_ns: Default::default(),
            slot_ns: Default::default(),
            scans: Default::default(),
            scan_sends: Default::default(),
            workers: AtomicU64::new(0),
        }
    }
}

pub struct Sample {
    pub ticks: u64,
    pub online: usize,
    pub phase_ns: [u64; 4],
    pub late: u64,
    pub bytes: u64,
    pub dgrams: u64,
    pub drops: u64,
    pub c_ns: [u64; C_STATS.len()],
}

fn message(op: u8) -> String {
    let name = match op {
        S_WELCOME => "welcome",
        S_LEAVE => "leave",
        S_INFO => "info",
        S_RESULT => "result",
        S_HOTSPOT => "hotspot",
        S_REJECT => "reject",
        S_PROFILE => "profile",
        S_COOLDOWNS => "cooldowns",
        S_LOOK => "look",
        S_HIT => "hit",
        S_KO => "ko",
        S_CHAT => "chat",
        S_EMOTE => "emote",
        S_THROWN => "thrown",
        S_TAKEN => "taken",
        S_BANNERS => "banners",
        S_SEASON => "season",
        S_MOB_GONE => "mob_gone",
        S_REWARD => "reward",
        S_RAID => "raid",
        S_DUEL => "duel",
        S_QUESTS => "quests",
        S_RALLY => "rally",
        S_ANNOUNCE => "announce",
        _ => return format!("0x{op:02x}"),
    };
    name.into()
}

impl Metrics {
    pub fn publish(&self, s: &Sample) {
        self.ticks.store(s.ticks, Relaxed);
        self.online.store(s.online as u64, Relaxed);
        for (a, &v) in self.phase_ns.iter().zip(&s.phase_ns) {
            a.store(v, Relaxed);
        }
        for (a, &v) in self.c_ns.iter().zip(&s.c_ns) {
            a.store(v, Relaxed);
        }
        self.late.fetch_add(s.late, Relaxed);
        self.bytes.fetch_add(s.bytes, Relaxed);
        self.dgrams.fetch_add(s.dgrams, Relaxed);
        self.drops.fetch_add(s.drops, Relaxed);
    }

    pub fn add(&self, s: &mut Sent) {
        let take = |a: &AtomicU64, v: &mut u64| {
            if *v != 0 {
                a.fetch_add(std::mem::take(v), Relaxed);
            }
        };
        for (a, v) in self.kind.iter().zip(s.kind.iter_mut()) {
            take(a, v);
        }
        for (a, v) in self.op.iter().zip(s.op.iter_mut()) {
            take(a, v);
        }
        take(&self.info_monsters, &mut s.info_monsters);
        for (a, v) in self.part_ns.iter().zip(s.part_ns.iter_mut()) {
            take(a, v);
        }
        for (a, v) in self.slot_ns.iter().zip(s.slot_ns.iter_mut()) {
            take(a, v);
        }
        for (a, v) in self.scans.iter().flatten().zip(s.scans.iter_mut().flatten()) {
            take(a, v);
        }
        for (a, v) in self.scan_sends.iter().zip(s.scan_sends.iter_mut()) {
            take(a, v);
        }
    }

    fn render(&self) -> String {
        let mut o = String::with_capacity(4096);
        let mut one = |name: &str, kind: &str, help: &str, v: u64| {
            o += &format!("# HELP {name} {help}\n# TYPE {name} {kind}\n{name} {v}\n");
        };
        one("starfall_ticks_total", "counter", "Ticks run.", self.ticks.load(Relaxed));
        one("starfall_players_online", "gauge", "Players in the world.", self.online.load(Relaxed));
        one("starfall_late_ticks_total", "counter", "Ticks that finished after their 50 ms budget.", self.late.load(Relaxed));
        one("starfall_sent_bytes_total", "counter", "UDP payload bytes sent.", self.bytes.load(Relaxed));
        one("starfall_sent_datagrams_total", "counter", "UDP datagrams sent.", self.dgrams.load(Relaxed));
        one("starfall_tx_drops_total", "counter", "Datagrams the kernel refused to send.", self.drops.load(Relaxed));
        one(
            "starfall_info_monster_bytes_total",
            "counter",
            "The part of the info messages that names monsters coming into view.",
            self.info_monsters.load(Relaxed),
        );
        one("starfall_workers", "gauge", "Worker threads.", self.workers.load(Relaxed));
        o += "# HELP starfall_phase_max_seconds Slowest worker's time in each tick phase over the last second (done: from the tick's due time).\n";
        o += "# TYPE starfall_phase_max_seconds gauge\n";
        for (p, a) in PHASES.iter().zip(&self.phase_ns) {
            o += &format!("starfall_phase_max_seconds{{phase=\"{p}\"}} {:.6}\n", a.load(Relaxed) as f64 / 1e9);
        }
        o += "# HELP starfall_phase_c_seconds Phase C over the last second: the average worker's time per tick (mean), and the slowest worker's lead over that average (spread_mean, spread_max).\n";
        o += "# TYPE starfall_phase_c_seconds gauge\n";
        for (k, a) in C_STATS.iter().zip(&self.c_ns) {
            o += &format!("starfall_phase_c_seconds{{stat=\"{k}\"}} {:.6}\n", a.load(Relaxed) as f64 / 1e9);
        }
        o += "# HELP starfall_phase_c_part_seconds_total Phase C time summed over workers: all of it, building views, and handing batches to the kernel (packing is the rest).\n";
        o += "# TYPE starfall_phase_c_part_seconds_total counter\n";
        for (k, a) in PARTS.iter().zip(&self.part_ns) {
            o += &format!("starfall_phase_c_part_seconds_total{{part=\"{k}\"}} {:.6}\n", a.load(Relaxed) as f64 / 1e9);
        }
        o += "# HELP starfall_phase_c_slot_seconds_total Phase C time summed over workers, by full-scan slot (tick % 4).\n";
        o += "# TYPE starfall_phase_c_slot_seconds_total counter\n";
        for (k, a) in self.slot_ns.iter().enumerate() {
            o += &format!("starfall_phase_c_slot_seconds_total{{slot=\"{k}\"}} {:.6}\n", a.load(Relaxed) as f64 / 1e9);
        }
        o += "# HELP starfall_full_scans_total Viewers that scanned in full, by full-scan slot and why: their slot came round (turn), their slot jumped, or they are new.\n";
        o += "# TYPE starfall_full_scans_total counter\n";
        for (k, row) in self.scans.iter().enumerate() {
            for (why, a) in SCAN_WHY.iter().zip(row) {
                o += &format!("starfall_full_scans_total{{slot=\"{k}\",why=\"{why}\"}} {}\n", a.load(Relaxed));
            }
        }
        o += "# HELP starfall_full_scan_records_total Records the full scans put in view (the cost the slots are evened out on), by full-scan slot.\n";
        o += "# TYPE starfall_full_scan_records_total counter\n";
        for (k, a) in self.scan_sends.iter().enumerate() {
            o += &format!("starfall_full_scan_records_total{{slot=\"{k}\"}} {}\n", a.load(Relaxed));
        }
        o += "# HELP starfall_sent_bytes_by_kind_total Bytes packed into DATA datagrams, by what they carry (reliable_new is the sum of the first-time reliable frames).\n";
        o += "# TYPE starfall_sent_bytes_by_kind_total counter\n";
        for (k, a) in KINDS.iter().zip(&self.kind) {
            o += &format!("starfall_sent_bytes_by_kind_total{{kind=\"{k}\"}} {}\n", a.load(Relaxed));
        }
        let fresh: u64 = self.op.iter().map(|a| a.load(Relaxed)).sum();
        o += &format!("starfall_sent_bytes_by_kind_total{{kind=\"reliable_new\"}} {fresh}\n");
        o += "# HELP starfall_reliable_bytes_by_message_total Reliable frames queued for the first time, by message, frame header included.\n";
        o += "# TYPE starfall_reliable_bytes_by_message_total counter\n";
        for (op, a) in self.op.iter().enumerate() {
            let v = a.load(Relaxed);
            if v != 0 {
                o += &format!("starfall_reliable_bytes_by_message_total{{message=\"{}\"}} {v}\n", message(op as u8));
            }
        }
        o
    }
}

pub fn serve(port: u16, m: &Metrics) {
    let l = match TcpListener::bind(("0.0.0.0", port)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("metrics: can't listen on tcp {port}: {e} (running without metrics)");
            return;
        }
    };
    eprintln!("metrics on tcp 0.0.0.0:{port}/metrics");
    for mut c in l.incoming().flatten() {
        let _ = c.set_read_timeout(Some(Duration::from_secs(1)));
        let _ = c.read(&mut [0u8; 1024]);
        let body = m.render();
        let _ = write!(
            c,
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain; version=0.0.4\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }
}
