//! Hostile clients against the real server binary (2 workers, 16 loopback ports). In each test a well-behaved
//! watcher on worker 0 gets every tick's TICK_END, in order and on time, while another client misbehaves; the
//! process never panics and logs nothing but its startup, stats and game lines, with no send errors.

mod common;

use common::*;
use snow_mans_land_server::ext::{GAME_HELLO, RESUME_TOKEN};
use std::io::{BufRead, BufReader};
use std::net::UdpSocket;
use std::process::{Child, Command, Stdio};
use std::slice;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::thread::{sleep, JoinHandle};
use std::time::{Duration, Instant};
use tide::proto as p;
use tide::rng::SplitMix64;
use tide::udp::{parse_data, put_data_header, put_rel, set_nrel, HELLO_MIN, K_ACCEPT, K_BYE, K_CHALLENGE, K_CONNECT, K_DATA, K_HELLO};

const MAP: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../terrain.txt");
/// Worker 0's port offsets: with 2 workers the port pairs wrap around (`server::run`).
const W0: [u16; 8] = [0, 1, 4, 5, 8, 9, 12, 13];
const AIM: u8 = 0xB2;
const TEAM_PICK: u8 = 0xB3;
const RESUME: u8 = 0xB5;
const PING: u8 = 0xB6;
/// The longest the watcher may wait between two TICK_ENDs: 5 ticks.
const STALL: Duration = Duration::from_millis(250);

/// One test at a time: each loads its own server hard, and the watcher's timing is part of the check.
fn one() -> MutexGuard<'static, ()> {
    static ONE: Mutex<()> = Mutex::new(());
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}

/// The server binary on a free block of 16 ports, with the stderr lines it logs and when they came.
struct Server {
    child: Child,
    port: u16,
    log: Arc<Mutex<Vec<(Instant, String)>>>,
}

impl Server {
    fn start() -> Server {
        for _ in 0..20 {
            let port = next_base();
            // cargo sets this at run time for integration tests
            let child = Command::new(std::env::var("CARGO_BIN_EXE_snow-mans-land-server").unwrap())
                .args(["--bind", "127.0.0.1", "--port", &port.to_string(), "--workers", "2", "--seed", "42", "--terrain", MAP])
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            let mut s = Server { child, port, log: Default::default() };
            let (err, log) = (s.child.stderr.take().unwrap(), s.log.clone());
            std::thread::spawn(move || BufReader::new(err).lines().map_while(Result::ok).for_each(|l| log.lock().unwrap().push((Instant::now(), l))));
            // a block another server holds ends ours at once, though the other may answer the probe first
            if ready(port, || s.alive()) {
                sleep(Duration::from_millis(200));
                if s.alive() {
                    return s;
                }
            }
        }
        panic!("no free block of 16 ports found");
    }

    fn alive(&mut self) -> bool {
        self.child.try_wait().unwrap().is_none()
    }

    /// The player count on the first stats line logged after `t` (one comes every 5 s).
    fn players_after(&self, t: Instant) -> u32 {
        let mut n = None;
        wait_until("a stats line", || {
            let log = self.log.lock().unwrap();
            n = log.iter().find(|(at, l)| *at > t && l.starts_with("players ")).map(|(_, l)| l.split(' ').nth(1).unwrap().parse().unwrap());
            n.is_some()
        });
        n.unwrap()
    }

    /// Still running, and it logged only its terrain line, stats lines with no send errors, and game lines.
    fn check(mut self) {
        assert!(self.alive(), "the server exited");
        for (_, l) in self.log.lock().unwrap().iter() {
            assert!(["terrain: ", "players ", "[game] ", "[round] "].iter().any(|k| l.starts_with(k)), "the server logged: {l}");
            assert!(!l.starts_with("players ") || l.contains(" other_err 0 "), "send errors: {l}");
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A well-behaved player on `port`, on her own thread so the test's thread is free to misbehave. She records
/// every TICK_END's tick and the longest wait between two.
struct Watcher {
    stop: Arc<AtomicBool>,
    h: JoinHandle<(Vec<u32>, Duration, bool)>,
    token: u64,
}

impl Watcher {
    fn join(port: u16) -> Watcher {
        let (stop, (tx, rx)) = (Arc::new(AtomicBool::new(false)), mpsc::channel());
        let st = stop.clone();
        let h = std::thread::spawn(move || {
            let (mut c, _) = Client::join(port, "watcher");
            tx.send(token(&mut c)).unwrap();
            let (mut ticks, mut longest, mut last) = (Vec::new(), Duration::ZERO, Instant::now());
            while !st.load(Relaxed) {
                c.pump();
                while let Some((op, b)) = c.frame() {
                    if op == p::S_TICK_END {
                        ticks.push(tick_end(&b).tick);
                        longest = longest.max(last.elapsed());
                        last = Instant::now();
                    }
                }
                sleep(Duration::from_millis(1));
            }
            (ticks, longest, c.conn.is_open())
        });
        Watcher { stop, h, token: rx.recv().expect("the watcher could not join") }
    }

    /// Stops her: a TICK_END for every tick since her join, in order, none later than STALL, and still connected.
    fn finish(self) {
        self.stop.store(true, Relaxed);
        let (ticks, longest, open) = self.h.join().unwrap();
        assert!(open, "the watcher was dropped");
        assert!(ticks.len() > 40, "only {} ticks", ticks.len());
        if let Some(w) = ticks.windows(2).find(|w| w[1] != w[0] + 1) {
            panic!("TICK_END {} came right after {}", w[1], w[0]);
        }
        assert!(longest < STALL, "the watcher waited {longest:?} for a TICK_END");
        eprintln!("watcher: {} ticks, longest wait {longest:?}", ticks.len());
    }
}

/// The resume token from `c`'s join bundle.
fn token(c: &mut Client) -> u64 {
    u64::from_le_bytes(c.next_of(&[RESUME_TOKEN]).1[..8].try_into().unwrap())
}

/// `c` says BYE; returns her resume token.
fn leave(c: &mut Client) -> u64 {
    let t = token(c);
    let Client { sock, conn, .. } = c;
    conn.bye(|d| {
        let _ = sock.send(d);
    });
    t
}

fn raw() -> UdpSocket {
    let s = UdpSocket::bind("127.0.0.1:0").unwrap();
    s.set_nonblocking(true).unwrap();
    s
}

fn frame(op: u8, payload: &[u8]) -> Vec<u8> {
    [&((payload.len() + 1) as u16).to_le_bytes()[..], &[op], payload].concat()
}

/// A DATA datagram from session `sid` acking `ack`, carrying reliable message `seq` with `body`.
fn data(sid: u32, ack: u32, seq: u32, body: &[u8]) -> Vec<u8> {
    let mut d = Vec::new();
    let at = put_data_header(&mut d, sid, ack, 0, seq + 1, 0, 1);
    put_rel(&mut d, seq, body);
    set_nrel(&mut d, at, 1);
    d
}

/// Opens a session from each (socket, port offset) pair by hand, all at once, resending every 50 ms what is
/// unanswered; stops when every pair is open or none has opened for 500 ms. Returns (pair, session id) in the
/// order the ACCEPTs came. A pair's nonce is its index.
fn open_many(socks: &[UdpSocket], port: u16, pairs: &[(usize, u16)]) -> Vec<(usize, u32)> {
    let (mut cookie, mut open, mut order) = (vec![None; pairs.len()], vec![false; pairs.len()], Vec::new());
    let (mut sent, mut progress, mut b) = (Instant::now() - Duration::from_secs(1), Instant::now(), [0u8; 2048]);
    while order.len() < pairs.len() && progress.elapsed() < Duration::from_millis(500) {
        if sent.elapsed() >= Duration::from_millis(50) {
            sent = Instant::now();
            for (n, &(i, off)) in pairs.iter().enumerate().filter(|&(n, _)| !open[n]) {
                let d = match cookie[n] {
                    None => [&[K_HELLO][..], &(n as u64).to_le_bytes(), &[0; HELLO_MIN - 9]].concat(),
                    Some(c) => [&[K_CONNECT][..], &(n as u64).to_le_bytes(), &u64::to_le_bytes(c)].concat(),
                };
                let _ = socks[i].send_to(&d, ("127.0.0.1", port + off));
            }
        }
        for s in socks {
            while let Ok(len) = s.recv(&mut b) {
                let at = |i: usize| u64::from_le_bytes(b[i..i + 8].try_into().unwrap());
                let n = if len >= 9 { at(1) as usize } else { usize::MAX };
                match (b[0], len) {
                    (K_CHALLENGE, 17) if n < pairs.len() => cookie[n] = Some(at(9)),
                    (K_ACCEPT, 13) if n < pairs.len() && !open[n] => {
                        open[n] = true;
                        order.push((n, u32::from_le_bytes(b[9..13].try_into().unwrap())));
                        progress = Instant::now();
                    }
                    _ => {}
                }
            }
        }
        sleep(Duration::from_millis(1));
    }
    order
}

/// Sends HELLO on session `sid` (again every 100 ms) until the WELCOME comes.
fn welcomed(s: &UdpSocket, port: u16, sid: u32) -> bool {
    let (hello, mut b, end) = (data(sid, 1, 1, &frame(p::C_HELLO, b"\x05rogue")), [0u8; 2048], Instant::now() + WAIT);
    while Instant::now() < end {
        let _ = s.send_to(&hello, ("127.0.0.1", port));
        sleep(Duration::from_millis(100));
        while let Ok(n) = s.recv(&mut b) {
            if parse_data(&b[..n]).is_some_and(|d| d.session == sid && d.rel.iter().any(|&(seq, body)| seq == 1 && body.get(2) == Some(&p::S_WELCOME))) {
                return true;
            }
        }
    }
    false
}

/// 20,000 random datagrams of 0 to 2,048 bytes, round-robin over all 16 ports in bursts of 500 every 25 ms. A
/// quarter start with a handshake or DATA kind byte, and half of the DATA ones carry session `sid`.
fn garbage(s: &UdpSocket, port: u16, rng: &mut SplitMix64, sid: u32) {
    let mut b = [0u8; 2048];
    for i in 0..20_000u32 {
        let n = rng.next_u64() as usize % 2049;
        let mut d: Vec<u8> = (0..n).map(|_| rng.next_u64() as u8).collect();
        if n > 0 && rng.next_u64() % 4 == 0 {
            d[0] = 1 + (rng.next_u64() % 6) as u8;
        }
        if n >= 5 && d[0] == K_DATA && rng.next_u64() % 2 == 0 {
            d[1..5].copy_from_slice(&sid.to_le_bytes());
        }
        let _ = s.send_to(&d, ("127.0.0.1", port + (i % 16) as u16));
        if i % 500 == 499 {
            sleep(Duration::from_millis(25));
            while s.recv(&mut b).is_ok() {}
        }
    }
}

#[test]
fn garbage_at_every_port_before_and_after_a_handshake() {
    let _one = one();
    let srv = Server::start();
    let w = Watcher::join(srv.port);
    let (s, mut rng) = (raw(), SplitMix64(random()));
    garbage(&s, srv.port, &mut rng, 0);
    let sid = open_many(slice::from_ref(&s), srv.port, &[(0, 3)])[0].1;
    assert!(welcomed(&s, srv.port + 3, sid), "no WELCOME after the garbage");
    garbage(&s, srv.port, &mut rng, sid);
    Client::join(srv.port + 6, "after");
    w.finish();
    srv.check();
}

/// 2,000 handshakes from one address (each new one replaces the session before it), then 1,000 from as many
/// source ports that go silent. The last of the first lot plays, newcomers still get in on both workers, and
/// every silent session times out with BYE.
#[test]
fn handshake_floods_from_one_address_and_from_many_ports() {
    let _one = one();
    let srv = Server::start();
    let w = Watcher::join(srv.port);
    let one_addr = raw();
    let opened = open_many(slice::from_ref(&one_addr), srv.port, &[(0, 1); 2000]);
    assert_eq!(opened.len(), 2000);
    assert!(welcomed(&one_addr, srv.port + 1, opened[1999].1), "the newest session from the address can't play");

    let socks: Vec<UdpSocket> = (0..1000).map(|_| raw()).collect();
    let pairs: Vec<(usize, u16)> = (0..1000).map(|i| (i, i as u16 % 16)).collect();
    assert_eq!(open_many(&socks, srv.port, &pairs).len(), 1000);
    Client::join(srv.port, "newcomer");
    Client::join(srv.port + 2, "newcomer");

    let (mut byes, mut b) = (vec![false; 1000], [0u8; 64]);
    wait_until("BYE to every silent session", || {
        for (i, s) in socks.iter().enumerate() {
            while let Ok(n) = s.recv(&mut b) {
                byes[i] |= n == 5 && b[0] == K_BYE;
            }
        }
        byes.iter().all(|&b| b)
    });
    w.finish();
    srv.check();
}

/// A client that completes the handshake and HELLO and then never acks: its 200 TEAM_PICKs a tick (each
/// answered with a 26-byte GAME_HELLO) take the reliable backlog past 256 KiB in about 50 ticks, and the
/// server drops it with BYE and frees its slot.
#[test]
fn a_client_that_never_acks_is_dropped_at_the_backlog_limit() {
    let _one = one();
    let srv = Server::start();
    let w = Watcher::join(srv.port);
    let s = raw();
    let sid = open_many(slice::from_ref(&s), srv.port, &[(0, 1)])[0].1;
    let to = ("127.0.0.1", srv.port + 1);
    s.send_to(&data(sid, 1, 1, &frame(p::C_HELLO, b"\x06zombie")), to).unwrap();
    let picks: Vec<u8> = (0..200u8).flat_map(|i| frame(TEAM_PICK, &[i % 4])).collect();
    let (mut b, mut last, mut seq, end) = ([0u8; 2048], None, 2u32, Instant::now() + WAIT);
    loop {
        assert!(Instant::now() < end, "no BYE after {} batches", seq - 2);
        match s.recv(&mut b) {
            Ok(5) if b[0] == K_BYE && b[1..5] == sid.to_le_bytes() => break,
            Ok(n) => {
                // one batch per server tick, all with ack 1: nothing the server sends is ever acked
                if let Some(d) = parse_data(&b[..n]).filter(|d| d.session == sid && Some(d.tick) != last) {
                    last = Some(d.tick);
                    s.send_to(&data(sid, 1, seq, &picks), to).unwrap();
                    seq += 1;
                }
            }
            Err(_) => sleep(Duration::from_millis(1)),
        }
    }
    let (bye, batches) = (Instant::now(), seq - 2);
    eprintln!("zombie: BYE after {batches} batches");
    assert!((45..100).contains(&batches), "BYE after {batches} batches");
    assert_eq!(srv.players_after(bye + Duration::from_millis(100)), 1, "only the watcher plays");
    w.finish();
    srv.check();
}

/// What `c`'s RESUME with `token` gets back: the frames before the answer to a USE right behind it.
fn resume(c: &mut Client, token: u64) -> Vec<u8> {
    c.conn.queue(&[frame(RESUME, &token.to_le_bytes()), frame(p::C_USE, &0u32.to_le_bytes())].concat());
    let mut ops = Vec::new();
    loop {
        match c.next_of(&[GAME_HELLO, RESUME_TOKEN, p::S_RESULT, p::S_REJECT]).0 {
            p::S_RESULT | p::S_REJECT => return ops,
            op => ops.push(op),
        }
    }
}

/// RESUME before HELLO, with wrong tokens, with her own, with a spent one and after the team-pick window does
/// nothing; a leaver's token and a live player's each work once. The rogue stays connected throughout.
#[test]
fn resume_abuse_keeps_the_client_and_changes_only_what_a_token_allows() {
    let _one = one();
    let srv = Server::start();
    let w = Watcher::join(srv.port);
    let left = leave(&mut Client::join(srv.port + 2, "leaver").0);
    let late = leave(&mut Client::join(srv.port + 4, "late").0);
    let mut h = Client::open(srv.port + 3);
    h.send(RESUME, &left.to_le_bytes());
    h.send(RESUME, &random().to_le_bytes());
    h.hello("rogue");
    let hw = h.welcome(); // asserts nothing came before it
    let own = token(&mut h);
    let (none, used): (&[u8], &[u8]) = (&[], &[GAME_HELLO, RESUME_TOKEN]);
    for (tok, want, what) in [(random(), none, "a wrong token"), (0, none, "token 0"), (own, none, "her own"), (left, used, "a leaver's, unspent before HELLO"), (left, none, "spent"), (w.token, used, "a live player's"), (w.token, none, "spent")] {
        assert_eq!(resume(&mut h, tok), want, "{what}");
    }
    while tick_end(&h.next_of(&[p::S_TICK_END]).1).tick <= hw.tick + 100 {}
    assert_eq!(resume(&mut h, late), none, "after the team-pick window");
    assert!(h.conn.is_open());
    w.finish();
    srv.check();
}

/// Every tick for 100 ticks, 256 frames (MOVE, USE, AIM and PING in turn) keep the client, and each USE gets its
/// answer; then 257 in one tick get BYE.
#[test]
fn moves_uses_aims_and_pings_at_the_flood_cap_keep_the_client_and_one_more_gets_bye() {
    let _one = one();
    let srv = Server::start();
    let w = Watcher::join(srv.port);
    let (mut c, _) = Client::join(srv.port + 1, "flooder");
    let mut seq = 0u32;
    let mut batch = |n: usize| -> Vec<u8> {
        let mut f = Vec::new();
        for i in 0..n {
            seq += 1;
            f.extend(match i % 4 {
                0 => frame(p::C_MOVE, &[seq.to_le_bytes(), 1f32.to_le_bytes(), 0f32.to_le_bytes()].concat()),
                1 => frame(p::C_USE, &seq.to_le_bytes()),
                2 => frame(AIM, &[3, 0, 4, 0]),
                _ => frame(PING, &[2]),
            });
        }
        f
    };
    let mut answers = 0;
    for n in [256; 100].into_iter().chain([257]) {
        // the next batch only once the server acked the last, so no tick reads two (TICK_END can't promise
        // that: a late tick's catch-up runs the next ingest at once)
        wait_until("the server's ack", || {
            c.pump();
            while let Some((op, _)) = c.frame() {
                answers += matches!(op, p::S_RESULT | p::S_REJECT) as u32;
            }
            c.conn.unacked() == 0
        });
        assert!(c.conn.is_open(), "dropped with {answers} answers");
        c.conn.queue(&batch(n));
        c.pump();
    }
    // the last batch's answers may still be on their way
    assert!(answers >= 64 * 99, "{answers} answers to 6,400 USEs");
    wait_until("BYE", || {
        c.pump();
        c.conn.is_closed()
    });
    w.finish();
    srv.check();
}

/// 1,024 sockets on worker 0's 8 ports take the other 8,191 of its 8,192 session entries. A newcomer there gets
/// no ACCEPT while the watcher plays on and the other worker still lets players in; once the silent sessions
/// time out (each with BYE), the newcomer, still retrying, gets in and joins. (A full worker's slots, where
/// HELLO is refused, take 8,192 players and are tested in `tick` and `server`.)
#[test]
fn a_full_worker_turns_newcomers_away_and_its_players_play_on() {
    let _one = one();
    let srv = Server::start();
    let w = Watcher::join(srv.port);
    let socks: Vec<UdpSocket> = (0..1024).map(|_| raw()).collect();
    let pairs: Vec<(usize, u16)> = (0..8192).map(|i| (i / 8, W0[i % 8])).collect();
    let t = Instant::now();
    assert_eq!(open_many(&socks, srv.port, &pairs).len(), 8191);
    eprintln!("8,191 sessions in {:?}", t.elapsed());
    let mut c = Client::new(srv.port + 5);
    let end = Instant::now() + Duration::from_millis(500);
    while Instant::now() < end {
        c.pump();
        assert!(!c.conn.is_open(), "a full worker let a newcomer in");
        sleep(Duration::from_millis(1));
    }
    Client::join(srv.port + 2, "other worker");

    let (mut byes, mut b) = (0, [0u8; 64]);
    wait_until("the silent sessions to time out and the newcomer to get in", || {
        c.pump();
        for s in &socks {
            while let Ok(n) = s.recv(&mut b) {
                byes += (n == 5 && b[0] == K_BYE) as usize;
            }
        }
        byes == 8191 && c.conn.is_open()
    });
    c.hello("newcomer");
    c.welcome();
    w.finish();
    srv.check();
}
