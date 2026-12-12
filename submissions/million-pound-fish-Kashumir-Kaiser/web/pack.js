import { equipmentLook, paintGear } from "./character-art.js";
import {fishName,speciesById} from "./fish-visuals.js";
import {rodDescription} from './balance.js';
function icon(kind,tone=0,art=null,weight=0,account=null,species){
  if(kind==="fish"&&art){const canvas=document.createElement("canvas");canvas.width=114;canvas.height=60;canvas.setAttribute("aria-hidden","true");art.fishPortrait(canvas,weight,species);return canvas;}
  if(kind==="rod"&&account){const canvas=document.createElement("canvas");canvas.width=64;canvas.height=34;canvas.setAttribute("aria-hidden","true");paintGear(canvas,account.blank,account.line);return canvas;}
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=16;canvas.setAttribute("aria-hidden","true");
  const g=canvas.getContext("2d"),look=equipmentLook(account?.blank,account?.line);
  const box=(x,y,w,h,color)=>{g.fillStyle=color;g.fillRect(x,y,w,h);};
  if(kind==="fish"){
    const colors=["#598f9a","#75965e","#c28257","#987fac"];
    box(1,5,2,7,"#584537");box(3,6,2,5,"#745c4a");box(5,5,7,7,"#473e37");
    box(7,4,5,1,"#473e37");box(12,6,2,5,"#473e37");box(14,7,1,3,"#473e37");
    box(6,6,6,4,colors[tone%4]);box(9,5,3,2,colors[tone%4]);box(3,7,3,3,colors[tone%4]);
    box(7,9,5,2,"#dfd1a1");box(8,6,2,1,"#bed6bd");box(11,6,2,2,"#fcdfac");box(12,6,1,1,"#332e2e");
  }else if(kind==="rod"){
    for(let i=0;i<10;i++){box(2+i,13-i,2,2,"#644630");box(2+i,13-i,1,1,"#deb378");}
    box(5,11,3,3,"#4a5651");box(6,11,2,2,"#b0bcb1");box(12,2,2,2,"#5c4635");box(14,4,1,6,"#cbac77");
  }else if(kind==="line"){
    box(4,3,8,2,"#754f36");box(5,5,6,7,"#a08f71");box(4,12,8,2,"#754f36");
    for(let y=5;y<12;y+=2)box(5,y,6,1,look.line.color);box(2,10,3,1,"#9b856b");box(2,11,1,2,"#9b856b");
  }else{
    for(const [x,y] of [[2,7],[5,4],[6,9]]){box(x,y,8,4,"#725036");box(x+1,y,6,2,"#d59c61");box(x,y+1,2,2,"#edc087");}
  }
  return canvas;
}

export function fieldPack(find,art=null){
  let account=null,fish=[],page=0,selected=0;
  function entries(){
    const a=account||{blank:0,line:0,material:0};
    return [
      {kind:"rod",name:"Fishing rod",desc:"Blank level "+(a.blank+1)+" · "+rodDescription(a.blank),count:1},
      {kind:"line",name:"Fishing line",desc:"Line level "+(a.line+1)+" · Snaps at "+(3+a.line)+" line damage",count:1},
      a.material?{kind:"wood",name:"Crafting materials",desc:"For rod and line commissions at the pier shop.",count:a.material}:null,
      ...Array.from({length:8},(_,i)=>fish[i]?{kind:"fish",tone:fish[i][0]%4,weight:fish[i][0],species:fish[i][2],name:speciesById(fish[i][2])?fishName(fish[i][0],fish[i][2]):fish[i][0].toLocaleString()+" lb catch",desc:fish[i][0].toLocaleString()+" lb · "+(speciesById(fish[i][2])?.rarity??"Catch")+" · "+fish[i][1].toLocaleString()+" coins",count:1}:null)
    ];
  }
  function details(items){
    const item=items[selected];
    find("item-name").textContent=item?.name||"Empty slot";find("item-detail").textContent=item?.desc||"";
    find("item-preview").replaceChildren(...(item?[icon(item.kind,item.tone,art,item.weight,account,item.species)]:[]));
    for(const b of find("inventory").querySelectorAll("[data-slot]"))b.setAttribute("aria-pressed",String(Number(b.dataset.slot)===selected));
  }
  function render(){
    const items=entries(),hadFocus=document.activeElement?.dataset?.slot!==undefined;
    find("equipment").replaceChildren();find("items").replaceChildren();
    items.forEach((item,i)=>{
      const b=document.createElement("button");b.className="item-slot";b.dataset.slot=i;
      if(item?.weight===1000000)b.classList.add("legend-slot");if(item)b.classList.add("occupied");
      b.setAttribute("aria-label",item?.name||"Empty slot");
      if(item){b.append(icon(item.kind,item.tone,art,item.weight,account,item.species));if(item.weight){const label=document.createElement("small");label.textContent=item.weight.toLocaleString()+" lb";b.append(label);}if(item.count>1){const n=document.createElement("b");n.textContent=item.count;b.append(n);}}
      b.onclick=b.onfocus=()=>{selected=i;details(items);};
      (i<3?find("equipment"):find("items")).append(b);
    });
    details(items);
    if(hadFocus)find("inventory").querySelector('[data-slot="'+selected+'"]')?.focus({preventScroll:true});
  }
  return {
    reset(){account=null;fish=[];page=0;selected=0;render();},
    update(m){account=m;render();},
    bag(m){if(page!==m.page)selected=3;page=m.page;fish=m.items;render();},
    navigate(k){
      if(!["w","a","s","d"].includes(k))return false;
      const row=selected<3?0:1+Math.floor((selected-3)/4),col=row===0?selected:(selected-3)%4;
      const y=Math.max(0,Math.min(2,row+(k==="w"?-1:k==="s"?1:0)));
      const x=Math.max(0,Math.min(y===0?2:3,col+(k==="a"?-1:k==="d"?1:0)));
      selected=y===0?x:3+(y-1)*4+x;find("inventory").querySelector('[data-slot="'+selected+'"]')?.focus();return true;
    }
  };
}
