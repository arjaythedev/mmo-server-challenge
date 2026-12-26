//! Teams: auto-assign at join, and the opt-in TEAM_PICK.

pub const TEAMS: usize = 4;
/// TEAM_PICK counts up to this many ticks after the join.
pub const TEAM_PICK_WINDOW: u32 = 100;

/// The team with the fewest players; ties go to the lowest index.
pub fn assign_team(counts: &[u32; TEAMS]) -> u8 {
    (0..TEAMS).min_by_key(|&t| counts[t]).unwrap_or(0) as u8
}

/// A TEAM_PICK at `tick` names a real team and comes within 100 ticks of the join.
pub fn team_pick_allowed(joined: u32, tick: u32, team: u8) -> bool {
    (team as usize) < TEAMS && tick.wrapping_sub(joined) <= TEAM_PICK_WINDOW
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assign_team_fewest_ties_lowest() {
        assert_eq!(assign_team(&[0, 0, 0, 0]), 0);
        assert_eq!(assign_team(&[1, 0, 0, 0]), 1);
        assert_eq!(assign_team(&[1, 1, 0, 0]), 2);
        assert_eq!(assign_team(&[2, 2, 2, 1]), 3);
        assert_eq!(assign_team(&[5, 3, 3, 4]), 1);
        assert_eq!(assign_team(&[u32::MAX; 4]), 0);
    }

    #[test]
    fn invalid_team_pick_ignored() {
        assert!(!team_pick_allowed(10, 10, 4));
        assert!(!team_pick_allowed(10, 10, 255));
        assert!(!team_pick_allowed(10, 111, 0));
        assert!(team_pick_allowed(10, 110, 3));
        assert!(team_pick_allowed(10, 10, 0));
    }
}
