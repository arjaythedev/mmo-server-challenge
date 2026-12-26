// Cosmetic response to a confirmed missed pull or break. Coordinates are
// relative to the rod bearer. Movement and the next cast interrupt it.
import {linePose} from './line-motion.js';
const clamp=x=>Math.min(1,Math.max(0,x));
const smooth=x=>clamp(x)**2*(3-2*clamp(x));
export const ESCAPE_MS=1430;

export function failedPull(p,age){
  if(p.cast||age<0||age>570)return p;
  const t=age/570,jolt=Math.sin(Math.PI*Math.sqrt(t))*(1-t);
  return {...p,slip:jolt,tension:clamp(p.tension+.75*jolt),
    surge:clamp(p.surge+.8*jolt),feedback:p.feedback*(1-jolt)};
}

export function escapePose(last,age,deep=false){
  if(!last||last.cast||age<0||age>=ESCAPE_MS)return null;
  const fraction=age/ESCAPE_MS,release=smooth((age-75)/130);
  const flight=clamp((age-122)/1000),size=last.load;
  const rush=flight*flight*(2-flight);
  const dash=(85+28*size)*rush;
  const far=Math.hypot(last.dx,last.dy)||1;
  const u=last.dx/far,v=last.dy/far;
  // A fish with slack heads out to sea, away from the angler. Keep the
  // last swim heading through the initial jolt, turn before accelerating.
  const dx=last.dx+dash*u,dy=last.dy+dash*v;
  const turn=smooth((age-40)/159);
  const speed=Math.hypot(last.vx,last.vy)||1;
  const dive=smooth((age-525)/550);
  const scale=1-.42*dive;
  const p=linePose({...last,dx,dy,vx:last.vx/speed*(1-turn)+u*turn,
    vy:last.vy/speed*(1-turn)+v*turn,scale:last.scale*scale,length:last.length*scale,
    escape:true,fraction,age,deep,origin:last,alpha:1-dive,release,
    tension:(last.tension+(1-last.tension)*smooth(age/70))*(1-release),
    feedback:Math.sin(Math.PI*clamp((age-104)/460)),surge:1-.86*dive,
    tail:Math.floor(age/(35+50*size))%5,
    stageAge:last.stageAge+age,phase:last.phase+age,f:age<110?3:age<475?4:2});
  return p;
}

// Shortening leader, loose end, and a burst of frayed fibers at separation.
export function brokenLeader(g,tipX,tipY,x,y,p,color){
  const q=clamp((p.age-83)/500),unwind=1-(1-q)**3;
  const down=15*unwind,fore=.61*(1-unwind);
  const endX=tipX+(x-tipX)*fore+6*p.facing*unwind;
  const endY=tipY+(y-tipY)*fore+down;
  const wave=Math.sin(q*11)*(1-q)*13;
  const before=g.globalAlpha??1;
  g.globalAlpha=before*(1-smooth((p.age-970)/375));
  g.beginPath();g.strokeStyle=color;g.lineWidth=1;
  g.moveTo(tipX,tipY);
  g.quadraticCurveTo((tipX+endX)/2+wave,(tipY+endY)/2-2*wave,endX,endY);
  g.stroke();
  if(q<1){
    g.fillStyle='#ffe7a7';
    g.fillRect(Math.round(endX)-1,Math.round(endY)-1,3,2);
  }
  g.globalAlpha=before;
}

export function escapeWake(g,x,y,p){
  const prior=g.globalAlpha??1;
  const a=p.origin;
  if(p.age>=80&&p.age<=430){
    const t=(p.age-80)/350;
    const bx=x+a.hookX*.63+9*a.facing,by=y+a.hookY*.63-2;
    for(let j=0;j<10;j++){
      const angle=j*.628,r=2+Math.sqrt(t)*(j%2?11:17);
      g.globalAlpha=prior*(1-t);
      g.fillStyle=j%2?'#fff8ca':'#ffae68';
      for(let k=0;k<4;k++)g.fillRect(Math.round(bx+Math.cos(angle)*(r+k)),Math.round(by+Math.sin(angle)*(r+k)+6*t*t),2,2);
    }
  }
  // Three progressively larger rings stay behind the diving tail.
  for(let j=0;j<3;j++){
    const t=clamp((p.age-200-j*241)/740);
    if(!t||t===1)continue;
    const cx=x+a.dx+a.pullX*j*17,cy=y+a.dy+a.pullY*j*17;
    const r=(6+24*t)*(1+a.load*.68);
    g.globalAlpha=prior*(1-t)*.83;
    for(let i=0;i<40;i++){
      const k=i*Math.PI/20;
      g.fillStyle=i%3?'#cfefe0':'#6bc5cf';
      const lift=p.deep?16*t:Math.sin(Math.PI*t)*((i*7)%17);
      const px=Math.round(cx+Math.cos(k)*r),py=Math.round(cy+Math.sin(k)*r*.43);
      if(i%4!==1)g.fillRect(px,py,3,1);
      if(i%3===0)g.fillRect(px,Math.round(py-lift),2,3);
    }
  }
  g.globalAlpha=prior;
}
