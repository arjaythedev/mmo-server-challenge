// Settings, Display: the camera's zoom, full screen, shake, and the pixel filter with its knobs.

import { esc } from '../../core/dom.js';
import { SHADERS } from '../../render/postfx/index.js';
import type { Tab } from './host.js';
import { head, row, slider, stepper, toggle } from './widgets.js';

export const displayTab: Tab = {
  id: 'display',
  name: 'Display',

  draw({ ctx: { render, prefs } }) {
    const fx = render.postfx;
    const params = fx.shader.params.map((p) => row(esc(p.label), '', slider(`data-fx="${p.key}"`, p.min, p.max, p.step, fx.value(p), fx.value(p).toFixed(2)))).join('');
    return `${head('Screen')}
      ${row('Pixel scale', 'How close the camera sits. The mouse wheel and pinch change it too.', stepper('data-zoom-step', `${render.view.zoom}×`))}
      ${row('Full screen', '', `<input type="checkbox" class="switch" data-fullscreen ${document.fullscreenElement ? 'checked' : ''}>`)}
      ${toggle(prefs, 'shake', 'Camera shake', 'When a blast goes off near you.')}
      ${head('Pixel filter')}
      ${row('Filter', 'How the pixel art is scaled to your screen.', stepper('data-look-step', esc(fx.shader.name)))}
      ${params}${fx.shader.params.length ? '<div class="row"><button class="btn" data-fx-reset>Reset filter</button></div>' : ''}
      ${fx.gl ? '' : '<p class="note">WebGL is not available here, so the game draws with hard pixels.</p>'}`;
  },

  click(d, m) {
    const { render } = m.ctx, fx = render.postfx;
    if (d['zoomStep']) render.zoomBy(Number(d['zoomStep']));
    else if (d['lookStep']) { const k = SHADERS.findIndex((x) => x.id === fx.id); fx.select(SHADERS[(k + Number(d['lookStep']) + SHADERS.length) % SHADERS.length]!.id); }
    else if (d['fxReset'] !== undefined) fx.reset();
    else return false;
    m.refresh();
    return true;
  },

  change(t, e, m) {
    const d = t.dataset;
    if (d['fx'] !== undefined) {
      m.ctx.render.postfx.set(d['fx'], +t.value);
      const out = t.parentElement?.querySelector('output');
      if (out) out.textContent = (+t.value).toFixed(2);
    } else if (d['fullscreen'] !== undefined && e.type === 'change') {
      (t.checked ? document.documentElement.requestFullscreen?.() : document.exitFullscreen?.())?.catch(() => { t.checked = !!document.fullscreenElement; });
    }
  },
};
