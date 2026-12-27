package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"xenofauna/internal/game"
	"xenofauna/internal/obs"
)

var version = "dev"

const defaultHeartbeat = 10 * time.Second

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

	metricsAddr, err := metricsAddress(os.Getenv("XF_METRICS"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "xenofauna: %v\n", err)
		os.Exit(2)
	}
	heartbeat, err := heartbeatInterval(os.Getenv("XF_HEARTBEAT"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "xenofauna: %v\n", err)
		os.Exit(2)
	}

	rec := obs.New(true)
	stopDump := obs.InstallSignalDump(rec, os.Stderr)
	defer stopDump()

	eng, err := game.New(game.Config{
		Host:  *host,
		Port:  uint16(*port),
		Ports: *ports,
		Seed:  *seed,
		Obs:   rec,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "xenofauna: %v\n", err)
		os.Exit(1)
	}

	stopHeartbeat := obs.RunHeartbeat(rec, heartbeat, os.Stderr)
	defer stopHeartbeat()

	if metricsAddr != "" {
		go func() {
			if err := rec.Serve(metricsAddr); err != nil && !errors.Is(err, http.ErrServerClosed) {
				fmt.Fprintf(os.Stderr, "xenofauna: metrics: %v\n", err)
			}
		}()
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	fmt.Fprintf(os.Stderr, "xenofauna %s: %s:%d-%d udp, seed %d\n",
		version, *host, *port, *port+*ports-1, *seed)
	if metricsAddr != "" {
		fmt.Fprintf(os.Stderr, "xenofauna: metrics on %s\n", metricsAddr)
	}
	if heartbeat > 0 {
		fmt.Fprintf(os.Stderr, "xenofauna: heartbeat every %s\n", heartbeat)
	}
	if err := eng.Run(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "xenofauna: %v\n", err)
		os.Exit(1)
	}
}

// metricsAddress parses XF_METRICS. Empty or "off" disables the listener.
func metricsAddress(v string) (string, error) {
	v = strings.TrimSpace(v)
	if v == "" || strings.EqualFold(v, "off") {
		return "", nil
	}
	if _, err := net.ResolveTCPAddr("tcp", v); err != nil {
		return "", fmt.Errorf("invalid XF_METRICS %q: %w", v, err)
	}
	return v, nil
}

// heartbeatInterval parses XF_HEARTBEAT. Empty defaults to 10s; "off", "0" or
// any zero duration disables the heartbeat.
func heartbeatInterval(v string) (time.Duration, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return defaultHeartbeat, nil
	}
	if strings.EqualFold(v, "off") {
		return 0, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return 0, fmt.Errorf("invalid XF_HEARTBEAT %q: %w", v, err)
	}
	if d < 0 {
		return 0, fmt.Errorf("invalid XF_HEARTBEAT %q: must not be negative", v)
	}
	return d, nil
}
