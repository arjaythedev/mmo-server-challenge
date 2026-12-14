package net

import (
	"testing"

	"xenofauna/internal/proto"
)

// TestEndTickStableSocketOrder checks that a socket's datagrams leave in the
// session append order on every tick, regardless of map order or how SendTick
// callers are scheduled, and that closing a session does not reshuffle the
// survivors.
func TestEndTickStableSocketOrder(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, 128)}
	s.sockets = []*socket{sock}

	ids := []uint32{4, 1, 5, 2, 3}
	sessions := make([]*session, 0, len(ids))
	for _, id := range ids {
		sess := newSession(id, testAddr("203.0.113.90", 47000+int(id)), sock, uint64(id), testNow)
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
		s.BeginTick(9)
		for _, sess := range sessions {
			if sess.closed {
				continue
			}
			s.SendTick(&Session{sess: sess}, nil, stateFrame(16))
		}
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
