import Lean
import Std.Tactic.BVDecide

namespace MpfFanout

/-- For one directed pair. Distance flags come from the native rounded kernel.
    A missing subject on its due phase must still run this transition. -/
structure Lane where
  live : Bool
  sameId : Bool
  due : Bool
  near : Bool
  entry : Bool
  keep : Bool
  deriving DecidableEq

structure Effect where
  emit : Bool
  known : Bool
  info : Bool
  leave : Bool
  deriving DecidableEq

def transition (g : Lane) (old : Bool) : Effect :=
  let emit := g.live && !g.sameId &&
    (if g.due then g.keep && (g.entry || old) else g.near)
  let known := if g.due then emit else old || emit
  ⟨emit, known, emit && !old, old && !known⟩

def trace (old : Bool) : List Lane → List Effect
  | [] => []
  | lane :: rest =>
    let e := transition lane old
    e :: trace e.known rest

/-- Models PartialMasks::resolve followed by apply_geometry. A clean key
    certifies ordered subject rows and viewer bits. Near/due and self are
    directed. The caller supplies current identity/liveness. -/
def repair (dirty : Bool) (cached exact : Lane) : Lane :=
  if dirty then exact else cached

theorem repair_trace (dirty : Nat → Bool) (cached exact : Nat → Lane)
    (clean : ∀ t, dirty t = false → cached t = exact t)
    (ticks : List Nat) (old : Bool) :
    trace old (ticks.map (fun t => repair (dirty t) (cached t) (exact t))) =
    trace old (ticks.map exact) := by
  have h : (fun t => repair (dirty t) (cached t) (exact t)) = exact := by
    funext t
    cases hd : dirty t with
    | false => simpa [repair, hd] using clean t hd
    | true => simp [repair, hd]
  rw [h]

/-- Capture the actual pure operation behind the cache hit guard. -/
theorem mask_hit {α β : Type} (kernel : α → β) (saved now : α)
    (sameInputs : saved = now) : kernel saved = kernel now := by rw [sameInputs]

/-- A partial packet plan chooses an ordered list of resident or freshly
    encoded frame bodies. current includes framing, padding and tail placement. -/
def body (blocks : List Nat) (encode : Nat → List UInt8) : List UInt8 :=
  blocks.flatMap encode

theorem partial_body_bytes (blocks : List Nat) (resident : Nat → Bool)
    (cached current : Nat → List UInt8)
    (validated : ∀ i, resident i = true → cached i = current i) :
    body blocks (fun i => if resident i then cached i else current i) =
    body blocks current := by
  have h : (fun i => if resident i then cached i else current i) = current := by
    funext i
    cases hr : resident i with
    | false => simp [hr]
    | true => simpa [hr] using validated i hr
  rw [h]

theorem current_headers_and_tail {α : Type} (header events payload tail : List α)
    (optimized : List α) (h : optimized = payload) :
    header ++ events ++ optimized ++ tail = header ++ events ++ payload ++ tail := by rw [h]

/-- Successful sendmmsg returns a prefix length; retry its remaining suffix. -/
theorem retry_suffix {α : Type} (packets : List α) (sent : Nat) :
    packets.take sent ++ packets.drop sent = packets := by simp

/-- Disjoint ownership in weighted_fanout at each recursive split. -/
theorem split_ownership (slot split stop : Nat) (live : slot < stop) :
    (slot < split ∨ split ≤ slot ∧ slot < stop) ∧
    ¬ (slot < split ∧ split ≤ slot ∧ slot < stop) := by omega

theorem crowd_record_bytes (players : Nat) :
    (players * (players - 1)) * 13 = players * ((players - 1) * 13) := Nat.mul_assoc _ _ _

/-- A receiver delivers the expected reliable sequence once. In-order retry
    progress presumes the expected frame and a subsequent ACK eventually arrive. -/
def receive (expected sequence : Nat) : Nat × Bool :=
  if sequence = expected then (expected + 1, true) else (expected, false)

theorem duplicate_after_delivery (expected : Nat) :
    receive (receive expected expected).1 expected = (expected + 1, false) := by
  simp [receive]

def useStep (elapsed balance rng : Nat) (draw : Nat → Nat × Nat) : Nat × Nat × Nat :=
  if elapsed < 20 then (15, balance, rng)
  else (0, balance + (draw rng).1, (draw rng).2)

theorem early_use_quiet (elapsed balance rng : Nat) (draw : Nat → Nat × Nat)
    (early : elapsed < 20) : useStep elapsed balance rng draw = (15,balance,rng) := by
  simp [useStep, early]

theorem legal_use_once (elapsed balance rng : Nat) (draw : Nat → Nat × Nat)
    (ready : 20 ≤ elapsed) :
    useStep elapsed balance rng draw = (0,balance + (draw rng).1,(draw rng).2) := by
  simp [useStep, Nat.not_lt.mpr ready]

def layerReason (valid terrain unlocked : Bool) : Nat :=
  if !valid || !terrain then 16 else if unlocked then 0 else 17

theorem terrain_before_unlock (valid unlocked : Bool) :
    layerReason valid false unlocked = 16 := by cases valid <;> cases unlocked <;> rfl

theorem locked_layer : layerReason true true false = 17 := rfl

/-- A word is interpreted only on its valid lanes. The width bound removes
    padded tail bits before enumerating IDs (append_mask / apply_geometry). -/
def lanes (width : Nat) (bit : Nat → Bool) : List Nat :=
  (List.range width).filter bit

theorem lane_membership (width i : Nat) (bit : Nat → Bool) :
    i ∈ lanes width bit ↔ i < width ∧ bit i = true := by
  simp [lanes]

theorem each_lane_once (width : Nat) (bit : Nat → Bool) :
    (lanes width bit).Nodup := List.Pairwise.filter bit List.nodup_range

def admitted (outer entry known self : Bool) : Bool :=
  !self && outer && (known || entry)
def departed (old next : Bool) : Bool := old && !next

theorem departure_bit (old next : Bool) :
    departed old next = true ↔ old = true ∧ next = false := by
  cases old <;> cases next <;> decide

/-- Word-lane and scalar due-phase predicates agree including self. -/
theorem due_lane (outer entry known self : Bool) :
    (transition ⟨true,self,true,false,entry,outer⟩ known).emit =
    admitted outer entry known self := by
  cases outer <;> cases entry <;> cases known <;> cases self <;> rfl

theorem near_between_due (entry keep : Bool) :
    transition ⟨true,false,false,true,entry,keep⟩ false =
      ⟨true,true,true,false⟩ := rfl

theorem retention_band (near : Bool) (known : Bool) :
    (transition ⟨true,false,true,near,false,true⟩ known).emit = known := by
  cases known <;> rfl

/-- The only data-dependent choice for a guarded coordinate block.
    native distance comparisons, with inclusive thresholds. -/
def classify (lo hi r exact : Nat) : Bool :=
  if hi ≤ r then true else if r < lo then false else decide (exact ≤ r)

theorem certified_or_exact (lo hi r exact : Nat) (bounds : lo ≤ exact ∧ exact ≤ hi) :
    classify lo hi r exact = decide (exact ≤ r) := by
  by_cases inside : hi ≤ r
  · have h : exact ≤ r := by omega
    simp [classify,inside,h]
  · by_cases outside : r < lo
    · have h : ¬ exact ≤ r := by omega
      simp [classify,inside,outside,h]
    · simp [classify,inside,outside]

/-- Finite ordered runs of STATE rows flatten to precisely the scalar byte
    sequence when adjoining ranges are coalesced without gaps. -/
theorem coalesce_records {α : Type} (left right : List α) (encode : α → List UInt8) :
    (left ++ right).flatMap encode = left.flatMap encode ++ right.flatMap encode := by
  simp

def packetRoom (reliable tail : Nat) := 1400 - (21 + 9 + reliable + tail)

theorem with_headers_fits (reliable tail records : Nat)
    (headersFit : 21 + 9 + reliable + tail ≤ 1400)
    (fits : records ≤ packetRoom reliable tail / 13) :
    21 + 9 + reliable + tail + 13 * records ≤ 1400 := by
  unfold packetRoom at fits
  omega

inductive Frame where
  | event (bytes : List UInt8)
  | state (bytes : List UInt8)
  | tickEnd (bytes : List UInt8)
  deriving DecidableEq

def snapshot (events states : List (List UInt8)) (tail : List UInt8) : List Frame :=
  events.map Frame.event ++ states.map Frame.state ++ [Frame.tickEnd tail]

theorem exactly_one_end (events states : List (List UInt8)) (tail : List UInt8) :
    (snapshot events states tail).filter (fun f => match f with
      | .tickEnd _ => true | _ => false) = [Frame.tickEnd tail] := by
  induction events with
  | cons _ _ ih => simpa [snapshot, List.cons_append] using ih
  | nil =>
    induction states with
    | nil => rfl
    | cons _ _ ih => simpa [snapshot, List.cons_append] using ih

/-- Slot reuse is safe only under this publication guard or equivalent
    ownership. IDs here represent distinct live sessions, independent of slot. -/
def publish (owner current last tick : Nat) := decide (owner = current ∧ last < tick)
theorem stale_session_blocked (owner current last tick : Nat) (changed : owner ≠ current) :
    publish owner current last tick = false := by simp [publish, changed]
theorem publication_advances (owner current last tick : Nat)
    (ok : publish owner current last tick = true) : last < tick := by
  have h : owner = current ∧ last < tick := by simpa [publish] using ok
  exact h.2

def pickStep {α : Type} (full xOnly yOnly stay : α) (valid : α → Bool) : α :=
  if valid full then full else if valid xOnly then xOnly else if valid yOnly then yOnly else stay

theorem slide_x_precedes_y {α : Type} (full xOnly yOnly stay : α) (valid : α → Bool)
    (blocked : valid full = false) (xok : valid xOnly = true) :
    pickStep full xOnly yOnly stay valid = xOnly := by simp [pickStep,blocked,xok]

theorem ack_at_rest {α : Type} (position : α) (seq : Nat) :
    ((position,seq) : α × Nat).1 = position ∧
    ((position,seq) : α × Nat).2 = seq := ⟨rfl,rfl⟩


/-- Geometry::prepare compares the full ordered rows, including IDs and
    coordinate bits, before carrying a word revision to its new location. -/
def newEpoch {α : Type} [DecidableEq α] (before after : α) (old clock : Nat) :=
  if before = after then old else clock

theorem two_word_guard {α : Type} [DecidableEq α]
    (a b a' b' : α) (ra rb clock : Nat) (fresh : max ra rb < clock)
    (hit : max (newEpoch a a' ra clock) (newEpoch b b' rb clock) = max ra rb) :
    a = a' ∧ b = b' := by
  by_cases ha : a = a' <;> by_cases hb : b = b'
  · exact ⟨ha,hb⟩
  · simp [newEpoch,ha,hb] at hit
    omega
  · simp [newEpoch,ha,hb] at hit
    omega
  · simp [newEpoch,ha,hb] at hit
    omega

theorem word_guard_masks {α β κ : Type} [DecidableEq α]
    (kernel : κ → α → α → β) (viewer : κ) (a b a' b' : α)
    (ra rb clock : Nat) (fresh : max ra rb < clock)
    (hit : max (newEpoch a a' ra clock) (newEpoch b b' rb clock) = max ra rb) :
    kernel viewer a b = kernel viewer a' b' := by
  obtain ⟨ha,hb⟩ := two_word_guard a b a' b' ra rb clock fresh hit
  rw [ha,hb]

/-- Per-recipient headers are fresh even when an older frame block is resident.
    The record bytes are owned by the queued plan until consumption. -/
def replaceHeader (oldHeader currentHeader payload : List UInt8) :=
  currentHeader ++ (oldHeader ++ payload).drop oldHeader.length

theorem persistent_frame (oldHeader currentHeader cached current : List UInt8)
    (validated : cached = current) :
    replaceHeader oldHeader currentHeader cached = currentHeader ++ current := by
  simp [replaceHeader,validated]

/-- Ordered scatter iovecs can be combined without changing a datagram's bytes. -/
def packet (data state records padding tail : List UInt8) : List UInt8 :=
  data ++ state ++ records ++ padding ++ tail

theorem scatter_packet (data oldState state cached current padding tail : List UInt8)
    (validated : cached = current) :
    data ++ replaceHeader oldState state cached ++ padding ++ tail =
    packet data state current padding tail := by
  rw [persistent_frame oldState state cached current validated]
  simp [packet,List.append_assoc]

def consentLayer (layer valid free unlocked : Bool) : Bool :=
  layer && valid && (free || unlocked)

theorem free_only_account (layer valid free : Bool) :
    consentLayer layer valid free false = (layer && valid && free) := by
  cases layer <;> cases valid <;> cases free <;> rfl

/-- Determinism of the seeded generator is sufficient when joins and period
    broadcasts both read the same oracle; no second RNG consumes the seed. -/
def periods {α : Type} (advance : α → α) : Nat → α → α
  | 0, state => state
  | n+1, state => advance (periods advance n state)

theorem hotspot_same_oracle {α : Type} (advance : α → α) (seed : α) (period : Nat) :
    periods advance (period+1) seed = advance (periods advance period seed) := rfl

theorem mandatory_near (entry keep due : Bool) (withinEntry : entry = true)
    (withinKeep : keep = true) (known : Bool) :
    (transition ⟨true,false,due,true,entry,keep⟩ known).emit = true := by
  subst entry
  subst keep
  cases due <;> cases known <;> rfl

/-- Applying the same loss selection to equal datagrams produces equal
    observations, including missing unreliable STATE packets. -/
theorem same_loss_trace {α : Type} (optimized scalar : List α) (h : optimized = scalar)
    (received : List Nat) :
    received.filterMap (fun i => optimized[i]?) =
    received.filterMap (fun i => scalar[i]?) := by rw [h]

theorem future_reliable_waits (expected later : Nat) (future : expected < later) :
    receive expected later = (expected,false) := by
  have h : later ≠ expected := by omega
  simp [receive,h]

theorem retry_delivers_expected (expected : Nat) :
    receive expected expected = (expected+1,true) := by simp [receive]

/-- A bounded cache can always return its reference implementation. -/
def fallback {α : Type} (candidate : Option α) (scalar : α) := candidate.getD scalar
theorem exhaustion_exact {α : Type} (scalar : α) : fallback none scalar = scalar := rfl

theorem wrap_nonzero (cursor : Nat) : 0 < 1 + cursor % 4294967295 := by omega

def nextPos {α : Type} (step : α → α) (p : α) (n : Nat) := periods step n p

theorem sleeping_all_observations {α : Type} (step : α → α) (p : α)
    (fixed : step p = p) (n : Nat) : nextPos step p n = p := by
  induction n with
  | zero => rfl
  | succ n ih =>
    change step (nextPos step p n) = p
    rw [ih,fixed]

/-- SpatialWorkers publishes cumulative offsets. Adjacent offsets give the
    sizes consumed here. Repeated cuts consume zero jobs. The final worker
    owns the remainder, including when there is only one worker. -/
def distribute {α : Type} : List Nat → List α → List (List α)
  | [], jobs => [jobs]
  | width :: widths, jobs => jobs.take width :: distribute widths (jobs.drop width)

theorem flatten_workers {α : Type} (widths : List Nat) (jobs : List α) :
    (distribute widths jobs).flatten = jobs := by
  induction widths generalizing jobs with
  | nil => simp [distribute]
  | cons w ws ih => simp [distribute, ih]

theorem rebalanced_live_jobs {α : Type} (live old newJobs : List α)
    (oldCuts newCuts : List Nat) (unique : live.Nodup)
    (oldOrder : old.Perm live) (newOrder : newJobs.Perm live) :
    ((distribute oldCuts old).flatten).Perm ((distribute newCuts newJobs).flatten) ∧
    ((distribute newCuts newJobs).flatten).Nodup := by
  rw [flatten_workers, flatten_workers]
  exact ⟨oldOrder.trans newOrder.symm, newOrder.symm.nodup_iff.mp unique⟩

/-- UDP frame prefix in little endian. The length counts the opcode and
    payload. The suffix can contain another frame or datagram padding. -/
def lengthPrefix (n : Nat) : List Nat := [n % 256, n / 256 % 256]
def decodeOne : List Nat → Option (List Nat × List Nat)
  | lo :: hi :: bytes =>
    let n := lo + 256 * hi
    if n = 0 ∨ bytes.length < n then none else some (bytes.take n, bytes.drop n)
  | _ => none

theorem frame_roundtrip (body rest : List Nat) (nonempty : 0 < body.length)
    (bounded : body.length < 65536) :
    decodeOne (lengthPrefix body.length ++ body ++ rest) = some (body,rest) := by
  have size : body.length % 256 + 256 * (body.length / 256 % 256) = body.length := by omega
  simp [lengthPrefix, decodeOne, size, Nat.ne_of_gt nonempty]

/-- A decoded reliable prefix must match consecutive sequence numbers.
    A future sequence stays buffered until its gap closes. The bound is
    the number of available entries plus the current delivered input. -/
def drainSeq (buffered : Nat → Bool) : Nat → Nat → List Nat
  | 0, _ => []
  | fuel+1, expected =>
    if buffered expected then expected :: drainSeq buffered fuel (expected+1) else []

def consecutive : Nat → Nat → List Nat
  | _, 0 => []
  | start, length+1 => start :: consecutive (start+1) length

theorem consecutive_append (start left right : Nat) :
    consecutive start left ++ consecutive (start+left) right =
    consecutive start (left+right) := by
  induction left generalizing start with
  | zero => simp [consecutive]
  | succ n ih =>
    simp only [Nat.succ_add, consecutive, List.cons_append]
    have shift : start + (n+1) = start+1+n := by omega
    rw [shift, ih]

theorem drain_sequence (buffered : Nat → Bool) (fuel expected : Nat) :
    drainSeq buffered fuel expected =
      consecutive expected (drainSeq buffered fuel expected).length := by
  induction fuel generalizing expected with
  | zero => rfl
  | succ n ih =>
    cases h : buffered expected with
    | false => simp [drainSeq,h,consecutive]
    | true =>
      simpa [drainSeq,h,consecutive] using congrArg (List.cons expected) (ih (expected+1))

def receiveTrace : List (Nat × (Nat → Bool)) → Nat → List Nat
  | [], _ => []
  | (fuel, available) :: rest, expected =>
    let delivered := drainSeq available fuel expected
    delivered ++ receiveTrace rest (expected + delivered.length)

theorem trace_contiguous (steps : List (Nat × (Nat → Bool))) (expected : Nat) :
    receiveTrace steps expected = consecutive expected (receiveTrace steps expected).length := by
  induction steps generalizing expected with
  | nil => rfl
  | cons step rest ih =>
    obtain ⟨fuel,available⟩ := step
    let delivered := drainSeq available fuel expected
    let later := receiveTrace rest (expected + delivered.length)
    change delivered ++ later = consecutive expected (delivered ++ later).length
    calc
      delivered ++ later =
          consecutive expected delivered.length ++ consecutive (expected + delivered.length) later.length :=
        (congrArg (fun xs => xs ++ later) (drain_sequence available fuel expected)).trans
          (congrArg (fun ys => consecutive expected delivered.length ++ ys) (ih (expected+delivered.length)))
      _ = consecutive expected (delivered.length + later.length) := consecutive_append .. 
      _ = consecutive expected (delivered ++ later).length := by rw [List.length_append]


/-! ## Exact crowd geometry and minimum number of whole-view templates
The signature uses native-kernel distance bits in stable subject order,
before self exclusion, known history, reliable events or packet packing.
For a non-due row the second bit is a canonical false placeholder.
These abstract lemmas do not establish IEEE-754 arithmetic correctness. -/
structure PhaseDistances where
  due : Bool
  near : Bool
  entry : Bool
  keep : Bool
  deriving DecidableEq, Repr

def phaseSignature (g : PhaseDistances) : Bool × Bool :=
  if g.due then (g.entry, g.keep) else (g.near, false)

def geometrySignature (subjects : List PhaseDistances) : List (Bool × Bool) :=
  subjects.map phaseSignature

theorem identical_geometry_has_identical_signature (a b : List PhaseDistances)
    (same : a = b) : geometrySignature a = geometrySignature b := by
  rw [same]

theorem one_template_requires_equal_geometry
    {Viewer Template Signature : Type}
    (signature : Viewer → Signature) (template : Viewer → Template)
    (decode : Template → Signature)
    (valid : ∀ v, decode (template v) = signature v)
    (v w : Viewer) (same : template v = template w) :
    signature v = signature w := by
  calc
    signature v = decode (template v) := (valid v).symm
    _ = decode (template w) := congrArg decode same
    _ = signature w := valid w

theorem different_signatures_need_different_templates
    {Viewer Template Signature : Type}
    (signature : Viewer → Signature) (template : Viewer → Template)
    (decode : Template → Signature)
    (valid : ∀ v, decode (template v) = signature v)
    (v w : Viewer) (different : signature v ≠ signature w) :
    template v ≠ template w := by
  intro same
  exact different (one_template_requires_equal_geometry signature template decode valid v w same)

/-- Pairwise distinct signatures necessarily occupy different template
    identities. Thus no correct whole-geometry reuse scheme can merge
    two different signature classes, whatever its representation. -/
theorem distinct_signatures_lower_bound
    {Viewer Template Signature : Type}
    (signature : Viewer → Signature) (template : Viewer → Template)
    (decode : Template → Signature)
    (valid : ∀ v, decode (template v) = signature v) :
    ∀ v w, signature v ≠ signature w → template v ≠ template w := by
  intro v w different
  exact different_signatures_need_different_templates
    signature template decode valid v w different

/-- One canonical template per different signature attains the lower
bound: the signature is a sufficient identity for the shared geometry. -/
theorem canonical_signature_template {Viewer Signature : Type}
    (signature : Viewer → Signature) (viewer : Viewer) :
    (fun s : Signature => s) (signature viewer) = signature viewer := rfl

theorem ten_thousand_colocated_one_geometry (g : List (Bool × Bool)) :
    ∃ representative : Fin 10000,
      ∀ viewer : Fin 10000,
        (fun (_ : Fin 10000) => g) viewer =
        (fun (_ : Fin 10000) => g) representative := by
  exact ⟨0, by intro viewer; rfl⟩

/-- Both viewers occupy one integer pixel, yet 50.25 > 50 and 49.75
<= 50. Exact 1/100 world-unit arithmetic avoids float proof premises. -/
theorem same_pixel_boundary_counterexample :
    5000 < (15050 - 10025 : Nat) ∧
    (15050 - 10075 : Nat) ≤ 5000 := by omega

theorem private_history_changes_due_delivery :
    transition ⟨true, false, true, false, false, true⟩ false ≠
    transition ⟨true, false, true, false, false, true⟩ true := by decide

/-! ## Executable local planner
Each candidate has a modeled additive cost. A node chooses an exact base
with boundary repairs, merged child plans plus split overhead, or
independent exact evaluation. Delivery bytes are charged separately.
The recurrence minimizes only these stated choices, not arbitrary graphs
or real wall-clock time. Ties select fewer representative bases. -/
structure GeometryCost where
  setup : Nat
  predicates : Nat
  maskWords : Nat
  patches : Nat
  deriving Repr, Inhabited

def GeometryCost.total (p : GeometryCost) : Nat :=
  p.setup + p.predicates + p.maskWords + p.patches

structure ViewGeometryPlan where
  representatives : List Nat
  assignments : List (Nat × Nat)
  cost : Nat
  deriving Repr, Inhabited

def chooseCheaper (a b : ViewGeometryPlan) : ViewGeometryPlan :=
  if a.cost < b.cost then a
  else if b.cost < a.cost then b
  else if a.representatives.length ≤ b.representatives.length then a
  else b

theorem chooseCheaper_min (a b : ViewGeometryPlan) :
    (chooseCheaper a b).cost = min a.cost b.cost := by
  by_cases hab : a.cost < b.cost
  · have hle : a.cost ≤ b.cost := Nat.le_of_lt hab
    simp [chooseCheaper, hab, Nat.min_eq_left hle]
  · by_cases hba : b.cost < a.cost
    · have hle : b.cost ≤ a.cost := Nat.le_of_lt hba
      simp [chooseCheaper, hab, hba, Nat.min_eq_right hle]
    · have heq : a.cost = b.cost := by omega
      by_cases hlen : a.representatives.length ≤ b.representatives.length
      · simp [chooseCheaper, hab, hba, hlen, heq]
      · simp [chooseCheaper, hab, hba, hlen, heq]

def mergeChildren (children : List ViewGeometryPlan) (splitOverhead : Nat) :
    ViewGeometryPlan :=
  { representatives := children.flatMap (·.representatives)
    assignments := children.flatMap (·.assignments)
    cost := splitOverhead + (children.map (·.cost)).sum }

def chooseNode (shared : ViewGeometryPlan) (children : List ViewGeometryPlan)
    (splitOverhead : Nat) (independent : ViewGeometryPlan) : ViewGeometryPlan :=
  chooseCheaper shared (chooseCheaper (mergeChildren children splitOverhead) independent)

theorem chooseNode_min (shared : ViewGeometryPlan) (children : List ViewGeometryPlan)
    (splitOverhead : Nat) (independent : ViewGeometryPlan) :
    (chooseNode shared children splitOverhead independent).cost =
      min shared.cost (min (mergeChildren children splitOverhead).cost independent.cost) := by
  simp only [chooseNode, chooseCheaper_min]


/-! ## Viewer-phased shared survey history
The native backend reconstructs the old full survey from actual prior
coordinates in the current row order. New near arrivals are exceptions;
retired identities are checked at their last survey position.
These lemmas describe the abstract relation and movement envelope,
not a proof of Rust memory safety or IEEE operations. -/

theorem near_previous_survey_inside
    (now previous age : Nat)
    (near : now ≤ 50) (cadence : age ≤ 3)
    (displacement : previous ≤ now + 10 * age) :
    previous ≤ 150 := by omega

theorem prior_member_in_expanded_axis_window
    (center old now delta : Int)
    (low : center - 150 ≤ old) (high : old ≤ center + 150)
    (movedLow : old - delta ≤ now) (movedHigh : now ≤ old + delta) :
    center - (150 + delta) ≤ now ∧ now ≤ center + (150 + delta) := by omega

def surveyKnown (oldVisible fresh : Bool) : Bool := oldVisible || fresh
def surveyEnter (oldVisible fresh current : Bool) : Bool :=
  current && !(surveyKnown oldVisible fresh)
def surveyLeave (oldVisible fresh current : Bool) : Bool :=
  surveyKnown oldVisible fresh && !current

theorem survey_enter_leave_reconstruct_membership
    (oldVisible fresh current : Bool) :
    ((surveyKnown oldVisible fresh && !surveyLeave oldVisible fresh current) ||
      surveyEnter oldVisible fresh current) = current := by
  cases oldVisible <;> cases fresh <;> cases current <;> decide

theorem survey_no_duplicate_info (oldVisible fresh : Bool)
    (known : surveyKnown oldVisible fresh = true) :
    surveyEnter oldVisible fresh true = false := by
  simp [surveyEnter, known]

theorem survey_disjoint_enter_leave (oldVisible fresh current : Bool) :
    (surveyEnter oldVisible fresh current && surveyLeave oldVisible fresh current) = false := by
  cases oldVisible <;> cases fresh <;> cases current <;> decide


/-! Own-tile first-touch repair. Native summaries store words in strictly
increasing first-row order and record the second occurrence once. A
self deletion affects only the containing word. The rest of the list
does not need sorting. -/
def repairInsert (key : Nat) : List Nat → List Nat
  | [] => [key]
  | x :: xs => if key < x then key :: x :: xs else x :: repairInsert key xs

theorem repairInsert_membership (key x : Nat) (xs : List Nat) :
    x ∈ repairInsert key xs ↔ x = key ∨ x ∈ xs := by
  induction xs with
  | nil => simp [repairInsert]
  | cons y ys ih =>
    by_cases h : key < y
    · simp [repairInsert,h]
    · simp [repairInsert,h,ih,or_comm,or_left_comm,or_assoc]

theorem first_touch_other_word_unchanged
    (self : Nat) (wordRows : List Nat) (notIn : self ∉ wordRows) :
    wordRows.filter (fun row => decide (row ≠ self)) = wordRows := by
  induction wordRows with
  | nil => rfl
  | cons r rs ih =>
    have hr : r ≠ self := by
      intro h
      apply notIn
      simp [h]
    have hs : self ∉ rs := by
      intro h
      apply notIn
      simp [h]
    simp only [List.filter, decide_eq_true hr, ↓reduceIte, ih hs]

theorem first_touch_removed_first (self second : Nat) (rest : List Nat)
    (different : second ≠ self) (absent : self ∉ rest) :
    ((self :: second :: rest).filter (fun row => decide (row ≠ self))).head? =
      some second := by
  simp [List.filter,different]


/-! Publication-wide displacement and history-membership refinement.
The native alignment validates identities before publishing the bitmap.
Integer bounds here refine the existing guarded shortcut, rather than
claiming a proof of IEEE arithmetic or the Rust execution. -/

theorem shared_survey_guard (shift viewer : Nat)
    (shared : shift ≤ 24) (included : viewer ≤ shift) :
    2 * (shift + viewer) ≤ 99 := by omega

theorem ordinary_survey_axis_budget (age subject viewer : Nat)
    (cadence : age ≤ 3) (s : subject ≤ 6 * age)
    (v : viewer ≤ 6 * age) :
    2 * (subject + viewer) ≤ 72 := by omega

structure HistoryMember where
  base : Bool
  fresh : Bool
  deriving DecidableEq

def HistoryMember.known (s : HistoryMember) : Bool := s.base || s.fresh

def historyStep (s : HistoryMember) (event : Bool × Bool) : HistoryMember :=
  if event.1 then ⟨event.2,false⟩
  else ⟨s.base,s.fresh || (event.2 && !s.base)⟩

def referenceHistoryStep (known : Bool) (event : Bool × Bool) : Bool :=
  if event.1 then event.2 else known || event.2

theorem history_step_refines (s : HistoryMember) (event : Bool × Bool) :
    (historyStep s event).known = referenceHistoryStep s.known event := by
  rcases s with ⟨base,fresh⟩
  rcases event with ⟨full,current⟩
  cases base <;> cases fresh <;> cases full <;> cases current <;> decide

theorem history_trace_refines (events : List (Bool × Bool)) (s : HistoryMember) :
    (events.foldl historyStep s).known =
      events.foldl referenceHistoryStep s.known := by
  induction events generalizing s with
  | nil => rfl
  | cons e es ih =>
    simp only [List.foldl_cons]
    rw [ih, history_step_refines]

theorem history_exact_enter (s : HistoryMember) (current : Bool) :
    surveyEnter s.base s.fresh current = (current && !s.known) := rfl

theorem history_full_departure (s : HistoryMember) (current : Bool) :
    surveyLeave s.base s.fresh current =
      (s.known && !(historyStep s (true,current)).known) := by
  rcases s with ⟨base,fresh⟩
  cases base <;> cases fresh <;> cases current <;> decide

theorem surviving_near_known (survives oldVisible currentNear : Bool)
    (certificate : survives = true → currentNear = true → oldVisible = true)
    (absent : survives = false → oldVisible = false) :
    (currentNear && oldVisible) = (currentNear && survives) := by
  cases survives <;> cases currentNear <;> cases oldVisible <;> simp_all


-- The bounded split comparison: a child either shares or evaluates
-- independently. The sum of independently minimized child costs is
-- no greater than any feasible combination of those choices.
def bestChildCosts : List (Nat × Nat) → Nat
  | [] => 0
  | (a,b) :: rest => min a b + bestChildCosts rest

def selectedChildCosts : List (Nat × Nat × Bool) → Nat
  | [] => 0
  | (a,b,shared) :: rest =>
    (if shared then a else b) + selectedChildCosts rest

theorem child_cost_minimal (a b : Nat) (shared : Bool) :
    min a b ≤ (if shared then a else b) := by
  cases shared
  · exact Nat.min_le_right _ _
  · exact Nat.min_le_left _ _

theorem split_cost_minimal (choices : List (Nat × Nat × Bool)) :
    bestChildCosts (choices.map (fun c => (c.1,c.2.1))) ≤
      selectedChildCosts choices := by
  induction choices with
  | nil => decide
  | cons c cs ih =>
    rcases c with ⟨a,b,shared⟩
    simp only [List.map_cons, bestChildCosts, selectedChildCosts]
    exact Nat.add_le_add (child_cost_minimal a b shared) ih

theorem split_lower_bound_prunes (lower actual best : Nat)
    (bound : lower ≤ actual) (prune : best ≤ lower) :
    best ≤ actual := Nat.le_trans prune bound

theorem whole_split_independent_minimal (whole split independent : Nat) :
    min (min whole independent) split ≤ whole ∧
    min (min whole independent) split ≤ independent ∧
    min (min whole independent) split ≤ split := by
  exact ⟨Nat.le_trans (Nat.min_le_left _ _) (Nat.min_le_left _ _),
    Nat.le_trans (Nat.min_le_left _ _) (Nat.min_le_right _ _),
    Nat.min_le_right _ _⟩


/-! Reliable scatter uses the same greedy frame sizes as the owned
packer. The private prefix ends at its actual residual capacity; the
record source is a sequence of immutable slices. These integer and
list lemmas do not claim kernel or Rust lifetime verification. -/
def frameCapacity (room : Nat) : Nat := (room - 9) / 13

theorem frame_capacity_fits (room : Nat) (h : 9 ≤ room) :
    9 + 13 * frameCapacity room ≤ room := by
  unfold frameCapacity
  omega

theorem frame_capacity_maximal (room : Nat) :
    room < 9 + 13 * (frameCapacity room + 1) := by
  unfold frameCapacity
  omega

theorem full_segment_capacity : frameCapacity (1400-21) = 105 := by decide

theorem scatter_fragment_budget (segs runs : Nat)
    (bounded : 3*segs + runs + 2 ≤ 154) :
    1 + segs + (runs+segs) + segs + 1 ≤ 154 := by omega

theorem borrowed_record_bytes {α : Type} (rows : List (List α)) :
    (rows.take 1 ++ rows.drop 1).flatten = rows.flatten := by
  rw [List.take_append_drop]

theorem private_prefix_scatter_bytes {α : Type}
    (pref header records padding tail : List α) :
    pref ++ (header ++ records) ++ (padding ++ tail) =
      pref ++ header ++ records ++ padding ++ tail := by
  simp only [List.append_assoc]

-- Abstract ownership partition: the directory is frozen throughout
-- fanout, and each slot has one registered port and each port one claim.
-- These are explicit premises, not axioms about the native scheduler.
theorem exclusive_port_owner
    (portOf workerOf : Nat → Nat) (slot portA portB workerA workerB : Nat)
    (a : portOf slot = portA) (b : portOf slot = portB)
    (wa : workerOf portA = workerA) (wb : workerOf portB = workerB) :
    workerA = workerB := by
  have hp : portA = portB := a.symm.trans b
  exact wa.symm.trans ((congrArg workerOf hp).trans wb)

theorem distinct_claims_disjoint
    (portOf workerOf : Nat → Nat) (slot workerA workerB : Nat)
    (a : workerOf (portOf slot) = workerA)
    (b : workerOf (portOf slot) = workerB)
    (different : workerA ≠ workerB) : False :=
  different (a.symm.trans b)


/-! ## Reliable quiet-suffix and cumulative ACK refinement

The five-tick resend delay uses a wrapping u32 timestamp, with MAX
reserved as NEVER. Sequence ordering, in contrast, is ordinary
non-wrapping cumulative ordering within a session. The bit-vector
lemmas describe actual 32-bit arithmetic and signed SIMD comparison;
they do not model the CPU instruction decoder or atomic memory model.
-/

theorem resend_signed_bias_exact (age : BitVec 32) :
    age.ult 5 = (age ^^^ 0x80000000).slt 0x80000005 := by
  bv_decide

theorem resend_native_lane_exact (tick sent : BitVec 32) :
    (!(sent == 0xffffffff) && (tick-sent).ult 5) =
      (!(sent == 0xffffffff) &&
        ((tick-sent) ^^^ 0x80000000).slt 0x80000005) := by
  bv_decide

theorem resend_wrapping_age_progress (tick sent elapsed : BitVec 32)
    (young : (tick-sent).ult 5 = true)
    (before : elapsed.ult (5-(tick-sent)) = true) :
    ((tick+elapsed)-sent).ult 5 = true := by
  bv_decide

theorem resend_wrapping_age_at_deadline (tick sent : BitVec 32)
    (young : (tick-sent).ult 5 = true) :
    (((tick+(5-(tick-sent)))-sent).ult 5) = false := by
  bv_decide

-- None is an unsent/NEVER entry. Zero is the invalid/expired hint.
-- For a real timestamp, use the already decoded unsigned age.
def resendRowWait : Option Nat → Nat
  | none => 0
  | some age => 5-age

def resendQueueWait : List (Option Nat) → Nat
  | [] => 5
  | row :: rows => min (resendRowWait row) (resendQueueWait rows)

theorem resend_queue_wait_le (queue : List (Option Nat)) (row : Option Nat)
    (member : row ∈ queue) : resendQueueWait queue ≤ resendRowWait row := by
  induction queue with
  | nil => simp at member
  | cons head rest ih =>
    rcases List.mem_cons.mp member with equal | tail
    · subst row
      exact Nat.min_le_left _ _
    · exact Nat.le_trans (Nat.min_le_right _ _) (ih tail)

theorem resend_row_wait_safe (row : Option Nat) (elapsed : Nat)
    (before : elapsed < resendRowWait row) :
    ∃ age, row = some age ∧ age+elapsed < 5 := by
  cases row with
  | none => simp [resendRowWait] at before
  | some age =>
    refine ⟨age,rfl,?_⟩
    simp only [resendRowWait] at before
    omega

theorem resend_queue_wait_safe (queue : List (Option Nat)) (row : Option Nat)
    (elapsed : Nat) (member : row ∈ queue)
    (before : elapsed < resendQueueWait queue) :
    ∃ age, row = some age ∧ age+elapsed < 5 :=
  resend_row_wait_safe row elapsed
    (Nat.lt_of_lt_of_le before (resend_queue_wait_le queue row member))

-- ACK removal removes only a prefix. Its old minimum deadline stays
-- conservative for every surviving row, even if the oldest was ACKed.
theorem resend_ack_prefix_wait (removed retained : List (Option Nat)) :
    resendQueueWait (removed ++ retained) ≤ resendQueueWait retained := by
  induction removed with
  | nil => exact Nat.le_refl _
  | cons row rows ih =>
    exact Nat.le_trans (Nat.min_le_right _ _) ih

-- The newest entry is checked first by quiet_wait. If it is NEVER,
-- the whole suffix is due regardless of the earlier timestamps.
theorem resend_new_tail_rejects (pref : List (Option Nat)) :
    resendQueueWait (pref ++ [none]) = 0 := by
  induction pref with
  | nil => rfl
  | cons row rows ih =>
    simp [resendQueueWait,resendRowWait,ih]

def dueAfter (elapsed : Nat) : Option Nat → Bool
  | none => true
  | some age => decide (5 ≤ age+elapsed)

theorem resend_quiet_prefix_empty (pref : List (Option Nat)) (elapsed : Nat)
    (before : elapsed < resendQueueWait pref) :
    pref.filter (dueAfter elapsed) = [] := by
  induction pref with
  | nil => rfl
  | cons row rows ih =>
    have one : elapsed < resendRowWait row :=
      Nat.lt_of_lt_of_le before (Nat.min_le_left _ _)
    have rest : elapsed < resendQueueWait rows :=
      Nat.lt_of_lt_of_le before (Nat.min_le_right _ _)
    rcases resend_row_wait_safe row elapsed one with ⟨age,eq,young⟩
    subst row
    have nd : ¬ 5 ≤ age+elapsed := by omega
    simp [dueAfter,nd,ih rest]

-- Exact output order is preserved when the old certified prefix is
-- skipped: all due entries in the appended suffix are still visited.
theorem resend_skip_prefix_exact (pref suffix : List (Option Nat))
    (elapsed : Nat) (before : elapsed < resendQueueWait pref) :
    (pref ++ suffix).filter (dueAfter elapsed) =
      suffix.filter (dueAfter elapsed) := by
  simp [List.filter_append,resend_quiet_prefix_empty pref elapsed before]

def cumulativeAck (old incoming published : Nat) : Nat :=
  max old (min incoming published)

theorem cumulative_ack_monotone (old incoming published : Nat) :
    old ≤ cumulativeAck old incoming published := by
  exact Nat.le_max_left _ _

theorem cumulative_ack_never_future (old incoming published : Nat)
    (valid : old ≤ published) :
    cumulativeAck old incoming published ≤ published := by
  unfold cumulativeAck
  exact Nat.max_le.mpr ⟨valid,Nat.min_le_right _ _⟩

theorem cumulative_ack_duplicate_or_stale (old incoming published : Nat)
    (stale : incoming ≤ old) :
    cumulativeAck old incoming published = old := by
  unfold cumulativeAck
  exact Nat.max_eq_left (Nat.le_trans (Nat.min_le_left _ _) stale)

theorem cumulative_ack_duplicate_idempotent (old incoming published : Nat) :
    cumulativeAck (cumulativeAck old incoming published) incoming published =
      cumulativeAck old incoming published := by
  unfold cumulativeAck
  exact Nat.max_eq_left (Nat.le_max_right _ _)


/-- A byte-budget flush is a FIFO partition, not a packet admission limit.
    The oversized singleton case is intentional. Natural arithmetic models
    the native saturated comparison for budgets below the machine maximum. -/
def flushBefore (count queued next budget : Nat) : Bool :=
  decide (budget ≠ 0 ∧ count ≠ 0 ∧ budget < queued + next)

theorem empty_batch_accepts_oversized (next budget : Nat) :
    flushBefore 0 0 next budget = false := by
  simp [flushBefore]

theorem disabled_byte_budget (count queued next : Nat) :
    flushBefore count queued next 0 = false := by
  simp [flushBefore]

theorem retained_batch_within_budget (count queued next budget : Nat)
    (hc : count ≠ 0) (hb : budget ≠ 0)
    (keep : flushBefore count queued next budget = false) :
    queued + next ≤ budget := by
  apply Classical.byContradiction
  intro h
  have over : budget < queued + next := by omega
  simp [flushBefore, hc, hb, over] at keep

theorem flush_preserves_fifo {α : Type} (pref suffix : List α) (next : α) :
    pref ++ ([next] ++ suffix) = (pref ++ [next]) ++ suffix := by
  simp [List.append_assoc]

/-- Sorting port jobs does not change the set of recipients when the
    schedule is a permutation and each port owns disjoint recipients.
    This conditional lemma is not a proof of measured scheduler optimality. -/
theorem port_schedule_preserves_jobs {α : Type} (jobs scheduled : List α)
    (h : scheduled.Perm jobs) (job : α) :
    job ∈ scheduled ↔ job ∈ jobs := h.mem_iff


/-- Abstract farthest-prefix scheduler. Each prefix value is accumulated
    estimated work, not measured CPU time. The native partition_point is
    required to implement the maximal feasible endpoint contract. -/
def greedyReach (step : Nat → Nat) (start : Nat) : Nat → Nat
  | 0 => start
  | n+1 => step (greedyReach step start n)

/-- After the same number of cuts, the farthest feasible-prefix strategy
    reaches at least as far as every other feasible ordered partition.
    This is the key greedy feasibility argument for nonnegative weights. -/
theorem greedy_prefix_dominates
    (pref : Nat → Nat) (mono : ∀ a b, a ≤ b → pref a ≤ pref b)
    (limit : Nat) (step : Nat → Nat)
    (forward : ∀ a, a ≤ step a)
    (maximal : ∀ a b, a ≤ b → pref b ≤ pref a + limit → b ≤ step a)
    (cuts : Nat → Nat) (start : cuts 0 = 0)
    (budget : ∀ n, pref (cuts (n+1)) ≤ pref (cuts n) + limit) :
    ∀ n, cuts n ≤ greedyReach step 0 n := by
  intro n
  induction n with
  | zero => simp [greedyReach, start]
  | succ n ih =>
    change cuts (n+1) ≤ step (greedyReach step 0 n)
    by_cases h : cuts (n+1) ≤ greedyReach step 0 n
    · exact Nat.le_trans h (forward _)
    · have hn : greedyReach step 0 n ≤ cuts (n+1) := by omega
      have hp := mono _ _ ih
      have hb := budget n
      exact maximal _ _ hn (by omega)

/-- The first feasible integer capacity is the global minimum when
    feasibility is monotone. This states the search's postcondition,
    not a hardware scheduling or Rust binary-search refinement proof. -/
theorem minimum_from_predecessor
    (valid : Nat → Prop) (mono : ∀ a b, a ≤ b → valid a → valid b)
    (best : Nat) (ok : valid best)
    (reject : 0 < best → ¬ valid (best-1)) :
    valid best ∧ ∀ k, valid k → best ≤ k := by
  refine ⟨ok, ?_⟩
  intro k hk
  apply Classical.byContradiction
  intro h
  have positive : 0 < best := by omega
  have below : k ≤ best-1 := by omega
  exact reject positive (mono k (best-1) below hk)

/-- A whole-plan memo is sound only for the identical ordered runs and
    immutable publication. Per-client headers/tail are built separately.
    Hash equality alone cannot establish either hypothesis. -/
theorem publication_memo_bytes
    (saved requested : List Nat) (oldRows currentRows : Nat → List UInt8)
    (cached : List UInt8) (stored : cached = body saved oldRows)
    (sameRuns : saved = requested) (samePublication : oldRows = currentRows) :
    cached = body requested currentRows := by
  simpa [sameRuns, samePublication] using stored


/-- Model the active header byte selection. Full STATE rows use a base
    template and replace the segment index; partial/tail-only rows
    supply their own complete base. No old bank byte may be observed. -/
def rearmedHeader (base : Nat → UInt8) (indexByte : UInt8)
    (indexOffset offset : Nat) : UInt8 :=
  if offset = indexOffset then indexByte else base offset

theorem rearmed_header_exact
    (base reference : Nat → UInt8) (indexByte : UInt8) (indexOffset : Nat)
    (indexCorrect : reference indexOffset = indexByte)
    (otherCorrect : ∀ i, i ≠ indexOffset → reference i = base i) :
    rearmedHeader base indexByte indexOffset = reference := by
  funext i
  by_cases h : i = indexOffset
  · subst i
    simp [rearmedHeader, indexCorrect]
  · simp [rearmedHeader, h, otherCorrect i h]

/-- Prefix rewrite and suffix zeroing are sufficient for fresh frame
    equality irrespective of the old allocation's previous contents.
    Exclusive Arc ownership is a separate native safety invariant. -/
theorem recycled_frame_exact
    (written fresh : Nat → UInt8) (len : Nat)
    (prefixCorrect : ∀ i, i < len → written i = fresh i)
    (paddingZero : ∀ i, len ≤ i → written i = 0)
    (freshPadding : ∀ i, len ≤ i → fresh i = 0) :
    written = fresh := by
  funext i
  by_cases h : i < len
  · exact prefixCorrect i h
  · have ge : len ≤ i := by omega
    rw [paddingZero i ge, freshPadding i ge]

/-- Inactive dense lanes are already zero. Clearing only active lanes
    is therefore exactly equivalent to clearing the whole backing span. -/
def sparseClear (active bits : Nat → Bool) (i : Nat) : Bool :=
  if active i then false else bits i

theorem dense_clear_equivalent (active bits : Nat → Bool)
    (inactiveZero : ∀ i, active i = false → bits i = false) :
    sparseClear active bits = fun _ => false := by
  funext i
  cases h : active i with
  | false => simp [sparseClear, h, inactiveZero i h]
  | true => simp [sparseClear, h]

/-- Exact equality of the dense backing bitsets means there are no
    dense departures. Sparse identities remain an independent set. -/
theorem equal_dense_no_departures (old next : Nat → Bool)
    (equal : old = next) (i : Nat) :
    departed (old i) (next i) = false := by
  rw [equal]
  cases h : next i <;> simp [departed, h]


/-- A validated slot can be read again without another key comparison
    while the producer's entry bank remains unchanged. This is a model
    of the observation/consumption interval, not of concurrent memory. -/
theorem resolved_slot_stable {α : Type} (before after : Nat → Option α)
    (slot : Nat) (value : α) (validated : before slot = some value)
    (unchanged : after = before) : after slot = some value := by
  rw [unchanged]
  exact validated

/-- The dirty bitmap must mark every occupied ephemeral slot.
    Clearing only marked slots then has the same observable result
    as clearing the entire table. Persistent entries are excluded. -/
def clearMarked {α : Type} (marked : Nat → Bool)
    (bank : Nat → Option α) (i : Nat) : Option α :=
  if marked i then none else bank i

theorem dirty_clear_complete {α : Type} (marked : Nat → Bool)
    (bank : Nat → Option α)
    (inactive : ∀ i, marked i = false → bank i = none) :
    clearMarked marked bank = fun _ => none := by
  funext i
  cases h : marked i with
  | false => simp [clearMarked, h, inactive i h]
  | true => simp [clearMarked, h]

/-- Repeated marking is idempotent, so replacing a marked entry
    cannot increase the number of distinct cleanup slots. -/
theorem duplicate_mark_idempotent (old : Bool) :
    (old || true) || true = old || true := by
  cases old <;> rfl

/-- A successful admission leaves the bounded metadata cache within
    its configured count limit. Each retained allocation has a separate
    native capacity guard; contention simply rejects admission. -/
theorem metadata_pool_count_bound (count limit : Nat)
    (room : count < limit) : count + 1 ≤ limit := by omega

/-- Clearing previously used metadata must leave the newly constructed
    sequence independent of the previous allocation's logical contents. -/
theorem metadata_rebuild_exact {α : Type} (old fresh : List α) :
    (old.take 0) ++ fresh = fresh := by simp


/-- A shared prefix and cached suffix are a partition of the same
    ordered stream. Segment alignment is needed to reuse existing frame
    blocks, not to justify a change in visibility order. -/
theorem shared_prefix_suffix_exact {α : Type} (stream : List α) (n : Nat) :
    stream.take n ++ stream.drop n = stream := by
  exact List.take_append_drop n stream

/-- An in-range local GSO index yields an in-range global wire index.
    The wire count is bounded separately from per-message capacity. -/
theorem grouped_wire_index_bound (first segment groupCount wireCount : Nat)
    (inside : segment < groupCount) (ends : first + groupCount ≤ wireCount)
    (wireFits : wireCount ≤ 255) :
    first + segment < wireCount ∧ first + segment < 256 := by omega

theorem grouped_full_message_bound (segs : Nat) (bounded : segs ≤ 40) :
    segs * 1400 ≤ 56000 := by omega

/-- Prefix and suffix have identical bit membership under union,
    independent of first-touch order (proved separately in the native
    ordered-word path). -/
theorem known_union_all_known (a b known : Bool)
    (aKnown : a = true → known = true)
    (bKnown : b = true → known = true)
    (accepted : (a || b) = true) : known = true := by
  cases a <;> cases b <;> simp_all

/-- Exact journal replacement: a live unchanged slot is retained;
    a changed slot occurs only in the replacement stream. -/
theorem delta_slot_exclusive (old now : Option Nat) (key : Nat)
    (oldLive : old = some key)
    (retained : old = now) : now = some key := by
  rw [← retained]
  exact oldLive

theorem stale_job_rejected (old now : Option Nat) (key : Nat)
    (oldLive : old = some key) (changed : old ≠ now) : now ≠ some key := by
  intro h
  apply changed
  rw [oldLive, h]

/-- A successful cursor claim consumes a nonempty prefix of its remaining
    range. Two sequential successful claims cannot overlap. The Rust CAS
    linearization and unique job directory are separate obligations. -/
theorem claim_partition (start stop width : Nat)
    (live : start < stop) (positive : 0 < width) :
    start < min (start + width) stop ∧ min (start + width) stop ≤ stop := by omega

theorem successive_claims_disjoint (a b c i : Nat)
    (first : a ≤ i ∧ i < b) (second : b ≤ i ∧ i < c) : False := by omega

theorem claim_union (a b c i : Nat) (ab : a ≤ b) (bc : b ≤ c) :
    (a ≤ i ∧ i < c) ↔ ((a ≤ i ∧ i < b) ∨ (b ≤ i ∧ i < c)) := by omega

/-- An admitted weighted claim is bounded by its count and represented
    work budget, unless it must consume a single indivisible viewer.
    The native prefix is immutable and monotone for this publication. -/
theorem weighted_claim_bound (start stop width cost budget : Nat)
    (nonempty : start < stop) (within : stop ≤ start + width)
    (admitted : stop = start + 1 ∨ cost ≤ budget) :
    0 < stop - start ∧ stop - start ≤ width ∧
      (stop - start = 1 ∨ cost ≤ budget) := by omega

/-- Saturated prefix differences can be zero for nonempty ranges;
    a count tie-break keeps those ranges eligible for a claim. -/
theorem weighted_remaining_progress (start stop : Nat) (live : start < stop) :
    0 < stop - start := by omega

/-- Phase samples are selected modulo four, not by a mutable worker id.
    Each repeat of the same subject phase addresses the same bucket. -/
theorem spatial_phase_repeat (tick : Nat) :
    (tick + 4) % 4 = tick % 4 := by omega

/-- A pure grouping function may reuse its result only after all
    shape inputs agree. Current payload bytes and recipient headers
    are not part of the cached shape. -/
theorem group_shape_reuse_exact {R S : Type}
    (group : Nat → Nat → Nat → Nat → List R → S)
    (oldCount newCount oldRows newRows oldPrefix newPrefix oldTail newTail : Nat)
    (oldRuns newRuns : List R)
    (hc : oldCount = newCount) (hr : oldRows = newRows)
    (hp : oldPrefix = newPrefix) (ht : oldTail = newTail)
    (hs : oldRuns = newRuns) :
    group oldCount oldRows oldPrefix oldTail oldRuns =
      group newCount newRows newPrefix newTail newRuns := by
  rw [hc, hr, hp, ht, hs]

theorem recycled_run_storage_exact {R : Type} (old fresh : List R) :
    old.take 0 ++ fresh = fresh := by simp

/-- Recycling an empty wrapper changes no logical block list.
    Exclusive native Arc ownership is the separate mutation guard. -/
theorem recycled_shared_body_exact {R : Type} (old fresh : List R) :
    old.take 0 ++ fresh = fresh := by simp

/-- Retain at most the bounded socket/width footprint; no delivery
    limit is derived from the optional free-list size. -/
theorem inline_plan_cache_bound (ports width : Nat) :
    max 64 (min (max ports 1) 32 * min width 64) ≤ 2048 := by
  have hp : min (max ports 1) 32 ≤ 32 := Nat.min_le_right _ _
  have hw : min width 64 ≤ 64 := Nat.min_le_right _ _
  have hm : min (max ports 1) 32 * min width 64 ≤ 32 * 64 :=
    Nat.mul_le_mul hp hw
  omega

theorem owner_pool_admission_bound (old limit : Nat) (room : old < limit) :
    old + 1 ≤ limit := by omega

/-- Every feasible assignment must accommodate each individual
    indivisible port and the aggregate capacity. -/
theorem port_capacity_lower_bound (work workers cap job : Nat)
    (allFit : work ≤ workers * cap) (jobFit : job ≤ cap) :
    job ≤ cap ∧ work ≤ workers * cap := ⟨jobFit, allFit⟩

/-- Removing a pending job makes it unavailable to every subsequent
    claim. The native atomic CAS supplies the linearization order. -/
def removePort (pending : Nat → Bool) (chosen : Nat) : Nat → Bool :=
  fun i => if i = chosen then false else pending i

theorem port_claim_exclusive (pending : Nat → Bool) (chosen : Nat) :
    removePort pending chosen chosen = false := by simp [removePort]

theorem port_claim_preserves_others (pending : Nat → Bool) (chosen other : Nat)
    (different : other ≠ chosen) :
    removePort pending chosen other = pending other := by
  simp [removePort, different]

/-- The heuristic admits only a schedule within nine eighths of the
    rounded divisible-work target. This is a model of estimated work,
    not a proof about Linux execution time. -/
theorem admitted_port_schedule_bound (makespan average : Nat)
    (admitted : makespan * 8 ≤ average * 9) :
    makespan ≤ average + average / 8 := by omega

/-- A complete delta provides the current value on changed rows, and
    the previous value everywhere else. A missing publication is not
    admitted to this model by the native publication-generation guard. -/
theorem certified_geometry_delta_exact {R : Type}
    (old current : Nat → R) (changed : Nat → Bool)
    (unchanged : ∀ i, changed i = false → old i = current i) :
    (fun i => if changed i then current i else old i) = current := by
  funext i
  cases h : changed i with
  | false => simp [h, unchanged i h]
  | true => simp [h]

/-- A flags-only wire delta need not invalidate a geometry epoch when
    the entire geometry record is equal. -/
theorem geometry_equal_delta_preserves_epoch {R : Type} [DecidableEq R]
    (old fresh : R) (epoch clock : Nat) (same : old = fresh) :
    (if old = fresh then epoch else clock) = epoch := by
  classical
  simp [same]

theorem geometry_word_contains_row (row start lanes : Nat)
    (within : start ≤ row) (positive : 0 < lanes) :
    start + (row - start) / lanes * lanes ≤ row := by
  have h := Nat.div_mul_le_self (row - start) lanes
  omega

/-- All local tokens for the same publication resolve to the same
    immutable owner. A conflicting source is stored individually.
    Native Arc lifetimes and synchronous queue draining are separate
    obligations of the Rust implementation. -/
def inlineSource {α : Type} (bank : Option α) (source : α) : α :=
  match bank with
  | none => source
  | some saved => saved

theorem inline_source_equal {α : Type} (bank : Option α) (source : α)
    (compatible : ∀ saved, bank = some saved → saved = source) :
    inlineSource bank source = source := by
  cases bank with
  | none => rfl
  | some saved => exact compatible saved rfl

/-- A bank holding one snapshot for a nonempty worker replaces one
    owner increment per plan with one per worker; this is an operation
    count, not a wall-clock guarantee. -/
theorem inline_owner_increment_bound (workers plans : Nat)
    (nonempty : workers ≤ plans) : 2 * workers ≤ 2 * plans := by omega

/-- Appending new immutable owners cannot change an admitted index.
    The native bank's retained Arc prevents reuse of its identity
    while any queued token may still reference the owner. -/
theorem inline_body_append_preserves {R : Type} (bank extra : List R)
    (i : Nat) (valid : i < bank.length) :
    (bank ++ extra)[i]? = bank[i]? := by
  induction bank generalizing i with
  | nil => simp at valid
  | cons head rest ih =>
    cases i with
    | zero => rfl
    | succ i =>
      have h : i < rest.length := by simpa using valid
      simpa using ih i h

/-- Admission adds at most one owner, never growing beyond the cap. -/
theorem inline_body_cap (used cap : Nat) (room : used < cap) :
    used + 1 ≤ cap := by omega

/-- Count model for ordered source spans split at segment boundaries:
    at most one header and padding per segment, one tail and at most
    one additional prefix span. Native layout admission is separate. -/
theorem scatter_fragment_bound (segments runs headers pads payload tails : Nat)
    (h : headers ≤ segments) (p : pads ≤ segments)
    (b : payload ≤ runs + segments + 1) (t : tails ≤ 1) :
    headers + pads + payload + tails ≤ 3 * segments + runs + 2 := by omega

theorem scatter_shared_fragment_bound (segments headers bodies tails : Nat)
    (h : headers ≤ segments) (b : bodies ≤ segments) (t : tails ≤ 1) :
    headers + bodies + tails ≤ 2 * segments + 1 := by omega

/-- A validated prefix and fully refreshed suffix reconstruct exactly
    the authoritative current publication. No incomplete delta is
    admitted as a geometry certificate. -/
theorem dense_suffix_refresh_exact {R : Type}
    (pref : Nat) (validated fresh current : Nat → R)
    (hp : ∀ i, i < pref → validated i = current i)
    (hs : ∀ i, pref ≤ i → fresh i = current i) :
    (fun i => if i < pref then validated i else fresh i) = current := by
  funext i
  by_cases h : i < pref
  · simp [h, hp i h]
  · simp [h, hs i (Nat.le_of_not_gt h)]

/-- The dense restart used prefix + total row visits; continuation visits
    the already checked prefix and only the unvisited suffix. -/
theorem dense_suffix_visit_count (pref total : Nat)
    (within : pref ≤ total) :
    pref + (total - pref) = total ∧
    total ≤ pref + total := by omega

/-- A complete coordinate-change journal certifies an unchanged
    tile whenever none of its constituent rows are marked. Any pure
    extent reduction then gives the exact same result. -/
theorem clean_tile_extent_exact {R E : Type}
    (old current : Nat → R) (changed : Nat → Bool)
    (rows : List Nat) (extent : List R → E)
    (complete : ∀ i, changed i = false → old i = current i)
    (clean : ∀ i, i ∈ rows → changed i = false) :
    extent (rows.map old) = extent (rows.map current) := by
  have same : rows.map old = rows.map current := by
    induction rows with
    | nil => rfl
    | cons head tail ih =>
      have h : old head = current head := complete head (clean head (by simp))
      have ht : ∀ i, i ∈ tail → changed i = false := by
        intro i hi
        exact clean i (by simp [hi])
      simp [h, ih ht]
  rw [same]

/-- Disjoint half-open tile spans cannot share a changed row. -/
theorem tile_span_disjoint (a b c d row : Nat)
    (ordered : b ≤ c) (left : a ≤ row ∧ row < b)
    (right : c ≤ row ∧ row < d) : False := by omega

/-- Count occupied columns strictly below the requested column.
    This models BitmapRow's prefix-popcount rank; occupancy completeness
    and the bitmap representation are native construction invariants. -/
def extentColumnRank (col : Nat) : List Nat → Nat
  | [] => 0
  | x :: xs => (if x < col then 1 else 0) + extentColumnRank col xs

theorem extent_rank_append (col : Nat) (left right : List Nat) :
    extentColumnRank col (left ++ right) =
      extentColumnRank col left + extentColumnRank col right := by
  induction left with
  | nil => simp [extentColumnRank]
  | cons head tail ih => simp [extentColumnRank, ih, Nat.add_assoc]

theorem extent_rank_all_below (col : Nat) (xs : List Nat)
    (below : ∀ x, x ∈ xs → x < col) :
    extentColumnRank col xs = xs.length := by
  induction xs with
  | nil => rfl
  | cons head tail ih =>
    have hh : head < col := below head (by simp)
    have ht : ∀ x, x ∈ tail → x < col := by
      intro x hx
      exact below x (by simp [hx])
    simp [extentColumnRank, hh, ih ht, Nat.add_comm]

theorem extent_rank_none_below (col : Nat) (xs : List Nat)
    (above : ∀ x, x ∈ xs → col ≤ x) :
    extentColumnRank col xs = 0 := by
  induction xs with
  | nil => rfl
  | cons head tail ih =>
    have hh : ¬ head < col := Nat.not_lt_of_ge (above head (by simp))
    have ht : ∀ x, x ∈ tail → col ≤ x := by
      intro x hx
      exact above x (by simp [hx])
    simp [extentColumnRank, hh, ih ht]

/-- Within a strictly ordered occupied row, the number of occupied
    columns below col is exactly the ordinal of its subject tile.
    Preceding phase rows contribute precisely rowBase. -/
theorem extent_rank_tile_exact (rowBase col : Nat) (before after : List Nat)
    (lower : ∀ x, x ∈ before → x < col)
    (upper : ∀ x, x ∈ after → col ≤ x) :
    rowBase + extentColumnRank col (before ++ col :: after) =
      rowBase + before.length := by
  rw [extent_rank_append, extent_rank_all_below col before lower]
  simp [extentColumnRank, extent_rank_none_below col after upper]

/-- A prefix-popcount decomposition is additive over disjoint,
    ordered occupied columns. -/
theorem extent_prefix_rank_exact (col : Nat) (earlier word later : List Nat)
    (lower : ∀ x, x ∈ earlier → x < col)
    (upper : ∀ x, x ∈ later → col ≤ x) :
    extentColumnRank col (earlier ++ word ++ later) =
      earlier.length + extentColumnRank col word := by
  simp only [extent_rank_append, extent_rank_all_below col earlier lower,
    extent_rank_none_below col later upper, Nat.add_zero]

/-- Exact integer crossover, with positive worst-case binary search
    level count. No rounding or overflow in the division formulation. -/
theorem extent_crossover_exact (tiles affected levels : Nat)
    (positive : 0 < levels) :
    affected ≤ tiles / levels ↔ affected * levels ≤ tiles := by
  exact Nat.le_div_iff_mul_le positive

theorem extent_adaptive_fallback_minimum (tiles affected levels : Nat)
    (positive : 0 < levels) :
    (if affected ≤ tiles / levels then affected * levels else tiles) =
      min (affected * levels) tiles := by
  by_cases h : affected ≤ tiles / levels
  · have h' := (extent_crossover_exact tiles affected levels positive).mp h
    simp [h, Nat.min_eq_left h']
  · have h' : ¬ affected * levels ≤ tiles :=
      fun bound => h ((extent_crossover_exact tiles affected levels positive).mpr bound)
    have upper : tiles ≤ affected * levels := by omega
    simp [h, Nat.min_eq_right upper]

/-- With no index-construction charge, a constant-time rank query
    per affected tile is never more logical lookups than either
    worst-case alternative. This is NOT a CPU-cycle lower bound. -/
theorem extent_existing_rank_dominates (tiles affected levels : Nat)
    (fits : affected ≤ tiles) (positive : 0 < levels) :
    affected ≤ min (affected * levels) tiles := by
  have mulBound : affected * 1 ≤ affected * levels :=
    Nat.mul_le_mul_left affected (Nat.succ_le_of_lt positive)
  exact Nat.le_min.mpr ⟨by simpa using mulBound, fits⟩

/-- Different lookup implementations that select the same unique
    containing span have identical native extent-reduction inputs. -/
theorem extent_lookup_same_reduction {R E : Type}
    (a b : Nat) (spans : Nat → List R) (reduce : List R → E)
    (same : a = b) :
    reduce (spans a) = reduce (spans b) := by rw [same]

/- The two fixed subject bands share a publication. Band 1 moves the
   viewer's survey turn forward two slots in the same four-tick cycle. -/
def bandTurn (phase band : Nat) := (phase + 2 * band) % 4

theorem xor_two_turn : ∀ phase : Fin 4,
    (phase.val ^^^ 2) = bandTurn phase.val 1 := by decide

theorem staggered_bands (phase : Nat) :
    bandTurn phase 0 ≠ bandTurn phase 1 := by
  unfold bandTurn
  omega

theorem four_tick_service (tick phase band : Nat) :
    ∃ wait : Nat, wait < 4 ∧ (tick + wait) % 4 = bandTurn phase band := by
  refine ⟨(bandTurn phase band + 4 - tick % 4) % 4, ?_, ?_⟩
  · omega
  · unfold bandTurn
    omega

theorem same_band_after_wrap (tick phase band : Nat) :
    ((tick % 4294967296) % 4 = bandTurn phase band) ↔
    (tick % 4 = bandTurn phase band) := by
  have h : tick % 4294967296 % 4 = tick % 4 := Nat.mod_mod_of_dvd tick (by decide)
  rw [h]

theorem band_emits_near (g : Lane) (old : Bool)
    (live : g.live = true) (other : g.sameId = false) (near : g.near = true)
    (entry : g.entry = true) (keep : g.keep = true) :
    (transition g old).emit = true := by
  simp [transition, live, other, near, entry, keep]

/- The survey backend uses the same 150-unit radius for entry and
   retention. A successful full survey therefore supersedes either
   band's prior membership, allowing a shared frame at mode changes. -/
theorem common_publication (inside old : Bool) :
    (transition ⟨true,false,true,false,inside,inside⟩ old).known = inside := by
  cases inside <;> cases old <;> rfl

theorem near_only_turn (tick phase band : Nat) (skip : tick % 2 ≠ phase % 2) :
    tick % 4 ≠ bandTurn phase band := by
  unfold bandTurn
  omega

/- Conditional on the measured displacement bound for each axis of
   both surviving players, the triangle inequality leaves four units
   of slack. Native comparisons are checked by the separate audit. -/
theorem fused_near_margin (shift : Nat) (bounded : shift ≤ 24) :
    50 + 2 * shift + 2 * shift ≤ 146 := by omega

theorem fused_near_no_events (inside : Bool) :
    transition ⟨true,false,false,true,inside,inside⟩ true =
      ⟨true,true,false,false⟩ := rfl

/- A failed prefix, including a partial plain UDP fallback, cannot make
   the next nonempty group ready. Other sessions have distinct cursors. -/
theorem next_group_ready (offset accepted count : Nat) :
    offset + accepted = offset + count ↔ accepted = count := by omega

theorem prefix_stops_suffix (start accepted size next : Nat)
    (short : accepted < size) (suffix : start + size ≤ next) :
    start + accepted < next := by omega

theorem one_ready_group (front a b size : Nat)
    (positive : 0 < size) (separate : a + size ≤ b) :
    ¬ (front = a ∧ front = b) := by omega

theorem largest_inline_train (n : Nat) (bound : n ≤ 46) :
    n * 1400 ≤ 65507 ∧ 47 * 1400 > 65507 := by omega

end MpfFanout

namespace MpfFanout.Tail

/- A lane admits one owned final batch in an epoch. After the producer
   join there are no more offers. send is one mutex-protected completion
   attempt by a writer or by the simulation at the fence. The model counts
   whole submission attempts, not kernel acceptance or physical delivery. -/
inductive State where
  | empty | ready | done
  deriving DecidableEq

def offer : State → State
  | .empty => .ready
  | s => s

def send : State → State
  | .ready => .done
  | s => s

def count : State → Nat
  | .ready => 1
  | _ => 0

abbrev safe (s : State) : Prop := s ≠ .ready

theorem one_slot (s : State) : offer (offer s) = offer s ∧ offer s ≠ .empty := by
  cases s <;> decide

theorem fence (s : State) :
    safe (send s) ∧ send (send s) = send s ∧ count s + count (send s) = count s := by
  cases s <;> decide

theorem late_race (writerFirst : Bool) :
    let s := offer .empty
    let prior := if writerFirst then send s else s
    (if writerFirst then count s else 0) + count prior = 1 ∧ send prior = .done := by
  cases writerFirst <;> decide

theorem both_retired (a b : State) :
    safe (send a) ∧ safe (send b) ∧ count a + count b ≤ 2 := by
  cases a <;> cases b <;> decide

theorem tail_limit (budget cost : Nat) :
    262144 * budget / max cost budget ≤ 262144 := by
  apply Nat.div_le_of_le_mul
  rw [Nat.mul_comm (max cost budget)]
  exact Nat.mul_le_mul_left _ (Nat.le_max_right _ _)

theorem at_most_two (a b x y : Nat) (ha : a ≤ 262144) (hb : b ≤ 262144)
    (hx : x ≤ 64) (hy : y ≤ 64) :
    a + b ≤ 524288 ∧ x + y ≤ 128 := by omega

theorem final_ready (cursor first size total : Nat) (ready : cursor = first)
    (last : first + size = total) (positive : 0 < size) :
    cursor < total ∧ cursor + size = total := by omega

/- Slice indices only. The native schedule must supply a disjoint list of
   live viewer slots, as in the other fanout ownership theorems. -/
theorem lookahead (lo hi i ahead : Nat) (distance : ahead = 2 ∨ ahead = 4)
    (present : i + ahead < hi - lo) :
    lo ≤ lo + i ∧ lo + i < lo + i + ahead ∧ lo + i + ahead < hi := by omega

end MpfFanout.Tail

namespace MpfFanout.Convergence

/-- Microseconds from the scheduled start. Admission only changes the
    earliest handoff. The two-lane ownership and retirement model above
    still governs completion. -/
def lead (finish budget : Nat) : Nat :=
  min (finish - 47000) (2 * min budget 1500)

def opens (finish budget : Nat) : Nat := 50000 - lead finish budget

theorem bounded (finish budget : Nat) :
    47000 ≤ opens finish budget ∧ opens finish budget ≤ 50000 ∧
    lead finish budget ≤ 2 * budget := by
  unfold opens lead
  omega

theorem low_pressure (finish budget : Nat) (h : finish ≤ 47000) :
    opens finish budget = 50000 := by
  unfold opens lead
  omega

theorem monotone_pressure (a b budget : Nat) (h : a ≤ b) :
    opens b budget ≤ opens a budget := by
  unfold opens lead
  omega

theorem one_phase_back (t : BitVec 32) :
    (t - 4) &&& 3 = t &&& 3 := by bv_decide

/-- Both masks use the same already-rounded squared distance. The
    thresholds are the binary32 bit patterns of 2500 and 22500.
    On finite nonnegative distances the encoding is monotone. -/
theorem nested_masks (d : Nat) (live other : Bool) :
    (live && other && decide (d ≤ 0x46afc800) && decide (d ≤ 0x451c4000)) =
    (live && other && decide (d ≤ 0x451c4000)) := by
  by_cases h : d ≤ 0x451c4000
  · have g : d ≤ 0x46afc800 := by omega
    simp [h, g]
  · simp [h]

/-- Certificates apply only to the steady, due phase with aligned
    history. Retirements and exceptional arrivals run independently. -/
def steady (inside old self : Bool) : Effect :=
  transition ⟨true,self,true,false,inside,inside⟩ (old && !self)

theorem skip_outside (self : Bool) :
    steady false false self = ⟨false,false,false,false⟩ := by
  cases self <;> rfl

theorem interior (self : Bool) :
    steady true true self = ⟨!self,!self,false,false⟩ := by
  cases self <;> rfl

theorem retain_exit :
    (steady false true false).leave = true := by rfl

/-- A near-only selection may use the identity mask when every current
    near survivor was already inside the full radius. -/
theorem certified_arrival (near present prior : Bool)
    (cert : near = true → prior = present) :
    (near && !prior) = (near && !present) := by
  cases near with
  | false => rfl
  | true => simp [cert rfl]

theorem adjacent_span (start mid stop row : Nat) (a : start ≤ mid) (b : mid ≤ stop) :
    (start ≤ row ∧ row < stop) ↔
    ((start ≤ row ∧ row < mid) ∨ (mid ≤ row ∧ row < stop)) := by omega

theorem plan_extent (lo hi center row : Nat)
    (a : center ≤ lo + 8) (b : hi ≤ center + 8)
    (l : lo ≤ row) (r : row ≤ hi) :
    center ≤ row + 8 ∧ row ≤ center + 8 := by omega

theorem split_unique (start mid stop row : Nat)
    (l : start ≤ row) (r : row < stop) :
    ((start ≤ row ∧ row < mid) ↔ ¬ (mid ≤ row ∧ row < stop)) := by omega

theorem gated_load (current old rows : Nat)
    (sameSize : current ≤ old + current / 8)
    (dense : 128 * old ≤ rows) :
    112 * current ≤ rows := by omega

end MpfFanout.Convergence
