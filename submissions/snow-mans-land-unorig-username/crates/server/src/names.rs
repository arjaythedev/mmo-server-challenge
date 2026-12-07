//! Player names: sanitizing (docs/PROTOCOL.md HELLO) and the generated fallbacks (design 5.4).

const BASES: [&str; 6] = ["Frosty", "Sleet", "Slushy", "Icicle", "Mittens", "Yeti"];
const BLOCKLIST: &[&str] = &["fuck", "shit", "cunt", "nigger", "nigga", "faggot", "rape", "nazi", "hitler"];

pub fn generated(n: u32) -> String {
    format!("{}{}", BASES[n as usize % BASES.len()], n)
}

/// Strip disallowed bytes; a generated name when the result is empty, blocked or over 16 bytes.
pub fn sanitize(raw: &[u8], n: u32) -> String {
    let s: String = raw
        .iter()
        .filter(|b| b.is_ascii_alphanumeric() || matches!(**b, b' ' | b'_' | b'-' | b'.'))
        .map(|&b| b as char)
        .collect();
    let lower = s.to_ascii_lowercase();
    if s.is_empty() || s.len() > 16 || BLOCKLIST.iter().any(|w| lower.contains(w)) {
        generated(n)
    } else {
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_rules() {
        assert_eq!(sanitize(b"Al<ice>!_1 .-", 7), "Alice_1 .-");
        assert_eq!(sanitize(b"abcdefghijklmnop", 7), "abcdefghijklmnop");
        assert_eq!(sanitize(b"abcdefghijklmnopq", 7), generated(7));
        assert_eq!(sanitize(b"", 8), generated(8));
        assert_eq!(sanitize(b"!!!", 9), generated(9));
        assert_eq!(sanitize(b"xSHITx", 10), generated(10));
        assert_eq!(generated(0), "Frosty0");
        assert_eq!(generated(5), "Yeti5");
        assert_eq!(generated(6), "Frosty6");
    }
}
