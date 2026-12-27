// Package game is the Xenofauna engine: it owns the simulation world, drains
// transport events between ticks, builds per-viewer snapshots with the core
// AOI rules, and drives the 20 Hz tick.
package game

import (
	"context"
	"encoding/binary"
	"math"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"xenofauna/internal/net"
	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
	"xenofauna/internal/sim"
)

const (
	tickEvery = 50 * time.Millisecond
	tickHz    = 20

	aoi = float32(150)
	// aoiKeep is the far-exit radius. It stays inside the rule's 150-155
	// window: new entries require aoi, retained entries leave beyond aoiKeep.
	aoiKeep       = float32(150.25)
	near          = float32(50)
	farEvery      = uint32(4)
	cellSize      = float32(25)
	gridSide      = int(sim.WorldSize / cellSize) // 400
	gridCells     = gridSide * gridSide
	phases        = 4   // far record buckets; one bucket is due each tick
	statePerMsg   = 105 // 105 * 13 plus the STATE header fills one DATA payload
	stateFrameMax = 9 + statePerMsg*proto.StateRecord
	leavePerMsg   = 256
)

// Config is the engine configuration.
type Config struct {
	Host  string        // bind address, normally "0.0.0.0"
	Port  uint16        // first UDP port
	Ports int           // sockets to bind, 16 in production
	Seed  uint64        // hotspot and USE seed
	Obs   *obs.Recorder // optional telemetry recorder
}

// transport is the outbound surface the engine needs from the network server.
// *net.Server implements it; tests substitute a frame recorder.
type transport interface {
	Session(id uint32) *net.Session
	SendTick(sess *net.Session, reliable, unreliable []byte)
	BeginTick(tick uint32)
	EndTick()
	Run(ctx context.Context) error
}

// frameTransport is the optional direct-FrameRun outbound surface. *net.Server
// implements it; raw-only test transports keep frameSrv nil and the old raw
// SendTick path.
type frameTransport interface {
	NewFrameRun() *net.FrameRun
	SendTickFrames(sess *net.Session, reliable []byte, run *net.FrameRun)
}

// Engine implements net.Handler. World and viewer state are owned by the tick
// goroutine; the send phase hands disjoint viewer shards to short-lived workers
// that only read the snapshot. Join runs on a socket reader and only appends to
// a small queue.
type Engine struct {
	cfg      Config
	world    *sim.World
	srv      transport
	frameSrv frameTransport
	obs      *obs.Recorder

	nextID  atomic.Uint32
	tickNow atomic.Uint32

	joinMu sync.Mutex
	joins  []joinReq

	inputs chan inputReq
	// exts is a separate bounded lane for GAME_HELLO and SCAN. Extension frames
	// cannot evict core MOVE/USE from inputs, so a scan flood only drops scans.
	exts chan inputReq

	// leftMu guards a slice instead of a channel: a dropped leave would strand a
	// viewer and keep the game simulation running after its last session.
	leftMu sync.Mutex
	lefts  []uint32

	viewers  map[uint32]*viewer
	byPlayer map[uint32]*viewer
	// viewerList is the stable iteration order for the send phase. Joins
	// append; leaves tombstone their slot. Iterating this instead of the map
	// keeps each session's worker, position and relative send order constant
	// across ticks, which removes map-order jitter from delivery latency.
	viewerList []*viewer

	// Extension state from EXTENSIONS.md: creatures, global codex bits and the
	// shared beacon. Owned by the tick goroutine.
	creatures       []creature
	globalScanned   [speciesKinds][speciesVariants]bool
	firstFinder     [speciesKinds][speciesVariants]string
	firstEvents     []firstDiscovery
	beacon          uint16
	stage           uint8
	beaconDirty     bool
	beaconLastAt    uint32
	beaconSentStage uint8
	contact         bool
	// gameSessions counts viewers that sent GAME_HELLO. The species
	// simulation and beacon always run; gameSessions only tracks who receives
	// extension frames, so a core-only benchmark never pays for the game's
	// network cost while the world keeps moving.
	gameSessions int

	// Snapshot scratch, reused every tick. raw collects live players in world
	// slot order, then snap receives them physically sorted by cell and phase
	// so an AOI cell range is one contiguous slice. names is indexed by world
	// slot because only the rare INFO path needs the string.
	names   []string
	raw     []snapPlayer
	rawCell []int32
	snap    []snapPlayer

	// self caches the fields sendView needs for a viewer's own player, indexed
	// by player id and tagged with the snapshot generation. buildSnapshot fills
	// it from the ForEachSlot pass, so sendView and the near sweep avoid a
	// hash lookup into the world for every viewer every tick.
	self    []selfState
	selfGen uint32

	// slotHigh is the world slot high-water mark seen by buildSnapshot. It
	// never shrinks, so a worker's stamp array only grows before a reused slot
	// needs stamping.
	slotHigh int

	// cellStarts packs the four phase start offsets of each cell into one
	// uint64 (16 bits per phase, enough for 65535 players) plus a sentinel
	// entry at gridCells. A single 64-bit add per player counts phases and a
	// cell-granularity prefix loop replaces the four-phase flattened one,
	// which is 4x fewer serial steps.
	cellStarts  []uint64
	cellCursors []uint64

	// touchedCells and touchedFar list the entries left nonzero in
	// cellCursors and farCursors by the previous buildSnapshot. The next tick
	// resets only those entries instead of clearing or copying the full
	// spatial tables.
	touchedCells []int32
	touchedFar   []int32

	// unrelCapNeed is the per-worker unreliable buffer capacity needed for the
	// current player count: one full chunk per statePerMsg records plus room
	// for species frames and TICK_END. sendView grows a worker scratch to it
	// once, so chunk rollover inside the hot loops never checks capacity.
	unrelCapNeed int

	// Far scan layout. snap above is cell-major so the near pass reads all
	// phases across a row's cells in one contiguous range. The far pass reads
	// only one phase per tick, so farSnap lays each phase out in row-major,
	// column-contiguous order and farStarts holds one uint16 start offset per
	// phase and cell, with a sentinel at the end of each phase section. Only
	// the due phase's 320 KB starts slice is touched per tick, and a row range
	// is two adjacent uint16 loads with no boundary branch.
	farSnap    []snapPlayer
	farStarts  []uint16
	farCursors []uint16

	// Snapshot send workers. Viewers are sharded across them every tick and
	// each worker owns one scratch, so the send phase scales with cores.
	// workerFns are built once in initSendWorkers; per-tick arguments and
	// shard slices live in the send* fields written by sendAll before launch.
	// Only one sendAll runs at a time and its Wait completes before return,
	// so workers safely read these fields during the tick.
	workers          int
	shards           [][]*viewer
	scratch          []*viewScratch
	workerFns        []func()
	sendWG           sync.WaitGroup
	sendTick         uint32
	sendHotspotMoved bool
	sendHx           float32
	sendHy           float32
	sendBeacon       bool
	sendBeaconFlags  uint8
	sendFirst        []byte // 0xA6 broadcast for discoveries made this tick

	// Single-threaded scratch for paths outside the send phase.
	extBuf []byte
}

// selfState is the compact per-player state sendView needs for TICK_END and
// for liveness checks on near entries. gen matches Engine.selfGen only for
// players that were live in the latest snapshot.
type selfState struct {
	gen     uint32
	moveSeq uint32
	x, y    float32
	flags   uint8
	layer   uint8
}

// snapPlayer is one player's state for the current tick. The STATE record is
// pre-encoded in the same struct so the near and far scans fetch the id,
// position and wire bytes from one cache line. The layout is 32 bytes, two
// entries per 64-byte line.
type snapPlayer struct {
	id     uint32
	slot   int32
	x, y   float32
	rec    [proto.StateRecord]byte
	moving bool
}

// visEntry is one player currently visible to a viewer. Entries for players
// inside the near radius live in viewer.near; far entries are partitioned by
// phase into viewer.far, so only the near set and the due far bucket are
// processed each tick. The high bit of slot records whether the entry was last
// seen by the near pass (set) or the far pass (clear). Far entries also carry
// ord, a per-viewer order key that preserves the old single-list ordering for
// LEAVE emission without rewriting non-due buckets. The layout is 12 bytes.
type visEntry struct {
	slot int32 // low 31 bits: world slot; high bit: near flag
	id   uint32
	ord  uint32
}

// farLeave is a pending LEAVE for a far entry, carrying the entry's order key
// so leaves collected from several buckets sort back into old visibility order.
type farLeave struct {
	id  uint32
	ord uint32
}

const (
	visNearBit  int32 = -1 << 31
	visSlotMask int32 = 0x7fffffff
)

func makeVisEntry(slot int32, id uint32, isNear bool) visEntry {
	if isNear {
		slot |= visNearBit
	}
	return visEntry{slot: slot, id: id}
}

func (v visEntry) slotIndex() int32 { return v.slot & visSlotMask }
func (v visEntry) isNear() bool     { return v.slot < 0 }
func (v *visEntry) clearNear()      { v.slot &^= visNearBit }

// viewScratch holds the frame buffers owned by one send worker. A worker
// reuses them across ticks; nothing outlives the transport queues, which copy
// the bytes they keep.
type viewScratch struct {
	relBuf     []byte
	unrelBuf   []byte
	recBuf     []byte
	run        *net.FrameRun
	speciesBuf []byte
	extBuf     []byte
	leaveIDs   []uint32
	stamp      []uint32
	gen        uint32
	nearNew    []visEntry
	farNew     []visEntry
	carries    []visEntry
	farLeaves  []farLeave
	renorm     []visEntry
	chunkAt    int
	chunkN     int
	recPos     int

	// Per-worker telemetry accumulated during one send phase and flushed once
	// at the end. Counting records on the shared atomic counters made every
	// record a contended cache-line round trip.
	infoFrames     uint64
	leaveFrames    uint64
	stateRecords   uint64
	stateFrames    uint64
	speciesRecords uint64
	speciesFrames  uint64
	gameAcks       uint64
	beaconFrames   uint64
	codexFrames    uint64

	// Frame-byte counters for the reliable core frames, accumulated with len
	// deltas so no extra proto work is needed.
	hotspotFrames uint64
	hotspotBytes  uint64
	infoBytes     uint64
	leaveBytes    uint64
}

type joinReq struct {
	session uint32
	name    string
	id      uint32
	x, y    float32
}

type inputReq struct {
	session uint32
	msg     proto.Client
	// Extension input from net.Handler.ExtInput. ext marks op >= 0xA0. A SCAN
	// payload is exactly the 4-byte sequence, so inlining it avoids a pointer
	// field and an allocation per scan.
	ext     bool
	op      uint8
	n       uint8
	payload [4]byte
}

// viewer is one joined session's engine state.
type viewer struct {
	session  uint32
	sess     *net.Session
	playerID uint32
	name     string
	slot     int // index in Engine.viewerList; -1 once removed
	// near holds players within near as of the last send. far splits the
	// remaining visible players into one bucket per phase; only the bucket
	// whose phase is due is scanned on a given tick. Each entry names the
	// world slot and id so scans can detect departures, due-phase expiry and
	// slot reuse; far entries also carry an order key (ord) reflecting the
	// legacy single-list visibility order.
	near []visEntry
	far  [phases][]visEntry
	// farBits marks the world slots currently present in far. It lets the rare
	// new-visibility path check for a non-due far entry without scanning the
	// buckets, while the hot path still stamps only the due bucket.
	farBits []uint64
	// ord is the next order key to hand out for far entries. Keys increase
	// monotonically; a tick's new entries get a contiguous block above older
	// entries, with earlier scanned entries getting larger keys.
	ord         uint32
	needHotspot bool
	fresh       bool

	// Extension state for this viewer.
	game          bool
	needGameAck   bool
	needFirst     bool
	scanReadyTick uint32 // first tick a SCAN is accepted on
	scan          [speciesKinds][speciesVariants]uint16
	codexDirty    bool
	needBeacon    bool
}

// New creates the transport and engine. Sockets are bound here; call Run to
// serve.
func New(cfg Config) (*Engine, error) {
	if cfg.Ports == 0 {
		cfg.Ports = 16
	}
	if cfg.Obs == nil {
		cfg.Obs = obs.New(false)
	}
	srv, err := net.New(net.Config{Host: cfg.Host, Port: cfg.Port, Ports: cfg.Ports, Seed: cfg.Seed, Obs: cfg.Obs})
	if err != nil {
		return nil, err
	}
	e := &Engine{
		cfg:      cfg,
		world:    sim.NewWorld(sim.Config{Seed: cfg.Seed}),
		srv:      srv,
		obs:      cfg.Obs,
		inputs:   make(chan inputReq, 1<<16),
		exts:     make(chan inputReq, 1<<12),
		viewers:  make(map[uint32]*viewer),
		byPlayer: make(map[uint32]*viewer),
	}
	e.nextID.Store(1)
	e.initSpecies()
	e.initSendWorkers()
	srv.SetHandler(e)
	return e, nil
}

// initSendWorkers sizes the parallel send pool. Eight workers saturate the
// official 8-vCPU box; more would only add scheduling overhead.
func (e *Engine) initSendWorkers() {
	workers := runtime.GOMAXPROCS(0)
	if workers > 8 {
		workers = 8
	}
	if workers < 1 {
		workers = 1
	}
	e.workers = workers
	e.shards = make([][]*viewer, workers)
	e.scratch = make([]*viewScratch, workers)
	for i := range e.scratch {
		e.scratch[i] = &viewScratch{}
	}
	e.buildWorkerFns()
}

// buildWorkerFns prebuilds one closure per worker so sendAll launches them as
// plain goroutines with no per-tick allocation.
func (e *Engine) buildWorkerFns() {
	e.workerFns = make([]func(), e.workers)
	for w := range e.workerFns {
		w := w
		e.workerFns[w] = func() {
			defer e.sendWG.Done()
			sc := e.scratch[w]
			for _, v := range e.shards[w] {
				e.sendView(v, sc, e.sendTick, e.sendHotspotMoved, e.sendHx, e.sendHy, e.sendBeacon, e.sendBeaconFlags)
			}
			e.flushScratchCounters(sc)
		}
	}
}

// Run serves until ctx is cancelled.
func (e *Engine) Run(ctx context.Context) error {
	errCh := make(chan error, 1)
	go func() { errCh <- e.srv.Run(ctx) }()

	next := time.Now()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		if ctx.Err() != nil {
			break
		}
		// How far past its deadline this tick starts. The loop anchors to a
		// fixed grid, so this lag is the time lost before the work even
		// begins; a rising lag is what turns a busy tick into a lower rate.
		if lag := time.Since(next); lag > 0 {
			e.obs.ObserveStartLag(uint64(lag / time.Microsecond))
		}
		e.tick()

		next = next.Add(tickEvery)
		now := time.Now()
		if next.After(now) {
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			timer.Reset(next.Sub(now))
			select {
			case <-ctx.Done():
			case <-timer.C:
			}
		} else if lag := now.Sub(next); lag > time.Second {
			e.obs.Add(obs.CounterCatchupTicks, uint64(lag/tickEvery))
			e.obs.Add(obs.CounterResyncs, 1)
			next = now
		}
	}
	<-errCh
	return nil
}

// ---------------------------------------------------------------- net.Handler

// Join assigns an odd player id and a deterministic spawn. It never touches
// the world: the add command is applied by the tick goroutine before that
// tick's movement, so the world stays single-threaded.
func (e *Engine) Join(session uint32, name string) (id uint32, tick uint32, x, y float32) {
	id = e.nextID.Add(2) - 2
	x, y = spawnFor(e.cfg.Seed, id)
	name = cleanName(name, id)

	e.joinMu.Lock()
	e.joins = append(e.joins, joinReq{session: session, name: name, id: id, x: x, y: y})
	e.joinMu.Unlock()
	return id, e.tickNow.Load(), x, y
}

// Input queues a client frame for the next tick. A full queue drops the frame
// rather than blocking a socket reader.
func (e *Engine) Input(session uint32, msg proto.Client) {
	select {
	case e.inputs <- inputReq{session: session, msg: msg}:
	default:
		e.obs.Add(obs.CounterInputDrops, 1)
	}
}

// ExtInput queues one extension frame on the extension lane. Only GAME_HELLO
// and SCAN are game actions; every other extension opcode is ignored. A SCAN
// must carry exactly four payload bytes.
func (e *Engine) ExtInput(session uint32, op uint8, payload []byte) {
	if op != extHello && op != extScanReq {
		return
	}
	in := inputReq{session: session, ext: true, op: op}
	if op == extScanReq {
		if len(payload) != 4 {
			return
		}
		in.n = 4
		copy(in.payload[:], payload)
	}
	select {
	case e.exts <- in:
	default:
		e.obs.Add(obs.CounterInputDrops, 1)
	}
}

// Left queues a player removal for the next tick. Session close runs on a
// socket reader, so the slice swap keeps this non-blocking while making the
// removal lossless.
func (e *Engine) Left(id uint32) {
	e.leftMu.Lock()
	e.lefts = append(e.lefts, id)
	e.leftMu.Unlock()
}

// ---------------------------------------------------------------------- tick

func (e *Engine) tick() {
	e.obs.BeginTick(time.Now())
	e.obs.SetGauge(obs.GaugeInputQueueHighWater, int64(len(e.inputs)+len(e.exts)))
	e.drainJoins()
	e.drainInputs()
	e.drainLefts()

	e.obs.Mark(obs.PhaseMovement)
	tick := e.world.Step()
	e.tickNow.Store(e.world.Tick())

	e.obs.Mark(obs.PhaseSnapshot)
	e.buildSnapshot()

	e.obs.Mark(obs.PhaseHotspot)
	hx, hy, period := e.world.Hotspot()
	moved := e.world.HotspotMoved()
	if moved && period > 0 {
		e.obs.MarkHotspotJump(period, tick, hx, hy)
	}

	// The species simulation and the beacon always run, so the world keeps
	// moving with no game session. Extension frames still go only to game
	// viewers; a session that opts in later receives the current state.
	e.obs.Mark(obs.PhaseSpecies)
	e.stepSpecies(tick, hx, hy)
	sendBeacon, beaconFlags := e.beaconUpdate(tick)

	e.obs.Mark(obs.PhaseSend)
	e.srv.BeginTick(tick)
	e.sendAll(tick, moved, hx, hy, sendBeacon, beaconFlags)
	e.obs.Mark(obs.PhaseSendPack)
	e.srv.EndTick()
	e.obs.SetGauge(obs.GaugePlayers, int64(len(e.viewers)))
	e.obs.SetGauge(obs.GaugeGameSessions, int64(e.gameSessions))
	e.obs.EndTick()
	// Contact is a transient alert. Drop it after a delivered contact event, or
	// when no game viewer is connected, so a session that joins later does not
	// receive an alert for something it never saw. The stage stays permanent.
	if beaconFlags&1 != 0 || e.gameSessions == 0 {
		e.contact = false
	}
}

func (e *Engine) drainJoins() {
	e.joinMu.Lock()
	joins := e.joins
	e.joins = nil
	e.joinMu.Unlock()

	for _, j := range joins {
		if _, exists := e.viewers[j.session]; exists {
			continue
		}
		if !e.world.Add(j.id, j.name, j.x, j.y) {
			continue
		}
		v := &viewer{
			session:     j.session,
			sess:        e.srv.Session(j.session),
			playerID:    j.id,
			name:        j.name,
			slot:        len(e.viewerList),
			needHotspot: true,
			fresh:       true,
		}
		e.viewers[j.session] = v
		e.byPlayer[j.id] = v
		e.viewerList = append(e.viewerList, v)
	}
}

func (e *Engine) drainInputs() {
	for {
		select {
		case in := <-e.inputs:
			e.applyInput(in)
		default:
			e.drainExtInputs()
			return
		}
	}
}

// drainExtInputs handles the extension lane after core input, so MOVE and USE
// are applied first even when a client floods SCAN.
func (e *Engine) drainExtInputs() {
	for {
		select {
		case in := <-e.exts:
			e.applyInput(in)
		default:
			return
		}
	}
}

func (e *Engine) applyInput(in inputReq) {
	v := e.viewers[in.session]
	if v == nil {
		return
	}
	if in.ext {
		e.applyExt(v, in)
		return
	}
	switch in.msg.Kind {
	case proto.KindMove:
		e.world.Move(v.playerID, in.msg.Seq, in.msg.DX, in.msg.DY)
		e.obs.Add(obs.CounterMoves, 1)
	case proto.KindUse:
		// Core USE is unchanged: it rolls the core outcome and answers with
		// RESULT or REJECT 15. It never scans and never touches the game.
		outcome, balance, ok := e.world.Use(v.playerID, in.msg.Seq)
		if !ok {
			e.obs.Add(obs.CounterUsesRejected, 1)
			e.sendReliable(v.sess, proto.AppendReject(nil, proto.CUse, sim.ReasonUseCooldown))
			return
		}
		e.obs.Add(obs.CounterUses, 1)
		e.sendReliable(v.sess, proto.AppendResult(nil, in.msg.Seq, uint16(outcome), balance))
	case proto.KindLayer:
		reason, ok := e.world.SetLayer(v.playerID, in.msg.Seq, in.msg.Layer)
		if !ok {
			e.sendReliable(v.sess, proto.AppendReject(nil, proto.CLayer, reason))
		}
	}
}

// applyExt applies one extension action on the tick goroutine.
func (e *Engine) applyExt(v *viewer, in inputReq) {
	switch in.op {
	case extHello:
		e.gameHello(v)
	case extScanReq:
		e.applyScan(v, in.payload[:in.n])
	}
}

// gameHello marks v as a game session. It is idempotent: a repeated hello
// counts once toward gameSessions and re-arms the full state for the next send.
func (e *Engine) gameHello(v *viewer) {
	e.obs.Add(obs.CounterGameHellos, 1)
	if !v.game {
		v.game = true
		e.gameSessions++
		e.obs.SetGauge(obs.GaugeGameSessions, int64(e.gameSessions))
	}
	v.needGameAck = true
	v.needFirst = true
	v.needBeacon = true
	v.codexDirty = true
	v.fresh = true
}

// applyScan handles one 0xA3 SCAN. Only game sessions scan, at most once per
// 20 ticks. An accepted scan always produces a reliable 0xA2 card, including
// the no-target case.
func (e *Engine) applyScan(v *viewer, payload []byte) {
	if !v.game || len(payload) != 4 {
		return
	}
	seq := binary.LittleEndian.Uint32(payload)
	if seq == 0 {
		return
	}
	e.obs.Add(obs.CounterScans, 1)
	now := e.tickNow.Load()
	if now < v.scanReadyTick {
		return
	}
	v.scanReadyTick = now + scanCooldownTicks
	if card := e.scanSpecies(v, seq); len(card) > 0 {
		e.sendReliable(v.sess, card)
	}
}

func (e *Engine) drainLefts() {
	e.leftMu.Lock()
	lefts := e.lefts
	e.lefts = nil
	e.leftMu.Unlock()

	for _, id := range lefts {
		v := e.byPlayer[id]
		if v == nil {
			continue
		}
		if v.game && e.gameSessions > 0 {
			e.gameSessions--
			e.obs.SetGauge(obs.GaugeGameSessions, int64(e.gameSessions))
		}
		delete(e.byPlayer, id)
		delete(e.viewers, v.session)
		e.dropViewer(v)
		e.world.Leave(id)

	}
	// The next sendView sweep notices the missing id and emits LEAVE with the
	// tick being built.
	e.maybeCompactViewers()
}

// dropViewer tombstones v's slot. Iteration order of the survivors is
// unchanged, so stopped players never reshuffle anyone else's send position.
func (e *Engine) dropViewer(v *viewer) {
	if v.slot < 0 || v.slot >= len(e.viewerList) || e.viewerList[v.slot] != v {
		return
	}
	e.viewerList[v.slot] = nil
	v.slot = -1
}

// maybeCompactViewers filters tombstones once they pass a quarter of the list.
// The filter preserves relative order and runs on the tick goroutine.
func (e *Engine) maybeCompactViewers() {
	live := len(e.viewers)
	if live < 256 || len(e.viewerList)*3 <= live*4 {
		return
	}
	old := e.viewerList
	keep := old[:0]
	for _, v := range old {
		if v == nil {
			continue
		}
		v.slot = len(keep)
		keep = append(keep, v)
	}
	for i := len(keep); i < len(old); i++ {
		old[i] = nil
	}
	e.viewerList = keep
}

// --------------------------------------------------------------- snapshots

// buildSnapshot copies live players into raw in world slot order, then
// stable-counting-sorts them physically into e.snap by 25-unit cell and phase
// so each AOI cell range is one contiguous slice. Stability preserves the
// exact within-cell record order.
func (e *Engine) buildSnapshot() {
	n := e.world.Len()
	chunks := (n + statePerMsg - 1) / statePerMsg
	if chunks < 1 {
		chunks = 1
	}
	need := chunks * (9 + statePerMsg*proto.StateRecord)
	need += len(e.creatures)*speciesRecord + (len(e.creatures)/speciesPerFrame+1)*9 + 128
	if need > e.unrelCapNeed {
		e.unrelCapNeed = need
	}
	if cap(e.raw) < n {
		e.raw = make([]snapPlayer, n)
	} else {
		e.raw = e.raw[:n]
	}
	if cap(e.rawCell) < n {
		e.rawCell = make([]int32, n)
	} else {
		e.rawCell = e.rawCell[:n]
	}
	if cap(e.snap) < n {
		e.snap = make([]snapPlayer, n)
	} else {
		e.snap = e.snap[:n]
	}
	if cap(e.farSnap) < n {
		e.farSnap = make([]snapPlayer, n)
	} else {
		e.farSnap = e.farSnap[:n]
	}
	i := 0
	e.selfGen++
	if e.selfGen == 0 {
		clear(e.self)
		e.selfGen = 1
	}
	e.world.ForEachSlot(func(slot int, p sim.Player) {
		if slot >= e.slotHigh {
			e.slotHigh = slot + 1
		}
		if slot >= len(e.names) {
			newLen := slot + 1
			if newLen <= cap(e.names) {
				e.names = e.names[:newLen]
			} else {
				newCap := max(newLen, cap(e.names)*2)
				names := make([]string, newLen, newCap)
				copy(names, e.names)
				e.names = names
			}
		}
		e.names[slot] = p.Name
		if id := int(p.ID); id >= len(e.self) {
			newLen := id + 1
			if newLen <= cap(e.self) {
				e.self = e.self[:newLen]
			} else {
				newCap := max(newLen, cap(e.self)*2)
				self := make([]selfState, newLen, newCap)
				copy(self, e.self)
				e.self = self
			}
		}
		self := &e.self[p.ID]
		*self = selfState{
			gen:     e.selfGen,
			moveSeq: p.MoveSeq,
			x:       p.X,
			y:       p.Y,
			flags:   p.Flags,
			layer:   p.Layer,
		}
		s := &e.raw[i]
		s.id = p.ID
		s.slot = int32(slot)
		s.x = p.X
		s.y = p.Y
		s.moving = p.DirX != 0 || p.DirY != 0
		binary.LittleEndian.PutUint32(s.rec[0:], p.ID)
		binary.LittleEndian.PutUint32(s.rec[4:], math.Float32bits(p.X))
		binary.LittleEndian.PutUint32(s.rec[8:], math.Float32bits(p.Y))
		s.rec[12] = 0
		e.rawCell[i] = int32(cellCoord(p.Y)*gridSide + cellCoord(p.X))
		i++
	})

	if cap(e.cellStarts) < gridCells+1 {
		e.cellStarts = make([]uint64, gridCells+1)
	} else {
		e.cellStarts = e.cellStarts[:gridCells+1]
	}
	if cap(e.cellCursors) < gridCells {
		e.cellCursors = make([]uint64, gridCells)
	} else {
		e.cellCursors = e.cellCursors[:gridCells]
	}
	// farStarts is phase-major with one sentinel per phase, so the due phase
	// slice is contiguous and its 16-bit offsets fit 65535 players.
	farLen := phases * (gridCells + 1)
	if cap(e.farStarts) < farLen {
		e.farStarts = make([]uint16, farLen)
	} else {
		e.farStarts = e.farStarts[:farLen]
	}
	if cap(e.farCursors) < farLen {
		e.farCursors = make([]uint16, farLen)
	} else {
		e.farCursors = e.farCursors[:farLen]
	}
	// cellCursors accumulates this tick's per-cell phase counts. Only the
	// entries left nonzero by the previous tick (plus previous far cursors)
	// need resetting before counting.
	for _, cell := range e.touchedCells {
		e.cellCursors[cell] = 0
	}
	for _, at := range e.touchedFar {
		e.farCursors[at] = 0
	}
	// Size the touched lists to the player count once so steady-state builds
	// never append past capacity while players move across cells.
	if cap(e.touchedCells) < n {
		e.touchedCells = make([]int32, 0, n)
	} else {
		e.touchedCells = e.touchedCells[:0]
	}
	if cap(e.touchedFar) < n {
		e.touchedFar = make([]int32, 0, n)
	} else {
		e.touchedFar = e.touchedFar[:0]
	}
	var phaseCounts [phases]uint32
	for i := range e.raw {
		s := &e.raw[i]
		cell := int(e.rawCell[i])
		phase := phaseOf(s.id)
		if e.cellCursors[cell] == 0 {
			e.touchedCells = append(e.touchedCells, int32(cell))
		}
		e.cellCursors[cell] += uint64(1) << uint(16*phase)
		phaseCounts[phase]++
	}
	// One cell pass writes each phase's absolute farSnap starts and the packed
	// snap starts from the counts in cellCursors. Phase sections are
	// contiguous, so each phase's last start is also the start of the next
	// row's first cell and a single sentinel closes the section.
	farStride := gridCells + 1
	var farTotal uint32
	for phase := 0; phase < phases; phase++ {
		farTotal += phaseCounts[phase]
		e.farStarts[phase*farStride+gridCells] = uint16(farTotal)
	}
	f0 := uint32(0)
	f1 := f0 + phaseCounts[0]
	f2 := f1 + phaseCounts[1]
	f3 := f2 + phaseCounts[2]
	var total uint32
	for cell := 0; cell < gridCells; cell++ {
		c := e.cellCursors[cell]
		e.farStarts[cell] = uint16(f0)
		e.farStarts[farStride+cell] = uint16(f1)
		e.farStarts[2*farStride+cell] = uint16(f2)
		e.farStarts[3*farStride+cell] = uint16(f3)
		f0 += uint32(c & 0xffff)
		f1 += uint32((c >> 16) & 0xffff)
		f2 += uint32((c >> 32) & 0xffff)
		f3 += uint32(c >> 48)
		s0 := total
		s1 := s0 + uint32(c&0xffff)
		s2 := s1 + uint32((c>>16)&0xffff)
		s3 := s2 + uint32((c>>32)&0xffff)
		total = s3 + uint32(c>>48)
		e.cellStarts[cell] = uint64(s0) | uint64(s1)<<16 | uint64(s2)<<32 | uint64(s3)<<48
	}
	e.cellStarts[gridCells] = uint64(total) | uint64(total)<<16 | uint64(total)<<32 | uint64(total)<<48
	// Reuse cellCursors as per-cell relative placement cursors; only touched
	// cells need zeroing because every other entry is already zero.
	for _, cell := range e.touchedCells {
		e.cellCursors[cell] = 0
	}
	for i := range e.raw {
		s := &e.raw[i]
		cell := int(e.rawCell[i])
		shift := uint(16 * phaseOf(s.id))
		start := (e.cellStarts[cell] >> shift) & 0xffff
		rel := (e.cellCursors[cell] >> shift) & 0xffff
		e.snap[start+rel] = *s
		e.cellCursors[cell] += uint64(1) << shift
	}
	// farCursors holds relative offsets from farStarts; touchedFar records
	// each entry left nonzero so the next build resets only those.
	for i := range e.raw {
		s := &e.raw[i]
		at := int(phaseOf(s.id))*farStride + int(e.rawCell[i])
		rel := e.farCursors[at]
		if rel == 0 {
			e.touchedFar = append(e.touchedFar, int32(at))
		}
		e.farSnap[int(e.farStarts[at])+int(rel)] = *s
		e.farCursors[at] = rel + 1
	}
}

// sendAll shards the viewers across the send workers and builds every
// snapshot in parallel. Workers touch disjoint viewers and per-session
// transport queues, so there is no shared mutable state besides atomics.
// Viewer order comes from the stable list and the worker is a function of the
// immutable session id, so a session keeps the same worker and position across
// ticks.
func (e *Engine) sendAll(tick uint32, hotspotMoved bool, hx, hy float32, sendBeacon bool, beaconFlags uint8) {
	if e.workers == 0 {
		e.initSendWorkers()
	}
	if len(e.workerFns) != e.workers {
		e.buildWorkerFns()
	}
	if e.frameSrv == nil {
		if ft, ok := e.srv.(frameTransport); ok {
			e.frameSrv = ft
		}
	}
	// Allocate one FrameRun per worker here, on the tick goroutine, so workers
	// never race to create them during the parallel send phase.
	if e.frameSrv != nil {
		for _, sc := range e.scratch {
			if sc.run == nil {
				sc.run = e.frameSrv.NewFrameRun()
			}
		}
	}
	// Encode this tick's live first-discovery broadcast once; each game
	// viewer's worker appends the same immutable bytes. The snapshot stays in
	// firstFinder for later GAME_HELLO joins.
	e.sendFirst = e.sendFirst[:0]
	if len(e.firstEvents) > 0 {
		e.sendFirst = appendFirst(e.sendFirst, e.firstEvents)
		e.firstEvents = e.firstEvents[:0]
	}
	if e.workers <= 1 || len(e.viewers) < 2 {
		sc := e.scratch[0]
		for _, v := range e.viewerList {
			if v == nil {
				continue
			}
			e.sendView(v, sc, tick, hotspotMoved, hx, hy, sendBeacon, beaconFlags)
		}
		e.flushScratchCounters(sc)
		return
	}
	for i := range e.shards {
		e.shards[i] = e.shards[i][:0]
	}
	for _, v := range e.viewerList {
		if v == nil {
			continue
		}
		w := int(v.session % uint32(e.workers))
		e.shards[w] = append(e.shards[w], v)
	}
	e.sendTick = tick
	e.sendHotspotMoved = hotspotMoved
	e.sendHx = hx
	e.sendHy = hy
	e.sendBeacon = sendBeacon
	e.sendBeaconFlags = beaconFlags
	for w, vs := range e.shards {
		if len(vs) == 0 {
			continue
		}
		e.sendWG.Add(1)
		go e.workerFns[w]()
	}
	e.sendWG.Wait()
}

// flushScratchCounters publishes one worker's telemetry totals with one atomic
// add per metric instead of one per record. It runs after the worker's last
// viewer.
func (e *Engine) flushScratchCounters(sc *viewScratch) {
	if sc.infoFrames > 0 {
		e.obs.Add(obs.CounterInfoFrames, sc.infoFrames)
		sc.infoFrames = 0
	}
	if sc.leaveFrames > 0 {
		e.obs.Add(obs.CounterLeaveFrames, sc.leaveFrames)
		sc.leaveFrames = 0
	}
	if sc.stateRecords > 0 {
		e.obs.Add(obs.CounterStateRecords, sc.stateRecords)
		sc.stateRecords = 0
	}
	if sc.stateFrames > 0 {
		e.obs.Add(obs.CounterStateFrames, sc.stateFrames)
		sc.stateFrames = 0
	}
	if sc.speciesRecords > 0 {
		e.obs.Add(obs.CounterSpeciesRecords, sc.speciesRecords)
		sc.speciesRecords = 0
	}
	if sc.speciesFrames > 0 {
		e.obs.Add(obs.CounterSpeciesFrames, sc.speciesFrames)
		sc.speciesFrames = 0
	}
	if sc.gameAcks > 0 {
		e.obs.Add(obs.CounterGameAcks, sc.gameAcks)
		sc.gameAcks = 0
	}
	if sc.beaconFrames > 0 {
		e.obs.Add(obs.CounterBeaconFrames, sc.beaconFrames)
		sc.beaconFrames = 0
	}
	if sc.codexFrames > 0 {
		e.obs.Add(obs.CounterCodexFrames, sc.codexFrames)
		sc.codexFrames = 0
	}
	if sc.hotspotFrames > 0 {
		e.obs.Add(obs.CounterHotspotFrames, sc.hotspotFrames)
		sc.hotspotFrames = 0
	}
	if sc.hotspotBytes > 0 {
		e.obs.Add(obs.CounterHotspotBytes, sc.hotspotBytes)
		sc.hotspotBytes = 0
	}
	if sc.infoBytes > 0 {
		e.obs.Add(obs.CounterInfoBytes, sc.infoBytes)
		sc.infoBytes = 0
	}
	if sc.leaveBytes > 0 {
		e.obs.Add(obs.CounterLeaveBytes, sc.leaveBytes)
		sc.leaveBytes = 0
	}
}

// takeFar removes and returns the far entry for slot/id. The caller knows the
// phase, so this only scans the one affected bucket; it runs on slot reuse or
// a near/far transition, never on the steady-state per-tick path.
func (v *viewer) takeFar(slot int32, id uint32) (visEntry, bool) {
	b := v.far[phaseOf(id)]
	for i := range b {
		if b[i].slotIndex() == slot && b[i].id == id {
			e := b[i]
			last := len(b) - 1
			b[i] = b[last]
			v.far[phaseOf(id)] = b[:last]
			v.clearFarBit(slot)
			return e, true
		}
	}
	return visEntry{}, false
}

// takeFarOther removes a far entry for slot from any non-due bucket. Only the
// due bucket is stamped each tick, so a new-visibility path resolves a stale
// non-due entry (slot reuse) or a same-id near transition here.
func (v *viewer) takeFarOther(slot int32, due int) (visEntry, bool) {
	for p := range v.far {
		if p == due {
			continue
		}
		b := v.far[p]
		for i := range b {
			if b[i].slotIndex() == slot {
				e := b[i]
				last := len(b) - 1
				b[i] = b[last]
				v.far[p] = b[:last]
				v.clearFarBit(slot)
				return e, true
			}
		}
	}
	return visEntry{}, false
}

func (v *viewer) farBit(slot int32) bool {
	return v.farBits[slot>>6]&(1<<(uint(slot)&63)) != 0
}

func (v *viewer) setFarBit(slot int32) {
	v.farBits[slot>>6] |= 1 << (uint(slot) & 63)
}

func (v *viewer) clearFarBit(slot int32) {
	v.farBits[slot>>6] &^= 1 << (uint(slot) & 63)
}

// allocOrd reserves n consecutive order keys above every existing far entry.
// The first key handed out is the highest, so callers assign keys in reverse
// or in scan order as needed. On uint32 exhaustion it renumbers all far
// entries in their current order and retries; that path is rare and keeps
// steady-state allocation at zero.
func (v *viewer) allocOrd(sc *viewScratch, n int) uint32 {
	if n == 0 {
		return v.ord
	}
	if uint64(v.ord)+uint64(n) > uint64(math.MaxUint32) {
		v.renormalizeFar(sc)
	}
	base := v.ord
	v.ord += uint32(n)
	return base
}

func (v *viewer) renormalizeFar(sc *viewScratch) {
	all := sc.renorm[:0]
	for p := range v.far {
		all = append(all, v.far[p]...)
		v.far[p] = v.far[p][:0]
	}
	slices.SortFunc(all, func(a, b visEntry) int {
		switch {
		case a.ord > b.ord:
			return -1
		case a.ord < b.ord:
			return 1
		default:
			return 0
		}
	})
	m := len(all)
	for i := range all {
		all[i].ord = uint32(m - 1 - i)
		p := int(phaseOf(all[i].id))
		v.far[p] = append(v.far[p], all[i])
	}
	sc.renorm = all[:0]
	v.ord = uint32(m)
}

// sendView builds one viewer's frames for tick. Reliable frames (INFO, LEAVE,
// HOTSPOT) are queued first, then unreliable STATE chunks and TICK_END; the
// transport packs reliable frames before unreliable ones in each snapshot.
// sc is owned by the calling worker for the whole send phase.
func (e *Engine) sendView(v *viewer, sc *viewScratch, tick uint32, hotspotMoved bool, hx, hy float32, sendBeacon bool, beaconFlags uint8) {
	if int(v.playerID) >= len(e.self) {
		return
	}
	self := &e.self[v.playerID]
	if self.gen != e.selfGen {
		return
	}

	sc.relBuf = sc.relBuf[:0]
	sc.leaveIDs = sc.leaveIDs[:0]
	sc.chunkN = 0
	if sc.run != nil {
		// Frame mode writes directly into pooled FrameRun chunks; unrelBuf is
		// not used and must not grow.
		sc.run.Reset()
	} else {
		sc.unrelBuf = sc.unrelBuf[:0]
		if cap(sc.unrelBuf) < e.unrelCapNeed {
			sc.unrelBuf = make([]byte, 0, e.unrelCapNeed)
		}
	}
	sc.startChunk()

	if v.game && v.needGameAck {
		sc.relBuf = appendGameAck(sc.relBuf, 1)
		v.needGameAck = false
		sc.gameAcks++
	}
	if v.needHotspot || hotspotMoved {
		before := len(sc.relBuf)
		sc.relBuf = proto.AppendHotspot(sc.relBuf, tick, hx, hy, sim.HotspotRadius)
		sc.hotspotFrames++
		sc.hotspotBytes += uint64(len(sc.relBuf) - before)
		v.needHotspot = false
	}

	// Extension state travels on the reliable lane, before any INFO/LEAVE for
	// this tick, and only to game viewers. The first game send always carries
	// the beacon and codex.
	if v.game {
		if sendBeacon || v.needBeacon {
			sc.extBuf = appendBeacon(sc.extBuf[:0], e.beacon, e.stage, beaconFlags)
			sc.relBuf = append(sc.relBuf, sc.extBuf...)
			v.needBeacon = false
			sc.beaconFrames++
		}
		if v.codexDirty {
			sc.extBuf = appendCodex(sc.extBuf[:0], &v.scan)
			sc.relBuf = append(sc.relBuf, sc.extBuf...)
			v.codexDirty = false
			sc.codexFrames++
		}
		if v.needFirst {
			sc.extBuf = appendFirstSnapshot(sc.extBuf[:0], &e.firstFinder)
			sc.relBuf = append(sc.relBuf, sc.extBuf...)
			v.needFirst = false
		}
		if len(e.sendFirst) > 0 {
			sc.relBuf = append(sc.relBuf, e.sendFirst...)
		}
	}

	// Each viewer gets its own stamp generation in the worker's scratch array.
	// The old generation marks ids visible on the previous pass, the new one
	// marks ids seen on this pass, so a slot never leaks visibility to another
	// viewer or to a reused world slot.
	if len(sc.stamp) < e.slotHigh {
		if cap(sc.stamp) < e.slotHigh {
			sc.stamp = make([]uint32, e.slotHigh)
		} else {
			old := len(sc.stamp)
			sc.stamp = sc.stamp[:e.slotHigh]
			clear(sc.stamp[old:])
		}
	}
	// Pack the stamp into 32 bits to keep the per-worker table small: 24 bits
	// of id, 7 bits of generation and the top bit for the old near flag. The
	// generation steps by two per viewer (previous and current pass), so it
	// wraps after 64 viewers; the clear is cheap at 4 bytes per slot.
	const (
		stampNear    = uint32(1) << 31
		stampGenMask = uint32(0x7f) << 24
	)
	sc.gen += 2
	if sc.gen >= 1<<7 {
		clear(sc.stamp)
		sc.gen = 2
	}
	was := sc.gen << 24
	wasNear := was | stampNear
	keptBase := (sc.gen + 1) << 24
	due := int(-tick & (phases - 1))
	words := (e.slotHigh + 63) >> 6
	if len(v.farBits) < words {
		n := len(v.farBits) * 2
		if n < words {
			n = words
		}
		if n < 4 {
			n = 4
		}
		bits := make([]uint64, n)
		copy(bits, v.farBits)
		v.farBits = bits
	}
	for i := range v.near {
		old := v.near[i]
		sc.stamp[old.slotIndex()] = wasNear | old.id
	}
	// Only the due far bucket is scanned by the far pass this tick, so only it
	// needs old-generation stamps. Non-due buckets are resolved by the farBits
	// membership test plus one bucket lookup on the rare transition path,
	// instead of stamping every far entry on every tick.
	for i := range v.far[due] {
		old := v.far[due][i]
		sc.stamp[old.slotIndex()] = was | old.id
	}
	sc.nearNew = sc.nearNew[:0]
	sc.farNew = sc.farNew[:0]
	sc.carries = sc.carries[:0]
	sc.farLeaves = sc.farLeaves[:0]

	vx, vy := self.x, self.y
	near2 := near * near
	keep2 := aoiKeep * aoiKeep

	// Near pass: every id within near is scanned every tick, all phases at
	// once because each cell's phase ranges are contiguous.
	gy0, gy1 := cellCoord(vy-near), cellCoord(vy+near)
	for gy := gy0; gy <= gy1; gy++ {
		top := float32(gy) * cellSize
		bot := top + cellSize
		var dy float32
		if vy < top {
			dy = top - vy
		} else if vy > bot {
			dy = vy - bot
		}
		if dy > near {
			continue
		}
		w := float32(math.Sqrt(float64(near2-dy*dy))) + 0.01
		x0 := cellCoord(maxf(0, vx-w))
		x1 := cellCoord(maxf(0, vx+w))
		row := gy * gridSide
		a := uint16(e.cellStarts[row+x0])
		b := uint16(e.cellStarts[row+x1+1])
		for k := a; k < b; k++ {
			sp := &e.snap[k]
			if sp.id == v.playerID {
				continue
			}
			dx := sp.x - vx
			dy2 := sp.y - vy
			d2 := dx*dx + dy2*dy2
			if d2 > near2 {
				continue
			}
			id := sp.id
			slot := sp.slot
			prev := sc.stamp[slot]
			switch {
			case prev == wasNear|id:
				// Already visible in near: the common case.
			case prev == was|id:
				// Far entry moved into near; remove it from its bucket.
				v.takeFar(slot, id)
			default:
				if prev&stampGenMask == was && prev&stampNear == 0 {
					// Slot reused over a due-bucket far entry this pass.
					oldID := prev &^ (stampNear | stampGenMask)
					if oe, ok := v.takeFar(slot, oldID); ok {
						sc.farLeaves = append(sc.farLeaves, farLeave{id: oldID, ord: oe.ord})
					}
				}
				known := false
				if v.farBit(slot) {
					if _, ok := v.takeFar(slot, id); ok {
						// Far entry in a non-due bucket moved into near.
						known = true
					} else if oe, ok := v.takeFarOther(slot, due); ok {
						// Slot reused over a non-due far entry.
						if oe.id == id {
							known = true
						} else {
							sc.farLeaves = append(sc.farLeaves, farLeave{id: oe.id, ord: oe.ord})
						}
					}
				}
				if !known {
					before := len(sc.relBuf)
					sc.relBuf = proto.AppendInfo(sc.relBuf, id, e.names[slot])
					sc.infoFrames++
					sc.infoBytes += uint64(len(sc.relBuf) - before)
				}
			}
			sc.stamp[slot] = keptBase | id
			sc.nearNew = append(sc.nearNew, makeVisEntry(slot, id, true))
			if sc.chunkN == statePerMsg {
				sc.rollChunk(tick)
			}
			sc.writeRecord(&sp.rec)
		}
	}

	// Far pass: one record bucket per tick, so every far id is recorded once
	// per farEvery ticks. Cells are 25 units wide, so the near pass above owns
	// everything within near and this pass skips it. farSnap lays the due phase
	// out row-major and column-contiguous, so all due-phase players inside the
	// row's horizontal extent are one contiguous scan. The self check is owned
	// by d2 <= near2 below since self distance is zero.
	farScanBase := due * (gridCells + 1)
	gy0, gy1 = cellCoord(vy-aoiKeep), cellCoord(vy+aoiKeep)
	for gy := gy0; gy <= gy1; gy++ {
		top := float32(gy) * cellSize
		bot := top + cellSize
		var dy float32
		if vy < top {
			dy = top - vy
		} else if vy > bot {
			dy = vy - bot
		}
		if dy > aoiKeep {
			continue
		}
		w := float32(math.Sqrt(float64(keep2-dy*dy))) + 0.01
		x0 := cellCoord(maxf(0, vx-w))
		x1 := cellCoord(maxf(0, vx+w))
		row := gy * gridSide
		start := int(e.farStarts[farScanBase+row+x0])
		end := int(e.farStarts[farScanBase+row+x1+1])
		for k := start; k < end; k++ {
			sp := &e.farSnap[k]
			dx := sp.x - vx
			dy2 := sp.y - vy
			d2 := dx*dx + dy2*dy2
			if d2 <= near2 || d2 > keep2 {
				continue
			}
			id := sp.id
			slot := sp.slot
			prev := sc.stamp[slot]
			if prev&^stampNear != was|id {
				if d2 > aoi*aoi {
					continue
				}

				if prev&stampGenMask == was && prev&stampNear == 0 {
					oldID := prev &^ (stampNear | stampGenMask)
					if oe, ok := v.takeFar(slot, oldID); ok {
						sc.farLeaves = append(sc.farLeaves, farLeave{id: oldID, ord: oe.ord})
					}
				}
				known := false
				if v.farBit(slot) {
					if oe, ok := v.takeFarOther(slot, due); ok {
						if oe.id == id {
							known = true
						} else {
							sc.farLeaves = append(sc.farLeaves, farLeave{id: oe.id, ord: oe.ord})
						}
					}
				}
				if !known {
					before := len(sc.relBuf)
					sc.relBuf = proto.AppendInfo(sc.relBuf, id, e.names[slot])
					sc.infoFrames++
					sc.infoBytes += uint64(len(sc.relBuf) - before)
				}
				// New to far: slots refreshed from the old due bucket already
				// carry their farBits mark; only new, reused or near-to-far
				// entries need to set it.
				v.setFarBit(slot)
			} else if prev&stampNear != 0 {
				// Near entry moved out to far: near entries carry no farBits
				// mark, so set it for the farNew rebuild.
				v.setFarBit(slot)
			}
			sc.stamp[slot] = keptBase | id
			sc.farNew = append(sc.farNew, makeVisEntry(slot, id, false))
			if sc.chunkN == statePerMsg {
				sc.rollChunk(tick)
			}
			sc.writeRecord(&sp.rec)
		}
	}
	e.flushChunk(sc, tick)

	// Old due bucket: every entry of this phase was in the far scan. Anything
	// not kept by this tick's stamp is a due-phase departure (or slot reuse
	// whose removal already added it to farLeaves).
	for i := range v.far[due] {
		old := &v.far[due][i]
		if sc.stamp[old.slotIndex()] == keptBase|old.id {
			continue
		}
		v.clearFarBit(old.slotIndex())
		sc.farLeaves = append(sc.farLeaves, farLeave{id: old.id, ord: old.ord})
	}
	// Leave the due bucket empty until the rebuilt farNew bucket is installed,
	// so a rare ordinal renormalization below never sees discarded entries.
	v.far[due] = v.far[due][:0]

	// Near entries are swept every tick. Survivors that left near are carried
	// into their far phase bucket; departures keep their near-slice order.
	for i := range v.near {
		old := v.near[i]
		st := sc.stamp[old.slotIndex()]
		if st == keptBase|old.id {
			continue
		}
		if st != wasNear|old.id {
			sc.leaveIDs = append(sc.leaveIDs, old.id)
			continue
		}
		if phaseOf(old.id) == due {
			sc.leaveIDs = append(sc.leaveIDs, old.id)
			continue
		}
		if int(old.id) >= len(e.self) || e.self[old.id].gen != e.selfGen {
			sc.leaveIDs = append(sc.leaveIDs, old.id)
			continue
		}
		old.clearNear()
		sc.carries = append(sc.carries, old)
	}
	v.near = append(v.near[:0], sc.nearNew...)

	// Assign order keys for this tick's far scan hits and carried near
	// entries. Far scan hits get the highest block (in scan order), then
	// carried near entries (in old near order), then all older entries keep
	// their existing keys.
	total := len(sc.carries) + len(sc.farNew)
	base := v.allocOrd(sc, total)
	carryBase := base
	for i := range sc.carries {
		c := &sc.carries[i]
		c.ord = carryBase + uint32(len(sc.carries)-1-i)
		p := int(phaseOf(c.id))
		v.far[p] = append(v.far[p], *c)
		v.setFarBit(c.slotIndex())
	}
	farBase := base + uint32(len(sc.carries))
	for i := range sc.farNew {
		f := &sc.farNew[i]
		f.ord = farBase + uint32(len(sc.farNew)-1-i)
	}
	v.far[due] = append(v.far[due][:0], sc.farNew...)

	// Far leaves collected from the due bucket and slot reuse are emitted in
	// the legacy v.vis order, which is descending ord.
	if len(sc.farLeaves) > 1 {
		slices.SortFunc(sc.farLeaves, func(a, b farLeave) int {
			switch {
			case a.ord > b.ord:
				return -1
			case a.ord < b.ord:
				return 1
			default:
				return 0
			}
		})
	}
	for _, l := range sc.farLeaves {
		sc.leaveIDs = append(sc.leaveIDs, l.id)
	}
	for off := 0; off < len(sc.leaveIDs); {
		n := min(len(sc.leaveIDs)-off, leavePerMsg)
		before := len(sc.relBuf)
		sc.relBuf = proto.AppendLeave(sc.relBuf, tick, sc.leaveIDs[off:off+n])
		sc.leaveFrames++
		sc.leaveBytes += uint64(len(sc.relBuf) - before)
		off += n
	}

	if v.game && (v.fresh || (tick+v.playerID)%speciesSnapEvery == 0) {
		e.appendSpecies(v, sc, tick)
	}
	v.fresh = false

	if sc.run != nil {
		b := sc.run.BeginFrame(21)
		frame := proto.AppendTickEnd(b[:0], tick, self.moveSeq, self.x, self.y, self.flags, self.layer)
		sc.run.CommitFrame(len(frame))
	} else {
		sc.unrelBuf = proto.AppendTickEnd(sc.unrelBuf, tick, self.moveSeq, self.x, self.y, self.flags, self.layer)
	}

	if sc.run != nil {
		e.frameSrv.SendTickFrames(v.sess, sc.relBuf, sc.run)
	} else {
		e.srv.SendTick(v.sess, sc.relBuf, sc.unrelBuf)
	}
}

// sendReliable forwards one reliable run outside a tick to the transport
// handle. The transport sends it as a standalone reliable message.
func (e *Engine) sendReliable(sess *net.Session, frames []byte) {
	e.srv.SendTick(sess, frames, nil)
}

// startChunk reserves one full STATE frame: a 9-byte header followed by
// statePerMsg record slots. In raw mode it reserves in unrelBuf; in frame mode
// it reserves the same 1374-byte frame in the current FrameRun chunk (the
// reservation length matches the full frame so BeginFrame's fit decision puts
// chunk boundaries at the same frames as the old byte stream). Records are
// written into recBuf without per-record growth checks; flushChunk truncates a
// partial final chunk or cancels an unused empty reservation and patches the
// header fields.
func (sc *viewScratch) startChunk() {
	if sc.run != nil {
		// stateFrameMax is the full frame (9-byte header + 105 records) so
		// chunk packing stays frame-boundary identical to the raw run.
		sc.chunkAt = 0
		sc.recBuf = sc.run.BeginFrame(stateFrameMax)
		sc.recBuf[2] = proto.SState
		sc.recPos = 9
		return
	}
	sc.chunkAt = len(sc.unrelBuf)
	const chunkBytes = statePerMsg * proto.StateRecord
	need := sc.chunkAt + 9 + chunkBytes
	if cap(sc.unrelBuf) < need {
		grow := make([]byte, sc.chunkAt, need*2)
		copy(grow, sc.unrelBuf[:sc.chunkAt])
		sc.unrelBuf = grow
	}
	sc.unrelBuf = sc.unrelBuf[:need]
	sc.unrelBuf[sc.chunkAt+2] = proto.SState
	sc.recPos = sc.chunkAt + 9
	sc.recBuf = sc.unrelBuf
}

// writeRecord copies one pre-encoded STATE record into the reserved chunk.
// It is small enough to inline so the near/far scans do not pay a call and
// register spill for every record.
func (sc *viewScratch) writeRecord(rec *[proto.StateRecord]byte) {
	copy(sc.recBuf[sc.recPos:sc.recPos+proto.StateRecord], rec[:])
	sc.recPos += proto.StateRecord
	sc.chunkN++
	sc.stateRecords++
}

// rollChunk closes a full chunk and reserves the next one. It runs once per
// statePerMsg records, keeping the call out of the per-record fast path. Full
// chunks always have the same length and record count, so only the tick field
// varies. In raw mode sendView pre-grows unrelBuf to unrelCapNeed, so the next
// chunk is already in capacity and no growth check is needed here. In frame
// mode the full frame is committed and the next reservation starts a chunk in
// the FrameRun exactly where the byte stream would split.
func (sc *viewScratch) rollChunk(tick uint32) {
	at := sc.chunkAt
	buf := sc.recBuf
	fullLen := uint16(9 + statePerMsg*proto.StateRecord - 2)
	head := uint64(fullLen) | uint64(proto.SState)<<16 | uint64(tick)<<24 | uint64(statePerMsg)<<56
	binary.LittleEndian.PutUint64(buf[at:], head)
	buf[at+8] = 0
	sc.chunkN = 0
	sc.stateFrames++

	if sc.run != nil {
		sc.run.CommitFrame(stateFrameMax)
		sc.startChunk()
		return
	}
	next := at + 9 + statePerMsg*proto.StateRecord
	need := next + 9 + statePerMsg*proto.StateRecord
	buf = buf[:need]
	buf[next+2] = proto.SState
	sc.unrelBuf = buf
	sc.recBuf = buf
	sc.chunkAt = next
	sc.recPos = next + 9
}

func (e *Engine) flushChunk(sc *viewScratch, tick uint32) {
	if sc.run != nil {
		if sc.chunkN == 0 {
			// An unused reservation was started at viewer start; drop it.
			sc.run.CancelFrame()
			return
		}
		end := sc.chunkAt + 9 + sc.chunkN*proto.StateRecord
		buf := sc.recBuf
		binary.LittleEndian.PutUint16(buf[sc.chunkAt:], uint16(end-sc.chunkAt-2))
		binary.LittleEndian.PutUint32(buf[sc.chunkAt+3:], tick)
		binary.LittleEndian.PutUint16(buf[sc.chunkAt+7:], uint16(sc.chunkN))
		sc.run.CommitFrame(end)
		sc.chunkN = 0
		sc.stateFrames++
		return
	}
	if sc.chunkN == 0 {
		// An unused chunk was reserved at viewer start; drop it.
		sc.unrelBuf = sc.unrelBuf[:sc.chunkAt]
		return
	}
	end := sc.chunkAt + 9 + sc.chunkN*proto.StateRecord
	if len(sc.unrelBuf) != end {
		sc.unrelBuf = sc.unrelBuf[:end]
	}
	binary.LittleEndian.PutUint16(sc.unrelBuf[sc.chunkAt:], uint16(end-sc.chunkAt-2))
	binary.LittleEndian.PutUint32(sc.unrelBuf[sc.chunkAt+3:], tick)
	binary.LittleEndian.PutUint16(sc.unrelBuf[sc.chunkAt+7:], uint16(sc.chunkN))
	sc.chunkN = 0
	sc.stateFrames++
}

// emitSpeciesFrame emits one 0xA1 species frame from speciesBuf. Raw mode
// appends to unrelBuf exactly as before; frame mode reserves the exact frame
// size (frame header 3 + tick 4 + count 1 + records) so FrameRun boundaries
// match the old byte stream.
func (sc *viewScratch) emitSpeciesFrame(tick uint32) {
	if sc.run != nil {
		size := 8 + len(sc.speciesBuf)
		buf := sc.run.BeginFrame(size)
		frame := appendSpeciesFrame(buf[:0], tick, sc.speciesBuf)
		sc.run.CommitFrame(len(frame))
		return
	}
	sc.unrelBuf = appendSpeciesFrame(sc.unrelBuf, tick, sc.speciesBuf)
}

// appendSpecies adds the creatures within 200 units of v to the unreliable
// run, up to 64 records per 0xA1 frame. It runs at 5 Hz per viewer.
func (e *Engine) appendSpecies(v *viewer, sc *viewScratch, tick uint32) {
	p, ok := e.world.Player(v.playerID)
	if !ok {
		return
	}
	sc.speciesBuf = sc.speciesBuf[:0]
	n := 0
	for i := range e.creatures {
		c := &e.creatures[i]
		dx := c.x - p.X
		dy := c.y - p.Y
		if dx*dx+dy*dy > speciesViewRange*speciesViewRange {
			continue
		}
		sc.speciesBuf = binary.LittleEndian.AppendUint16(sc.speciesBuf, c.id)
		sc.speciesBuf = append(sc.speciesBuf, c.kind, c.variant)
		sc.speciesBuf = proto.AppendF32(sc.speciesBuf, c.x)
		sc.speciesBuf = proto.AppendF32(sc.speciesBuf, c.y)
		sc.speciesBuf = append(sc.speciesBuf, c.state, c.face)
		sc.speciesRecords++
		n++
		if n == speciesPerFrame {
			sc.emitSpeciesFrame(tick)
			sc.speciesFrames++
			sc.speciesBuf = sc.speciesBuf[:0]
			n = 0
		}
	}
	if n > 0 {
		sc.emitSpeciesFrame(tick)
		sc.speciesFrames++
	}
}

// ------------------------------------------------------------------- helpers

func cellCoord(v float32) int {
	c := int(v / cellSize)
	if c < 0 {
		return 0
	}
	if c >= gridSide {
		return gridSide - 1
	}
	return c
}

func cellIndex(x, y float32) int {
	return cellCoord(y)*gridSide + cellCoord(x)
}

// phaseOf buckets an id by its join ordinal. Phases are stable for the whole
// session, so the far pass records each far player once per farEvery ticks.
func phaseOf(id uint32) int {
	return int(id>>1) & (phases - 1)
}

func maxf(a, b float32) float32 {
	if a > b {
		return a
	}
	return b
}

// cleanName mirrors the reference: keep ASCII letters, digits, space, '_', '-'
// and '.', trim, and fall back to angler<id> when empty or longer than 16
// bytes.
func cleanName(name string, id uint32) string {
	var b strings.Builder
	b.Grow(len(name))
	for i := 0; i < len(name); i++ {
		c := name[i]
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' ||
			c == ' ' || c == '_' || c == '-' || c == '.' {
			b.WriteByte(c)
		}
	}
	n := strings.TrimSpace(b.String())
	if n == "" || len(n) > 16 {
		return "angler" + u32str(id)
	}
	return n
}

func u32str(v uint32) string {
	var buf [10]byte
	i := len(buf)
	for {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
		if v == 0 {
			break
		}
	}
	return string(buf[i:])
}
