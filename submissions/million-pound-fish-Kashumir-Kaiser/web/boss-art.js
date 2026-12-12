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
  const b=giantBySpecies(species);stage=clamp(Math.trunc(stage),0,2);
  const scale=species>=52?4:3;
  const t=Math.max(0,stageAge),speed=[1,0.72,0.9,1.36][b.id-1];
  const surge=wave(t*speed/[1700,1100,800][stage]),roll=Math.sin(t*speed/[400,280,190][stage]);
  const feedback=clamp(1-(now-pulseAt)/450,0,1),tension=clamp(.52+stage*.12+.2*surge+.12*feedback,0,1);
  return {cast:false,load:1,tension,f:tension>.72?3:2,scale,extension:1,feedback,phase:age,dx:80+18*surge-6*feedback,dy:23+roll*(8+stage*5),tail:Math.floor(t*speed/[155,110,80][stage])%5,bossStage:stage,stageAge:t,hookOffset:scale*16};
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
  stage=clamp(Math.trunc(stage),0,4);
  const t=Math.max(0,stageAge),feedback=clamp(1-(now-pulseAt)/500,0,1);
  const surge=wave(t/[2600,1250,1800,720,2300][stage]),roll=Math.sin(t/[720,280,450,130,560][stage]);
  const tension=clamp([.64,.75,.86,.95,.73][stage]+.15*roll+.12*feedback,0,1);
  const dx=[103+17*surge,109+23*surge,88+16*surge,108+24*surge,96+12*surge][stage]-4*feedback;
  const dy=(layer===2?6:17)+[14+22*surge,29*roll,-9-25*surge,35*roll,-16-10*surge][stage];
  return {cast:false,load:1,tension,f:tension>.72?3:2,scale:2,extension:1,feedback,
    phase:age,dx,dy,tail:Math.floor(t/[180,95,125,65,165][stage])%5,bossStage:stage,stageAge:t,hookOffset:70};
}
export function createBossArt(sprite,blit){
  const leviathan=Array.from({length:5},(_,stage)=>Array.from({length:5},(_,frame)=>sprite(76,38,(rawR,rawP)=>{
    const r=(x,y,w,h,c)=>rawR(76-x-w,y,w,h,c),p=(points,c)=>rawP(points.map(([x,y])=>[76-x,y]),c);
    const [dark,mid,light,belly,gold,eye]=[
      ['#102938','#1d4354','#335e6b','#2e505b','#55736b','#adc5ad'],
      ['#183542','#356276','#69969a','#537b80','#b1a67a','#f0d79e'],
      ['#1c3645','#4c7889','#8fb4b0','#719b97','#e4b76b','#fff0b3'],
      ['#291f38','#74405e','#e08680','#925763','#ff995a','#ffedd1'],
      ['#253a45','#79684d','#f1d699','#b0b4a2','#ffefb5','#fff9dd']
    ][stage],t=[0,2,4,1,-2][frame];
    // Split crescent tail, sweeping spine, heavy jaw and armoured fins.
    p([[1,3+t],[9,7+t],[15,13],[21,12],[30,7],[40,5],[52,3],[63,6],[70,10],[74,16],[76,21],[72,27],[63,31],[50,34],[38,31],[30,28],[20,23],[15,24],[9,31-t],[1,35-t],[5,19]],dark);
    p([[16,17],[24,14],[33,9],[44,8],[55,6],[64,9],[71,15],[73,21],[68,25],[59,29],[49,30],[37,27],[28,24],[19,20]],mid);
    p([[24,21],[39,24],[53,23],[66,20],[72,20],[68,25],[59,29],[49,30],[37,27],[29,25]],belly);
    p([[26,13],[28,4],[34,7],[38,10],[43,2],[48,7],[55,2],[58,7],[63,4],[66,10]],dark);
    p([[31,12],[38,10],[49,9],[58,9],[64,12],[61,15],[48,14],[35,15]],light);
    p([[39,24],[45,35],[51,37],[54,28],[50,24]],dark);
    p([[41,25],[46,34],[49,34],[49,27]],mid);
    p([[15,17],[7,9+t],[8,18],[7,29-t],[15,23]],light);
    r(60,12,5,1,dark);r(64,14,3,3,dark);r(64,14,2,2,eye);r(65,15,1,1,'#f9eac0');
    r(69,22,5,1,dark);r(66,24,4,1,dark);r(57,16,2,6,dark);r(58,16,1,4,light);
    for(let i=0;i<5;i++){
      const x=30+i*6,y=15-((i+1)%3);
      r(x,y,3,1,gold);r(x+1,y+1,2,1,light);
      if(stage>=2){r(x+1,y+3,1,2,gold);r(x+2,y+4,1,1,gold);}
    }
    if(stage>=2){r(46,4,2,1,gold);r(56,5,2,1,gold);r(70,17,2,1,light);r(67,27,2,1,gold);}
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
    blit(g,s,px-s.w*pose.scale/2,py-s.h*pose.scale/2,pose.scale);
    // Small bright streaks outside the silhouette at high tension.
    if(pose.tension>.8){g.fillStyle='#c1d8ca';for(let i=0;i<7;i++){
      const side=i%2?1:-1;
      g.fillRect(Math.round(px+28+i*6),Math.round(py+side*(28+(pulse+i*3)%8)),3,1);
    }}
  }
  function portrait(g,w,h){
    const s=leviathan[4][0],scale=Math.max(1,Math.floor(Math.min(w/s.w,h/s.h)));
    blit(g,s,(w-s.w*scale)/2,(h-s.h*scale)/2,scale);
  }
  function landed(g,x,y,age){
    const t=clamp(age/1800,0,1),lift=Math.sin(Math.PI*t),s=leviathan[4][Math.floor(age/120)%5];
    const px=x+88-48*t,py=y+22-66*lift,scale=2;
    ring(g,x+62,y+25,30+Math.floor(t*52),9+Math.floor(t*19),'#b5d6c3',Math.floor(age/100));
    if(t<.8){
      for(let i=0;i<16;i++){
        const u=Math.round(px+(i%8-3.5)*12),v=Math.round(py-10-((age*.025+i*8)%32));
        g.fillStyle=i%3===0?'#ffe2a0':'#accfc0';g.fillRect(u,v,2,1);
        if(i%3===0)g.fillRect(u+1,v-1,1,3);
      }
    }
    blit(g,s,px-s.w*scale/2,py-s.h*scale/2,scale);
  }
  return {drawEncounter,portrait,landed};
}
