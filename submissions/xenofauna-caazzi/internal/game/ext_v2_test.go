package game

import (
	"context"
	"encoding/binary"
	"sync"
	"testing"

	"xenofauna/internal/net"
	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
	"xenofauna/internal/sim"
)

// fakeTransport records what the engine would hand to the socket layer. The
// engine only needs the outbound surface, so a recorder keeps the unit tests
// free of sockets and ports.
type fakeTransport struct {
	mu         sync.Mutex
	reliable   [][]byte
	unreliable [][]byte
}

func (f *fakeTransport) Session(uint32) *net.Session { return nil }

func (f *fakeTransport) SendReliableTo(_ *net.Session, frames []byte) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reliable = append(f.reliable, append([]byte(nil), frames...))
}

func (f *fakeTransport) SendUnreliableTo(_ *net.Session, frames []byte) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.unreliable = append(f.unreliable, append([]byte(nil), frames...))
}

func (f *fakeTransport) BeginTick(uint32) {}
func (f *fakeTransport) EndTick()         {}
func (f *fakeTransport) Run(ctx context.Context) error {
	<-ctx.Done()
	return nil
}

func (f *fakeTransport) reset() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reliable = nil
	f.unreliable = nil
}

func (f *fakeTransport) frames(t *testing.T) []uint8 {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	var ops []uint8
	for _, run := range append(append([][]byte(nil), f.reliable...), f.unreliable...) {
		if _, err := proto.ForEachFrame(run, func(op uint8, _ []byte) bool {
			ops = append(ops, op)
			return true
		}); err != nil {
			t.Fatalf("engine emitted a bad frame run: %v", err)
		}
	}
	return ops
}

func (f *fakeTransport) lastReliable(t *testing.T) (uint8, []byte) {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.reliable) == 0 {
		t.Fatal("no reliable frame run emitted")
	}
	var op uint8
	var payload []byte
	run := f.reliable[len(f.reliable)-1]
	if _, err := proto.ForEachFrame(run, func(o uint8, p []byte) bool {
		op = o
		payload = append([]byte(nil), p...)
		return true
	}); err != nil {
		t.Fatalf("bad reliable frame run: %v", err)
	}
	return op, payload
}

func (f *fakeTransport) reliableCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.reliable)
}

// newExtEngine builds an engine with no sockets, a deterministic world and no
// creatures; each test places the creatures it needs.
func newExtEngine(t testing.TB, seed uint64) (*Engine, *fakeTransport) {
	t.Helper()
	ft := &fakeTransport{}
	e := &Engine{
		world:      sim.NewWorld(sim.Config{Seed: seed}),
		srv:        ft,
		obs:        obs.New(false),
		inputs:     make(chan inputReq, 64),
		exts:       make(chan inputReq, 64),
		viewers:    make(map[uint32]*viewer),
		byPlayer:   make(map[uint32]*viewer),
		cellStart:  make([]uint16, gridCells*phases+1),
		cellCursor: make([]uint16, gridCells*phases),
	}
	e.initSendWorkers()
	return e, ft
}

func addExtViewer(e *Engine, session, id uint32, x, y float32, game bool) *viewer {
	e.world.Add(id, "p", x, y)
	v := &viewer{
		session:  session,
		playerID: id,
		slot:     len(e.viewerList),
		game:     game,
	}
	e.viewers[session] = v
	e.byPlayer[id] = v
	e.viewerList = append(e.viewerList, v)
	return v
}

// TestGameAckBytes freezes the 0xA0 GAME_ACK layout from EXTENSIONS.md.
func TestGameAckBytes(t *testing.T) {
	got := appendGameAck(nil, 1)
	want := []byte{3, 0, extHello, extVersion, 1}
	if len(got) != len(want) {
		t.Fatalf("game ack = % x, want % x", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("game ack = % x, want % x", got, want)
		}
	}
}

// TestScanCardNoTargetBytes freezes the accepted no-target 0xA2 layout.
func TestScanCardNoTargetBytes(t *testing.T) {
	got := appendScanCard(nil, 9, 0, 0, 0, 0, 640)
	want := []byte{
		12, 0, // frame length: opcode + 11 payload bytes
		extScan,
		9, 0, 0, 0, // seq
		0, 0, // entity
		0, 0, 0, // kind, variant, flags
		0x80, 0x02, // beacon 640
	}
	if len(got) != len(want) {
		t.Fatalf("no-target card = % x, want % x", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("no-target card = % x, want % x", got, want)
		}
	}
}

// TestGameHelloIdempotent checks the opt-in, the game session count and that a
// repeated hello does not count twice.
func TestGameHelloIdempotent(t *testing.T) {
	e, _ := newExtEngine(t, 7)
	v := addExtViewer(e, 1, 3, 1000, 1000, false)

	e.ExtInput(1, extHello, nil)
	e.drainInputs()
	if !v.game || e.gameSessions != 1 {
		t.Fatalf("after hello: game %v sessions %d", v.game, e.gameSessions)
	}
	if !v.needGameAck || !v.needBeacon || !v.codexDirty || !v.fresh {
		t.Fatalf("hello did not arm the full state: %+v", v)
	}

	v.needBeacon, v.codexDirty, v.fresh = false, false, false
	e.ExtInput(1, extHello, nil)
	e.drainInputs()
	if e.gameSessions != 1 {
		t.Fatalf("repeat hello counted twice: sessions %d", e.gameSessions)
	}
	if !v.needBeacon || !v.codexDirty || !v.fresh {
		t.Fatalf("repeat hello did not re-arm: %+v", v)
	}

	// Unknown extension opcodes are ignored without a queue entry.
	e.ExtInput(1, 0xAF, []byte{1, 2, 3})
	if len(e.inputs) != 0 || len(e.exts) != 0 {
		t.Fatalf("unknown extension queued %d core / %d ext inputs", len(e.inputs), len(e.exts))
	}
}

// TestExtensionLaneIsolation fills the extension lane and checks that a SCAN
// flood cannot crowd out core input or admit a malformed scan.
func TestExtensionLaneIsolation(t *testing.T) {
	e, _ := newExtEngine(t, 7)
	addExtViewer(e, 1, 3, 1000, 1000, true)
	scan := []byte{7, 0, 0, 0}
	for i := 0; i < cap(e.exts); i++ {
		e.ExtInput(1, extScanReq, scan)
	}
	e.ExtInput(1, extScanReq, scan) // dropped on a full extension lane
	e.Input(1, proto.Client{Kind: proto.KindMove, Seq: 1, DX: 1})
	e.ExtInput(1, extScanReq, []byte{1, 2, 3}) // wrong payload length
	if len(e.inputs) != 1 {
		t.Fatalf("core inputs = %d after a scan flood, want 1", len(e.inputs))
	}
	if len(e.exts) != cap(e.exts) {
		t.Fatalf("ext queue = %d, want %d", len(e.exts), cap(e.exts))
	}
	e.drainInputs()
	if len(e.inputs) != 0 || len(e.exts) != 0 {
		t.Fatalf("queues not drained: %d core / %d ext", len(e.inputs), len(e.exts))
	}
}

// TestScanCooldown checks at most one accepted SCAN per 20 ticks per session.
func TestScanCooldown(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	v := addExtViewer(e, 1, 3, 1000, 1000, true)
	e.creatures = []creature{{id: 1, kind: kindGrazer, x: 1030, y: 1000}}

	e.tickNow.Store(0)
	e.applyScan(v, binary.LittleEndian.AppendUint32(nil, 11))
	if ft.reliableCount() != 1 {
		t.Fatalf("first scan emitted %d runs, want 1", ft.reliableCount())
	}
	e.applyScan(v, binary.LittleEndian.AppendUint32(nil, 12))
	if ft.reliableCount() != 1 {
		t.Fatalf("same-tick scan emitted a card")
	}
	e.tickNow.Store(19)
	e.applyScan(v, binary.LittleEndian.AppendUint32(nil, 13))
	if ft.reliableCount() != 1 {
		t.Fatalf("scan before the 20-tick window was accepted")
	}
	e.tickNow.Store(20)
	e.applyScan(v, binary.LittleEndian.AppendUint32(nil, 14))
	if ft.reliableCount() != 2 {
		t.Fatalf("scan at the window was ignored")
	}
	_, payload := ft.lastReliable(t)
	if seq := binary.LittleEndian.Uint32(payload); seq != 14 {
		t.Fatalf("card seq = %d, want the SCAN seq 14", seq)
	}

	// Core-only viewers never scan.
	core := addExtViewer(e, 2, 5, 1000, 1000, false)
	e.tickNow.Store(100)
	e.applyScan(core, binary.LittleEndian.AppendUint32(nil, 15))
	if ft.reliableCount() != 2 {
		t.Fatalf("core viewer produced a scan card")
	}
}

// TestScanRange checks the 80-unit range and the no-target card.
func TestScanRange(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	v := addExtViewer(e, 1, 3, 1000, 1000, true)
	e.creatures = []creature{{id: 1, kind: kindSinger, variant: 2, x: 1081, y: 1000}}

	e.applyScan(v, binary.LittleEndian.AppendUint32(nil, 1))
	op, payload := ft.lastReliable(t)
	if op != extScan {
		t.Fatalf("no-target frame op = %#x", op)
	}
	if entity := binary.LittleEndian.Uint16(payload[4:]); entity != 0 {
		t.Fatalf("no-target entity = %d, want 0", entity)
	}
	if payload[6] != 0 || payload[7] != 0 || payload[8] != 0 {
		t.Fatalf("no-target kind/variant/flags = %d/%d/%d", payload[6], payload[7], payload[8])
	}
	if e.beacon != 0 || v.codexDirty {
		t.Fatalf("no-target scan changed game state: beacon %d dirty %v", e.beacon, v.codexDirty)
	}

	e.creatures[0].x = 1080
	e.tickNow.Store(20)
	e.applyScan(v, binary.LittleEndian.AppendUint32(nil, 2))
	_, payload = ft.lastReliable(t)
	if entity := binary.LittleEndian.Uint16(payload[4:]); entity != 1 {
		t.Fatalf("in-range entity = %d, want 1", entity)
	}
	if payload[6] != kindSinger || payload[7] != 2 {
		t.Fatalf("kind/variant = %d/%d, want %d/2", payload[6], payload[7], kindSinger)
	}
	if e.beacon == 0 || !v.codexDirty {
		t.Fatalf("in-range scan did not charge the game: beacon %d dirty %v", e.beacon, v.codexDirty)
	}
}

// TestCoreUseDoesNotScan checks that core USE keeps the core result and never
// produces an extension frame or beacon charge.
func TestCoreUseDoesNotScan(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	addExtViewer(e, 1, 3, 1000, 1000, false)
	e.creatures = []creature{{id: 1, kind: kindGrazer, x: 1030, y: 1000}}

	e.applyInput(inputReq{session: 1, msg: proto.Client{Kind: proto.KindUse, Seq: 1}})

	ops := ft.frames(t)
	if len(ops) != 1 || ops[0] != proto.SResult {
		t.Fatalf("core USE ops = %v, want [RESULT]", ops)
	}
	if e.beacon != 0 {
		t.Fatalf("core USE charged the beacon: %d", e.beacon)
	}
}

// TestCoreViewerGetsNoExtensionFrames runs a tick with a core-only viewer and
// checks that no frame at or above 0xA0 is emitted.
func TestCoreViewerGetsNoExtensionFrames(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	addExtViewer(e, 1, 3, 1000, 1000, false)
	e.creatures = []creature{{id: 1, kind: kindGrazer, x: 1010, y: 1000}}

	e.tick()
	if e.gameSessions != 0 {
		t.Fatalf("game sessions = %d, want 0", e.gameSessions)
	}
	ops := ft.frames(t)
	if len(ops) == 0 {
		t.Fatal("core tick emitted no frames")
	}
	for _, op := range ops {
		if op >= proto.ExtFirst {
			t.Fatalf("core-only viewer received extension frame %#x (all ops %v)", op, ops)
		}
	}
}

// TestSimulationRunsWithoutGameSessions checks that species and beacon keep
// stepping with no game session and that a core-only viewer still receives no
// extension frame. A later hello gets the current state.
func TestSimulationRunsWithoutGameSessions(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	e.creatures = []creature{{id: 1, kind: kindGrazer, x: 1000, y: 1000, anchorX: 1100, anchorY: 1000}}
	e.beacon = beaconMax
	e.stage = 2
	e.contact = true
	e.beaconDirty = true
	addExtViewer(e, 1, 3, 1000, 1000, false)

	before := e.creatures[0].x
	e.tick()
	if e.creatures[0].x == before {
		t.Fatal("species did not step without a game session")
	}
	if e.beacon != beaconMax {
		t.Fatalf("simulation changed beacon: %d", e.beacon)
	}
	if e.contact {
		t.Fatal("contact alert survived a tick with no game session")
	}
	for _, op := range ft.frames(t) {
		if op >= proto.ExtFirst {
			t.Fatalf("core-only viewer received extension frame %#x", op)
		}
	}

	// A hello after the world has been running still gets a full snapshot.
	ft.reset()
	v := addExtViewer(e, 2, 5, 1000, 1000, false)
	e.ExtInput(2, extHello, nil)
	e.drainInputs()
	e.tick()
	seen := map[uint8]bool{}
	for _, op := range ft.frames(t) {
		seen[op] = true
	}
	for _, op := range []uint8{extHello, extSpecies, extCodex, extBeacon} {
		if !seen[op] {
			t.Fatalf("rejoin snapshot missing %#x (ops %v)", op, seen)
		}
	}
	if !v.game {
		t.Fatal("rejoined viewer is not a game session")
	}
}

// TestLeaveTargeting checks that only viewers that saw the leaver get LEAVE and
// that the frame is stamped with the tick being built.
func TestLeaveTargeting(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	leaver := addExtViewer(e, 1, 3, 1000, 1000, true)
	saw := addExtViewer(e, 2, 5, 1000, 1000, true)
	blind := addExtViewer(e, 3, 7, 1000, 1000, true)
	saw.seen.set(leaver.playerID, 1)
	saw.seen.set(9, 1)
	e.gameSessions = 2

	e.Left(leaver.playerID)
	e.drainLefts()

	if e.gameSessions != 1 {
		t.Fatalf("game sessions = %d after a game leave, want 1", e.gameSessions)
	}
	ops := ft.frames(t)
	if len(ops) != 1 || ops[0] != proto.SLeave {
		t.Fatalf("leave ops = %v, want one LEAVE", ops)
	}
	if saw.seen.has(leaver.playerID) {
		t.Fatal("leaver id survived in a viewer that saw it")
	}
	if !saw.seen.has(9) {
		t.Fatal("LEAVE targeting deleted an unrelated id")
	}
	if blind.seen.live != 0 {
		t.Fatalf("blind viewer saw %d ids", blind.seen.live)
	}

	_, payload := ft.lastReliable(t)
	if tick := binary.LittleEndian.Uint32(payload); tick != e.world.Tick()+1 {
		t.Fatalf("LEAVE tick = %d, want the built tick %d", tick, e.world.Tick()+1)
	}
}

// TestFirstTickVisibilitySet covers the tick-1 stamp edge: a peer first seen
// on the first send must get INFO, and its later departure must produce LEAVE.
// A missing id and tick-1 both read as zero, so this guards the slot check.
func TestFirstTickVisibilitySet(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	addExtViewer(e, 1, 3, 1000, 1000, false)
	peer := addExtViewer(e, 2, 5, 1010, 1000, false)

	e.buildSnapshot()
	e.sendAll(1, false, 0, 0, false, 0)
	if !hasOp(ft.frames(t), proto.SInfo) {
		t.Fatal("first tick sent no INFO for a visible peer")
	}

	ft.reset()
	e.world.Leave(peer.playerID)
	// advance keeps a stamp for farEvery ticks and runs once per phase, so a
	// departure may take up to two far windows to report.
	left := false
	for tick := uint32(2); tick <= 1+2*farEvery && !left; tick++ {
		ft.reset()
		e.buildSnapshot()
		e.sendAll(tick, false, 0, 0, false, 0)
		left = hasOp(ft.frames(t), proto.SLeave)
	}
	if !left {
		t.Fatal("departure within the far window sent no LEAVE")
	}
}

func hasOp(ops []uint8, want uint8) bool {
	for _, op := range ops {
		if op == want {
			return true
		}
	}
	return false
}
