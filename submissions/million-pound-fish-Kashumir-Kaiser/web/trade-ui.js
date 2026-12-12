// Published trade offers are server-owned. Unpublished changes cannot be confirmed.
import {fishName,speciesById} from './fish-visuals.js';
export const MAX_COINS=1000,MAX_MATERIALS=100;
const U32=0xffffffff,uint=(n,max=U32)=>Number.isInteger(n)&&n>=0&&n<=max,pos=n=>uint(n)&&n>0;
export const transferable=s=>uint(s,33)&&(s>=1&&s<=16||s>=22);
const item=f=>Array.isArray(f)&&f.length===3&&pos(f[0])&&uint(f[1])&&!!speciesById(f[2]);
const selection=s=>!!s&&uint(s.revision)&&uint(s.index);
export const validOffer=o=>!!o&&uint(o.coins,MAX_COINS)&&uint(o.materials,MAX_MATERIALS)&&(o.fish===null||!!o.fish&&selection(o.fish.selection)&&item(o.fish.item)&&transferable(o.fish.item[2]));
const empty=o=>!o.coins&&!o.materials&&!o.fish;
export function validTradeState(m,me){
 if(!m||m.type!=='trade_state'||!(m.request===null||uint(m.request))||!Number.isSafeInteger(m.serial)||m.serial<0||typeof m.licensed!=='boolean'||!uint(m.coins,MAX_COINS)||!uint(m.materials,MAX_MATERIALS)||!(m.message===null||typeof m.message==='string'&&m.message.length<=200))return false;
 const s=m.session;if(s===null)return true;
 if(!s||!pos(s.id)||!pos(s.revision)||!pos(s.expires)||typeof s.accepted!=='boolean'||!Array.isArray(s.players)||s.players.length!==2||!s.players.every(pos)||s.players[0]===s.players[1]||!s.players.includes(me)||!Array.isArray(s.offers)||s.offers.length!==2||!s.offers.every(validOffer)||!Array.isArray(s.confirmed)||s.confirmed.length!==2||!s.confirmed.every(b=>typeof b==='boolean')||s.confirmed.every(Boolean))return false;
 return s.accepted?s.revision>=2:s.revision===1&&s.offers.every(empty)&&!s.confirmed.some(Boolean);
}
export function validCreel(m){
 return !!m&&m.type==='trade_creel'&&uint(m.request)&&uint(m.revision)&&pos(m.pages)&&uint(m.page,m.pages-1)&&Array.isArray(m.items)&&m.items.length<=8&&m.items.every(item)&&(m.page===m.pages-1||m.items.length===8);
}
const sameFish=(a,b)=>a===null&&b===null||!!a&&!!b&&a.selection.revision===b.selection.revision&&a.selection.index===b.selection.index&&a.item.every((v,i)=>v===b.item[i]);
export function sameOffer(a,b){return validOffer(a)&&validOffer(b)&&a.coins===b.coins&&a.materials===b.materials&&sameFish(a.fish,b.fish);}
export function createTradeUI($,send,nameFor,selfId,reachable,onInvite=()=>{},clock=()=>performance.now()){
 let opened=false,tick=0,state=null,lastSerial=-1,request=0,pending=null,nextAsk=0,creel=null,draftFish=null,feedback='',seenInvite=0,shownCreel=null;
 const details=$('trade-details'),coins=$('trade-coins'),mats=$('trade-materials'),choice=$('trade-fish');
 const live=()=>state?.session&&state.session.expires>tick?state.session:null;
 const side=s=>s.players.indexOf(selfId());
 const other=s=>s.players[1-side(s)];
 const own=s=>s.offers[side(s)];
 const draft=()=>({coins:Number(coins.value),materials:Number(mats.value),fish:draftFish});
 const available=()=>opened&&!pending&&clock()>=nextAsk;
 const possible=s=>!!s&&reachable(other(s));
 const describe=o=>o.coins.toLocaleString()+' coins · '+o.materials+' materials'+(o.fish?' · '+fishName(o.fish.item[0],o.fish.item[2])+' ('+o.fish.item[0].toLocaleString()+' lb; market value '+o.fish.item[1]+' coins)':' · No fish');
 function syncDraft(s){const o=s?.accepted?own(s):{coins:0,materials:0,fish:null};coins.value=String(o.coins);mats.value=String(o.materials);draftFish=o.fish;choice.value='';}
 function canInvite(id){return available()&&!!state?.licensed&&!live()&&pos(id)&&id!==selfId()&&reachable(id);}
 function render(){
  const s=live(),d=draft(),accepted=!!s?.accepted,i=s?side(s):0,allowed=available(),near=possible(s),waiting=!!s&&!s.accepted&&i===1;
  $('trade-summary').textContent=s?(accepted?' · Active':waiting?' · Invitation':' · Awaiting reply'):'';
  if(!opened)return;
  $('trade-status').textContent=!state?'Synchronizing trade records…':!s?(state.licensed?'Invite a nearby angler below.':'Earn the skiff license to trade.'):(accepted?'Trading with ':waiting?'Invitation from ':'Waiting for ')+nameFor(other(s));
  $('trade-clock').textContent=s?Math.ceil((s.expires-tick)/20)+'s remaining':'';
  $('trade-invite-actions').hidden=!s||accepted;
  $('trade-accept').hidden=!waiting;$('trade-accept').disabled=!allowed||!near||!waiting;
  $('trade-decline').hidden=!waiting;$('trade-decline').disabled=!allowed||!waiting;
  $('trade-cancel').hidden=!s;$('trade-cancel').disabled=!allowed||!s;
  $('trade-active').hidden=!accepted;
  $('trade-refresh').disabled=!allowed;
  $('trade-feedback').textContent=feedback;
  if(!accepted)return;
  const mine=own(s),theirs=s.offers[1-i],dirty=!sameOffer(d,mine),nonempty=!s.offers.every(empty);
  $('trade-version').textContent='Offer revision '+s.revision;
  $('trade-own').textContent=describe(mine);$('trade-other').textContent=describe(theirs);
  $('trade-own-confirmed').textContent=s.confirmed[i]?'Confirmed':'Not confirmed';
  $('trade-other-confirmed').textContent=s.confirmed[1-i]?'Confirmed':'Not confirmed';
  $('trade-available').textContent='Available for offer: '+state.coins+' coins, '+state.materials+' materials';
  coins.max=String(state.coins);mats.max=String(state.materials);
  const valid=validOffer(d)&&d.coins<=state.coins&&d.materials<=state.materials;
  $('trade-draft').textContent=(dirty?'Unpublished changes · ':'Published offer · ')+(draftFish?fishName(draftFish.item[0],draftFish.item[2])+' '+draftFish.item[0].toLocaleString()+' lb':'No fish selected');
  const locked=s.confirmed[i];
  coins.disabled=mats.disabled=choice.disabled=!!pending||locked;
  $('trade-publish').textContent=locked?'Reopen offer — clear confirmations':'Publish offer';
  $('trade-publish').disabled=!allowed||!near||(!locked&&(!valid||!dirty));
  $('trade-confirm').disabled=!allowed||!near||dirty||!nonempty||s.confirmed[i];
  $('trade-confirm').textContent=s.confirmed[i]?'Confirmed — waiting':'Confirm exact exchange';
  $('trade-load').disabled=!allowed||locked;
  $('trade-prev').disabled=!allowed||locked||!creel||creel.page===0;$('trade-next').disabled=!allowed||locked||!creel||creel.page+1>=creel.pages;
  $('trade-page').textContent=creel?'Creel page '+(creel.page+1)+' / '+creel.pages:'Load creel to select a fish.';
  if(shownCreel!==creel){
   shownCreel=creel;
   const option=(value,label,disabled=false)=>{const o=document.createElement('option');o.value=value;o.textContent=label;o.disabled=disabled;return o;};
   choice.replaceChildren(option('','Choose catch…'),option('none','No fish'),...(creel?.items??[]).map((f,j)=>option(String(creel.page*8+j),fishName(f[0],f[2])+' · '+f[0].toLocaleString()+' lb'+(transferable(f[2])?'':' (bound)'),!transferable(f[2]))));
   choice.value='';
  }
 }
 function ask(op,args={}){
  if(!available())return false;
  request=(request+1)>>>0;pending={request,op,at:clock()};nextAsk=clock()+1100;feedback='Requesting…';render();
  send(op,{request,...args});return true;
 }
 function refresh(){return ask('trade_board');}
 function invite(target){if(!canInvite(target))return false;details.open=true;return ask('trade_invite',{target});}
 function action(op,extra={},requiresNear=true){
  const s=live();if(!s||requiresNear&&!possible(s))return false;
  return ask(op,{target:other(s),trade:s.id,...(op==='trade_cancel'?{}:{revision:s.revision}),...extra});
 }
 function answer(accept){const s=live();return !!s&&!s.accepted&&side(s)===1&&action('trade_answer',{accept},accept);}
 function cancel(){return action('trade_cancel',{},false);}
 function publish(){
  const s=live();if(!s?.accepted)return false;
  const locked=s.confirmed[side(s)],d=locked?own(s):draft();
  if(!validOffer(d)||(!locked&&sameOffer(d,own(s)))||d.coins>state.coins||d.materials>state.materials)return false;
  return action('trade_offer',{coins:d.coins,materials:d.materials,fish:d.fish?.selection??null});
 }
 function confirm(){const s=live();return !!s?.accepted&&!s.confirmed[side(s)]&&!s.offers.every(empty)&&sameOffer(draft(),own(s))&&action('trade_confirm');}
 function load(page=0){const s=live();return !!s?.accepted&&!s.confirmed[side(s)]&&uint(page)&&ask('trade_creel',{page});}
 function pick(value){
  const s=live();if(!s?.accepted||s.confirmed[side(s)]||pending)return false;
  if(value==='none'){draftFish=null;render();return true;}
  if(!creel||value===''||!/^\d+$/.test(value))return false;
  const index=Number(value),f=creel.items[index-creel.page*8];if(!item(f)||!transferable(f[2]))return false;
  draftFish={selection:{revision:creel.revision,index},item:f};render();return true;
 }
 function receive(m,t=tick){
  tick=t;if(!validTradeState(m,selfId()))return false;
  const matching=!!pending&&m.request===pending.request&&pending.op!=='trade_creel';
  if(m.request!==null&&!matching)return false;
  if(m.serial<lastSerial){if(matching){pending=null;feedback='Trade updated. Review the latest offers.';render();}return false;}
  const prev=state?.session;lastSerial=m.serial;state=m;if(matching)pending=null;
  if(prev?.id!==m.session?.id||prev?.revision!==m.session?.revision){syncDraft(m.session);creel=null;shownCreel=undefined;}
  if(m.message!==null)feedback=m.message;
  const s=live();if(s&&!s.accepted&&side(s)===1&&s.id!==seenInvite){seenInvite=s.id;onInvite(other(s));}
  render();return true;
 }
 function receiveCreel(m){
  if(!pending||pending.op!=='trade_creel'||m?.request!==pending.request||!validCreel(m))return false;
  pending=null;if(!live()?.accepted){render();return false;}creel=m;feedback='Choose an ordinary catch, then publish the offer.';render();return true;
 }
 function update(t){tick=t;if(pending&&clock()-pending.at>=8000){pending=null;state=null;creel=null;syncDraft(null);feedback='No confirmation. Refresh before retrying.';}render();}
 function notice(msg){if(opened&&msg.startsWith('Trade:')){pending=null;feedback=msg.slice(6).trim();render();}}
 function open(t){opened=true;update(t);refresh();}
 function close(){opened=false;}
 function reset(){opened=false;state=null;lastSerial=-1;pending=null;nextAsk=0;creel=null;shownCreel=undefined;seenInvite=0;feedback='';syncDraft(null);render();}
 details.ontoggle=()=>{if(details.open&&opened&&!state)refresh();};
 coins.oninput=mats.oninput=()=>render();choice.onchange=()=>pick(choice.value);
 $('trade-refresh').onclick=refresh;$('trade-accept').onclick=()=>answer(true);$('trade-decline').onclick=()=>answer(false);$('trade-cancel').onclick=cancel;
 $('trade-publish').onclick=publish;$('trade-confirm').onclick=confirm;$('trade-load').onclick=()=>load(0);$('trade-prev').onclick=()=>load(creel.page-1);$('trade-next').onclick=()=>load(creel.page+1);
 return {open,close,reset,tick:update,notice,receive,receiveCreel,refresh,invite,answer,cancel,publish,confirm,load,pick,canInvite,signature:()=>JSON.stringify([state?.licensed,live()?.id,!!pending,clock()>=nextAsk])};
}
