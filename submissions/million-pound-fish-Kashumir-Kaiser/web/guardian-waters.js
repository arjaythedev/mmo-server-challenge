// Local light and landmarks at the four server-defined challenge waters.
// They are sea apparitions, painted beneath the anglers and never solid.
import {BOSSES,bossPosition} from './boss-catalog.js';
import {reflectSprite} from './reflection-art.js';

const sides=[-1,1],tau=2*Math.PI;
const pulse=t=>(1+Math.sin(t))*.5;
// All four silhouettes share a center and waterline in the school atlas.
const W=126,H=68,cx=W/2,foot=65;
function reflect(r,p,side){
 const R=(x,y,w,h,c)=>r(side===1?x:W-x-w,y,w,h,c);
 const P=(points,c)=>p(side===1?points:points.map(([x,y])=>[W-x,y]),c);
 return [R,P];
}
function oval(r,x,y,rx,ry,color){
 for(let i=-ry;i<=ry;i++){
  const d=Math.round(rx*Math.sqrt(1-i*i/(ry+.4)**2));
  r(x-d,y+i,2*d+1,1,color);
 }
}
function cutStone(r,x,y,w,ink,side,top){
 r(x-2,y+2,w+4,6,ink);r(x,y,w,8,ink);r(x-1,y+3,w+2,4,side);
 r(x+1,y+1,w-2,2,top);r(x,y+3,2,3,top);r(x+w-4,y+4,2,3,ink);
}
function gate(r,p){
 // Vermilion lintel, sweeping tiled roof and a suspended dragon seal.
 const ink='#361c2c',red='#b83229',orange='#ee5732',gold='#ffb339',cream='#fff2a4';
 for(const side of sides){
  const [R,P]=reflect(r,p,side);
  R(88,17,11,46,ink);R(89,19,8,38,red);R(90,26,3,29,orange);
  R(88,40,11,5,ink);R(88,41,11,2,gold);R(89,41,3,1,cream);
  R(87,51,13,8,ink);R(88,52,11,2,gold);R(88,55,10,3,'#685050');
  cutStone(R,83,57,21,ink,'#5e4141','#c08656');
  R(101,53,3,10,ink);R(99,52,7,3,ink);R(100,52,5,1,cream);
  P([[82,39],[82,31],[88,28],[88,34]],ink);
  P([[83,35],[83,32],[88,29],[88,31]],gold);
  R(85,21,17,6,ink);R(86,21,15,2,gold);R(89,22,3,2,cream);
  // Thread, bamboo cap, ribbed paper lantern and tassel.
  R(108,17,1,10,ink);R(105,25,7,16,ink);R(103,28,11,10,ink);
  R(104,28,9,9,red);R(105,27,7,11,orange);R(107,27,3,11,gold);
  R(108,28,1,8,cream);R(106,39,5,1,gold);R(108,41,2,5,red);R(108,41,1,3,gold);
  // Horns curl back up over the eaves.
  P([[69,19],[76,11],[91,9],[98,3],[97,9],[95,11],[104,9],[109,4],[107,13],[94,16],[81,19]],ink);
  P([[74,17],[78,12],[92,10],[96,7],[94,12],[104,10],[107,7],[106,12],[91,14]],gold);
  R(79,12,10,1,cream);R(100,11,5,1,cream);
 }
 r(18,28,90,6,ink);r(19,29,88,3,red);r(20,29,86,1,gold);
 r(56,20,14,16,ink);r(59,22,8,11,orange);
 p([[2,9],[17,15],[41,14],[63,10],[85,14],[109,15],[124,9],[118,21],[97,24],[63,21],[29,24],[8,21]],ink);
 p([[5,12],[19,16],[42,15],[63,11],[84,15],[107,16],[121,12],[116,18],[104,20],[63,17],[22,20],[10,18]],'#67404a');
 p([[5,11],[20,15],[42,14],[63,10],[84,14],[106,15],[121,11],[118,14],[107,17],[81,16],[63,13],[45,16],[19,17],[8,14]],gold);
 for(let i=12;i<=114;i+=6)r(i,16-Math.max(0,3-Math.round(Math.abs(i-63)/9)),2,2,'#a5684d');
 r(18,21,90,2,red);r(23,21,80,1,gold);
 for(let u=-10;u<=10;u++){
  const y=31+Math.round((1-u*u/100)*7);
  r(63+u*2,y,2,2,gold);if(u%3===0)r(63+u*2,y+2,2,4,cream);
 }
 oval(r,63,17,9,10,ink);oval(r,63,17,7,8,gold);oval(r,63,17,6,7,red);
 p([[63,9],[67,17],[63,24],[59,17]],cream);r(62,14,2,6,orange);
}
function moon(r,p){
 // A split pearl moon between two breaking waves.
 const ink='#152641',blue='#28527a',pearl='#fff4c9',cool='#71e2e4';
 oval(r,63,32,28,28,ink);oval(r,63,32,27,27,'#91d4d8');oval(r,63,32,25,25,pearl);oval(r,63,32,23,23,blue);
 for(let i=-21;i<=21;i++){
  const d=Math.round(Math.sqrt(22**2-i*i));
  r(63-d,32+i,d,1,pearl);r(63,32+i,d,1,ink);
 }
 oval(r,63,21,11,11,pearl);oval(r,63,43,11,11,ink);
 oval(r,63,21,4,4,ink);oval(r,63,43,4,4,pearl);
 r(62,19,2,2,cool);r(62,41,2,2,'#fffdf0');
 for(const side of sides){
  const [R,P]=reflect(r,p,side);
  P([[66,61],[82,52],[92,41],[95,29],[91,20],[103,28],[108,42],[113,43],[116,37],[120,46],[115,55],[106,63],[90,65]],ink);
  P([[70,61],[84,52],[95,38],[95,26],[102,31],[107,45],[115,47],[117,43],[116,51],[106,61],[91,64]],blue);
  P([[73,60],[85,51],[94,38],[96,29],[99,35],[96,47],[89,52]],cool);
  P([[90,62],[100,54],[106,48],[114,49],[106,53],[102,60]],'#54adb9');
  P([[82,52],[94,36],[95,26],[96,37],[92,45]],pearl);
  R(98,24,2,2,cool);R(104,37,3,2,cool);R(108,31,2,3,pearl);R(114,34,2,1,cool);
  cutStone(R,93,57,14,ink,blue,cool);
 }
 r(34,58,58,5,ink);r(36,59,54,2,blue);r(44,59,38,1,cool);
 cutStone(r,51,57,24,ink,blue,pearl);
}
function shrine(r,p){
 // Slabs of jade form the guardian's shell. A luminous crystal grows
 // through the keystone and fans of leaves spill from the broken joints.
 const ink='#112f3c',dark='#17605d',green='#2dad78',jade='#78eb9d',gold='#ffdb6c';
 for(const side of sides){
  const [R,P]=reflect(r,p,side);
  for(const [x,y] of [[105,39],[87,23]]){
   R(x-4,y,10,63-y,ink);R(x-3,y,7,59-y,dark);R(x-3,y,2,56-y,green);
   R(x-6,y,14,5,ink);R(x-5,y+1,12,2,jade);R(x-4,y+6,9,1,gold);
   P([[x-7,y],[x+1,y-10],[x+9,y]],ink);P([[x-4,y-1],[x+1,y-8],[x+5,y-1]],green);
   R(x,y-6,2,5,gold);R(x,y+10,2,8,ink);
   cutStone(R,x-7,56,15,ink,dark,jade);
  }
  P([[72,46],[74,26],[86,14],[83,36],[78,48]],ink);
  P([[75,43],[75,27],[84,18],[81,34]],green);R(76,26,2,8,jade);
  for(let i=0;i<5;i++){
   const x=90+5*i,y=46+i%2*5;
   P([[x-6,y-5],[x+1,y],[x+3,y+9],[x-2,y+6]],dark);
   R(x-4,y,4,2,jade);R(x,y+2,2,4,green);
  }
  P([[69,54],[83,42],[96,43],[101,57],[95,62],[70,63]],ink);
  P([[74,55],[85,45],[93,46],[98,56],[92,61],[76,62]],dark);
  P([[75,55],[85,45],[93,46],[91,50],[87,49],[79,57]],green);
  R(87,52,4,3,gold);R(91,51,2,3,ink);
  cutStone(R,81,58,13,ink,dark,jade);
 }
 p([[63,1],[78,20],[74,39],[63,54],[51,39],[48,20]],ink);
 p([[63,4],[76,21],[72,37],[63,50],[52,38],[50,21]],green);
 p([[63,5],[61,27],[51,21]],'#c4ffcc');
 p([[63,5],[75,21],[61,27]],jade);p([[61,27],[75,21],[63,48]],dark);
 p([[55,26],[63,16],[70,26],[63,37]],ink);p([[57,26],[63,19],[68,26],[63,34]],gold);
 r(62,22,2,9,'#fffdd1');r(59,25,8,2,'#fffdd1');
 p([[32,59],[40,43],[51,38],[75,38],[86,43],[94,59]],ink);
 p([[37,56],[42,45],[50,41],[76,41],[84,45],[89,56]],green);
 p([[49,41],[57,38],[72,38],[78,41],[72,54],[54,54]],ink);
 p([[51,42],[58,40],[70,40],[75,42],[70,52],[56,52]],jade);
 p([[55,43],[62,41],[71,43],[68,49],[58,49]],green);
 cutStone(r,36,56,54,ink,dark,jade);cutStone(r,51,54,24,ink,dark,gold);
}
function thunder(r,p){
 const ink='#211d42',stone='#423f75',purple='#856ac0',light='#c7aaf5';
 // Two basalt jaws lined with ivory teeth. Live arcs bridge the gap.
 for(const side of sides){
  const [R,P]=reflect(r,p,side);
  P([[63,59],[81,51],[94,35],[99,24],[94,14],[86,7],[105,12],[112,27],[109,44],[121,40],[117,58],[111,64],[68,65]],ink);
  P([[69,60],[83,52],[96,36],[101,24],[92,10],[103,14],[110,28],[106,49],[118,44],[112,60],[102,63],[75,63]],stone);
  P([[71,58],[84,50],[97,34],[102,23],[98,15],[106,24],[103,37],[88,56]],purple);
  P([[86,7],[104,11],[111,25],[103,15]],light);
  P([[79,59],[89,55],[100,44],[97,53],[108,49],[99,61]],ink);
  P([[101,24],[87,15],[94,31]],ink);P([[100,25],[90,18],[96,29]],'#fff2cb');
  P([[97,33],[82,27],[90,43]],ink);P([[95,34],[85,30],[91,40]],'#fff2cb');
  P([[88,45],[76,40],[81,53]],ink);P([[86,46],[78,42],[82,50]],'#fff2cb');
  P([[73,56],[68,47],[68,60]],light);
  R(105,32,3,4,light);R(102,37,3,2,purple);R(112,50,2,4,light);R(98,55,4,3,stone);
 }
 p([[39,58],[61,55],[85,58],[95,63],[78,65],[43,65]],ink);
 r(52,59,22,2,purple);r(55,59,15,1,light);
 p([[60,6],[78,4],[65,23],[76,21],[51,49],[58,31],[48,32]],ink);
 p([[61,8],[74,6],[62,25],[71,24],[55,43],[60,29],[51,30]],'#ffbf56');
 p([[62,9],[70,8],[58,27],[67,26],[58,36],[61,28],[54,28]],'#fff8af');
}

const palettes=[
 ['#752234','#f3702e','#ffcf48','#fff7a4'],
 ['#18456e','#72cbe9','#98ffff','#fffdea'],
 ['#0d4b48','#33d890','#93ff9f','#fff8ad'],
 ['#271f62','#8563df','#daa4ff','#fbf4ff']
];
function ellipse(g,x,y,rx,ry,color,strength){
 g.globalAlpha=strength;g.fillStyle=color;
 for(let i=-4;i<=4;i++){
  const d=Math.round(rx*Math.sqrt(1-i*i/21));
  const y0=Math.round((i-.5)*ry/4),y1=Math.round((i+.5)*ry/4);
  if(y1>y0)g.fillRect(x-d,y+y0,2*d+1,y1-y0);
 }
}
function glimmer(g,x,y,color,alpha,length){
 g.globalAlpha=alpha;g.fillStyle=color;
 g.fillRect(x-length,y,2*length+1,1);
 if(length>1)g.fillRect(x,y-length,1,2*length+1);
}
function tendrils(g,x,y,t,body,light,alpha){
 // Wind twists each streamer differently. Sinusoidal envelopes let it
 // thin to a point, with its own slowly drifting luminous tip.
 for(let i=0;i<7;i++){
  const s=i%2?1:-1,xx=x+s*(38+(i*37)%58),yy=y-31+(i*35)%98;
  const phase=t*(.62+.08*(i%4))+i*2;
  const width=18+(i*17)%15,base=xx+Math.cos(phase)*9;
  g.fillStyle=body;g.globalAlpha=alpha*(.08+.08*pulse(phase));
  let u,v;
  for(let j=0;j<=width;j++){
   const k=j/width,h=Math.sin(k*Math.PI);
   u=Math.round(base+2*s*j);
   v=Math.round(yy+4*Math.sin(k*4+phase)+h*3*Math.sin(k*9-phase*.6)-k*(6+i%4*3));
   g.fillRect(u,v,2,1+Math.round(h*(4+i%3*2)));
  }
  glimmer(g,u,v,light,alpha*(.25+.5*pulse(phase)),2);
 }
}
function arc(g,x,y,t,alpha){
 const step=Math.floor(t*6);
 for(const side of sides){
  let v=-48;
  for(let i=0;i<31;i++){
   const u=-49+Math.round(Math.sin(i*.42+step)*3+(i%4-1)*Math.sin(i*21+step*4)*2);
   g.globalAlpha=alpha*.28;g.fillStyle='#c66dff';g.fillRect(x+side*(6+i)-1,y+u-2,3,5);
   g.globalAlpha=alpha*.95;g.fillStyle='#fff4fd';
   g.fillRect(x+side*(6+i),y+Math.min(u,v),1,Math.abs(v-u)+1);
   v=u;
  }
 }
}
function bloom(g,x,y,c,l,a){
 ellipse(g,x,y,19,15,c,a*.12);
 ellipse(g,x,y,11,10,l,a*.17);
 ellipse(g,x,y,6,6,l,a*.20);
}
function ring(g,x,y,radius,t,id,colors,a){
 const [dark,body,glow,light]=colors;
 ellipse(g,x,y,radius+17,radius+11,dark,a*.14);
 ellipse(g,x,y,radius,radius,body,a*.09);
 ellipse(g,x,y,radius-7,radius-7,dark,a*.11);
 // Short moving trails chart the actual circular challenge limit.
 for(let i=0;i<12;i++){
  const arm=i*tau/12+t*.105;
  for(let j=0;j<9;j++){
   const k=arm-j*.023,r=radius+Math.sin(t*1.7+i)*1.1;
   const u=x+Math.round(r*Math.cos(k)),v=y+Math.round(r*Math.sin(k));
   g.globalAlpha=a*(.72-j*.068);g.fillStyle=j?glow:light;
   g.fillRect(u,v,2,2);
  }
 }
 for(let i=0;i<27;i++){
  const life=(i*.618+t*(.11+.023*(i%4)))%1;
  const k=i*13.73,r=75+i%11*3,u=x+Math.round(Math.cos(k)*r+6*Math.sin(t+i)),v=y+Math.round(Math.sin(k)*r-24*life);
  const power=a*Math.sin(Math.PI*life);
  if(id===3&&i%3===0){
   g.globalAlpha=power;g.fillStyle=glow;g.fillRect(u,v,4,2);
   g.fillStyle=light;g.fillRect(u+1,v-1,2,1);
  }else glimmer(g,u,v,i%2?glow:light,power,i%4===0?2:0);
 }
 // Four small beacons float beyond the entrance circle. Their
 // reflections shorten with the bob and skip in the waves.
 for(const side of sides)for(const row of [-1,1]){
  const u=x+side*(row===1?66:85),v=y+row*51+Math.round(1.6*Math.sin(t*2+side+row));
  const energy=.84+.16*Math.sin(t*3+side+row);
  ellipse(g,u,v+3,9,3,dark,a*.6);
  g.globalAlpha=a;g.fillStyle=dark;g.fillRect(u-6,v-2,13,4);g.fillRect(u-4,v-5,9,5);
  g.fillStyle=glow;g.fillRect(u-4,v-3,9,1);
  bloom(g,u,v-9,body,glow,a*energy);
  g.globalAlpha=a;g.fillStyle=body;g.fillRect(u-3,v-10,7,6);g.fillRect(u-2,v-12,5,8);
  g.fillStyle=glow;g.fillRect(u-2,v-10,5,5);g.fillStyle=light;g.fillRect(u-1,v-11,3,5);
  if(id===1||id===2){
   g.fillStyle=dark;g.fillRect(u-4,v-13,9,2);g.fillRect(u-2,v-15,5,2);g.fillStyle=light;g.fillRect(u,v-16,1,2);
  }else{
   g.fillStyle=glow;g.fillRect(u-1,v-15,3,3);g.fillStyle=light;g.fillRect(u,v-17,1,3);
  }
  for(let j=0;j<4;j++){
   g.globalAlpha=a*(.48-j*.09);g.fillStyle=glow;
   g.fillRect(u-3+Math.round(Math.sin(t*3+j)*2),v+4+j*3,7-j,1);
  }
 }
 tendrils(g,x,y,t,body,light,a);
}
export function createGuardianWaters(atlas,bake){
 const paint=[gate,moon,shrine,thunder];
 const sites=BOSSES.map(b=>({id:b.id,...bossPosition(b),radius:b.radius,sprite:bake(W,H,paint[b.id-1])}));
 return function drawGuardianWaters(g,view,light,scale){
  const before=g.globalAlpha??1;
  for(const site of sites){
   const x=Math.round(view.ox+site.x*scale),y=Math.round(view.oy+site.y*scale);
   if(x< -170||x>view.W+170||y< -125||y>view.H+155)continue;
   const t=view.now/1000,id=site.id,s=site.sprite,colors=palettes[id-1];
   const [,body,glow,lit]=colors;
   const radius=Math.round(scale*site.radius),anchor=y-radius-6;
   ring(g,x,y,radius,t,id,colors,before);
   // A broken reflection beneath the stone and wood helps distinguish
   // solid-looking apparitions from the wavelets passing through them.
   g.globalAlpha=before;
   reflectSprite(g,atlas,s,x-cx,anchor,foot,view.now,light,id,12);
   const bright=.74+.26*pulse(t*2);
   ellipse(g,x,anchor-18,78,35,body,before*.13*bright);
   ellipse(g,x,anchor-20,54,35,glow,before*.10*bright);
   g.globalAlpha=before*.96;
   g.drawImage(atlas,s.x,s.y,W,H,x-cx,anchor-foot,W,H);
   for(const side of sides){
    const u=x+side*(id===1?45:id===2?30:id===3?25:37);
    const v=anchor-(id===1?33:id===2?12:id===3?16:27);
    bloom(g,u,v,body,glow,before*bright);
    glimmer(g,u,v,lit,before*pulse(t*2.5+side),3);
   }
   if(id===4)arc(g,x,anchor,t,before*(.15+.85*pulse(t*2.1)**5));
   else if(id===2){
    for(const side of sides){
     const u=x+side*Math.round(Math.sin(t)*33),v=anchor-32+side*Math.round(Math.cos(t)*32);
     bloom(g,u,v,body,lit,before*.7);
     glimmer(g,u,v,lit,before,4);
    }
   }else bloom(g,x,anchor-(id===1?48:39),body,glow,before*bright);
   g.globalAlpha=before;
  }
 };
}
