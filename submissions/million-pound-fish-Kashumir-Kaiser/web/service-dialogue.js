// One voice per counter, from the short conversation on the street to the
// words above the service menu. Passage always uses the server's port IDs.
import starter from './starter-economy.json' with {type:'json'};
import inns from './taverns.json' with {type:'json'};
import specialists from './specialists.json' with {type:'json'};

const mainland={
 Ternhaven:{
  name:'Orin',
  welcome:'Mind the wet plank. I’ve a dry seat up front if you’ll hold my cap.',
  advice:'All four schools are on my run. Coming back to Ternhaven is free.'
 },
 Northgrove:{
  name:'Captain Niall',
  welcome:'Here, sit on the apple crates. The bottom one’s mostly pears. Don’t tell Elin.',
  advice:'I sail to all four schools. The free return lands at Ternhaven, south of here.'
 },
 Southshore:{
  name:'Captain Sol',
  welcome:'Last one aboard gets the bucket. There, you’ve beaten the gull.',
  advice:'I’ll take you to any school. The free boat back lands up north at Ternhaven.'
 }
};
const islands=[
 null,
 {
  name:'Captain Yan',
  welcome:'Boots on deck, please. I’ve had my fill of hot forge grit in the cabin.',
  advice:'Count the coins if you like. Passage back to Ternhaven is on the house.'
 },
 {
  name:'Captain Yu',
  welcome:'You can sit up here with me. I like a passenger who can watch the water.',
  advice:'If home’s pulling at you, the seat to Ternhaven is yours for free.'
 },
 {
  name:'Captain Ren',
  welcome:'That creak? New mast. I know every other noise she makes by heart.',
  advice:'Taking the free ride to Ternhaven? Help me count the turtles on the way.'
 },
 {
  name:'Captain Min',
  welcome:'Stow your rod. Tie down your hat. Now we can talk about where you’re going.',
  advice:'Ternhaven’s free. If a deckhand asks for a fare home, send them to me.'
 }
];
const crossings=[
 'We’ll put in at Ternhaven. You’ll see the ferry lamps before you see the houses.',
 'At Dragonhook, follow the hammer blows uphill. Big Cousin can shout over a whole forge.',
 'Watch the water off Yin-Yang. The koi slip right under the boat on our way in.',
 'The green roofs mark Jade Current. Little Cousin likes a crew that can work together.',
 'Stormfang first shows up as a single light. The keeper swears it can shine through a wave.'
];
export function captainCharacter(origin,home){
 const person=islands[origin]??mainland[home]??mainland.Ternhaven;
 return {name:person.name,role:'Ferry captain',lines:[person.welcome,person.advice]};
}
export function renderCaptain($,origin,home,destination){
 const captain=captainCharacter(origin,home);
 $('ferry-host').textContent=captain.name+' · '+captain.role;
 $('ferry-greeting').textContent=captain.lines[0];
 $('ferry-description').textContent=destination?crossings[destination.id]+' '+captain.lines[1]:'';
 if(origin===0)$('ferry-origin').textContent=home;
}

// Ollie shares the Ternhaven order book at the smaller farm stall.
export const farmStall={
 merchant:'Ollie',role:'Farm trader',market:'Ternhaven farm stall',
 greeting:'Pop your basket here. I’ll move the onions.',
 description:'Maris and I share a book. Fill a ferry order here and she’ll see it at the pier.',
 inspect:'Good catch. Mind if I borrow the story for the next customer?',
 thanks:'I’ll run this down to the pier myself. Keep an eye on my onions!'
};
export function merchantCharacter(d){
 return {name:d.merchant,role:d.role,lines:[d.greeting,d.description??d.specialty]};
}
export function innCharacter(d){
 return {name:d.host,role:'Innkeeper',lines:[d.greeting,d.rumors?.[0]??inns.chapters[d.region].rumors[0]]};
}
export function specialistCharacter(d){
 return {name:d.host,role:d.role,lines:[d.description,d.tip]};
}
// Only the existing fixed service actors get this script. Residents with
// shared sprite jobs and actors on walking routes keep their own stories.
const townServices=new Map([
 [0,merchantCharacter(starter.villages[0])],
 [19,merchantCharacter(starter.villages[1])],
 [24,merchantCharacter(starter.villages[2])],
 [28,merchantCharacter(farmStall)],
 [3,captainCharacter(0,'Ternhaven')],
 [20,captainCharacter(0,'Northgrove')],
 [25,captainCharacter(0,'Southshore')],
 ...inns.inns.filter(d=>d.layer===0).map(d=>[d.actor,innCharacter(d)]),
 ...specialists.sites.filter(d=>d.layer===0).map(d=>[d.actor,specialistCharacter(d)])
]);
export const serviceCharacter=n=>townServices.get(n.id);
