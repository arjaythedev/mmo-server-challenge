package net

import (
	"encoding/binary"
	"testing"
	"time"

	"xenofauna/internal/proto"
)

func TestHelloProducesSmallerChallenge(t *testing.T) {
	s := newTestServer(nil)
	addr := testAddr("203.0.113.7", 40000)
	nonce := uint64(0x1122334455667788)

	hello := proto.AppendHello(nil, nonce)
	if len(hello) != 32 {
		t.Fatalf("hello length = %d, want 32", len(hello))
	}
	challenge := s.challengeFor(addr, nonce, testNow)
	if len(challenge) >= len(hello) {
		t.Fatalf("challenge length %d is not smaller than hello %d", len(challenge), len(hello))
	}
	if len(challenge) != 17 {
		t.Fatalf("challenge length = %d, want 17", len(challenge))
	}
	if challenge[0] != proto.KChallenge {
		t.Fatalf("challenge kind = %d, want %d", challenge[0], proto.KChallenge)
	}
	if got := binary.LittleEndian.Uint64(challenge[1:]); got != nonce {
		t.Fatalf("challenge nonce = %#x, want %#x", got, nonce)
	}
	if got := binary.LittleEndian.Uint64(challenge[9:]); got == 0 {
		t.Fatal("challenge cookie is zero")
	}
}

func TestConnectRejectsBadCookie(t *testing.T) {
	s := newTestServer(nil)
	addr := testAddr("203.0.113.8", 40001)
	nonce := uint64(9)

	if _, ok := s.connect(nil, addr, nonce, 1, testNow); ok {
		t.Fatal("connect accepted a forged cookie")
	}
	if len(s.sessions) != 0 {
		t.Fatalf("sessions = %d after rejected connect, want 0", len(s.sessions))
	}
}

func TestConnectAcceptsAndReusesNonce(t *testing.T) {
	s := newTestServer(nil)
	addr := testAddr("203.0.113.9", 40002)
	nonce := uint64(77)
	cookie := s.cookieFor(addr, nonce, testNow)

	id1, ok := s.connect(nil, addr, nonce, cookie, testNow)
	if !ok || id1 == 0 {
		t.Fatalf("connect = (%d,%v), want a valid id", id1, ok)
	}
	if len(s.sessions) != 1 {
		t.Fatalf("sessions = %d, want 1", len(s.sessions))
	}

	id2, ok := s.connect(nil, addr, nonce, cookie, testNow.Add(time.Millisecond))
	if !ok || id2 != id1 {
		t.Fatalf("same-nonce reconnect = (%d,%v), want (%d,true)", id2, ok, id1)
	}
	if len(s.sessions) != 1 {
		t.Fatalf("sessions = %d after reconnect, want 1", len(s.sessions))
	}
}

func TestConnectDifferentNonceReplacesSession(t *testing.T) {
	h := &recHandler{}
	s := newTestServer(h)
	addr := testAddr("203.0.113.10", 40003)

	nonce1 := uint64(1)
	cookie1 := s.cookieFor(addr, nonce1, testNow)
	id1, ok := s.connect(nil, addr, nonce1, cookie1, testNow)
	if !ok {
		t.Fatal("first connect rejected")
	}
	sess := s.lookup(id1)
	sess.mu.Lock()
	sess.joined = true
	sess.playerID = 4242
	sess.mu.Unlock()

	nonce2 := uint64(2)
	cookie2 := s.cookieFor(addr, nonce2, testNow)
	id2, ok := s.connect(nil, addr, nonce2, cookie2, testNow)
	if !ok {
		t.Fatal("second connect rejected")
	}
	if id2 == id1 {
		t.Fatalf("different nonce reused session id %d", id1)
	}
	if s.lookup(id1) != nil {
		t.Fatal("old session still indexed")
	}
	if got := s.lookup(id2); got == nil {
		t.Fatal("new session missing")
	}
	if left := h.leftIDs(); len(left) != 1 || left[0] != 4242 {
		t.Fatalf("Left = %v, want [4242]", left)
	}
}

func TestCookieBoundToAddressAndEpoch(t *testing.T) {
	s := newTestServer(nil)
	addr := testAddr("203.0.113.11", 40004)
	other := testAddr("203.0.113.11", 40005)
	nonce := uint64(5)
	cookie := s.cookieFor(addr, nonce, testNow)

	if !s.verifyCookie(addr, nonce, cookie, testNow) {
		t.Fatal("cookie rejected at its own address")
	}
	if s.verifyCookie(other, nonce, cookie, testNow) {
		t.Fatal("cookie accepted at a different port")
	}
	if s.verifyCookie(testAddr("203.0.113.12", 40004), nonce, cookie, testNow) {
		t.Fatal("cookie accepted at a different IP")
	}

	epoch := cookieEpochFor(testNow)
	prev := s.cookieAt(addr, nonce, epoch-1)
	if !s.verifyCookie(addr, nonce, prev, testNow) {
		t.Fatal("previous-epoch cookie rejected")
	}
	old := s.cookieAt(addr, nonce, epoch-2)
	if s.verifyCookie(addr, nonce, old, testNow) {
		t.Fatal("two-epoch-old cookie accepted")
	}
}

func TestSessionTimeout(t *testing.T) {
	sess := newSession(1, testAddr("203.0.113.13", 40006), nil, 1, testNow)
	if sess.timedOut(testNow.Add(5 * time.Second)) {
		t.Fatal("session timed out at exactly 5s")
	}
	if !sess.timedOut(testNow.Add(5*time.Second + time.Millisecond)) {
		t.Fatal("session did not time out after 5s")
	}
}

func TestBacklogCap(t *testing.T) {
	sess := newSession(1, testAddr("203.0.113.14", 40007), nil, 1, testNow)
	body := make([]byte, 64*1024)
	for i := 0; i < 8; i++ {
		if sess.queueReliable([][]byte{body}) {
			t.Fatalf("overflow at %d KB, want overflow only above 512 KB", (i+1)*64)
		}
	}
	if !sess.queueReliable([][]byte{[]byte("x")}) {
		t.Fatal("queue accepted data beyond the 512 KB cap")
	}
}
