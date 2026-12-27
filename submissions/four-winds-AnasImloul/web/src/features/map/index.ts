// The maps: the whole island (M), the corner map in the HUD's minimap box, the marks other features put on them, and
// the region you're in. The marker sheet, with its helpers, is exported for any feature that points at the world.

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import type { MarkerJson } from './maps.js';
import { initialMap, installMap } from './model.js';
import { installTravel } from './travel.js';
import { installMapView } from './view.js';

export { blitMarker, type MapMark, type MarkerJson, type Markers } from './maps.js';
export type { MapState } from './model.js';

const own = relativeTo(import.meta.url);

/** The map's marker glyphs (markers.png, laid out in markers.json), for any feature that marks the world. */
export const markerArt = { markers: own.json<MarkerJson>('markers.json'), markerSheet: own.png('markers.png') };

export default feature({
  name: 'map',
  markup: { waypoint: own.html('panel/waypoint.html'), map: own.html('panel/panel.html') },
  styles: [own.css('panel/panel.css')],
  assets: { chart: own.png('chart.png'), ...markerArt },
  state: () => ({ map: initialMap() }),
  install(ctx, art) {
    const state = installMap(ctx);
    installMapView(ctx, art);
    installTravel(ctx, state);
  },
});
