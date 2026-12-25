import { relativeTo } from '../../core/assets.js';
import type { Shader } from './shader.js';

export default {
  id: 'nearest',
  name: 'Nearest (hard pixels)',
  params: [],
  source: relativeTo(import.meta.url).txt('shaders/nearest.frag'),
} satisfies Shader;
