import Lean

/- Conditional arithmetic and ownership invariants. The finite map witness,
   f32 edge cases and histogram inputs are independently recomputed by
   tools/verify-current.py. All times below are integer milliseconds. -/
namespace Current

def phase (t : Nat) := t % 1200
def prepare (t : Nat) : Prop := 1196 ≤ phase t
def scheduled (t : Nat) : Prop := 1200 ≤ t ∧ phase t < 700

theorem clock (t : Nat) : t = t / 1200 * 1200 + phase t ∧ phase t < 1200 := by
  unfold phase
  omega

theorem firstPeriod (t : Nat) (h : t < 1200) : ¬ scheduled t := by
  unfold scheduled
  omega

theorem boundary (k p : Nat) (h : 0 < k) (hp : p < 1200) :
    (prepare (1200*k+p) ↔ 1196 ≤ p) ∧ (scheduled (1200*k+p) ↔ p < 700) := by
  unfold prepare scheduled phase
  have e : (1200*k+p)%1200 = p := by
    omega
  rw [e]
  omega

def safe (n : Nat) (good : Bool) := if good then min (n+1) 8 else 0

theorem hysteresis (n : Nat) :
    safe n false = 0 ∧ (safe n true = 8 ↔ 7 ≤ n) := by
  simp [safe] <;> omega

def debt (q a c : Nat) := q + a - c
def late (l w wake : Nat) := debt l w 50 + wake

theorem deadline (l w wake : Nat) :
    late l w wake = max (l+w) 50 - 50 + wake := by
  unfold late debt
  omega

theorem drain (l : Nat) : late (late l 52 0) 48 0 = l := by
  unfold late debt
  omega

theorem consecutive (l : Nat) : late l 52 0 = l+2 := by
  unfold late debt
  omega

theorem stall (q a : Nat) : debt q a 0 = q+a := by simp [debt]
theorem overload (q : Nat) : debt q 1028966400 250000000 = q + 778966400 := by
  unfold debt
  omega

-- m steps of at most s units, distances in the same scale.
theorem arrival (D s m : Nat) (travel : D ≤ s*m+306+218) :
    D-524 ≤ s*m := by omega

theorem sampleTrip (m : Nat) (h : 263609 ≤ 500*m + 52400) : 423 ≤ m := by omega

-- Count ordered strings, assuming a uniform independent draw at each step.
def strings (alphabet : Nat) : Nat → Nat
  | 0 => 1
  | n+1 => strings alphabet n * alphabet

theorem stringCount (a n : Nat) : strings a n = a^n := by
  induction n with
  | zero => simp [strings]
  | succ n ih => simp [strings, ih, Nat.pow_succ]

theorem fourChoices (g : Nat) :
    strings 32 4 - strings (32-g) 4 = 32^4 - (32-g)^4 := by
  rw [stringCount, stringCount]

theorem waiting (n : Nat) :
    strings 998 n = 998^n ∧ strings 1000 n = 1000^n :=
  ⟨stringCount _ _,stringCount _ _⟩

-- base is the matched viewer's actual two-window minimum. Limit the
-- variation in transport separately from the variation in completion.
theorem jitter (a b c d s u : Int) (hc : a-b ≤ s) (hd : c-d ≤ u) :
    (a+c)-(b+d) ≤ s+u := by omega

def rank99 (n : Nat) := (99*n+99)/100
theorem rank (n : Nat) : 99*n ≤ 100*rank99 n ∧ 100*rank99 n < 99*n+100 := by
  unfold rank99
  omega

def bucket (j : Nat) := 1 + min 2000 j
theorem passing (j : Nat) : bucket j < 100 ↔ j < 99 := by
  unfold bucket
  omega

-- If all samples are at most j and strictly over 1% attain it, the
-- first rank exceeding the lower buckets is at most rank99.
theorem top (n hits : Nat) (h : hits*100 > n) (hn : hits ≤ n) :
    n-hits < rank99 n := by unfold rank99; omega

theorem fixedGroups : 66000000-11000*140 < rank99 66000000 ∧
    bucket (4*(70-50)+10-10) = 81 := by decide
theorem swappedGroups : 66000000-5500*140 < rank99 66000000 ∧
    bucket (4*(70-50)+40-10) = 111 := by decide

def datagrams (rows : Nat) := (rows+104)/105
def floorBytes (n : Nat) := n*(13*(n-1)+30*datagrams (n-1)+21)

theorem packing : (1400-21-9)/13 = 105 ∧ (1400-21-9-21)/13 = 103 := by decide
theorem directed (rows pkt : Nat) (h : rows ≤ 105*pkt) :
    13*rows+30*datagrams rows+21 ≤ 13*rows+30*pkt+21 := by
  unfold datagrams
  omega

theorem hardLimit :
    floorBytes 22000 = 6430776000 ∧ floorBytes 8800 = 1028966400 ∧
    254*105 + 103 = 26773 ∧ 21999*(8+13)+21 > 255*(1400-21) := by decide

theorem cycle (near far a b c d : Nat) (partitioned : a+b+c+d = far) :
    (near+a)+(near+b)+(near+c)+(near+d) = 4*near+far := by omega

-- Work is measured in thirds of an equal port.
theorem split (c : Nat) : 2*(3*c)+2*c = 8*c ∧
    6*(8*c) = 16*(3*c) ∧ 2*(3*c)+c+c = 8*c := by omega
theorem minimumSplits (whole pieces : Nat) (h : whole+pieces=16)
    (capacity : whole ≤ 6*2) : 4 ≤ pieces := by omega
theorem maxWhole (k : Nat) (h : 3*k ≤ 8) : k ≤ 2 := by omega
theorem lowerBound (c t : Nat) (h : 16*c ≤ 6*t) : 8*c ≤ 3*t := by omega
theorem crossover (c overhead : Nat) :
    (8*c+3*overhead < 9*c ↔ 3*overhead < c) := by omega
theorem eight (c₆ c₈ : Nat) : (6*c₈ < 8*c₆ ↔ 3*c₈ < 4*c₆) := by omega
theorem pairOptimal (sum cost : Nat) (h : sum=8*cost) (other : Nat)
    (feasible : sum ≤ 8*other) : cost ≤ other := by omega

-- The traversal uses i<j. A refined contribution replaces a parent.
theorem oneDirection (i j : Nat) (h : i ≠ j) : (i < j ↔ ¬ j < i) := by omega
theorem refine (l h t a b u : Nat) (x : l ≤ t ∧ t ≤ h) (y : a ≤ u ∧ u ≤ b) :
    l+a ≤ t+u ∧ t+u ≤ h+b := by omega
theorem directedPair (n m : Nat) : n*m + m*n = 2*(n*m) := by
  rw [Nat.mul_comm m n, Nat.two_mul]

inductive Class where | inside | outside | mixed
def answer (c : Class) (point : Bool) : Bool :=
  match c with | .inside => true | .outside => false | .mixed => point

theorem conservative (c : Class) (p : Bool)
    (yes : c = .inside → p = true) (no : c = .outside → p = false) :
    answer c p = p := by
  cases c with
  | inside => exact (yes rfl).symm
  | outside => exact (no rfl).symm
  | mixed => rfl

def mask (platform dive : Bool) : Nat := if platform then 3 else if dive then 5 else 1
theorem surface (p d : Bool) : mask p d % 2 = 1 ∧ mask p d % 4 ≥ 1 := by
  cases p <;> cases d <;> decide

-- Each step decreases the Manhattan length of a path to the origin.
theorem connected (x y : Nat) (alive : x+y > 0) :
    (x>0 ∧ x-1+y < x+y) ∨ (y>0 ∧ x+(y-1) < x+y) := by omega

structure Motion where
  x : Nat
  y : Nat
  dx : Int
  dy : Int
  speed : Nat
  layer : Nat

def refresh (m : Motion) (water : Bool) := (m, if water then 1 else 0)
theorem shore (m : Motion) (old new : Bool) :
    (refresh (refresh m old).1 new).1 = m := rfl

def permitted (p d unlocked : Bool) (target : Nat) : Bool :=
  target == 0 || (target == 1 && p) || (target == 2 && d && unlocked)
theorem berth (p d u : Bool) : permitted p d u 1 = p ∧ permitted p d u 0 = true := by
  cases p <;> cases d <;> cases u <;> decide

theorem spacing : (160-3)^2 > 155^2 ∧ (80-3)^2+(140-3)^2 > 155^2 := by decide
theorem balanced (q r : Nat) (h : r+1 < q) :
    (q-1)*q + (r+1)*(r+2) < q*(q+1) + r*(r+1) := by
  have e : (q-1)*q + q = q*q := by
    calc
      _ = (q-1+1)*q := by rw [Nat.add_mul, Nat.one_mul]
      _ = q*q := by rw [Nat.sub_add_cancel (by omega : 1 ≤ q)]
  simp only [Nat.mul_add, Nat.add_mul, Nat.one_mul, Nat.mul_one]
  omega

theorem adjacent (fromSite toSite : Nat) (left : fromSite < 3) (right : toSite < 3)
    (skipEast : fromSite=0 → toSite≠2) (skipWest : fromSite=2 → toSite≠0) :
    fromSite ≤ toSite+1 ∧ toSite ≤ fromSite+1 := by omega

theorem horizontal : 308750^2 + 8750^2 < 308874^2 ∧
    2350^2+100^2 < 3000^2 ∧ 3650 > 3000 := by decide
theorem jump (xx yy : Nat) (x : xx ≤ 308750^2) (y : yy ≤ 8750^2) :
    xx + yy < 308874^2 :=
  Nat.lt_of_le_of_lt (Nat.add_le_add x y) horizontal.1

-- A producer publishes a contiguous prefix. A writer may switch only
-- after its predecessor's last sequence is accepted and storage released.
theorem exclusive (i cut size : Nat) (h : i < size) :
    (i < cut ↔ ¬ (cut ≤ i ∧ i < size)) := by omega
theorem fifo (accepted retried pending total : Nat)
    (h : accepted+retried+pending = total) :
    total-accepted = retried+pending := by omega
theorem fence (sent submitted recycled : Nat) (h : sent=submitted)
    (r : recycled=sent) : submitted-recycled = 0 := by omega
theorem blockBound : 16*4*256*1400 = 22937600 := by decide

-- One owner for each viewer during a quiescent change. A join is the
-- only transition permitted to advance the published generation.
inductive Owner where | inlinePort | queuedPort | spatial
  deriving DecidableEq
structure Publication where
  owner : Owner
  issued : Nat
  retired : Nat

def transfer (p : Publication) (next : Owner) : Publication :=
  if p.issued == p.retired then ⟨next,0,0⟩ else p

theorem noTransferWhileBusy (p : Publication) (next : Owner)
    (busy : p.issued ≠ p.retired) : transfer p next = p := by
  simp [transfer,busy]

theorem drained (p : Publication) (next : Owner)
    (done : p.issued = p.retired) : (transfer p next).owner = next := by
  simp [transfer,done]

-- Pending descriptors are a suffix. Moving an accepted prefix to the
-- retired stream preserves order and does not duplicate the next retry.
theorem retrySuffix (done accepted remaining : List Nat) :
    (done ++ accepted) ++ remaining = done ++ (accepted ++ remaining) := by
  exact List.append_assoc _ _ _

theorem horizon (r d lo hi h : Nat) (order : lo ≤ d ∧ d ≤ hi)
    (reach : d ≤ r+10*h ∧ r ≤ d+10*h) :
    lo ≤ r+10*h ∧ r-10*h ≤ hi := by omega

-- Doubled world coordinates. Even at a conservative 3001-unit x bound
-- from either outer site, a center one site closer strictly wins.
theorem eastSnap (x far : Int) (lim : x ≤ 9352) (center : 15175 ≤ far) :
    -(far-x) < x-(far-6000) ∧ x-(far-6000) < far-x := by omega
theorem westSnap (x far : Int) (lim : 9148 ≤ x) (center : far ≤ 3325) :
    -(x-far) < x-(far+6000) ∧ x-(far+6000) < x-far := by omega

-- The deterministic minimum window rotates on an observed tick.
structure Window where
  stamp : Nat
  prevMin : Int
  curMin : Int

def observe (w : Window) (t : Nat) (v : Int) : Window :=
  if w.stamp+600 ≤ t then ⟨t,w.curMin,v⟩
  else ⟨w.stamp,w.prevMin,min w.curMin v⟩

theorem baseline (w : Window) (t : Nat) (v : Int) :
    let a := observe w t v
    min a.prevMin a.curMin ≤ v := by
  by_cases h : w.stamp+600 ≤ t <;> simp [observe,h] <;> omega

theorem histogram (n p : Nat)
    (below : p < rank99 n) (filled : rank99 n ≤ p+1) :
    p+1 = rank99 n := by omega

-- m additional blocks after the first. Stage durations b and s are
-- independent with no contention under this model.
theorem pipelineGain (m b s : Nat) :
    (b+s)+m*max b s+m*min b s = (m+1)*(b+s) := by
  have hs : max b s + min b s = b+s := by omega
  rw [Nat.add_mul, Nat.one_mul, Nat.add_assoc, ← Nat.mul_add, hs, Nat.add_comm]

-- Fresh ports have identical loads, so the cyclic tie-break decides.
def firstSurveys (p : Nat) := ((List.range 16).filter (fun i => i % 4 == p)).length

theorem staggered :
    [firstSurveys 0, firstSurveys 1, firstSurveys 2, firstSurveys 3] = [4,4,4,4] := by
  decide

-- Count only the bounds pass. Exceptional lookups are separate work.
theorem steadyVisits (n : Nat) : 4*n - n = 3*n := by omega

theorem nearAfterMotion (now old viewer subject : Nat)
    (near : now ≤ 50) (motion : old ≤ now + 2*(viewer+subject))
    (guard : 2*(viewer+subject) ≤ 99) : old < 150 := by omega

-- A worker pairs two ranks from 4..15. The two ranges are disjoint
-- and neither includes a split job. Every rank in 4..15 has a preimage.
theorem wholePairs (i : Nat) (h : i < 6) :
    4 ≤ 4+i ∧ 4+i < 10 ∧ 10 ≤ 15-i ∧ 15-i < 16 := by omega

theorem wholeCoverage (r : Nat) (lo : 4 ≤ r) (hi : r < 16) :
    ∃ i : Nat, i < 6 ∧ (r = 4+i ∨ r = 15-i) := by
  by_cases h : r < 10
  · exact ⟨r-4, by omega, Or.inl (by omega)⟩
  · exact ⟨15-r, by omega, Or.inr (by omega)⟩

-- An eight-bin schedule on sixteen jobs consists entirely of pairs
-- or contains a triple. Given lower bounds for each class, the smaller
-- one is a valid pruning threshold even when pair-only plans lose.
theorem twoOrThree (pairCost lightTriple actual : Nat)
    (casesBound : pairCost ≤ actual ∨ lightTriple ≤ actual) :
    min pairCost lightTriple ≤ actual := by omega

-- Port indices on one lane are 2*i+lane. Scanning the next eight
-- parity slots reaches any ready port irrespective of earlier refusals.
theorem roundRobin (i target : Nat) (hi : i < 8) (ht : target < 8) :
    ∃ steps : Nat, 1 ≤ steps ∧ steps ≤ 8 ∧ (i+steps)%8 = target := by
  by_cases h : i < target
  · exact ⟨target-i, by omega, by omega, by omega⟩
  · exact ⟨8+target-i, by omega, by omega, by omega⟩

theorem partnerTurn (p : Nat) (hp : p < 16) :
    (p+8)%16 ≠ p ∧ ((p+8)%16)%2 = p%2 := by omega

-- A turn either advances the prefix, spends a retry or changes GSO to
-- plain once. Ordering is scoped to the sender, before network loss.
def sendRank (remaining credit gso : Nat) := remaining*5+credit+5*gso
theorem retryProgress (n r g : Nat) :
    sendRank n r g < sendRank n (r+1) g := by unfold sendRank; omega
theorem fallbackProgress (n r : Nat) :
    sendRank n 4 0 < sendRank n r 1 := by unfold sendRank; omega
theorem retireProgress (n k r g : Nat) (positive : 0 < k) (fits : k ≤ n) :
    sendRank (n-k) 4 g < sendRank n r g := by unfold sendRank; omega
theorem retainedBlocks (free building queued owned : Nat)
    (conservation : free+building+queued+owned = 4) :
    (building+queued+owned)*256*1400 ≤ 1433600 := by omega

-- A parked writer owns no syscall. An assistant can claim an idle
-- front, but neither role may acquire it while a turn is in progress.
inductive Lease where
  | idle | writer | helper
  deriving DecidableEq
def claim (old wanted : Lease) : Lease :=
  if old == .idle then wanted else old
theorem exclusiveSender (owner next : Lease) (held : owner ≠ .idle) :
    claim owner next = owner := by
  cases owner <;> simp_all [claim]

end Current
