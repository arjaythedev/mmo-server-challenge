package game

import "testing"

// benchSpeciesEngine builds a deterministic crowd around the hotspot, so the
// always-on species step is measured at benchmark density instead of at spawn.
func benchSpeciesEngine(tb testing.TB, players int) *Engine {
	tb.Helper()
	e, _ := newExtEngine(tb, 42)
	for i := 0; i < players; i++ {
		x := float32(4700 + (i%100)*6)
		y := float32(4700 + (i/100)*6)
		addExtViewer(e, uint32(i+1), uint32(2*i+1), x, y, false)
	}
	e.initSpecies()
	e.buildSnapshot()
	return e
}

func benchmarkStepSpecies(b *testing.B, players int) {
	e := benchSpeciesEngine(b, players)
	for i := range e.creatures {
		e.creatures[i].x = 5000
		e.creatures[i].y = 5000
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		e.tickNow.Store(uint32(i))
		e.stepSpecies(uint32(i), 5000, 5000)
	}
}

func BenchmarkStepSpecies2k(b *testing.B)  { benchmarkStepSpecies(b, 2000) }
func BenchmarkStepSpecies13k(b *testing.B) { benchmarkStepSpecies(b, 13000) }
