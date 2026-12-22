# Lantern Wars extension messages (v2)

The game layer on the wire, for locked design v2. The server implements from this file.

- **Client:** `web/team.js` already decodes all of it. `wireLayer` is the game. `mockLayer` plays the same rules locally, only with `?mock=1`.
- **Shared rules:** `web/rules.js`. The server ports that file exactly (see "Shared rules" below).
- **Framing:** the core one: `u16 len, u8 opcode, payload`, little-endian. A `str` is `u8 n` followed by n bytes of UTF-8.
- **Lane:** every message here rides the **reliable lane**.
- **Opcodes:** `0xA0` and up. Client to server and server to client are separate opcode spaces.

## The rules this spec keeps

1. **Nothing per tick on the wire.** No message here runs on a timer faster than 1 Hz. Only SHARE has a timer at all.
   - Hollows cost zero packets: both sides compute them from the seed.
   - Team, hush, carried count and streak ride the `flags` byte that STATE and TICK_END already carry.
2. **Nothing broadcast to a crowd per USE.**
   - A USE answers one player: CATCH.
   - The crowd hears about banking at most once a second, as three numbers (SHARE).
   - The only per-USE message to others is SHOWOFF. It needs an epic or better catch, and it goes only to players within 50 units, at most 16 of them.
3. **Same code path for bots.** Bots send no AIM. Their USE is judged by the same function with the fallback values (see "The catch").
4. **USE odds stay frozen.** Skill pays out in points, never in rarity. The core `RESULT.outcome` roll is untouched.

## The flags byte (STATE records and TICK_END)

Zero extra bytes. The server writes it when any of these fields changes.

| Bits | Meaning |
|---|---|
| 0-1 | Team + 1: `1` amber, `2` jade, `3` violet (`0` = not assigned yet) |
| 2 | Hushed |
| 3-5 | `min(carried, 7)` |
| 6-7 | Streak tier: `min(3, floor(streak / 3))` |

The client uses it for:
- the team colour
- the dimmed lantern of hushed players
- the orbiting spirits and glow on others
- the flame height on others

## Client to server

| Op | Name | Payload | Bytes | When |
|---|---|---|---|---|
| `0xA0` | AIM | `u32 releaseQ, u8 wisp, u8 flags` | 6 | Right before every USE the player times. `releaseQ` = the client's tick estimate at release, in quarter ticks. `wisp` = the wisp's beat offset (`id % 20`, or `id % 40` in practice). `flags` bit 0 = practice. |
| `0xA1` | HUSH | `u8 on` | 1 | On J down (1) and J up (0). |
| `0xA2` | FLARE | none | 0 | On K. |
| `0xA3` | PASS | none | 0 | On U. |
| `0xA4` | PING | `u8 kind` | 1 | On H. `0` = here, `1` = help (double tap). |
| `0xA5` | BOARD_REQ | none | 0 | When the map opens. |
| `0xA6` | LOST | `u8 mode, u32 id` | 5 | `mode 0` take: the player walked within 40 units of a Lost one. `mode 1` deliver: the player stands at a brazier while leading it. See "The Lost". |

Limits:
- AIM: at most one pending per player. A second AIM before a USE replaces the first.
- HUSH: at most 4 a second; extra ones are dropped.
- PING and BOARD_REQ: at most one every 2 s. Otherwise REJECT reason 22.

## Server to client

| Op | Name | Payload | Bytes | To whom, when |
|---|---|---|---|---|
| `0xA0` | NIGHT | `u8 team, u32 night, u32 dawnTick, u32 goal` | 13 | The player, right after WELCOME, and again after every DAWN. |
| `0xA1` | CATCH | `u32 seq, u8 verdict, u8 outcome, u8 streak, u16 points, u8 carried, u16 carriedPts` | 12 | The player, right after the RESULT for that USE. |
| `0xA2` | CARRY | `u8 reason, u8 n, u16 pts, u32 other` | 8 | The player, when carried changes for any reason but a catch, a bank or a Hollow. |
| `0xA3` | BANK | `u32 id, u8 n, u16 pts, f32 x, f32 y` | 15 | The banker. |
| `0xA4` | SHARE | `u32 tick, u32 amber, u32 jade, u32 violet, u32 goal, u8 state` | 21 | Everyone, once a second, only if a number changed. |
| `0xA5` | BEACON | `u8 n, n × (u8 slot, f32 x, f32 y, u8 team, str name)` | varies | The full list to a joining player. One entry to everyone when a beacon is lit or flips. |
| `0xA6` | DAWN | `u32 night, u8 winner, u8 amber, u8 jade, u8 violet, u32 nextDawnTick` | 12 | Everyone, at dawn. |
| `0xA7` | CAUGHT | `u32 id, f32 x, f32 y, u8 n, u16 loot, u8 hollow` | 16 | The victim, plus players within 155 units of the drop. |
| `0xA8` | PICKUP | `u16 loot, u32 id` | 6 | Players within 155 units of the loot. |
| `0xA9` | FLARE | `u32 id, f32 x, f32 y` | 12 | Players within 155 units of the flare. |
| `0xAA` | PING | `u32 id, f32 x, f32 y, u8 kind` | 13 | Teammates within 1,500 units, the pinger included. |
| `0xAB` | TRAIL | `u32 jumpTick, f32 x, f32 y` | 12 | Everyone, at `jumpTick - 200`. Also to a player who joins between then and the jump. |
| `0xAC` | FIRST | `u8 team, u8 left` | 2 | Everyone, when First Light is claimed (`left = 10`) and when it runs out (`left = 0`). |
| `0xAD` | SHOWOFF | `u32 id, u8 outcome, f32 x, f32 y` | 13 | On a catch with outcome >= 3 (epic or better), to players within 50 units (at most 16). |
| `0xAE` | BOARD | `u8 n, n × (u32 id, str name, u8 team, u32 banked, u16 catches, u16 perfects, u8 best)` | varies | Answer to BOARD_REQ: the top 10 tonight by banked, then the asker if they are not in it. |
| `0xB0` | LOST | `u32 player, u32 lost, u8 mode, u16 points` | 11 | The player, when a LOST take is accepted (`mode 0`, `points` 0) or a delivery scores (`mode 1`). |
| `0xAF` | HUNT | `u8 k, u8 mode, u32 target, f32 x, f32 y` | 14 | Players within 400 units of Hollow `k`, when it starts a chase (`mode 1`, `target` = player id), gives up (`mode 2`, back to its path) or rejoins its path (`mode 0`), and every 20 ticks during a chase as a resync. `x, y` = its position now. |

Field values:
- CATCH `verdict`: `0` miss, `1` good, `2` perfect.
- CATCH `streak`: the streak after this catch.
- CATCH `carried` and `carriedPts`: the totals after this catch.
- CARRY `reason`: `0` FADE, `1` PASS_OUT, `2` PASS_IN, `3` FLARE, `4` PICKUP.
- CARRY `n` and `pts`: the new carried count and carried points.
- CARRY `other`: the teammate for a pass, otherwise 0.
- SHARE `state`: `0` filling, `1` lit (the bar is full; banking still scores for players and the board, but not toward the bar).
- BEACON `team`: `255` removes the slot.
- DAWN `winner`: a team, or `255` on a tie.
- Player-facing `best`: `255` = nothing caught yet. The client shows it as "-".

New REJECT reasons (`0x88`):

| Reason | Meaning |
|---|---|
| 20 | PASS with nothing carried or no teammate within 50 units |
| 21 | FLARE with fewer than 3 carried |
| 22 | PING or BOARD_REQ too fast |
| 23 | LOST refused (see "The Lost" for the checks) |

## Shared rules (port `web/rules.js` exactly)

### Hash

Every seeded thing uses one u32 hash.

```rust
const SEED: u32 = 0x4c41_4e54; // "LANT", the map seed, fixed
fn mix(mut x: u32) -> u32 {
    x ^= x >> 16; x = x.wrapping_mul(0x7feb_352d);
    x ^= x >> 15; x = x.wrapping_mul(0x846c_a68b);
    x ^= x >> 16; x
}
fn hash(a: i32, b: i32, c: i32) -> u32 { mix((a as u32) ^ mix((b as u32) ^ mix((c as u32) ^ SEED))) }
fn u01(a: i32, b: i32, c: i32) -> f64 { hash(a, b, c) as f64 / 4_294_967_296.0 }
```

Use `f64` for all path math below. Tiny float differences between JS and Rust do not matter: only the server decides catches and banks. The client only draws.

### Braziers (625 of them, one per 400 x 400 unit cell)

- Brazier site of grid cell `(gx, gy)`, for `gx, gy` in `0..25`, in tiles:
  `i = gx*16 + 4 + floor(u01(gx, gy, 1) * 8)`, `j = gy*16 + 4 + floor(u01(gx, gy, 2) * 8)`
- In world units: `((i + 0.5) * 25, (j + 0.5) * 25)`.
- Build the table of 625 once at start.
- Nearest brazier to `(x, y)`: check only the 3 x 3 grid cells around `(floor(x/400), floor(y/400))`.
- **Festival brazier:** the brazier in the middle of each of the nine festival squares is a bank point, with every grid brazier rule (bank, safe zone, Lost delivery). The nine positions are (x, y) for x, y in {1500, 4500, 7500}. Include them in the nearest-brazier check: 634 bank points in all.

### Terrain

- `terrain.txt` in the submission root comes from `web/gen-terrain.mjs`, with the same `buildMap()` the client draws.
- Header `free 3`, `hotspot 2`. `3` marks the nine 4 x 4 cell hotspot plots (cells 58-61, 178-181, 298-301 on both axes), `1` is other open ground, `0` is blocked.
- Water and buildings are blocked (3.3% of cells). The map is connected and has no dead 10 x 10 windows.
- `run.sh` already passes it to the server.

### Hollows (72, zero packets)

```
HOLLOWS = 72, HUNTERS = 8, LEG = 200 ticks (hunters), PATROL_LEG = 300 ticks (patrollers)
hot(p) = the hotspot of period p (period = floor(tick / 1200)), from the core hotspot path

waypoint(k, L):
  if k < 8:                                    // hunter
    h = hot(floor(L * 200 / 1200))
    a = u01(k, L, 9) * 2π ; r = 60 + u01(k, L, 8) * 240
    return h + (cos a, sin a) * r
  q = k - 8 ; rx = q % 8 ; ry = floor(q / 8)    // patroller: an 800 x 800 box in the middle of its 1250 x 1250 region
  return (rx*1250 + 225 + u01(k, L, 8)*800, ry*1250 + 225 + u01(k, L, 9)*800)

pos(k, tick):
  leg = (k < 8) ? 200 : 300
  off = (k < 8) ? 0 : floor(u01(k, 0, 7) * 300)
  t = tick + off ; L = floor(t / leg) ; f = (t % leg) / leg ; s = f*f*(3 - 2f)
  return lerp(waypoint(k, L), waypoint(k, L+1), s)
```

- Patrollers drift slowly: at most 4.8 units a tick, under the player's 5.
- Hunters converge on the Great Spirit. In the last leg before a jump they need the next spot, which is why TRAIL goes out 200 ticks early.

**The chase** (a Hollow that sees your light comes after you):
- A Hollow on its path notices the nearest player within `SIGHT = 170` units whose lantern is lit: not hushed, and not within `SAFE` of a brazier or beacon. It does not need the player to carry anything. Not while stunned, sated, or within `NOTICE_COOLDOWN = 100` ticks of rejoining its path.
- Chasing, it moves straight at its target each tick at `CHASE_SPEED = 4.2` units (`4.6` if the target carries 5 or more). The player walks 5, so a player who keeps moving gets away.
- It gives up (mode 2) when the target is more than `GIVEUP = 290` away, hushes, reaches safety, or after `CHASE_TICKS = 300`. It then goes straight back to where its path is now at `RETURN_SPEED = 4.8`, and rejoins the path (mode 0) when within one step.
- A chasing or returning Hollow uses its chase position for the catch check and for flares (stun freezes it in place).
- Cost: one HUNT per mode change plus a resync every 20 ticks per chasing Hollow, to nearby players only. Hollows on their paths stay zero packets.
- Reference: `client web/team.js` (`hollowAt`, the chase block in the mock tick) and the constants in `web/rules.js`.

**Catch check:** every tick, after movement. Compute the 72 positions once, put them in a coarse grid (100-unit cells), and test each eligible player against the 3 x 3 cells around them.

A player is eligible when:
- they carry at least 1, and
- they are not hushed, and
- they are not within `SAFE = 60` units of a brazier or of any beacon, and
- they are not in their **grace** (below).

A Hollow `k` catches an eligible player when:
- `dist(pos(k), player) < reach`, with `reach = 12 + 3 * min(carried, 10)` (21 to 42 units), and
- `k` is not stunned and not sated.

On a catch:
- Everything carried drops as **loot** at the player's position. The streak resets to 0.
- Hollow `k` is **sated** for 100 ticks.
- Send CAUGHT.
- At most one Hollow catches a player per tick.
- The player gets a **grace** of `GRACE_TICKS = 100` (5 s): caught at tick `T`, they cannot be caught again before `T + 100`. During it no Hollow notices them, and one already chasing them gives up (mode 2), as if they were hushed. They can still do everything else. It starts at 0 on join. No message: the client counts from CAUGHT.

**Loot:**
- It lasts `LOOT_TICKS = 600`.
- Any player who walks within `LOOT_R = 15` units picks it all up (CARRY reason PICKUP to them, PICKUP to the area).
- The dropper cannot pick it up for the first `LOOT_OWNER_LOCK = 100` ticks.
- `loot` is a u16 id that wraps.

### The catch (pulse judging, O(1) per USE)

- A wisp's beat: `phase = (tick + wisp) % 20`. The beat is at phase 0. Wisps are client only; the server never sees them.
- Judge, with `releaseQ` in quarter ticks:

```
judge(releaseQ, wisp, period):
  P4 = period * 4
  d = (releaseQ + wisp*4) mod P4        // u64, no overflow
  dist4 = min(d, P4 - d)
  return dist4 <= 4 ? PERFECT(2) : dist4 <= 12 ? GOOD(1) : MISS(0)   // within 1 tick, within 3 ticks
```

When the USE arrives at server tick `T`, take the player's pending AIM (or none).

**Latency allowance.** The client stamps the release on its own tick estimate, which runs about one RTT behind the server by the time the USE lands.
- Keep a per-player `lag` (ticks), starting at 4.
- `late = T - releaseQ / 4` (in ticks).
- If `-1 <= late <= clamp(ceil(lag) + 2, 2, 10)`: accept `releaseQ`, then `lag = lag * 0.8 + late * 0.2`.
- Otherwise: use `releaseQ = T * 4`.

**Practice.** AIM flag bit 0 means period 40 (the tutorial's half-speed beat). Honour it only for the player's first 3 USEs since joining; after that, judge with period 20.

**Bots and no AIM.** Use `releaseQ = T * 4`, `wisp = 0`, period 20. This is the same function.

**On a REJECT 15** (USE before cooldown): discard the pending AIM.

**Points:**

```
RARITY = [1, 2, 4, 8, 20, 50]                  // by RESULT.outcome
points = 0 if miss, else
  round(RARITY[outcome] * (perfect ? 2 : 1) * min(3, 1 + 0.25*streakBefore)
        * (within 100 units of the hotspot ? 1.5 : 1) * (team holds First Light ? 2 : 1))
```

- The streak after a catch: perfect +1, good unchanged, miss 0.
- A good or perfect catch adds `{outcome, points}` to the player's carried list. A miss adds nothing.
- Then send CATCH. If the outcome >= 3, also send SHOWOFF.

### Carry, bank, hush, flare, pass

**Carried spirits do not score.** Each one keeps the points it was caught with.

**Bank** (checked every tick for players who carry, using the brazier table):
- Banking happens within 55 units of a brazier, or within 55 units of one of the player's own team's beacons. (55 covers a brazier's stone plaza, which reaches about 53.)
- All carried points go to:
  - the player's `banked` tonight
  - their team's share of the current Great Spirit (if `state = 0`)
  - the player's contribution to this fill (for the beacon name)
- Send BANK.

**Hush** (HUSH on):
- Sets flags bit 2. The player can't be caught by Hollows.
- Every 100 ticks of continuous hush, the lowest-point carried spirit fades (CARRY reason FADE).
- Movement speed does not change. The client dims the lantern and stops wisps fleeing.

**Flare** (needs 3 or more carried):
- Burns the 3 lowest-point carried spirits.
- Stuns every Hollow within `FLARE_R = 50` units for `STUN_TICKS = 60`.
- Resets the streak of every non-teammate within 50 units. The reset shows in their next CATCH.
- Send CARRY reason FLARE to the player, and FLARE to the area.

**Pass:**
- All carried spirits move to the nearest teammate within 50 units.
- The passer gets CARRY PASS_OUT (`n = 0`); the teammate gets CARRY PASS_IN.
- If the teammate is within 55 units of a brazier, they bank at once (BANK to them).
- Otherwise REJECT 20.

### The night's acts (zero bytes)

Nights are tick-aligned: `night = floor(tick / 36000)`. The act comes from the tick alone, `rules.actOf(tick)`. It needs no packet, and every client changes act on the same tick.

| Act | When (fraction of the night) | Server rule |
|---|---|---|
| 0 Dusk | `< 0.2` | Only Hollows with `hollowAwake(k, 0)` exist: patrollers with `k % 3 == 0` (21 of them). The hunters sleep. Skip the others in the position and catch checks. |
| 1 The witching hour | `0.2` to `0.8` | Every Hollow walks. Catch points x2: `points(..., act)` multiplies by `ACT_MUL[act]`. |
| 2 The chorus | `>= 0.8` | The Great Spirit can be caught: AIM `wisp = 255`. |

How the server judges a chorus catch:
- **Valid only if** the act is 2, the player is within `CHORUS_R = 160` of the hotspot, and the share `state` is 0.
- **Timing:** judged with beat offset 0, i.e. `judge(releaseQ, 0, BEAT)`.
- **Points:** `chorusPoints(verdict, gathered) = round(3 x (2 if perfect) x min(3, 1 + 0.1 x (gathered - 1)))`, where `gathered` = players within 160 of the hotspot.
- **Result:** it becomes a carried spirit with the core outcome, like any catch.
- **Cost:** one count of players near the hotspot per chorus USE, which the server already has from its grid.

### Village requests (zero bytes)

Each village (a brazier cell with feature `VILLAGE`) wants one spirit rarity tonight: `villageWant(gx, gy, night)`. The weights are 30% common, 30% uncommon, 25% rare and 15% epic, and the choice changes every night.

**When banking:** if the bank happens at a village's own brazier (not at a beacon), each carried spirit of the wanted rarity counts twice. Use `requestBonus(feat, x, y, night, carried).extra`, added to the BANK points.

**Client side:** the client works out the same numbers itself for the HUD, the map and the thank-you toast.

**Cost:** one feature lookup per bank.

### The Lost

A Lost one is any player who has never sent a game message (`0xA0` to `0xA6`). Such players keep team bits `0` in the flags byte. That is how every client tells them apart, at zero extra bytes. Today these are the bots.

- **Assigning teams:** give a player a team on their first game message, not at WELCOME. A real client sends `HUSH 0` right after joining, which wakes it.
- **Client side:** the following, drawing and Hollows taking Lost ones are all client-side. The server never moves a Lost one.

The server judges two cheap things.

**LOST mode 0 (take).** Accept only if:
- `id` is online and is a Lost one
- it was not delivered tonight (a per-night bitset by player slot)
- it is not already led by anyone
- the taker leads fewer than `LOST_MAX = 3`
- the taker is within `LOST_TAKE_R = 60` units of its current position

When accepted:
- Store `{ leader, takeTick, takeX, takeY }` for that slot.
- Reply LOST `mode 0`.

**LOST mode 1 (deliver).** Accept only if:
- the slot's leader is the sender
- the sender is within `BANK_R = 55` of a brazier
- `takeTick + 100 <= tick <= takeTick + 3600`
- the brazier is at least `LOST_MIN_TRAVEL = 150` units from `takeX, takeY`, so the player really walked it in

When accepted:
- Add `LOST_PTS = 5` to the player's banked score and to the team share, exactly as a bank.
- Mark the slot delivered for the night.
- Reply LOST `mode 1` with the points.

**Refusals** are REJECT 23.

**Expiry and reset:** a lead record expires after 3,600 ticks or when either player leaves. Dawn clears the delivered bitset.

**Known limit:** the client shows a Hollow scaring off a Lost one that you lead, but there is no message for it, so the server keeps that lead until it expires (3 minutes) or either player leaves. Until then it still counts towards `LOST_MAX = 3`, and a fourth take can be ignored. Fixing it needs a new message, left for later.

**Cost:** one hash lookup and one distance check per message. A player sends at most a few a minute. No per-tick work.

### The Great Spirit, beacons, First Light, dawn

- **Great Spirit:** sits at the hotspot. Each hotspot period is a new Great Spirit: shares go back to 0 and `state` to 0.
  - `goal = max(300, 4 * players online who have sent a game message)`, fixed at the start of each period. The Lost don't count. It is sent in NIGHT and SHARE.
- **Beacon:** when the three shares together reach `goal`, `state` becomes 1 and the top team lights a beacon at the hotspot.
  - If a beacon is already within 600 units, that slot flips to the new team.
  - Otherwise the beacon takes the next free slot (at most 30 a night).
  - `name` = the player of the top team who banked the most into this fill.
  - Send one BEACON entry to everyone.
- **First Light:** after each jump, the first player within 100 units of the new spot claims it for their team.
  - The team's next 10 good or perfect catches score x2.
  - Send FIRST with `left = 10` on the claim and `left = 0` when used up.
  - Checking: one spatial query around the spot per tick, only until claimed.
- **TRAIL:** at `jumpTick - 200` (10 s), send the next spot to everyone, and to anyone who joins before the jump.
- **Night:** 36,000 ticks (30 min), aligned to tick 0. `night = floor(tick / 36000)`.
- **Dawn:** the team with the most beacons wins.
  - Send DAWN.
  - Clear all beacons and every player's `banked`, catches, perfects and best.
  - Send NIGHT again to every player.
- **Teams:** assign on join to the team with the fewest online players (ties: lowest index), and keep that team until the player leaves.

## Reference values (check the port against these)

From `web/rules.js` in Node:

| Call | Result |
|---|---|
| `hash(1, 2, 3)` | `539753059` |
| `hash(-5, 7, 0)` | `4046269632` |
| `siteTile(0, 0)` / `siteTile(24, 24)` | `(8, 6)` / `(393, 393)` |
| `pos(10, 1000)` (patroller) | `(3344.692, 401.896)` |
| `pos(3, 1000)` with `hot(p) = (5000 + 10p, 4000)` | `(5119.341, 4134.821)` |
| `judge(80, 0, 20)`, `judge(87, 0, 20)`, `judge(92, 0, 20)`, `judge(93, 0, 20)`, `judge(148, 3, 20)` | `2, 1, 1, 0, 2` |
| `points(outcome 5, perfect, streak 4, inner, first)` | `600` (the most is 900, so u16 fits) |

## Server cost

| Feature | Cost |
|---|---|
| Lantern view, fog, wisps, decor, tutorial, juice | none (client) |
| AIM and judge | 6 bytes in, a few integer operations per USE (at most 1 a second per player) |
| Hollows | 72 positions per tick, then a 3 x 3 grid lookup for loaded, unhushed players only |
| Bank check | a 3 x 3 brazier table lookup per tick for players who carry |
| Team, hush, carried, streak | 0 bytes (the flags byte) |
| HUSH, PING, FLARE, PASS | one tiny message per press, to one player or a small area |
| LOST | 5 bytes in, 11 back, a few a minute per player; no per-tick work |
| SHARE | 21 bytes a second to each player, only when it changed |
| BEACON, TRAIL, FIRST, DAWN | one small broadcast per event (each about once a minute or rarer) |
