# Xenofauna extension contract v3

This file defines the game extension frames that sit on top of the core
protocol in `CONTRACT.md`. The core bytes are unchanged: extension frames use
the same envelope (`u16 frame length, u8 opcode, payload`), and core
conformance never depends on them.

v3 is client-driven. A session becomes a game session only by sending
`0xA0 GAME_HELLO`. Core-only sessions, including the official benchmark bots,
send no extension frames and receive none. The server always runs the species
simulation and the beacon; the per-viewer species, codex, beacon, and
first-discoverer sends go only to game sessions.

The server does not detect or special-case bots. The opt-in is a normal game
action available to every connection. This is the Tidepool pattern: bots never
send `CAST`, so they never receive `FISH`, but the server code is identical for
any client that casts. A bot that sends `GAME_HELLO` and `SCAN` gets the same
game as a human.

Opcodes:

- Client to server: `0xA0 GAME_HELLO`, `0xA3 SCAN`.
- Server to client: `0xA0 GAME_ACK`, `0xA1 SPECIES`, `0xA2 SCAN`, `0xA4 CODEX`,
  `0xA5 BEACON`, `0xA6 FIRST`.

All integers are little-endian. Records are packed with no padding.

## Rules

1. Extensions never replace a core frame. Core `USE` always returns the core
   `RESULT` or `REJECT 15`; it never scans. `SCAN` is the only scan action.
2. Extensions never mutate core state. They cannot move a player, change a
   tick, set a layer, or alter the core USE roll or balance.
3. A core-only session receives no extension frames and causes no per-viewer
   species, codex, or beacon work. The shared species simulation and beacon
   keep running, but the scored benchmark path pays no extension network cost.
4. A game session is any session that sends `GAME_HELLO`. The server never
   checks IP, port, name, timing, or behavior to decide whether to run the
   game.
5. The game simulation runs continuously, with or without a game session.
   Species state, beacon charge, the global first-scan bits, and the first
   discoverer callsigns persist. On rejoin the viewer gets a full beacon,
   codex, species, and first-discoverer snapshot.
6. Extension frames obey the traffic budget (100 KB and 100 datagrams per
   player per second). `0xA1` is unreliable at 5 Hz. `0xA2`, `0xA4`, `0xA5`,
   and `0xA6` are reliable. A scan card is sent at most once per second per
   game session. `0xA6` broadcasts only when a variant is first scanned on the
   server, at most nine times per run, plus one snapshot per `GAME_HELLO`.
7. The codex is per session. A disconnect loses that session's codex in v3.
   The beacon, the global first-scan bits, and the first discoverer callsigns
   are shared by all game sessions and survive a disconnect.

## 0xA0 GAME_HELLO (client to server)

Payload: empty.

Marks the session as a game session. Idempotent. The client sends it after
`WELCOME`. The server replies with `0xA0 GAME_ACK` on the reliable lane and
arms the full beacon, codex, species, and first-discoverer snapshot for the
next tick.

## 0xA3 SCAN (client to server)

Payload: 4 bytes.

```
u32 seq       client scan sequence, never 0
```

Requests one scan. The server processes at most one SCAN per game session per
20 ticks; earlier frames are ignored without a reply. The server picks the
nearest creature within 80 units of the scanner. It always replies with
`0xA2` on the reliable lane for an accepted SCAN, including the no-target
case. SCAN travels on a separate bounded input lane, so a scan flood can drop
scan requests but never MOVE or USE from any session.

## 0xA0 GAME_ACK (server to client)

Payload: 2 bytes.

```
u8 version    3
u8 flags      bit0 game active
```

Sent reliably after `GAME_HELLO`. A repeated hello is idempotent and re-acks.

## 0xA2 SCAN (server to client)

Payload: 11 bytes.

```
u32 seq       the SCAN sequence that triggered it
u16 entity    creature id, 0 when nothing is in range
u8  kind      0 grazer, 1 strider, 2 singer
u8  variant   0..2
u8  flags     bit0 first scan of this variant by this player
              bit1 third scan of this variant (studied)
              bit2 player was inside the hotspot radius
              bit3 first scan of this variant on the server
u16 beacon    current beacon charge after this scan, 0..1000
```

For an accepted SCAN with no creature in range, `entity=0`, `kind=0`,
`variant=0`, `flags=0`, and `beacon` is the current charge. Core `USE` never
produces a `0xA2`.

Beacon charge from a species scan: +1, plus +1 inside the hotspot, plus +5
when the player makes the first global scan of that variant. Charge never
decreases and saturates at 1000. Stage 2 (first contact) is permanent.

## 0xA1 SPECIES (server to client)

Payload: `u32 tick, u8 count, count * 14-byte record`, `1 <= count <= 64`.

```
u16 id        creature id, stable for the run, never 0
u8  kind      0 grazer, 1 strider, 2 singer
u8  variant   0..2
f32 x
f32 y
u8  state     0 drift, 1 flee, 2 pulse, 3 shock (visual only)
u8  face      turn angle, 0 = +x, 64 = +y; angle = face / 256 * 2*pi
```

Sent to a game viewer at 5 Hz when at least one creature is within 200 units.
More than 64 visible creatures are split into several frames in the same tick.

## 0xA4 CODEX (server to client)

Payload: `u8 count, count * 5-byte entry`, `0 <= count <= 9`.

```
u8  kind
u8  variant
u8  flags     bit0 scanned, bit1 studied (at least 3 scans)
u16 scans     scan count for this player, saturating at 65535
```

Entries are sorted by `kind`, then `variant`. Sent reliably on the viewer's
first tick and after every scan that changes the codex. This is a full
snapshot, never a delta.

## 0xA5 BEACON (server to client)

Payload: 4 bytes.

```
u16 charge    0..1000
u8  stage     0 below half, 1 at or above half, 2 first contact
u8  flags     bit0 first contact triggered this tick
```

Sent reliably on the viewer's first tick, immediately on a stage change or first
contact, and otherwise when charge changes at most every 0.5 s. Never more than
once per viewer per tick. Charge rises only from species scans. Stage 2 is
permanent for the run and marks the first-contact event.

## 0xA6 FIRST (server to client)

Payload: `u8 count, count * (u8 kind, u8 variant, u8 name length, name bytes)`,
`0 <= count <= 9`. Names are the cleaned core callsigns, 1 to 16 bytes.

The first scan of a variant on the server records the scanner's callsign as
that variant's first discoverer. On the tick a first discovery happens, the
server broadcasts a `0xA6` with one entry to every game session. On the first
tick after a `GAME_HELLO` (including a repeated hello), the server sends one
`0xA6` snapshot listing every recorded first discoverer in kind then variant
order, or `count=0` when none exist. Core-only sessions never receive it.

## Simulation and delivery

The species simulation runs at 20 Hz on the engine goroutine, with or without
a game session. Snapshots are batched at 5 Hz and sent only to game sessions.
`stepSpecies` and `beaconUpdate` keep the world moving; `sendView` gates every
extension frame on the viewer's opt-in. First-discovery broadcasts are encoded
once per tick and appended to each game viewer's reliable run. The core world,
hotspot, movement, visibility, and `USE` are unchanged.

Species state, beacon charge, the global first-scan bits, and the first
discoverer callsigns persist across disconnects. A rejoin receives the current
state rather than a reset, so a disconnect cannot farm a fresh beacon.

The forty creatures and their motion are unchanged from v1: 16 grazers, 14
striders, and 10 singers, seeded from the server seed. Their motion is
cosmetic and never changes a player position.

## Client behavior

The browser client always sends `GAME_HELLO` after `WELCOME`. Space sends
`SCAN` with a client sequence and a 1.05 s local cooldown. Core `USE` stays on
`E`. The client accepts a scan card only for its latest outstanding scan
sequence and shows a no-target hint when `entity=0`. The codex shows each
scanned variant's first discoverer callsign, and live first discoveries raise
a toast and a `world first` scan badge.

The HUD tracks personal beacon charge from scan flags, shows progressive
survey directives, and offers synthesized WebAudio cues with an `M` mute
toggle. `R` opens an expedition field report with current codex, beacon, and
first-discovery data, rendered locally to a PNG or copied as text. All of
these are browser-only; they add no frames and no server work beyond the
existing extension path.

The official bots never send `GAME_HELLO`, so they never receive any of these
frames and never trigger the simulation.
