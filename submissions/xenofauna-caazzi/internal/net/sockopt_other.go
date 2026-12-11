//go:build !linux

package net

import "net"

// tuneSocket is a no-op outside Linux, where the local socket options differ.
func tuneSocket(*net.UDPConn) {}
