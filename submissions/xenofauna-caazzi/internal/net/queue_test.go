package net

import (
	"context"
	"sync"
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
	sock := &socket{server: s, out: newOutQueue(4)}

	for i := 0; i < 4; i++ {
		sock.sendOut(outbound{data: []byte{byte(i)}})
	}
	sock.sendOut(outbound{data: []byte{4}})

	if got := sock.out.len(); got != 4 {
		t.Fatalf("queue holds %d datagrams, want 4", got)
	}
	for want := byte(1); want <= 4; want++ {
		d := sock.out.pop()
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
	plain := &socket{out: newOutQueue(1)}
	plain.sendOut(outbound{data: []byte{0}})
	plain.sendOut(outbound{data: []byte{1}})
	if d := plain.out.pop(); len(d.data) != 1 || d.data[0] != 1 {
		t.Fatalf("plain socket dequeued %v, want [1]", d.data)
	}
}

// TestSendOutStampsAt checks the fallback stamp used by handshake and
// between-tick traffic, and that a tick-stamped datagram keeps its value.
func TestSendOutStampsAt(t *testing.T) {
	sock := &socket{out: newOutQueue(2)}
	sock.sendOut(outbound{data: []byte{1}})
	d := sock.out.pop()
	if d.at == 0 {
		t.Fatal("sendOut left at at zero")
	}

	fixed := time.Now().Add(-time.Second).UnixNano()
	sock.sendOut(outbound{data: []byte{2}, at: fixed})
	d = sock.out.pop()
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
	sock := &socket{server: s, out: newOutQueue(depth)}

	sessions := make([]*session, perTick)
	for i := range sessions {
		sess := newSession(uint32(i+1), testAddr("203.0.113.70", 45000+i), sock, uint64(i+1), testNow)
		s.sessions[sess.id] = sess
		sessions[i] = sess
	}

	frames := stateFrame(16)
	frames = append(frames, tickEndFrame()...)
	sendTick := func(tick uint32) {
		s.BeginTick(tick)
		for _, sess := range sessions {
			s.SendTick(&Session{sess: sess}, nil, frames)
		}
		s.EndTick()
	}
	sendTick(1)
	sendTick(2)

	if got := sock.out.len(); got != depth {
		t.Fatalf("queue holds %d datagrams, want %d", got, depth)
	}
	for i := 0; i < depth; i++ {
		d := sock.out.pop()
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

func newQueueTestSocket(depth int) (*Server, *socket) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	return s, &socket{server: s, out: newOutQueue(depth)}
}

// TestSendQueueDepthFits20kTickBurst pushes a worst-case 20k-shaped tick burst:
// 16 sockets, 1,250 sessions per socket and 3 datagrams per session (mix of
// reliable-only, STATE-only and STATE+TICK_END). All 3,750 datagrams per socket
// must fit at the production queue depth without eviction, and saturating one
// queue beyond that depth must still evict its oldest STATE-only datagram.
func TestSendQueueDepthFits20kTickBurst(t *testing.T) {
	const (
		sockets          = 16
		sessionsPerSock  = 1250
		dgramsPerSession = 3
		burstPerSocket   = sessionsPerSock * dgramsPerSession
	)
	if sendQueueDepth < burstPerSocket {
		t.Fatalf("sendQueueDepth = %d, smaller than worst-case burst %d", sendQueueDepth, burstPerSocket)
	}

	qs := make([]*outQueue, sockets)
	for i := range qs {
		qs[i] = newOutQueue(sendQueueDepth)
	}

	oldestState := []byte{0xAA}
	second := []byte{0xBB}
	other := []byte{0x01}
	for si, q := range qs {
		for p := 0; p < sessionsPerSock; p++ {
			for seg := 0; seg < dgramsPerSession; seg++ {
				d := outbound{
					data:       other,
					tick:       uint32(si*sessionsPerSock + p),
					hasState:   seg >= 1,
					hasTickEnd: seg == 2,
				}
				if si == 0 && p == 0 && seg == 0 {
					// Make the very first entry STATE-only so the later
					// overflow check can identify the priority victim.
					d.data = oldestState
					d.hasState = true
				} else if si == 0 && p == 0 && seg == 1 {
					d.data = second
				}
				res := q.push(d)
				if !res.accepted || res.evicted {
					t.Fatalf("socket %d session %d seg %d: accepted=%v evicted=%v, want accepted without eviction",
						si, p, seg, res.accepted, res.evicted)
				}
			}
		}
		if got := q.len(); got != burstPerSocket {
			t.Fatalf("socket %d holds %d datagrams, want %d", si, got, burstPerSocket)
		}
	}

	// Fill one socket to capacity, then overflow it once.
	q := qs[0]
	for q.len() < sendQueueDepth {
		res := q.push(outbound{data: other})
		if !res.accepted || res.evicted {
			t.Fatalf("fill at depth %d: accepted=%v evicted=%v", q.len(), res.accepted, res.evicted)
		}
	}
	res := q.push(outbound{data: other, hasState: true, hasTickEnd: true})
	if !res.accepted {
		t.Fatal("overflow push was not accepted")
	}
	if !res.evicted || !res.stateDrop {
		t.Fatalf("overflow push evicted=%v stateDrop=%v, want oldest STATE-only", res.evicted, res.stateDrop)
	}
	if len(res.victim.data) != 1 || res.victim.data[0] != oldestState[0] {
		t.Fatalf("overflow victim = %v, want oldest STATE-only datagram", res.victim.data)
	}
	if got := q.len(); got != sendQueueDepth {
		t.Fatalf("saturated queue holds %d datagrams, want %d", got, sendQueueDepth)
	}
	// FIFO order of the survivors is preserved: the second push is now oldest.
	next := q.pop()
	if len(next.data) != 1 || next.data[0] != second[0] {
		t.Fatalf("oldest survivor = %v, want second datagram", next.data)
	}
}

func drainLabels(t *testing.T, sock *socket, want []byte) {
	t.Helper()
	if got := sock.out.len(); got != len(want) {
		t.Fatalf("queue holds %d datagrams, want %d", got, len(want))
	}
	for i, w := range want {
		d := sock.out.pop()
		if len(d.data) != 1 || d.data[0] != w {
			t.Fatalf("entry %d = %v, want %d", i, d.data, w)
		}
	}
}

// TestSendQueueEvictsOldestStateOnly checks that overflow prefers the oldest
// STATE-only tick datagram over older non-tick traffic and newer STATE or
// TICK_END datagrams, preserving FIFO order for the survivors.
func TestSendQueueEvictsOldestStateOnly(t *testing.T) {
	s, sock := newQueueTestSocket(5)
	seed := []outbound{
		{data: []byte{1}},                          // older non-tick traffic
		{data: []byte{2}, tick: 1, hasState: true}, // oldest STATE-only
		{data: []byte{3}, tick: 1, hasState: true, hasTickEnd: true},
		{data: []byte{4}, tick: 2, hasState: true}, // newer STATE-only
		{data: []byte{5}, tick: 2, hasState: true, hasTickEnd: true},
	}
	for _, d := range seed {
		sock.sendOut(d)
	}
	sock.sendOut(outbound{data: []byte{6}, tick: 3, hasState: true, hasTickEnd: true})

	drainLabels(t, sock, []byte{1, 3, 4, 5, 6})
	counters := published(s)
	if got := counters[obs.CounterQueueEvictions]; got != 1 {
		t.Errorf("queue evictions = %d, want 1", got)
	}
	if got := counters[obs.CounterStateDrops]; got != 1 {
		t.Errorf("state drops = %d, want 1", got)
	}
	if got := counters[obs.CounterSendDrops]; got != 0 {
		t.Errorf("send drops = %d, want 0", got)
	}
}

// TestSendQueueEvictsNonTickBeforeTickEnd checks the second priority tier:
// without a STATE-only victim, the oldest datagram lacking TICK_END is evicted
// before any TICK_END, even if the TICK_END is older. When every entry carries
// TICK_END, the oldest is evicted as the last resort.
func TestSendQueueEvictsNonTickBeforeTickEnd(t *testing.T) {
	t.Run("non-tick before tick-end", func(t *testing.T) {
		s, sock := newQueueTestSocket(4)
		for _, d := range []outbound{
			{data: []byte{1}, tick: 1, hasState: true, hasTickEnd: true},
			{data: []byte{2}}, // oldest droppable, no TICK_END
			{data: []byte{3}, tick: 1, hasState: true, hasTickEnd: true},
			{data: []byte{4}, tick: 2, hasState: true, hasTickEnd: true},
		} {
			sock.sendOut(d)
		}
		sock.sendOut(outbound{data: []byte{5}, tick: 3, hasState: true, hasTickEnd: true})

		drainLabels(t, sock, []byte{1, 3, 4, 5})
		counters := published(s)
		if got := counters[obs.CounterQueueEvictions]; got != 1 {
			t.Errorf("queue evictions = %d, want 1", got)
		}
		if got := counters[obs.CounterStateDrops]; got != 0 {
			t.Errorf("state drops = %d, want 0", got)
		}
	})

	t.Run("all tick-end last resort", func(t *testing.T) {
		s, sock := newQueueTestSocket(3)
		for i := byte(1); i <= 3; i++ {
			sock.sendOut(outbound{data: []byte{i}, tick: uint32(i), hasState: true, hasTickEnd: true})
		}
		sock.sendOut(outbound{data: []byte{4}, tick: 4, hasState: true, hasTickEnd: true})

		drainLabels(t, sock, []byte{2, 3, 4})
		counters := published(s)
		if got := counters[obs.CounterQueueEvictions]; got != 1 {
			t.Errorf("queue evictions = %d, want 1", got)
		}
		if got := counters[obs.CounterStateDrops]; got != 0 {
			t.Errorf("state drops = %d, want 0", got)
		}
	})
}

// TestSendQueueEvictedBufferReturnedOnce checks that a state-priority eviction
// returns only the victim's pooled buffer, keeps survivor references intact,
// and never double-releases a buffer to the pool.
func TestSendQueueEvictedBufferReturnedOnce(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	var returned []*dgramBuf
	s.poolHook = func(ref *dgramBuf) { returned = append(returned, ref) }
	sock := &socket{server: s, out: newOutQueue(4)}

	refs := make([]*dgramBuf, 5)
	mk := func(i int, state, tickEnd bool) outbound {
		ref := s.pool.Get().(*dgramBuf)
		ref.b = append(ref.b[:0], byte(i))
		refs[i] = ref
		return outbound{data: ref.b, ref: ref, tick: uint32(i + 1), hasState: state, hasTickEnd: tickEnd}
	}
	sock.sendOut(mk(0, false, false))
	sock.sendOut(mk(1, true, false)) // state-priority victim
	sock.sendOut(mk(2, true, true))
	sock.sendOut(mk(3, true, true))
	sock.sendOut(mk(4, true, false)) // new datagram evicts refs[1]

	if len(refs[1].b) != 0 {
		t.Fatalf("evicted buffer retains len %d, want reset", len(refs[1].b))
	}
	if len(returned) != 1 || returned[0] != refs[1] {
		t.Fatalf("returned buffers = %v, want only the evicted victim %p", returned, refs[1])
	}

	survivors := []byte{0, 2, 3, 4}
	if got := sock.out.len(); got != len(survivors) {
		t.Fatalf("queue holds %d datagrams, want %d", got, len(survivors))
	}
	for _, label := range survivors {
		d := sock.out.pop()
		if len(d.data) != 1 || d.data[0] != label || d.ref != refs[label] {
			t.Fatalf("survivor = %v ref=%p, want label %d ref %p", d.data, d.ref, label, refs[label])
		}
		s.release(d)
	}

	if len(returned) != 1+len(survivors) {
		t.Fatalf("returned %d buffers, want %d (one eviction plus survivors)", len(returned), 1+len(survivors))
	}
	seen := make(map[*dgramBuf]bool, len(returned))
	for _, ref := range returned {
		if seen[ref] {
			t.Fatalf("buffer %p released twice", ref)
		}
		seen[ref] = true
	}
	for _, ref := range refs {
		if !seen[ref] {
			t.Fatalf("buffer %p was never returned", ref)
		}
	}
}

// TestSendOutConcurrentWriter exercises overflow eviction while a writer drains
// the queue, checking eviction stays race-free and non-blocking.
func TestSendOutConcurrentWriter(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: newOutQueue(8)}

	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			d, ok := sock.out.waitPop(ctx)
			if !ok {
				for {
					d, ok = sock.out.tryPop()
					if !ok {
						return
					}
					s.release(d)
				}
			}
			s.release(d)
		}
	}()
	for i := 0; i < 2000; i++ {
		ref := s.pool.Get().(*dgramBuf)
		ref.b = append(ref.b[:0], byte(i))
		sock.sendOut(outbound{
			data:       ref.b,
			ref:        ref,
			tick:       uint32(i),
			hasState:   i%2 == 0,
			hasTickEnd: i%3 == 0,
		})
	}
	cancel()
	wg.Wait()
	for sock.out.len() > 0 {
		s.release(sock.out.pop())
	}
}

// TestSendTickTagsSegments checks that staged tick datagrams carry the tick
// number and flags derived from the unreliable frames actually emitted in each
// segment, including reliable-only and ack-only segments with both flags false.
func TestSendTickTagsSegments(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: newOutQueue(8)}
	sess := newSession(1, testAddr("203.0.113.71", 45001), sock, 1, testNow)
	s.sessions[1] = sess
	h := &Session{sess: sess}
	release := func(d outbound) { s.release(d) }

	// A STATE frame that fills the payload budget followed by TICK_END splits
	// into a STATE-only segment and a TICK_END-only segment.
	unrel := append(stateFrame(maxPayload-3), tickEndFrame()...)
	s.BeginTick(77)
	s.SendTick(h, nil, unrel)
	s.EndTick()
	if got := sock.out.len(); got != 2 {
		t.Fatalf("emitted %d segments, want 2", got)
	}
	stateOnly := sock.out.pop()
	if stateOnly.tick != 77 || !stateOnly.hasState || stateOnly.hasTickEnd {
		t.Fatalf("state-only tag tick=%d state=%v tickEnd=%v, want 77/true/false",
			stateOnly.tick, stateOnly.hasState, stateOnly.hasTickEnd)
	}
	tickEndOnly := sock.out.pop()
	if tickEndOnly.tick != 77 || tickEndOnly.hasState || !tickEndOnly.hasTickEnd {
		t.Fatalf("tick-end tag tick=%d state=%v tickEnd=%v, want 77/false/true",
			tickEndOnly.tick, tickEndOnly.hasState, tickEndOnly.hasTickEnd)
	}
	release(stateOnly)
	release(tickEndOnly)

	// Small STATE plus TICK_END share one segment and set both flags.
	combined := append(stateFrame(16), tickEndFrame()...)
	s.BeginTick(78)
	s.SendTick(h, nil, combined)
	s.EndTick()
	if got := sock.out.len(); got != 1 {
		t.Fatalf("combined tick emitted %d segments, want 1", got)
	}
	both := sock.out.pop()
	if both.tick != 78 || !both.hasState || !both.hasTickEnd {
		t.Fatalf("combined tag tick=%d state=%v tickEnd=%v, want 78/true/true",
			both.tick, both.hasState, both.hasTickEnd)
	}
	release(both)

	// Ack-only tick: tick is stamped but neither frame flag is set.
	sess.needAck = true
	s.BeginTick(79)
	s.SendTick(h, nil, nil)
	s.EndTick()
	if got := sock.out.len(); got != 1 {
		t.Fatalf("ack-only tick emitted %d segments, want 1", got)
	}
	ackOnly := sock.out.pop()
	if ackOnly.tick != 79 || ackOnly.hasState || ackOnly.hasTickEnd {
		t.Fatalf("ack-only tag tick=%d state=%v tickEnd=%v, want 79/false/false",
			ackOnly.tick, ackOnly.hasState, ackOnly.hasTickEnd)
	}
	release(ackOnly)

	// Reliable-only tick: tick is stamped, both unreliable flags stay false.
	s.SendReliable(1, proto.AppendWelcome(nil, 1, 80, 0, 0, "n"))
	s.BeginTick(80)
	s.SendTick(h, nil, nil)
	s.EndTick()
	if got := sock.out.len(); got != 1 {
		t.Fatalf("reliable-only tick emitted %d segments, want 1", got)
	}
	relOnly := sock.out.pop()
	if relOnly.tick != 80 || relOnly.hasState || relOnly.hasTickEnd {
		t.Fatalf("reliable-only tag tick=%d state=%v tickEnd=%v, want 80/false/false",
			relOnly.tick, relOnly.hasState, relOnly.hasTickEnd)
	}
	release(relOnly)

	// Non-tick datagrams stay untagged.
	sock.sendOut(outbound{data: []byte{9}})
	plain := sock.out.pop()
	if plain.tick != 0 || plain.hasState || plain.hasTickEnd {
		t.Fatalf("plain tag tick=%d state=%v tickEnd=%v, want all zero",
			plain.tick, plain.hasState, plain.hasTickEnd)
	}
}
