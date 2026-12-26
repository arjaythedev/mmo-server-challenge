//! How bots find their way over a terrain map (docs/CORE.md -> Terrain).
//!
//! Flow fields: BFS distances over (cell, layer) states to a goal
//! (tide::map::Field, u16 per state). They're computed once per process and
//! shared by every shard:
//! - one per hotspot period (seeds: every state whose cell centre is inside
//!   the hotspot circle), made by a background thread one period ahead;
//! - `WAYPOINTS` random waypoints for the wanderers, made at startup.
//!
//! Following a field is O(1) per bot per tick: look at your (cell, layer);
//! if switching layer here gets you closer, send LAYER; otherwise head for
//! a subgoal. A subgoal is the farthest cell down the field (up to
//! `LOOKAHEAD` cells) that a straight line reaches without leaving allowed
//! cells, so bots walk long straight legs and send few MOVEs; on the open
//! map that is a straight line to the goal, like before terrain existed.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex};
use tide::core::{core, HotspotPath};
use tide::map::{Field, TerrainMap, FAR};
use tide::rng::SplitMix64;

pub const WAYPOINTS: usize = 32;
const LOOKAHEAD: usize = 64;

pub struct Nav {
    /// the map as a new player sees it: locked layers removed
    pub map: Arc<TerrainMap>,
    /// the map as published, locked layers included
    pub full: Arc<TerrainMap>,
    /// to the nearest cell (reachable on free layers) that also allows a
    /// locked layer: where a bot can ask for a locked layer and expect REJECT 17.
    /// None when the map locks nothing (or no such cell exists).
    pub lock: Option<Field>,
    /// (cell, field) per wanderer waypoint
    pub waypoints: Vec<(usize, Field)>,
    seed: u64,
    hot: Mutex<HashMap<u64, Arc<Field>>>,
    want: Mutex<Option<u64>>,
    cv: Condvar,
}

/// What to do next to follow a field.
pub enum Step {
    /// at the goal (distance 0, or within `slack`)
    Arrived,
    /// switch to this layer here
    Switch(u8),
    /// walk straight to this point
    Goto(f32, f32),
    /// no way from here (can't happen on a valid map)
    Lost,
}

impl Nav {
    /// Build the waypoint fields (in parallel) and start the hotspot worker.
    pub fn new(full: TerrainMap, hotspot_seed: u64, bot_seed: u64) -> Arc<Nav> {
        // the bots are new players: they only use the free layers (docs/CORE.md -> Terrain)
        let map = Arc::new(full.restricted());
        let lock_seeds: Vec<(usize, u8)> = (0..map.cells.len())
            .filter(|&c| (0..full.layers).any(|l| full.allowed(c, l) && !full.is_free(l)))
            .flat_map(|c| (0..map.layers).filter(|&l| map.allowed(c, l)).map(|l| (c, l)).collect::<Vec<_>>())
            .collect();
        let lock = if lock_seeds.is_empty() { None } else { Some(Field::build(&map, lock_seeds)) };
        let full = Arc::new(full);
        let mut rng = SplitMix64(bot_seed ^ 0x5EED_0F_FA7E);
        let open: Vec<usize> = (0..map.cells.len()).filter(|&i| map.cells[i] != 0).collect();
        let cells: Vec<usize> = (0..WAYPOINTS).map(|_| open[rng.below(open.len() as u32) as usize]).collect();
        let waypoints = std::thread::scope(|s| {
            let hs: Vec<_> = cells
                .iter()
                .map(|&c| {
                    let map = &map;
                    s.spawn(move || {
                        let seeds: Vec<(usize, u8)> = (0..map.layers).filter(|&l| map.allowed(c, l)).map(|l| (c, l)).collect();
                        (c, Field::build(map, seeds))
                    })
                })
                .collect();
            hs.into_iter().map(|h| h.join().unwrap()).collect()
        });
        let nav = Arc::new(Nav { map, full, lock, waypoints, seed: hotspot_seed, hot: Mutex::new(HashMap::new()), want: Mutex::new(Some(0)), cv: Condvar::new() });
        let n = nav.clone();
        std::thread::Builder::new().name("nav-fields".into()).spawn(move || n.worker()).unwrap();
        nav
    }

    fn hotspot_field_now(&self, k: u64) -> Field {
        let mut p = HotspotPath::new(self.seed, &self.map);
        p.seek(k, &self.map);
        let r = core().hotspot.radius as f32;
        Field::build(&self.map, Field::circle_seeds(&self.map, p.x as f32, p.y as f32, r))
    }

    fn worker(self: Arc<Self>) {
        loop {
            let k = {
                let mut w = self.want.lock().unwrap();
                while w.is_none() {
                    w = self.cv.wait(w).unwrap();
                }
                w.take().unwrap()
            };
            // the wanted period and the next one, so a jump finds its field ready
            for kk in [k, k + 1] {
                if self.hot.lock().unwrap().contains_key(&kk) {
                    continue;
                }
                let f = Arc::new(self.hotspot_field_now(kk));
                let mut h = self.hot.lock().unwrap();
                h.insert(kk, f);
                h.retain(|&key, _| key + 2 >= k);
            }
        }
    }

    /// The field for hotspot period k, if it's ready (never blocks for long).
    pub fn hotspot_field(&self, k: u64) -> Option<Arc<Field>> {
        let (f, next_ready) = {
            let h = self.hot.lock().unwrap();
            (h.get(&k).cloned(), h.contains_key(&(k + 1)))
        };
        if f.is_none() || !next_ready {
            self.request(k);
        }
        f
    }

    fn request(&self, k: u64) {
        let mut w = self.want.lock().unwrap();
        if w.is_none_or(|x| x < k) {
            *w = Some(k);
            self.cv.notify_one();
        }
    }

    /// Next move to follow `f` from (x, y) on `layer`. `slack`: arrived
    /// once the distance is at most this many cells.
    pub fn plan(&self, f: &Field, x: f32, y: f32, layer: u8, slack: u16) -> Step {
        let m = &*self.map;
        let c = TerrainMap::cell_of(x, y);
        let d = f.get(c, layer);
        if d == FAR {
            return Step::Lost;
        }
        if d <= slack {
            return Step::Arrived;
        }
        if let Some(l2) = better_layer(m, f, c, layer) {
            return Step::Switch(l2);
        }
        // walk down the field while a straight line still reaches the cell
        let mut cur = c;
        let mut best: Option<usize> = None;
        let mut first: Option<usize> = None;
        let mut last_dir = usize::MAX;
        for _ in 0..LOOKAHEAD {
            let dc = f.get(cur, layer);
            if dc <= slack || (cur != c && better_layer(m, f, cur, layer).is_some()) {
                break;
            }
            // downhill neighbours; prefer the one that keeps the most ways downhill
            // open, alternating on ties, so open ground gives a diagonal staircase
            // (an octile path) rather than an L
            let nbs = m.neighbours(cur);
            let mut pick: Option<(usize, usize, u8)> = None;
            for (k, nb) in nbs.iter().enumerate() {
                let Some(nb) = *nb else { continue };
                let dn = f.get(nb, layer);
                if !m.allowed(nb, layer) || dn >= dc {
                    continue;
                }
                let ways = m.neighbours(nb).into_iter().flatten().filter(|&q| m.allowed(q, layer) && f.get(q, layer) < dn).count() as u8;
                let better = match pick {
                    None => true,
                    Some((pk, _, pw)) => ways > pw || (ways == pw && pk == last_dir && k != last_dir),
                };
                if better {
                    pick = Some((k, nb, ways));
                }
            }
            let Some((k, nb, _)) = pick else { break };
            first.get_or_insert(nb);
            let (cx, cy) = m.centre(nb);
            if !m.line_clear(x, y, cx, cy, layer) {
                break;
            }
            best = Some(nb);
            last_dir = k;
            cur = nb;
        }
        match best.or(first) {
            Some(cell) => {
                let (cx, cy) = m.centre(cell);
                Step::Goto(cx, cy)
            }
            None => Step::Lost,
        }
    }
}

/// A layer allowed in `cell` that is closer to the goal than `layer`.
#[inline]
fn better_layer(m: &TerrainMap, f: &Field, cell: usize, layer: u8) -> Option<u8> {
    let d = f.get(cell, layer);
    let mut best: Option<(u16, u8)> = None;
    for l2 in 0..m.layers {
        if l2 != layer && m.allowed(cell, l2) {
            let d2 = f.get(cell, l2);
            if d2 < d && best.is_none_or(|(bd, _)| d2 < bd) {
                best = Some((d2, l2));
            }
        }
    }
    best.map(|(_, l)| l)
}
