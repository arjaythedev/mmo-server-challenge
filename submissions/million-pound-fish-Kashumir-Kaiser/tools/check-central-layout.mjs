import assert from 'node:assert/strict';
import {CENTRAL_ISLANDS,centralMask,centralCell,centralPort,centralShop,centralPier,centralSlip,centralPortAt,centralShopAt,boardingLayer,ferryDestinations} from '../web/central-islands.js';
assert.equal(CENTRAL_ISLANDS.length,4);
assert.equal(ferryDestinations(0).length,4);
for(const i of CENTRAL_ISLANDS){
  const p=centralPort(i),s=centralShop(i),sx=i.cx+i.edge+5,sy=i.cy+1;
  assert.equal(centralMask(Math.floor(p.x/25),Math.floor(p.y/25)),8);
  assert.equal(centralMask(Math.floor(s.x/25),Math.floor(s.y/25)),8);
  assert.equal(centralPortAt(p.x,p.y,3),i);assert(!centralPortAt(p.x,p.y,0));
  assert(centralShopAt(s.x,s.y,3));assert(!centralShopAt(s.x,s.y,0));
  assert(centralPier(p.x,p.y));assert(centralSlip(sx,sy));assert.equal(centralMask(sx,sy),10);
  assert.equal(boardingLayer(10,1),3);assert.equal(boardingLayer(10,3),1);assert.equal(boardingLayer(10,0),null);
  assert(!ferryDestinations(i.id).some(d=>d.id===i.id));
  assert(ferryDestinations(i.id).some(d=>d.id===0));
  // All walkable cells on this island must be reachable from its dock.
  const seen=new Set(),q=[[sx,sy]];
  seen.add(sy*400+sx);
  for(let k=0;k<q.length;k++){
    const [x,y]=q[k];
    for(const [a,b] of [[x+1,y],[x-1,y],[x,y+1],[x,y-1]]){
      const c=centralCell(a,b),key=b*400+a;
      if(c?.island===i&&(c.mask&8)&&!seen.has(key)){seen.add(key);q.push([a,b]);}
    }
  }
  let count=0;
  for(let y=0;y<400;y++)for(let x=0;x<400;x++){
    const c=centralCell(x,y);if(c?.island===i&&(c.mask&8))count++;
  }
  assert.equal(seen.size,count,i.name+' disconnected terrain');
  for(const [dx,dy] of i.plots){assert.equal(centralCell(i.cx+dx,i.cy+dy+1).kind,'road','House frontage');assert(centralCell(i.cx+dx,i.cy+dy).height<4);}
  const roads=new Set(i.roads.map(([x,y])=>x+','+y)),reachable=new Set(['0,0']),todo=[[0,0]];
  for(let j=0;j<todo.length;j++){const [x,y]=todo[j];for(const [a,b] of [[x-1,y],[x+1,y],[x,y-1],[x,y+1]]){const k=a+','+b;if(roads.has(k)&&!reachable.has(k)){reachable.add(k);todo.push([a,b]);}}}
  assert.equal(reachable.size,roads.size,'School roads connected');
  for(const [dx,dy] of i.trees)assert(centralCell(i.cx+dx,i.cy+dy).height<(i.theme===2?3:6));
  for(const [dx,dy] of [...i.plots,...i.trees,...i.features])assert.equal(centralMask(i.cx+dx,i.cy+dy),8);
  console.log(i.name+': '+count+' connected walking cells, one market and boarding slip.');
}
