// Client-only schedules. Positions are continuous on the authored roads;
// occupations, tools and play do not participate in server simulation.
import {townColours} from './civilian-art.js';
const hash=(n)=>Math.imul(n+71,2654435761)>>>0;
const mod=(x,n)=>((x%n)+n)%n;
const fixed=['market','forge','serve','signal','story'];
const activities={
 5:{travel:'crate',stops:{0:['load',3200],5:['load',4800]}},
 6:{travel:'basket',stops:{0:['shells',4000],3:['shells',3500]}},
 7:{stops:{0:['idle',1000],4:['ballThrow',6400]}},
 8:{stops:{0:['idle',1000],3:['ballCatch',6400]}},
 9:{stops:{0:['idle',1600],2:['water',5600],3:['water',4400]}},
 10:{travel:'basket',stops:{0:['fruit',2400],2:['fruit',5200],3:['fruit',3500]}},
 11:{stops:{0:['rest',5000],3:['rest',6000]}},
 12:{travel:'basket',stops:{0:['idle',1400],2:['provisions',4500]}},
 13:{travel:'tools',stops:{0:['saw',4400],3:['saw',5000]}},
 14:{stops:{0:['hop',2800],3:['hop',3600]}},
 15:{stops:{0:['butterfly',3600],2:['butterfly',4400]}},
 16:{stops:{0:['tackle',3600],1:['fish',16800]}},
 17:{travel:'basket',stops:{0:['fruit',3200],2:['provisions',4200]}},
 21:{travel:'basket',stops:{0:['water',4200],3:['fruit',3200]}},
 22:{stops:{0:['hop',2800],1:['butterfly',3600]}},
 26:{stops:{0:['tackle',3600],2:['fish',12000]}},
 27:{stops:{0:['butterfly',2800],1:['hop',3600]}},
 29:{travel:'basket',stops:{0:['idle',2000],1:['provisions',5200]}},
 30:{travel:'basket',stops:{0:['idle',2000],1:['provisions',5600]}},
 31:{travel:'basket',stops:{0:['idle',2000],2:['provisions',4800]}}
};
const center=([x,y])=>({x:(x+.5)*25,y:(y+.5)*25});
export const serviceActivity=job=>fixed[job]||'idle';
export function compileTownSchedules(actors){
 const schedules=new Map();
 for(const actor of actors){
  const path=actor.path.map(center),cfg=actor.routine??activities[actor.id]??{},speed=actor.job===9||actor.job===10?28:actor.job===13?11:18;
  const segments=[];let duration=0,playStart=-1;
  const add=(a,b,ms,activity,dir)=>{
   if(ms<=0)return;
   if(activity==='ballThrow'||activity==='ballCatch')playStart=duration;
   segments.push({start:duration,end:duration+ms,a,b,activity,dir});duration+=ms;
  };
  const direction=(a,b,prev)=>b.x===a.x?prev:Number(b.x<a.x);
  const stop=(i,dir,endpoint)=>{
   const [activity,ms]=cfg.stops?.[i]??['idle',endpoint?1800:0];
   add(path[i],path[i],ms,activity,activity==='ballThrow'?0:activity==='ballCatch'?1:activity==='fish'?0:dir);
  };
  if(path.length===1){
   add(path[0],path[0],8000,serviceActivity(actor.job),0);
  }else{
   let dir=direction(path[0],path[1],0);
   stop(0,dir,true);
   for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i];dir=direction(a,b,dir);
    add(a,b,Math.hypot(b.x-a.x,b.y-a.y)/speed*1000,cfg.travel||'walk',dir);
    stop(i,dir,i===path.length-1);
   }
   // Same route in reverse. Work stops happen on the outward leg only.
   for(let i=path.length-1;i>0;i--){
    const a=path[i],b=path[i-1];dir=direction(a,b,dir);
    add(a,b,Math.hypot(b.x-a.x,b.y-a.y)/speed*1000,cfg.travel||'walk',dir);
   }
  }
  schedules.set(actor.id,{id:actor.id,job:actor.job,speed,segments,duration,offset:hash(actor.id)%18000,playStart});
 }
 // Finn and Poppy finish at neighboring authored plaza cells. Align the
 // start of their play segment; pad the shorter loop with a home pause.
 const pair=[schedules.get(7),schedules.get(8)];
 if(pair.every(s=>s&&s.playStart>=0)){
  const period=Math.max(...pair.map(s=>s.duration))+2000;
  for(const s of pair){
   const first=s.segments[0].a;
   s.segments.push({start:s.duration,end:period,a:first,b:first,activity:'idle',dir:0});
   s.duration=period;s.offset=s.playStart;
  }
 }
 return schedules;
}
export function townActivityPose(s,now){
 const phase=mod(now+s.offset,s.duration);
 // Small immutable segment lists, no allocations or path-length sums per leg.
 const q=s.segments.find(q=>phase<q.end)??s.segments.at(-1);
 const age=phase-q.start,t=age/(q.end-q.start),walking=q.a!==q.b;
 const wx=q.a.x+(q.b.x-q.a.x)*t,wy=q.a.y+(q.b.y-q.a.y)*t;
 return {wx,wy,dir:q.dir,walking,activity:q.activity,age,frame:walking?1+Math.floor(age*s.speed/4000)%2:0};
}
// Animated props are small pixel strokes, drawn only for visible NPCs.
// The existing cached body sprites remain the main draw, with role-specific
// hand/arm overlays. Anchors are the same feet used by NPC hit testing.
export function paintTownActivity(g,npc,blit){
 const {px:x,py:y,dir=0,activity='idle',activityAge:age=0,job}=npc;
 const sign=dir?-1:1,phase=Math.floor(age/300)%4,skin=townColours[job]?.skin??'#e4b58d';
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(Math.round(x+u),Math.round(y+v),w,h);};
 const R=(u,v,w,h,c)=>r(dir?-u-w:u,v,w,h,c);
 const line=(x0,y0,x1,y1,c)=>{
  // Pixel-aligned 1px line, including the endpoint.
  x0=Math.round(x0);y0=Math.round(y0);x1=Math.round(x1);y1=Math.round(y1);
  const dx=Math.abs(x1-x0),sx=x0<x1?1:-1,dy=-Math.abs(y1-y0),sy=y0<y1?1:-1;let e=dx+dy;
  for(;;){r(x0,y0,1,1,c);if(x0===x1&&y0===y1)break;const e2=2*e;if(e2>=dy){e+=dy;x0+=sx;}if(e2<=dx){e+=dx;y0+=sy;}}
 };
 const basket=(u,v,fruit=false)=>{
  R(u,v,8,6,'#79543d');R(u+1,v+1,6,4,'#ba925f');R(u+1,v+2,6,1,'#e0b57a');
  R(u+2,v-2,4,1,'#c8a16d');R(u+1,v-1,1,2,'#a17a50');R(u+6,v-1,1,2,'#a17a50');
  if(fruit){R(u+1,v,2,2,'#ce8950');R(u+4,v,3,2,'#d4a24f');}
 };
 const spark=(u,v)=>{if(phase===2){R(u,v,1,3,'#eec272');R(u-1,v+1,3,1,'#fae0a2');}};
 let lift=0;
 if(activity==='hop')lift=[0,2,4,2][phase];
 if(activity==='ballCatch'&&mod(age,1600)>600&&mod(age,1600)<1050)lift=2;
 blit(x-12,y-23-lift);
 // A few stitches and accessories distinguish people sharing a body sprite.
 // All follow the same head and shoulder bob as paintTownsperson.
 if(npc.resident){
  const top=-23+(job===9||job===10?4:0)-(npc.step===2?1:0)-lift;
  const trim=npc.accent,ink='#20283a',linen='#fff2cc';
  if(npc.resident==='garden'||npc.resident==='fish'){
   R(-6,top+1,12,4,ink);R(-5,top+1,10,3,'#d99b43');R(-4,top+1,7,1,'#ffe191');
   R(-5,top+3,10,1,trim);R(-9,top+4,19,2,ink);R(-8,top+4,17,1,'#f4bf57');
   if(npc.resident==='garden'){R(-6,top,2,3,'#285e4d');R(-5,top+1,3,1,'#82cf68');}
   else{R(5,top+2,2,2,'#ed5458');R(6,top+3,1,2,linen);}
  }else if(npc.resident==='sweep'){
   R(-5,top+2,10,2,linen);R(-3,top+1,6,1,linen);R(-7,top+3,3,2,trim);
   R(-6,top+4,11,1,trim);R(-3,top+14,7,5,'#347591');
   R(-3,top+14,7,1,'#79c8cc');R(-1,top+16,3,2,'#60a4ba');
  }else if(npc.resident==='paint'){
   R(-7,top+2,14,3,ink);R(-5,top+1,11,3,'#ac3558');R(-5,top+2,6,1,'#f87676');
   R(-6,top+2,1,2,'#c55570');R(-4,top+4,9,1,trim);
   R(-5,top,1,3,linen);R(-7,top-1,2,2,linen);
  }else if(npc.resident==='skip'){
   R(-5,top+3,11,2,trim);R(-6,top+3,3,1,linen);R(-8,top+4,3,2,trim);
  }else if(npc.resident==='chase'||npc.resident==='fruit'||npc.resident==='shell'){
   R(-6,top+3,3,3,trim);R(-5,top+4,1,1,linen);
   R(-4,top+12,8,1,trim);R(-2,top+13,3,1,trim);
  }else if(npc.resident==='crate'){
   R(-6,top+4,12,2,trim);R(-8,top+5,3,2,trim);R(-5,top+4,5,1,linen);
  }else{
   R(-3,top+12,7,1,trim);R(0,top+13,2,2,trim);
  }
 }
 if(activity==='idle'||activity==='walk'||activity==='crate')return;
 if(activity==='market'){
  R(10,-6,8,5,'#705b42');R(11,-7,6,2,'#a8b4a3');R(14,-11,1,4,'#82664a');
  R(11,-12,7,1,'#b5bfb0');if(phase<2){R(12,-14,5,2,'#608b8c');R(16,-15,1,1,'#e8d3a4');}
 }else if(activity==='forge'){
  R(10,-3,8,3,'#66534a');R(9,-7,10,3,'#778584');R(11,-7,5,1,'#c1c7ae');spark(14,-9);
 }else if(activity==='serve'){
  if(phase===1||phase===2){R(9,-18-phase,1,2,'#dad7bc');R(11,-21-phase,1,2,'#d7d8c5');}
 }else if(activity==='signal'){
  if(phase<2){R(7,-17,2,7,skin);R(8,-18,7,2,'#6f94a0');R(13,-17,3,4,'#d7b46d');}
 }else if(activity==='story'){
  if(phase<2){R(6,-12,5,2,'#a5a476');R(10,-13,3,3,skin);}
 }else if(activity==='load'){
  const v=[-7,-10,-13,-10][phase];
  R(3,v,10,7,'#79543c');R(4,v+1,8,5,'#c69b64');R(4,v+1,8,1,'#eed2a0');R(6,v+2,1,4,'#8e6b47');R(10,v+2,1,4,'#8e6b47');
  R(2,v+3,2,3,skin);R(13,v+3,2,3,skin);
 }else if(activity==='basket'||activity==='fruit'||activity==='provisions'||activity==='shells'){
  // Carrying and sorting use different hand heights. Fruit and shells read
  // as different materials inside the basket rather than a generic crate.
  const v=activity==='basket'?-8:phase<2?-5:-10;
  basket(8,v,activity!=='shells');
  if(activity==='shells'){R(10,v-1,2,2,'#e3d0b1');R(13,v,2,1,'#d5a38f');}
  R(7,v+1,2,3,skin);
 }else if(activity==='water'){
  const tilt=phase===1||phase===2;
  R(5,-13,5,3,'#638b65');R(9,-11,2,3,skin);
  R(10,tilt?-7:-10,7,5,'#4b7f87');R(11,tilt?-7:-10,5,1,'#97b9af');
  R(9,tilt?-9:-12,3,3,'#6f9e9e');
  line(sign*16,tilt?-5:-9,sign*(tilt?10:21),tilt?9:-12,'#56838a');
  if(tilt){for(let i=0;i<4;i++){const v=11+i*4+phase%2;R(9-i,v,1,2,'#9ac5bf');}R(5,24,6,1,'#6a9c85');}
 }else if(activity==='flowers'){
  const v=phase<2?-9:-10;
  R(9,v-5,3,9,'#315542');R(10,v-6,1,9,'#9ccb61');
  R(6,v-3,9,2,'#57864b');R(8,v-1,5,3,'#f5d599');R(7,v,2,3,skin);
  for(const [u,z,c] of [[6,-7,'#f66961'],[12,-7,'#f8a7c1'],[9,-10,'#ffd045']]){
   R(u,v+z,4,2,c);R(u+1,v+z-1,2,4,c);R(u+1,v+z,2,1,'#fff8bb');
  }
 }else if(activity==='seedling'){
  const v=phase<2?-7:-9;
  R(6,v,9,2,'#773936');R(7,v+2,7,4,'#b8503b');R(8,v+2,2,4,'#e48456');
  R(7,v,7,1,'#f7ac6c');R(10,v-6,1,6,'#265248');
  R(7,v-5,3,2,'#277348');R(11,v-6,3,3,'#4d9948');R(12,v-6,2,1,'#c3e466');
  R(5,v+1,3,2,skin);R(9,v-8,3,2,'#f87576');R(10,v-8,1,1,'#ffff97');
 }else if(activity==='sweep'){
  const dx=phase===1?14:phase===3?6:10;
  line(sign*4,-17,sign*dx,1,'#633d38');line(sign*5,-17,sign*(dx+1),1,'#d9a35a');
  R(6,-10,3,3,skin);R(dx-2,-1,6,3,'#764a33');R(dx-2,0,6,2,'#e6ae42');
  R(dx-3,2,8,1,'#ae6f32');
  if(phase===1){R(17,1,3,1,'#edce8f');R(19,-2,1,1,'#f5d599');}
 }else if(activity==='sketch'){
  R(3,-12,11,10,'#633a35');R(4,-11,9,8,'#fff0b9');
  R(5,-10,4,2,'#66afb2');R(8,-8,2,3,'#66afb2');R(10,-6,2,1,'#66afb2');
  R(3,-7,2,2,skin);line(sign*(9+phase),-7,sign*(12+phase),-12,'#56363b');
  R(10+phase,-8,2,2,skin);
 }else if(activity==='tools'||activity==='saw'){
  if(activity==='tools'){R(9,-8,6,6,'#8b674b');R(10,-10,4,2,'#a9865a');R(12,-13,2,5,'#8e9f99');}
  else {const u=phase%2?10:8;R(7,-4,14,3,'#a77a4d');R(u,-11,3,5,'#8b613e');R(u+2,-8,8,2,'#a4b4ac');for(let i=0;i<4;i++)R(u+3+i*2,-6,1,1,'#778780');}
 }else if(activity==='rest'){
  if(phase<2){R(5,-13,5,2,'#7c738e');R(8,-11,3,2,skin);}
 }else if(activity==='hop'){
  R(4,-16-lift,3,2,skin);R(14,-17-lift,3,2,skin);
 }else if(activity==='butterfly'){
  const u=sign*(14+5*Math.sin(age/470)),v=-21+3*Math.cos(age/350);
  r(u,v,1,3,'#67554d');r(u-2,v+phase%2,2,2,'#e9b67b');r(u+1,v+phase%2,2,2,'#e8c8a0');
 }else if(activity==='ballThrow'||activity==='ballCatch'){
  const t=mod(age,1600)/1600;
  if(t<.25||t>.72){R(5,-16-lift,5,3,skin);R(9,-17-lift,2,2,skin);}
  // One ball per pair, from Finn's feet to Poppy's (one 32px tile east).
  if(activity==='ballThrow'){const u=8+16*(1-Math.abs(t*2-1)),v=-13-11*Math.sin(t*Math.PI*2)**2;r(u-1,v-1,4,4,'#a56a48');r(u,v,2,2,'#f5cc86');}
 }else if(activity==='fish'||activity==='tackle'){
  const t=mod(age,8400),casting=activity==='fish'&&t<1000,reeling=activity==='fish'&&t>7000;
  const swing=casting?Math.sin(t/1000*Math.PI):0,tipX=sign*(15+8*swing),tipY=-25+18*swing+(reeling?Math.sin(t/85)*2:0);
  R(5,-12,5,3,'#817360');R(9,-12,3,3,skin);
  line(sign*10,-11,tipX,tipY,'#b18f5f');
  if(activity==='fish'){
   const bobX=sign*(8+Math.round(4*swing)),bobY=30+(phase%2)-(reeling?Math.round(10*(t-7000)/1400):0);
   // The terminal pier cell has water immediately to its south. During
   // the cast the float travels toward that water, then stays there.
   const v=casting?Math.round(-9+(bobY+9)*t/1000):bobY;
   const u=casting?Math.round(tipX+(bobX-tipX)*t/1000):bobX;
   line(tipX,tipY,u,v,'#afc3ae');
   r(u-1,v-1,3,3,'#d69569');r(u,v-2,1,2,'#f6dfb4');
   if(!casting){r(u-4-phase,v+3,3,1,'#81b8b3');r(u+2+phase,v+3,3,1,'#81b8b3');}
  }
 }
}
