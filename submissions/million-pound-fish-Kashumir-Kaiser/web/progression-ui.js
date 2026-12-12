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
    effects:[`+${Math.floor(a[0]/r.strength_step)} pulls at quality ${r.strength_quality}+`,`+${a[1]*r.control_pct}% contribution`,`+${Math.floor(a[2]/r.endurance_step)} line damage capacity`,`Start ${60+a[3]*r.focus_start} · recover ${15+Math.floor(a[3]/r.focus_regen_step)} per hit`,`+${a[4]*r.luck_pct} percentage points regional rare chance` ]};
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
  function render(){
    const v=rankView(record),{p,current,next}=v;
    $('rank-name').textContent=current.name+' · '+current.title;
    $('rank-xp').textContent=number(p.xp)+' XP'+(next?' / '+number(next.xp):' · highest rank');
    $('rank-bar').style.transform='scaleX('+v.progress+')';
    $('rank-catches').textContent=number(p.catches);$('rank-shares').textContent=number(p.shares);
    $('rank-best').textContent=p.best?number(p.best)+' lb':'—';
    $('rank-crew-best').textContent=p.crew_best?number(p.crew_best)+' lb':'—';
    $('rank-next').textContent=next?'Next: '+next.name+' · '+next.title:'Highest rank achieved';
    $('rank-conditions').textContent=next?'Experience: '+number(p.xp)+' / '+number(next.xp)+' XP · qualifying catch: '+number(v.best)+' / '+number(next.weight)+' lb':'Continue fishing to improve your record.';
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
