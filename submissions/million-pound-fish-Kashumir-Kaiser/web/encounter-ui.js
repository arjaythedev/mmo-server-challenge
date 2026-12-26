// Explicit access confirmation is separate from persistent party invitations.
export const MODES={
 public:{name:'Public',description:'Anyone nearby may compete for the catch. Invited helpers protect the owner.'},
 competitive:{name:'Competitive',description:'Everyone joining competes for the catch. Helper invitations are disabled.'},
 private:{name:'Private',description:'Only invited helpers or members of your original party may join. No intruders.'}
};
const uint=(n,max=0xffffffff)=>Number.isInteger(n)&&n>=0&&n<=max;
const id=n=>uint(n)&&n>0;
const lineId=n=>Number.isSafeInteger(n)&&n>0;
export const validMode=m=>typeof m==='string'&&Object.hasOwn(MODES,m);
export const fightMode=f=>validMode(f?.access)?f.access:'public';
export function castCommand(mode,boss=0,hunt=null){
 if(!validMode(mode))return null;
 if(hunt&&boss)return null;
 if(hunt&&(!id(hunt.hunt?.species)||hunt.hunt.species>255||!uint(hunt.window)))return null;
 if(boss&&(!id(boss)||boss>255))return null;
 const target=hunt?{species:hunt.hunt.species,window:hunt.window}:boss?{boss}:{};
 return mode==='public'?{op:hunt?'cast_roamer':boss?'cast_boss':'cast',args:target}:{op:'cast_access',args:{mode,...target}};
}
export function validLineAccess(m){
 if(!m||!id(m.target)||!uint(m.request)||![0,2,3].includes(m.role)||typeof m.reason!=='string'||m.reason.length>200||
 !uint(m.slots,5)||!uint(m.reserved,4)||m.slots+m.reserved>5)return false;
 if(m.line===null)return m.mode===null&&m.role===0&&m.slots===0&&m.reserved===0;
 return lineId(m.line)&&validMode(m.mode)&&m.slots>=1&&
 (m.mode!=='competitive'||m.role!==2&&m.reserved===0)&&(m.mode!=='private'||m.role!==3);
}
export function joinCommand(m){
 if(!validLineAccess(m)||!m.role||m.line===null)return null;
 return {op:'join_access',args:{target:m.target,line:m.line,role:m.role}};
}
export function helperCommand(m){
 if(!m||!id(m.owner))return null;
 if(m.line===undefined&&m.mode===undefined)return {op:'join',args:{target:m.owner}};
 if(!lineId(m.line)||!validMode(m.mode)||m.mode==='competitive')return null;
 return {op:'join_access',args:{target:m.owner,line:m.line,role:2}};
}
export function createEncounterUI($,send,nameFor,reachable,clock=()=>performance.now()){
 let mode='public',opened=false,request=0,pending=null,inspection=null,joining=null,active=null,feedback='',stamp='';
 function render(){
  if(!opened)return;
  const current=active?fightMode(active):null;
  $('encounter-mode').value=mode;
  $('encounter-description').textContent=MODES[mode].description;
  $('encounter-current').textContent=current?'Current line: '+MODES[current].name+' · Locked until the encounter ends.':'Selected for your next cast.';
  const r=inspection,near=r?reachable(r.target):false;
  const key=JSON.stringify([r,near,!!pending,!!joining,current,feedback]);
  if(key===stamp)return;stamp=key;
  $('line-inspection').hidden=!r&&!pending&&!joining&&!feedback;
  $('line-inspection-name').textContent=r?nameFor(r.target)+' · '+(r.mode?MODES[r.mode].name+' line':'Line unavailable'):'Inspect a nearby line';
  $('line-inspection-details').textContent=r?.line?r.slots+' / 5 anglers · '+r.reserved+' reserved helper slots · '+r.reason:r?.reason??'';
  $('line-inspection-join').textContent=r?.role===2?'Join as helper':'Compete for catch';
  $('line-inspection-join').hidden=!r?.role;
  $('line-inspection-join').disabled=!r?.role||!near||!!active||!!pending||!!joining;
  $('line-inspection-feedback').textContent=feedback;
 }
 function setMode(next){if(!validMode(next))return false;mode=next;render();return true;}
 function inspect(target){
  if(!opened||active||!id(target)||!reachable(target)||pending||joining)return false;
  request=(request+1)>>>0;inspection=null;pending={target,request,at:clock()};feedback='Reading encounter access…';render();
  send('inspect_line',{target,request});return true;
 }
 function receive(m){
  if(!pending||!validLineAccess(m)||m.request!==pending.request||m.target!==pending.target)return false;
  pending=null;inspection=m;feedback='';render();return true;
 }
 function submit(command){
  if(!command||active||joining||!reachable(command.args.target))return false;
  joining={at:clock()};feedback='Requesting to join…';render();send(command.op,command.args);return true;
 }
 function join(){if(pending)return false;return submit(joinCommand(inspection));}
 function acceptInvite(m){return submit(helperCommand(m));}
 function fight(f){active=f;pending=null;inspection=null;joining=null;feedback='';render();}
 function notice(msg){
  if(!joining)return false;
  if(!msg.startsWith('Encounter:')&&!msg.startsWith('Boss challenge:')&&!msg.startsWith('Giant hunt:')&&!msg.startsWith('Stand still to join')&&!msg.startsWith('That line is gone'))return false;
  joining=null;inspection=null;feedback=msg;render();return true;
 }
 function update(){
  if(pending&&clock()-pending.at>=8000){pending=null;inspection=null;feedback='No inspection response. Inspect the line again.';}
  if(joining&&clock()-joining.at>=8000){joining=null;inspection=null;feedback='No join confirmation. Inspect again before retrying.';}
  render();
 }
 function close(){opened=false;pending=null;inspection=null;feedback='';stamp='';}
 function open(f=null){active=f;opened=true;stamp='';update();}
 function reset(){close();mode='public';active=null;joining=null;}
 $('encounter-mode').onchange=()=>setMode($('encounter-mode').value);
 $('line-inspection-join').onclick=join;
 return {open,close,reset,mode:()=>mode,setMode,inspect,receive,join,acceptInvite,fight,notice,tick:update};
}
