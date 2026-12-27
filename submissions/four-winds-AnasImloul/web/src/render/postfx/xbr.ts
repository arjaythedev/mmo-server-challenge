// xBR level 2 ("Smooth" mode of irokaru/pixel-scaler uses the xBR family), the GLSL shader by Hyllian,
// MIT License, Copyright (C) 2011-2016 Hyllian - sergiogdb@gmail.com, incorporating ideas from SABR (Joshua Street).
// Source: libretro/glsl-shaders, xbr/shaders/xbr-lv2.glsl, with CORNER_C and SMOOTH_TIPS as shipped. Only the
// sampling code was adapted; XBR_SCALE follows the on-screen scale. pixel-scaler itself runs the xbr-js port of
// xBR in 2x/3x/4x steps, so this is the same family and not a byte-for-byte match.
import { relativeTo } from '../../core/assets.js';
import type { Shader } from './shader.js';

export default {
  id: 'xbr',
  name: 'xBR (pixel-scaler Smooth)',
  filter: 'nearest',
  params: [
    { key: 'blend', label: 'Edge blend', min: 0.25, max: 3, step: 0.05, value: 1 },
    { key: 'eqThreshold', label: 'Colour threshold', min: 0, max: 50, step: 1, value: 15 },
    { key: 'lv2', label: 'Slope coefficient', min: 1, max: 3, step: 0.1, value: 2 },
  ],
  source: relativeTo(import.meta.url).txt('shaders/xbr.frag'),
} satisfies Shader;
