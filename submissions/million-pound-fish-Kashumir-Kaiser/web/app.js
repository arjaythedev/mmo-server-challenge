import {progressionReady} from './progression-gate.js';
import { createWorldArt, CAST_MS } from "./art.js";
import {createFrameDecoder,createTerrainMask} from "./wire.js";
import { depthFishingName,depthFishingHint,depthZone,practiceReefAt } from './depth-ecology.js';
import { serverClock,conditionHint,conditionView } from './conditions-ui.js';
import { ROAMERS,roamerBySpecies,roamerViews,roamerView,roamerNear,roamerGate,roamerTrackLabel,paintRoamerSighting } from './roamer-ui.js';
import {FIELD_GROUNDS,migrationView,migrationLabel,fieldHint,fieldMarkers,paintField} from './field-ui.js';
import { landingDuration } from "./boss-art.js";
import {createFerryNavigator,ferryDistance} from './ferry-route.js';
import {DEV_LOCATIONS,canDevJump,canDevPreset} from './dev-ui.js';
import {BOSSES,bossById,bossNear,bossPosition,bossAvailability,bossPermitted,bossCleared,ascendedAvailability} from './boss-catalog.js';
import { islandIdentity } from "./coastal-art.js";
import { villagePlace } from "./village-ground.js";
import { hatStyles, visualIndex, equipmentLook, paintGear, recordLayer, createFootprints } from "./character-art.js";
import { paintIcons, positionCheck, sizeScene } from "./hud.js";
import { harborChart } from "./chart.js";
import {createStarterGuide} from "./starter-guide.js";
import { fieldPack } from "./pack.js";
import {canUpgrade} from './balance.js';
import {createProgressionUI} from './progression-ui.js';
import { checkPosition, checkLimit, CHECK_NAMES } from "./check.js";
import { createAdvancedChecks } from "./advanced-checks.js";
import { createFishingUI,encounterPresentation } from "./fishing-ui.js";
import {createCombatUI,TACTICS} from "./combat-ui.js";
import { createHarborUI, createMarketUI, bearingInfo, nearbyInfo } from "./harbor-ui.js";
import {createVillageUI} from "./village-services-ui.js";
import {createStarterUI,STARTER_ECONOMIES} from "./starter-economy-ui.js";
import {createAssociationUI} from "./association-ui.js";
import {createPartyUI} from "./party-ui.js";
import {createGuildUI} from "./guild-ui.js";
import {createChatUI} from "./chat-ui.js";
import {createDuelUI,duelPresentation} from "./duel-ui.js";
import {createEncounterUI,castCommand,fightMode,MODES} from "./encounter-ui.js";
import {createFestivalUI} from "./festival-ui.js";
import {createTournamentUI} from "./tournament-ui.js";
import {createRankingUI} from "./ranking-ui.js";
import {createCrewUI} from "./crew-ui.js";
import {createContractUI} from "./contract-ui.js";
import {createTradeUI} from "./trade-ui.js";
import {createSafetyUI,validHelper} from "./safety-ui.js";
import {createTavernUI,innNear} from "./tavern-ui.js";
import {createSpecialistUI,specialistNear} from "./specialist-ui.js";
import { castAvailability, castNotice, createCastRequest } from "./cast-state.js";
import { atVillageHead, createQuestUI } from "./quest-ui.js";
import { createSkillUI } from "./skill-ui.js";
import {SKILL_KEYS} from "./skill-catalog.js";
import { ISLAND_NAME, starterAt, nearestDistrict, districtAt, nearestHarbor, fishingPier, isSlipCell, FERRY_FARE, ABYSS_NAME, ABYSS_CENTER, abyssCell, beachBand, ridgeHeight, STARTER_HEAD, STARTER_CAPTAIN, STARTER_FISHING, STARTER_BOARDING, STARTER_TOWN, starterMarketAt, starterVillageAt, starterCaptainAt, nearestStarterService, shoreFishingAt, coastalFishingAt, aimShorePose } from "./world-layout.js";
import { actorBounds, arrangePlayers, createOcclusion, drawLocalMarker, drawPlayerLabel, drawCrowdCounts } from "./visibility.js";
import {CENTRAL_ISLANDS,centralAt,centralPort,centralBoarding,centralShop,centralShopAt,centralPier,centralPortAt,centralWaterRegion,centralShoalAt,ferryDestinations,boardingLayer,walkLayer} from "./central-islands.js";
import {MASTERS,GUESTS,NPCS,masterNear,masterForIsland,masterPosition} from './masters.js';
import {fishName,speciesById} from './fish-visuals.js';
import {tideView} from './ecology-ui.js';
import {createSpeciesUI} from './species-ui.js';
import {createRecordsUI} from './records-ui.js';
import {createVoyageUI} from './voyage-ui.js';
import {createCareerUI} from './career-ui.js';
import {createPrestigeUI} from './prestige-ui.js';
import {createMasteryCollectionsUI} from './mastery-collections-ui.js';
import {createEquipmentUI,fittingById} from './equipment-ui.js';
import {createTackleUI} from './tackle-ui.js';
import {createSkiffUI} from './skiff-ui.js';
import {createSuppliesUI} from './supplies-ui.js';
import {createSpiritUI} from './spirit-ui.js';
import {createLegendaryUI} from './legendary-ui.js';
import {questsForMaster,questById,schoolProgress,schoolStatus,schoolMarker,schoolAction,schoolFocus,schoolRequirements,schoolReward,schoolGuide,QUEST_CATEGORIES,categoryName,questStory,schoolSummary,questGiver,visibleQuests,guestSummary,earnedTitle,supplyAvailability,validTideContractRows,mergeQuestSnapshots} from './master-quest-ui.js';
const $ = (id) => document.getElementById(id),
  ctx = $("sea").getContext("2d");
const enc = new TextEncoder(),
  dec = new TextDecoder();
let sock,
  me = 0,
  tick = 0,
  seq = 0,
  x = 9437.5,
  y = 7637.5,
  layer = 0,
  hx = 5000,
  hy = 5000,
  fight = null,
  log = [],
  sent = false,
  lastMove = "",
  invite = null;
const peers = new Map(),
  keys = new Set();
const [mapText,village]=await Promise.all([
  fetch("terrain.txt").then(r=>r.text()),fetch("village.json").then(r=>r.json())
]);
const terrain = mapText
  .trim()
  .split(/\r?\n/)
  .slice(2);
const mask = createTerrainMask(terrain);
let inventory=null, tideContractRows=null, panel=null, bagPage=0, checkSpot=[0.5,0.5], mapAt=-Infinity, ledgerTab="creel";
let devMode=false,devPending=null,devSpeed=1;
const skillUI=createSkillUI($,(op,args)=>act(op,args));skillUI.reset();
const advancedChecks=createAdvancedChecks($,()=>fight,()=>elapsed(),()=>log,()=>sent,submitCheck);advancedChecks.reset();
const chart=harborChart($("minimap"),$("big-map"),localStorage),starterGuide=createStarterGuide(mask);
paintIcons($);
$("map-toggle").onclick=()=>{if(me&&!fight)showPanel(panel==="chart"?null:"chart");};
$("zoom-in").onclick=()=>chart.zoom(.8);
$("zoom-out").onclick=()=>chart.zoom(1.25);
$("map-center").onclick=()=>chart.recenter(x,y);
function selectLedger(tab){ledgerTab=tab;for(const name of ["creel","journal","appearance","quests","species","voyages","career"])$("ledger-"+name).hidden=name!==tab;for(const button of $("inventory").querySelectorAll("[data-ledger]"))button.setAttribute("aria-pressed",String(button.dataset.ledger===tab));if(tab==="quests")renderSchoolLedger();if(tab==="species"){speciesUI.render(inventory);speciesUI.updateTides(tick);recordsUI.open();}else recordsUI.close();if(tab==='voyages')voyageUI.open(tick);else voyageUI.close();if(tab==='career'){careerUI.open();prestigeUI.open();}else{careerUI.close();prestigeUI.close();}}
for(const button of $("inventory").querySelectorAll("[data-ledger]"))button.onclick=()=>selectLedger(button.dataset.ledger);
function resize(){
  sizeScene($("sea"));
  if(fight)positionCheck($("check"),$("scene"),checkSpot);
}
window.addEventListener("resize",resize);
const checkResize=new ResizeObserver(()=>{
  if(fight)positionCheck($("check"),$("scene"),checkSpot);
});
checkResize.observe($("check"));checkResize.observe($("fight-hud"));checkResize.observe($("skill-wheel"));
resize();
const harbor=()=>nearestHarbor(x,y);
const district=()=>nearestDistrict(x,y);
function atShop(){
  return centralShopAt(x,y,layer)||starterMarketAt(x,y,layer);
}
function ferryOrigin(){
  const central=centralPortAt(x,y,layer);if(central)return central.id;
  return starterCaptainAt(x,y,layer)?0:null;
}
function atCaptain(){return ferryOrigin()!==null;}
let ferryPending=null,ferryRide=null,ferryFinish=null,lastFerryOrigin=null,activeMaster=null,activeQuestId=null,masterPending=null,questRefreshAt=-Infinity,schoolLedgerStamp="",supplyPending=null;
function showPanel(id){
  if(id==="dev-panel"&&!devMode)return;
  if(panel==='shop'&&id!=='shop'){associationUI.close();villageUI.close();festivalUI.close();tournamentUI.close();starterUI.close();marketUI.close();}
  if(panel==='inventory'&&id!=='inventory'){recordsUI.close();voyageUI.close();careerUI.close();prestigeUI.close();}
  if(panel==='inn-chat'&&id!=='inn-chat')tavernUI.close();
  if(panel==='specialist-chat'&&id!=='specialist-chat')specialistUI.close();
  if(panel==='master-chat'&&id!=='master-chat')legendaryUI.close();
  if(panel==='skills'&&id!=='skills')masteryCollectionsUI.close();
  if(panel==='social'&&id!=='social'){partyUI.close();guildUI.close();encounterUI.close();chatUI.close();duelUI.close();rankingUI.close();contractUI.close();tradeUI.close();safetyUI.close();}
  panel=id;
  $("panel").hidden=!id;
  for(const name of ["inventory","shop","social","chart","head-chat","skills","ferry","master-chat","dev-panel","inn-chat","specialist-chat"])$(name).hidden=name!==id;
  if(!id){document.activeElement?.blur();return;}
  closeTalk();keys.clear();move();
  $("panel").dataset.panel=id;
  if(id==="skills"){$("skill-timer-note").hidden=!fight;skillUI.renderTree();crewUI.guide();masteryCollectionsUI.open(inventory,progressionUI.record(),Boolean(me)&&progressionReady(inventory)&&!fight); }
  if(id==="ferry")renderFerry();
  if(id==="social"){partyUI.open(tick);guildUI.open(tick);encounterUI.open(fight);chatUI.open();duelUI.open(tick);rankingUI.open(tick);contractUI.open();tradeUI.open(tick);safetyUI.open();}
  if(id==="shop"){const region=layer===3?centralAt(x,y)?.id??0:0,local=starterVillageAt(x,y,layer);equipmentUI.render(inventory,region);tackleUI.render(inventory,region);spiritUI.render(inventory,region);villageUI.open(region,inventory,tick,local);associationUI.open(region,inventory,tick);festivalUI.open(region,inventory,tick);tournamentUI.open(region,tick);starterUI.open(local,inventory,tick);marketUI.open();}
  if(id==="master-chat"){renderMaster();legendaryUI.open(activeMaster?.id);}
  if(id==="inn-chat"){const inn=innNear(x,y,layer);if(!inn){showPanel(null);return;}art.npcPortrait($("inn-portrait"),2,0);tavernUI.open(inn,inventory,tick);}
  if(id==="specialist-chat"){const d=specialistNear(x,y,layer);if(!d){showPanel(null);return;}art.npcPortrait($("specialist-portrait"),d.job,0);specialistUI.open(d,inventory,tick);}
  if(id==="dev-panel")renderDev();
  $("panel-title").textContent={inventory:"Angler’s ledger",shop:"Market & workshop",social:"Chat, parties & nearby anglers",chart:"Harbor chart","head-chat":"Village head",skills:"Skill tree",ferry:"Inter-island ferry","inn-chat":"Inn & travelers’ board","specialist-chat":"Specialist workshop","master-chat":activeMaster?.name??"Fishing master","dev-panel":"Local testing tools"}[id];
  if(id==="inventory"){selectLedger("creel");act("bag",{page:0});const slot=$("inventory").querySelector('[data-slot="0"]');if(slot){slot.focus({preventScroll:true});return;}}
  if(id==="chart"){chart.recenter(x,y);mapAt=-Infinity;}
  if(id==="head-chat"){headMenu();($("quest-choice").disabled?$("help-choice"):$("quest-choice")).focus({preventScroll:true});return;}
  $("close").focus({preventScroll:true});
}
function headMenu(){
  const local=STARTER_ECONOMIES[starterVillageAt(x,y,layer,'head')];
  $("head-identity").textContent=(local?.head??'Village head')+' · Village head';
  $("head-local-guide").textContent=local?local.name+' · '+local.guide:'Your skiff is ready. Visit the village head for the first-catch tutorial.';
  questUI.open();
}
$("quest-choice").onclick=()=>questUI.click();
$("help-choice").onclick=()=>{
  $("head-speech").textContent="Walk with WASD or arrows. E talks or reads a sign. Space casts or strikes. Use 1–9 to recall memory patterns, drag matching knotwork dots and tap rhythm circles as their rings close. I opens your pack, M for your chart, K for the skill tree. During fishing, Q/R/F/T prepare equipped techniques before submitting a check. Esc closes a panel or leaves the line. On touch, use the on-screen controls.";
};
$("bye-choice").onclick=()=>showPanel(null);
$("pack").onclick=()=>showPanel(panel==="inventory"?null:"inventory");
$("crew").onclick=()=>showPanel(panel==="social"?null:"social");
$("skill-tree").onclick=()=>{if(me)showPanel(panel==="skills"?null:"skills");};
$("close").onclick=()=>showPanel(null);
const devDest=$("dev-destination");
for(const loc of DEV_LOCATIONS){const option=document.createElement("option");option.value=String(loc.id);option.textContent=loc.label;devDest.append(option);}
function renderDev(){
  const available=devMode&&!!me&&!!inventory&&!fight&&!devPending;
  for(const button of $("dev-panel").querySelectorAll("[data-dev-preset]"))button.disabled=!canDevPreset(button.dataset.devPreset,layer,available);
  for(const option of devDest.options)option.disabled=!canDevJump(Number(option.value),inventory);
  if(devDest.selectedOptions[0]?.disabled)devDest.value="0";
  devDest.disabled=!available;
  $("dev-jump").disabled=!available||!canDevJump(Number(devDest.value),inventory);
  $("dev-speed").disabled=!available;
  $("dev-weather").disabled=!devMode||!me;
  $("dev-speed-apply").disabled=!available||Number($("dev-speed").value)===devSpeed;
  $("dev-button").hidden=!devMode;
  $("dev-button").disabled=!me||!!fight;
}
function devRequest(op,args){
  if(!devMode||!me||!inventory||fight||devPending||sock?.readyState!==1)return;
  if(ferryRide)pauseFerry("Crossing paused.");
  keys.clear();moveVector(0,0);
  devPending={op,at:performance.now()};
  $("dev-feedback").textContent="Awaiting server confirmation…";renderDev();
  act(op,args);
}
$("dev-button").onclick=()=>{if(devMode&&me&&!fight)showPanel(panel==="dev-panel"?null:"dev-panel");};
for(const button of $("dev-panel").querySelectorAll("[data-dev-preset]"))button.onclick=()=>{
  const preset=button.dataset.devPreset;
  if(!canDevPreset(preset,layer,devMode&&!!inventory&&!fight&&!devPending))return;
  if(preset!=="bosses"&&!window.confirm("Replace this local test account's fishing progress and inventory with the selected preset?"))return;
  devRequest("dev_preset",{preset});
};
$("dev-weather").onchange=()=>{if(devMode&&me)art.setWeatherOverride($("dev-weather").value);};
$("dev-speed").onchange=renderDev;
$("dev-speed-apply").onclick=()=>{
  const multiplier=Number($("dev-speed").value);
  if([1,2,4,8,16].includes(multiplier)&&multiplier!==devSpeed)devRequest("dev_speed",{multiplier});
};
devDest.onchange=renderDev;
$("dev-jump").onclick=()=>{
  const destination=Number(devDest.value);
  if(canDevJump(destination,inventory))devRequest("dev_jump",{destination});
};
$("fight-crew").onclick=()=>showPanel("social");
$("leave-line").onclick=()=>act("leave");
$("prev").onclick=()=>act("bag",{page:bagPage-1});
$("next").onclick=()=>act("bag",{page:bagPage+1});
function frame(op, p = new Uint8Array()) {
  if (sock?.readyState !== 1) return;
  const b = new Uint8Array(3 + p.length);
  new DataView(b.buffer).setUint16(0, p.length + 1, true);
  b[2] = op;
  b.set(p, 3);
  sock.send(b);
}
const act = (op, args = {}) =>
  frame(176, enc.encode(JSON.stringify({ op, ...args })));
function core(op, size, write) {
  if (!me) return;
  const b = new Uint8Array(size);
  const v = new DataView(b.buffer);
  v.setUint32(0, ++seq, true);
  write?.(v);
  frame(op, b);
}
function move() {
  if(ferryRide)pauseFerry('Crossing paused. Your ticket can be resumed.');
  const dx = Number(keys.has("d")) - Number(keys.has("a")),
    dy = Number(keys.has("s")) - Number(keys.has("w"));
  moveVector(dx,dy);
}
function moveVector(dx,dy){
  if (lastMove === dx + "," + dy) return;
  lastMove = dx + "," + dy;
  core(2, 12, (v) => {
    v.setFloat32(4, dx, true);
    v.setFloat32(8, dy, true);
  });
}
const note = (t) => {
  $("notice").textContent = t;
};
function connect() {
  const ws = new WebSocket(
    (location.protocol === "https:" ? "wss://" : "ws://") +
      location.host +
      "/ws",
  );
  sock = ws;
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    let n = enc.encode($("name").value.trim() || "Minnow");
    frame(1, Uint8Array.of(n.length, ...n));
  };
  const decoder=createFrameDecoder(read);
  ws.onmessage = (e) => {
    try{decoder.push(e.data);}catch(error){
      if(error instanceof RangeError){ws.close(1002,"Invalid protocol frame");return;}
      throw error;
    }
  };
  ws.onclose = () => {
    me = 0;devMode=false;devPending=null;devSpeed=1;$("dev-speed").value="1";$("dev-weather").value="auto";art.setWeatherOverride("auto");$("dev-button").hidden=true;$("dev-feedback").textContent="";
    peers.clear();visibility.reset();$("roamer-track").value="0";$("field-track").value="0";
    keys.clear();
    lastMove = "";
    decoder.reset();
    finish();
    visualFight=null; visualLanding=null; closeTalk(); fishingUI.reset();combatUI.reset();skillUI.reset();masteryCollectionsUI.reset();crewUI.reset();
    invite = null;
    $("invite").replaceChildren();
    questUI.reset();chart.reset(null,mask);inventory=null;tideContractRows=null;layer=0;bagPage=0;ferryPending=null;ferryRide=null;ferryFinish=null;lastFerryOrigin=null;activeMaster=null;activeQuestId=null;masterPending=null;supplyPending=null;schoolLedgerStamp="";speciesUI.reset();recordsUI.reset();voyageUI.reset();careerUI.reset();prestigeUI.reset();equipmentUI.reset();tackleUI.reset();skiffUI.reset();suppliesUI.reset();spiritUI.reset();villageUI.reset();associationUI.reset();festivalUI.reset();tournamentUI.reset();starterUI.reset();tavernUI.reset();specialistUI.reset();legendaryUI.reset();partyUI.reset();guildUI.reset();encounterUI.reset();chatUI.reset();duelUI.reset();rankingUI.reset();contractUI.reset();tradeUI.reset();safetyUI.reset();harborUI.reset();progressionUI.reset();pack.reset();updateGearArt();footprints.clear();selfMotion.x=undefined;selfMotion.y=undefined;selfMotion.layer=undefined;selfMotion.transition=null;showPanel(null);
    renderFerryControls();
    $("connection").textContent = "Disconnected";
    $("login").hidden = false;
    $("enter-harbor").disabled = false;
    $("enter-harbor").textContent = "Enter the harbor ↵";
    note("Reconnect to recover your creel.");
  };
}
$("login").onsubmit = (e) => {
  e.preventDefault();
  $("enter-harbor").disabled = true;
  $("enter-harbor").textContent = "Entering the harbor…";
  connect();
};
function read(op, v) {
  const u = (i) => v.getUint32(i, true),
    f = (i) => v.getFloat32(i, true),
    s = (i) =>
      dec.decode(new Uint8Array(v.buffer, v.byteOffset + i, v.byteLength - i));
  switch (op) {
    case 129:
      me = u(0);
      tick = u(4);
      x = f(8);
      y = f(12);
      $("login").hidden = true;
      document.activeElement?.blur();
      $("connection").textContent = "● Online";
      act("resume", { token: localStorage.getItem("mpf-token") });
      break;
    case 130:
      for (let i = 6; i + 13 <= v.byteLength; i += 13) {
        const id = u(i);
        let p = peers.get(id) || { name: "Angler " + id };
        p.oldX = p.x ?? f(i + 4);
        p.oldY = p.y ?? f(i + 8);
        p.x = f(i + 4);
        p.y = f(i + 8);
        p.at = performance.now();
        p.flags = v.getUint8(i + 12);
        peers.set(id, p);
      }
      break;
    case 131:
      for (let i = 6; i < v.byteLength; i += 4) peers.delete(u(i));
      break;
    case 132: {
      const id = u(0);
      const peer=peers.get(id)||{};peer.name=s(5);peers.set(id,peer);
      break;
    }
    case 133:
      note(
        "Bait haul · " +
          ["common", "uncommon", "rare", "epic", "legendary", "mythic"][
            v.getUint16(4, true)
          ] +
          " · haul balance " +
          v.getBigUint64(6, true),
      );
      break;
    case 134:
      hx = f(4);
      hy = f(8);
      break;
    case 135:
      if(u(0)<tick)break;
      tick = u(0);
      x = f(8);
      y = f(12);
      layer = v.getUint8(17);
      driveFerry();
      break;
    case 136:
      note(
        {
          15: "Give the bait trap a second.",
          16: "Change layers at a quay or inside the northwest Leviathan Trench.",
          17: "Complete the first-catch tutorial and improve your rod blank to dive.",
        }[v.getUint8(1)] || "Action unavailable.",
      );
      break;
    case 177:
      game(JSON.parse(s(0)));
      break;
  }
}
function finish() {
  fight = null;
  encounterUI.fight(null);duelUI.fight(null);
  castRequest.clear();visualFight=null;
  crewUI.reset();contractUI.finish();fishingUI.finish();combatUI.reset();suppliesUI.begin(null);skillUI.setFishing(false);advancedChecks.reset();
  if(panel==="skills"||panel==="social")showPanel(null);
  $("scene").classList.remove("fighting");
  $("check").hidden = true;
  $("standings").hidden = true;
  $("activity").textContent = "Ready to cast";
  $("cast").textContent = "Cast a line";
}
function game(m) {
  if(m.type==="dev_mode"){
    devMode=m.enabled===true;if(!devMode){$("dev-weather").value="auto";art.setWeatherOverride("auto");}renderDev();
    if(devMode){$("connection").textContent="● LOCAL DEV";note("Sandbox account ready. Use DEV or F2 to replenish, reset or jump to a test location.");}
    else if(panel==="dev-panel")showPanel(null);
    return;
  }
  if(m.type==="dev_speed"){
    if(devMode&&[1,2,4,8,16].includes(m.multiplier)){
      devSpeed=m.multiplier;devPending=null;$("dev-speed").value=String(devSpeed);
      $("dev-feedback").textContent="Movement speed: "+devSpeed+"×"+(inventory?.ferry_ticket!=null?" (1× while a ferry ticket is active)":"");
      renderDev();
    }
    return;
  }
  if (m.type === "busy") {
    castRequest.clear();
    note(
      "Your creel is active in another connection. Waiting for it to close…",
    );
    const current = sock;
    setTimeout(() => {
      if (current === sock && me)
        act("resume", { token: localStorage.getItem("mpf-token") });
    }, 1500);
  }
  if (m.type === "token") {
    localStorage.setItem("mpf-token",m.token);chart.reset(m.token,mask);
  }
  if (m.type === "bag") {
    bagPage=m.page;
    $("prev").disabled=!m.page;$("next").disabled=m.page+1>=m.pages;
    $("page").textContent=(m.page+1)+" / "+m.pages;
    $("creel-empty").hidden=m.items.length!==0;pack.bag(m);
  }
  if (m.type === 'market_bag') marketUI.receive(m);
  if(m.type==='village_board')villageUI.receive(m);
  if(m.type==='association_board')associationUI.receive(m);
  if(m.type==='festival_board')festivalUI.receive(m);
  if(m.type==='tournament_board')tournamentUI.receive(m);
  if(m.type==='ranking_board')rankingUI.receive(m);
  if(m.type==='contract_board')contractUI.receive(m);
  if(m.type==='trade_state'){if(tradeUI.receive(m,tick)&&m.message==='Trade completed. Both offers transferred.')note(m.message);}
  if(m.type==='trade_creel')tradeUI.receiveCreel(m);
  if(m.type==='safety_board')safetyUI.receive(m);
  if(m.type==='contract_changed')contractUI.changed(m);
  if(m.type==='contract_earned')contractUI.reward(m);
  if(m.type==='starter_board')starterUI.receive(m);
  if(m.type==='party_state'&&partyUI.receive(m,tick)){chatUI.setParty(m.party);contractUI.setParty(m);}
  if(m.type==='guild_state')guildUI.receive(m,tick);
  if(m.type==='chat_message')chatUI.receive(m);
  if(m.type==='chat_result')chatUI.result(m);
  if(m.type==='duel_board')duelUI.receive(m,tick);
  if(m.type==='duel_cancel')duelUI.cancel(m);
  if(m.type==='duel_result'&&duelUI.result(m)){
    finish();fishingUI.showResult(m,me,nameFor,performance.now());note(duelPresentation(m,nameFor).detail);
  }
  if(m.type==='line_access')encounterUI.receive(m);
  if(m.type==='tavern_board')tavernUI.receive(m);
  if(m.type==='specialist_result')specialistUI.receive(m);
  if(m.type==='legendary_board')legendaryUI.receive(m);
  if(m.type==='legendary_titles'){legendaryUI.titles(m.titles,m.ascended??0,m.crown??0);careerUI.setTitle(m.career_title??0);masteryCollectionsUI.setClaimed(m.mastery_collections??0);}
  if(m.type==='tavern_intel'&&tavernUI.intel(m.charts))mapAt=-Infinity;
  if (m.type === 'progression') {progressionUI.receive(m.record);skillUI.receiveProgression(m.record);if(panel==='skills')skillUI.renderTree();}
  if(m.type==='supplies'){suppliesUI.receive(m.record);spiritUI.receiveSupplies(m.record);associationUI.supplies(m.record);festivalUI.supplies(m.record);starterUI.supplies(m.record);tavernUI.supplies(m.record);specialistUI.supplies(m.record);}
  if(m.type==='relics'){tackleUI.receiveRelics(m.record);spiritUI.receiveRelics(m.record);}
  if(m.type==='spirit')spiritUI.receive(m.record);
  if(m.type==='atlas_records')recordsUI.receive(m);
  if(m.type==='voyage_board')voyageUI.receive(m);
  if(m.type==='career_board')careerUI.receive(m);
  if(m.type==='prestige_board')prestigeUI.receive(m);
  if(m.type==='mastery_collection_result')masteryCollectionsUI.receive(m);
  if(m.type==='skiff'){skiffUI.receive(m.record);specialistUI.skiff(m.record);}
  if(m.type==='ecology'&&speciesUI.receive(m.seen,m.field_seen??0,m.grounds??0)){tavernUI.setGrounds(speciesUI.grounds());mapAt=-Infinity;if(panel==='inventory'&&ledgerTab==='species')speciesUI.render(inventory);}
  if(m.type==='tide_contracts')tideContractRows=validTideContractRows(m.rows)?m.rows:null;
  if (m.type === "inventory") {
    m.school_quests=mergeQuestSnapshots(m.school_quests,tideContractRows);tideContractRows=null;
    inventory=m;tackleUI.summary(m);suppliesUI.receiveInventory(m);skiffUI.receiveInventory(m);
    if(devMode)renderDev();
    if(ferryFinish&&m.ferry_ticket==null){ferryFinish=null;}
    if(ferryRide&&m.ferry_ticket!==ferryRide.destination)pauseFerry('Passage completed.');
    if(ferryPending&&m.ferry_order===ferryPending.order+1&&m.ferry_ticket===ferryPending.destination){
      ferryPending=null;if(panel==='ferry'){showPanel(null);resumeFerry();}
    }
    renderFerryControls();
    if(supplyPending&&m.supply_orders>supplyPending.order){supplyPending=null;$("guest-supply-feedback").textContent='Supply pack received.';}
    skillUI.receiveInventory(m);if(panel==='skills')skillUI.renderTree();
    questUI.receive(m.quest);
    if(panel==='inventory'&&ledgerTab==='quests')renderSchoolLedger();
    if(panel==='inventory'&&ledgerTab==='species')speciesUI.render(m);
    if(panel==='master-chat'){
      const q=masterPending&&questById(masterPending.id),p=q&&schoolProgress(inventory,q,tick);
      if(masterPending&&p&&(p.state!==masterPending.from||p.cycle!==masterPending.cycle)){
        const claimed=p.cycle!==masterPending.cycle;
        masterPending=null;
        $("master-quest-feedback").textContent=claimed?'Reward received. Your training is recorded.':'Quest accepted. Check each objective below.';
        if(claimed&&activeMaster){activeQuestId=schoolFocus(inventory,activeMaster,tick)?.id??activeQuestId;refreshMasterOptions();}
      }
      renderMasterProgress();
    }
    if(panel==="ferry")renderFerry();
    if(panel==="shop"){const region=layer===3?centralAt(x,y)?.id??0:0;equipmentUI.render(m,region);tackleUI.render(m,region);spiritUI.render(m,region);}
    harborUI.inventory(m);pack.update(m);
    if(panel==='shop'){villageUI.inventory(m);associationUI.inventory(m);festivalUI.inventory(m);starterUI.inventory(m);marketUI.refresh();}
    if(panel==='inn-chat')tavernUI.inventory(m);
    if(panel==='specialist-chat')specialistUI.inventory(m);
    if(panel==="inventory")act("bag",{page:bagPage});
    for (const part of ["blank", "line"]) {
      const level = m[part];
      $(part).textContent =
        level >= 4
          ? "Maximum level"
          : "Improve to level " + (level + 2);
      $(part).disabled = !canUpgrade(m,part);
    }
    $("cash").textContent = m.cash.toLocaleString();
    $("mat").textContent = m.material.toLocaleString();
    $("catchCount").textContent = m.count.toLocaleString();
    $("gear").textContent =
      "Blank " + (m.blank + 1) + " · Line " + (m.line + 1);
    updateGearArt();
    $("claim").hidden = !m.finish;
    $("goal").textContent = m.finish
      ? "Commission underway. Claim it after five seconds."
      : !progressionReady(m)
        ? "Your skiff is ready: launch anywhere along the shore. Complete the first-catch tutorial for advanced progression."
        : m.deep?"Diving unlocked. Explore four depth zones; the million-pound Leviathan inhabits the central lair.":"Improve your first blank to unlock diving in the Leviathan Trench.";
  }
  if (m.type === "notice") {
    if(devMode&&m.text.startsWith("Dev:")){
      const jumped=devPending?.op==="dev_jump"&&m.text==="Dev: Arrived at test location.";
      devPending=null;$("dev-feedback").textContent=m.text.slice(5);renderDev();
      if(jumped&&panel==="dev-panel"){showPanel(null);footprints.clear();selfMotion.x=undefined;selfMotion.y=undefined;selfMotion.transition=null;mapAt=-Infinity;}
    }
    marketUI.notice(m.text);villageUI.notice(m.text);associationUI.notice(m.text);festivalUI.notice(m.text);tournamentUI.notice(m.text);rankingUI.notice(m.text);contractUI.notice(m.text);tradeUI.notice(m.text);safetyUI.notice(m.text);starterUI.notice(m.text);tavernUI.notice(m.text);legendaryUI.notice(m.text);if(m.text.startsWith('Village: Order delivered.')){associationUI.refresh();festivalUI.refresh();}progressionUI.notice(m.text);combatUI.notice(m.text);
    castRequest.reject(m.text);encounterUI.notice(m.text);
    questUI.notice(m.text);
    if(skillUI.notice(m.text)&&panel==="skills")skillUI.renderTree();
    if(m.text.startsWith("Tackle:"))tackleUI.notice(m.text);
    if(m.text.startsWith("Skiff:"))skiffUI.notice(m.text);
    if(m.text.startsWith("Supplies:"))suppliesUI.notice(m.text);
    if(m.text.startsWith("Spirit:"))spiritUI.notice(m.text);
    if(m.text.startsWith("Atlas:"))recordsUI.notice(m.text);
    if(m.text.startsWith("Voyage:"))voyageUI.notice(m.text);
    if(m.text.startsWith("Career:"))careerUI.notice(m.text);
    if(m.text.startsWith("Workshop:")){equipmentUI.notice(m.text);if(panel==="shop")equipmentUI.render(inventory,layer===3?centralAt(x,y)?.id??0:0);}
    if(m.text.startsWith('Tackle merchant:')){supplyPending=null;$("guest-supply-feedback").textContent=m.text.slice(16).trim();if(panel==='master-chat')renderSupply();}
    if(panel==='master-chat'&&m.text.startsWith('School training:')){masterPending=null;$("master-quest-feedback").textContent=m.text.slice(17).trim();renderMasterProgress();}
    if(m.text.startsWith('Ferry:')){
      ferryPending=null;ferryFinish=null;
      if(panel==="ferry"){$("ferry-feedback").textContent=m.text.slice(6).trim();renderFerry();}
      renderFerryControls();
    }
    note(m.text);
  }
  if (m.type === "invite" && validHelper(m,tick)) {
    // Only one visible helper invitation; release a replaced reservation.
    if(invite&&(invite.owner!==m.owner||invite.line!==m.line))act("decline_helper",{owner:invite.owner,line:invite.line});
    invite = m;
    note("Helper invitation received. Press P to answer.");
    const b = document.createElement("button"),decline=document.createElement("button");
    b.textContent = "Accept helper invitation";decline.textContent="Decline";
    b.onclick = () => {if(invite===m&&validHelper(m,tick)&&encounterUI.acceptInvite(m)){invite=null;$("invite").replaceChildren();}};
    decline.onclick=()=>{if(invite===m){act("decline_helper",{owner:m.owner,line:m.line});invite=null;$("invite").replaceChildren();}};
    const card=document.createElement("div");card.className="invitation-card";const text=document.createElement("span");text.textContent=nameFor(m.owner)+" invited you to help (30 seconds).";card.append(text,b,decline);$("invite").replaceChildren(card);
  }
  if (m.type === "fight") {
    const now=performance.now();
    // A confirmed line is independent of the finite casting gesture. Keep
    // the original cast timestamp across all subsequent round broadcasts.
    if(!fight||!visualFight||visualFight.owner!==m.owner||visualFight.weight!==m.weight){
      const began=castRequest.confirm(m.owner===me);
      visualFight={owner:m.owner,weight:m.weight,at:began??now-CAST_MS,remaining:m.remaining,pulseAt:-Infinity,stage:m.phase,stageAt:now};
      visualLanding=null;closeTalk();
    }
    const fresh = fight?.round !== m.round;
    if (fresh) {
      checkSpot=checkPosition(m.round,m.seed);
      if(panel)showPanel(null);
      $("scene").classList.add("fighting");
      log = [];
      sent = false;
    }
    if(fresh&&keys.size){keys.clear();move();}
    fight = m;
    encounterUI.fight(m);duelUI.fight(m);crewUI.begin(m,me);contractUI.begin(m);
    $("check").hidden = false;
    combatUI.begin(m);suppliesUI.begin(m);fishingUI.begin(m,me,nameFor,fresh);
    if(m.duel)skillUI.setFishing(false);else{skillUI.begin(m,me);skillUI.update(tick,sent);}
    $("standings").hidden = false;
    $("invite").replaceChildren();
    $("activity").textContent=encounterPresentation(m).activity+(m.duel?"":" · "+MODES[fightMode(m)].name);
    $("cast").textContent = "Leave line";
    $("scores").replaceChildren(
      ...[...m.members]
        .sort((a, b) => b[2] - a[2])
        .map(([id, r, score]) => {
          const li = document.createElement("li");
          li.textContent =
            (id === me ? "You" : peers.get(id)?.name || "Angler " + id) +
            " · " +
            (m.duel?"duelist":["", "owner", "helper", "intruder"][r]) +
            " · " +
            score;
          return li;
        }),
    );
    $("gauge").hidden = m.kind !== 0;
    $("strike").hidden = m.kind !== 0;
    $("pads").hidden = m.kind !== 2;
    $("check-title").textContent=CHECK_NAMES[m.kind]||"Fishing check";
    $("rhythm-progress").hidden=m.kind!==4;
    advancedChecks.begin(m,fresh);
    if(fresh)positionCheck($("check"),$("scene"),checkSpot);
    note(m.duel?"Duel · Round "+(5-m.remaining)+" / 4 · Equal tackle":
      m.remaining +
        (m.combat?" stamina":" pull"+(m.remaining===1?"":"s")) +
        " remaining · " +
        (m.members.length === 1 ? "Solo line" : m.members.length + " anglers"),
    );
  }
  if (m.type === "combat_state") {combatUI.receive(m);suppliesUI.combatState(m);}
  if (m.type === "skill_state") {skillUI.stateMessage(m);skillUI.update(tick,sent);}
  if (m.type === "skill_result") {skillUI.resultMessage(m);}
  if(m.type==='crew_plan')crewUI.plan(m);
  if(m.type==='crew_result')crewUI.result(m);
  if (m.type === "payout") {
    const earnedContract=contractUI.finish();
    harborUI.record(m,me,journalPlace(),Date.now());
    // Cosmetic landing only for a server-confirmed personal catch.
    if (m.winner === me) visualLanding = {weight:m.weight,species:m.species, at:performance.now()};
    finish();
    fishingUI.showResult(m,me,nameFor,performance.now());
    if(panel==="inventory"&&ledgerTab==="species")recordsUI.refresh();
    if(panel==="inventory"&&ledgerTab==="voyages")voyageUI.refresh();
    if(panel==="inventory"&&ledgerTab==="career"){careerUI.refresh();prestigeUI.refresh();}
    note(
      (m.winner === me
        ? "Landed! Your " +
            m.weight.toLocaleString() +
            " lb "+fishName(m.weight,m.species)+" is in the creel."
        : "Catch landed by " +
            (peers.get(m.winner)?.name || "Angler " + m.winner) +
            " · Your share: " +
            m.cash +
            " coins.")+(earnedContract?" · Contract earned: "+earnedContract+". Claim in P.":""),
    );
  }
  if (m.type === "ended") {
    harborUI.record(m,me,journalPlace(),Date.now());
    finish();
    fishingUI.showResult(m,me,nameFor,performance.now());
    note(m.text);
  }
}
const elapsed = () => (fight ? tick - fight.start : -1);
function submitCheck(entries){
  if(!fight||sent||!Array.isArray(entries))return;
  log=entries.map(pair=>[...pair]);sent=true;
  skillUI.update(tick,true);combatUI.update(true);suppliesUI.tick(performance.now(),true);
  act("check",{round:fight.round,log});
}
function input(v) {
  if (!fight || sent || (fight.kind!==0&&fight.kind!==2)) return;
  const t = elapsed();
  if (t < 3 || t > checkLimit(fight.kind) || (fight.kind === 2 && !fishingUI.memoryInputReady(fight,t)) || log.at(-1)?.[0] === t)
    return;
  log.push([t, v]);
  if (fight.kind === 0 || log.length === 3) submitCheck(log);
}
$("strike").onclick = () => input(0);
for (let i = 0; i < 9; i++) {
  let b = document.createElement("button");
  b.textContent = i + 1;
  b.disabled = true;
  b.onpointerdown = (e) => {
    e.preventDefault();
    input(i);
  };
  $("pads").append(b);
}
function castStatus(){
  const moving=!!ferryRide||Number(keys.has("d"))!==Number(keys.has("a"))||Number(keys.has("s"))!==Number(keys.has("w"));
  return castAvailability(x,y,layer,moving);
}
function startCast(bossId=0,hunt=null,ascended=false){
  if(!me||sock?.readyState!==1||panel||ferryRide)return;
  if(fight){act("leave");return;}
  if(castRequest.pending())return;
  const status=castStatus();
  if(status!=="ready"){note(castNotice[status]);return;}
  if(bossId){const b=bossNear(x,y,layer);if(b?.id!==bossId||!(ascended?ascendedAvailability(inventory,b,tick,progressionUI.record(),legendaryUI.titleMask()):bossAvailability(inventory,b,tick)).ready)return;}
  if(hunt){const s=roamerNear(x,y,layer,tick);if(s?.hunt.species!==hunt.hunt.species||s.window!==hunt.window||!roamerGate(s.hunt,inventory,progressionUI.record()).ready)return;}
  const command=ascended?{op:'cast_ascended',args:{boss:bossId,mode:encounterUI.mode()}}:castCommand(encounterUI.mode(),bossId,hunt);if(!command)return;
  if(!castRequest.begin(performance.now()))return;
  closeTalk();
  // Send immediately; selected access applies to this cast only.
  act(command.op,command.args);
  updateCastControls();
}
function updateCastControls(){
  const button=$("cast"),status=castStatus(),pending=castRequest.pending();
  const disabled=!me||(!fight&&(pending||status!=="ready"));
  const label=fight?"Leave line":pending?"Casting…":status==="location"?"Find shore or pier":status==="moving"?"Stop to cast":"Cast a line";
  if(button.disabled!==disabled)button.disabled=disabled;
  if(button.textContent!==label)button.textContent=label;
  button.title=fight?"Leave the current line":pending?"Awaiting server confirmation":castNotice[status]||"Cast a line (Space)";
  const challenge=$("boss-challenge"),b=bossNear(x,y,layer),gate=bossAvailability(inventory,b,tick,status!=="ready");
  challenge.hidden=!b||!!fight;challenge.disabled=!me||pending||!!fight||!gate.ready;
  if(b){const name=gate.seconds?"Challenge · "+gate.seconds+"s":bossPermitted(inventory,b)?"Challenge boss":"Boss permit required";if(challenge.textContent!==name)challenge.textContent=name;challenge.title=b.name+" · "+gate.reason;}
  const asc=$('ascended-challenge'),ascGate=ascendedAvailability(inventory,b,tick,progressionUI.record(),legendaryUI.titleMask(),status!=='ready');
  asc.hidden=!b||!!fight||!bossCleared(inventory,b);asc.disabled=!me||pending||!!fight||!ascGate.ready;
  if(b){const label=ascGate.ready?'Ascended challenge':ascGate.reason;if(asc.textContent!==label)asc.textContent=label;asc.title=b.ascended.name+' · '+ascGate.reason;}
  const huntButton=$("roamer-challenge"),s=roamerNear(x,y,layer,tick),huntGate=roamerGate(s?.hunt,inventory,progressionUI.record());
  huntButton.hidden=!s||!!fight;huntButton.disabled=!me||pending||!!fight||status!=="ready"||!huntGate.ready;
  if(s){const name=huntGate.ready?"Hunt giant fish":huntGate.reason;if(huntButton.textContent!==name)huntButton.textContent=name;huntButton.title=s.hunt.name+" · "+huntGate.reason;}
  if(!fight){
    const activity=ferryRide?"Ferry to "+ferryName(ferryRide.destination):pending?"Line sent · waiting for confirmation":status==="ready"?"Ready to cast · "+MODES[encounterUI.mode()].name+" (P to change)":status==="moving"?"Stop moving to cast":"Explore the island · fish from shore, piers or boats";
    if($("activity").textContent!==activity)$("activity").textContent=activity;
  }
}
$("cast").onclick = ()=>startCast();
$("boss-challenge").onclick=()=>{const b=bossNear(x,y,layer);if(b)startCast(b.id);};
$('ascended-challenge').onclick=()=>{const b=bossNear(x,y,layer);if(b)startCast(b.id,null,true);};
$("roamer-challenge").onclick=()=>{const s=roamerNear(x,y,layer,tick);if(s)startCast(0,s);};
const huntTrack=$("roamer-track");
for(const h of ROAMERS){const option=document.createElement("option");option.value=String(h.species);option.textContent=h.name;huntTrack.append(option);}
const fieldTrack=$("field-track"),surveyTrack=$("survey-track");
for(const g of FIELD_GROUNDS){const option=document.createElement('option');option.value=String(g.region);option.textContent=CENTRAL_ISLANDS[g.region-1].short+' migrating shoal';fieldTrack.append(option);}
huntTrack.onchange=()=>{if(huntTrack.value!=='0'){fieldTrack.value='0';surveyTrack.value='0';}mapAt=-Infinity;};
fieldTrack.onchange=()=>{if(fieldTrack.value!=='0'){huntTrack.value='0';surveyTrack.value='0';}mapAt=-Infinity;};
surveyTrack.onchange=()=>{if(surveyTrack.value!=='0'){huntTrack.value='0';fieldTrack.value='0';}mapAt=-Infinity;};
$("boat").onclick = () => {
  if(ferryRide)return;
  if(!me||fight)return;
  const next=boardingLayer(mask(Math.floor(x/25),Math.floor(y/25)),layer);
  if(next!==null)core(4,5,v=>v.setUint8(4,next));
  else note("Walk to any accessible shoreline tile to launch or land your skiff.");
};
$("deep").onclick = () => {if(ferryRide)return;if(layer!==2&&!inventory?.deep){note("Complete the quest and upgrade your rod blank before diving.");return;}core(4,5,v=>v.setUint8(4,layer===2?1:2));};
$("use").onclick = () => core(3, 4);
$("claim").onclick = () => act("claim");
for (const part of ["blank", "line"])
  $(part).onclick = () => act("craft", { part });
const direction = (k) =>
  ({ arrowup: "w", arrowleft: "a", arrowdown: "s", arrowright: "d" })[k] || k;
for (const event of ["keydown", "keyup"])
  window.addEventListener(event, (e) => {
    if(!me)return;
    if(['chat-input','trade-coins','trade-materials'].includes(e.target.id)){
      // Text entry must never trigger movement, casting, skills or panel hotkeys.
      if(e.key==='Escape'&&event==='keydown'&&!e.repeat){e.preventDefault();showPanel(null);return;}
      if(e.key!=='Tab'||event!=='keydown')return;
    }else if(e.target.tagName==='INPUT')return;
    const k = direction(e.key.toLowerCase());
    const press=event==="keydown"&&!e.repeat;
    if(press&&k==="f2"&&devMode&&!fight){e.preventDefault();showPanel(panel==="dev-panel"?null:"dev-panel");return;}
    if(k==="escape"&&press){e.preventDefault();if(panel)showPanel(null);else if(fight)act("leave");else if(ferryRide)pauseFerry("Crossing paused.");else closeTalk();return;}
    if(press&&(k==="p"||k==="k"||(!fight&&(k==="i"||k==="m")))){
      e.preventDefault();
      const id=k==="i"?"inventory":k==="m"?"chart":k==="k"?"skills":"social";
      showPanel(panel===id?null:id);return;
    }
    if(panel){
      if(e.key==="Tab"&&event==="keydown"){
        const options=[...$("panel").querySelectorAll("button:not(:disabled),select:not(:disabled),#chat-input:not(:disabled),#trade-coins:not(:disabled),#trade-materials:not(:disabled)")].filter(b=>b.offsetWidth);
        const idx=options.indexOf(document.activeElement);
        e.preventDefault();options[(idx+(e.shiftKey?-1:1)+options.length)%options.length]?.focus();
      }
      if(event==="keydown"&&panel==="inventory"&&ledgerTab==="creel"&&pack.navigate(k))e.preventDefault();
      if(event==="keydown"&&panel==="chart"){
        const step=4;
        if(["w","s","a","d"].includes(k)){e.preventDefault();chart.pan(k==="a"?-step:k==="d"?step:0,k==="w"?-step:k==="s"?step:0);}
        if(k==="+"||k==="=")chart.zoom(.8);
        if(k==="-")chart.zoom(1.25);
      }
      if(press&&panel==="head-chat"){
        const choices=[$("quest-choice"),$("help-choice"),$("bye-choice")].filter(b=>!b.disabled);
        if(k==="w"||k==="s"){e.preventDefault();const i=choices.indexOf(document.activeElement);choices[(i+(k==="w"?choices.length-1:1)+choices.length)%choices.length]?.focus();}
        if(k==="e"&&choices.includes(document.activeElement)){e.preventDefault();document.activeElement.click();}
      }
      return;
    }
    if(fight){
      if(press&&["z","x","c"].includes(k)){e.preventDefault();combatUI.choose(TACTICS[["z","x","c"].indexOf(k)]);return;}
      if(press&&SKILL_KEYS.includes(k)){e.preventDefault();if(!fight.duel)skillUI.activate(SKILL_KEYS.indexOf(k));return;}
      if(press&&k===" "){if(fight.kind===3&&e.target.closest?.("#flow-board"))return;if(fight.kind===4&&e.target.id==="rhythm-target")return;e.preventDefault();if(fight.kind===0)input(0);}
      if(press&&fight.kind===2&&/^[1-9]$/.test(k)){e.preventDefault();input(Number(k)-1);}
      return;
    }
    if (["w","a","s","d"].includes(k)) {
      e.preventDefault();
      if(event==="keydown")keys.add(k);else keys.delete(k);
      move();
    }
    if(!press)return;
    if(k==="e"){e.preventDefault();interact();}
    if(k===" "){e.preventDefault();startCast();}
    if(k==="b")$("boat").click();
    if(k==="v")$("deep").click();
    if(k==="q")$("use").click();
  });
window.onblur = () => {
  keys.clear();
  move();
};
for (const b of $("dpad").children) {
  b.onpointerdown = (e) => {
    b.setPointerCapture(e.pointerId);
    keys.add(b.dataset.key);
    move();
  };
  b.onlostpointercapture = () => {
    keys.delete(b.dataset.key);
    move();
  };
}
let neighborhood = "";
setInterval(() => {
  if(invite&&!validHelper(invite,tick)){invite=null;$("invite").replaceChildren();}
  if(panel!=="social"){neighborhood="";return;}
  partyUI.tick(tick);guildUI.tick(tick);encounterUI.tick();chatUI.tick();duelUI.tick(tick);rankingUI.tick(tick);contractUI.tick();tradeUI.tick(tick);safetyUI.tick();
  const nearby = [...peers]
    .filter(([, p]) => Number.isFinite(p.x))
    .sort((a, b) => a[0] - b[0]);
  const signature =
    JSON.stringify(nearby.map(([id, p]) => [id, p.flags, p.name, p.flags%4===layer && Math.hypot(p.x-x,p.y-y)<=40])) +
    fight?.owner+fightMode(fight)+partyUI.signature()+guildUI.signature()+duelUI.signature()+tradeUI.signature()+safetyUI.signature();
  if (neighborhood === signature) return;
  neighborhood = signature;
  $("neighbors").replaceChildren();
  $("nearby-count").textContent=nearby.length+" in sight";
  for (const [id, p] of nearby) {
    const info=nearbyInfo(p,x,y,layer,fight,me),row=document.createElement("div");
    row.className="neighbor-card";row.dataset.role=info.role.toLowerCase();
    const label=document.createElement("span"),name=document.createElement("strong"),detail=document.createElement("small");
    name.textContent=p.name;detail.textContent=info.role+" · "+info.peerLayer+" · "+(info.inRange?"In range":"Out of range");
    label.append(name,detail);row.append(label);
    if(info.action&&!(info.action==="invite"&&fightMode(fight)==="competitive")){
      const b=document.createElement("button");
      b.textContent=info.action==="invite"?"Invite helper":"Inspect line";
      b.onclick=()=>{const current=peers.get(id);if(!current)return;const action=nearbyInfo(current,x,y,layer,fight,me).action;if(action!==info.action)return;
        if(action==="invite"){if(fightMode(fight)!=="competitive")act("invite",{target:id});}
        else encounterUI.inspect(id);
      };
      row.append(b);
    }
    if(info.inRange&&partyUI.canInvite(id)){
      const b=document.createElement("button");b.type="button";b.textContent="Invite to party";
      b.onclick=()=>{const current=peers.get(id);if(current&&nearbyInfo(current,x,y,layer,fight,me).inRange)partyUI.invite(id);};
      row.append(b);
    }
    if(info.inRange&&guildUI.canInvite(id)){
      const b=document.createElement('button');b.type='button';b.textContent='Invite to guild';
      b.onclick=()=>{const current=peers.get(id);if(current&&nearbyInfo(current,x,y,layer,fight,me).inRange)guildUI.invite(id);};row.append(b);
    }
    if(info.inRange&&safetyUI.canIgnore(id)){
      const b=document.createElement("button");b.type="button";b.textContent="Ignore";b.onclick=()=>safetyUI.ignore(id);row.append(b);
    }
    if(info.inRange&&info.role==='Angler'&&tradeUI.canInvite(id)){
      const b=document.createElement("button");b.type="button";b.textContent="Trade";b.onclick=()=>tradeUI.invite(id);row.append(b);
    }
    if(info.inRange&&info.role==='Angler'&&duelUI.canInvite(id)){
      const b=document.createElement("button");b.type="button";b.textContent="Challenge duel";b.onclick=()=>duelUI.invite(id);row.append(b);
    }
    $("neighbors").append(row);
  }
  if (!nearby.length)
    $("neighbors").textContent = "No other anglers in sight.";
}, 250);
// Local browser A/B mode; never sent to the server. Unknown values
// preserve the original renderer.
const requestedRender=new URLSearchParams(location.search).get('render');
const renderMode=['scenery','chunks','paths','cached'].includes(requestedRender)?requestedRender:'reference';
const art = createWorldArt(ctx, mask, village, renderMode);
const pack=fieldPack($,art);pack.reset();
const nameFor=id=>id===me?"You":peers.get(id)?.name||"Angler "+id;
const crewUI=createCrewUI($,nameFor);
const partyUI=createPartyUI($,act,nameFor,()=>me,id=>note(nameFor(id)+" sent a party invitation. Press P to answer."));
const guildUI=createGuildUI($,act,nameFor,()=>me,()=>Boolean(me)&&!fight,(id,name)=>note(nameFor(id)+" invited you to "+name+". Press P to answer."));guildUI.reset();
const chatUI=createChatUI($,act,()=>me);chatUI.reset();
const duelUI=createDuelUI($,act,nameFor,()=>me,id=>{const p=peers.get(id);if(!p)return false;const info=nearbyInfo(p,x,y,layer,fight,me);return info.inRange&&info.role==='Angler';},id=>note(nameFor(id)+" challenges you to a precision duel. Press P to answer."));
const encounterUI=createEncounterUI($,act,nameFor,id=>{const p=peers.get(id);return !!p&&nearbyInfo(p,x,y,layer,fight,me).inRange;});
const fishingUI=createFishingUI($,(canvas,weight,species)=>art.fishPortrait(canvas,weight,species));
const combatUI=createCombatUI($,act);combatUI.reset();
const speciesUI=createSpeciesUI($,art);
const recordsUI=createRecordsUI($,act,()=>Boolean(me)&&progressionReady(inventory)&&!fight);recordsUI.reset();
const voyageUI=createVoyageUI($,act,()=>Boolean(me)&&progressionReady(inventory)&&!fight);voyageUI.reset();
const careerUI=createCareerUI($,act,()=>Boolean(me)&&progressionReady(inventory)&&!fight);careerUI.reset();
const prestigeUI=createPrestigeUI($,act,()=>Boolean(me)&&progressionReady(inventory)&&!fight);prestigeUI.reset();
const masteryCollectionsUI=createMasteryCollectionsUI($,act);masteryCollectionsUI.reset();
const equipmentUI=createEquipmentUI($,act);
const tackleUI=createTackleUI($,act);
const skiffUI=createSkiffUI($,act);skiffUI.reset();
const suppliesUI=createSuppliesUI($,act);suppliesUI.reset();
const spiritUI=createSpiritUI($,act);spiritUI.reset();
const harborUI=createHarborUI($,art);
const villageUI=createVillageUI($,act,(offer,window)=>marketUI.deliver(offer,window));
const associationUI=createAssociationUI($,act);
const festivalUI=createFestivalUI($,act);
const tournamentUI=createTournamentUI($,act);
const rankingUI=createRankingUI($,act);
const contractUI=createContractUI($,act);
const safetyUI=createSafetyUI($,act,id=>{const p=peers.get(id);return !!p&&nearbyInfo(p,x,y,layer,fight,me).inRange;});
const tradeUI=createTradeUI($,act,nameFor,()=>me,id=>{const p=peers.get(id);if(!p||fight||(layer!==0&&layer!==3))return false;const info=nearbyInfo(p,x,y,layer,fight,me);return info.inRange&&info.role==='Angler';},id=>note(nameFor(id)+" wants to trade. Press P to review."));
const starterUI=createStarterUI($,act,args=>marketUI.starterDeliver(args),()=>marketUI.refresh());
const tavernUI=createTavernUI($,act);
const specialistUI=createSpecialistUI($,act);
const legendaryUI=createLegendaryUI($,act);
const marketUI=createMarketUI($,(fish,pending)=>{harborUI.marketCatch(fish);villageUI.selection(fish,pending);starterUI.selection(fish,pending);},act);
const progressionUI=createProgressionUI($,act);progressionUI.reset();
const questUI=createQuestUI($,act,()=>Boolean(me)&&!fight&&atVillageHead(x,y,layer),()=>performance.now());
questUI.reset();
const journalPlace=()=>layer===2?(practiceReefAt(x,y)?depthFishingName(x,y):ABYSS_NAME+" · "+depthFishingName(x,y)):layer===1?abyssCell(Math.floor(x/25),Math.floor(y/25))?ABYSS_NAME:centralWaterRegion(x,y)?.name??"Open water":layer===3?(centralAt(x,y)?.name??"Central islands"):ISLAND_NAME+" · "+villagePlace(Math.floor(x/25),Math.floor(y/25),islandIdentity(district().ix,district().iy).name);
harborUI.renderJournal();art.npcPortrait($("merchant-portrait"),0,1);art.npcPortrait($("smith-portrait"),1,0);art.npcPortrait($("head-portrait"),4,0);art.npcPortrait($("ferry-portrait"),3,0);
let visualLanding = null, visualFight = null;
const castRequest=createCastRequest();
const footprints=createFootprints();
let hat=0;try{hat=visualIndex(Number(localStorage.getItem('mpf-hat')),hatStyles.length);}catch{}
function updateGearArt(){
  const blank=inventory?.blank??0,line=inventory?.line??0,look=equipmentLook(blank,line);
  paintGear($('gear-art'),blank,line);paintGear($('shop-gear-art'),blank,line);
  $('gear-material').textContent=look.blank.name+' blank · '+look.line.name+' line';
  const fitting=fittingById(inventory?.fitting);
  if(fitting)$('gear-material').textContent+=' · '+fitting.name;
  $('shop-gear-material').textContent=$('gear-material').textContent;
}
function updateHat(){
  for(const id of ['login-hats','inventory-hats']){
    for(const button of $(id).querySelectorAll('button'))button.setAttribute('aria-pressed',String(Number(button.dataset.hat)===hat));
  }
  art.anglerPortrait($('login-portrait'),hat);art.anglerPortrait($('inventory-portrait'),hat);
}
for(const id of ['login-hats','inventory-hats']){
  hatStyles.forEach((style,i)=>{const b=document.createElement('button');b.type='button';b.dataset.hat=i;b.title=style.name;b.setAttribute('aria-label',style.name);b.style.setProperty('--hat-color',style.color);b.onclick=()=>{hat=i;try{localStorage.setItem('mpf-hat',String(i));}catch{}updateHat();};$(id).append(b);});
}
updateHat();updateGearArt();
const dialogue=$("npc-dialogue"), talkButton=$("talk");
let talking=null,lastBubblePosition="";
function closeTalk(){
  talking=null;lastBubblePosition="";dialogue.hidden=true;
}
function talkTo(npc){
  if(!me||fight||layer===2||!npc){closeTalk();return;}
  if(npc.specialist&&specialistNear(x,y,layer)?.id===npc.specialist.id){showPanel('specialist-chat');return;}
  if(npc.master){meetMaster(npc.master);return;}
  if(npc.job===2&&innNear(x,y,layer)){showPanel('inn-chat');return;}
  if(npc.job===4){if(atVillageHead(x,y,layer))showPanel("head-chat");else note("Move closer to a village head.");return;}
  const same=talking?.job===npc.job&&talking?.village===npc.village;
  const line=same?talking.line+1:0;
  if(line>=npc.character.lines.length){closeTalk();return;}
  talking={job:npc.job,village:npc.village,line};
  $("npc-name").textContent=npc.character.name+" · "+npc.character.role;
  $("npc-line").textContent=npc.character.lines[line];
  art.npcPortrait($("npc-portrait"),npc.job,line);
  lastBubblePosition="";dialogue.hidden=false;
  updateTalk();
}
function talkNearby(){
  const npc=talking?art.npcNear(x,y,talking.job,talking.village):art.npcNear(x,y);
  talkTo(npc);
}
function nearbySign(){
  if(layer!==0)return null;
  const sign=STARTER_TOWN.props.find(([a,b,k])=>k==='sign'&&Math.hypot(x-(a+.5)*25,y-(b+.5)*25)<28);
  return sign?[sign[0],sign[1],sign[3]]:null;
}
function meetMaster(master){
  if(!me||fight||masterNear(x,y,layer)?.id!==master.id)return;
  activeMaster=master;activeQuestId=schoolFocus(inventory,master,tick)?.id??null;masterPending=null;$("master-quest-feedback").textContent="";$("guest-supply-feedback").textContent="";showPanel("master-chat");
}
function renderMaster(){
  if(!activeMaster)return;
  const m=activeMaster;
  art.masterPortrait($("master-portrait"),m);
  $("master-name").textContent=m.name;
  $("master-title").textContent=m.title;
  $("master-technique").textContent=m.technique;
  $("master-speech").textContent=m.greeting;
  $("master-select-label").textContent=m.id<=4?"Training & commissions":"Guest stories";
  refreshMasterOptions();
  renderMasterProgress();
}
function refreshMasterOptions(){
  if(!activeMaster)return;
  const select=$("master-quest-select"),qs=visibleQuests(inventory,activeMaster.id,tick);
  const current=Array.from(select.options,o=>Number(o.value));
  const ordered=QUEST_CATEGORIES.flatMap(c=>qs.filter(q=>q.category===c));
  if(current.length===ordered.length&&current.every((id,i)=>id===ordered[i].id))return;
  select.replaceChildren(...QUEST_CATEGORIES.filter(c=>qs.some(q=>q.category===c)).map(category=>{
    const group=document.createElement("optgroup");group.label=categoryName(category);
    for(const q of qs.filter(q=>q.category===category)){const o=document.createElement("option");o.value=String(q.id);o.textContent=q.title;group.append(o);}
    return group;
  }));
  if(!qs.some(q=>q.id===activeQuestId))activeQuestId=schoolFocus(inventory,activeMaster,tick)?.id??null;
}
function renderSupply(){
  const box=$("guest-supply"),active=activeMaster?.service==='supplies';
  box.hidden=!active;if(!active)return;
  const state=supplyAvailability(inventory,masterNear(x,y,layer)?.id===activeMaster.id,!!fight,!!supplyPending);
  $("guest-supply-status").textContent=state.reason;$("guest-supply-buy").disabled=!state.ready||!!masterPending;
}
$("guest-supply-buy").onclick=()=>{
  if(panel!=="master-chat"||activeMaster?.service!=="supplies"||masterPending)return;
  const state=supplyAvailability(inventory,masterNear(x,y,layer)?.id===activeMaster.id,!!fight,!!supplyPending);
  if(!state.ready)return;
  supplyPending={order:state.order,at:performance.now()};
  $("guest-supply-feedback").textContent="Requesting supply pack…";renderSupply();act("buy_supplies",{order:state.order});
};
function renderMasterProgress(){
  refreshMasterOptions();renderSupply();
  const m=activeMaster,q=questById(activeQuestId);
  if(!m||!q||questGiver(q)!==m.id)return;
  const p=schoolProgress(inventory,q,tick),action=schoolAction(p),button=$("master-quest-action"),select=$("master-quest-select");
  for(const o of select.options){
    const def=questById(Number(o.value)),progress=schoolProgress(inventory,def,tick),label=def.title+" · "+schoolStatus(progress,tick);
    if(o.textContent!==label)o.textContent=label;
  }
  select.value=String(q.id);select.disabled=!!masterPending;
  $("master-quest-title").textContent=(q.category==="main"?"Chapter "+q.chapter+" · ":"")+q.title;
  $("master-quest-story").textContent=questStory(q,p);
  const summary=m.id<=4?schoolSummary(inventory,m,tick):guestSummary(inventory,m,tick);
  $("master-school-progress").textContent=(m.id<=4?"Story ":"Guest quests ")+summary.done+"/"+summary.total+(summary.permit?" · Boss permit earned":"");
  $("master-quest-objective").textContent=schoolRequirements(q);
  $("master-quest-status").textContent=masterPending?"Waiting for server…":schoolStatus(p,tick);
  $("master-quest-reward").textContent=schoolReward(q)+(q.repeat_ticks?" · Repeatable ("+Math.ceil(q.repeat_ticks/20)+"s cooldown)":"");
  $("master-objectives").replaceChildren(...q.objectives.map((o,i)=>{
    const row=document.createElement("div"),label=document.createElement("small"),meter=document.createElement("progress"),n=document.createElement("small");
    row.className="master-objective";label.textContent=o.label;
    meter.max=o.goal;meter.value=p?.counts[i]??0;meter.setAttribute("aria-label",o.label);
    n.textContent=(p?.counts[i]??0)+" / "+o.goal;row.append(label,meter,n);return row;
  }));
  button.hidden=p?.state==='complete';
  button.disabled=!action||!!masterPending||!progressionReady(inventory)||masterNear(x,y,layer)?.id!==m.id;
  button.textContent=action?.label??(p?.state==='active'?'Complete the objectives':'Quest unavailable');
}
$("master-quest-select").onchange=()=>{
  if(masterPending)return;
  activeQuestId=Number($("master-quest-select").value);$("master-quest-feedback").textContent="";renderMasterProgress();
};
$("master-quest-action").onclick=()=>{
  const m=activeMaster,q=questById(activeQuestId),p=q&&schoolProgress(inventory,q,tick),action=schoolAction(p);
  if(!m||(!q||questGiver(q)!==m.id)||!action||masterPending||!progressionReady(inventory)||masterNear(x,y,layer)?.id!==m.id||fight)return;
  masterPending={id:q.id,from:p.state,cycle:p.cycle,at:performance.now()};
  $("master-quest-feedback").textContent="";
  renderMasterProgress();act("master_quest",{quest:q.id,cycle:action.cycle,turn_in:action.turn_in});
};
function renderSchoolLedger(){
  // No repeated DOM rebuilds for unchanged snapshots or idle accounts.
  // Include only the displayed seconds of active commission cooldowns.
  const cooldowns=(inventory?.school_quests??[]).map(p=>p[4]>tick?Math.ceil((p[4]-tick)/20):0);
  const stamp=JSON.stringify([inventory?.school_quests??null,inventory?.training_unlocks??0,inventory?.boss_permits??0,inventory?.boss_cleared??0,cooldowns]);
  if(stamp===schoolLedgerStamp)return;
  schoolLedgerStamp=stamp;
  const list=$("school-quest-list");
  const openGroups=new Map(Array.from(list.querySelectorAll("details[data-group]"),el=>[el.dataset.group,el.open]));
  list.replaceChildren(...NPCS.map(m=>{
    const section=document.createElement("section"),heading=document.createElement("h3");
    heading.textContent=m.name+" · "+m.school;section.append(heading);
    const summary=m.id<=4?schoolSummary(inventory,m,tick):guestSummary(inventory,m,tick),meter=document.createElement("progress"),caption=document.createElement("small");
    meter.max=summary.total;meter.value=summary.done;meter.setAttribute("aria-label",m.name+" story completion");
    const b=bossById(m.id);
    caption.textContent=summary.done+"/"+summary.total+(m.id<=4?" chapters":" guest quests")+(b&&bossCleared(inventory,b)?" · Boss cleared":summary.permit?" · Boss permit earned":"");
    caption.className="school-story-progress";section.append(meter,caption);
    const visible=visibleQuests(inventory,m.id,tick);
    for(const category of QUEST_CATEGORIES.filter(c=>visible.some(q=>q.category===c))){
      const group=document.createElement("details"),label=document.createElement("summary");
      group.className="school-quest-group";group.dataset.group=m.id+":"+category;
      group.open=openGroups.get(group.dataset.group)??(category==="main");label.textContent=categoryName(category);group.append(label);
      for(const q of visible.filter(q=>q.category===category)){
        const p=schoolProgress(inventory,q,tick),row=document.createElement("article"),title=document.createElement("strong"),info=document.createElement("small"),objective=document.createElement("p");
        row.className="school-ledger-row";row.dataset.state=p?.state??'loading';
        title.textContent=(q.chapter?"Chapter "+q.chapter+" · ":"")+q.title;
        info.textContent=schoolStatus(p,tick);
        objective.textContent=q.objectives.map((o,i)=>(p?.counts[i]??0)+"/"+o.goal+" · "+o.label).join(" | ");
        row.append(title,info,objective);
        if(p?.state==='locked'){const req=document.createElement("small");req.textContent=schoolRequirements(q);row.append(req);}
        group.append(row);
      }
      section.append(group);
    }
    return section;
  }));
  $("school-seals").textContent=MASTERS.filter(m=>((inventory?.training_unlocks??0)&(1<<(m.id-1)))!==0).map(m=>m.school).join(" · ")||"None yet";
  $("school-permits").textContent=MASTERS.filter(m=>schoolSummary(inventory,m,tick).permit).map(m=>m.school).join(" · ")||"None yet";
  $("school-bosses").textContent=BOSSES.filter(b=>bossCleared(inventory,b)).map(b=>b.name).join(" · ")||"None yet";
  $("school-title").textContent=earnedTitle(inventory)??"None yet";
}
$("master-advice").onclick=()=>{if(activeMaster)$("master-speech").textContent=activeMaster.advice;};
$("master-bye").onclick=()=>showPanel(null);
function ferryGoal(destination){
  if(destination===0)return {...STARTER_CAPTAIN,layer:0};
  const i=CENTRAL_ISLANDS.find(i=>i.id===destination);return i?{...centralPort(i),layer:3}:null;
}
function ferryName(id){return id===0?'Ternhaven':CENTRAL_ISLANDS.find(i=>i.id===id)?.name??'Harbor';}
function renderFerryControls(){
  const ticket=inventory?.ferry_ticket,active=Number.isInteger(ticket)&&ticket>=0&&ticket<=4;
  $("ferry-resume").hidden=!active||!!fight;
  $("ferry-resume").disabled=!me||!!ferryFinish||layer===2;
  const label=ferryRide?'Pause ferry':'Resume ferry';if($("ferry-resume").textContent!==label)$("ferry-resume").textContent=label;
  $("ferry-discard").hidden=!active||!!fight||!!ferryRide;
  $("ferry-discard").disabled=!!ferryFinish;
}
function pauseFerry(message){
  if(!ferryRide)return;
  ferryRide=null;keys.clear();moveVector(0,0);renderFerryControls();if(message)note(message);
}
function resumeFerry(){
  const destination=inventory?.ferry_ticket,goal=ferryGoal(destination);
  if(!me||fight||panel||ferryFinish||ferryRide||castRequest.pending()||!goal||!inventory?.boat)return;
  if(layer===2){note('Surface before resuming your ferry.');return;}
  keys.clear();moveVector(0,0);
  const nav=createFerryNavigator(mask,{x,y,layer},goal);
  if(!nav){note('No legal passage from here. Sail or walk to a harbor first.');return;}
  closeTalk();
  ferryRide={destination,order:inventory.ferry_order,nav,position:[x,y,layer],progressAt:tick,stoppedAt:null,layerSentAt:-Infinity};
  renderFerryControls();
  note('Ferry to '+ferryName(destination)+' · about '+Math.ceil(ferryDistance(nav.route,{x,y})/100)+' seconds of sailing and walking. Esc or movement pauses.');
}
function driveFerry(){
  const ride=ferryRide;if(!ride)return;
  if(fight||panel||inventory?.ferry_ticket!==ride.destination){pauseFerry('Crossing paused.');return;}
  if(x!==ride.position[0]||y!==ride.position[1]||layer!==ride.position[2]){ride.position=[x,y,layer];ride.progressAt=tick;}
  if(tick-ride.progressAt>100){pauseFerry('Crossing stalled. Resume to recalculate your route.');return;}
  const cmd=ride.nav.next({x,y,layer});
  if(cmd.kind==='blocked'){pauseFerry('Passage blocked. Resume to recalculate your route.');return;}
  if(cmd.kind==='move'){ride.stoppedAt=null;ride.layerSentAt=-Infinity;moveVector(cmd.dx,cmd.dy);return;}
  // Stop before changing layer or acknowledging arrival, with one tick
  // between commands. Repeat a lost layer request no faster than 10 ticks.
  if(ride.stoppedAt===null){moveVector(0,0);ride.stoppedAt=tick;return;}
  if(tick<=ride.stoppedAt)return;
  if(cmd.kind==='layer'){
    if(tick-ride.layerSentAt>=10){ride.layerSentAt=tick;core(4,5,v=>v.setUint8(4,cmd.layer));}
    return;
  }
  ferryFinish={order:ride.order,at:performance.now()};ferryRide=null;moveVector(0,0);
  act('finish_travel',{order:ride.order,cancel:false});renderFerryControls();
}
$("ferry-resume").onclick=()=>{if(ferryRide)pauseFerry('Crossing paused.');else resumeFerry();};
$("ferry-discard").onclick=()=>{
  if(!me||fight||ferryRide||ferryFinish||inventory?.ferry_ticket==null)return;
  if(!window.confirm('Discard your passage ticket? The fare is not refunded.'))return;
  ferryFinish={order:inventory.ferry_order,at:performance.now()};
  act('finish_travel',{order:inventory.ferry_order,cancel:true});renderFerryControls();
};
function selectedFerry(){
  const origin=ferryOrigin();
  return origin===null?null:ferryDestinations(origin).find(i=>i.id===Number($("ferry-destination").value))??null;
}
function renderFerry(){
  const origin=ferryOrigin(),select=$("ferry-destination"),cash=inventory?.cash??0;
  if(origin!==lastFerryOrigin||!select.options.length){
    lastFerryOrigin=origin;
    select.replaceChildren(...(origin===null?[]:ferryDestinations(origin).map(i=>{
      const option=document.createElement("option");option.value=String(i.id);option.textContent=i.name+" · "+i.school;return option;
    })));
  }
  const dest=selectedFerry(),fare=dest?.id===0?0:inventory?.ferry_fare??FERRY_FARE;
  $("ferry-origin").textContent=origin===0?"Ternhaven":CENTRAL_ISLANDS.find(i=>i.id===origin)?.short??"Harbor";
  $("ferry-target").textContent=dest?.name??"Choose destination";
  const master=dest&&masterForIsland(dest.id);
  $("ferry-description").textContent=dest?.description??"";
  $("ferry-master").hidden=!master;
  if(master){$("ferry-master-name").textContent=master.name+" · "+master.title;art.masterPortrait($("ferry-master-portrait"),master);}
  $("ferry-cost").textContent=fare?fare+" coins":"Free";
  $("ferry-cash").textContent=cash.toLocaleString()+" coins";
  $("ferry-requirement").textContent=inventory?.ferry_ticket!=null?"You already have a passage ticket. Close this panel and resume or discard it.":!inventory?"Synchronizing character…":cash<fare?"Sell catches at the market to afford the fare.":"Ready to depart. Your starter skiff also lets you sail independently.";
  select.disabled=ferryPending!==null||inventory?.ferry_ticket!=null;
  $("ferry-go").disabled=ferryPending!==null||inventory?.ferry_ticket!=null||!dest||!inventory?.boat||cash<fare||origin===null;
}
$("ferry-destination").onchange=renderFerry;
function meetCaptain(){
  if(!me||fight||!atCaptain())return;
  ferryPending=null;lastFerryOrigin=null;
  $("ferry-feedback").textContent="";
  showPanel("ferry");
}
$("ferry-go").onclick=()=>{
  const dest=selectedFerry();
  if(ferryPending!==null||inventory?.ferry_ticket!=null||!dest||!atCaptain()||!inventory?.boat||inventory.cash<(dest.id===0?0:inventory.ferry_fare??FERRY_FARE))return;
  keys.clear();move();ferryPending={at:performance.now(),order:inventory.ferry_order,destination:dest.id};$("ferry-feedback").textContent="Requesting passage…";renderFerry();act("travel",{destination:dest.id,order:ferryPending.order});
};
function interact(){
  if(!me||fight||panel||ferryRide)return;
  // Keep NPC services accessible when their pier is also a launch cell.
  // B remains a direct launch/land action on every shared coastal tile.
  if(atCaptain())meetCaptain();
  else if(specialistNear(x,y,layer))showPanel("specialist-chat");
  else if(atShop())showPanel("shop");
  else if(innNear(x,y,layer))showPanel("inn-chat");
  else if(atVillageHead(x,y,layer))showPanel("head-chat");
  else if(masterNear(x,y,layer))meetMaster(masterNear(x,y,layer));
  else if(boardingLayer(mask(Math.floor(x/25),Math.floor(y/25)),layer)!==null)$("boat").click();
  else if(layer===0&&nearbySign()&&!talking)note(nearbySign()[2]);
  else talkNearby();
}
talkButton.onclick=interact;
dialogue.onclick=interact;
$("sea").addEventListener("click",e=>{
  if(!me||fight||layer===2||panel||ferryRide)return;
  const b=$("sea").getBoundingClientRect();
  if(!b.width||!b.height)return;
  const npc=art.npcNear(x,y,-1,-1,(e.clientX-b.left)*ctx.canvas.width/b.width,(e.clientY-b.top)*ctx.canvas.height/b.height);
  if(npc?.specialist)talkTo(npc);else if(npc?.job===3&&atCaptain())meetCaptain();else if(npc?.job===0&&atShop())showPanel("shop");else if(npc)talkTo(npc);else if(talking)closeTalk();
});
function updateTalk(){
  const near=me&&!fight&&layer!==2?art.npcNear(x,y):null;
  const edge=boardingLayer(mask(Math.floor(x/25),Math.floor(y/25)),layer)!==null;
  const sign=layer===0&&nearbySign();
  const head=atVillageHead(x,y,layer),master=masterNear(x,y,layer),inn=innNear(x,y,layer),specialist=specialistNear(x,y,layer);
  const action=atCaptain()?"Ferry · E":specialist?specialist.role+" · E":atShop()?"Shop · E":inn?"Inn · E":head?"Village quest · E":master?master.name+" · E":edge?(layer===1?"Go ashore · E":"Board · E"):sign?"Read sign · E":near?"Talk · E":"Interact · E";
  talkButton.disabled=!me||(!near&&!sign&&!atCaptain()&&!atShop()&&!edge&&!head&&!master&&!inn&&!specialist);
  if(talkButton.textContent!==action)talkButton.textContent=action;
  if(panel==="shop"&&!atShop())showPanel(null);
  if(panel==="inn-chat"&&inn?.id!==tavernUI.current()?.id)showPanel(null);
  if(panel==="specialist-chat"&&specialist?.id!==specialistUI.current()?.id)showPanel(null);
  if(panel==="ferry"&&!atCaptain())showPanel(null);
  if(ferryFinish&&performance.now()-ferryFinish.at>8000){ferryFinish=null;renderFerryControls();note("No ferry confirmation. Resume the ticket if it remains available.");}
  if(ferryRide)talkButton.disabled=true;
  if(panel==="ferry"&&ferryPending!==null&&performance.now()-ferryPending.at>8000){ferryPending=null;$("ferry-feedback").textContent="No ferry confirmation. Try again.";renderFerry();}
  if(panel==="head-chat"&&!head)showPanel(null);
  if(panel==="head-chat")questUI.frame();
  if(panel==="master-chat"&&master?.id!==activeMaster?.id)showPanel(null);
  if(supplyPending&&performance.now()-supplyPending.at>8000){supplyPending=null;$("guest-supply-feedback").textContent="No confirmation. Check your supplies before trying again.";if(panel==="master-chat")renderSupply();}
  if(panel==="master-chat"&&masterPending&&performance.now()-masterPending.at>8000){masterPending=null;$("master-quest-feedback").textContent="No confirmation received. Try again.";renderMasterProgress();}
  if(!talking)return;
  const npc=near?art.npcNear(x,y,talking.job,talking.village):null;
  if(!npc){closeTalk();return;}
  const below=npc.py<105,top=below?npc.py+7:npc.py-34;
  const stamp=npc.px+":"+top+":"+below;
  if(lastBubblePosition!==stamp){
    dialogue.style.setProperty("--npc-x",npc.px/ctx.canvas.width*100+"%");
    dialogue.style.setProperty("--npc-y",top/ctx.canvas.height*100+"%");
    dialogue.classList.toggle("below",below);lastBubblePosition=stamp;
  }
}
const selfMotion = {dir:0,distance:0,moving:false};
const peerMotion = new WeakMap(),visibility=createOcclusion();
function motionAt(state,px,py,now,currentLayer,trail=null) {
  const dx=px-(state.x??px),dy=py-(state.y??py),d=Math.hypot(dx,dy);
  const previousLayer=state.layer;
  recordLayer(state,currentLayer,now,d>=100);
  if(trail){if(d>=100)trail.clear();else if(previousLayer===currentLayer&&state.x!==undefined)trail.advance(state.x,state.y,px,py,currentLayer,now,mask);}
  if(d>.01 && d<100){
    state.dir=Math.abs(dx)>Math.abs(dy)?(dx<0?1:2):dy<0?3:0;
    state.distance=(state.distance+d*1.28)%26;
    state.at=now;
  } else if(d>=100){state.distance=0;state.at=-Infinity;}
  state.x=px;state.y=py;state.moving=now-(state.at??-Infinity)<170;
  state.mooring=isSlipCell(Math.floor(px/25),Math.floor(py/25));
  return state;
}
function scene(now) {
  const W = ctx.canvas.width, H = ctx.canvas.height, scale = 1.28,
    ox = Math.round(W / 2 - x * scale),
    oy = Math.round(H / 2 - y * scale);
  const items=art.world(now,x,y,layer,true,serverClock(tick)),labels=[];
  const motion=motionAt(selfMotion,x,y,now,layer,me?footprints:null);
  if(walkLayer(layer))footprints.draw(ctx,now,ox,oy,scale,W,H);
  const villagers=art.town(now,x,y,layer,true),players=[];
  for(const npc of villagers)items.push({y:npc.py,key:'npc:'+npc.village+':'+npc.job,bounds:actorBounds(npc.px,npc.py,0),draw:()=>art.drawTownActor(npc)});
  // Reserve our real screen position first. Only overlapping remote
  // portraits move visually; all network and interaction coordinates remain exact.
  const self={x:W/2,y:H/2,layer,id:me,flags:layer===1&&inventory?.ferry_ticket!=null&&!fight?16:0};
  for(const [id,p] of peers){
    if(id===me||!Number.isFinite(p.x)||!Number.isFinite(p.y))continue;
    const t=Math.max(0,Math.min(1,(now-p.at)/100));
    const px=p.oldX+(p.x-p.oldX)*t,py=p.oldY+(p.y-p.oldY)*t;
    if(!Number.isFinite(px)||!Number.isFinite(py))continue;
    let state=peerMotion.get(p);if(!state){state={dir:0,distance:0,moving:false};peerMotion.set(p,state);}
    const movement=motionAt(state,px,py,now,p.flags&3),screenX=Math.round(ox+px*scale),screenY=Math.round(oy+py*scale);
    if(screenX>=-64&&screenX<=W+64&&screenY>=-64&&screenY<=H+64)players.push({id,x:screenX,y:screenY,wx:px,wy:py,layer:p.flags&3,flags:p.flags,name:p.name,movement});
  }
  const crowd=arrangePlayers(players,self,(p,dx,dy)=>{
    const wx=p.wx+dx/scale,wy=p.wy+dy/scale;
    return wx>=0&&wx<=10000&&wy>=0&&wy<=10000&&Boolean(mask(Math.floor(wx/25),Math.floor(wy/25))&(1<<p.layer));
  });
  for(const p of crowd.display){
    const pxCell=Math.floor((p.wx+p.dx/scale)/25),pyCell=Math.floor((p.wy+p.dy/scale)/25);
    items.push({y:p.y,key:'player:'+p.id,bounds:actorBounds(p.x,p.y,p.layer,Boolean((p.flags>>2)&3),Boolean(p.flags&16)),
      draw:()=>art.actor(p.x,p.y,p.flags,false,'',now,0,0,p.dx||p.dy?{...p.movement,mooring:isSlipCell(pxCell,pyCell)}:p.movement)});
    labels.push(()=>drawPlayerLabel(ctx,p.name,p.x,p.y-(p.flags&16?52:p.layer===1?25:30)));
  }
  let pose=null;
  if(fight){
    // Fight state was established by the server message, not by animation time.
    if(fight.phase!==visualFight.stage){visualFight.stage=fight.phase;visualFight.stageAt=now;visualFight.pulseAt=now;}
    if(fight.remaining<visualFight.remaining)visualFight.pulseAt=now;
    visualFight.remaining=fight.remaining;
    pose=art.fishingPose(now,fight.weight,now-visualFight.at,layer,visualFight.pulseAt,visualFight.stage,now-visualFight.stageAt,fight.species);
  }else{
    if(castRequest.expire(now))note("No casting confirmation received. Try again.");
    const age=castRequest.age(now);
    if(me&&age!==null)pose=art.castPose(now,age,layer);
  }
  if(pose&&(layer===0||layer===3))pose=aimShorePose(pose,x,y,layer);
  const selfFlags=layer|((fight?.members.find(r=>r[0]===me)?.[1]||0)<<2)|(layer===1&&inventory?.ferry_ticket!=null&&!fight?16:0);
  // Reflect actual visible boat hulls before their depth-sorted sprites. The
  // local angler gets priority if a crowded view reaches the draw budget.
  const boats=[];if((selfFlags&3)===1)boats.push({x:W/2,y:H/2,flags:selfFlags,movement:motion,pose});
  for(const p of crowd.display)if(p.layer===1)boats.push(p);
  if(me&&layer===1){for(const s of roamerViews(tick))if(fight?.species!==s.hunt.species)paintRoamerSighting(ctx,s,ox,oy,scale,W,H,now);if(progressionReady(inventory))paintField(ctx,x,y,layer,tick,speciesUI.grounds(),ox,oy,scale,W,H,now);}
  art.drawBoatReflections(boats,now);
  if(fight)art.catchFish(now,W/2,H/2,fight.weight,pose,fight.species);
  const drawSelf=()=>art.actor(W/2,H/2,selfFlags,true,'',now,0,0,motion,pose,null,{hat,blank:inventory?.blank,line:inventory?.line,skiffTrim:skiffUI.trimColor()});
  const focus={y:H/2,bounds:actorBounds(W/2,H/2,layer,!!pose,Boolean(selfFlags&16))};
  items.push({y:H/2,self:true,draw:drawSelf});
  // Foot-Y order remains correct. Fade only later-drawn objects that overlap
  // our body, with a clipped reinforcement pass for dense overlapping covers.
  items.sort((a,b)=>a.y-b.y||Number(!!a.self)-Number(!!b.self));
  const covered=visibility.draw(ctx,items,me?focus:null,now);
  if(covered>1){
    const b=focus.bounds;ctx.save();ctx.beginPath();ctx.rect(b.left,b.top,b.right-b.left,b.bottom-b.top);ctx.clip();
    ctx.globalAlpha=.64;drawSelf();ctx.restore();
  }
  for(const npc of villagers){
    const state=inventory?.quest,marker=npc.job===4?(state==="ready"?"?":state==="available"?"!":""):npc.master?schoolMarker((()=>{const q=schoolFocus(inventory,npc.master,tick);return q&&schoolProgress(inventory,q,tick);})()):"";
    if(marker||Math.hypot(x-npc.wx,y-npc.wy)<95)labels.push(()=>art.townLabel(npc,marker));
  }
  skillUI.drawPulse(ctx,W/2,H/2,now);
  if(visualLanding){
    art.landed(now,W/2,H/2,visualLanding.weight,now-visualLanding.at,visualLanding.species);
    if(now-visualLanding.at>landingDuration(visualLanding.weight,visualLanding.species))visualLanding=null;
  }
  art.finishWorld();
  for(const label of labels)label();
  drawCrowdCounts(ctx,crowd.overflow);
  if(me){drawLocalMarker(ctx,W/2,H/2,layer);drawPlayerLabel(ctx,'You',W/2,H/2-(selfFlags&16?52:layer===1?25:30),true);}
  updateTalk();
  const d=district(),cell=mask(Math.floor(x/25),Math.floor(y/25));
  const seekHead=inventory?.quest==="ready"||inventory?.quest==="available";
  const central=centralAt(x,y);
  if(now-questRefreshAt>=1000){
    questRefreshAt=now;
    if(panel==='master-chat'&&!masterPending&&activeMaster&&questsForMaster(activeMaster.id).some(q=>schoolProgress(inventory,q,tick)?.state==='cooldown'||q.repeat_ticks&&schoolProgress(inventory,q,tick)?.availableAt>0)){
      renderMasterProgress();
    }
    if(panel==='inventory'&&ledgerTab==='quests')renderSchoolLedger();
    if(panel==='shop'){const region=layer===3?centralAt(x,y)?.id??0:0;equipmentUI.render(inventory,region,now);tackleUI.tick(inventory,region,now);spiritUI.render(inventory,region,now);}
    if(panel==='skills'){skillUI.renderTree(now);masteryCollectionsUI.update(inventory,progressionUI.record(),Boolean(me)&&progressionReady(inventory)&&!fight,now);}
    if(panel==='inventory'&&ledgerTab==='species'){speciesUI.updateTides(tick);recordsUI.tick(now);}
    if(panel==='inventory'&&ledgerTab==='voyages')voyageUI.tick(tick,now);
    if(panel==='inventory'&&ledgerTab==='career'){careerUI.tick(now);prestigeUI.tick(now);}
    const tidalRegion=layer===1?centralWaterRegion(x,y):layer===3?central:null;
    $('local-tide').textContent=me&&layer===2?depthFishingHint(x,y):me&&tidalRegion?(tideView(tick,tidalRegion.id)?.name??''):'';
    const fishingRegion=layer===1||layer===3&&centralPier(x,y)?tidalRegion?.id??null:null;
    $('local-conditions').textContent=me?conditionHint(tick,x,y,fishingRegion,layer===2?depthZone(x,y):null):'';
    $('local-field').textContent=me?fieldHint(x,y,layer,tick,speciesUI.grounds(),inventory,progressionUI.record(),suppliesUI.selectedSpiritRegion()):'';
  }
  if(now-mapAt>=140){
    let walkingGuide=null,target={...ABYSS_CENTER,label:layer===2?"Leviathan lair":"Leviathan Trench · NW"};
    if(layer===0){
      const kind=seekHead?'head':inventory?.quest==="active"?'fishing':inventory?.boat?(inventory.cash>=(inventory.ferry_fare??FERRY_FARE)?'captain':'boarding'):'head';
      walkingGuide=starterGuide.route(x,y,kind);
      const goal=walkingGuide?.goal??nearestStarterService(x,y,kind);
      target={...goal,label:walkingGuide?goal.name:kind==='head'?goal.name+" · Village head":kind==='captain'?goal.name+" · Ferry":goal.name};
    }
    const localMaster=central&&masterForIsland(central.id);
    if(layer===3&&localMaster){
      const guide=schoolGuide(inventory,localMaster,tick);
      target={...(guide.kind==='master'?masterPosition(localMaster):guide.kind==='market'?centralShop(central):centralPort(central)),label:guide.kind==='ferry'?central.short+" · Ferry":guide.label};
    }
    const localRegion=layer===1?centralWaterRegion(x,y):central;
    const localBoss=localRegion&&bossById(localRegion.id);
    // Once mandatory school guidance is exhausted, show the local guest's
    // available/ready story without diverting an active boss objective.
    if(layer===3&&localMaster&&schoolGuide(inventory,localMaster,tick).kind==='ferry'){
      const guest=GUESTS.find(g=>g.island===localMaster.island),q=guest&&schoolFocus(inventory,guest,tick),p=q&&schoolProgress(inventory,q,tick);
      if(p&&['available','ready','active'].includes(p.state)){
        const guide=schoolGuide(inventory,guest,tick);
        target={...(guide.kind==='market'?centralShop(central):guide.kind==='pier'?centralPort(central):masterPosition(guest)),label:guide.label};
      }
    }
    if(localBoss&&bossPermitted(inventory,localBoss)&&!bossCleared(inventory,localBoss)){
      target=layer===1?{...bossPosition(localBoss),label:localBoss.name+" · Challenge"}:layer===3?{...centralBoarding(localRegion),label:"Board skiff · "+localBoss.name}:target;
    }
    if(layer===1&&progressionReady(inventory)&&!fight){const tracked=roamerView(roamerBySpecies(Number(huntTrack.value)),tick);if(tracked)target={x:tracked.x,y:tracked.y,label:roamerTrackLabel(tracked)};else{const field=migrationView(FIELD_GROUNDS[Number(fieldTrack.value)-1],tick);if(field)target={x:field.x,y:field.y,label:migrationLabel(field)};else{const survey=tavernUI.target();if(survey)target=survey;}}}
    if(ferryRide){const goal=ferryGoal(ferryRide.destination);if(goal)target={...goal,label:"Ferry · "+ferryName(ferryRide.destination)};}
    const walking=walkingGuide&&!ferryRide&&layer===0;
    const bearing=bearingInfo(x,y,walking?walkingGuide.waypoint:target);
    $("objective").textContent=target.label;$("bearing-direction").textContent=bearing.compass;
    $("bearing-distance").textContent=(walking?walkingGuide.distance:bearing.distance).toLocaleString()+(walking?" units on foot":" units");
    $("arrow").style.transform="rotate("+bearing.degrees+"deg)";
    if(me)chart.discover(x,y,mask);
    chart.render(x,y,peers,target,panel==="chart",layer,roamerViews(tick),progressionReady(inventory)?fieldMarkers(tick,speciesUI.grounds(),tavernUI.charts()):[]);mapAt=now;
  }
  if(panel==="shop"){harborUI.commission(inventory,tick);villageUI.tick(tick);associationUI.tick(tick);festivalUI.tick(tick);tournamentUI.tick(tick);starterUI.tick(tick);}
  if(panel==="inn-chat")tavernUI.tick(tick);
  if(panel==="specialist-chat")specialistUI.tick(tick);
  legendaryUI.tick();
  if(devPending&&now-devPending.at>8000){devPending=null;$("dev-feedback").textContent="No confirmation. Check your account before retrying.";if(devMode)renderDev();}
  if(ferryRide||inventory?.ferry_ticket!=null)renderFerryControls();
  const island=islandIdentity(d.ix,d.iy),light=art.lightState();
  const cx=Math.floor(x/25),cy=Math.floor(y/25),slip=isSlipCell(cx,cy);
  $("place").textContent=layer===2?(practiceReefAt(x,y)?depthFishingName(x,y):ABYSS_NAME+" · "+depthFishingName(x,y)):slip?"Skiff boarding slip":layer===3&&central?central.name+(atShop()?" · Market":atCaptain()?" · Ferry landing":centralPier(x,y)?" · Fishing pier":" · "+central.school+" school"):atShop()?villagePlace(cx,cy,"Ternhaven")+" · Market":atCaptain()?nearestStarterService(x,y,"captain").name+" · Ferry landing":
    layer===1?cell===6?(practiceReefAt(x,y)?"Ternhaven practice reef":ABYSS_NAME):bossNear(x,y,layer)?bossNear(x,y,layer).name+" · Challenge waters":centralShoalAt(x,y,layer)?centralShoalAt(x,y,layer).short+" · Rare shoal":centralWaterRegion(x,y)?.name??"Open water":fishingPier(x,y)?"Fishing pier":coastalFishingAt(x,y,0)?"Shore fishing":ridgeHeight(cx,cy)>0?ISLAND_NAME+" · Windward Highlands":beachBand(cx,cy)>1?ISLAND_NAME+" · Golden Strand":ISLAND_NAME+" · "+villagePlace(cx,cy,island.name);
  $("island-time").textContent=layer===2?"Underwater":(layer===3&&central?central.name+" · ":starterAt(x,y)&&(layer===0||slip)?ISLAND_NAME+" · ":"")+light.period+" · "+light.time+" · "+(devMode&&$("dev-weather").value!=="auto"?(conditionView(tick,x,y)?.label??light.weather.label)+" (visual preview: "+light.weather.label+")":light.weather.label);
  $("boat").hidden=boardingLayer(cell,layer)===null;
  $("boat").disabled=!me||!!fight||!!ferryRide;
  $("boat").textContent=layer===1?"Go ashore · B":"Board · B";
  $("deep").hidden=!(cell&4);
  $("deep").disabled=!!ferryRide||layer!==2&&!inventory?.deep;
  $("deep").textContent=layer===2?"Surface · V":"Dive · V";
  updateCastControls();
  skiffUI.tick(now);
  suppliesUI.tick(now,!!fight&&(sent||elapsed()>checkLimit(fight.kind)));
  if(fight){combatUI.update(sent||elapsed()>checkLimit(fight.kind));advancedChecks.update(fight,elapsed(),log,sent);fishingUI.update(fight,elapsed(),log,sent);skillUI.update(tick,sent,now);}
  fishingUI.frame(now);
  requestAnimationFrame(scene);
}
requestAnimationFrame(scene);
