//! AI sub tests: fill, join/leave arithmetic, quiet retirement, the
//! perception boundary, and a five-minute headless run (AC1-AC5).
//! The harness ticks the real fan-out, so subs get the bytes a client would.

use super::ai::*;
use super::sg::frame;
use super::*;
use crate::net::{ConnShared, NetStats, Outbox};
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

fn world(map: TerrainMap, target: usize) -> World {
    let seed = std::env::var("AI_SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(1); // D23: seed 11 was a quiet outlier on both maps (20-min kills, seeds 1/2/3/11: arenas 73/64/67/35, old 78/66/73/49)
    let mut w = super::replay_api::new_world(seed, map);
    w.udp = false;
    w.lev.enabled = false;
    w.ai.target = target;
    w
}

fn human(w: &mut World, i: u32, x: f32, y: f32) -> usize {
    let c = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
    let conn = 900_000 + i;
    w.add_player(conn, Peer::Tcp(c), &format!("human{i}"));
    let s = w.conn_slot[&conn];
    w.xs[s] = x;
    w.ys[s] = y;
    s
}

fn drop_human(w: &mut World, i: u32) {
    let s = w.conn_slot[&(900_000 + i)];
    w.remove_player(s);
}

/// What the main loop does each tick, minus the socket drain.
fn tick(w: &mut World, st: &NetStats) {
    w.ai_step();
    w.simulate();
    w.encode_and_grid();
    w.fanout(st);
    w.end_tick();
    // nobody reads the humans' queues
    for s in 0..w.players.len() {
        if let Some(Player { shared: Peer::Tcp(c), .. }) = &w.players[s] {
            if !w.ai.is_ai(s) {
                let mut o = c.out.lock().unwrap();
                o.segs.clear();
                o.bytes = 0;
            }
        }
    }
}

fn run(w: &mut World, n: u32) {
    let st = NetStats::default();
    for _ in 0..n {
        tick(w, &st);
    }
}

fn open() -> TerrainMap {
    TerrainMap::open()
}

fn real_map() -> TerrainMap {
    let p = concat!(env!("CARGO_MANIFEST_DIR"), "/../../terrain.txt");
    TerrainMap::load(p).unwrap_or_else(|_| TerrainMap::open())
}

#[test]
fn ac1_an_empty_server_fills_with_thirty_named_subs_on_the_leaderboard() {
    let mut w = world(open(), 30);
    let st = NetStats::default();
    let mut lb_names: Vec<String> = Vec::new();
    for _ in 0..101 {
        tick(&mut w, &st);
        // the leaderboard frame of tick 100, read off the broadcast
        if w.tick == 100 {
            w.ai_step();
            w.simulate();
            let mut rd = std::mem::take(&mut w.bcast);
            for_each_frame(&rd, |op, p| {
                if op == X_LEADERBOARD {
                    let mut r = Rd::new(p);
                    let n = r.u8().unwrap();
                    for _ in 0..n {
                        r.u32().unwrap();
                        r.u32().unwrap();
                        lb_names.push(r.str().unwrap().to_string());
                    }
                }
                true
            })
            .unwrap();
            rd.clear();
            w.bcast = rd;
            w.encode_and_grid();
            w.fanout(&st);
            w.end_tick();
        }
    }
    assert_eq!(w.ai.subs.len(), 30, "within 5 s there are exactly 30 subs");
    assert_eq!(w.online, 30);
    assert_eq!(lb_names.len(), 10, "ten leaderboard rows");
    for n in &lb_names {
        let ok = w.ai.subs.iter().any(|s| &w.names[s.slot] == n);
        assert!(ok, "leaderboard name {n} is an AI sub");
    }
    // real-sounding, unique, untagged
    let mut names: Vec<&String> = w.ai.subs.iter().map(|s| &w.names[s.slot]).collect();
    names.sort();
    names.dedup();
    assert_eq!(names.len(), 30);
    assert!(names.iter().all(|n| !n.starts_with("player") && !n.contains('[') && !n.contains('~')));
}

#[test]
fn ac2_joins_retire_subs_and_leaves_bring_them_back() {
    let mut w = world(open(), 30);
    run(&mut w, 120);
    assert_eq!(w.ai.subs.len(), 30);
    let mut next = 0u32;
    for &n in &[1u32, 5, 12, 30, 35] {
        while next < n {
            // far corner: nobody is in anyone's floodlight for long
            human(&mut w, next, 9800.0, 9800.0);
            next += 1;
        }
        run(&mut w, 1500);
        let want = 30usize.saturating_sub(n as usize);
        assert_eq!(w.ai.subs.len(), want, "{n} players online leaves {want} subs");
        assert_eq!(w.online, want + n as usize);
    }
    // everyone leaves: back to 30 total
    for i in 0..next {
        drop_human(&mut w, i);
        if i == 6 {
            run(&mut w, 60);
            assert_eq!(w.ai.subs.len() + (next - 7) as usize, 30.max(w.online), "a leave brings one back");
        }
    }
    run(&mut w, 200);
    assert_eq!(w.ai.subs.len(), 30);
    assert_eq!(w.online, 30);
}

#[test]
fn ac3_no_sub_vanishes_in_a_floodlight_it_phases_out_first_and_a_fighter_stops_fighting() {
    let mut w = world(open(), 30);
    run(&mut w, 120);
    let st = NetStats::default();
    // 40 contest-like joiners far away force every sub to leave; one human
    // shadows sub A and sub B is "in a fight" the whole time
    for i in 0..40 {
        human(&mut w, i, 9900.0, 9900.0 - i as f32);
    }
    let a = w.ai.subs[0].slot;
    let b = w.ai.subs[1].slot;
    let (ax, ay) = (w.xs[a] + 60.0, w.ys[a]);
    let shadow = human(&mut w, 100, ax, ay);
    let (mut vanished_in_view, mut phased_first, mut quiet_vanish) = (0, 0, 0);
    for _ in 0..900 {
        w.xs[shadow] = w.xs[a] + 60.0;
        w.ys[shadow] = w.ys[a];
        w.sg.last_dmg[b] = w.tick;
        // before the tick: who could see whom, and who is already phasing out
        let before: Vec<(u32, f32, f32, u8)> = w.ai.subs.iter().map(|s| (w.ids[s.slot], w.xs[s.slot], w.ys[s.slot], w.sg.phase[s.slot])).collect();
        let humans: Vec<(f32, f32)> = (0..w.alive.len()).filter(|&q| w.alive[q] && !w.ai.is_ai(q)).map(|q| (w.xs[q], w.ys[q])).collect();
        tick(&mut w, &st);
        let now: Vec<u32> = w.ai.subs.iter().map(|s| w.ids[s.slot]).collect();
        for (id, x, y, phase) in before {
            if now.contains(&id) {
                continue;
            }
            if humans.iter().any(|h| (h.0 - x).hypot(h.1 - y) < 150.0) {
                if phase == 1 {
                    phased_first += 1;
                } else {
                    vanished_in_view += 1;
                }
            } else if phase != 1 {
                quiet_vanish += 1;
            } else {
                phased_first += 1;
            }
        }
    }
    assert_eq!(vanished_in_view, 0, "no sub vanished inside a floodlight without the phase-out");
    assert!(phased_first >= 2, "the watched and the fighting sub left by phasing out");
    assert!(quiet_vanish >= 20, "the unseen ones vanished quietly ({quiet_vanish})");
    assert_eq!(w.ai.subs.len(), 0, "all of them are gone");
}

#[test]
fn a_picked_sub_stops_firing_and_pinging() {
    let mut w = world(open(), 30);
    run(&mut w, 120);
    for i in 0..40 {
        human(&mut w, i, 9900.0, 9900.0 - i as f32);
    }
    let a = w.ai.subs[0].slot;
    let (ax, ay) = (w.xs[a] + 60.0, w.ys[a]);
    let shadow = human(&mut w, 100, ax, ay);
    let st = NetStats::default();
    let mut counts = None;
    for _ in 0..400 {
        w.xs[shadow] = w.xs[a] + 60.0;
        w.ys[shadow] = w.ys[a];
        tick(&mut w, &st);
        let Some(s) = w.ai.subs.iter().find(|s| s.slot == a) else { break };
        if s.brain.retiring && counts.is_none() {
            counts = Some((s.brain.n_fires, s.brain.n_pings, s.brain.n_q + s.brain.n_e));
        }
        if let Some(c) = counts {
            let b = &s.brain;
            assert_eq!(c, (b.n_fires, b.n_pings, b.n_q + b.n_e), "no action once picked");
        }
    }
    assert!(counts.is_some(), "it was picked");
}

#[test]
fn bug11_subs_leave_a_crowded_server_within_fifteen_seconds() {
    // 30 subs, then 9,000 players spread over the map: nobody is ever out of sight
    let mut w = world(real_map(), 30);
    run(&mut w, 120);
    assert_eq!(w.ai.subs.len(), 30);
    let mut r = 0x1234_5678_9abc_def0u64;
    let mut rnd = || {
        r ^= r << 13;
        r ^= r >> 7;
        r ^= r << 17;
        (r >> 11) as f32 / (1u64 << 53) as f32
    };
    for i in 0..9000 {
        human(&mut w, i, 300.0 + rnd() * 9400.0, 300.0 + rnd() * 9400.0);
    }
    let st = NetStats::default();
    let mut left_at = None;
    for t in 0..300 {
        tick(&mut w, &st);
        if w.ai.subs.is_empty() {
            left_at = Some(t);
            break;
        }
    }
    let t = left_at.expect("every sub is gone within 15 s");
    eprintln!("all subs gone after {:.1} s with 9000 players", t as f32 / 20.0);
    assert_eq!(w.online, 9000);
}

#[test]
fn ac3_a_sub_that_fired_or_was_hit_waits_five_seconds() {
    let mut w = world(open(), 30);
    run(&mut w, 120);
    for i in 0..40 {
        human(&mut w, i, 9900.0, 9900.0 - i as f32);
    }
    // every sub just took damage: nobody may go for 5 s
    let st = NetStats::default();
    for s in 0..w.ai.subs.len() {
        let slot = w.ai.subs[s].slot;
        w.sg.last_dmg[slot] = w.tick;
    }
    for _ in 0..90 {
        tick(&mut w, &st);
        assert_eq!(w.ai.subs.len(), 30, "within 4.5 s of a hit nobody retires");
    }
    run(&mut w, 400);
    assert_eq!(w.ai.subs.len(), 0, "then they all go");
}

// ------------------------------------------------------------ perception (AC5)

fn state_frame(recs: &[(u32, f32, f32, u8)]) -> Vec<u8> {
    let mut b = Vec::new();
    let a = begin(&mut b, S_STATE);
    b.u32(5).u16(recs.len() as u16);
    for &(id, x, y, f) in recs {
        b.u32(id).f32(x).f32(y).u8(f);
    }
    end(&mut b, a);
    b
}

fn tick_end(x: f32, y: f32) -> Vec<u8> {
    let mut b = Vec::new();
    let a = begin(&mut b, S_TICK_END);
    b.u32(5).u32(0).f32(x).f32(y).u8(0).u8(0);
    end(&mut b, a);
    b
}

fn contacts(b: &Brain) -> Vec<u32> {
    b.c.iter().filter(|c| c.on).map(|c| c.id).collect()
}

#[test]
fn crowd_aversion_steers_away_from_two_or_more_contacts_and_not_from_one() {
    let mut b = Brain::new(3);
    b.feed(&tick_end(1000.0, 1000.0), 4);
    // one neighbour in the floodlight: a duel, no aversion
    b.feed(&state_frame(&[(7, 1100.0, 1000.0, 0)]), 5);
    b.now = 6;
    assert!(b.crowd_away().is_none(), "one contact is not a crowd");
    // two (one east, one north-east): head west-south-west, away from their centre
    b.feed(&state_frame(&[(7, 1100.0, 1000.0, 0), (8, 1100.0, 1050.0, 0)]), 6);
    b.now = 7;
    let a = b.crowd_away().expect("two contacts are a crowd");
    assert!(a.cos() < -0.9 && a.sin() < 0.0, "away from the centroid, got {a}");
    // contacts that are stale (older than 60 ticks) no longer count
    b.now = 200;
    assert!(b.crowd_away().is_none());
}

#[test]
fn ac5_a_brain_only_knows_what_its_frames_say() {
    let mut b = Brain::new(3);
    b.feed(&tick_end(1000.0, 1000.0), 4);
    b.feed(&state_frame(&[(7, 1100.0, 1000.0, 0), (8, 1150.4, 1000.0, 0), (9, 1155.0, 1000.0, 0), (10, 4000.0, 4000.0, 0)]), 5);
    let mut ids = contacts(&b);
    ids.sort();
    assert_eq!(ids, vec![7, 8], "only records inside the floodlight become contacts");
    // an echo reveals a far one, and only that one
    let mut e = Vec::new();
    let a = begin(&mut e, X_ECHO);
    e.u16(1).u8(0).u32(10).f32(2000.0).f32(1000.0).str("far").u8(0);
    end(&mut e, a);
    b.feed(&e, 6);
    let mut ids = contacts(&b);
    ids.sort();
    assert_eq!(ids, vec![7, 8, 10]);
    // a bullet echo or a noise never creates a player contact
    let mut e = Vec::new();
    let a = begin(&mut e, X_ECHO);
    e.u16(1).u8(1).u32(55).f32(1300.0).f32(1000.0);
    end(&mut e, a);
    let a = begin(&mut e, X_NOISE);
    e.u8(1).u16(0).u8(200);
    end(&mut e, a);
    b.feed(&e, 7);
    assert_eq!(contacts(&b).len(), 3);
}

#[test]
fn ac5_an_unpinged_enemy_outside_the_floodlight_is_invisible_to_a_live_sub() {
    // target 2 with one other player online: exactly one sub
    let mut w = world(open(), 2);
    let enemy = human(&mut w, 1, 0.0, 0.0);
    run(&mut w, 3);
    assert_eq!(w.ai.subs.len(), 1);
    let slot = w.ai.subs[0].slot;
    let st = NetStats::default();
    let (mut pinged_before_contact, mut first_contact) = (false, false);
    let (mut seen_early, mut never_hunted_early) = (false, true);
    for t in 0..1500 {
        // hold the sub where it is and the enemy 400 away, standing still
        w.xs[slot] = 3000.0;
        w.ys[slot] = 3000.0;
        w.xs[enemy] = 3400.0;
        w.ys[enemy] = 3000.0;
        tick(&mut w, &st);
        let eid = w.ids[enemy];
        let b = &w.ai.subs[0].brain;
        let knows = b.c.iter().any(|c| c.on && c.id == eid);
        if !knows && b.mode == Mode::Hunt {
            never_hunted_early = false;
        }
        if knows && !first_contact {
            first_contact = true;
            pinged_before_contact = w.sg.stat[0] > 0 || b.n_pings > 0;
            seen_early = t < 5;
        }
    }
    assert!(first_contact, "after pinging, the sub finds the enemy");
    assert!(pinged_before_contact, "the first contact came from the sub's own ping");
    assert!(!seen_early);
    assert!(never_hunted_early, "it never hunted a target it did not know");
}

#[test]
fn ac5_the_brain_has_no_world_access() {
    // `think` takes the public map and the flow field, and its own state: this
    // is a compile-time guarantee, kept as a signature check.
    let _f: fn(&mut Brain, u32, &TerrainMap, &Flow, &mut Out) = Brain::think;
}

// ------------------------------------------------------------ behaviour pieces

#[test]
fn leading_a_crossing_target_meets_it() {
    // shooter at origin, target 300 away moving 3/tick across, bullet 15/tick
    let (ax, ay, k) = lead(300.0, 0.0, 0.0, 3.0, 15.0);
    assert!(k > 15.0 && k < 25.0);
    let (bx, by) = (ax / k, ay / k);
    let speed = bx.hypot(by);
    assert!((speed - 15.0).abs() < 0.05, "bullet speed {speed}");
    // the bullet and target coincide after k ticks
    assert!((bx * k - 300.0).abs() < 0.01 && (by * k - 3.0 * k).abs() < 0.01);
}

#[test]
fn flow_leads_around_a_wall_to_the_surge() {
    // a vertical wall x in [1000, 1050) with a gap at y in [2000, 2100)
    let mut cells = vec![1u8; 400 * 400];
    for r in 0..400 {
        for c in 40..42 {
            if !(80..84).contains(&r) {
                cells[r * 400 + c] = 0;
            }
        }
    }
    let map = TerrainMap::from_cells(cells);
    let mut f = Flow::default();
    f.build(&map, 2000.0, 2050.0, 200.0);
    let (mut x, mut y) = (400.0f32, 400.0f32);
    for _ in 0..1200 {
        let Some(a) = f.heading(&map, x, y) else {
            assert!((x - 2000.0).hypot(y - 2050.0) < 260.0, "no heading only at the surge ({x}, {y})");
            return;
        };
        let (nx, ny) = step_terrain(&map, x, y, a.cos(), a.sin(), 0);
        x = nx;
        y = ny;
        if (x - 2000.0).hypot(y - 2050.0) < 200.0 {
            return;
        }
    }
    panic!("stuck at ({x}, {y})");
}

// ------------------------------------------------------------ five minutes (AC4)

#[test]
fn ac4_twenty_minutes_of_subs_ping_fight_die_level_and_raid() {
    let mut w = world(real_map(), 30);
    w.lev.enabled = true;
    let st = NetStats::default();
    let mut ai_ns = 0u128;
    let (mut tor_ns, mut bullet_ticks) = (0u128, 0u32);
    let (mut deaths, mut retreat_ticks, mut hunt_ticks, mut roam_ticks) = (0u32, 0u64, 0u64, 0u64);
    let mut near_surge = 0u32;
    let mut prev_phase = [0u8; 64];
    let mut lev_deaths = 0u32;
    let mut dm = [0u32; 3];
    let mut lev_min = u32::MAX;
    let mut max_level = 0u8;
    let (mut q_uses, mut e_uses) = (0u32, 0u32);
    let mut seen = std::collections::HashSet::new();
    // spread metrics, sampled once a second: mean nearest-AI-neighbour distance, subs in the Surge, share with 3+ within 300
    let (mut nn_sum, mut nn_n, mut surge_sum, mut surge_peak, mut surge_n) = (0.0f64, 0u64, 0u64, 0u32, 0u64);
    let (mut crowded, mut spread_n) = (0u64, 0u64);
    let surge_r = sonar::core::core().hotspot.radius as f32;
    let ticks: u32 = std::env::var("AC4_TICKS").ok().and_then(|v| v.parse().ok()).unwrap_or(24000);
    for _ in 0..ticks {
        if w.tick % 20 == 0 && w.tick >= 600 {
            let ps: Vec<(f32, f32)> = w.ai.subs.iter().filter(|s| w.sg.phase[s.slot] == 0).map(|s| (w.xs[s.slot], w.ys[s.slot])).collect();
            let mut in_surge = 0u32;
            for (i, p) in ps.iter().enumerate() {
                let mut best = f32::MAX;
                let mut within = 0;
                for (j, q) in ps.iter().enumerate() {
                    if i != j {
                        let d = (p.0 - q.0).hypot(p.1 - q.1);
                        best = best.min(d);
                        within += (d <= 300.0) as u32;
                    }
                }
                if best < f32::MAX {
                    nn_sum += best as f64;
                    nn_n += 1;
                }
                crowded += (within >= 3) as u64;
                spread_n += 1;
                in_surge += ((p.0 - w.hotspot.x as f32).hypot(p.1 - w.hotspot.y as f32) <= surge_r) as u32;
            }
            surge_sum += in_surge as u64;
            surge_peak = surge_peak.max(in_surge);
            surge_n += 1;
        }
        let t0 = std::time::Instant::now();
        w.ai_step();
        ai_ns += t0.elapsed().as_nanos();
        w.simulate();
        w.encode_and_grid();
        w.fanout(&st);
        // cost of the TORPEDOES pass over this tick's live bullets (frames discarded)
        let t1 = std::time::Instant::now();
        w.send_torpedoes();
        tor_ns += t1.elapsed().as_nanos();
        bullet_ticks += (w.sg.bl.len() > 0) as u32;
        for v in w.views.iter_mut() {
            v.unrel.clear();
        }
        w.end_tick();
        if w.tick % 1200 == 0 {
            eprintln!("  minute {}: kills so far {}", w.tick / 1200, w.sg.stat[3]);
        }
        if w.lev.alive {
            lev_min = lev_min.min(w.lev.hp);
        }
        for s in &w.ai.subs {
            let ph = w.sg.phase[s.slot];
            if ph == 1 && prev_phase[s.slot] != 1 {
                let d = (w.xs[s.slot] - w.hotspot.x as f32).hypot(w.ys[s.slot] - w.hotspot.y as f32);
                if d < 600.0 {
                    near_surge += 1;
                }
            }
            prev_phase[s.slot] = ph;
            match s.brain.mode {
                Mode::Retreat => retreat_ticks += 1,
                Mode::Hunt => hunt_ticks += 1,
                Mode::Roam => roam_ticks += 1,
            }
            max_level = max_level.max(w.pg.level[s.slot]);
            seen.insert((s.slot, w.pg.class[s.slot]));
        }
    }
    for s in &w.ai.subs {
        deaths += s.brain.n_deaths;
        lev_deaths += s.brain.n_lev_deaths;
        for k in 0..3 {
            dm[k] += s.brain.death_mode[k];
        }
        q_uses += s.brain.n_q;
        e_uses += s.brain.n_e;
    }
    let classes = w.ai.subs.iter().filter(|s| w.pg.class[s.slot] != 0).count();
    let ever_classed = seen.iter().filter(|(_, c)| *c != 0).count();
    let lev_hits: u32 = w.ai.subs.iter().map(|s| s.brain.n_lev_hits).sum();
    let st_ = &w.sg.stat;
    eprintln!(
        "AC4: pings {} fires {} hits {} kills {} deaths {} (lev {}; within 600 of the surge {}) max-level {} classed-now {} ever-classed {} q {} e {} lev-hits {} lev-min-hp {} | modes roam {} hunt {} retreat {} (sub-ticks) | ai_step {:.1} us/tick | torpedoes pass {:.1} us/tick ({} ticks with bullets)",
        st_[0],
        st_[1],
        st_[2],
        st_[3],
        deaths,
        lev_deaths,
        near_surge,
        max_level,
        classes,
        ever_classed,
        q_uses,
        e_uses,
        lev_hits,
        lev_min,
        roam_ticks,
        hunt_ticks,
        retreat_ticks,
        ai_ns as f64 / ticks as f64 / 1000.0,
        tor_ns as f64 / ticks as f64 / 1000.0,
        bullet_ticks
    );
    let (nn, surge_mean, crowd_share) = (nn_sum / nn_n.max(1) as f64, surge_sum as f64 / surge_n.max(1) as f64, crowded as f64 / spread_n.max(1) as f64);
    eprintln!("SPREAD: mean nearest-neighbour {nn:.0}, subs in the Surge mean {surge_mean:.2} peak {surge_peak}, share with 3+ within 300 {:.1}%", crowd_share * 100.0);
    // AC8 (redefined 2026-12-09): no clumps, nearest neighbour at least 1.2x the old 543, and lively duels
    // (20 minutes: levels reset on death, so a class pick needs a long run; about 2.5 kills a minute)
    assert!(st_[3] >= 40, "duels still kill: {} kills", st_[3]);
    assert!(st_[2] >= 500, "and hit: {} hits", st_[2]);
    assert!(nn >= 650.0, "subs spread out: mean nearest neighbour {nn:.0}");
    assert!(crowd_share <= 0.03, "no clumps: {crowd_share:.3} have 3+ others within 300");
    assert!(surge_mean <= 8.0, "few subs in the Surge on average: {surge_mean:.2}");
    assert!(st_[0] > 20, "subs ping");
    assert!(st_[1] > 20 && st_[2] > 5, "subs fire and hit each other");
    assert!(deaths >= 1 && st_[3] >= 1, "subs die and respawn");
    assert!(max_level >= 2, "subs level up");
    // since playtest-round-13 (XP in level steps) 20 minutes of AI play tops out around level 4-7 depending on the
    // seed; a class can only be picked from level 5
    assert!(max_level >= 4, "subs level up to at least 4: {max_level}");
    assert!(max_level < 5 || ever_classed >= 1, "a sub that reached level 5 picked a class");
    assert!(ever_classed == 0 || q_uses + e_uses >= 1, "a classed sub used Q or E");
    assert!(lev_hits >= 1, "subs hurt the Leviathan");
    if !cfg!(debug_assertions) {
        assert!((ai_ns as f64 / ticks as f64) < 1_000_000.0, "30 subs cost well under 1 ms a tick");
    }
}

/// sea-monsters AC6 (server half): with 30 AI subs on the real map, a prowling Leviathan eases into turns (its turn
/// rate changes by at most a quarter of `lev_turn` a tick) and swims where it faces: it steers round walls instead of
/// sliding along them, and is never snapped back onto its leash. Customer note 2026-12-14: it never wedges its head on
/// a rock (no 3+ tick stall away from its goal; before the fix: runs of 109-204 ticks on seeds 1-3 over 10 minutes).
#[test]
fn sea_monsters_ac6_the_leviathan_eases_its_turns_and_swims_where_it_faces() {
    let mut w = world(real_map(), 30);
    w.lev.enabled = true;
    let st = NetStats::default();
    let t = sonar::tune::tune();
    let tau = std::f32::consts::TAU;
    let wrap = |a: f32| {
        let mut d = a % tau;
        if d > std::f32::consts::PI {
            d -= tau;
        } else if d < -std::f32::consts::PI {
            d += tau;
        }
        d
    };
    let (mut prev, mut prev_turn): (Option<(f32, f32, f32)>, Option<f32>) = (None, None);
    let (mut n, mut jerks, mut slides, mut worst) = (0u32, 0u32, 0u32, 0.0f32);
    // stalls: prowling but barely moving (head pressed on a rock); runs of 3+ ticks, worst run
    let (mut run, mut stalls, mut worst_run) = (0u32, 0u32, 0u32);
    let secs = std::env::var("LEV_SECS").ok().and_then(|v| v.parse().ok()).unwrap_or(300u32);
    for _ in 0..secs * 20 {
        tick(&mut w, &st);
        let l = &w.lev;
        let prowl = l.alive && l.state == 0 && l.wh_mode == 0 && !l.dive_on;
        if !prowl {
            (prev, prev_turn) = (None, None);
            continue;
        }
        let cur = (l.x, l.y, l.hdg);
        if let Some((px, py, ph)) = prev {
            let turn = wrap(cur.2 - ph);
            if let Some(pt) = prev_turn {
                let dj = (turn - pt).abs();
                worst = worst.max(dj);
                // each kind eases at a quarter of its own turn rate (never slower than the Sea Serpent's, see lev_turn_to)
                jerks += (dj > w.lev.turn().max(t.lev_turn) * 0.25 + 1e-4) as u32;
            }
            prev_turn = Some(turn);
            let (sx, sy) = (cur.0 - px, cur.1 - py);
            let departing = w.tick % 1200 >= 1200 - t.lev_depart_ticks;
            // the Kraken's Jet Pulse glides slowest between squeezes: judge each step by that tick's speed
            let v = w.lev.speed().min(w.lev.speed_at(w.tick.wrapping_sub(1))).min(w.lev.speed_at(w.tick));
            if sx * sx + sy * sy < (0.5 * v).powi(2) && !w.lev.at_goal() && !departing {
                run += 1;
                if run == 3 {
                    stalls += 1;
                }
                worst_run = worst_run.max(run);
            } else {
                run = 0;
            }
            if sx * sx + sy * sy > 0.25 {
                let off = wrap(sy.atan2(sx) - cur.2).abs() > 0.15;
                slides += off as u32;
            }
            n += 1;
        }
        prev = Some(cur);
    }
    eprintln!("LEV MOTION: {n} prowl ticks, {jerks} turn-rate jumps (worst {worst:.3} rad/tick^2), {slides} off-heading steps, {stalls} stalls (worst {worst_run} ticks)");
    assert_eq!(stalls, 0, "never wedged (worst run {worst_run} ticks)");
    assert!(n > 2000, "the Leviathan prowled: {n}");
    assert_eq!(jerks, 0, "turn rate eases (worst {worst:.3})");
    assert!(slides * 100 <= n, "off-heading steps (wall slides, leash snaps) <= 1%: {slides} of {n}");
}

#[test]
#[ignore]
fn probe_hotspot_jump_distances() {
    let map = real_map();
    for seed in [1u64, 2, 3, 42] {
        let mut p = sonar::core::HotspotPath::new(seed, &map);
        let (mut near, mut min, n) = (0, f64::MAX, 600);
        for _ in 0..n {
            let (x0, y0) = (p.x, p.y);
            p.advance(&map);
            let d = (p.x - x0).hypot(p.y - y0);
            min = min.min(d);
            near += (d < 1000.0) as u32;
        }
        eprintln!("seed {seed}: {near}/{n} jumps land under 1000 units from the last, min {min:.0}");
    }
}

fn died_frame(killer: u32) -> Vec<u8> {
    let mut b = Vec::new();
    frame(&mut b, X_DIED, |b| {
        b.u32(5).u32(killer).str("bob").u32(100).u16(1);
    });
    b
}

/// Playtest 2026-12-16 (customer pick): a sub that dies swims away from its killer through the phase-out and
/// `AI_KILLER_FLEE_AFTER` more ticks, then plays normally (no grudge either way).
#[test]
fn a_killed_sub_swims_away_from_its_killer_through_the_phase_out_and_four_seconds_after() {
    let mut b = Brain::new(3);
    b.feed(&tick_end(1000.0, 1000.0), 4);
    // the killer is east of us; another sub is west, so fleeing is not just crowd aversion
    b.feed(&state_frame(&[(7, 1100.0, 1000.0, 0)]), 5);
    b.feed(&died_frame(7), 6);
    b.now = 7;
    let a = b.killer_flee().expect("fleeing the killer");
    assert!(a.cos() < -0.99, "due west, away from the killer, got {a}");
    // the killer moves north of us: flee south
    b.feed(&state_frame(&[(7, 1000.0, 900.0, 0)]), 30);
    b.now = 31;
    let a = b.killer_flee().unwrap();
    assert!(a.sin() > 0.99, "due south, got {a}");
    // out of sight: keep running from where it was last seen
    b.now = 200;
    assert!(b.killer_flee().unwrap().sin() > 0.99);
    // phase-out plus four seconds, then back to normal
    let end = 6 + sonar::tune::tune().phantom_ticks + AI_KILLER_FLEE_AFTER;
    b.now = end - 1;
    assert!(b.killer_flee().is_some());
    b.now = end;
    assert!(b.killer_flee().is_none());
    assert_eq!(AI_KILLER_FLEE_AFTER, 80, "4 s at 20 ticks a second");
    // no killer (disconnected, a phantom shooter) or a creature: nobody to flee
    b.feed(&died_frame(0), 300);
    b.now = 301;
    assert!(b.killer_flee().is_none());
    b.feed(&died_frame(LEV_ID), 400);
    b.now = 401;
    assert!(b.killer_flee().is_none());
}
