import {waterSign} from './guest-story-art.js';
import {progressionReady} from './progression-gate.js';
// Deterministic cast habitats; discovery and reward eligibility are server-owned.
import rules from './field-ecology.json' with {type:'json'};
import progression from './progression.json' with {type:'json'};
import {HABITATS} from './fish-visuals.js';
export const FIELD_GROUNDS=rules.grounds;
const pos=([a,b])=>({x:(a+.5)*25,y:(b+.5)*25});
export const groundBit=g=>1<<(g.region-1);
export const groundKnown=(g,bits)=>Boolean(bits&groundBit(g));
const groundPositions=FIELD_GROUNDS.map(g=>Object.freeze(pos(g.cell)));
export const groundPosition=g=>groundPositions[g.region-1]??pos(g.cell);
export const secretCatchChance=(g,spiritRegion=0)=>spiritRegion===g.region?rules.spirit_chance:rules.secret_chance;
export const groundRequirement=g=>progression.ranks[g.rank].name+' · Blank '+(g.blank+1)+' · '+['Untrained','Initiate','Disciple'][g.mastery]+' school mastery';
export function groundEligible(g,inventory,record){
  return !!progressionReady(inventory)&&(record?.rank??0)>=g.rank&&(inventory.blank??0)>=g.blank&&(record?.school_xp?.[g.region-1]??0)>=progression.mastery.school_thresholds[g.mastery];
}
export function migrationView(g,tick){
  if(!g||!Number.isInteger(tick)||tick<0||tick>0xffffffff)return null;
  const t=(tick+g.offset)%rules.cycle_ticks,leg=Math.floor(t/rules.leg_ticks),active=leg<g.route.length;
  const elapsed=t%rules.leg_ticks,frenzy=active&&elapsed>=rules.leg_ticks-rules.frenzy_ticks;
  const until=active?(frenzy?rules.leg_ticks:rules.leg_ticks-rules.frenzy_ticks)-elapsed:rules.cycle_ticks-t;
  return {ground:g,...pos(g.route[active?leg:0]),active,leg,frenzy,bonus:active?(frenzy?rules.frenzy_bonus:rules.migration_bonus):0,seconds:Math.ceil(until/20)};
}
let lastTick=-1,views=[];
export function migrationViews(tick){
  if(tick!==lastTick){lastTick=tick;views=FIELD_GROUNDS.map(g=>migrationView(g,tick)).filter(Boolean);}
  return views;
}
const within=(p,x,y,r)=>(p.x-x)**2+(p.y-y)**2<=r*r;
export function migrationNear(x,y,layer,tick){
  if(layer!==1||!Number.isFinite(x)||!Number.isFinite(y))return null;
  return migrationViews(tick).find(s=>s.active&&within(s,x,y,rules.shoal_radius))??null;
}
export function groundNear(x,y,layer){
  if(layer!==1||!Number.isFinite(x)||!Number.isFinite(y))return null;
  return FIELD_GROUNDS.find(g=>within(groundPosition(g),x,y,rules.secret_radius))??null;
}
export function migrationLabel(s){
  return HABITATS[s.ground.region]+' · '+(!s.active?'Returns in '+s.seconds+'s':s.frenzy?'Feeding frenzy +'+s.bonus+' pp · moves in '+s.seconds+'s':'Migrating shoal +'+s.bonus+' pp · frenzy in '+s.seconds+'s');
}
export function fieldHint(x,y,layer,tick,bits,inventory,record,spiritRegion=0){
  if(!progressionReady(inventory))return '';
  const g=groundNear(x,y,layer);
  if(g)return groundKnown(g,bits)?g.name+' · '+(groundEligible(g,inventory,record)?secretCatchChance(g,spiritRegion)+'% exclusive fish'+(spiritRegion===g.region?' · Spirit bait':''):groundRequirement(g)):'Unusual still water · '+(groundEligible(g,inventory,record)?'Cast to investigate':groundRequirement(g));
  const s=migrationNear(x,y,layer,tick);return s?migrationLabel(s):'';
}
let markerTick=-1,markerBits=-1,markers=[],chartTick=-1,chartBits=-1,chartSurveys=-1,chartMarkers=[];
export function fieldMarkers(tick,bits,surveys=0){
  if(tick!==markerTick||bits!==markerBits){markerTick=tick;markerBits=bits;markers=[...migrationViews(tick).filter(s=>s.active).map(s=>({x:s.x,y:s.y,frenzy:s.frenzy,secret:false})),...FIELD_GROUNDS.filter(g=>groundKnown(g,bits)).map(g=>({...groundPosition(g),secret:true,frenzy:false}))];}
  if(!surveys)return markers;
  if(tick!==chartTick||bits!==chartBits||surveys!==chartSurveys){chartTick=tick;chartBits=bits;chartSurveys=surveys;chartMarkers=[...markers,...FIELD_GROUNDS.filter(g=>!groundKnown(g,bits)&&groundKnown(g,surveys)).map(g=>({...groundPosition(g),secret:true,frenzy:false,survey:true}))];}
  return chartMarkers;
}
export function paintField(ctx,x,y,layer,tick,bits,ox,oy,scale,w,h,now,reduced=false){
  if(layer!==1)return;
  const prev=ctx.globalAlpha??1,beat=reduced?0:(now%1600)/1600;
  // Bounded sprite-free ripple and schooling hints; no live fish entities.
  const marks=fieldMarkers(tick,bits);
  // Never append hidden locations to the shared chart-marker cache.
  const paint=s=>{
    const px=Math.round(ox+s.x*scale),py=Math.round(oy+s.y*scale);
    if(px< -90||px>w+90||py< -90||py>h+90)return;
    if(s.secret){
      const g=groundNear(s.x,s.y,layer);
      ctx.globalAlpha=prev;
      if(g)waterSign(ctx,g.region,px,py,now,reduced);
      return;
    }
    const color=s.frenzy?'#f3d27b':'#99dbcd';
    ctx.fillStyle=color;ctx.globalAlpha=prev*.8;
    for(let i=0;i<12;i++){
      const a=i*Math.PI/6+beat*.8,r=36;
      ctx.fillRect(Math.round(px+Math.cos(a)*(r+beat*12)),Math.round(py+Math.sin(a)*(r*.42+beat*6)),s.frenzy?4:2,1);
    }
    ctx.globalAlpha=prev*.55;
    for(let i=0;i<6;i++){
      const a=i*2.4+beat*6.28;
      ctx.fillRect(Math.round(px+Math.cos(a)*18),Math.round(py+Math.sin(a)*9),3,2);
    }
  };
  for(const s of marks)paint(s);
  for(const g of FIELD_GROUNDS){const p=groundPosition(g);if(!groundKnown(g,bits)&&within(p,x,y,150))paint({x:p.x,y:p.y,secret:true,frenzy:false});}
  ctx.globalAlpha=prev;
}
