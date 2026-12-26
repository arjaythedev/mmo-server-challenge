// Doorsteps remain fixed at tile y+29. Upper eaves have four pixels of
// overhang each side and stay in the depth-sorted scenery index.
export const LANDMARK_WIDTH=40,LANDMARK_HEIGHT=48,LANDMARK_FOOT=45,LANDMARK_X=-4,LANDMARK_Y=-16;
export const landmarkTheme=y=>y<290?1:y>=355?2:0;
const roofs=[
 ['#c25437','#f58b4e','#8c3d30','#ffba69'],
 ['#378268','#75b25d','#245356','#bbc959'],
 ['#2b6d87','#4fa9b3','#20435e','#81d4c8']
];
const windows=[[],[[10,34]],[[10,22],[29,22],[10,36],[29,36]],[[20,12],[10,34],[29,34]],[[10,34],[29,34]],[],[[10,34],[29,34]]];
const ink='#3e3030',wood='#98563c',ivory='#ffe4a7',brass='#faae45';
// Glazed pantiles break into short staggered courses. Each face is
// stepped by pixel rows, avoiding antialiased edges on the atlas.
export function paintTiledRoof(r,x,y,w,h,colors){
  const [base,glaze,shade,sun]=colors,b=y+h,a=x+Math.floor(w/4),z=x+w-1-Math.floor(w/4);
  for(let j=0;j<h;j++){
   const left=a-Math.floor((a-x)*j/(h-1)),right=z+Math.floor((a-x)*j/(h-1));
   const split=z-Math.floor(j/4);
   r(left,y+j,right-left+1,1,ink);
   if(j===0)continue;
   r(left+1,y+j,split-left,1,j%4===0?shade:base);
   if(right>split+1)r(split+1,y+j,right-split-1,1,shade);
   if(w>=64&&j%4===0&&right>split+3)r(split+1,y+j,right-split-2,1,base);
   if(w>=64&&j%4===1)for(let u=split+2;u<right-2;u+=6)r(u,y+j,2,1,base);
   if(j%4===1)for(let u=left+2;u<split-2;u+=5)r(u,y+j,3,1,glaze);
   if(j%4===2)for(let u=left+2;u<split;u+=5)r(u,y+j,1,1,glaze);
   r(left+1,y+j,1,1,sun);
  }
  r(a-2,y,z-a+5,2,ink);r(a-1,y,z-a+3,1,sun);
  r(x,b,w,3,ink);r(x+1,b,w-2,1,sun);
  for(let u=x+2;u<x+w-2;u+=4)r(u,b+1,2,1,wood);
}
export function paintLandmark(r,p,job,theme=0){
 const wall=['#f7d8a3','#ccac82','#ffcc86','#ffe5ac','#f6d093','#be804a','#ffdea6'][job];
 function beam(x,y,h){
  r(x,y,3,h,ink);r(x+1,y,2,h-1,wood);r(x+1,y+1,1,h-2,'#dd9356');
 }
 function box(x,y,w,h){
  r(x,y,w,h,ink);r(x+1,y+1,w-2,h-3,wall);r(x+1,y+h-4,w-2,3,wood);
  r(x+w-6,y+1,5,h-5,'#c68754');r(x+1,y+1,w-2,4,'#a75c3b');
  r(x+2,y+5,w-8,1,ivory);beam(x,y,h);beam(x+w-3,y,h);
 }
 function door(){
  r(14,30,12,14,ink);r(15,31,10,2,wood);r(14,30,12,1,'#fcc878');
  r(16,33,8,10,'#6c4438');for(const u of [16,19,22])r(u,34,2,9,'#ad5937');
  r(17,34,5,3,'#253e4b');r(18,35,3,1,'#70c0bf');r(22,39,1,2,brass);
  r(14,43,12,2,'#a77253');r(13,45,14,1,ivory);
 }
 function win(x,y){
  r(x-3,y-3,7,8,ink);r(x-2,y-2,5,6,'#23445b');
  r(x-2,y-2,5,2,'#5489a0');r(x-2,y-2,1,2,'#94d9d3');
  r(x,y-2,1,6,ivory);r(x-2,y,5,1,ivory);
  r(x-4,y+4,9,2,wood);r(x-4,y+4,9,1,'#ffd78f');
 }
 function barrel(x,y){
  r(x,y,7,8,ink);r(x+1,y+1,5,7,wood);r(x+1,y+1,2,7,'#d38948');
  r(x,y+2,7,1,'#374958');r(x,y+6,7,1,'#374958');r(x+1,y,5,1,ivory);
 }
 if(job===0){
  // Fish market: turquoise roof, striped awning and iced catch counter.
  box(4,16,32,28);paintTiledRoof(r,0,4,40,15,roofs[2]);
  r(11,13,18,10,ink);r(12,14,16,8,'#e79a49');r(13,15,14,6,ivory);
  p([[14,16],[17,18],[21,15],[26,18],[22,20],[17,19],[14,21]],'#215774');r(22,17,1,1,ink);
  r(3,24,34,14,ink);
  for(let i=0;i<8;i++){
   const x=4+4*i;
   r(x,24,4,6,i%2?'#f8dda1':'#2c99a5');r(x,24,4,1,i%2?'#fff6d9':'#75d7cf');
   r(x,29,4,2,i%2?'#ce8954':'#1d6076');r(x+1,31,2,1,i%2?ivory:'#4fb3b9');
  }
  r(5,37,30,7,'#704031');r(6,38,28,5,'#c5753f');
  for(let u=8;u<34;u+=4)r(u,38,1,5,wood);
  r(4,36,32,2,ivory);
  for(let u=8;u<30;u+=8){
   r(u,33,2,4,'#589b9b');r(u+2,33,5,3,'#428eb1');r(u+3,35,3,1,'#e4ece0');r(u+5,33,1,1,'#fffccc');
  }
  barrel(3,37);barrel(30,37);
 }else if(job===1){
  box(4,19,32,25);r(27,1,8,20,ink);r(28,2,6,16,'#a76249');
  for(let v=4;v<18;v+=4){r(28,v,6,1,'#d99662');r(30,v-2,1,2,'#7e3c30');}
  r(26,1,10,3,ink);r(26,1,10,1,'#d58c61');
  paintTiledRoof(r,0,7,40,14,['#655266','#96717b','#44364c','#d68d76']);door();
  r(27,28,6,13,ink);r(28,30,4,10,'#9b382f');r(29,32,2,7,'#ed7628');r(28,35,3,4,'#ffcc52');
  r(4,39,11,3,'#334754');r(8,42,4,3,'#293642');r(5,39,9,1,'#c3d7c3');r(6,44,7,1,ink);
 }else if(job===2){
  box(3,13,34,31);paintTiledRoof(r,0,4,40,12,roofs[0]);box(14,4,12,11);paintTiledRoof(r,12,0,16,6,roofs[0]);
  r(18,10,4,4,'#294656');r(18,10,4,1,ivory);
  for(let u=5;u<35;u+=4)r(u,25,2,5,wood);
  r(3,28,34,3,ink);r(3,28,34,1,brass);door();
 }else if(job===3){
  box(4,17,32,27);paintTiledRoof(r,1,11,38,12,roofs[2]);box(13,4,15,15);paintTiledRoof(r,10,0,21,6,roofs[2]);
  r(11,17,19,2,wood);for(let u=12;u<=28;u+=4)r(u,15,1,3,ivory);
  beam(2,3,41);door();
 }else if(job===4){
  box(4,20,32,24);paintTiledRoof(r,0,4,40,17,theme?roofs[theme]:roofs[1]);
  p([[10,23],[20,10],[30,23],[30,26],[10,26]],ink);
  p([[13,23],[20,14],[27,23]],ivory);r(18,18,4,5,'#375a56');
  r(8,24,24,2,wood);r(9,24,22,1,ivory);
  door();barrel(2,38);barrel(31,38);
 }else if(job===5){
  box(5,20,30,24);paintTiledRoof(r,1,10,38,12,roofs[0]);
  for(let u=7;u<34;u+=5)beam(u,26,17);
  r(13,28,14,16,ink);r(14,29,12,14,wood);r(20,29,1,14,ink);
  for(let a=0;a<11;a++){r(14+a,30+a,1,2,'#e2a85f');r(14+a,40-a,1,2,'#d89459');}
  for(let u=6;u<13;u+=3)for(let v=28;v<39;v+=3)r(u,v,2,1,ivory);barrel(29,36);
 }else{
  box(4,21,32,23);paintTiledRoof(r,0,5,40,17,['#825274','#c47687','#543a5f','#f3b286']);
  r(16,12,9,7,ink);r(17,11,7,9,ivory);r(18,13,5,5,'#367786');r(18,14,3,1,'#8fc4b3');door();
  for(const u of [6,26]){r(u,42,8,3,wood);r(u,40,8,2,'#487845');r(u+2,39,2,2,'#fd8058');r(u+5,40,2,2,brass);}
 }
 for(const [x,y] of windows[job])win(x,y);
 r(13,46,14,1,'#9d754d');
}
export function paintLandmarkLights(g,x,y,job,night,w=40,h=48){
 if(night<=.025)return;
 const light=(u,v,W,H,c)=>{
  g.fillStyle=c;g.fillRect(x+Math.round(u*w/40),y+Math.round(v*h/48),Math.round(W*w/40),Math.round(H*h/48));
 };
 const prev=g.globalAlpha??1;g.globalAlpha=prev*night;
 for(const [u,v] of windows[job]){
  light(u-2,v-2,5,6,'#ffa23d');
  light(u-2,v-1,2,2,'#fff0b6');light(u+1,v-1,2,2,'#fff0b6');
  light(u,v-2,1,6,'#994328');light(u-2,v,5,1,'#994328');
 }
 if(job===0){light(4,31,2,4,'#ffce61');light(34,31,2,4,'#ffce61');}
 g.globalAlpha=prev;
}
