//go:build linux && amd64

package net

import (
	"math/bits"
	"syscall"
	"testing"
	"time"

	"xenofauna/internal/obs"
)

func TestRawSockaddrParse(t *testing.T) {
	sa := syscall.RawSockaddrInet4{
		Family: syscall.AF_INET,
		Port:   bits.ReverseBytes16(48001),
		Addr:   [4]byte{203, 0, 113, 51},
	}
	got := parseRawSockaddr4(&sa, uint32(sizeofRawSockaddrInet4))
	want := addr4{ip: [4]byte{203, 0, 113, 51}, port: 48001, ok: true}
	if got != want {
		t.Fatalf("parsed raw sockaddr = %+v, want %+v", got, want)
	}
	if parseRawSockaddr4(&sa, uint32(sizeofRawSockaddrInet4-1)).ok {
		t.Fatal("short sockaddr parsed as valid")
	}
	badFamily := sa
	badFamily.Family = syscall.AF_INET6
	if parseRawSockaddr4(&badFamily, uint32(sizeofRawSockaddrInet4)).ok {
		t.Fatal("non-IPv4 family parsed as valid")
	}
}

func TestRawBatchParseDataNoAllocs(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	addr := testAddr("203.0.113.51", 48001)
	sock := &socket{server: s, out: newOutQueue(8)}
	sess := newSession(1, addr, sock, 1, testNow)
	sess.obs = s.obs
	s.sessions[1] = sess

	call := 0
	s.now = func() time.Time {
		call++
		return testNow.Add(time.Duration(call) * 2 * time.Second)
	}
	d := encodeClientData(1, 0, 0, 1, nil, nil, 0)

	var r rawReadState
	r.init()
	copy(r.msgs[0].buf, d)
	r.hdrs[0].Len = uint32(len(d))
	r.hdrs[0].Hdr.Namelen = uint32(sizeofRawSockaddrInet4)
	r.addrs[0] = syscall.RawSockaddrInet4{
		Family: syscall.AF_INET,
		Port:   bits.ReverseBytes16(uint16(addr.Port)),
		Addr:   [4]byte{203, 0, 113, 51},
	}

	r.parse(1)
	s.processReadBatch(sock, r.msgs, 1)
	if got := r.msgs[0].addr; !got.equal(addr4FromUDPAddr(addr)) {
		t.Fatalf("raw batch parsed source = %+v, want %+v", got, addr4FromUDPAddr(addr))
	}

	allocs := testing.AllocsPerRun(1000, func() {
		r.parse(1)
		s.processReadBatch(sock, r.msgs, 1)
	})
	if allocs != 0 {
		t.Fatalf("raw batch DATA path allocates %.2f objects per datagram, want 0", allocs)
	}
}
