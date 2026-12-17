# Telemetry

Xenofauna writes telemetry from the heartbeat goroutine to stderr. It adds no
network service, no external collector and no dependency. The official
benchmark captures only the last 2 MB of each stage log, so records are compact,
one JSON array per line, and the exporter enforces its own byte budget.

## Format

Every line is one JSON array. Element 0 is the schema version (`1`) and element
1 is the record kind. Field positions are fixed by the schema version; names
below are documentation for offline decoders.

All durations are integer microseconds unless the field name ends in `_ms`.
`ts_ms` is wall epoch milliseconds. Counter and histogram values are deltas
since the preceding heartbeat window unless listed as totals.

## Record kinds

- `m`: startup metadata. Emitted once, first.
- `w`: regular window delta, every `XF_HEARTBEAT` interval (default 10 s).
- `d`: sparse histogram detail for an abnormal `w`.
- `s`: one slow tick from the top-5 ring for the preceding window.
- `a`: cumulative anchor, every 60 s, for tail-truncation recovery.
- `j`: hotspot jump start marker.
- `J`: resolved hotspot jump report with 1 s, 2 s and 3 s buckets.

Every line starts with `[1,"kind",seq,...]`. `seq` starts at 1 and increments
for every line actually written.

### `m` metadata

`[1,"m",seq,ts_ms,heartbeat_ms,gomaxprocs,bound0,...,boundN]`

The trailing values are the histogram bucket upper bounds in microseconds.
Sparse histograms in `d` use indices into this array; the overflow bucket is
`len(bounds)`.

### `w` window

`[1,"w",seq,ts_ms,tick,window_ms,players,sessions,...]`

Field order after `sessions`:

1. `ticks`, `slow`, `late`, `missed`, `resyncs`, `catchup`
2. `tick_p50_us`, `tick_p95_us`, `tick_p99_us`, `tick_max_us`
3. `interval_p99_us`, `start_lag_p99_us`, `lateness_p99_us`
4. `send_lock_wait_p99_us`, `send_pack_p99_us`
5. `schedule_p99_us`, `schedule_wait_p99_us`, `queue_age_p99_us`
6. `send_syscall_p99_us`, `send_batch_p99_us`, `read_syscall_p99_us`,
   `read_process_p99_us`
7. `queue_high_water`, `input_high_water`, `backlog_bytes`, `oldest_ms`
8. `cpu_cores_x100`, `alloc_bytes`, `gc_cycles`, `gc_pause_us`
9. `reliable_resends`, `reliable_acks`, `reliable_timeouts`
10. `input_drops`, `queue_evictions`, `state_drops`, `send_drops`,
    `would_block`, `read_errors`, `write_errors`, `malformed_frames`
11. `datagrams_in`, `bytes_in`, `datagrams_out`, `bytes_out`
12. `hotspot_frames`, `hotspot_bytes`, `info_bytes`, `leave_bytes`,
    `reliable_payload_bytes`
13. `scheduler_passes`, `scheduler_due`, `reliable_arena_compactions`,
    `reliable_arena_compacted_bytes`
14. `sched_p50_us`, `sched_p95_us`, `sched_p99_us` from Go scheduler latency
15. `gc_cpu_cores_x100`, `user_cpu_cores_x100`
16. `udp_in_datagrams`, `udp_out_datagrams`, `udp_no_ports`, `udp_in_errors`,
    `udp_rcvbuf_errors`, `udp_sndbuf_errors`, `udp_in_csum_errors`
17. Eight phases in order `inbound`, `movement`, `hotspot`, `species`,
    `snapshot`, `reliable`, `send`, `send_pack`; each phase contributes
    `p50_us`, `p95_us`, `p99_us`, `max_us`.

A `w` record has 106 elements. `tick` is the cumulative tick count at the
sample. Wire frame ticks are world ticks and are one less than the count for a
tick that has completed.

These counters are deltas over the window unless noted. `hotspot_frames` and
`hotspot_bytes` count HOTSPOT wire frames (envelope and payload) appended during
the tick send phase; `info_bytes` and `leave_bytes` count INFO and LEAVE wire
frame bytes. `reliable_payload_bytes` counts frame-run bytes accepted into the
net reliability queue, whether queued between ticks (`SendReliable`) or staged
for a tick (`SendTick`). `scheduler_passes` counts `schedule()` calls;
`scheduler_due` sums due sessions popped across those passes in one add per
pass. `reliable_arena_compactions` counts session reliable-arena compactions
and `reliable_arena_compacted_bytes` is the live body bytes retained after
compaction.

### `d` detail

Emitted immediately after a `w` when any of `slow`, `missed`, `resyncs`,
`catchup`, `reliable_resends`, `reliable_timeouts`, `input_drops`,
`queue_evictions`, `state_drops`, `send_drops`, `would_block`, `read_errors`,
`write_errors` or `malformed_frames` is non-zero, or when `backlog_bytes` is at
least 262144 or `oldest_ms` is at least 250. `late` does not trigger detail:
normal 50 ms timer jitter makes it non-zero in most windows.

`[1,"d",seq,ts_ms,tick,window_seq,hist...]`

`window_seq` is the preceding `w` sequence number. The remaining elements are
sparse flat histograms `[bucket_index,count,bucket_index,count,...]`, in this
order: tick, interval, lateness, start lag, send lock wait, send pack, scheduler
pass, scheduler wait, queue age, send syscall, send batch, read syscall, read
process, then the eight phases in phase order.

### `s` slow tick

The recorder keeps the five slowest ticks in each heartbeat window. A tick is a
candidate when its total duration exceeds 50 ms or its interval from the
previous tick exceeds 50 ms.

`[1,"s",seq,ts_ms,tick,period_tick,interval_us,total_us,missed,players,backlog_bytes,oldest_ms,queue_high_water,input_high_water,p0,p1,p2,p3,p4,p5,p6,p7]`

`tick` is the cumulative tick count at the slow tick and `period_tick` is
`tick % 1200`. `p0` through `p7` are the per-tick phase durations in phase
order. There are 22 elements.

### `a` anchor

`[1,"a",seq,ts_ms,tick,ticks,late,missed,slow,resyncs,catchup,datagrams_in,datagrams_out,bytes_in,bytes_out,reliable_frames,reliable_resends,reliable_timeouts,send_drops,queue_evictions,state_drops,input_drops,would_block,write_errors,read_errors]`

All fields after `tick` are cumulative totals. There are 25 elements.

### `j` and `J` hotspot jump

A real period change (not initial period 0) emits `j` immediately:

`[1,"j",seq,ts_ms,period,tick,hx,hy,players]`

`hx` and `hy` are rounded to one decimal. `tick` is the wire tick that caused
the jump.

About one second, two seconds and three seconds after the marker, one `J`
record is emitted:

`[1,"J",seq,ts_ms,period,tick,hx,hy,[body0],[body1],[body2]]`

Each `body` uses the same field list as a `w` record starting at index 3
(`ts_ms`, `tick`, `window_ms` through the 32 phase values). Jump buckets use
their own previous snapshot and their own runtime and kernel samplers, so they
do not alter normal heartbeat deltas. If `J` has not finished when a heartbeat
ticker fires, the regular `w` is still emitted normally.

## Sampling and overhead

- Tick path: fixed-size per-tick phase array, one fixed top-5 slow-tick ring
  touched only on candidate ticks, and atomic counter adds from send workers
  once per worker per tick. No formatting, no file reads and no allocations on
  the ordinary tick path.
- Observer path: all JSON formatting, `runtime/metrics` sampling and
  `/proc/net/snmp` reads happen in the heartbeat goroutine. Each reader,
  writer and scheduler handle buffers its own histogram samples under a
  per-handle mutex; publication merges the registered handles without a global
  observer lock.
- Network timing is sampled once per read batch, writer batch and `sendmmsg`
  attempt in the reader and writer goroutines, not per datagram. Read-syscall
  samples wrap the receive call, including its readiness wait on a blocking
  batch read; send-batch and send-syscall samples wrap only the writer work.
  Reader and writer batches reuse timestamps across adjacent phases (the
  previous batch end starts the next read syscall, and the post-pop timestamp
  starts both queue-age and send timing), and timers are not read at all when
  telemetry is disabled.
- Scheduler due count is one atomic add per scheduler pass.
- Reliable arena compaction counters are touched only on the rare compaction
  path.

## Budget and tail safety

- Soft budget: 1 MiB. After it is reached, regular `w` records are emitted at
  most every three heartbeat intervals. Slow, abnormal, anchor and jump records
  retain their normal cadence.
- Hard budget: 1.5 MiB. No further lines are written, leaving over 400 KB
  below the official 2,000,000-byte tail cap.
- Every line is self-contained. The parser can discard a partial first line
  after tail truncation and decode all remaining lines. `seq` exposes gaps.
- Normal `w` lines are sized for roughly 0.5 KB; `d` and `J` lines carry the
  expensive histogram detail only when an incident occurs.
