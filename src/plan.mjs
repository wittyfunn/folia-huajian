// The planner: turns a lyric analysis and a direction (AI or local) into the
// exact schedule the stage plays: one scene per paragraph with its energy,
// ambient element, accent (sparkler / fireworks) and keyword, plus every
// firework shell and sparkler with its time and place. Pure and deterministic:
// the same song, lyric and direction always give the same plan, so previews,
// playback, seeking and export agree.

import { clamp } from './motion.mjs';
import { createRandom, hashString, weightedPick } from './random.mjs';
import { WIDE, charTimings } from './lyrics.mjs';
import { ACCENTS, WEATHERS, SCENES, normalizeMotion } from './direction.mjs';
import { CALM, TEMPERAMENTS, isShutterShot, normalizeFastStyle, orderFor, poolsFor, resolveFastEngine, temperamentOf } from './kinetic.mjs';
import { EMBLEM_NAMES, QUIET_EMBLEMS, emblemsForMotif } from './emblems.mjs';
import { MOVING_KINDS, pageStyleOf } from './layouts.mjs';
import { sanitizePalette } from './color.mjs';
import { CERTIFIED_TRANS_SPECS, FUSION_POOLS, normalizeFusionStyle, pickFireworkSkyAnchor, planFusionTimeline } from './fusion.mjs';
import { SCENE_PROFILES, curateFromDirection, normalizeCurationDepth, resolveParagraphScene } from './curator.mjs';
import { analyzeRainAndComfort } from './mood.mjs';

/** A line shows this long before its first word, so the eye is there when it is sung. */
export const LINE_LEAD = 0.45;
/** Ornaments start drawing this long before the paragraph's first line shows. */
const ORNAMENT_LEAD = 0.3;
/** A paragraph's scene stays this long after its last line ends, to fade out. */
const PARAGRAPH_TAIL = 0.9;

const PALETTES = {
  frost: ['#cfe0f5', '#96b1cf', '#f2dfc2', '#dce7f5'],
  mist: ['#e9e7f4', '#bebfd9', '#92a3be', '#dcd9ea'],
  dusk: ['#f5e3cf', '#e4bc96', '#d19882', '#f8efe4'],
  blush: ['#f9e6e8', '#e8bcc8', '#f3d7be', '#fff4ea'],
  dawn: ['#f5ebd6', '#d9c7ef', '#b8d4f2', '#fff7e8'],
  nocturne: ['#e6ecf5', '#9aa8bc', '#d67070', '#c5d1e0'],
  fiesta: ['#ffd269', '#ff8568', '#ff9ec4', '#82d8ff'],
  monument: ['#e8dfd1', '#9ab8d4', '#d8b48a', '#c4d4e0'],
  celadon: ['#edf0ec', '#b7cfc7', '#8faeb0', '#e4d4b4'],
};

const pickPalette = ({ valence, energy, warmth }, primaryScene = null) => {
  if (primaryScene === 'hanabi') return PALETTES.fiesta;
  if (primaryScene === 'metaphor') return PALETTES.nocturne;
  if (primaryScene === 'diorama') return PALETTES.monument;
  if (primaryScene === 'nebbia') return warmth < 0.5 ? PALETTES.frost : PALETTES.dusk;
  if (primaryScene === 'lumiere') return warmth < 0.45 ? PALETTES.mist : PALETTES.dawn;
  if (valence < 0.4) {
    if (energy >= 0.68) return PALETTES.nocturne;
    return warmth < 0.48 ? PALETTES.frost : PALETTES.dusk;
  }
  if (valence < 0.62) {
    if (warmth >= 0.42 && warmth <= 0.58 && energy < 0.45) return PALETTES.celadon;
    return warmth < 0.5 ? PALETTES.mist : PALETTES.blush;
  }
  return energy > 0.62 ? PALETTES.fiesta : PALETTES.dawn;
};

const KIND_ENERGY = { intro: -0.12, verse: 0, lift: 0.08, chorus: 0.2, breath: -0.16, outro: -0.14 };
const TEMPERAMENT_ORDER = ['gentle', 'lyrical', 'dramatic', 'punchy'];

/* Visible characters of a line, as the stage lays them out (raw fullText, not trimmed). */
const charsOf = (item) => Array.from(String(item.line.fullText ?? ''));
const visibleLength = (item) => charsOf(item).filter((char) => !/\s/u.test(char)).length;

/** Where `word` sits in a line: the code-point index of its first character, or -1. */
const indexIn = (item, word) => {
  const chars = charsOf(item);
  const target = Array.from(word);
  const lower = (s) => s.toLowerCase();
  outer: for (let i = 0; i + target.length <= chars.length; i += 1) {
    for (let k = 0; k < target.length; k += 1) if (lower(chars[i + k]) !== lower(target[k])) continue outer;
    return i;
  }
  return -1;
};

const keywordAt = (analysis, paragraph, word) => {
  if (!word) return null;
  for (const index of paragraph.lines) {
    const item = analysis.items[index];
    const at = indexIn(item, word);
    if (at >= 0) {
      const timing = charTimings(item.line)[at] ?? null;
      return { text: word, item: index, charIndex: at, length: Array.from(word).length, start: timing?.start ?? item.start };
    }
  }
  return null;
};

/* The local keyword: the word-like segment that recurs most in the paragraph, longer wins ties. */
const localKeyword = (analysis, paragraph, segment) => {
  const scores = new Map();
  paragraph.lines.forEach((index, order) => {
    for (const seg of segment(analysis.items[index].line)) {
      if (!seg.isWordLike) continue;
      const text = seg.segment.trim();
      const length = Array.from(text).length;
      const wide = WIDE.test(text);
      if (wide ? length < 2 || length > 4 : length < 3) continue;
      const key = text.toLowerCase();
      const prior = scores.get(key) ?? { text, score: 0 };
      prior.score += 2 + length * 0.3 - order * 0.15;
      scores.set(key, prior);
    }
  });
  const best = [...scores.values()].sort((a, b) => b.score - a.score)[0];
  return best ? keywordAt(analysis, paragraph, best.text) : null;
};

const canVertical = (analysis, paragraph) => paragraph.wide >= 0.85
  && paragraph.lines.every((index) => visibleLength(analysis.items[index]) <= 14);

const canCollage = (analysis, paragraph) => paragraph.lines.every((index) => visibleLength(analysis.items[index]) <= 26);

/* Local scene choice: weights by paragraph kind and mood; the previous scene is strongly discouraged. */
const chooseScene = (random, { kind, valence, energy, vertical, collage, previous }) => {
  const sad = 1 - valence;
  const weights = {
    intro: { whisper: 3, center: 1.5, stanza: sad, vertical: vertical ? sad * 1.2 : 0 },
    verse: { center: 1.6, stanza: 1 + sad * 1.8, vertical: vertical ? sad * 1.6 : 0, whisper: 0.35 * (1 - energy), collage: collage && energy > 0.6 && valence > 0.55 ? 0.8 : 0 },
    lift: { center: 1.4, hero: 1.6, collage: collage && energy > 0.6 && valence > 0.55 ? 1.6 : 0 },
    chorus: { hero: 3, collage: collage && energy > 0.55 && valence > 0.5 ? 3 * energy : 0, center: 0.8, stanza: 0.4 * sad },
    breath: { whisper: 3, center: 1 },
    outro: { whisper: 2, center: 1.4, stanza: sad, vertical: vertical ? sad : 0 },
  }[kind] ?? { center: 1 };
  const entries = Object.entries(weights).map(([scene, weight]) => [scene, scene === previous ? weight * 0.12 : weight]);
  return weightedPick(random, entries);
};

/* Read locally, fireworks also need the whole song to be lively: a chorus boost alone is not enough. */
const localAccent = ({ kind, valence, energy, songEnergy }) => {
  const lively = songEnergy >= 0.55;
  if (kind === 'chorus') {
    if (valence > 0.58 && energy > 0.5 && lively) return 'fireworks';
    if (energy > 0.32) return 'sparkler';
  }
  if (kind === 'lift' && valence > 0.62 && energy > 0.62 && lively) return 'fireworks';
  return null;
};

const SHELL_TYPES = {
  bright: ['peony', 'chrysanthemum', 'ring', 'peony'],
  mid: ['chrysanthemum', 'willow', 'peony'],
  dark: ['willow', 'willow', 'chrysanthemum'],
};

/**
 * @param {object} input
 * @param {object} input.analysis from analyzeLyrics
 * @param {object} input.direction from validateDirection or localDirection
 * @param {number} input.seed song seed
 * @param {(line) => {segment: string, isWordLike: boolean}[]} input.segment word segmentation
 * @param {object} [input.song] for the title card
 * @param {{ bpm: number, confidence: number } | null} [input.tempo] what the stage has heard
 * @param {'auto' | 'shutter' | 'silk'} [input.fastStyle] dual-engine fast-song routing style
 */
export const buildPlan = ({ analysis, direction, seed, segment, song, tempo = null, fastStyle = 'auto', fusionStyle = 'auto', curationDepth = 'auto' }) => {
  const resolvedFastStyle = normalizeFastStyle(fastStyle);
  const resolvedFusionStyle = normalizeFusionStyle(fusionStyle);
  const resolvedCurationDepth = normalizeCurationDepth(curationDepth);
  const mood = { valence: direction.valence, energy: direction.energy, warmth: direction.warmth };
  // Sad and still: no collage, no bounce, whatever the direction says.
  const quietSad = mood.valence < 0.4 && mood.energy < 0.6;
  // A sad song (not a dark driving one): its words fade in and out without bounce, punch or flash.
  const calm = mood.valence < 0.45 && mood.energy < 0.65;
  const curation = curateFromDirection(direction, analysis, tempo, {
    song,
    fusionStyle: resolvedFusionStyle,
    curationDepth: resolvedCurationDepth,
  });
  const primaryGamut = SCENE_PROFILES[curation.primaryScene]?.paletteGamut ?? null;
  const palette = direction.palette?.length >= 2
    ? sanitizePalette(direction.palette, mood, primaryGamut)
    : pickPalette(mood, curation.primaryScene);
  const motif = direction.motif ?? null;
  const rainComfort = analyzeRainAndComfort({
    analysis,
    song,
    summary: direction.summary ?? '',
    moodArc: direction.moodArc ?? '',
  });
  const anyRequestedRain = direction.weather === 'rain' || (direction.sections ?? []).some((s) => s.weather === 'rain');
  const allowNebbiaRain = !rainComfort.hasWarmComfort && (
    rainComfort.hasExplicitRain
    || (
      anyRequestedRain
      && mood.valence <= 0.32
      && mood.warmth <= 0.38
      && mood.energy < 0.65
      && rainComfort.hasGriefSignal
    )
  );
  const dryNebbiaWeather = motif === 'celestial' || /星|月|夜空|star|moon/iu.test(`${direction.summary ?? ''} ${direction.moodArc ?? ''}`)
    ? 'stars'
    : 'dust';
  const rawBase = WEATHERS[direction.weather] ? direction.weather : 'dust';
  const base = rawBase === 'rain' && (curation.primaryScene !== 'nebbia' || !allowNebbiaRain)
    ? (curation.primaryScene === 'diorama' ? 'stars' : (mood.warmth >= 0.56 && curation.primaryScene !== 'metaphor' ? 'fireflies' : dryNebbiaWeather))
    : rawBase;
  const sections = new Map((direction.sections ?? []).map((section) => [section.p, section]));

  const paragraphs = [];
  const shells = [];
  const sparklers = [];
  const firstByRepeat = new Map();
  let previous = null;

  for (const paragraph of analysis.paragraphs) {
    if (paragraph.kind === 'credits') continue;
    const random = createRandom((seed ^ hashString(`p${paragraph.index}`)) >>> 0);
    const ai = sections.get(paragraph.index) ?? (paragraph.repeatOf !== undefined ? sections.get(paragraph.repeatOf) : undefined);
    const energy = clamp(ai?.energy ?? mood.energy + (KIND_ENERGY[paragraph.kind] ?? 0), 0.05, 1);
    const vertical = canVertical(analysis, paragraph);
    const collage = canCollage(analysis, paragraph);

    let scene = ai?.scene ?? null;
    if (!scene && paragraph.repeatOf !== undefined && firstByRepeat.has(paragraph.repeatOf)) scene = firstByRepeat.get(paragraph.repeatOf);
    if (!scene) scene = chooseScene(random, { kind: paragraph.kind, valence: mood.valence, energy, vertical, collage, previous });
    if (scene === 'vertical' && !vertical) scene = 'stanza';
    // A quiet sad song gets no collage even if asked (the M1 evaluation caught the AI doing it once).
    if (scene === 'collage' && (!collage || quietSad)) scene = 'hero';
    if (!SCENES[scene]) scene = 'center';
    firstByRepeat.set(paragraph.index, scene);

    let accent = null;
    let weather = base;
    if (ai?.weather) {
      if (ACCENTS[ai.weather]) accent = ai.weather;
      else weather = ai.weather;
    } else {
      accent = localAccent({ kind: paragraph.kind, valence: mood.valence, energy, songEnergy: mood.energy });
    }
    // Fireworks in a dark song read as a celebration it is not: the sparkler says it quietly.
    if (accent === 'fireworks' && mood.valence < 0.4) accent = 'sparkler';
    const burst = accent ? clamp(ai?.burst ?? (accent === 'fireworks' ? 0.45 + 0.5 * energy : 0.55), 0.15, 1) : 0;

    let keyword = keywordAt(analysis, paragraph, ai?.keyword);
    const wantsKeyword = scene === 'hero' || scene === 'collage' || paragraph.kind === 'chorus';
    if (!keyword && wantsKeyword) keyword = localKeyword(analysis, paragraph, segment);
    if (!keyword && scene === 'hero') {
      const first = analysis.items[paragraph.lines[0]];
      const head = segment(first.line).find((seg) => seg.isWordLike);
      keyword = head ? keywordAt(analysis, paragraph, head.segment.trim()) : null;
      if (!keyword) scene = 'center';
    }

    const firstLine = analysis.items[paragraph.lines[0]];
    const show = Math.max(0, firstLine.start - LINE_LEAD - ORNAMENT_LEAD);
    const end = paragraph.end + PARAGRAPH_TAIL;
    const mirror = random() < 0.5;

    const aiMotion = normalizeMotion(ai?.motion);
    let temperament = aiMotion && TEMPERAMENTS[aiMotion] ? aiMotion : temperamentOf(energy, mood.valence);
    // A sad song is never bouncy. A dark but driving one (hard rap, angry rock) may be:
    // the 22 real directions so far gave those valence ~0.3 with energy 0.7+.
    if (temperament === 'punchy' && quietSad) temperament = 'dramatic';
    // Read locally, a chorus boost alone must not make a mid-energy love song bounce.
    if (temperament === 'punchy' && !aiMotion && mood.energy < 0.6) temperament = 'dramatic';

    paragraphs.push({
      index: paragraph.index,
      kind: paragraph.kind,
      ordinal: paragraph.ordinal,
      repeatOf: paragraph.repeatOf,
      wide: paragraph.wide,
      temperament,
      lines: paragraph.lines,
      show,
      end,
      scene,
      isAiChorus: ai?.scene === 'hero' || ai?.scene === 'collage',
      style: ai?.style ?? null,
      aiUse: ai?.use ?? null,
      weather,
      accent,
      energy,
      burst,
      keyword,
      mirror,
      variant: random(),
    });

    previous = scene;
  }

  // The chorus is never calmer than the verses: lift it to their average (rounded up).
  const rank = (temperament) => TEMPERAMENT_ORDER.indexOf(temperament);
  const verses = paragraphs.filter((p) => p.kind === 'verse').map((p) => rank(p.temperament));
  if (verses.length) {
    const floor = Math.ceil(verses.reduce((a, b) => a + b, 0) / verses.length);
    for (const p of paragraphs) if (p.kind === 'chorus' && rank(p.temperament) < floor) p.temperament = TEMPERAMENT_ORDER[floor];
  }

  // How many times a paragraph's words came before; the last return of a chorus is the climax.
  const roots = paragraphs.map((p) => p.repeatOf ?? p.index);
  paragraphs.forEach((p, i) => {
    p.nth = roots.slice(0, i).filter((root) => root === roots[i]).length;
    p.climax = p.kind === 'chorus' && p.nth > 0 && !roots.slice(i + 1).includes(roots[i]);
  });
  // Fallback peak marker for songs whose final climax chorus changes lyrics (no exact text repeat):
  if (!paragraphs.some((p) => p.climax)) {
    let bestIdx = -1;
    let bestScore = -1;
    paragraphs.forEach((p, i) => {
      if (p.kind === 'intro' || p.kind === 'breath' || p.kind === 'outro') return;
      if (p.kind !== 'chorus' && !(p.isAiChorus && p.energy >= mood.energy + 0.12)) return;
      const score = p.energy + (i >= Math.floor(paragraphs.length * 0.45) ? 0.08 : 0) + i * 0.005;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    });
    if (bestIdx >= 0) paragraphs[bestIdx].isPeakSection = true;
  }

  const bpm = tempo?.bpm && tempo.confidence >= 0.4 ? tempo.bpm : null;
  paragraphs.forEach((p, idx) => {
    const pPace = paceOf({ density: densityOf(analysis, p), bpm, calm });
    p.fusionScene = resolveParagraphScene(curation, { ...p, motif }, idx, paragraphs.length, {
      calm,
      pace: pPace,
      fusionStyle: resolvedFusionStyle,
      curationDepth: resolvedCurationDepth,
    });
    const profile = SCENE_PROFILES[p.fusionScene] ?? SCENE_PROFILES.lumiere;

    // Strict per-scene particle & accent discipline:
    // 1. `fireworks` ONLY on Hanabi non-verse/non-intro/non-breath climax/chorus/lift passages!
    const hanabiPeakAllowed = p.fusionScene === 'hanabi' && !calm && p.kind !== 'intro' && p.kind !== 'verse' && p.kind !== 'breath';
    if (p.accent === 'fireworks' && !hanabiPeakAllowed) {
      p.accent = (p.fusionScene === 'lumiere' || p.fusionScene === 'nebbia') && p.kind === 'chorus' && p.energy >= 0.48
        ? 'sparkler'
        : null;
      if (!p.accent) p.burst = 0;
    }
    // 2. Metaphor bans fireworks, sparklers, petals, fireflies, rain & snow completely;
    //    Non-nebbia scenes ban rain completely; Dry Nebbia (`!allowNebbiaRain`) purifies false rain & never coerces fireflies into rain!
    if (p.fusionScene === 'metaphor') {
      if (p.accent) {
        p.accent = null;
        p.burst = 0;
      }
      if (p.weather === 'petals' || p.weather === 'fireflies' || p.weather === 'rain' || p.weather === 'snow') {
        p.weather = p.energy >= 0.68 ? 'embers' : 'dust';
      }
    } else if (p.fusionScene === 'nebbia') {
      if (profile.forbiddenWeathers.includes(p.weather)) {
        p.weather = base === 'snow' ? 'snow' : dryNebbiaWeather;
      }
      if (p.weather === 'rain' && !allowNebbiaRain) {
        p.weather = dryNebbiaWeather;
      }
    } else if (profile.forbiddenWeathers.includes(p.weather) || p.weather === 'rain') {
      if (p.fusionScene === 'hanabi') p.weather = mood.warmth >= 0.5 ? 'fireflies' : 'dust';
      else if (p.fusionScene === 'diorama') p.weather = 'stars';
      else p.weather = mood.warmth >= 0.58 ? 'fireflies' : 'dust';
    }

    if (p.accent === 'sparkler') {
      sparklers.push({ t0: p.show + 0.35, t1: p.end - 0.3, x: p.mirror ? 0.075 : 0.925, y: 0.48, intensity: p.burst || 0.55 });
    }

    if (hanabiPeakAllowed && p.accent === 'fireworks') {
      const pRand = createRandom((seed ^ hashString(`hb${p.index}`)) >>> 0);
      const types = mood.valence > 0.65 ? SHELL_TYPES.bright : mood.valence > 0.45 ? SHELL_TYPES.mid : SHELL_TYPES.dark;
      const tHitFloor = (v) => v;
      let shellSlot = 0;
      const addShell = (t0, rise, scaleMul = 1) => {
        if (shells.some((sh) => Math.abs(sh.t0 - tHitFloor(t0)) < 0.28)) return;
        const anchor = pickFireworkSkyAnchor(pRand(), pRand(), shellSlot++);
        shells.push({
          t0,
          x: anchor.x,
          y: anchor.y,
          type: types[Math.floor(pRand() * types.length)],
          color: Math.floor(pRand() * 16),
          scale: (0.8 + 0.42 * pRand() * (0.5 + p.burst)) * scaleMul * anchor.scaleMul,
          rise,
          seed: Math.floor(pRand() * 1e9),
        });
      };
      const firstItem = analysis.items[p.lines[0]];
      const volley = 1 + Math.round(p.burst * 2);
      for (let k = 0; k < volley; k += 1) addShell(firstItem.start + 0.04 + k * 0.34, true);
      for (const lineIdx of p.lines.slice(1)) {
        if (pRand() < Math.max(0.65, p.burst * 0.8)) addShell(analysis.items[lineIdx].start + 0.04, true);
      }
      if (p.keyword) addShell(p.keyword.start, true, 1.05);
    }
  });
  const shots = buildShots({ analysis, paragraphs, seed, calm, segment, bpm, motif, fastStyle: resolvedFastStyle, fusionStyle: resolvedFusionStyle });
  const { wipes, floods, lightsOuts, blackouts } = stageParagraphs({ paragraphs, shots, seed, calm });
  planFusionTimeline({ paragraphs, shots, seed, calm });

  // Hanabi `bloomBurst` safety flank salute: if a `bloomBurstIn` handoff has no firework shell within 0.35s,
  // fire one low-wing non-text-colliding celebratory spark/peony shell at `t0 + 0.10s` via `pickFireworkSkyAnchor`.
  if (!calm) {
    const burstRand = createRandom((seed ^ hashString('bloomSalute')) >>> 0);
    let saluteSlot = 3;
    shots.forEach((s, idx) => {
      if (s.fusionScene !== 'hanabi' || s.transIn !== 'bloomBurstIn') return;
      const prevShot = idx > 0 ? shots[idx - 1] : null;
      const burstT = prevShot ? (prevShot.outAt ?? prevShot.exitStart) + 0.1 : s.show + 0.08;
      if (shells.some((sh) => Math.abs(sh.t0 - burstT) < 0.35)) return;
      const anchor = pickFireworkSkyAnchor(burstRand(), burstRand(), saluteSlot++);
      shells.push({
        t0: burstT,
        x: anchor.x,
        y: anchor.y,
        type: s.climax ? 'peony' : 'spark',
        color: Math.floor(burstRand() * 16),
        scale: (s.climax ? 0.96 : 0.82) * anchor.scaleMul,
        rise: false,
        seed: Math.floor(burstRand() * 1e9),
      });
    });
  }

  // Title card: the song's name (and its credits) while the intro plays, when there is room.
  const firstSung = analysis.sung[0];
  const credits = analysis.paragraphs.find((p) => p.kind === 'credits')?.lines ?? [];
  const introEnd = firstSung ? firstSung.start - LINE_LEAD - 0.6 : 8;
  const title = introEnd >= 2.6 ? { show: 0.25, end: Math.min(introEnd, 0.25 + 10), credits } : null;

  return {
    source: direction.src,
    summary: direction.summary ?? '',
    mood,
    curation,
    palette,
    weather: base,
    motif,
    calm,
    fastStyle: resolvedFastStyle,
    fusionStyle: resolvedFusionStyle,
    curationDepth: resolvedCurationDepth,
    paragraphs,
    shots,
    wipes,
    floods,
    lightsOuts,
    blackouts,
    shells: shells.sort((a, b) => a.t0 - b.t0),
    sparklers,
    title,
  };
};

// ---------------------------------------------------------------- shots

/*
 * Word-shot kinds by passage (after 商籁): a sad song stays with hanging columns, magazine columns,
 * a quiet orbit or a ribbon, its chorus may set one word huge; a lively one adds scattered words
 * and impacts. A single line may also take a one-line layout.
 */
const KINDS = {
  calm: ['couplet', 'tableau', 'stairs', 'drop', 'split', 'orbit', 'column', 'rhythm', 'ribbon'],
  calmChorus: ['orbit', 'impact', 'drop', 'split', 'column'],
  gentle: ['couplet', 'tableau', 'stairs', 'drop', 'orbit', 'split', 'ribbon'],
  lyrical: ['orbit', 'stairs', 'drop', 'split', 'rhythm', 'column', 'ribbon'],
  dramatic: ['impact', 'split', 'drop', 'rhythm', 'column', 'scatter', 'orbit'],
  punchy: ['impact', 'rhythm', 'split', 'scatter', 'ribbon', 'drop', 'orbit'],
};
const SINGLE_LINE = { calm: ['type'], lively: ['type', 'hero'] };
const SCENE_KINDS = { whisper: ['couplet', 'tableau'], hero: ['impact', 'orbit'], collage: ['impact', 'ribbon', 'orbit', 'scatter'] };
/* The background each kind draws: a line-art emblem, a magazine grid, a staff, a few squares. */
const BACKGROUND = { column: 'mesh', ribbon: 'staff', tableau: 'squares', drop: 'mesh', rhythm: 'squares', cloud: 'guides', couplet: 'emblem' };
/* One guide around the main word (omitted on mesh/staff/guides or calm verses to prevent box clutter). */
const GUIDES = { calm: ['underline'], lively: ['underline', 'frame', 'crosshair', 'diamondFrame', 'arches'] };
/* Certified pure 5-Scene Fusion fallbacks (zero whipIn, zero panIn, zero wipeIn). */
const OPENERS = {
  gentle: ['beamSweepIn', 'mistDissolveIn'],
  lyrical: ['lightsOutIn', 'beamSweepIn'],
  shutter: ['razorSnapIn', 'floodIn', 'shutterBlackoutIn'],
  silk: ['ascendFlowIn', 'corridorCraneIn', 'bloomBurstIn'],
};
const CUTS = {
  gentle: ['beamSweepIn', 'mistDissolveIn'],
  lyrical: ['beamSweepIn'],
  shutter: ['razorSnapIn'],
  silk: ['ascendFlowIn', 'corridorPushIn', 'beamSweepIn'],
};
const CALM_SHOTS = {
  opener: ['warmBreathIn', 'mistDissolveIn', 'lightsOutIn'],
  cut: ['mistDissolveIn', 'beamSweepIn'],
};
const PAGE_DECOR = { page: ['margin'], vertical: ['grid'], world: ['squares'] };

/*
 * How fast a paragraph is sung: Chinese characters a second (a Latin word counts as 1.8, about its
 * syllables), over the time its lines are actually sung.
 */
export const densityOf = (analysis, paragraph) => {
  let amount = 0;
  let time = 0;
  for (const index of paragraph.lines) {
    const item = analysis.items[index];
    const text = String(item.line.fullText ?? '');
    const wide = Array.from(text).filter((c) => WIDE.test(c)).length;
    const latin = text.replace(/[^\s\p{L}'’]/gu, ' ').split(/\s+/).filter((w) => w && !WIDE.test(w)).length;
    amount += wide + latin * 1.8;
    // The time the line is actually sung (its own end), not the time it stays on screen.
    const end = item.end > item.start + 0.3 ? item.end : item.renderEnd;
    time += Math.max(0.6, end - item.start);
  }
  return amount / Math.max(0.6, time);
};

/* When a line has been sung to its end: its own end time, or when the host hides it. */
const sungEndOf = (item) => (item.end > item.start + 0.3 ? Math.min(item.end, item.renderEnd + 1) : item.renderEnd);

/**
 * Cross-checks an audio BPM estimate against sung vocal density so a slow ballad heard at double
 * time (~140 BPM) is folded back to half, and a rapid track heard at half time (~64 BPM) doubles.
 */
export const effectiveBpm = (bpm, density, calm = false) => {
  if (!Number.isFinite(bpm) || bpm <= 0) return null;
  if ((calm && bpm >= 120) || (bpm >= 132 && density < 2.6)) return bpm / 2;
  if (!calm && bpm <= 68 && density >= 4.2) return bpm * 2;
  return bpm;
};

/**
 * A paragraph's pace: 'rap' when it is sung very densely, else from the heard tempo (or the density
 * until the tempo is heard): 'fast', 'slow' or 'mid'. A sad song is always taken slowly.
 */
export const paceOf = ({ density, bpm, calm }) => {
  if (density >= 5.5) return 'rap';
  if (calm) return 'slow';
  const realBpm = effectiveBpm(bpm, density, calm);
  if (realBpm ? realBpm >= 112 : density >= 4.2) return 'fast';
  if (realBpm ? realBpm < 92 : density < 3) return 'slow';
  return 'mid';
};
/* The kinds a pace brings in (after Folia's modes): 流光 and 云阶 for slow songs, 心象 for fast ones. */
const PACE_KINDS = { slow: ['lyric', 'cloud', 'lyric', 'cloud'], mid: ['lyric', 'cloud'], fast: ['shards', 'shards'], rap: ['shards'] };
const DIRECTIONS = [[1, 0], [-1, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];

const pickAvoiding = (random, list, avoid = []) => {
  const pool = list.filter((x) => !avoid.includes(x));
  const from = pool.length ? pool : list;
  return from[Math.floor(random() * from.length) % from.length];
};

/* Phrase count without measuring: space-separated runs, or a long run counted as two. */
const phraseCount = (item) => {
  const runs = String(item.line.fullText ?? '').trim().split(/\s+/).filter(Boolean);
  return runs.reduce((n, run) => n + (Array.from(run).length >= 6 ? 2 : 1), 0);
};

const layoutFits = (layout, item, paragraph) => {
  const visible = visibleLength(item);
  // The line itself must be CJK: a mixed line ("Oh yeah …") would turn its Latin sideways.
  if (layout === 'vertical') return paragraph.wide >= 0.85 && item.wide >= 0.85 && visible <= 14;
  if (layout === 'stack' || layout === 'split') return phraseCount(item) >= 2;
  if (layout === 'hero') return visible >= 2;
  if (layout === 'type') return visible >= 4 && visible <= 28;
  return true;
};

/* Whether a paragraph is set as one page (every line stays on it), and which page. */
const pageFor = (paragraph, analysis) => {
  const items = paragraph.lines.map((index) => analysis.items[index]);
  if (items.length < 2 || items.length > 8) return null;
  if (paragraph.scene === 'stanza') return 'page';
  if (paragraph.scene === 'vertical') return items.length <= 7 && items.every((item) => layoutFits('vertical', item, paragraph)) ? 'vertical' : 'page';
  return null;
};

/* Lines grouped into word shots the way 商籁 groups them: up to four lines and six seconds, and here
 * at most a dozen words, so each word can be set large. */
const groupLines = (analysis, paragraph, segment) => {
  const groups = [];
  let group = [];
  let words = 0;
  for (const index of paragraph.lines) {
    const item = analysis.items[index];
    const count = Math.max(1, segment(item.line).filter((seg) => seg.isWordLike).length);
    if (group.length && (group.length >= 4 || item.renderEnd - analysis.items[group[0]].start > 6 || words + count > 12)) {
      groups.push(group);
      group = [];
      words = 0;
    }
    group.push(index);
    words += count;
  }
  if (group.length) groups.push(group);
  return groups;
};

/**
 * Shots. A stanza or a vertical scroll is one page for its whole paragraph. Every other paragraph
 * is cut into word shots of one to four lines (after 商籁): all their words set around one main
 * word, each appearing as it is sung, on a line-art emblem, a grid or a staff, the camera a little
 * close and pushing in slowly. Neighbouring shots never repeat a kind; a returning chorus keeps its
 * motions but is set anew; its last return is set as big as it gets.
 */
const buildShots = ({ analysis, paragraphs, seed, calm, segment, bpm, motif = null, fastStyle = 'auto', fusionStyle = 'auto' }) => {
  const shots = [];
  const recipesByParagraph = new Map();
  let previous = null;
  let earlier = null;
  let stanzaPaged = false;
  for (const paragraph of paragraphs) {
    const random = createRandom((seed ^ hashString(`s${paragraph.index}`)) >>> 0);
    const temperament = paragraph.temperament;
    const source = paragraph.repeatOf !== undefined ? recipesByParagraph.get(paragraph.repeatOf) : null;
    const recipes = [];
    const fusionScene = paragraph.fusionScene ?? (calm ? 'nebbia' : 'lumiere');
    const profile = SCENE_PROFILES[fusionScene] ?? SCENE_PROFILES.lumiere;
    const emblemPool = emblemsForMotif(motif, calm || fusionScene === 'nebbia', profile.emblemMotifs);

    // Only the first stanza of a song is a manuscript page: with every stanza a page, the verses read
    // line after line (the user found that monotonous). Later ones get word shots; a repeat keeps its page.
    const pace = paceOf({ density: densityOf(analysis, paragraph), bpm, calm });
    let page = pageFor(paragraph, analysis);
    if (page === 'vertical' && profile.forbiddenLayouts.includes('vertical')) {
      page = profile.forbiddenLayouts.includes('page') ? null : 'page';
    }
    if (page === 'page' && profile.forbiddenLayouts.includes('page')) page = null;
    // A rapped verse (when scene permits `world`) or an explicit AI-directed lively 'world' verse: one 浮名 sheet.
    if (((pace === 'rap' && !profile.forbiddenLayouts.includes('world')) || (!calm && paragraph.style === 'world')) && paragraph.kind !== 'chorus' && paragraph.lines.length >= 2 && paragraph.lines.length <= 12) {
      page = 'world';
    }
    if (page === 'page' && stanzaPaged && !source?.page) page = null;
    if (page === 'page') stanzaPaged = true;

    const fastEngine = resolveFastEngine({ calm, temperament, layout: page, pace, fastStyle });
    paragraph.fastEngine = fastEngine;
    const fusionPool = FUSION_POOLS[fusionScene] ?? FUSION_POOLS.lumiere;
    const pools = poolsFor({ temperament, fastEngine, calm });
    // Strictly seal each scene to its own certified 60fps transition whitelist; Dry Nebbia (`weather !== 'rain'`) uses pure bokeh `mistDissolveIn` without wet glass curtain.
    const isDryNebbia = fusionScene === 'nebbia' && paragraph.weather !== 'rain';
    const openers = isDryNebbia
      ? ['warmBreathIn', 'mistDissolveIn']
      : (calm && fusionScene !== 'nebbia' && fusionScene !== 'lumiere'
        ? CALM_SHOTS.opener
        : [...fusionPool.openers]);
    const cuts = isDryNebbia
      ? ['mistDissolveIn']
      : (calm && fusionScene !== 'nebbia' && fusionScene !== 'lumiere'
        ? CALM_SHOTS.cut
        : [...fusionPool.cuts]);
    const common = {
      paragraph: paragraph.index,
      temperament,
      pace,
      calm,
      fastStyle,
      fusionStyle,
      fastEngine,
      fusionScene,
      energy: paragraph.energy,
      accentWeather: paragraph.accent,
      weather: paragraph.weather,
      climax: paragraph.climax,
    };

    if (page) {
      const base = source?.page ? source[0] : null;
      const items = paragraph.lines.map((index) => analysis.items[index]);
      const variant = base?.variant ?? random();
      // Wide 浮名 rows must not use horizontal-implosion entrances; route to shutter cuts or silk glides by engine.
      const worldEnters = calm
        ? ['fade', 'drift']
        : fastEngine === 'shutter'
          ? ['shutterCut', 'shutterRise', 'shutterFocus', 'fade']
          : fastEngine === 'silk'
            ? ['silkGlide', 'anamorphicRise', 'opticalPull', 'prismFocus']
            : ['slide', 'rise', 'focus', 'fade'];
      const enterPool = page === 'world' ? worldEnters : pools.enter;
      const recipe = {
        variant,
        layout: page,
        enter: base?.enter && enterPool.includes(base.enter) ? base.enter : pickAvoiding(random, enterPool, [previous?.enter]),
        // Every page line emerges softly ahead of the vocal as a cohesive line (never popping char-by-char on timestamps).
        mode: 'line',
        sing: base?.sing && pools.sing.includes(base.sing) ? base.sing : pickAvoiding(random, pools.sing, [previous?.sing]),
        exit: base?.exit && pools.exit.includes(base.exit) ? base.exit : pickAvoiding(random, pools.exit, [previous?.exit]),
        camera: page === 'world' ? 'fly' : 'track',
        transIn: pickAvoiding(random, openers),
        order: 'forward',
        decor: [...(page === 'page' && pageStyleOf(variant) !== 'margin' ? [] : PAGE_DECOR[page]), 'emblem'],
        emblem: pickAvoiding(random, emblemPool, [previous?.emblem]),
      };
      recipes.push(recipe);
      recipes.page = true;
      recipesByParagraph.set(paragraph.index, recipes);
      const [dirX, dirY] = DIRECTIONS[Math.floor(random() * DIRECTIONS.length)];
      const kwLine = paragraph.keyword ? paragraph.lines.indexOf(paragraph.keyword.item) : -1;
      const shot = {
        id: `${paragraph.index}:page`,
        ...common,
        indexInParagraph: 0,
        timingClass: 'normal',
        item: paragraph.lines[0],
        items: paragraph.lines,
        first: true,
        last: true,
        ...recipe,
        mirror: paragraph.mirror !== Boolean(base),
        dir: { x: dirX, y: dirY },
        keyword: kwLine >= 0 ? { line: kwLine, charIndex: paragraph.keyword.charIndex, length: paragraph.keyword.length } : null,
        show: Math.max(0, items[0].start - pools.lead),
        start: items[0].start,
        lastStart: items[items.length - 1].start,
        renderEnd: items[items.length - 1].renderEnd,
        sungEnd: sungEndOf(items[items.length - 1]),
      };
      shots.push(shot);
      earlier = previous;
      previous = shot;
      continue;
    }

    const groups = groupLines(analysis, paragraph, segment);
    const chorusLike = paragraph.kind === 'chorus' || paragraph.climax;
    const baseKindPool = SCENE_KINDS[paragraph.scene]
      ?? (calm ? (chorusLike ? KINDS.calmChorus : KINDS.calm) : KINDS[temperament] ?? KINDS.lyrical);
    const scenePreferred = paragraph.climax ? profile.climaxLayouts : profile.preferredLayouts;
    const forbidden = new Set(profile.forbiddenLayouts);
    groups.forEach((group, k) => {
      const items = group.map((index) => analysis.items[index]);
      const base = source && !source.page ? source[k] : null;
      const words = group.reduce((n, index) => n + segment(analysis.items[index].line).filter((seg) => seg.isWordLike).length, 0);
      // Differentiated scene layout pool: strongly weights `SCENE_PROFILES[fusionScene]` signature layouts & strips forbidden ones.
      let pool = paragraph.climax
        ? [...scenePreferred, ...scenePreferred, 'orbit']
        : [...scenePreferred, ...scenePreferred, ...baseKindPool];
      if (group.length === 1 && random() < (fusionScene === 'metaphor' || fusionScene === 'diorama' ? 0.52 : 0.35)) {
        const singleCandidates = fusionScene === 'diorama'
          ? ['centerBig', 'hero']
          : fusionScene === 'metaphor'
            ? ['type', 'hero']
            : (calm ? SINGLE_LINE.calm : SINGLE_LINE.lively);
        pool = [...pool, ...singleCandidates];
      }
      pool = [...pool, ...PACE_KINDS[pace]];
      if (paragraph.style === 'flowing') pool = [...pool, 'lyric', 'cloud', 'lyric', 'cloud'];
      // Enforce scene forbidden layout blacklist before optional explicit AI `shards` override.
      pool = pool.filter((kind) => !forbidden.has(kind));
      if (paragraph.style === 'shards' && !calm) pool = [...pool, 'shards', 'shards', 'shards'];
      if (calm) pool = pool.filter((kind) => kind !== 'scatter' && kind !== 'shards');
      // A ribbon is one single short row: multi-line shots would shrink trailing lines into corner footnotes.
      if (group.length > 1 || words > 6 || items.reduce((n, item) => n + visibleLength(item), 0) > 8) pool = pool.filter((kind) => kind !== 'ribbon');
      if (group.length !== 2 && !(group.length === 1 && phraseCount(items[0]) >= 2)) pool = pool.filter((kind) => kind !== 'couplet');
      if (!paragraph.wide || paragraph.wide < 0.85) pool = pool.filter((kind) => kind !== 'tableau');
      pool = pool.filter((kind) => (group.length > 1 ? !['type', 'hero', 'centerBig', 'stack'].includes(kind) : layoutFits(kind, items[0], paragraph)));
      if (!pool.length) pool = [fusionScene === 'metaphor' ? 'split' : 'orbit'];
      // A returning chorus is set anew: another kind than the first time.
      const layout = pickAvoiding(random, pool, [previous?.layout, earlier?.layout, base?.layout]);
      const enter = base?.enter && pools.enter.includes(base.enter) ? base.enter : pickAvoiding(random, pools.enter, [previous?.enter]);
      const guides = calm ? GUIDES.calm : GUIDES.lively;
      const rawBg = BACKGROUND[layout] ?? 'emblem';
      // Diorama uses 2.5D architectural monolith portals; Metaphor bans closed 90° rectangular mesh boxes.
      const background = (fusionScene === 'diorama' && (rawBg === 'mesh' || rawBg === 'guides' || rawBg === 'squares'))
        ? 'emblem'
        : (fusionScene === 'metaphor' && rawBg === 'mesh')
          ? 'squares'
          : rawBg;
      const timingClass = items.length === 1 ? (items[0].timingClass ?? 'normal') : 'normal';
      // Mutual exclusion: mesh, staff, guides, couplet and micro shots stay clean without extra frames.
      const allowGuide = timingClass !== 'micro' && background !== 'mesh' && background !== 'staff' && background !== 'guides' && layout !== 'couplet';
      const secondary = !allowGuide
        ? null
        : calm
          ? (chorusLike || paragraph.keyword ? 'underline' : null)
          : pickAvoiding(random, guides, [previous?.decor?.[1]]);
      const climaxOpener = calm
        ? (fusionScene === 'lumiere' ? 'lightsOutIn' : 'warmBreathIn')
        : (fusionPool.climaxOpener ?? (fastEngine === 'shutter' ? 'razorSnapIn' : 'ascendFlowIn'));
      // Break Hanabi intra-chorus monotony: weave `bloomBurstIn` periodically into high-energy chorus phrases alongside `ascendFlowIn`.
      const hanabiIntraBloom = fusionScene === 'hanabi'
        && !calm
        && k > 0
        && chorusLike
        && previous?.transIn !== 'bloomBurstIn'
        && (k % 3 === 2 || ((paragraph.energy ?? 0.65) >= 0.78 && random() < 0.34));
      const recipe = {
        layout,
        enter,
        // Every layout mists in cohesively ahead of singing and glides optical warmth across the readable base as sung.
        mode: 'line',
        sing: base?.sing && pools.sing.includes(base.sing) ? base.sing : pickAvoiding(random, pools.sing, [previous?.sing]),
        exit: base?.exit && pools.exit.includes(base.exit) ? base.exit : pickAvoiding(random, pools.exit, [previous?.exit]),
        camera: 'focus',
        transIn: k === 0
          ? (paragraph.climax ? climaxOpener : pickAvoiding(random, openers))
          : (hanabiIntraBloom ? 'bloomBurstIn' : pickAvoiding(random, cuts, [previous?.transIn])),
        order: timingClass === 'micro' ? 'forward' : orderFor(enter, random()),
        decor: secondary ? [background, secondary] : [background],
        emblem: pickAvoiding(random, emblemPool, [previous?.emblem, base?.emblem]),
      };
      recipes.push(recipe);

      const [dirX, dirY] = DIRECTIONS[Math.floor(random() * DIRECTIONS.length)];
      const kw = paragraph.keyword && group.includes(paragraph.keyword.item)
        ? { line: group.indexOf(paragraph.keyword.item), charIndex: paragraph.keyword.charIndex, length: paragraph.keyword.length }
        : null;
      const shutter = fastEngine === 'shutter';
      const shot = {
        id: `${paragraph.index}:${k}`,
        ...common,
        indexInParagraph: k,
        timingClass,
        item: group[0],
        items: group,
        first: k === 0,
        last: k === groups.length - 1,
        ...recipe,
        variant: random(),
        mirror: ((k % 2 === 1) !== paragraph.mirror) !== Boolean(base),
        dir: { x: dirX, y: dirY },
        keyword: kw,
        // Pure axial scenes (lumiere / metaphor) & shutter/calm/type/world lock 0.00° tilt; hanabi/diorama allow subtle entry breath.
        zoom: shutter ? 1 : calm ? 1.01 + 0.02 * random() : 1.02 + 0.03 * random() + (paragraph.climax ? 0.02 : 0),
        tilt: (calm || shutter || layout === 'type' || layout === 'world' || fusionScene === 'lumiere' || fusionScene === 'metaphor' ? 0 : (random() - 0.5) * 0.032),
        // Words already sung stay; only a page's earlier lines step back further.
        pastFade: 0.3,
        show: Math.max(0, items[0].start - pools.lead),
        start: items[0].start,
        lastStart: items[items.length - 1].start,
        renderEnd: items[items.length - 1].renderEnd,
        sungEnd: sungEndOf(items[items.length - 1]),
      };
      shots.push(shot);
      earlier = previous;
      previous = shot;
    });
    recipesByParagraph.set(paragraph.index, recipes);
  }

  // Timing: a shot leaves as the next one arrives (they overlap for the transition), or when the host
  // would hide its line, but never before its last line has been sung to its end (leaving earlier
  // took the end of a line away, or words that had not appeared yet, wherever lines follow closely).
  // The next shot shows at most 0.35 s before that, yet is in place 0.15 s before its own line.
  // Initial baseline timing before paragraph transition assignment & single-origin `t0` synchronization.
  shots.forEach((shot, i) => {
    const next = shots[i + 1];
    const spec = next ? CERTIFIED_TRANS_SPECS[next.transIn] : null;
    const baseExit = Math.max(shot.show + 0.9, shot.sungEnd);
    shot.exitStart = baseExit;
    shot.outAt = baseExit;
    shot.transOut = next ? (spec?.pairOut ?? 'beamSweepOut') : 'none';
    shot.nextDir = next?.dir ?? shot.dir;
  });
  return shots;
};

// ---------------------------------------------------------------- paragraph transitions & single-origin t0 schedule

const TRANSITIONS = {
  calm: [['warmBreath', 2.4], ['lightsOut', 1.2], ['mistDissolve', 0.9]],
  gentle: [['beamSweep', 1.8], ['warmBreath', 1.4]],
  lyrical: [['lightsOut', 1.8], ['beamSweep', 1.2]],
  shutter: [['inkFlood', 4.0], ['shutterBlackout', 1.8], ['razorSnap', 1.0]],
  silk: [['ascendFlow', 1.7], ['corridorCrane', 1.5], ['bloomBurst', 1.4]],
};
const FLOOD_ANGLES = [0, Math.PI, 0.08, Math.PI - 0.08, -0.08, Math.PI + 0.08];

/**
 * Assigns certified inter-paragraph transitions (plus at most 1 intra-paragraph sumi-ink wave inside long Metaphor sections)
 * and unifies every shot pair onto a Single-Origin Continuous Handoff zero-point (`t0 = old.outAt`).
 */
const stageParagraphs = ({ paragraphs, shots, seed, calm }) => {
  const random = createRandom((seed ^ hashString('staging')) >>> 0);
  const shotsOf = (p) => shots.filter((shot) => shot.paragraph === p.index);
  const wipes = [];
  const floods = [];
  const lightsOuts = [];
  const blackouts = [];

  // 1. Choose certified inter-paragraph transition kinds strictly from each paragraph's FUSION_POOLS whitelist.
  const interKinds = new Map();
  for (let i = 1; i < paragraphs.length; i += 1) {
    const before = shotsOf(paragraphs[i - 1]);
    const after = shotsOf(paragraphs[i]);
    if (!before.length || !after.length) continue;
    const old = before[before.length - 1];
    const next = after[0];
    const fusionScene = paragraphs[i].fusionScene;
    const isDryNebbia = fusionScene === 'nebbia' && paragraphs[i].weather !== 'rain' && paragraphs[i - 1].weather !== 'rain';
    const sceneTable = isDryNebbia
      ? [['warmBreath', 3.0], ['mistDissolve', 1.0]]
      : (FUSION_POOLS[fusionScene]?.transitions ?? null);
    const transKey = calm ? 'calm' : (paragraphs[i].fastEngine ?? paragraphs[i].temperament);
    const kind = paragraphs[i].climax && fusionScene === 'metaphor' && !calm && (next.start - old.sungEnd) < 0.28
      ? 'shutterBlackout'
      : weightedPick(random, sceneTable ?? TRANSITIONS[transKey] ?? TRANSITIONS.lyrical);
    interKinds.set(next.id, { kind, old, next, paraIdx: paragraphs[i].index, orderIdx: i, climax: Boolean(paragraphs[i].climax) });
  }

  // Ensure any opener shot that got `floodIn` or `shutterBlackoutIn` from intra-pool without staging falls back cleanly.
  for (const s of shots) {
    if ((s.transIn === 'floodIn' || s.transIn === 'shutterBlackoutIn') && !interKinds.has(s.id)) {
      s.transIn = 'razorSnapIn';
    }
  }

  // Apply chosen inter-paragraph transIn onto paragraph openers.
  for (const { kind, old, next, paraIdx, orderIdx, climax } of interKinds.values()) {
    const vocalGap = next.start - old.sungEnd;
    if ((kind === 'inkFlood' || kind === 'flood') && !calm) {
      if (vocalGap >= 0.28) {
        const floodAngle = FLOOD_ANGLES[Math.floor(random() * FLOOD_ANGLES.length)];
        next.angle = floodAngle;
        next.transIn = 'floodIn';
        next._floodMeta = { angle: floodAngle, tone: orderIdx % 4, paragraph: paraIdx };
      } else if (climax && vocalGap >= 0.38) {
        next.transIn = 'shutterBlackoutIn';
      } else {
        next.transIn = 'razorSnapIn';
      }
    } else if (kind === 'shutterBlackout' && !calm) {
      // Require enough gap (>= 0.60s) so `next.show = t0 + 0.30 <= next.start - 0.34` hosts 100ms dark valley + pre-vocal slam!
      next.transIn = vocalGap >= 0.6 ? 'shutterBlackoutIn' : (vocalGap >= 0.28 ? 'floodIn' : 'razorSnapIn');
      if (next.transIn === 'floodIn') {
        const floodAngle = FLOOD_ANGLES[Math.floor(random() * FLOOD_ANGLES.length)];
        next.angle = floodAngle;
        next._floodMeta = { angle: floodAngle, tone: orderIdx % 4, paragraph: paraIdx };
      }
    } else if (kind === 'ascendFlow' && !calm) {
      next.transIn = 'ascendFlowIn';
    } else if (kind === 'bloomBurst' && !calm) {
      next.transIn = 'bloomBurstIn';
    } else if (kind === 'corridorCrane' && !calm) {
      next.transIn = 'corridorCraneIn';
    } else if (kind === 'corridorPush' && !calm) {
      next.transIn = 'corridorPushIn';
    } else if ((kind === 'razorSnap' || kind === 'opticalSnap') && !calm) {
      next.transIn = 'razorSnapIn';
    } else if (kind === 'lightsOut') {
      next.transIn = vocalGap >= 0.22 ? 'lightsOutIn' : 'beamSweepIn';
    } else if (kind === 'warmBreath' || kind === 'breath') {
      const tightNebbiaFallback = next.weather === 'rain' ? 'rainWashIn' : 'mistDissolveIn';
      next.transIn = vocalGap >= 0.46 ? 'warmBreathIn' : tightNebbiaFallback;
    } else if (kind === 'mistDissolve') {
      next.transIn = 'mistDissolveIn';
    } else if (kind === 'rainWash') {
      next.transIn = next.weather === 'rain' ? 'rainWashIn' : 'mistDissolveIn';
    } else if (kind === 'beamSweep' || kind === 'focusPull') {
      next.transIn = 'beamSweepIn';
    } else {
      next.transIn = calm ? 'warmBreathIn' : 'beamSweepIn';
    }
  }

  // Allow at most 1 intra-paragraph `inkFlood` inside long Metaphor paragraphs (`shots.length >= 4` & `intraGap >= 0.48s`).
  if (!calm) {
    for (const para of paragraphs) {
      if (para.fusionScene !== 'metaphor') continue;
      const pShots = shotsOf(para);
      if (pShots.length < 4) continue;
      let bestIdx = -1;
      let bestGap = 0.479;
      const minGap = para.kind === 'chorus' || para.climax ? 0.36 : 0.48;
      bestGap = minGap - 1e-4;
      for (let k = 1; k < pShots.length; k += 1) {
        if (pShots[k].camera === 'fly' || pShots[k - 1].camera === 'fly') continue;
        const g = pShots[k].start - pShots[k - 1].sungEnd;
        if (g > bestGap) {
          bestGap = g;
          bestIdx = k;
        }
      }
      if (bestIdx > 0) {
        const target = pShots[bestIdx];
        const floodAngle = FLOOD_ANGLES[Math.floor(random() * FLOOD_ANGLES.length)];
        target.angle = floodAngle;
        target.transIn = 'floodIn';
        target._floodMeta = { angle: floodAngle, tone: (para.index + bestIdx) % 4, paragraph: para.index };
      }
    }
  }

  // 2. Single-Origin Continuous Handoff (`t0`) synchronization across all consecutive shots.
  shots.forEach((shot, i) => {
    const next = shots[i + 1];
    if (!next) {
      shot.exitStart = Math.max(shot.show + 0.9, shot.sungEnd, Math.min(shot.renderEnd + 0.15, shot.lastStart + 30));
      shot.outAt = shot.exitStart;
      shot.nextShow = Infinity;
      shot.transOut = 'none';
      return;
    }

    const spec = CERTIFIED_TRANS_SPECS[next.transIn] ?? CERTIFIED_TRANS_SPECS.beamSweepIn;
    const minExit = Math.max(shot.show + 0.9, shot.sungEnd - 0.04);
    const vocalGap = next.start - shot.sungEnd;

    // Physical full-screen inkFlood curtain: accelerated 0.34s rush-in / 0.44s retreat (0.78s total).
    if (next.transIn === 'floodIn') {
      const at = clamp(shot.sungEnd + vocalGap * 0.38, shot.sungEnd + 0.04, Math.max(shot.sungEnd + 0.04, next.start - 0.24));
      const meta = next._floodMeta ?? { angle: 0, tone: i % 4, paragraph: next.paragraph };
      floods.push({ t: at, angle: meta.angle, tone: meta.tone, paragraph: meta.paragraph });
      delete next._floodMeta;
      shot.exitStart = Math.max(minExit, at);
      shot.outAt = shot.exitStart;
      shot.transOut = 'floodOut';
      shot.floodOutAt = at;
      next.show = Math.max(shot.show + 0.25, Math.min(at, next.start - 0.24));
      next.floodInAt = at;
      next.floodAt = at;
      shot.nextShow = next.show;
      return;
    }

    // Long instrumental break (> 1.35s gap): old shot exits gracefully after its phrase; next shot enters cleanly ahead of its vocal.
    if (vocalGap > 1.35) {
      if (next.transIn === 'lightsOutIn' || next.transIn === 'shutterBlackoutIn') {
        // Keep dark-valley transitions tightly coupled around a true pre-entry blackout origin `t0`!
        const leadIn = next.transIn === 'shutterBlackoutIn' ? 0.34 : 0.56;
        const nextShow = Math.max(minExit + spec.stagger + 0.08, next.start - leadIn);
        const t0 = Math.max(minExit, nextShow - spec.stagger);
        shot.exitStart = t0;
        shot.outAt = t0;
        shot.transOut = spec.pairOut;
        next.show = t0 + spec.stagger;
        shot.nextShow = next.show;
        if (next.transIn === 'lightsOutIn') {
          next.lightsOutAt = t0;
          lightsOuts.push({ t0, reigniteAt: t0 + 0.36, dur: 0.94 });
        } else {
          next.blackoutAt = t0;
          blackouts.push({ t0, dur: 0.46 });
        }
        return;
      }
      const soloExit = Math.max(minExit, Math.min(shot.renderEnd + 0.12, next.start - spec.inDur - 0.35));
        shot.exitStart = soloExit;
      shot.outAt = soloExit;
      shot.transOut = spec.pairOut;
      next.show = Math.max(soloExit + Math.max(0.28, spec.stagger), next.start - Math.max(spec.inDur, 0.56));
      next.handoffOriginAt = soloExit;
      shot.nextShow = next.show;
      return;
    }

    // Connected lyric handoff: unify onto Single-Origin `t0` while strictly protecting minimum stagger phase
    // (`next.show >= t0 + spec.stagger * 0.85`, with explicit floors 0.12/0.10/0.08s so new shots never jump ahead of t0!).
    const minStaggerFor = (trIn, trSpec) => {
      const base = (trSpec?.stagger ?? 0.12) * 0.85;
      if (trIn === 'bloomBurstIn' || trIn === 'corridorCraneIn') return Math.max(base, 0.12);
      if (trIn === 'corridorPushIn') return Math.max(base, 0.1);
      if (trIn === 'razorSnapIn' || trIn === 'opticalSnapIn') return Math.max(base, 0.08);
      return base;
    };
    const isShutterValley = next.transIn === 'shutterBlackoutIn';
    const minStagger = minStaggerFor(next.transIn, spec);
    const earliestT0 = Math.max(shot.show + 0.9, shot.sungEnd - 0.049);
    const minPreLead = clamp(vocalGap * 0.45 + 0.115, 0.12, 0.36);
    const desiredLatestShow = Math.max(shot.show + 0.25, next.start - minPreLead);
    let t0 = minExit;
    let nextShow = t0 + spec.stagger;
    if (nextShow > desiredLatestShow) {
      t0 = clamp(desiredLatestShow - spec.stagger, earliestT0, minExit);
      nextShow = Math.max(t0 + minStagger, Math.min(t0 + spec.stagger, desiredLatestShow));
      if (isShutterValley && nextShow > next.start - 0.26) {
        const fbSpec = CERTIFIED_TRANS_SPECS.razorSnapIn;
        const fbMin = minStaggerFor('razorSnapIn', fbSpec);
        next.transIn = 'razorSnapIn';
        t0 = clamp(desiredLatestShow - fbSpec.stagger, earliestT0, minExit);
        nextShow = Math.max(t0 + fbMin, Math.min(t0 + fbSpec.stagger, desiredLatestShow));
        shot.outAt = t0;
        shot.exitStart = t0;
        shot.transOut = fbSpec.pairOut;
        next.show = nextShow;
        next.handoffOriginAt = t0;
        shot.nextShow = nextShow;
        return;
      }
    }
    shot.outAt = t0;
    shot.exitStart = t0;
    shot.transOut = spec.pairOut;
    next.show = nextShow;
    next.handoffOriginAt = t0;
    shot.nextShow = nextShow;

    if (next.transIn === 'lightsOutIn') {
      next.lightsOutAt = t0;
      lightsOuts.push({ t0, reigniteAt: t0 + 0.36, dur: 0.94 });
    } else if (next.transIn === 'shutterBlackoutIn') {
      next.blackoutAt = t0;
      blackouts.push({ t0, dur: 0.46 });
    }
  });

  return { wipes, floods, lightsOuts, blackouts };
};

/** The paragraph on screen (or coming up within `ahead` seconds) at time `t`, or null. */
export const paragraphAt = (plan, t, ahead = 0) => {
  let found = null;
  for (const paragraph of plan.paragraphs) {
    if (t >= paragraph.show - ahead && t <= paragraph.end) found = paragraph;
    if (paragraph.show - ahead > t) break;
  }
  return found;
};

/** Plain Intl.Segmenter word split, for hosts or tests without `folium.lyrics.segmentWords`. */
export const fallbackSegment = (() => {
  let segmenter = null;
  return (line) => {
    const text = String(line?.fullText ?? '');
    if (typeof Intl?.Segmenter === 'function') {
      segmenter ??= new Intl.Segmenter('zh', { granularity: 'word' });
      return [...segmenter.segment(text)].map((s) => ({ segment: s.segment, index: s.index, isWordLike: Boolean(s.isWordLike) }));
    }
    return text.split(/(\s+)/).map((segment) => ({ segment, index: 0, isWordLike: /\S/.test(segment) }));
  };
})();
