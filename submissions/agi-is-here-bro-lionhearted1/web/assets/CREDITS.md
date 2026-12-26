# Asset credits

Every asset: source, author, licence. The asset build scripts named below (`build_*.py`) live on the project's art branch; this folder ships only their output. CC0 packs need no licence file; their pages are linked. Third-party items keep their own licences; anything marked "not MIT" is excluded from the MIT licence in `LICENSE`.

| Asset | Source | Author | Licence |
|---|---|---|---|
| Ground tiles, roads (re-coloured curbs/dashes), sidewalks, houses, shops, characters, lamp, bin, icons in `atlas.png` | Kenney **Tiny City** 1.0, https://kenney.nl/assets/tiny-city | Kenney (www.kenney.nl) | CC0 1.0 |
| Grass, trees, bushes, houses, coin/target/sign icons in `atlas.png` | Kenney **Tiny Town**, https://kenney.nl/assets/tiny-town | Kenney (www.kenney.nl) | CC0 1.0 |
| People in all scenes (`p0`-`p3` frames in `atlas.png`): Boy, Villager3, Woman, Villager4 walk/jump sheets, clothes recoloured into the 5 rank outfits and snapped to the Kenney palette | Ninja Adventure asset pack, https://pixel-boy.itch.io/ninja-adventure-asset-pack (character sheets only) | Pixel-Boy and AAA | CC0 1.0 |
| Player looks (`people.png`, built by `build_looks.py`): 21 character sheets and their Faceset portraits (Boy, Villager-Villager5, Village6, Woman, OldMan, OldWoman, Princess, Hunter, Cavegirl, Cavegirl2, Master, Eskimo, Monk, FighterRed, FighterWhite, Vampire, SorcererBlack), clothes recoloured into the rank outfits, skin and hair recoloured at load time, snapped to the Kenney palette | Ninja Adventure asset pack (Actor/Character) | Pixel-Boy and AAA | CC0 1.0 |
| Vehicles (`vehicles.png`, built by `build_vehicles.py`): cars (incl. sports and gold supercar, door-open frames), taxi, robotaxi, van, food truck, bus, limo, scooter in 4 directions; aircraft (drone, prop plane, helicopter, bizjet, blimp) in 8 headings with shadows; drawn in code in the Kenney palette | this project | this project | MIT (ours) |
| Pixel fonts `fonts/pixel.*`, `fonts/mini.*` (baked to bitmap fonts by `build_fonts.py`) and the TTFs | Kenney Fonts, https://kenney.nl/assets/kenney-fonts | Kenney (www.kenney.nl) | CC0 1.0 |
| HUD icons, emote bubbles, HQ turf cards, tablet bezel (`ui/`, built by `build_ui.py`): Ninja Adventure items and emote bubbles snapped to the Kenney palette, Kenney tiles, plus shapes drawn in that palette (desk, padlock, badges, arrows, ticker marks, GPU LEDs, turf interiors) | Ninja Adventure (Items, Ui), Kenney Tiny Town/City; drawn parts ours | Pixel-Boy and AAA; Kenney; this project | CC0 1.0 / MIT (ours) |
| Code-drawn textures (shadow, puff, glow, colour grade), Pitch and Poach scene sets, Demo Day venue placeholder | `render/*.js` | this project | MIT (ours) |
| Tutorial clips and poster frames (`tutorial/*.mp4`, `tutorial/*.jpg`): short screen recordings of this game played on the real client and server, cut and encoded with ffmpeg; they show the art credited above. Start-screen jokes and parody disclaimer (`loading_screen.json`). The start screen's runner (`ui/boot_runner.png`) is the starting character's four run frames copied out of `atlas.png` (Ninja Adventure, Pixel-Boy and AAA, CC0 1.0) so it shows before the atlas loads | recorded from this game | this project | MIT (ours); the art in them keeps the licences above |
| UI sounds (`sfx/ui/*.wav`, listed in `sfx/ui/sounds.json`): 33 blips, chimes and transition stings synthesized in code (pulse, stepped wave and noise channels), no samples, our own tunes | `build_sfx.py` | this project | MIT (ours) |
| City music (`music/city/*.mp3`, 11 tracks) and vehicle sounds (`sfx/vehicles/*.wav`) | synthesized in code from note scripts (`build_music.py`, `build_vehicle_sfx.py`), no samples | this project | MIT (ours) |
| Poach mini-game music (`music/poach/funny-game.mp3`): "Funny Bouncy Cartoon Mischief" | Pixabay, https://pixabay.com/music/cartoons-funny-bouncy-cartoon-mischief-578469/ | the track's Pixabay author | Pixabay Content License (not MIT) |
| Crowd cheer (`sfx/crowd/cheer.mp3`): a pitch or duel starts | Pixabay, https://pixabay.com/users/storegraphic-49061086/ | storegraphic | Pixabay Content License (not MIT) |
| Crowd boo (`sfx/crowd/boo.mp3`): a flopped pitch, a lost duel | Pixabay, https://pixabay.com/users/dragon-studio-38165424/ | dragon-studio | Pixabay Content License (not MIT) |
| Crowd shocked (`sfx/crowd/shocked.mp3`): outside the green, a typo, falling behind | Pixabay, https://pixabay.com/users/freesound_community-46691455/ | freesound_community | Pixabay Content License (not MIT) |
| Crowd yeah (`sfx/crowd/yeahh.mp3`): wins, closes, taking the lead | Pixabay, https://pixabay.com/sound-effects/people-crowd-cheering-sound-effect-258730/ | not listed on Pixabay | Pixabay Content License (not MIT) |
| Meme emotes (`memes_custom/*.png`, built into `memes.png`, `memes_hd.png` and `memes.json` by the art branch's `build_memes.py`) | hand-drawn for this project | this project | MIT (ours) |
| Game library `lib/phaser.min.js` (Phaser 3.90.0) | https://phaser.io (licence in `lib/PHASER-LICENSE.txt`) | Richard Davey, Phaser Studio Inc. | MIT |
| Chart library `lib/lightweight-charts.standalone.production.js` | Lightweight Charts, https://github.com/tradingview/lightweight-charts (licence in `lib/LIGHTWEIGHT-CHARTS-LICENSE.txt`) | TradingView, Inc. (https://www.tradingview.com; the in-chart logo is turned off, so this is the attribution) | Apache-2.0 |

`atlas.png`, `atlas.json` and `catalog.json` are produced by `build_atlas.py` by the art build scripts from the original packs (the scripts and packs are kept on the project's art branch, not in this submission):
buildings are composed from pack tiles into whole footprints; glass, stone and dark facades, warm plaza paving and
darker tree crowns are palette recolours of pack tiles (only the packs' own colours are used). The fountain, statue,
tents, booths, stage, solar panels, chillers and barriers are drawn by that script in the same palette (ours, MIT).
Ground details (curbs, lane dashes, crosswalks, water, bridges) are painted in code from the same colours.
Characters walk with the sheets' frames; the rank outfits are the recoloured clothes described above.
