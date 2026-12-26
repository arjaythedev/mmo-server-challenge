// Petting stays local to the player. Keep each response keyed to the
// animal so the click target, feet and hearts all follow the same pose.
import {petName,petGreeting} from './pet-stories.js';
function heart(g,x,y){
 const stroke=(u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(x+u,y+v,w,h);};
 const dark='#592342';
 stroke(-4,-3,9,4,dark);stroke(-3,-4,3,7,dark);stroke(1,-4,3,7,dark);
 stroke(-2,2,5,2,dark);stroke(-1,4,3,1,dark);stroke(0,5,1,1,dark);
 const pink='#ff5673';
 stroke(-3,-2,7,3,pink);stroke(-3,-3,2,1,pink);stroke(2,-3,2,1,pink);
 stroke(-2,1,5,1,pink);stroke(-1,2,3,1,pink);stroke(0,3,1,1,pink);
 stroke(-2,-2,2,1,'#fff8df');stroke(-3,-1,1,1,'#fff8df');
}
export function createPetCare(){
 const pets=[],responses=new Map(),visits=new Map();
 let time=0,cx=0,cy=0,walking=false;
 function begin(now,layer,width,height){
  pets.length=0;time=now;cx=Math.round(width/2);cy=Math.round(height/2);
  walking=layer===0||layer===3;
  for(const [id,r] of responses)if(now-r.start>=2400)responses.delete(id);
 }
 function observe(item){
  const {a,p}=item;
  if(a.kind!=='cat'&&a.kind!=='dog')return;
  item.name=a.name||petName(a.kind,a.seed);
  const response=responses.get(a.id),age=response?time-response.start:Infinity;
  item.age=age;
  // Pause to be petted, then ease back to the moving schedule. A pet
  // can be greeted again during its response, including after bedtime.
  if(age<2400){
   const hold=Math.min(1,(2400-age)/700);
   item.x+=Math.round((response.x-p.x)*hold);
   item.y+=Math.round((response.y-p.y)*hold);
   if(age<1700){
    p.state='happy';p.frame=Math.floor(age/76)%4;
    p.dir=cx<item.x?-1:1;
    item.lift=Math.round((a.kind==='dog'?6:3)*Math.max(0,1-age/1200)*Math.abs(Math.sin(age/131)));
   }
  }
  if(!walking)return;
  item.distance=Math.hypot(item.x-cx,item.y-cy)/1.28;
  if(item.distance<=70)pets.push(item);
  // Keep a pet readable if the player stops right over its feet.
  if(Math.abs(item.y-cy)<14&&Math.abs(item.x-cx)<19){
   item.y=cy+8;
   item.x=cx+(item.x<cx?-14:14);
  }
  if(age>=1700&&item.distance<36&&p.state!=='walk'&&p.state!=='sleep')p.dir=cx<item.x?-1:1;
 }
 function nearest(npc=null,px=null,py=null){
  let best=null,limit=44;
  if(px===null&&npc){
   const d=Math.hypot(npc.px-cx,npc.py-cy)/1.28;
   limit=Math.min(limit,d-(npc.service?6:0));
  }
  for(const pet of pets){
   if(px!==null){
    const label=pet.plate&&Math.abs(px-pet.x)<=pet.plate.w&&Math.abs(py-pet.plate.y)<=7;
    if(!label&&(Math.abs(px-pet.x)>17||py<pet.y-21||py>pet.y+5))continue;
   }
   if(pet.distance<=limit){best=pet;limit=pet.distance;}
  }
  return best;
 }
 function greet(pet){
  if(!pets.includes(pet)||pet.distance>44)return '';
  const {a,p,name}=pet,prior=responses.get(a.id);
  responses.set(a.id,{x:prior&&pet.age<1700?prior.x:p.x,y:prior&&pet.age<1700?prior.y:p.y,start:time});
  const visit=visits.get(a.id)??0;
  // A drowsy greeting shouldn't skip the start of an animal's story.
  if(p.state!=='sleep')visits.set(a.id,visit+1);
  return petGreeting(a,name,p.state,visit);
 }
 function draw(g,selected,place){
  for(const pet of pets){
   const {x,y,age}=pet;
   if(age<2150){
    for(let i=0;i<3;i++){
     const t=(age-i*310)/1470;
     if(t<0||t>=1)continue;
     const xx=x+[0,-10,9][i]+Math.round(3*Math.sin(t*6+i));
     const yy=y-21-Math.round(t*24);
     if(t<.84)heart(g,xx,yy);
     else{g.fillStyle='#fff0b1';g.fillRect(xx-2,yy,5,1);g.fillRect(xx,yy-2,1,5);}
    }
   }else if(pet===selected){
    const w=Math.ceil(pet.name.length*2.5)+10,base=y-22;
    const z=place(x,base,w,6);
    if(!z)continue;
    pet.plate={w,y:z};
    g.fillStyle='#12283c';g.fillRect(x-w,z-5,2*w,10);g.fillRect(x-w+1,z-6,2*w-2,12);
    g.fillStyle='#ffd47a';
    for(const [u,v] of [[2,-2],[5,-4],[8,-2]])g.fillRect(x-w+u,z+v,2,2);
    g.fillRect(x-w+4,z,4,3);
    g.fillStyle='#ffefc8';g.font='bold 8px monospace';g.textAlign='center';g.fillText(pet.name,x+5,z+3);
   }
  }
 }
 return {begin,observe,nearest,greet,draw};
}
