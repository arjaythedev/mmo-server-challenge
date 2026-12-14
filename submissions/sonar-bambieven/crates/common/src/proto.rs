//! Wire protocol, little-endian. Every packet (frame):
//! `u16 len` (bytes after this field) + `u8 opcode` + payload.
//! Strings are `u8 len` + UTF-8.
//!
//! Opcodes below 0xA0 are the core contract every entry speaks
//! (docs/CORE.md). 0xA0..=0xFF are game extensions (Sonar's own messages).

pub const MAX_PACKET: usize = 65535;

// Core, client -> server
pub const C_HELLO: u8 = 0x01;
pub const C_MOVE: u8 = 0x02;
pub const C_USE: u8 = 0x03;
/// `u32 seq, u8 layer`: switch to a terrain layer the current cell allows.
pub const C_LAYER: u8 = 0x04;

// Core, server -> client
pub const S_WELCOME: u8 = 0x81;
pub const S_STATE: u8 = 0x82;
pub const S_LEAVE: u8 = 0x83;
pub const S_INFO: u8 = 0x84;
pub const S_RESULT: u8 = 0x85;
pub const S_HOTSPOT: u8 = 0x86;
pub const S_TICK_END: u8 = 0x87;
pub const S_REJECT: u8 = 0x88;

/// Opcodes 0xA0..=0xFF (both directions) are reserved for extensions.
pub const EXT_FIRST: u8 = 0xA0;

/// Core STATE record: `u32 id, f32 x, f32 y, u8 flags`.
pub const STATE_RECORD: usize = 13;
/// Records per STATE packet so it stays under the 64 KB limit.
pub const STATE_MAX_RECORDS: usize = 4000;
pub const LEAVE_MAX_IDS: usize = 16000;

// REJECT reasons (15, 16, 17 are core; 1 is ours)
pub const R_TOO_SOON: u8 = 15; // core: USE before its cooldown
pub const R_LAYER: u8 = 16; // core: LAYER not allowed in the current cell (or >= 4)
pub const R_LAYER_LOCKED: u8 = 17; // core: LAYER to a locked layer this player hasn't unlocked
pub const R_BAD_STATE: u8 = 1; // not allowed right now (e.g. a second HELLO)
// Sonar's own REJECT reasons (docs/mmo-protocol.md section 4)
pub const R_COOLDOWN: u8 = 32; // ping charge or reload not ready
pub const R_PHANTOM: u8 = 33; // phase-out: no ping, no fire
pub const R_BUSY: u8 = 34; // a global per-tick budget is full: try again
pub const R_BAD_INPUT: u8 = 35; // malformed extension frame
pub const R_NOT_ALLOWED: u8 = 36; // progression: no class, no points, wrong level, capped, nothing to do

// Sonar extension opcodes (docs/mmo-protocol.md). Client -> server:
pub const X_PING: u8 = 0xA1; // u32 seq
pub const X_FIRE: u8 = 0xA2; // u32 seq, u16 aim
pub const X_STAT: u8 = 0xA3; // u8 stat
pub const X_PICK: u8 = 0xA4; // u8 tier, u8 choice
pub const X_ABILITY: u8 = 0xA5; // u32 seq
pub const X_SECONDARY: u8 = 0xA6; // u32 seq, u16 aim
pub const X_STEER: u8 = 0xA7; // f32 x, f32 y
// Server -> client, progression (R unless noted):
pub const X_PROGRESS: u8 = 0xB0;
pub const X_KIT: u8 = 0xB1;
pub const X_OWN_OBJ: u8 = 0xB2;
pub const X_DECOY: u8 = 0xB3; // U
pub const X_MARK: u8 = 0xB4; // U
pub const X_GUIDED: u8 = 0xB5; // U
pub const X_BLAST: u8 = 0xB6; // U
/// U, pinger only: live position of a player it echoed, for `echo_track_ticks`
pub const X_ECHO_TRACK: u8 = 0xB7;
pub const X_TORPEDOES: u8 = 0xB8; // U, enemy torpedoes inside the viewer's floodlight
pub const X_MINE: u8 = 0xB9; // U, an enemy mine inside the viewer's floodlight (4 Hz, playtest-round-11)
// Server -> client, reliable lane:
pub const X_GAME_INFO: u8 = 0xA0;
pub const X_VITALS: u8 = 0xA1;
pub const X_DIED: u8 = 0xA7;
pub const X_XP: u8 = 0xA8;
pub const X_LEADERBOARD: u8 = 0xA9;
pub const X_RANK: u8 = 0xAA;
pub const X_KILL_FEED: u8 = 0xAB;
// Server -> client, unreliable lane (after STATE, before TICK_END):
pub const X_WAVE: u8 = 0xA2;
pub const X_ECHO: u8 = 0xA3;
pub const X_NOISE: u8 = 0xA4;
pub const X_SHOT: u8 = 0xA5;
pub const X_SHOT_END: u8 = 0xA6;
/// U, bystander only: a sonar wave's front reached you (docs 5.7)
pub const X_PING_PASS: u8 = 0xAF;
// Leviathan (docs/mmo-protocol.md 5.6)
pub const X_LEVIATHAN: u8 = 0xAC; // U, every tick, to players in view
pub const X_LEV_HIT: u8 = 0xAD; // U, shooter only
pub const X_LEV_EVENT: u8 = 0xAE; // R, broadcast
/// KILLER_ID in DIED for the Leviathan
pub const LEV_ID: u32 = 0xFFFF_FFFF;
/// GAME_INFO `proto` byte.
pub const GAME_PROTO: u8 = 1;
/// STATE / TICK_END flags
pub const F_PHANTOM: u8 = 1;
pub const F_PROTECTED: u8 = 2;

// ---------------------------------------------------------------- writing

/// Begin a packet; returns its start index for `end`.
#[inline]
pub fn begin(buf: &mut Vec<u8>, op: u8) -> usize {
    let at = buf.len();
    buf.extend_from_slice(&[0, 0, op]);
    at
}

/// Patch the length of a packet started at `at`.
#[inline]
pub fn end(buf: &mut [u8], at: usize) {
    let len = buf.len() - at - 2;
    debug_assert!(len <= MAX_PACKET);
    buf[at..at + 2].copy_from_slice(&(len as u16).to_le_bytes());
}

pub trait Put {
    fn u8(&mut self, v: u8) -> &mut Self;
    fn i8(&mut self, v: i8) -> &mut Self;
    fn u16(&mut self, v: u16) -> &mut Self;
    fn u32(&mut self, v: u32) -> &mut Self;
    fn u64(&mut self, v: u64) -> &mut Self;
    fn f32(&mut self, v: f32) -> &mut Self;
    fn f64(&mut self, v: f64) -> &mut Self;
    fn str(&mut self, s: &str) -> &mut Self;
}

impl Put for Vec<u8> {
    #[inline]
    fn u8(&mut self, v: u8) -> &mut Self {
        self.push(v);
        self
    }
    #[inline]
    fn i8(&mut self, v: i8) -> &mut Self {
        self.push(v as u8);
        self
    }
    #[inline]
    fn u16(&mut self, v: u16) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    #[inline]
    fn u32(&mut self, v: u32) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    #[inline]
    fn u64(&mut self, v: u64) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    #[inline]
    fn f32(&mut self, v: f32) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    #[inline]
    fn f64(&mut self, v: f64) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    #[inline]
    fn str(&mut self, s: &str) -> &mut Self {
        let b = s.as_bytes();
        let n = b.len().min(255);
        self.push(n as u8);
        self.extend_from_slice(&b[..n]);
        self
    }
}

// ---------------------------------------------------------------- reading

pub struct Rd<'a> {
    pub b: &'a [u8],
    pub p: usize,
}

impl<'a> Rd<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        Rd { b, p: 0 }
    }
    #[inline]
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        if self.p + n > self.b.len() {
            return None;
        }
        let s = &self.b[self.p..self.p + n];
        self.p += n;
        Some(s)
    }
    #[inline]
    pub fn u8(&mut self) -> Option<u8> {
        self.take(1).map(|s| s[0])
    }
    #[inline]
    pub fn i8(&mut self) -> Option<i8> {
        self.take(1).map(|s| s[0] as i8)
    }
    #[inline]
    pub fn u16(&mut self) -> Option<u16> {
        self.take(2).map(|s| u16::from_le_bytes([s[0], s[1]]))
    }
    #[inline]
    pub fn u32(&mut self) -> Option<u32> {
        self.take(4).map(|s| u32::from_le_bytes(s.try_into().unwrap()))
    }
    #[inline]
    pub fn u64(&mut self) -> Option<u64> {
        self.take(8).map(|s| u64::from_le_bytes(s.try_into().unwrap()))
    }
    #[inline]
    pub fn f32(&mut self) -> Option<f32> {
        self.take(4).map(|s| f32::from_le_bytes(s.try_into().unwrap()))
    }
    #[inline]
    pub fn f64(&mut self) -> Option<f64> {
        self.take(8).map(|s| f64::from_le_bytes(s.try_into().unwrap()))
    }
    pub fn str(&mut self) -> Option<&'a str> {
        let n = self.u8()? as usize;
        std::str::from_utf8(self.take(n)?).ok()
    }
    pub fn rest(&self) -> &'a [u8] {
        &self.b[self.p..]
    }
    pub fn done(&self) -> bool {
        self.p == self.b.len()
    }
}

/// Split complete frames off the front of `buf`. Calls `f(opcode, payload)`
/// for each; returns bytes consumed. Err on a zero-length frame.
pub fn for_each_frame(buf: &[u8], mut f: impl FnMut(u8, &[u8]) -> bool) -> Result<usize, ()> {
    let mut p = 0;
    while buf.len() - p >= 2 {
        let len = u16::from_le_bytes([buf[p], buf[p + 1]]) as usize;
        if len == 0 {
            return Err(());
        }
        if buf.len() - p - 2 < len {
            break;
        }
        let op = buf[p + 2];
        if !f(op, &buf[p + 3..p + 2 + len]) {
            return Err(());
        }
        p += 2 + len;
    }
    Ok(p)
}

// ---------------------------------------------------------------- client messages

#[derive(Debug, Clone)]
pub enum CMsg {
    Hello { name: String },
    Move { seq: u32, dx: f32, dy: f32 },
    Use { seq: u32 },
    Layer { seq: u32, layer: u8 },
    /// Extension opcode (0xA0..=0xFF): handed to the game as-is.
    Ext { op: u8, payload: Vec<u8> },
}

/// Parse a client packet. None = malformed (the connection is dropped).
pub fn parse_client(op: u8, p: &[u8]) -> Option<CMsg> {
    let mut r = Rd::new(p);
    let m = match op {
        C_HELLO => CMsg::Hello { name: r.str()?.to_string() },
        C_MOVE => {
            let seq = r.u32()?;
            let dx = r.f32()?;
            let dy = r.f32()?;
            if !dx.is_finite() || !dy.is_finite() {
                return None;
            }
            CMsg::Move { seq, dx, dy }
        }
        C_USE => CMsg::Use { seq: r.u32()? },
        C_LAYER => CMsg::Layer { seq: r.u32()?, layer: r.u8()? },
        op if op >= EXT_FIRST => return Some(CMsg::Ext { op, payload: p.to_vec() }),
        _ => return None,
    };
    if !r.done() {
        return None;
    }
    Some(m)
}

pub fn put_client(buf: &mut Vec<u8>, m: &CMsg) {
    match m {
        CMsg::Hello { name } => {
            let a = begin(buf, C_HELLO);
            buf.str(name);
            end(buf, a);
        }
        CMsg::Move { seq, dx, dy } => {
            let a = begin(buf, C_MOVE);
            buf.u32(*seq).f32(*dx).f32(*dy);
            end(buf, a);
        }
        CMsg::Use { seq } => {
            let a = begin(buf, C_USE);
            buf.u32(*seq);
            end(buf, a);
        }
        CMsg::Layer { seq, layer } => {
            let a = begin(buf, C_LAYER);
            buf.u32(*seq).u8(*layer);
            end(buf, a);
        }
        CMsg::Ext { op, payload } => {
            let a = begin(buf, *op);
            buf.extend_from_slice(payload);
            end(buf, a);
        }
    }
}
