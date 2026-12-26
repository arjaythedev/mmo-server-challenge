// A single authored surface serves both chart and world. Never use its
// categories as layer permissions or to guess a future hotspot.
import rows from './surface.json' with {type:'json'};
export const surface=(x,y)=>rows[y]?.[x];
export function travelAt(x,y){
  const c=surface(Math.min(399,Math.floor(x/25)),Math.min(399,Math.floor(y/25)));
  return c==='D'||c==='L'?0:c==='C'||c==='d'?3:1;
}
export const grounds=[
 {x:1625,y:4775,name:'Lantern Shoal',color:'#ffbe68',icon:'☾'},
 {x:4625,y:4775,name:'Glasswater Station',color:'#86e0d0',icon:'Ⅱ'},
 {x:7625,y:4775,name:'Marlin Exchange',color:'#ff967c',icon:'⚑'}
];
export const groundAt=x=>grounds[x<3125?0:x<6125?1:2];
export const inBerth=(x,y)=>surface(Math.floor(x/25),Math.floor(y/25))==='P';
// Keep the center rows reflective. Only the roof overhang and outer
// rows carry solid scenery, so the angler's boat keeps its reflection.
export const berthArt=(x,y)=>surface(x,y)==='P'
  ?surface(x,y-1)!=='P'||surface(x,y+1)!=='P'
  :surface(x,y+1)==='P';
// Landmarks sit on the north beam, leaving the middle of every berth
// open for boats and the active fishing marker. Art is clipped by the
// existing chunk canvas, including where the beam crosses a chunk seam.
function paintLandmark(r,id,accent){
  const ink='#203e44',brass='#edb964',wood='#924e39',light='#ffedbc';
  if(id===0){
    // Lantern Shoal. Curved tiled eaves, a copper ridge and paper lamps.
    r(38,0,52,20,ink);r(40,1,48,16,'#643d35');
    for(let x=41;x<88;x+=4){r(x,2,2,14,'#9f4a39');r(x,4,1,11,'#ce7040');}
    r(36,1,56,2,brass);r(37,15,54,2,wood);r(37,15,54,1,'#ce7945');
    // Upper roof, ridge finial and gold coping.
    for(let i=-21;i<=21;i++){
      const t=Math.abs(i)/21,y=Math.round(-24+12*t-5*t**5);
      r(63+i,y,1,-8-y,ink);r(63+i,y+1,1,4,i%4?'#2b6372':'#478b8b');
      r(63+i,y,1,1,light);r(63+i,y+5,1,2,wood);
    }
    r(62,-31,3,9,brass);r(61,-29,5,3,light);
    for(const x of [43,82]){r(x,-8,3,9,ink);r(x+1,-7,1,8,brass);}
    for(const x of [36,89]){
      r(x-1,-1,5,22,ink);r(x,0,3,19,wood);r(x,0,1,19,brass);
      r(x-2,15,7,4,ink);r(x-1,15,5,2,brass);
    }
    for(let i=0;i<74;i++){
      const t=Math.abs(i-36.5)/36.5;
      const y=Math.round(-15+16*t-6*t**6),x=27+i;
      r(x,y-1,1,8,ink);r(x,y,1,5,i%5===0?'#4c8582':'#2f6067');
      r(x,y,1,1,brass);r(x,y+5,1,1,'#d77443');
    }
    r(59,-18,10,4,ink);r(60,-18,8,2,brass);r(63,-21,2,3,light);
    for(const x of [46,64,82]){
      const y=x===64?2:4;
      r(x,-3,1,9,ink);r(x-3,y-1,7,13,ink);r(x-5,y+1,11,8,ink);
      r(x-4,y+1,9,8,'#c85d38');r(x-3,y,7,10,accent);r(x-1,y,3,10,light);
      r(x-4,y+2,9,1,'#e99546');r(x-4,y+7,9,1,'#e99546');
      r(x,y+11,1,4,brass);r(x-1,y+14,3,1,light);
      r(x-6,32,10,1,'#fbb95b99');r(x-3,35,6,1,'#ffe6a688');r(x,38,4,1,'#ffcb6955');
    }
  }else if(id===1){
    // Glasswater. A brass-framed observation dome with a tide gauge.
    for(const x of [26,90]){
      r(x,2,12,18,ink);r(x+2,3,8,11,'#21828c');r(x+3,3,3,11,accent);
      r(x,8,12,2,ink);r(x+1,9,10,1,brass);
      r(x-1,-2,14,5,ink);r(x,-1,12,2,brass);r(x+2,-4,8,2,ink);
      r(x+5,-13,2,10,brass);r(x+4,-14,4,3,light);
    }
    for(let j=0;j<21;j++){
      const w=Math.round(Math.sqrt(1-((20-j)/21)**2)*24);
      const y=-13+j;
      r(63-w,y,w*2+2,1,ink);r(65-w,y,w*2-2,1,'#236170');
      r(65-w,y,w+1,1,j<9?'#7fd4c6':'#459da3');
      if(j>2)r(67-w,y,Math.max(1,Math.floor(w/5)),1,j<10?light:accent);
      for(const sign of [-1,1])r(63+sign*Math.round(w/2),y,2,1,'#bc965f');
    }
    r(63,-15,2,23,ink);r(59,-16,10,3,ink);r(60,-16,8,1,brass);
    r(63,-22,2,6,brass);r(60,-22,8,1,ink);r(66,-23,3,3,accent);
    r(37,6,54,14,ink);r(39,8,50,11,'#806047');r(37,7,54,2,brass);
    for(let x=41;x<88;x+=8){r(x,10,6,8,ink);r(x+1,11,4,4,accent);r(x+1,11,2,2,light);}
    r(53,18,22,2,brass);r(58,30,13,1,'#92dfc5a0');r(52,33,22,1,'#92dfc553');
  }else{
    // Marlin Exchange. A striped canopy under a long-billed fish vane.
    r(34,0,60,20,ink);r(36,1,55,15,'#774439');
    for(let x=37;x<89;x+=4)r(x,1,2,15,'#9f5e3e');
    for(const x of [24,101]){
      r(x,-19,2,40,ink);r(x,-18,1,38,brass);r(x-1,-22,4,4,brass);
      r(x+2,-17,10,3,'#df5b36');r(x+2,-14,7,2,light);r(x+2,-12,5,2,'#df5b36');
    }
    for(const x of [37,87]){r(x,0,4,21,ink);r(x+1,0,2,20,brass);}
    r(63,-14,2,17,ink);
    for(let i=0;i<34;i++){
      const h=Math.round(Math.sin(i/34*Math.PI)*4),x=44+i;
      r(x,-12-h,1,2*h+2,ink);r(x,-11-h,1,h,'#438393');r(x,-11,1,h,light);
    }
    for(let i=0;i<7;i++){
      r(40+i,-17+i,1,3,ink);r(40+i,-6-i,1,3,ink);
      r(56+i,-21+i,1,8-i,ink);
    }
    r(74,-12,15,1,brass);r(69,-13,2,2,ink);
    for(let i=0;i<10;i++){
      const l=40-i;
      r(l-1,i-5,130-2*l,1,ink);
      for(let j=0;j<8;j++){
        const x=l+Math.floor((64-l)*j/4),w=l+Math.floor((64-l)*(j+1)/4)-x;
        r(x,i-5,w,1,j%2?light:'#cf634b');
      }
    }
    for(let i=0;i<8;i++){r(31+8*i,5,9,5,ink);r(32+8*i,5,7,4,i%2?'#debb86':accent);}
    for(const x of [45,55,73]){r(x,14,9,6,ink);r(x+1,15,7,4,'#b7794b');r(x+1,15,7,1,brass);}
    r(39,31,29,1,'#ffb28688');r(68,34,15,1,'#f8d8a36a');
  }
}
export function paintGrounds(g,cx,cy){
  // Chunk coordinates are integers. Clip automatically at the canvas edge.
  if(cy<23||cy>24)return;
  for(const [id,site] of grounds.entries()){
    const dx=site.x*1.28-64-cx*256,dy=189*32-cy*256;
    if(dx>=256||dx<=-128)continue;
    const r=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(dx+x,dy+y,w,h);};
    const ink='#203e44',rope='#d7b078',ivory='#fff0b6',c=site.color;
    function beam(x,y,w,h){
      r(x-1,y+3,w+2,h+1,'#254f58');r(x-1,y-1,w+2,h+2,ink);
      r(x,y,w,h,'#996446');r(x,y,w,2,'#edbf82');
      for(let u=2;u<w;u+=6){r(x+u,y+2,1,h-2,'#67493d');r(x+u+1,y+2,1,h-2,'#c78a58');}
      for(let u of [x+1,x+w-5]){r(u,y-2,4,h+3,ink);r(u,y-3,4,4,rope);r(u+1,y-2,2,2,'#805438');}
    }
    // Broken waterline shadows under each beam, with glints in the
    // gaps. Both are clipped in world space by the terrain chunk.
    function contact(x,y,w){
      r(x+1,y,w-2,3,'#0b344598');r(x+4,y+3,w-8,1,'#0b34454d');
      for(let i=1;i<w-7;i+=13){
        r(x+i,y+2,5+i%3,1,'#8ee0d594');r(x+i+2,y+5,4,1,'#175b6d88');
      }
    }
    function beacon(x,y){
      r(x-4,y+3,10,2,'#143e50a6');r(x-6,y+4,4,1,'#a9ebe1aa');
      r(x-2,y-13,5,18,ink);r(x-1,y-12,3,13,'#ac643e');
      r(x-3,y-2,7,2,rope);r(x-3,y,7,1,ink);
      r(x-4,y-15,9,8,ink);r(x-3,y-14,7,6,c);r(x-1,y-13,3,4,ivory);
      r(x-5,y-16,11,2,ink);r(x-3,y-18,7,2,'#3a7376');r(x-1,y-20,3,3,rope);
      r(x-2,y+7,5,1,c+'8a');r(x+1,y+10,3,1,c+'69');
    }
    function float(x,y){
      r(x-3,y+3,7,2,'#29515a');r(x-2,y-3,5,6,ink);r(x-1,y-2,3,4,c);r(x-1,y,3,1,ivory);
    }
    // Mooring posts frame the berth from the bank, leaving the
    // entrances on either side open to passing boats.
    for(const x of [9,118]){
      const side=x<64?1:-1;
      for(const y of [21,112]){
        for(let n=0;n<26;n++)r(x+n*side,y-4+Math.round(4*Math.sin(n*Math.PI/25)),1,1,rope);
        beacon(x,y);
      }
    }
    if(id===0){
      beam(29,19,70,10);contact(29,30,70);
      for(let j=16;j<=112;j++)r(j,96+Math.round(Math.sin(Math.PI*(j-16)/96)*20),1,1,rope);
      for(let i=0;i<13;i++){
        const x=16+i*8,y=96+Math.round(Math.sin(Math.PI*i/12)*20);
        float(x,y);if(i%2){r(x,y-12,7,2,'#97c6b2');r(x-2,y-13,2,4,'#6aada8');}
      }
    }else if(id===1){
      for(let y of [20,103]){
        beam(23,y,82,8);contact(23,y+9,82);r(32,y+2,64,3,'#208878');r(36,y+2,56,1,c);
        for(const x of [37,87]){
          r(x,y-16,4,20,ink);r(x+1,y-15,2,17,ivory);
          for(let i=0;i<4;i++)r(x+1,y-i*4,3,2,'#ce7049');
          r(x-1,y-17,6,3,c);
        }
      }
    }else{
      beam(23,20,83,9);contact(23,30,83);beam(32,105,64,9);contact(32,115,64);
      for(let i=0;i<39;i++){
        const h=Math.round(Math.sin(Math.PI*i/39)*4);
        r(45+i,100-h,1,h+1,ink);r(45+i,101,1,h,ivory);
      }
      for(let i=0;i<7;i++){r(42+i,93+i,1,15-2*i,ink);r(59+i,89+i,1,9-i,c);}
      r(78,99,17,1,ivory);r(74,98,2,2,c);
    }
    paintLandmark(r,id,c);
  }
}
export function paintFrenzy(g,x,y,ox,oy,now,reduced,track,radius=200){
  const px=Math.round(x*1.28+ox),py=Math.round(y*1.28+oy),w=g.canvas.width,h=g.canvas.height;
  const size=radius*1.28;
  if(track&&(px<12||py<12||px>w-12||py>h-12)){
    const dx=px-w/2,dy=py-h/2;
    const t=Math.min((w/2-14)/Math.abs(dx),(h/2-14)/Math.abs(dy));
    g.save();g.translate(Math.round(w/2+t*dx),Math.round(h/2+t*dy));g.rotate(Math.atan2(dy,dx));
    g.beginPath();g.moveTo(6,0);g.lineTo(-5,-5);g.lineTo(-2,0);g.lineTo(-5,5);g.closePath();
    g.strokeStyle='#152e32';g.lineWidth=3;g.stroke();g.fillStyle='#ffe6ab';g.fill();g.restore();
  }
  if(px < -size||px>w+size||py < -size||py>h+size)return;
  g.save();
  g.strokeStyle='#ffe6ab';g.lineWidth=1;
  g.setLineDash([9,10]);g.beginPath();g.arc(px,py,size,0,Math.PI*2);g.stroke();g.setLineDash([]);
  if(px>=6&&py>=6&&px<w-6&&py<h-6){
    g.translate(px,py);g.rotate(Math.PI/4);
    g.strokeStyle='#152e32';g.lineWidth=3;g.strokeRect(-4,-4,8,8);
    g.strokeStyle='#ffe6ab';g.lineWidth=1;g.strokeRect(-4,-4,8,8);
  }
  g.restore();
  const site=groundAt(x),u=Math.round(site.x*1.28+ox),v=Math.round(site.y*1.28+oy);
  const f=reduced?1:Math.floor(now/250)%4;
  g.fillStyle=site.color;
  if(site===grounds[0]){g.fillRect(u-24+f*7,v+35,10,1);g.fillRect(u-12+f*7,v+32,5,1);}
  else if(site===grounds[1]){g.fillRect(u+(f%2?22:-28),v-63,6,2);g.fillRect(u+(f%2?-28:22),v+20,6,2);}
  else {g.fillRect(u-20,v-61+(f%2),10,1);g.fillRect(u+18,v-50,6,1);}
}
