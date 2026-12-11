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
		seen++
		var v map[string]any
		if err := json.Unmarshal(line, &v); err != nil {
			t.Fatalf("heartbeat line is not JSON: %v (%q)", err, line)
		}
		if _, ok := v["players"]; !ok {
			t.Fatalf("heartbeat line missing players: %q", line)
		}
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
