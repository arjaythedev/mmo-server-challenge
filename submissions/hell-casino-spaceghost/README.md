# Hell Casino

A Mississippi palace packet is taking on passengers in 1878. Choose **New Game** at the skull cursor to board on foot and follow the runner between II and III. A recorded multiplayer run plays behind the menu. **Watch Demo** opens the view across the entire screen. The grand stair climbs again every time it reaches the landing. A vampire maître d’hôtel, a horned porter, a skeleton waiter and Madame Celeste attend the tables and promenades. The client runs the original Doom renderer at 640 × 400, with James Randall’s WebGPU path tracer on supported browsers. [The WAD, engine and multiplayer proof](doom/README.md)

Walk up to a table from any open aisle. The floor opens onto Crown Keep’s sandstone bluff, the Signal Yard’s rain-bright railway or Celeste’s moonlit Winter Garden. Walk around the felt, sit on either side with **E**, and walk away when the hand is over. The passage register can guide you to a chair. [Table worlds](doom/README.md#the-table-worlds)

![Walking from the promenade into the three table worlds and playing a hand](doom/proof/table-walk.gif)

**Passage register → Walk to the Lantern Glass** takes you to the stained-glass stair. The red runner meets the jade runner at the clock, with the riverboat visible through both landings. [The Lantern Glass](doom/README.md#the-lantern-glass)

![Walking through the eleven o’clock arch to the moonlit deck](doom/proof/lantern-crossing.gif)

### The Furnace Club and the Glasshouse

Head aft on the port side for the **Furnace Club**. Beyond the iron doorway, boarders are waiting on Doom’s boiler floor. Head forward to starboard for the **Glasshouse**. Its silver doorway looks onto the lamps of Dead Letter Quay in JFBuild, a port of the Build engine used by Duke Nukem 3D. In Last Lantern, survive a minute or relight three of the four watch lamps. Walk through to play **Boarding Party** or **Last Lantern**. Turning or stepping sideways changes what you can see on the other side. Walk back to the same parlor when you’re ready. The **Engine doorways** register can guide you there.

![Walking from the Furnace Club into Doom and through the Glasshouse doorway into JFBuild](doom/proof/duke-portals.gif)

The parlors have 24 River Bells machines and six tables for single-zero roulette, Over and Under, and High Card. Walk up, press **E** or **Take a seat**, then wager 1, 5, 10 or 25 play chips from your score. The reels, wheel, dice and card faces show the server’s settled outcome. For a duel, ask Isidore or Pearl for the fight card. Both players join the same ring with the same stake. Seated guests can finish their hands in peace.

### The coliseum quays

| Walk through | What pays |
| --- | --- |
| **Bonded Freight** at the Orpheum | Land at one of six berths in a two-player extraction run. Each marked consignment is worth two chips. Carry it to the central lift to bank it. A downed passenger drops their freight for the survivor to recover. |
| **Dead Letter Quay** at Silver Service | Enter a solo zombie hunt with a full life meter and zero buy-in. Three confirmed kills earn one chip, with ten seconds between payouts. Waves grow every twenty seconds. Each gold medicine locker restores up to 25 life once per hunt. Leaving or getting overrun preserves the rack and card case. |

Both districts span 2,048 × 1,536 Doom map units. The freight sheds have terraced loading bays. Iron footbridges cross the flooded slips at Dead Letter Quay. The chart follows your position through each district. Both native renderers share the same cover, guns and scoring server.

Open **Passage register → Captured cards** to equip a card before entering a pit or starting the Midnight Passage. Net parlor wins, winning blackjack hands and completed poker victories against the house or another passenger award cards. The first capture equips itself. A repeat capture, a successful extraction or a paying hunt trains the card by one XP, up to 15. Clubs add damage, diamonds absorb it, hearts restore life, and spades give a quicker stride. Jacks through aces give an extra point of power. The Passage grants one or two extra oil according to card power.

Your browser can reclaim its card case after reconnecting. The server retains up to 4,096 departed cases in memory until it restarts. Each new boarding still starts with the game’s 100-chip rack.

![A captured hand, the freight run, the roulette wheel and the drowned crew on the native quays](doom/proof/coliseum-quays.gif)

To play with a friend, open **Passage register → Invite a friend**. The link includes your current salon and annex. Both browsers need access to the game host.

To tour the whole **Build-engine Hellboat**, open the passage register and choose **Walk to the Build-engine Hellboat**. The starboard gauge board in the paddlewheel gallery opens onto all 1,061 sectors of the packet. The chairs, games and splat scenery work there. Choose **Return to the original deck** in the register to switch back in place. [Build map and screenshot](doom/README.md#the-build-engine-hellboat)

## The fighting rings

Take the **Passage register → Fighting rings** to the Boiler Ring or Moonwake Ring. Open the fight card when you arrive. Two passengers on the same landing choose the same stake. You can play as the Freedoom Marine carrying the Marshal’s shrinker in JFBuild, or take a Doom super shotgun onto the moon deck as the Marshal. Each player can switch character, weapon and engine view during the bout.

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

Walk the moonlight promenade for a view over the gunwale. Taking the same stair brings friends to the same landing, and walking it in reverse brings them back. The four invitations in a Midnight Passage vary each run. Find the purser by the bell, visit the hosts on your card and spend lamp oil for three seals. Their other offers range from a sure dance for two seals to a double-or-nothing encore. Carry the key to Cabin Zero. Its trunk offers a silver palisade for two center defenses or a signet for one rank of guards in the next game against the house.

**The Midnight Revue** has four walk-up acts. Answer the pianist’s melody at the Orpheum. Catch three ghost lights as they rise through the reeds in the Heron Conservatory. Throw the Paddlewheel Gallery’s steam lever on both strokes. Steer between the pilothouse lanterns before the sandbars reach your bow. A returned tip within eight seconds lets both passengers sign a duet at the same act. Four stamps let you call the **Belle of Yesterday** alongside the moonlight promenade. She stays in sight after you put down the playbill. Two passengers can also exchange tips at the rail to bring her alongside them for a minute, on any playbill. A fresh bill deals another tune and river channel. This browser keeps your playbill between visits. The four painted instruments load as they come into view. Calling the Belle loads her portrait. The duet uses the same witnessed tip as the rest of the promenade.

The playbill saves cosmetic stamps in this browser across reloads and tabs. The Doom and WebGPU views project the animated instruments onto the WAD landmarks and the packet onto its river sector. The duet uses the two real passenger tip events already validated by the challenge server or the WebRTC lobby gateway. [Solo and two-passenger browser check](checks/revue.mjs)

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

Open `http://127.0.0.1:8090`. The browser uses the official bridge. The chip cart visits nine public cashier exchanges on one continuous 10,000-unit map. Boarding parties of up to twelve meet at reception desks within 3,500 units of the current cart. Each desk receives one party before the next round begins. Open the **Passage register** and choose **Walk to the chip cart** to follow its live HOTSPOT. At any exchange you can step onto its cashier platform and back down. The entire floor is walkable. Nearby guests see one another across platforms, salons and UDP ports. All humans and bots use the same build, rules, extensions and UDP transport. [Frozen challenge rules](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/docs/CORE.md)

## Game and network architecture

The challenge runs at 20 Hz. Every passenger receives a TICK_END every 50 ms. Positions within 50 units update every tick, and other visible passengers update at least every four ticks. The browser renders at its own frame rate. The server indexes exact positions in 32-unit cells and encodes each passenger’s 13-byte STATE row once per tick. It surveys one quarter of viewers per tick, uses the permitted 150-unit exit radius and copies contiguous rows into the wire format. Each occupied cell records the actual bounds of its passengers. Five ticks of shared positions let a worker determine when everyone in a cell was inside the previous survey. New arrivals get reliable names before their first positions.

Sixteen UDP ports share the simulation. A worker owns a port’s recipients while building their snapshots. On Linux with at least three available CPUs, a bounded queue lets senders deliver completed snapshots as the next ones are built. Each port keeps its transmit order. The server uses recvmmsg, sendmmsg and UDP segmentation when the route supports it. `FANOUT_WORKERS` and `FANOUT_SENDERS` can override the CPU-affinity defaults. Zero senders selects inline delivery. The session table holds 65,536 identities. On commit `979cfe7`, the official AWS benchmark held **22,000 players for five minutes** with 23 ms p99 tick jitter, 100% measured visibility and zero drops. [Official benchmark](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7614875573) · [Capacity tests and reproduction](research/scaling/README.md)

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

A plain core USE chooses the nearest eligible visible passenger within 150 units. The browser sends an explicit aim immediately before USE. For passenger tips the server privately identifies the other participant in each recipient’s own tick. The game-defined self flags can point to an exact player ID in the same datagram, patch the recipient’s own ID or identify a member of staff. A longer ID patch costs a four- to seven-byte frame including framing. The browser also accepts the original 12-byte tip payload. For staff it checks the target against the same WAD roster as the gateway, validates range and acknowledges the gratuity. Each member of staff has a line of their own. An empty toss lands on the deck. WebRTC carries targeting and a 9-byte gratuity event locally. Seated browsers discard late effects. The gateway receives a versioned availability flag, with periodic refresh for packet loss.

Floor speech reaches passengers within 150 units on the same landing. Tournament and duel opponents can talk across their table even if they boarded in different salons. A line allows 120 UTF-8 bytes. Each passenger can send once every two seconds. The HUD keeps the last 32 lines.

The official bridge carries reliable `0xAA` requests (scope byte followed by text) and `0xAB` deliveries (scope, little-endian sender ID, one-byte name length, alias, text). Scope 0 addresses the promenade and scope 1 addresses the sender’s current table. In WebRTC deployment, floor speech travels over the ordered, reliable `chat-v1` channel on the same peer connection as lobby movement. The gateway uses its own room, annex, landing and seat state. The game server routes table speech in both deployments.

Parlor rounds use one optional reliable `0xAE` request with a session sequence, game, bet and optional stake. The six-byte legacy payload stakes one chip. The `0xAF` reply carries the draw and payout multiplier. The server debits and credits the existing rack once and sends its balance through the usual `0xA1` update. A private `0xB0` request equips a captured card or reclaims its case. `0xB1` returns the owner’s 122-byte collection after a capture, equipment change, reclaim or earned XP. Card cases allocate on the first win.

## Reproducing checks

```sh
node checks/deck.mjs
gcc -std=gnu11 -O2 -Wall -Wextra -Werror checks/quays.c -lm -o build/check-quays
./build/check-quays
node checks/tip-flags.mjs
nelua --release checks/rules.nelua
gcc -std=c11 -O2 -ffp-contract=off checks/terrain.c -lm -o build/check-terrain
./build/check-terrain
node checks/tournament.mjs http://127.0.0.1:8090/
node checks/cashiers.mjs http://127.0.0.1:8090/
```

With Playwright Core and Chromium installed, the optional two-browser check takes one or more game URLs. Set `CHROME_BIN` if Chromium is installed separately. It checks two-way tipping, UTF-8 chat and keyboard focus, privacy at the table, and a real hand. In WebRTC mode it also checks room travel, play through a gateway interruption, and return to the same salon on reload.

```sh
node checks/solo-simulation.mjs
node checks/solo.mjs http://127.0.0.1:8090/
node checks/menu.mjs http://127.0.0.1:8090/
node checks/promenade.mjs http://127.0.0.1:8090/
node checks/doom-multiplayer.mjs http://127.0.0.1:8090/ /tmp/hellcasino-proof
node checks/passage.mjs http://127.0.0.1:8090/
node checks/revue.mjs http://127.0.0.1:8090/ all
node checks/widow.mjs http://127.0.0.1:8090/
node checks/parlors.mjs http://127.0.0.1:8090/
node checks/frame-pacing.mjs https://your-webrtc-deployment.example/ auto
node checks/staircase.mjs https://your-webrtc-deployment.example/
```

The deck check traverses the binary BSP and verifies all three table sectors and the passage anchors. The rules check enumerates all 2,598,960 five-card hands and plays 128 poker runs and 2,048 seeded blackjack runs. It checks each poker oath, all four keepsakes, changing house laws, and single settlement. The tournament check uses four real WebSocket/UDP sessions at each table, plays a hand, applies simultaneous upgrades and settles a tournament after a disconnect. For the quays, run `node checks/quays.mjs <hosted-game-url>` with the salon location gateway active. Two guests wager, capture a card, extract freight and verify the wallet after a hunt. For performance, the official referee judges five-minute holds. The accompanying shootout records the earlier server implementations and the separately tested production rendering codec. [Server shootout](research/shootout/README.md) · [Fanout measurements and capacity model](research/fanout/README.md)
