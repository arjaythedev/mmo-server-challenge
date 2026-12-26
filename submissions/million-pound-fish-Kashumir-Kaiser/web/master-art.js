// Original, small pixel-art interpretations. No animation frames or external
// game sprites are bundled. Eight characters, three idle poses, two portraits
// and eight distinctive residences are rasterized once into a 256x1120 atlas.
import {NPCS} from './masters.js';
import {paintDialogueBust,paintTownBust} from './dialogue-art.js';
export function createMasterArt(){
  const atlas=Object.assign(document.createElement('canvas'),{width:256,height:80*(NPCS.length+6)});
  const g=atlas.getContext('2d');g.imageSmoothingEnabled=false;
  const rect=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(x,y,w,h);};
  function art(m,ox,oy,scale,frame,portrait=false){
    const p=m.palette,ink='#19293b',id=m.id,bob=frame===1?-1:0;
    const r=(x,y,w,h,c)=>rect(ox+x*scale,oy+y*scale,w*scale,h*scale,c);
    const y=bob;
    // Cuffed boots, wrap jackets and a rod with the school's colours.
    if(!portrait){
      r(6,22,12,4,ink);r(7,21,4,4,p.pants);r(13,21,4,4,p.pants);
      r(5,25,7,2,ink);r(13,25,6,2,ink);
      r(6,14+y,12,9-y,ink);r(7,15+y,10,7-y,p.body);
      r(7,15+y,2,6,p.light);r(8,20,8,1,p.trim);
      if(id===1||id===4||id===5||id===8){
        r(3,14+y,4,7,ink);r(4,15+y,3,5,p.skin);
        r(17,14+y,4,7,ink);r(17,15+y,3,5,p.skin);
        r(5,16+y,1,3,p.shade);r(19,16+y,1,3,p.shade);
      }else{
        r(4,15+y,4,6,p.body);r(5,16+y,2,3,p.light);r(5,21+y,3,2,p.skin);
        r(16,15+y,4,6,p.body);r(17,21+y,2,2,p.skin);
      }
      if(id===2){r(10,14+y,2,7,p.trim);r(12,15+y,2,6,p.light);r(6,22,12,2,p.body);}
      if(id===3){r(7,17+y,3,3,p.trim);r(8,18+y,1,1,p.body);r(15,16+y,4,4,p.pants);}
      if(id===4){r(8,15+y,8,2,p.trim);r(11,17+y,2,5,p.trim);}
      if(id===5){r(6,15+y,12,2,p.trim);r(9,18+y,6,4,p.roof);r(10,19+y,4,2,p.trim);}
      if(id===6){r(6,16+y,12,5,p.light);r(7,17+y,10,4,p.body);r(10,15+y,3,7,p.trim);r(5,22,14,2,p.body);}
      if(id===7){r(7,15+y,2,7,p.trim);r(13,17+y,5,5,p.pants);r(14,18+y,3,1,p.trim);}
      if(id===8){r(7,15+y,9,1,p.trim);r(7,16+y,3,5,p.light);r(14,15+y,2,7,p.trim);}
      r(8,23,2,1,p.light);r(14,23,2,1,p.light);
      r(6,25,4,1,'#643e3d');r(14,25,4,1,'#643e3d');
      if(id!==2&&id!==6){
        r(8,15+y,2,1,p.trim);r(9,16+y,2,1,p.trim);r(10,17+y,2,1,p.trim);
        r(14,15+y,2,1,p.trim);r(13,16+y,2,1,p.trim);r(12,17+y,2,1,p.trim);
        r(8,20,8,1,p.pants);r(11,19,3,2,p.symbol);r(12,19,1,1,'#fff5be');
      }
      for(const x of [4,18]){r(x,18+y,2,2,p.pants);r(x,18+y,2,1,p.trim);}
      // A personal rod, no extra simulated entity.
      const rx=id===2||id===6?3:21;
      const sign=rx===3?-1:1;
      r(rx,6+y,1,20,'#49343d');r(rx,7+y,1,5,p.trim);
      r(rx+sign,3+y,1,4,p.roof);r(rx+2*sign,2+y,1,2,p.trim);
      r(rx-1,17,3,3,ink);r(rx,18,1,1,p.symbol);r(rx,21,1,2,p.trim);
    }else{
      r(4,17,16,10,p.body);r(5,18,14,2,p.light);r(10,21,4,5,p.trim);
      r(2,24,20,2,ink);
    }
    // Four distinct head silhouettes, drawn rather than copied.
    r(5,4+y,14,10,ink);r(6,6+y,12,7,p.skin);
    r(7,7+y,10,6,p.skin);r(6,9+y,2,3,p.shade);r(16,9+y,2,3,p.shade);
    r(9,12+y,6,2,p.skin);
    if(id===1){
      r(5,3+y,14,5,p.hair);r(7,1+y,10,3,p.hair);r(8,2+y,6,1,p.hairLight);
      r(5,6+y,2,3,p.hair);r(16,5+y,3,2,p.hair);r(7,7+y,4,1,ink);r(13,7+y,4,1,ink);
      r(9,12+y,6,1,p.shade);
    }else if(id===2){
      r(5,3+y,14,5,p.hair);r(7,1+y,10,3,p.hairLight);r(5,7+y,2,5,p.hair);r(17,7+y,2,5,p.hair);
      r(7,7+y,4,1,p.hairLight);r(13,7+y,4,1,p.hairLight);
      r(8,12+y,8,2,p.hair);r(10,14+y,4,3,p.hair);r(11,15+y,2,3,p.hairLight);
    }else if(id===3){
      r(5,3+y,14,5,p.hair);r(7,1+y,5,3,p.hair);r(12,2+y,5,2,p.hairLight);r(5,6+y,5,2,p.hair);
      r(7,7+y,4,1,p.hair);r(13,7+y,4,1,p.hair);r(10,12+y,4,1,ink);r(9,11+y,1,1,ink);r(14,11+y,1,1,ink);
    }else if(id===5){
      // Squared mountain hat, headband and mustache.
      r(4,3+y,16,5,p.hair);r(6,1+y,12,3,p.roof);r(3,5+y,18,2,p.trim);r(7,7+y,10,1,p.hair);r(8,12+y,8,1,p.hair);r(10,13+y,4,1,p.shade);
    }else if(id===6){
      // Broad bamboo hat and long pale beard.
      r(8,1+y,8,2,p.trim);r(5,3+y,14,2,p.roofLight);r(2,5+y,20,2,p.trim);r(5,7+y,2,5,p.hair);r(17,7+y,2,5,p.hair);r(8,12+y,8,2,p.hair);r(10,14+y,4,3,p.hair);r(11,17+y,2,2,p.hairLight);
    }else if(id===7){
      // Tied cloth band and loose dark hair.
      r(5,3+y,14,4,p.hair);r(6,1+y,8,3,p.hair);r(15,2+y,3,4,p.hairLight);r(4,5+y,15,2,p.trim);r(3,6+y,2,5,p.trim);r(9,12+y,6,1,p.shade);
    }else if(id===8){
      // Angular crest, swept hair and dark brow.
      r(5,3+y,14,5,p.hair);r(8,1+y,12,3,p.hair);r(15,1+y,5,3,p.hairLight);r(5,6+y,3,3,p.hair);r(7,8+y,4,1,ink);r(13,8+y,4,1,ink);r(10,12+y,4,1,p.shade);
    }else{
      r(5,3+y,14,5,p.hair);r(7,1+y,8,3,p.hair);r(11,1+y,4,2,p.hair);r(15,2+y,3,4,p.hairLight);
      r(5,5+y,3,4,p.hair);r(16,6+y,3,4,p.hair);r(7,8+y,4,1,ink);r(13,7+y,4,1,ink);
      r(10,12+y,4,1,p.shade);
    }
    if(id===1||id===3||id===4||id===8){
      r(4,5+y,1,3,p.hair);r(18,7+y,1,3,p.hair);
      r(10,4+y,4,1,p.hairLight);r(12,3+y,4,1,p.hairLight);
      r(6,8+y,1,2,p.hair);r(17,8+y,1,2,p.hair);
    }
    if(id===2||id===6){r(9,12+y,6,1,p.hairLight);r(11,13+y,2,1,p.shade);}
    if(id===4)r(15,10+y,1,3,p.shade);
    if(id===5)r(11,3+y,3,2,p.trim);
    if(id===7)r(5,7+y,2,2,p.symbol);
    r(7,11+y,2,1,'#d4795c');r(15,11+y,2,1,'#d4795c');
    if(frame===2){r(8,9+y,3,1,ink);r(13,9+y,3,1,ink);}
    else {r(9,9+y,2,2,ink);r(13,9+y,2,2,ink);r(9,9+y,1,1,'#f3e7cc');r(13,9+y,1,1,'#f3e7cc');}
    if(portrait&&frame===1){r(9,12+y,6,2,ink);r(10,12+y,4,1,'#f4ddc1');}
  }
  function hall(m,ox,oy){
    const p=m.palette,id=m.id,r=(x,y,w,h,c)=>rect(ox+x,oy+y,w,h,c);
    const ink='#423c37',wood='#8a674e';
    r(1,29,30,2,'#526d56');r(3,14,26,15,ink);r(4,15,24,13,p.wall);
    r(5,15,2,13,wood);r(25,15,2,13,wood);r(10,20,12,9,ink);r(12,21,8,8,wood);
    r(15,22,1,6,p.trim);r(17,24,1,1,'#eedc9e');
    for(const x of [6,23]){r(x,18,4,5,ink);r(x+1,19,2,3,'#a8c9bb');}
    // Stepped roof silhouette with overhanging eaves.
    for(let y=0;y<8;y++){const inset=Math.max(0,10-y*2);r(inset,5+y,32-2*inset,1,y===7?ink:p.roof);}
    r(0,12,32,2,p.roofLight);r(2,14,28,1,ink);
    for(const x of [1,27]){r(x,10,4,2,p.roof);r(x,9,2,1,p.roofLight);}
    r(9,3,14,2,ink);r(11,2,10,1,p.roofLight);
    // School emblems and distinct fittings: dragon, taiji, tackle, lightning.
    r(11,7,10,6,ink);r(12,8,8,4,p.symbol);
    if(id===1){r(13,9,2,2,p.roof);r(16,8,3,1,p.roof);r(17,10,2,1,p.roof);r(1,20,2,8,p.trim);r(29,20,2,8,p.trim);}
    if(id===2){r(13,8,3,4,p.wall);r(14,8,3,2,p.symbol);r(16,10,2,2,p.wall);r(0,26,7,3,'#77937e');r(25,26,7,3,'#77937e');}
    if(id===3){r(13,9,6,1,p.roof);r(15,8,2,4,p.roof);r(1,23,6,6,wood);r(2,24,4,1,p.trim);r(25,25,6,4,wood);}
    if(id===4){r(17,8,2,1,p.roof);r(15,9,3,1,p.roof);r(13,10,3,1,p.roof);r(1,23,5,6,'#879495');r(26,23,5,6,'#879495');}
    if(id===5){r(0,15,32,2,p.trim);for(const x of [1,25]){r(x,22,6,7,wood);r(x+1,23,4,2,p.symbol);}r(13,9,6,2,p.roof);}
    if(id===6){r(1,14,2,15,p.roof);r(29,14,2,15,p.roof);r(3,25,7,4,'#789c87');r(22,25,7,4,'#789c87');r(14,8,4,4,p.wall);}
    if(id===7){r(0,17,9,2,p.trim);r(1,19,6,10,p.roof);r(2,21,4,6,p.wall);r(23,22,8,7,wood);r(24,23,6,1,p.trim);}
    if(id===8){r(1,18,7,10,p.roof);r(2,19,5,8,p.wall);for(let y=21;y<27;y+=2)r(3,y,3,1,p.roof);r(25,17,5,12,p.roof);r(26,19,3,7,p.symbol);}
    r(8,29,16,2,'#bfa580');
  }
  for(const m of NPCS){
    const y=(m.id-1)*80;
    for(let f=0;f<3;f++)art(m,f*24,y+8,1,f);
    for(let f=0;f<2;f++)paintDialogueBust((x,v,w,h,c)=>rect(80+f*64+x,y+v,w,h,c),m.palette,m.id,f);
    hall(m,212,y+4);
  }
  // Two 64x72 expressions per ordinary town job, packed four per row.
  const portraitJobs=[0,1,2,3,4,5,6,9,10,11,12,13];
  for(const [index,job] of portraitJobs.entries())for(let f=0;f<2;f++){const k=index*2+f,x=(k%4)*64,y=80*NPCS.length+Math.floor(k/4)*80;paintTownBust((a,b,w,h,c)=>rect(x+a,y+b,w,h,c),job,f);}
  function townPortrait(canvas,job,expression=0){
    const ctx=canvas.getContext('2d');ctx.imageSmoothingEnabled=false;ctx.clearRect(0,0,canvas.width,canvas.height);
    const k=Math.max(0,portraitJobs.indexOf(job))*2+Number(Boolean(expression)),x=(k%4)*64,y=80*NPCS.length+Math.floor(k/4)*80;
    const scale=Math.min(canvas.width/64,canvas.height/72),w=Math.floor(64*scale),h=Math.floor(72*scale);
    ctx.drawImage(atlas,x,y,64,72,Math.floor((canvas.width-w)/2),Math.floor((canvas.height-h)/2),w,h);
  }
  function drawActor(ctx,m,x,y,now){
    const t=(now+m.id*613)%4200,f=t>4020?2:Math.floor(t/650)%2;
    ctx.drawImage(atlas,f*24,(m.id-1)*80+8,24,28,Math.round(x)-12,Math.round(y)-27,24,28);
  }
  function portrait(canvas,m,expression=0){
    const ctx=canvas.getContext('2d');ctx.imageSmoothingEnabled=false;ctx.clearRect(0,0,canvas.width,canvas.height);
    const scale=Math.min(canvas.width/64,canvas.height/72),w=Math.floor(64*scale),h=Math.floor(72*scale);
    ctx.drawImage(atlas,expression?144:80,(m.id-1)*80,64,72,Math.floor((canvas.width-w)/2),Math.floor((canvas.height-h)/2),w,h);
  }
  function drawHall(ctx,m,x,y){ctx.drawImage(atlas,212,(m.id-1)*80+4,32,32,x,y,32,32);}
  return {drawActor,portrait,townPortrait,drawHall};
}
