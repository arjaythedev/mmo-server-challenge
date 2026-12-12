// Five new civilian silhouettes, kept in the existing world sprite atlas.
const colors=[
 ['#69452f','#c9955f','#4c8c9c','#9bccbc','#dfb98b'],
 ['#62413a','#be8763','#ae647d','#e1a2a2','#edc29a'],
 ['#5d443e','#976c4e','#638b65','#b4bf85','#d8a780'],
 ['#483c35','#795c44','#817360','#c3a678','#ba8869'],
 ['#c4c3ac','#e7dfc7','#7c738e','#bfb6c6','#d3a883']
];
export function paintCivilian(r,p,type,dir,frame){
 const [hair,hi,body,trim,skin]=colors[type],child=type<2,elder=type===4,flip=dir?-1:1;
 const walk=frame===1||frame===2,step=walk?(frame===1?1:-1):0,bob=step<0?-1:0;
 const R=(x,y,w,h,c)=>r(dir?25-x-w:x,y,w,h,c),P=(q,c)=>p(q.map(([x,y])=>[dir?25-x:x,y]),c);
 if(child){
   // Shorter legs and body, larger uncovered head, distinctive hair.
   R(7,23,11,1,'#60765e');R(9,19,3,4-step,'#53656b');R(14,19,3,4+step,'#45575c');
   R(8,22-step,5,2,'#39454a');R(13,22+step,5,2,'#39454a');
   P([[7,13+bob],[17,13+bob],[19,20],[6,20]],body);R(9,15+bob,7,2,trim);
   R(8,8+bob,9,6,skin);R(7,6+bob,11,4,hair);R(9,5+bob,7,2,hi);R(15,10+bob,1,1,'#33444b');
   if(type===0){R(7,7+bob,3,4,hair);R(10,5+bob,3,1,hi);R(10,17,5,1,'#e0cc9a');}
   else{R(6,8+bob,3,7,hair);R(17,8+bob,3,7,hair);R(6,10+bob,2,2,trim);R(18,10+bob,2,2,trim);R(9,18,7,2,trim);}
   R(5,15+bob+step,3,4,body);R(17,15+bob-step,3,4,body);R(5,18+bob+step,3,2,skin);R(17,18+bob-step,3,2,skin);
 }else{
   R(6,23,13,1,'#60765e');R(9,17,3,5-step,'#495c60');R(14,17,3,5+step,'#3d5056');
   R(8,22-step,5,2,'#293e46');R(13,22+step,5,2,'#293e46');
   P([[7,9+bob],[17,9+bob],[19,18],[6,18]],body);R(9,11+bob,7,3,trim);
   R(8,4+bob,9,6,skin);R(7,2+bob,11,4,hair);R(9,2+bob,7,1,hi);R(15,6+bob,1,1,'#394750');
   R(5,11+bob+step,3,5,body);R(17,11+bob-step,3,5,body);R(5,15+bob+step,3,2,skin);R(17,15+bob-step,3,2,skin);
   if(type===2){R(7,4+bob,3,7,hair);R(17,4+bob,2,6,hair);}
   if(type===3){R(7,2,11,2,'#75654d');R(5,4,16,1,'#615742');R(9,12,7,6,'#b39870');R(9,12,1,6,'#8b795d');}
   if(elder){R(8,7+bob,8,2,'#c4c3ac');R(20,12,2,11,'#9c7850');R(18,11,4,2,'#bda47a');R(8,10,10,2,trim);}
 }
}
