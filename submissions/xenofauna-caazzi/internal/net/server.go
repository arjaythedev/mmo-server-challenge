package net

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"golang.org/x/net/ipv4"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

// sendBatchMax caps one sendmmsg call. 64 small datagrams stay well under
// IOV_MAX and amortise the syscall over a whole tick burst.
const sendBatchMax = 64

// readBatchMax caps one recvmmsg call. A busy socket usually has several
// datagrams queued per wakeup, so one syscall drains the burst instead of one
// per datagram.
const readBatchMax = 64

// readBufSize is the per-datagram receive buffer. Inbound frames are small;
// 2 KiB matches the previous single-datagram buffer.
const readBufSize = 2048

// Per-socket kernel UDP buffers. The base benchmark host tuning caps socket
// buffers at 16 MiB; setup.sh raises the ceiling to 64 MiB, so these 32 MiB
// requests become the kernel's doubled 64 MiB buffers. They absorb dense
// post-jump send bursts without stalling or dropping datagrams. The kernel
// clamps them to lower ceilings on other hosts.
const (
	socketReadBuffer  = 32 << 20
	socketWriteBuffer = 32 << 20
)

// gaugeSweepInterval is how often the scheduler rescans sessions to refresh
// the reliable backlog and oldest-inflight gauges. They are observability
// only, so a coarse cadence avoids turning every 50 ms scheduler pass into a
// full session scan.
const gaugeSweepInterval = time.Second

// sendQueueDepth is the per-socket writer backlog. Players are spread over 16
// sockets and each sends up to 3 datagrams per tick at 20,000, so a worst-case
// tick queues 1,250 * 3 = 3,750 datagrams per socket. 4,096 leaves headroom
// above a full tick burst so a momentarily behind writer does not evict within
// one tick. On overflow the queue evicts the oldest STATE-only datagram first
// in O(1) time so TICK_END datagrams survive a writer stall. If every queue is
// full the datagrams held are at most depth * DgramMax per socket, about 88 MiB
// of datagram buffers across 16 sockets plus roughly 5 MiB of queue nodes.
const sendQueueDepth = 4096

// Config configures a Server. New binds Port through Port+Ports-1 on Host.
type Config struct {
	Host  string        // bind address, for example "0.0.0.0"
	Port  uint16        // first port
	Ports int           // number of sockets, 16 in production
	Seed  uint64        // reserved for tests; cookies always use crypto randomness
	Obs   *obs.Recorder // optional telemetry recorder
}

// Handler is the engine side of the transport. All methods are called from the
// socket reader goroutines, never while the transport holds a lock, so they may
// call back into SendReliable.
type Handler interface {
	// Join is called when a HELLO frame arrives on an open session. It returns
	// the player id, the tick to stamp in WELCOME, and the spawn position.
	// session is the transport-level session id, so the engine can associate
	// the returned player with the connection that must receive its input.
	Join(session uint32, name string) (id uint32, tick uint32, x, y float32)
	// Input is called for every valid core MOVE, USE and LAYER frame.
	Input(session uint32, msg proto.Client)
	// ExtInput is called for every frame with opcode >= proto.ExtFirst. The
	// payload is the raw frame body and aliases the read buffer, so the handler
	// must copy anything it keeps. Unknown extension opcodes are ignored by
	// the handler; they are never a malformed core frame.
	ExtInput(session uint32, op uint8, payload []byte)
	// Left is called once when a session closes or times out.
	Left(id uint32)
}

// handlerBox lets SetHandler store a possibly nil Handler atomically.
type handlerBox struct{ h Handler }

// Server is the UDP transport for all bound ports.
type Server struct {
	cfg      Config
	now      func() time.Time
	obs      *obs.Recorder
	schedObs *obs.Observer

	handler atomic.Value // *handlerBox
	key     [cookieKeySize]byte

	sockets []*socket

	// sendGate is the phase gate between the scheduler's standalone passes and
	// tick commits. schedule holds the read side across due processing and
	// enqueue; EndTick holds the write side across per-socket batch enqueue and
	// the lastTick/gathering update. Session state is built outside it, and no
	// session, server or queue lock is ever held while acquiring it.
	sendGate sync.RWMutex

	mu       sync.RWMutex
	sessions map[uint32]*session
	byAddr   map[string]*session
	nextID   uint32

	batching  atomic.Bool
	batchTick atomic.Uint32
	lastTick  atomic.Uint32

	// gathering is true from BeginTick until EndTick has committed the staged
	// snapshots. The scheduler skips send work during that window so a viewer's
	// reliable frames stay in the tick snapshot instead of racing out as an
	// extra standalone datagram.
	gathering atomic.Bool

	// schedMu guards the next-due heap and schedDeferred. It is a leaf lock:
	// never acquire sess.mu, s.mu or outMu while holding it.
	schedMu       sync.Mutex
	schedHeap     []schedEntry
	schedDeferred bool

	// scheduleMu serializes scheduler passes so the scratch slices below are
	// owned by one pass at a time. schedDue reuses the popped entry backing
	// across passes; schedOut reuses the standalone enqueue list.
	scheduleMu sync.Mutex
	schedDue   []schedEntry
	schedOut   []schedDatagram

	// gaugeMu serializes gaugeBuf between concurrent scheduler calls;
	// gaugeSweepAt is guarded by schedMu.
	gaugeMu      sync.Mutex
	gaugeBuf     []*session
	gaugeSweepAt time.Time

	// commitBuf and commitRuns are the server-owned scratch used by EndTick to
	// collect staged tick datagrams and their per-socket contiguous ranges
	// before enqueueing them under sendGate. commitSocks parallel commitBuf for
	// direct servers with no bound sockets, where one commit can mix sockets.
	// commitVictims is the reused eviction victim scratch for batch enqueues.
	// Only the tick goroutine runs EndTick.
	commitBuf     []outbound
	commitSocks   []*socket
	commitRuns    []commitRun
	commitVictims []outbound

	// batchSend selects sendmmsg on the writer path. XF_SEND_BATCH=0 keeps
	// the serial WriteToUDP fallback for A/B comparison and debugging.
	batchSend bool

	// gsoSend enables UDP GSO coalescing on batched sockets when the platform
	// supports it. XF_SEND_GSO=0 keeps the plain sendmmsg path for A/B.
	gsoSend bool

	// pool recycles DATA datagrams between the send fan-out and the socket
	// writer. Buffers are capped at DgramMax and owned by the writer until it
	// returns them. poolHook, when set by tests, observes every buffer return
	// instead of putting it into pool.
	pool       sync.Pool
	poolHook   func(*dgramBuf)
	poolHookMu sync.Mutex
}

// socket owns one bound UDP socket, its writer queue and its reader state.
type socket struct {
	server    *Server
	conn      *net.UDPConn
	pc        *ipv4.PacketConn
	out       *outQueue
	highWater atomic.Int64

	// sessions is the stable per-socket order used by EndTick. It is guarded
	// by Server.mu; removed sessions leave a nil slot so the survivors keep
	// their relative order until a compaction.
	sessions []*session
	live     int
	dead     int

	// Per-caller observer handles for the hot histograms. The reader goroutine
	// owns readObs and the writer goroutine owns writeObs.
	readObs  *obs.Observer
	writeObs *obs.Observer

	// Writer-owned scratch reused by every batch. Only writeLoop touches it.
	msgs  []ipv4.Message
	bufs  [][1][]byte
	batch []outbound

	// Writer-owned GSO state. gso is cleared if the kernel rejects
	// UDP_SEGMENT, after which the plain sendmmsg path takes over.
	gso     bool
	gsoPlan []gsoGroup
	gsoBuf  []byte

	// Reader-owned scratch reused by every batch. Only readLoop touches it.
	rmsgs      []ipv4.Message // ipv4.ReadBatch fallback scratch
	readMsgs   []readMessage  // compact fallback batch scratch
	rxReleased [][]byte       // released reliable bodies per DATA datagram
	rawConn    syscall.RawConn
	rawRead    rawReadState
}

type outbound struct {
	addr       *net.UDPAddr
	data       []byte
	ref        *dgramBuf // non-nil when data came from Server.pool
	at         int64     // enqueue time in Unix nanoseconds; zero means stamp on send
	tick       uint32    // tick number for staged tick datagrams
	hasState   bool      // tick datagram carries an unreliable STATE frame
	hasTickEnd bool      // tick datagram carries an unreliable TICK_END frame
}

// schedEntry is one scheduler heap node. Each session has at most one entry.
type schedEntry struct {
	sess *session
	due  time.Time
}

// schedDatagram is one standalone scheduler datagram waiting for the send gate.
type schedDatagram struct {
	sock *socket
	d    outbound
}

// commitRun is one contiguous range in commitBuf belonging to a single socket.
// Ranges let EndTick batch-enqueue each socket's datagrams in one queue lock
// while preserving each socket's stable session order.
type commitRun struct {
	sock       *socket
	start, end int
}

// dgramBuf is the pooled unit. Storing a pointer instead of a []byte keeps
// sync.Pool.Put from boxing a slice header on every datagram.
type dgramBuf struct {
	b []byte
}

// Session is an opaque handle to one connected client. Look it up once when a
// player joins and pass it to SendTick; the handle avoids the global session
// map and its mutex on every frame.
type Session struct {
	sess *session
}

// New binds the configured sockets. It does not start any goroutines; call Run.
func New(cfg Config) (*Server, error) {
	if cfg.Ports <= 0 {
		cfg.Ports = 16
	}
	if cfg.Host == "" {
		cfg.Host = "0.0.0.0"
	}
	if cfg.Obs == nil {
		cfg.Obs = obs.New(false)
	}
	s := &Server{
		cfg:       cfg,
		now:       time.Now,
		obs:       cfg.Obs,
		sessions:  make(map[uint32]*session),
		byAddr:    make(map[string]*session),
		batchSend: os.Getenv("XF_SEND_BATCH") != "0",
		gsoSend:   gsoSupported() && os.Getenv("XF_SEND_GSO") != "0",
	}
	s.schedObs = s.obs.Observer()
	if _, err := rand.Read(s.key[:]); err != nil {
		return nil, fmt.Errorf("net: cookie key: %w", err)
	}
	s.pool.New = func() any { return &dgramBuf{b: make([]byte, 0, proto.DgramMax)} }
	for i := 0; i < cfg.Ports; i++ {
		addr, err := net.ResolveUDPAddr("udp4", net.JoinHostPort(cfg.Host, strconv.Itoa(int(cfg.Port)+i)))
		if err != nil {
			s.closeSockets()
			return nil, fmt.Errorf("net: resolve port %d: %w", int(cfg.Port)+i, err)
		}
		conn, err := net.ListenUDP("udp4", addr)
		if err != nil {
			s.closeSockets()
			return nil, fmt.Errorf("net: bind %s: %w", addr, err)
		}
		// Ask for large per-socket buffers so dense tick bursts queue in the
		// kernel instead of hitting EAGAIN; ignore a lower local limit.
		_ = conn.SetReadBuffer(socketReadBuffer)
		_ = conn.SetWriteBuffer(socketWriteBuffer)
		tuneSocket(conn)
		sock := &socket{
			server:   s,
			conn:     conn,
			out:      newOutQueue(sendQueueDepth),
			readObs:  s.obs.Observer(),
			writeObs: s.obs.Observer(),
		}
		if s.batchSend {
			sock.pc = ipv4.NewPacketConn(conn)
			sock.msgs = make([]ipv4.Message, sendBatchMax)
			sock.bufs = make([][1][]byte, sendBatchMax)
			if s.gsoSend && gsoSupported() {
				sock.gso = true
				sock.gsoPlan = make([]gsoGroup, 0, sendBatchMax)
				sock.gsoBuf = make([]byte, 0, sendBatchMax*gsoSegmentSize)
			}
			sock.rawConn = setupRawRead(conn, sock)
			if sock.rawConn == nil {
				sock.rmsgs = make([]ipv4.Message, readBatchMax)
				sock.readMsgs = make([]readMessage, readBatchMax)
				for i := range sock.rmsgs {
					sock.rmsgs[i].Buffers = [][]byte{make([]byte, readBufSize)}
				}
			}
		}
		s.sockets = append(s.sockets, sock)
	}
	return s, nil
}

func (s *Server) closeSockets() {
	for _, sock := range s.sockets {
		sock.conn.Close()
	}
}

// SetHandler installs the engine callbacks. Set it before Run.
func (s *Server) SetHandler(h Handler) {
	s.handler.Store(&handlerBox{h: h})
}

func (s *Server) getHandler() Handler {
	v := s.handler.Load()
	if v == nil {
		return nil
	}
	return v.(*handlerBox).h
}

// Run serves until ctx is cancelled, then closes the sockets and all sessions.
// One reader and one writer goroutine run per socket; one scheduler goroutine
// drives retransmits, standalone acks and timeouts.
func (s *Server) Run(ctx context.Context) error {
	var wg sync.WaitGroup
	for _, sock := range s.sockets {
		wg.Add(2)
		go func(sock *socket) {
			defer wg.Done()
			s.readLoop(ctx, sock)
		}(sock)
		go func(sock *socket) {
			defer wg.Done()
			s.writeLoop(ctx, sock)
		}(sock)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		s.scheduler(ctx)
	}()

	<-ctx.Done()
	s.closeSockets()
	wg.Wait()
	s.closeAll()
	return nil
}

func (s *Server) readLoop(ctx context.Context, sock *socket) {
	if sock.readObs == nil {
		sock.readObs = s.obs.Observer()
	}
	readObs := sock.readObs
	if sock.rawConn != nil {
		s.readRawBatchLoop(ctx, sock)
		return
	}
	if sock.pc != nil {
		s.readBatchLoop(ctx, sock)
		return
	}
	buf := make([]byte, readBufSize)
	for {
		var readStart time.Time
		if readObs != nil {
			readStart = time.Now()
		}
		n, ap, err := sock.conn.ReadFromUDPAddrPort(buf)
		if readObs != nil {
			readObs.ObserveReadSyscall(uint64(time.Since(readStart) / time.Microsecond))
		}
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return
			}
			s.obs.Add(obs.CounterReadErrors, 1)
			select {
			case <-ctx.Done():
				return
			case <-time.After(10 * time.Millisecond):
			}
			continue
		}
		if n == 0 {
			continue
		}
		src := addr4FromAddrPort(ap)
		if !src.ok {
			s.obs.Add(obs.CounterReadErrors, 1)
			continue
		}
		s.obs.Add(obs.CounterDatagramsIn, 1)
		s.obs.Add(obs.CounterBytesIn, uint64(n))
		// Every consumer either copies what it keeps or runs synchronously,
		// so the read buffer can be reused without a per-datagram allocation.
		s.handleDatagram(sock, src, buf[:n])
	}
}

// readBatchLoop drains up to readBatchMax datagrams per recvmmsg call. The
// syscall returns as soon as one datagram is available, so latency matches the
// single-datagram loop; the batch only saves syscalls when several are queued.
// Each message owns its buffer, and consumers copy or run synchronously, so
// the buffers are safe to reuse on the next call.
func (s *Server) readBatchLoop(ctx context.Context, sock *socket) {
	if sock.readObs == nil {
		sock.readObs = s.obs.Observer()
	}
	readObs := sock.readObs
	msgs := sock.rmsgs
	readMsgs := sock.readMsgs
	var readStart time.Time
	for {
		if readObs != nil && readStart.IsZero() {
			readStart = time.Now()
		}
		n, err := sock.pc.ReadBatch(msgs, 0)
		var readEnd time.Time
		if readObs != nil {
			readEnd = time.Now()
			readObs.ObserveReadSyscall(uint64(readEnd.Sub(readStart) / time.Microsecond))
		}
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return
			}
			s.obs.Add(obs.CounterReadErrors, 1)
			select {
			case <-ctx.Done():
				return
			case <-time.After(10 * time.Millisecond):
			}
			readStart = time.Time{}
			continue
		}
		for i := 0; i < n; i++ {
			m := &msgs[i]
			rm := &readMsgs[i]
			if len(m.Buffers) > 0 {
				rm.buf = m.Buffers[0]
			} else {
				rm.buf = nil
			}
			rm.n = m.N
			rm.addr = addr4FromNetAddr(m.Addr)
		}
		if readObs != nil {
			readStart = s.processReadBatchTimed(sock, readObs, readMsgs, n, readEnd)
		} else {
			s.processReadBatchOn(sock, readMsgs, n)
		}
	}
}

func (s *Server) writeLoop(ctx context.Context, sock *socket) {
	if sock.writeObs == nil {
		sock.writeObs = s.obs.Observer()
	}
	writeObs := sock.writeObs
	for {
		pkt, ok := sock.out.waitPop(ctx)
		if !ok {
			return
		}
		if sock.pc == nil {
			if writeObs != nil {
				batchStart := time.Now()
				end := s.writeSerial(sock, pkt, writeObs, batchStart)
				writeObs.ObserveSendBatch(uint64(end.Sub(batchStart) / time.Microsecond))
			} else {
				s.writeSerial(sock, pkt, nil, time.Time{})
			}
			s.release(pkt)
			continue
		}
		batch := append(sock.batch[:0], pkt)
		batch = sock.out.popBatch(batch, sendBatchMax)
		if writeObs != nil {
			batchStart := time.Now()
			if at := batch[0].at; at > 0 {
				if age := (batchStart.UnixNano() - at) / 1000; age > 0 {
					writeObs.ObserveQueueAge(uint64(age))
				}
			}
			end := s.writeBatchCore(sock, batch, sock.pc.WriteBatch, writeObs, nil, batchStart)
			if !end.IsZero() {
				writeObs.ObserveSendBatch(uint64(end.Sub(batchStart) / time.Microsecond))
			}
		} else {
			s.writeBatchCore(sock, batch, sock.pc.WriteBatch, nil, nil, time.Time{})
		}
		for _, p := range batch {
			s.release(p)
		}
		sock.batch = batch
	}
}

// writeSerial sends one datagram with a plain syscall. It is the fallback when
// batching is disabled. When writeObs is non-nil, start is the writer batch
// start and the returned completion timestamp reuses that clock read for both
// the syscall and batch samples.
func (s *Server) writeSerial(sock *socket, pkt outbound, writeObs *obs.Observer, start time.Time) time.Time {
	// A dropped datagram is fine: reliable traffic is retransmitted and
	// handshake traffic is retried by the client.
	n, err := sock.conn.WriteToUDP(pkt.data, pkt.addr)
	var end time.Time
	if writeObs != nil {
		end = time.Now()
		writeObs.ObserveSendSyscall(uint64(end.Sub(start) / time.Microsecond))
	}
	if err != nil {
		s.obs.Add(obs.CounterWriteErrors, 1)
		if errors.Is(err, syscall.EAGAIN) || errors.Is(err, syscall.EWOULDBLOCK) {
			s.obs.Add(obs.CounterWouldBlock, 1)
		}
		return end
	}
	s.obs.Add(obs.CounterDatagramsOut, 1)
	s.obs.Add(obs.CounterBytesOut, uint64(n))
	return end
}

// writeBatch sends up to sendBatchMax datagrams with sendmmsg. A partial write
// is retried for the remainder; whatever still cannot be sent is counted and
// dropped, because every reliable datagram is retransmitted.
func (s *Server) writeBatch(sock *socket, pkts []outbound) {
	s.writeBatchWith(sock, pkts, sock.pc.WriteBatch)
}

// writeBatchWith is writeBatch with the send syscall injectable for tests. It
// accumulates the per-datagram and per-attempt counters and publishes each
// nonzero counter once when the attempt loop finishes.
func (s *Server) writeBatchWith(sock *socket, pkts []outbound, send func([]ipv4.Message, int) (int, error)) {
	writeObs := sock.writeObs
	var rec *obs.Recorder
	if writeObs == nil && s.obs != nil && s.obs.Enabled() {
		rec = s.obs
	}
	s.writeBatchCore(sock, pkts, send, writeObs, rec, time.Time{})
}

// writeBatchCore runs the sendmmsg retry loop. When timing is active it
// records one SendSyscall sample per attempt: the first attempt reuses start
// when non-zero, and retries capture a fresh timestamp before sending. It
// returns the final send completion timestamp, or the zero time when timing is
// disabled so no telemetry clock reads happen.
func (s *Server) writeBatchCore(sock *socket, pkts []outbound, send func([]ipv4.Message, int) (int, error), writeObs *obs.Observer, rec *obs.Recorder, start time.Time) time.Time {
	if sock.gso {
		return s.writeBatchCoreGSO(sock, pkts, send, writeObs, rec, start)
	}
	off := 0
	var datagrams, bytes, writeErrors, wouldBlocks uint64
	var lastEnd time.Time
	timed := writeObs != nil || rec != nil
	for attempt := 0; attempt < 3 && off < len(pkts); attempt++ {
		rest := pkts[off:]
		msgs := sock.msgs[:len(rest)]
		for i := range rest {
			sock.bufs[i][0] = rest[i].data
			msgs[i].Buffers = sock.bufs[i][:]
			msgs[i].Addr = rest[i].addr
			msgs[i].N = 0
			msgs[i].NN = 0
		}
		var n int
		var err error
		if timed {
			sendStart := start
			if sendStart.IsZero() {
				sendStart = time.Now()
			}
			n, err = send(msgs, 0)
			lastEnd = time.Now()
			us := uint64(lastEnd.Sub(sendStart) / time.Microsecond)
			if writeObs != nil {
				writeObs.ObserveSendSyscall(us)
			} else {
				rec.ObserveSendSyscall(us)
			}
			start = time.Time{}
		} else {
			n, err = send(msgs, 0)
		}
		for i := 0; i < n && i < len(rest); i++ {
			datagrams++
			bytes += uint64(len(rest[i].data))
		}
		off += n
		if err == nil {
			continue
		}
		writeErrors++
		if !errors.Is(err, syscall.EAGAIN) && !errors.Is(err, syscall.EWOULDBLOCK) {
			break
		}
		wouldBlocks++
		time.Sleep(100 * time.Microsecond)
	}
	if datagrams > 0 {
		s.obs.Add(obs.CounterDatagramsOut, datagrams)
	}
	if bytes > 0 {
		s.obs.Add(obs.CounterBytesOut, bytes)
	}
	if writeErrors > 0 {
		s.obs.Add(obs.CounterWriteErrors, writeErrors)
	}
	if wouldBlocks > 0 {
		s.obs.Add(obs.CounterWouldBlock, wouldBlocks)
	}
	if off < len(pkts) {
		s.obs.Add(obs.CounterSendDrops, uint64(len(pkts)-off))
	}
	return lastEnd
}

// putBuf resets a pooled buffer and returns it to the server pool, or to the
// test hook when one is installed.
func (s *Server) putBuf(ref *dgramBuf, data []byte) {
	ref.b = data[:0]
	if s.poolHook != nil {
		// Parallel per-socket commits can release victims concurrently; keep
		// the test hook observing one return at a time.
		s.poolHookMu.Lock()
		s.poolHook(ref)
		s.poolHookMu.Unlock()
		return
	}
	s.pool.Put(ref)
}

// release returns a pooled datagram buffer to the server pool.
func (s *Server) release(p outbound) {
	if p.ref != nil {
		s.putBuf(p.ref, p.data)
	}
}

func (s *Server) scheduler(ctx context.Context) {
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			s.schedule(now)
		}
	}
}

func (s *Server) schedule(now time.Time) {
	s.obs.Add(obs.CounterSchedulerPasses, 1)
	s.scheduleMu.Lock()
	defer s.scheduleMu.Unlock()
	if s.schedObs == nil {
		s.schedObs = s.obs.Observer()
	}
	schedObs := s.schedObs
	var passStart time.Time
	if schedObs != nil {
		passStart = time.Now()
	}
	dueEntries := s.schedDue[:0]
	out := s.schedOut[:0]
	defer func() {
		if schedObs != nil {
			schedObs.ObserveSchedule(uint64(time.Since(passStart) / time.Microsecond))
		}
		clear(dueEntries)
		s.schedDue = dueEntries[:0]
		clear(out)
		s.schedOut = out[:0]
	}()

	// Decide whether this pass runs and pop its due entries under the read side
	// of the phase gate, so a pass starting during an EndTick commit waits for
	// that commit and sees its new gathering/lastTick state. A gauge sweep is
	// done with the gate released and the decision retried afterwards.
	var force bool
	for {
		s.sendGate.RLock()
		var lockStart time.Time
		if schedObs != nil {
			lockStart = time.Now()
		}
		s.schedMu.Lock()
		if schedObs != nil {
			schedObs.ObserveScheduleWait(uint64(time.Since(lockStart) / time.Microsecond))
		}

		// The open gather owns this pass: SendTick's snapshot includes every
		// queued reliable frame, so waking sessions now would only race a
		// standalone datagram into the same tick. A second consecutive pass is
		// let through to keep resends and timeouts live even if the 50 ms
		// periods drift into phase.
		gathering := s.gathering.Load()
		if gathering && !s.schedDeferred {
			s.schedDeferred = true
			s.schedMu.Unlock()
			s.sendGate.RUnlock()
			return
		}
		sweepGauges := s.gaugeSweepAt.IsZero() || now.Sub(s.gaugeSweepAt) >= gaugeSweepInterval
		if sweepGauges {
			s.gaugeSweepAt = now
			s.schedMu.Unlock()
			s.sendGate.RUnlock()
			s.refreshReliableGauges(now)
			continue
		}
		if gathering {
			s.schedDeferred = false
			force = true
		} else {
			s.schedDeferred = false
			force = false
		}
		dueEntries = s.schedPopDueLocked(now, dueEntries[:0])
		if n := len(dueEntries); n > 0 {
			s.obs.Add(obs.CounterSchedulerDue, uint64(n))
		}
		s.schedMu.Unlock()
		break
	}

	// Read lastTick only after the gate is held and keep the read side through
	// every enqueue, so standalone datagrams can never overtake a newer tick
	// commit on the same socket.
	tick := s.lastTick.Load()
	for i := range dueEntries {
		sess := dueEntries[i].sess
		sess.mu.Lock()
		if sess.closed {
			sess.mu.Unlock()
			continue
		}
		if now.Sub(sess.lastRecv) > sessionTimeout {
			sess.mu.Unlock()
			s.obs.Add(obs.CounterReliableTimeouts, 1)
			s.closeSession(sess, false)
			continue
		}
		// Acks ride the next tick snapshot, so the scheduler only wakes a
		// session for work that cannot wait: a due resend or reliable frames
		// queued outside the gather window. This keeps an idle server from
		// emitting a second datagram per player per tick. A forced pass during
		// a gather only retransmits; the tick snapshot still owns the pending
		// reliable queue.
		due := false
		if force {
			due = sess.hasDueResendLocked(now)
		} else {
			due = sess.hasDueLocked(now)
		}
		var dgrams []outbound
		if due {
			dgrams = sess.flushStandaloneMode(now, tick, !force)
		}
		nextDue := s.nextSchedDueLocked(sess, now)
		// Reinsert while still holding sess.mu so a concurrent close cannot
		// mark the session closed and miss the entry. schedMu is a leaf lock.
		s.schedMu.Lock()
		s.schedSetDueLocked(sess, nextDue)
		s.schedMu.Unlock()
		sess.mu.Unlock()
		for j := range dgrams {
			out = append(out, schedDatagram{sock: sess.sock, d: dgrams[j]})
		}
	}
	if len(out) > 0 {
		at := now.UnixNano()
		for i := range out {
			out[i].d.at = at
			out[i].sock.sendOut(out[i].d)
		}
	}
	s.sendGate.RUnlock()
}

// nextSchedDueLocked computes when session needs the next scheduler pass. The
// caller holds sess.mu. Idle sessions still carry a timeout deadline.
func (s *Server) nextSchedDueLocked(sess *session, now time.Time) time.Time {
	due := sess.lastRecv.Add(sessionTimeout)
	if len(sess.pendingRel) > 0 {
		if now.Before(due) {
			return now
		}
		return due
	}
	q := &sess.inflight
	for i := 0; i < q.len(); i++ {
		if d := q.at(i).sentAt.Add(resendAfter); d.Before(due) {
			due = d
		}
	}
	return due
}

// schedLess orders heap entries by due time, breaking ties by session id so the
// heap shape is deterministic.
func (s *Server) schedLess(i, j int) bool {
	a, b := &s.schedHeap[i], &s.schedHeap[j]
	if a.due.Equal(b.due) {
		return a.sess.id < b.sess.id
	}
	return a.due.Before(b.due)
}

func (s *Server) schedSwap(i, j int) {
	s.schedHeap[i], s.schedHeap[j] = s.schedHeap[j], s.schedHeap[i]
	s.schedHeap[i].sess.schedIdx = i
	s.schedHeap[j].sess.schedIdx = j
}

func (s *Server) schedUp(i int) {
	for i > 0 {
		p := (i - 1) / 2
		if !s.schedLess(i, p) {
			break
		}
		s.schedSwap(i, p)
		i = p
	}
}

func (s *Server) schedDown(i int) {
	n := len(s.schedHeap)
	for {
		l := 2*i + 1
		if l >= n {
			return
		}
		small := l
		if r := l + 1; r < n && s.schedLess(r, l) {
			small = r
		}
		if !s.schedLess(small, i) {
			return
		}
		s.schedSwap(i, small)
		i = small
	}
}

// schedInsertLocked adds sess with due. Caller holds schedMu.
func (s *Server) schedInsertLocked(sess *session, due time.Time) {
	sess.schedIdx = len(s.schedHeap)
	s.schedHeap = append(s.schedHeap, schedEntry{sess: sess, due: due})
	s.schedUp(sess.schedIdx)
}

// schedSetDueLocked sets sess's due time, inserting or moving it either way.
// Caller holds schedMu.
func (s *Server) schedSetDueLocked(sess *session, due time.Time) {
	idx := sess.schedIdx
	if idx < 0 {
		s.schedInsertLocked(sess, due)
		return
	}
	old := s.schedHeap[idx].due
	s.schedHeap[idx].due = due
	if due.Before(old) {
		s.schedUp(idx)
	} else if old.Before(due) {
		s.schedDown(idx)
	}
}

// schedEnsureDueLocked moves sess to an earlier due time or inserts it, never
// increasing an existing deadline. Caller holds schedMu.
func (s *Server) schedEnsureDueLocked(sess *session, due time.Time) {
	idx := sess.schedIdx
	if idx < 0 {
		s.schedInsertLocked(sess, due)
		return
	}
	if due.Before(s.schedHeap[idx].due) {
		s.schedHeap[idx].due = due
		s.schedUp(idx)
	}
}

// schedRemoveLocked removes sess from the heap if present. Caller holds schedMu.
func (s *Server) schedRemoveLocked(sess *session) bool {
	idx := sess.schedIdx
	if idx < 0 {
		return false
	}
	last := len(s.schedHeap) - 1
	if idx != last {
		s.schedSwap(idx, last)
	}
	s.schedHeap[last] = schedEntry{}
	s.schedHeap = s.schedHeap[:last]
	sess.schedIdx = -1
	if idx < last {
		if idx > 0 && s.schedLess(idx, (idx-1)/2) {
			s.schedUp(idx)
		} else {
			s.schedDown(idx)
		}
	}
	return true
}

// schedPopDueLocked removes every entry due at or before now and appends it to
// dst. Caller holds schedMu.
func (s *Server) schedPopDueLocked(now time.Time, dst []schedEntry) []schedEntry {
	for len(s.schedHeap) > 0 && !s.schedHeap[0].due.After(now) {
		top := s.schedHeap[0]
		last := len(s.schedHeap) - 1
		if last != 0 {
			s.schedSwap(0, last)
		}
		s.schedHeap[last] = schedEntry{}
		s.schedHeap = s.schedHeap[:last]
		top.sess.schedIdx = -1
		if last > 0 {
			s.schedDown(0)
		}
		dst = append(dst, top)
	}
	return dst
}

// schedRemove removes sess from the scheduler heap.
func (s *Server) schedRemove(sess *session) {
	if sess == nil {
		return
	}
	s.schedMu.Lock()
	s.schedRemoveLocked(sess)
	s.schedMu.Unlock()
}

// ensureSchedDue inserts sess or moves its deadline earlier to due, unless the
// session has already closed.
func (s *Server) ensureSchedDue(sess *session, due time.Time) {
	if sess == nil {
		return
	}
	sess.mu.Lock()
	if !sess.closed {
		s.schedMu.Lock()
		s.schedEnsureDueLocked(sess, due)
		s.schedMu.Unlock()
	}
	sess.mu.Unlock()
}

// refreshReliableGauges recomputes the backlog and oldest-inflight gauges from
// a snapshot of all sessions. It runs on a coarse cadence from the scheduler.
func (s *Server) refreshReliableGauges(now time.Time) {
	s.gaugeMu.Lock()
	defer s.gaugeMu.Unlock()

	s.mu.RLock()
	sessions := s.gaugeBuf[:0]
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.mu.RUnlock()

	backlogBytes := int64(0)
	oldestMs := int64(0)
	for _, sess := range sessions {
		sess.mu.Lock()
		if !sess.closed {
			backlogBytes += int64(sess.backlog)
			q := &sess.inflight
			for i := 0; i < q.len(); i++ {
				if d := now.Sub(q.at(i).sentAt); d > time.Duration(oldestMs)*time.Millisecond {
					oldestMs = d.Milliseconds()
				}
			}
		}
		sess.mu.Unlock()
	}
	clear(sessions)
	s.gaugeBuf = sessions[:0]
	s.obs.SetGauge(obs.GaugeReliableBacklogBytes, backlogBytes)
	s.obs.SetGauge(obs.GaugeReliableOldestMs, oldestMs)
}

func (s *Server) closeAll() {
	s.mu.Lock()
	sessions := make([]*session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.mu.Unlock()
	for _, sess := range sessions {
		s.closeSession(sess, false)
	}
}

// BeginTick starts the snapshot for tick T. Follow it with one SendTick per
// session and finish with EndTick.
func (s *Server) BeginTick(tick uint32) {
	s.gathering.Store(true)
	s.batchTick.Store(tick)
	s.batching.Store(true)
}

// EndTick commits every session's staged tick datagrams in stable per-socket
// session order and records T as the last completed tick used by standalone
// traffic.
func (s *Server) EndTick() {
	if !s.batching.Swap(false) {
		lockStart := time.Now()
		s.sendGate.Lock()
		lockWait := time.Since(lockStart).Microseconds()
		s.obs.SetGauge(obs.GaugeSendLockWaitMicros, lockWait)
		s.obs.ObserveSendLockWait(uint64(lockWait))
		s.gathering.Store(false)
		s.sendGate.Unlock()
		return
	}
	tick := s.batchTick.Load()
	packStart := time.Now()
	now := s.now()
	s.collectTick()

	lockStart := time.Now()
	s.sendGate.Lock()
	lockWait := time.Since(lockStart).Microseconds()
	s.obs.SetGauge(obs.GaugeSendLockWaitMicros, lockWait)
	s.obs.ObserveSendLockWait(uint64(lockWait))

	at := now.UnixNano()
	outs := s.commitBuf
	runs := s.commitRuns
	if len(runs) > 0 {
		victims := s.commitVictims[:0]
		for i := range runs {
			run := runs[i]
			chunk := outs[run.start:run.end]
			for j := range chunk {
				chunk[j].at = at
			}
			if run.sock != nil {
				v := run.sock.sendOutBatch(chunk, victims[:0])
				clear(v)
				victims = v[:0]
			}
		}
		s.commitVictims = victims
	} else if len(outs) > 0 {
		socks := s.commitSocks
		for i := range outs {
			outs[i].at = at
			socks[i].sendOut(outs[i])
		}
		clear(socks)
		s.commitSocks = socks[:0]
	}
	clear(outs)
	s.commitBuf = outs[:0]
	clear(runs)
	s.commitRuns = runs[:0]
	s.lastTick.Store(tick)
	s.gathering.Store(false)
	s.sendGate.Unlock()

	packUs := time.Since(packStart).Microseconds()
	s.obs.SetGauge(obs.GaugeSendPackMicros, packUs)
	s.obs.ObserveSendPack(uint64(packUs))

	var highWater int64
	for _, sock := range s.sockets {
		if hw := sock.highWater.Load(); hw > highWater {
			highWater = hw
		}
	}
	s.obs.SetGauge(obs.GaugeSendQueueHighWater, highWater)
}

// collectTick visits sessions in each socket's stable append order and moves
// their staged datagrams into the server scratch slice without any sendGate.
// It also records one contiguous commitRun per nonempty socket so EndTick can
// batch-enqueue each socket in one queue lock. Sessions not attached to a bound
// socket (direct test servers) fall back to the session map and a sequential
// commit with a parallel per-datagram socket slice.
func (s *Server) collectTick() {
	s.mu.Lock()
	out := s.commitBuf[:0]
	runs := s.commitRuns[:0]
	if len(s.sockets) == 0 {
		socks := s.commitSocks[:0]
		for _, sess := range s.sessions {
			out, socks = s.collectSession(sess, out, socks, true)
		}
		s.commitSocks = socks
	} else {
		for _, sock := range s.sockets {
			start := len(out)
			for _, sess := range sock.sessions {
				if sess != nil {
					out, _ = s.collectSession(sess, out, nil, false)
				}
			}
			if len(out) > start {
				runs = append(runs, commitRun{sock: sock, start: start, end: len(out)})
			}
		}
	}
	s.mu.Unlock()
	s.commitBuf = out
	s.commitRuns = runs
}

// collectSession moves one session's staged datagrams into dst, or releases
// them when the session closed between SendTick and EndTick. When withSock is
// set it also appends each destination socket to dstSocks. Caller holds s.mu
// and does not hold sendGate.
func (s *Server) collectSession(sess *session, dst []outbound, dstSocks []*socket, withSock bool) ([]outbound, []*socket) {
	sess.mu.Lock()
	out := sess.staged
	if len(out) == 0 {
		sess.mu.Unlock()
		return dst, dstSocks
	}
	sock := sess.sock
	if sess.closed || sock == nil {
		for i := range out {
			s.release(out[i])
		}
		clear(out)
		sess.staged = out[:0]
		sess.mu.Unlock()
		return dst, dstSocks
	}
	for i := range out {
		dst = append(dst, out[i])
		if withSock {
			dstSocks = append(dstSocks, sock)
		}
	}
	clear(out)
	sess.staged = out[:0]
	sess.mu.Unlock()
	return dst, dstSocks
}

// Session returns an opaque handle for id, or nil if the session is gone.
// Call it once when a player joins and reuse the handle for every frame.
func (s *Server) Session(id uint32) *Session {
	sess := s.lookup(id)
	if sess == nil {
		return nil
	}
	return &Session{sess: sess}
}

// SendReliable queues whole frames on the reliable lane for session. Frames are
// split into messages at frame boundaries, never above REL_MAX. It may be
// called inside a tick or between ticks.
func (s *Server) SendReliable(session uint32, frames []byte) {
	if len(frames) == 0 {
		return
	}
	s.sendReliable(s.lookup(session), frames)
}

func (s *Server) sendReliable(sess *session, frames []byte) {
	if sess == nil || len(frames) == 0 {
		return
	}
	bodies, overflow := sess.queueReliableFrames(frames)
	if bodies == 0 && !overflow {
		return
	}
	// Count accepted frame-run attempts (overflow still counts attempted
	// bytes). Empty, closed and invalid-frame runs return above uncounted.
	s.obs.Add(obs.CounterReliableFrames, 1)
	s.obs.Add(obs.CounterReliablePayloadBytes, uint64(len(frames)))
	if overflow {
		s.closeSession(sess, true)
		return
	}
	s.ensureSchedDue(sess, s.now())
}

// SendTick builds and stages one session's final DATA datagrams for the tick
// opened by BeginTick. It is called at most once per session per tick from the
// engine send fan-out workers. Reliable messages queued earlier (SendReliable,
// e.g. WELCOME) come first, then this tick's reliable frame run, then the
// unreliable frames in their exact order. Every segment of the tick carries the
// same tick, rel_next, ack and nseg header fields.
//
// Outside an open tick it forwards reliable frames to the standalone lane and
// ignores unreliable frames.
func (s *Server) SendTick(h *Session, reliable, unreliable []byte) {
	if h == nil || h.sess == nil {
		return
	}
	sess := h.sess
	if !s.batching.Load() {
		if len(reliable) > 0 {
			s.sendReliable(sess, reliable)
		}
		return
	}
	tick := s.batchTick.Load()
	now := s.now()
	overflow, bodies := s.stageTick(sess, reliable, unreliable, tick, now)
	if bodies > 0 || overflow {
		// Same accepted-attempt semantics as sendReliable; overflow still
		// counts attempted bytes. Non-batching SendTick forwards above and is
		// counted once by sendReliable instead.
		s.obs.Add(obs.CounterReliableFrames, 1)
		s.obs.Add(obs.CounterReliablePayloadBytes, uint64(len(reliable)))
	}
	if overflow {
		s.closeSession(sess, true)
	}
}

// stageTick encodes one session's tick snapshot directly into pooled DATA
// buffers and leaves them staged for EndTick. It returns true on reliable
// backlog overflow after releasing every staged buffer; the caller closes the
// session once mu is unlocked.
func (s *Server) stageTick(sess *session, reliable, unreliable []byte, tick uint32, now time.Time) (overflow bool, relBodies int) {
	sess.mu.Lock()
	if sess.closed {
		sess.mu.Unlock()
		return false, 0
	}
	out := sess.staged[:0]
	var cur outbound
	curActive := false

	// Reliable messages queued before this tick (WELCOME and other standalone
	// producers) keep their sequence order ahead of the tick's reliable run.
	pending := sess.pendingRel
	addedRel := len(pending) > 0
	sess.pendingRel = nil
	for i := range pending {
		body := pending[i]
		pending[i] = nil
		enc := encodedRelLen(body)
		if enc > maxPayload {
			sess.backlog -= len(body)
			sess.relArenaDirty = true
			continue
		}
		if !curActive {
			cur = s.newTickSegment(sess, tick)
			curActive = true
		}
		if len(cur.data)-proto.DataHdr+enc > maxPayload {
			out = append(out, cur)
			cur = s.newTickSegment(sess, tick)
		}
		seq := sess.nextSeq
		sess.nextSeq++
		cur.data = proto.AppendRel(cur.data, seq, body)
		n := binary.LittleEndian.Uint16(cur.data[proto.DataHdr-2:]) + 1
		binary.LittleEndian.PutUint16(cur.data[proto.DataHdr-2:], n)
		sess.inflight.append(seq, body, now)
	}
	sess.pendingRel = pending[:0]

	// Parse the tick's reliable frame run directly into session-arena bodies.
	// Grouping matches splitReliableFrames: consecutive frames pack into one
	// body up to proto.RelMax, and a zero length, truncated tail or oversized
	// single frame is dropped.
	bodyStart, bodyLen := -1, 0
	finalize := func() bool {
		if sess.backlog+bodyLen > maxBacklog {
			if curActive {
				s.release(cur)
			}
			for i := range out {
				s.release(out[i])
			}
			clear(out)
			sess.staged = out[:0]
			sess.relArena = sess.relArena[:bodyStart]
			return false
		}
		owned := sess.takeRelBodyLocked(bodyStart)
		sess.backlog += bodyLen
		enc := proto.RelHdr + bodyLen
		if !curActive {
			cur = s.newTickSegment(sess, tick)
			curActive = true
		}
		if len(cur.data)-proto.DataHdr+enc > maxPayload {
			out = append(out, cur)
			cur = s.newTickSegment(sess, tick)
		}
		seq := sess.nextSeq
		sess.nextSeq++
		cur.data = proto.AppendRel(cur.data, seq, owned)
		cnt := binary.LittleEndian.Uint16(cur.data[proto.DataHdr-2:]) + 1
		binary.LittleEndian.PutUint16(cur.data[proto.DataHdr-2:], cnt)
		sess.inflight.append(seq, owned, now)
		relBodies++
		addedRel = true
		bodyStart, bodyLen = -1, 0
		return true
	}
	for p := 0; p+2 <= len(reliable); {
		n := int(binary.LittleEndian.Uint16(reliable[p:]))
		if n == 0 {
			break
		}
		end := p + 2 + n
		if end > len(reliable) {
			break
		}
		frameLen := end - p
		if frameLen > proto.RelMax {
			p = end
			continue
		}
		if bodyStart >= 0 && bodyLen+frameLen > proto.RelMax {
			if !finalize() {
				sess.mu.Unlock()
				return true, relBodies
			}
		}
		if bodyStart < 0 {
			bodyStart = sess.beginRelBodyLocked()
		}
		sess.relArena = append(sess.relArena, reliable[p:end]...)
		bodyLen += frameLen
		p = end
	}
	if bodyStart >= 0 {
		if !finalize() {
			sess.mu.Unlock()
			return true, relBodies
		}
	}

	// Unreliable frames follow in their exact order, grouped at frame
	// boundaries into chunks no larger than one payload budget. A single frame
	// that cannot fit the budget is dropped rather than truncated, matching the
	// reliable lane; the frames around it keep their relative order.
	start, end, p := 0, 0, 0
	for p+2 <= len(unreliable) {
		n := int(binary.LittleEndian.Uint16(unreliable[p:]))
		if n == 0 {
			break
		}
		e := p + 2 + n
		if e > len(unreliable) {
			break
		}
		if e-p > maxPayload {
			// Flush the chunk before the oversized frame, then skip it so the
			// next chunk does not slice across the dropped bytes.
			if end > start {
				chunk := unreliable[start:end]
				if curActive && len(cur.data)-proto.DataHdr+len(chunk) > maxPayload {
					out = append(out, cur)
					cur = outbound{}
					curActive = false
				}
				if !curActive {
					cur = s.newTickSegment(sess, tick)
					curActive = true
				}
				cur.data = append(cur.data, chunk...)
				tagUnreliableChunk(&cur, chunk)
			}
			p = e
			start = p
			end = p
			continue
		}
		if end > start && e-start > maxPayload {
			chunk := unreliable[start:end]
			if curActive && len(cur.data)-proto.DataHdr+len(chunk) > maxPayload {
				out = append(out, cur)
				cur = outbound{}
				curActive = false
			}
			if !curActive {
				cur = s.newTickSegment(sess, tick)
				curActive = true
			}
			cur.data = append(cur.data, chunk...)
			tagUnreliableChunk(&cur, chunk)
			start = end
			continue
		}
		p = e
		end = e
	}
	if end > start {
		chunk := unreliable[start:end]
		if curActive && len(cur.data)-proto.DataHdr+len(chunk) > maxPayload {
			out = append(out, cur)
			cur = outbound{}
			curActive = false
		}
		if !curActive {
			cur = s.newTickSegment(sess, tick)
			curActive = true
		}
		cur.data = append(cur.data, chunk...)
		tagUnreliableChunk(&cur, chunk)
	}
	if curActive {
		out = append(out, cur)
		cur = outbound{}
		curActive = false
	}
	if len(out) == 0 {
		if !sess.needAck {
			sess.staged = out[:0]
			sess.mu.Unlock()
			if addedRel {
				s.ensureSchedDue(sess, now.Add(resendAfter))
			}
			return false, relBodies
		}
		out = append(out, s.newTickSegment(sess, tick))
	}
	if len(out) > 255 {
		for i := 255; i < len(out); i++ {
			s.release(out[i])
			out[i] = outbound{}
		}
		out = out[:255]
	}
	nseg := uint8(len(out))
	for i := range out {
		o := &out[i]
		nrel := binary.LittleEndian.Uint16(o.data[proto.DataHdr-2:])
		var hbuf [proto.DataHdr]byte
		hb, at := proto.AppendDataHeader(hbuf[:0], sess.id, sess.inNext, tick, sess.nextSeq, uint8(i), nseg)
		proto.SetNRel(hb, at, nrel)
		copy(o.data[:proto.DataHdr], hb)
	}
	sess.needAck = false
	sess.staged = out
	sess.mu.Unlock()
	if addedRel {
		s.ensureSchedDue(sess, now.Add(resendAfter))
	}
	return false, relBodies
}

// newTickSegment acquires one pooled datagram with its DATA header space
// reserved and the per-segment reliable count cleared.
func (s *Server) newTickSegment(sess *session, tick uint32) outbound {
	var buf []byte
	var ref *dgramBuf
	if sess.sock != nil && sess.sock.server != nil {
		ref = sess.sock.server.pool.Get().(*dgramBuf)
		buf = ref.b[:0]
	} else {
		buf = make([]byte, 0, proto.DgramMax)
	}
	buf = buf[:proto.DataHdr]
	buf[proto.DataHdr-2], buf[proto.DataHdr-1] = 0, 0
	return outbound{addr: sess.addr, data: buf, ref: ref, tick: tick}
}

// tagUnreliableChunk marks a staged segment with the unreliable frames in
// chunk, which is a run of complete frames appended to that segment.
func tagUnreliableChunk(o *outbound, chunk []byte) {
	for p := 0; p+2 <= len(chunk); {
		n := int(binary.LittleEndian.Uint16(chunk[p:]))
		if n == 0 || p+2+n > len(chunk) {
			break
		}
		switch chunk[p+2] {
		case proto.SState:
			o.hasState = true
		case proto.STickEnd:
			o.hasTickEnd = true
		}
		p += 2 + n
	}
}

// CloseSession closes a session, optionally sending BYE first. The Handler.Left
// callback fires exactly once.
func (s *Server) CloseSession(session uint32, sayBye bool) {
	sess := s.lookup(session)
	if sess == nil {
		return
	}
	s.closeSession(sess, sayBye)
}

func (s *Server) lookup(id uint32) *session {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.sessions[id]
}

// sameAddr compares a datagram source with the address a session was created
// from, without allocating the string form on every datagram.
func sameAddr(a, b *net.UDPAddr) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Port == b.Port && a.IP.Equal(b.IP)
}

// closeSession removes sess from both indexes and fires Left once.
func (s *Server) closeSession(sess *session, sayBye bool) {
	if sess == nil || !sess.markClosed() {
		return
	}
	s.schedRemove(sess)
	s.mu.Lock()
	if s.sessions[sess.id] == sess {
		delete(s.sessions, sess.id)
	}
	if s.byAddr[sess.addrKey] == sess {
		delete(s.byAddr, sess.addrKey)
	}
	s.dropSessionLocked(sess)
	s.obs.SetGauge(obs.GaugeSessions, int64(len(s.sessions)))
	s.mu.Unlock()

	if sayBye && sess.sock != nil {
		sess.sock.send(sess.addr, proto.AppendBye(nil, sess.id))
	}
	if h := s.getHandler(); h != nil {
		if id, joined := sess.identity(); joined {
			h.Left(id)
		}
	}
}

// addSessionLocked appends sess to its socket's stable tick commit order. Caller holds
// s.mu.
func (s *Server) addSessionLocked(sess *session) {
	if sess.sock == nil {
		return
	}
	sess.slot = len(sess.sock.sessions)
	sess.sock.sessions = append(sess.sock.sessions, sess)
	sess.sock.live++
}

// dropSessionLocked tombstones sess's slot. Repeated calls are no-ops, which
// matters when a CONNECT replaces a session while a close is in flight.
func (s *Server) dropSessionLocked(sess *session) {
	sock := sess.sock
	if sock == nil || sess.slot < 0 || sess.slot >= len(sock.sessions) || sock.sessions[sess.slot] != sess {
		return
	}
	sock.sessions[sess.slot] = nil
	sess.slot = -1
	sock.live--
	sock.dead++
	if sock.dead >= 256 && sock.dead*4 >= sock.live+sock.dead {
		s.compactSocketLocked(sock)
	}
}

// compactSocketLocked filters tombstones in place, preserving the relative
// order of the survivors. Caller holds s.mu.
func (s *Server) compactSocketLocked(sock *socket) {
	old := sock.sessions
	keep := old[:0]
	for _, sess := range old {
		if sess == nil {
			continue
		}
		sess.slot = len(keep)
		keep = append(keep, sess)
	}
	for i := len(keep); i < len(old); i++ {
		old[i] = nil
	}
	sock.sessions = keep
	sock.dead = 0
}

func (s *Server) allocIDLocked() uint32 {
	for {
		s.nextID++
		if s.nextID == 0 {
			continue
		}
		if _, used := s.sessions[s.nextID]; !used {
			return s.nextID
		}
	}
}

// handleDatagram routes one datagram by kind. Only handshake/connect paths
// materialize a *net.UDPAddr; DATA and BYE use the compact parsed source.
func (s *Server) handleDatagram(sock *socket, src addr4, d []byte) {
	switch d[0] {
	case proto.KHello:
		s.handleHello(sock, src, d)
	case proto.KConnect:
		s.handleConnect(sock, src, d)
	case proto.KData:
		s.handleDataInto(src, d, &sock.rxReleased)
	case proto.KBye:
		s.handleBye(src, d)
	default:
		s.obs.Add(obs.CounterMalformedFrames, 1)
	}
}

// handleHello answers a HELLO with a smaller CHALLENGE. The source address is
// materialized only for the rare reply.
func (s *Server) handleHello(sock *socket, src addr4, d []byte) {
	if len(d) < proto.HelloMin {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
	nonce := binary.LittleEndian.Uint64(d[1:])
	addr := src.udpAddr()
	sock.send(addr, s.challengeFor(addr, nonce, s.now()))
}

// handleConnect validates the cookie and creates or replaces the session. The
// same nonce resends the existing ACCEPT; a different nonce replaces it.
func (s *Server) handleConnect(sock *socket, src addr4, d []byte) {
	if len(d) < 17 {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
	addr := src.udpAddr()
	nonce := binary.LittleEndian.Uint64(d[1:])
	cookie := binary.LittleEndian.Uint64(d[9:])
	id, ok := s.connect(sock, addr, nonce, cookie, s.now())
	if !ok {
		s.obs.Add(obs.CounterHandshakeRejects, 1)
		return
	}
	sock.send(addr, proto.AppendAccept(nil, nonce, id))
}

// connect is the socket-free core of CONNECT so it can be unit tested.
func (s *Server) connect(sock *socket, addr *net.UDPAddr, nonce, cookie uint64, now time.Time) (uint32, bool) {
	if !s.verifyCookie(addr, nonce, cookie, now) {
		return 0, false
	}
	key := addr.String()

	s.mu.Lock()
	cur := s.byAddr[key]
	if cur != nil {
		cur.mu.Lock()
		same := !cur.closed && cur.nonce == nonce
		cur.mu.Unlock()
		if same {
			id := cur.id
			s.mu.Unlock()
			cur.touch(now)
			return id, true
		}
		delete(s.byAddr, key)
		delete(s.sessions, cur.id)
		s.dropSessionLocked(cur)
	}
	id := s.allocIDLocked()
	sess := newSession(id, addr, sock, nonce, now)
	sess.obs = s.obs
	s.sessions[id] = sess
	s.byAddr[key] = sess
	s.addSessionLocked(sess)
	s.obs.SetGauge(obs.GaugeSessions, int64(len(s.sessions)))
	s.mu.Unlock()

	if cur != nil {
		// Already detached from the indexes; only mark and notify.
		if cur.markClosed() {
			s.schedRemove(cur)
			if h := s.getHandler(); h != nil {
				if pid, joined := cur.identity(); joined {
					h.Left(pid)
				}
			}
		}
	}
	s.ensureSchedDue(sess, now.Add(sessionTimeout))
	return id, true
}

// handleData validates the session id and address, then feeds the reliable
// lane and dispatches released frames.
func (s *Server) handleData(src addr4, d []byte) {
	s.handleDataInto(src, d, nil)
}

// handleDataInto is handleData with a reader-owned scratch slice appended with
// released bodies. Production passes the socket scratch; the wrapper above
// leaves it nil for direct test callers.
func (s *Server) handleDataInto(src addr4, d []byte, scratch *[][]byte) {
	if len(d) < proto.DataHdr || len(d) > proto.DgramMax {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
	h, ok := proto.ParseDataHeader(d)
	if !ok || h.Session == 0 {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
	sess := s.lookup(h.Session)
	if sess == nil || !sess.src.equal(src) {
		return
	}
	var released [][]byte
	if scratch != nil {
		released, ok = sess.receiveInto(d, s.now(), (*scratch)[:0])
	} else {
		released, ok = sess.receive(d, s.now())
	}
	if !ok {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
	for _, body := range released {
		s.dispatch(sess, body)
	}
	if scratch != nil {
		*scratch = released[:0]
	}
}

// handleBye closes the session named in a BYE from its own address.
func (s *Server) handleBye(src addr4, d []byte) {
	if len(d) < 5 {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
	id := binary.LittleEndian.Uint32(d[1:])
	sess := s.lookup(id)
	if sess == nil || !sess.src.equal(src) {
		return
	}
	sess.touch(s.now())
	s.closeSession(sess, false)
}

// dispatch parses one released reliable body as a run of whole frames.
func (s *Server) dispatch(sess *session, body []byte) {
	for p := 0; p < len(body); {
		if p+2 > len(body) {
			s.obs.Add(obs.CounterMalformedFrames, 1)
			s.closeSession(sess, false)
			return
		}
		n := int(binary.LittleEndian.Uint16(body[p:]))
		if n == 0 {
			s.obs.Add(obs.CounterMalformedFrames, 1)
			s.closeSession(sess, false)
			return
		}
		end := p + 2 + n
		if end > len(body) {
			s.obs.Add(obs.CounterMalformedFrames, 1)
			s.closeSession(sess, false)
			return
		}
		op := body[p+2]
		payload := body[p+3 : end]
		p = end

		// Extension opcodes are routed before the core parser so a game frame
		// can never be mistaken for an unknown core opcode. Known and unknown
		// extensions are both passed through; the engine ignores the ones it
		// does not implement.
		if op >= proto.ExtFirst {
			if h := s.getHandler(); h != nil {
				h.ExtInput(sess.id, op, payload)
			}
			continue
		}

		msg, err := proto.ParseClient(op, payload)
		if err != nil {
			s.obs.Add(obs.CounterMalformedFrames, 1)
			s.closeSession(sess, false)
			return
		}
		if msg.Kind == proto.KindHello {
			s.handleJoin(sess, msg.Name)
			continue
		}
		if h := s.getHandler(); h != nil {
			h.Input(sess.id, msg)
		}
	}
}

// handleJoin performs the in-session HELLO join and queues WELCOME reliably.
func (s *Server) handleJoin(sess *session, name string) {
	sess.mu.Lock()
	if sess.closed || sess.joined || sess.joinSeen {
		sess.mu.Unlock()
		return
	}
	sess.joinSeen = true
	sess.mu.Unlock()

	h := s.getHandler()
	if h == nil {
		sess.mu.Lock()
		sess.joinSeen = false
		sess.mu.Unlock()
		return
	}
	id, tick, x, y := h.Join(sess.id, name)

	sess.mu.Lock()
	if sess.closed {
		sess.mu.Unlock()
		return
	}
	sess.joined = true
	sess.playerID = id
	sess.name = name
	sess.mu.Unlock()

	s.SendReliable(sess.id, proto.AppendWelcome(nil, id, tick, x, y, name))
}

// send enqueues a plain datagram for the socket writer.
func (s *socket) send(addr *net.UDPAddr, data []byte) {
	s.sendOut(outbound{addr: addr, data: data})
}

// sendOut enqueues a datagram for the socket writer. It never blocks. When the
// queue is full it evicts one queued datagram to make room, preferring the
// oldest STATE-only datagram, then the oldest datagram without TICK_END, and
// only then the oldest datagram when every entry closes a tick. Surviving
// entries keep their FIFO order and the new datagram goes at the tail. Reliable
// traffic dropped here is retransmitted, and a dropped pooled buffer returns
// to the pool at once.
func (s *socket) sendOut(d outbound) {
	if s == nil || len(d.data) == 0 {
		return
	}
	if d.at == 0 {
		d.at = time.Now().UnixNano()
	}
	if s.out == nil {
		s.dropOutbound(d, obs.CounterSendDrops)
		return
	}
	res := s.out.push(d)
	if !res.accepted {
		s.dropOutbound(d, obs.CounterSendDrops)
		return
	}
	if res.evicted {
		s.dropOutbound(res.victim, obs.CounterQueueEvictions)
		if res.stateDrop && s.server != nil {
			s.server.obs.Add(obs.CounterStateDrops, 1)
		}
	}
	s.raiseHighWater(res.length)
}

// sendOutBatch enqueues a staged tick run for one socket under a single queue
// lock, preserving the FIFO order and overflow-eviction semantics of repeated
// sendOut calls. The datagrams must be non-empty and have their at timestamp
// already stamped (EndTick does both). Eviction victims are released here and
// the extended victims scratch slice is returned so the caller can reuse its
// backing across sockets.
func (s *socket) sendOutBatch(ds []outbound, victims []outbound) []outbound {
	if s == nil || len(ds) == 0 {
		return victims
	}
	if s.out == nil {
		for i := range ds {
			s.dropOutbound(ds[i], obs.CounterSendDrops)
		}
		return victims
	}
	res := s.out.pushBatch(ds, victims)
	if res.accepted < len(ds) {
		for i := res.accepted; i < len(ds); i++ {
			s.dropOutbound(ds[i], obs.CounterSendDrops)
		}
	}
	if res.evicted > 0 {
		for _, victim := range res.victims {
			s.dropOutbound(victim, obs.CounterQueueEvictions)
		}
		if res.stateDrops > 0 && s.server != nil {
			s.server.obs.Add(obs.CounterStateDrops, uint64(res.stateDrops))
		}
	}
	if res.accepted > 0 {
		s.raiseHighWater(res.length)
	}
	return res.victims
}

// raiseHighWater records the queue length seen after a successful enqueue.
func (s *socket) raiseHighWater(n int) {
	n64 := int64(n)
	for {
		hw := s.highWater.Load()
		if n64 <= hw || s.highWater.CompareAndSwap(hw, n64) {
			return
		}
	}
}

// dropOutbound counts and releases a datagram that never reached the writer.
// A socket built directly in a test may have no server, so there is nothing to
// count and no pool to return the buffer to.
func (s *socket) dropOutbound(d outbound, reason obs.Counter) {
	if s.server == nil {
		return
	}
	s.server.obs.Add(reason, 1)
	if d.ref != nil {
		s.server.putBuf(d.ref, d.data)
	}
}
