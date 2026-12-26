# D3 Client: species, scan, codex, beacon

## Objective

Turn the playable thin client into the Xenofauna game client. The server is
live and speaks the extension contract in `EXTENSIONS.md`: creatures,
scan cards, codex snapshots and the shared beacon. Render them, make scanning
feel good, and keep the existing 60 fps movement and HUD intact.

## Context to read first

1. `EXTENSIONS.md` (the four server extension frames and their exact bytes).
2. `web/app.js` (current client; extend it, do not rewrite the core loop).
3. `web/proto.js` (frozen core codec; use `decodeFrames`, `encodeHello`,
   `encodeMove`, `encodeUse`).
4. `web/index.html` and `web/style.css` (current DOM shell and skin).
5. `../../../../research/canvas-client.md` and `fun-loop.md` at the repository
   root.

## Files you own

- `web/index.html`
- `web/app.js`
- `web/style.css`

Do not edit `web/proto.js`, `web/proto.test.js`, any Go file, `go.mod`,
`Makefile`, `CONTRACT.md`, `EXTENSIONS.md`, `OWNERS.md`, `README.md`,
`PROGRESS.md`, or anything in `scripts/`. No commits, no pushes, no installs,
no new dependencies, no build step. Vanilla HTML, CSS and JavaScript only.

## Behavior

### Species (0xA1)

- Decode `u32 tick, u8 count, count * 14-byte records` exactly.
- Keep a creature map keyed by `u16 id`. Each snapshot record is an
  authoritative sample; render at 60 fps by interpolating between the last two
  samples (100 to 150 ms behind), extrapolate at most 1 tick, and fade a
  creature out after 1 s without an update.
- Draw three species with distinct silhouettes and glows:
  - kind 0 Grazer: low, round, four legs, gentle bob.
  - kind 1 Strider: tall, thin, two long legs, shy posture.
  - kind 2 Singer: floating, petal ring, strong pulse.
- Variant 0..2 changes hue and one small shape accent. `state` 1 (flee) adds
  a trail and faster animation; `state` 2 (pulse) brightens the singer ring.
- `face` is a turn angle: 0 = +x, 64 = +y, angle = face / 256 * 2*pi.
- Draw creature name tags only when within 120 units, and a ring on the
  nearest scannable creature (within 80 units) if one exists.

### Scan (0xA2 and core RESULT)

- Keep Space as USE. Show a short scan pulse from the player toward the
  nearest creature; do not fake a result if the server rejects.
- On `0xA2`, show a scan card panel for 3 s: species name, variant, the
  discovery badge for flags bit0, "studied" for bit1, "aurora scan" for bit2,
  and the beacon charge.
- On the core `RESULT`, keep updating the research balance exactly as now.
- Ignore a scan card for a sequence that was never sent.

### Codex (0xA4)

- Decode `u8 count, count * (u8 kind, u8 variant, u8 flags, u16 scans)`.
- Build a 3 x 3 grid of nine entries. Unknown variants show as silhouettes;
  scanned entries show the species art and the scan count; studied entries
  (flags bit1) get a brighter frame.
- `C` toggles the codex overlay; `Escape` closes it. Pause movement while the
  codex is open, but keep rendering and network updates.
- Show `n/9` in the HUD.

### Beacon (0xA5)

- Decode `u16 charge, u8 stage, u8 flags`. Show a global beacon meter in the
  HUD: percent, stage label (charging / resonant / first contact).
- On stage 2, play a one-time sky event: aurora surge, color shift, a short
  banner ("FIRST CONTACT"), then settle into the contacted palette. Do not
  replay it on every snapshot; remember the last stage across reconnects.
- Stage 2 is permanent for the run. A late join with stage 2 shows the
  contacted palette without the banner flash.

### HUD and feel

- Keep the research balance, hotspot distance/arrow, connection state and
  debug panel. Add beacon percent, codex count, and a small "scan ready"
  hint when a creature is in range.
- Keep the existing WASD/arrow movement, diagonal normalization, prediction,
  reconciliation and the 50 ms MOVE cadence. Keep the window blur key release.
- No external assets, fonts, libraries or audio files. Build glows with
  gradients and `shadowBlur` sparingly; bake sprites offscreen if it helps.
- 60 fps target with 200 visible players and a few dozen creatures. Use a
  single canvas, no per-frame allocations in the hot path.

## Testing you must run

- `node --check web/app.js`
- `node --test web/*.test.js` (the 7 core codec tests must still pass)
- A throwaway fake-bridge harness in `/tmp` that serves `web/` and sends
  WELCOME, HOTSPOT, STATE, INFO, TICK_END, plus 0xA1/0xA2/0xA4/0xA5 with
  known values. Verify in headless Chrome or Node that:
  - three creatures of different kinds are tracked and drawn;
  - a 0xA2 card updates the codex and the beacon;
  - the 3 x 3 codex renders and `C` toggles it;
  - stage 2 triggers the banner once, not on a second snapshot;
  - no page exceptions.
- Report the exact commands and output. Do not claim visual checks you did
  not run.

## Report back

- What changed, per file.
- The exact test commands and their output.
- Any layout or performance risk you see.
- Anything you deliberately stubbed.
