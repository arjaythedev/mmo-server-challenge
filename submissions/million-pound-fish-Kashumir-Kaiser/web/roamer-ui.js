import {progressionReady} from './progression-gate.js';
// Scheduled sightings are derived from server ticks, not simulated fish entities.
// The server alone decides whether a window is still unclaimed and may be hooked.
import data from './roamers.json' with {type:'json'};
import progression from './progression.json' with {type:'json'};
export const ROAMERS=data.hunts;
export const ROAMER_RADIUS=data.radius;
const tiers=['Untrained','Initiate','Disciple','Expert','Master'];
export const roamerBySpecies=id=>ROAMERS.find(h=>h.species===id)??null;
export function roamerView(h,tick){
  if(!h||!Number.isInteger(tick)||tick<0||tick>0xffffffff)return null;
  const shifted=tick+h.offset,window=Math.floor(shifted/data.cycle_ticks),elapsed=shifted%data.cycle_ticks;
  const leg=Math.floor(elapsed/data.leg_ticks),active=leg<h.route.length;
  const [a,b]=h.route[active?leg:0];
  const remaining=active?data.leg_ticks-elapsed%data.leg_ticks:data.cycle_ticks-elapsed;
  return {hunt:h,window,active,leg,x:(a+.5)*25,y:(b+.5)*25,seconds:Math.ceil(remaining/20)};
}
let cachedTick=-1,cachedViews=[];
export function roamerViews(tick){
  if(cachedTick!==tick){cachedTick=tick;cachedViews=ROAMERS.map(h=>roamerView(h,tick)).filter(Boolean);}
  return cachedViews;
}
export function roamerNear(x,y,layer,tick){
  if(layer!==1||!Number.isFinite(x)||!Number.isFinite(y))return null;
  return roamerViews(tick).find(s=>s.active&&(s.x-x)**2+(s.y-y)**2<=ROAMER_RADIUS**2)??null;
}
export function roamerGate(h,inventory,record){
  if(!h)return {ready:false,reason:'No sighting'};
  if(!progressionReady(inventory))return {ready:false,reason:'First-catch tutorial required'};
  if(((inventory.boss_cleared??0)&h.cleared)!==h.cleared)return {ready:false,reason:'Clear required regional guardians'};
  if((record?.rank??0)<h.rank)return {ready:false,reason:progression.ranks[h.rank].name+' required'};
  if((inventory.blank??0)<h.blank||(inventory.line??0)<h.line)return {ready:false,reason:'Blank '+(h.blank+1)+' and line '+(h.line+1)+' required'};
  if((record?.school_xp?.[h.region-1]??0)<progression.mastery.school_thresholds[h.mastery])return {ready:false,reason:tiers[h.mastery]+' school mastery required'};
  return {ready:true,reason:'Server checks current sighting and claim status'};
}
export function roamerRequirement(h){
  return progression.ranks[h.rank].name+' · Blank/line '+(h.blank+1)+' · '+tiers[h.mastery]+' school mastery · '+(h.cleared===15?'all four guardians':'local guardian')+' cleared';
}
export function roamerTrackLabel(s){return s.hunt.name+' · '+(s.active?'Moves in '+s.seconds+'s':'Returns in '+s.seconds+'s');}
const colors=['#ebad6e','#c1b7ef','#e7d27e','#f0aef1'];
export function paintRoamerSighting(ctx,s,ox,oy,scale,w,h,now){
  if(!s.active)return false;
  const x=Math.round(ox+s.x*scale),y=Math.round(oy+s.y*scale);
  if(x< -70||x>w+70||y< -70||y>h+70)return false;
  // An animated shadow and wake at the scheduled sighting, not a replicated mob.
  const radius=s.hunt.species>=52?48:34,beat=(now%2400)/2400;
  const prev=ctx.globalAlpha??1;
  ctx.fillStyle='#16343e';ctx.globalAlpha=prev*.43;
  for(let i=-3;i<=3;i++){const half=Math.round(radius*Math.sqrt(1-(i/4)**2));ctx.fillRect(x-half,y+i*3,2*half,3);}
  ctx.fillStyle=colors[s.hunt.region-1];ctx.globalAlpha=prev*(.65+.25*Math.sin(beat*Math.PI));
  for(let i=0;i<12;i++){const a=i*Math.PI/6+beat*.5,rx=radius+8+Math.round(beat*9);ctx.fillRect(Math.round(x+Math.cos(a)*rx),Math.round(y+Math.sin(a)*(15+beat*4)),i%3===0?4:2,1);}
  ctx.globalAlpha=prev;return true;
}
