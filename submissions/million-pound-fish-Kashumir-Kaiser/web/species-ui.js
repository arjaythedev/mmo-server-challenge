import {sectionTabs} from './section-tabs.js';
import {SPECIES,isDiscovered,HABITATS,PART_NAMES,fishWeightRange,fishShoalWeightRange,EXTRA_SPECIES_MASK,FIELD_SPECIES_MASK} from './fish-visuals.js';
import {bossBySpecies,bossPermitted,bossCleared} from './boss-catalog.js';
import {TIDE_NAMES,tideView,tideTime} from './ecology-ui.js';
import {DEPTH_BANDS} from './depth-ecology.js';
import {CENTRAL_ISLANDS,centralShoal} from './central-islands.js';
import {shoalConditionLine} from './conditions-ui.js';
import {roamerBySpecies,roamerRequirement,roamerTrackLabel,roamerViews} from './roamer-ui.js';
import {FIELD_GROUNDS,groundKnown,groundRequirement,migrationViews,migrationLabel} from './field-ui.js';
import {ingredientFor} from './spirit-ui.js';
export function speciesRows(inventory,extra=0,field=0){
  const seen=inventory?.species_seen??0;
  return SPECIES.map(s=>({species:s,known:isDiscovered(seen,s.id,extra,field),habitat:HABITATS[s.region],weight:fishWeightRange(s)}));
}
export function createSpeciesUI($,art){
  let stamp=null,extra=0,field=0,grounds=0,tideStamp='',conditionStamp='',huntStamp='',fieldStamp='';
  function render(m){
    const key=JSON.stringify([m?.species_seen??0,extra,field,grounds,m?.regional_parts??[0,0,0,0],m?.blueprints??0,m?.boss_permits??0,m?.boss_cleared??0]);
    if(key===stamp)return;stamp=key;
    const rows=speciesRows(m,extra,field),known=rows.filter(r=>r.known).length;
    $('species-count').textContent=known+' / '+rows.length+' discovered';
    $('species-parts').replaceChildren(...PART_NAMES.map((name,i)=>{
      const row=document.createElement('div'),label=document.createElement('small'),count=document.createElement('b');
      label.textContent=name;count.textContent=(m?.regional_parts?.[i]??0).toLocaleString();
      row.append(label,count);return row;
    }));
    $('secret-grounds').replaceChildren(...FIELD_GROUNDS.map(g=>{const p=document.createElement('p');p.className='muted-note';p.textContent=(groundKnown(g,grounds)?g.name+' · Discovered · 20% exclusive catch (40% with matching spirit bait)':HABITATS[g.region]+' · '+g.clue)+' · '+groundRequirement(g);return p;}));
    $('species-list').replaceChildren(...HABITATS.map((name,region)=>{
      const section=document.createElement('section'),heading=document.createElement('h3');heading.textContent=name;section.append(heading);
      for(const row of rows.filter(r=>r.species.region===region)){
        const s=row.species,el=document.createElement('article'),portrait=document.createElement('canvas'),info=document.createElement('div'),title=document.createElement('strong'),detail=document.createElement('small'),hint=document.createElement('p');
        el.className='species-card';el.dataset.rarity=s.rarity;el.dataset.known=String(row.known);
        portrait.width=76;portrait.height=40;portrait.setAttribute('aria-hidden','true');
        if(row.known)art.fishPortrait(portrait,s.min,s.id);
        else{const g=portrait.getContext('2d');g.fillStyle='#44718b';
          for(let x=0;x<48;x++){
            const dy=x<11?11-x*.73:Math.sqrt(Math.max(0,1-((x-28)/20)**2))*9;
            g.fillRect(x+13,20-Math.round(dy),1,2*Math.round(dy));
          }
          g.fillRect(32,9,10,3);g.fillRect(28,28,7,3);g.fillStyle='#fff4c7';g.font='bold 14px monospace';g.textAlign='center';g.fillText('?',38,25);}
        const boss=bossBySpecies(s.id);
        title.textContent=row.known||boss||s.roamer?s.name:'Undiscovered fish';
        detail.textContent=s.rarity+' · '+row.weight+(s.region===0?' · Shoal '+fishShoalWeightRange(s):'')+(s.tide!==undefined?' · '+TIDE_NAMES[s.tide]:s.mutation_of?' · Rare shoal mutation':'');
        hint.textContent=row.known?s.behavior+(s.part_yield?' · '+s.part_yield+' '+PART_NAMES[s.region-1]:''):(s.region===5?'Dive in the far northwest trench.':s.region===0?'Fish in the starter harbor or open water.':'Fish near '+name+'; shoals increase rare catches.');
        if(s.parent){el.dataset.tide=String(s.tide);if(!row.known)hint.textContent+=' Look for '+TIDE_NAMES[s.tide].toLowerCase()+' in this region.';}
        if(s.depth_band!==undefined){const b=DEPTH_BANDS[s.depth_band];el.dataset.depth=String(b.id);detail.textContent+=' · '+b.name;hint.textContent=row.known?s.behavior+' · '+b.recommendation:'Dive into '+b.name+' in the northwest trench. '+b.recommendation+'. Specialized bait improves rarer-species odds.';}
        if(s.id===17&&!row.known)hint.textContent='Dive into the central Leviathan lair. The outer depth zones contain other fish.';
        if(s.mutation_of){el.dataset.mutation='true';hint.textContent+=(row.known?' · ':' ' )+'Boat-only regional shoal · Master rank and blank level 3 required to hook.';}
        if(s.roamer){el.dataset.roamer='true';detail.textContent+=' · Migrating giant';hint.textContent=s.behavior+' · '+roamerRequirement(roamerBySpecies(s.id));}
        if(s.secret){const g=FIELD_GROUNDS[s.region-1];el.dataset.secret='true';detail.textContent+=' · Hidden cultivation ground';hint.textContent=(groundKnown(g,grounds)?g.name+' · 20% exclusive catch (40% with matching spirit bait)':g.clue)+' · '+groundRequirement(g)+(row.known?' · '+s.behavior:'');}
        if(boss)hint.textContent=(bossCleared(m,boss)?'Challenge cleared':bossPermitted(m,boss)?'Permit earned · challenge offshore':'Complete all five school chapters')+' · '+(row.known?'Specimen recorded':'Win the catch to record the specimen');
        const ingredient=ingredientFor(s.id);if(ingredient&&row.known)hint.textContent+=' · Harvest: '+ingredient.name+' ×1';
        info.append(title,detail,hint);el.append(portrait,info);section.append(el);
      }
      return section;
    }));
    sectionTabs($('habitats'),$('species-list'),HABITATS);
  }
  function receive(seen,nextField=0,nextGrounds=0){if(!Number.isInteger(seen)||seen<0||seen>EXTRA_SPECIES_MASK||!Number.isInteger(nextField)||nextField<0||nextField>FIELD_SPECIES_MASK||!Number.isInteger(nextGrounds)||nextGrounds<0||nextGrounds>15)return false;if(extra!==seen||field!==nextField||grounds!==nextGrounds){extra=seen;field=nextField;grounds=nextGrounds;stamp=null;}return true;}
  function updateTides(tick){const key=HABITATS.slice(1,5).map((name,i)=>{const t=tideView(tick,i+1);return name+' · '+(t?t.name+' '+tideTime(t.seconds):'—');}).join(' | ');if(key!==tideStamp){tideStamp=key;$('species-tides').textContent=key;}
    const conditions=CENTRAL_ISLANDS.map(i=>shoalConditionLine(tick,i,centralShoal(i))).join(' | ');
    if(conditions!==conditionStamp){conditionStamp=conditions;$('species-conditions').textContent=conditions;}
    const hunts=roamerViews(tick).map(roamerTrackLabel).join(' | ');
    if(hunts!==huntStamp){huntStamp=hunts;$('roamer-sightings').textContent=hunts;}
    const schools=migrationViews(tick).map(migrationLabel).join(' | ');if(schools!==fieldStamp){fieldStamp=schools;$('migration-sightings').textContent=schools;}
  }
  return {render,receive,updateTides,discoveries:()=>extra,grounds:()=>grounds,reset(){stamp=null;extra=0;field=0;grounds=0;tideStamp='';conditionStamp='';huntStamp='';fieldStamp='';}};
}
