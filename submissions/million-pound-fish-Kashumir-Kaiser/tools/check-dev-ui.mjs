import assert from 'node:assert/strict';
import {DEV_LOCATIONS,canDevJump,canDevPreset} from '../web/dev-ui.js';
assert.deepEqual(DEV_LOCATIONS.map(d=>d.id),Array.from({length:26},(_,i)=>i));
assert.equal(new Set(DEV_LOCATIONS.map(d=>d.label)).size,26);
for(const d of DEV_LOCATIONS){
 assert(canDevJump(d.id,{boat:true,deep:true}));
 assert.equal(canDevJump(d.id,{}),d.id===0);
 assert.equal(canDevJump(d.id,{boat:true,deep:false}),d.layer!==2);
}
assert(!canDevJump(255,{boat:true,deep:true}));assert(!canDevJump('1',{boat:true,deep:true}));
for(let layer=0;layer<=3;layer++){
 assert(canDevPreset('everything',layer));
 assert(canDevPreset('bosses',layer));
 assert(canDevPreset('ascended',layer));
 assert(canDevPreset('prestige',layer));
 assert(!canDevPreset('ascended',layer,false));
 assert(!canDevPreset('prestige',layer,false));
 assert.equal(canDevPreset('fresh',layer),layer===0);
 assert.equal(canDevPreset('progression',layer),layer!==2);
 assert(!canDevPreset('everything',layer,false));
}
assert(!canDevPreset('unknown',0));
console.log('All 26 developer destinations and 6 preset availability gates passed.');
