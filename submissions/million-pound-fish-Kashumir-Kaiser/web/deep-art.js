// Cosmetic bathymetry and wildlife. Coordinates are terrain-cell indices;
// only the caller's authoritative mask can decide whether a tile is diveable.
import { trenchDepth } from './island-art.js';
const floorColors=['#477d7c','#407477','#396a72','#32636e','#2b5967','#275160','#224a59','#1e4354','#1b3c4e','#173648','#142f42','#102a3c'];
export function lakeDepth(x,y){
  return trenchDepth(x,y);
}
export function lakeDepthName(x,y){
  return ['Sunlit shelf','Kelp gardens','Twilight reef','Abyssal basin'][Math.floor(lakeDepth(Math.floor(x/25),Math.floor(y/25))/3)];
}
function mix(h){
  h=Math.imul(h^(h>>>16),0x7feb352d);h=Math.imul(h^(h>>>15),0x846ca68b);return (h^(h>>>16))>>>0;
}
export function createDeepArt(sprite,blit){
  const kelp=Array.from({length:2},(_,deep)=>Array.from({length:4},(_,f)=>sprite(14,20,(r,p)=>{
    const [shadow,stem,leaf,tip]=deep?['#142f3d','#326660','#448074','#689a84']:['#315a58','#4b8273','#76a48c','#aac299'];
    const bend=[-2,0,2,0][f];
    r(2,18,10,2,shadow);r(5,16,4,2,shadow);
    p([[6,19],[5,13],[7+bend,7],[6+bend,1],[8+bend,2],[9+bend,8],[7,14],[8,19]],stem);
    p([[6,15],[1,10],[2,6],[5,9],[7,12]],leaf);
    p([[7,12],[11+bend,7],[13,7],[11,11],[7,15]],leaf);
    p([[7+bend,8],[3+bend,5],[3,1],[6+bend,3],[8+bend,6]],tip);
    p([[7,17],[11,14],[13,15],[11,18],[7,19]],stem);
    r(6,17,1,2,tip);
  })));
  const coral=Array.from({length:3},(_,v)=>sprite(15,15,(r,p)=>{
    const [dark,mid,light]=[['#663f52','#a36b73','#e2a39a'],['#3e5868','#628e9b','#9ac0b4'],['#554d62','#777690','#b3a8bc']][v];
    r(2,13,11,2,'#1f414a');
    p([[5,14],[5,8],[1,5],[1,2],[3,2],[3,5],[6,7],[6,1],[8,0],[8,7],[11,4],[11,1],[13,2],[13,5],[9,9],[9,14]],dark);
    r(6,3,1,10,mid);r(2,3,1,3,light);r(7,1,1,3,light);r(10,5,2,1,mid);r(12,2,1,2,light);
    r(3,10,2,3,mid);r(10,11,2,3,mid);
  }));
  const rocks=Array.from({length:3},(_,v)=>sprite(15,10,(r,p)=>{
    const [dark,mid,light]=[['#31515a','#507477','#82a49a'],['#203d4c','#3e5967','#63818a'],['#122938','#2b4353','#4d6678']][v];
    p([[0,8],[2,4],[5,1],[10,0],[13,4],[15,8],[13,10],[2,10]],dark);
    p([[2,7],[4,3],[9,2],[12,5],[10,8],[5,8]],mid);
    r(5,3,4,1,light);r(3,5,2,1,light);r(11,7,2,1,dark);
  }));
  const star=sprite(9,9,(r,p)=>{
    p([[4,0],[5,3],[8,2],[9,4],[6,5],[7,8],[5,8],[4,6],[1,8],[0,6],[2,4],[0,3],[1,2],[3,3]],'#a6836a');
    r(4,3,1,2,'#d7ba90');r(3,4,3,1,'#d7ba90');r(4,4,1,1,'#edd3ac');
  });
  const smallFish=Array.from({length:3},(_,v)=>Array.from({length:2},(_,dir)=>Array.from({length:2},(_,f)=>sprite(8,5,(raw,p)=>{
    const r=(x,y,w,h,c)=>raw(dir?8-x-w:x,y,w,h,c);
    const [shadow,body,light]=[['#294e60','#a1bfbd','#d0d8bd'],['#314b66','#709caa','#bacbc1'],['#26384f','#678c9b','#93b4b4']][v];
    r(1,1,4,3,shadow);r(2,0,3,1,shadow);r(1,2,4,1,body);r(2,1,2,1,light);
    r(5,2,2,1,body);r(7,f?0:1,1,f?5:3,body);r(1,1,1,1,'#d9d1ad');
  }))));
  function paintTile(g,sx,sy,x,y,hash,anchors){
    const h=mix(hash),depth=lakeDepth(x,y),band=Math.floor(depth/3);
    const shade=Math.max(0,Math.min(11,depth+(h%7===0?1:0)));
    const r=(u,v,w,hh,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,hh);};
    r(0,0,32,32,floorColors[shade]);
    // Broken sand ripples and sediment strokes, with restrained contrast at depth.
    const dark=floorColors[Math.min(11,depth+2)],light=floorColors[Math.max(0,depth-2)];
    for(let i=0;i<4;i++){
      const z=mix(h+i*673),u=2+z%22,v=2+(z>>>9)%27,len=2+(z>>>18)%5;
      r(u,v,len,1,dark);if(band<3&&i%2===0)r(u+1,v-1,Math.max(1,len-2),1,light);
    }
    const prop=(h>>>8)%12;
    if(prop<3){blit(g,rocks[Math.min(2,band)],sx+3+(h%12),sy+13+(h>>>18)%7);}
    else if(prop<5&&band<3){blit(g,coral[band],sx+4+(h%10),sy+10+(h>>>19)%6);}
    else if(prop<8&&band<2){
      r(7,27,14,2,dark);anchors.push({x:sx+7,y:sy+8,kind:'kelp',band,seed:h});
    }else if(prop===8&&band===0){blit(g,star,sx+10,sy+15);}
    else if(prop===9&&band>=2){
      // Deep, noninteractive stone outcrop with a tiny bioluminescent colony.
      blit(g,rocks[2],sx+9,sy+17);r(14,21,1,1,'#8fc8b3');r(17,20,1,1,'#6ea5a2');
    }
    if((h>>>14)%7===0)anchors.push({x:sx,y:sy,kind:'school',band,seed:h});
    if(band<2&&(h>>>21)%3===0)anchors.push({x:sx,y:sy,kind:'light',band,seed:h});
    if(band>=2&&(h>>>12)%5===0)anchors.push({x:sx,y:sy,kind:'mote',band,seed:h});
  }
  function animate(g,a,bx,by,now,w,h){
    const px=bx+a.x,py=by+a.y;if(px<-32||py<-32||px>w||py>h)return;
    const f=Math.floor(now/240+(a.seed%19)),t=now/1000+(a.seed%97)*.13;
    if(a.kind==='kelp'){
      blit(g,kelp[a.band][f%4],px,py);
    }else if(a.kind==='school'){
      const sway=Math.sin(t*.7),dir=Math.cos(t*.7)>0?1:0;
      const u=6+Math.round(sway*4),v=7+Math.round(Math.sin(t*.45)*3);
      for(let i=0;i<3;i++)blit(g,smallFish[Math.min(2,a.band)][dir][(f+i)%2],px+u+i*5,py+v+(i%2)*6);
    }else if(a.kind==='light'){
      // Tile-bounded, staggered pixel caustics, never painted onto land.
      const u=3+f%8,v=4+(a.seed%13),col=a.band===0?'#659b91':'#4a7d7d';
      g.fillStyle=col;g.fillRect(px+u,py+v,7,1);g.fillRect(px+u+5,py+v+1,7,1);g.fillRect(px+u+10,py+v+2,5,1);
      if(f%3===0){g.fillRect(px+u+3,py+v+9,6,1);g.fillRect(px+u+7,py+v+10,4,1);}
    }else{
      const u=4+(a.seed%22),v=4+((Math.floor(now/160)+a.seed)%23);
      g.fillStyle=f%4===0?'#a2c9be':'#608b90';g.fillRect(px+u,py+v,1,1);
      if(f%3===0)g.fillRect(px+u+3,py+Math.max(1,v-5),1,1);
    }
  }
  return {paintTile,animate};
}
