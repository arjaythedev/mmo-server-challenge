// Legendary guest trials are independent of the established school quest rows.
import trials from './legendary-trials.json' with {type:'json'};
import species from './species.json' with {type:'json'};
import skills from './skills.json' with {type:'json'};
import {roamerBySpecies,roamerRequirement} from './roamer-ui.js';
import {ATTACKS} from './combat-ui.js';
import bosses from './bosses.json' with {type:'json'};
import progression from './progression.json' with {type:'json'};
export const TRIALS=trials;
const U32=0xffffffff;
const integer=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
export const trialFor=guest=>TRIALS.find(t=>t.guest===guest)??null;
export const validTitles=mask=>integer(mask,255);
export const CROWN=progression.crown;
export const crownView=mask=>integer(mask,31)?{claimed:!!(mask&16),ready:mask===15,count:CROWN.requirements.filter((_,i)=>mask&(1<<i)).length}:null;
export const earnedTitles=mask=>validTitles(mask)?TRIALS.flatMap(t=>[...(mask&(1<<(t.region-1))?[t.title]:[]),...(mask&(1<<(t.region+3))?[t.expedition_title]:[])]):[];
export function validTrialBoard(b){
 return !!b&&!!trialFor(b.guest)&&integer(b.request,U32)&&integer(b.state,9);
}
export function trialView(t,board){
 if(!t||!board)return {ready:false,title:'Reading the guest’s records…',status:'Synchronizing',visible:false};
 const state=board.state;
 if(state===0)return {ready:false,title:'An untold story',status:'Undiscovered',visible:false,story:t.clue};
 const fish=species.find(s=>s.id===t.secret),boss=species.find(s=>s.id===t.boss),skill=skills.find(s=>s.id===t.skill);
 if(state>=5){
  const giant=roamerBySpecies(t.giant),attack=ATTACKS[['dragon_crush','mirror','bulwark','storm_rend'][t.region-1]];
  return {visible:true,ready:state===5||state===8,claim:state===8,expedition:true,title:t.expedition_name,
   status:['Inheritance claimed · expedition available','Giant hunt','Solo mastery trial','Ready to report','Mastery claimed'][state-5],
   story:state===9?'Your second seal is recorded. The sea remembers your mastery.':t.expedition_brief,
   objective1:'Personally land '+giant.name+' after accepting. Follow its migration in the atlas. Crew assistance is allowed. '+roamerRequirement(giant)+'. '+(state>=7?'Complete.':state===6?'In progress.':'Not started.'),
   objective2:'Defeat '+boss.name+' entirely alone with zero missed checks, successfully apply '+skill.name+', and counter '+attack.name+' ('+attack.counter+', quality at least 110) in all three phases. Pace your pulls so each signature appears. '+(state>=8?'Complete.':state===7?'In progress.':'Locked until giant is landed.'),
   reward:t.expedition_title+' · '+t.expedition_coins+' coins · '+t.expedition_materials+' materials · '+t.expedition_parts+' regional parts'};
 }
 return {visible:true,ready:state===1||state===4,claim:state===4,title:t.name,status:['','Available','Hidden-ground trial','Guardian trial','Ready to report','Inheritance claimed'][state],
  story:state===5?t.complete:t.brief,
  objective1:'Land a '+fish.name+' of at least '+t.weight.toLocaleString()+' lb. '+(state>=3?'Complete.':state===2?'In progress.':'Not started.'),
  objective2:'Personally defeat '+boss.name+' with '+skill.name+' successfully applied during that encounter. '+(state>=4?'Complete.':state===3?'In progress.':'Locked until first feat.'),
  reward:t.title+' · '+t.coins+' coins · '+t.materials+' materials · '+t.parts+' regional parts'};
}
export function createLegendaryUI($,send,clock=()=>performance.now()){
 let active=null,board=null,request=0,pending=null,mask=0,ascendedMask=0,crownMask=0,crownPending=null,stamp='';
 function render(){
  $('legendary-card').hidden=!active;
  $('legendary-titles').textContent=earnedTitles(mask).join(' · ')||'None yet';
  $('ascended-titles').textContent=bosses.filter(b=>ascendedMask&(1<<(b.id-1))).map(b=>b.ascended.title).join(' · ')||'None yet';
  const crown=crownView(crownMask);
  $('crown-title').textContent=crown.claimed?CROWN.title:'Ocean Sovereign trial';
  $('crown-status').textContent=crown.claimed?'Recognized · title earned':crown.count+' / '+CROWN.requirements.length+' feats complete';
  CROWN.requirements.forEach((req,i)=>{$('crown-feat-'+i).textContent=(crownMask&(1<<i)?'✓ ':'○ ')+req;});
  $('crown-reward').textContent=CROWN.coins.toLocaleString()+' coins · '+CROWN.materials+' materials · '+CROWN.parts+' parts from each region · exclusive title';
  $('crown-claim').disabled=!crown.ready||crownPending!==null;$('crown-claim').textContent=crown.claimed?'Recognition claimed':crownPending!==null?'Claiming…':'Claim recognition';
  if(!active)return;
  const v=trialView(active,board),key=JSON.stringify([active.guest,v,!!pending]);
  if(key===stamp)return;stamp=key;
  $('legendary-name').textContent=v.title;$('legendary-status').textContent=v.status;
  $('legendary-story').textContent=v.story??'';
  $('legendary-objective-1').textContent=v.objective1??'';$('legendary-objective-2').textContent=v.objective2??'';
  $('legendary-reward').textContent=v.reward??'';
  $('legendary-action').hidden=!v.visible||!v.ready;
  $('legendary-action').disabled=!!pending||!v.ready;
  $('legendary-action').textContent=v.expedition?(v.claim?'Claim mastery seal':'Accept expedition'):(v.claim?'Claim inheritance':'Accept secret trial');
  $('legendary-refresh').disabled=!!pending;
 }
 function ask(op,args={}){
  if(!active||pending)return false;
  request=(request+1)>>>0;pending={request,at:clock()};
  $('legendary-feedback').textContent='Requesting guest records…';render();
  send(op,{guest:active.guest,request,...args});return true;
 }
 function refresh(){return ask('legendary_board');}
 function interact(){
  const v=trialView(active,board);return v.ready&&ask('legendary_trial',{state:board.state,claim:v.claim});
 }
 function receive(m){
  if(!active||!pending||!validTrialBoard(m)||m.guest!==active.guest||m.request!==pending.request)return false;
  board=m;pending=null;$('legendary-feedback').textContent='Guest records updated.';render();return true;
 }
 function titles(m,ascended=0,crown=0){
  if(!validTitles(m)||!integer(ascended,15)||!crownView(crown))return false;mask=m;ascendedMask=ascended;crownMask=crown;crownPending=null;render();return true;
 }
 function claimCrown(){if(!crownView(crownMask).ready||crownPending!==null)return false;crownPending=clock();$('crown-feedback').textContent='Requesting recognition…';render();send('crown_claim',{});return true;}
 function notice(msg){
  if(msg.startsWith('Crown:')){crownPending=null;$('crown-feedback').textContent=msg.slice(7).trim();render();return;}
  if(!active||!msg.startsWith('Legendary trial:'))return;
  $('legendary-feedback').textContent=msg.slice(16).trim();
  // Never invalidate a newer request on an unbound notice. Location rejection
  // is handled by timeout or the normal dialogue proximity closure.
 }
 function close(){active=null;board=null;pending=null;stamp='';render();}
 function open(guest){close();active=trialFor(guest);if(active)refresh();else render();}
 function tick(){
  if(crownPending!==null&&clock()-crownPending>=8000){crownPending=null;$('crown-feedback').textContent='No confirmation. Retry safely or reconnect.';render();}
  if(active&&pending&&clock()-pending.at>=8000){
   pending=null;board=null;$('legendary-feedback').textContent='No confirmation. Refresh before retrying.';render();
  }
 }
 $('legendary-action').onclick=interact;$('legendary-refresh').onclick=refresh;$('crown-claim').onclick=claimCrown;
 return {open,close,refresh,interact,receive,titles,titleMask:()=>mask,claimCrown,notice,tick,reset(){mask=0;ascendedMask=0;crownMask=0;crownPending=null;$('crown-feedback').textContent='';close();}};
}
