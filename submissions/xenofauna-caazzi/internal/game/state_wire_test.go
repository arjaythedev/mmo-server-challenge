package game

import (
	"bytes"
	"encoding/binary"
	"math"
	"testing"

	"xenofauna/internal/net"
	"xenofauna/internal/proto"
)

func appendExpectedStateFrame(dst []byte, tick uint32, ids []uint32) []byte {
	start := len(dst)
	dst = append(dst, 0, 0) // frame length placeholder
	dst = append(dst, proto.SState)
	dst = binary.LittleEndian.AppendUint32(dst, tick)
	dst = binary.LittleEndian.AppendUint16(dst, uint16(len(ids)))
	for _, id := range ids {
		dst = binary.LittleEndian.AppendUint32(dst, id)
		dst = binary.LittleEndian.AppendUint32(dst, math.Float32bits(1000))
		dst = binary.LittleEndian.AppendUint32(dst, math.Float32bits(1000))
		dst = append(dst, 0)
	}
	binary.LittleEndian.PutUint16(dst[start:], uint16(len(dst)-start-2))
	return dst
}

// TestStateChunksExactBytesAndOrder freezes the STATE chunk headers, record
// order, 105-record chunk boundaries, empty-tail omission and TICK_END tail.
func TestStateChunksExactBytesAndOrder(t *testing.T) {
	cases := []struct {
		name  string
		peers int
	}{
		{"none", 0},
		{"one", 1},
		{"tail104", 104},
		{"exact105", 105},
		{"split106", 106},
		{"exact210", 210},
		{"split211", 211},
	}
	const tick = uint32(5)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e, ft := newExtEngine(t, 7)
			e.workers = 1
			watcher := addExtViewer(e, 1, 1, 1000, 1000, false)
			watcher.sess = &net.Session{}
			ids := make([]uint32, 0, tc.peers)
			for i := 0; i < tc.peers; i++ {
				id := uint32(9 + 8*i) // same cell and phase 0
				addExtViewer(e, uint32(i+2), id, 1000, 1000, false)
				ids = append(ids, id)
			}
			e.buildSnapshot()
			e.sendAll(tick, false, 0, 0, false, 0)

			ft.mu.Lock()
			var got []byte
			for i, sess := range ft.unrelSess {
				if sess == watcher.sess {
					got = append([]byte(nil), ft.unreliable[i]...)
					break
				}
			}
			ft.mu.Unlock()
			if got == nil {
				t.Fatal("no unreliable run recorded for watcher")
			}

			var want []byte
			for off := 0; off < len(ids); off += statePerMsg {
				end := min(off+statePerMsg, len(ids))
				want = appendExpectedStateFrame(want, tick, ids[off:end])
			}
			want = proto.AppendTickEnd(want, tick, 0, 1000, 1000, 0, 0)
			if !bytes.Equal(got, want) {
				t.Fatalf("unreliable bytes differ\n got %x\nwant %x", got, want)
			}
		})
	}
}
