use crate::core::core;
use std::collections::VecDeque;
use super::*;

/// Distances (in cell moves) over (cell, layer) states to a set of seed
/// states, by BFS: a move to a 4-neighbour cell on the same layer (both cells
/// allow it) or a layer switch inside a cell allowing both costs 1. `FAR` =
/// unreachable or not allowed. Index = layer * cells + cell.
pub struct Field {
    pub dist: Vec<u16>,
    pub layers: u8,
    pub n: usize,
}

impl Field {
    pub fn build(map: &TerrainMap, seeds: impl IntoIterator<Item = (usize, u8)>) -> Field {
        let n = map.cells.len();
        let l = map.layers as usize;
        let mut dist = vec![FAR; n * l];
        let mut q: VecDeque<(u32, u8)> = VecDeque::with_capacity(4096);
        for (c, layer) in seeds {
            if (layer as usize) < l && map.allowed(c, layer) && dist[layer as usize * n + c] == FAR {
                dist[layer as usize * n + c] = 0;
                q.push_back((c as u32, layer));
            }
        }
        while let Some((c, layer)) = q.pop_front() {
            let c = c as usize;
            let d = dist[layer as usize * n + c];
            let nd = d.saturating_add(1).min(FAR - 1);
            for nb in map.neighbours(c).into_iter().flatten() {
                let i = layer as usize * n + nb;
                if dist[i] == FAR && map.allowed(nb, layer) {
                    dist[i] = nd;
                    q.push_back((nb as u32, layer));
                }
            }
            for l2 in 0..l as u8 {
                let i = l2 as usize * n + c;
                if l2 != layer && dist[i] == FAR && map.allowed(c, l2) {
                    dist[i] = nd;
                    q.push_back((c as u32, l2));
                }
            }
        }
        Field { dist, layers: map.layers, n }
    }

    #[inline]
    pub fn get(&self, cell: usize, layer: u8) -> u16 {
        if layer >= self.layers {
            return FAR;
        }
        self.dist[layer as usize * self.n + cell]
    }

    /// Seeds for a circle: every allowed state whose cell centre is within
    /// `radius` of (x, y). If no cell centre is (a tiny or fully blocked
    /// circle), the nearest non-blocked cell's states.
    pub fn circle_seeds(map: &TerrainMap, x: f32, y: f32, radius: f32) -> Vec<(usize, u8)> {
        let cs = core().terrain.cell as f32;
        let g = map.grid as i64;
        let (c0, r0) = (((x - radius) / cs).floor() as i64, ((y - radius) / cs).floor() as i64);
        let (c1, r1) = (((x + radius) / cs).floor() as i64, ((y + radius) / cs).floor() as i64);
        let mut out = Vec::new();
        for r in r0.max(0)..=r1.min(g - 1) {
            for c in c0.max(0)..=c1.min(g - 1) {
                let i = (r * g + c) as usize;
                let (cx, cy) = map.centre(i);
                if (cx - x).powi(2) + (cy - y).powi(2) <= radius * radius {
                    for l in 0..map.layers {
                        if map.allowed(i, l) {
                            out.push((i, l));
                        }
                    }
                }
            }
        }
        if out.is_empty() {
            let best = (0..map.cells.len()).filter(|&i| map.cells[i] != 0).min_by(|&a, &b| {
                let (ax, ay) = map.centre(a);
                let (bx, by) = map.centre(b);
                ((ax - x).powi(2) + (ay - y).powi(2)).total_cmp(&((bx - x).powi(2) + (by - y).powi(2)))
            });
            if let Some(i) = best {
                for l in 0..map.layers {
                    if map.allowed(i, l) {
                        out.push((i, l));
                    }
                }
            }
        }
        out
    }
}
