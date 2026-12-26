import assert from 'node:assert/strict';
import {createFrameDecoder,createTerrainMask} from '../web/wire.js';
import {arrangePlayers} from '../web/visibility.js';

function packet(op,data){
  const p=new Uint8Array(data.length+3),v=new DataView(p.buffer);
  v.setUint16(0,data.length+1,true);p[2]=op;p.set(data,3);return p;
}
const packets=[packet(129,[1,2,3]),packet(132,[4,5]),packet(177,[]),packet(130,Array.from({length:65534},(_,i)=>i&255))];
const total=new Uint8Array(packets.reduce((n,p)=>n+p.length,0));
let at=0;for(const p of packets){total.set(p,at);at+=p.length;}
const expected=packets.map(p=>[p[2],Array.from(p.subarray(3))]);
for(const sizes of [[total.length],[1,2,3,4,19,32768],[3,8,67,1000],[65535,1,1]]){
  let got=[],at=0,i=0;
  const decoder=createFrameDecoder((op,v)=>got.push([op,Array.from(new Uint8Array(v.buffer,v.byteOffset,v.byteLength))]));
  while(at<total.length){const n=sizes[i++%sizes.length];decoder.push(total.subarray(at,at+n));at+=n;}
  assert.deepEqual(got,expected);
  decoder.push(total.subarray(0,1));decoder.reset();got=[];decoder.push(total);assert.deepEqual(got,expected);
}
const decoder=createFrameDecoder(()=>{});
assert.throws(()=>decoder.push(Uint8Array.of(0,0)),RangeError);

const terrain=Array.from({length:400},(_,y)=>Array.from({length:400},(_,x)=>((x*3+y*7)&15).toString(16)).join(''));
const mask=createTerrainMask(terrain);
const old=(x,y)=>parseInt(terrain[Math.max(0,Math.min(399,y))]?.[Math.max(0,Math.min(399,x))]||"2",16);
for(let y=-1;y<=400;y++)for(let x=-1;x<=400;x++)assert.equal(mask(x,y),old(x,y));
for(const [x,y] of [[NaN,0],[1.5,3],[1,3.25],[Infinity,-Infinity]])assert.equal(mask(x,y),old(x,y));

// Exact pre-optimization V1 layout, including ferry and boat collision rules.
function reference(players,self,canPlace=()=>true,focus=null){
  let focusStacked=false;
  const grid=new Map(),display=[],overflow=new Map(),cell=36;
  const range=(self?.flags&16)||players.some(p=>p.flags&16)?2:1;
  const key=(x,y)=>Math.floor(x/cell)+','+Math.floor(y/cell);
  const conflicts=(x,y,layer,flags)=>{
    const u=Math.floor(x/cell),v=Math.floor(y/cell);
    for(let j=-range;j<=range;j++)for(let i=-range;i<=range;i++){
      for(const other of grid.get((u+i)+','+(v+j))||[]){
        const boat=layer===1||other.layer===1;
        const ferry=Boolean((flags|other.flags)&16);if(Math.abs(other.x-x)<(ferry?72:boat?30:17)&&Math.abs(other.y-y)<(ferry?32:13))return true;
      }
    }
    return false;
  };
  const reserve=p=>{const k=key(p.x,p.y),bucket=grid.get(k)||[];bucket.push(p);grid.set(k,bucket);};
  if(self)reserve(self);
  const offsets=[[0,0],[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1],[-2,0],[2,0]];
  for(const p of [...players].sort((a,b)=>Number(b.id===focus)-Number(a.id===focus)||a.id-b.id)){
    const ferry=Boolean((p.flags|self?.flags)&16),sx=ferry?74:p.layer===1||self?.layer===1?36:22,sy=ferry?36:29;
    let placed=null;
    // Only substantially overlapping portraits move, not ordinary depth overlaps.
    for(const [i,j] of offsets){
      const dx=i*sx,dy=j*sy,x=p.x+dx,y=p.y+dy;
      if((dx||dy)&&!canPlace(p,dx,dy))continue;
      if(conflicts(x,y,p.layer,p.flags))continue;
      placed={...p,x,y,dx,dy};reserve(placed);display.push(placed);break;
    }
    if(!placed){
      const k=key(p.x,p.y),group=overflow.get(k)||{x:p.x,y:p.y,count:0};
      if(p.id===focus)focusStacked=true;
      group.count++;overflow.set(k,group);
    }
  }
  const result={display,overflow:[...overflow.values()]};
  if(focusStacked)result.focusStacked=true;
  return result;
}

let seed=42;function rng(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;}
for(const count of [0,1,10,100,2000]){
  for(let trial=0;trial<12;trial++){
    const self=trial===11?null:{id:0,x:192,y:128,layer:trial%3,flags:trial%4===0?16:0};
    const players=Array.from({length:count},(_,i)=>({id:count-i,x:trial%2?192:rng(500)-50,y:trial%2?128:rng(400)-50,layer:rng(3),flags:rng(7)===0?16:0,wx:rng(10000),wy:rng(10000)}));
    const canPlace=(p,dx,dy)=>((p.id+Math.abs(dx)+Math.abs(dy))%5)!==0;
    assert.deepEqual(arrangePlayers(players,self,canPlace),reference(players,self,canPlace));
  }
}
// Same origin can have different ferry flags and world-space placement permission.
const mixed=Array.from({length:2000},(_,i)=>({id:i+1,x:192,y:128,layer:i%3,flags:i%7===0?16:0,wx:i%2,wy:0}));
const pure=(p,dx,dy)=>p.wx===1||dx===0;
for(const self of [null,{id:0,x:192,y:128,layer:1,flags:16},{id:0,x:192,y:128,layer:1,flags:0}]){
  assert.deepEqual(arrangePlayers(mixed,self,pure),reference(mixed,self,pure));
}
// Exercise both sides of the dense layout cutoff, word boundaries, half
// pixels on odd canvases, selection, strict contacts and sparse fallbacks.
for(const count of [255,256,257,1000]){
  const xEdges=[-72,-31,-30,-17,0,16,17,30,31,32,33,63,64,72];
  const yEdges=[-32,-13,0,12,13,31,32];
  for(const mode of ['foot','boat','ferry','mixed','wide','fractional','blocked']){
    const self={id:0,x:mode==='fractional'?.25:.5,y:-.5,layer:1,flags:mode==='ferry'?17:1};
    const players=Array.from({length:count},(_,i)=>{
      const layer=mode==='foot'?0:mode==='boat'?1:i%3;
      const flags=mode==='mixed'&&i%11===2?17:layer;
      const x=mode==='wide'&&i===0?100000:mode==='fractional'&&i===1?-9.5:xEdges[i%xEdges.length];
      return {id:count-i,x,y:yEdges[Math.floor(i/xEdges.length)%yEdges.length],layer,flags};
    });
    const focus=players[Math.floor(count/2)].id;
    if(mode==='blocked')Object.assign(players[Math.floor(count/2)],{x:0,y:0});
    const allowed=(p,dx,dy)=>mode!=='blocked'&&(p.id%3||dy<0||dx>0);
    const args=[players,self,allowed,focus],expected=reference(...args);
    assert.deepEqual(arrangePlayers(...args),expected);
    assert.equal(players[0].id,count,'crowd layout must not mutate input order');
  }
}
console.log('Frame fragmentation, all terrain cells, exact V1 ferry-aware crowd layout parity passed.');

// Optional local A/B. Supply the original standalone visibility.js as an
// .mjs path. No timing threshold is used in the acceptance suite.
if(process.argv[2]==='--compare-layout'){
  const {pathToFileURL}=await import('node:url');
  const {arrangePlayers:baseline}=await import(pathToFileURL(process.argv[3]));
  for(const count of [256,1000,3000,22000])for(const mode of ['skiffs','mixed','pile']){
    let state=15;
    const random=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
    const self={id:0,x:355.5,y:210.5,layer:1,flags:1};
    const players=Array.from({length:count},(_,i)=>{
      const angle=random()*2*Math.PI,r=mode==='pile'?0:Math.sqrt(random())*191;
      const layer=mode==='mixed'?i%3:1;
      return {id:i+1,x:Math.round(self.x+r*Math.sin(angle)),y:Math.round(self.y+r*Math.cos(angle)),
        layer,flags:mode==='mixed'&&i%23===0?17:layer};
    });
    const args=[players,self,(p,dx,dy)=>p.id%7||dy<=0,count];
    assert.deepEqual(arrangePlayers(...args),baseline(...args));
    const times=[[],[]],reps=Math.max(1,Math.ceil(3600/count));
    for(let i=0;i<9;i++)for(const k of i%2?[0,1]:[1,0]){
      const layout=k===0?baseline:arrangePlayers,start=performance.now();
      for(let j=0;j<reps;j++)layout(...args);
      times[k].push((performance.now()-start)/reps);
    }
    const [before,after]=times.map(t=>Number(t.sort((a,b)=>a-b)[4].toFixed(3)));
    console.log({count,mode,baselineMs:before,currentMs:after});
  }
}
