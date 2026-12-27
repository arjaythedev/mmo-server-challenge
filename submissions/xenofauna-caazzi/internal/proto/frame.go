// Frame codec: a frame is u16 little-endian length (bytes after the length
// field, including the opcode), u8 opcode, then payload.
package proto

import (
	"encoding/binary"
	"errors"
	"math"
)

// ErrBadFrame reports a malformed or truncated frame run.
var ErrBadFrame = errors.New("proto: bad frame")

// AppendFrame appends a frame header with a zero length placeholder and
// returns the frame start offset. Finish with EndFrame.
func AppendFrame(dst []byte, op uint8) ([]byte, int) {
	at := len(dst)
	dst = append(dst, 0, 0, op)
	return dst, at
}

// EndFrame patches the length of the frame started at at.
func EndFrame(dst []byte, at int) []byte {
	binary.LittleEndian.PutUint16(dst[at:at+2], uint16(len(dst)-at-2))
	return dst
}

// AppendStr appends a u8-length-prefixed string, truncating to 255 bytes
// exactly like the reference `Put::str`.
func AppendStr(dst []byte, s string) []byte {
	if len(s) > 255 {
		s = s[:255]
	}
	dst = append(dst, byte(len(s)))
	return append(dst, s...)
}

// AppendStrMax is AppendStr with a tighter byte cap.
func AppendStrMax(dst []byte, s string, max int) []byte {
	if max > 255 {
		max = 255
	}
	if len(s) > max {
		s = s[:max]
	}
	dst = append(dst, byte(len(s)))
	return append(dst, s...)
}

// AppendF32 appends the IEEE 754 bits of v, little-endian.
func AppendF32(dst []byte, v float32) []byte {
	return binary.LittleEndian.AppendUint32(dst, math.Float32bits(v))
}

// ForEachFrame walks whole frames in buf. It stops quietly on a truncated
// trailing frame and returns the number of bytes consumed. A zero-length
// frame, or a handler returning false, yields ErrBadFrame.
func ForEachFrame(buf []byte, fn func(op uint8, payload []byte) bool) (int, error) {
	p := 0
	for len(buf)-p >= 2 {
		n := int(binary.LittleEndian.Uint16(buf[p:]))
		if n == 0 {
			return p, ErrBadFrame
		}
		if len(buf)-p-2 < n {
			break
		}
		op := buf[p+2]
		if !fn(op, buf[p+3:p+2+n]) {
			return p, ErrBadFrame
		}
		p += 2 + n
	}
	return p, nil
}

// R is a bounds-checked little-endian reader over one frame payload.
type R struct {
	B []byte
	P int
}

// NewR returns a reader positioned at the start of b.
func NewR(b []byte) R { return R{B: b} }

// U8 reads one byte.
func (r *R) U8() (uint8, bool) {
	if r.P+1 > len(r.B) {
		return 0, false
	}
	v := r.B[r.P]
	r.P++
	return v, true
}

// U16 reads a little-endian uint16.
func (r *R) U16() (uint16, bool) {
	if r.P+2 > len(r.B) {
		return 0, false
	}
	v := binary.LittleEndian.Uint16(r.B[r.P:])
	r.P += 2
	return v, true
}

// U32 reads a little-endian uint32.
func (r *R) U32() (uint32, bool) {
	if r.P+4 > len(r.B) {
		return 0, false
	}
	v := binary.LittleEndian.Uint32(r.B[r.P:])
	r.P += 4
	return v, true
}

// U64 reads a little-endian uint64.
func (r *R) U64() (uint64, bool) {
	if r.P+8 > len(r.B) {
		return 0, false
	}
	v := binary.LittleEndian.Uint64(r.B[r.P:])
	r.P += 8
	return v, true
}

// F32 reads a little-endian IEEE 754 float32.
func (r *R) F32() (float32, bool) {
	v, ok := r.U32()
	if !ok {
		return 0, false
	}
	return math.Float32frombits(v), true
}

// Str reads a u8-length-prefixed string.
func (r *R) Str() (string, bool) {
	n, ok := r.U8()
	if !ok || r.P+int(n) > len(r.B) {
		return "", false
	}
	s := string(r.B[r.P : r.P+int(n)])
	r.P += int(n)
	return s, true
}

// Rest returns the unread bytes.
func (r *R) Rest() []byte { return r.B[r.P:] }

// Done reports whether the payload was consumed exactly.
func (r *R) Done() bool { return r.P == len(r.B) }
