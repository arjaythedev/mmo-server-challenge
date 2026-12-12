import {progressionReady} from './progression-gate.js';
// Festival windows use the same server-tick clock as the world.
import rules from './festivals.json' with {type:'json'};
import {supplyById,validStock,STOCK_MAX} from './supplies-ui.js';
export const FESTIVALS=rules.chapters;
const U32=0xffffffff,integer=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
export function festivalSchedule(region,tick){
 const c=FESTIVALS[region];if(!c||!integer(tick,U32))return null;
 const t=tick+c.offset_ticks,window=Math.floor(t/rules.cycle_ticks),elapsed=t%rules.cycle_ticks,active=elapsed<rules.active_ticks;
 return {window,active,event:c.events[window%2],seconds:Math.ceil(((active?rules.active_ticks:rules.cycle_ticks)-elapsed)/20)};
}
export function validFestivalBoard(b){
 if(!b||!integer(b.region,4)||!integer(b.request,U32)||!integer(b.window,festivalSchedule(b.region,U32).window)||typeof b.active!=='boolean'||!integer(b.standing,99))return false;
 const r=b.row,d=FESTIVALS[b.region].events[b.window%2];
 return Array.isArray(r)&&r.length===4&&integer(r[0],3)&&integer(r[1],d.goal)&&integer(r[2],1)&&integer(r[3],65535)&&
 (r[0]===0?r[1]===0:r[0]===1?r[1]<d.goal:r[1]===d.goal);
}
export function activityState(b,m){
 if(!b)return {ready:false,reason:'Reading festival records…'};
 const s=b.row[0];
 const reason=!progressionReady(m)?'Earn the first-catch tutorial':s===3?'Festival reward claimed':s===2?'Ready to claim':!b.active?'Claim period only; unfinished objectives have ended':s===1?'Complete the fishing activity':'Ready to enroll';
 return {ready:reason==='Ready to claim'||reason==='Ready to enroll',claim:s===2,reason};
}
export function festivalDealState(b,m,stock){
 if(!b)return {ready:false,reason:'Reading festival records…'};
 const d=FESTIVALS[b.region].events[b.window%2].deal;
 const reason=!b.active?'Traveling merchant has departed':!progressionReady(m)?'Earn the first-catch tutorial':b.standing<rules.deal_standing?'Earn 3 local standing':b.row[2]?'Pack already purchased':(m.kit?.[3]??0)<d.rank?'Requires cultivation rank '+(d.rank+1):(m.cash??0)<d.coins?'Not enough coins':!validStock(stock)?'Synchronizing supplies':stock.stock[d.item-1]+d.quantity>STOCK_MAX?'Supply stack is full':'Ready to purchase';
 return {ready:reason==='Ready to purchase',reason};
}
function movedPast(b,s){return b&&(s.window>b.window||s.window===b.window&&b.active&&!s.active);}
export function createFestivalUI($,send,clock=()=>performance.now()){
 let region=null,tick=0,board=null,inventory=null,stock=null,request=0,pending=null,stamp='',lastAsked=null;
 function render(){
  if(region===null)return;
  const s=festivalSchedule(region,tick),b=board&&!movedPast(board,s)?board:null,d=FESTIVALS[region].events[(b?.window??s.window)%2],a=activityState(b,inventory),deal=festivalDealState(b,inventory,stock);
  const key=JSON.stringify([d.name,b,a,deal,!!pending]);
  if(key===stamp)return;stamp=key;
  $('festival-name').textContent=d.name;$('festival-description').textContent=d.description;
  $('festival-status').textContent=(b?.active??s.active)?'Activities open':'Claim period';
  $('festival-objective').textContent=d.kind==='haul'?'Personally win '+d.goal.toLocaleString()+' lb total qualifying local catch weight. Minimum '+d.min_weight+' lb per fish.':'Personally win '+d.goal+' qualifying local catches of at least '+d.min_weight+' lb each without a failed check.';
  const progress=b?.row[1]??0,unit=d.kind==='haul'?' lb':' catches';
  $('festival-progress').textContent=progress.toLocaleString()+' / '+d.goal.toLocaleString()+unit+' · '+(b?.row[3]??0)+' lifetime rewards';
  $('festival-reward').textContent=d.coins+' coins + '+d.materials+' materials · '+a.reason;
  $('festival-activity').textContent=a.claim?'Claim festival reward':b?.row[0]===3?'Reward claimed':b?.row[0]===1?'Activity in progress':'Join festival activity';
  $('festival-activity').disabled=!!pending||!a.ready;
  const item=supplyById(d.deal.item);
  $('festival-deal').textContent=item.name+' ×'+d.deal.quantity+' · '+d.deal.coins+' coins (normally '+item.coins*d.deal.quantity+')';
  $('festival-deal-status').textContent=deal.reason;
  $('festival-buy').disabled=!!pending||!deal.ready;
  $('festival-refresh').disabled=!!pending;
 }
 function ask(op,args={}){
  if(region===null||pending)return false;
  request=(request+1)>>>0;pending={request,at:clock()};
  const s=festivalSchedule(region,tick);lastAsked=[s.window,s.active];
  $('festival-feedback').textContent='Requesting festival records…';render();send(op,{region,request,...args});return true;
 }
 function refresh(){return ask('festival_board');}
 function activity(){
  if(region===null||!board||movedPast(board,festivalSchedule(region,tick)))return false;
  const s=activityState(board,inventory);return s.ready&&ask('festival_activity',{window:board.window,claim:s.claim});
 }
 function buy(){
  if(region===null||!board||movedPast(board,festivalSchedule(region,tick)))return false;
  return festivalDealState(board,inventory,stock).ready&&ask('festival_deal',{window:board.window,revision:stock.revision});
 }
 function receive(m){
  if(region===null||!pending||!validFestivalBoard(m)||m.region!==region||m.request!==pending.request)return false;
  board=m;pending=null;$('festival-feedback').textContent='Festival records updated.';render();return true;
 }
 function notice(msg){
  if(region!==null&&msg.startsWith('Festival:'))$('festival-feedback').textContent=msg.slice(9).trim();
 }
 function update(t){
  if(region===null)return;tick=t;
  const s=festivalSchedule(region,tick),seconds=s.seconds,label=(s.active?'Fishing closes in ':'Next festival in ')+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  if($('festival-clock').textContent!==label)$('festival-clock').textContent=label;
  if(pending&&clock()-pending.at>=8000){pending=null;board=null;$('festival-feedback').textContent='No confirmation. Refresh before retrying.';render();}
  // Refresh only when the displayed board has genuinely expired, once per
  // phase. Do not flood requests if a response is delayed or unavailable.
  if(!pending&&movedPast(board,s)&&(!lastAsked||lastAsked[0]!==s.window||lastAsked[1]!==s.active)){refresh();}
 }
 function close(){region=null;board=null;pending=null;lastAsked=null;stamp='';}
 function open(r,m,t){close();if(!FESTIVALS[r])return;region=r;inventory=m;tick=t;refresh();update(t);}
 $('festival-refresh').onclick=refresh;$('festival-activity').onclick=activity;$('festival-buy').onclick=buy;
 return {open,close,refresh,activity,buy,receive,notice,tick:update,
  inventory(m){inventory=m;render();},
  supplies(s){if(!validStock(s)||stock&&s.revision<stock.revision)return false;stock=s;render();return true;},
  reset(){close();inventory=null;stock=null;}
 };
}
