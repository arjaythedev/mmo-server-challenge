import {townColours} from './civilian-art.js';
const linen='#fff2cc';
function harbour(r){
 // Evening horizon, distant terns and a pale setting sun.
 r(0,0,64,72,'#164964');r(0,9,64,10,'#206983');r(0,19,64,12,'#3b91a1');
 r(0,31,64,6,'#69bfb2');r(0,37,64,6,'#f0b675');r(0,43,64,29,'#255d73');
 for(let y=27;y<=43;y++){
   const w=Math.floor(Math.sqrt(100-(y-37)**2));if(w)r(51-w,y,w*2,1,'#ffe59d');
 }
 for(const [x,y,w] of [[2,14,6],[0,15,14],[4,16,6],[54,23,9],[51,24,13],[0,35,8],[52,38,12],[3,46,6],[59,45,4],[52,48,7],[0,51,7]]){
   r(x,y,w,1,y<32?'#72b8b1':y<43?'#ffd79b':'#72bbaf');
 }
 for(const [x,y] of [[4,22],[55,10]]){
   r(x,y,2,1,linen);r(x+2,y+1,2,1,linen);r(x+4,y,2,1,linen);
 }
}

// Hand-authored 64x72 busts, with separate expressions. Rasterized once
// into the existing master atlas, never stretched world-character sprites.
export function paintDialogueBust(rect,p,id,expression=0,job=null){
 const r=rect,ink='#20283a',dark='#5b403e',skin=p.skin,shadow=p.shade,lit=p.skin==='#d08559'||p.skin==='#c67a50'?'#e9a06c':'#ffdfa6';
 function poly(points,c){const min=Math.min(...points.map(q=>q[1])),max=Math.max(...points.map(q=>q[1]));for(let y=min;y<max;y++){const xs=[];for(let i=0,j=points.length-1;i<points.length;j=i++){const [a,b]=points[j],[d,e]=points[i];if((b>y+.5)!==(e>y+.5))xs.push(a+(y+.5-b)*(d-a)/(e-b));}xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2){const a=Math.ceil(xs[i]-.5),b=Math.ceil(xs[i+1]-.5);if(b>a)r(a,y,b-a,1,c);}}}
 harbour(r);
 // Broad layered bust with folds, high-contrast lapels and an offset neck.
 poly([[3,72],[5,57],[11,51],[22,47],[42,47],[53,51],[59,58],[61,72]],ink);
 poly([[6,72],[9,57],[23,49],[42,49],[55,57],[58,72]],p.body);
 poly([[8,60],[22,51],[28,59],[19,72],[8,72]],p.light);
 poly([[40,51],[53,57],[58,72],[46,72],[38,62]],p.roof);
 poly([[24,43],[40,43],[40,51],[33,57],[23,51]],shadow);
 r(27,45,9,7,skin);poly([[19,49],[24,48],[33,57],[26,62]],p.trim);
 poly([[42,48],[47,52],[37,65],[33,57]],p.trim);
 for(const [x,y,w] of [[11,63,6],[15,66,9],[42,65,8],[48,68,6]])r(x,y,w,1,p.light);
 r(31,64,2,8,ink);r(34,66,3,2,p.trim);
 // Head shape, distinct jaw width, warm planes, ears and sculpted nose.
 const broad=[1,4,5,8].includes(id),elder=id===2||id===6;
 poly([[14,16],[22,9],[42,9],[49,17],[50,33],[45,45],[39,49],[25,49],[18,44],[13,32]],ink);
 poly([[17,17],[23,12],[41,12],[46,18],[46,34],[42,43],[37,47],[26,47],[20,42],[17,34]],shadow);
 poly([[18,18],[24,13],[40,13],[44,18],[44,33],[40,40],[35,44],[25,43],[20,37],[18,30]],skin);
 poly([[21,18],[26,15],[36,15],[40,20],[37,25],[22,25]],lit);
 r(12,28,5,9,ink);r(13,29,4,6,shadow);r(47,28,5,9,ink);r(47,29,4,6,skin);
 r(15,31,2,3,skin);r(48,31,2,3,shadow);

 // Sculpted hair silhouettes and individual costume details.
 if(job===4){
   // Tern’s open watch cap, windblown white locks and sea-green coat.
   poly([[12,22],[14,12],[20,6],[29,3],[40,4],[49,10],[52,22],[48,26],[17,26]],ink);
   poly([[14,21],[16,12],[22,7],[29,5],[39,6],[47,11],[50,21]],p.roof);
   poly([[16,18],[19,11],[28,6],[35,7],[30,9],[24,12],[21,18]],p.body);
   for(let x=20;x<45;x+=5)r(x,11+Math.abs(30-x)%3,2,5,p.body);
   r(13,21,7,15,p.hair);r(44,21,7,15,p.hair);r(15,24,2,7,p.hairLight);
   r(10,16,44,8,ink);r(12,17,40,5,p.body);r(12,17,33,1,p.light);
   for(let x=14;x<51;x+=4)r(x,19,1,3,p.roof);
   r(39,15,9,9,ink);r(40,16,7,7,p.trim);r(41,17,5,5,p.roof);
   r(43,17,1,5,linen);r(42,18,3,1,linen);r(41,20,5,1,linen);
 }else if(id===1){poly([[12,21],[13,12],[19,9],[19,5],[28,7],[32,3],[38,7],[47,6],[51,16],[48,25],[42,20],[39,14],[30,19],[23,15],[18,25]],p.hair);poly([[18,12],[27,9],[31,6],[38,10],[31,12],[24,15]],p.hairLight);r(10,58,4,9,p.trim);r(49,58,4,9,p.trim);}
 else if(id===2){poly([[13,27],[12,14],[20,8],[26,5],[40,7],[49,15],[49,31],[43,27],[42,16],[32,13],[21,17],[19,29]],p.hair);r(23,9,15,3,p.hairLight);poly([[17,32],[23,40],[32,39],[41,38],[47,32],[45,47],[38,55],[33,61],[25,54],[19,45]],p.hair);poly([[24,43],[32,44],[39,42],[36,52],[33,56],[29,53]],p.hairLight);r(29,41,6,2,shadow);}
 else if(id===3){poly([[13,27],[12,15],[17,8],[22,10],[26,5],[34,10],[42,5],[48,11],[50,24],[45,22],[40,15],[34,20],[28,15],[23,21],[18,19]],p.hair);poly([[20,12],[25,9],[33,12],[42,9],[43,12],[35,16],[28,13]],p.hairLight);r(12,57,8,4,p.trim);r(14,58,4,2,p.body);}
 else if(id===4){poly([[11,25],[14,12],[23,7],[35,4],[45,7],[52,14],[49,29],[43,22],[43,15],[32,18],[22,16],[17,29]],p.hair);poly([[19,12],[32,7],[44,9],[47,13],[33,12],[25,16]],p.hairLight);r(44,26,3,15,p.hair);r(43,59,9,2,p.trim);}
 else if(id===5){poly([[10,18],[15,9],[19,9],[19,5],[43,5],[43,9],[49,9],[54,18],[52,22],[12,22]],p.hair);r(17,8,29,5,p.roof);r(13,17,38,3,p.trim);r(29,10,6,5,p.trim);poly([[23,37],[28,38],[32,37],[37,38],[42,37],[39,42],[32,40],[26,42]],p.hair);r(11,59,9,5,p.trim);}
 else if(id===6){poly([[5,21],[9,16],[17,11],[23,7],[31,3],[41,7],[48,12],[56,17],[60,22],[52,25],[13,25]],ink);poly([[9,20],[17,14],[31,5],[44,12],[55,20]],p.trim);for(let k=0;k<5;k++)r(22-k*3,12+k*2,20+k*3,1,p.roofLight);r(9,22,46,2,p.roof);poly([[15,32],[21,40],[31,39],[43,38],[49,32],[46,49],[39,58],[34,65],[27,59],[19,50]],p.hair);poly([[25,43],[32,45],[39,42],[37,54],[33,59],[29,53]],p.hairLight);r(29,40,7,2,shadow);}
 else if(id===7){poly([[12,26],[12,14],[19,9],[24,6],[33,8],[41,6],[49,13],[49,25],[43,20],[35,15],[27,19],[20,17],[18,27]],p.hair);r(13,16,36,4,p.trim);r(12,19,4,13,p.trim);r(17,22,2,5,p.hair);r(11,60,5,12,p.trim);r(47,63,6,4,p.trim);}
 else {poly([[12,27],[13,13],[20,8],[33,6],[43,2],[46,10],[52,12],[51,24],[45,29],[42,17],[31,16],[23,20],[18,27]],p.hair);poly([[20,12],[34,9],[42,5],[44,10],[33,14]],p.hairLight);r(44,31,2,8,p.hair);r(12,60,5,10,p.trim);}
 // Each occupation has its own recognizable headwear, also worn in town.
 if(job===0||job===5){
   const band=job===0?p.roof:p.trim;
   r(12,15,38,6,band);r(13,16,29,1,job===0?p.roofLight:linen);
   r(10,16,7,7,band);r(8,21,5,10,band);r(9,20,2,6,p.roofLight);r(14,36,3,5,p.trim);
 }else if(job===1){
   r(13,13,36,4,ink);
   for(const x of [18,34]){
     r(x,10,13,10,ink);r(x+1,9,11,12,ink);r(x+1,10,11,10,p.trim);
     r(x+3,11,7,8,ink);r(x+2,12,9,6,'#265674');r(x+3,12,4,2,'#b3e6dd');r(x+7,14,2,1,'#61b9b6');
   }
   poly([[16,32],[20,37],[29,39],[35,39],[44,36],[47,32],[46,44],[40,50],[31,52],[21,49],[17,44]],p.hair);
   r(26,39,13,5,shadow);
 }else if(job===2){
   poly([[11,17],[14,7],[25,3],[45,6],[51,11],[51,20],[43,14],[34,11],[19,13]],ink);
   poly([[13,15],[16,8],[25,5],[44,7],[49,12],[50,17],[43,12],[34,9],[19,11]],linen);
   r(10,12,6,6,p.trim);r(7,14,3,9,p.trim);
 }else if(job===3){
   poly([[9,14],[11,8],[23,3],[39,3],[52,7],[55,15]],ink);
   poly([[11,13],[13,9],[23,5],[39,5],[50,8],[53,13]],linen);
   r(11,13,42,6,p.roof);r(15,17,37,4,ink);r(16,17,33,1,p.trim);
   r(28,7,9,8,p.roof);r(29,8,7,6,p.trim);r(32,8,1,5,ink);r(30,11,5,1,ink);
 }else if(job===6||job===11){
   r(12,15,10,4,p.trim);r(15,12,4,10,p.trim);r(15,15,4,4,'#ee7857');r(15,15,2,2,linen);
 }
 const eyeY=elder?29:28;
 // Large, stepped irises with two-tone light and expressive brows.
 for(const x of [20,36]){
   if(elder&&job!==13){
     r(x-1,eyeY-5,10,2,p.hairLight);r(x,eyeY-6,6,2,p.hairLight);
   }else{
     r(x,eyeY-4,8,2,p.hair);r(x+(x<30?0:4),eyeY-(broad?5:4),4,1,p.hair);
   }
   if(job===null&&[1,4,8].includes(id)){
     r(x+(x===20?4:0),eyeY-3,5,2,p.hair);
   }
   r(x,eyeY+1,8,4,linen);r(x+1,eyeY,6,6,linen);r(x,eyeY,8,1,ink);
   r(x+2,eyeY,5,5,ink);r(x+3,eyeY+5,3,1,ink);r(x+3,eyeY+4,3,1,'#367181');
   r(x+2,eyeY+1,2,2,'#ffffeb');
   if(elder)r(x-1,eyeY+5,10,1,shadow);
   else r(x-1,eyeY+7,5,1,shadeCheek(p));
 }
 r(31,33,2,3,lit);r(30,36,5,1,shadow);r(32,37,2,1,shadow);
 if(job===4){
   poly([[13,33],[20,37],[28,40],[35,40],[44,37],[49,33],[48,44],[46,49],[41,55],[39,60],[33,58],[29,62],[25,57],[18,54],[15,45]],ink);
   poly([[15,35],[20,38],[30,41],[42,39],[48,35],[46,44],[42,50],[38,57],[33,55],[29,59],[25,54],[19,52],[17,45]],p.hair);
   poly([[18,40],[29,41],[43,40],[41,47],[37,52],[36,49],[31,56],[27,52],[23,47],[20,47]],p.hairLight);
   r(27,41,11,4,shadow);
   for(const x of [19,35]){
     r(x,39,10,3,p.hairLight);r(x+2,38,8,2,p.hairLight);
   }
   r(28,37,9,3,'#e48359');r(29,36,7,2,skin);r(29,36,3,1,lit);
 }else if(job===13){
   for(const x of [18,35]){
     r(x,27,12,1,p.roof);r(x,36,12,1,p.roof);r(x-1,28,1,8,p.roof);r(x+12,28,1,8,p.roof);
   }
   r(30,31,5,1,p.roof);
 }
 if(job===null&&id===4){
   r(41,28,1,9,p.shade);r(42,26,1,4,p.shade);r(40,37,1,2,p.shade);
 }
 if(job===null&&id===7){r(10,13,6,7,p.trim);r(8,19,4,15,p.trim);r(11,34,3,5,p.symbol);}
 if(job===null&&id===8){r(17,36,3,4,p.trim);r(18,40,1,3,p.symbol);}
 const smile=elder?43:40;
 if(expression){
   r(27,smile,11,3,dark);r(29,smile+3,7,1,dark);r(28,smile,8,1,linen);
 }else if(job===null&&[1,4,8].includes(id)){
   r(27,smile,10,1,dark);r(36,smile-1,3,1,dark);
 }else{
   r(27,smile,2,1,dark);r(29,smile+1,7,1,dark);r(36,smile,2,1,dark);
 }
}
const shadeCheek=p=>p.skin==='#c67a50'||p.skin==='#d08559'?'#aa4a3e':'#f0815f';
export function paintTownBust(r,job,expression=0){
 if(job===9||job===10){paintCivilianBust(r,job-9,expression);return;}
 const p=townColours[job]??townColours[0],id=[7,1,3,5,2,1,3,null,null,null,null,3,7,4][job]??3;
 paintDialogueBust(r,p,id,expression,job);
 if(job===0||job===11||job===12){
   const apron=job===12?p.roof:'#efc68c';
   for(const x of [11,47]){r(x,54,6,18,apron);r(x+1,55,2,15,p.trim);}
   r(17,63,30,9,apron);r(17,63,30,1,'#ffe9c1');r(21,67,12,5,p.body);
 }else if(job===1){
   for(const x of [10,46]){r(x,54,7,18,p.roof);r(x+2,58,3,3,p.trim);}
   r(18,64,28,8,p.roof);r(52,49,4,23,'#9c5541');r(46,47,14,7,'#283644');r(47,48,12,3,'#8ba6ae');r(47,48,10,1,'#dadbb7');
 }else if(job===2||job===6){
   for(const x of [11,46]){r(x,18,6,26,p.hair);r(x,34,4,7,p.hairLight);r(x,43,6,2,p.trim);r(x,45,6,5,p.hair);}
 }else if(job===3||job===4){
   for(const x of [9,46]){r(x,56,9,3,p.trim);r(x+1,56,7,1,'#fff0a1');r(x+3,64,3,3,p.trim);}
 }else if(job===5){
   for(const x of [9,48]){r(x,55,6,17,p.roof);r(x+2,58,3,3,p.trim);}
 }
 if(job===12){r(14,8,36,6,p.trim);r(10,14,44,4,p.roof);r(18,9,28,2,p.roofLight);}
}

function paintCivilianBust(r,type,expression){
 const {hair,hairLight,skin,shade,body,light,trim}=townColours[type+9];
 // The children have round cheeks and a shorter neck.
 harbour(r);
 for(let y=52;y<72;y++){let w=Math.min(27,12+(y-52));r(32-w,y,w*2,1,'#3c4749');if(w>2)r(34-w,y,w*2-4,1,body);}
 r(26,45,12,10,shade);r(28,45,8,9,skin);r(21,54,22,4,trim);r(22,58,20,2,light);
 for(let y=15;y<49;y++){let w=Math.floor(Math.sqrt(Math.max(0,19*19-(y-30)**2)));if(w){r(32-w,y,2*w,1,'#674a44');r(34-w,y,2*w-4,1,skin);}}
 r(13,28,6,9,shade);r(45,28,6,9,shade);r(15,30,3,5,skin);r(46,30,3,5,skin);
 r(14,14,36,10,hair);r(20,10,25,5,hair);r(24,7,15,4,hair);r(20,12,22,2,hairLight);r(14,22,7,6,hair);r(43,21,7,7,hair);
 if(type===0){r(21,9,7,4,hair);r(35,7,7,5,hair);r(23,20,9,4,hair);r(28,14,12,2,hairLight);}
 else{r(10,22,6,16,hair);r(48,22,6,16,hair);r(10,34,7,8,hair);r(47,34,7,8,hair);r(10,32,6,3,trim);r(48,32,6,3,trim);}
 r(20,28,8,5,'#f3e2c7');r(36,28,8,5,'#f3e2c7');for(const x of [20,36]){
  r(x,28,8,1,'#20283a');r(x+2,28,5,6,'#20283a');r(x+3,32,3,1,'#356887');r(x+2,29,2,2,linen);
 }
 r(21,25,6,1,hair);r(37,25,6,1,hair);r(30,34,4,3,shade);r(30,34,2,2,skin);
 r(18,35,5,2,'#db9981');r(41,35,5,2,'#db9981');
 if(expression){r(27,40,11,4,'#764a46');r(29,40,7,1,'#fff0ce');r(30,44,5,1,shade);}else{r(28,40,9,1,'#855348');r(30,41,5,1,'#c58d76');}
 if(type===1){r(11,19,12,4,trim);r(15,15,4,12,trim);r(15,19,4,4,'#f6864a');}
 else{r(35,6,7,4,hair);r(40,8,5,4,hair);r(17,17,7,2,hairLight);r(24,15,5,2,hairLight);}
 r(13,66,10,1,light);r(41,66,10,1,light);r(29,61,6,8,trim);
}
