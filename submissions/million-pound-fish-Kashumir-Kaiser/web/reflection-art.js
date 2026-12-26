// Water-only reflected sprites and scenery. No framebuffer readback,
 // offscreen canvas, terrain query or persistent particles in the frame loop.
const SPAN=256,TILE=32,SIDE=8;
const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
const hash=(x,y)=>(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;
export function reflectionWater(mask,region,pier,rock){
 return (mask===2||mask===6)&&!region&&!pier&&!rock;
}
// Merge water cells into disjoint rectangles, including entire sea chunks
// as one rect. The list lives on the existing terrain chunk.
export function waterRectangles(bits){
 const runs=[];let prev=new Map();
 for(let y=0;y<SIDE;y++){
  const next=new Map();
  for(let x=0;x<SIDE;){
   if(!bits[y*SIDE+x]){x++;continue;}
   const start=x;while(x<SIDE&&bits[y*SIDE+x])x++;
   const k=start*16+x,i=prev.get(k);
   if(i!==undefined){runs[i+3]+=TILE;next.set(k,i);}
   else{next.set(k,runs.length);runs.push(start*TILE,y*TILE,(x-start)*TILE,TILE);}
  }
  prev=next;
 }
 return runs;
}
export function withWaterClip(g,view,draw){
 if(!view?.chunks?.some(c=>c.runs.length))return false;
 g.save();
 try{
  g.beginPath();
  if(view.usePath&&typeof Path2D==='function'){
   // Path2D is immutable by convention after construction. Both
   // reflection passes share the identical screen-space rectangles.
   // No cached path survives a changed viewport or terrain window.
   let path=view.clipPath;
   if(!path){
    path=new Path2D();
    for(const c of view.chunks)for(let i=0;i<c.runs.length;i+=4)
     path.rect(c.x+c.runs[i],c.y+c.runs[i+1],c.runs[i+2],c.runs[i+3]);
    view.clipPath=path;
   }
   g.clip(path);
  }else{
   for(const c of view.chunks)for(let i=0;i<c.runs.length;i+=4)
    g.rect(c.x+c.runs[i],c.y+c.runs[i+1],c.runs[i+2],c.runs[i+3]);
   g.clip();
  }
  draw();
 }finally{g.restore();}
 return true;
}
export function reflectionStrength(light){
 const w=light.weather??{},night=light.night??0;
 return (.39-.12*night)*(1-.44*(w.rain??0))*(1-.24*(w.fog??0));
}
export function reflectionMotion(now,depth,x,light){
 const w=light.weather?.wind??.12,rain=light.weather?.rain??0;
 const amp=1+3*w+2*rain,t=now*.004+x*.039;
 return Math.round(Math.sin(t+depth*.63)*amp+Math.sin(t*.61-depth*.91)*amp*.35);
}
// Draw samples of the original sprite from its waterline upward, reversing
// their order and compressing vertical height. Gaps are the wave breaks.
// Each call is bounded to at most eight source-band blits.
export function reflectSprite(g,atlas,s,x,y,waterline,now,light,seed=0,bands=8){
 if(!s||waterline<=0)return 0;
 waterline=Math.min(s.h,Math.floor(waterline));bands=Math.min(8,Math.max(1,Math.floor(bands)));
 const prev=g.globalAlpha??1,strength=reflectionStrength(light),base=Math.max(1,Math.floor(waterline/bands)),height=Math.max(2,Math.round(base*.65));
 let drawn=0;
 try{
  for(let i=0;i<bands;i++){
   const d=i*base,src=waterline-1-d;if(src<0)break;
   const dx=reflectionMotion(now,i,x+seed%31,light),stretch=light.weather?.wind??0;
   const gap=i>2&&Math.sin(now*.005+seed%29+i*2.4)>.78-.28*stretch;
   if(gap)continue;
   g.globalAlpha=prev*strength*(1-i/(bands+1))*(i%2?.78:1);
   g.drawImage(atlas,s.x,s.y+src,s.w,1,Math.round(x+dx),Math.round(y+i*(height+1)),s.w,height);
   drawn++;
  }
 }finally{g.globalAlpha=prev;}
 return drawn;
}
// Sample the painted waterline of the foreground gunwale, then the rear
// benches and far rail as the reflection extends down into the trough.
// Called in the boat's local coordinates under its exact hull transform.
export function reflectSkiff(g,atlas,hull,rail,dir,rig,now,light){
 const line=dir===1||dir===2?21:23;
 const prev=g.globalAlpha??1,strength=reflectionStrength(light);
 let drawn=0;
 try{
  for(let i=0;i<7;i++){
   if(i>=3&&Math.sin(now*.004+i*2.4)>.76-.32*rig.sea)continue;
   const source=i<3?rail:hull,src=line-1-i*3;
   const dx=reflectionMotion(now,i,rig.hx,light);
   g.globalAlpha=prev*strength*(1-i/8)*(i%2?.7:1);
   g.drawImage(atlas,source.x,source.y+src,source.w,1,-17+dx,line-13+i*3,source.w,2);
   drawn++;
  }
 }finally{g.globalAlpha=prev;}
 return drawn;
}
// Static objects use a sparse world-space index. Rock strips are derived
// lazily from the actual landform raster and retained only on the anchor.
export function createReflectionPlan({sea,town,islands,buoys,isWater,rockBands}){
 const all=[],bins=new Map();
 function add(kind,x,y,extra={}){
  const a={id:all.length,kind,x,y,seed:hash(Math.floor(x),Math.floor(y)),...extra};
  all.push(a);
  for(let cy=Math.max(0,Math.floor((y-12)/SPAN));cy<=Math.min(49,Math.floor((y+64)/SPAN));cy++)
   for(let cx=Math.max(0,Math.floor((x-40)/SPAN));cx<=Math.min(49,Math.floor((x+40)/SPAN));cx++){
    const k=cy*64+cx,list=bins.get(k)||[];list.push(a);bins.set(k,list);
   }
 }
 for(const c of sea){
  const x=Math.floor(c.x/TILE),y=Math.floor(c.y/TILE);
  if(isWater(x,y+1))add('rock',x*TILE+16,(y+1)*TILE,{cx:x,cy:y});
 }
 function dock(x,y){if(isWater(x,y+1))add('dock',x*TILE+16,(y+1)*TILE);}
 for(const d of town.docks)for(let x=d.start;x<=d.end;x++)dock(x,d.row);
 for(const i of islands)for(let dx=i.edge+1;dx<=i.edge+5;dx++)dock(i.cx+dx,i.cy);
 for(const a of buoys)if(a.kind==='buoy')add('buoy',a.x,a.y+4,{theme:a.theme,sourceSeed:a.seed});
 return {all,bins,rockBands};
}
export function paintStaticReflection(g,a,ox,oy,now,light,rockBands){
 const x=Math.round(a.x+ox),y=Math.round(a.y+oy),prev=g.globalAlpha??1,strength=reflectionStrength(light);
 let draws=0;
 const rect=(u,v,w,h,c,alpha)=>{if(w<=0)return;g.fillStyle=c;g.globalAlpha=prev*strength*alpha;g.fillRect(Math.round(x+u),Math.round(y+v),w,h);draws++;};
 try{
  if(a.kind==='rock'){
   const bands=a.bands??(a.bands=rockBands(a.cx,a.cy));
   for(let i=0;i<bands.length;i++){
    const dx=reflectionMotion(now,i,a.x,light),fade=(1-i/(bands.length+1))*.78;
    if(i>3&&Math.sin(now*.004+i*2.1+a.seed%13)>.77)continue;
    for(const [u,w,color] of bands[i])rect(u-16+dx,i*3,w,2,color,fade);
   }
  }else if(a.kind==='dock'){
   for(let i=0;i<6;i++){
    const dx=reflectionMotion(now,i,a.x,light);
    rect(-15+dx,i*3,4+(i%2),2,i%2?'#b48c64':'#755542',.8*(1-i/7));
    if(i<2)rect(-10+dx,i*3,22,1,'#c8a475',.6-i*.15);
   }
  }else{
   // Match the existing buoy's world-space bob and motion.
   const seed=a.sourceSeed,bob=Math.round(2*Math.sin(now*.002+seed%17));
   const wind=light.wind??.5,sway=Math.round(wind*2*Math.sin(now*.0017+seed%9));
   for(let i=0;i<5;i++){
    const dx=reflectionMotion(now,i,a.x,light)+sway,w=i<2?6:3;
    rect(-Math.floor(w/2)+dx,i*2+bob,w,1,i===0?'#344f51':i===4?'#d0c591':a.theme?'#139e7d':'#e64c2f',.8*(1-i/6));
   }
  }
 }finally{g.globalAlpha=prev;}
 return draws;
}
// Specular points blink briefly at the crest of a swell. Use the same
// candidates at night, with a cool moonlit reflection.
export function paintWaterGlint(g,x,y,seed,now,light){
 const sun=light.sun,w=light.weather??{},night=light.night??0;
 const strength=Math.max((sun?.alpha??0)*3.8,night*.6*(1-.6*(w.cloud??0)));
 if(strength<.05)return false;
 const phase=Math.sin(now*(.0021+seed%13*.00006)+seed%177);
 if(phase<.56)return false;
 const prev=g.globalAlpha??1,level=(phase-.56)/.44;
 const alpha=prev*clamp(strength*level*(1-.65*(w.rain??0)));
 const u=Math.round(x+reflectionMotion(now,2,seed%313,light)),v=Math.round(y);
 const len=2+Math.round(level*4);
 g.fillStyle=night>.6?'#97f6ff':sun?.elevation<.50?'#ffdf94':'#fffdd9';
 try{
  g.globalAlpha=alpha*.55;
  g.fillRect(u-len,v,2*len+1,1);
  if(seed&1){
   g.fillRect(u+3,v+2,3,1);
   g.globalAlpha=alpha;g.fillRect(u-2,v,4,1);
  }else{
   g.globalAlpha=alpha;
   const height=Math.ceil(3*level);
   g.fillRect(u,v-height,1,2*height+1);
   g.fillRect(u-2,v,5,1);
   if(level>.94)g.fillRect(u-1,v-1,3,3);
  }
 }finally{g.globalAlpha=prev;}
 return true;
}

// A second, smaller pair crosses larger channels. Their depth and direction
// are independent of the main school, turtles and leaping dolphins.
function silverPair(g,left,top,w,h,seed,now,alpha){
 const phase=now*.00027+seed%89,speed=Math.cos(phase),dir=speed>0?-1:1;
 const visible=clamp((Math.abs(speed)-.1)*2.3);
 if(!visible)return;
 const x=Math.round(left+w*.5-Math.sin(phase)*(w*.5-26));
 const y=Math.round(top+h*.5-Math.cos(phase*.68)*(h*.5-23));
 for(let i=0;i<2;i++){
  const u=x-dir*i*13,v=y+8*i+Math.round(Math.sin(phase*5+i)*2),tail=Math.round(Math.sin(now*.012+i));
  g.globalAlpha=alpha*visible*.55;
  g.fillStyle='#073458';g.fillRect(u-5,v-1,10,3);g.fillRect(u-3,v-2,6,5);
  g.fillRect(u-7*dir,v-2+tail,2,4);
  g.fillStyle='#74f1ee';g.fillRect(u-3,v-1,7,1);g.fillRect(u+3*dir,v,1,1);
  g.fillStyle='#ffd36c';g.fillRect(u-6*dir,v+tail,2,1);
 }
 g.globalAlpha=alpha;
}
// A turtle surfaces for air, sweeping its fore-flippers in counterpoint to
// the shorter rear pair. It sinks before changing direction at either end.
function turtle(g,left,top,w,h,seed,now,alpha){
 const phase=now*.000131+seed%997;
 const speed=Math.cos(phase),dir=speed>0?1:-1,depth=clamp((Math.abs(speed)-.14)*2.1);
 if(!depth)return;
 const x=Math.round(left+w*.5+Math.sin(phase)*(w*.5-21));
 const y=Math.round(top+h*.5+speed*(h*.5-21)*.72+Math.cos(phase*5)*3);
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+(dir>0?u:-u-w),y+v,w,h);};
 const stroke=now*.005+seed%17,k=Math.round(Math.sin(stroke)*3);
 const ink='#16485a',skin='#70bc71',glow='#c7e890',rim='#ddc46c';
 g.globalAlpha=alpha*depth*.38;
 r(-10,-2,21,10,'#122d53');r(-7,-4,15,14,'#122d53');
 g.globalAlpha=alpha*depth*.94;
 for(const sign of [-1,1]){
  const fin=sign<0?-9:4;
  r(1+k,fin,6,5,ink);r(-1+k,sign<0?-11:8,5,3,ink);
  r(k,sign<0?-10:8,4,2,skin);r(2+k,fin+1,4,3,skin);
  r(-10-k,sign<0?-6:3,7,3,ink);r(-10-k,sign<0?-5:4,4,1,skin);
 }
 r(6,-3,8,6,ink);r(9,-4,4,8,ink);r(8,-2,5,4,skin);r(9,-3,3,6,skin);
 r(10,-3,2,1,glow);r(11,-1,2,2,'#102a3b');r(11,-1,1,1,'#fff7ce');
 r(-10,-4,18,8,ink);r(-8,-6,14,12,ink);r(-5,-7,8,14,ink);
 r(-9,-3,16,6,rim);r(-7,-5,12,10,rim);r(-4,-6,6,12,rim);
 r(-8,-2,14,4,'#477c50');r(-6,-4,10,8,'#477c50');
 r(-6,-3,4,3,'#93be56');r(-1,-4,4,3,'#a1cc61');r(1,0,4,3,'#568d4c');
 r(-5,1,5,2,'#659b4e');r(-5,-3,2,1,glow);
 g.globalAlpha=alpha*depth*depth*(.46+.18*Math.cos(stroke));
 r(-13,-5,6,1,'#d4f9da');r(-15,4,6,1,'#d4f9da');r(5,6,7,1,'#bcf6e2');
 r(-19,2+k,3,1,'#bcf6e2');r(8,5,3,1,'#bcf6e2');
 g.globalAlpha=alpha;
}
// Dolphins break the surface only in long open-water runs. The arc is
// timed to the body, with the tail reaching the surface a moment later.
function dolphin(g,left,top,w,h,seed,now,alpha){
 const phase=now*.00029+seed%839,speed=Math.cos(phase),dir=speed>0?1:-1;
 const visible=clamp((Math.abs(speed)-.25)*1.9);
 if(!visible)return;
 const x=Math.round(left+w*.5+Math.sin(phase)*(w*.5-32));
 const y=Math.round(top+h*.5+speed*(h*.5-50)*.7);
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+(dir>0?u:-u-w),y+v,w,h);};
 const arc=clamp(.5+Math.sin(phase)*dir*1.6),height=t=>Math.round(4*t*(1-t)*25);
 const rise=height(arc),bend=u=>-height(clamp(arc+u*.008));
 const ink='#103a59',body='#357497',light='#69b3d1',cream='#dcf8ed';
 g.globalAlpha=alpha*visible*(.34+.13*Math.cos(phase*2));
 const shade='#092c53';
 r(-6,-5,14,10,shade);r(-10,-4,21,8,shade);r(-13,-3,26,6,shade);
 r(-16,-1,34,2,shade);r(-19,-3,4,2,shade);r(-19,1,4,2,shade);
 r(1,4,2,4,shade);r(-1,6,2,3,shade);r(0,-8,2,4,shade);r(-2,-9,4,1,shade);
 if(!rise){g.globalAlpha=alpha;return;}
 g.globalAlpha=alpha*visible*clamp(rise/8);
 const tail=bend(-15),head=bend(13);
 r(-17,tail-1,4,3,ink);r(-19,tail-3,4,3,ink);r(-20,tail-4,3,1,ink);
 r(-19,tail+1,4,3,ink);r(-20,tail+4,3,1,ink);
 r(-18,tail-3,3,1,light);r(-18,tail+1,3,1,body);
 const fin=bend(-2);
 r(-3,fin-9,3,8,ink);r(-5,fin-10,4,2,ink);r(-1,fin-7,3,5,ink);
 r(-3,fin-8,2,5,body);r(-1,fin-6,2,3,body);
 // Narrow strips bend with the pitch. A continuous pale belly sweeps
 // up from a narrow tail to the rounded forehead and long beak.
 for(let u=-15;u<=14;u++){
  const v=bend(u),width=u<1?Math.round(1+4*(u+15)/16):Math.round(5*Math.sqrt(1-((u-1)/15)**2));
  const lift=u>=3&&u<=10?1:0;
  r(u,v-width-lift,1,2*width+1+lift,ink);
  r(u,v-width-lift+1,1,width+lift,body);
  if(width>2)r(u,v-width-lift+1,1,1,light);
  if(width>1)r(u,v+1,1,width-1,cream);
 }
 r(13,head-1,6,3,ink);r(15,head-1,4,1,light);r(19,head,1,1,ink);
 r(10,bend(10)-2,2,2,'#0a2239');r(10,bend(10)-2,1,1,'#fffbda');
 r(0,2-rise,5,3,ink);r(-2,4-rise,5,3,ink);r(-4,6-rise,4,2,ink);
 r(0,2-rise,4,2,body);r(-1,4-rise,3,1,body);
 const splash=1-rise/25;
 g.globalAlpha=alpha*visible*splash;
 r(-22,1,14,1,cream);r(3,2,16,1,cream);r(10,4,6,1,light);
 for(let i=0;i<8;i++){
  const wet=(arc<.5?-1:1)*(5+i*3);
  r(wet,-Math.round((1-splash)*(i%3+2)*3)+i%2,2,2,cream);
 }
 g.globalAlpha=alpha;
}
// One small school follows a submerged loop inside a wide water rectangle.
// On the turns the fish dive, then reappear heading the other way. Paths are
// world anchored and stay inside the chunk and its shared water clip.
export function paintMinnows(g,c,now,light,width,height){
 const seed=hash(c.cx+16,c.cy+12);
 let best=-1;
 for(let i=0;i<c.runs.length;i+=4){
  const r=c.runs;
  if(r[i+2]>=128&&r[i+3]>=64&&(best<0||r[i+2]*r[i+3]>r[best+2]*r[best+3]))best=i;
 }
 if(best<0)return;
 const w=c.runs[best+2],h=c.runs[best+3],left=c.x+c.runs[best],top=c.y+c.runs[best+1];
 if(left>width||top>height||left+w<0||top+h<0)return;
 if(w>=160&&h>=96&&seed%3!==0)silverPair(g,left,top,w,h,seed,now,g.globalAlpha??1);
 if(seed%5===0)return turtle(g,left,top,w,h,seed,now,g.globalAlpha??1);
 if(w>=192&&h>=128&&seed%5===2)return dolphin(g,left,top,w,h,seed,now,g.globalAlpha??1);
 const phase=now*(.00019+seed%9*.000013)+seed%711;
 const speed=Math.cos(phase),dir=speed>0?1:-1;
 const x=c.x+c.runs[best]+w/2+Math.sin(phase)*(w/2-46);
 const y=c.y+c.runs[best+1]+h/2+speed*(h/2-27)*.8+Math.sin(phase*4)*4;
 if(x< -46||x>width+46||y< -21||y>height+21||Math.abs(speed)<.25)return;
 const before=g.globalAlpha??1,alpha=before*clamp((Math.abs(speed)-.25)*2);
 const n=3+((seed>>>13)%3);
 for(let i=0;i<n;i++){
  const wiggle=now*.009+i*3.8,tail=Math.round(Math.sin(wiggle)*2);
  const u=Math.round(x+dir*(20-i*11+Math.cos(phase*6+i)*2));
  const v=Math.round(y+(i===0?0:i%2?-6-i:6+i)+Math.sin(phase*8+i)*3);
  g.globalAlpha=alpha*(.57-i*.036);
  g.fillStyle='#072f52';
  g.fillRect(u-5,v-1,10,3);g.fillRect(u-3,v-2,6,5);
  g.fillRect(u-dir*6-1,v+Math.trunc(tail/2),3,1);
  g.fillRect(u-(dir>0?9:-7),v+tail-1,2,3);
  g.fillRect(u-dir*9,v+tail-2,1,5);
  g.fillStyle=light.night>.6?'#88efdb':'#9ee8d6';
  g.fillRect(u-2,v-2,4,1);g.fillRect(u+dir*3,v-1,1,1);
 }
 g.globalAlpha=before;
}
