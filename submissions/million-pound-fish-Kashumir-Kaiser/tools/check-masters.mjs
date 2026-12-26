import assert from 'node:assert/strict';
import {CENTRAL_ISLANDS,centralCell} from '../web/central-islands.js';
import {MASTERS,GUESTS,NPCS,masterById,masterForIsland,masterPosition,masterNear,masterHomeAt} from '../web/masters.js';
import {createMasterArt} from '../web/master-art.js';
assert.equal(MASTERS.length,4);assert.equal(new Set(MASTERS.map(m=>m.id)).size,4);assert.equal(GUESTS.length,4);assert.equal(new Set(NPCS.map(m=>m.id)).size,8);
let draws=0,rects=0;
const fake={fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isFinite));assert(x>=0&&y>=0&&x+w<=256&&y+h<=1120);rects++},clearRect(){},drawImage(...a){assert(a.slice(1).every(Number.isFinite));assert(a[1]+a[3]<=256&&a[2]+a[4]<=1120);draws++}};
globalThis.document={createElement:()=>({getContext:()=>fake})};
const art=createMasterArt();
for(const m of NPCS){
 const i=CENTRAL_ISLANDS.find(i=>i.id===m.island),p=masterPosition(m);
 assert.equal(masterById(m.id),m);assert.equal(masterForIsland(i.id),MASTERS[i.id-1]);
 assert.equal(centralCell(Math.floor(p.x/25),Math.floor(p.y/25)).mask,8);
 assert.equal(masterHomeAt(i.cx+m.home[0],i.cy+m.home[1]),m);
 assert.equal(masterNear(p.x,p.y,3),m);assert.equal(masterNear(p.x+44,p.y,3),m);
 assert.equal(masterNear(p.x+45,p.y,3),null);assert.equal(masterNear(p.x,p.y,1),null);assert.equal(masterNear(p.x,p.y,0),null);
 for(const t of [0,700,4100])art.drawActor(fake,m,100,100,t);
 art.drawHall(fake,m,0,0);art.portrait({width:72,height:84,getContext:()=>fake},m);art.portrait({width:48,height:56,getContext:()=>fake},m,1);
}
for(const job of [0,1,2,3,4,5,6,9,10,11,12,13])for(let f=0;f<2;f++)art.townPortrait({width:64,height:72,getContext:()=>fake},job,f);
assert(rects>100);assert.equal(draws,72);
console.log('Eight character homes, positions, proximity gates, 24 idle frames, 16 master portraits and 24 town portraits verified.');
