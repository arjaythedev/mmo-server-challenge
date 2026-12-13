package net

import (
	"testing"
	"time"

	"xenofauna/internal/proto"
)

func stateFrame(payload int) []byte {
	dst, at := proto.AppendFrame(nil, proto.SState)
	dst = append(dst, make([]byte, payload)...)
	return proto.EndFrame(dst, at)
}

// TestGatherDefersSchedulerSend checks that reliable frames queued during a
// tick gather wait for EndTick instead of racing out as a standalone datagram.
func TestGatherDefersSchedulerSend(t *testing.T) {
	s := newTestServer(nil)
	sock := &socket{out: make(chan outbound, 16)}
	sess := newSession(1, testAddr("203.0.113.41", 43001), sock, 1, testNow)
	s.sessions[1] = sess

	s.BeginTick(5)
	s.SendReliable(1, proto.AppendWelcome(nil, 1, 5, 0, 0, "n"))
	s.schedule(testNow)
	if got := len(sock.out); got != 0 {
		t.Fatalf("scheduler sent %d datagrams during gather, want 0", got)
	}
	s.EndTick()
	if got := len(sock.out); got != 1 {
		t.Fatalf("EndTick sent %d datagrams, want 1", got)
	}
}

// TestForcedSchedulerPassResendsDuringGather checks the anti-starvation path:
// the first scheduler pass inside a gather is skipped, the second retransmits
// due reliable messages but leaves the tick's pending queue to EndTick.
func TestForcedSchedulerPassResendsDuringGather(t *testing.T) {
	s := newTestServer(nil)
	sock := &socket{out: make(chan outbound, 16)}
	sess := newSession(1, testAddr("203.0.113.42", 43002), sock, 1, testNow)
	s.sessions[1] = sess

	s.BeginTick(1)
	s.SendReliable(1, proto.AppendWelcome(nil, 1, 1, 0, 0, "n"))
	s.EndTick()
	if got := len(sock.out); got != 1 {
		t.Fatalf("first tick sent %d datagrams, want 1", got)
	}
	<-sock.out

	s.BeginTick(2)
	s.SendReliable(1, proto.AppendWelcome(nil, 1, 2, 0, 0, "n"))
	later := testNow.Add(300 * time.Millisecond)
	s.schedule(later)
	if got := len(sock.out); got != 0 {
		t.Fatalf("first gather pass sent %d datagrams, want 0", got)
	}
	s.schedule(later.Add(time.Millisecond))
	if got := len(sock.out); got != 1 {
		t.Fatalf("forced pass sent %d datagrams, want 1 resend", got)
	}
	resend := <-sock.out
	h, rels := relsOf(t, resend.data)
	if h.RelNext != 2 || len(rels) != 1 || rels[0].Seq != 1 {
		t.Fatalf("forced pass rel_next=%d seqs=%v, want 2 and [1]", h.RelNext, seqs(rels))
	}
	s.release(resend)

	s.EndTick()
	if got := len(sock.out); got != 1 {
		t.Fatalf("EndTick sent %d datagrams, want the pending frame", got)
	}
	last := <-sock.out
	_, rels = relsOf(t, last.data)
	if len(rels) != 1 || rels[0].Seq != 2 {
		t.Fatalf("EndTick seqs=%v, want [2]", seqs(rels))
	}
}

// TestTickSnapshotSegmentation checks BeginTick/EndTick packing: reliable
// frames precede unreliable frames, every segment shares one tick and nseg,
// and seg counts from zero.
func TestTickSnapshotSegmentation(t *testing.T) {
	s := newTestServer(nil)
	sock := &socket{out: make(chan outbound, 16)}
	addr := testAddr("203.0.113.40", 43000)
	sess := newSession(1, addr, sock, 1, testNow)
	s.sessions[1] = sess
	s.byAddr[sess.addrKey] = sess

	s.BeginTick(5)
	s.SendReliable(1, proto.AppendWelcome(nil, 1, 5, 0, 0, "n"))
	s.SendUnreliable(1, stateFrame(1000))
	s.SendUnreliable(1, stateFrame(1000))
	s.EndTick()

	if got := len(sock.out); got != 2 {
		t.Fatalf("segments = %d, want 2", got)
	}
	datas := make([][]byte, 0, 2)
	for i := 0; i < 2; i++ {
		datas = append(datas, (<-sock.out).data)
	}
	for i, d := range datas {
		h, rels := relsOf(t, d)
		if h.Tick != 5 {
			t.Fatalf("segment %d tick = %d, want 5", i, h.Tick)
		}
		if h.NSeg != 2 || h.Seg != uint8(i) {
			t.Fatalf("segment %d seg/nseg = %d/%d, want %d/2", i, h.Seg, h.NSeg, i)
		}
		if h.RelNext != 2 {
			t.Fatalf("segment %d rel_next = %d, want 2", i, h.RelNext)
		}
		if i == 0 {
			if len(rels) != 1 || rels[0].Seq != 1 {
				t.Fatalf("segment 0 reliable = %v, want seq 1", seqs(rels))
			}
		} else if len(rels) != 0 {
			t.Fatalf("segment 1 carried reliable messages: %v", seqs(rels))
		}
		if len(proto.UnrelFrames(d, h)) == 0 {
			t.Fatalf("segment %d has no unreliable frame", i)
		}
		if len(d) > proto.DgramMax {
			t.Fatalf("segment %d is %d bytes, over DGRAM_MAX", i, len(d))
		}
	}

	// Unreliable frames outside a tick are ignored.
	s.SendUnreliable(1, stateFrame(10))
	s.EndTick()
	if got := len(sock.out); got != 0 {
		t.Fatalf("%d datagrams emitted outside a tick, want 0", got)
	}
}
