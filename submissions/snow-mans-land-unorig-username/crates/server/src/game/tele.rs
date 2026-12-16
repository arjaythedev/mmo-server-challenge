//! Fixed-size telemetry facts for the `[game]` line (spec 14.9): counters bumped at event sites, nothing
//! allocated per event. The jump and round-end facts wait here for the next 100-tick line.

use crate::game::{Win, TEAMS};

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct RoundEnd {
    pub n: u32,
    pub len: u32,
    pub path: u8,
    pub winner: u32,
    /// 255 when nobody won (a Snow Day tie).
    pub team: u8,
    pub stocking: [u32; TEAMS],
    pub target: u32,
    pub topples: u32,
    pub yetis: u8,
    pub vol: [u32; TEAMS],
    pub picks: u32,
    pub melts: u32,
    /// Ticks from each refill to the suits running out, in order; the first 5 cycles.
    pub cycles: [u32; 5],
    pub n_cycles: u8,
    /// The round tick the shared Blizzard filled, if it did.
    pub blizzard: Option<u32>,
}

pub const PATHS: [&str; 4] = ["snowdown", "stocking", "sleigh", "snowday"];

impl RoundEnd {
    /// The one extra line per round end, built in phase 2.
    pub fn line(&self) -> String {
        let list = |a: &[u32]| a.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(",");
        let team = if self.team == 255 { "-".into() } else { self.team.to_string() };
        let cycles = if self.n_cycles == 0 { "-".into() } else { list(&self.cycles[..self.n_cycles as usize]) };
        format!(
            "[round] n={} len={} path={} team={team} winner={} stocking={} target={} topples={}/{} vol={} picks={} melts={} suits_out={cycles} blizzard={}",
            self.n, self.len, PATHS[self.path as usize], self.winner, list(&self.stocking), self.target, self.topples, self.yetis, list(&self.vol), self.picks, self.melts, self.blizzard.map_or("-".into(), |t| t.to_string())
        )
    }
}

#[derive(Default)]
pub struct Tele {
    pub topples: u32,
    yetis: [u32; 32],
    n_yetis: u8,
    pub vol: [u32; TEAMS],
    pub picks: u32,
    pub melts: u32,
    /// Conscript crowns handed on for straying from the ring.
    pub recrown: u32,
    cycles: [u32; 5],
    n_cycles: u8,
    /// The last loaded jump: leader (None for a tie), its share and the runner-up's, in percent of painted ring cells.
    pub ring: Option<(Option<u8>, u8, u8)>,
    refilled: u32,
    /// Ticks from a refill until the suits ran out, kept until the next stamp.
    pub suits_empty_after: Option<u32>,
    /// The round tick the shared Blizzard filled this round.
    pub blizzard: Option<u32>,
    /// The last round end, until phase 2 prints it.
    pub ended: Option<RoundEnd>,
}

impl Tele {
    /// A topple by Yeti `id`; the distinct count saturates at 32.
    pub fn topple(&mut self, id: u32) {
        self.topples += 1;
        if (self.n_yetis as usize) < 32 && !self.yetis[..self.n_yetis as usize].contains(&id) {
            self.yetis[self.n_yetis as usize] = id;
            self.n_yetis += 1;
        }
    }

    pub fn refill(&mut self, tick: u32) {
        self.refilled = tick;
    }

    pub fn suits_out(&mut self, tick: u32) {
        let d = tick - self.refilled;
        self.suits_empty_after = Some(d);
        if (self.n_cycles as usize) < 5 {
            self.cycles[self.n_cycles as usize] = d;
            self.n_cycles += 1;
        }
    }

    pub fn jump(&mut self, leader: Option<u8>, held: &[u32; TEAMS]) {
        let total: u32 = held.iter().sum();
        let pct = |v: u32| (v * 100).checked_div(total).unwrap_or(0) as u8;
        let mut s = *held;
        s.sort_unstable_by(|a, b| b.cmp(a));
        self.ring = Some((leader, pct(s[0]), pct(s[1])));
    }

    /// Closes the round: the facts leave in `ended` and the per-round counters restart.
    pub fn end_round(&mut self, n: u32, len: u32, w: Option<Win>, stocking: [u32; TEAMS], target: u32) {
        let w = w.unwrap_or(Win { team: 255, path: 3, id: 0 });
        self.ended = Some(RoundEnd { n, len, path: w.path, winner: w.id, team: w.team, stocking, target, topples: self.topples, yetis: self.n_yetis, vol: self.vol, picks: self.picks, melts: self.melts, cycles: self.cycles, n_cycles: self.n_cycles, blizzard: self.blizzard });
        *self = Tele { ring: self.ring, refilled: self.refilled, suits_empty_after: self.suits_empty_after, ended: self.ended, ..Tele::default() };
    }

    /// The fields appended to the `[game]` line.
    pub fn fields(&self) -> String {
        let ring = self.ring.map_or("-".into(), |(l, a, b)| format!("{}:{a}%/{b}%", l.map_or("-".into(), |t| t.to_string())));
        let empty = self.suits_empty_after.map_or("-".into(), |t| t.to_string());
        format!(" ring={ring} suits_out_last={empty} topples={}/{} vol={} picks={} melts={} recrown={}", self.topples, self.n_yetis, self.vol.map(|v| v.to_string()).join(","), self.picks, self.melts, self.recrown)
    }
}
