// cleanEdge ("Sharp" mode of irokaru/pixel-scaler), a fragment shader by torcado, MIT License, Copyright (c) 2022 torcado.
// Source: https://gist.github.com/torcado194/e2794f5a4b22049ac0a41f972d14c329 (Shadertoy version, with SLOPE and
// CLEANUP on, as pixel-scaler ships it). Only the sampling code and the line width uniform were adapted.
// It never invents colours: every output pixel is one of the source pixels, with diagonals cleaned up.
import { relativeTo } from '../../core/assets.js';
import type { Shader } from './shader.js';

export default {
  id: 'clean-edge',
  name: 'cleanEdge (pixel-scaler Sharp)',
  filter: 'nearest',
  params: [{ key: 'lineWidth', label: 'Line width', min: 0.45, max: 1.142, step: 0.01, value: 1 }],
  source: relativeTo(import.meta.url).txt('shaders/clean-edge.frag'),
} satisfies Shader;
