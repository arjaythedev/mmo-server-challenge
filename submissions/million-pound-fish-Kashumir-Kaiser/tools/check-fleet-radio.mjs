import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {atVillageHead,createQuestUI,hasFirstCatch} from '../web/quest-ui.js';
import {grounds,surface,travelAt} from '../web/grounds.js';

// Execute the client's actual input, menu and frame handlers. Supply only
// the nearby service stubs and DOM surface needed by those handlers.
const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
const part=(a,b)=>{
  const begin=source.indexOf(a),end=source.indexOf(b,begin);
  assert(begin>=0&&end>begin,a);
  return source.slice(begin,end);
};
const make=new Function('atVillageHead','createQuestUI','hasFirstCatch',`
  let me=1,fight=false,ferryRide=false,panel=null,layer=1,x,y,inventory;
  let ferryFinish=null,ferryPending=null,supplyPending=null,masterPending=null,talking=false;
  const nil=()=>null,progressionUI={record:nil},STARTER_ECONOMIES=[],starterVillageAt=nil,art={npcNear:nil,petNear:nil},atShop=nil,talkNearby=nil,atCaptain=nil,nearbySign=nil,
    masterNear=nil,innNear=nil,specialistNear=nil,talkButton={radio:false,hasAttribute(){return this.radio},toggleAttribute(_,value){this.radio=value}},calls=[],nodes={};
  const $=k=>nodes[k]??={dataset:{},children:[]};
  const setText=(k,t)=>$(k).textContent=t;
  ${part('const guideAvailable=', 'function track(')}
  const questUI=createQuestUI($,(op,args)=>calls.push({op,...args}),questReachable,()=>0);
  function showPanel(name){panel=name;if(name==='head-chat')headMenu();}
  ${part('function headMenu()', '$("quest-choice").onclick')}
  ${part('function interact()', 'talkButton.onclick=')}
  ${part('function updateTalk()', '  if(!talking)return;')}
  }
  return {calls,talkButton,open(px,py,mode,quest){
    x=px;y=py;layer=mode;inventory={quest};panel=null;questUI.reset();
    calls.length=0;questUI.receive(quest);interact();updateTalk();updateTalk();
    return panel;
  },click:questUI.click,reply(quest){
    inventory.quest=quest;questUI.receive(quest);updateTalk();return panel;
  },land(){layer=0;updateTalk();return panel;}};
`);
const radio=make(atVillageHead,createQuestUI,hasFirstCatch);
let checked=0;
for(const g of grounds)for(let j=0,y=52;y<10000;y+=140,j++){
  for(let x=52+80*(j%2);x<10000;x+=160){
    const distance=Math.hypot(x-g.x,y-g.y);
    if(distance<450||distance>3900)continue;
    if(![-1.5,1.5].every(a=>[-1.5,1.5].every(b=>surface(Math.floor((x+a)/25),Math.floor((y+b)/25))==='W')))continue;
    for(const quest of ['available','ready']){
      assert.equal(radio.open(x,y,travelAt(x,y),quest),'head-chat');
      assert(radio.talkButton.radio&&!radio.talkButton.disabled);
      assert(radio.click());assert(!radio.click());
      assert.deepEqual(radio.calls,[{op:'first_fish',turn_in:quest==='ready'}]);
      assert.equal(radio.reply(quest==='ready'?'complete':'active'),'head-chat');
      assert.equal(radio.land(),null);
      checked++;
    }
  }
}
assert.equal(checked,9514);
assert.equal(radio.open(3000,4775,1,'complete'),null);
assert.equal(radio.open(3000,4775,2,'available'),null);
assert.equal(radio.open(9437.5,7712.5,0,'ready'),'head-chat');
console.log(checked,'fleet dialogue cases passed, including turn-in and duplicate suppression');
