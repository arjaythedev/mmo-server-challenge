# Terrain world plan

The map decisions live in [`../ChristmasGame/docs/terrain-plan.md`](../ChristmasGame/docs/terrain-plan.md). This file is the server gate. If the two disagree on a walk rule, [`../Plan.md`](../Plan.md) wins. If they disagree on the valley, the game plan wins.

`terrain.txt` is the Christmas valley walk mask (`CreateValley()`). `ChristmasGame/terrain-candidate.txt` is the same bytes for preview and regen. Gate that opened the swap: validator clean, chase sample hold matched density, ramp deferred to the end. Spawn stays uniform (Q7).

`CreateDensity()` remains a fixture for density-shaped unit tests. It no longer describes the scoring file.
