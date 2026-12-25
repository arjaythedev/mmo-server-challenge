//! Developer mode: nothing here works unless the server runs with FOURWINDS_DEV=1 (or WILDBOND_DEV=1).

use super::*;
use tide::proto::Rd;

/// DEV ops: ask whether it is on, set switches, give ryo and scrolls, unlock everything, go to a spot, start a raid,
/// ring the bell, set hit points, add merit.
const DV_HELLO: u8 = 0;
const DV_SET: u8 = 1;
const DV_GIVE: u8 = 2;
const DV_ALL: u8 = 3;
const DV_GO: u8 = 4;
const DV_RAID: u8 = 5;
const DV_BELL: u8 = 6;
const DV_HP: u8 = 7;
const DV_MERIT: u8 = 8;

impl Worker {
    pub(super) fn dev_op(&mut self, p: &mut Player, rel: &mut Vec<u8>, mut r: Rd) {
        let (tick, sh, t) = (self.tick, self.sh.clone(), table());
        let no = |rel: &mut Vec<u8>, why: u8| pack::reject(rel, C_DEV, why);
        if !sh.dev {
            return no(rel, R_NOT_NOW);
        }
        let Some(what) = r.u8() else { return no(rel, R_BAD_INPUT) };
        match what {
            DV_HELLO if r.done() => {}
            DV_SET => {
                let (Some(on), true) = (r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                p.dev = on & (DEV_GOD | DEV_RICH);
                if p.dev & DEV_RICH != 0 {
                    p.prof.ryo = p.prof.ryo.max(1_000_000);
                }
                if p.dev & DEV_GOD != 0 {
                    p.hp = t.combat.hp;
                    p.spirit_until = 0;
                    p.dirty |= DIRTY_VITALS;
                }
                p.dirty |= DIRTY_PROFILE;
            }
            DV_GIVE => {
                let (Some(ryo), Some(scrolls), true) = (r.u32(), r.u16(), r.done()) else { return no(rel, R_BAD_INPUT) };
                p.prof.ryo = p.prof.ryo.saturating_add(ryo as u64);
                p.prof.scrolls = p.prof.scrolls.saturating_add(scrolls);
                p.dirty |= DIRTY_PROFILE;
            }
            DV_ALL if r.done() => {
                let pr = &mut p.prof;
                pr.learnt = (1 << t.scrolls.len()) - 1;
                for o in t.outfits.iter().filter(|o| o.clan.is_none_or(|c| c == pr.clan)) {
                    pr.outfits |= 1 << o.id;
                }
                pr.pets = (1u32 << t.pets.len()) - 1;
                pr.tools = [t.combat.max_tools; 4];
                pr.food = [t.max_food; 4];
                p.dirty |= DIRTY_PROFILE | DIRTY_LOOK;
            }
            DV_GO => {
                let (Some(x), Some(y), Some(layer), true) = (r.f32(), r.f32(), r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                let map = &sh.map;
                let size = core().world.size as f32;
                if !(x.is_finite() && y.is_finite() && (0.0..=size).contains(&x) && (0.0..=size).contains(&y) && map.allowed_at(x, y, layer)) {
                    return no(rel, R_BAD_INPUT);
                }
                if !map.is_free(layer) && !p.prof.has_layer(layer) {
                    return no(rel, R_NEED_ITEM);
                }
                (p.x, p.y, p.layer, p.dir) = (x, y, layer, (0.0, 0.0));
                if p.duel != 0 {
                    yard_position(&sh, p, tick);
                }
            }
            DV_RAID if r.done() => sh.dev_raid.store(true, Relaxed),
            DV_BELL if r.done() => sh.dev_bell.store(true, Relaxed),
            DV_HP => {
                let (Some(hp), true) = (r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                if !p.spirit() {
                    p.hp = hp.clamp(1, t.combat.hp);
                    p.regen_at = tick + t.combat.regen_after;
                    p.wake = p.wake.min(p.regen_at);
                    p.dirty |= DIRTY_VITALS;
                }
            }
            DV_MERIT => {
                let (Some(n), true) = (r.u32(), r.done()) else { return no(rel, R_BAD_INPUT) };
                add_merit(&sh, p, n);
            }
            _ => return no(rel, R_BAD_INPUT),
        }
        pack::dev(rel, p.dev);
    }
}
