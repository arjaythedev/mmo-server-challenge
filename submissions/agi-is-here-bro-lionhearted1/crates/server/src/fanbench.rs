//! Offline fan-out benchmark and byte-identity checks for the UDP path
//! (test-only). A crowd world with real UDP sessions: encode_and_grid() +
//! fanout() per tick, sends either skipped (FANBENCH_SEND=none), sent to a
//! sink (veth: 10.99.0.2, lo: an unread local socket) or captured per client.
//!
//! Run the benchmark:
//!   cargo test --release -p tide-server fanbench_crowd -- --ignored --nocapture
//! env: FANBENCH_N (24000), FANBENCH_DISC (9700), FANBENCH_TICKS (200),
//!      FANBENCH_THREADS (rayon threads, default all), FANBENCH_SEND (veth|ifb|ifb16|lo|none),
//!      FANBENCH_FLAGS (space-separated feature flags, see `apply_flags`),
//!      FANBENCH_SIMD_LEVEL (simd::init level; unset = scalar masks, the server's default is auto)

use super::*;
use crate::udp::testkit;
use std::net::{SocketAddr, UdpSocket};
use std::sync::Mutex;

/// One capture at a time (CAPTURE and NOSEND are process-wide).
pub(super) static SERIAL: Mutex<()> = Mutex::new(());

const SOCKS: usize = 16;

/// The run.sh fan-out: history, simd, zsort, prefetch, chunks x16, direct packing,
/// GSO 46, batch 16. `flags` turns on experimental options by name.
pub(super) fn ship_cfg(w: &mut World, flags: &str) {
    w.fan = fan::Cfg {
        by_viewer: true,
        by_history: true,
        by_socket: true,
        chunks: 16,
        pin: false,
        simd: true,
        prefetch: true,
        zsort: true,
        keep: 155.0,
        narrow: true,
        direct: true,
        cell_order: false,
        v2: false,
        v3: false,
        steady: false,
        ..w.fan
    };
    apply_flags(w, flags);
    crate::udp::set_send_tuning(46, 500, env_or("FANBENCH_BATCH", 16usize), 2);
    w.udp = true;
}

/// Experimental options by name (each new flag adds its name here).
pub(super) fn apply_flags(w: &mut World, flags: &str) {
    use crate::udp::*;
    let mut lean = 0;
    for f in flags.split_whitespace() {
        match f {
            "tx-lean" => lean |= LEAN_DEFAULT,
            "tx-lean-pool" => lean |= LEAN_POOL,
            "tx-lean-split" => lean |= LEAN_SPLIT,
            "tx-lean-ring" => lean |= LEAN_RING,
            "tx-lean-inline" => lean |= LEAN_INLINE,
            "tx-lean-bcast" => lean |= LEAN_RING | LEAN_BCAST,
            "build-fast" => w.fan.build_fast = true,
            "info-table" => w.fan.info_table = true,
            "v2" => {
                w.fan.v2 = true;
                w.fan.info_table = true;
                crate::udp::tx2::enable_gso().unwrap();
            }
            "v3" => {
                w.fan.v3 = true;
                crate::simd3::init();
                w.fan.info_table = true;
                crate::udp::tx2::enable_gso().unwrap();
            }
            "steady" => w.fan.steady = true,
            // test only: STATE frames packed by the UDP layer (exercises Packer)
            "pack-copy" => w.fan.direct = false,
            _ => panic!("unknown FANBENCH flag {f}"),
        }
    }
    set_tx_lean(lean);
}

pub(super) struct Crowd {
    pub w: World,
    pub sess: Vec<Arc<crate::udp::Session>>,
    home: Vec<(f32, f32, f32)>,
    sink: SocketAddr,
    next_conn: u32,
    many: bool,
    drift: bool,
    _sink_sock: Option<UdpSocket>,
}

fn sink(kind: &str) -> (SocketAddr, Option<UdpSocket>) {
    match kind {
        // ifb3 (10.97.0.1/24, tx-udp-segmentation off, NOARP): software GSO, a qdisc,
        // then the device frees each skb, close to a NIC's tx path; nothing is received
        "ifb" | "ifb16" => ("10.97.0.2:9000".parse().unwrap(), None),
        "lo" => {
            let s = UdpSocket::bind("127.0.0.1:0").unwrap();
            (s.local_addr().unwrap(), Some(s))
        }
        // veth pair (va 10.99.0.1, vb with a static neighbour 10.99.0.2): the far
        // end drops everything; "none" never reaches the kernel anyway
        _ => ("10.99.0.2:9000".parse().unwrap(), None),
    }
}

/// xorshift in [0, 1)
fn rnd(s: &mut u32) -> f32 {
    *s ^= *s << 13;
    *s ^= *s >> 17;
    *s ^= *s << 5;
    (*s >> 8) as f32 / (1u32 << 24) as f32
}

impl Crowd {
    /// `n` UDP players, `disc` of them in a 300-unit disc, the rest spread over the map.
    pub fn new(n: usize, disc: usize, send: &str, flags: &str) -> Crowd {
        testkit::sockets(SOCKS);
        // the server calls simd::init (default auto = AVX2); the tests never did, so
        // masks ran scalar. FANBENCH_SIMD_LEVEL=auto|avx2|avx512|scalar picks one.
        if let Ok(l) = std::env::var("FANBENCH_SIMD_LEVEL") {
            crate::simd::init(&l);
        }
        let mut w = World::new(7, TerrainMap::open());
        (w.rng, w.game_rng, w.opp_seed) = (SplitMix64(1), SplitMix64(2), 3);
        ship_cfg(&mut w, flags);
        let (sink, sock) = sink(send);
        let mut c = Crowd { w, sess: Vec::new(), home: Vec::new(), sink, next_conn: 1, many: send == "ifb16", drift: false, _sink_sock: sock };
        let mut s = 0x1234_5678u32;
        for i in 0..n {
            let h = Self::home_for(i, n, disc, &mut s);
            c.join(h);
        }
        c
    }

    fn home_for(i: usize, n: usize, disc: usize, s: &mut u32) -> (f32, f32, f32) {
        // interleave disc and spread players across slots (as joins would)
        let in_disc = (i * disc) / n != ((i + 1) * disc) / n;
        let ph = rnd(s) * 6.283;
        if in_disc {
            let (r, a) = (130.0 * rnd(s).sqrt(), rnd(s) * 6.283);
            (5000.0 + r * a.cos(), 5000.0 + r * a.sin(), ph)
        } else {
            (300.0 + rnd(s) * 9400.0, 300.0 + rnd(s) * 9400.0, ph)
        }
    }

    fn join(&mut self, h: (f32, f32, f32)) {
        let conn = self.next_conn;
        self.next_conn += 1;
        // "ifb16": one device per server socket (10.97.16.2 .. 10.97.31.2), so that the
        // devices' drop counters aren't one cache line shared by every sending core
        let to = match (self.many, self.sink) {
            (true, SocketAddr::V4(a)) => SocketAddr::from(([10, 97, 16 + (conn % 16) as u8, 2], a.port())),
            (_, a) => a,
        };
        let sess = testkit::session(conn, conn as usize % SOCKS, to);
        self.w.add_player(conn, Peer::Udp(sess.clone()), "p");
        let slot = self.w.conn_slot[&conn];
        // where step() has it this tick, so that nobody moves more than 5 units a tick
        let a = 0.2 * self.w.tick as f32 + h.2;
        (self.w.xs[slot], self.w.ys[slot]) = (h.0 + 20.0 * a.sin(), h.1 + 20.0 * a.cos());
        if self.home.len() <= slot {
            self.home.resize(slot + 1, (0.0, 0.0, 0.0));
            self.sess.resize(slot + 1, sess.clone());
        }
        self.home[slot] = h;
        self.sess[slot] = sess;
    }

    /// Move everyone (at most 4 units a tick around its home), flip a few states,
    /// and swap `churn` players for new ones.
    pub fn step(&mut self, churn: usize) {
        let t = self.w.tick as f32;
        let mut s = 0xdead_beefu32 ^ self.w.tick.wrapping_mul(2_654_435_761);
        for q in 0..self.w.alive.len() {
            if !self.w.alive[q] {
                continue;
            }
            let (hx, hy, ph) = self.home[q];
            // FANBENCH_DRIFT: the crowd (not the others) walks along y, 0.8 units a tick
            let hy = if self.drift && (hx - 5000.0).hypot(hy - 5000.0) < 131.0 { hy + 0.8 * t } else { hy };
            self.w.xs[q] = hx + 20.0 * (0.2 * t + ph).sin();
            self.w.ys[q] = hy + 20.0 * (0.2 * t + ph).cos();
            self.w.move_seq[q] = self.w.move_seq[q].wrapping_add(1);
            if rnd(&mut s) < 0.02 {
                self.w.states[q] ^= 1;
            }
        }
        let n = self.w.alive.len();
        for _ in 0..churn {
            let q = (rnd(&mut s) * n as f32) as usize % n;
            if self.w.alive[q] {
                let h = self.home[q];
                self.w.remove_player(q);
                self.join(h);
            }
        }
    }

    /// The other reliable frames of a real tick: replies to some players, broadcasts, chat.
    fn chatter(&mut self) {
        let mut s = 0x5eed_5eedu32 ^ self.w.tick.wrapping_mul(2_654_435_761);
        let frame = |op: u8, n: usize| {
            let mut f = vec![op; n + 3];
            f[..2].copy_from_slice(&(n as u16 + 1).to_le_bytes());
            f
        };
        for q in 0..self.w.alive.len() {
            if self.w.alive[q] && rnd(&mut s) < 0.1 {
                for _ in 0..1 + (rnd(&mut s) * 3.0) as usize {
                    let n = 1 + (rnd(&mut s) * if rnd(&mut s) < 0.05 { 900.0 } else { 40.0 }) as usize;
                    self.w.views[q].events.extend_from_slice(&frame(0xA5, n));
                }
            }
        }
        if self.w.tick % 8 == 3 {
            self.w.bcast.extend_from_slice(&frame(0xA6, 13));
        }
        if self.w.tick % 5 == 1 {
            // (someone in the crowd, or anyone)
            let q = (rnd(&mut s) * self.w.alive.len() as f32) as usize;
            if self.w.alive[q] {
                self.w.chat_idx[q] = self.w.chats.len() as u32;
                self.w.chats.push("hello".into());
                self.w.chat_slots.push(q as u32);
            }
        }
    }

    /// One sent tick; returns (encode, fanout) times.
    pub fn tick(&mut self, stats: &NetStats) -> (Duration, Duration) {
        let t0 = Instant::now();
        self.w.encode_and_grid();
        let t1 = Instant::now();
        self.w.fanout(stats);
        let t2 = Instant::now();
        self.w.end_tick();
        for (q, s) in self.sess.iter().enumerate() {
            if self.w.alive[q] {
                if self.w.fan.v2 {
                    self.w.v2.clients[q].ack_all();
                } else if self.w.fan.v3 {
                    self.w.v3.clients[q].ack_all();
                } else {
                    testkit::ack_all(s);
                }
            }
        }
        (t1 - t0, t2 - t1)
    }
}

/// Every byte each client (by session id) was sent over `ticks` ticks, with
/// three players joining or leaving each tick.
pub(super) fn capture(n: usize, disc: usize, ticks: u32, flags: &str) -> HashMap<u32, Vec<u8>> {
    let stats = NetStats::default();
    let mut c = Crowd::new(n, disc, "none", flags);
    *testkit::CAPTURE.lock().unwrap() = Some(HashMap::new());
    for _ in 0..ticks {
        c.step(3);
        c.chatter();
        c.tick(&stats);
    }
    testkit::CAPTURE.lock().unwrap().take().unwrap()
}

/// Compare two captures client by client; panics with the first difference.
pub(super) fn assert_same(a: &HashMap<u32, Vec<u8>>, b: &HashMap<u32, Vec<u8>>, what: &str) {
    assert_eq!(a.len(), b.len(), "{what}: different client count");
    let mut total = 0;
    for (id, x) in a {
        let y = b.get(id).unwrap_or_else(|| panic!("{what}: client {id} missing"));
        if x != y {
            let at = x.iter().zip(y.iter()).position(|(p, q)| p != q).unwrap_or(x.len().min(y.len()));
            panic!("{what}: client {id} differs at byte {at} (datagram {}), lengths {} vs {}", at / 1400, x.len(), y.len());
        }
        total += x.len();
    }
    assert!(total > 1_000_000, "{what}: too little traffic to compare ({total} bytes)");
    eprintln!("{what}: {} clients, {:.1} MB identical", a.len(), total as f64 / 1e6);
}

fn env_or<T: std::str::FromStr>(k: &str, d: T) -> T {
    std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d)
}

/// The capture harness is deterministic: two baseline runs send the same bytes.
#[test]
fn udp_capture_is_deterministic() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let a = capture(3000, 1200, 40, "");
    let b = capture(3000, 1200, 40, "");
    assert_same(&a, &b, "baseline vs baseline");
}

/// `--tx-lean` sends exactly the baseline's bytes, datagram for datagram,
/// with clients over --gso-segs (sliced sends) in the mix.
#[test]
fn tx_lean_sends_the_same_bytes() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let base = capture(3000, 1200, 40, "");
    assert_same(&base, &capture(3000, 1200, 40, "tx-lean"), "baseline vs tx-lean");
    assert_same(&base, &capture(3000, 1200, 40, "tx-lean tx-lean-bcast"), "baseline vs tx-lean+bcast");
    let s0 = testkit::SLICED.load(Ordering::Relaxed);
    let dense = capture(6000, 3000, 30, "");
    let sliced = testkit::SLICED.load(Ordering::Relaxed) - s0;
    eprintln!("dense: {sliced} client ticks over --gso-segs");
    assert!(sliced > 100, "too few clients over --gso-segs: the sliced path is not exercised");
    assert_same(&dense, &capture(6000, 3000, 30, "tx-lean"), "dense baseline vs tx-lean");
    for f in ["tx-lean-pool", "tx-lean-split", "tx-lean-ring", "tx-lean-inline"] {
        assert_same(&dense, &capture(6000, 3000, 30, f), f);
    }
    crate::udp::set_tx_lean(0);
}

/// `--build-fast` and `--info-table` send exactly the baseline's bytes.
#[test]
fn build_fast_sends_the_same_bytes() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let a = capture(3000, 1200, 40, "");
    let b = capture(3000, 1200, 40, "build-fast info-table");
    assert_same(&a, &b, "baseline vs build-fast info-table");
}

/// `--steady` changes when a client is sent, not what: the baseline's bytes.
#[test]
fn steady_sends_the_same_bytes() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let a = capture(3000, 1200, 40, SHIPPED);
    let b = capture(3000, 1200, 40, &format!("{SHIPPED} steady"));
    assert_same(&a, &b, "shipped vs shipped steady");
}

/// An INFO row holds exactly the frame finish() would build; a name too long
/// for the row leaves it empty (built the old way).
#[test]
fn info_rows_match_built_frames() {
    for name in ["p", "Founder123", "abcdefghijklmnopqrstuvw", "abcdefghijklmnopqrstuvwx", "abcdefghijklmnopqrstuvwxy", "ünïcödé"] {
        let mut f = Vec::new();
        let a = begin(&mut f, S_INFO);
        f.u32(0xdead_beef).str(name);
        end(&mut f, a);
        let r = fan::InfoRow::new(0xdead_beef, name);
        if f.len() <= 32 {
            assert_eq!(&r.0[..f.len()], &f[..], "{name}");
            assert_eq!(u16::from_le_bytes([r.0[0], r.0[1]]) as usize + 2, f.len());
        } else {
            assert_eq!(r.0, [0u8; 32], "{name}");
        }
    }
}

/// Larger world, more ticks (ignored by default: slow).
#[test]
#[ignore]
fn build_fast_sends_the_same_bytes_big() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let flags = std::env::var("FANBENCH_FLAGS").unwrap_or_else(|_| "build-fast info-table".into());
    let a = capture(12000, 4800, 30, "");
    let b = capture(12000, 4800, 30, &flags);
    assert_same(&a, &b, "baseline vs flags (big)");
}

/// The crowd benchmark (ignored by default: run with --release --ignored --nocapture).
#[test]
#[ignore]
fn fanbench_crowd() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let n = env_or("FANBENCH_N", 24_000usize);
    let disc = env_or("FANBENCH_DISC", 9_700usize);
    let ticks = env_or("FANBENCH_TICKS", 200u32);
    let threads = env_or("FANBENCH_THREADS", 0usize);
    let send = std::env::var("FANBENCH_SEND").unwrap_or_else(|_| "veth".into());
    let flags = std::env::var("FANBENCH_FLAGS").unwrap_or_default();
    testkit::NOSEND.store(send == "none", Ordering::Relaxed);
    let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
    let stats = NetStats::default();
    let mut c = Crowd::new(n, disc, &send, &flags);
    let warm = 24;
    let (mut enc, mut fan, mut busy) = (Duration::ZERO, Duration::ZERO, 0u64);
    let mut fans = Vec::new();
    let mut cpus = Vec::new();
    let (mut calls0, mut b0, mut ru0) = (0, 0, 0.0);
    let rusage = || {
        let mut r: libc::rusage = unsafe { std::mem::zeroed() };
        unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut r) };
        let tv = |t: libc::timeval| t.tv_sec as f64 * 1e3 + t.tv_usec as f64 / 1e3;
        (tv(r.ru_utime), tv(r.ru_stime))
    };
    let t_start = Instant::now();
    pool.install(|| {
        for i in 0..warm + ticks {
            if i == warm {
                calls0 = crate::udp::sendmmsg_calls();
                b0 = stats.bytes_out.load(Ordering::Relaxed);
                ru0 = rusage().0 + rusage().1;
                eprintln!("FANBENCH warm after {:.1} s", t_start.elapsed().as_secs_f64());
            }
            c.step(5);
            let r0 = rusage();
            let (e, f) = c.tick(&stats);
            if i >= warm {
                let r1 = rusage();
                cpus.push(r1.0 + r1.1 - r0.0 - r0.1);
                enc += e;
                fan += f;
                fans.push(f.as_secs_f64() * 1e3);
                busy += c.w.busy.1 * pool.current_num_threads() as u64;
            }
        }
    });
    let bytes = stats.bytes_out.load(Ordering::Relaxed) - b0;
    let (ru_u, ru_s) = rusage();
    let proc_ms = (ru_u + ru_s - ru0) / ticks as f64;
    fans.sort_by(|a, b| a.partial_cmp(b).unwrap());
    cpus.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let ms = |d: Duration| d.as_secs_f64() * 1e3 / ticks as f64;
    eprintln!(
        "FANBENCH n {n} disc {disc} ticks {ticks} threads {} send {send} flags [{flags}] | encode {:.3} ms | fanout mean {:.3} ms median {:.3} ms | worker cpu {:.3} ms/tick | {:.1} MB/tick | sendmmsg {}/tick | process cpu {proc_ms:.1} ms/tick | tick cpu p10 {:.1} median {:.1} ms",
        pool.current_num_threads(),
        ms(enc),
        ms(fan),
        fans[fans.len() / 2],
        busy as f64 / 1e6 / ticks as f64,
        bytes as f64 / 1e6 / ticks as f64,
        (crate::udp::sendmmsg_calls() - calls0) / ticks as u64,
        cpus[cpus.len() / 10],
        cpus[cpus.len() / 2],
    );
    testkit::NOSEND.store(false, Ordering::Relaxed);
}

/// All the new fan-out flags together send exactly the baseline's datagrams,
/// in a crowd dense enough that clients overflow one GSO message.
#[test]
fn all_new_flags_send_the_same_bytes() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let all = "tx-lean build-fast info-table";
    let base = capture(6000, 3000, 30, "");
    assert_same(&base, &capture(6000, 3000, 30, all), "baseline vs all new flags (dense)");
    assert_same(&capture(3000, 1200, 40, ""), &capture(3000, 1200, 40, all), "baseline vs all new flags");
    apply_flags(&mut World::new(7, TerrainMap::open()), "");
}

// ------------------------------------------------------------ --fan v2

/// What one client was told in one tick, order-free where the protocol allows it.
#[derive(Default)]
struct Seen {
    /// STATE records, sorted (every player at most once a tick)
    recs: Vec<[u8; STATE_RECORD]>,
    /// the TICK_END frame
    end: Vec<u8>,
    /// INFO and LEAVE: sorted; every other reliable frame: in order
    info: Vec<Vec<u8>>,
    /// INFOs of players the client already had (since it last saw them leave)
    again: usize,
    /// all INFO frames' bytes, u16 length and op included
    info_bytes: usize,
    leave: Vec<u32>,
    other: Vec<Vec<u8>>,
}

/// Decode a client's captured datagrams tick by tick, checking the transport on
/// the way: at most 1,400 bytes, all segments present, equal sizes but the last,
/// reliable seqs gapless, TICK_END last, no player twice, INFO before a first position.
fn decode(id: u32, cap: &[u8]) -> Vec<(u32, Seen)> {
    let mut out: Vec<(u32, Seen)> = Vec::new();
    let (mut p, mut next_seq) = (0, None);
    let mut segs: Vec<bool> = Vec::new();
    let mut known: HashSet<u32> = HashSet::new();
    let mut last = 0u32;
    while p < cap.len() {
        let n = u16::from_le_bytes([cap[p], cap[p + 1]]) as usize;
        let d = &cap[p + 2..p + 2 + n];
        p += 2 + n;
        assert!(n <= 1400, "client {id}: datagram of {n} bytes");
        let x = tide::udp::parse_data(d).expect("a DATA datagram");
        assert_eq!(x.session, id);
        if out.last().is_none_or(|o| o.0 != x.tick) {
            assert!(segs.iter().all(|s| *s), "client {id}: tick {last} incomplete");
            assert!(out.last().is_none_or(|o| o.0 + 1 == x.tick), "client {id}: tick skipped before {}", x.tick);
            out.push((x.tick, Seen::default()));
            segs = vec![false; x.nseg as usize];
            last = x.tick;
        }
        assert_eq!(segs.len(), x.nseg as usize);
        assert!(!std::mem::replace(&mut segs[x.seg as usize], true), "client {id}: segment twice");
        let s = &mut out.last_mut().unwrap().1;
        let rel_bytes = x.rel.iter().map(|r| r.1.len() + 6).sum::<usize>();
        for (seq, body) in x.rel {
            // v1 may put later messages in earlier datagrams; collect by seq below
            s.other.push([&seq.to_be_bytes()[..], body].concat());
        }
        let used = tide::proto::for_each_frame(x.unrel, |op, f| {
            match op {
                S_STATE => {
                    assert_eq!(u32::from_le_bytes(f[0..4].try_into().unwrap()), x.tick);
                    let n = u16::from_le_bytes([f[4], f[5]]) as usize;
                    assert_eq!(f.len(), 6 + n * STATE_RECORD);
                    s.recs.extend(f[6..].chunks_exact(STATE_RECORD).map(|r| <[u8; STATE_RECORD]>::try_from(r).unwrap()));
                }
                S_TICK_END => {
                    assert!(s.end.is_empty(), "client {id}: two TICK_ENDs");
                    s.end = f.to_vec();
                }
                _ => panic!("unreliable frame {op:#x}"),
            }
            true
        });
        assert_eq!(used, Ok(x.unrel.len()));
        let content = 21 + rel_bytes + x.unrel.len();
        assert!(d[content..].iter().all(|b| *b == 0), "client {id}: padding isn't zeros");
    }
    for (tick, s) in &mut out {
        assert!(!s.end.is_empty(), "client {id}: no TICK_END in tick {tick}");
        let mut rel = std::mem::take(&mut s.other);
        rel.sort();
        for m in rel {
            let seq = u32::from_be_bytes(m[..4].try_into().unwrap());
            assert!(next_seq.is_none_or(|n| n == seq), "client {id}: reliable seq {seq}, expected {next_seq:?}");
            next_seq = Some(seq + 1);
            assert_eq!(tide::proto::for_each_frame(&m[4..], |op, f| {
                match op {
                    S_INFO => {
                        s.info_bytes += 3 + f.len();
                        if known.insert(u32::from_le_bytes(f[0..4].try_into().unwrap())) {
                            s.info.push(f.to_vec());
                        } else {
                            s.again += 1;
                        }
                    }
                    S_LEAVE => s.leave.extend(f[6..].chunks_exact(4).map(|i| {
                        let i = u32::from_le_bytes(i.try_into().unwrap());
                        known.remove(&i);
                        i
                    })),
                    _ => s.other.push([&[op], f].concat()),
                }
                true
            }), Ok(m.len() - 4));
        }
        s.recs.sort();
        s.info.sort();
        s.leave.sort();
        for w in s.recs.windows(2) {
            assert!(w[0][..4] != w[1][..4], "client {id}: a player twice in tick {tick}");
        }
        for r in &s.recs {
            let q = u32::from_le_bytes(r[0..4].try_into().unwrap());
            assert!(known.contains(&q), "client {id}: tick {tick}: position of {q} before its INFO");
        }
    }
    out
}

/// Every client got the same records, TICK_END and reliable frames on every tick.
fn assert_same_records(a: &HashMap<u32, Vec<u8>>, b: &HashMap<u32, Vec<u8>>, what: &str) {
    assert_eq!(a.len(), b.len(), "{what}: different client count");
    let (mut recs, mut infos, mut leaves, mut ticks, mut again) = (0, 0, 0, 0, (0, 0));
    for (id, x) in a {
        let (x, y) = (decode(*id, x), decode(*id, b.get(id).unwrap_or_else(|| panic!("{what}: client {id} missing"))));
        assert_eq!(x.len(), y.len(), "{what}: client {id}: different tick count");
        for ((t, p), (u, q)) in x.iter().zip(&y) {
            assert_eq!(t, u);
            assert!(p.recs == q.recs, "{what}: client {id} tick {t}: {} vs {} records differ", p.recs.len(), q.recs.len());
            assert!(p.end == q.end, "{what}: client {id} tick {t}: TICK_END differs");
            assert!(p.info == q.info, "{what}: client {id} tick {t}: {} vs {} INFOs differ", p.info.len(), q.info.len());
            let only = |a: &[u32], b: &[u32]| a.iter().filter(|x| a.iter().filter(|y| y == x).count() != b.iter().filter(|y| y == x).count()).copied().collect::<Vec<u32>>();
            assert!(p.leave == q.leave, "{what}: client {id} tick {t}: LEAVE ids only in one: {:?} vs {:?}", only(&p.leave, &q.leave), only(&q.leave, &p.leave));
            assert!(p.other == q.other, "{what}: client {id} tick {t}: other frames {:?} vs {:?}", p.other, q.other);
            again = (again.0 + p.again, again.1 + q.again);
            (recs, infos, leaves, ticks) = (recs + p.recs.len(), infos + p.info.len(), leaves + p.leave.len(), ticks + 1);
        }
    }
    let mb = |m: &HashMap<u32, Vec<u8>>| m.values().map(|v| v.len()).sum::<usize>() as f64 / 1e6;
    eprintln!("{what}: {} clients, {ticks} client ticks, {recs} records, {infos} INFO, {leaves} LEAVE ids identical; repeated INFOs {} vs {} ({:.1} vs {:.1} MB)", a.len(), again.0, again.1, mb(a), mb(b));
    // the shipped path repeats INFOs to a client whose second survey comes early; v2 needn't
    assert!(again.1 <= again.0, "{what}: more repeated INFOs than before");
    assert!(recs > 1_000_000 && infos > 10_000 && leaves > 10_000, "{what}: too little traffic to compare");
}

const SHIPPED: &str = "tx-lean build-fast info-table";

/// `--fan v2` and `--fan v3` send every client the records, INFOs, LEAVEs, other reliable frames
/// and TICK_END that the shipped fan-out sends it, tick by tick. (Only the order of
/// records inside a tick differs.) Joins and departures every tick.
#[test]
fn v2_sends_the_same_records() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    for level in ["auto", "avx2", "scalar"] {
        crate::simd::init(level);
        let shipped = capture(3000, 1200, 40, SHIPPED);
        for v in ["v2", "v3"] {
            assert_same_records(&shipped, &capture(3000, 1200, 40, v), &format!("{v} ({level})"));
        }
    }
    crate::simd::init("scalar");
}

/// The log's INFO/LEAVE/chat/TICK_END byte split under `--fan v2` and `v3` is what was sent.
#[test]
fn v2_counts_bytes_by_kind() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    for v in ["v2", "v3"] {
        let before = fan::kind_totals();
        let sent = capture(3000, 1200, 20, v);
        let now = fan::kind_totals();
        let mut want = [0u64; 4];
        for (id, bytes) in &sent {
            for (_, s) in decode(*id, bytes) {
                want[0] += s.info_bytes as u64;
                want[1] += (9 * s.leave.len().div_ceil(LEAVE_UDP_IDS) + 4 * s.leave.len()) as u64;
                want[2] += s.other.iter().filter(|f| f[0] == S_CHAT).map(|f| 2 + f.len() as u64).sum::<u64>();
                want[3] += 3 + s.end.len() as u64;
            }
        }
        assert!(want[0] > 100_000 && want[1] > 10_000 && want[2] > 1_000);
        assert_eq!(std::array::from_fn(|i| now[i] - before[i]), want, "{v}");
    }
}

/// The same in a crowd dense enough that clients need several GSO messages.
#[test]
fn v2_sends_the_same_records_dense() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    crate::simd::init("auto");
    let shipped = capture(6000, 5000, 14, SHIPPED);
    for (v, what) in [("v2", "v2 (dense)"), ("v3", "v3 (dense)")] {
        assert_same_records(&shipped, &capture(6000, 5000, 14, v), what);
    }
    crate::simd::init("scalar");
}

/// How steady each client's place in the tick is: when its datagrams were handed to the
/// kernel, from the start of the fan-out, minus the client's own earliest over the
/// last 30 s or more (the load test's jitter, without the network and the tick's own
/// start). Env as for `fanbench_crowd`, plus FANBENCH_DRIFT=1: the crowd walks.
#[test]
#[ignore]
fn fanbench_offsets() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let n = env_or("FANBENCH_N", 24_000usize);
    let (disc, ticks) = (env_or("FANBENCH_DISC", 9_700usize), env_or("FANBENCH_TICKS", 200u32));
    let send = std::env::var("FANBENCH_SEND").unwrap_or_else(|_| "veth".into());
    let flags = std::env::var("FANBENCH_FLAGS").unwrap_or_default();
    let stats = NetStats::default();
    let mut c = Crowd::new(n, disc, &send, &flags);
    c.drift = env_or("FANBENCH_DRIFT", 0u32) == 1;
    *testkit::SENT.lock().unwrap() = Some(Vec::new());
    let mut offs: HashMap<u32, Vec<f32>> = HashMap::new();
    let (mut walls, mut slow, mut mean) = (Vec::new(), 0.0, 0.0);
    for i in 0..24 + ticks {
        c.step(5);
        testkit::LOG_SENT.store(i >= 24, Ordering::Relaxed);
        let t0 = Instant::now();
        let (e, f) = c.tick(&stats);
        if i < 24 {
            continue;
        }
        walls.push((e + f).as_secs_f32() * 1e3);
        slow += c.w.busy.0 as f64 / 1e6 / ticks as f64;
        mean += c.w.busy.1 as f64 / 1e6 / ticks as f64;
        let mut at: HashMap<u32, f32> = HashMap::new();
        for (id, t) in testkit::SENT.lock().unwrap().as_mut().unwrap().drain(..) {
            at.insert(id, (t - t0).as_secs_f32() * 1e3); // the last message of a sliced client counts
        }
        for (id, t) in at {
            offs.entry(id).or_default().push(t);
        }
    }
    testkit::LOG_SENT.store(false, Ordering::Relaxed);
    *testkit::SENT.lock().unwrap() = None;
    let mut late: Vec<f32> = Vec::new();
    for v in offs.values().filter(|v| v.len() as u32 > ticks / 2) {
        let best = v.iter().copied().fold(f32::INFINITY, f32::min);
        late.extend(v.iter().map(|t| t - best));
    }
    let pct = |v: &mut Vec<f32>, p: f64| {
        v.sort_by(|a, b| a.partial_cmp(b).unwrap());
        v[((v.len() - 1) as f64 * p) as usize]
    };
    eprintln!(
        "FANOFFSET n {n} send {send} flags [{flags}] | offset above own best p50 {:.1} p95 {:.1} p99 {:.1} ms | encode + fan-out p50 {:.1} p95 {:.1} p99 {:.1} ms | slowest worker {slow:.1}, mean {mean:.1} ms",
        pct(&mut late, 0.5), pct(&mut late, 0.95), pct(&mut late, 0.99), pct(&mut walls, 0.5), pct(&mut walls, 0.95), pct(&mut walls, 0.99),
    );
}

/// Two paths side by side: two identical crowds in one process take turns, tick by
/// tick, so that a noisy machine slows both alike. FANBENCH_A and FANBENCH_B are their
/// flags; prints B's CPU, wall and send-offset figures over A's.
#[test]
#[ignore]
fn fanbench_pair() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let n = env_or("FANBENCH_N", 24_000usize);
    let (disc, ticks) = (env_or("FANBENCH_DISC", n * 97 / 240), env_or("FANBENCH_TICKS", 100usize));
    let send = std::env::var("FANBENCH_SEND").unwrap_or_else(|_| "veth".into());
    let flags = ["A", "B"].map(|x| std::env::var(format!("FANBENCH_{x}")).unwrap());
    testkit::NOSEND.store(send == "none", Ordering::Relaxed);
    let stats = NetStats::default();
    // (B is made last: the shipped path's --tx-lean switch is process-wide)
    let mut crowds = [&flags[0], &flags[1]].map(|f| Crowd::new(n, disc, &send, f));
    let cpu = || {
        let mut r: libc::rusage = unsafe { std::mem::zeroed() };
        unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut r) };
        [r.ru_utime, r.ru_stime].iter().map(|t| t.tv_sec as f64 * 1e3 + t.tv_usec as f64 / 1e3).sum::<f64>()
    };
    let mut got = [Vec::new(), Vec::new()];
    for i in 0..24 + ticks {
        for x in if i % 2 == 0 { [0, 1] } else { [1, 0] } {
            let c = &mut crowds[x];
            c.step(5);
            let c0 = cpu();
            let (e, f) = c.tick(&stats);
            if i >= 24 {
                got[x].push([cpu() - c0, e.as_secs_f64() * 1e3, (e + f).as_secs_f64() * 1e3]);
            }
        }
    }
    let med = |mut v: Vec<f64>| {
        v.sort_by(f64::total_cmp);
        v[v.len() / 2]
    };
    let col = |x: usize, k: usize| med(got[x].iter().map(|g| g[k]).collect());
    let ratio = |k: usize| med(got[0].iter().zip(&got[1]).map(|(a, b)| b[k] / a[k]).collect());
    eprintln!(
        "PAIR {send} n {n} [{}] vs [{}]: cpu {:.1} vs {:.1} ms, ratio {:.3} | encode {:.2} vs {:.2} | tick wall {:.1} vs {:.1} ms, ratio {:.3}",
        flags[0], flags[1], col(0, 0), col(1, 0), ratio(0), col(0, 1), col(1, 1), col(0, 2), col(1, 2), ratio(2)
    );
    testkit::NOSEND.store(false, Ordering::Relaxed);
}
