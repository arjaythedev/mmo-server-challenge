import assert from 'node:assert/strict';
import {GUILDS,validGuildName,guildRank,validGuildState,guildMilestone,canInviteGuild,createGuildUI} from '../web/guild-ui.js';
assert.equal(GUILDS.capacity,8);assert.equal(GUILDS.tiers.length,3);
for(const name of ['Tide Crew','A-1','Four_Seas'])assert(validGuildName(name));
for(const name of ['', 'ab',' A-1','a'.repeat(25),'<script>','---','a\nb'])assert(!validGuildName(name));
const empty=(request=1,serial=1)=>({type:'guild_state',request,serial,message:null,guild:0,name:'',revision:0,self_seat:0,leader:0,members:[],incoming:null,outgoing:null,rank:0,progress:[0,0,0,0],claimed:0,licensed:true});
const guild=(request=1,serial=2,progress=[225,5,1,225],claimed=0)=>({...empty(request,serial),guild:1,name:'Tide Crew',revision:2,self_seat:1,leader:1,members:[[1,10],[2,20]],rank:guildRank(progress),progress,claimed});
assert(validGuildState(empty()));assert(validGuildState(guild()));assert(!validGuildState({...guild(),rank:3}));assert(!validGuildState({...guild(),progress:[1501,40,9,0]}));assert(!validGuildState({...guild(),progress:[100,5,0,101],rank:1}));assert(!validGuildState({...guild(),members:[[1,10],[1,20]]}));
assert(!validGuildState({...guild(),members:[[1,10],[2,10]]}));assert(!validGuildState({...guild(),claimed:8}));assert(!validGuildState({...guild(),members:Array.from({length:9},(_,i)=>[i+1,i+10])}));
for(const t of GUILDS.tiers){
 const p=[t.xp,t.catches,t.legends,t.contribution],g=guild(1,2,p);assert.equal(g.rank,t.id);assert(guildMilestone(g,t.id).ready);assert(!guildMilestone({...g,progress:[...p.slice(0,3),t.contribution-1]},t.id).ready);assert(!guildMilestone({...g,claimed:1<<(t.id-1)},t.id).ready);
}
assert(canInviteGuild(guild(),30,0));assert(!canInviteGuild(guild(),20,0));assert(!canInviteGuild({...guild(),leader:2},30,0));assert(!canInviteGuild({...guild(),outgoing:{target:30,expires:100}},40,50));
const node=()=>({children:[],value:'',append(...c){this.children.push(...c);},replaceChildren(...c){this.children=c;}});
globalThis.document={createElement:()=>node()};
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);};
let now=0,allowed=true;const actions=[],alerts=[],ui=createGuildUI($,(op,args)=>actions.push({op,...args}),id=>'Angler '+id,()=>10,()=>allowed,(id,name)=>alerts.push([id,name]),()=>now);
ui.reset();ui.open(0);assert.deepEqual(actions.at(-1),{op:'guild_board',request:1});assert(ui.receive(empty()));
assert(ui.create('Tide Crew'));assert(!ui.create('Other Crew'));assert.deepEqual(actions.at(-1),{op:'guild_create',request:2,name:'Tide Crew'});
assert(ui.receive(guild(2)));assert(ui.canInvite(30));assert(ui.invite(30));assert.deepEqual(actions.at(-1),{op:'guild_invite',request:3,guild:1,revision:2,target:30});
assert(ui.receive({...guild(3,3),outgoing:{target:30,expires:100}}));assert(!ui.canInvite(40));ui.tick(101);assert(ui.canInvite(40));
assert(ui.claim(1));assert(!ui.claim(1));assert.deepEqual(actions.at(-1),{op:'guild_claim',request:4,guild:1,revision:2,tier:1});
assert(ui.receive(guild(4,4,[225,5,1,225],1)));assert(!ui.claim(1));assert(!ui.claim(2));assert.equal($('guild-claim-1').textContent,'Reward claimed');
allowed=false;ui.tick(102);assert(!ui.manage('leave'));allowed=true;assert(ui.manage('transfer',2));assert.deepEqual(actions.at(-1),{op:'guild_manage',request:5,guild:1,revision:2,operation:'transfer',seat:2});
assert(ui.receive({...guild(5,5,[225,5,1,225],1),leader:2,revision:3}));assert(!ui.manage('kick',2));assert(!ui.receive(guild(null,2)));
assert(ui.manage('leave'));assert(ui.receive({...empty(6,6),claimed:1}));assert(!ui.claim(1));
assert(ui.receive({...empty(null,7),claimed:1,incoming:{guild:2,name:'Moon Fleet',from:30,nonce:4,expires:300}},150));assert.deepEqual(alerts,[[30,'Moon Fleet']]);assert(ui.answer(true));assert.deepEqual(actions.at(-1),{op:'guild_answer',request:7,guild:2,nonce:4,accept:true});
now=9000;ui.tick(151);assert($('guild-feedback').textContent.includes('No confirmation'));assert(!ui.answer(true));
ui.reset();assert(!ui.canInvite(30));console.log('Guild names, eight seats, ranks, claims, invitations, leadership and stale replies passed.');
