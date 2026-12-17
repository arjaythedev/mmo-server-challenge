package proto

import (
	"encoding/binary"
	"encoding/hex"
	"math"
	"testing"
)

// Golden bytes generated from the Rust reference crate by
// /tmp/opencode/oracle (oracle harness, never part of the submission).
func TestServerFrameVectors(t *testing.T) {
	cases := []struct {
		name string
		got  []byte
		want string
	}{
		{
			"welcome",
			AppendWelcome(nil, 1, 0, 1234.5, 2345.25, "CAZ"),
			"150081010000000000000000509a44009412450343415a",
		},
		{
			"state",
			AppendState(nil, 0, []byte{
				0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc9, 0x42, 0x00, 0x40, 0x48, 0x43, 0x03,
				0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x96, 0x43, 0x00, 0x00, 0xc8, 0x43, 0x00,
			}),
			"210082000000000200010000000000c942004048430302000000000096430000c84300",
		},
		{
			"leave",
			AppendLeave(nil, 7, []uint32{1, 2}),
			"0f00830700000002000100000002000000",
		},
		{
			"info",
			AppendInfo(nil, 7, "Nova"),
			"0a008407000000044e6f7661",
		},
		{
			"result",
			AppendResult(nil, 2, 1, 6),
			"0f00850200000001000600000000000000",
		},
		{
			"hotspot",
			AppendHotspot(nil, 0, 1234.5, 2345.25, 200),
			"1100860000000000509a440094124500004843",
		},
		{
			"tick_end",
			AppendTickEnd(nil, 9, 4, 5000.5, 6000.25, 3, 0),
			"130087090000000400000000449c450082bb450300",
		},
		{
			"reject",
			AppendReject(nil, 3, 15),
			"030088030f",
		},
	}
	for _, tc := range cases {
		if got := hex.EncodeToString(tc.got); got != tc.want {
			t.Errorf("%s: got %s want %s", tc.name, got, tc.want)
		}
	}
}

func TestDataDatagramVector(t *testing.T) {
	var d []byte
	var at int
	d, at = AppendDataHeader(d, 0x01020304, 5, 7, 9, 1, 2)
	d = AppendRel(d, 3, []byte{0x07, 0x00, 0x81})
	SetNRel(d, at, 1)
	d = AppendTickEnd(d, 7, 1, 1.5, 2.5, 0, 0)

	want := "05040302010500000007000000090000000102010003000000030007008113008707000000010000000000c03f000020400000"
	if got := hex.EncodeToString(d); got != want {
		t.Fatalf("data: got %s want %s", got, want)
	}

	parsed, ok := ParseData(d)
	if !ok {
		t.Fatal("ParseData rejected a valid datagram")
	}
	if parsed.Header.Session != 0x01020304 || parsed.Header.Ack != 5 || parsed.Header.Tick != 7 ||
		parsed.Header.RelNext != 9 || parsed.Header.Seg != 1 || parsed.Header.NSeg != 2 {
		t.Fatalf("header mismatch: %+v", parsed.Header)
	}
	if len(parsed.Rel) != 1 || parsed.Rel[0].Seq != 3 || hex.EncodeToString(parsed.Rel[0].Body) != "070081" {
		t.Fatalf("rel mismatch: %+v", parsed.Rel)
	}
	if got := hex.EncodeToString(parsed.Unrel); got != "13008707000000010000000000c03f000020400000" {
		t.Fatalf("unrel mismatch: %s", got)
	}

	var ops []uint8
	n, err := ForEachFrame(parsed.Unrel, func(op uint8, _ []byte) bool {
		ops = append(ops, op)
		return true
	})
	if err != nil || n != len(parsed.Unrel) || len(ops) != 1 || ops[0] != STickEnd {
		t.Fatalf("unrel frames: n=%d err=%v ops=%v", n, err, ops)
	}
}

func TestDataZeroPadding(t *testing.T) {
	var d []byte
	var at int
	d, at = AppendDataHeader(d, 7, 1, 0, 1, 0, 1)
	SetNRel(d, at, 0)
	d = append(d, 0, 0, 0, 0) // GSO-style zero padding
	unrel := UnrelFrames(d, DataHeader{NRel: 0, RelAt: DataHdr})
	if len(unrel) != 0 {
		t.Fatalf("zero padding leaked into unrel: %x", unrel)
	}
}

func TestHandshakeSizes(t *testing.T) {
	hello := AppendHello(nil, 0x1122334455667788)
	if len(hello) != HelloMin || hello[0] != KHello {
		t.Fatalf("hello: len=%d kind=%d", len(hello), hello[0])
	}
	if binary.LittleEndian.Uint64(hello[1:]) != 0x1122334455667788 {
		t.Fatal("hello nonce")
	}
	if challenge := AppendChallenge(nil, 1, 2); len(challenge) != 17 {
		t.Fatalf("challenge len %d", len(challenge))
	}
	if connect := AppendConnect(nil, 1, 2); len(connect) != 17 {
		t.Fatalf("connect len %d", len(connect))
	}
	if accept := AppendAccept(nil, 1, 2); len(accept) != 13 {
		t.Fatalf("accept len %d", len(accept))
	}
	if bye := AppendBye(nil, 2); len(bye) != 5 {
		t.Fatalf("bye len %d", len(bye))
	}
}

func TestParseClient(t *testing.T) {
	hello := []byte{4, 'N', 'o', 'v', 'a'}
	if c, err := ParseClient(CHello, hello); err != nil || c.Kind != KindHello || c.Name != "Nova" {
		t.Fatalf("hello: %+v %v", c, err)
	}

	var move []byte
	move = binary.LittleEndian.AppendUint32(move, 7)
	move = AppendF32(move, 0.6)
	move = AppendF32(move, 0.8)
	if c, err := ParseClient(CMove, move); err != nil || c.Kind != KindMove || c.Seq != 7 || c.DX != 0.6 || c.DY != 0.8 {
		t.Fatalf("move: %+v %v", c, err)
	}

	use := binary.LittleEndian.AppendUint32(nil, 9)
	if c, err := ParseClient(CUse, use); err != nil || c.Kind != KindUse || c.Seq != 9 {
		t.Fatalf("use: %+v %v", c, err)
	}

	layer := binary.LittleEndian.AppendUint32(nil, 11)
	layer = append(layer, 2)
	if c, err := ParseClient(CLayer, layer); err != nil || c.Kind != KindLayer || c.Seq != 11 || c.Layer != 2 {
		t.Fatalf("layer: %+v %v", c, err)
	}

	if c, err := ParseClient(0xA1, []byte{1, 2, 3}); err != nil || c.Kind != KindExt {
		t.Fatalf("ext: %+v %v", c, err)
	}

	bad := []struct {
		op      uint8
		payload []byte
	}{
		{CHello, []byte{4, 'N', 'o'}},                      // short name
		{CHello, []byte{4, 'N', 'o', 'v', 'a', 0}},         // trailing byte
		{CMove, move[:len(move)-1]},                        // short move
		{CMove, append(append([]byte{}, move...), 0)},      // trailing byte
		{CUse, []byte{1, 0, 0}},                            // short use
		{CLayer, binary.LittleEndian.AppendUint32(nil, 1)}, // short layer
	}
	for i, tc := range bad {
		if _, err := ParseClient(tc.op, tc.payload); err == nil {
			t.Errorf("bad case %d: accepted", i)
		}
	}
	if _, err := ParseClient(0x05, nil); err == nil {
		t.Error("unknown opcode accepted")
	}

	nan := binary.LittleEndian.AppendUint32(nil, 1)
	nan = binary.LittleEndian.AppendUint32(nan, math.Float32bits(float32(math.NaN())))
	nan = AppendF32(nan, 0)
	if _, err := ParseClient(CMove, nan); err == nil {
		t.Error("NaN move accepted")
	}
}

func TestForEachFrameErrors(t *testing.T) {
	if _, err := ForEachFrame([]byte{0, 0}, func(uint8, []byte) bool { return true }); err != ErrBadFrame {
		t.Fatalf("zero frame: %v", err)
	}
	truncated := []byte{5, 0, 0x87, 1, 2}
	n, err := ForEachFrame(truncated, func(uint8, []byte) bool { return true })
	if err != nil || n != 0 {
		t.Fatalf("truncated: n=%d err=%v", n, err)
	}
	frame := AppendReject(nil, 3, 15)
	if n, err := ForEachFrame(frame, func(op uint8, p []byte) bool {
		return op == SReject && len(p) == 2
	}); err != nil || n != len(frame) {
		t.Fatalf("valid: n=%d err=%v", n, err)
	}
}
