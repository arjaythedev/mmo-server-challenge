// The authoritative inventory and progression snapshots already contain all
// collection prerequisites. Only a successful server claim sets a seal.
import data from './mastery-collections.json' with {type:'json'};
import {SKILLS,skillGroup,learnedSkill,techniqueVisible} from './skill-catalog.js';
import {EVOLUTION_XP} from './progression-ui.js';
export const CODEX=data;
const groups=CODEX.map(g=>SKILLS.filter(s=>g.id===7||skillGroup(s)===g.id));
const uint=(n,max=0xffffffff)=>Number.isInteger(n)&&n>=0&&n<=max;
export function validSealMask(mask){return uint(mask,127)&&(!(mask&64)||(mask&63)===63);}
export function codexState(id,inventory,record,claimed){
 const g=CODEX[id-1],list=groups[id-1];if(!g||!validSealMask(claimed))return null;
 const learned=list.filter(s=>learnedSkill(inventory,s.id));
 const perfected=learned.filter(s=>(record?.technique_xp?.[s.id-1]??0)>=EVOLUTION_XP);
 const sealed=Boolean(claimed&(1<<(id-1)));
 const ready=perfected.length===g.required&&(id!==7||(claimed&63)===63)&&!sealed;
 const revealed=id<=4||id===7||list.some(s=>techniqueVisible(inventory,s))||sealed;
 return {learned:learned.length,perfected:perfected.length,sealed,ready,revealed};
}
export function validCollectionResult(m){
 return !!m&&m.type==='mastery_collection_result'&&uint(m.request)&&uint(m.collection,7)&&m.collection!==0&&validSealMask(m.claimed)&&typeof m.ok==='boolean'&&typeof m.message==='string'&&m.message.length<=120&&(!m.ok||Boolean(m.claimed&(1<<(m.collection-1))));
}
export function createMasteryCollectionsUI($,send,clock=()=>performance.now()){
 let active=false,claimed=0,request=0,pending=null,inventory=null,record=null,writable=false,dirty=true,feedback='';
 function render(){
  if(!active||!dirty)return;dirty=false;
  $('codex-seal-count').textContent=CODEX.filter(g=>claimed&(1<<(g.id-1))).length+' / '+CODEX.length+' seals';
  for(const g of CODEX){
   const st=codexState(g.id,inventory,record,claimed),id=g.id;
   $('codex-name-'+id).textContent=st.revealed?g.name:'Undiscovered lineage codex';
   $('codex-progress-'+id).textContent=st.perfected+' / '+g.required+' perfected · '+st.learned+' learned';
   $('codex-meter-'+id).value=st.perfected;
   $('codex-seal-'+id).textContent=st.sealed?g.seal:!st.revealed?'Recover its hidden teachings to reveal this seal.':id===7&&(claimed&63)!==63?'Claim all six school and lineage seals first.':'Seal reward: '+g.seal;
   const b=$('codex-claim-'+id);b.textContent=st.sealed?'Seal claimed':'Claim seal';
   b.disabled=!st.ready||!writable||!!pending;
  }
  $('codex-feedback').textContent=feedback;
 }
 function setClaimed(mask){
  if(!validSealMask(mask))return false;
  if(claimed!==mask){claimed=mask;dirty=true;render();}
  return true;
 }
 function update(inv,p,canClaim,now=clock()){
  if(!active)return;
  if(inventory!==inv||record!==p||writable!==!!canClaim){inventory=inv;record=p;writable=!!canClaim;dirty=true;}
  if(pending&&now-pending.at>=8000){pending=null;feedback='No confirmation. Reopen the skill tree or retry safely.';dirty=true;}
  render();
 }
 function claim(id){
  if(!active||pending||!writable||!uint(id,7)||id===0||!codexState(id,inventory,record,claimed)?.ready)return false;
  request=(request+1)>>>0;pending={request,id,at:clock()};feedback='Claiming collection seal…';dirty=true;render();
  send('claim_mastery_collection',{collection:id,request});return true;
 }
 function receive(m){
  if(!validCollectionResult(m)||!pending||m.request!==pending.request||m.collection!==pending.id)return false;
  pending=null;claimed=m.claimed;feedback=m.message;dirty=true;render();return true;
 }
 function close(){active=false;inventory=null;record=null;writable=false;}
 function reset(){close();claimed=0;pending=null;feedback='';dirty=true;}
 for(const g of CODEX)$('codex-claim-'+g.id).onclick=()=>claim(g.id);
 return {open(inv,p,canClaim){active=true;dirty=true;update(inv,p,canClaim);},close,reset,setClaimed,update,claim,receive};
}
