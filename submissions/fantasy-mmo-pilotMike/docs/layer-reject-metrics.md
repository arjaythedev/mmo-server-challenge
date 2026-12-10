# LAYER reject metrics

Later runs and the working plan are in `docs/layer-probe-findings.md`. This file is the counter definitions and the first instrumented ramp.

The 1,000-bot ramp fails on `illegal LAYER accepted` while `layer_fail` stays 0. That counter is the bot's 2-second "nobody answered" timeout, not an illegal layer stored in `TICK_END`. This note is the instrumentation added to see whether the server queued the `REJECT`, sent it, and saw an ack, and what the first instrumented ramp showed.

`System.Diagnostics.Metrics` is the source of truth (meter `FantasyPilotMike`). The process still prints one stdout line a second. An OTLP exporter starts only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. There are no traces. `FirstSentTick` is still overwritten on resend, so the resend cadence is unchanged. `CreatedTick` on each outbound chunk is the apply tick used for age.

## What is counted

High-rate world events accumulate on the tick thread and flush once at the end of `World.Step`. Ingress and egress use `Interlocked`. Nothing is tagged with a session, player, or sequence.

| Field | Where it moves |
|---|---|
| `layer_enq` | `IngressActor` after a `LAYER` `TryWrite` succeeds |
| `layer_park` | In-order `LAYER` added to `ParkedLayers` |
| `layer_ooo_drop`, `ooo_max` | Gap buffer drop, and the deepest gap buffer seen in the second |
| `rej_q` | `ApplyParkedLayers` appended `REJECT` 0x04/16 |
| `rej_sent` | That chunk was packed into a datagram this tick |
| `rej_hand` | Egress handed those frames to the socket |
| `rej_ack` | Cumulative `PeerAck` passed the sequence |
| `rej_skip` | The 16-per-tick aged-resend cap walked past a reject |
| `rej_age_ms` p99 | Apply tick to ack. Bucket upper bounds. `rej_slow` is acks older than 2 s |
| `rej_depth` p99 | Unacked sequences ahead of the reject chunk. 16 is the resend cap |
| `nseg_max`, `nseg_trunc` | Largest `nseg` before the wire byte cast, and casts above 255 |
| `aged_sent`, `aged_skip` | Aged resends included, and ones the cap skipped |
| `send_ms` | Time in the egress `sendmmsg` / `sendto` loop. `send_calls` is syscall count, `send_dgrams` is datagrams that entered the kernel. `drain_ms`, `grid_ms`, `interest_ms`, and `pack_ms` split `step_ms` |
| `gc_pause_ms`, `alloc_B`, `ingress_alloc_B`, `gen2` | Runtime sample on the report timer. `ingress_alloc_B` counts extra payload copies. Steady-state DATA parses the receive buffer in place, so this stays 0 |

`step_ms`, `late_ms`, and `egress_mb_ms` are the same rings as the M5 line. Sorting and `Console.WriteLine` run on a one-second timer, not inside `Step`.

## How to read a failing second

Compare the window deltas, not the process lifetime.

- `layer_enq > 0` and `rej_q ≈ 0`, with `layer_ooo_drop` or `ooo_max` stuck: the probe never became a reject.
- `rej_q > 0`, `rej_sent ≈ 0`, `rej_skip > 0`: queued, then starved by the resend cap.
- `rej_sent > 0` and `nseg_trunc > 0`: packed with a wrapped `nseg`.
- `rej_sent ≈ rej_hand`, acks lag, `rej_depth` p99 > 16, `rej_age_ms` p99 > 2000: sent once, and the in-order prefix did not arrive inside the probe window.
- Acks catch sends and age stays under 2000 ms: the server saw a cumulative ack inside the deadline.

The exact check allows one `layer_probe_fail`. Two or more fails the step.

## 1,000-bot ramp

Release server, `PORT=7100`, `HOTSPOT_SEED=1`, then:

```bash
./target/release/tide-bot --port 7100 --seed 1 --transport udp \
  --mode ramp --start 1000 --step 1000 --step-secs 60 \
  --out submissions/fantasy-mmo-pilotMike/bench/ramp-otel.json
```

Result: **1,000 FAIL**, **500 PASS**, score **500**. At 1,000 bots, `illegal LAYER accepted 4/626`, tick p99 6 ms, `layer_fail` 0. The 500-bot step was `1/357`, which the exact check allows. Report: `bench/ramp-otel.json`.

During the 1,000-bot stretch of `bench/server-otel.log` (datagrams around 20k/s):

| Counter | Total or peak |
|---|---|
| `rej_q` / `rej_sent` / `rej_hand` / `rej_ack` | 630 / 630 / 630 / 629 |
| `rej_slow`, `rej_skip`, `aged_skip`, `nseg_trunc`, `layer_ooo_drop` | 0 |
| `rej_age_ms` p99 | 100–250 |
| `rej_depth` p99 | 1 |
| `nseg_max` | 3 |
| `ooo_max` | 0 |
| ingress held, pauses, move drops, `udp_fail` | 0 |
| step p99 / mailbox p99 / tell p99 | 0–2 ms / ~2 ms / 0–2 ms |

Across the whole active ramp, 1,050 rejects were queued and 1,048 were acked. None of those acks were older than 2 seconds. The resend cap, the `nseg` cast, the gap buffer, ingress backpressure, and GC pauses (about 1–2 ms, one 11 ms sample while bots were still connecting) do not explain the 4 timeouts.

The server recorded those rejects as acked inside the bot's window. `layer_fail` 0 means `TICK_END` never adopted the illegal layer. The remaining gap is on the bot's side of that ack: the reliable sequence was acknowledged, and `layer_pend` was still waiting when the 2-second timer fired. A one-second process-wide counter cannot name which of the 626 probes those 4 were.
