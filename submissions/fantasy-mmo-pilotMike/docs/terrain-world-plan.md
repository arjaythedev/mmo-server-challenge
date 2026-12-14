# Terrain world plan

The map decisions live in [`../ChristmasGame/docs/terrain-plan.md`](../ChristmasGame/docs/terrain-plan.md). This file is the server gate. If the two disagree on a walk rule, [`../Plan.md`](../Plan.md) wins. If they disagree on the valley, the game plan wins.

Do not replace the committed `terrain.txt` in a terrain slice. `docs/phase-2.md` lists map redesign as not in the boss window. Generate the candidate beside it (`ChristmasGame/terrain-candidate.txt`) and load a preview with `TERRAIN=` plus `tide-bot --terrain` on that same path. Swap the scoring file only after the score gate in the game plan: validator clean, chase hold still 100% on the short check, local ramp still clears **3500**. Spawn stays uniform (Q7).

`terrain.txt` today: `free 1`, `hotspot 1`, layer 0 on cells `[160, 240)`, row 239 is `3`, every other cell is `2`. `CreateDensity()` must keep matching that file until the swap.
