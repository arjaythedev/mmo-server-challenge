// Independent, ephemeral casino-lobby positions over WebRTC. No table or wallet state.
package main

import (
	"encoding/binary"
	"encoding/json"
	"flag"
	"log"
	"math"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

const seats = 32

var roomName = regexp.MustCompile("^[a-z0-9-]{1,32}$")

type guest struct {
	id                  uint32
	pc                  *webrtc.PeerConnection
	dc                  *webrtc.DataChannel
	chat                *webrtc.DataChannel
	alias               string
	lastChat, chatError time.Time
	x, y                float64
	dx, dy              int8
	seq                 uint16
	seen                bool
	input               time.Time
	seatSeen            bool
	seated              bool
	seatSeq             uint32
	lastPop, lastHit    time.Time
	layer               int32
	gallery             bool
}
type room struct {
	deck   int
	name   string
	guests map[uint32]*guest
	dirty  bool
}
type gateway struct {
	mu           sync.Mutex
	rooms        map[string]*room
	next, tick   uint32
	total, limit int
	api          *webrtc.API
	origin       string
}

func (g *gateway) reserve(name string, requested int, pc *webrtc.PeerConnection) (*room, *guest) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.total >= g.limit {
		return nil, nil
	}
	base := name
	deck := requested
	if deck == 0 {
		deck = 1
	}
	var r *room
	for {
		name = base
		if deck > 1 {
			name += "/" + strconv.Itoa(deck)
		}
		r = g.rooms[name]
		if r == nil || len(r.guests) < seats {
			break
		}
		if requested != 0 {
			return r, nil
		}
		deck++
	}
	if r == nil {
		r = &room{name: name, deck: deck, guests: make(map[uint32]*guest)}
		g.rooms[name] = r
	}
	g.next++
	p := &guest{id: g.next, pc: pc, x: float64(lobbyX - 35 + g.next*31%70), y: float64(lobbyY + g.next*23%45)}
	r.guests[p.id] = p
	g.total++
	return r, p
}

func (g *gateway) remove(name string, r *room, p *guest) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if r.guests[p.id] != p {
		return
	}
	delete(r.guests, p.id)
	r.dirty = true
	g.total--
	if len(r.guests) == 0 {
		delete(g.rooms, r.name)
	}
}

// Old clients have only the lossy lobby stream for coin effects. Prefer the
// ordered stream when the client advertises support for binary tips on it.
const tipProtocol = "tips-v1"

func (p *guest) tipChannel() *webrtc.DataChannel {
	if p.chat != nil && p.chat.Protocol() == tipProtocol {
		return p.chat
	}
	return p.dc
}

// A pop belongs to the two passengers on this floor. It never enters the table connection.
func (g *gateway) pop(r *room, p *guest, dc *webrtc.DataChannel, id uint32) {
	g.mu.Lock()
	now := time.Now()
	var recipients []*webrtc.DataChannel
	if r.guests[p.id] != p || p.dc == nil || (p.dc != dc && p.tipChannel() != dc) ||
		!p.seatSeen || p.seated || now.Sub(p.lastPop) < time.Second {
		g.mu.Unlock()
		return
	}
	if nearbyStaff(p, id) {
		for _, q := range r.guests {
			if q.layer == p.layer && q.dc != nil && !q.seated && math.Hypot(q.x-p.x, q.y-p.y) <= 180 {
				recipients = append(recipients, q.tipChannel())
			}
		}
	} else {
		q := r.guests[id]
		if q == nil || q == p || q.dc == nil || q.layer != p.layer || !q.seatSeen || q.seated ||
			math.Hypot(q.x-p.x, q.y-p.y) > 150 || now.Sub(q.lastHit) < 200*time.Millisecond {
			g.mu.Unlock()
			return
		}
		q.lastHit = now
		recipients = []*webrtc.DataChannel{p.tipChannel(), q.tipChannel()}
	}
	p.lastPop = now
	g.mu.Unlock()
	var event [9]byte
	event[0] = 0xf1
	binary.LittleEndian.PutUint32(event[1:5], p.id)
	binary.LittleEndian.PutUint32(event[5:], id)
	for _, dest := range recipients {
		if dest.BufferedAmount() <= 2048 {
			_ = dest.Send(event[:])
		}
	}
}

func (g *gateway) offer(w http.ResponseWriter, req *http.Request) {
	origin := req.Header.Get("Origin")
	allowed := false
	for _, candidate := range strings.Split(g.origin, ",") {
		if origin != "" && strings.TrimSpace(candidate) == origin {
			allowed = true
			break
		}
	}
	if !allowed {
		http.Error(w, "origin", http.StatusForbidden)
		return
	}
	w.Header().Set("Access-Control-Allow-Origin", origin)
	w.Header().Set("Vary", "Origin")
	if req.Method == "OPTIONS" {
		w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	name := req.URL.Query().Get("room")
	if req.Method != "POST" || !roomName.MatchString(name) {
		http.Error(w, "offer and room required", 400)
		return
	}
	var desc webrtc.SessionDescription
	if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, 65536)).Decode(&desc); err != nil || desc.Type != webrtc.SDPTypeOffer {
		http.Error(w, "bad SDP", 400)
		return
	}
	pc, err := g.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		http.Error(w, "ICE unavailable", 503)
		return
	}
	deck := 0
	if raw := req.URL.Query().Get("deck"); raw != "" {
		deck, err = strconv.Atoi(raw)
		if err != nil || deck < 1 || deck > 999999 {
			pc.Close()
			http.Error(w, "invalid annex", 400)
			return
		}
	}
	var layer int64
	if raw := req.URL.Query().Get("passage"); raw != "" {
		var err error
		layer, err = strconv.ParseInt(raw, 10, 32)
		if err != nil {
			pc.Close()
			http.Error(w, "invalid landing", 400)
			return
		}
	}
	r, p := g.reserve(name, deck, pc)
	if r == nil {
		pc.Close()
		http.Error(w, "gateway full", 503)
		return
	}
	if p == nil {
		pc.Close()
		http.Error(w, "annex full", 409)
		return
	}
	g.mu.Lock()
	p.layer = int32(layer)
	p.alias = req.URL.Query().Get("alias")
	if !aliasPattern.MatchString(p.alias) {
		p.alias = "Passenger"
	}
	g.mu.Unlock()
	keep := false
	defer func() {
		if !keep {
			g.remove(name, r, p)
			pc.Close()
		}
	}()
	pc.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		if s == webrtc.PeerConnectionStateFailed || s == webrtc.PeerConnectionStateClosed {
			g.remove(name, r, p)
			if s == webrtc.PeerConnectionStateFailed {
				go pc.Close()
			}
		}
	})
	pc.OnDataChannel(func(d *webrtc.DataChannel) {
		if d.Label() == "chat-v1" {
			g.attachChat(r, p, d)
			return
		}
		retries := d.MaxRetransmits()
		if d.Label() != "lobby-v1" || d.Ordered() || retries == nil || *retries != 0 {
			go d.Close()
			return
		}
		d.OnOpen(func() {
			g.mu.Lock()
			defer g.mu.Unlock()
			if p.dc != nil {
				go d.Close()
				return
			}
			p.dc = d
			r.dirty = true
		})
		d.OnClose(func() {
			g.mu.Lock()
			current := p.dc == d
			g.mu.Unlock()
			if current {
				g.remove(name, r, p)
				go pc.Close()
			}
		})
		d.OnMessage(func(msg webrtc.DataChannelMessage) {
			if msg.IsString {
				return
			}
			if len(msg.Data) == 1 && msg.Data[0] == 0xd3 {
				g.mu.Lock()
				p.gallery = true
				r.dirty = true
				g.mu.Unlock()
				return
			}
			if len(msg.Data) == 5 && msg.Data[0] == 1 {
				g.pop(r, p, d, binary.LittleEndian.Uint32(msg.Data[1:]))
				return
			}
			if len(msg.Data) == 6 && msg.Data[0] == 2 && msg.Data[5] <= 1 {
				seq := binary.LittleEndian.Uint32(msg.Data[1:])
				g.mu.Lock()
				if p.dc == d && (!p.seatSeen || int32(seq-p.seatSeq) > 0) {
					p.seatSeen, p.seated, p.seatSeq = true, msg.Data[5] != 0, seq
				}
				g.mu.Unlock()
				return
			}
			if len(msg.Data) != 4 {
				return
			}
			seq := binary.LittleEndian.Uint16(msg.Data)
			dx, dy := int8(msg.Data[2]), int8(msg.Data[3])
			if dx == -128 || dy == -128 {
				return
			}
			g.mu.Lock()
			defer g.mu.Unlock()
			if p.dc != d || (p.seen && int16(seq-p.seq) <= 0) {
				return
			}
			// Confirm the final position on the next tick. A guided walk
			// can overshoot its mark while the stop is in flight.
			if dx == 0 && dy == 0 && (p.dx != 0 || p.dy != 0) {
				r.dirty = true
			}
			p.dx, p.dy, p.seq, p.seen, p.input = dx, dy, seq, true, time.Now()
		})
	})
	if pc.SetRemoteDescription(desc) != nil {
		http.Error(w, "invalid offer", 400)
		return
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		http.Error(w, "answer", 400)
		return
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if pc.SetLocalDescription(answer) != nil {
		http.Error(w, "candidates", 503)
		return
	}
	select {
	case <-gathered:
	case <-time.After(6 * time.Second):
		http.Error(w, "ICE timeout", 503)
		return
	case <-req.Context().Done():
		return
	}
	time.AfterFunc(15*time.Second, func() {
		g.mu.Lock()
		pending := p.dc == nil
		g.mu.Unlock()
		if pending {
			g.remove(name, r, p)
			pc.Close()
		}
	})
	w.Header().Set("Content-Type", "application/json")
	if json.NewEncoder(w).Encode(struct {
		ID     uint32                     `json:"id"`
		Deck   int                        `json:"deck"`
		Answer *webrtc.SessionDescription `json:"answer"`
	}{p.id, r.deck, pc.LocalDescription()}) == nil {
		keep = true
	}
}

type delivery struct {
	channels []*webrtc.DataChannel
	data     []byte
}

func (g *gateway) step(now time.Time) {
	g.mu.Lock()
	g.tick++
	var outgoing []delivery
	for _, r := range g.rooms {
		changed := r.dirty || g.tick%10 == 0
		for _, p := range r.guests {
			if p.dc == nil || now.Sub(p.input) > 350*time.Millisecond || (p.dx == 0 && p.dy == 0) {
				continue
			}
			x, y := float64(p.dx), float64(p.dy)
			step := 10 / math.Hypot(x, y)
			previousY := p.y
			// Two short collision sweeps cover forty Doom units per 100 ms tick.
			for stride := 0; stride < 2; stride++ {
				if canWalk(p.x+x*step, p.y) {
					p.x += x * step
				}
				if canWalk(p.x, p.y+y*step) {
					p.y += y * step
				}
			}
			crossStair(p, previousY)
			changed = true
		}
		if !changed {
			continue
		}
		r.dirty = false
		gatewayTick := g.tick
		type group struct {
			data                 []byte
			traditional, gallery []*webrtc.DataChannel
		}
		groups := make(map[int32]*group)
		for _, p := range r.guests {
			if p.dc == nil {
				continue
			}
			g := groups[p.layer]
			if g == nil {
				g = &group{data: make([]byte, 5, 9+8*len(r.guests))}
				binary.LittleEndian.PutUint32(g.data, gatewayTick)
				groups[p.layer] = g
			}
			g.data = binary.LittleEndian.AppendUint32(g.data, p.id)
			g.data = binary.LittleEndian.AppendUint16(g.data, uint16(math.Round(p.x)))
			g.data = binary.LittleEndian.AppendUint16(g.data, uint16(math.Round(p.y)))
			g.data[4]++
			if p.gallery {
				g.gallery = append(g.gallery, p.dc)
			} else {
				g.traditional = append(g.traditional, p.dc)
			}
		}
		for layer, g := range groups {
			if len(g.traditional) > 0 {
				outgoing = append(outgoing, delivery{g.traditional, g.data})
			}
			if len(g.gallery) > 0 {
				outgoing = append(outgoing, delivery{g.gallery, binary.LittleEndian.AppendUint32(g.data, uint32(layer))})
			}
		}
	}
	g.mu.Unlock()
	for _, batch := range outgoing {
		for _, dc := range batch.channels {
			if dc.BufferedAmount() <= 2048 {
				_ = dc.Send(batch.data)
			}
		}
	}
}

func main() {
	httpAddr := flag.String("listen", "127.0.0.1:8098", "HTTP signaling address")
	iceAddr := flag.String("ice", "127.0.0.1:19097", "advertised UDP IPv4 address:port")
	origin := flag.String("origin", "http://127.0.0.1:8097", "allowed casino browser origin")
	limit := flag.Int("peers", 512, "total pending and established peers")
	flag.Parse()
	addr, err := net.ResolveUDPAddr("udp4", *iceAddr)
	if err != nil || addr.IP == nil || addr.IP.IsUnspecified() || *limit < 1 {
		log.Fatal("supply a reachable ICE IPv4 address and a positive peer limit")
	}
	sock, err := net.ListenUDP("udp4", addr)
	if err != nil {
		log.Fatal(err)
	}
	var se webrtc.SettingEngine
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	se.SetIncludeLoopbackCandidate(addr.IP.IsLoopback())
	se.SetIPFilter(func(ip net.IP) bool { return addr.IP.Equal(ip) })
	se.SetICEUDPMux(webrtc.NewICEUDPMux(nil, sock))
	g := &gateway{rooms: make(map[string]*room), api: webrtc.NewAPI(webrtc.WithSettingEngine(se)), origin: *origin, limit: *limit}
	go func() {
		for now := range time.NewTicker(100 * time.Millisecond).C {
			g.step(now)
		}
	}()
	mux := http.NewServeMux()
	mux.HandleFunc("/offer", g.offer)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	log.Printf("lobby signaling %s, WebRTC UDP %s", *httpAddr, addr)
	log.Fatal((&http.Server{Addr: *httpAddr, Handler: mux, ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 30 * time.Second}).ListenAndServe())
}
