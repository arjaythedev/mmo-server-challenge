import {civicFrame} from './civic-art.js';
import {houseFrame} from './settlement-art.js';
// World-anchored, stateless environmental motion. No particle objects,
// timers, new canvases, per-frame terrain scans, or gameplay state.
const mod=(a,b)=>((a%b)+b)%b,TAU=Math.PI*2;
const hash=(x,y)=>(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;
export function windAt(now,x,y,weatherWind=0){
 // Neighboring objects share slowly moving gusts, not unrelated animations.
 const t=now/1000,w=x*.009+y*.005;
 return Math.min(1,.48+.28*Math.sin(t*.83-w)+.17*Math.sin(t*2.1-w*1.7)+weatherWind*.28);
}
export function windFrame(now,x,y,seed,weatherWind=0){
 const f=windAt(now,x,y,weatherWind)+.12*Math.sin(now*.003+seed%13);
 return f<.30?0:f<.67?1:2;
}
// Add anchors once, then store references in every chunk intersecting their
// conservative visual envelope. Only existing visible terrain chunks query it.
export function createAmbientPlan(town,islands,mask,cottageLook,isNamedHome,vegetation,wildlife,domestic){
 const all=[],bins=new Map(),add=(kind,cx,cy,u,v,theme=0)=>{
  const seed=hash(cx,cy),x=cx*32+u,y=cy*32+v,id=all.length;
  const a={kind,x,y,cx,cy,theme,seed,id};all.push(a);
  for(let j=Math.max(0,Math.floor((y-42)/256));j<=Math.min(49,Math.floor((y+22)/256));j++)
   for(let i=Math.max(0,Math.floor((x-26)/256));i<=Math.min(49,Math.floor((x+46)/256));i++){
    const k=j*64+i,list=bins.get(k)||[];list.push(a);bins.set(k,list);
   }
 };
 for(const [x,y,k,v] of town.props){
  if(k==='home'&&v===1)add('smoke',x,y,37,-46);
  if(k==='cottage'&&cottageLook(x,y,hash(x,y),v).variant===0){
   const {w,h,foot}=houseFrame(x,y,false,vegetation?.buildings);
   add('smoke',x,y,16+Math.round(8*w/28),29-foot+Math.round(h/10));
  }
  if(k==='bed')add('insect',x,y,16,8);
 }
 function buoy(x,y,theme){if(x>=0&&y>=0&&x<400&&y<400&&mask(x,y)===2)add('buoy',x,y,16,16,theme);}
 // Paired channel marks flank the outer quays, not the ferry approach/slips.
 for(const d of town.docks){for(const x of [d.end-1,d.end+4]){buoy(x,d.row-2,0);buoy(x,d.row+2,1);}}
 for(const i of islands){
  for(const [dx,dy,job] of i.plots){
   const x=i.cx+dx,y=i.cy+dy;
   if(job===1&&!isNamedHome(x,y)){
    const {w,h,foot}=civicFrame(x,y)??houseFrame(x,y,true,vegetation?.buildings);
    add('smoke',x,y,16+Math.round(9*w/32),27-foot+Math.round(5*h/48),i.theme);
   }
  }
  for(const [dx,dy,k] of i.features){
   const x=i.cx+dx,y=i.cy+dy;
   if(k==='forge')add('smoke',x,y,23,-8,i.theme);
   if(k==='incense')add('incense',x,y,18,-5,i.theme);
   if(k==='pond'&&hash(x,y)%3===0)add('pond',x,y,16,16,i.theme);
  }
  for(const dx of [3,7]){buoy(i.cx+i.edge+dx,i.cy-2,0);buoy(i.cx+i.edge+dx,i.cy+2,1);}
 }
 // Share already-validated clearings. Each cluster is anchored away from
 // the centre of the path so that the butterfly can cross it on a breeze.
 for(const a of wildlife?.all||[]){
  if(a.seed%5>=3)continue;
  const [x,y]=a.route.at(-1);
  add('insect',x,y,16,13,(a.seed>>>17)%3);
 }
 for(const a of domestic?.all||[]){
  if(!a.points||a.seed%3!==0||a.variant===3)continue;
  const [x,y]=a.points.at(-1);
  add('insect',x,y,16,15,(a.seed>>>19)%3);
 }
 // Night roosts sit in the actual canopies. The foot remains the sort key.
 for(const tree of vegetation?.all||[]){
  if(tree.kind==='palm'||tree.seed%39!==1)continue;
  add('owl',tree.cellX,tree.cellY,tree.rootX,tree.rootY+1,tree.variant);
 }
 return {all,bins};
}
export function ambientVisible(a,ox,oy,w,h){
 const x=a.x+ox,y=a.y+oy;
 return x+46>=0&&x-26<=w&&y+22>=0&&y-42<=h;
}
// Smoke and incense: analytic lifetimes, no mutable particle pool.
export function paintAmbient(g,a,ox,oy,now,light){
 const x=a.x+ox,y=a.y+oy,seed=a.seed,kind=a.kind,wind=windAt(now,a.x,a.y,light.weather?.wind??0);
 const prev=g.globalAlpha??1;
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(Math.round(x+u),Math.round(y+v),w,h);};
 try{
  if(kind==='smoke'||kind==='incense'){
   const thin=kind==='incense',period=thin?3100:3900;
   for(let i=0;i<(thin?3:4);i++){
    const t=mod(now+seed%period+i*period/(thin?3:4),period)/period;
    const u=t*(5+wind*18)+Math.sin(t*9+seed%11)*t*2,v=-t*(thin?25:34),s=thin?1+Math.floor(t*2):2+Math.floor(t*4);
    g.globalAlpha=prev*Math.min(1,t*9)*(1-t)*(thin?.46:.64);
    r(u-s/2,v,s+2,s,thin?'#b9cdc5':'#9daaa1');r(u-s/2+1,v-1,s,s+1,'#d9ded0');
   }
  }else if(kind==='buoy'){
   const bob=Math.round(2*Math.sin(now*.002+seed%17)),sway=Math.round(wind*2*Math.sin(now*.0017+seed%9)),u=sway;
   g.globalAlpha=prev*.65;
   r(u-7,4,15,1,'#88d3cc');r(u-4,6,9,1,'#bcead6');
   g.globalAlpha=prev;
   const col=a.theme?'#139e7d':'#e64c2f',hi=a.theme?'#8bf7bd':'#ffa15d',ink='#204152';
   const flash=light.night>.4&&mod(now+seed%2000,2000)<430;
   r(u-4,bob,9,4,ink);r(u-3,bob-5,7,8,ink);r(u-2,bob-4,5,6,col);
   r(u-3,bob,7,2,col);r(u-2,bob-2,5,2,'#fff2bd');r(u-2,bob-4,1,2,hi);
   r(u-1,bob-10,3,5,ink);r(u,bob-8,1,3,'#edb261');
   r(u-2,bob-13,5,5,ink);r(u-1,bob-12,3,3,flash?'#fffacc':hi);
   if(flash){
    g.globalAlpha=prev*light.night*.28;
    r(u-4,bob-15,9,9,'#ffcf64');r(u-7,bob-11,15,1,'#fff79c');
   }
  }else if(kind==='pond'){
   const t=mod(now+seed%3700,3700)/3700;
   if(t>.65)return;
   const radius=2+Math.floor(t*13),fade=(1-t/.65)*.64;
   g.globalAlpha=prev*fade;
   r(-radius,-2,radius*2+1,1,'#b0c9aa');r(-radius,0,2,2,'#b0c9aa');r(radius-1,0,2,2,'#b0c9aa');r(-radius+2,3,Math.max(1,radius*2-3),1,'#b0c9aa');
  }else if(kind==='owl'){
   if(light.night<.25)return;
   const u=seed%2?6:-6,v=-22+Math.round(Math.sin(now*.002+seed%31)*.75);
   const blink=mod(now+seed%4800,4800)<220,look=Math.round(Math.sin(now*.001+seed%19));
   g.globalAlpha=prev*Math.min(1,(light.night-.25)*3);
   r(u-6,-21,13,2,'#422e32');
   r(u-4,v-6,9,7,'#392941');r(u-3,v-5,7,6,'#9f5f3e');r(u-2,v-5,5,5,'#edb97a');
   r(u-5,v-10,11,8,'#472c34');r(u-4,v-9,9,6,'#b46b43');
   for(const side of [-1,1]){
    const a=u+side*3;
    r(a-1,v-12,3,4,'#472c34');r(a-1,v-8,3,4,'#ffe499');
    r(a+look,v-7,1,blink?1:2,'#362536');
    r(a-1,v,2,1,'#f4a444');
   }
   r(u,v-5,1,2,'#ffbd50');
  }else if(kind==='insect'){
   const t=now*.001+seed%77;
   if(light.night>.45){
    for(let i=0;i<3;i++){
     const phase=t+i*2.08,glow=.10+.9*Math.max(0,Math.sin(phase*2.2));
     const u=Math.sin(phase*.83+i)*16+Math.sin(phase*1.8)*4,v=-5+Math.cos(phase*1.3)*13;
     g.globalAlpha=prev*glow*.17;r(u-3,v-3,7,7,'#ccfa7f');
     g.globalAlpha=prev*glow*.41;r(u-1,v-1,4,4,'#fff171');
     g.globalAlpha=prev*glow;r(u,v,2,2,'#fffda2');
    }
   }else{
    const flap=Math.floor(now/100+seed%7)%4,wing=[3,2,1,2][flap];
    const u=Math.round(Math.sin(t*.83)*13+Math.sin(t*1.8)*4),v=Math.round(-7+Math.cos(t*1.3)*7);
    const color=['#ff9638','#76d5ef','#ffa2b6'][a.theme%3];
    r(u,v,1,4,'#553642');
    for(const d of [-1,1]){
     const xx=d<0?u-wing:u+1;
     r(xx,v-1,wing,4,'#563644');r(xx,v,wing,2,color);
     r(xx,v+3,wing,1,color);r(u+d*wing,v,1,1,'#fff5ae');
    }
   }
  }
 }finally{g.globalAlpha=prev;}
}
// Cloth deforms around its attached edge; each pixel strip changes the
// free-edge silhouette rather than sliding a rigid flag over the pole.
export function paintFlag(g,x,y,now,seed,wind,color,trim,vertical=false){
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(Math.round(x+u),Math.round(y+v),w,h);};
 if(vertical){
  for(let row=0;row<25;row++){
   const bend=Math.round((row/24)*(Math.sin(now*.006-row*.37+seed%11)*2+wind*2));
   const width=row<20?12:Math.max(1,12-(row-19)*2);
   const left=bend+Math.floor((12-width)/2);
   r(left,row,width,1,color);
   if(row<19)r(left+1,row,1,1,trim);
   if(row>=5&&row<13)r(left+5,row,row===5||row===12?5:2,1,trim);
  }
 }else{
  for(let col=0;col<10;col++){
   const bend=Math.round(col/9*(Math.sin(now*.007-col*.6+seed%13)*1.5+wind));
   r(col,bend,1,5,color);r(col,bend+2,1,1,trim);
  }
 }
}
// Three integer-aligned crop bands, anchored at the trunk. No extra atlas
// entries. The crown bends more than the middle, while the root never moves.
export function drawWindTree(ctx,atlas,s,x,y,w,h,wind){
 const bend=Math.round((wind-.38)*4),cut1=Math.round(h*16/48),cut2=Math.round(h*32/48);
 ctx.drawImage(atlas,s.x,s.y,s.w,16,x+bend,y,w,cut1);
 ctx.drawImage(atlas,s.x,s.y+16,s.w,16,x+Math.trunc(bend/2),y+cut1,w,cut2-cut1);
 ctx.drawImage(atlas,s.x,s.y+32,s.w,16,x,y+cut2,w,h-cut2);
}
