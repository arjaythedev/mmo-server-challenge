package net

import (
	"crypto/rand"
	"encoding/binary"
	"net"
	"sync"
	"testing"
	"time"

	"xenofauna/internal/proto"
)

var testNow = time.Unix(1_800_000_000, 0)

// newTestServer returns a Server with no sockets. now is frozen at testNow
// unless the test replaces it.
func newTestServer(h Handler) *Server {
	s := &Server{
		now:      func() time.Time { return testNow },
		sessions: make(map[uint32]*session),
		byAddr:   make(map[string]*session),
	}
	if _, err := rand.Read(s.key[:]); err != nil {
		panic(err)
	}
	if h != nil {
		s.SetHandler(h)
	}
	return s
}

type extFrame struct {
	op      uint8
	payload []byte
}

type recHandler struct {
	mu       sync.Mutex
	joins    []string
	inputs   []proto.Client
	exts     []extFrame
	left     []uint32
	joinID   uint32
	joinTick uint32
}

func (h *recHandler) Join(session uint32, name string) (uint32, uint32, float32, float32) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.joins = append(h.joins, name)
	return h.joinID, h.joinTick, 10, 20
}

func (h *recHandler) Input(session uint32, msg proto.Client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.inputs = append(h.inputs, msg)
}

func (h *recHandler) ExtInput(session uint32, op uint8, payload []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.exts = append(h.exts, extFrame{op: op, payload: append([]byte(nil), payload...)})
}

func (h *recHandler) Left(id uint32) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.left = append(h.left, id)
}

func (h *recHandler) leftIDs() []uint32 {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]uint32(nil), h.left...)
}

func testAddr(ip string, port int) *net.UDPAddr {
	return &net.UDPAddr{IP: net.ParseIP(ip), Port: port}
}

// encodeClientData builds a client DATA datagram. seg/nseg are fixed at 0/1
// because tests send one segment.
func encodeClientData(session, ack, tick, relNext uint32, rels []proto.RelMsg, unrel []byte, pad int) []byte {
	dst, at := proto.AppendDataHeader(nil, session, ack, tick, relNext, 0, 1)
	for _, r := range rels {
		dst = proto.AppendRel(dst, r.Seq, r.Body)
	}
	dst = append(dst, unrel...)
	for i := 0; i < pad; i++ {
		dst = append(dst, 0)
	}
	proto.SetNRel(dst, at, uint16(len(rels)))
	return dst
}

func helloFrame(name string) []byte {
	dst, at := proto.AppendFrame(nil, proto.CHello)
	dst = proto.AppendStr(dst, name)
	return proto.EndFrame(dst, at)
}

func moveFrame(seq uint32, dx, dy float32) []byte {
	dst, at := proto.AppendFrame(nil, proto.CMove)
	dst = binary.LittleEndian.AppendUint32(dst, seq)
	dst = proto.AppendF32(dst, dx)
	dst = proto.AppendF32(dst, dy)
	return proto.EndFrame(dst, at)
}

func useFrame(seq uint32) []byte {
	dst, at := proto.AppendFrame(nil, proto.CUse)
	dst = binary.LittleEndian.AppendUint32(dst, seq)
	return proto.EndFrame(dst, at)
}

// relsOf parses every reliable message from one server DATA datagram.
func relsOf(t *testing.T, d []byte) (proto.DataHeader, []proto.RelMsg) {
	t.Helper()
	h, ok := proto.ParseDataHeader(d)
	if !ok {
		t.Fatalf("server emitted an invalid DATA header")
	}
	var rels []proto.RelMsg
	if !proto.EachRel(d, h, func(seq uint32, body []byte) bool {
		rels = append(rels, proto.RelMsg{Seq: seq, Body: append([]byte(nil), body...)})
		return true
	}) {
		t.Fatalf("server emitted a truncated reliable region")
	}
	return h, rels
}

func seqs(rels []proto.RelMsg) []uint32 {
	out := make([]uint32, len(rels))
	for i, r := range rels {
		out[i] = r.Seq
	}
	return out
}

func equalSeqs(a, b []uint32) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
