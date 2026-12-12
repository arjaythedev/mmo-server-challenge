// On-demand voyage board. The server owns all progress, windows and rewards.
import rules from './voyages.json' with {type:'json'};
import {HABITATS,speciesById} from './fish-visuals.js';
export const VOYAGE_RULES=rules;
const uint=(n,max=0xffffffff)=>Number.isInteger(n)&&n>=0&&n<=max;
export function voyageWindows(tick){return [Math.floor(tick/rules.day_ticks),Math.floor(tick/rules.week_ticks)];}
export function voyageGoals(tick){
 const [day,week]=voyageWindows(tick),b=rules.bounties[week%rules.bounties.length];
 return [
  {...rules.daily[0],window:day,description:'Personally land six qualifying fish in any habitat.'},
  {...rules.daily[1],window:day,description:'Personally land three fish with no missed checks in '+HABITATS[day%HABITATS.length]+'.'},
  {...rules.weekly,window:week,description:'Personally land twelve different exact species this game-week.'},
  {...b,name:'Legendary bounty · '+speciesById(b.species).name,window:week,description:'Land the featured boss or giant as owner, or survive an owner victory as an invited helper with at least 5% contribution.'}
 ];
}
export function validVoyageBoard(m){
 if(!m||m.type!=='voyage_board'||!uint(m.request)||!uint(m.tick)||typeof m.licensed!=='boolean'||!Array.isArray(m.rows)||m.rows.length!==4)return false;
 const goals=voyageGoals(m.tick);
 return m.rows.every((r,i)=>Array.isArray(r)&&r.length===2&&uint(r[0],goals[i].goal)&&typeof r[1]==='boolean'&&(!r[1]||r[0]===goals[i].goal));
}
const countdown=ticks=>{const seconds=Math.max(0,Math.ceil(ticks/20)),h=Math.floor(seconds/3600),m=Math.floor(seconds/60)%60,s=seconds%60;return (h?h+'h ':'')+m+'m '+String(s).padStart(2,'0')+'s';};
export function createVoyageUI($,send,canClaim,clock=()=>performance.now()){
 let active=false,request=0,pending=null,board=null,stamp='',tick=0,feedback='';
 function render(){
  if(!active)return;
  const current=Math.max(tick,board?.tick??0),goals=voyageGoals(current);
  const key=JSON.stringify([board,!!pending,!!canClaim(),Math.floor(current/20),feedback]);
  if(key===stamp)return;stamp=key;
  const [d,w]=voyageWindows(current);
  $('voyage-day').textContent='Day '+(d+1)+' · resets in '+countdown((d+1)*rules.day_ticks-current);
  $('voyage-week').textContent='Week '+(w+1)+' · resets in '+countdown((w+1)*rules.week_ticks-current);
  for(let i=0;i<4;i++){
   const g=goals[i],r=board?.rows[i],count=r?.[0]??0,claimed=r?.[1]??false,ready=!!r&&count===g.goal&&!claimed;
   $('voyage-name-'+i).textContent=g.name;
   $('voyage-desc-'+i).textContent=g.description;
   $('voyage-progress-'+i).textContent=board?count+' / '+g.goal+(claimed?' · Claimed':ready?' · Ready':''):'— / '+g.goal;
   $('voyage-reward-'+i).textContent=g.coins.toLocaleString()+' coins + '+g.materials+' materials';
   const meter=$('voyage-meter-'+i);meter.max=g.goal;meter.value=count;
   const button=$('voyage-claim-'+i);button.disabled=!!pending||!board?.licensed||!canClaim()||!ready;button.textContent=claimed?'Claimed':'Claim reward';
  }
  $('voyage-feedback').textContent=feedback;
  $('voyage-refresh').disabled=!!pending;
 }
 function ask(slot=null){
  if(!active||pending)return false;
  if(slot!==null&&(!uint(slot,3)||!board?.licensed||!canClaim()||board.rows[slot][1]||board.rows[slot][0]!==voyageGoals(board.tick)[slot].goal))return false;
  request=(request+1)>>>0;pending={request,at:clock()};feedback=slot===null?'Reading voyage board…':'Claiming reward…';
  if(slot===null){board=null;send('voyage_board',{request});}
  else send('voyage_claim',{slot,window:voyageGoals(board.tick)[slot].window,request});
  render();return true;
 }
 function receive(m){
  if(!active||!pending||!validVoyageBoard(m)||m.request!==pending.request)return false;
  pending=null;board=m;tick=Math.max(tick,m.tick);feedback='Voyage board synchronized.';render();return true;
 }
 function notice(msg){
  if(!active||!msg.startsWith('Voyage:'))return;
  if(pending){pending=null;board=null;}
  feedback=msg.slice(7).trim();render();
 }
 function update(serverTick,now=clock()){
  if(!active)return;
  tick=serverTick;
  if(pending&&now-pending.at>=8000){pending=null;board=null;feedback='No confirmation. Refresh before retrying.';}
  if(board&&!pending&&voyageWindows(Math.max(tick,board.tick)).some((n,i)=>n!==voyageWindows(board.tick)[i]))ask();
  render();
 }
 function close(){active=false;pending=null;board=null;stamp='';}
 for(let i=0;i<4;i++)$('voyage-claim-'+i).onclick=()=>ask(i);
 $('voyage-refresh').onclick=()=>ask();
 return {open(serverTick){close();active=true;tick=serverTick;ask();},close,reset(){close();tick=0;feedback='';},refresh:()=>ask(),claim:ask,receive,notice,tick:update};
}
