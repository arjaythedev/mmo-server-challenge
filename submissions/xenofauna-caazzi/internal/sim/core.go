// Package sim holds the frozen core rules: tick constants, SplitMix64, the
// hotspot path, movement and the USE odds. These are ported bit-for-bit from
// the Rust reference and checked against golden vectors from the oracle.
package sim

import "math"

// Core constants from data/core.json. The challenge freezes them; the test
// suite asserts they still match the shipped JSON.
const (
	WorldSize = 10000
	TickHz    = 20
	Speed     = 100
	Step      = Speed / TickHz // 5 units per tick
	Aoi       = 150
	AoiKeep   = 155
	Near      = 50
	FarEvery  = 4

	HotspotEvery  = 1200
	HotspotRadius = 200
	HotspotMargin = 500
	HotspotJump   = 3000

	UseCooldownTicks = 20
	UseReplyTicks    = 2
)

// SplitMix64 is the specified PRNG. The zero value must be seeded explicitly.
type SplitMix64 struct {
	State uint64
}

// NextU64 advances the state and returns the next value.
func (r *SplitMix64) NextU64() uint64 {
	r.State += 0x9E3779B97F4A7C15
	z := r.State
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	return z ^ (z >> 31)
}

// F64 returns a uniform value in [0, 1) with 53 bits.
func (r *SplitMix64) F64() float64 {
	return float64(r.NextU64()>>11) * (1.0 / float64(uint64(1)<<53))
}

// Below returns a uniform integer in [0, n) using the high 32 bits, like the
// reference. n must be positive.
func (r *SplitMix64) Below(n uint32) uint32 {
	return uint32((r.NextU64() >> 32) * uint64(n) >> 32)
}

// HotspotPath is the core hotspot ("Big Frenzy") path. Period k covers ticks
// [k*HotspotEvery, (k+1)*HotspotEvery). With no terrain map every draw stands,
// so the retry loop in the reference always accepts the first draw.
type HotspotPath struct {
	RNG SplitMix64
	K   uint64
	X   float64
	Y   float64
}

// NewHotspotPath returns period 0 for seed.
func NewHotspotPath(seed uint64) HotspotPath {
	var p HotspotPath
	p.RNG.State = seed
	u := p.RNG.F64()
	v := p.RNG.F64()
	span := float64(WorldSize - 2*HotspotMargin)
	p.X = HotspotMargin + span*u
	p.Y = HotspotMargin + span*v
	return p
}

// Advance moves to the next period: one random angle, exactly HotspotJump
// units, reflected into the margin box.
func (p *HotspotPath) Advance() {
	lo, hi := float64(HotspotMargin), float64(WorldSize-HotspotMargin)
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
	x0, y0 := p.X, p.Y
	p.K++
	a := 2 * math.Pi * p.RNG.F64()
	p.X = reflect(x0 + math.Cos(a)*HotspotJump)
	p.Y = reflect(y0 + math.Sin(a)*HotspotJump)
}

// Seek advances until period k. k must not be less than the current period.
func (p *HotspotPath) Seek(k uint64) {
	for p.K < k {
		p.Advance()
	}
}

// UnitDir normalizes a MOVE direction exactly as the reference does: f32
// arithmetic, zero vector below the epsilon, non-finite becomes zero.
func UnitDir(dx, dy float32) (float32, float32) {
	len2 := dx*dx + dy*dy
	l := float32(math.Sqrt(float64(len2)))
	if l > 1e-6 && !math.IsInf(float64(l), 0) && !math.IsNaN(float64(l)) {
		return dx / l, dy / l
	}
	return 0, 0
}

// StepPos moves one tick in a unit direction and clamps to the world, in f32.
func StepPos(x, y, dx, dy float32) (float32, float32) {
	s := float32(Step)
	size := float32(WorldSize)
	nx := x + dx*s
	ny := y + dy*s
	if nx < 0 {
		nx = 0
	} else if nx > size {
		nx = size
	}
	if ny < 0 {
		ny = 0
	} else if ny > size {
		ny = size
	}
	return nx, ny
}

// outcomeWeights are the USE odds, in order, from data/core.json.
var outcomeWeights = [...]uint32{600, 250, 100, 40, 9, 1}

// OutcomeRewards are the balance rewards per outcome.
var OutcomeRewards = [...]uint64{1, 5, 25, 100, 1000, 10000}

// RollOutcome maps a uniform draw in [0, 1) to an outcome index using the
// same cumulative float accumulation as the reference.
func RollOutcome(u float64) int {
	acc := 0.0
	for i, w := range outcomeWeights {
		acc += float64(w) / 1000.0
		if u < acc {
			return i
		}
	}
	return len(outcomeWeights) - 1
}
