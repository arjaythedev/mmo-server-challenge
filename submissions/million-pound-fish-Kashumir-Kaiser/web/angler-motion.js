// Camera-independent visual motion. Sampled from time and the current
// pose, so a visibility redraw never advances the waves or doubles a tug.
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
const cycle=t=>t-Math.floor(t);
const bell=(t,c,w)=>Math.abs(t-c)<w?.5+.5*Math.cos(Math.PI*(t-c)/w):0;
const dirs=[[0,1],[-1,0],[1,0],[0,-1]];
export function anglerRig(now,layer,weather,pose=null,motion=null,dir=0,px=0,py=0){
 const afloat=layer===1,deep=layer===2;
 const facing=pose?.facing===-1?-1:1;
 const wind=deep?0:clamp(weather?.wind??.12),rain=deep?0:clamp(weather?.rain??0),storm=deep?0:clamp(weather?.storm??0);
 const t=now*.001,x=motion?.x??0,y=motion?.y??0;
 const gust=wind*(.66+.22*Math.sin(t*2.7-x*.012)+.12*Math.cos(t*5.9-y*.023));
 const stride=motion?.moving&&!pose?1:0;
 const [foreX,foreY]=dirs[dir];
 // The two travelling swells have different wavelengths. Surface slope
 // leads height by a quarter cycle, as the bow rides over a crest.
 const a=2.18*t-x*.035-y*.018,b=4.71*t-x*.059+y*.034;
 const sea=clamp(.58*gust+.28*rain+.52*storm);
 const heave=(1.25+1.64*sea)*Math.sin(a)+(.25+1.1*sea)*Math.sin(b);
 const slope=-(.034+.066*sea)*Math.cos(a)-(.009+.083*sea)*Math.cos(b);
 // Wind-up, forward whip and counter-swing. Avoid a repeating impulse
 // while the line waits for a response from the server.
 const age=(pose?.phase??0)+(pose?.waitAge??0);
 const cast=pose?.cast?facing*(-.8*bell(age,207,193)+bell(age,373,112)-.28*bell(age,546,142)):0;
 const weight=clamp(pose?.load??0);
 const tension=pose&&!pose.cast?clamp(pose.tension??0):0;
 const run=clamp(pose?.surge??0);
 const force=(.22+.78*weight)*tension;
 const pullX=clamp(pose?.pullX??facing,-1,1),pullY=clamp(pose?.pullY??0,-1,1);
 const pulse=clamp(pose?.feedback??0);
 const recoil=(.3+.7*weight)*pulse*(pose?.landing?1.4:1)*Math.cos((1-pulse)*5);
 const jolt=force*run,low=force*(1-run);
 const tow=1.5*force+3.3*jolt-2.6*recoil;
 const stroke=Math.sin(now*Math.PI/250);
 const drive=stride*(.46+.54*stroke);
 let drift=0,lift=0,pitch=0;
 if(afloat){
  drift=clamp((.52+1.2*sea)*Math.cos(a)+.83*gust+pullX*tow-.93*cast,-6,6);
  lift=clamp(heave+pullY*tow*.72+1.24*jolt+.63*drive*foreY-.9*recoil,-6,6);
  pitch=clamp(slope+pullX*(.039*force+.11*jolt-.096*recoil)-drive*foreX*.046+.071*cast,-.23,.23);
 }else if(deep){
  drift=1.15*Math.sin(a*.69)+pullX*tow;lift=1.72*Math.sin(b*.46)+pullY*tow;
 }
 // The sailor counters the hull's roll. Legs stay planted on land.
 // A running fish first draws the shoulders forward, then the angler
 // leans back under tension and springs upright with a successful reel.
 const pivot=afloat?0:deep?-7:-5;
 const brace=force*.09+low*.115-jolt*.106+recoil*.224;
 const effort=afloat?drive*foreX*.094:stride*foreX*.058;
 // Even a line leading straight out from a pier is held off the hip.
 const lever=.46*facing+.54*pullX;
 const angle=clamp(.32*pitch-.171*gust+effort+.19*cast-lever*brace+(deep?.068*Math.cos(a):0),-.32,.29);
 const sink=deep?0:Math.round((.83*rain+.5*gust+1.45*jolt+.85*force)*(afloat?.65:1)-Math.max(0,recoil));
 const hx=px+Math.round(drift),hy=py+Math.round(lift);
 const bx=hx,by=hy+pivot+sink;
 const c=Math.cos(angle),s=Math.sin(angle);
 function grip(u,v){
  const dx=(u-px)*facing,dy=v-py-pivot;
  return [bx+dx*c-dy*s,by+dx*s+dy*c];
 }
 return {hx,hy,pitch,bx,by,pivot,angle,facing,grip,force,jolt,recoil,cast,
  gust,wind,rain,storm,sea,foreX,foreY,dir,stride,stroke,pullX,pullY,
  wash:clamp(.13+sea*.54+stride*.39+.72*jolt+.58*Math.abs(recoil)+.28*Math.abs(cast))};
}

// Rigid transforms leave hats, gloves and equipment registered to the
// source pixels. Body sprites use the hip pivot; the hull rotates about
// its centre. Plain recording contexts can omit rotation and reflection.
export function rigTransform(g,rig,body=false){
 if(body){
  g.translate(rig.bx,rig.by);
  if(rig.angle)g.rotate?.(rig.angle);
  if(rig.facing<0)g.scale?.(-1,1);
  if(rig.pivot)g.translate(0,-rig.pivot);
 }else{
  g.translate(rig.hx,rig.hy);
  if(rig.pitch)g.rotate?.(rig.pitch);
 }
}

// A travelling V and wake bubbles. Called under the surface-water clip
// before the boats, so even a broad wake stops at a quay or beach.
export function paintWake(g,rig,now,local){
 const {hx,hy,foreX,foreY,stride,jolt,pullX,pullY,sea,wash}=rig;
 if(!stride&&jolt<.18)return;
 const ux=stride?foreX:pullX,uy=stride?foreY:pullY;
 const prev=g.globalAlpha??1;
 const count=local?8:4;
 for(const flank of [-1,1]){
  for(let i=0;i<count;i++){
   const t=cycle(now*.00132+i/count+flank*.09);
   const back=9+t*(stride?31:15),width=(7+11*t)*flank;
   const x=Math.round(hx-ux*back-uy*width+sea*t*3),y=Math.round(hy+4-uy*back*.67+ux*width*.73);
   g.globalAlpha=prev*wash*(1-t)*.9;
   g.fillStyle=i%2?'#c7fff3':'#8aeeea';g.fillRect(x,y,2+(i%3),1);
   if(local&&i%3===0){g.fillStyle='#eefff5';g.fillRect(x-2,y+2,1,1);}
  }
 }
 g.globalAlpha=prev;
}

// A shallow, slightly curved line of foam hugs the loaded side of the
// skiff. Spindrift leaves the rail in arcs, falling away downwind.
export function paintWaterContact(g,rig,now,local){
 const {pitch,dir,foreX,hx,hy,wind,sea,wash,jolt,pullX,stride,recoil}=rig;
 const side=dir===1||dir===2;
 const half=side?14:9,line=side?8:10;
 const prev=g.globalAlpha??1;
 for(const flank of [-1,1]){
  const down=clamp(flank*pitch*4),impact=clamp(.62*wash+.4*down+.23*stride+Math.max(0,jolt*pullX*flank));
  const wing=half*flank;
  const y=Math.round(hy+line+pitch*wing-(side?2:1));
  const x=hx+wing;
  g.globalAlpha=prev*(.65+.35*impact);
  g.fillStyle='#77ddd8';g.fillRect(x-4,y+1,7,1);
  g.fillStyle='#d6fff3';g.fillRect(x-2,y,3+Math.round(3*impact),1);
  if(!local)continue;
  // Short successive bursts at the bow, and at each loaded gunwale.
  const spray=impact*(.53+.47*Math.max(0,Math.sin(now*.012+flank)))+.31*Math.abs(recoil);
  if(spray<.22)continue;
  for(let i=0;i<Math.ceil(6*spray);i++){
   const f=cycle(now*(.0022+.0002*(i%3))+i*.381+flank*.13);
   const u=x+flank*(2+f*(3+spray*7))+f*(wind*5-foreX*stride*4);
   const v=y-4*f*(1-f)*(4+spray*(4+2*(i%3)))+f*3;
   g.globalAlpha=prev*(1-f*f)*(.69+.31*sea);
   g.fillStyle=i%3?'#bdfff4':'#fffbe0';
   g.fillRect(Math.round(u),Math.round(v),i%2?1:2,f<.2?2:1);
  }
 }
 g.globalAlpha=prev;
}

// A short windblown tail to the red neckerchief. This is painted behind
// the shoulders, so wind blowing across a face cannot obscure the eyes.
export function paintScarf(g,rig,now,collarX,collarY){
 const {gust,facing,stride,foreX}=rig;
 const flow=(gust*1.32-stride*foreX*.75)*facing;
 if(Math.abs(flow)<.22)return;
 const n=Math.round(5+7*Math.abs(flow)),dir=Math.sign(flow);
 for(let j=3;j<=n;j++){
  const x=collarX+j*dir;
  const y=collarY+Math.round(Math.sin(now*.016-j*.72)*j/n*1.8+(1-Math.abs(flow))*j*.28);
  g.fillStyle='#602f38';g.fillRect(x,y,1,3);
  g.fillStyle=j>n-2?'#ffda69':'#fa6440';g.fillRect(x,y,1,2);
 }
}

export function paintRainGear(g,rig,now,hatX,hatY,walking){
 const {rain,gust}=rig;
 if(rain<.07)return;
 const prev=g.globalAlpha??1;
 // Rain flashes on the crown and spills off the downwind brim.
 const phase=cycle(now*.0027),u=hatX+rig.facing*6;
 g.fillStyle='#d8fff8';g.globalAlpha=prev*(.5+.45*rain);
 if(phase<rain*.55)g.fillRect(hatX-4,hatY+1,3,1);
 for(let i=0;i<2;i++){
  const f=cycle(phase+.47*i);if(f>rain*.88)continue;
  g.fillStyle=i?'#fffbd6':'#a6f8fb';g.globalAlpha=prev*rain*(1-f);
  g.fillRect(u+Math.round(f*4*gust)*rig.facing,hatY+6+Math.round(f*f*12),1,f<.28?1:2);
 }
 g.globalAlpha=prev;
 if(!walking)return;
 // Shallow footfalls leave short fans of droplets rather than deep foam.
 for(const flank of [-1,1]){
  const t=cycle(now*.0037+flank*.25);
  const x=flank*(5+Math.round(t*6));
  g.globalAlpha=prev*rain*(1-t)*.85;g.fillStyle='#cefbfc';
  g.fillRect(x,-Math.round(t*(1-t)*15),2,1);
  g.fillRect(x+flank*3,1,3,1);
 }
 g.globalAlpha=prev;
}

export function paintDiveLoad(g,rig,now,hand){
 // The diver wears a separate helmet and fins. Reach for the same hand
 // point used by the rod and let the exhalation drift past the visor.
 if(hand){
  const [x,y]=hand;
  // The elbow swings outside the helmet on a backswing. Keep the
  // visor clear even when the rod comes up past the oxygen tank.
  const elbow=x<0?Math.min(-6,x):x-1;
  const ey=x<0?-8:-5;
  for(let i=0;i<=10;i++){
   const t=Math.min(1,i/4),f=Math.max(0,(i-4)/6);
   const u=Math.round(1+(elbow-1)*t+(x-elbow)*f);
   const v=Math.round(-6+(ey+6)*t+(y-ey)*f);
   g.fillStyle='#15283f';g.fillRect(u-2,v-2,4,4);
   g.fillStyle=i===8?'#ffd76e':'#477a8d';g.fillRect(u-1,v-1,2,2);
  }
  g.fillStyle='#f7b85a';g.fillRect(x-1,y-1,2,2);
 }
 const prev=g.globalAlpha??1;
 for(let j=0;j<2+Math.round(4*rig.force);j++){
  const f=cycle(now*.00124+j*.381);
  const x=Math.round(7+3*Math.sin(f*6+j)+4*f),y=Math.round(-12-f*19);
  g.globalAlpha=prev*(1-f)*.82;g.fillStyle='#b1f6fa';
  g.fillRect(x,y,2,1);if(j%2)g.fillRect(x+1,y-1,1,1);
 }
 g.globalAlpha=prev;
}

// Greater displacement damps the passenger ferry's roll. The ferry art
// already supplies its own small bob, shared with its reflection.
export function ferryTransform(g,rig){
 g.translate(rig.hx,rig.hy);
 g.rotate?.(rig.pitch*.33);
}
