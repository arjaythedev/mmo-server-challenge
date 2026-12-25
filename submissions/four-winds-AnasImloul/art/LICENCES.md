# Art, audio and type credits

## Ninja Adventure

[Pixel-boy](https://pixel-boy.itch.io/) and [AAA](https://www.instagram.com/challenger.aaa/) created the [Ninja Adventure asset pack](https://pixel-boy.itch.io/ninja-adventure-asset-pack). The authors released the pack under [CC0 1.0](free/ninja/LICENSE.txt). Their [original credits](free/ninja/README.md) accompany the source sheets.

| Location | Contents |
| --- | --- |
| `art/free/ninja/Backgrounds/` | Source sheets for the island generator, which also reads the shared flags in `web/src/render/ninja/flags/` |
| `web/src/features/terrain/art/` and `web/src/features/map/chart.png` | Generated terrain, props and the island chart |
| `web/src/render/ninja/` and `web/src/ui/ninja/` | Characters, creatures, effects, interface art and the bitmap display font |
| `web/src/audio/ninja/` | Music and resampled effects with a [copy of CC0](../web/src/audio/ninja/LICENSE.txt) |

The island layout, shrine court drawing code and map overlays are part of Four Winds. The [island generator](../tools/ninja/build.mjs) reads the background sheets directly. The browser loads its own prepared assets from `web/src`.

## Text

Daniel Linssen (Managore) created [m5x7](https://managore.itch.io/m5x7). Four Winds uses `web/src/ui/fonts/m5x7.ttf` for interface and world text. The supplementary glyphs in `web/src/render/marks.png` and the map markers in `web/src/features/map/markers.png` are original artwork.

## Display shaders

Four Winds adapts the sampling code for these two shaders in `web/src/render/postfx/shaders/`.

### [cleanEdge by torcado](https://gist.github.com/torcado194/e2794f5a4b22049ac0a41f972d14c329)

```text
MIT License

Copyright (c) 2022 torcado

Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated documentation
files (the "Software"), to deal in the Software without
restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.
```

### [xBR level 2 by Hyllian](https://github.com/libretro/glsl-shaders/blob/master/xbr/shaders/xbr-lv2.glsl)

```text
MIT License

Copyright (C) 2011-2016 Hyllian - sergiogdb@gmail.com

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

Incorporates some of the ideas from SABR shader. Thanks to Joshua Street.
```
