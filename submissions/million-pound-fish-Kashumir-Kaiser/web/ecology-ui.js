import data from './ecology.json' with {type:'json'};
export const TIDE_TICKS=data.phase_ticks,TIDE_NAMES=data.phases;
export function tideView(tick,region){
  if(!Number.isInteger(tick)||tick<0||tick>0xffffffff||!Number.isInteger(region)||region<1||region>4)return null;
  const phase=(Math.floor(tick/TIDE_TICKS)+region-1)%TIDE_NAMES.length;
  return {phase,name:TIDE_NAMES[phase],seconds:Math.ceil((TIDE_TICKS-tick%TIDE_TICKS)/20)};
}
export function tideTime(seconds){return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');}
export function variantOdds(bandWidth){return Math.floor(bandWidth/data.variant_divisor);}
