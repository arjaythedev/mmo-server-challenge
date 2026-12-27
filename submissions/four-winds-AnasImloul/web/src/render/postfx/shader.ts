// What a look for the world view is: its GLSL, its knobs, and how it samples the scene (see index.ts).

import type { Asset } from '../../core/assets.js';

export interface ShaderParam { key: string; label: string; min: number; max: number; step: number; value: number }
export interface Shader { id: string; name: string; filter?: 'nearest'; params: ShaderParam[]; source: Asset<string> }
