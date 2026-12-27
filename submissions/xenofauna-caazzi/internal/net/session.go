package net

import (
	"encoding/binary"
	"net"
	"sync"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

const (
	// resendAfter is the retransmit delay: five 50 ms ticks.
	resendAfter = 250 * time.Millisecond
	// sessionTimeout is the silence after which a session is dropped.
	sessionTimeout = 5 * time.Second
	// maxBacklog caps unsent plus unacked reliable bytes.
	maxBacklog = 512 * 1024
	// maxInboundBuffer caps buffered out-of-order reliable bytes.
	maxInboundBuffer = 1 << 20
	// rateBytesPerSec and rateDgramsPerSec are the per-player inbound limits.
	rateBytesPerSec  = 100 * 1024
	rateDgramsPerSec = 100
	// maxPayload is the body budget of one DATA datagram.
	maxPayload = proto.DgramMax - proto.DataHdr
)

// relMessage is one transmitted reliable message awaiting an ack.
type relMessage struct {
	seq    uint32
	body   []byte
	sentAt time.Time
}

// inflightQueue stores live outbound reliable messages in ascending sequence
// order. Sequence numbers are assigned contiguously and acks are cumulative,
// so the live range is always [base, base+len). buf[head:] holds that range;
// popped prefix slots are cleared and reused when the queue empties or
// compacts. Keeping messages contiguous removes per-message heap allocations,
// map hashing and map scans from ack, resend and gauge paths.
type inflightQueue struct {
	base uint32
	buf  []relMessage
	head int
}

// len reports the number of live inflight messages.
func (q *inflightQueue) len() int {
	return len(q.buf) - q.head
}

// at returns the live message at offset i in ascending sequence order.
func (q *inflightQueue) at(i int) *relMessage {
	return &q.buf[q.head+i]
}

// append stores the next contiguous sequence at the tail.
func (q *inflightQueue) append(seq uint32, body []byte, sentAt time.Time) {
	if q.len() == 0 {
		q.base = seq
		if q.head != 0 || len(q.buf) != 0 {
			q.head = 0
			q.buf = q.buf[:0]
		}
	}
	if len(q.buf) == cap(q.buf) {
		if q.head > 0 {
			n := q.len()
			copy(q.buf, q.buf[q.head:])
			clear(q.buf[n:])
			q.buf = q.buf[:n]
			q.head = 0
		} else {
			newCap := cap(q.buf) * 2
			if newCap < 8 {
				newCap = 8
			}
			nb := make([]relMessage, len(q.buf), newCap)
			copy(nb, q.buf)
			q.buf = nb
		}
	}
	q.buf = append(q.buf, relMessage{seq: seq, body: body, sentAt: sentAt})
}

// popPrefix removes up to count oldest messages, clears their body references
// and returns the number of payload bytes removed and messages popped.
func (q *inflightQueue) popPrefix(count int) (bytes, popped int) {
	if count > q.len() {
		count = q.len()
	}
	for i := 0; i < count; i++ {
		msg := &q.buf[q.head+i]
		bytes += len(msg.body)
		*msg = relMessage{}
	}
	q.head += count
	q.base += uint32(count)
	if q.head == len(q.buf) {
		q.buf = q.buf[:0]
		q.head = 0
	}
	return bytes, count
}

// clear releases every retained body reference and the backing storage.
func (q *inflightQueue) clear() {
	clear(q.buf)
	q.buf = nil
	q.head = 0
	q.base = 0
}

// session is one connected client. All mutable fields are guarded by mu, with
// the exception of the immutable identity fields set at construction.
type session struct {
	id      uint32
	addr    *net.UDPAddr
	src     addr4
	addrKey string
	sock    *socket
	slot    int // index in sock.sessions; -1 once removed
	nonce   uint64
	obs     *obs.Recorder

	mu       sync.Mutex
	closed   bool
	joined   bool
	joinSeen bool
	playerID uint32
	name     string

	lastRecv time.Time

	// Inbound reliable lane.
	inNext     uint32
	inBuf      map[uint32][]byte
	inBufBytes int
	needAck    bool

	// Outbound reliable lane.
	nextSeq    uint32
	pendingRel [][]byte
	inflight   inflightQueue
	backlog    int

	// relArena owns copies of pending and inflight reliable bodies. Bodies are
	// appended and released in FIFO order; relArenaHead tracks the dead prefix
	// and relArenaDirty marks holes left by dropped oversized bodies. The
	// arena is reset when both queues empty, so steady reliable churn does not
	// allocate per body.
	relArena      []byte
	relArenaHead  int
	relArenaDirty bool

	// Outbound tick datagrams built by SendTick and committed by EndTick.
	staged []outbound

	// schedIdx is this session's index in Server.schedHeap, or -1 when it has
	// no entry. Guarded by Server.schedMu.
	schedIdx int

	// Rolling one-second inbound limiter.
	rateStart  time.Time
	rateBytes  int
	rateDgrams int
}

func newSession(id uint32, addr *net.UDPAddr, sock *socket, nonce uint64, now time.Time) *session {
	return &session{
		id:        id,
		addr:      addr,
		src:       addr4FromUDPAddr(addr),
		addrKey:   addr.String(),
		sock:      sock,
		slot:      -1,
		nonce:     nonce,
		lastRecv:  now,
		inNext:    1,
		inBuf:     make(map[uint32][]byte),
		nextSeq:   1,
		inflight:  inflightQueue{base: 1},
		schedIdx:  -1,
		rateStart: now,
	}
}

// touch records a valid packet from the peer.
func (s *session) touch(now time.Time) {
	s.mu.Lock()
	s.lastRecv = now
	s.mu.Unlock()
}

// timedOut reports whether the session has been silent for too long.
func (s *session) timedOut(now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.closed && now.Sub(s.lastRecv) > sessionTimeout
}

// markClosed flips the closed flag exactly once. Tick datagrams staged for
// the open gather are returned to the server pool, since EndTick will no
// longer find this session in its indexes.
func (s *session) markClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false
	}
	s.closed = true
	if len(s.staged) > 0 {
		if s.sock != nil && s.sock.server != nil {
			srv := s.sock.server
			for i := range s.staged {
				if ref := s.staged[i].ref; ref != nil {
					ref.b = s.staged[i].data[:0]
					srv.pool.Put(ref)
				}
			}
		}
		clear(s.staged)
		s.staged = s.staged[:0]
	}
	for i := range s.pendingRel {
		s.pendingRel[i] = nil
	}
	s.pendingRel = nil
	s.inflight.clear()
	s.backlog = 0
	s.relArena = nil
	s.relArenaHead = 0
	s.relArenaDirty = false
	return true
}

// relArenaRetainCap bounds the arena capacity kept by an idle session. Larger
// arenas came from an exceptional backlog spike and are dropped on empty so
// their memory returns to the heap.
const relArenaRetainCap = 4096

// resetRelArenaLocked clears the arena once no pending or inflight body refers
// to it. Caller holds s.mu.
func (s *session) resetRelArenaLocked() {
	if cap(s.relArena) > relArenaRetainCap {
		s.relArena = nil
	} else {
		s.relArena = s.relArena[:0]
	}
	s.relArenaHead = 0
	s.relArenaDirty = false
}

// compactRelArenaLocked moves every live body to the front of the arena and
// relinks the pending and inflight references. Inflight bodies always precede
// pending bodies in sequence order, matching their append order. Caller holds
// s.mu.
func (s *session) compactRelArenaLocked() {
	q := &s.inflight
	write := 0
	for i := q.head; i < len(q.buf); i++ {
		body := q.buf[i].body
		if len(body) == 0 {
			q.buf[i].body = s.relArena[write:write]
			continue
		}
		copy(s.relArena[write:], body)
		q.buf[i].body = s.relArena[write : write+len(body)]
		write += len(body)
	}
	for i := range s.pendingRel {
		body := s.pendingRel[i]
		if len(body) == 0 {
			s.pendingRel[i] = s.relArena[write:write]
			continue
		}
		copy(s.relArena[write:], body)
		s.pendingRel[i] = s.relArena[write : write+len(body)]
		write += len(body)
	}
	s.relArena = s.relArena[:write]
	s.relArenaHead = 0
	s.relArenaDirty = false
	s.obs.Add(obs.CounterReliableArenaCompactions, 1)
	s.obs.Add(obs.CounterReliableArenaCompactedBytes, uint64(write))
}

// beginRelBodyLocked prepares the arena for one new body and returns the
// offset where its bytes start. Caller holds s.mu and appends the body's
// accepted frames directly before calling takeRelBodyLocked.
func (s *session) beginRelBodyLocked() int {
	if s.relArenaDirty || (s.relArenaHead > 0 && len(s.relArena)+proto.RelMax > cap(s.relArena)) {
		s.compactRelArenaLocked()
	}
	return len(s.relArena)
}

// takeRelBodyLocked returns the body accumulated from start to the arena tail.
// Caller holds s.mu.
func (s *session) takeRelBodyLocked(start int) []byte {
	return s.relArena[start:len(s.relArena)]
}

// appendRelArenaLocked copies body into the session arena and returns the
// owned copy. Caller holds s.mu.
func (s *session) appendRelArenaLocked(body []byte) []byte {
	start := s.beginRelBodyLocked()
	s.relArena = append(s.relArena, body...)
	return s.takeRelBodyLocked(start)
}

// identity returns the player id and whether Join succeeded.
func (s *session) identity() (uint32, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.playerID, s.joined
}

// queueReliable splits bodies already at frame boundaries into the pending
// queue. It returns true when the 512 KB backlog cap would be exceeded.
func (s *session) queueReliable(bodies [][]byte) (overflow bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false
	}
	for _, body := range bodies {
		if s.backlog+len(body) > maxBacklog {
			return true
		}
		owned := s.appendRelArenaLocked(body)
		s.pendingRel = append(s.pendingRel, owned)
		s.backlog += len(body)
	}
	return false
}

// queueReliableFrames parses a run of encoded frames, grouping frames into
// bodies at most proto.RelMax bytes each and copying them into the session
// arena. It reports how many bodies were queued and whether the backlog cap
// would be exceeded.
func (s *session) queueReliableFrames(frames []byte) (bodies int, overflow bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, false
	}
	bodyStart, bodyLen := -1, 0
	finalize := func() bool {
		if s.backlog+bodyLen > maxBacklog {
			s.relArena = s.relArena[:bodyStart]
			return false
		}
		owned := s.takeRelBodyLocked(bodyStart)
		s.pendingRel = append(s.pendingRel, owned)
		s.backlog += bodyLen
		bodies++
		bodyStart, bodyLen = -1, 0
		return true
	}
	for p := 0; p+2 <= len(frames); {
		n := int(binary.LittleEndian.Uint16(frames[p:]))
		if n == 0 {
			break
		}
		end := p + 2 + n
		if end > len(frames) {
			break
		}
		frameLen := end - p
		if frameLen > proto.RelMax {
			p = end
			continue
		}
		if bodyStart >= 0 && bodyLen+frameLen > proto.RelMax {
			if !finalize() {
				return bodies, true
			}
		}
		if bodyStart < 0 {
			bodyStart = s.beginRelBodyLocked()
		}
		s.relArena = append(s.relArena, frames[p:end]...)
		bodyLen += frameLen
		p = end
	}
	if bodyStart >= 0 {
		if !finalize() {
			return bodies, true
		}
	}
	return bodies, false
}

// receive updates the session from one valid DATA datagram and returns the
// reliable bodies that became deliverable, in sequence order. Caller does not
// hold mu. A truncated datagram is rejected without applying its ack.
func (s *session) receive(d []byte, now time.Time) (released [][]byte, ok bool) {
	return s.receiveInto(d, now, nil)
}

// receiveInto is receive appending released bodies into dst. The returned
// slice aliases dst, so callers must consume it before reusing dst. Production
// callers pass a reader-owned scratch slice to avoid a per-datagram allocation.
func (s *session) receiveInto(d []byte, now time.Time, dst [][]byte) (released [][]byte, ok bool) {
	h, hok := proto.ParseDataHeader(d)
	if !hok {
		return nil, false
	}

	// Validate the whole reliable region before mutating anything so a
	// truncated datagram cannot half-apply. The apply pass below walks the
	// same already-validated region without building a temporary RelMsg slice.
	if !proto.EachRel(d, h, func(uint32, []byte) bool { return true }) {
		return nil, false
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, false
	}

	// Per-player inbound rate limit. Excess is dropped, never blocked on.
	if now.Sub(s.rateStart) >= time.Second {
		s.rateStart = now
		s.rateBytes = 0
		s.rateDgrams = 0
	}
	s.rateBytes += len(d)
	s.rateDgrams++
	s.lastRecv = now
	if s.rateBytes > rateBytesPerSec || s.rateDgrams > rateDgramsPerSec {
		return nil, false
	}

	s.applyAck(h.Ack)
	released = dst[:0]

	if !proto.EachRel(d, h, func(seq uint32, body []byte) bool {
		switch {
		case seq == 0:
			// Sequence numbers start at 1; ignore reserved zero.
		case seq < s.inNext:
			// Already delivered: a late ack caused the peer to resend.
		case seq == s.inNext:
			released = append(released, body)
			s.inNext++
			for {
				buf, exists := s.inBuf[s.inNext]
				if !exists {
					break
				}
				delete(s.inBuf, s.inNext)
				s.inBufBytes -= len(buf)
				released = append(released, buf)
				s.inNext++
			}
		default:
			if _, exists := s.inBuf[seq]; exists {
				break
			}
			if s.inBufBytes+len(body) > maxInboundBuffer {
				break
			}
			owned := append([]byte(nil), body...)
			s.inBuf[seq] = owned
			s.inBufBytes += len(owned)
		}
		return true
	}) {
		return nil, false
	}

	// Any valid DATA advances the ack (the next expected sequence), so always
	// schedule a reply. The scheduler coalesces it with other traffic.
	s.needAck = true
	return released, true
}

// applyAck removes every reliable message below ack. Caller holds mu.
func (s *session) applyAck(ack uint32) {
	if ack == 0 || ack > s.nextSeq {
		return
	}
	q := &s.inflight
	if q.len() == 0 || ack <= q.base {
		return
	}
	count := int(ack - q.base)
	if count > q.len() {
		count = q.len()
	}
	bytes, popped := q.popPrefix(count)
	s.backlog -= bytes
	if s.backlog < 0 {
		s.backlog = 0
	}
	if !s.relArenaDirty {
		s.relArenaHead += bytes
	}
	if q.len() == 0 && len(s.pendingRel) == 0 {
		s.resetRelArenaLocked()
	}
	if popped > 0 {
		s.obs.Add(obs.CounterReliableAcks, uint64(popped))
	}
}

// hasDueLocked reports whether flushStandalone has work that cannot wait for
// the next tick snapshot. Caller holds mu.
func (s *session) hasDueLocked(now time.Time) bool {
	return len(s.pendingRel) > 0 || s.hasDueResendLocked(now)
}

// hasDueResendLocked reports whether an inflight reliable message is past the
// retransmit delay. Caller holds mu.
func (s *session) hasDueResendLocked(now time.Time) bool {
	q := &s.inflight
	for i := 0; i < q.len(); i++ {
		if now.Sub(q.at(i).sentAt) >= resendAfter {
			return true
		}
	}
	return false
}

// flushStandalone emits retransmits, queued reliable messages and a pending
// ack outside any tick snapshot. It never carries unreliable frames and names
// tick, which must be the last completed tick. Caller holds mu.
func (s *session) flushStandalone(now time.Time, tick uint32) []outbound {
	return s.flushStandaloneMode(now, tick, true)
}

// flushStandaloneMode is flushStandalone with control over the pending
// reliable queue. A pass forced through an open gather leaves that queue to
// EndTick and only retransmits messages that are already due, so freshly built
// tick frames are not stolen as extra standalone datagrams.
func (s *session) flushStandaloneMode(now time.Time, tick uint32, includePending bool) []outbound {
	if s.closed {
		return nil
	}

	var segs []segment
	cur := segment{}
	flush := func() {
		if len(cur.body) > 0 || cur.nrel > 0 {
			segs = append(segs, cur)
			cur = segment{}
		}
	}

	// Retransmit due messages in ascending sequence order directly from the
	// ordered queue, without collecting or sorting a due list.
	q := &s.inflight
	resends := 0
	for i := 0; i < q.len(); i++ {
		msg := q.at(i)
		if now.Sub(msg.sentAt) < resendAfter {
			continue
		}
		enc := encodedRelLen(msg.body)
		if enc > maxPayload {
			continue
		}
		if len(cur.body)+enc > maxPayload {
			flush()
		}
		cur.body = proto.AppendRel(cur.body, msg.seq, msg.body)
		cur.nrel++
		msg.sentAt = now
		resends++
	}
	if resends > 0 {
		s.obs.Add(obs.CounterReliableResends, uint64(resends))
	}

	// Then any newly queued reliable messages.
	if includePending {
		for len(s.pendingRel) > 0 {
			body := s.pendingRel[0]
			s.pendingRel = s.pendingRel[1:]
			enc := encodedRelLen(body)
			if enc > maxPayload {
				s.backlog -= len(body)
				s.relArenaDirty = true
				if s.inflight.len() == 0 && len(s.pendingRel) == 0 {
					s.resetRelArenaLocked()
				}
				continue
			}
			if len(cur.body)+enc > maxPayload {
				flush()
			}
			seq := s.nextSeq
			s.nextSeq++
			cur.body = proto.AppendRel(cur.body, seq, body)
			cur.nrel++
			s.inflight.append(seq, body, now)
		}
	}
	flush()

	if len(segs) == 0 && s.needAck {
		segs = append(segs, segment{})
	}
	if len(segs) == 0 {
		return nil
	}
	// Each standalone datagram is outside a snapshot, so it is not a
	// segment of a multi-part tick.
	out := make([]outbound, 0, len(segs))
	for _, seg := range segs {
		out = append(out, s.wrap(tick, 0, 1, uint16(seg.nrel), seg.body))
	}
	s.needAck = false
	return out
}

// segment is one DATA datagram body plus its reliable message count.
type segment struct {
	body []byte
	nrel int
}

// wrap encodes one DATA segment, taking its datagram buffer from the server
// pool when the session has a socket. Tests without a transport get a plain
// allocation that nobody returns, which is fine.
func (s *session) wrap(tick uint32, seg, nseg uint8, nrel uint16, payload []byte) outbound {
	var buf []byte
	var ref *dgramBuf
	if s.sock != nil && s.sock.server != nil {
		ref = s.sock.server.pool.Get().(*dgramBuf)
		buf = ref.b[:0]
	} else {
		buf = make([]byte, 0, proto.DgramMax)
	}
	return outbound{
		addr: s.addr,
		data: buildData(buf, s.id, s.inNext, tick, s.nextSeq, seg, nseg, nrel, payload),
		ref:  ref,
	}
}

// buildData encodes one DATA datagram into dst.
func buildData(dst []byte, session, ack, tick, relNext uint32, seg, nseg uint8, nrel uint16, payload []byte) []byte {
	dst = dst[:0]
	dst, at := proto.AppendDataHeader(dst, session, ack, tick, relNext, seg, nseg)
	dst = append(dst, payload...)
	proto.SetNRel(dst, at, nrel)
	return dst
}

// encodedRelLen reports the wire size of one reliable message body.
func encodedRelLen(body []byte) int {
	return proto.RelHdr + len(body)
}

// splitReliableFrames splits a run of encoded frames into reliable message
// bodies no larger than proto.RelMax, never splitting a frame. A trailing
// truncated frame and any oversized single frame are dropped.
func splitReliableFrames(frames []byte) [][]byte {
	var out [][]byte
	var cur []byte
	for p := 0; p+2 <= len(frames); {
		n := int(binary.LittleEndian.Uint16(frames[p:]))
		if n == 0 {
			break
		}
		end := p + 2 + n
		if end > len(frames) {
			break
		}
		frame := frames[p:end]
		p = end
		if len(frame) > proto.RelMax {
			continue
		}
		if len(cur) > 0 && len(cur)+len(frame) > proto.RelMax {
			out = append(out, cur)
			cur = nil
		}
		cur = append(cur, frame...)
	}
	if len(cur) > 0 {
		out = append(out, cur)
	}
	return out
}

// splitFrameRun splits a run of encoded frames into chunks no larger than max,
// splitting only at frame boundaries. A single frame larger than max is emitted
// alone so it is never truncated. Chunks alias frames, so callers must copy
// them before the input is reused.
func splitFrameRun(frames []byte, max int) [][]byte {
	return splitFrameRunAppend(nil, frames, max)
}

// splitFrameRunAppend is splitFrameRun with a reusable destination slice.
func splitFrameRunAppend(dst [][]byte, frames []byte, max int) [][]byte {
	start, end := 0, 0
	for p := 0; p+2 <= len(frames); {
		n := int(binary.LittleEndian.Uint16(frames[p:]))
		if n == 0 {
			break
		}
		e := p + 2 + n
		if e > len(frames) {
			break
		}
		if end > start && e-start > max {
			dst = append(dst, frames[start:end])
			start = end
		}
		p = e
		end = e
	}
	if end > start {
		dst = append(dst, frames[start:end])
	}
	return dst
}
