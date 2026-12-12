// Seasonal rankings are requested only while their social-panel section is open.
export const SEASON_TICKS=180000;
export const CATEGORIES={
 biggest:{name:'Heaviest solo catch',unit:'lb',cap:256,limit:30,description:'Heaviest of your first 30 qualifying solo catches this season.'},
 weight:{name:'Total solo catch weight',unit:'lb',cap:256,limit:30,description:'Total weight of your first 30 qualifying solo catches this season.'},
 circuit:{name:'Tournament circuit',unit:'points',cap:256,limit:6,description:'Claim regional tournament prizes after registering: 3 points for first, 2 for second, 1 for third.'},
 crew:{name:'Cooperative crew weight',unit:'lb',cap:64,limit:30,description:'Combined weight of the first 30 qualifying private crew catches with a locked party roster.'}
};
const U32=0xffffffff,uint=(n,max=U32)=>Number.isInteger(n)&&n>=0&&n<=max;
const category=c=>typeof c==='string'&&Object.hasOwn(CATEGORIES,c);
export const season=tick=>Math.floor(tick/SEASON_TICKS);
export function validRankingBoard(m){
 if(!m||!uint(m.request)||!uint(m.season,season(U32))||!category(m.category)||typeof m.eligible!=='boolean'||!uint(m.team_status,2)||typeof m.team_ready!=='boolean'||!(m.message===null||typeof m.message==='string'&&m.message.length<=200))return false;
 if(!Array.isArray(m.career)||m.career.length!==4||!m.career.every(n=>uint(n)))return false;
 const d=CATEGORIES[m.category],b=m.board;
 if(!b||!uint(b.enrolled,d.cap)||!uint(b.ranked,b.enrolled)||!Array.isArray(b.leaders)||b.leaders.length!==Math.min(10,b.ranked))return false;
 const row=r=>!!r&&uint(r.id,m.category==='crew'?U32:b.enrolled)&&r.id>0&&typeof r.name==='string'&&/^[A-Za-z0-9 _.-]{1,16}$/.test(r.name)&&
 uint(r.rank,b.ranked)&&uint(r.score,m.category==='circuit'?18:U32)&&uint(r.count,d.limit)&&((r.score>0)===(r.rank>0))&&((r.score>0)===(r.count>0));
 if(!b.leaders.every((r,i)=>row(r)&&r.rank===i+1&&(!i||b.leaders[i-1].score>r.score||b.leaders[i-1].score===r.score&&b.leaders[i-1].id<r.id))||new Set(b.leaders.map(r=>r.id)).size!==b.leaders.length)return false;
 if(b.own!==null){
  const r=b.own;if(!row(r))return false;
  if(r.rank&&r.rank<=10){const l=b.leaders[r.rank-1];if(!l||l.id!==r.id||l.name!==r.name||l.score!==r.score||l.count!==r.count)return false;}
 }
 if(m.category==='crew'&&((m.team_status>0)!==(b.own!==null)))return false;
 return true;
}
export function registrationState(m){
 if(!m)return {ready:false,label:'Reading rankings'};
 if(m.board.own)return {ready:false,label:m.category==='crew'&&m.team_status===2?'Roster locked — entry frozen':'Registered this season'};
 if(m.board.enrolled>=CATEGORIES[m.category].cap)return {ready:false,label:'Season registration full'};
 if(!m.eligible)return {ready:false,label:'Earn the skiff license'};
 if(m.category==='crew'&&!m.team_ready)return {ready:false,label:'Licensed party leader required'};
 return {ready:true,label:m.category==='crew'?'Register current party':'Register for individual rankings'};
}
export function createRankingUI($,send,clock=()=>performance.now()){
 let opened=false,tick=0,selected='biggest',request=0,pending=null,board=null,nextAsk=0,lastAsked=null,feedback='',stamp='';
 const details=$('ranking-details');
 const visible=()=>opened&&details.open;
 const current=()=>board&&board.category===selected&&board.season===season(tick)?board:null;
 function render(){
  if(!visible())return;
  const s=season(tick),d=CATEGORIES[selected],m=current(),b=m?.board,r=b?.own,action=registrationState(m);
  const seconds=Math.ceil((SEASON_TICKS-tick%SEASON_TICKS)/20);
  $('ranking-clock').textContent='Season '+(s+1)+' · '+Math.floor(seconds/3600)+'h '+Math.floor(seconds%3600/60)+'m '+String(seconds%60).padStart(2,'0')+'s';
  $('ranking-category').value=selected;
  const key=JSON.stringify([selected,s,m,!!pending,clock()<nextAsk,feedback]);
  if(key===stamp)return;stamp=key;
  $('ranking-rules').textContent=d.description;
  $('ranking-count').textContent=b?b.ranked+' ranked · '+b.enrolled+' / '+d.cap+' registered':'Awaiting standings';
  const label=selected==='crew'?'Party #':'Angler #';
  $('ranking-own').textContent=r?label+r.id+' · '+(r.rank?'Place '+r.rank:'Unranked')+' · '+r.score.toLocaleString()+' '+d.unit+' · '+r.count+(selected==='circuit'?' podiums':' catches'):'Not registered for this ladder.';
  $('ranking-recognition').textContent=r?.rank===1?'Current season leader':r?.rank&&r.rank<=3?'Current podium contender':r?.rank&&r.rank<=10?'Current top-ten angler':'';
  $('ranking-register').textContent=action.label;$('ranking-register').disabled=!!pending||clock()<nextAsk||!action.ready;
  $('ranking-refresh').disabled=!!pending||clock()<nextAsk;$('ranking-feedback').textContent=feedback;
  $('ranking-career').textContent=m?m.career[0].toLocaleString()+' ranked solo catches · '+m.career[1].toLocaleString()+' lb best · '+m.career[2].toLocaleString()+' ranked crew catches · '+m.career[3].toLocaleString()+' tournament podium claims':'Career records appear after refresh.';
  $('ranking-leaders').replaceChildren(...(b?.leaders??[]).map(row=>{
   const li=document.createElement('li');
   li.textContent='#'+row.rank+' · '+row.name+' ('+label+row.id+')'+(row.id===r?.id?' — your entry':'')+' · '+row.score.toLocaleString()+' '+d.unit;
   return li;
  }));
 }
 function ask(op){
  if(!visible()||pending||clock()<nextAsk)return false;
  const s=season(tick);lastAsked=[selected,s];request=(request+1)>>>0;
  pending={request,category:selected,season:s,at:clock()};nextAsk=clock()+1100;
  feedback='Requesting rankings…';render();
  send(op,{request,category:selected,...(op==='ranking_enroll'?{season:s}:{})});return true;
 }
 function refresh(){return ask('ranking_board');}
 function register(){return registrationState(current()).ready&&ask('ranking_enroll');}
 function select(c){
  if(!category(c))return false;
  if(c===selected)return true;
  selected=c;board=null;feedback='';lastAsked=null;update(tick);return true;
 }
 function receive(m){
  if(!opened||!pending||!validRankingBoard(m)||m.request!==pending.request||m.category!==pending.category)return false;
  pending=null;
  if(m.category===selected&&m.season===season(tick)){board=m;feedback=m.message??'Rankings updated.';}
  else{board=null;lastAsked=null;}
  render();return true;
 }
 function notice(msg){
  if(visible()&&msg.startsWith('Ranking:')){
   pending=null;feedback=msg.slice(8).trim();render();
  }
 }
 function update(t){
  if(!uint(t))return;tick=t;if(!visible())return;
  if(pending&&clock()-pending.at>=8000){pending=null;board=null;feedback='No confirmation. Refresh before retrying.';}
  const s=season(tick);
  if(!pending&&(!lastAsked||lastAsked[0]!==selected||lastAsked[1]!==s))refresh();
  render();
 }
 function close(){opened=false;pending=null;board=null;lastAsked=null;stamp='';feedback='';}
 function open(t){close();opened=true;update(t);}
 function reset(){close();selected='biggest';nextAsk=0;}
 details.ontoggle=()=>{if(visible()){lastAsked=null;update(tick);}};
 $('ranking-category').onchange=()=>select($('ranking-category').value);
 $('ranking-register').onclick=register;$('ranking-refresh').onclick=refresh;
 return {open,close,reset,refresh,register,receive,select,tick:update,notice};
}
