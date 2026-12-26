// Deterministic paths through all five landmasses. The client only checks
// the terrain while creating the plan. Wildlife never changes game state.
import {ISLAND_BOUNDS} from './world-layout.js';
import {centralBounds,centralCell,centralBeach} from './central-islands.js';
const TILE=32,SPAN=256,DAY=720000;
const key=(x,y)=>y*400+x,mod=(a,b)=>(a%b+b)%b;
const hash=(x,y)=>{let h=(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;h=Math.imul(h^(h>>>13),1274126177);return (h^(h>>>16))>>>0;};
const dirs=[[1,0],[-1,0],[0,1],[0,-1]];
const pace={crab:10,sandpiper:17,rabbit:21,squirrel:29,finch:26};
const rest={crab:'burrow',sandpiper:'peck',rabbit:'graze',squirrel:'nibble',finch:'peck'};
export function createWildlifePlan(town,rural,mask,beach,ridge,pier,vegetation,domestic){
 const all=[],bins=new Map(),occupied=new Set(town.props.map(([x,y])=>key(x,y)));
 const roots=new Set(town.forest.map(([x,y])=>key(x,y)));
 const used=new Set(domestic?.occupied),spacing=new Set(),habitats=new Map();
 function index(a){
  a.id=all.length;all.push(a);
  const xs=a.points.map(p=>p.x),ys=a.points.map(p=>p.y);
  for(let cy=Math.max(0,Math.floor((Math.min(...ys)-19)/SPAN));cy<=Math.min(49,Math.floor((Math.max(...ys)+5)/SPAN));cy++)
   for(let cx=Math.max(0,Math.floor((Math.min(...xs)-16)/SPAN));cx<=Math.min(49,Math.floor((Math.max(...xs)+16)/SPAN));cx++){
    const k=cy*64+cx,b=bins.get(k)||[];b.push(a);bins.set(k,b);
   }
 }
 function add({kind,x,y,seed,coast,island}){
  const route=[[x,y]];
  // Only cardinal moves in the same habitat. Never cut a corner through
  // a trunk, private garden, pier or water tile on the way to another cell.
  for(let i=0;i<2+(seed>>>4)%2;i++){
   const [a,b]=route.at(-1),choices=[];
   for(const [u,v] of dirs){
    const X=a+u,Y=b+v,k=key(X,Y),next=habitats.get(k);
    if(next&&next.coast===coast&&!used.has(k)&&!route.some(([p,q])=>p===X&&q===Y))choices.push([X,Y]);
   }
   if(!choices.length)break;
   route.push(choices[(seed>>>i*3)%choices.length]);
  }
  if(route.length<2)return;
  const points=route.map(([a,b],i)=>({x:a*TILE+13+(seed>>>i*3)%7,y:b*TILE+14+(seed>>>(8+i*3))%7}));
  const segments=[];let duration=0,dir=seed%2?1:-1;
  const push=(a,b,ms,state)=>{
   if(Math.abs(a.x-b.x)>8)dir=b.x>a.x?1:-1;
   segments.push({a,b,start:duration,end:duration+ms,state,dir});duration+=ms;
  };
  const loop=[...points,...points.slice(0,-1).reverse()];
  for(let i=0;i<loop.length-1;i++){
   push(loop[i],loop[i],840+(seed+i*751)%2180,rest[kind]);
   push(loop[i],loop[i+1],Math.hypot(loop[i+1].x-loop[i].x,loop[i+1].y-loop[i].y)*1000/pace[kind],'walk');
  }
  const dawn=DAY*(.20+seed%53/1000),dusk=DAY*(kind==='crab'?.86:.78)+seed%18000;
  index({kind,island,route,points,segments,duration,seed,variant:seed%3,dawn,dusk,cycles:Math.max(1,Math.floor((dusk-dawn)/duration)),home:points[0]});
  for(const [a,b] of route)used.add(key(a,b));
  // A small exclusion disc creates irregular spacing between homes. More
  // room on the beach for foraging birds and crabs than in the meadow.
  const radius=coast?4:5;
  for(let j=-radius;j<=radius;j++)for(let i=-radius;i<=radius;i++){
   if(i*i+j*j<radius*radius)spacing.add(key(x+i,y+j));
  }
 }
 for(const [island,b] of [ISLAND_BOUNDS,...centralBounds].entries()){
  const candidates=[];
  for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++){
   const k=key(x,y);
   if(used.has(k)||vegetation?.at(x,y).length||vegetation?.buildingAt?.(x,y))continue;
   if(island){
    const cell=centralCell(x,y);
    if(cell?.kind!=='land'||cell.plaza||mask(x,y)!==8)continue;
   }else if(mask(x,y)!==1||pier(x,y)||ridge(x,y)||occupied.has(k)||roots.has(k)||rural.marketAt(x,y)||rural.groundAt(x,y)||rural.pathAt(x,y)||rural.plotAt(x,y))continue;
   const coast=(island?centralBeach:beach)(x,y)>0;
   const seed=hash(x+178,y+61),nearTrees=vegetation?.near(x,y)>0||dirs.some(([u,v])=>roots.has(key(x+u,y+v)));
   const roll=(seed>>>9)%10;
   const kind=coast?(roll<5?'crab':'sandpiper'):nearTrees&&roll<4?'squirrel':roll<7?'rabbit':'finch';
   const site={x,y,seed,island,coast,kind};
   habitats.set(k,site);
   if(!vegetation?.at(x,y+1).length&&!vegetation?.buildingAt?.(x,y+1))candidates.push(site);
  }
  candidates.sort((a,b)=>a.seed-b.seed);
  for(const site of candidates){
   const k=key(site.x,site.y);
   if(!spacing.has(k)&&!used.has(k))add(site);
  }
 }
 return {all,bins};
}
export function wildPose(a,clock){
 const t=mod(clock,DAY);
 if(t<a.dawn||t>=a.dusk)return {...a.home,state:'sleep',dir:1,frame:0};
 const elapsed=(t-a.dawn)/(a.dusk-a.dawn)*a.cycles*a.duration,phase=mod(elapsed,a.duration);
 const s=a.segments.find(s=>phase<s.end)??a.segments.at(-1),age=phase-s.start,f=age/(s.end-s.start);
 return {x:s.a.x+(s.b.x-s.a.x)*f,y:s.a.y+(s.b.y-s.a.y)*f,state:s.state,dir:s.dir,frame:Math.floor(age/150)%4};
}
export function visibleWildlife(plan,cx,cy,seen,ox,oy,w,h,clock){
 const out=[];
 for(const a of plan.bins.get(cy*64+cx)||[]){
  if(seen.has(a.id))continue;
  const p=wildPose(a,clock),x=Math.round(p.x+ox),y=Math.round(p.y+oy);
  if(p.state==='sleep'||x+16<0||x-16>w||y+5<0||y-19>h)continue;
  seen.add(a.id);out.push({a,p,x,y});
 }
 return out;
}
export function paintWildlife(g,a,p,x,y){
 const f=p.frame,walk=p.state==='walk',dir=p.dir;
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+(dir<0?-u-w:u),y+v,w,h);};
 if(a.kind==='crab'){
  const [base,hi]=[['#dd5935','#ffa050'],['#dd853a','#ffbd61'],['#ad4f50','#f78c73']][a.variant];
  const ink='#6c3533',raise=walk?f%2:f===2?2:0;
  r(-6,-6,12,5,ink);r(-4,-7,8,6,ink);r(-5,-6,10,4,base);
  r(-3,-6,7,1,hi);r(-2,-5,2,1,'#ffe3a0');
  r(-3,-2,6,1,hi);
  for(const d of [-1,1]){
   const x=d<0?-9:5,y=-9-raise;
   // One continuous ankle connects both scuttling legs.
   r(d<0?-8:4,-4,4,2,ink);
   r(d<0?-9:7,-3+(walk?f%2:0),2,2,ink);
   r(d<0?-7:5,-2-(walk?f%2:0),2,2,ink);
   r(d<0?-7:5,-6-raise,2,3+raise,ink);
   r(x,y+1,4,4,ink);r(x,y,4,4,base);
   r(x+1,y,2,1,hi);r(x+(d<0?3:0),y,1,2,ink);
   const eye=d<0?-3:1;
   r(eye,-9,2,4,ink);r(eye,-8,1,1,'#ffefb3');
  }
 }else if(a.kind==='sandpiper'){
  const peck=p.state==='peck'&&(f===1||f===2),head=peck?-6:-14;
  const ink='#43434a';
  for(let i=0;i<2;i++){
   const u=-3+5*i,v=walk?(i+f)%2:0;
   r(u,-5,1,5-v,'#97653e');r(u,-1-v,3,1,'#b87337');
  }
  r(-9,-10,6,2,ink);r(-7,-8,4,2,ink);
  r(-6,-10,11,6,ink);r(-4,-11,7,8,ink);
  r(-5,-9,10,4,'#fff0ca');r(-3,-6,7,2,'#fbd894');
  r(-5,-10,7,3,'#927458');r(-6,-9,6,2,'#76594b');
  r(-3,-9,4,1,'#e5bc8c');r(-4,-8,2,1,'#efd4a5');
  r(2,peck?-8:-12,3,6,'#fff0ca');
  r(3,head,5,6,ink);r(2,head+1,7,4,ink);
  r(3,head+1,5,4,'#fce6b8');r(3,head+1,4,1,'#be966a');
  r(4,head+2,3,2,ink);r(6,head+2,1,1,'#fffce3');
  r(8,head+3,5,1,'#734128');r(8,head+4,3,1,'#d28241');
  if(peck)r(11,head+4,3,1,'#734128');
 }else if(a.kind==='squirrel'){
  const [fur,edge,hi]=[['#c0592b','#6d342b','#f29248'],['#93604b','#56383b','#db9c66'],['#d5773e','#834030','#ffc069']][a.variant];
  const hop=walk?[0,2,2,0][f]:0,tail=-16+(f===1?1:0),head=-12-hop;
  r(-12,tail+1,8,8,edge);r(-10,tail,5,10,edge);r(-10,tail+6,6,6,edge);
  r(-11,tail+2,6,6,fur);r(-10,tail+1,5,2,hi);r(-11,tail+3,2,4,hi);
  r(-9,tail+3,4,3,edge);r(-7,tail+3,2,2,hi);r(-9,tail+6,5,5,fur);
  r(-6,-9-hop,10,9,edge);r(-5,-8-hop,8,6,fur);r(0,-7-hop,4,6,'#ffdf9a');
  r(0,head,8,7,edge);r(0,head-3,3,4,edge);r(5,head-2,2,3,edge);
  r(1,head+1,6,5,fur);r(1,head-2,1,3,hi);r(3,head+4,6,2,'#ffdc9f');
  r(5,head+1,2,3,'#382937');r(5,head+1,1,1,'#fff9d2');r(8,head+3,2,1,edge);
  r(-6,-3-hop,5,3,edge);r(-5,-2-hop,5,1,hi);r(1,-1-hop,5,1,edge);
  if(!walk){r(5,-6+f%2,4,4,'#79452b');r(6,-5+f%2,2,2,'#f2ae46');r(3,-5+f%2,3,2,fur);}
 }else if(a.kind==='finch'){
  const [wing,feather,face]=[['#284a6d','#51ace2','#feba62'],['#753950','#e86b55','#ffe49b'],['#285665','#57bea5','#e4e274']][a.variant];
  const hop=walk?[0,3,4,1][f]:0,head=walk||f===0||f===3?-11-hop:-7;
  const ink='#32374a',foot=-1-hop;
  r(-2,foot-2,1,3,ink);r(2,foot-2,1,3,ink);
  r(-8,foot-6,5,2,wing);r(-9,foot-7,4,1,feather);
  r(-5,foot-7,10,6,ink);r(-4,foot-8,8,6,wing);
  r(-4,foot-5,9,3,face);r(-2,foot-3,6,2,'#fff0bd');
  r(0,head,7,6,ink);r(1,head-1,5,7,ink);r(1,head,5,4,feather);
  r(3,head+3,3,2,face);r(4,head+1,2,2,ink);r(5,head+1,1,1,'#fff6db');
  r(7,head+2,3,1,'#ea8828');r(7,head+3,2,1,'#ae572d');
  const lift=hop>2?3:0;
  r(-6,foot-7-lift,7,4+lift,wing);r(-5,foot-7-lift,5,2,feather);
  r(-4,foot-6-lift,3,1,'#e7f8de');r(-5,foot-4,3,1,feather);
 }else{
  const [base,lo,hi]=[['#c08753','#7f5039','#f3c186'],['#a39ca0','#655865','#e7d3c0'],['#ae6f50','#754336','#efa779']][a.variant];
  const hop=walk?[0,2,3,1][f]:0,graze=!walk&&(f===1||f===2);
  const head=-12-hop+(graze?5:0);
  r(-9,-6-hop,5,4,lo);r(-8,-6-hop,3,3,'#ffe5bd');
  r(-6,-9-hop,11,8,lo);r(-4,-10-hop,7,9,lo);
  r(-5,-8-hop,9,6,base);r(-3,-9-hop,5,3,base);
  r(-4,-7-hop,5,2,hi);r(-4,-4-hop,7,2,hi);
  r(2,head+1,8,6,lo);r(3,head,6,8,lo);r(3,head+1,6,6,base);
  for(let i=0;i<2;i++){
   const u=2+i*4,v=head-4+i;
   r(u,v,3,6,lo);r(u+1,v,1,5,hi);r(u+1,v+1,1,3,'#f39b83');
  }
  r(5,head+5,5,2,'#ffe1b8');r(9,head+4,2,1,'#7f4343');
  r(6,head+2,2,3,'#422e36');r(6,head+2,1,1,'#ffefbd');
  r(-6,-3-hop,6,3,lo);r(-4,-2-hop,4,1,hi);
  r(3,-3-hop,5,3,lo);r(5,-2-hop,3,1,hi);
 }
}
