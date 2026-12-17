package obs

import (
	"bufio"
	"fmt"
	"net/http"
	"net/http/pprof"
	"time"
)

// Handler returns a private mux with GET /metrics and the pprof endpoints.
// It never touches http.DefaultServeMux.
func (r *Recorder) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/metrics", func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		bw := bufio.NewWriter(w)
		r.writeMetrics(bw)
		_ = bw.Flush()
	})

	mux.HandleFunc("/debug/pprof/", pprof.Index)
	mux.HandleFunc("/debug/pprof/cmdline", pprof.Cmdline)
	mux.HandleFunc("/debug/pprof/profile", pprof.Profile)
	mux.HandleFunc("/debug/pprof/symbol", pprof.Symbol)
	mux.HandleFunc("/debug/pprof/trace", pprof.Trace)
	return mux
}

// Serve runs the Handler on addr. An empty addr, a nil recorder or a disabled
// recorder returns nil without binding. ReadHeaderTimeout is 5 seconds; there
// is no write timeout because CPU profiles need it.
func (r *Recorder) Serve(addr string) error {
	if r == nil || !r.enabled || addr == "" {
		return nil
	}
	srv := &http.Server{
		Addr:              addr,
		Handler:           r.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}
	return srv.ListenAndServe()
}

func (r *Recorder) writeMetrics(w *bufio.Writer) {
	s := r.Latest()

	enabled := 0
	if s.Enabled {
		enabled = 1
	}
	fmt.Fprintf(w, "xenofauna_enabled %d\n", enabled)
	fmt.Fprintf(w, "xenofauna_uptime_seconds %g\n", s.UptimeSeconds)
	fmt.Fprintf(w, "xenofauna_players %d\n", s.Players)
	fmt.Fprintf(w, "xenofauna_sessions %d\n", s.Sessions)
	fmt.Fprintf(w, "xenofauna_goroutines %d\n", s.Goroutines)
	fmt.Fprintf(w, "xenofauna_heap_alloc_bytes %d\n", s.HeapAlloc)
	fmt.Fprintf(w, "xenofauna_heap_inuse_bytes %d\n", s.HeapInuse)
	fmt.Fprintf(w, "xenofauna_heap_sys_bytes %d\n", s.HeapSys)
	fmt.Fprintf(w, "xenofauna_total_alloc_bytes %d\n", s.TotalAlloc)
	fmt.Fprintf(w, "xenofauna_gc_cycles_total %d\n", s.GCCycles)
	fmt.Fprintf(w, "xenofauna_gc_pause_last_microseconds %d\n", s.GCPauseLastMicros)
	fmt.Fprintf(w, "xenofauna_gc_pause_total_microseconds %d\n", s.GCPauseTotalMicros)
	fmt.Fprintf(w, "xenofauna_process_cpu_seconds %g\n", s.ProcessCPUSeconds)

	for i := 0; i < int(NumCounters); i++ {
		fmt.Fprintf(w, "xenofauna_%s_total %d\n", counterNames[i], s.Counters[i])
	}
	for i := 0; i < int(NumGauges); i++ {
		fmt.Fprintf(w, "xenofauna_%s %d\n", gaugeNames[i], s.Gauges[i])
	}

	fmt.Fprintf(w, "xenofauna_tick_count_total %d\n", s.Tick.Count)
	fmt.Fprintf(w, "xenofauna_tick_p50_microseconds %d\n", s.Tick.Percentile(0.50))
	fmt.Fprintf(w, "xenofauna_tick_p95_microseconds %d\n", s.Tick.Percentile(0.95))
	fmt.Fprintf(w, "xenofauna_tick_p99_microseconds %d\n", s.Tick.Percentile(0.99))
	fmt.Fprintf(w, "xenofauna_tick_max_microseconds %d\n", s.Tick.Max)
	fmt.Fprintf(w, "xenofauna_interval_p99_microseconds %d\n", s.Interval.Percentile(0.99))
	fmt.Fprintf(w, "xenofauna_lateness_p99_microseconds %d\n", s.Lateness.Percentile(0.99))

	for i := 0; i < int(NumPhases); i++ {
		h := s.Phases[i]
		fmt.Fprintf(w, "xenofauna_phase_%s_p50_microseconds %d\n", phaseNames[i], h.Percentile(0.50))
		fmt.Fprintf(w, "xenofauna_phase_%s_p95_microseconds %d\n", phaseNames[i], h.Percentile(0.95))
		fmt.Fprintf(w, "xenofauna_phase_%s_p99_microseconds %d\n", phaseNames[i], h.Percentile(0.99))
		fmt.Fprintf(w, "xenofauna_phase_%s_max_microseconds %d\n", phaseNames[i], h.Max)
	}
}
