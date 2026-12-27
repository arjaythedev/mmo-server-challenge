package net

import (
	"bytes"
	"encoding/binary"
	"math/rand"
	"strconv"
	"testing"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

func exactStateFrame(records int, tick uint32) []byte {
	recs := make([]byte, records*proto.StateRecord)
	for i := range recs {
		recs[i] = byte(i*7 + 3)
	}
	return proto.AppendState(nil, tick, recs)
}

func exactTickEndFrame(tick uint32) []byte {
	return proto.AppendTickEnd(nil, tick, 0, 1, 2, 0, 0)
}

func concatFrames(frames ...[]byte) []byte {
	var out []byte
	for _, f := range frames {
		out = append(out, f...)
	}
	return out
}

type bufTracker struct {
	newCount      int
	returnedTotal int
	returns       map[*dgramBuf]int
}

func trackPool(srv *Server) *bufTracker {
	tr := &bufTracker{returns: make(map[*dgramBuf]int)}
	srv.pool.New = func() any {
		tr.newCount++
		return &dgramBuf{b: make([]byte, 0, proto.DgramMax)}
	}
	srv.poolHook = func(ref *dgramBuf) {
		tr.returnedTotal++
		tr.returns[ref]++
	}
	return tr
}

func (tr *bufTracker) assertAllReturnedOnce(t *testing.T, label string) {
	t.Helper()
	if tr.returnedTotal != tr.newCount {
		t.Fatalf("%s: returned %d buffers, want %d (each exactly once)", label, tr.returnedTotal, tr.newCount)
	}
	for ref, n := range tr.returns {
		if n != 1 {
			t.Fatalf("%s: buffer %p returned %d times, want 1", label, ref, n)
		}
	}
}

// buildFrameRun parses a valid frame run into run using AppendFrame (mode 0),
// BeginFrame/CommitFrame (mode 1), or alternating between them (mode 2).
// Oversized frames are passed to AppendFrame and must be dropped.
func buildFrameRun(t *testing.T, run *FrameRun, unrel []byte, mode int) {
	t.Helper()
	idx := 0
	for p := 0; p+2 <= len(unrel); {
		n := int(binary.LittleEndian.Uint16(unrel[p:]))
		if n == 0 {
			break
		}
		end := p + 2 + n
		if end > len(unrel) {
			break
		}
		frame := unrel[p:end]
		p = end
		if len(frame) > maxPayload {
			if run.AppendFrame(frame) {
				t.Fatalf("oversized frame of %d bytes was accepted", len(frame))
			}
			idx++
			continue
		}
		useAppend := mode == 0 || (mode == 2 && idx%2 == 0)
		if useAppend {
			if !run.AppendFrame(frame) {
				t.Fatalf("AppendFrame rejected valid %d-byte frame", len(frame))
			}
		} else {
			dst := run.BeginFrame(len(frame))
			if dst == nil {
				t.Fatalf("BeginFrame returned nil for %d-byte frame", len(frame))
			}
			copy(dst, frame)
			run.CommitFrame(len(frame))
		}
		idx++
	}
}

func TestFrameRunChunkingFlagsAndReset(t *testing.T) {
	srv, _, _ := newPoolTestServer(t)
	tr := trackPool(srv)
	run := srv.NewFrameRun()

	f1 := rawFrame(100, 1)
	f2Len := maxPayload - len(f1)
	f2 := rawFrame(f2Len-3, 2)

	dst := run.BeginFrame(len(f1))
	if dst == nil || len(dst) != len(f1) {
		t.Fatalf("BeginFrame(f1) = %d bytes, want %d", len(dst), len(f1))
	}
	if run.BeginFrame(1) != nil {
		t.Fatal("BeginFrame succeeded while a reservation was active")
	}
	if run.AppendFrame(tickEndFrame()) {
		t.Fatal("AppendFrame succeeded while a reservation was active")
	}
	copy(dst, f1)
	run.CommitFrame(len(f1))

	f1Chunk := run.chunks[0]
	if f1Chunk.fill != len(f1) || f1Chunk.hasState || f1Chunk.hasTickEnd {
		t.Fatalf("after f1: fill=%d state=%v tickEnd=%v", f1Chunk.fill, f1Chunk.hasState, f1Chunk.hasTickEnd)
	}

	dst = run.BeginFrame(len(f2))
	if dst == nil {
		t.Fatal("BeginFrame(f2) returned nil")
	}
	copy(dst, f2)
	run.CommitFrame(len(f2))
	if len(run.chunks) != 1 || run.chunks[0].fill != maxPayload {
		t.Fatalf("after f2: chunks=%d fill=%d, want 1 chunk at maxPayload", len(run.chunks), run.chunks[0].fill)
	}

	state := exactStateFrame(1, 5)
	dst = run.BeginFrame(len(state))
	if dst == nil {
		t.Fatal("BeginFrame(state) returned nil")
	}
	copy(dst, state)
	run.CommitFrame(len(state))
	// A state frame that did not fit the full chunk starts chunk 2.
	if len(run.chunks) != 2 || run.chunks[1].fill != len(state) || !run.chunks[1].hasState || run.chunks[1].hasTickEnd {
		t.Fatalf("after state: chunks=%d %+v", len(run.chunks), run.chunks)
	}

	end := exactTickEndFrame(5)
	if !run.AppendFrame(end) {
		t.Fatal("AppendFrame(tickEnd) returned false")
	}
	ch := run.chunks[1]
	if ch.fill != len(state)+len(end) || !ch.hasState || !ch.hasTickEnd {
		t.Fatalf("after tickEnd: fill=%d state=%v tickEnd=%v", ch.fill, ch.hasState, ch.hasTickEnd)
	}

	// Cancel forces buffer length back to the filled payload and leaves the
	// chunk reusable without allocating another buffer.
	beforeLen := len(ch.ref.b)
	dst = run.BeginFrame(100)
	if dst == nil {
		t.Fatal("BeginFrame before cancel returned nil")
	}
	if len(ch.ref.b) <= beforeLen {
		t.Fatalf("buffer len %d was not grown past %d", len(ch.ref.b), beforeLen)
	}
	run.CancelFrame()
	if len(ch.ref.b) != proto.DataHdr+ch.fill {
		t.Fatalf("after cancel: buffer len=%d, want %d", len(ch.ref.b), proto.DataHdr+ch.fill)
	}
	if len(run.chunks) != 2 || run.chunks[1].fill != ch.fill {
		t.Fatalf("cancel changed chunks: len=%d fill=%d", len(run.chunks), run.chunks[1].fill)
	}
	if run.BeginFrame(0) != nil || run.BeginFrame(maxPayload+1) != nil {
		t.Fatal("BeginFrame accepted an invalid length")
	}

	// An empty last chunk survives CancelFrame and is reused next time.
	reuse := srv.NewFrameRun()
	if reuse.BeginFrame(10) == nil {
		t.Fatal("first BeginFrame on empty run returned nil")
	}
	reuse.CancelFrame()
	if len(reuse.chunks) != 1 || reuse.chunks[0].fill != 0 {
		t.Fatalf("after cancel: chunks=%d fill=%d, want 1 empty chunk", len(reuse.chunks), reuse.chunks[0].fill)
	}
	firstRef := reuse.chunks[0].ref
	dst = reuse.BeginFrame(10)
	if dst == nil {
		t.Fatal("second BeginFrame after cancel returned nil")
	}
	if len(reuse.chunks) != 1 || reuse.chunks[0].ref != firstRef {
		t.Fatal("empty chunk was not reused after CancelFrame")
	}
	reuse.CancelFrame()

	// AppendFrame rejects oversized and malformed frames without starting a
	// chunk; valid frames still append to the existing chunk.
	app := srv.NewFrameRun()
	small := rawFrame(5, 4)
	if !app.AppendFrame(small) {
		t.Fatal("AppendFrame(small) returned false")
	}
	oversize := rawFrame(maxPayload-2, 4) // len maxPayload+1
	if len(oversize) != maxPayload+1 {
		t.Fatalf("oversize test frame is %d bytes, want %d", len(oversize), maxPayload+1)
	}
	if app.AppendFrame(oversize) {
		t.Fatal("AppendFrame accepted oversized frame")
	}
	if len(app.chunks) != 1 || app.chunks[0].fill != len(small) {
		t.Fatalf("oversized frame changed chunks: len=%d fill=%d", len(app.chunks), app.chunks[0].fill)
	}
	if app.AppendFrame([]byte{2, 0, 0x82}) || app.AppendFrame([]byte{1, 0}) {
		t.Fatal("AppendFrame accepted a malformed frame")
	}
	if len(app.chunks) != 1 || app.chunks[0].fill != len(small) {
		t.Fatal("malformed frame changed chunks")
	}
	if !app.AppendFrame(tickEndFrame()) {
		t.Fatal("AppendFrame(tickEnd) returned false")
	}
	if app.chunks[0].fill != len(small)+len(tickEndFrame()) || !app.chunks[0].hasTickEnd {
		t.Fatalf("after tickEnd append: fill=%d tickEnd=%v", app.chunks[0].fill, app.chunks[0].hasTickEnd)
	}

	run.Reset()
	reuse.Reset()
	app.Reset()
	// Reset is idempotent and must not double-return buffers.
	run.Reset()
	reuse.Reset()
	app.Reset()
	if len(run.chunks) != 0 || len(reuse.chunks) != 0 || len(app.chunks) != 0 {
		t.Fatal("Reset left chunks behind")
	}
	tr.assertAllReturnedOnce(t, "focused")
}

func TestFrameRunEachChunkNonConsuming(t *testing.T) {
	srv, _, _ := newPoolTestServer(t)
	tr := trackPool(srv)
	run := srv.NewFrameRun()

	var frames [][]byte
	var want [][]byte
	state := exactStateFrame(105, 5)
	end := exactTickEndFrame(5)
	for _, f := range [][]byte{state, end} {
		if !run.AppendFrame(f) {
			t.Fatalf("AppendFrame(%d bytes) failed", len(f))
		}
		frames = append(frames, f)
		want = append(want, f)
	}
	// AppendFrame packs state (1374) alone then TICK_END alone: the state fills
	// almost all of a payload, so both chunks are visited in order.
	wantChunks := len(run.chunks)
	if wantChunks != 2 {
		t.Fatalf("chunks=%d, want 2", wantChunks)
	}
	var got [][]byte
	var flags []string
	for pass := 0; pass < 2; pass++ {
		got = got[:0]
		flags = flags[:0]
		run.EachChunk(func(payload []byte, hasState, hasTickEnd bool) bool {
			got = append(got, append([]byte(nil), payload...))
			if hasState && hasTickEnd {
				flags = append(flags, "both")
			} else if hasState {
				flags = append(flags, "state")
			} else if hasTickEnd {
				flags = append(flags, "tickend")
			} else {
				flags = append(flags, "none")
			}
			return true
		})
		if len(got) != wantChunks {
			t.Fatalf("pass %d: EachChunk visited %d chunks, want %d", pass, len(got), wantChunks)
		}
		if len(got[0]) != len(state) || !bytes.Equal(got[0], state) {
			t.Fatalf("pass %d: chunk 0 = %d bytes, want state frame %d", pass, len(got[0]), len(state))
		}
		if len(got[1]) != len(end) || !bytes.Equal(got[1], end) {
			t.Fatalf("pass %d: chunk 1 = %d bytes, want tickend frame %d", pass, len(got[1]), len(end))
		}
		if flags[0] != "state" || flags[1] != "tickend" {
			t.Fatalf("pass %d: flags = %v, want [state tickend]", pass, flags)
		}
	}
	// Early stop and empty/nil runs are safe.
	visited := 0
	run.EachChunk(func([]byte, bool, bool) bool {
		visited++
		return false
	})
	if visited != 1 {
		t.Fatalf("early stop visited %d chunks, want 1", visited)
	}
	var nilRun *FrameRun
	nilRun.EachChunk(func([]byte, bool, bool) bool {
		t.Fatal("EachChunk visited a nil run")
		return false
	})
	empty := srv.NewFrameRun()
	empty.EachChunk(func([]byte, bool, bool) bool {
		t.Fatal("EachChunk visited an empty run")
		return false
	})
	run.Reset()
	empty.Reset()
	tr.assertAllReturnedOnce(t, "EachChunk")
}

func TestFrameRunTakeClearsStaleRefs(t *testing.T) {
	srv, _, _ := newPoolTestServer(t)
	tr := trackPool(srv)
	run := srv.NewFrameRun()
	if !run.AppendFrame(rawFrame(maxPayload-3, 1)) {
		t.Fatal("AppendFrame first chunk failed")
	}
	if !run.AppendFrame(rawFrame(100, 2)) {
		t.Fatal("AppendFrame second chunk failed")
	}
	if len(run.chunks) != 2 {
		t.Fatalf("chunks=%d, want 2", len(run.chunks))
	}
	ref0 := run.chunks[0].ref
	chunks := run.take()
	if len(run.chunks) != 0 || run.active {
		t.Fatalf("take left run non-empty: chunks=%d active=%v", len(run.chunks), run.active)
	}
	if len(chunks) != 2 || chunks[0].ref != ref0 {
		t.Fatalf("taken chunks = %d, first ref matches=%v", len(chunks), len(chunks) > 0 && chunks[0].ref == ref0)
	}
	for i := range chunks {
		ref := chunks[i].ref
		chunks[i] = frameChunk{}
		srv.putFrameBuf(ref)
	}
	tr.assertAllReturnedOnce(t, "take")
	// The backing array cannot hold stale references after clearing.
	for i := range run.chunks[:cap(run.chunks)] {
		if run.chunks[:cap(run.chunks)][i].ref != nil {
			t.Fatalf("stale ref at backing slot %d", i)
		}
	}
}

type outSnap struct {
	hasAddr    bool
	addr       string
	data       []byte
	hasRef     bool
	at         int64
	tick       uint32
	hasState   bool
	hasTickEnd bool
}

type inflightSnap struct {
	seq    uint32
	body   []byte
	sentAt time.Time
}

type sessionSnap struct {
	closed        bool
	nextSeq       uint32
	backlog       int
	needAck       bool
	pending       [][]byte
	inflight      []inflightSnap
	relArena      []byte
	relArenaHead  int
	relArenaDirty bool
	staged        []outSnap
}

func snapSession(sess *session) sessionSnap {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	s := sessionSnap{
		closed:        sess.closed,
		nextSeq:       sess.nextSeq,
		backlog:       sess.backlog,
		needAck:       sess.needAck,
		relArenaHead:  sess.relArenaHead,
		relArenaDirty: sess.relArenaDirty,
		relArena:      append([]byte(nil), sess.relArena...),
	}
	if sess.pendingRel != nil {
		s.pending = make([][]byte, len(sess.pendingRel))
		for i, b := range sess.pendingRel {
			s.pending[i] = append([]byte(nil), b...)
		}
	}
	q := &sess.inflight
	s.inflight = make([]inflightSnap, q.len())
	for i := 0; i < q.len(); i++ {
		msg := q.at(i)
		s.inflight[i] = inflightSnap{
			seq:    msg.seq,
			body:   append([]byte(nil), msg.body...),
			sentAt: msg.sentAt,
		}
	}
	s.staged = make([]outSnap, len(sess.staged))
	for i := range sess.staged {
		o := sess.staged[i]
		os := outSnap{
			data:       append([]byte(nil), o.data...),
			hasRef:     o.ref != nil,
			at:         o.at,
			tick:       o.tick,
			hasState:   o.hasState,
			hasTickEnd: o.hasTickEnd,
		}
		if o.addr != nil {
			os.hasAddr = true
			os.addr = o.addr.String()
		}
		s.staged[i] = os
	}
	return s
}

func equalBytes(a, b []byte) bool {
	return bytes.Equal(a, b)
}

func compareBytes(t *testing.T, label string, a, b []byte) {
	t.Helper()
	if equalBytes(a, b) {
		return
	}
	t.Fatalf("%s bytes differ: len %d vs %d", label, len(a), len(b))
}

func compareSnapshots(t *testing.T, raw, chunked sessionSnap) {
	t.Helper()
	if raw.closed != chunked.closed {
		t.Fatalf("closed %v vs %v", raw.closed, chunked.closed)
	}
	if raw.nextSeq != chunked.nextSeq {
		t.Fatalf("nextSeq %d vs %d", raw.nextSeq, chunked.nextSeq)
	}
	if raw.backlog != chunked.backlog {
		t.Fatalf("backlog %d vs %d", raw.backlog, chunked.backlog)
	}
	if raw.needAck != chunked.needAck {
		t.Fatalf("needAck %v vs %v", raw.needAck, chunked.needAck)
	}
	if raw.relArenaHead != chunked.relArenaHead || raw.relArenaDirty != chunked.relArenaDirty {
		t.Fatalf("arena meta head/dirty %d/%v vs %d/%v",
			raw.relArenaHead, raw.relArenaDirty, chunked.relArenaHead, chunked.relArenaDirty)
	}
	if len(raw.pending) != len(chunked.pending) {
		t.Fatalf("pendingRel len %d vs %d", len(raw.pending), len(chunked.pending))
	}
	for i := range raw.pending {
		compareBytes(t, "pending body", raw.pending[i], chunked.pending[i])
	}
	if len(raw.inflight) != len(chunked.inflight) {
		t.Fatalf("inflight len %d vs %d", len(raw.inflight), len(chunked.inflight))
	}
	for i := range raw.inflight {
		a, b := raw.inflight[i], chunked.inflight[i]
		if a.seq != b.seq || !a.sentAt.Equal(b.sentAt) {
			t.Fatalf("inflight[%d] seq/sentAt %d/%v vs %d/%v", i, a.seq, a.sentAt, b.seq, b.sentAt)
		}
		compareBytes(t, "inflight body", a.body, b.body)
	}
	compareBytes(t, "relArena", raw.relArena, chunked.relArena)
	if len(raw.staged) != len(chunked.staged) {
		t.Fatalf("staged len %d vs %d", len(raw.staged), len(chunked.staged))
	}
	for i := range raw.staged {
		a, b := raw.staged[i], chunked.staged[i]
		if a.hasAddr != b.hasAddr || a.addr != b.addr || a.hasRef != b.hasRef ||
			a.at != b.at || a.tick != b.tick || a.hasState != b.hasState || a.hasTickEnd != b.hasTickEnd {
			t.Fatalf("staged[%d] metadata differs:\nraw=%+v\nchunked=%+v", i, a, b)
		}
		compareBytes(t, "staged data", a.data, b.data)
	}
}

func releaseSessionStaged(srv *Server, sess *session) {
	sess.mu.Lock()
	out := sess.staged
	for i := range out {
		srv.release(out[i])
	}
	clear(out)
	sess.staged = out[:0]
	sess.mu.Unlock()
}

func runStageDifferential(t *testing.T, pending [][]byte, reliable, unrel []byte, needAck bool, mode int) {
	t.Helper()
	const tick = uint32(4321)
	srvA, sessA, _ := newPoolTestServer(t)
	srvB, sessB, _ := newPoolTestServer(t)
	sessA.obs = srvA.obs
	sessB.obs = srvB.obs
	trA := trackPool(srvA)
	trB := trackPool(srvB)
	seed := func(sess *session) {
		if len(pending) > 0 && sess.queueReliable(pending) {
			t.Fatal("pending reliable unexpectedly overflowed")
		}
		sess.mu.Lock()
		sess.needAck = needAck
		sess.mu.Unlock()
	}
	seed(sessA)
	seed(sessB)

	ovA, bodiesA := srvA.stageTick(sessA, reliable, unrel, tick, testNow)
	run := srvB.NewFrameRun()
	buildFrameRun(t, run, unrel, mode)
	ovB, bodiesB := srvB.stageTickFrames(sessB, reliable, run, tick, testNow)
	if len(run.chunks) != 0 || run.active {
		t.Fatalf("stageTickFrames left run active=%v chunks=%d", run.active, len(run.chunks))
	}
	if ovA != ovB || bodiesA != bodiesB {
		t.Fatalf("result differs: overflow %v/%v bodies %d/%d", ovA, ovB, bodiesA, bodiesB)
	}
	compareSnapshots(t, snapSession(sessA), snapSession(sessB))
	releaseSessionStaged(srvA, sessA)
	releaseSessionStaged(srvB, sessB)
	trA.assertAllReturnedOnce(t, "raw stageTick")
	trB.assertAllReturnedOnce(t, "stageTickFrames")
}

func mixedReliableRun() []byte {
	var out []byte
	for i := 0; i < 18; i++ {
		out = append(out, rawFrame(300+i%17, byte(i))...)
	}
	out = append(out, rawFrame(900, 5)...)
	out = append(out, rawFrame(1297, 6)...) // 1300-byte frame at RelMax
	out = append(out, rawFrame(600, 7)...)
	return out
}

func overflowReliableRun() []byte {
	var out []byte
	for i := 0; i < 405; i++ {
		out = append(out, rawFrame(1297, byte(i))...) // one 1300-byte body each
	}
	return out
}

func TestStageTickFramesSkipsAndReleasesEmptyChunks(t *testing.T) {
	srv, sess, _ := newPoolTestServer(t)
	sess.obs = srv.obs
	tr := trackPool(srv)
	run := srv.NewFrameRun()

	emptyRef := srv.getBuf()
	nonEmptyRef := srv.getBuf()
	frame := concatFrames(exactStateFrame(1, 2), exactTickEndFrame(2))
	buf := nonEmptyRef.b[:proto.DataHdr+len(frame)]
	copy(buf[proto.DataHdr:], frame)
	nonEmptyRef.b = buf
	run.chunks = []frameChunk{
		{ref: emptyRef, fill: 0, hasState: true},
		{ref: nonEmptyRef, fill: len(frame), hasState: true, hasTickEnd: true},
	}

	overflow, bodies := srv.stageTickFrames(sess, nil, run, 2, testNow)
	if overflow || bodies != 0 {
		t.Fatalf("stageTickFrames = overflow %v bodies %d, want false/0", overflow, bodies)
	}
	if len(run.chunks) != 0 || run.active {
		t.Fatal("empty chunk consume left run state behind")
	}
	sess.mu.Lock()
	if len(sess.staged) != 1 {
		t.Fatalf("staged %d datagrams, want 1", len(sess.staged))
	}
	d := sess.staged[0]
	if d.ref != nonEmptyRef || !d.hasState || !d.hasTickEnd || !bytes.Equal(d.data[proto.DataHdr:], frame) {
		t.Fatalf("staged outbound ref/flags/payload mismatch: refMatch=%v state=%v tickEnd=%v payload=%x",
			d.ref == nonEmptyRef, d.hasState, d.hasTickEnd, d.data[proto.DataHdr:])
	}
	if d.data[proto.DataHdr-2] != 0 || d.data[proto.DataHdr-1] != 0 {
		t.Fatalf("adopted chunk nrel was not cleared: %d", binary.LittleEndian.Uint16(d.data[proto.DataHdr-2:]))
	}
	sess.mu.Unlock()
	if tr.returns[emptyRef] != 1 {
		t.Fatalf("empty chunk returned %d times, want 1", tr.returns[emptyRef])
	}
	if tr.returns[nonEmptyRef] != 0 {
		t.Fatalf("adopted chunk returned early %d times", tr.returns[nonEmptyRef])
	}
	releaseSessionStaged(srv, sess)
	tr.assertAllReturnedOnce(t, "empty chunks")
}

func TestStageTickFramesDifferentialCases(t *testing.T) {
	mixed := mixedReliableRun()
	pending := [][]byte{rawFrame(20, 1), rawFrame(200, 2), rawFrame(1297, 3)}
	smallRel := rawFrame(10, 1)
	relOver := concatFrames(rawFrame(1358, 2), exactTickEndFrame(9))
	state105 := exactStateFrame(105, 7)
	state106 := exactStateFrame(106, 7)
	state210 := exactStateFrame(210, 7)

	cases := []struct {
		name     string
		pending  [][]byte
		reliable []byte
		unrel    []byte
		needAck  bool
		mode     int
	}{
		{"no unrel needAck false", nil, nil, nil, false, 0},
		{"no unrel needAck true", nil, nil, nil, true, 1},
		{"state 0 + tickend", nil, nil, concatFrames(exactStateFrame(0, 1), exactTickEndFrame(1)), false, 0},
		{"state 1 + tickend", nil, nil, concatFrames(exactStateFrame(1, 2), exactTickEndFrame(2)), true, 1},
		{"state 104 + tickend", nil, nil, concatFrames(exactStateFrame(104, 3), exactTickEndFrame(3)), false, 2},
		{"state 105 + tickend", nil, nil, concatFrames(exactStateFrame(105, 4), exactTickEndFrame(4)), true, 0},
		{"state 105 + empty tickend", nil, nil, concatFrames(exactStateFrame(105, 4), tickEndFrame()), false, 1},
		{"state 104 + empty tickend", nil, nil, concatFrames(exactStateFrame(104, 4), tickEndFrame()), false, 2},
		{"state 105 + tickend + empty tickend", nil, nil, concatFrames(state105, exactTickEndFrame(4), tickEndFrame()), false, 0},
		{"state 106 oversized + tickend", nil, nil, concatFrames(state106, exactTickEndFrame(5)), false, 0},
		{"state 210 oversized + tickend", nil, nil, concatFrames(state210, exactTickEndFrame(6)), true, 1},
		{"reliable only many bodies", nil, mixed, nil, false, 0},
		{"reliable only needAck", nil, mixed, nil, true, 1},
		{"pending reliable only", pending, nil, nil, false, 0},
		{"pending reliable needAck", pending, nil, nil, true, 2},
		{"pending + reliable + unrel", pending, mixed, concatFrames(exactStateFrame(3, 8), exactTickEndFrame(8)), false, 0},
		{"reliable prefix copy path", nil, smallRel, concatFrames(rawFrame(1357, 2), exactTickEndFrame(9)), false, 0},
		{"reliable prefix flush adopt path", nil, smallRel, relOver, true, 1},
		{"reliable prefix state105 split", nil, smallRel, concatFrames(state105, exactTickEndFrame(10)), false, 2},
		{"empty chunk skipped", nil, nil, concatFrames(exactStateFrame(2, 3), exactTickEndFrame(3)), false, 0},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			runStageDifferential(t, tc.pending, tc.reliable, tc.unrel, tc.needAck, tc.mode)
		})
	}
}

func TestStageTickFramesTruncatesOver255Segments(t *testing.T) {
	var unrel []byte
	for i := 0; i < 260; i++ {
		unrel = append(unrel, rawFrame(1100, byte(i))...)
	}
	runStageDifferential(t, nil, nil, unrel, false, 0)
	runStageDifferential(t, nil, nil, unrel, true, 1)
}

func TestStageTickFramesOverflowReleasesUnconsumedChunks(t *testing.T) {
	reliable := overflowReliableRun()
	unrel := concatFrames(exactStateFrame(0, 11), exactTickEndFrame(11), rawFrame(1300, 4), exactTickEndFrame(12))
	runStageDifferential(t, nil, reliable, unrel, false, 0)
	runStageDifferential(t, nil, reliable, unrel, true, 1)
}

func TestStageTickFramesRandomizedOracle(t *testing.T) {
	for seed := int64(1); seed <= 100; seed++ {
		rng := rand.New(rand.NewSource(seed))

		var pending [][]byte
		for i, n := 0, rng.Intn(4); i < n; i++ {
			if rng.Intn(6) == 0 {
				pending = append(pending, rawFrame(rng.Intn(80)+1300, byte(int(seed)+i)))
			} else {
				pending = append(pending, rawFrame(rng.Intn(700), byte(int(seed)+i)))
			}
		}

		var reliable []byte
		for i, n := 0, rng.Intn(16); i < n; i++ {
			payload := rng.Intn(200)
			if rng.Intn(3) == 0 {
				payload = rng.Intn(proto.RelMax - 2)
			}
			reliable = append(reliable, rawFrame(payload, byte(i*3+int(seed)))...)
		}

		var unrel []byte
		for i, n := 0, rng.Intn(11); i < n; i++ {
			switch rng.Intn(5) {
			case 0:
				unrel = append(unrel, exactStateFrame(rng.Intn(106), uint32(seed))...)
			case 1:
				unrel = append(unrel, exactTickEndFrame(uint32(seed))...)
			default:
				unrel = append(unrel, rawFrame(rng.Intn(maxPayload-2), byte(i*5+int(seed)))...)
			}
		}

		t.Run(strconv.FormatInt(seed, 10), func(t *testing.T) {
			runStageDifferential(t, pending, reliable, unrel, rng.Intn(2) == 0, rng.Intn(3))
		})
	}
}

func drainTestSocket(t *testing.T, srv *Server, sock *socket) [][]byte {
	t.Helper()
	var out [][]byte
	for sock.out.len() > 0 {
		d := sock.out.pop()
		out = append(out, append([]byte(nil), d.data...))
		srv.release(d)
	}
	return out
}

func TestSendTickFramesMatchesSendTickAndTelemetry(t *testing.T) {
	srvA, sessA, sockA := newPoolTestServer(t)
	srvB, sessB, sockB := newPoolTestServer(t)
	srvA.obs = obs.New(true)
	srvB.obs = obs.New(true)
	sessA.obs = srvA.obs
	sessB.obs = srvB.obs
	trA := trackPool(srvA)
	trB := trackPool(srvB)

	reliable := mixedReliableRun()
	unrel := concatFrames(exactStateFrame(4, 9), exactTickEndFrame(9), rawFrame(900, 3), exactStateFrame(1, 9))
	run := srvB.NewFrameRun()
	buildFrameRun(t, run, unrel, 2)

	srvA.BeginTick(9)
	srvA.SendTick(&Session{sess: sessA}, reliable, unrel)
	srvA.EndTick()
	srvB.BeginTick(9)
	srvB.SendTickFrames(&Session{sess: sessB}, reliable, run)
	srvB.EndTick()

	gotA := drainTestSocket(t, srvA, sockA)
	gotB := drainTestSocket(t, srvB, sockB)
	if len(gotA) != len(gotB) {
		t.Fatalf("datagrams %d vs %d", len(gotA), len(gotB))
	}
	for i := range gotA {
		if !bytes.Equal(gotA[i], gotB[i]) {
			t.Fatalf("datagram %d differs:\nraw=%x\nchunked=%x", i, gotA[i], gotB[i])
		}
	}
	if len(run.chunks) != 0 || run.active {
		t.Fatal("SendTickFrames left run chunks behind")
	}
	ca := published(srvA)
	cb := published(srvB)
	if ca[obs.CounterReliableFrames] != 1 || cb[obs.CounterReliableFrames] != 1 {
		t.Fatalf("reliable frame counters raw=%d chunked=%d, want 1",
			ca[obs.CounterReliableFrames], cb[obs.CounterReliableFrames])
	}
	if ca[obs.CounterReliablePayloadBytes] != uint64(len(reliable)) ||
		cb[obs.CounterReliablePayloadBytes] != uint64(len(reliable)) {
		t.Fatalf("reliable payload bytes raw=%d chunked=%d, want %d",
			ca[obs.CounterReliablePayloadBytes], cb[obs.CounterReliablePayloadBytes], len(reliable))
	}
	trA.assertAllReturnedOnce(t, "SendTick")
	trB.assertAllReturnedOnce(t, "SendTickFrames")
}

func TestSendTickFramesNoAcceptedReliableNotCounted(t *testing.T) {
	srv, sess, sock := newPoolTestServer(t)
	srv.obs = obs.New(true)
	sess.obs = srv.obs
	tr := trackPool(srv)
	run := srv.NewFrameRun()
	buildFrameRun(t, run, concatFrames(exactStateFrame(1, 2), exactTickEndFrame(2)), 0)
	srv.BeginTick(2)
	srv.SendTickFrames(&Session{sess: sess}, []byte{5, 0, 0x81}, run) // truncated frame: no bodies
	srv.EndTick()
	drainTestSocket(t, srv, sock)
	tr.assertAllReturnedOnce(t, "no accepted reliable")
	cs := published(srv)
	if cs[obs.CounterReliableFrames] != 0 || cs[obs.CounterReliablePayloadBytes] != 0 {
		t.Fatalf("unexpected reliable telemetry: frames=%d bytes=%d",
			cs[obs.CounterReliableFrames], cs[obs.CounterReliablePayloadBytes])
	}
}

func TestSendTickFramesEarlyPathsReleaseRun(t *testing.T) {
	t.Run("nil handle", func(t *testing.T) {
		srv, _, _ := newPoolTestServer(t)
		tr := trackPool(srv)
		run := srv.NewFrameRun()
		buildFrameRun(t, run, concatFrames(rawFrame(500, 1), rawFrame(1000, 2)), 0)
		srv.BeginTick(1)
		srv.SendTickFrames(nil, nil, run)
		srv.SendTickFrames(&Session{}, nil, run)
		srv.EndTick()
		if len(run.chunks) != 0 || run.active {
			t.Fatal("nil handle left chunks in run")
		}
		tr.assertAllReturnedOnce(t, "nil handle")
	})

	t.Run("non-batching forwards reliable", func(t *testing.T) {
		srv, sess, sock := newPoolTestServer(t)
		sess.obs = srv.obs
		tr := trackPool(srv)
		run := srv.NewFrameRun()
		buildFrameRun(t, run, concatFrames(exactStateFrame(2, 1), exactTickEndFrame(1)), 1)
		reliable := concatFrames(rawFrame(10, 1), rawFrame(20, 2))
		srv.SendTickFrames(&Session{sess: sess}, reliable, run)
		if len(run.chunks) != 0 || run.active {
			t.Fatal("non-batching call left chunks in run")
		}
		if sock.out.len() != 0 {
			t.Fatalf("non-batching call staged %d datagrams", sock.out.len())
		}
		want := splitReliableFrames(reliable)
		sess.mu.Lock()
		got := append([][]byte(nil), sess.pendingRel...)
		sess.mu.Unlock()
		if len(got) != len(want) {
			t.Fatalf("pending bodies %d, want %d", len(got), len(want))
		}
		for i := range want {
			if !bytes.Equal(got[i], want[i]) {
				t.Fatalf("pending body %d differs", i)
			}
		}
		tr.assertAllReturnedOnce(t, "non-batching")
	})

	t.Run("closed session", func(t *testing.T) {
		srv, sess, _ := newPoolTestServer(t)
		sess.obs = srv.obs
		tr := trackPool(srv)
		srv.closeSession(sess, false)
		run := srv.NewFrameRun()
		buildFrameRun(t, run, concatFrames(rawFrame(600, 1), exactStateFrame(2, 1)), 0)
		srv.BeginTick(2)
		srv.SendTickFrames(&Session{sess: sess}, rawFrame(5, 3), run)
		srv.EndTick()
		if !sess.closed {
			t.Fatal("closed session was not reported closed")
		}
		if len(run.chunks) != 0 || run.active {
			t.Fatal("closed session left chunks in run")
		}
		tr.assertAllReturnedOnce(t, "closed session")
	})

	t.Run("overflow closes and releases", func(t *testing.T) {
		srv, sess, sock := newPoolTestServer(t)
		srv.obs = obs.New(true)
		sess.obs = srv.obs
		tr := trackPool(srv)
		run := srv.NewFrameRun()
		buildFrameRun(t, run, concatFrames(exactStateFrame(0, 3), rawFrame(800, 2), exactTickEndFrame(3)), 0)
		reliable := overflowReliableRun()
		srv.BeginTick(3)
		srv.SendTickFrames(&Session{sess: sess}, reliable, run)
		srv.EndTick()
		if !sess.closed {
			t.Fatal("overflow did not close session")
		}
		if len(run.chunks) != 0 || run.active {
			t.Fatal("overflow left chunks in run")
		}
		drainTestSocket(t, srv, sock) // BYE enqueued by closeSession
		tr.assertAllReturnedOnce(t, "overflow")
		cs := published(srv)
		if cs[obs.CounterReliableFrames] != 1 || cs[obs.CounterReliablePayloadBytes] != uint64(len(reliable)) {
			t.Fatalf("overflow telemetry frames=%d bytes=%d, want 1/%d",
				cs[obs.CounterReliableFrames], cs[obs.CounterReliablePayloadBytes], len(reliable))
		}
	})

	t.Run("nil run falls back to SendTick", func(t *testing.T) {
		srv, sess, sock := newPoolTestServer(t)
		sess.obs = srv.obs
		tr := trackPool(srv)
		reliable := rawFrame(10, 1)
		srv.BeginTick(4)
		srv.SendTickFrames(&Session{sess: sess}, reliable, nil)
		srv.EndTick()
		got := drainTestSocket(t, srv, sock)
		if len(got) != 1 {
			t.Fatalf("fallback emitted %d datagrams, want 1", len(got))
		}
		_, rels := relsOf(t, got[0])
		if len(rels) != 1 || !bytes.Equal(rels[0].Body, reliable) {
			t.Fatalf("fallback reliable bodies = %d, want raw frame", len(rels))
		}
		tr.assertAllReturnedOnce(t, "nil run")
	})
}
