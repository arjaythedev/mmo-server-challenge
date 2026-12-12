// Character presentation only. All positions, layers and gear levels come from
// existing authoritative snapshots; these helpers never emit commands.
const unit=v=>Math.max(0,Math.min(1,v));
export const hatStyles=[
  {name:'Harbor gold',color:'#fff0b2'},{name:'Sea glass',color:'#88d6c7'},
  {name:'Coral red',color:'#ed9d8c'},{name:'Moon pearl',color:'#d4c9f5'}
];
export const blankStyles=[
  {name:'Cane',shaft:'#ebcd94',grip:'#674b38',reel:'#c8d3b7'},
  {name:'Treated ash',shaft:'#d7ab78',grip:'#765243',reel:'#e1cf97'},
  {name:'Sea alloy',shaft:'#a9c8c4',grip:'#46575c',reel:'#91c8c2'},
  {name:'Deepsteel',shaft:'#8ba9bf',grip:'#344a5c',reel:'#d0d7da'},
  {name:'Gilded',shaft:'#f5d380',grip:'#6e4d42',reel:'#ffe7a4'}
];
export const lineStyles=[
  {name:'Plain',color:'#e6e0c7'},{name:'Braided',color:'#a8d4c5'},
  {name:'Marine',color:'#8fc6df'},{name:'Deepwater',color:'#c2b4e3'},
  {name:'Golden',color:'#f1d18a'}
];
export const visualIndex=(v,n)=>Math.max(0,Math.min(n-1,Number.isFinite(v)?Math.trunc(v):0));
export function equipmentLook(blank=0,line=0){
  return {blank:blankStyles[visualIndex(blank,5)],line:lineStyles[visualIndex(line,5)]};
}
export function idleFrame(now,seed=0){
  const t=now+seed*173,blink=((t%4300)+4300)%4300;
  return blink>=4100?2:Math.floor(t/640)%2?1:0;
}
export function recordLayer(state,layer,now,jump=false){
  if(jump||state.layer===undefined){state.layer=layer;state.transition=null;return;}
  if(state.layer!==layer){
    const from=state.layer;state.layer=layer;
    state.transition=(Math.abs(from-layer)===1&&from!==3&&layer!==3||(from===1&&layer===3)||(from===3&&layer===1))?{from,to:layer,at:now}:null;
  }
  if(state.transition&&now-state.transition.at>=transitionDuration(state.transition))state.transition=null;
}
export function transitionDuration(tr){
  return tr.from===2||tr.to===2?620:440;
}
export function transitionPose(tr,now){
  if(!tr)return null;const t=(now-tr.at)/transitionDuration(tr);
  if(t<0||t>=1)return null;
  const ease=t*t*(3-2*t),diving=tr.from===2||tr.to===2;
  return {from:tr.from,to:tr.to,t,ease,diving,step:Math.min(3,Math.floor(t*4)),splash:Math.sin(Math.PI*t)};
}
export function createFootprints(){
  const marks=[];let carried=0,foot=0;
  function clear(){marks.length=0;carried=0;foot=0;}
  function advance(ax,ay,bx,by,layer,now,mask){
    const dx=bx-ax,dy=by-ay,d=Math.hypot(dx,dy);
    if((layer!==0&&layer!==3)||d>=100){carried=0;return;}
    if(d<.01)return;
    const interval=6.5;
    for(let n=interval-carried;n<=d;n+=interval){
      const u=ax+dx*n/d,v=ay+dy*n/d,cx=Math.floor(u/25),cy=Math.floor(v/25);
      // Only sand/grass on authoritative land; no plank or building prints.
      const tx=cx%50-24,ty=cy%50-24;
      if(cx<0||cx>=400||cy<0||cy>=400||mask(cx,cy)!==(layer===3?8:1)||tx>=7)continue;
      const edge=Math.max(Math.abs(tx),Math.abs(ty)),sand=edge>=5;
      const side=foot++%2===0?1:-1;
      marks.push({x:u-dy/d*side*1.7,y:v+dx/d*side*1.7,at:now,sand,wet:edge>=6,dir:Math.abs(dx)>Math.abs(dy)?1:0});
      if(marks.length>24)marks.shift();
    }
    carried=(carried+d)%interval;
  }
  function draw(g,now,ox,oy,scale,w,h){
    while(marks.length&&now-marks[0].at>1900)marks.shift();
    const before=g.globalAlpha??1;
    for(const m of marks){
      const x=Math.round(ox+m.x*scale),y=Math.round(oy+m.y*scale),age=now-m.at;
      if(x<-4||y<-4||x>w+4||y>h+4)continue;
      g.globalAlpha=before*(1-unit(age/1900))*(m.sand?.7:.38);
      g.fillStyle=m.wet?'#8f846b':m.sand?'#b29a75':'#526f48';
      g.fillRect(x-1,y-1,m.dir?3:2,m.dir?2:3);
      if(age<220&&m.sand){g.globalAlpha=before*(1-age/220)*.36;g.fillStyle='#e9d4a2';g.fillRect(x+2,y-2,2,1);g.fillRect(x-3,y+1,1,1);}
    }
    g.globalAlpha=before;
  }
  return {clear,advance,draw,count:()=>marks.length};
}
export function paintGear(target,blank,line){
  const g=target.getContext('2d'),{blank:b,line:l}=equipmentLook(blank,line);
  g.clearRect(0,0,target.width,target.height);
  const r=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(x,y,w,h);};
  g.strokeStyle=b.grip;g.lineWidth=4;g.beginPath();g.moveTo(9,29);g.lineTo(23,19);g.stroke();
  g.strokeStyle=b.shaft;g.lineWidth=2;g.beginPath();g.moveTo(21,20);g.quadraticCurveTo(42,1,56,5);g.stroke();
  for(const [x,y] of [[29,13],[42,6],[53,5]])r(x,y,2,2,b.reel);
  r(17,20,6,6,b.grip);r(18,21,4,4,b.reel);r(19,22,2,2,b.grip);
  g.strokeStyle=l.color;g.lineWidth=1;g.beginPath();g.moveTo(56,5);g.quadraticCurveTo(58,16,50,25);g.stroke();
  r(46,24,7,6,b.grip);r(47,25,5,4,l.color);r(48,26,3,2,b.grip);
}
export function paintSplash(g,px,py,pose,now){
  const before=g.globalAlpha??1,t=pose.t;
  g.globalAlpha=before*pose.splash;
  const spread=4+Math.round(t*15);
  g.fillStyle=pose.diving?'#a6d9d2':'#c5e1d3';
  for(let i=0;i<8;i++){
    const side=i%2?-1:1,x=Math.round(px+side*(spread+(i>>1)*3)),y=Math.round(py-3-(i>>1)*2-Math.sin(t*Math.PI)*8);
    g.fillRect(x,y,i%3===0?2:1,1);
  }
  g.fillRect(Math.round(px-spread),Math.round(py+5),4,1);g.fillRect(Math.round(px+spread-4),Math.round(py+5),4,1);
  g.globalAlpha=before;
}
