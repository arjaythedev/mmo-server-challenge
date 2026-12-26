import createBuild from "./engine.js";

export async function openBuild() {
  const [engine, response] = await Promise.all([
    createBuild(), fetch(new URL("hellboat.grp.gz", import.meta.url)),
  ]);
  if (!response.ok) throw Error("The Hellboat map could not be loaded.");
  const group = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  engine.FS.writeFile("hellboat.grp", new Uint8Array(group));
  const sectors = engine._packet_boot();
  if (!sectors) throw Error("Build could not open the Hellboat.");
  let lastX, lastY, lastEye, lastAngle, lastHorizon, frame;
  return {
    sectors,
    draw(x, y, eye, yaw, horizon = 0) {
      x = Math.round(x);
      y = Math.round(y);
      eye = Math.round(eye);
      const angle = Math.round(yaw * 2048 / (2*Math.PI)) - 512;
      if (x !== lastX || y !== lastY || eye !== lastEye || angle !== lastAngle || horizon !== lastHorizon) {
        const address = engine._packet_frame(x, y, eye, angle, horizon);
        frame = address ? new Uint32Array(engine.HEAPU8.buffer, address, 640*400) : null;
        lastX = x;
        lastY = y;
        lastEye = eye;
        lastAngle = angle;
        lastHorizon = horizon;
      }
      return frame;
    },
  };
}
