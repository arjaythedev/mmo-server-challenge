// Each non-legendary species has a unique silhouette/palette/pattern.
// Bake all non-Leviathan frames into a single catalog-sized atlas.
// The legacy Leviathan keeps its dedicated phase atlas.
import {SPECIES,speciesById} from './fish-visuals.js';
const W=38,H=20,FRAMES=5;
export function createSpeciesArt(){
  const atlas=Object.assign(document.createElement('canvas'),{width:W*FRAMES,height:H*SPECIES.length});
  const g=atlas.getContext('2d');g.imageSmoothingEnabled=false;
  for(const s of SPECIES){
    if(s.id===17)continue;
    const [ink,body,belly,accent]=s.colors;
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
      r(eye[0],eye[1],2,2,'#1e3137');r(eye[0],eye[1],1,1,'#fff0ce');
    }
  }
  function blit(ctx,id,frame,x,y,scale=1){
    const s=speciesById(id);if(!s||s.id===17)return false;
    const f=((frame%FRAMES)+FRAMES)%FRAMES;
    ctx.drawImage(atlas,f*W,(id-1)*H,W,H,Math.round(x),Math.round(y),W*scale,H*scale);return true;
  }
  function centered(ctx,id,frame,x,y,scale=1){return blit(ctx,id,frame,x-W*scale/2,y-H*scale/2,scale);}
  function portrait(ctx,id,w,h){return centered(ctx,id,0,w/2,h/2,Math.max(1,Math.min(3,Math.floor(Math.min(w/W,h/H)))));}
  return {blit,centered,portrait};
}
