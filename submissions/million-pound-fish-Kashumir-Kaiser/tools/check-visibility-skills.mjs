import assert from 'node:assert/strict';
import {actorBounds,sceneryBounds,overlapArea,coversFocus,arrangePlayers,createOcclusion,drawLocalMarker,drawPlayerLabel,drawCrowdCounts} from '../web/visibility.js';
import {createSkillUI,checkPlacement} from '../web/skill-ui.js';
const self={id:10,x:192,y:128,layer:0};
const players=Array.from({length:12},(_,i)=>({id:i+20,x:192,y:128,layer:0,wx:612.5,wy:612.5}));
const initial=JSON.stringify(players),layout=arrangePlayers(players,self);
assert.equal(JSON.stringify(players),initial,'No network coordinate mutations');
assert.equal(layout.display.length+layout.overflow.reduce((n,g)=>n+g.count,0),players.length);
const positions=new Set([self.x+','+self.y]);
for(const p of layout.display){const key=p.x+','+p.y;assert(!positions.has(key),'Distinct displayed positions');positions.add(key);assert.equal(p.wx,612.5);assert.equal(p.wy,612.5);}
assert.deepEqual(layout,arrangePlayers([...players].reverse(),self),'Stable ID ordering');
const isolated=arrangePlayers([{id:1,x:100,y:100,layer:0}],self);
assert.equal(isolated.display[0].dx,0);assert.equal(isolated.display[0].dy,0);
const narrow=arrangePlayers(players,self,(p,dx,dy)=>dy===0&&Math.abs(dx)<=22);
assert(narrow.display.every(p=>p.dy===0&&Math.abs(p.dx)<=22));
const blocked=arrangePlayers(players,self,()=>false);
assert.equal(blocked.display.length,0);assert.equal(blocked.overflow[0].count,12);
const boats=arrangePlayers(Array.from({length:6},(_,i)=>({id:i+1,x:100,y:100,layer:1})),{id:0,x:100,y:100,layer:1});
assert(boats.display.every(p=>Math.abs(p.x-100)>=30||Math.abs(p.y-100)>=13));
const dense=arrangePlayers(Array.from({length:2000},(_,i)=>({id:i+20,x:192,y:128,layer:0})),self);
assert(dense.display.length<=10);assert.equal(dense.display.length+dense.overflow.reduce((n,g)=>n+g.count,0),2000);
const focus={y:128,bounds:actorBounds(192,128,0)};
assert(overlapArea(focus.bounds,focus.bounds)>0);
const tree={key:'tree',y:143,bounds:sceneryBounds('tree',185,120)};
const house={key:'house',y:148,bounds:sceneryBounds('home',180,116)};
const npc={key:'npc',y:137,bounds:actorBounds(194,137,0)};
const other={key:'player',y:140,bounds:actorBounds(191,140,0)};
const behind={key:'behind',y:126,bounds:actorBounds(192,126,0)};
const far={key:'far',y:200,bounds:sceneryBounds('tree',300,177)};
for(const item of [tree,house,npc,other])assert(coversFocus(item,focus));
for(const item of [behind,far,{...tree,self:true},{...tree,y:128}])assert(!coversFocus(item,focus));
const ctx={globalAlpha:1,fillStyle:'',fillRect(...args){assert(args.every(Number.isFinite));},fillText(text,x,y){assert(Number.isFinite(x)&&Number.isFinite(y));}};
const occlusion=createOcclusion(),drawn=[];
const items=[behind,tree,house,npc,other,far].map(v=>({...v,draw(){drawn.push([v.key,ctx.globalAlpha]);}}));
assert.equal(occlusion.draw(ctx,items,focus,100),4);
assert.deepEqual(drawn.map(x=>x[1]),[1,.34,.34,.34,.34,1]);assert.equal(ctx.globalAlpha,1);
drawn.length=0;assert.equal(occlusion.draw(ctx,items,null,160),0);assert(drawn[1][1]>.34&&drawn[1][1]<1);
drawn.length=0;occlusion.draw(ctx,items,null,260);occlusion.draw(ctx,items,null,360);assert.equal(drawn[7][1],1);
occlusion.reset();drawn.length=0;occlusion.draw(ctx,items,null,400);assert(drawn.every(x=>x[1]===1));
for(const layer of [0,1,2])drawLocalMarker(ctx,192,128,layer);
drawPlayerLabel(ctx,'Long player name test',192,98);drawPlayerLabel(ctx,'You',192,98,true);drawCrowdCounts(ctx,dense.overflow);
const wheel={hidden:false},skillUI=createSkillUI(id=>{assert.equal(id,'skill-wheel');return wheel;});
skillUI.reset();assert(wheel.hidden);skillUI.setFishing(true);assert(!wheel.hidden);skillUI.setFishing(true);assert(!wheel.hidden);skillUI.reset();assert(wheel.hidden);
const obstacle={left:660,top:440,right:790,bottom:590};
const original=checkPlacement(800,600,262,180,[0,0],100);
assert.deepEqual(original,checkPlacement(800,600,262,180,[0,0],100,obstacle));
const pos=checkPlacement(800,600,262,180,[1,1],100,obstacle);
assert(pos.x+262<=obstacle.left-6||pos.y+180<=obstacle.top-6);
for(const [w,h] of [[800,600],[1280,720],[390,844],[360,440],[280,300]]){
  for(let i=0;i<=10;i++)for(let j=0;j<=10;j++){
    const p=checkPlacement(w,h,Math.min(262,w-12),Math.min(230,h-12),[i/10,j/10],120,{left:w-104,top:h-120,right:w-6,bottom:h-6});
    assert(p.x>=6&&p.y>=6&&p.x+Math.min(262,w-12)<=w-6&&p.y+Math.min(230,h-12)<=h-6);
  }
}
console.log('Player separation, 2,000-angler stack, occlusion, focus marker, skill wheel lifecycle and responsive check placement passed.');
