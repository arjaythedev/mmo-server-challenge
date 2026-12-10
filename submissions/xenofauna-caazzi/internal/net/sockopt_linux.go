//go:build linux

package net

import (
	"net"

	"golang.org/x/sys/unix"
)

// tuneSocket sets DF on the bound UDP socket. Every datagram is capped at
// 1,400 bytes, so fragmentation has no legitimate use, and DF skips IP ID
// generation on the send path.
func tuneSocket(conn *net.UDPConn) {
	raw, err := conn.SyscallConn()
	if err != nil {
		return
	}
	_ = raw.Control(func(fd uintptr) {
		_ = unix.SetsockoptInt(int(fd), unix.IPPROTO_IP, unix.IP_MTU_DISCOVER, unix.IP_PMTUDISC_DO)
	})
}
