// Package obs is the Xenofauna telemetry recorder. It measures the 20 Hz game
// tick, transport counters and operational gauges, publishes an immutable
// snapshot at most once per second, and exposes local metrics, pprof, JSON
// dumps and a heartbeat line.
//
// The tick methods (BeginTick, Mark, EndTick) are single-writer: only the tick
// goroutine may call them. Add and SetGauge are atomic and safe from any
// goroutine. Latest, Handler, DumpJSON and the heartbeat are for observer
// goroutines, never the tick. All methods are nil-safe, and a recorder created
// with enabled=false does nothing.
package obs

import (
	"runtime"
	"sync"
	"sync/atomic"
	"time"
)

// Phase identifies one stage of the game tick.
type Phase int

const (
	PhaseInbound Phase = iota
	PhaseMovement
	PhaseHotspot
	PhaseSpecies
	PhaseSnapshot
	PhaseReliable
	PhaseSend
	PhaseSendPack
	NumPhases
)

// Counter identifies a monotonic counter.
type Counter int

const (
	CounterTicks Counter = iota
	CounterLateTicks
	CounterMissedTicks
	CounterSlowTicks
	CounterMoves
	CounterUses
	CounterUsesRejected
	CounterStateRecords
	CounterStateFrames
	CounterInfoFrames
	CounterLeaveFrames
	CounterSpeciesFrames
	CounterSpeciesRecords
	CounterReliableFrames
	CounterReliableResends
	CounterReliableAcks
	CounterReliableTimeouts
	CounterDatagramsIn
	CounterDatagramsOut
	CounterBytesIn
	CounterBytesOut
	CounterReadErrors
	CounterWriteErrors
	CounterWouldBlock
	CounterSendDrops
	CounterQueueEvictions
	CounterHandshakeRejects
	CounterMalformedFrames
	CounterInputDrops
	CounterGameHellos
	CounterScans
	CounterScanCards
	CounterGameAcks
	CounterBeaconFrames
	CounterCodexFrames
	CounterCatchupTicks
	CounterResyncs
	CounterStateDrops
	NumCounters
)

// Gauge identifies a current value.
type Gauge int

const (
	GaugePlayers Gauge = iota
	GaugeSessions
	GaugeReliableBacklogBytes
	GaugeReliableOldestMs
	GaugeSendQueueHighWater
	GaugeSendLockWaitMicros
	GaugeSendPackMicros
	GaugeInputQueueHighWater
	GaugeGameSessions
	NumGauges
)

// Snapshot is an immutable copy of the published measurements. Runtime fields
// are filled by Latest.
type Snapshot struct {
	Enabled            bool
	UptimeSeconds      float64
	Players            int64
	Sessions           int64
	Goroutines         int
	GOMAXPROCS         int
	HeapAlloc          uint64
	HeapInuse          uint64
	HeapSys            uint64
	TotalAlloc         uint64
	GCCycles           uint32
	GCPauseLastMicros  uint64
	GCPauseMaxMicros   uint64
	GCPauseTotalMicros uint64
	ProcessCPUSeconds  float64
	Counters           [NumCounters]uint64
	Gauges             [NumGauges]int64
	Tick               Histogram
	Interval           Histogram
	Lateness           Histogram
	StartLag           Histogram
	Phases             [NumPhases]Histogram
	SendLockWait       Histogram
	SendPack           Histogram
	ScheduleWait       Histogram
	Schedule           Histogram
	QueueAge           Histogram
}

// Recorder owns the telemetry state. The zero value is a disabled recorder.
type Recorder struct {
	enabled bool
	start   time.Time

	// Tick-owned state. No mutex: only the tick goroutine touches these.
	tickOpen    bool
	havePrev    bool
	lastBegin   time.Time
	tickStart   time.Time
	phaseStart  time.Time
	current     Phase
	lastPublish time.Time

	tick     Histogram
	interval Histogram
	lateness Histogram
	startLag Histogram
	phases   [NumPhases]Histogram

	// Send-phase detail, written by the tick goroutine from net.EndTick.
	lockWait Histogram
	pack     Histogram

	// Scheduler and writer detail. These are written outside the tick
	// goroutine, so they need their own mutex around the plain histograms.
	schedMu      sync.Mutex
	scheduleWait Histogram
	schedulePass Histogram
	queueAge     Histogram

	counters [NumCounters]atomic.Uint64
	gauges   [NumGauges]atomic.Int64

	pub atomic.Pointer[Snapshot]
}

// New returns a recorder. A disabled recorder allocates no goroutines and
// never calls runtime.ReadMemStats.
func New(enabled bool) *Recorder {
	r := &Recorder{enabled: enabled}
	if enabled {
		r.start = time.Now()
	}
	return r
}

// Enabled reports whether the recorder is enabled.
func (r *Recorder) Enabled() bool {
	return r != nil && r.enabled
}

// BeginTick starts a tick. It counts the tick, observes the interval since the
// previous BeginTick, records lateness above 50 ms, and opens PhaseInbound.
// Only the tick goroutine may call it.
func (r *Recorder) BeginTick(now time.Time) {
	if r == nil || !r.enabled {
		return
	}

	r.counters[CounterTicks].Add(1)
	if r.havePrev {
		d := now.Sub(r.lastBegin)
		if d < 0 {
			d = 0
		}
		us := uint64(d / time.Microsecond)
		r.interval.Observe(us)

		const tickEvery = 50 * time.Millisecond
		if d > tickEvery {
			excessUs := us - uint64(tickEvery/time.Microsecond)
			r.lateness.Observe(excessUs)
			r.counters[CounterLateTicks].Add(1)
			// Round the excess to 50 ms slots; ties round up.
			missed := (excessUs + 25_000) / 50_000
			if missed > 0 {
				r.counters[CounterMissedTicks].Add(missed)
			}
		}
	}

	r.havePrev = true
	r.lastBegin = now
	r.tickStart = now
	r.phaseStart = now
	r.current = PhaseInbound
	r.tickOpen = true
}

// Mark closes the current phase and opens p. It measures the elapsed time in
// microseconds and attributes it to the phase that just ended. Only the tick
// goroutine may call it.
func (r *Recorder) Mark(p Phase) {
	if r == nil || !r.enabled || !r.tickOpen {
		return
	}
	if p < 0 || p >= NumPhases {
		return
	}

	now := time.Now()
	d := now.Sub(r.phaseStart)
	if d < 0 {
		d = 0
	}
	r.phases[r.current].Observe(uint64(d / time.Microsecond))

	r.current = p
	r.phaseStart = now
}

// EndTick closes the open phase and records the total tick duration. It
// publishes a copy of the histograms, counters and gauges at most once per
// second. Only the tick goroutine may call it.
func (r *Recorder) EndTick() {
	if r == nil || !r.enabled || !r.tickOpen {
		return
	}

	now := time.Now()
	d := now.Sub(r.phaseStart)
	if d < 0 {
		d = 0
	}
	r.phases[r.current].Observe(uint64(d / time.Microsecond))

	total := now.Sub(r.tickStart)
	if total < 0 {
		total = 0
	}
	r.tick.Observe(uint64(total / time.Microsecond))
	if total > 50*time.Millisecond {
		r.counters[CounterSlowTicks].Add(1)
	}
	r.tickOpen = false

	if r.lastPublish.IsZero() || now.Sub(r.lastPublish) >= time.Second {
		r.publish()
		r.lastPublish = now
	}
}

// publish copies the tick-owned histograms and the atomic counters into a
// fresh immutable snapshot. This is the only allocation on the tick path and
// happens at most once per second; it is required for a race-free atomic
// publication. Gauges are also copied here so DumpJSON has a consistent view,
// but Latest refreshes them from the atomics.
func (r *Recorder) publish() {
	r.schedMu.Lock()
	scheduleWait := r.scheduleWait
	schedulePass := r.schedulePass
	queueAge := r.queueAge
	r.schedMu.Unlock()

	s := &Snapshot{
		Enabled:      true,
		Counters:     [NumCounters]uint64{},
		Gauges:       [NumGauges]int64{},
		Tick:         r.tick,
		Interval:     r.interval,
		Lateness:     r.lateness,
		StartLag:     r.startLag,
		Phases:       r.phases,
		SendLockWait: r.lockWait,
		SendPack:     r.pack,
		ScheduleWait: scheduleWait,
		Schedule:     schedulePass,
		QueueAge:     queueAge,
	}
	for i := 0; i < int(NumCounters); i++ {
		s.Counters[i] = r.counters[i].Load()
	}
	for i := 0; i < int(NumGauges); i++ {
		s.Gauges[i] = r.gauges[i].Load()
	}
	s.Players = s.Gauges[GaugePlayers]
	s.Sessions = s.Gauges[GaugeSessions]
	r.pub.Store(s)
}

// Add increments counter c. It is atomic and safe from any goroutine.
func (r *Recorder) Add(c Counter, n uint64) {
	if r == nil || !r.enabled || c < 0 || c >= NumCounters {
		return
	}
	r.counters[c].Add(n)
}

// SetGauge stores v in gauge g. It is atomic and safe from any goroutine.
func (r *Recorder) SetGauge(g Gauge, v int64) {
	if r == nil || !r.enabled || g < 0 || g >= NumGauges {
		return
	}
	r.gauges[g].Store(v)
}

// ObserveStartLag records how late a tick started relative to its 50 ms
// deadline, in microseconds. A run can only lose tick rate by accumulating
// this lag, so the interval delta shows whether a slow window is scheduling
// delay or real work. Only the tick goroutine may call it.
func (r *Recorder) ObserveStartLag(us uint64) {
	if r == nil || !r.enabled {
		return
	}
	r.startLag.Observe(us)
}

// ObserveSendLockWait records how long EndTick waited for sendMu, in
// microseconds. Only the tick goroutine may call it.
func (r *Recorder) ObserveSendLockWait(us uint64) {
	if r == nil || !r.enabled {
		return
	}
	r.lockWait.Observe(us)
}

// ObserveSendPack records how long EndTick spent packing one tick, in
// microseconds. Only the tick goroutine may call it.
func (r *Recorder) ObserveSendPack(us uint64) {
	if r == nil || !r.enabled {
		return
	}
	r.pack.Observe(us)
}

// ObserveScheduleWait records how long the scheduler waited for sendMu, in
// microseconds. Safe from the scheduler goroutine.
func (r *Recorder) ObserveScheduleWait(us uint64) {
	if r == nil || !r.enabled {
		return
	}
	r.schedMu.Lock()
	r.scheduleWait.Observe(us)
	r.schedMu.Unlock()
}

// ObserveSchedule records how long one scheduler pass held sendMu, in
// microseconds. Safe from the scheduler goroutine.
func (r *Recorder) ObserveSchedule(us uint64) {
	if r == nil || !r.enabled {
		return
	}
	r.schedMu.Lock()
	r.schedulePass.Observe(us)
	r.schedMu.Unlock()
}

// ObserveQueueAge records the age of the oldest datagram in a writer batch, in
// microseconds. Safe from the socket writer goroutines.
func (r *Recorder) ObserveQueueAge(us uint64) {
	if r == nil || !r.enabled {
		return
	}
	r.schedMu.Lock()
	r.queueAge.Observe(us)
	r.schedMu.Unlock()
}

// Latest returns the published snapshot with current runtime fields filled in.
// It is safe from the HTTP and heartbeat goroutines but must not be called from
// the tick goroutine.
func (r *Recorder) Latest() Snapshot {
	if r == nil || !r.enabled {
		return Snapshot{}
	}

	var s Snapshot
	if p := r.pub.Load(); p != nil {
		s = *p
	}
	s.Enabled = true
	s.UptimeSeconds = time.Since(r.start).Seconds()

	// Gauges are atomic, so refresh them instead of waiting for the next
	// one-second publication.
	for i := 0; i < int(NumGauges); i++ {
		s.Gauges[i] = r.gauges[i].Load()
	}
	s.Players = s.Gauges[GaugePlayers]
	s.Sessions = s.Gauges[GaugeSessions]

	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	s.Goroutines = runtime.NumGoroutine()
	s.GOMAXPROCS = runtime.GOMAXPROCS(0)
	s.HeapAlloc = m.HeapAlloc
	s.HeapInuse = m.HeapInuse
	s.HeapSys = m.HeapSys
	s.TotalAlloc = m.TotalAlloc
	s.GCCycles = m.NumGC
	s.GCPauseTotalMicros = m.PauseTotalNs / 1000
	if m.NumGC > 0 {
		s.GCPauseLastMicros = m.PauseNs[(m.NumGC+255)%256] / 1000
		n := m.NumGC
		if n > uint32(len(m.PauseNs)) {
			n = uint32(len(m.PauseNs))
		}
		var maxPause uint64
		for _, p := range m.PauseNs[:n] {
			if p > maxPause {
				maxPause = p
			}
		}
		s.GCPauseMaxMicros = maxPause / 1000
	}
	s.ProcessCPUSeconds = processCPUSeconds()
	return s
}
