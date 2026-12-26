// Cosmetic bathymetry and wildlife. Only the caller's authoritative mask
// decides which cells can be dived. All placement is cached with the terrain.
import {trenchDepth,paintDepthBands} from './island-art.js';
import {practiceReefCell} from './depth-ecology.js';
import {ABYSS_CELL} from './world-layout.js';
const floorColors=['#238b91','#227f8e','#1d748a','#1a687f','#195d7a','#165271','#17456a','#193960','#182f59','#162551','#111d42','#0e1938'];
const shelfRim=['#6af9d300','#6af9d328','#69f3c452','#57dab37c','#45bfa595','#31ac9cae','#2b9a96d4','#288f93ed'];
export function lakeDepth(x,y){
  return trenchDepth(x,y);
}
export function lakeDepthName(x,y){
  return ['Sunlit shelf','Kelp gardens','Twilight reef','Abyssal basin'][Math.floor(lakeDepth(Math.floor(x/25),Math.floor(y/25))/3)];
}
function mix(h){
  h=Math.imul(h^(h>>>16),0x7feb352d);h=Math.imul(h^(h>>>15),0x846ca68b);return (h^(h>>>16))>>>0;
}

// Scatter light in irregular patches spanning many cells. Merge adjacent
// runs before drawing to keep each pattern in the static chunk budget.
const sand=['#06174030','#0717391a',null,'#65ead516','#82ffe32d'];
function paintSand(r,x,y,depth){
  for(let v=0;v<32;v+=4){
    const b=y+v/32;
    let start=0,last=2;
    for(let u=0;u<=32;u+=4){
      const a=x+u/32;
      const light=Math.sin(a*1.1+b*1.6)+Math.cos(2*b-.6*a)+.55*Math.sin(3*a+5*b)+.24*Math.cos(6*a-11*b);
      const edge=depth?1:Math.min(1,Math.max(0,ABYSS_CELL.radius-Math.hypot(a-ABYSS_CELL.x-.5,b-ABYSS_CELL.y-.5)-1));
      const k=u===32?2:Math.round(2+light*edge*(depth>=7?.46:.73));
      if(last===k)continue;
      if(sand[last])r(start,v,u-start,4,sand[last]);
      last=k;start=u;
    }
  }
}
function shadow(r,x,y,w){
  r(x+2,y-1,w-4,4,'#07183646');r(x,y,w,2,'#05183963');
  r(x+3,y,w-8,1,'#102f4973');
}
export function createDeepArt(sprite,blit){
  const rocks=Array.from({length:3},(_,band)=>Array.from({length:2},(_,shape)=>sprite(27,15,(r,p)=>{
    const [dark,mid,light,cap]=[
      ['#155368','#226577','#318382','#58a892'],['#133853','#1c4a63','#285775','#40768b'],['#0d1736','#172548','#253361','#3c537b']
    ][band];
    shadow(r,1,12,26);
    const boulders=shape?[[1,9,7,4],[6,4,14,9],[17,7,8,6]]:[[0,1,15,12],[10,6,11,8],[22,10,4,3]];
    for(const [x,y,w,h] of boulders){
      const cx=x+Math.round(w*.4),b=y+Math.ceil(h*.42);
      p([[x,b],[x+2,y+1],[x+w-4,y],[x+w-1,b],[x+w,y+h-2],[x+w-2,y+h],[x+1,y+h-1]],dark);
      p([[x,b],[x+w-4,y],[x+w-2,b],[cx+1,y+h-2],[x+2,y+h-3]],mid);
      p([[x,b],[x+2,y+1],[x+w-4,y],[x+w-3,b],[cx,b+1]],light);
      r(x+2,y+1,Math.max(1,w-7),1,cap);
    }
    r(2,13,3,1,light);r(22,12,2,1,mid);
    if(band===2){r(8,8,1,1,'#5fa6ca');r(10,9,1,1,'#5979a5');}
  })));
  // Separate holdfasts and four tall ribbon fronds, each bending from its
  // own root. The moving tips lag behind the stems in the current.
  const kelp=Array.from({length:2},(_,v)=>Array.from({length:4},(_,frame)=>sprite(23,30,r=>{
    const [low,leaf,edge,tip]=v?['#103d56','#17847c','#40b381','#98d989']:['#114c5c','#168a78','#47bd8e','#a6e18b'];
    const phase=frame*Math.PI/2;
    shadow(r,1,27,21);
    for(const [root,height,drift,offset] of [[8,17,-4,0],[15,22,3,1],[10,26,-1,2],[13,14,2,3]]){
      for(let j=0;j<=height;j++){
        const t=j/height,bend=Math.sin(phase+offset+t*3)*t*2+Math.sin(t*6+offset)*1.5;
        const x=root+Math.round(t*drift+bend),y=27-j;
        const w=t>.92||t<.18?1:t>.66?2:3;
        r(x-1,y,w+1,1,low);
        r(x-1,y,w,1,t>.86?edge:leaf);
        if(j%7<5)r(x-1,y,1,1,t>.75?tip:edge);
        if(j>4&&j%6===0&&t<.77){
          const sign=(j/6+offset)%2?1:-1;
          r(x+sign*2-1,y-1,3,2,leaf);r(x+sign*3-1,y-2,2,1,edge);
        }
      }
    }
    r(5,26,5,2,low);r(6,25,3,1,edge);r(16,26,3,2,low);
  })));
  const coral=Array.from({length:4},(_,v)=>sprite(25,21,(r,p)=>{
    const [shade,stem,edge,tip]=[
      ['#612f56','#c24f66','#ff8e76','#ffda83'],['#784063','#d86465','#f8ac59','#ffde90'],
      ['#3b3567','#9b5297','#e083be','#ffd3bf'],['#233f76','#436dba','#52bed6','#a6efe6']
    ][v];
    shadow(r,0,18,25);
    // Different topologies of branching staghorn and fan coral.
    const branches=v%2?[
      [11,18,11,9],[11,11,5,8],[5,8,3,3],[5,8,7,4],[11,10,13,2],[12,7,10,5],
      [12,13,18,11],[18,11,19,5],[18,10,22,7],[19,6,17,3],[9,17,5,15],[5,15,3,12]
    ]:[
      [12,18,10,6],[10,7,7,3],[10,9,13,5],[13,5,13,2],[10,13,5,10],[5,10,3,5],[5,10,7,7],
      [12,13,17,9],[17,9,16,4],[16,6,18,2],[17,10,21,9],[21,9,22,5],[15,16,20,14]
    ];
    for(const [x,y,u,b] of branches){
      const steps=Math.max(Math.abs(x-u),y-b);
      for(let i=0;i<=steps;i++){
        const a=x+Math.round((u-x)*i/steps),c=y+Math.round((b-y)*i/steps);
        r(a-1,c,3,3,shade);r(a-1,c,2,2,stem);
        if(i%3)r(a-1,c,1,1,edge);
      }
      r(u-1,b,2,2,edge);r(u-1,b-1,2,1,tip);
    }
    p([[1,19],[6,15],[10,16],[13,14],[17,16],[20,15],[24,19]],'#143e59');
    r(5,16,4,1,'#498998');r(11,15,3,1,'#589599');r(17,17,4,1,'#32677d');
    r(7,18,2,1,stem);r(15,17,1,1,edge);
  }));
  // Cold-water tube sponges around the basin's stone outcrops.
  const sponges=Array.from({length:2},(_,variant)=>sprite(26,24,(r,p)=>{
    const [shade,stem,rim,glow]=variant?['#312d5a','#844d8a','#d17db6','#ffd1c6']:['#10354f','#165672','#2cb7bc','#86fcd7'];
    shadow(r,0,21,26);
    for(const [u,v] of (variant?[[5,12],[11,4],[18,9],[15,14]]:[[5,9],[12,3],[19,7],[9,13],[16,15]])){
      const x=variant?25-u:u;
      const bend=x<9?4:x>16?-3:1;
      for(let y=v;y<21;y++){
        const d=x+Math.round(bend*(y-v)/(21-v));
        r(d-2,y,5,1,shade);r(d-1,y,3,1,stem);if(y<16)r(d-2,y,1,1,rim);
      }
      r(x-3,v-1,7,4,shade);r(x-3,v-1,7,2,rim);r(x-2,v-2,5,1,glow);r(x-1,v-1,3,1,shade);
      r(x-4,v,1,1,glow);r(x+2,v-3,1,1,rim);
    }
    p([[1,22],[4,17],[8,16],[11,18],[15,18],[18,16],[22,17],[25,22]],'#233759');
    r(5,17,4,1,'#537086');r(16,18,5,1,'#42747c');r(12,21,2,1,rim);
  }));
  const star=sprite(11,10,(r,p)=>{
    shadow(r,0,7,11);
    p([[5,0],[7,4],[11,3],[8,6],[9,10],[5,8],[1,10],[3,6],[0,3],[4,4]],'#e07e54');
    r(5,3,1,4,'#ffcb79');r(3,5,5,1,'#ffcb79');r(5,5,1,1,'#fff2a3');
    r(3,7,1,1,'#ffbd77');r(7,7,1,1,'#ffbd77');
  });
  const smallFish=Array.from({length:3},(_,v)=>Array.from({length:2},(_,dir)=>Array.from({length:2},(_,f)=>sprite(12,7,raw=>{
    const r=(x,y,w,h,c)=>raw(dir?12-x-w:x,y,w,h,c);
    const [shade,body,light]=[['#15506a','#f8bf55','#fff79e'],['#14375a','#65bbce','#acf8f2'],['#172755','#927ac7','#7eeaf5']][v];
    r(1,2,7,3,shade);r(2,1,4,5,shade);r(0,3,2,2,shade);
    r(2,2,6,3,body);r(1,3,8,1,body);r(2,2,4,1,light);
    r(4,1,2,1,body);r(2,3,1,1,shade);r(5,3,1,2,shade);
    r(8,3,2,1,light);r(9,2,2,3,body);r(10,f?2:1,1,f?3:5,light);
  }))));
  function paintTile(g,sx,sy,x,y,hash,anchors,paintSea){
    const h=mix(hash),depth=lakeDepth(x,y),band=Math.floor(depth/3);
    const r=(u,v,w,hh,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,hh);};
    if(!depth)paintSea(g,sx,sy,x,y);
    paintDepthBands(r,x,y,floorColors,shelfRim);
    paintSand(r,x,y,depth);
    for(let i=0;i<3;i++){
      const z=mix(h+i*673),u=2+z%22,v=2+(z>>>9)%27,len=1+(z>>>18)%4;
      r(u,v,len,1,'#051c4238');
      if(i===0){r(u+1,v-1,len,1,'#87faec3a');r(u+len+2,v+1,2,1,'#051c4236');}
    }
    // Let groves follow the seabed contours. Vary the offsets of the
    // accents so their holdfasts don't fall on a regular grid.
    const prop=(h>>>8)%100,variant=(h>>>19)&1;
    const scale=(h>>>16)%3===1?.72:1;
    const place=s=>blit(g,s,sx+h%(33-Math.ceil(scale*s.w)),sy+(h>>>13)%(33-Math.ceil(scale*s.h)),scale);
    const garden=Math.sin(.8*x+y)+Math.cos(y*1.4-x*.6)>.35;
    if(band>=2&&prop<(band===3?8:3)){
      place(sponges[variant]);
    }else if(prop>=8&&prop<17){
      place(rocks[Math.min(2,band)][variant]);
    }else if(band<3&&prop>=17&&prop<26){
      place(coral[band===0?variant:2+variant]);
    }else if(band<=1&&prop>=26&&prop<26+(garden?27:4)){
      const u=Math.max(0,Math.min(256-23*scale,sx-5+h%19));
      const v=Math.max(0,Math.min(256-30*scale,sy-7+(h>>>14)%21));
      anchors.push({x:Math.floor(u),y:Math.floor(v),kind:'kelp',band,seed:h,scale});
    }else if(band===0&&prop>=60&&prop<65){
      place(star);
    }
    // Stay inside the source chunk. Otherwise fish would disappear when
    // their home chunk scrolls out of view while they are still on screen.
    if((h>>>14)%48===0||practiceReefCell(x,y)&&h%11===1){
      const left=Math.max(0,sx-55),right=Math.min(244,sx+71);
      anchors.push({x:(left+right)/2,y:sy,span:(right-left)/2,kind:'school',band,seed:h});
    }
    if(band<2&&(h>>>21)%5===0)anchors.push({x:sx,y:sy,kind:'light',band,seed:h});
    if((h>>>12)%11===0)anchors.push({x:sx,y:sy,kind:'mote',band,seed:h});
  }
  function animate(g,a,bx,by,now,w,h){
    const px=bx+a.x,py=by+a.y;
    if(px<-112||py<-72||px>w+80||py>h+72)return;
    const f=Math.floor(now/210+(a.seed%19)),t=now/1000+(a.seed%97)*.13;
    const alpha=g.globalAlpha??1;
    if(a.kind==='kelp'){
      blit(g,kelp[a.band][Math.floor(t*3)%4],px,py,a.scale);
    }else if(a.kind==='school'){
      const phase=t*.37,dir=Math.cos(phase)>0?1:0;
      const school=smallFish[Math.min(2,a.band)][dir];
      g.globalAlpha=alpha*Math.min(1,Math.abs(Math.cos(phase))*2.6);
      for(let i=0;i<3+(a.seed%3);i++){
        const u=Math.sin(phase-i*.16)*a.span;
        const v=6+Math.round(Math.sin(t*.85+i)*3)+(i%3)*8;
        blit(g,school[(f+i)%2],px+u,py+v);
      }
      g.globalAlpha=alpha;
    }else if(a.kind==='light'){
      const u=px+Math.round(Math.sin(t*.45)*5),v=py+8+Math.round(Math.sin(t*.69)*4);
      g.globalAlpha=alpha*(.08+.055*Math.sin(t*.91));
      g.fillStyle='#a8ffe9';
      for(let i=0;i<6;i++){
        const dy=Math.round(Math.sin(i*.8+t)*2);
        g.fillRect(u+i*5,v+dy,6,1);
        if(i<3)g.fillRect(u+i*4+10,v-dy+5,5,1);
      }
      g.globalAlpha=alpha;
    }else{
      const u=px+4+(a.seed%22)+Math.round(Math.sin(t*1.4)*3),age=(t*.22)%1;
      const v=py+25-Math.round(age*Math.min(39,a.y+17));
      g.globalAlpha=alpha*Math.sin(age*Math.PI)*.82;
      g.fillStyle='#7ee0e3';g.fillRect(u,v,2,1);g.fillRect(u+2,v+1,1,1);g.fillRect(u+3,v-8,1,1);
      g.fillStyle='#b4fff5';g.fillRect(u,v+2,2,1);g.fillRect(u-1,v+1,1,1);
      g.globalAlpha=alpha;
    }
  }
  function catchCurrent(g,x,y,pose,now){
    const u=Math.round(x),v=Math.round(y),k=pose.scale;
    g.fillStyle='#05173452';
    g.fillRect(u-14*k,v+11*k,30*k,3*k);
    g.fillRect(u-10*k,v+10*k,22*k,5*k);
    const alpha=g.globalAlpha??1;
    for(let i=0;i<5;i++){
      const t=(now/1120+i/5)%1;
      const a=u+Math.round((14+t*6+Math.sin(i+t*4)*3)*k),b=v-Math.round(t*18*k);
      g.globalAlpha=alpha*(1-t);
      g.fillStyle='#78e2dd';g.fillRect(a,b,1,1);
      if(i%2===0){
        g.fillRect(a-2,b,1,1);g.fillRect(a-1,b+1,1,1);
        g.fillStyle='#dcfff2';g.fillRect(a-1,b-1,1,1);
      }
    }
    g.globalAlpha=alpha;
  }
  return {paintTile,animate,catchCurrent};
}
