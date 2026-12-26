import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {firstCatchLine,headVoice} from '../web/harbor-voices.js';
import {createQuestUI,hasFirstCatch} from '../web/quest-ui.js';

const root=new URL('../web/',import.meta.url);
const read=file=>readFileSync(new URL(file,root),'utf8');
// Check the shipped copy only. Player names and chat remain unrestricted.
for(const file of readdirSync(root).filter(name=>/\.(js|json|html)$/.test(name))){
  assert.doesNotMatch(read(file).normalize('NFC'),/[\u0102\u0103\u0110\u0111\u01a0\u01a1\u01af\u01b0\u1ea0-\u1ef9\p{Script=Han}]/u,
    'Review untranslated text in '+file);
}
function distinct(lines,group){
  assert(lines.every(s=>typeof s==='string'&&s.trim()),group+' has missing lines');
  assert.equal(new Set(lines).size,lines.length,group+' has duplicate lines');
}
const quests=JSON.parse(read('quests.json'));
distinct(quests.flatMap(q=>[q.brief,q.active,q.complete]),'Quest conversations');
const masters=JSON.parse(read('masters.json'));
distinct(masters.flatMap(m=>[m.greeting,m.advice]),'Island teachers');
const guides=[headVoice(0),headVoice(1),headVoice(2),headVoice(0,true)];
distinct(guides.flatMap(v=>[v.welcome,v.early,v.reported,v.active,v.again,v.complete,v.help,
  v.local,v.question,v.story,v.follow,v.answer]),'First catch conversations');
const catchRow=[99,34,1];
for(const guide of guides){
  assert.match(firstCatchLine(guide,'ready',true,catchRow),/99 lb Ternhaven Silverfin/);
  assert.doesNotMatch(firstCatchLine(guide,'ready',true,null),/null|undefined|NaN| lb /);
}
const fields={};
const find=id=>fields[id]??={dataset:{},children:[]};
const ui=createQuestUI(find,()=>assert.fail('Reading dialogue cannot advance quests'),()=>true,()=>0);
const speech=()=>find('head-speech').textContent;
assert.equal(hasFirstCatch({count:0},{catches:0,shares:1}),false);
assert.equal(hasFirstCatch({count:1},null),true);
ui.receive('available',hasFirstCatch({count:0},{catches:1}),null);
ui.open();
assert.equal(speech(),guides[0].reported);
ui.receive('ready',true,null);
assert.equal(find('quest-action').textContent,'Here’s what happened.');
ui.receive('available',true,catchRow);
ui.open(false,1);
assert.equal(speech(),guides[1].early);
ui.receive('active');
ui.open(false,2);
assert.equal(speech(),guides[2].active);
ui.open(false,2);
ui.receive('active');
assert.equal(speech(),guides[2].again);
ui.receive('ready',true,catchRow);
ui.open(true);
assert.equal(speech(),guides[3].ready('99 lb Ternhaven Silverfin'));
ui.receive('complete');
assert.equal(speech(),guides[3].complete);
ui.open(false,0);
assert.equal(speech(),guides[0].later);
console.log(quests.length+' quest conversations, '+masters.length+' teachers, three village heads and radio dialogue checked.');
