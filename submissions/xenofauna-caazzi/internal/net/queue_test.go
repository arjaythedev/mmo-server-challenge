package net

import (
	"testing"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

// published forces a recorder publish past its one-second throttle and returns
// the counters the official run would expose.
func published(s *Server) [obs.NumCounters]uint64 {
	s.obs.BeginTick(testNow.Add(2 * time.Second))
	s.obs.EndTick()
	return s.obs.Latest().Counters
}

// tickEndFrame builds the empty TICK_END frame that closes one snapshot.
func tickEndFrame() []byte {
	dst, at := proto.AppendFrame(nil, proto.STickEnd)
	return proto.EndFrame(dst, at)
}

// TestSendQueueEvictsOldest checks the full-queue policy directly: the new
// datagram is kept and the oldest queued one is discarded.
func TestSendQueueEvictsOldest(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	sock := &socket{server: s, out: make(chan outbound, 4)}

	for i := 0; i < 4; i++ {
		sock.sendOut(outbound{data: []byte{byte(i)}})
	}
	sock.sendOut(outbound{data: []byte{4}})

	if got := len(sock.out); got != 4 {
		t.Fatalf("queue holds %d datagrams, want 4", got)
	}
	for want := byte(1); want <= 4; want++ {
		d := <-sock.out
		if len(d.data) != 1 || d.data[0] != want {
			t.Fatalf("dequeued %v, want %d", d.data, want)
		}
	}

	counters := published(s)
	if got := counters[obs.CounterQueueEvictions]; got != 1 {
		t.Errorf("queue evictions = %d, want 1", got)
	}
	if got := counters[obs.CounterSendDrops]; got != 0 {
		t.Errorf("send drops = %d, want 0", got)
	}

	// Test sockets have no server; eviction must still make room without a
	// recorder or a pool behind it.
	plain := &socket{out: make(chan outbound, 1)}
	plain.sendOut(outbound{data: []byte{0}})
	plain.sendOut(outbound{data: []byte{1}})
	if d := <-plain.out; len(d.data) != 1 || d.data[0] != 1 {
		t.Fatalf("plain socket dequeued %v, want [1]", d.data)
	}
}

// TestSendOutStampsAt checks the fallback stamp used by handshake and
// between-tick traffic, and that a tick-stamped datagram keeps its value.
func TestSendOutStampsAt(t *testing.T) {
	sock := &socket{out: make(chan outbound, 2)}
	sock.sendOut(outbound{data: []byte{1}})
	d := <-sock.out
	if d.at == 0 {
		t.Fatal("sendOut left at at zero")
	}

	fixed := time.Now().Add(-time.Second).UnixNano()
	sock.sendOut(outbound{data: []byte{2}, at: fixed})
	d = <-sock.out
	if d.at != fixed {
		t.Fatalf("sendOut changed at: got %d, want %d", d.at, fixed)
	}
}

// TestSendQueueStallKeepsNewestTick simulates a writer that never runs for two
// ticks. The first tick must be evicted whole and the second one preserved,
// including the TICK_END that closes each player's snapshot.
func TestSendQueueStallKeepsNewestTick(t *testing.T) {
	const depth = 8
	const perTick = depth

	s := newTestServer(nil)
	s.obs = obs.New(true)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, depth)}

	sessions := make([]*session, perTick)
	for i := range sessions {
		sess := newSession(uint32(i+1), testAddr("203.0.113.70", 45000+i), sock, uint64(i+1), testNow)
		s.sessions[sess.id] = sess
		sessions[i] = sess
	}

	sendTick := func(tick uint32) {
		s.BeginTick(tick)
		for _, sess := range sessions {
			frames := stateFrame(16)
			frames = append(frames, tickEndFrame()...)
			sess.mu.Lock()
			sess.pendingUnrel = append(sess.pendingUnrel[:0], frames...)
			sess.mu.Unlock()
		}
		s.EndTick()
	}
	sendTick(1)
	sendTick(2)

	if got := len(sock.out); got != depth {
		t.Fatalf("queue holds %d datagrams, want %d", got, depth)
	}
	for i := 0; i < depth; i++ {
		d := <-sock.out
		h, ok := proto.ParseDataHeader(d.data)
		if !ok {
			t.Fatalf("datagram %d has an invalid DATA header", i)
		}
		if h.Tick != 2 {
			t.Errorf("datagram %d is from tick %d, want 2: the stale tick must be evicted", i, h.Tick)
		}
		var last uint8
		if _, err := proto.ForEachFrame(d.data[proto.DataHdr:], func(op uint8, _ []byte) bool {
			last = op
			return true
		}); err != nil {
			t.Fatalf("datagram %d: %v", i, err)
		}
		if last != proto.STickEnd {
			t.Errorf("datagram %d ends with op %#x, want TICK_END", i, last)
		}
		s.release(d)
	}

	counters := published(s)
	if got := counters[obs.CounterQueueEvictions]; got != perTick {
		t.Errorf("queue evictions = %d, want %d", got, perTick)
	}
	if got := counters[obs.CounterSendDrops]; got != 0 {
		t.Errorf("send drops = %d, want 0", got)
	}
}
