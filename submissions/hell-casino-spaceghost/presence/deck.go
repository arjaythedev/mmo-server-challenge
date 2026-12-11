package main

import (
	_ "embed"
	"encoding/binary"
	"math"
)

//go:embed deck.bin
var deckBits []byte

const lobbyX = 1600
const lobbyY = 2200
const gangwayY = -165

func walkCell(x, y float64) bool {
	left := int16(binary.LittleEndian.Uint16(deckBits))
	bottom := int16(binary.LittleEndian.Uint16(deckBits[2:]))
	width := int(binary.LittleEndian.Uint16(deckBits[4:]))
	height := int(binary.LittleEndian.Uint16(deckBits[6:]))
	step := float64(binary.LittleEndian.Uint16(deckBits[8:]))
	i := int(math.Floor((x - float64(left)) / step))
	j := int(math.Floor((y - float64(bottom)) / step))
	if i < 0 || j < 0 || i >= width || j >= height {
		return false
	}
	n := i + j*width
	return deckBits[10+n/8]&(1<<uint(n%8)) != 0
}

func canWalk(px, py float64) bool {
	x, y := (px-lobbyX)*2, gangwayY-(py-lobbyY)*2
	return walkCell(x-12, y-12) && walkCell(x+12, y-12) && walkCell(x-12, y+12) && walkCell(x+12, y+12)
}

const stairThreshold = 3744

// Two matched landings preserve the approach and facing while the ship gains another interior.
func crossStair(p *guest, previousY float64) {
	before, after := gangwayY-(previousY-lobbyY)*2, gangwayY-(p.y-lobbyY)*2
	if math.Abs((p.x-lobbyX)*2) >= 224 {
		return
	}
	if before < stairThreshold && after >= stairThreshold {
		p.layer++
		p.y += stairThreshold
	} else if before > -stairThreshold && after <= -stairThreshold {
		p.layer--
		p.y -= stairThreshold
	}
}

//go:embed staff.bin
var staffPositions []byte

const firstStaff = uint32(0xffff0000)

func nearbyStaff(p *guest, id uint32) bool {
	if id < firstStaff || id-firstStaff >= uint32(len(staffPositions)/4) {
		return false
	}
	i := int(id-firstStaff) * 4
	sx := float64(int16(binary.LittleEndian.Uint16(staffPositions[i:])))
	sy := float64(int16(binary.LittleEndian.Uint16(staffPositions[i+2:])))
	return math.Hypot((p.x-lobbyX)*2-sx, gangwayY-(p.y-lobbyY)*2-sy) <= 320
}
