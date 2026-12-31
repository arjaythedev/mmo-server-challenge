package main

import (
	"encoding/binary"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/pion/webrtc/v4"
)

var aliasPattern = regexp.MustCompile(`^[a-zA-Z0-9 ._-]{1,16}$`)

func validChat(text string) bool {
	return len(text) > 0 && len(text) <= 120 && utf8.ValidString(text) &&
		strings.Trim(text, " ") != "" && strings.IndexFunc(text, unicode.IsControl) == -1
}

func localEarshot(p, q *guest) bool {
	dx, dy := p.x-q.x, p.y-q.y
	return q.layer == p.layer && q.seatSeen && !q.seated && dx*dx+dy*dy <= 150*150
}

// A reliable, ordered channel on the same peer carries speech. The gateway
// owns the sender's identity, position, annex and folded landing.
func (g *gateway) attachChat(r *room, p *guest, d *webrtc.DataChannel) {
	if !d.Ordered() || d.MaxRetransmits() != nil || d.MaxPacketLifeTime() != nil {
		go d.Close()
		return
	}
	d.OnOpen(func() {
		g.mu.Lock()
		if r.guests[p.id] != p || p.chat != nil {
			g.mu.Unlock()
			go d.Close()
			return
		}
		p.chat = d
		g.mu.Unlock()
		if d.Protocol() == tipProtocol {
			// A one-byte offer confirms that this gateway understands tips.
			_ = d.Send([]byte{0xf1})
		}
	})
	d.OnClose(func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		if p.chat == d {
			p.chat = nil
		}
	})
	d.OnMessage(func(m webrtc.DataChannelMessage) {
		if !m.IsString && len(m.Data) == 5 && m.Data[0] == 1 && d.Protocol() == tipProtocol {
			g.pop(r, p, d, binary.LittleEndian.Uint32(m.Data[1:]))
			return
		}
		g.mu.Lock()
		if r.guests[p.id] != p || p.chat != d {
			g.mu.Unlock()
			return
		}
		now := time.Now()
		var reason byte
		switch {
		case !m.IsString || len(m.Data) > 120 || !validChat(string(m.Data)):
			reason = 1
		case p.dc == nil || !p.seatSeen || p.seated:
			reason = 3
		case now.Sub(p.lastChat) < 2*time.Second:
			reason = 2
		}
		if reason != 0 {
			notify := now.Sub(p.chatError) >= 100*time.Millisecond
			if notify {
				p.chatError = now
			}
			g.mu.Unlock()
			if notify && d.BufferedAmount() < 8192 {
				_ = d.Send([]byte{0x88, reason})
			}
			return
		}
		p.lastChat = now
		var listeners [seats]*webrtc.DataChannel
		n := 0
		for _, q := range r.guests {
			if q.chat != nil && localEarshot(p, q) {
				listeners[n] = q.chat
				n++
			}
		}
		g.mu.Unlock()
		// Same body as the authoritative server's CHAT_LINE frame.
		line := make([]byte, 6, 6+len(p.alias)+len(m.Data))
		binary.LittleEndian.PutUint32(line[1:], p.id)
		line[5] = byte(len(p.alias))
		line = append(line, p.alias...)
		line = append(line, m.Data...)
		for _, recipient := range listeners[:n] {
			if recipient.BufferedAmount() < 8192 {
				_ = recipient.Send(line)
			}
		}
	})
}
