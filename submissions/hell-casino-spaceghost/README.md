# Hell Casino

A Mississippi palace packet is taking on passengers in 1878. Choose **New Game** at the skull cursor to board on foot and follow the runner between II and III. A recorded multiplayer run plays behind the menu. **Watch Demo** opens the view across the entire screen. The grand stair climbs again every time it reaches the landing. A vampire maître d’hôtel, a horned porter, a skeleton waiter and Madame Celeste attend the tables and promenades. The client runs the original Doom renderer at 640 × 400, with James Randall’s WebGPU path tracer on supported browsers. [The WAD, engine and multiplayer proof](doom/README.md)

| Control | Action |
| --- | --- |
| ↑ / ↓, Enter, Esc | Choose a menu item, enter it, or go back. During a visit, Esc opens the main menu and **Resume Game** returns to the same session. |
| T or Chat | Speak to nearby passengers on your landing. During a poker hand, speak privately to your opponent. Enter sends and Esc returns to play. |
| G at a revue instrument | Play the act. Tap the instrument or use 1, 2 and 3. Choose **Tip a partner** to invite a passenger standing at the same stop. The **Revue** playbill gives walking directions. |
| WASD or on-screen arrows | Walk. Drag to look around in first person. Q and X turn in steps. |
| E at the Widow’s table | Buy in for five play chips and choose your first keepsake. H hits, S stands, X snips with the shears, and 1 or 2 chooses a reflection. |
| Click a poker table sign, then E or **Sit down** | Walk to the table and take a seat. Choose the house, a duel or a tournament. |
| Space, F, or a click on a passenger | Toss a house coin to the person you aim at, including the staff. Watch it arc to their hand. The gratuity leaves both play-chip racks intact. |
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

Sixteen UDP ports share the simulation. A worker owns a port’s recipients while building their snapshots. On Linux with at least three available CPUs, a bounded queue lets senders deliver completed snapshots as the next ones are built. Each port keeps its transmit order. The server uses recvmmsg, sendmmsg and UDP segmentation when the route supports it. `FANOUT_WORKERS` and `FANOUT_SENDERS` can override the CPU-affinity defaults. Zero senders selects inline delivery. The session table holds 65,536 identities. On commit `13822c0`, the official AWS benchmark held **20,500 players for five minutes** with 99 ms p99 tick jitter and zero disconnects. [Official benchmark](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7577537204) · [Capacity tests and reproduction](research/scaling/README.md)

Poker settlement runs on the simulation thread once per table decision. Occupied tables receive a one-second deadline check. A command has an 11-byte application payload and changed tables send a private 56-byte state payload per seat. Both poker variants share that rules engine. Blackjack takes a six-byte decision and returns a private 64-byte snapshot on the same reliable path. Only revealed cards leave the server. Blackjack adds no periodic table updates. The WebRTC gateway has no wallet, cards or route to that engine. [Poker evaluation](poker.nelua) · [Table rules](tables.nelua) · [Room and transport implementation](server.nelua)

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

## Reproducing checks

```sh
node checks/deck.mjs
node checks/tip-flags.mjs
nelua --release checks/rules.nelua
gcc -std=c11 -O2 -ffp-contract=off checks/terrain.c -lm -o build/check-terrain
./build/check-terrain
node checks/tournament.mjs http://127.0.0.1:8090/
node checks/cashiers.mjs http://127.0.0.1:8090/
```

With Playwright Core and Chromium installed, the optional two-browser check takes one or more game URLs. Set `CHROME_BIN` if Chromium is installed separately. It checks two-way tipping, UTF-8 chat and keyboard focus, privacy at the table, and a real hand. In WebRTC mode it also checks room travel, play through a gateway interruption, and return to the same salon on reload.

```sh
node checks/menu.mjs http://127.0.0.1:8090/
node checks/promenade.mjs http://127.0.0.1:8090/
node checks/doom-multiplayer.mjs http://127.0.0.1:8090/ /tmp/hellcasino-proof
node checks/passage.mjs http://127.0.0.1:8090/
node checks/revue.mjs http://127.0.0.1:8090/ all
node checks/widow.mjs http://127.0.0.1:8090/
node checks/frame-pacing.mjs https://your-webrtc-deployment.example/ auto
node checks/staircase.mjs https://your-webrtc-deployment.example/
```

The deck check traverses the binary BSP and verifies all three table sectors and the passage anchors. The rules check enumerates all 2,598,960 five-card hands and plays 128 poker runs and 2,048 seeded blackjack runs. It checks each poker oath, all four keepsakes, changing house laws, and single settlement. The tournament check uses four real WebSocket/UDP sessions at each table, plays a hand, applies simultaneous upgrades and settles a tournament after a disconnect. For performance, the official referee judges five-minute holds. The accompanying shootout records the earlier server implementations and the separately tested production rendering codec. [Server shootout](research/shootout/README.md) · [Fanout measurements and capacity model](research/fanout/README.md)
