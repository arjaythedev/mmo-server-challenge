import {visualTerrainMask as appearance} from '../web/world-layout.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FIELD_GROUNDS,groundPosition,groundKnown,groundEligible,groundNear,secretCatchChance,migrationView,migrationNear,migrationViews,fieldMarkers,fieldHint,paintField} from '../web/field-ui.js';
import {centralWaterRegion} from '../web/central-islands.js';
import {speciesById,isDiscovered} from '../web/fish-visuals.js';
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trimEnd().split('\n').slice(2).map((row,y)=>Array.from(row,(v,x)=>appearance(parseInt(v,16),x,y).toString(16).toUpperCase()).join(''));
const inv={boat:true,blank:4},record={rank:8,school_xp:[150,150,150,150]};
for(const g of FIELD_GROUNDS){
 const p=groundPosition(g),start=(4800-g.offset)%4800;
 assert.equal(groundNear(p.x,p.y,1),g);assert.equal(groundNear(p.x,p.y,2),null);assert.equal(groundNear(p.x+51,p.y,1),null);
 assert(groundEligible(g,inv,record));assert(!groundEligible(g,{...inv,boat:false},record));assert(!groundEligible(g,{...inv,blank:g.blank-1},record));assert(!groundEligible(g,inv,{...record,rank:g.rank-1}));
 assert(!groundKnown(g,0));assert(groundKnown(g,15));assert(speciesById(g.species).secret);assert(isDiscovered(0,g.species,0,1<<(g.region-1)));assert(!isDiscovered(0,g.species,0xffffffff,0));
 assert(fieldHint(p.x,p.y,1,start,0,inv,record).includes('Cast to investigate'));assert(fieldHint(p.x,p.y,1,start,15,inv,record).includes(g.name));
 assert.equal(secretCatchChance(g),20);assert.equal(secretCatchChance(g,g.region),40);assert.equal(secretCatchChance(g,g.region%4+1),20);
 assert(fieldHint(p.x,p.y,1,start,15,inv,record,g.region).includes('40% exclusive fish'));assert(fieldHint(p.x,p.y,1,start,15,inv,record,g.region%4+1).includes('20% exclusive fish'));
 assert(!fieldMarkers(start,0).some(s=>s.secret));assert(fieldMarkers(start,15).filter(s=>s.secret).length===4);
 for(const [a,b] of [g.cell,...g.route])for(const [dx,dy] of [[0,0],[3,0],[-3,0],[0,3],[0,-3]]){
   assert.equal(rows[b+dy][a+dx],'2');assert.equal(centralWaterRegion((a+dx+.5)*25,(b+dy+.5)*25)?.id,g.region);
 }
 for(let leg=0;leg<3;leg++){
   const t=start+leg*1200,s=migrationView(g,t);assert(s.active&&!s.frenzy);assert.equal(s.bonus,8);assert.equal(s.seconds,40);
   assert.equal(migrationView(g,t+799).seconds,1);assert(migrationView(g,t+800).frenzy);assert.equal(migrationView(g,t+800).bonus,18);assert.equal(migrationView(g,t+800).seconds,20);
   assert.equal(migrationNear(s.x,s.y,1,t)?.ground,g);assert.equal(migrationNear(s.x,s.y,2,t),null);
   assert.equal(migrationNear(s.x+76,s.y,1,t),null);
 }
 assert(!migrationView(g,start+3600).active);assert.equal(migrationView(g,start+3600).seconds,60);assert.equal(migrationView(g,start+4800).leg,0);
 const ctx={globalAlpha:.7,fillRect(...a){assert(a.every(Number.isFinite));}};
 const cached=fieldMarkers(start,0);paintField(ctx,p.x,p.y,1,start,0,192-p.x*1.28,128-p.y*1.28,1.28,384,256,500);assert.equal(ctx.globalAlpha,.7);assert.equal(fieldMarkers(start,0),cached);assert(!cached.some(s=>s.secret));
}
assert.equal(migrationViews(123),migrationViews(123));assert.equal(migrationView(FIELD_GROUNDS[0],-1),null);assert(migrationView(FIELD_GROUNDS[3],0xffffffff));
console.log('Four hidden grounds, twelve migration sites, frenzy transitions, discovery isolation, map safety and bounded rendering passed.');
