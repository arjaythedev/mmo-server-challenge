// Display-only crowd separation and foreground occlusion. Never feed these
// coordinates into movement, hit tests, charts, fishing or network packets.
export function actorBounds(x,y,layer,fishing=false,ferry=false){
  if(ferry&&layer===1)return {left:x-56,top:y-42,right:x+56,bottom:y+22};
  const half=layer===1?18:fishing?15:11,height=layer===1?24:layer===2?23:27;
  return {left:x-half,top:y-height,right:x+half,bottom:y+5};
}
const dims={stall:[30,30],home:[32,32],cottage:[28,30],tree:[19,23],palm:[32,44],lamp:[8,16],
  ferry:[32,32],well:[26,25],sign:[20,16],prop:[14,14],bench:[18,10],
  fence:[24,8],barrel:[8,10],crate:[9,9],flower:[13,13]};
export function sceneryBounds(kind,x,y){
  if(kind==='schoolhome'||kind==='schooltree'||kind==='schoolfeature')return {left:x,top:y-16,right:x+32,bottom:y+32};
  const [w,h]=dims[kind]||[16,16];return {left:x,top:y,right:x+w,bottom:y+h};
}
export function overlapArea(a,b){
  return Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*
    Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
}
export function coversFocus(item,focus){
  if(!focus||!item.bounds||item.self||item.y<=focus.y)return false;
  // Test the body rather than a wide nameplate or rod tip.
  return overlapArea(item.bounds,focus.bounds)>=12;
}
// Stable ID-ordered allocation, bounded candidate search, a local-first
// reservation and spatial buckets keep crowds from becoming quadratic.
const OFFSETS=[[0,0],[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1],[-2,0],[2,0]];
// Numeric row/column maps avoid string allocation and never alias negative
// or distant coordinates. Occupied portrait reservations only grow within
// one layout, so a fully blocked origin can be memoized exactly.
function cellGet(grid,x,y){return grid.get(y)?.get(x);}
function cellSet(grid,x,y,value){
  let row=grid.get(y);if(!row){row=new Map();grid.set(y,row);}
  row.set(x,value);return value;
}
// A large crowd tests up to eleven candidate centers per player. Rasterize
// the forbidden integer centers as portraits are placed. A bit lookup then
// replaces the surrounding bucket search, including at the edge of a pile.
// Only allocate planes for the body types actually being placed.
const bodyClass=(layer,flags)=>(flags&16)?2:layer===1?1:0;
function portraitMasks(players,self){
  if(self&&(!Number.isInteger(self.x*2)||!Number.isInteger(self.y*2)))return null;
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity,classes=0;
  for(const p of players){
    if(!Number.isInteger(p.x)||!Number.isInteger(p.y))return null;
    left=Math.min(left,p.x);right=Math.max(right,p.x);
    top=Math.min(top,p.y);bottom=Math.max(bottom,p.y);
    classes|=1<<bodyClass(p.layer,p.flags);
  }
  // Max offset is two horizontal strides or one vertical stride. A very
  // wide view, non-screen coordinates or sparse points keep the map path.
  const ferry=(classes&4)||(self?.flags&16),dx=ferry?148:72,dy=ferry?36:29;
  left-=dx;right+=dx;top-=dy;bottom+=dy;
  const stride=Math.ceil((right-left+1)/32),words=stride*(bottom-top+1);
  // At most 128 KiB per populated plane. Keep boundary arithmetic exact.
  if(words>32768||![left,right,top,bottom].every(Number.isSafeInteger))return null;
  const planes=[0,1,2].map(i=>classes&(1<<i)?new Uint32Array(words):null);
  function reserve(p){
    const kind=bodyClass(p.layer,p.flags);
    for(let i=0;i<3;i++){
      const bits=planes[i];if(!bits)continue;
      const size=Math.max(i,kind),w=size===2?72:size===1?30:17,h=size===2?32:13;
      // Strict overlap; a half-pixel local origin is valid on odd canvases.
      const x0=Math.max(left,Math.floor(p.x-w)+1)-left,x1=Math.min(right,Math.ceil(p.x+w)-1)-left;
      const y0=Math.max(top,Math.floor(p.y-h)+1)-top,y1=Math.min(bottom,Math.ceil(p.y+h)-1)-top;
      if(x0>x1||y0>y1)continue;
      const last=x1>>>5;
      for(let col=x0>>>5;col<=last;col++){
        const lo=col===(x0>>>5)?-1<<(x0&31):-1;
        const mask=col===last?lo&(-1>>>(31-(x1&31))):lo;
        for(let k=y0*stride+col,end=y1*stride+col;k<=end;k+=stride)bits[k]|=mask;
      }
    }
  }
  function conflicts(x,y,layer,flags){
    const u=x-left;
    return planes[bodyClass(layer,flags)][(y-top)*stride+(u>>>5)]&(1<<(u&31));
  }
  return {reserve,conflicts};
}
function portraitBuckets(players,self,cell){
  const grid=new Map();
  const range=(self?.flags&16)||players.some(p=>p.flags&16)?2:1;
  const conflicts=(x,y,layer,flags)=>{
    const u=Math.floor(x/cell),v=Math.floor(y/cell);
    for(let j=-range;j<=range;j++){
      const row=grid.get(v+j);if(!row)continue;
      for(let i=-range;i<=range;i++){
        const bucket=row.get(u+i);if(!bucket)continue;
        for(const other of bucket){
          const boat=layer===1||other.layer===1;
          const ferry=Boolean((flags|other.flags)&16);
          if(Math.abs(other.x-x)<(ferry?72:boat?30:17)&&Math.abs(other.y-y)<(ferry?32:13))return true;
        }
      }
    }
    return false;
  };
  const reserve=p=>{
    const u=Math.floor(p.x/cell),v=Math.floor(p.y/cell);
    (cellGet(grid,u,v)||cellSet(grid,u,v,[])).push(p);
  };
  return {reserve,conflicts};
}
export function arrangePlayers(players,self,canPlace=()=>true,focus=null){
  const display=[],overflowGrid=new Map(),overflow=[],cell=36;
  const masks=players.length>=256&&portraitMasks(players,self);
  const {reserve,conflicts}=masks||portraitBuckets(players,self,cell);
  // Sparse layouts cache all exhausted origins. For dense layouts a short
  // bit test costs less than allocating a map entry at every unique origin.
  const dead=masks?null:new Map();
  let blockedX,blockedY,blockedClass,blockedGroup;
  let focusStacked=false;
  const overflowGroup=p=>{
    const u=Math.floor(p.x/cell),v=Math.floor(p.y/cell);
    let group=cellGet(overflowGrid,u,v);
    if(!group){group=cellSet(overflowGrid,u,v,{x:p.x,y:p.y,count:0});overflow.push(group);}
    return group;
  };
  if(self)reserve(self);
  // Existing order often is already stable. Never mutate the caller array.
  let ordered=players;
  for(let i=1;i<players.length;i++)if(players[i-1].id>players[i].id){
    ordered=[...players].sort((a,b)=>a.id-b.id);break;
  }
  // The inspected angler gets the first legal offset after the local
  // reservation, before a dense origin can be marked fully occupied.
  const selected=focus==null?-1:ordered.findIndex(p=>p.id===focus);
  for(let rank=selected<0?0:-1;rank<ordered.length;rank++){
    if(rank===selected)continue;
    const p=ordered[rank<0?selected:rank];
    const ferry=Boolean((p.flags|self?.flags)&16),sx=ferry?74:p.layer===1||self?.layer===1?36:22,sy=ferry?36:29;
    // The origin and collision class fully determine the candidate positions
    // and reservation conflicts; terrain may still vary by player.
    const collisionClass=(p.layer<<1)|Number(Boolean(p.flags&16));
    // The focused angler goes first. Later arrivals at a blocked origin
    // can increment the same group without searching the grid again.
    if(p.x===blockedX&&p.y===blockedY&&collisionClass===blockedClass){blockedGroup.count++;continue;}
    let deadLayer=dead?.get(collisionClass);
    if(deadLayer&&cellGet(deadLayer,p.x,p.y)){overflowGroup(p).count++;continue;}
    let placed=null,allBlocked=true;
    for(const [i,j] of OFFSETS){
      const dx=i*sx,dy=j*sy,x=p.x+dx,y=p.y+dy;
      if(conflicts(x,y,p.layer,p.flags))continue;
      allBlocked=false;
      // canPlace is a pure geometry predicate; only evaluate free positions.
      if((dx||dy)&&!canPlace(p,dx,dy))continue;
      placed={...p,x,y,dx,dy};reserve(placed);display.push(placed);break;
    }
    if(!placed){
      if(p.id===focus)focusStacked=true;
      const group=overflowGroup(p);
      group.count++;
      if(allBlocked){
        blockedX=p.x;blockedY=p.y;blockedClass=collisionClass;blockedGroup=group;
        if(dead){
          if(!deadLayer){deadLayer=new Map();dead.set(collisionClass,deadLayer);}
          cellSet(deadLayer,p.x,p.y,true);
        }
      }
    }
  }
  return focusStacked?{display,overflow,focusStacked}:{display,overflow};
}
// Immediately reveal the local angler, then gently restore the foreground
// object when the player passes it. Keys are world anchored across camera motion.
export function createOcclusion(){
  let previous=new Map(),next=new Map(),last=0;
  function draw(ctx,items,focus,now){
    next.clear();const dt=Math.max(0,Math.min(100,now-last));last=now;
    let covered=0;
    for(const item of items){
      const hit=coversFocus(item,focus);
      if(hit)covered++;
      const before=ctx.globalAlpha??1;
      const prior=item.key===undefined?1:previous.get(item.key)??1;
      const opacity=hit?.34:Math.min(1,prior+dt/180);
      if(item.key!==undefined&&opacity<1)next.set(item.key,opacity);
      if(opacity!==1)ctx.globalAlpha=before*opacity;
      try{item.draw();}finally{if(ctx.globalAlpha!==before)ctx.globalAlpha=before;}
    }
    const old=previous;previous=next;next=old;return covered;
  }
  return {draw,reset(){previous.clear();next.clear();last=0;}};
}
export function drawLocalMarker(ctx,x,y,layer){
  // Keep the deck and paint visible. Two flecks flank the waterline
  // (or the boots) even when a crowded nameplate has to move.
  x=Math.round(x);y=Math.round(y)+(layer===1?9:4);
  const w=layer===1?16:8;
  ctx.fillStyle='#fff6bb';ctx.fillRect(x-w-2,y,4,1);ctx.fillRect(x+w-2,y,4,1);
  ctx.fillStyle='#85e6cf';ctx.fillRect(x-w,y+1,3,1);ctx.fillRect(x+w-3,y+1,3,1);
}
export function drawPlayerLabel(ctx,name,x,y,self=false){
  const title=self?'You':String(name||'Angler').slice(0,16);
  const w=title.length*5+8;x=Math.round(x);y=Math.round(y);
  const start=x-Math.floor(w/2);
  ctx.font='bold 8px monospace';ctx.textAlign='center';
  ctx.fillStyle=self?'#ffdc81':'#112b3ce0';ctx.fillRect(start,y-8,w,11);
  ctx.fillStyle=self?'#172e40':'#fff4d8';ctx.fillText(title,x,y);
}
export function drawCrowdCounts(ctx,groups){
  ctx.font='bold 8px monospace';ctx.textAlign='center';
  for(const {x,y,count} of groups){
    const label='+'+count,w=label.length*5+6;
    ctx.fillStyle='#17383d';ctx.fillRect(Math.round(x-w/2),Math.round(y+9),w,11);
    ctx.fillStyle='#f0d59c';ctx.fillText(label,Math.round(x),Math.round(y+17));
  }
}

// Only the selected name can move. An axis-aligned free rectangle
// nearest the preferred position touches either its original anchor,
// a canvas edge or a blocker along each displaced axis. Test these
// anchors on demand. No screen-sized grid or sort is needed.
function selectedAnchor(x,y,half,a,self,halfSelf,hud,w,h){
  if(w<2*half||h<15)return null;
  const blockers=[...hud,
    {l:self.x-halfSelf,r:self.x+halfSelf,t:self.y-61,b:self.y+24},
    {l:a.left,r:a.right,t:a.top,b:a.bottom}];
  const xs=[Math.max(half,Math.min(w-half,x))],ys=[Math.max(10,Math.min(h-5,y))];
  for(const q of blockers){
    xs.push(Math.floor(q.l-half),Math.ceil(q.r+half));
    ys.push(Math.floor(q.t-5),Math.ceil(q.b+10));
  }
  let best=null,distance=Infinity;
  for(const u of xs){
    if(u<half||u+half>w)continue;
    for(const v of ys){
      if(v<10||v+5>h)continue;
      const d=(u-x)**2+(v-y)**2;
      if(d>=distance)continue;
      let blocked=false;
      for(const q of blockers)if(u-half<q.r&&u+half>q.l&&v-10<q.b&&v+5>q.t){blocked=true;break;}
      if(!blocked){best={x:u,y:v};distance=d;}
    }
  }
  return best;
}

// Display-only. Filter against cached HUD rectangles once, then choose
// at most eight names without sorting the crowd or changing portrait order.
export function nameplates(){
  let kept=new Set(),next=new Set(),portrait=null,solo=false;
  const coversPortrait=(l,r,t,b)=>portrait&&l<portrait.right&&r>portrait.left&&
    t<portrait.bottom&&b>portrait.top;
  const candidates=[];
  const paint=(ctx,crowd,self,party,focus,compact,hud=[])=>{
    const {width:w,height:h}=ctx.canvas,cap=compact?3:8;
    next.clear();
    solo=!crowd.display.length&&!crowd.overflow.length;
    let length=0;
    const halfSelf=self.flags&16?58:40;
    // The normal arrangement puts focus first. Reserve the actual placed
    // sprite even if a caller reorders the display or the name moves to HUD.
    const target=focus==null||crowd.focusStacked?null:crowd.display.find(p=>p.id===focus);
    portrait=target?actorBounds(target.x,target.y,target.layer,
      Boolean((target.flags>>2)&3),Boolean(target.flags&16)):null;
    for(const p of crowd.display){
      let x=Math.round(p.x),y=Math.round(p.y-(p.flags&16?52:p.layer===1?25:30));
      // A skiff's usual label would extend four pixels into its hull.
      // Prefer a clear offset before searching alternate HUD anchors.
      if(p===target)y=Math.min(y,Math.floor(portrait.top-5));
      const half=Math.ceil((Math.min(16,(p.name||'Angler').length)*5+8)/2)+2;
      let l=x-half,r=x+half,t=y-10,b=y+5;
      let blocked=l<0||r>w||t<0||b>h||coversPortrait(l,r,t,b)||
        (l<self.x+halfSelf&&r>self.x-halfSelf&&t<self.y+24&&b>self.y-61);
      if(!blocked)for(const q of hud)if(l<q.r&&r>q.l&&t<q.b&&b>q.t){blocked=true;break;}
      if(blocked){
        if(p!==target)continue;
        const spot=selectedAnchor(x,y,half,portrait,self,halfSelf,hud,w,h);
        if(!spot)continue;
        x=spot.x;y=spot.y;l=x-half;r=x+half;t=y-10;b=y+5;
      }
      const c=candidates[length]??(candidates[length]={});
      length++;
      c.x=x;c.y=y;c.l=l;c.r=r;c.t=t;c.b=b;c.id=p.id;c.name=p.name;
      const group=p.id===focus?0:((p.flags>>2)&3)?1:party.has(p.id)?2:3;
      c.rank=group*2+(kept.has(p.id)?0:1);
      c.distance=(p.x-self.x)**2+(p.y-self.y)**2;
    }
    while(length&&next.size<cap){
      let best=candidates[0];
      for(let i=1;i<length;i++){
        const c=candidates[i];
        if(c.rank<best.rank||c.rank===best.rank&&(c.distance<best.distance||
            c.distance===best.distance&&c.id<best.id))best=c;
      }
      next.add(best.id);drawPlayerLabel(ctx,best.name,best.x,best.y);
      for(let i=0;i<length;){
        const c=candidates[i];
        if(c.l<best.r&&c.r>best.l&&c.t<best.b&&c.b>best.t){
          candidates[i]=candidates[--length];candidates[length]=c;
        }else i++;
      }
    }
    const temp=kept;kept=next;next=temp;
    let count=0;for(const q of crowd.overflow)count+=q.count;
    return count;
  };
  // Preserve exact portrait overflow. Losing only a name never adds
  // a player to that count. An unobstructed name has no duplicate.
  paint.readout=(count,focus,nameFor)=>{
    const label=focus!=null&&!kept.has(focus)?nameFor(focus):'';
    if(!count)return label;
    return (label?label+' · ':'')+count+' stacked';
  };
  // The local marker remains visible even when a selected boat sits
  // directly over the usual "You" label. Stay inside the local reservation.
  paint.drawLocal=(ctx,self)=>{
    if(solo)return;
    const x=Math.round(self.x),y=Math.round(self.y-(self.flags&16?52:self.layer===1?25:30));
    if(!coversPortrait(x-12,x+12,y-8,y+3)){
      drawPlayerLabel(ctx,'You',x,y,true);
    }else if(!(self.flags&16)){
      const below=Math.round(self.y+18);
      if(!coversPortrait(x-12,x+12,below-8,below+3))drawPlayerLabel(ctx,'You',x,below,true);
    }
  };
  return paint;
}
