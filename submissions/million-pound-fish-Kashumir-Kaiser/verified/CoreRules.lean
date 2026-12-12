import Lean

/-! Frozen integer constants and Boolean rule decisions.
The distance comparisons are inputs, produced by exact f32 kernels. These
proofs deliberately do not model IEEE-754, the Rust server, or C codegen. -/
namespace MpfCore

def worldSize : Nat := 10000
def tickHz : Nat := 20
def speed : Nat := 100
def stepUnits : Nat := speed / tickHz
def cellSize : Nat := 25
def gridSide : Nat := 400
def layers : Nat := 4
def nearRadius : Nat := 50
def entryRadius : Nat := 150
def keepRadius : Nat := 155
def phaseCount : Nat := 4
def nearSq : Nat := nearRadius * nearRadius
def entrySq : Nat := entryRadius * entryRadius
def keepSq : Nat := keepRadius * keepRadius
def dgramMax : Nat := 1400
def dataHeader : Nat := 21
def stateHeader : Nat := 9
def recordBytes : Nat := 13

theorem grid_covers_world : cellSize * gridSide = worldSize := by decide
theorem step_matches_contract : stepUnits = 5 := by decide
theorem radii_ordered : nearSq < entrySq ∧ entrySq < keepSq := by decide
theorem grid_keys_fit_20_bits : phaseCount * gridSide * gridSide < 2^20 := by decide

def emits (self outer entry known : Bool) : Bool :=
  !self && outer && (entry || known)

theorem no_self (outer entry known : Bool) :
    emits true outer entry known = false := by
  cases outer <;> cases entry <;> cases known <;> rfl

theorem no_outside (self entry known : Bool) :
    emits self false entry known = false := by
  cases self <;> cases entry <;> cases known <;> rfl

theorem unknown_requires_entry (self outer : Bool) :
    emits self outer false false = false := by
  cases self <;> cases outer <;> rfl

theorem known_retained (entry : Bool) :
    emits false true entry true = true := by
  cases entry <;> rfl

theorem near_emits (known : Bool) :
    emits false true true known = true := by
  cases known <;> rfl

/-- The stable subject phase is due once per four successive ticks.
This is arithmetic on natural tick numbers; wrapping u32 is a separate
implementation obligation. -/
theorem due_within_four (tick id : Nat) :
    ∃ offset : Nat, offset < phaseCount ∧ (tick + offset) % phaseCount = id % phaseCount := by
  unfold phaseCount
  refine ⟨(id % 4 + 4 - tick % 4) % 4, ?_, ?_⟩
  · exact Nat.mod_lt _ (by decide)
  · omega

def stateCapacity (room : Nat) : Nat := (room - stateHeader) / recordBytes

theorem state_frame_fits (room : Nat) (h : stateHeader ≤ room) :
    stateHeader + recordBytes * stateCapacity room ≤ room := by
  unfold stateCapacity stateHeader recordBytes at *
  omega

theorem empty_datagram_capacity : stateCapacity (dgramMax - dataHeader) = 105 := by decide

/-! Conservative rectangle bounds: the caller establishes the component
bounds for its distance arithmetic. This theorem does not model IEEE-754. -/
theorem rectangle_accept (dx dy maxX maxY r : Nat)
    (hx : dx ≤ maxX) (hy : dy ≤ maxY)
    (h : maxX * maxX + maxY * maxY ≤ r) :
    dx * dx + dy * dy ≤ r := by
  have hxx : dx * dx ≤ maxX * maxX := Nat.mul_le_mul hx hx
  have hyy : dy * dy ≤ maxY * maxY := Nat.mul_le_mul hy hy
  omega

theorem rectangle_reject (dx dy minX minY r : Nat)
    (hx : minX ≤ dx) (hy : minY ≤ dy)
    (h : r < minX * minX + minY * minY) :
    r < dx * dx + dy * dy := by
  have hxx : minX * minX ≤ dx * dx := Nat.mul_le_mul hx hx
  have hyy : minY * minY ≤ dy * dy := Nat.mul_le_mul hy hy
  omega

-- The emitter is intentionally small and readable. Its C operations are
-- regression-tested, not proved to refine Lean or the native compiler.
def cDefine (key : String) (n : Nat) : String :=
  "#define MPF_" ++ key ++ " " ++ toString n ++ "u"

def renderHeader : String :=
  String.intercalate "\n" [
    "/* Lean CoreRules.lean output; verify with tools/verify-core.sh. */",
    "#ifndef MPF_CORE_RULES_H",
    "#define MPF_CORE_RULES_H",
    "#include <stdint.h>",
    "#include <stddef.h>",
    cDefine "WORLD_SIZE" worldSize,
    cDefine "TICK_HZ" tickHz,
    cDefine "SPEED" speed,
    cDefine "STEP" stepUnits,
    cDefine "CELL" cellSize,
    cDefine "GRID" gridSide,
    cDefine "LAYERS" layers,
    cDefine "NEAR" nearRadius,
    cDefine "ENTRY" entryRadius,
    cDefine "KEEP" keepRadius,
    cDefine "PHASES" phaseCount,
    cDefine "NEAR_SQ" nearSq,
    cDefine "ENTRY_SQ" entrySq,
    cDefine "KEEP_SQ" keepSq,
    cDefine "DGRAM_MAX" dgramMax,
    cDefine "DATA_HDR" dataHeader,
    cDefine "STATE_HDR" stateHeader,
    cDefine "STATE_RECORD" recordBytes,
    "typedef struct { uint16_t outer, entry; } mpf_masks;",
    "",
    "/* Per-lane selection. 'known' is stable identity membership, not a slot. */",
    "static inline uint16_t mpf_visible_mask(uint16_t outer, uint16_t entry,",
    "                                      uint16_t known, uint16_t self) {",
    "    return (uint16_t)(outer & (entry | known) & (uint16_t)~self);",
    "}",
    "",
    "static inline size_t mpf_state_capacity(size_t room) {",
    "    return room < MPF_STATE_HDR ? 0 : (room - MPF_STATE_HDR) / MPF_STATE_RECORD;",
    "}",
    "",
    "/* n <= 16; only finite authoritative positions. Compile with",
    " * -fno-fast-math -ffp-contract=off to retain the Rust operation order. */",
    "static inline mpf_masks mpf_aoi_scalar(const float *xs, const float *ys,",
    "    size_t n, float px, float py, float r2) {",
    "    mpf_masks m = {0, 0};",
    "    for (size_t i = 0; i < n; ++i) {",
    "        float dx = xs[i] - px, dy = ys[i] - py;",
    "        float d = dx * dx + dy * dy;",
    "        if (d <= r2) {",
    "            uint16_t bit = (uint16_t)(1u << i);",
    "            m.outer |= bit;",
    "            if (d <= (float)MPF_ENTRY_SQ) m.entry |= bit;",
    "        }",
    "    }",
    "    return m;",
    "}",
    "",
    "/* Full-vector kernels only; caller must check CPU/OS feature support and",
    " * provide 8 or 16 readable floats in each coordinate array. */",
    "#if defined(__x86_64__) && (defined(__GNUC__) || defined(__clang__))",
    "#include <immintrin.h>",
    "#define MPF_X86_SIMD 1",
    "__attribute__((target(\"avx2\")))",
    "static inline mpf_masks mpf_aoi8(const float *xs, const float *ys,",
    "    float px, float py, float r2) {",
    "    __m256 dx = _mm256_sub_ps(_mm256_loadu_ps(xs), _mm256_set1_ps(px));",
    "    __m256 dy = _mm256_sub_ps(_mm256_loadu_ps(ys), _mm256_set1_ps(py));",
    "    __m256 d = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));",
    "    uint16_t outer = (uint16_t)_mm256_movemask_ps(_mm256_cmp_ps(d, _mm256_set1_ps(r2), _CMP_LE_OQ));",
    "    uint16_t entry = (uint16_t)_mm256_movemask_ps(_mm256_cmp_ps(d, _mm256_set1_ps((float)MPF_ENTRY_SQ), _CMP_LE_OQ));",
    "    return (mpf_masks){outer, (uint16_t)(entry & outer)};",
    "}",
    "",
    "__attribute__((target(\"avx512f\")))",
    "static inline mpf_masks mpf_aoi16(const float *xs, const float *ys,",
    "    float px, float py, float r2) {",
    "    __m512 dx = _mm512_sub_ps(_mm512_loadu_ps(xs), _mm512_set1_ps(px));",
    "    __m512 dy = _mm512_sub_ps(_mm512_loadu_ps(ys), _mm512_set1_ps(py));",
    "    __m512 d = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));",
    "    uint16_t outer = _mm512_cmp_ps_mask(d, _mm512_set1_ps(r2), _CMP_LE_OQ);",
    "    uint16_t entry = _mm512_cmp_ps_mask(d, _mm512_set1_ps((float)MPF_ENTRY_SQ), _CMP_LE_OQ);",
    "    return (mpf_masks){outer, (uint16_t)(entry & outer)};",
    "}",
    "#else",
    "#define MPF_X86_SIMD 0",
    "#endif",
    "#endif"
  ] ++ "\n"

end MpfCore

def main : IO Unit := IO.print MpfCore.renderHeader
