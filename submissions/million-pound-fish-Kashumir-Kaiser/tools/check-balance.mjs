import assert from 'node:assert/strict';
import {BALANCE,upgradeCost,canUpgrade,rodPulls,openPulls,regionalPulls} from '../web/balance.js';
import {SPECIES,BASE_SPECIES_COUNT} from '../web/fish-visuals.js';
import {expedition,expeditionLedger,workshopLock} from '../web/expedition.js';
import rules from '../web/expedition.json' with {type:'json'};
import bosses from '../web/bosses.json' with {type:'json'};

assert.deepEqual(BALANCE.upgrades.map(c=>[c.materials,c.coins]),[[1,0],[6,120],[16,500],[32,1300]]);
assert.equal(upgradeCost(4),null);
// Quest IDs are interleaved by school. Only completed chapters count.
const chapters=(...ids)=>Array.from({length:20},(_,i)=>[ids.includes(i+1)?4:3]);
const school_quests=chapters(4,12);
for(const part of ['blank','line'])for(let level=0;level<4;level++){
  const c=upgradeCost(level),m={[part]:level,cash:c.coins,material:c.materials,finish:null,school_quests};
  assert(canUpgrade(m,part));assert(!canUpgrade({...m,material:c.materials-1},part));
  if(c.coins)assert(!canUpgrade({...m,cash:c.coins-1},part));
  assert(!canUpgrade({...m,finish:100},part));
  assert.equal(canUpgrade({...m,school_quests:chapters()},part),level<2);
  assert.equal(canUpgrade({...m,school_quests:chapters(4)},part),level<3);
  assert.equal(workshopLock(m,level),'');
}
for(let level=0;level<=4;level++){
  assert.equal(rodPulls(level,0),0);assert.equal(rodPulls(level,150),level+1);
}
assert.deepEqual([84,85,109,110,124,125].map(q=>rodPulls(4,q)),[2,3,3,4,4,5]);
assert.equal(openPulls(409),3);assert.equal(openPulls(4009),12);
for(let i=1;i<=4;i++){
  const [common,uncommon,rare]=SPECIES.filter(s=>s.region===i&&s.chance>0);
  assert(regionalPulls(common,common.max)<regionalPulls(uncommon,uncommon.max));
  assert(regionalPulls(uncommon,uncommon.max)<regionalPulls(rare,rare.min));
  assert.equal(regionalPulls(rare,rare.max),rare.pulls+2);
  assert(Math.ceil(rare.pulls/rodPulls(4,150))>=3);
}
assert.equal(SPECIES[16].pulls,BALANCE.leviathan_pulls[0]);
const leviathan=BALANCE.leviathan_pulls.reduce((a,b)=>a+b,0);
assert.equal(leviathan,236);assert.equal(BALANCE.leviathan_phases.length,5);assert.equal(BALANCE.leviathan_pulls.length,5);
assert(bosses.every(b=>b.phases.reduce((a,p)=>a+p.pulls,0)<leviathan));
// Exhaustively enumerate the starter rolls; do not assume a best-case reward.
const weights=Array.from({length:400},(_,i)=>i+10);
const average=xs=>xs.reduce((a,x)=>a+x,0)/xs.length;
assert.equal(average(weights.map(w=>10+Math.floor(w/4))),62);
assert.equal(average(weights.map(w=>Math.min(12,1+Math.floor(w/200)))),1.55);
assert.equal(average(weights.map(w=>Math.ceil(openPulls(w)/rodPulls(1)))),2);
assert.equal(BALANCE.upgrades.reduce((n,c)=>n+c.materials,0),55);
assert.equal(BALANCE.upgrades.reduce((n,c)=>n+c.coins,0),1920);
assert.equal(BALANCE.leviathan_pulls.reduce((n,p)=>n+Math.ceil(p/rodPulls(1)),0),118);
assert.equal(BALANCE.leviathan_pulls.reduce((n,p)=>n+Math.ceil(p/rodPulls(4)),0),49);
console.log('Shared upgrade costs, quality-gated rods, weight progression, Leviathan budgets and progression model passed.');


// Keep the client journal in step with the five shared expedition gates.
assert.deepEqual(rules.stages.map(r=>[r.rank,r.blank,r.line,r.seals,r.skills,r.guardians]),[
  [1,2,1,1,0,0],[2,3,2,1,1,0],[3,3,3,2,2,0],[3,4,3,2,2,1],[4,4,3,2,2,1],
]);
assert.equal(rules.skill_xp,10);
const discovery=id=>1<<(id-BASE_SPECIES_COUNT-1);
const element=tag=>({tag,dataset:{},children:[],append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items}});
globalThis.document={createElement:element};
const ledger=element('details');
const fresh=expedition(null,null);
assert(fresh.stages.every(s=>s.needs.includes('Report your first fish to a village head')));
assert.equal(fresh.next.name,'Sunlit shelf');
expeditionLedger(ledger,fresh);
assert.match(ledger.children[0].textContent,/0 \/ 5$/);
assert(ledger.children.slice(2).every(row=>row.dataset.state==='locked'));
for(const ids of [[42,44,46,48],[43,45,47,49]]){
  // Either species in each previous band qualifies. A creel item cannot
  // substitute for the personal discovery bit in either field.
  let seen=0;
  for(const [i,r] of rules.stages.entries()){
    const m={quest:'complete',blank:r.blank,line:r.line,school_quests:r.seals===2?chapters(9,12):chapters(12),
      boss_cleared:r.guardians?8:0,fish:[1_000_000,10_000,17]};
    const p={rank:r.rank,technique_xp:Array(r.skills).fill(10)};
    const run=expedition(m,p,seen);
    assert.equal(run.next,run.stages[i]);
    assert.deepEqual(run.next.needs,[]);
    assert.equal(run.medals,r.seals);
    assert.equal(run.skills,r.skills);
    assert.equal(run.guardians,r.guardians);
    expeditionLedger(ledger,run);
    const rows=ledger.children.slice(2);
    assert.equal(rows.length,5);
    assert.deepEqual(rows.map(row=>row.dataset.state),rows.map((_,n)=>n<i?'complete':n===i?'active':'locked'));
    assert.equal(rows[i].children[0].textContent,(i+1)+'. '+run.next.name+' · '+r.title);
    assert.equal(rows[i].children[1].textContent,r.task);
    function gated(player,progress,reason,mask=seen){
      const locked=expedition({...m,...player},{...p,...progress},mask);
      const needs=locked.stages[i].needs;
      assert.equal(needs.length,1);
      assert.match(needs[0],reason);
      expeditionLedger(ledger,locked);
      assert.equal(ledger.children[i+2].dataset.state,'locked');
      assert.equal(ledger.children[i+2].children[1].textContent,needs[0]);
    }
    gated({quest:'active'},{},/^Report/);
    gated({school_quests:r.seals===2?chapters(12):chapters()},{},/^Earn/);
    gated({blank:r.blank-1},{},/^Fit blank/);
    gated({line:r.line-1},{},/^Fit blank/);
    gated({},{rank:r.rank-1},/^Reach/);
    if(r.guardians)gated({boss_cleared:16},{},/^Defeat/);
    if(r.skills)gated({},{technique_xp:[9,...p.technique_xp.slice(1)]},/^Train/);
    for(let j=0;j<i;j++)gated({},{},new RegExp('^Land a fish in '+run.stages[j].name+'$'),seen&~discovery(ids[j]));
    if(i<4)seen|=discovery(ids[i]);
    else{
      const finished=expedition({...m,species_seen:1<<16},p,seen);
      assert.equal(finished.next,undefined);
      expeditionLedger(ledger,finished);
      assert.match(ledger.children[0].textContent,/5 \/ 5$/);
      assert(ledger.children.slice(2).every(row=>row.dataset.state==='complete'));
    }
  }
}
delete globalThis.document;
console.log('Verified workshop chapters, expedition prerequisites, depth discoveries and all five journal stages.');
