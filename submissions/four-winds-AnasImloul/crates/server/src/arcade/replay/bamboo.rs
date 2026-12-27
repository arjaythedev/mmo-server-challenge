use super::{dims, wave, Random, R_BAD_INPUT};

struct Target {
    born: i32,
    duration: f64,
    lane: f64,
    apex: f64,
    drift: f64,
    spin: f64,
    bomb: bool,
    spirit: bool,
}
impl Target {
    fn crosses(&self, event: [i32; 5]) -> bool {
        let [stamp, x, y, bx, by] = event;
        let (ms, w, h) = dims(stamp);
        let age = (ms - self.born) as f64 / self.duration;
        if !(0.0..1.0).contains(&age) {
            return false;
        }
        let (w, h) = (w as f64, h as f64);
        let px = w * (self.lane + self.drift * (age - 0.5));
        let py = h + 22. - (h + 22. - self.apex * h) * 4. * age * (1. - age);
        let (dx, dy) = ((bx - x) as f64, (by - y) as f64);
        let (x, y) = (x as f64, y as f64);
        let k = (((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy)).clamp(0., 1.);
        let (x, y) = (x + dx * k - px, y + dy * k - py);
        if self.bomb {
            return x * x + y * y <= 256.;
        }
        let (s, c) = (self.spin * (age - 0.5)).sin_cos();
        (c * x + s * y).abs() <= 13. && (c * y - s * x).abs() <= 24.
    }
}

pub(super) fn score(mut rng: Random, events: Vec<[i32; 5]>) -> Result<u32, u8> {
    let (mut at, mut n, mut score, mut combo, mut last) = (0, 0, 0i32, 0, -500);
    let mut targets = Vec::new();
    while at < 30000 {
        n += 1;
        let level = wave(at);
        let count = level + 1 + i32::from(n % 3 == 0);
        let bomb = if n > 1 && (level > 1 || n % 2 == 0) { rng.pick(count as usize) as i32 } else { -1 };
        for i in 0..count {
            let lane = 0.08 + 0.84 * (i as f64 + 0.5) / count as f64;
            targets.push(Target {
                born: at + i * 70,
                lane,
                duration: (2330 - level * 235) as f64 + rng.next() * 180.,
                apex: 0.255 + rng.next() * 0.22,
                drift: (0.5 - lane) * 0.44 + (rng.next() - 0.5) * 0.26,
                spin: (rng.next() - 0.5) * 5.,
                bomb: i == bomb,
                spirit: n % 2 == 0 && i == (bomb + 1) % count,
            });
        }
        at += 2020 - level * 240;
    }
    for event in events {
        let [stamp, x, y, bx, by] = event;
        let (ms, w, h) = dims(stamp);
        if x > w || bx > w || y > h || by > h || (x == bx && y == by) {
            return Err(R_BAD_INPUT);
        }
        let total = targets.len();
        targets.retain(|t| {
            if !t.crosses(event) {
                return true;
            }
            if t.bomb {
                score = (score - 300).max(0);
                combo = 0;
            } else {
                combo = if ms - last <= 420 { combo + 1 } else { 1 };
                last = ms;
                score += (if t.spirit { 200 } else { 100 }) * combo.min(5);
            }
            false
        });
        if targets.len() == total {
            return Err(R_BAD_INPUT);
        }
    }
    Ok(score as u32)
}
