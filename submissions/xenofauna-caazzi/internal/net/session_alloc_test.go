package net

import (
	"testing"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

func newPoolTestServer(tb testing.TB) (*Server, *session, *socket) {
	tb.Helper()
	srv := &Server{
		now:      func() time.Time { return testNow },
		sessions: make(map[uint32]*session),
		byAddr:   make(map[string]*session),
		obs:      obs.New(false),
	}
	srv.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: srv, out: newOutQueue(8)}
	srv.sockets = []*socket{sock}
	sess := newSession(1, testAddr("203.0.113.70", 45000), sock, 1, testNow)
	srv.sessions[sess.id] = sess
	srv.addSessionLocked(sess)
	return srv, sess, sock
}

// TestSendTickReusesStaged proves the staged datagram slice keeps its backing
// storage between ticks instead of being rebuilt from scratch.
func TestSendTickReusesStaged(t *testing.T) {
	srv, sess, sock := newPoolTestServer(t)
	h := &Session{sess: sess}
	frames := stateFrame(1000)

	run := func(tick uint32) []outbound {
		srv.BeginTick(tick)
		srv.SendTick(h, nil, frames)
		srv.EndTick()
		var out []outbound
		for sock.out.len() > 0 {
			out = append(out, sock.out.pop())
		}
		return out
	}

	out := run(1)
	if len(out) != 1 {
		t.Fatalf("SendTick emitted %d datagrams, want 1", len(out))
	}
	stagedPtr := &sess.staged[:cap(sess.staged)][0]
	for _, d := range out {
		srv.release(d)
	}

	out = run(2)
	if len(out) != 1 {
		t.Fatalf("second SendTick emitted %d datagrams, want 1", len(out))
	}
	if got := &sess.staged[:cap(sess.staged)][0]; got != stagedPtr {
		t.Fatal("staged outbound slice was reallocated")
	}
	for _, d := range out {
		srv.release(d)
	}
}

// TestSendTickNoAllocs keeps a single-segment tick on the steady-state path.
// A sync.Pool miss after the test harness GC costs at most one object on the
// first iteration, so the average stays far below one.
func TestSendTickNoAllocs(t *testing.T) {
	srv, sess, sock := newPoolTestServer(t)
	h := &Session{sess: sess}
	frames := stateFrame(1000)
	run := func(tick uint32) {
		srv.BeginTick(tick)
		srv.SendTick(h, nil, frames)
		srv.EndTick()
		for sock.out.len() > 0 {
			srv.release(sock.out.pop())
		}
	}
	run(1)
	run(2)

	allocs := testing.AllocsPerRun(200, func() {
		run(3)
	})
	if allocs > 0.5 {
		t.Fatalf("SendTick allocates %.2f objects per tick, want ~0", allocs)
	}
}

func BenchmarkSendTick(b *testing.B) {
	srv, sess, sock := newPoolTestServer(b)
	h := &Session{sess: sess}
	frames := stateFrame(1000)
	run := func(tick uint32) {
		srv.BeginTick(tick)
		srv.SendTick(h, nil, frames)
		srv.EndTick()
		for sock.out.len() > 0 {
			srv.release(sock.out.pop())
		}
	}
	run(1)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		run(uint32(i))
	}
}
