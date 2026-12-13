package game

// seenSet is a per-viewer open-addressed set of player ids stamped with the
// tick they were last inside the keep radius. The previous implementation used
// a Go map and iterated it every tick to find departures. That iteration was a
// large share of the send phase at hotspot density, so the set keeps its own
// compact key/value arrays and tracks the previous tick's ids in prev.
//
// Stamps are per tick, so the set never needs clearing: a value is compared
// with tick-1 to detect a new entry and with tick to detect a departure. The
// zero value is ready to use.
type seenSet struct {
	keys []uint32
	vals []uint32
	live int

	// prev holds every id stamped at the end of the previous send. next
	// collects ids first stamped during the current send; advance merges the
	// survivors of prev with next, so the departure scan only visits ids that
	// were actually visible instead of the whole hash table.
	prev []uint32
	next []uint32
}

// seenHash spreads the odd, mostly sequential player ids across the mask.
func seenHash(id uint32) uint32 {
	return id * 2654435761
}

// lookup returns the stamp for id and the slot that holds it. A missing id
// returns slot -1. Callers must not retain slot across set or grow.
func (s *seenSet) lookup(id uint32) (val uint32, slot int) {
	if len(s.keys) == 0 {
		return 0, -1
	}
	mask := uint32(len(s.keys) - 1)
	i := seenHash(id) & mask
	for {
		k := s.keys[i]
		if k == id {
			return s.vals[i], int(i)
		}
		if k == 0 {
			return 0, -1
		}
		i = (i + 1) & mask
	}
}

// has reports whether id is in the set at any stamp.
func (s *seenSet) has(id uint32) bool {
	_, slot := s.lookup(id)
	return slot >= 0
}

// probe finds id and returns its stamp and slot. When id is absent it also
// returns the first empty slot on the probe path, so a caller that immediately
// stamps the id does not walk the table twice. An uninitialised set returns
// free -1; stamp falls back to set in that case.
func (s *seenSet) probe(id uint32) (val uint32, slot, free int) {
	if len(s.keys) == 0 {
		return 0, -1, -1
	}
	mask := uint32(len(s.keys) - 1)
	i := seenHash(id) & mask
	for {
		k := s.keys[i]
		if k == id {
			return s.vals[i], int(i), -1
		}
		if k == 0 {
			return 0, -1, int(i)
		}
		i = (i + 1) & mask
	}
}

// stamp writes tick at slot, or inserts id at free. Both slots must come from
// probe on a table that has not grown since; a caller that may need to grow
// re-probes after grow. Fallback set handles a full or uninitialised table.
func (s *seenSet) stamp(id, tick uint32, slot, free int) {
	switch {
	case slot >= 0:
		s.vals[slot] = tick
	case free >= 0:
		s.keys[free] = id
		s.vals[free] = tick
		s.live++
	default:
		s.set(id, tick)
	}
}

// set stamps id with tick, inserting it when absent. It grows before inserting
// so the table stays below half full.
func (s *seenSet) set(id, tick uint32) {
	if len(s.keys) == 0 || (s.live+1)*2 > len(s.keys) {
		s.grow()
	}
	mask := uint32(len(s.keys) - 1)
	i := seenHash(id) & mask
	for {
		k := s.keys[i]
		if k == id {
			s.vals[i] = tick
			return
		}
		if k == 0 {
			s.keys[i] = id
			s.vals[i] = tick
			s.live++
			return
		}
		i = (i + 1) & mask
	}
}

// markNew records an id that was newly stamped this tick, including a stale id
// that re-entered the keep radius. advance appends it to prev for the next
// departure scan.
func (s *seenSet) markNew(id uint32) {
	s.next = append(s.next, id)
}

// remove deletes id and reports whether it was present. It leaves prev alone:
// advance skips ids that are no longer in the table, because their LEAVE was
// already sent when the session closed.
func (s *seenSet) remove(id uint32) bool {
	_, slot := s.lookup(id)
	if slot < 0 {
		return false
	}
	s.deleteSlot(slot)
	return true
}

// advance rebuilds prev as the ids stamped at tick and appends the ids that
// left to leave. An id that is no longer in the table is already accounted for
// by a disconnect LEAVE, so it is dropped without another frame.
func (s *seenSet) advance(tick uint32, leave []uint32) []uint32 {
	n := 0
	for _, id := range s.prev {
		val, slot := s.lookup(id)
		if slot < 0 {
			continue
		}
		if val != tick {
			s.deleteSlot(slot)
			leave = append(leave, id)
			continue
		}
		s.prev[n] = id
		n++
	}
	s.prev = append(s.prev[:n], s.next...)
	s.next = s.next[:0]
	return leave
}

// grow rehashes into a table at least twice the live count, rounded up to a
// power of two for the mask.
func (s *seenSet) grow() {
	ncap := 256
	if n := len(s.keys); n > 0 {
		ncap = n * 2
	}
	for ncap < (s.live+1)*2 {
		ncap *= 2
	}
	keys := make([]uint32, ncap)
	vals := make([]uint32, ncap)
	mask := uint32(ncap - 1)
	for i, k := range s.keys {
		if k == 0 {
			continue
		}
		j := seenHash(k) & mask
		for keys[j] != 0 {
			j = (j + 1) & mask
		}
		keys[j] = k
		vals[j] = s.vals[i]
	}
	s.keys, s.vals = keys, vals
}

// deleteSlot removes the key at slot with backward shifting, so the table has
// no tombstones and lookups never walk deleted entries.
func (s *seenSet) deleteSlot(slot int) {
	mask := uint32(len(s.keys) - 1)
	i := uint32(slot)
	s.keys[i] = 0
	s.vals[i] = 0
	s.live--
	j := (i + 1) & mask
	for s.keys[j] != 0 {
		home := seenHash(s.keys[j]) & mask
		// Move j into the hole unless its home lies cyclically in (i, j].
		inIJ := (j > i && home > i && home <= j) ||
			(j < i && (home > i || home <= j))
		if !inIJ {
			s.keys[i] = s.keys[j]
			s.vals[i] = s.vals[j]
			s.keys[j] = 0
			s.vals[j] = 0
			i = j
		}
		j = (j + 1) & mask
	}
}
