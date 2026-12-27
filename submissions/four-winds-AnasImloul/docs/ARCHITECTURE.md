# Four Winds architecture

A browser connects to the challenge bridge at `/ws`. The bridge relays frames to the Rust server over UDP. The server owns movement, combat, inventory, ranked scores and profiles. The browser predicts motion and draws effects between authoritative updates.

## One server tick

The server runs at 20 Hz. The worker loop in [worker.rs](../crates/server/src/worker.rs) has three phases.

1. Each worker reads input for its sessions, applies movement and publishes positions.
2. The leader builds the shared spatial index. Workers use a consistent view of the same island.
3. Each worker prepares updates for its viewers. Gameplay events, reliable messages and visible state share the outgoing datagrams.

[view.rs](../crates/server/src/view.rs) filters nearby positions. Players within 50 units are due every tick. More distant visible players are due every fourth tick. The visibility radius is 150 units with the challenge's five-unit tolerance. An AVX-512 path handles batches of candidates on supported processors.

[packer.rs](../crates/server/src/packer.rs) assembles records and reserves room for the tick acknowledgement. [net.rs](../crates/server/src/net.rs) batches Linux UDP traffic with `recvmmsg` and `sendmmsg`. The client receives player state separately from yokai, oni and projectile updates.

## Where state lives

| Concern | Implementation |
| --- | --- |
| World geometry and movement | `crates/common/src/map.rs`, `core.rs` and `data/terrain.txt` |
| Sessions, profiles and rewards | `crates/server/src/session.rs`, `worker/`, `post/` and `saves.rs` |
| Shrine, clan standings, duels and mobs | `board.rs`, `worker.rs`, `worker/combat.rs` and `mobs.rs` under `crates/server/src` |
| Ranked minigames | `crates/server/src/arcade.rs` and `arcade/` |
| Browser networking | `web/src/net/codec.ts`, `connection.ts`, `messages/` and `index.ts` |
| Browser features | `web/src/main.ts` installs the modules in `web/src/features/` |

The server compiles [fourwinds.json](../data/fourwinds.json) into the executable. The browser fetches the same table from the bridge. Rebuild the server after editing it. For a custom server table, keep the served data in sync with the file selected by `FOURWINDS_TABLE`.

## Rebuild the island

Run these commands from the submission folder with Node.js and Rust available.

```sh
node tools/ninja/build.mjs
cargo run --release --locked --manifest-path tools/ninja/validate/Cargo.toml
```

The generator reads the [source sheets](../art/free/ninja/Backgrounds) and game table. It writes the terrain mask, tile and prop atlases, region metadata and [map chart](../web/src/features/map/chart.png). Preview images go to the ignored `art/test/ninja/` directory. The root `terrain.txt` symlink exposes the same mask as `data/terrain.txt`. Preserve it when packaging the submission.

Every cell spans 25 world units. Layer 0 is walking, layer 1 is the shrine rooftops, and layers 2 and 3 require Water Step and Ember Step. The free mask is `3` and the hotspot mask is `2`. Only the eight 3 × 3 patches allow layer 1. All 72 cells also allow walking.

[shrines.mjs](../tools/ninja/shrines.mjs) reserves at least 450 units of clear ground around possible landings and 300 on either side of the connecting lines. Adjacent sites are 3,000 units apart. The challenge's seeded path chooses each landing. Separately, [spawn.rs](../crates/server/src/worker/spawn.rs) uses a Halton sequence with 450-unit venue and 250-unit route exclusions.

## Module boundaries

Edit TypeScript in `web/src`. Keep each module under 250 lines. The boundary checker reports import cycles, calls into another feature’s internals and stylesheet URLs that no longer resolve. Each feature registers its state, commands, events, assets and views through its public entry point. Import another feature through its index. Shared code stays independent of individual features. Keep wire operations in `net/` and route input through the shared bindings.

The bridge serves compiled modules from `web/js` and loads styles, images, audio and templates from `web/src`. Only the source is tracked. Run `npm ci` and `npm run client` before serving a fresh checkout, or use `./build.sh` for the full build. Run `npm run check`, `npm test` and `npm run client` after a change. The build removes stale modules from `web/js`. Retain the original browser storage keys for existing players.

## Verify the server

[Run the server and bot](../README.md#verify-a-checkout) with matching terrain and seeds. The shared Tidepool crate also includes its original simulation and terrain tests. Their fixtures are `data/tidepool_terrain.txt`, `tools/sim_parity.mjs` and `web/sim.js`. The crate includes `data/game_data.json` at compile time. Four Winds uses its own table and island for gameplay.

The release build uses native CPU features and fat link-time optimization. The second build uses the LLVM data in `pgo/mmo-server.profdata`. The build script includes the profile checksum in the compiler input path so a replaced profile invalidates the cached build. Verify that `target/pgo/release/mmo-server` exists after building if you require the profiled executable.

For persistence, account linking and the reliable frame layouts, see the [protocol reference](FOUR-WINDS-PROTOCOL.md).
