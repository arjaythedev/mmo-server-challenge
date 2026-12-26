// The badge is a hit target as well as a wayfinding symbol. Each symbol
// fits the same 11px field, so changing quest state never shifts the name.
const ink='#142839',paper='#fff0bf',gold='#f6b943';
export function serviceKind(n){
 if(n.specialist)return n.specialist.kind;
 if(n.master)return 'school';
 return ['market','rod','inn','ferry','head'][n.job]||'';
}
function emblem(g,x,y,kind){
 const r=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+u,y+v,w,h);};
 const quest=kind==='!'||kind==='?',rim=kind==='?'?'#7effc3':quest?'#ffcd46':'#ffd179';
 const base=quest?rim:kind==='inn'?'#a5474b':kind==='school'?'#78478a':kind==='market'?'#257363':'#2a5674';
 const c=quest?ink:paper;
 r(-9,-6,19,13,ink);r(-7,-8,15,17,ink);r(-5,-9,11,19,ink);
 r(-8,-5,17,11,rim);r(-6,-7,13,15,rim);r(-4,-8,9,17,rim);
 r(-7,-4,15,9,base);r(-5,-6,11,13,base);r(-3,-7,7,15,base);
 r(-5,-7,5,1,'#fff7ce');r(-7,-5,2,1,'#fff7ce');
 if(kind==='!'){
  r(-2,-5,5,4,c);r(-1,-1,3,3,c);r(-1,3,3,3,c);
 }else if(kind==='?'){
  r(-3,-5,6,2,c);r(-4,-4,2,3,c);r(2,-4,2,4,c);r(0,-1,3,2,c);r(-1,0,2,2,c);r(-1,3,3,3,c);
 }else if(kind==='ferry'||kind==='shipyard'){
  r(-1,-5,3,3,c);r(0,-4,1,1,base);r(0,-2,1,8,c);r(-3,-1,7,1,c);
  for(const s of [-1,1]){r(s*4,1,1,3,c);r(s*3,3,1,2,c);r(s*2,4,1,1,c);}
  r(-1,5,3,1,c);
 }else if(kind==='market'){
  r(-3,-4,7,2,c);r(-2,-2,5,1,gold);r(-3,0,7,5,c);r(-4,1,9,3,c);
  r(-1,0,3,4,gold);r(0,1,1,2,'#82532f');
 }else if(kind==='inn'){
  r(-5,0,8,4,c);r(-4,4,6,1,gold);r(3,0,3,1,c);r(5,1,1,2,c);r(3,3,2,1,c);
  for(const u of [-3,0]){r(u,-3,1,2,c);r(u+1,-5,1,2,c);}
 }else if(kind==='rod'||kind==='forge'){
  for(let i=0;i<7;i++)r(-4+i,3-i,2,2,gold);
  for(let i=0;i<6;i++)r(-1+i,-5+i,2,3,c);
 }else if(kind==='bait'||kind==='medicine'){
  r(-2,-5,5,1,gold);r(-1,-4,3,4,c);r(-3,-1,7,6,c);r(-4,1,9,3,c);
  r(-2,0,5,4,'#e25972');r(-1,1,1,1,c);
 }else if(kind==='school'){
  r(-5,-3,4,7,c);r(1,-3,4,7,c);r(-3,-2,1,5,gold);r(3,-2,1,5,gold);r(-1,4,3,1,gold);
 }else{
  r(-4,0,9,3,gold);r(-4,4,9,1,c);
  for(const u of [-4,0,4]){r(u,-2,1,3,gold);r(u-1,-3,3,2,c);}
  r(-1,-5,3,2,c);r(0,1,1,2,'#ed5362');
 }
}
export function createTownLabels(g){
 let cx,cy,actors;
 const plates=[];
 function begin(w,h,nearby){cx=w/2;cy=h/2;actors=nearby;plates.length=0;}
 function place(x,base,w,h,owner){
  for(const rise of owner&&base>owner.py?[0]:[0,12,24]){
   const y=base-rise;
   if(y<h||y>cy*2-h||x<w||x>cx*2-w)continue;
   if(Math.abs(x-cx)<w+10&&y+h>cy-23&&y-h<cy+3)continue;
   if(plates.some(b=>Math.abs(x-b.x)<w+b.w+2&&Math.abs(y-b.y)<h+b.h+2))continue;
   if(actors.some(n=>n!==owner&&Math.abs(x-n.px)<w+9&&y+h>n.py-22&&y-h<n.py+2))continue;
   plates.push({x,y,w,h});return y;
  }
  return null;
 }
 function draw(npc,marker){
  if(!npc.visible||npc.conversing!=null||npc.py>cy*2+7)return;
  const x=npc.px,distance=Math.hypot(x-cx,npc.py-cy);
  const badge=marker||npc.service;
  if(!badge&&distance>62)return;
  let name=distance<=122?npc.character.name:'';
  const y0=npc.py-(badge?36:npc.job===9||npc.job===10?26:30)-(npc.master?5:0);
  const box=badge?10:6;
  let w=name?Math.ceil(name.length*2.5)+(badge?13:4):10;
  let y=place(x,y0,w,box,npc);
  // If the player stands directly above a service, tuck the badge under
  // its feet with an upward pointer. Shrink to a medallion in dense crowds.
  if(y===null&&badge)y=place(x,npc.py+17,w,box,npc);
  if(y===null&&badge&&name){
   name='';w=10;
   y=place(x,y0,w,box,npc)??place(x,npc.py+17,w,box,npc);
  }
  // In a packed square, pin a compact emblem beside the shoulder. Never
  // cover either a nearby face or the player's own fishing controls.
  let px=x;
  if(y===null&&badge){
   for(const side of [-1,1]){
    px=x+side*23;
    y=place(px,npc.py-13,w,box,npc);
    if(y!==null)break;
   }
  }
  if(y===null)return;
  npc.plateX=px;npc.plateY=y;npc.plateHalf=w;npc.plateHeight=box;
  if(name){
   g.fillStyle=ink;g.fillRect(x-w,y-5,2*w,11);g.fillRect(x-w+1,y-6,2*w-2,13);
   if(badge){
    g.fillStyle=marker==='?'?'#7defc6':gold;
    g.fillRect(x-w+9,y-6,2*w-12,1);g.fillRect(x-w+9,y+6,2*w-12,1);
   }
   g.font='bold 8px monospace';g.textAlign='center';g.fillStyle=marker?'#ffe191':'#fff4d2';
   g.fillText(name,x+(badge?8:0),y+3);
  }
  if(badge){
   const bx=name?x-w+9:px;
   emblem(g,bx,y,badge);
   if(px!==x){
    const side=px>x?-1:1;
    g.fillStyle=ink;g.fillRect(px+side*10-1,y-2,3,5);
    g.fillStyle=gold;g.fillRect(px+side*10,y-1,1,3);return;
   }
   const tip=y<npc.py?1:-1;
   g.fillStyle=ink;g.fillRect(x-2,y+tip*7,5,2);g.fillRect(x-1,y+tip*9,3,2);
   g.fillStyle=marker==='?'?'#7affbb':gold;g.fillRect(x-1,y+tip*7,3,2);g.fillRect(x,y+tip*9,1,1);
  }
 }
 return {begin,place,draw};
}
