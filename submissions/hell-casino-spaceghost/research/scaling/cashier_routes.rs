// Compare fully walkable exchange maps with the unmodified referee nav.rs beside this file.
#[allow(dead_code)]
mod nav;

use nav::{Nav, Step};
use tide::core::{step_terrain, unit_dir, HotspotPath};
use tide::map::{Field, TerrainMap};
use tide::rng::SplitMix64;

const CHASERS: usize = 256;
type Position = (f32, f32);

fn offset(rng: &mut SplitMix64) -> Position {
    let angle = rng.f64() as f32 * std::f32::consts::TAU;
    let radius = rng.f64().sqrt() as f32 * 300.0;
    (angle.cos() * radius, angle.sin() * radius)
}

struct Chaser {
    at: Position,
    dir: Position,
    waypoint: Option<Position>,
    destination: Position,
    inside: bool,
    done: bool,
}

impl Chaser {
    fn step(&mut self, nav: &Nav, field: &Field) {
        if self.done {
            return;
        }
        let (x, y) = self.at;
        if !self.inside
            && self
                .waypoint
                .is_none_or(|(gx, gy)| (gx - x).powi(2) + (gy - y).powi(2) < 36.0)
        {
            self.waypoint = Some(match nav.plan(field, x, y, 0, 0) {
                Step::Arrived => {
                    self.inside = true;
                    self.destination
                }
                Step::Goto(gx, gy) => (gx, gy),
                _ => panic!("unreachable cashier on foot"),
            });
        }
        let (gx, gy) = self.waypoint.unwrap();
        let (dx, dy) = (gx - x, gy - y);
        if self.inside && dx * dx + dy * dy < 36.0 {
            self.done = true;
            return;
        }
        let dir = unit_dir(dx, dy);
        if (dir.0 - self.dir.0).abs() > 0.03
            || (dir.1 - self.dir.1).abs() > 0.03
            || self.dir == (0.0, 0.0)
        {
            self.dir = unit_dir(dir.0, dir.1);
        }
        self.at = step_terrain(&nav.map, x, y, self.dir.0, self.dir.1, 0);
    }
}

#[derive(Default)]
struct Leg {
    near: u64,
    far: u64,
    peak: u64,
    arrivals: usize,
}

fn simulate(nav: &Nav, start: Position, end: Position, seed: u64) -> Leg {
    let field = Field::build(&nav.map, Field::circle_seeds(&nav.map, end.0, end.1, 200.0));
    let mut rng = SplitMix64(seed);
    let mut crowd: Vec<_> = (0..CHASERS)
        .map(|_| {
            let a = offset(&mut rng);
            let b = offset(&mut rng);
            Chaser {
                at: (start.0 + a.0, start.1 + a.1),
                dir: (0.0, 0.0),
                waypoint: None,
                destination: (end.0 + b.0, end.1 + b.1),
                inside: false,
                done: false,
            }
        })
        .collect();
    let mut leg = Leg::default();
    for tick in 1..=1200 {
        for chaser in &mut crowd {
            chaser.step(nav, &field);
        }
        if tick % 20 != 0 {
            continue;
        }
        let (mut near, mut far) = (0, 0);
        for (i, a) in crowd.iter().enumerate() {
            for b in &crowd[..i] {
                let d2 = (a.at.0 - b.at.0).powi(2) + (a.at.1 - b.at.1).powi(2);
                if d2 <= 2500.0 {
                    near += 1;
                } else if d2 <= 22500.0 {
                    far += 1;
                }
            }
        }
        leg.near += near;
        leg.far += far;
        leg.peak = leg.peak.max(4 * near + far);
        if tick == 1180 {
            leg.arrivals = crowd
                .iter()
                .filter(|p| (p.at.0 - end.0).powi(2) + (p.at.1 - end.1).powi(2) <= 90000.0)
                .count();
        }
    }
    leg
}

fn main() {
    let mut args = std::env::args().skip(1);
    let cases: usize = args.next().expect("number of seeds").parse().unwrap();
    let jumps: usize = args.next().expect("jumps per seed").parse().unwrap();
    let mut seeds = SplitMix64(args.next().expect("seed stream").parse().unwrap());
    let maps: Vec<_> = args
        .map(|file| {
            let map = TerrainMap::load(&file).unwrap();
            map.validate().unwrap();
            assert!(
                map.cells.iter().all(|cell| cell & 1 != 0),
                "model requires an open ground layer"
            );
            (file, map)
        })
        .collect();
    assert!(!maps.is_empty(), "supply at least one terrain file");
    // No layer switch can shorten a route when every cell is open on foot.
    let nav = Nav::new(TerrainMap::open(), 1, 1);
    println!("map,seed,jump,near,far,peak_weight,arrived,sampled");
    for i in 0..cases {
        let seed = seeds.next_u64();
        for (name, map) in &maps {
            let mut path = HotspotPath::new(seed, map);
            for jump in 0..jumps {
                let start = (path.x as f32, path.y as f32);
                path.advance(map);
                let leg = simulate(
                    &nav,
                    start,
                    (path.x as f32, path.y as f32),
                    1234 + (i * jumps + jump) as u64,
                );
                println!(
                    "{name},{seed},{jump},{},{},{},{},{CHASERS}",
                    leg.near, leg.far, leg.peak, leg.arrivals
                );
            }
        }
    }
}
