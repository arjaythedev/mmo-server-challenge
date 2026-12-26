// Core frames. Byte layouts are frozen in CONTRACT.md and checked against
// golden vectors generated from the Rust reference.
package proto

import (
	"encoding/binary"
	"errors"
	"math"
)

// ErrInvalidMessage reports a frame payload that does not match the protocol.
var ErrInvalidMessage = errors.New("proto: invalid message")

// AppendWelcome encodes WELCOME: u32 id, u32 tick, f32 x, f32 y, str name.
func AppendWelcome(dst []byte, id, tick uint32, x, y float32, name string) []byte {
	dst, at := AppendFrame(dst, SWelcome)
	dst = binary.LittleEndian.AppendUint32(dst, id)
	dst = binary.LittleEndian.AppendUint32(dst, tick)
	dst = AppendF32(dst, x)
	dst = AppendF32(dst, y)
	dst = AppendStr(dst, name)
	return EndFrame(dst, at)
}

// AppendState encodes a complete STATE frame from a run of 13-byte records.
// The caller must pass a whole number of records. Encoding the records once
// per tick and copying them into per-viewer datagrams is the intended hot
// path; this helper keeps the layout in one place.
func AppendState(dst []byte, tick uint32, records []byte) []byte {
	dst, at := AppendFrame(dst, SState)
	dst = binary.LittleEndian.AppendUint32(dst, tick)
	dst = binary.LittleEndian.AppendUint16(dst, uint16(len(records)/StateRecord))
	dst = append(dst, records...)
	return EndFrame(dst, at)
}

// AppendLeave encodes LEAVE: u32 tick, u16 n, n x u32 id.
func AppendLeave(dst []byte, tick uint32, ids []uint32) []byte {
	dst, at := AppendFrame(dst, SLeave)
	dst = binary.LittleEndian.AppendUint32(dst, tick)
	dst = binary.LittleEndian.AppendUint16(dst, uint16(len(ids)))
	for _, id := range ids {
		dst = binary.LittleEndian.AppendUint32(dst, id)
	}
	return EndFrame(dst, at)
}

// AppendInfo encodes INFO: u32 id, str name.
func AppendInfo(dst []byte, id uint32, name string) []byte {
	dst, at := AppendFrame(dst, SInfo)
	dst = binary.LittleEndian.AppendUint32(dst, id)
	dst = AppendStr(dst, name)
	return EndFrame(dst, at)
}

// AppendResult encodes RESULT: u32 seq, u16 outcome, u64 balance.
func AppendResult(dst []byte, seq uint32, outcome uint16, balance uint64) []byte {
	dst, at := AppendFrame(dst, SResult)
	dst = binary.LittleEndian.AppendUint32(dst, seq)
	dst = binary.LittleEndian.AppendUint16(dst, outcome)
	dst = binary.LittleEndian.AppendUint64(dst, balance)
	return EndFrame(dst, at)
}

// AppendHotspot encodes HOTSPOT: u32 tick, f32 x, f32 y, f32 radius.
func AppendHotspot(dst []byte, tick uint32, x, y, radius float32) []byte {
	dst, at := AppendFrame(dst, SHotspot)
	dst = binary.LittleEndian.AppendUint32(dst, tick)
	dst = AppendF32(dst, x)
	dst = AppendF32(dst, y)
	dst = AppendF32(dst, radius)
	return EndFrame(dst, at)
}

// AppendTickEnd encodes TICK_END: u32 tick, u32 lastMoveSeq, f32 x, f32 y,
// u8 flags, u8 layer.
func AppendTickEnd(dst []byte, tick, lastMoveSeq uint32, x, y float32, flags, layer uint8) []byte {
	dst, at := AppendFrame(dst, STickEnd)
	dst = binary.LittleEndian.AppendUint32(dst, tick)
	dst = binary.LittleEndian.AppendUint32(dst, lastMoveSeq)
	dst = AppendF32(dst, x)
	dst = AppendF32(dst, y)
	dst = append(dst, flags, layer)
	return EndFrame(dst, at)
}

// AppendReject encodes REJECT: u8 opcode, u8 reason.
func AppendReject(dst []byte, op, reason uint8) []byte {
	dst, at := AppendFrame(dst, SReject)
	dst = append(dst, op, reason)
	return EndFrame(dst, at)
}

// ClientKind identifies a decoded client frame.
type ClientKind uint8

const (
	KindHello ClientKind = iota + 1
	KindMove
	KindUse
	KindLayer
	KindExt
)

// Client is a decoded client frame.
type Client struct {
	Kind  ClientKind
	Name  string
	Seq   uint32
	DX    float32
	DY    float32
	Layer uint8
}

// ParseClient decodes one client frame payload. It mirrors the reference
// `parse_client`: unknown core opcodes and trailing bytes are invalid,
// non-finite MOVE vectors are invalid, and any opcode at or above 0xA0 is
// passed through as an extension.
func ParseClient(op uint8, payload []byte) (Client, error) {
	r := NewR(payload)
	switch op {
	case CHello:
		name, ok := r.Str()
		if !ok || !r.Done() {
			return Client{}, ErrInvalidMessage
		}
		return Client{Kind: KindHello, Name: name}, nil
	case CMove:
		seq, ok := r.U32()
		if !ok {
			return Client{}, ErrInvalidMessage
		}
		dx, ok := r.F32()
		if !ok {
			return Client{}, ErrInvalidMessage
		}
		dy, ok := r.F32()
		if !ok || !r.Done() {
			return Client{}, ErrInvalidMessage
		}
		if math.IsNaN(float64(dx)) || math.IsInf(float64(dx), 0) ||
			math.IsNaN(float64(dy)) || math.IsInf(float64(dy), 0) {
			return Client{}, ErrInvalidMessage
		}
		return Client{Kind: KindMove, Seq: seq, DX: dx, DY: dy}, nil
	case CUse:
		seq, ok := r.U32()
		if !ok || !r.Done() {
			return Client{}, ErrInvalidMessage
		}
		return Client{Kind: KindUse, Seq: seq}, nil
	case CLayer:
		seq, ok := r.U32()
		if !ok {
			return Client{}, ErrInvalidMessage
		}
		layer, ok := r.U8()
		if !ok || !r.Done() {
			return Client{}, ErrInvalidMessage
		}
		return Client{Kind: KindLayer, Seq: seq, Layer: layer}, nil
	default:
		if op >= ExtFirst {
			return Client{Kind: KindExt}, nil
		}
		return Client{}, ErrInvalidMessage
	}
}
