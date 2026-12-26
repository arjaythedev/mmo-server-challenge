import {progressionReady} from './progression-gate.js';
import data from './skiff.json' with {type:'json'};
export const SKIFF_ITEMS=data;
export const skiffById=id=>SKIFF_ITEMS[id-1]?.id===id?SKIFF_ITEMS[id-1]:null;
export function validSkiff(r){
  if(!Array.isArray(r)||r.length!==4||!Number.isInteger(r[0])||r[0]<0||r[0]>127||!Number.isInteger(r[3])||r[3]<0||r[3]>0xffffffff)return false;
  return [0,1].every(slot=>{const id=r[slot+1],d=skiffById(id);return id===0||d?.slot===slot&&!!(r[0]&(1<<(id-1)));});
}
export function skiffState(inventory,record,item){
  const known=validSkiff(record),owned=known&&!!(record[0]&(1<<(item.id-1))),equipped=known&&record[item.slot+1]===item.id;
  const access=!!progressionReady(inventory)&&inventory.ferry_ticket==null;
  const rank=(inventory?.kit?.[3]??0)>=item.min_rank;
  const affordable=!!inventory&&inventory.cash>=item.coins&&inventory.material>=item.materials;
  return {owned,equipped,access,rank,affordable,canBuy:known&&!owned&&access&&rank&&affordable,canEquip:known&&owned&&!equipped&&access};
}
export function createSkiffUI($,send,clock=()=>performance.now()){
  let inventory=null,record=null,pending=null,stamp='',summaryStamp='';
  function summary(){
    const utility=skiffById(record?.[1]),trim=skiffById(record?.[2]),text='Utility: '+(utility?.name??'Standard skiff')+' · Paint: '+(trim?.name??'Natural timber');
    const next=text+(utility?' · '+utility.description:'');if(next!==summaryStamp){summaryStamp=next;$('skiff-summary').textContent=next;}
  }
  function request(op,slot,id){
    if(!record||pending||!progressionReady(inventory)||inventory.ferry_ticket!=null)return false;
    pending={op,slot,id,revision:record[3],at:clock()};$('skiff-feedback').textContent='Requesting skiff transaction…';
    const args=op==='buy_skiff_item'?{item:id,revision:record[3]}:{slot,item:id,revision:record[3]};
    render();send(op,args);return true;
  }
  function render(){
    summary();
    const next=JSON.stringify([record,progressionReady(inventory),inventory?.kit?.[3],inventory?.cash,inventory?.material,inventory?.ferry_ticket,!!pending]);if(next===stamp)return;stamp=next;
    $('skiff-list').replaceChildren(...[0,1].map(slot=>{
      const section=document.createElement('section'),heading=document.createElement('h4'),remove=document.createElement('button');
      section.className='tackle-slot';heading.textContent=slot===0?'Utility module · one active':'Hull paint · cosmetic';section.append(heading);
      remove.type='button';remove.textContent=slot===0?'Remove utility':'Restore natural timber';remove.disabled=!record?.[slot+1]||!!pending||!progressionReady(inventory)||inventory.ferry_ticket!=null;
      remove.onclick=()=>{if(!remove.disabled)request('equip_skiff_item',slot,0);};section.append(remove);
      for(const d of SKIFF_ITEMS.filter(d=>d.slot===slot)){
        const s=skiffState(inventory,record,d),card=document.createElement('article'),title=document.createElement('strong'),desc=document.createElement('p'),requirements=document.createElement('small'),btn=document.createElement('button');
        card.className='fitting-card tackle-card';card.dataset.rarity=d.rarity.toLowerCase();card.dataset.state=s.equipped?'equipped':s.owned?'owned':'locked';
        title.textContent=d.name;if(d.color)title.style.color=d.color;desc.textContent=d.description;
        requirements.textContent=s.owned?(s.equipped?'Installed':'Owned · install at any market'):[d.coins+' coins'+(d.materials?' + '+d.materials+' materials':''),'Rank '+(d.min_rank+1),!record?'Synchronizing skiff':!s.access?'First-catch tutorial and no pending ferry ticket required':!s.rank?'Cultivation locked':!s.affordable?'Insufficient supplies':'Ready to purchase'].join(' · ');
        btn.type='button';btn.textContent=s.equipped?'Installed':s.owned?'Install':'Purchase';btn.disabled=!!pending||!(s.canBuy||s.canEquip);
        btn.onclick=()=>{if(!btn.disabled)request(s.owned?'equip_skiff_item':'buy_skiff_item',slot,d.id);};
        card.append(title,desc,requirements,btn);section.append(card);
      }
      return section;
    }));
  }
  function receive(r){
    if(!validSkiff(r)||record&&r[3]<record[3])return false;
    if(pending&&r[3]>pending.revision){const ok=pending.op==='buy_skiff_item'?!!(r[0]&(1<<(pending.id-1))):r[pending.slot+1]===pending.id;pending=null;$('skiff-feedback').textContent=ok?'Skiff transaction confirmed.':'Loadout changed. Review before retrying.';}
    record=r;render();return true;
  }
  function receiveInventory(m){inventory=m;render();}
  function notice(t){if(!t.startsWith('Skiff:'))return;pending=null;$('skiff-feedback').textContent=t.slice(6).trim();render();}
  function tick(now=clock()){if(pending&&now-pending.at>8000){pending=null;$('skiff-feedback').textContent='No confirmation. Review before retrying.';render();}}
  function reset(){inventory=null;record=null;pending=null;stamp='';summaryStamp='';$('skiff-feedback').textContent='';render();}
  function trimColor(){return skiffById(record?.[2])?.color??null;}
  return {receive,receiveInventory,render,notice,tick,reset,trimColor};
}
