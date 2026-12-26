// Server snapshots, not predicted resource changes.
import data from './combat.json' with {type:'json'};
export const ATTACKS=data.attacks;
export const COMBAT_PROFILES=data.profiles;
export const TACTICS=['reel','brace','release'];
export const TACTIC_TEXT={
  reel:'Full pulling power and score. Costs endurance and raises tension.',
  brace:'Half pulls (rounded up) and score. Lower tension; recover 4 endurance.',
  release:'No pulls or score. Recover 30 endurance and reduce tension by 35.'
};
function combatCue(line,pending,closed){
  if(line.last_overload)return 'Tension overload! +1 line damage.';
  if(line.last_exhausted)return 'Exhausted. Reel power reduced.';
  if(closed)return 'Check closed. Waiting for the result…';
  if(line.chosen)return 'Complete the check to '+line.tactic+'.';
  if(pending)return 'Confirming tactic…';
  if(line.tension>=70)return 'High tension. Brace or release.';
  if(line.endurance<20)return 'Low endurance. Release to recover.';
  return '';
}
export function validCombat(c){
  return !!c&&Number.isInteger(c.stamina)&&Number.isInteger(c.stamina_max)&&c.stamina>=0&&c.stamina_max>=c.stamina&&c.stamina_max>0&&
    Number.isInteger(c.intensity)&&c.intensity>=1&&c.intensity<=4&&Object.hasOwn(ATTACKS,c.attack)&&Number.isInteger(c.damage)&&Number.isInteger(c.damage_limit)&&
    !!c.line&&Number.isInteger(c.line.tension)&&c.line.tension>=0&&c.line.tension<100&&Number.isInteger(c.line.endurance)&&
    Number.isInteger(c.line.endurance_max)&&c.line.endurance_max>=100&&c.line.endurance_max<=164&&c.line.endurance>=0&&c.line.endurance<=c.line.endurance_max&&TACTICS.includes(c.line.tactic)&&typeof c.line.chosen==='boolean'&&typeof c.line.opening==='boolean'&&['none','countered','pressured','exposed'].includes(c.line.reaction);
}
export function createCombatUI($,send){
  let round=null,state=null,pending=false,closed=false,last='';
  function render(){
    $('combat-hud').hidden=!state;
    if(!state)return;
    const l=state.line,key=JSON.stringify([state,pending,closed]);if(key===last)return;last=key;
    for(const [id,value,max] of [['stamina',state.stamina,state.stamina_max],['tension',l.tension,100],['endurance',l.endurance,l.endurance_max]]){
      const meter=$('combat-'+id);meter.max=max;meter.value=value;
      $('combat-'+id+'-text').textContent=value+' / '+max;
    }
    $('combat-tension').dataset.danger=l.tension>=70?'high':l.tension>=45?'medium':'low';
    $('combat-damage').textContent='Line '+state.damage+' / '+state.damage_limit+' damage';
    $('combat-cue').textContent=combatCue(l,pending,closed);
    const attack=ATTACKS[state.attack];
    $('combat-attack').textContent=attack.name;
    $('combat-attack').dataset.attack=state.attack;
    const steady=state.attack==='steady';
    $('combat-counter').textContent=steady?'':attack.counter;
    $('attack-info').hidden=steady;
    $('attack-effect').textContent=attack.description;
    for(const name of TACTICS){
      const matches=!steady&&attack.counter.toLowerCase().includes(name);
      $('tactic-'+name).dataset.counter=String(matches);
    }
    $('combat-opening').hidden=!l.opening;
    $('combat-opening').textContent=l.opening?'Opening! Your next pull deals 1 extra damage.':'';
    $('combat-reaction').textContent=l.reaction==='countered'?'Counter successful!':l.reaction==='pressured'?'Fish attack not countered.':l.reaction==='exposed'?'Opening exploited: +1 damage.':'';
    $('combat-choice').textContent=pending?'Requesting tactic…':l.chosen?'Locked: '+l.tactic:'Default: reel';
    for(const name of TACTICS){const b=$('tactic-'+name);b.disabled=closed||pending||l.chosen;b.dataset.active=l.tactic===name?'true':'false';b.title=TACTIC_TEXT[name];b.setAttribute('aria-pressed',String(l.tactic===name));}
  }
  function reset(){round=null;state=null;pending=false;closed=false;last='';render();}
  function begin(f){
    if(!validCombat(f.combat)){reset();return;}
    if(round!==f.round){round=f.round;pending=false;closed=false;state=f.combat;}
    else if((!state?.line.chosen||f.combat.line.chosen)&&(f.combat.recovery?.[0]??0)>=(state?.recovery?.[0]??0)){state=f.combat;if(state.line.chosen)pending=false;}
    render();
  }
  function receive(m){if(m.round!==round||!validCombat(m.combat)||(!m.combat.line.chosen&&m.source!=='supply')||(state?.line.chosen&&!m.combat.line.chosen))return false;state=m.combat;if(state.line.chosen)pending=false;render();return true;}
  function choose(tactic){if(!state||closed||pending||state.line.chosen||!TACTICS.includes(tactic))return false;pending=true;render();send('tactic',{round,tactic});return true;}
  function update(sent){if(closed!==!!sent){closed=!!sent;render();}}
  function notice(message){if(message.startsWith('Combat:')&&pending){pending=false;render();}}
  for(const name of TACTICS)$('tactic-'+name).onclick=()=>choose(name);
  return {reset,begin,receive,choose,update,notice};
}
