package game

import (
	"bytes"
	"encoding/binary"
	"math"
	"testing"

	"xenofauna/internal/proto"
	"xenofauna/internal/sim"
)

// TestScanCardBytes freezes the 0xA2 layout from EXTENSIONS.md.
func TestScanCardBytes(t *testing.T) {
	got := appendScanCard(nil, 7, 42, kindSinger, 1, 9, 640)
	want := []byte{
		12, 0, // frame length: opcode + 11 payload bytes
		extScan,
		7, 0, 0, 0, // seq
		42, 0, // entity
		2, 1, 9, // kind, variant, flags
		0x80, 0x02, // beacon 640
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("scan card = % x, want % x", got, want)
	}
}

// TestBeaconBytes freezes the 0xA5 layout.
func TestBeaconBytes(t *testing.T) {
	got := appendBeacon(nil, 500, 1, 0)
	want := []byte{5, 0, extBeacon, 0xF4, 0x01, 1, 0}
	if !bytes.Equal(got, want) {
		t.Fatalf("beacon = % x, want % x", got, want)
	}
	if got := appendBeacon(nil, 1000, 2, 1); !bytes.Equal(got, []byte{5, 0, extBeacon, 0xE8, 0x03, 2, 1}) {
		t.Fatalf("contact beacon = % x", got)
	}
}

// TestCodexBytes freezes the 0xA4 layout: count, then sorted 5-byte entries.
func TestCodexBytes(t *testing.T) {
	var counts [speciesKinds][speciesVariants]uint16
	counts[kindGrazer][0] = 1
	counts[kindSinger][2] = 3

	got := appendCodex(nil, &counts)
	want := []byte{
		12, 0, // length: opcode + count + 2*5
		extCodex,
		2,             // two entries
		0, 0, 1, 1, 0, // grazer variant 0, scanned, one scan
		2, 2, 3, 3, 0, // singer variant 2, scanned+studied, three scans
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("codex = % x, want % x", got, want)
	}
}

// TestFirstBytes freezes the 0xA6 FIRST layout: count, then kind, variant,
// name length and ASCII name bytes in the supplied order.
func TestFirstBytes(t *testing.T) {
	got := appendFirst(nil, []firstDiscovery{
		{kind: kindSinger, variant: 2, name: "Mira-7"},
		{kind: kindGrazer, variant: 0, name: "ThisNameIsLongerThan16"},
		{kind: 9, variant: 0, name: "ignored"},
		{kind: kindStrider, variant: 1, name: ""},
	})
	want := []byte{
		30, 0, // length: opcode + count + 2 records
		extFirst,
		2,
		2, 2, 6, 'M', 'i', 'r', 'a', '-', '7',
		0, 0, 16, 'T', 'h', 'i', 's', 'N', 'a', 'm', 'e', 'I', 's', 'L', 'o', 'n', 'g', 'e', 'r',
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("first = % x, want % x", got, want)
	}

	var finders [speciesKinds][speciesVariants]string
	finders[kindGrazer][1] = "Nova"
	finders[kindSinger][2] = "Echo"
	snap := appendFirstSnapshot(nil, &finders)
	wantSnap := []byte{
		16, 0,
		extFirst,
		2,
		0, 1, 4, 'N', 'o', 'v', 'a',
		2, 2, 4, 'E', 'c', 'h', 'o',
	}
	if !bytes.Equal(snap, wantSnap) {
		t.Fatalf("first snapshot = % x, want % x", snap, wantSnap)
	}
}

// TestSpeciesFrameBytes checks the 14-byte record and frame header.
func TestSpeciesFrameBytes(t *testing.T) {
	recs := binary.LittleEndian.AppendUint16(nil, 42)
	recs = append(recs, kindSinger, 2)
	recs = proto.AppendF32(recs, 1234.5)
	recs = proto.AppendF32(recs, 6789.25)
	recs = append(recs, 2, 64)

	got := appendSpeciesFrame(nil, 77, recs)
	if len(got) != 2+1+4+1+speciesRecord {
		t.Fatalf("frame length %d, want %d", len(got), 2+1+4+1+speciesRecord)
	}
	if binary.LittleEndian.Uint16(got) != uint16(len(got)-2) {
		t.Fatalf("bad frame length field %d", binary.LittleEndian.Uint16(got))
	}
	if got[2] != extSpecies || binary.LittleEndian.Uint32(got[3:]) != 77 || got[7] != 1 {
		t.Fatalf("bad header % x", got[:8])
	}
	if !bytes.Equal(got[8:], recs) {
		t.Fatalf("records = % x, want % x", got[8:], recs)
	}
}

func TestBeaconStages(t *testing.T) {
	e := &Engine{}
	e.addBeacon(1)
	if e.beacon != 1 || e.stage != 0 || !e.beaconDirty {
		t.Fatalf("after 1: charge %d stage %d dirty %v", e.beacon, e.stage, e.beaconDirty)
	}
	e.addBeacon(500)
	if e.stage != 1 || e.contact {
		t.Fatalf("after 501: stage %d contact %v", e.stage, e.contact)
	}
	e.addBeacon(600) // saturates at 1000
	if e.beacon != beaconMax || e.stage != 2 || !e.contact {
		t.Fatalf("after saturation: charge %d stage %d contact %v", e.beacon, e.stage, e.contact)
	}
	e.addBeacon(1000)
	if e.beacon != beaconMax {
		t.Fatalf("charge grew past max: %d", e.beacon)
	}
}

func TestBeaconCoalescing(t *testing.T) {
	e := &Engine{}
	e.addBeacon(1)
	if send, _ := e.beaconUpdate(0); send {
		t.Fatal("sent before the 0.5 s window")
	}
	if send, _ := e.beaconUpdate(10); !send {
		t.Fatal("did not send at the window")
	}
	if e.beaconDirty {
		t.Fatal("dirty flag survived the send")
	}

	e.addBeacon(600) // crosses half
	send, flags := e.beaconUpdate(11)
	if !send || flags != 0 {
		t.Fatalf("half stage: send %v flags %d", send, flags)
	}

	e.addBeacon(1000) // first contact
	send, flags = e.beaconUpdate(12)
	if !send || flags&1 == 0 {
		t.Fatalf("contact: send %v flags %d", send, flags)
	}
	e.contact = false
	if send, _ := e.beaconUpdate(13); send {
		t.Fatal("sent with no state change")
	}
}

func TestInitSpecies(t *testing.T) {
	e := &Engine{world: sim.NewWorld(sim.Config{Seed: 42})}
	e.initSpecies()
	if len(e.creatures) != grazerCount+striderCount+singerCount {
		t.Fatalf("%d creatures, want %d", len(e.creatures), grazerCount+striderCount+singerCount)
	}
	var kinds [speciesKinds]int
	var variants [speciesKinds][speciesVariants]int
	for i := range e.creatures {
		c := &e.creatures[i]
		if c.id != uint16(i+1) {
			t.Fatalf("creature %d has id %d", i, c.id)
		}
		kinds[c.kind]++
		variants[c.kind][c.variant]++
		if c.x < 200 || c.x > sim.WorldSize-200 || c.y < 200 || c.y > sim.WorldSize-200 {
			t.Fatalf("creature %d out of bounds: %v,%v", c.id, c.x, c.y)
		}
	}
	if kinds[kindGrazer] != grazerCount || kinds[kindStrider] != striderCount || kinds[kindSinger] != singerCount {
		t.Fatalf("kind counts = %v", kinds)
	}
	for k := range variants {
		for v := range variants[k] {
			if variants[k][v] == 0 {
				t.Fatalf("kind %d variant %d never spawns", k, v)
			}
		}
	}
}

func TestNearestPlayerMovingFilter(t *testing.T) {
	w := sim.NewWorld(sim.Config{Seed: 1})
	w.Add(1, "still", 100, 100)
	w.Add(3, "mover", 130, 100)
	w.Move(1, 1, 0, 0)
	w.Move(3, 1, 1, 0)

	e := &Engine{
		world:      w,
		cellStart:  make([]uint16, gridCells*phases+1),
		cellCursor: make([]uint16, gridCells*phases),
	}
	e.buildSnapshot()

	px, py, ok := e.nearestPlayer(100, 100, 80, false)
	if !ok || px != 100 || py != 100 {
		t.Fatalf("nearest any = %v,%v ok=%v", px, py, ok)
	}
	px, py, ok = e.nearestPlayer(100, 100, 80, true)
	if !ok || px != 130 || py != 100 {
		t.Fatalf("nearest moving = %v,%v ok=%v", px, py, ok)
	}
	if _, _, ok := e.nearestPlayer(900, 900, 80, false); ok {
		t.Fatal("found a player 800 units away")
	}
}

// TestSpeciesSnapshotRange checks that appendSpecies only emits records for
// creatures within 200 units of the viewer.
func TestSpeciesSnapshotRange(t *testing.T) {
	w := sim.NewWorld(sim.Config{Seed: 1})
	w.Add(1, "viewer", 1000, 1000)

	e := &Engine{
		world:      w,
		cellStart:  make([]uint16, gridCells*phases+1),
		cellCursor: make([]uint16, gridCells*phases),
	}
	e.buildSnapshot()
	e.creatures = []creature{
		{id: 1, kind: kindGrazer, x: 1100, y: 1000}, // visible, exactly 100
		{id: 2, kind: kindGrazer, x: 1200, y: 1000}, // exactly 200
		{id: 3, kind: kindGrazer, x: 1201, y: 1000}, // out
	}
	v := &viewer{playerID: 1}
	sc := &viewScratch{}
	e.appendSpecies(v, sc, 5)
	if len(sc.unrelBuf) != 2+1+4+1+2*speciesRecord {
		t.Fatalf("species run %d bytes, want two records", len(sc.unrelBuf))
	}
}

// TestStarterGrazerStaysNearSpawn drives the starter grazer directly for
// 1,200 ticks with the hotspot far outside the 300-unit drift radius. The
// starter must follow its anchor wander instead of drifting to the hotspot.
func TestStarterGrazerStaysNearSpawn(t *testing.T) {
	e := &Engine{world: sim.NewWorld(sim.Config{Seed: 42})}
	e.initSpecies()
	e.cellStart = make([]uint16, gridCells*phases+1)
	e.cellCursor = make([]uint16, gridCells*phases)
	e.buildSnapshot()

	var starter *creature
	for i := range e.creatures {
		if e.creatures[i].starter {
			starter = &e.creatures[i]
			break
		}
	}
	if starter == nil {
		t.Fatal("no starter grazer")
	}
	if starter.kind != kindGrazer {
		t.Fatalf("starter kind = %d, want grazer", starter.kind)
	}
	sx, sy := e.world.SpawnFor(1)
	farX, farY := sx+1000, sy+1000
	for tick := uint32(0); tick < 1200; tick++ {
		e.stepGrazer(starter, tick, farX, farY)
	}
	if d := math.Hypot(float64(starter.x-sx), float64(starter.y-sy)); d > float64(speciesScanRange) {
		t.Fatalf("starter drifted %.1f units from spawn, want <= %.0f", d, speciesScanRange)
	}
}

// TestGrazerDriftsTowardFarHotspot keeps the non-starter path: outside the
// 300-unit hotspot radius a grazer walks toward the hotspot at 0.8 u/tick.
func TestGrazerDriftsTowardFarHotspot(t *testing.T) {
	e := &Engine{
		cellStart:  make([]uint16, gridCells*phases+1),
		cellCursor: make([]uint16, gridCells*phases),
	}
	c := &creature{id: 1, kind: kindGrazer, x: 1000, y: 1000, anchorX: 1000, anchorY: 1000}
	e.stepGrazer(c, 0, 1400, 1000)
	if c.x < 1000.7 || c.x > 1000.9 || c.y != 1000 {
		t.Fatalf("grazer moved to %v,%v, want about 1000.8,1000", c.x, c.y)
	}
}

// TestStriderFleeSpeed checks the no-player flee branch directly: the strider
// advances by the flee speed, which is below player speed.
func TestStriderFleeSpeed(t *testing.T) {
	e := &Engine{
		cellStart:  make([]uint16, gridCells*phases+1),
		cellCursor: make([]uint16, gridCells*phases),
	}
	c := &creature{
		id: 1, kind: kindStrider, x: 1000, y: 1000, face: 0,
		state: 1, until: 90, anchorX: 1000, anchorY: 1000,
	}
	e.stepStrider(c, 0)
	moved := c.x - 1000
	if math.Abs(float64(moved)-3.5) > 0.01 {
		t.Fatalf("strider moved %.2f units, want 3.5", moved)
	}
}
