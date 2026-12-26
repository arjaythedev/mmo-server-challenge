import rules from './guilds.json' with {type:'json'};
export const GUILDS=rules;
const uint=(n,max=0xffffffff)=>Number.isInteger(n)&&n>=0&&n<=max;
const positive=n=>uint(n)&&n>0;
const live=(i,t)=>!!i&&i.expires>t;
export const validGuildName=n=>typeof n==='string'&&n.length>=3&&n.length<=24&&n.trim()===n&&/^[A-Za-z0-9 _-]+$/.test(n)&&/[A-Za-z0-9]/.test(n);
export const guildRank=p=>rules.tiers.filter(t=>p[0]>=t.xp&&p[1]>=t.catches&&p[2]>=t.legends).length;
export function validGuildState(m){
 if(!m||m.type!=='guild_state'||!uint(m.serial,Number.MAX_SAFE_INTEGER)||!(m.request===null||uint(m.request))||!(m.message===null||typeof m.message==='string'&&m.message.length<=200)||
 !uint(m.guild)||!uint(m.revision)||!uint(m.self_seat)||!uint(m.leader)||!uint(m.rank,3)||!uint(m.claimed,7)||typeof m.licensed!=='boolean'||
 !Array.isArray(m.members)||m.members.length>rules.capacity||!Array.isArray(m.progress)||m.progress.length!==4||
 !m.progress.every((n,i)=>uint(n,[1500,40,9,1500][i]))||m.rank!==guildRank(m.progress)||m.progress[3]>m.progress[0])return false;
 const inc=m.incoming,out=m.outgoing;
 if(inc!==null&&(!inc||!positive(inc.guild)||!positive(inc.nonce)||!positive(inc.from)||!uint(inc.expires)||!validGuildName(inc.name)))return false;
 if(out!==null&&(!out||!positive(out.target)||!uint(out.expires)))return false;
 if(!m.guild)return m.name===''&&m.revision===0&&m.self_seat===0&&m.leader===0&&!m.members.length&&m.progress.every(n=>n===0)&&out===null;
 if(!validGuildName(m.name)||inc!==null||!m.revision||!m.self_seat||!m.leader||!m.members.length)return false;
 if(!m.members.every(row=>Array.isArray(row)&&row.length===2&&positive(row[0])&&(row[1]===null||positive(row[1]))))return false;
 const seats=m.members.map(row=>row[0]),online=m.members.map(row=>row[1]).filter(n=>n!==null);
 return new Set(seats).size===seats.length&&new Set(online).size===online.length&&seats.includes(m.leader)&&m.members.some(row=>row[0]===m.self_seat&&row[1]!==null);
}
export function guildMilestone(m,id){
 const t=rules.tiers[id-1];if(!t)return null;
 const p=m?.progress??[0,0,0,0],claimed=!!((m?.claimed??0)&(1<<(id-1)));
 return {claimed,ready:!!m?.guild&&m.licensed&&!claimed&&m.rank>=id&&p[3]>=t.contribution,progress:p};
}
export function canInviteGuild(m,target,tick,pending=false){
 return !!m?.guild&&m.licensed&&m.self_seat===m.leader&&m.members.length<rules.capacity&&!pending&&!live(m.outgoing,tick)&&positive(target)&&!m.members.some(row=>row[1]===target);
}
export function createGuildUI($,send,nameFor,selfId,canWrite,onInvite=()=>{},clock=()=>performance.now()){
 let state=null,lastSerial=-1,opened=false,request=0,pending=null,tick=0,stamp='',seen=0,feedback='',names=new Map();
 function button(text,fn,disabled){const b=document.createElement('button');b.type='button';b.textContent=text;b.disabled=disabled;b.onclick=fn;return b;}
 function label(seat,id){
  if(seat===state?.self_seat)return 'You';
  if(id!==null){const n=nameFor(id);if(n&&n!=='Angler '+id)names.set(seat,n);return n||'Angler '+id;}
  return names.get(seat)??'Member #'+seat;
 }
 function render(){
  if(!opened)return;
  const s=state,leader=!!s?.guild&&s.self_seat===s.leader,inc=live(s?.incoming,tick)?s.incoming:null,out=live(s?.outgoing,tick)?s.outgoing:null,writable=!!canWrite()&&!pending,roster=(s?.members??[]).map(([seat,id])=>[seat,id,label(seat,id)]);
  const key=JSON.stringify([s,roster,inc,out,writable,!!pending,feedback]);
  if(key!==stamp){
   stamp=key;
   $('guild-summary').textContent=!s?'Reading guild ledger…':s.guild?s.name+' · #'+s.guild+' · '+roster.length+' / '+rules.capacity:'No guild';
   $('guild-rank').textContent=s?.guild?(s.rank?rules.tiers[s.rank-1].name:'Newly founded guild')+' · '+(leader?'Leader':'Member'):'';
   $('guild-create-form').hidden=!s||!!s.guild||!!inc;$('guild-create').disabled=!writable||!s?.licensed||!validGuildName($('guild-name').value);
   $('guild-leave').hidden=!s?.guild;$('guild-leave').disabled=!writable;
   $('guild-disband').hidden=!leader;$('guild-disband').disabled=!writable||!s?.licensed;
   $('guild-refresh').disabled=!!pending;
   $('guild-invitation').hidden=!inc;$('guild-invitation-text').textContent=inc?nameFor(inc.from)+' invited you to '+inc.name+' · #'+inc.guild+'.':'';
   $('guild-accept').disabled=!writable||!inc||!s?.licensed;$('guild-decline').disabled=!writable||!inc;
   $('guild-outgoing').textContent=out?'Invitation sent to '+nameFor(out.target)+'.':'';
   $('guild-feedback').textContent=feedback;
   $('guild-roster').replaceChildren(...roster.map(([seat,id,name])=>{
    const row=document.createElement('div'),labels=document.createElement('span'),title=document.createElement('strong'),detail=document.createElement('small');row.className='neighbor-card';
    title.textContent=name;detail.textContent=(seat===s.leader?'Leader':'Member')+' · '+(id===null?'Offline':'Online');labels.append(title,detail);row.append(labels);
    if(leader&&seat!==s.self_seat){if(id!==null)row.append(button('Promote',()=>manage('transfer',seat),!writable||!s.licensed));row.append(button('Remove',()=>manage('kick',seat),!writable||!s.licensed));}
    return row;
   }));
   for(const t of rules.tiers){
    const st=guildMilestone(s,t.id),p=st.progress;
    $('guild-tier-progress-'+t.id).textContent=Math.min(p[0],t.xp)+' / '+t.xp+' XP · '+Math.min(p[1],t.catches)+' / '+t.catches+' crew catches · '+Math.min(p[2],t.legends)+' / '+t.legends+' distinct legends';
    $('guild-tier-contribution-'+t.id).textContent='Your contribution: '+Math.min(p[3],t.contribution)+' / '+t.contribution+' XP';
    const b=$('guild-claim-'+t.id);b.textContent=st.claimed?'Reward claimed':'Claim milestone';b.disabled=!writable||!st.ready;
   }
  }
  const remaining=i=>Math.ceil((i.expires-tick)/20)+'s remaining';
  $('guild-invitation-clock').textContent=inc?remaining(inc):'';$('guild-outgoing-clock').textContent=out?remaining(out):'';
 }
 function ask(op,args={},write=true){
  if(pending||write&&!canWrite())return false;
  request=(request+1)>>>0;pending={request,at:clock()};feedback='Requesting…';render();send(op,{request,...args});return true;
 }
 function refresh(){return ask('guild_board',{},false);}
 function create(name=$('guild-name').value){return !!state?.licensed&&!state.guild&&!live(state.incoming,tick)&&validGuildName(name)&&ask('guild_create',{name});}
 function invite(target){return canInviteGuild(state,target,tick,!!pending)&&ask('guild_invite',{guild:state.guild,revision:state.revision,target});}
 function answer(accept){const i=state?.incoming;if(!live(i,tick)||state.guild||accept&&!state.licensed)return false;return ask('guild_answer',{guild:i.guild,nonce:i.nonce,accept});}
 function manage(operation,seat=null){
  if(!state?.guild||!['leave','kick','transfer','disband'].includes(operation))return false;
  if(operation!=='leave'&&(!state.licensed||state.self_seat!==state.leader))return false;
  if(['kick','transfer'].includes(operation)&&!state.members.some(m=>m[0]===seat&&seat!==state.self_seat&&(operation!=='transfer'||m[1]!==null)))return false;
  return ask('guild_manage',{guild:state.guild,revision:state.revision,operation,seat});
 }
 function claim(tier){return !!guildMilestone(state,tier)?.ready&&ask('guild_claim',{guild:state.guild,revision:state.revision,tier});}
 function receive(m,t=tick){
  tick=t;if(!validGuildState(m))return false;
  if(m.guild&&m.members.find(row=>row[0]===m.self_seat)[1]!==selfId())return false;
  const matching=!!pending&&m.request===pending.request;
  if(m.serial<lastSerial){if(matching){pending=null;feedback='Guild changed. Refresh if necessary.';render();}return false;}
  if(m.guild!==state?.guild)names.clear();
  else for(const seat of names.keys())if(!m.members.some(row=>row[0]===seat))names.delete(seat);
  lastSerial=m.serial;state=m;
  if(matching){pending=null;feedback=m.message??'Guild ledger synchronized.';}
  if(live(m.incoming,tick)&&m.incoming.nonce!==seen){seen=m.incoming.nonce;onInvite(m.incoming.from,m.incoming.name);}
  render();return true;
 }
 function update(t){
  tick=t;if(pending&&clock()-pending.at>=8000){pending=null;state=null;feedback='No confirmation. Refresh your guild ledger.';}
  render();
 }
 function open(t){opened=true;stamp='';update(t);if(!pending)refresh();}
 function close(){opened=false;stamp='';}
 function reset(){state=null;lastSerial=-1;opened=false;pending=null;stamp='';seen=0;names.clear();feedback='';$('guild-name').value='';}
 $('guild-name').oninput=()=>{stamp='';render();};
 $('guild-create-form').onsubmit=e=>{e.preventDefault();create();};
 $('guild-refresh').onclick=refresh;$('guild-accept').onclick=()=>answer(true);$('guild-decline').onclick=()=>answer(false);
 $('guild-leave').onclick=()=>manage('leave');$('guild-disband').onclick=()=>manage('disband');
 for(const t of rules.tiers)$('guild-claim-'+t.id).onclick=()=>claim(t.id);
 return {open,close,reset,tick:update,receive,refresh,create,invite,answer,manage,claim,canInvite(target){return !!canWrite()&&canInviteGuild(state,target,tick,!!pending);},signature(){return JSON.stringify([state?.serial,state?.guild,state?.licensed,!!pending,!!canWrite(),live(state?.outgoing,tick)]);}};
}
