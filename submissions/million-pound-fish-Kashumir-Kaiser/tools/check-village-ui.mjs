import assert from 'node:assert/strict';
import {harborChart,starterChartGround,starterChartServices,STARTER_CHART_COLORS} from '../web/chart.js';
import {STARTER_TOWN,cellCenter} from '../web/world-layout.js';
import {fieldPack} from '../web/pack.js';
const noop=()=>{};
let active=null,atlas=null;
function canvas(w=0,h=0){
  const calls=[],g={fillStyle:'',strokeStyle:'',fillRect(...a){assert(a.every(Number.isFinite));calls.push([this.fillStyle,...a]);},
    drawImage(...a){assert(a.slice(1).every(Number.isFinite));},clearRect:noop,beginPath:noop,moveTo:noop,lineTo:noop,quadraticCurveTo:noop,stroke:noop};
  return {width:w,height:h,calls,getContext:()=>g,setAttribute:noop,addEventListener:noop,setPointerCapture:noop,getBoundingClientRect:()=>({width:400})};
}
const els=new Map();
function el(tag='div'){
  return {tagName:tag.toUpperCase(),children:[],dataset:{},attrs:{},textContent:'',classList:{add:noop},
    setAttribute(k,v){this.attrs[k]=String(v)},append(...v){this.children.push(...v);},replaceChildren(...v){this.children=v;},
    focus(){active=this;this.onfocus?.();}};
}
const find=id=>{if(!els.has(id))els.set(id,el());return els.get(id);};
const slots=()=>[...find('equipment').children,...find('items').children];
find('inventory').querySelectorAll=()=>slots();
find('inventory').querySelector=s=>slots().find(b=>String(b.dataset.slot)===s.match(/"([^"]+)"/)?.[1]);
globalThis.document={createElement(tag){if(tag==='canvas'){const c=canvas();if(!atlas)atlas=c;return c;}return el(tag);},
  get activeElement(){return active;},getElementById:find};
globalThis.window={addEventListener:noop};
const saved=new Map(),storage={getItem:k=>saved.get(k)||null,setItem:(k,v)=>saved.set(k,v)};
const mini=canvas(90,90),big=canvas(400,300),chart=harborChart(mini,big,storage);
let reads=0;const mask=(x,y)=>{assert(x>=0&&x<400&&y>=0&&y<400);reads++;return 1;};
chart.reset('angler-a',mask);assert.equal(reads,0);
chart.discover(5000,5000,mask);assert.equal(reads,13);
chart.discover(5000,5000,mask);assert.equal(reads,13);
const known={x:5025,y:5000,flags:0},unknown={x:5150,y:5000,flags:0};
mini.calls.length=0;chart.render(5000,5000,new Map([[1,known],[2,unknown]]),unknown,true,0);
assert.equal(mini.calls.filter(c=>c[0]==='#91dfd2').length,1,'Only explored peer cells appear');
assert.equal(mini.calls.filter(c=>c[0]==='#f1c67e').length,0,'Unknown goal stays hidden');
chart.render(5000,5000,new Map(),known,true,0);assert(mini.calls.some(c=>c[0]==='#f1c67e'));
chart.zoom(.8);chart.pan(10,-10);chart.recenter(5000,5000);chart.render(5000,5000,new Map(),known,true,0);
assert(find('chart-scale').textContent.includes('units across'));
chart.save();assert(saved.has('mpf-chart-v6-angler-a'));
chart.reset('angler-b',mask);mini.calls.length=0;chart.render(5000,5000,new Map([[1,known]]),known,false,0);
assert.equal(mini.calls.filter(c=>c[0]==='#91dfd2').length,0,'Different token has no explored cells');
const before=reads;chart.reset('angler-a',mask);assert.equal(reads-before,13,'Saved exploration reloads exactly');
// The new village markers do not reveal locations through fog.
const headMarker=starterChartServices.find(s=>s.kind==='head');
chart.reset('marker-test',mask);mini.calls.length=0;
chart.render(headMarker.x,headMarker.y,new Map(),null,false);
assert(!mini.calls.some(c=>c[0]===STARTER_CHART_COLORS.head));
chart.discover(headMarker.x,headMarker.y,mask);mini.calls.length=0;
chart.render(headMarker.x,headMarker.y,new Map(),null,true);
assert(mini.calls.some(c=>c[0]===STARTER_CHART_COLORS.head));
for(const [x,y] of STARTER_TOWN.forest)assert.equal(starterChartGround(x,y),STARTER_CHART_COLORS.forest);
for(const [x,y,k] of STARTER_TOWN.props)if(k==='home'||k==='cottage')assert.equal(starterChartGround(x,y),STARTER_CHART_COLORS.building);
assert.equal(starterChartServices.filter(s=>s.kind==='head').length,3);
assert.equal(starterChartServices.filter(s=>s.kind==='ferry').length,3);
assert.equal(starterChartServices.filter(s=>s.kind==='boarding').length,4);
let portraits=0;const pack=fieldPack(find,{fishPortrait(){portraits++;}});
pack.reset();assert.equal(find('equipment').children.length,3);assert.equal(find('items').children.length,8);
pack.update({blank:2,line:1,material:3});assert.equal(find('equipment').children[2].children[1].textContent,3);
pack.bag({page:0,items:[[350,70],[1000000,50000]]});assert(portraits>=2);
slots()[0].focus();assert(pack.navigate('s'));assert.equal(active.dataset.slot,3);assert.equal(find('item-name').textContent,'350 lb catch');
assert(pack.navigate('d'));assert.equal(active.dataset.slot,4);assert.equal(find('item-name').textContent,'1,000,000 lb catch');
pack.bag({page:1,items:[[820,100]]});assert.equal(active.dataset.slot,3);assert.equal(find('item-name').textContent,'820 lb catch');
assert.equal(slots().length,11);pack.reset();assert.equal(find('item-name').textContent,'Fishing rod');
console.log('Village integration checks passed: fog isolation, token persistence, chart controls, pack slots and keyboard navigation.');

// Landscape and portrait should only survey what the player can actually see.
chart.reset('landscape',mask);
const visible=new Set();
const observe=(x,y)=>{visible.add(x+','+y);return mask(x,y);};
chart.discover(5012,5012,observe,408,230);
assert(visible.has('207,200')&&!visible.has('208,200'));
assert(visible.has('200,204')&&!visible.has('200,205'));
const size=visible.size;
chart.pan(55,22);chart.zoom(.8);chart.render(5012,5012,new Map(),null,true);
assert.equal(visible.size,size);
chart.discover(5012,5012,observe,230,408);
assert(visible.has('200,207')&&!visible.has('200,208'));
chart.save();
