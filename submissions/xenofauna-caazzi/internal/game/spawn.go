package game

import "xenofauna/internal/sim"

// spawnMargin keeps hash-selected spawns inside the walkable world and away
// from the exact border. The spawn point for id 1 stays at the map center so
// the lander and starter grazer share the opening position.
const spawnMargin = 100.0

// spawnFor returns the deterministic wide spawn for a player id. Every id
// other than 1 hashes independently into the margin box, so thousands of
// joiners spread uniformly over the world instead of clustering in a center
// spiral. It depends only on immutable seed and id, which lets a transport
// reader compute the WELCOME position without touching the single-threaded
// world; the same id and seed always produce bit-identical float32
// coordinates, and World.Add clamps them and assigns layer 0.
//
// A terrain map is not part of this tree. If one is added later, reject
// samples whose cell forbids layer 0 and advance the same deterministic RNG
// before falling back to a legal cell.
func spawnFor(seed uint64, id uint32) (x, y float32) {
	if id == 1 {
		return 5000, 5000
	}
	rng := sim.SplitMix64{State: seed ^ (uint64(id) * 0x9E3779B97F4A7C15)}
	span := float64(sim.WorldSize) - 2*spawnMargin
	x = float32(spawnMargin + span*rng.F64())
	y = float32(spawnMargin + span*rng.F64())
	return x, y
}
