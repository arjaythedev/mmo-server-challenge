import assert from 'node:assert/strict';
import {flowPairs,flowSolution,flowValid,quality,rhythmTargets,checkLimit} from '../web/check.js';
import {createFlowBoard,rhythmCue,rhythmPosition} from '../web/advanced-checks.js';
const distinct=new Set();
for(let seed=0;seed<96;seed++){
  const solution=flowSolution(seed),pairs=flowPairs(seed);
  distinct.add(JSON.stringify(pairs.map(p=>[...p].sort((a,b)=>a-b)).sort((a,b)=>a[0]-b[0])));
  assert.equal(new Set(solution.flat()).size,16);
  assert(flowValid(seed,solution.flat().map(c=>[40,c])));
  for(const reversed of [false,true]){
    const board=createFlowBoard(seed);
    for(const path0 of reversed?solution.slice().reverse():solution){
      const path=reversed?path0.slice().reverse():path0;
      assert(board.touch(path[0]));
      for(const c of path.slice(1))assert(board.extend(c),'Path step rejected '+seed+' '+c);
    }
    assert(board.complete());
    assert.equal(quality(3,seed,board.log(90),90),120);
    assert.equal(quality(3,seed,board.log(221),221),0);
    board.reset();assert.equal(board.snapshot().used,0);
  }
  const board=createFlowBoard(seed),p=solution[0];
  assert(board.touch(p[0]));assert(board.extend(p[1]));assert(board.extend(p[0]));
  assert.equal(board.snapshot().paths[0].length,1);
  const invalid=solution.flat().map(c=>[40,c]);invalid[1][1]=invalid[0][1];
  assert(!flowValid(seed,invalid));
  const wrong=solution.flat().map(c=>[40,c]);[wrong[1][1],wrong[2][1]]=[wrong[2][1],wrong[1][1]];
  assert(!flowValid(seed,wrong));
}
assert(distinct.size>=48,'Sufficiently diverse endpoint puzzles');
let scheduleCount=0;
for(let seed=0;seed<65536;seed++){
  const schedule=rhythmTargets(seed);
  assert.equal(schedule.length,4);
  assert(schedule.every(([t,v],i)=>t>=26&&t<=108&&v>=0&&v<12&&(!i||v!==schedule[i-1][1]&&t-schedule[i-1][0]>=22)));
  assert.equal(quality(4,seed,schedule,schedule.at(-1)[0]),150);
  for(const [i,[due,zone]] of schedule.entries()){
    const log=schedule.slice(0,i),cue=rhythmCue(seed,due,log);
    assert.equal(cue.index,i);assert.equal(cue.zone,zone);assert(cue.hittable);assert.equal(cue.scale,1);
  }
  assert(rhythmCue(seed,schedule.at(-1)[0]+6,schedule).finished);
  scheduleCount++;
}
for(const [w,h] of [[1280,720],[800,600],[390,844],[360,440]]){
  const obstacles=[{left:10,top:10,right:Math.min(w-10,380),bottom:100},{left:10,top:120,right:Math.min(w-10,275),bottom:290},{left:w-108,top:h-120,right:w-6,bottom:h-6}];
  for(let zone=0;zone<12;zone++){
    const p=rhythmPosition(w,h,zone,obstacles,w<440?39:46);
    assert(p.x>=23&&p.y>=23&&p.x<=w-23&&p.y<=h-23);
    if(w>=800)assert(obstacles.every(o=>p.x+46<=o.left||p.x-46>=o.right||p.y+46<=o.top||p.y-46>=o.bottom));
  }
}
assert.equal(checkLimit(3),220);assert.equal(checkLimit(4),120);
console.log('Knotwork: '+distinct.size+' distinct endpoint boards; all 96 seeds solved forwards/reversed, with reset/backtracking and invalid moves tested. Rhythm: '+scheduleCount+' schedules and responsive target placement verified.');
