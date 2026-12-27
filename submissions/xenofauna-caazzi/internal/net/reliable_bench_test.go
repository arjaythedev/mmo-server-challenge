package net

import "testing"

// BenchmarkReliableTickAck measures one steady-state reliable tick for one
// session: queue eight INFO-sized bodies, stage a tick datagram, scan the
// inflight queue for the next resend deadline and apply the peer's cumulative
// ack. It exercises the paths changed when inflight moved from a map to an
// ascending queue.
func BenchmarkReliableTickAck(b *testing.B) {
	srv, sess, sock := newPoolTestServer(b)
	h := &Session{sess: sess}
	bodies := make([][]byte, 8)
	for i := range bodies {
		bodies[i] = make([]byte, 64)
	}
	now := testNow

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if sess.queueReliable(bodies) {
			b.Fatal("queueReliable overflowed")
		}
		srv.BeginTick(uint32(i + 1))
		srv.SendTick(h, nil, nil)
		srv.EndTick()
		for sock.out.len() > 0 {
			srv.release(sock.out.pop())
		}

		sess.mu.Lock()
		_ = srv.nextSchedDueLocked(sess, now)
		sess.applyAck(sess.nextSeq)
		sess.mu.Unlock()
	}
}

// BenchmarkReliableResendFlush measures a standalone pass that retransmits
// eight due reliable bodies in sequence order.
func BenchmarkReliableResendFlush(b *testing.B) {
	srv, sess, sock := newPoolTestServer(b)
	h := &Session{sess: sess}
	bodies := make([][]byte, 8)
	for i := range bodies {
		bodies[i] = make([]byte, 64)
	}
	if sess.queueReliable(bodies) {
		b.Fatal("queueReliable overflowed")
	}
	srv.BeginTick(1)
	srv.SendTick(h, nil, nil)
	srv.EndTick()
	for sock.out.len() > 0 {
		srv.release(sock.out.pop())
	}

	now := testNow
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		now = now.Add(resendAfter)
		sess.mu.Lock()
		outs := sess.flushStandalone(now, 1)
		sess.mu.Unlock()
		for _, d := range outs {
			srv.release(d)
		}
	}
}
