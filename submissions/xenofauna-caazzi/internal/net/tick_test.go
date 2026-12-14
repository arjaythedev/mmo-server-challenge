package net

import (
	"bytes"
	"encoding/binary"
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
	welcome := proto.AppendWelcome(nil, 1, 42, 0, 0, "p")
	s.SendReliable(1, welcome)
	expectedRel := [][]byte{welcome}

	// Four reliable frames of 700 payload bytes each split into four reliable
	// bodies (each frame fits alone, two exceed REL_MAX), so seqs span segments.
	var rel []byte
	for i := 0; i < 4; i++ {
		dst, at := proto.AppendFrame(nil, proto.SInfo)
		dst = append(dst, bytes.Repeat([]byte{byte(i + 1)}, 700)...)
		dst = proto.EndFrame(dst, at)
		expectedRel = append(expectedRel, append([]byte(nil), dst...))
		rel = append(rel, dst...)
	}
	records := make([]byte, proto.StateRecord*76)
	unrel := proto.AppendState(nil, 42, records)
	unrel = append(unrel, proto.AppendState(nil, 42, records)...)
	unrel = append(unrel, proto.AppendState(nil, 42, records)...)
	unrel = append(unrel, proto.AppendTickEnd(nil, 42, 7, 1, 2, 3, 4)...)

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
			if seq == 0 || int(seq-1) >= len(expectedRel) || !bytes.Equal(body, expectedRel[seq-1]) {
				t.Fatalf("datagram %d reliable seq %d body mismatch", i, seq)
			}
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
			consumed, err := proto.ForEachFrame(unrel, func(op uint8, payload []byte) bool {
				switch op {
				case proto.SState:
					if lastOp == proto.STickEnd {
						t.Fatalf("STATE frame after TICK_END in datagram %d", i)
					}
					if len(payload) < 6 || binary.LittleEndian.Uint32(payload) != 42 ||
						binary.LittleEndian.Uint16(payload[4:]) != 76 {
						t.Fatalf("datagram %d STATE payload does not carry tick 42 and 76 records", i)
					}
					seenUnrel++
				case proto.STickEnd:
					if len(payload) < 4 || binary.LittleEndian.Uint32(payload) != 42 {
						t.Fatalf("datagram %d TICK_END payload does not carry tick 42", i)
					}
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

// TestSendTickDropsOversizedUnreliableFrame checks that a single unreliable
// frame larger than the DATA payload budget is dropped without truncation,
// valid frames around it survive in order, and every emitted datagram parses
// and stays within DgramMax.
func TestSendTickDropsOversizedUnreliableFrame(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, 8)}
	sess := newSession(1, testAddr("203.0.113.47", 43013), sock, 1, testNow)
	s.sessions[1] = sess
	s.byAddr[sess.addrKey] = sess

	beforeRec := make([]byte, proto.StateRecord*2)
	beforeRec[0] = 1
	before := proto.AppendState(nil, 91, beforeRec)
	afterRec := make([]byte, proto.StateRecord*3)
	afterRec[0] = 2
	after := proto.AppendState(nil, 91, afterRec)
	big, at := proto.AppendFrame(nil, proto.SState)
	big = append(big, make([]byte, maxPayload)...)
	oversized := proto.EndFrame(big, at)
	if len(oversized) <= maxPayload {
		t.Fatalf("oversized frame is %d bytes, want over %d", len(oversized), maxPayload)
	}
	end := proto.AppendTickEnd(nil, 91, 3, 0, 0, 0, 0)

	unrel := append(append(append(append([]byte{}, before...), oversized...), after...), end...)
	s.BeginTick(91)
	s.SendTick(&Session{sess: sess}, nil, unrel)
	s.EndTick()

	if got := len(sock.out); got != 1 {
		t.Fatalf("emitted %d datagrams, want 1 with the oversized frame dropped", got)
	}
	pkt := <-sock.out
	defer s.release(pkt)
	if len(pkt.data) > proto.DgramMax {
		t.Fatalf("datagram is %d bytes, over DgramMax %d", len(pkt.data), proto.DgramMax)
	}
	h, ok := proto.ParseDataHeader(pkt.data)
	if !ok {
		t.Fatal("datagram has an invalid DATA header")
	}
	if h.Tick != 91 || h.Seg != 0 || h.NSeg != 1 {
		t.Fatalf("header tick/seg/nseg = %d/%d/%d, want 91/0/1", h.Tick, h.Seg, h.NSeg)
	}
	if h.NRel != 0 || !proto.EachRel(pkt.data, h, func(uint32, []byte) bool { return true }) {
		t.Fatalf("unexpected reliable region: nrel=%d", h.NRel)
	}
	want := append(append(append([]byte{}, before...), after...), end...)
	gotUnrel := proto.UnrelFrames(pkt.data, h)
	if !bytes.Equal(gotUnrel, want) {
		t.Fatalf("unreliable frames = %x, want valid frames %x", gotUnrel, want)
	}
	var ops []uint8
	consumed, err := proto.ForEachFrame(gotUnrel, func(op uint8, _ []byte) bool {
		ops = append(ops, op)
		return true
	})
	if err != nil {
		t.Fatalf("emitted unreliable frames: %v", err)
	}
	if consumed != len(gotUnrel) || len(ops) != 3 || ops[0] != proto.SState || ops[1] != proto.SState || ops[2] != proto.STickEnd {
		t.Fatalf("ops = %v, consumed %d/%d, want [SState SState STickEnd]", ops, consumed, len(gotUnrel))
	}
}

// TestSendTickCapsSegmentsAt255 drives 260 one-segment reliable messages so the
// 255-segment cap drops five segments. It checks the public headers, every
// datagram's size and parseability, and that dropped staging slots are cleared
// rather than retaining pooled buffer references.
func TestSendTickCapsSegmentsAt255(t *testing.T) {
	s := newTestServer(nil)
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	sock := &socket{server: s, out: make(chan outbound, 300)}
	sess := newSession(1, testAddr("203.0.113.48", 43014), sock, 1, testNow)
	s.sessions[1] = sess
	s.byAddr[sess.addrKey] = sess

	payload := make([]byte, 1000)
	var run []byte
	for i := 0; i < 260; i++ {
		dst, at := proto.AppendFrame(nil, proto.SInfo)
		dst = append(dst, payload...)
		run = append(run, proto.EndFrame(dst, at)...)
	}
	s.BeginTick(12)
	s.SendTick(&Session{sess: sess}, run, nil)

	sess.mu.Lock()
	stagedLen, stagedCap := len(sess.staged), cap(sess.staged)
	retained := 0
	if stagedCap > stagedLen {
		backing := sess.staged[:stagedCap]
		for i := stagedLen; i < len(backing); i++ {
			if backing[i].ref != nil || backing[i].data != nil {
				retained++
			}
		}
	}
	sess.mu.Unlock()
	if stagedLen != 255 {
		t.Fatalf("staged %d segments, want 255", stagedLen)
	}
	if retained != 0 {
		t.Fatalf("dropped staging tail retained %d buffer references", retained)
	}

	s.EndTick()
	if got := len(sock.out); got != 255 {
		t.Fatalf("EndTick queued %d datagrams, want 255", got)
	}
	for i := 0; i < 255; i++ {
		d := <-sock.out
		if len(d.data) > proto.DgramMax {
			t.Fatalf("segment %d is %d bytes, over DgramMax %d", i, len(d.data), proto.DgramMax)
		}
		h, ok := proto.ParseDataHeader(d.data)
		if !ok {
			t.Fatalf("segment %d has an invalid DATA header", i)
		}
		if h.Tick != 12 || h.Seg != uint8(i) || h.NSeg != 255 || h.NRel != 1 {
			t.Fatalf("segment %d header tick/seg/nseg/nrel = %d/%d/%d/%d, want 12/%d/255/1",
				i, h.Tick, h.Seg, h.NSeg, h.NRel, i)
		}
		rels := 0
		if !proto.EachRel(d.data, h, func(seq uint32, body []byte) bool {
			if seq != uint32(i+1) || len(body) != len(payload)+3 {
				t.Fatalf("segment %d reliable seq=%d body=%d, want seq %d body %d", i, seq, len(body), i+1, len(payload)+3)
			}
			rels++
			return true
		}) || rels != 1 {
			t.Fatalf("segment %d reliable region rejected or had %d messages", i, rels)
		}
		if len(proto.UnrelFrames(d.data, h)) != 0 {
			t.Fatalf("segment %d carried unreliable frames", i)
		}
		s.release(d)
	}
	sess.mu.Lock()
	if len(sess.staged) != 0 {
		t.Fatalf("EndTick retained %d staged datagrams", len(sess.staged))
	}
	sess.mu.Unlock()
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
