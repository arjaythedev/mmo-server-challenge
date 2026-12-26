//! AGI is here, bro config (`data/ceo.json`), the name/chat filter and the opportunity hash.

use serde::Deserialize;
use std::sync::OnceLock;

pub const EMBEDDED_JSON: &str = include_str!("../../../data/ceo.json");
pub const RANKS: usize = 5;

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Rank {
    pub title: String,
    pub min_rp: u32,
    pub stars: u32,
    #[serde(default)]
    pub star_rp: u32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct PitchRewards {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub lp: [[i32; 4]; RANKS],
    pub cash: [[u32; 4]; RANKS],
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct PoachRewards {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub lawsuit_fine_pct: u32,
    pub lawsuit_fine_max: [u32; RANKS],
    pub star_scores: [i32; 3],
    pub lp: [[i32; 4]; RANKS],
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct DuelRewards {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub base: i32,
    pub lp_per_point: i32,
    pub min: i32,
    pub max: i32,
    pub loss_pct: i32,
    /// most a player can bet on one duel, $1K units
    pub max_stake: u64,
    /// Demo Day duel winnings beyond the pot (minted cash) a player can take per window, $1K units
    pub mint_cap: u64,
    /// length of that window in seconds (1 = per second, 60 = per minute, 3600 = per hour)
    pub mint_window_secs: u32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Rewards {
    #[serde(rename = "_comment", default)]
    _c: String,
    /// Demo Day rewards are multiplied by a random whole number in this range, rolled per game
    pub hotspot_mult_min: u32,
    pub hotspot_mult_max: u32,
    pub pitch: PitchRewards,
    pub poach: PoachRewards,
    pub duel: DuelRewards,
    #[serde(rename = "_use_comment", default)]
    _u: String,
    pub use_cash: u64,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Lines {
    #[serde(rename = "_comment", default)]
    _comment: String,
    pub good: Vec<String>,
    pub bad: Vec<String>,
    pub fatal: Vec<String>,
    pub win: String,
    pub cheers: Vec<String>,
    pub gasps: Vec<String>,
    pub banners: Moments,
    pub memes: Moments,
}

/// Text (or a meme id) for each key moment of a pitch; `win` is only used for memes.
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Moments {
    pub seed: String,
    pub series_a: String,
    pub flat: String,
    pub larpgod: String,
    #[serde(default)]
    pub win: String,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Physics {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub rise: u32,
    pub push: u32,
    pub noise_raise: u32,
    pub noise_idle: u32,
    pub control: u32,
    pub control_gain: u32,
    pub damping: u32,
    pub volatility: u32,
    pub larp_gain: u32,
    pub larp_drain: u32,
    pub larp_start: u32,
    pub larp_stars: [u32; 2],
    pub green_start: u32,
    pub green_end: u32,
    pub red_start: u32,
    pub red_end: u32,
}

impl Physics {
    pub fn get(&self) -> crate::games::PitchPhysics {
        let k = |v: u32| v as f64 / 1000.0;
        crate::games::PitchPhysics {
            rise: k(self.rise),
            push: k(self.push),
            noise_raise: k(self.noise_raise),
            noise_idle: k(self.noise_idle),
            control: k(self.control),
            control_gain: k(self.control_gain),
            damping: k(self.damping),
            volatility: k(self.volatility),
            larp_gain: k(self.larp_gain),
            larp_drain: k(self.larp_drain),
            larp_start: k(self.larp_start),
            larp_stars: self.larp_stars.map(|s| s as f64),
            green: [self.green_start as f64, self.green_end as f64],
            red: [self.red_start as f64, self.red_end as f64],
        }
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Pitch {
    pub max_steps: u32,
    pub physics: Physics,
    pub meter_labels: Vec<String>,
    pub lines: Lines,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Poach {
    pub steps: u32,
    /// most people one raid can bring (the rest walk away)
    pub max_hires: u32,
    pub sim: PoachTuning,
}

/// The raid minigame's tuning; whole numbers (permille, ticks) so the browser and the server replay identically.
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct PoachTuning {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub first_spawn: u32,
    pub intern_permille: u32,
    pub dev_permille: u32,
    pub intern_hp: u32,
    pub dev_hp: u32,
    pub intern_ticks: u32,
    pub dev_ticks: u32,
    pub hr_ticks: u32,
    pub speedup_permille: u32,
    pub spawn_min: u32,
    pub spawn_base: u32,
    pub spawn_urgency: u32,
    pub spawn_jitter: u32,
    pub stun_ticks: u32,
}

impl PoachTuning {
    pub fn get(&self) -> crate::games::PoachParams {
        let k = |v: u32| v as f64 / 1000.0;
        crate::games::PoachParams {
            first_spawn: self.first_spawn as i32,
            intern_odds: k(self.intern_permille),
            dev_odds: k(self.intern_permille + self.dev_permille),
            intern_hp: self.intern_hp as u8,
            dev_hp: self.dev_hp as u8,
            intern_ticks: self.intern_ticks as f64,
            dev_ticks: self.dev_ticks as f64,
            hr_ticks: self.hr_ticks as f64,
            speedup: k(self.speedup_permille),
            spawn_min: self.spawn_min as f64,
            spawn_base: self.spawn_base as f64,
            spawn_urgency: self.spawn_urgency as f64,
            spawn_jitter: self.spawn_jitter as f64,
            stun: self.stun_ticks as i32,
        }
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Duel {
    pub words: Vec<String>,
    pub passage_words: usize,
    pub range: f32,
    pub invite_ticks: u32,
    pub countdown_ticks: u32,
    pub timeout_ticks: u32,
    pub max_wpm: u32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Opportunities {
    pub window_ticks: u32,
    pub region: u32,
    pub per_region: u32,
    pub hotspot_extra: u32,
    pub hotspot_spread: u32,
    pub claim_range: f32,
    pub finish_timeout_ticks: u32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Chat {
    pub max_bytes: usize,
    pub cooldown_ticks: u32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Names {
    pub min_chars: usize,
    pub max_bytes: usize,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct FilterCfg {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub banned: Vec<String>,
    pub banned_exact: Vec<String>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Scam {
    #[serde(rename = "_comment", default)]
    _c: String,
    /// whole tokens in existence; the pool holds `pool_tokens` of them
    pub supply: u64,
    /// the pool's starting reserves: cash in $1K units, whole tokens
    pub pool_cash: u64,
    pub pool_tokens: u64,
    pub fee_bps: u32,
    pub max_move_bps: u32,
    /// trade size in cash ($1K units): a buy's cash in, a sell's cash out
    pub min_trade: u64,
    pub max_trade: u64,
    pub cooldown_ticks: u32,
    /// candle timeframes in seconds, shortest first
    pub timeframes: Vec<u32>,
    /// candles kept per timeframe
    pub history: usize,
    /// recent fills kept for the trade tape, and the most sent in one push
    pub fills_kept: usize,
    /// ticks between ticker updates to each player (staggered), at least 20
    pub ticker_ticks: u32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct EnergyCfg {
    #[serde(rename = "_comment", default)]
    _c: String,
    /// defaults for the per-player stats (items will raise them later)
    pub max: u32,
    pub regen_ticks: u32,
    pub pitch_cost: u32,
    pub poach_cost: u32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Board {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub top: usize,
    /// least ticks between one player's board requests
    pub request_gap_ticks: u32,
}

/// What a piece of HQ furniture does while it is placed.
#[derive(Deserialize, Debug, Clone, Copy, Default)]
#[serde(deny_unknown_fields, default)]
pub struct Effects {
    /// desks for staff
    pub seats: u32,
    /// $1K a minute, collected in the HQ tab
    pub income_per_min: u64,
    /// energy an hour, collected in the HQ tab
    pub energy_per_hour: u32,
    pub energy_max: u32,
    /// % faster energy refill
    pub regen_pct: u32,
    /// % more cash from pitches and raids
    pub income_pct: u32,
}

impl Effects {
    pub fn add(&mut self, o: &Effects) {
        self.seats = self.seats.saturating_add(o.seats);
        self.income_per_min = self.income_per_min.saturating_add(o.income_per_min);
        self.energy_per_hour = self.energy_per_hour.saturating_add(o.energy_per_hour);
        self.energy_max = self.energy_max.saturating_add(o.energy_max);
        self.regen_pct = self.regen_pct.saturating_add(o.regen_pct);
        self.income_pct = self.income_pct.saturating_add(o.income_pct);
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct ShopItem {
    pub id: String,
    /// $1K units
    pub price: u64,
    pub min_rank: u8,
    /// how many come with your HQ, per room (= rank title)
    pub free: [u8; RANKS],
    #[serde(default)]
    pub effects: Effects,
    /// false takes it off sale without deleting the row
    #[serde(default = "yes")]
    pub sale: bool,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Consumable {
    pub id: String,
    pub name: String,
    pub price: u64,
    pub min_rank: u8,
    pub energy: u32,
    /// $1K units
    pub cash: u64,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Shop {
    #[serde(rename = "_comment", default)]
    _c: String,
    /// producers stop filling after this long uncollected
    pub accrue_cap_minutes: u32,
    /// the most furniture can add to a pitch's cash, in percent, however many bonus pieces are placed
    pub income_pct_cap: u32,
    /// HQ furniture for sale (ids from the client's hq_catalog.json); the index is the item on the wire
    pub items: Vec<ShopItem>,
    pub consumables: Vec<Consumable>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Tier {
    pub id: String,
    pub name: String,
    /// $1K, each person rolls a whole number in [min, max]
    pub hire_cost: [u64; 2],
    /// $1K a minute, rolled the same way
    pub income_per_min: [u64; 2],
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Staff {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub base_seats: u32,
    /// new hires waiting for a desk
    pub max_pending: u16,
    /// people at desks plus waiting, at most
    pub max_team: u16,
    pub tiers: Vec<Tier>,
    /// per rank title, a weight per tier: the tier of each intern a raid catches
    pub intern_odds: [Vec<u32>; RANKS],
    /// per rank title, a weight per tier: the tier of each dev a raid catches
    pub dev_odds: [Vec<u32>; RANKS],
}

/// Read by the browser only; listed so the server's strict parse accepts it.
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Client {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub day_minutes: u32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Vehicle {
    #[serde(rename = "type")]
    pub kind: String,
    /// "drive" or "fly"
    pub mode: String,
    /// $1K units, per ride
    pub fare: u64,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Rides {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub cooldown_ticks: u32,
    pub drive_layer: u8,
    pub fly_layer: u8,
    pub vehicles: Vec<Vehicle>,
}

impl Rides {
    /// The layer a vehicle's ride unlocks.
    pub fn layer_of(&self, v: &Vehicle) -> u8 {
        if v.mode == "fly" { self.fly_layer } else { self.drive_layer }
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Ceo {
    #[serde(rename = "_comment", default)]
    _c: String,
    pub ranks: Vec<Rank>,
    pub rewards: Rewards,
    pub pitch: Pitch,
    pub poach: Poach,
    pub duel: Duel,
    pub opportunities: Opportunities,
    pub chat: Chat,
    pub names: Names,
    pub filter: FilterCfg,
    pub scam: Scam,
    pub energy: EnergyCfg,
    pub board: Board,
    pub rides: Rides,
    pub shop: Shop,
    pub staff: Staff,
    pub client: Client,
    #[serde(skip)]
    filter_runs: (Vec<Vec<(char, u8)>>, Vec<Vec<(char, u8)>>),
}

impl Ceo {
    pub fn parse(json: &str) -> Result<Ceo, String> {
        let mut c: Ceo = serde_json::from_str(json).map_err(|e| e.to_string())?;
        c.validate()?;
        let runs = |l: &[String]| l.iter().map(|w| runs(&fold(w))).collect();
        c.filter_runs = (runs(&c.filter.banned), runs(&c.filter.banned_exact));
        Ok(c)
    }

    fn validate(&self) -> Result<(), String> {
        let mut err = Vec::new();
        if self.ranks.len() != RANKS {
            err.push(format!("ranks: need {RANKS}, got {}", self.ranks.len()));
        }
        if self.ranks.first().is_some_and(|r| r.min_rp != 0) {
            err.push("ranks[0].min_rp must be 0".into());
        }
        if self.ranks.windows(2).any(|w| w[1].min_rp <= w[0].min_rp) {
            err.push("ranks: min_rp must increase".into());
        }
        if self.ranks.iter().any(|r| r.stars == 0) {
            err.push("ranks: stars must be >= 1".into());
        }
        let l = &self.pitch.lines;
        if l.good.is_empty() || l.bad.is_empty() || l.fatal.is_empty() {
            err.push("pitch.lines: good, bad and fatal need at least one line each".into());
        }
        let ok = |t: &str| !t.is_empty() && t.len() <= 40 && t.bytes().all(|b| (32..127).contains(&b));
        let m = [&l.banners.seed, &l.banners.series_a, &l.banners.flat, &l.banners.larpgod, &l.memes.seed, &l.memes.series_a, &l.memes.flat, &l.memes.larpgod, &l.memes.win];
        if [&l.cheers, &l.gasps].iter().any(|v| v.is_empty() || v.len() > 50 || !v.iter().all(|t| ok(t))) || !ok(&l.win) || !m.iter().all(|t| ok(t)) {
            err.push("pitch.lines: win, cheers, gasps (1-50 each), banners and memes need 1-40 printable ASCII characters".into());
        }
        if self.pitch.max_steps == 0 || self.pitch.max_steps > u16::MAX as u32 || self.poach.steps == 0 || self.poach.steps > u16::MAX as u32 {
            err.push("pitch.max_steps / poach.steps must be 1..65535".into());
        }
        let ph = &self.pitch.physics;
        if ph.rise == 0 || ph.damping == 0 || ph.damping >= 1000 || ph.control == 0 || ph.larp_gain == 0 {
            err.push("pitch.physics: rise, control, larp_gain > 0; damping 1..999".into());
        }
        if ph.larp_stars[0] > ph.larp_stars[1] || ph.larp_stars[1] > 100 {
            err.push("pitch.physics.larp_stars: [2-star %, 3-star %], increasing, at most 100".into());
        }
        if ph.green_end == 0 || ph.green_end > ph.green_start || ph.green_start > 140 || ph.red_start > ph.red_end || ph.red_end + ph.green_start >= 150 {
            err.push("pitch.physics: 0 < green_end <= green_start <= 140, red_start <= red_end, red_end + green_start < 150".into());
        }
        if self.duel.words.is_empty() || self.duel.passage_words == 0 {
            err.push("duel: words and passage_words required".into());
        }
        let text_max = self.duel.passage_words * (self.duel.words.iter().map(|w| w.len()).max().unwrap_or(0) + 1);
        if text_max > 255 {
            err.push(format!("duel: a passage can reach {text_max} bytes (max 255)"));
        }
        let o = &self.opportunities;
        if o.window_ticks == 0 || o.region < 50 || o.per_region == 0 || o.per_region > 15 || o.hotspot_extra > 15 {
            err.push("opportunities: window_ticks > 0, region >= 50, per_region 1..15, hotspot_extra <= 15".into());
        }
        let longest = self.pitch.max_steps.max(self.poach.steps) / 3 + 600;
        if o.finish_timeout_ticks < longest {
            err.push(format!("opportunities.finish_timeout_ticks must be at least {longest} (the longest game in ticks plus 30 s)"));
        }
        if self.chat.max_bytes == 0 || self.chat.max_bytes > 255 || self.names.max_bytes > 255 || self.names.min_chars == 0 {
            err.push("chat.max_bytes 1..255, names.max_bytes <= 255, names.min_chars >= 1".into());
        }
        if self.rewards.poach.star_scores.windows(2).any(|w| w[1] < w[0]) {
            err.push("rewards.poach.star_scores must not decrease".into());
        }
        if self.rewards.duel.min > self.rewards.duel.max || self.rewards.duel.lp_per_point <= 0 {
            err.push("rewards.duel: min <= max, lp_per_point > 0".into());
        }
        let m = &self.scam;
        if m.pool_cash == 0 || m.pool_cash > 1_000_000_000_000 || m.pool_tokens == 0 || m.pool_tokens > m.supply || m.supply > 1_000_000_000_000 {
            err.push("scam: pool_cash 1..1e12, pool_tokens 1..supply, supply <= 1e12".into());
        }
        if m.fee_bps > 1000 || m.max_move_bps == 0 || m.max_move_bps > 5000 {
            err.push("scam: fee_bps <= 1000, max_move_bps 1..5000".into());
        }
        if m.min_trade == 0 || m.min_trade > m.max_trade {
            err.push("scam: 1 <= min_trade <= max_trade".into());
        }
        if m.timeframes.is_empty() || m.timeframes.len() > 8 || m.timeframes[0] < 60 || m.timeframes.windows(2).any(|w| w[1] <= w[0]) {
            err.push("scam.timeframes: 1..8 entries of at least 60 s, increasing".into());
        }
        if m.history == 0 || m.history > 2000 || m.fills_kept == 0 || m.fills_kept > 25 {
            err.push("scam: history 1..2000, fills_kept 1..25".into());
        }
        if m.ticker_ticks < 20 {
            err.push("scam.ticker_ticks must be at least 20 (one ticker a second)".into());
        }
        let e = &self.energy;
        if e.max == 0 || e.max > 10_000 || e.regen_ticks == 0 || e.pitch_cost > e.max || e.poach_cost > e.max {
            err.push("energy: max 1..10000, regen_ticks > 0, costs <= max".into());
        }
        let sh = &self.shop;
        if sh.items.len() > 255 || sh.consumables.len() > 255 || !(1..=1440).contains(&sh.accrue_cap_minutes) || sh.income_pct_cap > 1000 {
            err.push("shop: at most 255 items and 255 consumables, accrue_cap_minutes 1-1440, income_pct_cap 0-1000".into());
        }
        for it in &sh.items {
            let e = &it.effects;
            if it.min_rank as usize >= RANKS || e.income_per_min > 1_000_000 || e.energy_per_hour > 100_000 || e.energy_max > 10_000 || e.regen_pct > 400 || e.income_pct > 200 {
                err.push(format!("shop item {}: min_rank below {RANKS}, income_per_min <= 1e6, energy_per_hour <= 1e5, energy_max <= 1e4, regen_pct <= 400, income_pct <= 200", it.id));
            }
        }
        if sh.consumables.iter().any(|c| c.min_rank as usize >= RANKS || c.energy > 10_000 || c.cash > 1_000_000) {
            err.push("shop consumables: min_rank below 5, energy <= 1e4, cash <= 1e6".into());
        }
        let ps = &self.poach.sim;
        if !(1..=150).contains(&self.poach.max_hires)
            || ps.intern_permille + ps.dev_permille > 1000
            || !(1..=20).contains(&ps.intern_hp) || !(1..=20).contains(&ps.dev_hp)
            || ![ps.first_spawn, ps.intern_ticks, ps.dev_ticks, ps.hr_ticks, ps.spawn_min].iter().all(|v| (1..=1000).contains(v))
            || ps.spawn_base > 1000 || ps.spawn_urgency > 1000 || ps.spawn_jitter > 1000 || ps.speedup_permille > 900 || ps.stun_ticks > 600
        {
            err.push("poach: max_hires 1-150; sim: intern + dev permille <= 1000, hp 1-20, ticks/first_spawn/spawn_min 1-1000, speedup_permille <= 900, stun_ticks <= 600".into());
        }
        let rw = &self.rewards;
        if !(1..=20).contains(&rw.hotspot_mult_min) || !(rw.hotspot_mult_min..=20).contains(&rw.hotspot_mult_max) {
            err.push("rewards: 1 <= hotspot_mult_min <= hotspot_mult_max <= 20".into());
        }
        if rw.duel.max_stake > 1_000_000 || rw.duel.mint_cap > 100_000_000 || !(1..=86_400).contains(&rw.duel.mint_window_secs) {
            err.push("rewards.duel: max_stake <= 1e6, mint_cap <= 1e8, mint_window_secs 1-86400".into());
        }
        let st = &self.staff;
        let tiers = st.tiers.len();
        if !(1..=10).contains(&tiers) || st.base_seats > 1000 || st.max_pending > 150 || !(1..=150).contains(&st.max_team)
            || st.tiers.iter().any(|t| t.hire_cost[0] > t.hire_cost[1] || t.income_per_min[0] > t.income_per_min[1] || t.hire_cost[1] > 1_000_000 || t.income_per_min[1] > 100_000)
            || st.intern_odds.iter().chain(st.dev_odds.iter()).any(|w| w.len() != tiers || w.iter().sum::<u32>() == 0 || w.iter().any(|&x| x > 1_000_000))
        {
            err.push("staff: 1-10 tiers with min <= max (hire_cost <= 1e6, income <= 1e5), max_pending <= 150, max_team 1-150, intern_odds/dev_odds: one row per rank with a weight per tier, each row summing above 0".into());
        }
        if !(1..=240).contains(&self.client.day_minutes) {
            err.push("client.day_minutes: 1-240".into());
        }
        let r = &self.rides;
        if r.cooldown_ticks < 200 || r.vehicles.is_empty() || r.vehicles.len() > 255 {
            err.push("rides: cooldown_ticks >= 200 (one rental per 10 s), 1-255 vehicles".into());
        }
        if [r.drive_layer, r.fly_layer].iter().any(|&l| l == 0 || l > 3) || r.vehicles.iter().any(|v| v.mode != "drive" && v.mode != "fly" || v.fare > 1_000_000) {
            err.push("rides: layers 1-3, vehicle mode drive or fly, fare <= 1e6".into());
        }
        if self.board.top == 0 || self.board.top > 30 || self.board.request_gap_ticks < 20 {
            err.push("board: top 1..30, request_gap_ticks >= 20".into());
        }
        if err.is_empty() { Ok(()) } else { Err(err.join("; ")) }
    }

    pub fn consumables_get(&self, i: u8) -> Option<&Consumable> {
        self.shop.consumables.get(i as usize)
    }

    pub fn rank_of(&self, rp: u32) -> u8 {
        self.ranks.iter().rposition(|r| rp >= r.min_rp).unwrap_or(0) as u8
    }

    pub fn is_clean(&self, text: &str) -> bool {
        words(text).all(|w| !self.word_banned(&runs(&w)))
    }

    /// Replaces each banned word with asterisks; other characters are kept as typed.
    pub fn mask(&self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut word = String::new();
        let flush = |word: &mut String, out: &mut String| {
            if !word.is_empty() {
                if self.word_banned(&runs(&fold(word))) {
                    out.extend(std::iter::repeat('*').take(word.chars().count()));
                } else {
                    out.push_str(word);
                }
                word.clear();
            }
        };
        for ch in text.chars() {
            if is_word_char(ch) {
                word.push(ch);
            } else {
                flush(&mut word, &mut out);
                out.push(ch);
            }
        }
        flush(&mut word, &mut out);
        out
    }

    fn word_banned(&self, w: &[(char, u8)]) -> bool {
        let (any, exact) = &self.filter_runs;
        any.iter().any(|b| contains_runs(w, b)) || exact.iter().any(|b| b.len() == w.len() && contains_runs(w, b))
    }

    /// The HELLO name cleaned up, or None if it can't be used.
    pub fn clean_name(&self, name: &str) -> Option<String> {
        let n = name.trim();
        let ok_chars = n.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
        let ok_len = n.chars().count() >= self.names.min_chars && n.len() <= self.names.max_bytes;
        (ok_chars && ok_len && self.is_clean(n)).then(|| n.to_string())
    }
}

static CEO: OnceLock<Ceo> = OnceLock::new();

/// Loads `path` (or the copy built into the binary when it is missing). Call once at startup.
pub fn init(path: &str) -> Result<&'static Ceo, String> {
    let json = std::fs::read_to_string(path).unwrap_or_else(|_| EMBEDDED_JSON.to_string());
    let c = Ceo::parse(&json).map_err(|e| format!("{path}: {e}"))?;
    Ok(CEO.get_or_init(|| c))
}

pub fn ceo() -> &'static Ceo {
    CEO.get_or_init(|| Ceo::parse(EMBEDDED_JSON).expect("embedded data/ceo.json"))
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '@' | '$')
}

fn fold(w: &str) -> String {
    w.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            '0' => 'o',
            '1' => 'i',
            '3' => 'e',
            '4' | '@' => 'a',
            '5' | '$' => 's',
            '7' => 't',
            c => c,
        })
        .collect()
}

fn words(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !is_word_char(c)).filter(|w| !w.is_empty()).map(fold)
}

fn runs(w: &str) -> Vec<(char, u8)> {
    let mut r: Vec<(char, u8)> = Vec::new();
    for c in w.chars() {
        match r.last_mut() {
            Some((p, n)) if *p == c => *n = n.saturating_add(1),
            _ => r.push((c, 1)),
        }
    }
    r
}

/// `w` contains `b` when consecutive letter runs match and each run of `w` is at least as long.
fn contains_runs(w: &[(char, u8)], b: &[(char, u8)]) -> bool {
    !b.is_empty() && b.len() <= w.len() && w.windows(b.len()).any(|win| win.iter().zip(b).all(|((c, n), (bc, bn))| c == bc && n >= bn))
}

pub fn mix32(mut a: u32) -> u32 {
    a ^= a >> 16;
    a = a.wrapping_mul(0x7feb_352d);
    a ^= a >> 15;
    a = a.wrapping_mul(0x846c_a68b);
    a ^ (a >> 16)
}

pub fn opp_hash(seed: u32, window: u32, region: u32, k: u32) -> u32 {
    mix32(seed ^ mix32(window ^ mix32(region ^ mix32(k))))
}

pub const OPP_PITCH: u8 = 0;
pub const OPP_POACH: u8 = 1;
pub const HOTSPOT_REGION: u32 = 0xFFFF;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Opp {
    pub id: u64,
    pub x: f32,
    pub y: f32,
    pub kind: u8,
}

pub fn opp_id(window: u32, region: u32, k: u32) -> u64 {
    ((window as u64) << 20) | ((region as u64) << 4) | k as u64
}

pub fn split_opp_id(id: u64) -> (u32, u32, u32) {
    ((id >> 20) as u32, ((id >> 4) & 0xFFFF) as u32, (id & 15) as u32)
}

pub const OPP_PROBES: u32 = 8;

/// Opportunity `k` of `region` in `window`; the hotspot region scatters around `hot` (Demo Day clears the
/// buildings there). Elsewhere a spot on a solid (building) cell is re-rolled up to OPP_PROBES times.
/// Integer maths only, so the browser computes the same positions.
pub fn opportunity(o: &Opportunities, seed: u32, window: u32, region: u32, k: u32, hot: (f32, f32), world: u32, solid: impl Fn(f32, f32) -> bool) -> Option<Opp> {
    let base = opp_hash(seed, window, region, k);
    let kind = ((base >> 16) & 1) as u8;
    let (x, y) = if region == HOTSPOT_REGION {
        let h = base;
        if k >= o.hotspot_extra {
            return None;
        }
        let s = o.hotspot_spread;
        let dx = (h % (2 * s + 1)) as i64 - s as i64;
        let dy = ((h >> 8) % (2 * s + 1)) as i64 - s as i64;
        let clamp = |v: i64| v.clamp(20, world as i64 - 20) as f32;
        (clamp(hot.0 as i64 + dx), clamp(hot.1 as i64 + dy))
    } else {
        let per_row = world / o.region;
        if k >= o.per_region || region >= per_row * per_row {
            return None;
        }
        let span = o.region - 40;
        let spot = |h: u32| (((region % per_row) * o.region + 20 + h % span) as f32, ((region / per_row) * o.region + 20 + (h >> 8) % span) as f32);
        (0..OPP_PROBES).map(|i| spot(if i == 0 { base } else { mix32(base ^ i.wrapping_mul(0x9e37_79b9)) })).find(|&(x, y)| !solid(x, y))?
    };
    Some(Opp { id: opp_id(window, region, k), x, y, kind })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_config_is_valid() {
        Ceo::parse(EMBEDDED_JSON).unwrap();
    }

    #[derive(serde::Deserialize)]
    struct Cases {
        blocked: Vec<String>,
        clean: Vec<String>,
        masked: Vec<(String, String)>,
        names_ok: Vec<(String, String)>,
        names_bad: Vec<String>,
    }

    /// Same cases as web/test/rules.mjs, so the server and the browser filter alike.
    #[test]
    fn filter_and_names() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web/test/filter_cases.json");
        let t: Cases = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let c = ceo();
        for s in &t.blocked {
            assert!(!c.is_clean(s), "{s}");
        }
        for s in &t.clean {
            assert!(c.is_clean(s), "{s}");
        }
        for (s, want) in &t.masked {
            assert_eq!(&c.mask(s), want);
        }
        for (s, want) in &t.names_ok {
            assert_eq!(c.clean_name(s).as_ref(), Some(want), "{s}");
        }
        for s in &t.names_bad {
            assert_eq!(c.clean_name(s), None, "{s}");
        }
    }

    #[test]
    fn opp_ids_round_trip() {
        let id = opp_id(123456, 1599, 7);
        assert_eq!(split_opp_id(id), (123456, 1599, 7));
    }
}
