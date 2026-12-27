use crate::board::{Board, Duels, MobView, RaidView};
use crate::clock::{self, TICK};
use crate::game::*;
use crate::metrics::{self, Metrics, Sample, Sent};
use crate::mobs::{self, Wild};
use crate::net::{Rx, Tx};
use crate::pack;
use crate::packer::{self, Packer};
use crate::post::{Mail, Post, Vault};
use crate::session::{Player, Session, DIRTY_COOLDOWNS, DIRTY_LOOK, DIRTY_PROFILE, DIRTY_QUESTS, DIRTY_VITALS, MAX_BACKLOG, NEVER};
use crate::table::{table, CLANS};
use crate::view::{self, AOI, FAR_EVERY, NEAR};
use crate::world::{encode_rec, World};
use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::net::{SocketAddrV4, UdpSocket};
use std::ops::Range;
use std::os::fd::AsRawFd;
use std::sync::atomic::Ordering::{AcqRel, Acquire, Relaxed, Release, SeqCst};
use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU32, AtomicU64, AtomicUsize};
use std::sync::{Arc, Barrier};
use std::time::Instant;
use tide::core::{core, step_terrain, HotspotPath};
use tide::map::TerrainMap;
use tide::rng::SplitMix64;
use tide::udp::{DATA_HDR, REL_HDR};

mod combat;
mod dev;
mod ext;
mod recv;
mod spawn;

use combat::*;

/// Resend an unacked reliable message after this many ticks.
const RESEND_TICKS: u32 = 5;
const IDLE_TICKS: u32 = 100;
const HELLO_TICKS: u32 = 100;
const MAX_MSGS_PER_TICK: u32 = 256;
const MAX_BYTES_PER_TICK: usize = 256 << 10;
const OOO_MAX: usize = 64;
const RX_ROUNDS: usize = 256;
const REPORT_TICKS: u32 = 100;
const SAMPLE_TICKS: u32 = 20;
const LOOK_FRESH: u32 = 8;
const NO_SESS: u32 = u32::MAX;
/// How long a RESUME waits for the session still holding its profile to let go.
const CLAIM_TICKS: u32 = 40;

#[derive(Default)]
pub struct Stats {
    a_ns: AtomicU64,
    b_ns: AtomicU64,
    c_ns: AtomicU64,
    done_ns: AtomicU64,
    late: AtomicU64,
    skipped: AtomicU64,
    bytes: AtomicU64,
    dgrams: AtomicU64,
    drops: AtomicU64,
}

/// What the status line covers, gathered from the once-a-second samples.
#[derive(Default)]
struct Window {
    phase_ns: [u64; 4],
    late: u64,
    skipped: u64,
    bytes: u64,
    dgrams: u64,
    drops: u64,
}


/// The season board goes to everyone this often.
const SEASON_EVERY: u32 = 600;
/// Beyond this, a mob leaves view (the players' own buffer).
const MOB_KEEP: f32 = 155.0;

pub struct Shared {
    /// developer mode (FOURWINDS_DEV=1): DEV frames work
    pub dev: bool,
    pub world: World,
    pub tuning: crate::net::Tuning,
    pub map: TerrainMap,
    pub seed: u64,
    pub barrier: Barrier,
    pub start: Instant,
    /// the newest tick any worker has started; the first worker done with a tick picks the next one for all
    pub latest: AtomicU32,
    pub next_id: AtomicU32,
    pub stats: Stats,
    pub online: Vec<AtomicUsize>,
    /// each worker's phase C time in its last tick
    pub c_last: Vec<AtomicU64>,
    pub workers: usize,
    /// player slots per worker; a player slot's owner is slot / per
    pub per: usize,
    pub post: Post,
    pub vault: Vault,
    pub epoch: u64,
    pub stopping: AtomicBool,
    pub fresh: AtomicUsize,
    pub board: Board,
    pub raid: RaidView,
    pub mobs: MobView,
    pub duels: Duels,
    /// developer mode: start the next raid now, ring the bell now
    pub dev_raid: AtomicBool,
    pub dev_bell: AtomicBool,
    /// the step a developer's bell rings on (u32::MAX: none)
    pub bell_step: AtomicU32,
    pub metrics: Metrics,
    pub lend: Vec<Lend>,
    /// time how phase C splits (metrics on only: two clock reads per viewer)
    pub timed: bool,
}

/// Sessions per chunk a worker hands out in phase C.
const CHUNK: usize = 16;

/// A worker's sessions, open to every worker in phase C: whoever runs out of work of its own serves the next chunk
/// of someone else's, so the tick waits for the average worker instead of the slowest one.
#[derive(Default)]
#[repr(align(128))]
pub struct Lend {
    /// low 24 bits of the tick << 40 | chunks << 20 | chunks handed out
    claim: AtomicU64,
    /// workers serving one of these chunks right now; the owner waits for none before it leaves phase C
    busy: AtomicU32,
    sess: AtomicPtr<Option<Session>>,
    /// Optional permutation of live session indices, published with claim.
    order: Box<[AtomicUsize]>,
    len: AtomicUsize,
    /// what the stolen full scans sent, per phase
    sums: [AtomicU64; FAR_EVERY as usize],
    fds: Vec<i32>,
}

enum Take {
    Got(Range<usize>),
    Done,
    /// not opened for this tick yet
    Later,
}

impl Lend {
    pub fn new(order_len: usize, fds: Vec<i32>) -> Self {
        let order = (0..order_len).map(|_| AtomicUsize::new(0)).collect();
        Lend { fds, order, ..Default::default() }
    }

    fn session_index(&self, i: usize) -> usize {
        if self.order.is_empty() { i } else { self.order[i].load(Relaxed) }
    }

    fn open(&self, tick: u32, sessions: &mut [Option<Session>], grid: &[u32], base: usize, slots: &[u32]) {
        // The grid contains each live slot once. Each slot belongs to one
        // session, so distinct chunk indices still grant exclusive access.
        let len = if self.order.is_empty() {
            sessions.len()
        } else {
            let mut n = 0;
            for &slot in grid {
                if let Some(&i) = slots.get((slot as usize).wrapping_sub(base)) {
                    let i = i as usize;
                    assert!(i < sessions.len());
                    debug_assert_eq!(sessions[i].as_ref().unwrap().player.as_ref().unwrap().slot, slot as usize);
                    self.order[n].store(i, Relaxed);
                    n += 1;
                }
            }
            n
        };
        self.sess.store(sessions.as_mut_ptr(), Relaxed);
        self.len.store(len, Relaxed);
        for a in &self.sums {
            a.store(0, Relaxed);
        }
        let chunks = len.div_ceil(CHUNK) as u64;
        assert!(chunks < 1 << 20);
        self.claim.store((tick as u64 & 0xFF_FFFF) << 40 | chunks << 20, Release);
    }

    fn take(&self, tick: u32) -> Take {
        let mut v = self.claim.load(Acquire);
        loop {
            if v >> 40 != tick as u64 & 0xFF_FFFF {
                return Take::Later;
            }
            let (chunks, next) = (v >> 20 & 0xF_FFFF, v & 0xF_FFFF);
            if next >= chunks {
                return Take::Done;
            }
            match self.claim.compare_exchange_weak(v, v + 1, AcqRel, Acquire) {
                Ok(_) => {
                    let a = next as usize * CHUNK;
                    return Take::Got(a..(a + CHUNK).min(self.len.load(Relaxed)));
                }
                Err(now) => v = now,
            }
        }
    }
}


/// What every viewer's phase C shares, whoever serves it.
struct Fan<'a> {
    sh: &'a Shared,
    tick: u32,
    step: u32,
    fresh: bool,
    lines: bool,
    timed: bool,
}

impl<'a> Fan<'a> {
    fn new(sh: &'a Shared, tick: u32, step: u32) -> Self {
        let lines = (0..sh.workers).any(|k| unsafe { !sh.post.lines(step, k).is_empty() });
        Fan { sh, tick, step, fresh: sh.fresh.load(Relaxed) > 0, lines, timed: sh.timed }
    }

    /// One viewer's tick, queued on `tx` (sockets `fds`). Returns its full-scan phase and what its last full scan
    /// sent. `ph`: the owner's per-phase totals, for evening them out; a stolen viewer keeps its phase.
    #[allow(clippy::too_many_arguments)]
    fn serve(
        &self,
        i: usize,
        s: &mut Session,
        vs: &mut view::Scratch,
        pool: &mut Vec<Vec<u8>>,
        sent: &mut Sent,
        tx: &mut Tx,
        fds: &[i32],
        ph: Option<&mut [u64; FAR_EVERY as usize]>,
    ) -> Option<(usize, u64)> {
        let (sh, tick, step, w) = (self.sh, self.tick, self.step, &self.sh.world);
        let (gid, gslot, grec) = unsafe { (w.gid.slice(), w.gslot.slice(), w.grec.slice()) };
        let (glook, gfresh) = unsafe { (w.glook.slice(), w.gfresh.slice()) };
        if s.kill {
            return None;
        }
        let p = s.player.as_mut()?;
        if self.lines {
            let clan = p.prof.clan;
            for k in 0..sh.workers {
                for line in unsafe { sh.post.lines(step, k) }.iter() {
                    let (dx, dy) = (line.x - p.x, line.y - p.y);
                    if (line.clan == NOBODY || line.clan == clan) && (line.r2 == f32::INFINITY || dx * dx + dy * dy <= line.r2) {
                        pack::frame(&mut s.rel, line.op, &line.body);
                    }
                }
            }
        }
        let slot = (step % FAR_EVERY) as usize;
        let why = if p.full_at == NEVER {
            Some(metrics::SCAN_NEW)
        } else if step % FAR_EVERY == p.phase as u32 {
            Some(metrics::SCAN_TURN)
        } else if unsafe { w.jump.get(p.slot) } > p.full_at {
            Some(metrics::SCAN_JUMP)
        } else {
            None
        };
        let full = why.is_some();
        if let Some(k) = why {
            sent.scans[slot][k] += 1;
        }
        let since = p.full_at;
        if full {
            p.full_at = step;
        }
        let me_k = unsafe { w.gpos.get(p.slot) } as usize;
        let me_k = if gid.get(me_k) == Some(&p.id) { me_k } else { usize::MAX };
        let t = (self.timed || cfg!(feature = "tick-trace")).then(Instant::now);
        view::build_geo(w, p.x, p.y, me_k, p.slot, full, since, step, &mut p.full_pos, &mut p.vis, vs);
        if let Some(t) = t {
            sent.part_ns[metrics::PART_VIEW] += t.elapsed().as_nanos() as u64;
        }
        if full {
            let c = vs.n as u64;
            sent.scan_sends[slot] += c;
            match ph {
                // Even out each tick's full scans: a player may move to any other phase, since every other phase
                // comes round sooner than its own, so no one goes longer than FAR_EVERY ticks between full scans.
                Some(ph) => {
                    let b = p.phase as usize;
                    ph[b] = ph[b].saturating_sub(p.cost as u64) + c;
                    p.cost = c as u32;
                    let l = (0..ph.len()).filter(|&k| k != b).min_by_key(|&k| ph[k]).unwrap();
                    if ph[l] + c < ph[b] - c {
                        (ph[b], ph[l]) = (ph[b] - c, ph[l] + c);
                        p.phase = l as u8;
                    }
                }
                None => p.cost = c as u32,
            }
        }
        let out = Some((p.phase as usize, p.cost as u64));
        let te = packer::tick_end(tick, p.move_seq, p.x, p.y, p.flags, p.layer);
        for &k in &vs.enters {
            let k = k as usize;
            let info = unsafe { w.info.get(gslot[k] as usize) };
            s.rel.extend_from_slice(info.bytes());
            // a plain ninja in its clan's own colours needs no LOOK: the client knows it from the clan bits
            if glook[k] != flag_clan(grec[k][12]) as u32 && gfresh[k] == 0 {
                pack::look(&mut s.rel, gid[k], glook[k]);
            }
        }
        if self.fresh {
            vs.each(|k| {
                if gfresh[k] != 0 {
                    pack::look(&mut s.rel, gid[k], glook[k]);
                }
            });
        }
        if !vs.leaves.is_empty() {
            pack::leave(&mut s.rel, tick, &vs.leaves);
        }
        see_mobs(&sh.mobs, step, p, full, vs);
        if !vs.gone.is_empty() {
            pack::mob_gone(&mut s.rel, &vs.gone);
        }
        s.queue_rel(pool, &mut sent.op);
        if s.out_bytes > MAX_BACKLOG {
            s.kill = true;
            return out;
        }
        let buf = &mut tx.buf;
        let base = buf.len();
        let mut pk = Packer::new(buf, s.id, s.recv_next, tick, s.next_seq, tx.segment);
        for m in s.out.iter_mut() {
            if m.sent != NEVER && tick.wrapping_sub(m.sent) < RESEND_TICKS {
                continue;
            }
            if !pk.rel(buf, m.seq, &m.body) {
                break;
            }
            if m.sent != NEVER {
                sent.kind[metrics::REL_RESEND] += m.body.len() as u64;
            }
            m.sent = tick;
        }
        let n = pk.records_runs(buf, grec, &vs.runs);
        if self.timed && ((i as u32).wrapping_mul(0x9E37_79B1) ^ tick.wrapping_mul(0x85EB_CA77)) >> 28 == 0 {
            sent.kind[metrics::STATE_PLAYERS] += 16 * n as u64 * tide::proto::STATE_RECORD as u64;
        }
        if !vs.mobs.is_empty() || !s.unrel.is_empty() {
            let mut un = std::mem::take(&mut s.unrel);
            if !vs.mobs.is_empty() {
                pack::mobs(&mut un, tick, &vs.mobs);
            }
            let mut at = 0;
            while at + 3 <= un.len() {
                let len = u16::from_le_bytes([un[at], un[at + 1]]) as usize + 2;
                if pk.frame(buf, &un[at..at + len]) {
                    sent.kind[metrics::UNRELIABLE_GAME] += len as u64;
                }
                at += len;
            }
            un.clear();
            s.unrel = un;
        }
        pk.frame(buf, &te);
        sent.kind[metrics::STATE_HEADER] += (pk.states * packer::STATE_HDR) as u64;
        sent.kind[metrics::REL_HEADER] += (pk.rels * REL_HDR) as u64;
        sent.kind[metrics::PADDING] += pk.pad as u64;
        sent.kind[metrics::TICK_END] += te.len() as u64;
        let segs = pk.finish(buf);
        sent.kind[metrics::DGRAM_HEADER] += (segs * DATA_HDR) as u64;
        tx.push(s.q, s.addr, base, segs);
        if tx.should_flush() {
            tx.flush(fds);
        }
        out
    }
}

/// The yokai and oni a viewer sees this tick (`vs.mobs`) and those leaving its view (`vs.gone`): within NEAR every
/// tick, within AOI on its full-scan ticks, and gone beyond MOB_KEEP or once dead, as for players.
fn see_mobs(mv: &MobView, step: u32, p: &mut Player, full: bool, vs: &mut view::Scratch) {
    vs.mobs.clear();
    vs.gone.clear();
    let (recs, bx) = unsafe { mv.get(step) };
    if recs.is_empty() && p.mobs_seen.is_empty() {
        return;
    }
    let near_box = p.x >= bx[0] - MOB_KEEP && p.x <= bx[2] + MOB_KEEP && p.y >= bx[1] - MOB_KEEP && p.y <= bx[3] + MOB_KEEP;
    let oni = recs.last().filter(|m| mobs::is_oni(m.id));
    let near_oni = oni.is_some_and(|m| (m.x - p.x).abs() <= MOB_KEEP && (m.y - p.y).abs() <= MOB_KEEP);
    if !near_box && !near_oni && p.mobs_seen.is_empty() {
        return;
    }
    let seen = &mut p.mobs_seen;
    for m in recs {
        let (dx, dy) = (m.x - p.x, m.y - p.y);
        let d2 = dx * dx + dy * dy;
        let was = seen.contains(&m.id);
        let send = d2 <= NEAR * NEAR || (full && (d2 <= AOI * AOI || (was && d2 <= MOB_KEEP * MOB_KEEP)));
        if send {
            vs.mobs.push(*m);
            if !was {
                seen.push(m.id);
            }
        }
    }
    seen.retain(|&id| {
        let keep = recs.iter().any(|m| m.id == id && (m.x - p.x) * (m.x - p.x) + (m.y - p.y) * (m.y - p.y) <= MOB_KEEP * MOB_KEEP);
        if !keep {
            vs.gone.push(id);
        }
        keep
    });
}

/// A bell: the period it ends, who took the shrine and where.
#[derive(Clone, Copy)]
pub struct Bell {
    pub period: u64,
    pub winner: u8,
    pub region: u8,
    pub x: f32,
    pub y: f32,
}

pub struct Worker {
    idx: usize,
    sh: Arc<Shared>,
    _socks: Vec<UdpSocket>,
    fds: Vec<i32>,
    sessions: Vec<Option<Session>>,
    free_sess: Vec<usize>,
    #[cfg(feature = "tick-trace")]
    trace: crate::trace::Tick,
    by_addr: HashMap<(usize, SocketAddrV4), usize>,
    slots: Range<usize>,
    slots_free: Vec<usize>,
    slots_pending: Vec<usize>,
    rng: SplitMix64,
    secret: RandomState,
    hot: HotspotPath,
    hot_k: u64,
    /// game and wire time: jumps ahead when the server falls a whole tick behind
    tick: u32,
    /// ticks run so far, one by one: mail parity, the world's history and full-scan phases follow it
    step: u32,
    online: usize,
    rx: Option<Rx>,
    tx: Tx,
    /// for sessions served for another worker
    lend_tx: Tx,
    pool: Vec<Vec<u8>>,
    vs: view::Scratch,
    /// per full-scan phase: records the full scans of that phase sent (last tick's sums, kept up to date as players
    /// move between phases)
    phases: [u64; FAR_EVERY as usize],
    grid_scratch: [Vec<(u32, u32)>; 2],
    last_report: Instant,
    win: Window,
    /// leader only: phase C per tick since the last sample (sum of worker means, sum and max of spreads, ticks)
    c_acc: (u64, u64, u64, u64),
    sent: Sent,
    slot_base: usize,
    slot_sess: Vec<u32>,
    mail_in: Vec<Mail>,
    evict_ids: Vec<u32>,
    /// the Yokai Marsh and the raids, on worker 0 only
    wild: Option<Wild>,
    /// shuriken and kunai in flight, blasts to come and zones on the ground, of this worker's players
    shots: Vec<Shot>,
    blasts: Vec<Blast>,
    zones: Vec<Zone>,
    /// versions of the shared boards this worker has passed on to its players
    seen_banner: u32,
    seen_raid: u32,
    seen_kage: u32,
    /// each clan's Kage by token
    kage: [u64; CLANS],
    season_k: u32,
    /// the server day this worker's players have their quests for
    day: u32,
    /// this tick's bell, if one rang (the leader settles the board in phase B)
    bell: Option<Bell>,
    /// this tick was a shrine sample (the leader adds up the points in phase B)
    sampled: bool,
}

impl Worker {
    pub fn new(idx: usize, sh: Arc<Shared>, socks: Vec<UdpSocket>, slots: Range<usize>) -> Self {
        let fds = socks.iter().map(|s| s.as_raw_fd()).collect();
        let hot = HotspotPath::new(sh.seed, &sh.map);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
        let rng = SplitMix64(sh.seed ^ nanos ^ (idx as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let (slot_base, nslots) = (slots.start, slots.len());
        let wild = (idx == 0).then(|| Wild::new(sh.seed));
        Worker {
            idx,
            rx: Some(Rx::new(sh.tuning.rx_batch)),
            tx: Tx::new(&sh.tuning),
            lend_tx: Tx::new(&sh.tuning),
            sh,
            _socks: socks,
            fds,
            sessions: Vec::new(),
            free_sess: Vec::new(),
            #[cfg(feature = "tick-trace")]
            trace: crate::trace::Tick::default(),
            by_addr: HashMap::new(),
            slots,
            slots_free: Vec::new(),
            slots_pending: Vec::new(),
            rng,
            secret: RandomState::new(),
            hot,
            hot_k: 0,
            slot_base,
            slot_sess: vec![NO_SESS; nslots],
            mail_in: Vec::new(),
            evict_ids: Vec::new(),
            wild,
            shots: Vec::new(),
            blasts: Vec::new(),
            zones: Vec::new(),
            seen_banner: 0,
            seen_raid: 0,
            seen_kage: 0,
            kage: [0; CLANS],
            season_k: 0,
            day: 0,
            bell: None,
            sampled: false,
            tick: 0,
            step: 0,
            online: 0,
            pool: Vec::new(),
            vs: view::Scratch::default(),
            phases: [0; FAR_EVERY as usize],
            grid_scratch: [Vec::new(), Vec::new()],
            last_report: Instant::now(),
            win: Window::default(),
            c_acc: (0, 0, 0, 0),
            sent: Sent::new(),
        }
    }

    /// Phase A: inputs and movement for our own players, published to the
    /// snapshot. Phase B (leader): the grid. Phase C: every viewer's tick,
    /// packed and sent. Barriers between A, B and C; C of one tick may overlap
    /// A of the next on another worker, which is why C reads only the grid
    /// and immutable identity data. Retired slots wait a tick before reuse.
    pub fn run(mut self) {
        if self.sh.tuning.pin { clock::pin_to_cpu(self.idx); }
        #[cfg(feature = "tick-trace")]
        let mut rows = Vec::with_capacity(36_000);
        loop {
            let due = self.sh.start + TICK * self.tick;
            clock::wait_until(due);
            let t0 = Instant::now();
            #[cfg(feature = "tick-trace")]
            self.trace.begin();
            self.phase_a();
            let t1 = Instant::now();
            #[cfg(feature = "tick-trace")]
            self.trace.end_a();
            self.sh.barrier.wait();
            #[cfg(feature = "tick-trace")]
            { self.trace.enter_b = crate::trace::us(Instant::now()); }
            if self.idx == 0 {
                self.phase_b();
                if crate::saves::STOP.load(Relaxed) {
                    if let Some(service) = crate::arcade::SERVICE.get() {
                        service.finish();
                    }
                    self.sh.stopping.store(true, Release);
                }
            }
            #[cfg(feature = "tick-trace")]
            { self.trace.leave_b = crate::trace::us(Instant::now()); }
            self.sh.barrier.wait();
            if self.sh.stopping.load(Acquire) {
                self.shutdown();
                #[cfg(feature = "tick-trace")]
                crate::trace::write(self.idx, &rows);
                return;
            }
            let t2 = Instant::now();
            #[cfg(feature = "tick-trace")]
            self.trace.begin_c();
            self.phase_c();
            let t3 = Instant::now();
            #[cfg(feature = "tick-trace")]
            if rows.len() < rows.capacity() { rows.push(self.trace.row(self.tick, due, t0, t1, t2, t3)); }
            let st = &self.sh.stats;
            st.a_ns.fetch_max((t1 - t0).as_nanos() as u64, Relaxed);
            st.c_ns.fetch_max((t3 - t2).as_nanos() as u64, Relaxed);
            self.sh.c_last[self.idx].store((t3 - t2).as_nanos() as u64, Relaxed);
            self.sent.part_ns[metrics::PART_ALL] += (t3 - t2).as_nanos() as u64;
            self.sent.slot_ns[(self.step % FAR_EVERY) as usize] += (t3 - t2).as_nanos() as u64;
            st.done_ns.fetch_max((t3 - due).as_nanos() as u64, Relaxed);
            if self.idx == 0 && t3 - due > TICK {
                st.late.fetch_add(1, Relaxed);
            }
            self.tick = self.next_tick();
            self.step = self.step.wrapping_add(1);
        }
    }

    /// The tick after this one: the next in line, or, once a whole tick is lost, the one due now. Missed ticks are
    /// skipped rather than run back to back, so no tick goes out much more than one tick late.
    fn next_tick(&self) -> u32 {
        let sh = &*self.sh;
        let cur = sh.latest.load(Acquire);
        if cur != self.tick {
            return cur;
        }
        let due_now = (sh.start.elapsed().as_nanos() / TICK.as_nanos()) as u32;
        let next = due_now.max(self.tick.wrapping_add(1));
        match sh.latest.compare_exchange(cur, next, AcqRel, Acquire) {
            Ok(_) => {
                sh.stats.skipped.fetch_add((next - self.tick - 1) as u64, Relaxed);
                next
            }
            Err(won) => won,
        }
    }


    // ------------------------------------------------------------ phase A

    fn deliver_credits(&mut self, tokens: Option<&[u64]>) {
        use crate::post::Credit;
        for s in self.sessions.iter_mut().flatten() {
            let Some(p) = s.player.as_mut().filter(|p| p.resumed && p.pending.is_none()) else { continue };
            if tokens.is_some_and(|list| !list.contains(&p.prof.token)) { continue; }
            for credit in self.sh.vault.take_credits(p.prof.token) {
                match credit {
                    Credit::Payout { ryo, scrolls, merit, duel_win } => {
                        let quest = if duel_win { QK_DUEL } else { NOBODY };
                        grant(&self.sh, p, &mut s.rel, &mut self.rng, ryo, scrolls, merit, NO_PET, false, quest);
                    }
                    Credit::Score { .. } => {
                        let earned = credit.apply(&mut p.prof, &mut Vec::new());
                        if earned > 0 {
                            pack::reward(&mut s.rel, RW_RYO, 0, earned);
                            p.dirty |= DIRTY_PROFILE;
                        }
                    }
                }
                self.sh.vault.save(&p.prof, true);
            }
        }
    }

    fn shutdown(&mut self) {
        self.step = self.step.wrapping_add(1);
        self.drain_mail();
        // Final hits can generate a second round of mail, including raid payouts.
        self.sh.barrier.wait();
        self.step = self.step.wrapping_add(1);
        self.drain_mail();
        if let Some(service) = crate::arcade::SERVICE.get() {
            self.arcade_replies(service);
        }
        if self.idx == 0 {
            let arena = self.sh.duels.lock();
            let refund = |token, ryo| {
                self.sh.vault.credit(token, crate::post::Credit::Payout { ryo, scrolls: 0, merit: 0, duel_win: false });
            };
            for c in &arena.challenges { refund(c.profile, c.stake); }
            for f in &arena.fights {
                for token in f.profiles { refund(token, f.stake); }
                for b in &f.bets { refund(b.profile, b.amount); }
            }
        }
        self.sh.barrier.wait();
        self.deliver_credits(None);
        for s in self.sessions.iter_mut().flatten() {
            let Some(p) = s.player.as_mut() else { continue };
            if !p.resumed || p.pending.is_some() { continue; }
            self.sh.vault.save(&p.prof, false);
        }
    }

    fn phase_a(&mut self) {
        let tick = self.tick;
        let t = table();
        self.slots_free.append(&mut self.slots_pending);
        let every = core().hotspot.every_ticks;
        let k = (tick / every) as u64;
        self.bell = None;
        if k != self.hot_k {
            let (ox, oy) = (self.hot.x as f32, self.hot.y as f32);
            let old = self.hot_k;
            self.hot.seek(k, &self.sh.map);
            self.hot_k = k;
            if k > old {
                self.bell = Some(Bell { period: old, winner: self.sh.board.winner(old), region: region_of(ox, oy), x: ox, y: oy });
            }
            let (hx, hy, r) = (self.hot.x as f32, self.hot.y as f32, core().hotspot.radius as f32);
            for s in self.sessions.iter_mut().flatten() {
                if s.player.is_some() {
                    pack::hotspot(&mut s.rel, tick, hx, hy, r);
                }
            }
        }
        if self.bell.is_none() && self.sh.bell_step.load(Relaxed) == self.step {
            let k = self.hot_k;
            self.bell = Some(Bell { period: k, winner: self.sh.board.winner(k), region: region_of(self.hot.x as f32, self.hot.y as f32), x: self.hot.x as f32, y: self.hot.y as f32 });
        }
        for s in self.sessions.iter_mut().flatten() {
            s.msgs = 0;
            s.bytes = 0;
        }
        unsafe { self.sh.post.lines(self.step, self.idx).clear() };
        self.drain_mail();
        if let Some(service) = crate::arcade::SERVICE.get() {
            self.arcade_replies(service);
        }
        self.evict();
        #[cfg(feature = "tick-trace")]
        let recv = Instant::now();
        self.receive();
        #[cfg(feature = "tick-trace")]
        let sim = Instant::now();
        self.sweep();
        #[cfg(feature = "tick-trace")]
        { self.trace.receive = sim.duration_since(recv).as_micros() as u64; }
        let sh = self.sh.clone();
        let step = self.step;
        if let Some(wild) = self.wild.as_mut() {
            if sh.dev_raid.swap(false, Relaxed) {
                wild.raid_now(&sh, tick, step);
            }
            wild.step(&sh, tick, step);
        }
        if self.idx == 0 && sh.duels.busy.load(Relaxed) {
            duel_sweep(&sh, tick, step);
        }
        self.fly();

        let banner_v = sh.board.banner_v.load(Acquire);
        let banners = (banner_v != self.seen_banner).then(|| sh.board.banner_list());
        self.seen_banner = banner_v;
        let raid_v = sh.raid.v.load(Acquire);
        let raid_new = raid_v != self.seen_raid;
        self.seen_raid = raid_v;
        let rv = &sh.raid;
        let raid_state = rv.state.load(Relaxed);
        let raid_live = rv.live.load(Relaxed);
        let raid_frame = |out: &mut Vec<u8>| {
            let to_start = rv.start.load(Relaxed).saturating_sub(tick).min(u16::MAX as u32) as u16;
            pack::raid(out, rv.state.load(Relaxed), rv.boss.load(Relaxed), rv.clan.load(Relaxed), rv.oni_id.load(Relaxed), rv.hp_pct.load(Relaxed), to_start);
        };
        let raid_near = raid_live && raid_state == RAID_MARCHING && tick.is_multiple_of(mobs::RAID_EVERY);
        let (ox, oy) = rv.pos();
        let kage_v = sh.board.kage_v.load(Relaxed);
        let kage_new = kage_v != self.seen_kage;
        if kage_new {
            self.seen_kage = kage_v;
            self.kage = sh.board.kage_tokens();
        }
        let season = tick / SEASON_EVERY != self.season_k;
        let season_body = season.then(|| {
            self.season_k = tick / SEASON_EVERY;
            season_frame(&sh.board)
        });
        let sample = tick.is_multiple_of(t.shrine.sample_every);
        let meter = tick.is_multiple_of(t.shrine.meter_every);
        self.sampled = sample;
        let meter_body = meter.then(|| shrine_frame(&sh.board, self.hot_k, every, tick));
        let (hx, hy) = (self.hot.x as f32, self.hot.y as f32);
        let (r2, m2) = ((core().hotspot.radius as f32).powi(2), t.shrine.meter_reach * t.shrine.meter_reach);
        let mut stand = [0u32; CLANS];
        let bell = self.bell;
        let kage = self.kage;
        let day = game_day(&sh, tick);
        let new_day = day != self.day;
        self.day = day;
        for s in self.sessions.iter_mut().flatten() {
            let Some(p) = s.player.as_mut() else { continue };
            if let Some((token, until)) = p.pending {
                match sh.vault.collect(token, p.id) {
                    crate::post::Claim::Got(prof) => {
                        p.pending = None;
                        restore(&sh, p, prof, tick);
                    }
                    crate::post::Claim::Wait if tick < until => {}
                    _ => {
                        p.pending = None;
                        sh.vault.unclaim(token, p.id);
                        p.prof.issue_identity();
                        sh.vault.hold(&mut p.prof, self.idx, p.id);
                        p.dirty |= DIRTY_PROFILE | DIRTY_QUESTS;
                    }
                }
            }
            if tick >= p.wake {
                timers(p, tick);
            }
            if let Some(b) = &bell {
                ring(&sh, p, &mut s.rel, b, tick, &kage);
            }
            if p.dir != (0.0, 0.0) {
                (p.x, p.y) = step_terrain(&sh.map, p.x, p.y, p.dir.0, p.dir.1, p.layer);
                if p.duel != 0 {
                    yard_position(&sh, p, tick);
                }
                if tick >= p.act_until {
                    p.facing = facing_of(p.dir.0, p.dir.1);
                }
            }
            if sample || meter {
                let (dx, dy) = (p.x - hx, p.y - hy);
                let d2 = dx * dx + dy * dy;
                if sample && d2 <= r2 && !p.spirit() {
                    stand[p.prof.clan as usize] += 1;
                }
                if let Some(b) = meter_body.as_ref().filter(|_| d2 <= m2) {
                    s.unrel.extend_from_slice(b);
                }
            }
            if let Some(b) = &banners {
                pack::banners(&mut s.rel, b);
            }
            if raid_new || (raid_near && (p.x - ox).powi(2) + (p.y - oy).powi(2) <= mobs::RAID_REACH * mobs::RAID_REACH) {
                raid_frame(&mut s.rel);
            }
            if let Some(b) = &season_body {
                s.rel.extend_from_slice(b);
            }
            if kage_new {
                // A clan change can vacate a crown. Reuse the rank refresh to nominate standing Jonin.
                if p.prof.merit > sh.board.top[p.prof.clan as usize].load(Relaxed) {
                    sh.board.merit(p.prof.clan, p.prof.merit, p.prof.token, &unsafe { sh.world.name.get(p.slot) });
                }
                p.dirty |= DIRTY_LOOK;
            }
            if new_day {
                roll_quests(&sh, p, tick);
            }
            if p.dirty != 0 {
                flush(&sh, p, &mut s.rel, &mut s.unrel, tick, &kage);
            }
            p.flags = p.facing | mode_of(p, tick) << 2 | if tick < p.act_until { F_ACT } else { 0 } | if tick < p.hurt_until { F_HURT } else { 0 } | p.prof.clan << 6;
            unsafe {
                sh.world.x.set(p.slot, p.x);
                sh.world.y.set(p.slot, p.y);
                sh.world.rec.set(p.slot, encode_rec(p.id, p.x, p.y, p.flags));
            }
        }
        if sample {
            for (a, n) in sh.board.stand.iter().zip(stand) {
                if n > 0 {
                    a.fetch_add(n, Relaxed);
                }
            }
        }
        sh.online[self.idx].store(self.online, Relaxed);
        #[cfg(feature = "tick-trace")]
        { self.trace.simulation = sim.elapsed().as_micros() as u64; }
    }

    // ------------------------------------------------------------ phase B

    fn phase_b(&mut self) {
        let t = Instant::now();
        let (n, fresh) = unsafe { self.sh.world.build_grid(&mut self.grid_scratch, self.step, self.tick) };
        self.sh.fresh.store(fresh, Relaxed);
        self.settle();
        let (mut sum, mut max) = (0, 0);
        for c in &self.sh.c_last {
            let v = c.load(Relaxed);
            sum += v;
            max = max.max(v);
        }
        let mean = sum / self.sh.workers as u64;
        let a = &mut self.c_acc;
        *a = (a.0 + mean, a.1 + (max - mean), a.2.max(max - mean), a.3 + 1);
        let st = &self.sh.stats;
        st.b_ns.fetch_max(t.elapsed().as_nanos() as u64, Relaxed);
        if self.step.is_multiple_of(SAMPLE_TICKS) && self.step > 0 {
            self.sample();
        }
        if self.step.is_multiple_of(REPORT_TICKS) && self.step > 0 {
            self.report(n);
        }
    }

    /// Leader, phase B: this tick's shrine sample becomes points, and a bell settles the board.
    fn settle(&mut self) {
        let sh = &*self.sh;
        let b = &sh.board;
        let t = table();
        if self.sampled {
            let k = (self.hot_k & 1) as usize;
            for c in 0..CLANS {
                let n = b.stand[c].swap(0, Relaxed);
                b.last_stand[c].store(n, Relaxed);
                b.pts[k][c].fetch_add(n as u64 * t.shrine.sample_every as u64, Relaxed);
            }
        }
        if let Some(bell) = self.bell.take() {
            if bell.winner != NOBODY {
                b.shrines[bell.winner as usize].fetch_add(1, Relaxed);
                if b.banners[bell.region as usize].swap(bell.winner, Relaxed) != bell.winner {
                    b.banner_v.fetch_add(1, Release);
                }
            }
            for a in &b.pts[(bell.period & 1) as usize] {
                a.store(0, Relaxed);
            }
            if sh.bell_step.load(Relaxed) == self.step {
                sh.bell_step.store(u32::MAX, Relaxed);
            }
        }
        if sh.dev_bell.swap(false, Relaxed) {
            sh.bell_step.store(self.step.wrapping_add(1), Relaxed);
        }
    }

    fn sample(&mut self) {
        let st = &self.sh.stats;
        let take = |a: &AtomicU64| a.swap(0, Relaxed);
        let s = Sample {
            ticks: self.tick as u64,
            online: self.sh.online.iter().map(|o| o.load(Relaxed)).sum(),
            phase_ns: [take(&st.a_ns), take(&st.b_ns), take(&st.c_ns), take(&st.done_ns)],
            late: take(&st.late),
            bytes: take(&st.bytes),
            dgrams: take(&st.dgrams),
            drops: take(&st.drops),
            c_ns: {
                let (mean, spread, worst, n) = std::mem::take(&mut self.c_acc);
                let n = n.max(1);
                [mean / n, spread / n, worst]
            },
        };
        self.sh.metrics.publish(&s);
        let w = &mut self.win;
        for (m, v) in w.phase_ns.iter_mut().zip(s.phase_ns) {
            *m = (*m).max(v);
        }
        w.late += s.late;
        w.skipped += st.skipped.swap(0, Relaxed);
        w.bytes += s.bytes;
        w.dgrams += s.dgrams;
        w.drops += s.drops;
    }

    fn report(&mut self, players: usize) {
        let secs = self.last_report.elapsed().as_secs_f64();
        self.last_report = Instant::now();
        let w = std::mem::take(&mut self.win);
        let ms = |ns: u64| ns as f64 / 1e6;
        let bytes = w.bytes as f64;
        let online: usize = self.sh.online.iter().map(|o| o.load(Relaxed)).sum();
        eprintln!(
            "tick {} | online {} (grid {}) | max a {:.2}ms b {:.2}ms c {:.2}ms done {:.2}ms | late {} skipped {} | out {:.1} MB/s {} B/player/s {:.0}k dgram/s | tx drops {}",
            self.tick,
            online,
            players,
            ms(w.phase_ns[0]),
            ms(w.phase_ns[1]),
            ms(w.phase_ns[2]),
            ms(w.phase_ns[3]),
            w.late,
            w.skipped,
            bytes / secs / 1e6,
            if online > 0 { (bytes / secs / online as f64) as u64 } else { 0 },
            w.dgrams as f64 / secs / 1e3,
            w.drops,
        );
    }


    // ------------------------------------------------------------ phase C

    fn phase_c(&mut self) {
        let (tick, sh) = (self.tick, self.sh.clone());
        let me = &sh.lend[self.idx];
        // Phase B completed the grid before the second barrier.
        let grid = if sh.tuning.spatial {
            let w = &sh.world;
            unsafe { &w.gslot.slice()[..w.cell_start.get(w.cell_start.len() - 1) as usize] }
        } else {
            &[]
        };
        me.open(tick, &mut self.sessions, grid, self.slot_base, &self.slot_sess);
        #[cfg(feature = "tick-trace")]
        let views = self.sent.part_ns[metrics::PART_VIEW];
        let fan = Fan::new(&sh, tick, self.step);
        let base = me.sess.load(Relaxed);
        let mut sums = [0u64; FAR_EVERY as usize];
        while let Take::Got(r) = me.take(tick) {
            for j in r {
                let i = me.session_index(j);
                let Some(s) = (unsafe { &mut *base.add(i) }).as_mut() else { continue };
                if let Some((ph, cost)) = fan.serve(i, s, &mut self.vs, &mut self.pool, &mut self.sent, &mut self.tx, &self.fds, Some(&mut self.phases)) {
                    sums[ph] += cost;
                }
            }
        }
        self.tx.flush(&self.fds);
        #[cfg(feature = "tick-trace")]
        let steal = Instant::now();
        self.steal(&fan);
        #[cfg(feature = "tick-trace")]
        let spin = Instant::now();
        while me.busy.load(SeqCst) != 0 {
            std::hint::spin_loop();
        }
        #[cfg(feature = "tick-trace")]
        {
            self.trace.spin = spin.elapsed().as_micros() as u64;
            self.trace.borrowed = spin.duration_since(steal).as_micros() as u64;
            self.trace.view = (self.sent.part_ns[metrics::PART_VIEW] - views) / 1000;
            self.trace.send = (self.tx.send_ns + self.lend_tx.send_ns) / 1000;
        }
        for (s, a) in sums.iter_mut().zip(&me.sums) {
            *s += a.load(Relaxed);
        }
        self.phases = sums;
        let st = &sh.stats;
        let (tx, lt) = (&mut self.tx, &mut self.lend_tx);
        st.bytes.fetch_add(std::mem::take(&mut tx.bytes) + std::mem::take(&mut lt.bytes), Relaxed);
        st.dgrams.fetch_add(std::mem::take(&mut tx.dgrams) + std::mem::take(&mut lt.dgrams), Relaxed);
        st.drops.fetch_add(std::mem::take(&mut tx.drops) + std::mem::take(&mut lt.drops), Relaxed);
        self.sent.part_ns[metrics::PART_SEND] += std::mem::take(&mut tx.send_ns) + std::mem::take(&mut lt.send_ns);
        if sh.timed {
            sh.metrics.add(&mut self.sent);
        }
    }

    /// Out of work of our own: serve the chunks the other workers haven't got to yet, sending on their sockets from a
    /// send arena of our own.
    fn steal(&mut self, fan: &Fan) {
        let (sh, n) = (fan.sh, fan.sh.workers);
        loop {
            let mut later = false;
            for d in 1..n {
                let l = &sh.lend[(self.idx + d) % n];
                loop {
                    l.busy.fetch_add(1, SeqCst);
                    let r = match l.take(fan.tick) {
                        Take::Got(r) => r,
                        t => {
                            l.busy.fetch_sub(1, SeqCst);
                            later |= matches!(t, Take::Later);
                            break;
                        }
                    };
                    let base = l.sess.load(Relaxed);
                    for j in r {
                        let i = l.session_index(j);
                        let Some(s) = (unsafe { &mut *base.add(i) }).as_mut() else { continue };
                        if let Some((ph, cost)) = fan.serve(i, s, &mut self.vs, &mut self.pool, &mut self.sent, &mut self.lend_tx, &l.fds, None) {
                            l.sums[ph].fetch_add(cost, Relaxed);
                        }
                    }
                    self.lend_tx.flush(&l.fds);
                    l.busy.fetch_sub(1, SeqCst);
                }
            }
            if !later {
                return;
            }
            std::hint::spin_loop();
        }
    }
}


/// The SEASON frame as it stands.
fn season_frame(b: &Board) -> Vec<u8> {
    let mut out = Vec::new();
    let shrines = std::array::from_fn(|c| b.shrines[c].load(Relaxed));
    let kos = std::array::from_fn(|c| b.kos[c].load(Relaxed));
    pack::season(&mut out, shrines, kos, &b.kage_names());
    out
}

/// The SHRINE meter as it stands: points scaled to fit u16 when they outgrow it, ratios kept.
fn shrine_frame(b: &Board, k: u64, every: u32, _tick: u32) -> Vec<u8> {
    let pts = b.points(k);
    let top = *pts.iter().max().unwrap();
    let scaled: [u16; CLANS] = std::array::from_fn(|c| if top > u16::MAX as u64 { (pts[c] * u16::MAX as u64 / top) as u16 } else { pts[c] as u16 });
    let best = pts.iter().enumerate().filter(|&(_, &v)| v == top && v > 0).map(|(c, _)| c).collect::<Vec<_>>();
    let leader = if best.len() == 1 { best[0] as u8 } else { NOBODY };
    let stand = std::array::from_fn(|c| b.last_stand[c].load(Relaxed).min(255) as u8);
    let mut out = Vec::new();
    let _ = every;
    pack::shrine(&mut out, k as u32, scaled, leader, stand);
    out
}
