import {swimSprite,fishRun} from './line-motion.js';
// Visual-only boss choreography. The server's reported phase drives the
// performance, never the reverse. No collision, timing or scoring changes.
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const wave=t=>.5-.5*Math.cos(t*2*Math.PI);
import {bossBySpecies} from './boss-catalog.js';
import {roamerBySpecies} from './roamer-ui.js';
const giantBySpecies=species=>bossBySpecies(species)??(roamerBySpecies(species)?{id:roamerBySpecies(species).region}:null);
export const landingDuration=(weight,species)=>weight===1000000?1800:roamerBySpecies(species)?1700:bossBySpecies(species)?1400:780;
// Regional bosses use large sprites and phase-specific, school-colored wakes.
export function regionalBossPose(now,age,layer,pulseAt,stage,stageAge,species){
  const weight=giantBySpecies(species)?.weight??roamerBySpecies(species)?.weight??12000;
  const p=fishRun(weight,age,layer,now-pulseAt,stage,stageAge);
  return {...p,scale:species>=52?4:3};
}
const regionalColors=['#e3ae66','#b7cee3','#9dd4a0','#b2a8ef'];
export function drawRegionalWake(ctx,x,y,pose,species){
  const b=giantBySpecies(species);if(!b)return;
  const t=pose.stageAge??0,stage=pose.bossStage??0,c=regionalColors[b.id-1],r=46+stage*7;
  ctx.fillStyle=c;
  for(let i=0;i<12;i++){
    const a=i*Math.PI/6+t*.002*(b.id===4?2:1),px=Math.round(x+Math.cos(a)*r),py=Math.round(y+Math.sin(a)*(15+stage*4));
    if(b.id===3&&stage>0){ctx.fillRect(px,py,2,2);ctx.fillRect(px+2,py+1,3,1);}
    else if(b.id===4){ctx.fillRect(px,py,4,1);ctx.fillRect(px+3,py-2,1,2);}
    else if(b.id===2){ctx.fillRect(px,py,3,1);ctx.fillRect(Math.round(2*x-px),py+4,2,1);}
    else{ctx.fillRect(px,py,2,1);ctx.fillRect(px+1,py-1,1,3);}
  }
}

export function bossPose(now,age,layer,pulseAt,stage=0,stageAge=age){
  return fishRun(1000000,age,layer,now-pulseAt,stage,stageAge);
}
export function createBossArt(sprite,blit){
  const leviathan=Array.from({length:5},(_,stage)=>Array.from({length:5},(_,frame)=>sprite(76,38,(rawR,rawP)=>{
    const r=(x,y,w,h,c)=>rawR(76-x-w,y,w,h,c),p=(points,c)=>rawP(points.map(([x,y])=>[76-x,y]),c);
    // Moonlit silhouette, cold surf, bright breach, fury, then a golden
    // catch. Keep the warm iris and the forked crown legible in silhouette.
    const [ink,shade,body,plate,lit,rim,belly,fin,gold,eye]=[
      ['#071530','#112d4b','#184563','#226482','#378b9a','#68dcd7','#438395','#286580','#8bc9b7','#ffdc6d'],
      ['#0a1736','#183961','#225683','#237f9d','#4ab6b6','#9af7dc','#78b7bd','#286783','#e7bb69','#ffd575'],
      ['#101e40','#153d62','#19668c','#278d9d','#70cfc2','#d4fff1','#9fded1','#246c91','#ffcf75','#ffac45'],
      ['#241333','#4d234b','#873452','#b84252','#f07355','#ffd892','#ffad79','#973556','#ffb543','#fff179'],
      ['#1e2039','#473053','#954738','#d57b39','#ffbb51','#fff6bb','#ffe092','#297981','#ffdf74','#7affed']
    ][stage],t=[0,2,4,1,-1][frame];
    // Sickle tail with a pair of distinct lobes. The tips sweep towards
    // each other while the tail joint stays fixed to the lateral line.
    p([[0,1+t],[8,4+t],[17,14],[22,16],[21,23],[15,25],[9,32-t],[0,37-t],[5,24],[6,19],[4,13+t]],ink);
    p([[2,3+t],[8,6+t],[16,15],[21,16],[19,22],[14,23],[8,31-t],[2,35-t],[7,22],[7,16]],fin);
    p([[2,3+t],[8,6+t],[17,15],[15,17],[9,10+t]],rim);
    p([[5,9+t],[16,18],[10,17]],shade);
    p([[7,20],[18,19],[9,23],[4,32-t]],body);
    p([[2,35-t],[12,22],[17,21],[9,30-t]],lit);
    p([[3,34-t],[14,24],[9,31-t]],gold);
    // Long dorsal sail and spurs, webbed between the rays.
    p([[19,16],[22,9],[29,9],[29,3],[37,6],[40,0],[46,4],[53,0],[60,7],[65,3],[66,12]],ink);
    p([[22,14],[23,10],[32,11],[30,5],[38,8],[40,1],[46,6],[53,1],[58,7],[64,5],[63,11]],fin);
    for(const [u,v] of [[22,9],[30,4],[40,1],[53,1],[64,5]]){
      p([[u,v],[u+3,v+2],[u+5,v+8],[u+2,v+5]],gold);
      r(u,v,2,1,rim);
    }
    // The broad armored shoulder narrows into a tail stalk. A strip of
    // reflected skylight wraps over the back and down the upper lip.
    p([[14,14],[22,12],[31,8],[44,5],[55,4],[64,6],[71,10],[76,17],[76,22],[72,28],[64,32],[53,34],[40,32],[28,27],[19,23],[14,23]],ink);
    p([[14,16],[23,13],[34,8],[51,5],[61,6],[69,10],[74,16],[75,21],[71,26],[64,30],[53,32],[40,30],[28,25],[17,22]],shade);
    p([[15,16],[30,10],[47,7],[59,6],[69,11],[74,18],[67,19],[56,22],[47,24],[29,22],[15,20]],body);
    p([[16,16],[34,9],[50,6],[61,7],[53,13],[32,16]],plate);
    p([[18,15],[33,9],[48,6],[60,6],[68,10],[58,8],[46,8],[32,11]],lit);
    p([[22,13],[37,7],[49,5],[59,5],[66,8],[56,7],[41,8]],rim);
    p([[20,22],[36,25],[51,26],[62,24],[71,23],[68,28],[58,31],[46,31],[32,27]],belly);
    p([[33,26],[48,27],[61,26],[66,28],[55,30],[45,29]],lit);
    // Staggered overlapping plates and a broken luminous lateral line.
    for(let j=0;j<3;j++)for(let i=0;i<5;i++){
      const x=23+i*6+(j%2)*3,y=14-Math.min(4,i+1)+j*4;
      p([[x,y],[x+5,y],[x+6,y+3],[x+3,y+5],[x,y+3]],j===0?body:shade);
      p([[x,y],[x+5,y],[x+5,y+2],[x+3,y+4],[x+1,y+2]],j===0?lit:j===1?plate:body);
      if(j===1||i===2)r(x+1,y,3,1,j===1?gold:rim);
      if(j===1)r(x+2,y+1,1,1,rim);
    }
    r(17,17,5,1,gold);r(20,16,4,1,gold);
    // Armored cheek, layered gill covers and a heavy underslung jaw.
    p([[52,9],[57,9],[63,17],[59,25],[52,29],[56,20]],ink);
    p([[51,9],[56,9],[60,15],[58,23],[53,26],[55,19]],plate);
    p([[50,10],[54,11],[57,18],[55,23],[53,25],[54,17]],gold);
    p([[58,8],[65,9],[71,13],[74,18],[67,19],[62,24],[61,16]],body);
    p([[58,8],[64,8],[71,12],[73,16],[69,13],[65,12]],lit);
    p([[61,23],[66,20],[74,20],[75,19],[76,23],[72,27],[66,27]],ink);
    p([[64,24],[70,24],[75,22],[71,27],[65,30],[59,31]],belly);
    p([[65,24],[70,24],[75,22],[72,25],[66,26]],rim);
    for(const x of [67,71])p([[x,20],[x+2,20],[x+1,23]],rim);
    r(72,18,3,2,lit);r(72,18,2,1,rim);
    // Gold orbital ring, dark pupil and two points of reflected light.
    r(61,12,8,6,ink);r(62,11,6,8,ink);r(62,13,6,4,gold);r(63,12,4,6,gold);
    r(63,13,4,4,eye);r(64,13,2,4,ink);r(63,13,2,1,'#fffce2');r(67,16,1,1,rim);
    p([[58,9],[62,10],[69,13],[65,13],[60,11]],gold);
    r(61,10,3,1,rim);r(62,20,2,1,lit);r(60,22,2,1,gold);
    // Swept pectoral fin and bright leading edge.
    p([[39,21],[50,20],[55,23],[51,32],[45,37],[38,38],[41,29]],ink);
    p([[41,22],[50,21],[53,24],[50,31],[45,35],[40,36],[43,29]],fin);
    p([[40,36],[47,30],[51,23],[53,23],[50,31],[45,35]],gold);
    p([[41,34],[45,28],[46,23],[49,23],[47,29]],lit);
    r(43,21,7,1,rim);r(50,22,3,1,gold);
    // Moving caustic highlights break across the raised shoulder plates.
    const glint=[0,2,4,6,8][frame];
    r(31+glint,10,5,1,rim);r(35+glint,9,4,1,rim);
    r(44+glint,7,4,1,rim);r(36+glint,12,2,1,lit);
    if(stage>=2){r(27+glint,21,3,1,gold);r(56,28,4,1,rim);r(64,8,2,1,rim);}
  })));
  function ring(g,x,y,rx,ry,color,phase=0){
    g.fillStyle=color;
    for(let i=0;i<18;i++){
      if((i+phase)%4===0)continue;
      const a=i*Math.PI/9,u=Math.round(x+Math.cos(a)*rx),v=Math.round(y+Math.sin(a)*ry);
      g.fillRect(u,v,Math.abs(Math.sin(a))>.6?3:1,Math.abs(Math.cos(a))>.7?2:1);
    }
  }
  function drawEncounter(g,x,y,pose){
    const stage=pose.bossStage??0,t=pose.stageAge??0,px=x+pose.dx,py=y+pose.dy,s=leviathan[stage][pose.tail];
    const pulse=Math.floor(t/110);
    if(stage===0){
      ring(g,px,py,76+Math.floor(wave(t/1900)*9),31,'#376774',pulse);
      ring(g,px-8,py+9,59,23,'#285260',pulse+1);
    }else if(stage===1){
      for(let i=0;i<10;i++){
        const u=Math.round(px-66+((t*.055+i*17)%136)),v=Math.round(py-34+(i%5)*15);
        g.fillStyle=i%2?'#6baba6':'#a4c7bd';g.fillRect(u,v,6+i%3*3,1);g.fillRect(u+3,v+2,3,1);
      }
      ring(g,px,py,78,36,'#72a6a8',pulse);
    }else{
      ring(g,px,py+7,78+Math.floor(wave(t/1000)*9),34,stage===3?'#e69a83':stage===4?'#ffe3a1':'#9fbbb0',pulse);
      ring(g,px,py+7,61,25,'#b8c6ad',pulse+2);
      for(let i=0;i<12;i++){
        const u=Math.round(px-55+(i*17)%117),v=Math.round(py+28-((t*.04+i*11)%79));
        g.fillStyle=i%3===0?'#e0bf80':'#a3c8bd';g.fillRect(u,v,2,1);if(i%3===0)g.fillRect(u+1,v-1,1,3);
      }
    }
    swimSprite(g,px,py,pose,()=>blit(g,s,-s.w*pose.scale/2,-s.h*pose.scale/2,pose.scale));
    // Small bright streaks outside the silhouette at high tension.
    if(pose.tension>.8){g.fillStyle='#c1d8ca';for(let i=0;i<7;i++){
      const side=i%2?1:-1;
      g.fillRect(Math.round(px-pose.side*(28+i*6)),Math.round(py+side*(28+(pulse+i*3)%8)),3,1);
    }}
  }
  function portrait(g,w,h){
    const s=leviathan[4][0],scale=Math.max(1,Math.floor(Math.min(w/s.w,h/s.h)));
    blit(g,s,(w-s.w*scale)/2,(h-s.h*scale)/2,scale);
  }
  return {drawEncounter,portrait};
}
