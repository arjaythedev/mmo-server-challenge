package net

import (
	"encoding/binary"
	"net"
	"sort"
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
	// maxPendingUnrel caps one tick's queued unreliable frames.
	maxPendingUnrel = 256 * 1024
	// maxTickBodies bounds per-session segment scratch kept between ticks. A
	// normal tick emits one datagram; two cover a dense AOI. Extra segments are
	// allocated for that tick only.
	maxTickBodies = 2
	// maxRetainUnrel caps the unreliable frame buffer kept between ticks.
	maxRetainUnrel = 64 * 1024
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

// session is one connected client. All mutable fields are guarded by mu, with
// the exception of the immutable identity fields set at construction.
type session struct {
	id      uint32
	addr    *net.UDPAddr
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
	inflight   map[uint32]*relMessage
	backlog    int

	// Unreliable frames waiting for the current tick to close.
	pendingUnrel []byte

	// Scratch reused by flushTick. A session is flushed by at most one worker
	// per tick, so mu already covers it.
	tickSegs   []segment
	tickBodies [][]byte
	tickChunks [][]byte
	tickOut    []outbound

	// Rolling one-second inbound limiter.
	rateStart  time.Time
	rateBytes  int
	rateDgrams int
}

func newSession(id uint32, addr *net.UDPAddr, sock *socket, nonce uint64, now time.Time) *session {
	return &session{
		id:        id,
		addr:      addr,
		addrKey:   addr.String(),
		sock:      sock,
		slot:      -1,
		nonce:     nonce,
		lastRecv:  now,
		inNext:    1,
		inBuf:     make(map[uint32][]byte),
		nextSeq:   1,
		inflight:  make(map[uint32]*relMessage),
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

// markClosed flips the closed flag exactly once.
func (s *session) markClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false
	}
	s.closed = true
	return true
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
		s.pendingRel = append(s.pendingRel, body)
		s.backlog += len(body)
	}
	return false
}

// queueUnreliable appends frames for the tick currently being assembled.
func (s *session) queueUnreliable(frames []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || len(frames) == 0 {
		return
	}
	if len(s.pendingUnrel)+len(frames) > maxPendingUnrel {
		return
	}
	s.pendingUnrel = append(s.pendingUnrel, frames...)
}

// receive updates the session from one valid DATA datagram and returns the
// reliable bodies that became deliverable, in sequence order. Caller does not
// hold mu. A truncated datagram is rejected without applying its ack.
func (s *session) receive(d []byte, now time.Time) (released [][]byte, ok bool) {
	h, hok := proto.ParseDataHeader(d)
	if !hok {
		return nil, false
	}

	// Parse the whole reliable region before mutating anything so a truncated
	// datagram cannot half-apply.
	rels := make([]proto.RelMsg, 0, h.NRel)
	if !proto.EachRel(d, h, func(seq uint32, body []byte) bool {
		rels = append(rels, proto.RelMsg{Seq: seq, Body: body})
		return true
	}) {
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

	for _, rm := range rels {
		switch {
		case rm.Seq == 0:
			// Sequence numbers start at 1; ignore reserved zero.
		case rm.Seq < s.inNext:
			// Already delivered: a late ack caused the peer to resend.
		case rm.Seq == s.inNext:
			released = append(released, rm.Body)
			s.inNext++
			for {
				body, exists := s.inBuf[s.inNext]
				if !exists {
					break
				}
				delete(s.inBuf, s.inNext)
				s.inBufBytes -= len(body)
				released = append(released, body)
				s.inNext++
			}
		default:
			if _, exists := s.inBuf[rm.Seq]; exists {
				break
			}
			if s.inBufBytes+len(rm.Body) > maxInboundBuffer {
				break
			}
			body := append([]byte(nil), rm.Body...)
			s.inBuf[rm.Seq] = body
			s.inBufBytes += len(body)
		}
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
	for seq, msg := range s.inflight {
		if seq >= ack {
			continue
		}
		delete(s.inflight, seq)
		s.backlog -= len(msg.body)
		s.obs.Add(obs.CounterReliableAcks, 1)
	}
	if s.backlog < 0 {
		s.backlog = 0
	}
}

// flushTick packs the pending reliable messages and the tick's unreliable
// frames into DATA segments for tick. Caller holds mu. It consumes the pending
// queues and clears needAck because the header carries the ack.
func (s *session) flushTick(tick uint32, now time.Time) []outbound {
	if s.closed {
		return nil
	}
	segs := s.tickSegs[:0]
	cur := segment{body: s.tickBody(0)}
	flush := func() {
		if len(cur.body) > 0 || cur.nrel > 0 {
			segs = append(segs, cur)
			cur = segment{body: s.tickBody(len(segs))}
		}
	}

	// Reliable messages first: this tick's frames must precede STATE and
	// TICK_END.
	for len(s.pendingRel) > 0 {
		body := s.pendingRel[0]
		s.pendingRel = s.pendingRel[1:]
		enc := encodedRelLen(body)
		if enc > maxPayload {
			// A single reliable frame run that cannot fit is a protocol
			// mistake; drop it rather than emit an oversized datagram.
			s.backlog -= len(body)
			continue
		}
		if len(cur.body)+enc > maxPayload {
			flush()
		}
		seq := s.nextSeq
		s.nextSeq++
		cur.body = proto.AppendRel(cur.body, seq, body)
		cur.nrel++
		s.inflight[seq] = &relMessage{seq: seq, body: body, sentAt: now}
	}

	// Then the unreliable frame run, split at frame boundaries. The chunks are
	// subslices of pendingUnrel, so the pack below copies them once into the
	// datagram instead of building a second temporary buffer.
	chunks := splitFrameRunAppend(s.tickChunks[:0], s.pendingUnrel, maxPayload)
	for _, chunk := range chunks {
		if len(chunk) == 0 {
			continue
		}
		if len(cur.body)+len(chunk) > maxPayload {
			flush()
		}
		cur.body = append(cur.body, chunk...)
	}
	flush()
	s.tickChunks = chunks[:0]
	if cap(s.pendingUnrel) > maxRetainUnrel {
		// Drop both the oversized buffer and the chunk headers that alias it,
		// so the cap actually bounds retained memory.
		s.pendingUnrel = nil
		s.tickChunks = nil
	} else {
		s.pendingUnrel = s.pendingUnrel[:0]
	}

	if len(segs) == 0 {
		if !s.needAck {
			s.tickSegs = segs[:0]
			return nil
		}
		segs = append(segs, segment{})
	}
	if len(segs) > 255 {
		segs = segs[:255]
	}
	s.needAck = false
	s.tickSegs = segs[:0]
	return s.pack(tick, segs)
}

// hasDueLocked reports whether flushStandalone has work that cannot wait for
// the next tick snapshot. Caller holds mu.
func (s *session) hasDueLocked(now time.Time) bool {
	return len(s.pendingRel) > 0 || s.hasDueResendLocked(now)
}

// hasDueResendLocked reports whether an inflight reliable message is past the
// retransmit delay. Caller holds mu.
func (s *session) hasDueResendLocked(now time.Time) bool {
	for _, msg := range s.inflight {
		if now.Sub(msg.sentAt) >= resendAfter {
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

	// Retransmit due messages in sequence order.
	var due []uint32
	for seq, msg := range s.inflight {
		if now.Sub(msg.sentAt) >= resendAfter {
			due = append(due, seq)
		}
	}
	sort.Slice(due, func(i, j int) bool { return due[i] < due[j] })
	for _, seq := range due {
		msg := s.inflight[seq]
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
		s.obs.Add(obs.CounterReliableResends, 1)
	}

	// Then any newly queued reliable messages.
	if includePending {
		for len(s.pendingRel) > 0 {
			body := s.pendingRel[0]
			s.pendingRel = s.pendingRel[1:]
			enc := encodedRelLen(body)
			if enc > maxPayload {
				s.backlog -= len(body)
				continue
			}
			if len(cur.body)+enc > maxPayload {
				flush()
			}
			seq := s.nextSeq
			s.nextSeq++
			cur.body = proto.AppendRel(cur.body, seq, body)
			cur.nrel++
			s.inflight[seq] = &relMessage{seq: seq, body: body, sentAt: now}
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

// pack turns segment bodies into complete DATA datagrams for one tick.
func (s *session) pack(tick uint32, segs []segment) []outbound {
	nseg := uint8(len(segs))
	out := s.tickOut[:0]
	for i, seg := range segs {
		out = append(out, s.wrap(tick, uint8(i), nseg, uint16(seg.nrel), seg.body))
	}
	s.tickOut = out[:0]
	return out
}

// tickBody returns a reusable segment body. Bodies beyond maxTickBodies are
// allocated for this tick only, so pathological segmentation cannot pin
// unbounded memory per session.
func (s *session) tickBody(i int) []byte {
	if i < len(s.tickBodies) {
		return s.tickBodies[i][:0]
	}
	if i < maxTickBodies {
		b := make([]byte, 0, maxPayload)
		s.tickBodies = append(s.tickBodies, b)
		return b
	}
	return make([]byte, 0, maxPayload)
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
