//! Visibility oracle (docs/CORE.md "What every player sees"): a crowd moves
//! under the real fan-out (TCP framing, same view building as UDP) and every
//! viewer/target pair is checked by brute force, the way the referee does:
//! - nobody is ever sent farther than 155.5 (and records are the true positions);
//! - INFO precedes a target's first record, and LEAVE ends tracking;
//! - a target within 49 for this tick and the 4 before is sent this very tick
//!   when within 49, and within the last 4 ticks when within 148 for 5 ticks.
//!
//! Also the margins: the exact CORE.md rules (<= 50 every tick, <= 150 at least
//! every 4th tick) with no slack beyond a unit of rounding.

use super::*;
use crate::net::{ConnShared, Outbox, Seg};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

fn peer() -> (Peer, Arc<ConnShared>) {
    let c = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
    (Peer::Tcp(c.clone()), c)
}

thread_local! {
    /// Most cells that had a shared membership set in any tick of this thread's run. Per thread: two tests read it,
    /// and a shared static let one test's reset wipe the other's count mid-run (BUG-14).
    static SHARED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[derive(Default)]
struct Client {
    known: HashSet<u32>,
    /// ticks (this fan-out) a record arrived for each target
    got: HashMap<u32, Vec<u32>>,
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((self.0 >> 40) as f32) / (1u64 << 24) as f32
    }
}

/// Run `ticks` fan-outs of `n` players random-walking in a `side` square (speed
/// <= 5 per tick, the game's limit) and check every rule against brute force.
/// Returns (records received, INFO frames, LEAVE ids) for the churn report.
fn run(n: usize, side: f32, ticks: u32, seed: u64) -> (u64, u64, u64) {
    let mut w = World::new(7, TerrainMap::open());
    w.lev.enabled = false;
    w.udp = false;
    let stats = NetStats::default();
    let mut slots = Vec::new();
    let mut conns = Vec::new();
    for i in 0..n {
        let (p, c) = peer();
        w.add_player(i as u32 + 1, p, &format!("p{i}"));
        slots.push(w.conn_slot[&(i as u32 + 1)]);
        conns.push(c);
    }
    let mut rng = Rng(seed);
    let mut pos: Vec<(f32, f32)> = (0..n).map(|_| (100.0 + rng.next() * side, 100.0 + rng.next() * side)).collect();
    let mut vel: Vec<(f32, f32)> = (0..n).map(|_| ((rng.next() - 0.5) * 10.0, (rng.next() - 0.5) * 10.0)).collect();
    let mut clients: Vec<Client> = (0..n).map(|_| Client::default()).collect();
    // position history per tick: hist[tick][i]
    let mut hist: Vec<Vec<(f32, f32)>> = Vec::new();
    let ids: Vec<u32> = slots.iter().map(|&s| w.ids[s]).collect();
    let idx: HashMap<u32, usize> = ids.iter().enumerate().map(|(i, &id)| (id, i)).collect();
    let (mut recs, mut infos, mut leaves) = (0u64, 0u64, 0u64);
    for t in 0..ticks {
        for i in 0..n {
            if rng.next() < 0.1 {
                vel[i] = ((rng.next() - 0.5) * 10.0 / 1.4142, (rng.next() - 0.5) * 10.0 / 1.4142);
            }
            let (mut x, mut y) = (pos[i].0 + vel[i].0, pos[i].1 + vel[i].1);
            if x < 100.0 || x > 100.0 + side {
                vel[i].0 = -vel[i].0;
                x = pos[i].0;
            }
            if y < 100.0 || y > 100.0 + side {
                vel[i].1 = -vel[i].1;
                y = pos[i].1;
            }
            pos[i] = (x, y);
            w.xs[slots[i]] = x;
            w.ys[slots[i]] = y;
        }
        hist.push(pos.clone());
        assert_eq!(w.tick, t);
        w.encode_and_grid();
        w.fanout(&stats);
        SHARED.set(SHARED.get().max(w.grid.shared_cells.len()));
        w.end_tick();
        for i in 0..n {
            let mut bytes = Vec::new();
            for seg in std::mem::take(&mut conns[i].out.lock().unwrap().segs) {
                match seg {
                    Seg::Own(v) => bytes.extend_from_slice(&v),
                    Seg::Shared(a) => bytes.extend_from_slice(&a),
                }
            }
            let c = &mut clients[i];
            for_each_frame(&bytes, |op, p| {
                match op {
                    S_INFO => {
                        infos += 1;
                        c.known.insert(u32::from_le_bytes(p[0..4].try_into().unwrap()));
                    }
                    S_LEAVE => {
                        let k = u16::from_le_bytes([p[4], p[5]]) as usize;
                        for j in 0..k {
                            leaves += 1;
                            c.known.remove(&u32::from_le_bytes(p[6 + 4 * j..10 + 4 * j].try_into().unwrap()));
                        }
                    }
                    S_STATE => {
                        let tick = u32::from_le_bytes(p[0..4].try_into().unwrap());
                        assert_eq!(tick, t);
                        let k = u16::from_le_bytes([p[4], p[5]]) as usize;
                        for r in p[6..].chunks(STATE_RECORD).take(k) {
                            recs += 1;
                            let id = u32::from_le_bytes(r[0..4].try_into().unwrap());
                            let (x, y) = (f32::from_le_bytes(r[4..8].try_into().unwrap()), f32::from_le_bytes(r[8..12].try_into().unwrap()));
                            let j = idx[&id];
                            assert_ne!(j, i, "never sent itself");
                            assert_eq!((x, y), hist[t as usize][j], "record carries the true position");
                            let d = ((x - pos[i].0).powi(2) + (y - pos[i].1).powi(2)).sqrt();
                            assert!(d <= 155.5, "tick {t}: viewer {i} got target {j} at {d:.2}");
                            assert!(c.known.contains(&id), "tick {t}: record for {j} without INFO at viewer {i}");
                            c.got.entry(id).or_default().push(t);
                        }
                    }
                    _ => {}
                }
                true
            })
            .expect("frames");
        }
        // referee-style checks at tick t over the last 5 ticks
        if t >= 12 {
            for i in 0..n {
                for j in 0..n {
                    if i == j {
                        continue;
                    }
                    let d = |k: u32| {
                        let (a, b) = (hist[(t - k) as usize][i], hist[(t - k) as usize][j]);
                        ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt()
                    };
                    let ds: Vec<f32> = (0..5).map(d).collect();
                    if ds.iter().any(|&x| x > 148.0) {
                        continue;
                    }
                    let got = clients[i].got.get(&ids[j]);
                    let has = |tick: u32| got.is_some_and(|g| g.contains(&tick));
                    if ds[0] <= 49.0 {
                        assert!(has(t), "tick {t}: viewer {i} missed near target {j} at {:.2}", ds[0]);
                    } else {
                        assert!((0..4).any(|k| has(t - k)), "tick {t}: viewer {i} had no update of target {j} (~{:.1}) in 4 ticks", ds[0]);
                    }
                }
            }
        }
    }
    (recs, infos, leaves)
}

#[test]
fn crowd_visibility_matches_the_brute_force_oracle() {
    let (recs, infos, leaves) = run(260, 420.0, 70, 11);
    assert!(recs > 100_000, "the crowd is dense enough to matter: {recs} records");
    eprintln!("oracle crowd: {recs} records, {infos} INFO, {leaves} LEAVE");
}

#[test]
fn sparse_crowd_with_churn_matches_the_oracle() {
    // wide area: players drift in and out of range all the time
    let (recs, infos, leaves) = run(200, 1100.0, 90, 5);
    assert!(recs > 1000 && infos > 500, "{recs} records {infos} INFO");
    eprintln!("oracle sparse: {recs} records, {infos} INFO, {leaves} LEAVE");
}

#[test]
fn packed_cells_with_shared_sets_match_the_oracle() {
    // 300 players in a few cells: shared sets are used, including slot reuse is not needed here
    SHARED.set(0);
    let (recs, _, _) = run(300, 110.0, 40, 3);
    assert!(recs > 200_000);
    assert!(SHARED.get() > 3, "dense cells share their survey");
}

#[test]
fn margins_are_tight() {
    // CORE.md: every tick within 50, every 4th within 150, nothing beyond 155
    assert!((50.0..=50.5).contains(&NEAR_SEND), "near radius {NEAR_SEND}");
    assert!((150.0..=151.0).contains(&FAR_SEND), "far radius {FAR_SEND}");
    assert!(FAR_SEND <= SKIP_R && WHOLE_R <= 155.0);
    assert!(MEMBER_KEEP >= MEMBER_ENTER && MEMBER_ENTER >= FAR_SEND + 30.0 && (REFRESH_EVERY - 1) as f32 * 10.0 + FAR_SEND <= MEMBER_ENTER);
}

/// All frames queued for a connection since the last drain.
fn drain(c: &Arc<ConnShared>) -> Vec<(u8, Vec<u8>)> {
    let mut bytes = Vec::new();
    for seg in std::mem::take(&mut c.out.lock().unwrap().segs) {
        match seg {
            Seg::Own(v) => bytes.extend_from_slice(&v),
            Seg::Shared(a) => bytes.extend_from_slice(&a),
        }
    }
    let mut v = Vec::new();
    for_each_frame(&bytes, |op, p| {
        v.push((op, p.to_vec()));
        true
    })
    .expect("frames");
    v
}

fn leaves_of(frames: &[(u8, Vec<u8>)], id: u32) -> usize {
    let mut n = 0;
    for (op, p) in frames {
        if *op == S_LEAVE {
            let k = u16::from_le_bytes([p[4], p[5]]) as usize;
            n += (0..k).filter(|j| u32::from_le_bytes(p[6 + 4 * j..10 + 4 * j].try_into().unwrap()) == id).count();
        }
    }
    n
}

#[test]
fn leave_reaches_a_tracker_that_drifted_apart_since_its_refresh() {
    // a tracks b at 216 (inside MEMBER_ENTER) at its refresh, then they separate
    // at 5 units per tick each for the whole gap to the next refresh, and b
    // disconnects: a is then ~(REFRESH_EVERY-1) x 10 farther than at the refresh
    let mut w = World::new(7, TerrainMap::open());
    w.lev.enabled = false;
    w.udp = false;
    let stats = NetStats::default();
    let (pa, ca) = peer();
    let (pb, cb) = peer();
    w.add_player(1, pa, "a");
    w.add_player(2, pb, "b");
    let (sa, sb) = (w.conn_slot[&1], w.conn_slot[&2]);
    let id_b = w.ids[sb];
    let (ax, bx, y) = (3000.0f32, 3000.0 + 216.0, 3000.0f32);
    let place = |w: &mut World, ax: f32, bx: f32| {
        w.xs[sa] = ax;
        w.ys[sa] = y;
        w.xs[sb] = bx;
        w.ys[sb] = y;
    };
    let tick = |w: &mut World| {
        w.encode_and_grid();
        w.fanout(&stats);
        w.end_tick();
    };
    // run still until a's first natural refresh after joining (it knows b by then)
    place(&mut w, ax, bx);
    tick(&mut w);
    let mut refreshed_at = None;
    for _ in 0..REFRESH_EVERY + 1 {
        place(&mut w, ax, bx);
        let t = w.tick;
        tick(&mut w);
        if w.views[sa].last_refresh == t && t > 0 {
            refreshed_at = Some(t);
            break;
        }
    }
    refreshed_at.expect("a refreshes naturally within one period");
    drain(&ca);
    drain(&cb);
    // the gap: REFRESH_EVERY - 1 ticks of separating, none of them a refresh of a
    for k in 1..REFRESH_EVERY {
        let d = 5.0 * k as f32;
        place(&mut w, ax - d, bx + d);
        let t = w.tick;
        tick(&mut w);
        assert_ne!(w.views[sa].last_refresh, t, "no refresh inside the gap");
    }
    w.remove_player(sb);
    place(&mut w, ax - 5.0 * REFRESH_EVERY as f32, bx + 5.0 * REFRESH_EVERY as f32);
    tick(&mut w);
    let got = drain(&ca);
    assert_eq!(leaves_of(&got, id_b), 1, "a tracked b and must hear it left");
}

#[test]
fn leave_scan_radius_follows_the_refresh_period() {
    // a tracker was within MEMBER_KEEP at its refresh and has since drifted at most
    // (REFRESH_EVERY) ticks x 10 units: the disconnect scan must cover that
    assert!(LEAVE_SCAN_R >= MEMBER_KEEP + REFRESH_EVERY as f32 * 10.0);
}

/// Packed crowd with players leaving and new ones taking their slots every few
/// ticks (before `encode_and_grid`, like the real drain phase). Checks, by brute
/// force: INFO precedes every record (also for a reused slot, even when the
/// viewer's server-side `known` bit was left stale), a newcomer within 49 is
/// sent to its neighbours on its first tick, every tracker hears a LEAVE, and
/// right after a viewer's refresh its tracked set holds everyone within
/// MEMBER_ENTER and no one beyond MEMBER_KEEP.
fn run_churn(n: usize, side: f32, ticks: u32, seed: u64) {
    let mut w = World::new(7, TerrainMap::open());
    w.lev.enabled = false;
    w.udp = false;
    let stats = NetStats::default();
    let mut next_conn = 1u32;
    let mut slots = Vec::new();
    let mut conns = Vec::new();
    for i in 0..n {
        let (p, c) = peer();
        w.add_player(next_conn, p, &format!("p{i}"));
        slots.push(w.conn_slot[&next_conn]);
        next_conn += 1;
        conns.push(c);
    }
    let mut rng = Rng(seed);
    let mut pos: Vec<(f32, f32)> = (0..n).map(|_| (500.0 + rng.next() * side, 500.0 + rng.next() * side)).collect();
    let mut vel: Vec<(f32, f32)> = (0..n).map(|_| ((rng.next() - 0.5) * 6.0, (rng.next() - 0.5) * 6.0)).collect();
    let mut clients: Vec<Client> = (0..n).map(|_| Client::default()).collect();
    let mut ids: Vec<u32> = slots.iter().map(|&s| w.ids[s]).collect();
    let mut idx: HashMap<u32, usize> = ids.iter().enumerate().map(|(i, &id)| (id, i)).collect();
    let (mut newcomers_near, mut stale_set, mut refresh_checks) = (0u32, 0u32, 0u32);
    for t in 0..ticks {
        let mut gone: Vec<u32> = Vec::new();
        let mut born_now: Vec<usize> = Vec::new();
        if t >= 12 && t % 3 == 1 {
            for _ in 0..2 {
                let i = (rng.next() * n as f32) as usize % n;
                if born_now.contains(&i) {
                    continue;
                }
                let old = ids[i];
                w.remove_player(slots[i]);
                gone.push(old);
                let (p, c) = peer();
                w.add_player(next_conn, p, &format!("n{next_conn}"));
                assert_eq!(w.conn_slot[&next_conn], slots[i], "the freed slot is reused");
                next_conn += 1;
                conns[i] = c;
                clients[i] = Client::default();
                ids[i] = w.ids[slots[i]];
                idx.remove(&old);
                idx.insert(ids[i], i);
                // land it in the crowd (the spawn picker would put it elsewhere)
                pos[i] = (500.0 + rng.next() * side, 500.0 + rng.next() * side);
                w.xs[slots[i]] = pos[i].0;
                w.ys[slots[i]] = pos[i].1;
                w.mark_viewers_near(slots[i], pos[i].0, pos[i].1);
                // some viewers still carry the old occupant's tracking bit
                for j in 0..n {
                    // (only viewers older than this tick: a viewer joining now starts with nothing tracked)
                    if j != i && w.born[slots[j]] < t && (rng.next() < 0.3) {
                        let (wd, bit) = (slots[i] >> 6, 1u64 << (slots[i] & 63));
                        let k = &mut w.views[slots[j]].known;
                        if wd < k.len() {
                            k[wd] |= bit;
                            stale_set += 1;
                        }
                    }
                }
                born_now.push(i);
            }
        }
        for i in 0..n {
            if born_now.contains(&i) {
                continue;
            }
            let (mut x, mut y) = (pos[i].0 + vel[i].0, pos[i].1 + vel[i].1);
            if x < 500.0 || x > 500.0 + side {
                vel[i].0 = -vel[i].0;
                x = pos[i].0;
            }
            if y < 500.0 || y > 500.0 + side {
                vel[i].1 = -vel[i].1;
                y = pos[i].1;
            }
            pos[i] = (x, y);
            w.xs[slots[i]] = x;
            w.ys[slots[i]] = y;
        }
        w.encode_and_grid();
        w.fanout(&stats);
        SHARED.set(SHARED.get().max(w.grid.shared_cells.len()));
        w.end_tick();
        let mut got_now: Vec<HashSet<u32>> = vec![HashSet::new(); n];
        for i in 0..n {
            let c = &mut clients[i];
            for (op, p) in drain(&conns[i]) {
                match op {
                    S_INFO => {
                        c.known.insert(u32::from_le_bytes(p[0..4].try_into().unwrap()));
                    }
                    S_LEAVE => {
                        let k = u16::from_le_bytes([p[4], p[5]]) as usize;
                        for j in 0..k {
                            c.known.remove(&u32::from_le_bytes(p[6 + 4 * j..10 + 4 * j].try_into().unwrap()));
                        }
                    }
                    S_STATE => {
                        let k = u16::from_le_bytes([p[4], p[5]]) as usize;
                        for r in p[6..].chunks(STATE_RECORD).take(k) {
                            let id = u32::from_le_bytes(r[0..4].try_into().unwrap());
                            let j = idx[&id];
                            assert!(c.known.contains(&id), "tick {t}: record for id {id} (slot {}, born {}) without INFO at viewer {i} (id {}, born {}, last refresh {}, force {})", slots[j], w.born[slots[j]], ids[i], w.born[slots[i]], w.views[slots[i]].last_refresh, w.force[slots[i]]);
                            let d = ((pos[j].0 - pos[i].0).powi(2) + (pos[j].1 - pos[i].1).powi(2)).sqrt();
                            assert!(d <= 155.5, "tick {t}: sent {d:.1} away");
                            got_now[i].insert(id);
                        }
                    }
                    _ => {}
                }
            }
        }
        // every tracker heard the LEAVE of a player that went away
        for old in &gone {
            for (i, c) in clients.iter().enumerate() {
                assert!(!c.known.contains(old), "tick {t}: viewer {i} still tracks departed id {old}");
            }
        }
        // a newcomer within 49 of a viewer is in that viewer's very first update
        for &b in &born_now {
            for i in 0..n {
                if i == b {
                    continue;
                }
                let d = ((pos[b].0 - pos[i].0).powi(2) + (pos[b].1 - pos[i].1).powi(2)).sqrt();
                if d <= 49.0 {
                    newcomers_near += 1;
                    assert!(got_now[i].contains(&ids[b]), "tick {t}: viewer {i} missed newcomer {b} at {d:.1}");
                }
            }
        }
        // just after a viewer's refresh its tracked set is exactly right
        for i in 0..n {
            if w.views[slots[i]].last_refresh != t || born_now.contains(&i) {
                continue;
            }
            refresh_checks += 1;
            for j in 0..n {
                if j == i {
                    continue;
                }
                let d = ((pos[j].0 - pos[i].0).powi(2) + (pos[j].1 - pos[i].1).powi(2)).sqrt();
                let known = clients[i].known.contains(&ids[j]);
                if d <= MEMBER_ENTER - 0.01 && !born_now.contains(&j) {
                    assert!(known, "tick {t}: viewer {i} should track {j} at {d:.1}");
                }
                if d > MEMBER_KEEP + 0.01 {
                    assert!(!known, "tick {t}: viewer {i} still tracks {j} at {d:.1}");
                }
            }
        }
    }
    assert!(newcomers_near > 20, "newcomers landed near viewers: {newcomers_near}");
    assert!(stale_set > 50 && refresh_checks > 500, "{stale_set} stale bits, {refresh_checks} refresh checks");
}

#[test]
fn churn_in_a_packed_crowd_keeps_info_leave_and_tracking_exact() {
    SHARED.set(0);
    run_churn(300, 110.0, 80, 9);
    assert!(SHARED.get() > 3, "shared sets active during churn");
}

#[test]
fn churn_in_a_spread_crowd_keeps_info_leave_and_tracking_exact() {
    run_churn(260, 600.0, 90, 4);
}
