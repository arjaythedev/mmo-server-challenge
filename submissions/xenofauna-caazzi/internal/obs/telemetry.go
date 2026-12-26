package obs

import (
	"bytes"
	"io"
	"math"
	"os"
	"runtime"
	"runtime/metrics"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	schemaVersion = 1

	// Default heartbeat export budgets. The official benchmark captures only
	// the last 2,000,000 bytes of a stage log; 1.5 MiB leaves over 400 KB of
	// tail headroom.
	defaultSoftBudget = 1 << 20
	defaultHardBudget = 3 << 19 // 1.5 MiB
	softCadence       = 3
	defaultJumpStep   = time.Second
	defaultAnchor     = 60 * time.Second

	maxSchedBoundUs = uint64(2_000_000_000) // cap +Inf and huge bucket edges
)

// heartbeatConfig holds the tunable exporter knobs. It is unexported so tests
// can exercise budgets and timers without adding public surface.
type heartbeatConfig struct {
	softBudget int
	hardBudget int
	jumpStep   time.Duration
	anchor     time.Duration
}

func defaultHeartbeatConfig() heartbeatConfig {
	return heartbeatConfig{
		softBudget: defaultSoftBudget,
		hardBudget: defaultHardBudget,
		jumpStep:   defaultJumpStep,
		anchor:     defaultAnchor,
	}
}

// ------------------------------------------------------------------- samplers

type udpSNMP struct {
	inDatagrams  uint64
	outDatagrams uint64
	noPorts      uint64
	inErrors     uint64
	rcvbufErrors uint64
	sndbufErrors uint64
	inCsumErrors uint64
	ok           bool
}

const snmpPath = "/proc/net/snmp"

// parseUDPSNMP extracts the seven Udp: counters from /proc/net/snmp content.
func parseUDPSNMP(data []byte) udpSNMP {
	lines := bytes.Split(data, []byte{'\n'})
	var header, values []string
	for _, line := range lines {
		if !bytes.HasPrefix(line, []byte("Udp:")) {
			continue
		}
		fields := strings.Fields(string(line))
		if len(fields) < 2 {
			continue
		}
		if header == nil {
			header = fields[1:]
			continue
		}
		values = fields[1:]
		break
	}
	if header == nil || values == nil || len(values) < len(header) {
		return udpSNMP{}
	}
	index := make(map[string]int, len(header))
	for i, name := range header {
		index[name] = i
	}
	get := func(name string) (uint64, bool) {
		i, ok := index[name]
		if !ok || i >= len(values) {
			return 0, false
		}
		v, err := strconv.ParseUint(values[i], 10, 64)
		if err != nil {
			return 0, false
		}
		return v, true
	}
	var u udpSNMP
	var ok bool
	if u.inDatagrams, ok = get("InDatagrams"); !ok {
		return udpSNMP{}
	}
	if u.outDatagrams, ok = get("OutDatagrams"); !ok {
		return udpSNMP{}
	}
	if u.noPorts, ok = get("NoPorts"); !ok {
		return udpSNMP{}
	}
	if u.inErrors, ok = get("InErrors"); !ok {
		return udpSNMP{}
	}
	if u.rcvbufErrors, ok = get("RcvbufErrors"); !ok {
		return udpSNMP{}
	}
	if u.sndbufErrors, ok = get("SndbufErrors"); !ok {
		return udpSNMP{}
	}
	if u.inCsumErrors, ok = get("InCsumErrors"); !ok {
		return udpSNMP{}
	}
	u.ok = true
	return u
}

func readUDPSNMP() udpSNMP {
	data, err := os.ReadFile(snmpPath)
	if err != nil {
		return udpSNMP{}
	}
	return parseUDPSNMP(data)
}

func secondsToUsBound(sec float64) uint64 {
	if math.IsInf(sec, 1) || math.IsNaN(sec) {
		return maxSchedBoundUs
	}
	if sec <= 0 {
		return 0
	}
	us := sec * 1e6
	if us >= float64(maxSchedBoundUs) {
		return maxSchedBoundUs
	}
	return uint64(math.Ceil(us))
}

// readRuntimeExtras samples the Go scheduler latency histogram and CPU class
// counters. It runs in the observer goroutine.
func readRuntimeExtras() (boundsUs, counts []uint64, gcCPUSeconds, userCPUSeconds float64) {
	samples := []metrics.Sample{
		{Name: "/sched/latencies:seconds"},
		{Name: "/cpu/classes/gc/total:cpu-seconds"},
		{Name: "/cpu/classes/user:cpu-seconds"},
	}
	metrics.Read(samples)
	if samples[0].Value.Kind() == metrics.KindFloat64Histogram {
		h := samples[0].Value.Float64Histogram()
		if h != nil && len(h.Counts) > 0 && len(h.Buckets) == len(h.Counts)+1 {
			n := len(h.Counts)
			counts = make([]uint64, n)
			copy(counts, h.Counts)
			boundsUs = make([]uint64, n)
			for i := 0; i < n; i++ {
				boundsUs[i] = secondsToUsBound(h.Buckets[i+1])
			}
		}
	}
	if samples[1].Value.Kind() == metrics.KindFloat64 {
		gcCPUSeconds = samples[1].Value.Float64()
	}
	if samples[2].Value.Kind() == metrics.KindFloat64 {
		userCPUSeconds = samples[2].Value.Float64()
	}
	return boundsUs, counts, gcCPUSeconds, userCPUSeconds
}

// sample is one observer-owned snapshot with external runtime and kernel
// readings. Jump buckets keep their own samples, independent of the regular
// heartbeat baseline.
type sample struct {
	snap           Snapshot
	when           time.Time
	schedBoundsUs  []uint64
	schedCounts    []uint64
	gcCPUSeconds   float64
	userCPUSeconds float64
	udp            udpSNMP
}

func (r *Recorder) takeSample(now time.Time) sample {
	s := r.Latest()
	// Latest reads the published counter snapshot; heartbeat windows use the
	// live atomic counters so a stalled tick does not freeze them.
	for i := 0; i < int(NumCounters); i++ {
		s.Counters[i] = r.counters[i].Load()
	}
	boundsUs, counts, gcCPU, userCPU := readRuntimeExtras()
	return sample{
		snap:           s,
		when:           now,
		schedBoundsUs:  boundsUs,
		schedCounts:    counts,
		gcCPUSeconds:   gcCPU,
		userCPUSeconds: userCPU,
		udp:            readUDPSNMP(),
	}
}

// -------------------------------------------------------------- window values

type phaseView struct {
	p50, p95, p99, max uint64
}

func viewDelta(h Histogram) phaseView {
	return phaseView{
		p50: h.Percentile(0.50),
		p95: h.Percentile(0.95),
		p99: h.Percentile(0.99),
		max: h.Max,
	}
}

// windowHist is the ordered set of delta histograms for a window. Its field
// order matches the `d` detail record and the eight phases.
type windowHist struct {
	tick         Histogram
	interval     Histogram
	lateness     Histogram
	startLag     Histogram
	sendLockWait Histogram
	sendPack     Histogram
	schedule     Histogram
	scheduleWait Histogram
	queueAge     Histogram
	sendSyscall  Histogram
	sendBatch    Histogram
	readSyscall  Histogram
	readProcess  Histogram
	phases       [NumPhases]Histogram
}

func buildWindowHist(cur, prev Snapshot) windowHist {
	var h windowHist
	h.tick = subHist(cur.Tick, prev.Tick)
	h.interval = subHist(cur.Interval, prev.Interval)
	h.lateness = subHist(cur.Lateness, prev.Lateness)
	h.startLag = subHist(cur.StartLag, prev.StartLag)
	h.sendLockWait = subHist(cur.SendLockWait, prev.SendLockWait)
	h.sendPack = subHist(cur.SendPack, prev.SendPack)
	h.schedule = subHist(cur.Schedule, prev.Schedule)
	h.scheduleWait = subHist(cur.ScheduleWait, prev.ScheduleWait)
	h.queueAge = subHist(cur.QueueAge, prev.QueueAge)
	h.sendSyscall = subHist(cur.SendSyscall, prev.SendSyscall)
	h.sendBatch = subHist(cur.SendBatch, prev.SendBatch)
	h.readSyscall = subHist(cur.ReadSyscall, prev.ReadSyscall)
	h.readProcess = subHist(cur.ReadProcess, prev.ReadProcess)
	for i := 0; i < int(NumPhases); i++ {
		h.phases[i] = subHist(cur.Phases[i], prev.Phases[i])
	}
	return h
}

type windowBody struct {
	tsMs       int64
	tick       uint64
	windowMs   int64
	players    int64
	sessions   int64
	ticks      uint64
	slow       uint64
	late       uint64
	missed     uint64
	resyncs    uint64
	catchup    uint64
	tickP50    uint64
	tickP95    uint64
	tickP99    uint64
	tickMax    uint64
	interval   uint64
	startLag   uint64
	lateness   uint64
	lockWait   uint64
	sendPack   uint64
	schedule   uint64
	schedWait  uint64
	queueAge   uint64
	sendSys    uint64
	sendBatch  uint64
	readSys    uint64
	readProc   uint64
	queueHW    int64
	inputHW    int64
	backlog    int64
	oldestMs   int64
	cpuCores   int64
	allocBytes uint64
	gcCycles   uint64
	gcPauseUs  uint64

	relResends  uint64
	relAcks     uint64
	relTimeouts uint64

	inputDrops     uint64
	queueEvictions uint64
	stateDrops     uint64
	sendDrops      uint64
	wouldBlock     uint64
	readErrors     uint64
	writeErrors    uint64
	malformed      uint64

	datagramsIn  uint64
	bytesIn      uint64
	datagramsOut uint64
	bytesOut     uint64

	hotspotFrames  uint64
	hotspotBytes   uint64
	infoBytes      uint64
	leaveBytes     uint64
	reliableBodies uint64

	schedulerPasses     uint64
	schedulerDue        uint64
	arenaCompactions    uint64
	arenaCompactedBytes uint64

	schedP50 uint64
	schedP95 uint64
	schedP99 uint64
	gcCPU    int64
	userCPU  int64

	udpIn       uint64
	udpOut      uint64
	udpNoPorts  uint64
	udpInErrors uint64
	udpRcvbuf   uint64
	udpSndbuf   uint64
	udpCsum     uint64

	phases [NumPhases]phaseView
}

type windowInfo struct {
	body windowBody
	hist windowHist
}

func subCounter(cur, prev Snapshot, c Counter) uint64 {
	return subUint64(cur.Counters[c], prev.Counters[c])
}

func schedPercentileDelta(bounds, cur, prev []uint64, q float64) uint64 {
	if len(cur) == 0 || len(bounds) < len(cur) {
		return 0
	}
	var total uint64
	for i := range cur {
		var p uint64
		if i < len(prev) {
			p = prev[i]
		}
		total += subUint64(cur[i], p)
	}
	if total == 0 {
		return 0
	}
	if q < 0 {
		q = 0
	}
	if q > 1 {
		q = 1
	}
	rank := uint64(q * float64(total))
	if q*float64(total) > float64(rank) {
		rank++
	}
	if rank == 0 {
		rank = 1
	}
	var cum uint64
	for i := range cur {
		var p uint64
		if i < len(prev) {
			p = prev[i]
		}
		cum += subUint64(cur[i], p)
		if cum >= rank {
			return bounds[i]
		}
	}
	return bounds[len(cur)-1]
}

func cpuCoresX100(deltaSeconds, seconds float64) int64 {
	if seconds <= 0 || deltaSeconds <= 0 {
		return 0
	}
	return int64(math.Round(deltaSeconds / seconds * 100))
}

func buildWindow(cur, prev sample) windowInfo {
	d := cur.when.Sub(prev.when)
	if d < 0 {
		d = 0
	}
	seconds := d.Seconds()
	info := windowInfo{
		hist: buildWindowHist(cur.snap, prev.snap),
	}
	b := &info.body
	b.tsMs = cur.when.UnixMilli()
	b.tick = cur.snap.Counters[CounterTicks]
	b.windowMs = int64(d / time.Millisecond)
	b.players = cur.snap.Gauges[GaugePlayers]
	b.sessions = cur.snap.Gauges[GaugeSessions]
	b.ticks = subCounter(cur.snap, prev.snap, CounterTicks)
	b.slow = subCounter(cur.snap, prev.snap, CounterSlowTicks)
	b.late = subCounter(cur.snap, prev.snap, CounterLateTicks)
	b.missed = subCounter(cur.snap, prev.snap, CounterMissedTicks)
	b.resyncs = subCounter(cur.snap, prev.snap, CounterResyncs)
	b.catchup = subCounter(cur.snap, prev.snap, CounterCatchupTicks)

	b.tickP50 = info.hist.tick.Percentile(0.50)
	b.tickP95 = info.hist.tick.Percentile(0.95)
	b.tickP99 = info.hist.tick.Percentile(0.99)
	b.tickMax = info.hist.tick.Max
	b.interval = info.hist.interval.Percentile(0.99)
	b.startLag = info.hist.startLag.Percentile(0.99)
	b.lateness = info.hist.lateness.Percentile(0.99)
	b.lockWait = info.hist.sendLockWait.Percentile(0.99)
	b.sendPack = info.hist.sendPack.Percentile(0.99)
	b.schedule = info.hist.schedule.Percentile(0.99)
	b.schedWait = info.hist.scheduleWait.Percentile(0.99)
	b.queueAge = info.hist.queueAge.Percentile(0.99)
	b.sendSys = info.hist.sendSyscall.Percentile(0.99)
	b.sendBatch = info.hist.sendBatch.Percentile(0.99)
	b.readSys = info.hist.readSyscall.Percentile(0.99)
	b.readProc = info.hist.readProcess.Percentile(0.99)

	b.queueHW = cur.snap.Gauges[GaugeSendQueueHighWater]
	b.inputHW = cur.snap.Gauges[GaugeInputQueueHighWater]
	b.backlog = cur.snap.Gauges[GaugeReliableBacklogBytes]
	b.oldestMs = cur.snap.Gauges[GaugeReliableOldestMs]

	b.cpuCores = cpuCoresX100(cur.snap.ProcessCPUSeconds-prev.snap.ProcessCPUSeconds, seconds)
	b.allocBytes = subUint64(cur.snap.TotalAlloc, prev.snap.TotalAlloc)
	b.gcCycles = subUint64(uint64(cur.snap.GCCycles), uint64(prev.snap.GCCycles))
	b.gcPauseUs = subUint64(cur.snap.GCPauseTotalMicros, prev.snap.GCPauseTotalMicros)

	b.relResends = subCounter(cur.snap, prev.snap, CounterReliableResends)
	b.relAcks = subCounter(cur.snap, prev.snap, CounterReliableAcks)
	b.relTimeouts = subCounter(cur.snap, prev.snap, CounterReliableTimeouts)

	b.inputDrops = subCounter(cur.snap, prev.snap, CounterInputDrops)
	b.queueEvictions = subCounter(cur.snap, prev.snap, CounterQueueEvictions)
	b.stateDrops = subCounter(cur.snap, prev.snap, CounterStateDrops)
	b.sendDrops = subCounter(cur.snap, prev.snap, CounterSendDrops)
	b.wouldBlock = subCounter(cur.snap, prev.snap, CounterWouldBlock)
	b.readErrors = subCounter(cur.snap, prev.snap, CounterReadErrors)
	b.writeErrors = subCounter(cur.snap, prev.snap, CounterWriteErrors)
	b.malformed = subCounter(cur.snap, prev.snap, CounterMalformedFrames)

	b.datagramsIn = subCounter(cur.snap, prev.snap, CounterDatagramsIn)
	b.bytesIn = subCounter(cur.snap, prev.snap, CounterBytesIn)
	b.datagramsOut = subCounter(cur.snap, prev.snap, CounterDatagramsOut)
	b.bytesOut = subCounter(cur.snap, prev.snap, CounterBytesOut)

	b.hotspotFrames = subCounter(cur.snap, prev.snap, CounterHotspotFrames)
	b.hotspotBytes = subCounter(cur.snap, prev.snap, CounterHotspotBytes)
	b.infoBytes = subCounter(cur.snap, prev.snap, CounterInfoBytes)
	b.leaveBytes = subCounter(cur.snap, prev.snap, CounterLeaveBytes)
	b.reliableBodies = subCounter(cur.snap, prev.snap, CounterReliablePayloadBytes)

	b.schedulerPasses = subCounter(cur.snap, prev.snap, CounterSchedulerPasses)
	b.schedulerDue = subCounter(cur.snap, prev.snap, CounterSchedulerDue)
	b.arenaCompactions = subCounter(cur.snap, prev.snap, CounterReliableArenaCompactions)
	b.arenaCompactedBytes = subCounter(cur.snap, prev.snap, CounterReliableArenaCompactedBytes)

	b.schedP50 = schedPercentileDelta(cur.schedBoundsUs, cur.schedCounts, prev.schedCounts, 0.50)
	b.schedP95 = schedPercentileDelta(cur.schedBoundsUs, cur.schedCounts, prev.schedCounts, 0.95)
	b.schedP99 = schedPercentileDelta(cur.schedBoundsUs, cur.schedCounts, prev.schedCounts, 0.99)
	b.gcCPU = cpuCoresX100(cur.gcCPUSeconds-prev.gcCPUSeconds, seconds)
	b.userCPU = cpuCoresX100(cur.userCPUSeconds-prev.userCPUSeconds, seconds)

	if cur.udp.ok && prev.udp.ok {
		b.udpIn = subUint64(cur.udp.inDatagrams, prev.udp.inDatagrams)
		b.udpOut = subUint64(cur.udp.outDatagrams, prev.udp.outDatagrams)
		b.udpNoPorts = subUint64(cur.udp.noPorts, prev.udp.noPorts)
		b.udpInErrors = subUint64(cur.udp.inErrors, prev.udp.inErrors)
		b.udpRcvbuf = subUint64(cur.udp.rcvbufErrors, prev.udp.rcvbufErrors)
		b.udpSndbuf = subUint64(cur.udp.sndbufErrors, prev.udp.sndbufErrors)
		b.udpCsum = subUint64(cur.udp.inCsumErrors, prev.udp.inCsumErrors)
	}

	for i := 0; i < int(NumPhases); i++ {
		b.phases[i] = viewDelta(info.hist.phases[i])
	}
	return info
}

func (w *windowInfo) abnormal() bool {
	b := &w.body
	// Late counts every tick whose start slips past 50 ms, which is normal
	// timer jitter on a 20 Hz loop, so it must not mark every window abnormal.
	return b.slow > 0 || b.missed > 0 || b.resyncs > 0 ||
		b.catchup > 0 || b.relResends > 0 || b.relTimeouts > 0 ||
		b.inputDrops > 0 || b.queueEvictions > 0 || b.stateDrops > 0 ||
		b.sendDrops > 0 || b.wouldBlock > 0 || b.readErrors > 0 ||
		b.writeErrors > 0 || b.malformed > 0 ||
		b.backlog >= 262144 || b.oldestMs >= 250
}

// --------------------------------------------------------------- JSON helpers

func appendHeader(dst []byte, kind string, seq uint64) []byte {
	dst = append(dst, '[', '1', ',', '"')
	dst = append(dst, kind...)
	dst = append(dst, '"', ',')
	dst = strconv.AppendUint(dst, seq, 10)
	dst = append(dst, ',')
	return dst
}

type fieldWriter struct {
	b     []byte
	first bool
}

func newFieldWriter(dst []byte) fieldWriter {
	return fieldWriter{b: dst, first: true}
}

func (f *fieldWriter) sep() {
	if !f.first {
		f.b = append(f.b, ',')
	}
	f.first = false
}

func (f *fieldWriter) u(v uint64) {
	f.sep()
	f.b = strconv.AppendUint(f.b, v, 10)
}

func (f *fieldWriter) i(v int64) {
	f.sep()
	f.b = strconv.AppendInt(f.b, v, 10)
}

func (f *fieldWriter) float1(v float32) {
	f.sep()
	r := math.Round(float64(v)*10) / 10
	if r == 0 {
		r = 0 // avoid -0
	}
	f.b = strconv.AppendFloat(f.b, r, 'f', -1, 64)
}

// appendWindowFields appends the 103 values of a window body, starting with
// ts_ms. It is shared by `w` (after the seq field) and each `J` bucket body.
func appendWindowFields(dst []byte, b *windowBody) []byte {
	f := newFieldWriter(dst)
	f.i(b.tsMs)
	f.u(b.tick)
	f.i(b.windowMs)
	f.i(b.players)
	f.i(b.sessions)
	f.u(b.ticks)
	f.u(b.slow)
	f.u(b.late)
	f.u(b.missed)
	f.u(b.resyncs)
	f.u(b.catchup)
	f.u(b.tickP50)
	f.u(b.tickP95)
	f.u(b.tickP99)
	f.u(b.tickMax)
	f.u(b.interval)
	f.u(b.startLag)
	f.u(b.lateness)
	f.u(b.lockWait)
	f.u(b.sendPack)
	f.u(b.schedule)
	f.u(b.schedWait)
	f.u(b.queueAge)
	f.u(b.sendSys)
	f.u(b.sendBatch)
	f.u(b.readSys)
	f.u(b.readProc)
	f.i(b.queueHW)
	f.i(b.inputHW)
	f.i(b.backlog)
	f.i(b.oldestMs)
	f.i(b.cpuCores)
	f.u(b.allocBytes)
	f.u(b.gcCycles)
	f.u(b.gcPauseUs)
	f.u(b.relResends)
	f.u(b.relAcks)
	f.u(b.relTimeouts)
	f.u(b.inputDrops)
	f.u(b.queueEvictions)
	f.u(b.stateDrops)
	f.u(b.sendDrops)
	f.u(b.wouldBlock)
	f.u(b.readErrors)
	f.u(b.writeErrors)
	f.u(b.malformed)
	f.u(b.datagramsIn)
	f.u(b.bytesIn)
	f.u(b.datagramsOut)
	f.u(b.bytesOut)
	f.u(b.hotspotFrames)
	f.u(b.hotspotBytes)
	f.u(b.infoBytes)
	f.u(b.leaveBytes)
	f.u(b.reliableBodies)
	f.u(b.schedulerPasses)
	f.u(b.schedulerDue)
	f.u(b.arenaCompactions)
	f.u(b.arenaCompactedBytes)
	f.u(b.schedP50)
	f.u(b.schedP95)
	f.u(b.schedP99)
	f.i(b.gcCPU)
	f.i(b.userCPU)
	f.u(b.udpIn)
	f.u(b.udpOut)
	f.u(b.udpNoPorts)
	f.u(b.udpInErrors)
	f.u(b.udpRcvbuf)
	f.u(b.udpSndbuf)
	f.u(b.udpCsum)
	for p := 0; p < int(NumPhases); p++ {
		f.u(b.phases[p].p50)
		f.u(b.phases[p].p95)
		f.u(b.phases[p].p99)
		f.u(b.phases[p].max)
	}
	return f.b
}

func appendSparseHist(dst []byte, h Histogram) []byte {
	dst = append(dst, '[')
	first := true
	for i, count := range h.Buckets {
		if count == 0 {
			continue
		}
		if !first {
			dst = append(dst, ',')
		}
		first = false
		dst = strconv.AppendInt(dst, int64(i), 10)
		dst = append(dst, ',')
		dst = strconv.AppendUint(dst, count, 10)
	}
	dst = append(dst, ']')
	return dst
}

func appendHistogramList(dst []byte, h *windowHist) []byte {
	add := func(x Histogram) {
		dst = append(dst, ',')
		dst = appendSparseHist(dst, x)
	}
	add(h.tick)
	add(h.interval)
	add(h.lateness)
	add(h.startLag)
	add(h.sendLockWait)
	add(h.sendPack)
	add(h.schedule)
	add(h.scheduleWait)
	add(h.queueAge)
	add(h.sendSyscall)
	add(h.sendBatch)
	add(h.readSyscall)
	add(h.readProcess)
	for i := 0; i < int(NumPhases); i++ {
		add(h.phases[i])
	}
	return dst
}

// appendMetaRecord renders the `m` metadata record.
func appendMetaRecord(dst []byte, seq uint64, tsMs int64, heartbeat time.Duration, gomaxprocs int) []byte {
	dst = appendHeader(dst, "m", seq)
	f := newFieldWriter(dst)
	f.i(tsMs)
	f.i(heartbeat.Milliseconds())
	f.i(int64(gomaxprocs))
	for _, bound := range bounds {
		f.u(bound)
	}
	dst = append(f.b, ']')
	return dst
}

// appendWindowRecord renders one `w` record (106 elements).
func appendWindowRecord(dst []byte, seq uint64, info *windowInfo) []byte {
	dst = appendHeader(dst, "w", seq)
	dst = appendWindowFields(dst, &info.body)
	dst = append(dst, ']')
	return dst
}

// appendDetailRecord renders one `d` record with 21 nested sparse histograms.
func appendDetailRecord(dst []byte, seq, windowSeq uint64, info *windowInfo) []byte {
	dst = appendHeader(dst, "d", seq)
	f := newFieldWriter(dst)
	f.i(info.body.tsMs)
	f.u(info.body.tick)
	f.u(windowSeq)
	dst = appendHistogramList(f.b, &info.hist)
	dst = append(dst, ']')
	return dst
}

// appendSlowRecord renders one `s` record (22 elements).
func appendSlowRecord(dst []byte, seq uint64, tsMs int64, st *slowTick) []byte {
	dst = appendHeader(dst, "s", seq)
	f := newFieldWriter(dst)
	f.i(tsMs)
	f.u(st.tick)
	f.u(st.tick % 1200)
	f.u(st.intervalUs)
	f.u(st.totalUs)
	f.u(st.missed)
	f.i(st.players)
	f.i(st.backlog)
	f.i(st.oldestMs)
	f.i(st.queueHW)
	f.i(st.inputHW)
	for p := 0; p < int(NumPhases); p++ {
		f.u(st.phases[p])
	}
	dst = append(f.b, ']')
	return dst
}

// appendAnchorRecord renders one `a` record (25 elements).
func appendAnchorRecord(dst []byte, seq uint64, tsMs int64, cur *sample) []byte {
	c := &cur.snap.Counters
	dst = appendHeader(dst, "a", seq)
	f := newFieldWriter(dst)
	f.i(tsMs)
	f.u(c[CounterTicks])
	f.u(c[CounterTicks])
	f.u(c[CounterLateTicks])
	f.u(c[CounterMissedTicks])
	f.u(c[CounterSlowTicks])
	f.u(c[CounterResyncs])
	f.u(c[CounterCatchupTicks])
	f.u(c[CounterDatagramsIn])
	f.u(c[CounterDatagramsOut])
	f.u(c[CounterBytesIn])
	f.u(c[CounterBytesOut])
	f.u(c[CounterReliableFrames])
	f.u(c[CounterReliableResends])
	f.u(c[CounterReliableTimeouts])
	f.u(c[CounterSendDrops])
	f.u(c[CounterQueueEvictions])
	f.u(c[CounterStateDrops])
	f.u(c[CounterInputDrops])
	f.u(c[CounterWouldBlock])
	f.u(c[CounterWriteErrors])
	f.u(c[CounterReadErrors])
	dst = append(f.b, ']')
	return dst
}

// appendJumpRecord renders one `j` marker record.
func appendJumpRecord(dst []byte, seq uint64, tsMs int64, ev *jumpEvent, players int64) []byte {
	dst = appendHeader(dst, "j", seq)
	f := newFieldWriter(dst)
	f.i(tsMs)
	f.u(ev.period)
	f.u(uint64(ev.tick))
	f.float1(ev.x)
	f.float1(ev.y)
	f.i(players)
	dst = append(f.b, ']')
	return dst
}

// appendJumpReportRecord renders one `J` report from three already-encoded
// bucket bodies (each `[ts_ms,...phases]`).
func appendJumpReportRecord(dst []byte, seq uint64, tsMs int64, ev *jumpEvent, bodies [3][]byte) []byte {
	dst = appendHeader(dst, "J", seq)
	f := newFieldWriter(dst)
	f.i(tsMs)
	f.u(ev.period)
	f.u(uint64(ev.tick))
	f.float1(ev.x)
	f.float1(ev.y)
	dst = f.b
	for i := 0; i < 3; i++ {
		dst = append(dst, ',')
		dst = append(dst, bodies[i]...)
	}
	dst = append(dst, ']')
	return dst
}

func appendJumpBody(dst []byte, info *windowInfo) []byte {
	dst = append(dst, '[')
	dst = appendWindowFields(dst, &info.body)
	dst = append(dst, ']')
	return dst
}

// ------------------------------------------------------------- heartbeat loop

type heartbeatWriter struct {
	r        *Recorder
	w        io.Writer
	cfg      heartbeatConfig
	seq      uint64
	bytes    int
	halted   bool
	notified bool
}

func (hw *heartbeatWriter) emit(line []byte) bool {
	if hw.halted {
		return false
	}
	n := len(line) + 1 // trailing newline
	if hw.bytes+n > hw.cfg.hardBudget {
		hw.halted = true
		return false
	}
	line = append(line, '\n')
	written, err := hw.w.Write(line)
	if written < n {
		// Count the attempted bytes so a short or failing writer cannot make
		// the exporter exceed its budget; retain the bytes written for the
		// soft threshold.
		if written < 0 {
			written = 0
		}
		hw.bytes += written
		if err != nil {
			hw.halted = true
		}
		return false
	}
	hw.bytes += n
	return true
}

func (hw *heartbeatWriter) nextSeq() uint64 { return hw.seq + 1 }

func (hw *heartbeatWriter) commit(seq uint64) { hw.seq = seq }

type jumpTrack struct {
	ev       jumpEvent
	prev     sample
	nextDue  time.Time
	nextBody int
	bodies   [3][]byte
}

// HeartbeatLine returns one compact `w` line without a trailing newline, or
// nil when the recorder is nil or disabled. It is a standalone snapshot
// formatter: it does not advance a heartbeat stream or its byte budget.
func (r *Recorder) HeartbeatLine() []byte {
	if r == nil || !r.enabled {
		return nil
	}
	now := time.Now()
	cur := r.takeSample(now)
	prev := sample{when: r.start, snap: Snapshot{Enabled: true}}
	if prev.when.IsZero() {
		prev.when = now
	}
	// Keep kernel UDP cumulative counters from turning into since-boot deltas.
	prev.udp = cur.udp
	info := buildWindow(cur, prev)
	return appendWindowRecord(make([]byte, 0, 640), 1, &info)
}

// RunHeartbeat writes compact telemetry records to w every interval. The
// returned stop is idempotent and waits for the goroutine to exit. A nil or
// disabled recorder, a nil writer or an interval <= 0 returns a no-op stop.
func RunHeartbeat(r *Recorder, interval time.Duration, w io.Writer) (stop func()) {
	return runHeartbeat(r, interval, w, defaultHeartbeatConfig())
}

func runHeartbeat(r *Recorder, interval time.Duration, w io.Writer, cfg heartbeatConfig) (stop func()) {
	if r == nil || !r.enabled || w == nil || interval <= 0 {
		return func() {}
	}
	if cfg.softBudget <= 0 {
		cfg.softBudget = defaultSoftBudget
	}
	if cfg.hardBudget <= 0 {
		cfg.hardBudget = defaultHardBudget
	}
	if cfg.hardBudget < 32 {
		cfg.hardBudget = 32
	}
	if cfg.jumpStep <= 0 {
		cfg.jumpStep = defaultJumpStep
	}
	if cfg.anchor <= 0 {
		cfg.anchor = defaultAnchor
	}

	stopCh := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		hw := &heartbeatWriter{r: r, w: w, cfg: cfg}
		now := time.Now()

		// Metadata is always the first line.
		seq := hw.nextSeq()
		meta := appendMetaRecord(make([]byte, 0, 128), seq, now.UnixMilli(), interval, runtime.GOMAXPROCS(0))
		if hw.emit(meta) {
			hw.commit(seq)
		}

		prev := r.takeSample(now)
		lastAnchor := now
		skippedRegular := 0
		var jumps []*jumpTrack

		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		var jumpTimer *time.Timer
		var jumpC <-chan time.Time
		updateJumpTimer := func() {
			var due time.Time
			for _, tr := range jumps {
				if due.IsZero() || tr.nextDue.Before(due) {
					due = tr.nextDue
				}
			}
			if due.IsZero() {
				if jumpTimer != nil {
					jumpTimer.Stop()
					jumpTimer = nil
				}
				jumpC = nil
				return
			}
			d := time.Until(due)
			if d < 0 {
				d = 0
			}
			if jumpTimer == nil {
				jumpTimer = time.NewTimer(d)
			} else {
				if !jumpTimer.Stop() {
					select {
					case <-jumpTimer.C:
					default:
					}
				}
				jumpTimer.Reset(d)
			}
			jumpC = jumpTimer.C
		}

		for {
			updateJumpTimer()
			select {
			case <-stopCh:
				if jumpTimer != nil {
					jumpTimer.Stop()
				}
				return

			case <-ticker.C:
				sampleNow := time.Now()
				cur := r.takeSample(sampleNow)
				info := buildWindow(cur, prev)
				abnormal := info.abnormal()
				slow, slowN := r.takeSlow()

				emitRegular := true
				if hw.bytes >= cfg.softBudget {
					if abnormal || skippedRegular >= softCadence-1 {
						skippedRegular = 0
					} else {
						skippedRegular++
						emitRegular = false
					}
				} else {
					skippedRegular = 0
				}

				if emitRegular && !hw.halted {
					seq := hw.nextSeq()
					line := appendWindowRecord(make([]byte, 0, 640), seq, &info)
					if hw.emit(line) {
						hw.commit(seq)
						prev = cur
						if abnormal {
							dseq := hw.nextSeq()
							dline := appendDetailRecord(make([]byte, 0, 768), dseq, seq, &info)
							if hw.emit(dline) {
								hw.commit(dseq)
							}
							if hw.halted {
								skippedRegular = 0
							}
						}
					}
				}

				for i := 0; i < slowN && !hw.halted; i++ {
					seq := hw.nextSeq()
					line := appendSlowRecord(make([]byte, 0, 192), seq, time.Now().UnixMilli(), &slow[i])
					if hw.emit(line) {
						hw.commit(seq)
					}
				}

				if sampleNow.Sub(lastAnchor) >= cfg.anchor && !hw.halted {
					seq := hw.nextSeq()
					line := appendAnchorRecord(make([]byte, 0, 320), seq, time.Now().UnixMilli(), &cur)
					if hw.emit(line) {
						hw.commit(seq)
					}
					lastAnchor = sampleNow
				}

			case <-r.jumpWake:
				for {
					ev, ok := r.takeJump()
					if !ok {
						break
					}
					now := time.Now()
					if !hw.halted {
						seq := hw.nextSeq()
						line := appendJumpRecord(make([]byte, 0, 160), seq, now.UnixMilli(), &ev, r.gauges[GaugePlayers].Load())
						if hw.emit(line) {
							hw.commit(seq)
						}
					}
					base := r.takeSample(time.Now())
					if !hw.halted {
						jumps = append(jumps, &jumpTrack{
							ev:      ev,
							prev:    base,
							nextDue: base.when.Add(cfg.jumpStep),
						})
					}
				}

			case <-jumpC:
				now := time.Now()
				remaining := jumps[:0]
				for _, tr := range jumps {
					if tr.nextDue.After(now) {
						remaining = append(remaining, tr)
						continue
					}
					cur := r.takeSample(now)
					info := buildWindow(cur, tr.prev)
					tr.prev = cur
					tr.bodies[tr.nextBody] = appendJumpBody(make([]byte, 0, 640), &info)
					tr.nextBody++
					if tr.nextBody == 3 {
						if !hw.halted {
							seq := hw.nextSeq()
							line := appendJumpReportRecord(make([]byte, 0, 2048), seq, now.UnixMilli(), &tr.ev, tr.bodies)
							if hw.emit(line) {
								hw.commit(seq)
							}
						}
						continue
					}
					tr.nextDue = now.Add(cfg.jumpStep)
					remaining = append(remaining, tr)
				}
				jumps = remaining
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
