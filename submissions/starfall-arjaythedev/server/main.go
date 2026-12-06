package main

// Starfall Prospectors server.
//
//   HOTSPOT_SEED=42 ./starfall-server --port 7000 --ports 16 --terrain terrain.txt
//
// Binds UDP ports PORT..PORT+15 and speaks the challenge's core contract
// (docs/CORE.md) plus Starfall's own extension messages (0xA0-0xA3).

import (
	"flag"
	"log"
	"os"
	"runtime/debug"
	"strconv"
)

func main() {
	defPort := 7000
	if v, err := strconv.Atoi(os.Getenv("PORT")); err == nil {
		defPort = v
	}
	port := flag.Int("port", defPort, "first UDP port")
	nports := flag.Int("ports", 16, "number of UDP ports")
	bind := flag.String("bind", "0.0.0.0", "bind address")
	terrain := flag.String("terrain", "terrain.txt", "core terrain map ('none' = open world)")
	flag.Parse()

	seed, err := strconv.ParseUint(os.Getenv("HOTSPOT_SEED"), 10, 64)
	if err != nil {
		log.Printf("HOTSPOT_SEED unset or invalid (%q): using 0", os.Getenv("HOTSPOT_SEED"))
		seed = 0
	}
	m := OpenMap()
	if *terrain != "none" {
		m, err = LoadMap(*terrain)
		if err != nil {
			log.Fatalf("terrain: %v", err)
		}
	}
	// fewer, larger GC cycles: the tick loop allocates little per player
	debug.SetGCPercent(400)

	n, err := StartNet(*bind, *port, *nports)
	if err != nil {
		log.Fatalf("udp: %v", err)
	}
	log.Printf("starfall: UDP %s:%d-%d, hotspot seed %d, terrain %s", *bind, *port, *port+*nports-1, seed, *terrain)
	NewGame(n, m, seed).Run()
}
