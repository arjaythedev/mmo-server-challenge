import assert from 'node:assert/strict';
import {MODES,validMode,fightMode,castCommand,validLineAccess,joinCommand,helperCommand,createEncounterUI} from '../web/encounter-ui.js';
assert.deepEqual(Object.keys(MODES),['public','competitive','private']);
assert(!validMode('__proto__'));assert.equal(fightMode(null),'public');assert.equal(fightMode({access:'private'}),'private');
assert.deepEqual(castCommand('public'),{op:'cast',args:{}});
assert.deepEqual(castCommand('public',2),{op:'cast_boss',args:{boss:2}});
const hunt={hunt:{species:50},window:1};
assert.deepEqual(castCommand('public',0,hunt),{op:'cast_roamer',args:{species:50,window:1}});
for(const mode of ['competitive','private']){
 assert.deepEqual(castCommand(mode),{op:'cast_access',args:{mode}});
 assert.deepEqual(castCommand(mode,2),{op:'cast_access',args:{mode,boss:2}});
 assert.deepEqual(castCommand(mode,0,hunt),{op:'cast_access',args:{mode,species:50,window:1}});
 assert.equal(castCommand(mode,2,hunt),null);
}
assert.equal(castCommand('bad'),null);assert.equal(castCommand('private',256),null);assert.equal(castCommand('private',0,{hunt:{species:50}}),null);
const b=(mode,role,request=1,extra={})=>({target:20,request,line:55,mode,role,slots:1,reserved:0,reason:role?'Ready to join.':'Denied.',...extra});
for(const [mode,role] of [['public',2],['public',3],['competitive',3],['private',2]]){
 const board=b(mode,role);assert(validLineAccess(board));assert.deepEqual(joinCommand(board),{op:'join_access',args:{target:20,line:55,role}});
}
for(const board of [b('competitive',2),b('private',3),b('competitive',3,1,{reserved:1}),b('public',3,1,{slots:5,reserved:1}),b('public',3,1,{line:0}),b('bad',3),b('public',1)])assert(!validLineAccess(board));
assert(validLineAccess(b(null,0,1,{line:null,slots:0})));assert.equal(joinCommand(b('private',0)),null);
assert.deepEqual(helperCommand({owner:20,line:55,mode:'private'}),{op:'join_access',args:{target:20,line:55,role:2}});
assert.deepEqual(helperCommand({owner:20}),{op:'join',args:{target:20}});assert.equal(helperCommand({owner:20,line:55,mode:'competitive'}),null);
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);};
let now=0,near=true;const requests=[],ui=createEncounterUI($,(op,args)=>requests.push({op,...args}),id=>'Angler '+id,()=>near,()=>now);
ui.open();assert.equal(ui.mode(),'public');assert(ui.setMode('private'));assert(!ui.setMode('bad'));assert($('encounter-description').textContent.includes('No intruders'));
assert(ui.inspect(20));assert(!ui.inspect(30));assert.deepEqual(requests.at(-1),{op:'inspect_line',target:20,request:1});
assert(!ui.receive(b('private',2,1,{target:30})));assert(!ui.receive(b('private',2,0)));assert(ui.receive(b('private',0)));assert(!ui.join());
assert(ui.inspect(20));assert(ui.receive(b('private',2,2)));assert.equal($('line-inspection-join').textContent,'Join as helper');
near=false;ui.tick();assert(!ui.join());near=true;assert(ui.join());assert(!ui.join());assert.deepEqual(requests.at(-1),{op:'join_access',target:20,line:55,role:2});
assert(ui.notice('Encounter: Line or access changed.'));assert(!ui.join());
assert(ui.inspect(20));assert(ui.receive(b('competitive',3,3)));assert.equal($('line-inspection-join').textContent,'Compete for catch');
assert(ui.join());assert.deepEqual(requests.at(-1),{op:'join_access',target:20,line:55,role:3});
ui.fight({access:'competitive'});assert($('encounter-current').textContent.includes('Competitive'));assert(!ui.inspect(20));assert(!ui.acceptInvite({owner:20,line:55,mode:'private'}));
ui.fight(null);assert(ui.acceptInvite({owner:20,line:56,mode:'public'}));assert(!ui.acceptInvite({owner:20,line:56,mode:'public'}));
now=8001;ui.tick();assert($('line-inspection-feedback').textContent.includes('No join confirmation'));
assert(ui.inspect(20));ui.close();assert(!ui.receive(b('public',3,4)));ui.reset();assert.equal(ui.mode(),'public');
console.log('Access modes, cast variants, role confirmation, inspection isolation and stale lines passed.');
