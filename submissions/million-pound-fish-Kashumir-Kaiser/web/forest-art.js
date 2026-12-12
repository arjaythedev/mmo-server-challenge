// Native 40x52 crowns with a fixed root and three wind frames.
// Distinct broad banyan, narrow ironwood, and irregular hardwood profiles.
export const FOREST_W=40,FOREST_H=52;
const colors=[['#344f3a','#466743','#5b804b','#799a5b','#9db777'],['#385b49','#49765b','#60906b','#80a780','#adc29a'],['#314e43','#40694c','#558353','#719b60','#a5bd76']];
export function paintForestTree(r,p,type,frame){
 const c=colors[type],bend=frame-1;
 const leaf=(x,y,w,h,accent=0)=>{
  const X=x+(y<29?bend:0);
  p([[X,y+(h*.55|0)],[X+2,y+2],[X+(w*.4|0),y],[X+w-4,y+1],[X+w-1,y+(h*.37|0)],[X+w,y+(h*.65|0)],[X+w-5,y+h],[X+4,y+h]],c[0]);
  p([[X+2,y+(h*.48|0)],[X+4,y+3],[X+(w*.4|0),y+2],[X+w-5,y+3],[X+w-3,y+(h*.45|0)],[X+w-7,y+h-2],[X+5,y+h-3]],c[1+accent]);
  const u=X+Math.floor(w*.27),v=y+3;r(u,v,Math.max(2,Math.floor(w*.24)),2,c[3]);r(u-2,v+3,3,1,c[4]);r(X+w-7,y+(h*.52|0),3,1,c[2]);
 };
 p([[12,50],[16,45],[17,23],[22,23],[23,44],[28,50],[22,51],[17,51]],'#5d503b');
 p([[16,48],[18,26],[20,25],[20,45],[17,50]],'#aa8559');r(21,32,2,15,'#775c40');r(18,38,1,7,'#c39c68');
 p([[18,35],[8,24],[9,21],[20,30],[27,19],[30,20],[23,35]],'#71593f');
 if(type===0){
  leaf(2,20,17,14);leaf(21,20,17,15);r(8,33,1,12,'#826b4a');r(30,33,1,11,'#826b4a');
  leaf(1,12,22,19);leaf(18,11,20,19,1);leaf(10,5,20,20,1);leaf(5,20,19,14,1);leaf(18,21,17,15);
 }else if(type===1){
  p([[17,48],[18,10],[20,4],[23,46],[23,50]],'#6a5843');r(19,19,1,29,'#b18b60');
  for(const [x,y,w,h] of [[10,28,21,10],[8,20,25,12],[11,13,20,12],[13,6,15,12],[16,1,9,11]])leaf(x,y,w,h,y%2);
 }else{
  leaf(4,25,15,12);leaf(23,22,15,15);leaf(2,14,20,17,1);leaf(19,13,19,19);leaf(9,7,20,18);leaf(14,1,17,18,1);leaf(11,22,17,14,1);
 }
}
