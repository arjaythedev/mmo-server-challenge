import assert from 'node:assert/strict';
import {createCombatUI,validCombat,ATTACKS,COMBAT_PROFILES} from '../web/combat-ui.js';
const snapshot={stamina:24,stamina_max:24,intensity:4,attack:'steady',line:{tension:20,endurance:100,endurance_max:100,tactic:'reel',chosen:false,last_overload:false,last_exhausted:false,opening:false,reaction:'none'},damage:0,damage_limit:4};
assert(validCombat(snapshot));assert(!validCombat({...snapshot,stamina:25}));assert(!validCombat({...snapshot,line:{...snapshot.line,tension:100}}));
assert(validCombat({...snapshot,line:{...snapshot.line,endurance:155,endurance_max:155}}));
assert(validCombat({...snapshot,line:{...snapshot.line,endurance:164,endurance_max:164}}));
assert(!validCombat({...snapshot,line:{...snapshot.line,endurance:165,endurance_max:165}}));
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{dataset:{},setAttribute(){}});return nodes.get(id);};
const actions=[],ui=createCombatUI($,(op,args)=>actions.push({op,...args}));
ui.reset();assert($('combat-hud').hidden);
ui.begin({round:5});assert($('combat-hud').hidden);
ui.begin({round:6,combat:snapshot});assert(!$('combat-hud').hidden);
assert.equal($('combat-stamina').value,24);assert.equal($('combat-endurance').max,100);assert.equal($('combat-choice').textContent,'Default: reel');
$('tactic-release').onclick();$('tactic-brace').onclick();
assert.deepEqual(actions,[{op:'tactic',round:6,tactic:'release'}]);assert($('tactic-reel').disabled);
assert(!ui.receive({round:5,combat:{...snapshot,line:{...snapshot.line,tactic:'release',chosen:true}}}));
assert(ui.receive({round:6,combat:{...snapshot,line:{...snapshot.line,tactic:'release',chosen:true}}}));
assert.equal($('combat-choice').textContent,'Locked: release');
assert.equal($('combat-cue').textContent,'Complete the check to release.');
ui.begin({round:6,combat:snapshot});assert.equal($('combat-choice').textContent,'Locked: release');assert(!ui.choose('reel'));
ui.begin({round:7,combat:{...snapshot,stamina:20,line:{...snapshot.line,tension:72,endurance:80}}});
assert.equal($('combat-tension').dataset.danger,'high');assert(!$('tactic-brace').disabled);
assert.match($('combat-cue').textContent,/High tension/);
ui.update(true);assert.match($('combat-cue').textContent,/Check closed/);assert(!ui.choose('brace'));assert($('tactic-brace').disabled);
ui.begin({round:8,combat:snapshot});assert(ui.choose('brace'));ui.notice('Combat: That fishing check has ended.');
ui.reset();assert($('combat-hud').hidden);assert(!ui.choose('release'));
ui.begin({round:9,combat:snapshot});assert(ui.receive({round:9,source:'supply',combat:{...snapshot,line:{...snapshot.line,tension:0}}}));assert.equal($('combat-tension').value,0);assert(!$('tactic-brace').disabled);
assert(!ui.receive({round:8,source:'supply',combat:snapshot}));
ui.begin({round:10,combat:{...snapshot,recovery:[0,0]}});
assert(ui.receive({round:10,source:'supply',combat:{...snapshot,recovery:[1,1],line:{...snapshot.line,tension:0}}}));
ui.begin({round:10,combat:{...snapshot,recovery:[0,0]}});assert.equal($('combat-tension').value,0);
assert.equal(COMBAT_PROFILES.length,37);
assert.equal(new Set(COMBAT_PROFILES.map(p=>p.species)).size,37);
for(const p of COMBAT_PROFILES){assert.equal(p.phases.length,p.species===17?5:(p.species>=18&&p.species<=21||p.species>=50&&p.species<=53)?3:1);for(const pattern of p.phases){assert(pattern.length>0);for(const attack of pattern){assert(attack!=='steady'&&Object.hasOwn(ATTACKS,attack));}}}
assert(!validCombat({...snapshot,attack:'unknown'}));
assert(!validCombat({...snapshot,line:{...snapshot.line,opening:'yes'}}));
for(const [species,signature] of [[18,'dragon_crush'],[19,'mirror'],[20,'bulwark'],[21,'storm_rend']]){
 const p=COMBAT_PROFILES.find(p=>p.species===species);assert(p.phases.every(phase=>phase[0]===signature));
}
for(const attack of Object.keys(ATTACKS).filter(a=>a!=='steady')){
  ui.begin({round:100+Object.keys(ATTACKS).indexOf(attack),combat:{...snapshot,attack}});
  assert.equal($('combat-attack').textContent,ATTACKS[attack].name);
  assert($('combat-counter').textContent.includes(ATTACKS[attack].counter));
  assert.equal($('combat-attack').dataset.attack,attack);
}
ui.begin({round:200,combat:{...snapshot,line:{...snapshot.line,opening:true,reaction:'countered'}}});
assert(!$('combat-opening').hidden);assert.equal($('combat-reaction').textContent,'Counter successful!');
ui.begin({round:201,combat:{...snapshot,line:{...snapshot.line,reaction:'exposed'}}});
assert($('combat-opening').hidden);assert.equal($('combat-reaction').textContent,'Opening exploited: +1 damage.');
ui.reset();assert($('combat-hud').hidden);
console.log('Advanced combat resource snapshots, 37 species profiles, attack telegraphs, openings, tactic locks and stale confirmations passed.');
