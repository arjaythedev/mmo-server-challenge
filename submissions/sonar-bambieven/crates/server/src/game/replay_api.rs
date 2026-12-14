//! Seams for the replay harness (src/bin/replay.rs): drive a `World` tick by tick
//! without a network, and read back what the fan-out produced. Nothing here is
//! used by the server itself. `census` rebuilds a `FanCtx` the way `fanout` does:
//! if `FanCtx` gains a field, add it here too.
#![allow(dead_code)]

use super::*;

/// A world whose RNG depends only on `seed` (the server seeds it from the clock).
pub fn new_world(seed: u64, map: TerrainMap) -> World {
    let mut w = World::new(seed, map);
    w.rng = SplitMix64(seed ^ 0xA5A5_5A5A_DEAD_BEEF);
    w.udp = true;
    w
}

/// Join a player as `Hello` would; returns its slot.
pub fn add_player(w: &mut World, conn: u32, peer: Peer, name: &str) -> usize {
    w.add_player(conn, peer, name);
    w.conn_slot[&conn]
}

pub fn simulate(w: &mut World) {
    w.simulate();
}
pub fn encode_and_grid(w: &mut World) {
    w.encode_and_grid();
}
pub fn fanout(w: &mut World, stats: &NetStats) -> u64 {
    w.fanout(stats)
}
pub fn end_tick(w: &mut World) {
    w.end_tick();
}

pub fn tick(w: &World) -> u32 {
    w.tick
}
pub fn online(w: &World) -> usize {
    w.online
}
pub fn hotspot(w: &World) -> (f32, f32) {
    (w.hotspot.x as f32, w.hotspot.y as f32)
}
pub fn map(w: &World) -> &TerrainMap {
    &w.map
}

/// Player positions by slot (what a bot reads out of TICK_END).
pub fn positions(w: &World) -> (&[f32], &[f32], &[u8]) {
    (&w.xs, &w.ys, &w.layers)
}

/// A client's MOVE / USE, as the game thread applies them while draining.
pub fn on_move(w: &mut World, slot: usize, seq: u32, dx: f32, dy: f32) {
    w.on_move(slot, seq, dx, dy);
}
pub fn on_use(w: &mut World, slot: usize, seq: u32) {
    w.on_use(slot, seq);
}

/// What the fan-out sent, sampled: for every viewer with `slot % stride == 0`,
/// the STATE records it got this tick (`emit_state`, exactly what is packed)
/// and how many players are within 150 of it.
#[derive(Default, Clone, Copy)]
pub struct Census {
    pub viewers: u64,
    pub records: u64,
    pub visible: u64,
    pub near: u64,
    pub max_visible: u32,
    pub max_records: u32,
}

/// Call after `fanout`, before `end_tick` (the far-ring phase is the tick's).
pub fn census(w: &World, stride: usize, c: &mut Census) {
    let bcast = Arc::new(Vec::new());
    let ctx = w.fan_ctx(&bcast);
    let mut tl = Tl::default();
    let g = &w.grid;
    for v in (0..w.alive.len()).step_by(stride.max(1)) {
        if !w.alive[v] {
            continue;
        }
        emit_state(v, &ctx, &mut tl);
        let recs: u32 = tl.ranges.iter().map(|r| r.2 - r.1).sum();
        // everyone within 150, by the same row walk as the fan-out
        const R: f32 = 150.0;
        let (vx, vy) = (w.xs[v], w.ys[v]);
        let (_, y0) = cell_xy(0.0, (vy - R).max(0.0));
        let (_, y1) = cell_xy(0.0, (vy + R).max(0.0));
        let (x0, _) = cell_xy((vx - R).max(0.0), 0.0);
        let (x1, _) = cell_xy((vx + R).max(0.0), 0.0);
        let mut vis = 0u32;
        let mut near = 0u32;
        for gy in y0..=y1 {
            let row = gy * GRID;
            for k in g.start[row + x0] as usize..g.start[row + x1 + 1] as usize {
                let (dx, dy) = (rec_x(&g.blk[k]) - vx, rec_y(&g.blk[k]) - vy);
                vis += (dx * dx + dy * dy <= R * R) as u32;
                near += (dx * dx + dy * dy <= 50.0 * 50.0) as u32;
            }
        }
        vis -= 1; // the viewer itself
        c.viewers += 1;
        c.records += recs as u64;
        c.visible += vis as u64;
        c.near += near.saturating_sub(1) as u64;
        c.max_visible = c.max_visible.max(vis);
        c.max_records = c.max_records.max(recs);
    }
}
