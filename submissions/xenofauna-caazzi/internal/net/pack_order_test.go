package net

import (
	"testing"

	"xenofauna/internal/proto"
)

// TestEndTickStableSocketOrder checks that a socket's datagrams leave in the
// session append order on every tick, regardless of map order or worker count,
// and that closing a session does not reshuffle the survivors.
func TestEndTickStableSocketOrder(t *testing.T) {
	s := newTestServer(nil)
	s.packWorkers = 4
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, 128)}
	s.sockets = []*socket{sock}
	s.packLists = make([][]*session, 1)

	ids := []uint32{4, 1, 5, 2, 3}
	sessions := make([]*session, 0, len(ids))
	for _, id := range ids {
		sess := newSession(id, testAddr("203.0.113.90", 47000+int(id)), sock, uint64(id), testNow)
		sess.pendingUnrel = append(sess.pendingUnrel, stateFrame(16)...)
		s.sessions[id] = sess
		s.addSessionLocked(sess)
		sessions = append(sessions, sess)
	}

	drain := func() []uint32 {
		t.Helper()
		var got []uint32
		for len(sock.out) > 0 {
			d := <-sock.out
			h, ok := proto.ParseDataHeader(d.data)
			if !ok {
				t.Fatalf("invalid DATA header")
			}
			got = append(got, h.Session)
			s.release(d)
		}
		return got
	}

	check := func(want []uint32) {
		t.Helper()
		for _, sess := range sessions {
			if sess.closed {
				continue
			}
			sess.mu.Lock()
			sess.pendingUnrel = append(sess.pendingUnrel[:0], stateFrame(16)...)
			sess.mu.Unlock()
		}
		s.BeginTick(9)
		s.EndTick()
		got := drain()
		if len(got) != len(want) {
			t.Fatalf("tick emitted %v, want %v", got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("tick order %v, want %v", got, want)
			}
		}
	}

	check(ids)
	check(ids)

	s.closeSession(sessions[2], false) // id 5
	check([]uint32{4, 1, 2, 3})
}
