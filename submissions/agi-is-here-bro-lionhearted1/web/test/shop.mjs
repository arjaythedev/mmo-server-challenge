// Every furniture id in data/ceo.json shop.items must exist in web/assets/hq_catalog.json (the art for it), once.
//   node web/test/shop.mjs
import { readFileSync } from 'node:fs';
const read = p => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const shop = read('../../data/ceo.json').shop.items.map(i => i.id), cat = read('../assets/hq_catalog.json').items;
const bad = shop.filter(id => !cat[id]).map(id => `${id}: not in hq_catalog.json`);
const dup = shop.filter((id, i) => shop.indexOf(id) !== i).map(id => `${id}: listed twice`);
const all = [...bad, ...dup];
console.log(all.length ? all.join('\n') : `shop: ${shop.length} furniture items, all in the catalog`);
process.exit(all.length ? 1 : 0);
