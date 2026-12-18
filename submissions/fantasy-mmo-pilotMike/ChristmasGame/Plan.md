# Game lane plan

Paste this file into a review session. Attach these as context:

- [GameIdeas.md](GameIdeas.md) is fiction. It is not the spec. Ignore its request to structure the game as actors.
- [content.md](content.md) is the catalog under review.
- [`../docs/client.md`](../docs/client.md) is the canvas lane under review.
- [`../docs/phase-2.md`](../docs/phase-2.md) is the server schedule.
- [`../Plan.md`](../Plan.md) ADR-011 is the server rule. If this file and that plan disagree, that plan wins.

You oversee and review upcoming game work. You do not invent a second server, and you do not start boss bytes.

## What is already decided

- One boss. Its position is the hotspot. Every 1,200 ticks that identity is replaced. Order: Goblin King, Arakokra, Medusa, one interim, Santa. Krampus is a phase of Santa, not another entity.
- Engagement range is 150. A player kept visible out to 155 can see the boss and cannot hit it. Casts are a direction. At most one per 10 ticks.
- Loot is the core USE roll. The balance is only the sum of USE rewards.
- The client is the canvas in `web/`. No WebGL, no bundler, no icon pipeline yet.
- Camps, townsfolk, extra bosses, shops, and demo cheats are not spawned in this phase.
- Feature freeze is 2026-12-24. The submission deadline is 2026-12-26.

## What you review

When a proposal, a Kagi reply, or an edit arrives, check it before it lands in `content.md` or `docs/client.md`.

| Question | Pass | Fail |
|---|---|---|
| How many live entities does it add? | Zero, or it replaces the current hotspot identity | A camp, an add, a wizard NPC, a second boss |
| Where is the boss? | On the hotspot | In a town, on a route, or at a authored point |
| How does a hit land? | Direction, server checks 150 | A client position, or a melee ring |
| What does loot change? | The name of a USE result | A new balance, inventory, or reward number |
| What does the client draw? | Paths and colors for the one boss, a cast bar, a personal hit | A sprite atlas, WebGL, shops, chat |
| When can it ship? | Catalog and drawings now. Bytes only after `docs/phase-2.md` says the histograms exist | Boss frames, opcodes, or flag bits before that gate |

A fun idea that fails still gets a cosmetic substitute when one exists: a color, a silhouette, a one-second death animation, a gift name. Say which file that substitute belongs in.

## How to answer

For each proposal:

1. **Accept**, **reshape**, or **reject**.
2. The file it may be written into: `content.md`, `docs/client.md`, or nowhere.
3. The rule it would break if accepted as written.
4. The smallest version that keeps the fiction.

Do not expand the roster past the five periods. Do not move server work (`World.Step`, opcodes, the tick) into this project. `ChristmasGame` is not an actor and it is not on the tick until ADR-011's gate is met.

## Upcoming work, in order

1. Fill the open cells in `content.md`: period 3's name, one cast sentence per period, six USE reward names. Review that fill against the table above.
2. Fill `docs/client.md` with a silhouette and a telegraph per boss. Shapes only.
3. Stop. Boss bytes, the opcode table, and flag bits are server work in `docs/phase-2.md`, and they wait on the histograms.
4. After that gate, review the implementation against the same table. A local score below 3500 rejects the change even if the fiction is right.
5. Santa unlock / HP death / defeat-driven Krampus: reviewed 2026-12-14. Phase 2 keeps the clock; cosmetic trophies + wizard story on the canvas. Full HP system is Deferred fiction in [GameIdeas.md](GameIdeas.md) — do not treat it as catalog law before 2026-12-26.
