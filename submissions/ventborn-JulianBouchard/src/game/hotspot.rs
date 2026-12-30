use super::rng::Rng;
use super::terrain::Terrain;
use std::f64::consts::TAU;

pub const HOTSPOT_TICKS: u32 = 1200;
pub const HOTSPOT_RADIUS: f32 = 200.0;
const JUMP_DISTANCE: f64 = 3000.0;
const MARGIN: f64 = 500.0;
const SPAN: f64 = 9000.0;
const MAX_DRAWS: usize = 1000;

pub struct Hotspot {
    rng: Rng,
    x: f64,
    y: f64,
}

impl Hotspot {
    pub fn new(seed: u64, terrain: &Terrain) -> Hotspot {
        let mut hotspot = Hotspot {
            rng: Rng(seed),
            x: 0.0,
            y: 0.0,
        };
        hotspot.draw_until_allowed(terrain, |rng| {
            (MARGIN + SPAN * rng.fraction(), MARGIN + SPAN * rng.fraction())
        });
        hotspot
    }

    pub fn position(&self) -> (f32, f32) {
        (self.x as f32, self.y as f32)
    }

    pub fn jump(&mut self, terrain: &Terrain) {
        let (x, y) = (self.x, self.y);
        self.draw_until_allowed(terrain, |rng| {
            let angle = TAU * rng.fraction();
            (
                reflect_at_margins(x + angle.cos() * JUMP_DISTANCE),
                reflect_at_margins(y + angle.sin() * JUMP_DISTANCE),
            )
        });
    }

    fn draw_until_allowed(&mut self, terrain: &Terrain, draw: impl Fn(&mut Rng) -> (f64, f64)) {
        for _ in 0..MAX_DRAWS {
            (self.x, self.y) = draw(&mut self.rng);
            if terrain.allows_hotspot(self.x, self.y) {
                return;
            }
        }
        (self.x, self.y) = terrain.nearest_hotspot_cell(self.x, self.y);
    }
}

fn reflect_at_margins(coordinate: f64) -> f64 {
    let along = (coordinate - MARGIN).rem_euclid(2.0 * SPAN);
    MARGIN + if along > SPAN { 2.0 * SPAN - along } else { along }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hotspot_only_lands_where_new_players_can_go() {
        let terrain = Terrain::parse(include_str!("../../data/terrain.txt"));
        let mut hotspot = Hotspot::new(42, &terrain);
        for _ in 0..500 {
            let (x, y) = hotspot.position();
            assert!(terrain.is_open(x, y, 0) && hotspot.x >= 500.0 && hotspot.x <= 9500.0);
            hotspot.jump(&terrain);
        }
    }
}
