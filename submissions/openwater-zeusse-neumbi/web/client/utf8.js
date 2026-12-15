// UTF-8-safe byte truncation for length-prefixed protocol strings.
// Dependency-free so `tools/check_utf8_truncation.mjs` can test it in node.

// Truncate `a` to at most `maxBytes` without splitting a multi-byte
// character: when the first excluded byte is a continuation byte
// (10xxxxxx), step back to that character's lead byte and drop the
// whole character. Slicing mid-character would produce invalid UTF-8,
// which the server rejects by disconnecting the session.
export function truncateUtf8(a, maxBytes = 255) {
  if (a.length <= maxBytes) return a;
  let end = maxBytes;
  while (end > 0 && (a[end] & 0xC0) === 0x80) end--;
  return a.slice(0, end);
}
