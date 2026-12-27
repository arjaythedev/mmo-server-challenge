package obs

import (
	"bytes"
	"encoding/json"
	"io"
	"strconv"
	"testing"
	"time"
)

func decodeTelemetryLines(t *testing.T, data []byte) [][]any {
	t.Helper()
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		t.Fatal("no telemetry lines written")
	}
	rawLines := bytes.Split(trimmed, []byte{'\n'})
	lines := make([][]any, 0, len(rawLines))
	for i, raw := range rawLines {
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		var row []any
		if err := dec.Decode(&row); err != nil {
			t.Fatalf("line %d is not a JSON array: %v (%q)", i+1, err, raw)
		}
		var extra any
		if err := dec.Decode(&extra); err != io.EOF {
			t.Fatalf("line %d has trailing JSON: %q", i+1, raw)
		}
		lines = append(lines, row)
	}
	return lines
}

func telemetryInt(t *testing.T, row []any, idx int) int64 {
	t.Helper()
	if idx >= len(row) {
		t.Fatalf("row of len %d missing index %d", len(row), idx)
	}
	n, ok := row[idx].(json.Number)
	if !ok {
		t.Fatalf("row index %d is %T, want JSON number", idx, row[idx])
	}
	v, err := n.Int64()
	if err != nil {
		t.Fatalf("row index %d = %v is not an integer", idx, n)
	}
	return v
}

func telemetryFloat(t *testing.T, row []any, idx int) float64 {
	t.Helper()
	n, ok := row[idx].(json.Number)
	if !ok {
		t.Fatalf("row index %d is %T, want JSON number", idx, row[idx])
	}
	v, err := strconv.ParseFloat(string(n), 64)
	if err != nil {
		t.Fatalf("row index %d = %v is not numeric", idx, n)
	}
	return v
}

func telemetryKind(t *testing.T, row []any) string {
	t.Helper()
	if len(row) < 3 {
		t.Fatalf("row too short: %v", row)
	}
	if telemetryInt(t, row, 0) != 1 {
		t.Fatalf("schema version = %v, want 1", row[0])
	}
	kind, ok := row[1].(string)
	if !ok {
		t.Fatalf("record kind is %T, want string", row[1])
	}
	return kind
}

func TestRunHeartbeatShapesAndDetail(t *testing.T) {
	r := New(true)
	r.SetGauge(GaugePlayers, 4)
	r.SetGauge(GaugeSessions, 1)

	var buf bytes.Buffer
	stop := runHeartbeat(r, 10*time.Millisecond, &buf, heartbeatConfig{
		softBudget: defaultSoftBudget,
		hardBudget: defaultHardBudget,
		jumpStep:   20 * time.Millisecond,
		anchor:     time.Hour,
	})
	time.Sleep(5 * time.Millisecond)

	r.Add(CounterInfoBytes, 120)
	r.Add(CounterHotspotFrames, 1)
	// A candidate tick inside the first window: total duration > 50 ms.
	r.BeginTick(time.Now().Add(-60 * time.Millisecond))
	r.Mark(PhaseMovement)
	r.Mark(PhaseSnapshot)
	r.EndTick()

	time.Sleep(40 * time.Millisecond)
	stop()

	lines := decodeTelemetryLines(t, buf.Bytes())
	if len(lines) < 4 {
		t.Fatalf("got %d telemetry lines, want at least 4", len(lines))
	}

	// Metadata is first and has 6 fields plus one bound per histogram edge.
	meta := lines[0]
	if kind := telemetryKind(t, meta); kind != "m" {
		t.Fatalf("first record kind = %q, want m", kind)
	}
	if want := 6 + len(bounds); len(meta) != want {
		t.Fatalf("m length = %d, want %d (6 + %d bounds)", len(meta), want, len(bounds))
	}
	if telemetryInt(t, meta, 2) != 1 {
		t.Fatalf("m seq = %d, want 1", telemetryInt(t, meta, 2))
	}
	if got := telemetryInt(t, meta, 4); got != 10 {
		t.Fatalf("m heartbeat_ms = %d, want 10", got)
	}
	if telemetryInt(t, meta, 5) <= 0 {
		t.Fatalf("m gomaxprocs = %d", telemetryInt(t, meta, 5))
	}
	for i, want := range bounds {
		if got := telemetryInt(t, meta, 6+i); uint64(got) != want {
			t.Fatalf("m bound %d = %d, want %d", i, got, want)
		}
	}

	// Sequence numbers are contiguous from 1.
	for i, row := range lines {
		if got := telemetryInt(t, row, 2); got != int64(i+1) {
			t.Fatalf("line %d seq = %d, want %d", i, got, i+1)
		}
	}

	var sawWindow, sawDetail, sawSlow bool
	for i, row := range lines {
		switch kind := telemetryKind(t, row); kind {
		case "w":
			if len(row) != 106 {
				t.Fatalf("w length = %d, want 106", len(row))
			}
			if telemetryInt(t, row, 6) != 4 || telemetryInt(t, row, 7) != 1 {
				t.Fatalf("w players/sessions = %v/%v, want 4/1", row[6], row[7])
			}
			sawWindow = true
			if telemetryInt(t, row, 9) > 0 { // slow delta
				if i+1 >= len(lines) {
					t.Fatal("abnormal w has no following d record")
				}
				d := lines[i+1]
				if telemetryKind(t, d) != "d" {
					t.Fatalf("record after abnormal w kind = %v, want d", d[1])
				}
				if len(d) != 27 {
					t.Fatalf("d length = %d, want 27", len(d))
				}
				if got := telemetryInt(t, d, 5); got != telemetryInt(t, row, 2) {
					t.Fatalf("d window_seq = %d, want w seq %d", got, telemetryInt(t, row, 2))
				}
				nonempty := 0
				for h := 0; h < 21; h++ {
					hist, ok := d[6+h].([]any)
					if !ok {
						t.Fatalf("d hist %d is %T, want array", h, d[6+h])
					}
					if len(hist)%2 != 0 {
						t.Fatalf("d hist %d has odd pair length %d", h, len(hist))
					}
					if len(hist) > 0 {
						nonempty++
					}
				}
				if nonempty == 0 {
					t.Fatal("d carries no sparse histogram data")
				}
				sawDetail = true
			}
			if telemetryInt(t, row, 53) < 0 || telemetryInt(t, row, 55) < 0 {
				t.Fatal("negative new window counter delta")
			}
		case "s":
			if len(row) != 22 {
				t.Fatalf("s length = %d, want 22", len(row))
			}
			if telemetryInt(t, row, 5) != telemetryInt(t, row, 4)%1200 {
				t.Fatalf("s period_tick = %d, want tick %% 1200", telemetryInt(t, row, 5))
			}
			if telemetryInt(t, row, 7) <= 50_000 {
				t.Fatalf("s total_us = %d, want > 50000", telemetryInt(t, row, 7))
			}
			sawSlow = true
		}
	}
	if !sawWindow || !sawDetail || !sawSlow {
		t.Fatalf("records seen w=%v d=%v s=%v, want all true", sawWindow, sawDetail, sawSlow)
	}
}

func TestRunHeartbeatAnchorAndJump(t *testing.T) {
	r := New(true)
	r.SetGauge(GaugePlayers, 7)

	var buf bytes.Buffer
	stop := runHeartbeat(r, 10*time.Millisecond, &buf, heartbeatConfig{
		softBudget: defaultSoftBudget,
		hardBudget: defaultHardBudget,
		jumpStep:   12 * time.Millisecond,
		anchor:     25 * time.Millisecond,
	})
	time.Sleep(3 * time.Millisecond)
	r.MarkHotspotJump(0, 1200, 1, 2) // initial period is ignored
	r.MarkHotspotJump(1, 1200, 123.44, 456.78)
	time.Sleep(110 * time.Millisecond)
	stop()

	lines := decodeTelemetryLines(t, buf.Bytes())
	var metas, jumps, reports, anchors int
	var jumpSeq, reportSeq uint64
	for i, row := range lines {
		if got := telemetryInt(t, row, 2); got != int64(i+1) {
			t.Fatalf("line %d seq = %d, want %d", i, got, i+1)
		}
		switch telemetryKind(t, row) {
		case "m":
			metas++
			if i != 0 {
				t.Fatalf("m record not first: line %d", i)
			}
		case "j":
			jumps++
			if len(row) != 9 {
				t.Fatalf("j length = %d, want 9", len(row))
			}
			if telemetryInt(t, row, 4) != 1 || telemetryInt(t, row, 5) != 1200 {
				t.Fatalf("j period/tick = %v/%v, want 1/1200", row[4], row[5])
			}
			if telemetryFloat(t, row, 6) != 123.4 || telemetryFloat(t, row, 7) != 456.8 {
				t.Fatalf("j hotspot = %v/%v, want 123.4/456.8", row[6], row[7])
			}
			if telemetryInt(t, row, 8) != 7 {
				t.Fatalf("j players = %d, want 7", telemetryInt(t, row, 8))
			}
			jumpSeq = uint64(telemetryInt(t, row, 2))
		case "J":
			reports++
			if len(row) != 11 {
				t.Fatalf("J length = %d, want 11", len(row))
			}
			if telemetryInt(t, row, 4) != 1 || telemetryInt(t, row, 5) != 1200 {
				t.Fatalf("J period/tick = %v/%v, want 1/1200", row[4], row[5])
			}
			for b := 0; b < 3; b++ {
				body, ok := row[8+b].([]any)
				if !ok {
					t.Fatalf("J body %d is %T, want array", b, row[8+b])
				}
				if len(body) != 103 {
					t.Fatalf("J body %d length = %d, want 103", b, len(body))
				}
				if telemetryInt(t, body, 1) < 0 || telemetryInt(t, body, 2) <= 0 {
					t.Fatalf("J body %d tick/window_ms = %v/%v", b, body[1], body[2])
				}
			}
			reportSeq = uint64(telemetryInt(t, row, 2))
		case "a":
			anchors++
			if len(row) != 25 {
				t.Fatalf("a length = %d, want 25", len(row))
			}
			if telemetryInt(t, row, 4) != telemetryInt(t, row, 5) {
				t.Fatalf("a tick/ticks = %v/%v", row[4], row[5])
			}
		}
	}
	if metas != 1 || jumps != 1 || reports != 1 || anchors == 0 {
		t.Fatalf("counts m=%d j=%d J=%d a=%d, want 1/1/1/>0", metas, jumps, reports, anchors)
	}
	if jumpSeq == 0 || reportSeq <= jumpSeq {
		t.Fatalf("j seq %d, J seq %d, want J after j", jumpSeq, reportSeq)
	}
}

type lineChannelWriter struct {
	ch chan []byte
}

func (w *lineChannelWriter) Write(p []byte) (int, error) {
	cp := make([]byte, len(p))
	copy(cp, p)
	w.ch <- cp
	return len(p), nil
}

func TestRunHeartbeatJumpPromptAndReport(t *testing.T) {
	r := New(true)
	w := &lineChannelWriter{ch: make(chan []byte, 32)}
	stop := runHeartbeat(r, time.Hour, w, heartbeatConfig{
		softBudget: defaultSoftBudget,
		hardBudget: defaultHardBudget,
		jumpStep:   20 * time.Millisecond,
		anchor:     time.Hour,
	})
	defer stop()

	next := func(timeout time.Duration) []any {
		t.Helper()
		select {
		case line := <-w.ch:
			return decodeTelemetryLines(t, line)[0]
		case <-time.After(timeout):
			t.Fatal("timed out waiting for telemetry line")
			return nil
		}
	}

	if meta := next(2 * time.Second); telemetryKind(t, meta) != "m" {
		t.Fatalf("first line kind = %v, want m", meta[1])
	}

	start := time.Now()
	r.MarkHotspotJump(2, 2400, 12.34, 56.78)
	jump := next(2 * time.Second)
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("j marker latency = %v with 1h heartbeat interval, want prompt wakeup", elapsed)
	}
	if kind := telemetryKind(t, jump); kind != "j" {
		t.Fatalf("jump wakeup emitted %q, want j", kind)
	}
	if len(jump) != 9 || telemetryInt(t, jump, 4) != 2 || telemetryInt(t, jump, 5) != 2400 ||
		telemetryFloat(t, jump, 6) != 12.3 || telemetryFloat(t, jump, 7) != 56.8 {
		t.Fatalf("j record = %v", jump)
	}

	report := next(2 * time.Second)
	if kind := telemetryKind(t, report); kind != "J" {
		t.Fatalf("record after j = %q, want J", kind)
	}
	if time.Since(start) < 3*20*time.Millisecond {
		t.Fatalf("J report emitted too early: %v < 3 buckets", time.Since(start))
	}
	if len(report) != 11 || telemetryInt(t, report, 4) != 2 || telemetryInt(t, report, 5) != 2400 {
		t.Fatalf("J record = %v", report)
	}
	for b := 0; b < 3; b++ {
		body, ok := report[8+b].([]any)
		if !ok || len(body) != 103 {
			t.Fatalf("J body %d = %T len %d, want array len 103", b, report[8+b], len(body))
		}
	}
}

func TestRunHeartbeatBudgets(t *testing.T) {
	t.Run("hard", func(t *testing.T) {
		r := New(true)
		var buf bytes.Buffer
		stop := runHeartbeat(r, 2*time.Millisecond, &buf, heartbeatConfig{
			softBudget: 1 << 20,
			hardBudget: 800,
			jumpStep:   time.Second,
			anchor:     time.Hour,
		})
		time.Sleep(30 * time.Millisecond)
		stop()
		if buf.Len() > 800 {
			t.Fatalf("hard budget exceeded: %d bytes > 800", buf.Len())
		}
		lines := decodeTelemetryLines(t, buf.Bytes())
		if len(lines) < 2 {
			t.Fatalf("hard budget test got %d lines, want at least 2", len(lines))
		}
		for i, row := range lines {
			if got := telemetryInt(t, row, 2); got != int64(i+1) {
				t.Fatalf("line %d seq = %d, want %d", i, got, i+1)
			}
		}
	})

	t.Run("soft", func(t *testing.T) {
		r := New(true)
		var buf bytes.Buffer
		stop := runHeartbeat(r, 8*time.Millisecond, &buf, heartbeatConfig{
			softBudget: 1,
			hardBudget: 1 << 20,
			jumpStep:   time.Second,
			anchor:     time.Hour,
		})
		time.Sleep(160 * time.Millisecond)
		stop()
		lines := decodeTelemetryLines(t, buf.Bytes())
		var windows int
		var firstWindow int
		for _, row := range lines {
			if telemetryKind(t, row) == "w" {
				windows++
				if firstWindow == 0 {
					firstWindow = int(telemetryInt(t, row, 5))
				}
			}
		}
		if windows < 2 {
			t.Fatalf("soft budget test got %d w records, want at least 2", windows)
		}
		// Under soft throttling the first w aggregates the skipped intervals,
		// so its window_ms covers at least three 8 ms heartbeat intervals.
		if firstWindow < 16 {
			t.Fatalf("first throttled w window_ms = %d, want >= 16", firstWindow)
		}
		if windows > 25 {
			t.Fatalf("soft budget did not throttle: %d w records in 160 ms", windows)
		}
	})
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

func TestRunHeartbeatStopIdempotentAndImmediate(t *testing.T) {
	r := New(true)
	var buf bytes.Buffer
	stop := RunHeartbeat(r, 5*time.Millisecond, &buf)
	time.Sleep(20 * time.Millisecond)
	stop()
	stop()
	lines := decodeTelemetryLines(t, buf.Bytes())
	if telemetryKind(t, lines[0]) != "m" {
		t.Fatalf("first line kind = %v, want m", lines[0][1])
	}
}

func TestMarkHotspotJumpQueue(t *testing.T) {
	var nilRec *Recorder
	nilRec.MarkHotspotJump(1, 1200, 1, 2)
	New(false).MarkHotspotJump(1, 1200, 1, 2)

	r := New(true)
	r.MarkHotspotJump(0, 1200, 1, 2)
	if _, ok := r.takeJump(); ok {
		t.Fatal("period 0 queued a jump event")
	}
	for p := uint64(1); p <= jumpQueueSize+2; p++ {
		r.MarkHotspotJump(p, uint32(p), 1, 2)
	}
	var got []uint64
	for {
		ev, ok := r.takeJump()
		if !ok {
			break
		}
		got = append(got, ev.period)
	}
	if len(got) != jumpQueueSize {
		t.Fatalf("queued events = %d, want %d", len(got), jumpQueueSize)
	}
	for i := range got {
		want := uint64(i + 3)
		if got[i] != want {
			t.Fatalf("event %d period = %d, want %d (oldest dropped)", i, got[i], want)
		}
	}
}
