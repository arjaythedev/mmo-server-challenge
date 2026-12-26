// Visual motion in world canvas pixels. The only inputs from the game are the
// weight, the current stage and the time of the last confirmed pull.
const TAU=2*Math.PI;
const clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x));
const ease=x=>{x=clamp(x);return x*x*(3-2*x);};
const lerp=(a,b,t)=>a+(b-a)*t;

export function massProfile(weight){
  // Compress five orders of magnitude. Inertia grows more quickly at the
  // heavy end so a minnow can dart and a guardian must commit to a run.
  const m=clamp(Math.log10(Math.max(10,weight)/10)/5);
  const load=.045+.955*m;
  return {load,period:1200+5600*m*m,beat:240+750*m*m,
    length:20+38*m+108*m*m,travel:10+21*m,
    windup:145+390*m,haul:15-10*m};
}

// Body and lip use the same basis. Native atlas sprites point left. A bank
// shortens the visible body at a turn, never the distance to an unrelated tip.
export function linePose(p){
  const {dx,dy,vx,vy}=p;
  const speed=Math.hypot(vx,vy)||1,d=Math.hypot(dx,dy)||1;
  const side=vx>=0?1:-1;
  const bank=p.bankOverride??Math.abs(vy)/speed;
  const pitch=p.pitchOverride??side*Math.atan2(vy,Math.abs(vx))*.96;
  const reach=p.length*(.46-.13*bank*bank);
  const vxHead=side*Math.cos(pitch),vyHead=side*Math.sin(pitch);
  const lip=p.length*.018;
  return {...p,side,pitch,bank,reach,hookOffset:reach,
    hookX:dx+vxHead*reach-Math.sin(pitch)*lip,
    hookY:dy+vyHead*reach+Math.cos(pitch)*lip,
    facing:p.facing??(dx<0?-1:1),pullX:dx/d,pullY:dy/d};
}

export function fishRun(weight,time,layer,sincePull,stage,stageAge,width=524,height=296){
  const profile=massProfile(weight);
  const {load,period,beat,windup,haul}=profile;
  const legend=weight===1000000,giant=weight>=10000;
  const shore=layer===0||layer===3;
  const length=Math.min(profile.length,width*.32,height*.72);
  const travel=Math.min(profile.travel,width*.059);
  const open=width*.5-length*.5-travel-8;
  const center=Math.min(open,30+length*.5+travel);
  // Continuous path through phase changes. The change in cadence ramps in
  // from the instant the server advances the fight.
  const rate=legend?[1,1.24,.94,1.6,.84][stage]??1:1+.15*stage;
  const theta=t=>TAU*t/period+.27*Math.sin(t/860)+
    (rate-1)*.8*ease((t-time+stageAge)/500)*Math.sin((t-time+stageAge)/550);
  const kick=ms=>ms<=0||ms>=windup*2?0:Math.sin(Math.PI*ms/(windup*2))**2;
  function sample(dt){
    const t=time+dt,a=theta(t),o=Math.sin(a);
    const feedback=kick(sincePull+dt);
    const depth=layer===2?6:shore?43:24;
    const heave=(7+load*13)*Math.cos(a)+Math.sin(t/410)*(1+load*4);
    return {
      dx:center+travel*o-haul*feedback,
      dy:depth+(shore?heave*.5:heave)-(giant&&stage===2?10*ease((stageAge+dt)/900):0),
      feedback,runX:clamp(o-haul*feedback/travel,-2,1),runY:Math.cos(a)
    };
  }
  const p=sample(0),a=sample(-8),b=sample(8);
  const vx=(b.dx-a.dx)/.016,vy=(b.dy-a.dy)/.016;
  const surge=clamp(.45+.44*Math.cos(theta(time))+.11*Math.sin(time/330)-p.feedback*.28);
  const tension=clamp(.055+load*.56+(.14+load*.22)*surge+.2*p.feedback+.056*Math.sin(time*TAU/beat));
  const cycle=time/beat+.095*Math.sin(time/370);
  const roll=Math.sin(TAU*cycle);
  const tail=[0,1,2,3,4,3,1,0][Math.floor(cycle*8)%8];
  return linePose({...p,cast:false,phase:time,extension:1,bossStage:stage,stageAge,
    vx,vy,load,length,roll,surge,tension,tail,scale:length/(legend?76:38),
    f:p.feedback>.55?2:tension>.56?3:tension>.28?2:4,
    // Shore remapping uses the same motion, limited to a safe water cell.
    runVX:(b.runX-a.runX)/.016,runVY:(b.runY-a.runY)/.016,radius:travel});
}

export function shoreRun(p,dx,dy,u,v){
  // Use the middle of the water cell as the centre of the orbit. Only the
  // local run axes change, including the tangent used to orient the fish.
  const transverse=clamp(p.runX,-2,1)*6;
  const outward=clamp(p.runY,-1,1)*6;
  const length=Math.min(p.length,Math.hypot(dx,dy)*1.18);
  return linePose({...p,length,scale:p.scale*length/p.length,
    dx:dx+u*outward+v*transverse,dy:dy+v*outward-u*transverse,
    vx:6*(v*p.runVX+u*p.runVY),vy:6*(v*p.runVY-u*p.runVX),facing:u<0?-1:1});
}

// Land a small catch over the gunwale. Heavy catches come alongside,
// displacing water and staying under load until the angler can slacken off.
export function haulPose(last,age,duration,layer){
  const t=clamp(age/duration),pull=ease(t/.82),lift=Math.sin(Math.PI*pull);
  const mass=last.load,heavy=ease((mass-.26)/.43),sign=last.facing;
  const side=sign*(11+last.length*.52+heavy*10);
  const settle=layer===2?5:layer===1?11:9;
  const dx=lerp(last.dx,side,pull);
  const dy=lerp(last.dy,settle+heavy*12,pull)-(34-25*heavy)*lift;
  const tail=Math.floor(age/(54+mass*118))%5;
  const tilt=lift*(.88-heavy*.65)*sign;
  const fade=1-ease((t-.85)/.15);
  // The line now hauls the catch by its lip instead of simulating a new swim.
  const turn=ease(t/.26);
  return linePose({...last,dx,dy,vx:last.side,vy:0,tail,
    bankOverride:last.bank*(1-turn),pitchOverride:lerp(last.pitch,tilt,turn),
    feedback:lift,surge:mass*(1-pull),tension:(.4+mass*.6)*(1-pull*.75),
    landing:true,f:pull>.68?4:3,stageAge:last.stageAge+age,
    alpha:fade,haul:pull,roll:Math.sin(age/90),bossStage:last.bossStage});
}

// Wrap the cached sprites once, preserving pixel edges through a turn.
export function swimSprite(ctx,x,y,pose,draw){
  ctx.save();
  ctx.translate(Math.round(x),Math.round(y));
  ctx.rotate(pose.pitch);
  ctx.scale(-pose.side*(1-.28*pose.bank**2),1-.12*pose.bank**2);
  draw();
  ctx.restore();
}

// Eddies, spray and bubbles trail the tail. Particle paths use elapsed time,
// so rendering a second view of the same tick never advances the simulation.
export function paintDisplacement(g,x,y,p,now,deep){
  const power=p.load,swim=p.landing?1-p.haul*.78:p.surge;
  const n=Math.round(4+power*16),before=g.globalAlpha??1;
  const tx=x-(p.hookX-p.dx)*.92,ty=y-(p.hookY-p.dy)*.92;
  const ux=p.side*Math.cos(p.pitch),uy=p.side*Math.sin(p.pitch);
  const speed=.6+.5*swim;
  const span=p.length*(deep?.22:.13);
  for(let i=0;i<n;i++){
    const t=(now/(395+480*power)+i*.61803)%1;
    const trail=(2+t*speed*(10+power*38)),spread=(.35+t)*span*Math.sin(9*i);
    const u=tx-trail*ux-spread*uy;
    const v=ty-trail*uy+spread*ux-(deep?t*t*20:Math.sin(t*Math.PI)*power*8);
    g.globalAlpha=before*(1-t)*(.49+swim*.42);
    g.fillStyle=i%3?'#cdfbf2':'#73cfd7';
    const r=1+Math.round(power*1.6*(1-t));
    g.fillRect(Math.round(u),Math.round(v),r+(deep?0:1),r);
  }
  if(p.feedback>.02||p.landing){
    const pulse=p.landing?p.haul:p.feedback;
    for(let i=0;i<22;i++){
      const a=i*TAU/22,d=(.22+pulse*.45)*p.length;
      g.fillStyle=i%3?'#b5e6de':'#fff2b2';
      g.globalAlpha=before*(p.landing?1-p.haul:p.feedback)*.78;
      g.fillRect(Math.round(x+Math.cos(a)*d),Math.round(y+Math.sin(a)*d*.39),2+Math.round(power*2),1);
    }
  }
  g.globalAlpha=before;
}

// When a fish runs outwards the leader passes behind its body. Draw that
// sprite above the line, except when it would hide the angler or the boat.
export function runsAway(p){
  return p&&!p.cast && p.dx*(p.hookX-p.dx)+p.dy*(p.hookY-p.dy)>0 &&
    Math.hypot(p.dx,p.dy)>p.length*.5+20;
}
