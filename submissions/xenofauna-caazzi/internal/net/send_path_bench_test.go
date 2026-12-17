package net

// Production-like send path benchmark. It drives the real server staging and
// commit code with 16 sockets and a dense-crowd frame mix at 10.5k/11k
// sessions, production telemetry enabled, the engine's sharded SendTick
// workers, and a per-socket writer draining the queues in sendBatchMax batches.
//
// Modeled:
//   - 16 sockets with stable per-socket session order, sendQueueDepth queues.
//   - 2 to 3 DATA segments per session per tick matching the official ~34 KB/s
//     dense-crowd traffic (one or two full STATE frames plus TICK_END).
//   - Engine-style sharded SendTick workers (GOMAXPROCS capped at 8) spawned
//     once per tick, with a real time.Now per SendTick as in Server.SendTick.
//   - Server.BeginTick / Server.SendTick / Server.EndTick: stageTick, its
//     session lock, pooled buffer acquisition, collectTick, sendGate, parallel
//     per-socket sendOut commit.
//   - Writer drain CPU: outQueue popBatch(sendBatchMax), queue-age and batch
//     telemetry timestamps, writeBatchCore message-array setup and counter
//     publication, and pooled buffer release.
//
// Bypassed: the actual sendmmsg syscall and kernel/UDP loopback delivery.
// writeBatchCore is called with a no-op send function that reports every
// message sent. Engine frame encoding/snapshot building and the engine send
// workers live in internal/game (BenchmarkProductionTick). Reliable frame
// staging is not exercised on every tick because a settled dense crowd has
// almost no reliable traffic outside hotspot jumps.
//
// Run paired A/B with production telemetry:
//
//	GOMAXPROCS=2 BENCH_PKG=./internal/net BENCH_REGEX='^BenchmarkSendPath$/^(10k5|11k)$' \
//		go test ./internal/net -run '^$' -bench '^BenchmarkSendPath$' -benchmem

import (
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/net/ipv4"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

const (
	pathBenchSockets = 16
	pathBenchWarmup  = 8
)

type pathBenchSession struct {
	sess  *Session
	unrel []byte
}

type pathBench struct {
	srv       *Server
	socks     []*socket
	rec       *obs.Recorder
	workers   int
	workerFns []func()
	wg        sync.WaitGroup
}

// noopWriteBatch stands in for ipv4.PacketConn.WriteBatch so writeBatchCore's
// message-array setup, telemetry timestamps and counter publication are
// measured without kernel sendmmsg cost.
func noopWriteBatch(msgs []ipv4.Message, _ int) (int, error) {
	return len(msgs), nil
}

func maxPayloadStateFrame() []byte {
	// A full STATE frame is 105 records of 13 bytes plus the 9-byte header.
	return stateFrame(proto.StateRecord*105 + 6)
}

func denseUnrelRuns() (one, two []byte) {
	// One full STATE frame plus TICK_END spills into two segments; two full
	// STATE frames plus TICK_END spills into three. Mixing them gives about
	// 1.75 segments and ~1.8 KB per player per tick, close to the official
	// dense-crowd hold traffic.
	state := maxPayloadStateFrame()
	end := proto.AppendTickEnd(nil, 1, 0, 0, 0, 0, 0)
	one = append(append(append([]byte(nil), state...), end...), make([]byte, 0)...)
	two = append(append(append(append([]byte(nil), state...), state...), end...), make([]byte, 0)...)
	return one, two
}

func newPathBench(tb testing.TB, n int) *pathBench {
	tb.Helper()
	rec := obs.New(true)
	srv := &Server{
		now:       time.Now,
		obs:       rec,
		sessions:  make(map[uint32]*session),
		byAddr:    make(map[string]*session),
		batchSend: true,
	}
	srv.schedObs = rec.Observer()
	srv.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }

	socks := make([]*socket, pathBenchSockets)
	for i := range socks {
		socks[i] = &socket{
			server:   srv,
			out:      newOutQueue(sendQueueDepth),
			writeObs: rec.Observer(),
			msgs:     make([]ipv4.Message, sendBatchMax),
			bufs:     make([][1][]byte, sendBatchMax),
		}
	}
	srv.sockets = socks

	one, two := denseUnrelRuns()
	items := make([]pathBenchSession, n)
	for i := 0; i < n; i++ {
		sock := socks[i%len(socks)]
		id := uint32(i + 1)
		sess := newSession(id, testAddr("203.0.113.80", 46000+i), sock, uint64(id), testNow)
		sess.obs = rec
		srv.sessions[id] = sess
		srv.addSessionLocked(sess)
		unrel := one
		if i%4 == 0 {
			unrel = two
		}
		items[i] = pathBenchSession{sess: &Session{sess: sess}, unrel: unrel}
	}

	workers := runtime.GOMAXPROCS(0)
	if workers > 8 {
		workers = 8
	}
	if workers < 1 {
		workers = 1
	}
	shards := make([][]pathBenchSession, workers)
	for i := range items {
		w := int(uint32(i+1) % uint32(workers))
		shards[w] = append(shards[w], items[i])
	}
	pb := &pathBench{srv: srv, socks: socks, rec: rec, workers: workers}
	pb.workerFns = make([]func(), workers)
	for w := range pb.workerFns {
		shard := shards[w]
		pb.workerFns[w] = func() {
			defer pb.wg.Done()
			for i := range shard {
				pb.srv.SendTick(shard[i].sess, nil, shard[i].unrel)
			}
		}
	}
	return pb
}

// pathBenchTick runs one complete staged tick and drains every socket queue in
// writer-sized batches, returning the number of datagrams released.
func (pb *pathBench) tick(tick uint32, scratch [][]outbound) int {
	srv := pb.srv
	srv.BeginTick(tick)
	pb.wg.Add(pb.workers)
	for _, fn := range pb.workerFns {
		go fn()
	}
	pb.wg.Wait()
	srv.EndTick()

	released := 0
	for si, sock := range pb.socks {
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
			end := srv.writeBatchCore(sock, batch, noopWriteBatch, writeObs, nil, batchStart)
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

func (pb *pathBench) newScratch() [][]outbound {
	s := make([][]outbound, len(pb.socks))
	for i := range s {
		s[i] = make([]outbound, 0, sendBatchMax)
	}
	return s
}

func BenchmarkSendPath(b *testing.B) {
	for _, tc := range []struct {
		name    string
		players int
	}{
		{"10k5", 10500},
		{"11k", 11000},
	} {
		b.Run(tc.name, func(b *testing.B) {
			pb := newPathBench(b, tc.players)
			scratch := pb.newScratch()
			for i := 0; i < pathBenchWarmup; i++ {
				pb.tick(uint32(i+2), scratch)
			}
			b.ReportAllocs()
			b.ResetTimer()
			released := 0
			for i := 0; b.Loop(); i++ {
				released += pb.tick(uint32(pathBenchWarmup+i+2), scratch)
			}
			b.StopTimer()
			ticks := float64(b.N)
			b.ReportMetric(float64(released)/ticks, "dgram/tick")
		})
	}
}

// BenchmarkWriteBatchNoop isolates the per-batch writer CPU at the production
// sendBatchMax of 64: message array setup, telemetry timestamps and counter
// publication without queue pop or kernel sendmmsg.
func BenchmarkWriteBatchNoop(b *testing.B) {
	s, sock := newBatchSocket()
	sock.writeObs = s.obs.Observer()
	sock.msgs = make([]ipv4.Message, sendBatchMax)
	sock.bufs = make([][1][]byte, sendBatchMax)
	pkts := make([]outbound, sendBatchMax)
	for i := range pkts {
		pkts[i] = outbound{
			addr: testAddr("203.0.113.10", 45000+i),
			data: make([]byte, 1395),
		}
	}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		s.writeBatchCore(sock, pkts, noopWriteBatch, sock.writeObs, nil, time.Time{})
	}
}

func benchPct(sorted []time.Duration, q float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	i := int(float64(len(sorted))*q+0.999999999) - 1
	if i < 0 {
		i = 0
	}
	if i >= len(sorted) {
		i = len(sorted) - 1
	}
	return sorted[i]
}

func sortDurations(d []time.Duration) {
	for i := 1; i < len(d); i++ {
		for j := i; j > 0 && d[j] < d[j-1]; j-- {
			d[j], d[j-1] = d[j-1], d[j]
		}
	}
}

// TestSendPathPhases is the opt-in phase probe for the production-like send
// path. It reports p50/p95/p99 for staging (send), EndTick commit (send_pack)
// and writer drain with production telemetry enabled, plus allocs per tick.
//
//	GOMAXPROCS=2 XF_SEND_PHASES=1 go test ./internal/net -run TestSendPathPhases -v
func TestSendPathPhases(t *testing.T) {
	if testing.Short() {
		t.Skip("send path phase probe skipped in short mode")
	}
	if os.Getenv("XF_SEND_PHASES") == "" {
		t.Skip("set XF_SEND_PHASES=1 to run the send path phase probe")
	}
	ticks := 100
	if v := os.Getenv("XF_SEND_PHASES_N"); v != "" {
		var err error
		ticks, err = strconv.Atoi(v)
		if err != nil || ticks <= 0 {
			t.Fatalf("XF_SEND_PHASES_N=%q is not a positive integer", v)
		}
	}
	shapes := []int{10500, 11000}
	if v := os.Getenv("XF_SEND_PHASES_SIZES"); v != "" {
		shapes = parseSizeList(t, v)
	}
	allocRuns := 10
	if v := os.Getenv("XF_SEND_PHASES_ALLOC_RUNS"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			t.Fatalf("XF_SEND_PHASES_ALLOC_RUNS=%q is not a non-negative integer", v)
		}
		allocRuns = n
	}
	for _, n := range shapes {
		pb := newPathBench(t, n)
		scratch := pb.newScratch()
		for i := 0; i < pathBenchWarmup; i++ {
			pb.tick(uint32(i+2), scratch)
		}
		sendDur := make([]time.Duration, ticks)
		packDur := make([]time.Duration, ticks)
		drainDur := make([]time.Duration, ticks)
		totalDur := make([]time.Duration, ticks)
		for i := 0; i < ticks; i++ {
			tick := uint32(pathBenchWarmup + i + 2)
			start := time.Now()
			pb.srv.BeginTick(tick)
			pb.wg.Add(pb.workers)
			for _, fn := range pb.workerFns {
				go fn()
			}
			pb.wg.Wait()
			afterSend := time.Now()
			pb.srv.EndTick()
			afterPack := time.Now()
			// Drain in the same tick helper shape without re-running EndTick.
			for si, sock := range pb.socks {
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
					end := pb.srv.writeBatchCore(sock, batch, noopWriteBatch, writeObs, nil, batchStart)
					if !end.IsZero() {
						writeObs.ObserveSendBatch(uint64(end.Sub(batchStart) / time.Microsecond))
					}
					for _, d := range batch {
						pb.srv.release(d)
					}
					buf = batch[:0]
				}
				scratch[si] = buf
			}
			afterDrain := time.Now()
			sendDur[i] = afterSend.Sub(start)
			packDur[i] = afterPack.Sub(afterSend)
			drainDur[i] = afterDrain.Sub(afterPack)
			totalDur[i] = afterDrain.Sub(start)
		}
		allocs := -1.0
		if allocRuns > 0 {
			allocs = testing.AllocsPerRun(allocRuns, func() {
				pb.tick(uint32(ticks+pathBenchWarmup+3), scratch)
			})
		}
		for _, d := range [][]time.Duration{sendDur, packDur, drainDur, totalDur} {
			sortDurations(d)
		}
		t.Logf("send_path_pct size=%d workers=%d send_p50_us=%d send_p95_us=%d send_p99_us=%d send_pack_p50_us=%d send_pack_p95_us=%d send_pack_p99_us=%d drain_p50_us=%d drain_p95_us=%d drain_p99_us=%d total_p50_us=%d total_p95_us=%d total_p99_us=%d allocs_per_tick=%.2f",
			n, pb.workers,
			benchPct(sendDur, 0.50).Microseconds(), benchPct(sendDur, 0.95).Microseconds(), benchPct(sendDur, 0.99).Microseconds(),
			benchPct(packDur, 0.50).Microseconds(), benchPct(packDur, 0.95).Microseconds(), benchPct(packDur, 0.99).Microseconds(),
			benchPct(drainDur, 0.50).Microseconds(), benchPct(drainDur, 0.95).Microseconds(), benchPct(drainDur, 0.99).Microseconds(),
			benchPct(totalDur, 0.50).Microseconds(), benchPct(totalDur, 0.95).Microseconds(), benchPct(totalDur, 0.99).Microseconds(),
			allocs)
	}
}

func parseSizeList(t *testing.T, raw string) []int {
	t.Helper()
	var out []int
	for _, part := range strings.Split(raw, ",") {
		if part == "" {
			continue
		}
		n, err := strconv.Atoi(part)
		if err != nil || n <= 0 {
			t.Fatalf("XF_SEND_PHASES_SIZES: invalid size %q", part)
		}
		out = append(out, n)
	}
	if len(out) == 0 {
		t.Fatalf("XF_SEND_PHASES_SIZES=%q produced no sizes", raw)
	}
	return out
}

func fmtSize(n int) string {
	return fmt.Sprintf("%d", n)
}
