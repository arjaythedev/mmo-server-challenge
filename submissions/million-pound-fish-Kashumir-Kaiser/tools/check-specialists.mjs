import {visualTerrainMask as appearance} from '../web/world-layout.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SPECIALISTS,PRODUCTION_RECIPES,specialistPosition,specialistNear,laborPrice,commissionRevision,specialistOffers,validSpecialistResult,createSpecialistUI} from '../web/specialist-ui.js';
import {COMPONENTS} from '../web/tackle-ui.js';
import {SKIFF_ITEMS} from '../web/skiff-ui.js';
import {supplyById} from '../web/supplies-ui.js';
import town from '../web/starter-town.json' with {type:'json'};
import islands from '../web/central-islands.json' with {type:'json'};
const terrain=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trimEnd().split('\n').slice(2).map((row,y)=>Array.from(row,(v,x)=>appearance(parseInt(v,16),x,y).toString(16).toUpperCase()).join(''));
const inv={boat:true,cash:10000,material:1000,blank:4,line:4,blueprints:15,boss_cleared:15,regional_parts:[100,100,100,100],kit:[0,[0,0,0,0],7,8],refine:[0,[10,10,10,10]],ferry_ticket:null};
const stock={stock:Array(10).fill(0),bait:0,revision:8},skiff=[0,0,0,9];
assert.equal(SPECIALISTS.length,6);assert.equal(PRODUCTION_RECIPES.length,6);
assert.equal(new Set(SPECIALISTS.map(d=>d.actor)).size,6);
for(const d of SPECIALISTS){
 const p=specialistPosition(d);assert.equal(terrain[d.cell[1]][d.cell[0]],d.layer===0?'1':'8');
 assert.equal(specialistNear(p.x,p.y,d.layer),d);assert.equal(specialistNear(p.x,p.y+37,d.layer),null);assert.equal(specialistNear(p.x,p.y,1),null);
 if(d.layer===0)assert(town.actors.some(a=>a.id===d.actor&&a.job===d.job&&a.path.length===1&&a.path[0].every((v,i)=>v===d.cell[i])));
 else{const i=islands[d.region-1];assert(i.roads.some(([x,y])=>x+i.cx===d.cell[0]&&y+i.cy===d.cell[1]));assert(i.plots.some(([x,y,j])=>x+i.cx===d.cell[0]&&y+i.cy===d.cell[1]-1&&j===d.job));}
}
assert.equal(town.actors.filter(a=>a.job===0).length,4);
assert.deepEqual([0,75,1100,260].map(laborPrice),[0,68,990,234]);
const rod=SPECIALISTS[0],fresh={...inv,boat:false,blank:0,line:0};
assert.equal(commissionRevision(fresh),0);assert.equal(commissionRevision({...fresh,blank:1,line:2}),513);
assert(specialistOffers(rod,fresh,stock,skiff,0).every(o=>o.ready&&o.service==='commission'));
assert(!specialistOffers(rod,inv,stock,skiff,0).some(o=>o.ready));
for(const t of [0,99,100]){const offers=specialistOffers(rod,{...fresh,finish:100},stock,skiff,t);assert(!offers.some(o=>o.service==='commission'&&o.ready));assert.equal(offers.find(o=>o.service==='collect').ready,t===100);}
for(const d of SPECIALISTS.filter(d=>d.kind==='bait'||d.kind==='medicine')){
 const recipes=PRODUCTION_RECIPES.filter(r=>r.kind===d.kind),offers=specialistOffers(d,inv,stock,skiff,0);
 assert.equal(recipes.length,3);assert.equal(offers.length,3);
 for(const r of recipes){const item=supplyById(r.item);assert.equal(r.rank,item.min_rank);assert.equal(r.quantity,3);assert(r.coins<r.quantity*item.coins&&r.materials>0);assert.equal(item.kind==='bait',d.kind==='bait');}
 assert(offers.every(o=>o.ready&&o.service==='produce'&&o.revision===8));
 for(const m of [{...inv,boat:false},{...inv,cash:0},{...inv,material:0},{...inv,kit:[0,[],7,0]}])assert(!specialistOffers(d,m,stock,skiff,0).some(o=>o.ready));
 assert(!specialistOffers(d,inv,{...stock,stock:Array(10).fill(97)},skiff,0).some(o=>o.ready));
 assert(!specialistOffers(d,inv,null,skiff,0).some(o=>o.ready));
}
for(const d of SPECIALISTS.filter(d=>d.kind==='forge')){
 const defs=COMPONENTS.filter(c=>c.region===d.region&&!c.mythic),offers=specialistOffers(d,inv,stock,skiff,0);assert.equal(defs.length,3);assert.equal(offers.length,3);
 assert(offers.every(o=>o.service==='forge'&&o.ready&&o.revision===7&&defs.some(c=>c.id===o.target)));
 const legendary=defs.find(c=>c.tier===2),rare=defs.find(c=>c.tier===1);
 assert(!specialistOffers(d,{...inv,boss_cleared:0},stock,skiff,0).find(o=>o.target===legendary.id).ready);
 assert(!specialistOffers(d,{...inv,blueprints:0},stock,skiff,0).find(o=>o.target===rare.id).ready);
 const owned={...inv,kit:[1<<(legendary.id-1),[0,0,0,0],7,8],refine:[2<<((legendary.id-1)*2),[10,10,10,10]]};
 assert(specialistOffers(d,owned,stock,skiff,0).find(o=>o.target===legendary.id).ready);
 for(const m of [{...owned,boss_cleared:0},{...owned,refine:[owned.refine[0],[0,0,0,0]]}])assert(!specialistOffers(d,m,stock,skiff,0).find(o=>o.target===legendary.id).ready);
}
const yard=SPECIALISTS[4];assert.equal(specialistOffers(yard,inv,stock,skiff,0).length,7);assert.equal(SKIFF_ITEMS.length,7);
assert(specialistOffers(yard,inv,stock,skiff,0).every(o=>o.service==='buy_skiff'&&o.ready&&o.revision===9));
for(const m of [{...inv,boat:false},{...inv,ferry_ticket:[1,1]},{...inv,cash:0},{...inv,kit:[0,[],7,0]}])assert(!specialistOffers(yard,m,stock,skiff,0).some(o=>o.ready));
const installed=specialistOffers(yard,inv,stock,[17,1,5,10],0);assert(!installed.find(o=>o.target===1).ready);assert(installed.find(o=>o.target===0).ready);assert(installed.find(o=>o.target===8).ready);
assert(!validSpecialistResult({site:6,request:0,ok:true,message:'x'}));assert(!validSpecialistResult({site:0,request:-1,ok:true,message:'x'}));
const node=()=>({children:[],dataset:{},append(...v){this.children.push(...v)},replaceChildren(...v){this.children=v}});
globalThis.document={createElement:node};const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);};
let now=0;const sent=[],ui=createSpecialistUI($,(op,args)=>sent.push({op,...args}),()=>now);
ui.supplies(stock);ui.skiff(skiff);ui.open(SPECIALISTS[1],inv,0);
assert(ui.submit('produce',1));assert(!ui.submit('produce',1));assert.deepEqual(sent.at(-1),{op:'specialist_work',site:1,service:'produce',target:1,revision:8,request:1});
assert(!ui.receive({site:2,request:1,ok:true,message:'Wrong site'}));assert(!ui.receive({site:1,request:0,ok:true,message:'Old request'}));
assert(ui.supplies({...stock,revision:9}));assert(!ui.supplies(stock));assert(ui.receive({site:1,request:1,ok:true,message:'Prepared'}));assert.equal($('specialist-feedback').textContent,'Prepared');
assert(ui.submit('produce',1));assert.equal(sent.at(-1).revision,9);now=8001;ui.tick(100);assert($('specialist-feedback').textContent.includes('No confirmation'));
ui.close();assert(!ui.submit('produce',1));assert(!ui.receive({site:1,request:2,ok:true,message:'Late'}));
ui.open(rod,{...fresh,finish:100},99);assert(!ui.submit('collect',0));ui.tick(100);assert(ui.submit('collect',0));assert.equal(sent.at(-1).service,'collect');
ui.reset();assert.equal(ui.current(),null);
console.log('Six workshops, six production recipes, shared pricing, progression gates, stale responses and legal service sites passed.');
