// Every surface point is traversable. The server still integrates every step.
export function planFerryRoute(mask,start,goal){
  if(![start,goal].every(p=>p&&[0,1,3].includes(p.layer)&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&
    p.x>=0&&p.y>=0&&p.x<=10000&&p.y<=10000&&
    (mask(Math.min(399,Math.floor(p.x/25)),Math.min(399,Math.floor(p.y/25)))&1)))return null;
  return [{...goal}];
}
export function createFerryNavigator(mask,start,goal){
  const route=planFerryRoute(mask,start,goal);
  if(!route)return null;
  return {route,next(p){
    if(p.layer===2)return {kind:'blocked'};
    const dx=goal.x-p.x,dy=goal.y-p.y,d=Math.hypot(dx,dy);
    if(d<=7.5)return {kind:'arrived'};
    return {kind:'move',dx:Math.round(dx/d*1000)/1000,dy:Math.round(dy/d*1000)/1000};
  }};
}
export function ferryDistance(route,start){
  let distance=0,p=start;for(const q of route){distance+=Math.hypot(q.x-p.x,q.y-p.y);p=q;}return distance;
}
