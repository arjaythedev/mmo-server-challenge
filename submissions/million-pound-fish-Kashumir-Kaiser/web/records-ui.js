// On-demand account records; no background polling.
import rules from './collections.json' with {type:'json'};
import {SPECIES,HABITATS,speciesById} from './fish-visuals.js';
export const COLLECTIONS=rules.collections;
const U32=0xffffffff,MAX_WEIGHT=1000000;
const ids=HABITATS.map((_,region)=>SPECIES.filter(s=>s.region===region).map(s=>s.id));
const integer=(n,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
export function trophyTarget(s){
  if(s.min===s.max)return s.max;
  const max=s.region===0?10+(s.max-9)*10-1:s.max;
  return Math.ceil(max*rules.trophy_percent/100);
}
export function specimenMilestones(row){
  const s=speciesById(row[0]),[,landed,best]=row;
  if(!s)return [];
  const out=[];
  if(landed)out.push('First specimen');
  if(landed>=rules.repeat_milestones[0])out.push('Practiced angler');
  if(landed>=rules.repeat_milestones[1])out.push('Species master');
  if(landed&&best>=trophyTarget(s))out.push('Trophy specimen');
  return out;
}
export function validRecords(m){
  if(!m||!integer(m.request,U32)||!integer(m.region,5)||!Array.isArray(m.rows)||m.rows.length!==ids[m.region].length||!Array.isArray(m.counts)||m.counts.length!==7||!m.counts.every((n,i)=>integer(n,COLLECTIONS[i].required))||!integer(m.claimed,127))return false;
  if(m.counts.slice(0,6).reduce((a,b)=>a+b,0)!==m.counts[6]||COLLECTIONS.some(c=>(m.claimed&(1<<c.id))&&m.counts[c.id]<c.required))return false;
  if(!m.rows.every((r,i)=>Array.isArray(r)&&r.length===6&&r[0]===ids[m.region][i]&&integer(r[1],U32)&&integer(r[2],MAX_WEIGHT)&&integer(r[3],U32)&&integer(r[4],MAX_WEIGHT)&&integer(r[5])&&Boolean(r[1])===Boolean(r[2])&&Boolean(r[3])===Boolean(r[4])&&(r[1]?r[5]>=r[2]:r[5]===0)))return false;
  if(m.rows.filter(r=>r[1]>0).length!==m.counts[m.region])return false;
  const s=m.summary;
  return Array.isArray(s)&&s.length===5&&integer(s[0])&&integer(s[1],MAX_WEIGHT)&&integer(s[2])&&integer(s[3],MAX_WEIGHT)&&integer(s[4])&&Boolean(s[0])===Boolean(s[1])&&Boolean(s[2])===Boolean(s[3])&&(s[0]?s[4]>=s[1]:s[4]===0);
}
export function collectionState(m,c,licensed=true){
  const count=m?.counts?.[c.id]??0,claimed=Boolean((m?.claimed??0)&(1<<c.id));
  return {count,claimed,complete:count===c.required,ready:!!m&&licensed&&!claimed&&count===c.required};
}
const lb=n=>n?n.toLocaleString()+' lb':'—';
export function createRecordsUI($,send,canClaim=()=>true,clock=()=>performance.now()){
  let active=false,region=0,request=0,pending=null,snapshot=null,stamp='';
  const selector=$('record-habitat');
  selector.replaceChildren(...HABITATS.map((name,i)=>{const o=document.createElement('option');o.value=String(i);o.textContent=name;return o;}));selector.value='0';
  function render(){
    const allowed=!!canClaim();
    const key=JSON.stringify([region,snapshot,!!pending,allowed]);if(key===stamp)return;stamp=key;
    const s=snapshot?.summary;
    $('record-personal').textContent=s?s[0].toLocaleString():'—';
    $('record-best').textContent=s?lb(s[1]):'—';
    $('record-assists').textContent=s?s[2].toLocaleString():'—';
    $('record-crew-best').textContent=s?lb(s[3]):'—';
    $('record-weight').textContent=s?'Total personal landed weight: '+s[4].toLocaleString()+' lb':'';
    $('record-list').replaceChildren(...(snapshot?.rows??[]).map(row=>{
      const [id,count,best,assists,crewBest,weight]=row,fish=speciesById(id),card=document.createElement('article'),title=document.createElement('strong'),detail=document.createElement('p'),milestone=document.createElement('small');
      card.className='fitting-card record-card';card.dataset.trophy=String(count>0&&best>=trophyTarget(fish));
      title.textContent=count||assists?fish.name:'Unrecorded specimen #'+id;
      detail.textContent='Landed '+count.toLocaleString()+' · Best '+lb(best)+' · Invited assists '+assists.toLocaleString()+' · Crew best '+lb(crewBest)+(count?' · Total '+weight.toLocaleString()+' lb':'');
      const achievements=specimenMilestones(row);
      milestone.textContent=achievements.length?achievements.join(' · ')+' · Next count goal: '+(count<5?'5 catches':count<10?'10 catches':'complete')+(best<trophyTarget(fish)?' · Trophy target '+lb(trophyTarget(fish)):''):'Land a qualifying personal specimen to begin its record.';
      card.append(title,detail,milestone);return card;
    }));
    $('collection-list').replaceChildren(...COLLECTIONS.map(c=>{
      const st=collectionState(snapshot,c,allowed),card=document.createElement('article'),title=document.createElement('strong'),detail=document.createElement('small'),button=document.createElement('button');
      card.className='fitting-card collection-card';card.dataset.complete=String(st.complete);
      title.textContent=c.name+' · '+st.count+' / '+c.required;
      detail.textContent=c.coins.toLocaleString()+' coins + '+c.materials+' materials · '+(st.claimed?'Claimed':st.complete?'Complete':'Collect qualifying personal specimens');
      button.type='button';button.textContent=st.claimed?'Claimed':'Claim reward';button.disabled=!!pending||!st.ready;button.onclick=()=>claim(c.id);
      card.append(title,detail,button);return card;
    }));
    $('record-refresh').disabled=!!pending;
  }
  function load(next=region){
    if(!active||!integer(next,5))return false;
    region=next;selector.value=String(region);snapshot=null;request=(request+1)>>>0;
    pending={request,at:clock()};$('record-feedback').textContent='Reading account records…';render();
    send('atlas_records',{region,request});return true;
  }
  function claim(id){
    if(!active||pending||!integer(id,6)||!collectionState(snapshot,COLLECTIONS[id],!!canClaim()).ready)return false;
    request=(request+1)>>>0;pending={request,at:clock()};$('record-feedback').textContent='Claiming collection reward…';render();
    send('claim_collection',{collection:id,region,request});return true;
  }
  function receive(m){
    if(!active||!pending||m?.request!==pending.request||m.region!==region||!validRecords(m))return false;
    snapshot=m;pending=null;$('record-feedback').textContent='Account records up to date.';render();return true;
  }
  function notice(message){if(active&&message.startsWith('Atlas:'))$('record-feedback').textContent=message.slice(6).trim();}
  function tick(now=clock()){
    if(!active)return;
    if(pending&&now-pending.at>8000){pending=null;$('record-feedback').textContent='No confirmation. Refresh records before retrying.';snapshot=null;}
    render();
  }
  function close(){active=false;pending=null;snapshot=null;stamp='';}
  function reset(){close();region=0;selector.value='0';$('record-feedback').textContent='';render();}
  selector.onchange=()=>load(Number(selector.value));$('record-refresh').onclick=()=>{if(!pending)load();};
  return {open(){active=true;load();},close,refresh(){if(active)load();},receive,claim,notice,tick,reset};
}
