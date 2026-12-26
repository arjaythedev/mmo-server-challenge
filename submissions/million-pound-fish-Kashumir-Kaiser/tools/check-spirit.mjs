import assert from 'node:assert/strict';
import {INGREDIENTS,RECIPES,ingredientFor,recipeOutput,recipeState,validSpirit,createSpiritUI} from '../web/spirit-ui.js';
import {speciesById} from '../web/fish-visuals.js';
import {canBuy} from '../web/supplies-ui.js';
const stock={stock:Array(12).fill(5),revision:10},supplies={stock:Array(10).fill(5),bait:0,revision:20};
const m={boat:true,blank:4,line:4,cash:100000,material:10000,regional_parts:[1000,1000,1000,1000],blueprints:15,boss_cleared:15,kit:[(1<<2)|(1<<5)|(1<<8)|(1<<11),[0,0,0,0],30,8],refine:[0xffffff,[99,99,99,99]]};
const relics=[15,99,30];
assert.equal(INGREDIENTS.length,12);assert.equal(RECIPES.length,12);assert(validSpirit(stock));assert(!validSpirit({...stock,stock:Array(12).fill(100)}));assert(!validSpirit({...stock,revision:-1}));
for(const r of RECIPES){
 const d=INGREDIENTS[r.ingredient-1],out=recipeOutput(r);
 assert.equal(ingredientFor(d.species),d);assert.equal(speciesById(d.species).region,r.region);
 assert.equal(ingredientFor(1),null);
 // Legendary components need to be unowned, but mythical ones require their
 // corresponding +3 masterwork, already present in this test fixture.
 const inv=r.id>=5&&r.id<=8?{...m,kit:[0,[0,0,0,0],30,8]}:m;
 assert(recipeState(r,inv,r.region,stock,supplies,relics).ready);
 assert(!recipeState(r,inv,0,stock,supplies,relics).ready);
 assert(!recipeState(r,inv,r.region,{...stock,stock:Array(12).fill(0)},supplies,relics).ready);
 assert(!recipeState(r,{...inv,boat:false},r.region,stock,supplies,relics).ready);
 assert(!recipeState(r,{...inv,cash:0},r.region,stock,supplies,relics).ready);
 if(r.kind==='bait'){assert.equal(out.spirit_region,r.region);assert(!canBuy(m,supplies,out,1));assert(!recipeState(r,inv,r.region,stock,{...supplies,stock:Array(10).fill(98)},relics).ready);}
 else {assert.equal(r.coins,Math.ceil(out.coins*3/4));assert.equal(r.materials,Math.ceil(out.materials*3/4));assert.equal(r.parts,Math.ceil(out.parts/2));assert(!recipeState(r,{...inv,boss_cleared:0},r.region,stock,supplies,relics).ready);}
 if(r.id>=9){assert(!recipeState(r,inv,r.region,stock,supplies,[0,0,30]).ready);assert(!recipeState(r,{...inv,refine:[0,[99,99,99,99]]},r.region,stock,supplies,relics).ready);}
}
const node=()=>({children:[],dataset:{},append(...v){this.children.push(...v)},replaceChildren(...v){this.children=v}});
globalThis.document={createElement:node};const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);};
let now=0;const actions=[],ui=createSpiritUI($,(op,args)=>actions.push({op,...args}),()=>now);
ui.reset();assert(ui.receive(stock));assert(!ui.receive({...stock,revision:9}));assert(ui.receiveSupplies(supplies));assert(ui.receiveRelics(relics));ui.render(m,1);
assert(ui.request(1));assert(!ui.request(1));assert.deepEqual(actions.at(-1),{op:'craft_spirit',recipe:1,revision:10,target_revision:20});
ui.notice('Spirit: Recipe completed.');assert.equal($('spirit-feedback').textContent,'Recipe completed.');
ui.receive({...stock,revision:11});ui.receiveSupplies({...supplies,revision:21});assert(ui.request(1));now=8001;ui.render(m,1);assert($('spirit-feedback').textContent.includes('No confirmation'));
ui.reset();assert(!ui.request(1));console.log('Twelve exact ingredient sources and recipes, craft-only bait, original equipment gates, dual revisions and UI timeout passed.');
