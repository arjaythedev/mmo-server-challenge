import {progressionReady} from './progression-gate.js';
// Market procurement uses authoritative board snapshots and the existing
// revision-bound creel selector. No periodic server broadcasts.
import data from './village-services.json' with {type:'json'};
import starter from './starter-economy.json' with {type:'json'};
import {speciesById} from './fish-visuals.js';
export const VILLAGES=data.villages,WINDOW_TICKS=data.window_ticks;
const U32=0xffffffff,integer=(v,max)=>Number.isInteger(v)&&v>=0&&v<=max;
export const villageWindow=tick=>Math.floor(tick/WINDOW_TICKS);
export const requestedFish=(region,offer,window)=>offer.species[(window%2+region+offer.tier)%2];
export const standingTitle=points=>data.tiers.reduce((name,t)=>points>=t.required?t.name:name,data.tiers[0].name);
export function validBoard(m){
 return !!m&&integer(m.region,VILLAGES.length-1)&&integer(m.request,U32)&&integer(m.window,Math.floor(U32/WINDOW_TICKS))&&Array.isArray(m.standing)&&m.standing.length===VILLAGES.length&&m.standing.every(n=>integer(n,data.standing_cap))&&integer(m.claimed,7);
}
export function offerState(board,offer,fish,licensed){
 if(!board)return {ready:false,reason:'Reading village orders…'};
 const id=requestedFish(board.region,offer,board.window),points=board.standing[board.region],claimed=Boolean(board.claimed&(1<<offer.tier));
 const reason=claimed?'Filled for this window':!licensed?'Complete the first-fish quest':points<offer.required?'Requires '+offer.required+' local standing':!fish?'Select the requested catch above':fish[2]!==id?'Select '+speciesById(id).name:'Ready to deliver';
 return {ready:!claimed&&licensed&&points>=offer.required&&fish?.[2]===id,reason,id,claimed};
}
export function createVillageUI($,send,deliver,clock=()=>performance.now()){
 let region=0,localVillage=null,active=false,board=null,request=0,pendingRead=null,pendingDelivery=null,fish=null,tradePending=false,inventory=null,tick=0,lastWindow=-1,stamp='';
 function render(){
  if(!active)return;
  const v=VILLAGES[region],local=region===0?starter.villages[localVillage]:null,points=board?.standing[region],key=JSON.stringify([region,localVillage,board,!!progressionReady(inventory),fish,tradePending,!!pendingRead,!!pendingDelivery]);
  if(key===stamp)return;stamp=key;
  $('market-identity').textContent=(local??v).merchant+' · '+(local??v).role;
  $('market-heading').textContent=(local??v).market;
  $('market-description').textContent=local?.description??v.specialty;
  $('village-standing').textContent=points===undefined?'Reading local standing…':standingTitle(points)+' · '+points+' / '+data.standing_cap+' standing';
  $('village-standing-bar').style.transform='scaleX('+((points??0)/data.standing_cap)+')';
  $('village-region-stats').textContent=board?VILLAGES.map(w=>w.name+' '+board.standing[w.region]).join(' · '):'';
  $('village-orders').replaceChildren(...v.offers.map(offer=>{
   const state=offerState(board,offer,fish,!!progressionReady(inventory)),card=document.createElement('article'),title=document.createElement('strong'),detail=document.createElement('p'),reward=document.createElement('small'),button=document.createElement('button');
   card.className='fitting-card village-order';card.dataset.state=state.claimed?'claimed':state.ready?'ready':'locked';
   title.textContent=offer.name+' · '+offer.client;
   detail.textContent=(state.id?speciesById(state.id).name:'Current fish loading')+' ×1 · '+state.reason;
   reward.textContent='Normal sale value + '+offer.bonus+' coins'+(offer.materials?' + '+offer.materials+' materials':'')+' · +'+offer.standing+' standing';
   button.type='button';button.textContent=state.claimed?'Delivered':'Deliver selected fish';button.disabled=!state.ready||tradePending||!!pendingRead||!!pendingDelivery;
   button.onclick=()=>submit(offer.id);
   card.append(title,detail,reward,button);return card;
  }));
  $('village-refresh').disabled=!!pendingRead||!!pendingDelivery;
 }
 function load(){
  if(!active||pendingDelivery)return false;
  lastWindow=villageWindow(tick);request=(request+1)>>>0;pendingRead={request,at:clock()};board=null;render();
  send('village_board',{region,request});return true;
 }
 function submit(id){
  if(!active||pendingRead||pendingDelivery||tradePending||!board)return false;
  const offer=VILLAGES[region].offers.find(o=>o.id===id);
  if(!offer||!offerState(board,offer,fish,!!progressionReady(inventory)).ready)return false;
  pendingDelivery={at:clock()};$('village-feedback').textContent='Delivering selected fish…';render();
  if(!deliver(id,board.window)){pendingDelivery=null;render();return false;}
  return true;
 }
 function receive(m){
  if(!active||!pendingRead||!validBoard(m)||m.region!==region||m.request!==pendingRead.request)return false;
  pendingRead=null;board=m;lastWindow=Math.max(lastWindow,m.window);render();return true;
 }
 function notice(message){
  if(!active||!message.startsWith('Village:'))return;
  $('village-feedback').textContent=message.slice(8).trim();
  if(pendingDelivery){pendingDelivery=null;load();}
  else if(pendingRead){pendingRead=null;board=null;render();}
 }
 function update(nowTick){
  if(!active)return;tick=nowTick;
  const w=villageWindow(tick),seconds=Math.ceil((WINDOW_TICKS-tick%WINDOW_TICKS)/20);
  const label='Requests rotate in '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  if($('village-clock').textContent!==label)$('village-clock').textContent=label;
  if(pendingRead&&clock()-pendingRead.at>8000){pendingRead=null;board=null;$('village-feedback').textContent='No board confirmation. Refresh the board.';render();}
  if(pendingDelivery&&clock()-pendingDelivery.at>8000){pendingDelivery=null;$('village-feedback').textContent='No delivery confirmation. Review the board and creel.';load();}
  if(w>lastWindow&&!pendingDelivery&&!pendingRead)load();
 }
 function close(){active=false;board=null;pendingRead=null;pendingDelivery=null;fish=null;tradePending=false;stamp='';}
 function open(r,m,t,local=null){close();if(!VILLAGES[r])return;active=true;region=r;localVillage=local;inventory=m;tick=t;lastWindow=-1;$('village-feedback').textContent='';load();update(t);}
 $('village-refresh').onclick=()=>{if(!pendingRead&&!pendingDelivery)load();};
 return {open,close,reset:close,receive,notice,tick:update,submit,
  inventory(m){inventory=m;render();},selection(f,p){fish=f;tradePending=p;render();}
 };
}
