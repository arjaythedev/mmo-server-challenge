package game

import (
	"testing"
	"unsafe"

	"xenofauna/internal/sim"
)

func TestVisEntryLayout(t *testing.T) {
	if got := unsafe.Sizeof(visEntry{}); got != 12 {
		t.Fatalf("sizeof(visEntry) = %d, want 12", got)
	}
	for _, isNear := range []bool{false, true} {
		e := makeVisEntry(1234, 99, isNear)
		if e.slotIndex() != 1234 || e.id != 99 || e.isNear() != isNear {
			t.Fatalf("entry near=%v roundtrip = slot %d id %d near %v",
				isNear, e.slotIndex(), e.id, e.isNear())
		}
	}
	near := makeVisEntry(7, 5, true)
	near.clearNear()
	if near.isNear() || near.slotIndex() != 7 || near.id != 5 {
		t.Fatalf("clearNear = slot %d id %d near %v", near.slotIndex(), near.id, near.isNear())
	}
}

// TestSnapshotPhysicallySortedStable checks that buildSnapshot writes records
// into contiguous cell/phase ranges in world-slot order and tracks names by
// world slot, including after a slot is reused.
func TestSnapshotPhysicallySortedStable(t *testing.T) {
	w := sim.NewWorld(sim.Config{Seed: 1})
	// IDs 1, 9 and 17 share phase 0, so within each cell they sort only by
	// world slot order.
	w.Add(9, "beta", 110, 110)
	w.Add(1, "alpha", 100, 100)
	w.Add(17, "gamma", 120, 120)
	w.Add(3, "delta", 300, 300)

	e := &Engine{world: w}
	e.buildSnapshot()

	if got := len(e.snap); got != 4 {
		t.Fatalf("snap len = %d, want 4", got)
	}
	lastAt := -1
	seen := make(map[uint32]bool)
	for k := range e.snap {
		sp := &e.snap[k]
		seen[sp.id] = true
		slot := int(sp.slot)
		if e.names[slot] != map[uint32]string{
			9: "beta", 1: "alpha", 17: "gamma", 3: "delta",
		}[sp.id] {
			t.Fatalf("names[%d] = %q for id %d", slot, e.names[slot], sp.id)
		}
		at := cellIndex(sp.x, sp.y)*phases + phaseOf(sp.id)
		if at < lastAt {
			t.Fatalf("snapshot not sorted by cell/phase at %d: %d < %d", k, at, lastAt)
		}
		if int(e.cellStart[at]) > k || k >= int(e.cellStart[at+1]) {
			t.Fatalf("record %d not inside cellStart[%d] range [%d,%d)", k, at, e.cellStart[at], e.cellStart[at+1])
		}
		lastAt = at
	}
	if len(seen) != 4 {
		t.Fatalf("snapshot has %d unique ids, want 4", len(seen))
	}

	// IDs 1, 9 and 17 are in the same cell and phase; world slot order is
	// slot 1 (id 1), slot 0 (id 9), slot 2 (id 17) for this insertion order.
	wantFirstCell := []uint32{9, 1, 17}
	at := cellIndex(100, 100)*phases + phaseOf(1)
	a, b := int(e.cellStart[at]), int(e.cellStart[at+1])
	if b-a != len(wantFirstCell) {
		t.Fatalf("cell range = [%d,%d), want %d entries", a, b, len(wantFirstCell))
	}
	for i, id := range wantFirstCell {
		if e.snap[a+i].id != id {
			t.Fatalf("stable order at %d = id %d, want %d", i, e.snap[a+i].id, id)
		}
	}

	// Leaving id 9 frees slot 0; the next add takes it and must use the new
	// name without disturbing the remaining stable order.
	w.Leave(9)
	w.Add(25, "omega", 100, 100)
	e.buildSnapshot()
	if e.names[0] != "omega" {
		t.Fatalf("reused slot name = %q, want omega", e.names[0])
	}
	at = cellIndex(100, 100)*phases + phaseOf(25)
	a, b = int(e.cellStart[at]), int(e.cellStart[at+1])
	wantAfterReuse := []uint32{25, 1, 17}
	if b-a != len(wantAfterReuse) {
		t.Fatalf("cell range after reuse = [%d,%d), want %d entries", a, b, len(wantAfterReuse))
	}
	for i, id := range wantAfterReuse {
		if e.snap[a+i].id != id {
			t.Fatalf("stable order after reuse at %d = id %d, want %d", i, e.snap[a+i].id, id)
		}
	}
}
