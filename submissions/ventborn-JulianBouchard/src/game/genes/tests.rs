use super::*;

fn feed_until_offer(genes: &mut Genes, rich: bool, rng: &mut Rng) {
    (0..FOOD_PER_OFFER).for_each(|_| genes.eat(rich, false, rng));
}

#[test]
fn enough_food_offers_two_different_parts_and_waits_for_a_choice() {
    let (mut g, mut rng) = (Genes::default(), Rng(3));
    (1..FOOD_PER_OFFER).for_each(|_| g.eat(false, false, &mut rng));
    assert!(!g.has_offer() && !g.choose_part(0, 0));
    g.eat(false, false, &mut rng);
    let offer = g.offer;
    assert!(g.has_offer() && offer[0].kind != offer[1].kind && offer[1].kind != 0);
    feed_until_offer(&mut g, true, &mut rng);
    assert_eq!(g.offer, offer);
    assert!(!g.choose_part(0, 4) && !g.choose_part(3, 0) && g.choose_part(1, 2));
    assert_eq!(
        (g.sides[2].kind, g.food_toward_offer, g.has_offer()),
        (offer[1].kind, 0, false)
    );
}

#[test]
fn a_used_side_only_accepts_the_same_part_which_makes_it_stronger() {
    let mut g = Genes {
        offer: [PartOffer { kind: 1, rarity: 0 }, PartOffer { kind: 2, rarity: 0 }],
        ..Default::default()
    };
    assert!(g.choose_part(0, 0));
    g.offer = [PartOffer { kind: 2, rarity: 0 }, PartOffer { kind: 1, rarity: 0 }];
    assert!(!g.choose_part(0, 0) && g.choose_part(1, 0));
    assert_eq!(
        g.sides[0],
        Part {
            kind: 1,
            power: 1.35,
            rarity: 0
        }
    );
}

#[test]
fn offers_always_fit_however_long_a_creature_lives() {
    let mut rng = Rng(9);
    for _ in 0..300 {
        let mut g = Genes::default();
        for _ in 0..400 {
            feed_until_offer(&mut g, false, &mut rng);
            assert!(g.offer.iter().all(|c| c.kind == 0 || g.open_sides(*c) != 0));
            if g.has_offer() {
                g.choose_part_automatically(&mut rng);
            }
            assert!(!g.has_offer());
        }
        assert!(g.sides.iter().all(|p| p.kind != 0 && p.power == MAX_POWER));
    }
}

#[test]
fn a_side_at_maximum_power_only_accepts_a_better_rarity() {
    let strongest = Part {
        kind: 3,
        power: MAX_POWER,
        rarity: 2,
    };
    let g = Genes {
        sides: [strongest; 4],
        ..Default::default()
    };
    assert_eq!(
        [0, 2, 3].map(|rarity| g.open_sides(PartOffer { kind: 3, rarity })),
        [0, 0, 15]
    );
    assert_eq!(
        g.sides_with(PartOffer { kind: 3, rarity: 3 }, 1)[1],
        Part { rarity: 3, ..strongest }
    );
}

#[test]
fn an_egg_inherits_one_part_at_half_its_extra_power() {
    let mut g = Genes {
        diet: 2,
        perk: 1,
        traits: [1; 4],
        generation: 1,
        player_chooses: true,
        ..Default::default()
    };
    assert!(g.next_generation(4).is_some() && g.next_generation(0).unwrap().sides == [Part::default(); 4]);
    g.sides[2] = Part {
        kind: 1,
        power: 3.0,
        rarity: 5,
    };
    assert!(g.next_generation(0).is_none() && g.next_generation(4).is_none() && g.next_generation(255).is_none());
    let child = g.next_generation(2).unwrap();
    assert_eq!(
        child.sides,
        [
            Part::default(),
            Part::default(),
            Part {
                kind: 1,
                power: 2.0,
                rarity: 5
            },
            Part::default()
        ]
    );
    assert_eq!(
        (
            child.diet,
            child.perk,
            child.traits,
            child.generation,
            child.player_chooses
        ),
        (0, 0, [0; 4], 2, true)
    );
}

#[test]
fn meat_gives_weapons_and_plants_give_protection() {
    for (meat, kinds) in [(true, MEAT_PARTS), (false, PLANT_PARTS)] {
        let (mut g, mut rng) = (Genes::default(), Rng(8));
        (0..10).for_each(|_| g.eat(false, meat, &mut rng));
        assert!(g.offer.iter().all(|c| kinds.contains(&c.kind)));
    }
}

#[test]
fn the_soup_gives_four_trait_points_once() {
    let mut g = Genes::default();
    for unfair in [[4, 0, 0, 0], [3, 3, 0, 0], [2, 1, 0, 0], [255, 255, 3, 3], [0; 4]] {
        assert!(!g.take_soup_traits(unfair) && g.traits == [0; 4]);
    }
    assert!(g.take_soup_traits([3, 1, 0, 0]) && !g.take_soup_traits([0, 0, 3, 1]));
    assert_eq!(g.traits, [3, 1, 0, 0]);
}

#[test]
fn diets_decide_what_is_food_and_which_parts_turn_up() {
    let foods = |diet| {
        let g = Genes {
            diet,
            ..Default::default()
        };
        (g.eats(false), g.eats(true))
    };
    assert_eq!(
        [0, GRAZER, HUNTER, OMNIVORE].map(foods),
        [(true, true), (true, false), (false, true), (true, true)]
    );
    let mut rng = Rng(6);
    for (diet, never) in [(GRAZER, MEAT_PARTS.to_vec()), (HUNTER, vec![SHELL, SPINES])] {
        for _ in 0..200 {
            let mut g = Genes {
                diet,
                ..Default::default()
            };
            (0..10).for_each(|_| g.eat(false, diet == HUNTER, &mut rng));
            assert!(g.has_offer() && g.offer.iter().all(|c| !never.contains(&c.kind)));
        }
    }
    for _ in 0..200 {
        let mut g = Genes {
            diet: OMNIVORE,
            perk: 2,
            ..Default::default()
        };
        feed_until_offer(&mut g, false, &mut rng);
        assert!(g.offer.iter().all(|c| c.rarity > 0));
    }
}

#[test]
fn bloom_food_never_gives_common_parts() {
    let mut rng = Rng(4);
    for _ in 0..500 {
        let mut g = Genes::default();
        feed_until_offer(&mut g, true, &mut rng);
        assert!(g.offer.iter().all(|c| c.rarity > 0));
    }
}
