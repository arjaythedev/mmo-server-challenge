import {progressionReady} from './progression-gate.js';
// Personal chapter memberships, commission claims and provision exchange.
import rules from './associations.json' with {type:'json'};
import {supplyById,validStock,STOCK_MAX} from './supplies-ui.js';
export const CHAPTERS=rules.chapters,COMMISSIONS=rules.commissions;
const U32=0xffffffff,integer=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
export const associationWindow=tick=>Math.floor(tick/rules.window_ticks);
export const rivalFor=(region,window)=>CHAPTERS[region]?.rivals[(window%2+region)%2];
export const associationTitle=earned=>rules.tiers.reduce((name,t)=>earned>=t.required?t.name:name,rules.tiers[0].name);
export function validAssociation(m){
 return !!m&&integer(m.region,4)&&integer(m.request,U32)&&integer(m.window,associationWindow(U32))&&
 Array.isArray(m.standing)&&m.standing.length===5&&m.standing.every(n=>integer(n,99))&&
 Array.isArray(m.rows)&&m.rows.length===5&&m.rows.every(r=>Array.isArray(r)&&r.length===6&&
 integer(r[0],1)&&integer(r[1],rules.earned_cap)&&integer(r[2],rules.mark_cap)&&r[2]<=r[1]&&
 integer(r[3],COMMISSIONS[0].goal)&&integer(r[4],COMMISSIONS[1].goal)&&integer(r[5],3)&&
 (r[0]===1||r.every(n=>n===0)))&&validRival(m);
}
export function validRival(m){
 const r=m.rival,d=rivalFor(m.region,m.window);
 return !!d&&Array.isArray(r)&&r.length===4&&integer(r[0],3)&&integer(r[1],U32)&&r[2]===d.weight&&integer(r[3],65535)&&
 (r[0]===0?r[1]===0:r[0]===1?r[1]<=r[2]:r[1]>r[2])&&(r[0]===0||m.rows[m.region][0]===1);
}
export function rivalState(board,inventory){
 if(!board)return {ready:false,reason:'Reading challenge…'};
 const row=board.rows[board.region],r=board.rival,d=rivalFor(board.region,board.window);
 const reason=!row[0]?'Join the chapter first':!progressionReady(inventory)?'First-catch tutorial required':r[0]===3?'Record defeated and reward claimed':r[0]===2?(row[2]+d.reward>rules.mark_cap?'Spend some contribution marks first':'Ready to claim'):r[0]===1?'Land a heavier qualifying fish':'Ready to challenge';
 return {ready:reason==='Ready to claim'||reason==='Ready to challenge',claim:r[0]===2,reason};
}
export function joinState(board,inventory){
 if(!board)return {ready:false,reason:'Reading chapter…'};
 const row=board.rows[board.region];
 const reason=row[0]?'Already a member':!progressionReady(inventory)?'Earn the first-catch tutorial':board.standing[board.region]<rules.join_standing?'Earn 3 local standing':'Free enrollment';
 return {ready:!row[0]&&!!progressionReady(inventory)&&board.standing[board.region]>=rules.join_standing,reason};
}
export function commissionState(board,c,inventory){
 if(!board)return {ready:false,count:0,reason:'Reading chapter…'};
 const row=board.rows[board.region],count=row[3+c.id],claimed=!!(row[5]&(1<<c.id));
 const reason=!row[0]?'Join the chapter first':!progressionReady(inventory)?'First-catch tutorial required':claimed?'Claimed this window; progress carries over':count<c.goal?'Complete the objective':row[2]+c.reward>rules.mark_cap?'Spend some contribution marks first':'Ready to claim';
 return {ready:!!row[0]&&!!progressionReady(inventory)&&!claimed&&count>=c.goal&&row[2]+c.reward<=rules.mark_cap,count,reason};
}
export function packState(board,p,inventory,stock){
 if(!board)return {ready:false,reason:'Reading chapter…'};
 const row=board.rows[board.region],item=supplyById(p.item);
 const reason=!row[0]?'Join the chapter first':!progressionReady(inventory)?'First-catch tutorial required':row[1]<p.required?'Requires '+p.required+' lifetime contribution':row[2]<p.cost?'Not enough contribution marks':(inventory.kit?.[3]??0)<item.min_rank?'Requires cultivation rank '+(item.min_rank+1):!validStock(stock)?'Synchronizing supply stock':stock.stock[p.item-1]+p.quantity>STOCK_MAX?'Supply stack is full':'Ready to exchange';
 return {ready:reason==='Ready to exchange',reason};
}
export function createAssociationUI($,send,clock=()=>performance.now()){
 let active=false,region=0,tick=0,board=null,inventory=null,stock=null,request=0,pending=null,lastWindow=-1,dirty=false,stamp='';
 function render(){
  if(!active)return;
  const chapter=CHAPTERS[region],row=board?.rows[region],key=JSON.stringify([region,board,progressionReady(inventory),inventory?.kit?.[3],stock,!!pending]);
  if(key===stamp)return;stamp=key;
  $('association-name').textContent=chapter.name;
  $('association-description').textContent=chapter.description;
  $('association-rank').textContent=row?.[0]?associationTitle(row[1])+' · '+row[1].toLocaleString()+' lifetime contribution':'Not enrolled';
  $('association-marks').textContent=row?row[2]+' / '+rules.mark_cap+' marks':'—';
  $('association-chapters').textContent=board?CHAPTERS.map((c,i)=>c.name+': '+(board.rows[i][0]?associationTitle(board.rows[i][1]):'Visitor')).join(' · '):'';
  const join=joinState(board,inventory);$('association-join').disabled=!!pending||!join.ready;$('association-join').textContent=join.reason==='Free enrollment'?'Join association':join.reason;
  $('association-commissions').replaceChildren(...COMMISSIONS.map(c=>{
   const st=commissionState(board,c,inventory),card=document.createElement('article'),name=document.createElement('strong'),desc=document.createElement('p'),detail=document.createElement('small'),button=document.createElement('button');
   card.className='fitting-card association-card';card.dataset.ready=String(st.ready);
   name.textContent=c.name+' · '+st.count+' / '+c.goal;
   desc.textContent=(c.id===0?'Personally land':'Successfully assist the owner as invited crew on')+' '+c.goal+' qualifying '+(region===0?'starter':'local')+' fish of at least '+chapter.min_weight+' lb.';
   detail.textContent='+'+c.reward+' lifetime contribution and spendable marks · '+st.reason;
   button.type='button';button.textContent='Claim contribution';button.disabled=!!pending||!st.ready;button.onclick=()=>claim(c.id);
   card.append(name,desc,detail,button);return card;
  }));
  $('association-packs').replaceChildren(...chapter.packs.map(p=>{
   const st=packState(board,p,inventory,stock),item=supplyById(p.item),card=document.createElement('article'),name=document.createElement('strong'),detail=document.createElement('small'),button=document.createElement('button');
   card.className='fitting-card association-card';card.dataset.ready=String(st.ready);
   name.textContent=p.name+' · '+item.name+' ×'+p.quantity;
   detail.textContent=p.cost+' marks · '+associationTitle(p.required)+' · '+st.reason;
   button.type='button';button.textContent='Exchange marks';button.disabled=!!pending||!st.ready;button.onclick=()=>exchange(p.id);
   card.append(name,detail,button);return card;
  }));
  const d=rivalFor(region,board?.window??associationWindow(tick)),r=board?.rival,st=rivalState(board,inventory);
  $('association-rival-name').textContent=d.name+' · '+d.title;
  $('association-rival-record').textContent='Record '+d.weight.toLocaleString()+' lb · Your best '+(r?.[1]??0).toLocaleString()+' lb · Lifetime wins '+(r?.[3]??0);
  $('association-rival-detail').textContent='+'+d.reward+' marks on victory · '+st.reason;
  $('association-rival-action').textContent=st.claim?'Claim rival victory':r?.[0]===3?'Victory claimed':r?.[0]===1?'Challenge active':'Accept challenge';
  $('association-rival-action').disabled=!!pending||!st.ready;
  $('association-refresh').disabled=!!pending;
 }
 function ask(op,args={},message='Reading chapter…'){
  if(!active||pending)return false;
  request=(request+1)>>>0;pending={request,at:clock()};$('association-feedback').textContent=message;render();
  send(op,{...args,region,request});return true;
 }
 function refresh(){if(!active)return false;if(pending){dirty=true;return false;}lastWindow=Math.max(lastWindow,associationWindow(tick));return ask('association_board');}
 function join(){if(!joinState(board,inventory).ready)return false;return ask('join_association',{},'Enrolling…');}
 function claim(kind){const c=COMMISSIONS[kind];if(!c||!commissionState(board,c,inventory).ready)return false;return ask('claim_association',{kind,window:board.window},'Claiming contribution…');}
 function challenge(){const st=rivalState(board,inventory);if(!st.ready)return false;return ask('rival_challenge',{window:board.window,claim:st.claim},st.claim?'Claiming rival victory…':'Accepting rival challenge…');}
 function exchange(id){const p=CHAPTERS[region]?.packs.find(p=>p.id===id);if(!p||!packState(board,p,inventory,stock).ready)return false;return ask('exchange_association',{pack:id,revision:stock.revision},'Exchanging marks…');}
 function receive(m){
  if(!active||!pending||m?.request!==pending.request||m.region!==region||!validAssociation(m))return false;
  board=m;pending=null;lastWindow=Math.max(lastWindow,m.window);$('association-feedback').textContent='Chapter records updated.';render();
  return true;
 }
 function notice(message){
  if(!active||!message.startsWith('Association:'))return;
  $('association-feedback').textContent=message.slice(12).trim();
  // Valid market mutations send their snapshot before the notice.
  // A rejected location may only send a notice: invalidate until refreshed.
  if(pending){pending=null;board=null;dirty=false;render();}
 }
 function update(t){
  if(!active)return;tick=t;
  const seconds=Math.ceil((rules.window_ticks-t%rules.window_ticks)/20);
  const label='Claim window resets in '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  if($('association-clock').textContent!==label)$('association-clock').textContent=label;
  if(pending&&clock()-pending.at>8000){pending=null;board=null;dirty=false;$('association-feedback').textContent='No confirmation. Refresh chapter before retrying.';render();}
  if(!pending&&(dirty||associationWindow(t)>lastWindow)){dirty=false;refresh();}
 }
 function close(){active=false;board=null;pending=null;dirty=false;stamp='';}
 function open(r,m,t){close();if(!CHAPTERS[r])return;active=true;region=r;inventory=m;tick=t;lastWindow=-1;refresh();update(t);}
 $('association-join').onclick=join;$('association-refresh').onclick=refresh;$('association-rival-action').onclick=challenge;
 return {open,close,refresh,join,claim,exchange,challenge,receive,notice,tick:update,
  reset(){close();stock=null;inventory=null;},
  inventory(m){inventory=m;render();},
  supplies(s){if(!validStock(s)||stock&&s.revision<stock.revision)return false;stock=s;render();return true;}
 };
}
