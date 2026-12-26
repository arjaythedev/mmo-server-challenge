// Keep a player's selection across live refreshes and fall back if a
// previously visible school disappears after an account change.
export function sectionTabs(nav,list,names){
  const sections=Array.from(list.children);
  function select(index){
    nav.dataset.selected=String(index);
    sections.forEach((section,i)=>{
      section.hidden=i!==index;
      nav.children[i].setAttribute("aria-pressed",String(i===index));
    });
  }
  nav.replaceChildren(...names.map((name,i)=>{
    const b=document.createElement("button");
    b.type="button";b.textContent=name;b.onclick=()=>select(i);
    return b;
  }));
  select(sections[Number(nav.dataset.selected)]?Number(nav.dataset.selected):0);
}
