//go:build linux && amd64

package net

import (
	"errors"
	"math/bits"
	"net"
	"runtime"
	"syscall"
	"unsafe"
)

// linuxMmsghdr mirrors struct mmsghdr from the Linux x86_64 ABI:
//
//	struct mmsghdr {
//	    struct msghdr msg_hdr;
//	    unsigned int  msg_len;
//	};
//
// syscall.Msghdr already matches struct msghdr on linux/amd64; the explicit
// trailing padding matches the 8-byte struct alignment.
type linuxMmsghdr struct {
	Hdr syscall.Msghdr
	Len uint32
	_   [4]byte
}

const (
	sizeofMsghdr           = int(unsafe.Sizeof(syscall.Msghdr{}))
	sizeofMmsghdr          = int(unsafe.Sizeof(linuxMmsghdr{}))
	sizeofRawSockaddrInet4 = int(unsafe.Sizeof(syscall.RawSockaddrInet4{}))
	offsetMmsghdrLen       = int(unsafe.Offsetof(linuxMmsghdr{}.Len))
	offsetMsghdrName       = int(unsafe.Offsetof(syscall.Msghdr{}.Name))
	offsetMsghdrIov        = int(unsafe.Offsetof(syscall.Msghdr{}.Iov))
	offsetMsghdrFlags      = int(unsafe.Offsetof(syscall.Msghdr{}.Flags))
	offsetMmsghdrHdr       = int(unsafe.Offsetof(linuxMmsghdr{}.Hdr))
)

// These zero-length array checks fail to compile if the Go struct layout ever
// drifts from the Linux amd64 ABI expected by the recvmmsg syscall.
var (
	_ [sizeofMsghdr - 56]byte
	_ [56 - sizeofMsghdr]byte
	_ [sizeofMmsghdr - 64]byte
	_ [64 - sizeofMmsghdr]byte
	_ [sizeofRawSockaddrInet4 - 16]byte
	_ [16 - sizeofRawSockaddrInet4]byte
	_ [0 - offsetMmsghdrHdr]byte
	_ [offsetMmsghdrHdr - 0]byte
	_ [offsetMmsghdrLen - 56]byte
	_ [56 - offsetMmsghdrLen]byte
	_ [0 - offsetMsghdrName]byte
	_ [offsetMsghdrName - 0]byte
	_ [offsetMsghdrIov - 16]byte
	_ [16 - offsetMsghdrIov]byte
	_ [offsetMsghdrFlags - 48]byte
	_ [48 - offsetMsghdrFlags]byte
)

// rawReadState is the reader-owned scratch for a raw Linux recvmmsg batch.
// The msghdr pointers into addrs/iovecs and the iovec pointers into the message
// buffers are set up once and stay stable for the life of the socket. Only the
// reader goroutine touches this state.
type rawReadState struct {
	msgs   []readMessage
	iovecs []syscall.Iovec
	hdrs   []linuxMmsghdr
	addrs  []syscall.RawSockaddrInet4

	// boundRead is initialized once so RawConn.Read does not allocate a closure
	// on every batch.
	boundRead func(uintptr) bool
	batchN    int
	batchErr  error
}

// setupRawRead enables the zero-allocation recvmmsg path on linux/amd64.
func setupRawRead(conn *net.UDPConn, sock *socket) syscall.RawConn {
	raw, err := conn.SyscallConn()
	if err != nil {
		return nil
	}
	sock.rawRead.init()
	return raw
}

func (r *rawReadState) init() {
	backing := make([]byte, readBatchMax*readBufSize)
	r.msgs = make([]readMessage, readBatchMax)
	r.iovecs = make([]syscall.Iovec, readBatchMax)
	r.hdrs = make([]linuxMmsghdr, readBatchMax)
	r.addrs = make([]syscall.RawSockaddrInet4, readBatchMax)
	for i := 0; i < readBatchMax; i++ {
		buf := backing[i*readBufSize : (i+1)*readBufSize]
		r.msgs[i].buf = buf
		r.iovecs[i] = syscall.Iovec{Base: unsafe.SliceData(buf), Len: readBufSize}
		h := &r.hdrs[i]
		h.Hdr.Name = (*byte)(unsafe.Pointer(&r.addrs[i]))
		h.Hdr.Namelen = uint32(sizeofRawSockaddrInet4)
		h.Hdr.Iov = &r.iovecs[i]
		h.Hdr.Iovlen = 1
	}
	r.boundRead = r.readCallback
}

// result returns the outcome of the last RawConn.Read callback.
func (r *rawReadState) result() (int, error) {
	return r.batchN, r.batchErr
}

// readCallback runs inside RawConn.Read. EAGAIN asks the netpoller to wait
// for readiness; any other result completes the callback.
func (r *rawReadState) readCallback(fd uintptr) bool {
	r.batchN, r.batchErr = r.read(fd)
	if r.batchErr != nil {
		if errors.Is(r.batchErr, syscall.EAGAIN) || errors.Is(r.batchErr, syscall.EWOULDBLOCK) {
			return false
		}
	}
	return true
}

// prepare resets the per-call kernel inputs and output lengths.
func (r *rawReadState) prepare() {
	for i := range r.hdrs {
		h := &r.hdrs[i]
		h.Hdr.Namelen = uint32(sizeofRawSockaddrInet4)
		h.Hdr.Flags = 0
		h.Hdr.Controllen = 0
		h.Len = 0
		r.addrs[i] = syscall.RawSockaddrInet4{}
	}
}

// parse converts the first count kernel results into the compact readMessage
// form. It is separate from the syscall so tests can exercise it directly.
func (r *rawReadState) parse(count int) {
	for i := 0; i < count; i++ {
		h := &r.hdrs[i]
		m := &r.msgs[i]
		m.n = int(h.Len)
		m.addr = parseRawSockaddr4(&r.addrs[i], h.Hdr.Namelen)
	}
}

// read performs one nonblocking recvmmsg call.
func (r *rawReadState) read(fd uintptr) (int, error) {
	for {
		r.prepare()
		n, _, errno := syscall.Syscall6(
			syscall.SYS_RECVMMSG,
			fd,
			uintptr(unsafe.Pointer(&r.hdrs[0])),
			uintptr(len(r.hdrs)),
			uintptr(syscall.MSG_DONTWAIT),
			0,
			0,
		)
		if errno == syscall.EINTR {
			continue
		}
		if errno != 0 {
			return 0, errno
		}
		count := int(n)
		r.parse(count)
		runtime.KeepAlive(r)
		return count, nil
	}
}

// parseRawSockaddr4 converts the kernel's sockaddr_in into a compact source.
// sockaddr_in.sin_port is stored in network byte order; linux/amd64 is
// little-endian, so reverse the native uint16.
func parseRawSockaddr4(sa *syscall.RawSockaddrInet4, namelen uint32) addr4 {
	if namelen < uint32(sizeofRawSockaddrInet4) || sa.Family != syscall.AF_INET {
		return addr4{}
	}
	return addr4{
		ip:   sa.Addr,
		port: bits.ReverseBytes16(sa.Port),
		ok:   true,
	}
}
