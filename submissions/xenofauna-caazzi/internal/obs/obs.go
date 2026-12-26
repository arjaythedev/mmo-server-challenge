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
	CounterInfoBytes
	CounterLeaveBytes
	CounterHotspotFrames
	CounterHotspotBytes
	CounterReliablePayloadBytes
	CounterSchedulerPasses
	CounterSchedulerDue
	CounterReliableArenaCompactions
	CounterReliableArenaCompactedBytes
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
	SendSyscall        Histogram
	SendBatch          Histogram
	ReadSyscall        Histogram
	ReadProcess        Histogram
}

// slowTick is one candidate tick kept in the fixed top-5 ring.
type slowTick struct {
	tick       uint64
	intervalUs uint64
	totalUs    uint64
	missed     uint64
	players    int64
	backlog    int64
	oldestMs   int64
	queueHW    int64
	inputHW    int64
	phases     [NumPhases]uint64
}

// jumpEvent is one hotspot jump awaiting emission by the observer goroutine.
type jumpEvent struct {
	period uint64
	tick   uint32
	x, y   float32
}

const (
	// slowRingSize is the number of slowest ticks kept per heartbeat window.
	slowRingSize = 5
	// slowThresholdUs is the total or interval threshold for a candidate tick.
	slowThresholdUs = 50_000
	// jumpQueueSize bounds unobserved MarkHotspotJump events.
	jumpQueueSize = 8
)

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

	// Per-tick scratch owned by the tick goroutine. curPhases is the phase
	// duration array for the tick in flight; it is copied into the slow ring
	// only on candidate ticks.
	curPhases   [NumPhases]uint64
	curInterval uint64
	curMissed   uint64

	tick     Histogram
	interval Histogram
	lateness Histogram
	startLag Histogram
	phases   [NumPhases]Histogram

	// Send-phase detail, written by the tick goroutine from net.EndTick.
	lockWait Histogram
	pack     Histogram

	// Observer registry for the hot tick-independent histograms. Each
	// Observer owns its own mutex and buffers, which publish merges into the
	// snapshot. Lock order is observerMu -> Observer.mu; the hot Observe
	// methods take only their own Observer.mu.
	observerMu sync.Mutex
	observers  []*Observer
	defaultObs *Observer

	// Slow-tick ring shared between the tick goroutine (rare candidate insert)
	// and the heartbeat goroutine (window drain).
	slowMu    sync.Mutex
	slowRing  [slowRingSize]slowTick
	slowCount int

	// Hotspot jump wakeup. MarkHotspotJump stores the event under jumpMu and
	// nudges the heartbeat goroutine through a non-blocking send.
	jumpMu      sync.Mutex
	jumpPending [jumpQueueSize]jumpEvent
	jumpHead    int
	jumpCount   int
	jumpWake    chan struct{}

	counters [NumCounters]atomic.Uint64
	gauges   [NumGauges]atomic.Int64

	pub atomic.Pointer[Snapshot]
}

// Observer is a per-handle buffer for the hot tick-independent histograms.
// Each production reader, writer and scheduler goroutine owns one handle, so
// its Observe methods lock only this handle's mutex. publish merges every
// registered handle under observerMu. All methods are nil-safe.
type Observer struct {
	r  *Recorder
	mu sync.Mutex

	scheduleWait Histogram
	schedulePass Histogram
	queueAge     Histogram
	sendSyscall  Histogram
	sendBatch    Histogram
	readSyscall  Histogram
	readProcess  Histogram
}

// Observer returns a new registered handle for the hot histograms, or nil
// when the recorder is nil or disabled.
func (r *Recorder) Observer() *Observer {
	if r == nil || !r.enabled {
		return nil
	}
	o := &Observer{r: r}
	r.observerMu.Lock()
	r.observers = append(r.observers, o)
	r.observerMu.Unlock()
	return o
}

// ObserveScheduleWait records how long the scheduler waited for sendMu, in
// microseconds.
func (o *Observer) ObserveScheduleWait(us uint64) {
	if o == nil || o.r == nil || !o.r.enabled {
		return
	}
	o.mu.Lock()
	o.scheduleWait.Observe(us)
	o.mu.Unlock()
}

// ObserveSchedule records how long one scheduler pass held sendMu, in
// microseconds.
func (o *Observer) ObserveSchedule(us uint64) {
	if o == nil || o.r == nil || !o.r.enabled {
		return
	}
	o.mu.Lock()
	o.schedulePass.Observe(us)
	o.mu.Unlock()
}

// ObserveQueueAge records the age of the oldest datagram in a writer batch, in
// microseconds.
func (o *Observer) ObserveQueueAge(us uint64) {
	if o == nil || o.r == nil || !o.r.enabled {
		return
	}
	o.mu.Lock()
	o.queueAge.Observe(us)
	o.mu.Unlock()
}

// ObserveSendSyscall records one sendmmsg syscall attempt duration in
// microseconds.
func (o *Observer) ObserveSendSyscall(us uint64) {
	if o == nil || o.r == nil || !o.r.enabled {
		return
	}
	o.mu.Lock()
	o.sendSyscall.Observe(us)
	o.mu.Unlock()
}

// ObserveSendBatch records how long one writer batch took to send, in
// microseconds.
func (o *Observer) ObserveSendBatch(us uint64) {
	if o == nil || o.r == nil || !o.r.enabled {
		return
	}
	o.mu.Lock()
	o.sendBatch.Observe(us)
	o.mu.Unlock()
}

// ObserveReadSyscall records one receive syscall wait/batch duration in
// microseconds.
func (o *Observer) ObserveReadSyscall(us uint64) {
	if o == nil || o.r == nil || !o.r.enabled {
		return
	}
	o.mu.Lock()
	o.readSyscall.Observe(us)
	o.mu.Unlock()
}

// ObserveReadProcess records how long one received batch took to process, in
// microseconds.
func (o *Observer) ObserveReadProcess(us uint64) {
	if o == nil || o.r == nil || !o.r.enabled {
		return
	}
	o.mu.Lock()
	o.readProcess.Observe(us)
	o.mu.Unlock()
}

// New returns a recorder. A disabled recorder allocates no goroutines and
// never calls runtime.ReadMemStats.
func New(enabled bool) *Recorder {
	r := &Recorder{enabled: enabled}
	if enabled {
		r.start = time.Now()
		r.jumpWake = make(chan struct{}, 1)
		// Register a default handle so the legacy Recorder.Observe* methods
		// keep working without taking a shared lock on the hot path.
		r.defaultObs = &Observer{r: r}
		r.observers = append(r.observers, r.defaultObs)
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

	r.curPhases = [NumPhases]uint64{}
	r.curInterval = 0
	r.curMissed = 0
	r.counters[CounterTicks].Add(1)
	if r.havePrev {
		d := now.Sub(r.lastBegin)
		if d < 0 {
			d = 0
		}
		us := uint64(d / time.Microsecond)
		r.interval.Observe(us)
		r.curInterval = us

		const tickEvery = 50 * time.Millisecond
		if d > tickEvery {
			excessUs := us - uint64(tickEvery/time.Microsecond)
			r.lateness.Observe(excessUs)
			r.counters[CounterLateTicks].Add(1)
			// Round the excess to 50 ms slots; ties round up.
			missed := (excessUs + 25_000) / 50_000
			if missed > 0 {
				r.counters[CounterMissedTicks].Add(missed)
				r.curMissed = missed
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
	us := uint64(d / time.Microsecond)
	r.curPhases[r.current] = us
	r.phases[r.current].Observe(us)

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
	phaseUs := uint64(d / time.Microsecond)
	r.curPhases[r.current] = phaseUs
	r.phases[r.current].Observe(phaseUs)

	total := now.Sub(r.tickStart)
	if total < 0 {
		total = 0
	}
	totalUs := uint64(total / time.Microsecond)
	r.tick.Observe(totalUs)
	if total > 50*time.Millisecond {
		r.counters[CounterSlowTicks].Add(1)
	}
	if totalUs > slowThresholdUs || r.curInterval > slowThresholdUs {
		r.recordSlow(slowTick{
			tick:       r.counters[CounterTicks].Load(),
			intervalUs: r.curInterval,
			totalUs:    totalUs,
			missed:     r.curMissed,
			players:    r.gauges[GaugePlayers].Load(),
			backlog:    r.gauges[GaugeReliableBacklogBytes].Load(),
			oldestMs:   r.gauges[GaugeReliableOldestMs].Load(),
			queueHW:    r.gauges[GaugeSendQueueHighWater].Load(),
			inputHW:    r.gauges[GaugeInputQueueHighWater].Load(),
			phases:     r.curPhases,
		})
	}
	r.tickOpen = false

	if r.lastPublish.IsZero() || now.Sub(r.lastPublish) >= time.Second {
		r.publish()
		r.lastPublish = now
	}
}

// recordSlow inserts st into the fixed top-5 ring, ranked by severity. The
// caller is the tick goroutine and this runs only on candidate ticks.
func (r *Recorder) recordSlow(st slowTick) {
	r.slowMu.Lock()
	defer r.slowMu.Unlock()

	score := func(s slowTick) uint64 {
		if s.totalUs > s.intervalUs {
			return s.totalUs
		}
		return s.intervalUs
	}
	myScore := score(st)
	// Keep descending severity order; a new candidate enters only when it
	// beats the weakest retained tick or when the ring has room.
	pos := r.slowCount
	if pos == slowRingSize {
		last := r.slowRing[slowRingSize-1]
		lastScore := score(last)
		if myScore < lastScore || (myScore == lastScore && st.totalUs <= last.totalUs) {
			return
		}
		pos = slowRingSize - 1
	} else {
		r.slowCount++
	}
	for pos > 0 {
		prev := r.slowRing[pos-1]
		prevScore := score(prev)
		if prevScore > myScore || (prevScore == myScore && prev.totalUs >= st.totalUs) {
			break
		}
		r.slowRing[pos] = prev
		pos--
	}
	r.slowRing[pos] = st
}

// takeSlow removes and returns the retained slow ticks for the preceding
// heartbeat window.
func (r *Recorder) takeSlow() ([slowRingSize]slowTick, int) {
	r.slowMu.Lock()
	defer r.slowMu.Unlock()
	ring := r.slowRing
	n := r.slowCount
	r.slowCount = 0
	return ring, n
}

// publish copies the tick-owned histograms and the atomic counters into a
// fresh immutable snapshot. This is the only allocation on the tick path and
// happens at most once per second; it is required for a race-free atomic
// publication. Gauges are also copied here so DumpJSON has a consistent view,
// but Latest refreshes them from the atomics.
func (r *Recorder) publish() {
	var scheduleWait, schedulePass, queueAge Histogram
	var sendSyscall, sendBatch, readSyscall, readProcess Histogram
	r.observerMu.Lock()
	for _, o := range r.observers {
		o.mu.Lock()
		scheduleWait.merge(o.scheduleWait)
		schedulePass.merge(o.schedulePass)
		queueAge.merge(o.queueAge)
		sendSyscall.merge(o.sendSyscall)
		sendBatch.merge(o.sendBatch)
		readSyscall.merge(o.readSyscall)
		readProcess.merge(o.readProcess)
		o.mu.Unlock()
	}
	r.observerMu.Unlock()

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
		SendSyscall:  sendSyscall,
		SendBatch:    sendBatch,
		ReadSyscall:  readSyscall,
		ReadProcess:  readProcess,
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
// microseconds. Safe from the scheduler goroutine. It routes through the
// default observer handle registered by New.
func (r *Recorder) ObserveScheduleWait(us uint64) {
	if r == nil || !r.enabled || r.defaultObs == nil {
		return
	}
	r.defaultObs.ObserveScheduleWait(us)
}

// ObserveSchedule records how long one scheduler pass held sendMu, in
// microseconds. Safe from the scheduler goroutine. It routes through the
// default observer handle registered by New.
func (r *Recorder) ObserveSchedule(us uint64) {
	if r == nil || !r.enabled || r.defaultObs == nil {
		return
	}
	r.defaultObs.ObserveSchedule(us)
}

// ObserveQueueAge records the age of the oldest datagram in a writer batch, in
// microseconds. Safe from the socket writer goroutines. It routes through the
// default observer handle registered by New.
func (r *Recorder) ObserveQueueAge(us uint64) {
	if r == nil || !r.enabled || r.defaultObs == nil {
		return
	}
	r.defaultObs.ObserveQueueAge(us)
}

// ObserveSendSyscall records one sendmmsg syscall attempt duration in
// microseconds. Safe from the socket writer goroutines. It routes through the
// default observer handle registered by New.
func (r *Recorder) ObserveSendSyscall(us uint64) {
	if r == nil || !r.enabled || r.defaultObs == nil {
		return
	}
	r.defaultObs.ObserveSendSyscall(us)
}

// ObserveSendBatch records how long one writer batch took to send, in
// microseconds. Safe from the socket writer goroutines. It routes through the
// default observer handle registered by New.
func (r *Recorder) ObserveSendBatch(us uint64) {
	if r == nil || !r.enabled || r.defaultObs == nil {
		return
	}
	r.defaultObs.ObserveSendBatch(us)
}

// ObserveReadSyscall records one receive syscall wait/batch duration in
// microseconds. Safe from the socket reader goroutines. It routes through the
// default observer handle registered by New.
func (r *Recorder) ObserveReadSyscall(us uint64) {
	if r == nil || !r.enabled || r.defaultObs == nil {
		return
	}
	r.defaultObs.ObserveReadSyscall(us)
}

// ObserveReadProcess records how long one received batch took to process, in
// microseconds. Safe from the socket reader goroutines. It routes through the
// default observer handle registered by New.
func (r *Recorder) ObserveReadProcess(us uint64) {
	if r == nil || !r.enabled || r.defaultObs == nil {
		return
	}
	r.defaultObs.ObserveReadProcess(us)
}

// MarkHotspotJump records a real hotspot period change for prompt emission by
// the heartbeat goroutine. Period 0 is the initial placement and is ignored.
// It only stores the event and performs a non-blocking wakeup, so it is safe
// from the tick goroutine without allocating.
func (r *Recorder) MarkHotspotJump(period uint64, tick uint32, x, y float32) {
	if r == nil || !r.enabled || period == 0 {
		return
	}
	ev := jumpEvent{period: period, tick: tick, x: x, y: y}
	r.jumpMu.Lock()
	if r.jumpCount == jumpQueueSize {
		// Overwrite the oldest pending event rather than growing the queue.
		r.jumpHead = (r.jumpHead + 1) % jumpQueueSize
		r.jumpCount--
	}
	idx := (r.jumpHead + r.jumpCount) % jumpQueueSize
	r.jumpPending[idx] = ev
	r.jumpCount++
	r.jumpMu.Unlock()
	if r.jumpWake != nil {
		select {
		case r.jumpWake <- struct{}{}:
		default:
		}
	}
}

// takeJump pops one pending hotspot jump event.
func (r *Recorder) takeJump() (jumpEvent, bool) {
	r.jumpMu.Lock()
	defer r.jumpMu.Unlock()
	if r.jumpCount == 0 {
		return jumpEvent{}, false
	}
	ev := r.jumpPending[r.jumpHead]
	r.jumpPending[r.jumpHead] = jumpEvent{}
	r.jumpHead = (r.jumpHead + 1) % jumpQueueSize
	r.jumpCount--
	return ev, true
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
