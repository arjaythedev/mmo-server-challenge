use crate::game::Profile;
use std::collections::{BTreeMap, VecDeque};
use std::net::SocketAddrV4;
use tide::udp::split_frames;

pub const NEVER: u32 = u32::MAX;
/// Drop a client whose unacked reliable backlog grows past this.
pub const MAX_BACKLOG: usize = 512 << 10;
const POOL_MAX: usize = 4096;

pub struct RelMsg {
    pub seq: u32,
    pub body: Vec<u8>,
    pub sent: u32,
}

/// Indices into Player::ready.
pub const CD_THROW: usize = 0;
pub const CD_JUTSU: usize = 1;
pub const CD_SECOND: usize = 2;
pub const CD_SMOKE: usize = 3;
pub const CD_TOOL: usize = 4;

/// What changed this tick and goes out once at the end of it.
pub const DIRTY_PROFILE: u8 = 1;
pub const DIRTY_VITALS: u8 = 2;
pub const DIRTY_QUESTS: u8 = 4;
pub const DIRTY_LOOK: u8 = 8;
pub const DIRTY_COOLDOWNS: u8 = 16;

pub struct Player {
    pub slot: usize,
    pub id: u32,
    pub x: f32,
    pub y: f32,
    pub dir: (f32, f32),
    pub layer: u8,
    pub flags: u8,
    pub move_seq: u32,
    pub last_use: Option<u32>,
    /// [world slot, id] of whoever entered on a near tick since the last full scan
    pub vis: Vec<[u32; 2]>,
    /// the tick of the last full view scan (NEVER: none yet)
    pub full_at: u32,
    /// where the player stood at the last full view scan
    pub full_pos: (f32, f32),
    /// full scans happen on ticks where tick % FAR_EVERY == phase
    pub phase: u8,
    /// records sent by the last full scan, which is what the worker balances its phases by
    pub cost: u32,
    /// yokai and oni in view (MOBS sent, no MOB_GONE yet)
    pub mobs_seen: Vec<u32>,
    pub hp: u8,
    /// a spirit until then (0: in form)
    pub spirit_until: u32,
    pub hidden_until: u32,
    pub rooted_until: u32,
    /// the last tick it took damage
    pub hurt_at: u32,
    /// the next tick hit points come back
    pub regen_at: u32,
    pub honey_until: u32,
    pub haste_until: u32,
    /// when each of throw, jutsu, second, smoke and tool is ready (CD_*)
    pub ready: [u32; 5],
    pub food_ready: u32,
    /// the arm pose and the hurt flag last until then
    pub act_until: u32,
    pub hurt_until: u32,
    pub facing: u8,
    /// the next tick any timer of this player runs out (u32::MAX: none)
    pub wake: u32,
    /// say, clan, world
    pub chat_ready: [u32; 3],
    pub emote_ready: u32,
    pub rally_ready: u32,
    pub resumed: bool,
    /// a RESUME waiting for another session to give its profile up: (token, give up at tick)
    pub pending: Option<(u64, u32)>,
    pub prof: Profile,
    /// the look last published
    pub look: u32,
    pub bounty: u32,
    /// the duel it is in and its foe's id (0: none)
    pub duel: u32,
    pub foe: u32,
    pub outside_yard: bool,
    /// DIRTY_* bits
    pub dirty: u8,
    /// the raid it last struck the oni in (for its quest)
    pub struck_raid: u32,
    /// DEV_* switches, in developer mode only
    pub dev: u8,
}

impl Player {
    pub fn spirit(&self) -> bool {
        self.spirit_until != 0
    }
}

pub struct Session {
    pub idx: usize,
    pub q: usize,
    pub addr: SocketAddrV4,
    pub id: u32,
    pub nonce: u64,
    pub created: u32,
    pub last_rx: u32,
    pub recv_next: u32,
    pub ooo: BTreeMap<u32, Vec<u8>>,
    pub out: VecDeque<RelMsg>,
    pub next_seq: u32,
    pub out_bytes: usize,
    /// reliable frames produced this tick, not yet numbered
    pub rel: Vec<u8>,
    pub msgs: u32,
    pub bytes: usize,
    pub kill: bool,
    pub player: Option<Player>,
    /// unreliable game frames for this tick (VITALS, SHRINE), written in phase A and sent in phase C
    pub unrel: Vec<u8>,
    /// a RESUME that came before HELLO
    pub resume: Option<u64>,
}

impl Session {
    pub fn new(q: usize, addr: SocketAddrV4, id: u32, nonce: u64, tick: u32) -> Self {
        Session {
            idx: 0,
            q,
            addr,
            id,
            nonce,
            created: tick,
            last_rx: tick,
            recv_next: 1,
            ooo: BTreeMap::new(),
            out: VecDeque::new(),
            next_seq: 1,
            out_bytes: 0,
            rel: Vec::new(),
            msgs: 0,
            bytes: 0,
            kill: false,
            player: None,
            unrel: Vec::new(),
            resume: None,
        }
    }

    pub fn on_ack(&mut self, ack: u32, pool: &mut Vec<Vec<u8>>) {
        while self.out.front().is_some_and(|m| m.seq < ack) {
            let m = self.out.pop_front().unwrap();
            self.out_bytes -= m.body.len();
            recycle(pool, m.body);
        }
    }

    /// Number this tick's reliable frames as messages of at most REL_MAX bytes.
    /// Adds each frame's bytes to `by_op` under its opcode.
    pub fn queue_rel(&mut self, pool: &mut Vec<Vec<u8>>, by_op: &mut [u64; 256]) {
        if self.rel.is_empty() {
            return;
        }
        let mut at = 0;
        while at + 3 <= self.rel.len() {
            let n = u16::from_le_bytes([self.rel[at], self.rel[at + 1]]) as usize + 2;
            by_op[self.rel[at + 2] as usize] += n as u64;
            at += n;
        }
        let (out, next, bytes) = (&mut self.out, &mut self.next_seq, &mut self.out_bytes);
        split_frames(&self.rel, |c| {
            let mut b = pool.pop().unwrap_or_default();
            b.clear();
            b.extend_from_slice(c);
            *bytes += c.len();
            out.push_back(RelMsg { seq: *next, body: b, sent: NEVER });
            *next += 1;
        });
        self.rel.clear();
    }

    pub fn release(self, pool: &mut Vec<Vec<u8>>) {
        for m in self.out {
            recycle(pool, m.body);
        }
    }
}

fn recycle(pool: &mut Vec<Vec<u8>>, b: Vec<u8>) {
    if pool.len() < POOL_MAX && b.capacity() <= 2048 {
        pool.push(b);
    }
}
