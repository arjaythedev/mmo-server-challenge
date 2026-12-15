# Openwater v3 — Archipelago Reef Fishing MMO

A 100% bot-identical, action-reply fishing MMO on the frozen v1 core
contract (`data/core.json` is byte-identical to the upstream contract):
humans and load-generator bots take exactly the same code path,
extension traffic is answered only to the initiating player, and the
server's job is to move and show thousands of nearby players to each
other at 20 Hz without missing a visibility check.

## The game

One shared 10,000×10,000-unit ocean with **nine Reef Atolls** on a
3,000-unit grid. The core hotspot can only land inside a Reef Atoll
(mask `2` = layer 1), so the crowd packs into a full two-dimensional
disc at every frenzy jump instead of a clipped shore strip.

- **WASD** sail · **Click / Space** cast bobber, hook and fight · **T**
  haul crab trap (core `USE`, 20-tick cooldown) · **E** anchor on
  layer 1 inside a Reef Atoll (auto-sells your cooler) · **Enter** chat
- Reef Markets (within 140u of an atoll centre) sell tackle boxes and
  boats: Skiff → Bay Cruiser → Offshore Contender unlocks the layers
  and fishing zones (Reef Shallows / Mid-Sea Channels / Abyssal Deep).
- The browser client renders the reefs, a minimap, a hotspot compass,
  nearby boats and bobbers, fish fights, shop and chat in plain
  modular JS/CSS — zero CDN dependencies.

## Engine (v3 rebuild)

- **True zero-set `prev4` AOI** — four previous-tick neighbour sets,
  zero allocation in the hot loop; proven by an O(N²) visibility
  oracle (400 players, churn + slot reuse, 0 over-share / missed /
  `STATE`-before-`INFO` / missing `LEAVE`).
- **Dirty-cell counting-sort grid** with contiguous records.
- **Direct GSO packing** — spatial-order, cell-classified, single-copy
  packing into UDP generic-segmentation datagrams.
- **2-thread `recvmmsg` RX** over 16 UDP ports, inline TX on the
  fan-out workers; pooled reliable-message buffers; lazy rate limits.
- Malformed frames (unknown core opcode `< 0xA0`, short/trailing
  payloads, zero-length frames, non-finite floats) disconnect with
  `K_BYE`; valid `0xA0..=0xFF` extension opcodes are accepted silently.
- Fair play: no IP/port/name/opt-in special-casing, no `DEV_CHEATS`
  by default, `setup.sh` is `sysctl` only.

Local loopback benchmarks (same-session A/B only — official
`c6in.2xlarge` numbers are the only score) and the full 7-gate
validation evidence are recorded in the working repo under
`research/experiments/0024-step04-validation/`.

## Build & run

```bash
./install.sh   # root, once, clean Ubuntu 24.04: toolchain into /usr/local/{rustup,cargo}
./build.sh     # non-root: cargo build --release --locked -p tide-server (-C target-cpu=native)
./setup.sh     # root, optional sysctl tuning (128 MiB buffers, backlog, udp_mem)
PORT=7000 HOTSPOT_SEED=42 ./run.sh
```

`run.sh` is foreground `exec` on UDP `PORT..PORT+15` with
`--terrain "$PWD/terrain.txt"`. The layout is fully self-contained:
`crates/{common,server,bridge}`, `web/`, `data/` (`core.json`,
`game_data.json`, `terrain.txt` + the maps the unit tests compile
against), and a synced `Cargo.lock` (`--locked` clean).
