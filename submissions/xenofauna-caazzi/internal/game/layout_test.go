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

// TestSnapshotPackedPhaseRanges checks that all four phase lanes in a cell
// resolve to contiguous, stable ranges in phase order.
func TestSnapshotPackedPhaseRanges(t *testing.T) {
	w := sim.NewWorld(sim.Config{Seed: 1})
	// Same cell (100,100); ids 1,3,5,7 have phases 0,1,2,3.
	ids := []uint32{7, 5, 3, 1}
	for i, id := range ids {
		w.Add(id, "p", float32(101+i), 101)
	}
	e := &Engine{world: w}
	e.buildSnapshot()
	if got := len(e.snap); got != 4 {
		t.Fatalf("snap len = %d, want 4", got)
	}
	want := []uint32{1, 3, 5, 7}
	for phase := 0; phase < phases; phase++ {
		cell := cellIndex(101, 101)
		packed := e.cellStarts[cell]
		a := int(uint16(packed >> uint(16*phase)))
		var b int
		if phase < phases-1 {
			b = int(uint16(packed >> uint(16*(phase+1))))
		} else {
			b = int(uint16(e.cellStarts[cell+1]))
		}
		if b-a != 1 || e.snap[a].id != want[phase] {
			t.Fatalf("phase %d range [%d,%d) id %d, want id %d", phase, a, b, e.snap[a].id, want[phase])
		}
	}
}

// TestSnapshotFarLayoutMatchesCellOrder checks that the far layout groups
// entries by row, phase and column while preserving snap's world-slot order
// within every cell and phase.
func TestSnapshotFarLayoutMatchesCellOrder(t *testing.T) {
	w := sim.NewWorld(sim.Config{Seed: 1})
	// Scatter players across rows, columns and phases, including several in
	// the same cell and phase so stable slot order is exercised.
	adds := []struct {
		id        uint32
		x, y      float32
		phaseWant int
	}{
		{1, 101, 101, 0},
		{9, 104, 103, 0},
		{17, 107, 102, 0},
		{3, 110, 101, 1},
		{11, 102, 130, 1},
		{5, 126, 104, 2},
		{13, 126, 127, 2},
		{7, 351, 102, 3},
		{15, 101, 352, 3},
	}
	for _, a := range adds {
		if phase := phaseOf(a.id); phase != a.phaseWant {
			t.Fatalf("id %d phase = %d, want %d", a.id, phase, a.phaseWant)
		}
		if !w.Add(a.id, "p", a.x, a.y) {
			t.Fatalf("world.Add(%d) failed", a.id)
		}
	}
	e := &Engine{world: w}
	e.buildSnapshot()
	if got := len(e.farSnap); got != len(adds) {
		t.Fatalf("farSnap len = %d, want %d", got, len(adds))
	}
	farStride := gridCells + 1
	for phase := 0; phase < phases; phase++ {
		shift := uint(16 * phase)
		base := phase * farStride
		for gy := 0; gy < gridSide; gy++ {
			for col := 0; col < gridSide; col++ {
				cell := gy*gridSide + col
				a := int(e.farStarts[base+cell])
				b := int(e.farStarts[base+cell+1])
				var got []uint32
				for k := a; k < b; k++ {
					got = append(got, e.farSnap[k].id)
				}
				packed := e.cellStarts[cell]
				sa := int(uint16(packed >> shift))
				var sb int
				if phase < phases-1 {
					sb = int(uint16(packed >> uint(16*(phase+1))))
				} else {
					sb = int(uint16(e.cellStarts[cell+1]))
				}
				var want []uint32
				for k := sa; k < sb; k++ {
					want = append(want, e.snap[k].id)
				}
				if len(got) != len(want) {
					t.Fatalf("row %d col %d phase %d far ids %v, want %v", gy, col, phase, got, want)
				}
				for i := range want {
					if got[i] != want[i] {
						t.Fatalf("row %d col %d phase %d far ids %v, want %v", gy, col, phase, got, want)
					}
				}
			}
			// A row's horizontal far scan uses cell boundaries across the row,
			// so the next row's first start must equal this row's last end.
			first := int(e.farStarts[base+gy*gridSide])
			next := int(e.farStarts[base+(gy+1)*gridSide])
			if first > next {
				t.Fatalf("row %d phase %d range [%d,%d) is inverted", gy, phase, first, next)
			}
		}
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
	rangeAt := func(x, y float32, phase int) (int, int) {
		cell := cellIndex(x, y)
		packed := e.cellStarts[cell]
		a := int(uint16(packed >> uint(16*phase)))
		var b int
		if phase < phases-1 {
			b = int(uint16(packed >> uint(16*(phase+1))))
		} else {
			b = int(uint16(e.cellStarts[cell+1]))
		}
		return a, b
	}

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
		a, b := rangeAt(sp.x, sp.y, phaseOf(sp.id))
		if a > k || k >= b {
			t.Fatalf("record %d not inside cell/phase range [%d,%d)", k, a, b)
		}
		lastAt = at
	}
	if len(seen) != 4 {
		t.Fatalf("snapshot has %d unique ids, want 4", len(seen))
	}

	// IDs 1, 9 and 17 are in the same cell and phase; world slot order is
	// slot 1 (id 1), slot 0 (id 9), slot 2 (id 17) for this insertion order.
	wantFirstCell := []uint32{9, 1, 17}
	a, b := rangeAt(100, 100, phaseOf(1))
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
	a, b = rangeAt(100, 100, phaseOf(25))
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
