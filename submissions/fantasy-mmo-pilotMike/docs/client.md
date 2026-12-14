# Client lane

The browser client is the committed canvas in `web/`. ADR-002 stands: no WebGL, no bundler, and no Node toolchain on the scoring box. The bridge serves this folder. This process does not speak HTTP.

| File | Role |
|---|---|
| `web/index.html` | Page |
| `web/app.js` | Camera, interpolation, input |
| `web/wire.js` | Frame splitter |
| `web/style.css` | Layout |
| `web/protocol.js` | Generated constants. Regen with `dotnet run --project tools/GenProtocolJs` and commit the output |

## Next screen

The boss frame is on the wire (ADR-013, opcode `0xA0` in `web/protocol.js`). Drawing it is the Dec 19–23 canvas task in [phase-2.md](phase-2.md). Until that task, `web/` stays the core client (move, USE, hotspot ring).

- Local player, already on the canvas
- The one boss at the hotspot position from that frame
- An HP band and a cast bar from the same frame
- Shapes are enough. No icon atlas and no asset pipeline in this phase

A personal hit result, when the server sends one, is shown only to the attacker.

## Not this lane

Icons, character art, and a second client stack wait until the frame above is on the wire. Do not add an npm build. `build.sh` does not compile JavaScript.

## Kagi prompt

Paste the block below into a new Kagi Search AI session. Attach [`../ChristmasGame/GameIdeas.md`](../ChristmasGame/GameIdeas.md) as the session context. It is the fiction reference. Where it asks for towns, camps, extra creatures, or stacked 3D parts, translate that into a canvas drawing of the one boss, or mark it as later.

```
You are helping a 2D canvas browser client feel like a Christmas fantasy fight. The attached GameIdeas.md is flavor. The client is plain ES modules and a 2D canvas. There is no WebGL, no sprite atlas, no icon pack, and no bundler.

What the player can see:
- Their own dot, other players as dots, and a hotspot ring. That already exists.
- One boss, drawn at the hotspot. It changes identity every 60 seconds: Goblin King, Arakokra, Medusa, one interim, then Santa who becomes Krampus.
- One HP band and one cast bar, from a single small boss message.
- A personal hit result shown only to the attacker.
- The existing USE key, which should look like opening a gift or a curse.

Please return:
1. A readable silhouette recipe for each boss, drawable with canvas paths and a handful of colors. Bigger on screen than a player. No sprite sheet.
2. A cast-telegraph idea per boss that reads at a glance (a line, a cone, a ring) and does not imply the player must stand in melee.
3. How a "wizard collects a trophy" beat from GameIdeas.md can play as a 1-second canvas animation on the boss dying, with no new character.
4. A USE flourish (gift burst or coal) that uses the result the server already sends.
5. Three ideas from GameIdeas.md that would be fun later as background dressing only (snow, hats, lanterns), and three that must wait because they need other entities.

Do not propose a new renderer, an asset pipeline, or UI for shops, inventories, or chat.
```
