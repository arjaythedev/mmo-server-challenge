// Species simulation and the shared beacon/codex game state. All of this is
// extension-layer fiction: it never touches core positions, ticks, layers or
// the USE roll, so core conformance is unaffected.
package game

import (
	"math"

	"xenofauna/internal/obs"
	"xenofauna/internal/sim"
)

const (
	kindGrazer  uint8 = 0
	kindStrider uint8 = 1
	kindSinger  uint8 = 2

	speciesKinds    = 3
	speciesVariants = 3

	grazerCount  = 16
	striderCount = 14
	singerCount  = 10

	speciesViewRange = float32(200)
	speciesScanRange = float32(80)
	speciesSnapEvery = 4

	// scanCooldownTicks is the minimum gap between accepted SCANs per session.
	scanCooldownTicks = 20

	// striderFleeSpeed is below player speed so a chasing player can close the
	// last few units instead of the strider matching them exactly.
	striderFleeSpeed = float32(3.5)

	beaconMax  = uint16(1000)
	beaconHalf = uint16(500)
)

// creature is one server-side lifeform. Motion is cosmetic and deterministic:
// there is no per-tick RNG, only the tick counter and the creature id.
type creature struct {
	id      uint16
	kind    uint8
	variant uint8
	x, y    float32
	face    uint8
	state   uint8 // 0 drift, 1 flee, 2 pulse
	until   uint32
	anchorX float32
	anchorY float32
	starter bool // first grazer: stay near the lander for the opening scan
}

// initSpecies places all creatures for a fresh run: three grazer herds around
// the lander, a loose strider ring, and singers around the aurora.
func (e *Engine) initSpecies() {
	sx, sy := e.world.SpawnFor(1)
	hx, hy, _ := e.world.Hotspot()

	herds := [3][2]float32{
		{260 * float32(math.Cos(0.4)), 260 * float32(math.Sin(0.4))},
		{280 * float32(math.Cos(2.5)), 280 * float32(math.Sin(2.5))},
		{270 * float32(math.Cos(4.6)), 270 * float32(math.Sin(4.6))},
	}
	for i := 0; i < grazerCount; i++ {
		if i == 0 {
			// One grazer grazes beside the lander, so a new player always has
			// something to scan without walking first.
			e.addCreature(kindGrazer, 0, sx+55, sy)
			e.creatures[len(e.creatures)-1].starter = true
			continue
		}
		h := (i - 1) % len(herds)
		a := float64(i) * 2.399963229728653
		r := 20 + 18*float64(i%4)
		x := sx + herds[h][0] + float32(r*math.Cos(a))
		y := sy + herds[h][1] + float32(r*math.Sin(a))
		e.addCreature(kindGrazer, uint8(i%speciesVariants), x, y)
	}
	for i := 0; i < striderCount; i++ {
		a := float64(i)*2.399963229728653 + 1.1
		r := 420 + 45*float64(i%8)
		e.addCreature(kindStrider, uint8(i%speciesVariants), sx+float32(r*math.Cos(a)), sy+float32(r*math.Sin(a)))
	}
	for i := 0; i < singerCount; i++ {
		a := float64(i) * 2.399963229728653
		r := 140 + 18*float64(i%5)
		e.addCreature(kindSinger, uint8(i%speciesVariants), hx+float32(r*math.Cos(a)), hy+float32(r*math.Sin(a)))
	}
}

func (e *Engine) addCreature(kind, variant uint8, x, y float32) {
	x = clampCreature(x)
	y = clampCreature(y)
	e.creatures = append(e.creatures, creature{
		id:      uint16(len(e.creatures) + 1),
		kind:    kind,
		variant: variant,
		x:       x,
		y:       y,
		anchorX: x,
		anchorY: y,
	})
}

// stepSpecies advances every creature for the tick that was just simulated.
// It must run after buildSnapshot so nearestPlayer can reuse the player grid.
func (e *Engine) stepSpecies(tick uint32, hx, hy float32) {
	for i := range e.creatures {
		c := &e.creatures[i]
		switch c.kind {
		case kindGrazer:
			e.stepGrazer(c, tick, hx, hy)
		case kindStrider:
			e.stepStrider(c, tick)
		case kindSinger:
			e.stepSinger(c, tick, hx, hy)
		}
		c.x = clampCreature(c.x)
		c.y = clampCreature(c.y)
	}
}

func (e *Engine) stepGrazer(c *creature, tick uint32, hx, hy float32) {
	if c.state == 1 {
		if tick >= c.until {
			c.state = 0
		} else {
			if px, py, ok := e.nearestPlayer(c.x, c.y, 150, false); ok {
				moveAway(c, px, py, 2.5)
			} else {
				moveForward(c, 2.5)
			}
			return
		}
	}
	if px, py, ok := e.nearestPlayer(c.x, c.y, 30, true); ok {
		c.state = 1
		c.until = tick + 120
		moveAway(c, px, py, 3)
		return
	}
	// The starter grazer ignores hotspot drift so it stays in scan range of a
	// new player; it still scatters above when a moving player gets close.
	if !c.starter {
		dx, dy := hx-c.x, hy-c.y
		if dx*dx+dy*dy > 300*300 {
			moveToward(c, hx, hy, 0.8)
			return
		}
	}
	wx := c.anchorX + float32(14*math.Sin(float64(tick)*0.013+float64(c.id)*2.4))
	wy := c.anchorY + float32(14*math.Cos(float64(tick)*0.011+float64(c.id)*1.7))
	moveToward(c, wx, wy, 0.35)
}

func (e *Engine) stepStrider(c *creature, tick uint32) {
	if c.state == 1 {
		if tick >= c.until {
			c.state = 0
		} else {
			if px, py, ok := e.nearestPlayer(c.x, c.y, 200, false); ok {
				moveAway(c, px, py, striderFleeSpeed)
			} else {
				moveForward(c, striderFleeSpeed)
			}
			return
		}
	}
	if px, py, ok := e.nearestPlayer(c.x, c.y, 60, false); ok {
		c.state = 1
		c.until = tick + 90
		moveAway(c, px, py, striderFleeSpeed)
		return
	}
	moveToward(c, c.anchorX, c.anchorY, 0.15)
}

func (e *Engine) stepSinger(c *creature, tick uint32, hx, hy float32) {
	if c.state == 2 {
		if tick < c.until {
			return
		}
		c.state = 0
	}
	a := float64(c.id)*2.399963229728653 + float64(tick)*0.004
	r := 120 + 15*float64(c.id%5)
	tx := hx + float32(r*math.Cos(a))
	ty := hy + float32(r*math.Sin(a))
	moveToward(c, tx, ty, 1.8)
}

// nearestPlayer returns the closest player center within radius, optionally
// only players that sent a non-zero direction this tick. It uses the grid
// built by buildSnapshot and allocates nothing.
func (e *Engine) nearestPlayer(x, y, radius float32, movingOnly bool) (px, py float32, ok bool) {
	if len(e.snap) == 0 {
		return 0, 0, false
	}
	r2 := radius * radius
	best := r2
	x0 := cellCoord(x - radius)
	x1 := cellCoord(x + radius)
	y0 := cellCoord(y - radius)
	y1 := cellCoord(y + radius)
	for gy := y0; gy <= y1; gy++ {
		row := gy * gridSide
		a := uint16(e.cellStarts[row+x0])
		b := uint16(e.cellStarts[row+x1+1])
		for k := a; k < b; k++ {
			sp := &e.snap[k]
			if movingOnly && !sp.moving {
				continue
			}
			dx := sp.x - x
			dy := sp.y - y
			d2 := dx*dx + dy*dy
			if d2 <= best {
				best = d2
				px, py, ok = sp.x, sp.y, true
			}
		}
	}
	return px, py, ok
}

func moveToward(c *creature, tx, ty, speed float32) {
	dx := tx - c.x
	dy := ty - c.y
	d := float32(math.Sqrt(float64(dx*dx + dy*dy)))
	if d < 0.0001 {
		return
	}
	if d > speed {
		dx, dy = dx/d*speed, dy/d*speed
	}
	c.x += dx
	c.y += dy
	setFace(c, dx, dy)
}

func moveAway(c *creature, px, py, speed float32) {
	dx := c.x - px
	dy := c.y - py
	d := float32(math.Sqrt(float64(dx*dx + dy*dy)))
	if d < 0.0001 {
		moveForward(c, speed)
		return
	}
	c.x += dx / d * speed
	c.y += dy / d * speed
	setFace(c, dx, dy)
}

func moveForward(c *creature, speed float32) {
	a := float64(c.face) * (2 * math.Pi / 256)
	c.x += float32(math.Cos(a)) * speed
	c.y += float32(math.Sin(a)) * speed
}

func setFace(c *creature, dx, dy float32) {
	if dx == 0 && dy == 0 {
		return
	}
	a := math.Atan2(float64(dy), float64(dx))
	if a < 0 {
		a += 2 * math.Pi
	}
	c.face = uint8(a / (2 * math.Pi) * 256)
}

func clampCreature(v float32) float32 {
	if v < 200 {
		return 200
	}
	if v > sim.WorldSize-200 {
		return sim.WorldSize - 200
	}
	return v
}

// scanSpecies resolves one accepted 0xA3 SCAN. It finds the nearest creature
// within 80 units, updates the viewer codex and the shared beacon, and returns
// the 0xA2 card for the reliable lane. A scan with nothing in range still
// returns a no-target card with entity, kind, variant and flags all zero.
func (e *Engine) scanSpecies(v *viewer, seq uint32) []byte {
	p, ok := e.world.Player(v.playerID)
	if !ok {
		return nil
	}
	idx := -1
	best := speciesScanRange * speciesScanRange
	for i := range e.creatures {
		c := &e.creatures[i]
		dx := c.x - p.X
		dy := c.y - p.Y
		d2 := dx*dx + dy*dy
		if d2 <= best {
			best = d2
			idx = i
		}
	}
	if idx < 0 {
		e.obs.Add(obs.CounterScanCards, 1)
		return appendScanCard(e.extBuf[:0], seq, 0, 0, 0, 0, e.beacon)
	}
	c := &e.creatures[idx]

	flags := uint8(0)
	n := v.scan[c.kind][c.variant]
	if n == 0 {
		flags |= 1
	}
	if n < 0xFFFF {
		v.scan[c.kind][c.variant] = n + 1
	}
	if n+1 == 3 {
		flags |= 2
	}

	hx, hy, _ := e.world.Hotspot()
	dx, dy := p.X-hx, p.Y-hy
	inHotspot := dx*dx+dy*dy <= sim.HotspotRadius*sim.HotspotRadius
	if inHotspot {
		flags |= 4
	}
	if !e.globalScanned[c.kind][c.variant] {
		e.globalScanned[c.kind][c.variant] = true
		flags |= 8
		e.firstFinder[c.kind][c.variant] = v.name
		e.firstEvents = append(e.firstEvents, firstDiscovery{kind: c.kind, variant: c.variant, name: v.name})
	}

	gain := uint16(1)
	if inHotspot {
		gain++
	}
	if flags&8 != 0 {
		gain += 5
	}
	e.addBeacon(gain)

	if c.kind == kindSinger {
		c.state = 2
		c.until = e.tickNow.Load() + 60
	}
	v.codexDirty = true
	e.obs.Add(obs.CounterScanCards, 1)
	return appendScanCard(e.extBuf[:0], seq, c.id, c.kind, c.variant, flags, e.beacon)
}

// addBeacon raises the shared meter and updates the stage. Contact is sticky:
// stage 2 never drops back.
func (e *Engine) addBeacon(gain uint16) {
	if e.beacon >= beaconMax {
		return
	}
	e.beacon = min(beaconMax, e.beacon+gain)
	e.beaconDirty = true
	switch {
	case e.beacon >= beaconMax:
		if e.stage < 2 {
			e.stage = 2
			e.contact = true
		}
	case e.beacon >= beaconHalf:
		if e.stage < 1 {
			e.stage = 1
		}
	}
}

// beaconUpdate decides whether this tick broadcasts 0xA5. Stage changes and
// first contact go out immediately; ordinary charge changes are coalesced to
// one frame per 0.5 s.
func (e *Engine) beaconUpdate(tick uint32) (send bool, flags uint8) {
	if e.contact {
		flags = 1
	}
	stageChanged := e.stage != e.beaconSentStage
	if e.contact || stageChanged || (e.beaconDirty && tick-e.beaconLastAt >= 10) {
		send = true
		e.beaconLastAt = tick
		e.beaconSentStage = e.stage
		e.beaconDirty = false
	}
	return send, flags
}
