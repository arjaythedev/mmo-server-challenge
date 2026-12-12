// Local, deterministic habitats on the starter island. All paths are
// validated on creation. Neither wildlife nor its motion affects gameplay.
const TILE=32,SPAN=256,DAY=720000;
const key=(x,y)=>y*400+x,mod=(a,b)=>(a%b+b)%b;
const hash=(x,y)=>{let h=(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;h=Math.imul(h^(h>>>13),1274126177);return (h^(h>>>16))>>>0;};
const dirs=[[1,0],[-1,0],[0,1],[0,-1]];
const limits={crab:14,sandpiper:12,rabbit:12};
const pace={crab:8,sandpiper:15,rabbit:20};
const rest={crab:'burrow',sandpiper:'peck',rabbit:'graze'};
export function createWildlifePlan(town,rural,mask,beach,ridge,pier){
 const all=[],bins=new Map(),occupied=new Set(town.props.map(([x,y])=>key(x,y))),used=new Set();
 const shore=new Set(town.shoreFishing.map(([x,y])=>key(x,y)));
 const forest=new Set(town.forest.map(([x,y])=>key(x,y)));
 const safe=(x,y)=>x>=0&&x<400&&y>=0&&y<400&&mask(x,y)===1&&!pier(x,y)&&!ridge(x,y)&&!occupied.has(key(x,y))&&!rural.groundAt(x,y)&&!rural.pathAt(x,y)&&!rural.plotAt(x,y);
 const coast=(x,y)=>safe(x,y)&&beach(x,y)>0&&beach(x,y)<=3;
 const edge=(x,y)=>safe(x,y)&&!beach(x,y)&&dirs.some(([u,v])=>forest.has(key(x+u,y+v))||forest.has(key(x+2*u,y+2*v)));
 function index(a){
  a.id=all.length;all.push(a);
  const xs=a.points.map(p=>p.x),ys=a.points.map(p=>p.y);
  for(let cy=Math.max(0,Math.floor((Math.min(...ys)-18)/SPAN));cy<=Math.min(49,Math.floor((Math.max(...ys)+5)/SPAN));cy++)
   for(let cx=Math.max(0,Math.floor((Math.min(...xs)-16)/SPAN));cx<=Math.min(49,Math.floor((Math.max(...xs)+16)/SPAN));cx++){
    const k=cy*64+cx,b=bins.get(k)||[];b.push(a);bins.set(k,b);
   }
 }
 function add(kind,x,y){
  const seed=hash(x,y),accept=kind==='rabbit'?edge:coast,route=[[x,y]];
  // Prefer a route along the shoreline or forest edge instead of a diagonal
  // shortcut through a trunk, cliff, garden or open water.
  for(let i=0;i<3;i++){
   const [a,b]=route.at(-1),choices=dirs.map(([u,v])=>[a+u,b+v]).filter(([X,Y])=>accept(X,Y)&&!route.some(([u,v])=>u===X&&v===Y)&&!used.has(key(X,Y)));
   if(!choices.length)break;choices.sort((a,b)=>hash(...a)-hash(...b));route.push(choices[(seed+i)%choices.length]);
  }
  if(route.length<2)return false;
  const points=route.map(([a,b])=>({x:a*TILE+16,y:b*TILE+16})),segments=[];let duration=0,dir=1;
  const push=(a,b,ms,state)=>{
   if(a.x!==b.x)dir=b.x>a.x?1:-1;
   segments.push({a,b,start:duration,end:duration+ms,state,dir});duration+=ms;
  };
  const loop=[...points,...points.slice(0,-1).reverse()];
  for(let i=0;i<loop.length-1;i++){
   push(loop[i],loop[i],1000+(seed+i*751)%2500,rest[kind]);
   push(loop[i],loop[i+1],Math.hypot(loop[i+1].x-loop[i].x,loop[i+1].y-loop[i].y)*1000/pace[kind],'walk');
  }
  const dawn=DAY*(.23+seed%31/1000),dusk=DAY*(kind==='crab'?.84:.77)+seed%12000;
  index({kind,route,points,segments,duration,seed,variant:seed%3,dawn,dusk,cycles:Math.max(1,Math.floor((dusk-dawn)/duration)),home:points[0]});
  for(const [a,b] of route)used.add(key(a,b));return true;
 }
 const candidates={crab:[],sandpiper:[],rabbit:[]};
 for(let y=244;y<=398;y++)for(let x=252;x<=395;x++){
  if(coast(x,y)){
   if(shore.has(key(x,y)))candidates.crab.push([x,y]);
   else candidates.sandpiper.push([x,y]);
  }
  if(edge(x,y))candidates.rabbit.push([x,y]);
 }
 // Spread wildlife evenly among habitats rather than concentrate every
 // creature around a single beach or clearing.
 for(const kind of Object.keys(limits)){
  const list=candidates[kind];list.sort((a,b)=>hash(...a)-hash(...b));const chosen=[];
  for(const [x,y] of list){
   if(used.has(key(x,y))||chosen.some(([a,b])=>Math.hypot(a-x,b-y)<8))continue;
   if(add(kind,x,y)){chosen.push([x,y]);if(chosen.length>=limits[kind])break;}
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
  if(p.state==='sleep'||x+16<0||x-16>w||y+5<0||y-18>h)continue;
  seen.add(a.id);out.push({a,p,x,y});
 }
 return out;
}
export function paintWildlife(g,a,p,x,y){
 const f=p.frame,walk=p.state==='walk',dir=p.dir;
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+(dir<0?-u-w:u),y+v,w,h);};
 if(a.kind==='crab'){
  const [base,hi]=[['#a65d46','#dc9668'],['#b38655','#e0b681'],['#82635c','#c29273']][a.variant];
  for(let i=0;i<3;i++){const v=-3+i;for(const d of [-1,1])r(d*(5+i)-(d<0?1:0),v+(walk?(i+f)%2:0),2,1,'#885443');}
  r(-5,-6,10,5,'#734b3d');r(-4,-6,8,4,base);r(-3,-6,6,1,hi);
  for(const d of [-1,1]){r(d*6-(d<0?2:0),-7+(f%2),3,3,base);r(d*7-(d<0?2:0),-8+(f%2),2,2,hi);r(d*2,-8,1,3,'#523e34');}
 }else if(a.kind==='sandpiper'){
  const peck=p.state==='peck'&&(f===1||f===2),head=peck?-6:-13;
  r(-4,-3+(walk?f%2:0),1,3-(walk?f%2:0),'#ad8755');r(1,-3+(walk?(f+1)%2:0),1,3-(walk?(f+1)%2:0),'#ad8755');
  r(-7,-8,4,2,'#6a6861');r(-5,-9,10,6,'#b9aa8f');r(-4,-10,8,3,'#807d70');r(-3,-6,7,2,'#e9d9b7');
  r(3,head,4,6,'#d9cbb1');r(3,head,4,2,'#8d8475');r(5,head+2,1,1,'#383c36');r(7,head+3,4,1,'#786447');
 }else{
  const [base,lo,hi]=[['#ab875f','#795a43','#dac09a'],['#99968a','#65675e','#cac7b3'],['#987458','#684d3b','#c7a27b']][a.variant],hop=walk?[0,2,3,1][f]:0;
  r(-8,-5-hop,4,4,hi);r(-6,-9-hop,11,8,lo);r(-5,-9-hop,9,6,base);r(-4,-8-hop,6,2,hi);
  r(3,-11-hop,6,7,base);r(4,-16-hop,2,6,lo);r(7,-15-hop,2,6,base);r(5,-15-hop,1,4,hi);r(7,-9-hop,1,1,'#413b34');
  r(-5,-2-hop,5,2,lo);r(5,-2-hop,4,2,lo);
 }
}
