/**
 * Global simulation constants. Everything in the shared sim is metric (meters, seconds, radians)
 * with three.js conventions: +Y up, yaw 0 faces -Z, forward = (-sin(yaw), 0, -cos(yaw)).
 * Source/CS values are converted with UNITS_PER_METER (1 Hammer unit = 1 inch).
 */
export const TICK_RATE = 128;
export const TICK_DT = 1 / TICK_RATE;
export const TICK_MS = 1000 / TICK_RATE;

export const UNITS_PER_METER = 39.37;
export const u2m = (units: number): number => units / UNITS_PER_METER;
export const m2u = (meters: number): number => meters * UNITS_PER_METER;

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

/** Bumped whenever the binary wire format changes incompatibly. */
export const PROTOCOL_VERSION = 2;

/** How many past user commands each input packet repeats (loss resilience). */
export const INPUT_REDUNDANCY = 3;

/** Remote entity interpolation buffer in ticks (8 ticks @ 128 Hz = 62.5 ms). */
export const INTERP_TICKS = 8;

/** Max lag-compensation rewind window (ms & ticks). */
export const MAX_REWIND_MS = 250;
export const MAX_REWIND_TICKS = Math.round((MAX_REWIND_MS / 1000) * TICK_RATE);

