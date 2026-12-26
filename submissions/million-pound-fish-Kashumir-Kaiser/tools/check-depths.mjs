import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DEPTH_BANDS,LAIR_ZONE,depthZoneAtCell,depthZone,depthFishingName,depthFishingHint,depthRareChance,practiceReefCell,practiceReefAt} from '../web/depth-ecology.js';
import {lakeDepth} from '../web/deep-art.js';
import {speciesById} from '../web/fish-visuals.js';
import {COMBAT_PROFILES} from '../web/combat-ui.js';
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trimEnd().split('\n').slice(2);
const counts=[0,0,0,0,0];
for(let y=0;y<400;y++)for(let x=0;x<400;x++){
 const z=depthZoneAtCell(x,y);
 assert.equal(z!==null||practiceReefCell(x,y),Boolean(parseInt(rows[y][x],16)&4));
 if(z!==null){counts[z]++;assert.equal(z===LAIR_ZONE?3:z,Math.floor(lakeDepth(x,y)/3));}
}
assert(practiceReefAt(6762.5,7937.5));assert.equal(depthZone(6762.5,7937.5),null);
assert.equal(counts[4],29);assert(counts.every(n=>n>0));
assert.equal(depthZone(1050,1050),LAIR_ZONE);assert.equal(depthFishingName(1050,1050),'Leviathan lair');
assert(depthFishingHint(1050,1050).includes('Bait not consumed'));
assert.match(depthFishingHint(1050,1050),/5 phases/);
assert.equal(depthZone(NaN,0),null);assert.equal(depthZone(-1,1050),null);assert.equal(depthZone(10000,1050),null);
for(const b of DEPTH_BANDS){
 const x=(b.sample[0]+.5)*25,y=(b.sample[1]+.5)*25;
 assert.equal(depthZone(x,y),b.id);assert.equal(depthFishingName(x,y),b.name);assert(depthFishingHint(x,y).includes(b.recommendation));
 for(const id of b.species){assert.equal(speciesById(id).depth_band,b.id);assert(COMBAT_PROFILES.some(p=>p.species===id));}
 assert.equal(depthRareChance(b),b.rare_chance);
 assert.equal(depthRareChance(b,8,18,0),b.rare_chance+26);
 assert.equal(depthRareChance(b,8,0,10),b.rare_chance+18);
 assert(depthRareChance(b,999,999,999)<=68);
}
console.log('Depth/terrain parity across all 160,000 cells, four disjoint fish pools, lair, bait odds and developer dive sites passed.');
