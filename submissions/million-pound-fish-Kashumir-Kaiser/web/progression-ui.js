import data from './progression.json' with {type:'json'};
export const RANKS=data.ranks;
export const ATTRIBUTES=['Strength','Control','Endurance','Focus','Luck'];
export const ATTRIBUTE_RULES=data.attributes;
export const MASTERY=data.mastery;
export const MASTERY_TIERS=['Untrained','Initiate','Disciple','Expert','Master'];
export const MASTERY_SCHOOLS=['None','Dragonhook','Yin-Yang','Jade Current','Stormfang'];
export function masteryTier(xp,thresholds){let tier=0;for(let i=1;i<thresholds.length;i++)if(xp>=thresholds[i])tier=i;return tier;}
export function schoolMastery(record,school){
  const xp=record?.school_xp?.[school-1]??0,tier=masteryTier(xp,MASTERY.school_thresholds),i=tier-1;
  const description=tier===0?'Reach Initiate to equip this stance':school===1?`+1 pull at quality ${MASTERY.dragon_quality[i]}+`:school===2?`+${MASTERY.yin_damage[i]} line damage capacity · +${MASTERY.yin_focus[i]} starting focus`:school===3?`+${tier*MASTERY.jade_score_pct}% contribution when owner and invited helper hit together`:`+${tier*MASTERY.storm_score_pct}% owner / rival contribution at quality ${MASTERY.storm_quality}+`;
  return {xp,tier,next:MASTERY.school_thresholds[tier+1]??null,description,active:record?.stance===school};
}
export function techniqueMastery(record,id){const xp=record?.technique_xp?.[id-1]??0,tier=masteryTier(xp,MASTERY.technique_thresholds);return {xp,tier,next:MASTERY.technique_thresholds[tier+1]??null,discount:MASTERY.focus_discount[tier]};}
export const techniqueCost=(record,skill)=>Math.max(1,skill.cost-techniqueMastery(record,skill.id).discount);
export const EVOLUTION_XP=MASTERY.technique_thresholds.at(-1);
export function techniqueForm(record,skill){
  const evolved=!!skill?.evolution&&techniqueMastery(record,skill.id).xp>=EVOLUTION_XP;
  return {evolved,name:evolved?skill.evolution.name:skill?.name??'',description:evolved?skill.evolution.description:skill?.description??''};
}
export function buildView(record){
  const a=record?.attributes??[0,0,0,0,0],r=ATTRIBUTE_RULES;
  const points=(record?.rank??0)*r.points_per_rank;
  return {a,points,free:points-a.reduce((n,v)=>n+v,0),revision:record?.build_revision??0,
    effects:[`+${Math.floor(a[0]/r.strength_step)} pulls at quality ${r.strength_quality}+`,`+${a[1]*r.control_pct}% contribution`,`+${Math.floor(a[2]/r.endurance_step)} line damage capacity`,`Start ${60+a[3]*r.focus_start} · recover ${[6,10,15].map(n=>n+Math.floor(a[3]/r.focus_regen_step)).join("/")} per hit`,`+${a[4]*r.luck_pct} percentage points regional rare chance` ]};
}
export function rankView(record){
  const p=record??{xp:0,rank:0,catches:0,shares:0,best:0,crew_best:0};
  const current=RANKS[p.rank]??RANKS[0],next=RANKS[current.id+1]??null;
  const best=Math.max(p.best,p.crew_best);
  return {p,current,next,best,progress:next?Math.max(0,Math.min(1,(p.xp-current.xp)/(next.xp-current.xp))):1,
    ready:!!next&&p.xp>=next.xp&&best>=next.weight};
}
export function createProgressionUI($,send){
  let record=null,pending=false;
  const number=n=>n.toLocaleString();
  // The protocol uses zero-based ids. Every visible rank matches the
  // one-based requirements at the workshop, inn and specialist stalls.
  const label=r=>'Rank '+(r.id+1)+' · '+r.name;
  const crest=r=>'crest crest-'+r.id;
  function drawGuide(){
    if(!$('rank-guide').open)return;
    const current=record?.rank??0;
    const cell=(tag,text)=>{
      const el=document.createElement(tag);
      el.textContent=text;
      return el;
    };
    $('rank-list').replaceChildren(...RANKS.map(r=>{
      const row=document.createElement('tr'),name=cell('th',(r.id+1)+' · '+r.name);
      const icon=document.createElement('i');icon.className=crest(r);name.prepend(icon);
      name.scope='row';
      if(r.id===current)row.setAttribute('aria-current','true');
      else if(r.id<current)row.className='earned';
      row.append(name,cell('td',number(r.xp)),cell('td',r.weight?number(r.weight)+' lb':'—'));
      return row;
    }));
    $('rank-guide-tip').textContent='First discoveries earn a '+data.first_discovery_pct+'% XP bonus. Breakthroughs keep your XP and grant '+ATTRIBUTE_RULES.points_per_rank+' attribute points each.';
  }
  $('rank-guide').ontoggle=drawGuide;
  function render(){
    const v=rankView(record),{p,current,next}=v;
    const xp=number(p.xp)+(next?' / '+number(next.xp):'')+' XP';
    // Use the same cumulative units as the label, including excess XP
    // carried forward while a catch record or breakthrough is outstanding.
    const ratio=next?Math.min(1,p.xp/next.xp):1;
    const target=next?number(next.weight)+' lb':'';
    const xpMet=next&&p.xp>=next.xp,weightMet=next&&v.best>=next.weight;
    const remaining=[];
    if(next&&!xpMet)remaining.push(number(next.xp-p.xp)+' more XP');
    if(next&&!weightMet)remaining.push('a catch of '+target+' or more');
    const hint=v.ready?'Break through to '+next.name:next?'You need '+remaining.join(' and ')+'.':'Highest rank achieved';
    const hud=$('rank-toggle');
    hud.hidden=!record;hud.className=v.ready?'can-advance':'';
    hud.title=label(current)+' · '+xp+' · '+hint;
    hud.ariaLabel='Open cultivation. '+hud.title;
    $('rank-hud-icon').className=$('rank-crest').className=crest(current);
    $('rank-hud-name').textContent=label(current);
    $('rank-hud-xp').textContent=xp;
    $('rank-hud-action').textContent=v.ready?'Rank up':'';
    $('rank-tier').textContent='Cultivation rank '+(current.id+1);
    $('rank-count').textContent=(current.id+1)+' of '+RANKS.length;
    $('rank-name').textContent=current.name;
    $('rank-xp').textContent=xp;
    $('rank-hud-bar').style.transform=$('rank-bar').style.transform='scaleX('+ratio+')';
    $('rank-catches').textContent=number(p.catches);$('rank-shares').textContent=number(p.shares);
    $('rank-best').textContent=p.best?number(p.best)+' lb':'—';
    $('rank-crew-best').textContent=p.crew_best?number(p.crew_best)+' lb':'—';
    $('rank-trial').className='rank-trial'+(v.ready?' ready':'');
    $('rank-next').textContent=next?'Next · '+label(next):'Highest rank achieved';
    $('rank-conditions').textContent=!next?'All cultivation ranks earned.':v.ready?
      'Ready! Break through for '+ATTRIBUTE_RULES.points_per_rank+' attribute points.':
      (xpMet?'✓ XP earned':number(next.xp-p.xp)+' XP to go')+'   ·   '+(weightMet?'✓ Catch goal met':'Best catch '+number(v.best)+' / '+target);
    drawGuide();
    $('rank-breakthrough').disabled=!record||!v.ready||pending;
    $('rank-breakthrough').hidden=!next;
    const build=buildView(record);
    $('attribute-points').textContent=build.free+' / '+build.points+' points available';
    for(let i=0;i<ATTRIBUTES.length;i++){
      $('attribute-value-'+i).textContent=build.a[i]+' / '+ATTRIBUTE_RULES.cap;
      $('attribute-effect-'+i).textContent=build.effects[i];
      $('attribute-add-'+i).disabled=!record||pending||build.free<1||build.a[i]>=ATTRIBUTE_RULES.cap;
    }
    $('attribute-reset').disabled=!record||pending||build.free===build.points;
    $('mastery-active').textContent=MASTERY_SCHOOLS[record?.stance??0]??'None';
    for(let school=1;school<=4;school++){
      const m=schoolMastery(record,school);
      $('mastery-level-'+school).textContent=MASTERY_TIERS[m.tier]+' · '+m.xp+(m.next===null?' XP · MAX':' / '+m.next+' XP');
      $('mastery-effect-'+school).textContent=m.description;
      $('mastery-equip-'+school).textContent=m.active?'Active':'Equip';
      $('mastery-equip-'+school).disabled=!record||pending||m.active||m.tier===0;
    }
    $('mastery-clear').disabled=!record||pending||!record.stance;
  }
  $('rank-breakthrough').onclick=()=>{
    const v=rankView(record);
    if(!record||!v.ready||pending)return;
    pending=true;$('rank-feedback').textContent='Requesting breakthrough…';render();send('breakthrough',{rank:v.next.id});
  };
  function allocate(attributes){
    if(!record||pending)return;
    pending=true;render();$('rank-feedback').textContent='Requesting attribute allocation…';
    send('set_build',{revision:buildView(record).revision,attributes});
  }
  for(let i=0;i<ATTRIBUTES.length;i++)$('attribute-add-'+i).onclick=()=>{
    const b=buildView(record);if(!record||pending||b.free<1||b.a[i]>=ATTRIBUTE_RULES.cap)return;
    const a=b.a.slice();a[i]++;allocate(a);
  };
  $('attribute-reset').onclick=()=>{const b=buildView(record);if(b.free!==b.points)allocate([0,0,0,0,0]);};
  function stance(school){
    if(!record||pending||school===record.stance||(school!==0&&!schoolMastery(record,school).tier))return;
    pending=true;render();$('rank-feedback').textContent='Requesting school stance…';
    send('set_stance',{revision:buildView(record).revision,school});
  }
  for(let school=1;school<=4;school++)$('mastery-equip-'+school).onclick=()=>stance(school);
  $('mastery-clear').onclick=()=>stance(0);
  return {
    record(){return record;},
    receive(p){record=p;pending=false;render();},
    reset(){record=null;pending=false;$('rank-feedback').textContent='';render();},
    notice(text){if(!text.startsWith('Rank:'))return;pending=false;$('rank-feedback').textContent=text.slice(5).trim();render();}
  };
}
