// Small-scale working waterfront details, painted into the existing
// cached terrain chunks. The middle 18px of each pier remains clear.
export function paintQuayDetail(r,d,x){
 const i=x-d.start,last=x===d.end,theme=d.row===278?1:d.row===369?2:0;
 const wood=['#8c6347','#82674a','#795d49'][theme],hi=['#d7b98a','#cbb486','#c7b29a'][theme];
 // Continuous timber rails, darker seaward edge and regular piling ends.
 r(0,0,32,2,wood);r(0,1,32,1,hi);r(0,29,32,3,wood);r(0,29,32,1,hi);
 for(const u of [3,27]){
  r(u,0,3,5,'#654f3b');r(u,0,3,1,hi);
  r(u,27,3,5,'#654f3b');r(u,27,3,1,hi);
 }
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
