//! Phase 2.3 mandatory O(N^2) visibility oracle (Issue #4 PR2).
//!
//! Simulates 400 players in a dense 600x600 box for 80 ticks with
//! 5%/tick churn + immediate slot reuse, spawns near existing
//! players, boundary crossings at 50u/150u, and chat traffic.
//! Movement is capped at 5 u/tick (the server invariant the zero-set
//! proofs rely on); spawns may appear anywhere. A ground-truth
//! per-viewer client view is maintained purely from emitted
//! INFO/STATE/LEAVE/CHAT frames, and all 6 invariants are asserted
//! for every pair on every tick:
//!   1. zero over-sharing (STATE with d > 150.001)
//!   2. zero missed near (d <= 50 not sent this tick)
//!   3. zero missed far (d <= 150 for 4 ticks, not sent in window)
//!   4. zero STATE-before-INFO / STATE-after-LEAVE
//!   5. zero missing LEAVE (within 4 ticks of exit/disconnect)
//!   6. zero duplicate INFO while continuously visible

use super::aoi::build_view;
use super::types::*;
use crate::net::{ConnShared, Outbox, Peer};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tide::map::TerrainMap;
use tide::proto::{for_each_frame, S_BOBBERS, S_CHAT, S_INFO, S_LEAVE, S_STATE};
use tide::rng::SplitMix64;

const N: usize = 400;
const TICKS: u32 = 80;
const LO: f32 = 4700.0;
const HI: f32 = 5300.0;

fn peer() -> Peer {
    Peer::Tcp(Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) }))
}

fn dist2(a: (f32, f32), b: (f32, f32)) -> f32 {
    let dx = a.0 - b.0;
    let dy = a.1 - b.1;
    dx * dx + dy * dy
}

fn timeline(hist: &[HashMap<u32, (f32, f32)>], now: &HashMap<u32, (f32, f32)>, t: u32, vid: u32, qid: u32, join_of: &HashMap<u32, u32>, chats_of: &HashMap<u32, Vec<u32>>) -> String {
    let mut out = format!(" join(v)={:?} join(q)={:?} chats(q)={:?} |", join_of.get(&vid), join_of.get(&qid), chats_of.get(&qid));
    for s in t.saturating_sub(8)..=t {
        let get = |id: u32| -> Option<(f32, f32)> {
            if s == t { now.get(&id).copied() } else { hist.get(s as usize).and_then(|h| h.get(&id).copied()) }
        };
        match (get(vid), get(qid)) {
            (Some(a), Some(b)) => out.push_str(&format!(" t{s}:d{:.0}", dist2(a, b).sqrt())),
            (Some(_), None) => out.push_str(&format!(" t{s}:gone")),
            _ => out.push_str(&format!(" t{s}:?")),
        }
    }
    out
}

fn rand_dir(rng: &mut SplitMix64) -> (f32, f32) {
    let ang = rng.f64() as f32 * std::f32::consts::TAU;
    let sp = 3.0 + rng.f64() as f32 * 2.0; // <= 5 u/tick
    (ang.cos() * sp, ang.sin() * sp)
}

#[test]
fn zero_set_visibility_oracle() {
    let mut rng = SplitMix64(0xC0FFEE);
    let mut w = World::new_seeded(7, TerrainMap::open());
    let mut conn: u32 = 5000;
    let bcast = Arc::new(Vec::<u8>::new());
    let mut vel: Vec<(f32, f32)> = Vec::new();
    let mut known: HashMap<u32, HashSet<u32>> = HashMap::new();
    let mut violations: Vec<String> = Vec::new();
    let mut reported5: HashSet<(u32, u32)> = HashSet::new();
    let mut info_tick: HashMap<(u32, u32), u32> = HashMap::new();
    let mut join_of: HashMap<u32, u32> = HashMap::new();
    let mut chats_of: HashMap<u32, Vec<u32>> = HashMap::new();

    let spawn_at = |w: &mut World, conn: &mut u32, pos: (f32, f32), vel: &mut Vec<(f32, f32)>, known: &mut HashMap<u32, HashSet<u32>>, join_of: &mut HashMap<u32, u32>, rng: &mut SplitMix64| -> usize {
        let slot = w.free.last().copied().unwrap_or(w.alive.len());
        let c = *conn;
        *conn += 1;
        w.add_player(c, peer(), &format!("p{c}"));
        w.xs[slot] = pos.0.clamp(LO, HI);
        w.ys[slot] = pos.1.clamp(LO, HI);
        if vel.len() <= slot {
            vel.resize(slot + 1, (0.0, 0.0));
        }
        vel[slot] = rand_dir(rng);
        known.insert(w.ids[slot], HashSet::new());
        join_of.insert(w.ids[slot], w.tick);
        slot
    };

    for _ in 0..N {
        let pos = (LO + rng.f64() as f32 * (HI - LO), LO + rng.f64() as f32 * (HI - LO));
        spawn_at(&mut w, &mut conn, pos, &mut vel, &mut known, &mut join_of, &mut rng);
    }

    let mut pos_hist: Vec<HashMap<u32, (f32, f32)>> = Vec::new();
    let mut state_hist: Vec<HashSet<(u32, u32)>> = Vec::new();
    let mut tl = Tl::default();

    for t in 0..TICKS {
        assert_eq!(w.tick, t);
        // ---- churn: 5%/tick disconnect + immediate slot reuse ----
        let nalive = w.alive.iter().filter(|a| **a).count();
        let nchurn = (nalive * 5 / 100).max(1);
        for _ in 0..nchurn {
            // pick a random alive slot to drop
            let mut slot = usize::MAX;
            for _ in 0..32 {
                let s = rng.below(w.alive.len() as u32) as usize;
                if w.alive[s] {
                    slot = s;
                    break;
                }
            }
            if slot == usize::MAX {
                continue;
            }
            let old_id = w.ids[slot];
            known.remove(&old_id);
            w.remove_player(slot);
            // reconnect immediately (reuses the freed slot), spawned
            // near a random survivor at a boundary-stressing range
            let mut anchor = (5000.0, 5000.0);
            for _ in 0..32 {
                let s = rng.below(w.alive.len() as u32) as usize;
                if w.alive[s] {
                    anchor = (w.xs[s], w.ys[s]);
                    break;
                }
            }
            let (ang, rad) = {
                let a = rng.f64() as f32 * std::f32::consts::TAU;
                let r = rng.f64() as f32;
                let d = if r < 0.30 {
                    rng.f64() as f32 * 50.0 // inside NEAR
                } else if r < 0.75 {
                    50.0 + rng.f64() as f32 * 100.0 // 50..150 band
                } else {
                    150.0 + rng.f64() as f32 * 80.0 // just outside AOI
                };
                (a, d)
            };
            let pos = (anchor.0 + ang.cos() * rad, anchor.1 + ang.sin() * rad);
            spawn_at(&mut w, &mut conn, pos, &mut vel, &mut known, &mut join_of, &mut rng);
        }

        // ---- movement: <= 5 u/tick, reflect on the box walls ----
        for slot in 0..w.alive.len() {
            if !w.alive[slot] {
                continue;
            }
            if rng.f64() < 0.08 {
                vel[slot] = rand_dir(&mut rng);
            }
            let (mut vx, mut vy) = vel[slot];
            let (x, y) = (w.xs[slot], w.ys[slot]);
            if (x <= LO + 5.0 && vx < 0.0) || (x >= HI - 5.0 && vx > 0.0) {
                vx = -vx;
            }
            if (y <= LO + 5.0 && vy < 0.0) || (y >= HI - 5.0 && vy > 0.0) {
                vy = -vy;
            }
            vel[slot] = (vx, vy);
            w.xs[slot] = (x + vx).clamp(LO, HI);
            w.ys[slot] = (y + vy).clamp(LO, HI);
        }

        // ---- chat traffic: a few speakers per tick ----
        for _ in 0..8 {
            for _ in 0..16 {
                let s = rng.below(w.alive.len() as u32) as usize;
                if w.alive[s] {
                    let idx = w.chats.len() as u32;
                    w.chats.push(format!("tick{t}"));
                    w.chat_idx[s] = idx;
                    chats_of.entry(w.ids[s]).or_default().push(t);
                    break;
                }
            }
        }

        // ---- ground-truth positions this tick ----
        let mut pos_now: HashMap<u32, (f32, f32)> = HashMap::new();
        for slot in 0..w.alive.len() {
            if w.alive[slot] {
                pos_now.insert(w.ids[slot], (w.xs[slot], w.ys[slot]));
            }
        }

        w.encode_and_grid();
        let mut state_now: HashSet<(u32, u32)> = HashSet::new();
        {
            let ctx = FanCtx {
                tick: t, alive: &w.alive, ids: &w.ids, xs: &w.xs, ys: &w.ys, states: &w.states,
                layers: &w.layers, move_seq: &w.move_seq, names: &w.names, info_rows: &w.info_rows, chat_idx: &w.chat_idx,
                chats: &w.chats, bob: &w.bob, grid: &w.grid, bcast: &bcast, udp: false,
                hist_x: &w.hist_x, hist_y: &w.hist_y, hist_id: &w.hist_id, join_tick: &w.join_tick,
                dead_ring: &w.dead_ring, chat_ring: &w.chat_ring,
            };
            for slot in 0..w.alive.len() {
                if !w.alive[slot] {
                    continue;
                }
                let vid = w.ids[slot];
                build_view(slot, &mut w.views[slot], &ctx, &mut tl);
                let out: Vec<u8> = w.views[slot].out.clone();
                let known_v = known.entry(vid).or_default();
                let r = for_each_frame(&out, |op, p| {
                    match op {
                        S_INFO => {
                            let id = u32::from_le_bytes(p[0..4].try_into().unwrap());
                            info_tick.entry((vid, id)).or_insert(t);
                            if !known_v.insert(id) {
                                violations.push(format!("t{t} v{vid}: duplicate INFO({id}){}", timeline(&pos_hist, &pos_now, t, vid, id, &join_of, &chats_of)));
                            }
                        }
                        S_STATE => {
                            let n = u16::from_le_bytes(p[4..6].try_into().unwrap()) as usize;
                            for i in 0..n {
                                let rec = &p[6 + i * 13..6 + (i + 1) * 13];
                                let rid = u32::from_le_bytes(rec[0..4].try_into().unwrap());
                                if rid == vid {
                                    violations.push(format!("t{t} v{vid}: STATE for self"));
                                }
                                if !known_v.contains(&rid) {
                                    violations.push(format!("t{t} v{vid}: STATE({rid}) before INFO/after LEAVE"));
                                }
                                match (pos_now.get(&vid), pos_now.get(&rid)) {
                                    (Some(a), Some(b)) => {
                                        if dist2(*a, *b) > 150.001 * 150.001 {
                                            violations.push(format!("t{t} v{vid}: over-share STATE({rid}) d2={}", dist2(*a, *b)));
                                        }
                                    }
                                    _ => violations.push(format!("t{t} v{vid}: STATE({rid}) for absent player")),
                                }
                                state_now.insert((vid, rid));
                            }
                        }
                        S_LEAVE => {
                            let n = u16::from_le_bytes(p[4..6].try_into().unwrap()) as usize;
                            for i in 0..n {
                                let id = u32::from_le_bytes(p[6 + i * 4..10 + i * 4].try_into().unwrap());
                                if !known_v.remove(&id) {
                                    violations.push(format!("t{t} v{vid}: spurious/dup LEAVE({id})"));
                                }
                                // Independent of the client-view bookkeeping:
                                // a LEAVE while the pair is still inside AOI
                                // this tick is spurious even if a later INFO
                                // would mask it in known_v.
                                if let (Some(a), Some(b)) = (pos_now.get(&vid), pos_now.get(&id)) {
                                    if dist2(*a, *b) <= 150.0 * 150.0 {
                                        violations.push(format!("t{t} v{vid}: LEAVE({id}) while still inside AOI"));
                                    }
                                }
                            }
                        }
                        S_CHAT => {
                            let id = u32::from_le_bytes(p[0..4].try_into().unwrap());
                            if id != vid && !known_v.contains(&id) {
                                violations.push(format!("t{t} v{vid}: CHAT from unknown {id}"));
                            }
                        }
                        S_BOBBERS => {
                            let n = u16::from_le_bytes(p[4..6].try_into().unwrap()) as usize;
                            for i in 0..n {
                                let id = u32::from_le_bytes(p[6 + i * 6..10 + i * 6].try_into().unwrap());
                                if !known_v.contains(&id) {
                                    violations.push(format!("t{t} v{vid}: BOBBER for unknown {id}"));
                                }
                            }
                        }
                        _ => {}
                    }
                    true
                });
                assert_eq!(r, Ok(out.len()), "t{t} v{vid}: malformed/truncated frames");
            }
        }

        pos_hist.push(pos_now.clone());
        state_hist.push(state_now.clone());

        // ---- invariants 2, 3 (pairs) ----
        let alive_ids: Vec<u32> = pos_now.keys().copied().collect();
        let s0 = t.saturating_sub(3);
        for &vid in &alive_ids {
            for &qid in &alive_ids {
                if vid == qid {
                    continue;
                }
                let d2 = dist2(pos_now[&vid], pos_now[&qid]);
                if d2 <= 50.0 * 50.0 && !state_now.contains(&(vid, qid)) {
                    violations.push(format!("t{t} v{vid}: missed near ({qid}) d2={d2:.1}"));
                }
                if d2 <= 150.0 * 150.0 {
                    let mut all_in = true;
                    let mut any_state = false;
                    for s in s0..=t {
                        match (pos_hist[s as usize].get(&vid), pos_hist[s as usize].get(&qid)) {
                            (Some(a), Some(b)) if dist2(*a, *b) <= 150.0 * 150.0 => {}
                            _ => all_in = false,
                        }
                        if s == t {
                            if state_now.contains(&(vid, qid)) {
                                any_state = true;
                            }
                        } else if state_hist[s as usize].contains(&(vid, qid)) {
                            any_state = true;
                        }
                    }
                    if all_in && !any_state {
                        violations.push(format!("t{t} v{vid}: missed far ({qid}) since t{s0}"));
                    }
                }
            }
        }

        // ---- invariant 5: known pairs must re-validate within 4 ticks ----
        for (&vid, set) in known.iter() {
            if !pos_now.contains_key(&vid) {
                continue;
            }
            for &qid in set.iter() {
                let mut gap = 0u32;
                let mut s = t;
                loop {
                    let ok = match (pos_hist[s as usize].get(&vid), pos_hist[s as usize].get(&qid)) {
                        (Some(a), Some(b)) => dist2(*a, *b) <= 150.0 * 150.0,
                        _ => false,
                    };
                    if ok {
                        break;
                    }
                    gap += 1;
                    if s == 0 || gap > 4 {
                        break;
                    }
                    s -= 1;
                }
                if gap > 4 && reported5.insert((vid, qid)) {
                    violations.push(format!("t{t} v{vid}: missing LEAVE({qid}) gap={gap} info@={:?}{}", info_tick.get(&(vid, qid)), timeline(&pos_hist, &pos_now, t, vid, qid, &join_of, &chats_of)));
                }
            }
        }

        w.end_tick();
    }

    assert!(
        violations.is_empty(),
        "zero-set oracle: {} violations (first 20):\n{}",
        violations.len(),
        violations[..violations.len().min(20)].join("\n")
    );
    eprintln!("oracle: {TICKS} ticks x {N} players, 0 violations over {} pairs/tick", N * N);
}
