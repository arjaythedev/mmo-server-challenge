// Transient local and party chat. Render all player content as literal text.
export const MAX_BYTES=160,HISTORY_LIMIT=40;
const U32=0xffffffff,encoder=new TextEncoder();
const uint=n=>Number.isInteger(n)&&n>=0&&n<=U32;
const positive=n=>uint(n)&&n>0;
export const bytes=s=>encoder.encode(s).length;
export function chatText(raw){
 if(typeof raw!=='string')return {error:'Enter a message first.'};
 if(bytes(raw)>MAX_BYTES)return {error:'Messages may contain at most 160 UTF-8 bytes.'};
 if(/[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u.test(raw))return {error:'Use one line of ordinary text.'};
 const text=raw.trim();return text?{text}:{error:'Enter a message first.'};
}
export function validChatMessage(m){
 if(!m||m.type!=='chat_message'||!Number.isSafeInteger(m.serial)||m.serial<=0||!positive(m.sender)||!uint(m.tick)||
 typeof m.name!=='string'||!m.name.length||m.name.length>16||!/^[A-Za-z0-9 _.-]+$/.test(m.name)||
 !((m.channel==='local'&&m.party===null)||(m.channel==='party'&&positive(m.party)))||chatText(m.text).text!==m.text||typeof m.text!=='string')return false;
 return m.request===null?m.delivered===null:uint(m.request)&&uint(m.delivered)&&m.delivered<=(m.channel==='party'?4:24);
}
export function createChatUI($,send,selfId,clock=()=>performance.now()){
 const history={local:[],party:[]},unread={local:0,party:0};
 let channel='local',party=0,opened=false,request=0,pending=null,nextSend=0,lastSerial=0,feedback='',version=0,rendered=-1,shown=null;
 function render(){
  const n=unread.local+unread.party;
  $('chat-unread').hidden=!n;$('chat-unread').textContent=n>99?'99+':String(n);
  if(!opened)return;
  $('chat-local').textContent='Local'+(unread.local?' ('+unread.local+')':'');
  $('chat-party').textContent='Party'+(unread.party?' ('+unread.party+')':'');
  $('chat-local').setAttribute('aria-pressed',String(channel==='local'));$('chat-party').setAttribute('aria-pressed',String(channel==='party'));
  $('chat-scope').textContent=channel==='local'?'Same layer, within 100 world units · up to 24 nearby anglers':party?'Online members of party #'+party:'Join or create a party to use this channel.';
  const log=$('chat-history');
  if(rendered!==version||shown!==channel){
   const bottom=shown!==channel||log.scrollHeight-log.scrollTop-log.clientHeight<=16;
   log.replaceChildren(...history[channel].map(m=>{
    const row=document.createElement('div');row.className='chat-message';
    const name=document.createElement('strong');name.textContent=(m.sender===selfId()?'You':m.name)+' · ';
    const body=document.createElement('span');body.textContent=m.text;row.append(name,body);
    return row;
   }));
   if(!history[channel].length){const empty=document.createElement('p');empty.className='muted-note';empty.textContent='No messages yet.';log.append(empty);}
   if(bottom)log.scrollTop=log.scrollHeight;
   rendered=version;shown=channel;
  }
  const input=$('chat-input'),len=bytes(input.value),blocked=channel==='party'&&!party;
  input.disabled=blocked;$('chat-count').textContent=len+' / '+MAX_BYTES+' bytes';
  $('chat-send').disabled=blocked||!!pending||clock()<nextSend||!!chatText(input.value).error;
  $('chat-feedback').textContent=feedback||((clock()<nextSend)?'Chat cooldown: '+Math.ceil((nextSend-clock())/1000)+'s':'');
 }
 function select(next){
  if(next!=='local'&&next!=='party')return false;
  channel=next;if(opened)unread[next]=0;feedback='';render();return true;
 }
 function setParty(id){
  if(!uint(id)||id===party)return false;
  party=id;history.party.length=0;unread.party=0;version++;
  if(pending?.channel==='party'){pending=null;feedback='Party changed. Review the roster before sending.';}
  if(channel==='party')$('chat-input').value='';
  render();return true;
 }
 function submit(){
  if(!opened||!selfId()||pending||clock()<nextSend||channel==='party'&&!party)return false;
  const raw=$('chat-input').value,result=chatText(raw);
  if(result.error){feedback=result.error;render();return false;}
  request=(request+1)>>>0;pending={request,channel,party:channel==='party'?party:null,raw,at:clock()};
  nextSend=clock()+2000;feedback='Sending…';render();
  send('chat',{channel,party:pending.party,request,text:result.text});return true;
 }
 function receive(m){
  if(!validChatMessage(m)||m.serial<=lastSerial)return false;
  const own=m.sender===selfId();
  if(own!==(m.request!==null))return false;
  if(m.channel==='party'&&m.party!==party)return false;
  lastSerial=m.serial;
  const list=history[m.channel];list.push(m);if(list.length>HISTORY_LIMIT)list.shift();version++;
  if(own&&pending?.request===m.request){
   if($('chat-input').value===pending.raw&&channel===pending.channel)$('chat-input').value='';
   pending=null;
   feedback='Sent to '+m.delivered+' other angler'+(m.delivered===1?'':'s')+'.';
  }else if(!own&&(!opened||channel!==m.channel))unread[m.channel]=Math.min(99,unread[m.channel]+1);
  render();return true;
 }
 function result(m){
  if(!m||m.type!=='chat_result'||!uint(m.request)||typeof m.reason!=='string'||m.reason.length>200||pending?.request!==m.request)return false;
  pending=null;feedback=m.reason;render();return true;
 }
 function tick(){
  if(pending&&clock()-pending.at>=8000){pending=null;feedback='No confirmation. Review your message before retrying.';}
  render();
 }
 function open(){opened=true;unread[channel]=0;rendered=-1;tick();}
 function close(){opened=false;render();}
 function clear(){history[channel].length=0;unread[channel]=0;version++;render();}
 function reset(){
  history.local.length=history.party.length=0;unread.local=unread.party=0;channel='local';party=0;
  pending=null;nextSend=0;lastSerial=0;opened=false;feedback='';version++;rendered=-1;shown=null;$('chat-input').value='';render();
 }
 $('chat-form').onsubmit=e=>{e.preventDefault();submit();};
 $('chat-local').onclick=()=>select('local');$('chat-party').onclick=()=>select('party');$('chat-clear').onclick=clear;
 $('chat-input').oninput=()=>render();
 return {open,close,reset,tick,setParty,receive,result,select,submit,clear};
}
