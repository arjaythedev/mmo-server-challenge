// Each non-legendary species has a unique silhouette/palette/pattern.
// Bake all non-Leviathan frames into a single catalog-sized atlas.
// The legacy Leviathan keeps its dedicated phase atlas.
import {SPECIES,speciesById} from './fish-visuals.js';
const W=38,H=20,FRAMES=5;
function mix(a,b,f){
  return '#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-f)+parseInt(b.slice(i,i+2),16)*f).toString(16).padStart(2,'0')).join('');
}
export function createSpeciesArt(){
  const atlas=Object.assign(document.createElement('canvas'),{width:W*FRAMES,height:H*SPECIES.length});
  const g=atlas.getContext('2d');g.imageSmoothingEnabled=false;
  for(const s of SPECIES){
    if(s.id===17)continue;
    const [edge,body,belly,accent]=s.colors;
    const ink=mix(edge,'#102036',.37),shade=mix(edge,body,.46),rim=mix(belly,'#fffbe4',.64);
    for(let f=0;f<FRAMES;f++){
      const ox=f*W,oy=(s.id-1)*H,t=[0,2,3,1,-1][f];
      const r=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(ox+W-x-w,oy+y,w,h);};
      const p=(pts,c)=>{
        const low=Math.max(0,Math.min(...pts.map(q=>q[1]))),high=Math.min(H,Math.max(...pts.map(q=>q[1])));
        for(let y=low;y<high;y++){
          const hits=[];
          for(let i=0,j=pts.length-1;i<pts.length;j=i++){
            const [a,b]=pts[j],[x,z]=pts[i];if((b>y+.5)!==(z>y+.5))hits.push(a+(y+.5-b)*(x-a)/(z-b));
          }
          hits.sort((a,b)=>a-b);
          for(let i=0;i+1<hits.length;i+=2){const l=Math.max(0,Math.ceil(hits[i]-.5)),rr=Math.min(W,Math.ceil(hits[i+1]-.5));if(rr>l)r(l,y,rr-l,1,c);}
        }
      };
      let eye=[31,8],center=[18,7,10,5];
      if(s.shape===4){ // ray, broad wings and trailing tail
        p([[0,12+t],[10,10],[15,3],[23,0],[30,5],[37,10],[30,15],[21,19],[15,14],[10,11],[0,14+t]],ink);
        p([[11,10],[17,5],[23,2],[30,7],[35,10],[27,14],[21,17],[16,12]],body);
        p([[14,11],[23,13],[32,10],[26,15],[21,17]],belly);eye=[28,8];center=[17,7,10,5];
      }else if(s.shape===5){ // turtle, shell and flippers
        p([[2,8+t],[8,8],[11,4],[20,1],[28,3],[32,7],[37,7],[38,10],[34,12],[30,12],[26,16],[18,17],[10,14],[5,15-t]],ink);
        p([[9,9],[13,4],[21,3],[27,5],[30,9],[27,13],[19,15],[13,12]],body);
        p([[12,13],[17,14],[19,19],[15,19],[10,15]],ink);p([[25,13],[29,13],[33,17],[29,18],[24,15]],ink);
        r(32,8,4,3,body);r(12,10,15,2,belly);eye=[35,8];center=[15,5,10,7];
      }else if(s.shape===6){ // shark, tall dorsal fin and forked tail
        p([[0,1+t],[8,8],[16,6],[19,0],[24,6],[29,7],[37,9],[36,12],[29,14],[22,14],[18,19],[15,13],[8,12],[0,19-t],[3,10]],ink);
        p([[8,9],[18,8],[28,8],[35,10],[29,12],[20,12],[10,11]],body);
        p([[12,11],[22,12],[35,10],[31,13],[22,14],[15,12]],belly);eye=[32,9];center=[18,8,10,4];
      }else if(s.shape===1){ // dart / pike
        p([[0,3+t],[9,8],[19,6],[23,3],[27,7],[34,7],[38,10],[33,13],[19,14],[9,12],[0,17-t],[4,10]],ink);
        p([[10,9],[22,8],[33,8],[36,10],[30,12],[18,12],[10,11]],body);
        p([[13,11],[23,11],[35,10],[30,13],[18,13]],belly);eye=[32,8];center=[15,8,13,4];
      }else if(s.shape===2){ // broad carp / bream
        p([[1,3+t],[10,8],[15,3],[24,1],[31,3],[37,8],[37,12],[31,17],[24,19],[15,17],[10,12],[1,17-t],[4,10]],ink);
        p([[11,9],[17,4],[24,3],[30,5],[35,9],[34,13],[29,16],[22,17],[16,14]],body);
        p([[16,11],[24,13],[34,11],[31,15],[25,17],[20,16]],belly);eye=[32,7];center=[17,6,12,6];
      }else if(s.shape===3){ // spiny and horned
        p([[1,4+t],[10,8],[14,6],[16,2],[19,5],[22,1],[24,5],[27,2],[30,6],[35,7],[38,10],[34,14],[26,17],[17,16],[10,12],[1,16-t],[4,10]],ink);
        p([[10,9],[16,7],[26,6],[33,8],[35,11],[30,14],[22,15],[16,13]],body);
        p([[16,11],[24,12],[33,11],[29,14],[22,15],[18,13]],belly);eye=[32,8];center=[16,7,12,6];
      }else{ // flowing koi / bass
        p([[1,4+t],[10,8],[15,6],[20,3],[29,4],[36,8],[37,11],[33,15],[24,17],[17,16],[10,12],[1,16-t],[4,10]],ink);
        p([[10,9],[17,6],[25,5],[31,6],[35,9],[34,13],[30,15],[21,15],[15,12]],body);
        p([[15,11],[24,12],[33,11],[31,14],[23,15],[17,13]],belly);
        p([[17,7],[21,2],[25,3],[25,6]],ink);p([[19,13],[24,18],[26,14]],ink);eye=[31,7];center=[17,7,12,5];
      }
      // Model a caudal peduncle and two curved fin lobes. The tail flexes
      // around the joint so even a small fish reads against the water.
      if(s.shape!==4&&s.shape!==5){
        const fin=s.id===1?'#e7a04f':s.shape===6?shade:body;
        const crease=s.id===1?'#ffce71':accent;
        const tip=s.shape===6?1:s.shape===0||s.shape===3?4:3;
        const top=Math.max(1,tip+Math.round(t*.65)),bottom=20-top;
        p([[2,top+2],[10,9],[13,9],[13,11],[10,11],[2,bottom-2],[5,10]],shade);
        p([[3,top+2],[9,9],[6,9],[4,8]],fin);
        p([[3,bottom-2],[9,11],[6,11],[4,12]],fin);
        r(7,9,5,1,rim);r(10,10,5,1,body);
        r(4,top+3,2,1,crease);r(4,bottom-4,2,1,fin);
      }
      if(s.shape===1||s.shape===6){
        // A contrasting back, translucent dorsal and a pale lower jaw.
        p([[11,8],[18,6],[24,5],[32,6],[36,9],[32,10],[10,10]],shade);
        p([[12,9],[18,7],[28,6],[34,8],[36,10],[30,13],[19,13],[11,11]],body);
        p([[13,10],[25,11],[36,10],[31,13],[21,14],[15,12]],belly);
        p([[14,12],[18,14],[16,16],[21,15],[23,13]],ink);
        p([[17,13],[18,15],[21,14]],body);
        r(21,12,8,1,rim);
        if(s.shape===1){
          p([[16,7],[20,2],[24,4],[26,6]],ink);
          p([[18,6],[20,3],[23,4],[24,6]],s.id===1?'#f3aa54':body);
          r(18,6,7,1,shade);
          r(23,6,5,1,rim);
        }else{
          p([[18,6],[19,2],[22,6]],body);
          r(19,5,3,1,shade);
        }
        if(s.id===1){
          r(17,7,10,1,'#9bdce4');r(11,10,16,1,'#fff2bb');
          r(11,11,11,1,'#ace3ed');r(17,14,3,1,'#ffba5a');
        }
      }else if(s.shape===2){
        // A wide sail, rounded lower fins and a raised scale line.
        p([[13,6],[15,1],[21,1],[27,3],[16,8]],ink);
        p([[15,5],[16,2],[20,2],[23,3],[19,5]],shade);
        r(16,3,3,1,accent);r(17,4,3,1,body);
        p([[11,8],[18,5],[23,4],[29,5],[27,7],[16,8],[12,10]],shade);
        r(20,4,6,1,rim);r(27,5,3,1,rim);
        p([[14,11],[18,14],[23,16],[27,17],[30,16],[25,18],[19,17]],belly);
        p([[14,13],[21,16],[15,18]],ink);
        r(16,15,2,1,accent);r(22,16,5,1,rim);
      }else if(s.shape===3){
        for(const [a,b] of [[16,4],[22,3],[27,4]])r(a,b,1,3,body);
        r(15,7,6,1,shade);r(21,6,7,1,rim);r(18,14,7,1,rim);
      }else if(s.shape===0){
        p([[18,6],[21,3],[24,4],[24,5]],body);r(22,3,2,1,accent);
        r(14,8,3,1,shade);r(20,5,8,1,rim);r(18,13,5,1,rim);
        r(21,15,2,1,body);r(22,16,1,1,accent);
      }else if(s.shape===4){
        p([[1,12+t],[13,9],[15,10],[3,13+t]],body);
        p([[15,8],[20,4],[23,2],[25,4],[22,4],[17,8]],rim);
        p([[17,12],[21,15],[27,14],[21,17]],shade);
        r(14,9,3,1,accent);r(27,6,2,1,accent);
      }else if(s.shape===5){
        p([[4,10],[8,9],[12,11],[7,13]],body);
        p([[13,15],[16,16],[18,18],[15,18]],body);
        p([[26,14],[29,14],[31,17],[28,16]],body);
        r(17,3,6,1,rim);r(14,5,2,1,rim);r(25,5,2,1,rim);
        r(16,12,10,1,shade);r(14,11,11,1,rim);
        r(31,7,6,5,ink);r(32,7,4,4,body);r(30,8,3,3,body);
        r(32,7,4,1,accent);r(33,10,4,1,belly);
        r(32,8,1,2,shade);eye=[34,8];
      }
      const [x,y,w,h]=center;
      if(s.pattern==='stripe')r(x,y+1,w,1,accent);
      else if(s.pattern==='bars')for(let j=0;j<3;j++)r(x+j*Math.floor(w/3),y,1,h,accent);
      else if(s.pattern==='spots')for(const [a,b] of [[0,0],[4,2],[8,0],[6,4]])r(x+a,y+b%h,2,1,accent);
      else if(s.pattern==='scales')for(let row=0;row<2;row++)for(let col=0;col<3;col++)r(x+col*3+row,y+row*3,2,1,accent);
      else if(s.pattern==='patch'){r(x,y,4,3,accent);r(x+7,y+2,3,3,accent);}
      else if(s.pattern==='horn'){p([[28,6],[31,1],[32,7]],accent);r(x,y+2,w,1,accent);}
      else if(s.pattern==='lightning'){r(x+5,y,4,1,accent);r(x+3,y+1,4,1,accent);r(x+6,y+2,4,1,accent);r(x+4,y+3,3,1,accent);}
      else{r(x+3,y,1,5,accent);r(x+1,y+2,5,1,accent);r(x+8,y+1,2,1,accent);}
      // Distinct silhouettes and light-sensitive markings for the trench fauna.
      if(s.id===45){r(30,11,6,1,accent);r(34,12,4,1,accent);r(31,13,4,1,accent);r(35,14,3,1,accent);}
      if(s.id===46){p([[13,6],[15,0],[18,7]],accent);p([[22,6],[25,0],[28,7]],ink);}
      if(s.id===47){r(13,8,3,2,accent);r(21,9,3,2,accent);r(29,10,3,2,accent);}
      if(s.id===48){p([[25,7],[28,1],[30,7]],accent);p([[30,8],[34,4],[34,9]],accent);}
      if(s.id===49){for(const [a,b] of [[12,8],[17,6],[22,7],[27,8]]){r(a,b,3,2,accent);r(a+1,b,1,1,belly);}}
      // Mutations have luminous growths, gill scars and mineral fins, not just a new palette.
      if(s.mutation_of){
        if(s.id%2===0){p([[14,7],[16,1],[19,6]],accent);p([[21,7],[24,2],[26,7]],accent);r(28,10,2,1,accent);}
        else{p([[11,9],[13,3],[16,7]],accent);p([[25,7],[29,1],[31,8]],accent);r(27,11,4,1,accent);r(25,13,3,1,accent);}
        r(eye[0]-2,eye[1]+3,3,1,accent);
      }
      // Cultivation-era giants have luminous crests, scutes or horns.
      if(s.id===50){r(29,11,8,1,accent);r(31,13,6,1,accent);r(33,15,4,1,accent);p([[12,7],[16,1],[20,7]],accent);}
      if(s.id===51){p([[8,8],[2,0],[0,3],[5,9]],accent);r(17,6,3,5,ink);r(18,7,1,3,belly);r(25,9,4,3,accent);}
      if(s.id===52){for(const [u,v] of [[12,7],[17,5],[22,5],[27,7]]){r(u,v,3,3,ink);r(u+1,v,2,1,accent);}p([[25,6],[28,0],[31,6]],accent);}
      if(s.id===53){p([[25,7],[29,0],[32,7]],accent);p([[16,7],[19,0],[22,7]],accent);r(30,12,5,1,ink);r(31,13,1,1,belly);r(33,13,1,1,belly);}
      // Secret spirit fish have glowing vein patterns and unusual crests.
      if(s.id===54){r(30,11,7,1,accent);r(32,13,5,1,accent);p([[15,6],[19,0],[22,6]],accent);}
      if(s.id===55){r(14,7,3,3,accent);r(24,10,3,3,accent);p([[8,7],[3,1],[1,3],[5,8]],belly);}
      if(s.id===56){for(const [u,v] of [[13,7],[18,5],[23,6],[28,8]])r(u,v,3,2,accent);p([[24,6],[27,0],[30,6]],accent);}
      if(s.id===57){p([[15,7],[18,1],[20,7]],accent);r(11,10,6,1,accent);r(18,11,5,1,accent);r(26,9,4,1,accent);}
      // Each regional boss has an individual silhouette detail.
      if(s.boss===1){p([[25,6],[26,0],[29,0],[30,6]],accent);p([[32,6],[35,2],[35,8]],accent);r(14,10,10,1,belly);}
      if(s.boss===2){r(16,6,4,3,ink);r(24,10,5,3,ink);r(18,7,1,1,belly);r(26,11,1,1,belly);p([[7,8],[3,1],[1,0],[3,8]],accent);}
      if(s.boss===3){for(const [a,b] of [[14,6],[20,4],[25,7],[18,10]]){r(a,b,3,3,ink);r(a+1,b+1,1,1,accent);}p([[15,4],[17,0],[19,4]],accent);}
      if(s.boss===4){p([[18,7],[20,0],[24,0],[26,7]],accent);r(30,12,5,1,ink);r(31,13,1,1,belly);r(33,13,1,1,belly);}
      // Near fin, sloped gill cover and a crisp forward-looking eye.
      if(s.shape!==4&&s.shape!==5){
        const gill=s.shape===1||s.shape===6?28:27;
        r(gill,8,1,3,shade);r(gill+1,11,1,1,shade);
        p([[gill,10],[gill-6,12],[gill-4,14],[gill-1,13]],ink);
        r(gill-4,12,3,1,s.id===1?'#f6a64b':accent);
        r(gill-2,11,2,1,rim);
        r(34,10,3,1,ink);r(33,11,2,1,belly);
      }
      const [ex,ey]=eye;
      if(s.shape!==5){
        r(ex-1,ey-1,4,4,ink);
        r(ex,ey-1,2,4,'#ffd577');
        r(ex-1,ey,4,2,'#ffd577');
      }
      r(ex,ey,2,2,'#0e2334');r(ex,ey,1,1,'#fffeea');
    }
  }
  function blit(ctx,id,frame,x,y,scale=1){
    const s=speciesById(id);if(!s||s.id===17)return false;
    const f=((frame%FRAMES)+FRAMES)%FRAMES;
    ctx.drawImage(atlas,f*W,(id-1)*H,W,H,Math.round(x),Math.round(y),W*scale,H*scale);return true;
  }
  function centered(ctx,id,frame,x,y,scale=1){return blit(ctx,id,frame,x-W*scale/2,y-H*scale/2,scale);}
  function portrait(ctx,id,w,h){return centered(ctx,id,0,w/2,h/2,Math.max(1,Math.min(3,Math.floor(Math.min(w/W,h/H)))));}
  // Concentric broken rings stay below an ordinary catch. The larger ring
  // expands and fades with each tail beat, then falls back into the sea.
  function wake(ctx,x,y,pose,now){
    const before=ctx.globalAlpha??1,scale=pose.scale;
    const left=Math.round(x),line=Math.round(y+4*scale);
    const t=now%830/830,w=Math.round((18+7*t)*scale),h=Math.round((4+4*t)*scale);
    ctx.fillStyle='#0b3652';ctx.globalAlpha=before*.47;
    ctx.fillRect(left-16*scale,line-2*scale,32*scale,4*scale);
    ctx.fillRect(left-12*scale,line+2*scale,24*scale,2*scale);
    ctx.fillStyle='#99ebdf';ctx.globalAlpha=before*.72*(1-t);
    ctx.fillRect(left-10*scale,line-h,20*scale,1);
    ctx.fillRect(left-11*scale,line+h,22*scale,1);
    for(const side of [-1,1]){
      ctx.fillRect(left+side*(w-2)-2,line-1,5,2);
      ctx.fillRect(left+side*(w-5)-3,line+Math.round(h*.67),6,1);
      ctx.fillRect(left+side*(w-4)-3,line-Math.round(h*.7),6,1);
    }
    ctx.globalAlpha=before;
  }
  function spray(ctx,x,y,pose,now){
    const before=ctx.globalAlpha??1,scale=pose.scale;
    const u=Math.round(x),v=Math.round(y+5*scale);
    const flick=Math.round(2*Math.sin(now*.012));
    ctx.fillStyle='#ceffed';
    ctx.fillRect(u-16*scale+flick,v,7*scale,1);
    ctx.fillRect(u-9*scale,v+scale,6*scale,1);
    ctx.fillRect(u+8*scale,v,7*scale,1);
    ctx.fillRect(u+13*scale-flick,v-scale,4*scale,1);
    ctx.fillStyle='#fffbd9';
    for(let i=0;i<7;i++){
      const t=((now+i*129)%580)/580;
      const foot=i<5?15:-14,dx=(i<5?1:-1)*t*(5+i%3*3);
      const dy=4*t*(1-t)*(4+(i*7)%5+pose.tension*10);
      ctx.globalAlpha=before*(1-t*t);
      ctx.fillRect(u+Math.round((foot+dx)*scale),v-Math.round(dy*scale),i%3===0?2:1,2);
    }
    ctx.globalAlpha=before;
  }
  return {blit,centered,portrait,wake,spray};
}
