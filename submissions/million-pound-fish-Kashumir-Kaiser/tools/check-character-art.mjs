import assert from 'node:assert/strict';
import {createAnglerSprites,paintSkiff,hatStyles} from '../web/character-art.js';
import {townColours,paintTownsperson} from '../web/civilian-art.js';
import {paintTownBust,paintDialogueBust} from '../web/dialogue-art.js';
import {NPCS} from '../web/masters.js';

// The atlas clips sprites, which masks one-pixel errors in a normal browser.
// Test the integer brush coordinates before any clipping or global offsets.
let painted=0;
function sprite(width,height,paint){
  const colours=new Set();
  function point(x,y){
    assert(Number.isInteger(x)&&Number.isInteger(y));
    assert(x>=0&&y>=0&&x<=width&&y<=height,
      `Pixel (${x}, ${y}) outside ${width} × ${height} sprite`);
  }
  paint((x,y,w,h,c)=>{
    point(x,y);point(x+w,y+h);
    assert(w>0&&h>0&&c);
    colours.add(c);
  },(points,c)=>{
    assert(c);
    for(const [x,y] of points)point(x,y);
    colours.add(c);
  });
  assert(colours.size>1);
  painted++;
  return colours;
}
const {hats}=createAnglerSprites(sprite);
for(const [n,hat] of hatStyles.entries())assert(hats[n].has(hat.color));
for(let dir=0;dir<4;dir++)for(const front of [true,false]){
  sprite(34,26,(r,p)=>paintSkiff(r,p,dir,front));
}
for(const [job,palette] of townColours.entries()){
  if(!palette)continue;
  for(let dir=0;dir<2;dir++)for(let frame=0;frame<(job<9?5:3);frame++){
    const clothes=sprite(25,25,r=>paintTownsperson(r,job,dir,frame));
    assert(clothes.has(palette.body));
  }
  for(const face of [0,1]){
    const portrait=sprite(64,72,r=>paintTownBust(r,job,face));
    assert(portrait.has(palette.body));
  }
}
for(const m of NPCS)for(const face of [0,1]){
  sprite(64,72,r=>paintDialogueBust(r,m.palette,m.id,face));
}
console.log('Verified',painted,'character, portrait, hat and skiff sprites before atlas clipping.');
