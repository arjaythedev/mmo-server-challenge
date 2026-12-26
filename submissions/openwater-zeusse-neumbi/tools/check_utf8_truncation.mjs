#!/usr/bin/env node
// Regression test: W.str (web/client/net.js) must never emit invalid
// UTF-8. The framing tested here is exactly W.str's: a u8 length prefix
// plus truncateUtf8(enc.encode(s), 255); net.js is also checked to
// delegate to truncateUtf8 so the tested path is the shipped path.
import { readFileSync } from 'node:fs';
import { truncateUtf8 } from '../web/client/utf8.js';

const netSrc = readFileSync(new URL('../web/client/net.js', import.meta.url), 'utf8');
if (!/truncateUtf8\(enc\.encode\(s\), 255\)/.test(netSrc)) {
  throw new Error('net.js W.str no longer delegates to truncateUtf8(enc.encode(s), 255)');
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true }); // throws on invalid UTF-8
const viaWStr = (s) => {
  const a = truncateUtf8(enc.encode(s), 255);
  return new Uint8Array([a.length, ...a]);
};

const cases = [
  ['4-byte emoji straddling 255 (CodeRabbit case)', '界'.repeat(84) + '😀'],
  ['4-byte emoji starting at 252', 'a'.repeat(252) + '😀' + 'x'.repeat(10)],
  ['4-byte emoji starting at 255', 'a'.repeat(255) + '😀'],
  ['3-byte CJK starting at 253', 'a'.repeat(253) + '界'],
  ['3-byte CJK starting at 254', 'a'.repeat(254) + '界'],
  ['3-byte CJK starting at 255', 'a'.repeat(255) + '界'],
  ['2-byte accent starting at 254', 'a'.repeat(254) + 'é'],
  ['2-byte accent starting at 255', 'a'.repeat(255) + 'é'],
  ['plain ASCII over limit', 'a'.repeat(300)],
  ['exactly at limit', 'a'.repeat(255)],
  ['short emoji untouched', 'hi 😀'],
];
for (const [name, s] of cases) {
  const framed = viaWStr(s);
  if (framed[0] > 255) throw new Error(`${name}: length prefix ${framed[0]} > 255`);
  const payload = framed.slice(1);
  if (payload.length !== framed[0]) throw new Error(`${name}: prefix/payload mismatch`);
  const roundTripped = enc.encode(dec.decode(payload)); // fatal decode: throws if invalid
  if (roundTripped.length !== payload.length || roundTripped.some((b, i) => b !== payload[i])) {
    throw new Error(`${name}: payload does not round-trip`);
  }
  console.log(`PASS ${name}: ${payload.length} bytes`);
}
console.log('utf8 truncation: all cases pass');
