package proto

// Core opcodes, client to server.
const (
	CHello = 0x01
	CMove  = 0x02
	CUse   = 0x03
	CLayer = 0x04
)

// Core opcodes, server to client.
const (
	SWelcome = 0x81
	SState   = 0x82
	SLeave   = 0x83
	SInfo    = 0x84
	SResult  = 0x85
	SHotspot = 0x86
	STickEnd = 0x87
	SReject  = 0x88
)

// Extension opcodes are reserved for the game. The bots only speak the core.
const ExtFirst = 0xA0

// UDP datagram kinds.
const (
	KHello     = 1
	KChallenge = 2
	KConnect   = 3
	KAccept    = 4
	KData      = 5
	KBye       = 6
)

// Fixed wire sizes from docs/PROTOCOL.md.
const (
	DgramMax    = 1400
	RelMax      = 1300
	DataHdr     = 21
	RelHdr      = 6
	StateRecord = 13
	HelloMin    = 32
)
