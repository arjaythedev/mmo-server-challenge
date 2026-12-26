// Shoreline pixels composite over the underlying material. Both ends
// of the wet-sand/shallows overlay fade to zero, not a hard tile cutoff.
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
const smooth=t=>{t=clamp(t,0,1);return t*t*(3-2*t);};
const hash=(x,y)=>(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;
const palette=['#188ca2','#24a5af','#39bdb5','#58d2c0','#86e3cb','#cbf8dc','#fffce0',
 '#f3d9a5','#e8bd86','#eac28c','#f6da9f','#f3d59b','#edcf99','#ead1a0'];
export function coastPattern(x,y,dryAt){
 let p=0;for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++)if(dryAt(x+i,y+j))p|=1<<((j+1)*3+i+1);return p;
}
export function coastSample(pattern,u,v){
 const cell=(i,j)=>+Boolean(pattern&(1<<((j+1)*3+i+1)));
 const a=(u+.5-16)/32,b=(v+.5-16)/32,i=Math.floor(a),j=Math.floor(b),f=a-i,t=b-j;
 const z=(cell(i,j)*(1-f)+cell(i+1,j)*f)*(1-t)+(cell(i,j+1)*(1-f)+cell(i+1,j+1)*f)*t;
 const d=(z-.5)*64,dry=Boolean(pattern&16);
 // A single ramp through the intertidal band keeps inside and outside
 // corners continuous. The foam lip wraps over each 32-pixel atlas slot.
 let edge=d;
 if(Math.abs(d)<12){
  const t=(u+v)*Math.PI/16;
  edge+=(1.5+1.7*Math.sin(t)+1.1*Math.cos(3*t))*smooth((12-Math.abs(d))/6);
 }
 const index=edge< -26?0:edge< -21?1:edge< -16?2:edge< -10?3:edge< -4?4:edge< -1.65?5:
   edge<1.65?6:edge<3?7:edge<10?8:edge<16?9:edge<22?10:edge<26?11:edge<29?12:13;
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
  if(s.opacity<24||Math.abs(s.d)<16)continue;
  g.globalAlpha=old*s.opacity/32*.62;g.fillStyle=dry?(i%5===0?'#fff0c4':'#bba77f'):(i%3===0?'#d2f6da':'#48bdaf');g.fillRect(px+u,py+v,1,1);
 }
 g.globalAlpha=old;
}
