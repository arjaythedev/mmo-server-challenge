import BALANCE from './balance.json' with {type:'json'};
export {BALANCE};
export const upgradeCost=level=>BALANCE.upgrades[level]??null;
export const canUpgrade=(m,part)=>{const c=upgradeCost(m?.[part]);return !!c&&!m.finish&&m.cash>=c.coins&&m.material>=c.materials;};
export function rodPulls(level,quality=150){
  if(quality<=0)return 0;
  return BALANCE.rod_quality.slice(0,Math.min(4,Math.max(0,level))+1).filter(q=>quality>=q).length;
}
export function openPulls(weight){return 3+Math.floor(Math.max(0,weight-10)/BALANCE.shoal_weight_step);}
export function regionalPulls(s,weight){
  const offset=Math.max(0,Math.min(s.max,weight)-s.min);
  return s.pulls+Math.floor(offset*(BALANCE.regional_weight_bonus+1)/(s.max-s.min+1));
}
export function rodDescription(level){
  return rodPulls(level)+' pull'+(rodPulls(level)===1?'':'s')+' per high-quality hit'+(level>=4?' (5 at quality 115+, 4 at 100+)':level===3?' (4 at quality 100+)':'');
}
