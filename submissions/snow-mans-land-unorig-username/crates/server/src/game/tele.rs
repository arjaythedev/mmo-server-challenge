//! Fixed-size telemetry facts for the `[game]` line (spec 14.9): counters bumped at event sites, nothing
//! allocated per event. The jump and round-end facts wait here for the next 100-tick line.

use crate::game::{Win, TEAMS};

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct RoundEnd {
    pub n: u32,
    pub len: u32,
    pub path: u8,
    pub winner: u32,
    pub team: u8,
    pub topples: u32,
    pub yetis: u8,
    pub vol: u32,
    pub picks: u32,
    pub melts: u32,
}

pub const PATHS: [&str; 4] = ["snowdown", "stocking", "sleigh", "snowday"];

impl RoundEnd {
    /// The one extra line per round end, built in phase 2.
    pub fn line(&self) -> String {
        format!(
            "[round] n={} len={} path={} team={} winner={} topples={}/{} vol={} picks={} melts={}",
            self.n, self.len, PATHS[self.path as usize], self.team, self.winner, self.topples, self.yetis, self.vol, self.picks, self.melts
        )
    }
}

#[derive(Default)]
pub struct Tele {
    pub topples: u32,
    yetis: [u32; 32],
    n_yetis: u8,
    pub vol: u32,
    pub picks: u32,
    pub melts: u32,
    /// The last loaded jump: leader (None for a tie), its share and the runner-up's, in percent of painted ring cells.
    pub ring: Option<(Option<u8>, u8, u8)>,
    refilled: u32,
    /// Ticks from the last refill until the suits ran out.
    pub suits_empty_after: Option<u32>,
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
        (self.refilled, self.suits_empty_after) = (tick, None);
    }

    pub fn suits_out(&mut self, tick: u32) {
        self.suits_empty_after = Some(tick - self.refilled);
    }

    pub fn jump(&mut self, leader: Option<u8>, held: &[u32; TEAMS]) {
        let total: u32 = held.iter().sum();
        let pct = |v: u32| (v * 100).checked_div(total).unwrap_or(0) as u8;
        let mut s = *held;
        s.sort_unstable_by(|a, b| b.cmp(a));
        self.ring = Some((leader, pct(s[0]), pct(s[1])));
    }

    /// Closes the round: the facts leave in `ended` and the per-round counters restart.
    pub fn end_round(&mut self, n: u32, len: u32, w: Option<Win>) {
        let w = w.unwrap_or(Win { team: 0, path: 3, id: 0 });
        self.ended = Some(RoundEnd { n, len, path: w.path, winner: w.id, team: w.team, topples: self.topples, yetis: self.n_yetis, vol: self.vol, picks: self.picks, melts: self.melts });
        *self = Tele { ring: self.ring, refilled: self.refilled, suits_empty_after: self.suits_empty_after, ended: self.ended, ..Tele::default() };
    }

    /// The fields appended to the `[game]` line.
    pub fn fields(&self) -> String {
        let ring = self.ring.map_or("-".into(), |(l, a, b)| format!("{}:{a}%/{b}%", l.map_or("-".into(), |t| t.to_string())));
        let empty = self.suits_empty_after.map_or("-".into(), |t| t.to_string());
        format!(" ring={ring} suits_empty_after={empty} topples={}/{} vol={} picks={} melts={}", self.topples, self.n_yetis, self.vol, self.picks, self.melts)
    }
}
