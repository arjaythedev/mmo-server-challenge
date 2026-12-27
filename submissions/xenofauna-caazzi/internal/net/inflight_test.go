package net

import (
	"sync"
	"testing"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

func checkInflightContiguous(t *testing.T, sess *session) {
	t.Helper()
	q := &sess.inflight
	n := q.len()
	if n < 0 || n != len(q.buf)-q.head {
		t.Fatalf("inflight length mismatch: len=%d buf=%d head=%d", n, len(q.buf), q.head)
	}
	if !sess.closed {
		if got := q.base + uint32(n); got != sess.nextSeq {
			t.Fatalf("inflight range [%d,%d) does not end at nextSeq %d", q.base, got, sess.nextSeq)
		}
	}
	for i := 0; i < n; i++ {
		msg := q.at(i)
		if want := q.base + uint32(i); msg.seq != want {
			t.Fatalf("inflight[%d].seq = %d, want %d", i, msg.seq, want)
		}
	}
}

func inflightSeqsFromOutbounds(t *testing.T, s *Server, outs []outbound) []uint32 {
	t.Helper()
	var got []uint32
	for i := range outs {
		_, rels := relsOf(t, outs[i].data)
		for _, rel := range rels {
			got = append(got, rel.Seq)
		}
		s.release(outs[i])
	}
	return got
}

func drainSeqs(t *testing.T, s *Server, sock *socket) []uint32 {
	t.Helper()
	var outs []outbound
	for sock.out.len() > 0 {
		outs = append(outs, sock.out.pop())
	}
	return inflightSeqsFromOutbounds(t, s, outs)
}

func TestInflightOrderedAcksAndCounters(t *testing.T) {
	s := newTestServer(nil)
	rec := obs.New(true)
	s.obs = rec
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: newOutQueue(256)}
	sess := newSession(1, testAddr("203.0.113.120", 48500), sock, 1, testNow)
	sess.obs = rec
	s.sessions[1] = sess

	const n = 300
	bodies := make([][]byte, n)
	total := 0
	for i := range bodies {
		bodies[i] = []byte("m" + string(rune('a'+i%26)))
		total += len(bodies[i])
	}
	if sess.queueReliable(bodies) {
		t.Fatal("queueReliable overflowed")
	}
	s.BeginTick(1)
	s.SendTick(&Session{sess: sess}, nil, nil)
	s.EndTick()
	for sock.out.len() > 0 {
		s.release(sock.out.pop())
	}
	checkInflightContiguous(t, sess)
	if got := sess.inflight.len(); got != n {
		t.Fatalf("inflight = %d, want %d", got, n)
	}
	if sess.inflight.base != 1 || sess.nextSeq != n+1 || sess.backlog != total {
		t.Fatalf("base/nextSeq/backlog = %d/%d/%d, want 1/%d/%d",
			sess.inflight.base, sess.nextSeq, sess.backlog, n+1, total)
	}

	ack := func(v uint32) {
		t.Helper()
		if _, ok := sess.receive(encodeClientData(sess.id, v, 0, 1, nil, nil, 0),
			testNow.Add(time.Duration(v)*time.Millisecond)); !ok {
			t.Fatalf("ack %d DATA rejected", v)
		}
	}

	// No-op, duplicate and impossible acks must not consume anything.
	ack(0)
	ack(1)
	ack(n + 2)
	if sess.inflight.len() != n || sess.inflight.base != 1 || sess.backlog != total {
		t.Fatalf("no-op acks changed inflight: len=%d base=%d backlog=%d",
			sess.inflight.len(), sess.inflight.base, sess.backlog)
	}

	// Prefix ack: ack=2 removes seq 1 only.
	ack(2)
	checkInflightContiguous(t, sess)
	if sess.inflight.len() != n-1 || sess.inflight.base != 2 {
		t.Fatalf("after ack 2: len=%d base=%d, want %d/2", sess.inflight.len(), sess.inflight.base, n-1)
	}
	if want := total - len(bodies[0]); sess.backlog != want {
		t.Fatalf("backlog after ack 2 = %d, want %d", sess.backlog, want)
	}

	// Duplicate and older acks are harmless.
	ack(2)
	ack(1)
	if sess.inflight.len() != n-1 || sess.inflight.base != 2 {
		t.Fatalf("duplicate ack changed inflight: len=%d base=%d", sess.inflight.len(), sess.inflight.base)
	}

	// Larger partial ack: ack=51 removes seq 2..50.
	ack(51)
	checkInflightContiguous(t, sess)
	if sess.inflight.len() != n-50 || sess.inflight.base != 51 {
		t.Fatalf("after ack 51: len=%d base=%d, want %d/51", sess.inflight.len(), sess.inflight.base, n-50)
	}
	removed := 0
	for i := 1; i < 50; i++ {
		removed += len(bodies[i])
	}
	if want := total - len(bodies[0]) - removed; sess.backlog != want {
		t.Fatalf("backlog after ack 51 = %d, want %d", sess.backlog, want)
	}

	// Full ack clears the rest; a duplicate full ack does nothing.
	ack(n + 1)
	checkInflightContiguous(t, sess)
	if sess.inflight.len() != 0 || sess.backlog != 0 || sess.inflight.base != sess.nextSeq {
		t.Fatalf("after full ack: len=%d base=%d nextSeq=%d backlog=%d",
			sess.inflight.len(), sess.inflight.base, sess.nextSeq, sess.backlog)
	}
	ack(n + 1)
	checkInflightContiguous(t, sess)

	if got := published(s)[obs.CounterReliableAcks]; got != n {
		t.Fatalf("reliable acks counter = %d, want %d", got, n)
	}
}

func TestInflightResendsInSequenceOrder(t *testing.T) {
	s := newTestServer(nil)
	rec := obs.New(true)
	s.obs = rec
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: newOutQueue(256)}
	sess := newSession(2, testAddr("203.0.113.121", 48501), sock, 1, testNow)
	sess.obs = rec
	s.sessions[2] = sess
	now := testNow
	s.now = func() time.Time { return now }

	queueTick := func(tick uint32, bodies ...[]byte) {
		t.Helper()
		if sess.queueReliable(bodies) {
			t.Fatal("queueReliable overflowed")
		}
		s.BeginTick(tick)
		s.SendTick(&Session{sess: sess}, nil, nil)
		s.EndTick()
		for sock.out.len() > 0 {
			s.release(sock.out.pop())
		}
	}

	// Three batches with staggered sentAt times: seq 1-2 at t0, 3-4 at
	// t0+100ms, 5 at t0+200ms.
	queueTick(1, []byte("a1"), []byte("a2"))
	now = testNow.Add(100 * time.Millisecond)
	queueTick(2, []byte("b1"), []byte("b2"))
	now = testNow.Add(200 * time.Millisecond)
	queueTick(3, []byte("c1"))
	checkInflightContiguous(t, sess)

	flush := func(at time.Time) []uint32 {
		t.Helper()
		return inflightSeqsFromOutbounds(t, s, sess.flushStandalone(at, 3))
	}

	// Only seq 1-2 are due at t0+250ms.
	if got := flush(testNow.Add(250 * time.Millisecond)); !equalSeqs(got, []uint32{1, 2}) {
		t.Fatalf("resend at +250ms = %v, want [1 2]", got)
	}
	// seq 1-2 were just refreshed, so only seq 3-4 are due at +350ms.
	if got := flush(testNow.Add(350 * time.Millisecond)); !equalSeqs(got, []uint32{3, 4}) {
		t.Fatalf("resend at +350ms = %v, want [3 4]", got)
	}
	// Now only seq 5 is due at +450ms.
	if got := flush(testNow.Add(450 * time.Millisecond)); !equalSeqs(got, []uint32{5}) {
		t.Fatalf("resend at +450ms = %v, want [5]", got)
	}

	// A larger due run packs across multiple DATA datagrams but still arrives
	// in ascending sequence order.
	now = testNow.Add(500 * time.Millisecond)
	batch := make([][]byte, 30)
	for i := range batch {
		batch[i] = make([]byte, 100)
		batch[i][0] = byte(i)
	}
	queueTick(4, batch...)
	checkInflightContiguous(t, sess)
	outs := sess.flushStandalone(now.Add(resendAfter), 4)
	if len(outs) < 2 {
		t.Fatalf("multi-message resend emitted %d datagrams, want multiple", len(outs))
	}
	got := inflightSeqsFromOutbounds(t, s, outs)
	want := make([]uint32, 35)
	for i := range want {
		want[i] = uint32(1 + i)
	}
	if !equalSeqs(got, want) {
		t.Fatalf("multi-datagram resend seqs = %v, want %v", got, want)
	}
	if ct := published(s)[obs.CounterReliableResends]; ct != 40 {
		t.Fatalf("reliable resends counter = %d, want 40", ct)
	}
}

func TestInflightOversizedBodiesDoNotCreateGaps(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: newOutQueue(16)}
	sess := newSession(3, testAddr("203.0.113.122", 48502), sock, 1, testNow)
	sess.obs = s.obs
	s.sessions[3] = sess

	small1 := []byte("a")
	small2 := []byte("b")
	oversized := make([]byte, maxPayload) // encodedRelLen adds RelHdr > maxPayload
	if sess.queueReliable([][]byte{small1, oversized, small2}) {
		t.Fatal("queueReliable overflowed")
	}
	s.BeginTick(1)
	s.SendTick(&Session{sess: sess}, nil, nil)
	s.EndTick()
	if got := drainSeqs(t, s, sock); !equalSeqs(got, []uint32{1, 2}) {
		t.Fatalf("tick seqs = %v, want [1 2] with oversized body skipped", got)
	}
	checkInflightContiguous(t, sess)
	if sess.nextSeq != 3 || sess.inflight.len() != 2 || sess.backlog != len(small1)+len(small2) {
		t.Fatalf("nextSeq/inflight/backlog = %d/%d/%d, want 3/2/%d",
			sess.nextSeq, sess.inflight.len(), sess.backlog, len(small1)+len(small2))
	}

	// Ack seq 1, then send another small body: it must get seq 3 and append
	// contiguously after seq 2.
	if _, ok := sess.receive(encodeClientData(3, 2, 0, 1, nil, nil, 0), testNow.Add(time.Millisecond)); !ok {
		t.Fatal("ack 2 rejected")
	}
	if overflow := sess.queueReliable([][]byte{[]byte("c")}); overflow {
		t.Fatal("queueReliable overflowed")
	}
	s.BeginTick(2)
	s.SendTick(&Session{sess: sess}, nil, nil)
	s.EndTick()
	if got := drainSeqs(t, s, sock); !equalSeqs(got, []uint32{3}) {
		t.Fatalf("second tick seqs = %v, want [3]", got)
	}
	checkInflightContiguous(t, sess)
	if sess.inflight.base != 2 || sess.inflight.len() != 2 || sess.inflight.at(1).seq != 3 {
		t.Fatalf("after append: base=%d len=%d last=%d, want 2/2/3",
			sess.inflight.base, sess.inflight.len(), sess.inflight.at(1).seq)
	}

	// Standalone pending flush must skip oversized bodies the same way.
	sess2 := newSession(4, testAddr("203.0.113.123", 48503), sock, 1, testNow)
	sess2.obs = s.obs
	if sess2.queueReliable([][]byte{small1, make([]byte, maxPayload), small2}) {
		t.Fatal("queueReliable overflowed")
	}
	outs := sess2.flushStandalone(testNow, 0)
	if got := inflightSeqsFromOutbounds(t, s, outs); !equalSeqs(got, []uint32{1, 2}) {
		t.Fatalf("standalone seqs = %v, want [1 2]", got)
	}
	checkInflightContiguous(t, sess2)
	if sess2.nextSeq != 3 || sess2.inflight.len() != 2 {
		t.Fatalf("standalone nextSeq/inflight = %d/%d, want 3/2", sess2.nextSeq, sess2.inflight.len())
	}
}

func TestInflightClearsBodyReferences(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: newOutQueue(16)}
	sess := newSession(5, testAddr("203.0.113.124", 48504), sock, 1, testNow)
	sess.obs = s.obs
	s.sessions[5] = sess
	if sess.queueReliable([][]byte{[]byte("one"), []byte("two"), []byte("three"), []byte("four")}) {
		t.Fatal("queueReliable overflowed")
	}
	s.BeginTick(1)
	s.SendTick(&Session{sess: sess}, nil, nil)
	s.EndTick()
	for sock.out.len() > 0 {
		s.release(sock.out.pop())
	}

	q := &sess.inflight
	backing := q.buf
	if len(backing) != 4 || q.head != 0 {
		t.Fatalf("buffer setup: len=%d head=%d, want 4/0", len(backing), q.head)
	}
	// Ack seq 1 only: slot 0 must be cleared while slot 1 stays live.
	if _, ok := sess.receive(encodeClientData(5, 2, 0, 1, nil, nil, 0), testNow.Add(time.Millisecond)); !ok {
		t.Fatal("ack 2 rejected")
	}
	if backing[0].body != nil || !backing[0].sentAt.IsZero() || backing[0].seq != 0 {
		t.Fatalf("popped slot retained data: %+v", backing[0])
	}
	if len(backing[1].body) == 0 {
		t.Fatal("live slot 1 was cleared")
	}
	// Full ack clears every remaining slot even though the backing array is
	// reused by the queue.
	if _, ok := sess.receive(encodeClientData(5, 5, 0, 1, nil, nil, 0), testNow.Add(2*time.Millisecond)); !ok {
		t.Fatal("ack 5 rejected")
	}
	if q.len() != 0 || sess.backlog != 0 {
		t.Fatalf("after full ack: len=%d backlog=%d", q.len(), sess.backlog)
	}
	for i := range backing {
		if backing[i].body != nil || !backing[i].sentAt.IsZero() || backing[i].seq != 0 {
			t.Fatalf("backing slot %d retained data after ack: %+v", i, backing[i])
		}
	}

	// Closing a session releases inflight and pending reliable bodies.
	sess2 := newSession(6, testAddr("203.0.113.125", 48505), sock, 1, testNow)
	sess2.obs = s.obs
	sess2.queueReliable([][]byte{[]byte("x"), []byte("y")})
	s.BeginTick(2)
	s.SendTick(&Session{sess: sess2}, nil, nil)
	s.EndTick()
	for sock.out.len() > 0 {
		s.release(sock.out.pop())
	}
	backing2 := sess2.inflight.buf
	if len(backing2) != 2 || len(sess2.inflight.buf) != 2 {
		t.Fatalf("sess2 setup: inflight len=%d", len(sess2.inflight.buf))
	}
	sess2.queueReliable([][]byte{[]byte("pending")})
	if !sess2.markClosed() {
		t.Fatal("markClosed returned false on open session")
	}
	if sess2.inflight.len() != 0 || sess2.inflight.buf != nil {
		t.Fatalf("closed session retained inflight: len=%d buf=%v", sess2.inflight.len(), sess2.inflight.buf)
	}
	for i := range backing2 {
		if backing2[i].body != nil || !backing2[i].sentAt.IsZero() {
			t.Fatalf("closed backing slot %d retained data: %+v", i, backing2[i])
		}
	}
	if len(sess2.pendingRel) != 0 || sess2.backlog != 0 {
		t.Fatalf("closed session retained pending/backlog: %d/%d", len(sess2.pendingRel), sess2.backlog)
	}
}

func TestInflightConcurrentAckAndFlush(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(false)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: newOutQueue(8192)}
	sess := newSession(7, testAddr("203.0.113.126", 48506), sock, 1, testNow)
	sess.obs = s.obs
	s.sessions[7] = sess

	var wg sync.WaitGroup
	wg.Add(3)

	go func() {
		defer wg.Done()
		for i := 0; i < 300; i++ {
			body := []byte{byte(i), byte(i >> 8)}
			sess.mu.Lock()
			seq := sess.nextSeq
			sess.nextSeq++
			sess.inflight.append(seq, body, testNow)
			sess.backlog += len(body)
			sess.mu.Unlock()
		}
	}()

	go func() {
		defer wg.Done()
		for i := 0; i < 300; i++ {
			sess.mu.Lock()
			ack := sess.nextSeq
			sess.mu.Unlock()
			if _, ok := sess.receive(encodeClientData(7, ack, 0, 1, nil, nil, 0),
				testNow.Add(time.Duration(i)*20*time.Millisecond)); !ok {
				t.Errorf("ack %d rejected", ack)
				return
			}
		}
	}()

	go func() {
		defer wg.Done()
		for i := 0; i < 200; i++ {
			now := testNow.Add(time.Duration(i) * 10 * time.Millisecond)
			sess.mu.Lock()
			_ = sess.hasDueResendLocked(now)
			out := sess.flushStandalone(now, 0)
			sess.mu.Unlock()
			for _, d := range out {
				s.release(d)
			}
		}
	}()

	wg.Wait()
	for sock.out.len() > 0 {
		s.release(sock.out.pop())
	}
	sess.mu.Lock()
	checkInflightContiguous(t, sess)
	if sess.backlog < 0 {
		t.Fatalf("backlog = %d, want non-negative", sess.backlog)
	}
	sess.mu.Unlock()
}
