package main

// Starfall Prospectors: the game loop.
//
// Every 50 ms: advance the meteor shower (core hotspot), drain client
// messages, move everyone exactly (core movement with terrain), rebuild the
// spatial grid, then fan out in parallel: each worker builds and sends the
// updates for its slice of players.

import (
	"encoding/binary"
	"math"
	"runtime"
	"sort"
	"sync"
	"time"
)

// opcodes
const (
	opHello = 0x01
	opMove  = 0x02
	opUse   = 0x03
	opLayer = 0x04

	sWelcome = 0x81
	sState   = 0x82
	sLeave   = 0x83
	sInfo    = 0x84
	sResult  = 0x85
	sHotspot = 0x86
	sTickEnd = 0x87
	sReject  = 0x88

	// Starfall extensions (0xA0-0xFF)
	opChat   = 0xA0 // c->s: str text | s->c: u32 fromId, str text
	sFeed    = 0xA1 // s->c: u8 outcome, u32 id, str name (legendary/mythic finds, global)
	sBoard   = 0xA2 // s->c: u32 online, u8 n, n x (u32 id, str name, u64 balance)
	sYouInfo = 0xA3 // s->c: u32 spawnSeed (reserved; unused by the client today)

	rejTooSoon = 15
	rejLayer   = 16
	rejBad     = 1
	rejRate    = 12

	flagHover  = 1
	flagMining = 2

	chatCooldown  = 40
	boardEvery    = 100
	gridCell      = 160.0
	gridN         = 63 // ceil(10000 / 160)
	maxRelPerTick = 48
)

type Player struct {
	id      uint32
	s       *Session
	name    string
	x, y    float32
	dx, dy  float32
	layer   uint8
	moveSeq uint32
	lastUse int64
	balance uint64
	chatOK  uint32
	known   map[uint32]uint32 // id -> last tick it was in view
	events  []byte            // reliable frames queued this tick
}

type chatMsg struct {
	x, y  float32
	frame []byte
}

type Game struct {
	net   *Net
	m     *Map
	hot   *HotspotPath
	tick  uint32
	rng   SplitMix64
	slots []*Player
	free  []int

	// spatial grid (rebuilt every tick)
	cellStart []int32
	cellItems []int32

	bcast     []byte // reliable frames for everyone this tick
	lastBoard []byte
	chats     []chatMsg
	feedThis  bool

	workers []*worker
	evs     []Event
}

type worker struct {
	recs []byte
	out  []byte
	segs []int
}

func NewGame(n *Net, m *Map, seed uint64) *Game {
	g := &Game{
		net:       n,
		m:         m,
		hot:       NewHotspot(seed),
		rng:       SplitMix64{uint64(time.Now().UnixNano()) ^ 0x5DEECE66D},
		cellStart: make([]int32, gridN*gridN+1),
	}
	w := runtime.GOMAXPROCS(0)
	for i := 0; i < w; i++ {
		g.workers = append(g.workers, &worker{})
	}
	return g
}

func (g *Game) Run() {
	start := time.Now()
	lastLog := start
	var busy time.Duration
	for {
		deadline := start.Add(time.Duration(g.tick) * TickMs * time.Millisecond)
		if d := time.Until(deadline); d > 0 {
			time.Sleep(d)
		}
		t0 := time.Now()
		g.step()
		busy += time.Since(t0)
		g.tick++
		if time.Since(lastLog) >= 10*time.Second {
			online := 0
			for _, p := range g.slots {
				if p != nil {
					online++
				}
			}
			logf("tick %d: %d players, avg tick work %.2f ms", g.tick, online, float64(busy.Microseconds())/1000/float64(10*TickHz))
			busy = 0
			lastLog = time.Now()
		}
	}
}

// ---------------------------------------------------------------- frames

func fBegin(b []byte, op byte) ([]byte, int) {
	at := len(b)
	b = append(b, 0, 0, op)
	return b, at
}

func fEnd(b []byte, at int) []byte {
	binary.LittleEndian.PutUint16(b[at:], uint16(len(b)-at-2))
	return b
}

func u16(b []byte, v uint16) []byte { return binary.LittleEndian.AppendUint16(b, v) }
func u32(b []byte, v uint32) []byte { return binary.LittleEndian.AppendUint32(b, v) }
func u64(b []byte, v uint64) []byte { return binary.LittleEndian.AppendUint64(b, v) }
func f32(b []byte, v float32) []byte {
	return binary.LittleEndian.AppendUint32(b, math.Float32bits(v))
}
func str(b []byte, s string) []byte {
	if len(s) > 255 {
		s = s[:255]
	}
	b = append(b, byte(len(s)))
	return append(b, s...)
}

func f32le(b []byte) float32 { return math.Float32frombits(binary.LittleEndian.Uint32(b)) }
func isBad(v float32) bool {
	return math.IsNaN(float64(v)) || math.IsInf(float64(v), 0)
}

func hotspotFrame(b []byte, tick uint32, h *HotspotPath) []byte {
	b, at := fBegin(b, sHotspot)
	b = u32(b, tick)
	b = f32(b, float32(h.x))
	b = f32(b, float32(h.y))
	b = f32(b, HotRadius)
	return fEnd(b, at)
}

func reject(p *Player, op, reason byte) {
	b, at := fBegin(p.events, sReject)
	b = append(b, op, reason)
	p.events = fEnd(b, at)
}

// ---------------------------------------------------------------- tick

func (g *Game) step() {
	t := g.tick
	g.bcast = g.bcast[:0]
	g.chats = g.chats[:0]
	g.feedThis = false

	// 1. the meteor shower moves every 60 s (before inputs, so a player joining
	//    on the boundary tick is told the new position)
	if t > 0 && t%HotEvery == 0 {
		g.hot.Advance()
		g.bcast = hotspotFrame(g.bcast, t, g.hot)
	}

	// 2. inputs
	g.evs = g.net.Drain(g.evs[:0])
	for i := range g.evs {
		e := &g.evs[i]
		switch e.Kind {
		case EvClose:
			if e.S.slot >= 0 {
				g.remove(int(e.S.slot))
				e.S.slot = -1
			}
		case EvMsg:
			if e.M.Op == opHello {
				if e.S.slot < 0 && !e.S.dead.Load() {
					g.add(e.S, e.M.Text)
				}
				continue
			}
			if e.S.slot < 0 {
				continue
			}
			g.handle(g.slots[e.S.slot], &e.M)
		}
		e.S = nil
	}

	// 3. movement (exact core rule)
	for _, p := range g.slots {
		if p == nil || (p.dx == 0 && p.dy == 0) {
			continue
		}
		p.x, p.y = stepTerrain(g.m, p.x, p.y, p.dx, p.dy, p.layer)
	}

	// 4. spatial grid
	g.rebuildGrid()

	// 5. leaderboard every 5 s
	if t%boardEvery == 0 {
		g.board()
	}

	// 6. fan-out
	n := len(g.slots)
	if n == 0 {
		return
	}
	nw := len(g.workers)
	chunk := (n + nw - 1) / nw
	var wg sync.WaitGroup
	for w := 0; w < nw; w++ {
		lo, hi := w*chunk, (w+1)*chunk
		if hi > n {
			hi = n
		}
		if lo >= hi {
			break
		}
		wg.Add(1)
		go func(wk *worker, lo, hi int) {
			defer wg.Done()
			for i := lo; i < hi; i++ {
				if p := g.slots[i]; p != nil {
					g.fanout(wk, p, t)
				}
			}
		}(g.workers[w], lo, hi)
	}
	wg.Wait()
}

func (g *Game) add(s *Session, raw string) {
	name := cleanName(raw)
	slot := -1
	if k := len(g.free); k > 0 {
		slot = g.free[k-1]
		g.free = g.free[:k-1]
	} else {
		g.slots = append(g.slots, nil)
		slot = len(g.slots) - 1
	}
	if name == "" {
		name = "Prospector" + itoa(int(s.id%1000))
	}
	// spawn anywhere on open ground (spreads the crowd; every spawn cell allows layer 0)
	var x, y float32
	for {
		c := int(g.rng.Next() % (Grid * Grid))
		if g.m.allowed(c, 0) {
			x = float32(c%Grid)*Cell + 2 + float32(g.rng.F64()*21)
			y = float32(c/Grid)*Cell + 2 + float32(g.rng.F64()*21)
			break
		}
	}
	p := &Player{id: s.id, s: s, name: name, x: x, y: y, lastUse: -1 << 40, known: map[uint32]uint32{}}
	g.slots[slot] = p
	s.slot = int32(slot)
	b, at := fBegin(p.events, sWelcome)
	b = u32(b, p.id)
	b = u32(b, g.tick)
	b = f32(b, x)
	b = f32(b, y)
	b = str(b, name)
	b = fEnd(b, at)
	b = hotspotFrame(b, g.tick, g.hot)
	p.events = b
	if g.tick%boardEvery != 0 {
		// a newcomer gets the leaderboard right away; everyone else every 5 s
		p.events = append(p.events, g.lastBoard...)
	}
}

func (g *Game) remove(slot int) {
	g.slots[slot] = nil
	g.free = append(g.free, slot)
}

func cleanName(s string) string {
	b := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == ' ' || c == '_' || c == '-' || c == '.' {
			b = append(b, c)
		}
	}
	if len(b) > 16 {
		return ""
	}
	return string(b)
}

func (g *Game) handle(p *Player, m *Msg) {
	switch m.Op {
	case opMove:
		p.dx, p.dy = unitDir(m.DX, m.DY)
		p.moveSeq = m.Seq
	case opUse:
		t := int64(g.tick)
		if t-p.lastUse < UseCooldown {
			reject(p, opUse, rejTooSoon)
			return
		}
		p.lastUse = t
		i := roll(g.rng.F64())
		p.balance += Outcomes[i].Reward
		b, at := fBegin(p.events, sResult)
		b = u32(b, m.Seq)
		b = u16(b, uint16(i))
		b = u64(b, p.balance)
		p.events = fEnd(b, at)
		if i >= 4 && !g.feedThis {
			// a legendary or mythic find goes out to everyone (at most one a tick)
			g.feedThis = true
			b, at := fBegin(g.bcast, sFeed)
			b = append(b, byte(i))
			b = u32(b, p.id)
			b = str(b, p.name)
			g.bcast = fEnd(b, at)
		}
	case opLayer:
		if m.Layer >= MaxLayers || !g.m.allowedAt(p.x, p.y, m.Layer) {
			reject(p, opLayer, rejLayer)
			return
		}
		p.layer = m.Layer
	case opChat:
		if g.tick < p.chatOK {
			reject(p, opChat, rejRate)
			return
		}
		text := make([]byte, 0, len(m.Text))
		for i := 0; i < len(m.Text); i++ {
			if m.Text[i] >= 0x20 && m.Text[i] != 0x7f {
				text = append(text, m.Text[i])
			}
		}
		if len(text) == 0 || len(text) > 120 {
			reject(p, opChat, rejBad)
			return
		}
		p.chatOK = g.tick + chatCooldown
		var b []byte
		b, at := fBegin(b, opChat)
		b = u32(b, p.id)
		b = str(b, string(text))
		g.chats = append(g.chats, chatMsg{x: p.x, y: p.y, frame: fEnd(b, at)})
	}
}

// ---------------------------------------------------------------- leaderboard

func (g *Game) board() {
	top := make([]*Player, 0, 6)
	online := 0
	for _, p := range g.slots {
		if p == nil {
			continue
		}
		online++
		if len(top) < 5 || p.balance > top[len(top)-1].balance {
			top = append(top, p)
			sort.SliceStable(top, func(i, j int) bool { return top[i].balance > top[j].balance })
			if len(top) > 5 {
				top = top[:5]
			}
		}
	}
	var b []byte
	b, at := fBegin(b, sBoard)
	b = u32(b, uint32(online))
	b = append(b, byte(len(top)))
	for _, p := range top {
		b = u32(b, p.id)
		b = str(b, p.name)
		b = u64(b, p.balance)
	}
	b = fEnd(b, at)
	g.lastBoard = b
	g.bcast = append(g.bcast, b...)
}

// ---------------------------------------------------------------- grid

func gridOf(x, y float32) (int, int) {
	cx := int(x / gridCell)
	cy := int(y / gridCell)
	if cx >= gridN {
		cx = gridN - 1
	}
	if cy >= gridN {
		cy = gridN - 1
	}
	return cx, cy
}

func (g *Game) rebuildGrid() {
	cs := g.cellStart
	for i := range cs {
		cs[i] = 0
	}
	for _, p := range g.slots {
		if p == nil {
			continue
		}
		cx, cy := gridOf(p.x, p.y)
		cs[cy*gridN+cx+1]++
	}
	for i := 1; i < len(cs); i++ {
		cs[i] += cs[i-1]
	}
	total := int(cs[len(cs)-1])
	if cap(g.cellItems) < total {
		g.cellItems = make([]int32, total, total*2)
	}
	g.cellItems = g.cellItems[:total]
	fill := make([]int32, gridN*gridN)
	for i, p := range g.slots {
		if p == nil {
			continue
		}
		cx, cy := gridOf(p.x, p.y)
		c := cy*gridN + cx
		g.cellItems[int(cs[c])+int(fill[c])] = int32(i)
		fill[c]++
	}
}

// ---------------------------------------------------------------- fan-out

func (g *Game) fanout(wk *worker, p *Player, t uint32) {
	s := p.s
	if s.dead.Load() {
		p.events = p.events[:0]
		return
	}
	ev := p.events
	ev = append(ev, g.bcast...)
	for i := range g.chats {
		c := &g.chats[i]
		ddx, ddy := c.x-p.x, c.y-p.y
		if ddx*ddx+ddy*ddy <= AOI*AOI {
			ev = append(ev, c.frame...)
		}
	}

	// visibility: everyone within 150 (kept until 155); near ones every tick,
	// far ones every 4th tick staggered by id; new ones right away (INFO first)
	recs := wk.recs[:0]
	cx, cy := gridOf(p.x, p.y)
	var leaveIDs []uint32
	for gy := cy - 1; gy <= cy+1; gy++ {
		if gy < 0 || gy >= gridN {
			continue
		}
		for gx := cx - 1; gx <= cx+1; gx++ {
			if gx < 0 || gx >= gridN {
				continue
			}
			c := gy*gridN + gx
			for _, si := range g.cellItems[g.cellStart[c]:g.cellStart[c+1]] {
				q := g.slots[si]
				if q == p {
					continue
				}
				ddx, ddy := q.x-p.x, q.y-p.y
				d2 := float32(ddx*ddx) + float32(ddy*ddy)
				if d2 > AOIKeep*AOIKeep {
					continue
				}
				_, known := p.known[q.id]
				if !known && d2 > AOI*AOI {
					continue
				}
				send := !known || d2 <= Near*Near || (t+q.id)%FarEvery == 0
				if !known {
					b, at := fBegin(ev, sInfo)
					b = u32(b, q.id)
					b = str(b, q.name)
					ev = fEnd(b, at)
				}
				p.known[q.id] = t
				if send {
					recs = u32(recs, q.id)
					recs = f32(recs, q.x)
					recs = f32(recs, q.y)
					recs = append(recs, flagsOf(q, t))
				}
			}
		}
	}
	for id, last := range p.known {
		if last != t {
			leaveIDs = append(leaveIDs, id)
			delete(p.known, id)
		}
	}
	for len(leaveIDs) > 0 {
		k := len(leaveIDs)
		if k > 300 {
			k = 300
		}
		b, at := fBegin(ev, sLeave)
		b = u32(b, t)
		b = u16(b, uint16(k))
		for _, id := range leaveIDs[:k] {
			b = u32(b, id)
		}
		ev = fEnd(b, at)
		leaveIDs = leaveIDs[k:]
	}
	wk.recs = recs
	p.events = ev[:0]

	// reliable lane: queue this tick's frames, then pack everything due
	s.mu.Lock()
	splitFrames(ev, func(chunk []byte) {
		s.outBytes += len(chunk)
		s.out = append(s.out, relOut{seq: s.nextSeq, body: append([]byte(nil), chunk...), sent: never})
		s.nextSeq++
	})
	if s.outBytes > MaxBacklog {
		s.mu.Unlock()
		s.dead.Store(true) // stopped acking: the reader drops it
		return
	}
	pk := packer{buf: wk.out[:0], segs: wk.segs[:0], hdr: [4]uint32{s.id, s.recvNext, t, s.nextSeq}}
	pk.open()
	nrel := 0
	for i := range s.out {
		m := &s.out[i]
		if m.sent != never && t-m.sent < ResendTick {
			continue
		}
		if nrel >= maxRelPerTick {
			break
		}
		pk.rel(m.seq, m.body)
		m.sent = t
		nrel++
	}
	s.mu.Unlock()
	pk.state(t, recs)
	// TICK_END: always last (u16 len=19, op, u32 tick, u32 seq, f32 x, f32 y, u8 flags, u8 layer)
	var te [20]byte
	binary.LittleEndian.PutUint16(te[0:], 19)
	te[2] = sTickEnd
	binary.LittleEndian.PutUint32(te[3:], t)
	binary.LittleEndian.PutUint32(te[7:], p.moveSeq)
	binary.LittleEndian.PutUint32(te[11:], math.Float32bits(p.x))
	binary.LittleEndian.PutUint32(te[15:], math.Float32bits(p.y))
	te[19] = flagsOf(p, t)
	pk.unrel(append(te[:], p.layer))
	pk.finish()
	for i := range pk.segs {
		end := len(pk.buf)
		if i+1 < len(pk.segs) {
			end = pk.segs[i+1]
		}
		_, _ = s.sock.WriteToUDPAddrPort(pk.buf[pk.segs[i]:end], s.addr)
	}
	wk.out = pk.buf
	wk.segs = pk.segs
}

func flagsOf(q *Player, t uint32) byte {
	var f byte
	if q.layer == 1 {
		f |= flagHover
	}
	if int64(t)-q.lastUse < 10 {
		f |= flagMining
	}
	return f
}

// splitFrames cuts a run of whole frames into chunks of at most RelMax bytes.
func splitFrames(buf []byte, f func([]byte)) {
	start, p := 0, 0
	for p+2 <= len(buf) {
		l := 2 + int(binary.LittleEndian.Uint16(buf[p:]))
		if p+l > len(buf) {
			break
		}
		if p+l-start > RelMax && p > start {
			f(buf[start:p])
			start = p
		}
		p += l
	}
	if p > start {
		f(buf[start:p])
	}
}

// packer lays out one player's tick as consecutive datagrams in buf.
type packer struct {
	buf    []byte
	segs   []int // start offset of each datagram
	nrelAt int
	n      uint16
	hdr    [4]uint32 // session, ack, tick, rel_next
}

func (k *packer) open() {
	start := len(k.buf)
	k.segs = append(k.segs, start)
	k.buf = append(k.buf, kData)
	k.buf = u32(k.buf, k.hdr[0])
	k.buf = u32(k.buf, k.hdr[1])
	k.buf = u32(k.buf, k.hdr[2])
	k.buf = u32(k.buf, k.hdr[3])
	k.buf = append(k.buf, byte(len(k.segs)-1), 0)
	k.nrelAt = len(k.buf)
	k.buf = append(k.buf, 0, 0)
	k.n = 0
}

func (k *packer) room() int        { return DgramMax - (len(k.buf) - k.segs[len(k.segs)-1]) }
func (k *packer) hasContent() bool { return len(k.buf)-k.segs[len(k.segs)-1] > DataHdr }

func (k *packer) next() {
	binary.LittleEndian.PutUint16(k.buf[k.nrelAt:], k.n)
	k.open()
}

func (k *packer) rel(seq uint32, body []byte) {
	if RelHdr+len(body) > k.room() && k.hasContent() {
		k.next()
	}
	k.buf = u32(k.buf, seq)
	k.buf = u16(k.buf, uint16(len(body)))
	k.buf = append(k.buf, body...)
	k.n++
}

func (k *packer) unrel(frame []byte) {
	if len(frame) > k.room() {
		k.next()
	}
	k.buf = append(k.buf, frame...)
}

// state writes this tick's STATE records, split across datagrams as needed.
func (k *packer) state(t uint32, recs []byte) {
	const hdr = 3 + 4 + 2
	const rec = 13
	for len(recs) > 0 {
		fit := (k.room() - hdr) / rec
		if fit <= 0 {
			k.next()
			continue
		}
		n := len(recs) / rec
		if fit < n {
			n = fit
		}
		k.buf = u16(k.buf, uint16(1+4+2+n*rec))
		k.buf = append(k.buf, sState)
		k.buf = u32(k.buf, t)
		k.buf = u16(k.buf, uint16(n))
		k.buf = append(k.buf, recs[:n*rec]...)
		recs = recs[n*rec:]
	}
}

func (k *packer) finish() {
	binary.LittleEndian.PutUint16(k.buf[k.nrelAt:], k.n)
	for _, s := range k.segs {
		k.buf[s+NsegAt] = byte(len(k.segs))
	}
}
