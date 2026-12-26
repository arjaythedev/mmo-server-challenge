//! Starfall Meadow, the game on top of the core.
//!
//! You're a lantern spirit in a night meadow. The core hotspot is the
//! Starfall: a shower of falling stars that moves every minute. USE is
//! "catch a star": the server rolls it from the published odds (Dust,
//! Spark, Shard, Comet, Nova, Supernova) and RESULT carries your USE ledger
//! (all the starlight you've ever caught). Catches inside the Starfall give
//! double Glow, a separate wallet you spend on lantern styles.
//!
//! Wire cost was a design goal: what others need to see of you rides in the
//! STATE `flags` byte the core already sends (your lantern style, a flash
//! when you catch something, a crown for the top five, a halo once you've
//! caught a Supernova), so the game adds almost nothing per player.
//!
//! flags: bits 0-2 lantern style, bits 3-5 catch flash (outcome + 1),
//! bit 6 crown (top five), bit 7 Supernova halo.
//!
//! Extensions, client -> server:
//!   0xA1 CHAT   str text (1..=100 bytes, no control characters, 1 per 1.5 s)
//!   0xA2 EMOTE  u8 kind (0..8, 1 per 0.5 s)
//!   0xA3 STYLE  u8 style (an unlocked one)
//!   0xA4 UNLOCK u8 style (spend Glow)
//! server -> client:
//!   0xA1 CHAT   u32 id, str text           (everyone within 150 of the speaker)
//!   0xA2 EMOTE  u32 id, u8 kind            (everyone within 150)
//!   0xA3 WALLET u64 glow, u8 unlocked mask, u8 style, u8 last catch doubled
//!   0xA4 FEED   u8 outcome, u32 id, str name (a Supernova at most every 2 s, a Nova every 6 s)
//!   0xA5 BOARD  u32 online, u8 n, n x (u32 id, u64 starlight, str name)  (every 10 s)
//!   0x88 REJECT with game reasons: 1 bad input, 2 rate limited, 3 not enough Glow, 4 locked

use crate::core::*;
use crate::fan::{Name, NEVER};
use crate::world::{begin, end, Put, World, S_REJECT};

pub const X_CHAT: u8 = 0xA1;
pub const X_EMOTE: u8 = 0xA2;
pub const X_STYLE: u8 = 0xA3;
pub const X_UNLOCK: u8 = 0xA4;
pub const S_CHAT: u8 = 0xA1;
pub const S_EMOTE: u8 = 0xA2;
pub const S_WALLET: u8 = 0xA3;
pub const S_FEED: u8 = 0xA4;
pub const S_BOARD: u8 = 0xA5;

const R_BAD: u8 = 1;
const R_RATE: u8 = 2;
const R_MONEY: u8 = 3;
const R_LOCKED: u8 = 4;

/// Glow price of each lantern style.
pub const STYLE_PRICE: [u64; 8] = [0, 30, 100, 300, 800, 2000, 5000, 12000];
const FLASH_TICKS: u32 = 16;
const CHAT_TICKS: u32 = 30;
const EMOTE_TICKS: u32 = 10;
const BOARD_TICKS: u32 = 200;
const FEED_TICKS: u32 = 40;
const NOVA_FEED_TICKS: u32 = 120;
const BOARD_N: usize = 5;

#[derive(Clone, Copy, Default)]
pub struct Game {
    pub glow: u64,
    pub unlocked: u8,
    pub style: u8,
    flash: u8,
    flash_until: u32,
    chat_ready: u32,
    emote_ready: u32,
    crown: bool,
    halo: bool,
}

#[derive(Default)]
pub struct Global {
    /// (speaker slot, frame) to deliver to everyone near the speaker
    local: Vec<(u32, Vec<u8>)>,
    feed: Option<(u8, u32, Name)>,
    feed_last: u32,
    board: Vec<u8>,
    crowned: Vec<u32>,
}

pub fn spawn_point(rng: &mut SplitMix64) -> (f32, f32) {
    let x = 200.0 + rng.f64() * 9600.0;
    let y = 200.0 + rng.f64() * 9600.0;
    (x as f32, y as f32)
}

fn wallet(w: &mut World, slot: usize, doubled: bool) {
    let g = w.game[slot];
    let p = w.reply(slot);
    let a = begin(p, S_WALLET);
    p.u64(g.glow).u8(g.unlocked | 1).u8(g.style).u8(doubled as u8);
    end(p, a);
}

fn reject(w: &mut World, slot: usize, op: u8, reason: u8) {
    let p = w.reply(slot);
    let a = begin(p, S_REJECT);
    p.u8(op).u8(reason);
    end(p, a);
}

pub fn on_join(w: &mut World, slot: usize) {
    w.game[slot].unlocked = 1;
    wallet(w, slot, false);
    if !w.g.board.is_empty() {
        let b = w.g.board.clone();
        w.reply(slot).extend_from_slice(&b);
    }
}

pub fn on_leave(_w: &mut World, _slot: usize) {}

pub fn on_hotspot_move(_w: &mut World) {}

/// A USE was rolled: outcome `i`.
pub fn on_catch(w: &mut World, slot: usize, i: usize) {
    let (x, y) = (w.xs[slot] as f64, w.ys[slot] as f64);
    let inside = (x - w.hot.x).powi(2) + (y - w.hot.y).powi(2) <= HOT_RADIUS * HOT_RADIUS;
    let t = w.tick;
    let g = &mut w.game[slot];
    g.glow += OUTCOMES[i].1 * if inside { 2 } else { 1 };
    g.flash = i as u8 + 1;
    g.flash_until = t + FLASH_TICKS;
    if i == 5 {
        g.halo = true;
    }
    wallet(w, slot, inside);
    if i >= 4 {
        // the rarest catch since the last feed line wins the next one
        if w.g.feed.is_none_or(|f| f.0 < i as u8) {
            w.g.feed = Some((i as u8, w.ids[slot], w.names[slot]));
        }
    }
}

pub fn on_ext(w: &mut World, slot: usize, op: u8, p: &[u8]) {
    let t = w.tick;
    match op {
        X_CHAT => {
            let ok = !p.is_empty() && p.len() == 1 + p[0] as usize && (1..=100).contains(&p[0]);
            let text = if ok { std::str::from_utf8(&p[1..]).ok() } else { None };
            let Some(text) = text.map(str::trim).filter(|s| !s.is_empty() && !s.chars().any(char::is_control)) else {
                return reject(w, slot, op, R_BAD);
            };
            if t < w.game[slot].chat_ready {
                return reject(w, slot, op, R_RATE);
            }
            w.game[slot].chat_ready = t + CHAT_TICKS;
            let mut f = Vec::with_capacity(8 + text.len());
            let a = begin(&mut f, S_CHAT);
            f.u32(w.ids[slot]).str(text.as_bytes());
            end(&mut f, a);
            w.g.local.push((slot as u32, f));
        }
        X_EMOTE => {
            if p.len() != 1 || p[0] >= 8 {
                return reject(w, slot, op, R_BAD);
            }
            if t < w.game[slot].emote_ready {
                return reject(w, slot, op, R_RATE);
            }
            w.game[slot].emote_ready = t + EMOTE_TICKS;
            let mut f = Vec::with_capacity(8);
            let a = begin(&mut f, S_EMOTE);
            f.u32(w.ids[slot]).u8(p[0]);
            end(&mut f, a);
            w.g.local.push((slot as u32, f));
        }
        X_STYLE => {
            if p.len() != 1 || p[0] >= 8 {
                return reject(w, slot, op, R_BAD);
            }
            if w.game[slot].unlocked & (1 << p[0]) == 0 && p[0] != 0 {
                return reject(w, slot, op, R_LOCKED);
            }
            w.game[slot].style = p[0];
            wallet(w, slot, false);
        }
        X_UNLOCK => {
            if p.len() != 1 || p[0] >= 8 {
                return reject(w, slot, op, R_BAD);
            }
            let s = p[0];
            let g = &mut w.game[slot];
            if g.unlocked & (1 << s) == 0 {
                let price = STYLE_PRICE[s as usize];
                if g.glow < price {
                    return reject(w, slot, op, R_MONEY);
                }
                g.glow -= price;
                g.unlocked |= 1 << s;
            }
            g.style = s;
            wallet(w, slot, false);
        }
        _ => reject(w, slot, op, R_BAD),
    }
}

/// Once per tick, after movement: flags, the feed and the leaderboard.
pub fn tick(w: &mut World) {
    let t = w.tick;
    for q in 0..w.alive.len() {
        if !w.alive[q] {
            continue;
        }
        let g = &w.game[q];
        let flash = if g.flash_until != 0 && t < g.flash_until { g.flash } else { 0 };
        w.flags[q] = (g.style & 7) | (flash & 7) << 3 | (g.crown as u8) << 6 | (g.halo as u8) << 7;
    }
    // a Supernova makes the feed every 2 s at most; a Nova only when the feed's been quiet for 6 s
    let ready = match w.g.feed {
        Some((5, ..)) => t >= w.g.feed_last + FEED_TICKS,
        Some(_) => t >= w.g.feed_last + NOVA_FEED_TICKS,
        None => false,
    };
    if ready {
        if let Some((i, id, name)) = w.g.feed.take() {
            w.g.feed_last = t;
            let b = &mut w.bcast;
            let a = begin(b, S_FEED);
            b.u8(i).u32(id).str(name.bytes());
            end(b, a);
        }
    }
    if t % BOARD_TICKS == 0 && t > 0 {
        let mut top: Vec<(u64, u32)> = Vec::with_capacity(BOARD_N + 1);
        for q in 0..w.alive.len() {
            if !w.alive[q] {
                continue;
            }
            let s = w.use_total[q];
            if top.len() < BOARD_N || s > top[top.len() - 1].0 {
                let at = top.partition_point(|e| e.0 >= s);
                top.insert(at, (s, q as u32));
                top.truncate(BOARD_N);
            }
        }
        for &q in &w.g.crowned {
            w.game[q as usize].crown = false;
        }
        w.g.crowned.clear();
        let mut f = Vec::new();
        let a = begin(&mut f, S_BOARD);
        f.u32(w.online as u32).u8(top.len() as u8);
        for &(s, q) in &top {
            f.u32(w.ids[q as usize]).u64(s).str(w.names[q as usize].bytes());
            if s > 0 {
                w.game[q as usize].crown = true;
                w.g.crowned.push(q);
            }
        }
        end(&mut f, a);
        w.bcast.extend_from_slice(&f);
        w.g.board = f;
    }
}

/// Chat and emotes go to everyone within 150 of the speaker (grid is built).
pub fn deliver_local(w: &mut World) {
    if w.g.local.is_empty() {
        return;
    }
    let local = std::mem::take(&mut w.g.local);
    let r2 = AOI * AOI;
    let mut to = Vec::new();
    for (s, f) in &local {
        let s = *s as usize;
        if !w.alive[s] {
            continue;
        }
        let (x, y) = (w.xs[s], w.ys[s]);
        to.clear();
        let g = &w.grid;
        g.rows(x, y, AOI, |a, b| {
            for k in a..b {
                let (dx, dy) = (g.x[k] - x, g.y[k] - y);
                if dx * dx + dy * dy <= r2 {
                    to.push(g.slot[k]);
                }
            }
        });
        for &q in &to {
            w.outs[q as usize].pending.extend_from_slice(f);
        }
    }
    let _ = NEVER;
}
