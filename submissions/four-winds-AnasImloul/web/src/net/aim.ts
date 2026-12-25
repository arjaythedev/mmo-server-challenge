// Angles on the wire: a u8 in 256ths of a turn, 0 along +x and 64 along +y (docs/FOUR-WINDS-PROTOCOL.md).

const TURN = Math.PI * 2;

/** Radians to the wire's byte. */
export const aimByte = (angle: number): number => Math.round((angle / TURN) * 256) & 255;

/** The wire's byte to radians, in [0, 2π). */
export const aimAngle = (b: number): number => ((b & 255) / 256) * TURN;

/** A distance in units as the wire's byte, 0 to 255. */
export const distByte = (d: number): number => Math.max(0, Math.min(255, Math.round(d)));
