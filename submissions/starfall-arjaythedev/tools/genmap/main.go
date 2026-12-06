// genmap writes Starfall's core terrain map (docs/CORE.md -> Terrain):
//
//	go run ./tools/genmap > terrain.txt
//
// Layer 0 = on foot, layer 1 = hoverboard.
//
//	'1' dusty plains      on foot only
//	'2' lava channel      hoverboard only
//	'3' basalt bank/bridge both (where you kick your hoverboard on or off)
//	'0' rock spire        nobody
//
// It also checks the map rules (<= 20% blocked, every (cell, layer) state
// connected, no fully blocked 10x10 window) before printing.
package main

import (
	"bufio"
	"fmt"
	"math"
	"os"
)

const G = 400

type rng struct{ s uint64 }

func (r *rng) next() uint64 {
	r.s += 0x9E3779B97F4A7C15
	z := r.s
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	return z ^ (z >> 31)
}
func (r *rng) f() float64 { return float64(r.next()>>11) / float64(uint64(1)<<53) }

func main() {
	cells := make([]uint8, G*G)
	for i := range cells {
		cells[i] = 1
	}
	dist := make([]float64, G*G) // distance (cells) to the nearest lava centreline
	for i := range dist {
		dist[i] = 1e9
	}
	type river struct {
		vertical bool
		base     float64
		a1, f1   float64
		a2, f2   float64
		ph       float64
	}
	rivers := []river{
		{false, 95, 18, 1.7, 7, 5.3, 0.3},
		{false, 290, 22, 1.2, 9, 4.1, 2.1},
		{true, 140, 20, 1.5, 8, 4.7, 1.2},
		{true, 300, 16, 2.1, 6, 6.2, 4.0},
	}
	for r := 0; r < G; r++ {
		for c := 0; c < G; c++ {
			for _, rv := range rivers {
				along, across := float64(c), float64(r)
				if rv.vertical {
					along, across = float64(r), float64(c)
				}
				t := along / G * 2 * math.Pi
				centre := rv.base + rv.a1*math.Sin(rv.f1*t+rv.ph) + rv.a2*math.Sin(rv.f2*t+2*rv.ph)
				d := math.Abs(across - centre)
				if d < dist[r*G+c] {
					dist[r*G+c] = d
				}
			}
		}
	}
	for i, d := range dist {
		switch {
		case d <= 2.0:
			cells[i] = 2 // lava: hoverboards only
		case d <= 3.2:
			cells[i] = 3 // basalt bank
		}
	}
	// stone bridges every ~45 cells along each river: walkable and hoverable
	for _, rv := range rivers {
		for along := 20; along < G; along += 45 {
			for w := -1; w <= 1; w++ {
				a := along + w
				t := float64(a) / G * 2 * math.Pi
				centre := rv.base + rv.a1*math.Sin(rv.f1*t+rv.ph) + rv.a2*math.Sin(rv.f2*t+2*rv.ph)
				for k := -4; k <= 4; k++ {
					across := int(math.Round(centre)) + k
					if across < 0 || across >= G {
						continue
					}
					r, c := across, a
					if rv.vertical {
						r, c = a, across
					}
					if cells[r*G+c] != 1 {
						cells[r*G+c] = 3
					}
				}
			}
		}
	}
	// rock spires: small round clusters, kept away from the lava
	rn := &rng{0x57A2FA11}
	blocked := 0
	for tries := 0; tries < 20000 && blocked < G*G*45/1000; tries++ {
		cx, cy := int(rn.f()*G), int(rn.f()*G)
		rad := 1 + rn.f()*2.2
		ok := true
		for dy := -6; dy <= 6 && ok; dy++ {
			for dx := -6; dx <= 6; dx++ {
				x, y := cx+dx, cy+dy
				if x < 0 || y < 0 || x >= G || y >= G || cells[y*G+x] != 1 {
					ok = false
					break
				}
			}
		}
		if !ok {
			continue
		}
		for dy := -3; dy <= 3; dy++ {
			for dx := -3; dx <= 3; dx++ {
				if float64(dx*dx+dy*dy) <= rad*rad {
					cells[(cy+dy)*G+cx+dx] = 0
					blocked++
				}
			}
		}
	}
	if err := validate(cells); err != nil {
		fmt.Fprintln(os.Stderr, "map invalid:", err)
		os.Exit(1)
	}
	w := bufio.NewWriter(os.Stdout)
	for r := 0; r < G; r++ {
		for c := 0; c < G; c++ {
			w.WriteByte("0123456789abcdef"[cells[r*G+c]])
		}
		w.WriteByte('\n')
	}
	w.Flush()
	fmt.Fprintf(os.Stderr, "ok: %.2f%% blocked\n", 100*float64(blocked)/float64(G*G))
}

func validate(cells []uint8) error {
	blocked := 0
	for _, c := range cells {
		if c == 0 {
			blocked++
		}
	}
	if blocked*5 > len(cells) {
		return fmt.Errorf("%d blocked cells (> 20%%)", blocked)
	}
	for wy := 0; wy < G; wy += 10 {
		for wx := 0; wx < G; wx += 10 {
			open := false
			for r := wy; r < wy+10 && !open; r++ {
				for c := wx; c < wx+10; c++ {
					if cells[r*G+c] != 0 {
						open = true
						break
					}
				}
			}
			if !open {
				return fmt.Errorf("window at %d,%d fully blocked", wx, wy)
			}
		}
	}
	// BFS over (cell, layer) states, layers 0..1
	seen := make([]bool, 2*G*G)
	states := 0
	start := -1
	for i, c := range cells {
		for l := 0; l < 2; l++ {
			if c>>l&1 == 1 {
				states++
				if start < 0 {
					start = l*G*G + i
				}
			}
		}
	}
	q := []int{start}
	seen[start] = true
	reached := 0
	for len(q) > 0 {
		s := q[0]
		q = q[1:]
		reached++
		l, i := s/(G*G), s%(G*G)
		r, c := i/G, i%G
		nb := []int{}
		if c > 0 {
			nb = append(nb, i-1)
		}
		if c < G-1 {
			nb = append(nb, i+1)
		}
		if r > 0 {
			nb = append(nb, i-G)
		}
		if r < G-1 {
			nb = append(nb, i+G)
		}
		for _, j := range nb {
			if cells[j]>>l&1 == 1 && !seen[l*G*G+j] {
				seen[l*G*G+j] = true
				q = append(q, l*G*G+j)
			}
		}
		o := 1 - l
		if cells[i]>>o&1 == 1 && !seen[o*G*G+i] {
			seen[o*G*G+i] = true
			q = append(q, o*G*G+i)
		}
	}
	if reached != states {
		return fmt.Errorf("not connected: %d of %d states reached", reached, states)
	}
	return nil
}
