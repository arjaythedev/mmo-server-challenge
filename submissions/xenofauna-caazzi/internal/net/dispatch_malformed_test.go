package net

import (
	"bytes"
	"encoding/binary"
	"testing"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

func rawMalformedFrame(op uint8, payload []byte) []byte {
	dst := make([]byte, 0, 2+1+len(payload))
	dst = binary.LittleEndian.AppendUint16(dst, uint16(1+len(payload)))
	dst = append(dst, op)
	dst = append(dst, payload...)
	return dst
}

func newJoinedDispatchServer(t *testing.T) (*Server, *recHandler, *session) {
	t.Helper()
	h := &recHandler{joinID: 42, joinTick: 3}
	s := newTestServer(h)
	s.obs = obs.New(true)
	sess := newSession(9, testAddr("203.0.113.50", 44000), nil, 1, testNow)
	sess.obs = s.obs
	s.sessions[sess.id] = sess
	s.handleJoin(sess, "tester")
	if !sess.joined {
		t.Fatal("test session did not join")
	}
	return s, h, sess
}

func TestDispatchMalformedClosesSession(t *testing.T) {
	cases := []struct {
		name     string
		body     []byte
		wantSeqs []uint32
	}{
		{
			name: "unknown opcode below 0xA0",
			body: append(rawMalformedFrame(0x05, nil), moveFrame(77, 1, 0)...),
		},
		{
			name: "short MOVE payload",
			body: append(rawMalformedFrame(proto.CMove, []byte{1, 2, 3, 4}), moveFrame(77, 1, 0)...),
		},
		{
			name: "short LAYER payload",
			body: append(rawMalformedFrame(proto.CLayer, []byte{1, 2, 3, 4}), moveFrame(77, 1, 0)...),
		},
		{
			name: "trailing USE payload byte",
			body: append(rawMalformedFrame(proto.CUse, []byte{1, 0, 0, 0, 9}), moveFrame(77, 1, 0)...),
		},
		{
			name: "zero length frame",
			body: append([]byte{0, 0}, moveFrame(77, 1, 0)...),
		},
		{
			name: "truncated frame length header",
			body: []byte{0x01},
		},
		{
			name: "frame end past body",
			body: []byte{5, 0, 0x02, 1, 0},
		},
		{
			name:     "single trailing byte after valid frame",
			body:     append(moveFrame(1, 1, 0), 0x00),
			wantSeqs: []uint32{1},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s, h, sess := newJoinedDispatchServer(t)
			s.dispatch(sess, tc.body)

			if got := published(s)[obs.CounterMalformedFrames]; got != 1 {
				t.Fatalf("malformed frames = %d, want 1", got)
			}
			if !sess.closed {
				t.Fatal("session not closed on malformed frame")
			}
			if s.lookup(sess.id) != nil {
				t.Fatal("closed session still registered")
			}
			if got := h.leftIDs(); len(got) != 1 || got[0] != 42 {
				t.Fatalf("Left calls = %v, want [42]", got)
			}
			if len(h.inputs) != len(tc.wantSeqs) {
				t.Fatalf("inputs = %+v, want seqs %v", h.inputs, tc.wantSeqs)
			}
			for i, want := range tc.wantSeqs {
				if h.inputs[i].Kind != proto.KindMove || h.inputs[i].Seq != want {
					t.Fatalf("input %d = %+v, want MOVE seq %d", i, h.inputs[i], want)
				}
			}
		})
	}
}

func TestDispatchMalformedExtensionStaysOpen(t *testing.T) {
	s, h, sess := newJoinedDispatchServer(t)
	body := append(extFrameBytes(0xAF, []byte{1, 2, 3}), moveFrame(5, 0, 1)...)
	s.dispatch(sess, body)

	if got := published(s)[obs.CounterMalformedFrames]; got != 0 {
		t.Fatalf("malformed frames = %d, want 0", got)
	}
	if sess.closed {
		t.Fatal("malformed extension closed the session")
	}
	if s.lookup(sess.id) == nil {
		t.Fatal("session removed after malformed extension")
	}
	if got := h.leftIDs(); len(got) != 0 {
		t.Fatalf("Left calls = %v, want none", got)
	}
	if len(h.exts) != 1 || h.exts[0].op != 0xAF || !bytes.Equal(h.exts[0].payload, []byte{1, 2, 3}) {
		t.Fatalf("extensions = %+v, want op 0xAF payload 010203", h.exts)
	}
	if len(h.inputs) != 1 || h.inputs[0].Kind != proto.KindMove || h.inputs[0].Seq != 5 {
		t.Fatalf("inputs = %+v, want MOVE seq 5", h.inputs)
	}
}

func TestDispatchValidMove(t *testing.T) {
	s, h, sess := newJoinedDispatchServer(t)
	s.dispatch(sess, moveFrame(4, 1, 0))

	if got := published(s)[obs.CounterMalformedFrames]; got != 0 {
		t.Fatalf("malformed frames = %d, want 0", got)
	}
	if sess.closed {
		t.Fatal("valid MOVE closed the session")
	}
	if s.lookup(sess.id) == nil {
		t.Fatal("valid MOVE removed the session")
	}
	if got := h.leftIDs(); len(got) != 0 {
		t.Fatalf("Left calls = %v, want none", got)
	}
	if len(h.inputs) != 1 || h.inputs[0].Kind != proto.KindMove || h.inputs[0].Seq != 4 {
		t.Fatalf("inputs = %+v, want MOVE seq 4", h.inputs)
	}
}

func TestDispatchEmptyBodyNoop(t *testing.T) {
	s, h, sess := newJoinedDispatchServer(t)
	s.dispatch(sess, nil)

	if got := published(s)[obs.CounterMalformedFrames]; got != 0 {
		t.Fatalf("malformed frames = %d, want 0", got)
	}
	if sess.closed {
		t.Fatal("empty body closed the session")
	}
	if s.lookup(sess.id) == nil {
		t.Fatal("empty body removed the session")
	}
	if got := h.leftIDs(); len(got) != 0 {
		t.Fatalf("Left calls = %v, want none", got)
	}
	if len(h.inputs) != 0 || len(h.exts) != 0 {
		t.Fatalf("empty body dispatched inputs=%+v exts=%+v", h.inputs, h.exts)
	}
}
