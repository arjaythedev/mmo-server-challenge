package game

import (
	"context"
	"sync"
	"testing"

	"xenofauna/internal/net"
	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
	"xenofauna/internal/sim"
)

type parallelSessionStat struct {
	calls        int
	relBytes     int
	stateRecords int
	stateChunks  int
	tickEnds     int
}

// parallelFrameTransport records frame runs per session. The mutex makes it
// safe for the engine's parallel send workers; the zero Server backs pooled
// FrameRun chunks.
type parallelFrameTransport struct {
	srv      net.Server
	mu       sync.Mutex
	bySess   map[*net.Session]*parallelSessionStat
	badFrame bool
}

func (t *parallelFrameTransport) Session(uint32) *net.Session { return nil }
func (t *parallelFrameTransport) SendTick(_ *net.Session, _, _ []byte) {
	t.mu.Lock()
	t.badFrame = true
	t.mu.Unlock()
}
func (t *parallelFrameTransport) BeginTick(uint32) {}
func (t *parallelFrameTransport) EndTick()         {}
func (t *parallelFrameTransport) Run(ctx context.Context) error {
	<-ctx.Done()
	return nil
}

func (t *parallelFrameTransport) NewFrameRun() *net.FrameRun { return t.srv.NewFrameRun() }

func (t *parallelFrameTransport) SendTickFrames(sess *net.Session, reliable []byte, run *net.FrameRun) {
	st := &parallelSessionStat{}
	st.calls = 1
	st.relBytes = len(reliable)
	run.EachChunk(func(payload []byte, hasState, _ bool) bool {
		if hasState {
			st.stateChunks++
		}
		_, err := proto.ForEachFrame(payload, func(op uint8, p []byte) bool {
			switch op {
			case proto.SState:
				if len(p) >= 6 {
					st.stateRecords += int(p[4]) | int(p[5])<<8
				}
			case proto.STickEnd:
				st.tickEnds++
			}
			return true
		})
		if err != nil {
			t.mu.Lock()
			t.badFrame = true
			t.mu.Unlock()
		}
		return true
	})
	run.Reset()
	t.mu.Lock()
	if t.bySess == nil {
		t.bySess = make(map[*net.Session]*parallelSessionStat)
	}
	t.bySess[sess] = st
	t.mu.Unlock()
}

// TestSendAllParallel exercises the sharded send phase with more viewers than
// workers. The race detector is the real assertion: viewers must not share
// scratch or FrameRun chunks, and every viewer must still be built exactly
// once and delivered through the frame transport.
func TestSendAllParallel(t *testing.T) {
	w := sim.NewWorld(sim.Config{Seed: 7})
	ft := &parallelFrameTransport{}
	e := &Engine{
		world:    w,
		srv:      ft,
		obs:      obs.New(false),
		viewers:  make(map[uint32]*viewer),
		byPlayer: make(map[uint32]*viewer),
		workers:  4,
		shards:   make([][]*viewer, 4),
		scratch:  make([]*viewScratch, 4),
	}
	for i := range e.scratch {
		e.scratch[i] = &viewScratch{}
	}
	sessions := make([]*net.Session, 17)
	for i := 1; i <= 16; i++ {
		id := uint32(2*i + 1)
		if !w.Add(id, "p", float32(900+i*5), 1000) {
			t.Fatalf("add player %d", id)
		}
		sess := &net.Session{}
		sessions[i] = sess
		v := &viewer{
			session:     uint32(i),
			sess:        sess,
			playerID:    id,
			game:        true,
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
		if visLen(v) == 0 {
			t.Fatalf("viewer %d saw no neighbours", i)
		}
	}
	for i, sc := range e.scratch {
		if sc.run == nil {
			t.Fatalf("worker %d has no FrameRun", i)
		}
		if len(sc.unrelBuf) != 0 {
			t.Fatalf("worker %d used raw unrelBuf in frame mode (%d bytes)", i, len(sc.unrelBuf))
		}
	}
	ft.mu.Lock()
	defer ft.mu.Unlock()
	if ft.badFrame {
		t.Fatal("raw SendTick or malformed frame hit the frame transport")
	}
	for i := 1; i <= 16; i++ {
		st := ft.bySess[sessions[i]]
		if st == nil {
			t.Fatalf("viewer %d had no SendTickFrames call", i)
		}
		if st.calls != 1 || st.relBytes == 0 {
			t.Fatalf("viewer %d calls=%d relBytes=%d", i, st.calls, st.relBytes)
		}
		if st.stateChunks == 0 || st.stateRecords == 0 || st.tickEnds != 1 {
			t.Fatalf("viewer %d stateChunks=%d stateRecords=%d tickEnds=%d",
				i, st.stateChunks, st.stateRecords, st.tickEnds)
		}
	}
}
