//! Extension frames, server to client (spec 5.5): the writers, each appending one whole frame, and the
//! per-player push cadences. Every player gets the same pushes on the same code path.
//!
//! Wire conventions the client must match:
//! - **3-bit packing** (PAINT_WINDOW and MINIMAP): the values in row-major order (x fastest), as one
//!   little-endian bit stream: value i sits in stream bits 3i..3i+2, low bit first, where stream bit b
//!   is bit (b % 8) of byte b / 8. Equivalently, the bytes are the little-endian integer
//!   sum(v_i << 3i). The last byte's spare high bits are 0. A value is the stored paint value:
//!   0 = fresh snow, 1..=4 = team + 1.
//! - **PAINT_WINDOW cx, cy:** the window's top-left paint cell (25-unit cells, 0..=399). The window is
//!   32 x 24 cells with the player's cell at column 16, row 12, clamped so it stays on the map
//!   (cx <= 368, cy <= 376).
//! - **MINIMAP region value:** region (rx, ry), for 0..50 each, covers paint cells x 8rx..8rx+7 and
//!   y 8ry..8ry+7. Its value is the most common stored value among those 64 cells, with ties going to
//!   the lowest value.
//! - **SCORES v2** (spec 14.6), every 40 ticks, 53 bytes before the events: `u32 tick, 4 x u32 team
//!   territory (painted cells), 4 x u16 team players (saturating), 4 x u16 stocking (saturating),
//!   u16 stocking_target (saturating), u16 crowns_loads, u8 pass, u8 win, u16 queen_x, u16 queen_y,
//!   u32 your_points, u16 your_rank, u8 n_events`, then n <= 3 events.
//!   - `stocking_target`: max(30, live players / 4), the Stuffed Stocking target this tick. GAME_HELLO's
//!     `stocking_min` byte is the floor, 30.
//!   - `crowns_loads`: team t's crowns in bits 4t..4t+1 and loads in bits 4t+2..4t+3, each capped at 3.
//!   - `pass`: bits 0-4 the suits left at the Yeti Pass; bit 7 set when your team's crown is held by a
//!     volunteer.
//!   - `win`: 0 while nobody has won this round, else `0x80 | path << 2 | team`, path 0 Snowdown,
//!     1 Stocking, 2 Sleigh.
//!   - `queen_x, queen_y`: your team's Queen in whole units; 0xFFFF, 0xFFFF when the crown is empty.
//!   - `your_points` is Fresh Tracks / 10 plus merit (saturating). `your_rank` is its competition rank
//!     (1, 2, 2, 4), refreshed on ticks that are multiples of 40, so it lags by up to 39 ticks; 0 until
//!     your first ranking.
//! - **SCORES events:** what happened in the 40 ticks since this player's previous SCORES, that is ticks
//!   (tick - 40, tick]. At most 3, in priority order: WIN, then TOPPLE (newest first), then SLEIGH, then
//!   big throws (newest first). Each is `(u32 id, u8 kind, u8 team, u16 x, u16 y)`:
//!   - Throws: kind = USE outcome + 1 (5 Avalanche, 6 Snowmageddon), id = the thrower's player id,
//!     team = the thrower's team, x and y = the landing point.
//!   - SLEIGH (7): id = the departing period (tick / 1200 - 1), team = the team that got the load,
//!     x and y = the departing ring's centre.
//!   - TOPPLE (8): id = the Yeti's player id, team = the Yeti's team in bits 0-1 and the toppled
//!     Queen's team in bits 4-5, x and y = the Queen's position.
//!   - WIN (9): id = the player whose action won (0 for a sleigh or Snow Day win), team = the winning
//!     team, x = the path (0 Snowdown, 1 Stocking, 2 Sleigh, 3 Snow Day, sent on the wipe tick), y = the
//!     wipe tick's low 16 bits: win + 200 for an instant win, the wipe tick itself for Snow Day.
//!
//!   Positions are whole world units (fraction dropped, clamped to 0..=65535; the world is 0..=10000).
//! - **GAME_HELLO round fields:** `round_offset` is the current round's first tick and `round_len` its
//!   real length, so `round_offset + round_len` is the wipe tick. The length is 600 for the warm-up and
//!   6,000 for a later round, until a win cuts it to win + 200 - start.
//! - **ROUND_BOARD:** the top 10 by points (Fresh Tracks / 10 plus merit; ties go to the lower id), refreshed
//!   on ticks that are multiples of 40 and on each wipe tick.
//! - **The round winner:** the `win` byte of the last SCORES when it is set (the first win of a round
//!   stands); otherwise the team with the most territory in the last SCORES before the wipe (Snow Day;
//!   a tie gives nobody). The truce freezes everything for 200 ticks, so every player gets those
//!   SCORES at least 5 times. There is no ROUND_END frame: the wipe tick comes from GAME_HELLO and WIN.y.

use crate::game::{paint_cell, Paint, CROWNS_TO_WIN, LOADS_TO_WIN, PASS_SUITS, PAINT, STOCKING_MIN, TEAMS};
use tide::proto::{begin, end, Put};

pub const GAME_HELLO: u8 = 0xA0;
pub const SCORES: u8 = 0xA1;
pub const PAINT_WINDOW: u8 = 0xA2;
pub const MINIMAP: u8 = 0xA3;
pub const ROUND_BOARD: u8 = 0xA4;
pub const VERSION: u8 = 2;
/// SCORES event kinds; a throw's kind is its USE outcome + 1 (5 Avalanche, 6 Snowmageddon).
pub const SLEIGH: u8 = 7;
pub const TOPPLE: u8 = 8;
pub const WIN: u8 = 9;
pub const MAX_EVENTS: usize = 3;
pub const BOARD: usize = 10;
pub const SCORES_EVERY: u32 = 40;
const WIN_W: usize = 32;
const WIN_H: usize = 24;
/// Minimap regions per side, and paint cells per region side.
const MINI: usize = 50;
const REGION: usize = PAINT / MINI;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Event {
    pub id: u32,
    pub kind: u8,
    pub team: u8,
    pub x: u16,
    pub y: u16,
}

/// `round_len` and `round_offset` are the current round's real length and first tick (see the module doc).
pub fn game_hello(out: &mut Vec<u8>, seed: u64, round_len: u32, round_offset: u32, your_team: u8) {
    let at = begin(out, GAME_HELLO);
    out.u8(VERSION).u64(seed).u32(round_len).u32(round_offset).u8(STOCKING_MIN as u8).u8(CROWNS_TO_WIN as u8).u8(LOADS_TO_WIN as u8).u8(PASS_SUITS).u8(TEAMS as u8).u8(your_team);
    end(out, at);
}

/// One player's SCORES v2 frame (spec 14.6), before the events.
pub struct ScoresFrame<'a> {
    pub tick: u32,
    pub territory: &'a [u32; 4],
    /// Live players per team; sent as u16, saturating.
    pub players: &'a [u32; 4],
    /// Per team; sent as u16, saturating.
    pub stocking: &'a [u32; 4],
    /// The live stocking target; sent as u16, saturating.
    pub target: u32,
    pub crowns_loads: u16,
    pub pass: u8,
    pub win: u8,
    pub queen: (u16, u16),
    pub points: u32,
    pub rank: u16,
}

/// Writes at most the first 3 `events`.
pub fn scores(out: &mut Vec<u8>, f: &ScoresFrame, events: &[Event]) {
    let events = &events[..events.len().min(MAX_EVENTS)];
    let at = begin(out, SCORES);
    out.u32(f.tick);
    for &v in f.territory {
        out.u32(v);
    }
    // team players, stocking, then the target: each a u16, saturating
    for &v in f.players.iter().chain(f.stocking).chain([&f.target]) {
        out.u16(v.min(u16::MAX as u32) as u16);
    }
    out.u16(f.crowns_loads).u8(f.pass).u8(f.win).u16(f.queen.0).u16(f.queen.1);
    out.u32(f.points).u16(f.rank).u8(events.len() as u8);
    for e in events {
        out.u32(e.id).u8(e.kind).u8(e.team).u16(e.x).u16(e.y);
    }
    end(out, at);
}

/// The PAINT_WINDOW origin centred on (x, y); `paint_window` clamps it onto the map.
pub fn window_origin(x: f32, y: f32) -> (u16, u16) {
    let c = paint_cell(x, y);
    ((c % PAINT).saturating_sub(WIN_W / 2) as u16, (c / PAINT).saturating_sub(WIN_H / 2) as u16)
}

pub fn paint_window(out: &mut Vec<u8>, tick: u32, paint: &Paint, cx: u16, cy: u16) {
    let (cx, cy) = ((cx as usize).min(PAINT - WIN_W), (cy as usize).min(PAINT - WIN_H));
    let at = begin(out, PAINT_WINDOW);
    out.u32(tick).u16(cx as u16).u16(cy as u16).u8(WIN_W as u8).u8(WIN_H as u8);
    pack3(out, (cy..cy + WIN_H).flat_map(|y| (cx..cx + WIN_W).map(move |x| paint.get(y * PAINT + x))));
    end(out, at);
}

pub fn minimap(out: &mut Vec<u8>, tick: u32, paint: &Paint) {
    let at = begin(out, MINIMAP);
    out.u32(tick);
    pack3(
        out,
        (0..MINI * MINI).map(|r| {
            let (x0, y0) = (r % MINI * REGION, r / MINI * REGION);
            let mut n = [0u8; TEAMS + 1];
            for y in y0..y0 + REGION {
                for x in x0..x0 + REGION {
                    n[paint.get(y * PAINT + x) as usize] += 1;
                }
            }
            // max_by_key keeps the last maximum, so walk down for ties to go to the lowest value
            (0..=TEAMS).rev().max_by_key(|&v| n[v]).unwrap_or(0) as u8
        }),
    );
    end(out, at);
}

/// Writes at most the first 10 rows; names are at most 16 bytes, so the frame is at most 228 bytes.
pub fn round_board(out: &mut Vec<u8>, round: u32, top: &[(&str, u8, u32)]) {
    let top = &top[..top.len().min(BOARD)];
    let at = begin(out, ROUND_BOARD);
    out.u32(round).u8(top.len() as u8);
    for &(name, team, points) in top {
        out.str(name).u8(team).u32(points);
    }
    end(out, at);
}

/// Whether the push `kind` is due for player `id` at `tick`; each kind is phased by id.
pub fn due(kind: u8, tick: u32, id: u32) -> bool {
    let every = match kind {
        SCORES => SCORES_EVERY,
        PAINT_WINDOW => 40,
        MINIMAP => 400,
        ROUND_BOARD => 200,
        _ => return false,
    };
    (tick as u64 + id as u64) % every as u64 == 0
}

/// Appends 3-bit values as one little-endian bit stream (see the module doc).
fn pack3(out: &mut Vec<u8>, vals: impl Iterator<Item = u8>) {
    let (mut acc, mut bits) = (0u32, 0);
    for v in vals {
        acc |= (v as u32 & 7) << bits;
        bits += 3;
        if bits >= 8 {
            out.push(acc as u8);
            (acc, bits) = (acc >> 8, bits - 8);
        }
    }
    if bits > 0 {
        out.push(acc as u8);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::{paint_cell, PAINT};
    use crate::reliable::REL_MAX;
    use tide::proto::Rd;
    use tide::rng::SplitMix64;

    /// Checks one whole frame of opcode `op` and returns its payload (what follows the opcode).
    fn payload(o: &[u8], op: u8) -> &[u8] {
        assert_eq!(u16::from_le_bytes([o[0], o[1]]) as usize, o.len() - 2, "frame length");
        assert_eq!(o[2], op);
        &o[3..]
    }

    /// Value `i` of a 3-bit stream, read as the client reads it.
    fn unpack3(b: &[u8], i: usize) -> u8 {
        let bit = 3 * i;
        let w = b[bit / 8] as u32 | (b.get(bit / 8 + 1).copied().unwrap_or(0) as u32) << 8;
        (w >> (bit % 8) & 7) as u8
    }

    #[test]
    fn ext_sizes() {
        let mut o = vec![];
        game_hello(&mut o, 42, 2600, 70_000, 3);
        let mut r = Rd::new(payload(&o, GAME_HELLO));
        assert_eq!((r.u8(), r.u64(), r.u32(), r.u32(), r.u8(), r.u8(), r.u8(), r.u8(), r.u8(), r.u8()), (Some(2), Some(42), Some(2600), Some(70_000), Some(30), Some(3), Some(3), Some(12), Some(4), Some(3)));
        assert!(r.done());

        o.clear();
        paint_window(&mut o, 7, &Paint::new(), 3, 4);
        assert_eq!(payload(&o, PAINT_WINDOW).len(), 298);

        o.clear();
        minimap(&mut o, 7, &Paint::new());
        assert_eq!(payload(&o, MINIMAP).len(), 942);

        o.clear();
        let names: Vec<String> = (0..10).map(|i| format!("{i:0>16}")).collect();
        let top: Vec<(&str, u8, u32)> = names.iter().map(|n| (n.as_str(), 3, u32::MAX)).collect();
        round_board(&mut o, 9, &top);
        assert!(o.len() <= REL_MAX && o.len() == 3 + 5 + 10 * 22, "{} bytes", o.len());
        let mut r = Rd::new(payload(&o, ROUND_BOARD));
        assert_eq!((r.u32(), r.u8()), (Some(9), Some(10)));
        for n in &names {
            assert_eq!((r.str(), r.u8(), r.u32()), (Some(n.as_str()), Some(3), Some(u32::MAX)));
        }
        assert!(r.done());
    }

    #[test]
    fn scores_v2_layout() {
        let ev = [
            Event { id: 1, kind: 5, team: 0, x: 10, y: 20 },
            Event { id: 2, kind: TOPPLE, team: 0x31, x: 10_000, y: 0 },
        ];
        let f = ScoresFrame { tick: 8, territory: &[1, 2, 3, 4], players: &[5, 70_000, 7, 8], stocking: &[9, 10, 11, 70_000], target: 166, crowns_loads: 0xB61C, pass: 0x87, win: 0x86, queen: (5000, 0xFFFF), points: 12, rank: 13 };
        let mut o = vec![];
        scores(&mut o, &f, &[]);
        assert_eq!((o.len(), payload(&o, SCORES).len()), (3 + 53, 53));
        o.clear();
        scores(&mut o, &f, &ev);
        let b = payload(&o, SCORES);
        assert_eq!(o.len(), 3 + 53 + 20);
        let mut r = Rd::new(b);
        assert_eq!(r.u32(), Some(8));
        assert_eq!([r.u32(), r.u32(), r.u32(), r.u32()], [Some(1), Some(2), Some(3), Some(4)]);
        assert_eq!([r.u16(), r.u16(), r.u16(), r.u16()], [Some(5), Some(u16::MAX), Some(7), Some(8)], "players saturate");
        assert_eq!([r.u16(), r.u16(), r.u16(), r.u16()], [Some(9), Some(10), Some(11), Some(u16::MAX)], "stocking saturates");
        assert_eq!(r.u16(), Some(166), "the stocking target");
        assert_eq!((r.u16(), r.u8(), r.u8(), r.u16(), r.u16()), (Some(0xB61C), Some(0x87), Some(0x86), Some(5000), Some(0xFFFF)));
        assert_eq!((r.u32(), r.u16(), r.u8()), (Some(12), Some(13), Some(2)));
        for e in ev {
            assert_eq!((r.u32(), r.u8(), r.u8(), r.u16(), r.u16()), (Some(e.id), Some(e.kind), Some(e.team), Some(e.x), Some(e.y)));
        }
        assert!(r.done());
    }

    #[test]
    fn paint_window_every_40() {
        for id in 0..80 {
            for t in 0..200 {
                assert_eq!(due(PAINT_WINDOW, t, id), (t + id) % 40 == 0);
            }
        }
    }

    #[test]
    fn ext_3bit_roundtrip() {
        // the packing, pinned: 1, 2, ..., 7, 0 is the little-endian integer sum(v_i << 3i) = 0x1F58D1
        let mut o = vec![];
        pack3(&mut o, [1, 2, 3, 4, 5, 6, 7, 0].into_iter());
        assert_eq!(o, [0xD1, 0x58, 0x1F]);
        o.clear();
        pack3(&mut o, [7].into_iter());
        assert_eq!(o, [7], "the last byte's spare bits are 0");

        let mut rng = SplitMix64(5);
        let mut p = Paint::new();
        for c in 0..PAINT * PAINT {
            if rng.below(3) > 0 {
                p.set(c, rng.below(4) as u8, |_, _| {});
            }
        }
        // centred on the player, and clamped at each edge
        let cases = [((5000.0, 5000.0), (184, 188)), ((0.0, 0.0), (0, 0)), ((10_000.0, 10_000.0), (368, 376)), ((10_000.0, 0.0), (368, 0)), ((0.0, 9_999.0), (0, 376))];
        for ((x, y), (cx, cy)) in cases {
            o.clear();
            let at = window_origin(x, y);
            paint_window(&mut o, 1, &p, at.0, at.1);
            let mut r = Rd::new(payload(&o, PAINT_WINDOW));
            assert_eq!((r.u32(), r.u16(), r.u16(), r.u8(), r.u8()), (Some(1), Some(cx), Some(cy), Some(32), Some(24)), "origin for ({x}, {y})");
            let cells = r.rest();
            for i in 0..32 * 24 {
                assert_eq!(unpack3(cells, i), p.get((cy as usize + i / 32) * PAINT + cx as usize + i % 32), "cell {i} at ({x}, {y})");
            }
            let me = paint_cell(x, y);
            assert!((cx as usize..cx as usize + 32).contains(&(me % PAINT)) && (cy as usize..cy as usize + 24).contains(&(me / PAINT)));
        }
    }

    #[test]
    fn minimap_majority_ties_lowest() {
        let mut p = Paint::new();
        // region (0, 0): 30 cells of team 2 (stored 3), 30 of team 1 (stored 2) and 4 of snow: a tie, so 2
        for i in 0..60 {
            p.set((i / 8) * PAINT + i % 8, if i < 30 { 2 } else { 1 }, |_, _| {});
        }
        // region (1, 0): 33 cells of team 3 (stored 4) beat 31 of snow
        for i in 0..33 {
            p.set((i / 8) * PAINT + 8 + i % 8, 3, |_, _| {});
        }
        // region (49, 49): 32 cells of team 0 (stored 1) tie 32 of snow, so 0
        for i in 0..32 {
            p.set((392 + i / 8) * PAINT + 392 + i % 8, 0, |_, _| {});
        }
        let mut o = vec![];
        minimap(&mut o, 3, &p);
        let b = payload(&o, MINIMAP);
        assert_eq!(u32::from_le_bytes(b[..4].try_into().unwrap()), 3);
        let b = &b[4..];
        assert_eq!([0, 1, 2, 50, 2499].map(|i| unpack3(b, i)), [2, 4, 0, 0, 0]);
    }

    #[test]
    fn due_is_phased() {
        let mut fires = vec![0; 1000];
        for tick in 0..400 {
            let n = (0..1000u32).filter(|&id| due(PAINT_WINDOW, tick, id)).inspect(|&id| fires[id as usize] += 1).count();
            assert_eq!(n, 25, "tick {tick}: ids spread evenly over the ticks");
        }
        assert!(fires.iter().all(|&f| f == 10), "PAINT_WINDOW 10 times per id in 400 ticks");
        for (kind, every) in [(SCORES, 40), (PAINT_WINDOW, 40), (MINIMAP, 400), (ROUND_BOARD, 200)] {
            for id in [0, 1, 7, 12_345, u32::MAX] {
                let ticks: Vec<u32> = (1000..1000 + 2 * every).filter(|&t| due(kind, t, id)).collect();
                assert!(ticks.len() == 2 && ticks[1] - ticks[0] == every, "kind {kind:#x} id {id}: {ticks:?}");
            }
        }
        assert!(!due(GAME_HELLO, 0, 0));
    }
}
