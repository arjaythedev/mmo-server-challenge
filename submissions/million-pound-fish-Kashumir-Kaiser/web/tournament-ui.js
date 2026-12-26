// Regional tournament board: request-driven, bounded, no client-submitted scores.
export const CYCLE=30000,ENROLL_END=6000,FISH_END=24000,CAP=64,MIN_CATCHES=3,MAX_CATCHES=10;
export const PRIZES=[[120,4],[70,2],[40,1]];
export const FORMATS=[
 {name:'Biggest Catch',unit:'lb',description:'Your heaviest qualifying solo catch.'},
 {name:'Mass Harvest',unit:'lb',description:'Combined weight of your first ten qualifying solo catches.'},
 {name:'Precision Trial',unit:'points',description:'Sum of the three best average raw check-quality scores from your first ten clean solo catches.'}
];
const REGIONS=['Ternhaven','Dragonhook','Yin-Yang','Jade Current','Stormfang'];
const U32=0xffffffff,uint=(n,max=U32)=>Number.isInteger(n)&&n>=0&&n<=max;
export function schedule(region,tick){
 if(!uint(region,4)||!uint(tick))return null;
 const window=Math.floor(tick/CYCLE),elapsed=tick%CYCLE,phase=elapsed<ENROLL_END?0:elapsed<FISH_END?1:2;
 return {window,phase,format:(window+region)%3,seconds:Math.ceil(([ENROLL_END,FISH_END,CYCLE][phase]-elapsed)/20)};
}
export function validTournamentBoard(m){
 if(!m||!uint(m.region,4)||!uint(m.request)||!uint(m.window,Math.floor(U32/CYCLE))||!uint(m.phase,2)||typeof m.eligible!=='boolean'||!(m.message===null||typeof m.message==='string'&&m.message.length<=200))return false;
 const b=m.board;if(!b||!uint(b.entrants,CAP)||!uint(b.qualified,b.entrants)||!Array.isArray(b.leaders)||b.leaders.length!==Math.min(10,b.qualified))return false;
 const maxScore=(m.window+m.region)%3===2?450:U32;
 const row=r=>!!r&&uint(r.entrant,b.entrants)&&r.entrant>0&&uint(r.score,maxScore)&&uint(r.catches,MAX_CATCHES)&&uint(r.rank,b.qualified)&&(r.catches>=MIN_CATCHES?r.rank>0:r.rank===0)&&(r.catches>0?r.score>0:r.score===0);
 if(!b.leaders.every((r,i)=>row(r)&&r.rank===i+1&&(!i||b.leaders[i-1].score>=r.score))||new Set(b.leaders.map(r=>r.entrant)).size!==b.leaders.length)return false;
 if(b.personal!==null){
  const r=b.personal;if(!row(r)||typeof r.claimed!=='boolean'||r.claimed&&(m.phase!==2||b.qualified<3||r.rank<1||r.rank>3))return false;
  if(r.rank>0&&r.rank<=10){const l=b.leaders[r.rank-1];if(!l||l.entrant!==r.entrant||l.score!==r.score||l.catches!==r.catches)return false;}
 }
 return true;
}
export function actionState(m){
 if(!m)return {ready:false,claim:false,label:'Reading tournament'};
 const b=m.board,p=b.personal;
 if(m.phase===0){
  if(p)return {ready:false,claim:false,label:'Already enrolled'};
  if(!m.eligible)return {ready:false,claim:false,label:'Join the local association first'};
  if(b.entrants>=CAP)return {ready:false,claim:false,label:'Tournament full'};
  return {ready:true,claim:false,label:'Enroll for free'};
 }
 if(m.phase===1)return {ready:false,claim:false,label:p?'Competition in progress':'Enrollment closed'};
 if(!p)return {ready:false,claim:true,label:'Not enrolled'};
 if(p.claimed)return {ready:false,claim:true,label:'Prize claimed'};
 if(b.qualified<3)return {ready:false,claim:true,label:'Not enough qualified entrants'};
 if(p.rank<1||p.rank>3)return {ready:false,claim:true,label:'No podium prize'};
 return {ready:true,claim:true,label:'Claim place '+p.rank+' prize'};
}
export function createTournamentUI($,send,clock=()=>performance.now()){
 let region=null,tick=0,request=0,pending=null,board=null,stamp='',lastAsked=null,feedback='';
 const details=$('tournament-details');
 const visible=()=>region!==null&&details.open;
 function render(){
  if(!visible())return;
  const s=schedule(region,tick),b=board&&board.window===s.window&&board.phase===s.phase?board:null;
  const d=FORMATS[s.format],p=b?.board.personal,a=actionState(b);
  const clockLabel=['Enrollment closes','Fishing closes','Prizes expire'][s.phase]+' in '+Math.floor(s.seconds/60)+':'+String(s.seconds%60).padStart(2,'0');
  $('tournament-clock').textContent=clockLabel;
  const key=JSON.stringify([region,s.window,s.phase,b,!!pending,feedback]);
  if(key===stamp)return;stamp=key;
  $('tournament-title').textContent=REGIONS[region]+' · '+d.name;
  $('tournament-rules').textContent=d.description+' Minimum '+(region===0?50:200)+' lb per fish. At least three qualifying catches; maximum ten.';
  $('tournament-phase').textContent=['Enrollment','Competition','Claim period'][s.phase];
  $('tournament-entry-count').textContent=b?b.board.entrants+' / '+CAP+' enrolled · '+b.board.qualified+' qualified':'Awaiting board';
  $('tournament-personal').textContent=p?'Entrant #'+p.entrant+' · '+p.score.toLocaleString()+' '+d.unit+' · '+p.catches+' / '+MAX_CATCHES+' catches · '+(p.rank?'Place '+p.rank:'Not yet qualified'):'No entry in this event.';
  $('tournament-action').textContent=a.label;$('tournament-action').disabled=!!pending||!a.ready;
  $('tournament-refresh').disabled=!!pending;$('tournament-feedback').textContent=feedback;
  $('tournament-leaders').replaceChildren(...(b?.board.leaders??[]).map(r=>{
   const li=document.createElement('li');li.textContent='#'+r.rank+' · Entrant '+r.entrant+(r.entrant===p?.entrant?' (you)':'')+' · '+r.score.toLocaleString()+' '+d.unit+' · '+r.catches+' catches';return li;
  }));
 }
 function ask(op,args={}){
  if(!visible()||pending)return false;
  const s=schedule(region,tick);lastAsked=[s.window,s.phase];
  request=(request+1)>>>0;pending={request,at:clock()};
  feedback='Requesting tournament records…';render();send(op,{region,request,...args});return true;
 }
 function refresh(){return ask('tournament_board');}
 function activity(){
  if(!visible()||!board||pending)return false;
  const s=schedule(region,tick);if(board.window!==s.window||board.phase!==s.phase)return false;
  const a=actionState(board);return a.ready&&ask('tournament_entry',{window:board.window,claim:a.claim});
 }
 function receive(m){
  if(region===null||!pending||!validTournamentBoard(m)||m.region!==region||m.request!==pending.request)return false;
  pending=null;board=m;feedback=m.message??'Tournament records updated.';render();return true;
 }
 function update(t){
  if(!visible()||!uint(t))return;tick=t;
  if(pending&&clock()-pending.at>=8000){pending=null;board=null;feedback='No confirmation. Refresh before retrying.';}
  const s=schedule(region,tick);
  if(!pending&&(!lastAsked||lastAsked[0]!==s.window||lastAsked[1]!==s.phase))refresh();
  render();
 }
 function notice(msg){
  if(visible()&&msg.startsWith('Tournament:')){pending=null;board=null;feedback=msg.slice(11).trim();render();}
  else if(visible()&&msg.startsWith('Association: Chapter membership confirmed.'))refresh();
 }
 function close(){region=null;board=null;pending=null;lastAsked=null;stamp='';feedback='';}
 function open(r,t){close();if(!uint(r,4)||!uint(t))return;region=r;tick=t;if(visible())update(t);}
 details.ontoggle=()=>{if(visible()){lastAsked=null;update(tick);}};
 $('tournament-refresh').onclick=refresh;$('tournament-action').onclick=activity;
 return {open,close,reset:close,refresh,activity,receive,tick(t){if(region!==null&&uint(t)){tick=t;if(visible())update(t);}},notice};
}
