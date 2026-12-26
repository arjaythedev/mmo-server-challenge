//! Wire protocol, little-endian. Every packet (frame):
//! `u16 len` (bytes after this field) + `u8 opcode` + payload.
//! Strings are `u8 len` + UTF-8.
//!
//! Opcodes below 0xA0 are the core contract every entry speaks
//! (docs/CORE.md). 0xA0..=0xFF are extensions: here, AGI is here, bro's own
//! messages. The bots only speak the core.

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

// AGI is here, bro extensions, client -> server
pub const C_OPP_CLAIM: u8 = 0xA0;
pub const C_GAME_FINISH: u8 = 0xA1;
pub const C_DUEL_INVITE: u8 = 0xA2;
pub const C_DUEL_ANSWER: u8 = 0xA3;
pub const C_DUEL_PROGRESS: u8 = 0xA4;
pub const C_DUEL_QUIT: u8 = 0xA5;
pub const C_GAME_INPUTS: u8 = 0xA6;
pub const C_CHAT: u8 = 0xA8;
pub const C_INSPECT: u8 = 0xA9;
/// `u8 tf`: the MARKET picture for that timeframe (S_MARKET, S_CANDLES pieces, S_FILLS), to the asker only.
pub const C_CANDLES: u8 = 0xAA;
/// `u8 by` (BY_*): one S_BOARD, to the asker only.
pub const C_BOARD: u8 = 0xAB;
/// `u32 req, u8 side, u64 amount_in, u64 min_out`: buy spends cash ($1K units), sell spends token base units.
pub const C_TRADE: u8 = 0xAC;
/// `u8 vehicle` (ceo.json rides.vehicles index): rent a ride; the server answers S_RENT.
pub const C_RENT: u8 = 0xAD;
/// `u8 meme`: an emote over your head; it reaches nearby players like chat, as the text "\x01<meme>".
pub const C_EMOTE: u8 = 0xAE;
/// `u8 n, n × (u8 item, u8 x, u8 y)`: replace your HQ layout (at most HQ_ITEMS).
pub const C_HQ_SET: u8 = 0xAF;
/// `u32 id`: ask for a player's HQ (your own id for yours); answered with S_HQ_LAYOUT.
pub const C_HQ_VISIT: u8 = 0xB0;
pub const HQ_ITEMS: usize = 64;
/// `u8 kind (SHOP_*), u8 item`: buy one (ceo.json shop items / consumables index); answered with S_BUY, then S_OWNED.
pub const C_BUY: u8 = 0xB1;
/// `u8 take`: settle your HQ producers (1 = collect them) and get S_HQ_STATS.
pub const C_HQ_COLLECT: u8 = 0xB2;
/// `u8 item`: use one consumable you hold.
pub const C_USE_ITEM: u8 = 0xB3;
/// `u8 action (STAFF_*), u8 n, n × u16 person id` (n <= 100): fire staff, hire waiting new hires, or ghost them. Answered with S_STAFF.
pub const C_STAFF: u8 = 0xB4;
/// `u8 vehicle, f32 to_x, f32 to_y`: start the ride just rented; nearby players (bots included) get it as the chat text
/// RIDE_MARK + hex, repeated every RIDE_REPEAT ticks while the ride can last, so players who come into view see it too.
pub const C_RIDE_START: u8 = 0xB5;
/// (no payload): your own ride has finished; the server stops repeating it. No reply.
pub const C_RIDE_END: u8 = 0xB6;
/// `u8 ok`: confirm (1) or back out of (0) the duel terms in S_DUEL_TERMS. A stale or repeated confirm is ignored.
pub const C_DUEL_CONFIRM: u8 = 0xB7;
pub const STAFF_FIRE: u8 = 0;
pub const STAFF_HIRE: u8 = 1;
pub const STAFF_GHOST: u8 = 2;
/// Chat texts starting with this are rides (hex: u8 vehicle, f32 from x, y, to x, y, u32 start tick).
pub const RIDE_MARK: char = '\u{2}';
pub const SHOP_FURNITURE: u8 = 0;
pub const SHOP_CONSUMABLE: u8 = 1;
/// Chat texts starting with this are emotes; players can't send them as chat.
pub const EMOTE_MARK: char = '\u{1}';

// AGI is here, bro extensions, server -> client
pub const S_COMPANY: u8 = 0xA0;
pub const S_GAME_START: u8 = 0xA1;
pub const S_GAME_RESULT: u8 = 0xA2;
pub const S_CHAT: u8 = 0xA3;
pub const S_GAME_REJECT: u8 = 0xA4;
pub const S_DUEL_OFFER: u8 = 0xA5;
pub const S_DUEL_START: u8 = 0xA7;
pub const S_DUEL_OPP: u8 = 0xA8;
pub const S_DUEL_END: u8 = 0xA9;
pub const S_DUEL_DECLINED: u8 = 0xAA;
pub const S_INSPECT_CARD: u8 = 0xAB;
/// `u64 price, u64 ref_price, u64 pool_cash, u64 pool_tokens, u64 supply, u64 my_tokens, u16 fee_bps, u16 max_move_bps`
pub const S_MARKET: u8 = 0xAC;
/// `u8 tf, u8 flags (CANDLES_*), u16 n, n × (u32 t, u64 o, u64 h, u64 l, u64 c, u64 volume)`
pub const S_CANDLES: u8 = 0xAD;
/// `u16 n, n × (u32 t, u8 side, u64 price, u64 cash, u64 tokens)`, newest last
pub const S_FILLS: u8 = 0xAE;
/// `u32 req, u8 status (scam::T_*), u8 side, u64 amount_in, u64 amount_out, u64 cash, u64 tokens`
pub const S_TRADE: u8 = 0xAF;
/// `u8 by, u16 online, u16 n, n × row, u16 my_pos, row`; row = `u32 id, str name, u8 rank, u32 lp, u64 earned`
pub const S_BOARD: u8 = 0xB0;
/// `u16 value, u16 max, u32 ms per point, u32 ms until the next point (0 = full)`
pub const S_ENERGY: u8 = 0xB1;
/// `u8 status (RENT_*), u8 vehicle, u64 fare, u64 cash`: sent to the renter only.
pub const S_RENT: u8 = 0xB2;
/// `u32 id, str name, u8 room (rank title), u8 n, n × (u8 item, u8 x, u8 y)`
pub const S_HQ_LAYOUT: u8 = 0xB3;
/// `u8 status (BUY_*), u8 kind, u8 item, u64 cash`, to the buyer only.
pub const S_BUY: u8 = 0xB5;
/// `u8 n, n × u8` furniture bought (free ones not counted), then `u8 m, m × u8` consumables held.
pub const S_OWNED: u8 = 0xB6;
/// `u64 income_per_min, u32 energy_per_hour, u32 energy_max, u16 regen_pct, u16 income_pct, u64 cash_ready, u32 energy_ready`:
/// your placed furniture's effects and what its producers have made since the last collect.
pub const S_HQ_STATS: u8 = 0xB7;
/// `u8 flags (1 first, 2 last), u16 seats, u8 list (0 team, 1 waiting), u16 n, n × (u16 id, u8 tier, u32 hire_cost, u32 income_per_min)`:
/// the owner's people, in pieces of at most 100.
pub const S_STAFF: u8 = 0xB8;
pub const STAFF_PIECE: usize = 100;
/// `u64 day_open_price, u64 pool_cash, u64 pool_tokens`: the $SCAM ticker, the same to every player every ticker_ticks.
pub const S_TICKER: u8 = 0xBA;
/// `u32 opp, u64 my_stake, u64 their_stake`: both bets; the duel starts once both players confirm (C_DUEL_CONFIRM).
pub const S_DUEL_TERMS: u8 = 0xBB;
pub const BUY_OK: u8 = 0;
pub const BUY_RANK: u8 = 1;
pub const BUY_FUNDS: u8 = 2;
pub const BUY_COOLDOWN: u8 = 3;
pub const BUY_INVALID: u8 = 4;
pub const BUY_MAX: u8 = 5;

pub const RENT_OK: u8 = 0;
pub const RENT_COOLDOWN: u8 = 2;
pub const RENT_FUNDS: u8 = 3;
pub const RENT_INVALID: u8 = 4;

pub const BY_LP: u8 = 0;
pub const BY_CASH: u8 = 1;
pub const CANDLES_FIRST: u8 = 1;
pub const CANDLES_LAST: u8 = 2;
/// Candles per S_CANDLES piece: 3 + 4 + 28 × 44 bytes stays under a reliable message's 1300.
pub const CANDLES_PIECE: usize = 28;

/// Opcodes 0xA0..=0xFF (both directions) are reserved for extensions.
pub const EXT_FIRST: u8 = 0xA0;

/// Core STATE record: `u32 id, f32 x, f32 y, u8 flags`.
pub const STATE_RECORD: usize = 13;
/// Records per STATE packet so it stays under the 64 KB limit.
pub const STATE_MAX_RECORDS: usize = 4000;
pub const LEAVE_MAX_IDS: usize = 16000;

// REJECT reasons (core)
pub const R_TOO_SOON: u8 = 15;
pub const R_LAYER: u8 = 16;
pub const R_LAYER_LOCKED: u8 = 17;
pub const R_BAD_STATE: u8 = 1;
pub const R_RATE: u8 = 12;
pub const R_BAD_INPUT: u8 = 13;
/// that layout has fewer seats than your team: fire someone first
pub const R_SEATS: u8 = 18;

// GAME_REJECT and DUEL_DECLINED reasons
pub const G_BUSY: u8 = 1;
pub const G_TOO_FAR: u8 = 2;
pub const G_TAKEN: u8 = 3;
pub const G_EXPIRED: u8 = 4;
pub const G_DECLINED: u8 = 5;
pub const G_NOT_FOUND: u8 = 6;
pub const G_BAD_INPUT: u8 = 7;
/// not enough energy to start this game (an S_ENERGY goes first, so the client can say when it refills)
pub const G_TIRED: u8 = 8;
/// that stake is more than your cash or the duel's max_stake
pub const G_STAKE: u8 = 9;

// The flags byte: bits 0-2 rank, 3-4 activity.
pub const ACT_IDLE: u8 = 0;
pub const ACT_PITCH: u8 = 1;
pub const ACT_POACH: u8 = 2;
pub const ACT_DUEL: u8 = 3;

#[inline]
pub fn pack_flags(rank: u8, act: u8) -> u8 {
    (rank & 7) | ((act & 3) << 3)
}

/// Pitch inputs: (step, keys); poach inputs: (step, cell). One message carries at most
/// MAX_GAME_INPUTS (a reliable UDP message is 1300 bytes); longer games send GAME_INPUTS pieces first.
pub const MAX_GAME_INPUTS: usize = 400;
pub const MAX_TOTAL_INPUTS: usize = 6000;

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
    OppClaim { id: u64 },
    GameInputs { game: u32, inputs: Vec<(u16, u8)> },
    GameFinish { game: u32, end_step: u16, inputs: Vec<(u16, u8)> },
    DuelInvite { target: u32, stake: u64 },
    DuelAnswer { from: u32, accept: bool, stake: u64 },
    DuelProgress { chars: u16 },
    DuelQuit,
    DuelConfirm { ok: bool },
    Chat { text: String },
    Inspect { id: u32 },
    Candles { tf: u8 },
    Board { by: u8 },
    Trade { req: u32, side: u8, amount: u64, min_out: u64 },
    Rent { vehicle: u8 },
    Emote { meme: u8 },
    HqSet { items: Vec<(u8, u8, u8)> },
    HqVisit { id: u32 },
    Buy { kind: u8, item: u8 },
    HqCollect { take: bool },
    UseItem { item: u8 },
    Staff { action: u8, ids: Vec<u16> },
    RideStart { vehicle: u8, x: f32, y: f32 },
    RideEnd,
    /// Unknown extension opcode; ignored.
    Ext,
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
        C_OPP_CLAIM => CMsg::OppClaim { id: r.u64()? },
        C_GAME_INPUTS => {
            let game = r.u32()?;
            CMsg::GameInputs { game, inputs: read_inputs(&mut r)? }
        }
        C_GAME_FINISH => {
            let game = r.u32()?;
            let end_step = r.u16()?;
            CMsg::GameFinish { game, end_step, inputs: read_inputs(&mut r)? }
        }
        C_DUEL_INVITE => CMsg::DuelInvite { target: r.u32()?, stake: r.u64()? },
        C_DUEL_ANSWER => CMsg::DuelAnswer { from: r.u32()?, accept: r.u8()? != 0, stake: r.u64()? },
        C_DUEL_PROGRESS => CMsg::DuelProgress { chars: r.u16()? },
        C_DUEL_QUIT => CMsg::DuelQuit,
        C_DUEL_CONFIRM => CMsg::DuelConfirm { ok: r.u8()? != 0 },
        C_CHAT => CMsg::Chat { text: r.str()?.to_string() },
        C_INSPECT => CMsg::Inspect { id: r.u32()? },
        C_CANDLES => CMsg::Candles { tf: r.u8()? },
        C_BOARD => CMsg::Board { by: r.u8()? },
        C_TRADE => CMsg::Trade { req: r.u32()?, side: r.u8()?, amount: r.u64()?, min_out: r.u64()? },
        C_RENT => CMsg::Rent { vehicle: r.u8()? },
        C_EMOTE => CMsg::Emote { meme: r.u8()? },
        C_HQ_SET => {
            let n = r.u8()? as usize;
            if n > HQ_ITEMS {
                return None;
            }
            CMsg::HqSet { items: (0..n).map(|_| Some((r.u8()?, r.u8()?, r.u8()?))).collect::<Option<_>>()? }
        }
        C_HQ_VISIT => CMsg::HqVisit { id: r.u32()? },
        C_BUY => CMsg::Buy { kind: r.u8()?, item: r.u8()? },
        C_HQ_COLLECT => CMsg::HqCollect { take: r.u8()? != 0 },
        C_USE_ITEM => CMsg::UseItem { item: r.u8()? },
        C_STAFF => {
            let action = r.u8()?;
            let n = r.u8()? as usize;
            if n > 100 {
                return None;
            }
            CMsg::Staff { action, ids: (0..n).map(|_| r.u16()).collect::<Option<_>>()? }
        }
        C_RIDE_START => CMsg::RideStart { vehicle: r.u8()?, x: r.f32()?, y: r.f32()? },
        C_RIDE_END => CMsg::RideEnd,
        op if op >= EXT_FIRST => return Some(CMsg::Ext),
        _ => return None,
    };
    if !r.done() {
        return None;
    }
    Some(m)
}

fn read_inputs(r: &mut Rd) -> Option<Vec<(u16, u8)>> {
    let n = r.u16()? as usize;
    if n > MAX_GAME_INPUTS {
        return None;
    }
    (0..n).map(|_| Some((r.u16()?, r.u8()?))).collect()
}

