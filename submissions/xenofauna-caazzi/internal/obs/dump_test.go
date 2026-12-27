package obs

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"
)

func TestDumpJSON(t *testing.T) {
	r := New(true)
	r.SetGauge(GaugePlayers, 5)
	r.SetGauge(GaugeSessions, 6)
	r.Add(CounterMoves, 7)
	r.Add(CounterLateTicks, 1)
	r.Add(CounterQueueEvictions, 3)
	r.Add(CounterStateDrops, 2)
	r.BeginTick(time.Now())
	r.Mark(PhaseMovement)
	r.Mark(PhaseSnapshot)
	r.EndTick()

	var buf bytes.Buffer
	if err := r.DumpJSON(&buf); err != nil {
		t.Fatal(err)
	}

	var top map[string]json.RawMessage
	if err := json.Unmarshal(buf.Bytes(), &top); err != nil {
		t.Fatalf("dump is not JSON: %v\n%s", err, buf.String())
	}
	for _, key := range []string{
		"players", "sessions", "tick_us", "phases", "counters", "runtime",
		"schedule_us", "schedule_wait_us", "queue_age_us",
	} {
		if _, ok := top[key]; !ok {
			t.Errorf("dump missing top-level %q", key)
		}
	}

	var players int64
	if err := json.Unmarshal(top["players"], &players); err != nil || players != 5 {
		t.Fatalf("players = %d, err %v, want 5", players, err)
	}

	var phases map[string]histView
	if err := json.Unmarshal(top["phases"], &phases); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"inbound", "movement", "snapshot", "send"} {
		h, ok := phases[name]
		if !ok {
			t.Fatalf("phases missing %q", name)
		}
		if h.Count == 0 && name != "send" {
			t.Errorf("phase %q has zero count", name)
		}
	}
	if phases["movement"].Count != 1 {
		t.Errorf("movement count = %d, want 1", phases["movement"].Count)
	}

	var counters map[string]uint64
	if err := json.Unmarshal(top["counters"], &counters); err != nil {
		t.Fatal(err)
	}
	if counters["moves"] != 7 || counters["late_ticks"] != 1 || counters["ticks"] != 1 {
		t.Errorf("counters = %v", counters)
	}
	if counters["send_queue_evictions"] != 3 || counters["state_drops"] != 2 {
		t.Errorf("queue/state drops = %v, want 3/2", counters)
	}
	for _, key := range []string{
		"input_drops", "game_hellos", "scans",
		"scan_cards", "game_acks", "beacon_frames", "codex_frames",
		"send_queue_evictions", "state_drops",
		"info_bytes", "leave_bytes", "hotspot_frames", "hotspot_bytes",
		"reliable_payload_bytes", "scheduler_passes", "scheduler_due",
		"reliable_arena_compactions", "reliable_arena_compacted_bytes",
	} {
		if _, ok := counters[key]; !ok {
			t.Errorf("counters missing %q", key)
		}
	}
	for _, key := range []string{
		"send_syscall_us", "send_batch_us", "read_syscall_us", "read_process_us",
	} {
		if _, ok := top[key]; !ok {
			t.Errorf("dump missing top-level %q", key)
		}
	}

	var runtimeView struct {
		Goroutines int `json:"goroutines"`
	}
	if err := json.Unmarshal(top["runtime"], &runtimeView); err != nil {
		t.Fatal(err)
	}
	if runtimeView.Goroutines <= 0 {
		t.Errorf("runtime goroutines = %d", runtimeView.Goroutines)
	}
}

// TestSubHist covers the interval delta behind the windowed heartbeat.
func TestSubHist(t *testing.T) {
	var a, b Histogram
	b.Observe(20_000)
	a.Observe(20_000)
	a.Observe(60_000)

	h := subHist(a, b)
	if h.Count != 1 || h.Sum != 60_000 || h.Buckets[13] != 1 {
		t.Fatalf("delta = count %d sum %d bucket13 %d, want 1/60000/1", h.Count, h.Sum, h.Buckets[13])
	}
	if h.Max != 75_000 {
		t.Fatalf("delta max = %d, want 75000 (bucket bound)", h.Max)
	}
}

func TestSendDetailHistograms(t *testing.T) {
	r := New(true)
	r.ObserveSendLockWait(120)
	r.ObserveSendLockWait(700)
	r.ObserveSendPack(3000)
	r.ObserveSendSyscall(150)
	r.ObserveSendBatch(900)
	r.ObserveReadSyscall(250)
	r.ObserveReadProcess(450)
	r.BeginTick(time.Now())
	r.EndTick()

	s := r.Latest()
	if s.SendLockWait.Count != 2 || s.SendLockWait.Max != 700 {
		t.Fatalf("lock wait = count %d max %d, want 2/700", s.SendLockWait.Count, s.SendLockWait.Max)
	}
	if s.SendPack.Count != 1 || s.SendPack.Max != 3000 {
		t.Fatalf("pack = count %d max %d, want 1/3000", s.SendPack.Count, s.SendPack.Max)
	}
	if s.SendSyscall.Count != 1 || s.SendSyscall.Max != 150 ||
		s.SendBatch.Max != 900 || s.ReadSyscall.Max != 250 || s.ReadProcess.Max != 450 {
		t.Fatalf("network histograms = %+v %+v %+v %+v",
			s.SendSyscall, s.SendBatch, s.ReadSyscall, s.ReadProcess)
	}
}

func TestDumpJSONNilRecorder(t *testing.T) {
	var r *Recorder
	var buf bytes.Buffer
	if err := r.DumpJSON(&buf); err != nil {
		t.Fatal(err)
	}
	var v map[string]json.RawMessage
	if err := json.Unmarshal(buf.Bytes(), &v); err != nil {
		t.Fatalf("nil dump is not JSON: %v", err)
	}
	if _, ok := v["counters"]; !ok {
		t.Fatal("nil dump missing counters")
	}
}
