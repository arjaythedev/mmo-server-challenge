import { mapProjection, mapMarker } from "./harbor-ui.js";
import { checkPlacement } from "./skill-ui.js";
const iconColors = { o:"#0c2239", g:"#d48239", l:"#ffca5f", b:"#4cbec5", w:"#fff5cb", a:"#ba8ffc", r:"#f16a54" };
const icons = {
  pack:["....oooo....","...ollllo...","..oog..goo..",".ollllllllo.",".olwwwwllgo.","oogggllgggoo","ogloooooolgo","oglolwwgolgo","ogloggggolgo","oogllllllgoo",".oggggggggo.","..oooooooo.."],
  crew:["............","..ooo..ooo..",".ollloorrro.",".owwwoowwwo.",".ogwgoogggo.","..ooo..ooo..",".obbbooaaao.","obwwbooaawao","obbbbooaaoao","obbbbooaaoao",".oooo..oooo.","............"],
  "skill-tree":[".....ll.....","....lwwl....","....lwwl....","..oolllo....",".obbooooggo.","obwbo..ogwgo",".obbo..oggo.","..o.o..o.o..","...ooaaoo...","....awwa....","....awwa....",".....aa....."]
};
export function paintFloat(canvas){
  const c=canvas.getContext("2d");
  const rows=["...........oo...","..........orro..",".........orro...","......oooobo....",".....orrrroo....","....orwwrrrro...","...orwrrrrrro...","...orrrrwwwwo...","...orrrwwwwwo...","...oowwwwwwo....","....oowwwwo.....","..bbbooooobbb...","bb...oo......bb.","...wwwbbwwww....","......bb........"];
  rows.forEach((line,y)=>[...line].forEach((v,x)=>{
    if(iconColors[v]){c.fillStyle=iconColors[v];c.fillRect(x,y,1,1);}
  }));
}

export function paintIcons(find){
  for(const [id,rows] of Object.entries(icons)){
    const pen=find(id).querySelector("canvas").getContext("2d");
    rows.forEach((row,y)=>[...row].forEach((c,x)=>{
      if(iconColors[c]){pen.fillStyle=iconColors[c];pen.fillRect(x,y,1,1);}
    }));
  }
}

export function sizeScene(canvas){
  const box=canvas.getBoundingClientRect();
  if(!box.width||!box.height)return;
  const viewport=canvas.parentElement;
  const zoom=Math.max(1,Math.min(viewport.clientWidth,viewport.clientHeight)/295);
  const w=Math.round(box.width/zoom),h=Math.round(box.height/zoom);
  if(canvas.width!==w)canvas.width=w;
  if(canvas.height!==h)canvas.height=h;
}

// Separate coincident portraits visually, leaving movement and interaction
// coordinates authoritative. In large crowds show the remaining stack count.
export function portraitLayout(cx,cy){
  const occupied=new Map(), counts=new Map();
  const offsets=[[0,0],[-20,0],[20,0],[0,-22],[0,22],[-20,-22],[20,-22],[-20,22],[20,22]];
  function cell(x,y){return Math.floor(x/20)+","+Math.floor(y/22);}
  function reserve(x,y){
    const key=cell(x,y),points=occupied.get(key)||[];
    points.push([x,y]);occupied.set(key,points);
  }
  function fits(x,y){
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      const near=occupied.get(cell(x+i*20,y+j*22));
      if(near?.some(([px,py])=>Math.abs(px-x)<19&&Math.abs(py-y)<21))return false;
    }
    return true;
  }
  reserve(cx,cy);
  return {
    place(x,y){
      for(const [dx,dy] of offsets){
        if(fits(x+dx,y+dy)){reserve(x+dx,y+dy);return [x+dx,y+dy];}
      }
      const k=cell(x,y),group=counts.get(k)||{x,y,total:0};
      group.total++;counts.set(k,group);
      return [x,y];
    },
    labels(pen){
      pen.textAlign="center";pen.font="bold 9px monospace";
      for(const {x,y,total} of counts.values()){
        const label="+"+total,w=label.length*6+4;
        pen.fillStyle="#15393e";pen.fillRect(x-w/2,y+3,w,12);
        pen.fillStyle="#fff0bc";pen.fillText(label,x,y+12);
      }
    }
  };
}

export function localMap(canvas,mask){
  const atlas=document.createElement("canvas");
  atlas.width=atlas.height=400;
  const map=atlas.getContext("2d");
  const palette=["#795c48","#afba7c","#356a73","#ddc99e","","","#254958"];
  for(let y=0;y<400;y++){
    for(let x=0;x<400;){
      const m=mask(x,y),start=x++;
      while(x<400&&mask(x,y)===m)x++;
      map.fillStyle=palette[m];map.fillRect(start,y,x-start,1);
    }
  }
  const pen=canvas.getContext("2d");
  return (x,y,peers,target,overview=false,layer=0)=>{
    const {sx,sy,size,position}=mapProjection(x,y,overview);
    pen.imageSmoothingEnabled=false;pen.drawImage(atlas,sx,sy,size,size,0,0,90,90);
    if(overview){pen.fillStyle='#b5d2c326';for(let i=1;i<8;i++){const v=Math.round(i*90/8);pen.fillRect(v,0,1,90);pen.fillRect(0,v,90,1);}}
    const dot=(wx,wy,size,color)=>{
      const [px,py]=position(wx,wy);if(px<0||px>=90||py<0||py>=90)return;
      pen.fillStyle=color;pen.fillRect(Math.round(px-size/2),Math.round(py-size/2),size,size);
    };
    for(const p of peers.values())if(Number.isFinite(p.x))dot(p.x,p.y,2,(p.flags&3)===layer?"#8ae5df":"#83a3a1");
    const [tx,ty]=position(target.x,target.y),m=mapMarker(tx,ty);
    if(m.outside){
      pen.fillStyle='#e9c180';
      const ux=Math.cos(m.angle),uy=Math.sin(m.angle);
      for(let j=0;j<4;j++){const xx=m.x-ux*j,yy=m.y-uy*j;pen.fillRect(Math.round(xx-uy*j*.55),Math.round(yy+ux*j*.55),1,1);pen.fillRect(Math.round(xx+uy*j*.55),Math.round(yy-ux*j*.55),1,1);}
    }else {dot(target.x,target.y,6,'#624c37');dot(target.x,target.y,4,'#efb263');}
    dot(x,y,5,"#243e41");dot(x,y,3,"#fff2c8");
  };
}

// The world renderer centers the player. Extending the canvas behind the HUD
// moves that center into free space without stretching sprites or changing
// the coordinates sent to the server.
export function frameSea(canvas,x=0,y=0){
  const left=x ? -2*Math.round(x)+"px" : "",top=y ? -2*Math.round(y)+"px" : "";
  if(canvas.style.left===left&&canvas.style.top===top)return;
  canvas.style.left=left;canvas.style.top=top;
  canvas.style.width=x ? "calc(100% + "+2*Math.round(x)+"px)" : "";
  canvas.style.height=y ? "calc(100% + "+2*Math.round(y)+"px)" : "";
  sizeScene(canvas);
}

// Try the seeded position first, then the edges of each occupied rectangle.
// In a cramped viewport preserve interactive controls ahead of scene artwork.
export function positionCheck(box,scene,spot){
  const w=scene.clientWidth,h=scene.clientHeight,bw=box.offsetWidth,bh=box.offsetHeight;
  if(!bw||!bh)return;
  function bounds(id){
    const el=scene.querySelector(id);
    if(!el||el.hidden)return null;
    return {left:el.offsetLeft,top:el.offsetTop,right:el.offsetLeft+el.offsetWidth,bottom:el.offsetTop+el.offsetHeight};
  }
  const hud=bounds("#fight-hud"),wheel=bounds("#skill-wheel");
  const seed=checkPlacement(w,h,bw,bh,spot,hud?.bottom??0,wheel);
  const zoom=Math.max(1,Math.min(w,h)/295);
  const angler={left:w/2-zoom*28,right:w/2+zoom*20,top:h/2-zoom*23,bottom:h/2+zoom*23};
  const large=scene.querySelector("#fight-hud")?.classList.contains("legend");
  // A charging Leviathan can move 132 pixels from the angler. Include
  // the outer 76 pixels of its tail and the vertical rise of the lunge.
  const reach=(large?208:98)*zoom;
  const fish={left:angler.right,right:w/2+reach,top:h/2-zoom*(large?66:25),bottom:h/2+zoom*(large?84:58)};
  const blocks=[hud,wheel,angler,fish].filter(Boolean);
  const gap=9;
  function candidates(initial,limit,size,near,far){
    const edges=blocks.flatMap(r=>[r[near]-size-gap,r[far]+gap]);
    return new Set([initial,gap,limit-size-gap,...edges].map(v=>Math.max(6,Math.min(limit-size-6,Math.round(v)))));
  }
  const xs=candidates(seed.x,w,bw,"left","right"),ys=candidates(seed.y,h,bh,"top","bottom");
  let best=Infinity,result=seed;
  for(const x of xs)for(const y of ys){
    const overlap=r=>!r?0:Math.max(0,Math.min(x+bw,r.right+gap)-Math.max(x,r.left-gap))*
      Math.max(0,Math.min(y+bh,r.bottom+gap)-Math.max(y,r.top-gap));
    const score=1e6*(overlap(hud)+overlap(wheel))+100*overlap(angler)+overlap(fish)+
      Math.hypot(seed.x-x,seed.y-y)/Math.max(w,h);
    if(score<best){best=score;result={x,y};}
  }
  box.style.left=result.x+"px";box.style.top=result.y+"px";
  const sea=scene.querySelector("#sea");
  if(!sea)return;
  let dx=0,dy=0;
  if(h>w&&result.y>hud?.bottom){
    // Reserve a strip between the stamina meters and the input controls.
    const middle=(hud.bottom+result.y)/2-12*zoom;
    dy=Math.max(0,h/2-middle);
    dx=Math.max(0,reach-w/2+6);
  }else if(result.x>=w/2&&result.y<fish.bottom&&result.y+bh>fish.top){
    const needed=w/2+reach+6-result.x;
    const available=w/2-(hud?.right??0)-26*zoom;
    dx=Math.max(0,Math.min(needed,available));
  }
  frameSea(sea,dx,dy);
}
