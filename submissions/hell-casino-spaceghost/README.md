# Hell Casino

[Watch the 48-second tour](web/art/menu/riverboat-demo.mp4) · [Compare 24 views](web/compare.html) · [Explore the ship](doom/README.md#gaussian-splats-across-the-packet) · [Compare traffic at 30,000 players](research/scaling/quays.md#how-the-bends-affect-arrivals)

![Boarding the packet beneath a brass chandelier, facing the stained-glass screens](doom/proof/saloon-glass.jpg)

A Mississippi palace packet is taking on passengers in 1878. Choose **New Game** at the skull cursor to board on foot and follow the runner between II and III. An in-engine camera tour plays behind the menu. **Watch Demo** opens the view across the entire screen. The grand stair climbs again every time it reaches the landing. A vampire maître d’hôtel, a horned porter, a skeleton waiter and Madame Celeste attend the tables and promenades. Doom and JFBuild draw the ship. The browser adds Gaussian splats with fourth-order spherical harmonics, local lighting baked in Blood and indirect light sampled with [Retina](https://github.com/BenGFly/retina/tree/ecaa89131bae8a8e12eb156e196633ba78c3deb5). The Doom view also supports James Randall’s WebGPU path tracer. Use `?renderer=classic` for the original software view. [The WAD, engine and multiplayer proof](doom/README.md)

Walk up to a table from any open aisle. The floor opens onto Crown Keep’s sandstone bluff, the Signal Yard’s rain-bright railway or Celeste’s moonlit Winter Garden. Walk around the felt, sit on either side with **E**, and walk away when the hand is over. The passage register can guide you to a chair. [Table worlds](doom/README.md#the-table-worlds)

![Walking from the promenade into the three table worlds and playing a hand](doom/proof/table-walk.gif)

**Passage register → Walk to the Lantern Glass** takes you to the stained-glass stair. The red runner meets the jade runner at the clock, with the riverboat visible through both landings. [The Lantern Glass](doom/README.md#the-lantern-glass)

![Walking through the eleven o’clock arch to the moonlit deck](doom/proof/lantern-crossing.gif)

### The Furnace Club and the Glasshouse

Head aft on the port side for the **Furnace Club**. Beyond the iron doorway, boarders are waiting on Doom’s boiler floor. Head forward to starboard for the **Glasshouse**. Its silver doorway looks onto the lamps of Dead Letter Quay in JFBuild, a port of the Build engine used by Duke Nukem 3D. In Last Lantern, survive a minute or relight three of the four watch lamps. Walk through to play **Boarding Party** or **Last Lantern**. Turning or stepping sideways changes what you can see on the other side. Walk back to the same parlor when you’re ready. The **Engine doorways** register can guide you there.

![Walking from the Furnace Club into Doom and through the Glasshouse doorway into JFBuild](doom/proof/duke-portals.gif)

The parlors have 24 River Bells machines and six tables for single-zero roulette, Over and Under, and High Card. Walk up, press **E** or **Take a seat**, then wager 1, 5, 10 or 25 play chips from your score. [The moving reels, wheel, dice and illustrated cards](doom/README.md#playing-in-the-parlors) show the server’s settled outcome. Choose **Options → Gaussian splats → 4K** to see the fine engraving. For a duel, ask Isidore or Pearl for the fight card. Both players join the same ring with the same stake. Seated guests can finish their hands in peace.

### The coliseum quays

| Walk through | What pays |
| --- | --- |
| **Bonded Freight** at the Orpheum | Land at one of six berths in a two-player extraction run. Each marked consignment is worth two chips. Carry it to the central lift to bank it. A downed passenger drops their freight for the survivor to recover. |
| **Dead Letter Quay** at Silver Service | Enter a solo zombie hunt with a full life meter and zero buy-in. Three confirmed kills earn one chip, with ten seconds between payouts. Waves grow every twenty seconds. Each gold medicine locker restores up to 25 life once per hunt. Leaving or getting overrun preserves the rack and card case. |

Both districts span 2,048 × 1,536 Doom map units. The freight sheds have terraced loading bays. Iron footbridges cross the flooded slips at Dead Letter Quay. The chart follows your position through each district. Both native renderers share the same cover, guns and scoring server.

Open **Passage register → Captured cards** to equip a card before entering a pit or starting the Midnight Passage. Net parlor wins, winning blackjack hands and completed poker victories against the house or another passenger award cards. The first capture equips itself. A repeat capture, a successful extraction or a paying hunt trains the card by one XP, up to 15. Clubs add damage, diamonds absorb it, hearts restore life, and spades give a quicker stride. Jacks through aces give an extra point of power. The Passage grants one or two extra oil according to card power.

In the splat view, hover over a captured card or use Tab to inspect it. Select **Enlarge** to see the engraving, click the card to turn it over, and use the arrows to leaf through the collection. Only the buttons in the collection grid change your equipment. [All 52 faces and the back](web/lantern/impressions.webp)

Your browser can reclaim its card case after reconnecting. The server retains up to 4,096 departed cases in memory until it restarts. Each new boarding still starts with the game’s 100-chip rack.

![A captured hand, the freight run, the roulette wheel and the drowned crew on the native quays](doom/proof/coliseum-quays.gif)

To play with a friend, open **Passage register → Invite a friend**. The link includes your current salon and annex. Both browsers need access to the game host.

To tour the whole **Build-engine Hellboat**, open the passage register and choose **Walk to the Build-engine Hellboat**. The starboard gauge board in the paddlewheel gallery opens onto all 1,060 sectors of the packet. The chairs, games and splat scenery work there. Choose **Return to the original deck** in the register to switch back in place. [Build map and screenshot](doom/README.md#the-build-engine-hellboat)

## The fighting rings

Take the **Passage register → Fighting rings** to the Boiler Ring or Moonwake Ring. Open the fight card when you arrive. Two passengers on the same landing choose the same stake. You can play as the Freedoom Marine carrying the Marshal’s shrinker in JFBuild, or take a Doom super shotgun onto the moon deck as the Marshal. Each player can switch character, weapon and engine view during the bout. With splats enabled the Marine wears the [salvage diver’s suit](doom/lantern/atelier/diver.png). Classic mode keeps the Freedoom uniform.

![A Freedoom Marine and Packet Marshal duel across the Boiler and Moonwake rings in Doom and JFBuild](doom/proof/fighting-rings.gif)

Practice is free. For a wager, both players put in **5 or 25 play chips**. A knockout wins the pot. At 45 seconds the higher remaining health wins. A draw, cancellation before pairing, or an empty fight card after one minute returns each stake. Leaving after pairing forfeits to the other player. Shots, health and stakes belong to the two fighters. Table guests can keep playing their hands. [Arena mechanics and artwork](doom/README.md#the-fighting-rings)

### Solo boarding drills

Nell keeps the Boiler Ring and Ida keeps Moonwake. Choose **Solo · Boarding Party** on either fight card to repel three waves, or **Solo · Last Lantern** to survive a minute of reinforcements. Imps and Assault Troopers board together. Demons rush the rail, Pig Cops fire a spread, and Cacodemons and Octabrains attack from above. Watch for the wind-up, use the pillars for cover, and switch between Doom and JFBuild whenever you like. Both drills are free and pause from the round menu.

![Nell welcomes a solo player before mixed boarding waves in the Boiler and Moonwake rings](doom/proof/boarding-party.gif)

The default cast uses Freedoom monster sprites and original Hellboat designs for the Duke enemies. **Use your own monster art** reads matching sprites from a Doom IWAD or `DUKE3D.GRP` on your device. Available monsters appear in either renderer for the life of the tab. Solo AI, damage and projectiles run locally. [Solo simulation](web/arena/solo.js) · [Browser check](checks/solo.mjs)

### Meet the crew

Twenty hosts work the boat. Press **H** or tap **Talk** near a host to hear their greeting and ask about their berth. The passage register’s **Meet the crew** list guides you to each one. Ada can orient you at boarding, Odette has a part for you at the piano, Vera knows the portraits, and either ring host can take you to a fight card.

## Controls

| Control | Action |
| --- | --- |
| **H** or **Talk** near a host | Speak with the crew member at this berth. |
| ↑ / ↓, Enter, Esc | Choose a menu item, enter it, or go back. During mouse look, Esc releases the pointer. In the promenade, Esc opens the main menu and **Resume Game** returns to the same session. |
| T or Chat | Speak to nearby passengers on your landing. During a poker hand, speak privately to your opponent. Enter sends and Esc returns to play. |
| G at a revue instrument | Play the act. Tap the instrument or use 1, 2 and 3. Choose **Tip a partner** to invite a passenger standing at the same stop. The **Revue** playbill gives walking directions. |
| WASD or on-screen arrows | Walk. On desktop, click the scene and move the mouse to look. On touch, drag. Q and X turn in steps. |
| E at the Widow’s table | Buy in for five play chips and choose your first keepsake. H hits, S stands, X snips with the shears, and 1 or 2 chooses a reflection. |
| Click a poker table sign, then E or **Sit down** | Walk to the table and take a seat. Choose the house, a duel or a tournament. |
| In a ring, click to capture the mouse, then hold the primary button or Space | Fire. Mouse movement or a touch drag aims vertically and horizontally. On touch, hold **Fire** beside the movement pad. Page Up and Page Down change pitch. Home centers it. |
| [ and ], mouse wheel, or **Next weapon** | Cycle the 20 weapons. **Round menu** selects any weapon or character directly. **View** switches between Doom and JFBuild in place. |
| On the promenade, Space, F, or a click on a passenger | Toss a house coin to the person you aim at, including the staff. Watch it arc to their hand. The gratuity leaves both play-chip racks intact. |
| R or **Passage register** | Open the directory to walk to any table, dial a room, visit a landmark, or copy your room link. A mirror door leads back through its pair. |
| V or **Automap** | Open or close Doom’s automap. |
| Brass bell | Ring for a play-chip comp. Tipping and the bell share the v1 USE cooldown. |

Walk the moonlight promenade for [a view over the gunwale](doom/README.md#moonrise-on-the-open-promenade). Face east for the harvest moon or west for the lights of the French Quarter. Taking the same stair brings friends to the same landing, and walking it in reverse brings them back. The four invitations in a Midnight Passage vary each run. Find the purser by the bell, visit the hosts on your card and spend lamp oil for three seals. Their other offers range from a sure dance for two seals to a double-or-nothing encore. Carry the key to Cabin Zero. Its trunk offers a silver palisade for two center defenses or a signet for one rank of guards in the next game against the house.

**The Midnight Revue** has four walk-up acts. Answer the pianist’s melody at the Orpheum. Catch three ghost lights as they rise through the reeds in the [Heron Conservatory](doom/proof/heron-glass.webp). Throw the Paddlewheel Gallery’s steam lever on both strokes. Steer between the pilothouse lanterns before the sandbars reach your bow. A returned tip within eight seconds lets both passengers sign a duet at the same act. Four stamps let you call the **Belle of Yesterday** alongside the moonlight promenade. She stays in sight after you put down the playbill. Two passengers can also exchange tips at the rail to bring her alongside them for a minute, on any playbill. A fresh bill deals another tune and river channel. This browser keeps your playbill between visits. [Four instruments](doom/proof/bandstands.webp) load as they come into view. Tap a pipe, the heron’s wing, the dial or a spoke to play. Look out over the [starboard rail](doom/proof/sighting.webp) to see the Belle and her reflection. The duet uses the same witnessed tip as the rest of the promenade.

Open an act in Lantern Glass to see its [miniature stage](doom/proof/miniatures.webp). Press the ivory keys, watch the fireflies fold their wings and follow the needle on the steam dial. The Belle carries her own reflection as she passes the lights on the river. Each act loads separately when you open it. The painted controls remain playable in Classic, during loading and if a stage fails to load.

The playbill saves cosmetic stamps in this browser across reloads and tabs. On WebGPU and WebGL2 you can walk all the way around the instruments. Classic shows a painting at each WAD landmark. The duet uses the two real passenger tip events already validated by the challenge server or the WebRTC lobby gateway. [Solo and two-passenger browser check](checks/revue.mjs)

**The Widow’s Twenty-One** is a private three-hand blackjack run. Each passenger starts with 100 play chips. Five go on the felt. Before drawing, choose one of two keepsakes. The Borrowed Eye shows the next card, the Pearl Shears snip the last one, the Silver Mirror lets you choose between two actual draws, and Funeral Lace burns the first bust card and forces a stand. Each win doubles the stake. Bank ten or twenty chips, or add a keepsake and risk the lot at the next bell. Celeste stands on 17 at the first bell, 18 at the second, and 17 with ties in her favor at the last. The first two bells return the stake on a tie. Three wins pay forty. Other guests can play in parallel. Madame keeps a public tally of occupied chairs and remembers the last passenger to take the whole purse. [House rules](widow.nelua) · [Two-passenger table check](checks/widow.mjs)

**Hold’em Keep** deals two private cards and a five-card board. Your 25-chip buy-in becomes your fortress. Each street telegraphs a raid on one of three gates. Guard, buy a permanent sentry, or put two chips into the pot. A raise gives the other player a call-or-fold choice. The best five-card hand takes the pot at showdown. Chips spent on defense are also chips removed from the fortress.

**Five-Card Front** deals one private card and one exposed card initially, then three more exposed cards. Port, center and starboard have independent towers. Guard a lane, spend chips on a push, or raise. Minions hitting an open lane damage the opposing stack. A showdown win also pushes the chosen lane.

Between hands, take four chips, reinforce a lane, train your guards/minions, or swear one oath for the run. The Lace Parasol guards every gate or lane when you guard. The Funeral Bell makes a sentry built at a raided gate cost the rival two chips, or lets a stud push strike the neighboring lane as well. The brass miniatures on the felt show the defenses changing. Upgrades last for the run. A stack of one chip or less, or the end of the fifth hand, settles the run. The standard USE outcome follows the frozen odds and cumulative ledger. Using the brass bell credits that reward to the spendable rack. All wagers, hands and prizes use play chips.

## Seats and tournaments

- Play the house for a solo run against an NPC. Find a rival for a two-player duel. A completed solo run or duel returns the remaining stack to each human player.
- Enter a four-passenger tournament at either table. When all seats fill, each entrant pays 25 chips. Two semifinals run independently and the winners meet in a final with fresh stacks. The champion receives the 100-chip purse. A tied tournament run is broken by a house draw.
- During a hand the server accepts only the current seat, revision and legal action. A 30-second turn deadline advances an idle seat. Leaving a live run forfeits it. Leaving a waiting queue releases the reservation. Unrevealed cards stay on the server.

## Challenge build

The scoring process is a native Linux UDP server compiled with [upstream Nelua](https://nelua.io/) at `a58450563e2d2ec49bff499865c8b5cfdf6ff81a`. From the submission directory on Ubuntu 24.04, run `./install.sh` once as root, then build and run as a normal user.

```sh
./build.sh
PORT=7100 HOTSPOT_SEED=42 ./run.sh
```

The game binds sixteen consecutive UDP ports. For a loopback-only host add `BIND_ADDRESS=127.0.0.1`. The official bridge serves the static browser client and proxies its binary WebSocket. From the challenge root:

```sh
cargo build --release --locked -p tide-bridge -p tide-bot
TIDE_SERVER=127.0.0.1:7100 ./target/release/tide-bridge \
  --listen 127.0.0.1:8090 --web submissions/hell-casino-spaceghost/web
./target/release/tide-bot --port 7100 --seed 42 --transport udp --mode check \
  --terrain submissions/hell-casino-spaceghost/terrain.txt
```

Open `http://127.0.0.1:8090` to play. The title and film load before the table, revue and arena styles. Choosing **New Game** opens the packet with the official bridge.

**Options → Gaussian splats → 4K** keeps fine detail in motion and through doorways between Doom and JFBuild. The first visit starts in 4K on a desktop with a fine pointer and at least 1,024 pixels of window width. Small screens, coarse pointers and Data Saver start in **Auto**, which uses display resolution in motion and sharpens the view when you stop. You can switch during a visit. Your choice carries over to the next one.

Choose **Read This! → Before & after** to open the gallery in a separate tab. You can also open [the comparison](web/compare.html) directly from disk or visit `http://127.0.0.1:8090/compare.html` on the running bridge. Bookmark [River Bells](web/compare.html#river-bells) or [High Card](web/compare.html#high-card) to jump straight to a table. Drag the divider across matched views of the old and new ship. Press **Z** to zoom, **F** to fill the window and **↑** or **↓** to change rooms. Boarding never downloads the comparison images.

The chip cart visits thirteen raised exchanges along five curved walks between neighbouring stops. Open the **Passage register** and choose **Walk to the chip cart** for the direct route. With the splat renderer on, look for the green **CHIPS** sign. Your guide turns you towards it on arrival. The carrier and its five lamps move with the cart. Step onto a cashier platform to stay within the exchange.

Open **Chart of the lower quays** in the same register to see your position, the cart, the path along the rails and the estimated walking time. Choose **Walk the lower quays** to follow the path. If the cart leaves while you’re walking, your guide draws a new route. Taking the controls returns you to the gallery.

Everyone starts on foot. Boarding in the browser redeems a complimentary gallery pass with game message `B2 02`. The server replies `B3 02` and the browser sends a separate LAYER request. The pass lasts for one connection. It lets you walk across the entire deck, including the space above a lower railing. Neither a pass nor a change of layer moves you. Guests see one another across platforms, salons, layers and UDP ports. Every client uses the same build, rules, extensions and UDP transport. [How the chart and movement work](research/scaling/quays.md) · [Frozen challenge rules](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/docs/CORE.md)

## Game and network architecture

The browser’s [movement worker](web/pilot.js) sends regular MOVE frames over the stock bridge. For a guided walk it schedules a stop at the waypoint. For held keys it checks the walkable path up to the next wall, doorway or deck crossing. Inside a table pavilion it repeats one step at a time. A step on the outer deck covers 94 map units, a quarter of the width of the Winter Garden. The worker can send the stop while the page compiles shaders. An authoritative TICK_END confirms where the guest landed. A new key or destination replaces the pending move. WebRTC keeps the gateway’s own swept movement.

The challenge runs at 20 Hz. Each passenger receives TICK_END every tick, exact positions within 50 units every tick, and a full 150-unit survey every fourth tick. The server packs 13-byte STATE records in [rows or columns](research/scaling/README.md#packing-along-the-crowd), choosing the direction that groups more nearby passengers into long runs. It shares large runs of records and tests the circle edges with an AVX2 or portable mask. A [lookup table](research/scaling/README.md#packing-rows-along-the-edge) gathers the selected edge records into the same packets as the remaining runs. Five ticks of shared position history and a list of fresh arrivals let a worker send reliable names before the first matching position. The [reliable window](research/scaling/README.md#reusing-the-reliable-window) stores each numbered message with its header so a retry can reuse the original bytes. In [eight 28,000-player replays](research/scaling/README.md#cost-of-the-reliable-window-at-28000), this reduced mean server CPU by 4.5% at a cost of 23 MiB more peak memory for the process. Wall-clock timing did not improve.

Sixteen UDP ports share the same world. Each passenger keeps a place in one of 16 groups on their port. Each group spreads its full surveys over four ticks and sends to nearby viewers together. Workers take turns of up to 128 recipients, with one writer at a time per port. At 2,048 connections on machines with at least four CPUs, two receivers drain sockets while workers send. The simulation applies the batches in port order. Linux workers share full blocks of 105 STATE records across snapshots with scatter/gather I/O. A route without UDP segmentation falls back to individual datagrams. [Network controls and measurements](research/scaling/README.md)

### Distributing UDP sends across network queues

[Ventborn](https://github.com/arjaythedev/mmo-server-challenge/pull/30) measured a drop from 29.5 to 22 ms for the send phase of a 28,000-player tick on the author's hardware. The [author's notes](https://github.com/JulianBouchard/mmo-server-challenge/blob/889a36b1ebd5043c96432d416cead7da2e138908/submissions/ventborn-JulianBouchard/README.md) credit Snow Man's Land and [Openwater](https://github.com/arjaythedev/mmo-server-challenge/pull/13) for steering UDP sockets. Hell Casino still assigns work in turns, so a busy port can borrow a free worker.

On a multi-queue ENA interface, [each worker](tx-queues.h) gets its own output socket for each of the sixteen ports. It starts on a distinct allowed CPU, preferring physical cores before siblings and queues with a completion interrupt on the same core. A private loopback socket samples the high bits of the Linux packet hash. Startup verifies the chosen queue again after binding each socket. A socket filter sends all input to socket zero in each reuse group, the original receiver. Game packets still use ordinary UDP, including segmentation when available. Startup prints the chosen CPU and predicted queue for each worker.

Automatic selection needs the default IPv4 route, an ENA driver reporting 2, 4, 8 or 16 queues, at least two workers and enough available CPUs. Loopback binds and separate sender threads keep the original sockets. Set `FANOUT_TX_QUEUES=0` to disable selection. An explicit `2`, `4`, `8` or `16` substitutes a queue count for hardware detection, including on loopback. The program leaves host IRQs, XPS and network settings alone. Driver policy or [Linux XPS](https://docs.kernel.org/networking/scaling.html#xps-transmit-packet-steering) may override the predicted mapping. If probes, binds or filters fail, the server closes the extra sockets and continues with the primary sockets.

The local host has one physical transmit queue. With four simulated queues and four workers, the 4,096-player reconnect replay matched the original STATE, reliable and tip digests for three seeds. Each replay checked 111,487,651 visibility pairs. The unmodified 200-player check also passed. The referee voided a 3,500-player run when its generator stalled. These results verify routing and protocol behavior. Measuring an ENA speedup still requires a multi-queue machine.

The earlier build held [22,000 players on AWS](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7718913767). In [local replays with varied names](research/scaling/README.md#gradual-arrivals-with-varied-names) the sixteen-stop build used **44.3% less CPU at 28,000** across two routes and **42.8% less at 30,000** across three. Peak IPv4 demand at 28,000 fell from 46.02 to 39.08 Gbit/s on #18 and rose from 41.53 to 42.70 on #13. At 30,000 the peaks fell from 52.81 to 44.42 Gbit/s on #18, 47.64 to 47.30 on #25 and 51.44 to 45.31 on #26. Both builds exceeded 50 ms on some ticks. [Explore the comparisons](research/scaling/README.md#compare-traffic-and-backlog) to see the bursts. A new official hold is needed to measure the score.

In two [paced 30,000-player comparisons](research/scaling/README.md#two-paced-pairs-at-30000) on #18’s seed, the earlier build finished **232 of 12,000 ticks late**. The new build finished **13 late**. Both delivered every tick marker to the in-memory decoder. With fixed admission on this seed, peak IPv4 demand rose from 38.31 to 39.45 Gbit/s. These timings include the simulated clients and exclude the kernel and network.

The [paced sweep through 44,000](research/scaling/README.md#from-30000-to-44000-on-the-same-clock) shows where bandwidth becomes limiting. At **32,000** on the same route, the server finished 99% of ticks within 33.8 ms, yet the busiest second needed **45.0 Gbit/s**. The decoder ran in memory. On a constant 40 Gbit/s link, the queue would have grown to one second.

In [four matched five-minute holds with 5,000 live clients](research/scaling/README.md#two-runs-per-build-at-5000), the new server passed twice and the earlier build passed once. Mean bytes per player per second fell **7.1%**. All four runs passed every visibility and movement check. The server and referee shared four CPU cores.

The [stock local ramp](research/scaling/README.md#five-minute-confirmation-at-5000) reached **5,000 players** and a fresh five-minute hold confirmed it at 34 / 66 ms p95 / p99 jitter. In a [separate five-minute hold](research/scaling/README.md#collecting-input-before-the-tick-at-5500) with gradual admission and early inline receive, **5,500 players** passed at 42 / 87 ms. Both holds had 100% visibility and zero missed ticks. The server and referee shared the same four CPUs. A previous 5,500 run without early receive failed at 61 / 144 ms.

At [**5,600 players**](research/scaling/README.md#four-routes-at-5600), 3 of 8 five-minute holds passed after gradual admission on the same four CPUs. The lowest passing p99 was 28 ms with 4 workers and 6 referee threads on seed 188726638. All eight holds had 100% visibility, zero missed ticks and zero drops.

At [**5,750 players**](research/scaling/README.md#batch-scheduling-at-5750), 1 of 3 fresh five-minute holds passed with Linux batch scheduling on the server. Seed 188726638 saw 34 / 58 ms jitter, 75 / 87 ms input latency and 100% visibility. The other two runs missed the jitter limits. These local results depend on competition for the same four CPUs.

On [thirteen stops](research/scaling/quays.md#five-minutes-on-four-shared-cpus), the round-platform pilot passed a five-minute hold at **5,850 players** with 25 / 40 ms jitter. The seven holds on the first quays layout at 5,850–6,250 all failed on jitter. They recorded zero missed ticks and drops, and all 171,383,772 visibility checks passed. Both programs shared four local CPUs.

In [twelve shorter UDP runs](research/scaling/quays.md#two-minutes-at-6000-players), **6,000 clients passed twice** after instant admission. Both 120-second passes used shorter Linux time slices. Jitter was 31 / 55 and 33 / 45 ms. Nine trials failed and one was void. The default scheduler settings are unchanged.

On the revised map, one [two-minute trial](research/scaling/quays.md#checking-the-revised-quays-over-udp) with 6,000 clients passed at 47 / 64 ms jitter. The repeat failed. None of sixteen five-minute trials on these two layouts passed. The referee voided two and failed the rest.

Across [five seeds at 30,000 players](research/scaling/quays.md#how-the-bends-affect-arrivals), the revised quays cut the mean of the five peak IPv4 rates to **31.17 Gbit/s**. The first thirteen-stop layout needed 36.06 and the earlier sixteen-stop floor needed 46.58. All 11,997 chasers reached each stop. Each replay delivered 180 million tick endings in memory.

[Traffic chart](research/scaling/load.svg) · [Interactive chart and archived data](research/scaling/README.md#compare-traffic-and-backlog) · [Live referee checks](research/scaling/README.md#live-checks-on-the-shared-host) · [30,000 and 32,000-player trials](research/scaling/README.md#bandwidth-at-30000-and-32000)

Poker settlement runs on the simulation thread once per table decision. Occupied tables receive a one-second deadline check. A command has an 11-byte application payload and changed tables send a private 56-byte state payload per seat. Both poker variants share that rules engine. Blackjack takes a six-byte decision and returns a private 64-byte snapshot on the same reliable path. Only revealed cards leave the server. Blackjack adds no periodic table updates. The WebRTC gateway has no wallet, cards or route to that engine. [Poker evaluation](poker.nelua) · [Table rules](tables.nelua) · [Room and transport implementation](server.nelua)

Arena input and state use reliable game extensions `0xAC` and `0xAD` on the existing bridge. The server pairs exact room names, annexes, landings, rings and stakes, holds the two wagers and settles the round once. It simulates movement, cover, aim, projectiles and health at 20 Hz. Duelists receive a private 48-byte state payload at 10 Hz. The extraction district uses 60 bytes. A hunt adds eight bytes for each live mob, up to 156 bytes for twelve. Only enrolled passengers receive these updates. An empty list costs a single check per tick. [Server simulation](arena.h) · [Weapon definitions](arsenal.h) · [Three-browser check](checks/arena.mjs)

## Independent WebRTC deployment

For a non-challenge deployment, run the same game and bridge plus the standalone location gateway. Build the gateway with Go and the pinned Pion modules. Point `-ice` at an IPv4 address reachable by your browsers. Keep the signaling HTTP listener behind a same-tailnet HTTPS proxy.

```sh
(cd presence && go build -mod=readonly -trimpath -o ../build/lobby-gateway .)
./build/lobby-gateway -listen 127.0.0.1:8098 -ice 100.64.0.42:19097 \
  -origin https://casino.example:8097
```

In the **deployed copy** of `web/deployment.json`, set `{"location":"webrtc","gateways":["https://casino.example:8098/"]}`. Use the actual tailnet DNS name and address. Comma-separate allowed browser origins when exposing more than one port. The browser signals via HTTPS, then sends four-byte direction updates on an unordered WebRTC data channel with zero retransmissions. The gateway simulates movement at 10 Hz, expires stale directions after 350 ms, and builds a 9 + 8N byte absolute snapshot once per occupied landing (5 + 8N for legacy clients). Each room fits 32 passengers. New arrivals fill another room when one is full. Each gateway has a configurable peer limit. Identical room names choose the same gateway from a consistently ordered endpoint list. Snapshots reach clients directly over DTLS/SCTP/UDP. The game socket stays connected through a location outage.

The optional deployment supports numbered salons up to 999,999,999,999,999,999. The directory and mirror doors switch the presence connection while the table socket and chip rack stay live. A shareable room address identifies its salon, physical annex, gateway and signed stair-crossing count. Each full 32-passenger room spills into another annex. An exact link to a full annex offers the next available one. Gateway capacity is finite and configurable. The challenge maps its 625 salons onto physical 400-unit squares and walks the authoritative player to a selected address. [Independent gateway](presence/main.go) · [Room addressing](web/rooms.js)

A plain core USE chooses the nearest eligible visible passenger within 150 units. The server identifies both participants privately in each recipient’s tick. The self flags can point to an exact player ID in the same datagram, patch the recipient’s own ID or identify a member of staff. A longer ID patch costs a four- to seven-byte frame including framing.

The browser sends an explicit aim immediately before USE. For an accepted aim the server sends the original 12-byte `0xA5` receipt with the sender, recipient and tick on the reliable stream to each participant. A lost snapshot can no longer swallow the coin toss. The reliable window suppresses duplicate receipts and the self flags stay clear of tip data for this toss. For staff it checks the target against the same WAD roster as the gateway, validates range and acknowledges the gratuity. Each member of staff has a line of their own. An empty toss lands on the deck. WebRTC carries targeting and a 9-byte gratuity event locally. The browser advertises the `tips-v1` protocol on its ordered `chat-v1` channel. A one-byte `0xF1` reply confirms support. Targeting then uses this channel and the gateway picks the delivery channel separately for each recipient. Older peers keep the original unordered `lobby-v1` route. Seated browsers discard late effects. The gateway receives a versioned availability flag, with periodic refresh for packet loss.

Floor speech reaches passengers within 150 units on the same landing. Tournament and duel opponents can talk across their table even if they boarded in different salons. A line allows 120 UTF-8 bytes. Each passenger can send once every two seconds. The HUD keeps the last 32 lines.

The official bridge carries reliable `0xAA` requests (scope byte followed by text) and `0xAB` deliveries (scope, little-endian sender ID, one-byte name length, alias, text). Scope 0 addresses the promenade and scope 1 addresses the sender’s current table. In WebRTC deployment, floor speech travels over the ordered, reliable `chat-v1` channel on the same peer connection as lobby movement. The gateway uses its own room, annex, landing and seat state. The game server routes table speech in both deployments.

Parlor rounds use one optional reliable `0xAE` request with a session sequence, game, bet and optional stake. The six-byte legacy payload stakes one chip. The `0xAF` reply carries the draw and payout multiplier. The server debits and credits the existing rack once and sends its balance through the usual `0xA1` update. A private `0xB0` request equips a captured card or reclaims its case. `0xB1` returns the owner’s 122-byte collection after a capture, equipment change, reclaim or earned XP. Card cases allocate on the first win.

## Reproducing checks

```sh
mkdir -p build
gcc -std=gnu11 -O3 -ffp-contract=off -Wall -Wextra -Werror checks/row-spans.c -o build/check-rows
./build/check-rows
gcc -std=gnu11 -O3 -pthread -Wall -Wextra -Werror checks/udp-input.c linux.c -lcrypto -lm -o build/check-input
FANOUT_WORKERS=4 FANOUT_RECEIVERS=0 ./build/check-input
FANOUT_WORKERS=3 FANOUT_RECEIVERS=0 FANOUT_ADVANCE_US=10500 ./build/check-input
FANOUT_WORKERS=4 FANOUT_RECEIVERS=2 ./build/check-input
gcc -std=gnu11 -O3 -pthread -Wall -Wextra -Werror checks/udp-output.c -lcrypto -lm -o build/check-output
./build/check-output
gcc -std=gnu11 -O3 -pthread -Wall -Wextra -Werror checks/async-rows.c -lcrypto -lm -o build/check-async
for n in 1 3 7 16; do ./build/check-async "$n"; done
# Optional Linux queue checks need classic socket filter support and free loopback ports.
gcc -std=gnu11 -O3 -pthread -Wall -Wextra -Werror checks/tx-queues.c -lcrypto -lm -o build/check-queues
for q in 0 2 4 8 16; do FANOUT_TX_QUEUES=$q ./build/check-queues; done
FANOUT_TX_QUEUES=4 ./build/check-queues rollback
gcc -std=c11 -O2 -Wall -Wextra -Werror checks/columns.c -o build/check-columns
./build/check-columns
gcc -std=c11 -O2 -Wall -Wextra -Werror checks/overdraw.c -o build/check-overdraw
./build/check-overdraw
gcc -std=c11 -O2 -Wall -Wextra -Werror checks/crowd.c -o build/check-crowd
./build/check-crowd
python3 -B checks/irradiance.py
node checks/glass.mjs
node checks/deck.mjs
gcc -std=gnu11 -O2 -Wall -Wextra -Werror checks/quays.c -lm -o build/check-quays
./build/check-quays
node checks/tip-flags.mjs
# Offline checks of the reliable sender and visibility index after ./build.sh
"${NELUA:-nelua}" --no-cache --release --cc=gcc --print-code server.nelua > build/reliable-server.c
gcc -std=gnu11 -I. -O1 -fwrapv -fno-strict-aliasing -ffp-contract=off \
  checks/reliable-store.c build/linux.o -pthread -lcrypto -lm -o build/reliable-store
./build/reliable-store
gcc -std=gnu11 -I. -O1 -fwrapv -fno-strict-aliasing -ffp-contract=off \
  checks/visibility.c build/linux.o -pthread -lcrypto -lm -o build/visibility
./build/visibility
# Against a fresh server so both guests board together
python3 -B checks/reliable-window.py 127.0.0.1 7000
nelua --release checks/rules.nelua
gcc -std=c11 -O2 -ffp-contract=off checks/terrain.c -lm -o build/check-terrain
./build/check-terrain
python3 -B research/scaling/quays.py
node checks/boardwalk.mjs
node checks/tournament.mjs http://127.0.0.1:8090/
node checks/cashiers.mjs http://127.0.0.1:8090/
node checks/boardwalk.mjs http://127.0.0.1:8090/
```

The graphics checks use headless Chromium. Set `CASINO_VULKAN=1` to run the engine and splat checks on a native Vulkan device. The WebGPU tests use SwiftShader by default.

With Playwright Core and Chromium installed, the optional two-browser check takes one or more game URLs. Set `CHROME_BIN` if Chromium is installed separately. It checks two-way tipping, UTF-8 chat and keyboard focus, privacy at the table, and a real hand. In WebRTC mode it also checks room travel, play through a gateway interruption, and return to the same salon on reload.

```sh
node checks/solo-simulation.mjs
node checks/trace.mjs
node checks/pilot.mjs http://127.0.0.1:8090/
node checks/compare.mjs
node checks/lantern.mjs http://127.0.0.1:8090/ webgl2
node checks/lantern.mjs http://127.0.0.1:8090/ webgpu
node checks/lantern.mjs http://127.0.0.1:8090/ classic
node checks/carrier.mjs http://127.0.0.1:8090/ webgl2
node checks/carrier.mjs http://127.0.0.1:8090/ webgpu
node checks/lighting.mjs http://127.0.0.1:8090/ webgl2
node checks/lighting.mjs http://127.0.0.1:8090/ webgpu
node checks/waterline.mjs http://127.0.0.1:8090/
node checks/pavilions.mjs http://127.0.0.1:8090/
node checks/vistas.mjs http://127.0.0.1:8090/
node checks/varnish.mjs http://127.0.0.1:8090/
node checks/relief.mjs http://127.0.0.1:8090/
node checks/marquetry.mjs http://127.0.0.1:8090/
node checks/table-worlds.mjs http://127.0.0.1:8090/ webgl2
node checks/table-worlds.mjs http://127.0.0.1:8090/ webgpu
node checks/build-deck.mjs http://127.0.0.1:8090/
node checks/deck-fallback.mjs http://127.0.0.1:8090/
node checks/duke-portals.mjs http://127.0.0.1:8090/
node checks/arena.mjs http://127.0.0.1:8090/
QUAY_RENDERER=splat node checks/quays.mjs http://127.0.0.1:8090/
node checks/solo.mjs http://127.0.0.1:8090/
RING_GRAPHICS=webgpu RING_DPR=2 node checks/solo.mjs http://127.0.0.1:8090/
RING_GRAPHICS=webgl2 RING_NATIVE_ART=1 node checks/solo.mjs http://127.0.0.1:8090/
node checks/menu.mjs http://127.0.0.1:8090/
node checks/promenade.mjs http://127.0.0.1:8090/
node checks/crowd.mjs http://127.0.0.1:8090/
node checks/polish.mjs http://127.0.0.1:8090/
node checks/arena-reflections.mjs http://127.0.0.1:8090/
node checks/doom-multiplayer.mjs http://127.0.0.1:8090/ /tmp/hellcasino-proof
REQUIRE_SPLATS=webgpu node checks/doom-multiplayer.mjs http://127.0.0.1:8090/ /tmp/hellcasino-glass
# With WebGPU, compare asynchronous and direct path tracing during live play.
TRACE_THREAD=worker node checks/doom-multiplayer.mjs http://127.0.0.1:8090/
TRACE_THREAD=main node checks/doom-multiplayer.mjs http://127.0.0.1:8090/
# On a copy configured for WebRTC, also test with lost movement-channel tips and a mixed pair.
RTC_TIPS=reliable REQUIRE_SPLATS=webgl2 node checks/doom-multiplayer.mjs http://127.0.0.1:8090/
RTC_TIPS=mixed node checks/doom-multiplayer.mjs http://127.0.0.1:8090/
node checks/passage.mjs http://127.0.0.1:8090/
node checks/revue.mjs http://127.0.0.1:8090/ all
REVUE_GRAPHICS=webgl2 node checks/revue.mjs http://127.0.0.1:8090/ all
REVUE_GRAPHICS=webgpu node checks/revue.mjs http://127.0.0.1:8090/ all
node checks/instruments.mjs http://127.0.0.1:8090/ webgl2
node checks/instruments.mjs http://127.0.0.1:8090/ webgpu
node checks/widow.mjs http://127.0.0.1:8090/
node checks/parlors.mjs http://127.0.0.1:8090/
node checks/parlors.mjs http://127.0.0.1:8090/ webgl2
node checks/parlors.mjs http://127.0.0.1:8090/ webgpu
node checks/croupier.mjs http://127.0.0.1:8090/ webgl2
node checks/croupier.mjs http://127.0.0.1:8090/ webgpu
node checks/album.mjs http://127.0.0.1:8090/ webgl2
node checks/album.mjs http://127.0.0.1:8090/ webgpu
node checks/fittings.mjs http://127.0.0.1:8090/ webgl2
node checks/fittings.mjs http://127.0.0.1:8090/ webgpu
node checks/frame-pacing.mjs https://your-webrtc-deployment.example/ auto
node checks/staircase.mjs https://your-webrtc-deployment.example/
```

The deck check traverses the binary BSP and verifies all three table sectors and the passage anchors. The rules check enumerates all 2,598,960 five-card hands and plays 128 poker runs and 2,048 seeded blackjack runs. It checks each poker oath, all four keepsakes, changing house laws, and single settlement. The tournament check uses four real WebSocket/UDP sessions at each table, plays a hand, applies simultaneous upgrades and settles a tournament after a disconnect. For the quays, run `node checks/quays.mjs <hosted-game-url>` with the salon location gateway active. Two guests wager, capture a card, extract freight and verify the wallet after a hunt. For performance, the official referee judges five-minute holds. The accompanying shootout records the earlier server implementations and the separately tested production rendering codec. [Server shootout](research/shootout/README.md) · [Fanout measurements and capacity model](research/fanout/README.md)
