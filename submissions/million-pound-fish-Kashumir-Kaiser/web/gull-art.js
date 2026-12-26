// Cosmetic gull habitats and cached, eight-direction pixel sprites.
// No simulation updates, terrain queries or atlas allocation during flight.
import {STARTER_TOWN,starterProp,arterialRoad,ridgeHeight,pierPart} from './world-layout.js';
import {CENTRAL_ISLANDS,centralBounds,centralCell} from './central-islands.js';
const TAU=2*Math.PI,mod=(n,d)=>(n%d+d)%d,clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
const hash=(x,y)=>{let h=(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;h=Math.imul(h^(h>>>13),1274126177);return (h^(h>>>16))>>>0;};
const dirs=[[1,0],[0,1],[-1,0],[0,-1]],SPAN=400;
const center=(x,y)=>({x:(x+.5)*25,y:(y+.5)*25});
export const GULL_W=28,GULL_H=24,GULL_REST_W=18,GULL_REST_H=18;
export function flightStyle(now,seed,turn=0){
 const phase=mod(now+seed*317,6800+seed%2100),flap=mod(Math.floor((now+seed*71)/105),8);
 const glide=phase>2050+seed%950;
 return {mode:glide?'glide':'flap',wing:glide?(Math.abs(turn)>.6?6:4):[0,1,2,3,2,1,0,1][flap],bank:turn<-.6?-1:turn>.6?1:0};
}
export function createGullPlan(mask,rural,vegetation){
 const all=[],bins=new Map(),used=[],groups=new Map();
 const water=(x,y)=>x>=0&&y>=0&&x<400&&y<400&&mask(x,y)===2;
 const addCandidate=(group,x,y,u,v)=>{
  if(vegetation?.at(x,y).length||vegetation?.buildingAt?.(x,y)||rural.marketAt(x,y))return;
  // Three clear cells lead from a quiet landing point to the dive site.
  if(!water(x+u,y+v)||!water(x+2*u,y+2*v)||!water(x+3*u,y+3*v))return;
  const X=x+3*u,Y=y+3*v;
  if(!water(X-v,Y+u)||!water(X+v,Y-u))return;
  const c={group,x,y,u,v,seed:hash(x,y)},list=groups.get(group)||[];list.push(c);groups.set(group,list);
 };
 for(const [x,y,u,v] of STARTER_TOWN.shoreFishing){
  if(mask(x,y)!==1||ridgeHeight(x,y)>1||starterProp(x,y)||arterialRoad(x,y)||pierPart(x,y)||rural.groundAt(x,y))continue;
  addCandidate(0,x,y,u,v);
 }
 for(let i=0;i<CENTRAL_ISLANDS.length;i++){
  const island=CENTRAL_ISLANDS[i],b=centralBounds[i];
  for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++){
   const c=centralCell(x,y);if(c?.island!==island||c.kind!=='land'||c.height>1||mask(x,y)!==8)continue;
   for(const [u,v] of dirs)if(!centralCell(x+u,y+v))addCandidate(island.id,x,y,u,v);
  }
 }
 function add(c){
  const {x,y,u,v,seed,group}=c;
  if(used.some(p=>Math.hypot(p.x-x,p.y-y)<5))return false;
  used.push(c);
  const p=center(x,y),q=center(x+3*u,y+3*v),rest=6500+seed%5500,out=9200+(seed>>>8)%3500,water=1300+seed%900,back=10000+(seed>>>15)%3500;
  const bird={id:all.length,group,seed,p,q,u,v,rest,out,water,back,period:rest+out+water+back,side:(seed&1?1:-1)*(30+seed%13),height:44+(seed>>>12)%12};
  all.push(bird);
  // The entire flight envelope, including the elevated sprite, is indexed.
  const margin=105;
  for(let cy=Math.max(0,Math.floor((Math.min(p.y,q.y)-margin)/SPAN));cy<=Math.min(24,Math.floor((Math.max(p.y,q.y)+margin)/SPAN));cy++)
   for(let cx=Math.max(0,Math.floor((Math.min(p.x,q.x)-margin)/SPAN));cx<=Math.min(24,Math.floor((Math.max(p.x,q.x)+margin)/SPAN));cx++){
    const k=cy*32+cx,list=bins.get(k)||[];list.push(bird);bins.set(k,list);
   }
  return true;
 }
 // Prioritize the three villages and their four busy waterfronts, then
 // distribute the remaining gulls around quiet beaches on every island.
 const starter=groups.get(0)||[];
 for(const d of STARTER_TOWN.docks){
  const near=[...starter].sort((a,b)=>Math.hypot(a.x-d.end,a.y-d.row)-Math.hypot(b.x-d.end,b.y-d.row));
  for(const c of near){if(Math.hypot(c.x-d.end,c.y-d.row)>15)break;if(add(c))break;}
 }
 for(const [group,list] of groups){
  let n=all.filter(b=>b.group===group).length,limit=group===0?45:12;
  list.sort((a,b)=>a.seed-b.seed||a.y-b.y||a.x-b.x);
  for(const c of list){if(n>=limit)break;if(add(c))n++;}
 }
 return {all,bins};
}
export function coastalGullPose(b,now){
 const age=mod(now+b.seed*17,b.period),heading=Math.atan2(b.v,b.u);
 if(age<b.rest){
  const t=age/b.rest,mode=t<.22?'rest':t<.52?'preen':t<.76?'peck':'rest';
  return {id:b.id,wx:b.p.x,wy:b.p.y,alt:0,heading,facing:b.u<0?-1:1,mode,wing:5,frame:Math.floor(age/240)%8,ground:true,splash:0};
 }
 const a=age-b.rest;
 if(a>=b.out&&a<b.out+b.water){
  return {id:b.id,wx:b.q.x,wy:b.q.y,alt:0,heading:heading+Math.PI/2,facing:b.v>0?-1:1,mode:'float',wing:5,frame:Math.floor(a/240)%8,ground:true,splash:clamp(1-(a-b.out)/1150,0,1)};
 }
 const t=a<b.out?.5*a/b.out:.5+.5*(a-b.out-b.water)/b.back;
 const s=Math.sin(Math.PI*t),c=Math.cos(Math.PI*t),d=Math.sin(TAU*t),e=Math.cos(TAU*t);
 const advance=s*s,side=b.side*d*s;
 const wx=b.p.x+b.u*75*advance-b.v*side,wy=b.p.y+b.v*75*advance+b.u*side;
 const dx=b.u*75*TAU*s*c-b.v*b.side*(TAU*e*s+Math.PI*d*c),dy=b.v*75*TAU*s*c+b.u*b.side*(TAU*e*s+Math.PI*d*c);
 const dir=Math.hypot(dx,dy)<.001?(t<.5?heading:heading+Math.PI):Math.atan2(dy,dx);
 // Smooth flight over the shore, descending into the validated water cell
 // at the midpoint and returning to exactly the original beach position.
 const dip=1-Math.exp(-(((t-.5)/.068)**2));
 const alt=b.height*Math.pow(Math.max(0,s),.65)*dip;
 const mode=t<.10?'launch':t>.90?'land':t>.40&&t<.5?'dive':t>=.5&&t<.60?'recover':'cruise';
 const style=flightStyle(now,b.seed,Math.sin(TAU*t));
 const frame=mod(Math.floor((now+b.seed)/105),8);
 return {id:b.id,wx,wy,alt,heading:dir,facing:dx<0?-1:1,mode:mode==='cruise'?style.mode:mode,wing:mode==='dive'?5:mode==='launch'||mode==='recover'||mode==='land'?[0,1,2,3,2,1,0,1][frame]:style.wing,bank:style.bank,frame,ground:false,splash:0};
}
export function visibleCoastalGulls(plan,now,left,top,right,bottom){
 const out=[],seen=new Set();
 for(let cy=Math.max(0,Math.floor(top/SPAN));cy<=Math.min(24,Math.floor(bottom/SPAN));cy++)
  for(let cx=Math.max(0,Math.floor(left/SPAN));cx<=Math.min(24,Math.floor(right/SPAN));cx++)
   for(const b of plan.bins.get(cy*32+cx)||[]){
    if(seen.has(b.id))continue;seen.add(b.id);
    const p=coastalGullPose(b,now);
    if(p.wx>=left-24&&p.wx<=right+24&&p.wy>=top-24&&p.wy<=bottom+64)out.push(p);
   }
 return out;
}
// Each wing has a shoulder, secondary feathers and dark primary tips.
// Project a compact bird into eight directions with distinct stroke shapes.
export function paintFlightGull(r,p,dir,wing){
 const a=dir*TAU/8,cs=Math.cos(a),sn=Math.sin(a);
 const pt=([f,s,z=0])=>[clamp(Math.round(14+f*cs-s*sn),0,27),clamp(Math.round(12+(f*sn+s*cs)*.69-z),0,23)];
 const poly=(q,c)=>p(q.map(pt),c);
 const forms=[[9,6],[11,3],[12,0],[9,-4],[12,0],[5,-1],[11,2]],form=forms[wing];
 const color='#a4b2ae',tip='#465e65',white='#f6edda',shade='#c9d0c5';
 for(const side of [-1,1]){
  const span=form[0]-(wing===6&&side===1?4:0),lift=form[1]+(wing===6?side*3:0);
  const s=n=>n*side,z=n=>n*lift;
  poly([[2,s(1),0],[1,s(5),z(.42)],[-2,s(span-3),z(.85)],[-6,s(span),z(1)],[-7,s(span-2),z(.9)],[-5,s(5),z(.35)],[-3,s(1),0]],color);
  poly([[1,s(2),1],[0,s(5),z(.42)+1],[-3,s(span-3),z(.85)+1],[-5,s(span-3),z(.85)],[-4,s(4),z(.35)]],shade);
  poly([[-2,s(span-3),z(.85)],[-6,s(span),z(1)],[-7,s(span-2),z(.9)],[-5,s(span-4),z(.72)]],tip);
 }
 poly([[-4,-2],[-8,-3],[-7,0],[-8,3],[-3,2]],'#d3d7c8');
 poly([[-5,-1],[-3,-3],[3,-3],[6,-1],[5,2],[0,3],[-4,2]],'#a9b5af');
 poly([[-4,-1,1],[-2,-2,1],[3,-2,1],[5,0,1],[3,2,1],[-2,2,1]],white);
 poly([[3,-2,1],[6,-2,1],[7,0,1],[6,2,1],[3,1,1]],white);
 poly([[6,-1,1],[9,0,1],[6,1,1]],'#d6a45f');
 const [x,y]=pt([5,-1,1]);r(x,y,1,1,'#364f54');
}
export function paintRestGull(r,p,dir,mode){
 const flip=(x,w)=>dir===0?x:18-x-w,R=(x,y,w,h,c)=>r(flip(x,w),y,w,h,c);
 const P=(q,c)=>p(q.map(([x,y])=>[dir===0?x:18-x,y]),c),float=mode===3;
 if(!float){R(7,14,1,2,'#b68d53');R(10,14,1,2,'#b68d53');R(6,16,3,1,'#d1a263');R(10,16,3,1,'#d1a263');}
 P([[2,10],[5,7],[11,7],[14,10],[13,14],[5,14],[1,12]],'#9aa9a5');
 P([[3,9],[6,8],[12,8],[13,11],[10,13],[4,12]],'#cbd2c6');
 P([[3,9],[6,9],[8,11],[5,12],[1,12]],'#4d6469');
 R(7,8,5,4,'#f6edda');
 const hx=mode===1?8:mode===2?12:12,hy=mode===1?7:mode===2?11:4;
 R(hx,hy,4,5,'#f6edda');R(hx+1,hy-1,2,1,'#f6edda');
 R(hx+(mode===1?0:3),hy+1,1,1,'#344e53');
 if(mode===1)R(hx-1,hy+3,2,1,'#d8aa62');else R(hx+4,hy+3,2,1,'#d8aa62');
}
export function createGullArt(sprite,blit){
 const flight=Array.from({length:8},(_,d)=>Array.from({length:7},(_,w)=>sprite(GULL_W,GULL_H,(r,p)=>paintFlightGull(r,p,d,w))));
 const resting=Array.from({length:2},(_,d)=>Array.from({length:4},(_,m)=>sprite(GULL_REST_W,GULL_REST_H,(r,p)=>paintRestGull(r,p,d,m))));
 function draw(g,x,y,p,light){
  const old=g.globalAlpha??1,opacity=clamp((.7-light.night)*4,0,1)*(1-(light.weather?.storm??0)*.26);
  if(opacity<=0)return;
  g.globalAlpha=old*opacity;
  if(p.ground){
   const mode=p.mode==='preen'?1:p.mode==='peck'?2:p.mode==='float'?3:0;
   blit(g,resting[p.facing<0?1:0][mode],x-9,y-(mode===3?13:17));
  }else{
   const d=mod(Math.round(p.heading/TAU*8),8),w=p.wing??[0,1,2,3,2,1,0,1][p.frame];
   blit(g,flight[d][w],x-14,y-Math.round(p.alt)-12);
  }
  g.globalAlpha=old;
 }
 return {draw};
}
export function paintGullSplash(g,x,y,p,light){
 if(p.mode!=='float')return;
 const old=g.globalAlpha??1,t=1-p.splash,rx=5+Math.round(t*8),ry=2+Math.round(t*3);
 g.globalAlpha=old*(.14+.27*p.splash)*(1-light.night);
 g.fillStyle='#c4e0d3';x=Math.round(x);y=Math.round(y);
 for(const d of [-1,1]){g.fillRect(x-rx,y+d*ry,rx*2+1,1);g.fillRect(x+d*(rx+1),y-ry+1,1,Math.max(1,ry*2-1));}
 if(p.splash>.45){g.fillStyle='#e4ebd8';g.fillRect(x-7,y-6,2,2);g.fillRect(x+6,y-5,2,1);g.fillRect(x+2,y-9,1,2);}
 g.globalAlpha=old;
}
