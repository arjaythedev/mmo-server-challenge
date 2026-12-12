// Persistent social parties do not change the encounter owner/helper/intruder roles.
const CAP=5,U32=0xffffffff;
const int=(n,max=U32)=>Number.isInteger(n)&&n>=0&&n<=max;
const positive=n=>int(n)&&n>0;
const live=(i,t)=>!!i&&i.expires>t;
export function validPartyState(s){
 if(!s||!int(s.serial,Number.MAX_SAFE_INTEGER)||!(s.request===null||int(s.request))||
 !(s.message===null||typeof s.message==='string'&&s.message.length<=200)||
 !int(s.party)||!int(s.revision)||!int(s.self_seat)||!int(s.leader)||!Array.isArray(s.members)||s.members.length>CAP)return false;
 const incoming=s.incoming,outgoing=s.outgoing;
 if(incoming!==null&&(!incoming||!positive(incoming.party)||!positive(incoming.nonce)||!positive(incoming.from)||!int(incoming.expires)))return false;
 if(outgoing!==null&&(!outgoing||!positive(outgoing.target)||!int(outgoing.expires)))return false;
 if(!s.party)return s.revision===0&&s.self_seat===0&&s.leader===0&&s.members.length===0&&outgoing===null;
 if(incoming!==null||!s.revision||!s.self_seat||!s.leader||!s.members.length)return false;
 if(!s.members.every(m=>Array.isArray(m)&&m.length===2&&positive(m[0])&&(m[1]===null||positive(m[1]))))return false;
 const seats=s.members.map(m=>m[0]),online=s.members.map(m=>m[1]).filter(n=>n!==null);
 return new Set(seats).size===seats.length&&new Set(online).size===online.length&&seats.includes(s.leader)&&s.members.some(m=>m[0]===s.self_seat&&m[1]!==null);
}
export function canInvite(s,target,t,pending=false){
 return !!s?.party&&s.self_seat===s.leader&&s.members.length<CAP&&!pending&&!live(s.outgoing,t)&&positive(target)&&!s.members.some(m=>m[1]===target);
}
export function createPartyUI($,send,nameFor,selfId,onInvite=()=>{},clock=()=>performance.now()){
 let state=null,lastSerial=-1,opened=false,request=0,pending=null,tick=0,stamp='',seenInvitation=0,names=new Map(),feedback='';
 const button=(text,fn,disabled=false)=>{const b=document.createElement('button');b.type='button';b.textContent=text;b.disabled=disabled;b.onclick=fn;return b;};
 function label(seat,id){
  if(seat===state?.self_seat)return 'You';
  if(id!==null){
   const n=nameFor(id);
   if(n&&n!=='Angler '+id)names.set(seat,n);
   return n||'Angler '+id;
  }
  return names.get(seat)??'Member #'+seat;
 }
 function render(){
  if(!opened)return;
  const s=state,leader=!!s?.party&&s.self_seat===s.leader,inc=live(s?.incoming,tick)?s.incoming:null,out=live(s?.outgoing,tick)?s.outgoing:null;
  const roster=(s?.members??[]).map(([seat,id])=>[seat,id,label(seat,id)]);
  const key=JSON.stringify([s?.party,s?.revision,s?.self_seat,s?.leader,roster,inc,out,!!pending,feedback]);
  if(key!==stamp){
   stamp=key;
   $('party-summary').textContent=!s?'Reading party roster…':s.party?roster.length+' / '+CAP+' anglers · '+(leader?'You are the leader':'Member'):'No party';
   $('party-create').hidden=!s||!!s.party||!!inc;$('party-create').disabled=!!pending;
   $('party-leave').hidden=!s?.party;$('party-leave').disabled=!!pending;
   $('party-disband').hidden=!leader;$('party-disband').disabled=!!pending;
   $('party-refresh').disabled=!!pending;
   $('party-invitation').hidden=!inc;
   $('party-invitation-text').textContent=inc?nameFor(inc.from)+' invited you to their party.':'';
   $('party-accept').disabled=$('party-decline').disabled=!!pending||!inc;
   $('party-outgoing').textContent=out?'Invitation sent to '+nameFor(out.target)+'.':'';
   $('party-feedback').textContent=feedback;
   $('party-roster').replaceChildren(...roster.map(([seat,id,name])=>{
    const row=document.createElement('div');row.className='neighbor-card';
    const labels=document.createElement('span'),title=document.createElement('strong'),detail=document.createElement('small');
    title.textContent=name;detail.textContent=(seat===s.leader?'Leader':'Member')+' · '+(id===null?'Offline':'Online');
    labels.append(title,detail);row.append(labels);
    if(leader&&seat!==s.self_seat){
     if(id!==null)row.append(button('Promote',()=>manage('transfer',seat),!!pending));
     row.append(button('Remove',()=>manage('kick',seat),!!pending));
    }
    return row;
   }));
  }
  const remaining=i=>Math.ceil((i.expires-tick)/20)+'s remaining';
  $('party-invitation-clock').textContent=inc?remaining(inc):'';
  $('party-outgoing-clock').textContent=out?remaining(out):'';
 }
 function ask(op,args={}){
  if(pending)return false;
  request=(request+1)>>>0;pending={request,at:clock()};feedback='Requesting…';render();send(op,{request,...args});return true;
 }
 function refresh(){return ask('party_board');}
 function create(){return !!state&&!state.party&&!live(state.incoming,tick)&&ask('party_create');}
 function invite(target){return canInvite(state,target,tick,!!pending)&&ask('party_invite',{party:state.party,revision:state.revision,target});}
 function answer(accept){
  const i=state?.incoming;if(!live(i,tick)||state.party)return false;
  return ask('party_answer',{party:i.party,nonce:i.nonce,accept});
 }
 function manage(operation,seat=null){
  if(!state?.party||!['leave','kick','transfer','disband'].includes(operation))return false;
  if(operation!=='leave'&&state.self_seat!==state.leader)return false;
  if(['kick','transfer'].includes(operation)&&!state.members.some(m=>m[0]===seat&&seat!==state.self_seat&&(operation!=='transfer'||m[1]!==null)))return false;
  return ask('party_manage',{party:state.party,revision:state.revision,operation,seat});
 }
 function receive(m,t=tick){
  tick=t;if(!validPartyState(m))return false;
  if(m.party&&m.members.find(r=>r[0]===m.self_seat)[1]!==selfId())return false;
  const matching=!!pending&&m.request===pending.request;
  if(m.serial<lastSerial){if(matching){pending=null;feedback='Roster updated by a newer event. Refresh if necessary.';render();}return false;}
  if(m.party!==state?.party)names.clear();
  else for(const seat of names.keys())if(!m.members.some(r=>r[0]===seat))names.delete(seat);
  lastSerial=m.serial;state=m;
  if(matching){pending=null;feedback=m.message??'Roster synchronized.';}
  if(live(m.incoming,tick)&&m.incoming.nonce!==seenInvitation){seenInvitation=m.incoming.nonce;onInvite(m.incoming.from);}
  render();return true;
 }
 function update(t){
  tick=t;
  if(pending&&clock()-pending.at>=8000){pending=null;state=null;feedback='No confirmation. Refresh your roster.';}
  render();
 }
 function open(t){opened=true;stamp='';update(t);if(!pending)refresh();}
 function close(){opened=false;stamp='';}
 function reset(){state=null;lastSerial=-1;opened=false;pending=null;stamp='';seenInvitation=0;names.clear();feedback='';}
 $('party-create').onclick=create;$('party-refresh').onclick=refresh;$('party-accept').onclick=()=>answer(true);$('party-decline').onclick=()=>answer(false);
 $('party-leave').onclick=()=>manage('leave');$('party-disband').onclick=()=>manage('disband');
 return {open,close,reset,tick:update,receive,refresh,create,invite,answer,manage,
  canInvite(target){return canInvite(state,target,tick,!!pending);},
  signature(){return JSON.stringify([state?.serial,state?.party,!!pending,live(state?.outgoing,tick)]);}
 };
}
