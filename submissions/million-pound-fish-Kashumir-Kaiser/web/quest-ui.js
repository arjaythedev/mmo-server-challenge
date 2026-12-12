// Mirror Place::village_head in fish.rs. Keep quest requests and rewards
// server-authoritative; the UI never advances the quest on its own.
import { starterHeadAt } from './world-layout.js';
export function atVillageHead(x,y,layer){
  return starterHeadAt(x,y,layer);
}
const states={
  available:['Available','Accept quest','Welcome to the green. Would you bring me news of your first catch? You can cast from the beach or the local fishing pier.'],
  active:['In progress','Quest in progress','Stand at the shore or on a fishing pier, cast with Space and land a fish. Then come tell me how it went.'],
  ready:['Ready to report','Report catch & claim reward','You landed one! Tell me about it and take a crafting material. The fish stays in your pack.'],
  complete:['Completed','Quest completed','The village has another angler! Your first-catch tutorial is complete. Your starter skiff was available from the beginning; launch from any shore.']
};
const keys=Object.keys(states);
export function createQuestUI(find,send,near,now){
  let state=null,pending=null,message='';
  function render(){
    const valid=Object.hasOwn(states,state),entry=valid?states[state]:['Waiting for quest data','Quest unavailable','Waiting for your character data. If this persists, reconnect to the updated server.'];
    const button=find('quest-choice');
    button.disabled=!!pending||!valid;
    find('quest-status').textContent=pending?'Waiting for server…':entry[0];
    find('quest-status').dataset.state=valid?state:'loading';
    find('quest-action').textContent=pending?'Sending request…':entry[1];
    find('head-speech').textContent=entry[2];
    find('quest-feedback').textContent=message;
    const step=keys.indexOf(state);
    for(let i=0;i<find('quest-steps').children.length;i++){
      find('quest-steps').children[i].dataset.state=step===3||i<step?'done':i===step?'current':'next';
    }
  }
  function open(){message='';render();}
  function receive(value){
    const previous=state;state=Object.hasOwn(states,value)?value:null;
    if(pending&&state!==pending.from){
      message=state==='complete'?'Reward received: 1 crafting material. Advanced progression unlocked.':state==='active'||state==='ready'?'Quest accepted.':'Quest state updated.';
      pending=null;
    }else if(!pending&&previous!==state){message='';}
    render();
  }
  function click(){
    if(pending||!Object.hasOwn(states,state))return false;
    if(!near()){message='Move closer to a village head on the village green.';render();return false;}
    if(state!=='available'&&state!=='ready'){message=state==='active'?'Land a fish, then return to any village head.':'You have already claimed this reward.';render();return false;}
    pending={from:state,at:now()};message='';
    render();send('first_fish',{turn_in:state==='ready'});return true;
  }
  function notice(text){
    if((text==='Speak to a village head on the village green.'||text==='Speak to Old Tern on the village green.')&&pending){pending=null;message=text;render();return true;}
    return false;
  }
  function frame(){
    if(pending&&now()-pending.at>=8000){pending=null;message='No confirmation received. Try again.';render();}
  }
  function reset(){state=null;pending=null;message='';render();}
  return {open,receive,click,notice,frame,reset};
}
