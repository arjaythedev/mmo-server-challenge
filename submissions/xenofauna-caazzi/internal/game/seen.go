package game

// seenEntry is one open-addressing slot. It points at the seenStamp that holds
// the id and its last-visit tick, so a probe reads one compact array while the
// departure scan walks the stamps sequentially without hashing every id.
type seenEntry struct {
	id  uint32 // 0 means empty; player ids are odd and positive
	pos uint32 // index into seenSet.prev
}

// seenStamp is one currently visible id and the tick it was last scanned. The
// slice is append-only with free-slot reuse: a departure clears its slot and
// pushes the index on the free list, so positions stay stable while the id is
// visible.
type seenStamp struct {
	id   uint32
	tick uint32
}

// seenSet is a per-viewer open-addressed set of player ids that are currently
// inside the keep radius. The previous implementation used a Go map and
// iterated it every tick to find departures. That iteration was a large share
// of the send phase at hotspot density, so the set keeps its own compact slot
// array and tracks departures in prev.
//
// Far players are only probed once per farEvery ticks, so a stamp survives
// until a full phase has passed without another one. advance reports a
// departure when tick-stamp reaches farEvery. The zero value is ready to use.
type seenSet struct {
	entries []seenEntry
	prev    []seenStamp
	free    []uint32
	live    int
}

// seenHash spreads the odd, mostly sequential player ids across the mask.
// Player ids advance by two, so the multiplier alone lands every home slot on
// an odd index; folding the high product bits back into the low ones makes the
// masked slot depend on the whole id.
func seenHash(id uint32) uint32 {
	h := id * 2654435761
	return h ^ (h >> 16)
}

// find returns the slot that holds id, or -1.
func (s *seenSet) find(id uint32) int {
	if len(s.entries) == 0 {
		return -1
	}
	mask := uint32(len(s.entries) - 1)
	i := seenHash(id) & mask
	for {
		k := s.entries[i].id
		if k == id {
			return int(i)
		}
		if k == 0 {
			return -1
		}
		i = (i + 1) & mask
	}
}

// lookup returns the stamp for id and the slot that holds it. A missing id
// returns slot -1.
func (s *seenSet) lookup(id uint32) (val uint32, slot int) {
	slot = s.find(id)
	if slot < 0 {
		return 0, -1
	}
	return s.prev[s.entries[slot].pos].tick, slot
}

// has reports whether id is in the set at any stamp.
func (s *seenSet) has(id uint32) bool {
	return s.find(id) >= 0
}

// track stamps id at tick and inserts it when absent. It reports whether id is
// visible after the call and whether the call inserted it. allowNew false
// leaves an unseen id out, which the far pass uses for the keep ring beyond the
// AOI. The hit case is one probe walk, and the table grows only when the insert
// actually needs it.
func (s *seenSet) track(id, tick uint32, allowNew bool) (seen, added bool) {
	for {
		if len(s.entries) == 0 {
			if !allowNew {
				return false, false
			}
			s.grow()
		}
		mask := uint32(len(s.entries) - 1)
		i := seenHash(id) & mask
		for {
			e := &s.entries[i]
			if e.id == id {
				s.prev[e.pos].tick = tick
				return true, false
			}
			if e.id == 0 {
				if !allowNew {
					return false, false
				}
				if s.full() {
					s.grow()
					break
				}
				pos := s.allocPos()
				s.entries[i] = seenEntry{id: id, pos: pos}
				s.prev[pos] = seenStamp{id: id, tick: tick}
				s.live++
				return true, true
			}
			i = (i + 1) & mask
		}
	}
}

// full reports whether inserting one more id should grow the table. It caps
// the load at 75 percent: the table stays compact, and the longer probe chains
// tolerate the short cache footprint.
func (s *seenSet) full() bool {
	return len(s.entries) == 0 || (s.live+1)*4 > len(s.entries)*3
}

// set stamps id with tick, inserting it when absent.
func (s *seenSet) set(id, tick uint32) {
	s.track(id, tick, true)
}

// allocPos returns a free index in prev, appending a fresh slot when the free
// list is empty.
func (s *seenSet) allocPos() uint32 {
	if n := len(s.free); n > 0 {
		pos := s.free[n-1]
		s.free = s.free[:n-1]
		return pos
	}
	pos := uint32(len(s.prev))
	s.prev = append(s.prev, seenStamp{})
	return pos
}

// remove deletes id and reports whether it was present. It leaves prev alone:
// advance skips ids that are no longer in the table, because their LEAVE was
// already sent when the session closed.
func (s *seenSet) remove(id uint32) bool {
	slot := s.find(id)
	if slot < 0 {
		return false
	}
	s.deleteSlot(slot)
	return true
}

// advance reports the ids whose last stamp is a full far phase old, so a
// player that stopped being scanned (left the radius or disconnected) gets one
// LEAVE. Survivors stay in prev with their stamp for the next check, which
// costs a sequential read instead of a hash lookup per visible id.
func (s *seenSet) advance(tick uint32, leave []uint32) []uint32 {
	for i := range s.prev {
		e := &s.prev[i]
		if e.id == 0 {
			continue
		}
		if tick-e.tick >= farEvery {
			id := e.id
			if s.remove(id) {
				leave = append(leave, id)
			}
		}
	}
	return leave
}

// grow rehashes into a table at least twice the live count, rounded up to a
// power of two for the mask.
func (s *seenSet) grow() {
	ncap := 256
	if n := len(s.entries); n > 0 {
		ncap = n * 2
	}
	for (s.live+1)*4 > ncap*3 {
		ncap *= 2
	}
	entries := make([]seenEntry, ncap)
	mask := uint32(ncap - 1)
	for i := range s.entries {
		e := &s.entries[i]
		if e.id == 0 {
			continue
		}
		j := seenHash(e.id) & mask
		for entries[j].id != 0 {
			j = (j + 1) & mask
		}
		entries[j] = *e
	}
	s.entries = entries
}

// deleteSlot removes the entry at slot with backward shifting, so the table
// has no tombstones and lookups never walk deleted entries. It also clears the
// id's stamp slot and makes it available for reuse.
func (s *seenSet) deleteSlot(slot int) {
	e := s.entries[slot]
	s.free = append(s.free, e.pos)
	s.prev[e.pos] = seenStamp{}

	mask := uint32(len(s.entries) - 1)
	i := uint32(slot)
	s.entries[i] = seenEntry{}
	s.live--
	j := (i + 1) & mask
	for s.entries[j].id != 0 {
		home := seenHash(s.entries[j].id) & mask
		// Move j into the hole unless its home lies cyclically in (i, j].
		inIJ := (j > i && home > i && home <= j) ||
			(j < i && (home > i || home <= j))
		if !inIJ {
			s.entries[i] = s.entries[j]
			s.entries[j] = seenEntry{}
			i = j
		}
		j = (j + 1) & mask
	}
}
