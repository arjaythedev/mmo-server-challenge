package net

// Real-syscall loopback send path benchmark. It drives the production Server
// bound by New, stages a deterministic dense-crowd workload through
// BeginTick/SendTick/EndTick, and drains every socket queue through
// writeBatchCore with the real ipv4.PacketConn.WriteBatch syscall. Loopback
// receiver sockets keep UDP receive buffers drained throughout the run.
//
// Shape: 16 sockets x 28 sessions. Per socket, 20 sessions produce 2 DATA
// datagrams and 8 produce 3, for 64 logical datagrams per socket and 1,024 per
// tick. This file intentionally avoids GSO-only symbols so it compiles and runs
// unchanged with and without the production GSO path.

import (
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"xenofauna/internal/obs"
)

const syscallBenchReceivers = 32

type syscallBenchReceiver struct {
	conn  *net.UDPConn
	addr  *net.UDPAddr
	count atomic.Uint64
}

type syscallBenchSession struct {
	handle *Session
	unrel  []byte
}

type syscallBench struct {
	srv    *Server
	socks  []*socket
	items  []syscallBenchSession
	recvs  []*syscallBenchReceiver
	wg     sync.WaitGroup
	closed atomic.Bool
}

func newSyscallBenchServer(tb testing.TB, rec *obs.Recorder) *Server {
	tb.Helper()
	var lastErr error
	for base := 24000; base+pathBenchSockets <= 65535; base += pathBenchSockets {
		srv, err := New(Config{
			Host:  "127.0.0.1",
			Port:  uint16(base),
			Ports: pathBenchSockets,
			Obs:   rec,
		})
		if err == nil {
			return srv
		}
		lastErr = err
	}
	tb.Fatalf("bind %d consecutive loopback ports: %v", pathBenchSockets, lastErr)
	return nil
}

func newSyscallBenchReceivers(tb testing.TB) []*syscallBenchReceiver {
	tb.Helper()
	recvs := make([]*syscallBenchReceiver, syscallBenchReceivers)
	for i := range recvs {
		conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
		if err != nil {
			for j := 0; j < i; j++ {
				recvs[j].conn.Close()
			}
			tb.Fatalf("listen loopback receiver %d: %v", i, err)
		}
		_ = conn.SetReadBuffer(4 << 20)
		addr := conn.LocalAddr().(*net.UDPAddr)
		recvs[i] = &syscallBenchReceiver{conn: conn, addr: addr}
	}
	return recvs
}

func (sb *syscallBench) startReceivers() {
	for _, r := range sb.recvs {
		sb.wg.Add(1)
		go func(r *syscallBenchReceiver) {
			defer sb.wg.Done()
			buf := make([]byte, 2048)
			for {
				if _, _, err := r.conn.ReadFromUDP(buf); err != nil {
					return
				}
				r.count.Add(1)
			}
		}(r)
	}
}

func (sb *syscallBench) close() {
	if !sb.closed.CompareAndSwap(false, true) {
		return
	}
	for _, r := range sb.recvs {
		r.conn.Close()
	}
	sb.wg.Wait()
	sb.srv.closeSockets()
}

func (sb *syscallBench) received() uint64 {
	var total uint64
	for _, r := range sb.recvs {
		total += r.count.Load()
	}
	return total
}

func newSyscallBench(b *testing.B) *syscallBench {
	b.Helper()
	rec := obs.New(true)
	srv := newSyscallBenchServer(b, rec)
	recvs := newSyscallBenchReceivers(b)

	one, two := denseUnrelRuns()
	items := make([]syscallBenchSession, 0, pathBenchSockets*28)
	srv.mu.Lock()
	for _, sock := range srv.sockets {
		for j := 0; j < 28; j++ {
			id := uint32(len(items) + 1)
			// A distinct receiver address per session within this socket; the
			// same 32-address pool is reused across server sockets.
			addr := recvs[j].addr
			sess := newSession(id, addr, sock, uint64(id), testNow)
			sess.obs = rec
			srv.sessions[id] = sess
			srv.addSessionLocked(sess)
			unrel := one
			if j >= 20 {
				unrel = two
			}
			items = append(items, syscallBenchSession{
				handle: &Session{sess: sess},
				unrel:  unrel,
			})
		}
	}
	srv.mu.Unlock()

	sb := &syscallBench{
		srv:   srv,
		socks: srv.sockets,
		items: items,
		recvs: recvs,
	}
	sb.startReceivers()
	return sb
}

func (sb *syscallBench) stage(tick uint32) {
	srv := sb.srv
	srv.BeginTick(tick)
	for i := range sb.items {
		srv.SendTick(sb.items[i].handle, nil, sb.items[i].unrel)
	}
	srv.EndTick()
}

func (sb *syscallBench) drain(scratch [][]outbound) int {
	srv := sb.srv
	released := 0
	for si, sock := range sb.socks {
		buf := scratch[si][:0]
		writeObs := sock.writeObs
		for {
			batch := sock.out.popBatch(buf[:0], sendBatchMax)
			if len(batch) == 0 {
				break
			}
			batchStart := time.Now()
			if at := batch[0].at; at > 0 {
				if age := (batchStart.UnixNano() - at) / 1000; age > 0 {
					writeObs.ObserveQueueAge(uint64(age))
				}
			}
			end := srv.writeBatchCore(sock, batch, sock.pc.WriteBatch, writeObs, nil, batchStart)
			if !end.IsZero() {
				writeObs.ObserveSendBatch(uint64(end.Sub(batchStart) / time.Microsecond))
			}
			for _, d := range batch {
				srv.release(d)
			}
			released += len(batch)
			buf = batch[:0]
		}
		scratch[si] = buf
	}
	return released
}

func (sb *syscallBench) tick(tick uint32, scratch [][]outbound) int {
	sb.stage(tick)
	return sb.drain(scratch)
}

func newSyscallBenchScratch(nsock int) [][]outbound {
	s := make([][]outbound, nsock)
	for i := range s {
		s[i] = make([]outbound, 0, sendBatchMax)
	}
	return s
}

func BenchmarkSendPathSyscall(b *testing.B) {
	sb := newSyscallBench(b)
	defer sb.close()
	if len(sb.socks) == 0 || sb.socks[0].pc == nil {
		b.Fatal("production send batch path is not active")
	}
	scratch := newSyscallBenchScratch(len(sb.socks))

	tick := uint32(1)
	// Validate the staged shape once before warmup: every socket must hold 64
	// logical datagrams (20*2 + 8*3) and the drain must send all 1,024.
	sb.stage(tick)
	for si, sock := range sb.socks {
		if got := sock.out.len(); got != 64 {
			b.Fatalf("socket %d staged %d datagrams, want 64", si, got)
		}
	}
	if released := sb.drain(scratch); released != pathBenchSockets*64 {
		b.Fatalf("first drain released %d datagrams, want %d", released, pathBenchSockets*64)
	}
	tick++
	for i := 1; i < pathBenchWarmup; i++ {
		sb.tick(tick, scratch)
		tick++
	}
	// Let the receivers finish draining warmup datagrams before zeroing the
	// delivery counter for the timed run.
	time.Sleep(5 * time.Millisecond)
	for _, r := range sb.recvs {
		r.count.Store(0)
	}

	b.ReportAllocs()
	b.ResetTimer()
	sent := 0
	for b.Loop() {
		sent += sb.tick(tick, scratch)
		tick++
	}
	b.StopTimer()

	// Give the loopback receivers a brief non-timed window to drain packets
	// still in kernel buffers before sampling the delivery counter.
	time.Sleep(5 * time.Millisecond)
	ticks := float64(b.N)
	if ticks > 0 {
		b.ReportMetric(float64(sent)/ticks, "sent/tick")
		b.ReportMetric(float64(sb.received())/ticks, "recv/tick")
	}
}
