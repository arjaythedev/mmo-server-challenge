import Lean

/-! Conditional arithmetic refinement for native binary32 certificates.
All finite f32 values are dyadic rationals and can be expressed as
integers in a common sufficiently fine unit. The following lemmas are
about those exact integers. They do NOT define the IEEE-754 evaluator
or prove the compiler implements it. Native checks discharge concrete
threshold/envelope cases; monotonic rounding remains an interface
assumption for arithmetic instructions. -/
namespace MpfNative

-- Distinct ordered inputs cannot round to reversed outputs if both
-- satisfy the nearest-value midpoint condition. Equal inputs require
-- a deterministic tie rule, as in RN-even.
theorem nearest_midpoint_order (a b ra rb : Int)
    (ordered : a < b)
    (nearA : rb < ra → ra + rb ≤ 2*a)
    (nearB : rb < ra → 2*b ≤ ra + rb) :
    ra ≤ rb := by
  by_cases h : rb < ra
  · have hA := nearA h
    have hB := nearB h
    omega
  · omega

-- The certificate gate is abs(direction) <= 9/8. Round multiply
-- and add with at most 1/8 of a world unit of absolute error each.
-- Then displacement is at most 47/8 < 6, including both errors.
theorem rounded_proposal_bound (u d product x proposal : Int)
    (unit : 0 < u)
    (dirLo : -9*u ≤ 8*d) (dirHi : 8*d ≤ 9*u)
    (mulLo : -u ≤ 8*(product-5*d))
    (mulHi : 8*(product-5*d) ≤ u)
    (addLo : -u ≤ 8*(proposal-x-product))
    (addHi : 8*(proposal-x-product) ≤ u) :
    x-6*u ≤ proposal ∧ proposal ≤ x+6*u := by omega

def clampAxis (v limit : Int) : Int :=
  if v < 0 then 0 else if limit < v then limit else v

theorem clamp_preserves_envelope (x v limit bound : Int)
    (world : 0 ≤ x ∧ x ≤ limit)
    (nonneg : 0 ≤ bound)
    (step : x-bound ≤ v ∧ v ≤ x+bound) :
    x-bound ≤ clampAxis v limit ∧ clampAxis v limit ≤ x+bound := by
  unfold clampAxis
  split
  · omega
  · split <;> omega

theorem slide_preserves_envelope (x v bound : Int) (take : Bool)
    (nonneg : 0 ≤ bound) (step : x-bound ≤ v ∧ v ≤ x+bound) :
    x-bound ≤ (if take then v else x) ∧
      (if take then v else x) ≤ x+bound := by
  cases take <;> simp <;> omega

-- Accumulate a uniform component envelope along an arbitrary motion
-- path, not only along a straight line.
def allowance (bound : Int) : Nat → Int
  | 0 => 0
  | n+1 => allowance bound n + bound

theorem accumulated_axis_bound (pos : Nat → Int) (bound : Int)
    (nonneg : 0 ≤ bound)
    (one : ∀ i, pos i-bound ≤ pos (i+1) ∧ pos (i+1) ≤ pos i+bound)
    (n : Nat) :
    pos 0-allowance bound n ≤ pos n ∧
      pos n ≤ pos 0+allowance bound n := by
  induction n with
  | zero => simp [allowance]
  | succ n ih =>
    have h := one n
    simp only [allowance]
    omega

-- Actual rounded-division cell thresholds are inside the padded
-- nominal interval, expressed in common dyadic units.
theorem threshold_encloses_cell (u nominal lo hi x : Int)
    (unit : 0 < u)
    (lower : nominal-u ≤ lo)
    (upper : hi ≤ nominal+25*u+u)
    (inside : lo ≤ x ∧ x ≤ hi) :
    nominal-u ≤ x ∧ x ≤ nominal+26*u := by omega

theorem padded_relative_axis (u s v sl vl : Int)
    (unit : 0 < u)
    (subject : sl-u ≤ s ∧ s ≤ sl+26*u)
    (viewer : vl-u ≤ v ∧ v ≤ vl+26*u) :
    sl-vl-27*u ≤ s-v ∧ s-v ≤ sl-vl+27*u := by omega

-- The native kernel uses separate sub, mul and add (no contraction).
-- Squaring on nonnegative rounded magnitudes and rounded addition are
-- monotone. With these interface hypotheses, interval classification
-- is exact for every enclosed lane, with no radius tolerance.
theorem rounded_rectangle (sq : Nat → Nat) (add : Nat → Nat → Nat)
    (sqMono : ∀ a b, a ≤ b → sq a ≤ sq b)
    (addMono : ∀ a b c d, a ≤ c → b ≤ d → add a b ≤ add c d)
    (xl x xh yl y yh : Nat)
    (hx : xl ≤ x ∧ x ≤ xh) (hy : yl ≤ y ∧ y ≤ yh) :
    add (sq xl) (sq yl) ≤ add (sq x) (sq y) ∧
      add (sq x) (sq y) ≤ add (sq xh) (sq yh) := by
  exact ⟨addMono _ _ _ _ (sqMono _ _ hx.1) (sqMono _ _ hy.1),
    addMono _ _ _ _ (sqMono _ _ hx.2) (sqMono _ _ hy.2)⟩

theorem table_integer_exact : 227*227+227*227 < (2:Nat)^24 := by decide
theorem beyond_table_excluded : 9*25-27 > (155:Nat) := by decide
theorem clearance_margin : 8*6 > (47:Nat) := by decide

theorem positive_direction_stays_in_cell (lo x next hi : Int)
    (inside : lo ≤ x) (ordered : x ≤ next) (bound : next < hi) :
    lo ≤ next ∧ next < hi := by omega

theorem negative_direction_stays_in_cell (lo x next hi : Int)
    (inside : x < hi) (ordered : next ≤ x) (bound : lo ≤ next) :
    lo ≤ next ∧ next < hi := by omega

-- Rust tile.rs::occupied_bin uses exact floor / 5, capped at bin 1999.
-- The enclosing interval is expressed in dyadic units u; the mapping
-- of native finite coordinates to this interval is an interface premise.
theorem five_bin_relative_axis (u s v sl vl : Int)
    (unit : 0 < u)
    (subject : sl ≤ s ∧ s ≤ sl+5*u)
    (viewer : vl ≤ v ∧ v ≤ vl+5*u) :
    sl-vl-5*u ≤ s-v ∧ s-v ≤ sl-vl+5*u := by omega

-- Order the bin starts, swapping subject and viewer if necessary.
-- For distinct bins the lower signed bound is already nonnegative.
theorem five_bin_ordered_axis (u s v sl vl : Int)
    (unit : 0 < u) (separated : 5*u ≤ sl-vl)
    (subject : sl ≤ s ∧ s ≤ sl+5*u)
    (viewer : vl ≤ v ∧ v ≤ vl+5*u) :
    0 ≤ s-v ∧ sl-vl-5*u ≤ s-v ∧ s-v ≤ sl-vl+5*u := by omega

theorem five_bin_same_axis (u s v base : Int)
    (subject : base ≤ s ∧ s ≤ base+5*u)
    (viewer : base ≤ v ∧ v ≤ base+5*u) :
    -5*u ≤ s-v ∧ s-v ≤ 5*u := by omega

-- Use rounded_rectangle with native monotone operations and these
-- integer extrema. Equality is inclusive at both entry and retention.
theorem five_bin_full (lo actual hi entry retention : Nat)
    (bounds : lo ≤ actual ∧ actual ≤ hi)
    (cutoffs : entry ≤ retention) (full : hi ≤ entry) :
    actual ≤ entry ∧ actual ≤ retention := by omega

theorem five_bin_outside (lo actual hi entry retention : Nat)
    (bounds : lo ≤ actual ∧ actual ≤ hi)
    (cutoffs : entry ≤ retention) (outside : retention < lo) :
    entry < actual ∧ retention < actual := by omega

theorem five_bin_shell (lo actual hi entry retention : Nat)
    (bounds : lo ≤ actual ∧ actual ≤ hi)
    (shell : entry < lo ∧ hi ≤ retention) :
    entry < actual ∧ actual ≤ retention := by omega

theorem five_bin_exact_in_binary32 : 165*165+165*165 < (2:Nat)^24 := by decide
theorem five_bin_overflow : 33*5-5 > (155:Nat) := by decide
theorem five_bin_retention_edge : 32*5-5 = (155:Nat) := by decide


/-! ## Finite binary32 format and rounding-error refinement

Use exact integer units of 2^-149 (the least positive subnormal).
For a finite positive bit pattern with exponent field E and fraction F:
E=0 decodes to F units; E>0 decodes to (2^23+F)*2^(E-1)
units. A sign bit negates that magnitude. Both signed zeros denote zero.

Nearest rounding is an explicit interface property of the mathematical
result, not an assertion that arbitrary native compiler flags obey it.
The representable-neighbor proof below removes the prior independent
assumption about the size of each multiplication/addition error.
-/

def binary32Magnitude (exp frac : Nat) : Nat :=
  if exp = 0 then frac else (8388608+frac)*2^(exp-1)

def finiteMagnitude (value : Nat) : Prop :=
  ∃ exp frac : Nat, exp < 255 ∧ frac < 8388608 ∧
    value = binary32Magnitude exp frac

-- An unnormalized 24-bit significand can always be encoded by shifting
-- it left until it is normal or the exponent reaches the subnormal bin.
-- No rounding occurs in this normalization.
theorem finite_magnitude_normalize (m e : Nat)
    (mantissa : m < 16777216) (exponent : e ≤ 253) :
    finiteMagnitude (m*2^e) := by
  induction e generalizing m with
  | zero =>
    by_cases small : m < 8388608
    · exact ⟨0,m,by decide,small,by simp [binary32Magnitude]⟩
    · refine ⟨1,m-8388608,by decide,by omega,?_⟩
      simp [binary32Magnitude] <;> omega
  | succ e ih =>
    by_cases normal : 8388608 ≤ m
    · have ep : e+2 < 255 := by omega
      have hm : 8388608+(m-8388608) = m := by omega
      have he : e+2-1 = e+1 := by omega
      refine ⟨e+2,m-8388608,ep,by omega,?_⟩
      simp [binary32Magnitude,hm,he]
    · have hm : 2*m < 16777216 := by omega
      have he : e ≤ 253 := by omega
      rcases ih (2*m) hm he with ⟨b,f,hb,hf,eq⟩
      refine ⟨b,f,hb,hf,?_⟩
      calc
        m*2^(e+1) = (2*m)*2^e := by
          rw [Nat.pow_succ]
          ac_rfl
        _ = binary32Magnitude b f := eq

def finiteDyadic (value : Int) : Prop :=
  ∃ magnitude : Nat, finiteMagnitude magnitude ∧
    (value = (magnitude : Int) ∨ value = -(magnitude : Int))

-- Written as exact numerals so omega works over constant coefficients.
def worldUnit : Int := 713623846352979940529142984724747568191373312
def coarseQuantum : Int := 696898287454081973172991196020261297061888

-- Large closed Int powers need more reduction depth in Lean 4.19.
-- Keep kernel-checked decide and scope the larger limit to these two facts.
set_option maxRecDepth 8192 in
theorem world_unit_scale : worldUnit = (2:Int)^149 := by decide
set_option maxRecDepth 8192 in
theorem coarse_quantum_scale : coarseQuantum = (2:Int)^139 := by decide
theorem quantum_ratio : 1024*coarseQuantum = worldUnit := by decide

theorem magnitude_grid_cast (m : Nat) :
    ((m*2^139 : Nat) : Int) = (m:Int)*coarseQuantum := by
  simp only [Int.ofNat_mul,coarseQuantum] <;> rfl

-- All multiples of 1/1024 within the relevant signed coordinate
-- range are exactly representable. Binary32 has denser values too.
theorem finite_coarse_grid_point (k : Int)
    (bounded : -16777215 ≤ k ∧ k ≤ 16777215) :
    finiteDyadic (k*coarseQuantum) := by
  by_cases positive : 0 ≤ k
  · let m := k.toNat
    have hm : (m:Int) = k := Int.toNat_of_nonneg positive
    have mb : m < 16777216 := by omega
    refine ⟨m*2^139,finite_magnitude_normalize m 139 mb (by decide),Or.inl ?_⟩
    rw [magnitude_grid_cast,hm]
  · let m := (-k).toNat
    have hm : (m:Int) = -k := Int.toNat_of_nonneg (by omega)
    have mb : m < 16777216 := by omega
    refine ⟨m*2^139,finite_magnitude_normalize m 139 mb (by decide),Or.inr ?_⟩
    rw [magnitude_grid_cast,hm]
    simp only [coarseQuantum] <;> omega

-- Equivalent to the closed-ball consequence of nearest rounding:
-- if any finite candidate is within radius of the exact input,
-- the chosen nearest result cannot be farther away.
def nearestFinite (exact rounded : Int) : Prop :=
  ∀ candidate radius : Int, finiteDyadic candidate →
    exact-radius ≤ candidate ∧ candidate ≤ exact+radius →
    exact-radius ≤ rounded ∧ rounded ≤ exact+radius

-- Rounding monotonicity follows from nearest selection over a common
-- finite representable set and determinism of the round function.
-- Ties may be resolved in either direction, but equal inputs must use
-- the same result (as in round-to-nearest ties-to-even).
theorem nearest_finite_monotone (round : Int → Int)
    (valid : ∀ x, finiteDyadic (round x))
    (nearest : ∀ x, nearestFinite x (round x))
    (a b : Int) (ordered : a ≤ b) : round a ≤ round b := by
  by_cases equal : a = b
  · simp [equal]
  · have strict : a < b := by omega
    apply nearest_midpoint_order a b (round a) (round b) strict
    · intro reverse
      by_cases left : round b ≤ a
      · have h := nearest a (round b) (a-round b) (valid b) (by omega)
        omega
      · have h := nearest a (round b) (round b-a) (valid b) (by omega)
        omega
    · intro reverse
      by_cases right : b ≤ round a
      · have h := nearest b (round a) (round a-b) (valid a) (by omega)
        omega
      · have h := nearest b (round a) (b-round a) (valid a) (by omega)
        omega

theorem nearest_finite_exact (x rounded : Int) (repr : finiteDyadic x)
    (nearest : nearestFinite x rounded) : rounded = x := by
  have h := nearest x 0 repr (by omega)
  omega

-- The floor multiple is a finite representable neighbor within one
-- coarse quantum. Thus nearest rounding has absolute error at most
-- 1/1024 world units throughout [-10006,10006], without assuming that
-- error separately for multiplication and addition.
theorem nearest_world_error (x rounded : Int)
    (bounded : -(10006*worldUnit) ≤ x ∧ x ≤ 10006*worldUnit)
    (nearest : nearestFinite x rounded) :
    x-coarseQuantum ≤ rounded ∧ rounded ≤ x+coarseQuantum := by
  let q := x/coarseQuantum
  have positive : 0 < coarseQuantum := by decide
  have nonzero : coarseQuantum ≠ 0 := by omega
  have remLo : 0 ≤ x%coarseQuantum := Int.emod_nonneg x nonzero
  have remHi : x%coarseQuantum < coarseQuantum := Int.emod_lt_of_pos x positive
  have decomposition : x%coarseQuantum+coarseQuantum*q = x :=
    Int.emod_add_ediv x coarseQuantum
  have qBound : -16777215 ≤ q ∧ q ≤ 16777215 := by
    simp only [coarseQuantum,worldUnit] at remLo remHi decomposition bounded ⊢
    omega
  have interval : x-coarseQuantum ≤ q*coarseQuantum ∧
      q*coarseQuantum ≤ x+coarseQuantum := by
    simp only [coarseQuantum] at remLo remHi decomposition ⊢
    omega
  exact nearest (q*coarseQuantum) coarseQuantum
    (finite_coarse_grid_point q qBound) interval

-- Native x + 5*d has two separately rounded operations. The exact
-- dyadic values 5*d and x+roundedProduct remain in the representable
-- neighbor domain; the derived error is much smaller than the
-- six-unit envelope. Clamp/slide and horizon lemmas above then apply.
theorem native_proposal_from_nearest (x d product proposal : Int)
    (world : 0 ≤ x ∧ x ≤ 10000*worldUnit)
    (direction : -9*worldUnit ≤ 8*d ∧ 8*d ≤ 9*worldUnit)
    (mulNearest : nearestFinite (5*d) product)
    (addNearest : nearestFinite (x+product) proposal) :
    x-6*worldUnit ≤ proposal ∧ proposal ≤ x+6*worldUnit := by
  have mulRange : -(10006*worldUnit) ≤ 5*d ∧
      5*d ≤ 10006*worldUnit := by
    simp only [worldUnit] at direction ⊢
    omega
  have mulError := nearest_world_error (5*d) product mulRange mulNearest
  have addRange : -(10006*worldUnit) ≤ x+product ∧
      x+product ≤ 10006*worldUnit := by
    simp only [worldUnit,coarseQuantum] at world direction mulError ⊢
    omega
  have addError := nearest_world_error (x+product) proposal addRange addNearest
  simp only [worldUnit,coarseQuantum] at direction mulError addError ⊢
  omega

-- The survey guard can use a deliberately loose rectangle instead
-- of a square-root estimate: a near axis plus both measured shifts
-- and rounding allowance is strictly below 103 units.
theorem survey_axis_guard (now old subjectShift viewerShift unit : Int)
    (unitPositive : 0 < unit)
    (near : -52*unit ≤ now ∧ now ≤ 52*unit)
    (shift : 2*(subjectShift+viewerShift) ≤ 99*unit)
    (delta : now-subjectShift-viewerShift-unit ≤ old ∧
      old ≤ now+subjectShift+viewerShift+unit) :
    -103*unit ≤ old ∧ old ≤ 103*unit := by omega

theorem survey_rectangle_inside (sq : Nat → Nat) (add : Nat → Nat → Nat)
    (sqMono : ∀ a b, a ≤ b → sq a ≤ sq b)
    (addMono : ∀ a b c d, a ≤ c → b ≤ d → add a b ≤ add c d)
    (x y unit : Nat) (hx : x ≤ 103*unit) (hy : y ≤ 103*unit)
    (exactBound : add (sq (103*unit)) (sq (103*unit)) ≤ 22500*unit) :
    add (sq x) (sq y) ≤ 22500*unit :=
  Nat.le_trans (addMono _ _ _ _ (sqMono _ _ hx) (sqMono _ _ hy)) exactBound

theorem survey_rectangle_integer_slack : 103*103+103*103 < (22500:Nat) := by decide

end MpfNative
