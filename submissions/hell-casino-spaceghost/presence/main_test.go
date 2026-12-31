package main

import (
	"testing"

	"github.com/pion/webrtc/v4"
)

func TestAnnexAddresses(t *testing.T) {
	g := &gateway{rooms: make(map[string]*room), limit: seats * 3}
	var first *room
	var opening *guest
	for i := 0; i < seats; i++ {
		r, p := g.reserve("salon-13", 0, nil)
		if p == nil || r.deck != 1 {
			t.Fatal("first annex", i)
		}
		first, opening = r, p
	}
	second, passenger := g.reserve("salon-13", 0, nil)
	if passenger == nil || second.deck != 2 {
		t.Fatal("room did not grow")
	}
	r, p := g.reserve("salon-13", 1, nil)
	if r != first || p != nil {
		t.Fatal("exact full address silently moved")
	}
	r, p = g.reserve("salon-13", 2, nil)
	if r != second || p == nil {
		t.Fatal("a friend could not join the second annex")
	}
	g.remove("salon-13", first, opening)
	r, p = g.reserve("salon-13", 1, nil)
	if r != first || p == nil {
		t.Fatal("released seat was not reusable")
	}
}

func TestLandingAndStaff(t *testing.T) {
	p := &guest{x: lobbyX, y: lobbyY + float64(gangwayY-stairThreshold)/2 - 1}
	crossStair(p, p.y+4)
	if p.layer != 1 || !canWalk(p.x, p.y) {
		t.Fatal("crossing the upper stair")
	}
	old := p.y
	p.y += 5
	crossStair(p, old)
	if p.layer != 0 || !canWalk(p.x, p.y) {
		t.Fatal("return stair")
	}
	p.x = lobbyX + 40
	p.y = lobbyY + float64(gangwayY-480)/2
	if !nearbyStaff(p, firstStaff+2) || nearbyStaff(p, firstStaff+9) {
		t.Fatal("staff distance")
	}
}

func TestTipChannel(t *testing.T) {
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	open := func(label, protocol string) *webrtc.DataChannel {
		t.Helper()
		d, err := pc.CreateDataChannel(label, &webrtc.DataChannelInit{Protocol: &protocol})
		if err != nil {
			t.Fatal(err)
		}
		return d
	}
	lobby := open("lobby-v1", "")
	legacy := open("chat-v1", "")
	ordered := open("chat-v1", "tips-v1")
	p := guest{dc: lobby}
	for _, test := range []struct {
		chat, want *webrtc.DataChannel
	}{
		{nil, lobby},
		{legacy, lobby},
		{ordered, ordered},
		{nil, lobby}, // the ordered stream closed
		{legacy, lobby},
	} {
		p.chat = test.chat
		if p.tipChannel() != test.want {
			t.Fatal("wrong tip destination after channel change")
		}
	}
}

func TestChatAudienceAndText(t *testing.T) {
	p := &guest{layer: -14, seatSeen: true}
	q := &guest{layer: -14, x: 90, y: 120, seatSeen: true}
	if !localEarshot(p, q) {
		t.Fatal("boundary passenger missing")
	}
	q.x++
	if localEarshot(p, q) {
		t.Fatal("distant passenger heard the floor")
	}
	q.x, q.layer = 0, -13
	if localEarshot(p, q) {
		t.Fatal("another stair heard the floor")
	}
	q.layer, q.seated = p.layer, true
	if localEarshot(p, q) {
		t.Fatal("seated passenger heard the floor")
	}
	for text, want := range map[string]bool{"Bonsoir ♦": true, "": false, "   ": false, "wow\n": false, "\u0085": false, "\xff": false} {
		if validChat(text) != want {
			t.Errorf("validChat(%q) should be %v", text, want)
		}
	}
}
