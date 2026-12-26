// Stable NPC ids and positions, shared with Rust quest validation.
import data from './masters.json' with {type:'json'};
import {CENTRAL_ISLANDS,centralCell} from './central-islands.js';
export const NPCS=data;
export const MASTERS=NPCS.slice(0,4);
export const GUESTS=NPCS.slice(4);
export const masterById=id=>NPCS.find(m=>m.id===id)??null;
export const masterForIsland=id=>MASTERS.find(m=>m.island===id)??null;
export function masterPosition(m){
  const i=CENTRAL_ISLANDS.find(i=>i.id===m.island);
  return {x:(i.cx+m.stand[0]+.5)*25,y:(i.cy+m.stand[1]+.5)*25};
}
export function masterHomeAt(cx,cy){
  const c=centralCell(cx,cy);if(c?.kind!=='home')return null;
  return NPCS.find(m=>m.island===c.island.id&&cx===c.island.cx+m.home[0]&&cy===c.island.cy+m.home[1])??null;
}
export function masterNear(x,y,layer){
  if(layer!==3||!Number.isFinite(x)||!Number.isFinite(y))return null;
  for(const m of NPCS){
    const p=masterPosition(m);
    if((x-p.x)**2+(y-p.y)**2<=44**2)return m;
  }
  return null;
}
