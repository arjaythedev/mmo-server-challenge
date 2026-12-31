// The stock bridge serves gzip files verbatim. Verify the packed
// renderer before the browser treats any of its bytes as JavaScript.
export async function inflate(url, integrity) {
  const response = await fetch(url, {mode: "same-origin", integrity});
  if (!response.ok) throw Error(`${url.pathname} returned ${response.status}`);
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip")));
}
