//! Pre-encoded 32-byte `S_INFO` wire rows (V5-1.8 / OPT-08).
//!
//! Each player's INFO frame `[u16 len][u8 S_INFO][u32 id][u8 name_len][name]`
//! is encoded once at join time into a 32-byte-aligned `InfoRow`. Names up to
//! 23 UTF-8 bytes stay inline (`total <= 32`); longer names encode to all
//! zeros (`body_len == 0`) and fall back to the dynamic wire encoder.

use tide::proto::*;

/// One pre-encoded `S_INFO` frame; `[0..2]` holds the wire body length
/// (`0` = overflow escape sentinel for names whose frame exceeds 32 bytes).
#[repr(C, align(32))]
#[derive(Clone, Copy, Default)]
pub struct InfoRow(pub(crate) [u8; 32]);

impl InfoRow {
    #[inline]
    pub fn encode(id: u32, name: &str) -> Self {
        let n = name.len();
        // Frame total is 8 + n bytes; cap inline names at 23 bytes so the
        // requested 23/24 inline-vs-escape boundary holds with one byte spare.
        if 9 + n > 32 || n > u8::MAX as usize {
            return InfoRow::default();
        }
        let mut row = InfoRow([0u8; 32]);
        let body_len = (6 + n) as u16;
        row.0[0..2].copy_from_slice(&body_len.to_le_bytes());
        row.0[2] = S_INFO;
        row.0[3..7].copy_from_slice(&id.to_le_bytes());
        row.0[7] = n as u8;
        row.0[8..8 + n].copy_from_slice(name.as_bytes());
        row
    }

    #[inline]
    pub fn body_len(&self) -> usize {
        u16::from_le_bytes([self.0[0], self.0[1]]) as usize
    }
}

/// Emit all `S_INFO` frames for `enters` in order, preferring the pre-encoded
/// 32-byte grid-order row copy and prefetching 8 entries ahead on x86_64.
pub fn emit_enters_grid(out: &mut Vec<u8>, enters: &[u32], info_rows: &[InfoRow], items: &[u32], ids: &[u32], names: &[String]) {
    out.reserve(enters.len().saturating_mul(32));
    for (idx, &q) in enters.iter().enumerate() {
        #[cfg(target_arch = "x86_64")]
        if idx + 8 < enters.len() {
            let q8 = enters[idx + 8] as usize;
            if q8 < info_rows.len() {
                unsafe {
                    std::arch::x86_64::_mm_prefetch::<{ std::arch::x86_64::_MM_HINT_T0 }>(
                        info_rows.as_ptr().add(q8) as *const i8,
                    );
                }
            }
        }
        let q = q as usize;
        if q < info_rows.len() {
            let row = info_rows[q];
            let body_len = row.body_len();
            if body_len > 0 {
                let total = body_len + 2;
                debug_assert!(total >= 8 && total <= 32);
                out.reserve(32);
                unsafe {
                    let old_len = out.len();
                    std::ptr::copy_nonoverlapping(row.0.as_ptr(), out.as_mut_ptr().add(old_len), 32);
                    out.set_len(old_len + total);
                }
                continue;
            }
        }
        let q = items[q] as usize;
        let a = begin(out, S_INFO);
        out.u32(ids[q]).str(&names[q]);
        end(out, a);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wire(id: u32, name: &str) -> Vec<u8> {
        let mut out = Vec::new();
        let a = begin(&mut out, S_INFO);
        out.u32(id).str(name);
        end(&mut out, a);
        out
    }

    #[test]
    fn matches_wire_encoder_all_name_lengths() {
        let mut names: Vec<String> = (0..=40).map(|n| "a".repeat(n)).collect();
        // Multibyte UTF-8 names across and around the inline boundary.
        for unit in ["é", "🌊", "a🦀b", "ñ"] {
            names.push(unit.to_string());
            for reps in 1..=12 {
                names.push(unit.repeat(reps));
            }
        }
        for (i, name) in names.iter().enumerate() {
            let id = 100 + i as u32;
            let expected = wire(id, name);
            let row = InfoRow::encode(id, name);
            if 9 + name.len() <= 32 {
                assert!(row.body_len() > 0, "len {} should encode inline", name.len());
                assert_eq!(row.body_len() + 2, expected.len(), "body_len matches wire for len {}", name.len());
                assert_eq!(&row.0[..expected.len()], &expected[..], "inline bytes differ for len {}", name.len());
                assert_eq!(row.0[0..2], expected[0..2], "wire len field mismatch for len {}", name.len());
            } else {
                assert_eq!(row.body_len(), 0, "len {} should escape", name.len());
                assert_eq!(row.0, [0u8; 32]);
            }
            let mut got = Vec::new();
            emit_enters_grid(&mut got, &[0], std::slice::from_ref(&row), &[0], &[id], std::slice::from_ref(name));
            assert_eq!(got, expected, "emit mismatch for name len {}", name.len());
        }
        // Exact 23 vs 24 boundary.
        assert!(InfoRow::encode(1, &"a".repeat(23)).body_len() > 0);
        assert_eq!(InfoRow::encode(1, &"a".repeat(24)).body_len(), 0);
    }

    #[test]
    fn emit_enters_mixed_lengths_matches_wire() {
        let mut names = Vec::new();
        let mut ids = Vec::new();
        let mut rows = Vec::new();
        let lens = [0usize, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 18, 20, 21, 22, 23, 24, 40];
        for (i, &len) in lens.iter().enumerate() {
            let name = if i == 5 {
                "ééé".to_string() // 6 bytes, multibyte
            } else if i == 11 {
                "a🦀b".repeat(3) // 18 bytes, multibyte
            } else {
                format!("p{}", "x".repeat(len.saturating_sub(1))).chars().take(len.min(32)).collect()
            };
            let name = if name.len() == len { name } else { "a".repeat(len) };
            let id = 1000 + i as u32;
            names.push(name.clone());
            ids.push(id);
            rows.push(InfoRow::encode(id, &name));
        }
        // Scramble enters so inline + escape + prefetch-ahead all mix.
        let enters: Vec<u32> = (0..lens.len() as u32).rev().collect();
        let mut expected = Vec::new();
        for &q in &enters {
            expected.extend_from_slice(&wire(ids[q as usize], &names[q as usize]));
        }
        let items: Vec<u32> = (0..lens.len() as u32).collect();
        let mut got = Vec::new();
        emit_enters_grid(&mut got, &enters, &rows, &items, &ids, &names);
        assert_eq!(got, expected);
        // Empty enter list is a no-op.
        let mut empty = Vec::new();
        emit_enters_grid(&mut empty, &[], &rows, &items, &ids, &names);
        assert!(empty.is_empty());
    }
}
