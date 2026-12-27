use crate::game::R_BAD_INPUT;

const PATTERNS: [&[u8; 8]; 6] = [b"L.R.L.R.", b"L.L.R.R.", b"L.R.LR.R", b"R.L.RL.L", b"LRL.RLR.", b"L.RRLR.L"];
const BARS: [usize; 15] = [0, 1, 0, 1, 0, 2, 3, 2, 3, 2, 4, 5, 4, 5, 4];

pub fn score(seed: u16, hits: &[u8]) -> Result<u32, u8> {
    let mut notes = Vec::with_capacity(80);
    for (bar, pattern) in BARS.into_iter().enumerate() {
        for (i, &symbol) in PATTERNS[pattern].iter().enumerate() {
            let at = (bar * 2000 + i * 250) as u16;
            if symbol != b'.' && (1000..=29500).contains(&at) {
                notes.push((at, u16::from(symbol == b'R') ^ ((seed >> bar) & 1)));
            }
        }
    }

    let (mut score, mut chain, mut last) = (0u32, 0u32, 0);
    let mut first = 0;
    for pair in hits.chunks_exact(2) {
        let input = u16::from_le_bytes([pair[0], pair[1]]);
        let (ms, lane) = (input >> 1, input & 1);
        if ms < last || ms >= 30000 {
            return Err(R_BAD_INPUT);
        }
        last = ms;
        while first < notes.len() && notes[first].0 + 150 < ms {
            chain = 0;
            first += 1;
        }
        let mut window = notes[first..].iter().take_while(|n| n.0 <= ms + 150);
        if let Some(i) = window.position(|n| n.1 == lane) {
            let (at, _) = notes.remove(first + i);
            score += if ms.abs_diff(at) <= 70 { 200 } else { 100 };
            score += chain.min(10) * 10;
            chain += 1;
        } else {
            chain = 0;
            score = score.saturating_sub(100);
        }
    }
    Ok(score)
}
