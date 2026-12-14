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
	s.SendTick(&Session{sess: sess}, nil, nil)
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
	s.SendTick(&Session{sess: sess}, nil, nil)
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

	s.SendTick(&Session{sess: sess}, nil, nil)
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

	unrel := append(stateFrame(1000), stateFrame(1000)...)
	s.BeginTick(5)
	s.SendReliable(1, proto.AppendWelcome(nil, 1, 5, 0, 0, "n"))
	s.SendTick(&Session{sess: sess}, nil, unrel)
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
	s.SendTick(&Session{sess: sess}, nil, stateFrame(10))
	s.EndTick()
	if got := len(sock.out); got != 0 {
		t.Fatalf("%d datagrams emitted outside a tick, want 0", got)
	}
}

// TestSendTickParserOrdering parses every emitted datagram and checks the
// snapshot invariant: reliable frames precede unreliable frames, reliable
// sequences arrive in order, STATE frames are followed by TICK_END last with no
// STATE after it, every segment agrees on nseg/rel_next/ack/tick and covers
// seg 0..nseg-1, and no datagram exceeds DgramMax.
func TestSendTickParserOrdering(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, 32)}
	addr := testAddr("203.0.113.44", 43010)
	sess := newSession(1, addr, sock, 1, testNow)
	s.sessions[1] = sess
	s.byAddr[sess.addrKey] = sess

	// Queue a reliable message before the tick, like WELCOME.
	s.SendReliable(1, proto.AppendWelcome(nil, 1, 42, 0, 0, "p"))

	// Four reliable frames of 700 payload bytes each split into four reliable
	// bodies (each frame fits alone, two exceed REL_MAX), so seqs span segments.
	var rel []byte
	for i := 0; i < 4; i++ {
		dst, at := proto.AppendFrame(nil, proto.SInfo)
		dst = append(dst, make([]byte, 700)...)
		dst = proto.EndFrame(dst, at)
		rel = append(rel, dst...)
	}
	unrel := append(stateFrame(1000), stateFrame(1000)...)
	unrel = append(unrel, stateFrame(1000)...)
	unrel = append(unrel, tickEndFrame()...)

	s.BeginTick(42)
	s.SendTick(&Session{sess: sess}, rel, unrel)
	s.EndTick()

	var pkts []outbound
	for len(sock.out) > 0 {
		pkts = append(pkts, <-sock.out)
	}
	if len(pkts) < 2 {
		t.Fatalf("emitted %d datagrams, want a multi-segment tick", len(pkts))
	}
	var (
		wantSeq   uint32 = 1
		relNext   uint32
		ack       uint32
		seenUnrel int
		sawUnrel  bool
		lastOp    uint8
		relCount  uint8
	)
	nseg := uint8(len(pkts))
	for i := range pkts {
		pkt := &pkts[i]
		if len(pkt.data) > proto.DgramMax {
			t.Fatalf("datagram %d is %d bytes, over DgramMax %d", i, len(pkt.data), proto.DgramMax)
		}
		h, ok := proto.ParseDataHeader(pkt.data)
		if !ok {
			t.Fatalf("datagram %d has an invalid DATA header", i)
		}
		if h.Session != 1 || h.Tick != 42 {
			t.Fatalf("datagram %d header session=%d tick=%d, want 1/42", i, h.Session, h.Tick)
		}
		if h.Seg != uint8(i) || h.NSeg != nseg {
			t.Fatalf("datagram %d seg/nseg=%d/%d, want %d/%d", i, h.Seg, h.NSeg, i, nseg)
		}
		if i == 0 {
			relNext, ack = h.RelNext, h.Ack
		} else if h.RelNext != relNext || h.Ack != ack {
			t.Fatalf("datagram %d rel_next/ack=%d/%d, want %d/%d", i, h.RelNext, h.Ack, relNext, ack)
		}

		var segRel []uint32
		if !proto.EachRel(pkt.data, h, func(seq uint32, body []byte) bool {
			segRel = append(segRel, seq)
			return true
		}) {
			t.Fatalf("datagram %d has a truncated reliable region", i)
		}
		if len(segRel) > 0 && sawUnrel {
			t.Fatalf("datagram %d carries reliable messages after unreliable frames started", i)
		}
		for _, seq := range segRel {
			if seq != wantSeq {
				t.Fatalf("datagram %d reliable seq=%d, want %d", i, seq, wantSeq)
			}
			wantSeq++
		}
		relCount += uint8(len(segRel))

		unrel := proto.UnrelFrames(pkt.data, h)
		if len(unrel) > 0 {
			sawUnrel = true
			consumed, err := proto.ForEachFrame(unrel, func(op uint8, _ []byte) bool {
				if op == proto.SState {
					if lastOp == proto.STickEnd {
						t.Fatalf("STATE frame after TICK_END in datagram %d", i)
					}
					seenUnrel++
				}
				lastOp = op
				return true
			})
			if err != nil {
				t.Fatalf("datagram %d unreliable frames: %v", i, err)
			}
			if consumed != len(unrel) {
				t.Fatalf("datagram %d parsed %d of %d unreliable bytes", i, consumed, len(unrel))
			}
		}
	}
	if relCount != 5 {
		t.Fatalf("tick carried %d reliable messages, want 5", relCount)
	}
	if wantSeq != relNext {
		t.Fatalf("rel_next=%d, want %d after reliable messages", relNext, wantSeq)
	}
	if ack != 1 {
		t.Fatalf("ack=%d, want 1", ack)
	}
	if seenUnrel != 3 {
		t.Fatalf("saw %d STATE frames, want 3", seenUnrel)
	}
	if lastOp != proto.STickEnd {
		t.Fatalf("last unreliable op=%#x, want TICK_END", lastOp)
	}
	for _, pkt := range pkts {
		s.release(pkt)
	}

	// Ack-only tick: one empty segment carrying the updated ack and rel_next.
	if _, ok := sess.receive(encodeClientData(1, 1, 0, 2, []proto.RelMsg{{Seq: 1, Body: helloFrame("x")}}, nil, 0), testNow); !ok {
		t.Fatal("client DATA rejected")
	}
	s.BeginTick(43)
	s.SendTick(&Session{sess: sess}, nil, nil)
	s.EndTick()
	if got := len(sock.out); got != 1 {
		t.Fatalf("ack-only tick emitted %d datagrams, want 1", got)
	}
	only := <-sock.out
	h, ok := proto.ParseDataHeader(only.data)
	if !ok {
		t.Fatal("ack-only datagram has an invalid header")
	}
	if h.Tick != 43 || h.Seg != 0 || h.NSeg != 1 || h.NRel != 0 || h.Ack != 2 || h.RelNext != 6 {
		t.Fatalf("ack-only header tick=%d seg/nseg=%d/%d nrel=%d ack=%d rel_next=%d",
			h.Tick, h.Seg, h.NSeg, h.NRel, h.Ack, h.RelNext)
	}
	if len(only.data) != proto.DataHdr {
		t.Fatalf("ack-only datagram is %d bytes, want empty %d-byte header", len(only.data), proto.DataHdr)
	}
	if len(proto.UnrelFrames(only.data, h)) != 0 {
		t.Fatal("ack-only datagram carried unreliable frames")
	}
	s.release(only)
}

// TestSendTickBacklogOverflowCloses checks that a reliable run over the 512 KB
// cap releases staged buffers, sends nothing and closes the session.
func TestSendTickBacklogOverflowCloses(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, 8)}
	sess := newSession(1, testAddr("203.0.113.45", 43011), sock, 1, testNow)
	s.sessions[1] = sess
	s.byAddr[sess.addrKey] = sess

	var run []byte
	frame := func() []byte {
		dst, at := proto.AppendFrame(nil, proto.SInfo)
		dst = append(dst, make([]byte, 1200)...)
		return proto.EndFrame(dst, at)
	}
	one := frame()
	for i := 0; i < 450; i++ {
		run = append(run, one...)
	}
	s.BeginTick(5)
	s.SendTick(&Session{sess: sess}, run, stateFrame(16))
	s.EndTick()

	for len(sock.out) > 0 {
		d := <-sock.out
		if len(d.data) > 0 && d.data[0] == proto.KData {
			t.Fatal("overflow tick emitted a DATA datagram")
		}
		s.release(d)
	}
	if !sess.closed {
		t.Fatal("overflow did not close the session")
	}
	if s.lookup(1) != nil {
		t.Fatal("overflowed session still indexed")
	}
	sess.mu.Lock()
	if len(sess.staged) != 0 {
		t.Fatalf("overflow retained %d staged datagrams", len(sess.staged))
	}
	sess.mu.Unlock()
}

// TestEndTickClosedSessionReleasesStaged checks that a session closed between
// SendTick and EndTick drops its staged datagrams without enqueueing any.
func TestEndTickClosedSessionReleasesStaged(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, 8)}
	sess := newSession(1, testAddr("203.0.113.46", 43012), sock, 1, testNow)
	s.sessions[1] = sess
	s.byAddr[sess.addrKey] = sess

	s.BeginTick(6)
	s.SendTick(&Session{sess: sess}, nil, stateFrame(16))
	s.closeSession(sess, false)
	s.EndTick()

	if got := len(sock.out); got != 0 {
		t.Fatalf("closed session emitted %d datagrams, want 0", got)
	}
	sess.mu.Lock()
	if len(sess.staged) != 0 {
		t.Fatalf("closed session retained %d staged datagrams", len(sess.staged))
	}
	sess.mu.Unlock()
}
