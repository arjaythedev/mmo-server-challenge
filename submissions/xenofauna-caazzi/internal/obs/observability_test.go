package obs

import (
	"bytes"
	"encoding/json"
	"runtime"
	"testing"
	"time"
)

func TestLatestAllocationFields(t *testing.T) {
	r := New(true)
	s := r.Latest()
	if s.TotalAlloc == 0 {
		t.Fatal("Latest TotalAlloc = 0, want > 0")
	}

	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	if s.TotalAlloc > m.TotalAlloc {
		t.Fatalf("Latest TotalAlloc = %d, later ReadMemStats = %d", s.TotalAlloc, m.TotalAlloc)
	}
	if s.GCPauseTotalMicros > m.PauseTotalNs/1000 {
		t.Fatalf("Latest GCPauseTotalMicros = %d, later ReadMemStats = %d",
			s.GCPauseTotalMicros, m.PauseTotalNs/1000)
	}

	disabled := New(false).Latest()
	if disabled.TotalAlloc != 0 || disabled.GCPauseTotalMicros != 0 {
		t.Fatalf("disabled Latest runtime allocation fields = %d/%d, want 0/0",
			disabled.TotalAlloc, disabled.GCPauseTotalMicros)
	}
}

func TestDumpJSONAllocationFields(t *testing.T) {
	r := New(true)
	var buf bytes.Buffer
	if err := r.DumpJSON(&buf); err != nil {
		t.Fatal(err)
	}
	var v struct {
		Runtime map[string]json.RawMessage `json:"runtime"`
	}
	if err := json.Unmarshal(buf.Bytes(), &v); err != nil {
		t.Fatalf("dump is not JSON: %v", err)
	}
	var totalAlloc uint64
	if raw, ok := v.Runtime["total_alloc_bytes"]; !ok {
		t.Fatal("dump runtime missing total_alloc_bytes")
	} else if err := json.Unmarshal(raw, &totalAlloc); err != nil {
		t.Fatal(err)
	}
	if totalAlloc == 0 {
		t.Fatal("dump total_alloc_bytes = 0, want > 0")
	}
	if _, ok := v.Runtime["gc_pause_total_micros"]; !ok {
		t.Fatal("dump runtime missing gc_pause_total_micros")
	}
}

func TestWindowRuntimeDeltas(t *testing.T) {
	t0 := time.Unix(1_700_000_000, 0)
	prev := sample{
		when: t0,
		snap: Snapshot{
			TotalAlloc:         1_000,
			GCCycles:           1,
			GCPauseTotalMicros: 100,
			ProcessCPUSeconds:  1.0,
		},
		schedBoundsUs:  []uint64{50, 250},
		schedCounts:    []uint64{4, 0},
		gcCPUSeconds:   0.5,
		userCPUSeconds: 1.0,
		udp: udpSNMP{
			inDatagrams: 10, outDatagrams: 20, noPorts: 1, inErrors: 2,
			rcvbufErrors: 3, sndbufErrors: 4, inCsumErrors: 5, ok: true,
		},
	}
	cur := sample{
		when: t0.Add(2 * time.Second),
		snap: Snapshot{
			TotalAlloc:         3_500,
			GCCycles:           4,
			GCPauseTotalMicros: 275,
			ProcessCPUSeconds:  2.5,
		},
		schedBoundsUs:  []uint64{50, 250},
		schedCounts:    []uint64{4, 2},
		gcCPUSeconds:   1.5,
		userCPUSeconds: 3.0,
		udp: udpSNMP{
			inDatagrams: 30, outDatagrams: 55, noPorts: 6, inErrors: 8,
			rcvbufErrors: 9, sndbufErrors: 10, inCsumErrors: 15, ok: true,
		},
	}
	info := buildWindow(cur, prev)
	b := &info.body
	if b.windowMs != 2000 {
		t.Fatalf("window_ms = %d, want 2000", b.windowMs)
	}
	if b.allocBytes != 2500 || b.gcCycles != 3 || b.gcPauseUs != 175 {
		t.Fatalf("runtime deltas = alloc %d gc %d pause %d, want 2500/3/175",
			b.allocBytes, b.gcCycles, b.gcPauseUs)
	}
	if b.cpuCores != 75 {
		t.Fatalf("cpu cores x100 = %d, want 75", b.cpuCores)
	}
	if b.gcCPU != 50 || b.userCPU != 100 {
		t.Fatalf("gc/user cpu = %d/%d, want 50/100", b.gcCPU, b.userCPU)
	}
	if b.schedP50 != 250 || b.schedP95 != 250 || b.schedP99 != 250 {
		t.Fatalf("sched p50/p95/p99 = %d/%d/%d, want 250/250/250",
			b.schedP50, b.schedP95, b.schedP99)
	}
	if b.udpIn != 20 || b.udpOut != 35 || b.udpNoPorts != 5 || b.udpInErrors != 6 ||
		b.udpRcvbuf != 6 || b.udpSndbuf != 6 || b.udpCsum != 10 {
		t.Fatalf("udp deltas = in %d out %d no_ports %d in_err %d rcv %d snd %d csum %d",
			b.udpIn, b.udpOut, b.udpNoPorts, b.udpInErrors,
			b.udpRcvbuf, b.udpSndbuf, b.udpCsum)
	}

	// A regressed counter must saturate at zero rather than underflow.
	info = buildWindow(prev, cur)
	b = &info.body
	if b.allocBytes != 0 || b.gcPauseUs != 0 || b.cpuCores != 0 || b.gcCPU != 0 || b.userCPU != 0 {
		t.Fatalf("regressed window deltas = %+v", b)
	}
}

func TestTelemetryArrayLayout(t *testing.T) {
	now := time.Now()
	meta := appendMetaRecord(make([]byte, 0, 128), 1, now.UnixMilli(), 10*time.Second, 8)
	metaRow := decodeTelemetryLines(t, append(meta, '\n'))
	if want := 6 + len(bounds); len(metaRow[0]) != want {
		t.Fatalf("m length = %d, want %d (6 + %d bounds)", len(metaRow[0]), want, len(bounds))
	}
	for i, want := range bounds {
		if got := telemetryInt(t, metaRow[0], 6+i); uint64(got) != want {
			t.Fatalf("m bound %d = %d, want %d", i, got, want)
		}
	}

	var b windowBody
	b.tsMs = 111
	b.tick = 222
	b.windowMs = 333
	b.players = 444
	b.sessions = 555
	b.ticks = 666
	b.slow = 777
	b.tickP50 = 888
	b.sendSys = 999
	b.queueHW = 1000
	b.allocBytes = 1001
	b.hotspotFrames = 1010
	b.hotspotBytes = 1011
	b.infoBytes = 1002
	b.leaveBytes = 1012
	b.reliableBodies = 1013
	b.schedulerPasses = 1014
	b.schedulerDue = 1015
	b.arenaCompactions = 1016
	b.arenaCompactedBytes = 1017
	b.schedP50 = 1003
	b.udpIn = 1004
	b.phases[0].p50 = 1005
	b.phases[NumPhases-1].max = 1006
	info := windowInfo{body: b}
	w := appendWindowRecord(make([]byte, 0, 640), 7, &info)
	rows := decodeTelemetryLines(t, append(w, '\n'))
	row := rows[0]
	if len(row) != 106 {
		t.Fatalf("w length = %d, want 106", len(row))
	}
	checks := []struct {
		idx  int
		want int64
	}{
		{3, 111}, {4, 222}, {5, 333}, {6, 444}, {7, 555},
		{8, 666}, {9, 777}, {14, 888}, {26, 999}, {30, 1000},
		{35, 1001}, {53, 1010}, {54, 1011}, {55, 1002}, {56, 1012},
		{57, 1013}, {58, 1014}, {59, 1015}, {60, 1016}, {61, 1017},
		{62, 1003}, {67, 1004}, {74, 1005}, {105, 1006},
	}
	for _, c := range checks {
		if got := telemetryInt(t, row, c.idx); got != c.want {
			t.Errorf("w[%d] = %d, want %d", c.idx, got, c.want)
		}
	}

	d := appendDetailRecord(make([]byte, 0, 768), 8, 7, &info)
	dRows := decodeTelemetryLines(t, append(d, '\n'))
	dRow := dRows[0]
	if len(dRow) != 27 {
		t.Fatalf("d length = %d, want 27", len(dRow))
	}
	for i := 6; i < 27; i++ {
		if _, ok := dRow[i].([]any); !ok {
			t.Fatalf("d[%d] is %T, want sparse histogram array", i, dRow[i])
		}
	}

	st := slowTick{tick: 2400, intervalUs: 60000, totalUs: 51000, phases: [NumPhases]uint64{1, 2, 3, 4, 5, 6, 7, 8}}
	s := appendSlowRecord(make([]byte, 0, 192), 9, now.UnixMilli(), &st)
	sRow := decodeTelemetryLines(t, append(s, '\n'))[0]
	if len(sRow) != 22 {
		t.Fatalf("s length = %d, want 22", len(sRow))
	}
	if telemetryInt(t, sRow, 5) != 0 {
		t.Fatalf("s period_tick = %d, want 0", telemetryInt(t, sRow, 5))
	}
	if telemetryInt(t, sRow, 21) != 8 {
		t.Fatalf("s last phase = %d, want 8", telemetryInt(t, sRow, 21))
	}

	cur := sample{snap: Snapshot{}}
	cur.snap.Counters[CounterTicks] = 42
	cur.snap.Counters[CounterBytesIn] = 900
	a := appendAnchorRecord(make([]byte, 0, 320), 10, now.UnixMilli(), &cur)
	aRow := decodeTelemetryLines(t, append(a, '\n'))[0]
	if len(aRow) != 25 {
		t.Fatalf("a length = %d, want 25", len(aRow))
	}
	if telemetryInt(t, aRow, 4) != 42 || telemetryInt(t, aRow, 5) != 42 || telemetryInt(t, aRow, 13) != 900 {
		t.Fatalf("a fields = tick %v ticks %v bytes_in %v, want 42/42/900", aRow[4], aRow[5], aRow[13])
	}

	ev := jumpEvent{period: 3, tick: 3600, x: 123.44, y: 456.78}
	j := appendJumpRecord(make([]byte, 0, 160), 11, now.UnixMilli(), &ev, 12)
	jRow := decodeTelemetryLines(t, append(j, '\n'))[0]
	if len(jRow) != 9 {
		t.Fatalf("j length = %d, want 9", len(jRow))
	}
	if telemetryFloat(t, jRow, 6) != 123.4 || telemetryFloat(t, jRow, 7) != 456.8 {
		t.Fatalf("j rounding = %v/%v", jRow[6], jRow[7])
	}

	var bodies [3][]byte
	for i := range bodies {
		bodies[i] = appendJumpBody(make([]byte, 0, 640), &info)
	}
	J := appendJumpReportRecord(make([]byte, 0, 2048), 12, now.UnixMilli(), &ev, bodies)
	JRow := decodeTelemetryLines(t, append(J, '\n'))[0]
	if len(JRow) != 11 {
		t.Fatalf("J length = %d, want 11", len(JRow))
	}
	for i := 0; i < 3; i++ {
		body, ok := JRow[8+i].([]any)
		if !ok || len(body) != 103 {
			t.Fatalf("J body %d = %T len %d, want array len 103", i, JRow[8+i], len(body))
		}
		if telemetryInt(t, body, 0) != 111 || telemetryInt(t, body, 102) != 1006 {
			t.Fatalf("J body %d boundary values = %v/%v", i, body[0], body[102])
		}
	}
}

func TestWindowAbnormalTriggers(t *testing.T) {
	triggers := []struct {
		name string
		set  func(*windowInfo)
		want bool
	}{
		{"normal", func(*windowInfo) {}, false},
		{"late only", func(w *windowInfo) { w.body.late = 99 }, false},
		{"oldest below resend", func(w *windowInfo) { w.body.oldestMs = 249 }, false},
		{"backlog below threshold", func(w *windowInfo) { w.body.backlog = 262143 }, false},
		{"slow", func(w *windowInfo) { w.body.slow = 1 }, true},
		{"missed", func(w *windowInfo) { w.body.missed = 1 }, true},
		{"resyncs", func(w *windowInfo) { w.body.resyncs = 1 }, true},
		{"catchup", func(w *windowInfo) { w.body.catchup = 1 }, true},
		{"resends", func(w *windowInfo) { w.body.relResends = 1 }, true},
		{"timeouts", func(w *windowInfo) { w.body.relTimeouts = 1 }, true},
		{"oldest at resend", func(w *windowInfo) { w.body.oldestMs = 250 }, true},
		{"backlog at threshold", func(w *windowInfo) { w.body.backlog = 262144 }, true},
	}
	for _, tc := range triggers {
		var w windowInfo
		tc.set(&w)
		if got := w.abnormal(); got != tc.want {
			t.Errorf("%s: abnormal = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestSparseHistogramEncoding(t *testing.T) {
	var info windowInfo
	info.body.tsMs = 1234
	info.body.tick = 99
	h := &info.hist
	h.tick.Observe(10)   // bucket 0
	h.tick.Observe(3000) // bucket 6
	h.interval.Observe(60000)
	h.sendSyscall.Observe(50)
	h.sendSyscall.Observe(51)
	h.phases[0].Observe(20)
	h.phases[NumPhases-1].Observe(100)

	d := appendDetailRecord(make([]byte, 0, 768), 5, 4, &info)
	row := decodeTelemetryLines(t, append(d, '\n'))[0]
	if len(row) != 27 {
		t.Fatalf("d length = %d, want 27", len(row))
	}
	if telemetryInt(t, row, 3) != 1234 || telemetryInt(t, row, 4) != 99 || telemetryInt(t, row, 5) != 4 {
		t.Fatalf("d header fields = %v/%v/%v, want 1234/99/4", row[3], row[4], row[5])
	}
	want := make([][]int64, 21)
	want[0] = []int64{0, 1, 6, 1} // tick
	want[1] = []int64{13, 1}      // interval (60 ms is in 50-75 ms)
	want[9] = []int64{0, 1, 1, 1} // send syscall (50 us, 51 us)
	want[13] = []int64{0, 1}      // phase inbound
	want[20] = []int64{1, 1}      // phase send_pack
	for hist := 0; hist < 21; hist++ {
		arr, ok := row[6+hist].([]any)
		if !ok {
			t.Fatalf("d hist %d is %T, want array", hist, row[6+hist])
		}
		if len(arr) != len(want[hist]) {
			t.Fatalf("d hist %d length = %d, want %d (%v)", hist, len(arr), len(want[hist]), arr)
		}
		for j, v := range want[hist] {
			if got := telemetryInt(t, arr, j); got != v {
				t.Fatalf("d hist %d[%d] = %d, want %d (%v)", hist, j, got, v, arr)
			}
		}
	}
}

func TestParseUDPSNMP(t *testing.T) {
	data := []byte("Tcp: InSegs OutSegs\nTcp: 1 2\n" +
		"Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors\n" +
		"Udp: 11 22 33 44 55 66 77\n")
	u := parseUDPSNMP(data)
	if !u.ok {
		t.Fatal("parseUDPSNMP failed on valid /proc/net/snmp fixture")
	}
	if u.inDatagrams != 11 || u.noPorts != 22 || u.inErrors != 33 || u.outDatagrams != 44 ||
		u.rcvbufErrors != 55 || u.sndbufErrors != 66 || u.inCsumErrors != 77 {
		t.Fatalf("parseUDPSNMP = %+v", u)
	}
	if got := parseUDPSNMP([]byte("Udp: InDatagrams NoPorts\nUdp: 1 2\n")); got.ok {
		t.Fatalf("parseUDPSNMP accepted missing fields: %+v", got)
	}
}

func TestRuntimeExtrasSampling(t *testing.T) {
	boundsUs, counts, gcCPU, userCPU := readRuntimeExtras()
	if len(boundsUs) == 0 || len(counts) != len(boundsUs) {
		t.Fatalf("runtime scheduler sample = %d bounds, %d counts", len(boundsUs), len(counts))
	}
	if boundsUs[len(boundsUs)-1] != maxSchedBoundUs {
		t.Fatalf("last scheduler bound = %d, want cap %d", boundsUs[len(boundsUs)-1], maxSchedBoundUs)
	}
	for i := 1; i < len(boundsUs); i++ {
		if boundsUs[i] < boundsUs[i-1] {
			t.Fatalf("scheduler bounds not monotonic at %d: %d < %d", i, boundsUs[i], boundsUs[i-1])
		}
	}
	if gcCPU < 0 || userCPU < 0 {
		t.Fatalf("runtime CPU samples = %v/%v, want non-negative", gcCPU, userCPU)
	}
}

func TestTickPathZeroAllocations(t *testing.T) {
	r := New(true)
	// Suppress the once-per-second snapshot publication so this measures only
	// the ordinary tick path pieces added by telemetry.
	r.lastPublish = time.Now().Add(time.Hour)

	allocs := testing.AllocsPerRun(500, func() {
		r.BeginTick(time.Now())
		r.Mark(PhaseMovement)
		r.Mark(PhaseSnapshot)
		r.Mark(PhaseSend)
		r.EndTick()
	})
	if allocs != 0 {
		t.Fatalf("ordinary tick path allocs/tick = %v, want 0", allocs)
	}

	slowAllocs := testing.AllocsPerRun(100, func() {
		r.BeginTick(time.Now().Add(-60 * time.Millisecond))
		r.Mark(PhaseMovement)
		r.EndTick()
	})
	if slowAllocs != 0 {
		t.Fatalf("candidate slow tick path allocs/tick = %v, want 0", slowAllocs)
	}

	obsAllocs := testing.AllocsPerRun(100, func() {
		r.ObserveSendSyscall(120)
		r.ObserveSendBatch(340)
		r.ObserveReadSyscall(560)
		r.ObserveReadProcess(780)
		r.ObserveSchedule(90)
		r.ObserveScheduleWait(100)
		r.ObserveQueueAge(110)
		r.ObserveStartLag(10)
		r.ObserveSendLockWait(20)
		r.ObserveSendPack(30)
		r.Add(CounterHotspotFrames, 1)
		r.SetGauge(GaugeReliableBacklogBytes, 1024)
		r.MarkHotspotJump(1, 1200, 1, 2)
	})
	if obsAllocs != 0 {
		t.Fatalf("observer instrumentation allocs/op = %v, want 0", obsAllocs)
	}
}
