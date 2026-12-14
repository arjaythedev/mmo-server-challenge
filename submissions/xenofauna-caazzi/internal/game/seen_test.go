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

// TestSeenHashCoversOddIDs guards the home-slot distribution. Player ids
// advance by two, so an odd multiplier without a fold maps every id to an odd
// slot and leaves half the table unreachable.
func TestSeenHashCoversOddIDs(t *testing.T) {
	var used [256]bool
	for id := uint32(1); id < 20000; id += 2 {
		used[seenHash(id)&255] = true
	}
	for slot, ok := range used {
		if !ok {
			t.Fatalf("slot %d never used by odd ids", slot)
		}
	}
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

// TestSeenSetAdvance models the far phase contract: an id is only stamped on
// ticks where (tick+id)%farEvery == 0. advance must keep an id for farEvery
// ticks so the phases in between do not look like departures, then report it
// once a full phase passes without a stamp.
func TestSeenSetAdvance(t *testing.T) {
	var s seenSet
	ref := make(map[uint32]uint32)
	rng := rand.New(rand.NewSource(2))
	const universe = 300

	for tick := uint32(1); tick <= 400; tick++ {
		for id := uint32(1); id <= universe; id++ {
			if (tick+id)%farEvery != 0 {
				continue
			}
			// A deterministic hole simulates a player leaving the radius:
			// its next phase finds nothing and the id is dropped.
			if rng.Intn(8) == 0 {
				continue
			}
			s.track(id, tick, true)
			ref[id] = tick
		}

		var expected []uint32
		for id, stamp := range ref {
			if tick-stamp >= farEvery {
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
		// Every live id must have exactly one stamp slot, and no stale id
		// may linger in prev after advance cleared it.
		inPrev := make(map[uint32]uint32, len(s.prev))
		for _, e := range s.prev {
			if e.id == 0 {
				if e.tick != 0 {
					t.Fatalf("tick %d: empty prev slot has tick %d", tick, e.tick)
				}
				continue
			}
			if _, dup := inPrev[e.id]; dup {
				t.Fatalf("tick %d: duplicate id %d in prev", tick, e.id)
			}
			inPrev[e.id] = e.tick
		}
		if len(inPrev) != len(ref) {
			t.Fatalf("tick %d: prev %d ids, want %d", tick, len(inPrev), len(ref))
		}
		for id, stamp := range ref {
			if got, ok := inPrev[id]; !ok || got != stamp {
				t.Fatalf("tick %d: prev[%d] = %d/%v, want %d", tick, id, got, ok, stamp)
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
