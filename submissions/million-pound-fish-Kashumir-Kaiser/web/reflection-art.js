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
    rect(-Math.floor(w/2)+dx,i*2+bob,w,1,i===0?'#344f51':i===4?'#d0c591':a.theme?'#58937e':'#bc6653',.8*(1-i/6));
   }
  }
 }finally{g.globalAlpha=prev;}
 return draws;
}
// Sparse specular highlights use existing water candidates and sun phase.
// Never draw a screen-wide bright overlay on the sea.
export function paintWaterGlint(g,x,y,seed,now,light){
 const sun=light.sun,w=light.weather??{};
 if(!sun||sun.alpha<.025||(light.night??0)>.5)return false;
 const phase=Math.sin(now*.0026+seed%177)*.5+.5;
 if(phase<.53+.20*(w.cloud??0))return false;
 const prev=g.globalAlpha??1,len=3+Math.floor(phase*9),dx=reflectionMotion(now,2,seed%313,light);
 const warm=sun.elevation<.50;
 g.globalAlpha=prev*sun.alpha*(.25+phase*.48)*(1-.65*(w.rain??0));
 g.fillStyle=warm?'#edc693':'#c7e0d2';
 try{g.fillRect(Math.round(x+dx-len/2),Math.round(y),len,1);if(phase>.86)g.fillRect(Math.round(x+dx-2),Math.round(y+2),4,1);}
 finally{g.globalAlpha=prev;}
 return true;
}
