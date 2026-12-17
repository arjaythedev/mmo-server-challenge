//! Sonar's own game numbers (data/sonar.json, docs/mmo-protocol.md section 3).
//! The server reads them and sends the client-facing ones in GAME_INFO.

use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Deserialize, Debug, Clone)]
pub struct Tune {
    pub hp_max: u16,
    pub regen_delay_ticks: u32,
    /// HP regenerated per tick
    pub regen_per_tick: f32,
    /// ping charge needed, in charge units (1 per tick; the Surge no longer speeds it up, playtest-round-14)
    pub ping_full_ticks: u32,
    /// units per second
    pub wave_speed: f32,
    pub wave_range: f32,
    pub hit_wave_range: f32,
    pub kill_wave_range: f32,
    pub reveal_radius: f32,
    pub echo_max: usize,
    /// a revealed player echo keeps following its target for this many ticks
    pub echo_track_ticks: u32,
    pub fire_cd_ticks: u32,
    /// units per second
    pub bullet_speed: f32,
    pub bullet_life_ticks: u32,
    pub bullet_radius: f32,
    pub player_radius: f32,
    pub damage: u16,
    pub phantom_ticks: u32,
    pub protect_ticks: u32,
    pub hear_fire: f32,
    pub hear_hit: f32,
    pub hear_kill: f32,
    pub hear_impact: f32,
    /// a kill pays this many level steps at the victim's level (playtest-round-13)
    pub xp_kill_steps: f32,
    pub ping_starts_per_tick: usize,
    pub ping_queue: usize,
    pub ping_candidates: usize,
    pub bullet_spawns_per_tick: usize,
    pub bullets_max: usize,
    pub recipients_max: usize,
    pub deliveries_per_tick: u32,
    pub leaderboard_ticks: u32,
    pub kill_feed_ticks: u32,
    pub attempts_per_second: u32,
    /// ECHO skips players this close to the pinger (the client already sees them)
    pub floodlight: f32,
    /// ranks are recomputed, and each player checked for a rank change, this often
    pub rank_every_ticks: u32,
    // Leviathan
    pub lev_radius: f32,
    pub lev_hp: u32,
    /// spawns averaged for the next Leviathan's HP, and the fraction of its stay it should last
    pub lev_hp_window: usize,
    pub lev_hp_target: f32,
    /// the most the maximum may grow in one spawn (a factor on the previous maximum)
    pub lev_hp_step: f32,
    /// units per tick
    pub lev_speed: f32,
    pub lev_leash: f32,
    pub lev_hear: f32,
    pub lev_bite_range: f32,
    pub lev_windup_ticks: u32,
    pub lev_lunge: f32,
    pub lev_bite_damage: u16,
    pub lev_bite_cd_ticks: u32,
    /// a call comes at a random interval in [min, max] ticks
    pub lev_call_min_ticks: u32,
    pub lev_call_max_ticks: u32,
    /// body: circle count (head included, max 32), arc-length spacing along the head path,
    /// and radius as a fraction of `lev_radius`: r0 - taper * (i/(n-1))^1.3, at least `lev_body_min`
    /// the creature shows to a player when any body circle is within floodlight + this
    pub lev_fade_band: f32,
    pub lev_segs: usize,
    pub lev_seg_spacing: f32,
    pub lev_body_r0: f32,
    pub lev_body_taper: f32,
    pub lev_body_min: f32,
    /// a heard noise this far from the current lock is a new target (roar)
    pub lev_lock_switch: f32,
    pub lev_roar_cd_ticks: u32,
    pub lev_call_hear: f32,
    /// radius of the patrol loop around the hotspot centre
    pub lev_orbit: f32,
    /// a noise counts as the loudest for this many ticks
    pub lev_noise_ticks: u32,
    /// with no noise for this long it goes back to patrolling
    pub lev_idle_ticks: u32,
    pub lev_view_max: usize,
    /// max heading change a tick (radians) while prowling, and while winding up
    pub lev_turn: f32,
    pub lev_turn_windup: f32,
    /// sea-monsters: the Sea Serpent's Lunge. Tell (coil) ticks, the last `lev_lunge_lock_ticks` of it with the aim
    /// fixed; dash speed (per tick) and max length; damage to every sub the head passes through; winded ticks after;
    /// ticks between Lunge starts; target range
    pub lev_lunge_tell_ticks: u32,
    pub lev_lunge_lock_ticks: u32,
    pub lev_lunge_speed: f32,
    pub lev_lunge_range: f32,
    pub lev_lunge_damage: u16,
    pub lev_lunge_winded_ticks: u32,
    pub lev_lunge_cd_ticks: u32,
    pub lev_lunge_min: f32,
    pub lev_lunge_max: f32,
    /// Lunges per surfacing: a random count in [min, max] (customer, 2026-12-14: 2-3, otherwise it chases and bites).
    pub lev_lunges_min: u32,
    pub lev_lunges_max: u32,
    /// sea-monsters 2, the Kraken ("Tentacle Storm"): body parts (mantle), HP x, cruise speed and turn rate
    pub kraken_segs: usize,
    pub kraken_hp_mult: f32,
    pub kraken_speed: f32,
    pub kraken_turn: f32,
    /// Spin: `crowd`+ subs within `r` (or any sub there `every` ticks after the last); a `tell` ring, then `damage`.
    /// It moves nobody: the core contract lets only a player's own MOVE and the map decide where they are.
    pub kraken_spin_r: f32,
    pub kraken_spin_crowd: usize,
    pub kraken_spin_every_ticks: u32,
    pub kraken_spin_tell_ticks: u32,
    /// no second Spin sooner than this after one (a crowd that stays is not spun every second)
    pub kraken_spin_cd_ticks: u32,
    pub kraken_spin_damage: u16,
    /// Grab: a sub within `r` for `dwell` ticks draws a `reach` tell; still within `half_w` of the line, the tentacle
    /// latches on and drains `dps` until the sub swims past `leash` from the head, the tentacle takes `break` damage,
    /// or `hold` ticks pass. The sub is never moved (core movement contract).
    pub kraken_grab_r: f32,
    pub kraken_grab_dwell_ticks: u32,
    pub kraken_reach_ticks: u32,
    pub kraken_grab_half_w: f32,
    pub kraken_grab_leash: f32,
    pub kraken_grab_dps: f32,
    pub kraken_grab_break: u32,
    pub kraken_grab_hold_ticks: u32,
    pub kraken_grab_cd_ticks: u32,
    /// Jet Pulse (playtest 2026-12-15): its swim speed really pulses once every `pulse_ticks`: a surge to `speed_hi`
    /// on the squeeze, gliding down to `speed_lo` (about `kraken_speed` on average).
    pub kraken_pulse_ticks: u32,
    pub kraken_speed_lo: f32,
    pub kraken_speed_hi: f32,
    /// Jet Lunge: at a sub `jet_min`..`jet_r` from its head (clear line), every `jet_cd` ticks at most: a `jet_tell`
    /// squeeze facing it, then a jet at `jet_speed` for up to `jet_range` (stopping `jet_short` short of the sub). No
    /// damage itself; a Spin is due as soon as it lands.
    pub kraken_jet_min: f32,
    pub kraken_jet_r: f32,
    pub kraken_jet_tell_ticks: u32,
    pub kraken_jet_speed: f32,
    pub kraken_jet_range: f32,
    pub kraken_jet_short: f32,
    pub kraken_jet_cd_ticks: u32,
    /// The Shark (sea-monsters 3): body parts, HP multiplier, cruise speed (units/tick) and turn rate
    pub shark_segs: usize,
    pub shark_hp_mult: f32,
    pub shark_speed: f32,
    pub shark_turn: f32,
    /// Circle and Charge: with its target within `circle_r0` (and a clear line), it circles it for `circle_ticks`
    /// (`frenzy_circle_ticks` below `frenzy_frac` HP) on a ring tightening from the start distance to `circle_r1`,
    /// steering at up to `circle_turn` a tick; then charges straight at `charge_speed` for up to `charge_range`, biting
    /// the first sub its head reaches for `damage`, then thrashing (`bite_ticks`, slow). A miss overshoots the whole
    /// range and skids round at `skid_turn` for `skid_ticks`, no attacks. Next circle no sooner than `charge_cd_ticks`.
    pub shark_circle_r0: f32,
    pub shark_circle_r1: f32,
    pub shark_circle_ticks: u32,
    pub shark_frenzy_circle_ticks: u32,
    pub shark_frenzy_frac: f32,
    pub shark_circle_turn: f32,
    pub shark_charge_speed: f32,
    pub shark_charge_range: f32,
    pub shark_damage: u16,
    pub shark_bite_ticks: u32,
    pub shark_skid_ticks: u32,
    pub shark_skid_turn: f32,
    pub shark_charge_cd_ticks: u32,
    /// Blood in the water: it hunts any sub below `blood_frac` of its max HP within `blood_r`
    pub shark_blood_r: f32,
    pub shark_blood_frac: f32,
    /// The Swarm (sea-monsters 4): fish in the school, spine points it follows its path with, HP multiplier, cruise
    /// speed and turn rate. The school is an oval of radius `swarm_school_r` (1.35 times as long) along the spine.
    pub swarm_fish: usize,
    pub swarm_segs: usize,
    pub swarm_hp_mult: f32,
    pub swarm_speed: f32,
    pub swarm_turn: f32,
    pub swarm_school_r: f32,
    /// A fish's hit radius (one torpedo kills one fish).
    pub swarm_fish_r: f32,
    /// Darters: a fish within `swarm_dart_r` of a sub may break off; its tell, dart speed and longest dart, the bite,
    /// its swim back, how many at once (more below half the fish), and the least gap between new darters.
    pub swarm_dart_r: f32,
    pub swarm_tell_ticks: u32,
    pub swarm_dart_speed: f32,
    pub swarm_dart_range: f32,
    pub swarm_damage: u16,
    pub swarm_back_speed: f32,
    pub swarm_darters: usize,
    pub swarm_darters_angry: usize,
    pub swarm_dart_gap_ticks: u32,
    /// Hunt (playtest 2026-12-15): the school goes for the nearest sub within `chase_r` when it is not already locked on.
    pub swarm_chase_r: f32,
    /// Split: a school with a sub within `split_r` that no school is after sends half its live fish after it, for
    /// `split_ticks`, at `split_speed` (turning `split_turn` a tick), then they swim home at `split_back_speed` and
    /// rejoin the school they left. The main school may split twice, each half once more (at most 4 schools); no new
    /// split within `split_gap_ticks` of the last.
    pub swarm_split_r: f32,
    pub swarm_split_ticks: u32,
    pub swarm_split_gap_ticks: u32,
    pub swarm_split_speed: f32,
    pub swarm_split_turn: f32,
    pub swarm_split_back_speed: f32,
    /// sideways sway: amplitude (radians of heading) and period (ticks)
    pub lev_sway: f32,
    pub lev_sway_ticks: f32,
    /// it keeps a heard noise as its goal at least this many ticks
    pub lev_commit_ticks: u32,
    /// LEVIATHAN frames reach players within this of any body circle (far silhouette)
    pub lev_far_r: f32,
    /// AI subs spread out (docs/requirements/ai-subs.md): raid chance range, roaming radius around home,
    /// curiosity radius and scale, crowd-aversion radius / count / weak-target cut
    pub ai_raid_lo: f32,
    pub ai_raid_hi: f32,
    pub ai_home_r: f32,
    pub ai_curious_r: f32,
    pub ai_curious_scale: f32,
    pub ai_crowd_r: f32,
    pub ai_crowd_n: usize,
    pub ai_weak_hp: f32,
    /// chance to take a fair 1-on-1 (no other sub in sight) instead of the sub's own boldness
    pub ai_duel_p: f32,
    /// how far a sub will go after a contact it knows of
    pub ai_hunt_r: f32,
    /// a hunter shoots at a contact's dead-reckoned position while its last fix is at most this old (ticks)
    pub ai_track_age: u32,
    /// a hunter opens fire inside this range
    pub ai_shoot_r: f32,
    /// aim error (radians, a draw from this range per sub)
    pub ai_skill_lo: f32,
    pub ai_skill_hi: f32,
    /// per-sub chance to sidestep a torpedo it sees coming (a draw from this range)
    pub ai_dodge_lo: f32,
    pub ai_dodge_hi: f32,
    /// ticks from spotting a new target to the first shot (a draw from this range)
    pub ai_react_lo: u32,
    pub ai_react_hi: u32,
    /// the HP fraction at which a sub backs off is drawn from this range
    pub ai_retreat_lo: f32,
    pub ai_retreat_hi: f32,
    /// a locked-on target is held at least this many ticks (docs/requirements/playtest-round-4.md item 8)
    pub lev_pursuit_min_ticks: u32,
    /// before each relocation: ticks it stops hunting and swims to the Surge centre, then dives through the whirlpool
    pub lev_depart_ticks: u32,
    /// the dive (and the emerge): ticks for one body length to pass the eye
    pub lev_dive_ticks: u32,
    /// the whirlpool opens / closes over this many ticks
    pub lev_pool_ticks: u32,
    /// swim speed multiplier while departing
    pub lev_depart_speed: f32,
    /// a pinged torpedo is tracked for the pinger this many ticks
    pub torpedo_track_ticks: u32,
    /// most TORPEDOES records a viewer gets in a tick
    pub torpedoes_max: usize,
    /// a solo Leviathan kill pays this many level steps at the hunter's level, split by damage (playtest-round-13)
    /// grudge targeting: units closer per point of recent damage, and how fast it fades (ticks)
    pub lev_grudge_units: f32,
    pub lev_grudge_ticks: f32,
    pub lev_xp_steps: f32,
    pub lev_last_hit_bonus: f32,
    pub lev_bite_max: usize,

    // ---- progression (docs/mmo-protocol.md 5.8)
    /// cumulative XP to reach level i+1 (30 entries, first is 0)
    pub prog_xp: Vec<u32>,
    pub prog_class_level: u8,
    pub prog_spec_level: u8,
    pub prog_stat_max: u8,
    /// a point every this many levels: 2 = levels 2, 4, 6 ... (playtest-round-13)
    pub prog_point_every: u8,
    /// stat indices no longer offered (3 Ping Range, 5 Hearing; playtest-round-13)
    pub prog_stats_off: Vec<u8>,
    pub stat_hull_hp: f32,
    pub stat_repair: f32,
    pub stat_damage: f32,
    pub stat_range: f32,
    pub stat_recharge: f32,
    pub stat_hearing: f32,
    pub stat_reveal: f32,
    pub stat_noise: f32,
    pub cls_corvette_range: f32,
    pub cls_corvette_recharge: f32,
    pub cls_corvette_damage: f32,
    pub cls_ghost_cut: f32,
    pub cls_ghost_noise: f32,
    pub cls_ghost_hp: f32,
    pub cls_hunter_damage: f32,
    pub cls_hunter_hp: f32,
    pub cls_hunter_noise: f32,
    pub cls_ironclad_hp: f32,
    pub cls_ironclad_hitr: f32,
    pub cls_ironclad_noise: f32,
    /// playtest-round-11: a sub grows one size step every `size_every` levels (at most 3 steps)
    pub size_every: u8,
    /// drawn size and hit radius gained per size step (0.1 = +10%)
    pub size_step: f32,
    pub cls_jugg_hp: f32,
    pub cls_jugg_regen: f32,
    /// Q cooldown in ticks, per class 1..4
    pub cls_q_cd: [u32; 4],
    pub obj_buoy_ticks: u32,
    pub obj_buoy_ticks_surveyor: u32,
    pub obj_buoy_every: u32,
    /// Survey Strike (progression A3): how long a Surveyor buoy echo boosts its owner's torpedoes, and by how much
    pub obj_survey_ticks: u32,
    pub obj_survey_dmg: f32,
    pub obj_buoy_max: usize,
    pub obj_dart_cd: u32,
    pub obj_dart_speed: f32,
    pub obj_dart_damage: u16,
    pub obj_mark_ticks: u32,
    pub obj_mark_every: u32,
    pub obj_track_deg: f32,
    pub obj_silent_ticks: u32,
    pub obj_silent_ticks_phantom: u32,
    pub cls_ghost_ambush_dmg: f32,
    pub obj_vanish_ticks: u32,
    pub obj_trap_mark_ticks: u32,
    pub obj_decoy_mark_ticks: u32,
    pub obj_decoy_hp: u16,
    pub obj_decoy_radius: f32,
    pub obj_decoy_noise_every: u32,
    pub obj_decoy_cd: u32,
    /// ticks a dropped decoy glides on, slowing evenly to a stop (playtest-round-10)
    pub obj_decoy_glide_ticks: u32,
    /// speed (x the core step) of a decoy dropped while the owner sits still, along the owner's facing
    pub obj_decoy_still_speed: f32,
    pub obj_decoy_max: usize,
    pub obj_barrage_ticks: u32,
    pub obj_barrage_ticks_reaver: u32,
    pub obj_reaver_heal: u16,
    pub obj_guided_speed: f32,
    pub obj_guided_life: f32,
    pub obj_guided_damage: f32,
    pub obj_guided_deg: f32,
    pub obj_guided_cd: u32,
    pub obj_sniper_speed: f32,
    pub obj_sniper_guided: f32,
    pub obj_shock_radius: f32,
    pub obj_shock_damage: u16,
    pub obj_shock_radius_jugg: f32,
    pub obj_shock_damage_jugg: u16,
    pub obj_mines: usize,
    pub obj_mines_minelayer: usize,
    pub obj_mine_gap: u32,
    pub obj_mine_arm: u32,
    pub obj_mine_contact: f32,
    pub obj_mine_damage: u16,
    /// Minelayer's mine damage (L12 spec); base Ironclad mines use obj_mine_damage.
    pub obj_mine_damage_minelayer: u16,
    pub obj_mine_radius: f32,
    pub obj_mine_chain: f32,
}

impl Tune {
    /// Wave front travel per tick.
    pub fn wave_step(&self) -> f32 {
        self.wave_speed / crate::core::core().world.tick_hz as f32
    }
    /// Bullet travel per tick.
    pub fn bullet_step(&self) -> f32 {
        self.bullet_speed / crate::core::core().world.tick_hz as f32
    }
}

static TUNE: OnceLock<Tune> = OnceLock::new();

/// The numbers, compiled in from data/sonar.json.
pub fn tune() -> &'static Tune {
    TUNE.get_or_init(|| serde_json::from_str(include_str!("../../../data/sonar.json")).expect("data/sonar.json"))
}

/// CRC-32/IEEE (as zlib), for the terrain map checksum in GAME_INFO.
pub fn crc32(data: &[u8]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for &b in data {
        c ^= b as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 };
        }
    }
    !c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn numbers_load() {
        let t = tune();
        assert_eq!(t.hp_max, 100);
        assert_eq!(t.wave_step(), 80.0);
        assert_eq!(t.bullet_step(), 15.0);
    }
}
