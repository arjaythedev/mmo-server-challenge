package net

import (
	"testing"

	"xenofauna/internal/proto"
)

// TestEndTickParallel shards a tick across four workers. The race detector is
// the real assertion: each session is packed by exactly one worker and every
// session still emits its datagram.
func TestEndTickParallel(t *testing.T) {
	s := newTestServer(nil)
	s.packWorkers = 4
	sock := &socket{out: make(chan outbound, 256)}

	const n = 64
	s.BeginTick(7)
	for i := 0; i < n; i++ {
		sess := newSession(uint32(i+1), testAddr("203.0.113.50", 44000+i), sock, uint64(i+1), testNow)
		sess.pendingUnrel = append(sess.pendingUnrel, stateFrame(32)...)
		s.sessions[sess.id] = sess
	}
	s.EndTick()

	if got := len(sock.out); got != n {
		t.Fatalf("EndTick queued %d datagrams, want %d", got, n)
	}
	seen := make(map[uint32]bool, n)
	for i := 0; i < n; i++ {
		d := <-sock.out
		h, ok := proto.ParseDataHeader(d.data)
		if !ok {
			t.Fatalf("datagram %d has an invalid header", i)
		}
		if h.Tick != 7 {
			t.Fatalf("session %d tick = %d, want 7", h.Session, h.Tick)
		}
		if seen[h.Session] {
			t.Fatalf("session %d emitted twice", h.Session)
		}
		seen[h.Session] = true
	}
	if len(seen) != n {
		t.Fatalf("saw %d distinct sessions, want %d", len(seen), n)
	}
}

// TestEndTickSerialFallback checks the zero-worker path used by tests and by a
// single-core host.
func TestEndTickSerialFallback(t *testing.T) {
	s := newTestServer(nil)
	s.packWorkers = 0
	sock := &socket{out: make(chan outbound, 8)}
	s.BeginTick(3)
	for i := 0; i < 4; i++ {
		sess := newSession(uint32(i+1), testAddr("203.0.113.60", 44100+i), sock, uint64(i+1), testNow)
		sess.pendingUnrel = append(sess.pendingUnrel, stateFrame(16)...)
		s.sessions[sess.id] = sess
	}
	s.EndTick()
	if got := len(sock.out); got != 4 {
		t.Fatalf("EndTick queued %d datagrams, want 4", got)
	}
}
