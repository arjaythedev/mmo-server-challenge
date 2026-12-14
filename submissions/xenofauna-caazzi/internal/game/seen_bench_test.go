package game

import "testing"

// seenBenchViews builds one realistic per-viewer seen set: 300 random odd ids
// drawn from the 8k crowd range, all live before the timer starts. The send
// phase spends its probes on sets of this shape, so this isolates the hash and
// probe cost from cell iteration and record copying.
func seenBenchViews() ([]seenSet, [][]uint32) {
	const viewers = 8000
	const live = 300
	sets := make([]seenSet, viewers)
	ids := make([][]uint32, viewers)
	seed := uint64(0x9E3779B97F4A7C15)
	next := func() uint64 {
		seed += 0x9E3779B97F4A7C15
		z := seed
		z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
		z = (z ^ (z >> 27)) * 0x94D049BB133111EB
		return z ^ (z >> 31)
	}
	for v := range sets {
		s := &sets[v]
		list := make([]uint32, 0, live)
		seen := make(map[uint32]struct{}, live)
		for len(list) < live {
			id := uint32(next()%8000)*2 + 3
			if _, ok := seen[id]; ok {
				continue
			}
			seen[id] = struct{}{}
			list = append(list, id)
			s.track(id, 1, true)
		}
		ids[v] = list
	}
	return sets, ids
}

// BenchmarkSeenTrackHit measures the steady state: every visible id probed once
// per tick and already present in the set.
func BenchmarkSeenTrackHit(b *testing.B) {
	sets, ids := seenBenchViews()
	b.ReportAllocs()
	b.ResetTimer()
	tick := uint32(2)
	for b.Loop() {
		tick++
		for i := range sets {
			s, list := &sets[i], ids[i]
			for _, id := range list {
				s.track(id, tick, true)
			}
		}
	}
}

// BenchmarkSeenTrackMiss measures an absent id that is probed but not allowed
// to insert, the far-pass path for the keep ring beyond the AOI radius.
func BenchmarkSeenTrackMiss(b *testing.B) {
	sets, _ := seenBenchViews()
	missing := make([][]uint32, len(sets))
	for i := range missing {
		list := make([]uint32, 300)
		for j := range list {
			list[j] = uint32(i*300+j)*2 + 1_000_003
		}
		missing[i] = list
	}
	b.ReportAllocs()
	b.ResetTimer()
	tick := uint32(2)
	for b.Loop() {
		tick++
		for i := range sets {
			s, list := &sets[i], missing[i]
			for _, id := range list {
				s.track(id, tick, false)
			}
		}
	}
}
