package game

// BenchmarkBuildSnapshot isolates the per-tick snapshot build (spatial sort,
// cursor bookkeeping and frame encoding) from fan-out and sockets. It exists so
// far-snapshot layout changes can be paired A/B in both base and candidate
// trees with the same inputs.
//
// Run with production telemetry on:
//
//	GOMAXPROCS=2 XF_OBS=1 go test ./internal/game -run '^$' \
//		-bench '^BenchmarkBuildSnapshot$' -benchtime=1s -count=1

import "testing"

func BenchmarkBuildSnapshot(b *testing.B) {
	cases := []struct {
		name    string
		players int
	}{
		{"8k", 8000},
		{"10k5", 10500},
		{"11k", 11000},
	}
	for _, tc := range cases {
		b.Run(tc.name, func(b *testing.B) {
			tr := &crowdTransport{}
			e, _, _ := newCrowdEngine(crowdConfig{players: tc.players, mode: crowdBot, seed: crowdSeed}, tr)
			for i := 0; i < crowdWarmup; i++ {
				e.buildSnapshot()
			}
			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				e.buildSnapshot()
			}
			b.StopTimer()
			b.ReportMetric(float64(b.Elapsed().Nanoseconds())/float64(b.N), "ns/tick")
		})
	}
}
