package net

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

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
// call back into SendReliable and SendUnreliable.
type Handler interface {
	// Join is called when a HELLO frame arrives on an open session. It returns
	// the player id, the tick to stamp in WELCOME, and the spawn position.
	// session is the transport-level session id, so the engine can associate
	// the returned player with the connection that must receive its input.
	Join(session uint32, name string) (id uint32, tick uint32, x, y float32)
	// Input is called for every valid MOVE, USE, LAYER and extension frame.
	Input(session uint32, msg proto.Client)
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

	// sendMu serializes datagram generation so a tick snapshot and a
	// standalone ack/resend never interleave for the same session.
	sendMu sync.Mutex

	mu       sync.Mutex
	sessions map[uint32]*session
	byAddr   map[string]*session
	nextID   uint32

	batching  bool
	batchTick uint32
	lastTick  uint32
}

// socket owns one bound UDP socket, its writer queue and its reader state.
type socket struct {
	server    *Server
	conn      *net.UDPConn
	out       chan outbound
	highWater atomic.Int64
}

type outbound struct {
	addr *net.UDPAddr
	data []byte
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
		cfg:      cfg,
		now:      time.Now,
		obs:      cfg.Obs,
		sessions: make(map[uint32]*session),
		byAddr:   make(map[string]*session),
	}
	if _, err := rand.Read(s.key[:]); err != nil {
		return nil, fmt.Errorf("net: cookie key: %w", err)
	}
	for i := 0; i < cfg.Ports; i++ {
		addr, err := net.ResolveUDPAddr("udp", net.JoinHostPort(cfg.Host, strconv.Itoa(int(cfg.Port)+i)))
		if err != nil {
			s.closeSockets()
			return nil, fmt.Errorf("net: resolve port %d: %w", int(cfg.Port)+i, err)
		}
		conn, err := net.ListenUDP("udp", addr)
		if err != nil {
			s.closeSockets()
			return nil, fmt.Errorf("net: bind %s: %w", addr, err)
		}
		s.sockets = append(s.sockets, &socket{
			server: s,
			conn:   conn,
			out:    make(chan outbound, 1024),
		})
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
	buf := make([]byte, 2048)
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
		pkt := make([]byte, n)
		copy(pkt, buf[:n])
		s.handleDatagram(sock, addr, pkt)
	}
}

func (s *Server) writeLoop(ctx context.Context, sock *socket) {
	for {
		select {
		case <-ctx.Done():
			return
		case pkt := <-sock.out:
			// A dropped datagram is fine: reliable traffic is retransmitted
			// and handshake traffic is retried by the client.
			n, err := sock.conn.WriteToUDP(pkt.data, pkt.addr)
			if err != nil {
				s.obs.Add(obs.CounterWriteErrors, 1)
				if errors.Is(err, syscall.EAGAIN) || errors.Is(err, syscall.EWOULDBLOCK) {
					s.obs.Add(obs.CounterWouldBlock, 1)
				}
				continue
			}
			s.obs.Add(obs.CounterDatagramsOut, 1)
			s.obs.Add(obs.CounterBytesOut, uint64(n))
		}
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
	s.sendMu.Lock()
	defer s.sendMu.Unlock()

	s.mu.Lock()
	tick := s.lastTick
	sessions := make([]*session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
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
		dgrams := sess.flushStandalone(now, tick)
		sess.mu.Unlock()
		for _, d := range dgrams {
			sess.sock.send(sess.addr, d)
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

// BeginTick starts the snapshot for tick T. Follow it with SendReliable and
// SendUnreliable calls and finish with EndTick.
func (s *Server) BeginTick(tick uint32) {
	s.mu.Lock()
	s.batching = true
	s.batchTick = tick
	s.mu.Unlock()
}

// EndTick packs and sends every session's queued tick traffic and records T as
// the last completed tick used by standalone traffic.
func (s *Server) EndTick() {
	lockStart := time.Now()
	s.sendMu.Lock()
	defer s.sendMu.Unlock()
	s.obs.SetGauge(obs.GaugeSendLockWaitMicros, time.Since(lockStart).Microseconds())

	s.mu.Lock()
	if !s.batching {
		s.mu.Unlock()
		return
	}
	tick := s.batchTick
	s.batching = false
	sessions := make([]*session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.mu.Unlock()

	packStart := time.Now()
	now := s.now()
	for _, sess := range sessions {
		sess.mu.Lock()
		if sess.closed {
			sess.mu.Unlock()
			continue
		}
		dgrams := sess.flushTick(tick, now)
		sess.mu.Unlock()
		for _, d := range dgrams {
			sess.sock.send(sess.addr, d)
		}
	}
	s.obs.SetGauge(obs.GaugeSendPackMicros, time.Since(packStart).Microseconds())

	var highWater int64
	for _, sock := range s.sockets {
		if hw := sock.highWater.Load(); hw > highWater {
			highWater = hw
		}
	}
	s.obs.SetGauge(obs.GaugeSendQueueHighWater, highWater)

	s.mu.Lock()
	s.lastTick = tick
	s.mu.Unlock()
}

// SendReliable queues whole frames on the reliable lane for session. Frames are
// split into messages at frame boundaries, never above REL_MAX. It may be
// called inside a tick or between ticks.
func (s *Server) SendReliable(session uint32, frames []byte) {
	if len(frames) == 0 {
		return
	}
	sess := s.lookup(session)
	if sess == nil {
		return
	}
	bodies := splitReliableFrames(frames)
	if len(bodies) == 0 {
		return
	}
	if sess.queueReliable(bodies) {
		s.closeSession(sess, true)
	}
}

// SendUnreliable queues frames for the tick currently open by BeginTick. It is
// ignored outside a tick because unreliable frames may not travel outside a
// snapshot.
func (s *Server) SendUnreliable(session uint32, frames []byte) {
	sess := s.lookup(session)
	if sess == nil || len(frames) == 0 {
		return
	}
	s.mu.Lock()
	batching := s.batching
	s.mu.Unlock()
	if !batching {
		return
	}
	sess.queueUnreliable(frames)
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
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sessions[id]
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
	}
	id := s.allocIDLocked()
	sess := newSession(id, addr, sock, nonce, now)
	sess.obs = s.obs
	s.sessions[id] = sess
	s.byAddr[key] = sess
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
	if sess == nil || sess.addrKey != addr.String() {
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
	if sess == nil || sess.addrKey != addr.String() {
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

// send enqueues a datagram for the socket writer. It never blocks: a full queue
// drops the datagram, and reliable delivery recovers on the next retransmit.
func (s *socket) send(addr *net.UDPAddr, data []byte) {
	if s == nil || len(data) == 0 {
		return
	}
	select {
	case s.out <- outbound{addr: addr, data: data}:
		n := int64(len(s.out))
		for {
			hw := s.highWater.Load()
			if n <= hw || s.highWater.CompareAndSwap(hw, n) {
				break
			}
		}
	default:
		s.server.obs.Add(obs.CounterSendDrops, 1)
	}
}
