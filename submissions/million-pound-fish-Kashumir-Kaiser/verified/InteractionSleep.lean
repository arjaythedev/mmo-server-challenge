import Lean

/-! Integer certificates for spatial exclusion and quiescent simulation.
Native f32 bounds, catalog parity, and source generation are separate
implementation obligations. No theorem assumes that a blocked player is
stationary for gameplay: the original movement command is retained. -/
namespace MpfSleep

def gridSide : Nat := 400
def layers : Nat := 4
def cellSize : Nat := 25
def maxAxisStep : Nat := 6

theorem mask_bytes : gridSide * gridSide * layers * 2 = 1280000 := by decide

-- A point inside both an interaction's bounding interval and a cell
-- forces those closed intervals to overlap. Apply on both axes.
theorem closed_overlap (lo hi p center radius : Int)
    (inCell : lo ≤ p ∧ p ≤ hi)
    (inRange : center - radius ≤ p ∧ p ≤ center + radius) :
    lo ≤ center + radius ∧ center - radius ≤ hi := by omega

-- Cells may touch; use their closest boundaries, not their centers.
theorem cell_gap (a b x y : Nat)
    (hx : x ≤ (a + 1) * 25) (hy : b * 25 ≤ y) :
    (b - a - 1) * 25 ≤ y - x := by omega

-- Each adjacent pair of labels differs by at most one. With zero
-- at every capability cell, any path to a source is at least the label.
theorem label_path (label : Nat → Nat) (n : Nat)
    (adj : ∀ i, label i ≤ label (i+1) + 1) :
    label 0 ≤ label n + n := by
  induction n with
  | zero => simp
  | succ n ih =>
    have h := adj n
    omega

theorem source_distance_bound (label : Nat → Nat) (n : Nat)
    (adj : ∀ i, label i ≤ label (i+1) + 1)
    (source : label n = 0) : label 0 ≤ n := by
  have h := label_path label n adj
  omega

-- A conservative per-axis movement envelope suffices. Using the
-- floor wake tick (rather than rounding up) can only wake early.
theorem before_wake_impossible (gap elapsed travelled : Nat)
    (h : elapsed < gap / 6)
    (movementBound : travelled ≤ elapsed * 6) :
    travelled < gap := by omega

-- Combine the spatial and temporal certificates for one separated axis.
theorem sleeping_cell_unreachable (a b x y elapsed : Nat)
    (hx : x ≤ (a+1)*25) (hy : b*25 ≤ y)
    (movementBound : y-x ≤ elapsed*6)
    (sleeping : elapsed < ((b-a-1)*25)/6) : False := by
  have hgap := cell_gap a b x y hx hy
  have hshort := before_wake_impossible ((b-a-1)*25) elapsed (y-x) sleeping movementBound
  omega

theorem capped_distance_safe (actual cap : Nat) : min actual cap ≤ actual :=
  Nat.min_le_left _ _

-- Repeated application of a deterministic fixed-state step is redundant.
-- A change of direction, position, terrain, layer or speed invalidates
-- this premise; the runtime must wake before applying such a change.
def repeatStep {α : Type} (step : α → α) (x : α) : Nat → α
  | 0 => x
  | n+1 => step (repeatStep step x n)

theorem fixed_point_sleep {α : Type} (step : α → α) (x : α)
    (fixed : step x = x) (ticks : Nat) : repeatStep step x ticks = x := by
  induction ticks with
  | zero => rfl
  | succ n ih => simp [repeatStep, ih, fixed]

-- A tick-driven subsystem whose no-event transition is identity can be
-- omitted for an entire quiet interval without changing its state.
theorem quiet_subsystem {α : Type} (step : α → α)
    (noEvent : ∀ x, step x = x) (x : α) (ticks : Nat) :
    repeatStep step x ticks = x :=
  fixed_point_sleep step x (noEvent x) ticks

-- Inclusive horizon: every executed step, including the last, stays
-- strictly short of a certified lower distance to forbidden terrain.
theorem collision_free_horizon (gap steps moved : Nat)
    (positive : 0 < gap)
    (within : steps ≤ (gap-1)/6)
    (speedBound : moved ≤ steps*6) : moved < gap := by omega

-- Combine a path certificate's distance bound and cell padding with
-- the strict speed envelope. The native code uses saturated arithmetic.
theorem clearance_gap_safe (d gap steps moved : Nat)
    (positive : 0 < gap)
    (labelBound : gap ≤ (d-1)*25-2)
    (within : steps ≤ ((d-1)*25-3)/6)
    (speedBound : moved ≤ steps*6)
    (gapExact : gap = (d-1)*25-2) : moved < gap := by omega

-- A definite cell-pair classification survives tighter occupied bounds.
-- These are natural squared distances, independent of wire membership.
theorem cell_pair_excluded (lo actual outer : Nat)
    (lower : lo ≤ actual) (outside : outer < lo) : outer < actual := by omega

theorem cell_pair_full (hi actual entry : Nat)
    (upper : actual ≤ hi) (inside : hi ≤ entry) : actual ≤ entry := by omega

theorem cell_pair_shell (lo hi actual entry outer : Nat)
    (lower : lo ≤ actual) (upper : actual ≤ hi)
    (outsideEntry : entry < lo) (insideKeep : hi ≤ outer) :
    entry < actual ∧ actual ≤ outer := by omega

-- Both endpoints may move arbitrarily inside verified closed
-- envelopes; relative displacement remains between opposite extrema.
theorem anchored_axis_difference (s v sl sh vl vh : Int)
    (subject : sl ≤ s ∧ s ≤ sh) (viewer : vl ≤ v ∧ v ≤ vh) :
    sl-vh ≤ s-v ∧ s-v ≤ sh-vl := by omega

-- A stable lane is valid at every later snapshot whose endpoints are
-- still in their original envelopes. No elapsed-time assumption is
-- required. The native classifier must supply these distance bounds.
theorem guarded_outside_invariant (lo now outer : Nat)
    (bounds : lo ≤ now) (cert : outer < lo) : ¬ now ≤ outer := by omega

theorem guarded_full_invariant (hi now entry outer : Nat)
    (bounds : now ≤ hi) (cert : hi ≤ entry) (radii : entry ≤ outer) :
    now ≤ entry ∧ now ≤ outer := by omega

theorem guarded_shell_invariant (lo hi now entry outer : Nat)
    (bounds : lo ≤ now ∧ now ≤ hi) (cert : entry < lo ∧ hi ≤ outer) :
    ¬ now ≤ entry ∧ now ≤ outer := by omega

-- Stable anchors can survive arbitrary unrelated row-offset changes.
-- Equality of identities and coordinates, not a global array index,
-- is the premise for reuse of a deterministic exact lane computation.
theorem identical_geometry {α β γ : Type} (f : α → β → γ)
    (oldV nowV : α) (oldS nowS : β)
    (viewer : oldV = nowV) (subject : oldS = nowS) :
    f oldV oldS = f nowV nowS := by simp [viewer, subject]

-- A guarded result is used only on certified lanes. An uncertified
-- lane always takes the current exact computation.
theorem lane_merge_exact (certified : Bool) (cached exact : Bool)
    (safe : certified = true → cached = exact) :
    (if certified then cached else exact) = exact := by
  cases certified with
  | false => rfl
  | true => simpa using safe rfl

-- Under an unchanged direction an ordinary movement coordinate can
-- only stay or advance toward its relevant boundary, by at most six
-- units per step. Collision slides cannot reverse the direction.
theorem positive_cell_horizon (x boundary moved steps : Nat)
    (speed : moved ≤ steps*6)
    (safe : x+steps*6 < boundary) : x+moved < boundary := by omega

theorem negative_cell_horizon (x boundary moved steps : Nat)
    (speed : moved ≤ steps*6)
    (safe : boundary+steps*6 ≤ x) : boundary ≤ x-moved := by omega

-- A complete change journal means every unmarked slot retains exactly
-- its old key and identity. Reconstructing by old clean rows plus final
-- dirty rows is pointwise equivalent to inspecting all current slots.
theorem journal_reconstruct {α : Type} (old now : Nat → α)
    (dirty : Nat → Bool)
    (complete : ∀ i, dirty i = false → old i = now i) (i : Nat) :
    (if dirty i then now i else old i) = now i := by
  cases h : dirty i with
  | false => simpa [h] using complete i h
  | true => simp [h]

theorem quiet_journal_reuse {α : Type} (old now : Nat → α)
    (dirty : Nat → Bool) (empty : ∀ i, dirty i = false)
    (complete : ∀ i, dirty i = false → old i = now i) :
    old = now := by
  funext i
  exact complete i (empty i)

-- Geometry is fixed for a subject over the four-phase cycle.
-- A due refresh admits all entry members and retains only known
-- members inside the keep radius. Near members are a subset of entry.
def refreshKnown (entry keep known : Bool) : Bool :=
  entry || (keep && known)
def nearKnown (near known : Bool) : Bool := near || known

theorem due_membership_fixed_point (entry keep known : Bool) :
    refreshKnown entry keep (refreshKnown entry keep known) =
      refreshKnown entry keep known := by
  cases entry <;> cases keep <;> cases known <;> decide

theorem near_after_due_fixed_point (near entry keep known : Bool)
    (inside : near = true → entry = true) :
    nearKnown near (refreshKnown entry keep known) =
      refreshKnown entry keep known := by
  cases near <;> cases entry <;> cases keep <;> cases known <;>
    simp_all [nearKnown, refreshKnown]

-- If all subjects of all four phases have reached their fixed points,
-- applying a subset of those identity transitions preserves the state.
theorem warm_phase_reuse (old next : Nat → Bool)
    (fixed : ∀ i, next i = old i) : next = old := by
  funext i
  exact fixed i

-- Rebasing a local row segment preserves each relative index when all
-- cells between the segment's first and last cell are unchanged.
theorem relative_run_offset (oldBase newBase offset lane : Nat) :
    (oldBase + offset + lane) - oldBase =
      (newBase + offset + lane) - newBase := by omega

-- A wire row is a deterministic function of its encoded fields.
-- Equality is bitwise at the native interface, including float bits.
theorem equal_wire_fields {α β : Type} (encode : α → β)
    (old now : α) (same : old = now) : encode old = encode now := by
  exact congrArg encode same

-- When all fields of unpatched rows are unchanged, a sparse patch
-- of the old immutable snapshot represents the entire new snapshot.
theorem wire_delta_exact {α β : Type} (encode : α → β)
    (old now : Nat → α) (changed : Nat → Bool)
    (complete : ∀ i, changed i = false → old i = now i) (i : Nat) :
    (if changed i then encode (now i) else encode (old i)) =
      encode (now i) := by
  cases h : changed i with
  | false => simp [h, complete i h]
  | true => simp [h]

-- Header freshness is independent of payload equality. Concatenating
-- the NEW header with a byte-identical old payload gives exact bytes.
theorem current_header_shared_payload {α : Type}
    (header oldPayload newPayload : List α)
    (equal : oldPayload = newPayload) :
    header ++ oldPayload = header ++ newPayload := by
  simp [equal]

-- When a queue is empty there is no sequence that can need an ACK
-- removal or retransmission. A pure next-sequence read is sufficient.
theorem empty_queue_no_due {α : Type} (due : α → Bool) :
    ([] : List α).filter due = [] := by rfl

-- No new reliable events and no changed ACK frontier, combined with a
-- conservative bound on the earliest resend, imply unchanged queue
-- membership and no sends. These are the native certificate premises.
theorem quiet_deadline_no_resend (age elapsed interval : Nat)
    (quiet : age + elapsed < interval) : ¬ interval ≤ age + elapsed := by omega

theorem same_ack_removal_fixed {α : Type} (seq : α → Nat)
    (queue : List α) (ack : Nat) :
    (queue.filter (fun m => decide (ack ≤ seq m))).filter
      (fun m => decide (ack ≤ seq m)) =
      queue.filter (fun m => decide (ack ≤ seq m)) := by
  induction queue with
  | nil => rfl
  | cons h t ih =>
    by_cases kept : ack ≤ seq h
    · simp [List.filter, kept, ih]
    · simp [List.filter, kept, ih]

-- The ordered pending index can stop at its first young opening:
-- all later openings are no older, so none is eligible for expiry.
theorem later_opening_not_due (first later now limit : Nat)
    (ordered : first ≤ later) (young : now-first < limit) :
    now-later < limit := by omega

theorem opening_cutoff_exact (opened now limit : Nat)
    (positive : 0 < limit) (enough : limit ≤ now) :
    now-opened ≥ limit ↔ opened ≤ now-limit := by omega


/-! ## Dormant extension and complete collision priority
These lemmas are conditional specifications of the native guards. A
first legitimate Act/Chat wakes the Worker, and an incoming dependency
must still receive Leave/Disconnect once the worker exists. -/
inductive CoreOnlyInput
  | hello | move | coreUse | layer
  deriving DecidableEq, Repr

def dormantInput (state : Nat) (_ : CoreOnlyInput) : Nat := state

theorem dormant_input_is_identity (s : Nat) (m : CoreOnlyInput) :
    dormantInput s m = s := rfl

theorem core_only_trace_never_wakes (s : Nat) (trace : List CoreOnlyInput) :
    trace.foldl dormantInput s = s := by
  induction trace generalizing s with
  | nil => rfl
  | cons h t ih =>
    simpa [List.foldl, dormantInput] using ih s

structure SparseDependency where
  sourceActive : Bool
  targetPending : Bool
  deriving DecidableEq

def acceptIncoming (s : SparseDependency) : SparseDependency :=
  { s with targetPending := true }

def disconnectTarget (s : SparseDependency) : SparseDependency :=
  { s with targetPending := false }

theorem incoming_then_disconnect_has_no_target_dependency (s : SparseDependency) :
    (disconnectTarget (acceptIncoming s)).targetPending = false := rfl

def collisionDecision (full xSlide ySlide : Bool) : Nat :=
  if full then 0 else if xSlide then 1 else if ySlide then 2 else 3

theorem collision_full_precedes_slides (xSlide ySlide : Bool) :
    collisionDecision true xSlide ySlide = 0 := rfl

theorem collision_x_precedes_y (ySlide : Bool) :
    collisionDecision false true ySlide = 1 := rfl

theorem collision_y_or_stay (ySlide : Bool) :
    collisionDecision false false ySlide = (if ySlide then 2 else 3) := rfl

theorem checked_transition_equivalent
    (full xSlide ySlide storedFull storedX storedY : Bool)
    (hf : full = storedFull) (hx : xSlide = storedX) (hy : ySlide = storedY) :
    collisionDecision full xSlide ySlide =
    collisionDecision storedFull storedX storedY := by
  rw [hf,hx,hy]


/-! Collision certificate ownership. The numeric clearance theorem
does not license borrowing another player's remaining steps. Model the
slot lifetime explicitly; a scratch path starts empty for every row. -/
structure CollisionOwner where
  slot : Nat
  generation : Nat
  layer : Nat
  deriving DecidableEq

def usableHorizon (owner : CollisionOwner) (stored : Option (CollisionOwner × Nat)) : Nat :=
  match stored with
  | none => 0
  | some (key, steps) => if key = owner then steps else 0

theorem foreign_collision_certificate_rejected
    (owner other : CollisionOwner) (steps : Nat) (different : other ≠ owner) :
    usableHorizon owner (some (other,steps)) = 0 := by
  simp [usableHorizon,different]

theorem scratch_horizon_is_empty (owner : CollisionOwner) :
    usableHorizon owner none = 0 := rfl

theorem same_owner_consumes_exactly_one
    (owner : CollisionOwner) (steps : Nat) :
    usableHorizon owner (some (owner,steps+1)) - 1 = steps := by
  simp [usableHorizon]

theorem reused_generation_cannot_reuse_horizon
    (slot generation layer steps : Nat) :
    usableHorizon ⟨slot,generation+1,layer⟩
      (some (⟨slot,generation,layer⟩,steps)) = 0 := by
  apply foreign_collision_certificate_rejected
  intro h
  have hg := congrArg CollisionOwner.generation h
  simp at hg


/-! ## Incremental spatial publication and sparse span merge

Model the journal over the authoritative structural row, including
absence, identity and spatial key. Every join, close and key change is a
write, even if a later write restores the previous cell. Direction-only
changes do not change this structural row. Native hooks must refine
these transitions; coordinates and flags are refreshed separately.
-/
structure SpatialJournal (α : Type) where
  rows : Nat → α
  dirty : Nat → Bool

def journalWrite {α : Type} (s : SpatialJournal α) (edit : Nat × α) :
    SpatialJournal α :=
  { rows := fun i => if i = edit.1 then edit.2 else s.rows i
    dirty := fun i => if i = edit.1 then true else s.dirty i }

def journalClean {α : Type} (baseline : Nat → α) (s : SpatialJournal α) : Prop :=
  ∀ i, s.dirty i = false → s.rows i = baseline i

theorem journal_write_preserves {α : Type} (baseline : Nat → α)
    (s : SpatialJournal α) (edit : Nat × α) (valid : journalClean baseline s) :
    journalClean baseline (journalWrite s edit) := by
  intro i clean
  by_cases hit : i = edit.1
  · simp [journalWrite, hit] at clean
  · simp [journalWrite, hit] at clean ⊢
    exact valid i clean

theorem journal_trace_preserves {α : Type} (baseline : Nat → α)
    (edits : List (Nat × α)) (s : SpatialJournal α)
    (valid : journalClean baseline s) :
    journalClean baseline (edits.foldl journalWrite s) := by
  induction edits generalizing s with
  | nil => exact valid
  | cons e es ih =>
    change journalClean baseline (es.foldl journalWrite (journalWrite s e))
    exact ih (journalWrite s e) (journal_write_preserves baseline s e valid)

theorem journal_trace_reconstruct {α : Type} (baseline : Nat → α)
    (edits : List (Nat × α)) (i : Nat) :
    let initial : SpatialJournal α := ⟨baseline, fun _ => false⟩
    let final := edits.foldl journalWrite initial
    (if final.dirty i then final.rows i else baseline i) = final.rows i := by
  dsimp
  have h : journalClean baseline
      (edits.foldl journalWrite ⟨baseline, fun _ => false⟩) :=
    journal_trace_preserves baseline edits _ (fun _ _ => rfl)
  by_cases hit : (edits.foldl journalWrite ⟨baseline, fun _ => false⟩).dirty i = true
  · simp [hit]
  · have clean : (edits.foldl journalWrite
        ⟨baseline, fun _ => false⟩).dirty i = false := by
      cases b : (edits.foldl journalWrite ⟨baseline, fun _ => false⟩).dirty i
      · rfl
      · exact False.elim (hit b)
    simp [clean, h i clean]

-- Order of the dirty-slot journal is irrelevant: this list model
-- prepends on the first mark; Rust appends. Membership is the dirty bit.
def markJournalSlot (slot : Nat) (changed : List Nat) : List Nat :=
  if slot ∈ changed then changed else slot :: changed

theorem mark_journal_once (slot : Nat) (changed : List Nat) (unique : changed.Nodup) :
    (markJournalSlot slot changed).Nodup := by
  by_cases h : slot ∈ changed
  · simp [markJournalSlot,h,unique]
  · simp [markJournalSlot,h,unique]

theorem mark_journal_membership (slot query : Nat) (changed : List Nat) :
    query ∈ markJournalSlot slot changed ↔ query = slot ∨ query ∈ changed := by
  by_cases h : slot ∈ changed
  · simp only [markJournalSlot,if_pos h]
    constructor
    · exact Or.inr
    · intro hm
      rcases hm with eq | hm
      · subst query
        exact h
      · exact hm
  · simp [markJournalSlot,h]

-- An epoch is the count of first marks (no wrap in Rust's checked u64).
-- An intervening nonempty journal cannot have the old epoch.
theorem journal_epoch_miss_rejected (old changes : Nat) (nonempty : 0 < changes) :
    old + changes ≠ old := by omega

-- Sparse merge performs upper-bound searches over sorted retained
-- records. The following list specification proves exact output order,
-- including the retained-first tie rule, not only set equality.
def mergePrefix {α : Type} (key : α → Nat) (m : α) : List α → List α
  | [] => []
  | r :: rs => if key r ≤ key m then r :: mergePrefix key m rs else []

def mergeSuffix {α : Type} (key : α → Nat) (m : α) : List α → List α
  | [] => []
  | r :: rs => if key r ≤ key m then mergeSuffix key m rs else r :: rs

def scalarUntilMover {α : Type} (key : α → Nat) (m : α)
    (next : List α → List α) : List α → List α
  | [] => m :: next []
  | r :: rs =>
    if key r ≤ key m then r :: scalarUntilMover key m next rs
    else m :: next (r :: rs)

theorem merge_split_reconstruct {α : Type} (key : α → Nat) (m : α) (rs : List α) :
    mergePrefix key m rs ++ mergeSuffix key m rs = rs := by
  induction rs with
  | nil => rfl
  | cons r rest ih =>
    by_cases h : key r ≤ key m
    · simp [mergePrefix,mergeSuffix,h,ih]
    · simp [mergePrefix,mergeSuffix,h]

theorem scalar_until_mover_eq_span {α : Type} (key : α → Nat) (m : α)
    (next : List α → List α) (rs : List α) :
    scalarUntilMover key m next rs =
      mergePrefix key m rs ++ (m :: next (mergeSuffix key m rs)) := by
  induction rs with
  | nil => rfl
  | cons r rest ih =>
    by_cases h : key r ≤ key m
    · simp [scalarUntilMover,mergePrefix,mergeSuffix,h,ih]
    · simp [scalarUntilMover,mergePrefix,mergeSuffix,h]

-- The binary search is justified by an explicit prefix boundary:
-- all prefix keys compare <= and the first suffix key compares >.
-- Sortedness makes this the unique upper-bound cut.
theorem merge_prefix_boundary {α : Type} (key : α → Nat) (m : α)
    (pre post : List α)
    (accepted : ∀ r ∈ pre, key r ≤ key m)
    (rejected : ∀ r ∈ post, key m < key r) :
    mergePrefix key m (pre ++ post) = pre ∧
    mergeSuffix key m (pre ++ post) = post := by
  induction pre with
  | nil =>
    cases post with
    | nil => exact ⟨rfl,rfl⟩
    | cons r rs =>
      have h : ¬ key r ≤ key m := by
        have hr := rejected r (by simp)
        omega
      simp [mergePrefix,mergeSuffix,h]
  | cons r rs ih =>
    have hr : key r ≤ key m := accepted r (by simp)
    have rest : ∀ x ∈ rs, key x ≤ key m := by
      intro x hx
      exact accepted x (by simp [hx])
    rcases ih rest with ⟨hp,hs⟩
    simp [mergePrefix,mergeSuffix,hr,hp,hs]

def scalarGridMerge {α : Type} (key : α → Nat) (movers : List α) :
    List α → List α :=
  movers.foldr (fun m next rs => scalarUntilMover key m next rs) id

def spanGridMerge {α : Type} (key : α → Nat) (movers : List α) :
    List α → List α :=
  movers.foldr (fun m next rs =>
    mergePrefix key m rs ++ (m :: next (mergeSuffix key m rs))) id

theorem sparse_merge_refines_linear {α : Type} (key : α → Nat) (movers : List α) :
    scalarGridMerge key movers = spanGridMerge key movers := by
  induction movers with
  | nil => rfl
  | cons m ms ih =>
    funext rs
    change scalarUntilMover key m (scalarGridMerge key ms) rs =
      mergePrefix key m rs ++ (m :: spanGridMerge key ms (mergeSuffix key m rs))
    rw [ih]
    exact scalar_until_mover_eq_span key m (spanGridMerge key ms) rs

-- Native order is lexicographic (u32 key,u32 ID). A natural key
-- preserves it without dropping any identity bits.
theorem lex_grid_key_order (ka kb ia ib : Nat)
    (iaBound : ia < 4294967296) (ibBound : ib < 4294967296) :
    ka * 4294967296 + ia ≤ kb * 4294967296 + ib ↔
      ka < kb ∨ (ka = kb ∧ ia ≤ ib) := by omega

end MpfSleep
