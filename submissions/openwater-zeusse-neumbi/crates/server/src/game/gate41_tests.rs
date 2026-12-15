//! Gate 4.1 (Step 04): `C_LAYER` two-check order and `C_USE`
//! cooldown / cumulative-total invariants, asserted end-to-end
//! through the real `World::on_layer` / `World::on_use` handlers.

use super::types::*;
use crate::net::{ConnShared, Outbox, Peer};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tide::archipelago::archipelago_map;
use tide::core::core;
use tide::map::TerrainMap;
use tide::proto::{for_each_frame, C_LAYER, C_USE, S_REJECT, S_RESULT};

fn peer() -> Peer {
    Peer::Tcp(Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) }))
}

fn one_player(map: TerrainMap) -> (World, usize) {
    let mut w = World::new_seeded(1, map);
    let slot = w.alive.len();
    w.add_player(9100, peer(), "gate41");
    w.xs[slot] = 5000.0;
    w.ys[slot] = 5000.0;
    w.views[slot].events.clear();
    (w, slot)
}

/// (opcode, payload) of every frame currently in the slot's event queue.
fn events(w: &World, slot: usize) -> Vec<(u8, Vec<u8>)> {
    let mut out = Vec::new();
    let _ = for_each_frame(&w.views[slot].events, |op, p| {
        out.push((op, p.to_vec()));
        true
    });
    out
}

#[test]
fn layer_check_order_map_first_then_lock_then_noop() {
    // Mask 3 everywhere: layers 0+1 allowed, 2+3 disallowed.
    // free=3 => layers 2+3 are ALSO locked for a boatless player,
    // so a layer-2/3/4 request is disallowed AND locked: the map
    // check (16) must win over the lock check (17).
    let m3 = TerrainMap::from_cells(vec![3u8; 400 * 400]).with_layers(3, 2);
    let (mut w, slot) = one_player(m3);
    w.boat_lv[slot] = 0;
    w.layers[slot] = 0;
    for layer in [2u8, 3, 4, 200] {
        w.views[slot].events.clear();
        w.on_layer(slot, layer);
        let ev = events(&w, slot);
        assert_eq!(ev, vec![(S_REJECT, vec![C_LAYER, 16])], "layer {layer}: disallowed+locked must be REJECT 16 (map first), got {ev:?}");
        assert_eq!(w.layers[slot], 0, "layer {layer}: rejected switch must not move the player");
    }
    // Same layer = silent no-op (no REJECT, no WALLET, no traffic).
    w.layers[slot] = 1;
    w.views[slot].events.clear();
    w.on_layer(slot, 1);
    assert!(events(&w, slot).is_empty(), "same-layer request must be a silent no-op");
    assert_eq!(w.layers[slot], 1);

    // Mask 7 everywhere: layer 2 IS allowed but not free and the
    // player has only boat level 0 (boat_layer(0)=1 < 2): the lock
    // check (17) must fire.
    let m7 = TerrainMap::from_cells(vec![7u8; 400 * 400]).with_layers(3, 2);
    let (mut w, slot) = one_player(m7);
    w.boat_lv[slot] = 0;
    w.layers[slot] = 0;
    w.on_layer(slot, 2);
    assert_eq!(events(&w, slot), vec![(S_REJECT, vec![C_LAYER, 17])], "allowed+locked must be REJECT 17");
    assert_eq!(w.layers[slot], 0);
    // Owning the bay boat unlocks the same request.
    w.boat_lv[slot] = 1;
    w.views[slot].events.clear();
    w.on_layer(slot, 2);
    assert_eq!(w.layers[slot], 2, "unlocked allowed layer must switch");
    assert!(!events(&w, slot).iter().any(|&(op, _)| op == S_REJECT), "no REJECT for a legal switch");
}

#[test]
fn use_cooldown_20_ticks_and_cumulative_total_ignores_spending() {
    let c = core();
    assert_eq!(c.use_.cooldown_ticks, 20, "core contract cooldown");
    let (mut w, slot) = one_player(archipelago_map());
    w.tick = 100;

    // First USE succeeds: S_RESULT(seq, outcome_idx, cumulative total).
    w.on_use(slot, 11);
    let ev = events(&w, slot);
    let (idx1, total1) = match &ev[..] {
        [(op, p)] if *op == S_RESULT => {
            assert_eq!(u32::from_le_bytes(p[0..4].try_into().unwrap()), 11, "seq echoed");
            (u16::from_le_bytes(p[4..6].try_into().unwrap()) as usize,
             u64::from_le_bytes(p[6..14].try_into().unwrap()))
        }
        other => panic!("first USE must be a single S_RESULT, got {other:?}"),
    };
    let reward1 = c.use_.outcomes[idx1].reward;
    assert_eq!(total1, reward1, "first total is exactly the first reward");
    assert_eq!(w.players[slot].as_ref().unwrap().use_total, total1);

    // Spend every cent: the cumulative USE total must be unaffected.
    w.players[slot].as_mut().unwrap().cents = 0;

    // 19 ticks later (< 20): cooldown REJECT 15, total untouched.
    w.tick = 119;
    w.views[slot].events.clear();
    w.on_use(slot, 12);
    assert_eq!(events(&w, slot), vec![(S_REJECT, vec![C_USE, 15])], "USE at +19 ticks must REJECT 15");
    assert_eq!(w.players[slot].as_ref().unwrap().use_total, total1, "rejected USE credits nothing");

    // Exactly 20 ticks later: succeeds; total grows by exactly the
    // new reward, proving spending `cents` never touched it.
    w.tick = 120;
    w.views[slot].events.clear();
    w.on_use(slot, 13);
    let ev = events(&w, slot);
    match &ev[..] {
        [(op, p)] if *op == S_RESULT => {
            let idx2 = u16::from_le_bytes(p[4..6].try_into().unwrap()) as usize;
            let total2 = u64::from_le_bytes(p[6..14].try_into().unwrap());
            assert_eq!(total2, total1 + c.use_.outcomes[idx2].reward, "cumulative total ignores cents spending");
            assert_eq!(total2, w.players[slot].as_ref().unwrap().use_total);
        }
        other => panic!("USE at +20 ticks must succeed, got {other:?}"),
    }
}
