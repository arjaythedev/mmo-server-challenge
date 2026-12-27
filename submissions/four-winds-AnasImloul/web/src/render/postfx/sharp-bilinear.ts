// Plain sharp-bilinear scaling (not from pixel-scaler): each source pixel stays crisp in its middle and blends only across its edge, over a
// band `edge` screen pixels wide. 0 is hard pixels, 1 is a clean anti-aliased edge, larger values are softer.
import { relativeTo } from '../../core/assets.js';
import type { Shader } from './shader.js';

export default {
  id: 'sharp-bilinear',
  name: 'Sharp bilinear (basic)',
  params: [
    { key: 'edge', label: 'Edge softness', min: 0, max: 4, step: 0.05, value: 1 },
    { key: 'sharpen', label: 'Sharpen', min: 0, max: 1, step: 0.01, value: 0 },
  ],
  source: relativeTo(import.meta.url).txt('shaders/sharp-bilinear.frag'),
} satisfies Shader;
