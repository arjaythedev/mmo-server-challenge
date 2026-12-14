# LAYER probe findings

Working note for later sessions. `Plan.md` is still the architecture spec. This file records what the December 9, 2026 runs and the Rider timeline showed, what that rules out, and the next measurement. Do not treat it as a decision to change the tick, the resend cap, or the snapshot.

Instrumentation fields are defined in `docs/layer-reject-metrics.md`.

## The failure

`tide-bot` reports `illegal LAYER accepted` from `layer_probe_fail`: the bot sent a deliberate illegal `LAYER` and no `REJECT` reached its frame handler within 2 seconds (`REPLY` in `crates/bot/src/shard.rs`).

Two neighboring counters stay quiet when this fires:

- `layer_fail` counts an illegal layer stored in `TICK_END`. It has been 0 on these runs. The server did not adopt the probed layer.
- `unexpected_rejects` counts a `REJECT` that arrived with no probe waiting, including one that arrived after the probe was abandoned. It has been 0. The bot's handler never saw a matching `REJECT`, late or otherwise.

The exact check allows one `layer_probe_fail`. Two or more fails the step.

## What was run

Same laptop. Seed 1. Official ramp shape unless noted: `--mode ramp --start 1000 --step 1000 --step-secs 60`. A step is judged on its last 45 seconds. Reports are under `results/` at the repo root.

| Run | Server | Map | Score | How it failed |
|---|---|---|---|---|
| Check, Debug, port 7200, 200 bots, 120 s | rebuilt after the 11:08 sources | `terrain.txt` | CONFORMANT | `illegal LAYER rejected` 1/399, inside the one-failure allowance. Prior note in `AGENTS.md` was 6/408 on the older binary |
| Ramp, Release, port 7200 | FantasyPilotMike | density `terrain.txt` | **1000** | 2000: `illegal LAYER accepted` 8/1411, tick p99 24 ms. 1500: 6/875. Report `submissions/fantasy-mmo-pilotMike/bench/ramp-terrain.json` |
| Ramp, Release, port 7100 | Tidepool `crates/server` | `data/tidepool_terrain.txt` | **4500** | 5000: tick p95 67 ms, input p95 454 ms, 7.53% missed ticks, USE answered late 6313/30644. Report `results/tidepool-ramp-local.json`. Published Tidepool score is 13,000 on the 8-vCPU box, not this laptop |
| Ramp, Release, port 7200 | FantasyPilotMike | Tidepool map via `TERRAIN=` | **500** | 1000: `illegal LAYER accepted` 3/659, tick p99 9 ms. 500 passed. Report `results/pilot-tidepool-map-ramp.json` |
| Profile ramp, Rider Debug + Timeline, port 7000 | launch profile, density map | `terrain.txt` | **1000** | 2000: tick p95 419 ms and `illegal LAYER accepted` 5/1582. 1500: tick p99 95 ms, only the LAYER check failed (3/1088). Timeline overhead is part of the 2000 tick blow-up. Report `results/profile-ramp.json` |

Server counters on the Release density-map ramp: `rej_q`/`rej_sent` 4013/4013, `rej_ack` 4005, `rej_slow` 0, `rej_skip` 0, `rej_age_ms` p99 peak 250, `rej_depth` p99 peak 1, step p99 peak 22 ms. The earlier 1,000-bot open-world ramp in `docs/layer-reject-metrics.md` was the same shape: rejects queued, sent, handed off, and acked inside 100–250 ms, with `layer_fail` 0.

`TERRAIN` overrides the map (`Program.LoadTerrain`). Unset, the server loads `terrain.txt` from the build output.

## Timeline

Rider timeline of pid 42295, Debug, ports 7000–7015, about two minutes, taken over the profile ramp above. Snapshot: `~/RiderSnapshots/FantasyPilotMike (42295) Timeline 2026-12-09 11-59-53/`. The bundled `Reporter.exe` does not consume this `.dtt` (exit 65, no report). These numbers came from the Rider timeline view:

| Signal | Finding |
|---|---|
| Tick thread | Mostly asleep. `ClockLoop` → `Sleep` about 98 s. Running work about 21 s total |
| `World.SnapshotAndPack` | About 19 s total, about 8 ms/tick average |
| GC / locks | About 2 GC events. No meaningful lock contention |
| Running time | `recvfrom` / `sendto` dominate. `BuildInterest` about 7% of user time. `RentReliableBody` → `List.RemoveAt` about 6 s own time |

The 50 ms tick budget is intact on the Release runs. The Debug+Timeline 2,000-player step is the one place the tick itself blew up, and that run is not a score.

## What this rules out

- The probed layer is not being stored. `TICK_END` keeps the previous layer.
- The tick thread is not starving `REJECT` for 2 seconds. Release step p99 stays under 25 ms at the failing player counts. The timeline agrees.
- A lost datagram that never gets resent is not what the counters describe. Age p99 of 250 ms is one resend interval (`ReliableResendTicks` is 5). `rej_slow` counts acks older than 2 seconds and stayed 0.
- The 16-per-tick aged-resend cap is not skipping these rejects. `rej_skip` and `aged_skip` stayed 0. `nseg_trunc` stayed 0. `rej_depth` p99 stayed 1.
- Switching to Tidepool's map does not remove the probe miss. The same server scored 500 on that map and 1,000 on the density map. Tidepool on its own map scored 4,500 here, and it failed on tick and USE latency, not on `LAYER`.

## How the reliable lane actually behaves

This is the part to keep straight in the next session.

`World` keeps an in-order `Outbound` list per session. A chunk stays there until `PeerAck` passes its sequence (`TrimAcked`). `PeerAck` is the bot's cumulative ack, which is `recv_next` from `crates/common/src/udp.rs`.

The bot copies a reliable body into `rbuf` only when `seq == recv_next`. A higher sequence sits in `ooo` until the hole fills. So an unacked earlier chunk does delay parsing of a later `REJECT`. The server still sends new chunks every tick. On `experiment/tidepool-like-reliable`, every aged (≥5 ticks) unacked chunk resends with the snapshot — no 16-cap and no REJECT priority. Past 512 KB unacked, the session is dropped.

That backlog is visible. It would show ack lag, `rej_depth` above 1, `rej_skip`, and `rej_slow`. The failing runs did not show it.

The ack means the bytes were appended to `rbuf`, not that `handle` applied a `REJECT` to `layer_pend`. `recv_next` advances at the append (`crates/common/src/udp.rs`, `on_datagram`). The server then drops its only copy. `process_rbuf` walks complete frames and can leave a tail in `rbuf`. A `REJECT` stranded behind an unparsed prefix is never visited, so `unexpected_rejects` stays 0, the probe timer fires, and the server has already counted an ack and will not resend.

That is the open question. Head-of-line delay alone would hold the ack as well as the frame. These runs acked inside 250 ms and still lost the probe.

## Do not do these next

- Do not raise the resend cap, shorten the 5-tick gap, or drop sessions earlier to chase this miss. The cap was not the thing skipping rejects.
- Do not split `World.Step` or add region actors for this. Interest and pack are a later scale item (`Plan.md` M6). They are not the 2-second hole.
- Do not start M7 packaging (`install.sh`, `build.sh`, `run.sh`).
- Do not read the Debug+Timeline 2,000-player tick times as the Release ceiling. Release at 2,000 was tick p99 24 ms with the same LAYER failure.

## Decision

Experiment branch `experiment/tidepool-like-reliable`: drop the admission cap and REJECT priority lane. Match Tidepool — enqueue every reliable chunk, resend every aged unacked chunk after 5 ticks, drop at 512 KB. Keep the per-reject ack log (`player`, `seq`, `created`, `ahead`, `ack`, `trimmed`).

Earlier December 9 ramps (with the 16-cap / priority lane) acked `LAYER` rejects inside 250 ms with `rej_depth` p99 at 1. After the admission cap, `results/pilot-admission-ramp.json` scored **500** (1,000 failed `illegal LAYER accepted` 3/757). Every logged chunk was `trimmed=1`, `ahead` 0 or 1. The cap was not what those probes were waiting on; this branch checks whether removing it still helps under load.

## Next measurement

Name one probe. Process-wide one-second counters cannot tell which of the probes timed out.

For a session that fires `layer_probe_fail`, record:

- player id, endpoint, `LAYER` sequence, probed layer, send time
- server: apply tick, outbound sequence, first send tick, ack tick, and whether `TrimAcked` released that chunk
- bot: `recv_next` at timeout, whether that sequence is still in `ooo` or was already copied, and how many bytes are sitting unparsed in `rbuf`

The split to look for:

- Sequence still in `ooo` or never acked: a real hole. The existing resend path should have covered it within 250 ms. Find why that one chunk did not.
- Sequence acked and the `REJECT` bytes still sitting in `rbuf`: the ack retired a frame the handler never saw. That is the contract bug.
- Sequence acked and the bytes gone from `rbuf` with `unexpected_rejects` still 0: the frame was parsed as something else, or the counter attributed the ack to the wrong chunk.

Keep the sample on the Release density-map ramp at 1,500 or 2,000, where the tick is still inside budget and the LAYER check is the one that fails.

## Later, not this bug

Done after the reliable-lane experiment, as a scale pass rather than a fix for the probe miss:

- Reliable bodies are power-of-two buckets. A rent pops the last buffer of that class. The old free list removed from the middle.
- Each session swaps its own two visible-id lists. The shared swap was reallocating every tick on the settled disc (~400 KB/step).
- Interest and pack ran with `Parallel.For` over the 16 ports. The 5k disc step fell from about 42 ms to about 10 ms. Pair counts did not change. Interest has since moved to a per-session fan-out (`Plan.md` ADR-004). Pack is still one chain per port.
- `recvfrom` / `sendto` dominate a Debug timeline when the tick is mostly asleep. That is the socket path on macOS (`sendmmsg` is the Linux path). It was not the 5k step.

## Reproduce

Release density-map ramp, the run that scored 1,000:

```bash
# server, from submissions/fantasy-mmo-pilotMike, ~/.dotnet first on PATH
PORT=7200 HOTSPOT_SEED=1 dotnet run --project FantasyPilotMike/FantasyPilotMike.csproj -c Release --no-launch-profile

# repo root
./target/release/tide-bot --port 7200 --seed 1 --transport udp \
  --terrain submissions/fantasy-mmo-pilotMike/terrain.txt \
  --mode ramp --start 1000 --step 1000 --step-secs 60 \
  --out results/ramp-terrain.json
```

Same ramp against a server started with `TERRAIN=<repo>/data/tidepool_terrain.txt` is the map-controlled comparison. Tidepool itself:

```bash
HOTSPOT_SEED=1 ./target/release/tide-server --port 7100 --ports 16 --transport udp \
  --terrain data/tidepool_terrain.txt
./target/release/tide-bot --port 7100 --seed 1 --transport udp \
  --terrain data/tidepool_terrain.txt \
  --mode ramp --start 1000 --step 1000 --step-secs 60 \
  --out results/tidepool-ramp-local.json
```

The profile load, only when a timeline is being captured. It is not a score run:

```bash
./target/release/tide-bot --port 7000 --seed 1 --transport udp \
  --terrain submissions/fantasy-mmo-pilotMike/terrain.txt \
  --mode ramp --start 1000 --step 1000 --step-secs 60 --max 2000 \
  --out results/profile-ramp.json
```

Launch profile `FantasyPilotMike` is `PORT=7000`, `HOTSPOT_SEED=1`, no `TERRAIN`.

## Code to open first

| Question | Where |
|---|---|
| When a `REJECT` is queued, sent, resent, and deleted | `FantasyPilotMike/Simulation/World.cs` (`Pack`, `TrimAcked`) |
| What the ack cursor means | `crates/common/src/udp.rs` `on_datagram` (`recv_next`, `ooo`) |
| When the probe fails | `crates/bot/src/shard.rs` (`layer_pend`, `REPLY`, `S_REJECT`, `on_tick_end`) |
| Counter definitions | `docs/layer-reject-metrics.md` |
