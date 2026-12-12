import tiers from './prestige.json' with {type:'json'};
export const LEGACY=tiers;
const int=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
const count=n=>{let c=0;while(n){c+=n&1;n>>>=1;}return c;};
export function validPrestige(m){
 if(!m||m.type!=='prestige_board'||!int(m.request,0xffffffff)||typeof m.qualified!=='boolean'||!Array.isArray(m.record)||m.record.length!==9||!(m.message===null||typeof m.message==='string'))return false;
 const [l,a,g,c,b,s,t,p,x]=m.record;
 return int(l,3)&&typeof a==='boolean'&&int(g,3)&&g===l+Number(a)&&int(c,30)&&int(b,511)&&int(s,3)&&int(t,511)&&int(p,511)&&(p&t)===p&&int(x,15)&&(!a||l<3);
}
export function legacyState(m){
 const [level,active,generation,catches,legends,solo,trophies,perfect,ascended]=m?.record??[0,false,0,0,0,0,0,0,0];
 const tier=tiers[Math.min(level,2)];
 return {level,active,generation,catches,legends:count(legends),solo,trophies,perfect,ascended,tier,ready:!!m?.qualified&&active&&catches>=tier.catches&&count(legends)>=tier.legends&&solo>=tier.solo};
}
export function createPrestigeUI($,send,canWrite,clock=()=>performance.now()){
 let opened=false,board=null,pending=null,request=0,feedback='',stamp='';
 const names=['Million-Pound Leviathan','Horned Dragon Carp','Twin-Soul Koi','Jadeback Guardian','Thunderjaw Shark','Mountain-Breaking Catfish','Moon-Devouring Mirror Koi','Ancient Golden Dragon Sturgeon','Heaven-Splitting Shark King'];
 function render(){
  if(!opened)return;
  const writable=!!canWrite()&&!pending,key=JSON.stringify([board,writable,!!pending,feedback]);if(key===stamp)return;stamp=key;
  const v=legacyState(board),t=v.tier;
  $('legacy-level').textContent=v.level+' / 3 legacy ranks';
  $('legacy-summary').textContent=v.level===3?'Golden Legacy complete':t.name+(v.active?' · Expedition underway':' · Not started');
  $('legacy-feats').textContent=v.active?v.catches+' / '+t.catches+' catches · '+v.legends+' / '+t.legends+' distinct legends · '+v.solo+' / '+t.solo+' solo Leviathan victories':'Start a new cycle to record fresh feats.';
  $('legacy-reward').textContent=t.coins+' coins + '+t.materials+' materials';
  $('legacy-action').textContent=v.active?'Claim legacy rank':'Begin legacy expedition';
  $('legacy-action').disabled=!board?.qualified||!writable||v.level===3||v.active&&!v.ready;
  $('legacy-refresh').disabled=!!pending;
  $('legacy-feedback').textContent=feedback||(!board?.qualified?'Claim Ocean Sovereign and all seven mastery seals to unlock prestige.':'');
  for(let i=0;i<9;i++)$('trophy-'+i).textContent=names[i]+' · '+(v.trophies&(1<<i)?'Landed':'Unclaimed')+(v.perfect&(1<<i)?' · Flawless solo':'')+(i>=1&&i<=4&&v.ascended&(1<<(i-1))?' · Ascended':'');
 }
 function ask(op,args={}){if(!opened||pending)return false;request=(request+1)>>>0;pending={request,at:clock()};feedback='Requesting…';render();send(op,{...args,request});return true;}
 function action(){const v=legacyState(board);return !!board?.qualified&&canWrite()&&v.level<3&&(!v.active||v.ready)&&ask(v.active?'prestige_claim':'prestige_start',{generation:v.generation});}
 function receive(m){if(!opened||!pending||!validPrestige(m)||m.request!==pending.request)return false;board=m;pending=null;feedback=m.message??'';render();return true;}
 function close(){opened=false;board=null;pending=null;stamp='';}
 $('legacy-action').onclick=action;$('legacy-refresh').onclick=()=>ask('prestige_board');
 return {open(){close();opened=true;ask('prestige_board');},close,reset:close,refresh:()=>ask('prestige_board'),action,receive,tick(now=clock()){if(pending&&now-pending.at>=8000){pending=null;board=null;feedback='No confirmation. Refresh safely.';}render();}};
}
