# Xenofauna protocol contract

Status: **FROZEN v1**, 2026-12-09. This is the binding contract for the Go
server and the browser client.

Change control: the orchestrator owns this file. Any change requires a version
bump and updated golden vectors in `internal/proto` and `web/proto.js`.

Source: extracted from the reference implementation at commit `6df619e`.
The official bot wins over this document.

---

Extracted 2026-12-09 from `mmo-server-challenge` at commit `6df619e`.
Sources: `docs/PROTOCOL.md`, `docs/CORE.md`, `crates/common/src/proto.rs`,
`crates/common/src/udp.rs`, `crates/common/src/core.rs`,
`crates/common/src/rng.rs`, and `crates/bot/src/main.rs`.

This is the exact wire contract the Go server must reproduce. The test wins
over the spec, so always verify with `tide-bot`.

## Frame format

Every packet is a frame:

```
u16 len      bytes after this field
u8  opcode
payload
```

All little-endian. Strings are `u8 length` plus UTF-8.

## Core opcodes

Client to server:

| Op | Name | Payload |
|---|---|---|
| `0x01` | HELLO | `str name` |
| `0x02` | MOVE | `u32 seq, f32 dx, f32 dy` |
| `0x03` | USE | `u32 seq` |
| `0x04` | LAYER | `u32 seq, u8 layer` |

Server to client:

| Op | Name | Payload |
|---|---|---|
| `0x81` | WELCOME | `u32 playerId, u32 tick, f32 x, f32 y, str name` |
| `0x82` | STATE | `u32 tick, u16 count, count * 13-byte records` |
| `0x83` | LEAVE | `u32 tick, u16 count, count * u32 id` |
| `0x84` | INFO | `u32 id, str name` |
| `0x85` | RESULT | `u32 seq, u16 outcome, u64 balance` |
| `0x86` | HOTSPOT | `u32 tick, f32 x, f32 y, f32 radius` |
| `0x87` | TICK_END | `u32 tick, u32 lastMoveSeq, f32 x, f32 y, u8 flags, u8 layer` |
| `0x88` | REJECT | `u8 opcode, u8 reason` |

`STATE_RECORD` is exactly 13 bytes: `u32 id, f32 x, f32 y, u8 flags`.
`STATE_MAX_RECORDS` is 4000. `LEAVE_MAX_IDS` is 16000.

Extension opcodes `0xA0` to `0xFF` are reserved for the game. The bots only
speak the core.

## Handshake datagrams

All datagrams are little-endian, at most 1,400 bytes, and begin with a 1-byte
kind.

| Kind | Name | Body | Direction |
|---|---|---|---|
| `1` | HELLO | `u64 nonce`, zero-padded to at least 32 bytes | Client to server |
| `2` | CHALLENGE | `u64 nonce, u64 cookie` (17 bytes) | Server to client |
| `3` | CONNECT | `u64 nonce, u64 cookie` (17 bytes) | Client to server |
| `4` | ACCEPT | `u64 nonce, u32 session` (13 bytes) | Server to client |
| `5` | DATA | header plus reliable and unreliable frames | Both |
| `6` | BYE | `u32 session` (5 bytes) | Both |

The server must answer HELLO with **fewer bytes than the HELLO datagram** and
allocate no session state yet. A spoofed source cannot amplify traffic or
allocate sessions. The cookie is stateless and bound to the client IP and port.

## DATA datagram

Fixed header is 21 bytes:

```
kind             u8   = 5
session          u32
ack              u32
tick             u32
rel_next         u32
seg              u8
nseg             u8
nrel             u16
then nrel * (u32 seq, u16 len, bytes)
then unreliable frames to the end
```

Offsets: `nseg` at byte 18, `nrel` at bytes 19 and 20. `DATA_HDR = 21`,
`REL_MAX = 1300`, `DGRAM_MAX = 1400`, `REL_HDR = 6`.

Semantics:

- `ack`: the next reliable sequence number the sender expects from its peer.
  Everything below `ack` has arrived.
- `rel_next`: the sender's own next reliable sequence number. Everything below
  `rel_next` has been sent at least once, so the receiver can detect a missing
  message even if the datagram carrying it was lost.
- Sequence numbers start at 1. The client sends `tick` 0.
- A server's datagrams for one tick are numbered `seg = 0..nseg`. The first
  datagram a client sees for a tick fixes `nseg`. The client buffers the tick
  until all parts arrive or a newer tick appears, then releases them in order.
- Every server DATA datagram counts as a segment of the tick it names. A
  datagram sent outside a tick's snapshot (an immediate ack, a resend, a
  reliable frame between ticks) must name a tick whose snapshot has already
  been sent in full (the last one, or 0 before the first) and carry no
  unreliable frames. Otherwise clients release that tick early and drop its
  real STATE and TICK_END.
- Zero padding: an unreliable frame with `len == 0` terminates parsing. This
  allows equal-size segments for UDP GSO.
- Packet loss on the official box is about 2 datagrams per million. Reliable
  messages must be resent cleanly.

## Tick rules

- One counter for the whole server. It starts at **0** when the server starts
  and increments every 50 ms at 20 Hz.
- Every port and every player sees the same counter.
- The hotspot path is indexed by the tick, with period `k` covering ticks
  `[1200k, 1200(k+1))`. A counter that starts anywhere else puts the hotspot in
  the wrong place for the bots.
- Everything a tick sends carries that tick's number: STATE, LEAVE, HOTSPOT,
  TICK_END, and the DATA header `tick`. `WELCOME.tick` is the tick the player
  joined on.
- Per player, per tick T: that tick's reliable frames, then the STATE records
  for T, then `TICK_END(T)`. Positions are after tick T's movement.
- `TICK_END` ticks only go up. A tick lost on the unreliable lane is skipped.
- The bots only count a STATE record for the tick its TICK_END closes. A record
  labelled with another tick, or arriving after TICK_END(T), counts as a
  visibility miss.

## Reliable lane

- Every frame except STATE and TICK_END is reliable.
- Reliable messages are groups of whole frames, at most 1,300 bytes.
- Resend after 250 ms (5 ticks). Clients ack at least every 100 ms when needed.
- Ordered delivery. The receiver buffers out-of-order messages and delivers
  contiguous ones.
- The client sends at least one datagram per second (an empty DATA is valid).
- Sessions time out after 5 seconds of silence.
- Cap the unsent reliable backlog at 512 KB and disconnect.
- Make message handling idempotent by sequence because a late ack can cause a
  duplicate delivery.

## Movement

- Speed is 100 units per second, so 5 units per tick.
- The server normalizes the direction vector. `0,0` means stop.
- The direction stays in effect until the next MOVE.
- Positions are f32. The bots check exact movement, so normalize and multiply
  in the same order as the reference, and keep f32 behavior.
- `step_pos` moves by 5 units and handles the world bounds as the reference
  does.

## Hotspot

SplitMix64:

```go
func nextU64(state *uint64) uint64 {
    *state += 0x9E3779B97F4A7C15
    z := *state
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
    z = (z ^ (z >> 27)) * 0x94D049BB133111EB
    return z ^ (z >> 31)
}

func f64(state *uint64) float64 {
    return float64(nextU64(state)>>11) * (1.0 / float64(uint64(1)<<53))
}
```

Period 0: draw `u` then `v`. With an open map:
`x = 500 + 9000*u`, `y = 500 + 9000*v`.

Later periods: draw one angle `a = 2*pi*f64()`, jump exactly 3,000 units from
the previous position, and reflect into the box `[500, 9500]` on each axis:

```
span = 9500 - 500
t = mod(v - 500, 2*span)
if t > span { t = 2*span - t }
reflected = 500 + t
```

The next position is `(reflect(x + cos(a)*3000), reflect(y + sin(a)*3000))`.
With no terrain map, the first draw always stands. Radius is 200 units. The
hotspot moves every 1,200 ticks (60 seconds). Announce it on join and whenever
it moves.

## USE odds

Cooldown is 20 ticks (1 second). The answer must arrive within 2 ticks.
Outcomes and weights:

| Outcome | Weight | Reward |
|---|---|---|
| common | 600 | 1 |
| uncommon | 250 | 5 |
| rare | 100 | 25 |
| epic | 40 | 100 |
| legendary | 9 | 1000 |
| mythic | 1 | 10000 |

Total weight is 1000. Cumulative thresholds: 600, 850, 950, 990, 999, 1000.
The balance is a running `u64` and must be exact. A USE before the cooldown
gets `REJECT(0x03, 15)`.

## Layers and terrain

The approved v1 scope has no terrain map, so every cell allows layer 0 only.
Still implement the layer rules because the bot tests them:

- `LAYER` to a layer the current cell does not allow, or `layer >= 4`, gets
  `REJECT(0x04, 16)`.
- `LAYER` to a layer that is allowed but locked for this player gets
  `REJECT(0x04, 17)`.
- If both apply, reason 16 wins.
- Switching to the current layer is a no-op.
- With no terrain map, the player stays on layer 0, and TICK_END `layer` is 0.

## Bot conformance gate

`tide-bot --mode check --count 200 --secs 120` prints 19 rows and exits non-zero
if any is not PASS.

| Check | Pass condition |
|---|---|
| Terrain map valid | Passes at startup; open map is valid |
| Players connected | At least 99 percent welcomed |
| Tick timing | Jitter p95 < 50 ms, p99 < 100 ms |
| 20 ticks a second | At least 85 percent of expected tick slots |
| Missed ticks + drops | Combined < 0.5 percent |
| Input latency | p95 < 100 ms, p99 < 150 ms |
| Visibility | At least 99.9 percent of near and far checks |
| Nobody beyond 155 units | At most 0.01 percent of records too far |
| Positions exact | At most 0.2 percent wrong or one failure |
| Movement exact | Same tolerance |
| Move acks | Same tolerance |
| Hotspot position | Same tolerance |
| Hotspot announced | Same tolerance |
| USE balances exact | Same tolerance |
| USE answered in 2 ticks | Same tolerance |
| USE answered within 2 s | Same tolerance |
| Too-early USE rejected | Same tolerance |
| Layer switches exact | Same tolerance |
| Terrain respected | Same tolerance |
| Illegal LAYER rejected | Same tolerance |
| LAYER reject reasons | Same tolerance |
| Legal actions accepted | At most 1 percent or 2 unexpected rejects |
| Valid frames and datagrams | Zero protocol violations |
| USE odds within 5 sigma | Only judged when there are enough samples |

Traffic limits: 100 KB and 100 datagrams per player per second.

One subtlety: the bot uses `--mode check`, which internally becomes a hold of
200 bots for 120 seconds after a warmup. It waits for 99 percent of players to
be welcomed, then settles for 10 seconds before judging. If no bot gets a
WELCOME within 30 seconds, it exits immediately.

## Gotchas that will cost a day each

1. **HELLO amplification.** Reply with fewer bytes than the HELLO datagram and
   do not allocate a session until a valid CONNECT.
2. **Tick stamping.** An ack or resend outside the snapshot must name the last
   completed tick and carry no unreliable frames.
3. **Segment buffering.** The first datagram for a tick fixes `nseg`. Sending
   the snapshot across several datagrams requires exact `seg` and `nseg`.
4. **STATE ordering.** Reliable frames, then STATE, then TICK_END. A STATE
   labelled with the wrong tick counts as a visibility miss.
5. **Sequence semantics.** `ack` is the next expected, not the last received.
   Off-by-one here causes permanent resend loops.
6. **Open map layers.** Even with no terrain, LAYER 1 and above must be
   rejected with reason 16.
7. **Hotspot seed.** The server must read `HOTSPOT_SEED` and start its tick
   counter at 0. The bot is given the same seed.
8. **Port range.** Bind `PORT..PORT+15` with the same session logic on every
   port. The bot shards players across all 16 ports.
