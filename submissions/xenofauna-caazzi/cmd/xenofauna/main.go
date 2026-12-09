package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"xenofauna/internal/game"
)

var version = "dev"

func main() {
	port := flag.Int("port", 7000, "first UDP port; binds port through port+ports-1")
	ports := flag.Int("ports", 16, "number of UDP sockets to bind")
	host := flag.String("host", "0.0.0.0", "bind address")
	seed := flag.Uint64("seed", 42, "hotspot and USE seed")
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println("xenofauna", version)
		return
	}
	if *port < 1 || *port > 65535 || *ports < 1 || *port+*ports-1 > 65535 {
		fmt.Fprintln(os.Stderr, "xenofauna: invalid port range")
		os.Exit(2)
	}

	eng, err := game.New(game.Config{
		Host:  *host,
		Port:  uint16(*port),
		Ports: *ports,
		Seed:  *seed,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "xenofauna: %v\n", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	fmt.Fprintf(os.Stderr, "xenofauna %s: %s:%d-%d udp, seed %d\n",
		version, *host, *port, *port+*ports-1, *seed)
	if err := eng.Run(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "xenofauna: %v\n", err)
		os.Exit(1)
	}
}
