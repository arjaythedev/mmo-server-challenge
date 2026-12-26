use crate::core::core;
use super::*;

impl TerrainMap {
    /// Parse the text format. Accepts `\n` or `\r\n` and a trailing newline.
    pub fn parse(text: &str) -> Result<Self, String> {
        let g = core().terrain.grid;
        let lines: Vec<&str> = text.lines().map(|l| l.trim_end_matches('\r')).collect();
        let mut lines: Vec<&str> = match lines.iter().rposition(|l| !l.is_empty()) {
            Some(last) => lines[..=last].to_vec(),
            None => Vec::new(),
        };
        let (mut free, mut hot) = (0xFu8, None);
        while let Some(l) = lines.first().copied() {
            let mut it = l.split_whitespace();
            let (Some(key @ ("free" | "hotspot")), Some(v), None) = (it.next(), it.next(), it.next()) else { break };
            let Some(m) = u8::from_str_radix(v, 16).ok().filter(|&m| m > 0 && m <= 0xF) else {
                return Err(format!("header line {l:?}: expected `{key} <one hex digit 1-F>`"));
            };
            if key == "free" {
                free = m;
            } else {
                hot = Some(m);
            }
            lines.remove(0);
        }
        if lines.len() != g {
            return Err(format!("expected {g} lines, found {}", lines.len()));
        }
        let mut cells = Vec::with_capacity(g * g);
        for (r, l) in lines.iter().enumerate() {
            if l.len() != g {
                return Err(format!("line {} has {} characters, expected {g}", r + 1, l.len()));
            }
            for (c, ch) in l.chars().enumerate() {
                let Some(d) = ch.to_digit(16) else {
                    return Err(format!("line {} column {}: '{ch}' is not a hex digit", r + 1, c + 1));
                };
                cells.push(d as u8);
            }
        }
        let mut m = Self::from_cells(cells);
        m.free = free;
        m.hot = hot.unwrap_or(free);
        Ok(m)
    }

    pub fn from_cells(cells: Vec<u8>) -> Self {
        let g = core().terrain.grid;
        assert_eq!(cells.len(), g * g);
        let all = cells.iter().fold(0u8, |a, &c| a | c);
        let layers = (8 - all.leading_zeros() as u8).max(1);
        let open = cells.iter().all(|&c| c == 1);
        TerrainMap { cells, grid: g, layers, open, free: 0xF, hot: 0xF }
    }
    /// The fallback when HOTSPOT_TRIES draws all missed (docs/CORE.md -> The
    /// hotspot path): the point itself if its cell allows a hotspot layer,
    /// otherwise the centre of the nearest such cell (straight-line distance
    /// from the point, f64; ties go to the lower cell index, r * 400 + c).
    pub fn snap_hotspot(&self, x: f64, y: f64) -> (f64, f64) {
        let cs = core().terrain.cell;
        let g = self.grid as i64;
        let cl = |v: f64| ((v / cs).floor() as i64).clamp(0, g - 1);
        let (c0, r0) = (cl(x), cl(y));
        if self.is_hot((r0 * g + c0) as usize) {
            return (x, y);
        }
        let mut best: Option<(f64, usize)> = None;
        for ring in 1..g {
            // every cell of this ring is at least (ring - 0.5) cells from the point
            if let Some((d, _)) = best {
                if (ring as f64 - 0.5) * cs > d {
                    break;
                }
            }
            for r in (r0 - ring).max(0)..=(r0 + ring).min(g - 1) {
                for c in (c0 - ring).max(0)..=(c0 + ring).min(g - 1) {
                    if (r - r0).abs() != ring && (c - c0).abs() != ring {
                        continue;
                    }
                    let i = (r * g + c) as usize;
                    if !self.is_hot(i) {
                        continue;
                    }
                    let (cx, cy) = ((c as f64 + 0.5) * cs, (r as f64 + 0.5) * cs);
                    let d = ((cx - x).powi(2) + (cy - y).powi(2)).sqrt();
                    if best.is_none_or(|(bd, bi)| d < bd || (d == bd && i < bi)) {
                        best = Some((d, i));
                    }
                }
            }
        }
        match best {
            Some((_, i)) => (((i as i64 % g) as f64 + 0.5) * cs, ((i as i64 / g) as f64 + 0.5) * cs),
            None => (x, y),
        }
    }

    pub fn load(path: &str) -> Result<Self, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
        Self::parse(&text).map_err(|e| format!("{path}: {e}"))
    }

    pub fn to_text(&self) -> String {
        let mut s = String::with_capacity(self.cells.len() + self.grid + 32);
        if self.free != 0xF {
            s.push_str(&format!("free {:X}\n", self.free));
        }
        if self.hot != self.free {
            s.push_str(&format!("hotspot {:X}\n", self.hot));
        }
        for row in self.cells.chunks(self.grid) {
            for &d in row {
                s.push(char::from_digit(d as u32, 16).unwrap().to_ascii_uppercase());
            }
            s.push('\n');
        }
        s
    }
}
