//go:build linux

package net

import (
	"os"
	"strconv"
	"strings"
	"syscall"
	"testing"

	"xenofauna/internal/obs"
)

func readSysctlInt(t *testing.T, path string) int {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("cannot read %s: %v", path, err)
	}
	n, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	return n
}

func TestSocketBufferRequestsFollowKernelCap(t *testing.T) {
	srv, err := New(Config{Host: "127.0.0.1", Port: 0, Ports: 1, Obs: obs.New(false)})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer srv.closeSockets()

	raw, err := srv.sockets[0].conn.SyscallConn()
	if err != nil {
		t.Fatalf("SyscallConn: %v", err)
	}
	var rcvbuf, sndbuf int
	var sockErr error
	if err := raw.Control(func(fd uintptr) {
		rcvbuf, sockErr = syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_RCVBUF)
		if sockErr != nil {
			return
		}
		sndbuf, sockErr = syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_SNDBUF)
	}); err != nil {
		t.Fatalf("Control: %v", err)
	}
	if sockErr != nil {
		t.Fatalf("GetsockoptInt: %v", sockErr)
	}

	// Linux clamps the requested buffer to the sysctl ceiling and doubles the
	// value it reports back. Assert the server asks for the configured size,
	// not the old 4 MiB / 1 MiB pair, up to the host's ceiling.
	rmax := readSysctlInt(t, "/proc/sys/net/core/rmem_max")
	wmax := readSysctlInt(t, "/proc/sys/net/core/wmem_max")
	wantRcv := 2 * min(socketReadBuffer, rmax)
	wantSnd := 2 * min(socketWriteBuffer, wmax)
	if rcvbuf < wantRcv {
		t.Fatalf("SO_RCVBUF = %d, want at least %d (request %d, rmem_max %d)", rcvbuf, wantRcv, socketReadBuffer, rmax)
	}
	if sndbuf < wantSnd {
		t.Fatalf("SO_SNDBUF = %d, want at least %d (request %d, wmem_max %d)", sndbuf, wantSnd, socketWriteBuffer, wmax)
	}
	if socketReadBuffer < 8<<20 || socketWriteBuffer < 8<<20 {
		t.Fatalf("socket buffer requests too small: read=%d write=%d", socketReadBuffer, socketWriteBuffer)
	}
}
