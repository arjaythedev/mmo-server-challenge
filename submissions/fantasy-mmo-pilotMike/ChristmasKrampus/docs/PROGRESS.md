# ChristmasKrampus progress

Newest on top. Start of work: 2026-12-23 21:51 CST (K1 budget: conformant by 2026-12-24 11:51 CST).

| Date | Packet | Commit (krampus/main) | Result |
|---|---|---|---|
| 2026-12-24 | K2 (T0, T1 pending L3) | merge of 8916e2d | L0 PASS (95/95, 220/220). L1 CONFORMANT at N=8 (k2a-L1-n8, k2b-L1-n8 jitter p95/p99 4/6 ms) and N=1 (k2a-L1-n1). L2 START=8000 (k2-L2, N=8 default, seeds 602928129/247019664): 8000/9000/10000 PASS, p95/p99 21/23, 27/30, 28/32 ms, input p95 61/72/77 ms, vis 100%, tie-break 18,100 B/player/s, 0 skipped. 10k hold seeds 111111/222222, us per player-tick (user/kernel): N=8 pinned 12.3-13.0 (4.3/8.0-8.7); N=8 unpinned 12.5; N=4 pinned 11.9-12.8; OLD SERVER 10.8 (4.5/6.3), jitter p95 17 vs Krampus 25-27 ms. Krampus user CPU ~10% lower, kernel (sys+softirq) higher: packet goal 'faster than old server' NOT met on harness v2. 15k hold N=4: PASS, 9.2 us/player-tick, P2 mean 0.21 ms (serial kept). send_fail 0, GC flat. Pin default: topology-aware pinned. |
| 2026-12-23 | K1 (T0) | cb4142d | L0 PASS (90/90 Krampus, 220/220 old). L1 CONFORMANT twice at KRAMPUS_WORKERS=1 (k1b1; manager k1b-mgr seeds 568915538/460422323, jitter p95/p99 2/3 ms, input p95 45 ms, 0 wrong). L2 START=1000 (k1-L2, seeds 443765230/271152276): 1000/2000/3000 PASS, p95/p99 9/10, 18/20, 27/29 ms, input p95 52/60/72 ms, vis 100%, score 3000, tie-break 4,529 B/player/s, 0 skipped ticks. GC flat after warmup (20/8/5 throughout; tick path 0 B allocated). CPU per player-tick, N=1: 10.9 us at 3k, 6.4 us at 5k; kernel time dominates (~24 of 32 ms/tick at 5k). Startup RSS ~680 MB at cap 40k (+~57 MB pool reserve). |
| 2026-12-23 | K0 | 2f638ec | L0 PASS (manager rerun: 29/29 Krampus, 220/220 old server, 35 s). L1 not applicable (placeholder Main). Measurement at 15k, seed 111111/222222: visible set p50/p90/p99/max = 23/1108/1526/1927 (hot viewers 1346/1523/1651/1927); near(<=50) 3/149/213/363 (hot 149/175/230/363). Bot side 32,202 B and 38.4 datagrams per player per s. Old server CPU: near walk 19 ms/tick, far walk 36 ms/tick. Decision: H1 not default (adds ~47% records, 32 to 44 KB/player/s), H2 bitset adopted (cap 32k suggested). Detail: visibility-findings.md |

## Notes
- Test framework is NUnit (the old test project uses NUnit, not xunit as PACKETS.md says).
- Measurement used a patched scratch build of the old server (bench/k0-probe.patch). Harness v2 did not set KEEP_RADIUS (155 used, run.sh uses 150).
- build-krampus.sh keeps ServerGC=true; PLAN 3.1 wants it measured off (K1/K2).
- Bot traffic rule: step fails only if over budget (100,000 B/s or 100 datagrams/s averaged) AND the bot loop is slow.
- K1 open items for K2: GSO fallback is process-wide (make per port); HOTSPOT coalescing not ported; OOO buffer can still double (16 to 256) after a loss burst.
- K2: Krampus is kernel-heavy on loopback (burst send from all workers at once is the hypothesis; perf unavailable, perf_event_paranoid=4). Bytes per player equal to old server. Candidate for K4.
- Shared machine: builds wrapped in plain `flock` leave MSBuild/VBCSCompiler holding the lock fd; use `flock -o` or MSBUILDDISABLENODEREUSE=1 and UseSharedCompilation=false.
