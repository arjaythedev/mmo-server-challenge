// Harbor presentation. This journal is local to the current connection,
// not an authoritative lifetime record or replacement for the creel.
import { fishArtKey,fishName,speciesById } from './fish-visuals.js';
import {upgradeCost,canUpgrade,rodDescription} from './balance.js';
import {ingredientFor} from './spirit-ui.js';
export function makeJournal(limit=40){
  let rows=[],caught=0,crew=0,ended=0,best=0,coins=0,legends=0;
  function reset(){rows=[];caught=0;crew=0;ended=0;best=0;coins=0;legends=0;}
  function record(m,me,place,now){
    if(!me)return;
    let row;
    if(m.type==='payout'){
      const personal=m.winner===me;
      row={kind:personal?'catch':'share',weight:m.weight,species:m.species,score:m.score,cash:m.cash,place,now};
      if(personal){caught++;best=Math.max(best,m.weight);if(m.weight===1000000)legends++;}
      else{crew++;coins+=m.cash;}
    }else if(m.type==='ended'){row={kind:'end',reason:m.text,place,now};ended++;}
    else return;
    rows.unshift(row);if(rows.length>limit)rows.length=limit;
  }
  function snapshot(){return {rows:rows.slice(),caught,crew,ended,best,coins,legends};}
  return {reset,record,snapshot};
}
export function bearingInfo(x,y,target){
  const dx=target.x-x,dy=target.y-y,distance=Math.hypot(dx,dy);
  const degrees=(Math.atan2(dx,-dy)*180/Math.PI+360)%360;
  const compass=['N','NE','E','SE','S','SW','W','NW'][Math.round(degrees/45)%8];
  return {degrees,distance:Math.round(distance),compass:distance<1?'Here':compass};
}
export function mapProjection(x,y,overview=false){
  const size=overview?400:30,span=400-size;
  const sx=overview?0:Math.max(0,Math.min(span,Math.floor(x/25)-15));
  const sy=overview?0:Math.max(0,Math.min(span,Math.floor(y/25)-15));
  return {sx,sy,size,position:(wx,wy)=>[(wx/25-sx)*90/size,(wy/25-sy)*90/size]};
}
export function mapMarker(px,py,margin=5){
  if(px>=margin&&px<=90-margin&&py>=margin&&py<=90-margin)return {x:px,y:py,outside:false,angle:0};
  const dx=px-45,dy=py-45,k=(45-margin)/Math.max(Math.abs(dx),Math.abs(dy),1);
  return {x:45+dx*k,y:45+dy*k,outside:true,angle:Math.atan2(dy,dx)};
}
export function nearbyInfo(p,x,y,layer,fight,me){
  const role=(p.flags>>2)&3,peerLayer=p.flags&3;
  const inRange=peerLayer===layer&&Math.hypot(p.x-x,p.y-y)<=40;
  const action=inRange?(!fight&&role===1?'join':fight?.owner===me&&role===0?'invite':null):null;
  return {role:['Angler','Owner','Helper','Intruder'][role]||'Angler',peerLayer:(peerLayer===1&&(p.flags&16)?'Ferry':['Land','Skiff','Diving','Island'][peerLayer])||'Unknown',inRange,action};
}
export function commissionInfo(inventory,tick){
  const end=inventory?.finish;
  if(!end)return {active:false,ready:false,seconds:0,progress:0};
  const remaining=Math.max(0,end-tick);
  return {active:true,ready:remaining===0,seconds:Math.ceil(remaining/20),progress:Math.max(0,Math.min(1,1-remaining/100))};
}
// Market pages are immutable snapshots; a server revision binds each transaction.
export function createMarketUI($,preview,send){
  let active=false,request=0,page=0,snapshot=null,selected=null,pending=false;
  const option=(value,label)=>{const el=document.createElement('option');el.value=String(value);el.textContent=label;return el;};
  function render(){
    const select=$('market-select'),fish=selected===null?null:snapshot?.items[selected];
    select.replaceChildren(option('','Choose a catch'),...(snapshot?.items||[]).map((f,i)=>option(i,fishName(f[0],f[2])+' · '+f[0].toLocaleString()+' lb')));
    select.value=selected===null?'':String(selected);
    select.disabled=!snapshot||!snapshot.items.length||pending;
    $('market-prev').disabled=!snapshot||page===0||pending;
    $('market-next').disabled=!snapshot||page+1>=snapshot.pages||pending;
    $('market-page').textContent=snapshot?(page+1)+' / '+snapshot.pages:'…';
    $('sell').disabled=$('harvest').disabled=!fish||pending;
    preview(fish,pending);
  }
  function load(target=page){
    if(!active)return;
    page=Math.max(0,target);snapshot=null;selected=null;pending=false;
    request=(request+1)>>>0;render();send('market_bag',{page,request});
  }
  function trade(op,extra={}){
    if(!active||pending||selected===null||!snapshot?.items[selected])return false;
    const args={...extra,revision:snapshot.revision,index:snapshot.page*8+selected};
    pending=true;render();$('market-feedback').textContent='Awaiting market confirmation…';send(op,args);return true;
  }
  $('market-select').onchange=()=>{
    const raw=$('market-select').value,i=Number(raw);
    selected=raw!==''&&Number.isInteger(i)&&snapshot?.items[i]?i:null;render();
  };
  $('market-prev').onclick=()=>{if(snapshot&&page>0&&!pending)load(page-1);};
  $('market-next').onclick=()=>{if(snapshot&&page+1<snapshot.pages&&!pending)load(page+1);};
  $('sell').onclick=()=>trade('sell');$('harvest').onclick=()=>trade('harvest');
  return {
    open(){active=true;$('market-feedback').textContent='';load(0);},
    close(){active=false;snapshot=null;selected=null;pending=false;render();},
    refresh(){if(active){if(pending)$('market-feedback').textContent='Creel updated. Select your next catch.';load();}},
    receive(m){if(!active||m.request!==request)return;snapshot=m;page=m.page;selected=null;pending=false;render();},
    deliver(offer,window){return trade('deliver_village',{offer,window});},
    starterDeliver(args){return trade('starter_delivery',args);},
    notice(text){if(!active||(!text.startsWith('Market:')&&!text.startsWith('Village:')&&!text.startsWith('Starter market:')))return;$('market-feedback').textContent=text.slice(text.indexOf(':')+1).trim();if(pending)load();}
  };
}

export function createHarborUI($,art){
  const journal=makeJournal(),thumbs=new Map();
  function thumbnail(weight,species){
    const family=fishArtKey(weight,species);
    if(!thumbs.has(family)){
      const canvas=document.createElement('canvas');canvas.width=114;canvas.height=60;
      art.fishPortrait(canvas,weight,species);
      thumbs.set(family,canvas.toDataURL('image/png'));
    }
    const image=document.createElement('img');image.src=thumbs.get(family);image.alt='';image.width=114;image.height=60;
    return image;
  }
  function el(tag,cls,content){
    const node=document.createElement(tag);
    if(cls)node.className=cls;if(content!==undefined)node.textContent=content;return node;
  }
  function creel(m){
    const rows=m.items.map(([weight,value,species])=>{
      const li=el('li','creel-slot');
      if(weight===1000000)li.classList.add('legend-slot');
      li.append(thumbnail(weight,species),el('strong','slot-weight',(speciesById(species)?fishName(weight,species)+' · ':'')+weight.toLocaleString()+' lb'),el('small','slot-value',value.toLocaleString()+' coins'));
      if(weight===1000000)li.append(el('small','slot-legend','Legendary catch'));
      return li;
    });
    $('items').replaceChildren(...rows);
    $('creel-empty').hidden=rows.length!==0;
    $('page').textContent=(m.page+1)+' / '+m.pages;
  }
  function renderJournal(){
    const s=journal.snapshot();
    $('journal-caught').textContent=s.caught.toLocaleString();
    $('journal-best').textContent=s.best?s.best.toLocaleString()+' lb':'—';
    $('journal-shares').textContent=s.crew.toLocaleString();
    $('journal-coins').textContent=s.coins.toLocaleString();
    $('journal-legend').textContent=s.legends?'Million-Pound Fish landed ×'+s.legends:'Million-Pound Fish · not landed this connection';
    $('journal-legend').classList.toggle('unlocked',s.legends>0);
    $('journal-empty').hidden=s.rows.length!==0;
    const rows=s.rows.map(v=>{
      const li=el('li','journal-row');
      if(v.weight)li.append(thumbnail(v.weight,v.species));else li.append(el('div','journal-end-mark','×'));
      const content=el('div','journal-content');
      const title=v.kind==='end'?v.reason:(speciesById(v.species)?fishName(v.weight,v.species)+' · ':'')+v.weight.toLocaleString()+' lb '+(v.kind==='catch'?'landed':'· crew catch');
      const detail=v.kind==='catch'?'Contribution '+v.score.toLocaleString():v.kind==='share'?v.cash.toLocaleString()+' coins · contribution '+v.score.toLocaleString():'Line ended';
      content.append(el('strong','',title),el('small','',detail),el('small','journal-location',v.place+' · '+new Date(v.now).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})));
      li.append(content);return li;
    });
    $('journal-entries').replaceChildren(...rows);
  }
  function record(m,me,place,now){journal.record(m,me,place,now);renderJournal();}
  function marketCatch(fish){
    $('shop-catch-image').replaceChildren(...(fish?[thumbnail(fish[0],fish[2])]:[]));
    $('shop-catch-card').classList.toggle('empty',!fish);
    $('latest').textContent=fish?fishName(fish[0],fish[2])+' · '+fish[0].toLocaleString()+' lb · '+fish[1].toLocaleString()+' coins':'Choose a catch from your creel.';
    const ingredient=fish&&ingredientFor(fish[2]);
    $('market-yield').textContent=fish?'Harvest: '+fish[3]+' materials'+(fish[4]?' + '+fish[4]+' regional parts':'')+(ingredient?' + 1 '+ingredient.name+' (if stock has room)':''):'';
  }
  function inventory(m){
    $('shop-cash').textContent=m.cash.toLocaleString();
    $('shop-mat').textContent=m.material.toLocaleString();
    $('shop-count').textContent=m.count.toLocaleString();
    for(const name of ['blank','line']){
      const level=m[name],steps=$('tier-'+name).children;
      for(let i=0;i<steps.length;i++)steps[i].dataset.tier=i<=level?'owned':'next';
      const recipe=upgradeCost(level);
      const cost=recipe?recipe.materials+' material'+(recipe.materials===1?'':'s')+(recipe.coins?' · '+recipe.coins+' coins':''):'Fully upgraded';
      $('cost-'+name).textContent=cost;
      $('cost-'+name).classList.toggle('affordable',canUpgrade(m,name));
      $('cost-'+name).title=name==='blank'?rodDescription(level):'Snaps at '+(3+level)+' line damage';
      $(name).disabled=!canUpgrade(m,name);
    }
  }
  let lastCommission='';
  function commission(m,tick){
    const c=commissionInfo(m,tick);
    $('commission').hidden=!c.active;
    if(c.active){
      $('commission-bar').style.transform='scaleX('+c.progress+')';
      const label=c.ready?'Ready to claim':c.seconds+'s remaining';
      if(label!==lastCommission){$('commission-label').textContent=label;lastCommission=label;}
    }
  }
  function reset(){
    journal.reset();renderJournal();
    $('items').replaceChildren();$('creel-empty').hidden=false;$('page').textContent='1 / 1';
    $('prev').disabled=true;$('next').disabled=true;
    $('shop-catch-image').replaceChildren();$('shop-catch-card').classList.add('empty');
    for(const id of ['cash','mat','catchCount','shop-cash','shop-mat','shop-count'])$(id).textContent='0';
    $('latest').textContent='Your creel is empty.';$('commission').hidden=true;$('claim').hidden=true;lastCommission='';
  }
  return {creel,record,inventory,commission,reset,renderJournal,marketCatch};
}
