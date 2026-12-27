use super::{dims, wave, Random, R_BAD_INPUT};

#[derive(PartialEq)]
enum Kind {
    Gold,
    Ally,
    Board,
}
struct Target {
    slot: usize,
    kind: Kind,
    born: i32,
    expires: i32,
    phase: f64,
}
impl Target {
    fn distance(&self, ms: i32, w: i32, h: i32, x: i32, y: i32) -> i32 {
        let cols = if w > h { 3 } else { 2 };
        let lane = (w - 64) as f64 / cols as f64;
        let height = (h - 104) as f64 / (6 / cols) as f64;
        let age = (ms - self.born) as f64;
        let row = self.slot / cols;
        let angle = self.phase + age * (0.0016 + wave(self.born) as f64 * 0.0006);
        let px = 32. + lane * ((self.slot % cols) as f64 + 0.5) + angle.sin() * lane * 0.22;
        let rise = if self.kind == Kind::Gold && row == 0 { 9. * angle.sin().powi(2) } else { 0. };
        let py = 55. + height * (row as f64 + 0.5) + (angle * 1.4).sin() * 5. + (1. - age / 160.).max(0.).powi(2) * 22.
            - rise;
        (px.round() as i32 - x).pow(2) + (py.round() as i32 - y).pow(2)
    }
}

pub(super) fn score(mut rng: Random, events: Vec<[i32; 5]>) -> Result<u32, u8> {
    let mut next = [0, 780, 300, 1000, 100, 550];
    let mut targets: Vec<Target> = Vec::new();
    let (mut spawned, mut last, mut combo, mut score) = (0, -145, 0, 0i32);
    for [stamp, x, y, ..] in events {
        let (ms, w, h) = dims(stamp);
        if ms - last < 145 || x > w || y > h {
            return Err(R_BAD_INPUT);
        }
        last = ms;
        loop {
            let at = targets.iter().map(|t| t.expires).chain(next.iter().copied()).min().unwrap();
            if at > ms {
                break;
            }
            targets.retain(|t| {
                if t.expires > at {
                    return true;
                }
                if t.kind != Kind::Ally {
                    combo = 0;
                }
                next[t.slot] = at + 320;
                false
            });
            for (slot, due) in next.iter_mut().enumerate() {
                if *due != at {
                    continue;
                }
                spawned += 1;
                let kind = if spawned % 6 == 0 && !targets.iter().any(|t| t.kind == Kind::Ally) {
                    Kind::Ally
                } else if spawned % 4 == 0 {
                    Kind::Gold
                } else {
                    Kind::Board
                };
                let life = if kind == Kind::Gold { 2400 } else { 3600 };
                targets.push(Target {
                    slot,
                    kind,
                    born: at,
                    expires: at + life - 480 * (wave(at) - 1),
                    phase: rng.next() * std::f64::consts::TAU,
                });
                *due = i32::MAX;
            }
        }
        let Some(i) = targets.iter().position(|t| t.distance(ms, w, h, x, y) <= 576) else {
            combo = 0;
            continue;
        };
        let t = targets.remove(i);
        next[t.slot] = ms + 1100 - 165 * wave(ms) + rng.pick(450) as i32;
        if t.kind == Kind::Ally {
            combo = 0;
            score = (score - 250).max(0);
            continue;
        }
        combo += 1;
        let points = if t.distance(ms, w, h, x, y) <= 64 { 150 } else { 75 };
        score += points * (if t.kind == Kind::Gold { 2 } else { 1 }) * (1 + combo / 4).min(5);
    }
    Ok(score as u32)
}
