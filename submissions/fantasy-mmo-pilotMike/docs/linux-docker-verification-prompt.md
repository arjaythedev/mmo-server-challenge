# Continuation prompt: Linux-in-Docker verification

The session is a **verification / measurement** discussion and a small test harness if needed. Prefer outlining a Docker Linux plan and a pass/fail checklist before large code changes. Do not treat Docker Desktop numbers as official egress capacity. Do not edit `Plan.md` unless the user asks. `Plan.md` stays the spec. This file is a handoff, not a second design.

## Where the work is

- Repo: the MMO server challenge. The entry is `submissions/fantasy-mmo-pilotMike/`.
- Branch context when this prompt was written: `refactorings` (post–M6.5 egress slot; World split into packer / reliable / interest / session table). Re-check `git log -1` and `AGENTS.md` before trusting scores below.
- Read first: `AGENTS.md`, `Plan.md` §7.3 (who owns what) and M6.5 notes, `FantasyPilotMike/Transport/PortIo.cs` (Linux `sendmmsg` vs macOS `sendto`), `FantasyPilotMike/Hosting/OsTickSchedule/` (macOS-only today), `FantasyPilotMike/Program.cs` (wires `MacOsTickSchedule` only when `OperatingSystem.IsMacOS()`).
- Reference server for behavioral A/B: Rust `crates/server` + `./target/release/tide-bot`. Do not rewrite the reference; compare against it.
- There is **no Dockerfile in this entry yet**. Plan.md deferred packaging toward M7; this prompt is the early Linux smoke path on a Mac host.

## Why Docker Linux (and what it is not)

**Use it for:** Linux-only code paths and correctness under a Linux userspace.

| Area | Why Linux Docker matters |
|---|---|
| Egress | `PortIo.Send` uses **`sendmmsg`** on Linux and **`sendto` per datagram** on macOS. Mac profiles do not exercise the scoring OS’s send path. |
| Tick clock | macOS needed special scheduling (below). Linux currently gets **`IOsTickSchedule? = null`**. Must verify whether the 50 ms grid holds under load without a Linux policy, or whether a `LinuxOsTickSchedule` is required. |
| Sockets / pinning | Retained MTU slots and `sendmmsg` pinning assumptions are Linux-oriented. |
| Reference A/B | Same container network + same `tide-bot` against FantasyPilotMike vs reference catches protocol and Linux-path bugs, not absolute Mbps.

**Do not use Docker Desktop as:** the ground truth for “are we maxed on egress?” Virtualized UDP and the Mac VM layer distort `send_ms`, mailbox lag, and ramp cliffs. Official scoring is a bare(ish) Ubuntu 8-vCPU box. After Docker smoke is green, confirm capacity on a real Linux host or VM with bridged/host networking—not only Docker Desktop.

## What macOS already does for the step clock

Background `Sleep(50)` on macOS was coalescing (~125 ms), so the clock catch-up published multiple snapshots back-to-back and the single egress slot dropped work egress had not taken.

Mitigation (tick thread only):

- `MacOsTickSchedule` (`Hosting/OsTickSchedule/MacOsTickSchedule.cs`): `pthread_set_qos_class_self_np` **user interactive**, then a preemptible **Mach time-constraint** policy (period ≈ 50 ms, computation ≈ 40 ms, constraint ≈ 48 ms).
- Wired in `Program.cs`: `OperatingSystem.IsMacOS() ? new MacOsTickSchedule() : null`.
- `ServerRuntime` comments note Linux may need an analogue; that is still unproven.

**Linux verification must answer:** under Docker Linux (and later bare Linux), with tick telemetry on, do `late_ms` / missed ticks stay acceptable at a few thousand bots **without** a Linux scheduler tweak? If sleeps bunch or `late_ms` p99 climbs while interest/pack stay cheap, design a `LinuxOsTickSchedule` (e.g. `SCHED_FIFO`/`SCHED_RR` with care, or `pthread` nice/affinity—decide from evidence, do not copy Mach APIs).

## Suggested Docker smoke (outline)

Goals: boot server on Linux, hit `sendmmsg`, run `tide-bot --mode check`, optionally a short hold, and log tick scheduling + send counters. Exact image/tag and compose file are left to the implementer; keep UDP ports **7200–7215** published (or `7100+` if 7000 is taken on the host).

Checklist the session should produce or fill:

1. **Build** Release `FantasyPilotMike` for `linux-x64` (SDK 11 per `global.json`; image must have that SDK or publish self-contained).
2. **Run server** in Linux container: `PORT=7200`, `HOTSPOT_SEED=1`, `Features:LogTickTelemetry=true`, terrain mounted or copied (`terrain.txt`).
3. **Confirm Linux path:** startup must **not** print macOS `tick scheduling qos=…` (no `MacOsTickSchedule`). Optionally add a one-line `tick scheduling os=linux applied=false` (or true once a Linux helper exists) so logs are unambiguous.
4. **Confirm egress path:** under load, `send_calls` vs `send_dgrams` on Linux should reflect **batched** sends where `sendmmsg` succeeds (not necessarily 1:1 like macOS `sendto`). Record a short tick-stats sample.
5. **`tide-bot --mode check`** from host or a second container on the same Docker network: seed 1, terrain file, 200 bots, ≥65–120 s. Expect **CONFORMANT**.
6. **Optional short hold:** `--mode hold --count 1000 --secs 60` (or 2000) as a Linux-path stress smoke—not a score claim.
7. **Optional reference A/B:** same bot command against the Rust reference on Linux Docker; note first failing check or hold count, not Mbps.
8. **Tick grid:** from server logs, report `late_ms` p50/p99, missed-tick signals from the bot, and whether sleeps look bunched. If bunched → Linux tick-schedule follow-up.

Example host-side bot shape (adjust ports/paths):

```bash
./target/release/tide-bot --port 7200 --seed 1 --transport udp \
  --terrain submissions/fantasy-mmo-pilotMike/terrain.txt \
  --mode check --count 200 --secs 120
```

## Known Linux-only / Linux-sensitive bug surface

Use this list when triageing failures that never show on Mac:

- `sendmmsg` partial sends, `EINTR`, vector length caps, pinned buffer lifetime (`PortBatch` / `SendVectors`).
- Behavior when `sendmmsg` is unavailable or fails (fallback vs hard fail—read `PortIo`).
- Thread pool / Akka egress-dispatcher interaction under Linux scheduling without QoS.
- File paths and `terrain.txt` copy-to-output inside the container.
- UDP bind `PORT..PORT+15` and Docker port publishing (all 16 ports).

## Discuss these, and stop at a recommendation

1. Minimal Dockerfile / compose for **check + tick-log smoke** (not a full scoring harness).
2. Pass/fail criteria for “Linux path verified” vs “egress capacity measured” (keep those separate).
3. Whether evidence from Docker Linux already justifies a `LinuxOsTickSchedule`, or only a logging stub until bare-metal/VM numbers exist.
4. What **not** to optimize from Docker Desktop `send_ms` alone.

Deliverable of the discussion: a short recommended procedure (commands + checklist) and an explicit note on tick-scheduling verification for Linux. Implement the Dockerfile only if the user asks after that recommendation.
