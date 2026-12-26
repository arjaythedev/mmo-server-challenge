// The same four hand-drawn signs turn up on a visitor's lantern, on a
// page in the journal, and finally reflected in the fishing grounds.
export const SIGNS=[
 {name:'Ember',color:'#ff9864',light:'#ffe494',art:[
  '    +    ','   ++    ','   +#  + ','  +#+  + ',' +##++++ ',' +##+###+','+###*###+','+##***##+',' +##*##+ ','  +++++  ']},
 {name:'Moon',color:'#75cffd',light:'#fff3c2',art:[
  '   ++    ','  +#   * ',' +#   ***','+#    *  ','+#       ','+#       ','+##     +',' +##   +#','  +####+ ','   ++++  ']},
 {name:'Leaf',color:'#55e8b4',light:'#f9fb97',art:[
  '       ++','    +++#+','  ++####+',' +####*#+',' +###*##+','+###*##+ ','+##*###+ ',' +*##++  ',' *+++    ','*        ']},
 {name:'Bolt',color:'#c599ff',light:'#fff19e',art:[
  '    ++++ ','   +###  ','  +##*   ',' +##*    ','+##****++','++++*##+ ','   *##+  ','  *##+   ',' *#+     ',' +       ']}
];
// Collapse adjacent pixels and outline each row once, outside the render loop.
for(const sign of SIGNS){
 const runs=[];
 for(const [y,row] of sign.art.entries())for(let x=0;x<row.length;){
  const c=row[x],start=x++;
  while(row[x]===c)x++;
  if(c!==' ')runs.push([start-4,y-5,x-start,c==='*'?'#fffde6':c==='#'?sign.light:sign.color]);
 }
 sign.runs=runs;
}
export function drawSign(g,id,x,y){
 const runs=SIGNS[id-1].runs;
 g.fillStyle='#162940';
 for(const [u,v,w] of runs)g.fillRect(x+u-1,y+v-1,w+2,3);
 for(const [u,v,w,c] of runs){g.fillStyle=c;g.fillRect(x+u,y+v,w,1);}
}
function star(g,x,y,size,c){
 g.fillStyle=c;g.fillRect(x-size,y,size*2+1,1);g.fillRect(x,y-size-1,1,size*2+3);
 g.fillStyle='#fffcea';g.fillRect(x,y-1,1,3);
}
export function guestGlow(g,npc,now,reduced=false){
 if(!npc.visible)return;
 const id=npc.master.island,{px:x,py:y}=npc,sign=SIGNS[id-1];
 const t=reduced?0:now*.0026+id,prev=g.globalAlpha;
 // Keep clear of the visitor and of a player standing beside them.
 const side=x>=g.canvas.width/2?1:-1;
 const sx=x+side*17,sy=y-18+Math.round(Math.sin(t)*2);
 g.globalAlpha=prev*.28;
 g.fillStyle=sign.color;g.fillRect(sx-6,sy-7,13,14);g.fillRect(sx-7,sy-5,15,10);
 g.globalAlpha=prev;
 drawSign(g,id,sx,sy);
 for(let j=0;j<4;j++){
  const f=(t*.24+j*.25)%1;
  const u=x+side*Math.round(12+Math.sin(t+j*3)*5);
  g.globalAlpha=prev*Math.sin(Math.PI*f);
  star(g,u,y+3-Math.round(13*f),j%2,sign.light);
 }
 g.globalAlpha=prev;
}

// A broken oval of phosphorescence and a floating reflection. Visibility
// is decided in paintField. This never registers a hidden chart marker.
export function waterSign(g,id,x,y,now,reduced=false){
 const sign=SIGNS[id-1],t=reduced?0:now*.0017+id,prev=g.globalAlpha;
 for(let i=0;i<24;i++){
  const a=i*Math.PI/12+t*.42,k=1+.08*Math.sin(t*2+i);
  const u=x+Math.round(Math.cos(a)*35*k),v=y+Math.round(Math.sin(a)*17*k);
  g.globalAlpha=prev*(.54+.29*Math.sin(a*4-t*2));
  g.fillStyle=sign.color;g.fillRect(u-3,v,6,2);
  g.fillStyle=sign.light;g.fillRect(u-1,v,3,1);
  if(i%6===0){g.globalAlpha=prev;star(g,u,v-3,2,sign.light);}
 }
 const sy=y-12+Math.round(Math.sin(t)*2);
 g.globalAlpha=prev;
 drawSign(g,id,x,sy);
 for(let i=0;i<5;i++){
  const u=x+Math.round(3*Math.sin(t*3+i*3));
  g.globalAlpha=prev*(.57-.09*i);g.fillStyle=i%2?sign.color:sign.light;
  g.fillRect(u-4,sy+8+i*3,10-i,1);
 }
 g.globalAlpha=prev;
}
