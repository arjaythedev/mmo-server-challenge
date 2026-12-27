// What drawing looks like to the rest of the client: a Painter is the narrow set of 2D calls the features make. With
// Canvas 2D it is the canvas's own context, so it costs nothing; another renderer would be written here, behind it.

export type Painter = Pick<CanvasRenderingContext2D,
  | 'save' | 'restore' | 'translate' | 'scale' | 'rotate' | 'setTransform' | 'getTransform'
  | 'globalAlpha' | 'globalCompositeOperation' | 'imageSmoothingEnabled'
  | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap' | 'createLinearGradient' | 'createRadialGradient'
  | 'fillRect' | 'strokeRect' | 'clearRect' | 'drawImage'
  | 'beginPath' | 'closePath' | 'moveTo' | 'lineTo' | 'arc' | 'ellipse' | 'rect' | 'fill' | 'stroke' | 'clip'
  | 'font' | 'textAlign' | 'textBaseline' | 'fillText' | 'measureText'
  | 'getImageData' | 'putImageData' | 'createImageData'>;

/** The Painter for a canvas on the page. */
export const painterOf = (canvas: HTMLCanvasElement, settings?: CanvasRenderingContext2DSettings): Painter => canvas.getContext('2d', settings)!;

/** An offscreen canvas of w x h px to draw a cache into, with its Painter. */
export function offscreen(w: number, h: number, settings?: CanvasRenderingContext2DSettings): { canvas: HTMLCanvasElement; g: Painter } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return { canvas, g: painterOf(canvas, settings) };
}
