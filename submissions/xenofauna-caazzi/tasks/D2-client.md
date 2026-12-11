# D2 Client: thin playable scaffold

## Objective

Turn the static placeholder into a thin, playable browser client that speaks
the frozen frame stream through the official bridge. This is the D2/D3
scaffold: connect, spawn, see players move, and show a debug HUD. Species,
codex, scan UI, beacon and polish come later.

## Context to read first

1. `CONTRACT.md` (wire layouts and client frames).
2. `web/proto.js` (frozen codec; use it, do not edit it).
3. `web/proto.test.js` (how the codec is used).
4. `research/canvas-client.md` and `research/fun-loop.md` at the repository
   root (`../../../../research/` from the submission folder).
5. `research/packaging-and-ci.md` for how the bridge serves `web/` and `/ws`.

## Files you own

- `web/index.html`
- `web/app.js`
- `web/style.css`

Do not edit `web/proto.js`, `web/proto.test.js`, any Go file, `go.mod`,
`Makefile`, `CONTRACT.md`, `OWNERS.md`, `README.md`, `PROGRESS.md`, or the
scripts. No commits, no pushes, no installs, no new dependencies, no build
step. Vanilla HTML, CSS and JavaScript only.

## Behavior

- Connect to `ws(s)://location.host/ws` with `binaryType = 'arraybuffer'`.
  Reconnect with capped exponential backoff and jitter.
- Buffer WebSocket bytes across messages and split whole frames with
  `XenoProto.decodeFrames`. Drop only stale snapshots, never chat or events.
- On open, send HELLO with an auto-generated callsign. No modal. Persist the
  callsign in `localStorage` if available.
- Handle WELCOME (self id, tick, x, y, name), STATE (13-byte records), INFO,
  LEAVE, TICK_END (self position, lastMoveSeq), HOTSPOT, RESULT, REJECT. The
  server may send game extension opcodes later; ignore unknown opcodes.
- Input: WASD or arrows. Send MOVE at 20 Hz with an incrementing sequence
  number and a normalized-ish direction vector; send (0,0) once on release.
  Space sends USE. Do not send LAYER yet.
- Local prediction: apply the same `unit direction * 5 units` step locally,
  keep unacknowledged inputs, and reconcile on TICK_END. Small corrections
  decay into a render offset; large corrections snap. Remote players are
  interpolated at `serverNow - 100 ms`, never predicted.
- Render at 60 fps, decoupled from the 20 Hz network. Top-down camera follows
  the predicted player and clamps to the 10,000 x 10,000 world.
- Neon look: deep indigo background, teal/magenta/amber accents, baked radial
  glow sprites or a cheap multi-stroke fake glow. No `shadowBlur` per entity.
  Starfield and a soft aurora band in the background. Draw players as small
  astronaut silhouettes with a bright visor dot and a callsign.
- HUD in DOM: callsign, research balance, connection state, ping estimate,
  players seen, hotspot distance and direction. A small debug panel toggled
  with backquote is fine.
- Keep the existing landing-page quality: the first paint should look
  intentional even before the socket opens. Show "linking to basin..." and a
  retry hint rather than a blank canvas.
- Desktop first. A touch joystick is optional and can be cut.

## Constraints

- Do not invent new server messages. Use only the frozen codec and the core
  frames. Unknown extension opcodes are ignored.
- Keep the frame loop allocation-light: pooled particles, no per-frame
  `fillText` for every player beyond a distance cap, spatial culling against
  the screen rect.
- Cap device pixel ratio at 2.
- No external fonts, images or libraries. Everything inline or local.
- `index.html` must remain self-contained enough to serve from the bridge with
  `web/proto.js` and `web/app.js` as sibling files.

## Tests and acceptance

- `node --check web/app.js` passes.
- `node --check web/proto.js` still passes.
- `node --test web/*.test.js` still passes.
- A local static serve (`python3 -m http.server` from `web/`) loads the page
  with the expected first paint and no console errors before a socket exists.
  Report what you could and could not verify without a running server.
- Report exact commands and output, plus a short controls list.

## Report

- Files and their roles.
- Exact commands run and their output.
- What is stubbed until the server and bridge are integrated.
- Any assumptions about tick timing, interpolation or input cadence.

Do not claim done without the checks. The orchestrator integrates the client
against the real server and a fresh verifier reviews the diff.
