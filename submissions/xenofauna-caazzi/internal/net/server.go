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

// sendQueueDepth is the per-socket writer backlog. Players are spread over 16
// sockets and each sends roughly 1.5 to 3 datagrams per tick at 20,000, so one
// tick queues about 2,000 to 3,700 datagrams per socket. 2,048 caps the
// per-socket backlog near a tick or two of that burst. On overflow sendOut
// evicts the oldest STATE-only datagram first so TICK_END datagrams survive a
// writer stall. If every queue is full the datagrams held are at most depth *
// DgramMax per socket, about 44 MB across 16 sockets.
const sendQueueDepth = 2048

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
	cfg Config
	now func() time.Time
	obs *obs.Recorder

	handler atomic.Value // *handlerBox
	key     [cookieKeySize]byte

	sockets []*socket

	// sendMu serializes EndTick commits with the scheduler's standalone
	// ack/resend passes, so they do not interleave for the same session.
	sendMu sync.Mutex

	mu       sync.RWMutex
	sessions map[uint32]*session
	byAddr   map[string]*session
	nextID   uint32
	sessBuf  []*session

	batching  atomic.Bool
	batchTick atomic.Uint32
	lastTick  atomic.Uint32

	// gathering is true from BeginTick until EndTick has committed the staged
	// snapshots. The scheduler skips send work during that window so a viewer's
	// reliable frames stay in the tick snapshot instead of racing out as an
	// extra standalone datagram.
	gathering atomic.Bool

	// schedDeferred records that the last scheduler pass was skipped because
	// a gather was open. A second consecutive gather pass is allowed through,
	// so resends and timeouts cannot starve if the scheduler period ever
	// aligns with the gather window. Guarded by sendMu.
	schedDeferred bool

	// batchSend selects sendmmsg on the writer path. XF_SEND_BATCH=0 keeps
	// the serial WriteToUDP fallback for A/B comparison and debugging.
	batchSend bool

	// pool recycles DATA datagrams between the send fan-out and the socket
	// writer. Buffers are capped at DgramMax and owned by the writer until it
	// returns them. poolHook, when set by tests, observes every buffer return
	// instead of putting it into pool.
	pool     sync.Pool
	poolHook func(*dgramBuf)
}

// socket owns one bound UDP socket, its writer queue and its reader state.
type socket struct {
	server    *Server
	conn      *net.UDPConn
	pc        *ipv4.PacketConn
	out       chan outbound
	highWater atomic.Int64

	// outMu serializes sendOut producers so overflow eviction picks a victim
	// and rebuilds the channel FIFO without racing another producer. The
	// writer only drains out, so it never needs this lock. spare is the
	// per-socket staging scratch reused by sendOut on overflow.
	outMu sync.Mutex
	spare []outbound

	// sessions is the stable per-socket order used by EndTick. It is guarded
	// by Server.mu; removed sessions leave a nil slot so the survivors keep
	// their relative order until a compaction.
	sessions []*session
	live     int
	dead     int

	// Writer-owned scratch reused by every batch. Only writeLoop touches it.
	msgs  []ipv4.Message
	bufs  [][1][]byte
	batch []outbound

	// Reader-owned scratch reused by every batch. Only readLoop touches it.
	rmsgs []ipv4.Message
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
	}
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
		// The benchmark box allows 16 MB per direction. Ask for 4 MB read so a
		// whole tick burst fits without dropping, and keep the write buffer at
		// 1 MB so kernel queueing stays bounded; ignore a lower local limit.
		_ = conn.SetReadBuffer(4 << 20)
		_ = conn.SetWriteBuffer(1 << 20)
		tuneSocket(conn)
		sock := &socket{
			server: s,
			conn:   conn,
			out:    make(chan outbound, sendQueueDepth),
		}
		if s.batchSend {
			sock.pc = ipv4.NewPacketConn(conn)
			sock.msgs = make([]ipv4.Message, sendBatchMax)
			sock.bufs = make([][1][]byte, sendBatchMax)
			sock.rmsgs = make([]ipv4.Message, readBatchMax)
			for i := range sock.rmsgs {
				sock.rmsgs[i].Buffers = [][]byte{make([]byte, readBufSize)}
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
	if sock.pc != nil {
		s.readBatchLoop(ctx, sock)
		return
	}
	buf := make([]byte, readBufSize)
	for {
		n, addr, err := sock.conn.ReadFromUDP(buf)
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
		s.obs.Add(obs.CounterDatagramsIn, 1)
		s.obs.Add(obs.CounterBytesIn, uint64(n))
		// Every consumer either copies what it keeps or runs synchronously,
		// so the read buffer can be reused without a per-datagram allocation.
		s.handleDatagram(sock, addr, buf[:n])
	}
}

// readBatchLoop drains up to readBatchMax datagrams per recvmmsg call. The
// syscall returns as soon as one datagram is available, so latency matches the
// single-datagram loop; the batch only saves syscalls when several are queued.
// Each message owns its buffer, and consumers copy or run synchronously, so
// the buffers are safe to reuse on the next call.
func (s *Server) readBatchLoop(ctx context.Context, sock *socket) {
	msgs := sock.rmsgs
	for {
		n, err := sock.pc.ReadBatch(msgs, 0)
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
		for i := 0; i < n; i++ {
			m := &msgs[i]
			if m.N == 0 {
				continue
			}
			addr, _ := m.Addr.(*net.UDPAddr)
			if addr == nil {
				s.obs.Add(obs.CounterReadErrors, 1)
				continue
			}
			s.obs.Add(obs.CounterDatagramsIn, 1)
			s.obs.Add(obs.CounterBytesIn, uint64(m.N))
			s.handleDatagram(sock, addr, m.Buffers[0][:m.N])
		}
	}
}

func (s *Server) writeLoop(ctx context.Context, sock *socket) {
	for {
		select {
		case <-ctx.Done():
			return
		case pkt := <-sock.out:
			if sock.pc == nil {
				s.writeSerial(sock, pkt)
				s.release(pkt)
				continue
			}
			batch := sock.batch[:0]
			batch = append(batch, pkt)
		drain:
			for len(batch) < sendBatchMax {
				select {
				case p := <-sock.out:
					batch = append(batch, p)
				default:
					break drain
				}
			}
			if at := batch[0].at; at > 0 {
				if age := (time.Now().UnixNano() - at) / 1000; age > 0 {
					s.obs.ObserveQueueAge(uint64(age))
				}
			}
			s.writeBatch(sock, batch)
			for _, p := range batch {
				s.release(p)
			}
			sock.batch = batch
		}
	}
}

// writeSerial sends one datagram with a plain syscall. It is the fallback when
// batching is disabled.
func (s *Server) writeSerial(sock *socket, pkt outbound) {
	// A dropped datagram is fine: reliable traffic is retransmitted and
	// handshake traffic is retried by the client.
	n, err := sock.conn.WriteToUDP(pkt.data, pkt.addr)
	if err != nil {
		s.obs.Add(obs.CounterWriteErrors, 1)
		if errors.Is(err, syscall.EAGAIN) || errors.Is(err, syscall.EWOULDBLOCK) {
			s.obs.Add(obs.CounterWouldBlock, 1)
		}
		return
	}
	s.obs.Add(obs.CounterDatagramsOut, 1)
	s.obs.Add(obs.CounterBytesOut, uint64(n))
}

// writeBatch sends up to sendBatchMax datagrams with sendmmsg. A partial write
// is retried for the remainder; whatever still cannot be sent is counted and
// dropped, because every reliable datagram is retransmitted.
func (s *Server) writeBatch(sock *socket, pkts []outbound) {
	off := 0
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
		n, err := sock.pc.WriteBatch(msgs, 0)
		for i := 0; i < n && i < len(rest); i++ {
			s.obs.Add(obs.CounterDatagramsOut, 1)
			s.obs.Add(obs.CounterBytesOut, uint64(len(rest[i].data)))
		}
		off += n
		if err == nil {
			continue
		}
		s.obs.Add(obs.CounterWriteErrors, 1)
		if !errors.Is(err, syscall.EAGAIN) && !errors.Is(err, syscall.EWOULDBLOCK) {
			break
		}
		s.obs.Add(obs.CounterWouldBlock, 1)
		time.Sleep(100 * time.Microsecond)
	}
	if off < len(pkts) {
		s.obs.Add(obs.CounterSendDrops, uint64(len(pkts)-off))
	}
}

// putBuf resets a pooled buffer and returns it to the server pool, or to the
// test hook when one is installed.
func (s *Server) putBuf(ref *dgramBuf, data []byte) {
	ref.b = data[:0]
	if s.poolHook != nil {
		s.poolHook(ref)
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
	lockStart := time.Now()
	s.sendMu.Lock()
	s.obs.ObserveScheduleWait(uint64(time.Since(lockStart) / time.Microsecond))
	defer s.sendMu.Unlock()

	passStart := time.Now()
	defer func() {
		s.obs.ObserveSchedule(uint64(time.Since(passStart) / time.Microsecond))
	}()

	// The open gather owns this pass: SendTick's snapshot includes every queued
	// reliable frame, so waking sessions now would only race a standalone
	// datagram into the same tick. A second consecutive pass is let through to
	// keep resends and timeouts live even if the 50 ms periods drift into phase.
	force := false
	if s.gathering.Load() {
		if !s.schedDeferred {
			s.schedDeferred = true
			return
		}
		s.schedDeferred = false
		force = true
	} else {
		s.schedDeferred = false
	}

	tick := s.lastTick.Load()
	s.mu.Lock()
	sessions := s.sessBuf[:0]
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.sessBuf = sessions
	s.mu.Unlock()

	backlogBytes := int64(0)
	oldestMs := int64(0)
	for _, sess := range sessions {
		if sess.timedOut(now) {
			s.obs.Add(obs.CounterReliableTimeouts, 1)
			s.closeSession(sess, false)
			continue
		}
		sess.mu.Lock()
		if sess.closed {
			sess.mu.Unlock()
			continue
		}
		backlogBytes += int64(sess.backlog)
		for _, msg := range sess.inflight {
			if d := now.Sub(msg.sentAt); d > time.Duration(oldestMs)*time.Millisecond {
				oldestMs = d.Milliseconds()
			}
		}
		// Acks ride the next tick snapshot, so the scheduler only wakes a
		// session for work that cannot wait: a due resend or reliable frames
		// queued outside the gather window. This keeps an idle server from
		// emitting a second datagram per player per tick. A forced pass during
		// a gather only retransmits; the tick snapshot still owns the pending
		// reliable queue.
		if force {
			if !sess.hasDueResendLocked(now) {
				sess.mu.Unlock()
				continue
			}
		} else if !sess.hasDueLocked(now) {
			sess.mu.Unlock()
			continue
		}
		dgrams := sess.flushStandaloneMode(now, tick, !force)
		sess.mu.Unlock()
		at := now.UnixNano()
		for i := range dgrams {
			dgrams[i].at = at
		}
		for _, d := range dgrams {
			sess.sock.sendOut(d)
		}
	}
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
	lockStart := time.Now()
	s.sendMu.Lock()
	defer s.sendMu.Unlock()
	s.gathering.Store(false)
	lockWait := time.Since(lockStart).Microseconds()
	s.obs.SetGauge(obs.GaugeSendLockWaitMicros, lockWait)
	s.obs.ObserveSendLockWait(uint64(lockWait))

	if !s.batching.Swap(false) {
		return
	}
	tick := s.batchTick.Load()
	packStart := time.Now()
	now := s.now()
	s.commitTick(now)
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

	s.lastTick.Store(tick)
}

// commitTick visits sessions in each socket's stable append order and enqueues
// the datagrams SendTick already built. Sessions not attached to a bound
// socket (direct test servers) fall back to the session map.
func (s *Server) commitTick(now time.Time) {
	at := now.UnixNano()
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.sockets) == 0 {
		for _, sess := range s.sessions {
			s.commitSession(sess, at)
		}
		return
	}
	for _, sock := range s.sockets {
		for _, sess := range sock.sessions {
			if sess != nil {
				s.commitSession(sess, at)
			}
		}
	}
}

// commitSession enqueues one session's staged datagrams or releases them when
// the session closed between SendTick and EndTick.
func (s *Server) commitSession(sess *session, at int64) {
	sess.mu.Lock()
	out := sess.staged
	if len(out) == 0 {
		sess.mu.Unlock()
		return
	}
	if sess.closed || sess.sock == nil {
		for i := range out {
			s.release(out[i])
		}
		clear(out)
		sess.staged = out[:0]
		sess.mu.Unlock()
		return
	}
	for i := range out {
		out[i].at = at
	}
	sock := sess.sock
	for _, d := range out {
		sock.sendOut(d)
	}
	clear(out)
	sess.staged = out[:0]
	sess.mu.Unlock()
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
	bodies := splitReliableFrames(frames)
	if len(bodies) == 0 {
		return
	}
	s.obs.Add(obs.CounterReliableFrames, 1)
	if sess.queueReliable(bodies) {
		s.closeSession(sess, true)
	}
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
	var bodies [][]byte
	if len(reliable) > 0 {
		bodies = splitReliableFrames(reliable)
		if len(bodies) > 0 {
			s.obs.Add(obs.CounterReliableFrames, 1)
		}
	}
	tick := s.batchTick.Load()
	now := s.now()
	if s.stageTick(sess, bodies, unreliable, tick, now) {
		s.closeSession(sess, true)
	}
}

// stageTick encodes one session's tick snapshot directly into pooled DATA
// buffers and leaves them staged for EndTick. It returns true on reliable
// backlog overflow after releasing every staged buffer; the caller closes the
// session once mu is unlocked.
func (s *Server) stageTick(sess *session, relBodies [][]byte, unreliable []byte, tick uint32, now time.Time) (overflow bool) {
	sess.mu.Lock()
	if sess.closed {
		sess.mu.Unlock()
		return false
	}
	out := sess.staged[:0]
	var cur outbound
	curActive := false

	// Reliable messages queued before this tick (WELCOME and other standalone
	// producers) keep their sequence order ahead of the tick's reliable run.
	pending := sess.pendingRel
	sess.pendingRel = nil
	for i := range pending {
		body := pending[i]
		pending[i] = nil
		enc := encodedRelLen(body)
		if enc > maxPayload {
			sess.backlog -= len(body)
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
		sess.inflight[seq] = &relMessage{seq: seq, body: body, sentAt: now}
	}
	sess.pendingRel = pending[:0]

	for _, body := range relBodies {
		if sess.backlog+len(body) > maxBacklog {
			if curActive {
				s.release(cur)
			}
			for i := range out {
				s.release(out[i])
			}
			clear(out)
			sess.staged = out[:0]
			sess.mu.Unlock()
			return true
		}
		sess.backlog += len(body)
		enc := encodedRelLen(body)
		if enc > maxPayload {
			sess.backlog -= len(body)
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
		sess.inflight[seq] = &relMessage{seq: seq, body: body, sentAt: now}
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
			return false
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
	return false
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

// handleDatagram routes one datagram by kind.
func (s *Server) handleDatagram(sock *socket, addr *net.UDPAddr, d []byte) {
	switch d[0] {
	case proto.KHello:
		s.handleHello(sock, addr, d)
	case proto.KConnect:
		s.handleConnect(sock, addr, d)
	case proto.KData:
		s.handleData(addr, d)
	case proto.KBye:
		s.handleBye(addr, d)
	default:
		s.obs.Add(obs.CounterMalformedFrames, 1)
	}
}

// handleHello answers a HELLO with a smaller CHALLENGE and allocates nothing.
func (s *Server) handleHello(sock *socket, addr *net.UDPAddr, d []byte) {
	if len(d) < proto.HelloMin {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
	nonce := binary.LittleEndian.Uint64(d[1:])
	sock.send(addr, s.challengeFor(addr, nonce, s.now()))
}

// handleConnect validates the cookie and creates or replaces the session. The
// same nonce resends the existing ACCEPT; a different nonce replaces it.
func (s *Server) handleConnect(sock *socket, addr *net.UDPAddr, d []byte) {
	if len(d) < 17 {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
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
			if h := s.getHandler(); h != nil {
				if pid, joined := cur.identity(); joined {
					h.Left(pid)
				}
			}
		}
	}
	return id, true
}

// handleData validates the session id and address, then feeds the reliable
// lane and dispatches released frames.
func (s *Server) handleData(addr *net.UDPAddr, d []byte) {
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
	if sess == nil || !sameAddr(sess.addr, addr) {
		return
	}
	released, ok := sess.receive(d, s.now())
	if !ok {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
	for _, body := range released {
		s.dispatch(sess, body)
	}
}

// handleBye closes the session named in a BYE from its own address.
func (s *Server) handleBye(addr *net.UDPAddr, d []byte) {
	if len(d) < 5 {
		s.obs.Add(obs.CounterMalformedFrames, 1)
		return
	}
	id := binary.LittleEndian.Uint32(d[1:])
	sess := s.lookup(id)
	if sess == nil || !sameAddr(sess.addr, addr) {
		return
	}
	sess.touch(s.now())
	s.closeSession(sess, false)
}

// dispatch parses one released reliable body as a run of whole frames.
func (s *Server) dispatch(sess *session, body []byte) {
	for p := 0; p+2 <= len(body); {
		n := int(binary.LittleEndian.Uint16(body[p:]))
		if n == 0 {
			s.obs.Add(obs.CounterMalformedFrames, 1)
			return
		}
		end := p + 2 + n
		if end > len(body) {
			s.obs.Add(obs.CounterMalformedFrames, 1)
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
			continue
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
	s.outMu.Lock()
	if cap(s.out) == 0 {
		s.outMu.Unlock()
		s.dropOutbound(d, obs.CounterSendDrops)
		return
	}
	if len(s.out) < cap(s.out) {
		// Only the writer drains out, so the free slot cannot disappear while
		// we hold outMu.
		s.out <- d
		s.outMu.Unlock()
		s.raiseHighWater()
		return
	}

	// Full. Drain the channel into reusable scratch under outMu so producers
	// cannot interleave and survivors can be re-enqueued in order. A writer
	// draining concurrently only frees slots, which is handled as no eviction.
	if cap(s.spare) < cap(s.out) {
		s.spare = make([]outbound, 0, cap(s.out))
	}
	spare := s.spare[:0]
drain:
	for {
		select {
		case old := <-s.out:
			spare = append(spare, old)
		default:
			break drain
		}
	}
	if len(spare) < cap(s.out) {
		for _, old := range spare {
			s.out <- old
		}
		s.out <- d
		clear(spare)
		s.spare = spare[:0]
		s.outMu.Unlock()
		s.raiseHighWater()
		return
	}

	victim, stateDrop := 0, false
	found := -1
	for i := range spare {
		if spare[i].hasState && !spare[i].hasTickEnd {
			found = i
			stateDrop = true
			break
		}
	}
	if found < 0 {
		for i := range spare {
			if !spare[i].hasTickEnd {
				found = i
				break
			}
		}
	}
	if found >= 0 {
		victim = found
	}
	dropped := spare[victim]
	for i := range spare {
		if i == victim {
			continue
		}
		s.out <- spare[i]
	}
	s.out <- d
	clear(spare)
	s.spare = spare[:0]
	s.outMu.Unlock()

	s.dropOutbound(dropped, obs.CounterQueueEvictions)
	if stateDrop && s.server != nil {
		s.server.obs.Add(obs.CounterStateDrops, 1)
	}
	s.raiseHighWater()
}

// raiseHighWater records the queue length seen after a successful enqueue.
func (s *socket) raiseHighWater() {
	n := int64(len(s.out))
	for {
		hw := s.highWater.Load()
		if n <= hw || s.highWater.CompareAndSwap(hw, n) {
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
