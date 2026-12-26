# The Leviathan expedition

With fewer than 2,152 players online, start in Ternhaven and meet the village head before casting from the pier. With 2,152 or more already online, you can start anywhere on land or water. Walking into water launches a skiff. If you start far from town, stop your skiff, contact Old Tern by radio and fish from the boat. After the first report, visit the market for a level 2 blank. This also unlocks practice diving. Use the chart to select a school. The compass leads to its landing, then to the teacher.

## What qualifies

Complete the first three lessons at two different schools for two seals. At one of those schools, finish chapters 4 and 5 and then defeat its guardian. Chapter 4 requires a successful application of the signature technique in three separate qualifying catches, plus a local objective. Chapter 5 offers two ways to earn four marks. Land the named rare specimen for all four, or earn a mark per flawless local win of at least 250 lb. The equipment objective also applies.

The server validates the following requirements for every cast and join. Each row also requires a personal landing in every previous band. Either species counts. Look under **I → Quests** for the expedition, **K** for technique proficiency and **I → Angler** for breakthroughs.

| Fishing ground | Rank | Blank / line | Seals | Techniques at 10 XP | Guardian wins |
|---|---|---|---|---|---|
| Sunlit shelf | Apprentice | 3 / 2 | 1 | 0 | 0 |
| Kelp gardens | Adept | 4 / 3 | 1 | 1 | 0 |
| Twilight reef | Master | 4 / 4 | 2 | 2 | 0 |
| Abyssal basin | Master | 5 / 4 | 2 | 2 | 1 |
| Leviathan lair | Grandmaster | 5 / 4 | 2 | 2 | 1 |

Grandmaster requires 1,600 XP and a qualifying catch of at least 3,000 lb. The outer four zones can supply experience and practice before the final breakthrough. The lair has five phases with 32, 40, 52, 64 and 48 stamina. The owner needs a controlled Reel to finish.

## The workshop

| New level | Coins | Materials | Additional requirement | Quality for extra blank power |
|---|---|---|---|---|
| 2 | 0 | 1 | — | Any successful check |
| 3 | 120 | 6 | — | 85 |
| 4 | 500 | 16 | First lesson | 110 |
| 5 | 1,300 | 32 | First seal | 125 |

A complete level 5 blank and level 4 line cost 2,540 coins and 78 materials before rewards. Upgrading both to level 5 costs 3,840 coins and 110 materials. Selling and harvesting compete for the same catch. Ordinary harvests yield one material plus one per complete 200 lb, capped at 12. Regional bosses yield 25 and the Leviathan yields 40.

## Techniques and checks

Success restores 6 base focus below quality 100, 10 from 100 and 15 from 120. Focus attributes add to those values. The schools teach distinct ways to manage a fight. Dragonhook rewards clean streaks, Yin-Yang restores endurance, Jade eases tension and Stormfang spends endurance for stronger hits. Apply techniques in completed catches for proficiency. Multiple activations of the same skill on one fish count once for trial progress.

The two catalogs in `web/expedition.json` and `web/balance.json` are shared between server and browser. Run `node tools/check-balance.mjs` and `cargo test -p tide-server --locked` after changing either.

## Stage 5 refinement economy baseline

All 36 component refinements together cost 21,120 coins, 768 common materials, 336 regional parts and 12 guardian cores (three from each regional guardian). This excludes the initial component craft prices and ordinary blank/line/fitting upgrades. A single component's full refinement costs 880 coins / 32 materials / 14 parts / one core times the rarity factor for the first three resources only. It is intentionally a long-term optional sink, not a required gate to current boss encounters. Qualified crews can earn cores without needing to win ownership of the fish; no core sale or exchange is implemented. The level-3 equipment effects preserve a maximum 164 personal endurance and 100 focus, and do not change base movement or the core protocol. The worst-case modeled inventory snapshot with refinement is 1,288 bytes including framing (1,300-byte limit); the Rust regression covers this bound. Further equipment or economy fields should use a separate compact, change-driven snapshot rather than growing the existing inventory frame. Prices are initial analytical tuning, not a measured completion-time target.

## Mythical equipment

Four mythical recipes together require an additional 10,000 coins, 170 materials, 80 regional parts, eight guardian cores and four Leviathan essence, excluding the prerequisite +3 legendary masterworks. Their benefits are contextual rather than a further global tier of upgrades. New relic state is transmitted separately; the kit tuple still has four slots and one 16-bit ownership mask. The endgame resource requirement is optional and provisional until live testing.

Worst-case modeled inventory size with all four mythical slots active is 1,292 bytes including framing; the separate maximum relic record is 48 bytes including framing. Rust packet-size regressions cover both. No new state is sent on ordinary movement ticks.

## Skiff outfitter economy

All four utilities and three cosmetic trims cost 1,810 coins and 48 materials combined. Utilities cost 1,340 coins and 48 materials; trims cost 470 coins. Only one utility and one trim can be equipped. The five-point sounder bonus changes regional rare-fish selection only in surface water; no extra RNG draw, movement changes or new terrain access. The third recovery use has its ordinary item cost and cannot bypass round limits. The skiff is optional; these purchases are not progression gates. The four-field snapshot is separate from inventory.

The maximum skiff snapshot is 49 bytes including framing. Recovery allowance is personal: joining an angler with a medicine locker does not share the bonus. At maximum Luck and Trophy Chum, the sounder produces 34/28/38% common/uncommon/rare in normal regional waters and 24/30/46% in a rare shoal. It never changes nonregional selection.

### Permanent equipment catalog totals (excluding supplies and travel)

| Equipment collection | Coins | Common materials | Regional parts | Guardian cores | Leviathan essence |
|---|---:|---:|---:|---:|---:|
| Maximum blank and line | 3,840 | 110 | 0 | 0 | 0 |
| All four fittings | 600 | 24 | 20 | 0 | 0 |
| Twelve base components | 6,360 | 179 | 72 | 0 | 0 |
| All 36 refinements | 21,120 | 768 | 336 | 12 | 0 |
| Four mythical artifacts | 10,000 | 170 | 80 | 8 | 4 |
| Seven skiff items | 1,810 | 48 | 0 | 0 | 0 |
| **Total** | **43,730** | **1,299** | **508** | **20** | **4** |

These are catalog-derived collection costs, not a recommended mandatory progression path. Maxing one build costs much less. Live economy and multiplayer acceptance still require measurement.

## Stage 6 tide ecology baseline

Tide specimens substitute floor(band probability / 3) percentage points inside the relevant rarity band (normal rare ebb tide: 2 of the original 7 percentage points). Bait and Luck scale the substitution. For a given cast seed, weight, value, pulls and RNG draw count are unchanged. School quest families and reward scales are preserved. Each specimen has separate first-discovery XP. The new ecology mask does not enlarge inventory. Tide windows use server ticks, not decorative weather.
