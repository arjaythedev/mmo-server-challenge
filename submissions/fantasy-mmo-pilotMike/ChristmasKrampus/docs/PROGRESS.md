# ChristmasKrampus progress

Newest on top. Start of work: 2026-12-23 21:51 CST (K1 budget: conformant by 2026-12-24 11:51 CST).

| Date | Packet | Commit (krampus/main) | Result |
|---|---|---|---|
| 2026-12-23 | K0 | 2f638ec | L0 PASS (manager rerun: 29/29 Krampus, 220/220 old server, 35 s). L1 not applicable (placeholder Main). Measurement at 15k, seed 111111/222222: visible set p50/p90/p99/max = 23/1108/1526/1927 (hot viewers 1346/1523/1651/1927); near(<=50) 3/149/213/363 (hot 149/175/230/363). Bot side 32,202 B and 38.4 datagrams per player per s. Old server CPU: near walk 19 ms/tick, far walk 36 ms/tick. Decision: H1 not default (adds ~47% records, 32 to 44 KB/player/s), H2 bitset adopted (cap 32k suggested). Detail: visibility-findings.md |

## Notes
- Test framework is NUnit (the old test project uses NUnit, not xunit as PACKETS.md says).
- Measurement used a patched scratch build of the old server (bench/k0-probe.patch). Harness v2 did not set KEEP_RADIUS (155 used, run.sh uses 150).
- build-krampus.sh keeps ServerGC=true; PLAN 3.1 wants it measured off (K1/K2).
- Bot traffic rule: step fails only if over budget (100,000 B/s or 100 datagrams/s averaged) AND the bot loop is slow.
