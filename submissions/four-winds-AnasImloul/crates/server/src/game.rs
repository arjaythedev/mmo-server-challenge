//! Four Winds' wire numbers (docs/FOUR-WINDS-PROTOCOL.md) and the profile a player keeps across reconnects.

use crate::table::{table, FOODS, TOOLS};

pub const C_RESUME: u8 = 0xA0;
pub const C_CLAN: u8 = 0xA1;
pub const C_THROW: u8 = 0xA2;
pub const C_JUTSU: u8 = 0xA3;
pub const C_SMOKE: u8 = 0xA4;
pub const C_TOOL: u8 = 0xA5;
pub const C_SHOP: u8 = 0xA6;
pub const C_WEAR: u8 = 0xA7;
pub const C_CHAT: u8 = 0xA8;
pub const C_EMOTE: u8 = 0xA9;
pub const C_EAT: u8 = 0xAA;
pub const C_RALLY: u8 = 0xAB;
pub const C_DUEL: u8 = 0xAC;
pub const C_ARCADE: u8 = 0xAE;
pub const S_ARCADE: u8 = 0xB6;
pub const C_QUEST: u8 = 0xAD;
/// Developer mode only (FOURWINDS_DEV=1 or WILDBOND_DEV=1).
pub const C_DEV: u8 = 0xB1;

pub const S_PROFILE: u8 = 0xA0;
pub const S_VITALS: u8 = 0xA1;
pub const S_COOLDOWNS: u8 = 0xA2;
pub const S_LOOK: u8 = 0xA3;
pub const S_HIT: u8 = 0xA4;
pub const S_KO: u8 = 0xA5;
pub const S_CHAT: u8 = 0xA6;
pub const S_EMOTE: u8 = 0xA7;
pub const S_THROWN: u8 = 0xA8;
pub const S_SHRINE: u8 = 0xA9;
pub const S_TAKEN: u8 = 0xAA;
pub const S_BANNERS: u8 = 0xAB;
pub const S_SEASON: u8 = 0xAC;
pub const S_MOBS: u8 = 0xAD;
pub const S_MOB_GONE: u8 = 0xAE;
pub const S_REWARD: u8 = 0xAF;
pub const S_RAID: u8 = 0xB0;
pub const S_DUEL: u8 = 0xB1;
pub const S_QUESTS: u8 = 0xB2;
pub const S_RALLY: u8 = 0xB3;
pub const S_ANNOUNCE: u8 = 0xB4;
pub const S_DEV: u8 = 0xB5;

/// REJECT reasons for the game's frames.
pub const R_NOT_NOW: u8 = 1;
pub const R_TOO_FAR: u8 = 2;
pub const R_COOLDOWN: u8 = 3;
pub const R_NEED_ITEM: u8 = 4;
pub const R_FULL: u8 = 5;
pub const R_NO_RYO: u8 = 6;
pub const R_TOO_FAST: u8 = 7;
pub const R_BAD_INPUT: u8 = 8;
pub const R_OWNED: u8 = 9;
pub const R_NEED_SCROLLS: u8 = 10;
pub const R_SPIRIT: u8 = 11;
pub const R_ROOTED: u8 = 12;

/// STATE / TICK_END flag modes (bits 2-3).
pub const MODE_NORMAL: u8 = 0;
pub const MODE_HIDDEN: u8 = 1;
pub const MODE_SPIRIT: u8 = 2;
pub const MODE_DUEL: u8 = 3;
pub const F_ACT: u8 = 1 << 4;
pub const F_HURT: u8 = 1 << 5;

#[inline]
pub fn flag_mode(flags: u8) -> u8 {
    (flags >> 2) & 3
}

#[inline]
pub fn flag_clan(flags: u8) -> u8 {
    flags >> 6
}

/// HIT kinds.
pub const HK_SHURIKEN: u8 = 0;
pub const HK_JUTSU: u8 = 1;
pub const HK_SECOND: u8 = 2;
pub const HK_TOOL: u8 = 3;
pub const HK_YOKAI: u8 = 4;
pub const HK_ONI: u8 = 5;
pub const HK_HEAL: u8 = 6;

/// THROWN kinds.
pub const TK_SHURIKEN: u8 = 0;
pub const TK_KUNAI: u8 = 1;
pub const TK_BOMB: u8 = 2;
pub const TK_CALTROPS: u8 = 3;
pub const TK_DYNAMITE: u8 = 4;
pub const TK_JUTSU: u8 = 5;
pub const TK_SECOND: u8 = 6;
pub const TK_SMOKE: u8 = 7;

/// Tools by id.
pub const T_BOMB: u8 = 0;
pub const T_CALTROPS: u8 = 1;
pub const T_KUNAI: u8 = 2;
pub const T_DYNAMITE: u8 = 3;

/// REWARD kinds.
pub const RW_RYO: u8 = 0;
pub const RW_SCROLLS: u8 = 1;
pub const RW_FOOD: u8 = 2;
pub const RW_TOKEN: u8 = 4;
pub const RW_FORTUNE: u8 = 5;
pub const RW_MERIT: u8 = 6;
pub const RW_QUEST: u8 = 7;

/// RAID states.
pub const RAID_COMING: u8 = 0;
pub const RAID_MARCHING: u8 = 1;
pub const RAID_FALLEN: u8 = 2;
pub const RAID_REACHED: u8 = 3;

/// ANNOUNCE kinds.
pub const AN_BOUNTY: u8 = 0;
pub const AN_CLAIMED: u8 = 1;
pub const AN_RAID: u8 = 2;
pub const AN_ONI_FALLS: u8 = 3;
pub const AN_REACHED: u8 = 4;
pub const AN_DUEL: u8 = 5;

/// DUEL ops, both ways.
pub const DU_CHALLENGE: u8 = 0;
pub const DU_ACCEPT: u8 = 1;
pub const DU_DECLINE: u8 = 2;
pub const DU_BET: u8 = 3;
pub const DU_STARTED: u8 = 1;
pub const DU_ENDED: u8 = 2;
pub const DU_BETS: u8 = 3;
pub const DU_CANCELLED: u8 = 4;

/// QUEST ops and quest states.
pub const QO_ACCEPT: u8 = 0;
pub const QO_HAND_IN: u8 = 1;
pub const QO_DROP: u8 = 2;
pub const QS_OFFERED: u8 = 0;
pub const QS_ACTIVE: u8 = 1;
pub const QS_DONE: u8 = 2;
pub const QS_HANDED: u8 = 3;

/// Quest kinds (the table's `quests.kinds`, by id).
pub const QK_SHRINE: u8 = 0;
pub const QK_KO_PREY: u8 = 1;
pub const QK_KO_ROOF: u8 = 2;
pub const QK_FORTUNES: u8 = 3;
pub const QK_GREAT: u8 = 4;
pub const QK_ONI: u8 = 5;
pub const QK_YOKAI: u8 = 6;
pub const QK_DUEL: u8 = 7;
pub const QK_BELL: u8 = 8;
pub const QK_BOUNTY: u8 = 9;

/// The scroll that teaches the second jutsu (a `learnt` bit).
pub const SC_SECOND: u8 = 2;

/// SHOP kinds.
pub const SH_OUTFIT: u8 = 0;
pub const SH_PET: u8 = 1;
pub const SH_TOOL: u8 = 2;
pub const SH_FOOD: u8 = 3;
pub const SH_SCROLL: u8 = 4;

pub const NO_PET: u8 = 255;
pub const NOBODY: u8 = 255;
/// A server day, for elder quests and clan changes.
pub const DAY_TICKS: u32 = 72_000;
pub const QUESTS: usize = 3;

/// One of the day's quests as this player has it.
#[derive(Clone, Copy, Default, serde::Serialize, serde::Deserialize)]
pub struct Quest {
    pub kind: u8,
    pub state: u8,
    pub progress: u8,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Profile {
    #[serde(default)]
    pub access: Option<Box<crate::post::Access>>,
    pub owner: u64,
    pub token: u64,
    pub clan: u8,
    pub picked: bool,
    /// the day of the last clan change at the dojo (u32::MAX: none)
    pub clan_day: u32,
    pub ryo: u64,
    pub scrolls: u16,
    pub merit: u32,
    /// bit per scroll learnt (SC_*)
    pub learnt: u8,
    pub outfits: u64,
    pub pets: u32,
    pub outfit: u8,
    pub pet: u8,
    pub tools: [u8; TOOLS],
    pub food: [u8; FOODS],
    pub kos: u32,
    pub shrines: u32,
    pub streak: u16,
    /// the USE balance: the sum of every fortune's reward, nothing else
    pub balance: u64,
    /// the day `quests` were offered on (u32::MAX: none yet)
    pub quest_day: u32,
    pub dojo: crate::arcade::Goals,
    pub quests: [Quest; QUESTS],
}

impl Profile {
    pub fn new(token: u64, clan: u8) -> Self {
        Profile {
            access: None,
            token,
            owner: 0,
            clan,
            picked: false,
            clan_day: u32::MAX,
            ryo: 0,
            scrolls: 0,
            merit: 0,
            learnt: 0,
            outfits: 1 << clan,
            pets: 0,
            outfit: clan,
            pet: NO_PET,
            tools: [0; TOOLS],
            food: [0; FOODS],
            kos: 0,
            shrines: 0,
            streak: 0,
            balance: 0,
            quest_day: u32::MAX,
            dojo: Default::default(),
            quests: [Quest::default(); QUESTS],
        }
    }

    pub fn advance_quest(&mut self, kind: u8, n: u8) -> bool {
        let mut changed = false;
        for q in &mut self.quests {
            if q.kind == kind && q.state == QS_ACTIVE {
                let target = table().quests.kinds[kind as usize].target;
                q.progress = q.progress.saturating_add(n).min(target);
                if q.progress >= target { q.state = QS_DONE; }
                changed = true;
            }
        }
        changed
    }

    pub fn for_device(mut self, device: u64) -> Self {
        let devices = &mut self.access.as_mut().unwrap().devices;
        let i = devices.iter().position(|d| *d == device).unwrap();
        devices.swap(0, i);
        self
    }

    pub fn issue_identity(&mut self) {
        (self.token, self.owner) = crate::saves::identity();
    }

    pub fn learnt(&self, scroll: u8) -> bool {
        self.learnt >> scroll & 1 == 1
    }

    /// Whether a locked layer is open to this player: a scroll that unlocks it was learnt.
    pub fn has_layer(&self, layer: u8) -> bool {
        table().scrolls.iter().any(|s| s.unlocks_layer == Some(layer) && self.learnt(s.id))
    }

    pub fn owns_outfit(&self, o: u8) -> bool {
        o < 64 && self.outfits >> o & 1 == 1
    }

    pub fn owns_pet(&self, p: u8) -> bool {
        p < 32 && self.pets >> p & 1 == 1
    }

    /// Joins (or moves to) a clan: its outfit is theirs, and a ninja in their old clan's colours changes into the new.
    pub fn set_clan(&mut self, clan: u8) {
        let old = self.clan;
        self.clan = clan;
        self.outfits |= 1 << clan;
        if self.outfit == old && old != clan {
            self.outfit = clan;
        }
    }

    /// The LOOK word (protocol: outfit, pet, rank, bounty, second jutsu).
    pub fn look(&self, rank: u8, bounty: u32) -> u32 {
        let pet = if self.pet == NO_PET { 0 } else { self.pet as u32 + 1 };
        (self.outfit as u32 & 0x7F)
            | (pet & 0x1F) << 7
            | (rank as u32 & 3) << 12
            | ((bounty > 0) as u32) << 14
            | (self.learnt(SC_SECOND) as u32) << 15
            | (bounty / 10).min(0xFFFF) << 16
    }
}

/// Facing from a direction: 0 down, 1 left, 2 right, 3 up.
pub fn facing_of(dx: f32, dy: f32) -> u8 {
    if dx.abs() > dy.abs() {
        if dx < 0.0 {
            1
        } else {
            2
        }
    } else if dy < 0.0 {
        3
    } else {
        0
    }
}

/// An aim (256ths of a turn) as a unit vector.
pub fn aim_vec(aim: u8) -> (f32, f32) {
    let a = aim as f32 * (std::f32::consts::TAU / 256.0);
    (a.cos(), a.sin())
}

/// The banner region a point lies in (4 x 4 of 2,500 units).
pub fn region_of(x: f32, y: f32) -> u8 {
    let n = table().shrine.regions;
    let size = tide::core::core().world.size as f32 / n as f32;
    let c = ((x / size) as usize).min(n - 1);
    let r = ((y / size) as usize).min(n - 1);
    (r * n + c) as u8
}
