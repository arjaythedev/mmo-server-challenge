package game

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"hash"
	"math"
	"sync"
	"testing"

	"xenofauna/internal/net"
	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
	"xenofauna/internal/sim"
)

const testMaxPayload = 1379 // proto.DgramMax - proto.DataHdr

type rawRecordCall struct {
	sess  *net.Session
	rel   []byte
	unrel []byte
}

// rawRecTransport is a raw-only transport: it deliberately does not implement
// frameTransport, so the engine falls back to SendTick.
type rawRecTransport struct {
	mu    sync.Mutex
	calls []rawRecordCall
}

func (t *rawRecTransport) Session(uint32) *net.Session { return nil }
func (t *rawRecTransport) SendTick(sess *net.Session, rel, unrel []byte) {
	t.mu.Lock()
	t.calls = append(t.calls, rawRecordCall{
		sess:  sess,
		rel:   append([]byte(nil), rel...),
		unrel: append([]byte(nil), unrel...),
	})
	t.mu.Unlock()
}
func (t *rawRecTransport) BeginTick(uint32) {}
func (t *rawRecTransport) EndTick()         {}
func (t *rawRecTransport) Run(ctx context.Context) error {
	<-ctx.Done()
	return nil
}

type frameRecChunk struct {
	payload    []byte
	hasState   bool
	hasTickEnd bool
}

type frameRecCall struct {
	sess   *net.Session
	rel    []byte
	chunks []frameRecChunk
}

// frameRecTransport implements both transport and frameTransport. Its zero
// Server backs pooled FrameRun chunks, and it records every chunk copy plus
// the optional exact stream hash.
type frameRecTransport struct {
	srv      net.Server
	h        hash.Hash
	mu       sync.Mutex
	calls    []frameRecCall
	rawCalls int
}

func (t *frameRecTransport) Session(uint32) *net.Session { return nil }
func (t *frameRecTransport) SendTick(_ *net.Session, _, _ []byte) {
	t.mu.Lock()
	t.rawCalls++
	t.mu.Unlock()
}
func (t *frameRecTransport) BeginTick(uint32) {}
func (t *frameRecTransport) EndTick()         {}
func (t *frameRecTransport) Run(ctx context.Context) error {
	<-ctx.Done()
	return nil
}

func (t *frameRecTransport) NewFrameRun() *net.FrameRun { return t.srv.NewFrameRun() }

func (t *frameRecTransport) SendTickFrames(sess *net.Session, reliable []byte, run *net.FrameRun) {
	call := frameRecCall{
		sess: sess,
		rel:  append([]byte(nil), reliable...),
	}
	unrelLen := 0
	run.EachChunk(func(payload []byte, hasState, hasTickEnd bool) bool {
		call.chunks = append(call.chunks, frameRecChunk{
			payload:    append([]byte(nil), payload...),
			hasState:   hasState,
			hasTickEnd: hasTickEnd,
		})
		unrelLen += len(payload)
		return true
	})
	run.Reset()

	t.mu.Lock()
	if t.h != nil {
		var b [4]byte
		binary.LittleEndian.PutUint32(b[:], uint32(len(reliable)))
		t.h.Write(b[:])
		t.h.Write(reliable)
		binary.LittleEndian.PutUint32(b[:], uint32(unrelLen))
		t.h.Write(b[:])
		for _, ch := range call.chunks {
			t.h.Write(ch.payload)
		}
	}
	t.calls = append(t.calls, call)
	t.mu.Unlock()
}

// splitTestFrameRun mirrors net.splitFrameRun: frame-boundary grouping up to
// max bytes, with an oversized single frame emitted alone.
func splitTestFrameRun(frames []byte, max int) [][]byte {
	var out [][]byte
	start, end := 0, 0
	for p := 0; p+2 <= len(frames); {
		n := int(binary.LittleEndian.Uint16(frames[p:]))
		if n == 0 {
			break
		}
		e := p + 2 + n
		if e > len(frames) {
			break
		}
		if end > start && e-start > max {
			out = append(out, frames[start:end])
			start = end
		}
		p = e
		end = e
	}
	if end > start {
		out = append(out, frames[start:end])
	}
	return out
}

// validateFrameChunks checks recorded FrameRun chunks against the old raw
// unreliable byte stream (when rawUnrel is non-nil), and always checks valid
// frame-boundary grouping, chunk sizes and hasState/hasTickEnd flags.
func validateFrameChunks(t *testing.T, label string, chunks []frameRecChunk, rawUnrel []byte) []byte {
	t.Helper()
	var concat []byte
	for i, ch := range chunks {
		if len(ch.payload) == 0 || len(ch.payload) > testMaxPayload {
			t.Fatalf("%s: chunk %d length %d, want 1..%d", label, i, len(ch.payload), testMaxPayload)
		}
		concat = append(concat, ch.payload...)
		gotState, gotTickEnd := false, false
		consumed, err := proto.ForEachFrame(ch.payload, func(op uint8, _ []byte) bool {
			switch op {
			case proto.SState:
				gotState = true
			case proto.STickEnd:
				gotTickEnd = true
			}
			return true
		})
		if err != nil || consumed != len(ch.payload) {
			t.Fatalf("%s: chunk %d is not a clean frame run: consumed=%d/%d err=%v",
				label, i, consumed, len(ch.payload), err)
		}
		if gotState != ch.hasState || gotTickEnd != ch.hasTickEnd {
			t.Fatalf("%s: chunk %d flags state=%v/%v tickEnd=%v/%v",
				label, i, ch.hasState, gotState, ch.hasTickEnd, gotTickEnd)
		}
	}
	if rawUnrel == nil {
		rawUnrel = concat
	} else if !bytes.Equal(concat, rawUnrel) {
		t.Fatalf("%s: concatenated chunks (%d bytes) != raw unrel (%d bytes)",
			label, len(concat), len(rawUnrel))
	}
	want := splitTestFrameRun(rawUnrel, testMaxPayload)
	if len(chunks) != len(want) {
		t.Fatalf("%s: %d chunks, want %d frame-boundary chunks", label, len(chunks), len(want))
	}
	for i := range chunks {
		if !bytes.Equal(chunks[i].payload, want[i]) {
			t.Fatalf("%s: chunk %d payload != expected boundary group (%d vs %d bytes)",
				label, i, len(chunks[i].payload), len(want[i]))
		}
	}
	return concat
}

// TestVisibilityExactFramePath replicates the frozen visibility scenario from
// visibility_exact_test.go through the production FrameRun send path and pins
// the same exact hash while validating every chunk boundary and flag.
func TestVisibilityExactFramePath(t *testing.T) {
	const wantHash = "a3f46a7c166c14dfd2fa65d35cc702898c0780c58ae991143ffe12daa566fd1c"

	tr := &frameRecTransport{h: sha256.New()}
	e := &Engine{
		world:    sim.NewWorld(sim.Config{Seed: 12345}),
		srv:      tr,
		obs:      obs.New(false),
		inputs:   make(chan inputReq, 64),
		exts:     make(chan inputReq, 64),
		viewers:  make(map[uint32]*viewer),
		byPlayer: make(map[uint32]*viewer),
	}
	e.initSendWorkers()
	e.workers = 1

	var active []uint32
	viewerIDs := make(map[uint32]bool)
	nextSession := uint32(1)

	addViewer := func(id uint32, x, y float32) {
		v := addExtViewer(e, nextSession, id, x, y, false)
		v.sess = &net.Session{}
		nextSession++
		active = append(active, id)
		viewerIDs[id] = true
	}
	addPeer := func(id uint32, x, y float32) {
		if !e.world.Add(id, "p", x, y) {
			t.Fatalf("world.Add(%d) failed", id)
		}
		active = append(active, id)
	}

	removePeers := func(n int) {
		for i := 0; i < len(active) && n > 0; i++ {
			id := active[i]
			if viewerIDs[id] {
				continue
			}
			if i < len(active)-1 {
				active = append(active[:i], active[i+1:]...)
			} else {
				active = active[:i]
			}
			i--
			e.world.Leave(id)
			n--
		}
	}
	leaveViewer := func(id uint32) {
		e.Left(id)
		e.drainLefts()
		for i, a := range active {
			if a == id {
				active = append(active[:i], active[i+1:]...)
				break
			}
		}
		delete(viewerIDs, id)
	}

	const playerCount = 150
	for i := 0; i < playerCount; i++ {
		id := uint32(2*i + 1)
		x := float32(1000 + (i%15-7)*16)
		y := float32(1000 + (i/15-4)*16)
		if i%19 == 0 {
			addViewer(id, x, y)
		} else {
			addPeer(id, x, y)
		}
	}
	addViewer(301, 1040, 1000)

	dirs := [8][2]float32{
		{1, 0}, {-1, 0}, {0, 1}, {0, -1},
		{1, 1}, {1, -1}, {-1, 1}, {-1, -1},
	}

	nextPeerID := uint32(1001)
	newPeers := func(n int) {
		for i := 0; i < n; i++ {
			x := float32(1000 + ((int(nextPeerID)/2+i)%9-4)*18)
			y := float32(1000 + ((int(nextPeerID)/2+i)/9%7-3)*18)
			addPeer(nextPeerID, x, y)
			nextPeerID += 2
		}
	}
	nextNewViewer := uint32(1201)
	newViewer := func(x, y float32) {
		id := nextNewViewer
		nextNewViewer += 2
		addViewer(id, x, y)
	}

	var viewerOrder []uint32
	for _, id := range active {
		if viewerIDs[id] {
			viewerOrder = append(viewerOrder, id)
		}
	}
	removeViewer := func(idx int) {
		if idx >= len(viewerOrder) {
			idx = len(viewerOrder) - 1
		}
		id := viewerOrder[idx]
		leaveViewer(id)
		viewerOrder = append(viewerOrder[:idx], viewerOrder[idx+1:]...)
	}

	for tick := uint32(0); tick < 72; tick++ {
		tickI := int(tick)
		switch tickI {
		case 5:
			removePeers(12)
		case 6:
			newPeers(12)
		case 14:
			removeViewer(3)
			removePeers(10)
		case 15:
			newViewer(1025, 1000)
			viewerOrder = append(viewerOrder, nextNewViewer-2)
			newPeers(8)
		case 25:
			removePeers(14)
		case 26:
			newPeers(14)
		case 34:
			removeViewer(1)
			removePeers(9)
		case 35:
			newViewer(985, 1015)
			viewerOrder = append(viewerOrder, nextNewViewer-2)
			newPeers(9)
		case 48:
			removeViewer(0)
			removePeers(11)
		case 49:
			newViewer(1010, 980)
			viewerOrder = append(viewerOrder, nextNewViewer-2)
			newPeers(11)
		}

		for _, id := range active {
			step := (tickI + int(id)*5) & 31
			sign := float32(1)
			if step >= 16 {
				sign = -1
			}
			d := dirs[int(id)%8]
			e.world.Move(id, tick+1, d[0]*sign, d[1]*sign)
		}
		e.buildSnapshot()
		e.sendAll(tick, false, 1000, 1000, false, 0)
	}

	got := hex.EncodeToString(tr.h.Sum(nil))
	if got != wantHash {
		t.Fatalf("frame path hash = %s, want %s (calls=%d)", got, wantHash, len(tr.calls))
	}
	if tr.rawCalls != 0 {
		t.Fatalf("frame transport saw %d raw SendTick calls", tr.rawCalls)
	}
	for i, call := range tr.calls {
		label := "visibility call " + u32str(uint32(i))
		validateFrameChunks(t, label, call.chunks, nil)
	}
}

// newTwinTestEngine builds a deterministic engine for the raw/frame twin
// comparison, with the same species and worker setup as production.
func newTwinTestEngine(seed uint64, tr transport) *Engine {
	e := &Engine{
		world:    sim.NewWorld(sim.Config{Seed: seed}),
		srv:      tr,
		obs:      obs.New(false),
		inputs:   make(chan inputReq, 64),
		exts:     make(chan inputReq, 64),
		viewers:  make(map[uint32]*viewer),
		byPlayer: make(map[uint32]*viewer),
	}
	e.nextID.Store(1)
	e.initSpecies()
	e.initSendWorkers()
	e.workers = 1
	return e
}

type twinFrameCoverage struct {
	multiStateCalls int
	speciesFrames   int
	mixedChunks     int
	multiChunkCalls int
}

func collectFrameCoverage(t *testing.T, calls []frameRecCall) twinFrameCoverage {
	t.Helper()
	var cov twinFrameCoverage
	for _, call := range calls {
		if len(call.chunks) > 1 {
			cov.multiChunkCalls++
		}
		stateFrames := 0
		for _, ch := range call.chunks {
			hasState, hasSpecies, hasTickEnd := false, false, false
			if _, err := proto.ForEachFrame(ch.payload, func(op uint8, _ []byte) bool {
				switch op {
				case proto.SState:
					hasState = true
					stateFrames++
				case extSpecies:
					hasSpecies = true
					cov.speciesFrames++
				case proto.STickEnd:
					hasTickEnd = true
				}
				return true
			}); err != nil {
				t.Fatalf("bad chunk frames: %v", err)
			}
			if hasState && hasSpecies && hasTickEnd {
				cov.mixedChunks++
			}
		}
		if stateFrames >= 2 {
			cov.multiStateCalls++
		}
	}
	return cov
}

// TestEngineFrameTwinDeterministic drives identical dense game-viewer crowd
// scenarios through a raw-only transport and the FrameRun transport, requiring
// byte-identical reliable and unreliable output plus identical chunk grouping.
func TestEngineFrameTwinDeterministic(t *testing.T) {
	const (
		seed       = uint64(4242)
		playerGrid = 16
		playerNum  = 250
		ticks      = 6
	)
	rawTr := &rawRecTransport{}
	frameTr := &frameRecTransport{}
	rawE := newTwinTestEngine(seed, rawTr)
	frameE := newTwinTestEngine(seed, frameTr)

	sx, sy := rawE.world.SpawnFor(1)
	const herdAngle = 0.4
	centerX := sx + 260*float32(math.Cos(herdAngle))
	centerY := sy + 260*float32(math.Sin(herdAngle))

	idAt := func(i int) uint32 { return uint32(2*i + 3) }
	viewerIdx := map[int]bool{}
	for _, row := range []int{7, 8} {
		for _, col := range []int{7, 8} {
			viewerIdx[row*playerGrid+col] = true
		}
	}
	sessions := make(map[uint32]*net.Session)
	sessionFor := func(i int) *net.Session {
		sess := uint32(i + 1)
		if s := sessions[sess]; s != nil {
			return s
		}
		s := &net.Session{}
		sessions[sess] = s
		return s
	}
	removedPeer := idAt(0)

	for i := 0; i < playerNum; i++ {
		id := idAt(i)
		x := centerX + float32((i%playerGrid)-playerGrid/2)*8
		y := centerY + float32((i/playerGrid)-playerGrid/2)*8
		if !rawE.world.Add(id, "p", x, y) || !frameE.world.Add(id, "p", x, y) {
			t.Fatalf("world.Add(%d) failed", id)
		}
		if viewerIdx[i] {
			sess := sessionFor(i)
			for _, e := range []*Engine{rawE, frameE} {
				v := &viewer{
					session:     uint32(i + 1),
					sess:        sess,
					playerID:    id,
					name:        "p",
					slot:        len(e.viewerList),
					game:        true,
					needGameAck: true,
					needHotspot: true,
					needBeacon:  true,
					needFirst:   true,
					fresh:       true,
					codexDirty:  true,
				}
				e.viewers[v.session] = v
				e.byPlayer[id] = v
				e.viewerList = append(e.viewerList, v)
			}
		}
	}

	hx, hy, _ := rawE.world.Hotspot()
	dirs := [8][2]float32{{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {1, -1}, {-1, 1}, {-1, -1}}
	for tick := uint32(0); tick < ticks; tick++ {
		if tick == 3 {
			rawE.world.Leave(removedPeer)
			frameE.world.Leave(removedPeer)
		}
		for i := 0; i < playerNum; i++ {
			if tick == 3 && i == 0 {
				continue
			}
			id := idAt(i)
			d := dirs[(int(id)+int(tick))%8]
			rawE.world.Move(id, tick+1, d[0], d[1])
			frameE.world.Move(id, tick+1, d[0], d[1])
		}
		for _, e := range []*Engine{rawE, frameE} {
			e.buildSnapshot()
			e.stepSpecies(tick, hx, hy)
			sendBeacon, beaconFlags := e.beaconUpdate(tick)
			e.sendAll(tick, false, hx, hy, sendBeacon, beaconFlags)
		}
	}

	if frameTr.rawCalls != 0 {
		t.Fatalf("frame engine used raw SendTick %d times", frameTr.rawCalls)
	}
	if len(rawTr.calls) != len(frameTr.calls) {
		t.Fatalf("raw calls=%d frame calls=%d", len(rawTr.calls), len(frameTr.calls))
	}
	if len(rawTr.calls) == 0 {
		t.Fatal("scenario produced no send calls")
	}
	var chunkCount int
	for i := range rawTr.calls {
		rc := &rawTr.calls[i]
		fc := &frameTr.calls[i]
		label := "twin call " + u32str(uint32(i))
		if rc.sess != fc.sess {
			t.Fatalf("%s: session mismatch", label)
		}
		if !bytes.Equal(rc.rel, fc.rel) {
			t.Fatalf("%s: reliable bytes differ (%d vs %d)", label, len(rc.rel), len(fc.rel))
		}
		validateFrameChunks(t, label, fc.chunks, rc.unrel)
		chunkCount += len(fc.chunks)
	}
	if chunkCount <= len(frameTr.calls) {
		t.Fatalf("no multi-chunk runs in %d calls (%d chunks)", len(frameTr.calls), chunkCount)
	}
	cov := collectFrameCoverage(t, frameTr.calls)
	if cov.multiStateCalls == 0 {
		t.Fatalf("coverage: no call emitted multiple STATE frames: %+v", cov)
	}
	if cov.speciesFrames == 0 {
		t.Fatalf("coverage: no species frames emitted: %+v", cov)
	}
	if cov.mixedChunks == 0 {
		t.Fatalf("coverage: no chunk mixed state+species+tickend: %+v", cov)
	}
}

// TestEngineFrameFallback verifies a raw-only transport keeps the old SendTick
// path, receives identical output to the frame path, and never panics.
func TestEngineFrameFallback(t *testing.T) {
	const seed = uint64(99)
	rawTr := &rawRecTransport{}
	frameTr := &frameRecTransport{}
	rawE := newTwinTestEngine(seed, rawTr)
	frameE := newTwinTestEngine(seed, frameTr)
	for i := 0; i < 12; i++ {
		id := uint32(2*i + 3)
		x := float32(4900 + i*9)
		y := float32(5000 + (i%3)*8)
		if !rawE.world.Add(id, "p", x, y) || !frameE.world.Add(id, "p", x, y) {
			t.Fatal("world.Add failed")
		}
		if i%4 == 0 {
			sess := &net.Session{}
			for _, e := range []*Engine{rawE, frameE} {
				v := &viewer{
					session:  uint32(i + 1),
					sess:     sess,
					playerID: id,
					name:     "p",
					slot:     len(e.viewerList),
					game:     true,
					fresh:    true,
				}
				e.viewers[v.session] = v
				e.byPlayer[id] = v
				e.viewerList = append(e.viewerList, v)
			}
		}
	}
	for tick := uint32(0); tick < 2; tick++ {
		rawE.buildSnapshot()
		frameE.buildSnapshot()
		rawE.sendAll(tick, false, 4900, 5000, false, 0)
		frameE.sendAll(tick, false, 4900, 5000, false, 0)
	}
	if rawE.frameSrv != nil {
		t.Fatal("raw-only transport was detected as frameTransport")
	}
	if len(rawE.scratch) > 0 && rawE.scratch[0].run != nil {
		t.Fatal("raw-only engine allocated a FrameRun")
	}
	for i := 0; i < rawE.workers; i++ {
		if len(rawE.scratch[i].unrelBuf) == 0 {
			t.Fatalf("worker %d produced no raw frames", i)
		}
	}
	if len(rawTr.calls) == 0 || len(rawTr.calls) != len(frameTr.calls) {
		t.Fatalf("raw calls=%d frame calls=%d", len(rawTr.calls), len(frameTr.calls))
	}
	for i := range rawTr.calls {
		rc := &rawTr.calls[i]
		fc := &frameTr.calls[i]
		if rc.sess != fc.sess || !bytes.Equal(rc.rel, fc.rel) {
			t.Fatalf("call %d header differs", i)
		}
		concat := validateFrameChunks(t, "fallback call "+u32str(uint32(i)), fc.chunks, rc.unrel)
		if !bytes.Equal(concat, rc.unrel) {
			t.Fatalf("call %d raw/frame bytes differ", i)
		}
	}
}
