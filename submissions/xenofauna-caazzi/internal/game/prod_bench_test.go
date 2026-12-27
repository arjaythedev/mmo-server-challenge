package game

// Production-like engine tick harness. It drives the real Engine.tick() with
// production telemetry enabled (obs.New(true)), the real crowd mix, and the
// engine's sharded sendAll workers at 10.5k and 11k players. The transport is a
// no-op sink: frame encoding, snapshot building, movement, species/beacon and
// sendAll are real, while Server staging/commit and the socket writer path are
// measured separately in internal/net (BenchmarkSendPath / TestSendPathPhases)
// because net cannot import game without an import cycle and has no exported
// session injection hook.
//
// Run the phase probe:
//
//	GOMAXPROCS=2 XF_PROD_TICK=1 go test ./internal/game -run TestProductionTickPhases -v
//
// Run the benchmark (fast enough for paired A/B):
//
//	GOMAXPROCS=2 XF_OBS=1 go test ./internal/game -run '^$' \
//		-bench '^BenchmarkProductionTick$/^10k5$' -benchtime=1s -count=1

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"xenofauna/internal/net"
	"xenofauna/internal/obs"
)

// prodTickTransport discards frame runs without atomics or allocation. The
// engine's sendAll workers call it for every viewer; the real Server staging
// and commit work is covered by internal/net's send path harness.
type prodTickTransport struct {
	srv net.Server
}

func (*prodTickTransport) Session(uint32) *net.Session          { return nil }
func (*prodTickTransport) SendTick(_ *net.Session, _, _ []byte) {}
func (*prodTickTransport) BeginTick(uint32)                     {}
func (*prodTickTransport) EndTick()                             {}
func (*prodTickTransport) Run(ctx context.Context) error {
	<-ctx.Done()
	return nil
}

func (t *prodTickTransport) NewFrameRun() *net.FrameRun { return t.srv.NewFrameRun() }
func (*prodTickTransport) SendTickFrames(_ *net.Session, _ []byte, run *net.FrameRun) {
	run.Reset()
}

func newProdTickEngine(players int) *Engine {
	e, _, _ := newCrowdEngine(crowdConfig{players: players, mode: crowdBot, seed: crowdSeed}, &prodTickTransport{})
	// newCrowdEngine forces one send worker for the serial crowd benchmarks;
	// this harness mirrors initSendWorkers so sendAll uses the production shape.
	workers := runtime.GOMAXPROCS(0)
	if workers > 8 {
		workers = 8
	}
	if workers < 1 {
		workers = 1
	}
	setWorkers(e, workers)
	// newCrowdEngine gates telemetry on XF_OBS; this harness always measures
	// the production path with telemetry enabled.
	e.obs = obs.New(true)
	return e
}

func parseProdSizes(t *testing.T, raw string) []int {
	t.Helper()
	var out []int
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		n, err := strconv.Atoi(part)
		if err != nil || n <= 0 {
			t.Fatalf("invalid size %q in %q", part, raw)
		}
		out = append(out, n)
	}
	if len(out) == 0 {
		t.Fatalf("no sizes in %q", raw)
	}
	return out
}

// BenchmarkProductionTick measures one real Engine.tick() at dense crowd sizes
// with production telemetry enabled. It includes movement, buildSnapshot,
// species/beacon, sendAll workers and obs EndTick, with a no-op transport.
// Pair it with internal/net BenchmarkSendPath when a slice touches staging or
// commit.
func BenchmarkProductionTick(b *testing.B) {
	cases := []struct {
		name    string
		players int
	}{
		{"10k5", 10500},
		{"11k", 11000},
	}
	for _, tc := range cases {
		b.Run(tc.name, func(b *testing.B) {
			e := newProdTickEngine(tc.players)
			for i := 0; i < 8; i++ {
				e.tick()
			}
			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				e.tick()
			}
			b.StopTimer()
		})
	}
}

// TestProductionTickPhases reports p50/p95/p99 for the Engine tick phases with
// production telemetry enabled, plus allocations per tick. Percentiles come
// from the production obs histograms after a forced publish; buckets are the
// production bounds (microseconds). The measured ticks exclude warmup, and a
// fresh recorder is installed after warmup so warmup samples are not counted.
//
//	GOMAXPROCS=2 XF_PROD_TICK=1 XF_PROD_TICK_SIZES=10500,11000 \
//		XF_PROD_TICK_N=50 XF_PROD_TICK_ALLOC_RUNS=10 \
//		go test ./internal/game -run TestProductionTickPhases -v -count=1
func TestProductionTickPhases(t *testing.T) {
	if os.Getenv("XF_PROD_TICK") == "" {
		t.Skip("set XF_PROD_TICK=1 to run the production tick phase probe")
	}
	ticks := 50
	if v := os.Getenv("XF_PROD_TICK_N"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			t.Fatalf("XF_PROD_TICK_N=%q is not a positive integer", v)
		}
		ticks = n
	}
	allocRuns := 10
	if v := os.Getenv("XF_PROD_TICK_ALLOC_RUNS"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			t.Fatalf("XF_PROD_TICK_ALLOC_RUNS=%q is not a non-negative integer", v)
		}
		allocRuns = n
	}
	sizesRaw := os.Getenv("XF_PROD_TICK_SIZES")
	sizes := []int{10500, 11000}
	if sizesRaw != "" {
		sizes = parseProdSizes(t, sizesRaw)
	}

	for _, n := range sizes {
		t.Run(fmt.Sprintf("%d", n), func(t *testing.T) {
			e := newProdTickEngine(n)
			for i := 0; i < 8; i++ {
				e.tick()
			}
			// Start the measured window with a fresh recorder so histograms
			// contain only the measured ticks.
			e.obs = obs.New(true)

			start := time.Now()
			for i := 0; i < ticks; i++ {
				e.tick()
			}
			elapsed := time.Since(start)

			// Force one publish after the one-second throttle without adding
			// a sample to the phases we report.
			time.Sleep(1100 * time.Millisecond)
			e.obs.BeginTick(time.Now())
			e.obs.EndTick()
			snap := e.obs.Latest()

			allocs := -1.0
			if allocRuns > 0 {
				allocs = testing.AllocsPerRun(allocRuns, func() { e.tick() })
			}

			hist := func(p obs.Phase) (uint64, uint64, uint64) {
				h := snap.Phases[p]
				return h.Percentile(0.50), h.Percentile(0.95), h.Percentile(0.99)
			}
			snap50, snap95, snap99 := hist(obs.PhaseSnapshot)
			send50, send95, send99 := hist(obs.PhaseSend)
			pack50, pack95, pack99 := hist(obs.PhaseSendPack)
			move50, move95, move99 := hist(obs.PhaseMovement)
			spec50, spec95, spec99 := hist(obs.PhaseSpecies)
			tot50, tot95, tot99 := snap.Tick.Percentile(0.50), snap.Tick.Percentile(0.95), snap.Tick.Percentile(0.99)
			t.Logf("prod_tick_pct size=%d ticks=%d ns_per_tick=%d allocs_per_tick=%.2f snapshot_p50_us=%d snapshot_p95_us=%d snapshot_p99_us=%d send_p50_us=%d send_p95_us=%d send_p99_us=%d send_pack_p50_us=%d send_pack_p95_us=%d send_pack_p99_us=%d movement_p50_us=%d movement_p95_us=%d movement_p99_us=%d species_p50_us=%d species_p95_us=%d species_p99_us=%d tick_p50_us=%d tick_p95_us=%d tick_p99_us=%d",
				n, ticks, elapsed.Nanoseconds()/int64(ticks), allocs,
				snap50, snap95, snap99, send50, send95, send99, pack50, pack95, pack99,
				move50, move95, move99, spec50, spec95, spec99, tot50, tot95, tot99)
		})
	}
}
