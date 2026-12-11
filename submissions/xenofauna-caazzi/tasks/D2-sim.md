# D2 Sim: world, tick, movement, hotspot, USE

## Objective

Ship `internal/sim` world state: join/leave, the 20 Hz tick, exact movement,
the hotspot path and announcements, USE cooldown with exact balances, and the
no-terrain LAYER rules. No networking, no visibility grid yet.

## Context to read first

1. `CONTRACT.md` (frozen wire contract, especially Tick rules, Movement,
   Hotspot, USE odds, Layers).
2. `internal/sim/core.go` and `core_test.go` (frozen math; do not edit).
3. `OWNERS.md`.
4. `research/protocol-findings.md` at the repository root
   (`../../../../research/` from the submission folder).

## Files you own

- `internal/sim/**` except `internal/sim/core.go` and
  `internal/sim/core_test.go`, which are frozen and orchestrator-owned.

Do not edit `internal/proto/**`, `internal/net/**`, `internal/game/**`,
`web/**`, `go.mod`, `Makefile`, `CONTRACT.md`, `OWNERS.md`, `data/core.json`,
the scripts, `README.md`, `PROGRESS.md`, or anything outside your glob. No
commits, no pushes, no installs, no new module dependencies.

## Required API

Design the exact names, but expose something equivalent to:

```go
type Config struct {
    Seed   uint64
    SpawnX float32 // default 5000
    SpawnY float32 // default 5000
}

type Player struct {
    ID       uint32
    Name     string
    X, Y     float32
    DirX     float32
    DirY     float32
    Flags    uint8
    Layer    uint8
    MoveSeq  uint32
    Balance  uint64
}

type World struct{ /* ... */ }

func NewWorld(cfg Config) *World
func (w *World) Join(name string) (id uint32, x, y float32)
func (w *World) Leave(id uint32)
func (w *World) Move(id, seq uint32, dx, dy float32) bool
func (w *World) Use(id, seq uint32) (outcome int, balance uint64, ok bool)
func (w *World) SetLayer(id, seq uint32, layer uint8) (reason uint8, ok bool)
func (w *World) Step() uint32      // simulate the current tick, return it
func (w *World) Tick() uint32      // the next tick to simulate
func (w *World) Player(id uint32) (Player, bool)
func (w *World) Hotspot() (x, y float32, k uint64)
func (w *World) HotspotMoved() bool // true once per period change, then reset
```

## Behavior

- Tick counter starts at 0. `Step` applies each player's current direction,
  advances the hotspot period when `tick/1200` changes, then increments the
  counter and returns the tick just simulated. The engine stamps STATE,
  TICK_END and HOTSPOT with that returned tick.
- Movement: direction comes from the last MOVE, normalized with
  `sim.UnitDir`; every tick applies `sim.StepPos` in f32. `Move(seq, 0, 0)`
  stops. `Move` records `seq` as the last accepted move sequence.
- Players spawn at (5000, 5000) with a small deterministic spread to avoid
  perfect overlap, but keep it inside the world. Join returns the wire values.
- IDs are odd, increasing, never reused during a run (the reference uses odd
  player ids). Start at 1.
- USE: cooldown 20 ticks. `Use` before the cooldown returns ok=false and the
  engine sends `REJECT(0x03, 15)`. A valid USE draws with the world RNG (not
  the hotspot path RNG), maps with `sim.RollOutcome`, adds the reward to the
  running u64 balance and returns the outcome index. One result per USE.
- LAYER with no map: layer 0 is a no-op success; any other layer returns
  reason 16 (not allowed) and ok=false. The player stays on layer 0.
- The hotspot is `sim.NewHotspotPath(seed)`; `HotspotMoved` is true on the
  first call (join announcement) and whenever the period changes.
- The world must be safe for a single goroutine (the engine tick). Document
  that callers use one goroutine; do not add locks to the hot path.
- No allocations in `Step` once maps/slices have grown. Use flat storage and
  a free list, but correctness first.

## Tests

- Join/leave: unique odd ids, spawn position, player lookup.
- Movement: a player with direction (1,0) moves exactly 5 units per tick for
  three ticks; diagonal direction moves 5 units total (within 1e-4); clamping
  at 0 and 10000; stopping keeps position.
- Hotspot: seed 42 periods 0-4 match the f32 bits in `core_test.go`; moving
  at tick 1200 changes the position; `HotspotMoved` fires once.
- USE: first use succeeds; immediate second use is rejected; after 20 ticks
  it succeeds again; balance equals the sum of rewards; outcome indexes are
  in 0..5.
- LAYER: 0 accepted, 1 rejected with reason 16, 255 rejected with reason 16.
- `go test ./internal/sim/`, `go test -race ./internal/sim/` and
  `go vet ./internal/sim/` must pass. `gofmt -l internal/sim` must be empty.

## Acceptance evidence to report

- Exact commands and their output.
- The public API, in a short block.
- Any behavior you had to interpret and how you chose (surface it, do not
  hide it).

Do not report "done" without the test output. The orchestrator runs the same
gate on the final tree and a fresh verifier reviews the diff.
