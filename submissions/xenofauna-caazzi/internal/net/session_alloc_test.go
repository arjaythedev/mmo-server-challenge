package net

import (
	"testing"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

func newPoolTestSession(tb testing.TB, id uint32) (*session, *Server) {
	tb.Helper()
	srv := &Server{obs: obs.New(false)}
	srv.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: srv}
	sess := newSession(id, testAddr("203.0.113.70", 45000+int(id)), sock, uint64(id), testNow)
	return sess, srv
}

// TestFlushTickReusesScratch proves the tick packer keeps its segment, body,
// chunk and outbound buffers between ticks instead of rebuilding them.
func TestFlushTickReusesScratch(t *testing.T) {
	sess, srv := newPoolTestSession(t, 1)
	frames := stateFrame(1000)
	sess.pendingUnrel = append(sess.pendingUnrel, frames...)

	out := sess.flushTick(1, testNow)
	if len(out) != 1 {
		t.Fatalf("flushTick emitted %d datagrams, want 1", len(out))
	}
	bodyPtr := &sess.tickBodies[0][:cap(sess.tickBodies[0])][0]
	segPtr := &sess.tickSegs[:cap(sess.tickSegs)][0]
	outPtr := &sess.tickOut[:cap(sess.tickOut)][0]
	unrelPtr := &sess.pendingUnrel[:cap(sess.pendingUnrel)][0]
	for _, d := range out {
		srv.release(d)
	}

	sess.pendingUnrel = append(sess.pendingUnrel[:0], frames...)
	out = sess.flushTick(2, testNow)
	if len(out) != 1 {
		t.Fatalf("second flushTick emitted %d datagrams, want 1", len(out))
	}
	if got := &sess.tickBodies[0][:cap(sess.tickBodies[0])][0]; got != bodyPtr {
		t.Fatal("segment body buffer was reallocated")
	}
	if got := &sess.tickSegs[:cap(sess.tickSegs)][0]; got != segPtr {
		t.Fatal("segment slice was reallocated")
	}
	if got := &sess.tickOut[:cap(sess.tickOut)][0]; got != outPtr {
		t.Fatal("outbound slice was reallocated")
	}
	if got := &sess.pendingUnrel[:cap(sess.pendingUnrel)][0]; got != unrelPtr {
		t.Fatal("unreliable frame buffer was reallocated")
	}
	for _, d := range out {
		srv.release(d)
	}
}

// TestFlushTickNoAllocs keeps a single-segment tick on the steady-state path.
// A sync.Pool miss after the test harness GC costs at most one object on the
// first iteration, so the average stays far below one.
func TestFlushTickNoAllocs(t *testing.T) {
	sess, srv := newPoolTestSession(t, 2)
	frames := stateFrame(1000)
	sess.pendingUnrel = append(sess.pendingUnrel, frames...)
	for _, d := range sess.flushTick(1, testNow) {
		srv.release(d)
	}
	sess.pendingUnrel = append(sess.pendingUnrel[:0], frames...)
	for _, d := range sess.flushTick(2, testNow) {
		srv.release(d)
	}

	allocs := testing.AllocsPerRun(200, func() {
		sess.pendingUnrel = append(sess.pendingUnrel[:0], frames...)
		for _, d := range sess.flushTick(3, testNow) {
			srv.release(d)
		}
	})
	if allocs > 0.5 {
		t.Fatalf("flushTick allocates %.2f objects per call, want ~0", allocs)
	}
}

func BenchmarkFlushTick(b *testing.B) {
	sess, srv := newPoolTestSession(b, 3)
	frames := stateFrame(1000)
	sess.pendingUnrel = append(sess.pendingUnrel, frames...)
	for _, d := range sess.flushTick(1, testNow) {
		srv.release(d)
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		sess.pendingUnrel = append(sess.pendingUnrel[:0], frames...)
		for _, d := range sess.flushTick(uint32(i), testNow) {
			srv.release(d)
		}
	}
}
