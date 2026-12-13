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

Raw bot transcripts: `fantasy-pilotmike-check.log`, `tidepool-check.log`.

## Branch changes with this run

- `install.sh`: fall back to the distro’s `libicuN` when `libicu74` is absent (Ubuntu 26.04).
- `install.sh`: `rm -f /usr/local/bin/dotnet` before writing the wrapper so a snap symlink is not written through (read-only squashfs).
