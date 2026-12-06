package main

// The core contract (docs/CORE.md): exact f32 movement with terrain, the
// seeded hotspot path, and the USE odds table from data/core.json.
//
// Go may fuse x*y+z into one FMA instruction on some CPUs (arm64), which
// rounds differently from the bots' Rust code. Every product below is wrapped
// in an explicit float32(...) conversion, which the Go spec says prevents
// fusion, so the server agrees with the bots bit for bit.

import (
	"bufio"
	"fmt"
	"math"
	"os"
	"strings"
)

const (
	WorldSize   = 10000.0
	TickHz      = 20
	TickMs      = 1000 / TickHz
	Speed       = 5.0 // units per tick
	AOI         = 150.0
	AOIKeep     = 155.0
	Near        = 52.0 // bots require every-tick updates within 49-50 units; a little margin
	FarEvery    = 4
	Cell        = 25.0
	Grid        = 400
	MaxLayers   = 4
	HotEvery    = 1200
	HotRadius   = 200.0
	HotMargin   = 500.0
	HotJump     = 3000.0
	UseCooldown = 20
)

// USE outcomes, exactly as data/core.json publishes them.
var Outcomes = []struct {
	Name   string
	Weight uint32
	Reward uint64
}{
	{"common", 600, 1},
	{"uncommon", 250, 5},
	{"rare", 100, 25},
	{"epic", 40, 100},
	{"legendary", 9, 1000},
	{"mythic", 1, 10000},
}

func roll(u float64) int {
	var total float64
	for _, o := range Outcomes {
		total += float64(o.Weight)
	}
	acc := 0.0
	for i, o := range Outcomes {
		acc += float64(o.Weight) / total
		if u < acc {
			return i
		}
	}
	return len(Outcomes) - 1
}

// ---------------------------------------------------------------- rng

type SplitMix64 struct{ s uint64 }

func (r *SplitMix64) Next() uint64 {
	r.s += 0x9E3779B97F4A7C15
	z := r.s
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	return z ^ (z >> 31)
}

func (r *SplitMix64) F64() float64 {
	return float64(r.Next()>>11) * (1.0 / float64(uint64(1)<<53))
}

// ---------------------------------------------------------------- terrain map

type Map struct {
	cells []uint8 // row-major, r*Grid + c
	open  bool
}

func OpenMap() *Map {
	m := &Map{cells: make([]uint8, Grid*Grid), open: true}
	for i := range m.cells {
		m.cells[i] = 1
	}
	return m
}

func LoadMap(path string) (*Map, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<16), 1<<20)
	m := &Map{cells: make([]uint8, 0, Grid*Grid)}
	rows := 0
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		if line == "" {
			continue
		}
		if len(line) != Grid {
			return nil, fmt.Errorf("%s: line %d has %d characters", path, rows+1, len(line))
		}
		for i := 0; i < Grid; i++ {
			ch := line[i]
			var d uint8
			switch {
			case ch >= '0' && ch <= '9':
				d = ch - '0'
			case ch >= 'a' && ch <= 'f':
				d = ch - 'a' + 10
			case ch >= 'A' && ch <= 'F':
				d = ch - 'A' + 10
			default:
				return nil, fmt.Errorf("%s: line %d: bad hex digit %q", path, rows+1, ch)
			}
			m.cells = append(m.cells, d)
		}
		rows++
	}
	if rows != Grid {
		return nil, fmt.Errorf("%s: expected %d lines, found %d", path, Grid, rows)
	}
	return m, nil
}

// cellOf: c = clamp(floor(x/25), 0, 399), computed in f32 like the bots.
func cellOf(x, y float32) int {
	c := float32(math.Floor(float64(x / float32(Cell))))
	r := float32(math.Floor(float64(y / float32(Cell))))
	c = clampf(c, 0, Grid-1)
	r = clampf(r, 0, Grid-1)
	return int(r)*Grid + int(c)
}

func (m *Map) allowed(cell int, layer uint8) bool {
	return layer < MaxLayers && (m.cells[cell]>>layer)&1 == 1
}

func (m *Map) allowedAt(x, y float32, layer uint8) bool {
	return m.allowed(cellOf(x, y), layer)
}

func clampf(v, lo, hi float32) float32 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// ---------------------------------------------------------------- movement

func unitDir(dx, dy float32) (float32, float32) {
	l2 := float32(dx*dx) + float32(dy*dy)
	l := float32(math.Sqrt(float64(l2)))
	if l > 1e-6 && !math.IsInf(float64(l), 0) && !math.IsNaN(float64(l)) {
		return dx / l, dy / l
	}
	return 0, 0
}

func stepPos(x, y, dx, dy float32) (float32, float32) {
	return clampf(x+float32(dx*Speed), 0, WorldSize), clampf(y+float32(dy*Speed), 0, WorldSize)
}

// stepTerrain is core::step_terrain: try the full step, then slide along x,
// then along y, else stay.
func stepTerrain(m *Map, x, y, dx, dy float32, layer uint8) (float32, float32) {
	tx, ty := stepPos(x, y, dx, dy)
	if m.allowedAt(tx, ty, layer) {
		return tx, ty
	}
	if dx != 0 {
		sx := clampf(x+float32(dx*Speed), 0, WorldSize)
		if m.allowedAt(sx, y, layer) {
			return sx, y
		}
	}
	if dy != 0 {
		sy := clampf(y+float32(dy*Speed), 0, WorldSize)
		if m.allowedAt(x, sy, layer) {
			return x, sy
		}
	}
	return x, y
}

// ---------------------------------------------------------------- hotspot

type HotspotPath struct {
	rng  SplitMix64
	k    uint64
	x, y float64
}

func NewHotspot(seed uint64) *HotspotPath {
	p := &HotspotPath{rng: SplitMix64{seed}}
	u := p.rng.F64()
	v := p.rng.F64()
	p.x = HotMargin + (WorldSize-2*HotMargin)*u
	p.y = HotMargin + (WorldSize-2*HotMargin)*v
	return p
}

func (p *HotspotPath) Advance() {
	a := 2 * math.Pi * p.rng.F64()
	lo, hi := HotMargin, WorldSize-HotMargin
	span := hi - lo
	reflect := func(v float64) float64 {
		t := math.Mod(v-lo, 2*span)
		if t < 0 {
			t += 2 * span
		}
		if t > span {
			t = 2*span - t
		}
		return lo + t
	}
	p.x = reflect(p.x + math.Cos(a)*HotJump)
	p.y = reflect(p.y + math.Sin(a)*HotJump)
	p.k++
}
