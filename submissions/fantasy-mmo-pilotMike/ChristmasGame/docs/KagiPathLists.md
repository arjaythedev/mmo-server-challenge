This is the path-list return for the prompt in [`../../docs/client.md`](../../docs/client.md) (Kagi prompt — path lists). Do not treat it as final. The judgment is the review section in that file.

No research needed — this is geometry authoring against numbers you already locked. One flag before the lists: at the locked heights (21 px for rows 0–3, 28 px for Nick, 35 px for Krampus) every silhouette is only ~2 px of feature. So I author all six in a **single 100-unit box** and give each row one `k`. If 21 px turns out too small in play, changing `k` rescales the row exactly without touching a number below. All telegraphs stay ≤ 150 as required.

## Conventions

- Feet at `(0,0)`, **up is −y**, aim 0 is **+X**. Box is `x ∈ [−70, 70]`, `y ∈ [−100, 0]`.
- Draw: `translate(hotspotX, hotspotY)` → `scale(k,k)` → `lineWidth = 2/k` (constant 2 px stroke) → stroke `#1a1a1a` on every part → fill.
-Until you change `k`: rows 0–3 `k = 0.21` (21 px), Nick `k = 0.28` (28 px), Krampus `k = 0.35` (35 px).
- `arc(cx,cy,r,a0,a1,false)` = clockwise-on-screen, which passes through the top. Assumed below.

## 1. Local-box path lists

### Row 0 — Grubnash (trapezoid + bell)
Fill `#6b4f2a`, accent `#d4a017`, eye `#1a1a1a`.

```js
// part: body
moveTo(-44,-60); lineTo(44,-60); lineTo(30,-4); lineTo(-30,-4); closePath();
moveTo(-30,-4); lineTo(-28,0); lineTo(-10,0); lineTo(-12,-4); closePath();   // boot L
moveTo( 30,-4); lineTo( 28,0); lineTo( 10,0); lineTo( 12,-4); closePath();   // boot R
moveTo(-31,-20); lineTo(31,-20); lineTo(32,-13); lineTo(-32,-13); closePath(); // belt
// part: head
arc(0,-76,17,0,2*Math.PI);                       // skull
moveTo(-17,-78); lineTo(-36,-88); lineTo(-15,-84); closePath();  // ear L
moveTo( 17,-78); lineTo( 36,-88); lineTo( 15,-84); closePath();  // ear R
// part: trophy (bell-crown)
moveTo(-16,-94); lineTo(-10.6,-100); lineTo(-5.3,-94); lineTo(0,-100);
lineTo(5.3,-94); lineTo(10.6,-100); lineTo(16,-94); lineTo(16,-86); lineTo(-16,-86); closePath();
arc(26,-22,6,Math.PI,0,false); lineTo(32,-18); lineTo(20,-18); closePath();  // bell
moveTo(26,-18); lineTo(26,-13);                                              // clapper
```

Bell lid dome abreast of the torso; crown band at `−86..−94` sits over the skull top `−93`. Height exactly 100.

### Row 1 — Skree (two wings + diamond)
Fill `#4a5560`, beak `#e0a13a`, eye `#f4f1e8`.

```js
// part: body
moveTo(0,-78); lineTo(11,-52); lineTo(0,-26); lineTo(-11,-52); closePath();   // diamond
moveTo(-6,-26); lineTo(-2,-26); lineTo(-2,-2); lineTo(-6,-2); closePath();    // leg L
moveTo( 6,-26); lineTo( 2,-26); lineTo( 2,-2); lineTo( 6,-2); closePath();    // leg R
// part: head
arc(0,-86,8,0,2*Math.PI);
moveTo(0,-91); lineTo(17,-85); lineTo(0,-81); closePath();                    // beak
moveTo(-7,-92); lineTo(-11,-100); lineTo(-3,-93); closePath();                // crest L
moveTo( 7,-92); lineTo( 11,-100); lineTo( 3,-93); closePath();                // crest R
// part: trophy (wing-cloak)
moveTo(-7,-68); quadraticCurveTo(-40,-84,-74,-100); quadraticCurveTo(-52,-64,-30,-34); closePath();
moveTo( 7,-68); quadraticCurveTo( 40,-84, 74,-100); quadraticCurveTo( 52,-64, 30,-34); closePath();
```

Span 148 local (31 px wide) vs 21 px tall — the only genuinely wide silhouette in the set. Flap both wings on `±6` local, opposite phase.

### Row 2 — Nerissa (head + six snakes)
Fill `#1f6b4a`, hair `#7dffb3`, eye `#f7fbff`.

```js
// part: body
moveTo(-16,-36); quadraticCurveTo(-24,-18,-18,-2); lineTo(18,-2);
quadraticCurveTo(24,-18,16,-36); closePath();
// part: head
arc(0,-56,20,0,2*Math.PI);
// part: trophy (snake-hat) — stroke only, lineWidth 7 local
moveTo(-18,-66); quadraticCurveTo(-34,-84,-26,-100);
moveTo(-8,-72);  quadraticCurveTo(-16,-92,-12,-100);
moveTo( 18,-66); quadraticCurveTo( 34,-84, 26,-100);
moveTo(  8,-72); quadraticCurveTo( 16,-92, 12,-100);
moveTo(  0,-76); quadraticCurveTo(-8,-94,-6,-100);
moveTo(  0,-76); quadraticCurveTo( 8,-94, 6,-100);
```

At 21 px the six strands land ~1.5 px wide — that *is* the read. Don't add viper heads until `k ≥ 0.35`; below that they're sub-pixel.

### Row 3 — The Tannenbaum (three triangles + star)
Fill `#0d5c2e`, star `#f0c84b`, trunk `#4a3520`.

```js
// part: body
moveTo(-7,0); lineTo(7,0); lineTo(7,-14); lineTo(-7,-14); closePath();        // trunk
moveTo(-52,-12); lineTo(52,-12); lineTo(0,-46); closePath();                  // tier 1
moveTo(-40,-38); lineTo(40,-38); lineTo(0,-68); closePath();                  // tier 2
moveTo(-27,-60); lineTo(27,-60); lineTo(0,-86); closePath();                  // tier 3
// part: head — none; the star is the head
// part: trophy (Tannenbaum star), centre (0,-92), R=9, r=3.8
moveTo(0,-101); lineTo(2.23,-95.07); lineTo(8.56,-94.78); lineTo(3.61,-90.83);
lineTo(5.29,-84.72); lineTo(0,-88.2); lineTo(-5.29,-84.72); lineTo(-3.61,-90.83);
lineTo(-8.56,-94.78); lineTo(-2.23,-95.07); closePath();
```

### Row 4 phase 0 — Saint Nick (round + sack + hat)
Fill `#8e1b1b`, trim `#f4f4f4`, skin `#e8c39a`, sack `#6b4a2a`.

```js
// part: body (coat egg) + fur hem
moveTo(0,-62); quadraticCurveTo(34,-58,34,-30); quadraticCurveTo(34,-8,0,-6);
quadraticCurveTo(-34,-8,-34,-30); quadraticCurveTo(-34,-58,0,-62); closePath();
moveTo(-26,-10); arc(-18,-10,8,Math.PI,0,false); arc(-2,-10,8,Math.PI,0,false);
arc(14,-10,8,Math.PI,0,false);                                       // hem scallops
// part: head (skull + beard) + hat
arc(0,-74,15,0,2*Math.PI);
moveTo(-14,-70); quadraticCurveTo(-10,-52,0,-50); quadraticCurveTo(10,-52,14,-70); // beard
moveTo(-15,-84); lineTo(12,-96); lineTo(17,-80); closePath();                       // hat
arc(10,-95,4.5,0,2*Math.PI);                                                        // pom
// part: trophy = the sack (only row with a side-anchored trophy)
// centre (42,-26), rx 20, ry 22
moveTo(42,-48); quadraticCurveTo(62,-46,62,-26); quadraticCurveTo(62,-6,42,-4);
quadraticCurveTo(22,-6,22,-26); quadraticCurveTo(22,-46,42,-48); closePath();
moveTo(36,-50); lineTo(48,-50);                                                 // tie
```

Top of pom `−99.5`. Height 100.

### Row 4 phase 1 — Krampus (horns + heavier trapezoid)
Same anchors as Nick: body egg → trapezoid, head circle stays `(0,−74)`, hat → tail. Fill `#2a2420`, horns `#c4b8a5`, tongue `#c0392b`.

```js
// part: body — heavier, jagged hem, no scallops
moveTo(-36,-64); lineTo(36,-64); lineTo(28,-4); lineTo(20,-8); lineTo(12,-3);
lineTo(4,-9); lineTo(-4,-3); lineTo(-12,-9); lineTo(-20,-3); lineTo(-28,-8); closePath();
// part: head
arc(0,-76,17,0,2*Math.PI);
moveTo(-14,-86); quadraticCurveTo(-30,-96,-26,-100); quadraticCurveTo(-22,-94,-9,-90); closePath(); // horn L
moveTo( 14,-86); quadraticCurveTo( 32,-92, 34,-98);  quadraticCurveTo( 28,-91, 10,-90); closePath(); // horn R
moveTo(-3,-62); lineTo(3,-62); lineTo(1,-52); lineTo(5,-48); lineTo(-1,-44); lineTo(2,-40); // tongue
// part: trophy — none. Krampus inherits no trophy; see §3.
```

Deliberately asymmetric horns (40 vs 30 long) — that asymmetry is the entire "corrupted in place" read.

## 2. HP strip and cast bar

Both are **screen space**, drawn after the figure, centred on `feetX`. Do not scale them.

| Item | Geometry | Colour |
|---|---|---|
| Ground ellipse | `ellipse(feetX, feetY+1, 0.7·figWidthPx, 5)` drawn **before** the boss | `rgba(0,0,0,0.18)` |
| HP strip | `40 × 4`, top edge at `feetY − 100k − 12` | outline `#1a1a1a`, empty `#2a2320`, fill `#b02a2a` |
| Cast bar | `40 × 3`, top edge at HP bottom `+ 2`; **reserve the gap always**, draw nothing outside telegraph | outline `#1a1a1a`, fill per-boss accent |

Fixed 40 px for both, not width-derived — a constant bar reads as HUD, and per-row widths would make it look like part of the silhouette.

- HP: no number, no tick marks, no border radius. Damage moves the strip; it never changes colour.
- Cast: `t = (18 − ticksLeft) / 18`. Fill grows left→right. On the 18th tick it goes `#f4f4f4` for 1 tick while the telegraph flashes white. This is the only place "resolve" is timelined — the ground shape only modulates saturation.
- Suppressed entirely during the 1 s period change.

## 3. Period-change timeline (1000 ms)

| ms | What happens |
|---|---|
| 0–40 | hold; outgoing figure full |
| 40–260 | parts separate: body `y +10`, `rotate 0.12`; head `y −16`, `rotate −0.20`; trophy `y −24`, scale `1 → 0.6` |
| 220–380 | body and head fade `1 → 0` on their arcs; trophy keeps shrinking |
| 260–620 | the trophy part alone tweens to `(0, −0.55·H_new)` and scale `0` — it **is** the hand point |
| 620–820 | incoming body and head grow `0 → 1`, `alpha 0 → 1`, clipped to a rect rising from the feet; no colour cross-fade, no opacity overlap |
| 620–780 | incoming trophy grows `0 → 1` from the same point the old one died at |
| 700–1000 | HP strip wipes left→right `0 → full` |
| 820–1000 | settle; bob resumes at 1000 |

Trophy continuity is the whole trick: bell-crown → wing-cloak → snake-hat → Tannenbaum star all shrink to and regrow from **one point**, so the change reads as a hand-off rather than three unrelated spawns.

**Santa → Krampus is the exception — no separation:**

| ms | What happens |
|---|---|
| 0–60 | 2 px white rim stroke flashes on Nick |
| 60–120 | body + head paths swap in place, same anchors |
| 120–320 | `k` lerps `0.28 → 0.35`; horns drawn clipped to a rect growing upward, so they **push out of the skull** |
| 320–1000 | settle; HP wipes at 600–1000 |

No trophy beat, because Krampus inherits none — that omission is what makes the two transformations read differently.

During all 1000 ms: no telegraph, no casts, every USE returns `!ok` (shut-box branch).

## 4. USE gift box (three rects, 350 ms)

Screen space, anchored to the **attacker's** dot centre `(dx, dy)`. Never scaled, never drawn for other players.

| Rect | Size | Position | Colour |
|---|---|---|---|
| body | `14 × 11` | `(dx−7, dy−6)` | `#b02a2a` |
| lid | `15 × 4` | `(dx−7.5, dy−10)` | `#8e1b1b` |
| ribbon | `2 × 15` | `(dx−1, dy−10)` | `#f0c84b` |

Lid overhangs 0.5 px each side; ribbon spans lid top to body bottom so one vertical rect closes the cross.

| ms | Beat |
|---|---|
| 0–60 | pop: bottom-centre pivot, scale `0.6 → 1.05 → 1.0` |
| 60–110 | lid: `translateY 0 → −4`, `scaleY 1 → −0.35`, `rotate −0.15` |
| 70–300 | contents from `(dx, dy−5)`: gift → 12 confetti rects `2 × 1`, speed 40–70 px/s, gravity 180 px/s², spin 6 rad/s; curse → one `8 × 6` seven-point `#1d1a18` polygon, 12 px drop, one bounce with `1.3 × 0.7` squash at 200 ms |
| 0–300 | ring: `arc(dx, dy−3, r, …)`, `r 6 → 16`, alpha `0.7 → 0` |
| 240–350 | box fades `1 → 0`, no movement |

Refusal (`!ok`): skip lanes 2–4, shake `±3 px` on x for 90 ms, one `rgba(0,0,0,0.25)` puff, fade by 250 ms.
Toast: gift name + balance, `#f4f4f4`, baseline at `dy − 16`, 80 ms alpha in, 900 ms hold. It outlives the box on purpose — the box is the reaction, the toast is the record.

Coal branch reuses the identical three rects; only the lid arc and the contents differ, so "gift or curse" stays one glyph with two outcomes.
