import assert from 'node:assert/strict';
import {guestStory,storyWaypoint} from '../web/guest-stories.js';
import {guestGlow,waterSign,SIGNS} from '../web/guest-story-art.js';
import {TRIALS,createLegendaryUI} from '../web/legendary-ui.js';
import {QUESTS,questById,questsForMaster} from '../web/master-quest-ui.js';
import {masterPosition} from '../web/masters.js';
import {FIELD_GROUNDS,groundPosition,fieldMarkers,paintField} from '../web/field-ui.js';
import {centralPort} from '../web/central-islands.js';

const rows=QUESTS.map(()=>[0,0,0,0,0]);
const inv={quest:'complete',school_quests:rows,learned_skills:0,blank:3};
const record={rank:8,school_xp:[150,150,150,150]};
const set=(q,state)=>{rows[q.id-1]=[state,state>=3?q.objectives[0].goal:0,state>=3?q.objectives[1]?.goal??0:0,Number(state===4),0];};
const nodes=new Map(),$=key=>{if(!nodes.has(key))nodes.set(key,{});return nodes.get(key);};
let request;
const ui=createLegendaryUI($,(_,args)=>{request=args.request;});
assert.equal(new Set(SIGNS.map(s=>s.name)).size,4);
for(const t of TRIALS){
 const g=FIELD_GROUNDS[t.region-1],bit=1<<(t.region-1);
 const second=questById(t.prerequisite);
 const first=questsForMaster(t.guest).find(q=>q.category==='side'&&q.id!==second.id);
 const story=(extra={})=>guestStory(t.region,{inventory:inv,record,...extra});
 assert.equal(story({inventory:null}).subject,null);
 assert.equal(story().subject.id,t.region);
 assert(![story().hint,story().title,story().story].join(' ').includes(t.name));
 const {island,guest}=story();
 const visit=storyWaypoint(guest,island,3),port=storyWaypoint(guest,null,1);
 assert.deepEqual([visit.x,visit.y],Object.values(masterPosition(guest)));
 assert.deepEqual([port.x,port.y],Object.values(centralPort(island)));
 for(const q of [first,second]){
  const before=story();
  assert(before.hint.includes(questById(q.prerequisites.at(-1)).title));
  assert(!before.hint.includes(q.title));
  for(const id of q.prerequisites)set(questById(id),4);
  set(q,1);assert.equal(story().title,q.title);assert.equal(story().subject.id,t.guest);
  set(q,2);assert(story().hint.includes(q.objectives[0].label));
  set(q,3);assert.equal(story().phase,'Ready to report');set(q,4);
 }
 assert.equal(story().ground,null);
 assert(!story().story.includes(g.name));
 assert(story().hint.includes('skiff'));
 assert(story({record:{rank:0}}).hint.includes('Blank'));
 assert(story({grounds:bit}).hint.includes('Skills'));
 const site=storyWaypoint(guest,null,1,story({grounds:bit}).ground);
 assert.deepEqual([site.x,site.y],Object.values(groundPosition(g)));
 inv.learned_skills|=1<<(t.skill-1);
 assert(story({grounds:bit}).hint.includes(guest.name));
 assert(story({grounds:bit}).title!==t.name);
 for(let state=0;state<10;state++){
  ui.open(t.guest);
  assert(!ui.receive({guest:t.guest,request:request-1,state}));
  assert(ui.receive({guest:t.guest,request,state}));ui.close();
  assert.equal(ui.boards()[t.region-1],state);assert(!ui.interact());
  const v=story({boards:ui.boards(),grounds:bit});
  if(state>0)assert.equal(v.title,state>=5?t.expedition_name:t.name);
  else assert.notEqual(v.title,t.name);
 }
 assert.equal(story({titles:bit<<4|bit}).board,9);
 ui.reset();assert(ui.boards().every(n=>n===0));
 const pixels=[],ctx={canvas:{width:500},globalAlpha:.89,fillRect(...coords){
  assert(coords.every(Number.isInteger));
  assert(this.globalAlpha>=0&&this.globalAlpha<=.89);
  pixels.push([this.fillStyle,this.globalAlpha,...coords]);
 }};
 const paint=(f,t)=>{pixels.length=0;f(t);assert.equal(ctx.globalAlpha,.89);assert(pixels.length>20&&pixels.length<250);return JSON.stringify(pixels);};
 for(const draw of [(t,r)=>waterSign(ctx,guest.island,100,50,t,r),(t,r)=>guestGlow(ctx,{visible:true,master:guest,px:20,py:30},t,r)]){
  assert.equal(paint(t=>draw(t,true),1000),paint(t=>draw(t,true),1965));
  assert.notEqual(paint(t=>draw(t,false),1000),paint(t=>draw(t,false),1965));
 }
 const p=groundPosition(g);
 function glimpse(d){
  pixels.length=0;paintField(ctx,p.x+d,p.y,1,0,0,200-p.x,100-p.y,1,400,200,512);
  return pixels.some(([color])=>color===SIGNS[t.region-1].color);
 }
 assert(glimpse(149));assert(!glimpse(151));
 assert(!fieldMarkers(0,0).some(s=>s.secret));
}
console.log('Four guest trails, eight chapters, discovery gates, 40 guest snapshots, seal tracking and reduced-motion signs passed.');
