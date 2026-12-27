package net

import (
	"bytes"
	"encoding/binary"
	"testing"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

// rawFrame builds one encoded frame with an arbitrary body length for parser
// boundary tests.
func rawFrame(payloadLen int, fill byte) []byte {
	frame := make([]byte, 2+1+payloadLen)
	frame[2] = proto.SHotspot
	for i := 3; i < len(frame); i++ {
		frame[i] = fill + byte(i)
	}
	n := len(frame) - 2
	frame[0] = byte(n)
	frame[1] = byte(n >> 8)
	return frame
}

func frameRun(frames ...[]byte) []byte {
	var out []byte
	for _, f := range frames {
		out = append(out, f...)
	}
	return out
}

func sentReliableBodies(t *testing.T, srv *Server, sock *socket) [][]byte {
	t.Helper()
	var bodies [][]byte
	for sock.out.len() > 0 {
		d := sock.out.pop()
		_, rels := relsOf(t, d.data)
		for _, rel := range rels {
			bodies = append(bodies, append([]byte(nil), rel.Body...))
		}
		srv.release(d)
	}
	return bodies
}

func TestStageTickReliableGroupingMatchesSplit(t *testing.T) {
	var many []byte
	for i := 0; i < 200; i++ {
		many = append(many, rawFrame(8+i%17, byte(i))...)
	}
	bigA := rawFrame(700, 3)
	bigB := rawFrame(700, 7)
	cases := []struct {
		name string
		run  []byte
	}{
		{"empty", nil},
		{"one frame", rawFrame(4, 1)},
		{"fits one body", frameRun(rawFrame(3, 1), rawFrame(20, 2), rawFrame(100, 3))},
		{"crosses relmax", many},
		{"two large frames split", frameRun(bigA, bigB)},
		{"zero length tail stops", append(rawFrame(4, 1), 0, 0, 5, 1, 2, 3)},
		{"truncated tail stops", append(rawFrame(4, 1), 9, 0, 1, 2)},
		{"oversized frame skipped", frameRun(rawFrame(4, 1), rawFrame(proto.RelMax, 2), rawFrame(5, 3))},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			want := splitReliableFrames(tc.run)
			srv, sess, sock := newPoolTestServer(t)
			sess.obs = srv.obs
			h := &Session{sess: sess}
			srv.BeginTick(1)
			srv.SendTick(h, tc.run, nil)
			srv.EndTick()
			got := sentReliableBodies(t, srv, sock)
			if len(got) != len(want) {
				t.Fatalf("bodies = %d, want %d", len(got), len(want))
			}
			for i := range want {
				if !bytes.Equal(got[i], want[i]) {
					t.Fatalf("body %d = %x, want %x", i, got[i], want[i])
				}
			}
			checkInflightContiguous(t, sess)
			if sess.inflight.len() != len(want) {
				t.Fatalf("inflight = %d, want %d", sess.inflight.len(), len(want))
			}
		})
	}
}

func TestQueueReliableFramesMatchesSplit(t *testing.T) {
	var run []byte
	for i := 0; i < 80; i++ {
		run = append(run, rawFrame(20+i%7, byte(i))...)
	}
	run = append(run, rawFrame(proto.RelMax, 9)...)
	run = append(run, rawFrame(11, 4)...)
	want := splitReliableFrames(run)

	srv, sess, _ := newPoolTestServer(t)
	sess.obs = srv.obs
	bodies, overflow := sess.queueReliableFrames(run)
	if overflow {
		t.Fatal("queueReliableFrames overflowed")
	}
	if bodies != len(want) {
		t.Fatalf("queued bodies = %d, want %d", bodies, len(want))
	}
	sess.mu.Lock()
	pending := append([][]byte(nil), sess.pendingRel...)
	sess.mu.Unlock()
	if len(pending) != len(want) {
		t.Fatalf("pendingRel = %d, want %d", len(pending), len(want))
	}
	for i := range want {
		if !bytes.Equal(pending[i], want[i]) {
			t.Fatalf("pending body %d = %x, want %x", i, pending[i], want[i])
		}
	}

	// Staging moves pending bodies into inflight. Acking everything must empty
	// both queues and reset the arena for reuse.
	srv.BeginTick(1)
	srv.SendTick(&Session{sess: sess}, nil, nil)
	srv.EndTick()
	for sess.sock.out.len() > 0 {
		srv.release(sess.sock.out.pop())
	}
	sess.mu.Lock()
	sess.applyAck(sess.nextSeq)
	sess.mu.Unlock()
	if sess.relArenaHead != 0 || len(sess.relArena) != 0 || sess.relArenaDirty {
		t.Fatalf("arena not reset: head=%d len=%d dirty=%v",
			sess.relArenaHead, len(sess.relArena), sess.relArenaDirty)
	}
}

func TestReliableArenaReusesStorageAcrossTicks(t *testing.T) {
	srv, sess, sock := newPoolTestServer(t)
	sess.obs = srv.obs
	h := &Session{sess: sess}
	run := frameRun(rawFrame(32, 1), rawFrame(40, 2), rawFrame(12, 3))
	tick := uint32(0)

	runTick := func() {
		tick++
		srv.BeginTick(tick)
		srv.SendTick(h, run, nil)
		srv.EndTick()
		for sock.out.len() > 0 {
			srv.release(sock.out.pop())
		}
		sess.mu.Lock()
		sess.applyAck(sess.nextSeq)
		sess.mu.Unlock()
		if sess.relArenaHead != 0 || len(sess.relArena) != 0 || sess.relArenaDirty {
			t.Fatalf("arena not reset after ack: head=%d len=%d dirty=%v",
				sess.relArenaHead, len(sess.relArena), sess.relArenaDirty)
		}
	}
	for i := 0; i < 4; i++ {
		runTick()
	}
	if cap(sess.relArena) == 0 {
		t.Fatal("arena did not retain capacity")
	}
	if raceDetectorEnabled {
		return
	}
	allocs := testing.AllocsPerRun(100, runTick)
	if allocs > 0.5 {
		t.Fatalf("reliable tick path allocates %.2f objects, want ~0", allocs)
	}
}

func TestSchedulerDueScratchReused(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(false)
	sock := &socket{out: newOutQueue(16)}
	now := testNow
	const n = 64
	sessions := make([]*session, n)
	for i := 0; i < n; i++ {
		sess := newSession(uint32(i+1), testAddr("203.0.113.150", 46000+i), sock, 1, now)
		s.sessions[sess.id] = sess
		s.ensureSchedDue(sess, now)
		sessions[i] = sess
	}
	s.schedule(now)
	if cap(s.schedDue) < n {
		t.Fatalf("schedDue cap = %d, want >= %d", cap(s.schedDue), n)
	}
	first := &s.schedDue[:cap(s.schedDue)][0]
	for _, sess := range sessions {
		s.schedMu.Lock()
		s.schedSetDueLocked(sess, now)
		s.schedMu.Unlock()
	}
	s.schedule(now)
	if cap(s.schedDue) < n {
		t.Fatalf("schedDue cap after second pass = %d, want >= %d", cap(s.schedDue), n)
	}
	if second := &s.schedDue[:cap(s.schedDue)][0]; second != first {
		t.Fatal("scheduler due scratch was reallocated between passes")
	}
}

// checkArenaAccounting verifies that the dead prefix plus every live inflight
// and pending body accounts for exactly the arena bytes, unless a dropped
// oversized body left a hole that waits for compaction.
func checkArenaAccounting(t *testing.T, sess *session) {
	t.Helper()
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.relArenaDirty {
		return
	}
	live := 0
	q := &sess.inflight
	for i := 0; i < q.len(); i++ {
		live += len(q.at(i).body)
	}
	for _, body := range sess.pendingRel {
		live += len(body)
	}
	if sess.relArenaHead+live != len(sess.relArena) {
		t.Fatalf("arena accounting: head=%d live=%d len=%d cap=%d",
			sess.relArenaHead, live, len(sess.relArena), cap(sess.relArena))
	}
}

func TestReliableArenaCompactionKeepsBodiesIntact(t *testing.T) {
	srv, sess, sock := newPoolTestServer(t)
	sess.obs = srv.obs
	h := &Session{sess: sess}

	framesA := frameRun(rawFrame(90, 1), rawFrame(40, 2))
	framesB := frameRun(rawFrame(120, 3))
	framesC := frameRun(rawFrame(50, 4), rawFrame(60, 5))
	framesD := frameRun(rawFrame(140, 6))
	framesE := frameRun(rawFrame(70, 7))
	framesF := frameRun(rawFrame(900, 8))
	framesG := frameRun(rawFrame(80, 9))

	srv.SendReliable(sess.id, framesA)
	srv.SendReliable(sess.id, framesB)

	emitTick := func(tick uint32, run []byte) [][]byte {
		t.Helper()
		srv.BeginTick(tick)
		srv.SendTick(h, run, nil)
		srv.EndTick()
		return sentReliableBodies(t, srv, sock)
	}
	expectBodies := func(step string, got [][]byte, want ...[]byte) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("%s: got %d bodies, want %d", step, len(got), len(want))
		}
		for i := range want {
			if !bytes.Equal(got[i], want[i]) {
				t.Fatalf("%s: body %d = %x, want %x", step, i, got[i], want[i])
			}
		}
	}
	ack := func(v uint32, at time.Time) {
		t.Helper()
		if _, ok := sess.receive(encodeClientData(sess.id, v, 0, 1, nil, nil, 0), at); !ok {
			t.Fatalf("ack %d rejected", v)
		}
	}

	expectBodies("tick 1", emitTick(1, framesC), framesA, framesB, framesC)
	checkArenaAccounting(t, sess)

	// Remove the first body, then append more pending and tick bodies.
	ack(2, testNow.Add(time.Millisecond))
	srv.SendReliable(sess.id, framesD)
	expectBodies("tick 2", emitTick(2, framesE), framesD, framesE)
	checkArenaAccounting(t, sess)

	// Remove the second body, leaving a dead prefix, then queue a large body
	// so the arena compacts and later outgrows its backing array.
	ack(3, testNow.Add(2*time.Millisecond))
	srv.SendReliable(sess.id, framesF)
	expectBodies("tick 3", emitTick(3, nil), framesF)
	checkArenaAccounting(t, sess)

	// Remove the third body and append across the grown arena. This forces a
	// second compaction while live bodies live in earlier backings.
	ack(4, testNow.Add(3*time.Millisecond))
	srv.SendReliable(sess.id, framesG)
	checkArenaAccounting(t, sess)
	expectBodies("tick 4", emitTick(4, nil), framesG)
	checkArenaAccounting(t, sess)

	// Every remaining inflight body must resend with its original bytes.
	now := testNow.Add(500 * time.Millisecond)
	sess.mu.Lock()
	outs := sess.flushStandalone(now, 4)
	sess.mu.Unlock()
	var resent [][]byte
	var resentSeqs []uint32
	for _, d := range outs {
		_, rels := relsOf(t, d.data)
		for _, rel := range rels {
			resent = append(resent, rel.Body)
			resentSeqs = append(resentSeqs, rel.Seq)
		}
		srv.release(d)
	}
	expectBodies("resend", resent, framesD, framesE, framesF, framesG)
	if !equalSeqs(resentSeqs, []uint32{4, 5, 6, 7}) {
		t.Fatalf("resend seqs = %v, want [4 5 6 7]", resentSeqs)
	}

	// A full ack empties both queues and resets the arena for reuse.
	ack(sess.nextSeq, testNow.Add(510*time.Millisecond))
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.inflight.len() != 0 || len(sess.pendingRel) != 0 || sess.backlog != 0 {
		t.Fatalf("after full ack: inflight=%d pending=%d backlog=%d",
			sess.inflight.len(), len(sess.pendingRel), sess.backlog)
	}
	if sess.relArenaHead != 0 || len(sess.relArena) != 0 || sess.relArenaDirty {
		t.Fatalf("arena not reset after full ack: head=%d len=%d dirty=%v",
			sess.relArenaHead, len(sess.relArena), sess.relArenaDirty)
	}
}

func TestReceiveAckNoAllocs(t *testing.T) {
	sess := newSession(8, testAddr("203.0.113.151", 46001), nil, 1, testNow)
	ack := encodeClientData(sess.id, 0, 0, 1, nil, nil, 0)
	at := testNow
	if _, ok := sess.receive(ack, at); !ok {
		t.Fatal("ack DATA rejected")
	}
	allocs := testing.AllocsPerRun(100, func() {
		at = at.Add(20 * time.Millisecond)
		if _, ok := sess.receive(ack, at); !ok {
			t.Fatal("ack DATA rejected")
		}
	})
	if allocs > 0.5 {
		t.Fatalf("ack-only receive allocates %.2f objects, want ~0", allocs)
	}
}

func TestReceiveReliableIntoNoAllocs(t *testing.T) {
	sess := newSession(9, testAddr("203.0.113.152", 46002), nil, 1, testNow)
	d := encodeClientData(sess.id, 0, 0, 2, []proto.RelMsg{{Seq: 1, Body: moveFrame(1, 1, 0)}}, nil, 0)
	scratch := make([][]byte, 0, 4)
	seq := uint32(1)
	at := testNow
	run := func() {
		binary.LittleEndian.PutUint32(d[proto.DataHdr:], seq)
		seq++
		at = at.Add(20 * time.Millisecond)
		released, ok := sess.receiveInto(d, at, scratch[:0])
		if !ok || len(released) != 1 {
			t.Fatalf("receive ok=%v released=%d", ok, len(released))
		}
		scratch = released[:0]
	}
	run()
	allocs := testing.AllocsPerRun(100, run)
	if allocs > 0.5 {
		t.Fatalf("in-order receive allocates %.2f objects, want ~0", allocs)
	}
}

// BenchmarkReceiveReliable measures inbound DATA carrying one in-order
// reliable frame for an already-joined session through the production scratch
// path.
func BenchmarkReceiveReliable(b *testing.B) {
	sess := newSession(9, testAddr("203.0.113.152", 46002), nil, 1, testNow)
	d := encodeClientData(sess.id, 0, 0, 2, []proto.RelMsg{{Seq: 1, Body: moveFrame(1, 1, 0)}}, nil, 0)
	scratch := make([][]byte, 0, 4)
	seq := uint32(1)
	at := testNow
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		binary.LittleEndian.PutUint32(d[proto.DataHdr:], seq)
		seq++
		at = at.Add(20 * time.Millisecond)
		released, ok := sess.receiveInto(d, at, scratch[:0])
		if !ok {
			b.Fatal("DATA rejected")
		}
		scratch = released[:0]
	}
}

func newHotspotTickServer(tb testing.TB, count int) (*Server, []*Session, []*session, []byte, []byte) {
	tb.Helper()
	srv := &Server{
		now:      func() time.Time { return testNow },
		sessions: make(map[uint32]*session, count),
		byAddr:   make(map[string]*session, count),
		obs:      obs.New(false),
	}
	srv.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: srv, out: newOutQueue(count * 2)}
	srv.sockets = []*socket{sock}
	handles := make([]*Session, count)
	sessions := make([]*session, count)
	for i := 0; i < count; i++ {
		sess := newSession(uint32(i+1), testAddr("203.0.113.70", 45000+i), sock, 1, testNow)
		sess.obs = srv.obs
		handles[i] = &Session{sess: sess}
		sessions[i] = sess
		srv.sessions[sess.id] = sess
		srv.addSessionLocked(sess)
	}
	// One budget frame plus INFO/LEAVE-sized frames model the hotspot
	// broadcast and dense crowd churn that arrive in the same reliable run.
	rel := frameRun(rawFrame(18, 1), rawFrame(30, 2), rawFrame(30, 3))
	unrel := append(stateFrame(100), tickEndFrame()...)
	return srv, handles, sessions, rel, unrel
}

func runHotspotTick(srv *Server, handles []*Session, sessions []*session, sock *socket, rel, unrel []byte, tick uint32) {
	srv.BeginTick(tick)
	for _, h := range handles {
		srv.SendTick(h, rel, unrel)
	}
	srv.EndTick()
	for sock.out.len() > 0 {
		srv.release(sock.out.pop())
	}
	for _, sess := range sessions {
		sess.mu.Lock()
		sess.applyAck(sess.nextSeq)
		sess.mu.Unlock()
	}
}

func TestHotspotReliableTickNoAllocs(t *testing.T) {
	if raceDetectorEnabled {
		t.Skip("race detector GC drops sync.Pool entries, so pool misses dominate allocation counts")
	}
	srv, handles, sessions, rel, unrel := newHotspotTickServer(t, 16)
	sock := srv.sockets[0]
	run := func(tick uint32) {
		runHotspotTick(srv, handles, sessions, sock, rel, unrel, tick)
	}
	run(1199)
	run(1200)
	allocs := testing.AllocsPerRun(100, func() {
		run(1201)
	})
	if allocs > 0.5 {
		t.Fatalf("hotspot tick allocates %.2f objects, want ~0", allocs)
	}
}

// BenchmarkHotspotReliableTick measures the real net.Server SendTick/stageTick
// path for 512 sessions crossing the hotspot tick with one reliable hotspot
// broadcast plus INFO/LEAVE churn and unreliable STATE/TICK_END per session.
func BenchmarkHotspotReliableTick(b *testing.B) {
	const count = 512
	srv, handles, sessions, rel, unrel := newHotspotTickServer(b, count)
	sock := srv.sockets[0]
	for i := 0; i < 2; i++ {
		runHotspotTick(srv, handles, sessions, sock, rel, unrel, uint32(1199+i))
	}
	tick := uint32(1200)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		runHotspotTick(srv, handles, sessions, sock, rel, unrel, tick)
		tick++
	}
}

// BenchmarkScheduleDueBurst measures one scheduler pass that pops 512 sessions
// whose resend deadlines all expire at once, with no due work left to send.
// This is the shape seen 250 ms after the hotspot broadcast.
func BenchmarkScheduleDueBurst(b *testing.B) {
	const count = 512
	srv := newTestServer(nil)
	srv.obs = obs.New(false)
	sock := &socket{out: newOutQueue(16)}
	sessions := make([]*session, count)
	for i := range sessions {
		sess := newSession(uint32(i+1), testAddr("203.0.113.71", 46000+i), sock, 1, testNow)
		sess.obs = srv.obs
		sessions[i] = sess
		srv.sessions[sess.id] = sess
	}
	prepare := func() {
		srv.schedMu.Lock()
		for _, sess := range sessions {
			srv.schedSetDueLocked(sess, testNow)
		}
		srv.schedMu.Unlock()
		srv.schedule(testNow)
	}
	prepare()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		prepare()
	}
}

// BenchmarkReliableFrameChurn measures one session per tick carrying a
// hotspot-sized reliable frame plus INFO/LEAVE churn, with the peer acking the
// previous tick. It exercises the frame-run parser and session arena directly.
func BenchmarkReliableFrameChurn(b *testing.B) {
	srv, sess, sock := newPoolTestServer(b)
	sess.obs = srv.obs
	h := &Session{sess: sess}
	run := frameRun(rawFrame(40, 1), rawFrame(20, 2), rawFrame(16, 3))
	drain := func() {
		for sock.out.len() > 0 {
			srv.release(sock.out.pop())
		}
	}
	for i := uint32(1); i <= 2; i++ {
		srv.BeginTick(i)
		srv.SendTick(h, run, nil)
		srv.EndTick()
		drain()
	}
	sess.mu.Lock()
	sess.applyAck(sess.nextSeq)
	sess.mu.Unlock()

	tick := uint32(2)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		tick++
		srv.BeginTick(tick)
		srv.SendTick(h, run, nil)
		srv.EndTick()
		drain()
		sess.mu.Lock()
		sess.applyAck(sess.nextSeq)
		sess.mu.Unlock()
	}
}
