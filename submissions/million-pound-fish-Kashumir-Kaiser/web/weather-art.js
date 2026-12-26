import rules from './conditions.json' with {type:'json'};
// Deterministic regional weather, matching the server's cast-time field.
// Rendering remains independent of frame rate; local previews never affect catches.
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
const mod=(v,n)=>((v%n)+n)%n;
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=t=>{t=clamp(t);return t*t*(3-2*t);};
const ramp=(a,b,t)=>smooth((t-a)/(b-a));
const hash=(x,y,z=0)=>{let h=(Math.imul(x+79,374761393)^Math.imul(y+53,668265263)^Math.imul(z+11,2246822519))>>>0;h=Math.imul(h^(h>>>13),1274126177);return (h^(h>>>16))>>>0;};
const dayLength=rules.day_ticks*rules.tick_ms;
const dayPart=t=>mod(t,dayLength)/dayLength;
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
 // Sunny is a daytime description of the clear field, never a sixth
 // server mode. The bonus and school affinity still use 'clear'.
 const tick=dayPart(clock)*rules.day_ticks;
 const sunny=override==='auto'&&mode==='clear'&&cloud<.28&&tick>=rules.phase_starts[1]&&tick<rules.phase_starts[2];
 return {mode,label:sunny?'Sunny':names[mode],cloud,rain,fog,storm,wind};
}
// Slow, soft and infrequent lightning flashes (not a strobe). There is no
// fullscreen white flash; even maximum intensity is a small cool lift.
export function lightningAt(clock,storm){
 if(storm<.24)return 0;
 const period=11500,k=Math.floor(clock/period),offset=1800+hash(k,31)%4300,age=mod(clock,period)-offset;
 if(age<0||age>=520)return 0;
 return storm*.12*(age<90?age/90:1-(age-90)/430);
}
// Three overlapping lobes and a thin detached tail. Camera movement
// reveals different banks, while the two strata drift at different rates.
function mistBank(rect,x,y,span,seed,c){
 const peak=.36+(seed%15)/60;
 rect(x,y,span,5,c);
 rect(x+span*.08,y-4,span*.84,4,c);
 rect(x+span*.12,y+5,span*.72,4,c);
 rect(x+span*.17,y-7,span*.49,3,c);
 rect(x+span*peak,y-10,span*.21,3,c);
 rect(x+span*.28,y+9,span*.3,2,c);
 rect(x+span*.67,y-6,span*.18,2,c);
 rect(x+span*.85,y+7,span*.24,2,c);
 rect(x+span*.13,y+13,span*.1,1,c);
}
// A shaft of light has a broad face, one lit edge, and small isolated
// glints. Only the camera sees the veil, never a submerged player.
function sunbeams(g,rect,view,strength){
 const {W:w,H:h,ox,oy,now}=view;
 const slope=-.47+.04*Math.sin(now/18400);
 const offset=mod(ox*.23-oy*.05+now*.004,410);
 const step=Math.max(4,Math.ceil(h/65));
 const pulse=.82+.15*Math.sin(now/5200);
 for(let x=offset-410;x<w-slope*h;x+=410){
  for(let y=0;y<h;y+=step){
   const u=x+slope*y,t=1-y/h;
   const shine=strength*t*t*pulse;
   if(shine<.03)break;
   g.globalAlpha=shine*.085;rect(u,y,41+18*t,step,'#fff7a4');
   g.globalAlpha=shine*.045;rect(u-15,y,12,step,'#fffad1');rect(u+61,y,8+t*16,step,'#fff6c0');
  }
 }
 for(let i=0;i<19;i++){
  const seed=hash(i,818),t=mod(now/(2750+seed%3400)+i*.381,1);
  const x=mod(seed+ox+Math.sin(t*4+i)*5+now*.003,w),y=mod((seed>>>12)+oy-t*29,h);
  g.globalAlpha=strength*.72*Math.sin(Math.PI*t)**2;
  rect(x,y,seed%3===0?2:1,1,'#fff9bf');
 }
}
function rollingMist(g,rect,view,alpha){
 const {W:w,H:h,ox,oy,now}=view;
 for(let layer=0;layer<2;layer++){
  const span=layer?245:175,row=layer?92:69,dx=ox+now*(layer?.013:.005),dy=oy+now*.0017;
  const left=Math.floor(-dx/span)-1,top=Math.floor(-dy/row)-1;
  let count=0;
  for(let j=top;j<=top+Math.ceil(h/row)+1&&count<18;j++)for(let i=left;i<=left+Math.ceil(w/span)+1&&count<18;i++){
   const seed=hash(i,j,layer),x=i*span+dx+seed%107-40,y=j*row+dy+(seed>>>9)%row+Math.sin(now/1850+i+j)*3;
   const len=span*(.65+(seed%39)*.01);
   if(x+len*1.1<0||x>w||y+16<0||y>h+14)continue;
   const gain=alpha*(.9+.1*Math.sin(now/2470+seed%17));
   g.globalAlpha=gain*.073;mistBank(rect,x-22,y,len+45,seed,'#ddf3f0');
   g.globalAlpha=gain*.112;mistBank(rect,x,y,len,seed,'#e9fbef');
   count++;
  }
 }
}
// A moving, seeded rain field. Vary the length and speed by depth,
// keeping the drop budget independent of image size.
function rainField(g,rect,view,amount,gale,alpha){
 const {W:w,H:h,ox,oy,now}=view;
 const step=Math.max(21,Math.ceil(Math.sqrt(w*h/46)));
 let drops=0;
 for(let layer=0;layer<2;layer++){
  const speed=layer?.255:.145,dx=ox+now*speed*.34,dy=oy+now*speed;
  const left=Math.floor(-dx/step)-1,top=Math.floor(-dy/step)-1;
  for(let b=top;b<=top+Math.ceil(h/step)+1&&drops<96;b++)for(let a=left;a<=left+Math.ceil(w/step)+1&&drops<96;a++){
   const seed=hash(a,b,layer+263);
   if(seed%100>=amount*100)continue;
   const x=a*step+dx+(seed>>>7)%step,y=b*step+dy+(seed>>>16)%step;
   const n=2+layer+seed%3+Math.round(gale*2);
   if(x+n*2+3<0||x>w||y+3*n<0||y>h)continue;
   const drift=.7+1.05*gale+.25*Math.sin(now/1300+y*.005);
   const opacity=alpha*(layer?.65:.40)*(.64+.36*amount);
   for(let j=0;j<n;j++){
    g.globalAlpha=opacity*(.4+.6*(j+1)/n);
    rect(x+Math.floor(drift*j),y+j*3,gale>.7&&layer?2:1,3,layer?'#c9eeff':'#abd3e7');
   }
   drops++;
  }
 }
 return drops;
}
export function paintWeather(g,view,weather,clock){
 const {W:w,H:h}=view,prev=g.globalAlpha??1;
 const rect=(x,y,ww,hh,c)=>{
  const l=Math.max(0,Math.round(x)),t=Math.max(0,Math.round(y)),r=Math.min(w,Math.round(x+ww)),b=Math.min(h,Math.round(y+hh));
  if(r>l&&b>t){g.fillStyle=c;g.fillRect(l,t,r-l,b-t);}
 };
 const phase=dayPart(clock),day=ramp(.22,.35,phase)*(1-ramp(.66,.79,phase));
 const sun=(1-ramp(.15,.45,weather.cloud))*day;
 const gloom=ramp(.20,.72,weather.cloud);
 const gale=ramp(.1,.38,weather.storm);
 const wet=ramp(.14,.43,weather.rain),mist=ramp(.12,.51,weather.fog);
 let drops=0;
 try{
  if(sun>.01){
   g.globalAlpha=prev*sun*.038;rect(0,0,w,h,'#ffdf79');
   sunbeams(g,rect,view,prev*sun);
  }
  if(gloom>.01){
   g.globalAlpha=prev*gloom*(.19+.08*wet);rect(0,0,w,h,'#345377');
  }
  if(gale>.01){
   g.globalAlpha=prev*gale*.24;rect(0,0,w,h,'#211e53');
   for(let j=0;j<5;j++){
    g.globalAlpha=prev*gale*.038;
    rect(0,0,w,h*(.09+j*.085),'#102046');
   }
  }
  if(mist>.01){
   g.globalAlpha=prev*mist*.34;rect(0,0,w,h,'#bdd9d9');
   rollingMist(g,rect,view,prev*mist);
  }
  if(weather.rain>.045) drops=rainField(g,rect,view,Math.min(1,.5*weather.rain+.52*wet+.23*gale),gale,prev);
  const flash=lightningAt(clock,weather.storm);
  if(flash>.001){g.globalAlpha=prev*flash;rect(0,0,w,h,'#c4deff');}
 }finally{g.globalAlpha=prev;}
 return drops;
}
// Water impacts are chosen at chunk bake time. Jitter the centers so
// even the most intense downpours do not reveal square tile spacing.
export function paintRainImpact(g,x,y,seed,now,weather){
 if(weather.rain<=.04||seed%100>=weather.rain*100)return false;
 const t=mod(now+seed%1100,1100)/1100;if(t>.7)return false;
 const r=1+Math.floor(t*12),prev=g.globalAlpha??1;
 x+=(seed>>>8)%11-5;y+=(seed>>>16)%17-8;
 g.globalAlpha=prev*(1-t/.70)*(.32+.57*weather.rain);g.fillStyle='#d1f9ff';
 try{
  if(t<.21){
   const lift=Math.round(3*Math.sin(Math.PI*t/.21));
   g.fillRect(x-2,y-1-lift,1,1);g.fillRect(x+1,y-lift,1,2);
  }
  g.fillRect(x-r+1,y-2,2*r-1,1);g.fillRect(x-r,y-1,1,2);
  g.fillRect(x+r,y-1,1,2);g.fillRect(x-r+1,y+1,2*r-1,1);
 }finally{g.globalAlpha=prev;}
 return true;
}
