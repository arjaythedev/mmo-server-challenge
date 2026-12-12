// Native pixel facades: all walls and doors fit the original collision
// cell; only upper roofs/eaves extend beyond it. Foot stays at tile y+29.
export const LANDMARK_WIDTH=40,LANDMARK_HEIGHT=48,LANDMARK_FOOT=45,LANDMARK_X=-4,LANDMARK_Y=-16;
export const landmarkTheme=y=>y<290?1:y>=355?2:0;
const roofs=[['#a66550','#d3936b','#74483e'],['#647f50','#a3b57c','#435b45'],['#547a85','#92b2ae','#385661']];
const windows=[[[11,34],[28,34]],[[11,34]],[[10,23],[29,23],[10,36],[29,36]],[[20,12],[10,34],[29,34]],[[11,34],[28,34]],[],[[11,34],[28,34]]];
export function paintLandmark(r,p,job,theme=0){
 const dark='#514139',wood='#98734f',cream='#e8d6b0',glass='#638b8d';
 const wall=['#dfc5a0','#b3aea1','#e3bf90','#b5c4b9','#c9c6a3','#b09b78','#d8c8bd'][job];
 const box=(x,y,w,h,c=wall)=>{r(x,y,w,h,dark);r(x+1,y+1,w-2,h-2,c);r(x+1,y+1,1,h-2,cream);r(x+w-5,y+2,4,h-3,'#9f9179');r(x+1,y+h-3,w-2,2,wood);};
 const win=(x,y)=>{r(x-3,y-3,7,8,dark);r(x-2,y-2,5,5,glass);r(x-2,y-2,5,1,'#b4cebf');r(x,y-2,1,5,cream);r(x-4,y+4,9,1,wood);};
 const door=()=>{r(15,31,10,13,dark);r(16,32,8,11,wood);r(17,33,2,9,'#bc9b70');r(22,39,1,1,'#f0d699');};
 function gable(x,y,w,h,pal){
  const [c,hi,lo]=pal,mid=x+Math.floor(w*.43),b=y+h,R=x+w;
  p([[x,b-2],[mid,y],[R-8,y+3],[R,b],[R,b+3],[x,b+3]],lo);
  p([[x+2,b-2],[mid,y+1],[R-9,y+4],[R-2,b-1]],c);
  p([[mid,y+1],[R-9,y+4],[R-2,b-1],[mid+6,b-1]],lo);
  for(let v=y+5;v<b-1;v+=3){const l=x+Math.max(2,Math.ceil((mid-x)*(b-v)/h)),q=mid+Math.floor((v-y)*6/h);for(let u=l;u+2<q;u+=5)r(u,v,3,1,hi);}
  r(x+1,b,w-2,1,hi);
 }
 const barrel=(x,y)=>{r(x,y,6,8,dark);r(x+1,y+1,4,6,'#b99263');r(x,y+2,6,1,wood);r(x,y+6,6,1,wood);r(x+1,y,4,1,cream);};
 const beam=(x,y,h)=>{r(x,y,2,h,wood);r(x,y,1,h,'#c1a278');};
 const roof=roofs[theme];
 if(job===0){
  box(5,21,30,23);gable(0,7,40,15,['#4d8890','#a3c6b9','#355b65']);
  for(let u=4;u<36;u+=4)r(u,26,4,7,u%8?'#e1d8b6':'#579a99');
  r(4,33,32,3,'#355f69');r(7,36,26,7,wood);r(6,35,28,2,'#dfc79a');
  for(let u=9;u<30;u+=6){p([[u,37],[u+4,36],[u+6,38],[u+3,39]],'#94b5aa');r(u+1,37,1,1,'#426873');}
  r(14,17,13,6,dark);r(15,18,11,4,cream);p([[16,19],[20,18],[24,20],[20,21],[16,20]],'#4c8185');barrel(5,37);
 }else if(job===1){
  box(5,22,30,22);r(28,1,6,19,'#746057');for(let v=4;v<18;v+=4){r(28,v,6,1,'#bc9b80');r(30,v-2,1,2,'#aa8772');}r(27,1,8,2,dark);
  gable(1,11,38,12,['#72534c','#b48b73','#4f3d3b']);door();
  r(6,39,9,3,'#4e6467');r(9,42,3,3,'#526067');r(7,39,7,1,'#b5c0b5');r(31,26,2,17,'#d3ae76');r(34,29,1,14,'#e1c18b');
 }else if(job===2){
  box(5,17,30,27);gable(0,5,40,14,roof);box(14,5,12,12);gable(12,0,16,6,roof);
  r(6,30,28,2,wood);beam(6,20,23);beam(32,20,23);door();r(5,43,30,3,wood);r(5,43,30,1,cream);
 }else if(job===3){
  box(6,22,29,22);gable(2,13,37,11,roofs[2]);box(14,4,13,15);gable(12,0,17,5,roofs[2]);
  r(12,17,17,2,wood);for(let u=13;u<=27;u+=4)r(u,14,1,4,'#c4b68b');
  beam(3,3,41);door();r(29,36,5,6,'#dfb69a');r(30,37,3,4,'#577e83');
 }else if(job===4){
  box(5,23,30,21);gable(0,8,40,17,theme?roof:roofs[1]);r(6,39,28,5,'#88958a');for(let u=7;u<32;u+=5)r(u,40+u%2,3,1,'#b3b9a7');door();barrel(28,38);
 }else if(job===5){
  box(5,24,30,20);p([[1,21],[31,11],[39,22],[39,26],[1,26]],dark);p([[3,21],[30,13],[36,22],[3,24]],'#8c8471');r(2,24,36,1,'#c8b28e');
  for(let u=7;u<34;u+=5)beam(u,27,16);r(14,30,13,14,dark);r(15,31,11,12,wood);r(20,31,1,12,dark);for(let u=6;u<13;u+=3)for(let v=29;v<39;v+=3)r(u,v,2,1,cream);barrel(29,36);
 }else{
  box(5,22,30,22);gable(0,8,40,16,['#86778f','#bca7b5','#594f69']);r(17,16,7,5,cream);r(18,15,5,7,cream);r(18,17,5,3,glass);door();r(7,43,6,2,'#bc8e76');r(28,43,6,2,'#bc8e76');
 }
 for(const [x,y] of windows[job])win(x,y);
 r(13,46,14,1,'#b8a17a');
}
export function paintLandmarkLights(g,x,y,job,night){
 if(night<=.025)return;
 const prev=g.globalAlpha??1;g.globalAlpha=prev*night;g.fillStyle='#e9bd73';
 for(const [u,v] of windows[job])g.fillRect(x+u-2,y+v-2,5,5);
 g.fillStyle='#fff0b6';for(const [u,v] of windows[job])g.fillRect(x+u-1,y+v-1,2,2);
 g.globalAlpha=prev;
}
