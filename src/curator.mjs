// One-Song-One-Soul (一首歌一灵魂) Single-Song 1~2 Scene Curation Engine:
// Enforces the constitutional invariant `uniqueScenes.size <= 2` across every song,
// sealing 7 Gold Pairs, blocking 6 Illegal Pair categories, providing Pure-First
// local & legacy v1/v2 curation, and defining differentiated 5-scene signature profiles.

import { clamp } from './motion.mjs';
import { analyzeLyricCadence, analyzeRainAndComfort, resolveAudioBpm, scoreSceneLexicons } from './mood.mjs';

export const FUSION_SCENES = ['hanabi', 'lumiere', 'metaphor', 'diorama', 'nebbia'];
export const FUSION_SCENE_NAMES = {
  hanabi: '花火',
  lumiere: '绘光',
  metaphor: '隐喻',
  diorama: '镜台',
  nebbia: '雾笺',
};

export const CURATION_DEPTHS = ['auto', 'pure'];
export const normalizeCurationDepth = (value) => (value === 'pure' ? 'pure' : 'auto');

const SCENE_ALIAS_MAP = {
  hanabi: 'hanabi',
  花火: 'hanabi',
  firework: 'hanabi',
  fireworks: 'hanabi',
  lumiere: 'lumiere',
  lumière: 'lumiere',
  绘光: 'lumiere',
  繪光: 'lumiere',
  metaphor: 'metaphor',
  隐喻: 'metaphor',
  隱喻: 'metaphor',
  diorama: 'diorama',
  镜台: 'diorama',
  鏡台: 'diorama',
  '镜台2.5d': 'diorama',
  nebbia: 'nebbia',
  雾笺: 'nebbia',
  霧箋: 'nebbia',
};

const NULL_SCENE_TOKENS = new Set(['', 'none', 'null', 'nil', 'pure', 'single', '无', '纯享', '单场景']);

export const normalizeSceneAlias = (value) => {
  if (value === null || value === undefined) return null;
  const key = String(value).trim().toLowerCase().replace(/\s+/g, '');
  if (NULL_SCENE_TOKENS.has(key)) return null;
  return Object.hasOwn(SCENE_ALIAS_MAP, key) ? SCENE_ALIAS_MAP[key] : null;
};

/**
 * The ONLY 7 legal 1+1 (`primaryScene -> contrastScene`) Gold Pairs in 花笺.
 */
export const GOLD_PAIRS = [
  { id: 'G1', primary: 'nebbia', contrast: 'lumiere', defaultScope: 'chorus_all', reason: '雨夜克制独白，副歌光束破云释怀' },
  { id: 'G2', primary: 'nebbia', contrast: 'metaphor', defaultScope: 'chorus_all', reason: '静夜压抑低吟，高潮冷峻撕裂爆发' },
  { id: 'G3', primary: 'lumiere', contrast: 'diorama', defaultScope: 'chorus_all', reason: '剧场微光铺陈，副歌推开史诗长廊' },
  { id: 'G4', primary: 'lumiere', contrast: 'hanabi', defaultScope: 'chorus_all', reason: '星芒温柔叙事，副歌暖金烟花绽放' },
  { id: 'G5', primary: 'diorama', contrast: 'hanabi', defaultScope: 'chorus_all', reason: '阔步疾驰蓄势，副歌盛典烟花引爆' },
  { id: 'G6', primary: 'diorama', contrast: 'metaphor', defaultScope: 'chorus_all', reason: '冷峻长廊穿行，高潮玄墨海报爆裂' },
  { id: 'G7', primary: 'lumiere', contrast: 'metaphor', defaultScope: 'rap_or_bridge', reason: '空灵抒情底色，突入锋利解构高潮' },
];

const GOLD_PAIR_MAP = new Map(GOLD_PAIRS.map((item) => [`${item.primary}->${item.contrast}`, item]));

export const isGoldPair = (primary, contrast) => Boolean(primary && contrast && GOLD_PAIR_MAP.has(`${primary}->${contrast}`));

/**
 * The 6 constitutional Illegal Pair categories permanently blocked by `sanitizeScenePair`.
 */
export const ILLEGAL_PAIRS = [
  { id: 'I1', name: 'nebbia_hanabi', label: '冰火割裂禁区（nebbia ↔ hanabi）' },
  { id: 'I2', name: 'metaphor_hanabi', label: '气质对冲禁区（metaphor ↔ hanabi）' },
  { id: 'I3', name: 'hanabi_lead_out', label: '主次倒置禁区（hanabi -> 其他场景）' },
  { id: 'I4', name: 'metaphor_lead_out', label: '泄气降维禁区（metaphor -> 其他场景）' },
  { id: 'I5', name: 'nebbia_diorama', label: '尺度断裂禁区（nebbia ↔ diorama）' },
  { id: 'I6', name: 'diorama_downgrade', label: '副歌降维禁区（diorama -> nebbia/lumiere）' },
];

export const classifyIllegalPair = (primary, contrast) => {
  if (!primary || !contrast || primary === contrast) return null;
  if ((primary === 'nebbia' && contrast === 'hanabi') || (primary === 'hanabi' && contrast === 'nebbia')) return 'nebbia_hanabi';
  if ((primary === 'metaphor' && contrast === 'hanabi') || (primary === 'hanabi' && contrast === 'metaphor')) return 'metaphor_hanabi';
  if (primary === 'hanabi') return 'hanabi_lead_out';
  if (primary === 'metaphor') return 'metaphor_lead_out';
  if ((primary === 'nebbia' && contrast === 'diorama') || (primary === 'diorama' && contrast === 'nebbia')) return 'nebbia_diorama';
  if (primary === 'diorama' && (contrast === 'nebbia' || contrast === 'lumiere')) return 'diorama_downgrade';
  if (!isGoldPair(primary, contrast)) return 'unlisted_downgrade';
  return null;
};

const PURE_REASONS = {
  nebbia: '雨夜窗雾与双色街灯一镜到底',
  lumiere: '剧场丁达尔体积光束纯粹吟唱',
  hanabi: '盛夏胶片晚霞与烟花全程欢腾',
  metaphor: '冷峻瑞士巨字海报与玄墨解构',
  diorama: '2.5D 三层建筑长廊史诗推进',
};

/**
 * Normalizes and enforces legal `[primaryScene, contrastScene]` selection:
 * - Remaps aliases, enforces calm/joyful safety rails, and silently remediates any illegal pair.
 */
export const sanitizeScenePair = (rawPrimary, rawContrast = null, mood = null, options = {}) => {
  const v = mood?.valence ?? 0.5;
  const e = mood?.energy ?? 0.5;
  const w = mood?.warmth ?? 0.5;
  const calm = v < 0.45 && e < 0.65;
  const verySadQuiet = v < 0.4 && e < 0.56;
  const pureBright = v >= 0.72 && e >= 0.66 && !options.hasRap;

  let primary = normalizeSceneAlias(rawPrimary);
  let contrast = normalizeSceneAlias(rawContrast);

  if (!primary) {
    if (calm) primary = v < 0.35 ? 'nebbia' : 'lumiere';
    else if (v >= 0.64 && e >= 0.62) primary = 'hanabi';
    else if (v <= 0.42 && e >= 0.64) primary = 'metaphor';
    else if (e >= 0.56) primary = 'diorama';
    else primary = 'lumiere';
  }

  // Hard mood guardrails & runtime warm/cozy self-healing on `primaryScene` (skipped when user explicitly locks a single scene).
  if (calm && primary === 'hanabi') primary = v < 0.35 ? 'nebbia' : 'lumiere';
  if (!options.explicitLock) {
    if (verySadQuiet && (primary === 'metaphor' || primary === 'diorama')) primary = v < 0.35 ? 'nebbia' : 'lumiere';
    if (pureBright && (primary === 'nebbia' || primary === 'metaphor')) primary = 'hanabi';

    // Tier-1 Self-Healing: warm, cozy, romantic, healing or positive chill tracks (cached v1-v3 or fresh AI) must route to `lumiere` (or `diorama`), never sad `nebbia`!
    if (primary === 'nebbia') {
      const rc = options.rainComfort ?? analyzeRainAndComfort({
        analysis: options.analysis ?? null,
        song: options.song ?? null,
        summary: mood?.summary ?? '',
        moodArc: mood?.moodArc ?? '',
      });
      const positiveOrWarm = (v >= 0.45 && !(rc.hasExplicitRain && rc.hasGriefSignal))
        || (v >= 0.4 && w >= 0.48 && !rc.hasExplicitRain && !rc.hasGriefSignal)
        || rc.hasWarmComfort;
      if (positiveOrWarm) {
        const useDiorama = e >= 0.6 && v >= 0.46 && (contrast === 'metaphor' || mood?.motif === 'editorial' || mood?.motif === 'geometric');
        primary = useDiorama ? 'diorama' : 'lumiere';
        if (contrast === 'lumiere' && primary === 'lumiere') {
          contrast = e >= 0.58 ? 'diorama' : null;
        }
      }
    }
  }

  if (options.curationDepth === 'pure' || !contrast || contrast === primary) {
    return { primaryScene: primary, contrastScene: null, goldPair: null };
  }

  // Silent remediation of illegal or mood-conflicting contrastScene.
  if (primary === 'hanabi' || primary === 'metaphor') {
    contrast = null;
  } else if (primary === 'nebbia') {
    if (contrast === 'hanabi') {
      contrast = (!calm && e >= 0.64 && v <= 0.42) ? 'metaphor' : (e >= 0.44 ? 'lumiere' : null);
    } else if (contrast === 'diorama') {
      contrast = 'lumiere';
    } else if (contrast === 'metaphor' && verySadQuiet && !options.hasRap && !options.hasHighPeak) {
      contrast = e >= 0.46 ? 'lumiere' : null;
    }
  } else if (primary === 'lumiere') {
    if (contrast === 'nebbia') {
      if (v < 0.4) {
        primary = 'nebbia';
        contrast = 'lumiere';
      } else {
        contrast = null;
      }
    } else if (contrast === 'hanabi' && calm) {
      contrast = null;
    } else if (contrast === 'metaphor' && (pureBright || (verySadQuiet && !options.hasRap))) {
      contrast = pureBright ? 'hanabi' : null;
    }
  } else if (primary === 'diorama') {
    if (contrast === 'nebbia' || contrast === 'lumiere') {
      contrast = null;
    } else if (contrast === 'hanabi' && v < 0.5) {
      contrast = e >= 0.66 && v <= 0.46 ? 'metaphor' : null;
    } else if (contrast === 'metaphor' && pureBright) {
      contrast = 'hanabi';
    }
  }

  if (!contrast || contrast === primary || !isGoldPair(primary, contrast)) {
    return { primaryScene: primary, contrastScene: null, goldPair: null };
  }
  return {
    primaryScene: primary,
    contrastScene: contrast,
    goldPair: GOLD_PAIR_MAP.get(`${primary}->${contrast}`) ?? null,
  };
};

/**
 * Five-Scene Signature Visual Gene Profiles (Module 2 anti-mediocrity visual differentiation).
 */
export const SCENE_PROFILES = {
  hanabi: {
    id: 'hanabi',
    name: '花火',
    fontStyle: 'sans',
    verseWeight: 500,
    chorusWeight: 700,
    heroWeight: 700,
    tracking: 0.015,
    heroTracking: 0.01,
    heroScaleMul: 1.08,
    glowScaleMul: 1.06,
    preferredLayouts: ['lyric', 'cloud', 'ribbon', 'scatter', 'impact', 'orbit'],
    climaxLayouts: ['impact', 'scatter', 'lyric'],
    forbiddenLayouts: ['vertical', 'page', 'couplet', 'column'],
    allowedPages: [],
    paletteGamut: { minL: 0.66, maxL: 0.92, maxSat: 0.84, minSat: 0.3 },
    stageTone: { fieldAlphaMul: 1.22, vignetteDark: 0.38, grainDark: 0.028 },
    emblemMotifs: ['botanical', 'celestial'],
    emblemAlphaMul: 0.95,
    allowedWeathers: ['fireflies', 'dust', 'stars', 'petals', 'embers', 'none'],
    forbiddenWeathers: ['rain', 'snow'],
    allowFireworks: true,
    inkFloodWeight: 0,
  },
  lumiere: {
    id: 'lumiere',
    name: '绘光',
    fontStyle: 'serif',
    verseWeight: 400,
    chorusWeight: 500,
    heroWeight: 500,
    tracking: 0.06,
    heroTracking: 0.05,
    heroScaleMul: 0.96,
    glowScaleMul: 1.04,
    preferredLayouts: ['couplet', 'orbit', 'stairs', 'lyric', 'tableau'],
    climaxLayouts: ['orbit', 'lyric', 'stairs'],
    forbiddenLayouts: ['scatter', 'rhythm', 'world', 'shards'],
    allowedPages: ['page'],
    paletteGamut: { minL: 0.68, maxL: 0.92, maxSat: 0.56, minSat: 0.14 },
    stageTone: { fieldAlphaMul: 0.92, vignetteDark: 0.52, grainDark: 0.038 },
    emblemMotifs: ['celestial', 'botanical'],
    emblemAlphaMul: 0.92,
    allowedWeathers: ['dust', 'stars', 'petals', 'fireflies', 'snow', 'none'],
    forbiddenWeathers: ['rain', 'embers'],
    allowFireworks: false,
    inkFloodWeight: 0,
  },
  metaphor: {
    id: 'metaphor',
    name: '隐喻',
    fontStyle: 'sans',
    verseWeight: 500,
    chorusWeight: 700,
    heroWeight: 800,
    tracking: 0.04,
    heroTracking: 0.0,
    heroScaleMul: 1.16,
    glowScaleMul: 0.78,
    preferredLayouts: ['impact', 'split', 'drop', 'column', 'rhythm', 'type'],
    climaxLayouts: ['impact', 'split', 'type'],
    forbiddenLayouts: ['couplet', 'cloud', 'lyric', 'vertical'],
    allowedPages: ['world'],
    paletteGamut: { minL: 0.64, maxL: 0.92, maxSat: 0.38, minSat: 0.05 },
    stageTone: { fieldAlphaMul: 0.62, vignetteDark: 0.64, grainDark: 0.052 },
    emblemMotifs: ['editorial', 'geometric'],
    emblemAlphaMul: 1.08,
    allowedWeathers: ['embers', 'dust', 'none'],
    forbiddenWeathers: ['petals', 'fireflies', 'rain', 'snow'],
    allowFireworks: false,
    inkFloodWeight: 3.2,
  },
  diorama: {
    id: 'diorama',
    name: '镜台',
    fontStyle: 'serif',
    verseWeight: 500,
    chorusWeight: 600,
    heroWeight: 600,
    tracking: 0.095,
    heroTracking: 0.085,
    heroScaleMul: 1.05,
    glowScaleMul: 0.94,
    preferredLayouts: ['orbit', 'impact', 'centerBig', 'hero', 'stairs', 'tableau'],
    climaxLayouts: ['impact', 'centerBig', 'orbit', 'hero'],
    forbiddenLayouts: ['scatter', 'drop', 'column', 'shards'],
    allowedPages: [],
    paletteGamut: { minL: 0.64, maxL: 0.9, maxSat: 0.54, minSat: 0.12 },
    stageTone: { fieldAlphaMul: 1.05, vignetteDark: 0.54, grainDark: 0.036 },
    emblemMotifs: ['geometric', 'celestial'],
    emblemAlphaMul: 1.0,
    allowedWeathers: ['stars', 'dust', 'embers', 'none'],
    forbiddenWeathers: ['petals', 'fireflies', 'rain', 'snow'],
    allowFireworks: false,
    inkFloodWeight: 0,
  },
  nebbia: {
    id: 'nebbia',
    name: '雾笺',
    fontStyle: 'serif',
    verseWeight: 400,
    chorusWeight: 400,
    heroWeight: 500,
    tracking: 0.06,
    heroTracking: 0.05,
    heroScaleMul: 0.9,
    glowScaleMul: 0.95,
    preferredLayouts: ['couplet', 'tableau', 'lyric', 'cloud', 'stairs'],
    climaxLayouts: ['orbit', 'couplet', 'lyric'],
    forbiddenLayouts: ['scatter', 'collage', 'shards', 'rhythm', 'world', 'impact'],
    allowedPages: ['page', 'vertical'],
    paletteGamut: { minL: 0.62, maxL: 0.88, maxSat: 0.44, minSat: 0.08 },
    stageTone: { fieldAlphaMul: 0.86, vignetteDark: 0.46, grainDark: 0.048 },
    emblemMotifs: ['celestial', 'botanical'],
    emblemAlphaMul: 0.72,
    allowedWeathers: ['rain', 'snow', 'dust', 'stars', 'none'],
    forbiddenWeathers: ['fireflies'],
    allowFireworks: false,
    inkFloodWeight: 0,
  },
};

const MOOD_ANCHORS = {
  nebbia: { v: 0.22, e: 0.32, w: 0.3, sv: 0.22, se: 0.24, sw: 0.28 },
  lumiere: { v: 0.52, e: 0.42, w: 0.52, sv: 0.24, se: 0.22, sw: 0.28 },
  diorama: { v: 0.54, e: 0.66, w: 0.5, sv: 0.22, se: 0.2, sw: 0.28 },
  hanabi: { v: 0.8, e: 0.78, w: 0.76, sv: 0.24, se: 0.22, sw: 0.28 },
  metaphor: { v: 0.3, e: 0.78, w: 0.28, sv: 0.22, se: 0.22, sw: 0.28 },
};

const moodGauss = (scene, v, e, w) => {
  const a = MOOD_ANCHORS[scene];
  const d2 = ((v - a.v) / a.sv) ** 2 + ((e - a.e) / a.se) ** 2 + 0.55 * ((w - a.w) / a.sw) ** 2;
  return Math.exp(-0.5 * d2);
};

const rhythmAffinity = (scene, { bpmEff, density, rapParaShare, beatPunch, bassRatio, trebleRatio, mode, cjkPureShort, valence, energy }) => {
  const bpm = bpmEff ?? (density >= 4.4 ? 128 : density < 2.6 ? 76 : 98);
  const punch = beatPunch ?? (energy >= 0.68 ? 0.58 : energy < 0.45 ? 0.24 : 0.4);
  const bass = bassRatio ?? 0.34;
  const treble = trebleRatio ?? 0.28;

  if (scene === 'nebbia') {
    let s = (bpm < 96 ? 0.55 : bpm < 108 ? 0.36 : 0.16) + (density < 3.1 ? 0.22 : 0.06) + (punch < 0.42 ? 0.11 : 0);
    if (mode === 'minor') s += 0.1;
    if (cjkPureShort && valence < 0.38) s += 0.1;
    return clamp(s);
  }
  if (scene === 'lumiere') {
    let s = (bpm <= 108 ? 0.62 : 0.28) + (density <= 3.9 ? 0.24 : 0.08) + (punch < 0.52 ? 0.14 : 0);
    if (treble > 0.25) s += 0.08;
    if (cjkPureShort && valence >= 0.38) s += 0.08;
    return clamp(s);
  }
  if (scene === 'hanabi') {
    let s = (bpm >= 106 ? 0.56 : bpm >= 94 ? 0.34 : 0.12) + (density >= 3.0 ? 0.22 : 0.1) + (punch >= 0.46 ? 0.18 : 0.05);
    if (mode === 'major') s += 0.12;
    return clamp(s);
  }
  if (scene === 'metaphor') {
    let s = (rapParaShare >= 0.35 || density >= 4.6 ? 0.66 : bpm >= 100 ? 0.42 : 0.18) + (punch >= 0.52 ? 0.2 : 0.06);
    if (bass >= 0.38) s += 0.12;
    if (mode === 'minor') s += 0.08;
    return clamp(s);
  }
  // diorama
  let s = (bpm >= 86 && bpm <= 132 ? 0.56 : 0.32) + (density >= 2.5 && density <= 4.5 ? 0.24 : 0.1) + (punch >= 0.4 ? 0.16 : 0.06);
  return clamp(s);
};

const paragraphAudioDelta = (analysis, audio) => {
  const buckets = audio?.sectionLoudness;
  if (!Array.isArray(buckets) || buckets.length < 4 || !analysis?.paragraphs?.length) return 0;
  const meanInSpan = (start, end) => {
    const b0 = Math.max(0, Math.floor(start / 5));
    const b1 = Math.min(buckets.length - 1, Math.floor(end / 5));
    let sum = 0;
    let n = 0;
    for (let b = b0; b <= b1; b += 1) {
      if (Number.isFinite(buckets[b])) {
        sum += buckets[b];
        n += 1;
      }
    }
    return n > 0 ? sum / n : null;
  };
  const verseL = [];
  const chorusL = [];
  for (const p of analysis.paragraphs) {
    if (p.kind === 'credits') continue;
    const m = meanInSpan(p.start, p.end);
    if (m === null) continue;
    if (p.kind === 'chorus' || p.kind === 'lift') chorusL.push(m);
    else if (p.kind === 'verse' || p.kind === 'intro') verseL.push(m);
  }
  if (!verseL.length || !chorusL.length) return audio?.loudnessSpread ? audio.loudnessSpread * 0.7 : 0;
  const avgV = verseL.reduce((a, b) => a + b, 0) / verseL.length;
  const maxC = Math.max(...chorusL);
  return Math.max(0, maxC - avgV);
};

/**
 * Computes normalized 5-scene affinity scores `scores[scene]` in `0..1`.
 */
export const scoreFiveScenes = ({ mood, cadence, lexicons, audio = null, extraBoosts = null }) => {
  const v = mood?.valence ?? 0.5;
  const e = mood?.energy ?? 0.5;
  const w = mood?.warmth ?? 0.5;
  const hasTrustedAudio = Boolean(audio?.bpm && audio.confidence >= 0.45);
  const wLex = hasTrustedAudio ? 0.38 : 0.45;
  const wMood = hasTrustedAudio ? 0.3 : 0.35;
  const wRhy = hasTrustedAudio ? 0.32 : 0.2;

  const bpmEff = mood?.bpmEff ?? resolveAudioBpm({
    bpm: audio?.bpm,
    confidence: audio?.confidence ?? 0,
    alternatives: audio?.alternatives,
    loudness: audio?.loudness,
    beatPunch: audio?.beatPunch ?? 0,
    density: cadence?.avgDensity ?? 3,
    valence: v,
    intenseScore: e,
  });

  const scores = {};
  for (const scene of FUSION_SCENES) {
    const lex = lexicons?.scores?.[scene] ?? 0;
    const mg = moodGauss(scene, v, e, w);
    const rg = rhythmAffinity(scene, {
      bpmEff,
      density: cadence?.avgDensity ?? 3,
      rapParaShare: cadence?.rapParaShare ?? 0,
      beatPunch: audio?.beatPunch,
      bassRatio: audio?.bassRatio,
      trebleRatio: audio?.trebleRatio,
      mode: audio?.modeConfidence >= 0.3 ? audio.mode : null,
      cjkPureShort: Boolean(cadence?.cjkPureShort),
      valence: v,
      energy: e,
    });
    let s = wLex * lex + wMood * mg + wRhy * rg + (extraBoosts?.[scene] ?? 0);
    if (scene === 'metaphor' && (cadence?.rapParaShare ?? 0) >= 0.4) s += 0.28;
    if (scene === 'nebbia' && (mood?.weather === 'rain' || mood?.weather === 'snow') && v < 0.46) s += 0.16;
    if (scene === 'lumiere' && (mood?.weather === 'fireflies' || mood?.weather === 'petals' || mood?.weather === 'stars') && e < 0.6 && v >= 0.36) s += 0.12;
    if (scene === 'hanabi' && v >= 0.64 && e >= 0.64) s += 0.14;
    if (scene === 'diorama' && mood?.motif === 'geometric' && v >= 0.42 && v <= 0.72 && e >= 0.52) s += 0.12;

    // Sad song & bright party iron guardrails.
    if (v < 0.42 && e < 0.6) {
      if (scene === 'hanabi') s *= 0.12;
      if (scene === 'diorama') s *= 0.42;
      if (scene === 'metaphor' && (cadence?.rapParaShare ?? 0) < 0.3) s *= 0.28;
    } else if (v < 0.45 && e < 0.65) {
      if (scene === 'hanabi') s *= 0.15;
    }
    if (v >= 0.68 && e >= 0.64 && (cadence?.rapParaShare ?? 0) < 0.35) {
      if (scene === 'metaphor') s *= 0.14;
      if (scene === 'nebbia') s *= 0.14;
    }
    scores[scene] = clamp(s, 0, 1.25);
  }

  const maxS = Math.max(1e-6, ...Object.values(scores));
  for (const scene of FUSION_SCENES) scores[scene] = Math.round((scores[scene] / maxS) * 1000) / 1000;
  return { scores, bpmEff };
};

/**
 * Pure-First Local Song Curator (`curateSongLocal`):
 * Scores 5 scenes and decides between Pure (1 scene) and Gold Pair Duet (1+1 scenes).
 */
export const curateSongLocal = (analysis, mood, audio = null, options = {}) => {
  const cadence = mood?.cadence ?? analyzeLyricCadence(analysis);
  const lexicons = mood?.lexicons ?? scoreSceneLexicons({ analysis, song: options.song, theme: options.theme });
  const v = mood?.valence ?? 0.5;
  const e = mood?.energy ?? 0.5;
  const w = mood?.warmth ?? 0.5;
  const depth = normalizeCurationDepth(options.curationDepth);

  const explicit = normalizeSceneAlias(options.fusionStyle);
  if (explicit) {
    const locked = sanitizeScenePair(explicit, null, mood, { curationDepth: 'pure', explicitLock: true });
    return {
      primaryScene: locked.primaryScene,
      contrastScene: null,
      mode: 'pure',
      contrastScope: 'none',
      goldId: null,
      reason: PURE_REASONS[locked.primaryScene],
      confidence: 1,
      scores: { [locked.primaryScene]: 1 },
      source: 'user_locked',
    };
  }

  const { scores, bpmEff } = scoreFiveScenes({ mood, cadence, lexicons, audio });
  const ranked = [...FUSION_SCENES].sort((a, b) => scores[b] - scores[a]);
  let primaryCandidate = ranked[0];

  // Structural & dynamic delta estimation across verses and choruses.
  const audioLoudDelta = paragraphAudioDelta(analysis, audio);
  const loudSpread = audio?.loudnessSpread ?? 0;
  const lyricDelta = cadence.verseChorusLyricDelta ?? 0;
  const deltaE = Math.max(lyricDelta * 0.65 + (cadence.hasChorus ? 0.14 : 0), audioLoudDelta * 0.85, loudSpread * 0.55);
  const avgVerseE = clamp(e - (cadence.hasChorus ? 0.08 : 0.02), 0.08, 0.92);
  const maxChorusE = clamp(e + (cadence.hasChorus ? 0.16 + lyricDelta * 0.16 : 0.04), 0.1, 0.98);
  const densityContrast = Math.max(0, (cadence.peakParaDensity ?? 0) - (cadence.medianDensity ?? 0));

  // P3 overrides before finalizing Pure vs Duet.
  if (v <= 0.32 && e <= 0.5 && maxChorusE < 0.58) primaryCandidate = 'nebbia';
  else if (cadence.rapParaShare >= 0.45 || (v <= 0.4 && e >= 0.7 && avgVerseE >= 0.56)) primaryCandidate = 'metaphor';
  else if (v >= 0.72 && e >= 0.7 && avgVerseE >= 0.62 && deltaE < 0.24) primaryCandidate = 'hanabi';

  const baseSanitized = sanitizeScenePair(primaryCandidate, null, mood, {
    curationDepth: depth,
    hasRap: cadence.hasRapBurst || cadence.rapParaShare >= 0.35,
  });
  const primary = baseSanitized.primaryScene;

  // Check Global Pure Locks (P1 - P3) + explicit curationDepth === 'pure'.
  const p1ShortOrFlat = cadence.sungParaCount <= 3 || (!cadence.hasChorus && !cadence.hasRapBurst);
  const p2LowDynamic = deltaE < 0.15 && loudSpread < 0.18 && densityContrast < 1.6;
  const p3ExtremePure = maxChorusE < 0.5
    || (v <= 0.32 && e <= 0.5 && maxChorusE < 0.58)
    || (v >= 0.72 && e >= 0.72 && avgVerseE >= 0.62 && deltaE < 0.24)
    || cadence.rapParaShare >= 0.45
    || (v <= 0.4 && e >= 0.7 && avgVerseE >= 0.56)
    || primary === 'hanabi'
    || primary === 'metaphor';

  if (depth === 'pure' || p1ShortOrFlat || p2LowDynamic || p3ExtremePure) {
    return {
      primaryScene: primary,
      contrastScene: null,
      mode: 'pure',
      contrastScope: 'none',
      goldId: null,
      reason: PURE_REASONS[primary],
      confidence: Math.round(clamp(0.68 + 0.28 * (scores[primary] - (scores[ranked[1]] ?? 0)), 0.55, 0.96) * 100) / 100,
      scores,
      source: 'local',
    };
  }

  // Evaluate Gold Pair candidates originating from `primary`.
  const candidates = GOLD_PAIRS.filter((gp) => gp.primary === primary);
  const chorusMood = { valence: clamp(v + 0.06, 0.05, 0.95), energy: maxChorusE, warmth: clamp(w + 0.05, 0.05, 0.95), bpmEff };
  let bestPair = null;
  let bestGain = 0;

  for (const gp of candidates) {
    const c = gp.contrast;
    if (c === 'hanabi' && (v < 0.55 || w < 0.45 || maxChorusE < 0.64)) continue;
    if (c === 'metaphor' && v > 0.58 && !cadence.hasRapBurst) continue;
    if (c === 'metaphor' && maxChorusE < 0.66 && !cadence.hasRapBurst) continue;
    if (c === 'diorama' && (v < 0.4 || maxChorusE < 0.58)) continue;
    if (c === 'lumiere' && maxChorusE < 0.54) continue;

    const peakGauss = moodGauss(c, chorusMood.valence, chorusMood.energy, chorusMood.warmth);
    const peakLex = lexicons?.scores?.[c] ?? 0;
    const peakScore = clamp(0.55 * peakGauss + 0.45 * Math.max(peakLex, scores[c] * 0.85));
    const gain = 0.45 * peakScore
      + 0.3 * clamp((deltaE - 0.12) / 0.24)
      + 0.25 * (cadence.hasRapBurst && c === 'metaphor' ? 1 : clamp(scores[c] / Math.max(0.25, scores[primary])));
    if (gain > bestGain) {
      bestGain = gain;
      bestPair = gp;
    }
  }

  // P4: Pure-First confidence threshold (>= 0.58 required to earn 1+1 Duet).
  if (!bestPair || bestGain < 0.58) {
    return {
      primaryScene: primary,
      contrastScene: null,
      mode: 'pure',
      contrastScope: 'none',
      goldId: null,
      reason: PURE_REASONS[primary],
      confidence: Math.round(clamp(0.72 + 0.2 * (scores[primary] - (scores[ranked[1]] ?? 0)), 0.58, 0.95) * 100) / 100,
      scores,
      source: 'local',
    };
  }

  let scope = bestPair.defaultScope;
  if (cadence.hasRapBurst && bestPair.contrast === 'metaphor') scope = 'rap_or_bridge';
  else if (bestPair.id === 'G1' && v < 0.3) scope = 'climax_only';
  else if ((bestPair.id === 'G4' || bestPair.id === 'G5') && deltaE < 0.2 && maxChorusE >= 0.72) scope = 'climax_only';

  return {
    primaryScene: bestPair.primary,
    contrastScene: bestPair.contrast,
    mode: 'duet',
    contrastScope: scope,
    goldId: bestPair.id,
    reason: bestPair.reason,
    confidence: Math.round(clamp(bestGain, 0.58, 0.96) * 100) / 100,
    scores,
    source: 'local',
  };
};

/**
 * Zero-cost (<0.2ms, zero disk mutation) runtime curation aggregator for cached v1/v2 AI directions
 * (and v3 fallback when weak models omit `primaryScene`).
 */
export const deriveLegacyCuration = (direction, analysis = null, audio = null, options = {}) => {
  const depth = normalizeCurationDepth(options.curationDepth);
  const explicit = normalizeSceneAlias(options.fusionStyle);
  if (explicit) return curateSongLocal(analysis, direction, audio, options);

  const v = clamp(Number(direction?.valence) || 0.5, 0.05, 0.95);
  const e = clamp(Number(direction?.energy) || 0.5, 0.05, 0.95);
  const w = clamp(Number(direction?.warmth) || 0.5, 0.05, 0.95);
  const calm = v < 0.45 && e < 0.65;
  const cadence = analysis ? analyzeLyricCadence(analysis) : null;
  const lexicons = scoreSceneLexicons({
    analysis,
    song: options.song,
    theme: options.theme,
    extraText: direction?.summary ?? '',
  });

  // Analyze historical AI `sections[]` trajectory.
  const sections = Array.isArray(direction?.sections) ? direction.sections : [];
  const paraByIndex = new Map((analysis?.paragraphs ?? []).map((p) => [p.index, p]));
  let fireworksCount = 0;
  let sparklerCount = 0;
  let worldOrShardsCount = 0;
  let worldCount = 0;
  let dramaticCount = 0;
  let punchyCount = 0;
  let gentleCount = 0;
  let lyricalCount = 0;
  let versePunchyCount = 0;
  let stanzaOrVerticalCount = 0;
  const verseEnergies = [];
  const chorusEnergies = [];
  const allEnergies = [];

  sections.forEach((sec, idx) => {
    const para = paraByIndex.get(sec.p);
    const kind = para?.kind ?? (sec.scene === 'hero' || sec.scene === 'collage' ? 'chorus' : sec.scene === 'whisper' ? (idx === 0 ? 'intro' : 'breath') : 'verse');
    const se = Number.isFinite(sec.energy) ? sec.energy : e;
    allEnergies.push(se);
    if (kind === 'chorus' || kind === 'lift' || sec.scene === 'hero' || sec.scene === 'collage') chorusEnergies.push(se);
    else if (kind === 'verse' || kind === 'intro') verseEnergies.push(se);

    if (sec.weather === 'fireworks') fireworksCount += 1;
    if (sec.weather === 'sparkler') sparklerCount += 1;
    if (sec.style === 'world') worldCount += 1;
    if (sec.style === 'world' || sec.style === 'shards') worldOrShardsCount += 1;
    if (sec.motion === 'dramatic' || sec.motion === '烈' || sec.motion === '张力') dramaticCount += 1;
    if (sec.motion === 'punchy' || sec.motion === '燃') {
      punchyCount += 1;
      if (kind === 'verse' || kind === 'intro') versePunchyCount += 1;
    }
    if (sec.motion === 'gentle' || sec.motion === '静') gentleCount += 1;
    if (sec.motion === 'lyrical' || sec.motion === '抒') lyricalCount += 1;
    if (sec.scene === 'stanza' || sec.scene === 'vertical') stanzaOrVerticalCount += 1;
  });

  const nSec = Math.max(1, sections.length);
  const avgVerseE = verseEnergies.length ? verseEnergies.reduce((a, b) => a + b, 0) / verseEnergies.length : e * 0.86;
  const maxChorusE = chorusEnergies.length ? Math.max(...chorusEnergies) : (allEnergies.length ? Math.max(...allEnergies) : e);
  const maxParaE = allEnergies.length ? Math.max(...allEnergies) : e;
  const deltaE = Math.max(0, maxChorusE - avgVerseE);

  // Trajectory boosts onto the 5-scene affinity model.
  const extraBoosts = { hanabi: 0, lumiere: 0, metaphor: 0, diorama: 0, nebbia: 0 };
  if (direction?.weather === 'rain' || direction?.weather === 'snow') {
    if (v < 0.48) extraBoosts.nebbia += 0.34;
    else extraBoosts.lumiere += 0.14;
  }
  if (v < 0.44 && e < 0.62) {
    extraBoosts.nebbia += 0.24 + (v < 0.35 ? 0.16 : 0) + (stanzaOrVerticalCount > 0 ? 0.08 : 0);
  }
  if (direction?.weather === 'fireflies' || direction?.weather === 'petals' || direction?.weather === 'stars') {
    if (e < 0.62 && v >= 0.34) extraBoosts.lumiere += 0.22;
  }
  if (direction?.motif === 'editorial') extraBoosts.metaphor += 0.28;
  if (direction?.motif === 'geometric' && v >= 0.42 && e >= 0.52) extraBoosts.diorama += 0.22;
  if (fireworksCount > 0 && v >= 0.52) extraBoosts.hanabi += 0.32;
  if (punchyCount / nSec >= 0.35 && v >= 0.56) extraBoosts.hanabi += 0.22;
  if ((dramaticCount / nSec >= 0.35 || worldCount > 0) && v < 0.54 && e >= 0.56) extraBoosts.metaphor += 0.3;
  if (gentleCount + lyricalCount === sections.length && sections.length >= 3 && fireworksCount === 0 && punchyCount === 0) {
    extraBoosts.hanabi -= 0.25;
    extraBoosts.metaphor -= 0.25;
  }

  // When a bright high-energy song explicitly stages restrained lyrical/gentle verses before an explosive fireworks chorus
  // (e.g. ΔE >= 0.24 and 0 punchy verses), favor Diorama (geometric/driving) or Lumiere (warm/gentle) as narrative primary
  // leading into Hanabi chorus (G5 / G4), rather than flattening the verse build-up.
  const structuredHanabiBuild = v >= 0.55 && (fireworksCount > 0 || (maxChorusE >= 0.78 && punchyCount > 0))
    && verseEnergies.length > 0 && versePunchyCount === 0 && avgVerseE <= 0.64 && deltaE >= 0.24;
  if (structuredHanabiBuild) {
    if (direction?.motif === 'geometric' || avgVerseE >= 0.52) extraBoosts.diorama += 0.42;
    else extraBoosts.lumiere += 0.42;
  }

  const moodForScore = { valence: v, energy: e, warmth: w, weather: direction?.weather, motif: direction?.motif };
  const { scores } = scoreFiveScenes({ mood: moodForScore, cadence, lexicons, audio, extraBoosts });
  const ranked = [...FUSION_SCENES].sort((a, b) => scores[b] - scores[a]);
  let primaryCandidate = ranked[0];

  // Hard Pure overrides (P3) on legacy cached songs.
  const hasRap = (cadence?.rapParaShare ?? 0) >= 0.35 || Boolean(cadence?.hasRapBurst) || worldCount >= 2;
  if (structuredHanabiBuild) {
    primaryCandidate = (direction?.motif === 'geometric' || avgVerseE >= 0.52) ? 'diorama' : 'lumiere';
  } else if (v <= 0.34 && e <= 0.52 && maxChorusE < 0.58 && dramaticCount <= 1) {
    primaryCandidate = 'nebbia';
  } else if (v >= 0.7 && e >= 0.68 && (avgVerseE >= 0.58 || versePunchyCount > 0 || deltaE < 0.22)) {
    primaryCandidate = 'hanabi';
  } else if ((v <= 0.42 && e >= 0.66 && dramaticCount + punchyCount >= Math.ceil(nSec * 0.4)) || (cadence?.rapParaShare ?? 0) >= 0.45) {
    primaryCandidate = 'metaphor';
  }

  const sanitizedBase = sanitizeScenePair(primaryCandidate, null, moodForScore, {
    curationDepth: depth,
    hasRap,
    hasHighPeak: maxChorusE >= 0.68,
  });
  const primary = sanitizedBase.primaryScene;

  const sungCount = cadence?.sungParaCount ?? Math.max(sections.length, 1);
  const p1Short = sungCount <= 3 || (chorusEnergies.length === 0 && !hasRap);
  const p2Flat = deltaE < 0.17 && (audio?.loudnessSpread ?? 0) < 0.2 && !structuredHanabiBuild && !(hasRap && primary !== 'metaphor');
  const p3Pure = maxParaE < 0.54
    || (v <= 0.34 && e <= 0.52 && maxChorusE < 0.62)
    || (v <= 0.24 && e <= 0.42 && maxChorusE < 0.66)
    || (calm && deltaE < 0.23 && dramaticCount === 0 && sparklerCount === 0)
    || primary === 'hanabi'
    || primary === 'metaphor';

  if (depth === 'pure' || p1Short || p2Flat || p3Pure) {
    return {
      primaryScene: primary,
      contrastScene: null,
      mode: 'pure',
      contrastScope: 'none',
      goldId: null,
      reason: direction?.summary || PURE_REASONS[primary],
      confidence: 0.86,
      scores,
      source: 'legacy_derived',
    };
  }

  // Evaluate 7 Gold Pairs for genuine two-act contrast songs.
  let chosenPair = null;
  let chosenScope = 'chorus_all';

  if (primary === 'nebbia') {
    if (!calm && (maxChorusE >= 0.68 || hasRap || dramaticCount >= 2) && deltaE >= 0.2 && v <= 0.44) {
      chosenPair = GOLD_PAIR_MAP.get('nebbia->metaphor');
      chosenScope = hasRap && chorusEnergies.length === 0 ? 'rap_or_bridge' : 'chorus_all';
    } else if (maxChorusE >= 0.62 && deltaE >= 0.24 && (sparklerCount > 0 || dramaticCount > 0)) {
      chosenPair = GOLD_PAIR_MAP.get('nebbia->lumiere');
      chosenScope = v < 0.31 || deltaE < 0.27 ? 'climax_only' : 'chorus_all';
    }
  } else if (primary === 'lumiere') {
    if ((fireworksCount > 0 || (v >= 0.58 && w >= 0.48 && punchyCount > 0)) && maxChorusE >= 0.64 && deltaE >= 0.18 && !calm) {
      chosenPair = GOLD_PAIR_MAP.get('lumiere->hanabi');
      chosenScope = fireworksCount === 1 && chorusEnergies.length >= 2 ? 'climax_only' : 'chorus_all';
    } else if ((hasRap || (dramaticCount >= 2 && v <= 0.56 && w <= 0.5)) && maxChorusE >= 0.66 && !calm) {
      chosenPair = GOLD_PAIR_MAP.get('lumiere->metaphor');
      chosenScope = hasRap ? 'rap_or_bridge' : 'chorus_all';
    } else if (v >= 0.4 && v <= 0.72 && maxChorusE >= 0.6 && deltaE >= 0.18 && !calm) {
      chosenPair = GOLD_PAIR_MAP.get('lumiere->diorama');
      chosenScope = 'chorus_all';
    }
  } else if (primary === 'diorama') {
    if ((fireworksCount > 0 || (v >= 0.58 && punchyCount > 0)) && maxChorusE >= 0.7 && deltaE >= 0.18) {
      chosenPair = GOLD_PAIR_MAP.get('diorama->hanabi');
      chosenScope = 'chorus_all';
    } else if (v <= 0.55 && (hasRap || dramaticCount >= 2) && maxChorusE >= 0.66 && deltaE >= 0.16) {
      chosenPair = GOLD_PAIR_MAP.get('diorama->metaphor');
      chosenScope = hasRap ? 'rap_or_bridge' : 'chorus_all';
    }
  }

  if (!chosenPair) {
    return {
      primaryScene: primary,
      contrastScene: null,
      mode: 'pure',
      contrastScope: 'none',
      goldId: null,
      reason: direction?.summary || PURE_REASONS[primary],
      confidence: 0.84,
      scores,
      source: 'legacy_derived',
    };
  }

  return {
    primaryScene: chosenPair.primary,
    contrastScene: chosenPair.contrast,
    mode: 'duet',
    contrastScope: chosenScope,
    goldId: chosenPair.id,
    reason: direction?.summary || chosenPair.reason,
    confidence: 0.88,
    scores,
    source: 'legacy_derived',
  };
};

/**
 * Unified Song Curation entry point for `buildPlan` and `director.describe()`:
 * handles user manual locks, native AI v3 `primaryScene/contrastScene`, cached v1/v2 `deriveLegacyCuration`,
 * and offline `curateSongLocal`.
 */
export const curateFromDirection = (direction, analysis, audio = null, options = {}) => {
  const depth = normalizeCurationDepth(options.curationDepth);
  const explicit = normalizeSceneAlias(options.fusionStyle);
  if (explicit) {
    return curateSongLocal(analysis, direction, audio, options);
  }
  if (!direction || direction.src === 'local') {
    if (direction?.curation && depth !== 'pure') return direction.curation;
    return curateSongLocal(analysis, direction, audio, options);
  }
  if (direction.primaryScene) {
    const cadence = analysis ? analyzeLyricCadence(analysis) : null;
    const hasRap = Boolean(cadence?.hasRapBurst || (cadence?.rapParaShare ?? 0) >= 0.35);
    const rainComfort = analyzeRainAndComfort({
      analysis,
      song: options.song ?? null,
      summary: direction.summary ?? '',
      moodArc: direction.moodArc ?? '',
    });
    const pair = sanitizeScenePair(direction.primaryScene, direction.contrastScene, direction, {
      curationDepth: depth,
      hasRap,
      hasHighPeak: (direction.sections ?? []).some((s) => (s.energy ?? 0) >= 0.68),
      analysis,
      song: options.song ?? null,
      rainComfort,
    });
    const hasExplicitContrastSections = (direction.sections ?? []).some((s) => s.use === 'contrast' || s.use === 'c');
    const contrastScene = pair.contrastScene;
    const scope = !contrastScene
      ? 'none'
      : hasExplicitContrastSections
        ? 'ai_sections'
        : (pair.goldPair?.defaultScope ?? 'chorus_all');
    return {
      primaryScene: pair.primaryScene,
      contrastScene,
      mode: contrastScene ? 'duet' : 'pure',
      contrastScope: scope,
      goldId: pair.goldPair?.id ?? null,
      reason: direction.moodArc || direction.summary || pair.goldPair?.reason || PURE_REASONS[pair.primaryScene],
      confidence: 0.94,
      source: 'ai_v3',
    };
  }
  return deriveLegacyCuration(direction, analysis, audio, options);
};

/**
 * Assigns a paragraph's `fusionScene` strictly from `{ primaryScene, contrastScene }`,
 * guaranteeing `Set(paragraphs.map(p => p.fusionScene)).size <= 2` across the entire song.
 */
export const resolveParagraphScene = (curation, paragraph, index = 0, total = 1, options = {}) => {
  const calm = Boolean(options.calm);
  const explicit = normalizeSceneAlias(options.fusionStyle);
  if (explicit) {
    if (calm && explicit === 'hanabi') return 'nebbia';
    return explicit;
  }

  const primary = curation?.primaryScene ?? (calm ? 'nebbia' : 'lumiere');
  const contrast = normalizeCurationDepth(options.curationDepth) === 'pure' ? null : (curation?.contrastScene ?? null);
  if (!contrast || curation?.mode === 'pure') return primary;

  const kind = paragraph?.kind ?? 'verse';
  // Constitutional Iron Law 1 & 2: intro, breath, and outro ALWAYS stay in `primaryScene`!
  if (kind === 'intro' || kind === 'breath' || kind === 'outro') return primary;

  // Native AI v3 section-level `use: "primary" | "contrast"` tag.
  if (paragraph?.aiUse === 'contrast' || paragraph?.aiUse === 'c') return contrast;
  if (paragraph?.aiUse === 'primary' || paragraph?.aiUse === 'p') return primary;

  const scope = curation.contrastScope ?? 'chorus_all';
  if (scope === 'climax_only') {
    if (
      paragraph?.climax
      || paragraph?.isPeakSection
      || (kind === 'chorus' && (paragraph?.nth ?? 0) > 0 && (paragraph?.energy ?? 0.5) >= 0.56)
    ) {
      return contrast;
    }
    return primary;
  }
  if (scope === 'rap_or_bridge') {
    if (
      options.pace === 'rap'
      || paragraph?.style === 'world'
      || ((paragraph?.temperament === 'dramatic' || (paragraph?.energy ?? 0) >= 0.68) && kind !== 'verse')
    ) {
      return contrast;
    }
    return primary;
  }
  // `chorus_all` or `ai_sections` fallback for untagged repeated choruses:
  if (kind === 'chorus' || paragraph?.climax || (curation?.source === 'legacy_derived' && paragraph?.isAiChorus && (paragraph?.energy ?? 0) >= 0.56)) {
    return contrast;
  }
  if (kind === 'lift' && (paragraph?.energy ?? 0) >= 0.72 && contrast !== 'lumiere') return contrast;
  return primary;
};

/**
 * Formats a concise human-readable soul badge for HUDs and `director.describe()`:
 * e.g. `纯·雾笺` or `雾笺 → 绘光`.
 */
export const formatCurationSoul = (curation) => {
  if (!curation?.primaryScene) return '';
  const pName = FUSION_SCENE_NAMES[curation.primaryScene] ?? curation.primaryScene;
  if (!curation.contrastScene || curation.mode === 'pure') return `纯·${pName}`;
  const cName = FUSION_SCENE_NAMES[curation.contrastScene] ?? curation.contrastScene;
  return `${pName} → ${cName}`;
};
