package game

import (
	"math"
	"sync"
	"testing"

	"xenofauna/internal/sim"
)

func TestSpawnWideDeterministic(t *testing.T) {
	if x, y := spawnFor(42, 1); x != 5000 || y != 5000 {
		t.Fatalf("spawnFor(42, 1) = %.3f,%.3f, want 5000,5000", x, y)
	}
	if x, y := spawnFor(42, 3); x == 5000 && y == 5000 {
		t.Fatal("id 3 spawned at the center")
	}
	seen := make(map[[2]uint32]struct{}, 5000)
	var quadrants [4]int
	var near int
	const ids = 5000
	for i := 1; i <= ids; i++ {
		id := uint32(2*i + 1)
		x, y := spawnFor(42, id)
		x2, y2 := spawnFor(42, id)
		if x != x2 || y != y2 {
			t.Fatalf("spawnFor(%d) is not deterministic: (%v,%v) vs (%v,%v)", id, x, y, x2, y2)
		}
		if math.IsNaN(float64(x)) || math.IsNaN(float64(y)) || math.IsInf(float64(x), 0) || math.IsInf(float64(y), 0) {
			t.Fatalf("spawnFor(%d) is not finite: %v,%v", id, x, y)
		}
		if x < spawnMargin || x > sim.WorldSize-spawnMargin || y < spawnMargin || y > sim.WorldSize-spawnMargin {
			t.Fatalf("spawnFor(%d) = %.3f,%.3f outside [%.0f,%.0f]", id, x, y, spawnMargin, sim.WorldSize-spawnMargin)
		}
		seen[[2]uint32{math.Float32bits(x), math.Float32bits(y)}] = struct{}{}
		q := 0
		if x >= 5000 {
			q |= 1
		}
		if y >= 5000 {
			q |= 2
		}
		quadrants[q]++
		if math.Hypot(float64(x-5000), float64(y-5000)) < 2000 {
			near++
		}
	}
	if len(seen) != ids {
		t.Fatalf("got %d distinct spawns for %d ids", len(seen), ids)
	}
	for q, n := range quadrants {
		if n < 1000 || n > 1500 {
			t.Fatalf("quadrant %d has %d of %d spawns, want roughly uniform", q, n, ids)
		}
	}
	// The old center spiral put every id within radius 1414 at this count;
	// uniform spawns leave only about 13% inside radius 2000.
	if near >= ids/5 {
		t.Fatalf("%d of %d spawns within radius 2000, want < 20%%", near, ids)
	}
}

func TestJoinUsesWideSpawn(t *testing.T) {
	e := &Engine{
		cfg:   Config{Seed: 42},
		world: sim.NewWorld(sim.Config{Seed: 42}),
	}
	e.nextID.Store(1)
	for i, wantID := range []uint32{1, 3, 5} {
		id, tick, x, y := e.Join(uint32(i+1), "p")
		if id != wantID {
			t.Fatalf("join %d id = %d, want %d", i, id, wantID)
		}
		if tick != 0 {
			t.Fatalf("join %d tick = %d, want 0", i, tick)
		}
		wantX, wantY := spawnFor(42, id)
		if x != wantX || y != wantY {
			t.Fatalf("join %d spawn = %.3f,%.3f, want %.3f,%.3f", i, x, y, wantX, wantY)
		}
		if id == 5 {
			if d := math.Hypot(float64(x-5000), float64(y-5000)); d < 500 {
				t.Fatalf("join 5 spawned %.1f from center, want wide spawn", d)
			}
		}
	}
}

func TestJoinConcurrentSpawnDeterministic(t *testing.T) {
	const joins = 64
	e := &Engine{
		cfg:   Config{Seed: 99},
		world: sim.NewWorld(sim.Config{Seed: 99}),
	}
	e.nextID.Store(1)
	type result struct {
		id   uint32
		x, y float32
	}
	results := make(chan result, joins)
	var wg sync.WaitGroup
	for i := 0; i < joins; i++ {
		wg.Add(1)
		go func(session uint32) {
			defer wg.Done()
			id, _, x, y := e.Join(session, "p")
			results <- result{id: id, x: x, y: y}
		}(uint32(i + 1))
	}
	wg.Wait()
	close(results)

	seen := make(map[uint32]bool, joins)
	for r := range results {
		if r.id == 0 || r.id%2 == 0 {
			t.Fatalf("bad odd id %d", r.id)
		}
		if seen[r.id] {
			t.Fatalf("duplicate id %d", r.id)
		}
		seen[r.id] = true
		wantX, wantY := spawnFor(99, r.id)
		if r.x != wantX || r.y != wantY {
			t.Fatalf("id %d spawn = %v,%v, want %v,%v", r.id, r.x, r.y, wantX, wantY)
		}
	}
	if len(seen) != joins {
		t.Fatalf("got %d unique ids, want %d", len(seen), joins)
	}
	e.joinMu.Lock()
	queued := len(e.joins)
	e.joinMu.Unlock()
	if queued != joins {
		t.Fatalf("queued %d joins, want %d", queued, joins)
	}
}
