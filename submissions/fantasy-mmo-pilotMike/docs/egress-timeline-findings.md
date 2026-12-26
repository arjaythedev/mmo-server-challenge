# Egress / tick pipeline findings (dotTrace)

Working note for scale optimization after the December 9, 2026 profiles. `Plan.md` remains the architecture spec. `docs/layer-probe-findings.md` covers the LAYER probe / reliable-ack mystery. This file records what the sampling and Timeline snapshots showed about **where the pipe backs up under ~3k bots**, and which compaction ideas are safe.

## Snapshots

| File | Kind | Duration | Context |
|---|---|---|---|
| `~/FantasyPilotMike - [2026-12-09 17-43-44].dtp` | Sampling (no time window) | n/a (aggregated) | Failure-ish run; whole-session average dilutes the cliff |
| `~/Desktop/FantasyPilotMike - [2026-12-09 18-20-54].dtp` | **Timeline** (named `.dtp`) | **29.75 s** | Clear CPU ramp into failure; use this for end-window work |

Analyze with Rider MCP (`dotTraceGet*` via Cursor `jetbrains_air_ide` / `execute_tool`), or Rider’s `/dottrace-analyze` skill. Capture-only CLI: `dottrace start|attach`.

## Pipeline (code map)

```
Ingress recv thread          Tick thread                 Egress actor (per port)
─────────────────────        ─────────────────────       ──────────────────────
recvfrom                     ClockLoop                   mailbox: PortBatch
  → IngressRouter.Handle*      → World.Step                → PortIo.Send / SendEach
  → move/reliable channels       → DrainIngress              → sendto (macOS)
  → pause on full lane           → interest+pack             → sendmmsg (Linux)
                                 → SnapshotAndPack
                                 → Tell(PortBatch)
                                 → Tell(DrainCredit)
```

Key files:

| Stage | Where |
|---|---|
| Tick schedule / Tell | `Hosting/ServerRuntime.cs` `ClockLoop` |
| Interest + pack | `Simulation/World.cs` `SnapshotAndPack`, `BuildInterest`, `PackSession` |
| Reliable queue / coalesce | `World.EnqueueReliableScratch`, `TryCoalesceHotspot`, `TrimAcked`, `CompactOutbound` |
| Batch buffers | `Transport/PortMessages.cs` `PortBatch` (A/B flip in `World`) |
| Send | `Transport/EgressActor.cs`, `PortIo.Send*` |

`PortCount = 16`, tick = 50 ms. When this note was written, `Parallel.For` was over ports, so ~N/16 sessions serialized per port per phase. Interest later fans out across sessions (ADR-004 in `Plan.md`). Pack is still one chain per port.

## Timeline results (18-20-54)

### Heatmap

- Early (~0–17 s): roughly **350–500%** CPU.
- Climb from ~17 s; **peak ~26.8–28.5 s at ~800–960%** CPU.
- Final bucket collapses (~108%) as load dies.
- GC: **4** events, ~0 ms on the heatmap — not the stall.
- Exceptions: **5×** `InvalidOperationException: Collection was modified; enumeration operation may not execute.` — first logged at **27.311 s** (inside the peak).

### Running call tree — early (0–5 s) vs peak (26.7–28.6 s)

| Stage | Early Running | Peak Running |
|---|---:|---:|
| `EgressActor` → `sendto` | ~18–21% | **~73%** (~93% of user-code samples) |
| `BuildInterest` | ~8% | ~3% |
| `PackSession` / `AppendState` | ~5% | ~2–3% |
| Ingress `recvfrom` | ~45% | drops out of top |

**Verdict:** under failure load the pipe is **egress-syscall / mailbox saturated**. Interest and pack still cost CPU but are secondary once send volume explodes.

### Sampling snapshot (17-43-44) — use carefully

No time filter. Aggregated samples still show the same stage names (`BuildInterest`, `PackSession`→`AppendState`/`AppendF32`, `sendto`, `CompactOutbound`→`RemoveRange`), but heavy `recvfrom` / Helios wait / `ClockLoop` sleep from ramp-up dilute the end-state. Prefer the Timeline for “what breaks at 3k.”

## What backs up, precisely

1. **Per-port egress is single-threaded.** One `EgressActor` per port drains one `PortBatch` at a time. On macOS every datagram is a `sendto`.
2. **Tick always `Tell`s the new batch.** There is no “skip this tick’s snapshot if the previous batch is still in the mailbox.”
3. **Double-buffer is only depth 2** (`_batchA` / `_batchB`). If egress lag exceeds ~one tick, `SnapshotAndPack` can `Clear()` a `PortBatch` still referenced by an in-flight mailbox message → matches the **collection modified** exceptions at the cliff.
4. **Reliable and unreliable share one `PortBatch`.** `EmitSnapshotDatagrams` emits due reliable chunks (new + aged resends, including `REJECT`) then STATE segments into the **same** batch (`World.cs`).

Ingress parse is not the bottleneck (`HandleData` negligible vs `recvfrom` idle).

## Already-existing compaction / coalesce

| Mechanism | What it does | Limits |
|---|---|---|
| `TryCoalesceHotspot` | Rewrites an unacked HOTSPOT-only `Outbound` slot in place | HOTSPOT only; fixed-size frame |
| Same-tick move coalesce | Greatest payload sequence wins on drain | Ingress lane, not egress |
| `CompactOutbound` | `RemoveRange` acked prefix of `Outbound` | After ack; list-shift cost under churn |
| Channel `DropWrite` | Drops excess moves when lane full | Moves only |
| Unacked &gt; 512 KB | Session closed | Blunt; does not shrink mailbox |

There is **no** “drop or replace a stale `PortBatch` sitting in the Akka mailbox.”

## Supersede / compact under egress backup — is it possible? Worth it?

### Short answer

**Partial yes, but not by invalidating REJECT/reliable with a later reject.** Treat unreliable snapshots and reliable chunks differently. Blind whole-batch drop is unsafe for the LAYER probe path.

### What can safely supersede

| Traffic | Can drop / rewrite when backed up? | Why |
|---|---|---|
| Unreliable STATE (and pure position views) | **Yes, in principle** | Next tick’s STATE replaces the last; old bytes are stale |
| HOTSPOT-only reliable | **Already coalesced** in `Outbound` | Same idea: latest jump wins while unacked |
| `REJECT` / `RESULT` / `INFO` / `LEAVE` / WELCOME blobs | **No free supersede** | Sequenced reliable; bot HOL/`ooo`/`rbuf` need that sequence. Dropping or rewriting breaks ack contract and can worsen `illegal LAYER accepted` |
| Whole `PortBatch` in mailbox | **Only if split** | Today the batch mixes reliable resends + STATE. Dropping it drops `REJECT` resends too |

### Options ranked for this codebase

1. **Highest leverage (matches Timeline): make egress keep up**  
   - Linux `sendmmsg` path already exists; macOS `sendto` is what the laptop profiles.  
   - Fewer datagrams per tick (STATE packing / nseg), or more send parallelism **without** sharing one mutable `PortBatch` across ticks.  
   - Measure `egress_mailbox_ms` (already in `GameMetrics`) on Release ramps.

2. **Mailbox stale-snapshot drop (worth pursuing only after a split)**  
   - Split Tell into e.g. `ReliableBatch` (must drain FIFO) vs `SnapshotBatch` (unreliable).  
   - Egress keeps “latest snapshot only”: if a newer `SnapshotBatch` arrives, discard the older unsent one.  
   - Do **not** drop the reliable lane.  
   - This is the real “supersede under backup” idea. Cost: API + metrics + careful buffer lifetime (fixes A/B clear races too if ownership is clearer).

3. **Deeper `PortBatch` queue / ring instead of A/B**  
   - Prevents Clear-while-send corruption when lag &gt; 1 tick.  
   - Does **not** by itself reduce `sendto` work; may increase memory and latency. Do this as a correctness fix if mailbox p99 &gt; ~1 tick.

4. **Reliable “reject invalidates older reject”**  
   - Generally **not worth it** for LAYER probes: the probe needs *that* reject for *that* attempt; coalescing rejects risks the bot never seeing the matching reply (see `layer-probe-findings.md`).  
   - HOTSPOT-style coalesce is the right pattern only for “latest value wins” frames.

5. **Stop packing STATE when mailbox lag high**  
   - Tick still sends due reliable (REJECT resends).  
   - Reduces send volume under backup; bots get stale views briefly. Worth a measured experiment if mailbox lag correlates with score cliffs.

### Recommendation

Locked into **Plan.md M6.1–M6.4**: measure mailbox lag → fix `PortBatch` ownership → pack-time STATE omission (split `LEAVE`, cap `nseg` at 255; one batch per tick; egress stays a sender) → skip interest under lag. Do **not** pursue “REJECT supersedes older messages in the pipe” — counters and probe semantics say reliable delivery must stay ordered and retained until ack; the Timeline says the cliff is **sendto / mailbox**, not reject priority. The mailbox drop of an unsent STATE suffix (option 2 above) is not the spec: the first datagram a client sees freezes `nseg`.

The Dec 9 exception at 27.3 s hinted that `PortBatch.Clear` races egress once a batch is still in the mailbox. The M6.1 ramp confirmed it below the mailbox-p99 gate: `Collection was modified` fired at 3k while mailbox p99 was 14–32 ms and `send_ms` p99 was 40–43 ms.

## M6.1 Release ramp (2026-12-10)

macOS Release, `PORT=7200`, `HOTSPOT_SEED=1`, density `terrain.txt`, `Features:LogTickTelemetry=true`. Not a Timeline capture. Bot: `tide-bot --mode ramp --start 1000 --step 1000 --step-secs 60 --max 3000`. Logs: `bench/m6.1-server.log`, `bench/m6.1-ramp.json`. Server rows below are the one-second stdout ring over the last ~45 s of each 60 s step. `send_calls` matched `send_dgrams` on every busy second (one `sendto` per datagram).

Bot: **1000 PASS** (tick p99 11 ms), **2000 PASS** (tick p99 19 ms, score 2000, 19452 bytes/player/s), **3000 FAIL** (tick p99 42 ms, missed ticks 0.14%, drops 6.5%, login timeouts 9.1%), then the default half-step **2500 FAIL** (login timeouts 10%).

| Players | mailbox p50 / p99 (ms) | send p99 (ms) | step / interest / pack p99 (ms) | datagrams/s | dgram share rel / STATE / TICK_END | byte share rel / STATE / TICK_END |
|---|---|---|---|---|---|---|
| 1000 | 1 / 3 (max p99 10) | 4 (max 14) | 5 / 2 / 1 | ~27k | 24% / 71% / 6% | 4% / 95% / 1% |
| 2000 | 2 / 9 (max p99 15) | 11 (max 20) | 7 / 3 / 3 | ~73k | 29% / 69% / 2% | 3% / 97% / 0.2% |
| 3000 | 3 / 14 (max p99 21; 32 on the climb) | 19 (max 40; 43 on the climb) | 25 / 15 / 6 | ~117k (~5900/tick) | 27% / 72% / 1% | 3% / 97% / 0.1% |

`rej_q` / `rej_hand` / `rej_ack` stayed matched, `rej_slow` 0, `rej_age_ms` p99 stayed in the 250 ms bucket, `rej_depth` p99 1, `nseg_trunc` 0. Reject age did not move with datagrams/s. The bytes are STATE. Reliable datagrams are numerous and small (INFO, REJECT, resend); at 3k `aged_sent` rose to about 14k in that window and was still about 3% of bytes.

Mailbox p99 did not cross 50 ms at 1k, 2k, or 3k. It crossed ~50 ms only in the last two seconds of the half-step teardown (72 ms, then 89 ms) and did not reach 100 ms. No settled count to attach a Timeline to. Per the gate, next work is datagram reduction / packing.

The depth-2 `Clear` race is already live below that line. `Collection was modified` fired at 21:26:37 (3k climb, mailbox p99 14–23 ms, `send_ms` p99 43 ms) and at 21:27:26 (late in the 3k step). `udp_fail` in the 3k minute was about 65k, clustered on those bursts, and that is when the bot recorded drops. `send_ms` approaching one tick is enough for `SnapshotAndPack` to `Clear` a batch egress is still walking, even while the mixed-port mailbox p99 stays under 50 ms. Packing that cuts STATE datagrams pulls `send_ms` down; it does not by itself make `Clear` safe.

## M6.2 Release ramp (2026-12-10)

Same command and machine class as the M6.1 ramp. `PortBatchPool` is in. Not a Timeline capture. Logs: `bench/m6.2-ramp.json`. Server rows are the one-second stdout ring, last ~45 s of each 60 s step, excluding the final blow-up seconds where `dgrams/s` left the ~117k band.

Bot: **1000 PASS** (tick p99 11 ms), **2000 PASS** (tick p99 16 ms), **3000 PASS** (tick p99 32 ms, missed ticks 0, drops 0, login timeouts 0). Score **3000**. M6.1 scored 2000 because 3000 failed (tick p99 42 ms, missed ticks 0.14%, drops 6.5%, login timeouts 9.1%).

| Players | mailbox p50 / p99 (ms) | send p99 (ms) | step / interest / pack p99 (ms) | datagrams/s |
|---|---|---|---|---|
| 1000 | 1 / 3 (max p99 10) | 4 (max 16) | 3 / 1 / 0 | ~27k |
| 2000 | 0 / 8 (max p99 15) | 10 (max 19) | 7 / 3 / 2 | ~68k |
| 3000 settled | 3 / 14 (max p99 28) | 17 (max 52) | 17 / 11 / 5 | ~116k |

`Collection was modified` did not fire. `udp_fail` stayed 0 for the whole run. Mailbox and send percentiles match M6.1, so the checkout stopped the clear-during-send drops without reducing `sendto` work.

The process then aborted (`exit 134`) about five seconds after the bot wrote the 3000 pass. The last five seconds left the settled band: `dgrams/s` 215k → 930k, `aged_sent` 59k → 760k, mailbox p99 268 → 1705 ms, `alloc_B` up to about 1.0 GB. Pack threw `InvalidOperationException: DATA datagram 1816 exceeds 1400`. `ack=0` shows up on the `layer_reject` lines in that window. The clear race is gone; an oversized reliable datagram at the end of the step is the new stop.

## Next measurements → Plan.md M6.1–M6.4

Tracked under **Plan.md §9 M6.1–M6.4** (egress flow). Summary:

1. **M6.1** — Done. Mailbox p99 stayed under one tick through 3k; STATE is ~72% of datagrams and ~97% of bytes. The depth-2 `Clear` race fired at 3k (see the M6.1 section above).
2. **M6.2** — Done. Checkout replaces A/B. The same ramp scores 3000 with no `Collection was modified` and `udp_fail` 0. Send cost is unchanged. The process still aborts: one `LEAVE` of 445 ids is a single frame, and `PackData` throws `DATA datagram 1816 exceeds 1400`.
3. **M6.3** — Done. `LEAVE` splits at 322 ids, a tick caps at 255 datagrams, and STATE is omitted while a batch is in flight. Check is CONFORMANT. The same ramp, tick logs off, still scores 3000 (tick p99 8 / 15 / 18 ms). 4000 and 3500 fail on visibility. The process does not abort. Mailbox, send, and `snapshot_omit` were not sampled. Report: `results/m6.3-ramp.json`. M6.4 removes the in-flight STATE omit.
4. **M6.4** — Near every tick, far only on the viewer's stripe, including while a batch is held. The 255 cap drops far records before near records. Release ramp scored **3000** (visibility 100% through 3000). 4000 collapsed with mailbox p99 about 40 s and `snapshot_omit` 0; the 3500 half-step received no ticks. Report: `results/m6.4-always-tier-ramp.json`. The sheds that skipped the far stripe are in `docs/m6.4-shed-review.md`.

## Reproduce (profile)

```bash
# server with Rider Timeline attach, or launch profile PORT=7000
# repo root bot — not a score run
./target/release/tide-bot --port 7000 --seed 1 --transport udp \
  --terrain submissions/fantasy-mmo-pilotMike/terrain.txt \
  --mode ramp --start 1000 --step 1000 --step-secs 60 --max 3000 \
  --out results/profile-egress-cliff.json
```

## Related docs

- `docs/layer-probe-findings.md` — LAYER probe miss vs reliable ack/`rbuf`
- `docs/layer-reject-metrics.md` — counter field definitions
- `Plan.md` — M6 baseline + M6.1–M6.4 egress flow track
