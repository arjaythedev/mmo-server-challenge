package game

import "testing"

// TestViewerListCompaction checks that tombstones preserve the relative send
// order and that compaction rewrites every survivor's slot.
func TestViewerListCompaction(t *testing.T) {
	e := &Engine{viewers: make(map[uint32]*viewer)}
	const n = 1024
	var order []uint32
	for i := 0; i < n; i++ {
		v := &viewer{session: uint32(i + 1), playerID: uint32(2*i + 1), slot: len(e.viewerList)}
		e.viewers[v.session] = v
		e.viewerList = append(e.viewerList, v)
		order = append(order, v.session)
	}

	// Drop every third viewer, leaving well over 25% tombstones.
	var survivors []uint32
	for i, v := range e.viewerList {
		if i%3 == 0 {
			delete(e.viewers, v.session)
			e.dropViewer(v)
			continue
		}
		survivors = append(survivors, v.session)
	}
	e.maybeCompactViewers()

	if len(e.viewerList) != len(survivors) {
		t.Fatalf("list len = %d, want %d", len(e.viewerList), len(survivors))
	}
	for i, v := range e.viewerList {
		if v == nil {
			t.Fatalf("position %d is nil after compaction", i)
		}
		if v.session != survivors[i] {
			t.Fatalf("position %d = %d, want %d", i, v.session, survivors[i])
		}
		if v.slot != i {
			t.Fatalf("viewer %d slot = %d, want %d", v.session, v.slot, i)
		}
	}
}
