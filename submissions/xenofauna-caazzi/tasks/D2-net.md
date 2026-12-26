# D2 Net: UDP handshake, sessions, reliable lane

## Objective

Ship `internal/net` as a tested, self-contained transport layer for the
Xenofauna server. It binds `PORT` through `PORT+15`, performs the stateless
cookie handshake, owns sessions and the reliable lane, and lets an engine
consume decoded client frames and send server frames.

## Context to read first

1. `CONTRACT.md` (frozen wire contract).
2. `internal/proto/*.go` (frozen codec; do not edit).
3. `OWNERS.md` (ownership rules).
4. `research/protocol-findings.md` and `research/go-udp-server.md` at the
   repository root (`../../../../research/` from the submission folder).

## Files you own

- `internal/net/**` only.

Do not edit `internal/proto/**`, `internal/sim/**`, `internal/game/**`,
`web/**`, `go.mod`, `Makefile`, `CONTRACT.md`, `OWNERS.md`, `data/core.json`,
the scripts, `README.md`, `PROGRESS.md`, or anything outside your glob. No
commits, no pushes, no installs, no new module dependencies.

## Required API

Design the exact names, but expose something equivalent to:

```go
type Config struct {
    Host  string // "0.0.0.0"
    Port  uint16 // first port
    Ports int    // 16
    Seed  uint64 // for tests only; cookies use crypto randomness
}

type Server struct{ /* ... */ }

func New(cfg Config) (*Server, error)
func (s *Server) Run(ctx context.Context) error
func (s *Server) SendReliable(session uint32, frames []byte)
func (s *Server) SendUnreliable(session uint32, frames []byte)
func (s *Server) CloseSession(session uint32, sayBye bool)
```

Engine callbacks (set before Run, or passed as an interface):

```go
type Handler interface {
    // Join is called when a HELLO frame arrives on an open session.
    // Return the player's id, the tick to stamp in WELCOME, and spawn x/y.
    Join(name string) (id uint32, tick uint32, x, y float32)
    // Input is called for every valid MOVE/USE/LAYER frame.
    Input(session uint32, msg proto.Client)
    // Left is called when a session closes or times out.
    Left(id uint32)
}
```

The engine is responsible for WELCOME/STATE/TICK_END contents through
`SendReliable` and `SendUnreliable`. The server is responsible for framing
HELLO/CHALLENGE/CONNECT/ACCEPT/BYE and for DATA headers, sequences, acks,
resends and ordered delivery.

## Behavior

- Bind all 16 UDP sockets on `Host:Port+i`, one reader goroutine and one
  writer goroutine per socket (single writer per socket avoids the fd lock).
- HELLO: 32 bytes, kind 1, u64 nonce. Reply with CHALLENGE (17 bytes) and
  allocate no session state. The reply must be smaller than the HELLO.
- Cookie: stateless, bound to client IP and port, nonce, and a 10-second
  epoch; accept the current and previous epoch. Use a per-process random key
  (`hash/maphash` or HMAC) so a restart invalidates old cookies.
- CONNECT: validate cookie, create a session, reply ACCEPT (13 bytes). If the
  same address reconnects with the same nonce, resend ACCEPT. A different
  nonce replaces the old session.
- DATA: 21-byte header, `ack` = next expected reliable sequence, `rel_next` =
  sender's next sequence. Validate session id. Reliable sequence numbers start
  at 1. Buffer out-of-order messages and release contiguous ones to the frame
  parser. Resend unacked messages after 5 ticks (250 ms). Ack immediately;
  if idle for 100 ms, send a standalone ack datagram.
- Every DATA datagram sent outside a tick snapshot must name the last
  completed tick and carry no unreliable frames. The engine controls tick
  stamping; document how it must call you. If you own the stamp, use the
  header's tick value from the caller.
- Enforce `DGRAM_MAX` 1400, `REL_MAX` 1300. Split reliable frame runs at frame
  boundaries with `proto.ForEachFrame`.
- Session timeout after 5 seconds without a valid packet. Cap the unacked
  backlog at 512 KB and close.
- Rate limits: at most 100 KB and 100 datagrams per player per second; drop
  or ignore excess rather than blocking the loop.
- Never block the engine: per-session bounded queues, drop/coalesce
  unreliable data, keep reliable ordered.

## Tests

- Handshake unit test without sockets: HELLO produces a smaller CHALLENGE;
  CONNECT with a bad cookie is ignored; valid CONNECT produces ACCEPT; the
  same nonce resends ACCEPT.
- Reliability unit test: send three messages, ack only the first, verify the
  second and third are resent after 5 ticks; acking 3 releases 2 and 3 in
  order; duplicate acks are harmless; `rel_next` is correct.
- Segment/parse test: zero-padded datagrams parse; a truncated datagram is
  rejected; reliable bodies concatenate into whole frames.
- One real-socket integration test on ports 7710-7725: a Go test client does
  the handshake and receives a valid DATA datagram. Skip with `-short`.
- `go test ./internal/net/` and `go vet ./internal/net/` must pass. Also run
  `gofmt -l internal/net` and report it empty.

## Acceptance evidence to report

- The exact commands you ran and their output.
- The public API you settled on, in a short block.
- Any deviation from `CONTRACT.md` and why (none expected).

Do not report "done" without the test output. The orchestrator will run the
same gate on the final tree and a fresh verifier will review the diff.
