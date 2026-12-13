package game

import (
	"math/rand"
	"sort"
	"testing"
)

func sortedIDs(ids []uint32) []uint32 {
	out := append([]uint32(nil), ids...)
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

func equalIDs(a, b []uint32) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// TestSeenSetSetRemove exercises growth, lookup and backward-shift deletion
// against a Go map.
func TestSeenSetSetRemove(t *testing.T) {
	var s seenSet
	ref := make(map[uint32]uint32)
	rng := rand.New(rand.NewSource(1))
	for step := 0; step < 20000; step++ {
		id := uint32(1 + rng.Intn(8000))
		switch rng.Intn(3) {
		case 0:
			tick := uint32(rng.Intn(1000) + 1)
			s.set(id, tick)
			ref[id] = tick
		case 1:
			got := s.remove(id)
			_, want := ref[id]
			if got != want {
				t.Fatalf("step %d: remove(%d) = %v, want %v", step, id, got, want)
			}
			delete(ref, id)
		default:
			val, slot := s.lookup(id)
			want, ok := ref[id]
			if (slot >= 0) != ok || (ok && val != want) {
				t.Fatalf("step %d: lookup(%d) = %d/%d, want %d/%v", step, id, val, slot, want, ok)
			}
		}
		if s.live != len(ref) {
			t.Fatalf("step %d: live = %d, want %d", step, s.live, len(ref))
		}
	}
	for id, want := range ref {
		if val, _ := s.lookup(id); val != want {
			t.Fatalf("lookup(%d) = %d, want %d", id, val, want)
		}
	}
}

// TestSeenSetAdvance models the per-tick stamp contract: advance must report
// exactly the ids that were stamped tick-1 and are not seen at tick, drop them
// from the set, and leave prev holding the current tick's ids.
func TestSeenSetAdvance(t *testing.T) {
	var s seenSet
	ref := make(map[uint32]uint32)
	rng := rand.New(rand.NewSource(2))
	const universe = 300

	for tick := uint32(1); tick <= 300; tick++ {
		seen := make(map[uint32]bool)
		for id := uint32(1); id <= universe; id++ {
			if rng.Intn(4) == 0 {
				continue
			}
			val, slot, free := s.probe(id)
			was := slot >= 0 && val == tick-1
			if slot < 0 && (s.live+1)*2 > len(s.keys) {
				s.grow()
				_, slot, free = s.probe(id)
			}
			s.stamp(id, tick, slot, free)
			if !was {
				s.markNew(id)
			}
			seen[id] = true
			ref[id] = tick
		}

		var expected []uint32
		for id, stamp := range ref {
			if stamp == tick-1 && !seen[id] {
				expected = append(expected, id)
			}
		}
		leave := s.advance(tick, nil)
		if !equalIDs(sortedIDs(leave), sortedIDs(expected)) {
			t.Fatalf("tick %d: leave = %v, want %v", tick, sortedIDs(leave), sortedIDs(expected))
		}
		for _, id := range expected {
			delete(ref, id)
		}
		if s.live != len(ref) {
			t.Fatalf("tick %d: live = %d, want %d", tick, s.live, len(ref))
		}
		for id, stamp := range ref {
			if val, _ := s.lookup(id); val != stamp {
				t.Fatalf("tick %d: lookup(%d) = %d, want %d", tick, id, val, stamp)
			}
		}
		// prev must be exactly the ids stamped at this tick, with no duplicates.
		if len(s.prev) != len(ref) {
			t.Fatalf("tick %d: prev %d ids, want %d", tick, len(s.prev), len(ref))
		}
		inPrev := make(map[uint32]bool, len(s.prev))
		for _, id := range s.prev {
			if inPrev[id] {
				t.Fatalf("tick %d: duplicate id %d in prev", tick, id)
			}
			inPrev[id] = true
		}
		for id := range ref {
			if !inPrev[id] {
				t.Fatalf("tick %d: id %d missing from prev", tick, id)
			}
		}
	}
}

// TestSeenSetRemovedLeaverNoDuplicateLeave covers drainLefts: a disconnect
// removes the id immediately and sends LEAVE, so the next advance must not
// announce the same departure again.
func TestSeenSetRemovedLeaverNoDuplicateLeave(t *testing.T) {
	var s seenSet
	s.set(7, 1)
	s.set(9, 1)
	s.markNew(7)
	s.markNew(9)
	if leave := s.advance(1, nil); len(leave) != 0 {
		t.Fatalf("first advance emitted %v", leave)
	}
	if !s.remove(7) {
		t.Fatal("remove(7) = false")
	}
	// Tick 2: 9 is seen again, 7 never returns.
	s.set(9, 2)
	if leave := s.advance(2, nil); len(leave) != 0 {
		t.Fatalf("advance after disconnect emitted duplicate LEAVE %v", leave)
	}
	if !s.has(9) || s.has(7) {
		t.Fatalf("set state after advance: 9=%v 7=%v", s.has(9), s.has(7))
	}
}
