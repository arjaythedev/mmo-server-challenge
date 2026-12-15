//! Unit tests for the Phase 2.2 dirty-cell grid, the Phase 2.3
//! zero-set `prev4` AOI (chat path), and grid generation wrap.
//! The full O(N^2) visibility oracle lives in `oracle_tests.rs`.

use super::aoi::build_view;
use super::types::*;
use crate::net::{ConnShared, Outbox, Peer};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tide::archipelago::archipelago_map;
use tide::map::TerrainMap;
use tide::proto::{for_each_frame, S_CHAT, S_FEED, S_HOTSPOT, S_INFO, S_RESULT, S_WALLET, S_WORLD};

fn peer() -> Peer {
    Peer::Tcp(Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) }))
}

fn world_with(n: usize) -> (World, Vec<usize>) {
    let mut w = World::new_seeded(1, TerrainMap::open());
    let mut slots = Vec::new();
    for i in 0..n {
        let slot = w.alive.len();
        w.add_player(1000 + i as u32, peer(), &format!("p{i}"));
        slots.push(slot);
    }
    (w, slots)
}

fn ctx_of<'a>(w: &'a World, bcast: &'a Arc<Vec<u8>>) -> FanCtx<'a> {
    FanCtx {
        tick: w.tick, alive: &w.alive, ids: &w.ids, xs: &w.xs, ys: &w.ys, states: &w.states,
        layers: &w.layers, move_seq: &w.move_seq, names: &w.names, chat_idx: &w.chat_idx,
        chats: &w.chats, bob: &w.bob, grid: &w.grid, bcast, udp: false,
        hist_x: &w.hist_x, hist_y: &w.hist_y, hist_id: &w.hist_id, join_tick: &w.join_tick,
        dead_ring: &w.dead_ring, chat_ring: &w.chat_ring,
    }
}

#[test]
fn dirty_grid_counts_and_contiguous_rec() {
    let (mut w, s) = world_with(3);
    w.xs[s[0]] = 5000.0;
    w.ys[s[0]] = 5000.0;
    w.xs[s[1]] = 5010.0; // same 25u cell as s[0]
    w.ys[s[1]] = 5010.0;
    w.xs[s[2]] = 8000.0;
    w.ys[s[2]] = 8000.0;
    w.bob[s[1]] = (3, -2);
    w.encode_and_grid();
    let g = &w.grid;
    assert_eq!(g.dirty.len(), 2, "two occupied cells");
    assert_eq!(g.dirty.iter().map(|&c| g.cells[c as usize].count(g.gen)).sum::<u32>(), 3);
    assert_eq!(g.items.len(), 3);
    assert_eq!(g.active_bobbers, 1);
    for k in 0..g.items.len() {
        let q = g.items[k] as usize;
        assert_eq!(&g.rec[k][0..4], &w.ids[q].to_le_bytes(), "rec[k] is grid-order for slot {q}");
        assert_eq!(g.slot_to_grid[q] as usize, k);
        assert_eq!(g.gid[k], w.ids[q]);
    }
    // Bobber flag rides only the casting player, chat list is empty.
    let bob_k = g.slot_to_grid[s[1]] as usize;
    assert_ne!(g.fl[bob_k] & FL_BOB, 0);
    assert!(g.chat_speakers.is_empty());

    // Move s[1] far away: next tick's dirty set must drop the old cell
    // count to s[0] alone (cleared via dirty, not a 160k zeroing).
    w.xs[s[1]] = 9000.0;
    w.ys[s[1]] = 9000.0;
    w.encode_and_grid();
    let g = &w.grid;
    assert_eq!(g.dirty.iter().map(|&c| g.cells[c as usize].count(g.gen)).sum::<u32>(), 3);
    assert_eq!(g.dirty.len(), 3);
}

#[test]
fn chat_speaker_delivered_on_near_tick() {
    let (mut w, s) = world_with(2);
    let (v, q) = (s[0], s[1]);
    w.xs[v] = 5000.0;
    w.ys[v] = 5000.0;
    w.xs[q] = 5120.0; // 120u away: inside AOI, outside NEAR
    w.ys[q] = 5000.0;
    let bcast = Arc::new(Vec::new());
    let mut tl = Tl::default();
    w.tick = 0;
    w.encode_and_grid();
    {
        // Take the view out so the context can borrow the rest of the
        // world immutably without a raw-pointer workaround.
        let mut view = std::mem::take(&mut w.views[v]);
        let ctx = ctx_of(&w, &bcast);
        assert_eq!(view.last_survey_tick, NONE, "fresh viewer has not surveyed");
        build_view(v, &mut view, &ctx, &mut tl);
        assert_eq!(view.last_survey_tick, 0, "first tick is a full survey");
        assert_eq!(tl.enters, vec![q as u32], "first survey introduces the speaker");
        w.views[v] = view;
    }
    w.end_tick(); // tick 1; v's phase is 0, so tick 1 is a near tick
    w.chats.push("hello".to_string());
    w.chat_idx[q] = 0;
    w.encode_and_grid();
    assert_eq!(w.grid.chat_speakers.len(), 1);
    assert_eq!(w.grid.chat_speakers[0].0, q);
    {
        let mut view = std::mem::take(&mut w.views[v]);
        let ctx = ctx_of(&w, &bcast);
        build_view(v, &mut view, &ctx, &mut tl);
        assert!(tl.enters.is_empty(), "speaker already known: no duplicate INFO, got {:?}", tl.enters);
        let mut saw_chat = false;
        let mut saw_info = false;
        let _ = for_each_frame(&view.out, |op, _| {
            if op == S_CHAT {
                saw_chat = true;
            }
            if op == S_INFO {
                saw_info = true;
            }
            true
        });
        assert!(saw_chat, "chat delivered on the near tick inside AOI, got out={:?}", view.out);
        assert!(!saw_info, "no spurious INFO on the near tick");
        assert_eq!(view.last_survey_tick, 0, "near tick does not move the survey");
    }
}

fn ops_in(buf: &[u8]) -> Vec<u8> {
    let mut ops = Vec::new();
    let _ = for_each_frame(buf, |op, _| {
        ops.push(op);
        true
    });
    ops
}

#[test]
fn active_casts_lifecycle_join_cast_cancel_disconnect() {
    let (mut w, s) = world_with(2);
    assert!(w.active_casts.is_empty() && w.cast_idx.iter().all(|&i| i == NONE));
    // Cast from shore water (Tidepool zone 0) on the open map.
    let slot = s[0];
    let y = 5000.0f32;
    w.xs[slot] = tide::terrain::coast_x(y as f64) as f32 + 100.0;
    w.ys[slot] = y;
    w.on_cast(slot, w.xs[slot] + 10.0, y);
    assert!(w.players[slot].as_ref().unwrap().cast.is_some(), "cast accepted");
    assert_eq!(w.active_casts, vec![slot]);
    assert_eq!(w.cast_idx[slot] as usize, 0);
    // Cancel (hook while waiting) removes the slot.
    w.on_hook(slot);
    assert!(w.players[slot].as_ref().unwrap().cast.is_none());
    assert!(w.active_casts.is_empty() && w.cast_idx[slot] == NONE);
    // Cast again, then disconnect: removal is clean and the slot is reusable.
    w.on_cast(slot, w.xs[slot] + 10.0, y);
    assert_eq!(w.active_casts, vec![slot]);
    w.remove_player(slot);
    assert!(w.active_casts.is_empty() && w.cast_idx[slot] == NONE);
    w.add_player(2000, peer(), "reuse");
    let slot2 = *w.conn_slot.get(&2000).unwrap();
    assert_eq!(slot2, slot, "slot reused from the free pool");
    assert!(w.active_casts.is_empty(), "reused slot starts with no cast");
    // Swap-remove keeps indices honest with two concurrent casts.
    let a = s[1];
    for sl in [a, slot] {
        w.xs[sl] = tide::terrain::coast_x(y as f64) as f32 + 100.0;
        w.ys[sl] = y;
        w.on_cast(sl, w.xs[sl] + 10.0, y);
    }
    assert_eq!(w.active_casts.len(), 2);
    w.clear_cast(a); // the catch/cancel path every removal funnels through
    assert_eq!(w.active_casts, vec![slot]);
    assert_eq!(w.cast_idx[slot], 0);
}

#[test]
fn archipelago_mode_is_auto_detected_and_spawns_clear_atolls() {
    let mut w = World::new_seeded(1, archipelago_map());
    assert!(w.archipelago);
    let w2 = World::new_seeded(1, tide::terrain::tidepool_map());
    assert!(!w2.archipelago, "stock Tidepool stays Tidepool mode");
    // Operator override: an Archipelago-shaped map (e.g. exp-0007 Venue)
    // can still run legacy rules, and legacy maps can opt into Archipelago.
    let arch = archipelago_map();
    assert!(resolve_archipelago(&arch, None));
    assert!(!resolve_archipelago(&arch, Some("legacy")));
    assert!(resolve_archipelago(&w2.map, Some("archipelago")));
    assert!(!resolve_archipelago(&w2.map, Some("bogus")), "unknown value falls back to auto");
    let mut spots = Vec::new();
    for i in 0..120 {
        let slot = w.alive.len();
        w.add_player(3000 + i, peer(), &format!("a{i}"));
        let (x, y) = (w.xs[slot] as f64, w.ys[slot] as f64);
        assert!(w.map.allowed_at(x as f32, y as f32, 0), "spawn on layer 0 at ({x},{y})");
        assert!(tide::archipelago::nearest_atoll(x, y).1 >= tide::archipelago::SPAWN_CLEARANCE,
            "spawn at ({x},{y}) within 500u of an atoll");
        spots.push(slot);
    }
    assert_eq!(spots.len(), 120);
}

#[test]
fn archipelago_zero_unsolicited_ext_and_action_reply_wallet() {
    let peer1 = peer();
    let mut w = World::new_seeded(1, archipelago_map());
    let slot = w.alive.len();
    w.add_player(4000, peer1, "archi");
    assert!(w.archipelago);
    // Drop join traffic (WELCOME/HOTSPOT/WALLET on join are allowed).
    w.views[slot].events.clear();
    // on_use: S_RESULT only, NO S_WALLET, no state toggle.
    let st0 = w.states[slot];
    w.on_use(slot, 7);
    let ops = ops_in(&w.views[slot].events);
    assert!(ops.contains(&S_RESULT), "USE replies S_RESULT, got {ops:?}");
    assert!(!ops.contains(&S_WALLET), "USE must not emit S_WALLET, got {ops:?}");
    assert_eq!(w.states[slot], st0, "USE must not toggle state");
    // Hotspot jump: core S_HOTSPOT only — no S_FEED, no S_WORLD.
    w.views[slot].events.clear();
    w.bcast.clear();
    w.tick = tide::core::core().hotspot.every_ticks;
    w.simulate();
    let bops = ops_in(&w.bcast);
    assert!(bops.contains(&S_HOTSPOT), "jump broadcasts S_HOTSPOT, got {bops:?}");
    assert!(!bops.contains(&S_FEED), "no FEED_FRENZY on jump, got {bops:?}");
    for _ in 0..20 {
        w.simulate();
        // Check BEFORE end_tick clears bcast (post-loop would be vacuous).
        let bops = ops_in(&w.bcast);
        assert!(!bops.contains(&S_WORLD), "S_WORLD never built in Archipelago mode, got {bops:?}");
        w.end_tick();
    }
    assert!(!ops_in(&w.views[slot].events).contains(&S_WORLD));
    // Anchoring (layer 1) inside a Reef Atoll with a cooler auto-sells.
    let (cx, cy) = (tide::archipelago::ATOLLS[0].1 as f32, tide::archipelago::ATOLLS[0].2 as f32);
    w.xs[slot] = cx;
    w.ys[slot] = cy;
    w.layers[slot] = 0;
    w.players[slot].as_mut().unwrap().cooler.push((0, 100, 500));
    w.views[slot].events.clear();
    w.on_layer(slot, 1);
    assert!(ops_in(&w.views[slot].events).contains(&S_WALLET), "auto-sell replies S_WALLET");
    assert!(w.players[slot].as_ref().unwrap().cooler.is_empty());
    assert_eq!(w.players[slot].as_ref().unwrap().cents >= 500, true);
}

#[test]
fn gen_wrap_restarts_at_one_and_counts_both_cells() {
    let (mut w, s) = world_with(2);
    w.xs[s[0]] = 5000.0;
    w.ys[s[0]] = 5000.0;
    w.xs[s[1]] = 8000.0;
    w.ys[s[1]] = 8000.0;
    // Next encode wraps gen MAX -> 0 -> restarted at 1 after the fill;
    // gen 0 must stay reserved for empty cells or first-touch dirty
    // detection never fires and both players scatter to index 0.
    w.grid.gen = u32::MAX;
    w.encode_and_grid();
    let g = &w.grid;
    assert_eq!(g.gen, 1);
    assert_eq!(g.dirty.len(), 2, "both occupied cells are dirty after wrap");
    assert_eq!(g.dirty.iter().map(|&c| g.cells[c as usize].count(g.gen)).sum::<u32>(), 2);
    let mut ids: Vec<u32> = g.items.iter().map(|&q| g.gid[q as usize]).collect();
    ids.sort_unstable();
    let mut want = vec![w.ids[s[0]], w.ids[s[1]]];
    want.sort_unstable();
    assert_eq!(ids, want, "both players present exactly once in grid order");
}
