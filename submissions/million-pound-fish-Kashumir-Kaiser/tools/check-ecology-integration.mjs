import {visualTerrainMask as appearance} from '../web/world-layout.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import species from '../web/species.json' with {type:'json'};
import combat from '../web/combat.json' with {type:'json'};
import progression from '../web/progression.json' with {type:'json'};
import tackle from '../web/tackle.json' with {type:'json'};
import bosses from '../web/bosses.json' with {type:'json'};
import roamers from '../web/roamers.json' with {type:'json'};
import craft from '../web/spirit-crafting.json' with {type:'json'};
import supplies from '../web/supplies.json' with {type:'json'};
import field from '../web/field-ecology.json' with {type:'json'};
import collections from '../web/collections.json' with {type:'json'};
import islands from '../web/central-islands.json' with {type:'json'};
import depths from '../web/depths.json' with {type:'json'};
import conditions from '../web/conditions.json' with {type:'json'};
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trimEnd().split('\n').slice(2).map((row,y)=>Array.from(row,(v,x)=>appearance(parseInt(v,16),x,y).toString(16).toUpperCase()).join(''));
assert(species.length>=50&&species.length<=60);
assert.equal(species.length,progression.species_xp.length);
assert.equal(species.length,progression.mastery.species_credit.length);
const byId=id=>species[id-1],profiles=new Map(combat.profiles.map(p=>[p.species,p]));
assert.equal(profiles.size,combat.profiles.length);
for(const [i,s] of species.entries()){
 assert.equal(s.id,i+1);assert(s.min<=s.max&&s.min>0&&s.max<=1000000);
 assert(s.pulls>0&&s.price>0&&progression.species_xp[i]>0);
 if(s.id>=17&&!s.parent)assert(profiles.has(s.id));
 if(s.parent){assert(!profiles.has(s.id));assert.equal(s.region,byId(s.parent).region);}
 if(s.id>=22)assert.equal(s.chance+s.shoal_chance,0);
}
for(const c of collections.collections)assert.equal(c.required,c.id===6?species.length:species.filter(s=>s.region===c.id).length);
assert.equal(collections.collections.reduce((n,c)=>n+c.coins,0),4700);
assert.equal(collections.collections.reduce((n,c)=>n+c.materials,0),135);
// Check a non-circular path through the hunt weight gates: local guardians
// plus earlier unlocked giants can meet each rank, without the target itself.
let previousWeight=0;
for(const h of roamers.hunts){
 assert.equal(byId(h.species).region,h.region);assert.equal(byId(h.species).min,h.weight);assert.equal(byId(h.species).max,h.weight);
 assert.equal(profiles.get(h.species).phases.length,h.phases.length);
 const required=bosses.filter(b=>h.cleared&(1<<(b.id-1)));
 assert(required.length>0);
 assert(Math.max(previousWeight,...required.map(b=>b.weight))>=progression.ranks[h.rank].weight,'Circular weight gate: '+h.species);
 previousWeight=Math.max(previousWeight,h.weight);
 assert(h.blank<=4&&h.line<=4&&h.mastery<progression.mastery.school_thresholds.length);
 for(const p of h.phases)assert(p.quality<=150&&p.pulls>0&&p.miss_damage<=1&&p.crew_bonus<=2);
}
for(const g of field.grounds){
 const i=islands[g.region-1],h=roamers.hunts[g.region-1],b=bosses[g.region-1];
 assert.equal(byId(g.species).region,g.region);assert(byId(g.species).secret);
 assert(progression.ranks[g.rank].weight<=4000);
 const shoal=[i.cx+i.edge+9,i.cy],guardian=[i.cx+i.edge+b.offset[0],i.cy+b.offset[1]],sep=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])*25;
 for(const [cell,radius] of [[g.cell,field.secret_radius],...g.route.map(p=>[p,field.shoal_radius]),...h.route.map(p=>[p,roamers.radius])]){
  const n=Math.ceil(radius/25);
  for(let dx=-n;dx<=n;dx++)for(let dy=-n;dy<=n;dy++)if(Math.hypot(dx,dy)*25<=radius){
   assert.equal(rows[cell[1]+dy]?.[cell[0]+dx],'2');
   assert(Math.hypot(cell[0]+dx-i.cx,cell[1]+dy-i.cy)<=36,'Regional boundary');
  }
 }
 for(const p of g.route){assert(sep(p,g.cell)>field.shoal_radius+field.secret_radius);for(const q of h.route)assert(sep(p,q)>field.shoal_radius+roamers.radius);}
 for(const p of [g.cell,...g.route]){assert(sep(p,shoal)>field.shoal_radius+75);assert(sep(p,guardian)>field.shoal_radius+b.radius);}
}
for(const d of depths.bands)for(const id of d.species){assert.equal(byId(id).depth_band,d.id);assert.equal(byId(id).region,5);assert(byId(id).max<10000);}
for(const r of craft.recipes){
 const ingredient=craft.ingredients[r.ingredient-1];assert.equal(ingredient.region,r.region);assert.equal(byId(ingredient.species).region,r.region);
 const target=r.kind==='bait'?supplies.items[r.target-1]:tackle[r.target-1];assert(target);
 if(r.kind==='bait'){assert.equal(target.spirit_region,r.region);assert.equal(target.coins,0);assert.equal(r.output,3);}
 else{assert.equal(target.region,r.region);assert.equal(r.coins,Math.ceil(target.coins*3/4));assert.equal(r.materials,Math.ceil(target.materials*3/4));assert.equal(r.parts,Math.ceil(target.parts/2));}
}
let grids=0,budgets=0;
for(const chance of [field.secret_chance,field.spirit_chance]){
 const exclusive=Array(100).fill(0),ordinary=Array(100).fill(0);
 for(let raw=0;raw<10000;raw++){(raw%100<chance?exclusive:ordinary)[Math.floor(raw/100)]++;grids++;}
 assert(exclusive.every(n=>n===chance));assert(ordinary.every(n=>n===100-chance));
}
for(const r of [1,2,3,4])for(const shoal of [false,true]){
 const s=byId(5+(r-1)*3),u=byId(s.id+1),baseC=shoal?s.shoal_chance:s.chance,baseU=shoal?u.shoal_chance:u.chance;
 for(let luck=0;luck<=20;luck++)for(const bait of supplies.items.filter(d=>d.kind==='bait').concat({uncommon:0,rare:0}))for(let env=0;env<=conditions.max_bonus;env++)for(const event of [0,field.migration_bonus,field.frenzy_bonus]){
  const rareShift=Math.min(baseC,luck+Math.min(18,bait.rare)+env+event),uncommonShift=Math.min(baseC-rareShift,Math.min(18,bait.uncommon));
  const common=baseC-rareShift-uncommonShift,uncommon=baseU+uncommonShift,rare=100-common-uncommon;
  assert(common>=0&&uncommon>=0&&rare>=0&&common+uncommon+rare===100);
  assert(rare>=100-baseC-baseU);
  if(shoal&&rare>=6)assert(2<=rare-Math.floor(rare/3));
  budgets++;
 }
}
console.log('Stage 6 integration: '+species.length+' species; '+grids+' secret outcome cells; '+budgets+' modifier budgets; route, gate, combat, recipe and collection references passed.');
