import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createResidentTalk,mainlandLines} from '../web/resident-talk.js';
import {createDomesticPlan} from '../web/domestic-art.js';
import {createVillageGroundPlan} from '../web/village-ground.js';
import {createVegetationPlan} from '../web/vegetation-art.js';
import {createPetCare} from '../web/pet-care.js';
import {createResidents} from '../web/residents.js';
import {CENTRAL_ISLANDS,centralCell,centralPort,centralShop} from '../web/central-islands.js';
import {STARTER_TOWN,beachBand,ridgeHeight,arterialRoad,pierPart,starterProp,visualTerrainMask,coastalFishingAt} from '../web/world-layout.js';
import {compileTownSchedules,townActivityPose,paintTownActivity} from '../web/town-activity.js';
import {NPCS,masterPosition} from '../web/masters.js';
import taverns from '../web/taverns.json' with {type:'json'};
import specialists from '../web/specialists.json' with {type:'json'};

const terrain=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/).slice(2);
const mask=(x,y)=>visualTerrainMask(parseInt(terrain[y][x],16),x,y);
const locals=createResidents(CENTRAL_ISLANDS);
const all=[...STARTER_TOWN.actors,...locals],schedules=compileTownSchedules(all);
assert.equal(schedules.size,all.length,'Duplicate NPC identity');
assert.equal(new Set(locals.map(n=>n.lines[0])).size,locals.length,'Duplicate greeting');
const names=all.map(n=>n.name).filter(Boolean);
assert.equal(new Set(names).size,names.length,'Duplicate resident name');
assert(locals.filter(n=>n.layer===0).length>=60);
for(const i of CENTRAL_ISLANDS)assert(locals.filter(n=>centralCell(...n.path[0])?.island===i).length>=18);

// Service anchors and every cell along each additional walk are reserved.
// Existing long-distance walkers use the other side of shared roads.
const reserved=new Set();
const marketFloor=(u,v)=>!starterProp(u,v)&&STARTER_TOWN.marketAreas.some(area=>
  area.rects.some(([x,y,w,h])=>u>=x&&u<x+w&&v>=y&&v<y+h));
function reserve({x,y}){reserved.add(Math.floor(y/25)*400+Math.floor(x/25));}
for(const i of CENTRAL_ISLANDS){reserve(centralPort(i));reserve(centralShop(i));}
for(const master of NPCS)reserve(masterPosition(master));
for(const {cell:[x,y]} of [...taverns.inns,...specialists.sites])reserved.add(y*400+x);
for(const n of STARTER_TOWN.actors)if(n.path.length===1){
  const [[x,y]]=n.path;
  reserved.add(y*400+x);
}

let positions=0;
for(const n of locals){
  assert(n.name&&n.role&&n.lines.length===2&&n.lines.every(line=>line&&line.length<100));
  assert([5,6,9,10,11,12,13].includes(n.job),'Resident should use an ordinary civilian sprite');
  const [[x,y],[X,Y]]=n.path;
  assert((x===X)!==(y===Y),'Each new route needs distinct endpoints on a straight street');
  for(let u=Math.min(x,X);u<=Math.max(x,X);u++)for(let v=Math.min(y,Y);v<=Math.max(y,Y);v++){
    assert(!reserved.has(v*400+u),n.name+' crosses a reserved stop at '+[u,v]);
    reserved.add(v*400+u);
    assert(mask(u,v)&(n.layer===3?8:1));
    assert(n.layer===3?['road','pier'].includes(centralCell(u,v)?.kind):arterialRoad(u,v)||pierPart(u,v)==='pier'||marketFloor(u,v));
  }
  const schedule=schedules.get(n.id);
  for(const leg of schedule.segments){
    if(leg.activity==='fish'){
      assert(coastalFishingAt(leg.a.x,leg.a.y,n.layer));
      assert.equal(mask(X,Y+1),2,'Pier float should land on open water');
    }
    for(let phase=leg.start+1;phase<leg.end;phase+=293){
      const pose=townActivityPose(schedule,phase-schedule.offset);
      assert.equal(pose.activity,leg.activity);
      assert(mask(Math.floor(pose.wx/25),Math.floor(pose.wy/25))&(n.layer===3?8:1));
      let bodies=0;
      paintTownActivity({fillRect(x,y,w,h){
        assert([x,y,w,h].every(Number.isInteger)&&w>0&&h>0&&this.fillStyle);
        assert(x>=-32&&x+w<=32&&y>=-34&&y+h<=38,'Prop out of bounds');
      }},{...pose,job:n.job,resident:n.kind,accent:'#aaa',step:pose.frame,px:0,py:0,activityAge:pose.age},()=>bodies++);
      assert.equal(bodies,1);
      positions++;
    }
  }
}
console.log('Verified',locals.length,'residents across seven settlements and',positions,'poses.');

// Exercise conversations across all original and added walking routes.
// Check the actual words, independently of a character's nameplate.
const talk=createResidentTalk(),spoken=new Set(),walkers=all.filter(n=>n.path.length>1);
const shortLine=s=>assert(s&&s.length<=82&&!/undefined|null|[\r\n]/.test(s),'Bad dialogue line '+s);
for(const walker of walkers){
  const name=walker.name,lines=walker.kind?walker.lines:mainlandLines(name);
  assert.equal(lines?.length,2,'Missing opener for '+name);
  const speaker={character:{name,lines},resident:walker.kind,layer:walker.layer??0};
  const inventory=Object.freeze({quest:walker.kind==='fish'?'ready':'complete'});
  const first=talk(speaker,inventory);
  assert.deepEqual(first.slice(0,2),lines);
  assert.equal(first.length,['fish','retired'].includes(walker.kind)?3:2);
  for(const line of [...first,...talk(speaker,inventory),...talk(speaker,inventory)]){
    shortLine(line);
    assert(!spoken.has(line),'Repeated story for '+name+' · '+line);
    spoken.add(line);
  }
  // A completed cycle doesn't repeat one-time hints.
  assert.deepEqual(talk(speaker,inventory),lines);
}
const guide={character:{name:'Guide',lines:['This is a service.']}};
assert.deepEqual(talk(guide),guide.character.lines);
const angler=locals.find(n=>n.kind==='fish'),speaker={character:angler,resident:angler.kind};
const later=createResidentTalk();
assert.equal(later(speaker,{quest:'available'}).length,2);
assert.equal(later(speaker,{quest:'ready'}).length,2);
assert.equal(later(speaker,{quest:'ready'}).length,1);

const ground=createVillageGroundPlan(STARTER_TOWN,mask,beachBand,ridgeHeight,pierPart);
const plan=createDomesticPlan(STARTER_TOWN,ground,mask,beachBand,ridgeHeight,pierPart,createVegetationPlan(mask,ground));
const pets=plan.all.filter(a=>a.kind==='cat'||a.kind==='dog'),care=createPetCare();
assert.equal(new Set(pets.map(a=>a.name)).size,pets.length,'Duplicate pet names');
const introductions=new Set();
let now=0;
for(const a of pets){
  assert(a.name&&!names.includes(a.name));
  const messages=new Set();
  for(const delay of [3000,300,3000,300]){
    now+=delay;care.begin(now,a.island?3:0,320,200);
    const item={a,x:184,y:100,p:{x:184,y:100,state:'walk'}};
    care.observe(item);
    assert.equal(care.nearest(),item);
    const response=care.greet(item);
    shortLine(response);
    assert(response.startsWith(a.name+' '));
    const tail=response.slice(a.name.length);
    assert(!introductions.has(tail),'Reused pet greeting '+tail);
    introductions.add(tail);
    messages.add(response);
  }
  assert.equal(messages.size,4,'Pet forgot prior visits '+a.name);
  now+=3000;care.begin(now,0,320,200);
  const resting={a,x:184,y:100,p:{x:184,y:100,state:'sleep'}};
  care.observe(resting);
  const response=care.greet(resting);
  shortLine(response);assert(!messages.has(response));
  assert(!introductions.has(response.slice(a.name.length)));
  introductions.add(response.slice(a.name.length));
  // A sleeping greeting should leave the first awake greeting available.
  const night=createPetCare();
  night.begin(0,0,320,200);night.observe(resting);assert.equal(night.greet(resting),response);
  const waking={a,x:184,y:100,p:{x:184,y:100,state:'sleep'}};
  night.begin(200,0,320,200);night.observe(waking);
  assert.equal(waking.p.state,'happy');
  assert.equal(night.greet(waking),messages.values().next().value);
}
console.log('Verified',spoken.size,'distinct lines for',walkers.length,'walkers and repeat visits for',pets.length,'named pets.');
