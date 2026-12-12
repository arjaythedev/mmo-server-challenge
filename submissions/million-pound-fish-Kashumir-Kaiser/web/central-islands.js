// Shared island definitions, consumed by the map generator, renderer and server.
import islandData from './central-islands.json' with {type:'json'};
export const CENTRAL_ISLANDS=islandData;
export const CENTRAL_LAYER=3;
const GRID=400,key=(x,y)=>y*GRID+x;
const cells=new Map(),shapes=new Uint8Array(GRID*GRID);
const inside=(x,y)=>x>=0&&x<GRID&&y>=0&&y<GRID;
export function centralShape(x,y){return inside(x,y)?shapes[key(x,y)]:0;}
export const centralHeight=(x,y)=>centralCell(x,y)?.height??0;
function height(i,dx,dy){
  let h=0;
  for(const [x,y,rx,ry] of i.ridge){
    const a=rx*rx,b=ry*ry,f=a*b,r=f-(dx-x)**2*b-(dy-y)**2*a;
    if(r>0)h=Math.max(h,Math.floor(12*r/f));
  }
  return h;
}
for(const i of islandData){
  const roads=new Set(i.roads.map(([x,y])=>key(x+i.cx,y+i.cy)));
  const plots=new Map(i.plots.map(([x,y,j])=>[key(x+i.cx,y+i.cy),j])),trees=new Set(i.trees.map(([x,y])=>key(x+i.cx,y+i.cy))),features=new Map((i.features??[]).map(([x,y,k])=>[key(x+i.cx,y+i.cy),k]));
  for(let k=0;k<i.profile.length-1;k++){
    const [a,l,r]=i.profile[k],[b,L,R]=i.profile[k+1];
    for(let dy=a;dy<=(k===i.profile.length-2?b:b-1);dy++){
      const left=Math.floor((l*(b-dy)+L*(dy-a))/(b-a)),right=Math.floor((r*(b-dy)+R*(dy-a))/(b-a));
      for(let dx=left;dx<=right;dx++){
        const x=i.cx+dx,y=i.cy+dy,k=key(x,y),h=height(i,dx,dy),plaza=Math.abs(dx)<=3&&Math.abs(dy)<=3;
        if(!inside(x,y)||shapes[k])throw Error('Invalid central island bounds or overlap');
        shapes[k]=i.id;
        const kind=plots.has(k)?'home':trees.has(k)?'tree':features.has(k)?'feature':roads.has(k)?'road':h>=10?'rock':'land';
        cells.set(k,{island:i,kind,job:plots.get(k),feature:features.get(k),height:h,plaza,mask:['home','tree','rock','feature'].includes(kind)?0:8});
      }
    }
  }
  for(let dx=i.edge+1;dx<=i.edge+5;dx++)cells.set(key(i.cx+dx,i.cy),{island:i,kind:'pier',mask:8});
  cells.set(key(i.cx+i.edge+5,i.cy+1),{island:i,kind:'slip',mask:10});
}
export function centralCell(x,y){return inside(x,y)?cells.get(key(x,y))||null:null;}
export const centralMask=(x,y)=>centralCell(x,y)?.mask??null;
export function centralAt(x,y){return Number.isFinite(x)&&Number.isFinite(y)?centralCell(Math.floor(x/25),Math.floor(y/25))?.island??null:null;}
export const centralPort=i=>({x:(i.cx+i.edge+3+.5)*25,y:(i.cy+.5)*25});
export const centralBoarding=i=>({x:(i.cx+i.edge+5+.5)*25,y:(i.cy+1+.5)*25});
export const centralShop=i=>({x:(i.cx+6+.5)*25,y:(i.cy-2+.5)*25});
export const centralCenter=i=>({x:(i.cx+.5)*25,y:(i.cy+.5)*25});
export function centralPortAt(x,y,layer){
  if(layer!==3)return null;
  const i=centralAt(x,y);if(!i)return null;
  const p=centralPort(i);return Math.hypot(x-p.x,y-p.y)<=26?i:null;
}
export function centralShopAt(x,y,layer){
  if(layer!==3)return false;
  const i=centralAt(x,y);if(!i)return false;
  const p=centralShop(i);return Math.hypot(x-p.x,y-p.y)<=39;
}
export const centralPier=(x,y)=>centralCell(Math.floor(x/25),Math.floor(y/25))?.kind==='pier';
export const centralSlip=(x,y)=>centralCell(x,y)?.kind==='slip';
export function centralBeach(x,y){
  if(!centralShape(x,y))return 0;
  for(let r=1;r<=3;r++)for(let j=-r;j<=r;j++)
    if(!centralShape(x+j,y-r)||!centralShape(x+j,y+r)||!centralShape(x-r,y+j)||!centralShape(x+r,y+j))return r;
  return 0;
}
export const centralBounds=islandData.map(i=>({left:i.cx+Math.min(...i.profile.map(p=>p[1])),right:i.cx+Math.max(...i.profile.map(p=>p[2])),top:i.cy+i.profile[0][0],bottom:i.cy+i.profile.at(-1)[0]}));
export const ferryDestinations=origin=>[...(origin===0?[]:[{id:0,name:'Ternhaven',school:'Starter harbor',description:'Return to the eastern quay. No return fare.'}]),...islandData.filter(i=>i.id!==origin)];
export const walkLayer=layer=>layer===0||layer===3;
export function boardingLayer(mask,layer){
  if((mask&3)===3&&(layer===0||layer===1))return layer===1?0:1;
  if((mask&10)===10&&(layer===3||layer===1))return layer===1?3:1;
  return null;
}

export const centralShoal=i=>({x:(i.cx+i.edge+9+.5)*25,y:(i.cy+.5)*25});
export function centralWaterRegion(x,y){
  return CENTRAL_ISLANDS.find(i=>(x-(i.cx+.5)*25)**2+(y-(i.cy+.5)*25)**2<=900**2)??null;
}
export function centralShoalAt(x,y,layer){
  if(layer!==1)return null;
  return CENTRAL_ISLANDS.find(i=>{const p=centralShoal(i);return (x-p.x)**2+(y-p.y)**2<=75**2;})??null;
}
