package obs

import (
	"encoding/json"
	"sync"
	"testing"
	"time"
)

func TestNilRecorderNoOps(t *testing.T) {
	var r *Recorder
	if r.Enabled() {
		t.Fatal("nil recorder reports enabled")
	}
	r.BeginTick(time.Now())
	r.Mark(PhaseMovement)
	r.EndTick()
	r.Add(CounterMoves, 5)
	r.SetGauge(GaugePlayers, 3)
	if got := r.Latest(); got.Enabled {
		t.Fatalf("nil Latest Enabled = true, want false")
	}
	if line := r.HeartbeatLine(); line != nil {
		t.Fatalf("nil HeartbeatLine = %q, want nil", line)
	}
	stop := RunHeartbeat(r, time.Millisecond, nil)
	stop()
	stop()
}

func TestDisabledRecorderNoOps(t *testing.T) {
	r := New(false)
	if r.Enabled() {
		t.Fatal("disabled recorder reports enabled")
	}
	r.BeginTick(time.Now())
	r.Mark(PhaseMovement)
	r.EndTick()
	r.Add(CounterMoves, 5)
	r.SetGauge(GaugePlayers, 3)
	s := r.Latest()
	if s.Enabled {
		t.Fatal("disabled Latest Enabled = true")
	}
	if s.Counters[CounterMoves] != 0 || s.Gauges[GaugePlayers] != 0 {
		t.Fatalf("disabled recorder recorded values: %+v", s)
	}
	if line := r.HeartbeatLine(); line != nil {
		t.Fatalf("disabled HeartbeatLine = %q, want nil", line)
	}
	if r.pub.Load() != nil {
		t.Fatal("disabled recorder published a snapshot")
	}
}

func TestTickPhasesAndPublication(t *testing.T) {
	r := New(true)
	r.Add(CounterMoves, 4)
	r.Add(CounterBytesIn, 900)
	r.SetGauge(GaugePlayers, 7)
	r.SetGauge(GaugeSessions, 9)

	r.BeginTick(time.Now())
	r.Mark(PhaseMovement)
	r.Mark(PhaseSnapshot)
	r.EndTick()

	s := r.Latest()
	if !s.Enabled {
		t.Fatal("Latest Enabled = false")
	}
	if s.Counters[CounterTicks] != 1 {
		t.Fatalf("ticks = %d, want 1", s.Counters[CounterTicks])
	}
	if s.Counters[CounterMoves] != 4 || s.Counters[CounterBytesIn] != 900 {
		t.Fatalf("counters = moves %d bytes_in %d", s.Counters[CounterMoves], s.Counters[CounterBytesIn])
	}
	if s.Gauges[GaugePlayers] != 7 || s.Gauges[GaugeSessions] != 9 {
		t.Fatalf("gauges = players %d sessions %d", s.Gauges[GaugePlayers], s.Gauges[GaugeSessions])
	}
	if s.Players != 7 || s.Sessions != 9 {
		t.Fatalf("Players/Sessions = %d/%d, want 7/9", s.Players, s.Sessions)
	}
	if s.Tick.Count != 1 {
		t.Fatalf("tick count = %d, want 1", s.Tick.Count)
	}
	for _, p := range []Phase{PhaseInbound, PhaseMovement, PhaseSnapshot} {
		if s.Phases[p].Count != 1 {
			t.Fatalf("phase %d count = %d, want 1", p, s.Phases[p].Count)
		}
	}
	if s.Goroutines <= 0 {
		t.Fatalf("Goroutines = %d, want > 0", s.Goroutines)
	}
	if s.UptimeSeconds < 0 {
		t.Fatalf("UptimeSeconds = %v", s.UptimeSeconds)
	}
}

func TestLatestGaugesBeforePublish(t *testing.T) {
	r := New(true)
	r.SetGauge(GaugePlayers, 11)
	r.SetGauge(GaugeReliableBacklogBytes, 4096)
	s := r.Latest()
	if s.Players != 11 || s.Gauges[GaugePlayers] != 11 {
		t.Fatalf("players = %d / gauge %d, want 11", s.Players, s.Gauges[GaugePlayers])
	}
	if s.Gauges[GaugeReliableBacklogBytes] != 4096 {
		t.Fatalf("backlog = %d, want 4096", s.Gauges[GaugeReliableBacklogBytes])
	}
}

func TestBeginTickLatenessAndMissed(t *testing.T) {
	r := New(true)
	base := time.Now()
	r.BeginTick(base)
	r.BeginTick(base.Add(130 * time.Millisecond))

	r.BeginTick(base.Add(260 * time.Millisecond))
	r.lastPublish = time.Now().Add(-2 * time.Second)
	r.EndTick()

	s := r.Latest()
	if s.Counters[CounterTicks] != 3 {
		t.Fatalf("ticks = %d, want 3", s.Counters[CounterTicks])
	}
	if s.Counters[CounterLateTicks] != 2 {
		t.Fatalf("late ticks = %d, want 2", s.Counters[CounterLateTicks])
	}
	// 130 ms interval -> 80 ms excess -> 2 rounded 50 ms slots.
	if s.Counters[CounterMissedTicks] != 4 {
		t.Fatalf("missed ticks = %d, want 4", s.Counters[CounterMissedTicks])
	}
	if s.Interval.Count != 2 || s.Interval.Max != 130000 {
		t.Fatalf("interval hist count/max = %d/%d, want 2/130000", s.Interval.Count, s.Interval.Max)
	}
	if s.Lateness.Count != 2 || s.Lateness.Max != 80000 {
		t.Fatalf("lateness hist count/max = %d/%d, want 2/80000", s.Lateness.Count, s.Lateness.Max)
	}
}

func TestStartLagHistogram(t *testing.T) {
	r := New(true)
	r.ObserveStartLag(0)
	r.ObserveStartLag(3_000)
	r.BeginTick(time.Now())
	r.EndTick()
	s := r.Latest()
	if s.StartLag.Count != 2 || s.StartLag.Percentile(0.99) != 5000 {
		t.Fatalf("start lag = count %d p99 %d, want 2/5000", s.StartLag.Count, s.StartLag.Percentile(0.99))
	}
}

func TestSlowTickCounter(t *testing.T) {
	r := New(true)
	r.BeginTick(time.Now().Add(-60 * time.Millisecond))
	r.EndTick()
	s := r.Latest()
	if s.Counters[CounterSlowTicks] != 1 {
		t.Fatalf("slow ticks = %d, want 1", s.Counters[CounterSlowTicks])
	}

	r.BeginTick(time.Now())
	r.lastPublish = time.Now().Add(-2 * time.Second)
	r.EndTick()
	s = r.Latest()
	if s.Counters[CounterSlowTicks] != 1 {
		t.Fatalf("slow ticks after fast tick = %d, want 1", s.Counters[CounterSlowTicks])
	}
}

func TestPublishAtMostOncePerSecond(t *testing.T) {
	r := New(true)
	r.BeginTick(time.Now())
	r.EndTick()

	first := r.Latest()
	if first.Counters[CounterTicks] != 1 {
		t.Fatalf("first publish ticks = %d, want 1", first.Counters[CounterTicks])
	}

	r.Add(CounterMoves, 10)
	r.BeginTick(time.Now())
	r.lastPublish = time.Now()
	r.EndTick()

	if got := r.Latest().Counters[CounterMoves]; got != 0 {
		t.Fatalf("republished within a second: moves = %d, want 0", got)
	}

	r.lastPublish = time.Now().Add(-2 * time.Second)
	r.BeginTick(time.Now())
	r.EndTick()
	if got := r.Latest().Counters[CounterMoves]; got != 10 {
		t.Fatalf("after forced publish moves = %d, want 10", got)
	}
}

func TestConcurrentAdd(t *testing.T) {
	r := New(true)
	const goroutines = 8
	const perGoroutine = 1000

	var wg sync.WaitGroup
	wg.Add(goroutines)
	for i := 0; i < goroutines; i++ {
		go func() {
			defer wg.Done()
			for j := 0; j < perGoroutine; j++ {
				r.Add(CounterMoves, 1)
				r.Add(CounterBytesIn, 2)
				r.SetGauge(GaugeReliableOldestMs, int64(j))
			}
		}()
	}
	wg.Wait()

	r.BeginTick(time.Now())
	r.EndTick()
	s := r.Latest()
	if s.Counters[CounterMoves] != goroutines*perGoroutine {
		t.Fatalf("moves = %d, want %d", s.Counters[CounterMoves], goroutines*perGoroutine)
	}
	if s.Counters[CounterBytesIn] != 2*goroutines*perGoroutine {
		t.Fatalf("bytes_in = %d, want %d", s.Counters[CounterBytesIn], 2*goroutines*perGoroutine)
	}
}

func TestConcurrentSchedulerHistograms(t *testing.T) {
	r := New(true)
	stop := make(chan struct{})
	started := make(chan struct{}, 4)
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			first := true
			for {
				select {
				case <-stop:
					return
				default:
				}
				r.ObserveScheduleWait(uint64(100 + i))
				r.ObserveSchedule(uint64(200 + i))
				r.ObserveQueueAge(uint64(300 + i))
				if first {
					first = false
					started <- struct{}{}
				}
			}
		}(i)
	}
	for i := 0; i < 4; i++ {
		<-started
	}

	for i := 0; i < 50; i++ {
		r.BeginTick(time.Now())
		r.lastPublish = time.Now().Add(-2 * time.Second)
		r.EndTick()
		_ = r.Latest()
	}
	close(stop)
	wg.Wait()

	r.BeginTick(time.Now())
	r.lastPublish = time.Now().Add(-2 * time.Second)
	r.EndTick()

	s := r.Latest()
	if s.ScheduleWait.Count == 0 || s.Schedule.Count == 0 || s.QueueAge.Count == 0 {
		t.Fatalf("histograms not published: wait %d schedule %d age %d",
			s.ScheduleWait.Count, s.Schedule.Count, s.QueueAge.Count)
	}
	if s.ScheduleWait.Max < 100 || s.Schedule.Max < 200 || s.QueueAge.Max < 300 {
		t.Fatalf("unexpected maxima: wait %d schedule %d age %d",
			s.ScheduleWait.Max, s.Schedule.Max, s.QueueAge.Max)
	}
}

func TestHeartbeatLineEnabled(t *testing.T) {
	r := New(true)
	r.SetGauge(GaugePlayers, 2)
	r.SetGauge(GaugeReliableBacklogBytes, 1234)
	r.SetGauge(GaugeReliableOldestMs, 56)
	r.BeginTick(time.Now())
	r.EndTick()

	line := r.HeartbeatLine()
	if line == nil {
		t.Fatal("HeartbeatLine = nil")
	}
	var v []any
	if err := json.Unmarshal(line, &v); err != nil {
		t.Fatalf("heartbeat is not JSON: %v", err)
	}
	if len(v) != 106 {
		t.Fatalf("heartbeat len = %d, want 106", len(v))
	}
	if v[0].(float64) != 1 || v[1] != "w" || v[2].(float64) != 1 {
		t.Fatalf("heartbeat header = %v", v[:3])
	}
	if v[6].(float64) != 2 {
		t.Errorf("players = %v, want 2", v[6])
	}
	if v[32].(float64) != 1234 || v[33].(float64) != 56 {
		t.Errorf("backlog/oldest = %v/%v, want 1234/56", v[32], v[33])
	}
}
