pub const WORLD_SIZE: f32 = 10_000.0;
pub const STEP_LENGTH: f32 = 5.0;
const CELLS_PER_SIDE: usize = 400;
const CELL_SIZE: usize = 25;
const LAYERS: u8 = 4;

pub struct Terrain {
    open_layers: Vec<u8>,
    switchable_layers: u8,
    hotspot_layers: u8,
}

impl Terrain {
    pub fn parse(text: &str) -> Terrain {
        let hex_digit = |v: &str| u8::from_str_radix(v.trim(), 16).expect("terrain header is one hex digit");
        let mut open_layers = Vec::with_capacity(CELLS_PER_SIDE * CELLS_PER_SIDE);
        let mut switchable_layers = 0xF;
        let mut hotspot_layers = None;
        for line in text.lines().filter(|l| !l.is_empty()) {
            if let Some(value) = line.strip_prefix("free ") {
                switchable_layers = hex_digit(value);
            } else if let Some(value) = line.strip_prefix("hotspot ") {
                hotspot_layers = Some(hex_digit(value));
            } else {
                assert_eq!(line.len(), CELLS_PER_SIDE, "terrain rows are 400 characters");
                open_layers.extend(
                    line.chars()
                        .map(|c| c.to_digit(16).expect("terrain cells are hex digits") as u8),
                );
            }
        }
        assert_eq!(
            open_layers.len(),
            CELLS_PER_SIDE * CELLS_PER_SIDE,
            "terrain has 400 rows"
        );
        Terrain {
            open_layers,
            switchable_layers,
            hotspot_layers: hotspot_layers.unwrap_or(switchable_layers),
        }
    }

    pub fn is_open(&self, x: f32, y: f32, layer: u8) -> bool {
        let cell = |v: f32| (v / CELL_SIZE as f32).floor().clamp(0.0, (CELLS_PER_SIDE - 1) as f32) as usize;
        layer < LAYERS && self.open_layers[cell(y) * CELLS_PER_SIDE + cell(x)] >> layer & 1 == 1
    }

    pub fn can_switch_to(&self, layer: u8) -> bool {
        self.switchable_layers >> layer & 1 == 1
    }

    pub fn step(&self, (x, y): (f32, f32), (dx, dy): (f32, f32), layer: u8) -> (f32, f32) {
        let next_x = (x + dx * STEP_LENGTH).clamp(0.0, WORLD_SIZE);
        let next_y = (y + dy * STEP_LENGTH).clamp(0.0, WORLD_SIZE);
        if self.is_open(next_x, next_y, layer) {
            (next_x, next_y)
        } else if dx != 0.0 && self.is_open(next_x, y, layer) {
            (next_x, y)
        } else if dy != 0.0 && self.is_open(x, next_y, layer) {
            (x, next_y)
        } else {
            (x, y)
        }
    }

    pub fn allows_hotspot(&self, x: f64, y: f64) -> bool {
        let cell = |v: f64| (v / CELL_SIZE as f64).floor().clamp(0.0, (CELLS_PER_SIDE - 1) as f64) as usize;
        self.cell_allows_hotspot(cell(y) * CELLS_PER_SIDE + cell(x))
    }

    pub fn nearest_hotspot_cell(&self, x: f64, y: f64) -> (f64, f64) {
        let distance = |&cell: &usize| {
            let centre = centre_of(cell);
            (centre.0 - x).hypot(centre.1 - y)
        };
        let nearest = (0..CELLS_PER_SIDE * CELLS_PER_SIDE)
            .filter(|&cell| self.cell_allows_hotspot(cell))
            .min_by(|a, b| distance(a).total_cmp(&distance(b)));
        centre_of(nearest.expect("some cell allows the hotspot"))
    }

    fn cell_allows_hotspot(&self, cell: usize) -> bool {
        self.open_layers[cell] & self.hotspot_layers != 0
    }
}

fn centre_of(cell: usize) -> (f64, f64) {
    let centre = |along: usize| (along as f64 + 0.5) * CELL_SIZE as f64;
    (centre(cell % CELLS_PER_SIDE), centre(cell / CELLS_PER_SIDE))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::geometry::normalize;

    fn terrain_with_walls(walls: &[(usize, usize)]) -> Terrain {
        let mut terrain = Terrain {
            open_layers: vec![1; CELLS_PER_SIDE * CELLS_PER_SIDE],
            switchable_layers: 1,
            hotspot_layers: 1,
        };
        for &(column, row) in walls {
            terrain.open_layers[row * CELLS_PER_SIDE + column] = 2;
        }
        terrain
    }

    #[test]
    fn walkers_slide_along_walls_and_stop_in_corners() {
        let step = |walls: &[(usize, usize)], from, towards| terrain_with_walls(walls).step(from, towards, 0);
        let (dx, dy) = normalize(1.0, 1.0);
        assert_eq!(step(&[(4, 4)], (97.0, 110.0), (1.0, 0.0)), (97.0, 110.0));
        assert_eq!(step(&[(4, 4)], (98.0, 98.0), (dx, dy)), (98.0 + dx * 5.0, 98.0));
        assert_eq!(step(&[(4, 4), (4, 3)], (98.0, 98.0), (dx, dy)), (98.0, 98.0 + dy * 5.0));
        assert_eq!(step(&[(4, 4), (4, 3), (3, 4)], (98.0, 98.0), (dx, dy)), (98.0, 98.0));
        assert_eq!(step(&[], (9998.0, 0.0), (1.0, 0.0)), (WORLD_SIZE, 0.0));
    }
}
