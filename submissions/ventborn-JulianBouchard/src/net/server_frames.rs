use super::protocol::*;
use crate::combat::shots::Shot;
use crate::combat::stance::Strike;
use crate::game::creature::Creature;
use crate::game::genes::{Genes, PartOffer, FOOD_PER_OFFER};
use crate::game::growth::{food_for_level, MAX_LEVEL};
use crate::game::parts::power_of_rarity;

const SMALL_FRAME_BYTES: usize = 22;
const TYPICAL_INFO_BYTES: usize = 24;
const MAX_IDS_PER_LEAVE: usize = 300;

#[derive(Clone, Copy)]
pub struct SmallFrame {
    length: u8,
    bytes: [u8; SMALL_FRAME_BYTES],
}

impl std::ops::Deref for SmallFrame {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        &self.bytes[..self.length as usize]
    }
}

fn small_frame(op: u8, fields: &[&[u8]]) -> SmallFrame {
    let mut bytes = [0; SMALL_FRAME_BYTES];
    let mut length = 3;
    for field in fields {
        bytes[length..length + field.len()].copy_from_slice(field);
        length += field.len();
    }
    bytes[0] = length as u8 - 2;
    bytes[2] = op;
    SmallFrame {
        length: length as u8,
        bytes,
    }
}

fn write_frame(out: &mut Vec<u8>, op: u8, fields: &[&[u8]]) {
    let length = 1 + fields.iter().map(|field| field.len()).sum::<usize>();
    out.extend_from_slice(&(length as u16).to_le_bytes());
    out.push(op);
    fields.iter().for_each(|field| out.extend_from_slice(field));
}

pub fn welcome(out: &mut Vec<u8>, id: u32, tick: u32, (x, y): (f32, f32), name: &str) {
    write_frame(
        out,
        OP_WELCOME,
        &[
            &id.to_le_bytes(),
            &tick.to_le_bytes(),
            &x.to_le_bytes(),
            &y.to_le_bytes(),
            &[name.len() as u8],
            name.as_bytes(),
        ],
    );
}

pub fn leave(out: &mut Vec<u8>, tick: u32, ids: &[u32]) {
    for ids in ids.chunks(MAX_IDS_PER_LEAVE) {
        out.extend_from_slice(&(7 + 4 * ids.len() as u16).to_le_bytes());
        out.push(OP_LEAVE);
        out.extend_from_slice(&tick.to_le_bytes());
        out.extend_from_slice(&(ids.len() as u16).to_le_bytes());
        ids.iter().for_each(|id| out.extend_from_slice(&id.to_le_bytes()));
    }
}

pub fn info(id: u32, name: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(TYPICAL_INFO_BYTES);
    write_frame(
        &mut out,
        OP_INFO,
        &[&id.to_le_bytes(), &[name.len() as u8], name.as_bytes()],
    );
    out
}

pub fn use_result(out: &mut Vec<u8>, seq: u32, outcome: u16, balance: u64) {
    write_frame(
        out,
        OP_USE_RESULT,
        &[&seq.to_le_bytes(), &outcome.to_le_bytes(), &balance.to_le_bytes()],
    );
}

pub fn hotspot(out: &mut Vec<u8>, tick: u32, (x, y): (f32, f32), radius: f32) {
    write_frame(
        out,
        OP_HOTSPOT,
        &[
            &tick.to_le_bytes(),
            &x.to_le_bytes(),
            &y.to_le_bytes(),
            &radius.to_le_bytes(),
        ],
    );
}

pub fn reject(out: &mut Vec<u8>, op: u8, reason: u8) {
    write_frame(out, OP_REJECT, &[&[op, reason]]);
}

pub fn food_in_cell(out: &mut Vec<u8>, column: u8, row: u8, food: impl Iterator<Item = (u16, u8, u8)>) {
    let spots: Vec<u8> = food.flat_map(|(id, x, y)| [id as u8, (id >> 8) as u8, x, y]).collect();
    let count = spots.len() as u16 / 4;
    write_frame(out, OP_FOOD_IN_CELL, &[&[column, row], &count.to_le_bytes(), &spots]);
}

pub fn food_removed(food: u16, eater: u32) -> SmallFrame {
    small_frame(OP_FOOD_REMOVED, &[&food.to_le_bytes(), &eater.to_le_bytes()])
}

pub fn food_added(food: u16, x: u16, y: u16) -> SmallFrame {
    small_frame(
        OP_FOOD_ADDED,
        &[&food.to_le_bytes(), &x.to_le_bytes(), &y.to_le_bytes()],
    )
}

pub fn progress(out: &mut Vec<u8>, creature: &Creature) {
    let genes = &creature.genes;
    let level = creature.level();
    let food_percent = genes.food_percent();
    let level_starts_at = food_for_level(level, food_percent);
    let next_level_at = food_for_level((level + 1).min(MAX_LEVEL), food_percent);
    let pending_evolution = creature.pending_evolution().map_or(0, |evolution| evolution as u8);
    let damage_factor = creature.damage_factor();
    let strengths =
        |offer: PartOffer| [0, 1, 2, 3].map(|side| genes.strength_before_and_after(offer, side, damage_factor));
    let strengths = if genes.has_offer() {
        genes.offer.map(strengths).as_flattened().as_flattened().to_vec()
    } else {
        vec![]
    };
    write_frame(
        out,
        OP_PROGRESS,
        &[
            &creature.eaten.to_le_bytes(),
            &level_starts_at.to_le_bytes(),
            &next_level_at.to_le_bytes(),
            &[genes.food_toward_offer, FOOD_PER_OFFER],
            &offer_fields(genes, genes.offer[0]),
            &offer_fields(genes, genes.offer[1]),
            &[pending_evolution],
            &strengths,
        ],
    );
}

fn offer_fields(genes: &Genes, offer: PartOffer) -> [u8; 5] {
    let power_percent = if offer.kind == 0 {
        0
    } else {
        (power_of_rarity(offer.rarity) * 100.0).round() as u16
    };
    let [low, high] = power_percent.to_le_bytes();
    [offer.kind, offer.rarity, low, high, genes.open_sides(offer)]
}

pub fn appearance(id: u32, genes: &Genes) -> SmallFrame {
    let sides = genes
        .sides
        .map(|part| [part.kind | part.rarity << 4, (part.power * 50.0).round() as u8]);
    small_frame(
        OP_APPEARANCE,
        &[
            &id.to_le_bytes(),
            sides.as_flattened(),
            &[genes.diet, genes.perk],
            &genes.traits,
            &[genes.generation],
        ],
    )
}

pub fn health(out: &mut Vec<u8>, points: u16, full: u16) {
    write_frame(out, OP_HEALTH, &[&points.to_le_bytes(), &full.to_le_bytes()]);
}

pub fn hit(attacker: u32, target: u32, strike: &Strike, health_left: f32) -> SmallFrame {
    let details = [
        strike.part,
        strike.side,
        strike.damage.round().clamp(1.0, 255.0) as u8,
        strike.blocked as u8,
        (health_left.clamp(0.0, 1.0) * 100.0).ceil() as u8,
    ];
    small_frame(
        OP_HIT,
        &[
            &attacker.to_le_bytes(),
            &target.to_le_bytes(),
            &details,
            &(strike.x.max(0.0) as u16).to_le_bytes(),
            &(strike.y.max(0.0) as u16).to_le_bytes(),
        ],
    )
}

pub fn bounce(dx: f32, dy: f32) -> SmallFrame {
    small_frame(OP_BOUNCE, &[&dx.to_le_bytes(), &dy.to_le_bytes()])
}

pub fn death(who: u32, killer: u32) -> SmallFrame {
    small_frame(OP_DEATH, &[&who.to_le_bytes(), &killer.to_le_bytes()])
}

pub fn shot(shot: &Shot) -> SmallFrame {
    small_frame(
        OP_SHOT,
        &[
            &shot.shooter_id.to_le_bytes(),
            &(shot.x as u16).to_le_bytes(),
            &(shot.y as u16).to_le_bytes(),
            &shot.angle.to_le_bytes(),
        ],
    )
}

pub fn player_record(id: u32, (x, y): (f32, f32), flags: u8) -> [u8; RECORD_BYTES] {
    let mut record = [0; RECORD_BYTES];
    record[0..4].copy_from_slice(&id.to_le_bytes());
    record[4..8].copy_from_slice(&x.to_le_bytes());
    record[8..12].copy_from_slice(&y.to_le_bytes());
    record[12] = flags;
    record
}
