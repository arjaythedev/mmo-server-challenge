// The three greens share the first-catch quest, but each has its own guide.
// The radio belongs to Old Tern, even when another village gave the lesson.
import {fishName} from './fish-visuals.js';

const guides = [
  {
    welcome: 'Hold out your casting hand. Ah, no blisters yet. Care to change that? Bring me one fish and I’ll write to the four schools for you.',
    early: 'Been down to the pier already, have you? Let’s put your name in my book. That catch of yours counts.',
    reported: 'Empty basket, eh? I heard about your catch all the same. Shall we put your name in the book?',
    active: 'See the blue awning to the east? The pier’s just past it. Mind the third board. It squeaks, and I swear the fish know what it means.',
    again: 'Line came back bare? Happens to me most Tuesdays. Try the shrimp trap by the pier. The bream can’t leave those little fellows alone.',
    ready: fish => fish ? fish+'! Quick, tip the basket my way. I want a look before Maris starts naming prices.' : 'Did it take the hook on the first cast? Tell me the whole story while I get this pen working.',
    complete: 'There. Your name’s in the book, right under mine. Take this to the workshop for your rod. I’ll let the four schools know you’re coming.',
    later: 'Biscuit’s been watching the road for you. I told him you had four schools to visit. He took it rather personally.',
    local: 'East past Maris for the fishing pier. Her stall buys the catch, but I’d keep a fish back for the ferry cooks. They pay well for a full pot.',
    help: 'Keep a finger on the line. When that needle crosses gold, give it one good tug. I lost my best hat trying to do it with both hands.',
    question: 'What was your first catch?',
    story: 'A boot. My own, as it happened. I’d kicked it off the pier the week before. There was a silverfin living in it by the time I reeled it in.',
    follow: 'Did the fish count?',
    answer: 'My teacher said yes. My sister said no. She’s been crossing my name out of that book every spring for fifty years.'
  },
  {
    welcome: 'My grandson’s been using my apple baskets for fish again. Would you fill one for me? One fish will do. I can introduce you to the schools.',
    early: 'Goodness, you’ve brought a fish! Let me find my spectacles. We can count that one for your first lesson.',
    reported: 'Word gets round an orchard faster than a flock of starlings. I heard you landed one! Let’s get you signed up.',
    active: 'Follow the orchard road east, past Elin’s stall. When the planks start to creak under your boots, you’re on the fishing pier.',
    again: 'Give the shrimp trap a pull when you reach the pier. I once tried baiting a hook with apple peel. The gulls had a lovely lunch.',
    ready: fish => fish ? fish+'? Put the basket here in the shade. I want to see the look on my grandson’s face when he spots that.' : 'There’s a tale going round the orchard about your first fish. Shall we put it in writing?',
    complete: 'I’ve wrapped a bit of rod material in a flour sack for you. Tell the four schools Rowan sent you, and do come back for apple season.',
    later: 'Elin’s been saving a place for you at the growers’ table. Walk east to her stall and ask what’s for supper.',
    local: 'Those carts all go east to Elin’s exchange. The fishing pier is farther along the same road. If you smell hot cider, you’re halfway there.',
    help: 'Let your shoulders drop. On the strike gauge, wait for the needle to touch gold. Now pull, just as if you were picking a ripe pear.',
    question: 'Why the ribbon on that tree?',
    story: 'My husband tied it there the day he sailed for Jade Current. The sapling was shorter than his rod then.',
    follow: 'Did he make it home?',
    answer: 'Oh, yes. He brought back six cuttings and a dreadful singing voice. You walked through his orchard on the way here.'
  },
  {
    welcome: 'I’ve got a wager with Tess. She says nobody lands a fish on their first day here. Prove her wrong and I’ll get you into the four schools.',
    early: 'Is that a fish in your basket? Ha! Tess owes me a bowl of chowder. Let’s get you signed up so it counts.',
    reported: 'You landed one already? Oh, I wish I’d seen it. Tell me everything so I can collect my chowder from Tess.',
    active: 'Take the road east past the bait kitchen. Fish from the boards at the end. And if Tess asks, you’ve never held a rod in your life.',
    again: 'Still hungry for a bite? Pull the shrimp trap off the pier. Save the fattest one for the hook. Tess can spare it.',
    ready: fish => fish ? fish+'! Hold it up where Tess can see. Oh, I’m going to enjoy that chowder.' : 'Tess already heard about your catch. She’s peeling potatoes as we speak. Want me to sign your papers?',
    complete: 'You keep the catch. This bit’s for your rod, and your papers are good at all four schools. Supper’s on Tess tonight!',
    later: 'Tess wants a rematch. If you’re going past her market, ask about a trade. You might come away with bait for your next trip.',
    local: 'Go east for the bait kitchen and keep walking for the pier. If Sela offers you a spoonful, ask which pot it came from first.',
    help: 'A quick lift of the wrist when the needle hits gold. Easy on the elbow. Tess still has a dent in her ladle from my last lesson.',
    question: 'Do you always bet on strangers?',
    story: 'Only the ones who stop to say hello. The last fellow took half a day to get his line wet. Spent the morning feeding scraps to a cat.',
    follow: 'How did the wager turn out?',
    answer: 'He caught a bream just before sunset. The cat ate like a king. I got my chowder. Tess has a rule about cats now.'
  }
];
const radio = {
  welcome: 'Old Tern here. I can hear your reel rattling from shore! Want me to put you down for the first catch? One fish gets you into the four schools.',
  early: 'You’ve got one aboard already? Good work. I can put you in the book over the radio. Stay on the line a moment.',
  reported: 'I heard the good news over the radio. No need to bring the fish ashore. Want your name in the book?',
  active: 'Let the skiff come to a stop. Cast right where you are, then call me back when you’ve got a fish aboard.',
  again: 'Still there? Try the shrimp trap off the side of your skiff. Mind the rope. I’ve still got a mark round my ankle from that thing.',
  ready: fish => fish ? 'Say that again. '+fish+'? I’m turning up the radio so everyone on the pier can hear you.' : 'Heard you landed one! Hold on, I’m getting my pen. The whole pier’s listening.',
  complete: 'All four schools will take you now. I’ve put a little something toward your rod. Come ashore when you’re ready. Tern out.',
  local: 'Point the bow at a beach and sail straight in. Your skiff will be there when you step back into the water.',
  help: 'Steady the skiff first. When you see the needle cross gold, strike. If you hear a splash on my end, that’ll be Biscuit chasing gulls again.',
  question: 'Who else is listening?',
  story: 'Half the pier, a dog and a gull that’s learned to whistle like a kettle. Only one of them knows how to use the radio.',
  follow: 'Is it the dog?',
  answer: 'Aye. Biscuit leans on the switch when he wants me to come home. If you hear heavy breathing, it’s nearly suppertime.'
};

export function headVoice(village,atSea){
  return atSea?radio:guides[village]??guides[0];
}
export function firstCatchLine(voice,state,landed,catchRow,returning){
  switch(state){
    case 'available':return !landed?voice.welcome:catchRow?voice.early:voice.reported;
    case 'active':return returning?voice.again:voice.active;
    case 'ready':{
      const fish=catchRow?.[0]>0?catchRow[0].toLocaleString('en-US')+' lb '+fishName(catchRow[0],catchRow[2]):null;
      return voice.ready(fish);
    }
    case 'complete':return returning&&voice.later?voice.later:voice.complete;
    default:return 'Give me a moment to find your name in the book.';
  }
}
