package net

import (
	"context"
	"sync"
	"testing"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

func checkHeapIdx(t *testing.T, s *Server) {
	t.Helper()
	seen := make(map[*session]bool, len(s.schedHeap))
	for i, e := range s.schedHeap {
		if e.sess.schedIdx != i {
			t.Fatalf("heap entry %d for session %d has schedIdx %d", i, e.sess.id, e.sess.schedIdx)
		}
		if seen[e.sess] {
			t.Fatalf("session %d appears twice in scheduler heap", e.sess.id)
		}
		seen[e.sess] = true
	}
}

func TestSchedHeapInsertDecreaseRemovePop(t *testing.T) {
	s := &Server{}
	mk := func(id uint32, due time.Time) *session {
		sess := newSession(id, testAddr("203.0.113.100", 46000+int(id)), nil, uint64(id), testNow)
		s.schedMu.Lock()
		s.schedSetDueLocked(sess, due)
		s.schedMu.Unlock()
		return sess
	}

	a := mk(1, testNow.Add(300*time.Millisecond))
	b := mk(2, testNow.Add(100*time.Millisecond))
	c := mk(3, testNow.Add(200*time.Millisecond))

	s.schedMu.Lock()
	checkHeapIdx(t, s)
	if len(s.schedHeap) != 3 {
		s.schedMu.Unlock()
		t.Fatalf("heap has %d entries, want 3", len(s.schedHeap))
	}
	if root := s.schedHeap[0].sess; root != b {
		s.schedMu.Unlock()
		t.Fatalf("heap root = %d, want session b", root.id)
	}
	s.schedEnsureDueLocked(a, testNow.Add(50*time.Millisecond))
	checkHeapIdx(t, s)
	if s.schedHeap[0].sess != a {
		s.schedMu.Unlock()
		t.Fatalf("root after decrease = %d, want session a", s.schedHeap[0].sess.id)
	}
	if !s.schedRemoveLocked(c) {
		s.schedMu.Unlock()
		t.Fatal("remove of present session returned false")
	}
	checkHeapIdx(t, s)
	if c.schedIdx != -1 {
		s.schedMu.Unlock()
		t.Fatalf("removed session schedIdx = %d, want -1", c.schedIdx)
	}
	popped := s.schedPopDueLocked(testNow.Add(100*time.Millisecond), nil)
	checkHeapIdx(t, s)
	s.schedMu.Unlock()

	if len(popped) != 2 || popped[0].sess != a || popped[1].sess != b {
		t.Fatalf("popped = %v, want [a b]", []uint32{poppedID(popped, 0), poppedID(popped, 1)})
	}
	if a.schedIdx != -1 || b.schedIdx != -1 {
		t.Fatalf("popped schedIdx a=%d b=%d, want -1/-1", a.schedIdx, b.schedIdx)
	}
	if len(s.schedHeap) != 0 {
		t.Fatalf("heap has %d entries after popping all due, want 0", len(s.schedHeap))
	}

	// Reusing popped sessions must not leave stale schedIdx state.
	s.schedMu.Lock()
	s.schedSetDueLocked(a, testNow.Add(500*time.Millisecond))
	s.schedSetDueLocked(b, testNow.Add(400*time.Millisecond))
	checkHeapIdx(t, s)
	if s.schedHeap[0].sess != b {
		s.schedMu.Unlock()
		t.Fatalf("root after reinsert = %d, want session b", s.schedHeap[0].sess.id)
	}
	popped = s.schedPopDueLocked(testNow.Add(600*time.Millisecond), popped[:0])
	s.schedMu.Unlock()
	if len(popped) != 2 || popped[0].sess != b || popped[1].sess != a {
		t.Fatalf("second pop order = [%d %d], want [b a]", poppedID(popped, 0), poppedID(popped, 1))
	}
	for _, e := range popped {
		if e.sess.schedIdx != -1 {
			t.Fatalf("popped session %d schedIdx = %d, want -1", e.sess.id, e.sess.schedIdx)
		}
	}
	if len(s.schedHeap) != 0 {
		t.Fatalf("heap has %d entries after second pop, want 0", len(s.schedHeap))
	}
}

func poppedID(entries []schedEntry, i int) uint32 {
	if i >= len(entries) {
		return 0
	}
	return entries[i].sess.id
}

func TestSchedulerTimeoutClosesIdleSession(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	addr := testAddr("203.0.113.101", 46101)
	const nonce = uint64(55)
	cookie := s.cookieFor(addr, nonce, testNow)
	id, ok := s.connect(nil, addr, nonce, cookie, testNow)
	if !ok {
		t.Fatal("connect rejected")
	}
	sess := s.lookup(id)

	s.schedMu.Lock()
	if len(s.schedHeap) != 1 || sess.schedIdx != 0 {
		s.schedMu.Unlock()
		t.Fatal("connect did not register session in scheduler heap")
	}
	due := s.schedHeap[0].due
	s.schedMu.Unlock()
	if !due.Equal(testNow.Add(sessionTimeout)) {
		t.Fatalf("initial timeout due = %v, want %v", due, testNow.Add(sessionTimeout))
	}

	// Exactly at the timeout boundary the session stays alive.
	s.schedule(testNow.Add(sessionTimeout))
	if s.lookup(id) == nil {
		t.Fatal("session closed at exact timeout boundary")
	}
	sess.mu.Lock()
	closed := sess.closed
	sess.mu.Unlock()
	if closed {
		t.Fatal("session marked closed at exact timeout boundary")
	}

	s.schedule(testNow.Add(sessionTimeout + time.Millisecond))
	if s.lookup(id) != nil {
		t.Fatal("timed-out session still indexed")
	}
	sess.mu.Lock()
	closed = sess.closed
	sess.mu.Unlock()
	if !closed {
		t.Fatal("timed-out session not marked closed")
	}
	s.schedMu.Lock()
	heapLen := len(s.schedHeap)
	s.schedMu.Unlock()
	if heapLen != 0 || sess.schedIdx != -1 {
		t.Fatalf("timed-out session left in heap: len=%d idx=%d", heapLen, sess.schedIdx)
	}
	if got := published(s)[obs.CounterReliableTimeouts]; got != 1 {
		t.Fatalf("reliable timeouts = %d, want 1", got)
	}
}

func TestSchedulerResendDeadlineAndAck(t *testing.T) {
	s := newTestServer(nil)
	sock := &socket{out: newOutQueue(8)}
	sess := newSession(1, testAddr("203.0.113.102", 46102), sock, 1, testNow)
	s.sessions[1] = sess

	s.SendReliable(1, proto.AppendWelcome(nil, 1, 1, 0, 0, "n"))
	s.schedule(testNow)
	if sock.out.len() != 1 {
		t.Fatalf("initial flush emitted %d datagrams, want 1", sock.out.len())
	}
	first := sock.out.pop()
	if h, rels := relsOf(t, first.data); h.Session != 1 || !equalSeqs(seqs(rels), []uint32{1}) {
		t.Fatalf("initial datagram session=%d seqs=%v, want 1/[1]", h.Session, seqs(rels))
	}
	s.release(first)

	s.schedMu.Lock()
	if len(s.schedHeap) != 1 || sess.schedIdx != 0 {
		s.schedMu.Unlock()
		t.Fatal("session not reinserted after initial flush")
	}
	due := s.schedHeap[0].due
	s.schedMu.Unlock()
	if !due.Equal(testNow.Add(resendAfter)) {
		t.Fatalf("resend due = %v, want %v", due, testNow.Add(resendAfter))
	}

	s.schedule(testNow.Add(resendAfter - time.Millisecond))
	if sock.out.len() != 0 {
		t.Fatal("resend fired before the 250 ms deadline")
	}
	s.schedule(testNow.Add(resendAfter))
	if sock.out.len() != 1 {
		t.Fatalf("resend at deadline emitted %d datagrams, want 1", sock.out.len())
	}
	resend := sock.out.pop()
	if _, rels := relsOf(t, resend.data); !equalSeqs(seqs(rels), []uint32{1}) {
		t.Fatalf("resend seqs = %v, want [1]", seqs(rels))
	}
	s.release(resend)

	s.schedMu.Lock()
	due = s.schedHeap[0].due
	s.schedMu.Unlock()
	if !due.Equal(testNow.Add(2 * resendAfter)) {
		t.Fatalf("next resend due = %v, want %v", due, testNow.Add(2*resendAfter))
	}

	after := testNow.Add(resendAfter + 10*time.Millisecond)
	if _, ok := sess.receive(encodeClientData(1, 2, 0, 2, nil, nil, 0), after); !ok {
		t.Fatal("ack DATA rejected")
	}
	s.schedule(testNow.Add(2 * resendAfter))
	if sock.out.len() != 0 {
		t.Fatal("acked message was resent")
	}
	s.schedMu.Lock()
	due = s.schedHeap[0].due
	s.schedMu.Unlock()
	if want := after.Add(sessionTimeout); !due.Equal(want) {
		t.Fatalf("idle deadline after ack = %v, want %v", due, want)
	}
}

func TestSchedulerFlushesPendingOutsideGather(t *testing.T) {
	s := newTestServer(nil)
	sock := &socket{out: newOutQueue(8)}
	sess := newSession(7, testAddr("203.0.113.103", 46103), sock, 1, testNow)
	s.sessions[7] = sess

	s.SendReliable(7, proto.AppendWelcome(nil, 7, 2, 0, 0, "pending"))
	s.schedMu.Lock()
	if len(s.schedHeap) != 1 || s.schedHeap[0].due.After(testNow) {
		s.schedMu.Unlock()
		t.Fatal("SendReliable did not schedule session due now")
	}
	s.schedMu.Unlock()

	s.schedule(testNow)
	if sock.out.len() != 1 {
		t.Fatalf("schedule emitted %d datagrams, want 1", sock.out.len())
	}
	d := sock.out.pop()
	if h, rels := relsOf(t, d.data); h.Session != 7 || !equalSeqs(seqs(rels), []uint32{1}) {
		t.Fatalf("datagram session=%d seqs=%v, want 7/[1]", h.Session, seqs(rels))
	}
	s.release(d)
	sess.mu.Lock()
	pending, inflight := len(sess.pendingRel), sess.inflight.len()
	sess.mu.Unlock()
	if pending != 0 || inflight != 1 {
		t.Fatalf("pending/inflight = %d/%d, want 0/1", pending, inflight)
	}
}

func TestSchedulerClosedSessionRemovedAndSkipped(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	sock := &socket{out: newOutQueue(8)}
	sess := newSession(9, testAddr("203.0.113.104", 46104), sock, 1, testNow)
	s.sessions[9] = sess
	s.byAddr[sess.addrKey] = sess

	s.SendReliable(9, proto.AppendWelcome(nil, 9, 1, 0, 0, "n"))
	s.closeSession(sess, false)

	s.schedMu.Lock()
	heapLen := len(s.schedHeap)
	s.schedMu.Unlock()
	if heapLen != 0 || sess.schedIdx != -1 {
		t.Fatalf("closed session left in heap: len=%d idx=%d", heapLen, sess.schedIdx)
	}
	s.schedule(testNow.Add(sessionTimeout + time.Second))
	if sock.out.len() != 0 {
		t.Fatal("schedule emitted for a closed session")
	}
	if got := published(s)[obs.CounterReliableTimeouts]; got != 0 {
		t.Fatalf("closed session counted as timeout: %d", got)
	}
}

func TestSchedulerReliableGaugesSweep(t *testing.T) {
	rec := obs.New(true)
	s := newTestServer(nil)
	s.obs = rec
	sock := &socket{out: newOutQueue(8)}
	sess := newSession(3, testAddr("203.0.113.105", 46105), sock, 1, testNow)
	s.sessions[3] = sess

	s.SendReliable(3, proto.AppendWelcome(nil, 3, 1, 0, 0, "gauge"))
	s.schedule(testNow) // initial sweep
	gauges := rec.Latest().Gauges
	if gauges[obs.GaugeReliableBacklogBytes] <= 0 {
		t.Fatalf("backlog gauge = %d, want positive", gauges[obs.GaugeReliableBacklogBytes])
	}

	// The next sweep is one gaugeSweepInterval later; it observes the inflight
	// message sent at testNow before resending it.
	s.schedule(testNow.Add(gaugeSweepInterval))
	gauges = rec.Latest().Gauges
	if gauges[obs.GaugeReliableBacklogBytes] <= 0 {
		t.Fatalf("backlog gauge after sweep = %d, want positive", gauges[obs.GaugeReliableBacklogBytes])
	}
	if gauges[obs.GaugeReliableOldestMs] < 900 {
		t.Fatalf("oldest gauge = %d ms, want roughly 1000 ms", gauges[obs.GaugeReliableOldestMs])
	}
	for sock.out.len() > 0 {
		s.release(sock.out.pop())
	}
}

func TestSchedulerConcurrentWithSessionOps(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: newOutQueue(256)}
	s.sockets = []*socket{sock}

	const nSessions = 6
	sessions := make([]*session, 0, nSessions)
	for i := 0; i < nSessions; i++ {
		addr := testAddr("203.0.113.210", 48100+i)
		nonce := uint64(i + 1)
		cookie := s.cookieFor(addr, nonce, testNow)
		id, ok := s.connect(sock, addr, nonce, cookie, testNow)
		if !ok {
			t.Fatalf("connect %d rejected", i)
		}
		sessions = append(sessions, s.lookup(id))
	}

	ctx, cancel := context.WithCancel(context.Background())
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		for {
			d, ok := sock.out.waitPop(ctx)
			if !ok {
				for {
					d, ok = sock.out.tryPop()
					if !ok {
						return
					}
					s.release(d)
				}
			}
			s.release(d)
		}
	}()

	var ops sync.WaitGroup
	ops.Add(4)

	// Scheduler advances through resend deadlines and the 5 s timeout.
	go func() {
		defer ops.Done()
		for i := 0; i < 400; i++ {
			s.schedule(testNow.Add(time.Duration(i) * 20 * time.Millisecond))
		}
	}()

	// Tick gather and commit path.
	go func() {
		defer ops.Done()
		unrel := stateFrame(8)
		for i := 0; i < 200; i++ {
			s.BeginTick(uint32(i + 1))
			for _, sess := range sessions {
				s.SendTick(&Session{sess: sess}, nil, unrel)
			}
			s.EndTick()
			if i%5 == 0 {
				s.SendReliable(sessions[i%nSessions].id, proto.AppendWelcome(nil, 1, uint32(i), 0, 0, "n"))
			}
		}
	}()

	// Reliable traffic and inbound ack/frame processing.
	go func() {
		defer ops.Done()
		for i := 0; i < 500; i++ {
			sess := sessions[i%nSessions]
			s.SendReliable(sess.id, proto.AppendWelcome(nil, 1, uint32(i), 0, 0, "n"))
			d := encodeClientData(sess.id, uint32(i%5+1), 0, 1,
				[]proto.RelMsg{{Seq: 1, Body: helloFrame("x")}}, nil, 0)
			sess.receive(d, testNow.Add(time.Duration(i)*time.Millisecond))
		}
	}()

	// Session closes, replacements and reconnects.
	go func() {
		defer ops.Done()
		for i := 0; i < 100; i++ {
			s.closeSession(sessions[i%nSessions], false)
			addr := testAddr("203.0.113.211", 49100+i)
			nonce := uint64(1000 + i)
			cookie := s.cookieFor(addr, nonce, testNow)
			id, ok := s.connect(sock, addr, nonce, cookie, testNow)
			if !ok {
				continue
			}
			if sess := s.lookup(id); sess != nil {
				s.SendReliable(id, proto.AppendWelcome(nil, 2, uint32(i), 0, 0, "r"))
				if i%3 == 0 {
					s.closeSession(sess, false)
				}
			}
		}
	}()

	ops.Wait()
	cancel()
	<-drained
}
