// Character presentation only. All positions, layers and gear levels come from
// existing authoritative snapshots; these helpers never emit commands.
const unit=v=>Math.max(0,Math.min(1,v));
export const hatStyles=[
  {name:'Harbor gold',color:'#ffdf56',shade:'#b9512a',body:'#ff9d22'},
  {name:'Sea glass',color:'#88efce',shade:'#165b6b',body:'#22b6a0'},
  {name:'Coral red',color:'#ff8e76',shade:'#952845',body:'#ec4256'},
  {name:'Moon pearl',color:'#dbc8ff',shade:'#653f8d',body:'#ab84ef'}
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

// All sprite drawing below runs when the atlas is built. The same head,
// oilskin and hat band are registered to each walking, rowing and grip pose.
const ink='#1a2838',leather='#583438',boot='#253041',skin='#ffce94',tan='#c96d4a';
const oilskins=[
  ['#37685d','#60a887','#baeb93'],
  ['#b9512a','#ff9d22','#ffdf56'],
  ['#963343','#e95451','#ff9982'],
  ['#256a8b','#42b0bf','#8ef0e2']
];
const frames=(n,make)=>Array.from({length:n},(_,i)=>make(i));
const faceLeft=(r,width)=>(x,y,w,h,c)=>r(width-x-w,y,w,h,c);
const offset=(r,u,v)=>(x,y,w,h,c)=>r(u+x,v+y,w,h,c);
const castLean=[0,-2,-3,1,3,1],fishLean=[2,0,-1,-3,-1];
const castHands=[[-3,-13],[-10,-17],[-10,-22],[8,-16],[10,-10],[9,-12]];

function souwester(r,suit,side,back,blink){
  // Four rows of skin beneath the brim. Keep hair visible on both profiles.
  r(-6,5,12,5,ink);r(-4,10,8,2,ink);
  r(-5,6,10,4,leather);r(-4,9,8,2,leather);
  if(back){
    r(-4,7,7,1,'#945542');r(-4,8,2,2,'#77413a');r(2,8,2,1,'#77413a');
  }else{
    r(side?-1:-4,6,side?6:8,4,tan);r(side?0:-3,7,side?5:6,4,skin);
    if(side){
      r(-3,8,2,2,tan);r(-3,8,1,1,skin);r(5,8,1,1,skin);
      r(2,blink?8:7,2,blink?1:2,ink);r(0,9,2,1,'#ee7b5f');
    }else{
      for(const x of [-3,1]){
        r(x,blink?8:7,2,blink?1:2,ink);
        if(!blink)r(x,7,1,1,'#fff9d6');
      }
      r(-4,9,2,1,'#fd8a66');r(2,9,2,1,'#fd8a66');r(-1,10,2,1,'#ad5843');
    }
  }
  paintHat(r,...suit);
}
function paintHat(r,shade,body,light){
  r(-4,0,8,1,ink);r(-5,1,10,4,ink);r(-6,3,12,2,ink);
  r(-8,5,16,1,ink);r(-7,4,14,3,ink);
  r(-4,1,8,3,body);r(-3,1,5,1,light);r(-4,2,3,1,light);r(-3,2,1,1,'#fff9d6');
  r(-5,3,10,1,shade);r(-4,3,8,1,'#fff0b2');
  r(-6,4,12,1,body);r(-7,5,14,1,shade);r(-6,5,11,1,light);
}
function coat(r,[shade,body,light],side,back){
  r(-5,10,10,6,ink);r(-4,11,8,5,shade);
  r(-3,11,6,4,body);r(-3,12,2,2,light);
  if(back||side){
    // Tackle satchel with an enamel clasp.
    const x=side?-6:-3,w=side?4:6;
    r(x,11,w,5,ink);r(x+1,12,w-2,3,'#a65235');r(x+1,12,w-2,2,'#de8542');
    r(x+1,13,w-2,1,leather);r(x+1,13,2,1,'#ffda72');
  }else{
    r(-1,11,2,4,'#883e27');r(-1,12,1,1,'#fff5b6');r(-1,14,1,1,'#fff5b6');
  }
  r(side?0:-4,11,side?5:8,1,'#863238');r(side?1:-3,12,side?3:6,1,'#f45237');
}
function mitten(r,x,y){
  r(x-2,y-1,4,3,ink);r(x-1,y-2,2,5,ink);
  r(x-1,y-1,2,3,tan);r(x-1,y-1,2,2,skin);
}
function travel(raw,suit,dir,frame,seated){
  const side=dir===1||dir===2,back=dir===3;
  const phase=(frame+7)%8,walking=!seated&&frame>=1&&frame<=8;
  const swing=walking?[3,2,0,-2,-3,-2,0,2][phase]:0;
  const bob=seated?(frame===2||frame===3?-1:0):frame===9||walking&&(phase===2||phase===6)?-1:0;
  const blink=frame===(seated?4:10),[shade,body,light]=suit;
  const r=offset(dir===1?faceLeft(raw,20):raw,10+(side?1:0),1+bob);
  if(!seated){
    for(const s of [-1,1]){
      const x=side?s*swing:s*2,lift=walking&&s*swing<0?2:0;
      const foot=18-bob-lift;
      r(x-2,14,4,foot-13,ink);r(x-1,15,2,foot-14,'#456077');
      r(x-1,foot-1,2,1,'#8493a2');r(x-2,foot,5,2,boot);
      r(x-1,foot,3,1,leather);
    }
  }
  coat(r,suit,side,back);
  if(side){
    const reach=seated?[2,4,1,2,2][frame]:-swing;
    for(let y=11;y<=13;y++){
      const x=Math.round(reach*(y-11)/3);
      r(x-2,y,5,1,ink);r(x-1,y,3,1,body);r(x-1,y,1,1,light);
    }
    mitten(r,reach,13);
  }else{
    for(const s of [-1,1]){
      const x=s*(seated&&frame===1?6:5),y=seated?(frame===2?12:13):14+s*Math.sign(swing)*(back?1:-1);
      r(x-2,10,4,y-9,ink);r(x-1,11,2,y-10,s<0?body:shade);
      r(x-1,11,2,1,s<0?light:body);mitten(r,x,y);
    }
  }
  souwester(r,suit,side,back,blink);
  return {hatX:2+(dir===1?-1:dir===2?1:0),hatY:1+bob};
}
function grip(r,p,suit,f,cast){
  const base=cast?15:13,c=base+(cast?castLean:fishLean)[f],v=!cast&&f===3?2:1;
  const x=cast?base+castHands[f][0]:22,y=cast?24+castHands[f][1]:[10,11,10,8,10][f];
  const sole=cast?24:22,[shade,body,light]=suit;
  for(const s of [-1,1]){
    p([[base+s,14],[base+5*s,14],[base+8*s,sole-1],[base+3*s,sole-1]],ink);
    p([[base+2*s,15],[base+4*s,15],[base+7*s,sole-2],[base+4*s,sole-2]],'#44617b');
    r(base+6*s-3,sole-2,6,2,boot);r(base+6*s-2,sole-2,3,1,leather);
  }
  p([[c-4,11],[c+4,11],[base+5,18],[base-5,18]],ink);
  p([[c-3,11],[c+3,11],[base+4,17],[base-4,17]],shade);
  const upper=offset(r,c,v);
  coat(upper,suit,true,false);
  souwester(upper,suit,true,false,!cast&&f===3);
  // Elbows follow the shoulder, hands follow the rod anchor.
  const elbowX=Math.round((c+x)/2)-2,elbowY=Math.min(14,Math.round((12+y)/2)+3);
  p([[c-2,11],[elbowX,elbowY-3],[x,y-2],[x+1,y+2],[elbowX,elbowY+3],[c-3,14]],ink);
  p([[c-2,12],[elbowX,elbowY-2],[x,y-1],[x,y+1],[elbowX,elbowY+2],[c-2,13]],body);
  r(c-2,12,2,1,light);mitten(r,x,y);
  return {hatX:c-8,hatY:v};
}
function dive(raw,[shade,body,light],dir,step){
  const r=dir===1?faceLeft(raw,20):raw,side=dir===1||dir===2;
  for(const s of [-1,1]){
    const x=10+s*3,y=16+(s<0?step:1-step)*2;
    r(x-2,13,4,y-12,ink);r(x-2,y,4,2,shade);
    r(x-3,y+1,6,2,body);r(x-2,y+1,2,1,light);
    r(x-4,9,8,5,ink);r(x-3,10,6,2,shade);
  }
  r(4,3,12,7,ink);r(6,1,8,14,ink);r(5,2,10,8,body);r(7,2,6,1,light);
  if(dir!==3){
    const x=side?8:5;
    r(x,4,10,6,ink);r(x+1,5,8,3,'#267799');r(x+1,5,7,1,'#91e8df');
    r(x+3,5,1,2,'#f2ffdf');r(x+7,7,2,1,'#50c9cb');
    r(x+3,9,4,2,'#8ab4ad');r(x+4,9,2,1,ink);
  }
  r(8,12,4,2,light);r(9,12,2,1,shade);
  if(dir!==0){
    const x=side?3:7;
    r(x,7,5,9,ink);r(x+1,8,3,7,'#52768b');r(x+1,8,1,6,'#a6d6cd');r(x+1,10,3,1,body);
  }
  r(17,3-step*2,2,2,'#57b6cc');r(17,3-step*2,1,1,'#d8fff3');r(16,6-step,1,1,'#9dece3');
}
export function createAnglerSprites(sprite){
  // Register the hat at the same time as the frame. This keeps the chosen
  // colour in place during blinks, boarding, sitting and the backswing.
  function figure(w,h,paint){
    let crown;
    const frame=sprite(w,h,(r,p)=>{crown=paint(r,p);});
    return Object.assign(frame,crown);
  }
  const roles=(w,h,n,paint)=>oilskins.map(suit=>frames(4,d=>frames(n,f=>figure(w,h,r=>paint(r,suit,d,f)))));
  const gripping=cast=>oilskins.map(suit=>frames(cast?6:5,f=>figure(cast?30:26,cast?27:25,(r,p)=>grip(r,p,suit,f,cast))));
  return {
    hats:hatStyles.map(h=>sprite(16,7,r=>paintHat(offset(r,8,0),h.shade,h.body,h.color))),
    people:roles(20,23,11,travel),anglers:gripping(false),casts:gripping(true),castHands,
    seated:roles(20,17,5,(r,s,d,f)=>travel(r,s,d,f,true)),diver:roles(20,22,2,dive)
  };
}

// Two hull passes share a waterline. A flat transom at the stern makes
// the heading readable even when the oars and occupant cover the benches.
export function paintSkiff(raw,poly,dir,front){
  const r=dir===1?faceLeft(raw,34):raw;
  const p=dir===1?(pts,c)=>poly(pts.map(([x,y])=>[34-x,y]),c):poly;
  const rail='#ffe3a9',edge='#ae5c32',board='#de8b46',plank='#8e482f',red='#d14830',wash='#8be4d3';
  if(dir===1||dir===2){
    if(!front){
      p([[0,4],[22,4],[31,7],[34,10],[28,19],[2,19]],ink);
      p([[1,5],[22,5],[32,9],[27,16],[2,16]],plank);
      r(2,7,20,4,'#54303a');r(1,5,20,1,rail);
      for(const x of [4,13,21]){
        r(x,6,4,10,ink);r(x,6,2,10,board);r(x,7,1,7,rail);
      }
      r(1,6,2,9,board);r(1,6,1,8,rail);
      r(25,8,4,5,'#945339');r(26,8,2,2,rail);
      return;
    }
    p([[0,12],[5,14],[23,14],[34,9],[30,17],[24,21],[4,21]],ink);
    p([[2,14],[5,15],[24,15],[32,11],[28,17],[24,20],[5,20]],edge);
    p([[2,13],[5,14],[24,14],[33,10],[31,13],[25,16],[4,16]],rail);
    r(5,16,20,1,board);r(4,17,23,1,ink);r(5,18,20,1,red);
    for(const x of [5,10,23]){r(x,13,2,5,ink);r(x,13,2,1,rail);r(x,15,1,2,plank);}
    r(14,16,6,3,'#fef8ce');r(15,15,4,5,'#fef8ce');r(16,16,2,3,plank);
    r(14,17,2,1,red);r(18,17,2,1,red);
    r(1,21,9,1,wash);r(12,22,11,1,'#5cb9b7');r(25,20,5,1,'#d5fff0');r(29,18,2,1,wash);
    return;
  }
  const bow=dir===0;
  if(!front){
    p(bow?[[6,1],[28,1],[29,12],[17,24],[5,12]]:[[17,0],[26,5],[29,13],[27,22],[7,22],[5,13],[8,5]],ink);
    p(bow?[[7,2],[27,2],[28,12],[17,22],[6,12]]:[[17,2],[25,6],[28,13],[26,21],[8,21],[6,13],[9,6]],rail);
    p(bow?[[9,4],[25,4],[26,13],[17,21],[8,13]]:[[17,4],[24,7],[26,13],[25,20],[9,20],[8,13],[10,7]],plank);
    r(10,8,14,7,leather);
    for(const y of [6,12]){r(9,y,16,3,edge);r(9,y,16,1,board);}
    r(6,10,2,3,edge);r(26,10,2,3,edge);
  }else if(bow){
    p([[5,12],[10,15],[17,17],[24,15],[29,12],[26,19],[17,24],[8,19]],ink);
    p([[7,14],[17,18],[27,14],[25,18],[17,23],[9,18]],edge);
    p([[6,12],[11,14],[17,16],[23,14],[28,12],[26,15],[17,19],[8,15]],rail);
    r(15,15,4,7,ink);r(16,15,2,6,red);r(16,15,2,2,rail);
    r(12,19,3,1,red);r(19,19,3,1,red);
    r(7,19,3,1,wash);r(24,19,3,1,wash);r(11,22,3,1,'#cef8de');r(20,22,4,1,'#cef8de');
    r(14,24,6,1,'#5bb7b0');
  }else{
    r(7,16,20,7,ink);r(8,17,18,4,edge);r(7,16,20,2,rail);
    r(8,20,18,1,red);r(9,19,16,1,board);
    for(const x of [10,22]){r(x,15,2,6,ink);r(x,15,2,1,rail);}
    r(14,17,6,4,ink);r(15,18,4,1,rail);
    r(6,22,5,1,wash);r(21,23,6,1,wash);r(12,24,10,1,'#5cb9b7');
  }
}
