import {duelPresentation} from './duel-ui.js';
// Presentation only. The server independently validates all check logs.
import { sequence, needle, quality, checkLimit, MEMORY_HIDE_TICK, MEMORY_INPUT_TICK } from "./check.js";
import {fishName,speciesById} from "./fish-visuals.js";
import {bossBySpecies} from './boss-catalog.js';
import {BALANCE} from './balance.js';
import {roamerBySpecies} from './roamer-ui.js';
import {SKILLS} from './skill-catalog.js';
// Use a single presentation model for the main activity banner and the fight HUD.
export function encounterPresentation(m){
  const regional=bossBySpecies(m?.species),roamer=roamerBySpecies(m?.species);
  const leviathan=m?.species===17||m?.weight===1000000;
  const stages=leviathan?BALANCE.leviathan_phases:roamer?.phases??(m?.ascended?regional?.ascended.phases:regional?.phases)??[];
  const phase=stages[m?.phase]??null;
  const boss=stages.length>0;
  const title=m?.duel?'Precision duel':(m?.ascended?regional?.ascended.name:null)??speciesById(m?.species)?.name??(leviathan?'Million-Pound Fish':'Fish on the line');
  const activity=m?.duel?'Precision duel · Round '+(5-m.remaining)+' / 4':
    (phase?phase.name+' · ':'')+(boss?title:fishName(m?.weight,m?.species))+' · '+(m?.weight??0).toLocaleString()+' lb on the line';
  return {stages,phase,boss,title,activity};
}
export function perfectedNames(mask){return mask?SKILLS.filter(s=>(mask>>>(s.id-1))&1).map(s=>s.evolution.name):[];}
// A STATE packet may advance the tick before the next animation frame.
// Require two consecutive scene callbacks with the answer concealed, AND
// the server's recall threshold. Never unlock from the packet handler alone.
export function createMemoryGate(){
  let round=null,frames=0;
  function reset(id=null){round=id;frames=0;}
  function allows(id,t){return round===id&&frames>=2&&t>=MEMORY_INPUT_TICK&&t<=checkLimit(2);}
  function frame(id,t,concealed){
    if(round!==id)reset(id);
    if(t<MEMORY_HIDE_TICK||!concealed)frames=0;
    else frames=Math.min(2,frames+1);
    return allows(id,t);
  }
  return {reset,frame,allows};
}
export function checkPresentation(fight,t,log,sent,sequence,needle,quality){
  const pattern=sequence(fight.seed),kind=fight.kind,limit=checkLimit(kind);
  const preparing=t<3,memorize=kind===2&&t>=3&&t<MEMORY_HIDE_TICK;
  const blackout=kind===2&&t>=MEMORY_HIDE_TICK&&t<MEMORY_INPUT_TICK;
  const showPattern=!sent&&memorize;
  let cue,state;
  if(![0,2,3,4].includes(kind)){state="closed";cue="Unsupported check · rebuild the server.";}
  else if(sent){const hit=quality(kind,fight.seed,log,t)>0;state=hit?"hit":"miss";cue=hit?"On target!":"Off target";}
  else if(preparing){state="ready";cue="Get ready…";}
  else if(t>limit){state="closed";cue="Time’s up! Waiting for the crew.";}
  else if(kind===0){state="active";cue="Strike when the needle hits gold.";}
  else if(kind===3){state="active";cue="Connect matching marks without crossing. Fill all 16 cells.";}
  else if(kind===4){state="active";cue="Tap each circle when its ring turns green.";}
  else if(memorize){state="memorize";cue="Remember these three numbers.";}
  else if(blackout){state="blackout";cue="Get ready to repeat them.";}
  else{state="active";cue="Enter the three numbers in order.";}
  return {state,cue,pattern:showPattern?pattern.map(i=>i+1):[],next:-1,progress:Math.min(3,log.length),needle:needle(fight.seed,Math.max(0,t))/64*100,time:Math.max(0,Math.min(1,(limit-t)/(limit-3)))};
}
export function crewRows(members,me,nameFor){
  const total=members.reduce((sum,row)=>sum+row[2],0);
  return [...members].sort((a,b)=>b[2]-a[2]).map(([id,role,score])=>({id,name:id===me?"You":nameFor(id),role:["","Owner","Helper","Intruder"][role]||"Angler",score,share:total?score/total:0,self:id===me}));
}
export function resultPresentation(m,me,nameFor){
  if(m.type==='duel_result')return duelPresentation(m,nameFor);
  if(m.type==="ended"){
    const snapped=m.text.includes("snapped");
    return {tone:snapped?"loss":"neutral",title:snapped?"Line snapped":"Line ended",
      detail:snapped?(m.text.includes("owner")?"The lead angler lost the fish.":"The fish got away. Match each cue before time runs out."):m.text,
      weight:null,score:null};
  }
  const win=m.winner===me;
  return {tone:win?"win":"share",title:win?(m.weight===1000000?"LEGEND LANDED":roamerBySpecies(m.species)?"GIANT LANDED":"Catch secured"):"Catch landed",detail:win?"Added to your creel":nameFor(m.winner)+" landed it · "+m.cash.toLocaleString()+" coins for you",weight:m.weight,score:m.score};
}
export function createFishingUI($,drawPortrait){
  const hud=$("fight-hud"),check=$("check"),result=$("catch-result");
  const pads=[...$("pads").children];
  const phases=[...$("fight-phases").children];
  const marks=[...$("check-pattern").children];
  const dots=[...$("check-progress").children];
  const gate=createMemoryGate(),patternBox=$("check-pattern");
  let until=-Infinity,lastState="";
  function conceal(){
    patternBox.hidden=true;
    marks.forEach(p=>{p.textContent="";});
    pads.forEach(b=>{b.disabled=true;b.classList.remove("lit");});
    gate.reset();lastState="";
  }
  function reset(){hud.hidden=true;result.hidden=true;until=-Infinity;conceal();}
  function memoryInputReady(fight,t){
    return fight?.kind===2&&gate.allows(fight.round,t)&&check.dataset.state==="active"&&
      patternBox.hidden&&marks.every(p=>p.textContent==="")&&pads.every(b=>!b.disabled);
  }
  function begin(m,me,nameFor,fresh){
    hud.hidden=false;result.hidden=true;until=-Infinity;
    if(fresh){
      conceal();gate.reset(m.round);
      check.dataset.state="ready";check.dataset.kind=["strike","retired","memory","flow","rhythm"][m.kind]||"retired";
      $("cue").textContent="Get ready…";
      $("check-progress").hidden=true;
    }
    const presentation=encounterPresentation(m),{boss,phase,stages}=presentation;
    hud.classList.toggle("legend",boss);
    const rule=$("fight-boss-rule");rule.hidden=!phase;rule.textContent=phase?.description??'';
    const mastery=$("mastery-run"),run=m.mastery_run;
    mastery.hidden=!Array.isArray(run)||run.length!==2;
    mastery.textContent=mastery.hidden?'':!run[1]?'Solo mastery disqualified for this cast (miss or other angler).': 'Solo mastery · signature counters '+[0,1,2].map(i=>run[0]&(1<<i)?'✓':'○').join(' ')+' · no missed checks';
    const species=speciesById(m.species);
    const portrait=$("fish-target");
    portrait.hidden=!!m.duel;
    if(fresh&&!m.duel)drawPortrait(portrait,m.weight,m.species);
    $("fight-title").textContent=presentation.title;
    hud.dataset.rarity=species?.rarity??"";
    $("fight-weight").textContent=m.duel?"Equal tackle":m.weight.toLocaleString()+" lb";
    $("fight-pulls").textContent=m.duel?"Round "+(5-m.remaining)+" / 4":m.combat?m.remaining+" stamina":m.remaining+" pull"+(m.remaining===1?"":"s")+" left";
    $("fight-phases").hidden=!boss;
    $("fight-phases").dataset.count=String(stages.length);
    phases.forEach((p,i)=>{p.hidden=i>=stages.length;p.textContent=stages[i]?.name??'';p.dataset.phase=i<m.phase?"done":i===m.phase?"current":"next";});
    const rows=crewRows(m.members,me,nameFor).map(r=>{
      const row=document.createElement("li");
      row.className="crew-card";row.dataset.role=r.role.toLowerCase();
      const label=document.createElement("span"),score=document.createElement("b"),bar=document.createElement("i");
      label.textContent=r.name+" · "+(m.duel?"Duelist":r.role);score.textContent=r.score.toLocaleString();
      row.title=label.textContent+" · "+score.textContent+" contribution points";
      bar.style.width=(r.share*100)+"%";bar.setAttribute("aria-hidden","true");
      row.append(label,score,bar);return row;
    });
    $("fight-contrib").replaceChildren(...rows);
  }
  function update(fight,t,log,sent){
    const v=checkPresentation(fight,t,log,sent,sequence,needle,quality);
    // Clear answer text before considering the recall gate. The first
    // concealed frame cannot accept input, even if server ticks jumped.
    if(fight.kind===2&&!v.pattern.length){
      if(!patternBox.hidden)patternBox.hidden=true;
      for(const p of marks)if(p.textContent!=="")p.textContent="";
    }
    const memoryReady=fight.kind===2&&gate.frame(fight.round,t,!v.pattern.length&&patternBox.hidden&&marks.every(p=>p.textContent===""));
    if(fight.kind===2&&v.state==="active"&&!memoryReady){
      v.state="blackout";v.cue="Get ready to repeat them.";
    }
    const padsEnabled=fight.kind===2&&v.state==="active"&&memoryReady;
    const key=JSON.stringify([v.state,v.cue,v.pattern,v.next,v.progress,fight.kind,padsEnabled]);
    if(lastState!==key){
      lastState=key;
      check.dataset.state=v.state;
      $("cue").textContent=v.cue;
      $("check-pattern").hidden=!v.pattern.length;
      marks.forEach((p,i)=>{p.textContent=v.pattern[i]??"";});
      $("check-progress").hidden=fight.kind!==2||v.state==="memorize"||v.state==="blackout"||v.state==="ready";
      dots.forEach((p,i)=>p.classList.toggle("filled",i<v.progress));
      pads.forEach(b=>{b.disabled=!padsEnabled;b.classList.remove("lit");});
    }
    if(fight.kind===0)$("gauge").querySelector("b").style.left=v.needle+"%";
    $("check-time").style.transform="scaleX("+v.time+")";
  }
  function finish(){hud.hidden=true;conceal();}
  function showResult(m,me,nameFor,now){
    const v=resultPresentation(m,me,nameFor);
    result.dataset.tone=v.tone;
    $("catch-title").textContent=v.title;
    const perfected=perfectedNames(m.perfected);
    $("catch-detail").textContent=v.detail+(perfected.length?" · Perfected: "+perfected.join(", "):"")+(m.guardian_core?" · Guardian core earned":"")+(m.ascended_clear?' · Ascended title earned!':'')+(m.abyssal_essence?" · Leviathan essence earned":"")+(m.new_schematics?" · Four abyssal schematics recovered!":"")+(m.xp?' · +'+m.xp.toLocaleString()+' XP':'')+(m.first_clear?" · First clear! +"+bossBySpecies(m.species).first_coins+" coins and "+bossBySpecies(m.species).first_parts+" regional parts.":"");
    const species=speciesById(m.species);
    $("catch-weight").textContent=v.weight===null?"":(species?species.name+" · ":"")+v.weight.toLocaleString()+" lb";
    result.dataset.rarity=species?.rarity??"";
    $("catch-score").textContent=v.score===null?"":"Contribution "+v.score.toLocaleString();
    const canvas=$("catch-art");canvas.hidden=v.weight===null;
    if(v.weight!==null)drawPortrait(canvas,v.weight,m.species);
    // Reinsert the animation state on each confirmed outcome.
    result.hidden=true;result.dataset.show="";result.hidden=false;
    until=now+4200;
  }
  function frame(now){if(now>=until)result.hidden=true;}
  return {reset,begin,update,finish,showResult,frame,memoryInputReady};
}
