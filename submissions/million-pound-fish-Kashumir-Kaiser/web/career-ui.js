// Lifetime achievement progress and selected title are server-owned.
import goals from './career.json' with {type:'json'};
export const CAREER=goals;
const uint=(n,max=0xffffffff)=>Number.isInteger(n)&&n>=0&&n<=max;
const has=(mask,id)=>!!(mask&(1<<(id-1)));
export const careerTitle=id=>id===0?'None equipped':CAREER[id-1]?.title??null;
export function validCareer(m){
 if(!m||m.type!=='career_board'||!uint(m.request)||typeof m.licensed!=='boolean'||!uint(m.claimed,65535)||!uint(m.active,CAREER.length)||!uint(m.revision)||!Array.isArray(m.progress)||m.progress.length!==CAREER.length)return false;
 if(m.active&&!has(m.claimed,m.active))return false;
 // A claimed title remains valid if developer boss-only reset removes a prerequisite.
 return m.progress.every((n,i)=>uint(n,CAREER[i].goal));
}
export function careerState(m,id){
 const g=CAREER[id-1];if(!g)return null;
 const count=m?.progress[id-1]??0,claimed=has(m?.claimed??0,id);
 return {count,claimed,ready:!!m&&m.licensed&&!claimed&&count===g.goal,equipped:m?.active===id};
}
export function createCareerUI($,send,canWrite,clock=()=>performance.now()){
 let active=false,request=0,pending=null,board=null,title=0,feedback='',stamp='';
 function setTitle(id){
  if(!uint(id,CAREER.length))return false;
  title=id;$('career-active-title').textContent=careerTitle(id);
  $('career-hud-title').textContent=id?careerTitle(id):'';$('career-hud-title').hidden=id===0;
  return true;
 }
 function render(){
  if(!active)return;
  const writable=!!canWrite(),key=JSON.stringify([board,!!pending,writable,feedback]);if(key===stamp)return;stamp=key;
  $('career-count').textContent=board?CAREER.filter(g=>has(board.claimed,g.id)).length+' / '+CAREER.length+' titles claimed':'Reading career record';
  $('career-equipped').textContent=board?careerTitle(board.active):careerTitle(title);
  $('career-clear').disabled=!board?.active||!board.licensed||!writable||!!pending;
  $('career-refresh').disabled=!!pending;$('career-feedback').textContent=feedback;
  for(const g of CAREER){
   const st=careerState(board,g.id),id=g.id;
   $('career-progress-'+id).textContent=(board?st.count.toLocaleString():'—')+' / '+g.goal.toLocaleString()+(st.claimed?' · Claimed':st.ready?' · Ready':'');
   const meter=$('career-meter-'+id);meter.max=g.goal;meter.value=st.count;
   const button=$('career-action-'+id);
   button.textContent=st.equipped?'Equipped':st.claimed?'Equip title':'Claim reward';
   button.disabled=!board?.licensed||!writable||!!pending||st.equipped||!st.claimed&&!st.ready;
  }
 }
 function ask(op,args={}){
  if(!active||pending)return false;
  request=(request+1)>>>0;pending={request,at:clock()};feedback=op==='career_board'?'Reading career record…':'Updating distinction…';
  if(op==='career_board')board=null;
  render();send(op,{...args,request});return true;
 }
 function choose(id){
  if(!board?.licensed||!canWrite()||!uint(id,CAREER.length))return false;
  if(id===0)return board.active!==0&&ask('career_equip',{title:0,revision:board.revision});
  const st=careerState(board,id);
  if(st.equipped)return false;
  if(st.claimed)return ask('career_equip',{title:id,revision:board.revision});
  return st.ready&&ask('career_claim',{achievement:id});
 }
 function receive(m){
  if(!active||!pending||!validCareer(m)||m.request!==pending.request)return false;
  board=m;pending=null;setTitle(m.active);feedback='Career record synchronized.';render();return true;
 }
 function notice(msg){if(!active||!msg.startsWith('Career:'))return;feedback=msg.slice(7).trim();render();}
 function tick(now=clock()){
  if(!active)return;
  if(pending&&now-pending.at>=8000){pending=null;board=null;feedback='No confirmation. Refresh before retrying.';}
  render();
 }
 function close(){active=false;pending=null;board=null;stamp='';}
 for(const g of CAREER)$('career-action-'+g.id).onclick=()=>choose(g.id);
 $('career-clear').onclick=()=>choose(0);$('career-refresh').onclick=()=>ask('career_board');
 return {open(){close();active=true;ask('career_board');},close,reset(){close();setTitle(0);feedback='';},refresh:()=>ask('career_board'),setTitle,choose,receive,notice,tick};
}
