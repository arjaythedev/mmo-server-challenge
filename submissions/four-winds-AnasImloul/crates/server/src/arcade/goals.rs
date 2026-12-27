use tide::proto::Put;

// C and B cutoffs in wire game order.
const SCORES: [(u16, u16); 5] = [(5000, 10000), (3000, 8000), (2000, 5500), (3500, 7000), (2500, 5500)];
const REWARD_TENS: [u8; 4] = [10, 20, 50, 75];

#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct Goals {
    day: u32,
    daily: bool,
    featured: bool,
    games: u8,
    runs: u8,
}

impl Goals {
    fn complete(&self) -> [bool; 4] {
        [self.daily, self.featured, self.games.count_ones() >= 3, self.runs >= 5]
    }

    pub fn update(&mut self, day: u32, game: u8, score: u32, body: &mut Vec<u8>) -> u32 {
        if day > self.day {
            if (day + 3) / 7 != (self.day + 3) / 7 {
                self.games = 0;
                self.runs = 0;
            }
            self.daily = false;
            self.featured = false;
            self.day = day;
        }
        let featured = (self.day % 5) as u8;
        let (c, b) = SCORES[game as usize];
        let before = self.complete();
        if score >= c as u32 {
            self.daily = true;
            self.games |= 1 << game;
        }
        if score >= b as u32 {
            self.featured |= game == featured;
            self.runs = (self.runs + 1).min(5);
        }
        let mut earned = 0;
        body.u8(featured).u16(c).u16(b).u8(self.games).u8(self.runs);
        for (i, done) in self.complete().into_iter().enumerate() {
            if done && !before[i] {
                earned += u32::from(REWARD_TENS[i]) * 10;
            }
            body.u8(done as u8).u8(REWARD_TENS[i]);
        }
        body.u16(earned as u16);
        earned
    }
}
