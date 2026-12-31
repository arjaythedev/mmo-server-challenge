// Check both visibility paths against the actual cart. Its offset and
// height can change independently of the stationary cloud beneath it.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {hallCloud} from "../web/lantern/mirror-cloud.js";
import {receiveStand,withCart} from "../web/lantern/stand-frame.js";

const canvas = {};
const cloud = async name => hallCloud(await readFile(
  new URL("../web/lantern/"+name+".spz",import.meta.url)));
const cart = await cloud("chip-cart");
const still = new Float32Array([0,0,0,1,0,0,0,1]);
const stop = {x:90,y:168,h:0,yaw:0};
const pose = new Float32Array([90,0,-168,1,0,0,0,1]);

assert(cart.length/24 > 100000);
for (const [i,kind] of ["crown-keep","signal-yard","winter-garden"].entries()) {
  const room = {kind,room:i+1,vertices:await cloud(kind),pose:still};
  const fixed = room.vertices;
  assert.equal(withCart(canvas,room,stop),room);
  receiveStand(canvas,{carrier:true,stop:{...stop,kind},pose,vertices:i ? null : cart});
  assert.equal(withCart(canvas,room,{...stop,x:-90}),room);
  const frame = withCart(canvas,room,stop);
  assert.equal(withCart(canvas,room,stop),frame);
  assert.deepEqual([...frame.pose],[...still,...pose]);
  const data = frame.vertices;
  assert.equal(data.length,fixed.length+cart.length);
  let a=0,b=0;
  for (let j=0; j<data.length; j+=24) {
    if (j && data[j+1]>data[j-23]) assert.fail("Unsorted height");
    const moving = data[j+5]>>>24;
    const src = moving ? cart : fixed;
    const start = moving ? b : a;
    for (let k=0; k<24; ++k) {
      const want = src[start+k] | (moving && k===5 ? 1<<24 : 0);
      if (data[j+k]!==want) assert.fail("Changed an instance "+[kind,j,k]);
    }
    if (moving) b+=24;
    else a+=24;
  }
  assert.equal(a,fixed.length);
  assert.equal(b,cart.length);
  receiveStand(canvas,{carrier:true});
  assert.equal(withCart(canvas,room,stop),room);
  console.log(kind,cart.length/24,"cart splats among",data.length/24);
}

const deck = {kind:"promenade",panels:[],room:-2};
const side = {...stop,h:-36,yaw:Math.PI/2};
const upright = new Float32Array([90,-36,-168,1,0,Math.SQRT1_2,0,Math.SQRT1_2]);
receiveStand(canvas,{carrier:true,stop:{...side,kind:deck.kind},pose:upright});
const shown = withCart(canvas,deck,side);
assert.equal(shown.carrier.pose,upright);
assert.equal(shown.carrier.vertices,cart);
const music = withCart(canvas,{...deck,live:{kind:"music"}},side);
assert.equal(music.carrier,shown.carrier);
assert.equal(music.panels,deck.panels);
receiveStand(canvas,{carrier:true,clear:true});
assert.equal(withCart(canvas,deck,side),deck);
