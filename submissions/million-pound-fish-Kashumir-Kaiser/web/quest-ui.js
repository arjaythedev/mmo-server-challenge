// Mirror Place::village_head in fish.rs. Keep quest requests and rewards
// server-authoritative; the UI never advances the quest on its own.
import {headVoice,firstCatchLine} from './harbor-voices.js';
import { starterHeadAt } from './world-layout.js';
export function atVillageHead(x,y,layer){
  return starterHeadAt(x,y,layer);
}
// A catch still counts after a sale, even if the quest was never opened.
export const hasFirstCatch=(inventory,record)=>inventory?.count>0||record?.catches>0;
const states={
  available:['Available','I’ll catch one.'],
  active:['In progress','I’ll get to it.'],
  ready:['Ready to report','Here’s my catch.'],
  complete:['Completed','Thanks for the help.']
};
const keys=Object.keys(states);
export function createQuestUI(find,send,near,now){
  let voice=headVoice(0,false),catchRow=null,returning=false;
  const visits=new Map();
  let state=null,pending=null,message='',radio=false,landed=false;
  function render(){
    const valid=Object.hasOwn(states,state),entry=valid?states[state]:['Checking the logbook…','One moment…'];
    const button=find('quest-choice');
    button.disabled=!!pending||!valid;
    // Once completed the main action already returns to the world.
    find('bye-choice').hidden=state==='complete';
    find('quest-status').textContent=pending?'Recording…':entry[0];
    find('quest-status').dataset.state=valid?state:'loading';
    find('quest-action').textContent=pending?'One moment…':state==='ready'&&!catchRow?'Here’s what happened.':radio&&state==='ready'?'I’ve landed one!':landed&&state==='available'?'Count me in.':entry[1];
    find('head-speech').textContent=firstCatchLine(voice,state,landed,catchRow,returning);
    find('head-local-guide').textContent=voice.local;
    find('head-help').textContent=voice.help;
    find('head-question').textContent=voice.question;
    find('head-story').textContent=voice.story;
    find('head-follow').textContent=voice.follow;
    find('head-answer').textContent=voice.answer;
    find('quest-feedback').textContent=message;
    find('head-prize').hidden=state==='complete';
    find('local-choice').textContent=radio?'How do I land?':'What’s nearby?';
    const step=keys.indexOf(state);
    for(let i=0;i<find('quest-steps').children.length;i++){
      find('quest-steps').children[i].dataset.state=step===3||i<step?'done':i===step?'current':'next';
    }
  }
  function open(atSea=false,village=0){
    radio=atSea;voice=headVoice(village,radio);
    returning=state==='complete'||(state==='active'&&visits.get(voice)==='active');
    visits.set(voice,state);
    message='';render();
  }
  function receive(value,hasFish=false,latest=null){
    catchRow=latest;
    landed=hasFish;
    const previous=state;state=Object.hasOwn(states,value)?value:null;
    if(state!==previous)returning=false;
    if(pending&&state!==pending.from){
      visits.set(voice,state);
      message=state==='complete'?'+1 crafting material · All four schools unlocked':state==='active'?'Your first fish · Added to Quests':'';
      pending=null;
    }else if(!pending&&previous!==state){message='';}
    render();
  }
  function click(){
    if(pending||!Object.hasOwn(states,state))return false;
    if(!near()){message='Move closer to a village head on the village green.';render();return false;}
    if(state!=='available'&&state!=='ready'){message=state==='active'?'Land a fish, then call the fleet guide from a stopped skiff or visit a village head.':'You have already claimed this reward.';render();return false;}
    pending={from:state,at:now()};message='';
    render();send('first_fish',{turn_in:state==='ready'});return true;
  }
  function notice(text){
    if((text.startsWith('Stop your skiff')||text==='Speak to a village head on the village green.'||text==='Speak to Old Tern on the village green.')&&pending){pending=null;message=text;render();return true;}
    return false;
  }
  function frame(){
    if(pending&&now()-pending.at>=8000){pending=null;message='No confirmation received. Try again.';render();}
  }
  function reset(){visits.clear();voice=headVoice(0,false);catchRow=null;returning=false;state=null;pending=null;message='';radio=false;landed=false;render();}
  return {open,receive,click,notice,frame,reset};
}
