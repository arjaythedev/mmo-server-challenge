import {tideOffer,tidePrice} from './tackle-box.js';
// Harbor presentation. This journal is local to the current connection,
// not an authoritative lifetime record or replacement for the creel.
import { fishArtKey,fishName,speciesById } from './fish-visuals.js';
import {workshopLock} from './expedition.js';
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
export function createMarketUI($,preview,send,thumbnail,supplies,cash){
  let quote=null,lastSecond=-1,stockKey="";
  const price=(weight,value)=>tidePrice(quote?.buyer,weight,value);
  function tide(tick){
    if(!active||!supplies)return;
    const stock=supplies.current();
    const second=Math.floor(tick/20),key=[stock?.revision,cash(),supplies.busy(),pending].join('/');
    if(second===lastSecond&&stockKey===key)return;
    lastSecond=second;stockKey=key;
    const next=tideOffer(tick);
    if(quote?.window!==next.window){
      if(quote&&!pending){
        $('market-feedback').textContent=selected===null?'':'A new buyer arrived. Pick a catch to see the new price.';
        selected=null;
      }
      quote=next;trayPage=undefined;
      $('buyer-name').textContent=next.buyer.name;
      $('buyer-wants').textContent=next.buyer.want+' · +'+next.buyer.bonus+'%';
      render();
    }
    const b=next.buyer,claimed=stock?.deal===next.window;
    const needed=(stock?.shrimp??0)+b.shrimp-6,full=needed>0;
    const cost=full?'Free '+needed+(needed===1?' slot':' slots'):b.cost+' coins';
    $('buyer-time').textContent=Math.floor(next.seconds/60)+':'+String(next.seconds%60).padStart(2,'0');
    $('buy-shrimp').disabled=!stock||claimed||full||pending||supplies.busy()||cash()<b.cost;
    $('bundle-price').textContent=claimed?'Bundle bought':b.shrimp+' shrimp · '+cost;
  }
  if(supplies)$('buy-shrimp').onclick=()=>{
    if(!pending&&quote&&supplies.bundle(quote.window)){
      $('buy-shrimp').disabled=true;
      $('market-feedback').textContent='Buying live shrimp…';
    }
  };
  let active=false,request=0,page=0,snapshot=null,selected=null,pending=false;
  const option=(value,label)=>{const el=document.createElement('option');el.value=String(value);el.textContent=label;return el;};
  let trayPage,order;
  const tray=$('market-tray'),sort=$('market-sort'),select=$('market-select');
  function choose(i){
    if(!active||pending||!snapshot)return;
    selected=Number.isInteger(i)&&snapshot.items[i]?i:null;
    $('market-feedback').textContent='';
    render();
    // A tall creel can place the trade buttons below the fold on phones.
    if(selected!==null)$('sell').scrollIntoView?.({block:'nearest'});
  }
  // Reorder only the visible references. Server indexes always address the
  // original immutable page, even for catches of identical species and size.
  function drawTray(){
    if(snapshot===trayPage&&order===sort.value)return;
    trayPage=snapshot;order=sort.value;
    const source=snapshot,rows=(source?.items??[]).map(([weight,value,species],i)=>({
      i,weight,value:price(weight,value),premium:price(weight,value)>value,species,name:fishName(weight,species),size:weight.toLocaleString()+' lb'
    }));
    if(order==='weight'||order==='value')rows.sort((a,b)=>b[order]-a[order]);
    select.replaceChildren(option('','Choose a catch'),...rows.map(f=>option(f.i,f.name+' · '+f.size)));
    tray.replaceChildren(...rows.map(f=>{
      const button=document.createElement('button'),label=document.createElement('strong'),price=document.createElement('small');
      button.type='button';button.dataset.slot=String(f.i);button.dataset.name=f.name;
      button.title=f.name+' · '+f.size+' · '+f.value.toLocaleString()+' coins';
      button.ariaLabel=button.title;
      if(f.premium)button.dataset.premium='yes';
      if(f.weight===1000000)button.dataset.legend='true';
      if(thumbnail)button.append(thumbnail(f.weight,f.species));
      label.textContent=f.size;price.textContent=f.value.toLocaleString();
      button.append(label,price);
      button.onclick=()=>{if(source===snapshot)choose(f.i);};
      return button;
    }));
    $('market-empty').hidden=rows.length!==0;
    $('market-empty').textContent=source?'Your creel is empty. Bring a fish back from the water.':'Checking your creel…';
    $('market-pagination').hidden=!source||source.pages<2;
    sort.hidden=rows.length<2;
  }
  function render(){
    const fish=selected===null?null:snapshot?.items[selected];
    drawTray();
    for(const button of tray.children){
      button.ariaPressed=String(Number(button.dataset.slot)===selected);
      button.disabled=pending;
    }
    select.value=selected===null?'':String(selected);
    select.disabled=!snapshot||!snapshot.items.length||pending;
    sort.disabled=pending;
    $('market-prev').disabled=!snapshot||page===0||pending;
    $('market-next').disabled=!snapshot||page+1>=snapshot.pages||pending;
    $('market-page').textContent=snapshot?(page+1)+' / '+snapshot.pages:'…';
    $('sell').disabled=$('harvest').disabled=!fish||pending;
    $('sell').textContent=fish?'Sell · '+price(fish[0],fish[1]).toLocaleString()+' coins':'Sell catch';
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
  select.onchange=()=>choose(select.value===''?null:Number(select.value));
  sort.onchange=()=>{if(active&&!pending)render();};
  $('market-prev').onclick=()=>{if(snapshot&&page>0&&!pending)load(page-1);};
  $('market-next').onclick=()=>{if(snapshot&&page+1<snapshot.pages&&!pending)load(page+1);};
  $('sell').onclick=()=>quote?trade('market_sale',{window:quote.window}):trade('sell');$('harvest').onclick=()=>trade('harvest');
  return {
    tick:tide,
    open(){quote=null;lastSecond=-1;active=true;$('market-feedback').textContent='';load(0);},
    close(){active=false;snapshot=null;selected=null;pending=false;render();},
    refresh(m){if(active){if(pending)$('market-feedback').textContent=m?.count===0?'':'Choose another catch to trade.';load();}},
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
    $('latest').textContent=fish?fishName(fish[0],fish[2])+' · '+fish[0].toLocaleString()+' lb':'Choose a catch from your creel.';
    const ingredient=fish&&ingredientFor(fish[2]);
    $('market-yield').textContent=fish?'Harvest · '+fish[3]+' material'+(fish[3]===1?'':'s')+(fish[4]?' + '+fish[4]+' regional part'+(fish[4]===1?'':'s'):'')+(ingredient?' + 1 '+ingredient.name+' (if stock has room)':''):'';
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
      const requirement=workshopLock(m,level);
      $('cost-'+name).textContent=cost+(requirement?' · '+requirement:'');
      $('cost-'+name).classList.toggle('affordable',canUpgrade(m,name));
      $('cost-'+name).title=name==='blank'?rodDescription(level):'Snaps at '+(3+level)+' line damage';
      $(name).disabled=!canUpgrade(m,name);
    }
  }
  let lastCommission='';
  function commission(m,tick){
    const c=commissionInfo(m,tick);
    $('commission').hidden=!c.active;
    $('claim').disabled=!c.ready;
    if(c.active){
      $('commission-bar').style.transform='scaleX('+c.progress+')';
      const label=c.ready?'Ready to claim':c.seconds+'s remaining';
      if(c.ready)$('goal').textContent='Claim your finished upgrade before ordering the next one.';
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
  return {creel,record,inventory,commission,reset,renderJournal,marketCatch,thumbnail};
}
