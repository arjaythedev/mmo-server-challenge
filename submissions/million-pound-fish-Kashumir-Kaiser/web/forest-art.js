// All crowns share the same wind keyframes. Branches meet the unchanged
// root in each frame. Dark blue-green undersides read against bright turf.
export const FOREST_W=40,FOREST_H=52;
const woods=[
 ['#204c44','#297052','#408950','#69ac51','#a7ce60','#dfed88'],
 ['#1c4341','#235951','#2a765e','#3d9364','#77b66d','#bfd98a'],
 ['#1d4d49','#286b52','#398456','#64a752','#92bf4e','#d4e670']
];
const fruit=['#2d4c3e','#467244','#589046','#7eaa48','#abc953','#e6e993'];
// Scalloped leaf clusters, each with a shaded right rim and broken top light.
export function crown(r,x,y,w,h,c,lit=true){
 const q=Math.floor(w/3),a=Math.floor(h/3),b=Math.floor(h*.55);
 r(x+2,y+2,w-4,h-2,c[0]);r(x,y+a,w,h-a-2,c[0]);
 r(x+q,y,w-2*q,2,c[1]);r(x+2,y+1,w-5,h-3,c[1]);r(x+1,y+a,w-2,h-a-3,c[1]);
 r(x+1,y+a,w-4,b,c[2]);r(x+3,y+1,w-6,b,c[2]);r(x+q,y,w-2*q,b,c[2]);
 r(x+1,y+a,q+1,a,c[3]);r(x+q,y+1,q,a+1,c[3]);r(x+w-q-2,y+2,q-1,a,c[3]);
 if(lit){
  r(x+q,y,q,2,c[4]);r(x+2,y+a-1,q,2,c[4]);r(x+q,y,2,1,c[5]);
  r(x+1,y+a,2,1,c[5]);r(x+q+2,y+a+1,2,1,c[4]);
 }
 r(x+w-q,y+b+1,2,1,c[2]);r(x+2,y+h-3,2,2,c[1]);
}
export function paintPine(r,p,x,y,width,height,c=woods[1]){
 const levels=4,step=Math.floor(height/(levels+1));
 for(let i=levels-1;i>=0;i--){
  const top=y+step*i,bottom=top+step*2,w=Math.ceil(width*(i+1.7)/12),a=x-w,b=x+w;
  p([[x,top],[b-3,bottom-6],[b,bottom-3],[b-3,bottom-3],[b-1,bottom],[x+3,bottom-1],[x,bottom+1],[a+4,bottom-1],[a,bottom],[a+2,bottom-3],[a,bottom-3]],c[0]);
  p([[x,top+1],[b-2,bottom-4],[x+3,bottom-5],[x,bottom-2],[a+2,bottom-3]],c[1]);
  p([[x,top+2],[x+1,bottom-6],[a+4,bottom-5],[a+2,bottom-4]],c[2]);
  for(let j=0;j<3;j++){
   const u=x-Math.round((w-3)*(j+1)/3),v=top+3+Math.round((step*2-7)*(j+1)/3);
   r(u,v,3,2,c[3]);r(u-1,v+1,2,1,c[4]);r(x+j,v+1,2,1,c[2]);
  }
  r(x-1,top+2,2,3,c[4]);r(x-1,top+1,1,2,c[5]);
 }
}
export function paintForestTree(r,p,type,frame){
 const c=woods[type],bend=frame-1;
 p([[11,50],[16,44],[17,23],[22,23],[23,44],[29,50],[22,51],[16,51]],'#503c36');
 p([[14,49],[17,43],[18,26],[21,26],[20,45],[17,50]],'#946143');
 r(18,38,1,7,'#d99b5d');r(21,42,1,5,'#755039');r(15,48,2,1,'#ca814d');
 p([[18,36],[8,25],[10,22],[19,31],[28,19],[30,21],[22,37]],'#654133');
 if(type===1){
  r(18,16,4,31,'#5c4036');r(19,17,1,29,'#c58b51');
  paintPine(r,p,20+bend,1,38,40,c);return;
 }
 // Long aerial roots under the banyan; taller irregular crown on the oak.
 if(type===0){r(8,29,1,16,'#765132');r(30,30,1,11,'#785739');}
 const branches=type===0?
  [[1,18,18,15],[19,19,19,15],[9,20,20,16],[2,12,17,14],[21,11,16,15],[9,6,20,16],[5,18,15,12],[17,17,14,12],[13,5,12,10]]:
  [[5,23,15,14],[21,21,17,16],[13,22,15,16],[1,14,18,16],[21,11,16,15],[9,7,16,17],[14,1,15,15],[6,21,14,12],[16,17,15,14]];
 for(const [x,y,w,h] of branches)crown(r,x+bend,y,w,h,c,y<=18);
 for(const [x,y] of [[9,25],[16,31],[27,26],[22,33]]){r(x+bend,y,3,2,c[3]);r(x+bend,y,1,1,c[4]);}
}
export function paintGardenTree(r,p,type,frame,theme){
 const b=frame-1,c=type===1?fruit:woods[theme%3];
 p([[5,22],[8,18],[7,11],[11,11],[11,18],[14,22]],'#533f36');
 r(8,16,2,5,'#9e6542');r(8,19,1,2,'#dc995b');
 if(type===2){
  // Short pines use broad tiers so the tips stay solid at this scale.
  const a=9+b;
  for(let i=2;i>=0;i--){
   const w=4+i*2,y=1+i*4;
   p([[a,y],[a+w,y+7],[a+w-2,y+7],[a+w-1,y+9],[a,y+8],[a-w+2,y+9],[a-w+3,y+7],[a-w,y+7]],woods[1][0]);
   p([[a,y+1],[a+w-2,y+6],[a+1,y+5],[a,y+7],[a-w+2,y+6]],woods[1][2]);
   r(a-1,y+2,2,3,woods[1][3]);r(a-2,y+4,2,2,woods[1][4]);r(a-1,y+2,1,1,woods[1][5]);
  }
  return;
 }
 const top=type===1?4:1;
 crown(r,1+b,8,10,9,c,false);crown(r,8+b,7,10,10,c,false);
 crown(r,5+b,8,9,10,c,true);crown(r,2+b,top+2,10,9,c);crown(r,8+b,top+2,9,9,c);
 crown(r,6+b,top,9,8,c);
 if(type===1)for(const [x,y] of [[4,12],[11,10],[14,13],[8,14],[6,8]]){
  r(x+b,y,2,3,'#b64732');r(x+b,y,2,2,'#f08631');r(x+b,y,1,1,'#ffe584');
 }
}
