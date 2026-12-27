package net

import (
	"bytes"
	"testing"

	"xenofauna/internal/proto"
)

func TestZeroPaddedDataParses(t *testing.T) {
	sess := newSession(6, testAddr("203.0.113.30", 42000), nil, 1, testNow)
	body := helloFrame("padded")
	d := encodeClientData(6, 1, 0, 2, []proto.RelMsg{{Seq: 1, Body: body}}, nil, 64)

	released, ok := sess.receive(d, testNow)
	if !ok {
		t.Fatal("zero-padded DATA rejected")
	}
	if len(released) != 1 || !bytes.Equal(released[0], body) {
		t.Fatalf("released = %x, want the hello frame %x", released, body)
	}

	var ops []uint8
	if _, err := proto.ForEachFrame(released[0], func(op uint8, payload []byte) bool {
		ops = append(ops, op)
		return true
	}); err != nil {
		t.Fatalf("released body is not a frame run: %v", err)
	}
	if len(ops) != 1 || ops[0] != proto.CHello {
		t.Fatalf("ops = %v, want [%d]", ops, proto.CHello)
	}
}

func TestTruncatedDataRejected(t *testing.T) {
	sess := newSession(7, testAddr("203.0.113.31", 42001), nil, 1, testNow)
	body := []byte{0, 0, 0, 0, 0, 0, 0, 0, 0, 0}
	d, at := proto.AppendDataHeader(nil, 7, 1, 0, 2, 0, 1)
	d = proto.AppendRel(d, 1, body)
	proto.SetNRel(d, at, 1)
	d = d[:len(d)-1] // cut the reliable body short

	if _, ok := sess.receive(d, testNow); ok {
		t.Fatal("truncated DATA accepted")
	}
	if sess.inNext != 1 {
		t.Fatalf("inNext = %d after truncated DATA, want 1", sess.inNext)
	}
}

func TestReliableBodiesContainWholeFrames(t *testing.T) {
	run := append(helloFrame("a"), moveFrame(1, 1, 0)...)
	run = append(run, useFrame(2)...)

	bodies := splitReliableFrames(run)
	if len(bodies) != 1 {
		t.Fatalf("split into %d bodies, want 1", len(bodies))
	}
	if !bytes.Equal(bodies[0], run) {
		t.Fatal("split changed the frame bytes")
	}
	var count int
	if _, err := proto.ForEachFrame(bodies[0], func(op uint8, payload []byte) bool {
		count++
		return true
	}); err != nil {
		t.Fatalf("body is not a frame run: %v", err)
	}
	if count != 3 {
		t.Fatalf("frame count = %d, want 3", count)
	}
}

func TestSplitReliableAtFrameBoundaries(t *testing.T) {
	var run []byte
	for i := 0; i < 200; i++ {
		run = append(run, useFrame(uint32(i))...)
	}
	bodies := splitReliableFrames(run)
	if len(bodies) < 2 {
		t.Fatalf("split into %d bodies, want at least 2", len(bodies))
	}
	var joined []byte
	for _, body := range bodies {
		if len(body) > proto.RelMax {
			t.Fatalf("body size %d exceeds REL_MAX %d", len(body), proto.RelMax)
		}
		joined = append(joined, body...)
	}
	if !bytes.Equal(joined, run) {
		t.Fatal("rejoined bodies differ from the input frame run")
	}
	var count int
	for _, body := range bodies {
		if _, err := proto.ForEachFrame(body, func(op uint8, payload []byte) bool {
			if op != proto.CUse {
				t.Fatalf("unexpected opcode %d", op)
			}
			count++
			return true
		}); err != nil {
			t.Fatalf("body is not a whole frame run: %v", err)
		}
	}
	if count != 200 {
		t.Fatalf("frame count = %d, want 200", count)
	}
}

func TestSplitFrameRunRespectsDatagramBudget(t *testing.T) {
	var run []byte
	for i := 0; i < 300; i++ {
		run = append(run, useFrame(uint32(i))...)
	}
	chunks := splitFrameRun(run, maxPayload)
	var joined []byte
	for _, chunk := range chunks {
		if len(chunk) > maxPayload {
			t.Fatalf("chunk size %d exceeds maxPayload %d", len(chunk), maxPayload)
		}
		joined = append(joined, chunk...)
	}
	if !bytes.Equal(joined, run) {
		t.Fatal("chunks do not reconstruct the frame run")
	}
}

func TestSplitDropsTruncatedTail(t *testing.T) {
	run := helloFrame("a")
	run = append(run, 0, 5) // start of a frame that never finishes
	bodies := splitReliableFrames(run)
	if len(bodies) != 1 || !bytes.Equal(bodies[0], helloFrame("a")) {
		t.Fatalf("bodies = %x, want only the complete frame", bodies)
	}
}
