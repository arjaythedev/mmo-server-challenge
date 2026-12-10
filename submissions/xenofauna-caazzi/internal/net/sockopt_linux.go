//go:build linux

package net

import (
	"net"
	"syscall"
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
		_ = syscall.SetsockoptInt(int(fd), syscall.IPPROTO_IP, syscall.IP_MTU_DISCOVER, syscall.IP_PMTUDISC_DO)
	})
}
