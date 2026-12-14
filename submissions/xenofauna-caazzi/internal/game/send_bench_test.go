package game

import (
	"context"
	"math"
	"sync/atomic"
	"testing"

	"xenofauna/internal/net"
	"xenofauna/internal/obs"
	"xenofauna/internal/sim"
)

// discardTransport accepts every frame run without copying, so the benchmark
// measures the engine's encoding and fan-out work rather than the test harness.
type discardTransport struct {
	reliableBytes   atomic.Int64
	unreliableBytes atomic.Int64
}

func (d *discardTransport) Session(uint32) *net.Session { return nil }
func (d *discardTransport) SendReliableTo(_ *net.Session, frames []byte) {
	d.reliableBytes.Add(int64(len(frames)))
}
func (d *discardTransport) SendUnreliableTo(_ *net.Session, frames []byte) {
	d.unreliableBytes.Add(int64(len(frames)))
}
func (d *discardTransport) BeginTick(uint32) {}
func (d *discardTransport) EndTick()         {}
func (d *discardTransport) Run(ctx context.Context) error {
	<-ctx.Done()
	return nil
}

// benchEngine builds n players on a golden-angle disc near the world centre.
// The density approximates a settled hotspot crowd, which is the expensive
// case for the AOI fan-out.
func benchEngine(n int) (*Engine, *discardTransport) {
	ft := &discardTransport{}
	e := &Engine{
		world:      sim.NewWorld(sim.Config{Seed: 42}),
		srv:        ft,
		obs:        obs.New(false),
		inputs:     make(chan inputReq, 64),
		exts:       make(chan inputReq, 64),
		viewers:    make(map[uint32]*viewer),
		byPlayer:   make(map[uint32]*viewer),
		cellStart:  make([]uint16, gridCells*phases+1),
		cellCursor: make([]uint16, gridCells*phases),
	}
	const golden = 2.399963229728653
	for i := 0; i < n; i++ {
		r := 500 * math.Sqrt((float64(i)+0.5)/float64(n))
		a := float64(i) * golden
		x := float32(5000 + r*math.Cos(a))
		y := float32(5000 + r*math.Sin(a))
		id := uint32(2*i + 3)
		if !e.world.Add(id, "p", x, y) {
			panic("benchEngine: world.Add failed")
		}
		v := &viewer{
			session:  uint32(i + 1),
			playerID: id,
			slot:     i,
		}
		e.viewers[v.session] = v
		e.byPlayer[id] = v
		e.viewerList = append(e.viewerList, v)
	}
	e.initSendWorkers()
	return e, ft
}

func BenchmarkSendAll2k(b *testing.B) {
	e, ft := benchEngine(2000)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		tick := uint32(i + 2)
		e.buildSnapshot()
		e.sendAll(tick, false, 5000, 5000, false, 0)
	}
	b.StopTimer()
	b.ReportMetric(float64(ft.unreliableBytes.Load())/float64(b.N), "unrel-B/tick")
	b.ReportMetric(float64(ft.reliableBytes.Load())/float64(b.N), "rel-B/tick")
}

func BenchmarkSendAll8k(b *testing.B) {
	e, ft := benchEngine(8000)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		tick := uint32(i + 2)
		e.buildSnapshot()
		e.sendAll(tick, false, 5000, 5000, false, 0)
	}
	b.StopTimer()
	b.ReportMetric(float64(ft.unreliableBytes.Load())/float64(b.N), "unrel-B/tick")
	b.ReportMetric(float64(ft.reliableBytes.Load())/float64(b.N), "rel-B/tick")
}
