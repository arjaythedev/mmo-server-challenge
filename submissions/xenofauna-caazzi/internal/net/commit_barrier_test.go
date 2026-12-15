package net

import (
	"sync"
	"testing"
	"time"

	"xenofauna/internal/proto"
)

// TestEndTickParallelStableSocketOrder exercises parallel per-socket commits:
// four sockets stage multi-segment ticks from concurrent SendTick callers, and
// every socket must enqueue its sessions in stable append order with each
// session's own segments in staged order.
func TestEndTickParallelStableSocketOrder(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }

	const (
		nsocks          = 4
		sessionsPerSock = 20
	)
	socks := make([]*socket, nsocks)
	for i := range socks {
		socks[i] = &socket{server: s, out: newOutQueue(256)}
	}
	s.sockets = socks

	all := make([]*session, 0, nsocks*sessionsPerSock)
	for si, sock := range socks {
		for p := 0; p < sessionsPerSock; p++ {
			// Deliberately non-monotonic ids: commit order must follow the
			// socket's session append order, not id or map order.
			id := uint32(si*sessionsPerSock + ((p * 7) % sessionsPerSock) + 1)
			sess := newSession(id, testAddr("203.0.113.91", 47100+int(id)), sock, uint64(id), testNow)
			s.sessions[id] = sess
			s.addSessionLocked(sess)
			all = append(all, sess)
		}
	}

	frames := append(stateFrame(1000), stateFrame(1000)...)
	s.BeginTick(42)
	const workers = 4
	var wg sync.WaitGroup
	wg.Add(workers)
	for w := 0; w < workers; w++ {
		go func(w int) {
			defer wg.Done()
			for i := w; i < len(all); i += workers {
				s.SendTick(&Session{sess: all[i]}, nil, frames)
			}
		}(w)
	}
	wg.Wait()
	s.EndTick()

	for si, sock := range socks {
		var got []uint32
		for sock.out.len() > 0 {
			d := sock.out.pop()
			h, ok := proto.ParseDataHeader(d.data)
			if !ok {
				t.Fatalf("socket %d emitted invalid DATA header", si)
			}
			if h.Tick != 42 {
				t.Fatalf("socket %d session %d tick = %d, want 42", si, h.Session, h.Tick)
			}
			got = append(got, h.Session<<8|uint32(h.Seg))
			s.release(d)
		}
		var want []uint32
		for _, sess := range sock.sessions {
			if sess == nil {
				continue
			}
			want = append(want, sess.id<<8|0, sess.id<<8|1)
		}
		if len(got) != len(want) {
			t.Fatalf("socket %d emitted %v, want %v", si, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("socket %d order %v, want %v", si, got, want)
			}
		}
	}
}

// TestSchedulerTickOrderUnderConcurrentCommit runs tick gathers/commits and
// scheduler passes concurrently. Per socket, the tick header on queued
// datagrams must be non-decreasing: standalone scheduler traffic may never
// overtake a newer tick commit, and a pass starting during a commit must pick
// up the post-commit lastTick.
func TestSchedulerTickOrderUnderConcurrentCommit(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }

	const (
		nsocks          = 4
		sessionsPerSock = 4
		ticks           = 120
	)
	socks := make([]*socket, nsocks)
	for i := range socks {
		socks[i] = &socket{server: s, out: newOutQueue(4096)}
	}
	s.sockets = socks

	var sessions []*session
	for si, sock := range socks {
		for p := 0; p < sessionsPerSock; p++ {
			id := uint32(si*sessionsPerSock + p + 1)
			sess := newSession(id, testAddr("203.0.113.92", 47200+int(id)), sock, uint64(id), testNow)
			s.sessions[id] = sess
			s.addSessionLocked(sess)
			sessions = append(sessions, sess)
			// Seed reliable traffic that stays inflight, so scheduler passes
			// emit standalone retransmits with the last completed tick.
			s.SendReliable(id, proto.AppendWelcome(nil, id, 1, 0, 0, "seed"))
		}
	}

	unrel := stateFrame(8)
	start := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(2)

	go func() {
		defer wg.Done()
		<-start
		for i := 0; i < ticks; i++ {
			s.BeginTick(uint32(i + 1))
			for _, sess := range sessions {
				s.SendTick(&Session{sess: sess}, nil, unrel)
			}
			s.EndTick()
		}
	}()

	go func() {
		defer wg.Done()
		<-start
		now := testNow
		for i := 0; i < ticks*6; i++ {
			s.schedule(now)
			now = now.Add(20 * time.Millisecond)
		}
	}()

	close(start)
	wg.Wait()

	if got := s.lastTick.Load(); got != ticks {
		t.Fatalf("last completed tick = %d, want %d", got, ticks)
	}
	for si, sock := range socks {
		var last uint32
		have := false
		standalone := 0
		for sock.out.len() > 0 {
			d := sock.out.pop()
			h, ok := proto.ParseDataHeader(d.data)
			if !ok {
				t.Fatalf("socket %d emitted invalid DATA header", si)
			}
			if have && h.Tick < last {
				t.Fatalf("socket %d tick went backwards: %d after %d", si, h.Tick, last)
			}
			last, have = h.Tick, true
			hasState := false
			if _, err := proto.ForEachFrame(d.data[proto.DataHdr:], func(op uint8, _ []byte) bool {
				if op == proto.SState {
					hasState = true
				}
				return true
			}); err != nil {
				t.Fatalf("socket %d invalid frame: %v", si, err)
			}
			if !hasState {
				standalone++
			}
			s.release(d)
		}
		if !have {
			t.Fatalf("socket %d emitted no datagrams", si)
		}
		if standalone == 0 {
			t.Fatalf("socket %d saw no standalone scheduler datagrams", si)
		}
	}
}

// TestForcedGatherPassUsesLastCompletedTickBeforeEndTick is deterministic:
// during a new gather, the forced anti-starvation pass must resend inflight
// traffic with the previous completed tick and leave pending tick frames for
// EndTick, which then commits the new tick afterwards.
func TestForcedGatherPassUsesLastCompletedTickBeforeEndTick(t *testing.T) {
	s := newTestServer(nil)
	sock := &socket{out: newOutQueue(16)}
	sess := newSession(1, testAddr("203.0.113.41", 43009), sock, 1, testNow)
	s.sessions[1] = sess

	// Tick 1 sends seq 1 into inflight and records lastTick = 1.
	s.BeginTick(1)
	s.SendReliable(1, proto.AppendWelcome(nil, 1, 1, 0, 0, "a"))
	s.SendTick(&Session{sess: sess}, nil, stateFrame(8))
	s.EndTick()
	if got := sock.out.len(); got != 1 {
		t.Fatalf("tick 1 emitted %d datagrams, want 1", got)
	}
	first := sock.out.pop()
	h, rels := relsOf(t, first.data)
	if h.Tick != 1 || len(rels) != 1 || rels[0].Seq != 1 {
		t.Fatalf("tick 1 header tick=%d seqs=%v, want 1/[1]", h.Tick, seqs(rels))
	}
	s.release(first)
	if got := s.lastTick.Load(); got != 1 {
		t.Fatalf("last completed tick = %d, want 1", got)
	}

	// Open tick 9 and queue seq 2 as pending without staging it yet.
	s.BeginTick(9)
	s.SendReliable(1, proto.AppendWelcome(nil, 1, 9, 0, 0, "b"))
	later := testNow.Add(resendAfter + time.Millisecond)
	s.schedule(later)
	if got := sock.out.len(); got != 0 {
		t.Fatalf("first gather pass emitted %d datagrams, want 0", got)
	}
	s.schedule(later.Add(time.Millisecond))
	if got := sock.out.len(); got != 1 {
		t.Fatalf("forced gather pass emitted %d datagrams, want 1 resend", got)
	}
	forced := sock.out.pop()
	fh, frels := relsOf(t, forced.data)
	if fh.Tick != 1 {
		t.Fatalf("forced pass tick = %d, want last completed tick 1", fh.Tick)
	}
	if fh.RelNext != 2 || len(frels) != 1 || frels[0].Seq != 1 {
		t.Fatalf("forced pass rel_next=%d seqs=%v, want 2/[1]", fh.RelNext, seqs(frels))
	}
	hasState := false
	if _, err := proto.ForEachFrame(forced.data[proto.DataHdr:], func(op uint8, _ []byte) bool {
		if op == proto.SState {
			hasState = true
		}
		return true
	}); err != nil {
		t.Fatalf("forced datagram invalid frame: %v", err)
	}
	if hasState {
		t.Fatal("forced pass carried an unreliable STATE frame")
	}
	s.release(forced)

	sess.mu.Lock()
	pending := len(sess.pendingRel)
	sess.mu.Unlock()
	if pending != 1 {
		t.Fatalf("forced pass stole pending frames: pendingRel len = %d, want 1", pending)
	}

	// EndTick commits tick 9 with seq 2 after the forced resend.
	s.SendTick(&Session{sess: sess}, nil, stateFrame(8))
	s.EndTick()
	if got := s.lastTick.Load(); got != 9 {
		t.Fatalf("last completed tick after EndTick = %d, want 9", got)
	}
	if got := sock.out.len(); got != 1 {
		t.Fatalf("EndTick emitted %d datagrams, want 1", got)
	}
	committed := sock.out.pop()
	ch, crels := relsOf(t, committed.data)
	if ch.Tick != 9 || len(crels) != 1 || crels[0].Seq != 2 {
		t.Fatalf("EndTick header tick=%d seqs=%v, want 9/[2]", ch.Tick, seqs(crels))
	}
	hasState = false
	if _, err := proto.ForEachFrame(committed.data[proto.DataHdr:], func(op uint8, _ []byte) bool {
		if op == proto.SState {
			hasState = true
		}
		return true
	}); err != nil {
		t.Fatalf("committed datagram invalid frame: %v", err)
	}
	if !hasState {
		t.Fatal("EndTick datagram missing its unreliable STATE frame")
	}
	s.release(committed)
}
