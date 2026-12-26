import {grounds} from './grounds.js';
import {visualTerrainMask} from './world-layout.js';
// A shared explored-cell atlas drives both map views. Panning only samples it.
import {oceanRock,arterialRoad,pierPart,forestCell,starterProp,STARTER_TOWN,cellCenter} from './world-layout.js';
import { beachBand, ridgeHeight, palmCell } from './world-layout.js';
import {centralCell,centralBeach,CENTRAL_ISLANDS,centralShoal} from './central-islands.js';
import {masterHomeAt} from './masters.js';
import {BOSSES,bossPosition} from './boss-catalog.js';
import { trenchDepth, trenchSurfaceColors } from './island-art.js';
import specialistData from './specialists.json' with {type:'json'};
import taverns from './taverns.json' with {type:'json'};
const GRID=400,CELL=25,FOG="#18394f";
const colors=["#98765a","#b4c28c","#298a9a","#e2ca98","","","#2e5369"];
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
export const STARTER_CHART_COLORS={forest:'#456d4e',building:'#98765a',market:'#d2aa70',head:'#edcd83',ferry:'#a4cfde',fish:'#90d4ad',boarding:'#e1c48e'};
const services=[];
for(const s of STARTER_TOWN.settlements){
 services.push({...cellCenter(s.head),kind:'head',label:s.name},{...cellCenter(s.market),kind:'market'},{...cellCenter(s.captain),kind:'ferry'});
}
for(const p of STARTER_TOWN.extraMarkets)services.push({...cellCenter(p),kind:'market'});
for(const d of STARTER_TOWN.docks){
 if(d.fish)services.push({...cellCenter([d.start,d.row]),kind:'fish'});
 services.push({...cellCenter([d.end,d.row+1]),kind:'boarding'});
}
export const starterChartServices=Object.freeze(services);
export function starterChartGround(x,y){
 const p=starterProp(x,y)?.[2];
 if(forestCell(x,y)||p==='tree')return STARTER_CHART_COLORS.forest;
 if(p==='home'||p==='cottage')return STARTER_CHART_COLORS.building;
 if(p==='stall')return STARTER_CHART_COLORS.market;
 return null;
}
// Etched wind rose and a short compass arrow. Only the bearing (already
// visible on the HUD) crosses fog, never a hidden person or destination.
function compassRose(g,x,y){
  const block=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(x,y,w,h);};
  for(let i=0;i<48;i++){
    const a=i*Math.PI/24;
    block(x+Math.round(Math.cos(a)*20),y+Math.round(Math.sin(a)*20),1,1,"#8acebe");
  }
  for(let i=0;i<4;i++){
    const u=[0,1,0,-1][i],v=[-1,0,1,0][i];
    for(let r=1;r<24;r++){
      const w=Math.ceil((24-r)/6);
      for(let j=-w;j<w;j++)block(x+r*u+j*v,y+r*v-j*u,1,1,j<0?"#477687":i?"#a1c7bb":"#f9d18b");
    }
  }
  block(x-2,y-2,5,5,"#edbe73");
  if(g.fillText){g.textAlign="center";g.font="bold 11px monospace";g.fillText("N",x,y-26);}
}

function headingArrow(g,x,y,bearing){
  if(!bearing?.distance||bearing.distance<20)return;
  const a=bearing.degrees*Math.PI/180,dx=Math.sin(a),dy=-Math.cos(a);
  function mark(d,s,size){
    const u=Math.round(x+dx*d-dy*s),v=Math.round(y+dy*d+dx*s);
    g.fillStyle="#162e3b";g.fillRect(u-1,v-1,size+2,size+2);
    g.fillStyle="#ffcf71";g.fillRect(u,v,size,size);
  }
  for(const r of [12,20,28,36])mark(r,0,3);
  for(let i=0;i<=7;i++){mark(51-i,i,3);mark(51-i,-i,3);}
}

export function harborChart(mini,chart,storage){
  const atlas=document.createElement("canvas");
  atlas.width=atlas.height=GRID;
  const ink=atlas.getContext("2d");
  let seen=new Uint8Array(GRID*GRID/8),key="",last=-1,dirty=false,timer;
  let active=null,previous=null;
  let centerX=200,centerY=200,span=18,drag=null;
  function save(){
    clearTimeout(timer);timer=undefined;
    if(!dirty||!key)return;
    try{storage.setItem(key,btoa(String.fromCharCode(...seen)));dirty=false;}catch{}
  }
  function paint(x,y,mask){const m=visualTerrainMask(mask(x,y),x,y),height=ridgeHeight(x,y),c=centralCell(x,y);ink.fillStyle=oceanRock(x,y)?'#519794':c?(c.kind==='slip'?'#427c86':c.kind==='pier'?'#b18f62':c.kind==='home'?(masterHomeAt(x,y)?'#e5bb70':'#98765a'):c.kind==='tree'?'#466e53':c.kind==='rock'?'#92928a':c.kind==='feature'?(c.feature==='pond'?'#589789':'#c9b18a'):c.kind==='road'?c.island.colors[2]:centralBeach(x,y)?'#e6cc98':c.island.colors[0]):pierPart(x,y)==='pier'?'#bd9867':arterialRoad(x,y)?'#c9b489':starterChartGround(x,y)|| (m===6?trenchSurfaceColors[trenchDepth(x,y)]:height>=10?'#aaa89b':height>=5?'#898a78':height>0?'#819161':palmCell(x,y)?'#557e53':m===1&&beachBand(x,y)?'#e6cc98':colors[m]);ink.fillRect(x,y,1,1);}
  function reset(token,mask){
    save();active=null;previous=null;span=18;key=token?"mpf-chart-v6-"+token:"";last=-1;dirty=false;
    seen=new Uint8Array(GRID*GRID/8);ink.fillStyle=FOG;ink.fillRect(0,0,GRID,GRID);
    if(!key)return;
    try{
      const raw=atob(storage.getItem(key)||"");
      if(raw.length!==seen.length)return;
      for(let i=0;i<raw.length;i++)seen[i]=raw.charCodeAt(i);
      for(let i=0;i<GRID*GRID;i++)if(seen[i>>3]&(1<<(i&7)))paint(i%GRID,Math.floor(i/GRID),mask);
    }catch{}
  }
  // The full client can see a landscape or portrait strip around the
  // angler. Survey only the inner, visible ellipse. Other callers retain
  // the compact two-cell footprint; zooming and panning never survey.
  function discover(wx,wy,mask,visibleWidth=0,visibleHeight=0){
    if(!key)return;
    const cx=clamp(Math.floor(wx/CELL),0,399),cy=clamp(Math.floor(wy/CELL),0,399),here=cy*GRID+cx;
    const rx=clamp(Math.floor(visibleWidth/(CELL*2)-.5),2,7);
    const ry=clamp(Math.floor(visibleHeight/(CELL*2)-.5),2,7);
    const area=here*64+ry*8+rx;
    if(area===last)return;
    last=area;
    for(let y=Math.max(0,cy-ry);y<=Math.min(399,cy+ry);y++)
      for(let x=Math.max(0,cx-rx);x<=Math.min(399,cx+rx);x++){
        const i=y*GRID+x,bit=1<<(i&7);
        if(((cx-x)/rx)**2+((cy-y)/ry)**2>1||(seen[i>>3]&bit))continue;
        seen[i>>3]|=bit;paint(x,y,mask);dirty=true;
      }
    if(dirty&&timer===undefined)timer=setTimeout(save,900);
  }
  function view(canvas,x,y,w){
    const h=w*canvas.height/canvas.width;
    return {left:clamp(x-w/2,0,GRID-w),top:clamp(y-h/2,0,GRID-h),w,h};
  }
  function draw(canvas,v,wx,wy,peers,goal,layer=0,sightings=[],fields=[],heading){
    // The atlas is still the sole terrain source. Grid markings are purely
    // decorative; undiscovered cells and peer visibility are never inferred.
    const pen=canvas.getContext("2d"),scale=canvas.width/v.w;
    pen.imageSmoothingEnabled=false;pen.drawImage(atlas,v.left,v.top,v.w,v.h,0,0,canvas.width,canvas.height);
    // World-aligned graticule, even in the unrevealed part of the chart.
    const interval=v.w>100?25:v.w>35?10:5;
    pen.fillStyle='#a1dcdc18';
    for(let i=0;i<GRID;i+=interval){
      const u=Math.round((i-v.left)*scale),t=Math.round((i-v.top)*scale);
      if(u>=0&&u<canvas.width)pen.fillRect(u,0,1,canvas.height);
      if(t>=0&&t<canvas.height)pen.fillRect(0,t,canvas.width,1);
    }
    if(canvas===chart){
      pen.fillStyle='#b2c9bb26';
      for(let n=Math.ceil(v.left/50)*50;n<v.left+v.w;n+=50)pen.fillRect(Math.round((n-v.left)*scale),0,1,canvas.height);
      for(let n=Math.ceil(v.top/50)*50;n<v.top+v.h;n+=50)pen.fillRect(0,Math.round((n-v.top)*scale),canvas.width,1);
    }
    function known(x,y){
      if(!Number.isFinite(x)||!Number.isFinite(y))return false;
      const i=clamp(Math.floor(y/CELL),0,399)*GRID+clamp(Math.floor(x/CELL),0,399);
      return Boolean(seen[i>>3]&(1<<(i&7)));
    }
    function pos(x,y){return [(x/CELL-v.left)*scale,(y/CELL-v.top)*scale];}
    function dot(x,y,color,size,outline=null,revealed=false){
      if(!revealed&&!known(x,y))return;
      const [px,py]=pos(x,y);
      if(px<0||px>=canvas.width||py<0||py>=canvas.height)return;
      if(outline){pen.fillStyle=outline;pen.fillRect(Math.round(px-size/2-1),Math.round(py-size/2-1),size+2,size+2);}
      pen.fillStyle=color;pen.fillRect(Math.round(px-size/2),Math.round(py-size/2),size,size);
    }
    if(canvas===chart){
      // Hatch the unexplored part without reading the terrain underneath.
      pen.fillStyle='#6ba9bd32';
      for(let y=17;y<canvas.height;y+=33)for(let x=12+y%4*12;x<canvas.width;x+=61){
        if(known((x/scale+v.left)*CELL,(y/scale+v.top)*CELL))continue;
        for(let n=0;n<2;n++){
          pen.fillRect(x+n*7,y,4,1);pen.fillRect(x+n*7+4,y+1,3,1);
        }
      }
      // Local landmarks at street scale. Never look up what a cell
      // contains until it has been walked past or seen from the water.
      if(scale>=14){
        for(let y=Math.floor(v.top);y<v.top+v.h;y++)for(let x=Math.floor(v.left);x<v.left+v.w;x++){
          const wx=(x+.5)*CELL,wy=(y+.5)*CELL;
          if(!known(wx,wy))continue;
          const ink=starterChartGround(x,y);
          const u=Math.round((x+.5-v.left)*scale),t=Math.round((y+.5-v.top)*scale);
          if(ink===STARTER_CHART_COLORS.forest){
            pen.fillStyle='#294e45';pen.fillRect(u-1,t,3,6);pen.fillRect(u-5,t-4,11,7);
            pen.fillStyle='#91be73';pen.fillRect(u-3,t-7,7,4);pen.fillRect(u-4,t-3,9,3);
          }else if(ink===STARTER_CHART_COLORS.building||ink===STARTER_CHART_COLORS.market){
            pen.fillStyle='#562f32';pen.fillRect(u-6,t-2,13,8);pen.fillRect(u-7,t-4,15,4);
            pen.fillStyle='#e4b46d';pen.fillRect(u-5,t-1,11,6);pen.fillRect(u-5,t-6,11,2);
            pen.fillStyle='#345160';pen.fillRect(u-1,t+1,3,5);
          }else if(pierPart(x,y)==='pier'){
            pen.fillStyle='#745142';pen.fillRect(u-4,t-scale*.43,1,scale*.86);pen.fillRect(u+4,t-scale*.43,1,scale*.86);
          }
        }
      }
      compassRose(pen,36,45);
    }
    // Service glyphs only appear on actually explored cells. Village names
    // are reserved for the expanded, sufficiently zoomed-in chart.
    for(const s of starterChartServices){
      if(!known(s.x,s.y))continue;
      const [px,py]=pos(s.x,s.y);
      if(px<2||py<2||px>=canvas.width-2||py>=canvas.height-2)continue;
      dot(s.x,s.y,STARTER_CHART_COLORS[s.kind],s.kind==='head'?6:4,'#263d40');
      if(canvas===chart&&s.label&&scale>=2&&typeof pen.fillText==='function'){
        pen.font='bold 10px monospace';pen.textAlign='center';
        const w=s.label.length*6+4,cx=clamp(Math.round(px),w/2,canvas.width-w/2),y=Math.max(13,Math.round(py)-7);
        pen.fillStyle='#19383de8';pen.fillRect(cx-w/2,y-10,w,13);
        pen.fillStyle='#f2e0b6';pen.fillText(s.label,cx,y);
      }
    }
    for(const i of CENTRAL_ISLANDS){const p=centralShoal(i);dot(p.x,p.y,'#9ad6ad',4,'#315e62');}
    for(const d of specialistData.sites){const p=cellCenter(d.cell);dot(p.x,p.y,'#dbb38b',5,'#263d40');}
    for(const d of taverns.inns){const p=cellCenter(d.cell);dot(p.x,p.y,'#b5a6d1',5,'#263d40');}
    for(const b of BOSSES){const p=bossPosition(b);dot(p.x,p.y,'#efbb75',6,'#634a3b');}
    for(const s of sightings)if(s.active)dot(s.x,s.y,s.hunt.species>=52?'#f6d77d':'#d5a6f0',7,'#4e375c');
    for(const s of fields)dot(s.x,s.y,s.survey?'#f0c878':s.secret?'#ceaff2':s.frenzy?'#f2d37b':'#9adacd',s.survey?6:s.frenzy?7:5,'#375763',!!s.survey);
    for(const p of peers.values())dot(p.x,p.y,(p.flags&3)===layer?'#91dfd2':'#7fa8b0',3,'#244a50');
    for(const site of grounds){
      let [u,z]=pos(site.x,site.y);u=Math.round(u);z=Math.round(z);
      if(u<-10||z<-10||u>canvas.width+10||z>canvas.height+10)continue;
      pen.fillStyle='#18363b';pen.fillRect(u-5,z-5,11,11);pen.fillStyle=site.color;
      if(site===grounds[0]){pen.fillRect(u-3,z-3,6,7);pen.fillStyle='#18363b';pen.fillRect(u-1,z-3,5,5);}
      else if(site===grounds[1]){pen.fillRect(u-3,z-3,2,7);pen.fillRect(u+2,z-3,2,7);}
      else {pen.fillRect(u-3,z-3,1,8);pen.fillRect(u-2,z-3,6,2);pen.fillRect(u-2,z-1,3,2);}
      if(canvas===chart&&pen.fillText){
        const w=site.name.length*6+8,l=clamp(u,w/2,canvas.width-w/2);
        pen.fillStyle='#18363b';pen.fillRect(l-w/2,z+9,w,15);
        pen.textAlign='center';pen.font='bold 10px monospace';pen.fillStyle=site.color;pen.fillText(site.name,l,z+20);
      }
    }
    if(active){
      const [u,z]=pos(active.x,active.y),r=active.radius/CELL*scale;
      if(pen.arc){pen.beginPath();pen.arc(u,z,r,0,Math.PI*2);pen.strokeStyle='#ffe6ab';pen.stroke();}
      dot(active.x,active.y,'#ffe6ab',3,'#18363b',true);
    }
    if(goal&&(goal.waypoint||goal===active||known(goal.x,goal.y))){
      const [px,py]=pos(goal.x,goal.y);
      if(px>=5&&px<canvas.width-5&&py>=5&&py<canvas.height-5){
        dot(goal.x,goal.y,'#f1c67e',5,'#654f3c',goal.waypoint||goal===active);
      }else{
        const cx=canvas.width/2,cy=canvas.height/2,dx=px-cx,dy=py-cy,k=Math.min((cx-5)/Math.max(Math.abs(dx),.01),(cy-5)/Math.max(Math.abs(dy),.01));
        const ex=cx+dx*k,ey=cy+dy*k,a=Math.atan2(dy,dx),ux=Math.cos(a),uy=Math.sin(a);
        pen.fillStyle='#f1c67e';for(let j=0;j<5;j++){pen.fillRect(Math.round(ex-ux*j-uy*j*.5),Math.round(ey-uy*j+ux*j*.5),1,1);pen.fillRect(Math.round(ex-ux*j+uy*j*.5),Math.round(ey-uy*j-ux*j*.5),1,1);}
      }
    }
    const [u,t]=pos(wx,wy);
    if(canvas===chart&&u>0&&u<canvas.width&&t>0&&t<canvas.height){
      headingArrow(pen,u,t,heading);
    }
    if(pen.arc&&known(wx,wy)){
      pen.beginPath();pen.arc(u,t,6,0,Math.PI*2);pen.strokeStyle='#ffeec8';pen.stroke();
    }
    dot(wx,wy,'#fff2c8',5,'#152b31');
  }
  function pan(dx,dy){
    const v=view(chart,centerX,centerY,span);
    centerX=clamp(v.left+v.w/2+dx,v.w/2,GRID-v.w/2);
    centerY=clamp(v.top+v.h/2+dy,v.h/2,GRID-v.h/2);
  }
  function zoom(factor){span=clamp(span*factor,10,400);pan(0,0);}
  chart.onpointerdown=e=>{drag=[e.clientX,e.clientY];chart.setPointerCapture(e.pointerId);};
  chart.onpointermove=e=>{
    if(!drag)return;
    const units=span/chart.getBoundingClientRect().width;
    pan((drag[0]-e.clientX)*units,(drag[1]-e.clientY)*units);drag=[e.clientX,e.clientY];
  };
  chart.onlostpointercapture=()=>{drag=null;};
  chart.addEventListener("wheel",e=>{e.preventDefault();zoom(e.deltaY<0?.8:1.25);},{passive:false});
  window.addEventListener("pagehide",save);
  reset(null);
  return {reset,discover,save,pan,zoom,
    event(point){active=point;},
    overview(){
      if(previous){[centerX,centerY,span]=previous;previous=null;return false;}
      previous=[centerX,centerY,span];centerX=185;centerY=191;span=280;return true;
    },
    recenter(x,y){if(previous)span=previous[2];previous=null;centerX=x/CELL;centerY=y/CELL;},
    render(x,y,peers,goal,expanded,layer=0,sightings=[],fields=[],heading){
      draw(mini,view(mini,x/CELL,y/CELL,16),x,y,peers,goal,layer,sightings,fields);
      if(expanded){draw(chart,view(chart,centerX,centerY,span),x,y,peers,goal,layer,sightings,fields,heading);const label=document.getElementById('chart-scale');if(label)label.textContent=Math.round(span*CELL).toLocaleString()+' units across';}
    }
  };
}
