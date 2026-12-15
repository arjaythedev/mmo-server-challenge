package obs

import (
	"bytes"
	"encoding/json"
	"runtime"
	"testing"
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

func TestHeartbeatWindowAllocationDeltas(t *testing.T) {
	r := New(true)
	var prev, cur Snapshot
	prev.TotalAlloc = 1_000
	cur.TotalAlloc = 3_500
	prev.GCPauseTotalMicros = 100
	cur.GCPauseTotalMicros = 275

	var v struct {
		TotalAllocBytes uint64 `json:"total_alloc_bytes"`
		GCPauseTotalUS  uint64 `json:"gc_pause_total_us"`
		Window          struct {
			AllocBytes     uint64 `json:"alloc_bytes"`
			GCPauseTotalUS uint64 `json:"gc_pause_total_us"`
		} `json:"window"`
	}
	if err := json.Unmarshal(r.heartbeatLine(cur, &prev, 1), &v); err != nil {
		t.Fatalf("heartbeat line is not JSON: %v", err)
	}
	if v.TotalAllocBytes != 3_500 || v.GCPauseTotalUS != 275 {
		t.Errorf("heartbeat totals = alloc %d pause %d, want 3500/275",
			v.TotalAllocBytes, v.GCPauseTotalUS)
	}
	if v.Window.AllocBytes != 2_500 || v.Window.GCPauseTotalUS != 175 {
		t.Errorf("heartbeat window = alloc %d pause %d, want 2500/175",
			v.Window.AllocBytes, v.Window.GCPauseTotalUS)
	}

	// A regressed counter must saturate at zero rather than underflow.
	if err := json.Unmarshal(r.heartbeatLine(prev, &cur, 1), &v); err != nil {
		t.Fatalf("heartbeat line is not JSON: %v", err)
	}
	if v.Window.AllocBytes != 0 || v.Window.GCPauseTotalUS != 0 {
		t.Errorf("regressed heartbeat window = alloc %d pause %d, want 0/0",
			v.Window.AllocBytes, v.Window.GCPauseTotalUS)
	}
}
