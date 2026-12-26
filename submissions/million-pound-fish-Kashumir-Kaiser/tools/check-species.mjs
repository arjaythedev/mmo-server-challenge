import assert from 'node:assert/strict';
import {SPECIES,speciesById,fishName,fishArtKey,isDiscovered,EXTRA_SPECIES_MASK} from '../web/fish-visuals.js';
import {CENTRAL_ISLANDS,centralShoal,centralShoalAt,centralWaterRegion,centralCell} from '../web/central-islands.js';
import {createSpeciesArt} from '../web/species-art.js';
import {speciesRows,createSpeciesUI} from '../web/species-ui.js';
import {tideView,tideTime,variantOdds} from '../web/ecology-ui.js';
assert.equal(SPECIES.length,57);
assert.equal(new Set(SPECIES.map(s=>s.name)).size,57);
assert.equal(new Set(SPECIES.map(s=>fishArtKey(s.min,s.id))).size,57);
for(let r=0;r<=5;r++){const list=SPECIES.filter(s=>s.region===r);assert.equal(list.reduce((a,s)=>a+s.chance,0),100);assert.equal(list.reduce((a,s)=>a+s.shoal_chance,0),100);}
for(const s of SPECIES){assert.equal(speciesById(s.id),s);assert.equal(fishName(s.min,s.id),s.name);assert(s.id<=21?isDiscovered(1<<(s.id-1),s.id):s.id<=53?isDiscovered(0,s.id,1<<(s.id-22)):isDiscovered(0,s.id,0,1<<(s.id-54)));}
assert.equal(speciesRows({species_seen:0}).filter(r=>r.known).length,0);
assert.equal(speciesRows({species_seen:0x1fffff}).filter(r=>r.known).length,21);
assert.equal(speciesRows({species_seen:0x1fffff},EXTRA_SPECIES_MASK).filter(r=>r.known).length,53);
assert.equal(speciesRows({species_seen:0x1fffff},EXTRA_SPECIES_MASK,15).filter(r=>r.known).length,57);assert(!isDiscovered(0,54,0xffffffff));assert(isDiscovered(0,57,0,8));
assert.equal(speciesRows({species_seen:0},1<<11).filter(r=>r.known)[0].species.id,33);
assert(!isDiscovered(0,16,1<<11));assert(!isDiscovered(0xffffffff,33));
for(const s of SPECIES.slice(21,33)){const p=speciesById(s.parent);assert.equal(s.region,p.region);for(const key of ['min','max','pulls','price','part_yield'])assert.equal(s[key],p[key]);assert.equal(s.chance,0);assert.equal(s.shoal_chance,0);assert.equal(s.tide,p.part_yield-1);}
for(let r=1;r<=4;r++){assert.equal(tideView(0,r).phase,(r-1)%3);assert.equal(tideView(3599,r).seconds,1);assert.equal(tideView(3600,r).phase,r%3);assert.equal(tideView(10800,r).phase,(r-1)%3);}
assert.equal(tideView(0,0),null);assert.equal(tideView(0,5),null);assert.equal(tideTime(180),'3:00');assert.equal(variantOdds(7),2);assert.equal(variantOdds(65),21);
let fills=0,draws=0;
const frames=new Map();
const g={
 fillRect(x,y,w,h){
  assert([x,y,w,h].every(Number.isInteger));
  assert(x>=0&&y>=0&&w>0&&h>0&&x+w<=190&&y+h<=SPECIES.length*20);
  const f=Math.floor(x/38),row=Math.floor(y/20);
  assert(x+w<=(f+1)*38&&y+h<=(row+1)*20,'Artwork crosses a frame boundary');
  const key=row*5+f;
  frames.set(key,(frames.get(key)??0)+w*h);
  fills++;
 },
 drawImage(...a){assert(a.slice(1).every(Number.isFinite));draws++;}
};
globalThis.document={createElement:()=>({getContext:()=>g})};
for(const s of SPECIES.slice(33,41)){const p=speciesById(s.mutation_of);assert.equal(s.region,p.region);assert.equal(s.rarity,'Mutated');assert(s.min>=2000&&s.max<10000&&s.pulls>p.pulls);assert.equal(s.chance,0);assert.equal(s.shoal_chance,0);assert.equal(s.parent,undefined);}
assert(isDiscovered(0,41,1<<19));assert(!isDiscovered(0,16,1<<19));
assert(isDiscovered(0,49,1<<27));assert(!isDiscovered(0,17,1<<27));assert.equal(EXTRA_SPECIES_MASK,0xffffffff);assert(isDiscovered(0,53,0x80000000));assert(!isDiscovered(0,52,0x80000000));
for(const s of SPECIES.slice(41,49)){assert.equal(s.region,5);assert.equal(s.depth_band,Math.floor((s.id-42)/2));assert.equal(s.part_yield,0);assert.equal(s.parent,undefined);assert(s.max<10000);}
const art=createSpeciesArt();for(const s of SPECIES.filter(s=>s.id!==17))for(let f=0;f<5;f++)assert(art.blit(g,s.id,f,0,0,2));assert(!art.blit(g,17,0,0,0));assert.equal(draws,280);assert(fills>100);
assert.equal(frames.size,280);
for(const [key,area] of frames){
 assert.notEqual(Math.floor(key/5),16,'Legendary fish uses its own atlas');
 assert(area>100,'Species sprite missing from atlas');
}
for(let t=0;t<2000;t+=59){
 let writes=0;
 const water={globalAlpha:.71,fillRect(x,y,w,h){
  assert([x,y,w,h].every(Number.isInteger)&&w>0&&h>0);
  assert(this.globalAlpha>=0&&this.globalAlpha<=.71);
  writes++;
 }};
 const pose={scale:2,tension:.95};
 art.wake(water,20,25,pose,t);assert.equal(water.globalAlpha,.71);
 art.spray(water,20,25,pose,t);assert.equal(water.globalAlpha,.71);
 assert(writes>12&&writes<=32);
}
for(const i of CENTRAL_ISLANDS){const p=centralShoal(i);assert.equal(centralShoalAt(p.x,p.y,1),i);assert.equal(centralShoalAt(p.x,p.y,3),null);assert.equal(centralWaterRegion(p.x,p.y),i);for(let x=-75;x<=75;x+=25)for(let y=-75;y<=75;y+=25)if(x*x+y*y<=75**2){assert.equal(centralCell(Math.floor((p.x+x)/25),Math.floor((p.y+y)/25)),null);assert.equal(centralWaterRegion(p.x+x,p.y+y),i);}}
const canvasContext={fillRect(){},fillText(){}};
const node=()=>({children:[],dataset:{},append(...v){this.children.push(...v)},replaceChildren(...v){this.children=v},setAttribute(){},getContext:()=>canvasContext});
globalThis.document={createElement:node};const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);};
const ui=createSpeciesUI($,{fishPortrait(){}});
ui.render({species_seen:0});assert.equal($('species-count').textContent,'0 / 57 discovered');
assert(ui.receive(1<<11));ui.render({species_seen:0});assert.equal($('species-count').textContent,'1 / 57 discovered');
assert(!ui.receive(EXTRA_SPECIES_MASK+1));assert(!ui.receive(-1));assert(!ui.receive(1.5));
ui.updateTides(0);assert($('species-tides').textContent.includes('Dragonhook · Rising tide 3:00'));assert($('species-conditions').textContent.includes('Dragonhook'));assert($('species-conditions').textContent.includes(' pp'));
ui.updateTides(3600);assert($('species-tides').textContent.includes('Dragonhook · High tide 3:00'));
const list=$('species-list').children;ui.render({species_seen:0});assert.equal($('species-list').children,list);
assert(ui.receive(0,1,1));ui.render({species_seen:0});assert.equal($('species-count').textContent,'1 / 57 discovered');assert.equal(ui.grounds(),1);assert($('secret-grounds').children[0].textContent.includes('Discovered'));assert(!ui.receive(0,16,0));assert(!ui.receive(0,0,16));
ui.reset();ui.render({species_seen:0});assert.equal($('species-count').textContent,'0 / 57 discovered');
console.log('57 species identities, 280 cached animation frames, split discovery masks, atlas refresh/reset, tide windows and four regional shoals passed.');
