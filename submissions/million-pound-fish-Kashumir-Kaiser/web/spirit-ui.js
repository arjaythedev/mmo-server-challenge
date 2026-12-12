import {progressionReady} from './progression-gate.js';
// Species-specific crafting uses the same supply stacks and tackle slots.
// The server validates both ingredient and target revisions before spending.
import data from './spirit-crafting.json' with {type:'json'};
import {speciesById,HABITATS} from './fish-visuals.js';
import {supplyById,validStock,STOCK_MAX} from './supplies-ui.js';
import {componentById,componentState,kitView,validRelics} from './tackle-ui.js';
export const INGREDIENTS=data.ingredients,RECIPES=data.recipes,INGREDIENT_CAP=data.cap;
export const ingredientFor=species=>INGREDIENTS.find(d=>d.species===species)??null;
export const recipeById=id=>RECIPES[id-1]?.id===id?RECIPES[id-1]:null;
export const recipeOutput=r=>r.kind==='bait'?supplyById(r.target):componentById(r.target);
export function validSpirit(s){
  return !!s&&Array.isArray(s.stock)&&s.stock.length===INGREDIENTS.length&&s.stock.every(n=>Number.isInteger(n)&&n>=0&&n<=INGREDIENT_CAP)&&Number.isInteger(s.revision)&&s.revision>=0&&s.revision<=0xffffffff;
}
export function recipeState(r,m,region,stock,supplies,relics){
  const output=recipeOutput(r),quantity=stock?.stock?.[r.ingredient-1]??0;
  const rank=kitView(m).rank,rev=r.kind==='bait'?supplies?.revision:m?.kit?.[2];
  const state=r.kind==='component'?componentState(m,{...output,coins:r.coins,materials:r.materials,parts:r.parts},region,relics):null;
  let reason='';
  if(state?.owned)reason='Component already owned';
  else if(!progressionReady(m)||rank<r.min_rank)reason='Cultivation or first-catch tutorial required';
  else if(region!==r.region)reason='Visit '+HABITATS[r.region]+' market';
  else if(!validSpirit(stock)||rev===undefined||r.kind==='bait'&&!validStock(supplies))reason='Synchronizing inventory';
  else if(quantity<r.quantity)reason='Harvest the required exact species';
  else if(m.cash<r.coins||m.material<r.materials||(m.regional_parts?.[r.region-1]??0)<r.parts)reason='Insufficient coins or generic materials';
  else if(r.kind==='bait'&&supplies.stock[r.target-1]+r.output>STOCK_MAX)reason='Bait stack is full';
  else if(state&&!state.canForge)reason=!state.gear?'Upgrade blank and line':!state.blueprint?'Discover local rare blueprint':!state.boss?'Clear local guardian':!state.sync?'Synchronizing relics':!state.schematic?'Recover Leviathan schematic':!state.masterwork?'Complete the legendary +3 masterwork':'Insufficient guardian cores or Leviathan essence';
  return {ready:!reason,reason:reason||'Ready to craft',quantity,revision:stock?.revision,targetRevision:rev};
}
export function createSpiritUI($,send,clock=()=>performance.now()){
  let stock=null,supplies=null,relics=null,inventory=null,region=0,pending=null,stamp='';
  function render(m=inventory,r=region,now=clock()){
    inventory=m;region=r;
    if(pending&&now-pending.at>8000){pending=null;$('spirit-feedback').textContent='No confirmation. Review ingredient stock before retrying.';}
    const key=JSON.stringify([stock,supplies,relics,m?.kit,m?.refine,progressionReady(m),m?.cash,m?.material,m?.regional_parts,m?.blank,m?.line,m?.blueprints,m?.boss_cleared,r,!!pending]);
    if(stamp===key)return;stamp=key;
    const summary=INGREDIENTS.filter(d=>(stock?.stock[d.id-1]??0)>0).map(d=>d.name+' ×'+stock.stock[d.id-1]).join(' · ');
    $('spirit-summary').textContent=summary||'No species ingredients yet. Harvest exact fish to obtain them.';
    $('spirit-list').replaceChildren(...RECIPES.map(recipe=>{
      const d=INGREDIENTS[recipe.ingredient-1],out=recipeOutput(recipe),state=recipeState(recipe,m,r,stock,supplies,relics);
      const card=document.createElement('article'),title=document.createElement('strong'),detail=document.createElement('p'),cost=document.createElement('small'),button=document.createElement('button');
      card.className='fitting-card spirit-card';card.dataset.kind=recipe.kind;
      title.textContent=out.name+(recipe.output>1?' ×'+recipe.output:' · Spirit forge');
      detail.textContent=recipe.kind==='bait'?out.description:'Alternative recipe for the same component. All original gear, guardian and relic gates still apply.';
      cost.textContent=recipe.quantity+' '+d.name+' ('+state.quantity+' owned) · Harvest '+speciesById(d.species).name+' · '+recipe.coins+' coins + '+recipe.materials+' materials'+(recipe.parts?' + '+recipe.parts+' local parts':'')+' · '+HABITATS[recipe.region]+' · '+state.reason;
      button.type='button';button.textContent=recipe.kind==='bait'?'Craft 3 bait':'Spirit forge';button.disabled=!!pending||!state.ready;
      button.onclick=()=>request(recipe.id);
      card.append(title,detail,cost,button);return card;
    }));
  }
  function request(id){
    if(pending)return false;
    const r=recipeById(id);if(!r)return false;
    const state=recipeState(r,inventory,region,stock,supplies,relics);if(!state.ready)return false;
    pending={at:clock()};$('spirit-feedback').textContent='Requesting spirit recipe…';render();
    send('craft_spirit',{recipe:id,revision:state.revision,target_revision:state.targetRevision});return true;
  }
  function receive(next){if(!validSpirit(next)||stock&&next.revision<stock.revision)return false;stock=next;render();return true;}
  function receiveSupplies(next){if(!validStock(next)||supplies&&next.revision<supplies.revision)return false;supplies=next;render();return true;}
  function receiveRelics(next){if(!validRelics(next)||relics&&next[2]<relics[2])return false;relics=next;render();return true;}
  function notice(message){if(!message.startsWith('Spirit:'))return;pending=null;$('spirit-feedback').textContent=message.slice(7).trim();render();}
  function reset(){stock=null;supplies=null;relics=null;inventory=null;region=0;pending=null;stamp='';$('spirit-feedback').textContent='';render();}
  return {render,receive,receiveSupplies,receiveRelics,notice,request,reset};
}
