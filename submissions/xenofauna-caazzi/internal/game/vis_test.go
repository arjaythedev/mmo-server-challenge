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
		sc.stamp = make([]uint32, e.slotHigh)
	}
	sc.stamp[peerSlot] = 2<<24 | peerID
	sc.gen = 126

	e.sendAll(1, false, 0, 0, false, 0)
	if sc.gen != 2 {
		t.Fatalf("worker gen = %d after wrap, want 2", sc.gen)
	}
	wantStamp := uint32(3<<24) | peerID
	if sc.stamp[peerSlot] != wantStamp {
		t.Fatalf("peer stamp = %#x, want %#x", sc.stamp[peerSlot], wantStamp)
	}
	if !infoIDSet(ft.reliableFramesFor(t, watcher.sess))[peerID] {
		t.Fatal("peer got no INFO after generation wrap cleared the stamps")
	}
}

// TestVisAOIBoundary checks that a new entry at 149 units is tracked with
// INFO and STATE, an entry at exactly 150 units is still tracked, and a new
// entry at 151 is ignored entirely. The peers use phase 3 so they are due on
// tick 1 (-1 & 3 == 3).
func TestVisAOIBoundary(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	watcher := addExtViewer(e, 1, 3, 1000, 1000, false)
	watcher.sess = &net.Session{}
	nearPeer := addExtViewer(e, 2, 7, 1149, 1000, false)
	nearPeer.sess = &net.Session{}
	exactPeer := addExtViewer(e, 3, 15, 1150, 1000, false)
	exactPeer.sess = &net.Session{}
	farPeer := addExtViewer(e, 4, 23, 1151, 1000, false)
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

// TestVisAOIExitHysteresis checks that the far-exit radius stays inside the
// 150-155 rule window: a visible peer just past 150 units is retained on its
// due tick, leaves once it passes aoiKeep, and a new peer past 150 units is
// not admitted even though it is inside the scan radius.
func TestVisAOIExitHysteresis(t *testing.T) {
	if aoiKeep < aoi || aoiKeep > 155 {
		t.Fatalf("aoiKeep = %v, want inside the [%v, 155] rule window", aoiKeep, aoi)
	}
	e, ft := newExtEngine(t, 7)
	watcher := addExtViewer(e, 1, 1, 1000, 1000, false)
	watcher.sess = &net.Session{}
	peer := addExtViewer(e, 2, 7, 1150, 1000, false) // phase 3, 150 units
	peer.sess = &net.Session{}
	newFar := addExtViewer(e, 3, 15, 1150.2, 1000, false) // past aoi, inside scan radius
	newFar.sess = &net.Session{}

	sendTick := func(tick uint32) {
		ft.reset()
		e.buildSnapshot()
		e.sendAll(tick, false, 0, 0, false, 0)
	}
	advance := func() { e.world.Step() }

	// Tick 1 is due for phase 3. The 150-unit peer enters; the 150.2-unit new
	// peer is inside the scan radius but past the entry radius and is ignored.
	sendTick(1)
	rel := ft.reliableFramesFor(t, watcher.sess)
	unrel := ft.unreliableFramesFor(t, watcher.sess)
	if !infoIDSet(rel)[peer.playerID] || !stateIDSet(unrel)[peer.playerID] {
		t.Fatalf("150-unit peer missing INFO/STATE: info=%v state=%v", infoIDSet(rel)[peer.playerID], stateIDSet(unrel)[peer.playerID])
	}
	if infoIDSet(rel)[newFar.playerID] || stateIDSet(unrel)[newFar.playerID] || visHas(watcher, newFar.playerID) {
		t.Fatal("new peer at 150.2 was admitted past the entry radius")
	}
	if !visHas(watcher, peer.playerID) {
		t.Fatal("150-unit peer missing from vis")
	}

	// Move the peer up 5 units: distance is sqrt(150^2+5^2), inside aoiKeep.
	e.world.Move(peer.playerID, 2, 0, 1)
	advance()
	e.world.Move(peer.playerID, 3, 0, 0)
	for tick := uint32(2); tick <= 5; tick++ {
		if tick > 2 {
			advance()
		}
		sendTick(tick)
	}
	if !visHas(watcher, peer.playerID) {
		t.Fatal("peer inside aoiKeep was dropped on its due tick")
	}
	if !stateIDSet(ft.unreliableFramesFor(t, watcher.sess))[peer.playerID] {
		t.Fatal("peer inside aoiKeep missing STATE on its due tick")
	}
	if _, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess)); len(ids) != 0 {
		t.Fatalf("unexpected LEAVE inside aoiKeep: %v", ids)
	}

	// Move up 5 more units: distance is sqrt(150^2+10^2), past aoiKeep but
	// still below 155. The next due tick drops the peer with a LEAVE.
	e.world.Move(peer.playerID, 4, 0, 1)
	advance()
	e.world.Move(peer.playerID, 5, 0, 0)
	for tick := uint32(6); tick <= 9; tick++ {
		if tick > 6 {
			advance()
		}
		sendTick(tick)
	}
	leaveTick, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess))
	if leaveTick != 9 || len(ids) != 1 || ids[0] != peer.playerID {
		t.Fatalf("LEAVE tick/ids = %d/%v, want 9/[%d]", leaveTick, ids, peer.playerID)
	}
	if visHas(watcher, peer.playerID) {
		t.Fatal("peer past aoiKeep survived its due tick")
	}
	if visHas(watcher, newFar.playerID) {
		t.Fatal("new far peer became visible")
	}
}

// TestVisFarPhaseCadenceAndCarry checks that far peers are scanned only on
// their due phase, that they are carried across non-due passes, and that a
// removed far peer emits LEAVE on its due tick rather than before it.
func TestVisFarPhaseCadenceAndCarry(t *testing.T) {
	e, ft := newExtEngine(t, 7)
	watcher := addExtViewer(e, 1, 3, 1000, 1000, false)
	watcher.sess = &net.Session{}
	peers := []*viewer{
		addExtViewer(e, 2, 5, 1100, 1000, false), // phase 2
		addExtViewer(e, 3, 7, 1000, 1100, false), // phase 3
		addExtViewer(e, 4, 9, 900, 1000, false),  // phase 0
		addExtViewer(e, 5, 11, 1000, 900, false), // phase 1
	}
	for _, p := range peers {
		p.sess = &net.Session{}
	}

	seen := make(map[uint32]bool, len(peers))
	for i := 0; i < phases; i++ {
		ft.reset()
		tick := e.world.Step()
		due := int(-tick & (phases - 1))
		e.buildSnapshot()
		e.sendAll(tick, false, 0, 0, false, 0)
		infos := infoIDSet(ft.reliableFramesFor(t, watcher.sess))
		states := stateIDSet(ft.unreliableFramesFor(t, watcher.sess))
		for _, p := range peers {
			id := p.playerID
			if phaseOf(id) == due {
				if !infos[id] || !states[id] {
					t.Fatalf("tick %d phase %d peer %d missing INFO/STATE: info=%v state=%v", tick, due, id, infos[id], states[id])
				}
				seen[id] = true
				if !visHas(watcher, id) {
					t.Fatalf("tick %d peer %d missing from vis", tick, id)
				}
			} else {
				if infos[id] {
					t.Fatalf("tick %d non-due peer %d got INFO", tick, id)
				}
				if seen[id] && states[id] {
					t.Fatalf("tick %d non-due visible peer %d got STATE", tick, id)
				}
			}
		}
	}
	if len(seen) != len(peers) {
		t.Fatalf("saw %d far peers over a full cycle, want %d", len(seen), len(peers))
	}
	for _, p := range peers {
		if !visHas(watcher, p.playerID) {
			t.Fatalf("far peer %d missing from vis after a full cycle", p.playerID)
		}
	}

	// Peer 7 is phase 3. Remove it on a tick with a different due phase: it
	// must be carried in vis with no LEAVE.
	removed := peers[1]
	if phaseOf(removed.playerID) != 3 {
		t.Fatalf("test peer phase = %d, want 3", phaseOf(removed.playerID))
	}
	e.world.Leave(removed.playerID)
	ft.reset()
	carryTick := e.world.Step()
	if due := int(-carryTick & (phases - 1)); due == phaseOf(removed.playerID) {
		t.Fatalf("carry tick %d unexpectedly due for phase %d", carryTick, due)
	}
	e.buildSnapshot()
	e.sendAll(carryTick, false, 0, 0, false, 0)
	if _, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess)); len(ids) != 0 {
		t.Fatalf("LEAVE sent before due tick: ids=%v", ids)
	}
	if !visHas(watcher, removed.playerID) {
		t.Fatal("removed far peer was not carried in vis before its due tick")
	}

	ft.reset()
	dueTick := e.world.Step()
	if due := int(-dueTick & (phases - 1)); due != phaseOf(removed.playerID) {
		t.Fatalf("due tick %d has due %d, want phase %d", dueTick, due, phaseOf(removed.playerID))
	}
	e.buildSnapshot()
	e.sendAll(dueTick, false, 0, 0, false, 0)
	leaveTick, ids := leaveIDsAndTick(ft.reliableFramesFor(t, watcher.sess))
	if leaveTick != dueTick || len(ids) != 1 || ids[0] != removed.playerID {
		t.Fatalf("LEAVE tick/ids = %d/%v, want %d/[%d]", leaveTick, ids, dueTick, removed.playerID)
	}
	if visHas(watcher, removed.playerID) {
		t.Fatal("removed far peer survived its due tick")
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
		// Keep every peer within the 50-unit near radius so all are visible
		// on the first pass regardless of far phase.
		x := 1000 + float32(i%20-10)*2
		y := 1000 + float32(i/20-7)*3
		p := addExtViewer(e, uint32(i+2), uint32(3+2*i), x, y, false)
		p.sess = &net.Session{}
		peers = append(peers, p)
		removed[p.playerID] = true
	}

	e.buildSnapshot()
	e.sendAll(1, false, 0, 0, false, 0)
	if visLen(watcher) != peerCount {
		t.Fatalf("initial vis has %d peers, want %d", visLen(watcher), peerCount)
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
