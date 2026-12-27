package net

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"time"

	"xenofauna/internal/obs"
)

// addr4 is a compact IPv4 source address and port. The DATA fast path compares
// it directly with the session address and never builds a *net.UDPAddr.
type addr4 struct {
	ip   [4]byte
	port uint16
	ok   bool
}

// addr4FromUDPAddr converts a net.UDPAddr to a compact IPv4 source. It returns
// the zero value for a nil or non-IPv4 address.
func addr4FromUDPAddr(addr *net.UDPAddr) addr4 {
	if addr == nil || addr.Port < 0 || addr.Port > 0xffff {
		return addr4{}
	}
	ip4 := addr.IP.To4()
	if ip4 == nil {
		return addr4{}
	}
	var a addr4
	copy(a.ip[:], ip4)
	a.port = uint16(addr.Port)
	a.ok = true
	return a
}

// addr4FromAddrPort converts a netip.AddrPort from ReadFromUDPAddrPort without
// allocating an address object.
func addr4FromAddrPort(ap netip.AddrPort) addr4 {
	if !ap.IsValid() {
		return addr4{}
	}
	ip := ap.Addr().Unmap()
	if !ip.Is4() {
		return addr4{}
	}
	return addr4{ip: ip.As4(), port: ap.Port(), ok: true}
}

// addr4FromNetAddr converts the address attached to a fallback ipv4.Message.
func addr4FromNetAddr(addr net.Addr) addr4 {
	if a, ok := addr.(*net.UDPAddr); ok {
		return addr4FromUDPAddr(a)
	}
	return addr4{}
}

// udpAddr materializes a *net.UDPAddr for the rare handshake/reply paths.
func (a addr4) udpAddr() *net.UDPAddr {
	if !a.ok {
		return nil
	}
	ip := make(net.IP, net.IPv4len)
	copy(ip, a.ip[:])
	return &net.UDPAddr{IP: ip, Port: int(a.port)}
}

// equal compares two parsed IPv4 sources. Invalid addresses never compare
// equal, matching the old nil-address rejection.
func (a addr4) equal(b addr4) bool {
	return a.ok && b.ok && a.ip == b.ip && a.port == b.port
}

// readMessage is one datagram returned by a receive batch. Both the raw
// recvmmsg path and the ipv4.ReadBatch fallback fill this compact form, so the
// common processing code never has to allocate a per-datagram UDPAddr.
type readMessage struct {
	buf  []byte
	n    int
	addr addr4
}

// readRawBatch waits for socket readiness through the syscall RawConn poller,
// then tries a nonblocking recvmmsg call in the callback. A would-block result
// returns false so RawConn waits for netpoll readiness or close/cancel.
func (s *Server) readRawBatch(sock *socket) (int, error) {
	if err := sock.rawConn.Read(sock.rawRead.boundRead); err != nil {
		return 0, err
	}
	return sock.rawRead.result()
}

// readRawBatchLoop drains up to readBatchMax datagrams per recvmmsg call.
// Error handling and backoff match readBatchLoop and the single-datagram loop.
func (s *Server) readRawBatchLoop(ctx context.Context, sock *socket) {
	if sock.readObs == nil {
		sock.readObs = s.obs.Observer()
	}
	readObs := sock.readObs
	var readStart time.Time
	for {
		if readObs != nil && readStart.IsZero() {
			readStart = time.Now()
		}
		n, err := s.readRawBatch(sock)
		var readEnd time.Time
		if readObs != nil {
			readEnd = time.Now()
			readObs.ObserveReadSyscall(uint64(readEnd.Sub(readStart) / time.Microsecond))
		}
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return
			}
			s.obs.Add(obs.CounterReadErrors, 1)
			select {
			case <-ctx.Done():
				return
			case <-time.After(10 * time.Millisecond):
			}
			readStart = time.Time{}
			continue
		}
		if readObs != nil {
			readStart = s.processReadBatchTimed(sock, readObs, sock.rawRead.msgs, n, readEnd)
		} else {
			s.processReadBatchOn(sock, sock.rawRead.msgs, n)
		}
	}
}

// processReadBatch handles n datagrams returned by one receive batch and adds
// the aggregate counters once per batch instead of once per datagram. A
// zero-length message is skipped without counting; a nil or malformed source
// address counts as a read error.
func (s *Server) processReadBatch(sock *socket, msgs []readMessage, n int) {
	readObs := sock.readObs
	if readObs == nil {
		if s.obs == nil || !s.obs.Enabled() {
			s.processReadBatchOn(sock, msgs, n)
			return
		}
		start := time.Now()
		s.processReadBatchOn(sock, msgs, n)
		s.obs.ObserveReadProcess(uint64(time.Since(start) / time.Microsecond))
		return
	}
	start := time.Now()
	s.processReadBatchOn(sock, msgs, n)
	readObs.ObserveReadProcess(uint64(time.Since(start) / time.Microsecond))
}

// processReadBatchTimed processes one receive batch and records ReadProcess
// from start, which is the timestamp taken after the receive call, returning
// its completion timestamp for reuse as the next read start.
func (s *Server) processReadBatchTimed(sock *socket, readObs *obs.Observer, msgs []readMessage, n int, start time.Time) time.Time {
	s.processReadBatchOn(sock, msgs, n)
	end := time.Now()
	readObs.ObserveReadProcess(uint64(end.Sub(start) / time.Microsecond))
	return end
}

// processReadBatchOn handles the batch and adds the aggregate counters once
// per batch without reading the clock.
func (s *Server) processReadBatchOn(sock *socket, msgs []readMessage, n int) {
	var datagrams, bytes, readErrors uint64
	for i := 0; i < n; i++ {
		m := &msgs[i]
		if m.n == 0 {
			continue
		}
		if !m.addr.ok || m.n < 0 || m.n > len(m.buf) {
			readErrors++
			continue
		}
		datagrams++
		bytes += uint64(m.n)
		s.handleDatagram(sock, m.addr, m.buf[:m.n])
	}
	if readErrors > 0 {
		s.obs.Add(obs.CounterReadErrors, readErrors)
	}
	if datagrams > 0 {
		s.obs.Add(obs.CounterDatagramsIn, datagrams)
	}
	if bytes > 0 {
		s.obs.Add(obs.CounterBytesIn, bytes)
	}
}
