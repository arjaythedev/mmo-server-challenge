// Household animals across all five islands. Every route and fixture is
// validated once against the actual map, then indexed in existing chunks.
// Pet responses are local. They never change collision, loot or network state.
import {petName} from './pet-stories.js';
import {windAt} from './ambient-art.js';
import {CENTRAL_ISLANDS,centralCell,centralBeach} from './central-islands.js';
const TILE=32,SPAN=256,DAY=720000,TAU=Math.PI*2;
const key=(x,y)=>y*400+x;
const mod=(a,b)=>((a%b)+b)%b;
const hash=(x,y)=>(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;
const sizes={chicken:[9,13],cat:[13,13],dog:[17,13]};
const center=([x,y,u=16,v=16])=>({x:x*TILE+u,y:y*TILE+v});
// The flocks stay in grassy backyards and avoid the planted fields. Cats
// patrol behind cottages and beside sheds; dogs use quiet grassy lanes.
const flocks=[
 [[339,319],[340,319],[341,319]],
 [[347,328],[348,328],[349,328]],
 [[340,344],[341,344],[342,344]]
];
const pets=[
 // Old Tern’s companions keep short walks around the sign and the well.
 ['cat',[[375,309,15,21],[376,309,10,18]],0,'Pippin'],
 ['dog',[[379,308,18,20],[379,309,16,20]],1,'Biscuit'],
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
export function createDomesticPlan(town,rural,mask,beach,ridge,pier,vegetation){
 const all=[],bins=new Map(),props=new Set(town.props.map(([x,y])=>key(x,y))),roads=new Set(town.roads.map(([x,y])=>key(x,y)));
 const occupied=new Set(),spaced=new Set();
 const reserved=new Set(town.actors.flatMap(a=>a.path.map(([x,y])=>key(x,y))));
 for(const [x,y] of town.spawns)reserved.add(key(x,y));
 const safe=(x,y,kind)=>{
  if(x<0||x>=400||y<0||y>=400||reserved.has(key(x,y))||vegetation?.at(x,y).length||vegetation?.buildingAt?.(x,y))return false;
  const c=centralCell(x,y);
  if(c)return c.kind==='land'&&mask(x,y)===8&&!centralBeach(x,y)&&!c.plaza;
  return mask(x,y)===1&&!props.has(key(x,y))&&!rural.plotAt(x,y)&&!pier(x,y)&&!beach(x,y)&&!ridge(x,y)&&(kind==='dog'||!roads.has(key(x,y)));
 };
 function index(a,l,t,r,b){
  a.id=all.length;all.push(a);
  for(let cy=Math.max(0,Math.floor(t/SPAN));cy<=Math.min(49,Math.floor(b/SPAN));cy++)
   for(let cx=Math.max(0,Math.floor(l/SPAN));cx<=Math.min(49,Math.floor(r/SPAN));cx++){
    const k=cy*64+cx,list=bins.get(k)||[];list.push(a);bins.set(k,list);
   }
 }
 const named={cat:0,dog:0};
 function animal(kind,points,variant,seed,name){
  if(points.length<2||points.some(([x,y,u=16,v=16])=>!safe(x,y,kind)||u<8||u>24||v<8||v>24))return;
  if(points.some(([x,y],i)=>i&&Math.abs(x-points[i-1][0])+Math.abs(y-points[i-1][1])>1))return;
  const [x,y]=points[0];
  for(const [u,v] of points)occupied.add(key(u,v));
  for(let i=-5;i<=5;i++)for(let j=-5;j<=5;j++)if(i*i+j*j<24)spaced.add(key(x+i,y+j));
  const island=centralCell(x,y)?.island.id??0;
  if(!name&&kind in named)name=petName(kind,named[kind]++);
  const a={kind,points,island,variant,seed,name,...compile(points,kind,seed)},p=points.map(center),[w,h]=sizes[kind];
  index(a,Math.min(...p.map(p=>p.x))-w,Math.min(...p.map(p=>p.y))-h,Math.max(...p.map(p=>p.x))+w,Math.max(...p.map(p=>p.y))+3);
 }
 for(let i=0;i<flocks.length;i++){
  const group=flocks[i];
  for(let j=0;j<3;j++){
   const c=group[j],d=group[j===2?1:j+1],u=j===0?9:j===1?16:23,v=11+j*5;
   animal('chicken',[[...c,u,v],[...c,24-u+8,Math.min(24,v+3)],[...d,u,24-v+8]],(i+j)%3,hash(c[0]+j,c[1]));
  }
 }
 for(const [kind,points,variant,name] of pets)animal(kind,points,variant,hash(points[0][0],points[0][1]),name);
 // Populate the green spaces around existing cottages and market lanes,
 // including the residential blocks on the four school islands.
 const homes=new Set();
 for(const [x,y,kind] of town.props)if(kind==='home'||kind==='cottage'||kind==='stall')homes.add(key(x,y));
 for(const [x,y] of town.spawns)homes.add(key(x,y));
 for(const dock of town.docks)homes.add(key(dock.start,dock.row));
 for(const k of vegetation?.buildings?.keys()||[])homes.add(k);
 for(const island of CENTRAL_ISLANDS){
  for(const [u,v] of island.plots)homes.add(key(island.cx+u,island.cy+v));
  homes.add(key(island.cx+island.edge-1,island.cy));
 }
 const lots=new Map();
 for(const k of homes){
  const cx=k%400,cy=Math.floor(k/400);
  for(let j=-4;j<=4;j++)for(let i=-4;i<=4;i++){
   if(i*i+j*j>17)continue;
   const x=cx+i,y=cy+j;
   if(!lots.has(key(x,y)))lots.set(key(x,y),{x,y,seed:hash(x+92,y+17)});
  }
 }
 const directions=[[1,0],[0,1],[-1,0],[0,-1]];
 for(const {x,y,seed} of [...lots.values()].sort((a,b)=>a.seed-b.seed)){
  if(roads.has(key(x,y))||rural.marketAt(x,y)||vegetation?.walkAt?.(x,y)||spaced.has(key(x,y))||occupied.has(key(x,y)))continue;
  if(vegetation?.at(x,y+1).length||vegetation?.buildingAt?.(x,y+1))continue;
  const pick=(seed>>>12)%10,kind=pick<4?'cat':pick<8?'dog':'chicken';
  if(!safe(x,y,kind))continue;
  const route=[[x,y,11+seed%10,15+(seed>>>20)%7]];
  for(let i=0;i<(kind==='chicken'?1:2);i++){
   const [u,v]=route.at(-1);
   const next=directions.map(([a,b])=>[u+a,v+b]).filter(([a,b])=>
    safe(a,b,kind)&&!occupied.has(key(a,b))&&!route.some(([X,Y])=>X===a&&Y===b));
   if(!next.length)break;
   route.push([...next[(seed>>>(i*5))%next.length],12+(seed>>>10)%8,15+(seed>>>7)%7]);
  }
  if(route.length<2)continue;
  animal(kind,route,(seed>>>22)%3,seed);
  if(kind==='chicken'){
   // A smaller chick pecks close to the hen in the same safe patch.
   const [cx,cy]=route[1];
   animal(kind,[[x,y,22,23],[x,y,11,21],[cx,cy,9,10]],3,seed+4271);
  }
 }
 for(const y of rural.yards){
  if(y.style!=='wash'&&y.style!=='fish')continue;
  // The posts are at the back of the actual work yard, not in a lane.
  if(mask(y.x,y.y)!==1||roads.has(key(y.x,y.y))||props.has(key(y.x,y.y))||pier(y.x,y.y))continue;
  const a={kind:y.style==='wash'?'laundry':'netrack',x:y.x*TILE+16,y:y.y*TILE+8,cx:y.x,cy:y.y,owner:y.owner,seed:y.seed,variant:y.seed%3};
  index(a,a.x-15,a.y-22,a.x+16,a.y+3);
 }
 return {all,bins,occupied};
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
const chickenColors=[['#ffe9b4','#784339','#fffce6'],['#eb8e43','#6a3831','#ffd774'],['#6b7198','#34304e','#b5c4e0']];
const catColors=[['#ed8b38','#673936','#fff0bf'],['#596683','#2a304d','#dfebef'],['#ffe5bd','#874d3c','#fffbe2']];
const dogColors=[['#d68234','#61382b','#ffe7a7'],['#efc579','#754637','#fff9df'],['#6e5361','#3a2a41','#f4c083']];
export function paintDomesticAnimal(g,a,p,x,y){
 const f=p.frame,dir=p.dir,walk=p.state==='walk',sleep=p.state==='sleep',step=walk?f%2:0;
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+(dir<0?-u-w:u),y+v,w,h);};
 const eye=(u,v)=>{
  if(p.state==='happy'){
   r(u-1,v+2,1,1,'#292538');r(u,v+1,2,1,'#292538');r(u+2,v+2,1,1,'#292538');
   r(u-1,v+3,2,1,'#ff8d79');return;
  }
  r(u,v,2,sleep?1:3,'#2a2436');
  if(!sleep)r(u+1,v,1,1,'#fffae7');
 };
 if(a.kind==='chicken'){
  const peck=p.state==='peck'&&(f===1||f===2),head=sleep||peck?-7:-11+step;
  if(a.variant===3){
   // Newly hatched chick stays close to its hen.
   r(-4,-6,8,5,'#a35a26');r(-3,-7,6,6,'#a35a26');r(-3,-6,6,4,'#ffcc41');
   r(-5,-5,3,2,'#ffc43a');r(-2,-5,4,1,'#fff5b1');
   r(1,-5,1,sleep?1:2,'#433038');r(3,-4,2,1,'#eb6526');
   if(!sleep){r(-2-step,-2,1,2,'#ba5126');r(step,-2,1,2,'#ba5126');}
   return;
  }
  const [base,dark,hi]=chickenColors[a.variant];
  if(!sleep){r(-3+step,-3,2,3,'#b05427');r(1-step,-3,2,3,'#db762d');}
  r(-8,-9,3,5,dark);r(-7,-8,4,4,base);r(-6,-8,10,6,dark);
  r(-4,-9,6,8,dark);r(-5,-7,9,4,base);r(-4,-8,6,5,base);
  r(-4,-7,5,3,hi);r(-3,-4,3,1,dark);
  r(1,head,6,6,dark);r(2,head+1,4,5,hi);
  if(!sleep){
   r(2,head-1,4,2,'#dd4231');r(3,head-2,2,2,'#ef6241');
   r(6,head+3,3,1,'#eb802c');r(6,head+4,2,1,'#ad4829');
   r(5,head+5,1,2,'#dd4231');
  }
  r(4,head+2,1,sleep?1:2,'#352f39');
 }else if(a.kind==='cat'){
  const [fur,ink,cream]=catColors[a.variant];
  const sit=!walk,head=sleep?-7:sit?-11:-10+step;
  // Raised tail curls back toward the shoulder when the cat sits.
  if(p.state==='happy'){
   r(-8,-6,4,3,ink);r(-10,-10,3,7,ink);r(-9,-9,1,5,fur);
   r(-10+f%2,-12,5,3,ink);r(-8+f%2,-11,3,2,cream);
  }else if(sit){
   r(-8,-3,9,3,ink);r(-10,-5+f%2,3,4,ink);r(-9,-3,8,2,fur);r(-10,-5+f%2,2,2,cream);
  }else{
   r(-10,-6,6,3,ink);r(-11,-10+f%2,3,6,ink);r(-10,-8+f%2,1,4,fur);r(-11,-11+f%2,3,2,cream);
  }
  r(-6,-7,12,6,ink);r(-5,-8,9,7,ink);r(-5,-7,9,5,fur);
  r(-4,-7,1,3,ink);r(-1,-7,1,2,ink);r(-2,-4,8,2,cream);
  r(-5+step,-3,3,3,ink);r(2-step,-3,3,3,ink);
  r(-4+step,-2,2,2,cream);r(3-step,-2,2,2,cream);
  r(1,head,9,7,ink);r(2,head+1,7,5,fur);
  for(const u of [1,7]){
   r(u,head-2,3,4,ink);r(u+1,head-1,1,2,'#f79075');
  }
  r(4,head+4,6,2,cream);r(8,head+4,2,1,'#bf5a56');
  eye(6,head+1);r(2,head+5,1,1,cream);
 }else{
  const [fur,ink,cream]=dogColors[a.variant];
  const sniff=p.state==='sniff'&&f>=2,head=sleep?-7:sniff?-8:-11+step;
  const body=sleep?-6:-8,tail=sleep?-4:-10+[0,1,3,1][f];
  r(-12,tail+2,6,3,ink);r(-14,tail,4,4,ink);r(-13,tail+1,3,2,cream);
  r(-9,body+1,15,6,ink);r(-7,body,12,6,ink);
  r(-8,body+2,12,4,fur);r(-6,body+1,9,3,fur);r(-4,body+4,9,2,cream);
  r(-7,body+2,4,1,cream);
  if(!sleep){
   for(const u of [-7+step,3-step]){
    r(u,-4,3,4,ink);r(u+1,-3,2,3,cream);
   }
  }
  r(2,body,3,6,'#008e94');r(3,body+4,2,2,'#ffeb68');
  r(4,head,8,7,ink);r(5,head+1,6,5,fur);r(6,head+4,8,4,ink);r(7,head+4,6,3,cream);
  r(10,head+1,1,4,cream);r(3,head-1,4,6,ink);r(4,head,2,4,'#a65b35');
  r(12,head+4,3,2,'#302c39');eye(8,head+1);
  if(!sleep&&!sniff)r(10,head+7,2,2,'#fb7666');
 }
}
// Laundry and netting have fixed poles and a deforming free lower edge.
// The rack remains small enough to be a domestic yard detail.
export function paintDomesticFixture(g,a,x,y,now,light){
 const wind=windAt(now,a.x,a.y,light.weather?.wind??0),t=now*.005+a.seed%17;
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+u,y+v,w,h);};
 const sag=u=>Math.round(2*Math.sin(Math.PI*(u+12)/24));
 for(const u of [-13,12]){r(u,-17,2,18,'#563a30');r(u,-16,1,16,'#c58c4b');r(u-1,0,4,1,'#875937');r(u-1,-16,4,1,'#ffcd77');}
 for(let u=-12;u<=12;u++)r(u,-16+sag(u),1,1,'#6f503e');
 if(a.kind==='laundry'){
  const colors=[['#fff0cb','#cba98a'],['#74c7cc','#4f8599'],['#f48260','#b45243']];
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
  for(let u=-10;u<=10;u+=5){
   r(u,-16+sag(u),3,3,'#a24930');r(u,-16+sag(u),2,1,'#fff2bb');
  }
  for(let v=0;v<11;v++){
   const bend=Math.round(v/10*Math.sin(t-v*.35)*wind*2);
   for(let u=-10;u<=10;u++)if(mod(u+v,4)===0||mod(u-v,4)===0)r(u+bend,-15+sag(u)+v,1,1,v%2?'#547971':'#657265');
   if(v===10)for(let u=-10;u<=10;u+=5)r(u+bend,-15+sag(u)+v,2,2,'#b45831');
  }
 }
}
