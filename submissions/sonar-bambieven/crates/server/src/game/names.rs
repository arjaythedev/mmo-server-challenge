//! Player names: profanity filter and random sub names (docs/requirements/start-card.md).
//!
//! Bad words come from the `rustrict` crate (customer, 2026-12-16: no word list of our own in the entry); the client's
//! start card checks first with the `obscenity` package. Join path only: nothing here runs per tick.

use rustrict::{CensorStr, Type};

/// Moderate or severe profanity, slurs, sexual or mean words; mild ones ("hell", "crap") pass.
fn blocked(s: &str) -> bool {
    s.is(Type::INAPPROPRIATE & Type::MODERATE_OR_HIGHER)
}

/// True when `name` is moderately or severely inappropriate (look-alikes and spacing included), by the
/// `rustrict` crate's word list. A camelCase name is also checked with its words split ("BadWord" as "Bad Word").
pub fn is_bad(name: &str) -> bool {
    if blocked(name) {
        return true;
    }
    let mut split = String::with_capacity(name.len() + 8);
    let mut prev_lower = false;
    for ch in name.chars() {
        if ch.is_ascii_uppercase() && prev_lower {
            split.push(' ');
        }
        prev_lower = ch.is_ascii_lowercase();
        split.push(ch);
    }
    split != name && blocked(&split)
}

const ADJ: [&str; 16] = [
    "Silent", "Quiet", "Swift", "Bold", "Dark", "Deep", "Cold", "Brave", "Rusty", "Misty", "Salty", "Lucky", "Grim", "Calm", "Wild", "Sly",
];
const CREATURE: [&str; 16] = [
    "Marlin", "Kraken", "Narwhal", "Orca", "Dolphin", "Manta", "Squid", "Octopus", "Turtle", "Shark", "Seal", "Eel", "Walrus", "Lobster", "Anemone",
    "Grouper",
];

/// Random-looking two-word sub name ("Silent Marlin", at most 16 chars), deterministic from the player id.
pub fn sub_name(id: u32) -> String {
    let h = id.wrapping_mul(2_654_435_761).rotate_left(13) ^ id.wrapping_mul(40_503);
    format!("{} {}", ADJ[(h & 15) as usize], CREATURE[((h >> 8) & 15) as usize])
}

/// Clean a HELLO name: keep letters, digits, space, `_ - .`; blank, over 16 bytes or bad words give a sub name.
pub fn clean(name: &str, id: u32) -> String {
    let n: String = name.trim().chars().filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.')).collect();
    let n = n.trim();
    if n.is_empty() || n.len() > 16 || is_bad(name) || is_bad(n) {
        sub_name(id)
    } else {
        n.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Test inputs are ROT13 so the source carries no profanity in plain text.
    fn rot13(s: &str) -> String {
        s.chars()
            .map(|c| match c {
                'a'..='z' => (((c as u8 - b'a' + 13) % 26) + b'a') as char,
                'A'..='Z' => (((c as u8 - b'A' + 13) % 26) + b'A') as char,
                _ => c,
            })
            .collect()
    }

    #[test]
    fn bad_names_are_rejected() {
        for n in [
            "shpx", "SHPX", "s h p x", "s.h.p.x", "s_h-p.x", "shhhpx", "$uvg", "fu1g", "5u1g", "o1gpu", "Ovt Pbpx", "OvtPbpx", "p0px", "q1px", "qvpxurnq", "kkShpxkk", "a1ttre", "c0ea", "n$$ubyr", "phag", "p h a g", "Nff", "FhcreNff", "zbgure shpxre",
        ] {
            let n = rot13(n);
            assert!(is_bad(&n), "{n} should be bad");
            assert_eq!(clean(&n, 7), sub_name(7), "{n}");
        }
    }

    #[test]
    fn ordinary_names_pass() {
        for n in [
            "Scunthorpe", "Grasshopper", "Cockpit", "Kraken 7", "Assassin", "Classic", "Passenger", "Nigeria", "Penistone",
            "As", "Titan", "Dickens", "Analyst", "Hello World", "Marlin", "Silent Marlin", "Captain_Nemo", "mira.k",
        ] {
            assert!(!is_bad(n), "{n} should pass");
            assert_eq!(clean(n, 7), n);
        }
    }

    #[test]
    fn blank_or_long_gets_two_word_name() {
        for n in ["", "   ", "!!!", "ThisNameIsFarTooLongForTheLimit"] {
            let c = clean(n, 123);
            assert_eq!(c.split(' ').count(), 2, "{c}");
        }
        for id in 0..2000u32 {
            let s = sub_name(id);
            assert!(s.len() <= 16, "{s}");
            assert!(!is_bad(&s), "{s}");
        }
        assert_ne!(sub_name(1), sub_name(2));
    }

    #[test]
    fn ai_names_pass() {
        // every base name passes; a number suffix that reads as a bad word ("41", "69") is skipped by ai_name()
        let mut skipped = 0;
        for n in super::super::ai_pop::NAMES {
            assert!(!is_bad(n), "AI name {n} is blocked");
            for k in 0..100 {
                let full = format!("{n}{k}");
                if is_bad(&full) {
                    skipped += 1;
                } else if full.len() <= 16 {
                    assert_eq!(clean(&full, 9), full);
                }
            }
        }
        assert!(skipped < super::super::ai_pop::NAMES.len() * 10, "{skipped} AI names blocked");
    }
}
