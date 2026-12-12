// Keep the existing numeric IDs; kind 1 is retired, not reassigned.
export const CHECK_NAMES=["Strike · Space",null,"Memory · 1–9","Knotwork · Connect","Ripple rhythm · Tap"];
export const checkLimit=kind=>kind===3?220:120;
// A six-tick blackout separates the visible pattern from recall.
export const MEMORY_HIDE_TICK=20, MEMORY_INPUT_TICK=26;
const FLOW_TEMPLATES=[[5,11,0,1,2,3,7,6,10,11,15,14,13,12,8,9,5,4],[5,11,0,4,5,1,2,3,7,6,10,11,15,14,13,9,8,12],[6,11,0,4,8,12,13,14,15,11,7,6,10,9,5,1,2,3],[4,10,1,0,4,8,12,13,14,15,11,7,3,2,6,10,9,5],[4,9,2,3,7,11,15,14,10,6,5,1,0,4,8,12,13,9],[5,11,3,2,1,0,4,8,12,13,9,5,6,7,11,15,14,10],[4,9,3,7,11,15,14,10,6,5,9,13,12,8,4,0,1,2],[4,9,4,8,12,13,14,15,11,7,3,2,6,10,9,5,1,0],[5,10,6,5,9,13,12,8,4,0,1,2,3,7,11,10,14,15],[4,10,8,12,13,14,15,11,7,6,10,9,5,4,0,1,2,3],[4,9,11,15,14,13,12,8,4,5,9,10,6,7,3,2,1,0],[4,10,14,15,11,7,3,2,1,0,4,5,6,10,9,13,12,8]];
export function flowSolution(seed){
  const t=FLOW_TEMPLATES[seed%FLOW_TEMPLATES.length],sym=Math.floor(seed/FLOW_TEMPLATES.length)%8;
  const transform=cell=>{let x=cell%4,y=Math.floor(cell/4);if(sym&4)x=3-x;for(let i=0;i<(sym&3);i++)[x,y]=[3-y,x];return y*4+x;};
  return [t.slice(2,t[0]+2),t.slice(t[0]+2,t[1]+2),t.slice(t[1]+2)].map(path=>path.map(transform));
}
export function flowPairs(seed){return flowSolution(seed).map(p=>[p[0],p.at(-1)]);}
export const adjacent=(a,b)=>Math.abs(a%4-b%4)+Math.abs(Math.floor(a/4)-Math.floor(b/4))===1;
export function flowValid(seed,log){
  if(log.length!==16)return false;
  const pairs=flowPairs(seed),seen=new Set(),done=new Set();let active=null;
  for(const [,cell] of log){
    if(!Number.isInteger(cell)||cell<0||cell>=16||seen.has(cell))return false;
    seen.add(cell);const color=pairs.findIndex(p=>p.includes(cell));
    if(active){
      if(!adjacent(active.prev,cell))return false;
      if(cell===active.target){done.add(active.color);active=null;}
      else {if(color!==-1)return false;active.prev=cell;}
    }else{
      if(color===-1||done.has(color))return false;
      active={color,target:pairs[color].find(v=>v!==cell),prev:cell};
    }
  }
  return !active&&done.size===3&&seen.size===16;
}
export function rhythmTargets(seed){
  let state=(seed^0x9e3779b9)>>>0,previous=12;
  return Array.from({length:4},(_,i)=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    let zone=(state>>>16)%12;if(zone===previous)zone=(zone+1+state%11)%12;
    previous=zone;return [26+i*26+(state>>>24)%5,zone];
  });
}
export const sequence = (seed) => [1, 9, 81].map((place) => Math.floor(seed / place) % 9);
export const needle = (seed, elapsed) => (seed + elapsed * 3) % 64;
// Prediction only. The server independently verifies every submitted input log.
export function quality(kind, seed, log, elapsed) {
  const last = log.at(-1)?.[0];
  if (
    last === undefined ||
    last < 3 ||
    last > checkLimit(kind) ||
    (kind >= 3 && log[0][0] < 3) ||
    last > elapsed + 1 ||
    log.some(([t], i) => i && (kind===3?t<log[i-1][0]:t<=log[i-1][0]))
  )
    return 0;
  if (kind === 0) {
    const diff = Math.abs(needle(seed, last) - 32);
    return log.length === 1 && log[0][1] === 0 && diff <= 9
      ? 150 - diff * 6
      : 0;
  }
  if(kind===3)return flowValid(seed,log)?150-Math.floor(Math.min(last,180)/3):0;
  if(kind===4){
    const targets=rhythmTargets(seed);
    if(log.length!==targets.length||log.some(([t,v],i)=>v!==targets[i][1]||Math.abs(t-targets[i][0])>5))return 0;
    return 150-log.reduce((sum,[t],i)=>sum+Math.abs(t-targets[i][0]),0)*3;
  }
  if (kind !== 2) return 0;
  const pattern = sequence(seed);
  return log.length === 3 &&
    log.every(([t, v], i) => v === pattern[i] && t >= MEMORY_INPUT_TICK)
    ? 150 - Math.floor(Math.min(last, 90) / 2)
    : 0;
}

// Use a separate mix for screen placement so all crew see the same relative
// location, including a member joining a round already in progress.
export function checkPosition(round, seed) {
  let state = (round ^ (seed << 16)) >>> 0;
  const sample = () => {
    state = (state + 0x9e3779b9) >>> 0;
    let m = Math.imul(state ^ (state >>> 16), 0x21f0aaad);
    m = Math.imul(m ^ (m >>> 15), 0x735a2d97);
    return ((m ^ (m >>> 15)) >>> 0) / 4294967296;
  };
  return [sample(), sample()];
}
