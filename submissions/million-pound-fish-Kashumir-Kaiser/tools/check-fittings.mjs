import assert from 'node:assert/strict';
import {FITTINGS,fittingById,fittingState} from '../web/equipment-ui.js';
import {speciesById} from '../web/fish-visuals.js';
assert.equal(FITTINGS.length,4);
for(const d of FITTINGS){
 const bit=1<<(d.id-1),m={boat:true,cash:d.coins,material:d.materials,regional_parts:[5,5,5,5],blank:d.min_blank,line:d.min_line,blueprints:bit,fittings:0,fitting:0};
 assert.equal(fittingById(d.id),d);assert.equal(speciesById(d.blueprint_species).region,d.region);assert.equal(speciesById(d.blueprint_species).rarity,'Rare');
 assert(fittingState(m,d,d.region).canForge);assert(!fittingState(m,d,0).canForge);assert(!fittingState({...m,boat:false},d,d.region).canForge);
 assert(!fittingState({...m,cash:d.coins-1},d,d.region).canForge);assert(!fittingState({...m,blueprints:0},d,d.region).canForge);
 assert(!fittingState({...m,regional_parts:[0,0,0,0]},d,d.region).canForge);
 assert(fittingState({...m,fittings:bit},d,0).canEquip);assert(!fittingState({...m,fittings:bit,fitting:d.id},d,d.region).canEquip);
 assert(!fittingState({...m,fittings:bit},d,d.region).canForge);
}
console.log('Four fitting recipes, rare blueprint sources, regional costs, ownership and one-slot UI gates passed.');
