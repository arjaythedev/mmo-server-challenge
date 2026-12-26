// Low-resolution title plate. The coastline is baked once per resize.
// Only the glints, birds and float move while the player picks a hat.
const sky=document.getElementById('title-shade'),login=document.getElementById('login');
const scene=document.createElement('canvas');
const ink='#152e48',sun='#fff4c4';
let hat;
export function titleHat(style){
  hat=style;
  if(!login.hidden)resize();
}
function paintCoast(w,h){
  scene.width=w;scene.height=h;
  const c=scene.getContext('2d'),horizon=Math.floor(h*.55);
  let seed=1041;
  function rand(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(n*seed/4294967296);}
  function rect(x,y,a,b,color){
    c.fillStyle=color;c.fillRect(Math.round(x),Math.round(y),Math.round(a),Math.round(b));
  }
  function oval(x,y,a,b,color){
    for(let i=-b;i<=b;i++){
      const dx=Math.round(a*Math.sqrt(1-(i/(b+.2))**2));
      rect(x-dx,y+i,2*dx+1,1,color);
    }
  }
  function line(x,y,u,v,color){
    const n=Math.max(Math.abs(x-u),Math.abs(y-v),1);
    for(let j=0;j<=n;j++)rect(x+(u-x)*j/n,y+(v-y)*j/n,1,1,color);
  }
  function band(y,to,colors){
    const g=c.createLinearGradient(0,y,0,to);
    colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v));
    rect(0,y,w,to-y,g);
  }
  band(0,horizon,['#3284bb','#65c5dd','#b8e8df','#ffe4ac']);
  const sx=Math.round(w*.64);
  for(const [r,v] of [[47,'#ffe8a126'],[33,'#fff0b537'],[25,'#fff6bd55'],[21,'#fffad4']])oval(sx,horizon-45,r,r,v);
  // Banks of sunlit cumulus.
  function cloud(x,y,n){
    const puffs=Array.from({length:n},(_,j)=>[x+j*7,y-rand(5),4+rand(4)+Math.round(11*Math.sin(Math.PI*j/n))]);
    for(const [dy,color] of [[0,'#98d2dc'],[-5,'#e5f3de'],[-8,'#fff7dc']]){
      for(const [u,v,r] of puffs){
        const b=Math.max(2,r+dy);
        oval(u+dy,v+dy*2,r,b,color);
      }
    }
    rect(x-15,y,n*7+14,3,'#b6e1df');
    for(let j=0;j<9;j++)rect(x-22+rand(n*7+18),y+rand(8),rand(21)+2,1,'#ffeecd');
  }
  cloud(-26,57,12);cloud(w*.82,65,15);cloud(w*.39,horizon-28,9);cloud(w*.12,horizon-55,11);
  for(let i=0;i<44;i++)rect(rand(w),24+rand(horizon-33),rand(28)+3,1,'#fff6dd50');
  // Overlapping ridges, with a distant fishing village.
  for(const [row,color] of ['#8dc3cc','#62a7b7','#44869b'].entries()){
    let drift=0;
    for(let x=0;x<w;x++){
      drift=drift*.94+(rand(3)-1)*.8;
      const y=Math.min(horizon,Math.round(horizon-15+row*6-8*Math.sin(x*.054+row*3)-6*Math.cos(x*.11+row)+drift));
      rect(x,y,1,horizon-y,color);
      if(row===2&&x%5===0&&rand(4)===0){
        rect(x,y-3,4,3,'#ffd89a');rect(x,y-4,4,1,'#c96750');rect(x+1,y-5,2,1,'#ab524a');
      }
    }
  }
  band(horizon,h,['#51c1c7','#158ba8','#155d85','#123d61']);
  for(let i=0;i<w*4;i++){
    const u=rand(w),y=rand(h-horizon),l=rand(5+Math.floor(y/8));
    rect(u,horizon+y,l,1,Math.abs(u-sx)<rand(16+y*.48)?(rand(2)?'#fff3b7':'#ffcc8d'):(rand(2)?'#a8f5df65':'#103c633b'));
  }
  function pine(x,y,t){
    rect(x,y-t,1,t,ink);
    for(let j=1;j<t-1;j++){
      const a=Math.floor((t-j)*.22+rand(3)),v=y-j;
      rect(x-a,v,2*a+1,1,'#18495a');rect(x-a,v,a,1,'#27736b');
      if(j%4<2)rect(x-a,v,Math.max(1,a*.65),1,'#599865');
    }
  }
  // Lighthouse headland and reflected headland.
  const tower=Math.round(w*.834),base=horizon-20;
  for(let i=-57;i<w-tower;i++){
    const x=tower+i,y=horizon-Math.min(22,Math.max(0,Math.floor((i+57)*.58)))+Math.round(Math.sin(i*.2)*1.7)+rand(2);
    const rock=['#25576a','#25435b','#467680','#375767'][Math.abs(Math.floor(i/6))%4];
    rect(x,y,1,horizon-y+6,rock);
    rect(x,y,1,rand(7)+3,'#6a9780');rect(x,y-1,1,4,'#9ec064');rect(x,y-1,1,1,'#e8db77');
    rect(x,horizon+6,1,rand(12),'#153c5b89');
  }
  for(let j=0;j<17;j++){
    const x=tower-64+rand(w-tower+67),y=horizon+3+rand(6);
    oval(x,y,rand(7)+2,rand(3)+1,'#27475d');rect(x-6,y+2,rand(12)+7,1,'#9be1d5');
  }
  for(let i=0;i<27;i++)pine(tower+23+rand(Math.max(1,w-tower-20)),base+rand(5),12+rand(29));
  for(let i=0;i<7;i++)pine(tower-16-rand(23),base+4,10+rand(13));
  const red='#bd4442',lit='#fc7850',white='#fff1cc';
  function cottage(x,y){
    rect(x-1,y-10,20,11,ink);rect(x,y-9,18,9,white);rect(x+6,y-9,12,9,'#dfb284');
    rect(x+13,y-17,3,6,ink);
    for(let i=0;i<7;i++){rect(x-2+i,y-9-i,23-i*2,1,ink);rect(x+i,y-9-i,19-i*2,1,i%3?red:lit);}
    rect(x+2,y-6,3,6,ink);rect(x+10,y-6,5,4,ink);rect(x+11,y-5,3,2,'#ffd574');
  }
  cottage(tower+7,base);
  for(let i=0;i<36;i++){
    const r=8-Math.floor(i/12),y=base-i,whiteBand=i<10||i>=21;
    rect(tower-r-1,y,r*2+3,1,ink);rect(tower-r,y,r,1,whiteBand?white:lit);
    rect(tower,y,r+1,1,whiteBand?'#afc5c5':red);rect(tower+r-2,y,3,1,whiteBand?'#7596a8':'#853949');
  }
  for(const j of [7,17,27])rect(tower-3,base-j,3,j===7?8:4,ink);
  rect(tower-10,base-38,21,3,ink);rect(tower-7,base-49,15,12,ink);rect(tower-5,base-47,11,8,'#efa956');
  rect(tower-4,base-47,6,7,'#fffabb');rect(tower+2,base-47,1,8,ink);
  for(let i=0;i<9;i++){rect(tower-9+i,base-49-i,19-2*i,1,ink);rect(tower-7+i,base-49-i,Math.max(0,15-2*i),1,red);rect(tower-7+i,base-49-i,Math.max(0,7-i),1,lit);}
  rect(tower,base-63,1,7,ink);rect(tower+1,base-63,7,3,lit);
  for(const i of [-10,-6,6,10])rect(tower+i,base-41,1,4,ink);
  rect(tower-10,base-42,21,1,ink);
  // White triangular sails breaking the horizon.
  for(const [x,y,r] of [[w*.48,horizon+9,19],[w*.39,horizon+3,11],[w*.15,horizon+21,27]]){
    rect(x,y-r,1,r,ink);
    for(let j=1;j<r;j++){rect(x-j*.62,y-r+j,j*.62,1,white);rect(x+1,y-r+j,j*.44,1,'#eed2a4');}
    rect(x-r*.8,y,r*1.45,2,ink);rect(x-r*.62,y+2,r,1,red);rect(x-r,y+4,2*r,1,'#9ae6db');
  }
  // Timber jetty and angler, drawn from behind.
  const X=Math.round(w*.725),Y=h-41;
  for(let j=0;j<4;j++){
    const y=Y+j*8,x=X-26-j*7;
    rect(x-2,y,w-x+2,19,ink);rect(x,y+2,w-x,6,'#a6553c');rect(x,y+2,w-x,2,'#faa562');
    for(let k=0;k<12;k++)rect(x+rand(w-x),y+4+rand(3),rand(16)+4,1,rand(2)?'#e68a50':'#733d39');
  }
  function post(x,y){
    rect(x-6,y-23,14,h-y+26,ink);rect(x-4,y-20,10,h-y+25,'#643947');rect(x-4,y-18,3,h-y+25,'#aa6048');
    oval(x,y-22,7,3,ink);oval(x,y-23,6,2,'#f7b86e');oval(x,y-23,4,1,'#b86342');
    for(let j=0;j<3;j++){rect(x-7,y-15+j*3,15,3,ink);rect(x-7,y-15+j*3,15,2,'#c58a54');rect(x-7,y-15+j*3,5,1,sun);}
  }
  post(X+50,Y+5);post(X-39,Y+33);post(X+87,Y+30);
  oval(X,Y+9,25,3,'#542e41');
  for(const u of [-14,-1]){rect(X+u,Y,11,12,ink);rect(X+u,Y+11,11,4,'#2a4c61');rect(X+u,Y+14,12,2,ink);}
  // Rod with brass line guides and a fine line down to the float.
  const floatX=X-109,floatY=Y-16;
  line(X-80,Y-62,floatX,floatY,'#fff7c5');line(X-8,Y-13,X-56,Y-55,ink);
  line(X-9,Y-12,X-57,Y-54,'#965041');line(X-56,Y-55,X-80,Y-62,ink);
  for(let i=0;i<4;i++)rect(X-20-i*12,Y-24-i*10,2,2,sun);
  oval(X-18,Y-19,5,5,ink);oval(X-18,Y-19,3,3,'#ffb97c');
  oval(X,Y-10,16,18,ink);rect(X-16,Y-13,33,18,ink);rect(X-13,Y-9,27,12,'#bc542d');
  oval(X,Y-11,14,14,'#f69827');oval(X-9,Y-12,6,10,'#ffc84b');
  rect(X-13,Y-2,24,3,'#ffcc4b');rect(X+9,Y-12,3,11,'#d46624');
  oval(X,Y-25,15,15,ink);oval(X-2,Y-25,13,13,'#814234');
  for(let j=0;j<8;j++)oval(X-11+j*3,Y-20+rand(4),2,4,'#482e36');
  oval(X,Y-33,18,12,ink);oval(X-1,Y-33,16,10,hat?.shade??'#d28027');oval(X-3,Y-34,13,9,hat?.body??'#ffca4d');
  rect(X-16,Y-37,4,8,'#fff184');rect(X-17,Y-34,34,5,'#a83d36');
  oval(X,Y-29,23,6,ink);oval(X-1,Y-30,22,5,hat?.body??'#ed9b32');oval(X-3,Y-31,19,4,hat?.color??'#ffd158');
  rect(X-20,Y-31,11,2,'#fff493');
  for(let i=0;i<13;i++)rect(X-11+i,Y-17+Math.round(i*.25),12,3,red);
  rect(X+9,Y-17,19,4,red);rect(X+24,Y-19,10,4,lit);
  return {floatX,floatY,horizon};
}

const pen=sky.getContext('2d'),reduce=matchMedia('(prefers-reduced-motion: reduce)');
let frame=0,plate;
function render(){
  const w=sky.width,h=sky.height;
  if(!plate)return;
  const {floatX:x,floatY,horizon}=plate;
  pen.drawImage(scene,0,0);
  function r(x,y,w,h,color){pen.fillStyle=color;pen.fillRect(Math.round(x),Math.round(y),w,h);}
  for(let i=0;i<48;i++){
    const j=(frame+i*5)%30,u=(i*127)%w,v=horizon+6+i*137%(h-horizon-10);
    if(j<10&&v<floatY&&u<w*.7){
      r(u-2,v,5,1,sun);if(j<5)r(u,v-2,1,5,sun);
    }
  }
  for(let i=0;i<5;i++){
    const u=w*.59+i*15+13*Math.sin(frame*.023+i*.15),v=31+12*Math.cos(i*4+frame*.028);
    for(let j=-5;j<6;j++)r(u+j,v-Math.sin(Math.abs(j)*.56)*(1.6+Math.sin(frame*.4+i)),1,1,ink);
  }
  const y=floatY+Math.sin(frame*.3);
  r(x-6,y+2,13,1,'#b9f5e8');r(x-2,y-4,5,6,ink);r(x-1,y-4,3,4,'#ff543f');r(x-1,y-1,3,2,sun);
  frame++;
}
function resize(){
  if(login.hidden)return;
  sky.width=Math.max(220,Math.round(innerWidth/innerHeight*240));
  sky.height=Math.round(sky.width*innerHeight/innerWidth);
  plate=paintCoast(sky.width,sky.height);render();
}
let timer;
function display(){
  clearInterval(timer);
  if(login.hidden)return;
  resize();
  if(!reduce.matches)timer=setInterval(render,100);
}
new MutationObserver(display).observe(login,{attributes:true,attributeFilter:['hidden']});
window.addEventListener('resize',resize);
reduce.addEventListener('change',display);
display();

// Lettering stays sharp at fractional display sizes without a font download.
const letters={
  M:[65,99,119,127,107,99,99,99,99],I:[15,15,6,6,6,6,6,15,15],
  L:[48,48,48,48,48,48,48,63,63],O:[30,63,51,51,51,51,51,63,30],
  N:[49,57,61,63,55,51,51,51,51],'-':[0,0,0,0,15,15,0,0,0],
  P:[62,63,51,51,63,62,48,48,48],U:[51,51,51,51,51,51,51,63,30],
  D:[60,62,55,51,51,51,55,62,60],F:[63,63,48,48,62,62,48,48,48],
  S:[31,63,48,56,30,7,3,63,62],H:[51,51,51,63,63,51,51,51,51]
};
function word(id,label,shade){
  const canvas=document.getElementById(id),p=canvas.getContext('2d');
  const pixels=[];
  let x=1;
  for(const char of label){
    const rows=letters[char],n=Math.floor(Math.log2(Math.max(...rows)))+1;
    rows.forEach((bits,y)=>{for(let j=0;j<n;j++)if(bits&(1<<j))pixels.push([x+n-1-j,y+1]);});
    x+=n+1;
  }
  canvas.width=x;canvas.height=13;
  p.fillStyle=ink;for(const [x,y] of pixels)p.fillRect(x-1,y-1,3,5);
  p.fillStyle=shade?'#aa4a31':'#53859a';for(const [x,y] of pixels)p.fillRect(x,y+1,1,2);
  for(const [x,y] of pixels){
    p.fillStyle=(shade?['#fff6be','#ffd65c','#ffad37']:['#fffefa','#fff5ce','#ffd18b'])[y<=1?0:y>=7?2:1];
    p.fillRect(x,y,1,1);
  }
}
word('brand-top','MILLION-POUND',false);
word('brand-bottom','FISH',true);
