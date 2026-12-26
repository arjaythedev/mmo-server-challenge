// The trap uses the ordinary, sequenced haul. Only a server stock update
// changes the count or equips the bait, including after a reconnect.
import {ITEMS,SHRIMP,baitCount,supplyById} from './supplies-ui.js';
import schedule from './market-tides.json' with {type:'json'};

export function tideOffer(tick){
  const window=Math.floor(tick/schedule.ticks);
  const buyer=schedule.buyers[window%schedule.buyers.length];
  return {window,buyer,seconds:Math.ceil(((window+1)*schedule.ticks-tick)/20)};
}
export function tidePrice(buyer,weight,base){
  return buyer&&weight>=buyer.min&&weight<=buyer.max?base+Math.ceil(base*buyer.bonus/100):base;
}
const clock=s=>Math.floor(s/60)+':'+String(s%60).padStart(2,'0');
const set=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
export function baitBox($,supplies,haul,cast,place){
  const box=$('bait-box'),list=$('bait-options'),pull=$('bait-haul'),go=$('bait-cast'),info=$('bait-outcome');
  let waiting=null,stamp='',lastUsed='';
  function summary(stock){
    if(!stock?.bait)return 'Bait';
    return supplyById(stock.bait).short+' ×'+baitCount(stock,stock.bait);
  }
  function status(text){set(info,text);}
  function update(){
    const s=supplies.current(),hud=$('use');
    set($('bait-label'),summary(s));
    const ready=s?.bait?'yes':'no';
    if(hud.dataset.ready!==ready)hud.dataset.ready=ready;
    if(!box.open)return;
    const {tick,water,region,deep,lair,allowed}=place();
    if(waiting&&performance.now()-waiting.at>5000){waiting=null;status('Trap timed out. Try again.');}
    const busy=!!waiting||supplies.busy()||!s,stock=s?.shrimp??0;
    const rest=Math.max(0,Math.ceil(((s?.trap_ready??0)-tick)/20));
    const canPull=water&&!deep;
    pull.disabled=busy||!canPull||rest>0||stock>=6;
    go.disabled=busy||!allowed;
    set(go,allowed?'Cast now  ·  Space':'Find a fishing spot');
    set($('trap-tip'),deep?'Surface to pull the trap.':!water?'Stop beside water or on a pier to haul.':stock===6?'Your shrimp box is full.':rest?'Trap refills in '+clock(rest):'A haul brings 1–4 shrimp. The trap refills in 30s.');
    set(pull,waiting?'Pulling…':rest?'Refilling':'Pull trap');
    set($('bait-stock'),stock+' / 6');
    const meter=$('trap-meter');meter.value=30-Math.min(rest,30);
    const key=[s?.revision,canPull,region,deep,lair,busy].join('/');
    if(stamp===key)return;
    stamp=key;
    const ids=[0,SHRIMP,...ITEMS.filter(d=>d.kind==='bait'&&baitCount(s,d.id)>0).map(d=>d.id)];
    const buttons=ids.map(id=>{
      const data=supplyById(id),btn=document.createElement('button'),label=document.createElement('strong');
      btn.type='button';btn.dataset.bait=String(id);
      btn.setAttribute('aria-pressed',String(id===(s?.bait??0)));
      const n=baitCount(s,id),active=s?.bait===id;
      btn.disabled=busy||(id!==0&&!n);
      label.textContent=(data?.name??'Plain hook')+(id?'  ×'+n:'');
      const desc=document.createElement('small');
      let effect='Free on every cast. Standard catch odds.';
      if(lair&&id)effect='Saved on the hook during the Leviathan fight.';
      else if(id===SHRIMP)effect=deep?'Saved underwater. Best used at the surface.':region?'Uncommon chance rises by up to 12 percentage points.':water?'Copper Bream chance rises from 30% to 42%.':'At the surface, shifts common catches to uncommon.';
      else if(data?.spirit_region)effect=data.spirit_region===region&&!deep?'Rare chance +18 points. Doubles the hidden catch chance.':'Saved until you reach its home waters.';
      else if(data)effect=region||deep?data.description:'Saved for school waters or the trench.';
      desc.textContent=effect;
      const mark=document.createElement('span');mark.textContent=active?'On hook':id&&!n?'Empty':'Equip';
      btn.append(label,desc,mark);
      btn.onclick=()=>{if(!active&&supplies.choose(id)){status('Changing bait…');update();}};
      return btn;
    });
    const focus=document.activeElement?.dataset.bait;
    list.replaceChildren(...buttons);
    if(focus)buttons.find(b=>b.dataset.bait===focus)?.focus({preventScroll:true});
  }
  function open(){
    if(box.open)return;
    stamp='';status('One bait per eligible cast. Guardians and hunts leave it on the hook.');
    box.showModal();update();
    (pull.disabled?$('bait-close'):pull).focus();
  }
  function result(seq,grade){
    if(seq!==waiting?.seq)return false;
    waiting=null;
    if(!supplies.pack()){status('Check your bait supply and try again.');return true;}
    status(['Common','Uncommon','Rare','Epic','Legendary','Mythic'][grade]+' haul · Packing shrimp…');
    update();return true;
  }
  function feedback(msg){
    if(msg.startsWith('Used '))lastUsed=msg.slice(5).replace(' for this cast.','');
    status(msg);
    update();
  }
  function close(){if(box.open)box.close();}
  pull.onclick=()=>{
    if(pull.disabled)return;
    waiting={seq:haul(),at:performance.now()};
    status('Checking the trap…');update();
  };
  go.onclick=()=>{if(!go.disabled){close();cast();}};
  $('bait-close').onclick=close;
  box.addEventListener('click',e=>{if(e.target===box){const r=box.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();}});
  box.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.repeat)return;
    if(e.key.toLowerCase()==='q'){e.preventDefault();close();}
    if(e.key===' '){e.preventDefault();go.click();}
  });
  return {open,close,update,result,feedback,
    reject(){if(waiting){waiting=null;status('Let the trap settle, then try again.');update();}},
    used(){return lastUsed;},
    clearCast(){lastUsed='';},
    reset(){waiting=null;lastUsed='';close();}};
}
