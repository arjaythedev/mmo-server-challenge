// Server-owned party charters and one-time account rewards.
import data from './crew-contracts.json' with {type:'json'};
import {BALANCE} from './balance.js';
const phaseCount=d=>d.species===17?BALANCE.leviathan_pulls.length:3;
export const CONTRACTS=data;
const U32=0xffffffff,ALL=(1<<CONTRACTS.length)-1;
const uint=(n,max=U32)=>Number.isInteger(n)&&n>=0&&n<=max;
const positive=n=>uint(n)&&n>0;
export const contractById=id=>uint(id,CONTRACTS.length)&&id>0&&CONTRACTS[id-1]?.id===id?CONTRACTS[id-1]:null;
export function rewardState(m,id){
 if(!m||!contractById(id))return 'unknown';
 const bit=1<<(id-1);return m.masks[1]&bit?'claimed':m.masks[0]&bit?'ready':'unearned';
}
export function validContractBoard(m){
 if(!m||m.type!=='contract_board'||!uint(m.request)||!uint(m.party)||!uint(m.revision)||typeof m.leader!=='boolean'||typeof m.licensed!=='boolean'||
 !uint(m.members,5)||!uint(m.signers,m.members)||typeof m.signed!=='boolean'||!(m.message===null||typeof m.message==='string'&&m.message.length<=200)||
 !Array.isArray(m.masks)||m.masks.length!==2||!m.masks.every(n=>uint(n,ALL))||(m.masks[0]&m.masks[1]))return false;
 if(m.party===0&&(m.revision!==0||m.members!==0||m.leader)||m.party>0&&(!positive(m.revision)||m.members===0))return false;
 if(m.offer===null)return !m.signed&&m.signers===0;
 const o=m.offer;
 return !!o&&m.party>0&&m.members>=2&&o.party===m.party&&o.revision===m.revision&&positive(o.nonce)&&!!contractById(o.contract)&&(!m.signed||m.signers>0);
}
export function validRun(f){
 const r=f?.contract_run,d=Array.isArray(r)&&r.length===3&&contractById(r[0]);
 return !!d&&f.access==='private'&&!f.duel&&Number.isSafeInteger(f.line)&&f.line>0&&d.species===f.species&&uint(r[1],(1<<phaseCount(d))-1)&&typeof r[2]==='boolean';
}
const identity=(a,b)=>a&&b&&a.party===b.party&&a.revision===b.revision;
export function createContractUI($,send,clock=()=>performance.now()){
 let opened=false,board=null,party=null,selected=1,request=0,pending=null,nextAsk=0,dirty=true,feedback='',stamp='',active=null,earned=null;
 const details=$('contract-details'),visible=()=>opened&&details.open;
 const choice=$('contract-select');
 choice.replaceChildren(...CONTRACTS.map(d=>{const o=document.createElement('option');o.value=String(d.id);o.textContent=d.title;return o;}));
 choice.value='1';
 function render(){
  if(!visible())return;
  const b=board,d=contractById(selected),offer=b?.offer,ready=rewardState(b,selected);
  const blocked=!b||!!pending||dirty||clock()<nextAsk||!!active;
  const key=JSON.stringify([b,selected,blocked,feedback]);if(key===stamp)return;stamp=key;
  choice.value=String(selected);
  $('contract-target').textContent=d.target+' · All '+phaseCount(d)+' phases · '+(d.combo?'Crew resonance required':'No resonance requirement');
  $('contract-reward').textContent=d.coins.toLocaleString()+' coins + '+d.materials+' materials per qualified signer · '+({unknown:'Awaiting records',claimed:'Already claimed',ready:'Ready to claim',unearned:'Not earned'}[ready]);
  $('contract-current').textContent=!b?'Awaiting charter':!b.party?'Create or join a party':offer?contractById(offer.contract).title+' · '+b.signers+'/'+b.members+' signed · '+(b.signed?'You signed':'Not signed'):'No active charter';
  $('contract-publish').textContent=offer?'Replace charter':'Publish and sign';
  $('contract-publish').disabled=blocked||!b?.leader||!b?.licensed||b.members<2;
  $('contract-close').disabled=blocked||!b?.leader||!offer;
  $('contract-sign').textContent=b?.signed?'Withdraw signature':'Sign active charter';
  $('contract-sign').disabled=blocked||!offer||(!b?.signed&&!b?.licensed);
  $('contract-claim').disabled=blocked||ready!=='ready';
  $('contract-refresh').disabled=!!pending||clock()<nextAsk;
  $('contract-feedback').textContent=feedback;
  const count=n=>CONTRACTS.filter(d=>n&(1<<(d.id-1))).length;
  $('contract-completed').textContent=b?count(b.masks[1])+' / '+CONTRACTS.length+' claimed · '+count(b.masks[0])+' ready':'Personal rewards remain claimable after leaving a party.';
 }
 function ask(op,args={}){
  if(!visible()||pending||clock()<nextAsk||op!=='contract_board'&&active)return false;
  request=(request+1)>>>0;pending={request,at:clock()};nextAsk=clock()+1100;dirty=false;feedback='Requesting charter…';render();
  send(op,{request,...args});return true;
 }
 const refresh=()=>ask('contract_board');
 function publish(close=false){
  if(!board||dirty||!board.leader||!board.party||close&&!board.offer||!close&&(!board.licensed||board.members<2))return false;
  return ask('contract_publish',{party:board.party,revision:board.revision,previous:board.offer?.nonce??0,contract:close?0:selected});
 }
 function sign(){
  if(!board||dirty||!board.offer||!board.signed&&!board.licensed)return false;
  return ask('contract_sign',{party:board.party,revision:board.revision,nonce:board.offer.nonce,accept:!board.signed});
 }
 function claim(){return !!board&&!dirty&&rewardState(board,selected)==='ready'&&ask('contract_claim',{contract:selected});}
 function select(id){if(!contractById(id))return false;selected=id;render();return true;}
 function receive(m){
  if(!pending||!validContractBoard(m)||m.request!==pending.request)return false;
  pending=null;
  if(party&&!identity(party,m)){board=null;dirty=true;feedback='Party changed. Refreshing charter.';}
  else{board=m;party={party:m.party,revision:m.revision};feedback=m.message??'Charter synchronized.';}
  render();return true;
 }
 function setParty(m){
  if(!m||!uint(m.party)||!uint(m.revision))return false;
  const next={party:m.party,revision:m.revision};
  if(identity(party,next))return false;
  party=next;board=null;dirty=true;feedback='Party changed. Charter must be synchronized.';render();return true;
 }
 function changed(m){
  if(!identity(party,m))return false;
  dirty=true;feedback='Charter updated by your party.';render();return true;
 }
 function begin(f){
  if(active?.line!==f?.line)earned=null;
  active=f;
  const valid=validRun(f);
  $('contract-run').hidden=!valid;
  if(valid){
   const [id,phases,combo]=f.contract_run,d=contractById(id);
   $('contract-run').textContent=d.title+' · Your phases '+Array.from({length:phaseCount(d)},(_,i)=>1<<i).filter(b=>phases&b).length+'/'+phaseCount(d)+(d.combo?' · Resonance '+(combo?'done':'needed'):'');
  }else $('contract-run').textContent='';
  render();
 }
 function reward(m){
  if(!validRun(active)||m?.type!=='contract_earned'||m.line!==active.line||m.contract!==active.contract_run[0]||earned)return false;
  earned=contractById(m.contract).title;
  if(board&&rewardState(board,m.contract)!=='claimed'){board={...board,masks:[board.masks[0]|(1<<(m.contract-1)),board.masks[1]]};}
  dirty=true;feedback='Contract earned. Claim in P after landing.';render();return true;
 }
 function finish(){
  const result=earned;active=null;earned=null;$('contract-run').hidden=true;$('contract-run').textContent='';render();return result;
 }
 function update(){
  if(pending&&clock()-pending.at>=8000){pending=null;board=null;dirty=false;feedback='No confirmation. Refresh before retrying.';}
  if(visible()&&dirty&&!pending)refresh();
  render();
 }
 function notice(msg){if(visible()&&msg.startsWith('Contract:')){pending=null;board=null;dirty=false;feedback=msg.slice(9).trim();render();}}
 function open(){opened=true;dirty=true;stamp='';update();}
 function close(){opened=false;pending=null;board=null;dirty=true;stamp='';}
 function reset(){close();party=null;selected=1;nextAsk=0;feedback='';finish();}
 details.ontoggle=()=>{if(visible()){dirty=true;update();}};
 choice.onchange=()=>select(Number(choice.value));
 $('contract-publish').onclick=()=>publish(false);$('contract-close').onclick=()=>publish(true);
 $('contract-sign').onclick=sign;$('contract-claim').onclick=claim;$('contract-refresh').onclick=refresh;
 return {open,close,reset,tick:update,select,refresh,publish,sign,claim,receive,setParty,changed,begin,reward,finish,notice};
}
