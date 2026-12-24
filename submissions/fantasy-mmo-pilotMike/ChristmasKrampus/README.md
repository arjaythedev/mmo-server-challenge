# ChristmasKrampus

A from-scratch, Akka-free UDP game server for the MMO Server Challenge, in .NET 11. It speaks the same wire protocol and game rules as the shipping `FantasyPilotMike`, but is built as one team of pinned worker threads that meet at phase barriers. Since 2026-12-24 it is the scoring server: the entry's `build.sh` / `run.sh` build and run it (the previous server moved to `build_old.sh` / `run_old.sh`). Design notes and measurements live in `docs/` (`PLAN.md`, `PACKETS.md`, `PROGRESS.md`, `visibility-findings.md`, `threading-models.md`).

## Design

### Worker team
- `N` workers (`KRAMPUS_WORKERS`, default `Environment.ProcessorCount`, max 16) are dedicated threads. Nothing else runs on the tick path: no Akka, no `Task`, no thread pool, no locks.
- Worker `w` owns UDP ports `p` with `p % N == w` (16 ports, `PORT..PORT+15`) and every player that connected through them. A player never changes owner. Slot `s` belongs to worker `s % N` (stripe `w + N*k`). Sockets are non-blocking; ingress is `recvmmsg` (batch 64), egress is `sendmmsg` with UDP_SEGMENT (GSO), 1,395 B segments, never blocking (EAGAIN counts as `send_fail`). GSO refusal falls back to one datagram per message per port for 10 s.
- Global player state is struct-of-arrays sized once at the slot cap (`KRAMPUS_CAP`); sessions, buffer pools and send scratch are preallocated. The tick path allocates nothing (GC counts stay flat after warmup).

### Phases and barriers
One tick (50 ms, absolute deadlines; worker 0 owns the clock) runs:

| Phase | Work |
|---|---|
| P1 | each worker: free finished closers, `recvmmsg` on own sockets, cookie handshake, parse DATA, reliable cursors, apply HELLO/LAYER/USE; park CAST, TELEPORT, and MOVE |
| barrier A | parked inputs published |
| P2 | worker 0: welcome joins, apply CAST then TELEPORT and movement in slot order, advance the hotspot and boss, then counting-sort players into 50-unit cells and the 13-byte STATE record table (serial; about 0.2-0.3 ms at 10k-18k) |
| barrier B | grid published |
| P3 | each worker, per own viewer: reliable frames (including STORY), due reliable resends, STATE(T), BOSS when in range, TICK_END(T) last, as one train of equal segments; flushed at 64 KB and at the end of each port |
| P4 | timeouts, BYE, resend bookkeeping, counters |

Barriers are spin-then-block (about 20 us spin, then a Linux futex; they yield while spinning when workers outnumber CPUs). A late tick is handled at the first barrier by the `TICK_CATCHUP` rule (skip to the elapsed tick index when more than K whole intervals late).

### Pinning
Worker `w` is pinned with `sched_setaffinity` in a topology-aware order (one worker per physical core first, then siblings; the order is printed in the startup `topology` line, together with `thread_siblings_list`). `KRAMPUS_CPU_MAP` overrides the order; `KRAMPUS_PIN=0` turns pinning off. With more workers than allowed CPUs the workers wrap.

### Visibility (H2)
Exact per-viewer distances, no shared superset. Every tick a viewer gets everyone within 50 units (near tier). On the viewer's stripe tick (`(tick & 3) == (id & 3)`) the 150/155 hysteresis walk runs: enter at 150, keep to `KEEP_RADIUS`, one *known* bit per slot per viewer (a bitset, `cap/64` words plus a summary level), INFO on first sight and LEAVE for every known slot no longer kept (moved away, closed, gone). Nothing beyond the keep radius is ever sent. The candidate window is trimmed to the circle per cell row and distances are tested eight at a time with AVX2. A closing player stays in its slot for four ticks (all stripe residues) so every viewer who lists it gets its LEAVE. Output order equals the old server's. See `docs/visibility-findings.md`.

### Sessions and reliability
Stateless cookie handshake (HELLO -> CHALLENGE -> CONNECT -> ACCEPT, bound to IP:port). Reliable lane in both directions with cursors, an out-of-order buffer (capped at 256 early bodies), resend five ticks after the tick that carried a chunk, ack-trimmed. A session closes on BYE, on 5 s of silence (100 ticks), on a malformed core frame, or when the unacked backlog passes 512 KB.

**Slot cap.** The old server has no cap (its tables grow). Krampus has a fixed `KRAMPUS_CAP`: a CONNECT past the cap is **silently ignored** (no ACCEPT, no session id, no slot, counter `SlotCapRefused`), so the client times out. HELLO is still answered (the challenge is stateless). This is a deliberate difference from the old server and has a unit test.

## Environment knobs
All read once at startup. Defaults in brackets.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 7000 | first of 16 UDP ports |
| `HOTSPOT_SEED` | 1 | splitmix64 seed of the hotspot path (the bot's `--seed`) |
| `TERRAIN` | `terrain.txt` next to the binary, else open map | terrain file; an explicit path that does not exist is an error |
| `KRAMPUS_WORKERS` | `ProcessorCount` | worker threads, 1-16 |
| `KRAMPUS_PIN` | on | `0` disables CPU pinning |
| `KRAMPUS_CPU_MAP` | topology-aware order | comma list of CPUs, one per worker (e.g. `0,2,4,6,1,3,5,7`) |
| `TICK_CATCHUP` | 1 | skip to the elapsed tick when more than K intervals late; `0` never skips |
| `KEEP_RADIUS` | 155 | hysteresis keep radius, accepted in 150-155 (the scoring `run.sh` sets 150) |
| `KRAMPUS_CAP` | 40000 | player slot cap, clamped to 64-1,048,576 (memory is preallocated: about 760 MB at the default) |
| `KRAMPUS_RCVBUF` / `KRAMPUS_SNDBUF` | 8 MiB | socket buffer sizes in bytes |
| `KRAMPUS_STATS` | off | `1` prints a stats line every 5 s on stdout (phases, GC counts, CPU user/sys, datagrams, segment fill) |
| `GSO` | on | `0` disables UDP_SEGMENT (one datagram per message) |
| `SEND_COST_NS` | 0 (off) | **diagnostic only.** Spin-burns this many ns of CPU per datagram sent (per GSO segment) on the sending worker, to stand in for the NIC/virtualization cost that loopback lacks. Same semantics as the old server's knob. Never set it in scoring |

Build-time: `KRAMPUS_SERVER_GC` (default `true`) for `bench/build-krampus.sh`.

## Build, test, run
Toolchain: .NET SDK 11.0.101. `export PATH=$HOME/.dotnet:$PATH DOTNET_ROOT=$HOME/.dotnet` (`/usr/local/share/dotnet` is .NET 10 and does not work).

```
# from submissions/fantasy-mmo-pilotMike
ChristmasKrampus/bench/build-krampus.sh      # publishes to publish-krampus/ (ReadyToRun, self-contained)
dotnet test                                  # both test projects (NUnit): ChristmasKrampusTests and FantasyPilotMikeTests
cd publish-krampus && HOTSPOT_SEED=1 TERRAIN=../terrain.txt ./ChristmasKrampus
```
The server is self-contained: it reads no `data/` or `crates/` and has no reference to `FantasyPilotMike` (the tests do reference it, to compare bytes and positions). `FantasyPilotMikeBenchmarks/` holds the BenchmarkDotNet micro-benchmarks.

## Validation levels
`bench/validate.sh LEVEL LABEL [KEY=VAL server env ...]`; logs go to `/tmp/claude-1000/krampus-runs/` (override `OUT=`). `bench/run-local.sh` is harness v2: server pinned to CPUs 4-7 with `DOTNET_PROCESSOR_COUNT=8`, `tide-bot` on CPUs 0-3,8-15, and it holds `/tmp/claude-1000/ramp.lock`, so only one run happens at a time. Fixed seeds: `SEED=111111 BOTSEED=222222`. Use `PUBDIR=publish-krampus BINNAME=ChristmasKrampus` for `run-local.sh`; `validate.sh` sets them.

| Level | Cost | What | Pass |
|---|---|---|---|
| L0 | ~3 min | `build.sh`, `build-krampus.sh`, `dotnet test` | all tests green (wrap it in the lock yourself: `flock -o /tmp/claude-1000/ramp.lock`) |
| L1 | ~2 min | `tide-bot --mode check` (200 bots, 120 s) | prints `CONFORMANT` |
| L2 | ~6 min | 3-step ramp from `START` (default 8000) | every step passes |
| L3 | ~25 min | A/B ramp against the frozen baseline in `publish-base/`, two seed pairs, 14k-18k | Krampus score >= base + 1 step in both rounds (or equal with p95 tick >= 15% lower) |
| L4 | ~7 min | 5-minute hold at `COUNT=` | passes |

Never build or run tests while L1-L4 is running. Harness v2 overstates the official box by 20-25%: compare relative results only. Hold runs accept `WARMUP=instant` (default `ramp`). Current numbers are in `docs/PROGRESS.md`.

## Known open items
- Datagram count is not a gap (settled 2026-12-24). The bot's own counters (`dgrams_in`, `bytes_in` per player-second in the ramp JSON) are equal step for step: for example 15000 players at SEND_COST_NS=1000, Krampus 52.5 against old 51.9 datagrams per player per second, and L3 round 1 at 16000, 48.4 against 46.7. The rate depends on how far players have clustered at the hotspot, so it rises with elapsed run time. The earlier "52.9/58.8 against 38.4" compared measurements taken at different points in the clustering, not the two servers.
- Krampus's lead over the old server shrinks as a synthetic per-datagram cost rises (SEND_COST_NS 0 / 1,000 / 2,500 ns: about +2,000 or more / +2,500 / +500 players). Krampus sends from the tick workers inside the tick, while the old server sends from separate egress threads, so per-datagram cost lands on Krampus's tick critical path.
- On loopback Krampus spends more kernel time than the old server at equal load (10k: 9.9 against about 6.3 us per player-tick), with less user time. The cause is not identified.
