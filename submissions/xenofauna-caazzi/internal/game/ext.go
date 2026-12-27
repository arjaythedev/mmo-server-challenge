// Extension frame encoders. The layouts are frozen in EXTENSIONS.md; the core
// frames in internal/proto are untouched. Extension opcodes are >= 0xA0, so
// the official bots ignore them.
package game

import (
	"encoding/binary"

	"xenofauna/internal/proto"
)

const (
	extHello   = 0xA0 // GAME_HELLO (client) / GAME_ACK (server), reliable
	extSpecies = 0xA1 // creature snapshots, unreliable
	extScan    = 0xA2 // scan card, reliable
	extScanReq = 0xA3 // SCAN request, client -> server
	extCodex   = 0xA4 // codex snapshot, reliable
	extBeacon  = 0xA5 // shared beacon, reliable
	extFirst   = 0xA6 // first discoverers, reliable snapshot and broadcast
)

const (
	extVersion      = 3
	speciesRecord   = 14
	speciesPerFrame = 64
	codexEntry      = 5
	maxFirstName    = 16
)

// firstDiscovery is one variant's first global scanner. Names are cleaned
// core callsigns, already capped at 16 bytes.
type firstDiscovery struct {
	kind    uint8
	variant uint8
	name    string
}

// appendFirst encodes 0xA6 FIRST: u8 count, then count records of
// u8 kind, u8 variant, u8 name length and name bytes. Empty names and invalid
// kinds are skipped, and at most the nine variants are encoded.
func appendFirst(dst []byte, entries []firstDiscovery) []byte {
	dst, at := proto.AppendFrame(dst, extFirst)
	countAt := len(dst)
	dst = append(dst, 0)
	n := 0
	for _, fd := range entries {
		if fd.kind >= speciesKinds || fd.variant >= speciesVariants {
			continue
		}
		name := fd.name
		if len(name) > maxFirstName {
			name = name[:maxFirstName]
		}
		if len(name) == 0 {
			continue
		}
		dst = append(dst, fd.kind, fd.variant, byte(len(name)))
		dst = append(dst, name...)
		n++
		if n == speciesKinds*speciesVariants {
			break
		}
	}
	dst[countAt] = byte(n)
	return proto.EndFrame(dst, at)
}

// appendFirstSnapshot encodes every recorded first discoverer in kind then
// variant order.
func appendFirstSnapshot(dst []byte, finders *[speciesKinds][speciesVariants]string) []byte {
	var entries [speciesKinds * speciesVariants]firstDiscovery
	n := 0
	for k := 0; k < speciesKinds; k++ {
		for v := 0; v < speciesVariants; v++ {
			if name := finders[k][v]; name != "" {
				entries[n] = firstDiscovery{kind: uint8(k), variant: uint8(v), name: name}
				n++
			}
		}
	}
	return appendFirst(dst, entries[:n])
}

// appendGameAck encodes 0xA0 GAME_ACK: version and flags, bit0 game active.
func appendGameAck(dst []byte, flags uint8) []byte {
	dst, at := proto.AppendFrame(dst, extHello)
	dst = append(dst, extVersion, flags)
	return proto.EndFrame(dst, at)
}

// appendSpeciesFrame wraps up to speciesPerFrame 14-byte creature records.
func appendSpeciesFrame(dst []byte, tick uint32, recs []byte) []byte {
	dst, at := proto.AppendFrame(dst, extSpecies)
	dst = binary.LittleEndian.AppendUint32(dst, tick)
	dst = append(dst, byte(len(recs)/speciesRecord))
	dst = append(dst, recs...)
	return proto.EndFrame(dst, at)
}

// appendScanCard encodes 0xA2: 11 bytes.
func appendScanCard(dst []byte, seq uint32, entity uint16, kind, variant, flags uint8, beacon uint16) []byte {
	dst, at := proto.AppendFrame(dst, extScan)
	dst = binary.LittleEndian.AppendUint32(dst, seq)
	dst = binary.LittleEndian.AppendUint16(dst, entity)
	dst = append(dst, kind, variant, flags)
	dst = binary.LittleEndian.AppendUint16(dst, beacon)
	return proto.EndFrame(dst, at)
}

// appendCodex encodes 0xA4: a full codex snapshot, sorted by kind then
// variant, with only the entries this player has scanned.
func appendCodex(dst []byte, counts *[speciesKinds][speciesVariants]uint16) []byte {
	dst, at := proto.AppendFrame(dst, extCodex)
	n := 0
	for k := 0; k < speciesKinds; k++ {
		for v := 0; v < speciesVariants; v++ {
			if counts[k][v] > 0 {
				n++
			}
		}
	}
	dst = append(dst, byte(n))
	for k := 0; k < speciesKinds; k++ {
		for v := 0; v < speciesVariants; v++ {
			c := counts[k][v]
			if c == 0 {
				continue
			}
			flags := uint8(1) // scanned
			if c >= 3 {
				flags |= 2 // studied
			}
			dst = append(dst, byte(k), byte(v), flags)
			dst = binary.LittleEndian.AppendUint16(dst, c)
		}
	}
	return proto.EndFrame(dst, at)
}

// appendBeacon encodes 0xA5: 4 bytes.
func appendBeacon(dst []byte, charge uint16, stage, flags uint8) []byte {
	dst, at := proto.AppendFrame(dst, extBeacon)
	dst = binary.LittleEndian.AppendUint16(dst, charge)
	dst = append(dst, stage, flags)
	return proto.EndFrame(dst, at)
}
