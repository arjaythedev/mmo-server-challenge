// One bounded route search per crossing/resumption. No server teleport,
// speed modifier, private world, or extra simulation work. The client
// sends ordinary MOVE and LAYER commands based on authoritative positions.
const N=400,CELLS=N*N,LAYERS=[0,1,3],TOTAL=4*CELLS;
const cell=v=>Math.max(0,Math.min(N-1,Math.floor(v/25)));
const idOf=(x,y,l)=>l*CELLS+y*N+x;
const node=id=>{const c=id%CELLS;return {x:(c%N+.5)*25,y:(Math.floor(c/N)+.5)*25,layer:Math.floor(id/CELLS)};};
export function planFerryRoute(mask,start,goal){
  if(![start,goal].every(p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=10000&&p.y>=0&&p.y<=10000&&LAYERS.includes(p.layer)&&(mask(cell(p.x),cell(p.y))&(1<<p.layer))))return null;
  const root=idOf(cell(start.x),cell(start.y),start.layer),end=idOf(cell(goal.x),cell(goal.y),goal.layer);
  const prev=new Int32Array(TOTAL),queue=new Int32Array(TOTAL);
  let head=0,tail=1;queue[0]=root;prev[root]=root+1;
  const push=(id,from)=>{if(!prev[id]){prev[id]=from+1;queue[tail++]=id;}};
  while(head<tail&&!prev[end]){
    const id=queue[head++],layer=Math.floor(id/CELLS),c=id%CELLS,x=c%N,y=Math.floor(c/N),bit=1<<layer,here=mask(x,y);
    if(x>0&&(mask(x-1,y)&bit))push(id-1,id);
    if(x<N-1&&(mask(x+1,y)&bit))push(id+1,id);
    if(y>0&&(mask(x,y-1)&bit))push(id-N,id);
    if(y<N-1&&(mask(x,y+1)&bit))push(id+N,id);
    for(const l of LAYERS)if(l!==layer&&(here&(1<<l)))push(idOf(x,y,l),id);
  }
  if(!prev[end])return null;
  const raw=[];for(let at=end;;at=prev[at]-1){raw.push(node(at));if(at===root)break;}raw.reverse();
  const route=[];
  // Compress straight legs only, never remove a bend or shared-layer cell.
  for(const b of raw){
    const a=route.at(-1),z=route.at(-2);
    if(a&&z&&a.layer===b.layer&&z.layer===b.layer&&((z.x===a.x&&a.x===b.x)||(z.y===a.y&&a.y===b.y)))route[route.length-1]=b;
    else route.push(b);
  }
  // Smooth water legs along direct, obstacle-clear diagonals. Keep a safety
  // margin around rock and shore cells, plus the original shared-cell switches.
  const clear=(a,b)=>{const d=Math.hypot(b.x-a.x,b.y-a.y),steps=Math.max(1,Math.ceil(d/8));for(let i=0;i<=steps;i++){const u=a.x+(b.x-a.x)*i/steps,v=a.y+(b.y-a.y)*i/steps;for(const [dx,dy] of [[0,0],[-7,-7],[-7,7],[7,-7],[7,7]])if(!(mask(cell(u+dx),cell(v+dy))&2))return false;}return true;};
  const smooth=[];for(let i=0;i<route.length;){const a=route[i];smooth.push(a);if(a.layer!==1){i++;continue;}let last=i;while(last+1<route.length&&route[last+1].layer===1)last++;let j=last;while(j>i+1&&!clear(a,route[j]))j--;i=Math.max(i+1,j);}
  return smooth;
}
export function createFerryNavigator(mask,start,goal){
  const route=planFerryRoute(mask,start,goal);if(!route)return null;
  let cursor=0;
  function next(p){
    while(cursor<route.length){
      const w=route[cursor],dx=w.x-p.x,dy=w.y-p.y,d=Math.hypot(dx,dy);
      if(w.layer!==p.layer){
        // Switch only at the actual shared cell. Recenter on it first if
        // movement acknowledgement arrived after the turning point.
        const here=mask(cell(p.x),cell(p.y)),target=mask(cell(w.x),cell(w.y));
        if(cell(p.x)===cell(w.x)&&cell(p.y)===cell(w.y)&&(here&(1<<w.layer))&&(here&(1<<p.layer)))return {kind:'layer',layer:w.layer};
        if(!(target&(1<<p.layer)))return {kind:'blocked'};
      }else if(d<=7.5){cursor++;continue;}
      if(d<=1e-6)return {kind:'blocked'};
      return {kind:'move',dx:Math.round(dx/d*1000)/1000,dy:Math.round(dy/d*1000)/1000};
    }
    return {kind:'arrived'};
  }
  return {next,route};
}
export function ferryDistance(route,start){
  let distance=0,p=start;for(const q of route){distance+=Math.hypot(q.x-p.x,q.y-p.y);p=q;}return distance;
}
