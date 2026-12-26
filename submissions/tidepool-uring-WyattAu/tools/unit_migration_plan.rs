// The unit migration plan: the RecordOffset newtype enforced by the
// compiler across the three sites (the tail's span recording, send_tick's
// interpretation, the test's fixtures). The migration: ~1h.
//
// The type-level unit prevents the +2-byte shift bug class: the span
// boundaries in RECORD indices, the byte conversion at the iovec boundary.
//
// The current code: the tail pushes (k * 13, (k + cnt) * 13) as the byte
// offsets, send_tick treats them as records (cnt = (r1 - r0) / 13), and
// Span::Records::ptr_len does add(st) with (en - st) — three sites, one
// convention (bytes), but the test's fixtures pass record indices.
//
// The migration:
// 1. the tail: spans.push(Span::new(k, k + cnt)) — the record indices
// 2. send_tick: cnt = r1.count() - r0.count() — the record count
// 3. Span::Records::ptr_len: add(st.count() * 13), len (en.count() - st.count()) * 13
// 4. the test's fixtures: spans = vec![(0, 40), (40, 54)] — the record indices
// 5. the e2e test: un-ignored, the parse asserts the correct ids
//
// The newtype:
// pub struct RecordSpan { pub start: u32, pub end: u32 } // the record indices
// impl RecordSpan {
//     pub fn count(&self) -> u32 { self.end - self.start }
//     pub fn byte_start(&self) -> usize { (self.start * 13) as usize }
//     pub fn byte_len(&self) -> usize { (self.count() * 13) as usize }
// }
//
// The Out: shared: Option<Span> where Span::Records takes RecordSpan.
// The compile error when the raw u32 is passed instead of RecordSpan.
//
// The migration steps:
// 1. add the RecordSpan type to udp.rs
// 2. change the View.spans: Vec<(u32, u32)> -> Vec<RecordSpan>
// 3. change the tail's push: RecordSpan::new(k, k + cnt)
// 4. change the send_tick: the spans param: &[RecordSpan]
// 5. change the Span::Records: the ptr_len uses the RecordSpan's methods
// 6. change the test's fixtures: (0, 40), (40, 54) — the record indices
// 7. the e2e test: the parse asserts the correct ids
// 8. the conformance: the flag on, the vis checks
// 9. the commit: the migration + the un-ignored test
//
// The compile errors during the migration: the type system catching the
// wrong-unit usage — the compiler IS the migration's enforcement.
