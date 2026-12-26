//! Archipelago spawning: deterministic rotated Halton low-discrepancy
//! sequence (Issue #156) with `TIDE_SPAWN=uniform` rollback.

use super::types::*;
use tide::rng::SplitMix64;
use tide::{archipelago as arch, terrain};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SpawnMode { Halton, Uniform, Beach }

pub(crate) fn parse_spawn_mode(raw: Option<&str>) -> SpawnMode {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("uniform") => SpawnMode::Uniform,
        Some("beach") => SpawnMode::Beach,
        _ => SpawnMode::Halton,
    }
}

pub(crate) fn spawn_mode() -> SpawnMode {
    static MODE: std::sync::OnceLock<SpawnMode> = std::sync::OnceLock::new();
    *MODE.get_or_init(|| parse_spawn_mode(std::env::var("TIDE_SPAWN").ok().as_deref()))
}

pub(crate) fn halton(mut idx: u64, base: u64) -> f64 {
    let mut f = 1.0 / base as f64;
    let mut r = 0.0;
    while idx > 0 {
        r += f * (idx % base) as f64;
        idx /= base;
        f /= base as f64;
    }
    r
}

pub(crate) struct HaltonSpawn { off_x: f64, off_y: f64, seq: u64 }

impl HaltonSpawn {
    pub(crate) fn new(rng: &mut SplitMix64) -> Self { Self { off_x: rng.f64(), off_y: rng.f64(), seq: 0 } }
}

impl super::World {
    pub(crate) fn archipelago_spawn(&mut self) -> (f64, f64) {
        self.archipelago_spawn_with_mode(spawn_mode())
    }

    /// Live crowd count in the `±12`-cell (`300 u`) square around `(x, y)`,
    /// clamped to the grid: Chord uses `row_buckets.count_box`, Cells uses
    /// `grid.cells[..].count(gen)` (stale/empty generations count as 0).
    pub(crate) fn crowd_near_box(&self, x: f32, y: f32) -> u32 {
        let (cx, cy) = cell_xy(x, y);
        let x0 = cx.saturating_sub(12);
        let y0 = cy.saturating_sub(12);
        let x1 = (cx + 12).min(GRID - 1);
        let y1 = (cy + 12).min(GRID - 1);
        if super::row_buckets::aoi_mode() == super::row_buckets::AoiMode::Chord {
            return self.grid.row_buckets.count_box(x0, x1, y0, y1, &self.grid.px);
        }
        let gen = self.grid.gen;
        let mut total = 0u32;
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                total += self.grid.cells[gy * GRID + gx].count(gen);
            }
        }
        total
    }

    pub(crate) fn archipelago_spawn_with_mode(&mut self, mode: SpawnMode) -> (f64, f64) {
        if mode == SpawnMode::Uniform {
            return self.uniform_spawn();
        }
        // Halton: score up to 8 legal candidates by live crowd and keep
        // the quietest (short-circuit on 0). Beach keeps first-legal.
        let crowd_aware = mode == SpawnMode::Halton;
        let mut best: Option<(f64, f64)> = None;
        let mut best_crowd = u32::MAX;
        let mut legal_seen = 0u32;
        for _ in 0..4096 {
            self.spawn.seq = self.spawn.seq.wrapping_add(1);
            let ux = (halton(self.spawn.seq, 2) + self.spawn.off_x).fract();
            let uy = (halton(self.spawn.seq, 3) + self.spawn.off_y).fract();
            let xf = (ux * arch::WORLD_U) as f32;
            let yf = (uy * arch::WORLD_U) as f32;
            let (x, y) = (xf as f64, yf as f64);
            if self.map.allowed_at(xf, yf, terrain::LAYER_FOOT)
                && (x - self.big.x).hypot(y - self.big.y) >= arch::SPAWN_CLEARANCE
                && arch::nearest_atoll(x, y).1 >= arch::SPAWN_CLEARANCE
                && !arch::in_corridor(x, y)
            {
                if !crowd_aware {
                    return (x, y);
                }
                let crowd = self.crowd_near_box(xf, yf);
                if crowd == 0 {
                    return (x, y);
                }
                legal_seen += 1;
                if crowd < best_crowd {
                    best_crowd = crowd;
                    best = Some((x, y));
                }
                if legal_seen >= 8 {
                    break;
                }
            }
        }
        if let Some(p) = best {
            return p;
        }
        let cell = self.spawn_cells[self.rng.below(self.spawn_cells.len() as u32) as usize];
        let (cx, cy) = (cell % GRID as u32, cell / GRID as u32);
        ((cx as f64 + 0.5) * 25.0, (cy as f64 + 0.5) * 25.0)
    }

    /// Uniform over layer-0 cells, redrawn up to 16 times while within
    /// `SPAWN_CLEARANCE` of any Reef Atoll centre.
    fn uniform_spawn(&mut self) -> (f64, f64) {
        let (mut x, mut y) = (0.0, 0.0);
        let (mut cx, mut cy) = (0u32, 0u32);
        for attempt in 0..16 {
            let cell = self.spawn_cells[self.rng.below(self.spawn_cells.len() as u32) as usize];
            (cx, cy) = (cell % GRID as u32, cell / GRID as u32);
            x = (cx as f64 + self.rng.f64()) * 25.0;
            y = (cy as f64 + self.rng.f64()) * 25.0;
            if attempt == 15 || arch::nearest_atoll(x, y).1 >= arch::SPAWN_CLEARANCE {
                break;
            }
        }
        // f64->f32 rounding may cross a cell boundary; fall back to centre.
        if !self.map.allowed_at(x as f32, y as f32, terrain::LAYER_FOOT) {
            x = (cx as f64 + 0.5) * 25.0;
            y = (cy as f64 + 0.5) * 25.0;
        }
        (x, y)
    }
}

#[cfg(test)]
mod tests {
    use super::{super::World, *};

    fn quad_var(pts: &[(f64, f64)]) -> f64 {
        let mut c = [0u32; 16];
        for &(x, y) in pts {
            let q = ((y / 2500.0).floor() as usize).min(3) * 4 + ((x / 2500.0).floor() as usize).min(3);
            c[q] += 1;
        }
        let m = pts.len() as f64 / 16.0;
        c.iter().map(|&n| (n as f64 - m).powi(2)).sum::<f64>() / 16.0
    }

    fn legal(w: &World, x: f64, y: f64) -> bool {
        w.map.allowed_at(x as f32, y as f32, terrain::LAYER_FOOT)
            && (x - w.big.x).hypot(y - w.big.y) >= arch::SPAWN_CLEARANCE
            && arch::nearest_atoll(x, y).1 >= arch::SPAWN_CLEARANCE
            && !arch::in_corridor(x, y)
    }
    #[test]
    fn parse_spawn_mode_table() {
        let cases = [(None, SpawnMode::Halton), (Some("halton"), SpawnMode::Halton), (Some("uniform"), SpawnMode::Uniform),
            (Some("beach"), SpawnMode::Beach), (Some(" BEACH "), SpawnMode::Beach), (Some("bad"), SpawnMode::Halton)];
        for (raw, want) in cases {
            assert_eq!(parse_spawn_mode(raw), want, "raw={raw:?}");
        }
    }
    #[test]
    fn halton_5000_spawns_clearance_and_lower_quadrant_variance() {
        let mut w = World::new_seeded(42, arch::archipelago_map());
        let h: Vec<_> = (0..5000).map(|_| w.archipelago_spawn_with_mode(SpawnMode::Halton)).collect();
        assert!(h.iter().all(|&(x, y)| legal(&w, x, y)), "every Halton spawn must be legal");
        let mut rng = SplitMix64(0xDEAD_BEEF);
        let mut p = Vec::with_capacity(5000);
        while p.len() < 5000 {
            let (x, y) = (rng.f64() * arch::WORLD_U, rng.f64() * arch::WORLD_U);
            if legal(&w, x, y) { p.push((x, y)); }
        }
        let (hv, pv) = (quad_var(&h), quad_var(&p));
        eprintln!("halton variance = {hv:.2}; uniform PRNG variance = {pv:.2}");
        assert!(hv < pv, "Halton variance {hv} must be < PRNG variance {pv}");
    }
    #[test]
    fn halton_fallback_on_all_corridor_map() {
        let g = GRID;
        let mut cells = vec![0u8; g * g];
        for r in 18..22 { for c in 74..80 { cells[r * g + c] = 3; } }
        let map = tide::map::TerrainMap::from_cells(cells).with_layers(arch::FREE_MASK, arch::HOTSPOT_MASK);
        let mut w = World::new_seeded(7, map);
        let centre = |cell: u32| (((cell % g as u32) as f64 + 0.5) * 25.0, ((cell / g as u32) as f64 + 0.5) * 25.0);
        assert!(w.spawn_cells.iter().all(|&cell| { let (x, y) = centre(cell); arch::in_corridor(x, y) }));
        let (x, y) = w.archipelago_spawn_with_mode(SpawnMode::Halton);
        assert!(w.map.allowed_at(x as f32, y as f32, terrain::LAYER_FOOT));
        assert!(w.spawn_cells.iter().any(|&cell| centre(cell) == (x, y)));
    }
    #[test]
    fn halton_crowd_aware_picks_quieter_candidate() {
        use crate::game::tests::peer;
        let mut w = World::new_seeded(42, arch::archipelago_map());
        let mut slots = Vec::new();
        for i in 0..24u32 {
            let slot = w.alive.len();
            w.add_player(6000 + i, peer(), "crowd");
            slots.push(slot);
        }
        // Peek (without consuming) the next legal Halton candidates,
        // replicating the f32 rounding in `archipelago_spawn_with_mode`.
        let mut cands = Vec::new();
        let mut seq = w.spawn.seq;
        for _ in 0..4096 {
            seq = seq.wrapping_add(1);
            let ux = (halton(seq, 2) + w.spawn.off_x).fract();
            let uy = (halton(seq, 3) + w.spawn.off_y).fract();
            let xf = (ux * arch::WORLD_U) as f32;
            let yf = (uy * arch::WORLD_U) as f32;
            let (x, y) = (xf as f64, yf as f64);
            if legal(&w, x, y) {
                cands.push((x, y));
                if cands.len() == 8 {
                    break;
                }
            }
        }
        assert!(cands.len() >= 2, "need at least 2 legal candidates, got {}", cands.len());
        let first = cands[0];
        // Seed the whole crowd on the first candidate's cell.
        for &s in &slots {
            w.xs[s] = first.0 as f32;
            w.ys[s] = first.1 as f32;
        }
        w.encode_and_grid();
        assert_eq!(w.crowd_near_box(first.0 as f32, first.1 as f32), slots.len() as u32);
        // Clamped box at the corner must not panic or over-count.
        assert!(w.crowd_near_box(0.0, 0.0) <= slots.len() as u32);
        let (x, y) = w.archipelago_spawn_with_mode(SpawnMode::Halton);
        assert!(legal(&w, x, y), "crowd-aware spawn must stay legal");
        assert!(
            w.crowd_near_box(x as f32, y as f32) < w.crowd_near_box(first.0 as f32, first.1 as f32),
            "crowd-aware Halton must pick a quieter candidate than the crowded first one"
        );
    }
    #[test]
    fn uniform_rollback_produces_legal_spawns() {
        let mut w = World::new_seeded(42, arch::archipelago_map());
        for _ in 0..200 {
            let (x, y) = w.archipelago_spawn_with_mode(SpawnMode::Uniform);
            assert!(w.map.allowed_at(x as f32, y as f32, terrain::LAYER_FOOT));
            assert!(arch::nearest_atoll(x, y).1 >= arch::SPAWN_CLEARANCE);
        }
    }
    #[test]
    fn crowd_near_box_chord_exact_without_grid_cells() {
        use crate::game::row_buckets::{aoi_mode, AoiMode};
        use crate::game::tests::peer;
        use crate::game::types::cell_xy;
        let (mut w, mut slots) = (World::new_seeded(42, arch::archipelago_map()), Vec::new());
        w.udp = true;
        for i in 0..24u32 {
            let slot = w.alive.len();
            w.add_player(6000 + i, peer(), "crowd");
            w.xs[slot] = 5000.0 + (i % 6) as f32 * 7.0; w.ys[slot] = 5000.0 + (i / 6) as f32 * 25.0; slots.push(slot);
        }
        w.encode_and_grid_mode(AoiMode::Chord);
        let (cx, cy) = cell_xy(5000.0, 5000.0);
        let (x0, x1, y0, y1) = (cx.saturating_sub(12), (cx + 12).min(GRID - 1), cy.saturating_sub(12), (cy + 12).min(GRID - 1));
        let want = slots.iter().filter(|&&s| { let (sx, sy) = cell_xy(w.xs[s], w.ys[s]); (x0..=x1).contains(&sx) && (y0..=y1).contains(&sy) }).count() as u32;
        w.grid.cells.clear(); // prove Chord path never reads grid.cells
        assert_eq!(w.grid.row_buckets.count_box(x0, x1, y0, y1, &w.grid.px), want);
        if aoi_mode() == AoiMode::Chord { assert_eq!(w.crowd_near_box(5000.0, 5000.0), want); }
    }
}
