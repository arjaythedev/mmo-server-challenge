# Xenofauna extension contract v1

This file freezes the game extension frames that sit on top of the core
protocol in `CONTRACT.md`. The core bytes are unchanged: extension frames use
the same envelope (`u16 frame length, u8 opcode, payload`), and core conformance
never depends on them.

- Server to client opcodes: `0xA1`, `0xA2`, `0xA4`, `0xA5`. `0xA3` and `0xA6`
  are reserved for later ping and emote work.
- No client to server extension in v1. A scan is the core `USE` frame.
- All integers are little-endian. Records are packed with no padding.

## Rules

1. Extensions never replace a core frame. `USE` always gets the core `RESULT`
   (or `REJECT 15`); `0xA2` is an additional scan card.
2. Extensions never mutate core state. They cannot move a player, change a
   tick, set a layer, or alter the core USE roll.
3. Extension frames are ignored by the official bots. They still obey the
   traffic budget (100 KB and 100 datagrams per player per second).
4. `0xA1` is unreliable, at most once every 4 ticks (5 Hz). `0xA2`, `0xA4` and
   `0xA5` are reliable and are sent only on join or on a change.
5. A creature or beacon that is out of view is not sent. The client expires
   creatures it has not seen for 1 second.

## 0xA1 SPECIES: creature snapshots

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

Sent to a viewer at 5 Hz when at least one creature is within 200 units of the
viewer. More than 64 visible creatures are split into several `0xA1` frames in
the same tick. The 14-byte record is also the client's interpolation unit: a
creature moves at most 8 units per second in `drift` and at most 60 units per
second in `flee`.

## 0xA2 SCAN: scan card

Payload: 11 bytes.

```
u32 seq       the USE sequence that triggered it
u16 entity    creature id
u8  kind
u8  variant
u8  flags     bit0 first scan of this variant by this player
              bit1 third scan of this variant (studied)
              bit2 player was inside the hotspot radius
              bit3 first scan of this variant on the server
u16 beacon    current beacon charge after this scan, 0..1000
```

The server picks the nearest creature within 80 units of the scanner. If none
is in range, the scan is environmental: core `RESULT` only, no `0xA2`.
A rejected `USE` (cooldown) produces core `REJECT 15` and no `0xA2`.

Beacon charge from a species scan: `+1`, plus `+1` inside the hotspot, plus
`+5` when the player makes the first global scan of that variant. Charge never
decreases and saturates at 1000.

## 0xA4 CODEX: codex snapshot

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

## 0xA5 BEACON: shared beacon

Payload: 4 bytes.

```
u16 charge    0..1000
u8  stage     0 below half, 1 at or above half, 2 first contact
u8  flags     bit0 first contact triggered this tick
```

Sent reliably on the viewer's first tick and whenever charge or stage changes,
at most once per viewer per tick. Charge rises only from species scans. Stage 2
is permanent for the run and marks the first-contact event.

## Server-side species behavior (v1)

Forty creatures exist for the whole run: 16 grazers, 14 striders, 10 singers.
Their motion is cosmetic: no player position is ever changed by a creature.

- Grazers drift toward the hotspot in loose herds. One grazer starts beside
  the lander so a new player has something to scan without walking first. If a
  player that is moving comes within 25 units, the herd scatters for 120 ticks.
- Striders hold near their anchor. If any player comes within 60 units, they
  flee directly away for 90 ticks.
- Singers orbit the current hotspot and pulse. A scan makes them pulse faster
  for 60 ticks. Their shock is a client light ripple, never a push.
- When the hotspot moves, grazers and singers drift toward the new position.

The simulation runs at 20 Hz on the engine goroutine; snapshots are batched at
5 Hz. Random draws come from a SplitMix64 stream seeded with the server seed so
a restart on the same seed replays the same creatures.
