'use strict';
const cv=document.getElementById('game'),cx=cv.getContext('2d'),map=document.getElementById('map'),mc=map.getContext('2d');
const $=id=>document.getElementById(id);
let W=0,H=0,DPR=1;function resize(){DPR=devicePixelRatio||1;W=innerWidth;H=innerHeight;cv.width=W*DPR;cv.height=H*DPR;cx.setTransform(DPR,0,0,DPR,0,0)}addEventListener('resize',resize);resize();
const S={ws:null,rx:new Uint8Array(0),id:0,tick:0,x:5000,y:5000,seq:0,players:new Map(),names:new Map(),hot:{x:5000,y:5000,r:200},shards:0,score:0,ready:0,ups:[0,0,0,0],density:null,leaders:[],joined:false,lastDir:'',chatOpen:false,pulses:[]};
const OP={HELLO:1,MOVE:2,USE:3,PULSE:0xa1,BUY:0xa2,CHAT:0xa3,PLAYER:0xa1,LEADER:0xa4,WORLD:0xa5};
function u16(v){return[v&255,v>>>8&255]}function u32(v){v>>>=0;return[v&255,v>>>8&255,v>>>16&255,v>>>24&255]}function f32(v){const b=new Uint8Array(4);new DataView(b.buffer).setFloat32(0,v,true);return[...b]}
function pack(op,p=[]){return new Uint8Array([...u16(1+p.length),op,...p])}
function strb(s){const b=new TextEncoder().encode(s).slice(0,255);return[b.length,...b]}
function send(op,p){if(S.ws&&S.ws.readyState==1)S.ws.send(pack(op,p))}
function rdU16(b,p){return b[p]|b[p+1]<<8}function rdU32(b,p){return(b[p]|b[p+1]<<8|b[p+2]<<16|b[p+3]<<24)>>>0}function rdU64(b,p){return Number((BigInt(rdU32(p+4))<<32n)|BigInt(rdU32(p)))}function rdF32(b,p){return new DataView(b.buffer,b.byteOffset+p,4).getFloat32(0,true)}
function parse(b,op,p,end){try{
 if(op==0x81){S.id=rdU32(b,p);S.tick=rdU32(b,p+4);S.x=rdF32(b,p+8);S.y=rdF32(b,p+12);$('boot').style.display='none';S.joined=true}
 else if(op==0x82){let q=p+4,n=rdU16(b,q);q+=2;for(let i=0;i<n;i++){const id=rdU32(b,q),x=rdF32(b,q+4),y=rdF32(b,q+8),fl=b[q+12];q+=13;let o=S.players.get(id);if(!o){o={x,y};S.players.set(id,o)}o.tx=x;o.ty=y;o.fl=fl;o.seen=performance.now()}}
 else if(op==0x83){let q=p+4,n=rdU16(b,q);q+=2;for(let i=0;i<n;i++,q+=4)S.players.delete(rdU32(b,q))}
 else if(op==0x84){const id=rdU32(b,p);const n=b[p+4];S.names.set(id,new TextDecoder().decode(b.slice(p+5,p+5+n)))}
 else if(op==0x85){const outcome=rdU16(b,p+4);if(outcome>=3)toast(['','','','EPIC','LEGENDARY','MYTHIC'][outcome]||'RARE')}
 else if(op==0x86){S.hot={x:rdF32(b,p+4),y:rdF32(b,p+8),r:rdF32(b,p+12)}}
 else if(op==0x87){S.tick=rdU32(b,p);S.x=rdF32(b,p+8);S.y=rdF32(b,p+12)}
 else if(op==OP.PLAYER){S.shards=rdU64(b,p);S.score=rdU64(b,p+8);S.ready=rdU32(b,p+16);S.ups=[...b.slice(p+20,p+24)];const cause=b[p+24],amt=rdU64(b,p+25);if(cause==4)toast('-'+amt+' shards');if(cause==3&&amt)toast('+'+amt+' stolen')}
 else if(op==OP.LEADER){let q=p+4,n=b[q++];S.leaders=[];for(let i=0;i<n;i++){const id=rdU32(b,q);q+=4;const ln=b[q++];const nm=new TextDecoder().decode(b.slice(q,q+ln));q+=ln;const sc=rdU64(b,q);q+=8;S.leaders.push({id,nm,sc})}drawLeaders()}
 else if(op==OP.WORLD){S.density=b.slice(p+4,end)}
 else if(op==OP.CHAT){const id=rdU32(b,p),n=b[p+4],txt=new TextDecoder().decode(b.slice(p+5,p+5+n));addChat((S.names.get(id)||'runner')+': '+txt)}
 else if(op==0x88){toast('rejected')}
}catch(e){console.warn(e)}}
function pump(){while(S.rx.length>=2){const len=rdU16(S.rx,0);if(!len){S.rx=new Uint8Array(0);return}if(S.rx.length<2+len)return;const op=S.rx[2];parse(S.rx,op,3,2+len);S.rx=S.rx.slice(2+len)}}
function connect(name){const proto=location.protocol=='https:'?'wss':'ws';S.ws=new WebSocket(proto+'://'+location.host+'/ws');S.ws.binaryType='arraybuffer';S.ws.onopen=()=>send(OP.HELLO,strb(name));S.ws.onmessage=e=>{const n=new Uint8Array(e.data),a=new Uint8Array(S.rx.length+n.length);a.set(S.rx);a.set(n,S.rx.length);S.rx=a;pump()};S.ws.onclose=()=>{$('boot').style.display='block';toast('disconnected')}}
$('join').onclick=()=>connect($('name').value||localStorage.name||'runner');$('name').value=localStorage.name||'';$('name').oninput=()=>localStorage.name=$('name').value;$('name').onkeydown=e=>{if(e.key=='Enter')$('join').click()};
const keys={};addEventListener('keydown',e=>{if(S.chatOpen){if(e.key=='Enter'){send(OP.CHAT,strb($('chatbox').value));$('chatbox').value='';$('chatbox').style.display='none';S.chatOpen=false}if(e.key=='Escape'){$('chatbox').style.display='none';S.chatOpen=false}return}keys[e.key.toLowerCase()]=true;if(e.key=='Enter'){$('chatbox').style.display='block';$('chatbox').focus();S.chatOpen=true}if(e.key.toLowerCase()=='t'){S.seq++;send(OP.USE,u32(S.seq))}if(e.key==' ')send(OP.PULSE);if(['1','2','3','4'].includes(e.key))send(OP.BUY,[+e.key-1])});addEventListener('keyup',e=>keys[e.key.toLowerCase()]=false);cv.onclick=()=>send(OP.PULSE);
function moveInput(){let x=(keys.d?1:0)-(keys.a?1:0),y=(keys.s?1:0)-(keys.w?1:0);if(x&&y){x*=Math.SQRT1_2;y*=Math.SQRT1_2}const k=x+','+y;if(k!=S.lastDir){S.lastDir=k;S.seq++;send(OP.MOVE,[...u32(S.seq),...f32(x),...f32(y)])}}
function toast(t){const el=$('toast');el.textContent=t;el.style.opacity=1;clearTimeout(el.t);el.t=setTimeout(()=>el.style.opacity=0,900)}
function addChat(t){const d=document.createElement('div');d.className='msg';d.textContent=t;$('chat').append(d);while($('chat').children.length>5)$('chat').firstChild.remove();setTimeout(()=>d.remove(),9000)}
const UP=[['1 Capacitor','storm gain'], ['2 Pulse array','radius'], ['3 Shield','theft resist'], ['4 Magnet','harvest bonus']];function cost(i,l){return[70,90,110,130][i]*(l+1)*(l+1)}function drawHud(){$('shards').textContent=Math.floor(S.shards).toLocaleString();$('score').textContent=Math.floor(S.score).toLocaleString();const left=Math.max(0,S.ready-S.tick)/20;$('pulse').textContent=left?left.toFixed(1)+'s':'ready';$('upgrades').innerHTML=UP.map((u,i)=>`<div class="up"><b>${u[0]}</b> <span class="cost">${S.ups[i]>=5?'max':cost(i,S.ups[i])}</span><br>lv ${S.ups[i]} · ${u[1]}</div>`).join('')}
function drawLeaders(){$('leaders').innerHTML='<h3>Storm leaders</h3>'+S.leaders.map((x,i)=>`<div class="row ${x.id==S.id?'me':''}"><span>${i+1}. ${x.nm}</span><b>${x.sc.toLocaleString()}</b></div>`).join('')}
function draw(){requestAnimationFrame(draw);moveInput();if(S.joined)drawHud();cx.clearRect(0,0,W,H);const z=1.35,cx0=W/2-S.x*z,cy0=H/2-S.y*z;cx.save();cx.translate(cx0,cy0);cx.scale(z,z);
 // starfield grid
 cx.strokeStyle='rgba(91,190,230,.045)';cx.lineWidth=1;const gs=250,ox=(-S.x*z% (gs*z))/z,oy=(-S.y*z% (gs*z))/z;for(let x=ox*z;x<W/z+gs;x+=gs){cx.beginPath();cx.moveTo(x,-cy0/z);cx.lineTo(x,(H-cy0)/z);cx.stroke()}for(let y=oy*z;y<H/z+gs;y+=gs){cx.beginPath();cx.moveTo(-cx0/z,y);cx.lineTo((W-cx0)/z,y);cx.stroke()}
 // storm
 const h=S.hot,g=cx.createRadialGradient(h.x,h.y,10,h.x,h.y,h.r*1.5);g.addColorStop(0,'rgba(255,220,130,.55)');g.addColorStop(.45,'rgba(101,247,255,.16)');g.addColorStop(1,'rgba(101,247,255,0)');cx.fillStyle=g;cx.beginPath();cx.arc(h.x,h.y,h.r*1.5,0,7);cx.fill();cx.strokeStyle='rgba(255,210,95,.8)';cx.lineWidth=2;cx.setLineDash([8,9]);cx.beginPath();cx.arc(h.x,h.y,h.r,performance.now()/80,performance.now()/80+Math.PI*2);cx.stroke();cx.setLineDash([]);
 // players
 for(const [id,p] of S.players){p.x+=(p.tx-p.x)*.24;p.y+=(p.ty-p.y)*.24;const me=id==S.id,charge=p.fl&4,pulse=p.fl&1,shield=p.fl&2,rare=p.fl&16;cx.fillStyle=pulse?'#fff':rare?'#ffc85c':charge?'#65f7ff':'#7896c8';cx.shadowColor=cx.fillStyle;cx.shadowBlur=me||pulse?18:charge?10:0;cx.beginPath();cx.arc(p.x,p.y,me?7:5,0,7);cx.fill();cx.shadowBlur=0;if(shield){cx.strokeStyle='rgba(164,119,255,.75)';cx.beginPath();cx.arc(p.x,p.y,9,0,7);cx.stroke()}if(me){cx.strokeStyle='white';cx.lineWidth=1.5;cx.beginPath();cx.arc(p.x,p.y,11,0,7);cx.stroke()}const nm=S.names.get(id);if(nm&&me){cx.fillStyle='white';cx.font='10px sans-serif';cx.fillText(nm,p.x+9,p.y-9)}}
 // self authoritative position
 cx.fillStyle='#fff';cx.beginPath();cx.arc(S.x,S.y,4,0,7);cx.fill();cx.restore();
 // edge direction to storm
 const sx=(h.x-S.x)*z+W/2,sy=(h.y-S.y)*z+H/2;if(sx<0||sy<0||sx>W||sy>H){const a=Math.atan2(sy-H/2,sx-W/2),x=W/2+Math.cos(a)*(Math.min(W,H)/2-35),y=H/2+Math.sin(a)*(Math.min(W,H)/2-35);cx.fillStyle='#ffc85c';cx.beginPath();cx.moveTo(x+Math.cos(a)*14,y+Math.sin(a)*14);cx.lineTo(x+Math.cos(a+2.4)*9,y+Math.sin(a+2.4)*9);cx.lineTo(x+Math.cos(a-2.4)*9,y+Math.sin(a-2.4)*9);cx.fill()}
 drawMap();}
function drawMap(){mc.clearRect(0,0,160,160);mc.fillStyle='rgba(3,10,18,.8)';mc.fillRect(0,0,160,160);if(S.density){for(let y=0;y<32;y++)for(let x=0;x<32;x++){const v=S.density[y*32+x];if(v){mc.fillStyle=`rgba(101,247,255,${Math.min(1,v/18)})`;mc.fillRect(x*5,y*5,4,4)}}}mc.strokeStyle='rgba(255,200,92,.9)';mc.beginPath();mc.arc(S.hot.x/10000*160,S.hot.y/10000*160,S.hot.r/10000*160,0,7);mc.stroke();mc.fillStyle='#fff';mc.beginPath();mc.arc(S.x/10000*160,S.y/10000*160,2.5,0,7);mc.fill()}
draw();
