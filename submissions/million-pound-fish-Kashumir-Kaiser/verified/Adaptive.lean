import Lean

/- Executable policy tables for game/current.rs. The Rust caller supplies
   the four Boolean observations. verify-core.sh compares the emitted
   source with the include! used in the simulation. -/
namespace Adaptive

def bit (b : Bool) : Nat := if b then 1 else 0

def key (eight six probe wins : Bool) : Nat :=
  bit eight + 2 * bit six + 4 * bit probe + 8 * bit wins

def choose (k : Nat) : Nat :=
  if k % 2 = 0 then 8
  else if k / 2 % 2 = 0 then (if k / 4 % 2 = 1 then 6 else 8)
  else if k / 8 % 2 = 1 then 6 else 8

def workerTable := (List.range 16).map choose

-- All 16 keys, including stale samples whose old elapsed time would win.
theorem lookup (eight six probe wins : Bool) :
    workerTable[key eight six probe wins]? =
      some (if eight && (if six then wins else probe) then 6 else 8) := by
  cases eight <;> cases six <;> cases probe <;> cases wins <;> decide

-- When the eight-worker reference is fresh, a missing six-worker
-- measurement has a slot in the next four visits to this same phase.
-- This assumes ordinary inline eligibility throughout those visits.
theorem resample (t : Nat) (oldWin : Bool) :
    ∃ j : Nat, j < 4 ∧ (t+4*j)%4 = t%4 ∧
      (t+4*j)/4%4 = (t+4*j)%4 ∧
      workerTable[key true false true oldWin]? = some 6 := by
  refine ⟨(t%4 + 4 - (t/4)%4)%4, ?_, ?_, ?_, ?_⟩
  · exact Nat.mod_lt _ (by decide)
  · rw [Nat.add_mul_mod_self_left]
  · rw [Nat.add_mul_div_left _ _ (by decide), Nat.add_mul_mod_self_left,
        Nat.add_mod_mod, ← Nat.mod_add_mod]
    have h : t / 4 % 4 ≤ t % 4 + 4 := by omega
    rw [Nat.add_comm (t / 4 % 4), Nat.sub_add_cancel h,
        Nat.add_mod_right, Nat.mod_mod]
  · simp [lookup]

def width (dy : Nat) : Nat := if dy = 4 then 3 else 4
def widths := (List.range 5).map width
theorem extentTable : widths = [4,4,4,4,3] := by decide

-- gap is the least possible separation of two 25-unit cells on one
-- axis. Under the 91-unit bound no eligible pair lies outside a row.
def gap (d : Nat) : Nat := 25 * (d-1)
theorem span (d : Nat) (small : gap d * gap d ≤ 8281) : d ≤ 4 := by
  by_cases ok : d ≤ 4
  · exact ok
  · have h : 100 ≤ gap d := by unfold gap; omega
    have hh := Nat.mul_le_mul h h
    omega

theorem covers (dx dy : Nat)
    (possible : gap dx * gap dx + gap dy * gap dy ≤ 8281) :
    dy < 5 ∧ dx ≤ width dy := by
  have hx := span dx (by omega)
  have hy := span dy (by omega)
  constructor
  · omega
  · unfold width
    split
    · by_cases ok : dx ≤ 3
      · exact ok
      · have ex : dx = 4 := by omega
        have ey : dy = 4 := by omega
        subst dx
        subst dy
        simp [gap] at possible
    · exact hx

-- Both the portable arithmetic and the saturated u64 implementation.
def limit : Nat := 18446744073709551615
def nextDebt (q a c : Nat) :=
  if c ≥ a then q - (c-a) else min limit (q + (a-c))

theorem recurrence (q a c : Nat) (fits : q ≤ limit) :
    nextDebt q a c = min limit (q+a-c) := by
  unfold nextDebt
  split <;> omega

def service (share served : Nat) (blocked : Bool) :=
  if blocked then min served share else share

-- The p-th update reads no other port's service.
def update (q arrivals served : Nat → Nat) (blocked : Nat → Bool)
    (share p : Nat) : Nat :=
  nextDebt (q p) (arrivals p) (service share (served p) (blocked p))

theorem isolated (q a s s' : Nat → Nat) (b : Nat → Bool) (cap p : Nat)
    (same : s p = s' p) :
    update q a s b cap p = update q a s' b cap p := by
  simp only [update, same]

theorem blockedPort (q a s : Nat → Nat) (b : Nat → Bool) (cap p : Nat)
    (blocked : b p = true) (stopped : s p = 0) (fits : q p ≤ limit) :
    update q a s b cap p = min limit (q p + a p) := by
  unfold update
  rw [recurrence _ _ _ fits]
  simp [service, blocked, stopped]

def peak (q cap : Nat) : List Nat → Nat
  | [] => q
  | a :: rest => max q (peak (nextDebt q a cap) cap rest)

theorem peakIncludesCurrent (q c : Nat) (xs : List Nat) : q ≤ peak q c xs := by
  cases xs with
  | nil => exact Nat.le_refl q
  | cons a rest => exact Nat.le_max_left q (peak (nextDebt q a c) c rest)

theorem peakIncludesNext (q c a : Nat) (xs : List Nat) :
    nextDebt q a c ≤ peak q c (a::xs) := by
  exact Nat.le_trans (peakIncludesCurrent (nextDebt q a c) c xs)
    (Nat.le_max_right q (peak (nextDebt q a c) c xs))

theorem stalledExample :
    let a := [1000000,1000000,1000000,1000000]
    let q := a.foldl (fun old n => nextDebt old n 0) 0
    q = 4000000 ∧ peak q 0 a = 8000000 := by decide

-- A resolved segment is kernel accepted or explicitly counted lost.
-- Retry, re-framing and assisting an idle owner retain the same suffix.
inductive Trace : List Nat → List Nat → List Nat → Prop where
  | start (xs : List Nat) : Trace xs [] xs
  | resolve {xs past batch rest : List Nat} : Trace xs past (batch ++ rest) →
      Trace xs (past ++ batch) rest
  | retry {xs past rest : List Nat} : Trace xs past rest → Trace xs past rest

theorem ordered {xs past rest : List Nat} (trace : Trace xs past rest) :
    past ++ rest = xs := by
  induction trace with
  | start => rfl
  | resolve _ ih => rw [List.append_assoc]; exact ih
  | retry _ ih => exact ih

theorem quiescent {xs past : List Nat} (trace : Trace xs past []) : past = xs := by
  simpa using ordered trace

-- Per-cell inputs include all incident directed weights. The order of
-- the contributions can change when slots are swapped or a crowd joins.
def approachLimit : Nat := 80000
def localByteLimit : Nat := 1048576

def sumWeights : List Nat → Nat
  | [] => 0
  | w :: ws => w + sumWeights ws

theorem weightOrder {xs ys : List Nat} (h : List.Perm xs ys) :
    sumWeights xs = sumWeights ys := by
  induction h with
  | nil => rfl
  | cons _ _ ih => simp only [sumWeights, ih]
  | swap _ _ _ => simp only [sumWeights]; omega
  | trans _ _ left right => exact left.trans right

def localAlert (prior : Nat) (near approaching : List Nat) : Bool :=
  let bytes := 13 * sumWeights near
  decide (approachLimit ≤ sumWeights approaching ∨
    (localByteLimit ≤ bytes ∧ prior < bytes))

theorem alertOrder {near near' approaching approaching' : List Nat}
    (prior : Nat) (hn : List.Perm near near') (ha : List.Perm approaching approaching') :
    localAlert prior near approaching = localAlert prior near' approaching' := by
  unfold localAlert
  rw [weightOrder hn, weightOrder ha]

theorem middleCell :
    let w := 2*142*141
    localAlert 0 [142*141] [w] = false ∧
    localAlert 0 [142*141] [w,w] = true := by decide

-- Within a sampling window recovery cannot clear an earlier short send.
def pressured : List Bool → Bool
  | [] => false
  | flag :: rest => flag || pressured rest

theorem recoveryKeepsPressure (xs ys : List Bool) :
    pressured (xs ++ (true :: ys)) = true := by
  induction xs with
  | nil => rfl
  | cons flag rest ih => simp [pressured, ih]

-- Model timer origins, not absolute deadlines. Runtime expiry tests
-- the unsigned elapsed distance from a live origin.
def trialInterval : Nat := 120
def elapsed (tick start : Nat) : Nat := (tick + 4294967296 - start) % 4294967296

inductive Route where
  | rejected | started | continued | inlineRoute

def admit (prior : Option Nat) (tick : Nat) : Route → Option Nat
  | .started => some tick
  | _ => prior

structure Window where
  tick : Nat
  offered : Nat
  accepted : Nat
  lost : Nat
  attempts : List Bool

def sample (origin : Option Nat) (w : Window) : Option Nat × Bool :=
  (if w.accepted < w.offered ∨ 0 < w.lost then some w.tick else origin,
   pressured w.attempts)

theorem rejectedKeepsOrigin (origin : Option Nat) (t : Nat) :
    admit origin t .rejected = origin := rfl

theorem startArmsGuard (origin : Option Nat) (t : Nat) :
    admit origin t .started = some t := rfl

theorem recoveredWindows (ws : List Window) (origin : Option Nat)
    (ok : ∀ w ∈ ws, w.offered ≤ w.accepted ∧ w.lost = 0) :
    ws.foldl (fun d w => (sample d w).1) origin = origin := by
  induction ws with
  | nil => rfl
  | cons w rest ih =>
    have hw := ok w (by simp)
    have same : (sample origin w).1 = origin := by
      simp [sample, Nat.not_lt.mpr hw.1, hw.2]
    simp only [List.foldl_cons, same]
    exact ih (fun v hv => ok v (by simp [hv]))

theorem lossOverridesRoute (w : Window) (origin : Option Nat) (decision : Route)
    (bad : w.accepted < w.offered ∨ 0 < w.lost) :
    (sample (admit origin w.tick decision) w).1 = some w.tick := by
  simp [sample, bad]

-- Under continuous eligibility and no loss each previous rejection
-- records exactly the phase tried. A fresh sweep has no other bits.
def phaseAt (start offset : Nat) : Nat := (start + offset) % 4
def available (start offset : Nat) : Bool :=
  !(((List.range offset).map (phaseAt start)).contains (phaseAt start offset))

theorem viableWithinSweep :
    ∀ start target : Fin 4, ∃ d : Fin 4,
      phaseAt start.val d.val = target.val ∧ available start.val d.val = true := by
  intro start target
  let d : Fin 4 := ⟨(target.val + 4 - start.val) % 4, Nat.mod_lt _ (by decide)⟩
  refine ⟨d, ?_⟩
  exact (by decide : ∀ a b : Fin 4,
    phaseAt a.val ((b.val + 4 - a.val) % 4) = b.val ∧
      available a.val ((b.val + 4 - a.val) % 4) = true) start target

theorem wrapGuard : elapsed 115 4294967292 < trialInterval ∧
    elapsed 116 4294967292 = trialInterval := by decide

-- Survey publication interleaves two low bits from each axis. The
-- resulting bucket fits the histogram and determines both quarters.
def quarterKey (x y : Fin 4) : Nat :=
  x.val % 2 + 2 * (y.val % 2) + 4 * (x.val / 2) + 8 * (y.val / 2)

theorem quarterBounds : ∀ x y : Fin 4, quarterKey x y < 16 := by decide

theorem quarterIdentity : ∀ x y u v : Fin 4,
    quarterKey x y = quarterKey u v → x = u ∧ y = v := by decide

-- Each cut partitions the unclaimed suffix. The jobs may be scheduled
-- in any order without assigning an index to two workers.
theorem splitOwnership (lo cut hi i : Nat) (a : lo ≤ cut) (b : cut ≤ hi) :
    ((lo ≤ i ∧ i < hi) ↔ (lo ≤ i ∧ i < cut) ∨ (cut ≤ i ∧ i < hi)) ∧
    ¬ ((lo ≤ i ∧ i < cut) ∧ (cut ≤ i ∧ i < hi)) := by omega

-- One contiguous selected span may cross a frame. Conversely, the
-- source addresses 0,2,...,208 fill a frame with 105 separate spans.
theorem disjointFrameExample :
    (1400 - 21 - 9) / 13 = 105 ∧ 53 < 105 ∧
    ∀ i j : Nat, i < j → j < 105 → 2*i + 1 < 2*j := by
  refine ⟨by decide, by decide, ?_⟩
  intro i j _ _
  omega

-- Admission is an optimization only. A prefix ending beyond the key
-- capacity implies at least one unrepresentable aligned frame.
theorem keyCapacity (a b : Nat) :
    max a b ≤ 53 ↔ a ≤ 53 ∧ b ≤ 53 := by omega

-- The diagnostic interval [published,ack) is disjoint from the range
-- retired by this ACK, even when a peer reports an arbitrary high value.
theorem clampPreservesUnsent (ack published seq : Nat) (unsent : published ≤ seq) :
    ¬ (seq < min ack published) := by omega

-- During backlog, suppressing the probe bit in the cold-six case
-- forces eight until there is a comparable six-worker measurement.
theorem recoveryNoColdProbe (eight wins : Bool) :
    workerTable[key eight false false wins]? = some 8 := by
  cases eight <;> cases wins <;> decide

def arrayText (xs : List Nat) : String :=
  "[" ++ String.intercalate ", " (xs.map fun x => toString x) ++ "]"

def render : String :=
  "// Generated from verified/Adaptive.lean\n" ++
  "const WORKER_POLICY: [usize; 16] = " ++ arrayText workerTable ++ ";\n" ++
  "const FORECAST_WIDTHS: [usize; 5] = " ++ arrayText widths ++ ";\n" ++
  "const APPROACH_LIMIT: u64 = " ++ toString approachLimit ++ ";\n" ++
  "const LOCAL_BYTE_LIMIT: u64 = " ++ toString localByteLimit ++ ";\n" ++
  "const TRIAL_INTERVAL: u32 = " ++ toString trialInterval ++ ";\n"

end Adaptive

def main : IO Unit := IO.print Adaptive.render
