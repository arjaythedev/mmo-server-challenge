import assert from 'node:assert/strict';
import fixtures from '../web/condition-fixtures.json' with {type:'json'};
import {CONDITION_RULES as r,phaseAt,conditionBonus,conditionView,conditionHint,serverClock} from '../web/conditions-ui.js';
import {weatherAt} from '../web/weather-art.js';
import {coastalLight,DAY_MS} from '../web/coastal-art.js';
import {depthRareChance,DEPTH_BANDS} from '../web/depth-ecology.js';
const modes=new Set();
for(const [tick,x,y,region,phase,weather,bonus] of fixtures){
 const c=conditionView(tick,x,y,region);
 assert.equal(c.phase,phase);assert.equal(c.weather,r.weather_modes[weather]);assert.equal(c.bonus,bonus);
 assert.equal(coastalLight(serverClock(tick)).period,c.period);
 assert.equal(weatherAt(serverClock(tick),x,y).mode,c.weather);
 modes.add(c.weather);
}
assert.equal(modes.size,5);assert.equal(DAY_MS,720000);
for(const [t,p] of [[0,0],[2879,0],[2880,1],[4319,1],[4320,2],[10079,2],[10080,3],[12095,3],[12096,0],[14400,0]])assert.equal(phaseAt(t),p);
let combinations=0;
for(let phase=0;phase<4;phase++)for(const mode of r.weather_modes){
 for(let region=1;region<=4;region++){const b=conditionBonus(phase,mode,region);assert(b>=0&&b<=20);combinations++;}
 for(let zone=0;zone<=4;zone++){const b=conditionBonus(phase,mode,4,zone);assert(b>=0&&b<=(zone===0?10:zone===1?5:0));combinations++;}
 assert.equal(conditionBonus(phase,mode),0);
}
assert.equal(conditionBonus(0,'storm',4),20);
assert.equal(conditionBonus(0,'storm',1),18);
assert.equal(conditionBonus(2,'clear',1),4);
assert.equal(conditionBonus(2,'clear',2),0);
assert.equal(conditionHint(0,1050,1050,null,4),'Leviathan: conditions do not alter encounter');
assert.equal(conditionHint(0,1050,1050),'');
assert.equal(conditionView(-1,0,0),null);
assert.equal(conditionView(0,NaN,0),null);
for(const band of DEPTH_BANDS){const bonus=conditionBonus(0,'storm',null,band.id);assert.equal(depthRareChance(band,8,0,10,bonus),band.rare_chance+18+bonus);}
console.log('Server-clock fixtures, all five weather modes, '+combinations+' region/depth modifier combinations and unaffected boss/starter rules passed.');
