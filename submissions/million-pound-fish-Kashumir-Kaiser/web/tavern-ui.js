import {progressionReady} from './progression-gate.js';
// Static service sites, server-owned survey purchases and provision stock.
import rules from './taverns.json' with {type:'json'};
import {FIELD_GROUNDS,groundPosition,groundKnown,groundRequirement,migrationView,migrationLabel} from './field-ui.js';
import {ROAMERS,roamerView,roamerTrackLabel} from './roamer-ui.js';
import {supplyById,validStock,STOCK_MAX} from './supplies-ui.js';
export const INNS=rules.inns,INN_CHAPTERS=rules.chapters,RELATIONSHIPS=rules.relationships;
const U32=0xffffffff,integer=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
export const innPosition=d=>({x:(d.cell[0]+.5)*25,y:(d.cell[1]+.5)*25});
export const innWindow=tick=>Math.floor(tick/rules.window_ticks);
export function innNear(x,y,layer){
 return INNS.find(d=>{const p=innPosition(d);return layer===d.layer&&(x-p.x)**2+(y-p.y)**2<=rules.radius**2;})??null;
}
export function validInnBoard(b){
 return !!b&&integer(b.inn,INNS.length-1)&&integer(b.request,U32)&&integer(b.window,innWindow(U32))&&integer(b.standing,99)&&integer(b.charts,15)&&integer(b.grounds,15)&&typeof b.served==='boolean'&&validFavor(b);
}
export function validFavor(b){
 const v=b.favor,d=INNS[b.inn];
 if(!d||!Array.isArray(v)||v.length!==4||!integer(v[0],3)||!integer(v[1],7)||!integer(v[2],3)||!integer(v[3],U32))return false;
 return v[1]===b.inn?v[0]<3&&v[2]<=d.favors[v[0]].goal:v[2]===0;
}
export function favorState(d,b,m){
 if(!d||!b)return {ready:false,abandon:false,reason:'Reading friendship records…'};
 const [stage,active,count,revision]=b.favor,f=d.favors[stage],mine=active===d.id;
 const reason=!f?'All personal stories completed':!progressionReady(m)?'Earn the first-catch tutorial':mine?(count>=f.goal?'Ready to claim':'Complete the fishing favor'):active!==7?'Active favor at '+INNS[active].name:b.standing<f.standing?'Earn '+f.standing+' local standing':'Ready to accept';
 return {stage,active,count,revision,f,ready:reason==='Ready to claim'||reason==='Ready to accept',action:mine?'claim':'accept',abandon:!!progressionReady(m)&&!!f&&mine,reason};
}
export function chartState(d,b,m){
 if(!d?.region)return {ready:false,reason:'No survey for starter waters'};
 if(!b)return {ready:false,reason:'Reading inn records…'};
 const c=INN_CHAPTERS[d.region],g=FIELD_GROUNDS[d.region-1],known=groundKnown(g,b.grounds),charted=groundKnown(g,b.charts);
 const reason=known?'Ground discovered':charted?'Survey already owned':!progressionReady(m)?'Earn the first-catch tutorial':b.standing<rules.chart_standing?'Earn 3 local standing':(m.cash??0)<c.chart_cost?'Not enough coins':'Purchase permanent survey';
 return {ready:!known&&!charted&&!!progressionReady(m)&&b.standing>=rules.chart_standing&&(m.cash??0)>=c.chart_cost,known,charted,reason};
}
export function mealState(d,b,m,stock){
 if(!b||!d)return {ready:false,reason:'Reading inn records…'};
 const p=INN_CHAPTERS[d.region].meal;
 const reason=b.served?'Already served this window':!progressionReady(m)?'Earn the first-catch tutorial':(m.kit?.[3]??0)<p.rank?'Requires cultivation rank '+(p.rank+1):(m.cash??0)<p.coins?'Not enough coins':!validStock(stock)?'Synchronizing supplies':stock.stock[p.item-1]+p.quantity>STOCK_MAX?'Supply stack is full':'Pack expedition provisions';
 return {ready:reason==='Pack expedition provisions',reason};
}
export function innRumor(d,tick){
 const c=INN_CHAPTERS[d.region];return c.rumors[(innWindow(tick)+d.region)%c.rumors.length];
}
export function innReport(d,tick){
 if(!d.region)return 'Travelers carry news of four school islands and the far northwest Leviathan Trench.';
 const g=FIELD_GROUNDS[d.region-1],h=ROAMERS.find(h=>h.region===d.region);
 const s=migrationView(g,tick),giant=roamerView(h,tick);
 return [s?migrationLabel(s):'',giant?roamerTrackLabel(giant)+' (scheduled; availability confirmed at sea)':''].filter(Boolean).join(' · ');
}
export function surveyTarget(region,charts,grounds){
 const g=FIELD_GROUNDS[region-1];if(!g||!groundKnown(g,charts|grounds))return null;
 return {...groundPosition(g),label:g.name+(groundKnown(g,grounds)?' · Discovered':' · Surveyed, not discovered')};
}
export function createTavernUI($,send,clock=()=>performance.now()){
 let active=null,board=null,inventory=null,stock=null,charts=0,grounds=0,request=0,pending=null,tick=0,lastWindow=-1,stamp='';
 const selector=$('survey-track');
 function renderSurveys(){
  const value=Number(selector.value)||0;
  const options=[0,...FIELD_GROUNDS.filter(g=>groundKnown(g,charts|grounds)).map(g=>g.region)];
  selector.replaceChildren(...options.map(id=>{const o=document.createElement('option');o.value=String(id);o.textContent=id?surveyTarget(id,charts,grounds).label:'Off — normal guidance';return o;}));
  selector.value=String(options.includes(value)?value:0);
  $('survey-summary').textContent=charts||grounds?'Purchased surveys and actual discoveries are separate. Select a known site for guidance at sea.':'Visit a school island inn to purchase a survey, or investigate the atlas clues yourself.';
 }
 function render(){
  if(!active)return;
  const c=INN_CHAPTERS[active.region],key=JSON.stringify([active.id,board,progressionReady(inventory),inventory?.cash,inventory?.kit?.[3],stock,!!pending]);
  if(key===stamp)return;stamp=key;
  $('inn-title').textContent=active.name;$('inn-host').textContent=active.host+' · Innkeeper';
  const p=c.meal,item=supplyById(p.item),meal=mealState(active,board,inventory,stock);
  $('inn-meal').textContent=item.name+' ×'+p.quantity+' · '+p.coins+' coins · '+meal.reason;
  $('inn-buy-meal').disabled=!!pending||!meal.ready;
  $('inn-chart-card').hidden=!active.region;
  if(active.region){
   const g=FIELD_GROUNDS[active.region-1],st=chartState(active,board,inventory);
   $('inn-chart').textContent=g.name+' · '+c.chart_cost+' coins · '+st.reason;
   $('inn-chart-clue').textContent=g.clue+' · '+groundRequirement(g);
   $('inn-buy-chart').disabled=!!pending||!st.ready;
  }
  const fs=favorState(active,board,inventory),stage=fs.stage??0,f=fs.f;
  $('inn-friendship').textContent=board?RELATIONSHIPS[stage]+' · '+stage+' / 3 stories':'Synchronizing friendship';
  $('inn-favor-title').textContent=f?.title??(board?'Personal stories complete':'Personal favor');
  $('inn-favor-story').textContent=f?.brief??'';
  const names=['','Ternhaven Silverfin','Copper Bream','Reef Spineback','Moonstripe Bass','Bronze Dragon Carp','Emberfin Carp','Crimson Hornfish','Cloudveil Koi','Silver Taiji Koi','Moon Mirrorfish','Jade Shoalfish','Lantern Ray','Emerald Shellback','Slate Mackerel','Thunderjaw Pike','Stormcrest Shark'];
  $('inn-favor-objective').textContent=f?'Personally win '+f.goal+' '+names[f.species]+' catch'+(f.goal===1?'':'es')+' of at least '+f.weight.toLocaleString()+' lb each, with at most '+f.max_misses+' failed check'+(f.max_misses===1?'':'s')+' per catch. '+(active.region?'Ordinary and tide specimens count. ':'')+(fs.active===active.id?'Progress '+fs.count+' / '+f.goal+'.':''):'';
  $('inn-favor-reward').textContent=f?'Reward: '+f.coins+' coins + '+f.materials+' materials · '+fs.reason:fs.reason;
  $('inn-favor-memory').textContent=stage>0?active.favors[stage-1].complete:'';
  $('inn-favor-action').hidden=!!board&&!f;
  $('inn-favor-action').textContent=fs.action==='claim'?'Claim favor reward':'Accept personal favor';
  $('inn-favor-action').disabled=!!pending||!fs.ready;
  $('inn-favor-abandon').hidden=!fs.abandon;$('inn-favor-abandon').disabled=!!pending||!fs.abandon;
  $('inn-refresh').disabled=!!pending;
 }
 function ask(op,args={}){
  if(!active||pending)return false;
  request=(request+1)>>>0;pending={request,at:clock()};$('inn-feedback').textContent='Requesting inn records…';render();send(op,{inn:active.id,request,...args});return true;
 }
 function refresh(){if(!active||pending)return false;lastWindow=Math.max(lastWindow,innWindow(tick));return ask('tavern_board');}
 function buyChart(){return chartState(active,board,inventory).ready&&ask('buy_chart');}
 function buyMeal(){return mealState(active,board,inventory,stock).ready&&ask('buy_inn_meal',{window:board.window,revision:stock.revision});}
 function favor(abandon=false){
  const st=favorState(active,board,inventory);
  if(abandon?!st.abandon:!st.ready)return false;
  return ask('inn_favor',{stage:st.stage,revision:st.revision,action:abandon?'abandon':st.action});
 }
 function receive(m){
  if(!active||!pending||!validInnBoard(m)||m.inn!==active.id||m.request!==pending.request)return false;
  board=m;pending=null;lastWindow=Math.max(lastWindow,m.window);intel(m.charts);setGrounds(m.grounds);$('inn-feedback').textContent='Inn records updated.';render();return true;
 }
 function intel(bits){if(!integer(bits,15))return false;if(bits!==charts){charts=bits;renderSurveys();}return true;}
 function setGrounds(bits){if(integer(bits,15)&&bits!==grounds){grounds=bits;renderSurveys();}}
 function notice(msg){if(!active||!msg.startsWith('Inn:'))return;$('inn-feedback').textContent=msg.slice(4).trim();if(pending){pending=null;board=null;render();}}
 function update(t){
  if(!active)return;tick=t;
  const rumor=innRumor(active,t),report=innReport(active,t),seconds=Math.ceil((rules.window_ticks-t%rules.window_ticks)/20);
  const label='Provisions reset in '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  for(const [id,value] of [['inn-rumor',rumor],['inn-report',report],['inn-clock',label]])if($(id).textContent!==value)$(id).textContent=value;
  if(pending&&clock()-pending.at>8000){pending=null;board=null;$('inn-feedback').textContent='No confirmation. Refresh before retrying.';render();}
  if(innWindow(t)>lastWindow&&!pending)refresh();
 }
 function close(){active=null;board=null;pending=null;stamp='';}
 function open(d,m,t){close();if(!d)return;active=d;inventory=m;tick=t;lastWindow=-1;refresh();update(t);}
 $('inn-buy-chart').onclick=buyChart;$('inn-buy-meal').onclick=buyMeal;$('inn-refresh').onclick=refresh;$('inn-favor-action').onclick=()=>favor();$('inn-favor-abandon').onclick=()=>favor(true);
 renderSurveys();
 return {open,close,refresh,buyChart,buyMeal,favor,receive,intel,setGrounds,notice,tick:update,charts:()=>charts,
  target:()=>surveyTarget(Number(selector.value),charts,grounds),current:()=>active,
  reset(){close();inventory=null;stock=null;charts=0;grounds=0;renderSurveys();},
  inventory(m){inventory=m;render();},supplies(s){if(!validStock(s)||stock&&s.revision<stock.revision)return false;stock=s;render();return true;}
 };
}
