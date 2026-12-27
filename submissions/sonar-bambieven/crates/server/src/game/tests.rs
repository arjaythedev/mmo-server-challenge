//! Game-layer tests: a World driven directly (no sockets). Frames the game
//! pushes for a player land in `views[slot].events` (reliable) and `.unrel`
//! (unreliable tail), so the tests read them from there.

use super::*;
use crate::net::{ConnShared, Outbox};
use sonar::tune::tune;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

fn peer() -> Peer {
    Peer::Tcp(Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) }))
}

/// A world with the Leviathan switched off (its own tests turn it on).
fn plain(map: TerrainMap) -> World {
    let mut w = World::new(7, map);
    w.lev.enabled = false;
    w
}

fn open_world() -> World {
    plain(TerrainMap::open())
}

fn join(w: &mut World, conn: u32, name: &str) -> usize {
    w.add_player(conn, peer(), name);
    w.conn_slot[&conn]
}

/// Put a player somewhere and refresh the grid (the game reads last tick's).
fn put(w: &mut World, slot: usize, x: f32, y: f32) {
    w.xs[slot] = x;
    w.ys[slot] = y;
}

/// One server tick without the network: simulate, rebuild the grid, end.
fn step(w: &mut World) {
    w.simulate();
    w.encode_and_grid();
    w.end_tick();
}

fn frames(buf: &[u8]) -> Vec<(u8, Vec<u8>)> {
    let mut v = Vec::new();
    let used = for_each_frame(buf, |op, p| {
        v.push((op, p.to_vec()));
        true
    })
    .expect("well-formed frames");
    assert_eq!(used, buf.len());
    v
}

/// Take a player's pending reliable frames.
fn events(w: &mut World, slot: usize) -> Vec<(u8, Vec<u8>)> {
    frames(&std::mem::take(&mut w.views[slot].events))
}

/// Take a player's pending unreliable extension frames.
fn unrel(w: &mut World, slot: usize) -> Vec<(u8, Vec<u8>)> {
    frames(&std::mem::take(&mut w.views[slot].unrel))
}

fn of(fs: &[(u8, Vec<u8>)], op: u8) -> Vec<&Vec<u8>> {
    fs.iter().filter(|f| f.0 == op).map(|f| &f.1).collect()
}

fn ext(w: &mut World, slot: usize, op: u8, payload: &[u8]) {
    w.handle(slot, CMsg::Ext { op, payload: payload.to_vec() });
}

fn ping_payload() -> Vec<u8> {
    1u32.to_le_bytes().to_vec()
}

fn fire_payload(aim: u16) -> Vec<u8> {
    let mut p = 1u32.to_le_bytes().to_vec();
    p.extend_from_slice(&aim.to_le_bytes());
    p
}

/// A player standing still at (x, y) with its slot's views drained.
fn spawn_at(w: &mut World, conn: u32, name: &str, x: f32, y: f32) -> usize {
    let s = join(w, conn, name);
    put(w, s, x, y);
    s
}

/// Settle: a tick so the grid knows everyone, then drain every view.
fn settle(w: &mut World) {
    step(w);
    for s in 0..w.views.len() {
        w.views[s].events.clear();
        w.views[s].unrel.clear();
    }
}

fn rd32(p: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(p[at..at + 4].try_into().unwrap())
}
fn rdf(p: &[u8], at: usize) -> f32 {
    f32::from_le_bytes(p[at..at + 4].try_into().unwrap())
}
fn rd16(p: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(p[at..at + 2].try_into().unwrap())
}

/// A map with a slab y in [200, 225), x < 200 and a wall at x >= 400.
fn slab_map() -> TerrainMap {
    let mut cells = vec![1u8; 400 * 400];
    for r in 0..400 {
        for c in 16..400 {
            cells[r * 400 + c] = 0;
        }
    }
    for c in 0..8 {
        cells[8 * 400 + c] = 0;
    }
    TerrainMap::from_cells(cells)
}

// ------------------------------------------------------------ join and vitals

#[test]
fn a_joiner_gets_game_info_after_welcome_and_then_vitals() {
    let mut w = open_world();
    let a = join(&mut w, 1, "ann");
    let ev = frames(&w.views[a].events);
    let ops: Vec<u8> = ev.iter().map(|f| f.0).collect();
    assert_eq!(ops, vec![S_WELCOME, S_HOTSPOT, X_GAME_INFO, X_PROGRESS]);
    let gi = &ev[2].1;
    assert_eq!(gi.len(), 55, "GAME_INFO is 55 bytes");
    assert_eq!(gi[0], GAME_PROTO);
    assert_eq!(rd16(gi, 5), 100, "hp_max");
    w.views[a].events.clear();
    step(&mut w);
    let v = events(&mut w, a);
    let vit = of(&v, X_VITALS);
    assert_eq!(vit.len(), 1);
    let p = vit[0];
    assert_eq!(p.len(), 17);
    assert_eq!(rd16(p, 4), 100, "full HP");
    assert_eq!(p[6], 0, "alive");
    assert_eq!(p[9] as u32, tune().ping_full_ticks, "ping charged");
    // nothing more for a healthy idle player
    step(&mut w);
    assert!(events(&mut w, a).is_empty());
}

#[test]
fn unknown_extension_frames_and_bad_lengths_are_harmless() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 500.0, 500.0);
    settle(&mut w);
    ext(&mut w, a, 0xB7, &[1, 2, 3]);
    ext(&mut w, a, X_PING, &[1, 2]);
    step(&mut w);
    let ev = events(&mut w, a);
    let rej = of(&ev, S_REJECT);
    assert_eq!(rej.len(), 1);
    assert_eq!(rej[0].as_slice(), &[X_PING, R_BAD_INPUT]);
}

// ------------------------------------------------------------ pings

#[test]
fn a_ping_sends_a_wave_and_echoes_only_to_the_pinger() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1400.0, 1000.0); // 400 away: 5 ticks for the wave
    let c = spawn_at(&mut w, 3, "cat", 1000.0, 2800.0); // out of range
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    step(&mut w); // the wave starts this tick
    let ua = unrel(&mut w, a);
    let wave = of(&ua, X_WAVE);
    assert_eq!(wave.len(), 1);
    assert_eq!(wave[0].len(), 17, "WAVE is 17 bytes");
    assert_eq!(wave[0][2] & 0x80, 0x80, "yours");
    assert_eq!(rdf(wave[0], 3), 1000.0);
    // bob is in range but gets no wave and never learns the origin; his
    // PING_PASS comes when the front reaches him (see the ping-pass tests)
    let ub = unrel(&mut w, b);
    assert!(of(&ub, X_WAVE).is_empty(), "bystanders get no sonar WAVE");
    assert!(unrel(&mut w, c).is_empty(), "out of range hears nothing");
    // the echo arrives when the front does: 400 / 80 = 5 ticks after the start
    let mut got = None;
    for k in 1..=8 {
        step(&mut w);
        let u = unrel(&mut w, a);
        if let Some(e) = of(&u, X_ECHO).first() {
            got = Some((k, (*e).clone()));
            break;
        }
    }
    let (k, e) = got.expect("an echo");
    assert_eq!(k, 5, "ticks after the start");
    assert_eq!(e.len(), 15 + 4 + 1, "ECHO is 15 bytes plus the name and the class");
    assert_eq!(e[2], 0, "a player");
    assert_eq!(rd32(&e, 3), w.ids[b]);
    assert_eq!(rdf(&e, 7), 1400.0);
    assert_eq!(&e[15..], &[3, b'b', b'o', b'b', 0]);
    for s in [b, c] {
        assert!(of(&unrel(&mut w, s), X_ECHO).is_empty(), "echoes go to the pinger only");
    }
}

#[test]
fn ping_rules_cooldown_phantom_and_busy() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    // charge is spent at once: a second ping the same tick is a cooldown
    ext(&mut w, a, X_PING, &ping_payload());
    step(&mut w);
    let ev = events(&mut w, a);
    assert_eq!(of(&ev, S_REJECT)[0].as_slice(), &[X_PING, R_COOLDOWN]);
    // recharge: full again after ping_full_ticks (40, or 20 inside the surge)
    for _ in 0..tune().ping_full_ticks {
        step(&mut w);
    }
    w.sg.rej_sec[0][a] = 0;
    ext(&mut w, a, X_PING, &ping_payload());
    assert_eq!(w.sg.pingq.len(), 1, "accepted again after the charge");
    // a phantom can't ping
    w.sg.pingq.clear();
    w.sg.phase[a] = 1;
    w.sg.charge[a] = tune().ping_full_ticks as u8;
    w.sg.rej_sec[0][a] = 0;
    ext(&mut w, a, X_PING, &ping_payload());
    let ev = events(&mut w, a);
    assert_eq!(of(&ev, S_REJECT).last().unwrap().as_slice(), &[X_PING, R_PHANTOM]);
}

#[test]
fn at_most_four_pings_start_a_tick_and_the_queue_is_bounded() {
    let mut w = open_world();
    let mut slots = Vec::new();
    for i in 0..40 {
        slots.push(spawn_at(&mut w, i + 1, &format!("p{i}"), 1000.0 + i as f32, 1000.0));
    }
    settle(&mut w);
    for &s in &slots {
        ext(&mut w, s, X_PING, &ping_payload());
    }
    assert_eq!(w.sg.pingq.len(), tune().ping_queue, "the rest got REJECT busy");
    let busy = slots.iter().filter(|&&s| of(&frames(&w.views[s].events), S_REJECT).iter().any(|r| r[1] == R_BUSY)).count();
    assert_eq!(busy, 40 - tune().ping_queue);
    w.simulate();
    assert_eq!(w.sg.pingq.len(), tune().ping_queue - 4);
}

#[test]
fn a_player_behind_a_wall_is_revealed_by_one_bounce_but_not_by_a_missing_one() {
    let mut w = plain(slab_map());
    let a = spawn_at(&mut w, 1, "ann", 100.0, 100.0);
    let _b = spawn_at(&mut w, 2, "bob", 100.0, 300.0); // behind the slab, bounce off x=400
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    let mut echoes = 0;
    for _ in 0..25 {
        step(&mut w);
        echoes += of(&unrel(&mut w, a), X_ECHO).len();
    }
    assert_eq!(echoes, 1, "bob is found through the bounce");
    // the same ping with bob a phantom: nobody to reveal
    let mut w = plain(slab_map());
    let a = spawn_at(&mut w, 1, "ann", 100.0, 100.0);
    let _b = spawn_at(&mut w, 2, "bob", 100.0, 300.0);
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    let bs = w.conn_slot[&2];
    w.sg.phase[bs] = 1;
    let mut echoes = 0;
    for _ in 0..25 {
        step(&mut w);
        echoes += of(&unrel(&mut w, a), X_ECHO).len();
    }
    assert_eq!(echoes, 0, "phantoms are never revealed");
}

#[test]
fn echoes_per_ping_are_capped() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 3000.0, 3000.0);
    for i in 0..60u32 {
        spawn_at(&mut w, 10 + i, &format!("t{i}"), 3000.0 + 20.0 * i as f32, 3000.0 + 300.0);
    }
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    let mut echoes = 0;
    for _ in 0..30 {
        step(&mut w);
        echoes += of(&unrel(&mut w, a), X_ECHO).len();
    }
    assert_eq!(echoes, tune().echo_max);
}

// ------------------------------------------------------------ fire, damage, death

#[test]
fn a_bullet_flies_hits_and_kills_a_bot_in_three_shots() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bot", 1100.0, 1000.0);
    let c = spawn_at(&mut w, 3, "cat", 1100.0, 1300.0); // hears it, off the line of fire
    settle(&mut w);
    let mut deaths = 0;
    for shot in 1..=3 {
        ext(&mut w, a, X_FIRE, &fire_payload(0)); // along +x
        let mut hit = false;
        for _ in 0..20 {
            step(&mut w);
            let u = unrel(&mut w, a);
            if shot == 1 && of(&u, X_SHOT).len() == 1 {
                let s = of(&u, X_SHOT)[0];
                assert_eq!(s.len(), 17, "SHOT is 17 bytes");
                assert_eq!(rdf(s, 2), 1000.0);
                assert_eq!(rd16(s, 10), 0);
            }
            if let Some(e) = of(&u, X_SHOT_END).first() {
                assert_eq!(e[2], 2, "ended on a player");
                hit = true;
                break;
            }
        }
        assert!(hit, "shot {shot} landed");
        let ev = events(&mut w, b);
        deaths += of(&ev, X_DIED).len();
        if shot < 3 {
            assert_eq!(deaths, 0);
            // wait out the reload
            for _ in 0..tune().fire_cd_ticks {
                step(&mut w);
            }
        }
    }
    assert_eq!(deaths, 1, "dead on the third hit (35 + 35 + 35 >= 100)");
    assert_eq!(w.sg.phase[b], 1);
    assert_eq!(w.states[b], F_PHANTOM, "phantom flag in STATE");
    // the killer was paid, bots get the same frames as anyone
    let ev = events(&mut w, a);
    let xp = of(&ev, X_XP);
    assert_eq!(xp.len(), 1);
    assert_eq!(xp[0][0], 1, "kill");
    let kill = (tune().xp_kill_steps * super::prog::level_step(tune(), 1) as f32).round() as u32;
    assert_eq!(rd16(xp[0], 2) as u32, kill, "xp_kill_steps level steps (playtest-round-13, 1.5 since 2026-12-15)");
    assert_eq!(rd32(xp[0], 8), w.ids[b]);
    // the bystander heard danger from the shots but never saw a position
    let uc = unrel(&mut w, c);
    assert!(of(&uc, X_NOISE).iter().all(|n| n[0] == 1 || n[0] == 0));
    assert!(of(&uc, X_SHOT).is_empty() && of(&uc, X_ECHO).is_empty());
}

#[test]
fn death_is_a_five_second_phantom_then_two_seconds_protected_in_place() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    settle(&mut w);
    w.sg.hp16[b] = 10; // nearly dead
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    for _ in 0..10 {
        step(&mut w);
    }
    assert_eq!(w.sg.phase[b], 1);
    let died = w.sg.until[b] - tune().phantom_ticks;
    let ev = events(&mut w, b);
    let d = of(&ev, X_DIED);
    assert_eq!(d.len(), 1);
    assert_eq!(rd32(d[0], 4), w.ids[a], "killer id");
    assert_eq!(&d[0][8..12], &[3, b'a', b'n', b'n']);
    assert_eq!(rd32(d[0], 12), 0, "xp lost");
    assert_eq!(rd16(d[0], 16), 0, "kills lost");
    assert_eq!(d[0].len(), 18);
    let pos = (w.xs[b], w.ys[b]);
    // cannot fire or ping while a phantom
    ext(&mut w, b, X_FIRE, &fire_payload(0));
    ext(&mut w, b, X_PING, &ping_payload());
    let rj = events(&mut w, b);
    let r = of(&rj, S_REJECT);
    assert_eq!(r.len(), 2);
    assert!(r.iter().all(|r| r[1] == R_PHANTOM));
    // phantoms are skipped by bullets (a shot straight through b)
    for _ in 0..40 {
        step(&mut w);
    }
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    for _ in 0..10 {
        step(&mut w);
    }
    assert_eq!(w.sg.phase[b], 1, "still a phantom and unhurt");
    // 100 ticks after the death: protected, full HP, same place
    while w.tick < died + tune().phantom_ticks {
        step(&mut w);
    }
    assert_eq!(w.sg.phase[b], 1);
    step(&mut w);
    assert_eq!(w.sg.phase[b], 2);
    assert_eq!(w.states[b], F_PROTECTED);
    assert_eq!(w.sg.hp16[b], 100 * 16);
    assert_eq!((w.xs[b], w.ys[b]), pos, "rematerializes in place");
    // protected: bullets pass
    for _ in 0..tune().fire_cd_ticks {
        step(&mut w);
    }
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    for _ in 0..10 {
        step(&mut w);
    }
    assert_eq!(w.sg.hp16[b], 100 * 16, "protected players are not hit");
    // then back to normal after protect_ticks
    while w.sg.phase[b] == 2 {
        step(&mut w);
    }
    assert_eq!(w.states[b], 0);
    assert!(w.tick <= died + tune().phantom_ticks + tune().protect_ticks + 2);
}

#[test]
fn use_is_headless_exact_reply_and_nothing_else() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1050.0, 1000.0);
    settle(&mut w);
    let _ = (events(&mut w, a), events(&mut w, b), unrel(&mut w, a), unrel(&mut w, b));
    w.handle(a, CMsg::Use { seq: 9 });
    let ev = events(&mut w, a);
    assert_eq!(of(&ev, S_RESULT).len(), 1, "RESULT answers");
    assert_eq!(ev.len(), 1, "and nothing else: no XP frame");
    assert_eq!(w.sg.xp[a], 0, "no XP");
    // 1 s cooldown: too early is REJECT 15, no RESULT
    w.handle(a, CMsg::Use { seq: 10 });
    let ev = events(&mut w, a);
    assert_eq!(of(&ev, S_REJECT).len(), 1);
    assert!(of(&ev, S_RESULT).is_empty());
    // a full cooldown later it answers again and the balance accumulates exactly
    let mut total = w.players[a].as_ref().unwrap().use_total;
    for _ in 0..core().use_.cooldown_ticks {
        step(&mut w);
    }
    let _ = (events(&mut w, a), unrel(&mut w, a), unrel(&mut w, b), events(&mut w, b));
    w.handle(a, CMsg::Use { seq: 11 });
    let ev = events(&mut w, a);
    let res = of(&ev, S_RESULT);
    assert_eq!(res.len(), 1);
    total += core().use_.outcomes[rd16(res[0], 4) as usize].reward;
    assert_eq!(w.players[a].as_ref().unwrap().use_total, total);
    // nobody hears or is told anything: no NOISE to the neighbour, no XP, no Leviathan hearing
    w.lev.hear = (0, 0.0, 0.0, 0);
    w.handle(b, CMsg::Use { seq: 1 });
    let evb = events(&mut w, b);
    assert!(of(&evb, X_XP).is_empty() && w.sg.xp[b] == 0);
    for _ in 0..30 {
        step(&mut w);
        assert!(of(&unrel(&mut w, a), X_NOISE).is_empty(), "no NOISE");
        let _ = events(&mut w, a);
    }
    assert_eq!(w.lev.hear.0, 0, "the Leviathan hears nothing");
    // a phantom's USE is answered the same way
    w.sg.phase[a] = 1;
    w.states[a] = F_PHANTOM;
    for _ in 0..core().use_.cooldown_ticks {
        step(&mut w);
    }
    let _ = events(&mut w, a);
    w.handle(a, CMsg::Use { seq: 12 });
    assert_eq!(of(&events(&mut w, a), S_RESULT).len(), 1);
}

#[test]
fn the_signal_surge_gives_no_xp_bonus_and_no_ping_recharge_bonus() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    settle(&mut w);
    let (hx, hy) = (w.hotspot.x as f32, w.hotspot.y as f32);
    put(&mut w, a, hx + 50.0, hy);
    w.handle(a, CMsg::Use { seq: 1 });
    let ev = events(&mut w, a);
    let i = rd16(of(&ev, S_RESULT)[0], 4) as usize;
    let _ = i;
    assert!(of(&ev, X_XP).is_empty(), "a USE gives no XP, in the Surge or out of it");
    assert_eq!(w.sg.xp[a], 0);
    // playtest-round-14: the Surge no longer speeds up the ping; half the full time inside it is half a charge
    w.sg.charge[a] = 0;
    w.sg.ensure_active(a);
    for _ in 0..tune().ping_full_ticks / 2 {
        put(&mut w, a, hx + 50.0, hy);
        step(&mut w);
    }
    assert_eq!(w.sg.charge[a] as u32, tune().ping_full_ticks / 2, "no 2x ping recharge in the Surge");
}

#[test]
fn health_regenerates_after_five_quiet_seconds() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    settle(&mut w);
    w.sg.hp16[a] = 50 * 16;
    w.sg.last_dmg[a] = w.tick;
    w.sg.ensure_active(a);
    for _ in 0..tune().regen_delay_ticks - 1 {
        step(&mut w);
    }
    assert_eq!(w.sg.hp16[a], 50 * 16, "no regeneration inside the delay");
    for _ in 0..20 {
        step(&mut w);
    }
    // 10 HP a second: 20 ticks after the delay is about 10 HP
    let hp = w.sg.hp16[a] / 16;
    assert!((59..=61).contains(&hp), "hp {hp}");
}

#[test]
fn bullets_stop_at_walls_and_the_shooter_is_told() {
    let mut w = plain(slab_map());
    let a = spawn_at(&mut w, 1, "ann", 300.0, 100.0);
    let b = spawn_at(&mut w, 2, "bob", 350.0, 150.0); // hears the impact
    settle(&mut w);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    let mut ended = None;
    let mut heard = false;
    for _ in 0..20 {
        step(&mut w);
        let u = unrel(&mut w, a);
        if let Some(e) = of(&u, X_SHOT_END).first() {
            ended = Some(e[2]);
            break;
        }
        heard |= !of(&unrel(&mut w, b), X_NOISE).is_empty();
    }
    assert_eq!(ended, Some(1), "wall at x = 400");
    let ub = unrel(&mut w, b);
    assert!(heard || !of(&ub, X_NOISE).is_empty());
    assert!(of(&ub, X_NOISE).iter().all(|n| n[0] == 0) || ub.is_empty(), "wall impacts are inert noise");
    assert_eq!(w.sg.bl.len(), 0);
}

#[test]
fn bullets_of_a_disconnected_shooter_still_kill_and_credit_nobody() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    settle(&mut w);
    w.sg.hp16[b] = 10;
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    w.remove_player(a);
    for _ in 0..10 {
        step(&mut w);
    }
    let ev = events(&mut w, b);
    let d = of(&ev, X_DIED);
    assert_eq!(d.len(), 1);
    assert_eq!(rd32(d[0], 4), 0, "no killer");
    assert_eq!(d[0].len(), 9 + 6, "empty name, then xp and kills lost");
}

#[test]
fn fire_rules_reload_budget_and_spam() {
    let mut w = open_world();
    let mut slots = Vec::new();
    for i in 0..40u32 {
        slots.push(spawn_at(&mut w, i + 1, &format!("p{i}"), 100.0 + 60.0 * i as f32, 5000.0));
    }
    settle(&mut w);
    for &s in &slots {
        ext(&mut w, s, X_FIRE, &fire_payload(16384)); // straight down
    }
    assert_eq!(w.sg.bl.len(), tune().bullet_spawns_per_tick);
    let busy = slots.iter().filter(|&&s| of(&frames(&w.views[s].events), S_REJECT).iter().any(|r| r[1] == R_BUSY)).count();
    assert_eq!(busy, 40 - tune().bullet_spawns_per_tick);
    // reload: firing again at once is a cooldown reject
    let s = slots[0];
    w.views[s].events.clear();
    ext(&mut w, s, X_FIRE, &fire_payload(0));
    assert_eq!(of(&events(&mut w, s), S_REJECT)[0].as_slice(), &[X_FIRE, R_COOLDOWN]);
    // spam: more than 8 attempts a second are dropped silently (one REJECT a second at most)
    let s = slots[1];
    w.views[s].events.clear();
    for _ in 0..30 {
        ext(&mut w, s, X_FIRE, &fire_payload(0));
    }
    assert!(of(&events(&mut w, s), S_REJECT).len() <= 1);
}

// ------------------------------------------------------------ noise

// ------------------------------------------------------------ social

#[test]
fn the_leaderboard_ranks_by_xp_and_every_player_learns_their_rank() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 1000.0);
    let c = spawn_at(&mut w, 3, "cat", 5000.0, 1000.0);
    settle(&mut w);
    w.sg.xp[a] = 5;
    w.sg.xp[b] = 50;
    w.sg.xp[c] = 20;
    let lbt = tune().leaderboard_ticks;
    let mut ranks = [0u32; 3];
    for _ in 0..2 * lbt {
        step(&mut w);
        for (k, &s) in [a, b, c].iter().enumerate() {
            if let Some(r) = of(&events(&mut w, s), X_RANK).first() {
                ranks[k] = rd32(r, 0);
            }
        }
    }
    assert_eq!(ranks, [3, 1, 2]);
}

#[test]
fn leaderboard_frame_lists_the_top_players() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 1000.0);
    settle(&mut w);
    w.sg.xp[a] = 5;
    w.sg.xp[b] = 50;
    let lbt = tune().leaderboard_ticks;
    while w.tick % lbt != lbt / 2 {
        w.tick += 1;
    }
    w.simulate();
    let bf = frames(&w.bcast);
    let p = of(&bf, X_LEADERBOARD)[0];
    assert_eq!(p[0], 2);
    assert_eq!(rd32(p, 1), w.ids[b], "first place");
    assert_eq!(rd32(p, 5), 50);
}

#[test]
fn a_joining_player_gets_the_leaderboard_at_once() {
    // BUG-17: the leaderboard is broadcast every `leaderboard_ticks` (10 s), so a new player saw an empty one until then
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    settle(&mut w);
    w.sg.xp[a] = 50;
    let (lbt, every) = (tune().leaderboard_ticks, tune().rank_every_ticks);
    for _ in 0..every {
        step(&mut w); // one rank pass, and no broadcast yet
    }
    assert!(w.tick < lbt / 2, "the test must join before the first leaderboard broadcast");
    let b = join(&mut w, 2, "bob");
    let ev = events(&mut w, b);
    let lb = of(&ev, X_LEADERBOARD);
    assert_eq!(lb.len(), 1, "the leaderboard comes with the join frames");
    assert_eq!(lb[0][0], 1, "one player ranked so far");
    assert_eq!(rd32(lb[0], 1), w.ids[a], "first place");
    assert_eq!(rd32(lb[0], 5), 50);
}

#[test]
fn the_kill_feed_batches_names_for_everyone() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    settle(&mut w);
    w.sg.hp16[b] = 10;
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    let mut feed = None;
    for _ in 0..40 {
        w.simulate();
        if let Some(p) = of(&frames(&w.bcast), X_KILL_FEED).first() {
            feed = Some((*p).clone());
        }
        w.encode_and_grid();
        w.end_tick();
    }
    let p = feed.expect("a kill feed");
    assert_eq!(p[0], 1);
    let mut want = vec![3, b'a', b'n', b'n', 3, b'b', b'o', b'b', 0];
    want.extend_from_slice(&w.ids[a].to_le_bytes());
    want.extend_from_slice(&w.ids[b].to_le_bytes());
    assert_eq!(&p[1..], &want[..], "starter torpedo: weapon 0, class 0, then killer and victim ids");
}

// ------------------------------------------------------------ the fan-out sees the flags

#[test]
fn a_phantom_shows_in_everyones_state_records() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1030.0, 1000.0);
    settle(&mut w);
    w.sg.hp16[b] = 10;
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    for _ in 0..10 {
        step(&mut w);
    }
    let k = w.grid.gpos[b] as usize;
    assert_eq!(w.grid.blk[k][12], F_PHANTOM);
}

/// Worst-case cost of a ping start: 600 players in range on a map with 20%
/// scattered blocked cells (most candidates need a bounce search).
/// `cargo test --release bench_ping -- --ignored --nocapture`
#[test]
#[ignore]
fn bench_ping() {
    let mut rng = sonar::rng::SplitMix64(5);
    let mut cells = vec![1u8; 400 * 400];
    for c in cells.iter_mut() {
        if rng.f64() < 0.20 {
            *c = 0;
        }
    }
    let mut w = plain(TerrainMap::from_cells(cells));
    let mut slots = Vec::new();
    for i in 0..700u32 {
        let s = join(&mut w, i + 1, &format!("p{i}"));
        let (x, y) = (5000.0 + (rng.f64() as f32 - 0.5) * 2400.0, 5000.0 + (rng.f64() as f32 - 0.5) * 2400.0);
        put(&mut w, s, x, y);
        slots.push(s);
    }
    settle(&mut w);
    let mut ns = 0u128;
    let n = 50;
    for _ in 0..n {
        for &s in &slots[..4] {
            w.sg.charge[s] = tune().ping_full_ticks as u8;
            ext(&mut w, s, X_PING, &ping_payload());
            w.sg.rej_sec[0][s] = 0;
        }
        let t0 = std::time::Instant::now();
        w.process_pings();
        ns += t0.elapsed().as_nanos();
        for s in 0..w.views.len() {
            w.views[s].unrel.clear();
        }
        w.sg.ring.iter_mut().for_each(|r| r.clear());
        w.end_tick();
    }
    println!("4 pings starting in one tick, 512 candidates each, 20% scattered walls: {:.2} ms", ns as f64 / n as f64 / 1e6);
}

#[test]
fn a_kill_pays_one_level_step_at_the_victims_level_with_or_without_the_surge() {
    for surge in [false, true] {
        let mut w = open_world();
        let (hx, hy) = (w.hotspot.x as f32, w.hotspot.y as f32);
        let (ax, ay) = if surge { (hx, hy) } else { (1000.0, 1000.0) };
        let a = spawn_at(&mut w, 1, "ann", ax, ay);
        let b = spawn_at(&mut w, 2, "bob", ax + 100.0, ay);
        settle(&mut w);
        w.sg.hp16[b] = 10;
        w.sg.xp[b] = 300;
        w.sg.kills[b] = 4;
        ext(&mut w, a, X_FIRE, &fire_payload(0));
        for _ in 0..10 {
            step(&mut w);
        }
        // playtest-round-13: one level's worth at the victim's level (bob is level 1: 45 XP), not half its XP
        let want = (tune().xp_kill_steps * super::prog::level_step(tune(), 1) as f32).round() as u32;
        assert_eq!(super::prog::level_step(tune(), 1), tune().prog_xp[1]);
        let xp = events(&mut w, a);
        let xp = of(&xp, X_XP)[0].clone();
        assert_eq!(rd16(&xp, 2), want as u16, "surge {surge}: no doubling");
        assert_eq!(xp[1], 0);
        let d = events(&mut w, b);
        let d = of(&d, X_DIED)[0].clone();
        assert_eq!(rd32(&d, 12), 300, "DIED carries the xp lost");
        assert_eq!(rd16(&d, 16), 4, "and the kills lost");
        assert_eq!(w.sg.xp[b], 0);
    }
}

#[test]
fn pings_skip_players_in_the_floodlights_and_spend_the_budget_farther_out() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 3000.0, 3000.0);
    let mut near_ids = Vec::new();
    for i in 0..60u32 {
        let s = spawn_at(&mut w, 10 + i, &format!("n{i}"), 3000.0 + 80.0 + (i % 10) as f32 * 5.0, 3000.0 + (i / 10) as f32 * 5.0);
        near_ids.push(w.ids[s]);
    }
    let mut far_ids = Vec::new();
    for i in 0..40u32 {
        let s = spawn_at(&mut w, 100 + i, &format!("f{i}"), 3000.0 + 300.0 + i as f32 * 10.0, 3000.0);
        far_ids.push(w.ids[s]);
    }
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    let mut got = Vec::new();
    for _ in 0..30 {
        step(&mut w);
        for e in of(&unrel(&mut w, a), X_ECHO) {
            got.push(rd32(e, 3));
        }
    }
    assert_eq!(got.len(), tune().echo_max, "the whole budget is used");
    assert!(got.iter().all(|id| far_ids.contains(id)), "only players outside the floodlight are echoed");
    assert!(got.iter().all(|id| !near_ids.contains(id)));
    // nearest first: the 32 nearest of the far ones
    let mut want = far_ids.clone();
    want.truncate(tune().echo_max);
    let mut g = got.clone();
    g.sort();
    want.sort();
    assert_eq!(g, want);
}

#[test]
fn rank_is_live_and_only_sent_when_it_changes() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 1000.0);
    let c = spawn_at(&mut w, 3, "cat", 5000.0, 1000.0);
    settle(&mut w);
    let ranks = |w: &mut World, ticks: u32| -> Vec<[Option<u32>; 3]> {
        let mut out = Vec::new();
        for _ in 0..ticks {
            step(w);
            let mut row = [None; 3];
            for (k, &s) in [a, b, c].iter().enumerate() {
                if let Some(r) = of(&events(w, s), X_RANK).first() {
                    assert_eq!(rd32(r, 4), 3, "total");
                    row[k] = Some(rd32(r, 0));
                }
            }
            out.push(row);
        }
        out
    };
    // the first ranks arrive within a second
    w.sg.xp[a] = 5;
    w.sg.xp[b] = 50;
    w.sg.xp[c] = 20;
    let first = ranks(&mut w, tune().rank_every_ticks * 2);
    let last = |k: usize, rows: &[[Option<u32>; 3]]| rows.iter().rev().find_map(|r| r[k]);
    assert_eq!([last(0, &first), last(1, &first), last(2, &first)], [Some(3), Some(1), Some(2)]);
    // nothing changes: nothing is sent
    let quiet = ranks(&mut w, 100);
    assert!(quiet.iter().all(|r| r.iter().all(|x| x.is_none())), "no RANK without a change");
    // ann overtakes everyone: she is told 1, bob 2, cat 3, each within a second
    w.sg.xp[a] = 500;
    let moved = ranks(&mut w, tune().rank_every_ticks * 2);
    assert_eq!([last(0, &moved), last(1, &moved), last(2, &moved)], [Some(1), Some(2), Some(3)]);
    let sends: usize = moved.iter().map(|r| r.iter().flatten().count()).sum();
    assert_eq!(sends, 3, "one RANK each, no repeats");
}

// ------------------------------------------------------------ the Leviathan

fn lev_world() -> World {
    let mut w = World::new(7, TerrainMap::open());
    w.lev.enabled = true;
    w.lev.skip_whirl = true;
    // the Sea Serpent's own tests: no kind rotation between surfacings
    w.lev.force_kind = Some(super::lev::SERPENT);
    w
}

fn hot(w: &World) -> (f32, f32) {
    (w.hotspot.x as f32, w.hotspot.y as f32)
}

/// +1 / -1: the way from the hotspot toward the middle of the world on x.
fn inward(w: &World) -> f32 {
    if hot(w).0 < 5000.0 { 1.0 } else { -1.0 }
}

fn bcast_ops(w: &World, op: u8) -> Vec<Vec<u8>> {
    of(&frames(&w.bcast), op).into_iter().cloned().collect()
}

#[test]
fn it_surfaces_at_the_hotspot_and_resurfaces_healed_at_every_jump() {
    let mut w = lev_world();
    w.simulate();
    let ev = bcast_ops(&w, X_LEV_EVENT);
    assert_eq!(ev.len(), 1);
    assert_eq!(ev[0][0], 0, "surfaced");
    assert_eq!((rdf(&ev[0], 1), rdf(&ev[0], 5)), hot(&w));
    assert!(w.lev.alive);
    assert_eq!(w.lev.hp, tune().lev_hp);
    assert!((w.lev.x - hot(&w).0).hypot(w.lev.y - hot(&w).1) <= tune().lev_speed + 0.01, "within a step of the lair");
    // hurt it, then the hotspot jumps
    w.end_tick();
    w.lev.hp = 100;
    let old = hot(&w);
    w.tick = sonar::core::core().hotspot.every_ticks;
    w.simulate();
    let new = hot(&w);
    assert_ne!(old, new);
    let ev = bcast_ops(&w, X_LEV_EVENT);
    assert_eq!(ev.iter().map(|e| e[0]).collect::<Vec<_>>(), vec![2, 0], "dived, then surfaced");
    assert_eq!((rdf(&ev[1], 1), rdf(&ev[1], 5)), new);
    assert_eq!(w.lev.hp, tune().lev_hp, "full HP again");
    assert!((w.lev.x - new.0).hypot(w.lev.y - new.1) <= tune().lev_speed + 0.01);
    // a joiner is told it is there
    let a = join(&mut w, 1, "ann");
    assert!(of(&frames(&w.views[a].events), X_LEV_EVENT).len() == 1);
}

#[test]
fn it_follows_a_ping_within_its_leash_and_circles_when_all_is_quiet() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + dir * 800.0, hy);
    settle(&mut w);
    // quiet: it circles the lair at about lev_orbit
    for _ in 0..150 {
        step(&mut w);
    }
    let r = ((w.lev.x - hx).powi(2) + (w.lev.y - hy).powi(2)).sqrt();
    assert!((r - tune().lev_orbit).abs() < 40.0, "circling at {r}");
    let before = w.lev.x;
    ext(&mut w, a, X_PING, &ping_payload());
    for _ in 0..80 {
        step(&mut w);
        w.views[a].unrel.clear();
        w.views[a].events.clear();
    }
    // the ping was 800 away: inside its hearing only after it came closer, so
    // it heads for the pinger side of the lair and stops at the leash
    let r = ((w.lev.x - hx).powi(2) + (w.lev.y - hy).powi(2)).sqrt();
    assert!(r <= tune().lev_leash + 0.5, "leash {r}");
    let _ = before;
    // a noise nearer than lev_hear pulls it: shots count
    let (lx, ly) = (w.lev.x, w.lev.y);
    let b = spawn_at(&mut w, 2, "bob", lx + dir * 300.0, ly + 200.0);
    settle(&mut w);
    let d0 = (w.lev.x - w.xs[b]).hypot(w.lev.y - w.ys[b]);
    ext(&mut w, b, X_FIRE, &fire_payload(0));
    // (it turns at a set rate now, so give it time to come about)
    for _ in 0..60 {
        step(&mut w);
    }
    let d1 = (w.lev.x - w.xs[b]).hypot(w.lev.y - w.ys[b]);
    assert!(d1 < d0 || r > tune().lev_leash - 5.0, "closer to the shot: {d0} -> {d1}");
}

#[test]
fn it_steers_toward_a_ping_it_can_hear() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    // 700 units from the lair centre along x: within lev_hear of it
    let a = spawn_at(&mut w, 1, "ann", hx + dir * 700.0, hy);
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    for _ in 0..30 {
        step(&mut w);
    }
    assert!((w.lev.x - hx) * dir > 100.0, "moved toward the pinger: {}", (w.lev.x - hx) * dir);
    assert!(((w.lev.x - hx).powi(2) + (w.lev.y - hy).powi(2)).sqrt() <= tune().lev_leash + 0.5);
}

#[test]
fn the_bite_winds_up_for_12_ticks_deals_60_and_skips_phantoms_and_protected() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + dir * 80.0, hy);
    settle(&mut w);
    // wait for the wind-up to start
    let mut started = None;
    for _ in 0..10 {
        step(&mut w);
        if w.lev.state == 1 {
            started = Some(w.lev.windup_end);
            break;
        }
    }
    let end = started.expect("a wind-up starts when someone is in range");
    assert_eq!(end - (w.tick - 1), tune().lev_windup_ticks, "12 ticks");
    let full = 100 * 16;
    while w.tick < end {
        assert_eq!(w.sg.hp16[a], full, "no damage during the wind-up");
        step(&mut w);
    }
    assert_eq!(w.sg.hp16[a], full, "the bite lands on the tick after the wind-up ends");
    step(&mut w);
    assert_eq!(w.sg.hp16[a], full - tune().lev_bite_damage * 16, "one bite: lev_bite_damage");
    // protected and phantom players are never bitten
    for phase in [1u8, 2] {
        w.sg.phase[a] = phase;
        w.sg.until[a] = w.tick + 1000;
        w.sg.hp16[a] = full;
        for _ in 0..80 {
            step(&mut w);
            assert_eq!(w.lev.state, 0, "no wind-up at phase {phase}");
        }
        assert_eq!(w.sg.hp16[a], full);
    }
}

#[test]
fn two_bites_kill_and_the_recap_names_the_leviathan() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + dir * 80.0, hy);
    settle(&mut w);
    w.sg.hp16[a] = 50 * 16;
    let mut died = None;
    let mut feed = None;
    for _ in 0..80 {
        w.simulate();
        if let Some(f) = bcast_ops(&w, X_KILL_FEED).first() {
            feed = Some(f.clone());
        }
        w.encode_and_grid();
        w.end_tick();
        if let Some(d) = of(&events(&mut w, a), X_DIED).first() {
            died = Some((*d).clone());
        }
    }
    let d = died.expect("bitten to death");
    assert_eq!(rd32(&d, 4), 0xFFFF_FFFF, "killer id");
    assert_eq!(&d[8..20], b"\x0bThe Serpent");
    assert_eq!(w.sg.phase[a], 1, "phase-out like any death");
    let f = feed.expect("kill feed");
    let mut want = b"\x0bThe Serpent\x03ann\x74".to_vec();
    want.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
    want.extend_from_slice(&w.ids[a].to_le_bytes());
    assert_eq!(&f[1..], &want[..], "weapon 4, class 7, Leviathan killer id");
}

#[test]
fn bug12_a_killing_bite_delivers_leviathan_state_2_to_the_victim_with_the_died_frame() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + dir * 80.0, hy);
    settle(&mut w);
    w.sg.hp16[a] = 50 * 16;
    let mut checked = false;
    for _ in 0..80 {
        step(&mut w);
        let died = !of(&events(&mut w, a), X_DIED).is_empty();
        let u = unrel(&mut w, a);
        if died {
            let lev = of(&u, X_LEVIATHAN);
            assert!(lev.iter().any(|f| f[0] == 2), "the victim gets the lunge frame in the tick it dies");
            assert_eq!(lev.len(), 1, "exactly one LEVIATHAN frame");
            checked = true;
            break;
        }
    }
    assert!(checked, "bitten to death");
}

#[test]
fn bullets_hurt_it_and_end_with_reason_3() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + dir * 300.0, hy);
    settle(&mut w);
    let aim = if dir > 0.0 { 32768u32 } else { 0 } as u16; // toward the lair along x
    let aim = if dir > 0.0 { aim } else { 0 };
    ext(&mut w, a, X_FIRE, &fire_payload(aim));
    let mut end = None;
    let mut hit = None;
    for _ in 0..30 {
        step(&mut w);
        let u = unrel(&mut w, a);
        if let Some(e) = of(&u, X_SHOT_END).first() {
            end = Some(e[2]);
        }
        if let Some(h) = of(&u, X_LEV_HIT).first() {
            hit = Some(((**h)[0..2].to_vec(), (**h)[2..4].to_vec(), (**h)[4..6].to_vec()));
        }
        if end.is_some() {
            break;
        }
    }
    assert_eq!(end, Some(3), "SHOT_END reason 3");
    assert_eq!(w.lev.hp, tune().lev_hp - 35);
    let (hp, max, pot) = hit.expect("LEV_HIT");
    assert_eq!(u16::from_le_bytes(hp.try_into().unwrap()) as u32, tune().lev_hp - 35);
    assert_eq!(u16::from_le_bytes(max.try_into().unwrap()) as u32, tune().lev_hp);
    // playtest-round-11/13: potential XP on a kill = this shooter's pool (by level) × its share of HP max
    let want = (super::lev::lev_pool(tune(), 1) * 35.0 / tune().lev_hp as f32).round() as u16;
    assert!(want > 0);
    assert_eq!(u16::from_le_bytes(pot.try_into().unwrap()), want);
}

#[test]
fn potential_xp_grows_with_each_hit_and_matches_the_pay_when_one_player_kills_it() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 900.0 * dir, hy);
    settle(&mut w);
    let max = w.lev.hp_max;
    let mut last = 0u16;
    for _ in 0..3 {
        w.lev_damage(a, hx, hy, 35 * 16);
        let u = unrel(&mut w, a);
        let h = of(&u, X_LEV_HIT);
        let f = h.last().expect("LEV_HIT");
        assert_eq!(f.len(), 6, "hp, hp_max, potential");
        let p = u16::from_le_bytes([f[4], f[5]]);
        assert!(p > last, "grows: {p} after {last}");
        last = p;
    }
    // dealing all of it: the potential is the whole scaled pool (what a solo kill pays before the last-hit bonus)
    let pool = super::lev::lev_pool(tune(), w.pg.level[a]);
    assert_eq!(super::lev::lev_potential(tune(), w.pg.level[a], max, max), pool.round() as u16);
}

#[test]
fn the_kill_splits_the_pool_by_damage_with_a_bonus_and_it_stays_dead_until_the_jump() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 900.0 * dir, hy);
    let b = spawn_at(&mut w, 2, "bob", hx + 900.0 * dir, hy + 100.0);
    settle(&mut w);
    w.lev.hp = 105;
    w.lev_damage(a, hx, hy, 35 * 16);
    w.lev_damage(a, hx, hy, 35 * 16);
    assert!(w.lev.alive);
    w.lev_damage(b, hx, hy, 35 * 16);
    assert!(!w.lev.alive, "dead at 0 HP");
    // ann 70 of 105, bob 35 of 105 plus 25% of the pool for the last hit
    let pool = super::lev::lev_pool(tune(), 1); // both level 1
    let xa = of(&events(&mut w, a), X_XP).iter().map(|f| (f[0], rd16(f, 2) as u32)).collect::<Vec<_>>();
    let xb = of(&events(&mut w, b), X_XP).iter().map(|f| (f[0], rd16(f, 2) as u32)).collect::<Vec<_>>();
    assert_eq!(xa, vec![(2, (pool * 70.0 / 105.0) as u32)]);
    assert_eq!(xb, vec![(2, (pool * 35.0 / 105.0) as u32 + (pool * 0.25) as u32)]);
    let ev = bcast_ops(&w, X_LEV_EVENT);
    assert_eq!(ev.last().unwrap()[0], 1, "killed event");
    assert_eq!(&ev.last().unwrap()[9..], b"\x03bob");
    // gone until the next jump: no frames, no bites
    w.end_tick();
    for _ in 0..50 {
        step(&mut w);
        assert!(of(&unrel(&mut w, a), X_LEVIATHAN).is_empty());
    }
    assert!(!w.lev.alive);
    w.tick = sonar::core::core().hotspot.every_ticks;
    w.simulate();
    assert!(w.lev.alive);
    assert_eq!(w.lev.hp, w.lev.hp_max, "full again");
    assert!(w.lev.hp_max >= tune().lev_hp, "a very fast kill raises it, never lowers it");
}

#[test]
fn calls_come_at_random_intervals_between_the_bounds_as_swim_noise_type_3() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 500.0 * dir, hy);
    settle(&mut w);
    let mut ticks = Vec::new();
    let mut deep = 0;
    // up to just before the first relocation (and its departure swim keeps the same cadence)
    while w.tick < sonar::core::core().hotspot.every_ticks - 5 {
        step(&mut w);
        for n in of(&unrel(&mut w, a), X_NOISE) {
            match n[0] {
                2 => deep += 1,
                3 => ticks.push(w.tick),
                t => panic!("unexpected noise type {t}"),
            }
        }
        w.sg.hp16[a] = 1600;
    }
    assert_eq!(deep, 0, "no deep call except at a relocation");
    let t = tune();
    assert!(ticks.len() >= 14, "{ticks:?}");
    let gaps: Vec<u32> = ticks.windows(2).map(|p| p[1] - p[0]).collect();
    assert!(gaps.iter().all(|g| (t.lev_call_min_ticks..=t.lev_call_max_ticks).contains(g)), "{gaps:?}");
    assert!(gaps.iter().any(|g| *g != gaps[0]), "not a fixed interval: {gaps:?}");
    // deterministic: the same world gives the same schedule
    let mut w2 = lev_world();
    let a2 = spawn_at(&mut w2, 1, "ann", hx + 500.0 * dir, hy);
    settle(&mut w2);
    let mut again = Vec::new();
    while w2.tick < sonar::core::core().hotspot.every_ticks - 5 {
        step(&mut w2);
        again.extend(of(&unrel(&mut w2, a2), X_NOISE).iter().filter(|n| n[0] == 3).map(|_| w2.tick));
        w2.sg.hp16[a2] = 1600;
    }
    assert_eq!(ticks, again);
}

#[test]
fn ac1_the_deep_call_is_once_per_relocation_the_swim_sound_only_within_900() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let far = spawn_at(&mut w, 1, "far", hx + 1500.0 * dir, hy);
    let near = spawn_at(&mut w, 2, "near", hx + 500.0 * dir, hy + 400.0);
    settle(&mut w);
    // a relocation (to the same spot): one deep call to both (within 2500)
    w.lev.period = u64::MAX;
    step(&mut w);
    let tf: Vec<u8> = of(&unrel(&mut w, far), X_NOISE).iter().map(|p| p[0]).collect();
    let tn: Vec<u8> = of(&unrel(&mut w, near), X_NOISE).iter().map(|p| p[0]).collect();
    assert_eq!(tf, vec![2]);
    assert_eq!(tn, vec![2]);
    let (mut f, mut n) = (Vec::new(), Vec::new());
    for _ in 0..200 {
        step(&mut w);
        f.extend(of(&unrel(&mut w, far), X_NOISE).iter().map(|p| p[0]));
        n.extend(of(&unrel(&mut w, near), X_NOISE).iter().map(|p| p[0]));
        w.sg.hp16.iter_mut().for_each(|h| *h = 1600);
    }
    assert!(f.is_empty(), "beyond 900 nothing is heard between relocations: {f:?}");
    assert!(!n.is_empty() && n.iter().all(|t| *t == 3 || *t == 4), "{n:?}");
    assert!(n.contains(&3));
}

#[test]
fn ac8_a_locked_on_player_is_held_for_the_pursuit_minimum() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 500.0 * dir, hy + 200.0);
    let b = spawn_at(&mut w, 2, "bob", hx + 500.0 * dir, hy - 500.0);
    settle(&mut w);
    let min = tune().lev_pursuit_min_ticks;
    w.sg.charge[a] = 250;
    ext(&mut w, a, X_PING, &ping_payload());
    for _ in 0..3 {
        step(&mut w);
    }
    assert_eq!(w.lev.pt, (a as u32, w.ids[a]), "locked on ann");
    let until = w.lev.pursue_until;
    assert!(until >= w.tick + min - 4 && until <= w.tick + min, "held for {min}");
    // bob makes a louder, closer-to-it noise far from the lock: ignored while it is held
    put(&mut w, b, hx + 100.0 * dir, hy - 100.0);
    fresh(&mut w, b);
    let mut closing = f32::MAX;
    while w.tick + 1 < until {
        w.sg.charge[b] = 250;
        ext(&mut w, b, X_PING, &ping_payload());
        step(&mut w);
        w.sg.hp16.iter_mut().for_each(|h| *h = 1600);
        assert_eq!(w.lev.pt, (a as u32, w.ids[a]), "still ann at tick {}", w.tick);
        assert!(w.lev.pursue_until == until);
        closing = closing.min(((w.xs[a] - w.lev.x).powi(2) + (w.ys[a] - w.lev.y).powi(2)).sqrt());
    }
    assert!(closing < 450.0, "it swam toward ann ({closing})");
    // the target phasing out frees it at once
    let mut w2 = lev_world();
    let a2 = spawn_at(&mut w2, 1, "ann", hx + 500.0 * dir, hy + 200.0);
    settle(&mut w2);
    w2.sg.charge[a2] = 250;
    ext(&mut w2, a2, X_PING, &ping_payload());
    for _ in 0..3 {
        step(&mut w2);
    }
    assert!(w2.lev.pursue_until > w2.tick);
    w2.sg.phase[a2] = 1;
    w2.states[a2] = F_PHANTOM;
    step(&mut w2);
    assert_eq!(w2.lev.pursue_until, 0, "released when the target phases out");
}

#[test]
fn ac9_it_dives_through_the_eye_part_by_part_and_emerges_head_first() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let t = tune();
    let every = sonar::core::core().hotspot.every_ticks;
    let (dive, pool) = (t.lev_dive_ticks, t.lev_pool_ticks);
    let a = spawn_at(&mut w, 1, "ann", hx + 700.0 * dir, hy);
    settle(&mut w);
    w.lev.skip_whirl = false;
    // the last period: start at the leash, heading away, with a player right at its head
    w.tick = every - t.lev_depart_ticks;
    w.lev.state = 0;
    w.lev.x = hx + 800.0 * dir;
    w.lev.y = hy;
    w.lev.hdg = if dir > 0.0 { 0.0 } else { std::f32::consts::PI };
    w.lev.heading = ping::ang16(dir, 0.0);
    w.lev.trail_reset();
    put(&mut w, a, hx + 760.0 * dir, hy);
    let hp0 = w.sg.hp16[a];
    let len = (t.lev_segs - 1) as f32 * t.lev_seg_spacing;
    let (mut seen_open, mut seen_dive, mut max_open_before) = (false, false, 0u8);
    let mut shot_checked = false;
    let (mut was_gone, mut prev_past) = ([false; 32], [-1.0f32; 32]);
    while w.tick < every {
        step(&mut w);
        assert_eq!(w.sg.hp16[a], hp0, "no bite while departing (tick {})", w.tick);
        put(&mut w, a, hx + 700.0 * dir, hy);
        let left = every - w.tick; // after the step: ticks until the jump, minus nothing
        let l = unrel(&mut w, a);
        for f in of(&l, X_LEVIATHAN) {
            assert_eq!(f[0], 0, "never a windup or bite");
            let mode = f[16];
            assert_eq!(f.len(), if mode == 0 { 18 } else { 29 }); // + the kind byte
            if mode != 0 {
                assert_eq!(mode, 1);
                let reach = rd16(f, 17) as f32;
                assert!(reach <= len + 0.5);
                assert_eq!((rdf(f, 20), rdf(f, 24)), (hx, hy), "the eye is the Surge centre");
            }
        }
        if w.lev.wh_mode == 0 {
            max_open_before = max_open_before.max(0);
            continue;
        }
        seen_open = true;
        let (ex, ey) = w.lev.eye;
        assert_eq!((ex, ey), (hx, hy));
        if w.lev.reach > 0.0 || w.lev.dive_travel > 0.0 {
            seen_dive = true;
            // every part on the straight dive line is hidden exactly when it is at or past the eye
            let (dx, dy) = w.lev.dive_dir;
            for i in 0..w.lev.nseg {
                let arc = i as f32 * t.lev_seg_spacing;
                if arc <= w.lev.dive_travel {
                    let past = (w.lev.sx[i] - ex) * dx + (w.lev.sy[i] - ey) * dy;
                    let gone = w.lev.part_hidden(i);
                    assert_eq!(gone, w.lev.reach > 0.0 && past >= -0.05, "part {i}: past eye {past:.2}, reach {}, hidden {gone}", w.lev.reach);
                    if gone && !was_gone[i] {
                        // it vanishes on the first tick it is at or past the eye (one step of travel at most)
                        assert!(past >= -0.05 && past <= len / dive as f32 * 1.3, "part {i} vanished {past:.2} past the eye");
                        assert!(prev_past[i] < 0.0, "part {i} was still before the eye a tick earlier");
                    }
                    was_gone[i] = gone;
                    prev_past[i] = past;
                }
            }
            // hidden parts cannot be hit, visible ones can
            if !shot_checked && w.lev.reach >= 340.0 {
                let n = w.lev.nseg - 1;
                let at = |w: &World, i: usize| w.lev_bullet_hit(w.lev.sx[i] - 10.0, w.lev.sy[i], w.lev.sx[i] + 10.0, w.lev.sy[i], a as u32, w.ids[a]);
                assert!(at(&w, 0).is_none(), "the head is through the eye: not hittable");
                assert!(at(&w, n).is_some(), "the tail is still out: hittable");
                shot_checked = true;
            }
        }
    }
    assert!(seen_open && seen_dive && shot_checked);
    assert_eq!(w.lev.reach, len, "a whole body length went through the eye");
    // the jump: it appears at the new eye, parts still inside it, then comes out head first
    let (mut nx, mut ny) = (hx, hy);
    let mut emerged = 0usize;
    let mut full_at = None;
    for k in 0..(dive + 3 * pool) {
        step(&mut w);
        let _ = unrel(&mut w, a);
        if k == 0 {
            (nx, ny) = hot(&w);
            assert_ne!((nx, ny), (hx, hy), "it relocated");
            assert_eq!(w.lev.wh_mode, 2);
            assert_eq!(w.lev.eye, (nx, ny));
            assert!((w.lev.x - nx).hypot(w.lev.y - ny) <= len / dive as f32 + 0.5, "the head starts at the eye");
        }
        if w.lev.wh_mode != 2 {
            break;
        }
        let r = w.lev.reach;
        let out = (0..w.lev.nseg).filter(|&i| !w.lev.part_hidden(i)).count();
        assert!(out >= emerged, "parts only come out");
        emerged = out;
        for i in 0..w.lev.nseg {
            let arc = i as f32 * t.lev_seg_spacing;
            let d = (w.lev.sx[i] - nx).hypot(w.lev.sy[i] - ny);
            if arc > r {
                assert!(d < 1e-3, "part {i} still at the eye");
                assert!(w.lev.part_hidden(i));
            } else {
                let want = r - arc;
                let ok = if r >= len { d >= want - 1.5 } else { (d - want).abs() < 1.5 };
                assert!(ok, "part {i}: {d} from the eye, expected {}", r - arc);
            }
        }
        if r < len {
            assert_eq!(w.lev.state, 0, "no windup before it is fully out");
        } else if full_at.is_none() {
            full_at = Some(w.tick);
        }
    }
    assert!(full_at.is_some(), "it came all the way out");
    assert_eq!(w.lev.wh_mode, 0, "the whirlpool closed");
    assert_eq!(emerged, w.lev.nseg);
    let _ = max_open_before;
}

#[test]
fn it_roars_only_when_it_locks_onto_a_new_target() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 500.0 * dir, hy + 200.0);
    let b = spawn_at(&mut w, 2, "bob", hx + 500.0 * dir, hy + 200.0);
    settle(&mut w);
    let roars = |w: &mut World, a: usize, ticks: u32| {
        let mut n = 0;
        for _ in 0..ticks {
            step(w);
            n += of(&unrel(w, a), X_NOISE).iter().filter(|p| p[0] == 4).count();
            // the test is about roars, not bites
            w.sg.hp16.iter_mut().for_each(|h| *h = 1600);
        }
        n
    };
    assert_eq!(roars(&mut w, b, 40), 0, "patrolling: no roar");
    // bob pings: a new noise source, one roar (heard by bob, within 900)
    w.sg.charge[a] = 250;
    ext(&mut w, a, X_PING, &ping_payload());
    assert_eq!(roars(&mut w, b, 10), 1, "locked on to ann's ping");
    // the same source again soon: still the same target
    w.sg.charge[a] = 250;
    ext(&mut w, a, X_PING, &ping_payload());
    assert_eq!(roars(&mut w, b, 10), 0, "same target, no roar");
    // quiet until it goes back to patrol, then a source far from the first: a new lock
    let _ = roars(&mut w, b, tune().lev_idle_ticks.max(tune().lev_pursuit_min_ticks) + tune().lev_roar_cd_ticks);
    put(&mut w, a, hx + 500.0 * dir, hy - 150.0);
    w.sg.charge[a] = 250;
    fresh(&mut w, a);
    ext(&mut w, a, X_PING, &ping_payload());
    assert_eq!(roars(&mut w, b, 10), 1, "a new target roars again");
}

#[test]
fn a_bullet_hits_it_anywhere_along_the_body_chain_but_not_past_the_tail() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + dir * 300.0, hy + 500.0);
    settle(&mut w);
    // put the body in a known straight line along +y behind a head at the lair
    let t = tune();
    let l = &mut w.lev;
    l.x = hx;
    l.y = hy;
    l.trail_reset();
    for k in 1..60 {
        l.y = hy - 5.0 * k as f32;
        l.body();
    }
    // the head moved 295 up -y; the body hangs back along the path, then straight on along +y
    let n = w.lev.nseg;
    assert_eq!(n, t.lev_segs);
    let (tx, ty) = (w.lev.sx[n - 1], w.lev.sy[n - 1]);
    let r = w.lev.sr[n - 1];
    assert!((r - t.lev_radius * t.lev_body_min).abs() < 1e-3, "tail radius");
    // a shot crossing the tail circle hits; one the head's reach away past it misses
    let hit = |w: &World, x: f32, y: f32| w.lev_bullet_hit(x - 10.0, y, x + 10.0, y, a as u32, w.ids[a]);
    assert!(hit(&w, tx, ty).is_some(), "tail segment");
    let (hx2, hy2) = (w.lev.x, w.lev.y);
    assert!(hit(&w, hx2, hy2).is_some(), "head");
    let mid = n / 2;
    assert!(hit(&w, w.lev.sx[mid], w.lev.sy[mid]).is_some(), "middle");
    // one spacing past the tail along the body's direction
    let (px, py) = (w.lev.sx[n - 2] - tx, w.lev.sy[n - 2] - ty);
    let pl = (px * px + py * py).sqrt();
    let (bx, by) = (tx - px / pl * t.lev_seg_spacing, ty - py / pl * t.lev_seg_spacing);
    assert!(hit(&w, bx, by).is_none(), "past the tail");
}

#[test]
fn a_real_bullet_hits_the_tail_and_costs_it_35() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + dir * 200.0, hy + 500.0);
    settle(&mut w);
    // surfaced with no path yet: the body trails straight behind the heading (+x here, so behind is -x)
    let (hx, hy) = (w.lev.x, w.lev.y);
    w.lev.heading = 0;
    w.lev.trail_reset();
    w.lev.body();
    let n = w.lev.nseg;
    let (tx, ty) = (w.lev.sx[n - 1], w.lev.sy[n - 1]);
    assert!((tx - (hx - tune().lev_seg_spacing * (n - 1) as f32)).abs() < 1.0 && (ty - hy).abs() < 1.0);
    // ann stands right below the tail and fires straight up (aim 3/4 turn: -y)
    put(&mut w, a, tx, ty + 200.0);
    w.lev.enabled = false; // hold it still: no steering, the body stays put
    let before = w.lev.hp;
    ext(&mut w, a, X_FIRE, &fire_payload(49152));
    for _ in 0..30 {
        step(&mut w);
        if w.lev.hp < before {
            break;
        }
    }
    assert_eq!(w.lev.hp, before - 35, "the tail took the bullet");
}

#[test]
fn a_ping_reveals_it_as_echo_kind_2_even_inside_the_floodlight() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 100.0 * dir, hy + 30.0);
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    let mut got = None;
    for _ in 0..6 {
        step(&mut w);
        if let Some(e) = of(&unrel(&mut w, a), X_ECHO).iter().find(|e| e[2] == 2) {
            got = Some((*e).clone());
            break;
        }
    }
    let e = got.expect("the Leviathan echoes");
    assert_eq!(e.len(), 15, "no name");
    assert_eq!(rd32(&e, 3), 0, "id 0");
}

#[test]
fn players_in_view_get_its_frame_every_tick_and_others_none() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 100.0, hy);
    let dir = inward(&w);
    let far = spawn_at(&mut w, 2, "far", hx + (tune().lev_far_r + 100.0) * dir, hy);
    settle(&mut w);
    for _ in 0..5 {
        step(&mut w);
        let u = unrel(&mut w, a);
        let f = of(&u, X_LEVIATHAN);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].len(), 18);
        assert_eq!(rd16(f[0], 11), tune().lev_hp as u16);
        assert!(of(&unrel(&mut w, far), X_LEVIATHAN).is_empty());
    }
}

// ------------------------------------------------------------ ping pass

fn pass_of(fs: &[(u8, Vec<u8>)]) -> Option<Vec<u8>> {
    of(fs, X_PING_PASS).first().map(|p| (*p).clone())
}

#[test]
fn a_bystander_gets_a_ping_pass_when_the_front_arrives_and_no_wave() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1400.0, 1000.0); // 400 east of ann: 5 ticks
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    let start = w.tick;
    let mut got = None;
    for _ in 0..10 {
        step(&mut w);
        let u = unrel(&mut w, b);
        assert!(of(&u, X_WAVE).is_empty(), "no wave for bystanders");
        if let Some(p) = pass_of(&u) {
            got = Some((w.tick - 1 - start, p));
            break;
        }
    }
    let (after, p) = got.expect("a PING_PASS");
    assert_eq!(after, 5, "ticks after the start: ceil(400 / 80)");
    assert_eq!(p.len(), 6);
    // from bob, ann is due west: half a turn
    assert!((rd16(&p, 2) as i32 - 32768).abs() < 200, "angle {}", rd16(&p, 2));
    let want = (255.0 * (1.0 - 400.0 / tune().wave_range)) as u8;
    assert_eq!(p[4], want, "intensity");
    assert_eq!(p[5] & 1, 1, "bob is echoed back: revealed");
    // exactly one pass, and the pinger itself gets none
    for _ in 0..30 {
        step(&mut w);
        assert!(pass_of(&unrel(&mut w, b)).is_none());
    }
    let ua = unrel(&mut w, a);
    assert!(pass_of(&ua).is_none());
}

#[test]
fn the_pinger_still_gets_its_wave_and_echoes() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let _b = spawn_at(&mut w, 2, "bob", 1400.0, 1000.0);
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    step(&mut w);
    let u = unrel(&mut w, a);
    assert_eq!(of(&u, X_WAVE).len(), 1);
    assert_eq!(of(&u, X_WAVE)[0][2], 0x80);
    let mut echoes = 0;
    for _ in 0..8 {
        step(&mut w);
        echoes += of(&unrel(&mut w, a), X_ECHO).len();
    }
    assert_eq!(echoes, 1);
}

#[test]
fn revealed_is_set_exactly_when_an_echo_is_scheduled() {
    // ann pings. bob far out (revealed), cat inside her floodlight (skipped by the
    // echo budget, so not revealed), dan behind the slab (no line, no bounce
    // within range: not revealed), phantom eve (no pass at all)
    let mut w = plain(slab_map());
    let a = spawn_at(&mut w, 1, "ann", 100.0, 100.0);
    let b = spawn_at(&mut w, 2, "bob", 300.0, 100.0); // clear line, 200 away
    let c = spawn_at(&mut w, 3, "cat", 150.0, 100.0); // 50 away: in the floodlight
    let d = spawn_at(&mut w, 4, "dan", 100.0, 300.0); // behind the slab: only by bounce
    let e = spawn_at(&mut w, 5, "eve", 200.0, 100.0);
    settle(&mut w);
    w.sg.phase[e] = 1;
    w.states[e] = F_PHANTOM;
    ext(&mut w, a, X_PING, &ping_payload());
    let mut flags = std::collections::HashMap::new();
    let mut echoed = Vec::new();
    for _ in 0..25 {
        step(&mut w);
        for (name, s) in [("bob", b), ("cat", c), ("dan", d), ("eve", e)] {
            if let Some(p) = pass_of(&unrel(&mut w, s)) {
                flags.insert(name, p[5] & 1);
            }
        }
        for ec in of(&unrel(&mut w, a), X_ECHO) {
            echoed.push(rd32(ec, 3));
        }
    }
    assert_eq!(flags.get("bob"), Some(&1));
    assert_eq!(flags.get("cat"), Some(&0), "floodlight players are skipped by the echo budget");
    assert!(!flags.contains_key("eve"), "phantoms hear nothing");
    // dan is behind the slab: revealed iff the bounce found him, and the bit must agree
    let dan_echoed = echoed.contains(&w.ids[d]);
    assert_eq!(flags.get("dan"), Some(&(dan_echoed as u8)), "bit matches the echo list");
    assert!(echoed.contains(&w.ids[b]) && !echoed.contains(&w.ids[c]));
    // and a wall with no bounce at all: a pocket
    let mut cells = vec![1u8; 400 * 400];
    for r in 4..=6 {
        for c in 4..=6 {
            if !(r == 5 && c == 5) {
                cells[r * 400 + c] = 0;
            }
        }
    }
    let mut w = plain(TerrainMap::from_cells(cells));
    let a = spawn_at(&mut w, 1, "ann", 20.0, 137.0);
    let p = spawn_at(&mut w, 2, "pocket", 137.0, 137.0);
    settle(&mut w);
    ext(&mut w, a, X_PING, &ping_payload());
    let mut pass = None;
    let mut echoes = 0;
    for _ in 0..10 {
        step(&mut w);
        if let Some(x) = pass_of(&unrel(&mut w, p)) {
            pass = Some(x);
        }
        echoes += of(&unrel(&mut w, a), X_ECHO).len();
    }
    assert_eq!(echoes, 0);
    assert_eq!(pass.expect("still gets the pass through the wall")[5] & 1, 0, "not revealed");
}

#[test]
fn hit_and_kill_waves_still_reach_bystanders() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    let c = spawn_at(&mut w, 3, "cat", 1100.0, 1200.0); // a bystander within hit_wave_range (250)
    settle(&mut w);
    let mut kinds = Vec::new();
    for shot in 0..3 {
        ext(&mut w, a, X_FIRE, &fire_payload(0));
        for _ in 0..(10 + if shot < 2 { tune().fire_cd_ticks } else { 0 }) {
            step(&mut w);
            for wv in of(&unrel(&mut w, c), X_WAVE) {
                kinds.push(wv[2]);
            }
        }
    }
    assert!(kinds.contains(&1), "hit waves reach bystanders: {kinds:?}");
    assert!(kinds.contains(&2), "the kill wave too: {kinds:?}");
    assert!(!kinds.contains(&0) && kinds.iter().all(|k| *k != 0x80));
    assert_eq!(w.sg.phase[b], 1);
}

// ------------------------------------------------------------ progression (5.8)

use super::prog::{CORVETTE, GHOST, HUNTER, IRONCLAD};

fn lvl(w: &mut World, s: usize, l: usize) {
    let need = tune().prog_xp[l - 1];
    let have = w.sg.xp[s];
    if need > have {
        w.give_xp(s, need - have, 0, 0, None);
    }
}
fn fresh(w: &mut World, s: usize) {
    w.sg.att_n[s] = 0;
}
fn pick(w: &mut World, s: usize, tier: u8, choice: u8) {
    fresh(w, s);
    ext(w, s, X_PICK, &[tier, choice]);
}
fn classed(w: &mut World, s: usize, class: u8) {
    lvl(w, s, 5);
    pick(w, s, 0, class);
}
fn specced(w: &mut World, s: usize, class: u8, spec: u8) {
    classed(w, s, class);
    lvl(w, s, 12);
    pick(w, s, 1, spec);
}
fn q(w: &mut World, s: usize) {
    fresh(w, s);
    ext(w, s, X_ABILITY, &[0; 4]);
}
fn e(w: &mut World, s: usize, aim: u16) {
    fresh(w, s);
    let mut p = vec![0u8; 4];
    p.extend_from_slice(&aim.to_le_bytes());
    ext(w, s, X_SECONDARY, &p);
}
fn steer(w: &mut World, s: usize, x: f32, y: f32) {
    let mut p = x.to_le_bytes().to_vec();
    p.extend_from_slice(&y.to_le_bytes());
    ext(w, s, X_STEER, &p);
}
fn run(w: &mut World, n: usize) {
    for _ in 0..n {
        step(w);
    }
}
/// all frames of `op` a player got over the next `n` ticks (unreliable lane)
fn collect_u(w: &mut World, s: usize, n: usize, op: u8) -> Vec<Vec<u8>> {
    let mut v = Vec::new();
    for _ in 0..n {
        step(w);
        v.extend(of(&unrel(w, s), op).into_iter().cloned());
    }
    v
}
fn hp(w: &World, s: usize) -> u16 {
    w.sg.hp16[s] / 16
}
fn last_progress(w: &mut World, s: usize) -> Vec<u8> {
    events(w, s).into_iter().filter(|f| f.0 == X_PROGRESS).last().expect("PROGRESS").1
}

#[test]
fn levels_follow_the_xp_table_a_point_every_other_level_and_stop_at_30() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    settle(&mut w);
    let t = tune();
    assert_eq!(t.prog_xp.len(), 30);
    assert!((t.prog_xp[4] as i32 - 600).abs() < 30 && (t.prog_xp[11] as i32 - 4000).abs() < 100 && (t.prog_xp[29] as i32 - 25000).abs() < 800);
    w.give_xp(a, t.prog_xp[4] - 1, 0, 0, None);
    // playtest-round-13: points at levels 2 and 4 only
    assert_eq!((w.pg.level[a], w.pg.points[a]), (4, 2));
    w.give_xp(a, 1, 0, 0, None);
    assert_eq!((w.pg.level[a], w.pg.points[a]), (5, 2));
    let p = last_progress(&mut w, a);
    assert_eq!(p.len(), 27);
    assert_eq!((p[0], p[1]), (5, 2));
    assert_eq!(rd32(&p, 19), t.prog_xp[4]);
    assert_eq!(rd32(&p, 23), t.prog_xp[5]);
    // a big gain skips levels, each even one giving a point: 15 by level 30, the cap
    w.give_xp(a, 1_000_000, 0, 0, None);
    assert_eq!((w.pg.level[a], w.pg.points[a]), (30, 15));
    let p = last_progress(&mut w, a);
    assert_eq!((p[0], p[1], rd32(&p, 23)), (30, 15, 0));
    let t = tune();
    assert_eq!((super::prog::points_by(t, 2), super::prog::points_by(t, 3), super::prog::points_by(t, 4)), (1, 1, 2));
}

#[test]
fn every_stat_changes_its_number_and_caps_at_five_points() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    settle(&mut w);
    lvl(&mut w, a, 30);
    let t = tune();
    let snap = |w: &World| (w.pg.hp_max16[a], w.pg.regen16[a], w.pg.dmg16[a], w.pg.range[a], w.pg.full[a], w.pg.hear[a], w.pg.reveal[a], w.pg.fnoise[a]);
    let mut seen = Vec::new();
    for st in 0..7u8 {
        let before = snap(&w);
        fresh(&mut w, a);
        ext(&mut w, a, X_STAT, &[st]);
        let after = snap(&w);
        // playtest-round-13: 3 Ping Range and 5 Hearing are no longer offered
        let off = st == 3 || st == 5;
        assert_eq!(w.pg.stats[a][st as usize], if off { 0 } else { 1 }, "stat {st}");
        seen.push((before, after));
    }
    assert_eq!(w.pg.points[a], 15 - 5, "the refused two cost nothing");
    assert_eq!(seen[0].1 .0, (t.hp_max as f32 + t.stat_hull_hp).round() as u16 * 16, "hull + stat_hull_hp");
    assert!(seen[1].1 .1 > seen[1].0 .1, "repair");
    assert!((seen[1].1 .1 as f32 / seen[1].0 .1 as f32 - (1.0 + t.stat_repair)).abs() < 0.05);
    assert!((seen[2].1 .2 as f32 / seen[2].0 .2 as f32 - (1.0 + t.stat_damage)).abs() < 0.01, "damage + stat_damage");
    assert_eq!(seen[3].1 .3, seen[3].0 .3, "ping range refused");
    assert_eq!(seen[4].1 .4, (t.ping_full_ticks as f32 * (1.0 - t.stat_recharge)).round() as u8, "ping recharge");
    assert_eq!(seen[5].1 .5, 1.0, "hearing refused");
    assert!((seen[6].1 .6 - (1.0 - t.stat_reveal)).abs() < 1e-4, "stealth reveal cut");
    assert!((seen[6].1 .7 / seen[6].0 .7 - (1.0 - t.stat_noise)).abs() < 1e-4, "stealth fire-noise radius");
    // five in hull, the sixth is refused
    for _ in 0..4 {
        fresh(&mut w, a);
        ext(&mut w, a, X_STAT, &[0]);
    }
    assert_eq!(w.pg.stats[a][0], 5);
    let pts = w.pg.points[a];
    for _ in 0..=TICK_HZ {
        step(&mut w); // past the one-reject-a-second limit (the refused 3 and 5 used it)
    }
    events(&mut w, a);
    fresh(&mut w, a);
    ext(&mut w, a, X_STAT, &[0]);
    assert_eq!((w.pg.stats[a][0], w.pg.points[a]), (5, pts));
    assert!(of(&events(&mut w, a), S_REJECT).iter().any(|r| r.as_slice() == [X_STAT, R_NOT_ALLOWED]));
    // no points, no stat; a bad index is refused too
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 3000.0);
    fresh(&mut w, b);
    ext(&mut w, b, X_STAT, &[0]);
    assert_eq!(w.pg.stats[b][0], 0);
    fresh(&mut w, a);
    ext(&mut w, a, X_STAT, &[7]);
    assert_eq!(w.pg.points[a], pts);
}

#[test]
fn class_and_spec_picks_are_gated_by_level_and_permanent() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    settle(&mut w);
    lvl(&mut w, a, 4);
    pick(&mut w, a, 0, 1);
    assert_eq!(w.pg.class[a], 0, "level 4 is too low");
    // Q and E do nothing before a class
    q(&mut w, a);
    e(&mut w, a, 0);
    assert_eq!(w.ob.live.len(), 0);
    assert!(of(&events(&mut w, a), S_REJECT).iter().any(|r| r[1] == R_NOT_ALLOWED));
    lvl(&mut w, a, 5);
    pick(&mut w, a, 0, 0);
    pick(&mut w, a, 0, 5);
    pick(&mut w, a, 1, 1);
    assert_eq!((w.pg.class[a], w.pg.spec[a]), (0, 0), "bad choices and a spec without a class");
    pick(&mut w, a, 0, 3);
    assert_eq!(w.pg.class[a], HUNTER);
    pick(&mut w, a, 0, 2);
    assert_eq!(w.pg.class[a], HUNTER, "permanent");
    pick(&mut w, a, 1, 1);
    assert_eq!(w.pg.spec[a], 0, "level 12 needed");
    lvl(&mut w, a, 12);
    pick(&mut w, a, 1, 3);
    assert_eq!(w.pg.spec[a], 0);
    pick(&mut w, a, 1, 2);
    assert_eq!(w.pg.spec[a], 2);
    pick(&mut w, a, 1, 1);
    assert_eq!(w.pg.spec[a], 2, "permanent");
    let p = last_progress(&mut w, a);
    assert_eq!((p[9], p[10]), (3, 2));
}

#[test]
fn each_class_passive_applies_and_the_shape_is_in_the_state_flags() {
    let mut w = open_world();
    let t = tune();
    let watcher = spawn_at(&mut w, 9, "eye", 1050.0, 1000.0);
    let mut got = Vec::new();
    for (i, c) in [CORVETTE, GHOST, HUNTER, IRONCLAD].into_iter().enumerate() {
        let a = spawn_at(&mut w, i as u32 + 1, "x", 1000.0, 1000.0 + 400.0 * i as f32);
        classed(&mut w, a, c);
        settle(&mut w);
        assert_eq!(w.states[a] >> 2 & 7, c, "class bits in the flags");
        let r = &w.grid.blk[w.grid.gpos[a] as usize];
        assert_eq!(r[12] >> 2 & 7, c, "and in the STATE record");
        got.push(a);
    }
    let _ = watcher;
    let [c, g, h, i] = [got[0], got[1], got[2], got[3]];
    assert!((w.pg.range[c] - t.wave_range * 1.2).abs() < 0.1);
    assert_eq!(w.pg.full[c], (t.ping_full_ticks as f32 * (1.0 - t.cls_corvette_recharge)) as u8);
    assert_eq!(w.pg.dmg16[c], (t.damage as f32 * 16.0 * (1.0 + t.cls_corvette_damage)).round() as u16);
    assert!((w.pg.reveal[g] - 0.75).abs() < 1e-4);
    assert!((w.pg.fnoise[g] - t.hear_fire * 0.7).abs() < 0.1);
    assert_eq!(w.pg.hp_max16[g], (t.hp_max as f32 * (1.0 + t.cls_ghost_hp)).round() as u16 * 16);
    assert_eq!(w.pg.dmg16[h], (t.damage as f32 * 16.0 * (1.0 + t.cls_hunter_damage)).round() as u16);
    assert_eq!(w.pg.hp_max16[h], (t.hp_max as f32 * (1.0 + t.cls_hunter_hp)).round() as u16 * 16);
    assert!((w.pg.fnoise[h] - t.hear_fire * 1.3).abs() < 0.1);
    assert_eq!(w.pg.hp_max16[i], (t.hp_max as f32 * (1.0 + t.cls_ironclad_hp)).round() as u16 * 16);
    assert!((w.pg.hitr[i] - t.player_radius * (1.0 + t.cls_ironclad_hitr)).abs() < 0.01);
    assert!((w.pg.fnoise[i] - t.hear_fire * 1.2).abs() < 0.1);
    // a joiner and its current HP scale with the max
    assert_eq!(hp(&w, i) as f32, (t.hp_max as f32 * (1.0 + t.cls_ironclad_hp)).round());
}

#[test]
fn the_sonar_buoy_pings_from_its_spot_every_two_seconds_for_ten() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1300.0, 1000.0);
    classed(&mut w, a, CORVETTE);
    settle(&mut w);
    q(&mut w, a);
    assert_eq!(w.ob.live.len(), 1);
    let ev = events(&mut w, a);
    let own = of(&ev, X_OWN_OBJ);
    assert_eq!((own[0][0], own[0][3]), (0, 0), "a buoy, placed");
    assert_eq!(own[0].len(), 12);
    // the owner walks far away; the buoy stays
    put(&mut w, a, 3500.0, 3500.0);
    let (mut waves, mut echoes, mut passes) = (0, 0, Vec::new());
    for _ in 0..260 {
        step(&mut w);
        let ua = unrel(&mut w, a);
        for wv in of(&ua, X_WAVE) {
            assert_eq!(wv[2], 0x80, "yours");
            assert_eq!((rdf(wv, 3), rdf(wv, 7)), (1000.0, 1000.0), "from the buoy");
            assert_eq!(rd16(wv, 15), (tune().wave_range * 1.2) as u16, "the owner's effective range");
            waves += 1;
        }
        echoes += of(&ua, X_ECHO).iter().filter(|x| x[2] == 0 && rd32(x, 3) == w.ids[b]).count();
        let ub = unrel(&mut w, b);
        assert!(of(&ub, X_WAVE).is_empty(), "bystanders never see the wave");
        passes.extend(of(&ub, X_PING_PASS).into_iter().cloned());
        let _ = events(&mut w, a);
    }
    assert_eq!(waves, 5, "at once, then every 40 ticks for 200");
    assert_eq!(echoes, 5);
    assert_eq!(passes.len(), 5);
    assert!(passes.iter().all(|p| rd16(p, 2) == 32768), "pointing at the buoy (west of bob), not at ann");
    assert_eq!(w.ob.live.len(), 0, "gone after 200 ticks");
}

/// Survey Strike (progression A3): a sub a Surveyor's buoy echoes takes +obj_survey_dmg from that Surveyor's
/// torpedoes for obj_survey_ticks. A Tracker's buoy does not survey, and nobody else's torpedoes gain.
#[test]
fn survey_strike_surveyor_buoy_echo_boosts_its_torpedoes() {
    let t = tune();
    // (spec, shooter is the buoy owner) -> damage the torpedo dealt
    let hit = |spec: u8, owner_fires: bool| {
        let mut w = open_world();
        let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
        let b = spawn_at(&mut w, 2, "bob", 1300.0, 1000.0);
        let c = spawn_at(&mut w, 3, "cat", 1100.0, 1000.0);
        specced(&mut w, a, CORVETTE, spec);
        specced(&mut w, c, CORVETTE, spec);
        settle(&mut w);
        q(&mut w, a);
        run(&mut w, 30); // the buoy's first echo is back
        let surveyed = w.pg.survey[b] == (a as u32, w.ids[a]) && w.pg.survey_until[b] > w.tick;
        if owner_fires {
            put(&mut w, c, 3000.0, 3000.0); // out of the torpedo's way
        }
        let s = if owner_fires { a } else { c };
        let before = w.sg.hp16[b];
        w.sg.fire_ready[s] = w.tick;
        ext(&mut w, s, X_FIRE, &fire_payload(0));
        run(&mut w, 30);
        (surveyed, (before - w.sg.hp16[b]) as u32, w.pg.dmg16[s] as u32)
    };
    let (sv, dealt, base) = hit(1, true);
    assert!(sv, "the Surveyor's buoy surveys bob");
    assert_eq!(dealt, (base as f32 * (1.0 + t.obj_survey_dmg)).round() as u32, "boosted");
    let (_, dealt, base) = hit(1, false);
    assert_eq!(dealt, base, "another sub's torpedo is not boosted");
    let (sv, dealt, base) = hit(2, true);
    assert!(!sv, "a Tracker's buoy does not survey");
    assert_eq!(dealt, base);
}

#[test]
fn a_surveyor_has_two_buoys_others_one() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 1000.0);
    specced(&mut w, a, CORVETTE, 1);
    classed(&mut w, b, CORVETTE);
    settle(&mut w);
    q(&mut w, a);
    w.pg.q_ready[a] = 0;
    run(&mut w, 100);
    put(&mut w, a, 1200.0, 1000.0);
    q(&mut w, a);
    assert_eq!(w.ob.count(a, 0, 2), 2);
    w.pg.q_ready[a] = 0;
    run(&mut w, 100);
    q(&mut w, a);
    assert_eq!(w.ob.count(a, 0, 2), 2, "the oldest was replaced");
    q(&mut w, b);
    w.pg.q_ready[b] = 0;
    q(&mut w, b);
    assert_eq!(w.ob.count(b, 0, 2), 1, "one at a time");
    // placed at ticks 1, 101 (the first was replaced at 201): obj_buoy_ticks_surveyor each
    let life = tune().obj_buoy_ticks_surveyor;
    assert!(life > 200);
    run(&mut w, 150);
    assert_eq!(w.ob.count(a, 0, 2), 2, "the one at 101 and the one at 201 are still out");
    // the one at 101 ends at 101 + life; the last (at 201) at 201 + life
    run(&mut w, (life - 251) as usize);
    assert_eq!(w.ob.count(a, 0, 2), 2, "both are still out just before the older ends");
    run(&mut w, 2);
    assert_eq!(w.ob.count(a, 0, 2), 1, "only the last one lives on");
    run(&mut w, 100);
    assert_eq!(w.ob.count(a, 0, 2), 0);
}

#[test]
fn a_tracer_dart_marks_for_eight_seconds_and_only_the_shooter_sees_it() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1300.0, 1000.0);
    let c = spawn_at(&mut w, 3, "cat", 1300.0, 1200.0);
    classed(&mut w, a, CORVETTE);
    settle(&mut w);
    e(&mut w, a, 0);
    let (mut marks, mut shot_kind, mut ended) = (0, 9, 0);
    let mut last = 0;
    for k in 0..240 {
        step(&mut w);
        let ua = unrel(&mut w, a);
        for s in of(&ua, X_SHOT) {
            shot_kind = s[16];
        }
        for en in of(&ua, X_SHOT_END) {
            ended = en[2];
            assert_eq!(hp(&w, b), tune().hp_max - 10, "10 damage");
        }
        for m in of(&ua, X_MARK) {
            assert_eq!(m.len(), 14);
            assert_eq!(rd32(m, 0), w.ids[b]);
            marks += 1;
            last = k;
        }
        for o in [b, c] {
            assert!(of(&unrel(&mut w, o), X_MARK).is_empty(), "only the shooter");
        }
    }
    assert_eq!((shot_kind, ended), (1, 2));
    assert!((75..=85).contains(&marks), "every 2 ticks for 160: {marks}");
    assert!(last < 175, "and then it stops");
}

#[test]
fn a_tracker_torpedo_curves_toward_the_marked_target() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1000.0 + 240.0, 1000.0);
    specced(&mut w, a, CORVETTE, 2);
    settle(&mut w);
    let off = (65536.0 * 20.0 / 360.0) as u16;
    // without a mark a torpedo 20 degrees off misses
    ext(&mut w, a, X_FIRE, &fire_payload(off));
    run(&mut w, 40);
    assert_eq!(hp(&w, b), tune().hp_max, "missed");
    for _ in 0..tune().fire_cd_ticks {
        step(&mut w);
    }
    e(&mut w, a, 0);
    run(&mut w, 30);
    assert_eq!(hp(&w, b), tune().hp_max - 10, "dart marked it");
    for _ in 0..tune().fire_cd_ticks {
        step(&mut w);
    }
    let _ = events(&mut w, b);
    ext(&mut w, a, X_FIRE, &fire_payload(off));
    run(&mut w, 40);
    assert!(hp(&w, b) < tune().hp_max - 10 - (w.pg.dmg16[a] / 16) + 2, "the marked target is hit by a torpedo that began 20 degrees off");
}

#[test]
fn silent_run_returns_no_echo_makes_no_noise_and_shows_in_the_flags() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1500.0, 1000.0);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    q(&mut w, a);
    assert_eq!(w.states[a] & 0x20, 0x20, "flags bit 5");
    assert_eq!(w.states[a] >> 2 & 7, GHOST);
    // a Ghost firing in Silent Run is not heard
    ext(&mut w, a, X_FIRE, &fire_payload(32768));
    let mut noises = 0;
    for _ in 0..6 {
        step(&mut w);
        noises += of(&unrel(&mut w, b), X_NOISE).len();
    }
    assert_eq!(noises, 0, "no noise from the shot");
    run(&mut w, 45);
    ext(&mut w, b, X_PING, &ping_payload());
    let (mut echoes, mut pass_flags) = (0, Vec::new());
    for _ in 0..16 {
        step(&mut w);
        echoes += of(&unrel(&mut w, b), X_ECHO).len();
        pass_flags.extend(of(&unrel(&mut w, a), X_PING_PASS).iter().map(|p| p[5]));
    }
    assert_eq!(echoes, 0, "no echo");
    assert_eq!(pass_flags, vec![0], "the ping pass is not flagged revealed");
    run(&mut w, 10);
    assert_eq!(w.states[a] & 0x20, 0, "over after 60 ticks");
    // afterwards a ping reveals it again
    w.sg.charge[b] = 250;
    ext(&mut w, b, X_PING, &ping_payload());
    let e = collect_u(&mut w, b, 12, X_ECHO);
    assert_eq!(e.len(), 1);
    assert_eq!(*e[0].last().unwrap(), GHOST, "the blip carries the class");
}

/// The HUD bit of the last KIT frame a player was sent (bit 0 armed, bit 1 Ghost).
fn kit_amb(w: &mut World, s: usize) -> Option<u8> {
    events(w, s).into_iter().filter(|f| f.0 == X_KIT).last().map(|f| f.1[7])
}

/// A Ghost `a` (spec `sp`) and an enemy `b` 200 units east, both settled.
fn ghost_duel(sp: u8) -> (World, usize, usize) {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1200.0, 1000.0);
    if sp == 0 {
        classed(&mut w, a, GHOST);
    } else {
        specced(&mut w, a, GHOST, sp);
    }
    settle(&mut w);
    (w, a, b)
}

#[test]
fn ambush_is_loaded_only_by_silent_run_the_first_hit_is_2x_and_silent() {
    let t = tune();
    let (mut w, a, b) = ghost_duel(0);
    run(&mut w, 120);
    assert!(!w.amb_armed(a), "idle time never loads it");
    w.send_kit(a);
    assert_eq!(kit_amb(&mut w, a).map(|f| f & 3), Some(2), "HUD: Ghost, not loaded");
    q(&mut w, a);
    assert!(w.amb_armed(a), "Silent Run loads it");
    assert_eq!(kit_amb(&mut w, a).map(|f| f & 3), Some(3), "HUD: loaded");
    // a miss leaves it loaded
    ext(&mut w, a, X_FIRE, &fire_payload(16384));
    run(&mut w, 20);
    assert!(w.amb_armed(a), "a miss does not use it up");
    run(&mut w, t.fire_cd_ticks as usize);
    // the first hit: 2x, and nobody hears it
    unrel(&mut w, b);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    step(&mut w);
    assert!(of(&unrel(&mut w, b), X_NOISE).is_empty(), "the shot is silent");
    let (full, dmg) = (w.pg.hp_max16[b], w.pg.dmg16[a]);
    run(&mut w, 20);
    assert_eq!(full - w.sg.hp16[b], (dmg as f32 * t.cls_ghost_ambush_dmg) as u16);
    assert!(!w.amb_armed(a), "the hit used it up");
    assert_eq!(kit_amb(&mut w, a).map(|f| f & 3), Some(2), "HUD: spent");
    // the next hit inside the same Silent Run is plain
    w.sg.hp16[b] = full;
    run(&mut w, t.fire_cd_ticks as usize);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    run(&mut w, 20);
    assert_eq!(full - w.sg.hp16[b], dmg, "1x");
}

#[test]
fn silent_run_ending_clears_ambush_and_damage_or_echoes_do_not() {
    let t = tune();
    let (mut w, a, b) = ghost_duel(0);
    put(&mut w, b, 1400.0, 1000.0);
    q(&mut w, a);
    w.damage_player(a, 16, b as u32, 0);
    assert!(w.amb_armed(a), "damage does not unload it");
    run(&mut w, t.obj_silent_ticks as usize + 3);
    assert_eq!(w.states[a] & 0x20, 0, "Silent Run is over");
    assert!(!w.amb_armed(a), "its end clears Ambush");
    assert_eq!(kit_amb(&mut w, a).map(|f| f & 3), Some(2));
    // an unloaded shot is plain 1x
    let full = w.pg.hp_max16[b];
    put(&mut w, b, 1100.0, 1000.0);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    run(&mut w, 20);
    assert_eq!(full - w.sg.hp16[b], w.pg.dmg16[a]);
}

#[test]
fn a_shot_fired_loaded_but_hitting_after_another_one_did_is_plain() {
    let t = tune();
    let (mut w, a, b) = ghost_duel(0);
    q(&mut w, a);
    w.pg.dmg16[a] = 10 * 16;
    let dmg = w.pg.dmg16[a];
    let full = w.sg.hp16[b];
    // two torpedoes in the air, both fired while loaded
    w.spawn_bullet(a, 0, 0);
    w.spawn_bullet(a, 0, 0);
    run(&mut w, 30);
    assert_eq!(full - w.sg.hp16[b], (dmg as f32 * t.cls_ghost_ambush_dmg) as u16 + dmg, "the first 2x, the second exactly 1x");
}

#[test]
fn phantom_vanish_reloads_ambush_without_touching_q() {
    let t = tune();
    let (mut w, a, b) = ghost_duel(1);
    q(&mut w, a);
    let (qr, full) = (w.pg.q_ready[a], w.pg.hp_max16[b]);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    run(&mut w, 20);
    assert_eq!(full - w.sg.hp16[b], (w.pg.dmg16[a] as f32 * t.cls_ghost_ambush_dmg) as u16, "2x");
    assert_ne!(w.states[a] & 0x20, 0, "Silent Run");
    assert_eq!(w.pg.q_ready[a], qr, "Q cooldown untouched");
    assert!(w.amb_armed(a), "Vanish loads Ambush again");
    let end = w.pg.silent_until[a] + 3;
    let n = (end - w.tick) as usize;
    run(&mut w, n);
    assert_eq!(w.states[a] & 0x20, 0, "over");
    assert!(!w.amb_armed(a));
}

#[test]
fn death_resets_ambush_and_marks() {
    let (mut w, a, b) = mimic_trap(2);
    q(&mut w, a);
    assert!(w.amb_armed(a));
    ext(&mut w, b, X_FIRE, &fire_payload(32768));
    assert!(marked(&mut w, a, b, 40));
    w.damage_player(a, u16::MAX, b as u32, 0);
    assert_eq!(w.pg.class[a], 0, "classless respawn");
    assert!(!w.amb_armed(a));
    assert_eq!(w.pg.mark[a].0, super::sg::NONE);
    assert_eq!(w.pg.mark_until[a], 0);
    w.sg.until[a] = 0;
    run(&mut w, 5);
    classed(&mut w, a, GHOST);
    assert!(!w.amb_armed(a), "a fresh pick is not loaded");
}

#[test]
fn vanish_during_silent_run_keeps_one_list_entry_and_never_shortens_it() {
    let t = tune();
    let (mut w, a, b) = ghost_duel(1);
    q(&mut w, a);
    let end = w.pg.silent_until[a];
    assert!(end > w.tick + t.obj_vanish_ticks);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    run(&mut w, 20);
    assert!(w.sg.hp16[b] < w.pg.hp_max16[b], "the armed shot hit");
    assert_eq!(w.pg.silent_until[a], end, "the longer Silent Run is kept");
    assert_eq!(w.pg.silent_list.iter().filter(|&&s| s as usize == a).count(), 1);
    let left = (end - w.tick) as usize + 2;
    run(&mut w, left);
    assert_eq!(w.states[a] & 0x20, 0);
    assert!(w.pg.silent_list.is_empty());
}

#[test]
fn vanish_needs_a_phantom_and_a_sub_not_a_decoy() {
    let (mut w, a, b) = ghost_duel(0);
    q(&mut w, a);
    let end = w.pg.silent_until[a];
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    run(&mut w, 20);
    assert!(w.sg.hp16[b] < w.pg.hp_max16[b]);
    assert_eq!(w.pg.silent_until[a], end, "base Ghost does not vanish");
    // a Phantom whose loaded shot hits a decoy keeps it loaded
    let (mut w, a, b) = ghost_duel(1);
    classed(&mut w, b, GHOST);
    e(&mut w, b, 0);
    put(&mut w, b, 3000.0, 3000.0);
    run(&mut w, 2);
    q(&mut w, a);
    let end = w.pg.silent_until[a];
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    run(&mut w, 20);
    assert_eq!(w.pg.silent_until[a], end, "a decoy hit does not vanish");
    assert!(w.amb_armed(a), "and does not use Ambush up");
}

/// Mimic `a` with a decoy at (1000, 1000), then moved far away; enemy `b` 300 east.
fn mimic_trap(sp: u8) -> (World, usize, usize) {
    let (mut w, a, b) = ghost_duel(sp);
    e(&mut w, a, 0);
    hold_decoys(&mut w);
    put(&mut w, a, 3000.0, 3000.0);
    put(&mut w, b, 1300.0, 1000.0);
    settle(&mut w);
    assert_eq!(w.ob.live.len(), 1);
    (w, a, b)
}

fn marked(w: &mut World, a: usize, b: usize, ticks: usize) -> bool {
    collect_u(w, a, ticks, X_MARK).iter().any(|m| rd32(m, 0) == w.ids[b])
}

#[test]
fn a_mimic_decoy_marks_whoever_shoots_it_for_8s_without_damage() {
    let (mut w, a, b) = mimic_trap(2);
    ext(&mut w, b, X_FIRE, &fire_payload(32768));
    assert!(marked(&mut w, a, b, 40), "the shooter is marked for the Mimic");
    assert!(!w.amb_armed(a), "traps no longer load Ambush");
    assert_eq!(w.sg.hp16[b], w.pg.hp_max16[b], "no damage to the shooter");
    assert!(w.pg.mark_until[a] <= w.tick + tune().obj_trap_mark_ticks);
    assert!(of(&unrel(&mut w, b), X_MARK).is_empty(), "owner-only");
    // marks end on their own
    run(&mut w, tune().obj_trap_mark_ticks as usize + 2);
    assert_eq!(w.pg.mark[a].0, super::sg::NONE);
}

#[test]
fn a_mimic_decoy_marks_whoever_pings_it_or_shockwaves_it() {
    let (mut w, a, b) = mimic_trap(2);
    w.sg.charge[b] = 250;
    ext(&mut w, b, X_PING, &ping_payload());
    assert!(marked(&mut w, a, b, 25), "an echo off the decoy marks the pinger");
    assert_eq!(w.sg.hp16[b], w.pg.hp_max16[b]);
    // a Shockwave that catches it
    let (mut w, a, b) = mimic_trap(2);
    classed(&mut w, b, IRONCLAD);
    put(&mut w, b, 1150.0, 1000.0);
    settle(&mut w);
    q(&mut w, b);
    assert!(marked(&mut w, a, b, 6), "the Shockwave user is marked");
    assert_eq!(w.sg.hp16[b], w.pg.hp_max16[b], "the trap does no damage");
    // a buoy's echo marks the buoy's owner
    let (mut w, a, b) = mimic_trap(2);
    classed(&mut w, b, CORVETTE);
    q(&mut w, b);
    assert!(marked(&mut w, a, b, 25));
}

#[test]
fn a_base_ghost_decoy_marks_for_the_shorter_time() {
    let t = tune();
    assert!(t.obj_decoy_mark_ticks < t.obj_trap_mark_ticks);
    let (mut w, a, b) = mimic_trap(0);
    ext(&mut w, b, X_FIRE, &fire_payload(32768));
    assert!(marked(&mut w, a, b, 40), "the shooter is marked for a base Ghost too");
    assert!(w.pg.mark_until[a] <= w.tick + t.obj_decoy_mark_ticks);
    assert_eq!(w.sg.hp16[b], w.pg.hp_max16[b], "no damage");
    run(&mut w, t.obj_decoy_mark_ticks as usize + 2);
    assert_eq!(w.pg.mark[a].0, super::sg::NONE);
}

// ---- playtest-round-10: decoys glide and never affect their owner ----

/// Stop every decoy's glide: for tests about something else that expect the decoy to stay where it was dropped.
fn hold_decoys(w: &mut World) {
    for g in w.ob.glide.iter_mut() {
        *g = 0;
    }
}

fn decoy_slot(w: &World, a: usize) -> usize {
    (0..super::objs::PER).map(|k| a * super::objs::PER + k).find(|&o| w.ob.on[o]).expect("a decoy")
}

#[test]
fn a_decoys_fake_gunfire_never_reaches_its_owner() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    e(&mut w, a, 0);
    let (mut to_a, mut to_b) = (0, 0);
    for _ in 0..(tune().obj_decoy_noise_every as usize * 2 + 5) {
        step(&mut w);
        to_a += of(&unrel(&mut w, a), X_NOISE).len();
        to_b += of(&unrel(&mut w, b), X_NOISE).iter().filter(|n| n[0] == 1).count();
    }
    assert_eq!(to_a, 0, "the owner hears nothing from their own decoy");
    assert_eq!(to_b, 2, "others still hear it");
}

#[test]
fn a_decoy_glides_on_with_the_owners_velocity_and_stops_after_the_glide() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    w.on_move(a, 1, 1.0, 0.0);
    step(&mut w);
    let x0 = w.xs[a];
    e(&mut w, a, 0);
    w.on_move(a, 2, 0.0, 0.0);
    let o = decoy_slot(&w, a);
    assert_eq!(w.ob.x[o], x0);
    let glide = tune().obj_decoy_glide_ticks;
    let s = sonar::core::core().step() as f32;
    run(&mut w, glide as usize + 2);
    let gone = w.ob.x[o] - x0;
    let want = s * (glide + 1) as f32 / 2.0;
    assert!((gone - want).abs() <= s, "travelled {gone}, want about {want}");
    assert!((w.ob.y[o] - 1000.0).abs() < 0.01);
    let x1 = w.ob.x[o];
    let moved = of(&events(&mut w, a), X_OWN_OBJ).iter().filter(|f| f[3] == 4).count();
    assert!(moved as u32 >= glide - 1, "the owner hears it move: {moved}");
    run(&mut w, 40);
    assert_eq!(w.ob.x[o], x1, "stopped");
    assert!(of(&events(&mut w, a), X_OWN_OBJ).iter().all(|f| f[3] != 4), "no moves once stopped");
}

#[test]
fn a_decoy_dropped_while_still_drifts_along_the_owners_facing_at_half_speed() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    w.on_move(a, 1, 0.0, 1.0); // face down
    step(&mut w);
    w.on_move(a, 2, 0.0, 0.0);
    step(&mut w);
    let y0 = w.ys[a];
    e(&mut w, a, 0);
    let o = decoy_slot(&w, a);
    let glide = tune().obj_decoy_glide_ticks;
    let s = sonar::core::core().step() as f32 * tune().obj_decoy_still_speed;
    run(&mut w, glide as usize + 2);
    let gone = w.ob.y[o] - y0;
    let want = s * (glide + 1) as f32 / 2.0;
    assert!((gone - want).abs() <= s, "drifted {gone}, want about {want}");
}

#[test]
fn the_owners_death_mid_glide_removes_the_decoy_and_the_next_one_glides_afresh() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 3000.0);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    w.on_move(a, 1, 1.0, 0.0);
    step(&mut w);
    e(&mut w, a, 0);
    run(&mut w, 10);
    events(&mut w, a);
    w.damage_player(a, u16::MAX, b as u32, 0);
    assert!(w.ob.live.is_empty(), "removed with its owner");
    events(&mut w, a);
    run(&mut w, 5);
    assert!(of(&events(&mut w, a), X_OWN_OBJ).iter().all(|f| f[3] != 4), "no moves after removal");
    // a fresh Ghost later: the new decoy starts its own glide from the drop point
    w.sg.until[a] = 0;
    run(&mut w, 5);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    w.on_move(a, 2, 0.0, 0.0);
    let (x0, y0) = (w.xs[a], w.ys[a]);
    e(&mut w, a, 0);
    let o = decoy_slot(&w, a);
    assert_eq!((w.ob.x[o], w.ob.y[o]), (x0, y0));
    assert_eq!(w.ob.glide[o], tune().obj_decoy_glide_ticks);
}

#[test]
fn a_gliding_decoy_never_enters_rock_and_is_hit_where_it_stopped() {
    // slab_map: everything at x >= 400 is rock
    let mut w = plain(slab_map());
    let a = spawn_at(&mut w, 1, "ann", 300.0, 100.0);
    let b = spawn_at(&mut w, 2, "bob", 100.0, 300.0);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    w.on_move(a, 1, 1.0, 0.0);
    step(&mut w);
    e(&mut w, a, 0);
    w.on_move(a, 2, 0.0, 0.0);
    put(&mut w, a, 100.0, 380.0);
    let o = decoy_slot(&w, a);
    for _ in 0..tune().obj_decoy_glide_ticks + 2 {
        step(&mut w);
        assert!(w.map.allowed_at(w.ob.x[o], w.ob.y[o], 0), "in rock at {}", w.ob.x[o]);
    }
    assert!(w.ob.x[o] > 350.0, "it reached the wall");
    // a shot along its row from bob hits it there (the collision grid followed it)
    let (dx, dy) = (w.ob.x[o], w.ob.y[o]);
    put(&mut w, b, dx - 150.0, dy);
    step(&mut w);
    for _ in 0..3 {
        fresh(&mut w, b);
        ext(&mut w, b, X_FIRE, &fire_payload(0));
        run(&mut w, tune().fire_cd_ticks as usize + 1);
        if !w.ob.on[o] {
            break;
        }
    }
    assert!(!w.ob.on[o], "destroyed by shots at its glide end");
}

#[test]
fn a_held_decoy_is_a_noisy_30_hp_copy_of_the_ship_that_dies_to_a_shot() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    e(&mut w, a, 0);
    hold_decoys(&mut w);
    assert_eq!(w.ob.live.len(), 1);
    let kit = events(&mut w, a).into_iter().filter(|f| f.0 == X_KIT).last().unwrap().1;
    assert_eq!((kit[3], kit[4]), (1, 1), "KIT: 1 of 1 decoys out");
    // the owner leaves; bob is in the decoy's floodlight
    put(&mut w, a, 3000.0, 3000.0);
    let (mut draws, mut noises) = (0, Vec::new());
    for k in 0..130 {
        step(&mut w);
        let ub = unrel(&mut w, b);
        for d in of(&ub, X_DECOY) {
            assert_eq!((rdf(d, 2), rdf(d, 6), d[10]), (1000.0, 1000.0, GHOST));
            assert_eq!(&d[11..], b"\x03ann");
            draws += 1;
        }
        for n in of(&ub, X_NOISE) {
            noises.push((k, n[0]));
        }
        assert!(of(&unrel(&mut w, a), X_DECOY).is_empty(), "not to the owner");
    }
    assert!(draws >= 120);
    assert_eq!(noises.iter().map(|n| n.1).collect::<Vec<_>>(), vec![1, 1], "a danger noise every 60 ticks");
    // a ping from bob shows it as a Ghost-shaped ann
    put(&mut w, b, 1500.0, 1000.0);
    step(&mut w);
    w.sg.charge[b] = 250;
    ext(&mut w, b, X_PING, &ping_payload());
    let echoes = collect_u(&mut w, b, 12, X_ECHO);
    assert_eq!(echoes.len(), 1);
    assert_eq!((echoes[0][2], rd32(&echoes[0], 3)), (0, w.ids[a]));
    assert_eq!((rdf(&echoes[0], 7), *echoes[0].last().unwrap()), (1000.0, GHOST));
    // ceil(obj_decoy_hp / damage) shots destroy it, each a hit like on a player
    let shots = (tune().obj_decoy_hp as f32 / tune().damage as f32).ceil() as usize;
    for k in 0..shots {
        assert_eq!(w.ob.live.len(), 1, "alive before shot {k}");
        w.sg.fire_ready[b] = w.tick;
        ext(&mut w, b, X_FIRE, &fire_payload(32768));
        let ended = collect_u(&mut w, b, 45, X_SHOT_END);
        assert_eq!(ended[0][2], 2, "SHOT_END reason 2, same as a player");
    }
    assert_eq!(w.ob.live.len(), 0);
    let ev = events(&mut w, a);
    assert!(of(&ev, X_OWN_OBJ).iter().any(|o| o[3] == 2), "the owner is told it is gone");
}

#[test]
fn decoy_limits_oldest_replaced_mimic_two_and_the_owners_death_removes_them() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let m = spawn_at(&mut w, 2, "mim", 2000.0, 1000.0);
    let v = spawn_at(&mut w, 3, "vic", 2400.0, 1000.0);
    classed(&mut w, a, GHOST);
    specced(&mut w, m, GHOST, 2);
    settle(&mut w);
    for _ in 0..3 {
        e(&mut w, a, 0);
        w.pg.e_ready[a] = 0;
    }
    assert_eq!(w.ob.count(a, 2, 4), 1);
    for _ in 0..3 {
        e(&mut w, m, 0);
        w.pg.e_ready[m] = 0;
    }
    assert_eq!(w.ob.count(m, 2, 4), 2, "Mimic: two");
    // Mimic decoys give out fake ping passes every ping_full_ticks
    let passes = collect_u(&mut w, v, 120, X_PING_PASS);
    assert!(passes.len() >= 2, "fake passes: {}", passes.len());
    assert!(passes.iter().all(|p| p[5] == 0));
    let ev = events(&mut w, m);
    assert!(of(&ev, X_OWN_OBJ).iter().any(|o| o[3] == 2), "an old one was removed");
    w.damage_player(m, u16::MAX, u32::MAX, 0);
    assert_eq!(w.ob.count(m, 2, 4), 0, "gone with its owner");
    assert_eq!(w.ob.count(a, 2, 4), 1);
}

#[test]
fn a_decoys_noise_is_what_the_leviathan_hears() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + dir * 600.0, hy);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    e(&mut w, a, 0);
    hold_decoys(&mut w);
    put(&mut w, a, hx + dir * 3000.0, hy + 3000.0);
    run(&mut w, 62);
    assert_eq!(w.lev.hear.0, 3, "weight 3");
    assert!(((w.lev.hear.1 - (hx + dir * 600.0)).abs() < 1.0) && (w.lev.hear.2 - hy).abs() < 1.0);
}

/// playtest-round-9 AC1: the HUD hears when a Q effect ends, so the card can refill.
#[test]
fn a_kit_is_sent_when_barrage_ends_with_the_rest_of_the_cooldown() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    classed(&mut w, a, HUNTER);
    settle(&mut w);
    events(&mut w, a);
    q(&mut w, a);
    let kits = |w: &mut World| -> Vec<Vec<u8>> { of(&events(w, a), X_KIT).into_iter().cloned().collect() };
    let k = kits(&mut w);
    assert_eq!(k.len(), 1);
    assert_eq!(k[0][0], 1, "running");
    let active = tune().obj_barrage_ticks;
    let cd = tune().cls_q_cd[HUNTER as usize - 1];
    // the Q lands before the next step, so Barrage covers the next `active` steps (ticks T..T+active-1)
    run(&mut w, active as usize);
    assert!(kits(&mut w).is_empty(), "nothing while Barrage runs");
    run(&mut w, 1);
    let k = kits(&mut w);
    assert_eq!(k.len(), 1, "one KIT the tick Barrage ends");
    assert_eq!(k[0][0], 2, "recharging");
    assert_eq!(u16::from_le_bytes([k[0][1], k[0][2]]) as u32, cd - active);
    run(&mut w, 30);
    assert!(kits(&mut w).is_empty(), "and only one");
}

/// A Corvette buoy (shorter than the cooldown) also gets its end KIT; dying mid-Barrage sends none.
#[test]
fn a_buoy_end_sends_a_kit_and_a_death_mid_barrage_does_not() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 3000.0);
    classed(&mut w, a, CORVETTE);
    classed(&mut w, b, HUNTER);
    settle(&mut w);
    q(&mut w, a);
    q(&mut w, b);
    events(&mut w, a);
    events(&mut w, b);
    w.damage_player(b, u16::MAX, a as u32, 0);
    events(&mut w, b);
    run(&mut w, tune().obj_buoy_ticks as usize + 1);
    let k = of(&events(&mut w, a), X_KIT).into_iter().cloned().collect::<Vec<_>>();
    assert_eq!(k.len(), 1, "buoy end");
    assert_eq!(k[0][0], 2);
    assert!(of(&events(&mut w, b), X_KIT).is_empty(), "no KIT for the dead Hunter's Barrage");
    assert!(w.pg.qend_list.is_empty());
}

/// A Shockwave has no running effect: no end KIT.
#[test]
fn a_shockwave_sends_no_end_kit() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    classed(&mut w, a, IRONCLAD);
    settle(&mut w);
    q(&mut w, a);
    assert_eq!(of(&events(&mut w, a), X_KIT).len(), 1);
    run(&mut w, 60);
    assert!(of(&events(&mut w, a), X_KIT).is_empty());
}

#[test]
fn barrage_halves_the_reload_for_two_seconds_and_the_reaver_feeds_on_kills() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 1000.0);
    classed(&mut w, a, HUNTER);
    specced(&mut w, b, HUNTER, 2);
    settle(&mut w);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    assert_eq!(w.sg.fire_ready[a], w.tick + tune().fire_cd_ticks);
    run(&mut w, 20);
    q(&mut w, a);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    assert_eq!(w.sg.fire_ready[a], w.tick + tune().fire_cd_ticks / 2, "halved");
    run(&mut w, 45);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    assert_eq!(w.sg.fire_ready[a], w.tick + tune().fire_cd_ticks, "over after 40 ticks");
    // the Reaver's Barrage lasts 80
    q(&mut w, b);
    assert_eq!(w.pg.barrage_until[b], w.tick + tune().obj_barrage_ticks_reaver);
    // a kill restores 40 HP
    w.sg.hp16[b] = 20 * 16;
    let c = spawn_at(&mut w, 3, "cat", 3100.0, 1000.0);
    settle(&mut w);
    w.sg.hp16[b] = 20 * 16;
    w.damage_player(c, u16::MAX, b as u32, 0);
    assert_eq!(hp(&w, b), 20 + tune().obj_reaver_heal);
}

#[test]
fn a_guided_torpedo_follows_the_steer_point_hits_twice_as_hard_and_is_one_at_a_time() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1300.0, 1200.0);
    classed(&mut w, a, HUNTER);
    settle(&mut w);
    e(&mut w, a, 0);
    assert_ne!(w.pg.guided[a], 0);
    let id = w.pg.guided[a];
    e(&mut w, a, 0);
    assert!(of(&events(&mut w, a), S_REJECT).iter().any(|r| r.as_slice() == [X_SECONDARY, R_NOT_ALLOWED]), "only one at a time");
    let (mut guided, mut kind, mut end) = (0, 9, 9);
    for _ in 0..60 {
        steer(&mut w, a, 1300.0, 1200.0);
        step(&mut w);
        let ua = unrel(&mut w, a);
        for g in of(&ua, X_GUIDED) {
            assert_eq!((g.len(), rd16(g, 0)), (10, id));
            guided += 1;
        }
        for s in of(&ua, X_SHOT) {
            kind = s[16];
        }
        for s in of(&ua, X_SHOT_END) {
            end = s[2];
        }
        assert!(of(&unrel(&mut w, b), X_GUIDED).is_empty());
    }
    assert_eq!((kind, end), (2, 2), "SHOT kind 2, ended on a player");
    assert!(guided > 10);
    let hunter = w.pg.dmg16[a];
    assert_eq!(w.sg.hp16[b], 1600 - (hunter as f32 * tune().obj_guided_damage) as u16, "obj_guided_damage x a Hunter's hit");
    assert_eq!(w.pg.guided[a], 0, "free again");
    // a Sniper's guided torpedo has more life
    let t = tune();
    assert!(t.obj_guided_life > 1.0 && t.obj_sniper_guided > 1.0);
    // normal torpedoes are allowed while one flies
    w.pg.e_ready[a] = 0;
    e(&mut w, a, 0);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    assert_eq!(w.sg.bl.len(), 2);
}

#[test]
fn a_sniper_torpedo_flies_obj_sniper_speed_times_faster() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    specced(&mut w, a, HUNTER, 1);
    settle(&mut w);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    assert!((w.sg.bl.spd[0] - tune().bullet_step() * tune().obj_sniper_speed).abs() < 1e-3);
}

#[test]
fn shockwave_hurts_everyone_in_200_reveals_past_the_floodlight_and_is_loud() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    let c = spawn_at(&mut w, 3, "cat", 1250.0, 1000.0);
    let d = spawn_at(&mut w, 4, "dan", 1000.0, 1900.0);
    let e2 = spawn_at(&mut w, 5, "eve", 1000.0, 1180.0);
    classed(&mut w, a, IRONCLAD);
    settle(&mut w);
    let t0 = w.tick;
    q(&mut w, a);
    assert_eq!(hp(&w, a), (100.0 * (1.0 + tune().cls_ironclad_hp)).round() as u16);
    let s = 100 - tune().obj_shock_damage;
    assert_eq!((hp(&w, b), hp(&w, e2), hp(&w, c)), (s, s, 100), "obj_shock_damage inside 200, nothing outside");
    let ua = unrel(&mut w, a);
    let echoes = of(&ua, X_ECHO);
    assert_eq!(echoes.len(), 1, "only the one past the floodlight but inside the blast is revealed");
    assert_eq!(rd32(echoes[0], 3), w.ids[e2]);
    let ub = unrel(&mut w, b);
    assert_eq!(of(&ub, X_BLAST)[0].len(), 11);
    assert_eq!(of(&ub, X_BLAST)[0][0], 0);
    let ud = unrel(&mut w, d);
    assert!(of(&ud, X_NOISE).iter().any(|n| n[0] == 1), "everyone within hearing gets a danger arc");
    // cooldown: 10 s
    q(&mut w, a);
    assert!(of(&events(&mut w, a), S_REJECT).iter().any(|r| r[1] == R_COOLDOWN));
    assert_eq!(w.pg.q_ready[a], t0 + tune().cls_q_cd[3]);
}

#[test]
fn a_juggernaut_shockwave_reaches_260_for_its_damage_and_reveals_those_outside_the_floodlight() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1240.0, 1000.0);
    let c = spawn_at(&mut w, 3, "cat", 1300.0, 1000.0);
    specced(&mut w, a, IRONCLAD, 2);
    settle(&mut w);
    assert_eq!(hp(&w, a), (100.0 * (1.0 + tune().cls_ironclad_hp + tune().cls_jugg_hp)).round() as u16, "Ironclad + Juggernaut HP");
    q(&mut w, a);
    assert_eq!((hp(&w, b), hp(&w, c)), (100 - tune().obj_shock_damage_jugg, 100));
    let ua = unrel(&mut w, a);
    let echoes = of(&ua, X_ECHO);
    assert_eq!(echoes.len(), 1, "only the one outside the floodlight but inside the blast");
    assert_eq!((rd16(echoes[0], 0), echoes[0][2], rd32(echoes[0], 3)), (0xFFFF, 0, w.ids[b]));
}

#[test]
fn mines_are_carried_three_dropped_one_at_a_time_and_e_with_none_left_reloads() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 3000.0);
    classed(&mut w, a, IRONCLAD);
    settle(&mut w);
    let kit = |w: &mut World| events(w, a).into_iter().filter(|f| f.0 == X_KIT).last().unwrap().1;
    for k in 0..3 {
        put(&mut w, a, 1000.0, 1000.0 + 200.0 * k as f32);
        e(&mut w, a, 0);
        let kt = kit(&mut w);
        assert_eq!((kt[3], kt[4]), (2 - k as u8, 3), "KIT count / capacity");
        run(&mut w, 12);
    }
    assert_eq!(w.ob.count(a, 4, 10), 3);
    // an E too soon after a drop is a cooldown
    // with 0 left, E removes all of them without damage and refills
    let _ = b;
    e(&mut w, a, 0);
    assert_eq!(w.ob.count(a, 4, 10), 0);
    assert_eq!(w.pg.mines[a], 3);
    let ev = events(&mut w, a);
    assert_eq!(of(&ev, X_OWN_OBJ).iter().filter(|o| o[0] == 2 && o[3] == 2).count(), 3, "three removals");
    assert_eq!(hp(&w, a), (100.0 * (1.0 + tune().cls_ironclad_hp)).round() as u16);
}

#[test]
fn a_mine_arms_after_a_second_blasts_for_its_damage_shows_in_the_floodlight_only_and_a_shot_destroys_it() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1600.0, 1000.0);
    classed(&mut w, a, IRONCLAD);
    settle(&mut w);
    e(&mut w, a, 0);
    put(&mut w, a, 3000.0, 3000.0);
    let oid = of(&events(&mut w, a), X_OWN_OBJ)[0][1..3].to_vec();
    run(&mut w, 2);
    // not armed yet: bob drives over it unharmed
    put(&mut w, b, 1000.0, 1000.0);
    run(&mut w, 5);
    assert_eq!(hp(&w, b), 100, "unarmed");
    put(&mut w, b, 1600.0, 1000.0);
    run(&mut w, 20);
    let armed = of(&events(&mut w, a), X_OWN_OBJ).iter().any(|o| o[3] == 1);
    assert!(armed, "owner told when it arms");
    // playtest-round-11: pings never echo mines, and nothing shows it outside the floodlight
    w.sg.charge[b] = 250;
    ext(&mut w, b, X_PING, &ping_payload());
    assert!(collect_u(&mut w, b, 10, X_ECHO).iter().all(|f| f[2] != 3), "no mine echo");
    assert!(collect_u(&mut w, b, 10, X_MINE).is_empty(), "600 units away: no MINE");
    // inside bob's floodlight it is shown (4 Hz), never to its owner
    put(&mut w, b, 1000.0 + tune().floodlight - 20.0, 1000.0);
    let _ = unrel(&mut w, a);
    let seen = collect_u(&mut w, b, 10, X_MINE);
    assert!(seen.len() >= 2, "a MINE record every 5 ticks: {}", seen.len());
    assert_eq!((seen[0].len(), &seen[0][0..2]), (10, &oid[..]), "u16 id, f32 x, f32 y");
    assert!(of(&unrel(&mut w, a), X_MINE).is_empty(), "the owner draws its own");
    assert_eq!(hp(&w, b), 100, "outside contact range");
    put(&mut w, b, 1600.0, 1000.0);
    assert_eq!(w.pg.mines[a], 2);
    // a shot from bob destroys it: reason 5, no damage
    ext(&mut w, b, X_FIRE, &fire_payload(32768));
    let mut ends = Vec::new();
    for _ in 0..45 {
        step(&mut w);
        ends.extend(of(&unrel(&mut w, b), X_SHOT_END).into_iter().cloned());
        if w.ob.live.is_empty() {
            break;
        }
    }
    assert_eq!(w.ob.live.len(), 0, "the mine is destroyed");
    assert_eq!(w.pg.mines[a], 3, "a shot mine comes back to its Ironclad");
    assert!(ends.is_empty(), "and the shooter is told nothing about it");
    assert_eq!(w.sg.bl.len(), 1, "the shot flies on");
    assert_eq!(hp(&w, b), 100);
    // let that shot expire so it cannot reach the next mine
    run(&mut w, tune().bullet_life_ticks as usize);
    assert_eq!(w.sg.bl.len(), 0);
    // a second, armed mine goes off under bob
    put(&mut w, a, 1000.0, 1000.0);
    run(&mut w, 1);
    e(&mut w, a, 0);
    assert_eq!(w.pg.mines[a], 2);
    put(&mut w, a, 3000.0, 3000.0);
    run(&mut w, 25);
    let _ = events(&mut w, a);
    put(&mut w, b, 1005.0, 1000.0);
    run(&mut w, 2);
    assert_eq!(hp(&w, b), 100 - tune().obj_mine_damage, "obj_mine_damage on contact");
    assert_eq!(w.pg.mines[a], 3, "a detonated mine comes back at once (playtest-round-11)");
    let ev = events(&mut w, a);
    assert_eq!(of(&ev, X_KIT).last().map(|k| k[3]), Some(3), "KIT tells the owner");
    assert_eq!(w.states[a] >> 6, 3, "the side mines show again");
    let ub = unrel(&mut w, b);
    assert!(of(&ub, X_BLAST).iter().any(|x| x[0] == 1));
    assert!(of(&ev, X_OWN_OBJ).iter().any(|o| o[3] == 3), "detonated");
    assert_eq!(w.ob.live.len(), 0);
}

#[test]
fn minelayer_carries_six_and_a_detonation_sets_off_its_neighbours() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 3000.0);
    specced(&mut w, a, IRONCLAD, 1);
    settle(&mut w);
    assert_eq!(w.pg.mines[a], 6);
    e(&mut w, a, 0);
    run(&mut w, 12);
    put(&mut w, a, 1100.0, 1000.0);
    e(&mut w, a, 0);
    put(&mut w, a, 3500.0, 3500.0);
    run(&mut w, 25);
    assert_eq!(w.ob.count(a, 4, 10), 2);
    put(&mut w, b, 1000.0, 1000.0);
    run(&mut w, 2);
    assert_eq!(w.ob.count(a, 4, 10), 1, "the first went off");
    run(&mut w, 2);
    assert_eq!(w.ob.count(a, 4, 10), 0, "and set off the one 100 units away");
    assert_eq!(w.pg.mines[a], 6, "both came back, never above the cap");
}

#[test]
fn a_minelayer_mine_deals_the_minelayer_damage() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 3000.0);
    specced(&mut w, a, IRONCLAD, 1);
    settle(&mut w);
    e(&mut w, a, 0);
    put(&mut w, a, 3500.0, 3500.0);
    run(&mut w, 25);
    // room for any tuned mine damage without dying
    w.pg.hp_max16[b] = 400 * 16;
    w.sg.hp16[b] = 400 * 16;
    put(&mut w, b, 1005.0, 1000.0);
    run(&mut w, 2);
    assert_eq!(hp(&w, b), 400 - tune().obj_mine_damage_minelayer, "obj_mine_damage_minelayer on contact");
}

#[test]
fn death_resets_everything_and_removes_every_object() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 3000.0);
    specced(&mut w, a, IRONCLAD, 1);
    settle(&mut w);
    lvl(&mut w, a, 14);
    for i in 0..3 {
        fresh(&mut w, a);
        ext(&mut w, a, X_STAT, &[i]);
    }
    e(&mut w, a, 0);
    run(&mut w, 12);
    put(&mut w, a, 1200.0, 1000.0);
    e(&mut w, a, 0);
    assert_eq!(w.ob.count(a, 4, 10), 2);
    assert!(w.pg.stats[a][0] > 0);
    events(&mut w, a);
    w.damage_player(a, u16::MAX, b as u32, 0);
    assert_eq!((w.pg.level[a], w.pg.points[a], w.pg.class[a], w.pg.spec[a]), (1, 0, 0, 0));
    assert_eq!(w.pg.stats[a], [0; 7]);
    assert_eq!(w.ob.live.len(), 0, "no object survives");
    assert_eq!(w.sg.xp[a], 0);
    let p = last_progress(&mut w, a);
    assert_eq!((p[0], p[1], p[9], p[10]), (1, 0, 0, 0));
    assert_eq!(rd16(&p, 11), tune().hp_max, "hp_max back to the base");
    assert_eq!(w.states[a], F_PHANTOM, "no class shape while a phantom");
    // the victim respawns as a level 1 ship with the base HP
    run(&mut w, (tune().phantom_ticks + 2) as usize);
    assert_eq!(hp(&w, a), tune().hp_max);
    // bob crosses the old spots unharmed
    put(&mut w, b, 1000.0, 1000.0);
    run(&mut w, 30);
    assert_eq!(hp(&w, b), tune().hp_max);
}

#[test]
fn stealth_and_class_cut_shorten_how_far_a_ping_reveals_you() {
    let mut w = open_world();
    let b = spawn_at(&mut w, 1, "bob", 1000.0, 1000.0);
    let r = tune().wave_range;
    let far = r * 0.77; // past both reveal cuts
    let a = spawn_at(&mut w, 2, "ann", 1000.0 + far, 1000.0);
    let g = spawn_at(&mut w, 3, "gus", 1000.0, 1000.0 + far);
    classed(&mut w, g, GHOST);
    lvl(&mut w, a, 30);
    for _ in 0..5 {
        fresh(&mut w, a);
        ext(&mut w, a, X_STAT, &[6]);
    }
    settle(&mut w);
    w.sg.charge[b] = 250;
    ext(&mut w, b, X_PING, &ping_payload());
    let ids: Vec<u32> = collect_u(&mut w, b, 20, X_ECHO).iter().map(|e| rd32(e, 3)).collect();
    // a: range * (1 - 0.4) < far, g: range * 0.75 < far
    assert!(ids.is_empty(), "neither is revealed past the cuts: {ids:?}");
    let t = tune();
    put(&mut w, a, 1000.0 + r * (0.97 - 5.0 * t.stat_reveal), 1000.0); // inside 1 - 5 stealth points
    put(&mut w, g, 1000.0, 1000.0 + r * (0.95 - t.cls_ghost_cut)); // inside the Ghost cut
    step(&mut w);
    w.sg.charge[b] = 250;
    ext(&mut w, b, X_PING, &ping_payload());
    let mut ids: Vec<u32> = collect_u(&mut w, b, 20, X_ECHO).iter().map(|e| rd32(e, 3)).collect();
    ids.sort();
    assert_eq!(ids, vec![w.ids[a], w.ids[g]]);
}

#[test]
fn hearing_is_no_longer_offered_so_nobody_hears_farther() {
    // playtest-round-13: the Hearing stat is refused; noises keep their base radius for everyone
    let mut w = open_world();
    let keen = spawn_at(&mut w, 3, "keen", 1000.0, 1900.0);
    lvl(&mut w, keen, 30);
    for _ in 0..5 {
        fresh(&mut w, keen);
        ext(&mut w, keen, X_STAT, &[5]);
    }
    settle(&mut w);
    assert_eq!(w.pg.stats[keen][5], 0);
    assert_eq!(w.hear_max(), 1.0);
}

#[test]
fn bots_that_never_send_the_new_opcodes_get_no_kit_and_no_objects() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "bot", 1000.0, 1000.0);
    settle(&mut w);
    w.give_xp(a, 700, 0, 0, None);
    let ev = events(&mut w, a);
    assert!(of(&ev, X_KIT).is_empty() && of(&ev, X_OWN_OBJ).is_empty());
    assert_eq!(of(&ev, X_PROGRESS).len(), 1, "one PROGRESS for the level-up");
    assert_eq!(w.ob.live.len(), 0);
    assert_eq!(w.pg.hear_cnt, 0);
    assert_eq!(w.hear_max(), 1.0);
}

#[test]
fn the_leviathan_patrols_a_loop_350_out_when_all_is_quiet() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    run(&mut w, 150);
    let mut min_move = f32::MAX;
    let mut angle = 0.0f32;
    let (mut px, mut py) = (w.lev.x, w.lev.y);
    for k in 0..700 {
        step(&mut w);
        let r = ((w.lev.x - hx).powi(2) + (w.lev.y - hy).powi(2)).sqrt();
        assert!((r - 350.0).abs() < 40.0, "tick {k}: radius {r}");
        min_move = min_move.min((w.lev.x - px).hypot(w.lev.y - py));
        let a0 = (py - hy).atan2(px - hx);
        let a1 = (w.lev.y - hy).atan2(w.lev.x - hx);
        angle += (a1 - a0 + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
        (px, py) = (w.lev.x, w.lev.y);
    }
    assert!(min_move > 1.0, "never sits still: {min_move}");
    assert!(angle.abs() > std::f32::consts::TAU, "a full lap in 700 ticks: {angle}");
}

#[test]
fn the_leviathan_hunts_noise_out_to_900_then_swims_back_to_the_loop() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    assert_eq!(tune().lev_leash, 900.0);
    run(&mut w, 200);
    // a steady noise 800 from the centre, near enough to hear
    let (nx, ny) = (hx + dir * 800.0, hy);
    let mut far = 0.0f32;
    for _ in 0..400 {
        w.lev_noise(nx, ny, 4);
        step(&mut w);
        let r = ((w.lev.x - hx).powi(2) + (w.lev.y - hy).powi(2)).sqrt();
        assert!(r <= 900.5, "leash {r}");
        far = far.max(r);
    }
    assert!(far > 700.0, "it went out to the noise: {far}");
    // quiet again: back on the loop within a few seconds
    run(&mut w, 100 + 250);
    let r = ((w.lev.x - hx).powi(2) + (w.lev.y - hy).powi(2)).sqrt();
    assert!((r - 350.0).abs() < 60.0, "back at {r}");
}

#[test]
fn debug_level_suffix_grants_a_level_only_with_the_env_flag() {
    let mut w = open_world();
    w.pg.debug_level = true;
    let a = join(&mut w, 1, "ann~L12");
    assert_eq!(w.names[a], "ann", "suffix stripped");
    assert_eq!((w.pg.level[a], w.pg.points[a]), (12, 6)); // a point every other level (playtest-round-13)
    assert_eq!(w.sg.xp[a], tune().prog_xp[11]);
    let p = last_progress(&mut w, a);
    assert_eq!((p[0], p[1]), (12, 6));
    // every life: death puts it back at level 12
    w.damage_player(a, u16::MAX, u32::MAX, 0);
    assert_eq!((w.pg.level[a], w.pg.points[a]), (12, 6));
    assert_eq!(w.sg.xp[a], tune().prog_xp[11]);
    let b = join(&mut w, 2, "bob~L31");
    assert!(w.names[b].contains("L31") && w.pg.level[b] == 1, "out of range is just a name");
    // flag off: a plain name
    let mut w = open_world();
    let c = join(&mut w, 1, "cat~L12");
    assert!(w.names[c].contains("L12") && (w.pg.level[c], w.pg.points[c]) == (1, 0));
}

#[test]
fn steer_ignores_bad_input_and_non_hunters() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let c = spawn_at(&mut w, 2, "cor", 3000.0, 1000.0);
    classed(&mut w, a, HUNTER);
    classed(&mut w, c, CORVETTE);
    settle(&mut w);
    e(&mut w, a, 0);
    let before = w.pg.steer[a];
    for (x, y) in [(f32::NAN, 5.0), (5.0, f32::INFINITY), (f32::NEG_INFINITY, f32::NAN)] {
        steer(&mut w, a, x, y);
        assert_eq!(w.pg.steer[a], before);
    }
    ext(&mut w, a, X_STEER, &[1, 2, 3]);
    ext(&mut w, a, X_STEER, &[0; 9]);
    assert_eq!(w.pg.steer[a], before, "bad lengths");
    steer(&mut w, a, 1234.0, 987.0);
    assert_eq!(w.pg.steer[a], (1234.0, 987.0));
    // a Corvette (no guided torpedo) changes nothing
    let c0 = w.pg.steer[c];
    steer(&mut w, c, 1.0, 2.0);
    assert_eq!(w.pg.steer[c], c0);
}

#[test]
fn a_decoys_echo_carries_exactly_what_its_owners_echo_does() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1400.0);
    let b = spawn_at(&mut w, 2, "bob", 1250.0, 1000.0);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    put(&mut w, a, 1000.0, 1000.0);
    e(&mut w, a, 0);
    put(&mut w, a, 1000.0, 1400.0);
    step(&mut w);
    w.sg.charge[b] = 250;
    ext(&mut w, b, X_PING, &ping_payload());
    let echoes = collect_u(&mut w, b, 15, X_ECHO);
    assert_eq!(echoes.len(), 2, "the decoy and the real ship");
    let (dec, real) = if rdf(&echoes[0], 11) == 1000.0 && rdf(&echoes[0], 7) == 1000.0 { (&echoes[0], &echoes[1]) } else { (&echoes[1], &echoes[0]) };
    assert_eq!(dec.len(), real.len());
    assert_eq!(dec[2..7], real[2..7], "kind and id");
    assert_eq!(dec[15..], real[15..], "name and class");
}

#[test]
fn a_shot_decoy_gives_the_shooter_a_plain_player_hit() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1300.0, 1000.0);
    classed(&mut w, a, GHOST);
    settle(&mut w);
    e(&mut w, a, 0);
    hold_decoys(&mut w);
    put(&mut w, a, 3000.0, 3000.0);
    step(&mut w);
    ext(&mut w, b, X_FIRE, &fire_payload(32768));
    let mut ends = Vec::new();
    let mut waves = 0;
    for _ in 0..25 {
        step(&mut w);
        let ub = unrel(&mut w, b);
        ends.extend(of(&ub, X_SHOT_END).into_iter().map(|e| e[2]));
        waves += of(&ub, X_WAVE).len();
    }
    assert_eq!(ends, vec![2]);
    assert!(waves >= 1, "the kill wave reaches the shooter like a real kill's");
}

// ------------------------------------------------------------ look-and-feel pass

/// Run `n` ticks and return the last KILL_FEED broadcast seen.
fn feed_in(w: &mut World, n: u32) -> Option<Vec<u8>> {
    let mut feed = None;
    for _ in 0..n {
        w.simulate();
        if let Some(f) = bcast_ops(w, X_KILL_FEED).first() {
            feed = Some(f.clone());
        }
        w.encode_and_grid();
        w.end_tick();
    }
    feed
}

#[test]
fn kill_feed_entries_end_in_a_weapon_and_killer_class_byte() {
    // a Hunter's torpedo: weapon 0, class 3
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    classed(&mut w, a, HUNTER);
    settle(&mut w);
    w.sg.hp16[b] = 10;
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    let f = feed_in(&mut w, 40).expect("feed");
    assert_eq!(f[f.len() - 9], 0x30);
    // an Ironclad's mine: weapon 2, class 4
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 3000.0);
    classed(&mut w, a, IRONCLAD);
    settle(&mut w);
    e(&mut w, a, 0);
    put(&mut w, a, 2000.0, 2000.0);
    run(&mut w, 25);
    w.sg.hp16[b] = 10;
    put(&mut w, b, 1005.0, 1000.0);
    let f = feed_in(&mut w, 25).expect("feed");
    assert_eq!(f[f.len() - 9], 0x42, "mine, Ironclad");
    // an Ironclad's shockwave: weapon 3, class 4
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    classed(&mut w, a, IRONCLAD);
    settle(&mut w);
    w.sg.hp16[b] = 10;
    q(&mut w, a);
    let f = feed_in(&mut w, 25).expect("feed");
    assert_eq!(f[f.len() - 9], 0x43, "shockwave, Ironclad");
    // a Hunter's guided torpedo: weapon 1, class 3; and a mine kill right after must not inherit it
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1300.0, 1200.0);
    classed(&mut w, a, HUNTER);
    settle(&mut w);
    e(&mut w, a, 0);
    w.sg.hp16[b] = 10;
    let mut feed = None;
    for _ in 0..60 {
        steer(&mut w, a, 1300.0, 1200.0);
        w.simulate();
        if let Some(f) = bcast_ops(&w, X_KILL_FEED).first() {
            feed = Some(f.clone());
        }
        w.encode_and_grid();
        w.end_tick();
    }
    let f = feed.expect("feed");
    assert_eq!(f[f.len() - 9], 0x31, "guided torpedo, Hunter");
}

#[test]
fn ironclad_flags_carry_the_mine_pairs_in_bits_6_and_7() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let c = spawn_at(&mut w, 2, "cat", 3000.0, 3000.0);
    classed(&mut w, a, IRONCLAD);
    settle(&mut w);
    assert_eq!(w.states[a] >> 6, 3, "3 of 3 pairs");
    assert_eq!((w.states[a] >> 2) & 7, IRONCLAD, "class bits untouched");
    for k in 0..3u8 {
        put(&mut w, a, 1000.0, 1000.0 + 200.0 * k as f32);
        e(&mut w, a, 0);
        assert_eq!(w.states[a] >> 6, 2 - k, "dropped {}", k + 1);
        run(&mut w, 12);
    }
    e(&mut w, a, 0); // reload
    assert_eq!(w.states[a] >> 6, 3);
    assert_eq!(w.states[c] >> 6, 0, "non-Ironclads show none");
    // Minelayer: six mines, a pair stands for two
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    specced(&mut w, a, IRONCLAD, 1);
    settle(&mut w);
    assert_eq!(w.states[a] >> 6, 3);
    for k in 0..6u8 {
        put(&mut w, a, 1000.0, 1000.0 + 100.0 * k as f32);
        e(&mut w, a, 0);
        assert_eq!(w.states[a] >> 6, (5 - k).div_ceil(2), "carried {}", 5 - k);
        run(&mut w, 12);
    }
}

#[test]
fn a_decoys_noise_has_the_type_and_radius_of_its_owners_fire_noise() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    classed(&mut w, a, GHOST);
    // the Ghost fires quieter (x0.7): the decoy must be just as quiet
    let r = w.pg.fnoise[a];
    assert!(r < tune().hear_fire);
    // listener just inside that range, one just outside
    let near = spawn_at(&mut w, 2, "near", 1000.0 + r - 20.0, 1000.0);
    let far = spawn_at(&mut w, 3, "far", 1000.0, 1000.0 + r + 20.0);
    settle(&mut w);
    e(&mut w, a, 0);
    put(&mut w, a, 3000.0, 5000.0);
    let (mut gn, mut gf) = (Vec::new(), Vec::new());
    for _ in 0..70 {
        step(&mut w);
        gn.extend(of(&unrel(&mut w, near), X_NOISE).iter().map(|n| n[0]));
        gf.extend(of(&unrel(&mut w, far), X_NOISE).iter().map(|n| n[0]));
    }
    assert_eq!(gn, vec![1], "the same danger type as a shot");
    assert!(gf.is_empty(), "same radius");
}

#[test]
fn an_echo_of_an_ironclad_carries_its_mine_pairs_in_the_class_byte() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1600.0, 1000.0);
    classed(&mut w, b, IRONCLAD);
    settle(&mut w);
    for k in 0..1u8 {
        put(&mut w, b, 1600.0, 1000.0 + 200.0 * k as f32);
        e(&mut w, b, 0);
    }
    put(&mut w, b, 1600.0, 1000.0);
    assert_eq!(w.states[b] >> 6, 2);
    w.sg.charge[a] = 250;
    ext(&mut w, a, X_PING, &ping_payload());
    let ec = collect_u(&mut w, a, 10, X_ECHO);
    let p = ec.iter().find(|p| p[2] == 0).expect("player echo");
    let cl = *p.last().unwrap();
    assert_eq!((cl & 7, cl >> 6), (IRONCLAD, 2));
}

// ------------------------------------------------------------ echo tracking

/// Ping from `a`, then run `n` ticks: the ECHO_TRACK frames `who` gets per tick.
fn tracks(w: &mut World, a: usize, who: usize, n: u32) -> Vec<Vec<Vec<u8>>> {
    w.sg.charge[a] = 250;
    fresh(w, a);
    ext(w, a, X_PING, &ping_payload());
    let mut out = Vec::new();
    for _ in 0..n {
        step(w);
        out.push(of(&unrel(w, who), X_ECHO_TRACK).into_iter().cloned().collect());
    }
    out
}

#[test]
fn an_echoed_player_is_tracked_for_30_ticks_to_the_pinger_only_with_its_live_position() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1600.0, 1000.0);
    let c = spawn_at(&mut w, 3, "cat", 3000.0, 3000.0);
    settle(&mut w);
    w.sg.charge[a] = 250;
    ext(&mut w, a, X_PING, &ping_payload());
    let (mut n, mut first, mut last, mut cnt_c) = (0, None, 0, 0);
    for k in 0..60 {
        step(&mut w);
        if k == 3 {
            put(&mut w, b, 1700.0, 1000.0); // bob moves on after being echoed
        }
        for t in of(&unrel(&mut w, a), X_ECHO_TRACK) {
            n += 1;
            assert_eq!(rd32(t, 0), w.ids[b]);
            first.get_or_insert(k);
            last = k;
            assert_eq!((rdf(t, 4), rdf(t, 8)), (w.xs[b], w.ys[b]), "live position");
            assert_eq!(t.len(), 15);
        }
        cnt_c += of(&unrel(&mut w, c), X_ECHO_TRACK).len() + of(&unrel(&mut w, b), X_ECHO_TRACK).len();
    }
    assert_eq!(n, tune().echo_track_ticks, "one a tick for 30 ticks, then it stops");
    assert_eq!(last - first.unwrap(), 29);
    assert_eq!(cnt_c, 0, "only the pinger");
}

#[test]
fn a_target_that_goes_phantom_or_dies_stops_the_track_at_once() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1600.0, 1000.0);
    settle(&mut w);
    w.sg.charge[a] = 250;
    ext(&mut w, a, X_PING, &ping_payload());
    let mut got = 0;
    for _ in 0..12 {
        step(&mut w);
        got += of(&unrel(&mut w, a), X_ECHO_TRACK).len();
    }
    assert!(got >= 3);
    w.damage_player(b, u16::MAX, a as u32, 0);
    assert_eq!(w.sg.phase[b], 1);
    for _ in 0..10 {
        step(&mut w);
        assert!(of(&unrel(&mut w, a), X_ECHO_TRACK).is_empty());
    }
}

#[test]
fn a_decoy_tracks_like_its_owner_and_the_set_is_capped_at_8_nearest_of_a_ping() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let g = spawn_at(&mut w, 2, "gus", 3000.0, 3000.0);
    classed(&mut w, g, GHOST);
    settle(&mut w);
    e(&mut w, g, 0);
    hold_decoys(&mut w); // decoy at gus's spot
    put(&mut w, g, 3000.0, 4500.0);
    put(&mut w, a, 3000.0, 2400.0);
    run(&mut w, 2);
    w.sg.until[a] = 0;
    let tr = tracks(&mut w, a, a, 40);
    let ids: Vec<u32> = tr.iter().flatten().map(|t| rd32(t, 0)).collect();
    assert!(ids.contains(&w.ids[g]), "the decoy tracks under its owner's id");
    assert!(tr.iter().flatten().all(|t| rdf(t, 8) == 3000.0), "gus himself is out of range");
    let d = tr.iter().flatten().find(|t| rd32(t, 0) == w.ids[g]).unwrap();
    assert_eq!((rdf(d, 4), rdf(d, 8)), (3000.0, 3000.0), "stationary at the decoy");
    assert_eq!(d[14] & 7, GHOST, "owner's class byte");

    // 12 targets in view of one ping: at most 8 tracks run, the rest are dropped
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    for k in 0..12u32 {
        spawn_at(&mut w, 10 + k, "x", 1300.0 + 40.0 * k as f32, 1000.0 + 30.0 * k as f32);
    }
    settle(&mut w);
    let tr = tracks(&mut w, a, a, 12);
    let max = tr.iter().map(|t| t.len()).max().unwrap();
    assert_eq!(max, 8, "slot cap");
    assert_eq!(w.sg.trk.t[a].iter().filter(|k| k.on).count(), 8);
}

#[test]
fn the_leviathan_is_shown_while_any_body_circle_is_within_floodlight_plus_the_fade_band() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 2000.0 * dir, hy);
    settle(&mut w);
    // freeze it straight along +x behind a head at the lair: tail ~ 17 x 34 behind
    w.lev.enabled = false;
    w.lev.alive = true;
    w.lev.x = hx;
    w.lev.y = hy;
    w.lev.heading = 0;
    w.lev.trail_reset();
    w.lev.body();
    let t = tune();
    let n = w.lev.nseg;
    let (tx, ty) = (w.lev.sx[n - 1], w.lev.sy[n - 1]);
    assert!((tx - hx).abs() > 400.0, "a long body");
    let show = t.floodlight + t.lev_fade_band;
    let tr = w.lev.sr[n - 1];
    let got = |w: &mut World, a: usize, x: f32, y: f32| {
        put(w, a, x, y);
        w.encode_and_grid();
        w.lev_show(0);
        !of(&unrel(w, a), X_LEVIATHAN).is_empty()
    };
    // beside the tail, far from the head
    assert!(got(&mut w, a, tx, ty + show + tr - 5.0), "near the tail");
    // beyond tail + band
    let flag = |w: &mut World, a: usize, x: f32, y: f32| {
        put(w, a, x, y);
        w.encode_and_grid();
        w.lev_show(0);
        of(&unrel(w, a), X_LEVIATHAN).first().map(|f| f[15])
    };
    assert_eq!(flag(&mut w, a, tx, ty + show + tr - 5.0), Some(0), "inside the band: full body");
    // past tail + band: only the far silhouette, flagged
    let (f0, f1) = (flag(&mut w, a, tx, ty + show + tr + 40.0), {
        w.tick += 1;
        flag(&mut w, a, tx, ty + show + tr + 40.0)
    });
    assert!(matches!((f0, f1), (Some(1), None) | (None, Some(1))), "past the band: far silhouette every 2nd tick");
    // beyond the far radius: nothing
    assert!(!got(&mut w, a, tx, ty + t.lev_far_r + tr + 40.0), "past the far radius");
    assert!(!got(&mut w, a, hx + 3000.0 * dir, hy), "far");
}

// ------------------------------------------------------------ playtest round 3

#[test]
fn ac2_a_pinged_torpedo_is_tracked_for_ten_ticks_with_its_heading_for_the_pinger_only() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1600.0, 1000.0);
    let c = spawn_at(&mut w, 3, "cat", 1000.0, 1500.0);
    settle(&mut w);
    // bob fires west (aim 32768), ann pings once it is in the water
    fresh(&mut w, b);
    ext(&mut w, b, X_FIRE, &fire_payload(32768));
    step(&mut w);
    step(&mut w);
    w.sg.charge[a] = 250;
    fresh(&mut w, a);
    ext(&mut w, a, X_PING, &ping_payload());
    let (mut echoes, mut tr, mut other) = (Vec::new(), Vec::new(), 0);
    for _ in 0..30 {
        step(&mut w);
        let u = unrel(&mut w, a);
        echoes.extend(of(&u, X_ECHO).into_iter().filter(|f| f[2] == 1).cloned());
        tr.extend(of(&u, X_ECHO_TRACK).into_iter().filter(|f| f[14] & 0x80 != 0).cloned());
        other += of(&unrel(&mut w, c), X_ECHO_TRACK).len() + of(&unrel(&mut w, b), X_ECHO_TRACK).len();
    }
    assert_eq!(echoes.len(), 1, "one bullet echo");
    let e = &echoes[0];
    assert_eq!(e.len(), 2 + 1 + 4 + 8 + 3, "wave, kind, id, x, y, heading, shot kind");
    assert_eq!(rd16(e, 15), 32768, "pointing west, the way it flies");
    assert_eq!(e[17], 0, "a plain torpedo");
    assert_eq!(tr.len(), tune().torpedo_track_ticks as usize, "10 track frames, then it freezes");
    let id = rd32(&tr[0], 0);
    let mut last = f32::MAX;
    for t in &tr {
        assert_eq!(rd32(t, 0), id);
        assert_eq!(rd16(t, 12), 32768);
        assert_eq!(t[14], 0x80, "torpedo track bit, kind 0");
        let x = rdf(t, 4);
        assert!(x < last, "it moves with the torpedo");
        last = x;
    }
    assert_eq!(other, 0, "nobody else gets tracks");
}

#[test]
fn ac5_the_leviathan_turns_at_a_set_rate_and_never_reverses_within_a_second() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let turn = tune().lev_turn;
    let mut hd: Vec<u16> = Vec::new();
    for k in 0..1190u32 {
        // noises that flip from one side of the lair to the other every 25 ticks
        let side = if (k / 25) % 2 == 0 { 1.0 } else { -1.0 };
        w.lev_noise(hx + side * 500.0, hy + 80.0 * side, 4);
        step(&mut w);
        if w.lev.alive && w.lev.state == 0 {
            hd.push(w.lev.heading);
        } else {
            hd.push(u16::MAX); // a break in the series
        }
    }
    let ang = |a: u16, b: u16| {
        let mut d = (b as f32 - a as f32) / 65536.0 * std::f32::consts::TAU;
        while d > std::f32::consts::PI {
            d -= std::f32::consts::TAU;
        }
        while d < -std::f32::consts::PI {
            d += std::f32::consts::TAU;
        }
        d
    };
    let mut worst = 0.0f32;
    for i in 1..hd.len() {
        if hd[i] != u16::MAX && hd[i - 1] != u16::MAX {
            let d = ang(hd[i - 1], hd[i]).abs();
            worst = worst.max(d);
            assert!(d <= turn + 2e-4, "tick {i}: turned {d} > {turn}");
        }
    }
    assert!(worst > turn * 0.5, "it does turn ({worst})");
    for i in 20..hd.len() {
        if hd[i - 20..=i].iter().all(|&h| h != u16::MAX) {
            let d = ang(hd[i - 20], hd[i]).abs();
            assert!(d <= 20.0 * turn + 1e-3 && d < std::f32::consts::FRAC_PI_2 + 0.2, "reversed within 20 ticks at {i}: {d}");
        }
    }
}

#[test]
fn ac6_the_far_flag_marks_a_leviathan_beyond_floodlight_plus_fade_band() {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 3000.0, hy);
    settle(&mut w);
    w.lev.enabled = false;
    w.lev.alive = true;
    let t = tune();
    let at = |w: &mut World, dy: f32| {
        w.lev.x = hx;
        w.lev.y = hy;
        w.lev.heading = 0;
        w.lev.trail_reset();
        w.lev.body();
        put(w, a, hx, hy + dy);
        w.encode_and_grid();
        w.lev_show(0);
        of(&unrel(w, a), X_LEVIATHAN).first().map(|f| f[15])
    };
    let r = t.lev_radius;
    // the viewer is r + d from the head, so the nearest circle is d away
    assert_eq!(at(&mut w, r + 250.0), Some(0), "250 away: body, no flag");
    assert_eq!(at(&mut w, r + t.floodlight + t.lev_fade_band - 10.0), Some(0), "inside floodlight + band: body");
    // far frames come every 2nd tick: exactly one of two consecutive ticks has one
    let (f0, f1) = {
        let f0 = at(&mut w, r + 850.0);
        w.tick += 1;
        let f1 = at(&mut w, r + 850.0);
        (f0, f1)
    };
    assert!(matches!((f0, f1), (Some(1), None) | (None, Some(1))), "850 away: flagged, every 2nd tick ({f0:?} {f1:?})");
    assert_eq!(at(&mut w, t.lev_far_r + r + 40.0), None, "beyond the far radius: nothing");
}

fn push_torpedo(w: &mut World, owner: usize, x: f32, y: f32, kind: u8) {
    let oid = w.ids[owner];
    w.sg.bl.push(x, y, 1.0, 0.0, owner as u32, oid, w.tick, w.tick + 50, kind, 560, 15.0);
}

fn torpedoes(w: &mut World, who: usize) -> Vec<(u16, f32, f32, u16, u8)> {
    w.encode_and_grid();
    w.send_torpedoes();
    let u = unrel(w, who);
    let mut out = Vec::new();
    for f in of(&u, X_TORPEDOES) {
        for k in 0..f[0] as usize {
            let o = 1 + 13 * k;
            out.push((rd16(f, o), rdf(f, o + 2), rdf(f, o + 6), rd16(f, o + 10), f[o + 12]));
        }
    }
    out
}

#[test]
fn ac9_enemy_torpedoes_inside_the_floodlight_are_sent_outside_are_not() {
    let mut w = open_world();
    let t = tune();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let (vx, vy) = (hx + 3000.0 * dir, hy);
    let v = spawn_at(&mut w, 1, "vic", vx, vy);
    let o = spawn_at(&mut w, 2, "own", vx, vy + 2000.0);
    let s = spawn_at(&mut w, 3, "sur", hx, hy);
    settle(&mut w);
    // far from the Surge: floodlight 150
    push_torpedo(&mut w, o, vx + 100.0, vy, 2);
    push_torpedo(&mut w, o, vx + 200.0, vy, 0);
    let got = torpedoes(&mut w, v);
    assert_eq!(got.len(), 1, "only the one inside 150");
    assert_eq!((got[0].3, got[0].4), (0, 2), "heading east, guided");
    assert!((got[0].1 - (vx + 100.0)).abs() < 1e-3);
    // your own are never listed
    push_torpedo(&mut w, v, vx + 50.0, vy, 0);
    assert_eq!(torpedoes(&mut w, v).len(), 1);
    while w.sg.bl.len() > 0 {
        w.sg.bl.remove(0);
    }
    // no growth near the Surge: 200 from a viewer standing in it is outside
    push_torpedo(&mut w, o, hx + 200.0, hy, 0);
    assert!(torpedoes(&mut w, s).is_empty());
    // cap per viewer, nearest first
    while w.sg.bl.len() > 0 {
        w.sg.bl.remove(0);
    }
    for k in 0..30 {
        push_torpedo(&mut w, o, hx + 10.0 + 5.0 * k as f32, hy + 1.0, 0);
    }
    let got = torpedoes(&mut w, s);
    assert_eq!(got.len(), t.torpedoes_max);
    assert!(got.windows(2).all(|p| p[0].1 <= p[1].1), "nearest first");
}

#[test]
fn game_info_carries_the_floodlight_tail() {
    let mut w = open_world();
    let a = join(&mut w, 1, "ann");
    let ev = frames(&w.views[a].events);
    let gi = &of(&ev, X_GAME_INFO)[0];
    assert_eq!(gi.len(), 55);
    assert_eq!([rd16(gi, 51), rd16(gi, 53)], [150, tune().lev_far_r as u16]);
}

#[test]
fn the_serial_grid_build_matches_the_parallel_one() {
    let mut w = open_world();
    let mut s = 12345u64;
    let mut rnd = || {
        s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((s >> 33) as f32) / (1u64 << 31) as f32
    };
    for i in 0..400 {
        let slot = join(&mut w, i + 1, &format!("p{i}"));
        // clusters so several players share cells, plus loners and the world's far corner
        let (x, y) = if i % 3 == 0 { (5000.0 + rnd() * 60.0, 5000.0 + rnd() * 60.0) } else if i == 7 { (9999.9, 9999.9) } else { (rnd() * 9999.0, rnd() * 9999.0) };
        put(&mut w, slot, x, y);
    }
    for tick in [3u32, 4, 5] {
        w.tick = tick;
        w.encode_and_grid_serial();
        let a = (w.grid.items.clone(), w.grid.blk.clone(), w.grid.start.clone(), w.grid.dpre.clone(), w.grid.gpos.clone(), w.grid.dblk.clone(), w.grid.thr.clone(), w.grid.gx.clone(), w.grid.dgy.clone());
        w.encode_and_grid_par();
        let b = (w.grid.items.clone(), w.grid.blk.clone(), w.grid.start.clone(), w.grid.dpre.clone(), w.grid.gpos.clone(), w.grid.dblk.clone(), w.grid.thr.clone(), w.grid.gx.clone(), w.grid.dgy.clone());
        assert!(a == b, "tick {tick}: serial and parallel grids differ");
    }
}

// ------------------------------------------------------------ playtest round 5 (server)

/// ann (Tracker) darts bob `dist` units east, then fires a torpedo `deg` degrees
/// off; returns whether bob took torpedo damage (more than the dart's 10).
fn tracker_torpedo_hits(dist: f32, mark: bool, deg: f32) -> bool {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1000.0 + dist, 1000.0);
    specced(&mut w, a, CORVETTE, 2);
    settle(&mut w);
    if mark {
        e(&mut w, a, 0);
        // the dart travels at 1.5x; give it time to land
        run(&mut w, (dist / 6.0) as usize + 20);
        assert!(w.pg.mark_until[a] > w.tick, "marked");
    }
    for _ in 0..tune().fire_cd_ticks {
        step(&mut w);
    }
    let before = hp(&w, b);
    ext(&mut w, a, X_FIRE, &fire_payload((65536.0 * deg / 360.0) as u16));
    run(&mut w, 80);
    hp(&w, b) < before
}

#[test]
fn tracker_homes_on_a_darted_target_far_away_and_not_without_a_mark() {
    let far = 600.0;
    assert!(far > 400.0);
    assert!(tracker_torpedo_hits(far, true, 8.0), "marked target at 600 is hit");
    assert!(!tracker_torpedo_hits(far, false, 8.0), "no mark: the torpedo flies straight and misses");
}

#[test]
fn tracker_does_not_home_on_a_phantom() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1600.0, 1000.0);
    specced(&mut w, a, CORVETTE, 2);
    settle(&mut w);
    w.pg.mark[a] = (b as u32, w.ids[b]);
    w.pg.mark_until[a] = w.tick + 100;
    assert!(w.bullet_goal(0, a as u32, w.ids[a]).is_some(), "live mark: goal");
    w.sg.phase[b] = 1;
    assert!(w.bullet_goal(0, a as u32, w.ids[a]).is_none(), "phantom: no goal");
}

#[test]
fn ping_range_is_the_tuned_base_plus_a_tenth_a_point() {
    let t = tune();
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    settle(&mut w);
    assert!((w.pg.range[a] - t.wave_range).abs() < 0.1, "0 points: the base");
    w.pg.stats[a][3] = 5;
    w.derive(a);
    assert!((w.pg.range[a] - t.wave_range * (1.0 + t.stat_range * 5.0)).abs() < 0.1, "5 points: +50%");
    assert_eq!(t.wave_range, 700.0, "playtest round 5 base");
    assert!((w.pg.range[a] - 1050.0).abs() < 0.1);
}

#[test]
fn a_phantom_lasts_phantom_ticks() {
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    settle(&mut w);
    w.sg.hp16[b] = 10;
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    let mut died = None;
    for _ in 0..40 {
        step(&mut w);
        if died.is_none() && w.sg.phase[b] == 1 {
            died = Some(w.tick);
        }
    }
    let died = died.expect("bob died");
    let left = w.sg.until[b] - died;
    assert!(left <= tune().phantom_ticks && left + 2 >= tune().phantom_ticks, "until = death tick + phantom_ticks (+-2): {left}");
    assert_eq!(w.sg.phase[b], 1, "still a phantom before the end");
    let n = (w.sg.until[b] - w.tick) as usize + 3;
    run(&mut w, n);
    assert_ne!(w.sg.phase[b], 1, "back after phantom_ticks");
}

#[test]
fn an_ai_wearing_a_joining_humans_name_is_renamed() {
    let mut w = open_world();
    let s = join(&mut w, 1, "Marlin");
    w.ai.is_ai.resize(s + 1, false);
    w.ai.is_ai[s] = true;
    settle(&mut w);
    let h = join(&mut w, 2, "Marlin");
    w.ai_rename_for(h);
    assert_ne!(w.names[s], "Marlin", "the AI got a new name");
    assert_eq!(w.names[h], "Marlin", "the human keeps theirs");
    assert_eq!(w.born[s], w.tick, "viewers re-learn it through the enter path");
    // and a later AI never takes a human's name
    for _ in 0..200 {
        assert_ne!(w.ai_name(), "Marlin");
    }
}

// ------------------------------------------------------------ Leviathan HP scales with the threat (L1)

/// Surface `n` spawns in a row; each one ends having taken `taken_frac` of the
/// floor HP in `stay_frac` of the stay (killed that early when `stay_frac < 1`).
fn lev_spawns(w: &mut World, n: u32, taken_frac: f32, stay_frac: f32) {
    let every = sonar::core::core().hotspot.every_ticks;
    for k in 1..=n {
        // the spawn in progress ends: killed or dived
        w.lev.taken = (tune().lev_hp as f32 * taken_frac) as u32; // a constant swarm, whatever the maximum
        if stay_frac < 1.0 {
            w.lev.alive = false;
            w.lev.ended = w.lev.since + (every as f32 * stay_frac) as u32;
        }
        w.end_tick();
        w.tick = k * every;
        w.simulate();
    }
}

#[test]
fn leviathan_hp_doubles_after_spawns_killed_in_half_the_stay() {
    let t = tune();
    let mut w = lev_world();
    w.simulate();
    assert_eq!(w.lev.hp_max, t.lev_hp, "the first spawn is the floor");
    lev_spawns(&mut w, t.lev_hp_window as u32 + 6, 1.0, 0.5);
    let want = t.lev_hp as f32 * 2.0 * t.lev_hp_target;
    let got = w.lev.hp_max as f32;
    assert!((got - want).abs() <= want * 0.05, "about 2x the floor: {got} vs {want}");
    assert_eq!(w.lev.hp, w.lev.hp_max, "full at the new maximum");
}

#[test]
fn leviathan_hp_returns_to_the_floor_when_nothing_hurts_it_and_never_goes_below() {
    let t = tune();
    let mut w = lev_world();
    w.simulate();
    lev_spawns(&mut w, 4, 1.0, 0.5);
    assert!(w.lev.hp_max > t.lev_hp);
    lev_spawns(&mut w, t.lev_hp_window as u32, 0.0, 1.0);
    assert_eq!(w.lev.hp_max, t.lev_hp, "a quiet window is the floor");
    lev_spawns(&mut w, 3, 0.1, 1.0);
    assert!(w.lev.hp_max >= t.lev_hp, "never below lev_hp");
}

#[test]
fn leviathan_scaled_hp_is_sent_and_scales_the_xp_pool() {
    let t = tune();
    let mut w = lev_world();
    w.simulate();
    lev_spawns(&mut w, t.lev_hp_window as u32 + 1, 1.0, 0.5);
    let max = w.lev.hp_max;
    assert!(max > t.lev_hp);
    // the surfaced event carries it
    let ev = bcast_ops(&w, X_LEV_EVENT);
    let s = ev.iter().rev().find(|e| e[0] == 0).expect("surfaced");
    assert_eq!(s.len(), 1 + 8 + 1 + 2 + 1, "event, x, y, empty str, u16, kind");
    assert_eq!(rd16(s, s.len() - 3) as u32, max);
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", hx + 900.0 * dir, hy);
    settle(&mut w);
    // LEV_HIT carries the scaled maximum
    w.lev.hp = 35;
    w.lev_damage(a, hx, hy, 16);
    let hit = of(&unrel(&mut w, a), X_LEV_HIT)[0].clone();
    assert_eq!(rd16(&hit, 2) as u32, max);
    let la = w.pg.level[a]; // before the kill levels it up
    w.lev_damage(a, hx, hy, 35 * 16);
    assert!(!w.lev.alive);
    let xp: u32 = of(&events(&mut w, a), X_XP).iter().filter(|f| f[0] == 2).map(|f| rd16(f, 2) as u32).sum();
    // playtest-round-13: a solo kill pays lev_xp_steps level steps whatever the HP scaling
    let pool = super::lev::lev_pool(t, la);
    let want = pool as u32 + (pool * t.lev_last_hit_bonus) as u32;
    let steps = (t.lev_xp_steps * super::prog::level_step(t, la) as f32) as i64;
    assert!((want as i64 - steps).abs() <= 2, "solo = {steps}");
    assert!((xp as i64 - want.min(65535) as i64).abs() <= 2, "xp {xp} vs {want}");
}

#[test]
fn leviathan_hp_growth_is_capped_per_spawn() {
    let t = tune();
    let mut w = lev_world();
    w.simulate();
    lev_spawns(&mut w, 4, 0.0, 1.0);
    assert_eq!(w.lev.hp_max, t.lev_hp);
    // one 2 s kill after quiet spawns: the raw rate is enormous, the step is not
    let every = sonar::core::core().hotspot.every_ticks;
    let prev = w.lev.hp_max;
    w.lev.taken = prev;
    w.lev.alive = false;
    w.lev.ended = w.lev.since + 40;
    w.end_tick();
    w.tick = 5 * every;
    w.simulate();
    assert!(w.lev.hp_max as f32 <= prev as f32 * t.lev_hp_step + 1.0, "{} vs {prev}", w.lev.hp_max);
    assert!(w.lev.hp_max > prev);
    // sustained fast kills climb by at most the step each spawn
    let mut last = w.lev.hp_max;
    for k in 6..14 {
        w.lev.taken = last;
        w.lev.alive = false;
        w.lev.ended = w.lev.since + 40;
        w.end_tick();
        w.tick = k * every;
        w.simulate();
        assert!(w.lev.hp_max as f32 <= last as f32 * t.lev_hp_step + 1.0);
        assert!(w.lev.hp_max >= last);
        last = w.lev.hp_max;
    }
}

#[test]
fn ceil_and_floor_cell_match_libm_including_negatives_and_whole_numbers() {
    let mut t = -3.0f32;
    while t < 420.0 {
        for v in [t, t.next_up(), t.next_down(), t.round()] {
            assert_eq!(super::ceil_cell(v), v.ceil().max(0.0) as usize, "ceil {v}");
            assert_eq!(super::floor_cell(v), v.floor().max(0.0) as usize, "floor {v}");
        }
        t += 0.013;
    }
    assert_eq!(super::floor_cell(f32::NAN), 0);
    assert_eq!(super::ceil_cell(f32::NAN), 0);
}

/// `select_within` (the SSE body and its scalar tail) selects exactly what the scalar test selects:
/// random points, thresholds, ranges, skips and tags.
#[test]
fn select_within_matches_the_scalar_test() {
    let mut rng = sonar::rng::SplitMix64(42);
    let n = 300;
    for round in 0..400 {
        let gx: Vec<f32> = (0..n).map(|_| (rng.f64() * 400.0) as f32).collect();
        let gy: Vec<f32> = (0..n).map(|_| (rng.f64() * 400.0) as f32).collect();
        let th: Vec<f32> = (0..n).map(|_| if rng.f64() < 0.5 { 50.05f32 * 50.05 } else { 150.5f32 * 150.5 }).collect();
        let (vx, vy) = ((rng.f64() * 400.0) as f32, (rng.f64() * 400.0) as f32);
        let a = (rng.f64() * 40.0) as usize;
        let b = a + (rng.f64() * (n - a) as f64) as usize;
        let skip = if round % 3 == 0 { usize::MAX } else { a + (rng.f64() * (b - a + 1) as f64) as usize };
        let tag = if round % 2 == 0 { 0 } else { super::DUE_TAG };
        let lim = 100.0f32 * 100.0;
        for thr in [None, Some(&th[..])] {
            let want: Vec<u32> = (a..b)
                .filter(|&k| {
                    let (dx, dy) = (gx[k] - vx, gy[k] - vy);
                    k != skip && dx * dx + dy * dy <= thr.map_or(lim, |t| t[k])
                })
                .map(|k| k as u32 | tag)
                .collect();
            let mut got = vec![7u32; 3]; // appends after what's there
            super::select_within(&gx, &gy, thr, lim, a, b, vx, vy, skip, tag, &mut got);
            assert_eq!(&got[3..], &want[..], "select_within round {round}");
        }
    }
}

// ------------------------------------------------------------ pilot (recordings)

#[test]
fn a_pilot_brain_flies_its_sub_and_its_client_gets_every_byte() {
    use crate::net::{ConnShared, Outbox};
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;
    let mut w = open_world();
    w.ai.pilot = true;
    w.ai.target = 0;
    let real = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
    w.ai_pilot_join(77, real.clone(), "pilot");
    let slot = w.conn_slot[&77];
    let st = crate::net::NetStats::default();
    let mut got = 0usize;
    // path length, not net displacement: a roaming sub can end up back near where it started
    let mut moved = 0f32;
    for _ in 0..400 {
        let (x0, y0) = (w.xs[slot], w.ys[slot]);
        w.ai_step();
        w.simulate();
        w.encode_and_grid();
        w.fanout(&st);
        w.end_tick();
        moved += (w.xs[slot] - x0).hypot(w.ys[slot] - y0);
        let mut o = real.out.lock().unwrap();
        got += o.segs.drain(..).map(|s| match s {
            crate::net::Seg::Own(v) => v.len(),
            crate::net::Seg::Shared(a) => a.len(),
        }).sum::<usize>();
        o.bytes = 0;
    }
    let seq = w.ai.pilots[0].brain.seq;
    eprintln!("pilot moved {moved:.0}, seq {seq}, client got {got} bytes");
    assert!(got > 4_000, "the client gets the pilot's frames (TICK_END every tick at least)");
    assert!(moved > 100.0, "the brain moves the sub");
    assert!(seq > 5, "the brain sends inputs");
}

#[test]
fn subs_grow_a_size_step_every_8_levels_in_hit_radius_and_flags_without_a_new_byte() {
    use super::prog::{class_bits, decode_class, size_step, F_SILENT};
    let t = tune();
    assert_eq!([1, 7, 8, 15, 16, 23, 24, 30].map(size_step), [0, 0, 1, 1, 2, 2, 3, 3]);
    // every class, size and pair count round-trips through the one byte, and the phase / Silent Run bits stay free
    for c in 0..=IRONCLAD {
        for s in 0..=3u8 {
            for p in 0..=(if c == IRONCLAD { 3u8 } else { 0 }) {
                let b = class_bits(c, s, p);
                assert_eq!(decode_class(b), (c, s, p));
                assert_eq!(b & 0x03, 0, "phase bits free");
                if c != IRONCLAD {
                    assert_eq!(b & F_SILENT, 0, "Silent Run bit free");
                }
            }
        }
    }
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 3000.0, 3000.0);
    settle(&mut w);
    let r0 = t.player_radius;
    assert_eq!(w.pg.hitr[a], r0);
    classed(&mut w, a, HUNTER);
    lvl(&mut w, a, 16);
    assert!((w.pg.hitr[a] - r0 * 1.2).abs() < 1e-3, "level 16: x1.2");
    assert_eq!(decode_class(w.states[a]), (HUNTER, 2, 0));
    // the Ironclad's hull stacks; its mine pairs survive
    classed(&mut w, b, IRONCLAD);
    lvl(&mut w, b, 24);
    assert!((w.pg.hitr[b] - r0 * (1.0 + t.cls_ironclad_hitr) * 1.3).abs() < 1e-3, "level 24 Ironclad");
    assert_eq!(decode_class(w.states[b]), (IRONCLAD, 3, 3));
    // a torpedo that would just miss a level-1 sub hits the bigger one
    put(&mut w, a, 1000.0, 1000.0);
    let edge = r0 * 1.1 + t.bullet_radius; // past a level-1 sub's reach, inside the level-16 one's
    assert!(w.bullet_hit(1000.0 - 100.0, 1000.0 + edge, 1000.0 + 100.0, 1000.0 + edge, b as u32, w.ids[b]).is_some());
    // death: back to size 0
    w.prog_death(a);
    assert_eq!(w.pg.hitr[a], r0);
    assert_eq!(decode_class(w.states[a]).1, 0);
}

#[test]
fn round13_a_kill_pays_the_victims_level_step_and_a_solo_leviathan_one_and_a_half_of_yours() {
    let t = tune();
    // a level-10 victim pays its own level step
    let mut w = open_world();
    let a = spawn_at(&mut w, 1, "ann", 1000.0, 1000.0);
    let b = spawn_at(&mut w, 2, "bob", 1100.0, 1000.0);
    settle(&mut w);
    lvl(&mut w, b, 10);
    w.sg.hp16[b] = 10;
    events(&mut w, a);
    ext(&mut w, a, X_FIRE, &fire_payload(0));
    for _ in 0..10 {
        step(&mut w);
    }
    let got: u32 = of(&events(&mut w, a), X_XP).iter().filter(|f| f[0] == 1).map(|f| rd16(f, 2) as u32).sum();
    assert_eq!(got, (t.xp_kill_steps * (t.prog_xp[10] - t.prog_xp[9]) as f32).round() as u32);
    // solo Leviathan at levels 2, 10, 20: damage share + last-hit bonus = lev_xp_steps steps of your own level
    for lv in [2u8, 10, 20] {
        let pool = super::lev::lev_pool(t, lv);
        let solo = pool + pool * t.lev_last_hit_bonus;
        let want = t.lev_xp_steps * super::prog::level_step(t, lv) as f32;
        assert!((solo - want).abs() < 1.0, "level {lv}: {solo} vs {want}");
    }
}

// ---- Leviathan feel pass (customer notes 2026-12-14, sea-monsters) ----------------------------------------------------

/// A world whose first Surge jump is long (`long`) or short (< 1000 units), on the open map, whirlpools on.
fn lev_world_jump(long: bool) -> World {
    for seed in 1..400u64 {
        let w = World::new(seed, TerrainMap::open());
        let (x0, y0) = (w.hotspot.x, w.hotspot.y);
        let mut p = w.hotspot.clone();
        p.advance(&w.map);
        let d = (p.x - x0).hypot(p.y - y0);
        if (d >= 1500.0) == long && (d < 1000.0) != long {
            let mut w = w;
            w.lev.enabled = true;
            return w;
        }
    }
    panic!("no seed");
}

fn run_to(w: &mut World, tick: u32) {
    while w.tick < tick {
        step(w);
    }
}

#[test]
fn feel_departure_is_paced_to_reach_the_eye_as_the_whirlpool_opens() {
    let t = tune();
    let every = sonar::core::core().hotspot.every_ticks;
    let open_at = every - t.lev_dive_ticks - 2 * t.lev_pool_ticks; // the scheduled opening
    let mut w = lev_world_jump(true);
    run_to(&mut w, every - t.lev_depart_ticks - 1);
    let (hx, hy) = hot(&w);
    // far out on its patrol: it should not rush in and wait
    w.lev.x = hx + 700.0;
    w.lev.y = hy;
    // it opens the whirlpool the moment it gets there: that should be on schedule, not long before
    let mut opened = None;
    while w.tick <= open_at + 2 {
        step(&mut w);
        if opened.is_none() && w.lev.wh_mode == 1 {
            opened = Some(w.tick);
        }
    }
    let a = opened.expect("the whirlpool opened");
    assert!(open_at.abs_diff(a) <= 20, "opened {} ticks off schedule (want <= 20)", open_at as i64 - a as i64);
}

#[test]
fn feel_if_it_reaches_the_eye_early_it_dives_at_once_and_stays_under_until_the_jump() {
    let t = tune();
    let every = sonar::core::core().hotspot.every_ticks;
    let mut w = lev_world_jump(true);
    run_to(&mut w, every - t.lev_depart_ticks - 1);
    let (hx, hy) = hot(&w);
    w.lev.x = hx + 10.0;
    w.lev.y = hy;
    let mut idle = 0;
    let mut dove_at = None;
    while w.tick < every - 1 {
        step(&mut w);
        let at_eye = (w.lev.x - hx).hypot(w.lev.y - hy) < 30.0;
        if at_eye && w.lev.wh_mode == 0 {
            idle += 1;
        }
        if dove_at.is_none() && w.lev.wh_mode == 1 {
            dove_at = Some(w.tick);
        }
    }
    assert!(idle <= 3, "waited at the eye {idle} ticks");
    assert!(dove_at.unwrap() < every - t.lev_dive_ticks - 2 * t.lev_pool_ticks, "the dive started early");
    // fully under: every part hidden, nothing to hit or bite with, until the jump
    assert!((0..w.lev.nseg).all(|i| w.lev.part_hidden(i)), "all parts under");
    assert_eq!(w.lev.state, 0);
}

#[test]
fn feel_a_pursuit_lock_lasts_ten_seconds() {
    assert_eq!(tune().lev_pursuit_min_ticks, 200);
}

#[test]
fn feel_grudge_it_targets_a_farther_sub_that_hurt_it_over_a_nearer_one_that_did_not() {
    for hurt in [false, true] {
        let mut w = lev_world();
        w.simulate();
        w.end_tick();
        let (lx, ly) = (w.lev.x, w.lev.y);
        let near = spawn_at(&mut w, 1, "near", lx + 200.0, ly);
        let far = spawn_at(&mut w, 2, "far", lx - 450.0, ly);
        settle(&mut w);
        if hurt {
            w.lev_damage(far, lx, ly, 100 * 16); // 100 damage: counts as 300 units closer
        }
        w.lev.pursue_until = 0;
        w.lev.locked = false;
        w.lev_noise(lx + 200.0, ly, 3); // the near one makes the noise
        step(&mut w);
        let want = if hurt { far } else { near };
        assert_eq!(w.lev.pt.0, want as u32, "hurt={hurt}: target {}", w.lev.pt.0);
    }
}

#[test]
fn feel_on_a_short_jump_it_still_dives_and_resurfaces_at_full_hp() {
    // customer 2026-12-14: even when the Surge lands close by, it dives and comes back healed
    let every = sonar::core::core().hotspot.every_ticks;
    let mut w = lev_world_jump(false);
    run_to(&mut w, 200);
    w.lev.hp -= 300;
    let mut dived = false;
    while w.tick < every {
        step(&mut w);
        dived |= w.lev.wh_mode == 1;
    }
    assert!(dived, "it dived");
    step(&mut w);
    assert_eq!(w.lev.period, w.hotspot_k);
    assert_eq!(w.lev.hp, w.lev.hp_max, "full HP again");
    assert_eq!(w.lev.wh_mode, 2, "it rises through a new whirlpool");
}

// ---- sea-monsters step 2: the Sea Serpent's speed and Lunge ----

/// A serpent locked onto `ann`, who pings from `dist` units away and then holds still; returns (world, ann's slot,
/// the tick its Lunge coil started).
fn lunge_setup(dist: f32) -> (World, usize, u32) {
    let mut w = lev_world();
    let (hx, hy) = hot(&w);
    let dir = inward(&w);
    run(&mut w, 5);
    let (lx, ly) = (w.lev.x, w.lev.y);
    let a = spawn_at(&mut w, 1, "ann", lx + dir * dist, ly);
    let _ = hy;
    settle(&mut w);
    w.sg.charge[a] = 250;
    ext(&mut w, a, X_PING, &ping_payload());
    for _ in 0..200 {
        let pre = w.lev.state;
        step(&mut w);
        if pre != 3 && w.lev.state == 3 {
            let c = w.tick - 1;
            return (w, a, c);
        }
        w.sg.hp16[a] = 1600;
        let _ = hx;
    }
    panic!("no Lunge coil within 200 ticks (state {})", w.lev.state);
}

#[test]
fn serpent_cruises_at_100_units_a_second() {
    assert_eq!(tune().lev_speed, 5.0, "5 a tick = 100 u/s, the same as a sub");
    let mut w = lev_world();
    run(&mut w, 20);
    let (mut px, mut py) = (w.lev.x, w.lev.y);
    let mut total = 0.0;
    for _ in 0..100 {
        step(&mut w);
        let d = (w.lev.x - px).hypot(w.lev.y - py);
        assert!(d <= 5.01, "never faster than cruise while prowling: {d}");
        total += d;
        (px, py) = (w.lev.x, w.lev.y);
    }
    assert!(total / 100.0 > 4.5, "cruising: {}", total / 100.0);
}

#[test]
fn serpent_lunge_tells_for_2_s_then_dashes_300_for_50_then_is_winded() {
    let t = tune();
    let (mut w, a, c) = lunge_setup(300.0);
    let id = w.ids[a];
    // the tell: state 3 frames aimed at ann, 40 ticks, no damage
    let mut coil = 0;
    loop {
        let fs = unrel(&mut w, a);
        if w.lev.state != 3 {
            break;
        }
        let lf = of(&fs, X_LEVIATHAN);
        assert!(!lf.is_empty(), "ann sees the coil");
        let f = lf[lf.len() - 1];
        assert_eq!(f[0], 3, "state 3 = Lunge tell");
        assert_eq!(u16::from_le_bytes([f[13], f[14]]), (id & 0xFFFF) as u16, "aimed at ann");
        assert_eq!(w.sg.hp16[a], 1600, "no damage during the tell");
        step(&mut w);
        coil += 1;
    }
    assert_eq!(coil, t.lev_lunge_tell_ticks, "a 2 s tell (from tick {c})");
    // the dash: 15 a tick in a straight line, 50 damage once
    assert_eq!(w.lev.state, 4, "dashing");
    let mut steps = 0;
    let (mut px, mut py) = (w.lev.x, w.lev.y);
    let mut travel = 0.0;
    while w.lev.state == 4 {
        step(&mut w);
        let d = (w.lev.x - px).hypot(w.lev.y - py);
        assert!(d <= t.lev_lunge_speed + 0.01, "dash speed {d}");
        travel += d;
        (px, py) = (w.lev.x, w.lev.y);
        steps += 1;
        assert!(steps < 60, "the dash ends");
    }
    assert!(travel <= t.lev_lunge_range + 0.5, "at most 400 units: {travel}");
    assert_eq!(w.sg.hp16[a], 1600 - t.lev_lunge_damage * 16, "one Lunge hit: lev_lunge_damage");
    // winded: 1.5 s of slow drifting, no attacks even with ann right on its nose
    assert_eq!(w.lev.state, 5, "winded");
    let end = w.tick + t.lev_lunge_winded_ticks - 1;
    let (px0, py0) = (w.lev.x, w.lev.y);
    while w.tick < end {
        let (hx, hy) = (w.lev.x + w.lev.hdg.cos() * 40.0, w.lev.y + w.lev.hdg.sin() * 40.0);
        put(&mut w, a, hx, hy);
        step(&mut w);
        assert_eq!(w.lev.state, 5);
        assert_eq!(w.sg.hp16[a], 1600 - t.lev_lunge_damage * 16, "no bite while winded");
    }
    let drift = (w.lev.x - px0).hypot(w.lev.y - py0);
    assert!(drift < t.lev_speed * 0.5 * t.lev_lunge_winded_ticks as f32, "drifts slowly: {drift}");
    // no new Lunge within 15 s of the last
    let (lx, ly) = (w.lev.x, w.lev.y);
    put(&mut w, a, lx + 300.0, ly);
    for _ in 0..(t.lev_lunge_cd_ticks - (w.tick - c)) {
        step(&mut w);
        w.sg.hp16[a] = 1600;
        assert_ne!(w.lev.state, 3, "15 s between Lunges");
    }
}

#[test]
fn serpent_lunge_misses_a_sub_that_dodges_sideways() {
    let t = tune();
    let (mut w, a, _) = lunge_setup(300.0);
    while w.lev.state == 3 {
        step(&mut w);
    }
    // the moment the dash starts, ann has slipped 150 units off the line
    let (sn, cs) = w.lev.hdg.sin_cos();
    let (ax, ay) = (w.xs[a], w.ys[a]);
    put(&mut w, a, ax - sn * 150.0, ay + cs * 150.0);
    while w.lev.state == 4 {
        step(&mut w);
    }
    assert_eq!(w.sg.hp16[a], 1600, "dodged");
    let _ = t;
}

#[test]
fn serpent_lunges_only_at_150_to_450_units() {
    let t = tune();
    assert_eq!((t.lev_lunge_min, t.lev_lunge_max), (150.0, 450.0));
    let mut w = lev_world();
    run(&mut w, 5);
    let (lx, ly) = (w.lev.x, w.lev.y);
    let dir = inward(&w);
    let a = spawn_at(&mut w, 1, "ann", lx + 700.0 * dir, ly);
    settle(&mut w);
    for k in 0..60 {
        // keep ann 700 away, pinging: heard, chased, never lunged at
        let (lx, ly) = (w.lev.x, w.lev.y);
        put(&mut w, a, lx + 700.0 * dir, ly);
        if k % 20 == 0 {
            w.sg.charge[a] = 250;
            fresh(&mut w, a);
            ext(&mut w, a, X_PING, &ping_payload());
        }
        step(&mut w);
        assert_ne!(w.lev.state, 3, "no Lunge from 700");
    }
}

#[test]
fn serpent_faces_its_target_by_the_end_of_the_tell_from_any_side() {
    for side in 0..4 {
        let mut w = lev_world();
        run(&mut w, 30);
        let h = w.lev.hdg + std::f32::consts::FRAC_PI_2 * (side as f32 + 0.5);
        let (lx, ly) = (w.lev.x, w.lev.y);
        let a = spawn_at(&mut w, 1, "ann", lx + h.cos() * 300.0, ly + h.sin() * 300.0);
        settle(&mut w);
        let (ax, ay) = (w.xs[a], w.ys[a]);
        w.sg.charge[a] = 250;
        ext(&mut w, a, X_PING, &ping_payload());
        let mut seen = false;
        for _ in 0..200 {
            put(&mut w, a, ax, ay);
            w.sg.hp16[a] = 1600;
            step(&mut w);
            if w.lev.state == 4 {
                let want = (ay - w.lev.y).atan2(ax - w.lev.x);
                let mut d = (w.lev.hdg - want).rem_euclid(std::f32::consts::TAU);
                if d > std::f32::consts::PI {
                    d -= std::f32::consts::TAU;
                }
                let wire = w.lev.heading as f32 / 65536.0 * std::f32::consts::TAU;
                assert!(d.abs() < 0.2, "side {side}: dashing {:.2} rad off its target (wire {wire:.2}, hdg {:.2})", d, w.lev.hdg);
                seen = true;
                break;
            }
        }
        assert!(seen, "side {side}: it lunged");
    }
}

/// BUG-21: during the Lunge tell the client drew the aim along the body's heading, which is still turning, so the
/// warning could point away from the sub it was aimed at. The wire heading in the tell is the aim itself.
#[test]
fn serpent_tell_frame_heading_is_the_aim_not_the_turning_body() {
    for side in 0..4 {
        let mut w = lev_world();
        run(&mut w, 30);
        let h = w.lev.hdg + std::f32::consts::FRAC_PI_2 * (side as f32 + 0.5);
        let (lx, ly) = (w.lev.x, w.lev.y);
        let a = spawn_at(&mut w, 1, "ann", lx + h.cos() * 300.0, ly + h.sin() * 300.0);
        settle(&mut w);
        let (ax, ay) = (w.xs[a], w.ys[a]);
        w.sg.charge[a] = 250;
        ext(&mut w, a, X_PING, &ping_payload());
        let mut coiled = 0;
        for _ in 0..200 {
            put(&mut w, a, ax, ay);
            w.sg.hp16[a] = 1600;
            step(&mut w);
            if w.lev.state == 3 {
                coiled += 1;
                let want = (ay - w.lev.y).atan2(ax - w.lev.x);
                let wire = w.lev_wire_heading() as f32 / 65536.0 * std::f32::consts::TAU;
                let mut d = (wire - want).rem_euclid(std::f32::consts::TAU);
                if d > std::f32::consts::PI {
                    d -= std::f32::consts::TAU;
                }
                assert!(d.abs() < 0.15, "side {side}, tell tick {coiled}: the frame shows an aim {d:.2} rad off its target");
            } else if coiled > 0 {
                break;
            }
        }
        assert!(coiled > 0, "side {side}: it coiled");
    }
}

#[test]
fn serpent_lunges_only_2_or_3_times_a_surfacing() {
    let t = tune();
    assert_eq!((t.lev_lunges_min, t.lev_lunges_max), (2, 3), "customer: 2-3 Lunges a surfacing");
    assert_eq!(t.lev_lunge_cd_ticks, 300, "15 s apart");
    let (mut w, a, _) = lunge_setup(300.0);
    let total = w.lev.lunge_left + 1; // the surfacing's draw, one already spent on the setup's coil
    assert!((2..=3).contains(&total), "drew {total}");
    let mut coils = 1;
    let mut pre = w.lev.state;
    let mut spent_at = None;
    for _ in 0..1500 {
        if coils == total && spent_at.is_none() {
            assert_eq!(w.lev.lunge_left, 0, "none left once all are spent");
            spent_at = Some(w.tick);
        }
        if spent_at.is_some_and(|s| w.tick > s + 400) || w.lev.lunge_left > 0 && coils == total {
            break; // checked long enough, or a new surfacing drew a fresh count
        }
        // keep ann 300 ahead and lift the cooldown: only the per-surfacing count may stop it
        let (lx, ly, h) = (w.lev.x, w.lev.y, w.lev.hdg);
        put(&mut w, a, lx + h.cos() * 300.0, ly + h.sin() * 300.0);
        w.sg.hp16[a] = 1600;
        w.lev.lunge_ready = w.lev.lunge_ready.min(w.tick);
        step(&mut w);
        if pre != 3 && w.lev.state == 3 {
            coils += 1;
        }
        pre = w.lev.state;
    }
    // it may not find a clear line for every one (it only lunges where it can dash), but never more than it drew
    assert!(coils >= 2 && coils <= total, "{coils} Lunges, drew {total}");
}

/// BUG-22: near the edge of its territory (past the dash's turn-back line) the Sea Serpent showed the whole Lunge tell
/// and then did not move: every dash step was refused for leaving the line. A tell must lead to a real dash.
#[test]
fn serpent_tell_always_leads_to_a_dash_even_at_the_edge_of_its_territory() {
    let t = tune();
    let mut bad = Vec::new();
    for (k, off) in [(0, 300.0f32), (1, -300.0), (2, 0.0)] {
        let mut w = lev_world();
        run(&mut w, 5);
        let (hx, hy) = hot(&w);
        let dir = inward(&w);
        // the serpent just past its turn-back line, the sub off to its side (k 0, 1) or further out (k 2)
        w.lev.x = hx - dir * (t.lev_leash - 120.0);
        w.lev.y = hy;
        let (sx, sy) = if k == 2 { (w.lev.x - dir * 300.0, hy) } else { (w.lev.x, hy + off) };
        let a = spawn_at(&mut w, 1, "ann", sx, sy);
        settle(&mut w);
        w.sg.charge[a] = 250;
        ext(&mut w, a, X_PING, &ping_payload());
        let mut pre = w.lev.state;
        for _ in 0..400 {
            put(&mut w, a, sx, sy);
            w.sg.hp16[a] = 1600;
            step(&mut w);
            if pre == 4 && w.lev.state == 5 && w.lev.lunge_travel < 100.0 {
                bad.push((k, w.lev.lunge_travel));
            }
            pre = w.lev.state;
        }
    }
    assert!(bad.is_empty(), "tells that ended in a dash under 100 units: {bad:?}");
}

/// Customer 2026-12-14: the head jerked onto the aim as the tell began. It now faces its target first.
#[test]
fn serpent_faces_its_target_before_the_tell_starts() {
    for side in 0..4 {
        let mut w = lev_world();
        run(&mut w, 30);
        let h = w.lev.hdg + std::f32::consts::FRAC_PI_2 * (side as f32 + 0.5);
        let (lx, ly) = (w.lev.x, w.lev.y);
        let a = spawn_at(&mut w, 1, "ann", lx + h.cos() * 300.0, ly + h.sin() * 300.0);
        settle(&mut w);
        let (ax, ay) = (w.xs[a], w.ys[a]);
        w.sg.charge[a] = 250;
        ext(&mut w, a, X_PING, &ping_payload());
        let mut pre = w.lev.state;
        let mut seen = false;
        for _ in 0..300 {
            put(&mut w, a, ax, ay);
            w.sg.hp16[a] = 1600;
            step(&mut w);
            if pre != 3 && w.lev.state == 3 {
                let aim = w.lev_wire_heading() as f32 / 65536.0 * std::f32::consts::TAU;
                let mut d = (aim - w.lev.hdg).rem_euclid(std::f32::consts::TAU);
                if d > std::f32::consts::PI {
                    d -= std::f32::consts::TAU;
                }
                assert!(d.abs() < 0.3, "side {side}: the tell began {d:.2} rad off its heading");
                seen = true;
                break;
            }
            pre = w.lev.state;
        }
        assert!(seen, "side {side}: it lunged");
    }
}

// ---- sea-monsters 2: the Kraken -------------------------------------------------------------------------------

fn kraken_world() -> World {
    let mut w = lev_world();
    w.lev.force_kind = Some(super::lev::KRAKEN);
    run(&mut w, 3);
    assert_eq!(w.lev.kind, super::lev::KRAKEN);
    w
}

/// Subs at `r` from the Kraken at the given bearings (radians), held there; returns their slots.
fn ring_subs(w: &mut World, r: f32, angs: &[f32]) -> Vec<(usize, f32, f32)> {
    let (lx, ly) = w.lev.k_head();
    let mut v = Vec::new();
    for (i, &a) in angs.iter().enumerate() {
        let (x, y) = (lx + a.cos() * r, ly + a.sin() * r);
        let s = spawn_at(w, 10 + i as u32, &format!("s{i}"), x, y);
        v.push((s, x, y));
    }
    settle(w);
    v
}

#[test]
fn creature_kinds_never_repeat_and_all_appear() {
    let mut w = World::new(7, TerrainMap::open());
    w.lev.enabled = true;
    w.lev.skip_whirl = true;
    let every = core().hotspot.every_ticks;
    let mut kinds = Vec::new();
    // sea-monsters AC1: 20 Surge periods
    for p in 0..20u32 {
        run_to(&mut w, p * every + 2);
        kinds.push(w.lev.kind);
    }
    assert!(kinds.windows(2).all(|k| k[0] != k[1]), "a kind twice in a row: {kinds:?}");
    for k in [super::lev::SERPENT, super::lev::KRAKEN, super::lev::SHARK, super::lev::SWARM] {
        assert!(kinds.contains(&k), "kind {k} never surfaced: {kinds:?}");
    }
}

/// Balance round 9: the creature order came from a fixed constant, so every boot and every tourney run surfaced the
/// same sequence. The tourney reseeds it per run, the live server from the clock.
#[test]
fn the_creature_order_follows_the_seed() {
    let order = |seed: u64| {
        let mut w = World::new(7, TerrainMap::open());
        w.seed_creatures(seed);
        w.lev.enabled = true;
        w.lev.skip_whirl = true;
        let every = core().hotspot.every_ticks;
        (0..12u32)
            .map(|p| {
                run_to(&mut w, p * every + 2);
                w.lev.kind
            })
            .collect::<Vec<u8>>()
    };
    assert_eq!(order(7), order(7), "same seed, same order");
    let a = order(7);
    assert!([8u64, 9, 10].iter().any(|&s| order(s) != a), "every seed surfaced {a:?}");
}

#[test]
fn the_next_creature_is_any_kind_but_the_last() {
    use super::lev::next_kind;
    for kinds in 2..=4u8 {
        for last in 0..kinds {
            let picks: Vec<u8> = (0..kinds as u32 - 1).map(|r| next_kind(last, r, kinds)).collect();
            assert!(!picks.contains(&last), "{kinds} kinds, last {last}: {picks:?}");
            let mut all = picks.clone();
            all.push(last);
            all.sort();
            assert_eq!(all, (0..kinds).collect::<Vec<_>>(), "every other kind reachable once");
        }
    }
    // in the game: never the same kind twice over 20 surfacings
    let mut w = World::new(7, TerrainMap::open());
    w.lev.enabled = true;
    w.lev.skip_whirl = true;
    let every = core().hotspot.every_ticks;
    let mut kinds = Vec::new();
    for p in 0..20u32 {
        run_to(&mut w, p * every + 2);
        kinds.push(w.lev.kind);
    }
    assert!(kinds.windows(2).all(|k| k[0] != k[1]), "{kinds:?}");
}

#[test]
fn kraken_is_tanky_and_jets_160_to_40_averaging_about_90() {
    let t = tune();
    let w = kraken_world();
    assert_eq!(w.lev.hp_max, (t.lev_hp as f32 * t.kraken_hp_mult) as u32);
    assert_eq!(w.lev.nseg, t.kraken_segs);
    // playtest 2026-12-15: a real Jet Pulse, 8 a tick (160 u/s) on the squeeze down to 2 (40 u/s)
    let n = t.kraken_pulse_ticks;
    let v: Vec<f32> = (0..n).map(|k| w.lev.speed_at(1000 * n + k)).collect();
    let (lo, hi) = v.iter().fold((f32::MAX, 0.0f32), |a, &x| (a.0.min(x), a.1.max(x)));
    let avg = v.iter().sum::<f32>() / n as f32;
    assert!(hi > 7.9 && lo < 2.1, "{lo}..{hi}");
    assert!((4.2..4.8).contains(&avg), "average {avg} a tick (about 90 u/s)");
    assert_eq!(t.kraken_spin_every_ticks, 160, "Spin every 8 s");
}

/// Playtest 2026-12-15: a sub 250-600 from its head draws a Jet Lunge: a 0.4 s squeeze facing it, then a jet at
/// 12 a tick for up to 350 that stops short of the sub, hurting nobody; a Spin follows as soon as it lands.
#[test]
fn kraken_jet_lunges_350_at_a_sub_500_away_then_spins() {
    let t = tune();
    let mut w = kraken_world();
    w.lev.k_jet_ready = 0;
    w.lev.k_spin_due = u32::MAX;
    w.lev.k_grab_ready = u32::MAX;
    let subs = ring_subs(&mut w, 500.0, &[0.3]);
    let (s, x, y) = subs[0];
    let hp0 = w.sg.hp16[s];
    let (mut tell, mut jet, mut spin) = (None, 0u32, None);
    let mut start = (0.0, 0.0);
    for _ in 0..120 {
        put(&mut w, s, x, y);
        step(&mut w);
        let st = w.lev.state;
        if st == super::lev::K_JET_TELL && tell.is_none() {
            tell = Some(w.tick);
        }
        if st == super::lev::K_JET {
            if jet == 0 {
                start = (w.lev.x, w.lev.y);
                assert_eq!(w.tick - tell.unwrap(), t.kraken_jet_tell_ticks, "0.4 s squeeze");
            }
            jet += 1;
        }
        if st == super::lev::K_SPIN {
            spin = Some(w.tick);
            break;
        }
    }
    assert!(tell.is_some(), "it never jetted");
    assert!(jet >= 25 && jet <= 31, "about 350 at 12 a tick: {jet} ticks");
    let moved = (w.lev.x - start.0).hypot(w.lev.y - start.1);
    assert!(moved > 300.0, "jetted {moved}");
    assert!(spin.is_some(), "a Spin right after landing");
    assert_eq!(w.sg.hp16[s], hp0, "the jet itself hurts nobody");
}

/// AC4: a Spin (3+ subs within 300) hits every sub within 300 after a 1 s tell, and moves nobody (core contract).
#[test]
fn kraken_spin_hits_every_sub_within_300_and_moves_nobody() {
    let t = tune();
    assert_eq!((t.kraken_spin_tell_ticks, t.kraken_spin_damage), (20, 35));
    let mut w = kraken_world();
    let subs = ring_subs(&mut w, 200.0, &[0.0, 2.0, 4.0]);
    let hp0 = w.sg.hp16[subs[0].0];
    let mut hit = None;
    for _ in 0..60 {
        if hit.is_none() {
            for &(s, x, y) in &subs {
                put(&mut w, s, x, y);
            }
        }
        let st = w.lev.state;
        step(&mut w);
        if st == super::lev::K_SPIN && w.lev.state != super::lev::K_SPIN {
            hit = Some(w.tick);
        }
        if hit.is_some_and(|h| w.tick > h + 10) {
            break;
        }
    }
    hit.expect("it spun");
    for &(s, x, y) in &subs {
        assert_eq!(hp0 - w.sg.hp16[s], 35 * 16);
        // `put` stopped placing them at the hit; a still sub (no MOVE) must not have moved since
        assert_eq!((w.xs[s], w.ys[s]), (x, y), "the Spin moved a sub");
    }
}

/// AC4: a sub that stays within 250 for 2 s is reached for (0.8 s), latched (never moved), drained 40 a second,
/// and let go after 4 s.
#[test]
fn kraken_grab_latches_without_moving_the_sub_and_lets_go_after_4_s() {
    let t = tune();
    let mut w = kraken_world();
    w.lev.k_spin_due = u32::MAX;
    w.lev.k_jet_ready = u32::MAX;
    let subs = ring_subs(&mut w, 200.0, &[1.0]);
    let (s, x, y) = subs[0];
    let (mut reach, mut hold, mut free) = (None, None, None);
    let mut drained = 0u32;
    for _ in 0..600 {
        if hold.is_none() {
            put(&mut w, s, x, y);
        }
        w.sg.hp16[s] = 1600;
        let st = w.lev.state;
        step(&mut w);
        let ns = w.lev.state;
        if ns == super::lev::K_REACH && reach.is_none() {
            reach = Some(w.tick);
        }
        if ns == super::lev::K_HOLD && hold.is_none() {
            hold = Some(w.tick);
        }
        if st == super::lev::K_HOLD && ns == super::lev::K_HOLD {
            drained += (1600 - w.sg.hp16[s]) as u32;
            assert_eq!((w.xs[s], w.ys[s]), (x, y), "the latch moved the sub");
        }
        if st == super::lev::K_HOLD && ns != super::lev::K_HOLD {
            free = Some(w.tick);
            break;
        }
    }
    let (r, h, f) = (reach.expect("reached"), hold.expect("caught"), free.expect("let go"));
    assert!(r >= t.kraken_grab_dwell_ticks, "only after 2 s close");
    assert_eq!(h - r, t.kraken_reach_ticks);
    assert_eq!(f - h, t.kraken_grab_hold_ticks, "let go after 4 s");
    let per_tick = (t.kraken_grab_dps * 16.0 / 20.0).round() as u32;
    assert_eq!(drained, per_tick * (t.kraken_grab_hold_ticks - 1), "kraken_grab_dps while latched");
}

/// A latched sub that swims out past 300 from the head is let go.
#[test]
fn kraken_latch_lets_go_when_the_sub_swims_past_300() {
    let mut w = kraken_world();
    w.lev.k_spin_due = u32::MAX;
    w.lev.k_jet_ready = u32::MAX;
    let subs = ring_subs(&mut w, 200.0, &[1.0]);
    let (s, x, y) = subs[0];
    for _ in 0..200 {
        if w.lev.state == super::lev::K_HOLD {
            break;
        }
        put(&mut w, s, x, y);
        w.sg.hp16[s] = 1600;
        step(&mut w);
    }
    assert_eq!(w.lev.state, super::lev::K_HOLD);
    let (hx, hy) = w.lev.k_head();
    let (dx, dy) = (x - hx, y - hy);
    let d = dx.hypot(dy);
    put(&mut w, s, hx + dx / d * 290.0, hy + dy / d * 290.0);
    step(&mut w);
    assert_eq!(w.lev.state, super::lev::K_HOLD, "still latched inside 300");
    put(&mut w, s, hx + dx / d * 310.0, hy + dy / d * 310.0);
    step(&mut w);
    assert_ne!(w.lev.state, super::lev::K_HOLD, "swam free");
}

#[test]
fn kraken_grab_breaks_after_150_tentacle_damage_and_a_dodge_escapes_the_reach() {
    let mut w = kraken_world();
    w.lev.k_spin_due = u32::MAX;
    w.lev.k_jet_ready = u32::MAX;
    let subs = ring_subs(&mut w, 200.0, &[1.0]);
    let (s, x, y) = subs[0];
    let (gx, gy) = (w.lev.x - 600.0, w.lev.y);
    let shooter = spawn_at(&mut w, 30, "gun", gx, gy);
    settle(&mut w);
    let mut held = false;
    for _ in 0..400 {
        if w.lev.state != super::lev::K_HOLD {
            put(&mut w, s, x, y);
        }
        w.sg.hp16[s] = 1600;
        step(&mut w);
        if w.lev.state == super::lev::K_HOLD {
            held = true;
            break;
        }
    }
    assert!(held);
    // three 50-damage hits on the tentacle (near the sub, clear of the body)
    for _ in 0..3 {
        let (hx, hy) = w.lev.k_head();
        let (dx, dy) = (w.xs[s] - hx, w.ys[s] - hy);
        let d = dx.hypot(dy).max(1.0);
        let (mx, my) = (w.xs[s] - dx / d * 30.0, w.ys[s] - dy / d * 30.0);
        w.lev_damage(shooter, mx, my, 50 * 16);
    }
    assert_eq!(w.lev.grab_taken, 150);
    step(&mut w);
    assert_ne!(w.lev.state, super::lev::K_HOLD, "broken free");

    // a fresh Kraken: the sub swims off the line during the reach and is not caught
    let mut w = kraken_world();
    w.lev.k_spin_due = u32::MAX;
    w.lev.k_jet_ready = u32::MAX;
    let subs = ring_subs(&mut w, 200.0, &[1.0]);
    let (s, x, y) = subs[0];
    let mut reached = false;
    for _ in 0..400 {
        let off = if reached { 100.0 } else { 0.0 };
        put(&mut w, s, x + off * 1.0f32.sin(), y - off * 1.0f32.cos());
        step(&mut w);
        if w.lev.state == super::lev::K_REACH {
            reached = true;
        }
        assert_ne!(w.lev.state, super::lev::K_HOLD, "dodged");
    }
    assert!(reached);
}

fn shark_world() -> World {
    let mut w = lev_world();
    w.lev.force_kind = Some(super::lev::SHARK);
    run(&mut w, 3);
    assert_eq!(w.lev.kind, super::lev::SHARK);
    w
}

/// A still sub `d` from the Shark's head, at `a` radians.
fn shark_sub(w: &mut World, conn: u32, d: f32, a: f32) -> (usize, f32, f32) {
    let (x, y) = (w.lev.x + a.cos() * d, w.lev.y + a.sin() * d);
    let s = spawn_at(w, conn, &format!("s{conn}"), x, y);
    (s, x, y)
}

#[test]
fn shark_is_fast_and_fragile() {
    let t = tune();
    let w = shark_world();
    assert_eq!(w.lev.speed(), 6.0);
    assert_eq!(w.lev.hp_max, (t.lev_hp as f32 * 0.8) as u32);
    assert_eq!(w.lev.nseg, t.shark_segs);
}

/// Runs until the state leaves `from` (or `max` ticks); returns the ticks spent.
fn shark_until_not(w: &mut World, from: u8, max: u32, hold: Option<(usize, f32, f32)>) -> u32 {
    let mut n = 0;
    while w.lev.state == from && n < max {
        if let Some((s, x, y)) = hold {
            put(w, s, x, y);
        }
        step(w);
        n += 1;
    }
    n
}

/// AC (Shark): it circles a sub within 400 for 3 s on a tightening ring, then charges and bites for 55. The sub is
/// never moved (D37).
#[test]
fn shark_circles_3_s_then_charges_and_bites_55_without_moving_the_sub() {
    use super::lev::{S_BITE, S_CHARGE, S_CIRCLE};
    let t = tune();
    let mut w = shark_world();
    let (s, x, y) = shark_sub(&mut w, 10, 350.0, 1.0);
    let hp0 = w.sg.hp16[s];
    let mut n = 0;
    while w.lev.state != S_CIRCLE && n < 40 {
        step(&mut w);
        n += 1;
    }
    assert_eq!(w.lev.state, S_CIRCLE, "it starts circling a sub within 400");
    let d0 = (w.lev.x - x).hypot(w.lev.y - y);
    let circled = shark_until_not(&mut w, S_CIRCLE, 200, None);
    assert_eq!(circled, t.shark_circle_ticks, "a 3 s tell");
    assert_eq!(w.lev.state, S_CHARGE);
    let d1 = (w.lev.x - x).hypot(w.lev.y - y);
    assert!(d1 < d0 && d1 < 290.0, "the ring tightened: {d0} -> {d1}");
    shark_until_not(&mut w, S_CHARGE, 60, None);
    assert_eq!(w.lev.state, S_BITE, "the charge reached the sub");
    assert_eq!(hp0 - w.sg.hp16[s], 55 * 16);
    assert_eq!((w.xs[s], w.ys[s]), (x, y), "the Shark moved a sub");
    // it thrashes, then waits out its cooldown before circling again
    let thrash = shark_until_not(&mut w, S_BITE, 60, None);
    assert_eq!(thrash, t.shark_bite_ticks);
    assert_eq!(w.lev.s_ready, w.tick + t.shark_charge_cd_ticks - 1);
}

#[test]
fn shark_in_a_frenzy_circles_for_2_s() {
    use super::lev::S_CIRCLE;
    let mut w = shark_world();
    w.lev.hp = w.lev.hp_max * 2 / 5;
    shark_sub(&mut w, 10, 300.0, 2.0);
    let mut n = 0;
    while w.lev.state != S_CIRCLE && n < 40 {
        step(&mut w);
        n += 1;
    }
    assert_eq!(w.lev.state, S_CIRCLE);
    assert_eq!(shark_until_not(&mut w, S_CIRCLE, 200, None), 40);
}

/// A sub that sidesteps the charge is missed: the Shark overshoots the full 500 and skids round for 1.5 s, no bites.
#[test]
fn shark_miss_overshoots_500_and_skids_for_1_5_s() {
    use super::lev::{S_CHARGE, S_CIRCLE, S_SKID};
    let t = tune();
    let mut w = shark_world();
    let (s, _, _) = shark_sub(&mut w, 10, 300.0, 0.5);
    let hp0 = w.sg.hp16[s];
    let mut n = 0;
    while w.lev.state != S_CHARGE && n < 200 {
        step(&mut w);
        n += 1;
    }
    assert_eq!(w.lev.state, S_CHARGE);
    let _ = S_CIRCLE;
    // sidestep 150 units off the charge line
    let (ax, ay) = w.lev.lunge_dir;
    let (nx, ny) = (-ay, ax);
    let (sx, sy) = (w.xs[s] + nx * 150.0, w.ys[s] + ny * 150.0);
    shark_until_not(&mut w, S_CHARGE, 60, Some((s, sx, sy)));
    assert_eq!(w.lev.state, S_SKID, "missed");
    assert!(w.lev.lunge_travel >= t.shark_charge_range - 0.01, "overshot the full range: {}", w.lev.lunge_travel);
    assert_eq!(shark_until_not(&mut w, S_SKID, 100, Some((s, sx, sy))), t.shark_skid_ticks);
    assert_eq!(w.sg.hp16[s], hp0, "no bite");
}

/// Blood in the water: it hunts a sub below 40% HP from 1,800 units away, not a healthy one.
#[test]
fn shark_smells_blood_from_1800() {
    let mut w = shark_world();
    let (a, _, _) = shark_sub(&mut w, 10, 1500.0, 0.0);
    let (b, _, _) = shark_sub(&mut w, 11, 1500.0, std::f32::consts::PI);
    w.sg.hp16[a] = w.pg.hp_max16[a] * 3 / 10;
    run(&mut w, 11);
    assert_eq!(w.lev.pt.0, a as u32, "the bleeding sub");
    w.sg.hp16[a] = w.pg.hp_max16[a];
    let _ = b;
    let mut w = shark_world();
    let (c, _, _) = shark_sub(&mut w, 12, 1500.0, 0.0);
    run(&mut w, 11);
    assert_ne!(w.lev.pt.0, c as u32, "a healthy sub that far is not hunted");
}


// ---- the Swarm (sea-monsters 4) ----

fn swarm_world() -> World {
    let mut w = lev_world();
    w.lev.force_kind = Some(super::lev::SWARM);
    run(&mut w, 3);
    assert_eq!(w.lev.kind, super::lev::SWARM);
    w
}

fn darters_out(w: &World) -> usize {
    w.lev.darts.iter().filter(|d| d.phase != 0).count()
}

/// AC (Swarm): 40 fish in one school round its spine, moving at 6 a tick (playtest 2026-12-15: was 5.5).
#[test]
fn swarm_is_a_school_of_40_at_6() {
    let t = tune();
    let w = swarm_world();
    assert_eq!(w.lev.speed(), 6.0);
    assert_eq!(w.lev.fish_n(), 40);
    assert_eq!(w.lev.fish_alive.count_ones(), 40);
    let len = (w.lev.nseg - 1) as f32 * t.lev_seg_spacing;
    for i in 0..40 {
        let d = (0..w.lev.nseg).map(|k| (w.lev.fx[i] - w.lev.sx[k]).hypot(w.lev.fy[i] - w.lev.sy[k])).fold(f32::MAX, f32::min);
        assert!(d <= t.swarm_school_r + 40.0, "fish {i} is {d} from the spine (length {len})");
    }
    // not stacked: the fish are spread out
    let mut close = 0;
    for i in 0..40 {
        for j in i + 1..40 {
            if (w.lev.fx[i] - w.lev.fx[j]).hypot(w.lev.fy[i] - w.lev.fy[j]) < 6.0 {
                close += 1;
            }
        }
    }
    assert!(close <= 4, "{close} pairs of fish on top of each other");
}

/// AC5 (Swarm): one torpedo kills one fish (whatever its damage) and takes 1/40 of the HP; the 40th kills it.
#[test]
fn swarm_one_torpedo_kills_one_fish() {
    let mut w = swarm_world();
    let (lx, ly) = (w.lev.x, w.lev.y);
    let a = spawn_at(&mut w, 1, "a", lx + 600.0, ly);
    let max = w.lev.hp_max;
    let (fx, fy) = (w.lev.fx[5], w.lev.fy[5]);
    assert!(w.lev_bullet_hit(fx - 30.0, fy, fx + 30.0, fy, a as u32, w.ids[a]).is_some(), "a bullet through a fish hits");
    w.lev_damage(a, fx, fy, 16);
    assert_eq!(w.lev.fish_alive.count_ones(), 39);
    assert_eq!(w.lev.fish_alive & (1 << 5), 0, "the fish it hit died");
    assert_eq!(w.lev.hp, max - max / 40, "one fish's share, even from a 1-damage hit");
    w.lev_damage(a, fx, fy, 200 * 16);
    assert_eq!(w.lev.fish_alive.count_ones(), 38, "a big hit still kills one fish");
    for _ in 0..38 {
        assert!(w.lev.alive);
        let i = (0..40).find(|&i| w.lev.fish_alive & (1 << i) != 0).unwrap();
        let (x, y) = (w.lev.fx[i], w.lev.fy[i]);
        w.lev_damage(a, x, y, 16);
    }
    assert!(!w.lev.alive, "the last fish kills the Swarm");
    assert_eq!(w.lev.hp, 0);
}

/// AC5 (Swarm): a fish within 250 of a sub breaks off with a 0.6 s tell, darts at 15 a tick, bites for 10 (the sub
/// is never moved, D37), and swims back to the school.
#[test]
fn swarm_darter_tells_0_6_s_then_bites_10_and_swims_back() {
    use super::lev::{D_BACK, D_BITE, D_DART, D_TELL};
    let t = tune();
    let mut w = swarm_world();
    // a sub 200 out from the school's nearest fish, ahead of the school
    let (hx, hy) = (w.lev.x, w.lev.y);
    let (sn, cs) = w.lev.hdg.sin_cos();
    let (x, y) = (hx + cs * 220.0, hy + sn * 220.0);
    let s = spawn_at(&mut w, 10, "s10", x, y);
    let hp0 = w.sg.hp16[s];
    let mut n = 0;
    while darters_out(&w) == 0 && n < 40 {
        put(&mut w, s, x, y);
        step(&mut w);
        n += 1;
    }
    let k = w.lev.darts.iter().position(|d| d.phase == D_TELL).expect("a darter breaks off");
    let fish = w.lev.darts[k].fish as usize;
    // shown from the pick's tick: the tell's ticks on the wire are the steps until it darts
    let mut tell = 0;
    while w.lev.darts[k].phase == D_TELL && tell < 40 {
        put(&mut w, s, x, y);
        step(&mut w);
        tell += 1;
        if w.lev.darts[k].phase == D_TELL {
            assert_eq!(w.sg.hp16[s], hp0, "no damage during the tell");
        }
    }
    assert_eq!(tell, t.swarm_tell_ticks, "the tell is 0.6 s");
    assert_eq!(w.lev.darts[k].phase, D_DART);
    let mut prev = (w.lev.darts[k].x, w.lev.darts[k].y);
    let mut bit = false;
    for _ in 0..40 {
        put(&mut w, s, x, y);
        step(&mut w);
        let d = w.lev.darts[k];
        if d.phase == D_DART {
            let v = (d.x - prev.0).hypot(d.y - prev.1);
            assert!((v - 15.0).abs() < 0.01, "darts at 15 a tick, moved {v}");
            prev = (d.x, d.y);
        }
        if d.phase == D_BITE {
            bit = true;
            break;
        }
    }
    assert!(bit, "it bites");
    assert_eq!(hp0 - w.sg.hp16[s], tune().swarm_damage * 16, "swarm_damage");
    assert_eq!((w.xs[s], w.ys[s]), (x, y), "the sub is not moved");
    step(&mut w);
    assert_eq!(w.lev.darts[k].phase, D_BACK);
    // take the sub away: the fish swims home and rejoins
    w.alive[s] = false;
    let mut back = 0;
    while w.lev.dart_mask & (1 << fish) != 0 && back < 200 {
        step(&mut w);
        back += 1;
    }
    assert!(back < 200, "it rejoins the school");
}

/// AC5 (Swarm): at most 4 darters at once, 6 below half the fish.
#[test]
fn swarm_sends_at_most_4_darters_6_below_half() {
    let mut w = swarm_world();
    let (hx, hy) = (w.lev.x, w.lev.y);
    let subs: Vec<(usize, f32, f32)> = (0..10)
        .map(|k| {
            let a = k as f32 * std::f32::consts::TAU / 10.0;
            let (x, y) = (hx + a.cos() * 200.0, hy + a.sin() * 200.0);
            (spawn_at(&mut w, 20 + k, &format!("d{k}"), x, y), x, y)
        })
        .collect();
    let mut most = 0;
    for _ in 0..200 {
        for &(s, x, y) in &subs {
            put(&mut w, s, x, y);
            w.sg.hp16[s] = w.pg.hp_max16[s];
        }
        step(&mut w);
        most = most.max(darters_out(&w));
    }
    assert_eq!(most, 4, "4 at once");
    let a = subs[0].0;
    for _ in 0..21 {
        let i = (0..40).find(|&i| w.lev.fish_alive & (1 << i) != 0).unwrap();
        let (x, y) = (w.lev.fx[i], w.lev.fy[i]);
        w.lev_damage(a, x, y, 16);
    }
    let mut most = 0;
    for _ in 0..200 {
        for &(s, x, y) in &subs {
            put(&mut w, s, x, y);
            w.sg.hp16[s] = w.pg.hp_max16[s];
        }
        step(&mut w);
        most = most.max(darters_out(&w));
    }
    assert_eq!(most, 6, "6 below half the fish");
}

/// Playtest 2026-12-15: the Swarm goes for the nearest sub within 900, without hearing it first.
#[test]
fn swarm_hunts_the_nearest_sub_within_900() {
    let mut w = swarm_world();
    let (hx, hy) = (w.lev.x, w.lev.y);
    let far = spawn_at(&mut w, 40, "far", hx + 850.0, hy);
    let near = spawn_at(&mut w, 41, "near", hx - 700.0, hy);
    settle(&mut w);
    w.lev.pursue_until = 0;
    for _ in 0..12 {
        put(&mut w, far, hx + 850.0, hy);
        put(&mut w, near, hx - 700.0, hy);
        step(&mut w);
    }
    assert_eq!(w.lev.pt.0, near as u32, "it locks on the nearer sub");
    assert!(w.tick < w.lev.pursue_until);
}

/// Playtest 2026-12-15: with a second sub within 600 that no school is after, half the school's live fish break off
/// after it at 6.5 a tick for 10 s, then swim home and rejoin; each half splits once more, so never more than 4 schools,
/// of 20 and then 10 fish.
#[test]
fn swarm_splits_in_halves_up_to_4_schools_then_regroups() {
    use super::lev::SCH_MAX;
    let t = tune();
    assert_eq!((t.swarm_split_r, t.swarm_split_ticks, t.swarm_split_speed), (600.0, 200, 6.5));
    let mut w = swarm_world();
    let (cx, cy) = w.lev.school_centre();
    // six subs round the school, 350-500 out, held still
    let subs: Vec<(usize, f32, f32)> = (0..6)
        .map(|k| {
            let a = k as f32 * std::f32::consts::TAU / 6.0;
            let r = 350.0 + 30.0 * k as f32;
            let (x, y) = (cx + a.cos() * r, cy + a.sin() * r);
            (spawn_at(&mut w, 50 + k, &format!("p{k}"), x, y), x, y)
        })
        .collect();
    settle(&mut w);
    let mut first = None;
    let mut most = 0;
    let mut sizes = Vec::new();
    for _ in 0..270 {
        for &(s, x, y) in &subs {
            put(&mut w, s, x, y);
            w.sg.hp16[s] = w.pg.hp_max16[s];
        }
        step(&mut w);
        let on: Vec<usize> = (1..SCH_MAX).filter(|&k| w.lev.sch[k].on).collect();
        most = most.max(on.len());
        if first.is_none() && !on.is_empty() {
            let k = on[0];
            first = Some((w.tick, k));
            assert_eq!(w.lev.sch[k].mask.count_ones(), 20, "half the school breaks off");
            let q = w.lev.sch[k].target.0;
            assert_ne!(Some(q), if w.tick < w.lev.pursue_until { Some(w.lev.pt.0) } else { None }, "after a sub the main school is not after");
        }
        for &k in &on {
            sizes.push(w.lev.sch[k].mask.count_ones());
        }
        // no two schools chase the same sub
        let targets: Vec<u32> = on.iter().filter(|&&k| !w.lev.sch[k].home).map(|&k| w.lev.sch[k].target.0).collect();
        for (a, x) in targets.iter().enumerate() {
            assert!(!targets[a + 1..].contains(x), "two schools after one sub");
        }
    }
    assert!(first.is_some(), "it split");
    assert_eq!(most, SCH_MAX - 1, "at most 4 schools (main + 3)");
    assert!(sizes.iter().all(|&n| n == 20 || n == 10), "halves of 20 and 10: {sizes:?}");
    assert!(w.lev.sch[0].level <= 2);
    // a splinter fish sits in its own oval round the school's centre
    let k = (1..SCH_MAX).find(|&k| w.lev.sch[k].on).unwrap();
    let s = w.lev.sch[k];
    for i in 0..40 {
        if s.mask & (1u64 << i) != 0 && w.lev.dart_mask & (1u64 << i) == 0 {
            let d = (w.lev.fx[i] - s.x).hypot(w.lev.fy[i] - s.y);
            assert!(d <= 1.35 * t.swarm_school_r + 10.0, "fish {i} is {d} from its school");
        }
    }
    // after 10 s every splinter heads home and rejoins: one school of 40 again
    let start = first.unwrap().0;
    for _ in 0..600 {
        for &(s, x, y) in &subs {
            put(&mut w, s, x, y);
            w.sg.hp16[s] = w.pg.hp_max16[s];
        }
        step(&mut w);
        if w.tick > start + t.swarm_split_ticks + 120 && (1..SCH_MAX).all(|k| !w.lev.sch[k].on) {
            break;
        }
    }
    assert!((1..SCH_MAX).all(|k| !w.lev.sch[k].on), "regrouped");
    assert_eq!(w.lev.school_mask(0).count_ones(), 40);
    // splits used up: the main school split twice, so no more
    assert_eq!(w.lev.sch[0].level, 2);
}

/// The LEVIATHAN Swarm tail ends with the splinter schools: count, then slot, members, centre and heading each.
#[test]
fn swarm_frame_carries_its_splinter_schools() {
    use super::lev::SCH_MAX;
    let mut w = swarm_world();
    w.lev.sch[2] = w.lev.sch[0];
    w.lev.sch[2].on = true;
    w.lev.sch[2].mask = 0b1010;
    w.lev.sch[2].x = 1234.0;
    w.lev.sch[2].y = 2345.0;
    w.lev.sch[2].hdg = std::f32::consts::FRAC_PI_2;
    assert!(SCH_MAX == 4);
    let kt = w.kind_tail_for_test();
    let mut b = Vec::new();
    super::lev::put_kind_for_test(&mut b, &kt);
    // kind, nfish, mask lo/hi, nd, then the schools
    let nd = b[8] as usize;
    let o = 9 + nd * 18;
    assert_eq!(b[o], 1, "one splinter");
    assert_eq!(b[o + 1], 2, "its slot");
    assert_eq!(u32::from_le_bytes(b[o + 2..o + 6].try_into().unwrap()), 0b1010);
    assert_eq!(f32::from_le_bytes(b[o + 8..o + 12].try_into().unwrap()), 1234.0);
    assert_eq!(u16::from_le_bytes(b[o + 16..o + 18].try_into().unwrap()), 16384, "a quarter turn");
}
