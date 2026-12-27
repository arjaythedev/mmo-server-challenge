package net

import (
	"encoding/binary"
	"time"

	"xenofauna/internal/obs"
	"xenofauna/internal/proto"
)

// frameChunk is one pooled DATA buffer holding a run of complete unreliable
// frames at frame boundaries. fill counts payload bytes written at
// proto.DataHdr; the DATA header itself is filled when the tick finalizes.
type frameChunk struct {
	ref        *dgramBuf
	fill       int
	hasState   bool
	hasTickEnd bool
}

// FrameRun builds one tick's unreliable frame run as pooled DATA chunks. It is
// owned by one engine send worker at a time. The engine reserves each frame
// with BeginFrame, writes it directly at proto.DataHdr, and commits it with
// CommitFrame; SendTickFrames consumes all chunks and returns adopted buffers
// through the normal outbound lifecycle.
type FrameRun struct {
	srv *Server

	chunks []frameChunk

	active    bool
	activeIdx int
	activeOff int
	activeLen int
}

// NewFrameRun returns an empty FrameRun bound to s.
func (s *Server) NewFrameRun() *FrameRun {
	return &FrameRun{srv: s}
}

// getBuf acquires one pooled DATA buffer, falling back to a fresh capped
// allocation on test servers without a configured pool constructor.
func (s *Server) getBuf() *dgramBuf {
	if s != nil {
		if v := s.pool.Get(); v != nil {
			return v.(*dgramBuf)
		}
	}
	return &dgramBuf{b: make([]byte, 0, proto.DgramMax)}
}

// putFrameBuf returns a chunk buffer to the server pool or its test hook.
func (s *Server) putFrameBuf(ref *dgramBuf) {
	if ref == nil || s == nil {
		return
	}
	s.putBuf(ref, ref.b[:0])
}

// discardFrameRun detaches and releases every chunk still owned by run.
func (s *Server) discardFrameRun(run *FrameRun) {
	if run == nil {
		return
	}
	chunks := run.take()
	for i := range chunks {
		ref := chunks[i].ref
		chunks[i] = frameChunk{}
		s.putFrameBuf(ref)
	}
}

// Reset discards an unfinished or unconsumed run and releases every remaining
// chunk buffer back to the server pool.
func (r *FrameRun) Reset() {
	if r == nil {
		return
	}
	chunks := r.take()
	for i := range chunks {
		ref := chunks[i].ref
		chunks[i] = frameChunk{}
		r.srv.putFrameBuf(ref)
	}
}

// take detaches the chunk list, leaving its backing array reusable, and clears
// the active frame reservation.
func (r *FrameRun) take() []frameChunk {
	chunks := r.chunks
	r.chunks = r.chunks[:0]
	r.active = false
	r.activeIdx = 0
	r.activeOff = 0
	r.activeLen = 0
	return chunks
}

// BeginFrame reserves maxLen payload bytes for one complete frame in the
// current chunk, starting a new chunk when the frame would cross maxPayload.
// The returned slice aliases the chunk payload at proto.DataHdr and has length
// maxLen; the caller writes the complete frame (including its 2-byte length
// prefix) and then calls CommitFrame or CancelFrame. It returns nil when a
// reservation is already active or maxLen is invalid.
func (r *FrameRun) BeginFrame(maxLen int) []byte {
	if r == nil || r.active || maxLen < 1 || maxLen > maxPayload {
		return nil
	}
	var idx int
	if n := len(r.chunks); n > 0 && r.chunks[n-1].fill+maxLen <= maxPayload {
		idx = n - 1
	} else {
		r.chunks = append(r.chunks, frameChunk{ref: r.srv.getBuf()})
		idx = len(r.chunks) - 1
	}
	ch := &r.chunks[idx]
	off := proto.DataHdr + ch.fill
	need := off + maxLen
	if cap(ch.ref.b) < need {
		nb := make([]byte, need, proto.DgramMax)
		copy(nb, ch.ref.b)
		ch.ref.b = nb
	} else if len(ch.ref.b) < need {
		ch.ref.b = ch.ref.b[:need]
	}
	r.active = true
	r.activeIdx = idx
	r.activeOff = off
	r.activeLen = maxLen
	return ch.ref.b[off:need]
}

// CommitFrame commits the first n bytes of the active frame reservation,
// advancing the chunk fill and recording whether the frame is STATE or
// TICK_END. Invalid calls are ignored.
func (r *FrameRun) CommitFrame(n int) {
	if r == nil || !r.active || n <= 0 || n > r.activeLen ||
		r.activeIdx < 0 || r.activeIdx >= len(r.chunks) {
		return
	}
	ch := &r.chunks[r.activeIdx]
	if n >= 3 && r.activeOff+2 < len(ch.ref.b) {
		switch ch.ref.b[r.activeOff+2] {
		case proto.SState:
			ch.hasState = true
		case proto.STickEnd:
			ch.hasTickEnd = true
		}
	}
	ch.fill += n
	if end := proto.DataHdr + ch.fill; len(ch.ref.b) > end {
		ch.ref.b = ch.ref.b[:end]
	}
	r.active = false
	r.activeIdx = 0
	r.activeOff = 0
	r.activeLen = 0
}

// CancelFrame discards the active reservation without advancing the chunk.
// An empty last chunk is kept for reuse.
func (r *FrameRun) CancelFrame() {
	if r == nil || !r.active {
		return
	}
	if r.activeIdx >= 0 && r.activeIdx < len(r.chunks) {
		ch := &r.chunks[r.activeIdx]
		if end := proto.DataHdr + ch.fill; len(ch.ref.b) > end {
			ch.ref.b = ch.ref.b[:end]
		}
	}
	r.active = false
	r.activeIdx = 0
	r.activeOff = 0
	r.activeLen = 0
}

// EachChunk visits every non-empty committed chunk in order without consuming
// the run. payload aliases the pooled buffer at proto.DataHdr and must not be
// retained after yield returns. It is intended for tests and diagnostics.
func (r *FrameRun) EachChunk(yield func(payload []byte, hasState, hasTickEnd bool) bool) {
	if r == nil {
		return
	}
	for i := range r.chunks {
		ch := &r.chunks[i]
		if ch.ref == nil || ch.fill <= 0 {
			continue
		}
		end := proto.DataHdr + ch.fill
		if end > len(ch.ref.b) {
			continue
		}
		if !yield(ch.ref.b[proto.DataHdr:end], ch.hasState, ch.hasTickEnd) {
			return
		}
	}
}

// AppendFrame copies one complete encoded frame into the run. A frame larger
// than maxPayload is dropped without starting a chunk. It returns false for an
// oversized, malformed, or already-active reservation.
func (r *FrameRun) AppendFrame(frame []byte) bool {
	if r == nil || r.active || len(frame) < 3 || len(frame) > maxPayload {
		return false
	}
	n := int(binary.LittleEndian.Uint16(frame))
	if n == 0 || n+2 != len(frame) {
		return false
	}
	dst := r.BeginFrame(len(frame))
	if dst == nil {
		return false
	}
	copy(dst, frame)
	r.CommitFrame(len(frame))
	return true
}

// SendTickFrames is SendTick with the tick's unreliable frames supplied
// pre-chunked by a FrameRun. It has the same staging, telemetry and close
// behavior as SendTick, and always consumes or releases every chunk buffer.
func (s *Server) SendTickFrames(h *Session, reliable []byte, run *FrameRun) {
	if run == nil {
		s.SendTick(h, reliable, nil)
		return
	}
	if h == nil || h.sess == nil {
		s.discardFrameRun(run)
		return
	}
	sess := h.sess
	if !s.batching.Load() {
		s.discardFrameRun(run)
		if len(reliable) > 0 {
			s.sendReliable(sess, reliable)
		}
		return
	}
	tick := s.batchTick.Load()
	now := s.now()
	overflow, bodies := s.stageTickFrames(sess, reliable, run, tick, now)
	if bodies > 0 || overflow {
		s.obs.Add(obs.CounterReliableFrames, 1)
		s.obs.Add(obs.CounterReliablePayloadBytes, uint64(len(reliable)))
	}
	if overflow {
		s.closeSession(sess, true)
	}
}

// stageTickFrames mirrors stageTick's reliable staging and then consumes the
// pre-chunked unreliable frames from run in order, adopting chunk buffers
// directly when they start a segment and copying them when they fit after a
// reliable prefix. The DATA header and segment numbering are finalized exactly
// as in stageTick.
func (s *Server) stageTickFrames(sess *session, reliable []byte, run *FrameRun, tick uint32, now time.Time) (overflow bool, relBodies int) {
	sess.mu.Lock()
	if sess.closed {
		sess.mu.Unlock()
		s.discardFrameRun(run)
		return false, 0
	}
	out := sess.staged[:0]
	var cur outbound
	curActive := false

	// Reliable messages queued before this tick keep their sequence order
	// ahead of the tick's reliable run.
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
	bodyStart, bodyLen := -1, 0
	finalize := func() bool {
		if sess.backlog+bodyLen > maxBacklog {
			if curActive {
				s.release(cur)
				cur = outbound{}
				curActive = false
			}
			for i := range out {
				s.release(out[i])
			}
			clear(out)
			sess.staged = out[:0]
			sess.relArena = sess.relArena[:bodyStart]
			s.discardFrameRun(run)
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

	// Append the pre-chunked unreliable frames after the reliable prefix.
	chunks := run.take()
	for i := range chunks {
		ch := &chunks[i]
		ref := ch.ref
		fill := ch.fill
		hasState := ch.hasState
		hasTickEnd := ch.hasTickEnd
		*ch = frameChunk{}
		if ref == nil || fill <= 0 {
			s.putFrameBuf(ref)
			continue
		}
		payload := ref.b[proto.DataHdr : proto.DataHdr+fill]
		if curActive && len(cur.data)-proto.DataHdr+fill <= maxPayload {
			cur.data = append(cur.data, payload...)
			if hasState {
				cur.hasState = true
			}
			if hasTickEnd {
				cur.hasTickEnd = true
			}
			s.putFrameBuf(ref)
			continue
		}
		if curActive {
			out = append(out, cur)
			cur = outbound{}
			curActive = false
		}
		data := ref.b[:proto.DataHdr+fill]
		data[proto.DataHdr-2], data[proto.DataHdr-1] = 0, 0
		out = append(out, outbound{
			addr:       sess.addr,
			data:       data,
			ref:        ref,
			tick:       tick,
			hasState:   hasState,
			hasTickEnd: hasTickEnd,
		})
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
