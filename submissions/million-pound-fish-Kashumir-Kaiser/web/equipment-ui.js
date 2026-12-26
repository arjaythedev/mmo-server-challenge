import {progressionReady} from './progression-gate.js';
// Workshop views mirror server eligibility. Only inventory snapshots confirm
// a purchase or an equip action, never local UI state.
import data from './fittings.json' with {type:'json'};
import {speciesById} from './fish-visuals.js';
export const FITTINGS=data;
export const fittingById=id=>FITTINGS[id-1]?.id===id?FITTINGS[id-1]:null;
export function fittingState(inventory,def,region){
  const bit=1<<(def.id-1),owned=Boolean((inventory?.fittings??0)&bit),blueprint=Boolean((inventory?.blueprints??0)&bit);
  const equipped=inventory?.fitting===def.id;
  const affordable=Boolean(progressionReady(inventory)&&inventory.cash>=def.coins&&inventory.material>=def.materials&&(inventory.regional_parts?.[def.region-1]??0)>=def.parts&&inventory.blank>=def.min_blank&&inventory.line>=def.min_line);
  return {owned,blueprint,equipped,affordable,canForge:!owned&&blueprint&&affordable&&region===def.region,canEquip:owned&&!equipped};
}
export function createEquipmentUI($,send){
  let pending=null,stamp=null;
  function render(m,region,now=performance.now()){
    if(pending){
      const d=fittingById(pending.id);
      const confirmed=pending.op==='forge'?Boolean(d&&(m?.fittings??0)&(1<<(d.id-1))):m?.fitting===pending.id;
      if(confirmed){pending=null;$('fitting-feedback').textContent='Workshop transaction confirmed.';}
      else if(now-pending.at>8000){pending=null;$('fitting-feedback').textContent='No confirmation. Check your inventory before trying again.';}
    }
    const key=JSON.stringify([m?.cash,m?.material,m?.regional_parts,m?.blueprints,m?.fittings,m?.fitting,m?.blank,m?.line,progressionReady(m),region,pending?.op,pending?.id]);
    if(key===stamp)return;stamp=key;
    const active=fittingById(m?.fitting),market=$('fitting-list');
    $('equipped-fitting').textContent=active?.name??'None equipped';
    $('fitting-remove').disabled=!active||!!pending;
    function submit(op,id){if(pending)return;pending={op,id,at:performance.now()};$('fitting-feedback').textContent='Requesting workshop transaction…';send(op,{fitting:id});render(m,region);}
    $('fitting-remove').onclick=()=>submit('equip_fitting',0);
    market.replaceChildren(...FITTINGS.map(d=>{
      const s=fittingState(m,d,region),row=document.createElement('article'),header=document.createElement('strong'),desc=document.createElement('p'),req=document.createElement('small'),btn=document.createElement('button');
      row.className='fitting-card';row.dataset.state=s.equipped?'equipped':s.owned?'owned':s.blueprint?'blueprint':'locked';
      header.textContent=d.name;desc.textContent=d.description;
      const source=speciesById(d.blueprint_species);
      const gear=[d.min_blank?'Blank '+(d.min_blank+1):'',d.min_line?'Line '+(d.min_line+1):''].filter(Boolean).join(' + ');
      req.textContent=s.owned?(s.equipped?'Equipped · one fitting slot':'Owned · equip at any workshop'):!s.blueprint?'Blueprint · Land '+source.name:d.coins+' coins + '+d.materials+' materials + '+d.parts+' '+d.part_name+' · '+gear+(region===d.region?'':' · Forge at '+['','Dragonhook','Yin-Yang','Jade Current','Stormfang'][d.region]);
      btn.type='button';btn.textContent=s.equipped?'Equipped':s.owned?'Equip fitting':!s.blueprint?'Blueprint locked':'Forge fitting';
      btn.disabled=!!pending||!(s.canForge||s.canEquip);
      btn.onclick=()=>submit(s.owned?'equip_fitting':'forge',d.id);
      row.append(header,desc,req,btn);return row;
    }));
  }
  function notice(text){if(!text.startsWith('Workshop:'))return;pending=null;stamp=null;$('fitting-feedback').textContent=text.slice(9).trim();}
  function reset(){pending=null;stamp=null;$('fitting-feedback').textContent='';}
  return {render,notice,reset};
}
