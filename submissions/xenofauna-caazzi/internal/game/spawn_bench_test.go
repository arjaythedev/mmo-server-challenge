package game

import (
	"fmt"
	"os"
	"testing"

	"xenofauna/internal/obs"
	"xenofauna/internal/sim"
)

// newSpawnCohortEngine builds a crowd made only of stationary users at their
// spawn positions. It isolates the spawn policy's effect on neighbor density
// and snapshot/fan-out cost; BenchmarkCrowd keeps the full 40/40/20 bot mix.
func newSpawnCohortEngine(players int, seed uint64, tr transport) (*Engine, float32, float32) {
	w := sim.NewWorld(sim.Config{Seed: seed})
	e := &Engine{
		world:    w,
		srv:      tr,
		obs:      obs.New(os.Getenv("XF_OBS") == "1"),
		inputs:   make(chan inputReq, 64),
		exts:     make(chan inputReq, 64),
		viewers:  make(map[uint32]*viewer),
		byPlayer: make(map[uint32]*viewer),
	}
	for i := 0; i < players; i++ {
		id := uint32(2*i + 3)
		x, y := spawnFor(seed, id)
		x, y = crowdPos(x), crowdPos(y)
		if !w.Add(id, "p", x, y) {
			panic(fmt.Sprintf("spawn cohort: world.Add(%d) failed", id))
		}
		v := &viewer{
			session:  uint32(i + 1),
			sess:     tr.Session(uint32(i + 1)),
			playerID: id,
			slot:     i,
		}
		e.viewers[v.session] = v
		e.byPlayer[id] = v
		e.viewerList = append(e.viewerList, v)
	}
	e.initSendWorkers()
	e.workers = 1
	hot := sim.NewHotspotPath(seed)
	return e, float32(hot.X), float32(hot.Y)
}

// BenchmarkSpawnCohort measures snapshot and fan-out cost for a stationary
// user-only crowd at their spawn positions. A wide spawn policy spreads this
// cohort across the map while the old spiral packs it into the center.
func BenchmarkSpawnCohort(b *testing.B) {
	for _, n := range []int{8000, 11000} {
		b.Run(fmt.Sprintf("%dk", n/1000), func(b *testing.B) {
			tr := &crowdTransport{}
			e, hx, hy := newSpawnCohortEngine(n, crowdSeed, tr)
			for i := 0; i < crowdWarmup; i++ {
				crowdTick(e, uint32(i+2), hx, hy)
			}
			tr.reset()
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; b.Loop(); i++ {
				crowdTick(e, uint32(crowdWarmup+i+2), hx, hy)
			}
			b.StopTimer()
			ticks := float64(b.N)
			b.ReportMetric(float64(b.Elapsed().Nanoseconds())/ticks, "ns/tick")
			b.ReportMetric(float64(tr.unrelBytes)/ticks, "unrelB/tick")
			b.ReportMetric(float64(tr.relBytes)/ticks, "relB/tick")
		})
	}
}
