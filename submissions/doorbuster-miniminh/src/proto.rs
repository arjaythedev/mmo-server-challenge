//! Wire protocol: frozen core contract (< 0xA0) + DOORBUSTER extensions (0xA0..=0xFF).

pub const MAX_PACKET: usize = 65535;
pub const EXT_FIRST: u8 = 0xA0;
pub const STATE_RECORD: usize = 13;
pub const LEAVE_UDP_IDS: usize = 300;

// Core client -> server
pub const C_HELLO: u8 = 0x01;
pub const C_MOVE: u8 = 0x02;
pub const C_USE: u8 = 0x03;
pub const C_LAYER: u8 = 0x04;

// Core server -> client
pub const S_WELCOME: u8 = 0x81;
pub const S_STATE: u8 = 0x82;
pub const S_LEAVE: u8 = 0x83;
pub const S_INFO: u8 = 0x84;
pub const S_RESULT: u8 = 0x85;
pub const S_HOTSPOT: u8 = 0x86;
pub const S_TICK_END: u8 = 0x87;
pub const S_REJECT: u8 = 0x88;

// DOORBUSTER extension client -> server (0xA0..=0xFF)
pub const C_SNATCH: u8 = 0xA1;    // u32 target_id
pub const C_WHISTLE: u8 = 0xA2;   // u32 target_id
pub const C_CHECKOUT: u8 = 0xA3;  // (empty)
pub const C_BUY_BADGE: u8 = 0xA4; // u8 tier (1..=3)
pub const C_CHAT: u8 = 0xA5;      // str text
pub const C_SYNC: u8 = 0xA6;      // (empty) one-shot S_PROFILE + Boss snapshot refresh
pub const C_EAT_PROP: u8 = 0xA7;  // u8 amount_tier (0..=9) ambient pellet / bot-corpse mass eaten
pub const C_FIRE_BOMB: u8 = 0xA8; // f32 dx, f32 dy — reserved / optional boost drop
pub const C_PULSE: u8 = 0xA9;     // u8 boosting (0/1) toggle Slither boost glow & mass trail drop
pub const C_UPGRADE: u8 = 0xAA;   // u8 skin_id (0..=11) pick Slither snake skin
pub const C_BUILD: u8 = 0xAB;     // (empty) respawn / start new Slither run
pub const C_CRAFT: u8 = 0xAC;     // u8 unused
pub const C_MINE_HIT: u8 = 0xAD;  // (empty) Slither head-on death -> explode body into server corpse orbs!

// DOORBUSTER extension server -> client (0xA0..=0xFF)
pub const S_PROFILE: u8 = 0xA1;      // u64 cash, u64 unbanked, u64 stolen, u8 unlocked_mask, u16 snatches, u16 busts
pub const S_EVENT: u8 = 0xA2;        // u8 kind, u32 actor_id, u32 target_id, u64 amount, u8 extra
pub const S_CHAT: u8 = 0xA3;         // u32 from_id, str text
pub const S_VORTEX_STATE: u8 = 0xA4; // Vortex arena snapshot (vortex players, virus bombs, loot orbs, king)
pub const S_PA: u8 = 0xA5;           // u8 kind, str text — Store PA Intercom announcement
pub const S_LEADERBOARD: u8 = 0xA6;  // u32 online, u8 n, n * (u32 id, u32 mass, u16 kills, u16 hue, str name)

// S_EVENT kinds
pub const EV_SNATCH_OK: u8 = 1;
pub const EV_ROBBED: u8 = 2;
pub const EV_BUST_WIN: u8 = 3;
pub const EV_BUSTED: u8 = 4;
pub const EV_FALSE_ALARM: u8 = 5;
pub const EV_CHECKOUT: u8 = 6;
pub const EV_BADGE: u8 = 7;
pub const EV_DEVOUR_WIN: u8 = 8;
pub const EV_DEVOURED: u8 = 9;
pub const EV_ORB_PICKUP: u8 = 12;
pub const EV_BOSS_HIT: u8 = 14;   // extra: 0=hit, 1=tail/stun crit, 2=matador stun!, 3=player hit by boss venom/zone
pub const EV_BOSS_KILL: u8 = 15;  // amount: boss level, extra: 0

// REJECT reasons (core: 15, 16, 17; game: 1..=14)
pub const R_BAD_STATE: u8 = 1;
pub const R_OUT_OF_RANGE: u8 = 2;
pub const R_NO_LOOT: u8 = 3;
pub const R_NOT_AT_CHECKOUT: u8 = 6;
pub const R_NO_MONEY: u8 = 7;
pub const R_ALREADY_OWNED: u8 = 8;
pub const R_RATE: u8 = 12;
pub const R_BAD_INPUT: u8 = 13;
pub const R_TOO_SOON: u8 = 15;
pub const R_LAYER: u8 = 16;
pub const R_LAYER_LOCKED: u8 = 17;

// Core STATE / TICK_END flags byte layout:
//   bits 0..=2: cart_tier (0..=5: none/common, uncommon, rare, epic, legendary, mythic)
//   bit 3:      FL_CONTRABAND (carrying snatched stolen goods!)
//   bit 4:      FL_BUSTED (stunned/tagged by Security)
//   bit 5:      FL_VIP (unlocked >= 1 badge)
//   bits 6..=7: layer (0..=3)
pub const FLAG_CONTRABAND: u8 = 1 << 3;
pub const FLAG_BUSTED: u8 = 1 << 4;
pub const FLAG_VIP: u8 = 1 << 5;

#[inline]
pub fn pack_flags(cart_tier: u8, contraband: bool, busted: bool, vip: bool, layer: u8) -> u8 {
    (cart_tier & 0x07)
        | if contraband { FLAG_CONTRABAND } else { 0 }
        | if busted { FLAG_BUSTED } else { 0 }
        | if vip { FLAG_VIP } else { 0 }
        | ((layer & 0x03) << 6)
}

#[inline]
pub fn begin(buf: &mut Vec<u8>, op: u8) -> usize {
    let at = buf.len();
    buf.extend_from_slice(&[0, 0, op]);
    at
}

#[inline]
pub fn end(buf: &mut [u8], at: usize) {
    let len = buf.len() - at - 2;
    debug_assert!(len <= MAX_PACKET);
    buf[at..at + 2].copy_from_slice(&(len as u16).to_le_bytes());
}

pub trait Put {
    fn u8(&mut self, v: u8) -> &mut Self;
    fn u16(&mut self, v: u16) -> &mut Self;
    fn u32(&mut self, v: u32) -> &mut Self;
    fn u64(&mut self, v: u64) -> &mut Self;
    fn f32(&mut self, v: f32) -> &mut Self;
    fn str(&mut self, s: &str) -> &mut Self;
}

impl Put for Vec<u8> {
    #[inline]
    fn u8(&mut self, v: u8) -> &mut Self {
        self.push(v);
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
    fn str(&mut self, s: &str) -> &mut Self {
        let b = s.as_bytes();
        let n = b.len().min(255);
        self.push(n as u8);
        self.extend_from_slice(&b[..n]);
        self
    }
}

pub struct Rd<'a> {
    pub b: &'a [u8],
    pub p: usize,
}

impl<'a> Rd<'a> {
    #[inline]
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
    pub fn u32(&mut self) -> Option<u32> {
        self.take(4).map(|s| u32::from_le_bytes(s.try_into().unwrap()))
    }
    #[inline]
    pub fn f32(&mut self) -> Option<f32> {
        self.take(4).map(|s| f32::from_le_bytes(s.try_into().unwrap()))
    }
    #[inline]
    pub fn str(&mut self) -> Option<&'a str> {
        let n = self.u8()? as usize;
        std::str::from_utf8(self.take(n)?).ok()
    }
    #[inline]
    pub fn done(&self) -> bool {
        self.p == self.b.len()
    }
}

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

#[derive(Debug, Clone)]
pub enum CMsg {
    Hello { name: String },
    Move { seq: u32, dx: f32, dy: f32 },
    Use { seq: u32 },
    Layer { #[allow(dead_code)] seq: u32, layer: u8 },
    // Extensions
    Snatch { target_id: u32 },
    Whistle { target_id: u32 },
    Checkout,
    BuyBadge { tier: u8 },
    Chat { text: String },
    Sync,
    EatProp { tier: u8 },
    FireBomb { dx: f32, dy: f32 },
    Pulse { boosting: u8 },
    Upgrade { perk: u8 },
    Build,
    Craft { gear: u8 },
    MineHit,
    UnknownExt,
}

/// Strictly parses a client frame. Returns `None` on malformed core frames
/// (unknown opcode < 0xA0, short payload, trailing bytes, non-finite floats).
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
        C_SNATCH => CMsg::Snatch { target_id: r.u32()? },
        C_WHISTLE => CMsg::Whistle { target_id: r.u32()? },
        C_CHECKOUT => CMsg::Checkout,
        C_BUY_BADGE => CMsg::BuyBadge { tier: r.u8()? },
        C_CHAT => CMsg::Chat { text: r.str()?.to_string() },
        C_SYNC => CMsg::Sync,
        C_EAT_PROP => CMsg::EatProp { tier: r.u8()? },
        C_FIRE_BOMB => {
            let dx = r.f32()?;
            let dy = r.f32()?;
            if !dx.is_finite() || !dy.is_finite() {
                return None;
            }
            CMsg::FireBomb { dx, dy }
        }
        C_PULSE => CMsg::Pulse { boosting: r.u8().unwrap_or(0) },
        C_UPGRADE => CMsg::Upgrade { perk: r.u8()? },
        C_BUILD => CMsg::Build,
        C_CRAFT => CMsg::Craft { gear: r.u8()? },
        C_MINE_HIT => CMsg::MineHit,
        op if op >= EXT_FIRST => return Some(CMsg::UnknownExt),
        _ => return None,
    };
    if !r.done() {
        return None;
    }
    Some(m)
}
