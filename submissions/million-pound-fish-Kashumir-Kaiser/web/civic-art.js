// Architectural landmarks share a fixed doorway datum. A larger roof
// extends into the chunk above it without moving the service downstairs.
import {paintTiledRoof} from './landmark-art.js';
import {CENTRAL_ISLANDS,centralShop} from './central-islands.js';
import {STARTER_TOWN} from './world-layout.js';
import {masterHomeAt} from './masters.js';
import taverns from './taverns.json' with {type:'json'};
import workshops from './specialists.json' with {type:'json'};

const key=(x,y)=>y*400+x;
const civic=new Map(),yards=new Set();
function reserve(x,y,label,w,h,school=false){
 const foot=h-(school?Math.round(5*h/48):Math.round(3*h/48));
 civic.set(key(x,y),{label,w,h,foot});
 // Room for projecting balconies and an unobstructed front step.
 for(let v=-1;v<=(label==='SCHOOL'?1:0);v++)for(let u=-1;u<=1;u++)yards.add(key(x+u,y+v));
}
for(const [x,y,k,j] of STARTER_TOWN.props)if(k==='home'){
 const label=['MARKET','RODS','INN','FERRY','TOWN HALL','',''][j];
 const w=[76,78,76,70,108,48,56][j],h=[78,82,86,80,96,58,62][j];
 reserve(x,y,label,w,h);
}
for(const i of CENTRAL_ISLANDS){
 const shop=centralShop(i);
 reserve(Math.floor(shop.x/25),Math.floor(shop.y/25)-1,'MARKET',76,84,true);
 for(const [u,v] of i.plots){
  const x=i.cx+u,y=i.cy+v,m=masterHomeAt(x,y);
  if(m)reserve(x,y,m.id<=4?'SCHOOL':'',m.id<=4?94:72,m.id<=4?102:84,true);
 }
}
for(const site of taverns.inns)if(site.layer===3)reserve(site.cell[0],site.cell[1]-1,'INN',74,82,true);
for(const site of workshops.sites)if(site.layer===3){
 const labels=['','FORGE','HERBS','SHIPYARD','WORKSHOP'];
 reserve(site.cell[0],site.cell[1]-1,labels[site.region],76,82,true);
}
export const civicFrame=(x,y)=>civic.get(key(x,y));
export const civicYard=(x,y)=>yards.has(key(x,y));

// Hand-pixelled capitals, baked into the same atlas as the houses.
const letters={
 A:'699F99',B:'E9E99E',C:'698896',D:'E9999E',E:'F8E88F',F:'F8E888',
 G:'698B96',H:'999F99',I:'722227',K:'9ACCA9',L:'88888F',M:'9FF999',
 N:'9DDBB9',O:'699996',P:'E99E88',R:'E99EA9',S:'78861E',T:'F22222',
 U:'999996',W:'999FF9',Y:'996222',' ':'000000'
};
const ink='#312735',oak='#814134',amber='#da8240',cream='#fff0bc',brass='#ffbe51';
export const signWidth=name=>name.length*5+11;
export function paintCivicSign(r,name){
 const w=signWidth(name);
 r(0,2,w,10,ink);r(2,0,w-4,14,ink);
 r(1,2,w-2,9,amber);r(2,1,w-4,11,brass);
 r(3,2,w-6,9,'#1c3544');r(4,3,w-8,7,'#153041');
 for(let i=0;i<name.length;i++)for(let v=0;v<6;v++){
  const row=parseInt(letters[name[i]][v],16);
  for(let u=0;u<4;u++)if(row&(8>>u))r(6+i*5+u,v+4,1,1,cream);
 }
 r(1,5,2,3,cream);r(w-3,5,2,3,cream);r(5,1,w-10,1,'#ffda82');
}
export function createSigns(sprite){
 const signs={};
 for(const {label} of civic.values())if(label&&!signs[label])
  signs[label]=sprite(signWidth(label),14,r=>paintCivicSign(r,label));
 return signs;
}
const roofs=[
 ['#17637a','#389c9c','#13384e','#ffca70'],
 ['#337057','#6ead52','#1d4240','#ffcb75'],
 ['#ae4834','#ef8050','#73303a','#ffd180']
];
// The central gable rises above two arcades. Four windows, twin doors,
// a lantern tower and a steep lookout distinguish these halls from inns.
export function paintHall(r,p,t){
 const roof=roofs[t];
 function beam(x,y,h){
  r(x,y,5,h,ink);r(x+1,y,3,h,oak);r(x+1,y,1,h,'#db7e45');
  for(const v of [y,y+h-5]){r(x-1,v,7,4,ink);r(x,v,5,2,brass);}
 }
 function pane(x,y){
  r(x,y,10,15,ink);r(x+1,y+1,8,13,'#1f5166');
  r(x+1,y+1,8,5,'#428396');r(x+1,y+1,3,2,'#a0ecdc');
  r(x+4,y+1,1,13,cream);r(x+1,y+6,8,1,cream);
  r(x-1,y+14,12,3,oak);r(x-1,y+14,12,1,'#ffcb73');
 }
 function flowers(x,y){
  r(x,y,21,7,ink);r(x+1,y+1,19,5,oak);r(x,y,21,2,amber);
  for(let i=0;i<5;i++){
   const u=x+1+i*4,v=y-i%2;
   r(u,v-3,4,4,'#2a6249');r(u,v-4,2,4,'#669c47');
   r(u+1,v-5,3,3,i%2?'#ff6d50':'#ffe37c');r(u+1,v-5,1,1,cream);
  }
 }
 r(7,42,94,47,ink);r(8,44,92,40,'#f6cc88');r(9,55,90,5,'#bd704b');
 r(8,83,92,4,oak);r(8,85,92,1,amber);
 paintTiledRoof(r,0,24,108,29,roof);
 for(const u of [6,29,74,97])beam(u,56,32);
 for(const u of [14,82]){pane(u,62);flowers(u-5,82);}
 // Bell tower and the town-specific cap.
 r(39,16,30,30,ink);r(41,17,26,27,'#f0b15f');
 for(const u of [41,62])beam(u,17,25);
 r(52,0,2,12,ink);r(54,1,13,5,'#b73c38');r(54,1,10,2,'#ff8650');r(54,6,7,1,brass);
 if(t===0){
  paintTiledRoof(r,34,8,40,9,roof);
  for(let v=-8;v<=8;v++){
   const a=Math.floor(Math.sqrt(76-v*v));
   r(54-a,27+v,2*a+1,1,ink);
   if(Math.abs(v)<7)r(56-a,27+v,2*a-3,1,cream);
  }
  r(53,22,2,7,ink);r(54,27,5,2,ink);r(53,26,2,2,amber);
 }else if(t===1){
  paintTiledRoof(r,36,8,36,8,roof);paintTiledRoof(r,32,14,44,6,roof);
  r(47,23,14,12,ink);r(50,24,8,8,brass);r(48,30,12,3,amber);r(49,30,10,1,cream);
 }else{
  paintTiledRoof(r,36,7,36,10,roof);
  r(46,21,16,14,ink);r(47,22,14,11,brass);r(49,23,9,8,cream);
  for(const u of [49,57])r(u,21,2,13,oak);
 }
 // Projecting portico, exposed trusses and a pair of brass lamps.
 r(30,49,48,39,ink);r(32,55,44,31,'#dda65c');
 p([[25,53],[54,29],[83,53]],ink);
 p([[29,52],[54,32],[79,52]],roof[1]);p([[32,52],[54,35],[76,52]],oak);
 p([[37,52],[54,38],[71,52]],cream);
 r(53,38,3,14,oak);r(43,46,22,2,oak);r(27,51,54,4,ink);
 for(const u of [31,72])beam(u,55,34);
 r(41,63,26,26,ink);r(43,65,22,22,oak);
 for(const u of [44,55]){
  r(u,65,9,22,'#ab5233');r(u,66,1,20,amber);
  r(u+1,67,7,8,ink);r(u+2,68,5,5,'#407b86');r(u+2,68,3,2,'#8bd6cc');
  r(u+1,77,7,7,oak);
 }
 r(50,77,2,2,brass);r(56,77,2,2,brass);
 for(const u of [35,66]){
  r(u,64,7,10,ink);r(u+1,65,5,7,amber);r(u+2,66,3,5,cream);
  r(u-1,64,9,2,ink);r(u+2,73,3,2,brass);
 }
 for(let j=0;j<3;j++){
  const x=39-j*3;
  r(x,87+2*j,108-2*x,2,oak);r(x,87+2*j,108-2*x,1,'#ffe0a2');
 }
}
export function paintHallLights(g,x,y,night){
 if(night<=.025)return;
 const prev=g.globalAlpha??1;g.globalAlpha=prev*night;
 for(const u of [14,82])for(const v of [63,69]){
  g.fillStyle='#ffb449';g.fillRect(x+u+1,y+v,3,5);g.fillRect(x+u+5,y+v,4,5);
  g.fillStyle=cream;g.fillRect(x+u+1,y+v,2,3);
 }
 g.globalAlpha=prev;
}
// The three town greens share a paved approach. Carved compass roses
// in glazed stone sit flush with the path. Outer corners open to grass.
const squares=[[377,308],[356,278],[363,369]];
const courts=new Set();
for(const [X,Y] of squares)for(let x=X-3;x<=X+3;x++)for(let y=Y;y<=Y+2;y++){
 courts.add(key(x,y));yards.add(key(x,y));
}
export const courtAt=(x,y)=>courts.has(key(x,y));
export function paintCourt(g,sx,sy,x,y){
 for(let t=0;t<squares.length;t++){
  const [X,Y]=squares[t],dx=x-X,dy=y-Y;
  if(Math.abs(dx)>3||dy<0||dy>2)continue;
  const lead=['#287478','#477945','#24618a'][t],dark=['#1f5057','#265240','#263d60'][t];
  for(let v=0;v<32;v+=2){
   let last='',start=0;
   for(let u=0;u<=32;u+=2){
    const a=dx*32+u-15,b=dy*32+v-39,U=Math.abs(a),V=Math.abs(b),d=Math.hypot(a,b);
    const edge=Math.max(U-109,b-43,-b-40,U+b-127,U-b-131);
    let col='';
    if(u<32&&edge<=0){
     const brick=Math.floor((a+8*(Math.floor(b/8)%2))/16);
     const seam=(b-1)%8===0||(a-1+8*(Math.floor(b/8)%2))%16===0;
     const entry=U<14||b>=-34&&b<=-10;
     col=seam?'#b89970':(brick+Math.floor(b/8))%3?'#e4c28d':'#ebce9f';
     if(!entry&&edge>-8)col=edge>=-2?dark:edge>=-6?lead:'#ffe29e';
     if(d<32){
      col=d>=30?dark:d>=28?'#ffd474':d>=26?lead:d>=24?'#f6d79e':dark;
      if(d<26&&U+V<22&&Math.abs(U-V)<=4)col='#529898';
      if(Math.max(U,V)+Math.min(U,V)*3<=28)col=(a<0)!==(b<0)?'#ffcb6d':'#fff0b5';
      if(d<6)col=d<4?'#e97441':'#ffe49b';
     }
    }
    if(col!==last){
     if(last){g.fillStyle=last;g.fillRect(sx+start,sy+v,u-start,2);}
     last=col;start=u;
    }
   }
  }
  // Slender brass inlay picks out the path in from the wings.
  if(Math.abs(dx)===2&&dy===1){
   g.fillStyle=lead;g.fillRect(sx,sy+27,32,2);g.fillStyle='#ffe5a8';g.fillRect(sx,sy+29,32,1);
   for(let i=0;i<4;i++){g.fillStyle=dark;g.fillRect(sx+i*8+2,sy+26,4,4);g.fillStyle='#ffdc7d';g.fillRect(sx+i*8+3,sy+27,2,2);}
  }
  // Matching stone planters, kept out of the pass-through road.
  if(Math.abs(dx)===3&&dy===1){
   const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,h);};
   r(7,9,18,19,dark);r(8,10,16,16,'#bf7c4c');r(6,9,20,3,'#f7d692');
   r(9,13,14,10,'#e5aa6e');r(10,14,12,8,lead);
   for(let i=0;i<5;i++){
    const u=6+i*4,v=7-i%3;
    r(u,v,5,5,'#2e6747');r(u,v-1,4,4,'#69a13f');
    r(u+1,v-2,3,3,i%2?'#ffc03b':'#f46547');r(u+1,v-2,1,1,cream);
   }
  }
  return;
 }
}

// Small ceremonial banners hang from the academy portals. Light and
// dark threads match the four schools, including their corner tassels.
export function paintBanner(r,t){
 const base=['#9f2927','#1f5865','#146258','#473657'][t],lit=['#e14f3e','#338a97','#39a27b','#845477'][t];
 r(1,0,12,3,ink);r(0,1,14,1,brass);
 r(2,3,10,22,ink);r(3,3,8,21,brass);r(4,3,6,20,base);r(4,4,2,17,lit);
 for(let i=0;i<5;i++){
  const k=2-Math.abs(2-i);
  r(6-k,i+9,k*2+2,1,cream);
 }
 r(6,6,2,3,brass);r(6,14,2,4,brass);
 r(3,21,8,1,cream);r(5,25,4,2,amber);r(6,27,2,3,brass);
}
export function paintSchoolCourt(g,sx,sy,x,y,i){
 const u=x-i.cx+3,v=y-i.cy+7;
 if(Math.abs(u)>1||v<0||v>1)return;
 const r=(a,b,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+a,sy+b,w,h);};
 const trim=['#ac392a','#27657a','#187267','#503c60'][i.theme];
 const height=v?12:32;
 r(0,0,32,height,'#8b745f');
 for(let j=0;j<height;j+=8)for(let a=0;a<32;a+=16){
  const h=Math.min(7,height-j);
  r(a+1,j,15,h,'#ddbd89');r(a+1,j,15,1,'#f6d69c');
 }
 if(u===0){
  r(3,0,26,height,trim);r(5,0,1,height,brass);r(26,0,1,height,brass);
  if(!v){
   for(let j=-7;j<=7;j++){
    const q=8-Math.abs(j);
    r(16-q,16+j,q*2,1,brass);
    if(q>2)r(18-q,16+j,q*2-4,1,trim);
   }
   r(15,14,2,4,cream);r(14,15,4,2,cream);
  }
  if(v){r(3,8,26,1,brass);r(4,10,24,2,amber);}
 }else{
  const z=u<0?1:27;
  r(z,0,4,height,trim);r(z+1,0,1,height,brass);
  if(v){r(0,9,32,3,trim);r(0,9,32,1,brass);}
 }
}
