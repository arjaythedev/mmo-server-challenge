//! Deterministic fuzzing of every byte the server reads from a client: random and mutated frames through
//! `wire::parse_frames`, and random and mutated datagrams through `Net::on_dgram` (handshake, `parse_data`,
//! the reliable lane, frame parsing) and on through phase 2. Properties: nothing panics, allocation stays a
//! small multiple of the input, a malformed core frame drops the session, an unknown or malformed extension
//! frame is ignored, valid frames decode to what was encoded, and movement stays the core rule.
//! The long run (about 1,000,000 inputs of each kind): `cargo test --release -- --ignored fuzz_a_million`.

use crate::bench::tests::allocated;
use crate::game::TEAMS;
use crate::handshake::Cookies;
use crate::players::Players;
use crate::server::{Msg, Net, Session, St, IN_MAX};
use crate::stats::Stats;
use crate::tick::{apply, Game};
use crate::wire::{parse_frames, ClientMsg};
use std::net::{SocketAddr, UdpSocket};
use tide::core::{step_pos, step_terrain, unit_dir};
use tide::map::TerrainMap;
use tide::rng::SplitMix64;
use tide::udp::{parse_data, put_data_header, put_rel, set_nrel, DATA_HDR, HELLO_MIN, K_BYE, K_CONNECT, K_HELLO};

/// Bytes `f` asks the allocator for.
fn alloc_of<T>(f: impl FnOnce() -> T) -> (T, usize) {
    let a = allocated();
    let r = f();
    (r, allocated() - a)
}

/// The frames of a reliable message body (opcode and payload each) if docs/PROTOCOL.md calls it well formed:
/// every length nonzero and inside the body, every core opcode one a client sends, with its exact payload.
fn spec(b: &[u8]) -> Option<Vec<&[u8]>> {
    let (mut v, mut at) = (Vec::new(), 0);
    while at < b.len() {
        let len = u16::from_le_bytes([b[at], *b.get(at + 1)?]) as usize;
        let f = b.get(at + 2..at + 2 + len).filter(|f| !f.is_empty())?;
        let p = &f[1..];
        let ok = match f[0] {
            0x01 => p.first().is_some_and(|&n| p.len() == 1 + n as usize),
            0x02 => p.len() == 12,
            0x03 => p.len() == 4,
            0x04 => p.len() == 5,
            op => op >= 0xA0,
        };
        if !ok {
            return None;
        }
        v.push(f);
        at += 2 + len;
    }
    Some(v)
}

/// Our client extensions at the payload size the README gives them; any other 0xA0+ frame is ignored.
fn ext_ok(f: &[u8]) -> bool {
    matches!((f[0], f.len() - 1), (0xB2, 4) | (0xB3, 1) | (0xB4, 0) | (0xB5, 8) | (0xB6, 1))
}

/// A decoded message back to its frame's opcode and payload; None for an ignored extension.
fn enc(m: &ClientMsg) -> Option<Vec<u8>> {
    let mut v = Vec::new();
    match *m {
        ClientMsg::Hello(n) => v.extend([&[1, n.len() as u8], n].concat()),
        ClientMsg::Move { seq, dx, dy } => v.extend([&[2][..], &seq.to_le_bytes(), &dx.to_le_bytes(), &dy.to_le_bytes()].concat()),
        ClientMsg::Use { seq } => v.extend([&[3][..], &seq.to_le_bytes()].concat()),
        ClientMsg::Layer { seq, layer } => v.extend([&[4][..], &seq.to_le_bytes(), &[layer]].concat()),
        ClientMsg::Aim { dx, dy } => v.extend([&[0xB2][..], &dx.to_le_bytes(), &dy.to_le_bytes()].concat()),
        ClientMsg::TeamPick(t) => v.extend([0xB3, t]),
        ClientMsg::Crown => v.push(0xB4),
        ClientMsg::Resume(t) => v.extend([&[0xB5][..], &t.to_le_bytes()].concat()),
        ClientMsg::Ping(k) => v.extend([0xB6, k]),
        ClientMsg::IgnoredExt => return None,
    }
    Some(v)
}

/// Checks `parse_frames` on `b` against `spec`; returns the frames delivered.
fn check_frames(b: &[u8]) -> usize {
    let mut got = Vec::with_capacity(b.len() / 3 + 1); // a frame takes at least 3 bytes, so no growth inside
    let (r, used) = alloc_of(|| parse_frames(b, |m| got.push(m)));
    assert_eq!(used, 0, "parse_frames allocated: {b:?}");
    let Some(frames) = spec(b) else {
        assert!(r.is_err() && got.is_empty(), "a malformed core frame must drop the session and deliver nothing: {b:?}");
        return 0;
    };
    assert!(r.is_ok() && got.len() == frames.len(), "{b:?}");
    for (m, f) in got.iter().zip(&frames) {
        match enc(m) {
            Some(e) => assert_eq!(&e[..], *f, "decoded value differs from its bytes"),
            None => assert!(f[0] >= 0xA0 && !ext_ok(f), "a valid frame was ignored: {f:?}"),
        }
    }
    got.len()
}

const SPECIAL: [f32; 15] = [
    f32::NAN,
    -f32::NAN,
    f32::from_bits(0x7FC0_1234), // a NaN with a payload
    f32::from_bits(0xFF80_0001), // a signalling NaN
    f32::INFINITY,
    f32::NEG_INFINITY,
    0.0,
    -0.0,
    f32::from_bits(1), // the smallest subnormal
    f32::from_bits(0x007F_FFFF), // the largest subnormal
    f32::MIN_POSITIVE,
    f32::MAX,
    f32::MIN,
    1e-6,
    1.0,
];

/// Random inputs; one in `.1` of the chances to break something (a core opcode with a random payload, a
/// mutation, noise, a reordering) is taken.
struct Gen(SplitMix64, usize);

impl Gen {
    fn n(&mut self, k: usize) -> usize {
        self.0.below(k as u32) as usize
    }

    fn one_in(&mut self, k: usize) -> bool {
        self.n(k) == 0
    }

    /// Fewer than `max` random bytes.
    fn bytes(&mut self, max: usize) -> Vec<u8> {
        (0..self.n(max)).map(|_| self.0.next_u64() as u8).collect()
    }

    fn f32(&mut self) -> f32 {
        match self.n(4) {
            0 => SPECIAL[self.n(SPECIAL.len())],
            1 => f32::from_bits(self.0.next_u64() as u32),
            _ => (self.0.f64() * 2.0 - 1.0) as f32,
        }
    }

    /// A small number most of the time, any value sometimes.
    fn u32(&mut self) -> u32 {
        if self.one_in(4) {
            self.0.next_u64() as u32
        } else {
            self.n(8) as u32
        }
    }

    /// A valid client message of any kind, out-of-range values included; None for an unknown opcode.
    fn msg<'a>(&mut self, name: &'a [u8]) -> Option<ClientMsg<'a>> {
        Some(match self.n(11) {
            0 => ClientMsg::Hello(name),
            1 | 2 => ClientMsg::Move { seq: self.u32(), dx: self.f32(), dy: self.f32() },
            3 => ClientMsg::Use { seq: self.u32() },
            4 => ClientMsg::Layer { seq: self.u32(), layer: self.u32() as u8 },
            5 => ClientMsg::Aim { dx: self.0.next_u64() as i16, dy: self.0.next_u64() as i16 },
            6 => ClientMsg::TeamPick(self.u32() as u8),
            7 => ClientMsg::Crown,
            8 => ClientMsg::Resume(self.0.next_u64()),
            9 => ClientMsg::Ping(self.u32() as u8),
            _ => return None,
        })
    }

    /// One frame with its length prefix: a valid client message, or an unknown opcode (now and then a
    /// core one) with a random payload.
    fn frame(&mut self) -> Vec<u8> {
        let name = self.bytes(24);
        let f = match self.msg(&name) {
            Some(m) => enc(&m).unwrap(),
            None => {
                let op = if self.one_in(self.1) { self.n(0xA0) } else { 0xA0 + self.n(0x60) } as u8;
                [&[op][..], &self.bytes(12)].concat()
            }
        };
        [&(f.len() as u16).to_le_bytes()[..], &f].concat()
    }

    /// A reliable message body: whole frames, a flood of tiny ones now and then, and sometimes one mutation.
    fn body(&mut self) -> Vec<u8> {
        let mut b = Vec::new();
        if self.one_in(10 * self.1) {
            let op = [0xB4, 0xA9, 0x03][self.n(3)];
            let f: &[u8] = if op == 0x03 { &[5, 0, 3, 1, 0, 0, 0] } else { &[1, 0, op] };
            b = f.repeat(100 + self.n(200));
        } else {
            for _ in 0..self.n(8) {
                b.extend(self.frame());
            }
        }
        if self.one_in(self.1) {
            self.mutate(&mut b, 0);
        }
        b
    }

    /// One mutation of `v`; `lens` is where a u16 length field may sit (frame bodies start one at 0).
    fn mutate(&mut self, v: &mut Vec<u8>, lens: usize) {
        let at = |g: &mut Self, v: &Vec<u8>| g.n(v.len().max(1));
        match self.n(7) {
            0 if !v.is_empty() => {
                let i = at(self, v);
                v[i] = self.0.next_u64() as u8;
            }
            1 if !v.is_empty() => {
                let i = at(self, v);
                v[i] ^= 1 << self.n(8);
            }
            2 => v.truncate(at(self, v)),
            3 => v.extend(self.bytes(9)),
            4 => {
                let i = at(self, v);
                v.splice(i..i, [0, 0]); // a zero-length frame, often inside another
            }
            5 if v.len() >= lens + 2 => {
                let len = (v.len() - lens + self.n(70_000)).min(u16::MAX as usize) as u16; // past the end
                v[lens..lens + 2].copy_from_slice(&len.to_le_bytes());
            }
            _ => {
                let i = at(self, v);
                v.truncate(i);
                v.extend(self.bytes(6));
            }
        }
    }
}

#[test]
fn valid_frames_decode_to_what_was_encoded() {
    let mut g = Gen(SplitMix64(1), 4);
    for _ in 0..20_000 {
        let name = g.bytes(256);
        let Some(m) = g.msg(&name) else { continue };
        let e = enc(&m).unwrap();
        let mut got = Vec::new();
        parse_frames(&[&(e.len() as u16).to_le_bytes()[..], &e].concat(), |m| got.push(enc(&m))).unwrap();
        assert_eq!(got, [Some(e)]);
    }
}

#[test]
fn every_malformed_core_frame_drops_and_every_bad_extension_is_ignored() {
    // each core opcode at every payload size up to 20, alone and after a valid frame
    for op in 0..=255u8 {
        for n in 0..20 {
            let mut f = [&((n + 1) as u16).to_le_bytes()[..], &[op], &vec![1; n]].concat();
            check_frames(&f);
            f.splice(0..0, [1, 0, 0xB4]);
            check_frames(&f);
        }
    }
    let move_ = |dx: f32, dy: f32| [&[13, 0, 2, 9, 0, 0, 0][..], &dx.to_le_bytes(), &dy.to_le_bytes()].concat();
    for (a, b) in SPECIAL.iter().flat_map(|&a| SPECIAL.map(|b| (a, b))) {
        assert_eq!(check_frames(&move_(a, b)), 1, "MOVE with any floats is a valid frame");
    }
}

/// A worker with one socket and a game on the real terrain map, driven a tick at a time by one client.
struct Rig {
    net: Net,
    sess: Vec<Session>,
    peer: UdpSocket,
    addr: SocketAddr,
    cookies: Cookies,
    game: Game,
    map: TerrainMap,
    stats: Stats,
    tick: u32,
    /// The client's nonce for its next CONNECT.
    nonce: u64,
    /// Nothing may sit in the session's held reliable messages (only in-order seqs since it opened).
    clean: bool,
    /// The client's movement direction as the core rule normalizes its last MOVE since joining.
    dir: (f32, f32),
    /// Bytes in and bytes allocated by `on_dgram` since the session opened.
    fed: usize,
    used: usize,
    /// A datagram went in this tick, so the session's per-tick counters may not start at 0.
    busy: bool,
    /// The map cells that allow layer 1 (rooftops).
    roofs: Vec<usize>,
}

const MAP: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../terrain.txt");

impl Rig {
    fn new() -> Self {
        let peer = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = peer.local_addr().unwrap();
        let map = TerrainMap::load(MAP).unwrap();
        let game = Game::new(Players::new(1), 42, 7, map.clone());
        let net = Net::new(vec![UdpSocket::bind("127.0.0.1:0").unwrap()]);
        peer.set_nonblocking(true).unwrap();
        let roofs = (0..map.cells.len()).filter(|&c| map.mask(c) & 2 != 0).collect();
        Rig { net, sess: Vec::new(), peer, addr, cookies: Cookies::new(), game, map, stats: Stats::default(), tick: 0, nonce: 1, clean: true, dir: (0.0, 0.0), fed: 0, used: 0, busy: false, roofs }
    }

    fn open(&self) -> Option<usize> {
        self.sess.iter().position(|s| s.st == St::Open)
    }

    fn feed(&mut self, d: &[u8]) {
        let epoch = (self.tick / 200) as u64;
        let before = self.open();
        let ((), used) = alloc_of(|| self.net.on_dgram(&mut self.sess, 0, self.addr, d, self.tick, epoch, &self.cookies));
        if self.open() != before {
            (self.clean, self.fed, self.used) = (true, 0, 0);
        }
        self.fed += d.len();
        self.used += used;
        self.busy = true;
        assert!(self.used <= 64 * self.fed + 16_384, "{} bytes allocated for {} bytes in, last {d:?}", self.used, self.fed);
    }

    /// A random datagram from the client: noise, any handshake kind, or DATA with message bodies from `body`.
    /// Each new session gets its own rate of breakage, so some live long enough to play.
    fn datagram(&mut self, g: &mut Gen) {
        let open = self.open();
        let pick = if open.is_none() && g.one_in(2) { 1 } else if g.one_in(g.1) { g.n(5) } else { 5 };
        match pick {
            0 => {
                let d = g.bytes(2100);
                self.feed(&d);
            }
            1 | 2 => {
                // a CONNECT with a good cookie (sometimes a repeat, as if our ACCEPT were lost), or a bad one
                if !g.one_in(4) {
                    self.nonce += 1;
                }
                let epoch = (self.tick / 200) as u64;
                let cookie = self.cookies.make(self.addr, self.nonce, epoch) ^ g.one_in(8) as u64;
                let mut d = [&[K_CONNECT][..], &self.nonce.to_le_bytes(), &cookie.to_le_bytes()].concat();
                if g.one_in(8) {
                    g.mutate(&mut d, 0);
                }
                self.feed(&d);
            }
            3 => {
                let mut d = [K_HELLO].repeat(HELLO_MIN);
                g.mutate(&mut d, 0);
                self.feed(&d);
            }
            4 => {
                let sid = open.map_or(0, |i| self.sess[i].sid) ^ g.one_in(2) as u32;
                let mut d = [&[K_BYE][..], &sid.to_le_bytes()].concat();
                if g.one_in(4) {
                    g.mutate(&mut d, 0);
                }
                self.feed(&d);
            }
            _ => self.data(g, open),
        }
        if self.open() != open {
            g.1 = [3, 30, 300][g.n(3)];
        }
    }

    fn data(&mut self, g: &mut Gen, open: Option<usize>) {
        let (sid, expect) = open.map_or((0, 1), |i| (self.sess[i].sid, self.sess[i].inp.ack()));
        let sid = if g.one_in(4 * g.1) { g.0.next_u64() as u32 } else { sid };
        let in_order = !g.one_in(g.1);
        let bodies: Vec<Vec<u8>> = (0..g.n(5)).map(|_| g.body()).collect();
        let mut d = Vec::new();
        let at = put_data_header(&mut d, sid, g.u32(), g.u32(), g.u32(), g.n(256) as u8, g.n(256) as u8);
        for (i, b) in bodies.iter().enumerate() {
            let seq = if in_order { expect.wrapping_add(i as u32) } else { expect.wrapping_add(g.n(70) as u32).wrapping_sub(3) };
            put_rel(&mut d, seq, b);
        }
        set_nrel(&mut d, at, bodies.len() as u16);
        if g.one_in(4) {
            d.extend(g.bytes(24)); // an unreliable tail, which the server never reads
        }
        let mutated = g.one_in(g.1);
        if mutated {
            // the length field it may point past the end is nrel (a huge count) or the first message's
            let lens = if g.one_in(2) { at } else { DATA_HDR + 4 };
            g.mutate(&mut d, lens);
        }
        // the exact outcome is known for a clean session's first datagram this tick, in order and unmutated
        let exact = !self.busy && self.clean && in_order && !mutated && open.is_some_and(|i| self.sess[i].sid == sid);
        self.clean &= !(open.is_some() && (mutated || !in_order));
        let before = open.map_or(0, |i| self.sess[i].inbox.len());
        self.feed(&d);
        if exact {
            let i = open.unwrap();
            let frames: Option<Vec<Vec<&[u8]>>> = bodies.iter().map(|b| spec(b)).collect();
            let s = &self.sess[i];
            match frames {
                Some(fs) if fs.iter().map(Vec::len).sum::<usize>() <= IN_MAX as usize => {
                    let kept = fs.iter().flatten().filter(|f| f[0] < 0xA0 || ext_ok(f)).count();
                    assert!(s.st == St::Open && s.inbox.len() == before + kept, "{d:?}");
                }
                _ => assert!(s.st == St::Closing && s.inbox.is_empty(), "a malformed core frame or a flood must drop the session: {d:?}"),
            }
        }
    }

    /// Phase 2 for this tick, checking the client's player moved by the core rule from its last MOVE. A
    /// player who joined is put on a rooftop, a world edge or anywhere, as a test may.
    fn phase2(&mut self, g: &mut Gen) {
        let i = self.open();
        let slot = i.and_then(|i| self.sess[i].slot);
        let mut stop = false;
        if let Some(i) = i {
            let mut has = slot.is_some();
            for m in &self.sess[i].inbox {
                match *m {
                    Msg::Hello(_) if !has => (has, self.dir) = (true, (0.0, 0.0)),
                    Msg::Move(_, dx, dy) if has => (self.dir, stop) = (unit_dir(dx, dy), !dx.is_finite() || !dy.is_finite()),
                    _ => {}
                }
            }
        }
        let p = &self.game.players;
        let from = slot.map(|s| (p.x[s], p.y[s], p.id[s]));
        apply(&mut self.game, &mut [&mut self.sess], self.tick, &self.stats);
        let p = &mut self.game.players;
        if let (None, Some(s)) = (slot, i.and_then(|i| self.sess[i].slot)) {
            let (u, v) = (g.0.f64() as f32, g.0.f64() as f32);
            (p.x[s], p.y[s]) = match g.n(4) {
                0 => {
                    let (x, y) = self.map.centre(self.roofs[g.n(self.roofs.len())]);
                    (x + 25.0 * u - 12.5, y + 25.0 * v - 12.5)
                }
                1 => (10_000.0 * g.n(2) as f32, 10_000.0 * u),
                2 => (10_000.0 * u, 10_000.0 * g.n(2) as f32),
                _ => (10_000.0 * u, 10_000.0 * v),
            };
        }
        if let (Some(s), Some((x, y, id))) = (slot, from) {
            if i.and_then(|i| self.sess[i].slot) == Some(s) && p.id[s] == id {
                let (l, (ux, uy)) = (p.layer[s], self.dir);
                assert_eq!((p.ux[s], p.uy[s]), (ux, uy), "the direction is the last MOVE's, normalized");
                let want = if l == 0 { step_pos(x, y, ux, uy) } else { step_terrain(&self.map, x, y, ux, uy, l) };
                assert_eq!((p.x[s], p.y[s]), want, "tick {}: from ({x}, {y}) on layer {l} along ({ux}, {uy})", self.tick);
                let d = (p.x[s] - x).hypot(p.y[s] - y);
                let edge = [p.x[s], p.y[s]].iter().any(|&c| c == 0.0 || c == 10_000.0);
                assert!(!stop || d == 0.0, "a non-finite MOVE means stop");
                assert!(l != 0 || (ux, uy) == (0.0, 0.0) || edge || (d - 5.0).abs() < 0.01, "5 units a tick, moved {d}");
                assert!((p.team[s] as usize) < TEAMS && p.layer[s] < 4);
            }
        }
        self.tick += 1;
        self.busy = false;
        // the peer's buffer would fill with our CHALLENGEs, ACCEPTs and BYEs
        let mut b = [0u8; 64];
        while self.peer.recv(&mut b).is_ok() {}
    }
}

/// `dgrams` random datagrams, a few per tick with phase 2 after each tick, then `frames` random and
/// mutated message bodies straight into `parse_frames`.
fn fuzz(seed: u64, dgrams: usize, frames: usize) {
    let mut g = Gen(SplitMix64(seed), 3);
    let mut r = Rig::new();
    let mut n = 0;
    while n < dgrams {
        for _ in 0..1 + g.n(4) {
            r.datagram(&mut g);
            n += 1;
        }
        r.phase2(&mut g);
    }
    g.1 = 4;
    for _ in 0..frames {
        let b = if g.one_in(4) { g.bytes(2100) } else { g.body() };
        check_frames(&b);
    }
}

#[test]
fn fuzz_client_input() {
    fuzz(7, 3_000, 40_000);
}

#[test]
#[ignore = "about 1,000,000 inputs of each kind; run once with --release"]
fn fuzz_a_million_inputs() {
    fuzz(0x5EED, 1_000_000, 1_000_000);
}

#[test]
fn huge_nrel_allocates_for_the_bytes_present() {
    let mut d = Vec::new();
    let at = put_data_header(&mut d, 0, 0, 0, 0, 0, 1);
    set_nrel(&mut d, at, u16::MAX);
    assert_eq!(d.len(), DATA_HDR);
    let (r, used) = alloc_of(|| parse_data(&d).is_none());
    assert!(r && used < 256, "a 21-byte DATA asked for {used} bytes");
}
