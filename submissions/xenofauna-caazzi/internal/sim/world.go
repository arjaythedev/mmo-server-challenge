package sim

import "math"

// Reject reasons used by the core rules. The engine maps these onto REJECT
// frames: REJECT(0x03, ReasonUseCooldown) for USE, REJECT(0x04, reason) for
// LAYER.
const (
	ReasonUseCooldown     uint8 = 15 // USE before its cooldown
	ReasonLayerNotAllowed uint8 = 16 // layer not allowed by the current cell (or >= 4)
	ReasonLayerLocked     uint8 = 17 // layer allowed but locked for this player
)

// Config is the world configuration. A zero SpawnX or SpawnY falls back to
// 5000, so the zero Config is the standard open world. Seed feeds both the
// hotspot path and the independent USE RNG.
type Config struct {
	Seed   uint64
	SpawnX float32 // default 5000
	SpawnY float32 // default 5000
}

// Player is the public per-player state, matching the wire fields. Positions
// are f32 because the bots check exact movement.
type Player struct {
	ID      uint32
	Name    string
	X, Y    float32
	DirX    float32
	DirY    float32
	Flags   uint8
	Layer   uint8
	MoveSeq uint32
	Balance uint64
}

// playerState adds bookkeeping that is not part of the wire record.
type playerState struct {
	Player
	lastUseTick uint32
	hasUsed     bool
}

// slot is one entry of the flat player storage. Dead slots are reused through
// the free list; the ID in the slot is never reused.
type slot struct {
	used bool
	p    playerState
}

// World is the simulation state. It is not safe for concurrent use: callers
// drive it from a single goroutine (the engine tick). No locks are taken on
// the hot path, and Step does not allocate once the slot slice has grown.
type World struct {
	cfg    Config
	spawnX float32
	spawnY float32

	tick   uint32
	nextID uint32

	hotspot      HotspotPath
	hotspotMoved bool
	rng          SplitMix64

	slots []slot
	free  []int32
	byID  map[uint32]int32
	live  int
}

const defaultSpawn float32 = 5000

// NewWorld builds a world whose tick counter starts at 0 and whose hotspot is
// at period 0. The first HotspotMoved call reports true so the engine can
// announce the hotspot on join.
func NewWorld(cfg Config) *World {
	if cfg.SpawnX == 0 {
		cfg.SpawnX = defaultSpawn
	}
	if cfg.SpawnY == 0 {
		cfg.SpawnY = defaultSpawn
	}
	cfg.SpawnX = clampCoord(cfg.SpawnX)
	cfg.SpawnY = clampCoord(cfg.SpawnY)

	w := &World{
		cfg:          cfg,
		spawnX:       cfg.SpawnX,
		spawnY:       cfg.SpawnY,
		nextID:       1,
		hotspot:      NewHotspotPath(cfg.Seed),
		hotspotMoved: true,
		rng:          SplitMix64{State: cfg.Seed},
		byID:         make(map[uint32]int32),
	}
	return w
}

// Join adds a player and returns its wire id and spawn position. IDs are odd,
// strictly increasing and never reused during a run. The first player spawns
// exactly on the configured spawn point; later players get a small
// deterministic golden-angle offset so they do not overlap perfectly.
func (w *World) Join(name string) (id uint32, x, y float32) {
	id = w.nextID
	w.nextID += 2
	if w.nextID < id { // wrapped; keep ids odd and positive
		w.nextID = 1
	}

	x, y = w.spawnFor(id)
	w.Add(id, name, x, y)
	return id, x, y
}

// SpawnFor returns the deterministic spawn position for a player id. It reads
// only immutable configuration, so a transport callback may call it while the
// engine owns the world. The engine assigns ids itself and calls Add on the
// engine goroutine, keeping the world single-threaded.
func (w *World) SpawnFor(id uint32) (x, y float32) {
	return w.spawnFor(id)
}

// Add inserts a player with a caller-assigned id and position. It returns false
// for id 0 or an id that is already live. The caller must keep ids odd and
// unique across the server; Add keeps Join's internal counter ahead of the
// highest id it has seen.
func (w *World) Add(id uint32, name string, x, y float32) bool {
	if id == 0 {
		return false
	}
	if _, exists := w.byID[id]; exists {
		return false
	}
	if id >= w.nextID {
		w.nextID = id + 2
		if w.nextID < id { // wrapped; keep ids odd and positive
			w.nextID = 1
		}
	}
	x = clampCoord(x)
	y = clampCoord(y)

	var idx int32
	if n := len(w.free); n > 0 {
		idx = w.free[n-1]
		w.free = w.free[:n-1]
		w.slots[idx] = slot{}
	} else {
		idx = int32(len(w.slots))
		w.slots = append(w.slots, slot{})
	}
	s := &w.slots[idx]
	s.used = true
	s.p = playerState{Player: Player{
		ID:    id,
		Name:  name,
		X:     x,
		Y:     y,
		Layer: 0,
	}}
	w.byID[id] = idx
	w.live++
	return true
}

// spawnFor returns the deterministic spawn position for a new id. n is the
// zero-based join ordinal; n == 0 sits exactly on the spawn point. The spiral
// widens with the square root of the ordinal, so thousands of players get
// roughly constant areal density (about 35 units between neighbours) instead
// of stacking on the landing point and over-sharing STATE records.
func (w *World) spawnFor(id uint32) (float32, float32) {
	n := float64((id - 1) / 2)
	if n == 0 {
		return w.spawnX, w.spawnY
	}
	// Golden angle spiral: distinct angle and radius for every ordinal.
	r := 20 * math.Sqrt(n)
	a := n * 2.399963229728653
	x := clampCoord(w.spawnX + float32(r*math.Cos(a)))
	y := clampCoord(w.spawnY + float32(r*math.Sin(a)))
	return x, y
}

// Leave removes a player. Unknown ids are ignored. The slot is recycled, the
// player ID is not.
func (w *World) Leave(id uint32) {
	idx, ok := w.byID[id]
	if !ok {
		return
	}
	delete(w.byID, id)
	s := &w.slots[idx]
	s.used = false
	s.p = playerState{}
	w.free = append(w.free, idx)
	w.live--
}

// Move accepts a MOVE for an existing player, normalizes the direction with
// UnitDir and records the move sequence. A zero direction stops the player.
func (w *World) Move(id, seq uint32, dx, dy float32) bool {
	idx, ok := w.byID[id]
	if !ok {
		return false
	}
	s := &w.slots[idx]
	s.p.DirX, s.p.DirY = UnitDir(dx, dy)
	s.p.MoveSeq = seq
	return true
}

// Use resolves one USE. It returns ok=false when the player is unknown or the
// 20-tick cooldown has not elapsed; balance is still the player's current
// balance. A valid USE draws once from the world RNG, maps the draw with
// RollOutcome, adds the reward and returns the outcome and running balance.
func (w *World) Use(id, seq uint32) (outcome int, balance uint64, ok bool) {
	_ = seq
	idx, exists := w.byID[id]
	if !exists {
		return 0, 0, false
	}
	s := &w.slots[idx]
	if s.p.hasUsed && w.tick-s.p.lastUseTick < UseCooldownTicks {
		return 0, s.p.Balance, false
	}
	outcome = RollOutcome(w.rng.F64())
	s.p.Balance += OutcomeRewards[outcome]
	s.p.lastUseTick = w.tick
	s.p.hasUsed = true
	return outcome, s.p.Balance, true
}

// SetLayer applies the no-terrain layer rules: layer 0 is a no-op success, any
// other layer is rejected with reason 16. The player stays on layer 0. Reason
// 17 cannot occur without a terrain map.
func (w *World) SetLayer(id, seq uint32, layer uint8) (reason uint8, ok bool) {
	_ = seq
	if _, exists := w.byID[id]; !exists {
		return 0, false
	}
	if layer != 0 {
		return ReasonLayerNotAllowed, false
	}
	return 0, true
}

// Step simulates the current tick: it applies every player's direction with
// StepPos (f32), advances the hotspot when tick/HotspotEvery changes, then
// increments the counter. It returns the tick just simulated, which the engine
// stamps on STATE, TICK_END and HOTSPOT.
func (w *World) Step() uint32 {
	t := w.tick

	for i := range w.slots {
		s := &w.slots[i]
		if !s.used {
			continue
		}
		s.p.X, s.p.Y = StepPos(s.p.X, s.p.Y, s.p.DirX, s.p.DirY)
	}

	k := uint64(t) / HotspotEvery
	if k != w.hotspot.K {
		w.hotspot.Seek(k)
		w.hotspotMoved = true
	}

	w.tick++
	return t
}

// Tick is the next tick to simulate (the counter value).
func (w *World) Tick() uint32 {
	return w.tick
}

// Player returns a copy of the player state.
func (w *World) Player(id uint32) (Player, bool) {
	idx, ok := w.byID[id]
	if !ok {
		return Player{}, false
	}
	return w.slots[idx].p.Player, true
}

// Hotspot returns the current hotspot position and period index.
func (w *World) Hotspot() (x, y float32, k uint64) {
	return float32(w.hotspot.X), float32(w.hotspot.Y), w.hotspot.K
}

// HotspotMoved reports whether the hotspot should be announced. It is true on
// the first call after construction (the join announcement) and once after
// each period change, then reads false until the next change.
func (w *World) HotspotMoved() bool {
	moved := w.hotspotMoved
	w.hotspotMoved = false
	return moved
}

// Len returns the number of live players.
func (w *World) Len() int {
	return w.live
}

// ForEach visits every live player in slot order. It allocates nothing and is
// intended for building the per-tick STATE snapshot.
func (w *World) ForEach(fn func(Player)) {
	for i := range w.slots {
		s := &w.slots[i]
		if s.used {
			fn(s.p.Player)
		}
	}
}

// ForEachSlot visits every live player in slot order and passes its storage
// slot index. It allocates nothing.
func (w *World) ForEachSlot(fn func(slot int, p Player)) {
	for i := range w.slots {
		s := &w.slots[i]
		if s.used {
			fn(i, s.p.Player)
		}
	}
}

func clampCoord(v float32) float32 {
	if v < 0 {
		return 0
	}
	if v > WorldSize {
		return WorldSize
	}
	return v
}
