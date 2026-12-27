package game

import (
	"bytes"
	"encoding/json"
	"math"
	"strings"
	"sync"
	"testing"
	"time"

	"xenofauna/internal/net"
	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

// telemetryBuffer is a concurrency-safe writer for RunHeartbeat tests.
type telemetryBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (w *telemetryBuffer) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}

func (w *telemetryBuffer) snapshot() []byte {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]byte(nil), w.b.Bytes()...)
}

func jumpRecords(t *testing.T, data []byte) [][]any {
	t.Helper()
	var out [][]any
	for _, line := range strings.Split(string(data), "\n") {
		if line == "" {
			continue
		}
		var row []any
		if err := json.Unmarshal([]byte(line), &row); err != nil {
			t.Fatalf("decode heartbeat line %q: %v", line, err)
		}
		if len(row) >= 2 && row[1] == "j" {
			out = append(out, row)
		}
	}
	return out
}

// TestHotspotJumpMarker checks that the tick path emits no marker for the
// initial period 0 and emits one marker with period 1 and wire tick 1200 at
// the first real hotspot jump.
func TestHotspotJumpMarker(t *testing.T) {
	r := obs.New(true)
	e, _ := newExtEngine(t, 7)
	e.obs = r

	buf := &telemetryBuffer{}
	stop := obs.RunHeartbeat(r, time.Hour, buf)
	defer stop()

	e.tick() // wire tick 0, initial period 0: HotspotMoved is true but ignored
	time.Sleep(20 * time.Millisecond)
	if got := jumpRecords(t, buf.snapshot()); len(got) != 0 {
		t.Fatalf("period 0 emitted %d jump markers: %v", len(got), got)
	}

	for i := 1; i <= 1200; i++ {
		e.tick()
	}
	hx, hy, period := e.world.Hotspot()
	if period != 1 {
		t.Fatalf("hotspot period = %d, want 1", period)
	}

	deadline := time.Now().Add(2 * time.Second)
	var got [][]any
	for time.Now().Before(deadline) {
		got = jumpRecords(t, buf.snapshot())
		if len(got) > 0 {
			break
		}
		time.Sleep(2 * time.Millisecond)
	}
	stop()
	got = jumpRecords(t, buf.snapshot())
	if len(got) != 1 {
		t.Fatalf("jump markers = %d, want 1", len(got))
	}
	row := got[0]
	if len(row) != 9 {
		t.Fatalf("jump marker length = %d, want 9", len(row))
	}
	if row[1] != "j" {
		t.Fatalf("kind = %v, want j", row[1])
	}
	if row[4] != float64(1) || row[5] != float64(1200) {
		t.Fatalf("period/tick = %v/%v, want 1/1200", row[4], row[5])
	}
	wantX := math.Round(float64(hx)*10) / 10
	wantY := math.Round(float64(hy)*10) / 10
	if gotX, ok := row[6].(float64); !ok || gotX != wantX {
		t.Fatalf("hx = %v, want %v", row[6], wantX)
	}
	if gotY, ok := row[7].(float64); !ok || gotY != wantY {
		t.Fatalf("hy = %v, want %v", row[7], wantY)
	}
}

func setTestWorkers(e *Engine, workers int) {
	e.workers = workers
	e.shards = make([][]*viewer, workers)
	e.scratch = make([]*viewScratch, workers)
	for i := range e.scratch {
		e.scratch[i] = &viewScratch{}
	}
	e.buildWorkerFns()
}

// telemetrySendScenario runs two sends: a first tick with HOTSPOT and INFO
// frames to every viewer, then a second tick after one peer leaves the world
// that emits HOTSPOT broadcasts and LEAVE frames to the survivors.
func telemetrySendScenario(t *testing.T, workers int, r *obs.Recorder) (*Engine, map[uint8]int, map[uint8]uint64) {
	t.Helper()
	e, ft := newExtEngine(t, 7)
	e.obs = r
	setTestWorkers(e, workers)

	for i := 0; i < 4; i++ {
		id := uint32(3 + 2*i)
		v := addExtViewer(e, uint32(i+1), id, 1000+float32(i*10), 1000, false)
		v.sess = &net.Session{}
		v.needHotspot = true
	}
	e.buildSnapshot()
	e.sendAll(1, false, 1000, 1000, false, 0)

	// Remove player id 7 from the world; the remaining viewers must emit LEAVE.
	e.world.Leave(7)
	e.buildSnapshot()
	e.sendAll(2, true, 1000, 1000, false, 0)

	frames := map[uint8]int{}
	frameBytes := map[uint8]uint64{}
	ft.mu.Lock()
	runs := append([][]byte(nil), ft.reliable...)
	ft.mu.Unlock()
	for _, run := range runs {
		if _, err := proto.ForEachFrame(run, func(op uint8, payload []byte) bool {
			frames[op]++
			frameBytes[op] += uint64(len(payload) + 3) // u16 length + opcode + payload
			return true
		}); err != nil {
			t.Fatalf("bad reliable frame run: %v", err)
		}
	}

	// Publish the counters through a normal tick boundary and read them back.
	r.BeginTick(time.Now())
	r.EndTick()
	return e, frames, frameBytes
}

func checkTelemetryCounters(t *testing.T, r *obs.Recorder, frames map[uint8]int, frameBytes map[uint8]uint64) {
	t.Helper()
	snap := r.Latest()
	if !snap.Enabled {
		t.Fatal("recorder snapshot is not enabled")
	}
	checks := []struct {
		name      string
		op        uint8
		frameCtr  obs.Counter
		byteCtr   obs.Counter
		wantCount bool
	}{
		{"hotspot", proto.SHotspot, obs.CounterHotspotFrames, obs.CounterHotspotBytes, true},
		{"info", proto.SInfo, obs.CounterInfoFrames, obs.CounterInfoBytes, true},
		{"leave", proto.SLeave, obs.CounterLeaveFrames, obs.CounterLeaveBytes, true},
	}
	for _, c := range checks {
		if c.wantCount && frames[c.op] == 0 {
			t.Fatalf("scenario emitted no %s frames", c.name)
		}
		if got := snap.Counters[c.frameCtr]; got != uint64(frames[c.op]) {
			t.Fatalf("%s frames counter = %d, want %d", c.name, got, frames[c.op])
		}
		if got := snap.Counters[c.byteCtr]; got != frameBytes[c.op] {
			t.Fatalf("%s bytes counter = %d, want %d", c.name, got, frameBytes[c.op])
		}
	}
}

func TestWorkerFrameTelemetryCounters(t *testing.T) {
	for _, workers := range []int{1, 4} {
		t.Run(map[bool]string{true: "single", false: "multi"}[workers == 1], func(t *testing.T) {
			r := obs.New(true)
			e, frames, frameBytes := telemetrySendScenario(t, workers, r)
			checkTelemetryCounters(t, r, frames, frameBytes)
			for i, sc := range e.scratch {
				if sc.hotspotFrames != 0 || sc.hotspotBytes != 0 || sc.infoBytes != 0 || sc.leaveBytes != 0 {
					t.Fatalf("worker %d scratch counters not reset: %+v", i, sc)
				}
			}
		})
	}
}

func TestWorkerFrameTelemetryDisabledRecorderNoOp(t *testing.T) {
	r := obs.New(false)
	e, frames, frameBytes := telemetrySendScenario(t, 4, r)
	if frames[proto.SHotspot] == 0 || frames[proto.SInfo] == 0 || frames[proto.SLeave] == 0 {
		t.Fatalf("scenario missing frames: hotspot=%d info=%d leave=%d",
			frames[proto.SHotspot], frames[proto.SInfo], frames[proto.SLeave])
	}
	if frameBytes[proto.SHotspot] == 0 || frameBytes[proto.SInfo] == 0 || frameBytes[proto.SLeave] == 0 {
		t.Fatalf("scenario missing frame bytes: hotspot=%d info=%d leave=%d",
			frameBytes[proto.SHotspot], frameBytes[proto.SInfo], frameBytes[proto.SLeave])
	}
	snap := r.Latest()
	if snap.Enabled {
		t.Fatal("disabled recorder reported enabled")
	}
	for _, c := range []obs.Counter{
		obs.CounterHotspotFrames, obs.CounterHotspotBytes,
		obs.CounterInfoFrames, obs.CounterInfoBytes,
		obs.CounterLeaveFrames, obs.CounterLeaveBytes,
	} {
		if got := snap.Counters[c]; got != 0 {
			t.Fatalf("disabled recorder counter %d = %d, want 0", c, got)
		}
	}
	for i, sc := range e.scratch {
		if sc.hotspotFrames != 0 || sc.hotspotBytes != 0 || sc.infoFrames != 0 ||
			sc.infoBytes != 0 || sc.leaveFrames != 0 || sc.leaveBytes != 0 {
			t.Fatalf("disabled worker %d scratch counters not reset: %+v", i, sc)
		}
	}
}
