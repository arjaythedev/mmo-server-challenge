// Mirror the server's Place::dock and still requirements for immediate
// feedback. Only the server can accept a cast and create a fight.
import { starterFishingAt,coastalFishingAt } from './world-layout.js';
import { centralPier } from './central-islands.js';
import { practiceReefAt } from './depth-ecology.js';
export const CAST_REPLY_LIMIT=8000;
export function castAvailability(x,y,layer,moving=false){
  if(!Number.isFinite(x)||!Number.isFinite(y)||(layer===2&&practiceReefAt(x,y)))return 'location';
  if(layer!==1&&layer!==2&&!(layer===0&&starterFishingAt(x,y))&&!(layer===3&&(centralPier(x,y)||coastalFishingAt(x,y,3))))return 'location';
  return moving?'moving':'ready';
}
export const castNotice={
  location:'Cast from the shore, a fishing pier, a skiff or underwater in the trench.',
  moving:'Stop moving before casting.'
};
export function createCastRequest(){
  let at=null;
  return {
    begin(now){if(at!==null)return false;at=now;return true;},
    confirm(own){const result=own?at:null;at=null;return result;},
    reject(text){
      if(at===null||!(text==='Stop at a pier or cast from a boat.'||text==='Stop at a shore or pier, or cast from a boat.'||
        text==='A line is already in the water here. Select the angler to join.'||text.startsWith('Boss challenge:')||text.startsWith('Giant hunt:')||text.startsWith('Dive:')))return false;
      at=null;return true;
    },
    expire(now){if(at!==null&&now-at>=CAST_REPLY_LIMIT){at=null;return true;}return false;},
    clear(){at=null;},
    pending(){return at!==null;},
    age(now){return at===null?null:Math.max(0,now-at);}
  };
}
