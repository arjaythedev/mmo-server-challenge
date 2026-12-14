package game

// TestTickPercentiles reports the per-tick wall distribution at 2k and 8k.
// BenchmarkTick only reports mean ns/op, which hides the tail that decides
// whether a 20 Hz loop keeps its deadline. The test is opt-in because the
// eight-worker shape is a scheduling check, not a valid run on a 2-core host.
//
//	GOMAXPROCS=2 XF_TICK_PCT=1 go test ./internal/game -run TestTickPercentiles -v
//
// XF_TICK_PCT_N overrides the default 200 measured ticks.

import (
	"context"
	"fmt"
	"math"
	"os"
	"sort"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"xenofauna/internal/net"
)

// pctTransport is safe with parallel send workers, unlike crowdTransport,
// because the worker shards update an atomic rather than a plain field.
type pctTransport struct {
	relBytes   atomic.Int64
	unrelBytes atomic.Int64
}

func (t *pctTransport) Session(uint32) *net.Session { return nil }

func (t *pctTransport) SendReliableTo(_ *net.Session, frames []byte) {
	t.relBytes.Add(int64(len(frames)))
}

func (t *pctTransport) SendUnreliableTo(_ *net.Session, frames []byte) {
	t.unrelBytes.Add(int64(len(frames)))
}

func (t *pctTransport) BeginTick(uint32) {}
func (t *pctTransport) EndTick()         {}
func (t *pctTransport) Run(ctx context.Context) error {
	<-ctx.Done()
	return nil
}

// setWorkers resizes the send pool outside the benchmark timer. newCrowdEngine
// forces one worker, so the percentile test can choose the shape explicitly.
func setWorkers(e *Engine, n int) {
	if n < 1 {
		n = 1
	}
	if n > 8 {
		n = 8
	}
	e.workers = n
	if cap(e.shards) < n {
		e.shards = make([][]*viewer, n)
	} else {
		e.shards = e.shards[:n]
	}
	for i := range e.shards {
		e.shards[i] = e.shards[i][:0]
	}
	if cap(e.scratch) < n {
		e.scratch = make([]*viewScratch, n)
	} else {
		e.scratch = e.scratch[:n]
	}
	for i := range e.scratch {
		if e.scratch[i] == nil {
			e.scratch[i] = &viewScratch{}
		}
	}
}

// pctDuration returns the nearest-rank percentile of an ascending slice.
func pctDuration(sorted []time.Duration, q float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	i := int(math.Ceil(q*float64(len(sorted)))) - 1
	if i < 0 {
		i = 0
	}
	if i >= len(sorted) {
		i = len(sorted) - 1
	}
	return sorted[i]
}

func TestTickPercentiles(t *testing.T) {
	if os.Getenv("XF_TICK_PCT") == "" {
		t.Skip("set XF_TICK_PCT=1 to run the percentile tick probe")
	}
	ticks := 200
	if v := os.Getenv("XF_TICK_PCT_N"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			t.Fatalf("XF_TICK_PCT_N=%q is not a positive integer", v)
		}
		ticks = n
	}

	for _, size := range []int{2000, 8000} {
		for _, workers := range []int{1, 2, 8} {
			name := fmt.Sprintf("%dk/w%d", size/1000, workers)
			t.Run(name, func(t *testing.T) {
				tr := &pctTransport{}
				e, _, _ := newCrowdEngine(crowdConfig{players: size, mode: crowdBot, seed: crowdSeed}, tr)
				setWorkers(e, workers)
				for i := 0; i < crowdWarmup; i++ {
					e.tick()
				}

				durations := make([]time.Duration, ticks)
				var total time.Duration
				for i := range durations {
					start := time.Now()
					e.tick()
					durations[i] = time.Since(start)
					total += durations[i]
				}
				sort.Slice(durations, func(i, j int) bool {
					return durations[i] < durations[j]
				})
				allocs := testing.AllocsPerRun(20, func() { e.tick() })
				t.Logf("tick_pct size=%d workers=%d p50_us=%d p95_us=%d p99_us=%d max_us=%d ns_per_tick=%d allocs_per_tick=%.1f",
					size, workers,
					pctDuration(durations, 0.50).Microseconds(),
					pctDuration(durations, 0.95).Microseconds(),
					pctDuration(durations, 0.99).Microseconds(),
					durations[len(durations)-1].Microseconds(),
					total.Nanoseconds()/int64(ticks),
					allocs)
			})
		}
	}
}
