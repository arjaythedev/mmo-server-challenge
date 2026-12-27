package obs

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHandlerMetrics(t *testing.T) {
	r := New(true)
	r.SetGauge(GaugePlayers, 3)
	r.Add(CounterBytesIn, 42)
	r.BeginTick(time.Now())
	r.Mark(PhaseMovement)
	r.EndTick()

	srv := httptest.NewServer(r.Handler())
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/metrics")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/metrics status = %d", resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	text := string(body)
	for _, key := range []string{
		"xenofauna_enabled",
		"xenofauna_uptime_seconds",
		"xenofauna_players",
		"xenofauna_sessions",
		"xenofauna_goroutines",
		"xenofauna_heap_alloc_bytes",
		"xenofauna_heap_inuse_bytes",
		"xenofauna_total_alloc_bytes",
		"xenofauna_gc_cycles_total",
		"xenofauna_gc_pause_last_microseconds",
		"xenofauna_gc_pause_total_microseconds",
		"xenofauna_process_cpu_seconds",
		"xenofauna_bytes_in_total",
		"xenofauna_ticks_total",
		"xenofauna_reliable_backlog_bytes",
		"xenofauna_input_queue_high_water",
		"xenofauna_game_sessions",
		"xenofauna_tick_p50_microseconds",
		"xenofauna_tick_p95_microseconds",
		"xenofauna_tick_p99_microseconds",
		"xenofauna_tick_max_microseconds",
		"xenofauna_interval_p99_microseconds",
		"xenofauna_lateness_p99_microseconds",
		"xenofauna_phase_inbound_p50_microseconds",
		"xenofauna_phase_movement_p95_microseconds",
		"xenofauna_phase_send_p99_microseconds",
		"xenofauna_phase_inbound_max_microseconds",
	} {
		if !strings.Contains(text, key) {
			t.Errorf("/metrics missing %q", key)
		}
	}
	if !strings.Contains(text, "xenofauna_players 3") {
		t.Errorf("/metrics does not show players 3:\n%s", text)
	}
	if !strings.Contains(text, "xenofauna_bytes_in_total 42") {
		t.Errorf("/metrics does not show bytes_in 42:\n%s", text)
	}
}

func TestHandlerPprofIndex(t *testing.T) {
	r := New(true)
	srv := httptest.NewServer(r.Handler())
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/debug/pprof/")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/debug/pprof/ status = %d", resp.StatusCode)
	}
}
