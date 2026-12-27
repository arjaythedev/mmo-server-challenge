package net

import (
	"context"
	"net"
	"testing"

	"golang.org/x/net/ipv4"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

// newLoopSocket builds a real loopback socket with the writer scratch needed
// to drive writeLoop for one batch or one serial datagram.
func newLoopSocket(t *testing.T, s *Server) (*socket, func()) {
	t.Helper()
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatalf("listen loopback: %v", err)
	}
	sock := &socket{
		server: s,
		conn:   conn,
		pc:     ipv4.NewPacketConn(conn),
		out:    newOutQueue(4),
		msgs:   make([]ipv4.Message, sendBatchMax),
		bufs:   make([][1][]byte, sendBatchMax),
	}
	return sock, func() { _ = conn.Close() }
}

// TestWriteLoopTelemetry checks that one writer batch records one batch sample
// and one syscall sample per attempt on both the batched and serial paths.
func TestWriteLoopTelemetry(t *testing.T) {
	for _, serial := range []bool{false, true} {
		name := "batch"
		if serial {
			name = "serial"
		}
		t.Run(name, func(t *testing.T) {
			s := newTestServer(nil)
			s.obs = obs.New(true)
			sock, closeSock := newLoopSocket(t, s)
			defer closeSock()
			if serial {
				sock.pc = nil
			}
			dst := sock.conn.LocalAddr().(*net.UDPAddr)
			sock.out.push(outbound{addr: dst, data: []byte{1, 2, 3}})
			ctx, cancel := context.WithCancel(context.Background())
			cancel() // the queued datagram is still sent before waitPop exits
			s.writeLoop(ctx, sock)

			_ = published(s)
			snap := s.obs.Latest()
			if snap.SendBatch.Count != 1 {
				t.Fatalf("send batch samples = %d, want 1", snap.SendBatch.Count)
			}
			if snap.SendSyscall.Count != 1 {
				t.Fatalf("send syscall samples = %d, want 1", snap.SendSyscall.Count)
			}
		})
	}
}

func TestWriteBatchTelemetryCountsEachAttempt(t *testing.T) {
	s, sock := newBatchSocket()
	pkts := batchPackets()
	calls := 0
	s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, _ int) (int, error) {
		calls++
		if calls == 1 {
			return 2, nil
		}
		return len(msgs), nil
	})
	if calls != 2 {
		t.Fatalf("send calls = %d, want 2", calls)
	}
	_ = published(s)
	snap := s.obs.Latest()
	if snap.SendSyscall.Count != 2 {
		t.Fatalf("send syscall samples = %d, want 2", snap.SendSyscall.Count)
	}
}

func TestProcessReadBatchTelemetry(t *testing.T) {
	s, sock := newBatchSocket()
	d := proto.AppendHello(nil, 7)
	src := addr4FromUDPAddr(testAddr("203.0.113.60", 47000))
	msgs := []readMessage{{buf: d, n: len(d), addr: src}}
	s.processReadBatch(sock, msgs, 1)
	s.processReadBatch(sock, nil, 0)

	_ = published(s)
	snap := s.obs.Latest()
	if snap.ReadProcess.Count != 2 {
		t.Fatalf("read process samples = %d, want 2", snap.ReadProcess.Count)
	}
}

func TestSchedulerTelemetryCounters(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	sock := &socket{out: newOutQueue(16)}
	const n = 5
	for i := 0; i < n; i++ {
		sess := newSession(uint32(i+1), testAddr("203.0.113.150", 46000+i), sock, 1, testNow)
		sess.obs = s.obs
		s.sessions[sess.id] = sess
		s.ensureSchedDue(sess, testNow)
	}
	s.schedule(testNow)
	// A gather-deferred pass returns early but still counts as a pass and
	// contributes no due entries.
	s.gathering.Store(true)
	s.schedDeferred = false
	s.schedule(testNow)

	counters := published(s)
	if got := counters[obs.CounterSchedulerPasses]; got != 2 {
		t.Fatalf("scheduler passes = %d, want 2", got)
	}
	if got := counters[obs.CounterSchedulerDue]; got != n {
		t.Fatalf("scheduler due = %d, want %d", got, n)
	}
}

func TestReliableArenaCompactionTelemetry(t *testing.T) {
	srv, sess, _ := newPoolTestServer(t)
	srv.obs = obs.New(true)
	sess.obs = srv.obs

	dead := []byte("deaddead")
	liveInflight := []byte("inflight!!")
	livePending := []byte("pending")

	sess.mu.Lock()
	sess.relArena = append(append(append([]byte(nil), dead...), liveInflight...), livePending...)
	inflightBody := sess.relArena[len(dead) : len(dead)+len(liveInflight)]
	pendingBody := sess.relArena[len(dead)+len(liveInflight):]
	sess.relArenaHead = len(dead)
	sess.inflight.append(1, inflightBody, testNow)
	sess.pendingRel = append(sess.pendingRel, pendingBody)
	sess.compactRelArenaLocked()
	if string(sess.inflight.at(0).body) != string(liveInflight) {
		sess.mu.Unlock()
		t.Fatalf("compacted inflight body = %q, want %q", sess.inflight.at(0).body, liveInflight)
	}
	if len(sess.pendingRel) != 1 || string(sess.pendingRel[0]) != string(livePending) {
		sess.mu.Unlock()
		t.Fatalf("compacted pending body = %q, want %q", sess.pendingRel, livePending)
	}
	sess.mu.Unlock()

	counters := published(srv)
	if got := counters[obs.CounterReliableArenaCompactions]; got != 1 {
		t.Fatalf("arena compactions = %d, want 1", got)
	}
	wantBytes := uint64(len(liveInflight) + len(livePending))
	if got := counters[obs.CounterReliableArenaCompactedBytes]; got != wantBytes {
		t.Fatalf("arena compacted bytes = %d, want %d", got, wantBytes)
	}
}

func TestReliablePayloadTelemetry(t *testing.T) {
	run := frameRun(rawFrame(4, 1), rawFrame(9, 2))

	t.Run("standalone", func(t *testing.T) {
		srv, sess, _ := newPoolTestServer(t)
		srv.obs = obs.New(true)
		sess.obs = srv.obs
		h := &Session{sess: sess}
		// Non-batching SendTick forwards to sendReliable, so this path must
		// count the run once per accepted attempt.
		srv.SendTick(h, run, nil)
		srv.SendReliable(sess.id, run)

		counters := published(srv)
		if got := counters[obs.CounterReliableFrames]; got != 2 {
			t.Fatalf("reliable frames = %d, want 2", got)
		}
		want := uint64(2 * len(run))
		if got := counters[obs.CounterReliablePayloadBytes]; got != want {
			t.Fatalf("reliable payload bytes = %d, want %d", got, want)
		}
	})

	t.Run("batching", func(t *testing.T) {
		srv, sess, _ := newPoolTestServer(t)
		srv.obs = obs.New(true)
		sess.obs = srv.obs
		h := &Session{sess: sess}
		srv.BeginTick(1)
		srv.SendTick(h, run, nil)
		srv.EndTick()

		counters := published(srv)
		if got := counters[obs.CounterReliableFrames]; got != 1 {
			t.Fatalf("reliable frames = %d, want 1", got)
		}
		if got := counters[obs.CounterReliablePayloadBytes]; got != uint64(len(run)) {
			t.Fatalf("reliable payload bytes = %d, want %d", got, len(run))
		}
	})
}

func TestTelemetryDisabledRecorderIsNoop(t *testing.T) {
	rec := obs.New(false)
	s, sock := newBatchSocket()
	s.obs = rec
	s.writeBatchWith(sock, batchPackets(), func(msgs []ipv4.Message, _ int) (int, error) {
		return len(msgs), nil
	})
	s.processReadBatch(sock, nil, 0)
	s.schedule(testNow)

	srv, sess, _ := newPoolTestServer(t)
	srv.obs = rec
	sess.obs = rec
	run := frameRun(rawFrame(4, 1))
	srv.SendReliable(sess.id, run)
	srv.BeginTick(1)
	srv.SendTick(&Session{sess: sess}, run, nil)
	srv.EndTick()
	sess.mu.Lock()
	sess.compactRelArenaLocked()
	sess.mu.Unlock()

	snap := rec.Latest()
	if snap.Enabled {
		t.Fatal("disabled recorder reported Enabled")
	}
	if snap.SendBatch.Count != 0 || snap.SendSyscall.Count != 0 ||
		snap.ReadProcess.Count != 0 || snap.SendBatch.Sum != 0 {
		t.Fatalf("disabled recorder observed histograms: %+v", snap)
	}
	for _, c := range []obs.Counter{
		obs.CounterSchedulerPasses,
		obs.CounterSchedulerDue,
		obs.CounterReliableArenaCompactions,
		obs.CounterReliableArenaCompactedBytes,
		obs.CounterReliablePayloadBytes,
	} {
		if snap.Counters[c] != 0 {
			t.Fatalf("disabled recorder counter %d = %d, want 0", c, snap.Counters[c])
		}
	}
}
