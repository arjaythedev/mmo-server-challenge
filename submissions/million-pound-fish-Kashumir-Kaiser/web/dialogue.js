// Dialogue navigation is local. Only the existing, validated actions in app.js
// can accept work, buy stock, report a catch or change the character's progress.
import {QUEST_CATEGORIES,categoryName,schoolProgress,schoolStatus} from './master-quest-ui.js';

export function createDialogue($,art,selectLesson){
  let root=null,master=null,topic='greeting',face='';
  const options=()=>[...root.querySelectorAll('button:not(:disabled)')].filter(b=>b.offsetWidth);
  function focusReply(){
    const choices=options(),current=choices.find(b=>b.getAttribute('aria-current')==='true');
    const target=current??choices[0];
    if(!target)return;
    target.focus({preventScroll:true});
    if(current)current.scrollIntoView({block:'nearest'});
  }
  function expression(){
    const smile=topic!=='greeting'||['ready','complete'].includes($(master?'master-quest-status':'quest-status').dataset.state);
    const stamp=(master?.id??0)+':'+smile;
    if(stamp===face)return;
    face=stamp;
    if(master)art.masterPortrait($('master-portrait'),master,smile);
    else art.npcPortrait($('head-portrait'),4,smile);
  }
  function visit(page){
    topic=page;
    for(const node of root.querySelectorAll('[data-page]'))node.hidden=!node.dataset.page.split(' ').includes(page);
    root.dataset.topic=page;
    $('panel').scrollTop=0;
    expression();focusReply();
  }
  for(const id of ['head-chat','master-chat']){
    $(id).addEventListener('click',event=>{
      const target=event.target.closest('button');
      if(!target||target.disabled)return;
      if(target.dataset.topic)visit(target.dataset.topic);
      if(target.dataset.quest&&selectLesson(Number(target.dataset.quest)))visit('greeting');
    });
  }
  function open(id,person){
    root=$(id);master=person;
    if(master){
      $('master-stock').hidden=$('guest-supply').hidden;
      $('master-trial').hidden=$('legendary-card').hidden;
      $('master-tip').textContent=master.advice;
      $('master-lessons').textContent=master.id<=4?'What else can you teach me?':'What other work is there?';
    }
    visit('greeting');
  }
  function refresh(id){
    if(!root||root.id!==id||root.hidden)return;
    expression();
    // The browser drops focus when a pending request disables its button.
    if(document.activeElement===document.body)focusReply();
  }
  function key(event,k){
    if(!['w','s','a','d','e'].includes(k))return;
    const choices=options();
    if(!choices.length)return;
    event.preventDefault();
    const i=choices.indexOf(document.activeElement);
    if(k==='e'){
      if(document.activeElement===$('close'))$('close').click();
      else (choices[i]??choices[0]).click();
      return;
    }
    const step=k==='w'||k==='a'?-1:1;
    choices[i<0?0:(i+step+choices.length)%choices.length].focus();
  }
  function lessons(quests,id,inventory,tick,pending){
    const list=$('master-quest-select'),stamp=quests.map(q=>q.id).join(',');
    if(list.dataset.quests!==stamp){
      list.dataset.quests=stamp;
      list.replaceChildren();
      for(const category of QUEST_CATEGORIES){
        const entries=quests.filter(q=>q.category===category);
        if(!entries.length)continue;
        const heading=document.createElement('small');
        heading.textContent=categoryName(category);
        list.append(heading);
        for(const q of entries){
          const button=document.createElement('button'),state=document.createElement('small');
          button.type='button';button.dataset.quest=q.id;
          button.append(q.title,state);list.append(button);
        }
      }
    }
    for(const button of list.querySelectorAll('button')){
      const q=quests.find(q=>q.id===Number(button.dataset.quest)),p=schoolProgress(inventory,q,tick);
      const label=schoolStatus(p,tick);
      button.disabled=pending;
      button.setAttribute('aria-current',String(q.id===id));
      if(button.lastChild.textContent!==label)button.lastChild.textContent=label;
    }
    $('master-lessons').disabled=pending;
  }
  return {open,refresh,key,lessons};
}
