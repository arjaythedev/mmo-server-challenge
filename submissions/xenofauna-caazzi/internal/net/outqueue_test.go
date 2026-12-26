package net

import (
	"math/rand"
	"testing"
	"time"
)

// TestOutQueueRandomizedMatchesModel compares the intrusive queue against a
// simple slice model across random pushes, priority evictions and pops.
func TestOutQueueRandomizedMatchesModel(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	const depth = 17
	for round := 0; round < 20; round++ {
		q := newOutQueue(depth)
		var model []outbound
		next := byte(0)
		for i := 0; i < 2000; i++ {
			op := rng.Intn(10)
			if op < 7 || len(model) == 0 {
				d := outbound{
					data:       []byte{next},
					tick:       uint32(next),
					hasState:   rng.Intn(2) == 0,
					hasTickEnd: rng.Intn(3) == 0,
				}
				next++
				res := q.push(d)
				if !res.accepted {
					t.Fatal("queue rejected push")
				}
				if len(model) == depth {
					victim := 0
					stateDrop := false
					for j := range model {
						if isStateOnly(model[j]) {
							victim, stateDrop = j, true
							break
						}
					}
					if !stateDrop {
						for j := range model {
							if isNoTickEnd(model[j]) {
								victim = j
								break
							}
						}
					}
					if !res.evicted || res.victim.data[0] != model[victim].data[0] || res.stateDrop != stateDrop {
						t.Fatalf("round %d op %d: evicted %v stateDrop=%v, want %v stateDrop=%v",
							round, i, res.victim.data, res.stateDrop, model[victim].data, stateDrop)
					}
					model = append(model[:victim], model[victim+1:]...)
				} else if res.evicted {
					t.Fatalf("round %d op %d: unexpected eviction", round, i)
				}
				model = append(model, d)
			} else {
				d, ok := q.tryPop()
				if !ok {
					t.Fatal("tryPop failed on non-empty queue")
				}
				if d.data[0] != model[0].data[0] {
					t.Fatalf("round %d op %d: popped %d, want %d", round, i, d.data[0], model[0].data[0])
				}
				model = model[1:]
			}
			if got := q.len(); got != len(model) {
				t.Fatalf("round %d op %d: len=%d, want %d", round, i, got, len(model))
			}
		}
		for len(model) > 0 {
			d := q.pop()
			if d.data[0] != model[0].data[0] {
				t.Fatalf("round %d drain: popped %d, want %d", round, d.data[0], model[0].data[0])
			}
			model = model[1:]
		}
		if q.len() != 0 {
			t.Fatalf("round %d: queue left with %d entries", round, q.len())
		}
	}
}

// BenchmarkOutQueueEvictFull measures the overflow path with a full queue,
// which is what a saturated writer sees on every enqueue.
func BenchmarkOutQueueEvictFull(b *testing.B) {
	q := newOutQueue(sendQueueDepth)
	for i := 0; i < sendQueueDepth; i++ {
		q.push(outbound{
			data:       []byte{byte(i)},
			at:         time.Now().UnixNano(),
			hasState:   i%2 == 0,
			hasTickEnd: i%3 == 0,
		})
	}
	d := outbound{data: []byte("new"), at: time.Now().UnixNano(), hasState: true, hasTickEnd: true}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		res := q.push(d)
		if !res.evicted {
			b.Fatalf("push %d did not evict", i)
		}
	}
}
