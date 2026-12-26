// Small-scale working waterfront details, painted into the existing
// cached terrain chunks. The middle 16px of each pier remains clear.
export function paintQuayDetail(r,d,x){
 const i=x-d.start,last=x===d.end,theme=d.row===278?1:d.row===369?2:0;
 const hi=['#e5bf83','#efc788','#e1c99d'][theme];
 // Regional trim under the outer rail.
 r(0,29,32,1,['#4f7875','#6e784d','#527685'][theme]);
 if(last)return; // keep the boarding chevron unobscured
 if(d.fish){
  // Line basket, short cleat and cork floats at the edge of the deck.
  if(i%3===1){
   r(10,2,9,5,'#655342');r(11,3,7,3,'#b49a71');r(12,4,5,1,'#796b51');
   for(let u=10;u<20;u+=3)r(u,7,2,1,'#cb9965');
  }else if(i%3===2){
   r(12,25,7,2,'#5d5142');r(14,24,3,4,'#8b7358');r(13,25,5,1,'#d3b58a');
  }else{
   r(10,3,5,3,'#8a6946');r(11,3,3,1,'#dfbc85');
  }
 }else if(i%2===1){ // Cargo berth: short stacks, ropes and bumper blocks.
  r(10,2,10,5,'#78563d');r(11,2,8,1,'#cda46c');r(13,3,1,4,'#ab8258');r(16,3,1,4,'#ab8258');
  r(10,25,8,2,'#604c3c');r(13,24,2,4,hi);
 }
}

// Warm cedar boards share a broad grain, worn leading edge and blue-black
// iron bolts. The outer face of the pier is shaded down to the waterline.
export function paintDeck(r,variant,cap=false){
 const dark='#493539',oak=['#c58651','#cf915b','#d99c60','#c88954','#da995d'];
 r(0,0,32,32,dark);
 for(let i=0;i<4;i++){
  const x=i*8,k=(i+3*variant)%5;
  r(x,2,7,26,oak[k]);r(x,3,1,24,'#ecaf69');
  r(x+2,4+(i*7+variant*3)%8,1,6+k,'#ac6c46');
  r(x+4,12+(i*3+variant*5)%7,1,7,'#e6aa65');r(x+4,14+k,2,1,'#b77846');
  for(const y of [5,23]){r(x+3,y,2,2,'#895137');r(x+3,y,1,1,'#efbe85');}
 }
 r(0,0,32,4,'#774842');r(0,0,32,2,'#df9959');r(0,0,32,1,'#ffd690');
 r(0,27,32,5,dark);r(0,27,32,1,'#f5bf74');r(0,28,32,2,'#946143');
 for(const x of cap?[2,25]:[2])for(const y of [0,24]){
  r(x,y,5,8,dark);r(x+1,y+2,3,5,'#945438');r(x+1,y+3,1,3,'#d58744');
  r(x-1,y+4,7,1,'#f4d69b');r(x,y,5,3,'#d9a065');r(x,y,5,1,'#ffe2a2');r(x+2,y+1,2,1,'#95613b');
 }
 if(cap){
  // A painted arrow on the float shows the water-side boarding position.
  r(29,0,3,32,dark);r(29,0,1,32,'#edae6b');
  for(let i=0;i<7;i++)r(9+i,15+i,14-i*2,1,'#fff1ad');
  r(14,10,4,7,'#fff1ad');
 }
}


// Four boards widen in steps from the lane to the first mooring post.
export function paintPierRamp(r){
 for(let j=0;j<4;j++){
  const x=8+j*6,y=7-j*2,h=32-2*y;
  r(x,y,6,h,'#664437');r(x+1,y,5,h-2,j%2?'#dc9d5f':'#c7854c');
  r(x+1,y,5,1,'#fbd384');r(x+1,y+1,1,h-4,'#efae66');
  r(x+3,y+2,1,2,'#875137');r(x+3,28-y,1,1,'#834738');
  r(x+3,12+(j*3)%5,1,5,'#b66a44');r(x+4,12+(j*3)%5,1,4,'#e6ad66');
 }
}
