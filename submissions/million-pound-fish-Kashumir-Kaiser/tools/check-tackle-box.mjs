import assert from 'node:assert/strict';
import {tideOffer,tidePrice} from '../web/tackle-box.js';
import {SHRIMP,ITEMS,validStock,baitCount} from '../web/supplies-ui.js';
import {fishRun} from '../web/line-motion.js';
import {ESCAPE_MS,escapePose,failedPull,brokenLeader,escapeWake} from '../web/escape-motion.js';

const grill=tideOffer(0),smoker=tideOffer(1800);
assert.equal(grill.seconds,90);
assert.equal(tideOffer(1799).seconds,1);
assert.equal(smoker.window,1);
assert.equal(tideOffer(9000).buyer,grill.buyer);
assert.equal(tidePrice(grill.buyer,229,21),29);
assert.equal(tidePrice(grill.buyer,230,21),21);
assert.equal(tidePrice(smoker.buyer,230,21),27);
const shrimp={stock:ITEMS.map(()=>0),bait:SHRIMP,shrimp:2,trap_ready:720,deal:null,revision:2};
assert(validStock(shrimp));
assert.equal(baitCount(shrimp,SHRIMP),2);
for(const invalid of [{shrimp:0},{shrimp:7},{shrimp:1.2},{trap_ready:-1},{deal:'7'},{revision:2**32}]){
  assert(!validStock({...shrimp,...invalid}));
}
assert(validStock({...shrimp,bait:0,shrimp:0,deal:0}));

const draw=(...v)=>assert(v.every(Number.isFinite));
const ctx={globalAlpha:.6,beginPath(){},moveTo:draw,quadraticCurveTo:draw,stroke(){},fillRect:draw};
for(const weight of [10,1258,3809,1000000])for(const layer of [0,1,2,3]){
  const last=fishRun(weight,4900,layer,2080,0,2300);
  assert.equal(escapePose(null,1),null);
  assert.equal(escapePose(last,-1),null);
  assert.equal(escapePose({...last,cast:true},250),null);
  assert.equal(escapePose(last,ESCAPE_MS),null);
  assert.equal(failedPull(last,571),last);
  assert(failedPull(last,90).slip>.5);
  assert(failedPull(last,90).tension>=last.tension);
  let distance=0;
  for(let age=0;age<ESCAPE_MS;age+=20){
    const p=escapePose(last,age,layer===2);
    draw(p.hookX,p.hookY,p.phase,p.pitch,p.alpha,p.tension,p.dx,p.dy);
    assert(Math.hypot(p.dx,p.dy)>=distance);
    distance=Math.hypot(p.dx,p.dy);
    if(age>=220)assert(p.vx*p.dx+p.vy*p.dy>0&&p.tension===0);
    if(age>=1100)assert.equal(p.alpha,0);
    brokenLeader(ctx,30,15,p.hookX,p.hookY,p,'white');
    escapeWake(ctx,0,0,p);
    assert.equal(ctx.globalAlpha,.6);
  }
}
console.log('Market prices, shrimp stock, failed pulls and escape motion passed.');
