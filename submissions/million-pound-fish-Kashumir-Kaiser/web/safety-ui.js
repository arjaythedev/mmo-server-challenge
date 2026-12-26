// Account-bound social controls; display names are labels, never account identifiers.
const U32=0xffffffff,uint=n=>Number.isInteger(n)&&n>=0&&n<=U32,pos=n=>uint(n)&&n>0;
export function validSafety(m){
 return !!m&&m.type==='safety_board'&&uint(m.request)&&uint(m.revision)&&typeof m.invites==='boolean'&&typeof m.local_chat==='boolean'&&
 Array.isArray(m.ignored)&&m.ignored.length<=16&&m.ignored.every(r=>!!r&&pos(r.slot)&&typeof r.name==='string'&&/^[A-Za-z0-9 _.-]{1,16}$/.test(r.name))&&new Set(m.ignored.map(r=>r.slot)).size===m.ignored.length&&(m.message===null||typeof m.message==='string'&&m.message.length<=200);
}
export function validHelper(m,tick){
 return !!m&&pos(m.owner)&&Number.isSafeInteger(m.line)&&m.line>0&&['public','private'].includes(m.mode)&&uint(m.expires)&&m.expires>tick;
}
export function createSafetyUI($,send,reachable,clock=()=>performance.now()){
 let opened=false,board=null,pending=null,request=0,next=0,feedback='',stamp='';
 const ready=()=>opened&&!pending&&clock()>=next;
 function render(){
  if(!opened)return;
  const key=JSON.stringify([board,ready(),feedback]);if(key===stamp)return;stamp=key;
  $('safety-invites').textContent=!board?'Reading invitations…':board.invites?'Incoming invitations: On':'Incoming invitations: Off';
  $('safety-chat').textContent=!board?'Reading chat settings…':board.local_chat?'Local chat: On':'Local chat: Muted';
  $('safety-invites').disabled=$('safety-chat').disabled=!board||!ready();
  $('safety-refresh').disabled=!ready();$('safety-feedback').textContent=feedback;
  $('safety-list').replaceChildren(...(board?.ignored??[]).map(r=>{
   const li=document.createElement('li'),label=document.createElement('span'),b=document.createElement('button');
   label.textContent=r.name+' · entry '+r.slot;b.type='button';b.textContent='Remove';b.disabled=!ready();b.onclick=()=>unignore(r.slot);
   li.append(label,b);return li;
  }));
 }
 function ask(op,args={}){
  if(!ready())return false;
  request=(request+1)>>>0;pending={request,at:clock()};next=clock()+1100;feedback='Requesting…';render();send(op,{request,...args});return true;
 }
 const refresh=()=>ask('safety_board');
 function set(invites,local_chat){return !!board&&typeof invites==='boolean'&&typeof local_chat==='boolean'&&ask('safety_set',{revision:board.revision,invites,local_chat});}
 function canIgnore(target){return !!board&&board.ignored.length<16&&ready()&&pos(target)&&reachable(target);}
 function ignore(target){return canIgnore(target)&&ask('safety_ignore',{revision:board.revision,target});}
 function unignore(slot){return !!board&&board.ignored.some(r=>r.slot===slot)&&ask('safety_unignore',{revision:board.revision,slot});}
 function receive(m){if(!pending||!validSafety(m)||m.request!==pending.request||board&&m.revision<board.revision)return false;pending=null;board=m;feedback=m.message??'Preferences updated.';render();return true;}
 function update(){if(pending&&clock()-pending.at>=8000){pending=null;board=null;feedback='No confirmation. Refresh before retrying.';}render();}
 function notice(msg){if(opened&&msg.startsWith('Safety:')){pending=null;feedback=msg.slice(7).trim();render();}}
 function open(){opened=true;stamp='';update();refresh();}
 function close(){opened=false;pending=null;}
 function reset(){close();board=null;next=0;feedback='';stamp='';}
 $('safety-invites').onclick=()=>board&&set(!board.invites,board.local_chat);
 $('safety-chat').onclick=()=>board&&set(board.invites,!board.local_chat);
 $('safety-refresh').onclick=refresh;
 return {open,close,reset,tick:update,notice,receive,refresh,set,ignore,unignore,canIgnore,signature:()=>JSON.stringify([board?.revision,ready(),board?.ignored.length])};
}
