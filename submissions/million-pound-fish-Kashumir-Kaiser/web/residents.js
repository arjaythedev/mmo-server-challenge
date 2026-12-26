import {residentLines} from './resident-talk.js';
// Additional town walks use ordinary civilian jobs. Shops, teachers and
// quest givers are kept separate from these visual and dialogue roles.
// Each leg follows an existing street, market square or pier, in terrain cells.
const streets=[
  // Northgrove
  ['Ash','joiner',345,270,350,270,'We cut the planks here and send them south by cart.'],
  ['May','garden',352,270,357,270,'My best tomatoes grew in a cracked bait bucket.'],
  ['Della','sweep',359,270,365,270,'A gull, a dog and three boys just ran across my clean street.'],
  ['Ori','chase',344,276,344,271,'There it goes! The gold one with the crooked wing.'],
  ['Val','crate',336,278,343,278,'Want to guess how many corks we can fit in here?'],
  ['Willa','paint',345,278,347,278,'Northgrove needs two shades of green. One just won’t do.'],
  ['Moss','retired',353,278,354,278,'I grew up on this road. It used to end at a big pear tree.'],
  ['Kite','skip',358,278,360,278,'Wren’s ahead by two strides. I can make that up.'],
  ['Alma','fruit',368,278,372,278,'Our apples are good for pies. The bruised ones go in cider.'],
  ['Porter','crate',375,278,379,278,'My ma named me well. I was always carrying things home.'],
  ['Gale','fish',380,278,383,278,'I caught my first fish here with a bent pin.'],
  // Woodland routes between the three settlements
  ['Alby','chase',335,280,335,287,'Butterflies like salt. See how they follow your boots?'],
  ['Bay','garden',335,289,335,296,'The best place for a tired fern is under a tall pine.'],
  ['Perry','crate',335,297,335,303,'It’s all hooks in here. I walk very carefully.'],
  ['Walt','retired',335,309,335,315,'I never got used to how still a forest floor feels.'],
  ['Del','sweep',335,332,335,339,'When the wind turns, so do I.'],
  ['Piers','joiner',353,347,353,352,'I promised a new tiller to a skipper down south.'],
  ['Bryn','fruit',353,354,353,358,'I can smell the orchard before I see it.'],
  ['Etta','chase',353,362,353,366,'Shh! It thinks my sleeve is a flower.'],
  // Ternhaven's cottage lanes, the village green and both quays
  ['Polly','garden',369,295,373,295,'Nessa keeps a pot of my mint by the kitchen door.'],
  ['Drew','skip',376,295,381,295,'I can get to the inn before the kettle boils.'],
  ['Basil','fruit',365,297,365,303,'Take an orange with you next time you sail.'],
  ['Lars','sweep',375,297,375,302,'You’d be surprised how many lost coins turn up in the dust.'],
  ['Bea','paint',382,296,382,299,'I put a tiny fish on every chart. See if you can spot it.'],
  ['Sage','shell',382,302,382,304,'I carry a whole coastline in this basket.'],
  ['Holly','chase',375,305,375,306,'When I stand really still they land right on my nose.'],
  ['Iris','sweep',378,305,380,305,'I just found one of Poppy’s marbles under the grass.'],
  ['Otto','retired',372,305,374,305,'I used to play catch on this green with Old Tern.'],
  ['Rue','fruit',383,305,386,305,'I leave a basket of plums for Maris on market mornings.'],
  ['Marl','garden',377,313,382,313,'We save the rain from the roofs for the garden.'],
  ['Dot','paint',382,315,382,320,'The fish pier and the ferry quay need different symbols.'],
  ['Cas','joiner',382,323,382,328,'If you hear the boards creak, that’s my cue.'],
  ['Otis','shell',383,330,386,330,'That shell looks just like Orin’s little white cap.'],
  ['Nell','crate',387,330,389,330,'If it rattles, it’s tackle. If it splashes, I packed it wrong.'],
  // West orchards and smaller hamlets
  ['Jem','joiner',336,305,341,305,'I can tell cedar from pine by the sound of the saw.'],
  ['Miri','garden',343,305,348,305,'A pinch of seaweed keeps the herbs happy.'],
  ['Liv','chase',350,305,356,305,'That orange one flew all the way here from the orchard.'],
  ['Fenn','crate',358,305,363,305,'I promised I’d have these lanterns in town before dusk.'],
  ['Ari','fruit',336,321,341,321,'The pears bruise if you so much as look at them.'],
  ['Kit','skip',348,321,352,321,'Last one to the crossroads has to untangle the nets!'],
  ['Vera','garden',355,321,361,321,'I keep a few flowers just for the bees.'],
  ['Ines','sweep',363,321,369,321,'The orchard drops a whole carpet of petals every spring.'],
  ['Ivor','joiner',371,321,379,321,'My favorite job is painting the name on a new boat.'],
  ['Gus','retired',347,330,351,330,'Ask anyone in the west lanes. I used to race the ferry.'],
  ['Jo','paint',335,342,335,345,'It takes a steady hand to draw all these lanes.'],
  ['Len','skip',353,334,353,340,'One hundred steps to the bend. Give or take a hop.'],
  ['Nico','garden',337,346,342,346,'The air gets a little warmer this far south.'],
  ['Tori','fruit',346,346,351,346,'A basket of peaches makes the walk home feel short.'],
  // Southshore
  ['Tilda','paint',355,360,360,360,'I ran out of blue halfway through drawing Southshore.'],
  ['Plum','skip',362,360,366,360,'I can beat the grownups if I get a good start.'],
  ['Gran','retired',368,360,372,360,'I’ve seen wild seas through every window on this lane.'],
  ['Ula','crate',373,362,373,367,'Fresh bread for the crews. It smells so good I’m hurrying.'],
  ['Elio','joiner',354,369,358,369,'I use offcuts to make toy boats for the children.'],
  ['Syl','chase',359,369,361,369,'A blue one likes to rest on Elder Mira’s windowsill.'],
  ['Kira','shell',365,369,367,369,'Pink shells are lucky. That’s what I tell Pip, anyway.'],
  ['Cora','sweep',376,369,381,369,'The closer I get to the pier, the more sand I find.'],
  ['Auden','crate',383,369,386,369,'Please give me a little room. These are full of lamp oil.'],
  ['Solly','fish',387,369,389,369,'Iona and I keep a tally. She’s three fish ahead.'],
  ['Nan','retired',353,371,353,376,'Home is wherever you recognize the gulls.'],
  ['Remy','paint',354,378,359,378,'The gulls won’t sit still long enough for me to draw them.'],
  ['Ava','fruit',366,378,370,378,'Windfall apples make the sweetest jam.'],
  // Shoppers circulate between the benches, stalls and flower boxes.
  ['Nia','bouquet',365,279,366,279,'The yellow blooms are for the inn. Aster likes them best.'],
  ['Joss','skip',367,279,368,279,'I’ve enough left for a sweet roll if I get there first.'],
  ['Hettie','basket',364,280,365,280,'Bread, apples, eggs... what else did I need?'],
  ['Ned','crate',371,371,372,371,'I brought clean ice for the fish stalls.'],
  ['Dara','bouquet',374,371,375,371,'I grow these in a little patch behind the orchard.'],
  ['Beck','basket',384,302,385,302,'I’m picking up ingredients for Nessa’s famous chowder.'],
  ['Elsie','chase',386,301,387,301,'The butterflies always find the best fruit stalls.']
];

// The four schools share a central square but have different outlying lanes.
// These routes keep the master's front step and the ferry landing clear.
const schoolWalks=island=>[
  ['sweep',-3,-6,-3,-4],['chase',-3,-3,0,-3],['fruit',-5,-2,-3,-2],
  ['skip',-2,0,-2,2],['paint',0,-1,2,-1],['retired',3,-5,3,-2],
  ['garden',0,2,3,2],['shell',-6,3,-3,3],// The lane west of the hall is hidden by its roof. Stay on the upper road.
  island.id===2?['joiner',-6,-12,-4,-12]:['joiner',-5,-11,-4,-11],
  ['crate',4,-10,4,-8],['crate',5,0,9,0],['paint',10,0,14,0],
];
const outerWalks=[
  [['garden',8,1,8,4],['joiner',7,6,7,10],['crate',-12,3,-8,3],['skip',-7,6,-7,10]],
  [['garden',7,1,7,4],['joiner',6,6,6,10],['crate',-12,4,-8,4],['skip',-2,4,-2,8]],
  [['garden',12,-4,12,-1],['joiner',7,7,10,7],['crate',-12,4,-8,4],['skip',-5,8,-5,11]],
  [['garden',8,1,8,4],['joiner',7,7,7,10],['crate',-12,4,-8,4],['skip',-4,4,-4,5]]
];
const schoolLocals=[
  [
    ['Aiko','Red dust from the forges gets into everything here.'],
    ['Jin','The red ones disappear against the court tiles.'],
    ['Thyme','Our trainees can finish a crate of pears between drills.'],
    ['Tobin','I practice the first form whenever I stop to catch my breath.'],
    ['Jojo','The Dragon Gate takes a whole page by itself.'],
    ['Arden','Big Cousin could pull a loaded cart up this hill.'],
    ['Clio','The forge walls keep my chili plants warm.'],
    ['Hazel','I look for shells that curl like tiny dragons.'],
    ['Ellis','Hammer blows keep time for my saw.'],
    ['Ted','A box of iron fittings makes a fine strength drill.'],
    ['Pike','Carp for the training hall! Coming through!'],
    ['Umi','You can see our red roofs from a long way out.'],
    ['Eden','Soot lands on the leaves every morning.'],
    ['Ceci','This wood will make a fine new training post.'],
    ['Leif','I keep a pair of thick gloves for forge deliveries.'],
    ['Buck','I’m practicing my landings. Watch my feet!'],
    ['Vivi','The sea breeze does half my sweeping for me.'],
    ['Faye','Last box off the boat. I’d better check the manifest.'],
    ['Esme','I hear the hammers even with my head under water.']
  ],[
    ['Lark','Bamboo leaves make a lovely sound on the paving stones.'],
    ['Amie','A butterfly and its reflection almost fooled me today.'],
    ['Nina','I bring little pears to the tea pavilion.'],
    ['Skip','Elder Jiang says I have to learn to stand still first.'],
    ['Ana','The two halves of this mosaic fit together so neatly.'],
    ['Bud','I used to steer by the moon over this isle.'],
    ['Uma','A bamboo shoot can grow taller than my basket in a day.'],
    ['Skye','These white shells look like little moons.'],
    ['Rey','Bamboo makes a light, springy seat for a skiff.'],
    ['Ren','Porcelain cups. No running on this trip.'],
    ['Simon','The healers asked me to bring fresh fish for broth.'],
    ['Clary','Mist always softens the edges of this island.'],
    ['Marta','The tea bushes like a little afternoon shade.'],
    ['Leo','A balanced load is the first step to a quiet voyage.'],
    ['Oren','You can smell the tea right through the lid.'],
    ['Zak','One foot on the light stone and one on the dark.'],
    ['Penny','I sweep the dock first. Tea tastes better after work.'],
    ['Fran','Here come the jars for the medicine cabinet.'],
    ['Yue','Sometimes the best part is waiting for the float to move.']
  ],[
    ['June','Everybody takes a turn with the broom on Jade Current.'],
    ['Lulu','My sister counts the yellow ones. I count the blue.'],
    ['Mali','Every crew gets a share of our oranges.'],
    ['Tully','Little Cousin taught us to run in pairs.'],
    ['Paz','Three skippers have already borrowed this chart today.'],
    ['Liam','The finest crew I knew worked without a word.'],
    ['Joy','We all take turns looking after this garden.'],
    ['Neri','The boatyard saves my best finds for inlaid nameplates.'],
    ['Sen','Leave me the odd ends. Somebody always needs a patch.'],
    ['Rill','I’m carrying spare floats for the net makers.'],
    ['Cleo','Provisions for six. I hope nobody’s seasick.'],
    ['Dotty','When the fleet is in, there’s hardly room to draw the dock.'],
    ['Mari','We plant beans along the old netting.'],
    ['Sandra','A second pair of hands makes the planks fit better.'],
    ['Jade','What’s in the box? Lunch for the carpenters.'],
    ['Arielle','We practice passing a coil of rope on the run.'],
    ['Nori','I set aside the good bits of twine for the net yard.'],
    ['Calla','The sailmakers are waiting for these rolls.'],
    ['Dory','My crew saves me a spot here whenever we come home.']
  ],[
    ['Dawn','If you see my broom go flying, grab it!'],
    ['Fox','Even the butterflies know to stay out of this wind.'],
    ['Juno','Lemon peel goes in the storm watch’s hot tea.'],
    ['Rune','I’m trying to beat yesterday’s lap.'],
    ['Echo','I need two paperweights and an elbow to hold my chart down.'],
    ['Ashby','I used to keep the lighthouse watch in rough weather.'],
    ['Rain','These pines all lean the same way.'],
    ['Ever','I found a shell with a lightning bolt across the back.'],
    ['Rook','Every beam here has to stand up to a gale.'],
    ['Lane','Ropes for the storm riggers. Feel how heavy that is?'],
    ['Meg','Another delivery for the inn. The lanterns need oil.'],
    ['Teal','The points of the headland look like teeth at sunset.'],
    ['Roan','I tie young trees to stakes before the squalls come.'],
    ['Star','I’m making a rack for the big tournament rods.'],
    ['Silas','A clean delivery is my idea of a perfect score.'],
    ['Fern','I like running into the wind. Coming back is easy.'],
    ['Cove','I started on that side. Now all the sand is over here.'],
    ['Axel','I’ve tied this lid down twice already today.'],
    ['Elle','I was a pound shy of my best catch yesterday.']
  ]
];

const occupations={
  bouquet:[6,'Florist','flowers','flowers','flowers'],
  basket:[11,'Market shopper','basket','provisions','fruit'],
  crate:[5,'Porter','crate','load','load'],
  garden:[11,'Gardener','basket','seedling','fruit'],
  fruit:[11,'Fruit seller','basket','provisions','fruit'],
  shell:[6,'Beachcomber','basket','shells','shells'],
  chase:[10,'Butterfly watcher','walk','hop','butterfly'],
  skip:[9,'Runner','walk','hop','hop'],
  retired:[13,'Retired sailor','walk','rest','story'],
  joiner:[12,'Boatbuilder','tools','saw','tools'],
  paint:[6,'Mapmaker','walk','sketch','sketch'],
  sweep:[11,'Street keeper','walk','sweep','sweep'],
  fish:[12,'Shore angler','walk','tackle','fish']
};
export function createResidents(islands){
  const residents=[];
  function add(region,name,kind,x,y,X,Y,hello){
    const [job,role,travel,first,last]=occupations[kind];
    const id=500+residents.length;
    const lines=residentLines(name,hello);
    const routine={travel,stops:{0:[first,2200+id%5*260],1:[last,last==='fish'?16800:3000+id%4*520]}};
    residents.push({id,name,role,lines,job,routine,kind,layer:region?3:0,path:[[x,y],[X,Y]]});
  }
  for(const route of streets)add(0,...route);
  for(const i of islands){
    const keeper=i.id===3?17:16;
    // Keep a full tile clear between an angler and the ferry captain.
    const routes=[...schoolWalks(i),...outerWalks[i.id-1],['sweep',keeper,1,keeper,2],['crate',keeper,0,i.edge-1,0],['fish',i.edge,0,i.edge+1,0]];
    routes.forEach(([kind,x,y,X,Y],index)=>{
      const [name,hello]=schoolLocals[i.id-1][index];
      add(i.id,name,kind,i.cx+x,i.cy+y,i.cx+X,i.cy+Y,hello);
    });
  }
  return residents;
}
