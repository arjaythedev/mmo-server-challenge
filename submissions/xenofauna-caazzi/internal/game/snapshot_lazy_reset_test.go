package game

import (
	"testing"

	"xenofauna/internal/sim"
)

// TestSnapshotLazyResetMatchesFreshBuild drives one engine across ticks with
// players changing cells, phases and slots (including an empty tick) and
// compares every snapshot output to a fresh engine built from the same world.
// This proves the touched-list resets preserve cellStarts, farStarts, snap and
// farSnap exactly across ticks.
func TestSnapshotLazyResetMatchesFreshBuild(t *testing.T) {
	w := sim.NewWorld(sim.Config{Seed: 1})
	e := &Engine{world: w}

	add := func(id uint32, name string, x, y float32) {
		t.Helper()
		if !w.Add(id, name, x, y) {
			t.Fatalf("world.Add(%d) failed", id)
		}
	}
	check := func(label string) {
		t.Helper()
		e.buildSnapshot()
		ref := &Engine{world: w}
		ref.buildSnapshot()
		if len(e.snap) != len(ref.snap) || len(e.farSnap) != len(ref.farSnap) {
			t.Fatalf("%s: snap lens = (%d,%d), want (%d,%d)",
				label, len(e.snap), len(e.farSnap), len(ref.snap), len(ref.farSnap))
		}
		for i := range ref.snap {
			if e.snap[i] != ref.snap[i] {
				t.Fatalf("%s: snap[%d] = %+v, want %+v", label, i, e.snap[i], ref.snap[i])
			}
		}
		for i := range ref.farSnap {
			if e.farSnap[i] != ref.farSnap[i] {
				t.Fatalf("%s: farSnap[%d] = %+v, want %+v", label, i, e.farSnap[i], ref.farSnap[i])
			}
		}
		for i := 0; i < gridCells+1; i++ {
			if e.cellStarts[i] != ref.cellStarts[i] {
				t.Fatalf("%s: cellStarts[%d] = %#x, want %#x", label, i, e.cellStarts[i], ref.cellStarts[i])
			}
		}
		for i := range ref.farStarts {
			if e.farStarts[i] != ref.farStarts[i] {
				t.Fatalf("%s: farStarts[%d] = %d, want %d", label, i, e.farStarts[i], ref.farStarts[i])
			}
		}
	}

	// Seed players in several cells and all four phases.
	add(1, "a", 101, 101)
	add(3, "b", 102, 101)
	add(5, "c", 126, 104)
	add(7, "d", 351, 102)
	add(9, "e", 101, 351)
	add(11, "f", 601, 601)
	add(13, "g", 602, 601)
	check("initial")

	// Move across cells while keeping the same ids, then reuse freed slots
	// with new ids and phases, including cells that were occupied before.
	w.Leave(3)
	w.Leave(5)
	add(15, "h", 1500, 1500)
	add(17, "i", 102, 101)
	check("relocate and reuse")

	// Real movement crosses cell boundaries tick by tick.
	if !w.Move(1, 1, 1, 0) {
		t.Fatal("world.Move failed")
	}
	for tick := 0; tick < 12; tick++ {
		w.Step()
		check("move")
	}

	// Empty snapshot must clear every touched entry and stale range.
	for _, id := range []uint32{1, 7, 9, 11, 13, 15, 17} {
		w.Leave(id)
	}
	check("empty")

	// Repopulate old and new cells after the empty tick.
	add(21, "j", 101, 101)
	add(23, "k", 1500, 1500)
	add(25, "l", 601, 601)
	add(27, "m", 351, 102)
	check("repopulate")
	check("repopulate second tick")
}
