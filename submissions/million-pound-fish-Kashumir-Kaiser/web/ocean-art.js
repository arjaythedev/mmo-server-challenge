// Ocean ornaments share the school atlas, and are entirely client-side.
// Rock collision comes from ocean-rocks.json; reefs are visibly submerged.
import {oceanRock,mainland,pierPart} from './world-layout.js';
import {centralCell} from './central-islands.js';
import {paintFormation} from './landform-art.js';
import {reflectSprite} from './reflection-art.js';
import {flightStyle} from './gull-art.js';
const hash=(x,y)=>(Math.imul(x+73,73856093)^Math.imul(y+127,19349663))>>>0;
function poly(r,points,c){
 const lo=Math.min(...points.map(p=>p[1])),hi=Math.max(...points.map(p=>p[1]));for(let y=lo;y<hi;y++){const xs=[];for(let i=0,j=points.length-1;i<points.length;j=i++){const [a,b]=points[j],[d,e]=points[i];if((b>y+.5)!==(e>y+.5))xs.push(a+(y+.5-b)*(d-a)/(e-b));}xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2){const a=Math.ceil(xs[i]-.5),b=Math.ceil(xs[i+1]-.5);if(b>a)r(a,y,b-a,1,c);}}
}
export function reefCell(x,y){if(x<0||y<0||x>=400||y>=400||mainland(x,y)||pierPart(x,y)||oceanRock(x,y)||centralCell(x,y))return false;const a=Math.floor(x/8),b=Math.floor(y/8),h=hash(a,b),cx=a*8+2+h%4,cy=b*8+2+(h>>>9)%4;return h%4!==0&&(x-cx)**2+(y-cy)**2<=2+(h%3);}
export function paintReef(g,sx,sy,x,y,seed){
 paintFormation(g,sx,sy,x,y,reefCell,'reef');
 // No detached coral stamps outside the solid reef silhouette.
}
export function paintOceanRock(g,sx,sy,x,y,seed){
 paintFormation(g,sx,sy,x,y,oceanRock,'sea');
}
export function createOceanArt(atlas,g,y0){
 let x=0,y=y0,row=0;const bake=(w,h,paint)=>{if(x+w>atlas.width){x=0;y+=row;row=0;}if(y+h>atlas.height)throw Error('Ocean atlas overflow');const s={x,y,w,h};const r=(a,b,w,h,c)=>{const l=Math.max(0,a),t=Math.max(0,b),rr=Math.min(s.w,a+w),bb=Math.min(s.h,b+h);if(rr<=l||bb<=t)return;g.fillStyle=c;g.fillRect(s.x+l,s.y+t,rr-l,bb-t);};paint(r,(q,c)=>poly(r,q,c));x+=w;row=Math.max(row,h);return s;};
 const ships=Array.from({length:4},(_,dir)=>bake(112,64,(r,p)=>{
  // Side-facing ferries have a long hull, bow, cabin, wheelhouse, stack,
  // railings and a clearly visible passenger deck. Vertical views are narrower.
  const mirror=dir===1,vertical=dir===0||dir===3;
  if(vertical){
   const front=dir===3;
   p([[30,51],[27,25],[36,11],[56,2],[76,11],[85,25],[82,51],[73,60],[39,60]],'#233a40');
   p([[33,49],[30,26],[40,13],[56,6],[72,13],[82,26],[79,49],[72,57],[40,57]],'#94553e');
   p([[34,43],[33,26],[42,16],[56,10],[70,16],[79,26],[78,43],[70,51],[42,51]],'#d4ad79');
   for(let v=24;v<50;v+=5)r(36,v,40,1,'#a78661');
   r(41,front?23:29,30,20,'#283e45');r(43,front?25:31,26,16,'#e7d3a3');r(39,front?20:26,34,5,'#427b7b');r(43,front?22:28,26,2,'#a7c7bb');r(46,front?28:34,20,6,'#41616b');
   r(52,14,7,14,'#774b3b');r(51,11,9,4,'#b96e4b');r(52,12,7,2,'#e2b077');
   for(const u of [35,76]){r(u,25,2,22,'#f2dbad');for(let v=26;v<46;v+=7)r(u-1,v,4,1,'#f2dbad');}
   r(45,48,22,4,'#f1dbab');r(51,46,10,2,'#956e4c');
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
  R(13,39,8,5,'#8e654b');R(88,40,9,4,'#8e654b');R(19,28,3,6,'#3f5555');R(91,28,3,6,'#3f5555');
 }));
 const clouds=Array.from({length:3},(_,k)=>bake(96,48,(r,p)=>{
  p([[2,30],[9,22],[18,23],[23,12],[35,11],[41,5],[54,7],[62,14],[72,12],[82,19],[86,24],[94,29],[90,36],[72,41],[21,41],[8,36]],'#9cb8bd');
  p([[4,29],[13,23],[22,24],[27,14],[39,13],[44,7],[55,9],[62,17],[73,15],[81,21],[91,28],[85,33],[70,36],[22,36],[10,33]],'#e0ece4');
  p([[15,24],[25,23],[31,15],[40,15],[45,10],[53,12],[60,20],[72,18],[81,24],[71,28],[25,29]],'#f2f2de');r(22+k*7,32,28,1,'#c3d7d5');
 }));
 const draw=(ctx,s,x,y,scale=1)=>ctx.drawImage(atlas,s.x,s.y,s.w,s.h,Math.round(x),Math.round(y),s.w*scale,s.h*scale);
 function ferry(ctx,px,py,dir,now,moving,self){
  const bob=Math.round(Math.sin(now*.004)*1.5),by=py+bob;
  if(moving){const along=[[0,-1],[1,0],[-1,0],[0,1]][dir]??[1,0];const phase=(now/90)%8;ctx.fillStyle='#9fc8c4';for(let j=0;j<8;j++){const d=34+j*5+phase,u=px+along[0]*d,v=by+along[1]*d;ctx.fillRect(Math.round(u-5),Math.round(v-2),11,1);if(j%2===0)ctx.fillRect(Math.round(u+5),Math.round(v+3),5,1);}}
  draw(ctx,ships[dir]??ships[2],px-56,by-42);
  // Tiny passenger on the open deck, not a skiff concealed under a ship.
  const u=px+(dir===1?31:dir===2?-31:0),v=by+(dir===0?0:dir===3?5:-3);
  ctx.fillStyle='#35484a';ctx.fillRect(u-3,v-5,7,8);ctx.fillStyle=self?'#e0b577':'#9eaf9b';ctx.fillRect(u-2,v-4,5,4);ctx.fillStyle='#e5bb8d';ctx.fillRect(u-2,v-8,5,4);ctx.fillStyle='#456c70';ctx.fillRect(u-4,v-9,9,2);
  const smoke=(now%1000)/1000;ctx.fillStyle='#aebfba';const sx=px+(dir===2?-20:dir===1?20:0),sy=by-39;ctx.fillRect(Math.round(sx+smoke*9),Math.round(sy-smoke*10),4,2);
 }
 function sky(ctx,now,worldX,worldY,ox,oy,w,h,night,shadow=false,weather=null){
  if(night>.7)return;const span=600,drift=now*.018,ax=Math.floor((worldX-drift)/span),ay=Math.floor(worldY/span);
  const cloud=weather?.cloud??.35,before=ctx.globalAlpha??1;ctx.globalAlpha=before*(shadow?.06+.12*cloud:.12+.28*cloud)*(1-night);
  for(let a=ax-2;a<=ax+2;a++)for(let b=ay-2;b<=ay+2;b++){const seed=hash(a,b);if(seed%3===0)continue;const px=ox+(a*span+drift+seed%340)*1.28,py=oy+(b*span+120+(seed>>>9)%300)*1.28;if(px<-200||py<-100||px>w+80||py>h+80)continue;
   if(shadow){ctx.fillStyle='#183d47';for(const [u,v,ww,hh] of [[0,12,72,14],[12,4,52,28],[30,0,35,36]])ctx.fillRect(Math.round(px+u+20),Math.round(py+v+22),ww,hh);}
   else draw(ctx,clouds[seed%3],px,py,1.35);
  }
  ctx.globalAlpha=before;
 }
 function ferryReflection(ctx,px,py,dir,now,light){
  const s=ships[dir]??ships[2],by=py+Math.round(Math.sin(now*.004)*1.5),line=dir===0||dir===3?60:56;
  return reflectSprite(ctx,atlas,s,px-56,by-42+line,line,now,light,0,8);
 }
 return {ferry,sky,ferryReflection};
}
export function offshoreBird(now,x,y,bird=0){
 const span=720,a=Math.floor(x/span),b=Math.floor(y/span),h=hash(a,b),phase=now*.00016+h%300+bird*.28+.13*Math.sin(now*.000071+h%19);
 const wx=a*span+span/2+Math.cos(phase)*210+bird*16,wy=b*span+span/2+Math.sin(phase)*180+bird*12;
 const dx=-210*Math.sin(phase),dy=180*Math.cos(phase),heading=Math.atan2(dy,dx);
 return {wx,wy,alt:25+bird*3+5*Math.sin(phase*2+bird*.7),facing:dx<0?-1:1,frame:((Math.floor(now/115+bird*2)%8)+8)%8,heading,...flightStyle(now,(h%997)+bird*23,Math.sin(phase))};
}

 // The flock grid is fixed in world space. Select only circuits whose
 // possible positions can overlap the current viewport, at any zoom.
export function visibleOffshoreBirds(now,left,top,right,bottom){
 const span=720,out=[];
 const x0=Math.max(0,Math.ceil((left-20-602)/span)),x1=Math.min(13,Math.floor((right+20-150)/span));
 const y0=Math.max(0,Math.ceil((top-20-564)/span)),y1=Math.min(13,Math.floor((bottom+38-180)/span));
 for(let b=y0;b<=y1;b++)for(let a=x0;a<=x1;a++)for(let bird=0;bird<3;bird++){
  const pose=offshoreBird(now,a*span,b*span,bird);
  if(pose.wx>=left-20&&pose.wx<=right+20&&pose.wy>=top-20&&pose.wy<=bottom+38)out.push(pose);
 }
 return out;
}
