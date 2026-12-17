package net

import (
	"context"
	"encoding/binary"
	"net"
	"testing"
	"time"

	"xenofauna/internal/proto"
)

// TestIntegrationHandshakeWelcome exercises a real socket on ports 7710-7725.
func TestIntegrationHandshakeWelcome(t *testing.T) {
	if testing.Short() {
		t.Skip("integration test skipped with -short")
	}

	h := &recHandler{joinID: 99, joinTick: 7}
	srv, err := New(Config{Host: "127.0.0.1", Port: 7710, Ports: 16})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	srv.SetHandler(h)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Run(ctx) }()
	t.Cleanup(func() {
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("Run returned %v", err)
			}
		case <-time.After(3 * time.Second):
			t.Error("Run did not stop")
		}
	})

	conn, err := net.DialUDP("udp", nil, &net.UDPAddr{IP: net.ParseIP("127.0.0.1"), Port: 7710})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatalf("deadline: %v", err)
	}

	const nonce = uint64(0x0123456789abcdef)
	if _, err := conn.Write(proto.AppendHello(nil, nonce)); err != nil {
		t.Fatalf("send hello: %v", err)
	}
	buf := make([]byte, 2048)
	n, err := conn.Read(buf)
	if err != nil {
		t.Fatalf("read challenge: %v", err)
	}
	if n != 17 || buf[0] != proto.KChallenge {
		t.Fatalf("challenge = %x (len %d), want 17-byte challenge", buf[:n], n)
	}
	if got := binary.LittleEndian.Uint64(buf[1:]); got != nonce {
		t.Fatalf("challenge nonce = %#x, want %#x", got, nonce)
	}
	cookie := binary.LittleEndian.Uint64(buf[9:])

	if _, err := conn.Write(proto.AppendConnect(nil, nonce, cookie)); err != nil {
		t.Fatalf("send connect: %v", err)
	}
	n, err = conn.Read(buf)
	if err != nil {
		t.Fatalf("read accept: %v", err)
	}
	if n != 13 || buf[0] != proto.KAccept {
		t.Fatalf("accept = %x (len %d), want 13-byte accept", buf[:n], n)
	}
	session := binary.LittleEndian.Uint32(buf[9:])
	if session == 0 {
		t.Fatal("accept session id is zero")
	}

	// The in-session HELLO frame triggers Join and a reliable WELCOME.
	welcomePayload := []byte(helloFrame("integration"))
	data := encodeClientData(session, 1, 0, 2, []proto.RelMsg{{Seq: 1, Body: welcomePayload}}, nil, 0)
	if _, err := conn.Write(data); err != nil {
		t.Fatalf("send hello frame: %v", err)
	}

	var welcome []byte
	for welcome == nil {
		n, err = conn.Read(buf)
		if err != nil {
			t.Fatalf("waiting for WELCOME: %v", err)
		}
		if n < proto.DataHdr || buf[0] != proto.KData {
			continue
		}
		hdr, ok := proto.ParseDataHeader(buf[:n])
		if !ok || hdr.Session != session {
			continue
		}
		proto.EachRel(buf[:n], hdr, func(seq uint32, body []byte) bool {
			proto.ForEachFrame(body, func(op uint8, payload []byte) bool {
				if op == proto.SWelcome {
					welcome = append([]byte(nil), payload...)
				}
				return true
			})
			return true
		})
	}

	r := proto.NewR(welcome)
	id, _ := r.U32()
	tick, _ := r.U32()
	x, _ := r.F32()
	y, _ := r.F32()
	name, _ := r.Str()
	if id != 99 || tick != 7 || x != 10 || y != 20 || name != "integration" {
		t.Fatalf("welcome = id %d tick %d x %v y %v name %q", id, tick, x, y, name)
	}

	// A reliable MOVE frame reaches Handler.Input.
	move := encodeClientData(session, 2, 0, 3, []proto.RelMsg{{Seq: 2, Body: moveFrame(1, 1, 0)}}, nil, 0)
	if _, err := conn.Write(move); err != nil {
		t.Fatalf("send move: %v", err)
	}
	gotInput := false
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); {
		h.mu.Lock()
		for _, in := range h.inputs {
			if in.Kind == proto.KindMove && in.Seq == 1 {
				gotInput = true
			}
		}
		h.mu.Unlock()
		if gotInput {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !gotInput {
		t.Fatal("MOVE frame did not reach Handler.Input")
	}

	// A burst exercises the batched reader: one recvmmsg wakeup can return
	// several datagrams, and every one must reach Handler.Input.
	const burst = 8
	for i := 0; i < burst; i++ {
		seq := uint32(3 + i)
		mv := encodeClientData(session, seq, 0, seq+1,
			[]proto.RelMsg{{Seq: seq, Body: moveFrame(seq, 1, 0)}}, nil, 0)
		if _, err := conn.Write(mv); err != nil {
			t.Fatalf("send burst move %d: %v", i, err)
		}
	}
	missing := make(map[uint32]bool, burst)
	for i := 0; i < burst; i++ {
		missing[uint32(3+i)] = true
	}
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline) && len(missing) > 0; {
		h.mu.Lock()
		for _, in := range h.inputs {
			if in.Kind == proto.KindMove {
				delete(missing, in.Seq)
			}
		}
		h.mu.Unlock()
		time.Sleep(10 * time.Millisecond)
	}
	if len(missing) > 0 {
		t.Fatalf("burst moves missing: %v", missing)
	}
}
