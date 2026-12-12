// The bridge transports a stream of little-endian length-prefixed frames.
// Complete WebSocket messages need no concatenation/copy; retain only an
// incomplete trailing frame (at most 65537 bytes including its prefix).
const EMPTY = new Uint8Array(0);
export function createFrameDecoder(read) {
  let pending = EMPTY;
  return {
    reset(){pending=EMPTY;},
    push(data){
      const incoming=data instanceof Uint8Array?data:new Uint8Array(data);
      let bytes=incoming;
      if(pending.length){
        bytes=new Uint8Array(pending.length+incoming.length);
        bytes.set(pending);bytes.set(incoming,pending.length);
      }
      const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      let at=0;
      while(at+2<=bytes.length){
        const n=v.getUint16(at,true);
        if(!n){pending=EMPTY;throw new RangeError("Zero-length protocol frame");}
        if(at+2+n>bytes.length)break;
        read(bytes[at+2],new DataView(bytes.buffer,bytes.byteOffset+at+3,n-1));
        at+=n+2;
      }
      // A slice is necessary only for a partial frame; never retain a large
      // complete receive buffer through a tiny view.
      pending=at===bytes.length?EMPTY:bytes.slice(at);
    }
  };
}

// Decode the static map once; all integer cell reads are indexed bytes,
// with the same clamping and missing-character fallback as the old parser.
export function createTerrainMask(terrain){
  const cells=new Uint8Array(400*400);
  for(let y=0;y<400;y++)for(let x=0;x<400;x++){
    const m=parseInt(terrain[y]?.[x]||"2",16);
    cells[y*400+x]=Number.isNaN(m)?255:m;
  }
  return (cx,cy)=>{
    const x=Math.max(0,Math.min(399,cx)),y=Math.max(0,Math.min(399,cy));
    if(x!==(x|0)||y!==(y|0))return 2;
    const m=cells[y*400+x];
    return m===255?NaN:m;
  };
}
