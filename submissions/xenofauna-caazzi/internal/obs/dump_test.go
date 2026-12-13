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
	for _, key := range []string{"players", "sessions", "tick_us", "phases", "counters", "runtime"} {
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
	for _, key := range []string{
		"input_drops", "game_hellos", "scans",
		"scan_cards", "game_acks", "beacon_frames", "codex_frames",
	} {
		if _, ok := counters[key]; !ok {
			t.Errorf("counters missing %q", key)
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
