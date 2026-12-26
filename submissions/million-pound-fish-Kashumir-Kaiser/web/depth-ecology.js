// Shared integer bathymetry. Server chooses fish; these helpers explain the habitat.
import {BALANCE} from './balance.js';
import data from './depths.json' with {type:'json'};
export const DEPTH_BANDS=data.bands;
export const LAIR_ZONE=4;
export const PRACTICE_REEF=data.practice;
export const practiceReefCell=(x,y)=>(x-data.practice.center[0])**2+(y-data.practice.center[1])**2<=data.practice.radius**2;
export const practiceReefAt=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)&&practiceReefCell(Math.floor(x/25),Math.floor(y/25));
export function depthZoneAtCell(x,y){
  if(!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=400||y>=400)return null;
  const d2=(x-data.center[0])**2+(y-data.center[1])**2,r2=data.radius**2;
  if(d2>r2)return null;
  return d2<=data.lair_radius**2?LAIR_ZONE:16*d2<=r2?3:4*d2<=r2?2:16*d2<=9*r2?1:0;
}
export function depthZone(x,y){
  return Number.isFinite(x)&&Number.isFinite(y)?depthZoneAtCell(Math.floor(x/25),Math.floor(y/25)):null;
}
export function depthFishingName(x,y){
  const z=depthZone(x,y);
  if(practiceReefAt(x,y))return PRACTICE_REEF.name;
  return z===LAIR_ZONE?'Leviathan lair':DEPTH_BANDS[z]?.name??'Outside trench';
}
export function depthFishingHint(x,y){
  if(practiceReefAt(x,y))return 'Practice diving and surfacing · Deep fishing is in the Leviathan Trench';
  const z=depthZone(x,y),b=DEPTH_BANDS[z];
  return z===LAIR_ZONE?'Leviathan · '+BALANCE.leviathan_phases.length+' phases · Bait not consumed':b?b.name+' · '+b.recommendation:'';
}
export const depthRareChance=(band,luck=0,uncommon=0,rare=0,environment=0)=>Math.min(100,band.rare_chance+Math.min(20,Math.max(0,luck))+Math.min(18,Math.max(0,uncommon)+Math.max(0,rare))+Math.min(20,Math.max(0,environment)));
