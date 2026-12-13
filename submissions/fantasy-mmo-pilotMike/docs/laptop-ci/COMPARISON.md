# Laptop CI rehearsal (2026-12-13)

Local mirror of GitHub Actions conformance checks from `.github/workflows/ci.yml`, run on this Ubuntu 26.04 laptop (16 vCPU, 61 GiB). **Not** an official `c6in.2xlarge` score.

## Method

Same bot flags CI uses:

```text
tide-bot --port 7000 --seed 42 --transport udp --mode check --count 200 --secs 120
```

| Server | Start | Terrain |
|---|---|---|
| FantasyPilotMike | `PORT=7000 HOTSPOT_SEED=42 ./run.sh` (publish binary) | `submissions/fantasy-mmo-pilotMike/terrain.txt` |
| Tidepool (reference) | `HOTSPOT_SEED=42 tide-server --port 7000 --ports 16 --transport udp` | `data/tidepool_terrain.txt` |

Host notes that blocked a naïve agent/shell run: Cursor’s agent env ships a snap `DOTNET_ROOT` and triggers a HostBuilder config-reload loop; starting the publish binary under a clean `env -i` (as a normal laptop terminal does) is fine. `install.sh` on this box used `libicu78` and replaced a snap symlink at `/usr/local/bin/dotnet`.

## Verdict

| Entry | Result | Bot exit |
|---|---|---|
| **FantasyPilotMike** | **CONFORMANT** | 0 |
| **Tidepool (reference)** | **CONFORMANT** | 0 |

## Side-by-side (200 players / 120 s)

| Metric | FantasyPilotMike | Tidepool |
|---|---|---|
| Tick jitter p50 / p95 / p99 | 1 / 1 / 2 ms | 2 / 3 / 3 ms |
| Input latency p95 / p99 | 45 / 46 ms | 46 / 50 ms |
| Missed ticks + drops | 0% + 0% | 0% + 0% |
| Visibility | 100% (295 697 checks) | 100% (301 627 checks) |
| Moves / USE | 481 086 / 3 463 | 480 915 / 3 365 |
| Hotspot chasers (period samples) | ~45% | ~53% |
| Core check failures | 0 | 0 |

Raw bot transcripts: `fantasy-pilotmike-check.txt`, `tidepool-check.txt` (server stdout: `*-server.txt`).

## Ramp (relative laptop comparison)

Official bot args from `ops/bench/drive.sh` (not a `c6in.2xlarge` prediction):

```text
tide-bot --mode ramp --start 1000 --step 1000 --step-secs 60 --window 45 --half 500
```

Each entry used its own terrain (same as CI). Fresh server process per ramp. Seed 42.

| Entry | Ramp score | Tie-break (B/player/s) | First fail | Half-step |
|---|---|---|---|---|
| **FantasyPilotMike** | **9 000** | 79 922 | 10 000 (tick p95/p99 1860/1952 ms) | 9 500 FAIL |
| **Tidepool (reference)** | **16 500** | 74 454 | 17 000 (tick p95/p99 804/888 ms) | 16 500 PASS |

Laptop ratio: FantasyPilotMike ramp score is **~55%** of Tidepool on this machine (9 000 / 16 500).

### Overlapping steps (tick p95 ms)

| Players | FantasyPilotMike | Tidepool |
|---|---|---|
| 1 000 | 4 | 4 |
| 2 000 | 9 | 6 |
| 3 000 | 17 | 9 |
| 4 000 | 25 | 11 |
| 5 000 | 30 | 15 |
| 6 000 | 34 | 19 |
| 7 000 | 36 | 26 |
| 8 000 | 41 | 31 |
| 9 000 | 36 | 34 |
| 10 000 | **1860 FAIL** | 38 |
| 11 000–16 000 | — | 40–47 PASS |
| 16 500 | — | 39 PASS (half-step) |
| 17 000 | — | 804 FAIL |

Transcripts/JSON: `fantasy-pilotmike-ramp-bot.txt`, `tidepool-ramp-bot.txt`, `*-ramp.json`. Re-run helper: `run-ramp.sh fantasy|tidepool`.

Timeline follow-up (interest base + pack/egress tip at the cliff): [../linux-scale-cliff-findings.md](../linux-scale-cliff-findings.md). Profile helper: `run-ramp-profile.sh`.

## Branch changes with this run

- `install.sh`: fall back to the distro’s `libicuN` when `libicu74` is absent (Ubuntu 26.04).
- `install.sh`: `rm -f /usr/local/bin/dotnet` before writing the wrapper so a snap symlink is not written through (read-only squashfs).
