// Consensual duels reuse the fishing check UI but never award catches or loot.
const U32=0xffffffff,uint=n=>Number.isInteger(n)&&n>=0&&n<=U32,id=n=>uint(n)&&n>0;
const lineId=n=>Number.isSafeInteger(n)&&n>0;
export const validRecord=r=>Array.isArray(r)&&r.length===5&&r.every(uint);
export const validOffer=o=>!!o&&id(o.from)&&id(o.to)&&o.from!==o.to&&id(o.nonce)&&uint(o.expires);
export function validDuelBoard(m,me){
 return !!m&&(m.request===null||uint(m.request))&&(m.reason===null||typeof m.reason==='string'&&m.reason.length<=200)&&typeof m.licensed==='boolean'&&validRecord(m.record)&&
 (m.offer===null||validOffer(m.offer)&&(m.offer.from===me||m.offer.to===me));
}
export function validDuelResult(m){
 return !!m&&lineId(m.line)&&id(m.opponent)&&['win','loss','draw','incomplete'].includes(m.outcome)&&uint(m.score)&&m.score<=600&&uint(m.opponent_score)&&m.opponent_score<=600&&typeof m.completed==='boolean'&&validRecord(m.record)&&
 (m.completed||m.outcome==='incomplete')&&(m.outcome==='win'?m.score>m.opponent_score:m.outcome==='loss'?m.score<m.opponent_score:m.outcome==='draw'?m.score===m.opponent_score:true);
}
export function duelPresentation(m,nameFor){
 const title={win:'Duel won',loss:'Duel lost',draw:'Duel drawn',incomplete:'Duel incomplete'}[m.outcome];
 const detail=m.score+' – '+m.opponent_score+' vs '+nameFor(m.opponent)+(m.outcome==='incomplete'?' · No competitive win awarded.':' · Personal record updated.');
 return {tone:m.outcome==='win'?'win':m.outcome==='loss'?'loss':'neutral',title,detail,weight:null,score:null};
}
export function createDuelUI($,send,nameFor,selfId,reachable,onInvite=()=>{},clock=()=>performance.now()){
 let board=null,active=null,opened=false,tick=0,request=0,pending=null,feedback='',lastOffer=0,stamp='';
 const live=()=>board?.offer&&board.offer.expires>tick?board.offer:null;
 function canInvite(target){
  return !!board?.licensed&&!active&&!pending&&!live()&&tick>=board.record[4]&&id(target)&&target!==selfId()&&reachable(target);
 }
 function render(){
  if(!opened)return;
  const o=live(),incoming=o?.to===selfId(),r=board?.record,remaining=r?Math.max(0,Math.ceil((r[4]-tick)/20)):0;
  const key=JSON.stringify([o,incoming,r,remaining,!!active,!!pending,feedback]);
  if(key!==stamp){
   stamp=key;
   $('duel-record').textContent=r?r[0]+' W · '+r[1]+' L · '+r[2]+' D · '+r[3]+' incomplete':'Reading duel record…';
   $('duel-readiness').textContent=active?'Trial in progress':!board?'Synchronizing':!board.licensed?'Earn a skiff license':remaining?'Ready in '+remaining+'s':'Ready for a challenge';
   $('duel-offer').hidden=!o;
   $('duel-offer-text').textContent=o?(incoming?nameFor(o.from)+' challenges you.':'Challenge sent to '+nameFor(o.to)+'.'):'';
   $('duel-accept').hidden=!incoming;$('duel-accept').disabled=!!pending||!!active||!incoming||!reachable(o?.from);
   $('duel-decline').textContent=incoming?'Decline':'Cancel challenge';$('duel-decline').disabled=!!pending||!o;
   $('duel-refresh').disabled=!!pending;$('duel-feedback').textContent=feedback;
  }else if(incoming)$('duel-accept').disabled=!!pending||!!active||!reachable(o.from);
  $('duel-clock').textContent=o?Math.ceil((o.expires-tick)/20)+'s remaining':'';
 }
 function ask(op,args={}){
  if(pending)return false;
  request=(request+1)>>>0;pending={request,at:clock()};feedback='Requesting…';render();send(op,{request,...args});return true;
 }
 function refresh(){return ask('duel_board');}
 function invite(target){return canInvite(target)&&ask('duel_invite',{target});}
 function answer(accept){
  const o=live();if(!o||active||pending)return false;
  if(accept&&(o.to!==selfId()||!reachable(o.from)))return false;
  return ask('duel_answer',{target:o.to===selfId()?o.from:o.to,nonce:o.nonce,accept});
 }
 function receive(m,t=tick){
  tick=t;if(!validDuelBoard(m,selfId())||(m.request!==null&&m.request!==pending?.request))return false;
  board=m;
  if(m.request!==null)pending=null;
  if(m.reason!==null)feedback=m.reason;
  const o=live();if(o?.to===selfId()&&o.nonce!==lastOffer){lastOffer=o.nonce;onInvite(o.from);}
  render();return true;
 }
 function cancel(m){
  if(!id(m?.nonce)||board?.offer?.nonce!==m.nonce)return false;
  board={...board,offer:null};feedback='Duel invitation cancelled.';render();return true;
 }
 function fight(f){
  active=f;
  if(f&&board?.offer)board={...board,offer:null};
  render();
 }
 function result(m){
  if(!active?.duel||active.line!==m.line||!validDuelResult(m)||!active.members.some(r=>r[0]===m.opponent&&r[0]!==selfId()))return false;
  board={...board,record:m.record,offer:null,licensed:true};pending=null;active=null;feedback=duelPresentation(m,nameFor).detail;render();return true;
 }
 function update(t){
  tick=t;if(pending&&clock()-pending.at>=8000){pending=null;board=null;feedback='No confirmation. Refresh the duel record.';}
  render();
 }
 function open(t){opened=true;stamp='';update(t);if(!pending)refresh();}
 function close(){opened=false;stamp='';}
 function reset(){board=null;active=null;pending=null;lastOffer=0;opened=false;feedback='';stamp='';}
 $('duel-refresh').onclick=refresh;$('duel-accept').onclick=()=>answer(true);$('duel-decline').onclick=()=>answer(false);
 return {open,close,reset,tick:update,refresh,invite,answer,receive,cancel,fight,result,canInvite,
  signature(){return JSON.stringify([board?.licensed,board?.record[4],tick>= (board?.record[4]??Infinity),live()?.nonce,!!pending,!!active]);}
 };
}
