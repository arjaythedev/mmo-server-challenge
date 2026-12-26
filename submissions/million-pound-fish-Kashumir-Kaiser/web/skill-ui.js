import {sectionTabs} from './section-tabs.js';
// Authoritative skill snapshots drive the wheel. Never predict spent focus.
import {SKILLS,SKILL_KEYS,SCHOOL_NAMES,SCHOOL_COLORS,skillById,learnedSkill,roleText,skillsForSchool,skillGroup,techniqueVisible,manualRecovered} from './skill-catalog.js';
import {checkLimit} from './check.js';
import {questById} from './master-quest-ui.js';
import {schoolMastery,techniqueMastery,techniqueCost,techniqueForm,EVOLUTION_XP,MASTERY_TIERS,RANKS} from './progression-ui.js';
export function validSkillState(s){
  return Boolean(s&&Number.isSafeInteger(s.round)&&s.round>0&&Number.isInteger(s.focus)&&s.focus>=0&&s.focus<=100&&Array.isArray(s.ready)&&s.ready.length===4&&s.ready.every(t=>Number.isSafeInteger(t)&&t>=0)&&Number.isInteger(s.armed)&&(s.armed===0||skillById(s.armed))&&Number.isInteger(s.streak)&&s.streak>=0&&s.streak<=3&&Number.isInteger(s.ward)&&s.ward>=0&&s.ward<=2&&(s.evolved==null||typeof s.evolved==='boolean'&&(!s.evolved||s.armed!==0))&&(s.last_applied==null||s.last_applied===0||!!skillById(s.last_applied)));
}
export function skillAvailability(inventory,state,fight,me,tick,sent,slot,pending=false,progression=null){
  const id=inventory?.skill_slots?.[slot],skill=skillById(id);
  if(!skill)return {skill:null,ready:false,reason:'Empty slot',seconds:0};
  const cost=techniqueCost(progression,skill),form=techniqueForm(progression,skill);
  const blocked=reason=>({skill,cost,form,ready:false,reason,seconds:0});
  if(!learnedSkill(inventory,id))return blocked('Not learned');
  if(!fight||!validSkillState(state)||state.round!==fight.round)return blocked('Waiting for server');
  const seconds=Math.max(0,Math.ceil((state.ready[slot]-tick)/20));
  if(state.armed===id)return {...blocked('Prepared'),seconds};
  if(pending)return {...blocked('Requesting'),seconds};
  if(sent||tick>fight.start+checkLimit(fight.kind))return {...blocked('Check submitted or closed'),seconds};
  if(state.armed)return {...blocked('One technique per check'),seconds};
  const role=fight.members.find(m=>m[0]===me)?.[1]??0;
  if(!(skill.roles&(1<<role)))return blocked('Wrong fishing role');
  if(skill.streak>state.streak)return blocked('Needs '+skill.streak+' consecutive hits');
  if(skill.chain&&state.last_applied!==skill.chain)return blocked('Chain after '+skillById(skill.chain).name);
  if(skill.advanced&&!fight.combat)return blocked('Advanced encounter only');
  if(skill.opening&&!fight.combat?.line?.opening)return blocked('Requires a counterattack opening');
  if(skill.effect==='ward'&&state.ward)return blocked('Ward already active');
  if(seconds>0)return {...blocked('Cooldown'),seconds};
  if(state.focus<cost)return blocked('Not enough focus');
  return {skill,cost,form,ready:true,reason:'Ready',seconds:0};
}
// Skill IDs are stable and correspond to the 32 stamps in the atlas.
function techniqueMark(el,skill){
  el.textContent=skill?'':'·';
  el.dataset.mark=skill?'yes':'no';
  if(skill)el.style.setProperty('--mark-x',(skill.id-1)*100/31+'%');
}

export function createSkillUI(find,send=()=>{},clock=()=>performance.now()){
  const wheel=find('skill-wheel');
  const techniquePages=new Map();
  let inventory=null,progression=null,fight=null,me=0,state=null,pending=null,equipPending=null,stamp='',treeStamp='',pulse=null,feedback='',dirty=true;
  let lastTick=0,lastSent=false,openedSchool=false;
  function setFishing(active){wheel.hidden=!active;if(!active){if(fight)feedback='';fight=null;state=null;pending=null;stamp='';dirty=true;}}
  function reset(){techniquePages.clear();setFishing(false);openedSchool=false;inventory=null;progression=null;equipPending=null;pulse=null;feedback='';treeStamp='';}
  function begin(m,id){
    if(!fight)feedback='';
    if(fight?.round!==m.round){state=null;pending=null;stamp='';}
    fight=m;me=id;dirty=true;setFishing(true);
  }
  function receiveInventory(m){
    inventory=m;
    if(equipPending&&m?.skill_slots?.[equipPending.slot]===equipPending.id){equipPending=null;feedback='Loadout confirmed.';}
    dirty=true;
  }
  function receiveProgression(p){progression=p;dirty=true;}
  function stateMessage(m,now=clock()){
    if(!fight||m.round!==fight.round||!validSkillState(m))return false;
    // A same-round broadcast sent before activation may arrive late. The
    // server can only arm one skill, never disarm it within that round.
    if(state?.armed&&state.armed!==m.armed)return false;
    if(m.armed!==state?.armed&&m.armed){pulse={id:m.armed,at:now,applied:false};feedback=(m.evolved?skillById(m.armed).evolution?.name:skillById(m.armed).name)+' prepared';}
    state=m;if(pending&&m.armed===pending.id)pending=null;
    dirty=true;return true;
  }
  function resultMessage(m,now=clock()){
    if(!fight||m.round!==fight.round||!skillById(m.skill))return false;
    pulse={id:m.skill,at:now,applied:!!m.applied};
    feedback=(m.evolved?skillById(m.skill).evolution?.name:skillById(m.skill).name)+(m.applied?' · condition met':' · no bonus');
    pending=null;dirty=true;return true;
  }
  function notice(message){
    if(!message.startsWith('Technique:'))return false;
    pending=null;equipPending=null;feedback=message.slice(10).trim();dirty=true;treeStamp='';return true;
  }
  function activate(slot){
    const a=skillAvailability(inventory,state,fight,me,lastTick,lastSent,slot,!!pending,progression);
    if(!a.ready)return false;
    pending={id:a.skill.id,round:fight.round,at:clock()};feedback='Requesting '+a.form.name+'…';
    send('use_skill',{round:fight.round,skill:a.skill.id});dirty=true;update(lastTick,lastSent,clock());return true;
  }
  function update(tick,sent,now=clock()){
    if(!fight)return;
    if(pending&&now-pending.at>3000){pending=null;feedback='No activation confirmation.';dirty=true;}
    if(!dirty&&lastTick===tick&&lastSent===sent)return;
    dirty=false;lastTick=tick;lastSent=sent;
    const slots=Array.from({length:4},(_,i)=>skillAvailability(inventory,state,fight,me,tick,sent,i,!!pending,progression));
    wheel.hidden=!slots.some(a=>a.skill)&&!state;
    const key=JSON.stringify([state?.focus,state?.streak,state?.ward,state?.damage,state?.damage_limit,state?.armed,state?.last_applied,state?.evolved,slots.map(a=>[a.skill?.id,a.form?.evolved,a.cost,a.ready,a.reason,a.seconds]),feedback]);
    if(key===stamp)return;stamp=key;
    find('skill-focus').textContent=state?String(state.focus):'—';
    find('skill-focus-meter').value=state?.focus??0;
    find('skill-wheel-status').textContent=state?(state.ward?'Ward '+state.ward+' · ':'')+'Streak '+state.streak+' · Damage '+(state.damage??0)+(Number.isInteger(state.damage_limit)?'/'+state.damage_limit:'')+(state.last_applied?' · Chain: '+skillById(state.last_applied).short:''):'Learn techniques from the island masters.';
    find('skill-feedback').textContent=feedback;
    for(let i=0;i<4;i++){
      const a=slots[i],b=find('skill-slot-'+i),s=a.skill;
      b.disabled=!a.ready;b.dataset.state=a.reason==='Prepared'?'armed':a.ready?'ready':a.seconds?'cooldown':'locked';
      b.style.setProperty('--school-color',SCHOOL_COLORS[skillGroup(s)]||'#81988c');
      techniqueMark(b.querySelector('span'),s);
      b.querySelector('small').textContent=a.seconds?a.seconds+'s':SKILL_KEYS[i].toUpperCase();
      b.dataset.evolved=a.form?.evolved?'true':'false';
      b.title=(a.form?.name??'Empty slot')+' · '+a.reason+(s?' · '+a.cost+' focus':'');b.setAttribute('aria-label',b.title);
      b.onclick=()=>activate(i);
    }
  }
  function renderTree(now=clock()){
    if(equipPending&&now-equipPending.at>5000){equipPending=null;feedback='No loadout confirmation. Reopen the skill tree.';treeStamp='';}
    const key=JSON.stringify([Boolean(inventory),inventory?.learned_skills,inventory?.skill_slots,progression?.school_xp,progression?.technique_xp,progression?.stance,progression?.rank,inventory?.school_quests,Boolean(fight),equipPending?.slot,equipPending?.id,feedback]);
    if(key===treeStamp)return;treeStamp=key;
    const learned=SKILLS.filter(s=>learnedSkill(inventory,s.id));
    find('skill-learned').textContent=learned.length+' / '+SKILLS.length+' learned';
    find('skill-tree-feedback').textContent=feedback;
    const focusId=document.activeElement?.dataset?.technique;
    const focusSlot=document.activeElement?.dataset?.techniqueSlot;
    const tab=find('skill-tabs').children;
    const focusTab=Array.from(tab).indexOf(document.activeElement);
    find('skill-loadout').replaceChildren(...SKILL_KEYS.map((key,slot)=>{
      const label=document.createElement('label'),title=document.createElement('small'),select=document.createElement('select');
      select.dataset.techniqueSlot=String(slot);
      title.textContent=key.toUpperCase();select.setAttribute('aria-label','Technique for '+title.textContent);
      const empty=document.createElement('option');empty.value='0';empty.textContent='Empty';select.append(empty);
      for(const s of learned){const option=document.createElement('option');option.value=String(s.id);option.textContent=techniqueForm(progression,s).name;select.append(option);}
      select.value=String(inventory?.skill_slots?.[slot]??0);select.disabled=Boolean(fight||equipPending||!inventory);
      select.onchange=()=>{
        if(fight||equipPending||!inventory)return;
        const id=Number(select.value);if(id!==0&&!learnedSkill(inventory,id))return;
        equipPending={slot,id,at:clock()};feedback='Requesting loadout change…';send('equip_skill',{slot,skill:id});treeStamp='';renderTree();
      };
      label.append(title,select);return label;
    }));
    const groups=[1,2,3,4,5,6].filter(group=>group<=4||skillsForSchool(group).some(s=>techniqueVisible(inventory,s)));
    find('skill-schools').replaceChildren(...groups.map(school=>{
      const section=document.createElement('section'),header=document.createElement('h3');section.className='school-skill-tree';section.style.setProperty('--school-color',SCHOOL_COLORS[school]);header.textContent=SCHOOL_NAMES[school];section.append(header);
      const mastery=document.createElement('p');mastery.className='muted-note';
      if(school<=4){const sm=schoolMastery(progression,school);mastery.textContent=MASTERY_TIERS[sm.tier]+' · '+sm.xp+(sm.next===null?' mastery XP · MAX':' / '+sm.next+' mastery XP')+(sm.active?' · Active stance':'')+' · '+sm.description;}
      else{
        const known=skillsForSchool(school).filter(s=>techniqueVisible(inventory,s));
        const manuals=[...new Set(known.filter(s=>manualRecovered(inventory,s)).map(s=>questById(s.quest)?.manual_reward).filter(Boolean))];
        mastery.textContent='Recovered manuals: '+(manuals.join(' · ')||'—')+' · '+known.length+' / '+skillsForSchool(school).length+' teachings revealed. Hidden techniques train their listed school affinity, not another stance.';
      }
      section.append(mastery);
      const techniques=skillsForSchool(school).filter(s=>techniqueVisible(inventory,s));
      const initial=techniques.find(s=>inventory?.skill_slots?.includes(s.id))??techniques[0];
      for(const s of techniques){
        const card=document.createElement('article'),glyph=document.createElement('span'),body=document.createElement('details'),name=document.createElement('summary'),desc=document.createElement('p'),details=document.createElement('small'),req=document.createElement('small');
        const owned=learnedSkill(inventory,s.id),equipped=inventory?.skill_slots?.includes(s.id);
        card.className='technique-card';if(s.forbidden)card.dataset.forbidden='true';card.dataset.state=equipped?'equipped':owned?'learned':'locked';
        glyph.className='technique-glyph';techniqueMark(glyph,s);name.textContent=s.name;desc.textContent=s.description;
        const tm=techniqueMastery(progression,s.id),cost=techniqueCost(progression,s),form=techniqueForm(progression,s);
        const evolution=document.createElement('small');evolution.className='technique-evolution';
        if(owned&&form.evolved){card.dataset.evolved='true';name.textContent=form.name;desc.textContent=form.description;evolution.textContent='Perfected from '+s.name+(s.forbidden?' · Original conditions: '+s.description:'');}
        else if(s.evolution)evolution.textContent='At '+EVOLUTION_XP+' XP · '+s.evolution.name+': '+s.evolution.description;
        details.textContent=cost+' focus'+(cost!==s.cost?' (−'+tm.discount+')':'')+' · '+(s.cooldown/20)+'s cooldown · '+roleText(s)+(s.quality>1?' · Quality '+s.quality+'+':'')+(s.streak?' · Streak '+s.streak:'');
        const proficiency=document.createElement('small');proficiency.textContent=owned?MASTERY_TIERS[tm.tier]+' proficiency · '+tm.xp+(tm.next===null?' XP · MAX':' / '+tm.next+' XP'):'';
        req.textContent=equipped?'Equipped':owned?'Learned':s.rank?'Requires: '+(questById(s.quest)?.title??'school trial')+(inventory?.school_quests?.[s.quest-1]?.[0]===4?' (complete)':'')+' · '+(RANKS[s.rank]?.name??'Rank '+(s.rank+1))+' (current: '+(RANKS[progression?.rank??0]?.name??'Novice')+') · school XP '+(progression?.school_xp?.[s.school-1]??0)+'/'+s.mastery+' · '+skillById(s.prerequisite).name+' XP '+(progression?.technique_xp?.[s.prerequisite-1]??0)+'/'+s.proficiency:'Complete '+(questById(s.quest)?.title??'school trial');
        if(s.lineage){
          details.textContent+=' · Affinity: '+SCHOOL_NAMES[s.school].split(' · ')[0];
          if(s.forbidden)details.textContent+=' · FORBIDDEN — backlash even on failure';
          if(!owned&&s.secondary_school)req.textContent+=' · '+SCHOOL_NAMES[s.secondary_school].split(' · ')[0]+' XP '+(progression?.school_xp?.[s.secondary_school-1]??0)+'/'+s.secondary_mastery;
        }
        if(s.chain)details.textContent+=' · Chain after '+skillById(s.chain).name;
        if(s.opening)details.textContent+=' · Counter opening';
        else if(s.advanced)details.textContent+=' · Advanced encounter';
        // Read native disclosure state before replacing the old school.
        // A rank or loadout refresh must not close the technique being read.
        body.name='school-'+school;
        body.open=techniquePages.get(s.id)?.open??s===initial;
        techniquePages.set(s.id,body);
        name.dataset.technique=String(s.id);
        name.dataset.status=equipped?SKILL_KEYS[inventory.skill_slots.indexOf(s.id)].toUpperCase()+' · '+cost+' focus':owned?'Learned':'Locked';
        name.setAttribute('aria-label',name.textContent+' · '+name.dataset.status);
        glyph.setAttribute('aria-hidden','true');
        body.append(name,desc,details,proficiency,evolution,req);card.append(glyph,body);section.append(card);
      }
      return section;
    }));
    // Open the first learned school once. Subsequent live refreshes respect
    // the tab chosen by the angler, including while switching loadouts.
    if(!openedSchool&&learned.length){
      const equipped=inventory.skill_slots?.map(skillById).find(s=>s&&learnedSkill(inventory,s.id));
      find('skill-tabs').dataset.selected=String(groups.indexOf(skillGroup(equipped??learned[0])));
      openedSchool=true;
    }
    sectionTabs(find('skill-tabs'),find('skill-schools'),groups.map(i=>SCHOOL_NAMES[i].split(' · ')[0]));
    if(focusId)techniquePages.get(Number(focusId))?.firstElementChild?.focus({preventScroll:true});
    else if(focusSlot)find('skill-loadout').children[Number(focusSlot)]?.querySelector('select')?.focus({preventScroll:true});
    else if(focusTab>=0)find('skill-tabs').children[focusTab]?.focus({preventScroll:true});
  }
  function drawPulse(ctx,x,y,now){
    if(!pulse)return;
    const t=(now-pulse.at)/900;
    if(t<0||t>=1){if(t>=1)pulse=null;return;}
    const skill=skillById(pulse.id);if(!skill)return;
    // A bounded local visual pulse, no particles or per-frame canvases.
    const color=SCHOOL_COLORS[skillGroup(skill)],r=10+Math.floor(t*26);
    ctx.save();ctx.globalAlpha=(1-t)*(pulse.applied ? .95 : .65);ctx.fillStyle=color;
    for(let i=0;i<8;i++){const a=i*Math.PI/4+t*.4;const px=Math.round(x+Math.cos(a)*r),py=Math.round(y-5+Math.sin(a)*r*.55);ctx.fillRect(px,py,3,2);ctx.fillRect(px+1,py-1,1,4);}
    ctx.restore();
  }
  return {setFishing,reset,begin,receiveInventory,receiveProgression,stateMessage,resultMessage,notice,activate,update,renderTree,drawPulse};
}
// Preserve the seeded check placement unless the wheel overlaps it.
// On a tiny screen with no alternative, the real check stays in front.
export function checkPlacement(width,height,bw,bh,spot,hudBottom=0,wheel=null){
  const margin=6,loX=margin,hiX=Math.max(loX,width-bw-margin);
  const hiY=Math.max(margin,height-bh-margin),loY=Math.min(hiY,Math.max(margin,hudBottom?hudBottom+margin:margin));
  const x=loX+Math.round(spot[0]*(hiX-loX)),y=loY+Math.round(spot[1]*(hiY-loY));
  if(!wheel)return {x,y};
  const gap=6,block={left:wheel.left-gap,top:wheel.top-gap,right:wheel.right+gap,bottom:wheel.bottom+gap};
  const intersects=(x,y)=>x<block.right&&x+bw>block.left&&y<block.bottom&&y+bh>block.top;
  if(!intersects(x,y))return {x,y};
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const candidates=[
    {x:clamp(block.left-bw,loX,hiX),y},
    {x,y:clamp(block.top-bh,loY,hiY)},
    {x:clamp(block.right,loX,hiX),y},
    {x,y:clamp(block.bottom,loY,hiY)}
  ].filter(v=>!intersects(v.x,v.y));
  candidates.sort((a,b)=>(a.x-x)**2+(a.y-y)**2-((b.x-x)**2+(b.y-y)**2));
  return candidates[0]||{x,y};
}
