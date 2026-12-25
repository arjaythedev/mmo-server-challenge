use crate::game::R_BAD_INPUT;

mod bamboo;
mod shuriken;

pub(super) fn score(game: u8, seed: u32, hits: &[u8]) -> Result<u32, u8> {
    let size = [2, 6, 10, 4, 2][game as usize];
    if hits.len() % size != 0 || hits.len() > 1280 {
        return Err(R_BAD_INPUT);
    }
    if game == 0 {
        if hits.len() > 1024 {
            return Err(R_BAD_INPUT);
        }
        return super::drums::score(seed as u16, hits);
    }
    let mut last = 0;
    let mut events = Vec::with_capacity(hits.len() / size);
    for chunk in hits.chunks_exact(size) {
        let mut words = [0; 5];
        for (i, pair) in chunk.chunks_exact(2).enumerate() {
            words[i] = u16::from_le_bytes([pair[0], pair[1]]) as i32;
        }
        let ms = words[0] & 32767;
        if ms < last || ms >= 30000 || (game > 2 && words[0] != ms) {
            return Err(R_BAD_INPUT);
        }
        last = ms;
        events.push(words);
    }
    let rng = Random(seed);
    match game {
        1 => shuriken::score(rng, events),
        2 => bamboo::score(rng, events),
        3 => koi(rng, events),
        4 => leap(rng, events),
        _ => Err(R_BAD_INPUT),
    }
}

struct Random(u32);
impl Random {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0 as f64 / 4294967296.0
    }
    fn pick(&mut self, n: usize) -> usize {
        (self.next() * n as f64) as usize
    }
}

fn wave(t: i32) -> i32 {
    1 + t / 10000
}
fn dims(t: i32) -> (i32, i32, i32) {
    if t >= 32768 {
        (t - 32768, 300, 400)
    } else {
        (t, 480, 270)
    }
}

fn koi(mut rng: Random, events: Vec<[i32; 5]>) -> Result<u32, u8> {
    if events.iter().any(|e| e[1] > 4) {
        return Err(R_BAD_INPUT);
    }
    let mut inputs = events.into_iter().peekable();
    let (mut pos, mut target, mut last) = (220i32, 220i32, 0);
    let (mut score, mut chain, mut pearl, mut at, mut row) = (0i32, 0, 2i32, 1500, 0);
    while at < 29750 {
        let level = wave(at);
        let lanes: Vec<_> = (0..5).filter(|&i| i != pearl && (i - pearl).abs() <= level.min(2)).collect();
        pearl = lanes[rng.pick(lanes.len())];
        let mut free: Vec<_> = (0..5).filter(|&i| i != pearl).collect();
        for _ in 0..level {
            free.remove(rng.pick(free.len()));
        }
        while inputs.peek().is_some_and(|e| e[0] < at) {
            let [ms, lane, ..] = inputs.next().unwrap();
            let step = ms - last;
            pos += (target - pos).clamp(-step, step);
            target = lane * 110;
            last = ms;
        }
        pos += (target - pos).clamp(last - at, at - last);
        last = at;
        let lane = (pos + 55) / 110;
        if lane == pearl {
            score += (if row % 5 == 4 { 300 } else { 100 }) * (1 + chain / 3).min(5);
            chain += 1;
        } else {
            chain = 0;
            if !free.contains(&lane) {
                score = (score - 250).max(0);
            }
        }
        row += 1;
        at += [850, 680, 510][level as usize - 1];
    }
    Ok(score as u32)
}

fn leap(mut rng: Random, events: Vec<[i32; 5]>) -> Result<u32, u8> {
    let mut inputs = events.into_iter().peekable();
    let (mut height, mut velocity, mut jumps, mut chain, mut score) = (0i32, 0, 0, 0, 0i32);
    let (mut at, mut gap, mut taken, mut fallen) = (1500, 0, false, false);
    let mut end = at + 390 + rng.pick(90) as i32;
    for t in 0..30000 {
        let high = gap % 3 == 2;
        let over = at < 29100 && t >= at && t < end;
        height += velocity - 9;
        velocity -= 18;
        if over && !fallen {
            if !taken
                && (2 * t - at - end).abs() < 140
                && (height - if high { 1980000 } else { 1200000 }).abs() <= 420000
            {
                score += if high { 400 } else { 200 };
                taken = true;
            }
            if height < -120000 {
                fallen = true;
                chain = 0;
                score = (score - 250).max(0);
            }
        }
        if at < 29100 && t >= end {
            if !fallen {
                chain += 1;
                score += chain.min(5) * 75;
            }
            taken = false;
            fallen = false;
            gap += 1;
            at += [1500, 1300, 1150][wave(at) as usize - 1];
            end = at + if gap % 3 == 2 { 710 } else { 390 } + rng.pick(90) as i32;
        }
        if !over && height <= 0 {
            height = 0;
            velocity = 0;
            jumps = 0;
        }
        while inputs.peek().is_some_and(|e| e[0] == t) {
            if fallen || jumps >= 2 {
                return Err(R_BAD_INPUT);
            }
            velocity = if jumps == 0 { 6800 } else { 5200 };
            jumps += 1;
            inputs.next();
        }
    }
    Ok(score as u32)
}
