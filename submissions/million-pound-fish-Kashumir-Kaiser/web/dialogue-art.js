// Hand-authored 64x72 busts, with separate expressions. Rasterized once
// into the existing master atlas, never stretched world-character sprites.
export function paintDialogueBust(rect,p,id,expression=0){
 const r=(x,y,w,h,c)=>rect(x,y,w,h,c),ink='#26333b',dark='#5b403e',skin=p.skin,shadow=p.shade,lit='#f6cfaa';
 function poly(points,c){const min=Math.min(...points.map(q=>q[1])),max=Math.max(...points.map(q=>q[1]));for(let y=min;y<max;y++){const xs=[];for(let i=0,j=points.length-1;i<points.length;j=i++){const [a,b]=points[j],[d,e]=points[i];if((b>y+.5)!==(e>y+.5))xs.push(a+(y+.5-b)*(d-a)/(e-b));}xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2){const a=Math.ceil(xs[i]-.5),b=Math.ceil(xs[i+1]-.5);if(b>a)r(a,y,b-a,1,c);}}}
 r(0,0,64,72,'#263c43');r(2,2,60,68,'#3b5960');
 for(let y=4;y<70;y+=4)r(4,y,56,1,y<34?'#405e62':'#354e54');
 const halo=id===1||id===5?'#9c6b4d':id===2||id===6?'#72968c':id===3||id===7?'#689481':'#75768f';
 for(let y=6;y<58;y++){const w=Math.floor(Math.sqrt(Math.max(0,27*27-(y-32)**2)));r(32-w,y,2*w,1,halo);}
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
 poly([[30,27],[33,27],[34,35],[38,36],[35,39],[29,37]],shadow);r(30,29,2,5,lit);
 // Sculpted hair silhouettes and individual costume details.
 if(id===1){poly([[12,21],[13,12],[19,9],[19,5],[28,7],[32,3],[38,7],[47,6],[51,16],[48,25],[42,20],[39,14],[30,19],[23,15],[18,25]],p.hair);poly([[18,12],[27,9],[31,6],[38,10],[31,12],[24,15]],p.hairLight);r(10,58,4,9,p.trim);r(49,58,4,9,p.trim);}
 else if(id===2){poly([[13,27],[12,14],[20,8],[26,5],[40,7],[49,15],[49,31],[43,27],[42,16],[32,13],[21,17],[19,29]],p.hair);r(23,9,15,3,p.hairLight);poly([[17,32],[23,40],[32,39],[41,38],[47,32],[45,47],[38,55],[33,61],[25,54],[19,45]],p.hair);poly([[24,43],[32,44],[39,42],[36,52],[33,56],[29,53]],p.hairLight);r(29,41,6,2,shadow);}
 else if(id===3){poly([[13,27],[12,15],[17,8],[22,10],[26,5],[34,10],[42,5],[48,11],[50,24],[45,22],[40,15],[34,20],[28,15],[23,21],[18,19]],p.hair);poly([[20,12],[25,9],[33,12],[42,9],[43,12],[35,16],[28,13]],p.hairLight);r(12,57,8,4,p.trim);r(14,58,4,2,p.body);}
 else if(id===4){poly([[11,25],[14,12],[23,7],[35,4],[45,7],[52,14],[49,29],[43,22],[43,15],[32,18],[22,16],[17,29]],p.hair);poly([[19,12],[32,7],[44,9],[47,13],[33,12],[25,16]],p.hairLight);r(44,26,3,15,p.hair);r(43,59,9,2,p.trim);}
 else if(id===5){poly([[10,18],[15,9],[19,9],[19,5],[43,5],[43,9],[49,9],[54,18],[52,22],[12,22]],p.hair);r(17,8,29,5,p.roof);r(13,17,38,3,p.trim);r(29,10,6,5,p.trim);poly([[23,37],[28,38],[32,37],[37,38],[42,37],[39,42],[32,40],[26,42]],p.hair);r(11,59,9,5,p.trim);}
 else if(id===6){poly([[5,21],[9,16],[17,11],[23,7],[31,3],[41,7],[48,12],[56,17],[60,22],[52,25],[13,25]],ink);poly([[9,20],[17,14],[31,5],[44,12],[55,20]],p.trim);for(let k=0;k<5;k++)r(22-k*3,12+k*2,20+k*3,1,p.roofLight);r(9,22,46,2,p.roof);poly([[15,32],[21,40],[31,39],[43,38],[49,32],[46,49],[39,58],[34,65],[27,59],[19,50]],p.hair);poly([[25,43],[32,45],[39,42],[37,54],[33,59],[29,53]],p.hairLight);r(29,40,7,2,shadow);}
 else if(id===7){poly([[12,26],[12,14],[19,9],[24,6],[33,8],[41,6],[49,13],[49,25],[43,20],[35,15],[27,19],[20,17],[18,27]],p.hair);r(13,16,36,4,p.trim);r(12,19,4,13,p.trim);r(17,22,2,5,p.hair);r(11,60,5,12,p.trim);r(47,63,6,4,p.trim);}
 else {poly([[12,27],[13,13],[20,8],[33,6],[43,2],[46,10],[52,12],[51,24],[45,29],[42,17],[31,16],[23,20],[18,27]],p.hair);poly([[20,12],[34,9],[42,5],[44,10],[33,14]],p.hairLight);r(44,31,2,8,p.hair);r(12,60,5,10,p.trim);}
 // Eyes on their own detailed planes, brows and expression-dependent mouth.
 const eyeY=elder?29:28,browY=eyeY-4;
 r(20,browY,8,2,elder?p.hairLight:p.hair);r(36,browY,8,2,elder?p.hairLight:p.hair);
 if(broad&&!elder){r(26,browY+2,3,1,ink);r(35,browY+2,3,1,ink);}
 r(21,eyeY,7,3,'#e9dfcc');r(36,eyeY,7,3,'#e9dfcc');
 r(24,eyeY,3,4,ink);r(37,eyeY,3,4,ink);r(24,eyeY,1,1,'#fff4d7');r(37,eyeY,1,1,'#fff4d7');
 r(20,eyeY+4,4,1,shadow);r(40,eyeY+4,4,1,shadow);
 if(!elder&&id!==5){if(expression){poly([[26,40],[39,39],[37,44],[29,44]],dark);r(29,40,8,1,'#f4e0c3');}else{r(27,40,10,1,dark);r(30,42,5,1,shadow);}}
 else if(expression){r(28,41,9,2,dark);r(30,41,5,1,'#f4e0c3');}
 if(id===1||id===4)r(19,33,1,5,shadow);
}

const townPalettes=[
 ['#6e4f3f','#a17858','#e0b38c','#ac775c','#538f8d','#9ec7b5','#e8ca89','#a98762','#bf9e71'],
 ['#54443d','#806150','#d3a47d','#a56f58','#8d6048','#c0966d','#e6c58f','#795945','#b5a183'],
 ['#805341','#ab785b','#e6b58c','#b17a64','#a46f70','#dbb0a0','#efd6a8','#965e65','#bc9a88'],
 ['#5c5145','#8d8071','#d8ad83','#aa775f','#45677e','#87adb8','#e4c782','#344c61','#9bb7b3'],
 ['#deded0','#f6efda','#dcac84','#a97759','#64877d','#9fb6a0','#dfc894','#667b69','#a1b39c'],
 ['#3c3632','#695348','#bc8968','#93644d','#9a7550','#d4ae76','#e5cb98','#785839','#bfa16d'],
 ['#68556f','#9b7b96','#ebbc97','#b47d70','#786e9d','#b4a9ce','#edd6aa','#746785','#b6aec4']
].map(([hair,hairLight,skin,shade,body,light,trim,roof,roofLight])=>({hair,hairLight,skin,shade,body,light,trim,roof,roofLight}));
export function paintTownBust(rect,job,expression=0){
 if(job>=9){paintCivilianBust(rect,job-9,expression);return;}
 const id=[7,5,3,5,2,1,3][job]??3,p=townPalettes[job]??townPalettes[0];
 paintDialogueBust(rect,p,id,expression);
 const r=rect;
 // Occupational accessories on the portrait, not on a generic recolor.
 if(job===0){r(10,53,6,19,'#d5c399');r(48,53,6,19,'#d5c399');r(16,62,32,10,'#c6b38b');r(18,63,28,2,'#ead4aa');r(19,66,8,6,'#a5b6ab');}
 if(job===1){r(9,54,7,18,'#654a3b');r(47,54,7,18,'#654a3b');r(19,64,25,8,'#96734e');r(52,50,4,22,'#9c7956');r(46,49,13,5,'#77878a');r(47,49,11,1,'#b1bbb5');}
 if(job===2){r(12,11,3,27,p.hair);r(47,12,3,26,p.hair);r(10,36,6,10,p.hairLight);r(48,36,6,9,p.hairLight);r(11,60,6,4,'#ecd0a3');r(46,60,6,4,'#ecd0a3');}
 if(job===3){r(9,15,46,4,'#283d4e');r(16,8,32,7,'#344f65');r(18,8,28,2,'#7896a4');r(28,9,8,5,'#e0bf74');r(31,9,2,5,'#f2d590');r(11,56,7,3,'#e3c47e');r(46,56,7,3,'#e3c47e');r(13,60,3,3,'#e3c47e');r(49,60,3,3,'#e3c47e');}
 if(job===4){r(12,10,5,9,'#dad8c9');r(47,10,5,9,'#dad8c9');r(50,49,3,23,'#866746');r(46,48,10,4,'#b79b6c');}
 if(job===5){r(7,53,7,16,'#9d7957');r(49,53,7,16,'#9d7957');r(9,59,5,2,'#e3bd7e');r(49,59,5,2,'#e3bd7e');}
 if(job===6){r(12,15,4,10,p.hair);r(48,14,4,11,p.hair);r(15,20,3,3,'#e8ccad');r(45,19,3,3,'#e8ccad');r(12,61,7,5,'#b3b9b4');r(13,62,5,3,'#f2d3c1');}
}

function paintCivilianBust(r,type,expression){
 const child=type<2,elder=type===4;
 const palette=[
 ['#69452f','#c9955f','#e1b184','#b67b62','#4c8c9c','#9bccbc','#dfb98b','#477775','#acd1b6'],
 ['#62413a','#be8763','#eac09b','#bb856e','#ae647d','#e1a2a2','#edc29a','#87586c','#dfa6a2'],
 ['#5d443e','#976c4e','#d8a780','#a7715c','#638b65','#b4bf85','#e1c58f','#526b54','#9bb882'],
 ['#483c35','#795c44','#ba8869','#8b604b','#817360','#c3a678','#d7c391','#6e6356','#b7a37f'],
 ['#c4c3ac','#e7dfc7','#d3a883','#aa765f','#7c738e','#bfb6c6','#e4d0a8','#625f78','#a9acba']
 ][type]??[];
 const [hair,hairLight,skin,shade,body,light,trim,roof,roofLight]=palette;
 const p={hair,hairLight,skin,shade,body,light,trim,roof,roofLight};
 if(!child){paintDialogueBust(r,p,elder?2:type===2?3:7,expression);
   if(type===2){r(11,57,7,13,'#b8a578');r(46,57,7,13,'#b8a578');r(21,65,22,7,'#c6bc91');}
   if(type===3){r(14,8,36,6,'#88734e');r(10,14,44,4,'#625e4b');r(18,9,28,2,'#c4ad76');}
   if(elder){r(9,19,8,19,hair);r(47,19,8,19,hair);r(10,54,5,13,trim);}
   return;
 }
 // A genuinely youthful portrait, with round cheeks, short neck and
 // playful hair shapes, rather than an adult portrait in a smaller frame.
 r(0,0,64,72,'#304a50');r(2,2,60,68,'#547977');
 for(let y=7;y<65;y++){let w=Math.floor(Math.sqrt(Math.max(0,27*27-(y-34)**2)));if(w)r(32-w,y,2*w,1,'#86a89a');}
 for(let y=52;y<72;y++){let w=Math.min(27,12+(y-52));r(32-w,y,w*2,1,'#3c4749');if(w>2)r(34-w,y,w*2-4,1,body);}
 r(26,45,12,10,shade);r(28,45,8,9,skin);r(21,54,22,4,trim);r(22,58,20,2,light);
 for(let y=15;y<49;y++){let w=Math.floor(Math.sqrt(Math.max(0,19*19-(y-30)**2)));if(w){r(32-w,y,2*w,1,'#674a44');r(34-w,y,2*w-4,1,skin);}}
 r(13,28,6,9,shade);r(45,28,6,9,shade);r(15,30,3,5,skin);r(46,30,3,5,skin);
 r(14,14,36,10,hair);r(20,10,25,5,hair);r(24,7,15,4,hair);r(20,12,22,2,hairLight);r(14,22,7,6,hair);r(43,21,7,7,hair);
 if(type===0){r(21,9,7,4,hair);r(35,7,7,5,hair);r(23,20,9,4,hair);r(28,14,12,2,hairLight);}
 else{r(10,22,6,16,hair);r(48,22,6,16,hair);r(10,34,7,8,hair);r(47,34,7,8,hair);r(10,32,6,3,trim);r(48,32,6,3,trim);}
 r(20,28,8,5,'#f3e2c7');r(36,28,8,5,'#f3e2c7');r(23,28,4,5,'#394b50');r(37,28,4,5,'#394b50');r(23,28,1,2,'#fff0d7');r(37,28,1,2,'#fff0d7');
 r(21,25,6,1,hair);r(37,25,6,1,hair);r(30,34,4,3,shade);r(30,34,2,2,skin);
 r(18,35,5,2,'#db9981');r(41,35,5,2,'#db9981');
 if(expression){r(27,40,11,4,'#764a46');r(29,40,7,1,'#fff0ce');r(30,44,5,1,shade);}else{r(28,40,9,1,'#855348');r(30,41,5,1,'#c58d76');}
 r(13,66,10,1,light);r(41,66,10,1,light);r(29,61,6,8,trim);
}
