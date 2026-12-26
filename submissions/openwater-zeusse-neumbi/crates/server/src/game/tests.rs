//! Unit tests for the Phase 2.2 dirty-cell grid, the Phase 2.3
//! zero-set `prev4` AOI (chat path), and grid generation wrap.
//! The full O(N^2) visibility oracle lives in `oracle_tests.rs`.

use super::aoi::build_view;
use super::types::*;
use crate::net::{ConnShared, NetStats, Outbox, Peer, Seg};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tide::archipelago::archipelago_map;
use tide::map::TerrainMap;
use tide::proto::{for_each_frame, S_CHAT, S_FEED, S_HOTSPOT, S_INFO, S_LEAVE, S_RESULT, S_WALLET, S_WORLD};

pub(super) fn peer() -> Peer {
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

pub(super) fn ctx_of<'a>(w: &'a World, bcast: &'a Arc<Vec<u8>>) -> FanCtx<'a> {
    FanCtx {
        tick: w.tick, alive: &w.alive, ids: &w.ids, xs: &w.xs, ys: &w.ys, states: &w.states,
        layers: &w.layers, move_seq: &w.move_seq, names: &w.names, info_rows: &w.info_rows, chat_idx: &w.chat_idx,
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
        let got: Vec<u32> = tl.enters.iter().map(|&k| w.grid.items[k as usize]).collect();
        assert_eq!(got, vec![q as u32], "first survey introduces the speaker");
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

/// The per-viewer chat window is exact: a speaker counts only when it was
/// inside that viewer's AOI at the window tick, and a false window really
/// implies no candidate could have been chat-introduced (the invariant the
/// survey fast paths rely on to treat `known` as `in_prev`).
#[test]
fn chat_window_is_exact_per_viewer() {
    let (mut w, s) = world_with(3);
    let (v, q, f) = (s[0], s[1], s[2]);
    for m in 0..HIST_LEN {
        w.hist_x[m][v] = 5000.0; w.hist_y[m][v] = 5000.0;
        w.hist_x[m][q] = 5100.0; w.hist_y[m][q] = 5000.0; // inside v's AOI
        w.hist_x[m][f] = 8000.0; w.hist_y[m][f] = 8000.0;
    }
    w.chat_ring[1].push((w.ids[q], 5100.0, 5000.0));
    w.chat_ring[2].push((w.ids[q], 8000.0, 8000.0)); // near f, not v
    let bcast = Arc::new(Vec::new());
    let ctx = ctx_of(&w, &bcast);
    let win = |vv: usize, prev_t: u32, upto: u32| super::history::chat_in_view_window(&ctx, vv, prev_t, upto);
    assert!(win(v, 0, 4), "row 1 speaker is inside v's AOI");
    assert!(win(f, 0, 4), "row 2 speaker is inside f's AOI");
    assert!(win(v, 0, 2), "window (0,2) still covers row 1");
    assert!(!win(f, 0, 2), "row 2 is outside the (0,2) window");
    assert!(!win(v, 0, 1), "empty window has no chat");
    for upto in 1..=4u32 {
        for vv in [v, f] {
            if win(vv, 0, upto) {
                continue;
            }
            for qq in [v, q, f] {
                assert!(
                    !super::history::chat_introduced(&ctx, vv, w.ids[qq], 0, upto),
                    "chat_introduced({}) must be false when viewer {vv}'s window is empty",
                    w.ids[qq]
                );
            }
        }
    }
}

/// One `build_view` run, returning everything that can reach the wire.
fn scan_view(w: &World, v: usize, view: &mut View, tl: &mut Tl, bcast: &Arc<Vec<u8>>) -> (Vec<u32>, Vec<u32>, Vec<u32>, Vec<(u32, u32)>, Vec<(u32, (i8, i8))>, Vec<u8>) {
    let ctx = ctx_of(w, bcast);
    build_view(v, view, &ctx, tl);
    let enters = tl.enters.iter().map(|&k| w.grid.items[k as usize]).collect();
    let mut spans = tl.state_spans.clone(); spans.extend(tl.edge_k.all().iter().map(|&k| (k, k + 1)));
    (enters, tl.leaves.clone(), tl.chat_from.clone(), spans, tl.bobs.clone(), view.out.clone())
}

/// A chat far from the viewer flips the old global window (disabling the
/// survey fast paths) but not the exact per-viewer window. Forcing the
/// per-viewer window true with a self chat (which can never introduce a real
/// candidate: ids are unique and self is excluded everywhere) must not change
/// a single emitted byte. This is the differential proof that the narrowed
/// window is behavior-preserving on the survey scan.
#[test]
fn exact_chat_window_matches_conservative_scan() {
    let (mut w, s) = world_with(3);
    let (v, near, far) = (s[0], s[1], s[2]);
    for slot in &s {
        w.xs[*slot] = 5000.0;
        w.ys[*slot] = 5000.0;
    }
    w.xs[near] = 5100.0; // inside v's AOI
    w.xs[far] = 8000.0; // chats from far away
    w.ys[far] = 8000.0;
    let bcast = Arc::new(Vec::new());
    let mut tl = Tl::default();
    // Ticks 0..=3: v surveys at tick 0 (phase 0), then near ticks; the far
    // player chats on ticks 1..=3 so the global window is non-empty.
    for t in 0..4u32 {
        assert_eq!(w.tick, t);
        if t >= 1 {
            w.chats.push("far".into());
            w.chat_idx[far] = 0;
        }
        w.encode_and_grid();
        if t == 0 {
            let mut view = std::mem::take(&mut w.views[v]);
            let ctx = ctx_of(&w, &bcast);
            build_view(v, &mut view, &ctx, &mut tl);
            w.views[v] = view;
        }
        w.end_tick();
    }
    assert_eq!(w.tick, 4);
    w.encode_and_grid();
    assert!(w.chat_ring[1..4].iter().any(|b| !b.is_empty()), "global window non-empty");
    {
        let ctx = ctx_of(&w, &bcast);
        assert!(!super::history::chat_in_view_window(&ctx, v, 0, 4), "far chat is outside v's exact window");
    }
    let mut view = std::mem::take(&mut w.views[v]);
    let saved = (view.phase, view.last_survey_tick, view.last_survey_x, view.last_survey_y);
    let mut tl1 = Tl::default();
    let narrow = scan_view(&w, v, &mut view, &mut tl1, &bcast);
    // Force the exact window true for v only (self id never matches a candidate).
    w.chat_ring[1].push((w.ids[v], w.xs[v], w.ys[v]));
    {
        let ctx = ctx_of(&w, &bcast);
        assert!(super::history::chat_in_view_window(&ctx, v, 0, 4), "self chat forces the window true");
    }
    view = View { phase: saved.0, last_survey_tick: saved.1, last_survey_x: saved.2, last_survey_y: saved.3, out: Vec::new(), events: Vec::new(), rel: Default::default(), urgent_use: false };
    let mut tl2 = Tl::default();
    let conservative = scan_view(&w, v, &mut view, &mut tl2, &bcast);
    w.chat_ring[1].pop();
    w.views[v] = view;
    assert_eq!(narrow, conservative, "narrowed chat window changed the scan output");
    assert!(!narrow.3.is_empty() || !narrow.0.is_empty() || !narrow.1.is_empty(), "scan exercised something");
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
    assert_eq!(w.info_rows[slot].body_len(), 0, "disconnect clears stale InfoRow");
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
    assert!(w.views[slot].urgent_use, "accepted USE marks urgent_use");
    w.views[slot].urgent_use = false;
    w.on_use(slot, 8);
    assert!(w.views[slot].urgent_use, "cooldown R_TOO_SOON marks urgent_use");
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
    w.remove_player(slot);
    assert!(!w.views[slot].urgent_use, "remove_player clears urgent_use");
    w.add_player(4001, peer(), "reused");
    assert_eq!(w.free.len(), 0, "reused slot popped from free list");
    assert!(!w.views[slot].urgent_use, "add_player clears urgent_use on reused slot");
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

/// Skipped survey tick: tick 4 is the phase-0 viewer's survey tick; skipping
/// it (history row recorded, bcast/events preserved, no encode/fanout) makes
/// tick 5 a catch-up survey with delta == 5. Exact `in_prev_hist` from the
/// tick-0 ring row must deliver the entrant's INFO and the leaver's LEAVE
/// exactly once, with no duplicate for the stayer.
#[test]
fn skipped_survey_tick_catches_up_with_delta_five() {
    let (mut w, s) = world_with(4);
    let (v, entrant, leaver, stayer) = (s[0], s[1], s[2], s[3]);
    assert_eq!(w.views[v].phase, 0, "tick 4 is this viewer's survey tick");
    // 5 u/tick trajectories from the tick-0 survey: entrant 160u -> 135u
    // (outside AOI -> inside), leaver 140u -> 165u (inside -> outside).
    let ex = [5160.0, 5155.0, 5150.0, 5145.0, 5140.0, 5135.0];
    let lx = [5140.0, 5145.0, 5150.0, 5155.0, 5160.0, 5165.0];
    let (bcast_mark, event_mark): (Vec<u8>, Vec<u8>) = (b"tick4-bcast".to_vec(), b"tick4-event".to_vec());
    let bcast = Arc::new(Vec::new());
    let mut tl = Tl::default();
    for t in 0..=5u32 {
        assert_eq!(w.tick, t);
        for slot in s.iter() { w.xs[*slot] = 5000.0; w.ys[*slot] = 5000.0; }
        w.xs[entrant] = ex[t as usize];
        w.xs[leaver] = lx[t as usize];
        w.xs[stayer] = 5040.0;
        if t == 4 {
            w.bcast = bcast_mark.clone();
            w.views[v].events.extend_from_slice(&event_mark);
            w.chat_ring[4].push((999, 0.0, 0.0)); // stale snapshot from 8 ticks ago
            let events_before = w.views[v].events.clone();
            super::pacing::skip_tick(&mut w); // record_history_row + tick += 1, no encode/fanout
            assert_eq!(w.tick, 5);
            assert_eq!(w.hist_x[4][entrant], ex[4], "skipped tick still records history");
            assert_eq!(w.hist_id[4][leaver], w.ids[leaver]);
            assert!(w.chat_ring[4].is_empty(), "stale chat snapshot must not leak");
            assert_eq!(w.bcast, bcast_mark, "bcast preserved for tick 5");
            assert_eq!(w.views[v].events, events_before, "events preserved for tick 5");
            continue;
        }
        w.encode_and_grid();
        if t < 5 {
            let mut view = std::mem::take(&mut w.views[v]);
            let got = scan_view(&w, v, &mut view, &mut tl, &bcast);
            w.views[v] = view;
            if t == 0 {
                let mut enters = got.0;
                enters.sort_unstable();
                let mut want = vec![leaver as u32, stayer as u32];
                want.sort_unstable();
                assert_eq!(enters, want, "first survey introduces only in-AOI players");
                assert!(got.1.is_empty());
            } else {
                assert!(got.0.is_empty() && got.1.is_empty(), "near ticks {t} owe no INFO/LEAVE, got enters {:?} leaves {:?}", got.0, got.1);
            }
            w.end_tick();
            continue;
        }
        // Tick 5: catch-up survey (delta == 5) delivers the preserved buffers.
        assert_eq!(w.bcast, bcast_mark);
        assert!(w.views[v].events.windows(event_mark.len()).any(|x| x == &event_mark[..]), "events survive encode");
        assert_eq!(w.views[v].last_survey_tick, 0);
        w.fanout(&NetStats::default());
        assert_eq!(w.views[v].last_survey_tick, 5, "off-phase catch-up survey at delta 5");
        let Peer::Tcp(sh) = &w.players[v].as_ref().unwrap().shared else { panic!("fixture peers are TCP") };
        let segs: Vec<Vec<u8>> = sh.out.lock().unwrap().segs.iter().map(|seg| match seg {
            Seg::Own(b) => b.clone(),
            Seg::Shared(a) => (**a).clone(),
        }).collect();
        assert!(segs.iter().any(|b| b.windows(event_mark.len()).any(|x| x == &event_mark[..])), "tick-4 events delivered");
        assert!(segs.iter().any(|b| b.as_slice() == &bcast_mark[..]), "tick-4 bcast delivered as shared seg");
        let (mut infos, mut leaves) = (Vec::new(), Vec::new());
        for seg in &segs {
            let _ = for_each_frame(seg, |op, body| {
                if op == S_INFO && body.len() >= 4 { infos.push(u32::from_le_bytes(body[0..4].try_into().unwrap())); }
                if op == S_LEAVE && body.len() >= 6 {
                    let n = u16::from_le_bytes(body[4..6].try_into().unwrap()) as usize;
                    for i in 0..n { leaves.push(u32::from_le_bytes(body[6 + 4 * i..10 + 4 * i].try_into().unwrap())); }
                }
                true
            });
        }
        assert_eq!(infos, vec![w.ids[entrant]], "entrant INFO exactly once");
        assert_eq!(leaves, vec![w.ids[leaver]], "leaver LEAVE exactly once");
    }
}
