// The motion vocabulary: how a character comes in, how it moves while it is
// sung, and how it leaves. Every function writes a transform in em units (a
// fraction of the character's own size) so the same motion reads the same at
// any size, and every motion is a pure function of progress, so it is exact at
// any moment of a seek or an export.
//
// Dual-Engine Zero-Jitter Architecture (v1.3.0):
// - Engine B (Montage Shutter, `shutter`): razor-clean exponential deceleration
//   to a dead-stop typographic lock (0% overshoot, 0% oscillation), rock-still
//   coordinates during singing with crisp optical shutter spotlight, and 3-layer
//   Z-axis depth recession.
// - Engine A (Anamorphic Silk, `silk`): over-damped liquid silk glides, locked
//   baselines during singing with single-peak cosine optical breath & dual-freq
//   shimmer halation, paired with critically-damped axial dolly breath.
// - Slow / Calm (`gentle`, `lyrical`, `plan.calm`): serene poetic fades, ink,
//   and gentle drifts, completely isolated from fast-song rails, sweeps or dolly.

import { boldLaunch, bump, clamp, cosineBell, damp, easeInCubic, easeInOutCubic, easeOutCubic, easeOutExpo, easeOutQuart, easeSeptic, easeShutter, easeSwing, launchCurve, lerp, progress, shimmerWave, silkOut, silkSlam, smootherstep, smoothstep, softReveal } from './motion.mjs';
import { hash01 } from './random.mjs';
import { CERTIFIED_TRANS_SPECS, CONTAINER_OWNED_OUTS, DIORAMA_FOCAL, projectDiorama25D, resolveOverviewFlightBridge, sampleOverviewFlight } from './fusion.mjs';

export const isSnapLockIn = (transIn) => transIn === 'razorSnapIn' || transIn === 'opticalSnapIn' || transIn === 'shutterBlackoutIn';

const sat = (x) => clamp(x);
const easeInQuad = (t) => t * t;

export const FAST_STYLES = ['auto', 'shutter', 'silk'];
export const normalizeFastStyle = (value) => (value === 'shutter' || value === 'silk' ? value : 'auto');

/**
 * Resolves which fast-song engine ('shutter' | 'silk' | null) drives a passage:
 * - `calm` songs and `gentle` (静) / `lyrical` (抒) slow passages ALWAYS return `null`.
 * - `'shutter'`: all fast passages (`dramatic` 烈 & `punchy` 燃) route to Montage Shutter (Engine B v2).
 * - `'silk'`: all fast passages (`dramatic` 烈 & `punchy` 燃) route to Anamorphic Silk (Engine A v2).
 * - `'auto'`: `dramatic` (烈) or dense rap `world` (浮名) passages route to `'shutter'`;
 *   melodic `punchy` (燃, non-`world`) passages route to `'silk'`.
 */
export const resolveFastEngine = ({ calm = false, temperament, layout = null, pace = null, fastStyle = 'auto' } = {}) => {
  if (calm || (temperament !== 'dramatic' && temperament !== 'punchy')) return null;
  const style = normalizeFastStyle(fastStyle);
  if (style === 'shutter') return 'shutter';
  if (style === 'silk') return 'silk';
  if (temperament === 'dramatic' || layout === 'world' || pace === 'rap') return 'shutter';
  return 'silk';
};

export const shotEngineOf = (shot) => {
  if (!shot || shot.calm) return null;
  if (shot.fastEngine === 'shutter' || shot.fastEngine === 'silk') return shot.fastEngine;
  if (shot.fastEngine === null && Object.hasOwn(shot, 'fastEngine')) return null;
  return resolveFastEngine({
    calm: Boolean(shot.calm),
    temperament: shot.temperament,
    layout: shot.layout ?? null,
    pace: shot.pace ?? null,
    fastStyle: shot.fastStyle ?? 'auto',
  });
};

/** Whether a shot runs in Engine B v2 (Montage Shutter). */
export const isShutterShot = (shot) => shotEngineOf(shot) === 'shutter';
/** Whether a shot runs in Engine A v2 (Anamorphic Silk). */
export const isSilkShot = (shot) => shotEngineOf(shot) === 'silk';

export const blank = () => ({ dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, skew: 0, alpha: 1, glow: 0, blur: 0, rgb: 0, scramble: 0, ghost: 0, tint: 0 });

const reset = (o) => {
  o.dx = 0; o.dy = 0; o.sx = 1; o.sy = 1; o.rot = 0; o.skew = 0; o.alpha = 1;
  o.glow = 0; o.blur = 0; o.rgb = 0; o.scramble = 0; o.ghost = 0; o.tint = 0;
  return o;
};
const scale = (o, s) => {
  o.sx *= s;
  o.sy *= s;
};

/*
 * ENTER: p is 0..1 through the entrance. `g` carries per-glyph randoms (r1..r3),
 * the shot's travel direction (dirX, dirY), the vector to the block center in em
 * (cx, cy) and the song time (t). Every curve is strictly monotonic (0% overshoot,
 * 0% damped wobble, 0 RGB split, 0 scramble) and lands identically on reset at p = 1.
 */
export const ENTER = {
  // ---- gentle: for quiet and sad passages (gossamer ink & mist emergence)
  fade: { dur: 1.12, fn(p, g, o) {
    o.alpha = softReveal(p);
    o.blur = (1 - p) ** 1.5 * 0.64;
    o.glow = 0.34 * (1 - p) ** 1.4;
  } },
  ink: { dur: 1.18, fn(p, g, o) {
    const e = easeOutCubic(p);
    o.alpha = softReveal(p);
    o.blur = (1 - p) ** 1.4 * 0.82;
    scale(o, 1.055 - 0.055 * e);
    o.glow = 0.5 * (1 - e);
  } },
  drift: { dur: 1.08, fn(p, g, o) {
    const e = easeOutCubic(p);
    o.dy = 0.42 * (1 - e);
    o.dx = (g.r1 - 0.5) * 0.14 * (1 - e);
    o.blur = (1 - p) ** 1.6 * 0.72;
    o.alpha = softReveal(p);
  } },
  rain: { dur: 1.05, fn(p, g, o) {
    const e = easeOutCubic(p);
    o.dy = -0.56 * (1 - e);
    o.sy = 1 + 0.08 * (1 - e);
    o.sx = 1 - 0.03 * (1 - e);
    o.blur = 0.58 * (1 - p) ** 1.35;
    o.alpha = softReveal(p);
  } },
  focus: { dur: 1.08, fn(p, g, o) {
    const e = silkOut(p);
    scale(o, 1.16 - 0.16 * e);
    o.blur = (1 - p) ** 1.25 * 0.82;
    o.alpha = softReveal(p);
  } },
  gather: { dur: 1.18, fn(p, g, o) {
    const e = easeOutQuart(p);
    o.dx = -clamp(g.cx, -1.6, 1.6) * 0.44 * (1 - e);
    o.dy = -clamp(g.cy, -1.2, 1.2) * 0.24 * (1 - e);
    o.blur = 0.66 * (1 - e);
    o.alpha = softReveal(p);
  } },
  float: { dur: 1.10, fn(p, g, o) {
    const e = easeOutCubic(p);
    o.dy = 0.36 * (1 - e);
    o.rot = (g.r1 - 0.5) * 0.12 * (1 - e);
    o.dx = (g.r2 - 0.5) * 0.12 * (1 - e);
    o.blur = 0.54 * (1 - p) ** 1.35;
    o.alpha = softReveal(p);
  } },

  // ---- lyrical: smooth monotonic editorial arrivals with soft mist fade-in
  rise: { dur: 0.80, fn(p, g, o) {
    const rem = 1 - silkOut(p);
    o.dy = 0.48 * rem;
    o.sy = 1 + 0.05 * rem;
    o.blur = 0.44 * (1 - p) ** 1.4;
    o.alpha = softReveal(p);
  } },
  slide: { dur: 0.76, fn(p, g, o) {
    const rem = 1 - silkOut(p);
    o.dx = -0.74 * g.dirX * rem;
    o.dy = -0.62 * g.dirY * rem;
    o.sx = 1 + 0.08 * rem * Math.abs(g.dirX);
    o.sy = 1 + 0.06 * rem * Math.abs(g.dirY);
    o.skew = -0.07 * rem * Math.sign(g.dirX || 1);
    o.ghost = 0.28 * rem ** 2.6;
    o.blur = 0.44 * rem ** 1.35;
    o.alpha = softReveal(p);
  } },
  flip: { dur: 0.78, fn(p, g, o) {
    const e = silkOut(p);
    const rem = 1 - e;
    o.sx = 0.86 + 0.14 * e;
    o.dy = 0.26 * rem;
    o.blur = 0.46 * rem ** 1.3;
    o.alpha = softReveal(p);
  } },
  wave: { dur: 0.84, fn(p, g, o) {
    const rem = 1 - silkOut(p);
    o.dy = 0.42 * rem;
    o.dx = -0.2 * (g.dirX || 1) * rem;
    o.rot = 0.05 * (g.r1 - 0.5) * rem;
    o.blur = 0.44 * rem ** 1.35;
    o.alpha = softReveal(p);
  } },
  zoom: { dur: 0.78, fn(p, g, o) {
    const rem = 1 - silkOut(p);
    scale(o, 1 + 0.18 * rem);
    o.dx = -clamp(g.cx, -1.5, 1.5) * 0.18 * rem;
    o.dy = -clamp(g.cy, -1.1, 1.1) * 0.16 * rem;
    o.blur = 0.62 * (1 - p) ** 1.35;
    o.alpha = softReveal(p);
  } },
  stretch: { dur: 0.76, fn(p, g, o) {
    const rem = 1 - silkOut(p);
    o.sx = 1 + 0.12 * rem;
    o.dx = -0.56 * rem * g.dirX;
    o.dy = -0.46 * rem * g.dirY;
    o.ghost = 0.26 * rem ** 2.6;
    o.blur = 0.42 * rem ** 1.3;
    o.alpha = softReveal(p);
  } },
  spiral: { dur: 0.84, fn(p, g, o) {
    const e = silkOut(p);
    const rem = 1 - e;
    o.dx = (g.r1 - 0.5) * 0.46 * rem;
    o.dy = 0.36 * rem;
    o.rot = (g.r2 - 0.5) * 0.08 * rem;
    scale(o, 0.92 + 0.08 * e);
    o.blur = 0.48 * rem ** 1.3;
    o.alpha = softReveal(p);
  } },

  // ---- Engine B v2 (Montage Shutter): crisp coordinate lock + soft C1 mist alpha reveal
  shutterCut: { dur: 0.34, fn(p, g, o) {
    const rem = 1 - easeShutter(p);
    o.dx = -0.54 * g.dirX * rem;
    o.dy = -0.38 * g.dirY * rem;
    scale(o, 1 + 0.035 * rem);
    o.blur = 0.34 * rem ** 1.4;
    o.ghost = rem ** 3 * 0.34;
    o.alpha = softReveal(p);
  } },
  shutterFocus: { dur: 0.35, fn(p, g, o) {
    const rem = 1 - easeShutter(p);
    scale(o, 1 + 0.14 * rem);
    o.dx = -clamp(g.cx, -1.4, 1.4) * 0.14 * rem;
    o.dy = -clamp(g.cy, -1.0, 1.0) * 0.11 * rem;
    o.blur = 0.46 * rem ** 1.35;
    o.glow = 0.28 * rem * rem;
    o.alpha = softReveal(p);
  } },
  shutterRise: { dur: 0.34, fn(p, g, o) {
    const rem = 1 - easeShutter(p);
    o.dy = 0.38 * rem;
    scale(o, 1 + 0.03 * rem);
    o.blur = 0.32 * rem ** 1.4;
    o.alpha = softReveal(p);
  } },
  shutterGather: { dur: 0.36, fn(p, g, o) {
    const rem = 1 - easeShutter(p);
    o.dx = -clamp(g.cx, -1.5, 1.5) * 0.24 * rem;
    o.dy = -clamp(g.cy, -1.0, 1.0) * 0.11 * rem;
    o.blur = 0.36 * rem ** 1.4;
    o.alpha = softReveal(p);
  } },
  shutterDrop: { dur: 0.32, fn(p, g, o) {
    const rem = 1 - easeShutter(p);
    o.dy = -0.34 * rem;
    scale(o, 1 + 0.07 * rem);
    o.glow = 0.28 * rem * rem;
    o.blur = 0.3 * rem ** 1.4;
    o.alpha = softReveal(p);
  } },
  shutterBlade: { dur: 0.32, fn(p, g, o) {
    const rem = 1 - easeShutter(p);
    const dir = g.dirX || 1;
    o.dx = -0.48 * dir * rem;
    o.skew = -0.08 * Math.sign(dir) * rem;
    o.blur = 0.3 * rem ** 1.4;
    o.ghost = rem ** 3 * 0.28;
    o.alpha = softReveal(p);
  } },

  // ---- Engine A v2 (Anamorphic Silk): over-damped liquid glides + gossamer mist reveal
  silkGlide: { dur: 0.78, fn(p, g, o) {
    const e = silkOut(p);
    const rem = 1 - e;
    o.dx = -0.68 * g.dirX * rem;
    o.dy = -0.54 * g.dirY * rem;
    o.sx = 1 + 0.08 * rem * Math.abs(g.dirX || 1);
    o.skew = -0.05 * rem * Math.sign(g.dirX || 1);
    o.blur = 0.56 * (1 - p) ** 1.4;
    o.glow = 0.46 * rem;
    o.alpha = softReveal(p);
  } },
  anamorphicRise: { dur: 0.80, fn(p, g, o) {
    const e = silkOut(p);
    const rem = 1 - e;
    o.dy = 0.44 * rem;
    scale(o, 1.05 - 0.05 * e);
    o.blur = 0.58 * (1 - p) ** 1.45;
    o.glow = 0.4 * rem;
    o.alpha = softReveal(p);
  } },
  opticalPull: { dur: 0.82, fn(p, g, o) {
    const e = silkOut(p);
    const rem = 1 - e;
    scale(o, 1.14 - 0.14 * e);
    o.dx = -clamp(g.cx, -1.5, 1.5) * 0.18 * rem;
    o.dy = -clamp(g.cy, -1.1, 1.1) * 0.13 * rem;
    o.blur = 0.76 * rem ** 1.25;
    o.glow = 0.48 * rem ** 1.5;
    o.alpha = softReveal(p);
  } },
  velvetSweep: { dur: 0.76, fn(p, g, o) {
    const e = silkOut(p);
    const rem = 1 - e;
    const dir = g.dirX || (g.r1 < 0.5 ? 1 : -1);
    o.dx = -0.56 * dir * rem;
    o.dy = 0.16 * rem;
    o.skew = -0.055 * dir * rem;
    o.blur = 0.5 * (1 - p) ** 1.35;
    o.glow = 0.42 * rem;
    o.alpha = softReveal(p);
  } },
  curtainLift: { dur: 0.82, fn(p, g, o) {
    const e = silkOut(p);
    const rem = 1 - e;
    o.dx = -clamp(g.cx, -1.4, 1.4) * 0.26 * rem;
    o.dy = 0.3 * rem;
    o.sx = 1 + 0.06 * rem;
    o.blur = 0.54 * rem ** 1.3;
    o.glow = 0.34 * rem;
    o.alpha = softReveal(p);
  } },
  prismFocus: { dur: 0.76, fn(p, g, o) {
    const e = silkOut(p);
    const rem = 1 - e;
    o.dy = 0.22 * rem;
    scale(o, 0.955 + 0.045 * e);
    o.blur = 0.62 * rem ** 1.25;
    o.glow = 0.52 * rem ** 1.4;
    o.tint = 0.28 * rem ** 1.5;
    o.alpha = softReveal(p);
  } },

  // ---- Legacy punchy aliases sanitized to strictly monotonic zero-overshoot / soft-reveal arrivals
  pop: { dur: 0.35, fn(p, g, o) { ENTER.shutterFocus.fn(p, g, o); } },
  drop: { dur: 0.32, fn(p, g, o) { ENTER.shutterDrop.fn(p, g, o); } },
  stamp: { dur: 0.35, fn(p, g, o) { ENTER.shutterFocus.fn(p, g, o); } },
  burst: { dur: 0.36, fn(p, g, o) { ENTER.shutterGather.fn(p, g, o); } },
  elastic: { dur: 0.34, fn(p, g, o) { ENTER.shutterCut.fn(p, g, o); } },
  scramble: { dur: 0.32, fn(p, g, o) { ENTER.shutterBlade.fn(p, g, o); } },
  glitch: { dur: 0.32, fn(p, g, o) { ENTER.shutterBlade.fn(p, g, o); } },
};

/* SING: s is seconds since the character's own time, d its duration.
 * - Engine B (`shutter`, `shutterAccent`, `flash`, `color`): strictly dx=0, dy=0, rot=0, sx=1, sy=1.
 * - Engine A (`shimmer`, `tidal`, `pulseGlow`, `silkColor`, `swell`): strictly dx=0, dy=0, rot=0 + smooth single-peak cosine breath. */
export const SING = {
  none: () => {},
  glow(s, d, o) {
    const hold = Math.max(d, 0.25);
    const env = sat(s / 0.08) * (1 - sat((s - hold) / 0.5));
    o.glow += env * 0.9;
    scale(o, 1 + 0.04 * env);
  },
  breath(s, d, o) {
    const env = Math.sin(Math.PI * sat(s / 0.72));
    scale(o, 1 + 0.04 * env);
    o.glow += 0.45 * env;
    o.dy -= 0.032 * env;
  },
  ripple(s, d, o) {
    const env = Math.sin(Math.PI * sat(s / 0.48));
    o.dy -= 0.08 * env;
    o.glow += 0.4 * env;
  },
  swell(s, d, o) {
    const hold = Math.max(d, 0.2);
    if (s <= 0 || s >= hold + 0.44) return;
    const rise = 0.5 - 0.5 * Math.cos(Math.PI * sat(s / 0.14));
    const fall = 0.5 + 0.5 * Math.cos(Math.PI * sat((s - hold) / 0.44));
    const env = rise * fall;
    scale(o, 1 + 0.042 * env);
    o.glow += 0.6 * env;
  },

  // ---- Engine B v2 (Montage Shutter): razor-sharp optical spotlight, 0.0px displacement & 1.0x scale
  shutter(s, d, o) {
    const hold = Math.max(d, 0.16);
    const env = easeShutter(sat(s / 0.035)) * (1 - sat((s - hold) / 0.2));
    o.glow += 0.68 * env;
    o.tint = Math.max(o.tint, 0.18 * env);
  },
  shutterAccent(s, d, o) {
    const hold = Math.max(d, 0.18);
    const env = easeShutter(sat(s / 0.035)) * (1 - sat((s - hold) / 0.24));
    o.tint = Math.max(o.tint, 0.88 * env);
    o.glow += 0.58 * env;
  },
  flash(s, d, o) {
    o.glow += 0.76 * Math.exp(-s / 0.16) * easeShutter(sat(s / 0.025));
  },
  color(s, d, o) {
    // Flashes accent while sung and fades back after: locked 1.0x scale so shutter baselines stay rock-still.
    o.tint = sat(s / 0.1) * (1 - sat((s - Math.max(d, 0.2)) / 0.6));
    o.glow += 0.38 * Math.exp(-s / 0.38);
  },

  // ---- Engine A v2 (Anamorphic Silk): dual-frequency halation & single-peak cosine breath, 0.0px XY/rot
  shimmer(s, d, o) {
    const span = Math.max(d, 0.22);
    if (s <= 0 || s >= span + 0.36) return;
    const u = sat(s / span);
    const bell = cosineBell(sat(s / (span + 0.18)));
    const wave = shimmerWave(u);
    const tail = 1 - sat((s - span) / 0.36);
    scale(o, 1 + 0.042 * bell);
    o.glow += (0.52 * bell + 0.44 * wave) * tail;
    o.tint = Math.max(o.tint, (0.38 * bell + 0.46 * wave) * tail);
  },
  tidal(s, d, o) {
    const hold = Math.max(d, 0.24);
    if (s <= 0 || s >= hold + 0.48) return;
    const rise = 0.5 - 0.5 * Math.cos(Math.PI * sat(s / Math.min(0.16, hold * 0.5)));
    const fall = 0.5 + 0.5 * Math.cos(Math.PI * sat((s - hold) / 0.48));
    const env = rise * fall;
    const wave = shimmerWave(sat(s / (hold + 0.16)));
    scale(o, 1 + 0.038 * env);
    o.glow += 0.64 * env + 0.28 * wave;
    o.tint = Math.max(o.tint, 0.52 * env + 0.26 * wave);
  },
  pulseGlow(s, d, o) {
    const span = Math.max(d, 0.2) + 0.28;
    if (s <= 0 || s >= span) return;
    const rise = 0.5 - 0.5 * Math.cos(Math.PI * sat(s / 0.09));
    const holdEdge = Math.max(0.09, d * 0.65);
    const fall = 0.5 + 0.5 * Math.cos(Math.PI * sat((s - holdEdge) / Math.max(0.18, span - holdEdge)));
    const env = rise * fall;
    scale(o, 1 + 0.044 * env);
    o.glow += 0.86 * env;
    o.tint = Math.max(o.tint, 0.34 * env);
  },
  silkColor(s, d, o) {
    const hold = Math.max(d, 0.2);
    if (s <= 0 || s >= hold + 0.6) return;
    const env = sat(s / 0.1) * (1 - sat((s - hold) / 0.6));
    o.tint = Math.max(o.tint, env);
    const rise = 0.5 - 0.5 * Math.cos(Math.PI * sat(s / 0.11));
    const fall = 0.5 + 0.5 * Math.cos(Math.PI * sat((s - hold * 0.7) / 0.45));
    scale(o, 1 + 0.042 * rise * fall);
    o.glow += 0.54 * env;
  },

  // ---- Legacy high-energy SING keys remapped to zero-displacement optical focus
  bounce(s, d, o) { SING.shutter(s, d, o); },
  jump(s, d, o) { SING.shutterAccent(s, d, o); },
  shake(s, d, o) { SING.shutter(s, d, o); },
};

/* EXIT: p is 0..1 through the exit (all strictly monotonic, flicker-free). */
export const EXIT = {
  // gentle
  fade: { dur: 0.9, fn(p, g, o) {
    o.alpha *= (1 - p) ** 1.4;
    o.blur = Math.max(o.blur, 0.7 * p);
  } },
  driftUp: { dur: 0.9, fn(p, g, o) {
    o.dy -= 0.76 * easeInCubic(p);
    o.alpha *= 1 - p ** 1.4;
    o.blur = Math.max(o.blur, p);
  } },
  dissolve: { dur: 0.8, fn(p, g, o) {
    o.alpha *= (1 - p) ** 1.4;
    scale(o, 1 - 0.06 * easeOutCubic(p));
    o.dy -= 0.24 * easeInCubic(p);
    o.blur = Math.max(o.blur, 0.88 * p);
  } },
  sink: { dur: 1.0, fn(p, g, o) {
    o.dy += 0.58 * easeInCubic(p);
    o.sy *= 1 + 0.14 * p;
    o.alpha *= 1 - p;
    o.blur = Math.max(o.blur, 0.8 * p);
  } },

  // Engine B v2 (Montage Shutter Z-Parallax exits)
  depthRecede: { dur: 0.5, fn(p, g, o) {
    const e = easeInCubic(p);
    scale(o, 1 - 0.11 * easeOutCubic(p));
    o.dy += 0.18 * e;
    o.blur = Math.max(o.blur, 0.85 * p);
    o.alpha *= (1 - p) ** 1.4;
  } },
  shutterOut: { dur: 0.36, fn(p, g, o) {
    const e = easeInQuad(p);
    scale(o, 1 - 0.065 * e);
    o.blur = Math.max(o.blur, 0.65 * p);
    o.alpha *= (1 - e) ** 1.25;
  } },
  parallaxGlide: { dur: 0.42, fn(p, g, o) {
    const e = easeInCubic(p);
    o.dx += g.dirX * 0.55 * e;
    o.dy += g.dirY * 0.42 * e;
    scale(o, 1 - 0.085 * e);
    o.blur = Math.max(o.blur, 0.72 * p);
    o.alpha *= 1 - p ** 1.4;
  } },

  // Engine A v2 (Anamorphic Silk exits)
  silkSlide: { dur: 0.56, fn(p, g, o) {
    const e = easeInCubic(p);
    o.dx += g.dirX * 2.1 * e;
    o.dy += g.dirY * 1.7 * e;
    o.sx *= 1 + 0.14 * easeInQuad(p) * Math.abs(g.dirX || 1);
    o.skew -= 0.1 * easeInQuad(p) * Math.sign(g.dirX || 1);
    o.blur = Math.max(o.blur, 0.8 * p);
    o.alpha *= (1 - p) ** 1.45;
  } },
  anamorphicFade: { dur: 0.62, fn(p, g, o) {
    const e = easeInCubic(p);
    o.sx *= 1 + 0.12 * e;
    scale(o, 1 - 0.04 * e);
    o.blur = Math.max(o.blur, 0.95 * p);
    o.glow = Math.max(o.glow, 0.28 * Math.sin(Math.PI * p) * (1 - p));
    o.alpha *= (1 - p) ** 1.5;
  } },
  velvetDrift: { dur: 0.64, fn(p, g, o) {
    const e = easeInCubic(p);
    o.dy -= 0.95 * e;
    o.blur = Math.max(o.blur, 0.85 * p);
    o.alpha *= (1 - p) ** 1.4;
  } },

  // Lively & legacy keys sanitized to monotonic / flicker-free exits
  fall: { dur: 0.68, fn(p, g, o) {
    const e = easeInCubic(p);
    o.dy += 1.25 * e;
    scale(o, 1 - 0.08 * e);
    o.blur = Math.max(o.blur, 0.7 * p);
    o.alpha *= 1 - p ** 1.5;
  } },
  slide: { dur: 0.48, fn(p, g, o) {
    const e = easeInCubic(p);
    o.dx += g.dirX * 2.1 * e;
    o.dy += g.dirY * 1.7 * e;
    o.ghost = Math.max(o.ghost, 0.45 * e * e);
    o.blur = Math.max(o.blur, 0.6 * p);
    o.alpha *= (1 - p) ** 1.4;
  } },
  shrink: { dur: 0.48, fn(p, g, o) { EXIT.depthRecede.fn(p, g, o); } },
  zoomPast: { dur: 0.54, fn(p, g, o) {
    const e = easeInCubic(p);
    scale(o, 1 + 0.42 * e);
    o.dx -= clamp(g.cx, -1.6, 1.6) * 0.36 * e;
    o.dy -= clamp(g.cy, -1.2, 1.2) * 0.3 * e;
    o.blur = Math.max(o.blur, 0.92 * p);
    o.alpha *= (1 - p) ** 1.35;
  } },
  scatter: { dur: 0.48, fn(p, g, o) { EXIT.depthRecede.fn(p, g, o); } },
  ascend: { dur: 0.52, fn(p, g, o) {
    const e = easeInCubic(p);
    o.dy -= 0.95 * e;
    scale(o, 1 - 0.06 * e);
    o.blur = Math.max(o.blur, 0.75 * p);
    o.alpha *= (1 - p) ** 1.4;
  } },
  blink: { dur: 0.4, fn(p, g, o) { EXIT.shutterOut.fn(p, g, o); } },
};

/** The order characters move in: a rank per glyph (0 first). `random` is a seeded shuffle. */
export const ranks = (order, count, seed) => {
  const indexes = Array.from({ length: count }, (_, i) => i);
  if (order === 'reverse') return indexes.map((i) => count - 1 - i);
  if (order === 'center') {
    const mid = (count - 1) / 2;
    return indexes.map((i) => Math.round(Math.abs(i - mid) * 2) / 2);
  }
  if (order === 'edges') {
    const mid = (count - 1) / 2;
    return indexes.map((i) => Math.round((mid - Math.abs(i - mid)) * 2) / 2);
  }
  if (order === 'random') {
    const shuffled = [...indexes].sort((a, b) => hash01(seed, a, 77) - hash01(seed, b, 77));
    const rank = new Array(count);
    shuffled.forEach((glyph, position) => {
      rank[glyph] = position;
    });
    return rank;
  }
  return indexes;
};

/**
 * Entrance reading order: strictly forward reading order across all motions so opening words and
 * hero leads always emerge first (never tail-first reverse or center-out leaving the opening word blank).
 */
export const orderFor = () => 'forward';

/** Seconds between ranks, fitted so the last character lands within `window` seconds. */
export const fitStagger = (enter, maxRank, preferred, window) => {
  const duration = ENTER[enter]?.dur ?? 0.5;
  if (maxRank <= 0) return { stagger: 0, duration };
  const room = Math.max(0.02, window - duration);
  return { stagger: Math.min(preferred, room / maxRank), duration };
};

export const SHUTTER_TEMPERAMENTS = {
  dramatic: {
    enter: ['shutterFocus', 'shutterCut', 'shutterRise', 'shutterGather', 'shutterDrop', 'focus'],
    sing: ['shutter', 'shutterAccent', 'color', 'flash'],
    exit: ['depthRecede', 'shutterOut', 'parallaxGlide', 'dissolve'],
    mode: [['line', 1]],
    stagger: 0.016,
    lead: 0.66,
    dim: 0.48,
  },
  punchy: {
    enter: ['shutterCut', 'shutterBlade', 'shutterFocus', 'shutterDrop', 'shutterRise', 'shutterGather'],
    sing: ['shutter', 'shutterAccent', 'flash', 'color'],
    exit: ['shutterOut', 'depthRecede', 'parallaxGlide'],
    mode: [['line', 1]],
    stagger: 0.014,
    lead: 0.62,
    dim: 0.5,
  },
};

export const SILK_TEMPERAMENTS = {
  dramatic: {
    enter: ['silkGlide', 'opticalPull', 'anamorphicRise', 'velvetSweep', 'curtainLift', 'prismFocus'],
    sing: ['shimmer', 'tidal', 'pulseGlow', 'swell', 'silkColor'],
    exit: ['anamorphicFade', 'silkSlide', 'velvetDrift', 'depthRecede', 'dissolve'],
    mode: [['line', 1]],
    stagger: 0.024,
    lead: 0.74,
    dim: 0.48,
  },
  punchy: {
    enter: ['silkGlide', 'velvetSweep', 'opticalPull', 'prismFocus', 'anamorphicRise', 'curtainLift'],
    sing: ['shimmer', 'tidal', 'pulseGlow', 'silkColor', 'swell'],
    exit: ['silkSlide', 'anamorphicFade', 'velvetDrift', 'depthRecede', 'zoomPast'],
    mode: [['line', 1]],
    stagger: 0.022,
    lead: 0.68,
    dim: 0.48,
  },
};

/**
 * Default temperaments table (`auto` dual-engine defaults: `dramatic` 烈 -> Shutter, `punchy` 燃 -> Silk).
 */
export const TEMPERAMENTS = {
  gentle: {
    enter: ['ink', 'drift', 'rain', 'focus', 'gather', 'float'],
    sing: ['glow', 'breath', 'ripple'],
    exit: ['driftUp', 'dissolve', 'sink'],
    mode: [['line', 1]],
    stagger: 0.032,
    lead: 1.05,
    dim: 0.48,
  },
  lyrical: {
    enter: ['rise', 'float', 'focus', 'slide', 'anamorphicRise', 'ink', 'gather'],
    sing: ['swell', 'glow', 'ripple', 'breath', 'color'],
    exit: ['driftUp', 'dissolve', 'silkSlide', 'velvetDrift', 'fade'],
    mode: [['line', 1]],
    stagger: 0.026,
    lead: 0.82,
    dim: 0.48,
  },
  dramatic: SHUTTER_TEMPERAMENTS.dramatic,
  punchy: SILK_TEMPERAMENTS.punchy,
};

/**
 * A sad song's motions, whatever its temperament: characters fade up out of a blur, at most drift a
 * little, glow while sung and fade away. Its intensity shows in size, light and staging, not motion.
 */
export const CALM = {
  enter: ['fade', 'ink', 'drift', 'fade'],
  sing: ['glow', 'breath'],
  exit: ['fade', 'driftUp', 'fade'],
};

/** Resolves the motion pools for a paragraph/shot given its temperament, resolved fastEngine and calm flag. */
export const poolsFor = ({ temperament, fastEngine = null, calm = false }) => {
  const base = TEMPERAMENTS[temperament] ?? TEMPERAMENTS.lyrical;
  if (calm) return { ...base, ...CALM };
  if (fastEngine === 'shutter') return SHUTTER_TEMPERAMENTS[temperament] ?? SHUTTER_TEMPERAMENTS.dramatic;
  if (fastEngine === 'silk') return SILK_TEMPERAMENTS[temperament] ?? SILK_TEMPERAMENTS.punchy;
  return base;
};

/** The temperament of a passage from its energy and the song's brightness. */
export const temperamentOf = (energy, valence) => {
  if (energy < 0.38) return 'gentle';
  if (energy < 0.62) return 'lyrical';
  return valence < 0.5 ? 'dramatic' : 'punchy';
};

/**
 * Piece-level drift for 流光 / 云阶 / 心象:
 * - Engine B (`shutter`): 100% locked poster stillness (zero swimming, zero overshoot, zero tilt bounce).
 * - Engine A (`silk`): laminar over-damped silk glide & cosine breath (zero sinusoidal random swimming).
 * - Slow / Calm: gentle breathing drift (1/3 amplitude on `calm`).
 */
export const computePieceMotion = (shot, piece, t, out) => {
  out.rot = 0;
  out.scale = 1;
  out.dx = 0;
  out.dy = 0;
  out.alpha = 1;
  if (isShutterShot(shot) || (shot.transIn === 'opticalSnapIn' && t < (shot.show ?? 0) + 0.34)) return out;
  const silk = isSilkShot(shot);
  const k = shot.calm ? 0.3 : 1;
  const size = piece.size;
  const i = piece.order ?? piece.index;
  const sung = smoothstep(piece.first - 0.24, piece.first + 0.34, t);
  const passed = smoothstep(piece.last, piece.last + 0.6, t);
  if (shot.layout === 'lyric') {
    if (silk) {
      const glide = smoothstep(shot.show, Math.max(shot.show + 0.8, shot.exitStart), t);
      out.dy = lerp(1, -1, glide) * size * 0.007 * k;
      out.scale = 1 + 0.032 * k * cosineBell(progress(t, piece.first - 0.05, Math.max(0.3, piece.last - piece.first + 0.26)));
      out.rot = 0;
    } else {
      out.dy = Math.sin(t * 0.85 + i * 1.7) * size * 0.012 * k;
      out.scale = 1 + 0.036 * k * bump(progress(t, piece.first - 0.05, Math.max(0.3, piece.last - piece.first + 0.3)));
      out.rot = 0;
    }
  } else if (shot.layout === 'cloud') {
    const grow = shot.calm ? easeOutCubic(sung) : silkOut(sung);
    out.scale = 0.955 + 0.045 * grow;
    out.alpha = 0.88 + 0.12 * sung;
    out.rot = 0;
  } else if (shot.layout === 'shards') {
    const angle = -Math.PI / 2 + ((i * 0.61) % 1.0 - 0.5);
    const settle = silkOut(sung);
    const drift = silkOut(passed);
    const bell = cosineBell(progress(t, piece.first - 0.04, Math.max(0.32, piece.last - piece.first + 0.24)));
    out.rot = 0.16 * k * (1 - settle);
    out.scale = (0.94 + 0.06 * settle) * (1 + 0.045 * k * bell);
    out.dx = Math.cos(angle) * size * 0.16 * drift * k;
    out.dy = Math.sin(angle) * size * 0.16 * drift * k;
    out.alpha = 1 - 0.26 * drift;
  }
  return out;
};

/**
 * Pure two-stage critically-damped axial dolly breath & optical bloom stepper (Engine A `silk`).
 * Beats never displace XY; they feed a smooth C1 depth push (1.000 -> ~1.015) and soft bloom swell.
 */
export const stepDollyBreath = (state, { onset = 0, beatGain = 0, dt = 0 }) => {
  if (onset > 0.26 && beatGain > 0) {
    const hit = clamp(onset, 0, 1.15) * beatGain;
    state.bloomTarget = Math.min(1, Math.max(state.bloomTarget, hit));
    state.dollyTarget = Math.min(0.016, Math.max(state.dollyTarget, 0.0155 * hit));
  }
  state.dollyTarget = damp(state.dollyTarget, 0, 0.13, dt);
  state.dolly = damp(state.dolly, state.dollyTarget, state.dollyTarget > state.dolly ? 0.055 : 0.22, dt);
  state.bloomTarget = damp(state.bloomTarget, 0, 0.14, dt);
  state.pulse = damp(state.pulse, state.bloomTarget, state.bloomTarget > state.pulse ? 0.06 : 0.26, dt);
  return state;
};

/** Ultra-low-frequency (~165–200 s period) coherent camera float, 100% decoupled from beat onsets. */
export const stageFloatAt = (t, { W, H, seed = 0, motion = 1, driftScale = 1 }) => {
  const k = clamp(driftScale) * motion;
  return {
    x: W / 2 + Math.sin(t * 0.038 + (seed % 7)) * W * 0.0055 * k,
    y: H / 2 + Math.cos(t * 0.031 + (seed % 5)) * H * 0.005 * k,
  };
};

/**
 * Stage-level camera pose:
 * - Engine B (`shutter`, `driftScale = 0`): locks dead-still at `(W/2, H/2, scale = 1.000)`.
 * - Engine A (`silk`, `driftScale = 1`): coherent ~165s float + critically-damped axial `dolly`.
 * - Slow / Calm (`driftScale = 1, dolly = 0`): gentle ambient float without beat pumping.
 */
export const computeStageCamera = ({ t, W, H, seed = 0, energy = 0.4, motion = 1, driftScale = 1, dolly = 0 }) => {
  const d = clamp(driftScale);
  const k = d * motion;
  const breathe = 0.0055 * Math.sin(t * 0.42) * energy * k;
  const pos = stageFloatAt(t, { W, H, seed, motion, driftScale: d });
  return {
    x: pos.x,
    y: pos.y,
    scale: 1 + breathe + dolly * d,
  };
};

/**
 * Evaluates the Fume-inspired septic zero-jerk overview flight camera over a `world` (浮名) sheet.
 * Pre-centers each line's safe focus X before interpolation so flight arcs are 100% C3-smooth with zero end-of-flight wall clamp.
 */
const evaluateWorldFlyCamera = ({ lineInfo, safe, t, W, H, windowSec = 0.36, adaptiveDur = false }) => {
  const n = lineInfo.length;
  const targetScale = 1.02;
  const safeWorldX = (line) => {
    let screenX = W / 2 - line.x * targetScale;
    const leftEdge = screenX + line.minX * targetScale;
    const rightEdge = screenX + line.maxX * targetScale;
    if (safe && rightEdge - leftEdge <= safe.w) {
      if (leftEdge < safe.left + 8) screenX += safe.left + 8 - leftEdge;
      else if (rightEdge > safe.right - 8) screenX -= rightEdge - (safe.right - 8);
    }
    return (W / 2 - screenX) / targetScale;
  };
  const focusXs = lineInfo.map(safeWorldX);
  const overviewX = focusXs.reduce((acc, vx) => acc + vx, 0) / n;
  const overviewY = lineInfo.reduce((acc, l) => acc + l.y, 0) / n;
  let fx = focusXs[0];
  let fy = lineInfo[0].y;
  let flyScale = targetScale;
  let flyBank = 0;

  for (let k = 1; k < n; k += 1) {
    const bridge = resolveOverviewFlightBridge({
      fromX: fx,
      fromY: fy,
      fromScale: targetScale,
      targetX: focusXs[k],
      targetY: lineInfo[k].y,
      targetScale,
      overviewX,
      overviewY,
      W,
      H,
    });
    const span = adaptiveDur
      ? clamp(bridge?.duration ?? windowSec, 0.36, 0.56)
      : windowSec;
    const startAt = lineInfo[k].at - span;
    if (t <= startAt) break;
    const p = progress(t, startAt, span);
    if (p >= 1) {
      fx = focusXs[k];
      fy = lineInfo[k].y;
      flyScale = targetScale;
      flyBank = 0;
      continue;
    }
    const sampled = sampleOverviewFlight({
      fromX: fx,
      fromY: fy,
      fromScale: targetScale,
      targetX: focusXs[k],
      targetY: lineInfo[k].y,
      targetScale,
      bridge,
      p,
    });
    fx = sampled.x;
    fy = sampled.y;
    flyScale = sampled.scale;
    flyBank = sampled.bank;
  }

  const x = W / 2 - fx * flyScale;
  const y = safe ? safe.cy - (fy - (safe.cy - H * 0.5)) * flyScale : H / 2 - fy * flyScale;
  return { x, y, scale: flyScale, rotation: flyBank };
};

/**
 * Shot-level container camera & 5-Scene Fusion Single-Origin (`t0`) C1/C2 continuous transition pose:
 * - Zero corner-shrinking, zero lateral edge-yanking, zero stepped zoom freeze, zero two-timer blur/alpha cliffs.
 * - Engine B (`shutter`): incoming spatial motion completes cleanly before `shot.start` (`0.000000px` SING dwell),
 *   with amplitude scaled proportionally (`ampK`) so 60fps per-frame derivatives never spike.
 */
export const computeShotCameraPose = ({ shot, exitEnd, lineInfo, safe, t, W, H }) => {
  const shutter = isShutterShot(shot);
  const fusionScene = shot.fusionScene ?? null;
  const t0 = shot.outAt ?? shot.exitStart;
  const life = progress(t, shot.show, Math.max(0.6, exitEnd - shot.show));
  const side = shot.mirror ? -1 : 1;
  let blurPx = 0;
  let x = W / 2;
  let y = H / 2;
  let sc = 1;
  let rotation = 0;
  let alpha = 1;

  // Maximum incoming transition window: on Engine B (`shutter`), strictly lands before `shot.start` so SING dwell is 0.000000px.
  // Preserves >= 0.58 thunderous slam amplitude down to 0.22s dense rap while smoothly quadratic-damping sub-0.22s micro-windows.
  const shutterWindow = Math.max(0.09, shot.start - shot.show - 0.005);
  const fitInDur = (preferred) => (shutter ? Math.min(preferred, shutterWindow) : preferred);
  const fitAmp = (actual, preferred) => {
    if (!shutter) return 1;
    const fullAt = Math.max(0.24, preferred * 0.815);
    return clamp((actual / fullAt) ** 2, 0.04, 1);
  };

  if (shot.camera === 'fly' && lineInfo?.length) {
    const fly = evaluateWorldFlyCamera({
      lineInfo,
      safe,
      t,
      W,
      H,
      windowSec: shutter ? 0.59 : 0.62,
      adaptiveDur: !shutter,
    });
    x = fly.x;
    y = fly.y;
    sc *= fly.scale;
    rotation += fly.rotation;
  } else if (!shutter) {
    switch (shot.camera) {
      case 'drift': y += lerp(1, -1, life) * H * 0.01; break;
      case 'push': sc *= 1 + 0.08 * easeInOutCubic(life); break;
      case 'pull': sc *= 1.1 - 0.1 * easeOutCubic(life); break;
      case 'rise': y += lerp(1, -1, easeInOutCubic(life)) * H * 0.036; break;
      case 'punch': sc *= 1.02 + 0.05 * silkOut(life); break;
      case 'focus': {
        if (fusionScene === 'lumiere') {
          // Lumiere signature: even-shot cosine gentle push, odd-shot cosine gentle pull (zero boundary velocity, pure axial dx=0, rot=0).
          const cosP = 0.5 - 0.5 * Math.cos(Math.PI * life);
          const evenPush = shot.lumiere?.evenPush !== false;
          sc *= (shot.zoom ?? 1.02) * (evenPush ? (0.98 + 0.05 * cosP) : (1.03 - 0.05 * cosP));
        } else if (fusionScene !== 'diorama') {
          sc *= (shot.zoom ?? 1.03) + 0.024 * easeInOutCubic(life);
        }
        // Pure axial scenes & transitions lock strictly to 0.000 rad across their entire lifecycle.
        const pureAxial = fusionScene === 'lumiere'
          || fusionScene === 'nebbia'
          || fusionScene === 'metaphor'
          || shot.transIn === 'beamSweepIn'
          || shot.transIn === 'focusPullIn'
          || shot.transIn === 'lightsOutIn'
          || shot.transIn === 'rainWashIn'
          || shot.transIn === 'mistDissolveIn'
          || shot.transIn === 'warmBreathIn'
          || isSnapLockIn(shot.transIn);
        if (!pureAxial && shot.tilt) {
          const specIn = CERTIFIED_TRANS_SPECS[shot.transIn]?.inDur ?? 0.54;
          const tiltDur = Math.max(0.14, Math.min(fitInDur(specIn), Math.max(0.14, shot.start - shot.show)));
          rotation += shot.tilt * (1 - smootherstep(progress(t, shot.show, tiltDur)));
        }
        break;
      }
      case 'track': {
        if (lineInfo?.length) {
          let fy = lineInfo[0].y;
          for (let k = 1; k < lineInfo.length; k += 1) {
            const e = easeInOutCubic(progress(t, lineInfo[k].at - 1, 1.8));
            fy += (lineInfo[k].y - fy) * e;
          }
          y -= fy * (shot.layout === 'vertical' ? 0.02 : 0.075);
          sc *= 1 + 0.042 * easeInOutCubic(life);
        }
        break;
      }
      default: break;
    }
  }

  // ---- Bold Cinema 5-Scene Incoming Transitions (`t_in0 = shot.show`, logarithmic scale, dx === 0, 5-tap sweet-spot blur 10.5–13.5px) ----
  switch (shot.transIn) {
    case 'rainWashIn':
    case 'mistDissolveIn': {
      // Nebbia 5A: gentle wet-glass condensation settle after rain wash (-2.2%H -> 0, 0.972x -> 1.000x, rot === 0).
      const dur = fitInDur(0.68);
      const k = fitAmp(dur, 0.68);
      const rem = 1 - smootherstep(progress(t, shot.show, dur));
      y -= H * 0.022 * k * rem;
      sc *= 1 - 0.028 * k * rem;
      blurPx = Math.max(blurPx, 10.5 * k * (rem ** 1.15));
      break;
    }
    case 'warmBreathIn': {
      // Nebbia 5B: dead-still in-place emergence from inner breath-mist core (dx=0, dy=0, rot=0, 1.028x -> 1.000x).
      const dur = fitInDur(0.74);
      const k = fitAmp(dur, 0.74);
      const rem = 1 - smootherstep(progress(t, shot.show, dur));
      sc *= 1 + 0.028 * k * rem;
      blurPx = Math.max(blurPx, 12 * k * (rem ** 1.15));
      break;
    }
    case 'beamSweepIn':
    case 'focusPullIn': {
      // Lumiere 4A: pure axial rack-focus emergence behind sweeping volumetric light blade (0.82x -> 1.00x, 12.5px bokeh, rot=0).
      const dur = fitInDur(0.54);
      const k = fitAmp(dur, 0.54);
      const rem = 1 - smootherstep(progress(t, shot.show, dur));
      sc *= Math.exp(Math.log(0.82) * k * rem);
      blurPx = Math.max(blurPx, 12.5 * k * (rem ** 1.15));
      break;
    }
    case 'lightsOutIn': {
      // Lumiere 4B: ritualistic 0.84x -> 1.00x re-ignition after 120–140ms dark-theater breath valley (`reigniteAt = t0 + 0.36s`).
      const reigniteAt = Number.isFinite(shot.lightsOutAt)
        ? Math.max(shot.show, shot.lightsOutAt + 0.36)
        : shot.show;
      const dur = shutter ? clamp(shot.start - reigniteAt - 0.005, 0.14, 0.56) : 0.56;
      const k = fitAmp(dur, 0.56);
      if (t < reigniteAt) {
        alpha = 0;
        blurPx = Math.max(blurPx, 13.5 * k);
        sc *= Math.exp(Math.log(0.84) * k);
      } else {
        const rem = Math.max(0, 1 - easeSeptic(progress(t, reigniteAt, dur)));
        sc *= Math.exp(Math.log(0.84) * k * rem);
        blurPx = Math.max(blurPx, 13.5 * k * (rem ** 1.15));
        if (reigniteAt > shot.show + 1e-4) {
          alpha *= softReveal(progress(t, reigniteAt, Math.min(0.52, dur)));
        }
      }
      break;
    }
    case 'ascendFlowIn': {
      // Hanabi 1A: bold pinwheel upward whip (+52%H -> 0, 43.5°–64.2° same-handedness easeSwing spin -> 0.000°, 0.80x -> 1.00x, 10.5px crisp bokeh).
      const dur = fitInDur(0.54);
      const k = fitAmp(dur, 0.54);
      const rem = 1 - easeSwing(progress(t, shot.show, dur));
      const spinDir = shot.hanabi?.spinDir ?? side;
      const spinAmp = shot.hanabi?.spinAmp ?? 0.88;
      y += H * 0.52 * k * rem;
      sc *= Math.exp(-0.22 * k * rem);
      rotation -= spinDir * spinAmp * 0.96 * k * rem;
      blurPx = Math.max(blurPx, 10.5 * k * (rem ** 1.15));
      break;
    }
    case 'bloomBurstIn': {
      // Hanabi 1B: 0.44x -> 1.00x & -36.0° -> 0.0° septic radial bloom from golden sunset exposure wave (12.0px bokeh)!
      const dur = fitInDur(0.56);
      const k = fitAmp(dur, 0.56);
      const rem = 1 - easeSeptic(progress(t, shot.show, dur));
      const spinDir = shot.hanabi?.spinDir ?? side;
      sc *= Math.exp(Math.log(0.44) * k * rem);
      rotation -= spinDir * 0.6283 * k * rem;
      blurPx = Math.max(blurPx, 12 * k * (rem ** 1.15));
      break;
    }
    case 'corridorPushIn': {
      // Diorama 2A: IMAX hyperspace emergence from deep horizon skylight (z: +1203 -> 0, scale 0.34x -> 1.00x, 12.0px bokeh, dx=0).
      if (shot.camera !== 'fly') {
        const dur = fitInDur(0.56);
        const k = fitAmp(dur, 0.44);
        const rem = 1 - easeSeptic(progress(t, shot.show, dur));
        const rollDir = shot.diorama?.rollDir ?? side;
        const z3 = DIORAMA_FOCAL * (Math.exp(-Math.log(0.34) * k * rem) - 1);
        const proj = projectDiorama25D({ y3: 0, z3 });
        sc *= proj.scale;
        rotation -= rollDir * 0.048 * k * rem;
        blurPx = Math.max(blurPx, 12 * k * (rem ** 1.15));
      }
      break;
    }
    case 'corridorCraneIn': {
      // Diorama 2B: monumental cliff crane ascent/descent (±0.55H -> 0, scale 0.45x -> 1.00x, 12.0px bokeh, dx=0).
      if (shot.camera !== 'fly') {
        const dur = fitInDur(0.58);
        const k = fitAmp(dur, 0.58);
        const rem = 1 - easeSeptic(progress(t, shot.show, dur));
        const rollDir = shot.diorama?.rollDir ?? side;
        const craneDir = shot.diorama?.craneDir ?? 1;
        y += craneDir * 0.55 * H * k * rem;
        sc *= Math.exp(Math.log(0.45) * k * rem);
        rotation -= rollDir * 0.042 * k * rem;
        blurPx = Math.max(blurPx, 12 * k * (rem ** 1.15));
      }
      break;
    }
    case 'razorSnapIn':
    case 'opticalSnapIn': {
      // Metaphor 3A: thunderous 1.66x -> 1.00x C2 silkSlam behind cold-silver razor blade (constant-accel envelope gives full 1.66x for dur >= 0.282s).
      const dur = fitInDur(0.36);
      const k = fitAmp(dur, 0.36);
      const rem = 1 - silkSlam(progress(t, shot.show, dur));
      sc *= Math.exp(Math.log(1.66) * k * rem);
      blurPx = Math.max(blurPx, 10.5 * k * (rem ** 1.1));
      break;
    }
    case 'shutterBlackoutIn': {
      // Metaphor 3B-II: 1.72x -> 1.00x explosive silkSlam emergence aligned to `t0 + 0.28s` right as black curtain snaps open!
      const dur = fitInDur(0.36);
      const k = fitAmp(dur, 0.34);
      const emergeAt = Number.isFinite(shot.blackoutAt)
        ? Math.max(shot.show, Math.min(shot.blackoutAt + 0.28, shot.show + dur - 0.14))
        : shot.show;
      if (t < emergeAt) {
        alpha = 0;
        sc *= Math.exp(Math.log(1.72) * k);
        blurPx = Math.max(blurPx, 12 * k);
      } else {
        const span = Math.max(0.14, (shot.show + dur) - emergeAt);
        const rem = 1 - silkSlam(progress(t, emergeAt, span));
        sc *= Math.exp(Math.log(1.72) * k * rem);
        blurPx = Math.max(blurPx, 12 * k * (rem ** 1.1));
      }
      break;
    }
    case 'shutterIn': {
      // Centered axial shutter settle (kept for synthetic Engine B unit baseline; dx=0, dy=0).
      const dur = fitInDur(0.3);
      const k = fitAmp(dur, 0.3);
      const rem = 1 - (shutter ? easeShutter(progress(t, shot.show, dur)) : silkOut(progress(t, shot.show, dur)));
      sc *= 1 + 0.11 * k * rem;
      blurPx = Math.max(blurPx, 7.5 * k * rem);
      break;
    }
    case 'floodIn': {
      // Metaphor 3B-I: emerges at `floodInAt` beneath receding sumi-ink wave with crisp 1.09x -> 1.00x silkSlam focal lock.
      const swapAt = shot.floodInAt ?? shot.floodAt ?? shot.show;
      if (t < swapAt) {
        alpha = 0;
      } else {
        const settleDur = shutter ? clamp(shot.start - swapAt - 0.005, 0.12, 0.24) : 0.24;
        if (t < swapAt + settleDur && (!shutter || shot.start > swapAt + 0.125)) {
          const rem = 1 - silkSlam(progress(t, swapAt, settleDur));
          sc *= Math.exp(Math.log(1.09) * fitAmp(settleDur, 0.24) * rem);
        }
      }
      break;
    }
    default: break;
  }

  // ---- Bold Cinema 5-Scene Outgoing Transitions (Single-Origin `t0 = shot.outAt ?? shot.exitStart`, dx === 0) ----
  if (shot.transOut === 'floodOut') {
    if (t >= (shot.floodOutAt ?? shot.floodAt ?? t0)) alpha = 0;
  } else if (t > t0) {
    switch (shot.transOut) {
      case 'rainWashOut':
      case 'mistDissolveOut': {
        // Nebbia 5A: gentle +0.082H wet downward wash along window glass + 12.5px sweet-spot bokeh (rot === 0).
        const p = progress(t, t0, 0.62);
        const e = smootherstep(p);
        y += H * 0.082 * e;
        sc *= 1 + 0.032 * e;
        blurPx = Math.max(blurPx, 12.5 * smootherstep(progress(t, t0, 0.22)));
        alpha *= 1 - smootherstep(clamp(p / 0.86));
        break;
      }
      case 'warmBreathOut': {
        // Nebbia 5B: 100% stationary at center (dx=0, dy=0, rot=0) while 9-puff window breath mist engulfs it (14.0px bokeh)!
        const p = progress(t, t0, 0.56);
        const e = smootherstep(p);
        sc *= 1 + 0.025 * e;
        blurPx = Math.max(blurPx, 14 * smootherstep(progress(t, t0, 0.22)));
        alpha *= 1 - smootherstep(clamp(p / 0.82));
        break;
      }
      case 'beamSweepOut':
      case 'focusPullOut': {
        // Lumiere 4A: 1.00x -> 1.22x luminous optical bleach expansion + 14.0px smooth bokeh (rot === 0).
        const p = progress(t, t0, 0.5);
        const e = smootherstep(p);
        sc *= Math.exp(Math.log(1.22) * e);
        blurPx = Math.max(blurPx, 14 * smootherstep(progress(t, t0, 0.2)));
        alpha *= 1 - smootherstep(clamp((p - 0.05) / 0.78));
        break;
      }
      case 'lightsOutOut': {
        // Lumiere 4B: 0.24s theater lamp pull-switch extinguish into pure 140ms dark-stage hush (rot === 0).
        const p = progress(t, t0, 0.24);
        const e = 0.5 - 0.5 * Math.cos(Math.PI * p);
        sc *= Math.exp(Math.log(0.9) * e);
        blurPx = Math.max(blurPx, 12.5 * e);
        alpha *= 1 - e;
        break;
      }
      case 'ascendFlowOut': {
        // Hanabi 1A: bold unbraked -0.56H upward launch + 40°–59° same-handedness pinwheel spin + 13.0px crisp bokeh!
        const rawP = clamp((t - t0) / 0.52, 0, 1.25);
        const p = clamp(rawP);
        const e = boldLaunch(rawP);
        const spinDir = shot.handoffSpinDir ?? shot.hanabi?.spinDir ?? side;
        const spinAmp = shot.handoffSpinAmp ?? shot.hanabi?.spinAmp ?? 0.88;
        y -= H * 0.56 * e;
        sc *= Math.exp(-0.14 * clamp(e, 0, 1.1));
        rotation += spinDir * spinAmp * 0.92 * e;
        blurPx = Math.max(blurPx, 13 * smootherstep(progress(t, t0, 0.19)));
        alpha *= 1 - smootherstep(clamp((p - 0.3) / 0.66));
        break;
      }
      case 'bloomBurstOut': {
        // Hanabi 1B: 1.00x -> 2.50x nuclear screen-rush bloom + +27.5° spin + 14.0px bokeh into sunset exposure wave!
        const p = progress(t, t0, 0.5);
        const e = boldLaunch(p);
        const spinDir = shot.handoffSpinDir ?? shot.hanabi?.spinDir ?? side;
        sc *= Math.exp(Math.log(2.5) * e);
        rotation += spinDir * 0.48 * e;
        blurPx = Math.max(blurPx, 14 * smootherstep(progress(t, t0, 0.19)));
        alpha *= 1 - smootherstep(clamp((p - 0.28) / 0.68));
        break;
      }
      case 'corridorPushOut': {
        // Diorama 2A: 1.00x -> 3.00x IMAX hyperspace lens-pass (z: 0 -> -413.3, dx === 0) + 13.5px artifact-free bokeh!
        if (shot.camera !== 'fly') {
          const p = progress(t, t0, 0.52);
          const e = boldLaunch(p);
          const rollDir = shot.handoffRollDir ?? shot.diorama?.rollDir ?? side;
          const z3 = DIORAMA_FOCAL * (Math.exp(-Math.log(3) * e) - 1);
          const proj = projectDiorama25D({ y3: 0, z3 });
          sc *= proj.scale;
          rotation += rollDir * 0.055 * Math.sin(Math.PI * p);
          blurPx = Math.max(blurPx, 13.5 * smootherstep(progress(t, t0, 0.19)));
          alpha *= 1 - smootherstep(clamp((p - 0.28) / 0.68));
        }
        break;
      }
      case 'corridorCraneOut': {
        // Diorama 2B: ±0.56H cinema cliff crane sweep + 1.00x -> 2.28x expansive lens pass + 13.5px artifact-free bokeh!
        if (shot.camera !== 'fly') {
          const p = progress(t, t0, 0.52);
          const e = boldLaunch(p);
          const rollDir = shot.handoffRollDir ?? shot.diorama?.rollDir ?? side;
          const craneDir = shot.handoffCraneDir ?? shot.diorama?.craneDir ?? 1;
          y -= craneDir * 0.56 * H * e;
          sc *= Math.exp(Math.log(2.28) * e);
          rotation += rollDir * 0.045 * Math.sin(Math.PI * p);
          blurPx = Math.max(blurPx, 13.5 * smootherstep(progress(t, t0, 0.19)));
          alpha *= 1 - smootherstep(clamp((p - 0.3) / 0.66));
        }
        break;
      }
      case 'razorSnapOut':
      case 'opticalSnapOut': {
        // Metaphor 3A: 1.00x -> 0.50x crisp abyss plunge into center (zero corner drift, rot === 0, 12.5px bokeh).
        const p = progress(t, t0, 0.28);
        const e = boldLaunch(p);
        sc *= Math.exp(Math.log(0.5) * e);
        blurPx = Math.max(blurPx, 12.5 * smootherstep(progress(t, t0, 0.175)));
        alpha *= 1 - smootherstep(clamp((p - 0.2) / 0.76));
        break;
      }
      case 'shutterBlackoutOut': {
        // Metaphor 3B-II: 0.20s rapid shutter implosion (1.00x -> 0.62x) into 100ms pitch-dark breath hold.
        const p = progress(t, t0, 0.2);
        const e = 0.5 - 0.5 * Math.cos(Math.PI * p);
        sc *= Math.exp(Math.log(0.62) * e);
        blurPx = Math.max(blurPx, 11.5 * e);
        alpha *= 1 - e;
        break;
      }
      case 'depthOut': {
        // Single-curve axial depth recession (synthetic Engine B unit baseline, zero two-timer cliff).
        const p = progress(t, t0, 0.36);
        const e = smootherstep(p);
        sc *= 1 - 0.15 * e;
        y += H * 0.024 * e;
        blurPx = Math.max(blurPx, 10.5 * smootherstep(clamp(p / 0.74)));
        alpha *= 1 - smootherstep(clamp(p / 0.86));
        break;
      }
      default: break;
    }
  }

  const transBlur = clamp(blurPx / 14, 0, 1);
  const revealAlpha = shot.transIn === 'floodIn'
    ? (t < (shot.floodInAt ?? shot.floodAt ?? shot.show) ? 0 : 1)
    : (t <= shot.show ? 0 : softReveal(progress(t, shot.show, revealDurationFor(shot))));
  const visualAlpha = alpha * revealAlpha;
  return { x, y, scale: sc, rotation, alpha, blurPx, transBlur, revealAlpha, visualAlpha };
};

/**
 * Top & bottom viewport safe-fade mask for `world` (浮名) scrolling rap sheets.
 * Accounts for glyph stroke + halo upper edge (`0.64 * glyphSize`) and brings historical lines
 * smoothly to exact `0.000` alpha before entering the top `8%` canvas band (zero head guillotine).
 */
export const worldEdgeMask = ({ localY, glyphSize = 0, rootY, rootScaleY = 1, H, safeTop, safeBottom }) => {
  const screenY = rootY + localY * rootScaleY;
  const pxHalf = glyphSize * rootScaleY * 0.64;
  const topEdge = screenY - pxHalf;
  const botEdge = screenY + pxHalf;
  const topBandStart = H * 0.082;
  const topBandEnd = Math.max(H * 0.215, safeTop + H * 0.085);
  const botBandStart = Math.min(H * 0.85, safeBottom + (H - safeBottom) * 0.08);
  const botBandEnd = H * 0.955;
  return smoothstep(topBandStart, topBandEnd, topEdge) * (1 - smoothstep(botBandStart, botBandEnd, botEdge));
};

/**
 * Adaptive optical glow attenuation for dense CJK rows & `world` sheets in Engine A (`silk`),
 * keeping multi-stroke characters razor-sharp without additive counter fill even on dense rap lyrics.
 */
export const glowDensityScaleFor = ({ layout, lineChars = 1, pieceChars = 1 }) => {
  if (layout === 'world' || lineChars >= 8) return 0.48;
  if (lineChars >= 6) return 0.52;
  if (lineChars >= 5 || pieceChars >= 3) return 0.55;
  return 0.82;
};

/**
 * Soft mist opacity reveal duration (seconds), decoupled from geometric lock duration so
 * fast Montage Shutter shots still lock XY dead-still before vocal start while misting in smoothly.
 */
export const revealDurationFor = (shot, enterDur = 0.6, timeScale = 1) => {
  const vocalLead = Number.isFinite(shot?.start) && Number.isFinite(shot?.show)
    ? (shot.start - shot.show)
    : 0.6;
  const shutter = isShutterShot(shot);
  if (shot?.transIn === 'shutterBlackoutIn') {
    return vocalLead >= 0.46 ? 0.24 : clamp(0.24 + (0.46 - vocalLead) * 1.15, 0.24, 0.56);
  }
  if (!shutter && !shot?.calm && shot?.temperament !== 'gentle') {
    if (shot?.transIn === 'ascendFlowIn') {
      return vocalLead >= 0.34 ? 0.32 : clamp(0.32 + (0.34 - vocalLead) * 0.9, 0.32, 0.52);
    }
    if (shot?.transIn === 'beamSweepIn' || shot?.transIn === 'focusPullIn') {
      return vocalLead >= 0.36 ? 0.38 : clamp(0.38 + (0.36 - vocalLead) * 0.85, 0.38, 0.54);
    }
  }
  if (shutter) return vocalLead < 0.33 ? Math.max(0.65, 0.68 * timeScale) : Math.max(0.5, 0.56 * timeScale);
  const k = timeScale < 1 ? 0.82 + 0.18 * timeScale : 1;
  if (shot?.calm || shot?.temperament === 'gentle') return Math.max(0.74, Math.max(0.96, enterDur) * k);
  const baseReveal = Math.max(0.54, Math.min(0.62, Math.max(0.58, enterDur * 0.82)) * k);
  return vocalLead < 0.33 ? Math.max(0.66, baseReveal) : baseReveal;
};

/**
 * Shared 3-state optical envelope: Unsung Readable Base -> Smooth Singing Highlight -> Sung Afterglow / Z-Recede.
 * Guarantees lyrics rest on a clearly legible typographic base after mist emergence and warm smoothly when sung,
 * never hiding unsung characters at near-zero opacity or popping on syllable timestamps.
 */
export const computeGlyphOpticalState = ({
  shot,
  isShutter = false,
  isSilk = false,
  isHero = false,
  daylight = false,
  transparent = false,
  fStart = 0,
  fEnd = 0.2,
  emptyBeat = 0,
  pieceFirst = 0,
  pieceLast = 0.2,
  pastAt = Infinity,
  pastRecedeFloor = null,
  baseTailChar = 0.48,
  baseTailUnit = 0.65,
  oAlpha = 1,
  oBlur = 0,
  transBlur = 0,
  pieceAlpha = 1,
  edgeFade = 1,
  t = 0,
}) => {
  const isWorld = shot?.layout === 'world';
  const isPageLayout = shot?.layout === 'page' || shot?.layout === 'vertical' || isWorld;
  const charDur = Math.max(0.1, fEnd - fStart);
  const holdExtra = 0.25 * Math.min(2, emptyBeat ?? 0);
  const snapSettleGate = isSnapLockIn(shot?.transIn)
    ? smoothstep((shot.show ?? 0) + 0.22, (shot.show ?? 0) + 0.36, t)
    : 1;
  const anticipation = smoothstep(fStart - 0.22, fStart + 0.04, t) * snapSettleGate;
  const inChar = isShutter
    ? smoothstep(fStart - 0.09, fStart + Math.max(0.225, Math.min(0.3, charDur * 0.76)), t)
    : smoothstep(fStart - 0.12, fStart + Math.max(isSilk ? 0.235 : 0.2, Math.min(0.34, charDur * 0.8)), t);
  const tailChar = Math.max(isShutter ? 0.24 : 0.3, (isShutter ? Math.min(0.28, baseTailChar * 0.62) : baseTailChar)) + holdExtra;
  const afterChar = t > fEnd
    ? (isShutter ? smoothstep(fEnd, fEnd + tailChar, t) : easeOutCubic(clamp((t - fEnd) / tailChar, 0, 1)))
    : 0;
  const charFocus = inChar * (1 - afterChar);

  const tailUnit = Math.max(0.28, (isShutter ? Math.min(0.32, baseTailUnit * 0.56) : baseTailUnit)) + holdExtra;
  const unitEntered = isShutter
    ? smoothstep(pieceFirst - 0.1, pieceFirst + 0.16, t)
    : smoothstep(pieceFirst - 0.16, pieceFirst + 0.24, t);
  const unitRecede = smoothstep(pieceLast + (isShutter ? 0.05 : 0.08), pieceLast + (isShutter ? 0.05 : 0.08) + tailUnit, t);
  const unitFocus = unitEntered * (1 - unitRecede);
  const sungDone = smoothstep(fStart - 0.04, fStart + Math.max(0.18, Math.min(0.32, charDur * 0.85)), t);
  // Release phrase carry-over once a character itself has been sung so completed characters settle cleanly
  // into Tier-3 afterglow (~0.62–0.68) while the currently sung syllable locks Tier-2 spotlight (~0.96–1.00).
  const unitCarry = isPageLayout ? 0.12 : (isShutter ? 0.22 : 0.26);
  const activeFocus = Math.max(charFocus, unitFocus * unitCarry * (1 - 0.85 * afterChar));
  const pastSpan = isWorld && isShutter ? 0.48 : (isShutter ? 0.54 : 0.68);
  const past = t > pastAt ? smoothstep(pastAt, pastAt + pastSpan, t) : 0;

  const heroPoise = isHero ? 0.035 : 0;
  let unsungA;
  let afterA;
  let pastA;
  if (transparent) {
    unsungA = (isShutter ? 0.52 : 0.54) + heroPoise + 0.05 * anticipation * (1 - sungDone);
    afterA = isShutter ? 0.64 : 0.68;
    pastA = isWorld && isShutter ? 0.285 : (isShutter ? 0.34 : 0.4);
  } else if (daylight) {
    const daySceneLift = (shot?.fusionScene === 'lumiere' || shot?.fusionScene === 'nebbia') ? 0.08 : 0;
    unsungA = (isShutter ? 0.48 : 0.46) + heroPoise + daySceneLift + 0.05 * anticipation * (1 - sungDone);
    afterA = Math.max(unsungA + 0.02, isShutter ? 0.55 : 0.58);
    pastA = isWorld && isShutter ? 0.198 : (isWorld ? 0.25 : isShutter ? 0.28 : 0.34);
  } else {
    const pinwheelLift = shot?.transIn === 'ascendFlowIn' ? 0.05 : 0;
    unsungA = (shot?.calm ? 0.48 : isShutter ? 0.5 : 0.49) + heroPoise + pinwheelLift + 0.05 * anticipation * (1 - sungDone);
    afterA = shot?.calm ? 0.63 : isShutter ? 0.58 : 0.65;
    pastA = pastRecedeFloor ?? (isWorld && isShutter ? 0.215 : (isWorld ? 0.27 : isShutter ? 0.3 : 0.38));
  }
  const restAlpha = lerp(unsungA, afterA, sungDone);
  const activeAlpha = isShutter
    ? (daylight && !transparent ? (0.93 + 0.06 * charFocus) : (0.95 + 0.05 * charFocus))
    : (daylight && !transparent ? (0.9 + 0.09 * charFocus) : (0.93 + 0.07 * charFocus));
  const stateAlpha = lerp(restAlpha, activeAlpha, activeFocus);
  const finalStateAlpha = lerp(stateAlpha, pastA, past * (1 - activeFocus * 0.7));

  const stateBlur = transparent
    ? ((isShutter ? 0.045 : 0.035) * past)
    : isShutter
      ? lerp(lerp(0.025, 0.075, sungDone), isWorld ? 0.19 : 0.15, past) * (1 - clamp(activeFocus * 1.25))
      : lerp(lerp(0.025, 0.04, sungDone), isWorld ? 0.17 : 0.11, past) * (1 - activeFocus);
  const blur = clamp(Math.max(oBlur, transBlur, stateBlur));
  const glyphBlur = clamp(Math.max(oBlur, stateBlur));
  const visibility = oAlpha * pieceAlpha * finalStateAlpha * edgeFade;
  const sharpBlurPenalty = isSilk ? 0.3 * glyphBlur * (1 - 0.65 * activeFocus) : 0.3 * glyphBlur;
  const sharpAlpha = visibility * (1 - sharpBlurPenalty);
  return {
    anticipation,
    charFocus,
    unitFocus,
    sungDone,
    activeFocus,
    past,
    unsungA,
    afterA,
    pastA,
    finalStateAlpha,
    blur,
    visibility,
    sharpBlurPenalty,
    sharpAlpha,
  };
};

/**
 * Pure production glyph pose evaluator for Montage Shutter, Anamorphic Silk & slow shots
 * (used for 60fps continuous mathematical audits of both geometry and opacity smoothness).
 */
export const sampleGlyphPose = ({ shot, glyph, piece, wordMeta = null, daylight = false, transparent = false, edgeFade = 1, transBlur = 0, t, motion = 1 }) => {
  const o = reset(blank());
  const isShutter = isShutterShot(shot);
  const isSilk = isSilkShot(shot);
  const enterSpec = ENTER[shot.enter] ?? (isShutter ? ENTER.shutterCut : ENTER.silkGlide);
  const exitSpec = EXIT[shot.exit] ?? (isShutter ? EXIT.shutterOut : EXIT.dissolve);
  const singFn = SING[shot.sing] ?? (isShutter ? SING.shutter : SING.shimmer);
  const g = {
    t,
    id: glyph.id ?? 1,
    r1: glyph.r1 ?? 0.5,
    r2: glyph.r2 ?? 0.5,
    r3: glyph.r3 ?? 0.5,
    cx: glyph.cx ?? 0,
    cy: glyph.cy ?? 0,
    dirX: shot.dir?.x ?? 1,
    dirY: shot.dir?.y ?? 0,
  };
  const enterDur = Math.max(1e-6, glyph.enterDur ?? enterSpec.dur);
  const revealDur = Math.max(1e-6, glyph.revealDur ?? revealDurationFor(shot, enterDur));
  const enterP = (t - glyph.enterAt) / enterDur;
  const revealP = (t - glyph.enterAt) / revealDur;
  if (revealP < 0) return { visible: false, x: glyph.x, y: glyph.y, sx: 1, sy: 1, rotation: glyph.rotation ?? 0, sharpAlpha: 0, stateAlpha: 0, activeFocus: 0, charFocus: 0, sungDone: 0, o };
  const lockSnapKerning = isSnapLockIn(shot.transIn);
  if (enterP < 1) {
    enterSpec.fn(clamp(enterP), g, o);
    if (lockSnapKerning) {
      o.dx = 0; o.dy = 0; o.sx = 1; o.sy = 1; o.rot = 0; o.skew = 0;
    }
  }
  if (revealP < 1) {
    const rev = softReveal(revealP);
    o.alpha = rev;
    o.blur = Math.max(enterP < 1 ? o.blur : 0, (isShutter ? 0.34 : 0.48) * (1 - rev) ** 1.15);
  } else {
    o.alpha = 1;
  }

  const mStart = wordMeta ? wordMeta.first : glyph.start;
  const mEnd = wordMeta ? wordMeta.last : glyph.end;
  if (t >= mStart) singFn(t - mStart, Math.max(0.12, mEnd - mStart), o, g);

  if (!CONTAINER_OWNED_OUTS.has(shot.transOut)) {
    const exitP = (t - glyph.exitAt) / Math.max(1e-6, glyph.exitDur);
    if (exitP >= 1) return { visible: false, x: glyph.x, y: glyph.y, sx: 1, sy: 1, rotation: glyph.rotation ?? 0, sharpAlpha: 0, stateAlpha: 0, activeFocus: 0, charFocus: 0, sungDone: 0, o };
    if (exitP > 0) exitSpec.fn(exitP, g, o);
  }

  const pastSpan = shot.layout === 'world' && isShutter ? 0.48 : (isShutter ? 0.54 : 0.68);
  const past = t > (glyph.pastAt ?? Infinity) ? smoothstep(glyph.pastAt, glyph.pastAt + pastSpan, t) : 0;
  const zDepthScale = isShutter && past > 0 ? lerp(1, shot.layout === 'world' ? 0.965 : 0.945, past) : 1;
  const size = glyph.size;
  const dx = o.dx * size * motion;
  const dy = o.dy * size * motion;
  const sx = (1 + (o.sx - 1) * motion) * zDepthScale;
  const sy = (1 + (o.sy - 1) * motion) * zDepthScale;
  const dRot = o.rot * motion;
  let rotation = (glyph.rotation ?? 0) + dRot;
  const travelEase = isShutter ? easeShutter(clamp(enterP)) : isSilk ? silkOut(clamp(enterP)) : easeOutCubic(clamp(enterP));
  const travel = !lockSnapKerning && enterP < 1 ? (1 - travelEase) * motion : 0;

  let x;
  let y;
  if (wordMeta) {
    const relX = (glyph.x - wordMeta.x) * (1 + (o.sx - 1) * motion);
    const relY = (glyph.y - wordMeta.y) * (1 + (o.sy - 1) * motion);
    const cr = Math.cos(dRot);
    const sr = Math.sin(dRot);
    x = wordMeta.x + (relX * cr - relY * sr) + dx + (glyph.offX ?? 0) * travel;
    y = wordMeta.y + (relX * sr + relY * cr) + dy + (glyph.offY ?? 0) * travel;
  } else {
    x = glyph.x + dx + (glyph.offX ?? 0) * travel;
    y = glyph.y + dy + (glyph.offY ?? 0) * travel;
  }
  if (zDepthScale < 1 && piece) {
    x = piece.x + (x - piece.x) * zDepthScale;
    y = piece.y + (y - piece.y) * zDepthScale + (shot.layout === 'world' ? 0 : piece.size * 0.045 * past);
  }
  let pieceAlpha = 1;
  if (!isShutter && piece && (shot.layout === 'lyric' || shot.layout === 'cloud' || shot.layout === 'shards')) {
    const m = computePieceMotion(shot, piece, t, { rot: 0, scale: 1, dx: 0, dy: 0, alpha: 1 });
    const c = Math.cos(m.rot * motion);
    const n = Math.sin(m.rot * motion);
    const px = x - piece.x;
    const py = y - piece.y;
    x = piece.x + m.dx * motion + (px * c - py * n) * m.scale;
    y = piece.y + m.dy * motion + (px * n + py * c) * m.scale;
    rotation += m.rot * motion;
    pieceAlpha = m.alpha;
  }

  const timingClass = shot.timingClass ?? 'normal';
  const baseTailChar = shot.calm ? 0.68 : timingClass === 'micro' ? 0.18 : timingClass === 'short' ? 0.3 : 0.48;
  const baseTailUnit = shot.calm ? 0.9 : (timingClass === 'micro' || timingClass === 'short') ? 0.32 : 0.65;
  const fStart = isShutter && wordMeta ? wordMeta.first : (glyph.start ?? shot.start ?? 0);
  const fEnd = Math.max(fStart + 0.08, isShutter && wordMeta ? wordMeta.last : (glyph.end ?? fStart + 0.25));
  const optical = computeGlyphOpticalState({
    shot,
    isShutter,
    isSilk,
    isHero: Boolean(glyph.isKeyword || glyph.role === 'hero'),
    daylight,
    transparent,
    fStart,
    fEnd,
    emptyBeat: (isShutter && wordMeta ? wordMeta.emptyBeat : glyph.emptyBeat) ?? 0,
    pieceFirst: piece?.first ?? fStart,
    pieceLast: piece?.last ?? fEnd,
    pastAt: glyph.pastAt ?? Infinity,
    baseTailChar,
    baseTailUnit,
    oAlpha: o.alpha,
    oBlur: o.blur,
    transBlur,
    pieceAlpha,
    edgeFade,
    t,
  });
  return {
    visible: true,
    x,
    y,
    sx,
    sy,
    rotation,
    sharpAlpha: optical.sharpAlpha,
    stateAlpha: optical.finalStateAlpha,
    activeFocus: optical.activeFocus,
    charFocus: optical.charFocus,
    sungDone: optical.sungDone,
    o,
  };
};

export const resetTransform = reset;
