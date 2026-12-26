import assert from 'node:assert/strict';
import {COMPONENTS,SLOTS,componentState,kitView,createTackleUI,refinementView,componentLevel,refinementState,validRelics} from '../web/tackle-ui.js';
assert.equal(COMPONENTS.length,16);assert.equal(SLOTS.length,4);
for(const d of COMPONENTS.slice(0,12)){
 const m={boat:true,kit:[0,[0,0,0,0],7,8],cash:d.coins,material:d.materials,regional_parts:[12,12,12,12],blank:4,line:4,blueprints:15,boss_cleared:15};
 assert(componentState(m,d,d.region).canForge);
 assert(!componentState({...m,cash:d.coins-1},d,d.region).canForge);
 assert(!componentState({...m,material:d.materials-1},d,d.region).canForge);
 assert(!componentState({...m,boat:false},d,d.region).canForge);
 assert(!componentState({...m,kit:[0,[0,0,0,0],7,0]},d,d.region).canForge);
 if(d.tier){assert(!componentState({...m,blueprints:0},d,d.region).canForge);assert(!componentState(m,d,0).canForge);}
 else assert(componentState(m,d,0).canForge);
 if(d.tier===2)assert(!componentState({...m,boss_cleared:0},d,d.region).canForge);
 const owned={...m,kit:[1<<(d.id-1),[0,0,0,0],8,8]};
 assert(!componentState(owned,d,d.region).canForge);assert(componentState(owned,d,0).canEquip);
}
const node=()=>({children:[],dataset:{},append(...v){this.children.push(...v)},replaceChildren(...v){this.children=v}});
globalThis.document={createElement:node};
const map=new Map(),$=id=>{if(!map.has(id))map.set(id,node());return map.get(id)};
let now=0;const actions=[],ui=createTackleUI($,(op,args)=>actions.push({op,...args}),()=>now);
let m={boat:true,kit:[0,[0,0,0,0],0,8],cash:5000,material:100,regional_parts:[20,20,20,20],blank:4,line:4,blueprints:15,boss_cleared:15};
ui.reset();assert.equal(kitView(null).owned,0);
ui.render(m,1);assert.equal($('tackle-list').children.length,4);
let btn=$('tackle-list').children[0].children[4].children[3];assert(!btn.disabled);btn.onclick();btn.onclick();
assert.deepEqual(actions,[{op:'forge_component',component:3,revision:0}]);
m={...m,kit:[4,[0,0,0,0],1,8]};ui.render(m,1);
btn=$('tackle-list').children[0].children[4].children[3];assert.equal(btn.textContent,'Equip');btn.onclick();
assert.deepEqual(actions.at(-1),{op:'equip_component',slot:0,component:3,revision:1});
m={...m,kit:[4,[3,0,0,0],2,8]};ui.render(m,0);assert($('tackle-summary').textContent.includes('Dragonheart Flywheel'));
$('tackle-list').children[0].children[1].onclick();assert.deepEqual(actions.at(-1),{op:'equip_component',slot:0,component:0,revision:2});
ui.notice('Tackle: Loadout changed. Review your components.');assert(!$('tackle-list').children[0].children[1].disabled);
const original=$('tackle-list').children;ui.tick(m,0);assert.equal($('tackle-list').children,original);
$('tackle-list').children[0].children[1].onclick();assert($('tackle-list').children[0].children[1].disabled);now=8001;ui.tick(m,0,now);assert(!$('tackle-list').children[0].children[1].disabled);
for(const d of COMPONENTS.slice(0,12)){
 assert.equal(d.refinements.length,3);assert.equal(d.refinements[2].cores,1);
 const max={...m,kit:[4095,[3,6,9,12],9,8],refine:[0,[99,99,99,99]],cash:100000,material:1000,regional_parts:[100,100,100,100]};
 for(let l=0;l<3;l++){
   const v={...max,refine:[l<<((d.id-1)*2),[99,99,99,99]]};
   assert.equal(componentLevel(v,d.id),l);assert(refinementState(v,d,d.region).canRefine);
   assert(!refinementState(v,d,0).canRefine);
   assert(!refinementState({...v,cash:0},d,d.region).canRefine);
   assert(!refinementState({...v,material:0},d,d.region).canRefine);
   assert(!refinementState({...v,regional_parts:[0,0,0,0]},d,d.region).canRefine);
   assert(!refinementState({...v,kit:[4095,[3,6,9,12],9,d.refinements[l].min_rank-1]},d,d.region).canRefine);
   assert(!refinementState({...v,kit:[0,[0,0,0,0],9,8]},d,d.region).canRefine);
   if(l===2){assert(!refinementState({...v,refine:[v.refine[0],[0,0,0,0]]},d,d.region).canRefine);assert(!refinementState({...v,boss_cleared:0},d,d.region).canRefine);}
 }
 assert(!refinementState({...max,refine:[0xffffff,[99,99,99,99]]},d,d.region).canRefine);
}
ui.reset();m={...m,kit:[4,[3,0,0,0],10,8],refine:[0,[2,0,0,0]],cash:10000,material:200,regional_parts:[100,100,100,100]};ui.render(m,1);
let upgrade=$('tackle-list').children[0].children[4].children[5];assert(!upgrade.disabled);upgrade.onclick();upgrade.onclick();
assert.deepEqual(actions.at(-1),{op:'refine_component',component:3,revision:10});
m={...m,kit:[4,[3,0,0,0],11,8],refine:[16,[2,0,0,0]]};ui.render(m,1);
assert($('tackle-summary').textContent.includes('Dragonheart Flywheel +1'));assert($('guardian-cores').textContent.includes('Dragonheart Core ×2'));
assert($('tackle-list').children[0].children[4].children[1].textContent.includes('115+'));
m={...m,kit:[4,[3,0,0,0],12,8],refine:[48,[1,0,0,0]]};ui.render(m,1);
assert.equal($('tackle-list').children[0].children[4].dataset.masterwork,'true');
assert.equal($('tackle-list').children[0].children[4].children.at(-1).textContent,'Masterwork · Maximum refinement');
assert(validRelics([15,99,0xffffffff]));assert(!validRelics([0,1,0]));assert(!validRelics([15,100,0]));assert(!validRelics([7,0,0]));
for(const d of COMPONENTS.slice(12)){
 const v={...m,kit:[4095,[0,0,0,0],50,6],refine:[0xffffff,[2,2,2,2]],blank:4,line:4,cash:5000,material:100,regional_parts:[30,30,30,30]};
 const r=[15,1,50];
 assert(componentState(v,d,d.region,r).canForge);
 assert(!componentState(v,d,d.region,null).canForge);
 assert(!componentState(v,d,d.region,[15,1,49]).canForge);
 assert(!componentState(v,d,d.region,[0,0,50]).canForge);
 assert(!componentState(v,d,d.region,[15,0,50]).canForge);
 assert(!componentState({...v,refine:[0,[2,2,2,2]]},d,d.region,r).canForge);
 assert(!componentState({...v,refine:[0xffffff,[1,1,1,1]]},d,d.region,r).canForge);
 assert(!componentState({...v,kit:[4095,[0,0,0,0],50,5]},d,d.region,r).canForge);
 assert(!componentState({...v,blank:3},d,d.region,r).canForge);
 assert(!componentState({...v,line:3},d,d.region,r).canForge);
 assert(!componentState({...v,boss_cleared:0},d,d.region,r).canForge);
 assert(!componentState(v,d,0,r).canForge);
 assert(!componentState({...v,cash:d.coins-1},d,d.region,r).canForge);
 assert(!refinementState({...v,kit:[65535,[13,14,15,16],50,8]},d,d.region).canRefine);
}
ui.reset();m={...m,kit:[4095,[3,0,0,0],20,6],refine:[0xffffff,[3,3,3,3]],cash:10000,material:200,regional_parts:[100,100,100,100]};
ui.render(m,1);let myth=$('tackle-list').children[0].children[5];assert(myth.children[3].disabled);
assert(ui.receiveRelics([15,2,20]));myth=$('tackle-list').children[0].children[5];assert(!myth.children[3].disabled);myth.children[3].onclick();myth.children[3].onclick();
assert.deepEqual(actions.at(-1),{op:'forge_component',component:13,revision:20});
m={...m,kit:[8191,[3,0,0,0],21,6],refine:[0xffffff,[1,3,3,3]]};ui.render(m,1);assert(ui.receiveRelics([15,1,21]));
assert(!ui.receiveRelics([15,2,20]));assert($('guardian-cores').textContent.includes('Leviathan essence ×1'));
const newView=$('tackle-list').children;assert(ui.receiveRelics([15,1,21]));assert.equal($('tackle-list').children,newView);
myth=$('tackle-list').children[0].children[5];assert.equal(myth.children[3].textContent,'Equip');myth.children[3].onclick();
assert.deepEqual(actions.at(-1),{op:'equip_component',slot:0,component:13,revision:21});
m={...m,kit:[8191,[13,0,0,0],22,6]};ui.render(m,1);ui.receiveRelics([15,1,22]);assert($('tackle-summary').textContent.includes('Abyssal Tidewheel'));assert.equal($('tackle-list').children[0].children[5].children.length,4);
console.log('16 components, 36 refinements, mythical recipes, relic synchronization and revision-safe requests passed.');
