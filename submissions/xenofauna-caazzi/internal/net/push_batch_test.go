package net

import (
	"math/rand"
	"testing"
)

// TestOutQueuePushBatchMatchesSequentialPushes compares pushBatch against a
// sequence of push calls on an identical queue across random chunk sizes,
// including full-queue overflow where a just-inserted batch entry is evicted
// later in the same batch. Victim order, state-drop counts, final length and
// surviving FIFO order must all match.
func TestOutQueuePushBatchMatchesSequentialPushes(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	const depth = 17
	for round := 0; round < 50; round++ {
		seq := newOutQueue(depth)
		bat := newOutQueue(depth)
		next := uint32(1)
		mk := func() outbound {
			d := outbound{
				data:       []byte{1},
				tick:       next,
				hasState:   rng.Intn(2) == 0,
				hasTickEnd: rng.Intn(3) == 0,
			}
			next++
			return d
		}
		for i := 0; i < 200; i++ {
			if rng.Intn(4) == 0 && seq.len() > 0 {
				d1 := seq.pop()
				d2 := bat.pop()
				if d1.tick != d2.tick {
					t.Fatalf("round %d: pop tick %d vs %d", round, d1.tick, d2.tick)
				}
				continue
			}
			n := 1 + rng.Intn(6)
			chunk := make([]outbound, n)
			for j := range chunk {
				chunk[j] = mk()
			}

			var wantVictims []outbound
			wantStateDrops := 0
			wantAccepted := 0
			for _, d := range chunk {
				r := seq.push(d)
				if r.accepted {
					wantAccepted++
				}
				if r.evicted {
					wantVictims = append(wantVictims, r.victim)
					if r.stateDrop {
						wantStateDrops++
					}
				}
			}

			res := bat.pushBatch(chunk, nil)
			if res.accepted != wantAccepted {
				t.Fatalf("round %d op %d: accepted %d, want %d", round, i, res.accepted, wantAccepted)
			}
			if res.evicted != len(wantVictims) {
				t.Fatalf("round %d op %d: evicted %d, want %d", round, i, res.evicted, len(wantVictims))
			}
			if res.stateDrops != wantStateDrops {
				t.Fatalf("round %d op %d: state drops %d, want %d", round, i, res.stateDrops, wantStateDrops)
			}
			if res.length != seq.len() || res.length != bat.len() {
				t.Fatalf("round %d op %d: length %d, want %d", round, i, res.length, seq.len())
			}
			if len(res.victims) != len(wantVictims) {
				t.Fatalf("round %d op %d: %d victims, want %d", round, i, len(res.victims), len(wantVictims))
			}
			for k := range wantVictims {
				if res.victims[k].tick != wantVictims[k].tick {
					t.Fatalf("round %d op %d: victim %d tick %d, want %d",
						round, i, k, res.victims[k].tick, wantVictims[k].tick)
				}
			}
		}
	}
}

// TestOutQueuePushBatchEvictionPriority pins the documented overflow priority
// for a full queue: oldest STATE-only first, then oldest without TICK_END, and
// only then the oldest entry. Survivors keep FIFO order.
func TestOutQueuePushBatchEvictionPriority(t *testing.T) {
	q := newOutQueue(4)
	seed := []outbound{
		{data: []byte{0}, tick: 1, hasState: false, hasTickEnd: false}, // noEnd
		{data: []byte{0}, tick: 2, hasState: true, hasTickEnd: false},  // state-only
		{data: []byte{0}, tick: 3, hasState: true, hasTickEnd: true},   // complete
		{data: []byte{0}, tick: 4, hasState: false, hasTickEnd: false}, // noEnd
	}
	for _, d := range seed {
		if r := q.push(d); !r.accepted || r.evicted {
			t.Fatalf("seed push tick %d: accepted=%v evicted=%v", d.tick, r.accepted, r.evicted)
		}
	}
	// Four pushes into a full depth-4 queue: evict tick 2 (STATE-only),
	// tick 1 (no TICK_END), tick 4 (no TICK_END), then nothing older than the
	// new complete entries remains, so tick 3 (oldest) is evicted.
	batch := []outbound{
		{data: []byte{1}, tick: 10, hasState: true, hasTickEnd: true},
		{data: []byte{1}, tick: 11, hasState: true, hasTickEnd: true},
		{data: []byte{1}, tick: 12, hasState: true, hasTickEnd: true},
		{data: []byte{1}, tick: 13, hasState: true, hasTickEnd: true},
	}
	res := q.pushBatch(batch, nil)
	if res.accepted != 4 || res.evicted != 4 {
		t.Fatalf("accepted=%d evicted=%d, want 4/4", res.accepted, res.evicted)
	}
	if res.stateDrops != 1 {
		t.Fatalf("stateDrops=%d, want 1", res.stateDrops)
	}
	wantVictims := []uint32{2, 1, 4, 3}
	if len(res.victims) != len(wantVictims) {
		t.Fatalf("victims=%d, want %d", len(res.victims), len(wantVictims))
	}
	for i, want := range wantVictims {
		if res.victims[i].tick != want {
			t.Fatalf("victim %d tick=%d, want %d", i, res.victims[i].tick, want)
		}
	}
	var got []uint32
	for q.len() > 0 {
		got = append(got, q.pop().tick)
	}
	wantOrder := []uint32{10, 11, 12, 13}
	if len(got) != len(wantOrder) {
		t.Fatalf("survivors=%v, want %v", got, wantOrder)
	}
	for i := range wantOrder {
		if got[i] != wantOrder[i] {
			t.Fatalf("survivors=%v, want %v", got, wantOrder)
		}
	}
}

// TestOutQueuePushBatchZeroDepth checks that a depth-zero queue rejects every
// batch entry and reports no victims.
func TestOutQueuePushBatchZeroDepth(t *testing.T) {
	q := newOutQueue(0)
	batch := []outbound{
		{data: []byte{1}, tick: 1, hasState: true, hasTickEnd: true},
		{data: []byte{2}, tick: 2},
	}
	res := q.pushBatch(batch, nil)
	if res.accepted != 0 || res.evicted != 0 || res.stateDrops != 0 || res.length != 0 || len(res.victims) != 0 {
		t.Fatalf("unexpected result %+v", res)
	}
	if q.len() != 0 {
		t.Fatalf("queue len %d, want 0", q.len())
	}
}
