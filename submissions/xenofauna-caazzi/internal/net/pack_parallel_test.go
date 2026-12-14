package net

import (
	"sync"
	"testing"

	"xenofauna/internal/proto"
)

// TestEndTickParallel has four goroutines call SendTick concurrently, matching
// the engine's send fan-out. The race detector is the real assertion: each
// session stages its own datagrams and every session still emits its datagram
// after EndTick.
func TestEndTickParallel(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, 2048)}

	const n = 1024
	sessions := make([]*session, 0, n)
	for i := 0; i < n; i++ {
		sess := newSession(uint32(i+1), testAddr("203.0.113.50", 44000+i), sock, uint64(i+1), testNow)
		s.sessions[sess.id] = sess
		sessions = append(sessions, sess)
	}

	s.BeginTick(7)
	const workers = 4
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := w; i < n; i += workers {
				s.SendTick(&Session{sess: sessions[i]}, nil, stateFrame(32))
			}
		}(w)
	}
	wg.Wait()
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
		s.release(d)
	}
	if len(seen) != n {
		t.Fatalf("saw %d distinct sessions, want %d", len(seen), n)
	}
}

// TestEndTickSerialFallback checks the single-caller sequential path: four
// sessions stage one datagram each and EndTick commits all of them.
func TestEndTickSerialFallback(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, 8)}
	s.BeginTick(3)
	for i := 0; i < 4; i++ {
		sess := newSession(uint32(i+1), testAddr("203.0.113.60", 44100+i), sock, uint64(i+1), testNow)
		s.sessions[sess.id] = sess
		s.SendTick(&Session{sess: sess}, nil, stateFrame(16))
	}
	s.EndTick()
	if got := len(sock.out); got != 4 {
		t.Fatalf("EndTick queued %d datagrams, want 4", got)
	}
	for len(sock.out) > 0 {
		s.release(<-sock.out)
	}
}

// BenchmarkSendTick measures the one-pass tick path: SendTick builds the final
// datagrams and EndTick commits them in stable per-socket order for a
// 10,000-session tick with one 1 KiB unreliable frame per session.
func BenchmarkSendTickFanout(b *testing.B) {
	const nsess = 10000
	const nsock = 16
	frames := stateFrame(1000)
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	socks := make([]*socket, nsock)
	for i := range socks {
		socks[i] = &socket{server: s, out: make(chan outbound, nsess/nsock+64)}
	}
	s.sockets = socks
	sessions := make([]*session, 0, nsess)
	for i := 0; i < nsess; i++ {
		sock := socks[i%nsock]
		sess := newSession(uint32(i+1), testAddr("203.0.113.80", 46000+i), sock, uint64(i+1), testNow)
		s.sessions[sess.id] = sess
		s.addSessionLocked(sess)
		sessions = append(sessions, sess)
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		s.BeginTick(uint32(i))
		for _, sess := range sessions {
			s.SendTick(&Session{sess: sess}, nil, frames)
		}
		s.EndTick()
		for _, sock := range socks {
			for len(sock.out) > 0 {
				s.release(<-sock.out)
			}
		}
	}
}
