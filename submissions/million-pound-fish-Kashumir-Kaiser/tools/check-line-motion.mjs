// Follow the same samples the world canvas uses, independently of socket timing.
import assert from 'node:assert/strict';
import {fishRun,shoreRun,massProfile,haulPose,swimSprite,runsAway} from '../web/line-motion.js';

const weights=[10,75,400,1200,10_000,120_000,1_000_000];
let previous=null;
for(const weight of weights){
  const profile=massProfile(weight);
  if(previous){
    for(const key of ['length','windup','period','load','beat'])assert(profile[key]>previous[key],key);
    assert(profile.haul<previous.haul);
  }
  previous=profile;
  for(const [w,h] of [[295,525],[524,295],[384,256]]){
    const sample=t=>fishRun(weight,t,1,t-1280,1,t,w,h);
    const turn=new Set();
    for(let t=20;t<9200;t+=79){
      const pose=sample(t);
      assert(Number.isFinite(pose.hookX+pose.hookY+pose.pitch+pose.tension));
      assert(pose.tension>=0&&pose.tension<=1);
      assert(Math.abs(pose.dx)+pose.length/2<w/2);
      turn.add(runsAway(pose));
      const course=(at)=>{
        const l=at(t-8),p=at(t),r=at(t+8);
        const dx=r.dx-l.dx,dy=r.dy-l.dy,speed=Math.hypot(dx,dy);
        if(speed<.0001)return;
        // Project the left-facing native sprite through the actual transform.
        let pitch,face;
        swimSprite({save(){},translate(){},restore(){},rotate:a=>pitch=a,
          scale:x=>face=-Math.sign(x)},0,0,p,()=>{});
        assert(face*(dx*Math.cos(pitch)+dy*Math.sin(pitch))/speed>.99,'fish swims head first');
        const hx=p.hookX-p.dx,hy=p.hookY-p.dy;
        assert((dx*hx+dy*hy)/speed/p.length>.30,'line follows the moving lip');
      };
      course(sample);
      for(const [x,y] of [[1,0],[-1,0],[0,1],[0,-1]]){
        course(ms=>shoreRun(sample(ms),x*61,y*61,x,y));
      }
    }
    assert.equal(turn.size,2,'fish runs out and back');
    const last=sample(1537),begin=haulPose(last,0,1000,1),end=haulPose(last,1000,1000,1);
    for(const k of ['dx','dy','hookX','hookY','pitch','bank'])assert(Math.abs(last[k]-begin[k])<1e-6,k);
    assert.equal(end.alpha,0);
  }
}
const land=w=>haulPose(fishRun(w,1465,1,Infinity,0,1465),460,1100,1);
assert(land(10).dy<0&&land(1_000_000).dy>0,'small catch clears gunwale, giant stays alongside');
console.log('Verified weight response, heading, lip attachment, clearance and landing at sea and at four pier orientations.');
