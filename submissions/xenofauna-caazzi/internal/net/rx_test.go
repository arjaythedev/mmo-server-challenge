package net

import (
	"context"
	"encoding/binary"
	"net"
	"testing"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

func TestAddr4CompactSourceComparison(t *testing.T) {
	addr := testAddr("203.0.113.20", 46000)
	src := addr4FromUDPAddr(addr)
	if !src.ok {
		t.Fatal("valid IPv4 address did not parse")
	}
	if src.ip != [4]byte{203, 0, 113, 20} || src.port != 46000 {
		t.Fatalf("parsed source = %+v, want 203.0.113.20:46000", src)
	}
	// IPv4-mapped IPv6 forms compare equal to their canonical IPv4 form,
	// matching net.IP.Equal and the old sameAddr behavior.
	mapped := &net.UDPAddr{IP: net.ParseIP("::ffff:203.0.113.20"), Port: 46000}
	if !sameAddr(addr, mapped) || !src.equal(addr4FromUDPAddr(mapped)) {
		t.Fatal("IPv4-mapped source did not compare equal")
	}
	if src.equal(addr4FromUDPAddr(testAddr("203.0.113.21", 46000))) {
		t.Fatal("different IP compared equal")
	}
	if src.equal(addr4FromUDPAddr(testAddr("203.0.113.20", 46001))) {
		t.Fatal("different port compared equal")
	}
	if src.equal(addr4{}) || (addr4{}).equal(addr4{}) {
		t.Fatal("invalid source compared equal")
	}
	if addr4FromUDPAddr(nil).ok {
		t.Fatal("nil address parsed as valid")
	}
	round := src.udpAddr()
	if round == nil || round.Port != addr.Port || !round.IP.Equal(addr.IP) {
		t.Fatalf("udpAddr round-trip = %v, want %v", round, addr)
	}
}

func TestHandleDataCompactSourceAndSpoof(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	addr := testAddr("203.0.113.30", 42000)
	sock := &socket{server: s, out: newOutQueue(8)}
	sess := newSession(1, addr, sock, 1, testNow)
	sess.obs = s.obs
	s.sessions[1] = sess
	s.byAddr[sess.addrKey] = sess

	now := testNow.Add(time.Second)
	s.now = func() time.Time { return now }
	src := addr4FromUDPAddr(addr)
	wrongPort := src
	wrongPort.port++
	wrongIP := src
	wrongIP.ip[3]++

	d := encodeClientData(1, 0, 0, 1, nil, nil, 0)
	s.handleData(wrongPort, d)
	s.handleData(wrongIP, d)
	sess.mu.Lock()
	lastRecv, needAck := sess.lastRecv, sess.needAck
	sess.mu.Unlock()
	if lastRecv.Equal(now) || needAck {
		t.Fatal("spoofed DATA source touched the session")
	}

	s.handleData(src, d)
	sess.mu.Lock()
	lastRecv, needAck = sess.lastRecv, sess.needAck
	sess.mu.Unlock()
	if !lastRecv.Equal(now) || !needAck {
		t.Fatal("valid DATA source did not update the session")
	}

	bye := proto.AppendBye(nil, 1)
	s.handleBye(wrongIP, bye)
	if s.lookup(1) == nil || sess.closed {
		t.Fatal("spoofed BYE closed the session")
	}
	s.handleBye(src, bye)
	if s.lookup(1) != nil || !sess.closed {
		t.Fatal("valid BYE did not close the session")
	}
}

func TestProcessReadBatchMalformedSources(t *testing.T) {
	s, sock := newBatchSocket()
	src := addr4FromUDPAddr(testAddr("203.0.113.40", 47000))
	short := []byte{proto.KData, 1, 2}
	msgs := []readMessage{
		{buf: nil, n: 0, addr: addr4{}},                 // zero length: skipped
		{buf: short, n: len(short), addr: addr4{}},      // missing source: read error
		{buf: short, n: len(short) + 1, addr: src},      // out of bounds: read error
		{buf: short, n: len(short), addr: src},          // short DATA: malformed frame
		{buf: []byte{proto.KData}, n: 1, addr: src},     // short DATA: malformed frame
		{buf: []byte{0xff}, n: 1, addr: src},            // unknown kind: malformed frame
		{buf: []byte{proto.KData}, n: 0, addr: addr4{}}, // zero length wins over bad source
	}
	s.processReadBatch(sock, msgs, len(msgs)-1)
	// The last message is outside n and must be ignored; add one more call
	// with n covering a zero-length message carrying an invalid source.
	s.processReadBatch(sock, msgs[6:], 1)

	counters := published(s)
	if got := counters[obs.CounterDatagramsIn]; got != 3 {
		t.Errorf("datagrams in = %d, want 3", got)
	}
	wantBytes := uint64(len(short) + 1 + 1)
	if got := counters[obs.CounterBytesIn]; got != wantBytes {
		t.Errorf("bytes in = %d, want %d", got, wantBytes)
	}
	if got := counters[obs.CounterReadErrors]; got != 2 {
		t.Errorf("read errors = %d, want 2", got)
	}
	if got := counters[obs.CounterMalformedFrames]; got != 3 {
		t.Errorf("malformed frames = %d, want 3", got)
	}
}

func TestProcessReadBatchDataNoAllocs(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	addr := testAddr("203.0.113.50", 48000)
	sock := &socket{server: s, out: newOutQueue(8)}
	sess := newSession(1, addr, sock, 1, testNow)
	sess.obs = s.obs
	s.sessions[1] = sess

	call := 0
	s.now = func() time.Time {
		call++
		return testNow.Add(time.Duration(call) * 2 * time.Second)
	}
	d := encodeClientData(1, 0, 0, 1, nil, nil, 0)
	msgs := []readMessage{{buf: d, n: len(d), addr: addr4FromUDPAddr(addr)}}
	s.processReadBatch(sock, msgs, 1)

	allocs := testing.AllocsPerRun(1000, func() {
		s.processReadBatch(sock, msgs, 1)
	})
	if allocs != 0 {
		t.Fatalf("DATA batch path allocates %.2f objects per datagram, want 0", allocs)
	}
}

// TestIntegrationBurstServe sends a handshake and a burst larger than one
// readBatchMax batch across a real socket, then checks that every reliable
// MOVE reaches the handler.
func TestIntegrationBurstServe(t *testing.T) {
	if testing.Short() {
		t.Skip("integration test skipped with -short")
	}

	h := &recHandler{joinID: 101, joinTick: 9}
	srv, err := New(Config{Host: "127.0.0.1", Port: 0, Ports: 1})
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
		case <-time.After(5 * time.Second):
			t.Error("Run did not stop")
		}
	})

	port := srv.sockets[0].conn.LocalAddr().(*net.UDPAddr).Port
	conn, err := net.DialUDP("udp", nil, &net.UDPAddr{IP: net.ParseIP("127.0.0.1"), Port: port})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatalf("deadline: %v", err)
	}

	const nonce = uint64(0x1122334455667788)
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

	// Join over the reliable lane so the session is fully established.
	hello := encodeClientData(session, 1, 0, 2,
		[]proto.RelMsg{{Seq: 1, Body: helloFrame("burst")}}, nil, 0)
	if _, err := conn.Write(hello); err != nil {
		t.Fatalf("send join: %v", err)
	}
	for {
		n, err = conn.Read(buf)
		if err != nil {
			t.Fatalf("waiting for WELCOME: %v", err)
		}
		if n < proto.DataHdr || buf[0] != proto.KData {
			continue
		}
		hdr, ok := proto.ParseDataHeader(buf[:n])
		if ok && hdr.Session == session {
			break
		}
	}

	// More than readBatchMax messages exercises multiple recvmmsg batches.
	const burst = readBatchMax + 32
	for i := 0; i < burst; i++ {
		seq := uint32(2 + i)
		mv := encodeClientData(session, seq, 0, seq+1,
			[]proto.RelMsg{{Seq: seq, Body: moveFrame(seq, 1, 0)}}, nil, 0)
		if _, err := conn.Write(mv); err != nil {
			t.Fatalf("send burst move %d: %v", i, err)
		}
	}
	missing := make(map[uint32]bool, burst)
	for i := 0; i < burst; i++ {
		missing[uint32(2+i)] = true
	}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline) && len(missing) > 0; {
		h.mu.Lock()
		for _, in := range h.inputs {
			if in.Kind == proto.KindMove {
				delete(missing, in.Seq)
			}
		}
		h.mu.Unlock()
		time.Sleep(5 * time.Millisecond)
	}
	if len(missing) > 0 {
		t.Fatalf("burst moves missing (%d): %v", len(missing), missing)
	}
}
