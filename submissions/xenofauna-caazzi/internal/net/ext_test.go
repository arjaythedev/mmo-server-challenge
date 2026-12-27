package net

import (
	"bytes"
	"encoding/binary"
	"testing"

	"xenofauna/internal/proto"
)

// extFrameBytes builds one extension frame from raw payload bytes.
func extFrameBytes(op uint8, payload []byte) []byte {
	dst, at := proto.AppendFrame(nil, op)
	dst = append(dst, payload...)
	return proto.EndFrame(dst, at)
}

// TestDispatchRoutesExtensionFrames checks that every frame at or above 0xA0
// reaches ExtInput and every core frame still reaches Input.
func TestDispatchRoutesExtensionFrames(t *testing.T) {
	h := &recHandler{}
	s := newTestServer(h)
	sess := newSession(9, testAddr("203.0.113.50", 44000), nil, 1, testNow)

	hello := extFrameBytes(0xA0, nil)
	scan := extFrameBytes(0xA3, binary.LittleEndian.AppendUint32(nil, 7))
	unknown := extFrameBytes(0xAF, []byte{1, 2, 3})
	core := moveFrame(4, 1, 0)
	body := append(append(append(append([]byte(nil), hello...), scan...), unknown...), core...)

	s.dispatch(sess, body)

	if len(h.inputs) != 1 {
		t.Fatalf("core inputs = %d, want 1", len(h.inputs))
	}
	if h.inputs[0].Kind != proto.KindMove || h.inputs[0].Seq != 4 {
		t.Fatalf("core input = %+v, want MOVE seq 4", h.inputs[0])
	}
	if len(h.exts) != 3 {
		t.Fatalf("extension inputs = %d, want 3", len(h.exts))
	}
	wantOps := []uint8{0xA0, 0xA3, 0xAF}
	for i, want := range wantOps {
		if h.exts[i].op != want {
			t.Fatalf("ext %d op = %#x, want %#x", i, h.exts[i].op, want)
		}
	}
	if !bytes.Equal(h.exts[1].payload, binary.LittleEndian.AppendUint32(nil, 7)) {
		t.Fatalf("scan payload = %x", h.exts[1].payload)
	}
	if !bytes.Equal(h.exts[2].payload, []byte{1, 2, 3}) {
		t.Fatalf("unknown payload = %x", h.exts[2].payload)
	}
}
