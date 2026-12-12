import { mapProjection, mapMarker } from "./harbor-ui.js";
import { checkPlacement } from "./skill-ui.js";
const iconColors = { o:"#382e29", g:"#b67c4d", l:"#e1b576", b:"#537d85", w:"#f3ddaf" };
const icons = {
  pack:["............","....oooo....","...og..go...","..oooooooo..","..ogllllgo..",".oggggggggo.",".ollllllllo.",".ogggwwgggo.",".ogggwwgggo.",".oggggggggo.","..oooooooo..","............"],
  crew:["............","............","..ooo..ooo..",".owwwoowwwo.",".owwwoowwwo.","..ooo..ooo..","..obboobbo..",".obbboobbbo.",".obbboobbbo.",".oooooooooo.","............","............"],
  "skill-tree":["............",".....oo.....","....owwo....","....owwo....",".....oo.....","..oooooooo..","..o..oo..o..",".ooo.oo.ooo.",".oboo..oobo.",".ooo....ooo.","............","............"]
};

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
  const zoom=Math.max(1,Math.min(box.width,box.height)/400);
  canvas.width=Math.round(box.width/zoom);
  canvas.height=Math.round(box.height/zoom);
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

export function positionCheck(box,scene,spot){
  const hud=scene.querySelector("#fight-hud"),wheel=scene.querySelector("#skill-wheel");
  const obstacle=wheel&&!wheel.hidden?{left:wheel.offsetLeft,top:wheel.offsetTop,right:wheel.offsetLeft+wheel.offsetWidth,bottom:wheel.offsetTop+wheel.offsetHeight}:null;
  const {x,y}=checkPlacement(scene.clientWidth,scene.clientHeight,box.offsetWidth,box.offsetHeight,spot,hud&&!hud.hidden?hud.offsetTop+hud.offsetHeight:0,obstacle);
  box.style.left=x+"px";box.style.top=y+"px";
}
