package game

import (
	"encoding/binary"
	"testing"

	"xenofauna/internal/net"
	"xenofauna/internal/proto"
)

func infoIDSet(frames []wireFrame) map[uint32]bool {
	ids := make(map[uint32]bool)
	for _, fr := range frames {
		if fr.op == proto.SInfo {
			ids[binary.LittleEndian.Uint32(fr.payload)] = true
		}
	}
	return ids
}

func stateIDSet(frames []wireFrame) map[uint32]bool {
	ids := make(map[uint32]bool)
	for _, fr := range frames {
		if fr.op != proto.SState {
			continue
		}
		n := int(binary.LittleEndian.Uint16(fr.payload[4:]))
		for i := 0; i < n; i++ {
			rec := fr.payload[6+i*proto.StateRecord:]
			ids[binary.LittleEndian.Uint32(rec)] = true
		}
	}
	return ids
}

func leaveIDsAndTick(frames []wireFrame) (uint32, []uint32) {
	var tick uint32
	var ids []uint32
	for _, fr := range frames {
		if fr.op != proto.SLeave {
			continue
		}
		tick = binary.LittleEndian.Uint32(fr.payload)
		n := int(binary.LittleEndian.Uint16(fr.payload[4:]))
		for i := 0; i < n; i++ {
			ids = append(ids, binary.LittleEndian.Uint32(fr.payload[6+4*i:]))
		}
	}
	return tick, ids
}

func snapSlotFor(t *testing.T, e *Engine, id uint32) int32 {
	t.Helper()
	for i := range e.snap {
		if e.snap[i].id == id {
			return e.snap[i].slot
		}
	}
	t.Fatalf("id %d missing from snapshot", id)
	return -1
}

// TestVisPerViewerGenerationIsolation runs two viewers on one worker and
// checks that both get INFO for the same peer on the first pass. A shared
// tick-based stamp would mark the peer seen for the second viewer.
func TestVisPerViewerGenerationIsolation(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	a := addExtViewer(e, 1, 3, 1000, 1000, false)
	a.sess = &net.Session{}
	b := addExtViewer(e, 2, 5, 1020, 1000, false)
	b.sess = &net.Session{}
	peer := addExtViewer(e, 3, 7, 1010, 1000, false)
	peer.sess = &net.Session{}
	e.initSendWorkers()
	e.workers = 1

	e.buildSnapshot()
	e.sendAll(1, false, 0, 0, false, 0)
	for _, v := range []*viewer{a, b} {
		if !infoIDSet(ft.reliableFramesFor(t, v.sess))[peer.playerID] {
			t.Fatalf("viewer %d received no INFO for peer %d", v.playerID, peer.playerID)
		}
	}
}

// TestVisGenerationWrap seeds a stale generation and forces the worker's next
// generation to wrap, checking that the stamp array is cleared and the peer is
// still reported as new.
func TestVisGenerationWrap(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	watcher := addExtViewer(e, 1, 3, 1000, 1000, false)
	watcher.sess = &net.Session{}
	peerID := uint32(5)
	if !e.world.Add(peerID, "peer", 1010, 1000) {
		t.Fatal("add peer")
	}
	e.initSendWorkers()
	e.workers = 1

	e.buildSnapshot()
	peerSlot := snapSlotFor(t, e, peerID)
	sc := e.scratch[0]
	if len(sc.stamp) < e.slotHigh {
		sc.stamp = make([]uint64, e.slotHigh)
	}
	sc.stamp[peerSlot] = uint64(2)<<32 | uint64(peerID)
	sc.gen = 0xFFFFFFFE

	e.sendAll(1, false, 0, 0, false, 0)
	if sc.gen != 2 {
		t.Fatalf("worker gen = %d after wrap, want 2", sc.gen)
	}
	wantStamp := uint64(3)<<32 | uint64(peerID)
	if sc.stamp[peerSlot] != wantStamp {
		t.Fatalf("peer stamp = %#x, want %#x", sc.stamp[peerSlot], wantStamp)
	}
	if !infoIDSet(ft.reliableFramesFor(t, watcher.sess))[peerID] {
		t.Fatal("peer got no INFO after generation wrap cleared the stamps")
	}
}

// TestVisAOIBoundary checks that a new entry at 149 units is tracked with
// INFO and STATE, an entry at exactly 150 units is still tracked, and a new
// entry at 151 is ignored entirely even though the scan radius is 155.
func TestVisAOIBoundary(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	watcher := addExtViewer(e, 1, 3, 1000, 1000, false)
	watcher.sess = &net.Session{}
	nearPeer := addExtViewer(e, 2, 5, 1149, 1000, false)
	nearPeer.sess = &net.Session{}
	exactPeer := addExtViewer(e, 3, 7, 1150, 1000, false)
	exactPeer.sess = &net.Session{}
	farPeer := addExtViewer(e, 4, 9, 1151, 1000, false)
	farPeer.sess = &net.Session{}

	e.buildSnapshot()
	e.sendAll(1, false, 0, 0, false, 0)
	rel := ft.reliableFramesFor(t, watcher.sess)
	unrel := ft.unreliableFramesFor(t, watcher.sess)
	infos := infoIDSet(rel)
	states := stateIDSet(unrel)
	if !infos[nearPeer.playerID] || !states[nearPeer.playerID] {
		t.Fatalf("149-unit peer missing INFO/STATE: info=%v state=%v", infos[nearPeer.playerID], states[nearPeer.playerID])
	}
	if !infos[exactPeer.playerID] || !states[exactPeer.playerID] {
		t.Fatalf("150-unit peer missing INFO/STATE: info=%v state=%v", infos[exactPeer.playerID], states[exactPeer.playerID])
	}
	if infos[farPeer.playerID] || states[farPeer.playerID] {
		t.Fatalf("151-unit peer got INFO/STATE: info=%v state=%v", infos[farPeer.playerID], states[farPeer.playerID])
	}
	if !visHas(watcher, nearPeer.playerID) {
		t.Fatal("149-unit peer missing from vis")
	}
	if !visHas(watcher, exactPeer.playerID) {
		t.Fatal("150-unit peer missing from vis")
	}
	if visHas(watcher, farPeer.playerID) {
		t.Fatal("151-unit peer present in vis")
	}
}

// TestVisLeaveChunksKeepCapacity removes 300 visible peers and checks that the
// viewer gets two LEAVE frames covering every removed id while the worker's
// leaveIDs slice keeps its full capacity for the next viewer.
func TestVisLeaveChunksKeepCapacity(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	watcher := addExtViewer(e, 1, 1, 1000, 1000, false)
	watcher.sess = &net.Session{}
	e.workers = 1

	const peerCount = 300
	removed := make(map[uint32]bool, peerCount)
	peers := make([]*viewer, 0, peerCount)
	for i := 0; i < peerCount; i++ {
		x := 1000 + float32(i%20-10)*5
		y := 1000 + float32(i/20-7)*5
		p := addExtViewer(e, uint32(i+2), uint32(3+2*i), x, y, false)
		p.sess = &net.Session{}
		peers = append(peers, p)
		removed[p.playerID] = true
	}

	e.buildSnapshot()
	e.sendAll(1, false, 0, 0, false, 0)
	if len(watcher.vis) != peerCount {
		t.Fatalf("initial vis has %d peers, want %d", len(watcher.vis), peerCount)
	}

	for _, p := range peers {
		e.world.Leave(p.playerID)
	}
	ft.reset()
	tick := e.world.Step()
	e.buildSnapshot()
	e.sendAll(tick, false, 0, 0, false, 0)

	rel := ft.reliableFramesFor(t, watcher.sess)
	var counts []int
	gotIDs := make(map[uint32]bool, peerCount)
	for _, fr := range rel {
		if fr.op != proto.SLeave {
			continue
		}
		frameTick := binary.LittleEndian.Uint32(fr.payload)
		if frameTick != tick {
			t.Fatalf("LEAVE tick = %d, want %d", frameTick, tick)
		}
		n := int(binary.LittleEndian.Uint16(fr.payload[4:]))
		if n > leavePerMsg {
			t.Fatalf("LEAVE count = %d, want <= %d", n, leavePerMsg)
		}
		counts = append(counts, n)
		for i := 0; i < n; i++ {
			id := binary.LittleEndian.Uint32(fr.payload[6+i*4:])
			if !removed[id] {
				t.Fatalf("LEAVE contains unexpected id %d", id)
			}
			gotIDs[id] = true
		}
	}
	if len(counts) != 2 || counts[0] != leavePerMsg || counts[1] != peerCount-leavePerMsg {
		t.Fatalf("LEAVE chunk counts = %v, want [%d %d]", counts, leavePerMsg, peerCount-leavePerMsg)
	}
	if len(gotIDs) != peerCount {
		t.Fatalf("LEAVE covered %d ids, want %d", len(gotIDs), peerCount)
	}
	for id := range removed {
		if !gotIDs[id] {
			t.Fatalf("LEAVE missing id %d", id)
		}
	}
	if cap(e.scratch[0].leaveIDs) < peerCount {
		t.Fatalf("leaveIDs capacity = %d after pass, want >= %d", cap(e.scratch[0].leaveIDs), peerCount)
	}
}

// TestVisTopSlotDeathKeepsHighWater checks that removing the highest-slot
// player leaves slotHigh intact and that the viewer still gets LEAVE while the
// stamp array remains large enough for the stale slot.
func TestVisTopSlotDeathKeepsHighWater(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	watcher := addExtViewer(e, 1, 1, 1000, 1000, false)
	watcher.sess = &net.Session{}
	e.workers = 1
	peer := addExtViewer(e, 2, 3, 1010, 1000, false)
	peer.sess = &net.Session{}

	e.buildSnapshot()
	e.sendAll(1, false, 0, 0, false, 0)
	if !visHas(watcher, peer.playerID) {
		t.Fatal("peer missing from vis after first pass")
	}
	high := e.slotHigh
	if high <= int(snapSlotFor(t, e, peer.playerID)) {
		t.Fatalf("slotHigh = %d does not cover peer slot %d", high, snapSlotFor(t, e, peer.playerID))
	}

	e.world.Leave(peer.playerID)
	ft.reset()
	tick := e.world.Step()
	e.buildSnapshot()
	if e.slotHigh != high {
		t.Fatalf("slotHigh = %d after top slot removal, want %d", e.slotHigh, high)
	}
	e.sendAll(tick, false, 0, 0, false, 0)
	if len(e.scratch[0].stamp) < e.slotHigh {
		t.Fatalf("stamp length = %d, want >= slotHigh %d", len(e.scratch[0].stamp), e.slotHigh)
	}
	leaveTick, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess))
	if leaveTick != tick || len(ids) != 1 || ids[0] != peer.playerID {
		t.Fatalf("LEAVE tick/ids = %d/%v, want %d/[%d]", leaveTick, ids, tick, peer.playerID)
	}
}

// TestVisSlotReuse removes a peer, lets a new id take its world slot, and
// checks that the viewer gets LEAVE for the old id plus INFO/STATE for the
// new one without confusing the reused slot for continued visibility.
func TestVisSlotReuse(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	watcher := addExtViewer(e, 1, 3, 1000, 1000, false)
	watcher.sess = &net.Session{}
	old := addExtViewer(e, 2, 5, 1010, 1000, false)
	old.sess = &net.Session{}

	e.buildSnapshot()
	oldSlot := snapSlotFor(t, e, old.playerID)
	e.sendAll(1, false, 0, 0, false, 0)
	if !visHas(watcher, old.playerID) {
		t.Fatal("old peer missing from vis after first pass")
	}
	ft.reset()

	e.Left(old.playerID)
	e.drainLefts()
	reuse := addExtViewer(e, 3, 7, 1012, 1000, false)
	reuse.sess = &net.Session{}
	e.buildSnapshot()
	if got := snapSlotFor(t, e, reuse.playerID); got != oldSlot {
		t.Fatalf("new id slot = %d, want reused slot %d", got, oldSlot)
	}
	tick := e.world.Step()
	e.buildSnapshot()
	e.sendAll(tick, false, 0, 0, false, 0)

	rel := ft.reliableFramesFor(t, watcher.sess)
	unrel := ft.unreliableFramesFor(t, watcher.sess)
	if leaveTick, ids := leaveIDsAndTick(rel); leaveTick != tick || len(ids) != 1 || ids[0] != old.playerID {
		t.Fatalf("LEAVE tick/ids = %d/%v, want %d/[%d]", leaveTick, ids, tick, old.playerID)
	}
	if !infoIDSet(rel)[reuse.playerID] {
		t.Fatal("new id got no INFO")
	}
	if !stateIDSet(unrel)[reuse.playerID] {
		t.Fatal("new id got no STATE")
	}
	if visHas(watcher, old.playerID) {
		t.Fatal("old id survived in vis")
	}
	if !visHas(watcher, reuse.playerID) {
		t.Fatal("new id missing from vis")
	}
}
