// Five-Scene Official Fusion Engine (五大官方场景基因融合引擎 · 60fps 零拐点纯白名单版):
// 1. hanabi  (花火) — Joyful / Summer climax: pure vertical ascendFlow (dx=0) + same-handedness 20°–30° relay spin + launchCurve inertia + bloomBurst.
// 2. lumiere (绘光) — Ethereal / Stage lyrical: pure central optical focusPull (dx=0, dy=0) + sweeping stage beam + lightsOut dimming + cosine breath.
// 3. metaphor(隐喻) — Dramatic / Rock / Dense Rap: single-curve silkOut opticalSnap + pre-baked inkFlood curtain + scientific figures + septic fumeFlightBridge.
// 4. diorama (镜台) — 2.5D Epic Spatial Corridor: pure center Z-perspective corridorPush (x3=0) & Y+Z corridorCrane + inverse Z portal parallax.
// 5. nebbia  (雾笺) — Sad / Rainy Night Ballad: in-place zero-drift mistDissolve & warmBreath window mist absorption + dual critically-damped nebbiaSpot columns.

import { clamp, easeSeptic, lerp, smootherstep, smoothstep } from './motion.mjs';
import { createRandom, hashString } from './random.mjs';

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
    transitions: [['ascendFlow', 1.8], ['bloomBurst', 1.2]],
  },
  lumiere: {
    openers: ['lightsOutIn', 'focusPullIn'],
    cuts: ['focusPullIn'],
    climaxOpener: 'lightsOutIn',
    transitions: [['lightsOut', 2.0], ['focusPull', 1.0]],
  },
  metaphor: {
    openers: ['opticalSnapIn', 'floodIn'],
    cuts: ['opticalSnapIn'],
    climaxOpener: 'opticalSnapIn',
    transitions: [['inkFlood', 2.4], ['opticalSnap', 1.0]],
  },
  diorama: {
    openers: ['corridorCraneIn', 'corridorPushIn'],
    cuts: ['corridorPushIn'],
    climaxOpener: 'corridorCraneIn',
    transitions: [['corridorCrane', 2.2], ['corridorPush', 1.0]],
  },
  nebbia: {
    openers: ['warmBreathIn', 'mistDissolveIn'],
    cuts: ['mistDissolveIn'],
    climaxOpener: 'warmBreathIn',
    transitions: [['warmBreath', 2.4], ['mistDissolve', 0.9]],
  },
};

/**
 * Canonical Single-Origin Continuous Handoff (`t0`) timing specifications for all certified transitions.
 */
export const CERTIFIED_TRANS_SPECS = {
  mistDissolveIn: { pairOut: 'mistDissolveOut', stagger: 0.24, inDur: 0.64, outDur: 0.56 },
  warmBreathIn: { pairOut: 'warmBreathOut', stagger: 0.34, inDur: 0.68, outDur: 0.52 },
  focusPullIn: { pairOut: 'focusPullOut', stagger: 0.14, inDur: 0.5, outDur: 0.46 },
  lightsOutIn: { pairOut: 'lightsOutOut', stagger: 0.28, inDur: 0.56, outDur: 0.26 },
  ascendFlowIn: { pairOut: 'ascendFlowOut', stagger: 0.08, inDur: 0.52, outDur: 0.48 },
  bloomBurstIn: { pairOut: 'bloomBurstOut', stagger: 0.1, inDur: 0.52, outDur: 0.46 },
  corridorPushIn: { pairOut: 'corridorPushOut', stagger: 0.1, inDur: 0.52, outDur: 0.48 },
  corridorCraneIn: { pairOut: 'corridorCraneOut', stagger: 0.12, inDur: 0.56, outDur: 0.48 },
  opticalSnapIn: { pairOut: 'opticalSnapOut', stagger: 0.08, inDur: 0.34, outDur: 0.28 },
  floodIn: { pairOut: 'floodOut', stagger: 0, inDur: 0.44, outDur: 0.44 },
};

export const CONTAINER_OWNED_OUTS = new Set([
  'mistDissolveOut',
  'warmBreathOut',
  'focusPullOut',
  'lightsOutOut',
  'ascendFlowOut',
  'bloomBurstOut',
  'corridorPushOut',
  'corridorCraneOut',
  'opticalSnapOut',
  'floodOut',
  'depthOut',
]);

export const OUT_DURATION_BY_KIND = {
  mistDissolveOut: 0.56,
  warmBreathOut: 0.52,
  focusPullOut: 0.46,
  lightsOutOut: 0.26,
  ascendFlowOut: 0.48,
  bloomBurstOut: 0.46,
  corridorPushOut: 0.48,
  corridorCraneOut: 0.48,
  opticalSnapOut: 0.28,
  floodOut: 0.44,
  depthOut: 0.36,
};

export const DIORAMA_MOVES = ['corridorPush', 'corridorCrane'];
export const METAPHOR_FIGURES = ['orbit', 'starmap', 'lattice', 'feynman'];
export const DIORAMA_FOCAL = 620;

/**
 * Intelligent 5-Scene Director Router: maps song mood, paragraph structure, temperament,
 * vocal pace and layout to one of the 5 fused official Folia visual grammars, allowing
 * organic multi-scene narrative arcs across a single song while 100% protecting sad songs.
 */
export const resolveFusionScene = ({
  calm = false,
  mood = { valence: 0.5, energy: 0.5, warmth: 0.5 },
  paragraph,
  pace = 'mid',
  layout = null,
  fusionStyle = 'auto',
  previousFusion = null,
} = {}) => {
  const explicit = normalizeFusionStyle(fusionStyle);
  if (explicit !== 'auto') {
    if (calm && explicit === 'hanabi') return 'nebbia';
    return explicit;
  }

  const valence = mood?.valence ?? 0.5;
  const songEnergy = mood?.energy ?? 0.5;
  const energy = paragraph?.energy ?? songEnergy;
  const kind = paragraph?.kind ?? 'verse';
  const temperament = paragraph?.temperament ?? 'lyrical';
  const scene = paragraph?.scene ?? 'center';
  const weather = paragraph?.weather ?? 'dust';

  // 1. Calm / Sad songs (valence < 0.45 && energy < 0.65): strictly Nebbia rainy-night intimacy,
  // weaving Lumiere stage lights-out / focus-pull on emotional chorus peaks.
  if (calm) {
    if ((kind === 'chorus' || kind === 'lift') && (paragraph?.climax || paragraph?.nth > 0 || energy >= 0.48)) {
      return previousFusion === 'lumiere' ? 'nebbia' : 'lumiere';
    }
    return 'nebbia';
  }

  // 2. Dense Rap or 浮名 World sheet: Metaphor editorial geometry + Fume overview flight bridge.
  if (pace === 'rap' || layout === 'world' || paragraph?.style === 'world') {
    return 'metaphor';
  }

  // 3. Quiet Intros, Breaths, and Outros: Nebbia for melancholic/rainy tones, Lumiere for warm/ethereal openings.
  if (kind === 'intro' || kind === 'breath' || kind === 'outro') {
    if (valence < 0.48 || weather === 'rain' || weather === 'snow') return 'nebbia';
    return 'lumiere';
  }

  // 4. Cold / Dark Driving / Dramatic Rock & High-Tension passages -> Metaphor (alternating Diorama on lifts).
  if (
    (temperament === 'dramatic' && (valence < 0.64 || energy >= 0.64 || paragraph?.motif === 'editorial'))
    || (paragraph?.style === 'shards' && valence < 0.58)
    || (valence < 0.5 && energy >= 0.64 && temperament === 'punchy')
  ) {
    if (kind === 'lift' && previousFusion === 'metaphor') return 'diorama';
    return 'metaphor';
  }

  // 5. Joyful / Bright High-Energy / Summer Festival Climax -> Hanabi (weaving Diorama 2.5D on lifts & post-Hanabi verses).
  if (valence >= 0.51 && (temperament === 'punchy' || energy >= 0.6 || paragraph?.accent === 'fireworks' || scene === 'collage')) {
    if (kind === 'lift' && !paragraph?.climax) return 'diorama';
    if (kind === 'verse' && (energy < 0.64 || previousFusion === 'hanabi')) {
      return previousFusion === 'hanabi' ? 'diorama' : (valence >= 0.68 ? 'lumiere' : 'diorama');
    }
    return 'hanabi';
  }

  // 6. Grand Pop / Epic Chorus / Spatial Momentum -> Diorama 2.5D Corridor.
  if (kind === 'chorus' || kind === 'lift' || scene === 'hero' || energy >= 0.55) {
    if (valence >= 0.56 && (paragraph?.climax || energy >= 0.62)) return 'hanabi';
    if (valence < 0.48 && temperament === 'dramatic') return 'metaphor';
    return 'diorama';
  }

  // 7. Tender / Ethereal / Lyrical Verse -> Lumiere Stage Light (or Nebbia on rainy melancholy).
  if (valence < 0.44 && (weather === 'rain' || temperament === 'gentle')) return 'nebbia';
  return 'lumiere';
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

  shots.forEach((shot, i) => {
    const para = paraMap.get(shot.paragraph);
    const scene = shot.fusionScene ?? para?.fusionScene ?? (calm ? 'nebbia' : 'lumiere');
    shot.fusionScene = scene;
    const prev = i > 0 ? shots[i - 1] : null;

    // 1. Hanabi: same-handedness relay spin (0.35–0.52 rad = 20°–30°) within a paragraph (flipping only at paragraph boundary or <=12% chance).
    if (scene === 'hanabi') {
      if (shot.paragraph !== lastHanabiPara) {
        if (lastHanabiPara >= 0 && random() < 0.65) hanabiSpinDir = -hanabiSpinDir;
        lastHanabiPara = shot.paragraph;
      } else if (random() < 0.12) {
        hanabiSpinDir = -hanabiSpinDir;
      }
      const spinAmp = clamp(0.35 + 0.13 * random() + (shot.climax ? 0.04 : 0), 0.35, 0.52);
      shot.hanabi = {
        spinDir: hanabiSpinDir,
        spinAmp,
        spinDelta: hanabiSpinDir * spinAmp,
        cruiseAmp: 0,
      };
    }

    // 2. Lumiere: volumetric stage beam sweep angle & even-push / odd-pull cosine breathing index.
    if (scene === 'lumiere') {
      beamSide = -beamSide;
      const targetAngle = beamSide * (0.18 + 0.2 * random());
      const prevAngle = prev?.lumiere?.beamAngle ?? (-targetAngle * 0.75);
      shot.lumiere = {
        beamFrom: prevAngle,
        beamAngle: targetAngle,
        beamPivotX: 0.5 - beamSide * (0.14 + 0.08 * random()),
        evenPush: shot.indexInParagraph % 2 === 0,
      };
    }

    // 3. Metaphor: minimalist scientific stroke-drawn figure selection.
    if (scene === 'metaphor') {
      shot.metaphor = {
        figure: METAPHOR_FIGURES[(i + Math.floor(random() * 2)) % METAPHOR_FIGURES.length],
      };
    }

    // 4. Diorama: pure-center Z-corridor (`corridorPush` / `corridorCrane`) with subtle 1.8° breathing roll dir.
    if (scene === 'diorama') {
      const move = shot.transIn === 'corridorCraneIn' ? 'corridorCrane' : 'corridorPush';
      const rollDir = ((shot.paragraph + i + (shot.mirror ? 1 : 0)) % 2 === 0 ? 1 : -1);
      shot.diorama = {
        move,
        rollDir,
      };
    }

    // 5. Nebbia: in-place poetic mist dissolve & warm breath window cloud (zero corner drift!).
    if (scene === 'nebbia') {
      shot.nebbia = {
        leadSec: 0.08,
        spreadDur: 0.5,
        holdDur: 0.18,
        clearDur: 0.78,
      };
    }
  });

  // Synchronize relay handedness onto the outgoing shot so old & new share the exact same angular direction across t0.
  for (let i = 0; i < shots.length - 1; i += 1) {
    const cur = shots[i];
    const next = shots[i + 1];
    cur.handoffSpinDir = next.hanabi?.spinDir ?? cur.hanabi?.spinDir ?? 1;
    cur.handoffSpinAmp = next.hanabi?.spinAmp ?? cur.hanabi?.spinAmp ?? 0.42;
    cur.handoffRollDir = next.diorama?.rollDir ?? cur.diorama?.rollDir ?? 1;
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
  const safeDenom = Math.max(focal * 0.24, focal + z3);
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
 * Computes Hanabi chorus screen-bloom intensity (`0..1`) from active paragraph & beat pulse.
 */
export const resolveHanabiBloom = ({ paragraph, plan, pulse = 0 }) => {
  if (!paragraph || plan?.calm || paragraph.fusionScene !== 'hanabi') return 0;
  const chorusWeight = paragraph.climax ? 1 : paragraph.kind === 'chorus' ? 0.78 : paragraph.kind === 'lift' ? 0.45 : 0.22;
  return clamp(chorusWeight * (0.48 + 0.52 * (paragraph.energy ?? 0.7)) + 0.28 * pulse, 0, 1);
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
export const sampleFloodWaveAlpha = (u, v) => {
  if (u <= 0.035 || u >= 0.965 || v <= 0.03 || v >= 0.97) return 0;
  const leadWave = 0.052 * Math.sin(v * Math.PI * 5 + 0.45)
    + 0.026 * Math.sin(v * Math.PI * 11 + 1.85)
    + 0.012 * Math.cos(v * Math.PI * 19 + 0.7);
  const trailWave = 0.052 * Math.sin(v * Math.PI * 5 + 2.35)
    + 0.026 * Math.cos(v * Math.PI * 9 + 1.05)
    + 0.012 * Math.sin(v * Math.PI * 17 + 2.6);
  const trailStart = 0.04 + (trailWave + 0.09) * 0.46;
  const trailEnd = trailStart + 0.21;
  const leadEnd = 0.96 - (0.09 - leadWave) * 0.46;
  const leadStart = leadEnd - 0.21;
  const inU = smootherstep(clamp((u - trailStart) / (trailEnd - trailStart)))
    * (1 - smootherstep(clamp((u - leadStart) / (leadEnd - leadStart))));
  const inV = smootherstep(clamp((v - 0.03) / 0.21))
    * (1 - smootherstep(clamp((v - 0.76) / 0.21)));
  return clamp(inU * inV);
};
