package obs

import (
	"encoding/json"
	"errors"
	"io"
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
	SendSyscallUS  histView            `json:"send_syscall_us"`
	SendBatchUS    histView            `json:"send_batch_us"`
	ReadSyscallUS  histView            `json:"read_syscall_us"`
	ReadProcessUS  histView            `json:"read_process_us"`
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
		SendSyscallUS:  viewOf(s.SendSyscall),
		SendBatchUS:    viewOf(s.SendBatch),
		ReadSyscallUS:  viewOf(s.ReadSyscall),
		ReadProcessUS:  viewOf(s.ReadProcess),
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
