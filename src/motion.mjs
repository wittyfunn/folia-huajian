// Easing and small numeric helpers. Motion in 花笺 is a function of song time:
// these turn "seconds since something began" into eased progress.

export const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};
/** Progress of `t` through `[start, start + duration]`, 0..1. */
export const progress = (t, start, duration) => clamp((t - start) / Math.max(1e-6, duration));

export const easeOutCubic = (t) => 1 - (1 - t) ** 3;
export const easeInCubic = (t) => t * t * t;
export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));
const EXP10_NORM = 1 / (1 - 2 ** -10);
/** Normalized exponential shutter snap: 0 -> 1 monotonically, razor-sharp dead stop at 1, 0% overshoot. */
export const easeShutter = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : (1 - 2 ** (-10 * t)) * EXP10_NORM);
export const easeOutQuint = (t) => 1 - (1 - t) ** 5;
export const easeOutQuart = (t) => 1 - (1 - clamp(t)) ** 4;
export const smootherstep = (t) => {
  const c = clamp(t);
  return clamp(c * c * c * (c * (c * 6 - 15) + 10));
};
/** Official Hanabi septic S-curve: zero velocity, acceleration & jerk at both 0 and 1. */
export const easeSeptic = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return clamp((p ** 4) * (35 + p * (-84 + p * (70 - 20 * p))));
};
/** Integral of easeSeptic over [0, t] (0 -> 0.5 across 0..1), used for smooth world spin cruise. */
export const easeSepticIntegral = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 0.5;
  return (p ** 5) * (7 + p * (-14 + p * (10 - 2.5 * p)));
};
const swingPrimitive = (u) => {
  const u2 = u * u;
  const u3 = u2 * u;
  const u5 = u3 * u2;
  const u7 = u5 * u2;
  const u9 = u7 * u2;
  return u - (4 / 3) * u3 + (6 / 5) * u5 - (4 / 7) * u7 + (1 / 9) * u9;
};
const SWING_NORM = swingPrimitive(1);
/** Official Hanabi (1-u^2)^4 dome-velocity swing curve: dead-still ends, explosive mid-whip, 0% overshoot. */
export const easeSwing = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return clamp(0.5 + swingPrimitive(2 * p - 1) / (2 * SWING_NORM));
};
/** Official Hanabi inertia-carry launch curve: accelerates smoothly to constant velocity 2 past p = 1 without braking. */
export const launchCurve = (p) => {
  if (p <= 0) return 0;
  if (p >= 1) return 1 + 2 * (p - 1);
  return (p ** 3) * (2 - p);
};
/** High-visibility unbraked cinema inertia launch curve (C1 zero initial velocity, p=0.5 reaches 0.375, constant slope 1.5 past p=1). */
export const boldLaunch = (p) => {
  if (p <= 0) return 0;
  if (p >= 1) return 1 + 1.5 * (p - 1);
  return p * p * (1.5 - 0.5 * p);
};
/** C2 zero-initial-acceleration thunderous focal slam curve (0% overshoot, p=0.25 -> 0.453, p=0.50 -> 0.869, p=1 -> 1.000). */
export const silkSlam = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return smootherstep(1 - (1 - p) ** 1.85);
};
/** Official Diorama Unity-style critically-damped 1D SmoothDamp with continuous velocity inheritance. */
export const smoothDamp = (current, target, velocity, smoothTime, dt) => {
  const step = Math.max(0, dt);
  if (step <= 0) return { value: current, velocity };
  const tau = Math.max(0.0001, smoothTime);
  const omega = 2 / tau;
  const x = omega * step;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * step;
  return {
    value: target + (change + temp) * exp,
    velocity: (velocity - omega * temp) * exp,
  };
};
export const easeOutBack = (t, overshoot = 1.5) => 1 + (overshoot + 1) * (t - 1) ** 3 + overshoot * (t - 1) ** 2;
/** 0 → 1 → 0 over t in 0..1, a soft hump. */
export const bump = (t) => (t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t));

const SILK_K = 5.6;
const SILK_NORM = 1 / (1 - (1 + SILK_K) * Math.exp(-SILK_K));
/** Over-damped liquid glide over t in 0..1: soft launch, brisk glide, long silk brake, zero overshoot. */
export const silkOut = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return (1 - (1 + SILK_K * p) * Math.exp(-SILK_K * p)) * SILK_NORM;
};

/** C1-continuous cosine bell 0 → 1 → 0 over t in 0..1 (zero slope at start, peak, and end). */
export const cosineBell = (t) => (t <= 0 || t >= 1 ? 0 : 0.5 - 0.5 * Math.cos(Math.PI * 2 * t));

/**
 * C1-continuous gossamer mist reveal 0 → 1 over t in 0..1:
 * zero initial velocity (imperceptible emergence from alpha = 0),
 * gentle mist rise (15% → ~0.10, 35% → ~0.35, 65% → ~0.77, 100% → 1.00),
 * and zero terminal velocity (0% overshoot, 0 step jumps).
 */
export const softReveal = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return Math.sin(p * Math.PI * 0.5) ** 1.45;
};

/** Dual-frequency optical shimmer wave 0 → peak → 0 over u in 0..1 (drives halation/tint only, never XY). */
export const shimmerWave = (u) => {
  if (u <= 0 || u >= 1) return 0;
  const primary = Math.sin(Math.PI * u);
  const harmonic = Math.sin(Math.PI * (2 * u - 0.24));
  return primary * (0.64 + 0.36 * harmonic * harmonic);
};

/** Moves `current` toward `target` with time constant `tau` seconds, independent of frame rate. */
export const damp = (current, target, tau, dt) => (tau <= 0 ? target : target + (current - target) * Math.exp(-Math.max(0, dt) / tau));

/** Positive modulo, for wrapping particle fields. */
export const wrap = (value, size) => ((value % size) + size) % size;
