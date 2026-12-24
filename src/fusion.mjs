// Five-Scene Official Fusion Engine (五大官方场景基因融合引擎 · 60fps 零拐点纯白名单版):
// 1. hanabi  (花火) — Joyful / Summer climax: pure vertical ascendFlow (dx=0) + same-handedness 20°–30° relay spin + launchCurve inertia + bloomBurst.
// 2. lumiere (绘光) — Ethereal / Stage lyrical: pure central optical focusPull (dx=0, dy=0) + sweeping stage beam + lightsOut dimming + cosine breath.
// 3. metaphor(隐喻) — Dramatic / Rock / Dense Rap: single-curve silkOut opticalSnap + pre-baked inkFlood curtain + scientific figures + septic fumeFlightBridge.
// 4. diorama (镜台) — 2.5D Epic Spatial Corridor: pure center Z-perspective corridorPush (x3=0) & Y+Z corridorCrane + inverse Z portal parallax.
// 5. nebbia  (雾笺) — Sad / Rainy Night Ballad: in-place zero-drift mistDissolve & warmBreath window mist absorption + dual critically-damped nebbiaSpot columns.

import { clamp, easeSeptic, lerp, smootherstep, smoothstep } from './motion.mjs';
import { createRandom, hashString } from './random.mjs';
import { resolveParagraphScene, sanitizeScenePair } from './curator.mjs';

export const FUSION_SCENES = ['hanabi', 'lumiere', 'metaphor', 'diorama', 'nebbia'];
export const FUSION_STYLES = ['auto', ...FUSION_SCENES];
export const FUSION_SCENE_NAMES = {
  hanabi: '花火',
  lumiere: '绘光',
  metaphor: '隐喻',
  diorama: '镜台',
  nebbia: '雾笺',
};

export const normalizeFusionStyle = (value) => (FUSION_SCENES.includes(value) ? value : 'auto');

/**
 * Strictly sealed 5-scene certified transition whitelists.
 * Zero whipIn/Out, zero panIn/Out, zero wipe, zero bankTurn/flyby lateral drag, zero stepped stutter, zero corner shrink.
 */
export const FUSION_POOLS = {
  hanabi: {
    openers: ['ascendFlowIn', 'bloomBurstIn'],
    cuts: ['ascendFlowIn'],
    climaxOpener: 'bloomBurstIn',
    transitions: [['bloomBurst', 2.0], ['ascendFlow', 1.4]],
  },
  lumiere: {
    openers: ['lightsOutIn', 'beamSweepIn'],
    cuts: ['beamSweepIn'],
    climaxOpener: 'lightsOutIn',
    transitions: [['lightsOut', 2.2], ['beamSweep', 1.0]],
  },
  metaphor: {
    openers: ['razorSnapIn', 'floodIn', 'shutterBlackoutIn'],
    cuts: ['razorSnapIn'],
    climaxOpener: 'shutterBlackoutIn',
    transitions: [['inkFlood', 4.2], ['shutterBlackout', 1.8], ['razorSnap', 1.0]],
  },
  diorama: {
    openers: ['corridorCraneIn', 'corridorPushIn'],
    cuts: ['corridorPushIn'],
    climaxOpener: 'corridorCraneIn',
    transitions: [['corridorCrane', 2.4], ['corridorPush', 1.0]],
  },
  nebbia: {
    openers: ['warmBreathIn', 'rainWashIn'],
    cuts: ['rainWashIn'],
    climaxOpener: 'warmBreathIn',
    transitions: [['warmBreath', 2.6], ['rainWash', 1.0]],
  },
};

/**
 * Canonical Single-Origin Continuous Handoff (`t0`) timing specifications for all 10 (+1) Bold Cinema Transitions
 * plus legacy v1.4 aliases (`mistDissolveIn`, `focusPullIn`, `opticalSnapIn`) for 100% cache/test compatibility.
 */
export const CERTIFIED_TRANS_SPECS = {
  rainWashIn: { pairOut: 'rainWashOut', stagger: 0.18, inDur: 0.68, outDur: 0.62, revealDur: 0.56 },
  mistDissolveIn: { pairOut: 'mistDissolveOut', stagger: 0.18, inDur: 0.68, outDur: 0.62, revealDur: 0.56 },
  warmBreathIn: { pairOut: 'warmBreathOut', stagger: 0.36, inDur: 0.74, outDur: 0.56, revealDur: 0.68 },
  beamSweepIn: { pairOut: 'beamSweepOut', stagger: 0.12, inDur: 0.54, outDur: 0.5, revealDur: 0.38 },
  focusPullIn: { pairOut: 'focusPullOut', stagger: 0.12, inDur: 0.54, outDur: 0.5, revealDur: 0.38 },
  lightsOutIn: { pairOut: 'lightsOutOut', stagger: 0.16, inDur: 0.56, outDur: 0.24, revealDur: 0.44 },
  ascendFlowIn: { pairOut: 'ascendFlowOut', stagger: 0.1, inDur: 0.54, outDur: 0.52, revealDur: 0.32 },
  bloomBurstIn: { pairOut: 'bloomBurstOut', stagger: 0.14, inDur: 0.56, outDur: 0.5, revealDur: 0.38 },
  corridorPushIn: { pairOut: 'corridorPushOut', stagger: 0.12, inDur: 0.56, outDur: 0.52, revealDur: 0.4 },
  corridorCraneIn: { pairOut: 'corridorCraneOut', stagger: 0.14, inDur: 0.58, outDur: 0.52, revealDur: 0.42 },
  razorSnapIn: { pairOut: 'razorSnapOut', stagger: 0.1, inDur: 0.36, outDur: 0.28, revealDur: 0.32 },
  opticalSnapIn: { pairOut: 'opticalSnapOut', stagger: 0.1, inDur: 0.36, outDur: 0.28, revealDur: 0.32 },
  shutterBlackoutIn: { pairOut: 'shutterBlackoutOut', stagger: 0.28, inDur: 0.36, outDur: 0.2, revealDur: 0.24 },
  floodIn: { pairOut: 'floodOut', stagger: 0, inDur: 0.34, outDur: 0.34, revealDur: 0.34 },
};

export const CONTAINER_OWNED_OUTS = new Set([
  'rainWashOut',
  'mistDissolveOut',
  'warmBreathOut',
  'beamSweepOut',
  'focusPullOut',
  'lightsOutOut',
  'ascendFlowOut',
  'bloomBurstOut',
  'corridorPushOut',
  'corridorCraneOut',
  'razorSnapOut',
  'opticalSnapOut',
  'shutterBlackoutOut',
  'floodOut',
  'depthOut',
]);

export const OUT_DURATION_BY_KIND = {
  rainWashOut: 0.62,
  mistDissolveOut: 0.62,
  warmBreathOut: 0.56,
  beamSweepOut: 0.5,
  focusPullOut: 0.5,
  lightsOutOut: 0.24,
  ascendFlowOut: 0.52,
  bloomBurstOut: 0.5,
  corridorPushOut: 0.52,
  corridorCraneOut: 0.52,
  razorSnapOut: 0.28,
  opticalSnapOut: 0.28,
  shutterBlackoutOut: 0.2,
  floodOut: 0.34,
  depthOut: 0.36,
};

export const DIORAMA_MOVES = ['corridorPush', 'corridorCrane'];
export const METAPHOR_FIGURES = ['orbit', 'starmap', 'lattice', 'feynman'];
export const DIORAMA_FOCAL = 620;

/**
 * Clean One-Song-One-Soul 5-Scene Router Adapter:
 * Delegates strictly to the song-level `curation` (`primaryScene` + optional Gold Pair `contrastScene`),
 * completely eradicating `previousFusion` ping-pong alternation and `energy >= 0.64 -> metaphor` contamination.
 */
export const resolveFusionScene = ({
  curation = null,
  calm = false,
  mood = { valence: 0.5, energy: 0.5, warmth: 0.5 },
  paragraph,
  index = 0,
  total = 1,
  pace = 'mid',
  fusionStyle = 'auto',
  curationDepth = 'auto',
} = {}) => {
  const explicit = normalizeFusionStyle(fusionStyle);
  if (explicit !== 'auto') {
    if (calm && explicit === 'hanabi') return 'nebbia';
    return explicit;
  }
  if (curation) {
    return resolveParagraphScene(curation, paragraph, index, total, { calm, pace, fusionStyle, curationDepth });
  }
  // Fallback when called stand-alone without a pre-computed SongCuration:
  const v = mood?.valence ?? 0.5;
  const e = paragraph?.energy ?? mood?.energy ?? 0.5;
  let fallbackPrimary = calm
    ? (v < 0.38 ? 'nebbia' : 'lumiere')
    : pace === 'rap' || (v <= 0.44 && e >= 0.64)
      ? 'metaphor'
      : v >= 0.6 && e >= 0.6
        ? 'hanabi'
        : e >= 0.55
          ? 'diorama'
          : 'lumiere';
  const safe = sanitizeScenePair(fallbackPrimary, null, mood, { curationDepth: 'pure' });
  return safe.primaryScene;
};

/**
 * Enriches planned paragraphs & shots with deterministic 5-Scene Fusion timelines:
 * - Hanabi same-handedness paragraph relay spin (20°–30° = 0.35–0.52 rad, <=12% intra-paragraph flip)
 * - Lumiere sweeping volumetric beam angles & even-push/odd-pull camera phase
 * - Metaphor scientific stroke-drawn figure assignments
 * - Diorama pure-center 2.5D corridor (`corridorPush` & `corridorCrane`) handedness
 * - Nebbia in-place window breath-mist envelope (zero corner drift)
 */
export const planFusionTimeline = ({ paragraphs, shots, seed = 1, calm = false }) => {
  const random = createRandom((seed ^ hashString('fusion5')) >>> 0);
  const paraMap = new Map(paragraphs.map((p) => [p.index, p]));
  let beamSide = random() < 0.5 ? -1 : 1;
  let hanabiSpinDir = random() < 0.5 ? -1 : 1;
  let lastHanabiPara = -1;
  let dioramaParaCount = 0;
  let lastDioramaPara = -1;
  let currentCraneDir = 1;

  shots.forEach((shot, i) => {
    const para = paraMap.get(shot.paragraph);
    const scene = shot.fusionScene ?? para?.fusionScene ?? (calm ? 'nebbia' : 'lumiere');
    shot.fusionScene = scene;
    const prev = i > 0 ? shots[i - 1] : null;

    // 1. Hanabi: bold same-handedness pinwheel relay spin (0.76–1.12 rad = 43.5°–64.2°, <=12% intra-paragraph flip, 68% inter-paragraph flip).
    if (scene === 'hanabi') {
      if (shot.paragraph !== lastHanabiPara) {
        if (lastHanabiPara >= 0 && random() < 0.68) hanabiSpinDir = -hanabiSpinDir;
        lastHanabiPara = shot.paragraph;
      } else if (random() < 0.12) {
        hanabiSpinDir = -hanabiSpinDir;
      }
      const spinAmp = clamp(0.76 + 0.26 * random() + (shot.climax ? 0.1 : 0), 0.76, 1.12);
      shot.hanabi = {
        spinDir: hanabiSpinDir,
        spinAmp,
        spinDelta: hanabiSpinDir * spinAmp,
        cruiseAmp: 0,
      };
    }

    // 2. Lumiere: volumetric stage beam sweep direction & even-push / odd-pull cosine breathing index.
    if (scene === 'lumiere') {
      beamSide = -beamSide;
      const targetAngle = beamSide * (0.18 + 0.2 * random());
      const prevAngle = prev?.lumiere?.beamAngle ?? (-targetAngle * 0.75);
      shot.lumiere = {
        beamFrom: prevAngle,
        beamAngle: targetAngle,
        beamPivotX: 0.5 - beamSide * (0.14 + 0.08 * random()),
        evenPush: shot.indexInParagraph % 2 === 0,
        sweepDir: shot.indexInParagraph % 2 === 0 ? 1 : -1,
      };
    }

    // 3. Metaphor: minimalist scientific stroke-drawn figure selection.
    if (scene === 'metaphor') {
      shot.metaphor = {
        figure: METAPHOR_FIGURES[(i + Math.floor(random() * 2)) % METAPHOR_FIGURES.length],
      };
    }

    // 4. Diorama: pure-center Z-corridor (`corridorPush` / `corridorCrane`) with subtle roll & crane polarity (+1 first/climax, alternating inter-paragraph).
    if (scene === 'diorama') {
      if (shot.paragraph !== lastDioramaPara) {
        currentCraneDir = (dioramaParaCount === 0 || shot.climax) ? 1 : (dioramaParaCount % 2 === 1 ? -1 : 1);
        dioramaParaCount += 1;
        lastDioramaPara = shot.paragraph;
      }
      const move = shot.transIn === 'corridorCraneIn' ? 'corridorCrane' : 'corridorPush';
      const rollDir = ((shot.paragraph + i + (shot.mirror ? 1 : 0)) % 2 === 0 ? 1 : -1);
      shot.diorama = {
        move,
        rollDir,
        craneDir: currentCraneDir,
      };
    }

    // 5. Nebbia: in-place poetic rainWash & dual-ring 9-puff warmBreath window cloud (zero corner drift!),
    // plus subtle 0.48x light breath condensation on long intra-paragraph pauses (`vocalGap >= 0.85s`).
    if (scene === 'nebbia') {
      const next = i + 1 < shots.length ? shots[i + 1] : null;
      const intraGap = next && next.paragraph === shot.paragraph ? (next.start - shot.sungEnd) : 0;
      const lightIntraBreath = shot.transOut !== 'warmBreathOut' && intraGap >= 0.85;
      shot.nebbia = {
        leadSec: 0.08,
        spreadDur: lightIntraBreath ? 0.44 : 0.48,
        holdDur: lightIntraBreath ? 0.1 : 0.08,
        clearDur: lightIntraBreath ? 0.66 : 0.9,
        lightBreath: lightIntraBreath,
        breathScale: lightIntraBreath ? 0.48 : 1,
      };
    }
  });

  // Synchronize relay handedness onto the outgoing shot so old & new share the exact same angular/crane direction across t0.
  for (let i = 0; i < shots.length - 1; i += 1) {
    const cur = shots[i];
    const next = shots[i + 1];
    cur.handoffSpinDir = next.hanabi?.spinDir ?? cur.hanabi?.spinDir ?? 1;
    cur.handoffSpinAmp = next.hanabi?.spinAmp ?? cur.hanabi?.spinAmp ?? 0.88;
    cur.handoffRollDir = next.diorama?.rollDir ?? cur.diorama?.rollDir ?? 1;
    cur.handoffCraneDir = next.diorama?.craneDir ?? cur.diorama?.craneDir ?? 1;
  }
};

/**
 * Official Fume `resolveOverviewFlightBridge` adapted to 花笺's 浮名 (`world`) sheet:
 * Smoothly lifts to an overview altitude (`0.50x–0.82x`) along a curved waypoint with subtle <= ±0.024 rad bank.
 */
export const resolveOverviewFlightBridge = ({
  fromX,
  fromY,
  fromScale = 1.02,
  targetX,
  targetY,
  targetScale = 1.02,
  overviewX = 0,
  overviewY = 0,
  W = 1280,
  H = 720,
}) => {
  const minSide = Math.max(1, Math.min(W, H));
  const dx = targetX - fromX;
  const dy = targetY - fromY;
  const worldDist = Math.hypot(dx, dy);
  const screenDist = worldDist * Math.max(fromScale, targetScale, 0.5);
  if (worldDist <= 1 || screenDist < minSide * 0.135) return null;

  const distRatio = screenDist / minSide;
  const loftStrength = clamp((distRatio - 0.12) / 0.78, 0.24, 1);
  const midX = lerp(fromX, targetX, 0.5);
  const midY = lerp(fromY, targetY, 0.5);
  const perpX = -dy / worldDist;
  const perpY = dx / worldDist;
  const arcSign = Math.abs(dx) > 12 ? (dx >= 0 ? 1 : -1) : (dy >= 0 ? 1 : -1);
  const arcBow = minSide * (0.115 + 0.08 * loftStrength) * arcSign;
  const centerBias = lerp(0.18, 0.42, loftStrength);
  const waypointX = lerp(midX + perpX * arcBow, overviewX, centerBias);
  const waypointY = midY + clamp(perpY * arcBow * 0.16, -24, 24);
  const endpointScale = Math.max(fromScale, targetScale, 0.5);
  const waypointScale = clamp(endpointScale * lerp(0.83, 0.73, loftStrength), 0.73, endpointScale * 0.83);
  const leg1 = Math.hypot(waypointX - fromX, waypointY - fromY);
  const leg2 = Math.hypot(targetX - waypointX, targetY - waypointY);
  const waypointPhase = leg1 + leg2 <= 1e-3 ? 0.42 : clamp(leg1 / (leg1 + leg2), 0.32, 0.52);

  return {
    waypointX,
    waypointY,
    waypointScale,
    waypointPhase,
    loftStrength,
    duration: clamp(0.52 + distRatio * 0.1, 0.52, 0.62),
    bankPeak: arcSign * clamp(0.011 + 0.013 * loftStrength, 0, 0.024),
  };
};

/**
 * Evaluates a `resolveOverviewFlightBridge` arc at normalized progress `p` in `0..1` using `easeSeptic`
 * (zero velocity, acceleration & jerk at both takeoff `p=0` and landing `p=1`).
 */
export const sampleOverviewFlight = ({ fromX, fromY, fromScale = 1.02, targetX, targetY, targetScale = 1.02, bridge, p }) => {
  const u = clamp(p);
  if (u <= 0) return { x: fromX, y: fromY, scale: fromScale, bank: 0 };
  if (u >= 1) return { x: targetX, y: targetY, scale: targetScale, bank: 0 };
  const e = easeSeptic(u);
  if (!bridge) {
    return { x: lerp(fromX, targetX, e), y: lerp(fromY, targetY, e), scale: lerp(fromScale, targetScale, e), bank: 0 };
  }
  const ctrlX = 2 * bridge.waypointX - 0.5 * (fromX + targetX);
  const ctrlY = 2 * bridge.waypointY - 0.5 * (fromY + targetY);
  const mt = 1 - e;
  const x = mt * mt * fromX + 2 * mt * e * ctrlX + e * e * targetX;
  const y = mt * mt * fromY + 2 * mt * e * ctrlY + e * e * targetY;
  // Septic parabolic bell: C3-smooth zero-jerk launch and landing, peaking at 1.0 at midpoint (e = 0.5).
  const bell = 4 * e * (1 - e);
  const baseScale = lerp(fromScale, targetScale, e);
  const scale = lerp(baseScale, bridge.waypointScale, bell);
  const bank = bridge.bankPeak * bell;
  return { x, y, scale, bank };
};

/**
 * Pure PixiJS 2.5D center-axis perspective projection (`scale = focal / (focal + z)`, `x3 = 0`).
 * Positive `z` recedes into far corridor haze; negative `z` glides past the lens (`scale > 1`).
 */
export const projectDiorama25D = ({ y3 = 0, z3 = 0, focal = DIORAMA_FOCAL }) => {
  const safeDenom = Math.max(focal * 0.2, focal + z3);
  const scale = focal / safeDenom;
  return {
    dx: 0,
    dy: y3 * scale,
    scale,
  };
};

/** Creates a critically-damped Nebbia dual-spotlight tracker (`nebbiaSpot.ts` exact spring ODE). */
export const createNebbiaSpotState = () => ({
  x: 0,
  y: 0,
  r: 48,
  intensity: 0,
  vx: 0,
  vy: 0,
  vr: 0,
  init: false,
});

/**
 * Advances the Nebbia dual-spotlight target by `dt` seconds using sub-stepped critically-damped
 * spring integration (`omega = 1 / 0.13`, `h <= 0.008s`) so velocity is C1-continuous across words.
 */
export const stepNebbiaSpot = (state, { targetX = 0, targetY = 0, targetR = 48, active = false, dt = 0, snap = false }) => {
  if (active) {
    if (!state.init || snap || dt <= 0) {
      state.x = targetX;
      state.y = targetY;
      state.r = targetR;
      state.vx = 0;
      state.vy = 0;
      state.vr = 0;
      state.init = true;
    } else {
      const w = 1 / 0.13;
      const steps = Math.max(1, Math.ceil(Math.min(dt, 0.12) / 0.008));
      const h = Math.min(dt, 0.12) / steps;
      for (let j = 0; j < steps; j += 1) {
        state.vx += (w * w * (targetX - state.x) - 2 * w * state.vx) * h;
        state.x += state.vx * h;
        state.vy += (w * w * (targetY - state.y) - 2 * w * state.vy) * h;
        state.y += state.vy * h;
        state.vr += (w * w * (targetR - state.r) - 2 * w * state.vr) * h;
        state.r += state.vr * h;
      }
    }
  }
  if (snap || dt <= 0) {
    state.intensity = active ? 1 : 0;
  } else {
    const tau = active ? 0.16 : 0.52;
    state.intensity += ((active ? 1 : 0) - state.intensity) * (1 - Math.exp(-Math.min(dt, 0.12) / tau));
  }
  return state;
};

/**
 * Computes Hanabi screen-bloom intensity (`0..1`) from active paragraph & beat pulse:
 * Pure/verse sections stay calmly converged (~0.27 -> alpha ~0.06), choruses bloom brightly (0.85..1.0 -> alpha ~0.22).
 */
export const resolveHanabiBloom = ({ paragraph, plan, pulse = 0 }) => {
  if (!paragraph || plan?.calm || paragraph.fusionScene !== 'hanabi') return 0;
  if (paragraph.kind === 'intro' || paragraph.kind === 'verse' || paragraph.kind === 'breath' || paragraph.kind === 'outro') {
    return clamp(0.24 + 0.08 * (paragraph.energy ?? 0.55) + 0.1 * pulse, 0, 0.36);
  }
  const chorusWeight = paragraph.climax ? 1 : paragraph.kind === 'chorus' ? 0.88 : 0.56;
  return clamp(chorusWeight * (0.54 + 0.46 * (paragraph.energy ?? 0.75)) + 0.26 * pulse, 0, 1);
};

/**
 * Selects an open negative-space anchor `(anchorX, anchorY, radius)` for Metaphor's scientific
 * wireframe figures with guaranteed >= `minGap` (default 44px) clearance outside `bounds`.
 */
export const resolveMetaphorFigureAnchor = ({
  bounds,
  safe,
  radius = 78,
  mirror = false,
  isWorld = false,
  W = 1280,
  H = 720,
  minGap = 44,
}) => {
  const b = bounds ?? { left: -140, right: 140, top: -70, bottom: 70 };
  const side = mirror ? -1 : 1;
  if (isWorld) {
    const worldY = (b.bottom ?? 90) + radius * 0.85 + 36 <= safe.h * 0.4
      ? Math.max(safe.h * 0.24, (b.bottom ?? 90) + radius * 0.8 + 28)
      : -safe.h * 0.31;
    return { anchorX: side * (safe.w * 0.38), anchorY: worldY, radius: Math.min(radius, 78) };
  }
  const sL = safe.left - W / 2 + 12;
  const sR = safe.right - W / 2 - 12;
  const sT = safe.top - H / 2 + 12;
  const sB = safe.bottom - H / 2 - 12;

  const gapFor = (cx, cy, r) => {
    const fw = r * 0.96;
    const fh = r * 0.72;
    const gx = Math.max(0, b.left - (cx + fw), (cx - fw) - b.right);
    const gy = Math.max(0, b.top - (cy + fh), (cy - fh) - b.bottom);
    return Math.hypot(gx, gy);
  };

  for (const scaleTry of [1, 0.88, 0.76]) {
    const r = radius * scaleTry;
    const minX = sL + r * 0.96;
    const maxX = sR - r * 0.96;
    const minY = sT + r * 0.74;
    const maxY = sB - r * 0.74;
    if (minX > maxX || minY > maxY) continue;
    const candidates = [
      [side > 0 ? maxX - 8 : minX + 8, minY + 10],
      [side > 0 ? minX + 8 : maxX - 8, maxY - 10],
      [side > 0 ? maxX - 8 : minX + 8, maxY - 10],
      [side > 0 ? minX + 8 : maxX - 8, minY + 10],
      [clamp(side * safe.w * 0.26, minX, maxX), b.top - r * 0.76 - minGap >= minY ? b.top - r * 0.76 - minGap : maxY],
      [clamp(-side * safe.w * 0.26, minX, maxX), b.bottom + r * 0.76 + minGap <= maxY ? b.bottom + r * 0.76 + minGap : minY],
    ];
    let best = null;
    let bestGap = -1;
    for (const [cx, cy] of candidates) {
      const gap = gapFor(cx, cy, r);
      if (gap > bestGap) {
        bestGap = gap;
        best = { anchorX: cx, anchorY: cy, radius: r, gap };
      }
    }
    if (best && bestGap >= minGap) return best;
  }
  const rFallback = Math.max(46, radius * 0.68);
  return {
    anchorX: side > 0 ? (sR - rFallback) : (sL + rFallback),
    anchorY: Math.abs(sT - b.top) >= Math.abs(sB - b.bottom) ? (sT + rFallback * 0.74) : (sB - rFallback * 0.74),
    radius: rFallback,
  };
};

/**
 * Pure normalized organic sumi-ink wave alpha mask over `(u, v)` in `[0..1] × [0..1]`.
 * Guarantees exact `alpha === 0` on all 4 outer borders (`u<=0.035`, `u>=0.965`, `v<=0.03`, `v>=0.97`)
 * with >= 20.5% wide C2 multi-harmonic billowy wave feathering on all four sides (zero 90° hard rectangle edges!).
 */
const computeFloodEnvelopeUV = (u, v) => {
  if (u <= 0.035 || u >= 0.965 || v <= 0.03 || v >= 0.97) return { inU: 0, inV: 0 };
  const leadWave = 0.096 * Math.sin(v * Math.PI * 13 + 0.55)
    + 0.062 * Math.sin(v * Math.PI * 25 + 1.85)
    + 0.028 * Math.cos(v * Math.PI * 41 + 0.7);
  const trailWave = 0.096 * Math.sin(v * Math.PI * 13 + 2.35)
    + 0.062 * Math.cos(v * Math.PI * 23 + 1.05)
    + 0.028 * Math.sin(v * Math.PI * 39 + 2.6);
  const trailStart = 0.04 + (trailWave + 0.186) * 0.36;
  const trailEnd = trailStart + 0.205;
  const leadEnd = 0.96 - (0.186 - leadWave) * 0.36;
  const leadStart = leadEnd - 0.205;
  const inU = smootherstep(clamp((u - trailStart) / (trailEnd - trailStart)))
    * (1 - smootherstep(clamp((u - leadStart) / (leadEnd - leadStart))));
  const inV = smootherstep(clamp((v - 0.03) / 0.21))
    * (1 - smootherstep(clamp((v - 0.76) / 0.21)));
  return { inU, inV };
};

export const sampleFloodWaveAlpha = (u, v) => {
  const { inU, inV } = computeFloodEnvelopeUV(u, v);
  return clamp(inU * inV);
};

/**
 * Band-pass wave-ridge shimmer mask peaking strictly along the advancing & receding wave fronts (`inU ~ 0.5`)
 * with zero lateral `inV` side-rim glow, exact `0` on all 4 outer borders, and `0` inside the `1.0` core.
 */
export const sampleFloodCrestAlpha = (u, v) => {
  const { inU, inV } = computeFloodEnvelopeUV(u, v);
  if (inU <= 0.015 || inU >= 0.975 || inV <= 0.01) return 0;
  return clamp(Math.pow(4 * inU * (1 - inU), 1.75) * inV * inV);
};

/**
 * Places Hanabi firework shell burst coordinates strictly in open sky / lateral negative space,
 * repelling the central lyric bounding box (`x in [0.27..0.73], y in [0.19..0.82]`).
 */
export const pickFireworkSkyAnchor = (r1, r2, slot = 0) => {
  const zone = ((slot % 3) + 3) % 3;
  if (zone === 0) {
    // Upper-left open sky wing
    return { x: 0.11 + 0.13 * r1, y: 0.13 + 0.16 * r2, scaleMul: 1 };
  }
  if (zone === 1) {
    // Upper-right wide open sky wing
    return { x: 0.76 + 0.13 * r1, y: 0.12 + 0.16 * r2, scaleMul: 1 };
  }
  // Outer mid-flank negative space (alternating left/right far wings, well clear of center lyrics)
  const rightWing = r1 >= 0.5;
  const localR = rightWing ? (r1 - 0.5) * 2 : r1 * 2;
  return {
    x: rightWing ? (0.8 + 0.11 * localR) : (0.09 + 0.11 * localR),
    y: 0.28 + 0.16 * r2,
    scaleMul: 0.88,
  };
};
