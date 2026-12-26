import {sectionTabs} from "./section-tabs.js";
import {SLOTS} from "./tackle-ui.js";

const byId=id=>document.getElementById(id);
const panel=byId('panel'),shop=byId('shop'),tabs=byId('market-tabs'),pages=byId('market-pages');
sectionTabs(tabs,pages,Array.from(pages.children,page=>page.getAttribute('aria-label')));
sectionTabs(byId('market-supply-tabs'),byId('market-stock'),['Bait & recovery','Spirit crafting']);

// Keep the same catch, page and inventory revision for selling and deliveries.
tabs.addEventListener('click',event=>{
  if(!event.target.closest('button'))return;
  byId('market-picker').hidden=Number(tabs.dataset.selected)>1;
  panel.scrollTop=0;
});

// Inventory updates replace the slot sections. Retain the selected slot on
// refresh, without touching the transaction handlers in the new sections.
function slotTabs(nav,list,names){
  function refresh(){
    if(list.children.length!==names.length)return;
    const focused=nav.contains(document.activeElement);
    sectionTabs(nav,list,names);
    if(focused)nav.children[nav.dataset.selected].focus({preventScroll:true});
  }
  new MutationObserver(refresh).observe(list,{childList:true});
  refresh();
}
slotTabs(byId('market-tackle-tabs'),byId('tackle-list'),SLOTS);
slotTabs(byId('market-skiff-tabs'),byId('skiff-list'),['Utility module','Hull paint']);

// The shared panel header can wrap on a phone. Match its rendered height
// so the service switcher stays reachable when browsing long catalogs.
new ResizeObserver(([entry])=>{
  if(!shop.hidden)shop.style.setProperty('--market-heading',entry.target.offsetHeight+'px');
}).observe(panel.querySelector('header'));
