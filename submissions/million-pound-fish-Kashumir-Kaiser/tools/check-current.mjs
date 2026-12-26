import assert from 'node:assert/strict';
import {arrangePlayers,nameplates,actorBounds,overlapArea} from '../web/visibility.js';
import {grounds,travelAt,surface,inBerth,paintGrounds,berthArt} from '../web/grounds.js';
import {readFileSync} from 'node:fs';
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/);
assert.deepEqual(rows.splice(0,2),['free 3','hotspot 2']);
for(let r=0;r<400;r++)for(let c=0;c<400;c++){
  const k=surface(c,r),x=c*25,y=r*25;
  assert.equal(rows[r][c],k==='V'?'5':k==='P'?'3':'1');
  assert.equal(travelAt(x,y),'DL'.includes(k)?0:'Cd'.includes(k)?3:1);
  assert.equal(inBerth(x,y),grounds.some(g=>x>=g.x-50&&x<g.x+50&&y>=g.y-50&&y<g.y+50));
}
assert.equal(travelAt(10000,10000),travelAt(9999,9999));
for(const g of grounds){
  let calls=0,roof=0;
  for(const cx of [-1,0].map(d=>d+Math.floor((g.x+50)/200)))for(const cy of [23,24]){
    paintGrounds({fillRect(x,y,w,h){
      assert([x,y,w,h].every(Number.isInteger));
      if(x+w<=0||x>=256||y+h<=0||y>=256)return;
      const u=cx*256+x-g.x*1.28,v=cy*256+y-g.y*1.28;
      assert(u>=-64&&u+w<=64&&v>=-96&&v+h<=64,'landmark must fit berth and roof strip');
      assert(u+w<=-20||u>=20||v+h<=-24||v>=16,'keep the local boat clear');
      if(v< -64)roof++;
      calls++;
    }},cx,cy);
  }
  assert(calls>0&&roof>0);
  for(let row=-4;row<=2;row++)assert.equal(berthArt(g.x/25,g.y/25+row),[-3,-2,1].includes(row));
}
for(const [W,H] of [[712,400],[711,400],[390,844],[844,390],[320,568]]){
 const x=4625,y=4775,ox=Math.round(W/2-x*1.28),oy=Math.round(H/2-y*1.28),self={x:W/2,y:H/2,layer:1,id:3,flags:1},peers=[];let seed=33;
 function rnd(){seed=(seed*1664525+1013904223)>>>0;return seed/4294967296}
 for(let i=0;i<350;i++){let a=rnd()*2*Math.PI,r=Math.sqrt(rnd())*149,wx=x+r*Math.cos(a),wy=y+r*Math.sin(a);peers.push({id:i+4,wx,wy,x:Math.round(ox+wx*1.28),y:Math.round(oy+wy*1.28),layer:1,flags:1,name:'Reed'+i});}
 const crowd=arrangePlayers(peers,self,(p,dx,dy)=>travelAt(p.wx+dx/1.28,p.wy+dy/1.28)===p.layer);
 const labels=[],compact=W<=700||H<=390;
 const ctx={canvas:{width:W,height:H},fillText(){},fillRect(x,y,w,h){if(h>1)labels.push([x,y,x+w,y+h])}};
 const paint=nameplates(),count=paint(ctx,crowd,self,new Set(),null,compact);
 assert.equal(crowd.display.length+count,350);
 assert(labels.length>0&&labels.length<=(compact?3:8));
 labels.push([W/2-40,H/2-61,W/2+40,H/2+18]);
 for(const [i,[l,t,r,b]] of labels.entries()){
   assert(l>=0&&t>=0&&r<=W&&b<=H);
   for(const [x,y,u,v] of labels.slice(i+1))assert(r<=x||l>=u||b<=y||t>=v);
 }
 console.log({W,H,drawn:crowd.display.length,stacked:count,labels:labels.length-1});
}
// Selected > interacting > party > retained > nearby. Input order must
// never outrank the selected player, even after a full prior frame.
{
  const self={x:350,y:180},names=[],draw=nameplates();
  const ctx={canvas:{width:700,height:360},fillText(s){names.push(s)},fillRect(){}};
  const display=[420,280,515,170,615].map((x,i)=>({id:i+1,x,y:165,name:'p'+(i+1),flags:0}));
  const crowd={display,overflow:[{count:4},{count:9}]};
  assert.equal(draw(ctx,crowd,self,new Set(),null,true),13);
  assert.deepEqual(names,['p1','p2','p3']);
  names.length=0;display[2].flags=4;
  draw(ctx,crowd,self,new Set([4]),5,true);
  assert.deepEqual(names,['p5','p3','p4']);
  names.length=0;
  draw(ctx,crowd,self,new Set([4]),5,true,[{l:590,r:630,t:112,b:142}]);
  assert.deepEqual(names,['p5','p3','p4']);
  assert.equal(draw.readout(13,5,()=>assert.fail('duplicate selected label')),'13 stacked');
}
// A selected high ID must be reserved before dead-origin memoization.
// Changing the focus cannot make the local character move or lose a peer.
for(const layer of [0,1])for(const [width,height] of [[712,400],[320,568],[384,216]]){
  const self={id:0,x:width/2,y:height/2,layer};
  const players=Array.from({length:1000},(_,i)=>({...self,id:i+1,name:'Viewer'+(i+1)}));
  const original=JSON.stringify(players),paint=nameplates();
  const names=[],ctx={canvas:{width,height},fillText(s){names.push(s)},fillRect(){}};
  for(const selected of [1000,999,1]){
    names.length=0;
    const crowd=arrangePlayers(players,self,()=>true,selected);
    assert.equal(crowd.display[0].id,selected);
    assert.equal(crowd.display.filter(p=>p.id===selected).length,1);
    assert(crowd.display[0].dx||crowd.display[0].dy);
    const stacked=paint(ctx,crowd,self,new Set(),selected,width<=400);
    assert.equal(names[0],'Viewer'+selected);
    assert.equal(stacked+crowd.display.length,1000);
    assert.equal(JSON.stringify(players),original);
  }
  // The left offset is forbidden. Selection must still respect terrain.
  const right=arrangePlayers(players,self,(_,dx)=>dx>0,1000);
  assert(right.display[0].id===1000&&right.display[0].dx>0);
  const blocked=arrangePlayers(players,self,()=>false,1000);
  assert.equal(blocked.display.length,0);
  assert.equal(blocked.focusStacked,true);
  assert.equal(blocked.overflow.reduce((n,p)=>n+p.count,0),1000);
}
console.log('Selected portraits and names survived 1,000-player land and skiff pileups.');
{
  const self={id:0,x:160,y:284,layer:1},paint=nameplates();
  const names=[],boxes=[],nameFor=id=>'Selected'+id;
  const ctx={canvas:{width:320,height:568},fillText(t){names.push(t)},
    fillRect(x,y,w,h){if(h>1)boxes.push({l:x,t:y,r:x+w,b:y+h});}};
  const hud=[{l:75,r:245,t:0,b:132},{l:250,r:320,t:200,b:380}];
  for(const [x,y] of [[1,110],[319,110],[160,2],[158,99],[280,275],[160,567],[160,284]]){
    names.length=boxes.length=0;
    const display=[{id:1000,x,y,layer:1,name:nameFor(1000)}];
    const n=paint(ctx,{display,overflow:[]},self,new Set(),1000,true,hud);
    assert.deepEqual(names,[nameFor(1000)]);
    assert.equal(paint.readout(n,1000,nameFor),'');
    assert.equal(boxes.length,1);
    const box=boxes[0];
    assert(box.l>=0&&box.t>=0&&box.r<=320&&box.b<=568);
    for(const q of [...hud,{l:120,r:200,t:223,b:308}]){
      assert(box.r<=q.l||box.l>=q.r||box.b<=q.t||box.t>=q.b);
    }
  }
  for(const count of [0,13]){
    names.length=0;
    const crowd={display:[{id:1000,x:1,y:20,name:nameFor(1000)}],overflow:[{count}]};
    const n=paint(ctx,crowd,self,new Set(),1000,true,[{l:0,r:320,t:0,b:568}]);
    assert.equal(n,count);assert.equal(names.length,0);
    assert.equal(paint.readout(n,1000,nameFor),count?'Selected1000 · 13 stacked':'Selected1000');
    assert.equal(paint.readout(n,null,nameFor),count?'13 stacked':'');
  }
  const pile=Array.from({length:22000},(_,i)=>({...self,id:i+1,name:nameFor(i+1)}));
  const crowd=arrangePlayers(pile,self,()=>true,22000);
  const n=paint(ctx,crowd,self,new Set(),22000,true,hud);
  assert.equal(crowd.display[0].id,22000);
  assert.equal(n+crowd.display.length,pile.length);
  assert.equal(names[0],nameFor(22000));
}
console.log('Selected names passed edge, HUD, full occlusion and 22,000-player pileup checks.');
// A seven-character label at (86,159) covered 33x11 pixels on the
// selected skiff. Test the actual filled rectangles, including "You".
{
  const self={id:0,x:160,y:284,layer:1},paint=nameplates();
  const peer={id:1,x:86,y:184,layer:1,name:'Another'};
  const target={id:2,x:80,y:160,layer:1,name:'Focus'};
  const names=[],rects=[],ctx={canvas:{width:320,height:568},
    fillRect(x,y,w,h){if(h===11)rects.push({left:x,right:x+w,top:y,bottom:y+h});},
    fillText(name){names.push(name);}};
  const run=(crowd,focus,hud=[])=>{
    names.length=rects.length=0;
    const count=paint(ctx,crowd,self,new Set([1]),focus,true,hud);
    paint.drawLocal(ctx,self);
    const p=crowd.display.find(p=>p.id===focus);
    if(p){
      const body=actorBounds(p.x,p.y,p.layer,Boolean(p.flags&12),Boolean(p.flags&16));
      for(const box of rects)assert.equal(overlapArea(body,box),0);
      assert(names.includes(p.name)||paint.readout(count,focus,()=>p.name).includes(p.name));
    }
    return count;
  };
  const pair=arrangePlayers([peer,target],self,()=>true,2);
  run(pair,null);assert(names.includes('Another'));
  for(const display of [pair.display,[...pair.display].reverse()]){
    assert.equal(run({display,overflow:[]},2),0);
    assert.deepEqual(names,['Focus','You']);
  }
  run(pair,null);assert(names.includes('Another'));
  for(const flags of [0,4,1,17])for(const x of [5,80,160,314])for(const y of [25,160,259,284]){
    const p={...target,x,y,flags,layer:flags&3};
    const crowd=arrangePlayers([p,{...peer,x:x+6,y:y+24}],self,()=>true,2);
    run(crowd,2,[{l:0,r:130,t:0,b:90}]);
    run(crowd,1);
  }
}
console.log('Selected portraits clear of own, competing and local names, including the 363-pixel skiff case.');
