package game

import (
	"math"
	"reflect"
	"testing"

	"xenofauna/internal/net"
)

func sendTickForTest(e *Engine, tick uint32) {
	e.buildSnapshot()
	e.sendAll(tick, false, 0, 0, false, 0)
}

func TestVisLeaveOrderAcrossBuckets(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	e.workers = 1
	watcher := addExtViewer(e, 1, 1, 1000, 1000, false)
	watcher.sess = &net.Session{}

	// Near peers share one cell with distinct phases so their near scan order
	// is phase order: 9(0), 11(1), 13(2), 15(3).
	nearOld := []uint32{9, 11, 13, 15}
	for i, id := range nearOld {
		if !e.world.Add(id, "p", float32(1002+2*i), 1000) {
			t.Fatalf("add near %d", id)
		}
	}
	// One far peer per phase: 25(0), 27(1), 29(2), 31(3).
	farOld := []uint32{25, 27, 29, 31}
	for i, id := range farOld {
		if phaseOf(id) != i {
			t.Fatalf("id %d phase = %d, want %d", id, phaseOf(id), i)
		}
		if !e.world.Add(id, "p", float32(1100+i), 1000) {
			t.Fatalf("add far %d", id)
		}
	}
	// Ticks 0..3 make every far phase due once. Far order after tick 3 is by
	// recency: phase1, phase2, phase3, phase0.
	for tick := uint32(0); tick < 4; tick++ {
		sendTickForTest(e, tick)
	}
	if got := visLen(watcher); got != 8 {
		t.Fatalf("visLen = %d, want 8", got)
	}

	// Remove all near peers, the due phase0 far peer, and the three non-due
	// far peers. The free-slot stack is LIFO, so leave the non-due far peers
	// last in reverse order and add three new near ids to overwrite exactly
	// those far slots during the near pass.
	for _, id := range nearOld {
		e.world.Leave(id)
	}
	for _, id := range []uint32{25, 31, 29, 27} {
		e.world.Leave(id)
	}
	newNear := []uint32{41, 43, 45}
	for i, id := range newNear {
		if !e.world.Add(id, "p", float32(1002+2*i), 1000) {
			t.Fatalf("add new near %d", id)
		}
	}

	ft.reset()
	sendTickForTest(e, 4) // due 0
	_, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess))
	// Old v.vis order: near leaves first in near scan order, then far leaves
	// in descending order key (27,29,31 from overwritten non-due buckets,
	// followed by due-bucket 25).
	want := []uint32{9, 11, 13, 15, 27, 29, 31, 25}
	if !reflect.DeepEqual(ids, want) {
		t.Fatalf("LEAVE order = %v, want %v", ids, want)
	}
	for _, id := range append(append([]uint32{}, nearOld...), farOld...) {
		if visHas(watcher, id) {
			t.Fatalf("old id %d survived in vis", id)
		}
	}
	for _, id := range newNear {
		if !visHas(watcher, id) {
			t.Fatalf("new id %d missing from vis", id)
		}
	}
}

func TestVisNonDueFarSlotReuse(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	e.workers = 1
	watcher := addExtViewer(e, 1, 1, 1000, 1000, false)
	watcher.sess = &net.Session{}

	oldID := uint32(3) // phase 1
	if phaseOf(oldID) != 1 {
		t.Fatalf("old id phase = %d, want 1", phaseOf(oldID))
	}
	if !e.world.Add(oldID, "old", 1100, 1000) {
		t.Fatal("add old peer")
	}
	sendTickForTest(e, 3) // due 1: old peer is admitted far
	if !visHas(watcher, oldID) {
		t.Fatal("old peer missing from vis")
	}
	oldSlot := snapSlotFor(t, e, oldID)
	if phaseOf(oldID) == 0 {
		t.Fatal("old phase is due on tick 4")
	}

	// Reuse the slot with a new phase0 id that is due on tick 4. The old far
	// entry is in a non-due bucket and must still emit LEAVE this tick.
	e.world.Leave(oldID)
	newID := uint32(9) // phase 0
	if phaseOf(newID) != 0 {
		t.Fatalf("new id phase = %d, want 0", phaseOf(newID))
	}
	if !e.world.Add(newID, "new", 1100, 1000) {
		t.Fatal("add new peer")
	}
	e.buildSnapshot()
	if got := snapSlotFor(t, e, newID); got != oldSlot {
		t.Fatalf("new id slot = %d, want reused slot %d", got, oldSlot)
	}

	ft.reset()
	sendTickForTest(e, 4) // due 0
	rel := ft.reliableFramesFor(t, watcher.sess)
	unrel := ft.unreliableFramesFor(t, watcher.sess)
	if leaveTick, ids := leaveIDsAndTick(rel); leaveTick != 4 || !reflect.DeepEqual(ids, []uint32{oldID}) {
		t.Fatalf("LEAVE tick/ids = %d/%v, want 4/[%d]", leaveTick, ids, oldID)
	}
	if !infoIDSet(rel)[newID] || !stateIDSet(unrel)[newID] {
		t.Fatal("new id missing INFO/STATE")
	}
	if visHas(watcher, oldID) || !visHas(watcher, newID) {
		t.Fatal("vis did not replace old id with new id")
	}
}

func TestVisNearFarTransitions(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	e.workers = 1
	watcher := addExtViewer(e, 1, 1, 1000, 1000, false)
	watcher.sess = &net.Session{}
	peerID := uint32(3) // phase 1
	if !e.world.Add(peerID, "peer", 1010, 1000) {
		t.Fatal("add peer")
	}
	phase := phaseOf(peerID)

	inNear := func() bool {
		for _, en := range watcher.near {
			if en.id == peerID {
				return true
			}
		}
		return false
	}
	inFar := func() bool {
		for _, en := range watcher.far[phase] {
			if en.id == peerID {
				return true
			}
		}
		return false
	}

	// Move right 5 units/tick: at tick 8 distance is 55 (>50, <155) and due
	// is phase0, so the near entry is carried into far phase1 without STATE.
	for tick := uint32(0); tick <= 8; tick++ {
		e.world.Move(peerID, tick+1, 1, 0)
		e.world.Step()
		ft.reset()
		sendTickForTest(e, tick)
	}
	if inNear() || !inFar() {
		t.Fatal("peer did not transition from near to far phase bucket")
	}
	if stateIDSet(ft.unreliableFramesFor(t, watcher.sess))[peerID] {
		t.Fatal("carried non-due far peer got STATE")
	}
	if _, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess)); len(ids) != 0 {
		t.Fatalf("unexpected LEAVE on near->far carry: %v", ids)
	}

	// Tick 11 is due phase1 (ticks 3 mod 4): the carried far peer is scanned
	// and gets STATE without another INFO.
	for tick := uint32(9); tick <= 11; tick++ {
		e.world.Move(peerID, tick+1, 1, 0)
		e.world.Step()
		ft.reset()
		sendTickForTest(e, tick)
	}
	if !inFar() || visLen(watcher) != 1 {
		t.Fatalf("far peer state after due tick: near=%v far=%v len=%d", inNear(), inFar(), visLen(watcher))
	}
	unrel := ft.unreliableFramesFor(t, watcher.sess)
	rel := ft.reliableFramesFor(t, watcher.sess)
	if !stateIDSet(unrel)[peerID] {
		t.Fatal("due far peer missing STATE")
	}
	if infoIDSet(rel)[peerID] {
		t.Fatal("carried far peer got a second INFO")
	}

	// Walk back left until inside near (tick 16 restores distance under 50).
	// The far entry is removed when the near pass admits the same id; no LEAVE.
	for tick := uint32(12); tick <= 16; tick++ {
		e.world.Move(peerID, tick+1, -1, 0)
		e.world.Step()
		ft.reset()
		sendTickForTest(e, tick)
	}
	if !inNear() || inFar() {
		t.Fatalf("peer did not transition back to near: near=%v far=%v", inNear(), inFar())
	}
	if _, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess)); len(ids) != 0 {
		t.Fatalf("unexpected LEAVE on far->near transition: %v", ids)
	}
}

// TestVisNearToFarOnDueTick covers a near player crossing the near radius on
// a tick whose phase bucket is due. That path skips the far pass discovery
// block, so the farBits mark must still be set for the far entry; otherwise a
// later non-due far-to-near transition fails to remove it and emits a spurious
// INFO.
func TestVisNearToFarOnDueTick(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	e.workers = 1
	watcher := addExtViewer(e, 1, 1, 1000, 1000, false)
	watcher.sess = &net.Session{}
	peerID := uint32(3) // phase 1
	if phaseOf(peerID) != 1 {
		t.Fatalf("peer phase = %d, want 1", phaseOf(peerID))
	}
	if !e.world.Add(peerID, "peer", 1035, 1000) {
		t.Fatal("add peer")
	}
	phase := phaseOf(peerID)

	inNear := func() bool {
		for _, en := range watcher.near {
			if en.id == peerID {
				return true
			}
		}
		return false
	}
	inFar := func() bool {
		for _, en := range watcher.far[phase] {
			if en.id == peerID {
				return true
			}
		}
		return false
	}
	send := func(tick uint32, dx float32) {
		e.world.Move(peerID, tick+1, dx, 0)
		e.world.Step()
		ft.reset()
		sendTickForTest(e, tick)
	}

	// Start 35 units away and move right 5 units/tick so the near radius is
	// crossed on tick 3, when due=1 and peer phase=1.
	for tick := uint32(0); tick <= 2; tick++ {
		send(tick, 1)
		if !inNear() || inFar() {
			t.Fatalf("tick %d: near=%v far=%v, want near", tick, inNear(), inFar())
		}
	}
	send(3, 1)
	if inNear() || !inFar() {
		t.Fatalf("tick 3: near=%v far=%v, want far on due tick", inNear(), inFar())
	}
	if infoIDSet(ft.reliableFramesFor(t, watcher.sess))[peerID] {
		t.Fatal("near-to-far on due tick emitted INFO")
	}
	if len(watcher.far[phase]) != 1 || !watcher.farBit(watcher.far[phase][0].slotIndex()) {
		t.Fatal("near-to-far on due tick did not mark farBits")
	}

	// Tick 4 is due phase0, so the peer's phase1 bucket is non-due. Moving left
	// puts it back in near; the far entry must be recognized and removed without
	// another INFO.
	send(4, -1)
	if !inNear() || inFar() {
		t.Fatalf("tick 4: near=%v far=%v, want near", inNear(), inFar())
	}
	if infoIDSet(ft.reliableFramesFor(t, watcher.sess))[peerID] {
		t.Fatal("far-to-near transition emitted a second INFO")
	}
	if runner := watcher.far[phase]; len(runner) != 0 {
		t.Fatalf("far bucket still has %d entries after far-to-near", len(runner))
	}
}

func TestVisOrdRenormalization(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	e.workers = 1
	watcher := addExtViewer(e, 1, 1, 1000, 1000, false)
	watcher.sess = &net.Session{}

	farIDs := []uint32{25, 27, 29, 31} // phases 0..3
	for i, id := range farIDs {
		if !e.world.Add(id, "p", float32(1100+i), 1000) {
			t.Fatalf("add far %d", id)
		}
	}
	for tick := uint32(0); tick < 4; tick++ {
		sendTickForTest(e, tick)
	}
	for p := range watcher.far {
		if len(watcher.far[p]) != 1 {
			t.Fatalf("far bucket %d len = %d, want 1", p, len(watcher.far[p]))
		}
	}
	if watcher.ord != 4 {
		t.Fatalf("ord = %d, want 4", watcher.ord)
	}

	// Force the next key allocation to overflow uint32. Tick 4 refreshes the
	// phase0 bucket; renormalization must preserve the other buckets' order
	// (phase1, phase2, phase3) and place the freshly scanned phase0 bucket in
	// front with the highest key.
	watcher.ord = math.MaxUint32
	ft.reset()
	sendTickForTest(e, 4)
	if watcher.ord != 4 {
		t.Fatalf("ord after renormalization = %d, want 4", watcher.ord)
	}
	if _, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess)); len(ids) != 0 {
		t.Fatalf("unexpected LEAVE across renormalization: %v", ids)
	}
	wantPhase := map[int]uint32{0: 25, 1: 27, 2: 29, 3: 31}
	for p := range watcher.far {
		if len(watcher.far[p]) != 1 {
			t.Fatalf("far bucket %d len = %d after renorm, want 1", p, len(watcher.far[p]))
		}
		en := watcher.far[p][0]
		if en.id != wantPhase[p] {
			t.Fatalf("far bucket %d id = %d, want %d", p, en.id, wantPhase[p])
		}
		wantOrd := uint32(3 - p)
		if en.ord != wantOrd {
			t.Fatalf("far bucket %d ord = %d, want %d", p, en.ord, wantOrd)
		}
	}

	// Remove every far peer and reuse all four slots with new near ids on the
	// next tick; LEAVEs must come out in the renumbered order 25,27,29,31.
	for _, id := range farIDs {
		e.world.Leave(id)
	}
	newNear := []uint32{41, 43, 45, 47}
	for i, id := range newNear {
		if !e.world.Add(id, "n", float32(1002+2*i), 1000) {
			t.Fatalf("add new near %d", id)
		}
	}
	ft.reset()
	sendTickForTest(e, 5) // due phase3
	_, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess))
	want := []uint32{25, 27, 29, 31}
	if !reflect.DeepEqual(ids, want) {
		t.Fatalf("LEAVE order after renorm = %v, want %v", ids, want)
	}
}
