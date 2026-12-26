# Threading models of the other entries, and the benchmark box

Tags: **[M]** measured on our runs or artifacts, **[C]** read from another entry's code or README (via `../docs/top-entries-comparison.md`), **[I]** inference, **[?]** not known.

## 1. The benchmark box

- Server: AWS `c6in.2xlarge`: **8 vCPU = 4 physical cores x 2 hardware threads (SMT)**, Xeon 2.9 GHz, ENA NIC (12.5 Gbps), 16 GB. `Environment.ProcessorCount` = 8 **[M]**. Load generator: a separate `c6in.8xlarge`. The server runs as `entrant` under systemd (`LimitNOFILE=1000000`), no root, no IRQ affinity changes (`setup.sh` is sysctl only).
- Eight busy threads do not give eight cores of work. Two threads on one core share its execution units and L1/L2, so a pair usually delivers about 1.2–1.3x one thread **[I]**, so the box is worth about 5 core-equivalents. Our official pool cost per player-tick was 5.8 µs against 3.1 µs on a local E-core harness with no SMT **[M]**, which fits the penalty.
- **Unknown [?]:** which vCPU numbers are siblings. Common on EC2 is cpu `n` paired with `n + 4`, but nothing in our artifacts confirms it. The local dev box has no SMT (`thread_siblings_list` of cpu4 is just `4`), so no local test can show sibling effects. The current server does not log the topology; the next build should print `ProcessorCount`, each CPU's `thread_siblings_list`, and `nproc` at startup (`KRAMPUS_CPU_MAP` exists for overriding the pin order).
- Softirq work (NIC TX completion, RX) runs on the same 8 vCPUs, and ENA has 8 queues **[C]**. It is not free headroom: our official log showed gc pauses of 8–17 ms and `cpu_irq%`, but no allowance counters moved **[M]**. The NIC is not the limit.
- The hotspot surge every 60 s doubles datagrams (674k to 1.14M/s) and bytes (about 660 to 1,320 MB/s) **[M]**. Every 45 s ramp window contains one, so burst CPU decides the score.

## 2. What the other entries do

| Entry (score) | Threads | Socket and slot ownership | Send | Pinning |
|---|---|---|---|---|
| #18 Subota (27k) **[C]** | 8 identical workers; each tick: recv, sim own players, one barrier, rebuild private index, build, send, all in lockstep | socket `s` goes to worker `s mod workers`; each worker owns its sessions | one `sendmmsg` entry per player and tick (train of 1,395 B segments, GSO), inline | optional, off by default |
| #20 AGI (23k) **[C]** | rayon pool of 8, 16 chunks per tick; build and send in the same worker | 16 sockets shared across chunks | GSO up to 46 segments; 16 clients per `sendmmsg` so the packed bytes stay in cache | optional, off |
| #7 Snow Man (22k) **[C]** | 8 pinned workers; ingest, then send phase with work stealing (14k to 18k from stealing alone) | per-worker | GSO grouped per client; fixed transmit hash per socket (one NIC queue per socket) | pinned |
| #9 ABYSS (19k) **[C]** | C, topology-aware pinning, IRQ/XPS/ethtool tuning in `setup.sh` (not allowed for us) | per-worker | GSO | topology-aware |
| Ours `3365485` (14k) **[M]** | tick thread (clock, drain, move, grid) + `Parallel.For` pool (8) for interest and pack + 4 egress threads + 2 ingress sweepers + Akka dispatcher threads + Server GC: about 20 runnable at the burst, about 50 threads alive | actors own sockets; egress thread = `port % 4`; hand-off of packed batches across cores | per-viewer GSO train from separate egress threads after pack on other cores | none (`EGRESS_NICE=10`) |

Pattern: every faster entry runs **one population of N threads (N = 8)**, each thread owns a slice of sockets and players, builds a viewer's datagrams and sends them from the same core, and meets the others at one barrier per tick. Nobody has a separate egress thread class. **[C]**

## 3. What this means for the upcoming "egress on 8 cores" work

Eight workers that each do build + send inline on the 8 vCPUs is the right shape: it is what #18, #20 and #7 do on this same box. Things to verify before and after the change:

1. **Thread count.** Total runnable threads in steady state should be about 8 workers and nothing else. Check `/proc/<pid>/task` count and the `thr[...]` classes (stats line) at the burst: no separate egress, pool, tick or ingress classes beyond the workers, and no spinning helpers.
2. **Spin barriers.** With 8 workers on 8 vCPUs, any other runnable thread (GC, finalizer, softirq on a worker's CPU, systemd) stalls a pure-spin barrier for a scheduler quantum. Use spin-then-block (about 20 µs of spin, then a futex or `ManualResetEventSlim`). Measure barrier wait per worker.
3. **Socket-to-worker mapping.** 16 ports over 8 workers is 2 each. A viewer's datagrams must be sent from the socket that player connected through (the client's port), so worker = `port % 8` already fixes who sends for whom. Verify per-worker load balance at the hotspot: the hotspot concentrates players but they arrive through all 16 ports, so imbalance should be small. Measure the slowest-worker time against the mean.
4. **Pinning.** Pinning worker `w` to vCPU `w` assumes siblings are far apart. If `w` and `w+1` are siblings, the first four workers share two cores and the scheduler cannot spread them. Print the sibling map, and make the CPU order configurable. Unpinned is a legitimate fallback (#18 and #20 default to it).
5. **GC.** Fixed memory and no per-tick allocation (flat `GC.CollectionCount` after warmup). Our official log had gc pauses of 8–17 ms at join waves; a pause stops all 8 workers at the barrier.
6. **`sendmmsg` back-pressure.** Never block a worker in a send. On EAGAIN/ENOBUFS keep the remainder for the next tick's head and count `send_fail`. Official counters so far: `send_fail=0`, `txq_stop=0`, `gso_off=0` **[M]**.
7. **Late ticks.** One late worker holds all 8. Keep the skip-to-elapsed-tick rule (`TICK_CATCHUP`, default 1) at the first barrier.
8. **Harness caveat.** Local harness v2 reproduces the official `ProcessorCount` (8 via `DOTNET_PROCESSOR_COUNT=8`) and oversubscription, but on 4 E-cores without SMT, and it overstates the official box by about 20–25% **[M]**. It can show that a change helps or hurts; it cannot show sibling effects. Gate on relative A/B results.

## 4. Open questions for the owner

- Can someone read `/sys/devices/system/cpu/cpu*/topology/thread_siblings_list` and `ethtool -S` from a real `c6in.2xlarge`? One startup line in the next official log would answer the first question (the current scoring `run.sh` turns stats off, so the line would need `KRAMPUS_STATS=1` or a one-off diagnostic build).
- Is the surge also in the official hold, not just the ramp? (Our 14k official hold passed, so the burst is survivable there.)
