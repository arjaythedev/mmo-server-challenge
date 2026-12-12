// Shoreline pixels composite over the underlying material. Both ends
// of the wet-sand/shallows overlay fade to zero, not a hard tile cutoff.
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
const smooth=t=>{t=clamp(t,0,1);return t*t*(3-2*t);};
const hash=(x,y)=>(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;
const palette=['#a7aa8c','#bdad87','#d1b58d','#e1c392','#eed6a3','#edd3a0','#ebd09c','#ead1a0','#a0c3af','#96bdaa','#83b2a3','#70a69a','#5e9c92','#4d908b','#43868a','#b7b092','#a6b29b','#91ad9e'];
export function coastPattern(x,y,dryAt){
 let p=0;for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++)if(dryAt(x+i,y+j))p|=1<<((j+1)*3+i+1);return p;
}
export function coastSample(pattern,u,v){
 const cell=(i,j)=>+Boolean(pattern&(1<<((j+1)*3+i+1)));
 const a=(u+.5-16)/32,b=(v+.5-16)/32,i=Math.floor(a),j=Math.floor(b),f=a-i,t=b-j;
 const z=(cell(i,j)*(1-f)+cell(i+1,j)*f)*(1-t)+(cell(i,j+1)*(1-f)+cell(i+1,j+1)*f)*t;
 const d=(z-.5)*64,dry=Boolean(pattern&16);
 const index=dry?(d< -6?17:d<2?16:d<10?15:d<16?3:d<22?4:d<26?5:d<29?6:7):(d>6?15:d> -2?16:d> -10?17:d> -16?11:d> -21?12:d> -26?13:14);
 const opacity=Math.round(smooth(dry?(32-d)/22:(32+d)/16)*32);
 return {color:palette[index],opacity,index,d};
}
export function paintCoastPattern(g,pattern,px=0,py=0){
 if(pattern===0||pattern===511)return;
 const old=g.globalAlpha??1,dry=Boolean(pattern&16);
 for(let v=0;v<32;v++){
  let last='',alpha=0,run=0;
  for(let u=0;u<=32;u++){
   const s=u===32?{color:'',opacity:0}:coastSample(pattern,u,v);
   if(s.color!==last||s.opacity!==alpha){
    if(last&&alpha){g.globalAlpha=old*alpha/32;g.fillStyle=last;g.fillRect(px+run,py+v,u-run,1);}
    last=s.color;alpha=s.opacity;run=u;
   }
  }
 }
 for(let i=0;i<18;i++){
  const h=hash(pattern,i+991),u=2+h%28,v=2+(h>>>8)%28,s=coastSample(pattern,u,v);
  if(s.opacity<24||s.index>=15||s.index===0||s.index===8)continue;
  g.globalAlpha=old*s.opacity/32*.62;g.fillStyle=dry?(i%5===0?'#fff0c4':'#bba77f'):(i%3===0?'#a4cbb2':'#6ba89b');g.fillRect(px+u,py+v,1,1);
 }
 g.globalAlpha=old;
}
