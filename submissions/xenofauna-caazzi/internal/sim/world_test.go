package sim

import (
	"math"
	"testing"
)

func TestJoinLeave(t *testing.T) {
	w := NewWorld(Config{Seed: 42})
	if got := w.Tick(); got != 0 {
		t.Fatalf("initial tick = %d, want 0", got)
	}

	id1, x1, y1 := w.Join("alice")
	if id1 != 1 {
		t.Fatalf("first id = %d, want 1", id1)
	}
	if id1%2 != 1 {
		t.Fatalf("id %d is not odd", id1)
	}
	if x1 != 5000 || y1 != 5000 {
		t.Fatalf("first spawn = %v,%v, want 5000,5000", x1, y1)
	}

	id2, x2, y2 := w.Join("bob")
	if id2 != 3 {
		t.Fatalf("second id = %d, want 3", id2)
	}
	if id2%2 != 1 {
		t.Fatalf("id %d is not odd", id2)
	}
	if x2 == x1 && y2 == y1 {
		t.Fatalf("players overlap at %v,%v", x2, y2)
	}
	if d := math.Hypot(float64(x2-x1), float64(y2-y1)); d < 10 {
		t.Fatalf("second spawn is only %.1f units from the first", d)
	}
	for _, c := range [][2]float32{{x1, y1}, {x2, y2}} {
		if c[0] < 0 || c[0] > WorldSize || c[1] < 0 || c[1] > WorldSize {
			t.Fatalf("spawn %v outside world", c)
		}
	}

	p, ok := w.Player(id1)
	if !ok || p.ID != id1 || p.Name != "alice" || p.X != x1 || p.Y != y1 {
		t.Fatalf("Player(%d) = %+v, %v", id1, p, ok)
	}
	if p.Layer != 0 || p.Balance != 0 || p.MoveSeq != 0 {
		t.Fatalf("fresh player fields = %+v", p)
	}
	if w.Len() != 2 {
		t.Fatalf("Len = %d, want 2", w.Len())
	}

	w.Leave(id1)
	if _, ok := w.Player(id1); ok {
		t.Fatal("left player still found")
	}
	if w.Len() != 1 {
		t.Fatalf("Len after leave = %d, want 1", w.Len())
	}
	w.Leave(id1) // idempotent

	id3, _, _ := w.Join("carol")
	if id3 != 5 {
		t.Fatalf("id after leave = %d, want 5 (never reused)", id3)
	}
	w.Leave(id3)
	id4, _, _ := w.Join("dave")
	if id4 != 7 {
		t.Fatalf("id after leave = %d, want 7", id4)
	}
}

func TestConfigSpawnAndDefaults(t *testing.T) {
	def := NewWorld(Config{})
	id, x, y := def.Join("a")
	if id != 1 || x != 5000 || y != 5000 {
		t.Fatalf("default spawn = %v,%v", x, y)
	}

	custom := NewWorld(Config{SpawnX: 1234, SpawnY: 8765})
	_, x, y = custom.Join("a")
	if x != 1234 || y != 8765 {
		t.Fatalf("custom spawn = %v,%v", x, y)
	}
}

func TestMoveStraightThreeTicks(t *testing.T) {
	w := NewWorld(Config{Seed: 42})
	id, x0, y0 := w.Join("mover")

	if !w.Move(id, 7, 1, 0) {
		t.Fatal("Move rejected")
	}
	p, _ := w.Player(id)
	if p.MoveSeq != 7 {
		t.Fatalf("MoveSeq = %d, want 7", p.MoveSeq)
	}
	if p.DirX != 1 || p.DirY != 0 {
		t.Fatalf("dir = %v,%v, want 1,0", p.DirX, p.DirY)
	}

	for i := 1; i <= 3; i++ {
		if tick := w.Step(); tick != uint32(i-1) {
			t.Fatalf("Step %d returned tick %d", i, tick)
		}
		p, _ = w.Player(id)
		wantX := x0 + float32(Step*i)
		if p.X != wantX || p.Y != y0 {
			t.Fatalf("tick %d pos = %v,%v, want %v,%v", i, p.X, p.Y, wantX, y0)
		}
	}
}

func TestMoveDiagonalDistance(t *testing.T) {
	// Use a spawn near the origin where f32 spacing is far below the 1e-4
	// tolerance. At 5000 the f32 grid itself is ~0.0005, so distance measured
	// from a quantized absolute position cannot resolve the direction.
	w := NewWorld(Config{Seed: 42, SpawnX: 100, SpawnY: 100})
	id, x0, y0 := w.Join("diag")
	if !w.Move(id, 1, 1, 1) {
		t.Fatal("Move rejected")
	}
	w.Step()
	p, _ := w.Player(id)
	dx := float64(p.X - x0)
	dy := float64(p.Y - y0)
	dist := math.Hypot(dx, dy)
	if math.Abs(dist-float64(Step)) > 1e-4 {
		t.Fatalf("diagonal distance = %.9f, want %d", dist, Step)
	}
	if dx <= 0 || dy <= 0 || math.Abs(dx-dy) > 1e-6 {
		t.Fatalf("diagonal delta = %v,%v", dx, dy)
	}
}

func TestMoveStopKeepsPosition(t *testing.T) {
	w := NewWorld(Config{Seed: 42})
	id, _, _ := w.Join("stopper")
	w.Move(id, 1, 1, 0)
	w.Step()
	w.Step()
	before, _ := w.Player(id)

	if !w.Move(id, 2, 0, 0) {
		t.Fatal("stop rejected")
	}
	p, _ := w.Player(id)
	if p.DirX != 0 || p.DirY != 0 {
		t.Fatalf("stop dir = %v,%v", p.DirX, p.DirY)
	}
	w.Step()
	w.Step()
	after, _ := w.Player(id)
	if after.X != before.X || after.Y != before.Y {
		t.Fatalf("position moved after stop: %v,%v -> %v,%v", before.X, before.Y, after.X, after.Y)
	}
}

func TestMoveUnknown(t *testing.T) {
	w := NewWorld(Config{})
	if w.Move(99, 1, 1, 0) {
		t.Fatal("Move accepted for unknown player")
	}
}

func TestClamp(t *testing.T) {
	lo := NewWorld(Config{SpawnX: 2, SpawnY: 2})
	id, _, _ := lo.Join("lo")
	lo.Move(id, 1, -1, -1)
	lo.Step()
	p, _ := lo.Player(id)
	if p.X != 0 || p.Y != 0 {
		t.Fatalf("low clamp = %v,%v, want 0,0", p.X, p.Y)
	}
	lo.Step()
	p, _ = lo.Player(id)
	if p.X != 0 || p.Y != 0 {
		t.Fatalf("low clamp stable = %v,%v", p.X, p.Y)
	}

	hi := NewWorld(Config{SpawnX: 9998, SpawnY: 9998})
	id, _, _ = hi.Join("hi")
	hi.Move(id, 1, 1, 1)
	hi.Step()
	p, _ = hi.Player(id)
	if p.X != WorldSize || p.Y != WorldSize {
		t.Fatalf("high clamp = %v,%v, want %d,%d", p.X, p.Y, WorldSize, WorldSize)
	}
	hi.Step()
	p, _ = hi.Player(id)
	if p.X != WorldSize || p.Y != WorldSize {
		t.Fatalf("high clamp stable = %v,%v", p.X, p.Y)
	}
}

func TestTickCounter(t *testing.T) {
	w := NewWorld(Config{})
	for i := uint32(0); i < 5; i++ {
		if got := w.Tick(); got != i {
			t.Fatalf("Tick = %d, want %d", got, i)
		}
		if got := w.Step(); got != i {
			t.Fatalf("Step = %d, want %d", got, i)
		}
		if got := w.Tick(); got != i+1 {
			t.Fatalf("Tick after Step = %d, want %d", got, i+1)
		}
	}
}

func TestWorldHotspotVectors(t *testing.T) {
	want := []struct {
		xf32, yf32 uint32
	}{
		{1172320428, 1156736561},
		{1171222246, 1167644431},
		{1167794690, 1172743509},
		{1173764119, 1174197690},
		{1175326537, 1169672360},
	}
	w := NewWorld(Config{Seed: 42})
	for k, wantBits := range want {
		x, y, gotK := w.Hotspot()
		if gotK != uint64(k) {
			t.Fatalf("period = %d, want %d", gotK, k)
		}
		if got := math.Float32bits(x); got != wantBits.xf32 {
			t.Errorf("period %d x bits = %d, want %d", k, got, wantBits.xf32)
		}
		if got := math.Float32bits(y); got != wantBits.yf32 {
			t.Errorf("period %d y bits = %d, want %d", k, got, wantBits.yf32)
		}
		if k < len(want)-1 {
			// Period k+1 starts at tick 1200*(k+1), so the counter must
			// reach 1200*(k+1)+1 after that tick has been simulated.
			target := uint32(HotspotEvery*(k+1)) + 1
			for w.Tick() < target {
				w.Step()
			}
		}
	}
}

func TestHotspotPeriodChange(t *testing.T) {
	w := NewWorld(Config{Seed: 42})
	if !w.HotspotMoved() {
		t.Fatal("first HotspotMoved = false, want true (join announcement)")
	}
	if w.HotspotMoved() {
		t.Fatal("HotspotMoved repeated without a change")
	}

	x0, y0, k0 := w.Hotspot()
	for i := 0; i < HotspotEvery; i++ {
		w.Step()
	}
	x, y, k := w.Hotspot()
	if k != k0 || x != x0 || y != y0 {
		t.Fatalf("hotspot changed early: period %d -> %d", k0, k)
	}
	if w.HotspotMoved() {
		t.Fatal("HotspotMoved fired before 1200")
	}

	w.Step() // simulate tick 1200
	x1, y1, k1 := w.Hotspot()
	if k1 != 1 {
		t.Fatalf("period after tick 1200 = %d, want 1", k1)
	}
	if x1 == x0 && y1 == y0 {
		t.Fatal("hotspot position did not change after tick 1200")
	}
	if !w.HotspotMoved() {
		t.Fatal("HotspotMoved did not fire on period change")
	}
	if w.HotspotMoved() {
		t.Fatal("HotspotMoved fired twice for one change")
	}

	// The driven world must match advancing the frozen path directly.
	ref := NewHotspotPath(42)
	ref.Advance()
	if x1 != float32(ref.X) || y1 != float32(ref.Y) {
		t.Fatalf("period 1 = %v,%v, want %v,%v", x1, y1, float32(ref.X), float32(ref.Y))
	}
}

func TestUseCooldownAndBalance(t *testing.T) {
	w := NewWorld(Config{Seed: 42})
	id, _, _ := w.Join("user")

	o1, b1, ok := w.Use(id, 1)
	if !ok {
		t.Fatal("first Use rejected")
	}
	if o1 < 0 || o1 >= len(OutcomeRewards) {
		t.Fatalf("outcome = %d out of range", o1)
	}
	if b1 != OutcomeRewards[o1] {
		t.Fatalf("balance = %d, want %d", b1, OutcomeRewards[o1])
	}

	o2, b2, ok := w.Use(id, 2)
	if ok {
		t.Fatalf("immediate second Use accepted, outcome %d", o2)
	}
	if b2 != b1 {
		t.Fatalf("rejected Use changed balance: %d -> %d", b1, b2)
	}

	// Tick 19: still inside the 20-tick cooldown that started at tick 0.
	for i := 0; i < UseCooldownTicks-1; i++ {
		w.Step()
	}
	if _, b, ok := w.Use(id, 3); ok || b != b1 {
		t.Fatalf("Use at tick %d accepted=%v balance=%d", w.Tick(), ok, b)
	}

	// Tick 20: cooldown elapsed.
	w.Step()
	if w.Tick() != UseCooldownTicks {
		t.Fatalf("tick = %d, want %d", w.Tick(), UseCooldownTicks)
	}
	o3, b3, ok := w.Use(id, 4)
	if !ok {
		t.Fatal("Use after 20 ticks rejected")
	}
	if o3 < 0 || o3 >= len(OutcomeRewards) {
		t.Fatalf("outcome = %d out of range", o3)
	}
	if want := b1 + OutcomeRewards[o3]; b3 != want {
		t.Fatalf("balance = %d, want %d", b3, want)
	}
	p, _ := w.Player(id)
	if p.Balance != b3 {
		t.Fatalf("player balance = %d, want %d", p.Balance, b3)
	}

	if _, _, ok := w.Use(999, 5); ok {
		t.Fatal("Use accepted for unknown player")
	}
}

func TestUseBalanceMany(t *testing.T) {
	w := NewWorld(Config{Seed: 7})
	id, _, _ := w.Join("farmer")
	var want uint64
	uses := 0
	for tick := 0; tick < 200; tick++ {
		if o, b, ok := w.Use(id, uint32(tick)); ok {
			if o < 0 || o >= len(OutcomeRewards) {
				t.Fatalf("outcome %d out of range", o)
			}
			want += OutcomeRewards[o]
			if b != want {
				t.Fatalf("tick %d balance = %d, want %d", tick, b, want)
			}
			uses++
		}
		w.Step()
	}
	if uses != 10 {
		t.Fatalf("uses in 200 ticks = %d, want 10", uses)
	}
}

func TestLayerNoTerrain(t *testing.T) {
	w := NewWorld(Config{})
	id, _, _ := w.Join("layered")

	if reason, ok := w.SetLayer(id, 1, 0); !ok || reason != 0 {
		t.Fatalf("layer 0 = reason %d ok %v, want 0,true", reason, ok)
	}
	if reason, ok := w.SetLayer(id, 2, 1); ok || reason != 16 {
		t.Fatalf("layer 1 = reason %d ok %v, want 16,false", reason, ok)
	}
	if reason, ok := w.SetLayer(id, 3, 255); ok || reason != 16 {
		t.Fatalf("layer 255 = reason %d ok %v, want 16,false", reason, ok)
	}
	if reason, ok := w.SetLayer(id, 4, 3); ok || reason != ReasonLayerNotAllowed {
		t.Fatalf("layer 3 = reason %d ok %v, want 16,false", reason, ok)
	}
	if reason, ok := w.SetLayer(999, 5, 0); ok || reason != 0 {
		t.Fatalf("unknown player SetLayer = reason %d ok %v", reason, ok)
	}

	p, _ := w.Player(id)
	if p.Layer != 0 {
		t.Fatalf("player layer = %d, want 0", p.Layer)
	}
}

func TestForEachAndLen(t *testing.T) {
	w := NewWorld(Config{})
	a, _, _ := w.Join("a")
	b, _, _ := w.Join("b")
	w.Join("c")
	w.Leave(b)

	if w.Len() != 2 {
		t.Fatalf("Len = %d, want 2", w.Len())
	}
	seen := map[uint32]bool{}
	w.ForEach(func(p Player) {
		seen[p.ID] = true
	})
	if len(seen) != 2 || !seen[a] || seen[b] {
		t.Fatalf("ForEach saw %v", seen)
	}
}

func TestForEachSlot(t *testing.T) {
	w := NewWorld(Config{})
	a, _, _ := w.Join("a")
	b, _, _ := w.Join("b")
	c, _, _ := w.Join("c")
	deadSlot := int(w.byID[b])
	w.Leave(b)
	if w.slots[deadSlot].used {
		t.Fatalf("slot %d still used after Leave", deadSlot)
	}

	type visit struct {
		slot int
		p    Player
	}
	var got []visit
	w.ForEachSlot(func(slot int, p Player) {
		got = append(got, visit{slot: slot, p: p})
	})

	if len(got) != 2 {
		t.Fatalf("ForEachSlot visited %d players, want 2", len(got))
	}
	for _, v := range got {
		if v.slot == deadSlot {
			t.Fatalf("visited dead slot %d", deadSlot)
		}
		idx, ok := w.byID[v.p.ID]
		if !ok || int(idx) != v.slot {
			t.Fatalf("player %d at slot %d, byID slot %d (ok=%v)", v.p.ID, v.slot, idx, ok)
		}
		if gotP := w.slots[v.slot].p.Player; gotP != v.p {
			t.Fatalf("slot %d player = %+v, callback got %+v", v.slot, gotP, v.p)
		}
	}
	if got[0].p.ID != a || got[1].p.ID != c {
		t.Fatalf("visited IDs = %d,%d, want %d,%d", got[0].p.ID, got[1].p.ID, a, c)
	}
	if got[0].slot >= got[1].slot {
		t.Fatalf("slots not in order: %d,%d", got[0].slot, got[1].slot)
	}
}
