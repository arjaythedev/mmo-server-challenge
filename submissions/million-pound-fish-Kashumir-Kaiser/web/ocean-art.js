import {createGuardianWaters} from './guardian-waters.js';
// Ocean ornaments share the school atlas, and are entirely client-side.
// Authored reefs come from ocean-rocks.json. Collision is handled separately.
import {oceanRock,mainland,pierPart} from './world-layout.js';
import {centralCell,centralShape} from './central-islands.js';
import {surface,berthArt} from './grounds.js';
import {paintFormation} from './landform-art.js';
import {reflectSprite} from './reflection-art.js';
import {flightStyle} from './gull-art.js';
const hash=(x,y)=>(Math.imul(x+73,73856093)^Math.imul(y+127,19349663))>>>0;
// Short wind streaks and broken caustics repeat on the shared atlas. The
// slower depth field is painted in world space as terrain chunks are built.
export function paintSeaTexture(r){
 const colors=['#14618b','#166d94','#16799d','#1884a2','#1a8fa8','#209bab','#27a8af'];
 const tau=2*Math.PI;
 for(let y=0;y<192;y+=2){
  let start=0,last=-1;
  for(let x=0;x<=512;x+=2){
   let shade=-1;
   if(x<512){
    const u=x*tau/512,v=y*tau/192;
    const bend=v+.38*Math.sin(2*u+v)+.16*Math.sin(5*u-v)+.06*Math.sin(13*u+3*v);
    const swell=.76*Math.sin(2*bend+u)+.73*Math.cos(bend-2*u)+.50*Math.sin(4*bend+3*u);
    const chop=.16*Math.cos(17*v-8*u)+.13*Math.sin(31*v+17*u);
    shade=Math.round(3+swell+chop);
   }
   if(shade===last)continue;
   if(last>=0)r(start,y,x-start,2,colors[last]);
   last=shade;start=x;
  }
 }
 for(let i=0;i<128;i++){
  const seed=hash(i,419),x=seed%484,y=1+(seed>>>11)%186;
  const length=3+seed%10;
  r(x,y,length,1,i%3?'#96f8ec29':'#0a426733');
  if(i%4===0){
   r(x+length-1,y+1,4,1,'#96f8ec29');
   r(x+length+5,y+1,2,1,'#ccfff433');
   r(x+length+5,y+4,3,1,'#96f8ec26');
  }
 }
}

// Merge runs with similar depth. No per-frame sampling or extra textures.
export function paintSeaDepth(g,sx,sy,x,y){
 const before=g.globalAlpha??1;
 for(let v=0;v<32;v+=4){
  const Y=y*32+v;
  let start=0,last=0;
  for(let u=0;u<=32;u+=8){
   const X=x*32+u;
   const swell=Math.sin(X*.009+Y*.013)+.8*Math.cos(Y*.017-X*.004)+
      .5*Math.sin(X*.016-Y*.032+Math.sin(X*.019));
   const level=u===32?0:Math.round(swell*3);
   if(level===last)continue;
   if(last){
    g.globalAlpha=before*Math.abs(last)*.055;
    g.fillStyle=last>0?'#37efcd':'#122d65';
    g.fillRect(sx+start,sy+v,u-start,4);
   }
   start=u;last=level;
  }
 }
 g.globalAlpha=before;
}
function poly(r,points,c){
 const lo=Math.min(...points.map(p=>p[1])),hi=Math.max(...points.map(p=>p[1]));for(let y=lo;y<hi;y++){const xs=[];for(let i=0,j=points.length-1;i<points.length;j=i++){const [a,b]=points[j],[d,e]=points[i];if((b>y+.5)!==(e>y+.5))xs.push(a+(y+.5-b)*(d-a)/(e-b));}xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2){const a=Math.ceil(xs[i]-.5),b=Math.ceil(xs[i+1]-.5);if(b>a)r(a,y,b-a,1,c);}}
}
// Stagger and stretch shoals independently. The cell hash's low bits repeat
// on a grid, so mix them before choosing the reef centre and direction.
export function reefCell(x,y){
 if(surface(x,y)!=='W'||berthArt(x,y)||pierPart(x,y)||oceanRock(x,y)||centralCell(x,y))return false;
 const a=Math.floor(x/8),b=Math.floor(y/8),seed=hash(a,b);
 const h=Math.imul(seed^(seed>>>16),0x27d4eb2d)>>>0;
 if(h%5===0)return false;
 const u=x-(a*8+2+(h>>>8)%4),v=y-(b*8+2+(h>>>20)%4);
 const along=(h&8)?u:v,across=((h&8)?v:u)+along*((h&16)?.45:-.45);
 if(along**2*.68+across**2*1.4>=1.4+(h>>>16)%4*.68)return false;
 // The same mask controls painting and shape generation, so the contour
 // stops before a shoreline overlay or a berth can cut a rock in half.
 for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
  if(mainland(x+i,y+j)||centralShape(x+i,y+j))return false;
 }
 return true;
}
function submergedReef(g,sx,sy,x,y,seed,occupied){
 // Keep the seabed visible through the rocks. Coral and kelp only grow
 // on inner shelf cells, well within the material's rounded edge.
 const before=g.globalAlpha??1;
 g.globalAlpha=before*.56;
 paintFormation(g,sx,sy,x,y,occupied,'reef');
 if(seed%3!==1&&occupied(x-1,y)&&occupied(x+1,y)&&occupied(x,y+1)){
  const base=sx+11+seed%10,foot=sy+18+(seed>>>9)%6;
  const r=(a,b,w,h,c)=>{g.fillStyle=c;g.fillRect(base+a,foot+b,w,h);};
  r(-9,-1,18,3,'#105672');r(-6,-2,13,1,'#29979b');
  if(seed&8){
   // Staghorn coral with rose tips and a cool shaded foot.
   r(-2,-7,3,7,'#5c7386');r(-1,-13,2,11,'#bc8185');
   r(-6,-7,5,2,'#bc8185');r(-7,-11,2,5,'#e19688');
   r(-4,-9,1,3,'#f3b395');r(-1,-14,2,3,'#f3b395');
   r(0,-6,6,2,'#ca8b86');r(4,-9,2,4,'#e19688');
   r(5,-9,3,1,'#f3b395');r(2,-12,1,3,'#ec9f92');r(1,-10,2,1,'#ec9f92');
   r(-4,-3,2,3,'#d58782');r(3,-2,4,2,'#907d80');
  }else{
   for(let j=0;j<5;j++){
    const u=j*3-6,h=5+((seed>>>(j*4))&7);
    r(u,-h+3,2,h-3,'#116575');
    r(u-1,-h+1,2,4,'#178983');
    r(u-2,-h-1,2,3,'#5fc89e');
    r(u+2,-h+4,1,2,'#58be9c');
   }
  }
  r(-5,0,5,2,'#478b90');r(1,1,6,1,'#276c7c');
  r(-7,-15,2,1,'#acf9e3');r(-4,-18,1,1,'#c4fff3');
 }
 g.globalAlpha=before;
}
export function paintReef(g,sx,sy,x,y,seed){
 submergedReef(g,sx,sy,x,y,seed,reefCell);
}
export function paintOceanRock(g,sx,sy,x,y,seed){
 submergedReef(g,sx,sy,x,y,seed,oceanRock);
}
export function createOceanArt(atlas,g,y0){
 let x=0,y=y0,row=0;const bake=(w,h,paint)=>{if(x+w>atlas.width){x=0;y+=row;row=0;}if(y+h>atlas.height)throw Error('Ocean atlas overflow');const s={x,y,w,h};const r=(a,b,w,h,c)=>{const l=Math.max(0,a),t=Math.max(0,b),rr=Math.min(s.w,a+w),bb=Math.min(s.h,b+h);if(rr<=l||bb<=t)return;g.fillStyle=c;g.fillRect(s.x+l,s.y+t,rr-l,bb-t);};paint(r,(q,c)=>poly(r,q,c));x+=w;row=Math.max(row,h);return s;};
 const ships=Array.from({length:4},(_,dir)=>bake(112,64,(r,p)=>{
  // Side-facing ferries have a long hull, bow, cabin, wheelhouse, stack,
  // railings and a clearly visible passenger deck. Vertical views are narrower.
  const mirror=dir===1,vertical=dir===0||dir===3;
  if(vertical){
   const front=dir===3;
   const hull=(points,color)=>p(front?points:points.map(([x,y])=>[x,62-y]),color);
   hull([[30,51],[27,25],[36,11],[56,2],[76,11],[85,25],[82,51],[73,60],[39,60]],'#233a40');
   hull([[33,49],[30,26],[40,13],[56,6],[72,13],[82,26],[79,49],[72,57],[40,57]],'#94553e');
   hull([[34,43],[33,26],[42,16],[56,10],[70,16],[79,26],[78,43],[70,51],[42,51]],'#d4ad79');
   for(let v=24;v<50;v+=5)r(36,v,40,1,'#a78661');
   r(41,front?23:29,30,20,'#283e45');r(43,front?25:31,26,16,'#e7d3a3');r(39,front?20:26,34,5,'#427b7b');r(43,front?22:28,26,2,'#a7c7bb');r(46,front?28:34,20,6,'#41616b');
   r(52,14,7,14,'#774b3b');r(51,11,9,4,'#b96e4b');r(52,12,7,2,'#e2b077');
   for(const u of [35,76]){r(u,25,2,22,'#f2dbad');for(let v=26;v<46;v+=7)r(u-1,v,4,1,'#f2dbad');}
   r(45,48,22,4,'#f1dbab');r(51,46,10,2,'#956e4c');
   r(34,24,4,4,'#e86842');r(74,24,4,4,'#40bb97');
   r(35,24,2,2,'#ffe180');r(75,24,2,2,'#fff4ad');
   r(40,front?20:26,32,1,'#a4dbcb');
   for(let i=0;i<3;i++)r(51+i*5,front?28:34,1,6,'#d4a16b');
   return;
  }
  const R=(a,b,w,h,c)=>r(mirror?112-a-w:a,b,w,h,c),P=(q,c)=>p(q.map(([a,b])=>[mirror?112-a:a,b]),c);
  P([[1,36],[13,24],[86,24],[111,35],[103,49],[90,56],[15,56],[4,48]],'#233840');
  P([[4,37],[15,27],[85,27],[107,36],[100,47],[87,53],[16,53],[7,47]],'#a35841');
  P([[6,34],[17,25],[88,25],[106,35],[99,43],[85,48],[17,48]],'#d5ad76');
  R(12,46,87,3,'#efdeab');R(19,51,69,2,'#6b453b');
  for(let a=19;a<95;a+=7)R(a,30,1,15,'#af8c62');
  R(27,22,50,19,'#785847');R(29,23,46,16,'#e8d4a7');
  R(24,19,56,6,'#345c63');R(26,18,52,3,'#80a7a0');
  for(let a=33;a<73;a+=9){R(a,27,6,8,'#3d5865');R(a+1,28,4,2,'#91b7b6');}
  R(45,7,22,14,'#34474d');R(47,8,18,12,'#eedab0');R(48,10,16,6,'#435f6a');R(50,11,12,2,'#9dbbb7');R(43,5,26,4,'#437c7a');
  R(31,6,9,15,'#704a3e');R(30,5,11,3,'#b76a48');R(31,10,9,3,'#e5b877');
  R(86,12,2,25,'#624b3c');R(88,12,13,7,'#cf7956');R(88,12,10,2,'#eeb77c');
  R(8,35,17,2,'#eee0af');R(81,35,21,2,'#eee0af');for(const a of [12,20,85,93,101])R(a,35,2,7,'#f3deaf');
  for(const u of [21,78]){
   R(u,42,11,10,'#492e32');R(u+1,43,9,8,'#d64a2c');
   R(u+4,43,3,8,'#fff0c1');R(u+1,46,9,2,'#fff0c1');R(u+3,45,5,4,'#672d28');
  }
  R(19,24,5,4,'#e07c31');R(20,24,3,2,'#fff296');
  R(13,39,8,5,'#8e654b');R(88,40,9,4,'#8e654b');R(19,28,3,6,'#3f5555');R(91,28,3,6,'#3f5555');
 }));
 // Match each drift shadow to its own cloud silhouette in the same row.
 // Feathering the edge with one more tone keeps it light over an actor.
 const clouds=Array.from({length:4},(_,k)=>bake(96,48,(r,p)=>{
  const shadow=k>=2,shift=(k%2)*10;
  const lo=shadow?'#1138518a':'#8fc6d3',mid=shadow?'#113851b0':'#cfefec',hi=shadow?'#113851c0':'#fffce7';
  p([[1,31],[4,24],[10,22],[16,23],[18,17],[25,13],[32,14],[34+shift,8],
    [41+shift,5],[51+shift,5],[58+shift,9],[62+shift,16],[73,15],[81,19],
    [83,24],[91,26],[95,32],[90,36],[82,37],[72,41],[22,41],[15,38],[6,38]],lo);
  p([[4,31],[9,25],[18,26],[20,19],[26,15],[34,16],[36+shift,10],
    [43+shift,7],[51+shift,7],[57+shift,12],[61+shift,20],[72,18],[79,21],
    [82,27],[88,28],[91,32],[76,35],[25,37],[11,34]],mid);
  p([[14,25],[23,22],[28,16],[35,18],[38+shift,11],[44+shift,8],[51+shift,8],
    [57+shift,14],[60+shift,24],[72,20],[78,23],[72,27],[49,26],[39,29],[22,28]],hi);
  r(10,40,8,1,lo);r(78,40,14,1,lo);r(63,42,11,1,mid);
 }));
 const draw=(ctx,s,x,y,scale=1)=>ctx.drawImage(atlas,s.x,s.y,s.w,s.h,Math.round(x),Math.round(y),s.w*scale,s.h*scale);
 function ferry(ctx,px,py,dir,now,moving,self){
  const bob=Math.round(Math.sin(now*.004)*1.5),by=Math.round(py)+bob;
  px=Math.round(px);
  const before=ctx.globalAlpha??1;
  if(moving){
   const [ax,ay]=[[0,-1],[1,0],[-1,0],[0,1]][dir]??[1,0];
   ctx.fillStyle='#c5f5de';
   for(let j=0;j<8;j++){
    const t=(j+now/120)%8,d=(ay?18:44)+t*4;
    ctx.globalAlpha=before*.75*(1-t/8);
    for(const side of [-1,1]){
     const off=side*((ay?21:6)+t*1.7+Math.sin(j*3+t));
     const u=Math.round(px+ax*d+ay*off),v=Math.round(by+6+ay*d+ax*off);
     ctx.fillRect(u,v,ay?3:6,ay?4:2);ctx.fillRect(u-4,v+3,3,1);
    }
   }
   ctx.globalAlpha=before;
  }
  draw(ctx,ships[dir]??ships[2],px-56,by-42);
  // The passenger stands on the open deck.
  const u=px+(dir===1?31:dir===2?-31:0),v=by+(dir===0?0:dir===3?5:-3);
  ctx.fillStyle='#183c4e';ctx.fillRect(u-4,v-8,9,11);
  ctx.fillStyle=self?'#e46c3f':'#36978e';ctx.fillRect(u-3,v-4,7,5);
  ctx.fillStyle='#ffdda1';ctx.fillRect(u-2,v-8,5,4);
  ctx.fillStyle='#4a3541';ctx.fillRect(u+1,v-7,1,1);
  ctx.fillStyle='#efac43';ctx.fillRect(u-4,v-10,9,2);ctx.fillRect(u-2,v-12,5,2);
  const sx=px+(dir===2?-20:dir===1?20:0),sy=by-(dir===1||dir===2?37:31);
  for(let i=0;i<3;i++){
   const t=(now/1770+i/3)%1;
   ctx.globalAlpha=before*.7*(1-t);
   ctx.fillStyle='#f6eed3';
   ctx.fillRect(Math.round(sx-2+t*10),Math.round(sy-t*19),4+Math.floor(t*5),3+Math.floor(t*3));
  }
  ctx.globalAlpha=before;
 }
 function sky(ctx,now,worldX,worldY,ox,oy,w,h,night,shadow=false,weather=null){
  if(night>.7)return;
  const span=225,drift=now*.013,ax=Math.floor((worldX-drift)/span),ay=Math.floor(worldY/span);
  const cloud=weather?.cloud??.35,before=ctx.globalAlpha??1;
  // One sparse layer of small wisps in blue sky. A second, broad
  // layer of shadows travels across the islands under thicker fronts.
  const cover=Math.min(1,Math.max(0,(cloud-.15)/.5));
  for(let a=ax-3;a<=ax+3;a++)for(let b=ay-2;b<=ay+2;b++){
   const seed=hash(a,b);
   if(seed%3===0)continue;
   const opacity=(seed%4===1?1:cover)*(1-night)*(1-(weather?.fog??0)*.7);
   if(opacity<.01)continue;
   ctx.globalAlpha=before*(shadow?.1+.16*cover:.055+.125*cover)*opacity;
   const px=ox+(a*span+drift+seed%145)*1.28,py=oy+(b*span+13+(seed>>>9)%145)*1.28;
   if(px<-268||py<-158||px>w+80||py>h+80)continue;
   draw(ctx,clouds[(seed%2)+(shadow?2:0)],px+(shadow?20:0),py+(shadow?22:0),1.23+(seed%19)*.037+cover*.55);
  }
  ctx.globalAlpha=before;
 }
 function ferryReflection(ctx,px,py,dir,now,light){
  const s=ships[dir]??ships[2],by=py+Math.round(Math.sin(now*.004)*1.5),line=dir===0||dir===3?60:56;
  return reflectSprite(ctx,atlas,s,px-56,by-42+line,line,now,light,0,8);
 }
 return {ferry,sky,ferryReflection,guardians:createGuardianWaters(atlas,bake)};
}
export const OFFSHORE_FLOCK=5;
export function offshoreBird(now,x,y,bird=0){
 const span=720,a=Math.floor(x/span),b=Math.floor(y/span),h=hash(a,b);
 // A second pair circles in a different direction and at a different
 // height. Flocking companions turn in succession, not in perfect sync.
 const pair=bird>=3,index=pair?bird-3:bird;
 const phase=now*(pair?-.000205:.00016)+h%300+index*(pair?.35:.28)+(pair?Math.PI:0)+.13*Math.sin(now*.000071+h%19);
 const rx=pair?178:210,ry=pair?147:180;
 const wx=a*span+span/2+Math.cos(phase)*rx+index*16,wy=b*span+span/2+Math.sin(phase)*ry+index*12;
 const dx=-rx*Math.sin(phase),dy=ry*Math.cos(phase),heading=pair?Math.atan2(-dy,-dx):Math.atan2(dy,dx);
 return {wx,wy,alt:(pair?16:25)+index*3+5*Math.sin(phase*2+bird*.7),facing:Math.cos(heading)<0?-1:1,frame:((Math.floor(now/115+bird*2)%8)+8)%8,heading,...flightStyle(now,(h%997)+bird*23,Math.sin(phase))};
}
 // The flock grid is fixed in world space. Select only circuits whose
 // possible positions can overlap the current viewport, at any zoom.
export function visibleOffshoreBirds(now,left,top,right,bottom){
 const span=720,out=[];
 const x0=Math.max(0,Math.ceil((left-20-602)/span)),x1=Math.min(13,Math.floor((right+20-150)/span));
 const y0=Math.max(0,Math.ceil((top-20-564)/span)),y1=Math.min(13,Math.floor((bottom+38-180)/span));
 for(let b=y0;b<=y1;b++)for(let a=x0;a<=x1;a++)for(let bird=0;bird<OFFSHORE_FLOCK;bird++){
  const pose=offshoreBird(now,a*span,b*span,bird);
  if(pose.wx>=left-20&&pose.wx<=right+20&&pose.wy>=top-20&&pose.wy<=bottom+38)out.push(pose);
 }
 return out;
}
