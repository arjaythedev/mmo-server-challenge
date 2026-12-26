import {progressionReady} from './progression-gate.js';
// Local workshops share the market's canonical inventory and revisions.
import rules from './specialists.json' with {type:'json'};
import {upgradeCost,canUpgrade} from './balance.js';
import {COMPONENTS,kitView,componentState,refinementState} from './tackle-ui.js';
import {SKIFF_ITEMS,validSkiff,skiffState} from './skiff-ui.js';
import {supplyById,validStock,STOCK_MAX} from './supplies-ui.js';
export const SPECIALISTS=rules.sites,PRODUCTION_RECIPES=rules.recipes;
export const specialistPosition=d=>({x:(d.cell[0]+.5)*25,y:(d.cell[1]+.5)*25});
export const laborPrice=coins=>Math.ceil(coins*rules.labor_percent/100);
export function specialistNear(x,y,layer){
 let best=null,dist=rules.radius**2;
 for(const d of SPECIALISTS){if(layer!==d.layer)continue;const p=specialistPosition(d),r=(p.x-x)**2+(p.y-y)**2;if(r<=dist){dist=r;best=d;}}
 return best;
}
export function commissionRevision(m){return ((m?.blank??0)|((m?.line??0)<<8))>>>0;}
const units=(n,noun)=>n.toLocaleString('en-US')+' '+noun+(n===1?'':'s');
const costText=(coins,materials=0,parts=0)=>[coins&&units(coins,'coin'),materials&&units(materials,'material'),parts&&units(parts,'regional part')].filter(Boolean).join(' + ')||'Free';
export function specialistOffers(d,m,stock,skiff,tick){
 if(!d)return [];
 const rev=commissionRevision(m),license=!!progressionReady(m),k=kitView(m),out=[];
 const add=(service,target,revision,title,detail,reason,ready)=>out.push({service,target,revision,title,detail,reason,ready:!!ready});
 if(d.kind==='rod'){
  for(const [i,part] of ['blank','line'].entries()){
   const c=upgradeCost(m?.[part]),name=part==='blank'?'Rod blank':'Fishing line';
   const reason=!m?'Synchronizing equipment':!c?'Fully upgraded':m.finish?'Collect the active commission first':!canUpgrade(m,part)?'Insufficient supplies':'Ready to commission';
   add('commission',i+1,rev,name+' · Level '+((m?.[part]??0)+1),c?'Upgrade · '+costText(c.coins,c.materials)+' · Ready in 5s':'Maximum level',reason,!!c&&!!m&&canUpgrade(m,part));
  }
  if(m?.finish){const seconds=Math.ceil(Math.max(0,m.finish-tick)/20);add('collect',0,rev,'Collect finished work',seconds?'Ready in '+seconds+'s':'Commission complete',seconds?'Still working':'Ready to collect',seconds===0);}
 }else if(d.kind==='bait'||d.kind==='medicine'){
  for(const r of PRODUCTION_RECIPES.filter(r=>r.kind===d.kind)){
   const item=supplyById(r.item),reason=!license?'Finish your first catch for the village head':k.rank<r.rank?'Cultivation rank '+(r.rank+1)+' required':!validStock(stock)?'Synchronizing supply stock':stock.stock[r.item-1]+r.quantity>STOCK_MAX?'Supply stack is full':m.cash<r.coins||m.material<r.materials?'Insufficient coins or materials':'Ready to prepare';
   add('produce',r.id,stock?.revision??0,item.name+' ×'+r.quantity,costText(r.coins,r.materials)+' · market price '+(item.coins*r.quantity)+' coins',reason,reason==='Ready to prepare');
  }
 }else if(d.kind==='forge'){
  for(const c of COMPONENTS.filter(c=>c.region===d.region&&!c.mythic)){
   const local={...c,coins:laborPrice(c.coins),refinements:c.refinements.map(r=>({...r,coins:laborPrice(r.coins)}))};
   const s=componentState(m,local,d.region),f=refinementState(m,local,d.region);
   if(!s.owned){
    const reason=!s.gear?'Cultivation or base gear locked':!s.blueprint?'Discover regional blueprint first':!s.boss?'Defeat regional guardian first':!s.affordable?'Insufficient supplies':'Ready to forge';
    add('forge',c.id,k.revision,c.name,costText(local.coins,c.materials,c.parts)+' · standard '+c.coins+' coins · '+c.description,reason,s.canForge);
   }else if(f.next){
    const reason=!f.gear?'Cultivation or base gear locked':!f.boss?'Defeat regional guardian first':!f.affordable?'Insufficient supplies or cores':'Ready to refine';
    add('refine',c.id,k.revision,c.name+' +'+(f.level+1),costText(f.next.coins,f.next.materials,f.next.parts)+(f.next.cores?' + '+f.next.cores+' guardian core':'')+' · '+f.next.description,reason,f.canRefine);
   }else add('refine',c.id,k.revision,c.name+' +3','Masterwork complete','Maximum refinement',false);
  }
 }else if(d.kind==='shipyard'){
  for(const c of SKIFF_ITEMS){
   const local={...c,coins:laborPrice(c.coins)},s=skiffState(m,skiff,local),reason=!validSkiff(skiff)?'Synchronizing skiff':!s.access?'Finish the first catch and clear any ferry ticket':s.equipped?'Installed':s.owned?'Ready to install':!s.rank?'Cultivation rank '+(c.min_rank+1)+' required':!s.affordable?'Insufficient supplies':'Ready to purchase';
   add(s.owned?'install_skiff':'buy_skiff',c.id,skiff?.[3]??0,c.name,s.owned?c.description:costText(local.coins,c.materials)+' · standard '+c.coins+' coins · '+c.description,reason,s.owned?s.canEquip:s.canBuy);
  }
  if(validSkiff(skiff)){for(const slot of [0,1])if(skiff[slot+1])add('install_skiff',slot===0?0:8,skiff[3],slot===0?'Remove utility':'Restore natural timber','Free to change',license&&m.ferry_ticket==null?'Ready to install':'Finish ferry travel first',license&&m.ferry_ticket==null);}
 }
 return out;
}
const U32=0xffffffff,integer=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
export function validSpecialistResult(m){return !!m&&integer(m.site,SPECIALISTS.length-1)&&integer(m.request,U32)&&typeof m.ok==='boolean'&&typeof m.message==='string'&&m.message.length<=200;}
const labels={commission:'Commission upgrade',collect:'Collect',forge:'Forge component',refine:'Refine component',produce:'Prepare batch',buy_skiff:'Purchase',install_skiff:'Install'};
export function createSpecialistUI($,send,clock=()=>performance.now()){
 let reply='',active=null,inventory=null,stock=null,skiff=null,pending=null,request=0,tick=0,stamp='',lastSecond=-1;
 function render(){
  if(!active)return;
  const offers=specialistOffers(active,inventory,stock,skiff,tick),key=JSON.stringify([active.id,offers,inventory?.cash,inventory?.material,!!pending]);
  if(key===stamp)return;stamp=key;
  $('specialist-title').textContent=active.name;$('specialist-host').textContent=active.host+' · '+active.role;$('specialist-description').textContent=reply||active.description;
  $('specialist-resources').textContent=inventory?units(inventory.cash??0,'coin')+' · '+units(inventory.material??0,'material')+' · '+active.tip:'Checking your supplies…';
  $('specialist-offers').replaceChildren(...offers.map(o=>{
   const card=document.createElement('article'),title=document.createElement('strong'),detail=document.createElement('p'),reason=document.createElement('small'),button=document.createElement('button');
   card.className='fitting-card specialist-card';card.dataset.ready=String(o.ready);
   title.textContent=o.title;detail.textContent=o.detail;reason.textContent=o.reason;
   button.type='button';button.textContent=labels[o.service];button.disabled=!!pending||!o.ready;
   button.onclick=()=>submit(o.service,o.target);
   card.append(title,detail,reason,button);return card;
  }));
 }
 function submit(service,target){
  if(!active||pending)return false;
  const o=specialistOffers(active,inventory,stock,skiff,tick).find(o=>o.service===service&&o.target===target);
  if(!o?.ready)return false;
  request=(request+1)>>>0;pending={request,at:clock(),service};$('specialist-feedback').textContent='Checking the order…';render();
  send('specialist_work',{site:active.id,service,target,revision:o.revision,request});return true;
 }
 function receive(m){
  if(!active||!pending||!validSpecialistResult(m)||m.site!==active.id||m.request!==pending.request)return false;
  reply=m.ok?active.reply[pending.service]:'';
  pending=null;$('specialist-feedback').textContent=m.message;render();return true;
 }
 function close(){reply='';active=null;pending=null;stamp='';lastSecond=-1;}
 function open(d,m,t){close();if(!d)return;active=d;inventory=m;tick=t;$('specialist-feedback').textContent='';render();}
 function update(t){
  if(!active)return;tick=t;
  if(pending&&clock()-pending.at>8000){pending=null;$('specialist-feedback').textContent='No confirmation. Review your inventory before retrying.';render();}
  if(active.kind==='rod'&&inventory?.finish){const s=Math.ceil(Math.max(0,inventory.finish-tick)/20);if(s!==lastSecond){lastSecond=s;render();}}
 }
 return {open,close,submit,receive,tick:update,current:()=>active,
  inventory(m){inventory=m;render();},
  supplies(s){if(!validStock(s)||stock&&s.revision<stock.revision)return false;stock=s;render();return true;},
  skiff(s){if(!validSkiff(s)||skiff&&s[3]<skiff[3])return false;skiff=s;render();return true;},
  reset(){close();inventory=null;stock=null;skiff=null;}
 };
}
