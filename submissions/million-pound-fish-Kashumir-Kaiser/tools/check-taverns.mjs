import {visualTerrainMask as appearance} from '../web/world-layout.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {INNS,INN_CHAPTERS,RELATIONSHIPS,favorState,innPosition,innNear,innWindow,validInnBoard,chartState,mealState,innRumor,innReport,surveyTarget,createTavernUI} from '../web/tavern-ui.js';
import {FIELD_GROUNDS,fieldMarkers} from '../web/field-ui.js';
import {supplyById} from '../web/supplies-ui.js';
import town from '../web/starter-town.json' with {type:'json'};
import islands from '../web/central-islands.json' with {type:'json'};
const terrain=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trimEnd().split('\n').slice(2).map((row,y)=>Array.from(row,(v,x)=>appearance(parseInt(v,16),x,y).toString(16).toUpperCase()).join(''));
const m={boat:true,cash:500,kit:[0,[],0,8]},stock={stock:Array(10).fill(0),bait:0,revision:7};
const board=(inn,request,window=0,other={})=>({inn,request,window,standing:3,charts:0,grounds:0,served:false,favor:[0,7,0,0],...other});
assert.equal(INNS.length,7);assert.equal(INN_CHAPTERS.length,5);assert.equal(RELATIONSHIPS.length,4);
const species=JSON.parse(readFileSync(new URL('../web/species.json',import.meta.url),'utf8'));
assert.equal(INNS.flatMap(d=>d.favors).length,21);assert.equal(new Set(INNS.flatMap(d=>d.favors.map(f=>f.title))).size,21);
assert.equal(new Set(INNS.map(d=>d.actor)).size,7);
assert.deepEqual([0,5999,6000,12000].map(innWindow),[0,0,1,2]);
for(const d of INNS){
 const p=innPosition(d),b=board(d.id,1),c=INN_CHAPTERS[d.region],item=supplyById(c.meal.item);
 assert.equal(terrain[d.cell[1]][d.cell[0]],d.layer===0?'1':'8');
 assert.equal(innNear(p.x,p.y,d.layer),d);assert.equal(innNear(p.x+45,p.y,d.layer),null);assert.equal(innNear(p.x,p.y,1),null);
 if(d.layer===0){assert(town.actors.some(a=>a.id===d.actor&&a.job===2&&a.path.length===1&&a.path[0].every((v,i)=>v===d.cell[i])));}
 else{const i=islands[d.region-1];assert(i.roads.some(([x,y])=>x+i.cx===d.cell[0]&&y+i.cy===d.cell[1]));assert(i.plots.some(([x,y,j])=>x+i.cx===d.cell[0]&&y+i.cy===d.cell[1]-1&&j===2));}
 for(const [stage,f] of d.favors.entries()){
  const fish=species.find(s=>s.id===f.species);assert.equal(fish.region,d.region);assert(f.weight>=fish.min&&f.weight<=fish.max);
  assert.equal(f.standing,[0,3,8][stage]);assert(f.goal>=1&&f.goal<=3&&f.max_misses<=3&&f.brief&&f.complete);
  const unlocked=board(d.id,1,0,{favor:[stage,7,0,0],standing:f.standing});assert(favorState(d,unlocked,m).ready);
  if(f.standing)assert(!favorState(d,{...unlocked,standing:f.standing-1},m).ready);
  assert(!favorState(d,unlocked,{boat:false}).ready);
  assert(!favorState(d,{...unlocked,favor:[stage,(d.id+1)%7,0,1]},m).ready);
  const active={...unlocked,favor:[stage,d.id,0,1]};assert(!favorState(d,active,m).ready);assert(favorState(d,active,m).abandon);
  const done={...active,favor:[stage,d.id,f.goal,1]};assert(favorState(d,done,m).ready);assert.equal(favorState(d,done,m).action,'claim');
  assert(!validInnBoard({...done,favor:[stage,d.id,f.goal+1,1]}));
 }
 assert(!favorState(d,{...b,favor:[3,7,0,5]},m).ready);
 assert(!validInnBoard({...b,favor:[3,d.id,0,5]}));assert(!validInnBoard({...b,favor:[0,7,1,5]}));
 assert(validInnBoard(b));assert(!validInnBoard({...b,served:1}));assert(!validInnBoard({...b,charts:16}));
 assert.equal(new Set([0,6000,12000].map(t=>innRumor(d,t))).size,3);assert(innReport(d,0).length>0);
 assert(item&&item.kind!=='bait'&&c.meal.coins<c.meal.quantity*item.coins&&c.meal.rank===item.min_rank);
 assert(mealState(d,b,m,stock).ready);assert(!mealState(d,{...b,served:true},m,stock).ready);assert(!mealState(d,b,{...m,boat:false},stock).ready);assert(!mealState(d,b,{...m,cash:0},stock).ready);assert(!mealState(d,b,{...m,kit:[0,[],0,0]},stock).ready);assert(!mealState(d,b,m,{...stock,stock:Array(10).fill(98)}).ready);
 if(d.region){const bit=1<<(d.region-1);assert(chartState(d,b,m).ready);assert(!chartState(d,{...b,standing:2},m).ready);assert(!chartState(d,{...b,charts:bit},m).ready);assert(!chartState(d,{...b,grounds:bit},m).ready);assert(!chartState(d,b,{...m,boat:false}).ready);assert(!chartState(d,b,{...m,cash:c.chart_cost-1}).ready);}
 else assert(!chartState(d,b,m).ready);
}
for(const g of FIELD_GROUNDS){
 const bit=1<<(g.region-1);assert.equal(surveyTarget(g.region,0,0),null);
 assert(surveyTarget(g.region,bit,0).label.includes('Surveyed'));assert(surveyTarget(g.region,bit,bit).label.includes('Discovered'));
 assert(!fieldMarkers(0,0).some(s=>s.secret));assert.equal(fieldMarkers(0,0,bit).filter(s=>s.secret&&s.survey).length,1);
 assert.equal(fieldMarkers(0,bit,bit).filter(s=>s.secret&&!s.survey).length,1);assert(!fieldMarkers(0,0).some(s=>s.secret));
 assert.equal(fieldMarkers(0,0,bit),fieldMarkers(0,0,bit));
}
const node=()=>({children:[],dataset:{},append(...v){this.children.push(...v)},replaceChildren(...v){this.children=v}});
globalThis.document={createElement:node};const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);};
let now=0;const actions=[],ui=createTavernUI($,(op,args)=>actions.push({op,...args}),()=>now);
ui.supplies(stock);ui.open(INNS[3],m,0);assert.deepEqual(actions.at(-1),{op:'tavern_board',inn:3,request:1});
assert(!ui.receive(board(4,1)));assert(!ui.receive(board(3,0)));assert(ui.receive(board(3,1)));
assert(ui.buyChart());assert(!ui.buyChart());assert.deepEqual(actions.at(-1),{op:'buy_chart',inn:3,request:2});
assert(ui.receive(board(3,2,0,{charts:1})));assert.equal(ui.charts(),1);assert(!ui.buyChart());
$('survey-track').value='1';assert(ui.target().label.includes('Surveyed'));
assert(ui.buyMeal());assert(!ui.buyMeal());assert.deepEqual(actions.at(-1),{op:'buy_inn_meal',inn:3,request:3,window:0,revision:7});
assert(ui.supplies({...stock,revision:8}));assert(!ui.supplies(stock));assert(ui.receive(board(3,3,0,{charts:1,served:true})));assert(!ui.buyMeal());
ui.tick(6000);assert.deepEqual(actions.at(-1),{op:'tavern_board',inn:3,request:4});now=8001;ui.tick(6000);assert($('inn-feedback').textContent.includes('No confirmation'));assert(!ui.buyMeal());
ui.setGrounds(1);assert(ui.target().label.includes('Discovered'));ui.close();ui.tick(12000);assert.equal(actions.length,4);ui.reset();assert.equal(ui.charts(),0);assert.equal(ui.target(),null);
ui.open(INNS[3],m,12000);assert(ui.receive(board(3,5,2)));assert(ui.favor());assert(!ui.favor());
assert.deepEqual(actions.at(-1),{op:'inn_favor',inn:3,request:6,stage:0,revision:0,action:'accept'});
assert(ui.receive(board(3,6,2,{favor:[0,3,0,1]})));assert(!ui.favor());
assert(ui.favor(true));assert.deepEqual(actions.at(-1),{op:'inn_favor',inn:3,request:7,stage:0,revision:1,action:'abandon'});
assert(ui.receive(board(3,7,2,{favor:[0,7,0,2]})));assert(ui.favor());
assert(ui.receive(board(3,8,2,{favor:[0,3,0,3]})));assert(ui.refresh());
assert(ui.receive(board(3,9,2,{favor:[0,3,2,3]})));assert(ui.favor());
assert.deepEqual(actions.at(-1),{op:'inn_favor',inn:3,request:10,stage:0,revision:3,action:'claim'});
assert(ui.receive(board(3,10,2,{favor:[1,7,0,4]})));assert($('inn-friendship').textContent.includes('Acquaintance'));
assert($('inn-favor-memory').textContent.length>0);ui.close();
console.log('Seven inns, rumors, survey and provision gates, 21 personal favors, friendship progression and stale transactions passed.');
