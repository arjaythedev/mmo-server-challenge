import {visualTerrainMask as appearance} from '../web/world-layout.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ROAMERS,roamerBySpecies,roamerView,roamerViews,roamerNear,roamerGate,paintRoamerSighting} from '../web/roamer-ui.js';
import {centralWaterRegion} from '../web/central-islands.js';
import {speciesById,isDiscovered} from '../web/fish-visuals.js';
import {COMBAT_PROFILES} from '../web/combat-ui.js';
import {landingDuration,regionalBossPose} from '../web/boss-art.js';
import {createCastRequest} from '../web/cast-state.js';
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trimEnd().split('\n').slice(2).map((row,y)=>Array.from(row,(v,x)=>appearance(parseInt(v,16),x,y).toString(16).toUpperCase()).join(''));
const inv={boat:true,boss_cleared:15,blank:4,line:4},record={rank:8,school_xp:[150,150,150,150]};
for(const h of ROAMERS){
 const start=(4800-h.offset)%4800;
 assert.equal(roamerBySpecies(h.species),h);assert(speciesById(h.species).roamer);
 assert.equal(speciesById(h.species).min,h.weight);assert(h.weight>18000&&h.weight<1000000);
 assert.equal(COMBAT_PROFILES.find(p=>p.species===h.species).phases.length,3);
 assert(roamerGate(h,inv,record).ready);assert(!roamerGate(h,{...inv,boss_cleared:0},record).ready);
 assert(!roamerGate(h,{...inv,boat:false},record).ready);
 assert(!roamerGate(h,{...inv,blank:h.blank-1},record).ready);
 assert(!roamerGate(h,{...inv,line:h.line-1},record).ready);
 assert(!roamerGate(h,inv,{...record,rank:h.rank-1}).ready);
 assert(!roamerGate(h,inv,{...record,school_xp:[0,0,0,0]}).ready);
 for(let leg=0;leg<4;leg++){
  const tick=start+leg*900,s=roamerView(h,tick);
  assert(s.active);assert.equal(s.leg,leg);assert.equal(s.seconds,45);
  assert.equal(roamerNear(s.x,s.y,1,tick)?.hunt,h);assert.equal(roamerNear(s.x,s.y,2,tick),null);
  assert.equal(roamerView(h,tick+899).leg,leg);assert.equal(roamerView(h,tick+899).seconds,1);
  for(const [dx,dy] of [[0,0],[50,0],[-50,0],[0,50],[0,-50]]){
   assert.equal(rows[Math.floor((s.y+dy)/25)][Math.floor((s.x+dx)/25)],'2');
   assert.equal(centralWaterRegion(s.x+dx,s.y+dy)?.id,h.region);
  }
  const ctx={globalAlpha:.7,fillRect(...a){assert(a.every(Number.isFinite));}};
  assert(paintRoamerSighting(ctx,s,192-s.x*1.28,128-s.y*1.28,1.28,384,256,1000));assert.equal(ctx.globalAlpha,.7);
  assert(!paintRoamerSighting(ctx,s,10000,10000,1.28,384,256,1000));
 }
 assert(!roamerView(h,start+3600).active);assert.equal(roamerView(h,start+3600).seconds,60);
 assert(!roamerView(h,start+4799).active);
 assert.equal(roamerView(h,start+4800).window,roamerView(h,start).window+1);
 assert.equal(landingDuration(h.weight,h.species),1700);
 for(let phase=0;phase<3;phase++){const p=regionalBossPose(1000,1000,1,-Infinity,phase,1000,h.species);assert.equal(p.scale,h.species>=52?4:3);assert.equal(p.bossStage,phase);assert(Number.isFinite(p.dx));}
}
assert.equal(roamerViews(100),roamerViews(100));assert.equal(roamerView(ROAMERS[0],-1),null);assert(roamerView(ROAMERS[3],0xffffffff));
assert(isDiscovered(0,53,0x80000000));assert(!isDiscovered(0,52,0x80000000));
const cast=createCastRequest();assert(cast.begin(0));assert(cast.reject('Giant hunt: The fish has moved on.'));assert(!cast.pending());
console.log('Four giant hunts, sixteen offshore routes, windows, gates, atlas bit 31, three-phase art and stale-cast rejection passed.');
