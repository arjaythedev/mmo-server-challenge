package main

// UDP transport (docs/PROTOCOL.md -> UDP transport).
//
// One reader goroutine per port owns that socket's sessions: handshakes,
// acks, in-order delivery of reliable client messages, frame validation and
// timeouts. Parsed client messages go to a per-port inbox that the game loop
// drains once per tick. Sending happens on the game's fan-out workers, which
// pack each player's tick (reliable messages first, then STATE, then
// TICK_END) into <= 1,400-byte datagrams.

import (
	"crypto/rand"
	"encoding/binary"
	"hash/maphash"
	"log"
	"net"
	"net/netip"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

const (
	kHello     = 1
	kChallenge = 2
	kConnect   = 3
	kAccept    = 4
	kData      = 5
	kBye       = 6

	DgramMax   = 1400
	RelMax     = 1300
	DataHdr    = 21
	NsegAt     = 18
	RelHdr     = 6
	HelloMin   = 32
	ResendTick = 5 // resend an unacked reliable message after 250 ms
	IdleTO     = 5 * time.Second
	MaxBacklog = 512 << 10
	never      = ^uint32(0)
)

type relOut struct {
	seq  uint32
	body []byte
	sent uint32 // tick last sent, never = not yet
}

type Session struct {
	id    uint32
	addr  netip.AddrPort
	sock  *net.UDPConn
	nonce uint64

	mu       sync.Mutex
	out      []relOut
	outBytes int
	nextSeq  uint32
	recvNext uint32
	ooo      map[uint32][]byte

	lastRx atomic.Int64 // unix nanos
	dead   atomic.Bool  // the game wants it gone
	slot   int32        // game loop only; -1 until HELLO
	hello  bool         // reader only: HELLO seen
}

type EvKind uint8

const (
	EvOpen EvKind = iota
	EvClose
	EvMsg
)

// A client message, already validated.
type Msg struct {
	Op    uint8
	Seq   uint32
	DX    float32
	DY    float32
	Layer uint8
	Text  string
}

type Event struct {
	Kind EvKind
	S    *Session
	M    Msg
}

type Port struct {
	idx      int
	sock     *net.UDPConn
	sessions map[netip.AddrPort]*Session

	mu    sync.Mutex
	inbox []Event
}

type Net struct {
	ports  []*Port
	seed   maphash.Seed
	t0     time.Time
	nextID atomic.Uint32
}

func StartNet(bind string, port, nports int) (*Net, error) {
	n := &Net{seed: maphash.MakeSeed(), t0: time.Now()}
	var b [4]byte
	_, _ = rand.Read(b[:])
	n.nextID.Store(binary.LittleEndian.Uint32(b[:]) & 0x7fffffff)
	for i := 0; i < nports; i++ {
		addr, err := net.ResolveUDPAddr("udp4", net.JoinHostPort(bind, itoa(port+i)))
		if err != nil {
			return nil, err
		}
		c, err := net.ListenUDP("udp4", addr)
		if err != nil {
			return nil, err
		}
		_ = c.SetReadBuffer(16 << 20)
		_ = c.SetWriteBuffer(16 << 20)
		n.ports = append(n.ports, &Port{idx: i, sock: c, sessions: map[netip.AddrPort]*Session{}})
	}
	for _, p := range n.ports {
		go n.reader(p)
	}
	return n, nil
}

func itoa(v int) string { return strconv.Itoa(v) }

// Stateless cookie bound to the client's address, its nonce and a 10 s epoch.
func (n *Net) cookie(addr netip.AddrPort, nonce uint64, epoch uint64) uint64 {
	var h maphash.Hash
	h.SetSeed(n.seed)
	b, _ := addr.MarshalBinary()
	h.Write(b)
	var x [16]byte
	binary.LittleEndian.PutUint64(x[:8], nonce)
	binary.LittleEndian.PutUint64(x[8:], epoch)
	h.Write(x[:])
	return h.Sum64()
}

func (n *Net) epoch() uint64 { return uint64(time.Since(n.t0) / (10 * time.Second)) }

func (p *Port) push(e Event) {
	p.mu.Lock()
	p.inbox = append(p.inbox, e)
	p.mu.Unlock()
}

// Drain moves every port's inbox into dst (game loop, once per tick).
func (n *Net) Drain(dst []Event) []Event {
	for _, p := range n.ports {
		p.mu.Lock()
		dst = append(dst, p.inbox...)
		p.inbox = p.inbox[:0]
		p.mu.Unlock()
	}
	return dst
}

func (n *Net) reader(p *Port) {
	buf := make([]byte, 65536)
	lastSweep := time.Now()
	for {
		_ = p.sock.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
		k, addr, err := p.sock.ReadFromUDPAddrPort(buf)
		if err == nil && k > 0 {
			n.onDatagram(p, buf[:k], addr)
		}
		if now := time.Now(); now.Sub(lastSweep) >= 50*time.Millisecond {
			lastSweep = now
			cut := now.Add(-IdleTO).UnixNano()
			for a, s := range p.sessions {
				if s.dead.Load() || s.lastRx.Load() < cut {
					n.close(p, a, true)
				}
			}
		}
	}
}

func (n *Net) close(p *Port, addr netip.AddrPort, bye bool) {
	s, ok := p.sessions[addr]
	if !ok {
		return
	}
	delete(p.sessions, addr)
	if bye {
		var d [5]byte
		d[0] = kBye
		binary.LittleEndian.PutUint32(d[1:], s.id)
		_, _ = p.sock.WriteToUDPAddrPort(d[:], addr)
	}
	s.dead.Store(true)
	p.push(Event{Kind: EvClose, S: s})
}

func (n *Net) onDatagram(p *Port, d []byte, addr netip.AddrPort) {
	switch d[0] {
	case kHello:
		if len(d) < HelloMin {
			return
		}
		nonce := binary.LittleEndian.Uint64(d[1:9])
		var r [17]byte
		r[0] = kChallenge
		binary.LittleEndian.PutUint64(r[1:], nonce)
		binary.LittleEndian.PutUint64(r[9:], n.cookie(addr, nonce, n.epoch()))
		_, _ = p.sock.WriteToUDPAddrPort(r[:], addr)
	case kConnect:
		if len(d) < 17 {
			return
		}
		nonce := binary.LittleEndian.Uint64(d[1:9])
		ck := binary.LittleEndian.Uint64(d[9:17])
		e := n.epoch()
		if ck != n.cookie(addr, nonce, e) && ck != n.cookie(addr, nonce, e-1) {
			return
		}
		if s, ok := p.sessions[addr]; ok {
			if s.nonce == nonce {
				sendAccept(p, addr, nonce, s.id) // our ACCEPT was lost
				return
			}
			n.close(p, addr, false) // a new connection from the same address
		}
		s := &Session{
			id:       n.newID(),
			addr:     addr,
			sock:     p.sock,
			nonce:    nonce,
			nextSeq:  1,
			recvNext: 1,
			slot:     -1,
		}
		s.lastRx.Store(time.Now().UnixNano())
		p.sessions[addr] = s
		p.push(Event{Kind: EvOpen, S: s})
		sendAccept(p, addr, nonce, s.id)
	case kData:
		s, ok := p.sessions[addr]
		if !ok || len(d) < DataHdr {
			return
		}
		if binary.LittleEndian.Uint32(d[1:5]) != s.id {
			return
		}
		s.lastRx.Store(time.Now().UnixNano())
		ack := binary.LittleEndian.Uint32(d[5:9])
		nrel := int(binary.LittleEndian.Uint16(d[19:21]))
		ok = true
		var deliver [][]byte
		s.mu.Lock()
		// the client acked everything below ack
		drop := 0
		for drop < len(s.out) && s.out[drop].seq < ack {
			s.outBytes -= len(s.out[drop].body)
			drop++
		}
		if drop > 0 {
			s.out = append(s.out[:0], s.out[drop:]...)
		}
		pos := DataHdr
		for i := 0; i < nrel; i++ {
			if pos+RelHdr > len(d) {
				ok = false
				break
			}
			seq := binary.LittleEndian.Uint32(d[pos:])
			l := int(binary.LittleEndian.Uint16(d[pos+4:]))
			pos += RelHdr
			if pos+l > len(d) {
				ok = false
				break
			}
			body := d[pos : pos+l]
			pos += l
			switch {
			case seq < s.recvNext:
				// a resend we already have
			case seq > s.recvNext:
				if s.ooo == nil {
					s.ooo = map[uint32][]byte{}
				}
				if len(s.ooo) < 64 {
					if _, have := s.ooo[seq]; !have {
						s.ooo[seq] = append([]byte(nil), body...)
					}
				}
			default:
				deliver = append(deliver, body)
				s.recvNext++
				for {
					b, have := s.ooo[s.recvNext]
					if !have {
						break
					}
					delete(s.ooo, s.recvNext)
					deliver = append(deliver, b)
					s.recvNext++
				}
			}
		}
		s.mu.Unlock()
		for _, b := range deliver {
			if !ok {
				break
			}
			ok = n.parseFrames(p, s, b)
		}
		if !ok {
			n.close(p, addr, true)
		}
	case kBye:
		if s, ok := p.sessions[addr]; ok && len(d) >= 5 && binary.LittleEndian.Uint32(d[1:5]) == s.id {
			n.close(p, addr, false)
		}
	}
}

func sendAccept(p *Port, addr netip.AddrPort, nonce uint64, id uint32) {
	var r [13]byte
	r[0] = kAccept
	binary.LittleEndian.PutUint64(r[1:], nonce)
	binary.LittleEndian.PutUint32(r[9:], id)
	_, _ = p.sock.WriteToUDPAddrPort(r[:], addr)
}

// parseFrames validates one reliable message (whole frames) and queues its
// messages. A malformed core frame (< 0xA0) drops the client.
func (n *Net) parseFrames(p *Port, s *Session, b []byte) bool {
	for len(b) > 0 {
		if len(b) < 3 {
			return false
		}
		l := int(binary.LittleEndian.Uint16(b))
		if l == 0 || 2+l > len(b) {
			return false
		}
		op := b[2]
		pl := b[3 : 2+l]
		b = b[2+l:]
		m := Msg{Op: op}
		switch op {
		case opHello:
			if len(pl) < 1 || int(pl[0]) != len(pl)-1 || s.hello {
				return false
			}
			s.hello = true
			m.Text = string(pl[1:])
		case opMove:
			if len(pl) != 12 || !s.hello {
				return false
			}
			m.Seq = binary.LittleEndian.Uint32(pl)
			m.DX = f32le(pl[4:])
			m.DY = f32le(pl[8:])
			if isBad(m.DX) || isBad(m.DY) {
				return false
			}
		case opUse:
			if len(pl) != 4 || !s.hello {
				return false
			}
			m.Seq = binary.LittleEndian.Uint32(pl)
		case opLayer:
			if len(pl) != 5 || !s.hello {
				return false
			}
			m.Seq = binary.LittleEndian.Uint32(pl)
			m.Layer = pl[4]
		case opChat:
			// our extension: str text. A bad extension frame is ignored, not fatal.
			if !s.hello || len(pl) < 1 || int(pl[0]) != len(pl)-1 {
				continue
			}
			m.Text = string(pl[1:])
		default:
			if op < 0xA0 {
				return false // unknown core opcode
			}
			continue // other extension opcodes: ignored
		}
		p.push(Event{Kind: EvMsg, S: s, M: m})
	}
	return true
}

func logf(format string, a ...any) { log.Printf(format, a...) }

// newID hands out unique, nonzero session (= player) ids.
func (n *Net) newID() uint32 {
	for {
		if id := n.nextID.Add(1); id != 0 {
			return id
		}
	}
}
