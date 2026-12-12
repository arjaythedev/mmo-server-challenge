// Small, household-scale life in Ternhaven. Every route and fixture is
// validated once against the actual map, then indexed in existing chunks.
// Animals are visual-only: no simulation, interaction, loot or net traffic.
import {windAt} from './ambient-art.js';
const TILE=32,SPAN=256,DAY=720000,TAU=Math.PI*2;
const key=(x,y)=>y*400+x;
const mod=(a,b)=>((a%b)+b)%b;
const hash=(x,y)=>(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;
const sizes={chicken:[7,10],cat:[12,9],dog:[17,12]};
const center=([x,y,u=16,v=16])=>({x:x*TILE+u,y:y*TILE+v});
// The flocks stay in grassy backyards and avoid the planted fields. Cats
// patrol behind cottages and beside sheds; dogs use quiet grassy lanes.
const flocks=[
 [[339,319],[340,319],[341,319]],
 [[347,328],[348,328],[349,328]],
 [[340,344],[341,344],[342,344]]
];
const pets=[
 ['cat',[[342,303,10,21],[343,303,20,18],[344,303,16,18]],0],
 ['cat',[[372,311,16,22],[373,311,14,15],[374,311,19,20]],1],
 ['cat',[[378,293,12,20],[379,293,19,20]],2],
 ['cat',[[383,302,12,19],[384,302,19,17],[385,302,19,20]],0],
 ['cat',[[345,344,11,22],[346,344,14,20],[347,344,17,18]],1],
 ['dog',[[374,304,9,20],[375,304,12,20],[376,304,19,20]],0],
 ['dog',[[354,329,12,20],[354,330,13,21],[354,331,14,20]],1],
 ['dog',[[383,318,15,22],[383,319,17,20],[383,320,19,20]],2]
];
function compile(points,kind,seed){
 const speed=kind==='chicken'?8:kind==='cat'?12:18;
 const route=points.map(center),segments=[];let length=0;
 const push=(a,b,ms,state,dir)=>{
  if(ms<=0)return;
  segments.push({start:length,end:length+ms,a,b,state,dir});length+=ms;
 };
 let dir=1;
 const wait=(i,ms)=>push(route[i],route[i],ms,kind==='chicken'?'peck':kind==='cat'?'sit':'sniff',dir);
 wait(0,1700+seed%2000);
 for(let i=1;i<route.length;i++){
  const a=route[i-1],b=route[i];if(a.x!==b.x)dir=b.x>a.x?1:-1;
  push(a,b,Math.hypot(b.x-a.x,b.y-a.y)*1000/speed,'walk',dir);
  wait(i,1000+(seed+i*719)%2500);
 }
 for(let i=route.length-1;i>0;i--){
  const a=route[i],b=route[i-1];if(a.x!==b.x)dir=b.x>a.x?1:-1;
  push(a,b,Math.hypot(b.x-a.x,b.y-a.y)*1000/speed,'walk',dir);
 }
 const dawn=DAY*(.22+(seed%29)/1000),dusk=DAY*(.78+(seed%23)/1000);
 return {segments,length,dawn,dusk,cycles:Math.max(1,Math.floor((dusk-dawn)/length)),home:route[0]};
}
export function createDomesticPlan(town,rural,mask,beach,ridge,pier){
 const all=[],bins=new Map(),props=new Set(town.props.map(([x,y])=>key(x,y))),roads=new Set(town.roads.map(([x,y])=>key(x,y)));
 const safe=(x,y,kind)=>x>=0&&x<400&&y>=0&&y<400&&mask(x,y)===1&&!props.has(key(x,y))&&!rural.plotAt(x,y)&&!pier(x,y)&&!beach(x,y)&&!ridge(x,y)&&(kind==='dog'||!roads.has(key(x,y)));
 function index(a,l,t,r,b){
  a.id=all.length;all.push(a);
  for(let cy=Math.max(0,Math.floor(t/SPAN));cy<=Math.min(49,Math.floor(b/SPAN));cy++)
   for(let cx=Math.max(0,Math.floor(l/SPAN));cx<=Math.min(49,Math.floor(r/SPAN));cx++){
    const k=cy*64+cx,list=bins.get(k)||[];list.push(a);bins.set(k,list);
   }
 }
 function animal(kind,points,variant,seed){
  if(points.length<2||points.some(([x,y,u=16,v=16])=>!safe(x,y,kind)||u<8||u>24||v<8||v>24))return;
  if(points.some(([x,y],i)=>i&&Math.abs(x-points[i-1][0])+Math.abs(y-points[i-1][1])>1))return;
  const a={kind,points,variant,seed,...compile(points,kind,seed)},p=points.map(center),[w,h]=sizes[kind];
  index(a,Math.min(...p.map(p=>p.x))-w,Math.min(...p.map(p=>p.y))-h,Math.max(...p.map(p=>p.x))+w,Math.max(...p.map(p=>p.y))+3);
 }
 for(let i=0;i<flocks.length;i++){
  const group=flocks[i];
  for(let j=0;j<3;j++){
   const c=group[j],d=group[j===2?1:j+1],u=j===0?9:j===1?16:23,v=11+j*5;
   animal('chicken',[[...c,u,v],[...c,24-u+8,Math.min(24,v+3)],[...d,u,24-v+8]],(i+j)%3,hash(c[0]+j,c[1]));
  }
 }
 for(const [kind,points,variant] of pets)animal(kind,points,variant,hash(points[0][0],points[0][1]));
 for(const y of rural.yards){
  if(y.style!=='wash'&&y.style!=='fish')continue;
  // The posts are at the back of the actual work yard, not in a lane.
  if(mask(y.x,y.y)!==1||roads.has(key(y.x,y.y))||props.has(key(y.x,y.y))||pier(y.x,y.y))continue;
  const a={kind:y.style==='wash'?'laundry':'netrack',x:y.x*TILE+16,y:y.y*TILE+8,cx:y.x,cy:y.y,owner:y.owner,seed:y.seed,variant:y.seed%3};
  index(a,a.x-15,a.y-22,a.x+16,a.y+3);
 }
 return {all,bins};
}
// A daily schedule completes whole out-and-back loops; every animal is at
// its own home before sunset. No teleport on a day/night boundary.
export function domesticPose(a,clock){
 const day=mod(clock,DAY);
 if(day<a.dawn||day>=a.dusk)return {...a.home,dir:a.segments[0].dir,state:'sleep',frame:0,age:day};
 const elapsed=(day-a.dawn)/(a.dusk-a.dawn)*a.cycles*a.length,phase=mod(elapsed,a.length);
 const q=a.segments.find(q=>phase<q.end)??a.segments.at(-1),age=phase-q.start,t=age/(q.end-q.start);
 return {x:q.a.x+(q.b.x-q.a.x)*t,y:q.a.y+(q.b.y-q.a.y)*t,dir:q.dir,state:q.state,frame:Math.floor(age/(a.kind==='dog'?120:180))%4,age};
}
export function domesticItems(plan,cx,cy,seen,ox,oy,w,h,clock){
 const out=[];
 for(const a of plan.bins.get(cy*64+cx)||[]){
  if(seen.has(a.id))continue;
  const animal=Object.hasOwn(sizes,a.kind),p=animal?domesticPose(a,clock):a,[rx,ry]=animal?sizes[a.kind]:[15,22],x=Math.round(p.x+ox),y=Math.round(p.y+oy);
  if(x+rx<0||x-rx>w||y+3<0||y-ry>h)continue;
  seen.add(a.id);out.push({a,p,x,y,animal});
 }
 return out;
}
const chickenColors=[['#e5d9b9','#ad9271','#f6e9cc'],['#a7794e','#73553f','#d2a16d'],['#687575','#465758','#aab6aa']];
const catColors=[['#c8945e','#8d634b','#e6bd87'],['#6e7776','#46575b','#b7c2b7'],['#e1d4b5','#958879','#f3e8d0']];
const dogColors=[['#b18a5d','#785840','#d9bd8f'],['#ddd0b0','#80674e','#f2e7cb'],['#6e6255','#514940','#a79b87']];
export function paintDomesticAnimal(g,a,p,x,y){
 const f=p.frame,dir=p.dir,walk=p.state==='walk',sleep=p.state==='sleep';
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+(dir<0?-u-w:u),y+v,w,h);};
 const leg=(u,v,c)=>r(u,v,1,-v,c);
 if(a.kind==='chicken'){
  const [base,dark,hi]=chickenColors[a.variant],peck=p.state==='peck'&&(f===1||f===2),neck=sleep?-5:peck?-4:-8;
  if(!sleep){leg(-2,walk&&f%2?-1:-3,'#aa8050');leg(2,walk&&f%2?-3:-2,'#aa8050');}
  r(-6,-6,3,3,dark);r(-7,-7,2,3,base);r(-4,-7,7,5,dark);r(-3,-7,6,4,base);r(-2,-6,4,2,hi);
  r(2,neck,3,4,base);r(3,neck,2,1,hi);r(4,neck+1,1,1,'#574539');
  if(!sleep){r(3,neck-1,2,1,'#b7654b');r(5,neck+2,2,1,'#d5ae60');}
  else{r(2,-6,2,1,dark);r(1,-3,4,2,base);}
 }else if(a.kind==='cat'){
  const [base,dark,hi]=catColors[a.variant];
  if(sleep||p.state==='sit'){
   r(-5,-4,9,4,dark);r(-4,-5,7,4,base);r(1,sleep?-6:-8,5,5,base);r(1,sleep?-6:-9,1,2,dark);r(5,sleep?-6:-9,1,2,dark);
   r(-7,-2,4,1,hi);r(-8,-4+(f%2),1,3,dark);r(4,sleep?-4:-6,1,1,'#52604b');
   if(!sleep)r(6,-5,1,1,hi);
  }else{
   r(-6,-6,11,4,dark);r(-5,-6,9,3,base);r(-3,-6,5,1,hi);r(4,-8,5,5,base);
   r(4,-9,1,2,dark);r(8,-9,1,2,dark);r(7,-6,1,1,'#60794e');
   leg(-5+(walk?f%2:0),-3,dark);leg(-2+(walk?(f+1)%2:0),-2,base);leg(3+(walk?(f+1)%2:0),-3,dark);leg(5,-2,base);
   r(-9,-7+(f%2),4,1,dark);r(-10,-9+(f%2),2,3,base);
  }
 }else{
  const [base,dark,hi]=dogColors[a.variant],sniff=p.state==='sniff'&&f%2,head=sleep?-5:sniff?-5:-10;
  if(!sleep){leg(-7+(walk?f%2:0),-4,dark);leg(-3,-3,base);leg(3+(walk?(f+1)%2:0),-4,dark);leg(6,-3,base);}
  r(-9,-8+(sleep?3:0),14,sleep?5:6,dark);r(-8,-8+(sleep?3:0),12,sleep?4:5,base);
  r(-7,-7+(sleep?3:0),5,3,hi);r(4,head,7,6,base);r(4,head-1,2,5,dark);r(8,head+2,5,3,hi);r(12,head+2,2,2,'#4d4942');r(8,head+1,1,1,'#55473a');
  if(!sleep){r(3,head+4,2,3,'#6a9188');r(-12,-9+f%3,4,2,dark);r(-13,-11+f%3,2,3,base);}
 }
}
// Laundry and netting have fixed poles and a deforming free lower edge.
// The rack remains small enough to be a domestic yard detail.
export function paintDomesticFixture(g,a,x,y,now,light){
 const wind=windAt(now,a.x,a.y,light.weather?.wind??0),t=now*.005+a.seed%17;
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+u,y+v,w,h);};
 const sag=u=>Math.round(2*Math.sin(Math.PI*(u+12)/24));
 for(const u of [-13,12]){r(u,-17,2,18,'#72563e');r(u,-16,1,16,'#bd9b69');r(u-1,0,4,1,'#88744f');}
 for(let u=-12;u<=12;u++)r(u,-16+sag(u),1,1,'#b5a07b');
 if(a.kind==='laundry'){
  const colors=[['#e6dac0','#bcb59e'],['#96b5ab','#728d8b'],['#c38d78','#9d6c5d']]; 
  for(let i=0;i<3;i++){
   const u=-10+i*8,[base,shade]=colors[(a.variant+i)%3],top=-15+sag(u),h=i===1?7:10;
   r(u,top-1,1,2,'#8f6d4b');r(u+5,top-1,1,2,'#8f6d4b');
   for(let v=0;v<h;v++){
    const bend=Math.round(v/(h-1)*Math.sin(t-i*.9-v*.38)*(1+wind*2));
    r(u+bend,top+v,6,1,v===h-1?shade:base);
    if(v>1)r(u+bend+4,top+v,1,1,shade);
   }
  }
 }else{
  // Loose diamond mesh and cork weights, clearly distinguishable from
  // cloth. The top rope is attached to both posts and cannot drift.
  for(let v=0;v<11;v++){
   const bend=Math.round(v/10*Math.sin(t-v*.35)*wind*2);
   for(let u=-10;u<=10;u++)if(mod(u+v,4)===0||mod(u-v,4)===0)r(u+bend,-15+sag(u)+v,1,1,(u+v)%2?'#c1ac82':'#947b54');
   if(v===10)for(let u=-10;u<=10;u+=5)r(u+bend,-15+sag(u)+v,2,2,'#af7652');
  }
 }
}
