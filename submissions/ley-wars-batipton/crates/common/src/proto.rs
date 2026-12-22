//! Wire protocol, little-endian. Every packet (frame):
//! `u16 len` (bytes after this field) + `u8 opcode` + payload.
//! Strings are `u8 len` + UTF-8.
//!
//! Opcodes below 0xA0 are the core contract every entry speaks
//! (docs/CORE.md). 0xA0..=0xFF are extensions: here, Tidepool's fishing game
//! (docs/PROTOCOL.md). The bots only speak the core.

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

// Ley Wars extensions, client -> server (aimed spells, see README)
/// `f32 ax, f32 ay`: Bolt toward a world point.
pub const C_BOLT: u8 = 0xA0;
/// `f32 x, f32 y`: Ward (a short barrier of cells) at a world point.
pub const C_WARD: u8 = 0xA1;
/// `f32 ax, f32 ay`: Decoy that walks toward a world point.
pub const C_DECOY: u8 = 0xA2;
/// `u8 plane`: Plane Blink: attune to a plane (0..=3); follow with core LAYER.
pub const C_BLINK: u8 = 0xA3;
/// `u8 index`: keep upgrade card 0..=2 of the pending offer.
pub const C_PICK: u8 = 0xA4;
/// `u8 element` 1..=4 (Fire, Frost, Storm, Arcane): your bolt element, once per session.
pub const C_ELEMENT: u8 = 0xA6;

// Ley Wars extensions, server -> client
/// unreliable, only to you: your own wizard's numbers.
pub const S_SELF: u8 = 0xA0;
/// reliable, only to you: pending level-up picks and the current offer.
pub const S_OFFER: u8 = 0xA1;
/// unreliable: bolts, wards and decoys near you this tick.
pub const S_SPELLS: u8 = 0xA2;
/// unreliable: one-tick effects (Wild Surge, hits) of players in this tick's STATE.
pub const S_FX: u8 = 0xA3;
/// reliable, only to you: kills, deaths, level ups, attunement.
pub const S_EVENT: u8 = 0xA4;
/// reliable broadcast: crowned archmages and Nexus jumps.
pub const S_FEED: u8 = 0xA6;
/// reliable broadcast: minimap crowd density.
pub const S_WORLD: u8 = 0xA7;

/// Opcodes 0xA0..=0xFF (both directions) are reserved for extensions.
pub const EXT_FIRST: u8 = 0xA0;

/// Core STATE record: `u32 id, f32 x, f32 y, u8 flags`.
pub const STATE_RECORD: usize = 13;
/// Records per STATE packet so it stays under the 64 KB limit.
pub const STATE_MAX_RECORDS: usize = 4000;
pub const LEAVE_MAX_IDS: usize = 16000;

// ESCAPED reasons
pub const ESC_LOST: u8 = 0;
pub const ESC_SPAT: u8 = 1;
pub const ESC_MOVED: u8 = 2;
pub const ESC_TIMEOUT: u8 = 3;
pub const ESC_TOO_FAST: u8 = 4;
pub const ESC_TOO_SLOW: u8 = 5;

// REJECT reasons (15 and 16 are core, 1..=14 Tidepool's)
pub const R_TOO_SOON: u8 = 15; // core: USE before its cooldown
pub const R_LAYER: u8 = 16; // core: LAYER not allowed in the current cell (or >= 4)
pub const R_LAYER_LOCKED: u8 = 17; // core: LAYER to a locked layer this player hasn't unlocked
// Ley Wars REJECT reasons for its own opcodes (core uses 15-17)
pub const R_BAD_STATE: u8 = 1; // a wisp can't cast, nothing to pick, ...
pub const R_COOLDOWN: u8 = 2; // spell still on cooldown
pub const R_NO_MANA: u8 = 3; // not enough carried mana
pub const R_PLANE_LOCKED: u8 = 4; // your level hasn't opened that plane yet
pub const R_RATE: u8 = 12;
pub const R_BAD_INPUT: u8 = 13;

// Ley Wars `flags` byte (STATE and TICK_END): bits 0-1 plane (= core layer),
// bit 2 wisp (dead), bits 3-6 level - 1, bit 7 badly hurt (< 35% health).
#[inline]
pub fn pack_flags(plane: u8, wisp: bool, level: u8, hurt: bool) -> u8 {
    (plane & 3) | ((wisp as u8) << 2) | ((level.saturating_sub(1) & 15) << 3) | ((hurt as u8) << 7)
}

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
    Bolt { x: f32, y: f32 },
    Ward { x: f32, y: f32 },
    Decoy { x: f32, y: f32 },
    Blink { plane: u8 },
    Pick { index: u8 },
    Element { element: u8 },
    /// Unknown extension opcode; ignored.
    Ext,
}

fn point(r: &mut Rd) -> Option<(f32, f32)> {
    let x = r.f32()?;
    let y = r.f32()?;
    (x.is_finite() && y.is_finite()).then_some((x, y))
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
        C_BOLT => {
            let (x, y) = point(&mut r)?;
            CMsg::Bolt { x, y }
        }
        C_WARD => {
            let (x, y) = point(&mut r)?;
            CMsg::Ward { x, y }
        }
        C_DECOY => {
            let (x, y) = point(&mut r)?;
            CMsg::Decoy { x, y }
        }
        C_BLINK => CMsg::Blink { plane: r.u8()? },
        C_PICK => CMsg::Pick { index: r.u8()? },
        C_ELEMENT => CMsg::Element { element: r.u8()? },
        op if op >= EXT_FIRST => return Some(CMsg::Ext),
        _ => return None,
    };
    if !r.done() {
        return None;
    }
    Some(m)
}

pub fn put_client(buf: &mut Vec<u8>, m: &CMsg) {
    let (op, at) = match m {
        CMsg::Hello { .. } => (C_HELLO, 0),
        CMsg::Move { .. } => (C_MOVE, 0),
        CMsg::Use { .. } => (C_USE, 0),
        CMsg::Layer { .. } => (C_LAYER, 0),
        CMsg::Bolt { .. } => (C_BOLT, 0),
        CMsg::Ward { .. } => (C_WARD, 0),
        CMsg::Decoy { .. } => (C_DECOY, 0),
        CMsg::Blink { .. } => (C_BLINK, 0),
        CMsg::Pick { .. } => (C_PICK, 0),
        CMsg::Element { .. } => (C_ELEMENT, 0),
        CMsg::Ext => return,
    };
    let _ = at;
    let a = begin(buf, op);
    match m {
        CMsg::Hello { name } => {
            buf.str(name);
        }
        CMsg::Move { seq, dx, dy } => {
            buf.u32(*seq).f32(*dx).f32(*dy);
        }
        CMsg::Use { seq } => {
            buf.u32(*seq);
        }
        CMsg::Layer { seq, layer } => {
            buf.u32(*seq).u8(*layer);
        }
        CMsg::Bolt { x, y } | CMsg::Ward { x, y } | CMsg::Decoy { x, y } => {
            buf.f32(*x).f32(*y);
        }
        CMsg::Blink { plane } => {
            buf.u8(*plane);
        }
        CMsg::Pick { index } | CMsg::Element { element: index } => {
            buf.u8(*index);
        }
        CMsg::Ext => {}
    }
    end(buf, a);
}
