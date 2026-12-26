// The journal reads this same table. All entry decisions use account records
// that are earned on the server, never the fish in a transferable creel.
use super::{FirstFish, Gear};
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Deserialize)]
struct Workshop { lessons: u8, seals: u8 }
#[derive(Deserialize)]
struct Stage { rank: u8, blank: u8, line: u8, seals: u8, skills: usize, guardians: u32 }
#[derive(Deserialize)]
struct Rules { workshop: [Workshop; 4], stages: [Stage; 5], skill_xp: u16 }

fn rules() -> &'static Rules {
    static RULES: OnceLock<Rules> = OnceLock::new();
    RULES.get_or_init(|| serde_json::from_str(include_str!("../../../../web/expedition.json")).expect("expedition catalog"))
}

impl Gear {
    fn chapters(&self, first: u8) -> u8 {
        (first..first+4).filter(|&id| self.master_quests.completed(id)).count() as u8
    }
    pub(super) fn workshop_access(&self, level: u8) -> Result<(), &'static str> {
        let w = rules().workshop.get(level as usize).ok_or("Fully upgraded.")?;
        if self.chapters(1) < w.lessons {return Err("Finish the first lesson at any island school.");}
        if self.chapters(9) < w.seals {return Err("Earn a training seal by completing chapter 3 of any school.");}
        Ok(())
    }
    pub(super) fn depth_access(&self, zone: u8) -> Result<(), &'static str> {
        let r = rules();
        let stage = r.stages.get(zone as usize).ok_or("Outside the trench.")?;
        if self.first_fish != FirstFish::Complete {return Err("Report your first catch to a village head.");}
        if self.chapters(9) < stage.seals {
            return Err(if stage.seals==1 {"Finish chapter 3 of an island school for your first seal."}
                       else {"Earn a second school's seal by finishing its third chapter."});
        }
        if (self.bosses.cleared() & 15).count_ones() < stage.guardians {
            return Err("Complete chapter 5 and defeat a school guardian.");
        }
        if self.progression.rank < stage.rank {
            return Err(["", "Reach Apprentice in the Angler ledger.", "Reach Adept in the Angler ledger.",
                        "Reach Master in the Angler ledger.", "Reach Grandmaster in the Angler ledger."][stage.rank as usize]);
        }
        if self.blank < stage.blank || self.line < stage.line {
            return Err("Upgrade the blank and line. See the trench requirements in Quests.");
        }
        if self.progression.technique_xp.iter().filter(|&&xp|xp>=r.skill_xp).count() < stage.skills {
            return Err("Train your techniques in completed catches. Check proficiency in Skills.");
        }
        for band in 0..zone {
            if !crate::species::charted(self.ecology_seen,band) {
                return Err(["First land a fish on the Sunlit shelf.", "First land a fish in the Kelp gardens.",
                            "First land a fish on the Twilight reef.", "First land a fish in the Abyssal basin."][band as usize]);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
impl Gear {
    // Fixtures for isolated encounter tests, never used in a running server.
    pub(super) fn qualify_for_depths(&mut self) {
        self.first_fish=FirstFish::Complete;
        self.blank=4;
        self.line=3;
        self.progression.rank=4;
        self.progression.technique_xp[..2].fill(10);
        for id in [1,2,9,10]{self.master_quests.test_complete(id);}
        self.bosses.clear(crate::bosses::definition(1).unwrap());
        for id in [42,44,46,48]{crate::species::discover(&mut self.species_seen,&mut self.ecology_seen,id);}
    }
}

#[test]
fn each_depth_requires_real_previous_landings() {
    let mut g=Gear::default();
    g.first_fish=FirstFish::Complete;
    g.blank=4;g.line=4;
    g.bag.push((1_000_000,10000,17));
    assert!(g.workshop_access(2).is_err());
    assert!(g.depth_access(0).is_err());
    assert!(g.depth_access(4).is_err());
    g.qualify_for_depths();
    g.ecology_seen=0;
    for (zone,id) in [43,45,47,49].into_iter().enumerate(){
        assert!(g.depth_access(zone as u8).is_ok());
        assert!(g.depth_access(zone as u8+1).is_err());
        crate::species::discover(&mut g.species_seen,&mut g.ecology_seen,id);
    }
    assert!(g.depth_access(4).is_ok());
    g.progression.rank=3;assert!(g.depth_access(4).is_err());
    g.progression.rank=4;g.progression.technique_xp[1]=9;assert!(g.depth_access(4).is_err());
    g.progression.technique_xp[1]=10;g.bosses=Default::default();assert!(g.depth_access(4).is_err());
}
