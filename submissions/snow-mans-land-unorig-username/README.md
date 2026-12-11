# Snow Man's Land

*No man's land? Snow man's land.*

A snowy paint war for the MMO Server Challenge. Four teams fight over one big snowfield. Your footsteps and your snowballs paint it your team's colour. On top of the paint sits Chiller Queen, a rock-paper-scissors game of Queens, Elves and Yetis with four ways to win a round. The server is Rust over UDP, and the client is a hand-written browser game with no build step.

Status: the server runs the full Chiller Queen rules below and passes the conformance check. The Phase 1 engine scored 14,000 players in the official benchmark (Dec 8); send-path tuning is in progress (see "Honest state" below).

## How to play

**Teams**
- Team Candy Cane (vermillion)
- The Evergreens (bluish green)
- Team Yellow Snow (amber; you were warned)
- The Frostbites (royal blue)

The client paints colour only. Per-team patterns (stripes, chevrons, dots, rings) are planned, not built.

Pick one on the title screen. Anyone who doesn't pick, including every bot, is put on the team with the fewest players.

**Controls**
- Move: WASD or the arrow keys. Touch controls are planned, not built.
- Aim: the mouse.
- Throw: click or Space. Hold to keep throwing whenever the cooldown allows.
- Take your team's crown: C.

**Painting**
- Every tick, you paint the cell under your feet in your team's colour (the map is 400 x 400 cells of 25 units).
- A snowball splats your colour where it lands. The size is the USE roll: Flurry, Snowball, Packed Snowball, Boulder, Avalanche, and the 1-in-1,000 Snowmageddon, which repaints a 400-unit radius and shakes the screen.
- A throw lands at your aim (up to 120 units), else on the nearest enemy within 60 units, else 60 units away in a random direction.
- Stand still for 5 seconds and you become a snowman. Move to thaw.
- Your team's score is plain territory: the cells it has painted.

**Chiller Queen: Queen beats Elf, Elf beats Yeti, Yeti beats Queen**

Nobody can be stopped, slowed or moved in this game, so a "kill" is a status. You keep walking, but for a while you paint nothing and your throws do nothing.

| Role | How you become one | Beats | What your hit does to it |
|---|---|---|---|
| Elf | Everyone joins as one, and every round starts with all Elves | Yeti | **Wrap:** the Yeti turns back into an Elf |
| Yeti | Carry a present to within 50 units of the Yeti Pass while it has suits left. The present is spent | Queen | **Topple:** +1 crown for your team, and the Queen melts for 10 s |
| Queen | One per team: a volunteer (C) or a conscript | Elf | **Freeze:** the Elf is frozen for 3 s and drops any present it carries |

- A hit counts only against another team, and never against someone who is already out (frozen or melted). A melted Queen can't be toppled again until she thaws. Same-role and reverse hits only paint.
- While you are out you paint nothing, and a throw of yours that lands while you are out does nothing at all. Your USE still rolls and is still answered.
- **Unaimed throws** (every bot throw) hit the nearest enemy within 60 units, if your role beats theirs. A throw in a random direction hits nobody.
- **Aimed throws** that land within 80 units of you hit every enemy you beat inside the splat. One that lands further away only paints, so nobody can snipe from beyond a bot's reach. The browser client sends every throw aimed, so the 80-unit cap applies to every human throw: a faint ring around you marks the range, and past it the cursor ring turns dashed with a "too far" hint.
- **Your hits show.** When your throw freezes, wraps or topples someone, the browser flashes them white and floats a label over them: "FROZEN +10" (+30 on a carrier), "WRAPPED +100" or "TOPPLED +500", one label per splat ("FROZE x4 +40"). It also plays a sound and adds the merit to your Points at once. The browser works this out from the flags byte, so it costs no wire bytes. In a crowd, a bot's hit in the same ticks can pass for yours, and the next SCORES sets your points straight. Players beyond 155 units are out of sight, so hits on them are not shown.

**Presents, the Yeti Pass and Queens**
- **Santa's ring** (the supply drop) jumps somewhere new every minute. Santa's next ring is shown early, with a countdown. The countdown adds "(no sleigh this time)" when that lift-off loads no sleigh (in a truce, or in a round's first 30 s).
- **Presents:** an Elf who is not out and not already carrying one picks up a present inside Santa's ring (200 units from its centre), at most once every 10 s (200 ticks). A present you don't deliver or spend melts 60 s (1,200 ticks) after you picked it up; a "Present melts 0:15" pop-up warns you at 15 s left (not in the truce, when nothing melts).
- **Delivery:** your Queen, while she is not out, collects the presents of her team's carriers within 30 units. Each one adds 1 to your team's stocking.
- **The Yeti Pass:** from Santa's second ring on, the pass sits halfway between the previous ring and the current one, on the stampede lane. It holds 12 suits and refills at every jump. So a present is the one currency: deliver it to the stocking, or spend it on a suit.
- **Crowning (C):** a player who is not out takes their team's crown when it is empty or held by a conscript. The conscript goes back to being an Elf. A conscript Queen who presses C keeps her crown as a volunteer, where she stands. A volunteer's crown can't be taken. You lose a carried present or a Yeti suit when you are crowned. Fresh Snowfall empties every crown, so a volunteer Queen must press C again after each round's wipe.
- **Conscripts:** every 20 ticks, each team with an empty crown crowns its Elf (not out) nearest the centre of Santa's ring. A carrier crowned this way loses her present. A conscript who is not out and has strayed more than 400 units from Santa's ring, in the second half of a hotspot period (once the chasers have arrived), hands the crown on to the Elf nearest the ring. A team's crown is handed on this way at most once per hotspot period, so in a sparse team it doesn't bounce between far-off Elves. Volunteers are never handed on, and a conscript who is handed on sees "Crown passed on: stay near Santa's ring". Bots never press C, so with bots alone every Queen is a conscript.
- A Queen who leaves or changes team empties the crown. A toppled Queen keeps it; she just melts for 10 s.

**Four ways to win a round**

The first win of a round ends it.

| Path | Rule |
|---|---|
| Snowdown | Your Yetis topple enemy Queens 3 times |
| Stuffed Stocking | Your stocking reaches the target: max(30, players online / 4) presents, rounded down, so 250 at 1,000 players. It is checked at each delivery and sent in SCORES |
| Sleigh Ride | Each time Santa's ring jumps, the team with the most paint in the ring Santa is leaving gets a sleigh load (a tie gives nobody one). 3 loads in a row win (a load for one team sends every rival back to 0; a tie or an empty ring changes nothing). A jump in a truce or in a round's first 30 s loads nobody, so a full round has at most 5 that count |
| Snow Day | Nobody has won by the 5-minute cap: the team with the most painted cells wins (a tie, nobody) |

**Rounds**
- A round lasts at most 5 minutes (6,000 ticks, 5 of Santa's rings). The first win ends it: a 10-second celebration (200 ticks), then Fresh Snowfall and the next round at once, so rounds start at any point of Santa's minute-long cycle. Ticks 0-599 are a 30-second warm-up round.
- The last 200 ticks of a round are the Christmas Truce, or after a win its celebration: scoring freezes (no paint, hits, pickups, deliveries, suits, loads or wins), but you can still throw things at people, and crowns can still change hands (C, and the conscript run every 20 ticks).
- A banner names the winning team, its path and who sealed it, for example "Team Candy Cane win by Stuffed Stocking, sealed by Lee88 · Fresh Snowfall in 0:07". Then everyone goes back to being an Elf with no present, every crown empties, stockings, crowns and loads reset, and Fresh Snowfall wipes the map.
- The result shows once: in the celebration, or in the Christmas Truce for Snow Day ("The Frostbites win by Snow Day!", in the team's colour). After the wipe comes the first-orders card (below).
- Your points for the round are Fresh Tracks / 10 (the cells you converted to your team) plus merit: topple +500, wrap +100, freeze +10 (+30 if the Elf was carrying), suiting up +50, +20 for each present you deliver, +5 to the Queen for each present she receives, and +500 for the action that wins the round. The round board ranks the top 10 by points. Frost points (your core USE balance) are never reset.

**What now**

The browser works all of this out from what it already receives, so it costs no wire bytes.
- **First orders:** for 8 s after you join and after every Fresh Snowfall, a card names your role and team, for example "You're an ELF on Team Candy Cane" and "Follow the big arrow to Santa's ring and grab a present" (or "to Santa's next ring" when that is where the arrow points). It goes as soon as you step into the ring. If Santa crowns you at the wipe, it reads "Santa crowned you Queen! Stay near Santa's ring to meet your carriers". If you join too far away to reach Santa's ring before it lifts off, a 3-s callout sends you to the next one first: "Santa's next ring: 2,088 away, lands in 0:23. Go!".
- **One goal arrow:** a big white arrow points at where to go, labelled in walking seconds. As an Elf that is Santa's ring ("Santa's ring: 34 s"), or Santa's next ring when the current one lifts off before you would get there ("Santa's next ring: 59 s (lands 0:42)"). With a present, it is your Queen ("Your Queen: 12 s"), or the ring she is heading for when she is over 300 units away just after a jump. A Yeti or a Queen goes to Santa's ring. The other arrows are small and faint, and the next ring's arrow shows only when it is the goal.
- **The director line**, under your badge ("You: ELF (Candy Cane), beats YETI, fears QUEEN"), says what to do now. The first of these that applies wins, and a line stays at least 3 s unless a more urgent one comes up:
  1. Out: "Frozen: thaw in 2.1 s" or "Melted: back in 7 s".
  2. The truce, when nothing scores: "Truce: Fresh Snowfall in 0:07".
  3. Carrying: "Deliver: Queen 12 s away · melts 0:42". Just after a jump, while she is still over 300 units away, it reads "Deliver: meet your Queen at Santa's ring". The line adds "· Yeti Pass empty" when the pass has no suits and is nearer than your Queen.
  4. Just picked up: "Next present in 0:07".
  5. An Elf within 400 units of Santa's ring whose crown no volunteer holds: "Press C: be your team's Queen".
  6. Your role's job, such as "Walk into teammates carrying gift boxes: stocking 33/250" or "Hunt enemy Queens (gold halos): 1/3 topples". A conscript Queen gets "Stay near Santa's ring, or press C to keep the crown".
- **One message at a time:** the banners, the callout and the card share the top of the screen and show one at a time, the round's result first. The enlarged truce map waits until you have been in for 10 s.

## Run it locally

You need Docker for the easy path, or Ubuntu 24.04 for the real one.

```
./install.sh          # as root, once: installs the Rust toolchain
./setup.sh            # as root: the sysctl below
./build.sh            # release build of the server
./run.sh              # UDP server on port 7000 (PORT and HOTSPOT_SEED override)
```

Run these from this folder. `dev/ci-replica.sh` needs `dev/build-tools.sh` run first.

To play in a browser:

```
dev/play.sh           # then open http://localhost:8080
```

It starts our server, the challenge's browser bridge and 1,000 bots in one container (`BOT_COUNT` sets how many bots, 1,000 by default, and `BOT_SECS` how long they stay, 3,600 by default; for example `BOT_COUNT=200 dev/play.sh`). Other helpers: `dev/run.sh <cmd>` runs a command in the dev container (for example `dev/run.sh cargo test -p snow-mans-land-server` or `dev/run.sh node --test web/test/`), `dev/ci-replica.sh` mirrors the CI conformance job (about 5 minutes), and `dev/build-tools.sh` builds the challenge's bot tools.

The server logs two kinds of line to stderr. Every 5 s, a stats line: players, the p50/p99/max milliseconds of each tick phase (ingest, apply, send), egress and the extension share of it. Every 100 ticks the apply phase also records a `[game]` line, and the stats thread prints it after its own line, so the tick never waits on stderr. It holds Queens, Yetis, carriers and players out, then each team's stocking, the stocking target, each team's crowns and loads, the suits left, this round's win and the last round's winner. The line also carries `rt=<ticks since the round started>`, and ends with the last loaded jump's `ring=<leader>:<share%>/<runner-up%>` (of painted ring cells), `suits_out_last=<ticks from a refill to 0>` (kept until the next stamp), and this round's `topples=<count>/<distinct Yetis, to 32>`, `vol=<presents collected by volunteer Queens, per team>`, `picks`, `melts` and `recrown=<conscript crowns handed on for straying>`. Each round end adds one `[round] n=.. len=.. path=.. team=.. winner=<id> stocking=<per team> target=.. topples=.. vol=.. picks=.. melts=.. suits_out=<each cycle's refill-to-0 ticks, up to 5, or ->` line (`team=-` for a Snow Day tie). All of it is fixed-size counters; wire cost is 0.

## Stack

- **Server:** Rust, std plus `libc` and the challenge's `crates/common`. UDP with `recvmmsg` and `sendmmsg`, and UDP GSO for batched sends.
- **Client:** plain ES modules and Canvas2D in `web/`, with no build step and no libraries. It talks to the challenge's WebSocket bridge, which forwards every opcode.
- **Tests:** `cargo test` for the server, `node --test` for the client's protocol and prediction code.

## Honest state: what the server does today

- 16 UDP sockets and 8 pinned workers by default (`--workers` changes it). Each worker ingests and sends for its own sockets and sessions.
- Batched receive and send: `recvmmsg`, then `sendmmsg` with GSO segments grouped per client.
- A spatial grid plus phased visibility: near players every tick, far players on a phase by id, with the standard 50 / 150 / 155 view rules.
- Each tick has three phases with barriers: ingest (all workers), apply (worker 0 alone: joins, movement, paint, throws and hits, the Chiller Queen rules, scores, rounds, the grid), then send (all workers). All player-state writes are single-threaded in the apply phase.
- Each client is sent as soon as its packet is built. There are no paced send slots.
- **Measured:** the official benchmark on the Phase 1 engine (commit 1eda0f6, Dec 8) scored **14,000** players: hold 14,000 passed with tick jitter p99 19 ms and 50,992 bytes per player per second, and hold 15,000 failed. The limit was CPU time in the send phase while the crowd crosses the map after each Supply Drop jump (about 41-47 ms of the 50 ms tick at 14-15k), not the network. Game logic costs about 1 ms per tick, and the Chiller Queen layer measured no extra server cost at 5,000 bots locally.

## Disclosures

- **Spawn rule.** Players spawn away from Santa's current ring and from crowds. That is a gameplay rule, allowed by `CORE.md`.
- **The `flags` byte** carries team, role, whether you are out, and the throw tier and direction. It is game-defined, as `CORE.md` allows. Layout below.
- **Pushes.** Every extension push (0xA0 to 0xA4) goes to every player, on one code path, whether human or bot. In the 200-player CI-replica run the extension frames are 11.6 to 15.1% of egress. That is high because per-player traffic is small at 200 players. PAINT_WINDOW was about three quarters of the extension bytes, so it now goes every 40 ticks instead of 20; before that, the 200-player share was about 21% (19.5 bytes per player per tick out of about 92). Computed at about 3 KB per player per tick, the roughly 19k-player regime, the halving takes the share from about 0.65%, over our own 0.5% target, to about 0.4%. AIM, TEAM_PICK and CROWN are player inputs. If a player doesn't send them, the server falls back to nearest-enemy targeting, auto-balance and conscript Queens.
- **Pacing.** Not implemented in this version. The plan is a fixed send slot per client within the tick, to spread egress evenly. Today each client is sent as soon as it is built.
- **LEAVE radius.** 155, the standard. Nothing non-standard has shipped.
- **sysctls.** `setup.sh` sets one: `net.core.rmem_max=67108864`, which raises the kernel's receive-buffer cap to 64 MB. The server asks for 16 MiB receive and 1 MiB send per socket.
- **Reuse.** `crates/common` is copied from the challenge repo under its MIT notice (see `LICENSE` in this folder; copyright Arjay McCandless). The server in `crates/server` is new code.

## Wire format for the game

### The `flags` byte (STATE records and TICK_END)

| Bits | Meaning |
|---|---|
| 0-1 | team (0-3) |
| 2-4 | tier: 0 for no throw showing, 1-6 for a throw showing (USE outcome index + 1), 7 for out |
| 5-7 | with tier 0 or 7, the role code: 0 Elf, 1 Elf carrying a present, 2 Yeti, 3 Queen. With tier 1-6, the throw direction octant (0-7) |

- A throw's tier is set on the landing tick and held for 4 ticks. Clients react to the rising edge, and keep the player's last role while a throw shows.
- Tier 7 is a status, never a throw: a frozen Elf (code 0) or a melted Queen (code 3). Out wins over a showing throw.
- An Elf with no present, no throw showing and not out sends the bare team byte, exactly as before roles existed. So does every bot Elf most of the time.

The octant is the throw direction rounded to the nearest 45 degrees: 0 is +x, 2 is +y, 4 is -x, 6 is -y (y grows downward, as in the world). Flags never trigger an extra record outside a player's phase.

### Extension frames, server to client (reliable lane)

| Op | Name | Payload | Cadence |
|---|---|---|---|
| 0xA0 | GAME_HELLO | `u8 version = 2, u64 hotspot_seed, u32 round_len, u32 round_offset, u8 stocking_min, u8 crowns_to_win, u8 loads_to_win, u8 pass_suits, u8 teams, u8 your_team` | Once after WELCOME, and again after a TEAM_PICK |
| 0xA1 | SCORES | `u32 tick, 4 x u32 team territory, 4 x u16 team players, 4 x u16 stocking, u16 stocking_target, u16 crowns_loads, u8 pass, u8 win, u16 queen_x, u16 queen_y, u32 your_points, u16 your_rank, u8 n_events` (53 B), then n x (`u32 id, u8 kind, u8 team, u16 x, u16 y`), n at most 3 | Every 40 ticks per player, phased by id |
| 0xA2 | PAINT_WINDOW | `u32 tick, u16 cx, u16 cy, u8 w, u8 h`, then 3-bit cells (32 x 24 = 288 B) | Every 40 ticks per player, phased by id |
| 0xA3 | MINIMAP | `u32 tick`, then 50 x 50 regions, 3 bits each (938 B) | Every 400 ticks per player, phased by id |
| 0xA4 | ROUND_BOARD | `u32 round, u8 n`, then n x (`str name, u8 team, u32 points`), n at most 10 | Every 200 ticks per player, phased by id |

**GAME_HELLO round fields:** `round_offset` is the current round's first tick and `round_len` its real length, so `round_offset + round_len` is the wipe tick. That is 600 for the warm-up and 6,000 for a later round, until a win cuts it to win + 200 - `round_offset`. A player who joins during a celebration learns the wipe tick from these alone. `round` in ROUND_BOARD counts rounds from 0 (the warm-up); the board is refreshed every 40 ticks and on each wipe tick.

**SCORES fields**
- `team territory` is painted cells. `team players`, `stocking` and `stocking_target` saturate.
- `stocking_target` is the live Stuffed Stocking target, max(30, players online / 4). GAME_HELLO's `stocking_min` is its floor, 30.
- `crowns_loads`: team t's crowns in bits 4t to 4t+1 and its sleigh loads (the current streak) in bits 4t+2 to 4t+3, each capped at 3.
- `pass`: bits 0-4 are the suits left at the Yeti Pass; bit 7 is set when your team's crown is held by a volunteer. Clients compute the pass position from the hotspot seed.
- `win`: 0 while nobody has won this round, else `0x80 | path << 2 | team`, with path 0 Snowdown, 1 Stocking, 2 Sleigh.
- `queen_x, queen_y`: your team's Queen in whole units, or `0xFFFF, 0xFFFF` when the crown is empty.
- `your_points` is Fresh Tracks / 10 plus merit. `your_rank` is its competition rank (1, 2, 2, 4), refreshed every 40 ticks, and 0 until your first ranking.

**SCORES events** cover the 40 ticks since your last SCORES. At most 3 are sent, in priority order: WIN, then TOPPLE (newest first), then SLEIGH, then big throws (newest first).

| Kind | Name | id | team | x, y |
|---|---|---|---|---|
| 5, 6 | Avalanche, Snowmageddon | the thrower | the thrower's team | the landing point |
| 7 | SLEIGH | the departing period (tick / 1200 - 1) | the team that got the load | the departing ring's centre |
| 8 | TOPPLE | the Yeti's player id | the Yeti's team in bits 0-1, the toppled Queen's team in bits 4-5 | the Queen's position |
| 9 | WIN | the player whose action won (0 for a sleigh or Snow Day win) | the winning team | x = path (0 Snowdown, 1 Stocking, 2 Sleigh, 3 Snow Day, sent on the wipe tick), y = the wipe tick's low 16 bits |

WIN's `y` is win + 200 for an instant win and the wipe tick itself for Snow Day. To recover the whole tick, take the nearest tick to the SCORES tick `t` with those low bits: `wipe = t + (((y - (t & 0xFFFF) + 0x8000) & 0xFFFF) - 0x8000)`. An instant win's wipe is ahead of `t`; a Snow Day wipe is up to 39 ticks behind it.

### Client to server (human inputs; bots never send them)

| Op | Name | Payload | Effect |
|---|---|---|---|
| 0xB2 | AIM | `i16 dx, i16 dy` | Aim offset for the next throw, sent in the same message as USE. The server uses it only if the USE arrives within 20 ticks of the AIM |
| 0xB3 | TEAM_PICK | `u8 team` | Accepted within 100 ticks of WELCOME, ignored after |
| 0xB4 | CROWN | empty | Takes your team's crown when it is empty or held by a conscript and you are not out. From the conscript Queen herself it makes her a volunteer. A CROWN with any payload is ignored |

Unknown or malformed extension frames from a client are ignored. There is no ROUND_END frame: the wipe tick comes from GAME_HELLO and WIN's `y`. The round's winner is the `win` byte of the last SCORES when it is set (the first win of a round stands), otherwise the team with the most territory in the last SCORES before the wipe (Snow Day). The truce freezes everything for 200 ticks, so every player gets those final SCORES at least 5 times.

### Conventions

- **3-bit packing** (PAINT_WINDOW and MINIMAP): values in row-major order, x fastest, as one little-endian bit stream. Value i sits in stream bits 3i to 3i+2, low bit first, where stream bit b is bit (b % 8) of byte b / 8. The last byte's spare high bits are 0. A value is the stored paint value: 0 is fresh snow, 1 to 4 is team + 1.
- **PAINT_WINDOW origin:** `cx, cy` is the window's top-left paint cell (0 to 399). The window is 32 x 24 cells with your cell at column 16, row 12, clamped to stay on the map (`cx` at most 368, `cy` at most 376).
- **MINIMAP regions:** region (rx, ry) covers paint cells x 8rx to 8rx+7 and y 8ry to 8ry+7. Its value is the most common stored value among those 64 cells, ties going to the lowest value.
- **Octant:** as above, 0 is +x, 2 is +y, 4 is -x, 6 is -y. See `crates/server/src/game/throws.rs`.
- **Positions in frames** (event x and y, `queen_x`, `queen_y`) are whole world units, the fraction dropped.
- Full details are in the module doc of `crates/server/src/ext.rs`.

## Credits

`crates/common`, the `data/` files and `install.sh` are from the MMO Server Challenge repo by Arjay McCandless, used under the MIT License. `install.sh` is the reference installer with a pinned toolchain. See `LICENSE` in this folder. Everything else here is new code written for this entry.
