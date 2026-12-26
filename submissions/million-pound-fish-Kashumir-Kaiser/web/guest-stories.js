// Guest stories weave together records that already live on the server.
// A lead can point to a teacher or a visitor. It never unlocks an action.
import {TRIALS,trialView} from './legendary-ui.js';
import {questById,schoolProgress,questsForMaster} from './master-quest-ui.js';
import {masterById,masterPosition} from './masters.js';
import {progressionReady} from './progression-gate.js';
import {RANKS} from './progression-ui.js';
import {learnedSkill,skillById} from './skill-catalog.js';
import {FIELD_GROUNDS,groundKnown,groundEligible,groundRequirement,groundPosition} from './field-ui.js';
import {CENTRAL_ISLANDS,centralPort,centralBoarding} from './central-islands.js';
import {SIGNS,drawSign} from './guest-story-art.js';

const tales=[
 {place:'northeast of the square',title:'An ember in the rain',
  rumor:'The mountain merchant came ashore with a hole burned through his net. He was grinning from ear to ear.',
  voice:'A wave tipped my last coal overboard. Three nights later I looked over the side and there it was, swimming upstream.',
  ask:'How does a coal swim?',
  answer:'With fins, apparently! I tried to net it. See that hole? Burned straight through. I did get one red scale for my trouble.',
  reply:'You remember that little red scale? I took it apart at the forge. Come see what I found inside.',
  follow:'What was inside?',
  secret:'Tiny teeth, just like the ones in a reel. I made a copy out of dragonbone. Best reel I’ve ever built.',
  sea:'Round Dragonhook’s western headland and turn south. Look for a little ember dancing on the water.',
  found:'Found the ember, did you? Here, dry your sleeves by the fire. We’ve a long afternoon ahead of us.',
  lesson:'Have a look at the Mountain Road Primer. I marked the page on Unyielding Cast with a bit of red thread.'},
 {place:'southwest of the square',title:'A second moon',
  rumor:'Every morning a hermit sweeps the southern pavilion twice. Once for himself and once for his reflection.',
  voice:'One morning my reflection cast his line a full minute before I did. He’s been getting up earlier than me ever since.',
  ask:'What did he catch?',
  answer:'A perfectly dry letter. I couldn’t read it until I held it over the pond. I’d know my old teacher’s handwriting anywhere.',
  reply:'My reflection finally read the letter aloud. It was an invitation, just like the one Elder Jiang gives his pupils.',
  follow:'Did he accept?',
  secret:'He bowed so low that his hat fell off. I reached down to fetch it, and for a moment we were holding hands.',
  sea:'Sail past the northwest tip of Yin-Yang. Where the waves grow quiet, you’ll see a second moon.',
  found:'You’ve seen our second moon. How lovely. It’s been years since I had anyone to share that view with.',
  lesson:'My teacher drew the four currents in the Immortal Scripture. Trace them with a finger as you practice Four Tides Unification.'},
 {place:'southeast of the square',title:'A leaf between pages',
  rumor:'A voyager keeps a leaf pressed in his logbook. The crew checks it every morning before they raise anchor.',
  voice:'My compass broke on my first crossing. I was halfway through writing a very gloomy farewell when this leaf landed on the page.',
  ask:'Did it help you get home?',
  answer:'I turned the book and the leaf turned with it, then swung back like a compass needle. I followed the stem all the way to port.',
  reply:'That leaf’s turned again. I’d like to follow it, but I’m a little nervous. We lost sight of the bow in the fog last time.',
  follow:'How did you get through?',
  secret:'Lantern Rays! A whole school of them lit up under the keel. My hand was shaking so badly I could barely draw one.',
  sea:'Head southeast from Jade Current, past the sheltered water. Look for a green leaf drifting against the tide.',
  found:'You saw the leaf out there? That’s odd. I’ve had the book open on my knees all afternoon. It’s still here.',
  lesson:'Try the exercise in my Breath Manual. I used to count the strokes of the oars until I could get the timing right.'},
 {place:'southeast of the square',title:'Lightning in the ledger',
  rumor:'After lightning struck the record board, the keeper saved a single scorched page. He carries it inside his coat.',
  voice:'The bolt burned one name right through the paper. You can still read it on the board underneath.',
  ask:'Whose name was it?',
  answer:'Mine. Dated a year from now. Apparently I have twelve months to put a respectable weight beside it.',
  reply:'There’s something on the back of that scorched page. I was hoping to beat my record before I had to show you.',
  follow:'Can I see it?',
  secret:'Two lines in my own handwriting. One for the weight of the catch. The other for the name of the angler who beat me.',
  sea:'Sail northeast of Stormfang, well past the northern shore. Look for a flash of lightning that never fades.',
  found:'You found the bolt! Would you mind signing here? My friends have been calling me a liar for months.',
  lesson:'Read the last page of the Forbidden Record. I wrote down exactly what a bad Last Gambit cost me.'}
];
function skillHint(s,record,inv){
 const missing=[];
 const score=(label,have=0,need)=>{if((have??0)<need)missing.push(label+' '+(have??0)+'/'+need);};
 const xp=record?.school_xp;
 score(CENTRAL_ISLANDS[s.school-1].short+' mastery',xp?.[s.school-1],s.mastery);
 if(s.secondary_school)score(CENTRAL_ISLANDS[s.secondary_school-1].short+' mastery',xp?.[s.secondary_school-1],s.secondary_mastery);
 const prior=skillById(s.prerequisite);
 if(!learnedSkill(inv,prior.id))missing.push('learn '+prior.name);
 else score(prior.name+' practice',record?.technique_xp?.[prior.id-1],s.proficiency);
 return 'Open Skills (K) for '+s.name+'. '+missing.join(' · ');
}

export function guestStory(region,{inventory,record,grounds=0,titles=0,boards=[]}){
 const t=TRIALS[region-1],g=FIELD_GROUNDS[region-1],guest=masterById(t.guest),teacher=masterById(region);
 const sign=SIGNS[region-1],tale=tales[region-1],island=CENTRAL_ISLANDS[region-1];
 const second=questById(t.prerequisite),first=questsForMaster(guest.id).find(q=>q.category==='side'&&q.id!==second.id);
 const state=q=>schoolProgress(inventory,q)?.state,done=q=>state(q)==='complete';
 const known=groundKnown(g,grounds);
 const location=guest.name+' · '+tale.place;
 const base={region,guest,teacher,sign,island,location,known,subject:guest,ground:known?g:null,
  title:tale.title,story:tale.rumor,voice:tale.voice,action:'Find '+guest.name};
 if(!progressionReady(inventory))return {...base,phase:'Rumour',hint:'Finish Old Tern’s first catch before seeking out the island guests.',subject:null};
 const seal=1<<(region-1);
 // A guest only sends a trial board in person. Titles are durable evidence
 // of completed seals. Do not infer trial credit from unrelated catches.
 const board=Math.max(boards[region-1]??0,titles&(seal<<4)?9:titles&seal?5:0);
 if(board>0){
  const view=trialView(t,{state:board});
  let hint=board===9?'Both seals earned · '+t.title+' · '+t.expedition_title:
   board===4||board===8?'Return to '+guest.name+' and claim your '+(board===4?'inheritance.':'mastery seal.'):
   board===1||board===5?'Speak to '+guest.name+' to accept this '+(board===5?'expedition.':'trial.'):
   ['Last visit',board===2||board===6?view.objective1:view.objective2,'Return to confirm progress.'].join(' · ');
  return {...base,phase:view.status,title:view.title,story:view.story,voice:view.story,hint,board};
 }
 const q=done(first)?second:first;
 const voice=q===first?tale.voice:tale.reply;
 if(!done(q)){
  const p=schoolProgress(inventory,q);
  if(!p)return {...base,phase:'Rumour',hint:'Waiting for the guest’s records.'};
  const before=q.prerequisites.map(questById).find(dep=>!done(dep));
  if(p.state==='locked'){
   const hint=before?'Finish '+teacher.name+'’s chapter '+before.chapter+' · '+before.title+'.':'Return to '+guest.name+' to check the story.';
   return {...base,voice,story:q===first?tale.rumor:voice,phase:q===first?'Rumour':'A second clue',hint,
    subject:before?teacher:guest,action:'Find '+(before?teacher.name:guest.name)};
  }
  const hint=p.state==='ready'?'Report to '+guest.name+' to collect your reward.':
   p.state==='active'?q.objectives.flatMap((o,i)=>p.counts[i]<o.goal?[o.label+' · '+p.counts[i]+'/'+o.goal]:[]).join(' '):
   'Speak to '+guest.name+' to begin '+q.title+'.';
  return {...base,voice,title:q.title,phase:p.state==='ready'?'Ready to report':p.state==='active'?'In progress':'Invitation',
   story:p.state==='ready'?q.complete:p.state==='active'?q.active:voice,hint};
 }
 if(!known){
  const ready=groundEligible(g,inventory,record);
  const hint=ready?'Cast from your skiff inside the still ring to investigate.':'To investigate from your skiff, reach '+groundRequirement(g)+'.';
  return {...base,phase:'A mark at sea',voice:tale.sea,story:tale.sea,hint};
 }
 const rank=(record?.rank??0)>=t.rank,skill=skillById(t.skill);
 const hint=!rank?'Reach '+RANKS[t.rank].name+' rank. Check your progress in Angler.':
  !learnedSkill(inventory,t.skill)?skillHint(skill,record,inventory):
  'Return to '+guest.name+' and ask about the '+sign.name.toLowerCase()+'.';
 return {...base,phase:'Ground discovered',story:'The mark at '+g.name+' matches the one carried by '+guest.name+'.',voice:tale.found,hint};
}

export function storyWaypoint(person,island,layer,ground=null){
 const dest=CENTRAL_ISLANDS[person.island-1];
 if(ground&&layer===1)return {...groundPosition(ground),label:ground.name,arrival:50};
 if(layer===3&&island?.id===dest.id){
  if(ground)return {...centralBoarding(dest),label:'Launch your skiff'};
  return {...masterPosition(person),label:person.name,arrival:40};
 }
 if(layer===3&&island)return {...centralPort(island),label:'Ferry to '+dest.short};
 return {...centralPort(dest),label:dest.short+' · Ferry'};
}

export function createGuestStories($,context,plot,openJournal){
 let selected=0,stamp='';
 const tabs=$('whisper-tabs'),options=[];
 for(const t of TRIALS){
  const button=document.createElement('button'),canvas=document.createElement('canvas');
  button.type='button';canvas.width=16;canvas.height=16;canvas.setAttribute('aria-hidden','true');
  drawSign(canvas.getContext('2d'),t.region,8,8);
  button.append(canvas,CENTRAL_ISLANDS[t.region-1].short);
  button.onclick=()=>{selected=t.region;render();};
  tabs.append(button);options.push(button);
 }
 function render(){
  const data=context(),region=selected||data.here||1,view=guestStory(region,data);
  const next=JSON.stringify([region,view.phase,view.title,view.story,view.hint,view.known,!!data.ferry]);
  if(stamp===next)return;
  stamp=next;
  options.forEach((b,i)=>b.setAttribute('aria-pressed',String(i+1===region)));
  $('whisper-book').style.setProperty('--ink-sign',view.sign.color);
  $('whisper-title').textContent=view.title;
  $('whisper-location').textContent=view.location;
  $('whisper-phase').textContent=view.phase;
  $('whisper-story').textContent=view.story;
  $('whisper-next').textContent=view.hint;
  const route=(id,label,person,ground=null)=>{
   const b=$(id);
   b.hidden=!person;
   b.disabled=!!data.ferry;
   b.textContent=label;
   b.onclick=()=>plot(person,ground);
  };
  route('whisper-follow',view.action,view.subject);
  route('whisper-visitor','Find '+view.guest.name,view.subject===view.teacher?view.guest:null);
  route('whisper-water','Revisit '+view.ground?.name,view.ground?view.guest:null,view.ground);
 }
 function parley(person){
  const data=context(),v=guestStory(person.island,data),guest=person.id===v.guest.id;
  const mark=v.sign.name.toLowerCase(),tale=tales[v.region-1];
  $('whisper-ask').hidden=Boolean(v.board);
  $('whisper-ask').textContent=v.voice===tale.voice?tale.ask:v.voice===tale.reply?tale.follow:v.known?'How should I practice?':'How do I fish there?';
  $('whisper-reply').textContent=v.voice===tale.voice?tale.answer:v.voice===tale.reply?tale.secret:
   v.known?tale.lesson:'When you see the '+mark+', cast inside the ring from your skiff. Spirit bait from this region improves your chances.';
  $('whisper-tip').textContent=v.hint;
  const target=guest?v.subject:v.guest,track=$('whisper-track');
  track.disabled=!v.subject||!!data.ferry;
  track.textContent=target&&target.id!==person.id?'Find '+target.name:'Open island whispers';
  track.onclick=()=>{
   if(target&&target.id!==person.id)plot(target);
   else {selected=v.region;openJournal();}
  };
  const ctx=$('whisper-mark').getContext('2d');
  ctx.clearRect(0,0,16,16);
  drawSign(ctx,v.region,8,8);
  $('master-trial').textContent=v.board?'Review '+(v.board>=5?'expedition':'trial'):'Ask about the '+mark;
  $('master-advice').textContent=guest?'Where next?':'Island rumours';
  $('master-tip').textContent=person.advice;
  $('whisper-advice').textContent=guest?v.hint:v.location+'. Look for the '+mark+'. '+v.hint;
  $('whisper-advice').style.setProperty('--ink-sign',v.sign.color);
  if(guest&&!v.board){
   $('legendary-name').textContent=v.title;
   $('legendary-status').textContent=v.phase;
   $('legendary-story').textContent=v.voice;
   $('legendary-objective-1').textContent=v.hint;
  }
 }
 return {render,parley,reset(){selected=0;stamp='';}};
}
