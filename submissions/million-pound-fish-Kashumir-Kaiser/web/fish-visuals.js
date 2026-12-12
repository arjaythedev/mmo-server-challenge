// Cosmetic family selection, stable across fight phases and landing.
export function fishFamily(weight){
  if(weight===1000000)return 4;
  // Stable visual family only; no species, RNG, or payout changes.
  return (Math.imul(weight|0,0x9e3779b1)>>>29)%4;
}

import data from './species.json' with {type:'json'};
export const SPECIES=data;
export const speciesById=id=>Number.isInteger(id)&&SPECIES[id-1]?.id===id?SPECIES[id-1]:null;
export const fishName=(weight,id)=>speciesById(id)?.name??(weight===1000000?'Million-Pound Fish':'Fish');
export const fishArtKey=(weight,id)=>weight===1000000?'legend':speciesById(id)?'species:'+id:'family:'+fishFamily(weight);
export const BASE_SPECIES_COUNT=21;
export const EXTRA_SPECIES_MASK=0xffffffff;
export const FIELD_SPECIES_START=54,FIELD_SPECIES_MASK=15;
export const isDiscovered=(bits,id,extra=0,field=0)=>Boolean(speciesById(id)&&(id<=BASE_SPECIES_COUNT?bits&(1<<(id-1)):id<FIELD_SPECIES_START?extra&(1<<(id-BASE_SPECIES_COUNT-1)):field&(1<<(id-FIELD_SPECIES_START))));
export const HABITATS=['Ternhaven & open water','Dragonhook','Yin-Yang','Jade Current','Stormfang','Leviathan Trench'];
export const PART_NAMES=['Dragon scales','Mirror pearls','Jade shell fragments','Storm spines'];
export const fishWeightRange=s=>s.min===s.max?s.min.toLocaleString()+' lb':s.min.toLocaleString()+'–'+s.max.toLocaleString()+' lb';
// Ternhaven retains the original 10x-expanded shoal roll rather than
// pretending its ordinary weight bands are the maximum possible catch.
export function fishShoalWeightRange(s){
  if(s.region!==0)return fishWeightRange(s);
  const min=10+(s.min-10)*10,max=10+(s.max-9)*10-1;
  return min.toLocaleString()+'–'+max.toLocaleString()+' lb';
}
