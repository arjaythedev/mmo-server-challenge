package game

// TestTickPercentiles reports the per-tick wall distribution at 2k and 8k.
// BenchmarkTick only reports mean ns/op, which hides the tail that decides
// whether a 20 Hz loop keeps its deadline. The test is opt-in because the
// eight-worker shape is a scheduling check, not a valid run on a 2-core host.
//
//	GOMAXPROCS=2 XF_TICK_PCT=1 go test ./internal/game -run TestTickPercentiles -v
//
// XF_TICK_PCT_N overrides the default 200 measured ticks.
// XF_TICK_PCT_SHAPES overrides the default shapes, comma-separated size:workers
// pairs such as 8000:2 or 2000:2,8000:2.
// XF_TICK_PCT_ALLOC_RUNS sets the ticks per allocation measurement (default 20,
// 0 skips it).
// XF_OBS=1 runs the probe with the production telemetry recorder enabled
// (obs.New(true)); the default is disabled.

import (
	"context"
	"fmt"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"xenofauna/internal/net"
)

const defaultPctShapes = "2000:1,2000:2,2000:8,8000:1,8000:2,8000:8"

type pctShape struct {
	size    int
	workers int
}

func parsePctShapes(raw string) ([]pctShape, error) {
	var shapes []pctShape
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			return nil, fmt.Errorf("empty shape in %q", raw)
		}
		sizeText, workersText, ok := strings.Cut(part, ":")
		if !ok {
			return nil, fmt.Errorf("shape %q must be size:workers", part)
		}
		size, err := strconv.Atoi(sizeText)
		if err != nil || size <= 0 {
			return nil, fmt.Errorf("shape %q has invalid size", part)
		}
		workers, err := strconv.Atoi(workersText)
		if err != nil || workers < 1 || workers > 8 {
			return nil, fmt.Errorf("shape %q must use 1 to 8 workers", part)
		}
		shapes = append(shapes, pctShape{size: size, workers: workers})
	}
	return shapes, nil
}

func TestParsePctShapes(t *testing.T) {
	got, err := parsePctShapes(" 8000:2, 2000:1 ")
	if err != nil {
		t.Fatalf("parsePctShapes valid input: %v", err)
	}
	want := []pctShape{{size: 8000, workers: 2}, {size: 2000, workers: 1}}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("parsePctShapes = %+v, want %+v", got, want)
	}
	for _, raw := range []string{"", "8000", "8000:0", "8000:9", "0:2", "a:2", "8000:2,"} {
		if _, err := parsePctShapes(raw); err == nil {
			t.Errorf("parsePctShapes(%q) succeeded, want error", raw)
		}
	}
}

// pctTransport is safe with parallel send workers, unlike crowdTransport,
// because the worker shards update an atomic rather than a plain field. It
// takes the production FrameRun path through a zero Server pool.
type pctTransport struct {
	srv        net.Server
	relBytes   atomic.Int64
	unrelBytes atomic.Int64
}

func (t *pctTransport) Session(uint32) *net.Session { return nil }

func (t *pctTransport) SendTick(_ *net.Session, reliable, unreliable []byte) {
	t.relBytes.Add(int64(len(reliable)))
	t.unrelBytes.Add(int64(len(unreliable)))
}

func (t *pctTransport) NewFrameRun() *net.FrameRun { return t.srv.NewFrameRun() }

func (t *pctTransport) SendTickFrames(_ *net.Session, reliable []byte, run *net.FrameRun) {
	t.relBytes.Add(int64(len(reliable)))
	var n int64
	run.EachChunk(func(p []byte, _, _ bool) bool {
		n += int64(len(p))
		return true
	})
	t.unrelBytes.Add(n)
	run.Reset()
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

	shapeSpec := os.Getenv("XF_TICK_PCT_SHAPES")
	if shapeSpec == "" {
		shapeSpec = defaultPctShapes
	}
	shapes, err := parsePctShapes(shapeSpec)
	if err != nil {
		t.Fatalf("XF_TICK_PCT_SHAPES: %v", err)
	}

	allocRuns := 20
	if v := os.Getenv("XF_TICK_PCT_ALLOC_RUNS"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			t.Fatalf("XF_TICK_PCT_ALLOC_RUNS=%q is not a non-negative integer", v)
		}
		allocRuns = n
	}

	for _, shape := range shapes {
		name := fmt.Sprintf("%dk/w%d", shape.size/1000, shape.workers)
		t.Run(name, func(t *testing.T) {
			tr := &pctTransport{}
			e, _, _ := newCrowdEngine(crowdConfig{players: shape.size, mode: crowdBot, seed: crowdSeed}, tr)
			setWorkers(e, shape.workers)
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
			if allocRuns > 0 {
				allocs := testing.AllocsPerRun(allocRuns, func() { e.tick() })
				t.Logf("tick_pct size=%d workers=%d p50_us=%d p95_us=%d p99_us=%d p999_us=%d max_us=%d ns_per_tick=%d allocs_per_tick=%.1f",
					shape.size, shape.workers,
					pctDuration(durations, 0.50).Microseconds(),
					pctDuration(durations, 0.95).Microseconds(),
					pctDuration(durations, 0.99).Microseconds(),
					pctDuration(durations, 0.999).Microseconds(),
					durations[len(durations)-1].Microseconds(),
					total.Nanoseconds()/int64(ticks),
					allocs)
			} else {
				t.Logf("tick_pct size=%d workers=%d p50_us=%d p95_us=%d p99_us=%d p999_us=%d max_us=%d ns_per_tick=%d allocs_per_tick=skipped",
					shape.size, shape.workers,
					pctDuration(durations, 0.50).Microseconds(),
					pctDuration(durations, 0.95).Microseconds(),
					pctDuration(durations, 0.99).Microseconds(),
					pctDuration(durations, 0.999).Microseconds(),
					durations[len(durations)-1].Microseconds(),
					total.Nanoseconds()/int64(ticks))
			}
		})
	}
}
