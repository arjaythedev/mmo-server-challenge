# Stormfall — the game design

## The design thesis

Two principles, learned from the byte-budget arithmetic and the scoreboard:

1. **The crowd must be recycled.** The 100KB/player/s byte budget (and the 100
datagrams/player/s cap — the datagram count is the wall that killed our
per-cell block-sharing designs) bounds the hotspot density when it accumulates.
The storm's kill rate recycles the crowd — converge, fish under fire, fight,
die, respawn at spread points — so the density stays bounded and the bytes
stay under budget while the bot count climbs.

2. **The depth systems must cost nothing.** The philosophical and economic
depth (the tide, the commons, the market, the day/night) runs on one cosine
and a few thousand float updates per second — measured on the phase timers.
The vote is won in the client; the score is won in the fanout; neither pays
for the other.

## The fiction

A meteor storm sweeps the archipelago — the hotspot is the Storm's eye. Stand
in the eye when the meteor falls to claim its core; the storm kills the slow.
Towns line the west coast; the dead respawn at the nearest town. Nine reef
atolls ring the offshore waters: the frenzy fish school there, the skiff
channels connect them, and the tide decides when they bite.

## The mechanics (the core + our extensions)

- **The players**: HP 100 (regen outside the storm), the HEALTH frame in the
  STATE flags byte.
- **The USE = the strike**: the nearest enemy within 25 units, the damage from
  the published `core.json` odds — the bots verify the odds within 5σ and every
  balance to the cent.
- **The death**: the loot scatters where you fell, the respawn at the nearest
  town after 5s, the banked progress intact.
- **The storm cores**: the meteor's loot in the eye — the progression currency,
  the reason to stand in the fire.
- **The fishing**: the cast → the bobber → the bite → the hook → the fight
  (hold to keep the bar over the fish) → the cooler → the fish house. The
  species table (23 species, 4 rarities), the Fishdex, the loot boxes with
  the published odds and pity counters.
- **The tide** (6 min): the bite delay scales 0.75–1.25× with the tidal phase
  — the moving tide bites, the slack dawdles. The swash line breathes; the
  radio calls every turn.
- **The day** (12 min): the night is a free luck bonus on the rarer ranks —
  after dusk the Gulf trades quantity for quality.
- **The commons**: per-cell fish stocks with logistic regrowth. Overfish a
  cell and it collapses; the recovery takes session-scale time. The frenzy
  feeds: the hotspot chews through the bait and moves on.
- **The dock AMM**: per-species recent-sold reserves; the catch price pays
  1.2 − 0.8·r/(r+80). Hammer a species and the next catches pay less; the
  reserve decays ~1%/s. The radio reports the extremes.
- **The herding signal**: the radio reports the most crowded water every 2
  minutes. The crowd drains the commons through the same stock machinery —
  now visible.

## The nested clocks

The frenzy (~1 min), the market recovery (~1 min), the tide (6 min), the day
(12 min). Each is discoverable in a single session, each a mechanic first:
impermanence, the shared resource, the price of pressure, the mystery, the
crowd's cost. None requires a tutorial; each surfaces in the first five
minutes through the radio, the swash, the price tape, and the bite.

## Why the bots work

40% chase the hotspot (they sail, they fight, they die — the fodder recycling
the crowd), 40% wander, 20% USE in place. Every bot passes the death/respawn
cycle through the same code path as the humans. The bot checks: the movement
exact, the visibility (the survey split's cached set honors the 4-tick
entry/leave the contract allows), USE within 2 ticks, the odds, the balances.

## The engineering

The survey/nearby split (the scan ÷4), the dirty-cell counting-sort grid
(O(n), worker-owned row ranges), the archipelago geometry (the crowd packs
into 2D discs), the absolute monotonic tick clock, the sender threads with
TX coalescing, recvmmsg 512-deep in budgeted rounds. The per-phase
percentiles in the tick log attribute every slow tick to a phase on the
benchmark box. The full optimization catalog (100 methods, the adopted and
the rejected with the reasons): OPTIMIZATION-CATALOG.md at the working root.

## The byte and datagram budgets

The STATE records: 13 bytes, range-merged copies per viewer. The extension
frames: batched. The budgets: 100KB/player/s and 100 datagrams/player/s —
the datagram count caps the block-sharing designs (the per-cell datagrams
blow 5/tick at density), which is why the record flow stays packed and the
row-run block path ships flag-gated. The reference game peaked ~57KB; ours
rides ~4.7–8KB at 1,000 bots on a starved workstation — the official box
numbers are the only score.
