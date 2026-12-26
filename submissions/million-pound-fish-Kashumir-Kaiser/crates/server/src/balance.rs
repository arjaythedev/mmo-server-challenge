//! Shared tuning for the foundation pass. No new per-tick work or account state.
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Debug, Deserialize)]
pub struct Upgrade {
    pub materials: u32,
    pub coins: u64,
}
#[derive(Deserialize)]
struct Balance {
    upgrades: [Upgrade; 4],
    rod_quality: [u16; 5],
    shoal_weight_step: u32,
    regional_weight_bonus: u32,
    leviathan_pulls: [u32; LEVIATHAN_PHASES as usize],
}
fn tuning() -> &'static Balance {
    static DATA: OnceLock<Balance> = OnceLock::new();
    DATA.get_or_init(|| {
        let b: Balance = serde_json::from_str(include_str!("../../../web/balance.json")).expect("balance catalog");
        assert_eq!((b.upgrades[0].materials, b.upgrades[0].coins), (1, 0));
        assert!(b.upgrades.windows(2).all(|w| w[1].materials > w[0].materials && w[1].coins > w[0].coins));
        assert!(b.rod_quality.windows(2).all(|w| w[0] <= w[1]) && b.rod_quality[4] <= 150);
        assert!(b.shoal_weight_step >= 100 && b.regional_weight_bonus <= 10);
        assert!(b.leviathan_pulls.iter().all(|&v| v > 0));
        b
    })
}
pub fn upgrade(level: u8) -> Option<&'static Upgrade> {
    tuning().upgrades.get(level as usize)
}
pub(crate) fn tables_enabled()->bool {
    static MODE:OnceLock<bool>=OnceLock::new();
    *MODE.get_or_init(||match std::env::var("TIDE_FISH_TABLES").as_deref().unwrap_or("off") {
        "off"=>false,"on"=>true,
        v=>panic!("unknown TIDE_FISH_TABLES={v}; use off or on"),
    })
}
fn rod_formula(blank:u8,quality:u16)->u32 {
    if quality==0{return 0;}
    tuning().rod_quality[..=usize::from(blank.min(4))].iter().filter(|&&q|quality>=q).count() as u32
}
fn rod_table()->&'static [[u8;151];5] {
    static TABLE:OnceLock<[[u8;151];5]>=OnceLock::new();
    TABLE.get_or_init(||std::array::from_fn(|b|std::array::from_fn(|q|rod_formula(b as u8,q as u16) as u8)))
}
pub fn rod_pulls(blank:u8,quality:u16)->u32 {
    if tables_enabled(){
        // All validated quality thresholds are <=150.
        u32::from(rod_table()[usize::from(blank.min(4))][usize::from(quality.min(150))])
    }else{rod_formula(blank,quality)}
}
pub fn open_pulls(weight: u32) -> u32 {
    3 + weight.saturating_sub(10) / tuning().shoal_weight_step
}
pub fn regional_pulls(base: u32, min: u32, max: u32, weight: u32) -> u32 {
    let span = u64::from(max.saturating_sub(min)) + 1;
    let offset = u64::from(weight.clamp(min, max) - min);
    base + (offset * u64::from(tuning().regional_weight_bonus + 1) / span) as u32
}
pub const LEVIATHAN_PHASES:u8=5;
pub fn leviathan_pulls(phase: u8) -> u32 {
    tuning().leviathan_pulls[phase as usize]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rod_table_matches_every_quality_including_saturation() {
        for b in [0u8,1,2,3,4,5,255] {
            for q in 0..=u16::MAX {
                assert_eq!(u32::from(rod_table()[usize::from(b.min(4))][usize::from(q.min(150))]),rod_formula(b,q));
            }
        }
    }
    #[test]
    fn pricing_quality_and_weight_progression() {
        assert_eq!((upgrade(0).unwrap().materials, upgrade(0).unwrap().coins), (1, 0));
        assert_eq!((upgrade(1).unwrap().materials, upgrade(1).unwrap().coins), (6, 120));
        assert_eq!((upgrade(2).unwrap().materials, upgrade(2).unwrap().coins), (16, 500));
        assert_eq!((upgrade(3).unwrap().materials, upgrade(3).unwrap().coins), (32, 1300));
        assert!(upgrade(4).is_none());
        for level in 0..5 {
            assert_eq!(rod_pulls(level, 0), 0);
            assert_eq!(rod_pulls(level, 150), u32::from(level) + 1);
        }
        for (quality, pulls) in [(1,2), (84,2), (85,3), (109,3), (110,4), (124,4), (125,5)] {
            assert_eq!(rod_pulls(4, quality), pulls);
        }
        assert_eq!(open_pulls(10), 3);
        assert_eq!(open_pulls(409), 3);
        assert_eq!(open_pulls(4009), 12);
        assert_eq!(regional_pulls(12, 1450, 3900, 1450), 12);
        assert_eq!(regional_pulls(12, 1450, 3900, 3900), 14);
        assert_eq!((0..LEVIATHAN_PHASES).map(leviathan_pulls).collect::<Vec<_>>(), [32, 40, 52, 64, 48]);
        assert_eq!((0..LEVIATHAN_PHASES).map(leviathan_pulls).sum::<u32>(), 236);
    }
}
