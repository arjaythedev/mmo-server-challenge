//go:build !linux || !amd64

package net

import (
	"net"
	"syscall"
)

// rawReadState is a no-op on platforms that keep the ipv4.PacketConn.ReadBatch
// fallback path. The msgs field keeps the shared readLoop code compiling.
type rawReadState struct {
	msgs      []readMessage
	boundRead func(uintptr) bool
}

func (r *rawReadState) init() {}

func (r *rawReadState) read(_ uintptr) (int, error) {
	return 0, syscall.ENOSYS
}

func (r *rawReadState) result() (int, error) {
	return 0, syscall.ENOSYS
}

func setupRawRead(*net.UDPConn, *socket) syscall.RawConn {
	return nil
}
