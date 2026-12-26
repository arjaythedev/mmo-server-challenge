// Town and dialogue artwork use the same swatches. Jobs 7 and 8 are the
// masters and guests, whose individual palettes come from the story data.
export const townColours=[
  ['#623640','#a65341','#ffbe83','#b95f48','#148c91','#75d7cb','#ffb24e','#d53f47','#ff9154'],
  ['#3b2c37','#7f4441','#e5a06c','#a24a39','#994531','#df783f','#ffd78c','#633537','#ba6950'],
  ['#783b36','#cb6847','#ffcb8d','#c26b51','#bb3b58','#f98570','#ffe8bb','#813451','#dd7773'],
  ['#43333c','#865750','#f3b280','#ad5745','#27527f','#59a1c1','#ffd05c','#213953','#568f9d'],
  ['#c9dcdb','#fff8de','#f8b977','#c7654a','#226e73','#6dc2b2','#ffbf4d','#194154','#569793'],
  ['#3a2d36','#754239','#d08559','#91402c','#a95836','#df8d4e','#ffd669','#744239','#e9ad65'],
  ['#56345f','#975481','#ffd09e','#cb705e','#7b50a2','#d893cc','#ffe29c','#533a72','#c593c8'],
  null,null,
  ['#603432','#c06837','#efac75','#bb5945','#317fab','#74dccc','#fff0a6','#285368','#7bafac'],
  ['#65323e','#af4e40','#ffc295','#bf6850','#c44463','#ff8b89','#ffcb65','#8b365e','#ec846e'],
  ['#592f38','#af6035','#eba572','#aa4c38','#3e8453','#a9cb6d','#ffd874','#375c4d','#89b765'],
  ['#372b33','#774336','#c67a50','#8d4231','#825035','#cf7b48','#ffce74','#693939','#d0a158'],
  ['#acbac4','#fff3d6','#e8a672','#af5748','#624c85','#bd93c6','#fed98e','#4d3e67','#9898c9']
].map(row=>{
  if(!row)return null;
  const [hair,hairLight,skin,shade,body,light,trim,roof,roofLight]=row;
  return {hair,hairLight,skin,shade,body,light,trim,roof,roofLight};
});
const ink='#20283a',linen='#fff2cc',amber='#ffbd4a';

export function paintTownsperson(rect,job,dir,frame){
  const {hair,hairLight,skin,shade,body,light,trim,roof,roofLight}=townColours[job];
  const child=job===9||job===10,step=frame===1?1:frame===2?-1:0;
  const bob=frame===2?-1:0,work=frame===4?1:0,shoulder=child?15:11;
  const r=(x,y,w,h,c)=>rect(dir?25-x-w:x,y,w,h,c);
  const h=(x,y,w,v,c)=>r(x,y+bob+(child?4:0),w,v,c);
  // Cuffs, boots and hands all step separately so the body can bob without
  // sliding the planted foot across the ground.
  for(const s of [-1,1]){
    const x=10+s*2,sole=21-(step===s?1:0);
    r(x,17,4,sole-16,ink);r(x+1,18,2,sole-18,'#476278');
    r(x+(s<0?-1:0),sole,5,2,ink);r(x+1,sole,2,1,'#7c4841');
    const u=s*(child?5:6)+10,v=shoulder+bob-s*step;
    r(u,v,4,6,ink);r(u+1,v,2,4,body);r(u+1,v+1,2,1,light);
    r(u+1,v+4,2,2,skin);r(u+1,v+6,2,1,ink);
  }
  const y=shoulder+bob,bottom=child?20:19;
  r(7,y,11,bottom-y,ink);r(8,y+1,9,bottom-y-2,body);r(9,y+1,2,bottom-y-2,light);
  r(8,bottom-2,9,1,roof);r(12,bottom-2,2,1,trim);
  if([0,1,2,11,12].includes(job)){
    const apron=job===1||job===12?roof:linen;
    r(9,y+1,1,6,apron);r(15,y+1,1,6,apron);
    r(9,14,7,5,apron);r(10,16,3,2,job===1?roofLight:'#e9ba7f');
  }
  if(job===3||job===4||job===13){
    r(6,12,3,2,trim);r(16,12,3,2,trim);
    r(8,17,9,1,roof);r(11,17,3,1,trim);
    for(const x of [10,14])for(const y of [14,16])r(x,y,1,1,trim);
  }
  if(job===2||job===6||job===10||job===13){
    for(const x of [5,17]){
      h(x,5,3,8,ink);h(x+1,6,2,6,hair);h(x+1,9,2,1,hairLight);
      h(x,11,3,1,trim);
    }
  }
  // Rounded three-quarter head, asymmetrical hair and a readable expression.
  h(7,3,11,8,ink);h(6,4,13,5,ink);h(8,10,9,2,ink);
  h(7,4,11,5,hair);h(8,5,9,5,shade);h(9,6,8,4,skin);h(10,10,6,1,skin);
  h(7,7,2,2,skin);h(7,8,1,1,shade);
  for(const x of [10,15]){h(x,7,2,2,ink);h(x,7,1,1,linen);}
  h(9,9,2,1,'#eb7055');h(16,9,1,1,'#eb7055');h(13,10,2,1,shade);
  h(7,2,10,4,ink);h(9,1,7,2,ink);h(8,3,9,2,hair);h(9,2,6,1,hair);
  h(8,4,3,3,hair);h(10,3,4,1,hairLight);h(12,5,2,1,hair);
  if(job===0){
    h(6,4,12,2,roof);h(7,4,8,1,roofLight);h(5,4,2,4,roof);h(4,4,2,2,roofLight);
    h(7,9,1,2,amber);
    const v=13-work;
    r(2,v,3,5,ink);r(3,v+2,10,3,ink);r(6,v+1,6,5,ink);
    r(3,v+1,2,3,'#3ba7af');r(5,v+2,7,2,'#59bdb2');r(7,v+4,5,1,linen);r(10,v+2,1,1,ink);
  }else if(job===1){
    h(8,4,10,2,ink);h(9,9,8,2,hair);h(10,11,6,1,hair);h(12,10,3,1,skin);
    for(const x of [10,14]){h(x,3,3,3,trim);h(x+1,4,2,1,'#386e81');}
    const v=10-work*4;
    r(19,v,2,18-v,ink);r(19,v+1,1,16-v,roofLight);
    r(16,v,8,4,ink);r(17,v+1,6,2,'#7592a2');r(17,v+1,4,1,'#b5e0da');
  }else if(job===2){
    h(7,2,10,2,trim);h(9,1,5,1,linen);h(5,3,4,2,linen);
    r(1,16-work,9,2,ink);r(2,16-work,8,1,roofLight);
    r(3,13-work,4,3,linen);r(3,13-work,3,1,roof);
  }else if(job===3){
    h(6,2,13,4,ink);h(7,2,11,2,linen);h(8,1,9,2,linen);h(8,4,10,1,roof);
    h(12,2,3,2,amber);h(11,9,5,1,hair);
    if(work){r(17,8,3,6,ink);r(18,8,2,4,body);r(17,7,3,2,skin);}
  }else if(job===4){
    h(9,9,9,3,hair);h(10,12,7,2,hair);h(12,14,3,1,hairLight);
    h(10,9,7,1,hairLight);h(11,11,5,2,hairLight);h(12,10,3,1,shade);
    // Watch cap and cane distinguish the harbor elder from a school master.
    h(7,2,10,3,roof);h(9,1,7,2,body);h(8,2,5,1,light);
    h(6,4,13,2,ink);h(7,4,11,1,body);h(14,3,2,2,trim);
    h(10,6,2,1,hairLight);h(15,6,2,1,hairLight);
  }else if(job===5){
    h(6,4,12,2,trim);h(7,4,8,1,amber);
    if(step){
      r(6,12+bob,13,9,ink);r(7,13+bob,11,7,'#bc673f');r(7,13+bob,11,1,trim);
      r(7,19+bob,11,1,roof);for(const x of [8,12,16])r(x,14+bob,1,5,'#e09352');
    }
  }else if(job===6||job===11||job===10){
    h(6,4,4,2,trim);h(7,3,2,4,trim);h(7,4,2,2,'#f47e54');
    if(job===11){h(5,3,3,4,hair);h(6,4,2,1,hairLight);}
  }else if(job===12){
    h(7,2,10,3,trim);h(5,4,15,2,ink);h(6,4,13,1,amber);h(8,3,9,1,roof);
  }else if(job===13){
    h(6,2,5,5,hair);h(7,2,4,1,hairLight);h(9,6,4,1,roof);h(14,6,4,1,roof);
    h(9,9,4,1,roof);h(14,9,4,1,roof);h(12,8,3,1,roof);
  }
  if(job===4||job===13){
    r(20,13,2,10,ink);r(20,14,1,8,'#af6138');r(18,12,5,2,ink);r(19,12,3,1,amber);
  }
}
