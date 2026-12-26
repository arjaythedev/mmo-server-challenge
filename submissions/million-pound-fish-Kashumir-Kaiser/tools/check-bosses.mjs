import assert from 'node:assert/strict';
import {BOSSES,bossById,bossBySpecies,bossPosition,bossNear,bossAvailability,bossCleared,bossPhase,ascendedAvailability} from '../web/boss-catalog.js';
import {SPECIES} from '../web/fish-visuals.js';
import {centralCell,centralWaterRegion,CENTRAL_ISLANDS,centralBoarding,centralSlip} from '../web/central-islands.js';
import {regionalBossPose,drawRegionalWake,landingDuration} from '../web/boss-art.js';
assert.equal(BOSSES.length,4);
for(const b of BOSSES){
 const launch=centralBoarding(CENTRAL_ISLANDS[b.id-1]);assert(centralSlip(Math.floor(launch.x/25),Math.floor(launch.y/25)));
 const p=bossPosition(b),mask=1<<(b.id-1),inv={boat:true,boss_permits:mask,boss_ready:[0,0,0,0]};
 assert.equal(bossById(b.id),b);assert.equal(bossBySpecies(b.species),b);assert.equal(SPECIES[b.species-1].min,b.weight);
 assert.equal(SPECIES[b.species-1].chance,0);assert.equal(bossNear(p.x,p.y,1),b);assert.equal(bossNear(p.x,p.y,3),null);assert.equal(bossNear(p.x+b.radius+1,p.y,1),null);
 for(let dx=-50;dx<=50;dx+=25)for(let dy=-50;dy<=50;dy+=25)if(dx*dx+dy*dy<=2500){assert.equal(centralCell(Math.floor((p.x+dx)/25),Math.floor((p.y+dy)/25)),null);assert.equal(centralWaterRegion(p.x+dx,p.y+dy).id,b.id);}
 assert(!bossAvailability({...inv,boss_permits:0},b,0).ready);assert(!bossAvailability(inv,b,0,true).ready);assert(bossAvailability(inv,b,0).ready);
 inv.boss_ready[b.id-1]=1800;assert.equal(bossAvailability(inv,b,1799).seconds,1);assert(bossAvailability(inv,b,1800).ready);
 assert(!bossCleared(inv,b));assert(bossCleared({...inv,boss_cleared:mask},b));
 const max={...inv,boss_cleared:mask,blank:4,line:4};const titles=mask<<4;
 assert(ascendedAvailability(max,b,1800,{rank:7},titles).ready);assert(!ascendedAvailability(max,b,1799,{rank:7},titles).ready);assert(!ascendedAvailability(max,b,1800,{rank:6},titles).ready);assert(!ascendedAvailability(max,b,1800,{rank:7},mask).ready);assert(!ascendedAvailability({...max,line:3},b,1800,{rank:7},titles).ready);
 for(let stage=0;stage<3;stage++){
   assert.equal(bossPhase({species:b.species,phase:stage}),b.phases[stage]);assert.equal(bossPhase({species:b.species,phase:stage,ascended:true}),b.ascended.phases[stage]);assert(b.ascended.phases[stage].pulls>b.phases[stage].pulls);
   for(let t=0;t<3000;t+=91){const pose=regionalBossPose(t,t,1,-Infinity,stage,t,b.species);assert.equal(pose.bossStage,stage);assert(pose.tension>=0&&pose.tension<=1);assert(pose.tail>=0&&pose.tail<5);drawRegionalWake({fillRect(...a){assert(a.every(Number.isFinite));}},100,100,pose,b.species);}
 }
 assert.equal(landingDuration(b.weight,b.species),1400);
}
assert.equal(bossBySpecies(17),null);assert.equal(landingDuration(1000000,17),1800);
console.log('Four boss arenas, permits, cooldowns, all twelve phases, visual effects and landing durations passed.');
