// Fixed-size shared environment atlas. Landscape tiles are baked into
// existing terrain chunks. Props and houses are single cached blits.
import {crown,paintPine} from './forest-art.js';
import {paintPalm} from './island-art.js';
import {paintTiledRoof} from './landmark-art.js';
import {CENTRAL_ISLANDS,centralCell} from './central-islands.js';
import {createOceanArt} from './ocean-art.js';
import {NPCS} from './masters.js';
import {drawWindTree,paintFlag} from './ambient-art.js';
const styles=[
 {wall:'#ffda94',shade:'#ad6546',roof:'#b33027',hi:'#ec6d3e',edge:'#542736',trim:'#ffcf6f',stone:'#dbab7d',path:'#bf623b'},
 {wall:'#f4eac7',shade:'#74a38f',roof:'#18596a',hi:'#35a69b',edge:'#1d4551',trim:'#e6d699',stone:'#ccd5ae',path:'#8fb9a2'},
 {wall:'#ffce8a',shade:'#ad6d45',roof:'#18675d',hi:'#52bb8a',edge:'#214b48',trim:'#ffd481',stone:'#e2bd79',path:'#be8a4f'},
 {wall:'#c7d3d1',shade:'#64788b',roof:'#313e5d',hi:'#7182a1',edge:'#212e46',trim:'#ffcb66',stone:'#a0abb3',path:'#6b8198'}
];
const ink='#344345',wood='#785b42';
function rasterPoly(r,points,c){
 const lo=Math.min(...points.map(p=>p[1])),hi=Math.max(...points.map(p=>p[1]));
 for(let y=lo;y<hi;y++){const xs=[];for(let i=0,j=points.length-1;i<points.length;j=i++){const [a,b]=points[j],[d,e]=points[i];if((b>y+.5)!==(e>y+.5))xs.push(a+(y+.5-b)*(d-a)/(e-b));}xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2){const a=Math.ceil(xs[i]-.5),b=Math.ceil(xs[i+1]-.5);if(b>a)r(a,y,b-a,1,c);}}
}
// Same camera and doorstep datum for every role. Architecture is modeled
// as roof planes, front walls and shaded side walls, not a recolored icon.
// A plot remains one blocked tile; only the upper silhouette extends north.
export function paintSchoolHouse(r,p,t,job,master=null){
 const base=styles[t],s=master?{...base,roof:master.palette.roof,hi:master.palette.roofLight,wall:master.palette.wall,trim:master.palette.symbol}:base;
 const wood='#785b42',glass=t===3?'#536b76':'#618a83',warm='#e6bc78';
 const box=(x,y,w,h,col=s.wall)=>{
  r(x,y,w,h,s.edge);r(x+1,y+1,w-2,h-2,col);
  r(x+1,y+1,2,h-2,s.hi);r(x+w-4,y+1,3,h-2,s.shade);
  r(x+1,y+h-3,w-2,2,s.shade);
 };
 const window=(x,y,w=5,h=6,lit=false)=>{
  r(x,y,w,h,s.edge);r(x+1,y+1,w-2,h-2,lit?warm:glass);
  if(w>=5)r(x+(w>>1),y+1,1,h-2,s.shade);
  r(x+1,y+1,w-2,1,lit?'#f4da9c':'#b2c8ba');
 };
 const door=(x=12,y=29,w=8,h=12)=>{
  r(x,y,w,h,s.edge);r(x+2,y+1,w-4,h-2,wood);
  r(x+2,y+2,1,h-3,s.shade);r(x+w-3,y+6,1,1,warm);
  r(x,y,w,1,s.trim);r(x+2,y+2,w-4,3,ink);r(x+3,y+2,2,1,warm);
 };
 const steps=(x=11,w=10)=>{
  r(x,40,w,2,s.edge);r(x-1,42,w+2,1,s.stone);r(x,43,w,1,s.shade);
 };
 // Eave end, roof ridge, front pitch, and one side pitch.
 const roof=(x,y,w,h,mode=t)=>{
  const R=x+w,L=x+Math.floor(w*.26),E=R-Math.floor(w*.23),mid=x+Math.floor(w*.55),b=y+h;
  if(master&&mode!==3){
   paintTiledRoof(r,x,y,w,h-2,[s.roof,s.hi,s.edge,s.trim]);
   // Raised corners and glazed ridge tiles on the academy galleries.
   for(const a of [x,R-3]){r(a,b-4,3,4,s.edge);r(a,b-4,3,1,s.trim);}
   return;
  }
  if(mode===3){
   p([[x,y+3],[R-4,y],[R,b-4],[R,b],[x,b]],s.edge);
   p([[x+2,y+4],[R-5,y+2],[R-3,b-4],[x+2,b-2]],s.roof);
   r(x+2,y+4,w-8,1,s.hi);r(x,b-2,w,2,s.shade);
   for(let u=x+2;u<R-2;u+=5)r(u,b-3,2,2,s.trim);
   return;
  }
  if(mode===2){
   p([[x,y+4],[R-5,y],[R,b-4],[R,b],[x,b]],s.edge);
   p([[x+2,y+5],[R-6,y+2],[R-2,b-3],[x+2,b-2]],s.roof);
   p([[R-6,y+2],[R-2,b-3],[R-5,b-3]],s.shade);
   for(let u=x+3;u<R-4;u+=5)r(u,b-4,2,1,s.hi);
   r(x+1,b-1,w-2,1,s.hi);return;
  }
  const curve=mode===1?3:1;
  p([[x,b-curve],[x+4,b-4],[L,y+2],[E,y],[R-4,b-4],[R,b-curve],[R,b+1],[x,b+1]],s.edge);
  p([[x+2,b-2],[L,y+3],[E,y+2],[R-2,b-2]],s.roof);
  p([[E,y+2],[R-2,b-2],[mid,b-2],[mid,y+3]],s.shade);
  r(L,y+1,Math.max(1,E-L),1,s.trim);
  r(x,b-4,2,4,s.edge);r(R-2,b-4,2,4,s.edge);
  r(x,b-4,2,1,s.trim);r(R-2,b-4,2,1,s.trim);
  for(let j=y+5;j<b-2;j+=3){const q=Math.max(3,Math.floor((b-j)*w/(h*4)));r(x+q,j,Math.max(1,mid-x-q),1,s.hi);}
  r(x+1,b-1,w-2,1,s.hi);
  for(let u=x+2;u<R-2;u+=4)r(u,b-1,2,1,s.trim);
 };
 const post=(x,y,h)=>{r(x,y,3,h,s.edge);r(x+1,y,1,h,s.trim);};
 const sign=(x,y,w=12)=>{r(x,y,w,5,s.edge);r(x+1,y+1,w-2,3,s.trim);r(x+3,y+2,w-6,1,s.roof);};
 const crate=(x,y)=>{r(x,y,6,6,wood);r(x+1,y+1,4,4,s.stone);r(x+1,y+1,4,1,s.trim);r(x+2,y+2,1,3,wood);};
 const lantern=(x,y)=>{r(x,y,3,5,s.edge);r(x+1,y+1,1,3,warm);};
 // Named residences: bespoke silhouettes, still one atlas slot each.
 if(master){
  if(master.id<=4){
   if(t===0){ // Power: tall double-eaved martial hall and red pillars.
    box(4,18,24,23);roof(0,10,32,14);box(10,8,12,8);roof(6,1,20,10);
    post(4,24,16);post(25,24,16);window(8,28,4,7,true);window(20,28,4,7,true);
    sign(10,24);door(12,30);r(14,3,4,3,s.trim);
   }else if(t===1){ // Control: three-tier study pavilion with a moon screen.
    box(7,21,18,20);roof(1,13,30,11);box(10,11,12,7);roof(5,6,22,9);roof(9,0,14,8);
    post(5,24,16);post(24,24,16);r(7,28,6,8,s.edge);r(8,29,4,6,s.wall);r(9,30,2,4,s.trim);
    r(19,28,6,8,s.edge);r(20,29,4,6,s.wall);r(21,30,2,4,s.trim);door(12,30);
   }else if(t===2){ // Cooperation: raised guild lodge with a deck and crane.
    box(2,19,27,18);roof(0,10,32,12);box(8,7,14,9);roof(5,1,21,9);
    r(1,36,30,4,wood);for(const x of [4,25])post(x,38,3);
    window(5,25,6,6);window(21,25,6,6);door(12,26,8,11);
    r(2,3,2,10,s.edge);r(4,3,5,3,s.trim);crate(3,34);crate(23,34);
   }else{ // Competition: fortified record hall, tower and gold standard.
    box(4,17,24,24);box(10,7,12,18,s.shade);roof(8,2,16,8,3);
    for(const x of [8,14,20])r(x,0,3,5,s.edge);
    roof(1,15,30,8,3);post(3,22,18);post(26,22,18);door(11,28,10,13);
    window(7,26,3,7,true);window(22,26,3,7,true);r(24,4,1,10,s.trim);r(25,4,6,5,s.roof);
   }
   // The deliberate double door is kept at the same interaction point.
   r(11,29,10,12,s.edge);r(12,30,8,10,wood);r(12,30,8,1,s.trim);
   for(const x of [12,17]){
    r(x,31,3,4,s.edge);r(x+1,31,2,2,glass);r(x,36,3,3,s.shade);
   }
   r(15,31,1,9,s.edge);r(14,36,1,1,s.trim);r(17,36,1,1,s.trim);
   steps();return;
  }
  if(master.id===5){ // He: open tackle emporium, roofed stall and stock loft.
   box(4,13,24,28);roof(1,4,30,13);window(12,18,8,5,true);
   r(1,23,30,4,s.edge);for(let i=0;i<7;i++)r(2+i*4,23,4,3,i%2?s.trim:s.roof);
   post(3,27,12);post(26,27,12);r(6,29,20,10,s.edge);r(7,34,18,5,wood);crate(3,34);crate(24,34);r(10,31,12,1,s.stone);
  }else if(master.id===6){ // Beiming: secluded narrow observatory and moon arch.
   box(9,16,14,25);roof(4,9,24,12);box(12,5,8,9);roof(8,1,16,7);
   window(13,18,6,7);door(12,29);post(5,27,14);post(24,27,14);
   p([[3,28],[6,23],[10,21],[22,21],[26,23],[29,28],[26,29],[23,25],[9,25],[6,29]],s.stone);
  }else if(master.id===7){ // Ji: asymmetrical voyage workshop, chart window.
   box(2,21,27,20);roof(0,12,32,12,2);box(4,8,10,14);roof(2,3,14,8,2);
   window(5,12,7,6);window(17,27,9,7);door(7,30,8,11);crate(23,35);
   r(27,2,2,21,wood);r(22,3,9,2,s.edge);r(22,5,1,8,s.trim);
  }else{ // Diao: rival's trophy lodge with a tall side tower.
   box(2,19,28,22);box(20,5,10,18);roof(18,0,14,8,3);roof(0,13,25,10,3);
   door(10,29,9,12);window(23,11,4,7,true);
   r(3,26,6,8,s.edge);r(4,27,4,4,s.trim);r(5,31,2,2,s.trim);r(4,33,4,1,s.trim);
   r(24,24,3,13,s.edge);r(25,24,1,8,s.trim);
  }
  steps();return;
 }
 // Ordinary plots use the same role catalog as the starter village.
 const tile=(x,y,w,h,roof=s.roof,glaze=s.hi)=>paintTiledRoof(r,x,y,w,h,[roof,glaze,s.edge,s.trim]);
 const windowBox=(x,y)=>{
  r(x,y,7,5,s.edge);r(x+1,y+1,5,3,wood);r(x,y+1,7,2,'#39634a');
  r(x+1,y,2,2,'#ffcd5b');r(x+4,y,2,2,'#ff8c50');
 };
 if(job===0){ // Local exchange with a striped canvas shade.
  box(2,14,28,27);tile(0,2,32,14);
  r(9,11,14,9,s.edge);r(10,12,12,7,s.trim);
  p([[11,15],[14,13],[17,13],[19,15],[21,13],[21,18],[19,16],[15,18],[11,16]],s.roof);
  r(1,21,30,7,s.edge);
  for(let i=0;i<7;i++){
   const x=2+i*4;
   r(x,22,4,4,i%2?'#ffebbf':s.hi);r(x,26,4,2,i%2?s.trim:s.roof);
  }
  post(2,28,12);post(27,28,12);r(6,29,20,10,s.edge);r(5,35,22,5,wood);
  r(5,34,22,2,s.trim);r(8,32,5,2,'#b8e8e4');r(18,32,6,2,'#ed8e57');
 }else if(job===1){ // forge and rod workshop
  box(3,24,26,17,s.shade);r(22,6,6,20,s.edge);r(23,7,4,17,s.stone);
  for(let y=9;y<23;y+=4)r(23,y,4,1,s.shade);
  r(21,5,8,3,s.edge);roof(1,16,30,11);window(6,30,6,7,true);
  door(14,29,9,12);r(2,38,7,3,ink);r(3,36,5,2,s.stone);
 }else if(job===2){ // inn: two floors and balcony
  box(4,14,24,27);roof(0,6,32,12);window(7,20,6,6,true);window(19,20,6,6,true);
  r(3,27,26,2,wood);for(let x=4;x<29;x+=4)r(x,24,1,4,s.edge);
  window(6,31,5,6,true);window(21,31,5,6,true);door(12,30);lantern(9,28);lantern(20,28);
 }else if(job===3){ // watch and harbor office
  box(2,24,28,17);box(19,8,10,19,s.shade);roof(17,1,15,10);roof(0,17,24,10);
  window(22,12,4,6);window(5,30,5,6);door(12,29);r(27,1,1,10,wood);r(28,1,4,4,s.trim);
 }else if(job===4){ // Deep eaves and tall lattice screens.
  box(3,15,26,26);tile(0,3,32,15);
  for(const x of [5,21]){
   window(x,22,6,12);r(x+1,27,4,1,s.trim);windowBox(x,35);
  }
  door(11,24,10,17);post(2,20,21);post(27,20,21);
 }else if(job===5){ // Timber work shed with chimney and broad double doors.
  box(2,17,28,24,s.shade);
  r(21,2,6,14,s.edge);r(22,3,4,12,wood);r(20,1,8,3,s.edge);r(21,1,6,1,s.trim);
  tile(0,7,32,12,'#874638','#c46c40');
  r(8,23,16,18,s.edge);r(9,24,14,16,wood);r(15,24,2,16,s.trim);
  for(let n=0;n<13;n++){
   r(10+n,25+n,1,2,s.trim);r(22-n,25+n,1,2,s.trim);
  }
  crate(1,35);crate(25,35);
 }else if(job===7){ // Glazed courtyard house with a high lantern window.
  box(3,14,26,27);tile(0,5,32,12);
  box(10,7,12,11);tile(8,1,16,6);window(13,10,6,7,true);
  door(11,24,10,17);window(5,22,6,10);window(21,22,6,10);
  windowBox(4,35);windowBox(21,35);
 }else if(job===8){ // Boathouse with projecting porch and rolled screens.
  box(3,15,26,25);tile(0,5,32,13,'#425572','#8494a7');
  for(const x of [5,21]){window(x,24,6,9);crate(x,35);}
  door(11,23,10,18);
  for(const x of [2,27])post(x,21,20);
  r(1,19,30,6,s.edge);
  for(let u=2;u<30;u+=4){r(u,20,4,4,u%8===2?s.hi:'#ffefd4');r(u,23,4,2,u%8===2?s.roof:s.trim);}
 }else{ // Fisher's cottage with a stepped, front-facing gable.
  box(4,13,24,28);tile(0,3,32,15);
  p([[4,21],[16,6],[28,21]],s.edge);p([[7,20],[16,9],[25,20]],s.wall);
  window(13,13,6,6,true);r(4,20,24,2,s.trim);
  window(6,25,5,8);window(21,25,5,8);door(11,24,10,17);
  windowBox(3,35);windowBox(22,35);
 }
 steps();
}
// Three deliberately different silhouettes for each school biome. The
// common root datum (16,42) is used by the chunk vegetation index.
export function paintSchoolTree(r,p,t,v=0){
 const trunk=t===1?'#346954':'#754334',hi='#b59a65',lean=[-3,1,3][v],cx=16+lean;
 r(12,40,8,3,'#5a694d');
 if(t===1){ // bamboo: sparse young shoots, dense grove, or tall split clump
  const stems=[[[10,29],[19,37],[25,24]],[[5,28],[12,37],[19,33],[26,30]],[[8,39],[15,29],[23,38]]][v];
  for(const [x,h] of stems){
   const y=42-h;
   r(x,y,2,h,trunk);r(x,y,1,h,'#c4df6d');
   for(let k=y+3;k<39;k+=6)r(Math.max(0,x-1),k,3,1,'#4c7255');
   for(let k=y+3;k<31;k+=8){
    p([[x,k],[Math.max(0,x-7),k-4],[Math.max(0,x-4),k+1],[x,k+3]],'#225954');
    p([[x+1,k+2],[Math.min(32,x+7),k-2],[Math.min(32,x+5),k+4]],'#8fc452');
   }
  }
  r(14,38,4,4,trunk);
  for(const [x,h] of stems){
   const y=42-h;
   p([[x,y+1],[x+4,y-2],[x+2,y+3],[x,y+4]],'#9bd967');
   r(x,y,2,1,'#367652');r(x-2,y+4,3,1,'#77bf66');
  }
 }else if(t===2){
  paintPalm(r,p,v);
 }else if(t===0&&v!==1){ // autumn deciduous trees with layered leaf masses
  const leaves=['#653630','#994237','#bd4b24','#e56e29','#ffad42','#ffe16b'];
  p([[12,42],[13,25],[cx-5,17],[cx-2,16],[17,27],[20,42]],'#61373a');
  r(14,30,2,10,hi);
  const masses=v===0?[[3,18],[15,19],[0,11],[16,8],[8,2],[7,15]]:[[0,8],[13,4],[16,17],[4,19],[2,13],[11,10]];
  for(const [x,y] of masses)crown(r,x,y,16,15,leaves,y<=15);
 }else{
  const leaves=t===0?['#374b36','#466344','#557d43','#7d9c46','#bdbd5a','#f3d777']:['#1e3942','#205351','#296c61','#398274','#7ab39b','#cae2b3'];
  r(14,20,4,22,trunk);r(15,30,1,10,hi);
  paintPine(r,p,16+(v===2?1:0),v===1?5:0,[26,32,30][v],v===1?30:35,leaves);
 }
}
export const SCHOOL_FEATURES=['dragon','drum','dummy','forge','anvil','gate','weapon','lantern','pagoda','incense','zenstone','moonarch','nets','crates','barrels','workbench','crane','spire','trophy','ribs','scoreboard','stormgate','banner'];
function feature(r,p,k,t){
 const s=styles[t];r(3,40,26,3,'#526c5a');
 if(k==='dragon'){ // crouching carved dragon and plinth
  r(3,34,26,8,s.edge);r(5,34,22,4,s.stone);p([[5,34],[5,27],[10,23],[15,25],[21,18],[20,11],[25,8],[29,12],[28,18],[24,20],[24,27],[19,33]],ink);
  p([[7,31],[7,27],[11,25],[16,27],[23,19],[22,12],[25,10],[27,13],[25,19],[22,26],[18,31]],'#bba77f');r(25,13,2,1,'#f4df94');r(24,7,2,4,s.trim);r(10,23,4,2,s.trim);r(18,29,6,4,s.stone);
 }else if(k==='gate'||k==='stormgate'){
  r(4,15,4,26,s.edge);r(24,15,4,26,s.edge);r(5,17,2,23,s.roof);r(25,17,2,23,s.roof);
  p([[1,17],[5,10],[10,12],[16,5],[22,12],[27,10],[31,17]],s.edge);p([[3,15],[11,13],[16,7],[21,13],[29,15]],s.roof);r(1,17,30,2,s.trim);r(12,19,8,5,s.trim);r(14,20,4,3,s.roof);r(2,38,8,3,s.stone);r(22,38,8,3,s.stone);
 }else if(k==='dummy'){r(13,8,6,32,wood);r(8,14,16,3,s.edge);r(5,18,22,5,s.trim);r(6,19,4,3,s.roof);r(22,19,4,3,s.roof);r(10,10,12,11,s.trim);r(13,12,6,5,wood);r(10,27,12,6,s.roof);r(5,38,22,3,s.stone);}
 else if(k==='drum'){r(6,24,4,17,wood);r(22,24,4,17,wood);p([[4,16],[9,10],[23,10],[28,16],[28,28],[23,34],[9,34],[4,28]],s.edge);p([[6,16],[10,12],[22,12],[26,16],[26,28],[22,32],[10,32],[6,28]],s.roof);r(7,17,18,2,s.trim);r(7,27,18,2,s.trim);r(13,21,6,3,s.trim);}
 else if(k==='forge'){r(3,23,26,18,s.edge);r(6,25,20,14,s.stone);r(11,29,10,10,'#5a342c');r(13,32,6,5,'#e2783d');r(15,34,3,3,'#f5c56b');r(20,9,7,17,s.shade);r(18,8,11,3,s.edge);r(4,21,24,3,s.roof);}
 else if(k==='anvil'){r(5,31,22,10,wood);r(8,27,16,5,s.edge);p([[2,20],[30,20],[25,25],[20,26],[20,31],[12,31],[12,26],[5,25]],'#606d70');r(4,20,24,2,'#a6b6b0');}
 else if(k==='weapon'){r(4,13,3,27,wood);r(25,13,3,27,wood);r(4,20,24,2,wood);for(let x=9;x<25;x+=5){r(x,7,2,31,s.trim);r(x-1,7,4,10,s.stone);r(x,9,1,7,'#e6dfc8');}}
 else if(k==='lantern'||k==='banner'){r(14,8,3,33,wood);r(10,38,11,4,s.stone);r(9,7,15,3,s.edge);if(k==='lantern'){r(9,11,13,13,s.edge);r(10,12,11,11,t===0?'#d45642':'#c4b471');r(12,13,2,9,s.trim);r(8,24,15,2,s.trim);r(14,26,2,4,s.roof);}else{r(16,9,13,2,s.trim);}}
 else if(k==='pagoda'){r(8,26,16,15,s.stone);for(const [y,w] of [[6,9],[15,19],[24,29]]){const x=(32-w)>>1;p([[x,y+5],[x+4,y+2],[16,y-3],[x+w-4,y+2],[x+w,y+5]],s.edge);r(x+1,y+4,w-2,2,s.roof);r(x+2,y+5,w-4,1,s.hi);r(13,y+6,6,4,s.wall);}r(12,33,8,8,s.edge);}
 else if(k==='incense'){r(8,35,16,6,s.stone);r(11,23,10,12,s.edge);p([[4,22],[10,17],[22,17],[28,22],[24,28],[8,28]],s.roof);r(10,20,12,3,s.trim);r(14,12,1,9,s.trim);r(18,11,1,10,s.trim);r(14,11,1,1,'#deaf6d');r(18,10,1,1,'#deaf6d');}
 else if(k==='zenstone'||k==='spire'){const z=k==='spire'?5:17;p([[2,40],[4,29],[11,24],[13,z],[17,z+2],[22,22],[26,27],[31,40]],s.edge);p([[4,39],[7,29],[13,24],[15,z+2],[17,z+4],[21,26],[25,31],[28,39]],s.stone);p([[8,30],[15,z+2],[17,z+4],[15,27],[12,33]],s.hi);r(8,37,8,1,s.shade);}
 else if(k==='moonarch'){for(let y=8;y<39;y++){const v=y-24,outer=Math.sqrt(Math.max(0,16*16-v*v)),inner=Math.sqrt(Math.max(0,10*10-v*v));const a=Math.floor(outer),b=Math.ceil(inner);if(a>b){r(16-a,y,a-b,1,s.edge);r(16+b,y,a-b,1,s.edge);r(17-a,y,Math.max(0,a-b-1),1,s.stone);r(16+b,y,Math.max(0,a-b-1),1,s.stone);}}r(3,38,26,3,s.stone);}
 else if(k==='nets'){r(3,13,3,28,wood);r(26,13,3,28,wood);r(3,14,26,2,s.trim);for(let x=6;x<28;x+=5)for(let y=17;y<35;y+=5){r(x,y,1,4,s.trim);r(x,y,5,1,s.trim);}r(7,35,18,3,s.roof);}
 else if(k==='crates'||k==='barrels'){for(const [x,y] of [[3,25],[17,27],[9,15]]){r(x,y,12,13,s.edge);r(x+1,y+1,10,11,wood);r(x+2,y+2,8,2,s.trim);r(x+1,y+8,10,1,s.trim);if(k==='crates')r(x+5,y+3,1,9,s.trim);else r(x+2,y+5,8,2,s.shade);}}
 else if(k==='workbench'){r(4,28,3,12,wood);r(25,28,3,12,wood);r(1,23,30,6,s.edge);r(2,23,28,3,s.trim);r(5,19,17,2,s.stone);r(6,17,2,6,s.edge);r(23,17,5,6,s.roof);}
 else if(k==='crane'){r(5,8,5,33,wood);r(6,8,2,30,s.trim);r(5,8,24,4,s.edge);r(7,8,21,2,s.trim);for(let a=0;a<12;a++)r(10+a,21-a,2,2,wood);r(26,12,1,17,s.trim);r(24,28,5,3,s.edge);r(18,31,12,10,wood);r(19,32,10,2,s.trim);}
 else if(k==='trophy'){r(4,33,24,8,s.edge);r(6,33,20,3,s.stone);p([[4,30],[8,12],[16,8],[24,12],[28,30],[23,33],[9,33]],s.stone);p([[8,27],[12,16],[20,16],[24,27],[20,30],[12,30]],s.edge);r(10,12,4,4,s.trim);r(18,12,4,4,s.trim);r(13,21,6,2,'#e8d9b0');}
 else if(k==='ribs'){for(let y=7;y<40;y++){const u=y-23,w=Math.floor(12*Math.sqrt(Math.max(0,1-u*u/256)));if(w>0){r(15-w,y,3,1,'#d0cbb1');r(15+w,y,3,1,'#e1d9bd');}}r(4,38,24,3,s.stone);r(15,12,2,24,'#a6a18e');}
 else if(k==='scoreboard'){r(3,16,3,25,wood);r(26,16,3,25,wood);r(1,9,30,25,s.edge);r(3,11,26,21,s.roof);r(4,12,24,3,s.trim);for(let j=0;j<4;j++){r(5,17+j*3,4,1,s.trim);r(12,17+j*3,12-j*2,1,s.wall);}}
}
// Connected pond: only exposed banks receive a rim. World-space ripples
// continue across cells and chunk boundaries; the collision mask is unchanged.
export function paintConnectedPond(r,x,y,seed,connected,stone){
  const n=connected(x,y-1),s=connected(x,y+1),w=connected(x-1,y),e=connected(x+1,y);
  const nw=n&&w&&!connected(x-1,y-1),ne=n&&e&&!connected(x+1,y-1),sw=s&&w&&!connected(x-1,y+1),se=s&&e&&!connected(x+1,y+1);
  const distance=(u,v)=>Math.min(n?64:v,s?64:32-v,w?64:u,e?64:32-u,nw?Math.hypot(u,v):64,ne?Math.hypot(32-u,v):64,sw?Math.hypot(u,32-v):64,se?Math.hypot(32-u,32-v):64);
  for(let v=0;v<32;v+=2){
    let start=0,prev='';
    for(let u=0;u<=32;u+=2){
      let color='';
      if(u<32){
        const d=distance(u+1,v+1),X=x*32+u,Y=y*32+v,phase=(Math.imul(Math.floor(Y/12)+7,17)>>>0)%47;
        color=d<2?stone:d<5?'#416b68':d<9?'#527f7b':Y%12<2&&(X+phase)%47<10?'#85b3a4':'#609b91';
      }
      if(color!==prev){if(prev)r(start,v,u-start,2,prev);start=u;prev=color;}
    }
  }
  if(seed%5===0&&distance(16,16)>10){
    r(11,15,9,5,'#497c58');r(12,14,6,2,'#82ad74');r(15,15,2,2,'#e5c4be');r(16,18,3,1,'#385f4e');
  }
}
// Material footprints for scenery; rasterized once per cached terrain chunk.
export function paintGroundPatch(r,cx,cy,rx,ry,colors,seed){
 for(let v=-ry;v<=ry;v++){
  const half=Math.floor(rx*Math.sqrt(Math.max(0,1-(v/(ry+.5))**2)));
  const left=Math.max(0,cx-half),right=Math.min(32,cx+half+1),y=cy+v;
  if(right<=left||y<0||y>=32)continue;
  r(left,y,right-left,1,colors[0]);
  if(right-left>4&&Math.abs(v)<ry)r(left+2,y,right-left-4,1,colors[1]);
 }
 for(let j=0;j<5;j++){
  const u=((seed>>>((j*5)%25))%rx)-Math.floor(rx/2),v=((seed>>>((j*3+7)%25))%ry)-Math.floor(ry/2);
  const x=cx+u,y=cy+v;
  if(x>=0&&x+2<=32&&y>=0&&y<32)r(x,y,2,1,colors[2]);
 }
}
const gardenSoils=[['#9d8955','#b6a06a','#d1bb7e'],['#678f7a','#819b79','#b2c795'],['#548b5c','#72945c','#a1b877'],['#53665e','#708174','#a1a796']];
// Two extra pixels of dark edging on either side meet the 20px road.
export function paintPlazaApproach(r,side,style){
  for(const [inset,c] of [[-2,style.edge],[2,style.path],[4,style.stone]]){
    const lo=8+inset,wide=16-2*inset;
    if(side==='n'){r(lo,0,wide,10,c);r(lo-2,8,wide+4,4,c);}
    else if(side==='s'){r(lo,22,wide,10,c);r(lo-2,20,wide+4,4,c);}
    else if(side==='w'){r(0,lo,10,wide,c);r(8,lo-2,4,wide+4,c);}
    else if(side==='e'){r(22,lo,10,wide,c);r(20,lo-2,4,wide+4,c);}
  }
}
// One world-space field for each island: the palette and leaf litter
// change with the biome, and the tonal bands run across tile boundaries.
const turf=[
 ['#bc8443','#cf9951','#dba954','#e4b461','#f5c778'],
 ['#529374','#5caa7f','#69b589','#75bf8d','#92d18f'],
 ['#459655','#52a95f','#64b966','#72c269','#89ce73'],
 ['#406368','#4b7373','#527e7b','#5b837a','#6b9382']
];
export function paintSchoolTurf(g,sx,sy,x,y,t,seed){
 const c=turf[t];
 for(let v=0;v<32;v+=4){
  const Y=y*32+v,b=.5*Math.sin(Y/47)+.4*Math.sin(Y/23);
  let start=0,old=-1;
  for(let u=0;u<=32;u+=4){
   const X=x*32+u,n=b+.65*Math.sin(X/43+Y/91)+.38*Math.cos(X/17-Y/22);
   const k=u===32?-1:Math.min(4,Math.max(0,Math.round(2+n)));
   if(k!==old){if(old>=0){g.fillStyle=c[old];g.fillRect(sx+start,sy+v,u-start,4);}start=u;old=k;}
  }
 }
 g.fillStyle='#223e492b';
 for(let i=0;i<3;i++)g.fillRect(sx+3+(seed+i*13)%26,sy+3+((seed>>>9)+i*9)%25,2,1);
}
const paving=[
 ['#c88750','#dc9b61','#ebad72','#f8c681'],
 ['#719f86','#a3c0a0','#b8d2b0','#d7dcb8'],
 ['#997640','#bb8e50','#cc9f56','#e9bb6b'],
 ['#445f67','#637e87','#759095','#92a4a6']
];
function paintSchoolRoad(r,t,x,y,N,S,W,E){
 const colors=paving[t];
 // Distance to the active spokes rounds dead ends and bends. Block
 // courses run through junctions without a new border at every turn.
 for(let v=0;v<32;v+=2){
  let old=-1,start=0;
  for(let u=0;u<=32;u+=2){
   let color=-1;
   if(u<32){
    const a=u-15,b=v-15,d=Math.min(Math.hypot(a,b),(W&&a<0)||(E&&a>0)?Math.abs(b):32,(N&&b<0)||(S&&b>0)?Math.abs(a):32),X=x*32+u,Y=y*32+v;
    if(d<=9){
     const seam=Y%10===0||(X+6*(Math.floor(Y/10)%2))%16===0;
     color=d===9?0:d>6||seam?1:(X*3+Y)%26<12?2:3;
    }
   }
   if(color!==old){if(old>=0)r(start,v,u-start,2,colors[old]);start=u;old=color;}
  }
 }
}
export function paintSchoolGround(g,sx,sy,x,y,region,seed){
 const i=region.island,t=i.theme,s=styles[t],dx=x-i.cx,dy=y-i.cy;
 const r=(a,b,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+a,sy+b,w,h);};
 if(region.kind==='road'){
  if(region.plaza){
   for(let v=0;v<32;v+=2)for(let u=0;u<32;u+=2){
    const a=dx*32+u-15,b=dy*32+v-15,d=Math.hypot(a,b);let c=s.path;
    if(t===0){const border=Math.max(Math.abs(a),Math.abs(b));if(border>100||border>86&&border<91)c=s.trim;else if(d<61&&d>56)c=s.trim;else if(d<52){const body=(a+6)**2/1024+b**2/400;
      if((a+24)**2+(b+4)**2<10)c=s.edge;
      else if(body<1||a>=19&&a<40&&Math.abs(b)<(a-15)*.82||a>-12&&a<8&&b<-15&&b>-26-a*.6)c=s.trim;
      else c='#7c3433';}}
    else if(t===1){if(d<87){let side=a<0;if(Math.hypot(a,b+43)<43)side=false;if(Math.hypot(a,b-43)<43)side=true;if(Math.hypot(a,b+43)<11)side=true;if(Math.hypot(a,b-43)<11)side=false;c=side?'#405b59':'#e5e2ca';}else if(d<92)c=s.edge;else if(d<100)c=s.trim;}
    else if(t===2){if(Math.abs(a)%36<3||Math.abs(b)%36<3)c=s.edge;else if(Math.abs(a)<8||Math.abs(b)<8||Math.abs(a-b)<4||Math.abs(a+b)<4)c=s.trim;else if(d<65&&d>59)c=s.roof;}
    else {const border=Math.max(Math.abs(a),Math.abs(b));if(border>100||d<81&&d>76)c=s.trim;else if(Math.abs(a-(b<0?b*.45+22:b*.45-22))<9&&Math.abs(b)<71||Math.abs(b)<7&&Math.abs(a)<26)c=s.trim;else if(d<76)c='#485969';}
    // Course joints and gold corner inlays set the central crest
    // into a paved square with a continuous, world-aligned border.
    const border=Math.max(Math.abs(a),Math.abs(b)),corner=Math.min(Math.abs(a),Math.abs(b));
    if(border>103)c=s.edge;
    else if(border>99)c=s.trim;
    else if(corner>=81&&Math.abs(Math.abs(a)-91)+Math.abs(Math.abs(b)-91)<=10)c=corner>=89&&border<=93?s.trim:s.edge;
    r(u,v,2,2,c);
    if((b+111)%14===0||(a+111+12*(Math.floor((b+111)/14)%2))%24===0)r(u,v,2,2,'#25394521');
   }
   for(const [side,a,b] of [['n',0,-1],['s',0,1],['w',-1,0],['e',1,0]]){
    const neighbor=centralCell(x+a,y+b);
    if(neighbor?.island===i&&['road','pier'].includes(neighbor.kind)&&!neighbor.plaza)paintPlazaApproach(r,side,s);
   }
  }else{
   const path=(a,b)=>{const c=centralCell(a,b);return c?.island===i&&['road','pier'].includes(c.kind);};
   const N=path(x,y-1)||centralCell(x,y-1)?.kind==='home',S=path(x,y+1),W=path(x-1,y),E=path(x+1,y);
   paintSchoolRoad(r,t,x,y,N,S,W,E);
  }
 }else if(region.kind==='home'){
  // Footings blend with soil and the doorstep matches the south road.
  paintGroundPatch(r,16,24,15,7,[s.shade,s.stone,s.path],seed);
  paintSchoolRoad(r,t,x,y,false,true,false,false);
 }else if(region.kind==='tree'){
  paintGroundPatch(r,16,25,11,5,gardenSoils[t],seed);
  r(11,24,4,1,'#705e48');r(17,26,4,1,'#705e48');
 }else if(region.kind==='feature'&&region.feature==='pond'){
  paintConnectedPond(r,x,y,seed,(a,b)=>{const c=centralCell(a,b);return c?.island===i&&c.feature==='pond';},s.stone);
 }else if(region.kind==='feature'){
  const work=['nets','crates','barrels','workbench','crane','forge','anvil','dummy','weapon'].includes(region.feature);
  const small=['lantern','banner'].includes(region.feature);
  const natural=['zenstone','spire','ribs'].includes(region.feature);
  const colors=natural?gardenSoils[t]:work?[s.shade,s.wall,s.edge]:[s.edge,s.stone,s.trim];
  paintGroundPatch(r,16,25,small?7:14,small?3:6,colors,seed);
 }else if(region.kind==='land'&&!region.height){
  // Small irregular clusters instead of stamped full-cell rectangles.
  const col=t===0?'#c6ae72':t===1?'#aab99c':t===2?'#9fc17b':'#99a69d';
  if(seed%3===0){
   const a=5+seed%22,b=4+(seed>>>8)%24;
   r(a,b,4,1,col);r(a+2,b-2,2,1,s.trim);
  }
 }
}
export function createSchoolArt(){
 const atlas=Object.assign(document.createElement('canvas'),{width:512,height:512}),g=atlas.getContext('2d');
 let slot=0;const bake=(paint)=>{const x=(slot%16)*32,y=Math.floor(slot++/16)*48;const r=(a,b,w,h,c)=>{const l=Math.max(0,a),t=Math.max(0,b),rr=Math.min(32,a+w),bb=Math.min(48,b+h);if(rr<=l||bb<=t)return;g.fillStyle=c;g.fillRect(x+l,y+t,rr-l,bb-t);};paint(r,(pts,c)=>rasterPoly(r,pts,c));return {x,y,w:32,h:48};};
 const houses=styles.map((s,t)=>Array.from({length:9},(_,j)=>bake((r,p)=>paintSchoolHouse(r,p,t,j))));
 const residences=new Map(NPCS.map(m=>[m.id,bake((r,p)=>paintSchoolHouse(r,p,CENTRAL_ISLANDS.find(i=>i.id===m.island).theme,0,m))]));
 const trees=styles.map((s,t)=>Array.from({length:3},(_,v)=>bake((r,p)=>paintSchoolTree(r,p,t,v))));
 const props=styles.map((s,t)=>Object.fromEntries([...new Set(CENTRAL_ISLANDS[t].features.map(a=>a[2]))].filter(k=>k!=='pond').map(k=>[k,bake((r,p)=>feature(r,p,k,t))])));
 if(slot>128)throw Error('School atlas overflow');
 const ocean=createOceanArt(atlas,g,Math.ceil(slot/16)*48);
 const draw=(ctx,s,x,y)=>ctx.drawImage(atlas,s.x,s.y,s.w,s.h,x,y-16,s.w,s.h);
 return {ocean,house:(ctx,t,j,x,y,master=null,w,h)=>{
  const s=residences.get(master?.id)??houses[t][j]??houses[t][0];
  if(w&&h)ctx.drawImage(atlas,s.x,s.y,s.w,s.h,x,y,w,h);
  else draw(ctx,s,x,y);
 },tree:(ctx,t,x,y,v=0,w=32,h=48,wind=null)=>{const s=trees[t][v]??trees[t][0];if(wind===null)ctx.drawImage(atlas,s.x,s.y,s.w,s.h,x,y,w,h);else drawWindTree(ctx,atlas,s,x,y,w,h,wind);},feature:(ctx,t,k,x,y,now=0,seed=0,wind=.5)=>{const s=props[t][k];if(s){draw(ctx,s,x,y);if(k==='banner')paintFlag(ctx,x+17,y-6,now,seed,wind,styles[t].roof,styles[t].trim,true);if(k==='forge'){const f=Math.floor(now/170+seed%7)%3;ctx.fillStyle='#f2bd65';ctx.fillRect(x+14,y+17-f,3,3+f);ctx.fillStyle='#ed8c49';ctx.fillRect(x+18,y+19-f,1,2);}}},slots:slot};
}
