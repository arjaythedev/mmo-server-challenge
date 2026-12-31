// Compare all three Gaussian resolutions against sixteen direct evaluations
// of Blood's procedural material per pixel. Run with a fresh Glassworks.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const [base] = process.argv.slice(2);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const names = ["HCPLANK","HCPARQ","HCTILE","HCRUNNER","HCDAMASK","HCIRON",
               "MAHOGANY","ROSEWOOD","HCCOFF","HCGLASS"];
// Unit length is one regular texel. Include grazing and oblique surfaces,
// the scale transition, periodic seams and the lower-resolution mip path.
const inlay = ["HCRUNNER","MAHOGANY","ROSEWOOD"];
const closeViews = 10;
const cases = [
  [.125,0,0,.125],[.25,0,0,.375],[.304,.205,-.177,.391],
  [.23,-.31,.31,.54],[.1875,0,.043,.828125],
  [.113,-.017,.023,.14],[.24,-.1,.12,.285],[.178,.12,.305,-.271],
  [.481,.123,-.079,.622],[.302,-.09,.182,.801],
  [1.094,0,0,1.25],[2.5,.18,.44,2.05],
];
const patches = 64, imageSize = 16 * 16 * patches;
const transforms = cases.map((c,k) => Array.from({length:patches},(_,n) => {
  // First emphasise the seams. Then move inside the boards and panels
  // with a different set of oblique rays and subpixel offsets.
  const x = (n % 8)*16 + (k >= 5 ? 2.19+(n*7.1723)%13 : n%3 ? (n*5.47)%16 : -.35);
  const y = (n >> 3)*16 + (k >= 5 ? .42+(n*6.3526)%15 : n%4 ? (n*3.63)%16 : -.25);
  return [x,y,...c.map(step => step/8)].map(Math.fround);
}));
function reference() {
  const count = names.length*cases.length*patches;
  const input = Buffer.alloc(4+28*count);
  input.writeUInt32LE(0x01514648);
  let offset = 4;
  for (let layer=0; layer<names.length; ++layer) for (const chart of transforms)
    for (const coords of chart) {
      offset = input.writeUInt32LE(layer,offset);
      for (const x of coords) offset = input.writeFloatLE(x,offset);
    }
  assert.equal(offset,input.length);
  const dir = mkdtempSync(join(tmpdir(),"finish-"));
  try {
    const src = join(dir,"plan"), dst = join(dir,"reference");
    writeFileSync(src,input);
    execFileSync(process.env.GLASSWORKS || "build/glassworks",[src,dst]);
    const data = readFileSync(dst);
    assert.equal(data.length,count*16*16*3);
    return data;
  } finally { rmSync(dir,{recursive:true}); }
}
const data = reference();
const browser = await chromium.launch({
  executablePath:process.env.CHROME_BIN, timeout:120000, args:graphicsArgs("webgl2"),
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(240000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const url = new URL("/material-probe",base).href;
  await page.route(url, r => r.fulfill({contentType:"text/html",body:"<canvas></canvas>"}));
  await page.route("**/reference.bin", r => r.fulfill({contentType:"application/octet-stream",body:data}));
  await page.goto(url);
  const result = await page.evaluate(async ({names,transforms,inlay}) => {
    const [{grain},{weight},raw] = await Promise.all([
      import("/lantern/marquetry.js"), import("/lantern/ellipse.js"),
      fetch("/reference.bin").then(r => r.arrayBuffer()),
    ]);
    const reference = new Uint8Array(raw);
    const canvas = document.querySelector("canvas");
    canvas.width = canvas.height = 128;
    const gl = canvas.getContext("webgl2",{alpha:false,antialias:false});
    const program = gl.createProgram();
    function attach(type, text) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader,"#version 300 es\n"+text);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program,shader);
    }
    attach(gl.VERTEX_SHADER, "void main(){vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(2.*v-1.,0.,1.);}");
    attach(gl.FRAGMENT_SHADER,
      "precision highp float;\nprecision highp int;\nprecision highp sampler2DArray;\n" +
      "uniform sampler2DArray finishes,closeup,detail;uniform ivec3 inlaid;\nuniform sampler2D glass;\n" +
      "uniform int detailed;const int transom=10;\nuniform vec2 tiles[64],du,dv;\nout vec4 rgba;\n" +
      weight+"\n"+grain+"\n" +
      "void main(){ ivec2 tile=ivec2(gl_FragCoord.xy)/16;" +
      "vec2 d=mod(gl_FragCoord.xy,16.);" +
      "vec2 xy=tiles[tile.y*8+tile.x]+d.x*du+d.y*dv;" +
      "rgba=vec4(grain(xy/128.,du/128.,dv/128.,0),1.); }");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const loc = name => gl.getUniformLocation(program,name);
    const tex = gl.TEXTURE_2D_ARRAY;
    for (let i=0; i<3; ++i) {
      const w = 1024<<i;
      gl.uniform1i(loc(["finishes","closeup","detail"][i]),i);
      gl.activeTexture(gl.TEXTURE0+i);
      gl.bindTexture(tex,gl.createTexture());
      gl.texStorage3D(tex,i ? 1 : 11,gl.RGBA8,w,w,1);
      gl.texParameteri(tex,gl.TEXTURE_MIN_FILTER,i ? gl.NEAREST : gl.LINEAR_MIPMAP_LINEAR);
      const ext = gl.getExtension("EXT_texture_filter_anisotropic");
      if (ext && !i) gl.texParameterf(tex,ext.TEXTURE_MAX_ANISOTROPY_EXT,Math.min(16,gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    }
    gl.uniform1i(loc("glass"),3);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,1,1);
    gl.disable(gl.DITHER);
    const pixels = new Uint8Array(128*128*4);
    const results = [];
    let bytes = 0;
    for (const name of names) {
      const levels = inlay.includes(name) ? 3 : 2;
      for (let i=0; i<levels; ++i) {
        const src = await fetch("/lantern/"+name+["","-2x","-4x"][i]+".webp");
        const image = await createImageBitmap(await src.blob(),{premultiplyAlpha:"none",colorSpaceConversion:"none"});
        gl.activeTexture(gl.TEXTURE0+i);
        gl.texSubImage3D(tex,0,0,0,0,image.width,image.height,1,gl.RGBA,gl.UNSIGNED_BYTE,image);
        if (!i) gl.generateMipmap(tex);
        image.close();
      }
      const values = [];
      for (const tile of transforms) {
        gl.uniform2fv(loc("tiles[0]"),tile.flatMap(c => c.slice(0,2)));
        gl.uniform2fv(loc("du"),tile[0].slice(2,4));
        gl.uniform2fv(loc("dv"),tile[0].slice(4));
        const errors = [];
        for (let mode=0; mode<3; ++mode) {
          gl.uniform1i(loc("detailed"),Number(mode>0));
          gl.uniform3i(loc("inlaid"),mode===2 && levels===3 ? 0 : -1,-1,-1);
          gl.drawArrays(gl.TRIANGLES,0,3);
          gl.readPixels(0,0,128,128,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          if (gl.getError()) throw Error("Material readback failed");
          let squared = 0;
          for (let i=0; i<64;++i) for(let y=0;y<16;++y) for(let x=0;x<16;++x) {
            const p = ((16*(i>>3)+y)*128+16*(i%8)+x)*4;
            const j = bytes + ((i*16+y)*16+x)*3;
            for(let c=0;c<3;++c) squared += (reference[j+c]-pixels[p+c])**2;
          }
          errors.push(squared);
        }
        values.push(errors);
        bytes += 128*128*3;
      }
      results.push(values);
    }
    if (bytes !== reference.length) throw Error("Short sample set");
    return results;
  },{names,transforms,inlay});
  assert.deepEqual(errors,[]);
  const sum = rows => rows.reduce(([a,b,c],[x,y,z]) => [a+x,b+y,c+z],[0,0,0]);
  const close = result.map(samples => sum(samples.slice(0,closeViews)));
  const totals = cases.map((_,k) => sum(result.map(r => r[k])));
  console.log(JSON.stringify({pixels:names.length*imageSize*closeViews, close:Object.fromEntries(names.map((name,i) => [name,close[i]])),totals, combined:sum(close)}));
  const [low,fine,high] = sum(close);
  assert(fine < low*.5 && high < fine);
  for (const [index,[old,mid,now]] of close.entries()) {
    assert(mid < old, names[index] + " lost detail");
    if (inlay.includes(names[index])) assert(now < mid, names[index] + " lost inlay detail");
    else assert.equal(now,mid);
  }
  for (const [old,mid,now] of totals.slice(0,closeViews)) assert(mid < old && now < old);
  for (const [old,mid,now] of totals.slice(closeViews)) {
    assert.equal(old,mid);
    assert.equal(old,now);
  }
} finally {
  await browser.close();
}
