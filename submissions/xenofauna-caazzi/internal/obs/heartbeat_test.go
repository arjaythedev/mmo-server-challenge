package obs

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"
)

func TestRunHeartbeat(t *testing.T) {
	r := New(true)
	r.SetGauge(GaugePlayers, 4)
	r.BeginTick(time.Now())
	r.EndTick()

	var buf bytes.Buffer
	stop := RunHeartbeat(r, 5*time.Millisecond, &buf)
	time.Sleep(30 * time.Millisecond)
	stop()

	lines := bytes.Split(bytes.TrimSpace(buf.Bytes()), []byte{'\n'})
	if len(lines) == 0 {
		t.Fatal("heartbeat wrote no lines")
	}
	seen := 0
	for _, line := range lines {
		if len(line) == 0 {
			continue
		}
		var v map[string]any
		if err := json.Unmarshal(line, &v); err != nil {
			t.Fatalf("heartbeat line is not JSON: %v (%q)", err, line)
		}
		if _, ok := v["players"]; !ok {
			t.Fatalf("heartbeat line missing players: %q", line)
		}
		for _, key := range []string{
			"ticks_total", "tick_rate_hz", "phases", "gc_cycles", "gc_pause_max_us",
			"gomaxprocs", "send_lock_wait_us", "send_pack_us",
			"schedule_us", "schedule_wait_us", "queue_age_us",
			"catchup_total", "resync_total", "send_queue_high_water",
			"queue_evictions", "state_drops",
			"reliable_resends", "interval_p95_us", "lateness_us", "slow_total",
			"start_lag_us", "process_cpu_seconds",
			"total_alloc_bytes", "gc_pause_total_us",
		} {
			if _, ok := v[key]; !ok {
				t.Fatalf("heartbeat line missing %q: %q", key, line)
			}
		}
		// Every line after the first reports the interval since the last one.
		if seen > 0 {
			win, ok := v["window"].(map[string]any)
			if !ok {
				t.Fatalf("heartbeat line %d missing window: %q", seen, line)
			}
			for _, key := range []string{
				"seconds", "ticks", "rate_hz", "tick_us", "phases", "interval_us",
				"lateness_us", "start_lag_us", "schedule_us", "schedule_wait_us",
				"queue_age_us", "queue_high_water", "catchup", "resyncs", "slow",
				"queue_evictions", "state_drops",
				"gc_cycles", "cpu_cores", "would_block",
				"alloc_bytes", "gc_pause_total_us",
			} {
				if _, ok := win[key]; !ok {
					t.Fatalf("heartbeat window missing %q: %q", key, line)
				}
			}
		}
		seen++
	}
	if seen == 0 {
		t.Fatal("no non-empty heartbeat lines")
	}
}

func TestRunHeartbeatStopIdempotent(t *testing.T) {
	r := New(true)
	var buf bytes.Buffer
	stop := RunHeartbeat(r, 5*time.Millisecond, &buf)
	time.Sleep(15 * time.Millisecond)
	stop()
	stop()
}

func TestRunHeartbeatDisabled(t *testing.T) {
	var buf bytes.Buffer
	stop := RunHeartbeat(New(false), 5*time.Millisecond, &buf)
	stop()
	if buf.Len() != 0 {
		t.Fatalf("disabled heartbeat wrote %q", buf.String())
	}
	stop = RunHeartbeat(nil, 5*time.Millisecond, &buf)
	stop()
	stop = RunHeartbeat(New(true), 0, &buf)
	stop()
	if buf.Len() != 0 {
		t.Fatalf("no-op heartbeat wrote %q", buf.String())
	}
}

// TestHeartbeatStateDropsWindow checks that state_drops is reported next to
// queue_evictions both cumulatively and as the delta since the previous sample.
func TestHeartbeatStateDropsWindow(t *testing.T) {
	r := New(true)
	var prev, cur Snapshot
	prev.Counters[CounterQueueEvictions] = 3
	prev.Counters[CounterStateDrops] = 2
	cur.Counters[CounterQueueEvictions] = 5
	cur.Counters[CounterStateDrops] = 7

	line := r.heartbeatLine(cur, &prev, 1)
	var v struct {
		QueueEvictions uint64 `json:"queue_evictions"`
		StateDrops     uint64 `json:"state_drops"`
		Window         struct {
			QueueEvictions uint64 `json:"queue_evictions"`
			StateDrops     uint64 `json:"state_drops"`
		} `json:"window"`
	}
	if err := json.Unmarshal(line, &v); err != nil {
		t.Fatalf("heartbeat line is not JSON: %v", err)
	}
	if v.QueueEvictions != 5 || v.StateDrops != 7 {
		t.Errorf("heartbeat totals = queue %d state %d, want 5/7", v.QueueEvictions, v.StateDrops)
	}
	if v.Window.QueueEvictions != 2 || v.Window.StateDrops != 5 {
		t.Errorf("heartbeat window = queue %d state %d, want 2/5", v.Window.QueueEvictions, v.Window.StateDrops)
	}
}
