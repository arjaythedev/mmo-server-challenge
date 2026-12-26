//! The client harness the UDP tests share: a `tide::udp::ClientConn` on its own loopback socket, reading frames.
#![allow(dead_code)] // each test crate uses its own part

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::UdpSocket;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::OnceLock;
use std::thread::sleep;
use std::time::{Duration, Instant};
use tide::proto::{self as p, Rd};
use tide::udp::{parse_data, ClientConn, HELLO_MIN, K_CHALLENGE, K_HELLO};

pub const WAIT: Duration = Duration::from_secs(20);

pub fn random() -> u64 {
    RandomState::new().build_hasher().finish()
}

/// Distinct 16-port blocks for the servers of this process, from a random start above 20000.
pub fn next_base() -> u16 {
    static START: OnceLock<u32> = OnceLock::new();
    static K: AtomicU32 = AtomicU32::new(0);
    let s = *START.get_or_init(|| random() as u32 % 40_000);
    (20_000 + (s + K.fetch_add(16, Ordering::Relaxed)) % 40_000) as u16
}

/// Answers a HELLO with a CHALLENGE on `port` while `alive` (the server is still running).
pub fn ready(port: u16, mut alive: impl FnMut() -> bool) -> bool {
    let s = UdpSocket::bind("127.0.0.1:0").unwrap();
    s.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
    let mut hello = [0u8; HELLO_MIN];
    hello[0] = K_HELLO;
    let end = Instant::now() + WAIT;
    while Instant::now() < end && alive() {
        let _ = s.send_to(&hello, ("127.0.0.1", port));
        let mut b = [0u8; 64];
        if let Ok((17, _)) = s.recv_from(&mut b) {
            return b[0] == K_CHALLENGE && alive();
        }
    }
    false
}

pub fn wait_until(what: &str, mut f: impl FnMut() -> bool) {
    let end = Instant::now() + WAIT;
    while !f() {
        assert!(Instant::now() < end, "timed out waiting for {what}");
        sleep(Duration::from_millis(1));
    }
}

pub struct Client {
    pub sock: UdpSocket,
    pub conn: ClientConn,
    pub stream: Vec<u8>,
    pub at: usize,
    /// Every reliable message received, (seq, body), resends included.
    pub rel: Vec<(u32, Vec<u8>)>,
}

pub struct Welcome {
    pub id: u32,
    pub tick: u32,
    pub x: f32,
    pub y: f32,
    pub name: String,
}

pub struct TickEnd {
    pub tick: u32,
    pub seq: u32,
    pub x: f32,
    pub y: f32,
    pub flags: u8,
    pub layer: u8,
}

pub fn tick_end(b: &[u8]) -> TickEnd {
    let mut r = Rd::new(b);
    let t = TickEnd { tick: r.u32().unwrap(), seq: r.u32().unwrap(), x: r.f32().unwrap(), y: r.f32().unwrap(), flags: r.u8().unwrap(), layer: r.u8().unwrap() };
    assert!(r.done(), "TICK_END length");
    t
}

impl Client {
    /// Socket and connection; the handshake runs as `pump` is called.
    pub fn new(port: u16) -> Client {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        sock.connect(("127.0.0.1", port)).unwrap();
        sock.set_nonblocking(true).unwrap();
        Client { sock, conn: ClientConn::new(random()), stream: Vec::new(), at: 0, rel: Vec::new() }
    }

    pub fn open(port: u16) -> Client {
        let mut c = Client::new(port);
        wait_until("handshake", || {
            c.pump();
            c.conn.is_open()
        });
        c
    }

    pub fn pump(&mut self) {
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

    pub fn send(&mut self, op: u8, payload: &[u8]) {
        let mut f = ((payload.len() + 1) as u16).to_le_bytes().to_vec();
        f.push(op);
        f.extend_from_slice(payload);
        self.conn.queue(&f);
        self.pump();
    }

    pub fn hello(&mut self, name: &str) {
        self.send(p::C_HELLO, &[&[name.len() as u8], name.as_bytes()].concat());
    }

    pub fn send_move(&mut self, seq: u32, dx: f32, dy: f32) {
        self.send(p::C_MOVE, &[seq.to_le_bytes(), dx.to_le_bytes(), dy.to_le_bytes()].concat());
    }

    /// Next whole frame already released by the connection.
    pub fn frame(&mut self) -> Option<(u8, Vec<u8>)> {
        let s = &self.stream[self.at..];
        if s.len() < 2 {
            return None;
        }
        let len = u16::from_le_bytes([s[0], s[1]]) as usize;
        let f = (s[2], s[3..2 + len].to_vec());
        self.at += 2 + len;
        Some(f)
    }

    pub fn next(&mut self) -> (u8, Vec<u8>) {
        let mut got = None;
        wait_until("a frame", || {
            self.pump();
            got = self.frame();
            got.is_some()
        });
        got.unwrap()
    }

    /// Next frame with opcode in `ops`, skipping the rest.
    pub fn next_of(&mut self, ops: &[u8]) -> (u8, Vec<u8>) {
        loop {
            let f = self.next();
            if ops.contains(&f.0) {
                return f;
            }
        }
    }

    pub fn welcome(&mut self) -> Welcome {
        let (op, b) = self.next();
        assert_eq!(op, p::S_WELCOME, "first frame must be WELCOME");
        let mut r = Rd::new(&b);
        let w = Welcome { id: r.u32().unwrap(), tick: r.u32().unwrap(), x: r.f32().unwrap(), y: r.f32().unwrap(), name: r.str().unwrap().to_string() };
        assert!(r.done());
        w
    }

    pub fn join(port: u16, name: &str) -> (Client, Welcome) {
        let mut c = Client::open(port);
        c.hello(name);
        let w = c.welcome();
        (c, w)
    }
}
