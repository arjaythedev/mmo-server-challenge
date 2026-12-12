// Deterministic regional weather, matching the server's cast-time field.
// Rendering remains independent of frame rate; local previews never affect catches.
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
const mod=(v,n)=>((v%n)+n)%n;
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=t=>{t=clamp(t);return t*t*(3-2*t);};
const ramp=(a,b,t)=>smooth((t-a)/(b-a));
const hash=(x,y,z=0)=>{let h=(Math.imul(x+79,374761393)^Math.imul(y+53,668265263)^Math.imul(z+11,2246822519))>>>0;h=Math.imul(h^(h>>>13),1274126177);return (h^(h>>>16))>>>0;};
export const WEATHER_MODES=Object.freeze(['auto','clear','cloudy','rain','fog','storm']);
const profiles={
 clear:[.12,0,0,0,.12],
 cloudy:[.84,0,0,0,.29],
 rain:[.93,.68,0,.10,.58],
 fog:[.65,0,.83,0,.09],
 storm:[1,1,.10,.94,.92]
};
const names={clear:'Clear',cloudy:'Overcast',rain:'Rain',fog:'Sea fog',storm:'Thunderstorm'};
function field(clock,x,y,salt){
 const span=2400,period=105000,t=clock/period,u=x/span-t*.20,v=y/span+t*.09;
 const a=Math.floor(u),b=Math.floor(v),k=Math.floor(t),f=smooth(u-a),g=smooth(v-b),s=smooth(t-k);
 const n=(i,j,q)=>hash(i+salt,j-salt,q)/4294967295;
 const slice=q=>mix(mix(n(a,b,q),n(a+1,b,q),f),mix(n(a,b+1,q),n(a+1,b+1,q),f),g);
 return mix(slice(k),slice(k+1),s);
}
export function weatherAt(clock,x,y,override='auto'){
 let cloud,rain,fog,storm,wind,mode;
 if(Object.hasOwn(profiles,override)){
  [cloud,rain,fog,storm,wind]=profiles[override];mode=override;
 }else{
  const front=field(clock,x,y,19),instability=field(clock+32000,x+900,y-1200,71);
  cloud=.08+.92*ramp(.25,.76,front);
  rain=ramp(.52,.86,front)*(.62+.38*instability);
  storm=ramp(.68,.91,front)*ramp(.38,.72,instability);
  fog=ramp(.43,.65,front)*(1-ramp(.23,.59,instability))*(1-rain*.9);
  wind=clamp(.08+instability*.28+rain*.35+storm*.35-fog*.16);
  mode=storm>.24?'storm':rain>.26?'rain':fog>.32?'fog':cloud>.46?'cloudy':'clear';
 }
 return {mode,label:names[mode],cloud,rain,fog,storm,wind};
}
// Slow, soft and infrequent lightning flashes (not a strobe). There is no
// fullscreen white flash; even maximum intensity is a small cool lift.
export function lightningAt(clock,storm){
 if(storm<.24)return 0;
 const period=11500,k=Math.floor(clock/period),offset=1800+hash(k,31)%4300,age=mod(clock,period)-offset;
 if(age<0||age>=520)return 0;
 return storm*.12*(age<90?age/90:1-(age-90)/430);
}
// A stable world-space rain lattice, with a fixed draw budget independent
// of screen size. It scrolls continuously with camera and analytic time.
export function paintWeather(g,view,weather,clock){
 const {now,ox,oy,W:w,H:h}=view;
 const prev=g.globalAlpha??1;
 const rect=(x,y,ww,hh,c)=>{
  const l=Math.max(0,Math.round(x)),t=Math.max(0,Math.round(y)),r=Math.min(w,Math.round(x+ww)),b=Math.min(h,Math.round(y+hh));
  if(r>l&&b>t){g.fillStyle=c;g.fillRect(l,t,r-l,b-t);}
 };
 let drops=0;
 try{
  const dim=weather.cloud*.10+weather.rain*.07+weather.storm*.08;
  if(dim>.012){g.globalAlpha=prev*dim;rect(0,0,w,h,'#435b68');}
  if(weather.fog>.015){
   // Broad low-contrast pixel-stepped banks; not hundreds of particles.
   g.globalAlpha=prev*weather.fog*.21;rect(0,0,w,h,'#c0d1c8');
   const stride=176,dx=now*.008,dy=now*.002;
   const a0=Math.floor((-ox-dx)/stride)-1,a1=Math.ceil((w-ox-dx)/stride)+1;
   const b0=Math.floor((-oy-dy)/stride)-1,b1=Math.ceil((h-oy-dy)/stride)+1;
   let count=0;
   for(let b=b0;b<=b1&&count<24;b++)for(let a=a0;a<=a1&&count<24;a++){
    const seed=hash(a,b,5);if(seed%3===0)continue;
    const x=ox+a*stride+dx+seed%70,y=oy+b*stride+dy+(seed>>>9)%120;
    if(x+200<0||x-28>w||y+34<0||y-12>h)continue;
    g.globalAlpha=prev*weather.fog*.055;rect(x-22,y-8,182,26,'#d3dfd4');
    g.globalAlpha=prev*weather.fog*.085;rect(x,y,145,18,'#d3dfd4');rect(x+24,y-5,96,5,'#d3dfd4');
    count++;
   }
  }
  if(weather.rain>.025){
   const step=Math.max(24,Math.ceil(Math.sqrt(w*h/86)/4)*4);
   // The lattice moves in world space, not with the camera. Changing wind
   // affects the slant and streak length, not the absolute fall position.
   const dx=now*.038,dy=now*.20;
   const a0=Math.floor((-ox-dx)/step)-1,a1=Math.ceil((w-ox-dx)/step)+1;
   const b0=Math.floor((-oy-dy)/step)-1,b1=Math.ceil((h-oy-dy)/step)+1;
   const slant=2+Math.floor(weather.wind*5),len=6+Math.floor(weather.rain*8);
   g.globalAlpha=prev*(.24+.36*weather.rain);
   for(let b=b0;b<=b1&&drops<96;b++)for(let a=a0;a<=a1&&drops<96;a++){
    const seed=hash(a,b,13);if(seed%100>=Math.ceil(weather.rain*100))continue;
    const x=ox+a*step+dx+seed%step,y=oy+b*step+dy+(seed>>>10)%step;
    if(x+slant+2<0||x>w||y+len<0||y>h)continue;
    for(let j=0;j<3;j++)rect(x+Math.floor(slant*j/2),y+Math.floor(len*j/3),1+(weather.storm>.4?1:0),Math.ceil(len/3),'#c3dbdc');
    drops++;
   }
  }
  const flash=lightningAt(clock,weather.storm);
  if(flash>.001){g.globalAlpha=prev*flash;rect(0,0,w,h,'#c0d5e8');}
 }finally{g.globalAlpha=prev;}
 return drops;
}
// Water impact candidates are recorded during ordinary chunk baking.
// The ring is always within the originating open-water cell.
export function paintRainImpact(g,x,y,seed,now,weather){
 if(weather.rain<=.04||seed%100>=weather.rain*100)return false;
 const t=mod(now+seed%1200,1200)/1200;if(t>.62)return false;
 const r=1+Math.floor(t*12),prev=g.globalAlpha??1;
 g.globalAlpha=prev*(1-t/.62)*(.24+.38*weather.rain);g.fillStyle='#b3d5d1';
 try{
  g.fillRect(x-r,y-2,r*2+1,1);g.fillRect(x-r,y,1,2);
  g.fillRect(x+r,y,1,2);g.fillRect(x-r+1,y+2,Math.max(1,2*r-1),1);
 }finally{g.globalAlpha=prev;}
 return true;
}
