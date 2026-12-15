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
	Goroutines         int     `json:"goroutines"`
	GOMAXPROCS         int     `json:"gomaxprocs"`
	HeapAllocBytes     uint64  `json:"heap_alloc_bytes"`
	HeapInuseBytes     uint64  `json:"heap_inuse_bytes"`
	HeapSysBytes       uint64  `json:"heap_sys_bytes"`
	TotalAllocBytes    uint64  `json:"total_alloc_bytes"`
	GCCycles           uint32  `json:"gc_cycles"`
	GCPauseLastMicros  uint64  `json:"gc_pause_last_micros"`
	GCPauseMaxMicros   uint64  `json:"gc_pause_max_micros"`
	GCPauseTotalMicros uint64  `json:"gc_pause_total_micros"`
	ProcessCPUSeconds  float64 `json:"process_cpu_seconds"`
}

type dumpView struct {
	Enabled        bool                `json:"enabled"`
	UptimeSeconds  float64             `json:"uptime_seconds"`
	Players        int64               `json:"players"`
	Sessions       int64               `json:"sessions"`
	TickUS         histView            `json:"tick_us"`
	IntervalUS     histView            `json:"interval_us"`
	LatenessUS     histView            `json:"lateness_us"`
	Phases         map[string]histView `json:"phases"`
	SendLockWaitUS histView            `json:"send_lock_wait_us"`
	SendPackUS     histView            `json:"send_pack_us"`
	ScheduleUS     histView            `json:"schedule_us"`
	ScheduleWaitUS histView            `json:"schedule_wait_us"`
	QueueAgeUS     histView            `json:"queue_age_us"`
	Counters       map[string]uint64   `json:"counters"`
	Gauges         map[string]int64    `json:"gauges"`
	Runtime        runtimeView         `json:"runtime"`
}

// DumpJSON writes one compact JSON object with readable names. It is safe from
// any observer goroutine.
func (r *Recorder) DumpJSON(w io.Writer) error {
	if w == nil {
		return errors.New("obs: nil writer")
	}
	s := r.Latest()

	v := dumpView{
		Enabled:        s.Enabled,
		UptimeSeconds:  s.UptimeSeconds,
		Players:        s.Players,
		Sessions:       s.Sessions,
		TickUS:         viewOf(s.Tick),
		IntervalUS:     viewOf(s.Interval),
		LatenessUS:     viewOf(s.Lateness),
		Phases:         make(map[string]histView, NumPhases),
		SendLockWaitUS: viewOf(s.SendLockWait),
		SendPackUS:     viewOf(s.SendPack),
		ScheduleUS:     viewOf(s.Schedule),
		ScheduleWaitUS: viewOf(s.ScheduleWait),
		QueueAgeUS:     viewOf(s.QueueAge),
		Counters:       make(map[string]uint64, NumCounters),
		Gauges:         make(map[string]int64, NumGauges),
		Runtime: runtimeView{
			Goroutines:         s.Goroutines,
			GOMAXPROCS:         s.GOMAXPROCS,
			HeapAllocBytes:     s.HeapAlloc,
			HeapInuseBytes:     s.HeapInuse,
			HeapSysBytes:       s.HeapSys,
			TotalAllocBytes:    s.TotalAlloc,
			GCCycles:           s.GCCycles,
			GCPauseLastMicros:  s.GCPauseLastMicros,
			GCPauseMaxMicros:   s.GCPauseMaxMicros,
			GCPauseTotalMicros: s.GCPauseTotalMicros,
			ProcessCPUSeconds:  s.ProcessCPUSeconds,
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

// windowView is the change since the previous heartbeat. Cumulative
// histograms cannot show whether a spike happened once at join time or is
// still happening, so every heartbeat also reports the last interval's
// distribution.
type windowView struct {
	Seconds        float64             `json:"seconds"`
	Ticks          uint64              `json:"ticks"`
	RateHz         float64             `json:"rate_hz"`
	Tick           histView            `json:"tick_us"`
	Phases         map[string]histView `json:"phases"`
	Interval       histView            `json:"interval_us"`
	Lateness       histView            `json:"lateness_us"`
	StartLag       histView            `json:"start_lag_us"`
	LockWait       histView            `json:"send_lock_wait_us"`
	Pack           histView            `json:"send_pack_us"`
	Schedule       histView            `json:"schedule_us"`
	ScheduleWait   histView            `json:"schedule_wait_us"`
	QueueAge       histView            `json:"queue_age_us"`
	QueueHighWater int64               `json:"queue_high_water"`
	Late           uint64              `json:"late"`
	Missed         uint64              `json:"missed"`
	Slow           uint64              `json:"slow"`
	Catchup        uint64              `json:"catchup"`
	Resyncs        uint64              `json:"resyncs"`
	GCCycles       uint32              `json:"gc_cycles"`
	AllocBytes     uint64              `json:"alloc_bytes"`
	GCPauseTotalUS uint64              `json:"gc_pause_total_us"`
	CPUSeconds     float64             `json:"cpu_seconds"`
	CPUCores       float64             `json:"cpu_cores"`
	InputDrops     uint64              `json:"input_drops"`
	QueueDrops     uint64              `json:"queue_evictions"`
	StateDrops     uint64              `json:"state_drops"`
	SendDrops      uint64              `json:"send_drops"`
	WouldBlock     uint64              `json:"would_block"`
}

type heartbeatView struct {
	TS                  int64               `json:"ts"`
	Players             int64               `json:"players"`
	Sessions            int64               `json:"sessions"`
	TicksTotal          uint64              `json:"ticks_total"`
	TickRateHz          float64             `json:"tick_rate_hz"`
	TickP50US           uint64              `json:"tick_p50_us"`
	TickP95US           uint64              `json:"tick_p95_us"`
	TickP99US           uint64              `json:"tick_p99_us"`
	TickMaxUS           uint64              `json:"tick_max_us"`
	IntervalP50US       uint64              `json:"interval_p50_us"`
	IntervalP95US       uint64              `json:"interval_p95_us"`
	IntervalP99US       uint64              `json:"interval_p99_us"`
	LatenessUS          histView            `json:"lateness_us"`
	StartLagUS          histView            `json:"start_lag_us"`
	SlowTotal           uint64              `json:"slow_total"`
	Phases              map[string]histView `json:"phases"`
	Window              *windowView         `json:"window,omitempty"`
	LateTotal           uint64              `json:"late_total"`
	MissedTotal         uint64              `json:"missed_total"`
	ProcessCPUSeconds   float64             `json:"process_cpu_seconds"`
	HeapMB              float64             `json:"heap_mb"`
	HeapSysMB           float64             `json:"heap_sys_mb"`
	TotalAllocBytes     uint64              `json:"total_alloc_bytes"`
	GCCycles            uint32              `json:"gc_cycles"`
	GCPauseLastUS       uint64              `json:"gc_pause_last_us"`
	GCPauseMaxUS        uint64              `json:"gc_pause_max_us"`
	GCPauseTotalUS      uint64              `json:"gc_pause_total_us"`
	Goroutines          int                 `json:"goroutines"`
	GOMAXPROCS          int                 `json:"gomaxprocs"`
	SendLockWait        histView            `json:"send_lock_wait_us"`
	SendPack            histView            `json:"send_pack_us"`
	Schedule            histView            `json:"schedule_us"`
	ScheduleWait        histView            `json:"schedule_wait_us"`
	QueueAge            histView            `json:"queue_age_us"`
	CatchupTotal        uint64              `json:"catchup_total"`
	ResyncTotal         uint64              `json:"resync_total"`
	SendQueueHighWater  int64               `json:"send_queue_high_water"`
	InputQueueHighWater int64               `json:"input_queue_high_water"`
	BacklogBytes        int64               `json:"backlog_bytes"`
	OldestMS            int64               `json:"oldest_ms"`
	QueueEvictions      uint64              `json:"queue_evictions"`
	StateDrops          uint64              `json:"state_drops"`
	SendDrops           uint64              `json:"send_drops"`
	InputDrops          uint64              `json:"input_drops"`
	WouldBlock          uint64              `json:"would_block"`
	ReliableResends     uint64              `json:"reliable_resends"`
	ReliableTimeouts    uint64              `json:"reliable_timeouts"`
}

// HeartbeatLine returns one compact JSON object without a trailing newline, or
// nil when the recorder is nil or disabled.
func (r *Recorder) HeartbeatLine() []byte {
	if r == nil || !r.enabled {
		return nil
	}
	return r.heartbeatLine(r.Latest(), nil, 0)
}

// heartbeatLine renders a heartbeat from s. When prev is non-nil, it also
// reports the change since prev over seconds of wall time.
func (r *Recorder) heartbeatLine(s Snapshot, prev *Snapshot, seconds float64) []byte {
	heapMB := math.Round(float64(s.HeapAlloc)/(1<<20)*100) / 100
	heapSysMB := math.Round(float64(s.HeapSys)/(1<<20)*100) / 100
	rateHz := 0.0
	if s.UptimeSeconds > 0 {
		rateHz = math.Round(float64(s.Counters[CounterTicks])/s.UptimeSeconds*1000) / 1000
	}
	phases := make(map[string]histView, NumPhases)
	for i := 0; i < int(NumPhases); i++ {
		phases[phaseNames[i]] = viewOf(s.Phases[i])
	}
	var win *windowView
	if prev != nil {
		cpuSeconds := s.ProcessCPUSeconds - prev.ProcessCPUSeconds
		cores := 0.0
		if seconds > 0 {
			cores = cpuSeconds / seconds
		}
		ticks := s.Counters[CounterTicks] - prev.Counters[CounterTicks]
		winRate := 0.0
		if seconds > 0 {
			winRate = math.Round(float64(ticks)/seconds*1000) / 1000
		}
		win = &windowView{
			Seconds:        math.Round(seconds*1000) / 1000,
			Ticks:          ticks,
			RateHz:         winRate,
			Tick:           viewOf(subHist(s.Tick, prev.Tick)),
			Phases:         make(map[string]histView, NumPhases),
			Interval:       viewOf(subHist(s.Interval, prev.Interval)),
			Lateness:       viewOf(subHist(s.Lateness, prev.Lateness)),
			StartLag:       viewOf(subHist(s.StartLag, prev.StartLag)),
			LockWait:       viewOf(subHist(s.SendLockWait, prev.SendLockWait)),
			Pack:           viewOf(subHist(s.SendPack, prev.SendPack)),
			Schedule:       viewOf(subHist(s.Schedule, prev.Schedule)),
			ScheduleWait:   viewOf(subHist(s.ScheduleWait, prev.ScheduleWait)),
			QueueAge:       viewOf(subHist(s.QueueAge, prev.QueueAge)),
			QueueHighWater: s.Gauges[GaugeSendQueueHighWater],
			Late:           s.Counters[CounterLateTicks] - prev.Counters[CounterLateTicks],
			Missed:         s.Counters[CounterMissedTicks] - prev.Counters[CounterMissedTicks],
			Slow:           s.Counters[CounterSlowTicks] - prev.Counters[CounterSlowTicks],
			Catchup:        s.Counters[CounterCatchupTicks] - prev.Counters[CounterCatchupTicks],
			Resyncs:        s.Counters[CounterResyncs] - prev.Counters[CounterResyncs],
			GCCycles:       s.GCCycles - prev.GCCycles,
			AllocBytes:     subUint64(s.TotalAlloc, prev.TotalAlloc),
			GCPauseTotalUS: subUint64(s.GCPauseTotalMicros, prev.GCPauseTotalMicros),
			CPUSeconds:     math.Round(cpuSeconds*1000) / 1000,
			CPUCores:       math.Round(cores*100) / 100,
			InputDrops:     s.Counters[CounterInputDrops] - prev.Counters[CounterInputDrops],
			QueueDrops:     s.Counters[CounterQueueEvictions] - prev.Counters[CounterQueueEvictions],
			StateDrops:     s.Counters[CounterStateDrops] - prev.Counters[CounterStateDrops],
			SendDrops:      s.Counters[CounterSendDrops] - prev.Counters[CounterSendDrops],
			WouldBlock:     s.Counters[CounterWouldBlock] - prev.Counters[CounterWouldBlock],
		}
		for i := 0; i < int(NumPhases); i++ {
			win.Phases[phaseNames[i]] = viewOf(subHist(s.Phases[i], prev.Phases[i]))
		}
	}

	b, err := json.Marshal(heartbeatView{
		TS:                  time.Now().Unix(),
		Players:             s.Players,
		Sessions:            s.Sessions,
		TicksTotal:          s.Counters[CounterTicks],
		TickRateHz:          rateHz,
		TickP50US:           s.Tick.Percentile(0.50),
		TickP95US:           s.Tick.Percentile(0.95),
		TickP99US:           s.Tick.Percentile(0.99),
		TickMaxUS:           s.Tick.Max,
		IntervalP50US:       s.Interval.Percentile(0.50),
		IntervalP95US:       s.Interval.Percentile(0.95),
		IntervalP99US:       s.Interval.Percentile(0.99),
		LatenessUS:          viewOf(s.Lateness),
		StartLagUS:          viewOf(s.StartLag),
		SlowTotal:           s.Counters[CounterSlowTicks],
		Phases:              phases,
		Window:              win,
		LateTotal:           s.Counters[CounterLateTicks],
		MissedTotal:         s.Counters[CounterMissedTicks],
		ProcessCPUSeconds:   math.Round(s.ProcessCPUSeconds*1000) / 1000,
		HeapMB:              heapMB,
		HeapSysMB:           heapSysMB,
		TotalAllocBytes:     s.TotalAlloc,
		GCCycles:            s.GCCycles,
		GCPauseLastUS:       s.GCPauseLastMicros,
		GCPauseMaxUS:        s.GCPauseMaxMicros,
		GCPauseTotalUS:      s.GCPauseTotalMicros,
		Goroutines:          s.Goroutines,
		GOMAXPROCS:          s.GOMAXPROCS,
		SendLockWait:        viewOf(s.SendLockWait),
		SendPack:            viewOf(s.SendPack),
		Schedule:            viewOf(s.Schedule),
		ScheduleWait:        viewOf(s.ScheduleWait),
		QueueAge:            viewOf(s.QueueAge),
		CatchupTotal:        s.Counters[CounterCatchupTicks],
		ResyncTotal:         s.Counters[CounterResyncs],
		SendQueueHighWater:  s.Gauges[GaugeSendQueueHighWater],
		InputQueueHighWater: s.Gauges[GaugeInputQueueHighWater],
		BacklogBytes:        s.Gauges[GaugeReliableBacklogBytes],
		OldestMS:            s.Gauges[GaugeReliableOldestMs],
		QueueEvictions:      s.Counters[CounterQueueEvictions],
		StateDrops:          s.Counters[CounterStateDrops],
		SendDrops:           s.Counters[CounterSendDrops],
		InputDrops:          s.Counters[CounterInputDrops],
		WouldBlock:          s.Counters[CounterWouldBlock],
		ReliableResends:     s.Counters[CounterReliableResends],
		ReliableTimeouts:    s.Counters[CounterReliableTimeouts],
	})
	if err != nil {
		return nil
	}
	return b
}

// subUint64 returns a minus b, saturating at zero.
func subUint64(a, b uint64) uint64 {
	if a > b {
		return a - b
	}
	return 0
}

// subHist returns a minus b over the same fixed buckets, saturating at zero.
// The exact maximum of a difference is not recoverable, so Max is the upper
// bound of the highest occupied bucket.
func subHist(a, b Histogram) Histogram {
	var h Histogram
	for i := range h.Buckets {
		if a.Buckets[i] > b.Buckets[i] {
			h.Buckets[i] = a.Buckets[i] - b.Buckets[i]
		}
	}
	if a.Count > b.Count {
		h.Count = a.Count - b.Count
	}
	if a.Sum > b.Sum {
		h.Sum = a.Sum - b.Sum
	}
	// The exact maximum of a difference is not recoverable, but the highest
	// occupied bucket still gives its upper bound, which matches how the
	// percentiles are reported. The overflow bucket is labelled one
	// microsecond above the last bound instead of borrowing a cumulative
	// maximum from another window.
	for i := len(h.Buckets) - 1; i >= 0; i-- {
		if h.Buckets[i] == 0 {
			continue
		}
		if i == overflowBucket {
			h.Max = bounds[len(bounds)-1] + 1
		} else {
			h.Max = bounds[i]
		}
		break
	}
	return h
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

		var prev *Snapshot
		last := time.Now()
		write := func() {
			s := r.Latest()
			now := time.Now()
			line := r.heartbeatLine(s, prev, now.Sub(last).Seconds())
			if line != nil {
				_, _ = w.Write(append(line, '\n'))
			}
			prev = &s
			last = now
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
