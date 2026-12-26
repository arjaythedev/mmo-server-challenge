// Island identity, synchronized sun cycle and village animation. These
// renderers never change the terrain, server time or interaction ranges.
import { districtCenter } from './world-layout.js';
import {paintFlag} from './ambient-art.js';
import {flightStyle} from './gull-art.js';
import {sunProjection,paintActorShadow} from './shadow-art.js';
import conditions from './conditions.json' with {type:'json'};
export const DAY_MS=conditions.day_ticks*conditions.tick_ms;
const themes=[
  {name:'Driftwood',roof:'#bb916c',leaves:['#496b4d','#648857','#81a468','#a8bd79'],flag:'#d4ad72',flower:'#f1d38e',path:'#c5b489'},
  {name:'Coral',roof:'#bd756a',leaves:['#42695b','#568973','#75a88a','#b2c79b'],flag:'#e79d89',flower:'#edb1a4',path:'#c9ae91'},
  {name:'Juniper',roof:'#629286',leaves:['#34594c','#46765d','#629268','#a0b783'],flag:'#9cc6a2',flower:'#d1cf8d',path:'#b8b88c'},
  {name:'Moonstone',roof:'#8b91b1',leaves:['#3e6264','#557b7a','#769b91','#aac3b3'],flag:'#b7b0d4',flower:'#d6b8d8',path:'#b9b4aa'}
];
export const coastalThemes=themes;
const districtNames=['West Pastures','Market Gardens','Village Green','Orchard Hamlet','Kitchen Gardens','Ferry Lane','Garden Hamlet','South Meadows','Shell Strand','Windward Pasture','Lowland Groves','South Headland'];
const districts=Array.from({length:12},(_,id)=>{const theme=(id%3+Math.floor(id/3))%4;return {id,name:districtNames[id],theme,region:themes[theme].name};});
export function islandIdentity(ix,iy){return districts[Math.max(0,Math.min(3,Math.floor(iy)))*3+Math.max(0,Math.min(2,Math.floor(ix)))];}
function rgb(c){return [1,3,5].map(i=>parseInt(c.slice(i,i+2),16));}
export function coastalMix(a,b,amount){
  const u=rgb(a),v=rgb(b);return '#'+u.map((n,i)=>Math.round(n+(v[i]-n)*amount).toString(16).padStart(2,'0')).join('');
}
// Twelve real minutes per 24-hour day. The live client supplies server tick
// time, so nearby clients share the same light without new game packets.
const sunKeys=[
  [0,[18,34,82],.25,1],[.17,[18,34,82],.25,1],
  [.23,[231,147,103],.19,.22],[.32,[245,220,160],0,0],
  [.68,[245,220,160],0,0],[.76,[225,131,92],.22,.35],
  [.85,[31,43,83],.24,.95],[1,[18,34,82],.25,1]
];
export function coastalLight(clock){
  const f=((clock%DAY_MS)+DAY_MS)%DAY_MS/DAY_MS;
  let i=0;while(i<sunKeys.length-2&&f>sunKeys[i+1][0])i++;
  const [a,c,alpha,n]=sunKeys[i],[b,d,beta,m]=sunKeys[i+1],u=(f-a)/(b-a),t=u*u*(3-2*u);
  const color='rgb('+c.map((v,j)=>Math.round(v+(d[j]-v)*t)).join(',')+')';
  const hour=Math.floor(f*24),minute=Math.floor(f*1440)%60;
  // Lamps switch on only during the night phase, fading at its edges.
  const lamp=f>=.84?Math.min(1,(f-.84)/.02):f<.20?Math.min(1,(.20-f)/.025):0;
  return {color,alpha:alpha+(beta-alpha)*t,night:n+(m-n)*t,lamp,sun:sunProjection(f),
    period:f<.20||f>=.84?'Night':f<.30?'Dawn':f<.70?'Day':'Dusk',
    time:String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0')};
}
// Fixed world-space flight circuits, independent of chunks and cameras.
export const GULL_COUNT=2;
export function gullPose(now,ix,iy,bird=0){
  const id=iy*3+ix,period=bird===0?32000:27000,center=districtCenter(ix,iy);
  const phase=((now+id*1733+bird*11713)%period+period)%period/period;
  const t=phase*Math.PI*2,sign=bird===0?1:-1,a=t*sign;
  const rx=bird===0?175:142,ry=bird===0?230:178;
  const wx=center.x+120+rx*Math.cos(a)+22*Math.cos(2*a+.4),
    wy=center.y+ry*Math.sin(a)+18*Math.sin(2*a+.7);
  const dx=sign*(-rx*Math.sin(a)-44*Math.sin(2*a+.4)),
    dy=sign*(ry*Math.cos(a)+36*Math.cos(2*a+.7));
  const flap=Math.floor((now+id*67+bird*140)/115)%8;
  return {wx,wy,alt:25+9*Math.sin(a*2+bird),facing:dx<0?-1:1,heading:Math.atan2(dy,dx),frame:flap<0?flap+8:flap,...flightStyle(now,id*19+bird*7,Math.sin(a))};
}
// Each crest travels along a fixed water-only track and fades before wrapping.
export function waveMotion(now,seed,kind,nx=0,ny=0,span=6){
  const period=kind===1?2300+(seed%5)*140:3100+seed%1300;
  const t=((now+seed*137)%period+period)%period/period;
  const opacity=Math.min(1,t*5,(1-t)*5);
  if(kind===1){
    // From offshore toward the shore, then dissipate. Existing foam poses
    // supply the advancing crest and breakup, on top of this smooth motion.
    const drift=-6+9*t,tangent=2*Math.sin(t*Math.PI);
    return {dx:nx*drift-ny*tangent,dy:ny*drift+nx*tangent,frame:Math.min(5,Math.floor(t*6)),opacity};
  }
  return {dx:(seed&1?1-t:t)*span,dy:3*Math.sin(t*Math.PI)*(seed&2?-1:1),frame:Math.min(5,Math.floor(t*6)),opacity};
}
export function depthOrder(items){
  // Stable tie-break: scenery enqueued first; actors at the same baseline
  // stand in front. Only the rendered foot coordinate determines ordering.
  return items.sort((a,b)=>a.y-b.y);
}
function alpha(g,n,paint){
  const before=g.globalAlpha??1;g.globalAlpha=before*n;paint();g.globalAlpha=before;
}
// Merge identical adjacent rows of each stepped light ellipse. This is
// pixel-identical to drawing all rows individually, but with fewer calls.
export function ellipseRuns(rx,ry){
 const runs=[];
 for(let v=-ry;v<=ry;v++){
  const u=Math.floor(rx*Math.sqrt(Math.max(0,1-(v/ry)**2))),last=runs.at(-1);
  if(last&&last[0]===-u&&last[2]===u*2+1)last[3]++;
  else runs.push([-u,v,u*2+1,1]);
 }
 return runs;
}
const lampEllipses=[[22,12,'#e5a45b',.11,16],[16,9,'#f1bb6f',.14,16],[9,5,'#f6ce87',.18,16],[9,9,'#f4bd72',.13,3],[5,5,'#fbd893',.20,3]]
 .map(([rx,ry,color,intensity,y])=>({runs:ellipseRuns(rx,ry),color,intensity,y}));
export function createCoastalArt(){
  const windowPositions=[
    [[7,23],[19,23]],[[8,19]],[[15,6],[7,15],[22,15],[7,22],[23,22]],
    [[16,4],[9,18],[24,18]],[[8,18],[22,18]],[],[[7,18],[22,18]]
  ];
  function r(g,x,y,w,h,c){g.fillStyle=c;g.fillRect(Math.round(x),Math.round(y),w,h);}
  function glow(g,x,y,intensity,size=1){
    if(intensity<.025)return;
    alpha(g,intensity*.11,()=>{r(g,x-5*size,y-3*size,11*size,7*size,'#f2bd72');r(g,x-3*size,y-5*size,7*size,11*size,'#f2bd72');});
    alpha(g,intensity*.45,()=>r(g,x-2,y-2,5,5,'#f4bd69'));
    alpha(g,intensity,()=>{r(g,x-1,y-1,3,3,'#f8d78a');r(g,x,y-1,1,2,'#fff0b6');});
  }
  function shadow(g,x,y,w,light,height=0){
    if(height)paintActorShadow(g,x,y,w,height,light.sun);
    // The tight contact shadow grounds the feet even when the sun is down.
    alpha(g,.16+light.night*.05,()=>{
      // Disjoint rows avoid a doubled-opacity rectangle in the middle.
      r(g,x-w/2,y-2,w,4,'#293e3d');
      r(g,x-w/2+3,y-3,Math.max(2,w-6),1,'#293e3d');r(g,x-w/2+3,y+2,Math.max(2,w-6),1,'#293e3d');
    });
  }
  function home(g,x,y,job,theme,light,now,seed){
    if(light.night>.025){const flicker=.86+.14*Math.sin(now*.006+seed%31);
      for(const [u,v] of windowPositions[job])glow(g,x+u,y+v,light.night*flicker);
    }
    // Chimneys are rendered by the world-anchored ambient index, including
    // when a plume is visible but its source building is offscreen.
    if(job===3)paintFlag(g,x+2,y+2,now,seed,light.wind??.5,themes[theme].flag,'#496e74');
  }
  function lampPower(light,now,seed){
    return light.lamp*(.94+.06*Math.sin(now*.009+seed%13));
  }
  function lantern(g,x,y,light,now,seed){
    const power=lampPower(light,now,seed);
    shadow(g,x+4,y+16,9,light);
    const ink='#34404b',brass='#e5ad61';
    // Brass cap, painted ironwork, and cool sea glass.
    r(g,x+3,y+7,2,9,ink);r(g,x+3,y+9,1,5,'#987152');
    r(g,x+1,y+14,6,2,ink);r(g,x+2,y+14,4,1,brass);
    r(g,x+3,y,2,2,brass);r(g,x+2,y+1,4,7,ink);
    r(g,x,y+2,8,1,ink);r(g,x+1,y+2,4,1,'#c98a49');
    r(g,x+1,y+3,6,5,ink);r(g,x+2,y+3,4,4,'#40585e');
    r(g,x+2,y+3,3,3,'#699ca6');r(g,x+2,y+3,1,2,'#aed8c6');
    r(g,x+2,y+8,4,1,'#925b40');
    if(power>.002){
      alpha(g,power,()=>{r(g,x+2,y+3,4,4,'#e9ad59');r(g,x+3,y+3,2,4,'#fff0b6');});
    }
  }
  function lampLight(g,x,y,light,now,seed){
    const power=lampPower(light,now,seed);
    if(power<.002)return;
    // Apply AFTER the scene's blue night tint. Screen compositing illuminates
    // the existing ground, objects and characters instead of covering them.
    // Pixel-stepped ellipses retain the game's low-resolution aesthetic.
    const before=g.globalCompositeOperation??'source-over';
    g.globalCompositeOperation='screen';
    for(const e of lampEllipses)alpha(g,power*e.intensity,()=>{
      g.fillStyle=e.color;
      for(const [u,v,w,h] of e.runs)g.fillRect(Math.round(x+4+u),Math.round(y+e.y+v),w,h);
    });
    g.globalCompositeOperation=before;
  }
  function flowers(g,x,y,theme){
    const c=themes[theme].flower;
    r(g,x+2,y+9,10,4,'#708752');
    for(let i=0;i<4;i++){
      const u=x+3+i*2,v=y+5+i%2*2;r(g,u,v,1,6,'#4e7959');r(g,u-1,v,3,2,i%2?c:'#f1dfb3');r(g,u,v,1,1,'#e3b66f');
    }
  }
  function gullShadow(g,x,y,pose,light){
    if(light.night>.7)return;
    const width=pose.ground?8:Math.max(6,Math.round(14-pose.alt*.12)),offset=Math.round(pose.alt*.14);
    alpha(g,(pose.ground?.23:.18)*Math.max(.35,1-pose.alt/95)*(1-light.night),()=>{r(g,x-width/2+offset,y,width,2,'#254955');r(g,x-width/4+offset,y+2,Math.max(3,Math.round(width/2)),1,'#254955');});
  }
  function gull(g,x,y,pose,light){
    if(light.night>.7)return;
    const d=pose.facing,f=pose.frame,lift=[-5,-3,0,3,5,3,0,-3][f],tip=[-6,-5,-2,2,4,2,-2,-5][f];
    const v=y-Math.round(pose.alt),u=x;
    // Eight wing silhouettes: raised wings, power stroke, then recovery.
    // Draw in world-space with the beak leading the horizontal tangent.
    alpha(g,Math.min(1,(.7-light.night)*4),()=>{
      r(g,u-3*d,v-1,3,2,'#b9c7bf');
      r(g,u-2,v-1,5,3,'#f0e7cf');
      r(g,u+d*2-1,v-2,3,3,'#f6edda');
      r(g,u+d*4-(d<0?1:0),v-1,2,1,'#d8ac65');
      r(g,u+d*2,v-2,1,1,'#415d60');
      for(const side of [-1,1]){
        const b=u+side*2;
        r(g,b-(side<0?2:0),v+Math.round(lift*.35),3,2,'#e3e3d4');
        r(g,u+side*5-(side<0?2:0),v+lift,3,2,'#d3dcd2');
        r(g,u+side*7-(side<0?1:0),v+tip,2,1,'#536f72');
        // Fill the diagonal between body and wing so it remains attached.
        for(let i=1;i<5;i++)r(g,u+side*i,v+Math.round(lift*i/5),2,1,'#e0e3d7');
      }
    });
  }
  function surface(g,anchor,bx,by,now,light,w,h){
    const x=bx+anchor.x,y=by+anchor.y,seed=anchor.seed;
    if(x<-32||y<-32||x>w||y>h||light.night<=.25)return;
    const f=Math.floor(now/300+seed%11),u=x+5+f%8,v=y+8+(seed%12),len=3+f%5;
    alpha(g,light.night*.54,()=>{r(g,u,v,len,1,'#a3c2cf');r(g,u+3,v+4,len+2,1,'#82a8b6');});
  }
  function tint(g,w,h,light){
    if(light.alpha>.002)alpha(g,light.alpha,()=>r(g,0,0,w,h,light.color));
  }
  return {home,lantern,lampLight,flowers,shadow,surface,gull,gullShadow,tint};
}
