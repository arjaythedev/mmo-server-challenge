// Roaming shortcuts open the same screens as the pack and chart. No copy
// of the expedition, map, inventory or crew state lives here.
const routes=[
  ['quests','Quests','Tasks & rewards','book'],
  ['chart','Chart','Routes & fishing spots','map','M'],
  ['creel','Pack','Gear & catches','pack','I'],
  ['skills','Skills','Train & equip','star','K'],
  ['appearance','Angler','Rank & appearance','hat'],
  ['species','Fish atlas','Species & records','fish'],
  ['social','Crew','Chat, trade & parties','crew','P'],
  ['voyages','Voyages','Log & expeditions','ship'],
  ['career','Career','Titles & milestones','medal'],
  ['journal','Catch log','This trip','log']
];
export function adventureMenu($,enter,openRoute){
  const dialog=$('adventure'),launcher=$('adventure-toggle');
  const links=routes.map(([route,name,hint,icon,key])=>{
    const button=document.createElement('button');
    button.type='button';
    button.dataset.route=route;
    const pic=document.createElement('i'),label=document.createElement('strong'),detail=document.createElement('small');
    pic.className='sea-icon '+icon;pic.setAttribute('aria-hidden','true');
    label.textContent=name;detail.textContent=hint;
    button.append(pic,label,detail);
    if(key){
      const hotkey=document.createElement('kbd');
      hotkey.textContent=key;button.append(hotkey);
    }
    button.onclick=()=>{dialog.close();openRoute(route);};
    return button;
  });
  $('adventure-links').replaceChildren(...links);
  function open(){
    if(dialog.open||!enter())return;
    dialog.showModal();
    dialog.scrollTop=0;
    links[0].focus({preventScroll:true});
  }
  launcher.onclick=open;
  $('adventure-back').onclick=()=>dialog.close();
  dialog.addEventListener('click',e=>{
    if(e.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
  });
  dialog.addEventListener('keydown',e=>{
    // The modal owns keyboard input, including Space on a focused item.
    e.stopPropagation();
    if(e.altKey||e.ctrlKey||e.metaKey||e.repeat)return;
    const key=e.key.toUpperCase(),target=routes.findIndex(r=>r[4]===key);
    if(key==='J'){e.preventDefault();dialog.close();return;}
    if(target>=0){e.preventDefault();links[target].click();return;}
    const current=links.indexOf(document.activeElement);
    const step={ARROWUP:-2,ARROWDOWN:2,ARROWLEFT:-1,ARROWRIGHT:1}[key];
    if(current>=0&&step){e.preventDefault();links[(current+step+links.length)%links.length].focus();}
  });
  return {open,close(){if(dialog.open)dialog.close();}};
}
