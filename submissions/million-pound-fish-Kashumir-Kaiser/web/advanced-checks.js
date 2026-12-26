import { flowPairs, adjacent, rhythmTargets, checkLimit } from "./check.js";
export const FLOW_COLORS=["#e8b56d","#6fcbbb","#bc9ee1"];
// Editing is entirely local until the completed paths are submitted.
// Each path can be started at either endpoint, backtracked or redrawn.
export function createFlowBoard(seed){
  const pairs=flowPairs(seed),paths=[[],[],[]];
  let active=-1;
  const connected=i=>paths[i].length>1&&pairs[i].includes(paths[i].at(-1))&&paths[i][0]!==paths[i].at(-1);
  const colorAt=cell=>paths.findIndex(p=>p.includes(cell));
  const endpointAt=cell=>pairs.findIndex(p=>p.includes(cell));
  function touch(cell){
    if(!Number.isInteger(cell)||cell<0||cell>=16)return false;
    const endpoint=endpointAt(cell);
    if(active!==-1){
      const path=paths[active],prev=path.at(-1),target=pairs[active].find(v=>v!==path[0]);
      if(prev===cell)return false;
      const index=path.indexOf(cell);
      if(index>=0){path.splice(index+1);return true;}
      if(adjacent(prev,cell)&&(endpoint===-1||cell===target)&&colorAt(cell)===-1){
        path.push(cell);
        if(cell===target)active=-1;
        return true;
      }
    }
    if(endpoint!==-1){
      paths[endpoint]=[cell];active=endpoint;return true;
    }
    return false;
  }
  function extend(cell){
    if(active<0)return false;
    const prev=paths[active].at(-1);
    if(cell===prev)return false;
    if(adjacent(prev,cell)){
      // A drag may not accidentally start a different colored endpoint.
      if(endpointAt(cell)!==-1&&endpointAt(cell)!==active)return false;
      return touch(cell);
    }
    // Fast pointer movement can skip intermediate cells on a straight line.
    if(prev%4!==cell%4&&Math.floor(prev/4)!==Math.floor(cell/4))return false;
    const step=prev%4===cell%4?(cell>prev?4:-4):(cell>prev?1:-1);
    let changed=false;
    for(let i=prev+step;;i+=step){
      if(active<0||!extend(i))break;
      changed=true;if(i===cell)break;
    }
    return changed;
  }
  function complete(){return paths.every((p,i)=>connected(i))&&paths.flat().length===16;}
  function snapshot(){return {pairs:pairs.map(p=>[...p]),paths:paths.map(p=>[...p]),active,connected:paths.map((_,i)=>connected(i)),used:paths.flat().length,complete:complete()};}
  return {touch,extend,snapshot,complete,reset(){paths.forEach((_,i)=>paths[i]=[]);active=-1;},
    log(t){return complete()?paths.flat().map(cell=>[t,cell]):null;}};
}
// Twelve logical zones. Pick the closest safe point if the original zone
// overlaps the check panel, crew HUD, or skill wheel.
export function rhythmPosition(width,height,zone,obstacles=[],radius=46){
  const rx=Math.min(radius,Math.max(23,width/2-5)),ry=Math.min(radius,Math.max(23,height/2-5));
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const preferred={x:clamp(width*((zone%4+.5)/4),rx,width-rx),y:clamp(height*((Math.floor(zone/4)+.5)/3),ry,height-ry)};
  const clear=(p,margin)=>obstacles.every(o=>p.x+margin<=o.left||p.x-margin>=o.right||p.y+margin<=o.top||p.y-margin>=o.bottom);
  const candidates=[preferred];
  for(let y=0;y<=8;y++)for(let x=0;x<=8;x++)candidates.push({x:rx+(width-2*rx)*x/8,y:ry+(height-2*ry)*y/8});
  candidates.sort((a,b)=>(a.x-preferred.x)**2+(a.y-preferred.y)**2-((b.x-preferred.x)**2+(b.y-preferred.y)**2));
  const point=candidates.find(p=>clear(p,radius))||candidates.find(p=>clear(p,24))||preferred;
  return {x:Math.round(point.x),y:Math.round(point.y)};
}
export function rhythmCue(seed,t,log){
  const targets=rhythmTargets(seed);
  const index=targets.findIndex(([due,zone])=>t>=due-22&&t<=due+5&&!log.some(([hit,v])=>v===zone&&Math.abs(hit-due)<=5));
  if(index<0)return {index:-1,finished:t>targets.at(-1)[0]+5};
  const [due,zone]=targets[index];
  return {index,due,zone,scale:Math.max(.78,1+(due-t)/22*1.15),hittable:Math.abs(t-due)<=5,finished:false};
}
export function createAdvancedChecks(find,getFight,getTime,getLog,isSent,submit){
  const board=find("flow-board"),pathsSVG=find("flow-paths"),flow=find("flow-check"),
    rhythm=find("rhythm-field"),target=find("rhythm-target"),ring=find("rhythm-approach");
  let model=null,round=null,drag=null,cells=[],lastPosition="",shownTarget=-1;
  for(let i=0;i<16;i++){
    const b=document.createElement("button");b.type="button";b.className="flow-cell";
    b.dataset.cell=String(i);b.setAttribute("aria-label","Cell "+(i+1));
    b.onclick=e=>{if(e.detail===0&&allowed(3)&&model.touch(i))changed();};
    board.append(b);cells.push(b);
  }
  const allowed=kind=>getFight()?.kind===kind&&!isSent()&&getTime()>=3&&getTime()<=checkLimit(kind);
  function renderBoard(){
    if(!model)return;
    const state=model.snapshot();
    for(let i=0;i<16;i++){
      const endpoint=state.pairs.findIndex(p=>p.includes(i)),path=state.paths.findIndex(p=>p.includes(i));
      const color=endpoint>=0?endpoint:path;
      const b=cells[i];b.style.setProperty("--flow-color",color>=0?FLOW_COLORS[color]:"transparent");
      b.classList.toggle("endpoint",endpoint>=0);b.classList.toggle("occupied",path>=0);
      b.classList.toggle("active",path===state.active&&path>=0);
      b.textContent=endpoint>=0?String.fromCharCode(65+endpoint):"";
      b.setAttribute("aria-label",endpoint>=0?"Endpoint "+String.fromCharCode(65+endpoint)+", cell "+(i+1):"Cell "+(i+1));
    }
    pathsSVG.replaceChildren(...state.paths.filter(p=>p.length>1).map(path=>{
      const index=state.paths.indexOf(path),line=document.createElementNS("http://www.w3.org/2000/svg","polyline");
      line.setAttribute("points",path.map(c=>(c%4+.5)+","+(Math.floor(c/4)+.5)).join(" "));
      line.setAttribute("stroke",FLOW_COLORS[index]);line.setAttribute("stroke-width",".19");line.setAttribute("stroke-linecap","round");line.setAttribute("stroke-linejoin","round");line.setAttribute("fill","none");return line;
    }));
    find("flow-progress").textContent=state.connected.filter(Boolean).length+"/3 pairs · "+state.used+"/16 cells";
    find("flow-reset").disabled=isSent();
  }
  function changed(){
    renderBoard();
    if(model.complete()&&allowed(3)){
      submit(model.log(getTime()));renderBoard();drag=null;
    }
  }
  function cellAt(e){
    const b=board.getBoundingClientRect(),u=(e.clientX-b.left)/b.width,v=(e.clientY-b.top)/b.height;
    return u>=0&&u<1&&v>=0&&v<1?Math.floor(v*4)*4+Math.floor(u*4):-1;
  }
  board.onpointerdown=e=>{
    if(!allowed(3)||e.button!==0)return;
    const cell=cellAt(e);if(cell<0)return;
    e.preventDefault();drag=e.pointerId;board.setPointerCapture?.(drag);
    if(model.touch(cell))changed();
  };
  board.onpointermove=e=>{if(drag!==e.pointerId||!allowed(3))return;const cell=cellAt(e);if(cell>=0&&model.extend(cell))changed();};
  board.onpointerup=board.onpointercancel=board.onlostpointercapture=()=>{drag=null;};
  find("flow-reset").onclick=()=>{if(allowed(3)){model.reset();renderBoard();}};
  target.onclick=()=>{
    const f=getFight(),t=getTime();
    if(!allowed(4))return;
    const log=getLog(),cue=rhythmCue(f.seed,t,log);
    if(cue.index<0||cue.index!==shownTarget||!cue.hittable)return;
    log.push([t,cue.zone]);target.hidden=true;
    if(log.length===4||cue.index===3)submit(log);
  };
  function begin(f,fresh){
    if(!fresh&&round===f.round)return;
    round=f.round;drag=null;lastPosition="";shownTarget=-1;
    flow.hidden=f.kind!==3;rhythm.hidden=f.kind!==4;target.hidden=true;
    model=f.kind===3?createFlowBoard(f.seed):null;
    if(model)renderBoard();
  }
  function update(f,t,log,sent){
    if(f.kind===3){
      board.classList.toggle("waiting",t<3||t>checkLimit(3)||sent);
      return;
    }
    if(f.kind!==4)return;
    if(sent||t<3){target.hidden=true;return;}
    const cue=rhythmCue(f.seed,t,log);
    find("rhythm-progress").textContent=log.length+"/4 hits";
    if(cue.finished){target.hidden=true;submit(log);return;}
    if(cue.index<0){target.hidden=true;return;}
    const field=find("scene"),w=field.clientWidth,h=field.clientHeight;
    const obstacles=["fight-hud","check","skill-wheel"].map(id=>find(id)).filter(e=>!e.hidden).map(e=>({left:e.offsetLeft,top:e.offsetTop,right:e.offsetLeft+e.offsetWidth,bottom:e.offsetTop+e.offsetHeight}));
    const key=JSON.stringify([f.round,cue.index,w,h,obstacles]);
    if(lastPosition!==key){lastPosition=key;const pos=rhythmPosition(w,h,cue.zone,obstacles,w<440||h<480?39:46);target.style.left=pos.x+"px";target.style.top=pos.y+"px";}
    shownTarget=cue.index;target.hidden=false;target.dataset.ready=String(cue.hittable);target.setAttribute("aria-label","Hit circle "+(cue.index+1)+" of 4");
    find("rhythm-number").textContent=cue.index+1;ring.style.transform="translate(-50%,-50%) scale("+cue.scale+")";
  }
  function reset(){round=null;model=null;drag=null;lastPosition="";shownTarget=-1;flow.hidden=true;rhythm.hidden=true;target.hidden=true;}
  return {begin,update,reset};
}
