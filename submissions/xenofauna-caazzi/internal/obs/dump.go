package obs

import (
	"encoding/json"
	"errors"
	"io"
	"math"
	"sync"
	"time"
)

type histView struct {
	Count uint64 `json:"count"`
	P50   uint64 `json:"p50"`
	P95   uint64 `json:"p95"`
	P99   uint64 `json:"p99"`
	Max   uint64 `json:"max"`
}

func viewOf(h Histogram) histView {
	return histView{
		Count: h.Count,
		P50:   h.Percentile(0.50),
		P95:   h.Percentile(0.95),
		P99:   h.Percentile(0.99),
		Max:   h.Max,
	}
}

type runtimeView struct {
	Goroutines        int     `json:"goroutines"`
	HeapAllocBytes    uint64  `json:"heap_alloc_bytes"`
	HeapInuseBytes    uint64  `json:"heap_inuse_bytes"`
	HeapSysBytes      uint64  `json:"heap_sys_bytes"`
	GCCycles          uint32  `json:"gc_cycles"`
	GCPauseLastMicros uint64  `json:"gc_pause_last_micros"`
	ProcessCPUSeconds float64 `json:"process_cpu_seconds"`
}

type dumpView struct {
	Enabled       bool                `json:"enabled"`
	UptimeSeconds float64             `json:"uptime_seconds"`
	Players       int64               `json:"players"`
	Sessions      int64               `json:"sessions"`
	TickUS        histView            `json:"tick_us"`
	IntervalUS    histView            `json:"interval_us"`
	LatenessUS    histView            `json:"lateness_us"`
	Phases        map[string]histView `json:"phases"`
	Counters      map[string]uint64   `json:"counters"`
	Gauges        map[string]int64    `json:"gauges"`
	Runtime       runtimeView         `json:"runtime"`
}

// DumpJSON writes one compact JSON object with readable names. It is safe from
// any observer goroutine.
func (r *Recorder) DumpJSON(w io.Writer) error {
	if w == nil {
		return errors.New("obs: nil writer")
	}
	s := r.Latest()

	v := dumpView{
		Enabled:       s.Enabled,
		UptimeSeconds: s.UptimeSeconds,
		Players:       s.Players,
		Sessions:      s.Sessions,
		TickUS:        viewOf(s.Tick),
		IntervalUS:    viewOf(s.Interval),
		LatenessUS:    viewOf(s.Lateness),
		Phases:        make(map[string]histView, NumPhases),
		Counters:      make(map[string]uint64, NumCounters),
		Gauges:        make(map[string]int64, NumGauges),
		Runtime: runtimeView{
			Goroutines:        s.Goroutines,
			HeapAllocBytes:    s.HeapAlloc,
			HeapInuseBytes:    s.HeapInuse,
			HeapSysBytes:      s.HeapSys,
			GCCycles:          s.GCCycles,
			GCPauseLastMicros: s.GCPauseLastMicros,
			ProcessCPUSeconds: s.ProcessCPUSeconds,
		},
	}
	for i := 0; i < int(NumPhases); i++ {
		v.Phases[phaseNames[i]] = viewOf(s.Phases[i])
	}
	for i := 0; i < int(NumCounters); i++ {
		v.Counters[counterNames[i]] = s.Counters[i]
	}
	for i := 0; i < int(NumGauges); i++ {
		v.Gauges[gaugeNames[i]] = s.Gauges[i]
	}

	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = w.Write(b)
	return err
}

type heartbeatView struct {
	TS           int64   `json:"ts"`
	Players      int64   `json:"players"`
	Sessions     int64   `json:"sessions"`
	TickP50US    uint64  `json:"tick_p50_us"`
	TickP95US    uint64  `json:"tick_p95_us"`
	TickP99US    uint64  `json:"tick_p99_us"`
	TickMaxUS    uint64  `json:"tick_max_us"`
	LateTotal    uint64  `json:"late_total"`
	MissedTotal  uint64  `json:"missed_total"`
	HeapMB       float64 `json:"heap_mb"`
	Goroutines   int     `json:"goroutines"`
	BacklogBytes int64   `json:"backlog_bytes"`
	OldestMS     int64   `json:"oldest_ms"`
}

// HeartbeatLine returns one compact JSON object without a trailing newline, or
// nil when the recorder is nil or disabled.
func (r *Recorder) HeartbeatLine() []byte {
	if r == nil || !r.enabled {
		return nil
	}
	s := r.Latest()
	heapMB := math.Round(float64(s.HeapAlloc)/(1<<20)*100) / 100

	b, err := json.Marshal(heartbeatView{
		TS:           time.Now().Unix(),
		Players:      s.Players,
		Sessions:     s.Sessions,
		TickP50US:    s.Tick.Percentile(0.50),
		TickP95US:    s.Tick.Percentile(0.95),
		TickP99US:    s.Tick.Percentile(0.99),
		TickMaxUS:    s.Tick.Max,
		LateTotal:    s.Counters[CounterLateTicks],
		MissedTotal:  s.Counters[CounterMissedTicks],
		HeapMB:       heapMB,
		Goroutines:   s.Goroutines,
		BacklogBytes: s.Gauges[GaugeReliableBacklogBytes],
		OldestMS:     s.Gauges[GaugeReliableOldestMs],
	})
	if err != nil {
		return nil
	}
	return b
}

// RunHeartbeat writes a heartbeat line every interval. The returned stop is
// idempotent and waits for the goroutine to exit. A nil or disabled recorder,
// a nil writer or an interval <= 0 returns a no-op stop.
func RunHeartbeat(r *Recorder, interval time.Duration, w io.Writer) (stop func()) {
	if r == nil || !r.enabled || w == nil || interval <= 0 {
		return func() {}
	}

	stopCh := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		t := time.NewTicker(interval)
		defer t.Stop()

		write := func() {
			if line := r.HeartbeatLine(); line != nil {
				_, _ = w.Write(append(line, '\n'))
			}
		}
		write()
		for {
			select {
			case <-t.C:
				write()
			case <-stopCh:
				return
			}
		}
	}()

	var once sync.Once
	return func() {
		once.Do(func() {
			close(stopCh)
			<-done
		})
	}
}
