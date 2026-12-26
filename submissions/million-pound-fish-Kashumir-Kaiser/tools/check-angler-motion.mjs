// Run directly with Node. Compare canvas transforms against the line's grip
// and check bounded, deterministic visual reactions without a live game.
import assert from 'node:assert/strict';
import {anglerRig,rigTransform,ferryTransform,paintWake,paintWaterContact,
  paintRainGear,paintScarf,paintDiveLoad} from '../web/angler-motion.js';
import {reflectSkiff} from '../web/reflection-art.js';
import {weatherAt,WEATHER_MODES} from '../web/weather-art.js';
import {fishRun,shoreRun,haulPose} from '../web/line-motion.js';

const calm=Object.freeze(weatherAt(0,0,0,'clear')),storm=Object.freeze(weatherAt(0,0,0,'storm'));
const still=Object.freeze({moving:false,x:264,y:450});
const moving=Object.freeze({...still,moving:true});
const px=202,py=109;
function sample(t,layer,sky,pose=null,motion=still,dir=2){
  return anglerRig(t,layer,sky,pose,motion,dir,px,py);
}
function project(rig,x,y,body){
  // Canvas applies its concatenated transforms in reverse order.
  const ops=[];
  rigTransform({
    translate:(u,v)=>ops.unshift(([a,b])=>[a+u,b+v]),
    rotate:t=>ops.unshift(([a,b])=>[a*Math.cos(t)-b*Math.sin(t),b*Math.cos(t)+a*Math.sin(t)]),
    scale:(u,v)=>ops.unshift(([a,b])=>[a*u,b*v])
  },rig,body);
  return ops.reduce((p,f)=>f(p),[x,y]);
}
function close(a,b){assert(Math.hypot(a[0]-b[0],a[1]-b[1])<1e-8);}
// Exercise both manual profiles and the normal interpolated field on a
// pier, while rowing, stationary and while a hooked fish pulls on the boat.
const conditions=new Set();
for(const mode of WEATHER_MODES){
  const sky=weatherAt(12345,3200,8130,mode);
  if(mode!=='auto')assert.equal(sky.mode,mode);
  const steady=sample(1540,1,sky),braced=sample(1540,1,sky,fishRun(8000,1540,1,120,1,500));
  const rowing=sample(1540,1,sky,null,moving),pier=sample(1540,0,sky);
  conditions.add(steady.sea);
  assert(braced.force>0&&braced.wash>steady.wash);
  assert.equal(rowing.stride,1);
  assert.equal(pier.wind,sky.wind);
  assert.equal(steady.rain,sky.rain);
  assert.equal(steady.storm,sky.storm);
  assert.deepEqual([pier.hx,pier.hy,pier.pitch],[px,py,0]);
}
assert(conditions.size>=5,'Each sky has a distinct sea state');
const mild=[],rough=[];
for(let t=0;t<12000;t+=37){
  mild.push(sample(t,1,calm));rough.push(sample(t,1,storm));
  const fish=Object.freeze(fishRun(1000000,t,1,t%1600,2,t));
  for(const facing of [-1,1])for(const layer of [0,1,2,3]){
    const pose=Object.freeze({...fish,facing,pullX:facing*fish.pullX});
    const rig=sample(t,layer,storm,pose);
    const {hx,hy,angle,pitch}=rig;
    assert(Math.abs(angle)<=.32&&Math.abs(pitch)<=.23);
    assert(Math.abs(px-hx)<=7&&Math.abs(py-hy)<=7);
    if(layer===0||layer===3)assert.deepEqual([hx,hy,pitch],[px,py,0]);
    if(layer===2)assert.deepEqual(rig.grip(px,py),sample(t,layer,calm,pose).grip(px,py));
    const u=layer===2?7:9,v=(layer===1?-7:-12)-(pose.f===3?2:0);
    close(project(rig,u,v,true),rig.grip(px+u,py+v));
    close(project(rig,0,0,false),[hx,hy]);
    close(rig.grip(px+u,py+v),sample(t,layer,storm,pose).grip(px+u,py+v));
    assert((rig.grip(px+u,py+rig.pivot)[0]-rig.bx)*facing>0);
  }
}
for(const k of ['hx','hy','pitch','angle']){
  // RMS motion across the cycle avoids rounding bias at the two extreme pixels.
  function rms(rows){
    const mean=rows.reduce((sum,r)=>sum+r[k],0)/rows.length;
    return Math.sqrt(rows.reduce((sum,r)=>sum+(r[k]-mean)**2,0)/rows.length);
  }
  assert(rms(mild)>0&&rms(rough)>rms(mild)*2,k);
}
// On a north/south pier a fish can cross the angler's midline. The rod
// must stay in the casting hand until the catch is safely on the pier.
for(const runX of [-1,1]){
  const fish={...fishRun(1000,1220,0,Infinity,0,1220),runX};
  const pier=shoreRun(fish,0,64,0,1);
  assert.equal(Math.sign(pier.pullX),runX);
  for(const pose of [pier,haulPose(pier,20,1000,0)]){
    const rig=sample(1220,0,storm,pose);
    assert.equal(rig.facing,1);
    assert(rig.grip(px+9,py-12)[0]>px);
  }
}
const load=Object.freeze({load:1,tension:1,surge:1,pullX:1,pullY:0});
const run=sample(2100,1,calm,load),idle=sample(2100,1,calm);
const light=sample(2100,1,calm,{...load,load:.045});
assert(run.hx>light.hx&&run.pitch>light.pitch&&run.wash>light.wash);
assert(run.hy>idle.hy&&run.force===1&&run.jolt===1);
for(const layer of [0,1,2,3]){
  const brace=sample(2100,layer,calm,{...load,surge:0,pullX:0,pullY:1});
  const neutral=sample(2100,layer,calm);
  assert(brace.angle<neutral.angle-.06);
  const win=haulPose(fishRun(1000000,1275,layer,Infinity,4,1275),410,1000,layer);
  const recoil=sample(2100,layer,calm,win);
  assert(recoil.recoil>1&&recoil.angle<neutral.angle-.2);
  if(layer===1||layer===2)assert(recoil.hx<run.hx);
  for(const facing of [-1,1]){
    const cast=(phase,waitAge=0)=>sample(2100,layer,calm,{cast:true,phase,waitAge,facing});
    assert((cast(373).angle-cast(207).angle)*facing>.28);
    assert.equal(cast(710,900).angle,neutral.angle);
    close(project(cast(207),-10,-17,true),cast(207).grip(px-10,py-17));
  }
}
let draws=0;
const g={globalAlpha:.74,fillRect(...args){
  assert(args.every(Number.isInteger)&&args[2]>0&&args[3]>0);
  assert(this.globalAlpha>=0&&this.globalAlpha<=.74);
  draws++;
}};
function count(paint){draws=0;paint();assert.equal(g.globalAlpha,.74);return draws;}
assert.equal(count(()=>paintWake(g,idle,2000,true)),0);
assert(count(()=>paintWake(g,run,2000,true))>12);
assert.equal(count(()=>paintRainGear(g,idle,2000,0,-12,true)),0);
assert.equal(count(()=>paintScarf(g,idle,2000,0,-6)),0);
assert(count(()=>paintDiveLoad(g,run,2000,[7,-12]))>12);
for(let dir=0;dir<4;dir++){
  const rig=sample(2000,1,storm,null,moving,dir);
  const foam=count(()=>paintWaterContact(g,rig,2000,true));
  assert(foam>4&&foam<=20);
  assert(count(()=>paintWake(g,rig,2000,true))>12);
  assert(count(()=>paintRainGear(g,rig,2000,0,-12,true))>=4);
  assert(count(()=>paintScarf(g,rough[20],2000,0,-6))>0);
  ferryTransform({translate:(x,y)=>close([x,y],[rig.hx,rig.hy]),rotate:a=>assert(Math.abs(a)<Math.abs(rig.pitch))},rig);
  const hull={x:10,y:80,w:34,h:26},rail={...hull,x:80},rows=[];
  g.drawImage=(_,x,y,w,h)=>{
    assert(x===hull.x||x===rail.x);
    assert(y>=80&&y+h<=106&&w===34&&h===1);
    rows.push(x);
  };
  const n=reflectSkiff(g,{},hull,rail,dir,rig,2000,{weather:storm});
  assert(n===rows.length&&n<=7&&rows.includes(rail.x)&&rows.includes(hull.x));
  assert.equal(g.globalAlpha,.74);
}
console.log('Angler motion, grip registration, weight, cast, weather and reflection checks passed.');
