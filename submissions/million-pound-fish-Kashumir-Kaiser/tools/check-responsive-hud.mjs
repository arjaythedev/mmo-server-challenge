import assert from 'node:assert/strict';
import {positionCheck,frameSea} from '../web/hud.js';
import {sectionTabs} from '../web/section-tabs.js';

const rect=(offsetLeft,offsetTop,offsetWidth,offsetHeight)=>({offsetLeft,offsetTop,offsetWidth,offsetHeight});
function check(w,h,meters,wheel,bw,bh){
  const canvas={
    style:{left:'',top:''},parentElement:{clientWidth:w,clientHeight:h},
    getBoundingClientRect(){return {width:w-parseInt(this.style.left||0),height:h-parseInt(this.style.top||0)};}
  };
  const elements={'#fight-hud':{...meters,classList:{contains:()=>true}},'#skill-wheel':wheel,'#sea':canvas};
  const scene={clientWidth:w,clientHeight:h,querySelector:id=>elements[id]};
  const card={...rect(0,0,bw,bh),style:{}};
  for(let i=0;i<=10;i++)for(let j=0;j<=10;j++){
    positionCheck(card,scene,[i/10,j/10]);
    const x=parseInt(card.style.left),y=parseInt(card.style.top);
    assert(x>=6&&y>=6&&x+bw<=w-6&&y+bh<=h-6);
    for(const r of [meters,wheel]){
      assert(x+bw<=r.offsetLeft||x>=r.offsetLeft+r.offsetWidth||y+bh<=r.offsetTop||y>=r.offsetTop+r.offsetHeight);
    }
    const cx=(w+parseInt(canvas.style.left||0))/2,cy=(h+parseInt(canvas.style.top||0))/2;
    assert(cx<x||cx>x+bw||cy<y||cy>y+bh,'Keep the angler visible');
    if(w===1280&&x>=w/2){
      assert(cx+208*h/295<=x,'Keep the tail clear of knotwork during Primordial Frenzy');
    }
    frameSea(canvas);
    assert.equal(canvas.style.left,'');
    assert.equal(canvas.style.top,'');
  }
}
check(1280,720,rect(14,14,365,410),rect(1092,508,172,196),286,409);
check(844,390,rect(8,8,287,351),rect(591,326,245,57),245,275);
check(390,844,rect(9,9,372,304),rect(8,770,374,67),374,257);
check(320,568,rect(9,9,302,175),rect(8,494,304,67),304,229);

globalThis.document={createElement:()=>({setAttribute(k,v){this[k]=v;}})};
const nav={dataset:{},replaceChildren(...nodes){this.children=nodes;}};
const list={children:[{},{},{}]};
sectionTabs(nav,list,['One','Two','Three']);
nav.children[1].onclick();
assert.deepEqual(list.children.map(e=>e.hidden),[true,false,true]);
sectionTabs(nav,list,['One','Two','Three']);
assert.equal(nav.children[1]['aria-pressed'],'true');
list.children=[{}];
sectionTabs(nav,list,['One']);
assert.equal(list.children[0].hidden,false);
console.log('Checked 484 fishing panel placements, camera reset and menu selection after refresh.');
