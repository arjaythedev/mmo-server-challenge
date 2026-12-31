// A crossing briefly needs both cameras. After the door closes, the
// previous view can let go of its full-size color and depth buffers.
// A portal may have put that same canvas back on screen in the meantime.
function release(canvas) {
  if (canvas.width <= 640) return;
  canvas.width = 1;
  canvas.height = 1;
}

export function hideLayer(canvas, park = release) {
  if (canvas.hidden) return;
  canvas.hidden = true;
  setTimeout(() => {
    if (canvas.hidden && canvas.isConnected) park(canvas);
  }, 350);
}
