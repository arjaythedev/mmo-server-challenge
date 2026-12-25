// The four ways a walker faces (0 down, 1 left, 2 right, 3 up, as in world/shapes.ts FACINGS).

/** The angle each facing looks along. */
export const ANGLE = [Math.PI / 2, Math.PI, 0, -Math.PI / 2];

/** The facing for a direction of travel. */
export const facingOf = (dx: number, dy: number): number => (Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 1 : 2) : dy < 0 ? 3 : 0);
