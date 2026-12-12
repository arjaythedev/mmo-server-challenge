# Million-Pound Fish

**A fishing MMORPG about starting with a simple rod and eventually challenging a million-pound leviathan.**

Explore a shared tropical archipelago, study legendary fishing techniques, cultivate your character, craft equipment and catch increasingly powerful fish. Inspired by the over-the-top fishing fantasy of *Câu Cá Vạn Cân*, with an original world, characters and progression systems.

Built for the [MMO Server Challenge](https://github.com/arjaythedev/mmo-server-challenge): a complete playable browser game backed by a Rust server designed for sustained high concurrency on a single machine.

[Gameplay](#gameplay) · [Controls](#controls) · [Build and run](#build-and-run) · [Server architecture](#server-architecture) · [Optimization choices](#optimization-choices) · [Validation](#validation)

## Gameplay

### From a village angler to an ocean sovereign

Start in Ternhaven and meet Old Tern. Complete your first catch to unlock a skiff, then sail to the four regional fishing schools: Dragonhook, Yin-Yang, Jade Current and Stormfang. Each teaches a different approach to fishing combat.

| System | What players can do |
| --- | --- |
| Exploration | Travel between islands, visit villages and workshops, dive into the trench, discover hidden fishing grounds. |
| Fishing combat | Complete strike, memory, knotwork and rhythm challenges, and use equipped techniques during the fight. |
| Cultivation | Improve rank, school mastery and technique proficiency; unlock advanced skills and legendary teachings. |
| Equipment | Sell or harvest catches, upgrade rods and lines, forge fittings, refine tackle, craft bait and improve skiffs. |
| World ecology | Find rare and mutated fish, tides, regional shoals, migrations and roaming giants. |
| Multiplayer | Fish alone, cooperate with invited helpers or compete for a catch; form parties and guilds, chat, trade and enter tournaments. |
| Endgame | Earn regional boss permits, complete legendary contracts and challenge the Million-Pound Leviathan and ascended guardians. |

Progression and catch rewards are authoritative on the server. The MMO supports ordinary human players through its browser client and uses the same gameplay implementation for all connections.

## Controls

| Control | Action |
| --- | --- |
| WASD / arrow keys | Walk or steer the skiff |
| E | Interact with NPCs, shops and nearby boarding points |
| Space / click water | Cast; follow the active fishing challenge |
| 1–9 | Answer a memory challenge |
| Q / R / F / T | Prepare equipped techniques during an encounter |
| B / V | Board a skiff / dive when unlocked |
| I | Inventory and quests |
| K | Skill tree and technique loadout |
| M | World chart |
| P | Nearby crew |
| Enter | Chat |
| Esc | Leave the fishing encounter |

**First objective:** speak with Old Tern, accept the first-fish quest, catch a fish from the pier and report it. Your skiff license opens the wider archipelago.

## Build and run

### Requirements

| Component | Specification |
| --- | --- |
| Scoring machine | AWS c6in.2xlarge, 8 vCPUs, 16 GB RAM, 12.5 Gbps sustained NIC |
| OS | Ubuntu 24.04 |
| Server | Rust, pinned toolchain (1.100.1 on clean installation), Cargo.lock |
| Browser | HTML, CSS, JavaScript and Canvas; standard challenge WebSocket bridge |
| Network | Ordinary Linux UDP sockets, 16 consecutive ports |
| Game world | One authoritative 10,000 × 10,000 world; 20 ticks per second |

### Start the server

From this submission directory, install dependencies as root on a clean machine, then build and run as a normal user:

```sh
sudo bash install.sh
bash build.sh
HOTSPOT_SEED=42 PORT=7000 bash run.sh
```

The sample seed and port are for local use. Official runs supply their own values. The launcher runs the production executable in the foreground, opens UDP ports PORT through PORT+15 and loads the committed terrain map. Build and runtime dependencies are contained in this submission; no prebuilt binaries, benchmark scripts or local result files are required.

### Play in your browser

With the server running, use the competition's standard bridge. From the challenge repository root:

```sh
cargo build --release -p tide-bridge
TIDE_SERVER=127.0.0.1:7000 ./target/release/tide-bridge \
  --listen 127.0.0.1:8090 \
  --web submissions/million-pound-fish-Kashumir-Kaiser/web \
  --data submissions/million-pound-fish-Kashumir-Kaiser/data
```

Open **http://127.0.0.1:8090**. The browser connects to the bridge over the same-origin /ws endpoint. The bridge is the organizer's client gateway, not an extra machine used by the scored server.

## Server architecture

```text
 Browser / ordinary UDP clients
                 |
        16 UDP listening ports
                 |
        2 grouped RX event loops
                 |
        Authoritative tick inbox
                 |
     20 Hz simulation (movement, USE,
       layers, accounts and hotspot)
          |                  |
    Spatial snapshot    Fishing worker
          |             (commands/events,
          |              round deadlines)
     4 fan-out workers       |
          |<--- gameplay replies
          |
     Per-client reliable events + STATE + TICK_END
          |
     Bounded producer/sender queues
          |
        2 async UDP senders
          |
     sendmmsg / UDP GSO -> clients
```

The simulation and fishing worker are separate from the network workers. All roles share the eight-vCPU machine under Linux scheduling; the diagram shows logical workers, not reserved or exclusive CPU cores. The fan-out stage constructs per-viewer output from a shared immutable spatial snapshot. Reliable INFO, LEAVE and gameplay events retain their sequencing and retransmission behavior. STATE and TICK_END retain their normal unreliable transport semantics.

### Why the server is designed for the hold

**Sustained capacity matters more than the highest population reached in a short ramp.** A server that briefly handles a larger crowd but suffers recurring tick spikes during the five-minute confirmation loses that higher score. This submission treats tail latency, especially p95 and p99 tick-arrival jitter, as a primary optimization constraint.

| Official criterion | Pass requirement |
| --- | --- |
| Tick-arrival jitter | p95 < 50 ms; p99 < 100 ms |
| Input-to-response latency | p95 < 100 ms; p99 < 150 ms |
| Missed ticks + dropped connections | < 0.5% combined |
| Visibility | At least 99.9% of checks pass, subject to the referee's out-of-range limit |
| Confirmation | Pass the official 300-second hold, including hotspot crowd checks |
| Tie-breakers | Lower hold tick-jitter p99, then fewer bytes per player |

See the organizer's [frozen core rules](../../docs/CORE.md#scoring) and [pass marks](../../docs/CORE.md#what-the-bots-do) for the full requirements, including exact movement, USE odds, terrain, coverage and wire validation.

The engineering priorities are therefore:

- Reduce the worst-case work per tick, not only average throughput.
- Balance crowded and sparse viewers across workers so a single slow fan-out task does not dominate the tick.
- Reduce scheduler wakeups, shared atomic contention, buffer allocation and per-packet syscalls.
- Bound cached memory and queued work; preserve synchronization instead of allowing an unchecked backlog to accumulate.
- Preserve all authoritative game and wire semantics even in crowded hotspot transitions.

## Optimization choices

The submission uses a production candidate selected for the official eight-vCPU Linux host. [build.sh](build.sh) retains the native CPU build and compact account/UDP layouts; [run.sh](run.sh) loads [config/threshold.env](config/threshold.env). The following describes the always-on foundations, build features and current deployment choices. Expected benefits are engineering rationales, not measured speedup claims for the current combination.

### 1. Always-on foundations

| Area | Implementation |
| --- | --- |
| Shared world | One global spatial grid across layers and ports. No shards, instances or hidden bot-only zones. |
| Visibility | Exact 150-unit entry and 155-unit retention radii; immediate near visibility within 50 units; four stable subject phases for far updates. Permanent identity membership and exact ordered departures. |
| Data layout | Separate hot movement/spatial data from colder player metadata; contiguous coordinate arrays for SIMD and reusable spatial scratch storage. |
| Snapshot encoding | Encode each 13-byte position record once in grid order. Reuse contiguous visible ranges across viewers rather than serializing individual records again for every recipient. |
| Transport | Ordinary kernel UDP, batched sends using sendmmsg and UDP GSO; reuse packet buffers, avoid copying large packed snapshots when splitting them into owned shared ranges. |
| Parsing | Borrow incoming reliable data and validate length, sequence and contents without constructing unnecessary intermediate objects. |
| Gameplay | Separate event/deadline-driven fishing worker, dense stable account slots, indexed encounters, precompiled knotwork boards and typed JSON frame serialization. |
| Resource lifetime | Reuse scratch allocations and encode common gameplay replies once where recipients genuinely share the same data. |
| Timing diagnostics | Record simulation, grid, fan-out, I/O and overall tick work to identify latency spikes; actual packet counters remain distinct from referee-observed timing. |

### 2. Compiler and build-time optimization

Rust is compiled from source on the execution host using the locked dependency graph.

| Build choice | Selected configuration |
| --- | --- |
| Optimization level | `opt-level = 3` |
| Link-time optimization | Fat LTO |
| Code generation units | 1 |
| CPU target | `-C target-cpu=native` |
| Debug information | `debug = 1` for diagnostics |
| Development mode | Disabled; production executable only |

The CPU target is detected on the build machine. No approximate floating-point flags or unsupported instruction-set assumptions are required. Visibility and movement still use supported-instruction checks and exact scalar fallback.

| Cargo feature | Purpose |
| --- | --- |
| `compact-accounts` | Move optional account books behind lazy allocations; reduce the always-resident account row. |
| `udp-mailbox-isolated` | Separate RX- and TX-written mailbox fields on cache-line boundaries; reduce false sharing. |
| `udp-queue-soa` | Store reliable sequence/tick metadata separately from payload owners; scan the compact metadata first. |
| `udp-lazy-reorder` | Allocate the reorder container only after the first out-of-order message. |
| `udp-native-address` | Encode the immutable native socket address once per session; avoid repeated address conversion for sends. |
| `udp-class-bitmap` | Track occupied allocation-size classes with a bitmap; skip empty bins while retaining exact capacity checks. |
| `udp-compact-out` | Use checked u16 socket indices and u8 segment counts in internal send descriptors; widen on use and preserve all wire fields. |

### 3. Runtime optimization profile

The default launcher reads [config/threshold.env](config/threshold.env). It selects four persistent fan-out workers, two grouped UDP receive loops covering all 16 ports, and two bounded asynchronous senders. Simulation and the event-driven gameplay worker remain separate. The optional physical layout detects actual Linux sibling topology rather than assuming CPU numbering; inherited affinity restrictions are respected. Smaller hosts can use portable fallbacks or explicit environment overrides.

| Area | Selected production approach |
| --- | --- |
| Dense visibility | Exact occupied tile-pair bounds, fully accepted/rejected tile skipping, partial bulk bitmap membership, and sparse streaming fallback. |
| SIMD and membership | Supported-instruction dispatch, 64-record batches, BMI2 word-runs where available, and exact mask fallback. |
| Grid and encoding | Incremental row reuse, persistent lookup, cached INFO frames, and a shared fully visible STATE prefix. |
| Shared output | Immutable framed STATE bodies and complete shared plans, scatter/gather for full hits and contiguous GSO fallback for partial hits. Client-specific headers, ACKs and TICK_END remain separate. |
| CPU ownership | Persistent spatial Morton ranges with density-weighted balancing and worker-local transmission flushes. |
| Bounded overlap | Previous-tick ring transmission can overlap next-tick simulation and grid preparation; completion is required before publishing the next fan-out. |
| UDP receive | Grouped readiness, reusable descriptors, direct session index, exact fast parsing and split reliable receive/send ownership. |
| UDP transmit | Bounded SPSC rings, coalesced notifications, round completion waiting, compact reusable scatter descriptors, reverse allocation recycling and exact reliable resend handling. |

All runtime values are listed in the checked-in environment file. The preceding official runtime selection is preserved in [config/previous.env](config/previous.env), available with `TIDE_PROFILE=previous ./run.sh`. This is a rollback of settings on the current binary, not a claim of identical historical performance. Use `TIDE_PROFILE=reference` for unconfigured defaults. Explicit exported settings override the selected profile.

### 4. Browser optimization

The playable client is also optimized independently of the server score:

- Decode complete WebSocket frame streams directly and copy only fragmented tails.
- Decode terrain once into a compact typed array.
- Decode position coordinates once per record and reuse the packet arrival timestamp.
- Use numeric spatial buckets and a fast path for already ordered player IDs during crowd placement.
- Memoize only geometrically blocked placement origins; maintain display-only crowd separation without altering server positions or gameplay.
- Reuse occlusion state maps and avoid redundant alpha, HUD and DOM updates; skip unnecessary work for hidden social panels.

The optional experimental renderer-cache modes are not forced by the production entrypoint. The default client retains its art, animations and gameplay controls.

### 5. Deliberately unselected alternatives

Reciprocal mixed-tile geometry, explicit AVX-512 selection, UDP GRO, busy polling, alternative affinity layouts and other experimental variants remain available in the runtime implementation but are not forced by the production profile. Benchmark tooling, experimental tests, tuning logs, PGO/BOLT training and formal-rule prototypes remain on the development branches and are not part of this submission.

## Validation

**Official score of the preceding release (01488bf): 9,000 sustained players.** The new threshold configuration is an unverified engineering candidate. The optimization-branch release binary compiled successfully on the local Linux/WSL host; the combined local ramp was void because of load-generator overload, so it established no new capacity. The current native-feature build still needs clean compilation, unmodified referee conformance, a ramp and a full five-minute hold on the official host.

A passing ramp alone is not a capacity claim. Evaluate the hold's p95/p99 jitter, missed ticks, input latency, visibility, bandwidth and drop counts together. For further optimization, investigate the stage responsible for tail-latency spikes before promoting another A/B combination. Keep all game rules intact and treat load-generator voids separately from valid server failures.

The competition infrastructure, reference bot, protocol and score calculation are unchanged. The same server build, code paths and production configuration serve automated and human players. No seed-specific assumptions, bot-only behavior, artificial player caps, visibility reductions or kernel bypass are introduced by this profile.

## License

The server core and transport are adapted from the competition's MIT-licensed Tidepool reference. See [LICENSE](LICENSE).
