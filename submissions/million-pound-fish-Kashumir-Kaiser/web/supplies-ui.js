import {progressionReady} from './progression-gate.js';
import data from './supplies.json' with {type:'json'};
export const ITEMS=data.items,STOCK_MAX=data.max_stock,RECOVERY_LIMIT=data.encounter_limit;
export const SHRIMP=11;
const shrimp={id:SHRIMP,kind:'bait',name:'Live shrimp',short:'Shrimp'};
export const baitCount=(s,id)=>id===SHRIMP?s?.shrimp??0:s?.stock[id-1]??0;
export const supplyById=id=>id===SHRIMP?shrimp:ITEMS[id-1]?.id===id?ITEMS[id-1]:null;
export function validStock(s){
  const counter=n=>Number.isInteger(n)&&n>=0&&n<=0xffffffff;
  return !!s&&(s.trap_ready===undefined||counter(s.trap_ready))&&(s.deal==null||counter(s.deal))
    &&(s.shrimp===undefined||Number.isInteger(s.shrimp)&&s.shrimp>=0&&s.shrimp<=6)&&Array.isArray(s.stock)&&s.stock.length===ITEMS.length&&s.stock.every(n=>Number.isInteger(n)&&n>=0&&n<=STOCK_MAX)&&counter(s.revision)&&(s.bait===0||supplyById(s.bait)?.kind==='bait'&&baitCount(s,s.bait)>0);
}
export function canBuy(m,s,d,quantity){return !d.spirit_region&&!!progressionReady(m)&&!!s&&[1,5].includes(quantity)&&(m.kit?.[3]??0)>=d.min_rank&&m.cash>=d.coins*quantity&&s.stock[d.id-1]+quantity<=STOCK_MAX;}
export function createSuppliesUI($,send,clock=()=>performance.now()){
  let stock=null,inventory=null,pending=null,round=null,recovery=null,limit=RECOVERY_LIMIT,closed=false,stamp='',fightStamp='';
  function readLimit(c){return c?.recovery_limit===RECOVERY_LIMIT+1?RECOVERY_LIMIT+1:RECOVERY_LIMIT;}
  function feedback(message){$('supply-feedback').textContent=message;$('bait-feedback').textContent=message;$('recovery-feedback').textContent=message;}
  function request(op,args){
    if(pending||!stock)return false;
    pending={op,at:clock(),revision:stock.revision};feedback('Requesting…');render();send(op,{...args,revision:stock.revision});return true;
  }
  function choose(id){if(round!==null||!stock||id===stock.bait||(id!==0&&!(supplyById(id)?.kind==='bait'&&baitCount(stock,id)>0)))return false;return request('select_bait',{item:id});}
  function buy(id,quantity){const d=supplyById(id);if(round!==null||!d||!canBuy(inventory,stock,d,quantity))return false;return request('buy_supply',{item:id,quantity});}
  function recover(id){if(round===null||closed||!recovery||recovery[0]>=limit||recovery[1]||!stock?.stock[id-1]||supplyById(id)?.kind==='bait'||!supplyById(id))return false;return request('recover',{item:id,round});}
  function renderFight(){
    // Empty potion slots should not crowd out the timing check. Keep the
    // last-use acknowledgement visible for the remainder of this round.
    const stocked=ITEMS.some(d=>d.kind!=='bait'&&stock?.stock[d.id-1]);
    $('recovery-hud').hidden=!recovery||(!stocked&&!recovery[1]&&!pending);
    if(!recovery)return;
    const k=JSON.stringify([round,recovery,limit,stock?.stock,closed,!!pending]);if(k===fightStamp)return;fightStamp=k;
    $('recovery-remaining').textContent=Math.max(0,limit-recovery[0])+' / '+limit+' uses left';
    for(const d of ITEMS.filter(x=>x.kind!=='bait')){
      const b=$('recover-'+d.id),n=stock?.stock[d.id-1]??0;
      b.hidden=!n; b.textContent=d.short+' ×'+n;b.title=d.description;b.disabled=closed||!!pending||recovery[0]>=limit||!!recovery[1]||!n;
    }
  }
  function render(){
    renderFight();const key=JSON.stringify([stock,inventory?.cash,progressionReady(inventory),inventory?.kit?.[3],round!==null,!!pending]);if(key===stamp)return;stamp=key;
    const selected=supplyById(stock?.bait)?.name??'Plain hook (free)';
    $('supply-summary').textContent='Selected bait: '+selected+(stock?.bait?' ×'+baitCount(stock,stock.bait):'')+' · '+ITEMS.filter(d=>d.kind!=='bait').map(d=>d.short+' ×'+(stock?.stock[d.id-1]??0)).join(' · ');
    const opts=[0,...(stock?.shrimp?[SHRIMP]:[]),...ITEMS.filter(d=>d.kind==='bait'&&(stock?.stock[d.id-1]??0)>0).map(d=>d.id)];
    $('bait-select').replaceChildren(...opts.map(id=>{const o=document.createElement('option');o.value=String(id);o.textContent=id?supplyById(id).name+' ×'+baitCount(stock,id):'Plain hook (free)';return o;}));
    $('bait-select').value=String(stock?.bait??0);$('bait-select').disabled=!stock||!!pending||round!==null;
    $('supply-list').replaceChildren(...ITEMS.map(d=>{
      const card=document.createElement('article'),title=document.createElement('strong'),desc=document.createElement('p'),cost=document.createElement('small'),buttons=document.createElement('div');
      card.className='fitting-card supply-card';title.textContent=d.name+' · ×'+(stock?.stock[d.id-1]??0);desc.textContent=d.description;cost.textContent=d.spirit_region?'Craft at its home island market · Rank '+(d.min_rank+1):d.coins+' coins each · Rank '+(d.min_rank+1);
      buttons.className='supply-actions';
      for(const qty of d.spirit_region?[]:[1,5]){const b=document.createElement('button');b.type='button';b.textContent='Buy '+qty+' · '+d.coins*qty+'c';b.disabled=!!pending||round!==null||!canBuy(inventory,stock,d,qty);b.onclick=()=>buy(d.id,qty);buttons.append(b);}
      card.append(title,desc,cost,buttons);return card;
    }));
    $('shop-bait').textContent='Selected bait: '+selected;
  }
  function receive(s){if(!validStock(s)||stock&&s.revision<stock.revision)return false;if(pending&&s.revision>pending.revision)pending=null;stock=s;render();return true;}
  function receiveInventory(m){inventory=m;render();}
  function begin(f){const next=f?.combat?.recovery;if(!f){round=null;recovery=null;limit=RECOVERY_LIMIT;closed=false;pending=null;feedback('');render();return;}if(round!==f.round){round=f.round;closed=false;limit=readLimit(f.combat);recovery=Array.isArray(next)?next:null;$('recovery-feedback').textContent='';}else if(Array.isArray(next)&&(!recovery||next[0]>=recovery[0])){recovery=next;}render();}
  function combatState(m){if(round!==m.round||!Array.isArray(m.combat?.recovery)||recovery&&m.combat.recovery[0]<recovery[0])return;recovery=m.combat.recovery;renderFight();}
  function tick(now=clock(),sent=false){let changed=false;if(pending&&now-pending.at>8000){pending=null;changed=true;feedback('No confirmation. Review stock before retrying.');}if(closed!==!!sent){closed=!!sent;changed=true;}if(changed)render();}
  function notice(message){
    const bundle=pending?.op==='market_bundle'&&message.startsWith('Market:');
    if(!bundle&&!message.startsWith('Supplies:'))return;
    pending=null;feedback(message.slice(message.indexOf(':')+1).trim());render();
  }
  function reset(){stock=null;inventory=null;pending=null;round=null;recovery=null;limit=RECOVERY_LIMIT;closed=false;stamp='';fightStamp='';feedback('');render();}
  $('bait-select').onchange=()=>{const id=Number($('bait-select').value);if(!choose(id))$('bait-select').value=String(stock?.bait??0);};
  for(const d of ITEMS.filter(x=>x.kind!=='bait'))$('recover-'+d.id).onclick=()=>recover(d.id);
  return {current:()=>stock,busy:()=>!!pending,
    pack:()=>round===null&&request('pack_shrimp',{}),
    bundle:window=>round===null&&request('market_bundle',{window}),
    receive,receiveInventory,begin,combatState,tick,notice,reset,choose,buy,recover,selectedSpiritRegion:()=>supplyById(stock?.bait)?.spirit_region??0};
}
