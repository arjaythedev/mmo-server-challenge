package sim

import (
	"encoding/json"
	"math"
	"os"
	"testing"
)

// Golden vectors generated from the Rust reference by /tmp/opencode/oracle.
func TestHotspotVectors(t *testing.T) {
	want := []struct {
		xf32, yf32 uint32
	}{
		{1172320428, 1156736561},
		{1171222246, 1167644431},
		{1167794690, 1172743509},
		{1173764119, 1174197690},
		{1175326537, 1169672360},
	}
	p := NewHotspotPath(42)
	for k, w := range want {
		if got := math.Float32bits(float32(p.X)); got != w.xf32 {
			t.Errorf("period %d x: f32 bits %d want %d", k, got, w.xf32)
		}
		if got := math.Float32bits(float32(p.Y)); got != w.yf32 {
			t.Errorf("period %d y: f32 bits %d want %d", k, got, w.yf32)
		}
		p.Advance()
	}
}

func TestHotspotStaysInBox(t *testing.T) {
	p := NewHotspotPath(7)
	for i := 0; i < 5000; i++ {
		p.Advance()
		if p.X < HotspotMargin || p.X > WorldSize-HotspotMargin ||
			p.Y < HotspotMargin || p.Y > WorldSize-HotspotMargin {
			t.Fatalf("period %d out of box: %v %v", p.K, p.X, p.Y)
		}
	}
}

func TestUnitDirVectors(t *testing.T) {
	cases := []struct {
		dx, dy float32
		wx, wy uint32
	}{
		{1, 2, 1055193390, 1063581998},
		{0, 0, 0, 0},
		{-3, 4, 3206125978, 1061997773},
		{1, 0, 1065353216, 0},
	}
	for _, c := range cases {
		x, y := UnitDir(c.dx, c.dy)
		if math.Float32bits(x) != c.wx || math.Float32bits(y) != c.wy {
			t.Errorf("UnitDir(%v,%v) = %v,%v bits %d,%d want %d,%d",
				c.dx, c.dy, x, y, math.Float32bits(x), math.Float32bits(y), c.wx, c.wy)
		}
	}
}

func TestStepPosVectors(t *testing.T) {
	cases := []struct {
		x, y, dx, dy float32
		wx, wy       uint32
	}{
		{0, 0, 1, 0, 1084227584, 0},
		{9998, 0, 1, 0, 1176256512, 0},
		{5000.5, 5000.5, 0.6, 0.8, 1167875072, 1167877120},
	}
	for _, c := range cases {
		x, y := StepPos(c.x, c.y, c.dx, c.dy)
		if math.Float32bits(x) != c.wx || math.Float32bits(y) != c.wy {
			t.Errorf("StepPos(%v,%v,%v,%v) bits %d,%d want %d,%d",
				c.x, c.y, c.dx, c.dy, math.Float32bits(x), math.Float32bits(y), c.wx, c.wy)
		}
	}
}

func TestRollOutcomeBoundaries(t *testing.T) {
	if RollOutcome(0.0) != 0 {
		t.Error("u=0 must be common")
	}
	if RollOutcome(0.5999) != 0 {
		t.Error("u=0.5999 must be common")
	}
	if RollOutcome(0.6) != 1 {
		t.Error("u=0.6 must be uncommon")
	}
	if RollOutcome(0.9999) != 5 {
		t.Error("u=0.9999 must be mythic")
	}
	if RollOutcome(0.99999) != 5 {
		t.Error("u=0.99999 must be mythic")
	}
	// A rough distribution check: 1e6 draws within 0.5% of the weights.
	var rng SplitMix64
	rng.State = 1
	var counts [6]int
	const n = 1_000_000
	for i := 0; i < n; i++ {
		counts[RollOutcome(rng.F64())]++
	}
	for i, w := range outcomeWeights {
		want := float64(w) / 10.0 // percent
		got := float64(counts[i]) * 100.0 / n
		if math.Abs(got-want) > 0.5 {
			t.Errorf("outcome %d: %.2f%% want %.1f%%", i, got, want)
		}
	}
}

// TestCoreJSONMatches asserts the compiled constants still match the shipped
// data/core.json.
func TestCoreJSONMatches(t *testing.T) {
	b, err := os.ReadFile("../../data/core.json")
	if err != nil {
		t.Fatalf("read core.json: %v", err)
	}
	var c struct {
		World struct {
			Size    float64 `json:"size"`
			TickHz  int     `json:"tick_hz"`
			Speed   float64 `json:"speed"`
			Aoi     float64 `json:"aoi"`
			AoiKeep float64 `json:"aoi_keep"`
			Near    float64 `json:"near"`
			Far     int     `json:"far_every"`
		} `json:"world"`
		Hotspot struct {
			Every  int     `json:"every_ticks"`
			Radius float64 `json:"radius"`
			Margin float64 `json:"margin"`
			Jump   float64 `json:"max_jump"`
		} `json:"hotspot"`
		Use struct {
			Cooldown int `json:"cooldown_ticks"`
			Reply    int `json:"reply_ticks"`
			Outcomes []struct {
				Weight uint32 `json:"weight"`
				Reward uint64 `json:"reward"`
			} `json:"outcomes"`
		} `json:"use"`
	}
	if err := json.Unmarshal(b, &c); err != nil {
		t.Fatalf("parse core.json: %v", err)
	}
	checks := []struct {
		name string
		got  float64
		want float64
	}{
		{"size", c.World.Size, WorldSize},
		{"tick_hz", float64(c.World.TickHz), TickHz},
		{"speed", c.World.Speed, Speed},
		{"aoi", c.World.Aoi, Aoi},
		{"aoi_keep", c.World.AoiKeep, AoiKeep},
		{"near", c.World.Near, Near},
		{"far_every", float64(c.World.Far), FarEvery},
		{"every_ticks", float64(c.Hotspot.Every), HotspotEvery},
		{"radius", c.Hotspot.Radius, HotspotRadius},
		{"margin", c.Hotspot.Margin, HotspotMargin},
		{"max_jump", c.Hotspot.Jump, HotspotJump},
		{"cooldown", float64(c.Use.Cooldown), UseCooldownTicks},
		{"reply", float64(c.Use.Reply), UseReplyTicks},
	}
	for _, c := range checks {
		if c.got != c.want {
			t.Errorf("%s: core.json %v, constant %v", c.name, c.got, c.want)
		}
	}
	if len(c.Use.Outcomes) != len(outcomeWeights) {
		t.Fatalf("outcomes: %d vs %d", len(c.Use.Outcomes), len(outcomeWeights))
	}
	for i, o := range c.Use.Outcomes {
		if o.Weight != outcomeWeights[i] || o.Reward != OutcomeRewards[i] {
			t.Errorf("outcome %d: json {%d %d} constants {%d %d}",
				i, o.Weight, o.Reward, outcomeWeights[i], OutcomeRewards[i])
		}
	}
}
