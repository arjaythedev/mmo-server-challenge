import assert from 'node:assert/strict';
import {atVillageHead,createQuestUI} from '../web/quest-ui.js';
import {STARTER_SECTORS,HARBOR_SECTORS,districtCenter,DISTRICT_COLS,DISTRICT_ROWS,mainland,isSlipCell,arterialRoad,STARTER_HEAD,STARTER_TOWN,STARTER_CAPTAIN,coastalFishingAt} from '../web/world-layout.js';
import {castAvailability} from '../web/cast-state.js';
import {readFileSync} from 'node:fs';
const terrain=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/).slice(2);
const {x,y}=STARTER_HEAD;
assert(atVillageHead(x,y,0));assert(atVillageHead(x+44,y,0));assert(!atVillageHead(x+44.1,y,0));assert(!atVillageHead(x,y,1));
assert(!atVillageHead(x-625,y,0));assert(!atVillageHead(x,y+625,0));
for(const row of [STARTER_TOWN.fishingRow,STARTER_TOWN.ferryRow]){
 assert.equal(terrain[row][392],'1');assert.equal(terrain[row+1][392],'1');
 assert.equal(castAvailability(9812.5,(row+.5)*25,0),'ready');
 assert.equal(castAvailability(9812.5,(row+1.5)*25,0),'location');
 assert.equal(castAvailability(9812.5,(row+1.5)*25,1),'ready');
}
assert.equal(castAvailability(STARTER_CAPTAIN.x,STARTER_CAPTAIN.y,0),coastalFishingAt(STARTER_CAPTAIN.x,STARTER_CAPTAIN.y,0)?'ready':'location');
import {CENTRAL_ISLANDS,centralPort,centralCenter} from '../web/central-islands.js';
for(const i of CENTRAL_ISLANDS){const p=centralPort(i),c=centralCenter(i);assert.equal(castAvailability(p.x,p.y,3),'ready');assert.equal(castAvailability(c.x,c.y,3),'location');assert.equal(castAvailability(p.x,p.y,0),'location');}
// All allowed terrain/layer pairs and free layers remain connected.
function checkConnectivity(mask){
  const layers=4,seen=new Uint8Array(400*400*layers),queue=[DISTRICT_ROWS[0]*400+DISTRICT_COLS[0]];seen[queue[0]]=1;
  for(let i=0;i<queue.length;i++){
    const z=queue[i],layer=Math.floor(z/160000),cell=z%160000,x=cell%400,y=Math.floor(cell/400);
    const visit=(c,l)=>{const k=l*160000+c;if(!seen[k]&&(parseInt(terrain[Math.floor(c/400)][c%400],16)&mask&(1<<l))){seen[k]=1;queue.push(k);}};
    for(let l=0;l<layers;l++)visit(cell,l);
    if(x>0)visit(cell-1,layer);if(x<399)visit(cell+1,layer);if(y>0)visit(cell-400,layer);if(y<399)visit(cell+400,layer);
  }
  let allowed=0;for(const row of terrain)for(const c of row)for(let l=0;l<layers;l++)if(parseInt(c,16)&mask&(1<<l))allowed++;
  assert.equal(queue.length,allowed,"All allowed cell/layer pairs reachable");
  return allowed;
}
console.log('Connected free layers: '+checkConnectivity(3)+'; all layers: '+checkConnectivity(0xF));
assert.equal(STARTER_SECTORS.length,12);
assert(!atVillageHead(1250+537.5,1250+687.5,0));
assert.equal(castAvailability(1250+812.5,1250+612.5,0),'location');
const els=new Map();
const fake=()=>({dataset:{},children:[],textContent:'',disabled:false});
const find=id=>{if(!els.has(id))els.set(id,fake());return els.get(id);};
find('quest-steps').children=Array.from({length:4},fake);
let near=true,clock=0,calls=[];
const ui=createQuestUI(find,(op,args)=>calls.push({op,...args}),()=>near,()=>clock);
ui.reset();assert(!find('bye-choice').hidden);assert(find('quest-choice').disabled);assert(!ui.click());
ui.receive('available');ui.open();assert(!find('quest-choice').disabled);
assert.equal(find('quest-action').textContent,'I’ll catch one.');
near=false;assert(!ui.click());assert.equal(calls.length,0);near=true;
assert(ui.click());assert.equal(find('quest-choice').disabled,true);
assert(!ui.click());assert.deepEqual(calls,[{op:'first_fish',turn_in:false}]);
assert.equal(find('quest-action').textContent,'One moment…');
ui.receive('active');assert.equal(find('quest-feedback').textContent,'Your first fish · Added to Quests');
assert.equal(find('quest-status').dataset.state,'active');assert(!ui.click());assert.equal(calls.length,1);
ui.receive('ready',true,[99,34,1]);assert.equal(find('quest-action').textContent,'Here’s my catch.');
assert(ui.click());assert.deepEqual(calls[1],{op:'first_fish',turn_in:true});
ui.receive('complete');assert(find('bye-choice').hidden);assert.equal(find('quest-feedback').textContent,'+1 crafting material · All four schools unlocked');
assert(find('quest-steps').children.every(c=>c.dataset.state==='done'));
assert(!ui.click());assert.equal(calls.length,2);
ui.reset();ui.receive('available');ui.click();assert(ui.notice('Speak to a village head on the village green.'));assert(!find('quest-choice').disabled);
ui.click();clock=8001;ui.frame();assert.equal(find('quest-feedback').textContent,'No confirmation received. Try again.');assert(!find('quest-choice').disabled);
ui.reset();ui.receive('available');ui.click();ui.receive('ready',true,[99,34,1]);assert.equal(find('quest-action').textContent,'Here’s my catch.');
console.log('Quest UI acceptance, redemption, rejection, duplicate protection, timeout and boarding boundaries passed.');
