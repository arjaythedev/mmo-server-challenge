// UDP datagrams: a one-byte kind followed by a kind-specific body. DATA
// carries a 21-byte fixed header, reliable messages and unreliable frames.
package proto

import (
	"encoding/binary"
	"errors"
)

// ErrBadDatagram reports a malformed UDP datagram.
var ErrBadDatagram = errors.New("proto: bad datagram")

// AppendHello appends a 32-byte HELLO: kind, u64 nonce, zero padding. The
// server must answer with fewer bytes and allocate no state.
func AppendHello(dst []byte, nonce uint64) []byte {
	var pad [HelloMin]byte
	at := len(dst)
	dst = append(dst, pad[:]...)
	dst[at] = KHello
	binary.LittleEndian.PutUint64(dst[at+1:], nonce)
	return dst
}

// AppendChallenge appends a 17-byte CHALLENGE: kind, u64 nonce, u64 cookie.
func AppendChallenge(dst []byte, nonce, cookie uint64) []byte {
	dst = append(dst, KChallenge)
	dst = binary.LittleEndian.AppendUint64(dst, nonce)
	dst = binary.LittleEndian.AppendUint64(dst, cookie)
	return dst
}

// AppendConnect appends a 17-byte CONNECT: kind, u64 nonce, u64 cookie.
func AppendConnect(dst []byte, nonce, cookie uint64) []byte {
	dst = append(dst, KConnect)
	dst = binary.LittleEndian.AppendUint64(dst, nonce)
	dst = binary.LittleEndian.AppendUint64(dst, cookie)
	return dst
}

// AppendAccept appends a 13-byte ACCEPT: kind, u64 nonce, u32 session.
func AppendAccept(dst []byte, nonce uint64, session uint32) []byte {
	dst = append(dst, KAccept)
	dst = binary.LittleEndian.AppendUint64(dst, nonce)
	dst = binary.LittleEndian.AppendUint32(dst, session)
	return dst
}

// AppendBye appends a 5-byte BYE: kind, u32 session.
func AppendBye(dst []byte, session uint32) []byte {
	dst = append(dst, KBye)
	dst = binary.LittleEndian.AppendUint32(dst, session)
	return dst
}

// AppendDataHeader appends the 21-byte DATA header and returns the offset of
// the reliable-message count for SetNRel.
func AppendDataHeader(dst []byte, session, ack, tick, relNext uint32, seg, nseg uint8) ([]byte, int) {
	dst = append(dst, KData)
	dst = binary.LittleEndian.AppendUint32(dst, session)
	dst = binary.LittleEndian.AppendUint32(dst, ack)
	dst = binary.LittleEndian.AppendUint32(dst, tick)
	dst = binary.LittleEndian.AppendUint32(dst, relNext)
	dst = append(dst, seg, nseg)
	at := len(dst)
	dst = append(dst, 0, 0)
	return dst, at
}

// SetNRel patches the reliable-message count at at.
func SetNRel(dst []byte, at int, n uint16) {
	binary.LittleEndian.PutUint16(dst[at:], n)
}

// AppendRel appends one reliable message: u32 seq, u16 len, body.
func AppendRel(dst []byte, seq uint32, body []byte) []byte {
	dst = binary.LittleEndian.AppendUint32(dst, seq)
	dst = binary.LittleEndian.AppendUint16(dst, uint16(len(body)))
	return append(dst, body...)
}

// DataHeader is the fixed part of a DATA datagram.
type DataHeader struct {
	Session uint32
	Ack     uint32
	Tick    uint32
	RelNext uint32
	Seg     uint8
	NSeg    uint8
	NRel    uint16
	RelAt   int
}

// ParseDataHeader reads and validates the fixed DATA header.
func ParseDataHeader(d []byte) (DataHeader, bool) {
	if len(d) < DataHdr || d[0] != KData {
		return DataHeader{}, false
	}
	return DataHeader{
		Session: binary.LittleEndian.Uint32(d[1:]),
		Ack:     binary.LittleEndian.Uint32(d[5:]),
		Tick:    binary.LittleEndian.Uint32(d[9:]),
		RelNext: binary.LittleEndian.Uint32(d[13:]),
		Seg:     d[17],
		NSeg:    d[18],
		NRel:    binary.LittleEndian.Uint16(d[19:]),
		RelAt:   DataHdr,
	}, true
}

// EachRel walks the reliable messages in a DATA datagram. It returns false if
// the datagram is truncated.
func EachRel(d []byte, h DataHeader, fn func(seq uint32, body []byte) bool) bool {
	p := h.RelAt
	for i := 0; i < int(h.NRel); i++ {
		if len(d) < p+RelHdr {
			return false
		}
		seq := binary.LittleEndian.Uint32(d[p:])
		n := int(binary.LittleEndian.Uint16(d[p+4:]))
		p += RelHdr
		if len(d) < p+n {
			return false
		}
		if !fn(seq, d[p:p+n]) {
			return false
		}
		p += n
	}
	return true
}

// UnrelFrames returns the unreliable frame region, excluding any zero padding.
// The result is a subslice of d.
func UnrelFrames(d []byte, h DataHeader) []byte {
	p := h.RelAt
	for i := 0; i < int(h.NRel); i++ {
		if len(d) < p+RelHdr {
			return nil
		}
		n := int(binary.LittleEndian.Uint16(d[p+4:]))
		p += RelHdr + n
		if p > len(d) {
			return nil
		}
	}
	e := p
	for e+2 <= len(d) {
		n := int(binary.LittleEndian.Uint16(d[e:]))
		if n == 0 || e+2+n > len(d) {
			break
		}
		e += 2 + n
	}
	return d[p:e]
}

// IsUnreliableOp reports whether op belongs to the unreliable lane.
func IsUnreliableOp(op uint8) bool {
	return op == SState || op == STickEnd
}

// RelMsg is one reliable message.
type RelMsg struct {
	Seq  uint32
	Body []byte
}

// Data is a fully parsed DATA datagram. It allocates a Rel slice; the
// zero-allocation hot path uses ParseDataHeader, EachRel and UnrelFrames.
type Data struct {
	Header DataHeader
	Rel    []RelMsg
	Unrel  []byte
}

// ParseData is the convenient allocating parser.
func ParseData(d []byte) (Data, bool) {
	h, ok := ParseDataHeader(d)
	if !ok {
		return Data{}, false
	}
	out := Data{Header: h, Rel: make([]RelMsg, 0, h.NRel)}
	if !EachRel(d, h, func(seq uint32, body []byte) bool {
		out.Rel = append(out.Rel, RelMsg{Seq: seq, Body: body})
		return true
	}) {
		return Data{}, false
	}
	out.Unrel = UnrelFrames(d, h)
	return out, true
}
