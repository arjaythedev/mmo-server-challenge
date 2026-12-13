package game

import (
	"testing"

	"xenofauna/internal/net"
	"xenofauna/internal/obs"
	"xenofauna/internal/sim"
)

// TestSendAllParallel exercises the sharded send phase with more viewers than
// workers. The race detector is the real assertion: viewers must not share
// scratch, and every viewer must still be built exactly once.
func TestSendAllParallel(t *testing.T) {
	w := sim.NewWorld(sim.Config{Seed: 7})
	e := &Engine{
		world:      w,
		srv:        &net.Server{},
		obs:        obs.New(false),
		viewers:    make(map[uint32]*viewer),
		byPlayer:   make(map[uint32]*viewer),
		cellStart:  make([]int32, gridCells+1),
		cellCursor: make([]int32, gridCells),
		workers:    4,
		shards:     make([][]*viewer, 4),
		scratch:    make([]*viewScratch, 4),
	}
	for i := range e.scratch {
		e.scratch[i] = &viewScratch{}
	}
	for i := 1; i <= 16; i++ {
		id := uint32(2*i + 1)
		if !w.Add(id, "p", float32(900+i*5), 1000) {
			t.Fatalf("add player %d", id)
		}
		v := &viewer{
			session:     uint32(i),
			playerID:    id,
			seen:        make(map[uint32]uint32),
			fresh:       true,
			needHotspot: true,
			codexDirty:  true,
			needBeacon:  true,
		}
		e.viewers[v.session] = v
		e.byPlayer[id] = v
		v.slot = len(e.viewerList)
		e.viewerList = append(e.viewerList, v)
	}
	e.buildSnapshot()
	e.sendAll(10, false, 1000, 1000, false, 0)

	for i := 1; i <= 16; i++ {
		v := e.viewers[uint32(i)]
		if v.needHotspot || v.fresh || v.codexDirty || v.needBeacon {
			t.Fatalf("viewer %d not fully built: %+v", i, v)
		}
		if len(v.seen) == 0 {
			t.Fatalf("viewer %d saw no neighbours", i)
		}
	}
	for i, sc := range e.scratch {
		if len(sc.unrelBuf) == 0 {
			t.Fatalf("worker %d produced no frames", i)
		}
	}
}
