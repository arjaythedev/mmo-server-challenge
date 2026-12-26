import {progressionReady} from './progression-gate.js';
// Local starter orders supplement (not replace) shared regional standing.
import data from './starter-economy.json' with {type:'json'};
import {speciesById} from './fish-visuals.js';
import {supplyById,validStock,STOCK_MAX} from './supplies-ui.js';
export const STARTER_ECONOMIES=data.villages;
const U32=0xffffffff,integer=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
export const starterWindow=tick=>Math.floor(tick/data.window_ticks);
export const starterOrder=(v,w)=>v.orders[(w%2+v.id)%2];
export function validStarterBoard(b){
 return !!b&&integer(b.village,2)&&integer(b.request,U32)&&integer(b.window,starterWindow(U32))&&Array.isArray(b.row)&&b.row.length===3&&integer(b.row[0],1)&&integer(b.row[1],1)&&integer(b.row[2],65535)&&
 (b.row[0]===1||b.row[1]===0&&b.row[2]===0)&&(b.row[1]===0||b.row[2]>0);
}
export function starterState(v,b,fish,inventory,stock,intro){
 const d=intro?v.intro:starterOrder(v,b?.window??0),item=intro?0:d.item;
 const reason=!b?'Reading local trade records…':intro&&b.row[0]?'Introduction completed':!intro&&!b.row[0]?'Complete the village introduction first':!intro&&b.row[1]?'Order filled for this window':!progressionReady(inventory)?'Complete the first catch for the village head':item&&(inventory.kit?.[3]??0)<d.rank?'Requires cultivation rank '+(d.rank+1):item&&!validStock(stock)?'Synchronizing supplies':item&&stock.stock[item-1]+d.quantity>STOCK_MAX?'Supply stack is full':!fish?'Select a catch above':fish[2]!==d.species||fish[0]<d.min_weight?'Select the requested species and weight':'Ready to deliver';
 return {ready:reason==='Ready to deliver',reason,definition:d,item};
}
export function starterReward(d){
 if(d.item)return supplyById(d.item).name+' ×'+d.quantity+' (instead of coin payment)';
 return 'Base sale value'+(d.bonus?' + '+d.bonus+' coins':'')+(d.materials?' + '+d.materials+' materials':'');
}
export function createStarterUI($,send,deliver,reloadCreel=()=>{},clock=()=>performance.now()){
 let v=null,board=null,inventory=null,fish=null,stock=null,tradePending=false,request=0,pending=null,delivery=null,tick=0,lastWindow=-1,stamp='';
 function render(){
  $('starter-economy').hidden=!v;
  if(!v)return;
  const current=starterWindow(tick),b=board&&board.window>=current?board:null;
  const intro=starterState(v,b,fish,inventory,stock,true),order=starterState(v,b,fish,inventory,stock,false);
  const d=b?order.definition:starterOrder(v,current);
  const key=JSON.stringify([v.id,b,intro.reason,order.reason,d.name,tradePending,!!pending,!!delivery]);
  if(key===stamp)return;stamp=key;
  $('starter-name').textContent=v.name+' · '+v.merchant;$('starter-description').textContent=v.description;
  $('starter-intro-title').textContent=v.intro.name;$('starter-intro-story').textContent=b?.row[0]?v.intro.complete:v.intro.story;
  $('starter-intro-objective').textContent=speciesById(v.intro.species).name+' · '+v.intro.min_weight+'+ lb';
  $('starter-intro-reward').textContent=starterReward(v.intro)+' · '+intro.reason;
  $('starter-intro-action').textContent=b?.row[0]?'Introduction complete':'Deliver introductory catch';
  $('starter-intro-action').disabled=tradePending||!!pending||!!delivery||!intro.ready;
  $('starter-order-title').textContent=d.name;
  $('starter-order-objective').textContent=d.note+' '+speciesById(d.species).name+' · '+d.min_weight+'+ lb';
  $('starter-order-reward').textContent=starterReward(d)+' · '+order.reason;
  $('starter-order-action').disabled=tradePending||!!pending||!!delivery||!order.ready;
  $('starter-order-action').textContent=b?.row[1]?'Order fulfilled':'Deliver selected catch';
  $('starter-lifetime').textContent=b?b.row[2].toLocaleString()+' orders filled':'Reading local records…';
  $('starter-refresh').disabled=!!pending||!!delivery;
 }
 function load(){
  if(!v||pending||delivery)return false;
  lastWindow=starterWindow(tick);request=(request+1)>>>0;pending={request,at:clock()};board=null;render();
  send('starter_board',{village:v.id,request});return true;
 }
 function submit(introduction){
  if(!v||!board||board.window<starterWindow(tick)||pending||delivery||tradePending)return false;
  const state=starterState(v,board,fish,inventory,stock,introduction);
  if(!state.ready)return false;
  delivery={at:clock()};$('starter-feedback').textContent='Awaiting local delivery confirmation…';render();
  const args={village:v.id,window:board.window,introduction,...(state.item?{supply_revision:stock.revision}:{})};
  if(!deliver(args)){delivery=null;render();return false;}return true;
 }
 function receive(m){
  if(!v||!pending||m?.village!==v.id||m.request!==pending.request||!validStarterBoard(m))return false;
  pending=null;board=m;lastWindow=Math.max(lastWindow,m.window);render();return true;
 }
 function notice(msg){
  if(!v||!msg.startsWith('Starter market:'))return;
  $('starter-feedback').textContent=msg.slice(15).trim();
  if(delivery){delivery=null;load();}
 }
 function update(t){
  if(!v)return;tick=t;
  const seconds=Math.ceil((data.window_ticks-t%data.window_ticks)/20);
  const label='Orders rotate in '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  if($('starter-clock').textContent!==label)$('starter-clock').textContent=label;
  if(pending&&clock()-pending.at>=8000){pending=null;board=null;$('starter-feedback').textContent='No confirmation. Refresh local records.';render();}
  if(delivery&&clock()-delivery.at>=8000){delivery=null;reloadCreel();$('starter-feedback').textContent='No confirmation. Review local records and creel.';load();}
  if(starterWindow(t)>lastWindow&&!pending&&!delivery)load();
 }
 function close(){v=null;board=null;fish=null;tradePending=false;pending=null;delivery=null;stamp='';render();}
 function open(id,m,t){close();v=STARTER_ECONOMIES[id]??null;inventory=m;tick=t;if(v){lastWindow=-1;$('starter-feedback').textContent='';load();update(t);}else render();}
 $('starter-intro-action').onclick=()=>submit(true);$('starter-order-action').onclick=()=>submit(false);$('starter-refresh').onclick=load;
 return {open,close,submit,receive,notice,tick:update,selection(f,p){fish=f;tradePending=p;render();},
  inventory(m){inventory=m;render();},supplies(s){if(!validStock(s)||stock&&s.revision<stock.revision)return false;stock=s;render();return true;},
  reset(){close();inventory=null;stock=null;}
 };
}
