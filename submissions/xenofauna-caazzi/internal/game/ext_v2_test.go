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
	relSess    []*net.Session
	unrelSess  []*net.Session
}

func (f *fakeTransport) Session(uint32) *net.Session { return nil }

func (f *fakeTransport) SendTick(sess *net.Session, reliable, unreliable []byte) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reliable = append(f.reliable, append([]byte(nil), reliable...))
	f.relSess = append(f.relSess, sess)
	if unreliable != nil {
		f.unreliable = append(f.unreliable, append([]byte(nil), unreliable...))
		f.unrelSess = append(f.unrelSess, sess)
	}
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
	f.relSess = nil
	f.unrelSess = nil
}

// wireFrame is one decoded protocol frame from a recorded run.
type wireFrame struct {
	op      uint8
	payload []byte
}

func decodeRuns(t *testing.T, runs [][]byte) []wireFrame {
	t.Helper()
	var out []wireFrame
	for _, run := range runs {
		if _, err := proto.ForEachFrame(run, func(op uint8, payload []byte) bool {
			out = append(out, wireFrame{op: op, payload: append([]byte(nil), payload...)})
			return true
		}); err != nil {
			t.Fatalf("engine emitted a bad frame run: %v", err)
		}
	}
	return out
}

func (f *fakeTransport) reliableFramesFor(t *testing.T, sess *net.Session) []wireFrame {
	t.Helper()
	f.mu.Lock()
	var runs [][]byte
	for i, s := range f.relSess {
		if s == sess {
			runs = append(runs, f.reliable[i])
		}
	}
	f.mu.Unlock()
	return decodeRuns(t, runs)
}

func (f *fakeTransport) unreliableFramesFor(t *testing.T, sess *net.Session) []wireFrame {
	t.Helper()
	f.mu.Lock()
	var runs [][]byte
	for i, s := range f.unrelSess {
		if s == sess {
			runs = append(runs, f.unreliable[i])
		}
	}
	f.mu.Unlock()
	return decodeRuns(t, runs)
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
		name:     "p",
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
	if !v.needGameAck || !v.needFirst || !v.needBeacon || !v.codexDirty || !v.fresh {
		t.Fatalf("hello did not arm the full state: %+v", v)
	}

	v.needFirst, v.needBeacon, v.codexDirty, v.fresh = false, false, false, false
	e.ExtInput(1, extHello, nil)
	e.drainInputs()
	if e.gameSessions != 1 {
		t.Fatalf("repeat hello counted twice: sessions %d", e.gameSessions)
	}
	if !v.needFirst || !v.needBeacon || !v.codexDirty || !v.fresh {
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

// firstFramesFor extracts decoded 0xA6 FIRST entries from a viewer's reliable
// runs, in emission order.
func firstFramesFor(t *testing.T, ft *fakeTransport, sess *net.Session) [][]firstDiscovery {
	t.Helper()
	var out [][]firstDiscovery
	for _, fr := range ft.reliableFramesFor(t, sess) {
		if fr.op != extFirst {
			continue
		}
		p := fr.payload
		if len(p) < 1 {
			t.Fatal("empty FIRST payload")
		}
		n := int(p[0])
		p = p[1:]
		entries := make([]firstDiscovery, 0, n)
		for i := 0; i < n; i++ {
			if len(p) < 3 {
				t.Fatalf("short FIRST record %d: % x", i, p)
			}
			kind, variant, nameLen := p[0], p[1], int(p[2])
			p = p[3:]
			if len(p) < nameLen {
				t.Fatalf("short FIRST name %d: % x", i, p)
			}
			entries = append(entries, firstDiscovery{kind: kind, variant: variant, name: string(p[:nameLen])})
			p = p[nameLen:]
		}
		if len(p) != 0 {
			t.Fatalf("trailing FIRST bytes: % x", p)
		}
		out = append(out, entries)
	}
	return out
}

// TestFirstDiscoveryBroadcastAndSnapshot checks that a first global scan is
// broadcast once to game viewers, never to core-only viewers, and included in
// a later GAME_HELLO snapshot.
func TestFirstDiscoveryBroadcastAndSnapshot(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	scanner := addExtViewer(e, 1, 3, 1000, 1000, true)
	scanner.name = "Mira-7"
	scanner.sess = &net.Session{}
	peer := addExtViewer(e, 2, 5, 3000, 3000, true)
	peer.name = "Kite-2"
	peer.sess = &net.Session{}
	core := addExtViewer(e, 3, 7, 5000, 5000, false)
	core.sess = &net.Session{}
	e.gameSessions = 2
	e.creatures = []creature{{id: 1, kind: kindGrazer, variant: 1, x: 1030, y: 1000}}

	e.applyScan(scanner, binary.LittleEndian.AppendUint32(nil, 11))
	if e.firstFinder[kindGrazer][1] != "Mira-7" {
		t.Fatalf("first finder = %q, want Mira-7", e.firstFinder[kindGrazer][1])
	}

	e.buildSnapshot()
	e.sendAll(1, false, 1000, 1000, false, 0)

	for _, v := range []*viewer{scanner, peer} {
		frames := firstFramesFor(t, ft, v.sess)
		if len(frames) != 1 || len(frames[0]) != 1 {
			t.Fatalf("viewer %d FIRST frames = %v, want one live entry", v.playerID, frames)
		}
		if got := frames[0][0]; got.kind != kindGrazer || got.variant != 1 || got.name != "Mira-7" {
			t.Fatalf("viewer %d broadcast = %+v", v.playerID, got)
		}
	}
	for _, fr := range ft.reliableFramesFor(t, core.sess) {
		if fr.op >= proto.ExtFirst {
			t.Fatalf("core-only viewer got extension op %#x", fr.op)
		}
	}

	// A second scan of the same variant is not a first discovery and sends no
	// new broadcast; no live frame should be emitted on the next tick.
	ft.reset()
	e.tickNow.Store(20)
	e.applyScan(scanner, binary.LittleEndian.AppendUint32(nil, 12))
	if len(e.firstEvents) != 0 {
		t.Fatalf("repeat scan queued %d first events", len(e.firstEvents))
	}
	e.buildSnapshot()
	e.sendAll(2, false, 1000, 1000, false, 0)
	if len(firstFramesFor(t, ft, peer.sess)) != 0 {
		t.Fatal("repeat scan emitted a live FIRST broadcast")
	}

	// A later game session gets the full snapshot once on hello.
	ft.reset()
	late := addExtViewer(e, 4, 9, 3000, 3000, false)
	late.sess = &net.Session{}
	e.gameSessions++
	e.ExtInput(4, extHello, nil)
	e.drainInputs()
	e.buildSnapshot()
	e.sendAll(3, false, 1000, 1000, false, 0)
	snap := firstFramesFor(t, ft, late.sess)
	if len(snap) != 1 || len(snap[0]) != 1 || snap[0][0].name != "Mira-7" {
		t.Fatalf("late viewer snapshot = %v", snap)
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
	for _, op := range []uint8{extHello, extSpecies, extCodex, extBeacon, extFirst} {
		if !seen[op] {
			t.Fatalf("rejoin snapshot missing %#x (ops %v)", op, seen)
		}
	}
	if !v.game {
		t.Fatal("rejoined viewer is not a game session")
	}
}

// TestLeaveTargeting checks that only viewers that saw the leaver get LEAVE
// from the next send sweep, that drainLefts itself sends nothing, and that the
// frame is stamped with the tick being built.
func TestLeaveTargeting(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	saw := addExtViewer(e, 1, 3, 1000, 1000, true)
	saw.sess = &net.Session{}
	leaver := addExtViewer(e, 2, 5, 1010, 1000, true)
	leaver.sess = &net.Session{}
	peer := addExtViewer(e, 3, 7, 1000, 1010, true)
	peer.sess = &net.Session{}
	blind := addExtViewer(e, 4, 9, 5000, 5000, true)
	blind.sess = &net.Session{}
	e.gameSessions = 4

	// Establish visibility with one pass: saw sees the leaver and the peer,
	// blind sees neither.
	e.buildSnapshot()
	e.sendAll(1, false, 0, 0, false, 0)
	ft.reset()

	e.Left(leaver.playerID)
	e.drainLefts()
	if e.gameSessions != 3 {
		t.Fatalf("game sessions = %d after a game leave, want 3", e.gameSessions)
	}
	if n := ft.reliableCount(); n != 0 {
		t.Fatalf("drainLefts sent %d reliable runs, want 0", n)
	}

	tick := e.world.Step()
	e.buildSnapshot()
	e.sendAll(tick, false, 0, 0, false, 0)

	var sawLeaveIDs []uint32
	var leaveTick uint32
	for _, fr := range ft.reliableFramesFor(t, saw.sess) {
		if fr.op != proto.SLeave {
			continue
		}
		leaveTick = binary.LittleEndian.Uint32(fr.payload)
		n := int(binary.LittleEndian.Uint16(fr.payload[4:]))
		for i := 0; i < n; i++ {
			sawLeaveIDs = append(sawLeaveIDs, binary.LittleEndian.Uint32(fr.payload[6+4*i:]))
		}
	}
	if len(sawLeaveIDs) != 1 || sawLeaveIDs[0] != leaver.playerID {
		t.Fatalf("saw LEAVE ids = %v, want [%d]", sawLeaveIDs, leaver.playerID)
	}
	if leaveTick != tick {
		t.Fatalf("LEAVE tick = %d, want the built tick %d", leaveTick, tick)
	}
	for _, fr := range ft.reliableFramesFor(t, blind.sess) {
		if fr.op == proto.SLeave {
			t.Fatal("blind viewer received LEAVE")
		}
	}
	if visHas(saw, leaver.playerID) {
		t.Fatal("leaver id survived in saw.vis")
	}
	if !visHas(saw, peer.playerID) {
		t.Fatal("unrelated peer missing from saw.vis")
	}
	if got := visLen(blind); got != 0 {
		t.Fatalf("blind viewer vis has %d entries, want 0", got)
	}
}

// TestFirstTickVisibilitySet checks that a peer first seen on the first send
// gets INFO and that its departure emits LEAVE on the very next pass.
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
	tick := e.world.Step()
	e.buildSnapshot()
	e.sendAll(tick, false, 0, 0, false, 0)
	if !hasOp(ft.frames(t), proto.SLeave) {
		t.Fatal("departure on the next pass sent no LEAVE")
	}
}

func visHas(v *viewer, id uint32) bool {
	for _, entry := range v.near {
		if entry.id == id {
			return true
		}
	}
	for p := range v.far {
		for _, entry := range v.far[p] {
			if entry.id == id {
				return true
			}
		}
	}
	return false
}

func visLen(v *viewer) int {
	n := len(v.near)
	for p := range v.far {
		n += len(v.far[p])
	}
	return n
}

func hasOp(ops []uint8, want uint8) bool {
	for _, op := range ops {
		if op == want {
			return true
		}
	}
	return false
}
