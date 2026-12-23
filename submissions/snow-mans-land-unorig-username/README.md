# Snow Man's Land

*No man's land? Snow man's land.*

A snowy paint war for the MMO Server Challenge. Four teams fight over one big snowfield. Your footsteps and your snowballs paint it your team's colour. On top of the paint sits Chiller Queen, a rock-paper-scissors game of Queens, Elves and Yetis with four ways to win a round. The server is Rust over UDP, and the client is a hand-written browser game with no build step.

![Seven seconds of play: an Elf runs a loop round Santa's ring, throwing, while the HUD, leaderboard and ticker update](media/gameplay.gif)

| | |
|---|---|
| ![Title screen: name entry, team picker, the four ways to win a round, and the controls, inside the pixel TV frame](media/title.png) | ![About 60 Elves crowd Santa's ring under four teams' paint, with the full HUD](media/play.png) |
| Title screen | A crowd at Santa's ring |
| ![The Frostbites win by Sleigh Ride: the win banner and the truce before fresh snowfall](media/round-end.png) | |
| A round won by Sleigh Ride | |

Status: the server runs the full Chiller Queen rules below and passes the conformance check. Official benchmark scores so far: 14,000 (Dec 8), 13,000 (Dec 11), 18,000 (Dec 14), 17,000 (Dec 15, on a hard hotspot seed) and 20,500 (Dec 16, after rewriting visibility to keep no per-viewer state). The current build adds send-phase changes and scored 22,000 in a private replica of the official benchmark (see "Measured" below).

## How to play

**Teams**
- Team Candy Cane (vermillion)
- The Evergreens (bluish green)
- Team Yellow Snow (amber; you were warned)
- The Frostbites (royal blue)

The client paints colour only. Per-team patterns (stripes, chevrons, dots, rings) are planned, not built.

Pick one on the title screen. Anyone who doesn't pick, including every bot, is put on the team with the fewest players.

**Controls**
- Move: WASD or the arrow keys. Touch controls are planned, not built.
- Aim: the mouse.
- Throw: click or Space. Hold to keep throwing whenever the cooldown allows. Until you first move the mouse, Space throws just inside 80 units ahead, the way you last walked.
- Take your team's crown: C. Carrying a present, which the crown takes, press it twice: the first C says "C again to be Queen: you lose your present", and a second C within 2 s crowns you.
- Sound on or off: M. It mutes the music and the sound effects together.
- Picture settings: Esc or P (below).
- Leaving the window (another tab or app) stops you and lets go of a held throw.
- Ping everyone within 150 units of you, on any team: 1 "Queen here!", 2 "Yeti incoming!", 3 "Got a present!", 4 "Help!". Each ping shows at your spot as an expanding ring and a line in your team's colour, with a short tone. The server takes one ping per player every 2 s; a key pressed sooner shows "wait" on an ink plate under you instead, for 1.2 s before a 0.4-s fade. A ping's line moves up clear of your label and the arrows' labels.

**Painting**
- Every tick, you paint the cell under your feet in your team's colour (the map is 400 x 400 cells of 25 units).
- A snowball splats your colour where it lands. The size is the USE roll: Flurry, Snowball, Packed Snowball, Boulder, Avalanche, and the 1-in-1,000 Snowmageddon, which repaints a 400-unit radius and shakes the screen.
- A throw lands at your aim (up to 120 units), else on the nearest enemy within 60 units, else 60 units away in a random direction.
- Stand still for 5 seconds and you become a snowman. Move to thaw.
- Your team's score is plain territory: the cells it has painted.

**Chiller Queen: Queen beats Elf, Elf beats Yeti, Yeti beats Queen**

Nobody can be stopped, slowed or moved in this game, so a "kill" is a status. You keep walking, but for a while you paint nothing and your throws do nothing.

| Role | How you become one | Beats | What your hit does to it |
|---|---|---|---|
| Elf | Everyone joins as one, and every round starts with all Elves | Yeti | **Wrap:** the Yeti turns back into an Elf |
| Yeti | Carry a present to within 50 units of the Yeti Pass while it has suits left. The present is spent | Queen | **Topple:** +1 crown for your team, and the Queen melts for 10 s |
| Queen | One per team: a volunteer (C) or a conscript | Elf | **Freeze:** the Elf is frozen for 3 s and drops any present it carries |

- A hit counts only against another team, and never against someone who is already out (frozen or melted). A melted Queen can't be toppled again until she thaws. Same-role and reverse hits only paint.
- While you are out you paint nothing, and a throw of yours that lands while you are out does nothing at all. Your USE still rolls and is still answered.
- **Unaimed throws** (every bot throw) hit the nearest enemy within 60 units, if your role beats theirs. A throw in a random direction hits nobody.
- **Aimed throws** that land within 80 units of you hit every enemy you beat inside the splat. One that lands further away only paints, so nobody can snipe from beyond a bot's reach. The browser client sends every throw aimed, so the 80-unit cap applies to every human throw: a faint ring around you marks the range, and past it the cursor ring turns dashed with a "paints only" hint.
- **Your hits show.** When your throw freezes, wraps or topples someone, the browser flashes them white and floats a label over them: "FROZEN +10" (+30 on a carrier), "WRAPPED +100" or "TOPPLED +500", one label per splat ("FROZE x4 +40"). A TOPPLED label holds for 1.5 s before it fades, and each toppled Queen gets her own "TOPPLED!" pop-up over you. It also plays a sound and adds the merit to your Points at once. The browser works this out from the flags byte, so it costs no wire bytes. In a crowd, a bot's hit in the same ticks can pass for yours, and the next SCORES sets your points straight. Players beyond 150 units are out of sight, so hits on them are not shown.

**Presents, the Yeti Pass and Queens**
- **Santa's ring** (the supply drop) lands on one of nine rooftops, near x and y = 2,000, 5,000 and 8,000, and jumps every minute. It is drawn as white dashes on a dark band, which shows on every team's paint. A jump is always 3,000 units, so Santa moves to the rooftop next door, or bounces off the map's edge back onto the same rooftop (about 3 jumps in 10). Santa's next rooftop is shown early, with a countdown; when the next drop is on the same rooftop (under 1,000 units from the current one), its ring there is labelled "Santa lands here again". The countdown adds "(no sleigh this time)" when that lift-off loads no sleigh (in a truce, or in a round's first 30 s).
- **Rooftops:** drawn as snowy landing pads with amber corner lights, in the world and on the minimap. Everyone walks on the ground (layer 0), rooftops included, exactly as on an open map. A client that sends `LAYER 1` on a rooftop climbs onto the roof and can't walk off it until it sends `LAYER 0`; a player up there has a fainter shadow that falls further below them. The browser never sends LAYER, and no game rule depends on the layer.
- **Presents:** an Elf who is not out and not already carrying one picks up a present inside Santa's ring (200 units from its centre), at most once every 10 s (200 ticks). A present you don't deliver or spend melts 60 s (1,200 ticks) after you picked it up; a "Present melts 0:15" pop-up warns you at 15 s left (not in the truce, when nothing melts), and "Present melted" says when it went.
- **Delivery:** your Queen, while she is not out, collects the presents of her team's carriers within 30 units. Each one adds 1 to your team's stocking.
- **The Yeti Pass:** from Santa's second ring on, the pass sits halfway between the previous ring and the current one, on the stampede lane. When Santa lands on the same rooftop again (the two drops under 1,000 units apart), there is no lane, and the browser draws none: the pass sits halfway from the new drop to the middle of the world (5,000, 5,000). It holds 12 suits and refills at every jump, and again 30 s (600 ticks) later, once the stampede has passed, so a second dozen waits for whoever walks over. Its label counts the suits left, and an empty pass says when it refills ("Yeti Pass: 0 suits · refills 0:12"). So a present is the one currency: deliver it to the stocking, or spend it on a suit.
- **Crowning (C):** a player who is not out takes their team's crown when it is empty or held by a conscript. The conscript goes back to being an Elf and sees "Crown passed to a teammate". A conscript Queen who presses C keeps her crown as a volunteer, where she stands. A volunteer's crown can't be taken. You lose a carried present or a Yeti suit when you are crowned. Fresh Snowfall empties every crown, so a volunteer Queen must press C again after each round's wipe.
- **Conscripts:** every 20 ticks, each team with an empty crown crowns its Elf (not out) nearest the centre of Santa's ring. A carrier crowned this way loses her present. A conscript who is not out and has strayed more than 400 units from Santa's ring, in the second half of a hotspot period (once the chasers have arrived), hands the crown on to the Elf nearest the ring. A team's crown is handed on this way at most once per hotspot period, so in a sparse team it doesn't bounce between far-off Elves. Volunteers are never handed on, and a conscript who is handed on sees "Crown passed on: stay near Santa's ring". Bots never press C, so with bots alone every Queen is a conscript.
- A Queen who leaves or changes team empties the crown. A toppled Queen keeps it; she just melts for 10 s.

**Four ways to win a round**

The first win of a round ends it.

| Path | Rule |
|---|---|
| Snowdown | Your Yetis topple enemy Queens 3 times |
| Stuffed Stocking | Your stocking reaches the target: max(30, players online / 4) presents, rounded down, so 250 at 1,000 players, sent in SCORES. It is checked at each delivery: the present that takes the stocking to the target wins. A volunteer Queen seals her own stocking: the win names her and she gets the +500. Under a conscript Queen the carrier seals it. When players leaving lower the target to a stocking already there, that team wins at its next delivery |
| Sleigh Ride | Each time Santa's ring jumps, the team with the most paint in the ring Santa is leaving gets a sleigh load (a tie gives nobody one). 3 loads in a row win (a load for one team sends every rival back to 0; a tie or an empty ring changes nothing). A jump in a truce or in a round's first 30 s loads nobody, so a full round has at most 5 that count |
| Snow Day | Nobody has won by the 5-minute cap: the team with the most painted cells wins (a tie, nobody) |

**Rounds**
- A round lasts at most 5 minutes (6,000 ticks, 5 of Santa's rings). The first win ends it: a 10-second celebration (200 ticks), then Fresh Snowfall and the next round at once, so rounds start at any point of Santa's minute-long cycle. Ticks 0-599 are a 30-second warm-up round.
- The last 200 ticks of a round are the Christmas Truce, or after a win its celebration: scoring freezes from the moment of the win, for the rest of that tick too (no paint, hits, pickups, deliveries, suits, loads or wins), but you can still throw things at people, and crowns can still change hands (C, and the conscript run every 20 ticks).
- A banner names the winning team and its path over who sealed it, for example "Team Candy Cane win by Stuffed Stocking!" over "Sealed by Lee88 · Fresh Snowfall in 0:07", and the player who sealed it gets "You sealed it! +500". The browser keeps the names of players it has seen, so a sealer (or a Yeti in the ticker) who has since left your view is still named. Then everyone goes back to being an Elf with no present, every crown empties, stockings, crowns and loads reset, and Fresh Snowfall wipes the map.
- The result shows once: in the celebration, or in the Christmas Truce for Snow Day ("The Frostbites win by Snow Day!", in the team's colour). After the wipe comes the first-orders card (below).
- Your points for the round are Fresh Tracks / 10 (the cells you converted to your team) plus merit: topple +500, wrap +100, freeze +10 (+30 if the Elf was carrying), suiting up +50, +20 for each present you deliver, +5 to the Queen for each present she receives, and +500 for the action that wins the round. The round board ranks the top 10 by points; after Fresh Snowfall it is headed "Round 2 final" until the new round's board comes. Frost points (your core USE balance) are never reset.

**What now**

The browser works all of this out from what it already receives, so it costs no wire bytes.
- **First orders:** for 8 s after you join and after every Fresh Snowfall, a card names your role and team, for example "You're an ELF on Team Candy Cane" and "Follow the big arrow to Santa's ring and grab a present" (or "to Santa's next rooftop" when that is where the arrow points). It goes as soon as you step into the ring. After your first delivery of a round, if no volunteer holds your team's crown, the card comes back for 6 s with a pulsing C key: "Be your team's Queen: press C" over "Walk into carriers to fill the stocking. You're the one who wins it". If Santa crowns you at the wipe, it reads "Santa crowned you Queen! Stay near Santa's ring to meet your carriers". If you join too far away to reach Santa's ring before it lifts off, a 3-s callout sends you to the next one first: "Santa's next rooftop: 88 s walk, lands in 0:08. Follow the big arrow" (or, when Santa comes back to the same rooftop, "Santa lands on this rooftop again in 0:08: 88 s walk").
- **One goal arrow:** a big white arrow points at where to go, labelled in walking seconds. As an Elf that is Santa's ring ("Santa's ring: 34 s"), or Santa's next rooftop when the current ring lifts off before you would get there ("Santa's next rooftop: 59 s (lands 0:42)"). When Santa comes back to the same rooftop it stays one arrow at his ring: "Santa's ring: 88 s (lands again 0:08)". With a present, it is your Queen ("Your Queen: 12 s"), or the ring she is heading for when she is over 300 units away just after a jump. A Yeti or a Queen goes to Santa's ring. The other arrows are small and faint, and none points within 300 units of where the goal arrow points; the next rooftop's arrow shows only when it is the goal, and the arrow to your Queen only for an Elf. The Yeti Pass arrow shows only to an Elf carrying a present, while the pass has suits (or its mid-period refill lands before she would get there), and not when it is too late to suit up. No arrow label covers an arrow, and the minimap marks Santa's ring with a white dot on a dark edge.
- **The director line**, in bigger type under your badge ("You: ELF (Candy Cane), beats YETI, fears enemy QUEENS"), says what to do now. The first of these that applies wins, and a line stays at least 3 s unless a more urgent one comes up:
  1. Out: "Frozen: thaw in 2.1 s" or "Melted: back in 7 s".
  2. The truce, when nothing scores: "Truce: Fresh Snowfall in 0:07".
  3. Carrying: "Deliver: Queen 12 s away · melts 0:42". Just after a jump, while she is still over 300 units away, it reads "Deliver: meet your Queen at Santa's ring". When the Yeti Pass is at most twice as far as your Queen (or Santa's ring, before there is a Queen), the line offers the other use of the present: "Deliver: Queen 12 s away · melts 0:42 · or Yeti Pass 9 s (7 suits)". An empty pass reads "· Yeti Pass refills in 0:12", and when the round ends less than 20 s after you would get there, "· too late to suit up".
  4. An enemy Yeti in view, the nearest: a Queen gets "Enemy Yeti 2 s away: it topples you, keep moving", and an Elf without a present gets "Splat that Yeti (green arrow): +100", with " · one topple from winning!" when its team is at match point.
  5. The lift-off rush: an Elf without a present, in Santa's ring or within 120 units of its edge, in the last 10 s before a lift-off that loads a sleigh, gets her team's share of the painted ring against the best rival's: "Lift-off 0:08: splat Santa's ring! Frostbites 26% vs Evergreens 31%", or when ahead "Lift-off 0:08: you lead Santa's ring 31% to 26%, keep splatting".
  6. Just picked up: "Next present in 0:07", with " · or press C to be Queen" when no volunteer holds your team's crown.
  7. An Elf within 400 units of Santa's ring whose crown no volunteer holds: "Press C: be your team's Queen".
  8. An Elf without a present whose goal is over 20 s away: "Hold Space as you walk: your splats paint snow for the Frostbites".
  9. Your role's job, such as "Walk into teammates carrying gift boxes: stocking 33/250" or "Hunt enemy Queens (gold halos): 1/3 topples". A conscript Queen gets "Stay near Santa's ring, or press C to keep the crown", and an Elf whose goal arrow points at the next rooftop gets "Head for Santa's next rooftop (big arrow)".
- **One message at a time:** the banners, the callout and the card share the top of the screen and show one at a time, the round's result first. Only the Snow Day truce enlarges the map, since there the map is the result; after an instant win it stays in its corner, so the world and the winning hit stay in view. The enlarged map waits until you have been in for 10 s.
- **The announcer:** a big banner and a short sting call the moments that decide a round: "QUEEN TOPPLED!", "SLEIGH LOADED!", "LEAD CHANGE!" (a new stocking leader on at least a quarter of the target, at most once every 20 s), "MATCH POINT!" (a team's first of the round, saying what it needs and how to stop it: "The Evergreens are one topple from winning: Elves, splat their Yeti! Queens, keep moving", "... 12 presents from winning: Queens, freeze their carriers" or "... one sleigh load from winning: out-paint them in Santa's ring before lift-off"), "BLIZZARD!" when every team together fills the shared Blizzard meter (once a round, with a gust of wind and a few seconds of snow blowing across the screen; just a tint under reduced motion) and "LAST 30 SECONDS!" when the clock reaches 0:30. The round's win gets a fanfare, and its banner is the truce banner. When several come in together the rarest wins, in the order above from commonest to rarest. A banner shows for 2.5 s and the next one waits its turn, in a queue that keeps the 3 rarest and drops any that are 5 s old. Banners sit high on the screen, clear of the first-orders card, and move low when the goal arrow points up. The first SCORES and clock reading after you join or reconnect only set the scene, so you are never told about what happened before you came in.
- **Payoff juice:** your throw's arc starts the moment you throw, before the server answers. Its RESULT sizes the ball, the throw the server shows takes the arc over, and a refused one (too soon) vanishes. A present delivered to a Queen sends a spirit of wisps from the carrier to her, and Santa's lift-off sends one up from his ring to the sleigh, in the team's colour; your team's deliveries jingle as they land, a note higher each within 3 s, and a sleigh load higher for each load in the streak. Your hits within 3 s of each other climb a pentatonic ladder. The screen shakes when a hit is yours or lands on you, more for a wrap than a freeze and most for a topple (and for a Snowmageddon nearby), and never under the system's reduce-motion setting. All of it is worked out in the browser: no wire bytes. Every sound goes through one master volume that M mutes. Of other players' throws you hear only Boulder-and-up splats (every hit and jingle still plays), and their sounds and jingles play at most 8 at once, so a crowd cannot flood the audio.
- **Readable crowds:** marks show only what can hurt you and what you can take. A red "!" over the head and a red ring at the feet mark an enemy who beats you: an enemy Queen (for an Elf) or Yeti (for a Queen) anywhere in view, since they are few, and an enemy Elf (for a Yeti) within 60 units. A green arrow over the head marks an enemy you beat, with what your hit does ("wrap!", "freeze!" or "topple!") over the nearest one: an Elf sees every enemy Yeti, a Yeti every enemy Queen, and a Queen only enemy carriers within her throwing reach of 80 units (freezing one is worth +30 and knocks out the present). Both are drawn over everyone on an ink edge, in colours no team uses. Every Queen wears a pulsing halo: gold for an enemy Queen, your colour for your own. A crowd starts when more than 60 players are on screen and lasts until fewer than 50 are. In a crowd, names show only on your team's Queen, your nearest prey and threat, and the 6 nearest players within 70 units. Only your nearest prey and your nearest threat keep the full marker; the others get a small pip over the head (mint for prey, red for threat). Where 5 or more sprites pile into one 16-unit cell, the plain ones at the back fold into a "+N" badge so that 3 stay drawn. Queens, named players and threats never fold, except that in a crowd a Yeti's threats (Elves) fold all but the nearest. A sprite in front of you that overlaps you is drawn at 35%, and so is a badge on you. Names are drawn over the crowd, but never within 40 px of your own label (your name under YOU, on an ink plate), which is drawn over everything. As a Queen, your team's carriers never fold, and their gift boxes are bigger and glow in your colour; enemy carriers' boxes are dimmed. Carrying a present, you see your own Queen in a heavy ring of your colour. Pop-ups over you ("Crowned! You're the Queen", "Delivered!") and throw-tier labels ("Boulder!") sit on solid ink plates and stay at full strength for 1.2 s before a 0.4-s fade. Every ball flies and every splat paints, but only your own throws and anyone's Avalanche or Snowmageddon get a splat ring and a tier label, so a big circle or plate on screen is yours or a real event. In a crowd, only you keep the white snow cap of a player standing still. Arrow labels stack so none overlaps another, and the lift-off countdown over Santa's ring stays below the team panel. Under it, the ring's paint share bar has your team's share of the painted cells beside it, in your colour.

**Snow-globe shelf**

The title screen shows a shelf of 9 snow globes, filled in as you earn them: your first topple, delivery and Yeti suit, 10 deliveries in one round, a round finished ranked 1st (Round MVP), and a round won by each of the four paths. Under it are your lifetime topples, presents, wins and best round. A globe earned mid-round pops up as "NEW snow globe: Toppler" with a chime. The browser also remembers the name and team you picked last. All of it lives in this browser's localStorage and is worked out from frames the client already gets, so it costs no wire bytes and the server knows nothing of it. With storage blocked or full the game plays the same and keeps nothing.

**Dropped connection**

If the connection drops, the browser says "Reconnecting..." and tries again after 1 s, 2 s and 4 s, then every 10 s, for up to 2 minutes. Back in, you spawn somewhere new but keep your team and this round's merit ("Welcome back! Team and merit kept; paint points restart."). If you were your team's volunteer Queen, not melted, and the round has not changed, the browser presses C for you as soon as you are back, so you are Queen again one round trip later ("Welcome back! Crown, team and merit kept; paint points restart."). A teammate who volunteered while you were away keeps the crown ("A teammate took the crown while you were away"). Any other role, your present and your Fresh Tracks do not come back, so your points drop by your paint share. A crown your old session still held empties as soon as you are back. When nothing has come from the server for 3 s, the browser says so; after 10 s it drops the connection and reconnects. A page reload starts you as a new player.

## The browser client

**Pixel art.** The world is drawn into a small buffer about 270 art pixels tall and scaled up to the window by a whole number, so every art pixel is a crisp square block at any window size or screen density; a resize or a move to another monitor rebuilds it. Everything is drawn in code, with no image files: a snowy village (dithered snow, pines, snowmen, cabins with lit windows, lamp posts, falling snow), Santa's ring as a ring of chasing bulbs with his sleigh parked at its edge (it flies off at lift-off), and the nine rooftops as snowy landing pads. Tall props stand in the open and fade when you walk behind one, since nothing on the map blocks you. Paint lands as pixel splats in the team colours. Players are animated sprites in their team's colours: an Elf with a pointed hat and scarf, a taller Queen with crown, cape and sceptre, and a big shaggy horned Yeti, with walk, throw, wrapped (a gift box), frozen (an ice block), toppled (the crown spins off), suit-up and crowning poses. Sprites are drawn once and cached, so a crowd at Santa's ring costs one image copy per player.

**Role clarity.** A role card shows who you are and what you beat and fear. A green marker sits on enemies you beat and a pulsing red one on enemies that beat you. Prompts show only when they apply (a Yeti in range, a free crown, a present to carry), and a big banner calls your role change. The HUD is a compact pixel scoreboard for the four win paths, a small badge for points, rank and frost points, the top 5 plus your own row, and the minimap.

**Sound.** A chiptune music loop and chiptune sound effects, synthesized with WebAudio. The music starts on your first click or key press (browsers allow sound only after one), and M mutes everything.

**Picture settings.** Esc or P opens the picture menu (arrows and Enter, or click; Esc closes). It has five settings: Punchy (the default), Arcade glow, Clean and crisp, Warm vintage, and CRT off. The first four add a CRT look: scanlines, glow, colour fringe, vignette and a slight curve of the tube. The menu also turns the TV frame on or off. The choice is kept in this browser's localStorage; with storage blocked or holding junk the game starts on Punchy with the frame on. If the frame rate stays under 50 fps for 3 s, the client drops the curve, then the glow, and says so in the menu.

**TV frame and controller.** The title screen sits inside a full pixel TV cabinet with a controller plugged in. The controller mirrors your input: WASD or the arrows press the d-pad, Space or left click press A (throw), right click B (ping), C presses X (crown) and M presses Y (sound). In play the cabinet shrinks to a thin TV edge round the window, and the HUD keeps clear of it. The frame setting turns it off.

**Frame-rate probe.** Add `?perf=1` to the page URL and the console logs, every 5 s, the frames per second, the gap between frames and the work inside one frame (p50 and p99, in ms), the picture setting and the number of players in the world (before off-screen culling and crowd folding).

## Run it locally

You need Docker for the easy path, or Ubuntu 24.04 for the real one.

```
./install.sh          # as root, once: installs the Rust toolchain
./setup.sh            # as root: the sysctls below
./build.sh            # release build of the server
./run.sh              # UDP server on port 7000 (PORT and HOTSPOT_SEED override)
```

`build.sh` does the plain release build. With `SML_PGO=1` it then does a profile-guided (PGO) rebuild: it builds an instrumented `sendbench`, runs it for 60 ticks on a 23,000-player `peak` crowd, merges the profile with `llvm-profdata` (from the toolchain's `llvm-tools` component, which `install.sh` adds) and rebuilds the server with it. PGO is off by default until an x86 A/B shows view+pack at least 5% faster; on aarch64 it gave about 1.4%. The PGO step adds about 25 s, and all its steps share one deadline at 500 s into the build. If any part of it fails (no `llvm-profdata`, a build or training error, the deadline), `build.sh` keeps the plain binary, exits 0 and says why; the log ends with `PGO: used`, `PGO: failed` or `PGO: off`. PGO changes code layout and inlining only, not what the server sends.

The server loads the terrain map `terrain.txt` from the folder it runs in (`--terrain <file>` picks another; no file means the open map) and logs which one it loaded. `dev/gen_terrain.py` writes it: nine 7 x 7-cell rooftop pads that allow layers 0 and 1, centred near x and y = 2,000, 5,000 and 8,000, on open ground that allows layer 0 only. Santa's ring only lands on a pad (`hotspot 2`), and walking on layer 0 is the same as on the open map. Every player joins on layer 0; `LAYER 1` on a pad switches to the rooftop (anywhere else it gets `REJECT 16`), where a player can't walk off the pad until `LAYER 0`. TICK_END carries the layer. The server refuses a map that doesn't allow layer 0 in every cell. The browser forecasts Santa's next rooftop and the Yeti Pass from the same nine pads, written into `web/js/forecast.js` (`web/test/terrain.test.mjs` checks them against `terrain.txt`).

Run these from this folder. `dev/ci-replica.sh` needs `dev/build-tools.sh` run first.

To play in a browser:

```
dev/play.sh           # then open http://localhost:8080
```

It starts our server, the challenge's browser bridge and 1,000 bots in one container (`BOT_COUNT` sets how many bots, 1,000 by default, and `BOT_SECS` how long they stay, 3,600 by default; for example `BOT_COUNT=200 dev/play.sh`). Other helpers: `dev/run.sh <cmd>` runs a command in the dev container (for example `dev/run.sh cargo test -p snow-mans-land-server` or `dev/run.sh node --test web/test/`), `dev/ci-replica.sh` mirrors the CI conformance job (about 5 minutes), `dev/build-tools.sh` builds the challenge's bot tools, and `dev/soak.sh` runs the server against held bots with churn (4,000 for 1,470 s at churn 0.5 by default) and samples its memory every 30 s. `dev/run.sh cargo run --release --example sendbench -- --shape stand|transit [--no-send]` times the real send phase offline on a scripted 15,000-player crowd (flags and crowd shapes are in `crates/server/examples/sendbench.rs`). Its flush goes to a loopback sink, where a GSO message is one packet, so it does not model the kernel's per-packet cost, about 60% of the send phase in production.

The server logs two kinds of line to stderr. Every 5 s, a stats line: players, the p50/p99/max milliseconds of each tick phase (ingest, apply, send), egress, the send error counters `eagain` (flushes cut short by EAGAIN or ENOBUFS; what a chunk's last flush leaves is dropped), `other_err` (messages dropped on any other error) and `gso_fallback` (GSO messages resent as single datagrams), resends, the extension share of egress, each worker's slowest send phase (`wmax`, ms, by worker), then the send phase's p50/p99 per worker tick split into view (visibility), pack and flush (`sendmmsg`), the spread between the slowest and fastest worker's send phase in a tick, how late workers wake for the tick, how long a worker then waits for other workers to finish the chunks they took from its table (`wait`), the chunks sent by a worker other than their owner over the 5 s (`stolen`), and per worker over the 5 s the ms it waited for its CPU while runnable (`rq`) and ran (`run`), from `/proc/self/task/<tid>/schedstat` (`?` where the kernel keeps none), and how many times another task took its CPU (`preempt`). Every 100 ticks the apply phase also records a `[game]` line, and the stats thread prints it after its own line, so the tick never waits on stderr. It holds Queens, Yetis, carriers and players out, then each team's stocking, the stocking target, each team's crowns and loads, the suits left, this round's win and the last round's winner, `tokens=<resume tokens held>/<of them kept for leavers>` and `hi=<per worker, one past the highest slot offset ever used>` (it never falls), `off=<ticks SML_CLOCK has moved the clock forward in total>`. The line also carries `rt=<ticks since the round started>`, and ends with the last loaded jump's `ring=<leader>:<share%>/<runner-up%>` (of painted ring cells), `suits_out_last=<ticks from a refill to 0>` (kept until the next stamp), and this round's `topples=<count>/<distinct Yetis, to 32>`, `vol=<presents collected by volunteer Queens, per team>`, `picks`, `melts` and `recrown=<conscript crowns handed on for straying>`. Each round end adds one `[round] n=.. len=.. path=.. team=.. winner=<id> stocking=<per team> target=.. topples=.. vol=.. picks=.. melts=.. suits_out=<each cycle's refill-to-0 ticks, up to 5, or ->` line (`team=-` for a Snow Day tie). All of it is fixed-size counters or lengths; wire cost is 0.

## Stack

- **Server:** Rust, std plus `libc` and the challenge's `crates/common`. UDP with `recvmmsg` and `sendmmsg`, and UDP GSO for batched sends.
- **Client:** plain ES modules and Canvas2D in `web/`, with no build step and no libraries. It talks to the challenge's WebSocket bridge, which forwards every opcode.
- **Tests:** `cargo test` for the server, `node --test` for the client's protocol and prediction code.

## Honest state: what the server does today

- 16 UDP sockets and 8 pinned workers by default, built for the host CPU (`-C target-cpu=native`) (`--workers` changes it). Each worker ingests for its own sockets and sessions and sends them in chunks of 64, front first; a worker with none of its own left takes the next unclaimed chunks of the others and sends them on their owner's sockets, so a slow worker's tail goes to idle cores while each client keeps its place in the order.
- Batched receive and send: `recvmmsg`, then `sendmmsg` with GSO segments grouped per client. A worker reads at most 4,096 datagrams per socket per tick; any rest waits in the kernel buffer for the next tick.
- A spatial grid plus stateless visibility: near players every tick, far players on a phase by id, and INFO and LEAVE worked out each tick from the grid's short position history, so the server keeps no per-viewer membership. Players enter and leave view at 150 units. Grid members are tested 64 at a time into bitmasks, and records go out as runs of set bits copied straight from the grid's record table. The previous visibility code is kept frozen in `vis_ref.rs`, and a differential fuzz checks the new one sends the same records in the same order (68.5 million viewer-ticks, 0 differences).
- Each tick has three phases with barriers: ingest (all workers), apply (worker 0 alone: joins, movement, paint, throws and hits, the Chiller Queen rules, scores, rounds, the grid), then send (all workers). All player-state writes are single-threaded in the apply phase.
- Each client is sent as soon as its packet is built. There are no paced send slots.
- Grid buckets keep their members in Morton order of 16-unit subcells, so neighbours in a crowd sit close in memory. Each socket gets a fixed transmit hash, so its packets stay on one NIC queue. Near the end of a heavy tick, workers other than worker 0 may hold their last chunk and flush it during the next apply phase, which only worker 0 runs; the hold is skipped when it would not finish well inside that phase (`SML_NO_HOLD=1` turns it off).
- With `SML_CLOCK=<ms>` set, when the tick clock falls more than that many ms behind wall time, the server resumes it at the current wall-clock tick instead of running the late ticks back to back: the tick numbers in between are never sent, and the game advances one step. A resume moves the clock at most 49 ticks and never past the next multiple of 600, so ticks 0 and 600 of every hotspot period still run. The round schedule, the USE cooldown and every tick number sent to clients follow the resumed clock; the other game timers count the steps run. A value that is not a whole number of ms leaves it off. `run.sh` sets `SML_CLOCK=50` unless it is already set; set `SML_CLOCK=off` to turn it off. Off, late ticks run back to back until the clock catches up.
- **Measured.** Official benchmark (c6in.2xlarge server, c6in.8xlarge load generator):

  | Commit | Date | Score | Note |
  |---|---|---|---|
  | 1eda0f6 | Dec 8 | 14,000 | Phase 1 engine. Hold 14,000 passed at jitter p99 19 ms. |
  | 05e673c | Dec 11 | 13,000 | One send stall failed the 14,000 hold. |
  | 5d8d5cb | Dec 14 | 18,000 | Send-phase work-stealing. |
  | beee18d | Dec 15 | 17,000 | HOTSPOT_SEED 678722917 sends the crowd across the map at about 2 million packets per second; the 18,000 hold failed. |
  | a3bc170 | Dec 16 | 20,500 | Stateless visibility. |

  Private replica of the benchmark (same instance types, the official scripts) on the current build:

  | Run | Result |
  |---|---|
  | Official mode, random seed | 22,000: ramp best 24,000, holds 24,000 and 23,000 failed, hold 22,000 passed at jitter p99 31 ms. The same mode gave a3bc170 21,000. |
  | Seed 678722917, fixed holds | 21,000 passed at jitter p99 26 ms and 22,000 at p99 71 ms. On a3bc170 this seed passed 20,000 and failed 21,000; on beee18d it failed 18,000 (p99 343 ms). |

  The limit is CPU time in the send phase during the crowd's run after a hotspot jump: at 22-24k it peaks at 50-56 ms of the 50 ms tick while sending about 2 million packets per second. The NIC allowance counters never moved. Game logic costs about 1 ms per tick.

## Disclosures

- **Spawn rule.** Players spawn away from Santa's current ring and from crowds. That is a gameplay rule, allowed by `CORE.md`.
- **Terrain map.** We ship `terrain.txt`, as `CORE.md` (Terrain) allows: nine rooftop pads (`3`, layers 0 and 1) on open ground (`1`), with `free 3` and `hotspot 2`, so Santa's ring only lands on a pad. Why: our wall is the send phase while the crowd crosses the map after each jump. With the ring on nine pads 3,000 units apart, that run is always along x or y to the pad next door, and about 3 jumps in 10 there is no run at all, because the ring bounces back onto the same pad. The two top entries confine their hotspot to 9 pads in the same way. The map blocks no cell and allows layer 0 everywhere, so walking is the same as on the open map; it passes the bots' map checks, and official runs give the bots the same file (`tide-bot --terrain terrain.txt`).
- **The `flags` byte** carries team, role, whether you are out, whether you are up on a roof, and the throw tier and direction. It is game-defined, as `CORE.md` allows. Layout below.
- **No special-casing bots.** The server has no per-client mode, opt-in or subscription, and nothing in it knows whether a player is a bot or a browser. Every player gets the same join bundle (WELCOME, GAME_HELLO, HOTSPOT, RESUME_TOKEN) and the same periodic pushes (SCORES, PAINT_WINDOW, MINIMAP, ROUND_BOARD), on one code path, on a cadence set only by the tick and the player id, at sizes that never depend on anything the player sent. The browser sends no extension frame on connect, on WELCOME or on a timer. It sends one only for something the player did: AIM with each throw, CROWN on C (and once after a rejoin, for a player who had pressed C to be her team's volunteer Queen earlier in that round), PING on 1-4, TEAM_PICK with HELLO when the player picked a team on the title screen, and RESUME with HELLO when it rejoins after a dropped connection. Each gets at most one reply: a GAME_HELLO for TEAM_PICK (26 bytes), a GAME_HELLO and a RESUME_TOKEN for a RESUME that works (38 bytes), and for a PING one PINGED (12 bytes) to every player within 150 units, bot or human. AIM and CROWN get no reply. After that, a player who sent them gets the same frames, at the same sizes and rates, as a bot in the same spot: a picked team, a crown or an aimed throw changes values inside fixed-size fields (the flags byte, SCORES), never how many bytes go out.
- **Pushes.** Every periodic push (0xA1 to 0xA4) goes to every player, on one code path, whether human or bot. GAME_HELLO (0xA0) and RESUME_TOKEN (0xA5) are in every player's join bundle, and go again only as the one reply to a TEAM_PICK or a RESUME. PINGED (0xA6) is a relay, not a push: it goes out only when a player sends PING, to every player within 150 units of the pinger whatever they are, and bots never send PING. In the 200-player CI-replica run the extension frames are 11.6 to 15.1% of egress. That is high because per-player traffic is small at 200 players. PAINT_WINDOW was about three quarters of the extension bytes, so it now goes every 40 ticks instead of 20; before that, the 200-player share was about 21% (19.5 bytes per player per tick out of about 92). Computed at about 3 KB per player per tick, the roughly 19k-player regime, the halving takes the share from about 0.65%, over our own 0.5% target, to about 0.4%. AIM, TEAM_PICK, CROWN, RESUME and PING are player inputs. If a player doesn't send them, the server falls back to nearest-enemy targeting, auto-balance and conscript Queens, and a rejoin is a new player. RESUME_TOKEN is 12 bytes once per join.
- **Pacing.** Not implemented in this version. The plan is a fixed send slot per client within the tick, to spread egress evenly. Today each client is sent as soon as it is built.
- **LEAVE radius.** 150. `CORE.md` lets a server keep players in view out to 155; we drop them at 150, the same radius they enter at. Distance is measured the way the bots measure it, so a player at exactly 150 stays in view.
- **sysctls.** `setup.sh` sets two: `net.core.rmem_max=67108864` and `net.core.wmem_max=67108864`, which raise the kernel's receive- and send-buffer caps to 64 MB each. The server asks for 16 MiB receive and 32 MiB send per socket, and sets DF on its datagrams (`IP_PMTUDISC_DO`) so the kernel does not draw an IP ID for each one.
- **Reuse.** `crates/common` is copied from the challenge repo under its MIT notice (see `LICENSE` in this folder; copyright Arjay McCandless). The server in `crates/server` is new code.

## Wire format for the game

### The `flags` byte (STATE records and TICK_END)

| Bits | Meaning |
|---|---|
| 0-1 | team (0-3) |
| 2-4 | tier: 0 for no throw showing, 1-6 for a throw showing (USE outcome index + 1), 7 for out |
| 5-7 | with tier 0 or 7, the role code in bits 5-6 (0 Elf, 1 Elf carrying a present, 2 Yeti, 3 Queen) and bit 7 set when the player is up on a roof (layer 1). With tier 1-6, the throw direction octant (0-7) |

- A throw's tier is set on the landing tick and held for 4 ticks. Clients react to the rising edge, and keep the player's last role while a throw shows.
- Tier 7 is a status, never a throw: a frozen Elf (code 0) or a melted Queen (code 3). Out wins over a showing throw.
- An Elf on the ground with no present, no throw showing and not out sends the bare team byte, exactly as before roles existed. So does every bot Elf most of the time.
- While a throw shows, clients keep the player's last roof bit too. Your own layer is also TICK_END's `layer` byte.

### Terrain on the wire

No new opcodes. LAYER (0x04) works as `CORE.md` says: `LAYER 1` is accepted on a rooftop pad and gets `REJECT 16` anywhere else, a layer of 2 or more gets `REJECT 16`, and `LAYER 0` is always accepted (every cell allows it). Layers 2 and 3 are locked (`free 3`), but no cell allows them, so they get `REJECT 16` and `REJECT 17` never happens. TICK_END's `layer` byte is your layer after the tick, and the roof bit in `flags` shows it to everyone near you. HOTSPOT follows `CORE.md`'s path on `terrain.txt`, including the redraw and the snap to the nearest pad cell; GAME_HELLO's seed is all the browser needs to forecast it.

The octant is the throw direction rounded to the nearest 45 degrees: 0 is +x, 2 is +y, 4 is -x, 6 is -y (y grows downward, as in the world). Flags never trigger an extra record outside a player's phase.

### Extension frames, server to client (reliable lane)

| Op | Name | Payload | Cadence |
|---|---|---|---|
| 0xA0 | GAME_HELLO | `u8 version = 2, u64 hotspot_seed, u32 round_len, u32 round_offset, u8 stocking_min, u8 crowns_to_win, u8 loads_to_win, u8 pass_suits, u8 teams, u8 your_team` | Once after WELCOME, and again after a TEAM_PICK |
| 0xA1 | SCORES | `u32 tick, 4 x u32 team territory, 4 x u16 team players, 4 x u16 stocking, u16 stocking_target, u16 crowns_loads, u8 pass, u8 win, u16 queen_x, u16 queen_y, u32 your_points, u16 your_rank, u8 n_events` (53 B), then n x (`u32 id, u8 kind, u8 team, u16 x, u16 y`), n at most 3 | Every 40 ticks per player, phased by id |
| 0xA2 | PAINT_WINDOW | `u32 tick, u16 cx, u16 cy, u8 w, u8 h`, then 3-bit cells (32 x 24 = 288 B) | Every 40 ticks per player, phased by id |
| 0xA3 | MINIMAP | `u32 tick`, then 50 x 50 regions, 3 bits each (938 B) | Every 400 ticks per player, phased by id |
| 0xA4 | ROUND_BOARD | `u32 round, u8 n`, then n x (`str name, u8 team, u32 points`), n at most 10 | Every 200 ticks per player, phased by id |
| 0xA5 | RESUME_TOKEN | `u64 token, u8 restored` | Once in the join bundle (WELCOME, GAME_HELLO, HOTSPOT, RESUME_TOKEN) with `restored` 0; again, with the same token and `restored` 1, after a RESUME that worked |
| 0xA6 | PINGED | `u32 id, u8 kind, u16 x, u16 y` | On the tick a PING from player `id` is accepted, to every player within 150 units of the pinger (the pinger too, any team). `kind`: the ping in bits 0-2 (1 to 4, as PING), the pinger's team in bits 4-5. `x, y`: the pinger's position that tick. At most 2,000 PINGED go out per tick in all, in arrival order of the pings; the rest of that tick's are dropped |

**GAME_HELLO round fields:** `round_offset` is the current round's first tick and `round_len` its real length, so `round_offset + round_len` is the wipe tick. That is 600 for the warm-up and 6,000 for a later round, until a win cuts it to win + 200 - `round_offset`. A player who joins during a celebration learns the wipe tick from these alone. `round` in ROUND_BOARD counts rounds from 0 (the warm-up); the board is refreshed every 40 ticks and on each wipe tick.

**SCORES fields**
- `team territory` is painted cells. `team players`, `stocking` and `stocking_target` saturate.
- `stocking_target` is the live Stuffed Stocking target, max(30, players online / 4). GAME_HELLO's `stocking_min` is its floor, 30.
- `crowns_loads`: team t's crowns in bits 4t to 4t+1 and its sleigh loads (the current streak) in bits 4t+2 to 4t+3, each capped at 3.
- `pass`: bits 0-4 are the suits left at the Yeti Pass; bit 7 is set when your team's crown is held by a volunteer. Clients compute the pass position from the hotspot seed, and its refill times (each jump, and 600 ticks after it) from the tick.
- `win`: 0 while nobody has won this round, else `0x80 | path << 2 | team`, with path 0 Snowdown, 1 Stocking, 2 Sleigh.
- `queen_x, queen_y`: your team's Queen in whole units, or `0xFFFF, 0xFFFF` when the crown is empty.
- `your_points` is Fresh Tracks / 10 plus merit. `your_rank` is its competition rank (1, 2, 2, 4), refreshed every 40 ticks, and 0 until your first ranking.

**SCORES events** cover the 40 ticks since your last SCORES. At most 3 are sent, in priority order: WIN, then BLIZZARD, then TOPPLE (newest first), then SLEIGH, then big throws (newest first). WIN and BLIZZARD each come at most once a round and stay for 40 ticks, so every player's SCORES carries them once.

| Kind | Name | id | team | x, y |
|---|---|---|---|---|
| 5, 6 | Avalanche, Snowmageddon | the thrower | the thrower's team | the landing point |
| 7 | SLEIGH | the departing period (tick / 1200 - 1) | the team that got the load | the departing ring's centre |
| 8 | TOPPLE | the Yeti's player id | the Yeti's team in bits 0-1, the toppled Queen's team in bits 4-5 | the Queen's position |
| 9 | WIN | the player whose action won (0 for a sleigh or Snow Day win) | the winning team | x = path (0 Snowdown, 1 Stocking, 2 Sleigh, 3 Snow Day, sent on the wipe tick), y = the wipe tick's low 16 bits |
| 10 | BLIZZARD | the round number | 0 | x = the shared meter, y = its target (each saturating) |

BLIZZARD is the shared Blizzard: every team's deliveries plus topples this round fill one meter, and it fires once, on the tick the meter reaches max(10, live players / 6). It is cosmetic only (no merit, no score, no balance change) is never fired in a truce, and reaches each player in their next SCORES. The target comes from measured rounds: 1,000-bot full rounds delivered 254-279 presents (0.25-0.28 per player) and 6,000-19,000-player lab rounds 0.18-0.35 per player, so live / 6 fills most full rounds; a 1,000-bot run fired it at 37-65% of 3 of 4 full rounds, and win-shortened rounds fill less often. The `[round]` line logs `blizzard=<round tick>` or `-`.

WIN's `y` is win + 200 for an instant win and the wipe tick itself for Snow Day. To recover the whole tick, take the nearest tick to the SCORES tick `t` with those low bits: `wipe = t + (((y - (t & 0xFFFF) + 0x8000) & 0xFFFF) - 0x8000)`. An instant win's wipe is ahead of `t`; a Snow Day wipe is up to 39 ticks behind it.

### Client to server (player actions; bots never send them)

| Op | Name | Payload | Effect |
|---|---|---|---|
| 0xB2 | AIM | `i16 dx, i16 dy` | Aim offset for the next throw, sent in the same message as USE. The server uses it only if the USE arrives within 20 ticks of the AIM |
| 0xB3 | TEAM_PICK | `u8 team` | Accepted within 100 ticks of WELCOME, ignored after |
| 0xB4 | CROWN | empty | Takes your team's crown when it is empty or held by a conscript and you are not out. From the conscript Queen herself it makes her a volunteer. A CROWN with any payload is ignored |
| 0xB5 | RESUME | `u64 token` | Hands in a RESUME_TOKEN from an earlier connection: brings back its team and merit. See below |
| 0xB6 | PING | `u8 kind` | A quick-ping: 1 Queen here!, 2 Yeti incoming!, 3 Got a present!, 4 Help!. Relayed as PINGED. A sender's PING less than 2 s (40 ticks) after its last accepted one is ignored, as is any other kind or payload size |

None of these turns on a stream. Each is answered at most once, as listed under "No special-casing bots" above.

**Resume tokens.** Every player, bot or human, gets an unguessable random token in its join bundle (SipHash, keyed from OS randomness, over a counter). When a player leaves, the server keeps its team, merit and name under the token for 120 s (2,400 ticks), in memory, for at most 4,096 leavers (the oldest go first). A client that rejoins sends RESUME with its old token inside the pick window; the browser sends it in the same message as its HELLO. If the token is good, the server restores the team (a GAME_HELLO says so), the name, and the merit when the round has not changed since the leave; role, crown, present and Fresh Tracks start fresh (the browser then sends CROWN again for a volunteer Queen, see Dropped connection). The token is spent, and the reply is the new session's own token again with `restored` 1. A token whose player is still connected (the server has not yet seen that connection drop) works too: its merit moves over, and that old session keeps nothing when it leaves. A wrong, spent or expired token is ignored, and the player stays a normal new player.

**Resume and the team-pick window.** RESUME is a team pick that also brings merit back, so it counts only inside the TEAM_PICK window, up to 100 ticks after WELCOME, and is ignored after it (the token stays good). Inside the window, TEAM_PICK and RESUME apply in arrival order and the later one sets the team. The browser sends its title-screen TEAM_PICK first and RESUME second, right after HELLO in the same message, so the server applies them in the join's tick and the first TICK_END already shows the team: a good token's team wins and an expired one leaves the pick standing. The rejoin's HELLO carries the name from the last WELCOME, so INFO sent before the restore shows the same name.

Unknown or malformed extension frames from a client are ignored. A client that sends more than 256 DATA datagrams, or more than 256 frames, in one tick gets BYE, like the reference server's per-tick limit. Each worker (two ports) holds 8,192 sessions: a CONNECT to a full worker gets no ACCEPT, so the client retries until a session times out, and a HELLO that finds no free player slot there gets BYE. There is no ROUND_END frame: the wipe tick comes from GAME_HELLO and WIN's `y`. The round's winner is the `win` byte of the last SCORES when it is set (the first win of a round stands), otherwise the team with the most territory in the last SCORES before the wipe (Snow Day). The truce freezes everything for 200 ticks, so every player gets those final SCORES at least 5 times.

### Conventions

- **3-bit packing** (PAINT_WINDOW and MINIMAP): values in row-major order, x fastest, as one little-endian bit stream. Value i sits in stream bits 3i to 3i+2, low bit first, where stream bit b is bit (b % 8) of byte b / 8. The last byte's spare high bits are 0. A value is the stored paint value: 0 is fresh snow, 1 to 4 is team + 1.
- **PAINT_WINDOW origin:** `cx, cy` is the window's top-left paint cell (0 to 399). The window is 32 x 24 cells with your cell at column 16, row 12, clamped to stay on the map (`cx` at most 368, `cy` at most 376).
- **MINIMAP regions:** region (rx, ry) covers paint cells x 8rx to 8rx+7 and y 8ry to 8ry+7. Its value is the most common stored value among those 64 cells on the frame's tick (no staleness), ties going to the lowest value.
- **Octant:** as above, 0 is +x, 2 is +y, 4 is -x, 6 is -y. See `crates/server/src/game/throws.rs`.
- **Positions in frames** (event x and y, `queen_x`, `queen_y`, PINGED x and y) are whole world units, the fraction dropped.
- Full details are in the module doc of `crates/server/src/ext.rs`.

## Credits

`crates/common`, the `data/` files and `install.sh` are from the MMO Server Challenge repo by Arjay McCandless, used under the MIT License. `install.sh` is the reference installer with a pinned toolchain; we added the `llvm-tools` component for the PGO build. See `LICENSE` in this folder. Everything else here is new code written for this entry.
