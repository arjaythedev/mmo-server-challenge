package net

import (
	"errors"
	"net"
	"syscall"
	"time"

	"golang.org/x/net/ipv4"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

// gsoSegmentSize is the logical UDP datagram size used by GSO. Every
// non-final segment in a GSO message is zero-padded to this size; the kernel
// splits the payload into ceil(len/gsoSegmentSize) datagrams.
const gsoSegmentSize = proto.DgramMax

// gsoMaxSegs caps one GSO message. 40 * 1400 = 56,000 bytes stays below the
// 64 KiB UDP payload ceiling and matches the reference server's batching.
const gsoMaxSegs = 40

// gsoGroup is one sendmmsg message planned from a run of consecutive outbound
// datagrams. A multi group carries several logical DATA datagrams coalesced
// into sock.gsoBuf; a singleton points at the original data slice.
type gsoGroup struct {
	first int // index into the planned rest slice of the first datagram
	count int // number of logical datagrams in this message
	multi bool
	data  []byte // singleton: original data; multi: padded payload in gsoBuf
}

// gsoEligible reports whether d may be coalesced with a neighbour. Only DATA
// datagrams within the transport limit and with a real destination qualify.
func gsoEligible(d outbound) bool {
	return d.addr != nil && len(d.data) > 0 && len(d.data) <= proto.DgramMax && d.data[0] == proto.KData
}

// sameDest compares two destination addresses without allocating. The pointer
// fast path covers the common case where sessions share their address value;
// otherwise IPv4 and port must match. Nil addresses never match.
func sameDest(a, b *net.UDPAddr) bool {
	if a == nil || b == nil {
		return false
	}
	if a == b {
		return true
	}
	if a.Port != b.Port || a.Zone != b.Zone {
		return false
	}
	a4 := a.IP.To4()
	b4 := b.IP.To4()
	if a4 == nil || b4 == nil {
		return false
	}
	return a4[0] == b4[0] && a4[1] == b4[1] && a4[2] == b4[2] && a4[3] == b4[3]
}

// planGSO groups rest in FIFO order. Consecutive eligible DATA datagrams to
// the same destination coalesce up to gsoMaxSegs; everything else becomes a
// singleton message. The returned slice and every multi group's data alias
// writer-owned socket scratch and stay valid until the next planGSO call.
func planGSO(sock *socket, rest []outbound) []gsoGroup {
	groups := sock.gsoPlan[:0]
	if cap(groups) < len(rest) {
		groups = make([]gsoGroup, 0, len(rest))
	}
	need := len(rest) * gsoSegmentSize
	if cap(sock.gsoBuf) < need {
		sock.gsoBuf = make([]byte, 0, need)
	}
	buf := sock.gsoBuf[:0]
	for i := 0; i < len(rest); {
		d := rest[i]
		if !gsoEligible(d) {
			groups = append(groups, gsoGroup{first: i, count: 1, data: d.data})
			i++
			continue
		}
		j := i + 1
		for j < len(rest) && j-i < gsoMaxSegs && gsoEligible(rest[j]) && sameDest(d.addr, rest[j].addr) {
			j++
		}
		if j-i == 1 {
			groups = append(groups, gsoGroup{first: i, count: 1, data: d.data})
			i = j
			continue
		}
		start := len(buf)
		for k := i; k < j; k++ {
			dd := rest[k].data
			buf = append(buf, dd...)
			if k < j-1 {
				pad := gsoSegmentSize - len(dd)
				if pad > 0 {
					old := len(buf)
					buf = buf[:old+pad]
					clear(buf[old:])
				}
			}
		}
		groups = append(groups, gsoGroup{first: i, count: j - i, multi: true, data: buf[start:]})
		i = j
	}
	sock.gsoBuf = buf
	sock.gsoPlan = groups
	return groups
}

// gsoUnsupported reports whether err is a kernel rejection of UDP_SEGMENT.
// It unwraps *net.OpError through errors.Is.
func gsoUnsupported(err error) bool {
	return errors.Is(err, syscall.EINVAL) ||
		errors.Is(err, syscall.EOPNOTSUPP) ||
		errors.Is(err, syscall.ENOPROTOOPT) ||
		errors.Is(err, syscall.EIO) ||
		errors.Is(err, syscall.EMSGSIZE)
}

// writeBatchCoreGSO is the UDP GSO send path. It groups logical datagrams
// into at most sendBatchMax messages, sends them with one WriteBatch per
// attempt, charges counters in logical datagrams and kernel bytes (including
// zero padding), and falls back to plain messages if the kernel rejects GSO.
func (s *Server) writeBatchCoreGSO(sock *socket, pkts []outbound, send func([]ipv4.Message, int) (int, error), writeObs *obs.Observer, rec *obs.Recorder, start time.Time) time.Time {
	off := 0
	var datagrams, bytes, writeErrors, wouldBlocks uint64
	var lastEnd time.Time
	timed := writeObs != nil || rec != nil
	attempts := 0
	plainFallback := false
	for off < len(pkts) && attempts < 3 && sock.gso {
		rest := pkts[off:]
		groups := planGSO(sock, rest)
		if len(sock.msgs) < len(groups) {
			sock.msgs = make([]ipv4.Message, len(groups))
		}
		if len(sock.bufs) < len(groups) {
			sock.bufs = make([][1][]byte, len(groups))
		}
		msgs := sock.msgs[:len(groups)]
		hasGSO := false
		for i := range groups {
			g := &groups[i]
			sock.bufs[i][0] = g.data
			msgs[i].Buffers = sock.bufs[i][:]
			msgs[i].Addr = rest[g.first].addr
			if g.multi {
				msgs[i].OOB = gsoOOB()
				hasGSO = true
			} else {
				msgs[i].OOB = nil
			}
			msgs[i].N = 0
			msgs[i].NN = 0
		}
		attempts++
		var n int
		var err error
		if timed {
			sendStart := start
			if sendStart.IsZero() {
				sendStart = time.Now()
			}
			n, err = send(msgs, 0)
			lastEnd = time.Now()
			us := uint64(lastEnd.Sub(sendStart) / time.Microsecond)
			if writeObs != nil {
				writeObs.ObserveSendSyscall(us)
			} else {
				rec.ObserveSendSyscall(us)
			}
			start = time.Time{}
		} else {
			n, err = send(msgs, 0)
		}
		if n > len(groups) {
			n = len(groups)
		}
		if n < 0 {
			n = 0
		}
		if n > 0 {
			lastGroup := groups[n-1]
			off += lastGroup.first + lastGroup.count
			for i := 0; i < n; i++ {
				datagrams += uint64(groups[i].count)
				bytes += uint64(len(groups[i].data))
			}
		}
		if err == nil {
			continue
		}
		writeErrors++
		if hasGSO && gsoUnsupported(err) {
			sock.gso = false
			plainFallback = true
			break
		}
		if !errors.Is(err, syscall.EAGAIN) && !errors.Is(err, syscall.EWOULDBLOCK) {
			if hasGSO {
				// Drain the rest of this batch as plain messages without
				// permanently disabling GSO for a transient error.
				plainFallback = true
			}
			break
		}
		wouldBlocks++
		time.Sleep(100 * time.Microsecond)
	}
	if (!sock.gso || plainFallback) && off < len(pkts) {
		// The kernel rejected GSO or a GSO-bearing send failed. Deliver every
		// unsent logical datagram as an individual plain message, preserving
		// order and original bytes.
		fallbackAttempts := 0
		for off < len(pkts) && fallbackAttempts < 3 {
			rest := pkts[off:]
			count := len(rest)
			if count > sendBatchMax {
				count = sendBatchMax
			}
			if len(sock.msgs) < count {
				sock.msgs = make([]ipv4.Message, count)
			}
			if len(sock.bufs) < count {
				sock.bufs = make([][1][]byte, count)
			}
			msgs := sock.msgs[:count]
			for i := 0; i < count; i++ {
				sock.bufs[i][0] = rest[i].data
				msgs[i].Buffers = sock.bufs[i][:]
				msgs[i].OOB = nil
				msgs[i].Addr = rest[i].addr
				msgs[i].N = 0
				msgs[i].NN = 0
			}
			fallbackAttempts++
			var n int
			var err error
			if timed {
				sendStart := start
				if sendStart.IsZero() {
					sendStart = time.Now()
				}
				n, err = send(msgs, 0)
				lastEnd = time.Now()
				us := uint64(lastEnd.Sub(sendStart) / time.Microsecond)
				if writeObs != nil {
					writeObs.ObserveSendSyscall(us)
				} else {
					rec.ObserveSendSyscall(us)
				}
				start = time.Time{}
			} else {
				n, err = send(msgs, 0)
			}
			if n > count {
				n = count
			}
			if n < 0 {
				n = 0
			}
			for i := 0; i < n; i++ {
				datagrams++
				bytes += uint64(len(rest[i].data))
			}
			off += n
			if err == nil {
				continue
			}
			writeErrors++
			if !errors.Is(err, syscall.EAGAIN) && !errors.Is(err, syscall.EWOULDBLOCK) {
				break
			}
			wouldBlocks++
			time.Sleep(100 * time.Microsecond)
		}
	}
	if datagrams > 0 {
		s.obs.Add(obs.CounterDatagramsOut, datagrams)
	}
	if bytes > 0 {
		s.obs.Add(obs.CounterBytesOut, bytes)
	}
	if writeErrors > 0 {
		s.obs.Add(obs.CounterWriteErrors, writeErrors)
	}
	if wouldBlocks > 0 {
		s.obs.Add(obs.CounterWouldBlock, wouldBlocks)
	}
	if off < len(pkts) {
		s.obs.Add(obs.CounterSendDrops, uint64(len(pkts)-off))
	}
	return lastEnd
}
