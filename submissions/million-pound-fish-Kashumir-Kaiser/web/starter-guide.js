// One lazily compiled multi-source walking distance field per objective.
 // Geometry is immutable during a client session. No per-frame path search,
 // server messages, fog changes, or modification of player movement.
import {STARTER_TOWN,cellCenter} from './world-layout.js';
const GRID=400,N=GRID*GRID,CELL=25;
const key=(x,y)=>y*GRID+x;
const inside=(x,y)=>x>=0&&x<GRID&&y>=0&&y<GRID;
const dirs=[[-1,0],[1,0],[0,-1],[0,1]];
export function starterTargets(town=STARTER_TOWN){
 return {
  head:town.settlements.map(s=>({...cellCenter(s.head),name:s.name+' · Village head'})),
  market:town.settlements.map(s=>({...cellCenter(s.market),name:s.name+' · Market'})),
  captain:town.settlements.map(s=>({...cellCenter(s.captain),name:s.name+' · Ferry'})),
  boarding:town.coastAccess.filter(s=>s[4]===0).map(s=>({...cellCenter(s),name:'Launch your skiff'})),
  fishing:[...town.docks.filter(d=>d.fish).flatMap(d=>Array.from({length:d.end-d.start+1},(_,i)=>({...cellCenter([d.start+i,d.row]),name:'Fishing pier'}))),
   ...town.coastAccess.filter(s=>s[4]===0).map(s=>({...cellCenter(s),name:'Shore fishing'}))]
 };
}
export function createStarterGuide(mask,town=STARTER_TOWN){
 const targets=starterTargets(town),fields=new Map();
 let walk=null;
 function compile(kind){
  if(fields.has(kind))return fields.get(kind);
  if(!walk){
   walk=new Uint8Array(N);
   for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++)walk[key(x,y)]=Number(Boolean(mask(x,y)&1));
  }
  const goals=targets[kind];if(!goals?.length)return null;
  const next=new Int32Array(N),owner=new Int16Array(N),distance=new Uint16Array(N),queue=new Int32Array(N);
  next.fill(-1);owner.fill(-1);
  let length=0;
  for(let i=0;i<goals.length;i++){
   const x=Math.floor(goals[i].x/CELL),y=Math.floor(goals[i].y/CELL),k=key(x,y);
   if(!inside(x,y)||!walk[k]||owner[k]>=0)continue;
   owner[k]=i;next[k]=k;queue[length++]=k;
  }
  for(let i=0;i<length;i++){
   const k=queue[i],x=k%GRID,y=Math.floor(k/GRID);
   for(const [u,v] of dirs){
    const X=x+u,Y=y+v;if(!inside(X,Y))continue;const j=key(X,Y);
    if(!walk[j]||owner[j]>=0)continue;
    owner[j]=owner[k];next[j]=k;distance[j]=distance[k]+1;queue[length++]=j;
   }
  }
  const field={next,owner,distance,goals,length};fields.set(kind,field);return field;
 }
 function route(x,y,kind){
  if(!Number.isFinite(x)||!Number.isFinite(y))return null;
  const X=Math.floor(x/CELL),Y=Math.floor(y/CELL);if(!inside(X,Y))return null;
  const field=compile(kind),k=key(X,Y);
  if(!field||field.owner[k]<0)return null;
  const goal=field.goals[field.owner[k]],d=field.distance[k],n=field.next[k];
  // A short straight look-ahead stays inside the same connected corridor.
  // Never skip a turn or point across a blocker.
  let j=n;
  if(d>1){const dx=n%GRID-X,dy=Math.floor(n/GRID)-Y;
   for(let step=1;step<3;step++){const q=field.next[j];if(q===j||q%GRID-j%GRID!==dx||Math.floor(q/GRID)-Math.floor(j/GRID)!==dy)break;j=q;}
  }
  const waypoint=d===0?goal:cellCenter([j%GRID,Math.floor(j/GRID)]);
  const routeDistance=d===0?Math.hypot(goal.x-x,goal.y-y):Math.hypot((n%GRID+.5)*CELL-x,(Math.floor(n/GRID)+.5)*CELL-y)+(d-1)*CELL;
  return {goal,waypoint,distance:Math.round(routeDistance),steps:d};
 }
 return {route};
}
