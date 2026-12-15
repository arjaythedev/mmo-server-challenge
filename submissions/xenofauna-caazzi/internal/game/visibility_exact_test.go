package game

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"hash"
	"testing"

	"xenofauna/internal/net"
	"xenofauna/internal/obs"
	"xenofauna/internal/sim"
)

type hashTransport struct {
	h     hash.Hash
	calls int
}

func (t *hashTransport) Session(uint32) *net.Session { return nil }
func (t *hashTransport) SendTick(_ *net.Session, rel, unrel []byte) {
	t.calls++
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], uint32(len(rel)))
	t.h.Write(b[:])
	t.h.Write(rel)
	binary.LittleEndian.PutUint32(b[:], uint32(len(unrel)))
	t.h.Write(b[:])
	t.h.Write(unrel)
}
func (t *hashTransport) BeginTick(uint32) {}
func (t *hashTransport) EndTick()         {}
func (t *hashTransport) Run(ctx context.Context) error {
	<-ctx.Done()
	return nil
}

// TestVisibilityExactScenario drives a dense deterministic crowd through
// movement, joins, leaves, slot reuse and multiple viewers and pins the exact
// ordered frame stream (frames and boundaries) with a SHA-256 digest.
func TestVisibilityExactScenario(t *testing.T) {
	const wantHash = "a3f46a7c166c14dfd2fa65d35cc702898c0780c58ae991143ffe12daa566fd1c"

	tr := &hashTransport{h: sha256.New()}
	e := &Engine{
		world:      sim.NewWorld(sim.Config{Seed: 12345}),
		srv:        tr,
		obs:        obs.New(false),
		inputs:     make(chan inputReq, 64),
		exts:       make(chan inputReq, 64),
		viewers:    make(map[uint32]*viewer),
		byPlayer:   make(map[uint32]*viewer),
		cellStart:  make([]uint16, gridCells*phases+1),
		cellCursor: make([]uint16, gridCells*phases),
	}
	e.initSendWorkers()
	e.workers = 1

	var active []uint32
	viewerIDs := make(map[uint32]bool)
	nextSession := uint32(1)

	addViewer := func(id uint32, x, y float32) {
		v := addExtViewer(e, nextSession, id, x, y, false)
		v.sess = &net.Session{}
		nextSession++
		active = append(active, id)
		viewerIDs[id] = true
	}
	addPeer := func(id uint32, x, y float32) {
		if !e.world.Add(id, "p", x, y) {
			t.Fatalf("world.Add(%d) failed", id)
		}
		active = append(active, id)
	}

	removeActive := func(id uint32) {
		for i, a := range active {
			if a == id {
				active = append(active[:i], active[i+1:]...)
				return
			}
		}
	}
	leaveViewer := func(id uint32) {
		e.Left(id)
		e.drainLefts()
		removeActive(id)
		delete(viewerIDs, id)
	}
	removePeers := func(n int) {
		for i := 0; i < len(active) && n > 0; i++ {
			id := active[i]
			if viewerIDs[id] {
				continue
			}
			if i < len(active)-1 {
				active = append(active[:i], active[i+1:]...)
			} else {
				active = active[:i]
			}
			i--
			e.world.Leave(id)
			n--
		}
	}

	// 150 players on a 15x10 grid around (1000,1000); eight spread viewers.
	for i := 0; i < 150; i++ {
		id := uint32(2*i + 1)
		x := float32(1000 + (i%15-7)*16)
		y := float32(1000 + (i/15-4)*16)
		if i%19 == 0 {
			addViewer(id, x, y)
		} else {
			addPeer(id, x, y)
		}
	}
	// Ensure there are always multiple viewers even after scheduled leaves.
	addViewer(301, 1040, 1000)

	dirs := [8][2]float32{
		{1, 0}, {-1, 0}, {0, 1}, {0, -1},
		{1, 1}, {1, -1}, {-1, 1}, {-1, -1},
	}

	nextPeerID := uint32(1001)
	newPeers := func(n int) {
		for i := 0; i < n; i++ {
			x := float32(1000 + ((int(nextPeerID)/2+i)%9-4)*18)
			y := float32(1000 + ((int(nextPeerID)/2+i)/9%7-3)*18)
			addPeer(nextPeerID, x, y)
			nextPeerID += 2
		}
	}
	nextNewViewer := uint32(1201)
	newViewer := func(x, y float32) {
		id := nextNewViewer
		nextNewViewer += 2
		addViewer(id, x, y)
	}

	var viewerOrder []uint32
	for id := range viewerIDs {
		viewerOrder = append(viewerOrder, id)
	}
	// Deterministic viewer list without relying on map order.
	viewerOrder = viewerOrder[:0]
	for _, id := range active {
		if viewerIDs[id] {
			viewerOrder = append(viewerOrder, id)
		}
	}
	removeViewer := func(idx int) {
		if idx >= len(viewerOrder) {
			idx = len(viewerOrder) - 1
		}
		id := viewerOrder[idx]
		leaveViewer(id)
		viewerOrder = append(viewerOrder[:idx], viewerOrder[idx+1:]...)
	}

	for tick := uint32(0); tick < 72; tick++ {
		t := int(tick)
		switch t {
		case 5:
			removePeers(12)
		case 6:
			newPeers(12)
		case 14:
			removeViewer(3)
			removePeers(10)
		case 15:
			newViewer(1025, 1000)
			viewerOrder = append(viewerOrder, nextNewViewer-2)
			newPeers(8)
		case 25:
			removePeers(14)
		case 26:
			newPeers(14)
		case 34:
			removeViewer(1)
			removePeers(9)
		case 35:
			newViewer(985, 1015)
			viewerOrder = append(viewerOrder, nextNewViewer-2)
			newPeers(9)
		case 48:
			removeViewer(0)
			removePeers(11)
		case 49:
			newViewer(1010, 980)
			viewerOrder = append(viewerOrder, nextNewViewer-2)
			newPeers(11)
		}

		for _, id := range active {
			step := (t + int(id)*5) & 31
			sign := float32(1)
			if step >= 16 {
				sign = -1
			}
			d := dirs[int(id)%8]
			e.world.Move(id, tick+1, d[0]*sign, d[1]*sign)
		}
		e.buildSnapshot()
		e.sendAll(tick, false, 1000, 1000, false, 0)
	}

	got := hex.EncodeToString(tr.h.Sum(nil))
	if wantHash == "" {
		t.Fatalf("scenario hash = %s (calls=%d)", got, tr.calls)
	}
	if got != wantHash {
		t.Fatalf("frame stream hash = %s, want %s (calls=%d)", got, wantHash, tr.calls)
	}
}
