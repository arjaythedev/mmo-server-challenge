package net

import (
	"testing"
	"time"

	"xenofauna/internal/proto"
)

func TestSchedulerDefersAckOnly(t *testing.T) {
	sess := newSession(11, testAddr("203.0.113.24", 41004), nil, 1, testNow)
	sess.needAck = true
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.hasDueLocked(testNow) {
		t.Fatal("ack-only session must wait for the next tick snapshot")
	}
	sess.pendingRel = append(sess.pendingRel, []byte("hello"))
	if !sess.hasDueLocked(testNow) {
		t.Fatal("queued reliable frames must wake the scheduler")
	}
}

func TestSchedulerWakesForResend(t *testing.T) {
	s := newTestServer(nil)
	sock := &socket{out: make(chan outbound, 4)}
	sess := newSession(12, testAddr("203.0.113.25", 41005), sock, 1, testNow)
	s.sessions[12] = sess
	if overflow := sess.queueReliable([][]byte{[]byte("hello")}); overflow {
		t.Fatal("queue overflowed")
	}
	s.BeginTick(1)
	s.SendTick(&Session{sess: sess}, nil, nil)
	s.EndTick()
	if got := len(sock.out); got != 1 {
		t.Fatalf("tick emitted %d datagrams, want 1", got)
	}
	for len(sock.out) > 0 {
		s.release(<-sock.out)
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.hasDueLocked(testNow.Add(resendAfter - time.Millisecond)) {
		t.Fatal("scheduler woke before the resend deadline")
	}
	if !sess.hasDueLocked(testNow.Add(resendAfter)) {
		t.Fatal("scheduler did not wake at the resend deadline")
	}
}

func TestReliableSequenceAckResendAndRelease(t *testing.T) {
	s := newTestServer(nil)
	sock := &socket{out: make(chan outbound, 4)}
	sess := newSession(9, testAddr("203.0.113.20", 41000), sock, 1, testNow)
	s.sessions[9] = sess
	if overflow := sess.queueReliable([][]byte{[]byte("one"), []byte("two"), []byte("three")}); overflow {
		t.Fatal("queue overflowed")
	}

	s.BeginTick(10)
	s.SendTick(&Session{sess: sess}, nil, nil)
	s.EndTick()
	if got := len(sock.out); got != 1 {
		t.Fatalf("tick emitted %d datagrams, want 1", got)
	}
	dgram := <-sock.out
	h, rels := relsOf(t, dgram.data)
	if h.Session != 9 || h.Ack != 1 || h.Tick != 10 {
		t.Fatalf("header = session %d ack %d tick %d, want 9/1/10", h.Session, h.Ack, h.Tick)
	}
	if h.RelNext != 4 {
		t.Fatalf("rel_next = %d, want 4", h.RelNext)
	}
	if h.NRel != 3 || h.Seg != 0 || h.NSeg != 1 {
		t.Fatalf("nrel/seg/nseg = %d/%d/%d, want 3/0/1", h.NRel, h.Seg, h.NSeg)
	}
	if got := seqs(rels); !equalSeqs(got, []uint32{1, 2, 3}) {
		t.Fatalf("sequences = %v, want [1 2 3]", got)
	}
	s.release(dgram)

	// Ack only the first message: ack is the next expected sequence, so ack=2.
	const ackFirst = 2
	released, ok := sess.receive(encodeClientData(9, ackFirst, 0, 1, nil, nil, 0), testNow.Add(10*time.Millisecond))
	if !ok {
		t.Fatal("valid client DATA rejected")
	}
	if len(released) != 0 {
		t.Fatalf("released %d bodies, want 0", len(released))
	}
	if sess.backlog != len("two")+len("three") {
		t.Fatalf("backlog = %d, want %d", sess.backlog, len("two")+len("three"))
	}

	// Before 250 ms nothing is retransmitted; the pending ack is coalesced into
	// one ack-only datagram.
	early := sess.flushStandalone(testNow.Add(200*time.Millisecond), 10)
	if len(early) != 1 {
		t.Fatalf("early flush emitted %d datagrams, want one ack-only", len(early))
	}
	if h, rels := relsOf(t, early[0].data); h.NRel != 0 || len(rels) != 0 || h.Ack != 1 {
		t.Fatalf("early ack-only header nrel=%d rels=%d ack=%d", h.NRel, len(rels), h.Ack)
	}

	// After five 50 ms ticks, messages 2 and 3 are retransmitted, in order.
	later := sess.flushStandalone(testNow.Add(250*time.Millisecond), 10)
	if len(later) != 1 {
		t.Fatalf("retransmit emitted %d datagrams, want 1", len(later))
	}
	h, rels = relsOf(t, later[0].data)
	if got := seqs(rels); !equalSeqs(got, []uint32{2, 3}) {
		t.Fatalf("retransmit sequences = %v, want [2 3]", got)
	}
	if h.RelNext != 4 || h.Ack != 1 {
		t.Fatalf("retransmit rel_next/ack = %d/%d, want 4/1", h.RelNext, h.Ack)
	}

	// Ack 4 clears both, and a duplicate ack is harmless.
	ackAll := encodeClientData(9, 4, 0, 1, nil, nil, 0)
	if _, ok := sess.receive(ackAll, testNow.Add(260*time.Millisecond)); !ok {
		t.Fatal("ack-all DATA rejected")
	}
	if _, ok := sess.receive(ackAll, testNow.Add(261*time.Millisecond)); !ok {
		t.Fatal("duplicate ack DATA rejected")
	}
	if sess.backlog != 0 {
		t.Fatalf("backlog = %d after full ack, want 0", sess.backlog)
	}
	if len(sess.inflight) != 0 {
		t.Fatalf("inflight = %d after full ack, want 0", len(sess.inflight))
	}
	// One ack-only reply, then silence.
	if got := sess.flushStandalone(testNow.Add(270*time.Millisecond), 10); len(got) != 1 {
		t.Fatalf("post-ack flush = %d datagrams, want one ack-only", len(got))
	}
	if got := sess.flushStandalone(testNow.Add(280*time.Millisecond), 10); len(got) != 0 {
		t.Fatalf("idle flush = %d datagrams, want 0", len(got))
	}
}

func TestReliableOrderedDelivery(t *testing.T) {
	sess := newSession(3, testAddr("203.0.113.21", 41001), nil, 1, testNow)

	first := encodeClientData(3, 1, 0, 4, []proto.RelMsg{
		{Seq: 1, Body: []byte("a")},
		{Seq: 3, Body: []byte("c")},
	}, nil, 0)
	released, ok := sess.receive(first, testNow)
	if !ok {
		t.Fatal("DATA rejected")
	}
	if len(released) != 1 || string(released[0]) != "a" {
		t.Fatalf("released = %q, want [a]", released)
	}
	if sess.inNext != 2 {
		t.Fatalf("inNext = %d, want 2", sess.inNext)
	}
	if _, buffered := sess.inBuf[3]; !buffered {
		t.Fatal("out-of-order message 3 not buffered")
	}

	second := encodeClientData(3, 1, 0, 4, []proto.RelMsg{{Seq: 2, Body: []byte("b")}}, nil, 0)
	released, ok = sess.receive(second, testNow.Add(time.Millisecond))
	if !ok {
		t.Fatal("second DATA rejected")
	}
	if len(released) != 2 || string(released[0]) != "b" || string(released[1]) != "c" {
		t.Fatalf("released = %q, want [b c]", released)
	}
	if sess.inNext != 4 {
		t.Fatalf("inNext = %d, want 4", sess.inNext)
	}

	// A duplicate of an already delivered sequence is ignored.
	dup := encodeClientData(3, 1, 0, 4, []proto.RelMsg{{Seq: 2, Body: []byte("b")}}, nil, 0)
	released, ok = sess.receive(dup, testNow.Add(2*time.Millisecond))
	if !ok || len(released) != 0 {
		t.Fatalf("duplicate release = %q ok=%v, want empty", released, ok)
	}
	if sess.inNext != 4 {
		t.Fatalf("inNext after duplicate = %d, want 4", sess.inNext)
	}
}

func TestAckIsNextExpected(t *testing.T) {
	sess := newSession(4, testAddr("203.0.113.22", 41002), nil, 1, testNow)
	sess.receive(encodeClientData(4, 1, 0, 2, []proto.RelMsg{{Seq: 1, Body: []byte("x")}}, nil, 0), testNow)
	out := sess.flushStandalone(testNow.Add(time.Millisecond), 0)
	if len(out) != 1 {
		t.Fatalf("flush = %d datagrams, want 1", len(out))
	}
	h, _ := relsOf(t, out[0].data)
	if h.Ack != 2 {
		t.Fatalf("ack = %d after receiving seq 1, want 2", h.Ack)
	}
}

func TestRelNextTracksSentSequence(t *testing.T) {
	now := testNow
	s := newTestServer(nil)
	s.now = func() time.Time { return now }
	sock := &socket{out: make(chan outbound, 4)}
	sess := newSession(5, testAddr("203.0.113.23", 41003), sock, 1, testNow)
	s.sessions[5] = sess
	sess.queueReliable([][]byte{[]byte("a"), []byte("b")})
	s.BeginTick(1)
	s.SendTick(&Session{sess: sess}, nil, nil)
	s.EndTick()
	if got := len(sock.out); got != 1 {
		t.Fatalf("first tick emitted %d datagrams, want 1", got)
	}
	first := <-sock.out
	h, _ := relsOf(t, first.data)
	if h.RelNext != 3 {
		t.Fatalf("rel_next = %d, want 3", h.RelNext)
	}
	s.release(first)

	sess.queueReliable([][]byte{[]byte("c")})
	now = testNow.Add(50 * time.Millisecond)
	s.BeginTick(2)
	s.SendTick(&Session{sess: sess}, nil, nil)
	s.EndTick()
	if got := len(sock.out); got != 1 {
		t.Fatalf("second tick emitted %d datagrams, want 1", got)
	}
	second := <-sock.out
	h, rels := relsOf(t, second.data)
	if h.RelNext != 4 {
		t.Fatalf("rel_next = %d, want 4", h.RelNext)
	}
	if got := seqs(rels); !equalSeqs(got, []uint32{3}) {
		t.Fatalf("second tick sequences = %v, want [3]", got)
	}
	s.release(second)
}
