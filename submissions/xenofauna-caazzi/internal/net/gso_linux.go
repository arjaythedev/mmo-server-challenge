//go:build linux && amd64

package net

import (
	"encoding/binary"
	"syscall"
	"unsafe"
)

// UDP_SEGMENT cmsg constants from linux/udp.h. They are defined here instead
// of relying on syscall, which does not export UDP_SEGMENT on every Go
// release.
const (
	gsoLevelUDP        = 17 // SOL_UDP
	gsoTypeUDP_SEGMENT = 103
)

// gsoCmsg is the immutable UDP_SEGMENT control message shared by every GSO
// send. The native cmsghdr layout on linux/amd64 is 16 bytes; the uint16
// segment size follows at CmsgLen(0).
var gsoCmsg = func() []byte {
	b := make([]byte, syscall.CmsgSpace(2))
	hdr := (*syscall.Cmsghdr)(unsafe.Pointer(&b[0]))
	hdr.Len = uint64(syscall.CmsgLen(2))
	hdr.Level = gsoLevelUDP
	hdr.Type = gsoTypeUDP_SEGMENT
	binary.LittleEndian.PutUint16(b[syscall.CmsgLen(0):], uint16(gsoSegmentSize))
	return b
}()

// gsoSupported reports whether this build can issue UDP_SEGMENT sends. The
// kernel may still reject GSO at runtime; the send path falls back to plain
// datagrams on EINVAL/EOPNOTSUPP/ENOPROTOOPT.
func gsoSupported() bool { return true }

// gsoOOB returns the shared OOB control-message slice for a GSO send.
func gsoOOB() []byte { return gsoCmsg }
