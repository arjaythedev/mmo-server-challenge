package net

import (
	"bytes"
	"errors"
	"net"
	"syscall"
	"testing"
	"time"

	"golang.org/x/net/ipv4"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

func newGSOTestSocket(t *testing.T) (*Server, *socket) {
	t.Helper()
	s, sock := newBatchSocket()
	sock.gso = true
	sock.gsoPlan = make([]gsoGroup, 0, sendBatchMax)
	sock.gsoBuf = make([]byte, 0, sendBatchMax*gsoSegmentSize)
	return s, sock
}

func fakeData(addr *net.UDPAddr, tag byte, n int) outbound {
	if n < 1 {
		n = 1
	}
	d := make([]byte, n)
	d[0] = proto.KData
	for i := 1; i < n; i++ {
		d[i] = tag + byte(i)
	}
	return outbound{addr: addr, data: d}
}

func makeDiagData(session, relSeq uint32, tag byte) []byte {
	d, at := proto.AppendDataHeader(nil, session, 0, 1, 1, 0, 1)
	body := bytes.Repeat([]byte{tag}, int(tag%23)+8)
	d = proto.AppendRel(d, relSeq, body)
	d = append(d, tickEndFrame()...)
	proto.SetNRel(d, at, 1)
	return d
}

func TestGSOPlanGrouping(t *testing.T) {
	a := testAddr("203.0.113.10", 45000)
	b := testAddr("203.0.113.11", 45001)
	sameA := &net.UDPAddr{IP: net.ParseIP("203.0.113.10"), Port: 45000}

	cases := []struct {
		name string
		pkts []outbound
		want []gsoGroup // count/multi only
	}{
		{
			name: "singleton data",
			pkts: []outbound{fakeData(a, 1, 20)},
			want: []gsoGroup{{first: 0, count: 1}},
		},
		{
			name: "40 segment cap splits 41",
			pkts: func() []outbound {
				p := make([]outbound, 41)
				for i := range p {
					p[i] = fakeData(a, byte(i), 30+i)
				}
				return p
			}(),
			want: []gsoGroup{{first: 0, count: 40, multi: true}, {first: 40, count: 1}},
		},
		{
			name: "non-DATA breaks group",
			pkts: []outbound{
				fakeData(a, 1, 30), fakeData(a, 2, 40),
				{addr: a, data: []byte{proto.KChallenge, 1, 2, 3}},
				fakeData(a, 3, 50), fakeData(a, 4, 60),
			},
			want: []gsoGroup{{first: 0, count: 2, multi: true}, {first: 2, count: 1}, {first: 3, count: 2, multi: true}},
		},
		{
			name: "address change splits group",
			pkts: []outbound{
				fakeData(a, 1, 30), fakeData(a, 2, 40),
				fakeData(b, 3, 50), fakeData(b, 4, 60),
				fakeData(a, 5, 70),
			},
			want: []gsoGroup{{first: 0, count: 2, multi: true}, {first: 2, count: 2, multi: true}, {first: 4, count: 1}},
		},
		{
			name: "equal IPv4 and port group across values",
			pkts: []outbound{fakeData(a, 1, 30), fakeData(sameA, 2, 40)},
			want: []gsoGroup{{first: 0, count: 2, multi: true}},
		},
		{
			name: "nil address never groups",
			pkts: []outbound{{data: []byte{proto.KData, 1}}, {data: []byte{proto.KData, 2}}},
			want: []gsoGroup{{first: 0, count: 1}, {first: 1, count: 1}},
		},
		{
			name: "oversized and empty stay singleton",
			pkts: []outbound{
				{addr: a, data: append([]byte{proto.KData}, make([]byte, proto.DgramMax)...)},
				fakeData(a, 2, 40),
				{addr: a, data: nil},
				fakeData(a, 3, 50),
			},
			want: []gsoGroup{{first: 0, count: 1}, {first: 1, count: 1}, {first: 2, count: 1}, {first: 3, count: 1}},
		},
		{
			name: "mixed sizes",
			pkts: []outbound{fakeData(a, 1, 10), fakeData(a, 2, proto.DgramMax), fakeData(a, 3, 30)},
			want: []gsoGroup{{first: 0, count: 3, multi: true}},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s, sock := newGSOTestSocket(t)
			groups := planGSO(sock, tc.pkts)
			if len(groups) != len(tc.want) {
				t.Fatalf("groups = %d, want %d", len(groups), len(tc.want))
			}
			for i, w := range tc.want {
				g := groups[i]
				if g.first != w.first || g.count != w.count || g.multi != w.multi {
					t.Fatalf("group %d = {%d %d %v}, want {%d %d %v}", i, g.first, g.count, g.multi, w.first, w.count, w.multi)
				}
				if !g.multi {
					orig := tc.pkts[g.first].data
					if len(orig) == 0 {
						if len(g.data) != 0 {
							t.Fatalf("group %d singleton data = %d, want empty", i, len(g.data))
						}
					} else if len(g.data) != len(orig) || &g.data[0] != &orig[0] {
						t.Fatalf("group %d singleton does not alias original data", i)
					}
				} else {
					if g.count < 2 || g.count > gsoMaxSegs {
						t.Fatalf("group %d multi count = %d", i, g.count)
					}
					if len(g.data) > gsoMaxSegs*gsoSegmentSize {
						t.Fatalf("group %d payload = %d bytes, exceeds cap", i, len(g.data))
					}
				}
			}
			_ = s
		})
	}
}

func TestGSOPaddingAndZeroCopy(t *testing.T) {
	s, sock := newGSOTestSocket(t)
	a := testAddr("203.0.113.20", 46000)
	b := testAddr("203.0.113.21", 46001)
	pkts := []outbound{
		fakeData(a, 1, 10),
		fakeData(a, 2, proto.DgramMax),
		fakeData(a, 3, 30),
		{addr: b, data: []byte{proto.KBye, 1, 2, 3, 4}},
		fakeData(b, 4, 50),
		fakeData(b, 5, 70),
	}
	var got [][]byte
	var oobs [][]byte
	addrs := make([]*net.UDPAddr, 0, 3)
	ptrs := make([][]byte, 0, 3)

	s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, _ int) (int, error) {
		for i := range msgs {
			oobs = append(oobs, msgs[i].OOB)
			addrs = append(addrs, msgs[i].Addr.(*net.UDPAddr))
			ptrs = append(ptrs, msgs[i].Buffers[0])
			got = append(got, append([]byte(nil), msgs[i].Buffers[0]...))
		}
		return len(msgs), nil
	})
	if len(got) != 3 {
		t.Fatalf("messages = %d, want 3", len(got))
	}
	// Message 0: 3 DATA segments, first two padded to 1400, last short.
	if oobs[0] == nil || !bytes.Equal(oobs[0], gsoOOB()) {
		t.Fatalf("group 0 missing UDP_SEGMENT cmsg")
	}
	if len(got[0]) != 2*gsoSegmentSize+30 {
		t.Fatalf("group 0 payload = %d, want %d", len(got[0]), 2*gsoSegmentSize+30)
	}
	if !bytes.Equal(got[0][:10], pkts[0].data) {
		t.Fatal("group 0 segment 0 data mismatch")
	}
	if !bytes.Equal(got[0][10:gsoSegmentSize], make([]byte, gsoSegmentSize-10)) {
		t.Fatal("group 0 segment 0 not zero-padded")
	}
	if !bytes.Equal(got[0][gsoSegmentSize:2*gsoSegmentSize], pkts[1].data) {
		t.Fatal("group 0 segment 1 data mismatch")
	}
	if !bytes.Equal(got[0][2*gsoSegmentSize:], pkts[2].data) {
		t.Fatal("group 0 final segment data mismatch")
	}
	// Message 1: non-DATA singleton, original slice and no OOB.
	if oobs[1] != nil {
		t.Fatal("non-DATA singleton carried OOB")
	}
	if &ptrs[1][0] != &pkts[3].data[0] || addrs[1] != pkts[3].addr {
		t.Fatal("non-DATA singleton did not reuse original slice and address")
	}
	// Message 2: 2 DATA segments.
	if oobs[2] == nil {
		t.Fatal("group 2 missing UDP_SEGMENT cmsg")
	}
	if len(got[2]) != gsoSegmentSize+70 {
		t.Fatalf("group 2 payload = %d, want %d", len(got[2]), gsoSegmentSize+70)
	}
	if !bytes.Equal(got[2][:50], pkts[4].data) {
		t.Fatal("group 2 segment 0 data mismatch")
	}
	if !bytes.Equal(got[2][50:gsoSegmentSize], make([]byte, gsoSegmentSize-50)) {
		t.Fatal("group 2 segment 0 not zero-padded")
	}
	if !bytes.Equal(got[2][gsoSegmentSize:], pkts[5].data) {
		t.Fatal("group 2 final segment data mismatch")
	}
	counters := published(s)
	if got := counters[obs.CounterDatagramsOut]; got != 6 {
		t.Errorf("datagrams out = %d, want 6", got)
	}
	wantBytes := uint64(len(got[0]) + len(got[1]) + len(got[2]))
	if got := counters[obs.CounterBytesOut]; got != wantBytes {
		t.Errorf("bytes out = %d, want %d", got, wantBytes)
	}
	for _, c := range []obs.Counter{obs.CounterWriteErrors, obs.CounterWouldBlock, obs.CounterSendDrops} {
		if got := counters[c]; got != 0 {
			t.Errorf("counter %d = %d, want 0", c, got)
		}
	}
}

func TestGSOSingletonNoCopy(t *testing.T) {
	s, sock := newGSOTestSocket(t)
	addr := testAddr("203.0.113.30", 47000)
	pkts := []outbound{fakeData(addr, 1, 25)}
	var called bool
	s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, _ int) (int, error) {
		called = true
		if len(msgs) != 1 {
			t.Fatalf("messages = %d, want 1", len(msgs))
		}
		if msgs[0].OOB != nil {
			t.Fatal("singleton carried OOB")
		}
		if msgs[0].Buffers[0][0] != pkts[0].data[0] || &msgs[0].Buffers[0][0] != &pkts[0].data[0] {
			t.Fatal("singleton did not reuse original slice")
		}
		return 1, nil
	})
	if !called {
		t.Fatal("send was not called")
	}
}

func TestGSOAllocsSteadyState(t *testing.T) {
	s := newTestServer(nil)
	s.obs = obs.New(false)
	sock := &socket{
		server:  s,
		out:     newOutQueue(64),
		msgs:    make([]ipv4.Message, sendBatchMax),
		bufs:    make([][1][]byte, sendBatchMax),
		gso:     true,
		gsoPlan: make([]gsoGroup, 0, sendBatchMax),
		gsoBuf:  make([]byte, 0, sendBatchMax*gsoSegmentSize),
	}
	addr := testAddr("203.0.113.31", 47001)
	pkts := make([]outbound, 8)
	for i := range pkts {
		pkts[i] = fakeData(addr, byte(i), 40+i)
	}
	send := func(msgs []ipv4.Message, _ int) (int, error) {
		return len(msgs), nil
	}
	allocs := testing.AllocsPerRun(100, func() {
		s.writeBatchCore(sock, pkts, send, nil, nil, time.Time{})
	})
	if allocs != 0 {
		t.Fatalf("GSO writeBatchCore allocs/run = %v, want 0", allocs)
	}
}

func TestGSOPartialSendRetriesRemaining(t *testing.T) {
	for _, tc := range []struct {
		name         string
		firstN       int
		firstErr     error
		wantErrors   uint64
		wantWouldBlk uint64
	}{
		{name: "partial nil error", firstN: 1, firstErr: nil},
		{name: "partial EAGAIN", firstN: 1, firstErr: syscall.EAGAIN, wantErrors: 1, wantWouldBlk: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, sock := newGSOTestSocket(t)
			a := testAddr("203.0.113.40", 48000)
			b := testAddr("203.0.113.41", 48001)
			pkts := []outbound{
				fakeData(a, 1, 30), fakeData(a, 2, 40), fakeData(a, 3, 50),
				fakeData(b, 4, 60), fakeData(b, 5, 70),
				{addr: a, data: []byte{proto.KBye, 1, 2, 3, 4}},
			}
			var captured [][][]byte
			calls := 0
			s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, _ int) (int, error) {
				calls++
				cur := make([][]byte, len(msgs))
				for i := range msgs {
					cur[i] = append([]byte(nil), msgs[i].Buffers[0]...)
				}
				captured = append(captured, cur)
				if calls == 1 {
					if len(msgs) != 3 {
						t.Fatalf("first call messages = %d, want 3", len(msgs))
					}
					return tc.firstN, tc.firstErr
				}
				if calls == 2 {
					if len(msgs) != 2 {
						t.Fatalf("retry call messages = %d, want 2", len(msgs))
					}
					if msgs[0].OOB == nil || msgs[1].OOB != nil {
						t.Fatal("retry messages have wrong GSO status")
					}
					if !bytes.Equal(msgs[0].Buffers[0][:60], pkts[3].data) {
						t.Fatal("retry group b data mismatch")
					}
					if &msgs[1].Buffers[0][0] != &pkts[5].data[0] {
						t.Fatal("retry singleton did not reuse original slice")
					}
					return len(msgs), nil
				}
				t.Fatalf("unexpected send call %d", calls)
				return 0, nil
			})
			if calls != 2 {
				t.Fatalf("send calls = %d, want 2", calls)
			}
			if len(captured) != 2 {
				t.Fatalf("captured calls = %d, want 2", len(captured))
			}
			counters := published(s)
			if got := counters[obs.CounterDatagramsOut]; got != 6 {
				t.Errorf("datagrams out = %d, want 6", got)
			}
			wantBytes := uint64(2*gsoSegmentSize + 50)
			wantBytes += uint64(gsoSegmentSize + 70)
			wantBytes += uint64(len(pkts[5].data))
			if got := counters[obs.CounterBytesOut]; got != wantBytes {
				t.Errorf("bytes out = %d, want %d", got, wantBytes)
			}
			if got := counters[obs.CounterWriteErrors]; got != tc.wantErrors {
				t.Errorf("write errors = %d, want %d", got, tc.wantErrors)
			}
			if got := counters[obs.CounterWouldBlock]; got != tc.wantWouldBlk {
				t.Errorf("would block = %d, want %d", got, tc.wantWouldBlk)
			}
			if got := counters[obs.CounterSendDrops]; got != 0 {
				t.Errorf("send drops = %d, want 0", got)
			}
		})
	}
}

func TestGSOUnsupportedFallback(t *testing.T) {
	unsupported := []struct {
		name string
		err  error
	}{
		{name: "EINVAL", err: syscall.EINVAL},
		{name: "EOPNOTSUPP", err: syscall.EOPNOTSUPP},
		{name: "ENOPROTOOPT", err: syscall.ENOPROTOOPT},
		{name: "EIO", err: syscall.EIO},
		{name: "EMSGSIZE", err: syscall.EMSGSIZE},
		{name: "wrapped OpError", err: &net.OpError{Op: "write", Net: "udp", Err: syscall.EOPNOTSUPP}},
		{name: "wrapped twice", err: errors.Join(errors.New("send failed"), &net.OpError{Op: "write", Net: "udp", Err: syscall.EINVAL})},
	}
	for _, tc := range unsupported {
		t.Run(tc.name, func(t *testing.T) {
			s, sock := newGSOTestSocket(t)
			a := testAddr("203.0.113.50", 49000)
			b := testAddr("203.0.113.51", 49001)
			pkts := []outbound{
				fakeData(a, 1, 30), fakeData(a, 2, 40), fakeData(a, 3, 50),
				{addr: a, data: []byte{proto.KChallenge, 9, 8, 7}},
				fakeData(b, 4, 60), fakeData(b, 5, 70),
			}
			calls := 0
			s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, _ int) (int, error) {
				calls++
				if calls == 1 {
					if len(msgs) != 3 || msgs[0].OOB == nil || msgs[2].OOB == nil {
						t.Fatalf("first call was not a GSO plan: msgs=%d", len(msgs))
					}
					return 0, tc.err
				}
				if calls == 2 {
					if len(msgs) != len(pkts) {
						t.Fatalf("fallback call messages = %d, want %d", len(msgs), len(pkts))
					}
					for i := range msgs {
						if msgs[i].OOB != nil {
							t.Fatalf("fallback msg %d carried OOB", i)
						}
						if msgs[i].Addr != pkts[i].addr {
							t.Fatalf("fallback msg %d addr mismatch", i)
						}
						if len(msgs[i].Buffers[0]) != len(pkts[i].data) ||
							&msgs[i].Buffers[0][0] != &pkts[i].data[0] ||
							!bytes.Equal(msgs[i].Buffers[0], pkts[i].data) {
							t.Fatalf("fallback msg %d data mismatch", i)
						}
					}
					return len(msgs), nil
				}
				t.Fatalf("unexpected send call %d", calls)
				return 0, nil
			})
			if calls != 2 {
				t.Fatalf("send calls = %d, want 2", calls)
			}
			if sock.gso {
				t.Fatal("sock.gso still true after unsupported error")
			}
			counters := published(s)
			if got := counters[obs.CounterDatagramsOut]; got != uint64(len(pkts)) {
				t.Errorf("datagrams out = %d, want %d", got, len(pkts))
			}
			var wantBytes uint64
			for _, p := range pkts {
				wantBytes += uint64(len(p.data))
			}
			if got := counters[obs.CounterBytesOut]; got != wantBytes {
				t.Errorf("bytes out = %d, want %d", got, wantBytes)
			}
			if got := counters[obs.CounterWriteErrors]; got != 1 {
				t.Errorf("write errors = %d, want 1", got)
			}
			if got := counters[obs.CounterWouldBlock]; got != 0 {
				t.Errorf("would block = %d, want 0", got)
			}
			if got := counters[obs.CounterSendDrops]; got != 0 {
				t.Errorf("send drops = %d, want 0", got)
			}
			// Once disabled, later batches stay on the plain path.
			pkts2 := []outbound{fakeData(a, 6, 20), fakeData(a, 7, 21)}
			s.writeBatchWith(sock, pkts2, func(msgs []ipv4.Message, _ int) (int, error) {
				if len(msgs) != 2 {
					t.Fatalf("after disable messages = %d, want 2 plain", len(msgs))
				}
				for i := range msgs {
					if msgs[i].OOB != nil || !bytes.Equal(msgs[i].Buffers[0], pkts2[i].data) {
						t.Fatalf("after disable msg %d not plain", i)
					}
				}
				return len(msgs), nil
			})
		})
	}
}

func TestGSOUnsupportedAfterPartialSend(t *testing.T) {
	s, sock := newGSOTestSocket(t)
	a := testAddr("203.0.113.60", 50000)
	b := testAddr("203.0.113.61", 50001)
	pkts := []outbound{
		fakeData(a, 1, 30), fakeData(a, 2, 40), fakeData(a, 3, 50),
		fakeData(b, 4, 60), fakeData(b, 5, 70),
		{addr: a, data: []byte{proto.KBye, 1, 2, 3, 4}},
	}
	err := &net.OpError{Op: "write", Net: "udp", Err: syscall.EOPNOTSUPP}
	calls := 0
	s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, _ int) (int, error) {
		calls++
		if calls == 1 {
			if len(msgs) != 3 || msgs[0].OOB == nil {
				t.Fatalf("first call was not a GSO plan: msgs=%d", len(msgs))
			}
			return 1, err
		}
		if calls == 2 {
			if len(msgs) != 3 {
				t.Fatalf("fallback call messages = %d, want 3", len(msgs))
			}
			for i := range msgs {
				p := pkts[3+i]
				if msgs[i].OOB != nil {
					t.Fatalf("fallback msg %d carried OOB", i)
				}
				if &msgs[i].Buffers[0][0] != &p.data[0] || !bytes.Equal(msgs[i].Buffers[0], p.data) {
					t.Fatalf("fallback msg %d data mismatch", i)
				}
			}
			return len(msgs), nil
		}
		t.Fatalf("unexpected send call %d", calls)
		return 0, nil
	})
	if calls != 2 {
		t.Fatalf("send calls = %d, want 2", calls)
	}
	if sock.gso {
		t.Fatal("sock.gso still true")
	}
	counters := published(s)
	if got := counters[obs.CounterDatagramsOut]; got != 6 {
		t.Errorf("datagrams out = %d, want 6", got)
	}
	// First GSO group of 3 datagrams sent before the fallback: two padded
	// segments and the final short one.
	wantBytes := uint64(2*gsoSegmentSize + 50)
	wantBytes += uint64(len(pkts[3].data) + len(pkts[4].data) + len(pkts[5].data))
	if got := counters[obs.CounterBytesOut]; got != wantBytes {
		t.Errorf("bytes out = %d, want %d", got, wantBytes)
	}
	if got := counters[obs.CounterWriteErrors]; got != 1 {
		t.Errorf("write errors = %d, want 1", got)
	}
	if got := counters[obs.CounterSendDrops]; got != 0 {
		t.Errorf("send drops = %d, want 0", got)
	}
}

func TestGSOHasGSOMessageTransientErrorFallsBackWithoutDisabling(t *testing.T) {
	for _, tc := range []struct {
		name      string
		firstN    int
		wantStart int
		wantBytes uint64
	}{
		{
			name:      "first call ENOBUFS",
			firstN:    0,
			wantStart: 0,
			wantBytes: func() uint64 {
				var n uint64
				for _, l := range []int{30, 40, 50, 4, 60, 70} {
					n += uint64(l)
				}
				return n
			}(),
		},
		{
			name:      "partial ENOBUFS",
			firstN:    1,
			wantStart: 3,
			wantBytes: uint64(2*gsoSegmentSize+50) + uint64(4+60+70),
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, sock := newGSOTestSocket(t)
			a := testAddr("203.0.113.64", 50004)
			b := testAddr("203.0.113.65", 50005)
			pkts := []outbound{
				fakeData(a, 1, 30), fakeData(a, 2, 40), fakeData(a, 3, 50),
				{addr: a, data: []byte{proto.KChallenge, 9, 8, 7}},
				fakeData(b, 4, 60), fakeData(b, 5, 70),
			}
			calls := 0
			s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, _ int) (int, error) {
				calls++
				if calls == 1 {
					if len(msgs) != 3 || msgs[0].OOB == nil || msgs[2].OOB == nil {
						t.Fatalf("first call was not a GSO plan: msgs=%d", len(msgs))
					}
					return tc.firstN, syscall.ENOBUFS
				}
				if calls == 2 {
					want := pkts[tc.wantStart:]
					if len(msgs) != len(want) {
						t.Fatalf("fallback call messages = %d, want %d", len(msgs), len(want))
					}
					for i := range msgs {
						p := want[i]
						if msgs[i].OOB != nil {
							t.Fatalf("fallback msg %d carried OOB", i)
						}
						if msgs[i].Addr != p.addr {
							t.Fatalf("fallback msg %d addr mismatch", i)
						}
						if len(msgs[i].Buffers[0]) != len(p.data) ||
							&msgs[i].Buffers[0][0] != &p.data[0] ||
							!bytes.Equal(msgs[i].Buffers[0], p.data) {
							t.Fatalf("fallback msg %d data mismatch", i)
						}
					}
					return len(msgs), nil
				}
				t.Fatalf("unexpected send call %d", calls)
				return 0, nil
			})
			if calls != 2 {
				t.Fatalf("send calls = %d, want 2", calls)
			}
			if !sock.gso {
				t.Fatal("transient GSO-bearing error disabled sock.gso")
			}
			counters := published(s)
			if got := counters[obs.CounterDatagramsOut]; got != uint64(len(pkts)) {
				t.Errorf("datagrams out = %d, want %d", got, len(pkts))
			}
			if got := counters[obs.CounterBytesOut]; got != tc.wantBytes {
				t.Errorf("bytes out = %d, want %d", got, tc.wantBytes)
			}
			if got := counters[obs.CounterWriteErrors]; got != 1 {
				t.Errorf("write errors = %d, want 1", got)
			}
			if got := counters[obs.CounterWouldBlock]; got != 0 {
				t.Errorf("would block = %d, want 0", got)
			}
			if got := counters[obs.CounterSendDrops]; got != 0 {
				t.Errorf("send drops = %d, want 0", got)
			}
			// A later batch still uses GSO.
			pkts2 := []outbound{fakeData(a, 6, 20), fakeData(a, 7, 21)}
			s.writeBatchWith(sock, pkts2, func(msgs []ipv4.Message, _ int) (int, error) {
				if len(msgs) != 1 || msgs[0].OOB == nil {
					t.Fatalf("later batch did not use GSO: msgs=%d oob=%v", len(msgs), msgs[0].OOB)
				}
				return len(msgs), nil
			})
		})
	}
}

func TestGSOUnsupportedErrorWithoutGSOMessageDoesNotDisable(t *testing.T) {
	s, sock := newGSOTestSocket(t)
	a := testAddr("203.0.113.62", 50002)
	pkts := []outbound{
		fakeData(a, 1, 30),
		{addr: a, data: []byte{proto.KBye, 1, 2, 3, 4}},
	}
	s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, _ int) (int, error) {
		if len(msgs) != 2 || msgs[0].OOB != nil || msgs[1].OOB != nil {
			t.Fatalf("expected two plain singleton messages")
		}
		return 0, syscall.EOPNOTSUPP
	})
	if !sock.gso {
		t.Fatal("sock.gso disabled by an error on a plain-only attempt")
	}
	counters := published(s)
	if got := counters[obs.CounterSendDrops]; got != 2 {
		t.Errorf("send drops = %d, want 2", got)
	}
}

func TestGSOLoopbackDelivery(t *testing.T) {
	if !gsoSupported() {
		t.Skip("GSO unsupported on this platform")
	}
	t.Setenv("XF_SEND_GSO", "1")
	t.Setenv("XF_SEND_BATCH", "1")
	s, err := New(Config{Host: "127.0.0.1", Port: 0, Ports: 1, Obs: obs.New(true)})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer s.closeSockets()
	sock := s.sockets[0]
	if !sock.gso {
		t.Fatal("default Linux batch socket did not enable GSO")
	}
	recv, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		t.Fatalf("listen receiver: %v", err)
	}
	defer recv.Close()
	dst := recv.LocalAddr().(*net.UDPAddr)

	orig := [][]byte{
		makeDiagData(1, 10, 3),
		makeDiagData(2, 20, 7),
		makeDiagData(3, 30, 11),
	}
	for i := range orig {
		if len(orig[i]) >= proto.DgramMax {
			t.Fatalf("test datagram %d too large: %d", i, len(orig[i]))
		}
	}
	pkts := make([]outbound, len(orig))
	for i := range orig {
		pkts[i] = outbound{addr: dst, data: orig[i]}
	}
	s.writeBatch(sock, pkts)
	if !sock.gso {
		t.Fatal("loopback send disabled GSO; kernel rejected UDP_SEGMENT")
	}

	_ = recv.SetReadDeadline(time.Now().Add(2 * time.Second))
	for i := range orig {
		buf := make([]byte, 2048)
		n, _, err := recv.ReadFromUDP(buf)
		if err != nil {
			t.Fatalf("read datagram %d: %v", i, err)
		}
		got := buf[:n]
		if i < len(orig)-1 {
			if n != proto.DgramMax {
				t.Fatalf("datagram %d len = %d, want padded %d", i, n, proto.DgramMax)
			}
			if !bytes.Equal(got[:len(orig[i])], orig[i]) {
				t.Fatalf("datagram %d payload prefix mismatch", i)
			}
			for off := len(orig[i]); off < n; off++ {
				if got[off] != 0 {
					t.Fatalf("datagram %d padding byte %d = %d, want 0", i, off, got[off])
				}
			}
		} else {
			if n != len(orig[i]) {
				t.Fatalf("final datagram len = %d, want %d", n, len(orig[i]))
			}
			if !bytes.Equal(got, orig[i]) {
				t.Fatalf("final datagram data mismatch")
			}
		}
		wantParsed, ok := proto.ParseData(orig[i])
		if !ok {
			t.Fatalf("original datagram %d did not parse", i)
		}
		gotParsed, ok := proto.ParseData(got)
		if !ok {
			t.Fatalf("received datagram %d did not parse", i)
		}
		if gotParsed.Header.Session != wantParsed.Header.Session ||
			gotParsed.Header.Tick != wantParsed.Header.Tick ||
			gotParsed.Header.NRel != wantParsed.Header.NRel ||
			!bytes.Equal(gotParsed.Unrel, wantParsed.Unrel) ||
			len(gotParsed.Rel) != len(wantParsed.Rel) {
			t.Fatalf("datagram %d parsed fields mismatch: got %+v, want %+v", i, gotParsed, wantParsed)
		}
		for r := range wantParsed.Rel {
			if gotParsed.Rel[r].Seq != wantParsed.Rel[r].Seq ||
				!bytes.Equal(gotParsed.Rel[r].Body, wantParsed.Rel[r].Body) {
				t.Fatalf("datagram %d reliable message %d mismatch", i, r)
			}
		}
		// Also exercise the zero-allocation parse path used on the receive hot path.
		gotHdr, ok := proto.ParseDataHeader(got)
		if !ok {
			t.Fatalf("ParseDataHeader failed on datagram %d", i)
		}
		if !proto.EachRel(got, gotHdr, func(seq uint32, body []byte) bool {
			return seq == wantParsed.Rel[0].Seq && bytes.Equal(body, wantParsed.Rel[0].Body)
		}) {
			t.Fatalf("EachRel failed on datagram %d", i)
		}
		if _, ok := proto.ParseDataHeader(got); !ok || !bytes.Equal(proto.UnrelFrames(got, gotHdr), wantParsed.Unrel) {
			t.Fatalf("UnrelFrames mismatch on datagram %d", i)
		}
	}
	counters := published(s)
	if got := counters[obs.CounterDatagramsOut]; got != uint64(len(orig)) {
		t.Errorf("datagrams out = %d, want %d", got, len(orig))
	}
}

func TestGSOEnvOptOutProducesPlainMessages(t *testing.T) {
	newServer := func(t *testing.T, gsoEnv string) (*Server, *socket) {
		t.Helper()
		t.Setenv("XF_SEND_GSO", gsoEnv)
		t.Setenv("XF_SEND_BATCH", "1")
		s, err := New(Config{Host: "127.0.0.1", Port: 0, Ports: 1, Obs: obs.New(true)})
		if err != nil {
			t.Fatalf("New: %v", err)
		}
		t.Cleanup(s.closeSockets)
		return s, s.sockets[0]
	}

	t.Run("opt out", func(t *testing.T) {
		s, sock := newServer(t, "0")
		if sock.gso {
			t.Fatal("XF_SEND_GSO=0 still enabled GSO")
		}
		if sock.gsoBuf != nil || sock.gsoPlan != nil {
			t.Fatal("XF_SEND_GSO=0 allocated GSO scratch")
		}
		a := testAddr("203.0.113.70", 51000)
		pkts := []outbound{
			fakeData(a, 1, 30), fakeData(a, 2, 40), fakeData(a, 3, 50),
		}
		calls := 0
		var captured [][]byte
		s.writeBatchWith(sock, pkts, func(msgs []ipv4.Message, _ int) (int, error) {
			calls++
			if len(msgs) != len(pkts) {
				t.Fatalf("plain send messages = %d, want %d", len(msgs), len(pkts))
			}
			for i := range msgs {
				if msgs[i].OOB != nil {
					t.Fatalf("plain msg %d carried OOB", i)
				}
				if &msgs[i].Buffers[0][0] != &pkts[i].data[0] || !bytes.Equal(msgs[i].Buffers[0], pkts[i].data) {
					t.Fatalf("plain msg %d data mismatch", i)
				}
				captured = append(captured, append([]byte(nil), msgs[i].Buffers[0]...))
			}
			return len(msgs), nil
		})
		if calls != 1 {
			t.Fatalf("send calls = %d, want 1", calls)
		}
		var wantBytes uint64
		for i, p := range pkts {
			if !bytes.Equal(captured[i], p.data) {
				t.Fatalf("captured msg %d differs from base bytes", i)
			}
			wantBytes += uint64(len(p.data))
		}
		counters := published(s)
		if got := counters[obs.CounterDatagramsOut]; got != uint64(len(pkts)) {
			t.Errorf("datagrams out = %d, want %d", got, len(pkts))
		}
		if got := counters[obs.CounterBytesOut]; got != wantBytes {
			t.Errorf("bytes out = %d, want %d", got, wantBytes)
		}
		if got := counters[obs.CounterSendDrops]; got != 0 {
			t.Errorf("send drops = %d, want 0", got)
		}
	})

	t.Run("default", func(t *testing.T) {
		_, sock := newServer(t, "")
		if gsoSupported() != sock.gso {
			t.Fatalf("default sock.gso = %v, want %v", sock.gso, gsoSupported())
		}
	})
}
