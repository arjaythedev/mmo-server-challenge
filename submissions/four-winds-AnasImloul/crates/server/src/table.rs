//! The game's table, data/fourwinds.json: compiled in, and read again from FOURWINDS_TABLE at startup when that is set.

use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Deserialize)]
pub struct Clan {
    pub id: u8,
    pub beats: u8,
}

#[derive(Deserialize)]
pub struct Shuriken {
    pub damage: u8,
    pub per_volley: u8,
    pub spread_deg: f32,
    pub speed: f32,
    pub range: f32,
    pub cooldown: u32,
    pub hit_radius: f32,
}

#[derive(Deserialize)]
pub struct Jutsu {
    pub damage: f32,
    pub radius: f32,
    pub reach: f32,
    pub cooldown: u32,
    pub delay: u32,
    pub prey_mult: f32,
    pub hunter_mult: f32,
}

#[derive(Deserialize)]
pub struct FireTrail {
    pub damage_per_sec: f32,
    pub length: f32,
    pub width: f32,
    pub ticks: u32,
    pub cooldown: u32,
}

#[derive(Deserialize)]
pub struct HealingRain {
    pub heal_per_sec: f32,
    pub radius: f32,
    pub ticks: u32,
    pub cooldown: u32,
}

#[derive(Deserialize)]
pub struct RootingGrove {
    pub radius: f32,
    pub ticks: u32,
    pub cooldown: u32,
}

#[derive(Deserialize)]
pub struct ChainLightning {
    pub damage: f32,
    pub jumps: u8,
    pub jump_range: f32,
    pub reach: f32,
    pub cooldown: u32,
}

#[derive(Deserialize)]
pub struct Second {
    pub fire_trail: FireTrail,
    pub healing_rain: HealingRain,
    pub rooting_grove: RootingGrove,
    pub chain_lightning: ChainLightning,
}

#[derive(Deserialize)]
pub struct Smoke {
    pub hidden_ticks: u32,
    pub cooldown: u32,
}

#[derive(Deserialize)]
pub struct Tool {
    pub id: u8,
    pub price: u32,
    #[serde(default)]
    pub damage: f32,
    #[serde(default)]
    pub damage_per_sec: f32,
    #[serde(default)]
    pub radius: f32,
    #[serde(default)]
    pub reach: f32,
    #[serde(default)]
    pub fuse: u32,
    #[serde(default)]
    pub ticks: u32,
    #[serde(default)]
    pub speed: f32,
    #[serde(default)]
    pub range: f32,
}

#[derive(Deserialize)]
pub struct Bounty {
    pub streak: u16,
    pub base: u32,
    pub per_ko: u32,
}

impl Bounty {
    pub fn value(&self, streak: u16) -> u32 {
        streak.checked_sub(self.streak).map_or(0, |n| self.base + self.per_ko * n as u32)
    }
}

#[derive(Deserialize)]
pub struct Combat {
    pub hp: u8,
    pub regen_per_sec: u8,
    pub regen_after: u32,
    pub spirit_ticks: u32,
    pub shuriken: Shuriken,
    pub jutsu: Jutsu,
    pub second: Second,
    pub smoke: Smoke,
    pub tools: Vec<Tool>,
    pub tool_cooldown: u32,
    pub food_cooldown: u32,
    pub max_tools: u8,
    pub bounty: Bounty,
    pub ko_merit: u32,
    pub ko_ryo: u32,
}

#[derive(Deserialize)]
pub struct Shrine {
    pub sample_every: u32,
    pub meter_every: u32,
    pub meter_reach: f32,
    pub win_scrolls: u16,
    pub win_ryo: u32,
    pub win_merit: u32,
    pub join_ryo: u32,
    pub regions: usize,
}

#[derive(Deserialize)]
pub struct Fortune {
    pub names: Vec<String>,
    pub token_from: usize,
}

#[derive(Deserialize)]
pub struct Outfit {
    pub id: u8,
    pub price: u32,
    #[serde(default)]
    pub clan: Option<u8>,
}

#[derive(Deserialize)]
pub struct Pet {
    pub id: u8,
    pub price: u32,
}

#[derive(Deserialize)]
pub struct Food {
    pub id: u8,
    pub price: u32,
    #[serde(default)]
    pub heal: u8,
    #[serde(default)]
    pub haste_ticks: u32,
    #[serde(default)]
    pub haste: f32,
    #[serde(default)]
    pub ryo_max: u32,
    #[serde(default)]
    pub regen_ticks: u32,
    #[serde(default)]
    pub regen_per_sec: u8,
}

#[derive(Deserialize)]
pub struct Scroll {
    pub id: u8,
    pub cost: u16,
    #[serde(default)]
    pub unlocks_layer: Option<u8>,
}

#[derive(Deserialize)]
pub struct Rank {
    pub id: u8,
    #[serde(default)]
    pub merit: Option<u32>,
}

#[derive(Deserialize)]
pub struct QuestKind {
    pub id: u8,
    pub target: u8,
    pub ryo: u32,
    pub scrolls: u16,
    pub merit: u32,
}

#[derive(Deserialize)]
pub struct Quests {
    pub per_day: usize,
    pub kinds: Vec<QuestKind>,
}

#[derive(Deserialize)]
pub struct Duel {
    pub reach: f32,
    pub ticks: u32,
    pub accept_ticks: u32,
    pub max_bet: u32,
    pub crowd_reach: f32,
    pub bet_ticks: u32,
    pub grace_ticks: u32,
}

#[derive(Deserialize)]
pub struct Chat {
    pub say_reach: f32,
    pub clan_every: u32,
    pub world_every: u32,
    pub max_len: usize,
}

#[derive(Deserialize)]
pub struct Rally {
    pub cooldown: u32,
    pub reach: f32,
}

#[derive(Deserialize)]
pub struct YokaiKind {
    pub hp: u16,
    pub damage: u8,
    pub ryo: [u32; 2],
}

#[derive(Deserialize)]
pub struct Drops {
    pub food_chance: f64,
    pub token_chance: f64,
}

#[derive(Deserialize)]
pub struct Yokai {
    pub marsh: [f32; 4],
    pub max: usize,
    pub wake: f32,
    pub speed: f32,
    pub kinds: Vec<YokaiKind>,
    pub drops: Drops,
}

#[derive(Deserialize)]
pub struct Boss {
    pub hp: u32,
    pub damage: u8,
    #[serde(default)]
    pub clan: Option<u8>,
}

#[derive(Deserialize)]
pub struct Oni {
    pub every: u32,
    pub first: u32,
    pub speed: f32,
    pub reach: f32,
    pub lair_distance: f32,
    pub chest_scrolls: u16,
    pub chest_ryo: u32,
    pub banners: usize,
    pub bosses: Vec<Boss>,
}

#[derive(Deserialize)]
pub struct Village {
    pub clan: u8,
    pub shrine: [f32; 2],
    pub shop: [f32; 2],
    pub elder: [f32; 2],
    pub lair: [f32; 2],
    pub dojo: [f32; 2],
}

#[derive(Deserialize)]
pub struct Hidden {
    pub duel_yard: [f32; 2],
    pub dojo: [f32; 2],
    pub shop: [f32; 2],
    pub teahouse: [f32; 2],
}

#[derive(Deserialize)]
pub struct Places {
    pub near: f32,
    pub villages: Vec<Village>,
    pub hidden: Hidden,
}

#[derive(Deserialize)]
pub struct Table {
    pub clans: Vec<Clan>,
    pub combat: Combat,
    pub shrine: Shrine,
    pub fortune: Fortune,
    pub outfits: Vec<Outfit>,
    pub pets: Vec<Pet>,
    pub food: Vec<Food>,
    pub max_food: u8,
    pub scrolls: Vec<Scroll>,
    pub ranks: Vec<Rank>,
    pub quests: Quests,
    pub duel: Duel,
    pub chat: Chat,
    pub rally: Rally,
    pub emotes: u8,
    pub yokai: Yokai,
    pub oni: Oni,
    pub places: Places,
}

pub const CLANS: usize = 4;
pub const TOOLS: usize = 4;
pub const FOODS: usize = 4;

impl Table {
    fn check(&self) -> Result<(), String> {
        let ok = |c: bool, what: &str| if c { Ok(()) } else { Err(what.to_string()) };
        ok(self.clans.len() == CLANS && self.clans.iter().enumerate().all(|(i, c)| c.id as usize == i && (c.beats as usize) < CLANS), "four clans, ids 0 to 3, each beating a clan")?;
        ok(self.combat.tools.len() == TOOLS && self.combat.tools.iter().enumerate().all(|(i, t)| t.id as usize == i), "four tools, ids 0 to 3")?;
        ok(self.food.len() == FOODS && self.food.iter().enumerate().all(|(i, f)| f.id as usize == i), "four foods, ids 0 to 3")?;
        ok(self.outfits.len() <= 64 && self.outfits.iter().enumerate().all(|(i, o)| o.id as usize == i), "at most 64 outfits, ids in order")?;
        ok(self.outfits.len() > CLANS && (0..CLANS).all(|c| self.outfits[c].clan == Some(c as u8)), "outfits 0 to 3 are the clans' own")?;
        ok(self.pets.len() <= 31 && self.pets.iter().enumerate().all(|(i, p)| p.id as usize == i), "at most 31 pets, ids in order")?;
        ok(self.scrolls.len() == 3 && self.scrolls.iter().enumerate().all(|(i, s)| s.id as usize == i), "three scrolls: Water Step, Ember Step, Second Jutsu")?;
        ok(self.ranks.len() == 4, "four ranks")?;
        ok(self.quests.kinds.len() >= self.quests.per_day && self.quests.kinds.iter().enumerate().all(|(i, k)| k.id as usize == i), "quest kinds in order, at least per_day of them")?;
        ok(self.places.villages.len() == CLANS && self.places.villages.iter().enumerate().all(|(i, v)| v.clan as usize == i), "a village per clan, in clan order")?;
        ok(!self.yokai.kinds.is_empty() && self.yokai.kinds.len() < 100 && self.yokai.marsh[0] < self.yokai.marsh[2] && self.yokai.marsh[1] < self.yokai.marsh[3], "yokai kinds and a marsh box")?;
        ok(!self.oni.bosses.is_empty() && self.oni.bosses.len() < 156 && self.oni.every > 0, "oni bosses and a raid interval")?;
        ok(self.fortune.names.len() == tide::core::core().use_.outcomes.len(), "a fortune name per core USE outcome")?;
        ok(self.shrine.sample_every > 0 && self.shrine.meter_every > 0 && self.shrine.regions == 4, "shrine sampling and a 4 x 4 banner map")?;
        Ok(())
    }

    /// The rank a merit total earns, Kage aside.
    pub fn rank_of(&self, merit: u32) -> u8 {
        self.ranks.iter().filter(|r| r.merit.is_some_and(|m| merit >= m)).map(|r| r.id).max().unwrap_or(0)
    }

    /// How a jutsu of clan `from` scales on a ninja of clan `to`.
    pub fn mult(&self, from: u8, to: u8) -> f32 {
        let j = &self.combat.jutsu;
        if self.clans[from as usize].beats == to {
            j.prey_mult
        } else if self.clans[to as usize].beats == from {
            j.hunter_mult
        } else {
            1.0
        }
    }

    /// Every shop on the island: the villages' and the Hidden Village's.
    pub fn shops(&self) -> impl Iterator<Item = [f32; 2]> + '_ {
        self.places.villages.iter().map(|v| v.shop).chain([self.places.hidden.shop])
    }

    /// Every dojo: the villages' and the Hidden Village's.
    pub fn dojos(&self) -> impl Iterator<Item = [f32; 2]> + '_ {
        self.places.villages.iter().map(|v| v.dojo).chain([self.places.hidden.dojo])
    }
}

static TABLE: OnceLock<Table> = OnceLock::new();

pub fn table() -> &'static Table {
    TABLE.get_or_init(|| {
        let text = match std::env::var("FOURWINDS_TABLE") {
            Ok(path) => std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("FOURWINDS_TABLE {path}: {e}")),
            Err(_) => include_str!("../../../data/fourwinds.json").to_string(),
        };
        let t: Table = serde_json::from_str(&text).unwrap_or_else(|e| panic!("data/fourwinds.json: {e}"));
        if let Err(e) = t.check() {
            panic!("data/fourwinds.json: {e}");
        }
        t
    })
}
