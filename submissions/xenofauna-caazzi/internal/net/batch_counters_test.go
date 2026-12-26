package net

import (
	"errors"
	"syscall"
	"testing"

	"golang.org/x/net/ipv4"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

// newBatchSocket builds a minimal socket with the writer scratch initialized
// exactly like New does, plus an enabled recorder, for direct batch tests.
func newBatchSocket() (*Server, *socket) {
	s := newTestServer(nil)
	s.obs = obs.New(true)
	sock := &socket{
		server: s,
		out:    newOutQueue(64),
		msgs:   make([]ipv4.Message, sendBatchMax),
		bufs:   make([][1][]byte, sendBatchMax),
	}
	return s, sock
}

func batchPackets() []outbound {
	pkts := make([]outbound, 5)
	for i := range pkts {
		pkts[i] = outbound{
			addr: testAddr("203.0.113.10", 45000+i),
			data: make([]byte, i+1),
		}
	}
	return pkts
}

func countBatchAttempts(t *testing.T, pkts []outbound, offsets []int, calls *int) func([]ipv4.Message, int) (int, error) {
	t.Helper()
	return func(msgs []ipv4.Message, _ int) (int, error) {
		call := *calls
		*calls = *calls + 1
		if call >= len(offsets) {
			t.Fatalf("unexpected send call %d", call)
		}
		off := offsets[call]
		if len(msgs) != len(pkts)-off {
			t.Fatalf("call %d: %d msgs, want %d", call, len(msgs), len(pkts)-off)
		}
		for i := range msgs {
			p := pkts[off+i]
			if msgs[i].Addr != p.addr {
				t.Fatalf("call %d msg %d: addr = %v, want %v", call, i, msgs[i].Addr, p.addr)
			}
			if len(msgs[i].Buffers) != 1 || len(msgs[i].Buffers[0]) != len(p.data) {
				t.Fatalf("call %d msg %d: buffer len = %d, want %d", call, i, len(msgs[i].Buffers[0]), len(p.data))
			}
			if msgs[i].N != 0 || msgs[i].NN != 0 {
				t.Fatalf("call %d msg %d: stale N=%d NN=%d", call, i, msgs[i].N, msgs[i].NN)
			}
		}
		return 0, nil
	}
}

func TestWriteBatchCountersSuccess(t *testing.T) {
	s, sock := newBatchSocket()
	pkts := batchPackets()
	calls := 0
	fn := countBatchAttempts(t, pkts, []int{0}, &calls)
	s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, flags int) (int, error) {
		fn(msgs, flags)
		return len(msgs), nil
	})
	if calls != 1 {
		t.Fatalf("send calls = %d, want 1", calls)
	}
	counters := published(s)
	if got := counters[obs.CounterDatagramsOut]; got != 5 {
		t.Errorf("datagrams out = %d, want 5", got)
	}
	if got := counters[obs.CounterBytesOut]; got != 15 {
		t.Errorf("bytes out = %d, want 15", got)
	}
	for _, c := range []obs.Counter{obs.CounterWriteErrors, obs.CounterWouldBlock, obs.CounterSendDrops} {
		if got := counters[c]; got != 0 {
			t.Errorf("counter %d = %d, want 0", c, got)
		}
	}
}

func TestWriteBatchCountersPartialWrite(t *testing.T) {
	s, sock := newBatchSocket()
	pkts := batchPackets()
	calls := 0
	fn := countBatchAttempts(t, pkts, []int{0, 2}, &calls)
	results := []int{2, 3}
	s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, flags int) (int, error) {
		fn(msgs, flags)
		n := results[calls-1]
		return n, nil
	})
	if calls != 2 {
		t.Fatalf("send calls = %d, want 2", calls)
	}
	counters := published(s)
	if got := counters[obs.CounterDatagramsOut]; got != 5 {
		t.Errorf("datagrams out = %d, want 5", got)
	}
	if got := counters[obs.CounterBytesOut]; got != 15 {
		t.Errorf("bytes out = %d, want 15", got)
	}
	for _, c := range []obs.Counter{obs.CounterWriteErrors, obs.CounterWouldBlock, obs.CounterSendDrops} {
		if got := counters[c]; got != 0 {
			t.Errorf("counter %d = %d, want 0", c, got)
		}
	}
}

func TestWriteBatchCountersEAGAINThenDrop(t *testing.T) {
	s, sock := newBatchSocket()
	pkts := batchPackets()
	calls := 0
	fn := countBatchAttempts(t, pkts, []int{0, 1, 1}, &calls)
	boom := errors.New("boom")
	s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, flags int) (int, error) {
		fn(msgs, flags)
		switch calls {
		case 1:
			return 1, syscall.EAGAIN
		case 2:
			return 0, syscall.EWOULDBLOCK
		default:
			return 2, boom
		}
	})
	if calls != 3 {
		t.Fatalf("send calls = %d, want 3", calls)
	}
	counters := published(s)
	if got := counters[obs.CounterDatagramsOut]; got != 3 {
		t.Errorf("datagrams out = %d, want 3", got)
	}
	if got := counters[obs.CounterBytesOut]; got != 6 {
		t.Errorf("bytes out = %d, want 6", got)
	}
	if got := counters[obs.CounterWriteErrors]; got != 3 {
		t.Errorf("write errors = %d, want 3", got)
	}
	if got := counters[obs.CounterWouldBlock]; got != 2 {
		t.Errorf("would block = %d, want 2", got)
	}
	if got := counters[obs.CounterSendDrops]; got != 2 {
		t.Errorf("send drops = %d, want 2", got)
	}
}

func TestWriteBatchCountersImmediateErrorDrop(t *testing.T) {
	s, sock := newBatchSocket()
	pkts := batchPackets()
	calls := 0
	fn := countBatchAttempts(t, pkts, []int{0}, &calls)
	s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, flags int) (int, error) {
		fn(msgs, flags)
		return 1, errors.New("boom")
	})
	if calls != 1 {
		t.Fatalf("send calls = %d, want 1", calls)
	}
	counters := published(s)
	if got := counters[obs.CounterDatagramsOut]; got != 1 {
		t.Errorf("datagrams out = %d, want 1", got)
	}
	if got := counters[obs.CounterBytesOut]; got != 1 {
		t.Errorf("bytes out = %d, want 1", got)
	}
	if got := counters[obs.CounterWriteErrors]; got != 1 {
		t.Errorf("write errors = %d, want 1", got)
	}
	if got := counters[obs.CounterWouldBlock]; got != 0 {
		t.Errorf("would block = %d, want 0", got)
	}
	if got := counters[obs.CounterSendDrops]; got != 4 {
		t.Errorf("send drops = %d, want 4", got)
	}
}

func TestProcessReadBatchCounters(t *testing.T) {
	s, sock := newBatchSocket()
	hello := func(nonce uint64, pad int) []byte {
		d := proto.AppendHello(nil, nonce)
		for i := 0; i < pad; i++ {
			d = append(d, 0)
		}
		return d
	}
	mk := func(addr bool, d []byte) readMessage {
		buf := make([]byte, len(d))
		copy(buf, d)
		m := readMessage{buf: buf, n: len(d)}
		if addr {
			m.addr = addr4FromUDPAddr(testAddr("203.0.113.20", 46000))
		}
		return m
	}
	valid1 := hello(1, 0)
	valid2 := hello(2, 1)
	valid3 := hello(3, 0)
	msgs := []readMessage{
		mk(true, hello(9, 0)),
		mk(false, hello(10, 0)),
		mk(true, valid1),
		mk(false, hello(11, 0)),
		mk(true, valid2),
		mk(true, valid3),
		mk(true, hello(12, 0)),
	}
	msgs[0].n = 0
	// Only the first six messages are part of the batch; the seventh must be
	// ignored even though it is a valid datagram.
	s.processReadBatch(sock, msgs, 6)

	counters := published(s)
	if got := counters[obs.CounterDatagramsIn]; got != 3 {
		t.Errorf("datagrams in = %d, want 3", got)
	}
	wantBytes := uint64(len(valid1) + len(valid2) + len(valid3))
	if got := counters[obs.CounterBytesIn]; got != wantBytes {
		t.Errorf("bytes in = %d, want %d", got, wantBytes)
	}
	if got := counters[obs.CounterReadErrors]; got != 2 {
		t.Errorf("read errors = %d, want 2", got)
	}
	if got := sock.out.len(); got != 3 {
		t.Errorf("queued challenges = %d, want 3", got)
	}
}
