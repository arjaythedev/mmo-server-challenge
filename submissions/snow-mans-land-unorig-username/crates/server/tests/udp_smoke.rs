//! End-to-end smoke tests: a real server (2 workers, 16 loopback ports) driven by `tide::udp::ClientConn`.

use snow_mans_land_server::ext::{self, GAME_HELLO, PAINT_WINDOW, SCORES};
use snow_mans_land_server::game::{paint_cell, PAINT};
use snow_mans_land_server::{run, Config};
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::UdpSocket;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::OnceLock;
use std::thread::{sleep, JoinHandle};
use std::time::{Duration, Instant};
use tide::core::{core, step_pos, unit_dir, HotspotPath};
use tide::map::TerrainMap;
use tide::proto::{self as p, Rd};
use tide::udp::{parse_data, ClientConn, HELLO_MIN, K_CHALLENGE, K_HELLO};

const SEED: u64 = 42;
const WAIT: Duration = Duration::from_secs(20);

fn random() -> u64 {
    RandomState::new().build_hasher().finish()
}

/// Distinct 16-port blocks for the servers of this process, from a random start above 20000.
fn next_base() -> u16 {
    static START: OnceLock<u32> = OnceLock::new();
    static K: AtomicU32 = AtomicU32::new(0);
    let s = *START.get_or_init(|| random() as u32 % 40_000);
    (20_000 + (s + K.fetch_add(16, Ordering::Relaxed)) % 40_000) as u16
}

/// Answers a HELLO with a CHALLENGE on `port` while our `run` is still running.
fn ready(port: u16, h: &JoinHandle<std::io::Result<()>>) -> bool {
    let s = UdpSocket::bind("127.0.0.1:0").unwrap();
    s.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
    let mut hello = [0u8; HELLO_MIN];
    hello[0] = K_HELLO;
    let end = Instant::now() + WAIT;
    while Instant::now() < end && !h.is_finished() {
        let _ = s.send_to(&hello, ("127.0.0.1", port));
        let mut b = [0u8; 64];
        if let Ok((17, _)) = s.recv_from(&mut b) {
            return b[0] == K_CHALLENGE && !h.is_finished();
        }
    }
    false
}

/// Starts a server; `run` returns early only when a port is taken, so retry on another block.
fn server(start_tick: u32) -> u16 {
    for _ in 0..20 {
        let port = next_base();
        let cfg = Config { bind: "127.0.0.1".parse().unwrap(), port, seed: SEED, workers: 2, start_tick };
        let h = std::thread::spawn(move || run(cfg));
        if ready(port, &h) {
            return port;
        }
    }
    panic!("no free block of 16 ports found");
}

/// The hotspot position a bot with the same seed predicts for period `k`.
fn spot(k: u64) -> (f32, f32) {
    let open = TerrainMap::open();
    let mut h = HotspotPath::new(SEED, &open);
    h.seek(k, &open);
    (h.x as f32, h.y as f32)
}

fn wait_until(what: &str, mut f: impl FnMut() -> bool) {
    let end = Instant::now() + WAIT;
    while !f() {
        assert!(Instant::now() < end, "timed out waiting for {what}");
        sleep(Duration::from_millis(1));
    }
}

struct Client {
    sock: UdpSocket,
    conn: ClientConn,
    stream: Vec<u8>,
    at: usize,
    /// Every reliable message received, (seq, body), resends included.
    rel: Vec<(u32, Vec<u8>)>,
}

struct Welcome {
    id: u32,
    tick: u32,
    x: f32,
    y: f32,
    name: String,
}

struct TickEnd {
    tick: u32,
    seq: u32,
    x: f32,
    y: f32,
    flags: u8,
}

fn tick_end(b: &[u8]) -> TickEnd {
    let mut r = Rd::new(b);
    let t = TickEnd { tick: r.u32().unwrap(), seq: r.u32().unwrap(), x: r.f32().unwrap(), y: r.f32().unwrap(), flags: r.u8().unwrap() };
    assert_eq!((r.u8(), r.done()), (Some(0), true), "TICK_END layer");
    t
}

impl Client {
    /// Socket and connection; the handshake runs as `pump` is called.
    fn new(port: u16) -> Client {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        sock.connect(("127.0.0.1", port)).unwrap();
        sock.set_nonblocking(true).unwrap();
        Client { sock, conn: ClientConn::new(random()), stream: Vec::new(), at: 0, rel: Vec::new() }
    }

    fn open(port: u16) -> Client {
        let mut c = Client::new(port);
        wait_until("handshake", || {
            c.pump();
            c.conn.is_open()
        });
        c
    }

    fn pump(&mut self) {
        let mut b = [0u8; 2048];
        while let Ok(n) = self.sock.recv(&mut b) {
            if let Some(d) = parse_data(&b[..n]) {
                self.rel.extend(d.rel.iter().map(|&(seq, body)| (seq, body.to_vec())));
            }
            self.conn.on_datagram(&b[..n], &mut self.stream);
        }
        let s = &self.sock;
        self.conn.poll(Instant::now(), |d| {
            let _ = s.send(d);
        });
    }

    fn send(&mut self, op: u8, payload: &[u8]) {
        let mut f = ((payload.len() + 1) as u16).to_le_bytes().to_vec();
        f.push(op);
        f.extend_from_slice(payload);
        self.conn.queue(&f);
        self.pump();
    }

    fn hello(&mut self, name: &str) {
        self.send(p::C_HELLO, &[&[name.len() as u8], name.as_bytes()].concat());
    }

    fn send_move(&mut self, seq: u32, dx: f32, dy: f32) {
        self.send(p::C_MOVE, &[seq.to_le_bytes(), dx.to_le_bytes(), dy.to_le_bytes()].concat());
    }

    /// Next whole frame already released by the connection.
    fn frame(&mut self) -> Option<(u8, Vec<u8>)> {
        let s = &self.stream[self.at..];
        if s.len() < 2 {
            return None;
        }
        let len = u16::from_le_bytes([s[0], s[1]]) as usize;
        let f = (s[2], s[3..2 + len].to_vec());
        self.at += 2 + len;
        Some(f)
    }

    fn next(&mut self) -> (u8, Vec<u8>) {
        let mut got = None;
        wait_until("a frame", || {
            self.pump();
            got = self.frame();
            got.is_some()
        });
        got.unwrap()
    }

    /// Next frame with opcode in `ops`, skipping the rest.
    fn next_of(&mut self, ops: &[u8]) -> (u8, Vec<u8>) {
        loop {
            let f = self.next();
            if ops.contains(&f.0) {
                return f;
            }
        }
    }

    fn welcome(&mut self) -> Welcome {
        let (op, b) = self.next();
        assert_eq!(op, p::S_WELCOME, "first frame must be WELCOME");
        let mut r = Rd::new(&b);
        let w = Welcome { id: r.u32().unwrap(), tick: r.u32().unwrap(), x: r.f32().unwrap(), y: r.f32().unwrap(), name: r.str().unwrap().to_string() };
        assert!(r.done());
        w
    }

    fn join(port: u16, name: &str) -> (Client, Welcome) {
        let mut c = Client::open(port);
        c.hello(name);
        let w = c.welcome();
        (c, w)
    }
}

#[test]
fn welcome_hotspot_and_ticks() {
    let port = server(0);
    let (mut c, w) = Client::join(port, "tester");
    assert_ne!(w.id, 0);
    assert_eq!(w.name, "tester");
    assert!((0.0..=10_000.0).contains(&w.x) && (0.0..=10_000.0).contains(&w.y));

    assert_eq!(c.next().0, GAME_HELLO, "GAME_HELLO right after WELCOME");
    let (op, b) = c.next();
    assert_eq!(op, p::S_HOTSPOT, "then HOTSPOT");
    let mut r = Rd::new(&b);
    let (t, x, y, rad) = (r.u32().unwrap(), r.f32().unwrap(), r.f32().unwrap(), r.f32().unwrap());
    assert_eq!(t, w.tick);
    assert_eq!((x, y), spot((t / core().hotspot.every_ticks) as u64));
    assert_eq!(rad, 200.0);

    let mut ticks = Vec::new();
    let end = Instant::now() + Duration::from_secs(2);
    while Instant::now() < end {
        c.pump();
        while let Some((op, b)) = c.frame() {
            if op == p::S_TICK_END {
                ticks.push(tick_end(&b).tick);
            }
        }
        sleep(Duration::from_millis(1));
    }
    assert_eq!(ticks.first(), Some(&w.tick), "first TICK_END is the join tick");
    assert!(ticks.windows(2).all(|p| p[0] < p[1]), "ticks strictly increase: {ticks:?}");
    assert!((30..=45).contains(&ticks.len()), "about 40 ticks in 2 s, got {}", ticks.len());
}

#[test]
fn move_advances_5_per_tick() {
    let port = server(0);
    let (mut c, w) = Client::join(port, "mover");
    // walk toward the middle so the world edge never clamps
    let dx = if w.x < 5000.0 { 1.0 } else { -1.0 };
    c.send_move(1, dx, 0.0);
    let (ux, uy) = unit_dir(dx, 0.0);
    let mut prev: Option<TickEnd> = None;
    let mut steps = 0;
    while steps < 10 {
        let (_, b) = c.next_of(&[p::S_TICK_END]);
        let t = tick_end(&b);
        if let Some(q) = prev.as_ref().filter(|q| q.seq == 1 && t.seq == 1 && t.tick == q.tick + 1) {
            assert_eq!((t.x, t.y), step_pos(q.x, q.y, ux, uy), "tick {}", t.tick);
            assert!(((t.x - q.x).abs() - 5.0).abs() < 1e-3 && t.y == q.y);
            steps += 1;
        }
        prev = Some(t);
    }
}

#[test]
fn use_result_then_reject15() {
    let port = server(0);
    let (mut c, _) = Client::join(port, "user");
    c.send(p::C_USE, &1u32.to_le_bytes());
    let (op, b) = c.next_of(&[p::S_RESULT, p::S_REJECT]);
    assert_eq!(op, p::S_RESULT);
    let mut r = Rd::new(&b);
    let (seq, outcome, balance) = (r.u32().unwrap(), r.u16().unwrap() as usize, r.u64().unwrap());
    assert_eq!(seq, 1);
    let outs = &core().use_.outcomes;
    assert!(outcome < outs.len());
    assert_eq!(balance, outs[outcome].reward);

    c.send(p::C_USE, &2u32.to_le_bytes());
    let (op, b) = c.next_of(&[p::S_RESULT, p::S_REJECT]);
    assert_eq!((op, b), (p::S_REJECT, vec![p::C_USE, 15]));
}

/// An out-of-range TEAM_PICK and the most extreme AIM neither panic the server nor drop the client; the
/// throw still lands along the aim (octant 3) and shows for exactly 4 ticks, on team 0.
#[test]
fn hostile_team_pick_and_aim_keep_the_client() {
    const AIM: u8 = 0xB2;
    const TEAM_PICK: u8 = 0xB3;
    let port = server(0);
    let (mut c, _) = Client::join(port, "rogue");
    c.send(TEAM_PICK, &[255]);
    c.send(TEAM_PICK, &[4]);
    c.send(AIM, &[i16::MIN.to_le_bytes(), i16::MAX.to_le_bytes()].concat());
    c.send(p::C_USE, &1u32.to_le_bytes());
    let (op, _) = c.next_of(&[p::S_RESULT, p::S_REJECT]);
    assert_eq!(op, p::S_RESULT);
    let mut shown = Vec::new();
    for _ in 0..20 {
        let t = tick_end(&c.next_of(&[p::S_TICK_END]).1);
        assert_eq!(t.flags & 3, 0, "team");
        if t.flags >> 2 & 7 != 0 {
            assert_eq!(t.flags >> 5, 3, "octant");
            shown.push(t.tick);
        }
    }
    assert!(shown.len() == 4 && shown[3] == shown[0] + 3, "throw bits on ticks {shown:?}");
    assert!(c.conn.is_open());
}

#[test]
fn malformed_move_gets_bye() {
    let port = server(0);
    let (mut c, _) = Client::join(port, "bad");
    c.send(p::C_MOVE, &[0u8; 11]);
    wait_until("BYE", || {
        c.pump();
        c.conn.is_closed()
    });
}

/// A join processed on tick 1200 (period 1's first tick) must carry period 1's HOTSPOT. A watcher
/// that already plays triggers the late HELLO when it sees TICK_END(1199), so the server reads it
/// at the start of tick 1200. That leaves a window of about 45 ms; a host too busy to hit it gets
/// another fresh server.
#[test]
fn join_on_period_boundary_gets_new_hotspot() {
    for _ in 0..5 {
        if boundary_attempt() {
            return;
        }
    }
    panic!("no join landed on the boundary tick in 5 attempts");
}

/// False when the timing missed the boundary tick, which proves nothing either way.
fn boundary_attempt() -> bool {
    let every = core().hotspot.every_ticks;
    let port = server(every - 40);
    let (mut a, wa) = Client::join(port, "watcher");
    let mut b = Client::open(port + 2); // the other worker's port
    let mut seen = wa.tick;
    while seen < every - 1 {
        a.pump();
        b.pump();
        if let Some((op, f)) = a.frame() {
            if op == p::S_TICK_END {
                seen = tick_end(&f).tick;
            }
        } else {
            sleep(Duration::from_millis(1));
        }
    }
    if seen != every - 1 {
        return false;
    }
    b.hello("late");
    let w = b.welcome();
    if w.tick != every {
        return false;
    }
    assert_eq!(b.next().0, GAME_HELLO);
    let (op, f) = b.next();
    assert_eq!(op, p::S_HOTSPOT);
    let mut r = Rd::new(&f);
    let (t, x, y) = (r.u32().unwrap(), r.f32().unwrap(), r.f32().unwrap());
    assert_ne!(spot(1), spot(0));
    assert_eq!((t, (x, y)), (every, spot(1)), "join bundle carries the new period");

    // and the watcher gets the move broadcast on the same tick
    let (_, f) = a.next_of(&[p::S_HOTSPOT]);
    let mut r = Rd::new(&f);
    assert_eq!((r.u32(), r.f32(), r.f32()), (Some(every), Some(spot(1).0), Some(spot(1).1)));
    true
}

/// Per-client checks on the frame stream: INFO before the first record of `other`, and which tick
/// last carried a record of `other`.
struct Watch {
    other: u32,
    info: bool,
    rec_tick: Option<u32>,
}

impl Watch {
    /// Returns the TICK_END, if this frame is one.
    fn feed(&mut self, op: u8, b: &[u8]) -> Option<TickEnd> {
        match op {
            p::S_INFO => self.info |= u32::from_le_bytes(b[..4].try_into().unwrap()) == self.other,
            p::S_STATE => {
                let tick = u32::from_le_bytes(b[..4].try_into().unwrap());
                for rec in b[6..].chunks(13) {
                    if u32::from_le_bytes(rec[..4].try_into().unwrap()) == self.other {
                        assert!(self.info, "STATE record of {} before its INFO", self.other);
                        self.rec_tick = Some(tick);
                    }
                }
            }
            p::S_TICK_END => return Some(tick_end(b)),
            _ => {}
        }
        None
    }
}

#[test]
fn two_clients_see_each_other() {
    let port = server(0);
    // Spawns are random, so join a crowd at once and walk the closest pair together.
    let mut cs: Vec<Client> = (0..48u16).map(|i| Client::new(port + i % 16)).collect();
    wait_until("48 handshakes", || {
        cs.iter_mut().for_each(Client::pump);
        cs.iter().all(|c| c.conn.is_open())
    });
    cs.iter_mut().for_each(|c| c.hello("crowd"));
    let ws: Vec<Welcome> = cs.iter_mut().map(|c| c.welcome()).collect();
    let d = |i: usize, j: usize| (ws[i].x - ws[j].x).hypot(ws[i].y - ws[j].y);
    let (mut i, mut j) = (0, 1);
    for a in 0..ws.len() {
        for b in a + 1..ws.len() {
            if d(a, b) < d(i, j) {
                (i, j) = (a, b);
            }
        }
    }
    let mut b = cs.swap_remove(j);
    let mut a = cs.swap_remove(i);
    let (mut wa, mut wb) = (Watch { other: ws[j].id, info: false, rec_tick: None }, Watch { other: ws[i].id, info: false, rec_tick: None });
    let (bx, by) = (ws[j].x, ws[j].y);
    a.send_move(1, bx - ws[i].x, by - ws[i].y);

    // a walks to b and stops; then both must get the other's record on every tick
    let (mut stopped, mut still_from, mut ok_a, mut ok_b) = (false, None, 0, 0);
    let end = Instant::now() + WAIT;
    while ok_a < 20 || ok_b < 20 {
        assert!(Instant::now() < end, "timed out: a {ok_a} b {ok_b} ticks with records");
        a.pump();
        b.pump();
        let mut idle = true;
        while let Some((op, f)) = a.frame() {
            idle = false;
            let Some(t) = wa.feed(op, &f) else { continue };
            if !stopped && (t.x - bx).hypot(t.y - by) <= 30.0 {
                a.send_move(2, 0.0, 0.0);
                stopped = true;
            }
            if t.seq == 2 {
                still_from.get_or_insert(t.tick);
                assert!((t.x - bx).hypot(t.y - by) <= 50.0);
                assert_eq!(wa.rec_tick, Some(t.tick), "a missed b's record on tick {}", t.tick);
                ok_a += 1;
            }
        }
        while let Some((op, f)) = b.frame() {
            idle = false;
            let Some(t) = wb.feed(op, &f) else { continue };
            if still_from.is_some_and(|s| t.tick >= s) {
                assert_eq!(wb.rec_tick, Some(t.tick), "b missed a's record on tick {}", t.tick);
                ok_b += 1;
            }
        }
        if idle {
            sleep(Duration::from_millis(1));
        }
    }
}

/// (op, payload) of each frame in a reliable message body.
fn frames(body: &[u8]) -> Vec<(u8, Vec<u8>)> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < body.len() {
        let len = u16::from_le_bytes([body[at], body[at + 1]]) as usize;
        out.push((body[at + 2], body[at + 3..at + 2 + len].to_vec()));
        at += 2 + len;
    }
    out
}

/// (version, seed, round_len, round_offset, stocking_min, crowns, loads, suits, teams, your_team) of a GAME_HELLO.
fn game_hello(b: &[u8]) -> (u8, u64, u32, u32, u8, u8, u8, u8, u8, u8) {
    let mut r = Rd::new(b);
    let g = (r.u8().unwrap(), r.u64().unwrap(), r.u32().unwrap(), r.u32().unwrap(), r.u8().unwrap(), r.u8().unwrap(), r.u8().unwrap(), r.u8().unwrap(), r.u8().unwrap(), r.u8().unwrap());
    assert!(r.done());
    g
}

/// GAME_HELLO's (round_len, round_offset) at `tick` of a server started at tick 0 with no wins: the warm-up
/// round 0..600, then round 1.
fn round_at(tick: u32) -> (u32, u32) {
    if tick < 600 { (600, 0) } else { (6000, 600) }
}

/// The next `op` frame (its body starts with the tick) from outside the warm-up's truce, which paints
/// nothing, and the 40 ticks after it, whose SCORES may carry the warm-up's Snow Day WIN.
fn next_settled(c: &mut Client, op: u8) -> Vec<u8> {
    loop {
        let (_, b) = c.next_of(&[op]);
        if !(400..640).contains(&u32::from_le_bytes(b[..4].try_into().unwrap())) {
            return b;
        }
    }
}

/// The join bundle is reliable message 1: WELCOME, GAME_HELLO, HOTSPOT. An accepted TEAM_PICK gets a
/// GAME_HELLO with the new team; SCORES and PAINT_WINDOW then arrive on their phased cadence. The round
/// fields and the paint follow the WELCOME tick, so a join that a loaded host delays into the warm-up's
/// truce or past it still passes.
#[test]
fn game_hello_follows_welcome_in_seq1() {
    const TEAM_PICK: u8 = 0xB3;
    let port = server(0);
    let (mut c, w) = Client::join(port, "painter");
    let seq1 = &c.rel.iter().find(|r| r.0 == 1).expect("WELCOME came in seq 1").1;
    let f = frames(seq1);
    assert_eq!(f.iter().map(|f| f.0).collect::<Vec<_>>(), [p::S_WELCOME, GAME_HELLO, p::S_HOTSPOT]);
    let (len, off) = round_at(w.tick);
    assert_eq!(game_hello(&f[1].1), (2, SEED, len, off, 30, 3, 3, 12, 4, 0));
    assert_eq!(c.next().0, GAME_HELLO, "the join bundle's, already checked");

    c.send(TEAM_PICK, &[2]);
    let (_, b) = c.next_of(&[GAME_HELLO]);
    let g = game_hello(&b);
    assert_eq!((g.0, g.1, g.4, g.5, g.6, g.7, g.8, g.9), (2, SEED, 30, 3, 3, 12, 4, 2));
    // the pick lands within the 100-tick team-pick window after the join
    assert!([round_at(w.tick), round_at(w.tick + 100)].contains(&(g.2, g.3)), "round fields {:?} for a join at {}", (g.2, g.3), w.tick);

    // everything below was pushed on or after the pick's tick
    let b = next_settled(&mut c, SCORES);
    let mut r = Rd::new(&b);
    let tick = r.u32().unwrap();
    assert_eq!((tick + w.id) % 40, 0, "SCORES phased by id");
    let team: Vec<u32> = (0..4).map(|_| r.u32().unwrap()).collect();
    let players: Vec<u16> = (0..4).map(|_| r.u16().unwrap()).collect();
    assert_eq!(players, [0, 0, 1, 0]);
    let stocking: Vec<u16> = (0..4).map(|_| r.u16().unwrap()).collect();
    assert_eq!((stocking, r.u16().unwrap()), (vec![0; 4], 30), "one live player: the target is the floor");
    let (crowns_loads, pass, win) = (r.u16().unwrap(), r.u8().unwrap(), r.u8().unwrap());
    assert_eq!((crowns_loads, pass & 0x1F, win), (0, 0, 0), "period 0: no pass, no win yet");
    let _queen = (r.u16().unwrap(), r.u16().unwrap());
    assert!(team[2] >= 1 && team[0] == 0, "{team:?}");
    let (fresh, rank, n) = (r.u32().unwrap(), r.u16().unwrap(), r.u8().unwrap());
    assert_eq!(fresh, 0, "2 fresh cells from the spawns, / 10");
    assert!(rank <= 1 && n == 0 && r.done());

    let b = next_settled(&mut c, PAINT_WINDOW);
    let mut r = Rd::new(&b);
    let (tick, cx, cy, ww, wh) = (r.u32().unwrap(), r.u16().unwrap() as usize, r.u16().unwrap() as usize, r.u8().unwrap(), r.u8().unwrap());
    assert_eq!(((tick + w.id) % 40, ww, wh, r.rest().len()), (0, 32, 24, 288));
    // the server clamps the window onto the map (cx <= 368, cy <= 376)
    assert_eq!((cx, cy), { let o = ext::window_origin(w.x, w.y); ((o.0 as usize).min(PAINT - 32), (o.1 as usize).min(PAINT - 24)) });
    let me = paint_cell(w.x, w.y);
    let i = 3 * ((me / PAINT - cy) * 32 + me % PAINT - cx);
    let cells = r.rest();
    let v = (cells[i / 8] as u32 | (cells.get(i / 8 + 1).copied().unwrap_or(0) as u32) << 8) >> (i % 8) & 7;
    assert_eq!(v, 3, "the player's own cell, in team 2's stored value");
}
