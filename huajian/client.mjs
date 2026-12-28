// 花笺 2.0.2 — built from src/ by dev/build.mjs; edit src/, not this file.
// Source modules are kept in separate scopes below, in dependency order.
import * as PIXI from './vendor/pixi.min.mjs';

// ---- src/store.mjs
const __store = (() => {
// The AI director's memory in the mod's data file (1 MB cap): one direction per
// song (about 1 KB), most recently used first, plus per-endpoint request
// quirks, audio tempo/key snapshots and usage totals. A song heard before costs nothing.

const SONG_PREFIX = 'dir:';
const AUDIO_PREFIX = 'aud:';
const AUDIO_INDEX = 'audIndex';
const INDEX_KEY = 'index';
const MAX_SONGS = 500;

const createStore = (storage, log, { readOnly = false } = {}) => {
  let index = null; // direction song keys, most recent first
  let audioIndex = null; // audio snapshot song keys, most recent first

  const safeGet = (key) => {
    try {
      return Promise.resolve(storage.get(key)).catch(() => undefined);
    } catch {
      return Promise.resolve(undefined);
    }
  };
  const safeDelete = (key) => {
    if (readOnly) return Promise.resolve();
    try {
      return Promise.resolve(storage.delete(key)).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  };
  const rawSet = (key, value) => {
    if (readOnly) return Promise.resolve();
    try {
      return Promise.resolve(storage.set(key, value));
    } catch (error) {
      return Promise.reject(error);
    }
  };

  const loadList = async (cache, key) => {
    if (cache) return cache;
    const stored = await safeGet(key);
    return Array.isArray(stored) ? stored : [];
  };
  const loadIndex = async () => {
    index = await loadList(index, INDEX_KEY);
    return index;
  };
  const loadAudioIndex = async () => {
    audioIndex = await loadList(audioIndex, AUDIO_INDEX);
    return audioIndex;
  };

  /* A write past the 1 MB cap fails: drop the oldest third of both audio and direction caches and retry. */
  const safeSet = async (key, value) => {
    if (readOnly) return;
    try {
      await rawSet(key, value);
    } catch (error) {
      log.warn('写入数据文件失败，清理最旧的三分之一后重试', { message: String(error?.message ?? error) });
      const audKeys = await loadAudioIndex();
      if (audKeys.length > 0) {
        const droppedAud = audKeys.splice(Math.floor((audKeys.length * 2) / 3));
        await Promise.all(droppedAud.map((songKey) => safeDelete(`${AUDIO_PREFIX}${songKey}`)));
        await rawSet(AUDIO_INDEX, audKeys).catch(() => {});
      }
      const dirKeys = await loadIndex();
      if (dirKeys.length > 0) {
        const droppedDir = dirKeys.splice(Math.floor((dirKeys.length * 2) / 3));
        await Promise.all(droppedDir.map((songKey) => safeDelete(`${SONG_PREFIX}${songKey}`)));
        await rawSet(INDEX_KEY, dirKeys).catch(() => {});
      }
      await rawSet(key, value);
    }
  };

  const touchList = async (list, indexKey, prefix, songKey) => {
    const at = list.indexOf(songKey);
    if (at !== -1) list.splice(at, 1);
    list.unshift(songKey);
    const evicted = list.splice(MAX_SONGS);
    if (evicted.length > 0) {
      await Promise.all(evicted.map((key) => safeDelete(`${prefix}${key}`)));
    }
    await safeSet(indexKey, list);
  };

  return {
    /** `{ fp, d, at }`: the lyric fingerprint it was made for, the direction, when. */
    getDirection: async (songKey) => (songKey ? (await safeGet(`${SONG_PREFIX}${songKey}`)) ?? null : null),
    putDirection: async (songKey, fingerprint, direction) => {
      if (readOnly) return;
      await safeSet(`${SONG_PREFIX}${songKey}`, { fp: fingerprint, d: direction, at: Date.now() });
      await touchList(await loadIndex(), INDEX_KEY, SONG_PREFIX, songKey);
    },
    forget: async (songKey) => {
      if (readOnly) return;
      await safeDelete(`${SONG_PREFIX}${songKey}`);
      const keys = await loadIndex();
      const at = keys.indexOf(songKey);
      if (at !== -1) {
        keys.splice(at, 1);
        await safeSet(INDEX_KEY, keys);
      }
    },
    /** Tempo and key heard for a song (`{ f: features, s: rhythm snapshot }`), kept for the last MAX_SONGS songs. */
    getAudio: async (songKey) => (songKey ? (await safeGet(`${AUDIO_PREFIX}${songKey}`)) ?? null : null),
    putAudio: async (songKey, record) => {
      if (readOnly) return;
      await safeSet(`${AUDIO_PREFIX}${songKey}`, record);
      await touchList(await loadAudioIndex(), AUDIO_INDEX, AUDIO_PREFIX, songKey);
    },
    count: async () => (await loadIndex()).length,
    get: (key) => safeGet(key),
    set: (key, value) => safeSet(key, value),
  };
};
return { createStore };
})();

// ---- src/motion.mjs
const __motion = (() => {
// Easing and small numeric helpers. Motion in 花笺 is a function of song time:
// these turn "seconds since something began" into eased progress.

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};
/** Progress of `t` through `[start, start + duration]`, 0..1. */
const progress = (t, start, duration) => clamp((t - start) / Math.max(1e-6, duration));

const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const easeInCubic = (t) => t * t * t;
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));
const EXP10_NORM = 1 / (1 - 2 ** -10);
/** Normalized exponential shutter snap: 0 -> 1 monotonically, razor-sharp dead stop at 1, 0% overshoot. */
const easeShutter = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : (1 - 2 ** (-10 * t)) * EXP10_NORM);
const easeOutQuint = (t) => 1 - (1 - t) ** 5;
const easeOutQuart = (t) => 1 - (1 - clamp(t)) ** 4;
const smootherstep = (t) => {
  const c = clamp(t);
  return clamp(c * c * c * (c * (c * 6 - 15) + 10));
};
/** Official Hanabi septic S-curve: zero velocity, acceleration & jerk at both 0 and 1. */
const easeSeptic = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return clamp((p ** 4) * (35 + p * (-84 + p * (70 - 20 * p))));
};
/** Integral of easeSeptic over [0, t] (0 -> 0.5 across 0..1), used for smooth world spin cruise. */
const easeSepticIntegral = (t) => {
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
const easeSwing = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return clamp(0.5 + swingPrimitive(2 * p - 1) / (2 * SWING_NORM));
};
/** Official Hanabi inertia-carry launch curve: accelerates smoothly to constant velocity 2 past p = 1 without braking. */
const launchCurve = (p) => {
  if (p <= 0) return 0;
  if (p >= 1) return 1 + 2 * (p - 1);
  return (p ** 3) * (2 - p);
};
/** High-visibility unbraked cinema inertia launch curve (C1 zero initial velocity, p=0.5 reaches 0.375, constant slope 1.5 past p=1). */
const boldLaunch = (p) => {
  if (p <= 0) return 0;
  if (p >= 1) return 1 + 1.5 * (p - 1);
  return p * p * (1.5 - 0.5 * p);
};
/** C2 zero-initial-acceleration thunderous focal slam curve (0% overshoot, p=0.25 -> 0.453, p=0.50 -> 0.869, p=1 -> 1.000). */
const silkSlam = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return smootherstep(1 - (1 - p) ** 1.85);
};
/** Official Diorama Unity-style critically-damped 1D SmoothDamp with continuous velocity inheritance. */
const smoothDamp = (current, target, velocity, smoothTime, dt) => {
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
const easeOutBack = (t, overshoot = 1.5) => 1 + (overshoot + 1) * (t - 1) ** 3 + overshoot * (t - 1) ** 2;
/** 0 → 1 → 0 over t in 0..1, a soft hump. */
const bump = (t) => (t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t));

const SILK_K = 5.6;
const SILK_NORM = 1 / (1 - (1 + SILK_K) * Math.exp(-SILK_K));
/** Over-damped liquid glide over t in 0..1: soft launch, brisk glide, long silk brake, zero overshoot. */
const silkOut = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return (1 - (1 + SILK_K * p) * Math.exp(-SILK_K * p)) * SILK_NORM;
};

/** C1-continuous cosine bell 0 → 1 → 0 over t in 0..1 (zero slope at start, peak, and end). */
const cosineBell = (t) => (t <= 0 || t >= 1 ? 0 : 0.5 - 0.5 * Math.cos(Math.PI * 2 * t));

/**
 * C1-continuous gossamer mist reveal 0 → 1 over t in 0..1:
 * zero initial velocity (imperceptible emergence from alpha = 0),
 * gentle mist rise (15% → ~0.10, 35% → ~0.35, 65% → ~0.77, 100% → 1.00),
 * and zero terminal velocity (0% overshoot, 0 step jumps).
 */
const softReveal = (t) => {
  const p = clamp(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return Math.sin(p * Math.PI * 0.5) ** 1.45;
};

/** Dual-frequency optical shimmer wave 0 → peak → 0 over u in 0..1 (drives halation/tint only, never XY). */
const shimmerWave = (u) => {
  if (u <= 0 || u >= 1) return 0;
  const primary = Math.sin(Math.PI * u);
  const harmonic = Math.sin(Math.PI * (2 * u - 0.24));
  return primary * (0.64 + 0.36 * harmonic * harmonic);
};

/** Moves `current` toward `target` with time constant `tau` seconds, independent of frame rate. */
const damp = (current, target, tau, dt) => (tau <= 0 ? target : target + (current - target) * Math.exp(-Math.max(0, dt) / tau));

/** Positive modulo, for wrapping particle fields. */
const wrap = (value, size) => ((value % size) + size) % size;
return { clamp, lerp, smoothstep, progress, easeOutCubic, easeInCubic, easeInOutCubic, easeOutExpo, easeShutter, easeOutQuint, easeOutQuart, smootherstep, easeSeptic, easeSepticIntegral, easeSwing, launchCurve, boldLaunch, silkSlam, smoothDamp, easeOutBack, bump, silkOut, cosineBell, softReveal, shimmerWave, damp, wrap };
})();

// ---- src/lyrics.mjs
const __lyrics = (() => {
// Lyric analysis shared by the planner and the stage: which lines are credits or
// pure-music placeholders, which belong to the chorus, duet singer roles, ruby
// annotations, syllable-accurate character timings, and paragraph structure.
//
// Paragraphs follow the rules Folia's own paragraph analysis uses: split where
// the gap between lines is well above the song's usual gap (median × 2.5,
// clamped to 1.25–3.5 s) or where the source's song part changes; a paragraph
// longer than 6 lines or 18 s is split again at its largest gap.

const { clamp } = __motion;

const CREDIT_PATTERN = /^\s*(作词|作曲|编曲|词|曲|制作人|监制|出品|发行|混音|母带|录音|和声|和音|配唱|吉他|贝斯|鼓|键盘|弦乐|钢琴|企划|统筹|文案|封面|视觉|录音棚|混音室|OP|SP|ISRC|Lyrics?|Lyricist|Composer|Compose[rd]?|Arrange[rd]?|Arrangement|Producer|Produced|Mix(?:ed|ing)?|Master(?:ed|ing)?|Vocal)\s*(by)?\s*[:：]/i;
const NOTICE_PATTERN = /(未经|著作权|版权所有|享有本翻译作品|TME|QQ音乐|网易云音乐|酷狗)/;
const PURE_MUSIC_PATTERN = /^(?:[此本](?:首)?(?:歌曲|曲目|作品|乐曲|曲)?[为是]?)?(?:(?:没有|无)(?:填词|歌词)的)?[纯純]音[乐樂](?:敬?[请請][您你]?欣[赏賞])?$|^instrumental$/i;
const GROUP_AGENT_PATTERN = /^(?:all|both|chorus|group|choir|ensemble|duet|v1000|v2000)$/i;
const WIDE = /[ᄀ-ᇿ⺀-鿿가-힯豈-﫿︰-﹏＀-￯]/u;
const SPACE = /\s/u;
const LIFT_PUNCT = /[!?！？…]/g;

const MAX_LINES = 6;
const MAX_SPAN_SEC = 18;

/** Per-song key: `source:id`, or `title|artist` when there is no id (Folium's advice). */
const songKeyOf = (song) => {
  if (!song) return null;
  if (song.id) return `${song.source ?? 'unknown'}:${song.id}`;
  if (song.title) return `t:${song.title}|${song.artist ?? ''}`;
  return null;
};

const normalizeText = (text) => String(text ?? '').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
const isCredit = (text) => CREDIT_PATTERN.test(text) || NOTICE_PATTERN.test(text);
const isPureMusicLine = (text) => PURE_MUSIC_PATTERN.test(normalizeText(text));

/** Share of wide (CJK) characters among the visible ones. */
const wideShare = (text) => {
  const chars = Array.from(String(text)).filter((char) => !SPACE.test(char));
  if (chars.length === 0) return 0;
  return chars.filter((char) => WIDE.test(char)).length / chars.length;
};

/* Words in a line, counting a CJK character as half a word (about how fast they are sung). */
const wordCount = (text) => {
  const latin = String(text).match(/[A-Za-z0-9À-ɏ']+/g)?.length ?? 0;
  const wide = Array.from(String(text)).filter((char) => WIDE.test(char)).length;
  return latin + wide / 2;
};

/* Finds `needle` (non-space code points) inside `chars` from `from`, skipping spaces. */
const findSubsequence = (chars, needle, from) => {
  if (!needle.length) return null;
  outer: for (let start = from; start < chars.length; start += 1) {
    if (chars[start] !== needle[0]) continue;
    const indices = [start];
    let cursor = start + 1;
    for (let k = 1; k < needle.length; k += 1) {
      while (cursor < chars.length && SPACE.test(chars[cursor])) cursor += 1;
      if (cursor >= chars.length || chars[cursor] !== needle[k]) continue outer;
      indices.push(cursor);
      cursor += 1;
    }
    return indices;
  }
  return null;
};

/**
 * When each character lights up: one entry per character of `Array.from(line.fullText)`,
 * `{ start, end, emptyBeat, wordIndex }` in lyric seconds, or null for spaces.
 * Consumes Folia 0.8 `word.syllables` when available and aligns by substring so omitted
 * punctuation in TTML/YRC/QRC never discards word-level karaoke timings.
 */
const charTimings = (line) => {
  const chars = Array.from(String(line?.fullText ?? ''));
  const visibleIndices = [];
  chars.forEach((char, i) => {
    if (!SPACE.test(char)) visibleIndices.push(i);
  });
  const visible = visibleIndices.length;
  if (visible === 0) return chars.map(() => null);

  const lineStart = Number(line?.startTime) || 0;
  const lineEnd = Math.max(lineStart + 0.2, Number(line?.endTime) || lineStart + 1);
  const words = Array.isArray(line?.words) ? line.words : [];

  if (words.length > 0) {
    const out = new Array(chars.length).fill(null);
    let cursor = 0;
    let lastTime = lineStart;
    let matchedCount = 0;

    words.forEach((word, wordIndex) => {
      const atoms = Array.isArray(word?.syllables) && word.syllables.length > 0
        ? word.syllables
        : [word];
      for (const atom of atoms) {
        const atomChars = Array.from(String(atom?.text ?? '')).filter((c) => !SPACE.test(c));
        if (!atomChars.length) continue;
        const aStart = Number.isFinite(atom.startTime) ? atom.startTime : lastTime;
        const aEnd = Math.max(aStart + 0.001, Number.isFinite(atom.endTime) ? atom.endTime : aStart + 0.12);
        const dur = aEnd - aStart;
        const emptyBeat = Number(atom.emptyBeat) > 0 ? Number(atom.emptyBeat) : 0;

        let matched = findSubsequence(chars, atomChars, cursor);
        if (!matched) {
          // Fallback: take the next unmatched visible characters in order.
          const remaining = visibleIndices.filter((idx) => idx >= cursor && out[idx] === null);
          if (remaining.length >= atomChars.length) matched = remaining.slice(0, atomChars.length);
        }
        if (!matched) continue;

        // Fill any skipped punctuation before this word with the boundary timestamp.
        for (let idx = cursor; idx < matched[0]; idx += 1) {
          if (!SPACE.test(chars[idx]) && out[idx] === null) {
            out[idx] = { start: lastTime, end: Math.max(lastTime + 0.02, aStart), emptyBeat: 0, wordIndex };
          }
        }
        matched.forEach((charIdx, k) => {
          out[charIdx] = {
            start: aStart + (dur * k) / atomChars.length,
            end: aStart + (dur * (k + 1)) / atomChars.length,
            emptyBeat: k === atomChars.length - 1 ? emptyBeat : 0,
            wordIndex,
          };
          matchedCount += 1;
        });
        cursor = matched[matched.length - 1] + 1;
        lastTime = aEnd;
      }
    });

    if (matchedCount > 0) {
      const tailIndex = Math.max(0, words.length - 1);
      for (const idx of visibleIndices) {
        if (out[idx] === null) {
          out[idx] = { start: lastTime, end: Math.max(lastTime + 0.04, lineEnd), emptyBeat: 0, wordIndex: tailIndex };
        }
      }
      return out;
    }
  }

  const span = Math.max(0.2, (lineEnd - lineStart) * 0.85);
  let k = 0;
  return chars.map((char) => {
    if (SPACE.test(char)) return null;
    const index = k;
    k += 1;
    return {
      start: lineStart + (span * index) / visible,
      end: lineStart + (span * (index + 1)) / visible,
      emptyBeat: 0,
      wordIndex: 0,
    };
  });
};

/**
 * Extracts Folia 0.8 furigana / ruby annotations (`word.syllables[].ruby`) mapped to
 * character spans `[startChar, endChar)` in `Array.from(line.fullText)`.
 */
const lineRubies = (line) => {
  const chars = Array.from(String(line?.fullText ?? ''));
  const words = Array.isArray(line?.words) ? line.words : [];
  if (!chars.length || !words.length) return [];
  const rubies = [];
  let cursor = 0;
  for (const word of words) {
    const syllables = Array.isArray(word?.syllables) ? word.syllables : [];
    if (!syllables.length) {
      const wc = Array.from(String(word?.text ?? '')).filter((c) => !SPACE.test(c));
      const m = findSubsequence(chars, wc, cursor);
      if (m) cursor = m[m.length - 1] + 1;
      continue;
    }
    for (const syl of syllables) {
      const sc = Array.from(String(syl?.text ?? '')).filter((c) => !SPACE.test(c));
      if (!sc.length) continue;
      const m = findSubsequence(chars, sc, cursor);
      if (!m) continue;
      cursor = m[m.length - 1] + 1;
      if (!Array.isArray(syl.ruby) || !syl.ruby.length) continue;
      const text = syl.ruby.map((r) => String(r?.text ?? '').trim()).join('');
      if (!text) continue;
      const start = Math.min(...syl.ruby.map((r) => (Number.isFinite(r?.startTime) ? r.startTime : syl.startTime)));
      const end = Math.max(...syl.ruby.map((r) => (Number.isFinite(r?.endTime) ? r.endTime : syl.endTime)));
      // Strip trailing okurigana kana not covered by the ruby reading so furigana centers over the kanji stem.
      let spanEnd = m.length;
      const KANA = /^[\u3040-\u30ff]$/u;
      while (spanEnd > 1 && KANA.test(chars[m[spanEnd - 1]]) && !text.endsWith(chars[m[spanEnd - 1]])) {
        spanEnd -= 1;
      }
      rubies.push({
        text,
        startChar: m[0],
        endChar: m[spanEnd - 1] + 1,
        start: Number.isFinite(start) ? start : (Number(line?.startTime) || 0),
        end: Number.isFinite(end) ? Math.max(start + 0.05, end) : (Number(line?.endTime) || 0),
      });
    }
  }
  return rubies;
};

/* Lengths of runs of equal chorus marks, so a lone repeated line does not split a paragraph. */
const runLengths = (flags) => {
  const lengths = new Array(flags.length).fill(1);
  let begin = 0;
  for (let i = 1; i <= flags.length; i += 1) {
    if (i === flags.length || flags[i] !== flags[begin]) {
      for (let k = begin; k < i; k += 1) lengths[k] = i - begin;
      begin = i;
    }
  }
  return lengths;
};

const splitLong = (group, items) => {
  const span = items[group[group.length - 1]].end - items[group[0]].start;
  if (group.length < 2 || (group.length <= MAX_LINES && span <= MAX_SPAN_SEC)) return [group];
  let best = 1;
  let bestScore = -Infinity;
  for (let k = 1; k < group.length; k += 1) {
    const gap = items[group[k]].start - items[group[k - 1]].end;
    const balance = 1 - Math.abs(k - group.length / 2) / group.length;
    const score = gap + balance * 0.4;
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  }
  return [...splitLong(group.slice(0, best), items), ...splitLong(group.slice(best), items)];
};

const kindOf = (paragraph, items, isFirst, isLast) => {
  const lines = paragraph.lines.map((index) => items[index]);
  const chorusShare = lines.filter((item) => item.chorus).length / lines.length;
  const span = paragraph.end - paragraph.start;
  const text = lines.map((item) => item.text).join(' ');
  const words = wordCount(text);
  const singing = lines.reduce((sum, item) => sum + Math.max(0.2, item.end - item.start), 0);
  if (chorusShare >= 0.5) return 'chorus';
  if (span <= 3.5 || words <= 3) return 'breath';
  if (isLast) return 'outro';
  if (isFirst) return 'intro';
  if ((text.match(LIFT_PUNCT)?.length ?? 0) >= 2 || words / singing > 2.5) return 'lift';
  return 'verse';
};

const soloAgentOf = (agentId) => {
  const id = String(agentId ?? '').trim();
  if (!id || GROUP_AGENT_PATTERN.test(id)) return null;
  return id;
};

/**
 * `{ items, paragraphs, sung, duet, hasHarmony, hasSubtitles }`: items are the non-empty
 * lines with their timing and marks; paragraphs index into items. Credits at the top of
 * the lyric form their own `credits` paragraph; pure-music placeholder lines are dropped.
 */
const analyzeLyrics = (lines, { isPureMusicText = null } = {}) => {
  const items = [];
  let hasHarmony = false;
  let hasSubtitles = false;
  (Array.isArray(lines) ? lines : []).forEach((line, index) => {
    const text = String(line?.fullText ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (isPureMusicLine(text) || (typeof isPureMusicText === 'function' && isPureMusicText(text))) return;
    const start = Number(line.startTime) || 0;
    const end = Math.max(start + 0.2, Number(line.endTime) || start + 0.2);
    const renderEnd = Math.max(end, Number(line.renderHints?.renderEndTime) || end);
    const rawClass = line.renderHints?.timingClass;
    const timingClass = rawClass === 'micro' || rawClass === 'short' ? rawClass : 'normal';
    if (Array.isArray(line.backgroundVocals) && line.backgroundVocals.length > 0) hasHarmony = true;
    if (line.translation || line.romanization || (Array.isArray(line.alternateTexts) && line.alternateTexts.length > 0)) hasSubtitles = true;
    items.push({
      index,
      line,
      text,
      start,
      end,
      renderEnd,
      timingClass,
      agent: soloAgentOf(line.agentId),
      singer: 0,
      rubies: lineRubies(line),
      credit: isCredit(text),
      wide: wideShare(text),
      chorus: false,
    });
  });

  // Credits count only before the first sung line; later look-alikes are lyrics.
  let sungYet = false;
  for (const item of items) {
    if (!item.credit) sungYet = true;
    else if (sungYet) item.credit = false;
  }

  // Duet voice roles: enabled only when the song carries at least two distinct solo agentIds.
  const soloOrder = [];
  for (const item of items) {
    if (!item.credit && item.agent && !soloOrder.includes(item.agent)) soloOrder.push(item.agent);
  }
  const duet = soloOrder.length >= 2;
  if (duet) {
    for (const item of items) {
      if (!item.credit && item.agent) item.singer = (soloOrder.indexOf(item.agent) % 2) + 1;
    }
  }

  // Chorus: the source's mark, or a recurring line inside a run of recurring lines.
  const counts = new Map();
  for (const item of items) {
    const key = normalizeText(item.text);
    if (!item.credit && key.length >= 2) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const repeated = items.map((item) => !item.credit && (counts.get(normalizeText(item.text)) ?? 0) >= 2);
  items.forEach((item, i) => {
    item.chorus = Boolean(item.line.isChorus) || (repeated[i] && (repeated[i - 1] || repeated[i + 1]));
  });

  const paragraphs = [];
  const creditIndexes = items.map((_, i) => i).filter((i) => items[i].credit);
  if (creditIndexes.length > 0) paragraphs.push({ lines: creditIndexes, kind: 'credits' });

  const sung = items.map((_, i) => i).filter((i) => !items[i].credit);
  if (sung.length > 0) {
    const gaps = [];
    for (let k = 0; k < sung.length - 1; k += 1) gaps.push(Math.max(0, items[sung[k + 1]].start - items[sung[k]].end));
    const sorted = [...gaps].sort((a, b) => a - b);
    const median = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 1;
    const threshold = clamp(median * 2.5, 1.25, 3.5);
    const runs = runLengths(sung.map((i) => items[i].chorus));

    const groups = [];
    let group = [sung[0]];
    for (let k = 1; k < sung.length; k += 1) {
      const a = items[sung[k - 1]];
      const b = items[sung[k]];
      const partChange = Boolean(a.line.songPart && b.line.songPart && a.line.songPart !== b.line.songPart);
      const blockChange = Number.isFinite(a.line.blockIndex) && Number.isFinite(b.line.blockIndex) && a.line.blockIndex !== b.line.blockIndex;
      const chorusChange = a.chorus !== b.chorus && runs[k] >= 2 && runs[k - 1] >= 2;
      if (gaps[k - 1] > threshold || partChange || blockChange || chorusChange) {
        groups.push(group);
        group = [];
      }
      group.push(sung[k]);
    }
    groups.push(group);
    for (const g of groups) for (const part of splitLong(g, items)) paragraphs.push({ lines: part, kind: null });
  }

  const sungParagraphs = paragraphs.filter((p) => p.kind !== 'credits');
  let ordinal = 0;
  paragraphs.forEach((paragraph, index) => {
    const lineItems = paragraph.lines.map((i) => items[i]);
    paragraph.index = index;
    paragraph.start = Math.min(...lineItems.map((item) => item.start));
    paragraph.end = Math.max(...lineItems.map((item) => item.renderEnd));
    paragraph.text = lineItems.map((item) => item.text).join('\n');
    paragraph.wide = lineItems.reduce((sum, item) => sum + item.wide, 0) / lineItems.length;
    paragraph.chorus = lineItems.filter((item) => item.chorus).length * 2 >= lineItems.length;
    if (paragraph.kind !== 'credits') {
      paragraph.ordinal = ordinal;
      ordinal += 1;
      const position = sungParagraphs.indexOf(paragraph);
      paragraph.kind = kindOf(paragraph, items, position === 0, position === sungParagraphs.length - 1 && sungParagraphs.length > 2);
    } else {
      paragraph.ordinal = -1;
    }
  });

  // Same text as an earlier paragraph (a chorus coming back): remember which.
  const firstByText = new Map();
  for (const paragraph of paragraphs) {
    const key = normalizeText(paragraph.text);
    if (firstByText.has(key)) paragraph.repeatOf = firstByText.get(key);
    else firstByText.set(key, paragraph.index);
  }

  return { items, paragraphs, sung: items.filter((item) => !item.credit), duet, hasHarmony, hasSubtitles };
};

/** A fingerprint of the sung text: cached directions are only reused for the same lyric. */
const lyricFingerprint = (analysis) => {
  let h = 2166136261 >>> 0;
  for (const item of analysis.sung) {
    for (const char of normalizeText(item.text)) {
      h ^= char.codePointAt(0);
      h = Math.imul(h, 16777619) >>> 0;
    }
  }
  return `${analysis.paragraphs.length}:${h.toString(36)}`;
};
return { WIDE, songKeyOf, normalizeText, isCredit, isPureMusicLine, wideShare, charTimings, lineRubies, analyzeLyrics, lyricFingerprint };
})();

// ---- src/mood.mjs
const __mood = (() => {
// The local reading of a song, used until (or instead of) the AI director:
// multi-lingual 5-scene archetype lexicons (ZH / EN / JA kanji + hiragana),
// structural prosody & cadence extraction, and harmonic-disambiguated audio
// tempo/loudness fusion (zero false double-time halving on upbeat or dark fast songs).

const { clamp } = __motion;
const { WIDE } = __lyrics;

const SCENE_LEXICONS = {
  nebbia: [
    // 中文：仅保留真正凄冷悲伤、失恋泪别、孤寂寒夜与明确雨雪词根（剥离晚安/想念/街灯/车窗等温馨中性慢歌词防误伤）
    '雨夜', '下雨', '淋雨', '细雨', '雨停', '雨声', '冷雨', '阴雨', '雨巷', '窗外的雨', '眼泪', '泪水', '流泪', '落泪', '哭泣',
    '孤单', '孤独', '寂寞', '分手', '诀别', '遗憾', '心碎', '心痛', '错过',
    '失去', '后悔', '难过', '悲伤', '冷风', '寒冬', '大雪', '飘雪', '雪夜',
    '打伞', '失眠', '回不去', '空荡', '冷清', '凋零', '叹息',
    '梦醒', '放手', '不再', '离别', '背影', '凄凉', '苦涩', '哽咽', '泪流', '空城',
    // 英文
    'rain', 'rainy', 'raining', 'raindrop', 'tears', 'cry', 'crying', 'lonely', 'loneliness', 'alone', 'goodbye', 'heartbreak', 'broken',
    'cold', 'winter', 'snow', 'sorrow', 'regret',
    'empty', 'ache', 'pain', 'sigh', 'sadness', 'grief', 'farewell', 'hurt',
    // 日文（汉字 + 平假名）
    '涙', 'なみだ', '泣い', '泣く', '雨の', '雨に', '雨が', '雨音', 'あめ', '雪', 'ゆき', '寂し', 'さみしい', 'さびしい',
    'さよなら', '別れ', 'わかれ', '切な', 'せつない', '悲し', 'かなしい', '孤独', '失っ', '戻れな',
    '寒い', 'さむい', '傘', 'ひとり', '痛み', 'いたい', 'つらい', '忘れられ',
  ],
  hanabi: [
    // 中文：烟花、盛夏、派对欢欣、奔跑闪耀
    '烟花', '花火', '烟火', '盛夏', '夏日', '夏天', '阳光', '开心', '快乐', '微笑', '笑颜', '笑声',
    '欢呼', '派对', '狂欢', '起舞', '跳舞', '奔跑', '自由', '青春', '甜蜜', '幸福', '闪耀', '灿烂',
    '发光', '心跳', '一起', '汽水', '海边', '沙滩', '庆祝', '干杯', '夏日祭', '耀眼', '雀跃', '告白',
    '气球', '恋爱', '嫁给', '晴朗', '热恋',
    // 英文
    'firework', 'summer', 'sunshine', 'happy', 'smile', 'party', 'dance', 'dancing', 'celebrate',
    'tonight', 'shine', 'shining', 'bright', 'sparkle', 'festival', 'sweet', 'jump', 'alive', 'young',
    'fun', 'joy', 'yeah', 'groove', 'electric', 'together', 'holiday', 'kiss', 'laugh', 'disco',
    // 日文（汉字 + 平假名/片假名）
    '花火', 'はなび', '夏', 'なつ', '笑顔', 'えがお', '太陽', 'たいよう', '輝い', '輝く', '踊ろ',
    '走ろ', '青春', 'ハッピー', '祭り', 'まつり', 'キラ', '最高', 'ドキドキ', '楽しい', 'たのしい', '弾け',
  ],
  lumiere: [
    // 中文：空灵、光束、梦境、温馨治愈、浪漫陪伴、睡前柔情与诗意花月
    '光芒', '微光', '星光', '月光', '月色', '银河', '梦境', '做梦', '温柔', '温暖', '暖阳', '轻声', '晚风', '微风',
    '萤火', '花瓣', '樱花', '花开', '呼吸', '静静', '云端', '云朵', '纯白', '透明', '羽翼', '翅膀',
    '治愈', '守护', '依偎', '拥抱', '怀里', '陪伴', '陪你', '身边', '喜欢', '爱你', '亲爱的', '宝贝',
    '晚安', '好梦', '入睡', '安心', '心安', '牵手', '散步', '咖啡', '热茶', '毛衣', '烛光', '暖光', '余生',
    '清晨', '黎明', '晨光', '极光', '星空', '潮汐', '时光', '慢一点', '柔软', '湖畔',
    '红豆', '遇见', '月亮', '晴天', '摇篮', '纸灯', '欢迎光临',
    // 英文
    'light', 'glow', 'beam', 'dream', 'gentle', 'soft', 'softly', 'whisper', 'breeze', 'moonlight', 'starlight',
    'angel', 'wings', 'float', 'bloom', 'petal', 'ethereal', 'halo', 'grace', 'warm', 'warmth', 'lullaby',
    'dawn', 'peace', 'peaceful', 'lantern', 'promise', 'river', 'tender', 'serene', 'cozy', 'darling', 'sweetheart',
    'hold you', 'in my arms', 'by your side', 'stay with me', 'love you', 'goodnight', 'coffee', 'candle', 'healing', 'comfort',
    // 日文（汉字 + 平假名）
    '光', 'ひかり', '月明かり', '星屑', 'ほし', '夢', 'ゆめ', '優し', 'やさしい', '優しい', 'そっと', '風', 'かぜ',
    '桜', 'さくら', '花びら', '祈り', 'いのり', '静か', 'しずか', '透明', '羽', '雲', '朝焼け', '夜明け',
    '寄り添', '蛍', 'こころ', 'あい', 'すき', 'ぬくもり', '温もり', 'あたたかい', '暖かい', '抱きしめ',
    'そばに', '大好き', '愛して', 'おやすみ', 'ほほえみ', '癒し', '木漏れ日', 'ひだまり', '安心',
  ],
  metaphor: [
    // 中文：冷峻反抗、暗夜燃烧、哲学秩序、都市异化、硬核说唱
    '燃烧', '毁灭', '反抗', '枷锁', '挣脱', '面具', '荒原', '深渊', '迷宫', '秩序', '法则', '真理',
    '虚无', '黑洞', '引力', '废墟', '钢铁', '子弹', '战火', '怒吼', '嘶吼', '谎言', '审判', '野兽',
    '棋局', '规则', '游戏', '王座', '冷血', '地下', '押韵', '破碎', '疯狂', '觉醒', '风暴', '撕裂',
    '暗夜', '霓虹', '陷阱', '欲望', '猎物',
    // 英文
    'burn', 'fire', 'rebel', 'chains', 'darkness', 'abyss', 'chaos', 'truth', 'system', 'machine',
    'steel', 'monster', 'fight', 'scream', 'rage', 'venom', 'blade', 'crown', 'empire', 'cipher',
    'hustle', 'underground', 'glitch', 'void', 'revolt', 'stack', 'savage', 'blood', 'shadow', 'trap',
    // 日文（汉字 + 平假名）
    '燃やせ', '壊せ', '鎖', '闇', 'やみ', '真実', '叫べ', 'さけべ', '戦い', 'たたかい', '嘘', 'うそ',
    '絶望', 'ぜつぼう', '革命', '支配', '刃', '衝動', '矛盾', '迷宮', '灰', '炎', '覚醒', '反逆', '夜に駆ける',
  ],
  diorama: [
    // 中文：宏大山海、史诗苍穹、远行命运、时代地平线
    '山海', '星海', '苍穹', '天际', '地平线', '飞翔', '翱翔', '远方', '征途', '史诗', '命运', '时代',
    '跨越', '奔赴', '风浪', '大海', '辽阔', '无垠', '城市', '穿越', '光年', '永恒', '英雄', '荣耀',
    '归途', '万丈', '辽远', '奇迹', '世界尽头', '长夜尽头', '启程', '星辰', '海阔天空', '倔强', '逆风',
    // 英文
    'epic', 'destiny', 'forever', 'fly high', 'soar', 'horizon', 'ocean', 'mountain', 'skyline',
    'universe', 'galaxy', 'eternal', 'journey', 'kingdom', 'glory', 'rise up', 'unstoppable', 'beyond',
    'legend', 'anthem', 'boundless', 'wake me up', 'higher', 'victory', 'world',
    // 日文（汉字 + 平假名）
    '空へ', 'そら', '彼方', 'かなた', '運命', 'うんめい', '永遠', 'えいえん', '旅立ち', '海原',
    '翼を広げ', '時代', '奇跡', 'きせき', '銀河', '未来へ', '越えて', '壮大', '地平線',
  ],
};

const EXTRA_SAD = [
  '泪', '哭', '伤心', '悲凉', '哀伤', '委屈', '无助', '荒凉', '凄美', '诀别', '挽留', '叹气',
  '忘不掉', '爱而不得', '泪目', 'sad', 'lost', 'gone', 'sorry', 'tragic', 'melancholy', 'blue',
  '泣', '哀し', 'わすれ',
];
const EXTRA_BRIGHT = [
  '笑脸', '喜悦', '欢快', '明朗', '晴空', '美好', '浪漫', '心动', '飞扬', '狂喜', '畅快',
  '温暖', '拥抱', '喜欢', '爱你', '甜蜜', '心安', '安心', '好梦', '晚安', '宠溺',
  'free', 'fly', 'love story', 'wonderful', 'magic', 'golden', 'cheer', 'cozy', 'darling', 'sweetheart', 'love you',
  '明日', 'あした', 'ぬくもり', '大好き', 'おやすみ',
];
const CALM_WORDS = [
  '轻声', '慢慢', '安静', '静静', '温柔', '晚风', '微风', '呼吸', '入睡', '摇篮', '低语', '柔和', '晚安', '依偎',
  '静か', 'しずか', '優し', 'やさしい', 'そっと', 'おやすみ', 'soft', 'slow', 'quiet', 'gentle', 'breeze', 'calm', 'sleep', 'hush', 'cozy',
];
const INTENSE_WORDS = [
  '燃烧', '冲破', '炸裂', '狂飙', '怒吼', '嘶吼', '战斗', '沸腾', '引爆', '咆哮', '狂欢', '奔跑',
  '叫ぶ', '燃え', 'burn', 'loud', 'wild', 'shout', 'fight', 'rock', 'rhythm', 'boom', 'fire', 'explod', 'unstoppable',
];
const WARM_WORDS = [
  '阳光', '夏夜', '盛夏', '温暖', '暖阳', '金色', '黄昏', '夕阳', '灯火', '街灯', '晚霞', '篝火',
  '温柔', '拥抱', '怀里', '依偎', '陪伴', '喜欢', '爱你', '亲爱的', '晚安', '好梦', '咖啡', '热茶', '毛衣', '烛光', '安心',
  '太陽', 'たいよう', '夏', '温も', 'ぬくもり', 'あたたかい', '暖かい', '抱きしめ', 'おやすみ', '朝焼け', 'ひだまり',
  'sun', 'summer', 'warm', 'warmth', 'gold', 'glow', 'amber', 'lantern', 'cozy', 'tender', 'darling', 'coffee', 'candle', 'goodnight',
];
const COLD_WORDS = [
  '冰冷', '寒冷', '冷风', '冷清', '飘雪', '大雪', '寒冬', '冬天', '深蓝', '雨夜', '下雨', '冷雨', '阴雨', '冰霜',
  '冷た', '寒い', '雪', '冬', 'cold', 'snow', 'winter', 'rain', 'rainy', 'ice', 'frost', 'abyss',
];

/** Imagery → the ambient element that draws it (strictly compound rain terms, zero ambiguous single-char '雨' false triggers). */
const IMAGERY = {
  rain: [
    '下雨', '雨夜', '雨停', '细雨', '淋雨', '雨声', '雨滴', '大雨', '暴雨', '阴雨', '雨天', '冷雨', '雨丝', '雨巷',
    '窗外的雨', '雨中', '雨落', '烟雨', '骤雨', '夜雨', '落雨', '泪如雨',
    'あめ', '雨の', '雨に', '雨が', '雨音', '小雨', '泣き雨', '涙雨',
    'rain', 'rainy', 'raining', 'raindrop', 'raindrops', 'downpour', 'drizzle',
  ],
  snow: ['飘雪', '大雪', '雪花', '雪夜', '寒冬', '冬天', '雪', 'ゆき', '冬', 'snow', 'winter', 'frost'],
  petals: ['樱花', '花瓣', '落花', '花开', '春天', '桜', 'さくら', '花びら', 'flower', 'bloom', 'petal', 'blossom'],
  stars: ['星光', '星空', '星辰', '银河', '宇宙', '月光', '月色', '夜空', '星屑', 'ほし', '月明かり', 'star', 'galaxy', 'moon', 'universe'],
  fireflies: ['萤火', '夏夜', '灯火', '纸灯', '蛍', 'firefly', 'fireflies', 'lantern'],
  embers: ['火焰', '燃烧', '灰烬', '余烬', '落叶', '晚秋', '炎', '灰', 'ember', 'ash', 'autumn', 'flame'],
};

const LATIN = /^[a-z' ]+$/;
const patternCache = new Map();
const patternOf = (word) => {
  if (!patternCache.has(word)) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    patternCache.set(word, LATIN.test(word) ? new RegExp(`\\b${escaped}`, 'g') : new RegExp(escaped, 'g'));
  }
  return patternCache.get(word);
};
const count = (text, words) => (text ? words.reduce((sum, word) => sum + (text.match(patternOf(word))?.length ?? 0), 0) : 0);

const countLatinWordSyllables = (word) => {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return 0;
  if (clean.length <= 3) return 1;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = trimmed.match(/[aeiouy]{1,2}/g)?.length ?? 1;
  return clamp(groups, 1, 6);
};

/**
 * Estimates sung syllables in a lyric line: CJK ideographs/kana count 1.0 each;
 * Latin words use syllable-aware counting (~1.55 average, multi-syllable words 2–4)
 * so English upbeat pop ("celebrate together electric") is never misread as sparse ballad text.
 */
const countSungSyllables = (text) => {
  const str = String(text ?? '');
  const latinWords = str.match(/[A-Za-zÀ-ɏ']+/g) ?? [];
  let latinUnits = 0;
  if (latinWords.length > 0) {
    let rawSyl = 0;
    for (const w of latinWords) rawSyl += countLatinWordSyllables(w);
    latinUnits = Math.max(latinWords.length * 1.55, rawSyl * 1.06);
  }
  const rest = str.replace(/[A-Za-zÀ-ɏ'\s\p{P}\p{S}]+/gu, '');
  let cjkUnits = 0;
  for (const ch of rest) {
    cjkUnits += /[\u3040-\u30ff]/u.test(ch) ? 0.66 : 1;
  }
  return cjkUnits + latinUnits;
};

/**
 * Zero-latency prosodic & structural cadence extraction from `analyzeLyrics` output.
 */
const analyzeLyricCadence = (analysis) => {
  const sung = analysis?.sung ?? [];
  const paragraphs = (analysis?.paragraphs ?? []).filter((p) => p.kind !== 'credits');
  if (!sung.length) {
    return {
      avgDensity: 0,
      medianDensity: 0,
      peakParaDensity: 0,
      paraDensities: {},
      rapParaShare: 0,
      hasRapBurst: false,
      lineLenMean: 0,
      lineLenCV: 0,
      exclaimRate: 0,
      lingerRate: 0,
      punctTension: 0,
      verseChorusLyricDelta: 0,
      cjkPureShort: false,
      sungParaCount: 0,
      hasChorus: false,
      hasVerse: false,
    };
  }

  let totalSyllables = 0;
  let totalSec = 0;
  let exclaims = 0;
  let lingers = 0;
  let wideSum = 0;
  const lineLens = [];

  for (const item of sung) {
    const dur = Math.max(0.25, (item.end > item.start + 0.25 ? item.end : item.renderEnd) - item.start);
    const syl = countSungSyllables(item.text);
    totalSyllables += syl;
    totalSec += dur;
    exclaims += item.text.match(/[!！]/g)?.length ?? 0;
    lingers += (item.text.match(/[?？…]/g)?.length ?? 0) + (item.text.match(/\.{3,}/g)?.length ?? 0);
    wideSum += item.wide ?? 0;
    const visLen = Array.from(item.text.replace(/[\s\p{P}\p{S}]+/gu, '')).length;
    if (visLen > 0) lineLens.push(visLen);
  }

  const avgDensity = totalSec > 0 ? totalSyllables / totalSec : 3;
  const paraDensities = {};
  const densityList = [];
  const verseScores = [];
  const chorusScores = [];

  for (const p of paragraphs) {
    let pSyl = 0;
    let pSec = 0;
    let pExclaim = 0;
    const pTextParts = [];
    for (const idx of p.lines) {
      const it = analysis.items[idx];
      if (!it) continue;
      const dur = Math.max(0.45, (it.end > it.start + 0.25 ? it.end : it.renderEnd) - it.start);
      pSyl += countSungSyllables(it.text);
      pSec += dur;
      pExclaim += it.text.match(/[!！]/g)?.length ?? 0;
      pTextParts.push(it.text.toLowerCase());
    }
    const d = pSyl / Math.max(0.5, pSec);
    paraDensities[p.index] = d;
    densityList.push(d);

    const joined = pTextParts.join(' ');
    const highHits = count(joined, INTENSE_WORDS) + 0.6 * count(joined, SCENE_LEXICONS.hanabi) + 0.6 * count(joined, SCENE_LEXICONS.metaphor);
    const pIntensity = clamp((d - 1.8) / 4.8) * 0.52 + clamp(pExclaim / Math.max(1, p.lines.length)) * 0.24 + Math.tanh(highHits / 2.5) * 0.24;
    if (p.kind === 'chorus' || p.kind === 'lift') chorusScores.push(pIntensity);
    else if (p.kind === 'verse' || p.kind === 'intro') verseScores.push(pIntensity);
  }

  const sortedD = [...densityList].sort((a, b) => a - b);
  const medianDensity = sortedD.length ? sortedD[Math.floor(sortedD.length / 2)] : avgDensity;
  const peakParaDensity = sortedD.length ? sortedD[sortedD.length - 1] : avgDensity;
  const rapCount = densityList.filter((d) => d >= 5.2).length;
  const rapParaShare = paragraphs.length ? rapCount / paragraphs.length : 0;
  const hasRapBurst = peakParaDensity >= 5.2 && peakParaDensity - medianDensity >= 1.6;

  const lineLenMean = lineLens.length ? lineLens.reduce((a, b) => a + b, 0) / lineLens.length : 0;
  const lineLenVar = lineLens.length
    ? lineLens.reduce((s, v) => s + (v - lineLenMean) ** 2, 0) / lineLens.length
    : 0;
  const lineLenCV = lineLenMean > 0 ? Math.sqrt(lineLenVar) / lineLenMean : 0;

  const exclaimRate = exclaims / Math.max(1, sung.length);
  const lingerRate = lingers / Math.max(1, sung.length);
  const punctTension = clamp(exclaimRate * 0.85 - lingerRate * 0.35, -0.5, 1);

  const avgVerseScore = verseScores.length ? verseScores.reduce((a, b) => a + b, 0) / verseScores.length : 0.25;
  const maxChorusScore = chorusScores.length ? Math.max(...chorusScores) : avgVerseScore;
  const verseChorusLyricDelta = clamp(maxChorusScore - avgVerseScore, 0, 1);

  const avgWide = wideSum / Math.max(1, sung.length);
  const cjkPureShort = avgWide >= 0.85 && lineLenMean > 0 && lineLenMean <= 11;

  return {
    avgDensity,
    medianDensity,
    peakParaDensity,
    paraDensities,
    rapParaShare,
    hasRapBurst,
    lineLenMean,
    lineLenCV,
    exclaimRate,
    lingerRate,
    punctTension,
    verseChorusLyricDelta,
    cjkPureShort,
    sungParaCount: paragraphs.length,
    hasChorus: chorusScores.length > 0,
    hasVerse: verseScores.length > 0,
  };
};

/**
 * Computes weighted 5-scene lexicon hits & smooth `tanh(hits / 3.5)` saturation scores.
 * Weights: Title ×3.0, Folia Theme ×2.5, Extra summary ×2.5, Chorus/Lift ×1.6, Verse ×1.0.
 */
const scoreSceneLexicons = ({ analysis = null, song = null, theme = null, extraText = '' } = {}) => {
  const titleText = String(song?.title ?? '').toLowerCase();
  const themeText = `${theme?.name ?? ''} ${theme?.description ?? ''}`.toLowerCase().trim();
  const summaryText = String(extraText ?? '').toLowerCase().trim();

  const chorusLines = [];
  const verseLines = [];
  if (analysis?.paragraphs?.length) {
    for (const p of analysis.paragraphs) {
      if (p.kind === 'credits') continue;
      const block = p.lines.map((idx) => analysis.items[idx]?.text ?? '').join('\n').toLowerCase();
      if (p.kind === 'chorus' || p.kind === 'lift') chorusLines.push(block);
      else verseLines.push(block);
    }
  } else if (analysis?.sung?.length) {
    verseLines.push(analysis.sung.map((it) => it.text).join('\n').toLowerCase());
  }
  const chorusText = chorusLines.join('\n');
  const verseText = verseLines.join('\n');

  const hits = {};
  const scores = {};
  let topScene = 'lumiere';
  let topVal = -1;
  let totalHits = 0;

  for (const [scene, words] of Object.entries(SCENE_LEXICONS)) {
    const h = 3.0 * count(titleText, words)
      + 2.5 * count(themeText, words)
      + 2.5 * count(summaryText, words)
      + 1.6 * count(chorusText, words)
      + 1.0 * count(verseText, words);
    hits[scene] = h;
    scores[scene] = Math.tanh(h / 3.5);
    totalHits += h;
    if (h > topVal) {
      topVal = h;
      topScene = scene;
    }
  }
  return { hits, scores, topScene: topVal > 0 ? topScene : null, totalHits };
};

/**
 * Harmonic-aware BPM disambiguation: uses `rhythm.mjs` `alternatives`, vocal syllable density,
 * loudness and `beatPunch` so true 125–155 BPM upbeat pop & dark rock/rap are NEVER blindly halved,
 * while genuine quiet slow ballads locked at double-time (~136–148 BPM) still fold cleanly to half.
 */
const resolveAudioBpm = ({
  bpm,
  confidence = 0,
  alternatives = [],
  loudness = null,
  beatPunch = 0,
  density = 3,
  valence = 0.5,
  intenseScore = 0,
} = {}) => {
  if (!Number.isFinite(bpm) || bpm <= 0 || confidence < 0.4) return null;
  const alts = Array.isArray(alternatives) ? alternatives : [];
  const topStrength = alts[0]?.[1] ?? confidence;
  const hasHalfPeak = alts.some(([altBpm, str]) => Math.abs(altBpm - bpm * 0.5) / (bpm * 0.5) < 0.06 && str >= topStrength * 0.58);
  const hasDoublePeak = alts.some(([altBpm, str]) => Math.abs(altBpm - bpm * 2) / (bpm * 2) < 0.06 && str >= topStrength * 0.52);

  if (bpm >= 126) {
    const quietAudio = (loudness === null || loudness === undefined || loudness < 0.52) && (beatPunch ?? 0) < 0.5;
    const veryQuietAudio = loudness !== null && loudness !== undefined && loudness < 0.42 && (beatPunch ?? 0) < 0.35;
    const sparseVocal = density < 2.55
      || (density < 2.85 && hasHalfPeak)
      || (density < 2.75 && valence < 0.42 && intenseScore < 0.35)
      || (veryQuietAudio && hasHalfPeak && density < 3.25 && valence < 0.42 && intenseScore < 0.35);
    if (quietAudio && sparseVocal) return bpm / 2;
  } else if (bpm <= 68) {
    if (density >= 4.0 || (density >= 3.3 && hasDoublePeak) || ((beatPunch ?? 0) >= 0.52 && density >= 3.4)) {
      return bpm * 2;
    }
  }
  return bpm;
};

/**
 * `{ valence, energy, warmth, weather, motif, imagery, cadence, lexicons, bpmEff }`
 */
const localMood = ({ analysis, song, theme, audio = null }) => {
  const cadence = analyzeLyricCadence(analysis);
  const lexicons = scoreSceneLexicons({ analysis, song, theme });

  const lyric = analysis.sung.map((item) => item.text).join('\n').toLowerCase();
  const themeText = `${theme?.name ?? ''} ${theme?.description ?? ''}`.toLowerCase();
  const title = String(song?.title ?? '').toLowerCase();
  const weightedCount = (words) => 3.0 * count(title, words) + 2.5 * count(themeText, words) + count(lyric, words);

  const sadSignal = lexicons.hits.nebbia * 1.05 + lexicons.hits.metaphor * 0.52 + weightedCount(EXTRA_SAD) + cadence.lingerRate * 1.8;
  const brightSignal = lexicons.hits.hanabi * 1.15 + lexicons.hits.lumiere * 0.42 + lexicons.hits.diorama * 0.45 + weightedCount(EXTRA_BRIGHT) + cadence.exclaimRate * 1.4;
  // Reduced prior denominator (+1.65 vs old +3.0) avoids squashing expressive lyrics into 0.50 mediocrity.
  let valence = clamp(0.5 + 0.48 * ((brightSignal - sadSignal) / (brightSignal + sadSignal + 1.65)), 0.05, 0.95);

  const calmHits = weightedCount(CALM_WORDS) + lexicons.hits.nebbia * 0.35 + lexicons.hits.lumiere * 0.3;
  const intenseHits = weightedCount(INTENSE_WORDS) + lexicons.hits.metaphor * 0.72 + lexicons.hits.hanabi * 0.58 + lexicons.hits.diorama * 0.42;
  const intenseScore = Math.tanh(intenseHits / 3.2);

  const density = cadence.avgDensity || 3;
  let energy = 0.2 + clamp((density - 1.75) / 4.6) * 0.5 + clamp(cadence.exclaimRate) * 0.14;
  if (cadence.rapParaShare >= 0.35 || cadence.hasRapBurst) energy += 0.14;
  energy += 0.14 * Math.tanh((intenseHits - calmHits) / 2.8);
  energy += Math.max(-0.08, (valence - 0.5) * 0.2);
  energy += cadence.verseChorusLyricDelta * 0.08;

  const intensity = theme?.animationIntensity;
  if (intensity === 'chaotic') energy += 0.1;
  if (intensity === 'calm') energy -= 0.09;
  // Wider dynamic range ([0.16..0.95]) instead of lifting all quiet ballads to >= 0.38.
  energy = clamp(0.16 + 0.86 * clamp(energy, 0.02, 0.96), 0.08, 0.95);

  const bpmEff = resolveAudioBpm({
    bpm: audio?.bpm,
    confidence: audio?.confidence ?? 0,
    alternatives: audio?.alternatives,
    loudness: audio?.loudness,
    beatPunch: audio?.beatPunch ?? 0,
    density,
    valence,
    intenseScore,
  });

  if (bpmEff) {
    const tempo = clamp((bpmEff - 64) / 86);
    const loud = audio.loudness === null || audio.loudness === undefined ? 0.5 : clamp((audio.loudness - 0.22) / 0.5);
    const punch = clamp(audio?.beatPunch ?? 0.35);
    const spreadBoost = clamp((audio?.loudnessSpread ?? 0) * 0.35, 0, 0.1);
    const audioEnergy = clamp(0.12 + 0.46 * tempo + 0.34 * loud + 0.12 * punch + spreadBoost);
    energy = clamp(0.42 * energy + 0.58 * audioEnergy, 0.08, 0.95);
    if (tempo >= 0.56 && (loud >= 0.54 || punch >= 0.5)) energy = Math.max(energy, valence >= 0.5 ? 0.72 : 0.68);
    if (valence < 0.4 && density < 2.65 && tempo < 0.28 && loud < 0.45) energy = Math.min(energy, 0.46);
  }

  let shade = 0;
  if (audio?.mode && audio.modeConfidence >= 0.3) shade = (audio.mode === 'major' ? 0.08 : -0.08) * audio.modeConfidence;
  if (Number.isFinite(audio?.trebleRatio) && Number.isFinite(audio?.bassRatio)) {
    shade += clamp((audio.trebleRatio - audio.bassRatio * 0.75) * 0.08, -0.04, 0.04);
  }
  valence = clamp(valence + shade, 0.05, 0.95);

  const warmHits = weightedCount(WARM_WORDS) + lexicons.hits.hanabi * 0.45 + lexicons.hits.lumiere * 0.25;
  const coldHits = weightedCount(COLD_WORDS) + lexicons.hits.nebbia * 0.45 + lexicons.hits.metaphor * 0.35;
  const warmth = clamp(0.5 + 0.32 * Math.tanh((warmHits - coldHits) / 2.8) + (valence - 0.5) * 0.34, 0.05, 0.95);

  const imagery = Object.entries(IMAGERY)
    .map(([w, words]) => [w, weightedCount(words)])
    .sort((a, b) => b[1] - a[1]);
  const [topWeather, topCount] = imagery[0];
  const rainAudit = analyzeRainAndComfort({ analysis, song });
  let weather;
  if (topCount >= 1.8 && (topWeather !== 'rain' || (rainAudit.hasExplicitRain && !(valence >= 0.5 && warmth >= 0.56 && topCount < 3.5)))) {
    weather = topWeather;
  } else if (rainAudit.hasExplicitRain && valence < 0.44) {
    weather = 'rain';
  } else if (valence < 0.26 && warmth < 0.34 && coldHits > warmHits + 2 && lexicons.hits.nebbia >= 2.2) {
    weather = 'rain';
  } else if (valence < 0.42) {
    weather = warmth >= 0.52 ? 'fireflies' : (weightedCount(IMAGERY.stars) > 0 ? 'stars' : 'dust');
  } else if (valence > 0.62 && energy > 0.58) {
    weather = 'dust';
  } else {
    weather = warmth > 0.54 ? 'fireflies' : 'dust';
  }

  const motif = lexicons.hits.metaphor >= 2.2 && (energy >= 0.6 || cadence.rapParaShare >= 0.3)
    ? 'editorial'
    : weather === 'stars' || weather === 'rain' || weather === 'snow'
      ? 'celestial'
      : weather === 'petals' || weather === 'fireflies'
        ? 'botanical'
        : weather === 'embers' || energy >= 0.62
          ? 'geometric'
          : null;

  return {
    valence,
    energy,
    warmth,
    weather,
    motif,
    imagery: imagery.filter(([, n]) => n > 0).map(([name]) => name),
    cadence,
    lexicons,
    bpmEff,
  };
};

const CLEARING_SKY_RE = /雨过天晴|雨后(?:彩虹|阳光|天晴|晴空|初晴)|风雨无阻/gu;
const EXPLICIT_RAIN_RE = /下雨|雨夜|雨停|细雨|淋[着了]?雨|雨声|雨滴|大雨|暴雨|阴雨|雨天|冷雨|雨丝|雨巷|窗外的雨|雨中|雨落|雨下|烟雨|骤雨|夜雨|梅雨|落雨|泪如雨|雨幕|雨水|雨点|あめ|雨の|雨に|雨が|雨音|小雨|土砂降り|泣き雨|涙雨|\b(?:rain|rains|raining|rainy|raindrop|raindrops|downpour|drizzle)\b/iu;
const GRIEF_SIGNAL_RE = /眼泪|泪水|流泪|落泪|泪流|哭泣|痛哭|心碎|心痛|悲伤|伤感|伤心|凄凉|绝望|失恋|分手|诀别|离别|遗憾|孤独|孤单|寂寞|空城|不会回来的人|なみだ|涙|泣い|かなしい|悲しい|さみしい|寂しい|さよなら|別れ|痛み|孤独|\b(?:tears|crying|heartbreak|broken|sorrow|grief|lonely|loneliness|farewell|regret)\b/iu;
const WARM_COMFORT_RE = /温柔|温暖|暖阳|拥抱|怀里|依偎|陪伴|陪你|身边|喜欢|爱你|爱比昨天多|体温|亲爱的|宝贝|晚安|好梦|入睡|透明心事|心安|安心|微笑|笑容|甜蜜|浪漫|牵手|散步|咖啡|热茶|毛衣|烛光|暖光|余生|守护|治愈|柔软|只要你开心|欢迎光临|草垛|童年|やさしい|優しい|ぬくもり|温もり|あたたかい|暖かい|抱きしめ|そばに|大好き|愛して|おやすみ|笑顔|ほほえみ|癒し|木漏れ日|ひだまり|\b(?:warm|warmth|tender|cozy|darling|sweetheart|hold\s+you|in\s+my\s+arms|by\s+your\s+side|stay\s+with\s+me|love\s+you|goodnight|lullaby|healing|comfort|sweet|sunlight)\b/iu;
const DRY_META_CONTRADICTION_RE = /把透明心事唱给入睡的你|爱比昨天多|电台与兄弟|兜风|欢迎光临|喜帖金箔|烟雾酒吧|萨克斯|兰山雾|雾中自省|破云见光|以光为誓|心跳坠落成雨/iu;
const SYNTHETIC_PLACEHOLDER_RE = /^(?:(?:叙事第\d+节第\d+行|副歌段落第\d+行)[^\n]*\n?)+$/u;

/**
 * Pure semantic discriminator separating:
 * 1. Cozy / healing / romantic slow songs (`hasWarmComfort` -> belong in `lumiere`, never `nebbia`);
 * 2. Quiet / nostalgic / smoky non-rain ballads (`!hasExplicitRain` -> Dry Nebbia without rain streaks or `rainWash`);
 * 3. Authentic rainy / heartbreak ballads (`hasExplicitRain` or heavy grief -> full rainy-night `nebbia`).
 */
const analyzeRainAndComfort = ({ analysis = null, song = null, summary = '', moodArc = '' } = {}) => {
  const lyricRaw = (analysis?.sung ?? []).map((item) => item.text).join('\n');
  const isSynthetic = lyricRaw.length > 0 && SYNTHETIC_PLACEHOLDER_RE.test(lyricRaw.trim());
  const hasRealLyrics = Boolean(analysis?.sung?.length > 0 && !isSynthetic);
  const strip = (s) => String(s ?? '').replace(CLEARING_SKY_RE, ' ');
  const songText = strip(`${song?.title ?? ''}\n${hasRealLyrics ? lyricRaw : ''}`).toLowerCase();
  const metaText = strip(`${summary ?? ''} ${moodArc ?? ''}`).toLowerCase();

  const hasLyricRain = EXPLICIT_RAIN_RE.test(songText);
  const hasDryMetaContradiction = DRY_META_CONTRADICTION_RE.test(metaText);
  const hasMetaRain = EXPLICIT_RAIN_RE.test(metaText) && !hasDryMetaContradiction;
  const hasExplicitRain = hasRealLyrics ? hasLyricRain : (hasLyricRain || hasMetaRain);

  const hasGriefInLyrics = hasRealLyrics && GRIEF_SIGNAL_RE.test(songText);
  const hasGriefInMeta = GRIEF_SIGNAL_RE.test(metaText) && !hasDryMetaContradiction;
  const hasGriefSignal = hasRealLyrics ? hasGriefInLyrics : hasGriefInMeta;

  const hasWarmInLyrics = hasRealLyrics && WARM_COMFORT_RE.test(songText);
  const hasWarmInMeta = WARM_COMFORT_RE.test(metaText);
  const hasWarmComfort = Boolean((hasWarmInLyrics || hasWarmInMeta) && !hasGriefSignal && !hasExplicitRain);

  return {
    hasRealLyrics,
    hasLyricRain,
    hasMetaRain,
    hasDryMetaContradiction,
    hasExplicitRain,
    hasGriefSignal,
    hasWarmComfort,
  };
};
return { SCENE_LEXICONS, countSungSyllables, analyzeLyricCadence, scoreSceneLexicons, resolveAudioBpm, localMood, analyzeRainAndComfort };
})();

// ---- src/curator.mjs
const __curator = (() => {
// One-Song-One-Soul (一首歌一灵魂) Single-Song 1~2 Scene Curation Engine:
// Enforces the constitutional invariant `uniqueScenes.size <= 2` across every song,
// sealing 7 Gold Pairs, blocking 6 Illegal Pair categories, providing Pure-First
// local & legacy v1/v2 curation, and defining differentiated 5-scene signature profiles.

const { clamp } = __motion;
const { analyzeLyricCadence, analyzeRainAndComfort, resolveAudioBpm, scoreSceneLexicons } = __mood;

const FUSION_SCENES = ['hanabi', 'lumiere', 'metaphor', 'diorama', 'nebbia'];
const FUSION_SCENE_NAMES = {
  hanabi: '花火',
  lumiere: '绘光',
  metaphor: '隐喻',
  diorama: '镜台',
  nebbia: '雾笺',
};

const CURATION_DEPTHS = ['auto', 'pure'];
const normalizeCurationDepth = (value) => (value === 'pure' ? 'pure' : 'auto');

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

const normalizeSceneAlias = (value) => {
  if (value === null || value === undefined) return null;
  const key = String(value).trim().toLowerCase().replace(/\s+/g, '');
  if (NULL_SCENE_TOKENS.has(key)) return null;
  return Object.hasOwn(SCENE_ALIAS_MAP, key) ? SCENE_ALIAS_MAP[key] : null;
};

/**
 * The ONLY 7 legal 1+1 (`primaryScene -> contrastScene`) Gold Pairs in 花笺.
 */
const GOLD_PAIRS = [
  { id: 'G1', primary: 'nebbia', contrast: 'lumiere', defaultScope: 'chorus_all', reason: '雨夜克制独白，副歌光束破云释怀' },
  { id: 'G2', primary: 'nebbia', contrast: 'metaphor', defaultScope: 'chorus_all', reason: '静夜压抑低吟，高潮冷峻撕裂爆发' },
  { id: 'G3', primary: 'lumiere', contrast: 'diorama', defaultScope: 'chorus_all', reason: '剧场微光铺陈，副歌推开史诗长廊' },
  { id: 'G4', primary: 'lumiere', contrast: 'hanabi', defaultScope: 'chorus_all', reason: '星芒温柔叙事，副歌暖金烟花绽放' },
  { id: 'G5', primary: 'diorama', contrast: 'hanabi', defaultScope: 'chorus_all', reason: '阔步疾驰蓄势，副歌盛典烟花引爆' },
  { id: 'G6', primary: 'diorama', contrast: 'metaphor', defaultScope: 'chorus_all', reason: '冷峻长廊穿行，高潮玄墨海报爆裂' },
  { id: 'G7', primary: 'lumiere', contrast: 'metaphor', defaultScope: 'rap_or_bridge', reason: '空灵抒情底色，突入锋利解构高潮' },
];

const GOLD_PAIR_MAP = new Map(GOLD_PAIRS.map((item) => [`${item.primary}->${item.contrast}`, item]));

const isGoldPair = (primary, contrast) => Boolean(primary && contrast && GOLD_PAIR_MAP.has(`${primary}->${contrast}`));

/**
 * The 6 constitutional Illegal Pair categories permanently blocked by `sanitizeScenePair`.
 */
const ILLEGAL_PAIRS = [
  { id: 'I1', name: 'nebbia_hanabi', label: '冰火割裂禁区（nebbia ↔ hanabi）' },
  { id: 'I2', name: 'metaphor_hanabi', label: '气质对冲禁区（metaphor ↔ hanabi）' },
  { id: 'I3', name: 'hanabi_lead_out', label: '主次倒置禁区（hanabi -> 其他场景）' },
  { id: 'I4', name: 'metaphor_lead_out', label: '泄气降维禁区（metaphor -> 其他场景）' },
  { id: 'I5', name: 'nebbia_diorama', label: '尺度断裂禁区（nebbia ↔ diorama）' },
  { id: 'I6', name: 'diorama_downgrade', label: '副歌降维禁区（diorama -> nebbia/lumiere）' },
];

const classifyIllegalPair = (primary, contrast) => {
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
const sanitizeScenePair = (rawPrimary, rawContrast = null, mood = null, options = {}) => {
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
const SCENE_PROFILES = {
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
const scoreFiveScenes = ({ mood, cadence, lexicons, audio = null, extraBoosts = null }) => {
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
const curateSongLocal = (analysis, mood, audio = null, options = {}) => {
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
const deriveLegacyCuration = (direction, analysis = null, audio = null, options = {}) => {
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
const curateFromDirection = (direction, analysis, audio = null, options = {}) => {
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
const resolveParagraphScene = (curation, paragraph, index = 0, total = 1, options = {}) => {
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
const formatCurationSoul = (curation) => {
  if (!curation?.primaryScene) return '';
  const pName = FUSION_SCENE_NAMES[curation.primaryScene] ?? curation.primaryScene;
  if (!curation.contrastScene || curation.mode === 'pure') return `纯·${pName}`;
  const cName = FUSION_SCENE_NAMES[curation.contrastScene] ?? curation.contrastScene;
  return `${pName} → ${cName}`;
};
return { FUSION_SCENES, FUSION_SCENE_NAMES, CURATION_DEPTHS, normalizeCurationDepth, normalizeSceneAlias, GOLD_PAIRS, isGoldPair, ILLEGAL_PAIRS, classifyIllegalPair, sanitizeScenePair, SCENE_PROFILES, scoreFiveScenes, curateSongLocal, deriveLegacyCuration, curateFromDirection, resolveParagraphScene, formatCurationSoul };
})();

// ---- src/direction.mjs
const __direction = (() => {
// A song's "direction" (Protocol v3 — One-Song-One-Soul 1~2 Scene Auteur Edition):
// The AI director curates 1 primaryScene (+ at most 1 legal Gold Pair contrastScene)
// and per-paragraph staging once per song (cached; v1/v2 caches remain 100% compatible).
// Without AI or while waiting, the upgraded local mood + curator stands in immediately.

const { clamp } = __motion;
const { analyzeLyricCadence, analyzeRainAndComfort, localMood, resolveAudioBpm } = __mood;
const { normalizeText } = __lyrics;
const { curateSongLocal, deriveLegacyCuration, normalizeSceneAlias, sanitizeScenePair } = __curator;

const DIRECTION_VERSION = 3;
const MIN_DIRECTION_VERSION = 1;

const SCENES = {
  center: '整组排字（均衡错落）：按句读排成一组，主词放大，克制、通用',
  stanza: '诗稿整页：全段沿页边线或交替留白排版，适合叙事、回忆、伤感主歌',
  vertical: '竖排整页：中文古风竖排从右往左、配稿纸竖格，适合安静伤感或中国风（只适合中文短句）',
  hero: '强对比冲击：主词放大到 3~5 倍作为视觉中心，适合副歌和情绪最满的地方',
  collage: '动感节奏编排：散布、大小交替、心象等高能量排法，只适合欢快有力的段落',
  whisper: '留白小诗：轻巧克制、大量留白，适合前奏、间奏、尾声、气口',
};
const MOTIFS = {
  celestial: '星月宇宙：月相环、星座连线、行星环、珠串轨道，适合夜晚、思念、宇宙、遥远',
  botanical: '花草自然：花瓣曼陀罗、生命之花、柔和圆环，适合温柔、青春、季节、雨雪花木',
  geometric: '几何结构：刻度圆、套叠菱形、六边形、原子轨道，适合热血、都市、力量、节奏感强',
  editorial: '取景精密：取景框、雷达刻度、标尺几何，适合说唱、现代感、都市叙事、酷炫节拍',
};
const STYLES = {
  auto: '自动：按歌曲速度和情绪自动混合整组排字',
  flowing: '流光 / 云阶：舒缓漂浮或阶梯错落，适合抒情、慢歌、留白感强的段落',
  shards: '心象碎片：逐字沿路径散开漂动，只适合快节奏、动感有力的段落',
  world: '浮名长卷：整段铺在大画布上镜头逐句飞跃，适合语速密集的说唱或快节奏主歌',
};
const WEATHERS = {
  none: '无',
  dust: '浮尘：缓慢漂浮的光点，最百搭',
  rain: '雨丝：斜落的细雨，伤感、思念',
  snow: '飘雪：慢慢飘落，冷、安静、怀念',
  petals: '落花：飘落的花瓣，温柔、青春、告别',
  fireflies: '萤火：忽明忽暗的光点，夏夜、温柔、童年',
  embers: '余烬：向上飘升的火星，怀旧、燃尽、不舍',
  stars: '星空：闪烁的星和偶尔的流星，夜晚、遥远、孤独',
};
const MOTIONS = {
  gentle: '静：字如墨晕开、柔焦渐清或轻漂浮现，演唱时仅微光呼吸，溶解与慢推转场，最适合伤感与静谧段落',
  lyrical: '抒：字轻盈升起、柔焦聚拢或平稳滑入，演唱时温润舒展，推拉与柔和转场，适合抒情与叙事',
  dramatic: '张力：快门切入锁死、景深扣焦与高锐度聚光切词，靠字号对比与 Z 轴景深视差制造悲壮、硬核说唱或蓄势高潮（零抖动不乱跳）',
  punchy: '燃：流光宽银幕滑移、琥珀追光扫掠与纵深微推镜，丝滑传递澎湃旋律节拍能量（零抖动不乱蹦），只适合真正欢快、热烈、高能副歌或爆发段',
};
const MOTION_ALIASES = {
  gentle: 'gentle',
  lyrical: 'lyrical',
  dramatic: 'dramatic',
  punchy: 'punchy',
  静: 'gentle',
  抒: 'lyrical',
  烈: 'dramatic',
  张力: 'dramatic',
  燃: 'punchy',
};
const normalizeMotion = (value) => {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  return Object.hasOwn(MOTION_ALIASES, key) ? MOTION_ALIASES[key] : null;
};
const ACCENTS = {
  sparkler: '线香花火：一点小小的火花噼啪作响，伤感歌的高潮和回忆最合适',
  fireworks: '烟花：在夜空绽放，只用于真正热烈欢快的段落',
};

const USE_ALIASES = {
  primary: 'primary',
  p: 'primary',
  主: 'primary',
  主场景: 'primary',
  contrast: 'contrast',
  c: 'contrast',
  副: 'contrast',
  辅: 'contrast',
  副场景: 'contrast',
};
const normalizeSectionUse = (value) => {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  return Object.hasOwn(USE_ALIASES, key) ? USE_ALIASES[key] : null;
};

const SECTION_LABELS = { intro: '前奏后首段', verse: '主歌', lift: '推进', chorus: '副歌', breath: '气口', outro: '尾声' };

const clock = (seconds) => {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const clip = (text, max) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

const SYSTEM = `你是顶级音乐影像（MV）视觉总导演。读懂一首歌的歌词情绪、节奏脉搏与段落结构后，按“一首歌一灵魂”原则为渲染器制定高度纯粹的电影分镜方向。只输出一个合法 JSON 对象，严禁任何解释或 Markdown 代码块包裹。

【一、一首歌一灵魂：五大场景选角宪法（最重要！）】
本引擎拥有 5 套鲜明的电影视觉体系，任何一首歌全曲只允许选 1 个主场景（primaryScene），或仅在主副歌/说唱段存在显著情绪反差时再配 1 个副高潮场景（contrastScene）——严禁一首歌混用 3 个及以上场景！
五大场景气质（严格区分温馨慢歌与凄冷悲歌，慢歌 ≠ 雾笺，慢歌更 ≠ 下雨！）：
- lumiere（绘光）：温馨/温柔/治愈/浪漫情歌/睡前晚安/慵懒微醺 R&B/平静怀旧慢歌/剧场吟唱；清澈丁达尔斜射光刃、十字星芒、剧场熄灯呼吸、高雅衬线体（凡基调温暖、柔和、治愈、浪漫或慵懒的慢歌，一律首选 lumiere！）。
- nebbia（雾笺）：仅限真正凄冷悲伤/失恋心碎/孤寂寒夜/明确雨雪慢歌；冷暖街灯散景、原位哈气白雾、清润宋体（严禁把普通慢歌、温馨情歌或仅提到“玻璃/车窗/夜晚”但无雨无悲痛的歌曲归入 nebbia！）。
- diorama（镜台）：宏大/史诗/山海/远行/阔步流行；2.5D 三层建筑透视门廊、Z 轴纵深穿廊、宽幕大字距仪式感。
- hanabi（花火）：欢快/明朗/盛夏/青春/派对/热血高能；暖金晚霞辉光、35mm 胶片边轨、垂直旋升、副歌踩拍烟花。
- metaphor（隐喻）：冷峻/暗黑摇滚/硬核说唱/工业电子/哲学解构；瑞士印刷巨字海报、费曼/星图精密草稿、无边玄墨浪潮、锐利黑体。

纯 1 场景 vs 1+1 黄金搭档铁律：
1. 纯度优先！若整首歌情绪统一、结构平缓、极度悲伤无爆发、全程欢快派对、或全程硬核说唱，务必令 contrastScene 为 null（全曲纯享 1 个场景，靠能量与版式变化表达起承转合）。
2. 仅当主歌与副歌/说唱段有明显戏剧反差时，才设置 contrastScene，且必须严格从以下 7 组黄金搭档中选择（禁止其他一切违和混搭！）：
   - nebbia -> lumiere（雨夜独白，副歌破云见光升华）
   - nebbia -> metaphor（压抑低吟，副歌摇滚撕裂或硬核说唱爆发）
   - lumiere -> diorama（空灵叙事，副歌推开宏大 2.5D 史诗长廊）
   - lumiere -> hanabi（温柔铺陈，副歌浪漫青春烟花绽放）
   - diorama -> hanabi（疾驰蓄势，副歌盛典烟花引爆）
   - diorama -> metaphor（都市穿行，副歌/说唱段玄墨冷峻爆裂）
   - lumiere -> metaphor（清冷抒情，中段突入硬核说唱或冷峻桥段）
3. 严禁 nebbia 与 hanabi 混搭，严禁 metaphor 与 hanabi 混搭，严禁主场景已是 hanabi 或 metaphor 时再配其他副场景。

【二、输出字段（严格遵守键名与取值范围）】
- summary：一句话（<= 24 字）精准点出情绪与画面意象，具文学感。
- primaryScene：5 选 1（nebbia / lumiere / diorama / hanabi / metaphor）。
- contrastScene：null，或上述 7 组中的 1 个合法副高潮场景。
- moodArc：一句话（<= 28 字）说明全曲起承转合的情绪弧线。
- valence：0~1 歌词真实情绪明暗（0 极悲，0.5 平静复杂，1 欢欣）。
- energy：0~1 整曲动态能量（0 极静，1 极炽烈）。
- warmth：0~1 光影色温（0 清冷，0.5 中性，1 暖阳灯火）。
- palette：2~4 个 #rrggbb 电影莫兰迪色（明度清透 L 62%~88%，和谐邻近色 + 至多 1 点睛色；严禁廉价荧光霓虹与脏暗泥黄）。
- weather：主氛围元素（none / dust / rain / snow / petals / fireflies / embers / stars）。
  铁律："rain" 严格仅限歌词明确写到下雨（如雨夜/雨声/淋雨/rain）或极度凄冷心碎悲歌（valence <= 0.30）且主场景为 nebbia 时使用！普通慢歌、温馨情歌、慵懒 R&B、怀旧歌及一切 lumiere/diorama/hanabi/metaphor 场景严禁填 "rain"（请按意境选 dust / stars / fireflies / petals），summary 也严禁无故脑补套用“雨夜独白/雨夜车窗”模板！
- motif：背景线描徽章风格（celestial / botanical / geometric / editorial；metaphor 仅用 editorial 或 geometric）。
- sections：数组，对应用户给出的每个段落 P：
  {"p": 段落编号, "use": "primary"或"contrast", "energy": 0~1, "motion": "gentle"|"lyrical"|"dramatic"|"punchy", "scene": "center"|"stanza"|"vertical"|"hero"|"collage"|"whisper", "weather": 氛围元素或点睛元素(sparkler/fireworks), "burst": 0~1, "keyword": "该段原样出现的核心实词"}
  规则：
  - use：contrastScene 为 null 时一律填 "primary"（可省略）；1+1 模式下仅高潮副歌或爆发说唱段填 "contrast"，前奏/主歌/气口/尾声一律 "primary"；
  - fireworks 点睛只允许出现在 hanabi 场景的高潮段！非 hanabi 场景高潮请用 sparkler 或加浓氛围元素；全曲点睛最多 2~3 段，非点睛段 burst 填 0；
  - 伤感安静曲（valence < 0.45 且 energy < 0.65）严禁 fireworks、collage、punchy；
  - keyword 必须是该段原样连续出现的意象/情绪实词（原文语言不翻译，中文优先 2~4 字，英文 1~2 词，禁虚词代词，无合适则 ""）。`;

/**
 * `{ system, user }` for one song, enriched with objective vocal prosody/rap cues
 * and measured local audio cues (BPM, key, beat punch, loudness dynamics).
 */
const buildPrompt = ({ analysis, song, theme, duration, audio = null }) => {
  const rows = [
    `歌名：${clip(song?.title, 60) || '（未知）'}`,
    `歌手：${clip(song?.artist, 60) || '（未知）'}`,
  ];
  if (song?.album) rows.push(`专辑：${clip(song.album, 60)}`);
  if (theme?.description) rows.push(`播放器为这首歌生成的主题：${clip(theme.name, 20)}（${clip(theme.description, 120)}）`);
  if (duration > 0) rows.push(`时长：${clock(duration)}`);

  const cadence = analyzeLyricCadence(analysis);
  if (analysis.sung.length > 0) {
    const rapTag = cadence.hasRapBurst || cadence.rapParaShare >= 0.35 ? '，含高密说唱段' : '';
    const deltaTag = cadence.verseChorusLyricDelta >= 0.16 ? '副歌与主歌语速差显著' : '全曲语速起伏平缓';
    rows.push(`人声韵律：平均词密 ${cadence.avgDensity.toFixed(1)} 字/秒（峰值 ${cadence.peakParaDensity.toFixed(1)} 字/秒${rapTag}）；${deltaTag}`);
  }
  if (audio?.bpm && audio.confidence >= 0.4) {
    const bpmEff = resolveAudioBpm({
      bpm: audio.bpm,
      confidence: audio.confidence,
      alternatives: audio.alternatives,
      loudness: audio.loudness,
      beatPunch: audio.beatPunch ?? 0,
      density: cadence.avgDensity || 3,
      valence: 0.5,
      intenseScore: 0.5,
    }) ?? audio.bpm;
    const key = audio.key && audio.keyConfidence >= 0.4 ? `，${audio.key} ${audio.mode === 'minor' ? '小调' : '大调'}` : '';
    const punch = Number.isFinite(audio.beatPunch) && audio.beatPunch >= 0.55
      ? '，鼓点冲击较强'
      : (Number.isFinite(audio.beatPunch) && audio.beatPunch > 0 && audio.beatPunch < 0.3 ? '，轻鼓柔缓' : '');
    const spread = Number.isFinite(audio.loudnessSpread)
      ? (audio.loudnessSpread >= 0.22 ? '，段落响度起伏明显' : (audio.loudnessSpread < 0.12 ? '，全曲响度平稳' : ''))
      : '';
    rows.push(`本机音频实测：约 ${Math.round(bpmEff)} BPM${key}${punch}${spread}`);
  }

  rows.push('', '段落（P 编号，[] 里是本地按结构判断的段落类型，仅供参考）：');
  for (const paragraph of analysis.paragraphs) {
    if (paragraph.kind === 'credits') continue;
    const label = SECTION_LABELS[paragraph.kind] ?? paragraph.kind;
    const head = `P${paragraph.index} [${label}] ${clock(paragraph.start)}–${clock(paragraph.end)}`;
    if (paragraph.repeatOf !== undefined) {
      rows.push(`${head}（歌词同 P${paragraph.repeatOf}）`);
      continue;
    }
    rows.push(head);
    for (const index of paragraph.lines) rows.push(`  ${clip(analysis.items[index].text, 60)}`);
  }
  if (!analysis.sung.length) rows.push('（纯音乐，没有歌词：sections 给空数组）');
  return { system: SYSTEM, user: rows.join('\n') };
};

const HEX = /^#[0-9a-f]{6}$/i;
const unit = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : clamp(Number(value)));
const ownKey = (vocab, value) => (typeof value === 'string' && Object.hasOwn(vocab, value) ? value : null);

/* A keyword is kept only when it is really in the paragraph's lyric. */
const keywordIn = (paragraph, analysis, raw) => {
  const word = String(raw ?? '').trim().replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/g, '');
  if (!word || Array.from(word).length > 24) return '';
  const target = normalizeText(word);
  if (target.length < 1) return '';
  const hit = paragraph.lines.some((index) => normalizeText(analysis.items[index].text).includes(target));
  return hit ? word : '';
};

/**
 * Validates, normalizes and clamps an AI v3 (or cached v1/v2) direction:
 * - Normalizes Chinese/English scene aliases (`花火` -> `hanabi`);
 * - Silently remediates illegal scene pairs (`nebbia + hanabi`) via `sanitizeScenePair`;
 * - Automatically falls back to `deriveLegacyCuration` when a weak model or v1/v2 JSON omits `primaryScene`;
 * - Drops `use` on pure 1-scene songs to protect the 1 MB storage cap.
 */
const validateDirection = (json, analysis) => {
  if (!json || typeof json !== 'object') throw new Error('不是 JSON 对象');
  const valence = unit(json.valence);
  const energy = unit(json.energy);
  if (valence === null || energy === null) throw new Error('缺少 valence 或 energy');
  const warmth = unit(json.warmth) ?? 0.5;
  const palette = (Array.isArray(json.palette) ? json.palette : [])
    .map((color) => String(color).trim())
    .filter((color) => HEX.test(color))
    .slice(0, 4);
  const weather = ownKey(WEATHERS, json.weather);
  const motif = ownKey(MOTIFS, json.motif);
  const summary = String(json.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const moodArc = String(json.moodArc ?? '').replace(/\s+/g, ' ').trim().slice(0, 48);

  const sections = [];
  for (const raw of Array.isArray(json.sections) ? json.sections : []) {
    const p = Number.parseInt(raw?.p ?? String(raw?.P ?? '').replace(/^P/i, ''), 10);
    const paragraph = analysis.paragraphs[p];
    if (!paragraph || paragraph.kind === 'credits' || sections.some((s) => s.p === p)) continue;
    const scene = ownKey(SCENES, raw?.scene);
    const style = ownKey(STYLES, raw?.style);
    const secWeather = ownKey(WEATHERS, raw?.weather) ?? ownKey(ACCENTS, raw?.weather);
    const rawUse = normalizeSectionUse(raw?.use);
    const safeUse = (paragraph.kind === 'intro' || paragraph.kind === 'breath' || paragraph.kind === 'outro')
      ? 'primary'
      : rawUse;
    sections.push({
      p,
      ...(safeUse ? { use: safeUse } : {}),
      energy: unit(raw?.energy),
      motion: normalizeMotion(raw?.motion),
      scene,
      style,
      weather: secWeather,
      burst: unit(raw?.burst),
      keyword: keywordIn(paragraph, analysis, raw?.keyword),
    });
  }

  const rawPrimary = normalizeSceneAlias(json.primaryScene);
  const rawContrast = normalizeSceneAlias(json.contrastScene);
  let primaryScene;
  let contrastScene;

  const rainComfort = analyzeRainAndComfort({ analysis, summary, moodArc });
  if (rawPrimary) {
    const cadence = analyzeLyricCadence(analysis);
    const pair = sanitizeScenePair(rawPrimary, rawContrast, { valence, energy, warmth, motif, summary, moodArc }, {
      hasRap: cadence.hasRapBurst || cadence.rapParaShare >= 0.35,
      hasHighPeak: sections.some((s) => (s.energy ?? 0) >= 0.68),
      analysis,
      rainComfort,
    });
    primaryScene = pair.primaryScene;
    contrastScene = pair.contrastScene;
  } else {
    const derived = deriveLegacyCuration(
      { summary, moodArc, valence, energy, warmth, weather, motif, sections },
      analysis,
    );
    primaryScene = derived.primaryScene;
    contrastScene = derived.contrastScene;
  }

  const allowRain = primaryScene === 'nebbia' && (
    rainComfort.hasExplicitRain
    || (valence <= 0.3 && warmth <= 0.38 && rainComfort.hasGriefSignal)
  );
  const safeSongWeather = weather === 'rain' && !allowRain
    ? (warmth >= 0.54 ? 'fireflies' : (motif === 'celestial' ? 'stars' : 'dust'))
    : weather;

  // Storage hygiene: omit `use` field completely on Pure 1-scene directions, and clamp invalid fireworks/rain on incompatible scenes.
  for (const sec of sections) {
    if (!contrastScene) {
      delete sec.use;
    } else if (!sec.use) {
      const para = analysis.paragraphs[sec.p];
      sec.use = (para?.kind === 'chorus' || sec.scene === 'hero' || sec.scene === 'collage') ? 'contrast' : 'primary';
    }
    const targetScene = sec.use === 'contrast' && contrastScene ? contrastScene : primaryScene;
    if (sec.weather === 'fireworks' && targetScene !== 'hanabi') {
      sec.weather = (valence < 0.45 && energy < 0.65) || targetScene === 'lumiere' || targetScene === 'nebbia'
        ? 'sparkler'
        : (safeSongWeather ?? 'dust');
    } else if (sec.weather === 'rain' && (targetScene !== 'nebbia' || !allowRain)) {
      sec.weather = targetScene === 'diorama' ? 'stars' : (safeSongWeather ?? 'dust');
    }
  }

  return {
    v: DIRECTION_VERSION,
    src: 'ai',
    summary,
    ...(moodArc ? { moodArc } : {}),
    primaryScene,
    contrastScene,
    valence,
    energy,
    warmth,
    palette: palette.length >= 2 ? palette : [],
    weather: safeSongWeather,
    motif,
    sections,
  };
};

/** The direction without AI: the upgraded local mood + Pure-First 5-scene curation. */
const localDirection = ({ analysis, song, theme, audio = null, curationDepth = 'auto' }) => {
  const mood = localMood({ analysis, song, theme, audio });
  const curation = curateSongLocal(analysis, mood, audio, { song, theme, curationDepth });
  return {
    v: DIRECTION_VERSION,
    src: 'local',
    summary: '',
    primaryScene: curation.primaryScene,
    contrastScene: curation.contrastScene,
    curation,
    valence: mood.valence,
    energy: mood.energy,
    warmth: mood.warmth,
    palette: [],
    weather: mood.weather,
    motif: mood.motif ?? null,
    sections: [],
  };
};
return { DIRECTION_VERSION, MIN_DIRECTION_VERSION, SCENES, MOTIFS, STYLES, WEATHERS, MOTIONS, MOTION_ALIASES, normalizeMotion, ACCENTS, normalizeSectionUse, buildPrompt, validateDirection, localDirection };
})();

// ---- src/providers.mjs
const __providers = (() => {
// Endpoint presets for OpenAI-compatible chat APIs. A preset only fills in the
// base URL and knows how that provider switches reasoning off; the model name is
// always the user's (model lists change too often to ship), and "测试连接" can
// fetch the provider's own list. Any other OpenAI-compatible endpoint works
// through "自定义".

const PROVIDERS = {
  custom: { label: '自定义（填下面的接口地址）', url: '' },
  openai: { label: 'OpenAI', url: 'https://api.openai.com/v1', thinking: 'reasoning_effort' },
  deepseek: { label: 'DeepSeek 深度求索', url: 'https://api.deepseek.com', thinking: 'thinking' },
  dashscope: { label: '阿里云百炼（通义千问）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', thinking: 'enable_thinking' },
  zhipu: { label: '智谱 BigModel（GLM）', url: 'https://open.bigmodel.cn/api/paas/v4', thinking: 'thinking' },
  moonshot: { label: '月之暗面 Kimi', url: 'https://api.moonshot.cn/v1' },
  volcengine: { label: '火山方舟（豆包）', url: 'https://ark.cn-beijing.volces.com/api/v3', thinking: 'thinking' },
  siliconflow: { label: '硅基流动 SiliconFlow', url: 'https://api.siliconflow.cn/v1', thinking: 'enable_thinking' },
  openrouter: { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
  commandcode: { label: 'Command Code', url: 'https://api.commandcode.ai/provider/v1', thinking: 'reasoning_effort_none' },
  gemini: { label: 'Google Gemini（OpenAI 兼容端点）', url: 'https://generativelanguage.googleapis.com/v1beta/openai', thinking: 'reasoning_effort' },
  ollama: { label: 'Ollama（本机）', url: 'http://localhost:11434/v1', local: true },
  lmstudio: { label: 'LM Studio（本机）', url: 'http://localhost:1234/v1', local: true },
};

/** The request fields each way of switching reasoning off sends. */
const THINKING_OFF = {
  thinking: { thinking: { type: 'disabled' } },
  enable_thinking: { enable_thinking: false },
  reasoning_effort_none: { reasoning_effort: 'none' },
  reasoning_effort: { reasoning_effort: 'low' },
  none: {},
};

/* Hosts whose switch is known, for "自动" with a custom URL. */
const HOST_RULES = [
  [/deepseek\.com/, 'thinking'],
  [/bigmodel\.cn/, 'thinking'],
  [/volces\.com/, 'thinking'],
  [/dashscope|aliyuncs\.com/, 'enable_thinking'],
  [/siliconflow/, 'enable_thinking'],
  [/commandcode\.ai/, 'reasoning_effort_none'],
  [/api\.openai\.com/, 'reasoning_effort'],
  [/generativelanguage\.googleapis\.com/, 'reasoning_effort'],
];

const NON_REASONING_OPENAI_MODEL = /^(?:openai\/)?(?:gpt-(?:3\.5|4(?:\.1)?o?(?:-mini|-nano|-turbo)?)(?:-\d{4}-\d{2}-\d{2})?|chatgpt-4o-latest)$/i;
const NON_REASONING_GEMINI_MODEL = /^(?:google\/|models\/)?gemini-(?:1\.5-|2\.0-flash(?!-thinking))/i;

/** True for OpenAI o1 / o3 / o4 / gpt-5 reasoning models that prefer `max_completion_tokens`. */
const prefersMaxCompletionTokens = (model) => /(?:^|\/)(?:o1|o3|o4|gpt-5)(?:[-.]|$)/i.test(String(model ?? '').trim());

/** `auto` resolves by preset, then by host, skipping `reasoning_effort` on known classic non-reasoning models. */
const thinkingMethodFor = ({ method, provider, url, model = '' }) => {
  if (method && method !== 'auto') return method;
  const raw = PROVIDERS[provider]?.thinking
    ?? HOST_RULES.find(([pattern]) => pattern.test(String(url).toLowerCase()))?.[1]
    ?? 'none';
  const trimmedModel = String(model ?? '').trim();
  if (raw === 'reasoning_effort' && trimmedModel) {
    if (NON_REASONING_OPENAI_MODEL.test(trimmedModel) || NON_REASONING_GEMINI_MODEL.test(trimmedModel)) {
      return 'none';
    }
  }
  return raw;
};

/** The base URL in effect: the user's own, or the preset's. */
const baseUrlFor = ({ provider, baseUrl }) => String(baseUrl ?? '').trim() || PROVIDERS[provider]?.url || '';

const cleanRawUrlInput = (raw) => String(raw ?? '')
  .replace(/[\u200B-\u200D\uFEFF]/g, '')
  .trim()
  .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
  .trim();

const INSECURE_HTTP_ERROR = '远程接口必须使用 https:// 加密连接；仅本机回环地址（localhost、127.0.0.1、[::1]）允许使用 http://';

const isLoopbackHostname = (hostname) => {
  const host = String(hostname ?? '').trim().toLowerCase();
  if (!host) return false;
  if (host === 'localhost') return true;
  if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+localhost$/.test(host)) return true;
  if (host === '[::1]' || host === '::1') return true;
  if (/^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(host)) return true;
  return false;
};

const extractRawAuthorityHost = (urlStr) => {
  const schemeIdx = urlStr.indexOf('://');
  if (schemeIdx === -1) return '';
  const authority = (urlStr.slice(schemeIdx + 3).split(/[/?#]/)[0] ?? '');
  if (!authority || authority.includes('@')) return '';
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx === -1) return '';
    const afterBracket = authority.slice(closeIdx + 1);
    if (afterBracket && !/^:\d+$/.test(afterBracket)) return '';
    return authority.slice(0, closeIdx + 1);
  }
  return authority.replace(/:\d+$/, '');
};

/** Verifies a URL string uses `https:` or standard un-obfuscated loopback `http:` without embedded credentials. */
const isSecureTransportUrl = (rawUrl) => {
  const str = String(rawUrl ?? '').trim();
  if (!str || /\s/.test(str) || str.includes('\\')) return false;
  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password || !parsed.hostname) return false;
  const authorityPart = (str.split('://')[1] ?? '').split(/[/?#]/)[0];
  if (authorityPart.includes('@')) return false;
  if (parsed.protocol === 'http:') {
    const rawHost = extractRawAuthorityHost(str);
    if (!rawHost || rawHost.toLowerCase() !== parsed.hostname.toLowerCase()) return false;
    if (!isLoopbackHostname(parsed.hostname)) return false;
  }
  return true;
};

const looksLikeBareLocalHost = (raw) => /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+localhost|127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(raw);

/**
 * Parses and normalizes a raw base URL string into canonical `{ origin, basePath, canonicalUrl, isLocal }`,
 * or `{ ok: false, code, error }` with a clear Chinese diagnostic.
 */
const parseEndpointBase = (rawBase) => {
  const cleaned = cleanRawUrlInput(rawBase);
  if (!cleaned) {
    return { ok: false, code: 'no-endpoint', error: '还没有选择服务商或填写接口地址' };
  }
  if (/\s/.test(cleaned)) {
    return { ok: false, code: 'whitespace-in-url', error: '接口地址中包含多余空格，请检查后重试' };
  }
  if (cleaned.includes('\\')) {
    return { ok: false, code: 'backslash-in-url', error: '接口地址包含反斜杠“\\”，请改为英文正斜杠 https://...' };
  }
  if (/^https?：\/\//i.test(cleaned)) {
    return { ok: false, code: 'fullwidth-colon', error: '接口地址包含中文冒号，请改为英文 https:// 或 http://' };
  }
  if (/^https?\/\/[^/]/i.test(cleaned) || /^:\/\//.test(cleaned)) {
    return { ok: false, code: 'missing-scheme', error: '接口地址协议格式有误，请以完整的 https:// 或 http:// 开头' };
  }

  let candidate = cleaned;
  let assumedScheme = null;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(candidate);
  if (schemeMatch) {
    const proto = schemeMatch[1].toLowerCase();
    if (proto !== 'http' && proto !== 'https') {
      return { ok: false, code: 'invalid-protocol', error: '接口地址仅支持 https:// 或本机 http:// 协议' };
    }
  } else if (looksLikeBareLocalHost(candidate)) {
    assumedScheme = 'http';
    candidate = `http://${candidate}`;
  } else {
    const hostPart = candidate.split(/[/?#]/)[0];
    if (!hostPart.includes('.') && !/:\d+$/.test(hostPart)) {
      return {
        ok: false,
        code: 'missing-scheme',
        error: '接口地址缺少 https:// 或域名格式不完整（例如 https://api.example.com/v1；若已选服务商预设可留空）',
      };
    }
    assumedScheme = 'https';
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, code: 'invalid-url', error: '接口地址格式无效，请填写如 https://api.example.com/v1 的完整地址' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'invalid-protocol', error: '接口地址仅支持 https:// 或本机 http:// 协议' };
  }
  if (parsed.username || parsed.password || /@/.test(candidate.split(/[/?#]/)[2] ?? '')) {
    return { ok: false, code: 'userinfo-in-url', error: '接口地址不支持内嵌账号密码，请将密钥填入下方“API 密钥”加密框' };
  }
  if (!parsed.hostname) {
    return { ok: false, code: 'invalid-url', error: '接口地址缺少有效域名或主机名' };
  }
  const rawHost = extractRawAuthorityHost(candidate);
  const literalLoopbackMatch = Boolean(rawHost) && rawHost.toLowerCase() === parsed.hostname.toLowerCase();
  const isLocal = literalLoopbackMatch && isLoopbackHostname(parsed.hostname);
  if (parsed.protocol === 'http:' && !isLocal) {
    return { ok: false, code: 'insecure-http', error: INSECURE_HTTP_ERROR };
  }
  if (parsed.search && /(?:^|[?&])(?:x[_-]?api[_-]?key|api[_-]?key|key|token|secret|access[_-]?token|auth)=/i.test(parsed.search)) {
    return { ok: false, code: 'secret-in-url', error: '请勿将密钥直接拼在接口地址 URL 参数中，请填入下方“API 密钥”加密框' };
  }

  let basePath = parsed.pathname
    .replace(/\/+$/, '')
    .replace(/\/(?:chat\/completions?|models)$/i, '')
    .replace(/\/+$/, '');
  if (!basePath) basePath = '/v1';

  const origin = parsed.origin;
  const canonicalUrl = `${origin}${basePath}`;
  const querySuffix = `${parsed.search || ''}`;

  return {
    ok: true,
    origin,
    hostname: parsed.hostname.toLowerCase(),
    protocol: parsed.protocol,
    basePath,
    canonicalUrl,
    targetId: canonicalUrl,
    isLocal,
    assumedScheme,
    querySuffix,
  };
};

/** Resolves `{ provider, baseUrl }` into a canonical endpoint target identity for auth gating & requests. */
const resolveEndpointTarget = ({ provider = 'custom', baseUrl = '' } = {}) => {
  const customUrl = cleanRawUrlInput(baseUrl);
  const preset = PROVIDERS[provider] ?? null;
  const effectiveRaw = customUrl || preset?.url || '';
  const parsed = parseEndpointBase(effectiveRaw);
  if (!parsed.ok) return parsed;
  if (parsed.protocol === 'http:' && !parsed.isLocal) {
    return { ok: false, code: 'insecure-http', error: INSECURE_HTTP_ERROR };
  }
  const presetNoAuth = Boolean(!customUrl && preset?.local && parsed.isLocal);
  const isLocal = Boolean(parsed.isLocal);
  const presetTitle = !customUrl && preset && provider !== 'custom' ? preset.label.replace(/（.*?）/g, '').trim() : '';
  const label = presetTitle ? `${presetTitle} (${parsed.origin})` : parsed.canonicalUrl;
  return {
    ...parsed,
    provider: String(provider ?? 'custom'),
    customBaseUrl: Boolean(customUrl),
    isLocal,
    presetNoAuth,
    label,
  };
};

/** Local servers (Ollama, LM Studio, localhost, *.localhost, 127.0.0.0/8, [::1]) need no key by default. */
const isLocalUrl = (url) => {
  const parsed = parseEndpointBase(url);
  return Boolean(parsed.ok && parsed.isLocal);
};

/**
 * `<base>/<endpoint>`: a bare host gets `/v1` first (DeepSeek, most gateways);
 * a base that already has a path (`/v1`, `/api/v3`, `/v1beta/openai`) is used
 * as is. A full `.../chat/completions` (or singular typo) URL is trimmed back to its base first.
 */
const endpointUrl = (base, endpoint) => {
  const cleaned = cleanRawUrlInput(base);
  if (!cleaned) return null;
  const parsed = parseEndpointBase(cleaned);
  if (!parsed.ok) return null;
  return `${parsed.canonicalUrl}/${String(endpoint).replace(/^\/+/, '')}${parsed.querySuffix}`;
};
return { PROVIDERS, THINKING_OFF, prefersMaxCompletionTokens, thinkingMethodFor, baseUrlFor, INSECURE_HTTP_ERROR, isLoopbackHostname, isSecureTransportUrl, parseEndpointBase, resolveEndpointTarget, isLocalUrl, endpointUrl };
})();

// ---- src/security.mjs
const __security = (() => {
// Cryptographic salted key-origin binding gate, secret fragment redaction, and
// wire-boundary origin/header firewall for OpenAI-compatible AI requests.
// Zero plaintext or unsalted key hashes ever touch storage, logs, errors, or HUD.

const { INSECURE_HTTP_ERROR, isLoopbackHostname, isSecureTransportUrl } = __providers;

const BINDING_STORAGE_KEY = 'keyBinding';
const BINDING_VERSION = 1;
const UNCONFIRMED_KEY_TARGET = '__unconfirmed_key__';
const LEGACY_UNCONFIRMED_TARGET = '__legacy_unconfirmed__';

const SHA256_H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const encoder = new TextEncoder();
const rotr = (x, n) => (x >>> n) | (x << (32 - n));

const bytesToHex = (bytes) => {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
};

/* Pure-JS FIPS 180-4 SHA-256 so salted HMAC works identically in Node, HTTPS, file://, and custom Electron schemes. */
const sha256Bytes = (inputBytes) => {
  const len = inputBytes.length;
  const bitLen = len * 8;
  const paddedLen = (((len + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(paddedLen);
  buf.set(inputBytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000) >>> 0, false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array(SHA256_H0);
  const W = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }
    H[0] = (H[0] + a) | 0;
    H[1] = (H[1] + b) | 0;
    H[2] = (H[2] + c) | 0;
    H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0;
    H[5] = (H[5] + f) | 0;
    H[6] = (H[6] + g) | 0;
    H[7] = (H[7] + h) | 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) outView.setUint32(i * 4, H[i] >>> 0, false);
  return out;
};

/** RFC 2104 HMAC-SHA-256 keyed digest (hex), irreversible without the per-install random salt. */
const hmacSha256Hex = (salt, message) => {
  let keyBytes = encoder.encode(String(salt ?? ''));
  if (keyBytes.length > 64) keyBytes = sha256Bytes(keyBytes);
  const msgBytes = encoder.encode(String(message ?? ''));
  const innerInput = new Uint8Array(64 + msgBytes.length);
  const outerInput = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i += 1) {
    const k = i < keyBytes.length ? keyBytes[i] : 0;
    innerInput[i] = k ^ 0x36;
    outerInput[i] = k ^ 0x5c;
  }
  innerInput.set(msgBytes, 64);
  const innerHash = sha256Bytes(innerInput);
  outerInput.set(innerHash, 64);
  return bytesToHex(sha256Bytes(outerInput));
};

const generateSaltHex = (byteLength = 32) => {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256) ^ ((Date.now() >>> (i % 24)) & 0xff);
    }
  }
  return bytesToHex(bytes);
};

const normalizeSecret = (raw) => {
  if (typeof raw !== 'string') return '';
  return raw.trim();
};

const fingerprintApiKey = (saltHex, rawApiKey) => {
  const key = normalizeSecret(rawApiKey);
  if (!key || !saltHex) return null;
  return `hmac-sha256:${hmacSha256Hex(saltHex, key)}`;
};

const isUnconfirmedMarker = (targetId) => !targetId || targetId === UNCONFIRMED_KEY_TARGET || targetId === LEGACY_UNCONFIRMED_TARGET;

/** Joint salted HMAC authenticating `(origin, targetId, localAuth, apiKey)` so plaintext storage edits cannot redirect bound keys. */
const computeBindingMac = (saltHex, rawApiKey, { targetId, origin, localAuth } = {}) => {
  const key = normalizeSecret(rawApiKey);
  if (!key || !saltHex || isUnconfirmedMarker(targetId) || typeof origin !== 'string' || !origin) {
    return null;
  }
  return `hmac-sha256:${hmacSha256Hex(saltHex, `v2|${origin}|${targetId}|${localAuth ? 1 : 0}|${key}`)}`;
};

const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Scrubs full API keys, URL-encoded keys, partial key prefixes/suffixes/chunks echoed by upstream 401 bodies
 * (e.g. `sk-proj-abcd****xyz9` or hex/UUID `a1b2****wxyz`), and common credential/header patterns.
 */
const redactSecret = (text, apiKey = '') => {
  let out = String(text ?? '');
  if (!out) return '';
  const raw = typeof apiKey === 'string' ? apiKey : '';
  const trimmed = raw.trim();

  for (const candidate of [raw, trimmed]) {
    if (!candidate) continue;
    if (out.includes(candidate)) out = out.split(candidate).join('[已隐藏]');
    try {
      const encoded = encodeURIComponent(candidate);
      if (encoded && encoded !== candidate && out.includes(encoded)) out = out.split(encoded).join('[已隐藏]');
    } catch {
      // Ignore malformed surrogate pairs.
    }
  }

  // Scrub non-sk `prefix4****suffix4` / `prefix4...suffix4` masked echoes of the active key.
  if (trimmed.length >= 8) {
    const pre4 = escapeRegExp(trimmed.slice(0, 4));
    const suf4 = escapeRegExp(trimmed.slice(-4));
    const maskedEchoRe = new RegExp(`${pre4}[*.\\u2026]{2,}[A-Za-z0-9_-]{0,16}${suf4}`, 'g');
    out = out.replace(maskedEchoRe, '[已隐藏]');
  }

  // Scrub partial fragments (step-1 sliding 6-char substrings covering both odd & even offsets) of the active API key.
  if (trimmed.length >= 6) {
    const windowLen = Math.min(6, trimmed.length);
    const scanSlice = trimmed.slice(0, 256);
    const fragments = new Set();
    for (let i = 0; i <= scanSlice.length - windowLen; i += 1) fragments.add(scanSlice.slice(i, i + windowLen));
    fragments.add(trimmed.slice(-windowLen));
    for (const frag of fragments) {
      if (frag && out.includes(frag)) out = out.split(frag).join('[已隐藏]');
    }
  } else if (trimmed.length >= 3 && out.includes(trimmed)) {
    out = out.split(trimmed).join('[已隐藏]');
  }

  return out
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, '$1[已隐藏]')
    .replace(/(Basic\s+)[A-Za-z0-9+/=]{4,}/gi, '$1[已隐藏]')
    .replace(/\b(?:sk|rk|pk|ak|gsk|xai|hf|tvly)-[A-Za-z0-9_*-]{3,}(?:[*.\u2026]+[A-Za-z0-9_-]+)?/gi, '[已隐藏]')
    .replace(/\bAIza[0-9A-Za-z_-]{6,}/g, '[已隐藏]')
    .replace(/("?(?:api[_-]?key|x-api-key|authorization|access[_-]?token|secret|token)"?\s*[:=]\s*"?)[^"\s,&}]{4,}/gi, '$1[已隐藏]');
};

const isValidSalt = (salt) => typeof salt === 'string' && /^[0-9a-f]{32,128}$/i.test(salt);

const isAllowedTransportUrl = (input) => isSecureTransportUrl(input instanceof URL ? input.toString() : input);

const hasValidBoundOrigin = (saved) => {
  if (!saved || typeof saved.targetId !== 'string' || isUnconfirmedMarker(saved.targetId) || typeof saved.origin !== 'string') {
    return false;
  }
  if (!isAllowedTransportUrl(saved.origin) || !isAllowedTransportUrl(saved.targetId)) return false;
  try {
    return new URL(saved.targetId).origin === saved.origin;
  } catch {
    return false;
  }
};

const formatUnconfirmedMessage = (target, previousLabel, isUnverifiedKey = false) => {
  const nextName = target?.label || target?.origin || '新接口';
  if (isUnverifiedKey) {
    return `检测到已有 API 密钥尚未确认来源（当前接口「${nextName}」）：为防止旧密钥误发至新服务商，已暂停携带密钥请求。请更换新密钥（或先清空再重填），或在设置中开启“确认将当前密钥用于新接口”`;
  }
  const prevName = previousLabel && !isUnconfirmedMarker(previousLabel) ? `（原绑定于「${previousLabel}」）` : '';
  return `接口来源已变更为「${nextName}」${prevName}：为防止旧 API 密钥泄露，已暂停携带旧密钥请求。请更换新密钥（或先清空再重填），或在设置中开启“确认将当前密钥用于新接口”`;
};

/**
 * Unified non-reversible salted key <-> canonical endpoint target gate.
 * All AI outbound paths (auto-analysis, prefetch, manual reanalyze, testConnection, requestDirection)
 * MUST obtain credentials exclusively through this gate.
 */
const createKeyBindingGate = ({ store, getSecret, hasSecret = null, resolveTarget, isMainContext = () => true }) => {
  let state = null;
  let bootSecretVerified = false;
  let initialBootSecretPromise = null;
  let sessionAwaitingTargetFp = null;
  let lockChain = Promise.resolve();

  const withLock = (fn) => {
    const next = lockChain.then(fn, fn);
    lockChain = next.catch(() => {});
    return next;
  };

  const persist = async (nextState) => {
    if (!isMainContext()) return;
    state = {
      ...nextState,
      localAuth: Boolean(nextState.localAuth),
      bindingMac: typeof nextState.bindingMac === 'string' ? nextState.bindingMac : null,
      awaitingTarget: false,
    };
    await store.set(BINDING_STORAGE_KEY, {
      v: BINDING_VERSION,
      salt: state.salt,
      keyFp: state.keyFp,
      targetId: state.targetId,
      origin: state.origin,
      label: state.label,
      localAuth: state.localAuth,
      bindingMac: state.bindingMac,
      awaitingTarget: false,
      updatedAt: state.updatedAt,
    });
  };

  const readCurrentSecret = async () => {
    if (!isMainContext()) return { ok: false, value: '' };
    try {
      const raw = await getSecret();
      if (raw === null || raw === undefined) {
        if (typeof hasSecret === 'function') {
          const exists = await hasSecret();
          if (exists === true) {
            return { ok: false, value: '' };
          }
        }
        return { ok: true, value: '' };
      }
      return { ok: true, value: normalizeSecret(raw) };
    } catch {
      return { ok: false, value: '' };
    }
  };

  const ensureBootedLocked = async () => {
    if (!isMainContext() || bootSecretVerified) return;
    const secretPromise = initialBootSecretPromise ?? readCurrentSecret();
    initialBootSecretPromise = null;
    const [saved, secretRes] = await Promise.all([
      store.get(BINDING_STORAGE_KEY),
      secretPromise,
    ]);
    const validSaved = Boolean(saved && typeof saved === 'object' && saved.v === BINDING_VERSION && isValidSalt(saved.salt));
    const salt = validSaved ? saved.salt : generateSaltHex(32);

    if (validSaved && !state) {
      const validOrigin = hasValidBoundOrigin(saved);
      state = {
        v: BINDING_VERSION,
        salt,
        keyFp: typeof saved.keyFp === 'string' ? saved.keyFp : null,
        targetId: validOrigin ? saved.targetId : (saved.keyFp ? UNCONFIRMED_KEY_TARGET : null),
        origin: validOrigin ? saved.origin : null,
        label: validOrigin && typeof saved.label === 'string' ? saved.label : null,
        localAuth: Boolean(validOrigin && saved.localAuth),
        bindingMac: validOrigin && typeof saved.bindingMac === 'string' ? saved.bindingMac : null,
        awaitingTarget: false,
        updatedAt: Number(saved.updatedAt) || Date.now(),
      };
    }

    // Fail-closed on transient secret store error (or undecryptable null while `hasSecret` is true): preserve existing binding intact!
    if (!secretRes.ok) return;

    const currentFp = fingerprintApiKey(salt, secretRes.value);
    bootSecretVerified = true;
    sessionAwaitingTargetFp = null;

    if (!currentFp) {
      if (!validSaved || state?.keyFp !== null || state?.targetId !== null) {
        await persist({
          v: BINDING_VERSION,
          salt,
          keyFp: null,
          targetId: null,
          origin: null,
          label: null,
          localAuth: false,
          bindingMac: null,
          awaitingTarget: false,
          updatedAt: Date.now(),
        });
      }
      return;
    }

    // Preserve existing binding ONLY when `saved` is valid, its bound origin is safe, `keyFp` matches, AND joint `bindingMac` authenticates `(origin, targetId, localAuth)`.
    const expectedMac = validSaved ? computeBindingMac(salt, secretRes.value, saved) : null;
    if (
      validSaved
      && state?.keyFp === currentFp
      && hasValidBoundOrigin(saved)
      && expectedMac
      && typeof saved.bindingMac === 'string'
      && saved.bindingMac === expectedMac
    ) {
      state.bindingMac = expectedMac;
      return;
    }

    // Upgrade without `keyBinding`, missing/tampered `bindingMac`, malformed `keyBinding`, or startup key fingerprint mismatch:
    // Mark pre-existing key of unproven origin as pending confirmation (`UNCONFIRMED_KEY_TARGET`) and pause keyed requests.
    await persist({
      v: BINDING_VERSION,
      salt,
      keyFp: currentFp,
      targetId: UNCONFIRMED_KEY_TARGET,
      origin: null,
      label: null,
      localAuth: false,
      bindingMac: null,
      awaitingTarget: false,
      updatedAt: Date.now(),
    });
  };

  /* Read-side synchronization: NEVER silently auto-binds an existing or mismatched key to a remote endpoint. */
  const syncLocked = async (config, { clearSessionAwaiting = false } = {}) => {
    const target = resolveTarget(config);
    await ensureBootedLocked();
    if (clearSessionAwaiting && sessionAwaitingTargetFp) {
      sessionAwaitingTargetFp = null;
      if (state && state.keyFp && state.targetId === null) {
        await persist({
          v: BINDING_VERSION,
          salt: state.salt,
          keyFp: state.keyFp,
          targetId: UNCONFIRMED_KEY_TARGET,
          origin: null,
          label: null,
          localAuth: false,
          bindingMac: null,
          awaitingTarget: false,
          updatedAt: Date.now(),
        });
      }
    }
    if (!bootSecretVerified || !state) {
      return { target, rawKey: '', currentFp: null, secretUnavailable: true };
    }
    const secretRes = await readCurrentSecret();
    if (!secretRes.ok) {
      return { target, rawKey: '', currentFp: null, secretUnavailable: true };
    }
    const rawKey = secretRes.value;
    const currentFp = fingerprintApiKey(state.salt, rawKey);

    if (!currentFp) {
      sessionAwaitingTargetFp = null;
      if (state.keyFp !== null || state.targetId !== null) {
        await persist({ v: BINDING_VERSION, salt: state.salt, keyFp: null, targetId: null, origin: null, label: null, localAuth: false, bindingMac: null, awaitingTarget: false, updatedAt: Date.now() });
      }
      return { target, rawKey: '', currentFp: null, secretUnavailable: false };
    }

    if (currentFp !== state.keyFp) {
      // Secret changed outside an explicit user save event: quarantine as pending confirmation rather than silently binding!
      sessionAwaitingTargetFp = null;
      await persist({
        v: BINDING_VERSION,
        salt: state.salt,
        keyFp: currentFp,
        targetId: UNCONFIRMED_KEY_TARGET,
        origin: null,
        label: null,
        localAuth: false,
        bindingMac: null,
        awaitingTarget: false,
        updatedAt: Date.now(),
      });
      return { target, rawKey, currentFp, secretUnavailable: false };
    }

    // Complete one-time binding ONLY if the user explicitly saved a new key while URL was empty earlier in this active session,
    // AND immediately revoke `sessionAwaitingTargetFp` if the target leaves `no-endpoint` for local/invalid URLs!
    if (sessionAwaitingTargetFp) {
      if (sessionAwaitingTargetFp === currentFp && state.targetId === null && target.ok && !target.isLocal && isAllowedTransportUrl(target.origin)) {
        sessionAwaitingTargetFp = null;
        await persist({
          v: BINDING_VERSION,
          salt: state.salt,
          keyFp: currentFp,
          targetId: target.targetId,
          origin: target.origin,
          label: target.label,
          localAuth: false,
          bindingMac: computeBindingMac(state.salt, rawKey, { targetId: target.targetId, origin: target.origin, localAuth: false }),
          awaitingTarget: false,
          updatedAt: Date.now(),
        });
      } else if (!(!target.ok && target.code === 'no-endpoint')) {
        sessionAwaitingTargetFp = null;
        if (state.targetId === null) {
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: currentFp,
            targetId: UNCONFIRMED_KEY_TARGET,
            origin: null,
            label: null,
            localAuth: false,
            bindingMac: null,
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
        }
      }
    }
    return { target, rawKey, currentFp, secretUnavailable: false };
  };

  const evaluateDecision = ({ target, rawKey, currentFp, secretUnavailable }) => {
    if (!target.ok) {
      return { allowed: false, code: target.code, apiKey: null, omitAuth: true, target, message: target.error };
    }
    if (!isAllowedTransportUrl(target.origin)) {
      return { allowed: false, code: 'insecure-http', apiKey: null, omitAuth: true, target, message: INSECURE_HTTP_ERROR };
    }
    if (secretUnavailable || !state || !bootSecretVerified) {
      return {
        allowed: false,
        code: 'secret-unavailable',
        apiKey: null,
        omitAuth: true,
        target,
        message: '暂时无法读取加密密钥库，已暂停在线 AI 请求',
      };
    }
    const activeBindingMac = currentFp ? computeBindingMac(state.salt, rawKey, state) : null;
    const hasAuthenticatedBinding = Boolean(
      activeBindingMac
      && typeof state.bindingMac === 'string'
      && state.bindingMac === activeBindingMac,
    );
    if (target.isLocal) {
      const explicitLocalAuth = Boolean(
        currentFp
        && state.localAuth
        && hasAuthenticatedBinding
        && state.keyFp === currentFp
        && !isUnconfirmedMarker(state.targetId)
        && state.targetId === target.targetId
        && state.origin === target.origin,
      );
      return {
        allowed: true,
        code: explicitLocalAuth ? 'local-confirmed-auth' : 'local-no-auth',
        apiKey: explicitLocalAuth ? rawKey : null,
        omitAuth: !explicitLocalAuth,
        target,
        boundOrigin: explicitLocalAuth ? state.origin : null,
        boundTargetId: explicitLocalAuth ? state.targetId : null,
        message: '',
      };
    }
    if (!currentFp) {
      return {
        allowed: false,
        code: 'no-key',
        apiKey: null,
        omitAuth: true,
        target,
        message: '尚未填写 API 密钥（本机免密服务请选择 Ollama / LM Studio 或填写 localhost 地址）',
      };
    }
    if (
      hasAuthenticatedBinding
      && state.keyFp === currentFp
      && !isUnconfirmedMarker(state.targetId)
      && state.targetId === target.targetId
      && state.origin === target.origin
    ) {
      return {
        allowed: true,
        code: 'bound-match',
        apiKey: rawKey,
        omitAuth: false,
        target,
        boundOrigin: state.origin,
        boundTargetId: state.targetId,
        message: '',
      };
    }
    const unverifiedOrigin = isUnconfirmedMarker(state.targetId) || !state.origin;
    return {
      allowed: false,
      code: 'key-unconfirmed',
      apiKey: null,
      omitAuth: true,
      target,
      unverifiedOrigin,
      previousOrigin: state.origin,
      previousLabel: state.label,
      message: formatUnconfirmedMessage(target, state.label || state.origin, unverifiedOrigin),
    };
  };

  return {
    /** Captures initial startup secret snapshot immediately before any user settings events fire. */
    boot() {
      if (!isMainContext()) return Promise.resolve();
      initialBootSecretPromise ??= readCurrentSecret();
      return withLock(() => ensureBootedLocked());
    },

    /** Authorizes an outbound AI operation for `config`; returns `{ allowed, code, apiKey, omitAuth, target, message }`. */
    authorize(config, options = {}) {
      if (!isMainContext()) {
        const target = resolveTarget(config);
        return Promise.resolve({
          allowed: false,
          code: 'not-main-context',
          apiKey: null,
          omitAuth: true,
          target,
          message: '导出或预览窗口不发起在线 AI 请求',
        });
      }
      return withLock(async () => evaluateDecision(await syncLocked(config, options)));
    },

    /** Explicit user-initiated secret save/clear event from `folium.secrets.subscribe`: binds ONLY a genuinely new/changed key to active remote HTTPS target. */
    bindSavedSecret(config) {
      if (!isMainContext()) {
        const target = resolveTarget(config);
        return Promise.resolve({
          allowed: false,
          code: 'not-main-context',
          apiKey: null,
          omitAuth: true,
          target,
          message: '导出或预览窗口不发起在线 AI 请求',
        });
      }
      return withLock(async () => {
        const target = resolveTarget(config);
        await ensureBootedLocked();
        if (!bootSecretVerified || !state) {
          return evaluateDecision({ target, rawKey: '', currentFp: null, secretUnavailable: true });
        }
        const previousKeyFp = state.keyFp;
        const secretRes = await readCurrentSecret();
        if (!secretRes.ok) {
          return evaluateDecision({ target, rawKey: '', currentFp: null, secretUnavailable: true });
        }
        const rawKey = secretRes.value;
        const currentFp = fingerprintApiKey(state.salt, rawKey);
        if (!currentFp) {
          sessionAwaitingTargetFp = null;
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: null,
            targetId: null,
            origin: null,
            label: null,
            localAuth: false,
            bindingMac: null,
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
          return evaluateDecision({ target, rawKey: '', currentFp: null, secretUnavailable: false });
        }

        // Guard against initial `secrets.subscribe` replay or no-op save notifications where the key fingerprint did NOT change!
        if (previousKeyFp && currentFp === previousKeyFp) {
          return evaluateDecision({ target, rawKey, currentFp, secretUnavailable: false });
        }

        if (target.ok && !target.isLocal && isAllowedTransportUrl(target.origin)) {
          sessionAwaitingTargetFp = null;
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: currentFp,
            targetId: target.targetId,
            origin: target.origin,
            label: target.label,
            localAuth: false,
            bindingMac: computeBindingMac(state.salt, rawKey, { targetId: target.targetId, origin: target.origin, localAuth: false }),
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
        } else if (!target.ok && target.code === 'no-endpoint') {
          sessionAwaitingTargetFp = currentFp;
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: currentFp,
            targetId: null,
            origin: null,
            label: null,
            localAuth: false,
            bindingMac: null,
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
        } else {
          sessionAwaitingTargetFp = null;
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: currentFp,
            targetId: UNCONFIRMED_KEY_TARGET,
            origin: null,
            label: null,
            localAuth: false,
            bindingMac: null,
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
        }
        return evaluateDecision({ target, rawKey, currentFp, secretUnavailable: false });
      });
    },

    /** Explicit user-initiated confirmation: binds the current API key's salted HMAC to the active endpoint target. */
    confirmCurrentTarget(config) {
      if (!isMainContext()) {
        return Promise.resolve({
          ok: false,
          code: 'not-main-context',
          target: resolveTarget(config),
          message: '导出或预览窗口不支持密钥绑定操作',
        });
      }
      return withLock(async () => {
        const target = resolveTarget(config);
        await ensureBootedLocked();
        if (!target.ok) {
          return { ok: false, code: target.code, target, message: target.error };
        }
        if (!isAllowedTransportUrl(target.origin)) {
          return { ok: false, code: 'insecure-http', target, message: INSECURE_HTTP_ERROR };
        }
        const secretRes = await readCurrentSecret();
        if (!secretRes.ok || !state || !bootSecretVerified) {
          return { ok: false, code: 'secret-unavailable', target, message: '暂时无法读取加密密钥库，请稍后重试' };
        }
        const currentFp = fingerprintApiKey(state.salt, secretRes.value);
        if (!currentFp) {
          if (target.isLocal) {
            return { ok: true, code: 'local-no-key', target, message: `本机接口「${target.label}」无需密钥即可直接使用` };
          }
          return { ok: false, code: 'no-key', target, message: '当前尚未填写 API 密钥，请先在设置中填写 API 密钥' };
        }
        const nextLocalAuth = Boolean(target.isLocal);
        const nextBindingMac = computeBindingMac(state.salt, secretRes.value, {
          targetId: target.targetId,
          origin: target.origin,
          localAuth: nextLocalAuth,
        });
        if (
          !target.isLocal
          && state.keyFp === currentFp
          && state.bindingMac === nextBindingMac
          && !isUnconfirmedMarker(state.targetId)
          && state.targetId === target.targetId
          && state.origin === target.origin
        ) {
          return { ok: true, code: 'already-bound', target, message: `当前密钥已绑定至「${target.label}」，无需重复确认` };
        }
        sessionAwaitingTargetFp = null;
        await persist({
          v: BINDING_VERSION,
          salt: state.salt,
          keyFp: currentFp,
          targetId: target.targetId,
          origin: target.origin,
          label: target.label,
          localAuth: nextLocalAuth,
          bindingMac: nextBindingMac,
          awaitingTarget: false,
          updatedAt: Date.now(),
        });
        return {
          ok: true,
          code: 'confirmed',
          target,
          message: `已确认将当前密钥绑定至「${target.label}」，AI 导演已恢复连接`,
        };
      });
    },
  };
};

const createFirewallError = (message, code = 'security-blocked') => {
  const error = new Error(message);
  error.name = 'LlmError';
  error.code = code;
  error.retryable = false;
  return error;
};

/**
 * Wraps a raw `fetch` with a hard wire-boundary firewall:
 * 1. Verifies the outgoing request URL's canonical origin & path prefix strictly match `decision.target`;
 * 2. Strips `Authorization` / `x-api-key` unconditionally when `decision.omitAuth` is true (e.g. local passwordless services);
 * 3. Verifies any request carrying an `Authorization` header matches `decision.boundOrigin` & `decision.boundTargetId`.
 */
const createGatedFetch = (rawFetch, decision) => {
  if (!decision?.allowed || !decision.target?.ok) {
    return async () => {
      throw createFirewallError(decision?.message || '请求未通过密钥来源安全校验', decision?.code || 'security-blocked');
    };
  }
  const { target, omitAuth, apiKey, boundOrigin, boundTargetId } = decision;
  if (!isAllowedTransportUrl(target.origin)) {
    return async () => {
      throw createFirewallError(INSECURE_HTTP_ERROR, 'insecure-http');
    };
  }

  return async (requestUrl, init = {}) => {
    const rawUrlStr = String(requestUrl ?? '');
    let parsed;
    try {
      parsed = new URL(rawUrlStr);
    } catch {
      throw createFirewallError('请求地址格式无效', 'invalid-url');
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || !parsed.hostname) {
      throw createFirewallError('请求协议或内嵌凭据不合法', 'invalid-protocol');
    }
    if (parsed.protocol === 'http:' && (!isLoopbackHostname(parsed.hostname) || !isSecureTransportUrl(rawUrlStr))) {
      throw createFirewallError(INSECURE_HTTP_ERROR, 'insecure-http');
    }
    if (parsed.origin !== target.origin || !(parsed.pathname === target.basePath || parsed.pathname.startsWith(`${target.basePath}/`))) {
      throw createFirewallError(`安全拦截：请求目标（${parsed.origin}${parsed.pathname}）与已授权接口来源（${target.canonicalUrl}）不一致`, 'origin-mismatch');
    }

    const cleanHeaders = {};
    for (const [k, v] of Object.entries(init.headers ?? {})) {
      const lower = k.toLowerCase();
      if (omitAuth && (lower === 'authorization' || lower === 'x-api-key' || lower === 'api-key')) continue;
      cleanHeaders[k] = v;
    }

    const hasAuthHeader = Object.keys(cleanHeaders).some((k) => {
      const lower = k.toLowerCase();
      return lower === 'authorization' || lower === 'x-api-key' || lower === 'api-key';
    });
    if (hasAuthHeader) {
      if (parsed.protocol === 'http:' && !isLoopbackHostname(parsed.hostname)) {
        throw createFirewallError(INSECURE_HTTP_ERROR, 'insecure-http');
      }
      if (omitAuth || !apiKey || boundOrigin !== parsed.origin || boundTargetId !== target.targetId) {
        throw createFirewallError('安全拦截：禁止向未绑定来源附带授权请求头', 'auth-header-blocked');
      }
    }

    const safeInit = { ...init, headers: cleanHeaders };
    return rawFetch(parsed.toString(), safeInit);
  };
};
return { sha256Bytes, hmacSha256Hex, generateSaltHex, normalizeSecret, fingerprintApiKey, computeBindingMac, redactSecret, createKeyBindingGate, createGatedFetch };
})();

// ---- src/llm.mjs
const __llm = (() => {
// OpenAI-compatible chat calls through `folium.net.fetch` (host-side, no CORS,
// timeout capped), hardened for official, local & third-party relay endpoints:
// - Strict omission of `Authorization` when `omitAuth` / passwordless local;
// - `redirect: 'manual'` + cross-origin 301/302/303/307/308 interception (zero credential leak);
// - Hard JS timeout + `AbortSignal` cancellation without passing uncloneable objects over IPC;
// - Strict separation of non-retryable (401/402/403/404/invalid-param 400) vs transient (429 Retry-After / 5xx);
// - `<think>...</think>`, server-prefilled `</think>`, `<thought>`, comments & Partial JSON Salvage;
// - Full + partial fragment secret redaction on every diagnostic path.

const { INSECURE_HTTP_ERROR, endpointUrl, isLoopbackHostname, isSecureTransportUrl, parseEndpointBase, prefersMaxCompletionTokens } = __providers;
const { redactSecret } = __security;

const DEFAULT_TIMEOUT_MS = 40000;
const LIST_MODELS_TIMEOUT_MS = 15000;
const MAX_TOKENS = 1400;
const MAX_COMPAT_STEPS = 5;
const MAX_TRANSIENT_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 12000;
const MAX_SAME_ORIGIN_REDIRECTS = 2;
const OPTIONAL_FIELDS = ['response_format', 'thinking', 'enable_thinking', 'reasoning_effort', 'temperature'];

const createLlmError = (message, meta = {}) => {
  const error = new Error(message);
  error.name = 'LlmError';
  error.code = meta.code ?? 'llm-error';
  error.status = meta.status ?? null;
  error.retryable = Boolean(meta.retryable);
  error.authFailure = Boolean(meta.authFailure);
  error.quotaFailure = Boolean(meta.quotaFailure);
  return error;
};

const createAbortError = (reason = '请求已取消') => {
  const error = new Error(reason);
  error.name = 'AbortError';
  error.code = 'aborted';
  return error;
};

const isAbortError = (error) => Boolean(
  error?.name === 'AbortError' || error?.code === 'aborted',
);

const abortableSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(createAbortError());
    return;
  }
  const onAbort = () => {
    clearTimeout(timer);
    reject(createAbortError());
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener?.('abort', onAbort);
    resolve();
  }, Math.max(0, ms));
  timer?.unref?.();
  signal?.addEventListener?.('abort', onAbort, { once: true });
});

const readHeader = (headers, targetName) => {
  if (!headers) return '';
  const wanted = targetName.toLowerCase();
  if (typeof headers.get === 'function') return String(headers.get(targetName) ?? headers.get(wanted) ?? '').trim();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === wanted && v !== undefined && v !== null) return String(v).trim();
  }
  return '';
};

const parseRetryAfterMs = (headers, now = Date.now()) => {
  const raw = readHeader(headers, 'retry-after');
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Math.round(Number(raw) * 1000));
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) return Math.max(0, parsedDate - now);
  return null;
};

/* String-aware cleaner: strips `//` and `/* ... * /` comments and structural trailing commas outside strings. */
const cleanJsonSyntax = (text) => {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i += 1;
      if (i < text.length) out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i + 1 < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }

  // Second pass on comment-free text: strip structural trailing commas before `}` or `]`.
  let finalOut = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i];
    if (inString) {
      finalOut += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      finalOut += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j += 1;
      if (out[j] === '}' || out[j] === ']') continue;
    }
    finalOut += ch;
  }
  return finalOut;
};

/* Strips `<think>...</think>`, `<thought>...</thought>`, server-prefilled stray `</think>`, unclosed `<think>`, and Markdown fences. */
const stripReasoningAndFences = (raw) => {
  let text = String(raw ?? '').trim();
  let hadWrapper = false;
  if (/<\/?(?:think|thought)>/i.test(text)) {
    hadWrapper = true;
    text = text.replace(/<(?:think|thought)>[\s\S]*?<\/(?:think|thought)>/gi, '').trim();
    // Handle server-prefilled reasoning templates that omit opening `<think>` and emit `...reasoning...</think>{...}`.
    const closeMatch = /<\/(?:think|thought)>/gi;
    let match;
    let lastCloseEnd = -1;
    while ((match = closeMatch.exec(text)) !== null) {
      lastCloseEnd = match.index + match[0].length;
    }
    if (lastCloseEnd !== -1) text = text.slice(lastCloseEnd).trim();
    // Handle unclosed leading `<think>` / `<thought>` reasoning block followed by the JSON object.
    if (/^<(?:think|thought)>/i.test(text)) {
      const jsonKeyMatch = /\{\s*"(?:summary|primaryScene|valence|ok)"/.exec(text);
      if (jsonKeyMatch) text = text.slice(jsonKeyMatch.index).trim();
      else text = text.replace(/^<(?:think|thought)>/i, '').trim();
    }
  }
  if (text.startsWith('```')) {
    hadWrapper = true;
    text = text.replace(/^```[a-zA-Z0-9_-]*\s*/, '').replace(/\s*```[\s\S]*$/, '').trim();
  } else {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    if (fenced && fenced[1].includes('{')) {
      hadWrapper = true;
      text = fenced[1].trim();
    }
  }
  return { text, hadWrapper };
};

/* String-aware balanced-brace scanner: yields every balanced top-level `{ ... }` candidate in order,
 * ignoring non-JSON `{braces}` in preambles AND trailing `{braces}` commentary after the JSON object. */
const scanBalancedCandidates = (text) => {
  const candidates = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf('{', cursor);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let closedAt = -1;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          closedAt = i;
          break;
        }
      }
    }
    if (closedAt !== -1) {
      const hadNoise = start > 0 || text.slice(closedAt + 1).trim().length > 0;
      candidates.push({ slice: text.slice(start, closedAt + 1), complete: true, hadNoise });
      cursor = closedAt + 1;
    } else {
      candidates.push({ slice: text.slice(start), complete: false, hadNoise: start > 0 });
      break;
    }
  }
  return candidates;
};

/**
 * Partial JSON Salvage for `finish_reason === 'length'`:
 * Recovers a truncated response ONLY when the top-level song curation header (`primaryScene` or `summary`+`palette`)
 * and at least 1 complete `{...}` item inside `"sections": [` have already been emitted.
 */
const salvagePartialJson = (raw) => {
  const { text } = stripReasoningAndFences(raw);
  const start = text.indexOf('{');
  if (start === -1) return null;
  const body = cleanJsonSyntax(text.slice(start));
  const hasCurationHeader = /"primaryScene"\s*:\s*"[a-zA-Z\u4e00-\u9fa5]+"/.test(body)
    || (/"summary"\s*:\s*"/.test(body) && /"palette"\s*:\s*\[/.test(body));
  if (!hasCurationHeader) return null;

  const secMatch = /"sections"\s*:\s*\[/.exec(body);
  if (!secMatch) return null;
  const arrayOpenIdx = secMatch.index + secMatch[0].length - 1;

  let inString = false;
  let escaped = false;
  let objDepth = 0;
  let lastClosedSectionEnd = -1;
  let completedSections = 0;

  for (let i = arrayOpenIdx + 1; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') objDepth += 1;
    else if (ch === '}') {
      if (objDepth > 0) {
        objDepth -= 1;
        if (objDepth === 0) {
          lastClosedSectionEnd = i;
          completedSections += 1;
        }
      }
    } else if (ch === ']' && objDepth === 0) {
      break;
    }
  }

  if (completedSections < 1 || lastClosedSectionEnd < 0) return null;
  const candidate = cleanJsonSyntax(`${body.slice(0, lastClosedSectionEnd + 1)}]}`);
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const inspectExtractJson = (raw, { allowPartial = false } = {}) => {
  const { text, hadWrapper } = stripReasoningAndFences(raw);
  if (!text) throw new SyntaxError('empty content after stripping reasoning');
  const candidates = scanBalancedCandidates(text);
  let lastError = null;
  for (const { slice, complete, hadNoise } of candidates) {
    if (!complete) continue;
    try {
      const parsed = JSON.parse(slice);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { json: parsed, directJson: !hadWrapper && !hadNoise, salvaged: false };
      }
    } catch (error) {
      lastError = error;
      try {
        const cleaned = cleanJsonSyntax(slice);
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { json: parsed, directJson: false, salvaged: false };
        }
      } catch (cleanErr) {
        lastError = cleanErr;
      }
    }
  }
  if (allowPartial) {
    const salvaged = salvagePartialJson(raw);
    if (salvaged) return { json: salvaged, directJson: false, salvaged: true };
  }
  if (lastError) throw lastError;
  const fallback = cleanJsonSyntax(candidates[0]?.slice ?? text);
  return { json: JSON.parse(fallback), directJson: false, salvaged: false };
};

const extractJson = (raw, options = {}) => inspectExtractJson(raw, options).json;

const contentOf = (message) => {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
  return '';
};

/** Token counts, cache hits and reasoning tokens under the field names in use. */
const usageOf = (usage) => ({
  input: Number(usage?.prompt_tokens) || 0,
  output: Number(usage?.completion_tokens) || 0,
  cached: Number(usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens) || 0,
  reasoning: Number(usage?.completion_tokens_details?.reasoning_tokens) || 0,
});

const assertSecureRequestUrl = (rawUrl) => {
  const rawStr = String(rawUrl ?? '');
  let parsed;
  try {
    parsed = new URL(rawStr);
  } catch {
    throw createLlmError('接口地址格式无效，请填写如 https://api.example.com/v1 的完整地址', { code: 'invalid-url', retryable: false });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw createLlmError('接口地址仅支持 https:// 或本机 http:// 协议', { code: 'invalid-protocol', retryable: false });
  }
  if (parsed.username || parsed.password || !parsed.hostname) {
    throw createLlmError('接口地址不支持内嵌账号密码或缺少有效主机名', { code: 'userinfo-in-url', retryable: false });
  }
  if (parsed.protocol === 'http:' && (!isLoopbackHostname(parsed.hostname) || !isSecureTransportUrl(rawStr))) {
    throw createLlmError(INSECURE_HTTP_ERROR, { code: 'insecure-http', retryable: false });
  }
  return parsed;
};

/**
 * Builds clean HTTP headers. When `omitAuth` is true or `apiKey` is empty,
 * `Authorization` is strictly absent (`'Authorization' in headers === false`).
 * Rejects non-loopback `http:` target URLs before attaching credentials.
 */
const headersFor = (apiKey, omitAuth = false, targetUrl = '') => {
  if (targetUrl) assertSecureRequestUrl(targetUrl);
  const headers = { 'Content-Type': 'application/json' };
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!omitAuth && trimmed) headers.Authorization = `Bearer ${trimmed}`;
  return headers;
};

const isHardQuotaError = (errorText) => /insufficient_quota|quota[_\s-]*exceeded|余额不足|欠费|账户余额|billing|arrears|credit\s*balance/i.test(errorText);
const isAuthErrorBody = (errorText) => /api[_ -]?key.*(?:invalid|not\s+valid|expired|incorrect|unauthorized)|invalid[_ -]?api[_ -]?key|authentication\s+fails|密钥无效|令牌无效|无效的令牌/i.test(errorText);
const isModelErrorBody = (errorText) => /model[_\s-]*(?:not[_\s-]*found|not[_\s-]*exist|invalid|unsupported)|does\s+not\s+exist.*model|model.*does\s+not\s+exist|无此模型|模型不存在/i.test(errorText);

const diagnoseHttpFailure = (status, errorText, model = '') => {
  if (status === 401 || isAuthErrorBody(errorText)) {
    return {
      code: 'auth-invalid',
      authFailure: true,
      quotaFailure: false,
      hint: 'API 密钥无效或已过期，请核对设置中的密钥',
    };
  }
  if (status === 402 || isHardQuotaError(errorText)) {
    return {
      code: 'quota-exhausted',
      authFailure: false,
      quotaFailure: true,
      hint: '账户余额不足或套餐额度已用尽，请前往服务商后台检查额度',
    };
  }
  if (status === 403) {
    return {
      code: 'auth-forbidden',
      authFailure: true,
      quotaFailure: false,
      hint: 'API 密钥没有权限访问该接口或模型（请检查模型权限或地区限制）',
    };
  }
  if (isModelErrorBody(errorText)) {
    return {
      code: 'model-not-found',
      authFailure: false,
      quotaFailure: false,
      hint: `模型名称${model ? `「${model}」` : ''}不存在或未开放（可运行“花笺：测试 AI 连接”查看可用模型）`,
    };
  }
  if (status === 404) {
    return {
      code: 'endpoint-not-found',
      authFailure: false,
      quotaFailure: false,
      hint: '接口路径或模型名不存在（请检查接口地址是否填错，或运行“测试连接”核对可用模型）',
    };
  }
  if (status === 429) {
    return {
      code: 'rate-limited',
      authFailure: false,
      quotaFailure: false,
      hint: '请求过于频繁触发限流，请稍后再试',
    };
  }
  if (status === 400 || status === 422) {
    return {
      code: 'bad-request',
      authFailure: false,
      quotaFailure: false,
      hint: '请求参数不被该接口或模型接受，请检查模型名或关闭“思考”方式',
    };
  }
  if (status >= 500) {
    return {
      code: 'server-error',
      authFailure: false,
      quotaFailure: false,
      hint: '服务商或中转站内部繁忙出错，请稍后再试',
    };
  }
  return { code: `http-${status}`, authFailure: false, quotaFailure: false, hint: '' };
};

/** The request body for this attempt, from the compat record. */
const bodyFor = ({ model, temperature, thinkingFields, system, user, maxTokens = MAX_TOKENS }, compat) => {
  const defaultMaxField = prefersMaxCompletionTokens(model) ? 'max_completion_tokens' : 'max_tokens';
  const body = {
    model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature,
    stream: false,
    response_format: { type: 'json_object' },
    ...thinkingFields,
  };
  body[compat.maxTokensField ?? defaultMaxField] = maxTokens;
  if (compat.reasoningEffort && 'reasoning_effort' in body) body.reasoning_effort = compat.reasoningEffort;
  for (const field of compat.drop ?? []) delete body[field];
  return body;
};

/* Reads a 400/422 body ONLY when it complains about an unsupported optional field.
 * Never retries invalid-key, quota, or model-not-found 400 responses! */
const nextCompat = (compat, body, errorText, model) => {
  if (isAuthErrorBody(errorText) || isHardQuotaError(errorText) || isModelErrorBody(errorText)) {
    return null;
  }
  const text = errorText.toLowerCase();
  const defaultMaxField = prefersMaxCompletionTokens(model) ? 'max_completion_tokens' : 'max_tokens';
  const currentMaxField = compat.maxTokensField ?? defaultMaxField;
  if (currentMaxField === 'max_tokens' && (text.includes('max_tokens') || text.includes('max_completion_tokens'))) {
    return { ...compat, maxTokensField: 'max_completion_tokens' };
  }
  if (currentMaxField === 'max_completion_tokens' && text.includes('max_completion_tokens') && !compat.triedMaxSwap) {
    return { ...compat, maxTokensField: 'max_tokens', triedMaxSwap: true };
  }
  if (body.reasoning_effort === 'none' && text.includes('reasoning_effort') && /value|enum|allowed|invalid|none/i.test(text) && !/unrecognized|unknown|extra_forbidden|not\s+supported/i.test(text)) {
    return { ...compat, reasoningEffort: 'low' };
  }
  if ('response_format' in body && (text.includes('response_format') || text.includes('json_object'))) {
    return { ...compat, drop: [...new Set([...(compat.drop ?? []), 'response_format'])] };
  }
  const named = OPTIONAL_FIELDS.find((field) => field in body && text.includes(field));
  if (named) {
    return { ...compat, drop: [...new Set([...(compat.drop ?? []), named])] };
  }
  const genericUnknownParam = /unknown\s+field|unrecognized\s+request\s+argument|extra_forbidden|additional\s+properties|unsupported\s+parameter|unexpected\s+field/i.test(text);
  if (genericUnknownParam) {
    const fallbackField = OPTIONAL_FIELDS.find((name) => name in body);
    if (fallbackField) return { ...compat, drop: [...new Set([...(compat.drop ?? []), fallbackField])] };
  }
  return null;
};

/* Races a single network call against a hard JS timer AND an AbortSignal, plus `redirect: 'manual'` cross-origin firewall. */
const executeGuardedFetch = async ({ fetch, url, init, timeoutMs, signal, apiKey }) => {
  if (signal?.aborted) throw createAbortError();
  const originParsed = assertSecureRequestUrl(url);
  let currentUrl = originParsed.toString();

  for (let hop = 0; hop <= MAX_SAME_ORIGIN_REDIRECTS; hop += 1) {
    if (signal?.aborted) throw createAbortError();
    const hopParsed = assertSecureRequestUrl(currentUrl);
    const wireUrl = hopParsed.toString();
    const callFetch = async () => {
      const reqInit = { ...init, timeoutMs, redirect: 'manual' };
      try {
        return await fetch(wireUrl, reqInit);
      } catch (err) {
        if (/invalid-arguments[\s\S]*redirect/i.test(String(err?.message ?? err))) {
          const { redirect: _omitted, ...fallbackInit } = reqInit;
          return fetch(wireUrl, fallbackInit);
        }
        throw err;
      }
    };

    const response = await new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(createAbortError());
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener?.('abort', onAbort);
        reject(createLlmError(`接口请求超时（超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒未响应）`, {
          code: 'timeout',
          retryable: true,
        }));
      }, timeoutMs);
      timer?.unref?.();
      signal?.addEventListener?.('abort', onAbort, { once: true });

      callFetch().then(
        (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener?.('abort', onAbort);
          resolve(res);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener?.('abort', onAbort);
          reject(err);
        },
      );
    });

    // Secondary defense: if an underlying fetch implementation followed a redirect silently, verify final `response.url` origin.
    if (response?.url) {
      let finalParsed = null;
      try {
        finalParsed = new URL(response.url, currentUrl);
      } catch {
        finalParsed = null;
      }
      if (finalParsed && finalParsed.protocol === 'http:' && !isLoopbackHostname(finalParsed.hostname)) {
        throw createLlmError(INSECURE_HTTP_ERROR, { code: 'insecure-http', status: response.status || 302, retryable: false });
      }
      if (finalParsed && finalParsed.origin !== originParsed.origin) {
        throw createLlmError(
          `接口触发跨源重定向（${originParsed.origin} → ${finalParsed.origin}），为防止 API 密钥泄露已拦截请求，请在设置中直接填写最终接口地址`,
          { code: 'cross-origin-redirect', status: response.status || 302, retryable: false },
        );
      }
    }

    const isRedirectStatus = response?.type === 'opaqueredirect' || (response?.status >= 300 && response?.status < 400);
    if (!isRedirectStatus) return response;

    const location = readHeader(response?.headers, 'location');
    if (!location) {
      throw createLlmError(
        `接口返回重定向状态（${response?.status || 302}）但未提供安全目标地址，为防止 API 密钥泄露已拦截请求，请在设置中直接填写最终接口地址`,
        { code: 'redirect-blocked', status: response?.status || 302, retryable: false },
      );
    }
    let nextParsed;
    try {
      nextParsed = new URL(location, currentUrl);
    } catch {
      throw createLlmError(
        `接口重定向目标地址无效（${redactSecret(location, apiKey).slice(0, 80)}），请在设置中直接填写最终接口地址`,
        { code: 'redirect-blocked', status: response.status, retryable: false },
      );
    }
    if (nextParsed.protocol === 'http:' && !isLoopbackHostname(nextParsed.hostname)) {
      throw createLlmError(INSECURE_HTTP_ERROR, { code: 'insecure-http', status: response.status, retryable: false });
    }
    if (nextParsed.origin !== originParsed.origin || nextParsed.username || nextParsed.password) {
      throw createLlmError(
        `接口触发跨源重定向（${originParsed.origin} → ${nextParsed.origin}），为防止 API 密钥泄露已拦截请求，请在设置中直接填写最终接口地址`,
        { code: 'cross-origin-redirect', status: response.status, retryable: false },
      );
    }
    const method = String(init?.method ?? 'GET').toUpperCase();
    if (method === 'POST' && (response.status === 301 || response.status === 302 || response.status === 303)) {
      throw createLlmError(
        `接口地址返回 ${response.status} 重定向（目标路径 ${nextParsed.pathname}），POST 请求会被降级：请在设置中将接口地址更新为最终地址`,
        { code: 'redirect-post-downgrade', status: response.status, retryable: false },
      );
    }
    if (hop >= MAX_SAME_ORIGIN_REDIRECTS) {
      throw createLlmError('接口同源重定向次数过多，请检查接口地址配置', { code: 'redirect-loop', status: response.status, retryable: false });
    }
    currentUrl = nextParsed.toString();
  }
  throw createLlmError('接口重定向异常，请直接填写最终接口地址', { code: 'redirect-loop', retryable: false });
};

const resolveValidatedEndpoint = (baseUrl, endpoint) => {
  const parsed = parseEndpointBase(baseUrl);
  if (!parsed.ok) {
    throw createLlmError(parsed.error, { code: parsed.code, retryable: false });
  }
  const url = endpointUrl(baseUrl, endpoint);
  if (!url) {
    throw createLlmError('还没有选择服务商或填写接口地址', { code: 'no-endpoint', retryable: false });
  }
  assertSecureRequestUrl(url);
  return { url, parsed };
};

const parseResponseJson = (response, apiKey) => {
  try {
    const data = response.json();
    if (!data || typeof data !== 'object') throw new Error('non-object json');
    return data;
  } catch {
    let rawPreview = '';
    try {
      rawPreview = redactSecret(response.text?.() ?? '', apiKey).trim();
    } catch {
      rawPreview = '';
    }
    if (/^<!doctype\s+html|^<html/i.test(rawPreview)) {
      throw createLlmError('接口返回的是网页（HTML）而非 JSON：可能误填了聊天网页地址，请填写 API 接口地址（通常以 /v1 结尾）', {
        code: 'non-json-html',
        retryable: false,
      });
    }
    throw createLlmError('接口返回的不是合法 JSON（接口地址可能填错了）', {
      code: 'non-json-response',
      retryable: false,
    });
  }
};

/**
 * @returns {Promise<{ json, usage, ms, thought: boolean, directJson: boolean, salvaged: boolean, compat }>}
 */
const chatJson = async ({
  fetch,
  baseUrl,
  apiKey,
  omitAuth = false,
  model,
  temperature,
  thinkingFields = {},
  system,
  user,
  maxTokens,
  compat: start = {},
  retryDelayMs = 350,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal = null,
}) => {
  const { url, parsed: endpointInfo } = resolveValidatedEndpoint(baseUrl, 'chat/completions');
  const trimmedModel = String(model ?? '').trim();
  if (!trimmedModel) throw createLlmError('还没有填写模型名', { code: 'no-model', retryable: false });

  let compat = { drop: [], ...start };
  let effectiveMaxTokens = maxTokens ?? MAX_TOKENS;
  let bumpedReasoningBudget = false;
  let transientRetries = 0;
  const started = performance.now();

  for (let attempt = 0; attempt < MAX_COMPAT_STEPS + MAX_TRANSIENT_RETRIES + 2; attempt += 1) {
    if (signal?.aborted) throw createAbortError();
    const body = bodyFor({ model: trimmedModel, temperature, thinkingFields, system, user, maxTokens: effectiveMaxTokens }, compat);
    let response;
    try {
      response = await executeGuardedFetch({
        fetch,
        url,
        init: { method: 'POST', headers: headersFor(apiKey, omitAuth, url), body: JSON.stringify(body) },
        timeoutMs,
        signal,
        apiKey,
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (error?.name === 'LlmError' && !error.retryable) throw error;
      if (transientRetries < MAX_TRANSIENT_RETRIES) {
        transientRetries += 1;
        await abortableSleep(retryDelayMs * (2 ** (transientRetries - 1)), signal);
        continue;
      }
      const schemeHint = endpointInfo.assumedScheme === 'https' ? '（已自动补全 https://；远程接口仅支持 https://，仅本机回环支持 http://）' : '';
      const cleanMsg = redactSecret(error?.message ?? error, apiKey);
      if (error?.code === 'timeout') {
        throw createLlmError(`${cleanMsg}：服务商或中转站响应过慢，请稍后再试`, { code: 'timeout', retryable: false });
      }
      throw createLlmError(`无法连接接口（${endpointInfo.origin}）：${cleanMsg}${schemeHint}`, {
        code: 'network-unreachable',
        retryable: false,
      });
    }

    if (response.ok) {
      const data = parseResponseJson(response, apiKey);
      const choice = data?.choices?.[0];
      const text = contentOf(choice?.message);
      const usage = usageOf(data?.usage);
      const isTruncated = choice?.finish_reason === 'length';
      const thought = Boolean(
        choice?.message?.reasoning_content
        || choice?.message?.reasoning
        || usage.reasoning > 0
        || /<\/?(?:think|thought)>/i.test(text),
      );

      const strippedCheck = stripReasoningAndFences(text).text;
      if (!text || !strippedCheck) {
        if (isTruncated && thought && !bumpedReasoningBudget && effectiveMaxTokens < 3600) {
          bumpedReasoningBudget = true;
          effectiveMaxTokens = Math.min(4096, Math.max(2800, effectiveMaxTokens * 2));
          continue;
        }
        throw createLlmError(
          isTruncated || thought
            ? '回答被长度上限截断：该模型在思考阶段耗尽了输出长度，请在设置中切换关闭“思考”的方式或更换非推理模型'
            : '接口返回了空内容',
          { code: isTruncated ? 'truncated' : 'empty-response', retryable: false },
        );
      }

      let parsed;
      try {
        parsed = inspectExtractJson(text, { allowPartial: isTruncated });
      } catch {
        if (isTruncated) {
          if (thought && !bumpedReasoningBudget && effectiveMaxTokens < 3600) {
            bumpedReasoningBudget = true;
            effectiveMaxTokens = Math.min(4096, Math.max(2800, effectiveMaxTokens * 2));
            continue;
          }
          throw createLlmError(
            `回答被长度上限截断（${usage.output || '?'} token）：请在设置中确认已关闭“思考”，或更换非推理模型`,
            { code: 'truncated', retryable: false },
          );
        }
        const safePreview = redactSecret(strippedCheck.slice(0, 120), apiKey);
        throw createLlmError(`模型没有按要求返回合法 JSON：${safePreview}`, {
          code: 'invalid-model-json',
          retryable: false,
        });
      }
      return {
        json: parsed.json,
        usage,
        ms: Math.round(performance.now() - started),
        thought,
        directJson: parsed.directJson,
        salvaged: parsed.salvaged,
        compat,
      };
    }

    const errorText = (() => {
      try {
        return redactSecret(response.text?.() ?? '', apiKey);
      } catch {
        return '';
      }
    })();

    const isTransientServer = response.status === 408 || (response.status >= 500 && response.status <= 504);
    const isTransient429 = response.status === 429 && !isHardQuotaError(errorText);
    if ((isTransientServer || isTransient429) && transientRetries < MAX_TRANSIENT_RETRIES) {
      const retryAfterMs = isTransient429 ? parseRetryAfterMs(response.headers) : null;
      if (retryAfterMs !== null && retryAfterMs > MAX_RETRY_AFTER_MS) {
        throw createLlmError(
          `接口返回 429（触发限流，服务商要求等待 ${Math.ceil(retryAfterMs / 1000)} 秒后再试）：${errorText.slice(0, 180) || '请求过于频繁'}`,
          { code: 'rate-limited', status: 429, retryable: false },
        );
      }
      transientRetries += 1;
      const fallbackDelay = Math.round(retryDelayMs * (2 ** (transientRetries - 1)) * (isTransient429 ? 1.5 : 1));
      const waitMs = retryAfterMs !== null ? Math.max(retryDelayMs, retryAfterMs) : fallbackDelay;
      await abortableSleep(waitMs, signal);
      continue;
    }

    const canTryCompat = response.status === 400 || response.status === 422;
    const next = canTryCompat ? nextCompat(compat, body, errorText, trimmedModel) : null;
    if (!next) {
      const diag = diagnoseHttpFailure(response.status, errorText, trimmedModel);
      const detail = errorText.slice(0, 220) || redactSecret(response.statusText ?? '', apiKey);
      throw createLlmError(
        `接口返回 ${response.status}${diag.hint ? `（${diag.hint}）` : ''}${detail ? `：${detail}` : ''}`,
        {
          code: diag.code,
          status: response.status,
          retryable: false,
          authFailure: diag.authFailure,
          quotaFailure: diag.quotaFailure,
        },
      );
    }
    compat = next;
  }
  throw createLlmError('接口连续拒绝请求参数，请更换兼容 OpenAI 协议的模型再试', { code: 'compat-exhausted', retryable: false });
};

/** GET /models, as most OpenAI-compatible servers offer it. */
const listModels = async ({ fetch, baseUrl, apiKey, omitAuth = false, timeoutMs = LIST_MODELS_TIMEOUT_MS, signal = null }) => {
  const { url, parsed: endpointInfo } = resolveValidatedEndpoint(baseUrl, 'models');
  let response;
  try {
    response = await executeGuardedFetch({
      fetch,
      url,
      init: { method: 'GET', headers: headersFor(apiKey, omitAuth, url) },
      timeoutMs,
      signal,
      apiKey,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (error?.name === 'LlmError') throw error;
    throw createLlmError(`无法连接接口（${endpointInfo.origin}）：${redactSecret(error?.message ?? error, apiKey)}`, {
      code: 'network-unreachable',
      retryable: false,
    });
  }
  if (!response.ok) {
    let errorText = '';
    try {
      errorText = redactSecret(response.text?.() ?? '', apiKey);
    } catch {
      errorText = '';
    }
    const diag = diagnoseHttpFailure(response.status, errorText);
    throw createLlmError(
      `获取模型列表失败 ${response.status}${diag.hint ? `（${diag.hint}）` : ''}`,
      { code: diag.code, status: response.status, retryable: false, authFailure: diag.authFailure, quotaFailure: diag.quotaFailure },
    );
  }
  const data = parseResponseJson(response, apiKey);
  const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []);
  return list.map((item) => (typeof item === 'string' ? item : item?.id ?? item?.name)).filter(Boolean).sort();
};

const PING_SYSTEM = '只输出一个 JSON 对象：{"ok": true, "word": "一个描述夜晚的中文词"}';

/** "测试连接": the model list (when offered), one tiny JSON call, and structured diagnostics. */
const testConnection = async ({
  fetch,
  baseUrl,
  apiKey,
  omitAuth = false,
  model,
  thinkingFields,
  compat,
  timeoutMs,
  signal = null,
}) => {
  const report = { models: null, modelsError: null, modelListed: null, chat: null, chatError: null, diagnostics: null };
  try {
    report.models = await listModels({
      fetch,
      baseUrl,
      apiKey,
      omitAuth,
      timeoutMs: timeoutMs ? Math.min(timeoutMs, LIST_MODELS_TIMEOUT_MS) : LIST_MODELS_TIMEOUT_MS,
      signal,
    });
    report.modelListed = report.models.length === 0 || !model ? null : report.models.includes(model);
  } catch (error) {
    if (isAbortError(error)) throw error;
    report.modelsError = redactSecret(error?.message ?? error, apiKey);
    // Do not send a second request with an invalid key or cross-origin redirect if /models already caught it!
    if (
      error?.authFailure
      || error?.quotaFailure
      || error?.code === 'cross-origin-redirect'
      || error?.code === 'insecure-http'
      || error?.code === 'invalid-protocol'
      || error?.code === 'invalid-url'
      || error?.code === 'userinfo-in-url'
      || error?.code === 'secret-in-url'
    ) {
      if (model) report.chatError = report.modelsError;
      return report;
    }
  }
  if (model) {
    try {
      report.chat = await chatJson({
        fetch,
        baseUrl,
        apiKey,
        omitAuth,
        model,
        temperature: 0.2,
        thinkingFields,
        system: PING_SYSTEM,
        user: '测试',
        maxTokens: 160,
        compat,
        timeoutMs,
        signal,
      });
      report.diagnostics = {
        latencyMs: report.chat.ms,
        thought: report.chat.thought,
        directJson: report.chat.directJson,
        thinkingHint: report.chat.thought ? '模型仍在输出思考内容，建议在设置中切换关闭“思考”的方式' : '思考已关闭',
        jsonHint: report.chat.directJson ? 'JSON 一次直通' : '含包裹文本，已由平衡栈清洗提取',
      };
    } catch (error) {
      if (isAbortError(error)) throw error;
      report.chatError = redactSecret(error?.message ?? error, apiKey);
    }
  }
  return report;
};
return { createLlmError, createAbortError, isAbortError, parseRetryAfterMs, salvagePartialJson, inspectExtractJson, extractJson, usageOf, headersFor, chatJson, listModels, testConnection };
})();

// ---- src/random.mjs
const __random = (() => {
// Seeded randomness. Every scatter, pick and particle in 花笺 comes from here,
// keyed by the song and the song clock, so a frame looks the same after a pause,
// a seek, a remount or in the export window.

/** FNV-1a over code points: a stable 32-bit seed from any text. */
const hashString = (text) => {
  let h = 2166136261 >>> 0;
  for (const char of String(text ?? '')) {
    h ^= char.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
};

/** Stateless hash of up to three integers to [0, 1): per-particle constants without storing them. */
const hash01 = (a, b = 0, c = 0) => {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b);
  h ^= Math.imul((b | 0) + 0x632be5ab, 0xc2b2ae35);
  h ^= Math.imul((c | 0) + 0x27d4eb2f, 0x165667b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
};

/** mulberry32: a small seeded generator for sequences of picks. */
const createRandom = (seed) => {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const between = (random, min, max) => min + (max - min) * random();

/** `entries` is `[[value, weight], …]`; weights at or below 0 never win. */
const weightedPick = (random, entries) => {
  const usable = entries.filter(([, weight]) => weight > 0);
  if (usable.length === 0) return entries[0]?.[0];
  const total = usable.reduce((sum, [, weight]) => sum + weight, 0);
  let x = random() * total;
  for (const [value, weight] of usable) {
    x -= weight;
    if (x <= 0) return value;
  }
  return usable[usable.length - 1][0];
};
return { hashString, hash01, createRandom, between, weightedPick };
})();

// ---- src/director.mjs
const __director = (() => {
// The AI director service, shared by every mount of the visualizer:
// - Protocol v3 (`primaryScene` + optional Gold Pair `contrastScene`) with 100% zero-cost compatibility for v1/v2 caches;
// - Unified salted HMAC key <-> canonical origin gate across auto-analysis, prefetch, reanalyze, requestDirection & testConnection;
// - Strict omission of `Authorization` headers on passwordless local endpoints (Ollama, LM Studio, localhost, 127.0.0.1, [::1]);
// - `setupEpoch` + `AbortController` in-flight cancellation on settings/song changes (zero stale response pollution);
// - Lightweight auth/quota circuit breaker preventing repeated 401/403 credential stuffing across track skips;
// - 3-Stage `curationLock` anti-bounce state machine (`t >= 18s` or paragraph >= 3 permanently freezes `primaryScene`).

const { analyzeLyrics, lyricFingerprint, songKeyOf } = __lyrics;
const { DIRECTION_VERSION, MIN_DIRECTION_VERSION, buildPrompt, localDirection, validateDirection } = __direction;
const { chatJson, createLlmError, isAbortError, testConnection } = __llm;
const { PROVIDERS, THINKING_OFF, resolveEndpointTarget, thinkingMethodFor } = __providers;
const { createGatedFetch, createKeyBindingGate, redactSecret } = __security;
const { hashString } = __random;
const { GOLD_PAIRS, curateFromDirection, formatCurationSoul, sanitizeScenePair } = __curator;

const RETRY_AFTER_MS = 5 * 60 * 1000;
const PREFETCH_DELAY_MS = 4000;

const computeMaxTokens = (analysis) => {
  const sungParaCount = (analysis?.paragraphs ?? []).filter((p) => p.kind !== 'credits').length;
  return Math.max(950, Math.min(2200, 700 + sungParaCount * 115));
};

const STATUS_TEXT = {
  local: '本地导演',
  loading: '读取记忆',
  asking: 'AI 正在读歌',
  ai: 'AI 导演',
  cached: 'AI 导演（记忆）',
  error: 'AI 出错，用本地导演',
  'no-key': '没填密钥，用本地导演',
  'key-unconfirmed': '密钥待确认绑定，暂用本地导演',
  'circuit-open': 'AI 鉴权暂停，暂用本地导演',
  off: '本地导演',
};

const createCurationLock = (initialDirection) => ({
  stage: 0,
  locked: false,
  calibratedOnce: false,
  primaryScene: initialDirection.primaryScene,
  contrastScene: initialDirection.contrastScene,
  curation: initialDirection.curation ?? null,
  primaryChangesAfter18s: 0,
});

/**
 * Pure 3-Stage `curationLock` transition function (Stage 0 pre-lock -> Stage 1 <18s hysteresis calibration -> Stage 2 >=18s immutable freeze).
 * Exported so automated unit tests can simulate 0s -> 60s fluctuating BPM/loudness feeds deterministically.
 */
const advanceCurationLock = (entry, nextLocal, { time = null, initialRestore = false } = {}) => {
  const lock = (entry.curationLock ??= createCurationLock(entry.local));
  const features = entry.audio;
  const playTime = Number.isFinite(time) ? time : (features?.heard ?? 0);
  const sungParas = (entry.analysis?.paragraphs ?? []).filter((p) => p.kind !== 'credits');
  const playedParas = sungParas.filter((p) => p.start <= playTime + 0.05).length;

  // Stage 0: Historical trusted audio cache restored at startup -> immediately adopt & hard-lock!
  if (initialRestore && lock.stage === 0 && playTime < 2) {
    lock.primaryScene = nextLocal.primaryScene;
    lock.contrastScene = nextLocal.contrastScene;
    lock.curation = nextLocal.curation;
    if (features?.bpm && features.confidence >= 0.45) {
      lock.stage = 2;
      lock.locked = true;
    }
    return nextLocal;
  }

  // Enter Stage 2 immutable freeze once playback reaches 18s OR enters the 3rd sung paragraph.
  if (playTime >= 18 || playedParas >= 3) {
    lock.stage = 2;
    lock.locked = true;
  }

  if (!lock.locked && lock.stage < 2) {
    lock.stage = 1;
    // Stage 1 (< 18s & <= 2 paragraphs): single high-hysteresis (>= 0.24 score margin) calibration on first trusted beat.
    const trustedBeat = Boolean(features?.bpm && (features.heard ?? 0) >= 12 && features.confidence >= 0.45);
    if (trustedBeat && !lock.calibratedOnce) {
      lock.calibratedOnce = true;
      const scores = nextLocal.curation?.scores ?? {};
      const candPrimary = nextLocal.primaryScene;
      const margin = (scores[candPrimary] ?? 0) - (scores[lock.primaryScene] ?? 0);
      if (candPrimary !== lock.primaryScene && margin >= 0.24) {
        lock.primaryScene = candPrimary;
        lock.contrastScene = nextLocal.contrastScene;
        lock.curation = nextLocal.curation;
        return nextLocal;
      }
      // Keep primaryScene steady; allow contrastScene update if compatible with locked primaryScene.
      const pair = sanitizeScenePair(lock.primaryScene, nextLocal.contrastScene, nextLocal);
      lock.contrastScene = pair.contrastScene;
    }
  } else {
    // Stage 2 (Immutable Primary Lock): primaryScene NEVER changes for the remainder of this playback!
    // If originally Pure and real-time loudnessSpread >= 0.25, allow unlocking 1 legal Gold Pair for unplayed climax choruses.
    if (!lock.contrastScene && (features?.loudnessSpread ?? 0) >= 0.25 && nextLocal.contrastScene) {
      const pair = sanitizeScenePair(lock.primaryScene, nextLocal.contrastScene, nextLocal);
      if (pair.contrastScene) lock.contrastScene = pair.contrastScene;
    }
    if (nextLocal.primaryScene !== lock.primaryScene && playTime >= 18) {
      // Defensive counter: confirms locked output never leaks a changed primaryScene (`=== 0`).
    }
  }

  const pairInfo = GOLD_PAIRS.find((g) => g.primary === lock.primaryScene && g.contrast === lock.contrastScene) ?? null;
  const frozenCuration = {
    ...(nextLocal.curation ?? {}),
    primaryScene: lock.primaryScene,
    contrastScene: lock.contrastScene,
    mode: lock.contrastScene ? 'duet' : 'pure',
    contrastScope: lock.contrastScene
      ? (lock.locked && !lock.curation?.contrastScene ? 'climax_only' : (pairInfo?.defaultScope ?? 'chorus_all'))
      : 'none',
    goldId: pairInfo?.id ?? null,
    source: 'local',
  };
  lock.curation = frozenCuration;
  return {
    ...nextLocal,
    primaryScene: lock.primaryScene,
    contrastScene: lock.contrastScene,
    curation: frozenCuration,
  };
};

const hasEndpointInput = (config) => Boolean(
  String(config?.baseUrl ?? '').trim() || PROVIDERS[config?.provider]?.url,
);

const setupSignatureOf = (config) => `${config?.provider ?? ''}|${String(config?.baseUrl ?? '').trim()}|${String(config?.model ?? '').trim()}`;

const createDirector = ({ folium, store, getConfig, retryDelayMs = 350, timeoutMs, prefetchDelayMs = PREFETCH_DELAY_MS }) => {
  const log = folium.log;
  const entries = new Map();
  const liveMounts = new Set();
  const queue = [];
  const activeControllers = new Map();
  let testController = null;
  let prefetchLyricsController = null;
  let working = false;
  let compat = null;
  let usage = null;
  let prefetchTimer = null;
  let disposed = false;
  let setupEpoch = 0;
  let lastLoggedUnconfirmedTarget = '';
  let lastSetupSig = setupSignatureOf(getConfig());

  let circuit = {
    open: false,
    targetKey: '',
    code: '',
    status: null,
    message: '',
    count: 0,
    openedAt: 0,
  };

  const resetCircuit = () => {
    circuit = { open: false, targetKey: '', code: '', status: null, message: '', count: 0, openedAt: 0 };
  };

  const isMainContext = () => folium.env?.context === 'main';

  const keyGate = createKeyBindingGate({
    store,
    getSecret: () => folium.secrets.get('apiKey'),
    hasSecret: () => folium.secrets?.has?.('apiKey'),
    resolveTarget: resolveEndpointTarget,
    isMainContext,
  });
  if (isMainContext()) keyGate.boot().catch(() => {});

  const loadCompat = async () => {
    compat ??= (await store.get('compat')) ?? {};
    return compat;
  };
  const loadUsage = async () => {
    usage ??= (await store.get('usage')) ?? { calls: 0, input: 0, output: 0 };
    return usage;
  };

  const notify = (entry) => {
    for (const listener of entry.listeners) {
      try {
        listener(entry);
      } catch (error) {
        log.warn('导演更新的监听出错', { message: String(error?.message ?? error) });
      }
    }
  };
  const setStatus = (entry, status, error = '') => {
    entry.status = status;
    entry.error = error;
    notify(entry);
  };

  const configured = () => {
    const config = getConfig();
    return Boolean(config.ai && isMainContext() && String(config.model ?? '').trim() && hasEndpointInput(config));
  };

  const cancelPrefetchWork = () => {
    if (prefetchTimer) {
      clearTimeout(prefetchTimer);
      prefetchTimer = null;
    }
    if (prefetchLyricsController) {
      prefetchLyricsController.abort();
      prefetchLyricsController = null;
    }
  };

  const abortAllInFlight = () => {
    cancelPrefetchWork();
    for (const item of queue.splice(0)) item.queued = false;
    for (const [key, controller] of activeControllers.entries()) {
      controller.abort();
      activeControllers.delete(key);
    }
    for (const entry of entries.values()) {
      entry.askSeq = (entry.askSeq ?? 0) + 1;
    }
  };

  /**
   * Single unified authorization & transport choke-point for ALL AI requests.
   * No other module or method reads the host secret store or calls raw host fetch directly.
   */
  const acquireSession = async ({ manual = false, allowWhenAiDisabled = false } = {}) => {
    const config = getConfig();
    if (!isMainContext()) {
      return { ok: false, code: 'not-main-context', message: '导出或预览窗口不发起在线 AI 请求' };
    }
    if (!allowWhenAiDisabled && !config.ai) {
      return { ok: false, code: 'ai-off', message: 'AI 导演已关闭' };
    }
    const decision = await keyGate.authorize(config);
    if (!decision.allowed) {
      return {
        ok: false,
        code: decision.code,
        message: decision.message,
        target: decision.target,
      };
    }
    const targetKey = `${decision.target.targetId}|${config.model}`;
    if (!manual && circuit.open && circuit.targetKey === targetKey) {
      return {
        ok: false,
        code: 'circuit-open',
        message: circuit.message,
        target: decision.target,
      };
    }
    const gatedFetch = createGatedFetch((url, init) => folium.net.fetch(url, init), decision);
    return {
      ok: true,
      config,
      target: decision.target,
      targetKey,
      baseUrl: decision.target.canonicalUrl,
      apiKey: decision.apiKey,
      omitAuth: decision.omitAuth,
      authCode: decision.code,
      fetch: gatedFetch,
    };
  };

  const tripCircuitIfHardFailure = (error, targetKey) => {
    if (!error || isAbortError(error)) return false;
    const shouldTrip = Boolean(error.authFailure || error.quotaFailure || error.code === 'cross-origin-redirect');
    if (!shouldTrip) return false;
    const count = circuit.targetKey === targetKey ? circuit.count + 1 : 1;
    const cleanReason = String(error.message ?? error).slice(0, 150);
    circuit = {
      open: true,
      targetKey,
      code: error.code || 'auth-circuit',
      status: error.status ?? null,
      message: `AI 请求已触发安全熔断暂停（${cleanReason}）：请在设置中修正后运行“测试 AI 连接”恢复`,
      count,
      openedAt: Date.now(),
    };
    cancelPrefetchWork();
    for (const queuedEntry of queue.splice(0)) {
      queuedEntry.queued = false;
      if (!queuedEntry.ai) setStatus(queuedEntry, 'circuit-open', circuit.message);
    }
    return true;
  };

  /* One entry per song and lyric: a new lyric for the same song starts over. */
  const ensure = ({ song, lines, theme, duration }) => {
    const analysis = analyzeLyrics(lines);
    const fingerprint = lyricFingerprint(analysis);
    const key = songKeyOf(song) ?? `lyric:${hashString(fingerprint)}`;
    let entry = entries.get(key);
    if (!entry || entry.fingerprint !== fingerprint) {
      const initialLocal = localDirection({ analysis, song, theme });
      entry = {
        key,
        song,
        analysis,
        fingerprint,
        theme,
        duration,
        local: initialLocal,
        curationLock: createCurationLock(initialLocal),
        ai: null,
        status: 'local',
        error: '',
        listeners: entry?.listeners ?? new Set(),
        loaded: null,
        failedAt: 0,
        queued: false,
        askSeq: 0,
        manualReanalyze: false,
        lastPlayTime: 0,
        audio: null,
        audioState: null,
        audioLoaded: null,
      };
      entries.set(key, entry);
      if (entries.size > 12) {
        for (const [otherKey, other] of entries) {
          if (entries.size <= 12) break;
          if (other !== entry && other.listeners.size === 0 && !other.queued && !activeControllers.has(otherKey)) {
            entries.delete(otherKey);
          }
        }
      }
    } else if (duration > 0) {
      entry.duration = duration;
    }
    return entry;
  };

  const loadStored = (entry) => {
    entry.loaded ??= (async () => {
      setStatus(entry, entry.ai ? entry.status : 'loading');
      try {
        const record = await store.getDirection(entry.key);
        const version = Number(record?.d?.v);
        if (version >= MIN_DIRECTION_VERSION && version <= DIRECTION_VERSION && record.fp === entry.fingerprint) {
          entry.ai = record.d;
          setStatus(entry, 'cached');
          return;
        }
      } catch (error) {
        log.warn('读取导演记忆失败', { message: String(error?.message ?? error) });
      }
      if (!entry.ai) setStatus(entry, 'local');
    })();
    return entry.loaded;
  };

  const applyAudio = (entry, features, state, meta = {}) => {
    const before = entry.audio;
    entry.audio = features;
    entry.audioState = state ?? entry.audioState;
    if (Number.isFinite(meta.time)) entry.lastPlayTime = meta.time;

    const playTime = Number.isFinite(meta.time) ? meta.time : (features?.heard ?? 0);
    const sungParas = (entry.analysis?.paragraphs ?? []).filter((p) => p.kind !== 'credits');
    const playedParas = sungParas.filter((p) => p.start <= playTime + 0.05).length;
    if (entry.curationLock && (playTime >= 18 || playedParas >= 3)) {
      entry.curationLock.stage = 2;
      entry.curationLock.locked = true;
    }

    const locked = (f) => Boolean(f?.bpm) && f.confidence >= 0.4;
    const spreadUnlocked = !entry.curationLock?.contrastScene
      && (features?.loudnessSpread ?? 0) >= 0.25
      && (before?.loudnessSpread ?? 0) < 0.25;
    const moved = meta.initialRestore
      || spreadUnlocked
      || (locked(features) && (!locked(before) || Math.abs(features.bpm - before.bpm) / before.bpm > 0.03));
    if (!moved) return;

    const prevPrimary = entry.local.primaryScene;
    const candidate = localDirection({ analysis: entry.analysis, song: entry.song, theme: entry.theme, audio: features });
    entry.local = advanceCurationLock(entry, candidate, meta);
    if (playTime >= 18 && entry.local.primaryScene !== prevPrimary) {
      entry.curationLock.primaryChangesAfter18s += 1;
    }
    notify(entry);
  };

  /* Loads stored `aud:*` features before first AI prompt dispatch so known BPM/key are never raced. */
  const ensureAudioLoaded = (entry) => {
    entry.audioLoaded ??= store.getAudio(entry.key).then((record) => {
      if (record?.f && !entry.audio) applyAudio(entry, record.f, record.s, { initialRestore: true, time: 0 });
      return record;
    }).catch(() => null);
    return entry.audioLoaded;
  };

  const runQueue = async () => {
    if (working) return;
    working = true;
    try {
      while (queue.length > 0 && !disposed) {
        const entry = queue.shift();
        entry.queued = false;
        if (entry.ai) continue;
        await ask(entry);
      }
    } finally {
      working = false;
      if (queue.length > 0 && !disposed) runQueue();
    }
  };

  const enqueue = (entry, urgent) => {
    if (disposed || entry.ai || entry.queued || !configured()) return;
    const config = getConfig();
    const resolved = resolveEndpointTarget(config);
    if (!entry.manualReanalyze && resolved.ok && circuit.open && circuit.targetKey === `${resolved.targetId}|${config.model}`) {
      setStatus(entry, 'circuit-open', circuit.message);
      return;
    }
    if (!entry.manualReanalyze && Date.now() - entry.failedAt < RETRY_AFTER_MS) return;
    entry.queued = true;
    if (urgent) queue.unshift(entry);
    else queue.push(entry);
    runQueue();
  };

  const executeDirectionWithSession = async ({ analysis, song, theme, duration, audio = null }, session, signal = null) => {
    const { config, baseUrl, apiKey, omitAuth, fetch: gatedFetch } = session;
    // Store compat quirks purely under canonical origin+path (never raw URL with potential query tokens).
    const compatKey = `${baseUrl}|${config.model}`;
    const quirks = await loadCompat();
    const { system, user } = buildPrompt({ analysis, song, theme, duration, audio });
    const method = thinkingMethodFor({ method: config.thinking, provider: config.provider, url: baseUrl, model: config.model });
    const maxTokens = computeMaxTokens(analysis);
    const result = await chatJson({
      fetch: gatedFetch,
      baseUrl,
      apiKey,
      omitAuth,
      model: config.model,
      temperature: config.temperature,
      thinkingFields: THINKING_OFF[method] ?? {},
      system,
      user,
      maxTokens,
      compat: quirks[compatKey],
      retryDelayMs,
      ...(timeoutMs ? { timeoutMs } : {}),
      signal,
    });
    if (signal?.aborted || disposed) throw createLlmError('请求已过期丢弃', { code: 'aborted' });
    quirks[compatKey] = result.compat;
    store.set('compat', quirks).catch(() => {});
    const totals = await loadUsage();
    totals.calls += 1;
    totals.input += result.usage.input;
    totals.output += result.usage.output;
    store.set('usage', totals).catch(() => {});
    return { direction: validateDirection(result.json, analysis), json: result.json, result };
  };

  /** One AI call for one lyric: gated through the unified key-origin firewall. Throws on failure or unconfirmed origin. */
  const requestDirection = async ({ analysis, song, theme, duration, audio = null, signal = null }) => {
    const session = await acquireSession({ manual: true });
    if (!session.ok) {
      throw createLlmError(session.message, { code: session.code, retryable: false });
    }
    return executeDirectionWithSession({ analysis, song, theme, duration, audio }, session, signal);
  };

  const applyBlockedSessionStatus = (entry, session) => {
    if (session.code === 'no-key') {
      setStatus(entry, 'no-key');
      return;
    }
    if (session.code === 'key-unconfirmed') {
      const targetId = session.target?.targetId ?? '';
      if (targetId && lastLoggedUnconfirmedTarget !== targetId) {
        lastLoggedUnconfirmedTarget = targetId;
        log.info('密钥尚未绑定至当前接口来源，等待用户确认或重输密钥，暂用本地导演', { target: session.target?.label });
      }
      setStatus(entry, 'key-unconfirmed', session.message);
      return;
    }
    if (session.code === 'circuit-open') {
      setStatus(entry, 'circuit-open', session.message);
      return;
    }
    if (session.code === 'ai-off' || session.code === 'not-main-context') {
      setStatus(entry, 'off');
      return;
    }
    setStatus(entry, 'error', session.message);
  };

  const ask = async (entry) => {
    const epoch = setupEpoch;
    const seq = (entry.askSeq ?? 0) + 1;
    entry.askSeq = seq;
    const isManual = Boolean(entry.manualReanalyze);

    if (entry.analysis.sung.length === 0) {
      entry.manualReanalyze = false;
      setStatus(entry, 'local');
      return;
    }

    const session = await acquireSession({ manual: isManual });
    if (disposed || epoch !== setupEpoch || entry.askSeq !== seq) return;
    if (!session.ok) {
      entry.manualReanalyze = false;
      applyBlockedSessionStatus(entry, session);
      return;
    }

    await ensureAudioLoaded(entry);
    if (disposed || epoch !== setupEpoch || entry.askSeq !== seq) return;

    const controller = new AbortController();
    const prevController = activeControllers.get(entry.key);
    if (prevController) prevController.abort();
    activeControllers.set(entry.key, controller);
    setStatus(entry, 'asking');

    try {
      const { direction, result } = await executeDirectionWithSession(entry, session, controller.signal);
      if (disposed || epoch !== setupEpoch || entry.askSeq !== seq || controller.signal.aborted) return;
      resetCircuit();
      lastLoggedUnconfirmedTarget = '';
      // Always persist full authoritative v3 direction to disk immediately.
      await store.putDirection(entry.key, entry.fingerprint, direction);
      if (disposed || epoch !== setupEpoch || entry.askSeq !== seq || controller.signal.aborted) return;
      // If a slow relay answered late into playback (>= 20s) without manual reanalyze, avoid a jarring mid-song primary scene swap.
      if (!isManual && entry.lastPlayTime >= 20 && entry.curationLock?.locked) {
        const lockedPrimary = entry.curationLock.primaryScene;
        if (direction.primaryScene !== lockedPrimary) {
          const pair = sanitizeScenePair(lockedPrimary, direction.contrastScene ?? direction.primaryScene, direction);
          entry.ai = { ...direction, primaryScene: pair.primaryScene, contrastScene: pair.contrastScene };
        } else {
          entry.ai = direction;
        }
      } else {
        entry.ai = direction;
      }
      entry.manualReanalyze = false;
      entry.lastCall = {
        ms: result.ms,
        input: result.usage.input,
        output: result.usage.output,
        thought: result.thought,
        salvaged: result.salvaged,
      };
      setStatus(entry, 'ai');
      log.info('AI 导演完成', {
        song: entry.song?.title,
        soul: formatCurationSoul(curateFromDirection(entry.ai, entry.analysis, entry.audio)),
        ms: result.ms,
        tokens: result.usage.input + result.usage.output,
      });
    } catch (error) {
      if (disposed || epoch !== setupEpoch || entry.askSeq !== seq || controller.signal.aborted || isAbortError(error)) {
        if (!entry.ai && entry.status === 'asking') setStatus(entry, 'local');
        return;
      }
      entry.manualReanalyze = false;
      entry.failedAt = Date.now();
      const message = redactSecret(String(error?.message ?? error), session.apiKey).slice(0, 200);
      const tripped = tripCircuitIfHardFailure(error, session.targetKey);
      log.warn('AI 导演失败，继续用本地导演', { song: entry.song?.title, message, circuitOpen: tripped });
      setStatus(entry, tripped ? 'circuit-open' : 'error', tripped ? circuit.message : message);
    } finally {
      if (activeControllers.get(entry.key) === controller) activeControllers.delete(entry.key);
    }
  };

  // ------------------------------------------------------------ the next song

  const nextSong = () => {
    const playback = folium.playback;
    if (typeof playback?.getQueue !== 'function') return null;
    const queueSnapshot = playback.getQueue({ limit: 1 });
    if (queueSnapshot.kind === 'stage' || queueSnapshot.currentIndex < 0 || queueSnapshot.length === 0) return null;
    const loop = playback.getLoopMode?.() ?? 'off';
    if (loop === 'one') return null;
    let index = queueSnapshot.currentIndex + 1;
    if (index >= queueSnapshot.length) {
      if (loop !== 'all') return null;
      index = 0;
    }
    return playback.getQueue({ offset: index, limit: 1 }).items.find((item) => item.index === index)?.song ?? null;
  };

  const prefetch = async () => {
    prefetchTimer = null;
    const epoch = setupEpoch;
    if (disposed || liveMounts.size === 0 || !getConfig().prefetch || !configured()) return;
    if (working || queue.length > 0) {
      schedulePrefetch();
      return;
    }
    // Enforce the exact same unified auth & circuit gate BEFORE fetching lyrics or enqueueing prefetch!
    const session = await acquireSession({ manual: false });
    if (disposed || epoch !== setupEpoch || !session.ok) return;

    const song = nextSong();
    const key = songKeyOf(song);
    if (!song?.ref || !key || entries.get(key)?.ai) return;
    if (typeof folium.omni?.getLyrics !== 'function') return;
    const lyricsController = new AbortController();
    prefetchLyricsController = lyricsController;
    try {
      const stored = await store.getDirection(key);
      const version = Number(stored?.d?.v);
      if (version >= MIN_DIRECTION_VERSION && version <= DIRECTION_VERSION) return;
      const lyrics = await folium.omni.getLyrics(song, { signal: lyricsController.signal });
      if (disposed || epoch !== setupEpoch || lyricsController.signal.aborted || !lyrics?.lines?.length) return;
      const entry = ensure({ song, lines: lyrics.lines, theme: null, duration: 0 });
      await Promise.all([loadStored(entry), ensureAudioLoaded(entry)]);
      if (disposed || epoch !== setupEpoch || lyricsController.signal.aborted) return;
      enqueue(entry, false);
    } catch (error) {
      if (!lyricsController.signal.aborted && !isAbortError(error)) {
        log.info('下一首拿不到歌词，播放时再分析', { message: String(error?.code ?? error?.message ?? error) });
      }
    } finally {
      if (prefetchLyricsController === lyricsController) prefetchLyricsController = null;
    }
  };

  const schedulePrefetch = () => {
    if (prefetchTimer || disposed || circuit.open) return;
    prefetchTimer = setTimeout(() => prefetch(), prefetchDelayMs);
    prefetchTimer?.unref?.();
  };

  // ------------------------------------------------------------ public

  return {
    attach({ song, lines, theme, duration, live }) {
      const entry = ensure({ song, lines, theme, duration });
      const attachEpoch = setupEpoch;
      const handle = {
        get entry() {
          return entry;
        },
        get direction() {
          return entry.ai ?? entry.local;
        },
        get analysis() {
          return entry.analysis;
        },
        onUpdate(listener) {
          entry.listeners.add(listener);
          return () => entry.listeners.delete(listener);
        },
        updateTheme(nextTheme) {
          if (entry.ai || !nextTheme?.description || nextTheme.description === entry.theme?.description) return;
          entry.theme = nextTheme;
          const candidate = localDirection({ analysis: entry.analysis, song: entry.song, theme: nextTheme, audio: entry.audio });
          entry.local = advanceCurationLock(entry, candidate, { time: entry.lastPlayTime });
          notify(entry);
        },
        loadAudio() {
          return ensureAudioLoaded(entry);
        },
        setAudio(features, state, time = null) {
          applyAudio(entry, features, state, { time });
          if (!isMainContext()) return;
          const now = Date.now();
          if (now - (entry.audioSavedAt ?? 0) > 20000) {
            entry.audioSavedAt = now;
            store.putAudio(entry.key, { f: features, s: state }).catch(() => {});
          }
        },
        detach() {
          liveMounts.delete(handle);
          // If no remaining live mount points to this song, drop queued/in-flight auto-analysis so active song wins immediately.
          const stillLive = [...liveMounts].some((h) => h.entry === entry);
          if (!stillLive && !entry.manualReanalyze) {
            const qIdx = queue.indexOf(entry);
            if (qIdx !== -1) {
              queue.splice(qIdx, 1);
              entry.queued = false;
            }
            const ctrl = activeControllers.get(entry.key);
            if (ctrl) {
              entry.askSeq = (entry.askSeq ?? 0) + 1;
              ctrl.abort();
              activeControllers.delete(entry.key);
              if (!entry.ai && entry.status === 'asking') setStatus(entry, 'local');
            }
          }
        },
      };
      if (live) liveMounts.add(handle);
      // Race-free startup: await BOTH stored direction AND stored audio snapshot before enqueueing first-call AI!
      Promise.all([loadStored(entry), live ? ensureAudioLoaded(entry) : Promise.resolve()]).then(() => {
        if (disposed || attachEpoch !== setupEpoch) return;
        if (!live || entry.ai) {
          if (live) schedulePrefetch();
          return;
        }
        if (!configured()) return;
        enqueue(entry, true);
      });
      if (live) {
        const offPrefetch = handle.onUpdate((updated) => {
          if (updated.status === 'ai' || updated.status === 'cached') schedulePrefetch();
        });
        const detach = handle.detach;
        handle.detach = () => {
          offPrefetch();
          detach();
        };
      }
      return handle;
    },

    current() {
      const song = folium.playback?.getState?.().song ?? null;
      const key = songKeyOf(song);
      if (key && entries.has(key)) return entries.get(key);
      if (liveMounts.size > 0) return [...liveMounts][liveMounts.size - 1].entry;
      return null;
    },

    async reanalyze() {
      if (!configured()) return '还没有配置 AI：在 设置 → 模组 → 花笺 里选服务商、填模型和密钥';
      const session = await acquireSession({ manual: true });
      if (!session.ok) return session.message;

      let entry = this.current();
      if (!entry) {
        const song = folium.playback?.getState?.().song ?? null;
        const key = songKeyOf(song);
        if (!song || !key) return '先在播放页用花笺放一首有歌词的歌';
        await store.forget(key);
        if (song.ref && typeof folium.omni?.getLyrics === 'function') {
          try {
            const lyrics = await folium.omni.getLyrics(song);
            if (lyrics?.lines?.length) {
              entry = ensure({ song, lines: lyrics.lines, theme: null, duration: 0 });
              entry.ai = null;
              entry.failedAt = 0;
              entry.manualReanalyze = true;
              await ensureAudioLoaded(entry);
              enqueue(entry, true);
              return `AI 正在后台重新分析《${song.title ?? '当前歌曲'}》，几秒后点“AI 怎么理解这首歌”或切回播放页即可看到`;
            }
          } catch {
            // Fall through to cache-cleared message below.
          }
        }
        return `已清除《${song.title ?? '当前歌曲'}》的旧缓存；切回播放页选中“花笺”歌词模式后会自动用新模型重新分析`;
      }
      const prevCtrl = activeControllers.get(entry.key);
      if (prevCtrl) prevCtrl.abort();
      await store.forget(entry.key);
      entry.askSeq = (entry.askSeq ?? 0) + 1;
      entry.ai = null;
      entry.failedAt = 0;
      entry.manualReanalyze = true;
      notify(entry);
      enqueue(entry, true);
      return 'AI 正在重新读这首歌，几秒后画面会跟着变';
    },

    async describe() {
      const format = (head, d, analysis = null, audio = null, song = null) => {
        const curation = curateFromDirection(d, analysis, audio, { song });
        const soul = formatCurationSoul(curation);
        const headWithSoul = soul ? `${head} · 灵魂：${soul}` : head;
        const motifNames = { celestial: '星月', botanical: '花木', geometric: '几何', editorial: '取景' };
        const motif = d.motif && motifNames[d.motif] ? ` · 意象 ${motifNames[d.motif]}` : '';
        const mood = `明暗 ${d.valence.toFixed(2)} · 能量 ${d.energy.toFixed(2)} · 冷暖 ${d.warmth.toFixed(2)}${motif}`;
        return [headWithSoul, d.summary, d.moodArc, mood].filter(Boolean).join('\n');
      };
      const entry = this.current();
      if (entry) {
        const d = entry.ai ?? entry.local;
        const baseStatus = entry.status === 'cached' && d.v && d.v < 3
          ? `AI 导演（记忆 v${d.v} · 智能定调）`
          : (STATUS_TEXT[entry.status] ?? entry.status);
        const errLimit = entry.status === 'key-unconfirmed' ? 140 : 80;
        const head = `${baseStatus}${entry.error ? `（${entry.error.slice(0, errLimit)}）` : ''}`;
        return format(head, d, entry.analysis, entry.audio, entry.song);
      }
      const song = folium.playback?.getState?.().song ?? null;
      const key = songKeyOf(song);
      if (key) {
        const [stored, storedAud] = await Promise.all([store.getDirection(key), store.getAudio(key)]);
        if (stored?.d && Number.isFinite(stored.d.valence) && Number.isFinite(stored.d.energy)) {
          const verTag = stored.d.v && stored.d.v < 3 ? `记忆 v${stored.d.v} · 智能定调` : '记忆';
          return format(`AI 导演（${verTag} · ${song.title ?? '当前歌曲'}）`, stored.d, null, storedAud?.f ?? null, song);
        }
      }
      return '还没有用花笺放过这首歌（请切回播放页并选择“花笺”歌词样式）';
    },

    async testConnection() {
      if (testController) testController.abort();
      const controller = new AbortController();
      testController = controller;
      try {
        const session = await acquireSession({ manual: true, allowWhenAiDisabled: true });
        if (!session.ok) {
          return {
            blocked: true,
            code: session.code,
            authMode: 'blocked',
            models: null,
            modelsError: session.message,
            modelListed: null,
            chat: null,
            chatError: session.message,
            diagnostics: null,
          };
        }
        const { config, baseUrl, apiKey, omitAuth, authCode, fetch: gatedFetch } = session;
        const quirks = await loadCompat();
        const compatKey = `${baseUrl}|${config.model}`;
        const method = thinkingMethodFor({ method: config.thinking, provider: config.provider, url: baseUrl, model: config.model });
        const report = await testConnection({
          fetch: gatedFetch,
          baseUrl,
          apiKey,
          omitAuth,
          model: config.model,
          thinkingFields: THINKING_OFF[method] ?? {},
          compat: quirks[compatKey],
          ...(timeoutMs ? { timeoutMs } : {}),
          signal: controller.signal,
        });
        report.blocked = false;
        report.authMode = authCode;
        const healthy = !report.chatError && (Boolean(report.chat) || (!config.model && Array.isArray(report.models)));
        if (healthy) {
          if (report.chat?.compat) {
            quirks[compatKey] = report.chat.compat;
            store.set('compat', quirks).catch(() => {});
          }
          const wasCircuitOpen = circuit.open;
          resetCircuit();
          if (wasCircuitOpen && config.ai) {
            for (const entry of entries.values()) entry.failedAt = 0;
            for (const handle of liveMounts) enqueue(handle.entry, true);
          }
        }
        return report;
      } finally {
        if (testController === controller) testController = null;
      }
    },

    async confirmKeyOrigin() {
      const res = await keyGate.confirmCurrentTarget(getConfig());
      if (res.ok) {
        resetCircuit();
        lastLoggedUnconfirmedTarget = '';
        await this.onSetupChanged({ reason: 'confirm' });
      }
      return res;
    },

    getAuthStatus() {
      return keyGate.authorize(getConfig());
    },

    getCircuitState() {
      return { ...circuit };
    },

    requestDirection,
    configured,

    async usage() {
      return { ...(await loadUsage()), songs: await store.count() };
    },

    async onSetupChanged({ reason = 'settings' } = {}) {
      setupEpoch += 1;
      const myEpoch = setupEpoch;
      abortAllInFlight();
      if (testController) {
        testController.abort();
        testController = null;
      }

      const config = getConfig();
      if (!isMainContext()) {
        return {
          allowed: false,
          code: 'not-main-context',
          apiKey: null,
          omitAuth: true,
          target: resolveEndpointTarget(config),
          message: '导出或预览窗口不发起在线 AI 请求',
        };
      }
      const nextSig = setupSignatureOf(config);
      if (reason === 'secret' || reason === 'confirm' || nextSig !== lastSetupSig) {
        resetCircuit();
      }
      lastSetupSig = nextSig;

      const decision = reason === 'secret'
        ? await keyGate.bindSavedSecret(config)
        : await keyGate.authorize(config, { clearSessionAwaiting: reason === 'untrusted-settings' });
      if (disposed || myEpoch !== setupEpoch) return decision;

      if (!config.ai) {
        for (const handle of liveMounts) {
          if (!handle.entry.ai) setStatus(handle.entry, 'off');
        }
        return decision;
      }

      if (!decision.allowed) {
        for (const handle of liveMounts) {
          if (!handle.entry.ai) {
            applyBlockedSessionStatus(handle.entry, { code: decision.code, message: decision.message, target: decision.target });
          }
        }
        return decision;
      }

      for (const entry of entries.values()) entry.failedAt = 0;
      if (configured()) {
        for (const handle of liveMounts) enqueue(handle.entry, true);
        if ([...liveMounts].every((h) => Boolean(h.entry.ai))) schedulePrefetch();
      }
      return decision;
    },

    dispose() {
      disposed = true;
      setupEpoch += 1;
      abortAllInFlight();
      if (testController) {
        testController.abort();
        testController = null;
      }
    },
  };
};

const CONFIRM_COOLDOWN_MS = 150;

/**
 * Wires `settingsSections.onChange`, `secrets.subscribe`, the one-shot `confirmKeyOrigin` confirmation switch
 * (with startup reset, single-field `false -> true` edge verification, and `> 150ms` post-target-change cooldown),
 * and all AI commands onto a `director` instance.
 */
const wireAiControlPlane = ({ folium, section, getConfig, director, command }) => {
  if (folium.env?.context !== 'main') {
    return () => {
      director.dispose();
    };
  }
  let resettingConfirmToggle = false;
  const bootValues = { ...(section.settings.get() ?? {}) };
  if (bootValues.confirmKeyOrigin === true) {
    resettingConfirmToggle = true;
    try {
      section.settings.set?.({ confirmKeyOrigin: false });
    } finally {
      resettingConfirmToggle = false;
    }
    bootValues.confirmKeyOrigin = false;
  }
  let prevValues = { ...bootValues, confirmKeyOrigin: false };
  let lastTargetId = (() => {
    const initial = resolveEndpointTarget(getConfig());
    return initial.ok ? initial.targetId : `invalid:${getConfig().provider}|${getConfig().baseUrl}`;
  })();
  let lastTargetChangedAt = -Infinity;

  const offSettings = section.settings.onChange(() => {
    if (resettingConfirmToggle) return;
    const rawValues = { ...(section.settings.get() ?? {}) };
    const prevSnapshot = prevValues;
    const cfg = getConfig();
    const nextTarget = resolveEndpointTarget(cfg);
    const nextTargetId = nextTarget.ok ? nextTarget.targetId : `invalid:${cfg.provider}|${cfg.baseUrl}`;
    const targetChanged = nextTargetId !== lastTargetId;
    const now = performance.now();
    if (targetChanged) {
      lastTargetId = nextTargetId;
      lastTargetChangedAt = now;
    }

    const wasConfirmTrue = prevSnapshot.confirmKeyOrigin === true;
    const isConfirmTrue = rawValues.confirmKeyOrigin === true;
    const allKeys = new Set([...Object.keys(prevSnapshot), ...Object.keys(rawValues)]);
    let changedOtherCount = 0;
    for (const k of allKeys) {
      if (k === 'confirmKeyOrigin') continue;
      if (rawValues[k] !== prevSnapshot[k]) {
        changedOtherCount += 1;
      }
    }
    const otherFieldChanged = changedOtherCount > 0;

    if (isConfirmTrue) {
      resettingConfirmToggle = true;
      try {
        section.settings.set?.({ confirmKeyOrigin: false });
      } finally {
        resettingConfirmToggle = false;
      }
      prevValues = { ...rawValues, confirmKeyOrigin: false };

      const withinCooldown = now - lastTargetChangedAt <= CONFIRM_COOLDOWN_MS;
      const validHumanConfirm = !wasConfirmTrue && !targetChanged && !otherFieldChanged && !withinCooldown;

      // Reject batch config imports, startup residual toggles, or sequential per-key writes within 150ms of a target change.
      if (!validHumanConfirm) {
        director.onSetupChanged({ reason: 'untrusted-settings' }).then((decision) => {
          if (decision?.code === 'key-unconfirmed') {
            folium.ui?.toast?.('检测到接口来源或多项配置连续变更，已忽略自动确认；请核对接口地址后再次点击“确认将当前密钥用于新接口”', { type: 'info', durationMs: 5200 });
          }
        }).catch(() => {});
        return;
      }
      director.confirmKeyOrigin().then((res) => {
        folium.ui?.toast?.(res.message, { type: res.ok ? 'success' : 'info', durationMs: 4200 });
      }).catch(() => {});
      return;
    }

    prevValues = { ...rawValues, confirmKeyOrigin: false };
    const changeReason = changedOtherCount > 1 ? 'untrusted-settings' : 'settings';
    director.onSetupChanged({ reason: changeReason }).then((decision) => {
      if (targetChanged && cfg.ai && decision?.code === 'key-unconfirmed') {
        folium.ui?.toast?.(decision.message, { type: 'info', durationMs: 5200 });
      }
    }).catch(() => {});
  });

  const offSecrets = folium.secrets?.subscribe?.((key) => {
    if (key === 'apiKey') {
      director.onSetupChanged({ reason: 'secret' }).catch(() => {});
    }
  });

  command('test', '花笺：测试 AI 连接', 'Huajian: test AI connection', async () => {
    const report = await director.testConnection();
    if (report.blocked) {
      return `已暂停连接：${report.chatError || report.modelsError}`;
    }
    const authTag = report.authMode === 'local-no-auth' ? '（本机免密直连，未发送授权头）' : '';
    if (report.chatError) {
      const sample = report.models?.length ? `；可用模型示例：${report.models.slice(0, 6).join(', ')}` : '';
      return `连接失败：${report.chatError}${report.modelListed === false ? sample : ''}`;
    }
    if (!report.chat) {
      if (report.modelsError) return `获取模型失败：${report.modelsError}`;
      const sample = report.models?.length ? `（示例：${report.models.slice(0, 6).join(', ')}）` : '';
      return `连接正常${authTag}，可用模型 ${report.models?.length ?? 0} 个${sample}，请在设置里填模型名`;
    }
    const jsonStatus = report.chat.directJson ? 'JSON 一次直通' : 'JSON 平衡栈提取正常';
    const thinkStatus = report.chat.thought ? '，但模型仍在“思考”（建议在设置里切换关闭思考方式）' : '，思考已关闭';
    return `连接正常${authTag}：${report.chat.ms} ms · ${jsonStatus}${thinkStatus}`;
  }, ['测试', '连接']);

  command('confirm-key', '花笺：确认将当前密钥用于新接口', 'Huajian: confirm current API key for new endpoint', async () => {
    const res = await director.confirmKeyOrigin();
    return res.message;
  }, ['确认', '密钥', '绑定', '接口']);

  command('reanalyze', '花笺：让 AI 重新分析这首歌', 'Huajian: re-analyse this song', () => director.reanalyze(), ['重新', '分析']);
  command('describe', '花笺：AI 怎么理解这首歌', 'Huajian: how the AI reads this song', () => director.describe(), ['理解', '情绪']);
  command('usage', '花笺：AI 用量', 'Huajian: AI usage', async () => {
    const usageTotals = await director.usage();
    return `已分析 ${usageTotals.calls} 次，记住 ${usageTotals.songs} 首；累计 ${usageTotals.input} 输入 / ${usageTotals.output} 输出 token`;
  }, ['用量', '花费']);

  return () => {
    offSettings?.();
    offSecrets?.();
    director.dispose();
  };
};
return { computeMaxTokens, STATUS_TEXT, advanceCurationLock, createDirector, wireAiControlPlane };
})();

// ---- src/fusion.mjs
const __fusion = (() => {
// Five-Scene Official Fusion Engine (五大官方场景基因融合引擎 · 60fps 零拐点纯白名单版):
// 1. hanabi  (花火) — Joyful / Summer climax: pure vertical ascendFlow (dx=0) + same-handedness 20°–30° relay spin + launchCurve inertia + bloomBurst.
// 2. lumiere (绘光) — Ethereal / Stage lyrical: pure central optical focusPull (dx=0, dy=0) + sweeping stage beam + lightsOut dimming + cosine breath.
// 3. metaphor(隐喻) — Dramatic / Rock / Dense Rap: single-curve silkOut opticalSnap + pre-baked inkFlood curtain + scientific figures + septic fumeFlightBridge.
// 4. diorama (镜台) — 2.5D Epic Spatial Corridor: pure center Z-perspective corridorPush (x3=0) & Y+Z corridorCrane + inverse Z portal parallax.
// 5. nebbia  (雾笺) — Sad / Rainy Night Ballad: in-place zero-drift mistDissolve & warmBreath window mist absorption + dual critically-damped nebbiaSpot columns.

const { clamp, easeSeptic, lerp, smootherstep, smoothstep } = __motion;
const { createRandom, hashString } = __random;
const { resolveParagraphScene, sanitizeScenePair } = __curator;

const FUSION_SCENES = ['hanabi', 'lumiere', 'metaphor', 'diorama', 'nebbia'];
const FUSION_STYLES = ['auto', ...FUSION_SCENES];
const FUSION_SCENE_NAMES = {
  hanabi: '花火',
  lumiere: '绘光',
  metaphor: '隐喻',
  diorama: '镜台',
  nebbia: '雾笺',
};

const normalizeFusionStyle = (value) => (FUSION_SCENES.includes(value) ? value : 'auto');

/**
 * Strictly sealed 5-scene certified transition whitelists.
 * Zero whipIn/Out, zero panIn/Out, zero wipe, zero bankTurn/flyby lateral drag, zero stepped stutter, zero corner shrink.
 */
const FUSION_POOLS = {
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
const CERTIFIED_TRANS_SPECS = {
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

const CONTAINER_OWNED_OUTS = new Set([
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

const OUT_DURATION_BY_KIND = {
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

const DIORAMA_MOVES = ['corridorPush', 'corridorCrane'];
const METAPHOR_FIGURES = ['orbit', 'starmap', 'lattice', 'feynman'];
const DIORAMA_FOCAL = 620;

/**
 * Clean One-Song-One-Soul 5-Scene Router Adapter:
 * Delegates strictly to the song-level `curation` (`primaryScene` + optional Gold Pair `contrastScene`),
 * completely eradicating `previousFusion` ping-pong alternation and `energy >= 0.64 -> metaphor` contamination.
 */
const resolveFusionScene = ({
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
const planFusionTimeline = ({ paragraphs, shots, seed = 1, calm = false }) => {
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
const resolveOverviewFlightBridge = ({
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
const sampleOverviewFlight = ({ fromX, fromY, fromScale = 1.02, targetX, targetY, targetScale = 1.02, bridge, p }) => {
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
const projectDiorama25D = ({ y3 = 0, z3 = 0, focal = DIORAMA_FOCAL }) => {
  const safeDenom = Math.max(focal * 0.2, focal + z3);
  const scale = focal / safeDenom;
  return {
    dx: 0,
    dy: y3 * scale,
    scale,
  };
};

/** Creates a critically-damped Nebbia dual-spotlight tracker (`nebbiaSpot.ts` exact spring ODE). */
const createNebbiaSpotState = () => ({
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
const stepNebbiaSpot = (state, { targetX = 0, targetY = 0, targetR = 48, active = false, dt = 0, snap = false }) => {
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
const resolveHanabiBloom = ({ paragraph, plan, pulse = 0 }) => {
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
const resolveMetaphorFigureAnchor = ({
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

const sampleFloodWaveAlpha = (u, v) => {
  const { inU, inV } = computeFloodEnvelopeUV(u, v);
  return clamp(inU * inV);
};

/**
 * Band-pass wave-ridge shimmer mask peaking strictly along the advancing & receding wave fronts (`inU ~ 0.5`)
 * with zero lateral `inV` side-rim glow, exact `0` on all 4 outer borders, and `0` inside the `1.0` core.
 */
const sampleFloodCrestAlpha = (u, v) => {
  const { inU, inV } = computeFloodEnvelopeUV(u, v);
  if (inU <= 0.015 || inU >= 0.975 || inV <= 0.01) return 0;
  return clamp(Math.pow(4 * inU * (1 - inU), 1.75) * inV * inV);
};

/**
 * Places Hanabi firework shell burst coordinates strictly in open sky / lateral negative space,
 * repelling the central lyric bounding box (`x in [0.27..0.73], y in [0.19..0.82]`).
 */
const pickFireworkSkyAnchor = (r1, r2, slot = 0) => {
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
return { FUSION_SCENES, FUSION_STYLES, FUSION_SCENE_NAMES, normalizeFusionStyle, FUSION_POOLS, CERTIFIED_TRANS_SPECS, CONTAINER_OWNED_OUTS, OUT_DURATION_BY_KIND, DIORAMA_MOVES, METAPHOR_FIGURES, DIORAMA_FOCAL, resolveFusionScene, planFusionTimeline, resolveOverviewFlightBridge, sampleOverviewFlight, projectDiorama25D, createNebbiaSpotState, stepNebbiaSpot, resolveHanabiBloom, resolveMetaphorFigureAnchor, sampleFloodWaveAlpha, sampleFloodCrestAlpha, pickFireworkSkyAnchor };
})();

// ---- src/kinetic.mjs
const __kinetic = (() => {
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

const { boldLaunch, bump, clamp, cosineBell, damp, easeInCubic, easeInOutCubic, easeOutCubic, easeOutExpo, easeOutQuart, easeSeptic, easeShutter, easeSwing, launchCurve, lerp, progress, shimmerWave, silkOut, silkSlam, smootherstep, smoothstep, softReveal } = __motion;
const { hash01 } = __random;
const { CERTIFIED_TRANS_SPECS, CONTAINER_OWNED_OUTS, DIORAMA_FOCAL, projectDiorama25D, resolveOverviewFlightBridge, sampleOverviewFlight } = __fusion;

const isSnapLockIn = (transIn) => transIn === 'razorSnapIn' || transIn === 'opticalSnapIn' || transIn === 'shutterBlackoutIn';

const sat = (x) => clamp(x);
const easeInQuad = (t) => t * t;

const FAST_STYLES = ['auto', 'shutter', 'silk'];
const normalizeFastStyle = (value) => (value === 'shutter' || value === 'silk' ? value : 'auto');

/**
 * Resolves which fast-song engine ('shutter' | 'silk' | null) drives a passage:
 * - `calm` songs and `gentle` (静) / `lyrical` (抒) slow passages ALWAYS return `null`.
 * - `'shutter'`: all fast passages (`dramatic` 烈 & `punchy` 燃) route to Montage Shutter (Engine B v2).
 * - `'silk'`: all fast passages (`dramatic` 烈 & `punchy` 燃) route to Anamorphic Silk (Engine A v2).
 * - `'auto'`: `dramatic` (烈) or dense rap `world` (浮名) passages route to `'shutter'`;
 *   melodic `punchy` (燃, non-`world`) passages route to `'silk'`.
 */
const resolveFastEngine = ({ calm = false, temperament, layout = null, pace = null, fastStyle = 'auto' } = {}) => {
  if (calm || (temperament !== 'dramatic' && temperament !== 'punchy')) return null;
  const style = normalizeFastStyle(fastStyle);
  if (style === 'shutter') return 'shutter';
  if (style === 'silk') return 'silk';
  if (temperament === 'dramatic' || layout === 'world' || pace === 'rap') return 'shutter';
  return 'silk';
};

const shotEngineOf = (shot) => {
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
const isShutterShot = (shot) => shotEngineOf(shot) === 'shutter';
/** Whether a shot runs in Engine A v2 (Anamorphic Silk). */
const isSilkShot = (shot) => shotEngineOf(shot) === 'silk';

const blank = () => ({ dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, skew: 0, alpha: 1, glow: 0, blur: 0, rgb: 0, scramble: 0, ghost: 0, tint: 0 });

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
const ENTER = {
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
const SING = {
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
const EXIT = {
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
const ranks = (order, count, seed) => {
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
const orderFor = () => 'forward';

/** Seconds between ranks, fitted so the last character lands within `window` seconds. */
const fitStagger = (enter, maxRank, preferred, window) => {
  const duration = ENTER[enter]?.dur ?? 0.5;
  if (maxRank <= 0) return { stagger: 0, duration };
  const room = Math.max(0.02, window - duration);
  return { stagger: Math.min(preferred, room / maxRank), duration };
};

const SHUTTER_TEMPERAMENTS = {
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

const SILK_TEMPERAMENTS = {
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
const TEMPERAMENTS = {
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
const CALM = {
  enter: ['fade', 'ink', 'drift', 'fade'],
  sing: ['glow', 'breath'],
  exit: ['fade', 'driftUp', 'fade'],
};

/** Resolves the motion pools for a paragraph/shot given its temperament, resolved fastEngine and calm flag. */
const poolsFor = ({ temperament, fastEngine = null, calm = false }) => {
  const base = TEMPERAMENTS[temperament] ?? TEMPERAMENTS.lyrical;
  if (calm) return { ...base, ...CALM };
  if (fastEngine === 'shutter') return SHUTTER_TEMPERAMENTS[temperament] ?? SHUTTER_TEMPERAMENTS.dramatic;
  if (fastEngine === 'silk') return SILK_TEMPERAMENTS[temperament] ?? SILK_TEMPERAMENTS.punchy;
  return base;
};

/** The temperament of a passage from its energy and the song's brightness. */
const temperamentOf = (energy, valence) => {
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
const computePieceMotion = (shot, piece, t, out) => {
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
const stepDollyBreath = (state, { onset = 0, beatGain = 0, dt = 0 }) => {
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
const stageFloatAt = (t, { W, H, seed = 0, motion = 1, driftScale = 1 }) => {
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
const computeStageCamera = ({ t, W, H, seed = 0, energy = 0.4, motion = 1, driftScale = 1, dolly = 0 }) => {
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
const computeShotCameraPose = ({ shot, exitEnd, lineInfo, safe, t, W, H }) => {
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
const worldEdgeMask = ({ localY, glyphSize = 0, rootY, rootScaleY = 1, H, safeTop, safeBottom }) => {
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
const glowDensityScaleFor = ({ layout, lineChars = 1, pieceChars = 1 }) => {
  if (layout === 'world' || lineChars >= 8) return 0.48;
  if (lineChars >= 6) return 0.52;
  if (lineChars >= 5 || pieceChars >= 3) return 0.55;
  return 0.82;
};

/**
 * Soft mist opacity reveal duration (seconds), decoupled from geometric lock duration so
 * fast Montage Shutter shots still lock XY dead-still before vocal start while misting in smoothly.
 */
const revealDurationFor = (shot, enterDur = 0.6, timeScale = 1) => {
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
const computeGlyphOpticalState = ({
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
const sampleGlyphPose = ({ shot, glyph, piece, wordMeta = null, daylight = false, transparent = false, edgeFade = 1, transBlur = 0, t, motion = 1 }) => {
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

const resetTransform = reset;
return { isSnapLockIn, FAST_STYLES, normalizeFastStyle, resolveFastEngine, shotEngineOf, isShutterShot, isSilkShot, blank, ENTER, SING, EXIT, ranks, orderFor, fitStagger, SHUTTER_TEMPERAMENTS, SILK_TEMPERAMENTS, TEMPERAMENTS, CALM, poolsFor, temperamentOf, computePieceMotion, stepDollyBreath, stageFloatAt, computeStageCamera, computeShotCameraPose, worldEdgeMask, glowDensityScaleFor, revealDurationFor, computeGlyphOpticalState, sampleGlyphPose, resetTransform };
})();

// ---- src/emblems.mjs
const __emblems = (() => {
// Line-art emblems drawn as delicate watermark figures behind a shot's main
// word, after the geometric figures of Folia's 商籁 (sonnet): dials, orbits,
// hexagons, a radar, a viewfinder, moon phases, a mandala, a constellation.
// Refined to crisp hairline weights (0.8–1.8 px) so they frame the typography
// without ever competing with it.

const { hash01 } = __random;

const TAU = Math.PI * 2;

/* A closed polyline through points [[x, y], ...]. */
const loop = (g, points) => {
  g.moveTo(points[0][0], points[0][1]);
  for (let k = 1; k < points.length; k += 1) g.lineTo(points[k][0], points[k][1]);
  g.lineTo(points[0][0], points[0][1]);
};
const polygon = (cx, cy, r, sides, turn = 0) => Array.from({ length: sides }, (_, k) => [cx + r * Math.sin((k / sides) * TAU + turn), cy - r * Math.cos((k / sides) * TAU + turn)]);
const ellipse = (rx, ry, tilt, n = 72) => Array.from({ length: n }, (_, k) => {
  const a = (k / n) * TAU;
  const x = Math.cos(a) * rx;
  const y = Math.sin(a) * ry;
  return [x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)];
});
const line = (g, x1, y1, x2, y2) => g.moveTo(x1, y1).lineTo(x2, y2);
const W = 0xffffff;

const EMBLEMS = {
  /* A dial: a slender double ring and fine radial ticks. */
  dial(g, r) {
    g.circle(0, 0, r).stroke({ color: W, width: 1.6, alpha: 0.72 });
    g.circle(0, 0, r * 0.96).stroke({ color: W, width: 0.85, alpha: 0.4 });
    for (let k = 0; k < 36; k += 1) {
      const a = (k / 36) * TAU;
      const inner = r * (k % 3 === 0 ? 0.78 : 0.86);
      line(g, Math.cos(a) * inner, Math.sin(a) * inner, Math.cos(a) * r * 0.92, Math.sin(a) * r * 0.92);
    }
    g.stroke({ color: W, width: 0.85, alpha: 0.34 });
  },
  /* Nested diamonds on a fine cross. */
  diamond(g, r) {
    loop(g, polygon(0, 0, r, 4));
    g.stroke({ color: W, width: 1.6, alpha: 0.72 });
    loop(g, polygon(0, 0, r * 0.94, 4));
    g.stroke({ color: W, width: 0.85, alpha: 0.38 });
    loop(g, polygon(0, 0, r * 0.44, 4));
    g.stroke({ color: W, width: 0.9, alpha: 0.48 });
    line(g, -r * 1.18, 0, r * 1.18, 0);
    line(g, 0, -r * 1.18, 0, r * 1.18);
    g.stroke({ color: W, width: 0.8, alpha: 0.28 });
  },
  /* A hexagon with an inner hexagon and slender spokes. */
  hexagon(g, r) {
    loop(g, polygon(0, 0, r, 6));
    g.stroke({ color: W, width: 1.6, alpha: 0.72 });
    loop(g, polygon(0, 0, r * 0.94, 6));
    g.stroke({ color: W, width: 0.85, alpha: 0.38 });
    loop(g, polygon(0, 0, r * 0.42, 6));
    g.stroke({ color: W, width: 0.85, alpha: 0.45 });
    for (let k = 0; k < 6; k += 1) {
      const a = (k / 6) * TAU + Math.PI / 6;
      line(g, Math.cos(a) * r * 0.38, Math.sin(a) * r * 0.38, Math.cos(a) * r * 0.86, Math.sin(a) * r * 0.86);
    }
    g.stroke({ color: W, width: 1.0, alpha: 0.35 });
  },
  /* Two delicate celestial orbits offset by 42°, with two micro-star nodes. */
  atom(g, r) {
    const tilts = [-0.36, 0.37];
    tilts.forEach((tilt, k) => {
      loop(g, ellipse(r * (k === 0 ? 1 : 0.92), r * (k === 0 ? 0.26 : 0.22), tilt));
      g.stroke({ color: W, width: 1.15, alpha: k === 0 ? 0.58 : 0.42 });
    });
    g.circle(0, 0, r * 0.14).stroke({ color: W, width: 0.85, alpha: 0.32 });
    g.circle(Math.cos(-0.36) * r, Math.sin(-0.36) * r, r * 0.022).fill({ color: W, alpha: 0.72 });
    g.circle(-Math.cos(0.37) * r * 0.92, -Math.sin(0.37) * r * 0.92, r * 0.018).fill({ color: W, alpha: 0.6 });
  },
  /* A ringed planet with a small moon. */
  planet(g, r) {
    g.circle(0, 0, r * 0.36).fill({ color: W, alpha: 0.05 }).stroke({ color: W, width: 1.35, alpha: 0.68 });
    loop(g, ellipse(r * 0.95, r * 0.22, -0.4));
    g.stroke({ color: W, width: 1.6, alpha: 0.52 });
    loop(g, ellipse(r * 1.07, r * 0.26, -0.4));
    g.stroke({ color: W, width: 0.85, alpha: 0.3 });
    g.circle(0, 0, r * 1.14).stroke({ color: W, width: 0.8, alpha: 0.18 });
    g.circle(Math.cos(0.8) * r * 1.14, Math.sin(0.8) * r * 1.14, r * 0.026).fill({ color: W, alpha: 0.65 });
  },
  /* A radar: rings, a fine crosshair, a swept sector and a scale of ticks. */
  radar(g, r, seed) {
    for (let k = 1; k <= 5; k += 1) g.circle(0, 0, r * 0.19 * k).stroke({ color: W, width: k === 5 ? 1.3 : 0.85, alpha: 0.18 + (k % 3) * 0.07 });
    line(g, -r * 1.08, 0, r * 1.08, 0);
    line(g, 0, -r * 1.08, 0, r * 1.08);
    g.stroke({ color: W, width: 0.85, alpha: 0.34 });
    const from = hash01(seed, 3) * TAU;
    g.moveTo(0, 0).arc(0, 0, r * 0.95, from, from + Math.PI / 4).lineTo(0, 0).fill({ color: W, alpha: 0.06 }).stroke({ color: W, width: 1.1, alpha: 0.45 });
    for (let k = 0; k < 72; k += 1) {
      const a = (k / 72) * TAU;
      const reach = k % 18 === 0 ? 0.1 : k % 6 === 0 ? 0.055 : 0.028;
      line(g, Math.cos(a) * r, Math.sin(a) * r, Math.cos(a) * r * (1 + reach), Math.sin(a) * r * (1 + reach));
    }
    g.stroke({ color: W, width: 0.8, alpha: 0.35 });
  },
  /* A viewfinder: crisp corner brackets with fine rulers. */
  viewfinder(g, r) {
    const w = r * 1.2;
    const h = r * 0.8;
    const arm = r * 0.2;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      g.moveTo(sx * w, sy * h - sy * arm).lineTo(sx * w, sy * h).lineTo(sx * w - sx * arm, sy * h);
    }
    g.stroke({ color: W, width: 1.5, alpha: 0.68 });
    for (let x = -w + r * 0.12; x < w - r * 0.1; x += r * 0.12) {
      const long = Math.round((x + w) / (r * 0.12)) % 5 === 0;
      line(g, x, -h, x, -h - r * (long ? 0.055 : 0.028));
      line(g, x, h, x, h + r * (long ? 0.055 : 0.028));
    }
    g.stroke({ color: W, width: 0.8, alpha: 0.38 });
    g.circle(0, 0, r * 0.09).stroke({ color: W, width: 1.0, alpha: 0.36 });
    line(g, -r * 0.14, 0, r * 0.14, 0);
    line(g, 0, -r * 0.14, 0, r * 0.14);
    g.stroke({ color: W, width: 0.8, alpha: 0.34 });
  },
  /* Concentric orbits with delicate beads. */
  orbits(g, r, seed) {
    for (let k = 1; k <= 5; k += 1) {
      const radius = r * 0.2 * k;
      g.circle(0, 0, radius).stroke({ color: W, width: k === 5 ? 1.4 : 0.85, alpha: k === 5 ? 0.55 : 0.24 });
      const a = hash01(seed, k, 5) * TAU;
      g.circle(Math.cos(a) * radius, Math.sin(a) * radius, r * (0.014 + 0.008 * (k % 2))).fill({ color: W, alpha: 0.68 });
    }
  },
  /* Moon phases on a ring around a crescent. */
  phases(g, r) {
    const big = r * 0.4;
    g.moveTo(0, -big).arc(0, 0, big, -Math.PI / 2, Math.PI / 2).quadraticCurveTo(-big * 0.45, 0, 0, -big).fill({ color: W, alpha: 0.42 });
    g.circle(0, 0, big).stroke({ color: W, width: 0.9, alpha: 0.3 });
    g.circle(0, 0, r).stroke({ color: W, width: 0.85, alpha: 0.22 });
    for (let k = 0; k < 8; k += 1) {
      const a = (k / 8) * TAU - Math.PI / 2;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      const s = r * 0.048;
      g.circle(x, y, s).stroke({ color: W, width: 0.85, alpha: 0.45 });
      if (k === 4) g.circle(x, y, s * 0.78).fill({ color: W, alpha: 0.65 });
      else if (k !== 0) g.moveTo(x, y - s * 0.78).arc(x, y, s * 0.78, -Math.PI / 2, Math.PI / 2, k > 4).lineTo(x, y - s * 0.78).fill({ color: W, alpha: 0.45 });
    }
  },
  /* A mandala of petals in three hairline rings. */
  petals(g, r) {
    for (let ring = 0; ring < 3; ring += 1) {
      const count = 8 + ring * 4;
      const reach = r * (1 - ring * 0.22);
      const width = 0.28 - ring * 0.05;
      for (let k = 0; k < count; k += 1) {
        const a = (k / count) * TAU + (Math.PI / count) * ring;
        const tip = [Math.cos(a) * reach, Math.sin(a) * reach];
        const c1 = [Math.cos(a - width) * reach * 0.5, Math.sin(a - width) * reach * 0.5];
        const c2 = [Math.cos(a + width) * reach * 0.5, Math.sin(a + width) * reach * 0.5];
        g.moveTo(0, 0).quadraticCurveTo(c1[0], c1[1], tip[0], tip[1]).quadraticCurveTo(c2[0], c2[1], 0, 0);
      }
      g.stroke({ color: W, width: 0.9, alpha: 0.58 - ring * 0.14 });
    }
    g.circle(0, 0, r * 0.065).stroke({ color: W, width: 1.2, alpha: 0.68 });
  },
  /* Overlapping circles (the flower of life), faint outer ones. */
  flower(g, r) {
    const s = r * 0.33;
    g.circle(0, 0, s).stroke({ color: W, width: 1.1, alpha: 0.38 });
    for (let k = 0; k < 6; k += 1) g.circle(Math.cos((k / 6) * TAU) * s, Math.sin((k / 6) * TAU) * s, s).stroke({ color: W, width: 0.95, alpha: 0.26 });
    for (let k = 0; k < 12; k += 1) {
      const d = k % 2 === 0 ? s * 2 : s * Math.sqrt(3);
      const a = (k / 12) * TAU;
      g.circle(Math.cos(a) * d, Math.sin(a) * d, s).stroke({ color: W, width: 0.8, alpha: 0.1 });
    }
    g.circle(0, 0, s * 3).stroke({ color: W, width: 1.3, alpha: 0.3 });
  },
  /* Stars joined to their near neighbours. */
  constellation(g, r, seed) {
    const stars = Array.from({ length: 15 }, (_, k) => {
      const d = r * (0.15 + 0.85 * hash01(seed, k, 1));
      const a = hash01(seed, k, 2) * TAU;
      return [Math.cos(a) * d, Math.sin(a) * d];
    });
    stars.forEach(([x, y], k) => {
      for (let j = k + 1; j < stars.length; j += 1) {
        const dist = Math.hypot(stars[j][0] - x, stars[j][1] - y);
        if (dist < r * 0.5) line(g, x, y, stars[j][0], stars[j][1]);
      }
    });
    g.stroke({ color: W, width: 0.85, alpha: 0.3 });
    for (const [x, y] of stars) {
      g.circle(x, y, 2.0).fill({ color: W, alpha: 0.72 });
      g.circle(x, y, 4.8).stroke({ color: W, width: 0.8, alpha: 0.26 });
    }
    g.circle(0, 0, r * 1.06).stroke({ color: W, width: 0.8, alpha: 0.16 });
  },
};

const EMBLEM_NAMES = Object.keys(EMBLEMS);
/** The quiet ones, for a sad song: no sweep, no crosshair. */
const QUIET_EMBLEMS = ['orbits', 'phases', 'flower', 'dial', 'petals', 'constellation'];
/** Thematic groups so the director can match line-art emblems to the song's imagery. */
const EMBLEM_MOTIFS = {
  celestial: ['phases', 'constellation', 'planet', 'orbits'],
  botanical: ['petals', 'flower', 'orbits', 'dial'],
  geometric: ['dial', 'diamond', 'hexagon', 'atom'],
  editorial: ['viewfinder', 'radar', 'dial', 'diamond'],
};

/**
 * Candidate emblems for a motif & optional scene-allowed motif whitelist;
 * a calm song (or Nebbia) always stays strictly within QUIET_EMBLEMS.
 */
const emblemsForMotif = (motif, calm = false, allowedMotifs = null) => {
  const base = calm ? QUIET_EMBLEMS : EMBLEM_NAMES;
  const hasMotif = typeof motif === 'string' && Object.hasOwn(EMBLEM_MOTIFS, motif);
  let themed = null;
  if (Array.isArray(allowedMotifs) && allowedMotifs.length > 0) {
    if (hasMotif && allowedMotifs.includes(motif)) {
      themed = EMBLEM_MOTIFS[motif];
    } else {
      const union = [...new Set(allowedMotifs.flatMap((m) => (Object.hasOwn(EMBLEM_MOTIFS, m) ? EMBLEM_MOTIFS[m] : [])))];
      themed = union.length ? union : null;
    }
  } else if (hasMotif) {
    themed = EMBLEM_MOTIFS[motif];
  }
  if (!themed) return base;
  if (!calm) return themed;
  const quiet = themed.filter((name) => QUIET_EMBLEMS.includes(name));
  return quiet.length ? quiet : QUIET_EMBLEMS;
};

/** Draws an emblem of radius r on a Graphics (white; tint it). */
const drawEmblem = (name, g, r, seed = 1) => {
  (EMBLEMS[name] ?? EMBLEMS.dial)(g, r, seed);
  return g;
};
return { EMBLEM_NAMES, QUIET_EMBLEMS, EMBLEM_MOTIFS, emblemsForMotif, drawEmblem };
})();

// ---- src/layouts.mjs
const __layouts = (() => {
// Shot layouts: where every character of a shot sits, relative to the shot's
// center. A line is first cut into phrases (the spaces Chinese lyrics already
// use, then word segments) and each layout arranges phrases with a hierarchy:
// one hero phrase large, the others smaller, the way a poster is set.
//
// Word shots (after Folia's 商籁) set every word of one to four lines around a
// main word three to five times their size: orbit, ribbon, column, scatter,
// impact, tableau. Single lines: centerBig, stack, split, hero, type. Pages set
// a whole paragraph (each line appears when sung and stays): page (a
// manuscript stanza) and vertical (columns read right to left).

const { WIDE } = __lyrics;
const { hash01 } = __random;
const { clamp } = __motion;

const SPACE = /\s/u;
/* Chinese particles and light words that should not lead a headline word. */
const FUNCTION_CHARS = new Set(Array.from('的了着过吗呢吧啊呀嘛么就都也还又在是和与把被让给从向往对'));
const CLOSING = /[，。、；：！？）》」』】〕…—,.;:!?)\]}'"”’]/u;
const CJK_CLOSING = /^[，。、；：！？）》」』】〕]$/u;
const CJK_OPENING = /^[（《「『【〔]$/u;
const LATIN_WORD_CHAR = /^[A-Za-z0-9À-ɏ'’-]$/u;
const LATIN_ALNUM = /^[A-Za-z0-9À-ɏ]$/u;

let probe = null;
const widthCache = new Map();
const measure = (font, text) => {
  if (!text) return 0;
  let byText = widthCache.get(font);
  if (!byText) {
    if (widthCache.size >= 48) widthCache.delete(widthCache.keys().next().value);
    byText = new Map();
    widthCache.set(font, byText);
  }
  const hit = byText.get(text);
  if (hit !== undefined) return hit;
  probe ??= document.createElement('canvas').getContext('2d');
  if (probe.font !== font) probe.font = font;
  const w = probe.measureText(text).width;
  if (byText.size < 512) byText.set(text, w);
  return w;
};

/** Clears cached Canvas 2D text advances once WebFonts finish loading. */
const clearMeasureCache = () => {
  widthCache.clear();
};

/* Phrases of a line: runs between spaces; a long CJK run is cut again at word boundaries. */
const phrasesOf = (chars, segments, maxPieces = 4) => {
  const phrases = [];
  let current = null;
  chars.forEach((char, ci) => {
    if (SPACE.test(char)) {
      current = null;
      return;
    }
    if (!current) {
      current = { start: ci, end: ci + 1 };
      phrases.push(current);
    } else {
      current.end = ci + 1;
    }
  });
  // Cut the longest phrase at a word boundary until there are enough pieces (or none is long).
  const boundaries = segmentMarks(chars, segments).starts;
  const visible = (p) => p.end - p.start;
  for (let guard = 0; guard < 6 && phrases.length < maxPieces; guard += 1) {
    const longest = [...phrases].sort((a, b) => visible(b) - visible(a))[0];
    if (!longest || visible(longest) < 6) break;
    const mid = longest.start + visible(longest) / 2;
    let cut = -1;
    let best = Infinity;
    for (let k = longest.start + 2; k <= longest.end - 2; k += 1) {
      if (!boundaries.has(k)) continue;
      if (Math.abs(k - mid) < best) {
        best = Math.abs(k - mid);
        cut = k;
      }
    }
    if (cut < 0) cut = Math.round(mid);
    const at = phrases.indexOf(longest);
    phrases.splice(at, 1, { start: longest.start, end: cut }, { start: cut, end: longest.end });
  }
  // Merge one-character orphans into a neighbour (a lone 啊 is not a phrase).
  for (let i = phrases.length - 1; i >= 0 && phrases.length > 1; i -= 1) {
    if (visible(phrases[i]) <= 1 && WIDE.test(chars[phrases[i].start])) {
      const into = i > 0 ? i - 1 : 1;
      const a = phrases[Math.min(i, into)];
      const b = phrases[Math.max(i, into)];
      phrases.splice(Math.min(i, into), 2, { start: a.start, end: b.end });
    }
  }
  return phrases;
};

/*
 * Where the segments start, in character (code point) positions, and which characters are
 * punctuation. A segment's own `index` (a UTF-16 offset into the line) is trusted; without one, the
 * segments are taken to follow each other. Folia's segmenter may leave out spaces (jieba, a saved
 * split), so lengths alone cannot be summed.
 */
const segmentMarks = (chars, segments) => {
  const atOffset = new Map();
  let utf16 = 0;
  chars.forEach((char, i) => {
    atOffset.set(utf16, i);
    utf16 += char.length;
  });
  atOffset.set(utf16, chars.length);
  const starts = new Set();
  const punctuation = new Set();
  let next = 0;
  for (const seg of segments ?? []) {
    const start = Number.isInteger(seg.index) && atOffset.has(seg.index) ? atOffset.get(seg.index) : next;
    const length = Array.from(String(seg.segment ?? '')).length;
    starts.add(start);
    if (!seg.isWordLike) for (let k = start; k < start + length; k += 1) punctuation.add(k);
    next = start + length;
  }
  return { starts, punctuation };
};

/* Words of a line, walked character by character so none is ever lost: a new word starts where a
 * segment starts; punctuation joins the word before it; a space ends a word and marks the next as
 * `spaced` (Latin words), otherwise words abut (Chinese). */
const wordsOf = (chars, segments) => {
  const { starts, punctuation } = segmentMarks(chars, segments);
  const words = [];
  let current = null;
  let spaced = false;
  chars.forEach((char, i) => {
    if (SPACE.test(char)) {
      current = null;
      spaced = true;
      return;
    }
    const mark = punctuation.has(i) || /\p{P}/u.test(char);
    if (current && (mark || !starts.has(i))) {
      current.end = i + 1;
      return;
    }
    current = { start: i, end: i + 1, spaced: words.length > 0 && spaced };
    words.push(current);
    spaced = false;
  });
  return words;
};

/* Particles that belong to the word before them. */
const PARTICLES = new Set(Array.from('的了着过吗呢吧啊呀嘛么哦喔哈'));

/*
 * A line cut the way it reads: phrases (a space ends one, as Chinese lyrics mark them; in Latin,
 * punctuation or every third word), each a list of units (words), a single Chinese character never
 * standing alone: a particle joins the word before it, any other the word after it.
 */
const readingPhrases = (line, li = 0) => {
  const visible = (start, end) => line.chars.slice(start, end).filter((c) => !SPACE.test(c)).length;
  const words = wordsOf(line.chars, line.segments)
    .map((w) => ({ ...w, li, len: visible(w.start, w.end), cjk: WIDE.test(line.chars[w.start]) }))
    .filter((w) => w.len > 0);
  const phrases = [];
  for (const w of words) {
    const last = phrases[phrases.length - 1];
    const prev = last?.words[last.words.length - 1];
    const latinBreak = last && !w.cjk && !prev.cjk && (/[,.;:!?，。；：！？]$/u.test(line.chars.slice(prev.start, prev.end).join('').trim()) || last.words.length >= 3);
    if (!last || (w.spaced && (w.cjk || prev.cjk)) || latinBreak) phrases.push({ li, words: [w] });
    else last.words.push(w);
  }
  const result = [];
  for (const p of phrases) {
    const units = [];
    let run = []; // consecutive single characters
    /* One or two loose characters join the next word (把没 + 说完), or the last word at the end; a
     * longer run (a segmenter that gave up: 比 / 鼓 / 点 / 还) is cut into pairs, the last of three. */
    const flush = (next) => {
      if (!run.length) return next;
      const loose = run;
      run = [];
      if (loose.length <= 2) {
        const start = loose[0].start;
        const end = loose[loose.length - 1].end;
        if (next) return { ...next, start, len: next.len + loose.length };
        if (units.length) {
          units[units.length - 1].end = end;
          units[units.length - 1].len += loose.length;
        } else {
          units.push({ ...loose[0], end, len: loose.length });
        }
        return null;
      }
      for (let k = 0; k < loose.length;) {
        const take = loose.length - k === 3 ? 3 : 2;
        units.push({ ...loose[k], end: loose[k + take - 1].end, len: take, loose: true });
        k += take;
      }
      return next;
    };
    for (const word of p.words) {
      const w = { ...word };
      const single = w.cjk && w.len === 1;
      if (single && PARTICLES.has(line.chars[w.start]) && !run.length && units.length) {
        units[units.length - 1].end = w.end;
        units[units.length - 1].len += 1;
        continue;
      }
      if (single) {
        run.push(w);
        continue;
      }
      units.push(flush(w));
    }
    flush(null);
    // A long phrase with no space in it (心跳比鼓点还要急) is cut once, at the word boundary nearest
    // its middle, so a set has more than one row to work with. The cut is soft: no gap opens there
    // when both halves share a row.
    const total = units.reduce((n, u) => n + u.len, 0);
    let cut = -1;
    if (units.length >= 2 && units[0].cjk && total >= 8) {
      let acc = 0;
      let best = Infinity;
      for (let k = 1; k < units.length; k += 1) {
        acc += units[k - 1].len;
        if (acc >= 3 && total - acc >= 3 && Math.abs(acc - total / 2) < best) {
          best = Math.abs(acc - total / 2);
          cut = k;
        }
      }
    }
    if (cut > 0) {
      units[cut] = { ...units[cut], softStart: true };
      result.push({ li: p.li, units: units.slice(0, cut) }, { li: p.li, units: units.slice(cut) });
    } else {
      result.push({ li: p.li, units });
    }
  }
  return result;
};

/* A row of characters at `size`: native kerning for Latin words, CJK punctuation optical squeeze
 * and hanging, and automatic breathing gaps between unspaced CJK and Latin runs. */
const setRow = (chars, start, end, size, font, tracking = 0) => {
  const entries = [];
  const fontCss = font(size);
  const explicitWide = tracking > 0.025;
  const cjkTrack = explicitWide ? tracking : (size >= 96 ? 0.015 : (tracking > 0 ? Math.max(tracking, 0.028) : 0.03));
  const latinTrack = explicitWide ? Math.min(tracking, 0.06) : (size >= 72 ? -0.016 : 0.004);
  let x = 0;
  let width = 0;
  let opticalWidth = 0;
  let prevChar = '';
  let prevClosing = false;

  for (let ci = start; ci < end;) {
    const char = chars[ci];
    if (SPACE.test(char)) {
      x += Math.max(measure(fontCss, char), size * 0.34);
      prevChar = ' ';
      prevClosing = false;
      ci += 1;
      continue;
    }

    // Automatic breathing gap between directly adjacent CJK ideographs and Latin letters/digits.
    if (prevChar && prevChar !== ' ') {
      const prevIdeograph = WIDE.test(prevChar) && !CJK_CLOSING.test(prevChar) && !CJK_OPENING.test(prevChar);
      const curIdeograph = WIDE.test(char) && !CJK_CLOSING.test(char) && !CJK_OPENING.test(char);
      if ((prevIdeograph && LATIN_ALNUM.test(char)) || (LATIN_ALNUM.test(prevChar) && curIdeograph)) {
        x += size * 0.16;
      }
    }

    // Contiguous Latin word run: measure prefix differences so pair kerning ("Hold", "To") survives.
    if (LATIN_WORD_CHAR.test(char)) {
      let runEnd = ci + 1;
      while (runEnd < end && LATIN_WORD_CHAR.test(chars[runEnd])) runEnd += 1;
      const wordGroup = ci;
      let prefix = '';
      let prevW = 0;
      for (let k = ci; k < runEnd; k += 1) {
        const ch = chars[k];
        prefix += ch;
        const nextW = measure(fontCss, prefix);
        const adv = Math.max(size * 0.08, nextW - prevW);
        prevW = nextW;
        entries.push({ char: ch, ci: k, x: x + adv / 2, wordGroup });
        width = x + adv;
        opticalWidth = width;
        x += adv + (k < runEnd - 1 ? latinTrack * size : 0);
      }
      if (runEnd < end && !SPACE.test(chars[runEnd])) x += Math.max(0, latinTrack) * size;
      prevChar = chars[runEnd - 1];
      prevClosing = false;
      ci = runEnd;
      continue;
    }

    if (CJK_CLOSING.test(char)) {
      const adv = (prevClosing ? 0.46 : 0.58) * size;
      const centerOffset = (prevClosing ? 0.32 : 0.42) * size;
      entries.push({ char, ci, x: x + centerOffset, wordGroup: null });
      width = x + adv;
      opticalWidth = x + (prevClosing ? 0.24 : 0.34) * size;
      x += adv;
      prevChar = char;
      prevClosing = true;
      ci += 1;
      continue;
    }

    if (CJK_OPENING.test(char)) {
      const adv = 0.58 * size;
      entries.push({ char, ci, x: x + 0.16 * size, wordGroup: null });
      width = x + adv;
      opticalWidth = width;
      x += adv;
      prevChar = char;
      prevClosing = false;
      ci += 1;
      continue;
    }

    const glyphWidth = measure(fontCss, char);
    entries.push({ char, ci, x: x + glyphWidth / 2, wordGroup: null });
    width = x + glyphWidth;
    opticalWidth = width;
    x += glyphWidth + cjkTrack * size;
    prevChar = char;
    prevClosing = false;
    ci += 1;
  }
  return { entries, width: Math.max(width, opticalWidth), opticalWidth: opticalWidth || width };
};

/* Wraps phrases into rows no wider than maxWidth (phrases are never split across rows). */
const wrapPhrases = (chars, phrases, size, font, maxWidth, tracking) => {
  const rows = [];
  let row = null;
  for (const phrase of phrases) {
    const candidate = row ? { start: row.start, end: phrase.end } : { start: phrase.start, end: phrase.end };
    const width = setRow(chars, candidate.start, candidate.end, size, font, tracking).width;
    if (row && width > maxWidth && !CLOSING.test(chars[phrase.start])) {
      rows.push(row);
      row = { start: phrase.start, end: phrase.end };
    } else {
      row = candidate;
    }
  }
  if (row) rows.push(row);
  return rows;
};

/* Wraps into as few rows as maxWidth allows, then evens them out (no lone word on the last row):
 * the narrowest width that still gives that many rows. */
const wrapBalanced = (chars, phrases, size, font, maxWidth, tracking) => {
  let rows = wrapPhrases(chars, phrases, size, font, maxWidth, tracking);
  if (rows.length < 2) return rows;
  let lo = maxWidth * 0.45;
  let hi = maxWidth;
  for (let k = 0; k < 6; k += 1) {
    const mid = (lo + hi) / 2;
    const tried = wrapPhrases(chars, phrases, size, font, mid, tracking);
    if (tried.length > rows.length) lo = mid;
    else {
      hi = mid;
      rows = tried;
    }
  }
  return rows;
};

/**
 * @param {object} input
 * @param {{ chars: string[], segments: object[] }[]} input.lines shot lines (several on a page)
 * @param {string} input.layout layout name
 * @param {object} input.m metrics { W, H, fs }
 * @param {(size:number, weight?:number)=>string} input.font CSS font for a size
 * @param {{ line: number, charIndex: number, length: number } | null} input.keyword
 * @param {number} input.variant 0..1, picks among a layout's arrangements
 * @param {boolean} input.mirror
 * @param {boolean} [input.calm] a sad song: word shots enter without travel
 * @returns {{ glyphs: object[], pieces: object[] }}
 */
const layoutShot = ({
  lines,
  layout,
  m,
  font,
  keyword,
  variant,
  mirror,
  calm = false,
  heroScaleMul = 1,
  tracking = null,
  heroTracking = null,
}) => {
  const { W, H, fs } = m;
  const kSafe = Math.min(1, Math.min(W / 960, H / 540));
  const defaultPadX = Math.max(W * 0.085, 64 * kSafe);
  const defaultPadTop = Math.max(H * 0.095, 64 * kSafe);
  const defaultPadBottom = Math.max(H * 0.15, 104 * kSafe);
  const safe = m.safe ?? {
    left: defaultPadX,
    right: Math.max(defaultPadX + 80 * kSafe, W - defaultPadX),
    top: defaultPadTop,
    bottom: Math.max(defaultPadTop + 72 * kSafe, H - defaultPadBottom),
    w: Math.max(80 * kSafe, W - defaultPadX * 2),
    h: Math.max(72 * kSafe, H - defaultPadTop - defaultPadBottom),
    cx: W * 0.5,
    cy: (defaultPadTop + H - defaultPadBottom) * 0.5 - (H - defaultPadTop - defaultPadBottom) * 0.018,
  };
  const offX = safe.cx - W * 0.5;
  const offY = safe.cy - H * 0.5;
  const singers = [...new Set(lines.map((l) => l.item?.singer ?? 0).filter((s) => s > 0))];
  const duetShift = singers.length === 1 ? (singers[0] === 1 ? -1 : 1) * safe.w * 0.065 : 0;

  const glyphs = [];
  const pieces = [];
  const side = mirror ? -1 : 1;

  /* Adds a row of characters as one piece, anchored by `align` at (x, y). */
  const addPiece = (lineIndex, start, end, { x, y, size, align = 'center', rotation = 0, role = 'support', tracking: pieceTrack = 0 }) => {
    const { chars } = lines[lineIndex];
    const rowFont = (sz) => font(sz, role);
    const row = setRow(chars, start, end, size, rowFont, pieceTrack);
    const spanW = align === 'center' ? row.opticalWidth : row.width;
    const left = align === 'center' ? -spanW / 2 : align === 'right' ? -spanW : 0;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const piece = { index: pieces.length, x: x + (left + spanW / 2) * cos, y: y + (left + spanW / 2) * sin, w: spanW, h: size * 1.25, rotation, size, role, line: lineIndex, glyphs: [] };
    for (const entry of row.entries) {
      const lx = left + entry.x;
      piece.glyphs.push(glyphs.length);
      glyphs.push({
        char: entry.char,
        ci: entry.ci,
        line: lineIndex,
        x: x + lx * cos,
        y: y + lx * sin,
        size,
        rotation,
        role,
        piece: piece.index,
        wordGroup: entry.wordGroup !== null && entry.wordGroup !== undefined ? `${lineIndex}:${entry.wordGroup}` : null,
      });
    }
    pieces.push(piece);
    return piece;
  };

  /* Computes text bounding box, enforces universal top/bottom viewport safe clearance under steady zoom,
   * and places furigana rubies once all pieces are laid out. */
  const finalize = () => {
    // Universal top/bottom steady-state viewport safe-margin guard (prevents oversized 2-line headlines from
    // ever creeping within < 10% of the top bezel when shot.zoom + camera focus + piece breath combine).
    if (layout !== 'world' && glyphs.length > 0 && pieces.length > 0) {
      const peakZoom = calm ? 1.05 : 1.12;
      const minScreenTop = Math.max(H * 0.105, safe.top + 6);
      const maxScreenBottom = Math.min(H * 0.895, safe.bottom - 4);
      let gTop = Infinity;
      let gBot = -Infinity;
      for (const g of glyphs) {
        const half = g.size * 0.58;
        gTop = Math.min(gTop, g.y - half);
        gBot = Math.max(gBot, g.y + half);
      }
      const availLocalH = Math.max(72, (maxScreenBottom - minScreenTop) / peakZoom);
      const curLocalH = gBot - gTop;
      if (curLocalH > availLocalH) {
        const shrink = availLocalH / curLocalH;
        const pivotY = (gTop + gBot) * 0.5;
        for (const p of pieces) {
          p.x = offX + (p.x - offX) * shrink;
          p.y = pivotY + (p.y - pivotY) * shrink;
          p.w *= shrink;
          p.h *= shrink;
          p.size *= shrink;
          if (p.enterX) p.enterX *= shrink;
          if (p.enterY) p.enterY *= shrink;
        }
        for (const g of glyphs) {
          g.x = offX + (g.x - offX) * shrink;
          g.y = pivotY + (g.y - pivotY) * shrink;
          g.size *= shrink;
        }
        gTop = pivotY + (gTop - pivotY) * shrink;
        gBot = pivotY + (gBot - pivotY) * shrink;
      }
      const screenTop = H * 0.5 + gTop * peakZoom;
      const screenBot = H * 0.5 + gBot * peakZoom;
      let shiftLocalY = 0;
      if (screenTop < minScreenTop) {
        shiftLocalY = (minScreenTop - screenTop) / peakZoom;
      } else if (screenBot > maxScreenBottom) {
        shiftLocalY = -((screenBot - maxScreenBottom) / peakZoom);
      }
      if (Math.abs(shiftLocalY) > 0.1) {
        for (const p of pieces) p.y += shiftLocalY;
        for (const g of glyphs) g.y += shiftLocalY;
      }
    }

    let bLeft = Infinity;
    let bRight = -Infinity;
    let bTop = Infinity;
    let bBottom = -Infinity;
    for (const p of pieces) {
      const hw = (Math.abs(Math.cos(p.rotation)) * p.w + Math.abs(Math.sin(p.rotation)) * p.h) * 0.5;
      const hh = (Math.abs(Math.sin(p.rotation)) * p.w + Math.abs(Math.cos(p.rotation)) * p.h) * 0.5;
      bLeft = Math.min(bLeft, p.x - hw);
      bRight = Math.max(bRight, p.x + hw);
      bTop = Math.min(bTop, p.y - hh);
      bBottom = Math.max(bBottom, p.y + hh);
    }
    const bounds = Number.isFinite(bLeft)
      ? { left: bLeft, right: bRight, top: bTop, bottom: bBottom, w: bRight - bLeft, h: bBottom - bTop }
      : { left: -80, right: 80, top: -40, bottom: 40, w: 160, h: 80 };

    const rubies = [];
    lines.forEach((line, li) => {
      const rawRubies = line.item?.rubies ?? line.rubies ?? [];
      if (!rawRubies.length) return;
      for (const r of rawRubies) {
        const span = glyphs.filter((g) => g.line === li && g.ci >= r.startChar && g.ci < r.endChar);
        if (!span.length) continue;
        const firstG = span[0];
        const lastG = span[span.length - 1];
        const baseSize = firstG.size;
        if (baseSize < 34) continue;
        if (layout === 'shards' && firstG.role !== 'hero') continue;
        const rubySize = baseSize > 96 ? clamp(baseSize * 0.2, 14, 28) : clamp(baseSize * 0.3, 11, 24);
        if (layout === 'vertical') {
          const avgX = span.reduce((s, g) => s + g.x, 0) / span.length;
          const minY = Math.min(...span.map((g) => g.y));
          const maxY = Math.max(...span.map((g) => g.y));
          const gap = clamp(baseSize * 0.14, 5, 10);
          rubies.push({
            text: r.text,
            x: avgX + baseSize * 0.5 + gap + rubySize * 0.45,
            y: (minY + maxY) * 0.5,
            size: rubySize,
            baseSize,
            rotation: 0,
            vertical: true,
            line: li,
            piece: firstG.piece,
            role: firstG.role,
            startChar: r.startChar,
            endChar: r.endChar,
            start: r.start,
            end: r.end,
          });
        } else {
          const rot = firstG.rotation;
          const midX = (firstG.x + lastG.x) * 0.5;
          const midY = (firstG.y + lastG.y) * 0.5;
          const gap = clamp(baseSize * 0.09, 4, 11);
          const lift = baseSize * 0.5 + gap + rubySize * 0.48;
          rubies.push({
            text: r.text,
            x: midX + Math.sin(rot) * lift,
            y: midY - Math.cos(rot) * lift,
            size: rubySize,
            baseSize,
            rotation: rot,
            vertical: false,
            line: li,
            piece: firstG.piece,
            role: firstG.role,
            startChar: r.startChar,
            endChar: r.endChar,
            start: r.start,
            end: r.end,
          });
        }
      }
    });
    return { glyphs, pieces, rubies, bounds };
  };

  const main = 0;

  /*
   * Word shots, after Folia's 商籁, set the way the lines read: each line is cut into phrases (a
   * space ends one, as Chinese lyrics mark them; in Latin, punctuation or every third word), and a
   * phrase is never broken across rows. One unit of one phrase, the main word, is set two to five
   * times the rest, in place in its phrase, so the sentence still reads straight through. The kinds
   * differ in how the rows sit: centred (orbit, impact), flush left and stepped (column), one row
   * per sung line (tableau), one row for all (ribbon), phrases around the main one (scatter).
   */
  const arrangeWords = (kind, calm) => {
    const seed = Math.round(variant * 1e5);
    const units = [];
    const phrases = [];
    lines.forEach((line, li) => {
      for (const p of readingPhrases(line, li)) {
        for (const u of p.units) u.phrase = phrases.length;
        phrases.push(p);
        units.push(...p.units);
      }
    });
    if (!units.length) return false;

    // The keyword is one unit even where segmentation cut it (向光奔跑 → 向 / 光 / 奔跑).
    if (keyword) {
      const inside = units.map((u, i) => (u.li === keyword.line && u.end > keyword.charIndex && u.start < keyword.charIndex + keyword.length ? i : -1)).filter((i) => i >= 0);
      if (inside.length > 1 && inside.every((i) => units[i].phrase === units[inside[0]].phrase)) {
        const first = units[inside[0]];
        const merged = { ...first, end: units[inside[inside.length - 1]].end, len: inside.reduce((n, i) => n + units[i].len, 0) };
        const p = phrases[first.phrase];
        p.units.splice(p.units.indexOf(p.units.find((u) => u.start === first.start)), inside.length, merged);
        units.splice(inside[0], inside.length, merged);
      }
    }
    let hero = keyword ? units.findIndex((u) => u.li === keyword.line && keyword.charIndex >= u.start && keyword.charIndex < u.end) : -1;
    if (hero < 0) {
      // A unit that can be set huge: two to four characters (three to nine letters), a whole short
      // phrase best, not one led by a particle; the longest such, nearest the middle.
      const mid = (units.length - 1) / 2;
      const fits = (u) => (u.cjk ? u.len >= 2 && u.len <= 4 : u.len >= 3 && u.len <= 9);
      const whole = (u) => phrases[u.phrase].units.length === 1;
      const particle = (u) => u.cjk && FUNCTION_CHARS.has(lines[u.li].chars[u.start]);
      // Nor one ending in 的 (你的, 我的): a possessive is no headline either.
      const possessive = (u) => u.cjk && u.len <= 3 && lines[u.li].chars[u.end - 1] === '的';
      const score = (u, i) => (fits(u) ? 100 : 0) + (whole(u) ? 12 : 0) - (particle(u) ? 60 : 0) - (possessive(u) ? 50 : 0) - (u.loose ? 30 : 0) + u.len - Math.abs(i - mid) * 0.01;
      hero = 0;
      units.forEach((u, i) => {
        if (score(u, i) > score(units[hero], hero)) hero = i;
      });
      // A whole short Chinese phrase (雨停以后, 说成明天) is the most natural thing to set large: it
      // is chosen over a word inside a phrase, so no phrase is cut where segmentation went wrong.
      const lengthOf = (p) => p.units.reduce((n, u) => n + u.len, 0);
      const short = phrases.filter((p) => p.units.length > 1 && p.units[0].cjk && !p.units.some((u) => u.loose) && lengthOf(p) >= 2 && lengthOf(p) <= 5);
      if (short.length && !whole(units[hero])) {
        const p = short.reduce((best, q) => (lengthOf(q) > lengthOf(best) ? q : best));
        const first = p.units[0];
        const merged = { ...first, end: p.units[p.units.length - 1].end, len: lengthOf(p) };
        hero = units.indexOf(first);
        units.splice(hero, p.units.length, merged);
        p.units = [merged];
      }
    }
    const h0 = units[hero];
    const [rawHeroScale, otherScale, kindScale] = WORD_SCALES[kind];
    const heroScale = clamp(rawHeroScale * heroScaleMul, otherScale * 1.16, 3.55);
    const supportTrack = tracking !== null ? tracking : (calm ? 0.038 : 0);
    const effHeroTrack = heroTracking !== null ? heroTracking : supportTrack;
    const maxZoom = calm ? 1.05 : 1.15;
    const fitW = (safe.w * 0.9) / maxZoom;
    const fitH = (safe.h * 0.84) / maxZoom;
    const userScale = fs / clamp(Math.min(W, H) * 0.066, 18, 124);
    // Support floor protects secondary phrases from collapsing into tiny crumbs; golden WORD_SCALES
    // keep hero/support hierarchy balanced inside the safe viewport.
    const heroRun = setRow(lines[h0.li].chars, h0.start, h0.end, 100, (sz) => font(sz, 'hero'), effHeroTrack).width;
    const heroBase = (fitW * 0.74 * 100) / Math.max(1, heroRun * heroScale);
    const supportFloor = Math.max(fs * 0.56, 22 * kSafe);
    const base = Math.max(supportFloor, Math.min(clamp((fitW / Math.max(6.2, units.length * 1.85)) * kindScale, 24, 104) * userScale, heroBase));
    const intraGap = base * 0.24;
    const interGap = kind === 'couplet' ? base * 0.86 : base * 0.54;

    /* Sets a unit, shrunk if it alone would not fit inside the safe region. */
    const measureUnit = (u, scale) => {
      u.size = base * scale;
      const isHeroUnit = u === h0 || Boolean(u.hero);
      const uFont = (sz) => font(sz, isHeroUnit ? 'hero' : 'support');
      const uTrack = isHeroUnit ? effHeroTrack : supportTrack;
      const calc = () => {
        [u.w, u.h] = [setRow(lines[u.li].chars, u.start, u.end, u.size, uFont, uTrack).width, u.size * 1.2];
      };
      calc();
      const k = Math.min(1, (fitW * (u === h0 ? 0.74 : 0.88)) / Math.max(1, u.w), (fitH * 0.54) / Math.max(1, u.h));
      if (k < 1) {
        u.size *= k;
        calc();
      }
    };
    units.forEach((u) => measureUnit(u, u === h0 ? heroScale : otherScale));
    /* Space before a unit in a row: widened when adjacent font sizes jump by >= 1.35x so strokes never collide. */
    const gapBefore = (prev, u) => {
      const minS = Math.min(prev.size, u.size);
      const maxS = Math.max(prev.size, u.size);
      if (prev.phrase !== u.phrase && !u.softStart) return Math.max(minS * 0.55, maxS * 0.14);
      if (maxS / Math.max(1, minS) >= 1.35) return Math.max(minS * 0.34, maxS * 0.12);
      return u.cjk && prev.cjk ? minS * 0.045 : minS * 0.38;
    };
    const widthOf = (row) => row.reduce((sum, u, i) => sum + u.w + (i ? gapBefore(row[i - 1], u) : 0), 0);
    const heightOf = (row) => Math.max(0, ...row.map((u) => u.h));
    const rowRubyPad = (row) => {
      const hasRuby = row.some((u) => (lines[u.li].item?.rubies ?? lines[u.li].rubies ?? []).some((r) => r.endChar > u.start && r.startChar < u.end));
      if (!hasRuby) return 0;
      const maxS = Math.max(...row.map((u) => u.size));
      return maxS >= 34 ? Math.min(maxS * 0.34, 28) : 0;
    };
    /* Phrases packed into rows no wider than `limit`, never splitting a phrase. */
    const pack = (list, lim) => {
      const rows = [];
      for (const p of list) {
        const row = rows[rows.length - 1];
        if (row && widthOf([...row, ...p.units]) <= lim) row.push(...p.units);
        else rows.push([...p.units]);
      }
      return rows;
    };
    /* Packs phrases while unconditionally breaking between distinct lyric lines (`p.li`). */
    const packByLine = (list, lim) => {
      const rows = [];
      let curLi = -1;
      let bucket = [];
      const flush = () => {
        if (bucket.length) rows.push(...pack(bucket, lim));
        bucket = [];
      };
      for (const p of list) {
        if (p.li !== curLi) {
          flush();
          curLi = p.li;
        }
        bucket.push(p);
      }
      flush();
      return rows;
    };
    const heroPhrase = phrases[h0.phrase];
    const limit = fitW * (kind === 'tableau' || kind === 'couplet' ? 0.84 : 0.74);
    const linesBefore = phrases.filter((p) => p.li < h0.li);
    const linesAfter = phrases.filter((p) => p.li > h0.li);
    const sameBefore = phrases.filter((p) => p.li === h0.li && phrases.indexOf(p) < h0.phrase);
    const sameAfter = phrases.filter((p) => p.li === h0.li && phrases.indexOf(p) > h0.phrase);
    const enter = (u, x, y) => {
      u.enterX = calm ? 0 : x;
      u.enterY = calm ? 0 : y;
    };
    /* Lays a row from x with its units' feet on one line (y is the row's centre). */
    const lay = (row, x, y, from) => {
      const foot = y + heightOf(row) / 2;
      row.forEach((u, i) => {
        if (i) x += gapBefore(row[i - 1], u);
        [u.x, u.y] = [x + u.w / 2, foot - u.h / 2];
        x += u.w;
        enter(u, u === h0 ? 0 : from[0], u === h0 ? Math.min(base * 0.22, 18) : from[1]);
      });
    };
    /* Stacks rows top to bottom with tight intra-line leading and spacious inter-line pauses. */
    const stackRows = (rows, x0, from = (k, heroAt) => [0, k < heroAt ? -26 : 26]) => {
      const heroAt = rows.findIndex((row) => row.includes(h0));
      const gaps = rows.map((row, k) => {
        if (k === 0) return 0;
        const prevLine = rows[k - 1][0]?.li;
        const curLine = row[0]?.li;
        return (prevLine === curLine ? intraGap : interGap) + rowRubyPad(row);
      });
      const total = rows.reduce((sum, row, k) => sum + heightOf(row) + gaps[k], 0);
      let y = -total / 2;
      rows.forEach((row, k) => {
        y += gaps[k];
        lay(row, x0(k, widthOf(row), heroAt, row), y + heightOf(row) / 2, from(k, heroAt));
        y += heightOf(row);
      });
    };
    const centreRows = () => [
      ...packByLine(linesBefore, limit),
      ...pack(sameBefore, limit),
      [...heroPhrase.units],
      ...pack(sameAfter, limit),
      ...packByLine(linesAfter, limit),
    ].filter((row) => row.length);

    switch (kind) {
      case 'lyric': {
        // 流光 (after Folia's classic): each sung line one large centred row, disciplined vertical lift so
        // 2-line chorus headlines never climb toward the top bezel.
        const tilt = calm ? 0.24 : 0.46;
        units.forEach((u, i) => {
          if (u !== h0) measureUnit(u, otherScale * (0.92 + 0.18 * hash01(seed, i, 51)));
          u.rot = 0;
          u.lift = (hash01(seed, i, 53) - 0.5) * 0.12 * tilt;
        });
        const rows = packByLine(phrases, fitW * 0.9);
        stackRows(rows, (k, w) => -w / 2, () => [0, 10]);
        for (const u of units) u.y += u.lift * u.size;
        break;
      }
      case 'cloud': {
        // 云阶 (after Folia's partita): each phrase a block of its own, stepping down in alternate
        // offsets like a stair in cloud, each a little tilted; a hair line beside each (shots.mjs).
        const rows = phrases.map((p) => [...p.units]);
        const offsets = rows.map((_, k) => (k % 2 === 0 ? -1 : 1) * fitW * (0.045 + 0.085 * hash01(seed, k, 61)));
        stackRows(rows, (k, w) => -w / 2 + offsets[k], (k) => [(k % 2 === 0 ? -34 : 34), 0]);
        rows.forEach((row) => {
          for (const u of row) u.rot = 0;
        });
        break;
      }
      case 'shards': {
        // 心象 (after Folia's cadenza): every character (every word, in Latin) a fragment of its own,
        // scattered across the frame along a wandering path that still reads left to right.
        const fragments = [];
        for (const u of units) {
          if (u.cjk) {
            for (let ci = u.start; ci < u.end; ci += 1) {
              if (SPACE.test(lines[u.li].chars[ci])) continue;
              fragments.push({ ...u, start: ci, end: ci + 1, len: 1, hero: u === h0 });
            }
          } else {
            fragments.push({ ...u, hero: u === h0 });
          }
        }
        const n = fragments.length;
        const bands = n > 14 ? 2 : 1;
        const perBand = Math.ceil(n / bands);
        const phase = hash01(seed, 71) * Math.PI * 2;
        fragments.forEach((f, i) => {
          measureUnit(f, (f.hero ? heroScale * 0.66 : otherScale) * (0.86 + 0.4 * hash01(seed, i, 72)));
          f.rot = (hash01(seed, i, 75) - 0.5) * 0.12;
          f.enterX = 0;
          f.enterY = 0;
        });
        for (let band = 0; band < bands; band += 1) {
          const row = fragments.slice(band * perBand, (band + 1) * perBand);
          let x = 0;
          row.forEach((f, j) => {
            if (j) x += row[j - 1].w / 2 + f.w / 2 + base * (0.12 + 0.28 * hash01(seed, band * perBand + j, 73));
            f.x = x;
          });
          const bandY = bands === 1 ? 0 : (band === 0 ? -1 : 1) * fitH * 0.2;
          row.forEach((f, j) => {
            const along = row.length > 1 ? j / (row.length - 1) : 0.5;
            f.x -= x / 2;
            f.y = bandY + Math.sin(along * Math.PI * 2 + phase) * fitH * (bands === 1 ? 0.14 : 0.07) + (hash01(seed, band * perBand + j, 74) - 0.5) * fitH * 0.05;
          });
        }
        units.splice(0, units.length, ...fragments);
        break;
      }
      case 'stairs': {
        const rows = centreRows();
        const step = base * (1.05 + 0.5 * hash01(seed, 9));
        const down = hash01(seed, 31) < 0.5 ? 1 : -1;
        const widest = Math.max(...rows.map(widthOf));
        stackRows(rows, (k, w) => (down > 0 ? -widest / 2 + k * step : widest / 2 - w - k * step), () => [-down * 26, 0]);
        break;
      }
      case 'split': {
        const top = [...packByLine(linesBefore, limit), ...pack(sameBefore, limit)].filter((row) => row.length);
        const bottom = [...pack(sameAfter, limit), ...packByLine(linesAfter, limit)].filter((row) => row.length);
        const rows = [...top, [...heroPhrase.units], ...bottom];
        const widest = Math.max(...rows.map(widthOf), fitW * 0.56);
        stackRows(rows, (k, w) => (k < top.length ? -widest / 2 : k > top.length ? widest / 2 - w : -w / 2), (k) => [k < top.length ? -34 : k > top.length ? 34 : 0, 0]);
        break;
      }
      case 'drop': {
        const heroRow = [...heroPhrase.units];
        const beside = [...pack(sameAfter, fitW * 0.36), ...packByLine(linesAfter, fitW * 0.36)].filter((row) => row.length);
        const above = [...packByLine(linesBefore, fitW * 0.78), ...pack(sameBefore, fitW * 0.78)].filter((row) => row.length);
        const right = hash01(seed, 31) < 0.5;
        const hw = widthOf(heroRow);
        const hx = right ? fitW * 0.12 - hw / 2 : -fitW * 0.12 - hw / 2;
        lay(heroRow, hx, 0, [0, 0]);
        const sideH = beside.reduce((sum, row) => sum + heightOf(row) + intraGap, -intraGap);
        let y = -sideH / 2;
        for (const row of beside) {
          const w = widthOf(row);
          lay(row, right ? hx - base * 0.72 - w : hx + hw + base * 0.72, y + heightOf(row) / 2, [right ? -26 : 26, 0]);
          y += heightOf(row) + intraGap;
        }
        y = -heightOf(heroRow) / 2 - interGap;
        for (let k = above.length - 1; k >= 0; k -= 1) {
          const row = above[k];
          lay(row, right ? hx + hw - widthOf(row) : hx, y - heightOf(row) / 2, [0, -26]);
          y -= heightOf(row) + intraGap;
        }
        break;
      }
      case 'rhythm': {
        phrases.forEach((p, k) => {
          if (p !== heroPhrase && k % 2 === 1) for (const u of p.units) measureUnit(u, otherScale * 1.38);
        });
        const rows = phrases.map((p) => [...p.units]);
        const widest = Math.max(...rows.map(widthOf));
        const lead = hash01(seed, 31) < 0.5 ? 1 : -1;
        stackRows(rows, (k, w) => ((k % 2 === 0) === lead > 0 ? -widest / 2 : widest / 2 - w), (k) => [((k % 2 === 0) === lead > 0 ? -26 : 26), 0]);
        break;
      }
      case 'ribbon':
        stackRows([units], (k, w) => -w / 2, () => [-34, 0]);
        break;
      case 'tableau': {
        const rows = packByLine(phrases, limit);
        const widest = Math.max(...rows.map(widthOf));
        stackRows(rows, () => -widest / 2, () => [0, 0]);
        break;
      }
      case 'couplet': {
        // 诗笺对句: art-film poetic couplet for 2-line gentle/sad passages (or 1-line multi-phrase breath couplets), gently offset left and right.
        const rows = lines.length === 1 && phrases.length >= 2
          ? phrases.map((p) => [...p.units])
          : packByLine(phrases, limit);
        stackRows(
          rows,
          (k, w, _heroAt, row) => {
            const idx = lines.length === 1 ? k : (row[0]?.li ?? k);
            const shift = (idx % 2 === 0 ? -1 : 1) * side * fitW * 0.048;
            return -w / 2 + shift;
          },
          () => [0, 12],
        );
        break;
      }
      case 'column': {
        const rows = centreRows();
        const step = base * (0.72 + 0.5 * hash01(seed, 7));
        const widest = Math.max(...rows.map(widthOf));
        const flushLeft = hash01(seed, 31) < 0.5;
        stackRows(rows, (k, w, heroAt) => (flushLeft ? -widest / 2 + Math.abs(k - heroAt) * step : widest / 2 - w - Math.abs(k - heroAt) * step), (k, heroAt) => [k < heroAt ? 26 : -26, 0]);
        break;
      }
      case 'scatter': {
        const heroRow = [...heroPhrase.units];
        lay(heroRow, -widthOf(heroRow) / 2, 0, [0, 0]);
        const taken = [{ l: -widthOf(heroRow) / 2, r: widthOf(heroRow) / 2, t: -heightOf(heroRow) / 2, b: heightOf(heroRow) / 2 }];
        const clear = (a, c) => Math.max(a.l - c.r, c.l - a.r, a.t - c.b, c.t - a.b) >= base * 0.26;
        let angle = Math.PI * 1.15 + hash01(seed, 41) * 0.4;
        phrases.filter((p) => p !== heroPhrase).forEach((p, k) => {
          const row = [...p.units];
          const w = widthOf(row);
          const h = heightOf(row);
          let radius = Math.hypot(widthOf(heroRow), heightOf(heroRow)) / 2 + interGap + base * (0.1 + ((k * 0.29) % 0.55));
          let at = null;
          for (let tries = 0; tries < 12 && !at; tries += 1) {
            for (let step = 0; step < 90 && !at; step += 1) {
              const cx = Math.cos(angle) * radius;
              const cy = Math.sin(angle) * radius * 0.68;
              const box = { l: cx - w / 2, r: cx + w / 2, t: cy - h / 2, b: cy + h / 2 };
              if (taken.every((t) => clear(t, box))) {
                taken.push(box);
                at = [cx, cy];
              } else {
                angle += 0.07;
              }
            }
            if (!at) radius += base * 0.34;
          }
          const [cx, cy] = at ?? [0, radius];
          lay(row, cx - w / 2, cy, [Math.cos(angle) * 48, Math.sin(angle) * 48]);
          angle += 0.6;
        });
        break;
      }
      default:
        stackRows(centreRows(), (k, w) => -w / 2);
        break;
    }

    // Fit the whole arrangement (including hero frame padding) inside the zoom-protected safe box.
    const padX = Math.min(h0.size * 0.22, 24);
    const padY = Math.min(h0.size * 0.14, 16);
    const left = Math.min(...units.map((u) => u.x - u.w / 2 - (u === h0 ? padX : 0)));
    const right = Math.max(...units.map((u) => u.x + u.w / 2 + (u === h0 ? padX : 0)));
    const top = Math.min(...units.map((u) => u.y - u.h / 2 - (u === h0 ? padY : 0)));
    const bottom = Math.max(...units.map((u) => u.y + u.h / 2 + (u === h0 ? padY : 0)));
    const k = Math.min(1, fitW / Math.max(1, right - left), fitH / Math.max(1, bottom - top));
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    units.forEach((u, i) => {
      const isHeroUnit = u === h0 || Boolean(u.hero);
      const piece = addPiece(u.li, u.start, u.end, {
        x: offX + duetShift + (u.x - cx) * k,
        y: offY + (u.y - cy) * k,
        size: u.size * k,
        role: isHeroUnit ? 'hero' : 'support',
        align: 'center',
        rotation: u.rot ?? 0,
        tracking: isHeroUnit ? effHeroTrack : supportTrack,
      });
      piece.enterX = (u.enterX ?? 0) * k;
      piece.enterY = (u.enterY ?? 0) * k;
      piece.order = i;
    });
    return true;
  };
  const heroOf = (lineIndex, phrases) => {
    if (keyword && keyword.line === lineIndex) {
      const at = phrases.findIndex((p) => keyword.charIndex >= p.start && keyword.charIndex < p.end);
      if (at >= 0) return at;
    }
    // Otherwise the longest phrase, ties to the first.
    let best = 0;
    phrases.forEach((p, i) => {
      if (p.end - p.start > phrases[best].end - phrases[best].start) best = i;
    });
    return best;
  };

  /* Plain wrapped text, every line of the shot one after another. */
  const flowing = ({ size, align, x, y, maxWidth, tracking = 0, lineGap = 1.36 }) => {
    const blocks = lines.map((line, li) => ({ li, rows: wrapBalanced(line.chars, phrasesOf(line.chars, line.segments, 1), size, font, maxWidth, tracking) }));
    const total = blocks.reduce((n, b) => n + b.rows.length, 0);
    let row = 0;
    for (const block of blocks) {
      for (const r of block.rows) {
        const ry = y + (row - (total - 1) / 2) * size * lineGap;
        addPiece(block.li, r.start, r.end, { x, y: ry, size, align, tracking, role: 'support' });
        row += 1;
      }
    }
  };

  /* Fits a set of pieces into a box by scaling sizes (used by poster layouts before placing). */
  const fitScale = (items, maxWidth, maxHeight) => {
    const widest = Math.max(...items.map((it) => setRow(lines[it.li].chars, it.start, it.end, it.size, font, it.tracking ?? 0).width));
    const height = items.reduce((sum, it) => sum + it.size * 1.08, 0);
    return Math.min(1, maxWidth / Math.max(1, widest), maxHeight / Math.max(1, height));
  };

  const posterItems = (sizeHero, sizeOther) => {
    const li = Math.max(0, main);
    const { chars, segments } = lines[li];
    const phrases = phrasesOf(chars, segments, 4);
    const hero = heroOf(li, phrases);
    return phrases.map((p, i) => ({
      li,
      start: p.start,
      end: p.end,
      role: i === hero ? 'hero' : 'support',
      size: fs * (i === hero ? sizeHero : sizeOther * (0.82 + 0.3 * hash01(Math.round(variant * 1e4), i, 3))),
    }));
  };

  if (WORD_KINDS.includes(layout) && arrangeWords(layout, calm)) return finalize();

  switch (layout) {
    case 'type': {
      // After Folia's 凝彩: the line's words set in rows, one long word large and the rest small,
      // each row its own width, nudged and tilted a little, the whole fitted into the safe region.
      const seed = Math.round(variant * 1e5);
      const { chars } = lines[0];
      const words = readingPhrases(lines[0], 0).flatMap((p, phrase) => p.units.map((u) => ({ ...u, phrase })));
      if (!words.length) {
        flowing({ size: fs * 1.25, align: 'center', x: offX + duetShift, y: offY, maxWidth: safe.w * 0.88 });
        break;
      }
      const lengths = words.map((w) => w.len);
      const longest = Math.max(...lengths);
      const inKeyword = keyword ? words.findIndex((w) => keyword.charIndex >= w.start && keyword.charIndex < w.end) : -1;
      const longOnes = words.map((_, i) => i).filter((i) => lengths[i] >= Math.max(2, longest - 1));
      const hero = inKeyword >= 0 ? inKeyword : longOnes.length ? longOnes[Math.floor(hash01(seed, 1) * longOnes.length) % longOnes.length] : 0;
      const scales = words.map((w, i) => (i === hero ? 1.38 + 0.2 * hash01(seed, i, 2) : 0.74 + 0.14 * hash01(seed, w.phrase, 3)));
      const align = ['center', 'left', 'right'][Math.floor(hash01(seed, 4) * 3)];
      const regionW = safe.w * 0.88;
      const regionH = safe.h * 0.76;
      let base = fs * 1.62;
      let rows = [];
      for (let attempt = 0; attempt < 4; attempt += 1) {
        rows = [];
        let row = null;
        words.forEach((w, i) => {
          const size = base * scales[i];
          const width = setRow(chars, w.start, w.end, size, font, 0).width;
          const prev = words[i - 1];
          const newPhrase = !prev || (prev.phrase !== w.phrase && !w.softStart);
          const gap = newPhrase ? base * 0.3 : w.cjk && prev.cjk ? base * 0.045 : base * 0.26;
          const limit = regionW * (0.74 + 0.26 * hash01(seed, rows.length, 5));
          if (row && newPhrase && row.width + gap + width > limit) {
            rows.push(row);
            row = null;
          }
          if (!row) row = { items: [], width: 0, height: 0 };
          row.width += (row.items.length ? gap : 0) + width;
          row.items.push({ i, w, size, width, gap: row.items.length ? gap : 0 });
          row.height = Math.max(row.height, size * 1.12);
        });
        if (row) rows.push(row);
        const total = rows.reduce((h, r) => h + r.height, 0);
        const widest = Math.max(...rows.map((r) => r.width));
        const k = Math.min(1, regionH / Math.max(1, total), regionW / Math.max(1, widest));
        if (k > 0.999) break;
        base *= k;
      }
      let y = offY - rows.reduce((h, r) => h + r.height, 0) / 2;
      rows.forEach((row, r) => {
        const rowY = y + row.height / 2;
        y += row.height;
        const nudge = (hash01(seed, r, 7) - 0.5) * safe.w * 0.045;
        const left = (align === 'center' ? -row.width / 2 + nudge : align === 'left' ? -regionW / 2 + Math.abs(nudge) * 0.5 : regionW / 2 - row.width - Math.abs(nudge) * 0.5) + offX + duetShift;
        let cursor = left;
        for (const item of row.items) {
          cursor += item.gap;
          addPiece(0, item.w.start, item.w.end, {
            x: cursor,
            y: rowY,
            size: item.size,
            align: 'left',
            rotation: 0,
            role: item.i === hero ? 'hero' : 'support',
            tracking: 0,
          });
          cursor += item.width;
        }
      });
      break;
    }
    case 'centerBig':
      flowing({ size: fs * 1.38, align: 'center', x: offX + duetShift, y: offY, maxWidth: safe.w * 0.9, tracking: tracking ?? 0, lineGap: 1.24 });
      break;
    case 'stack': {
      const items = posterItems(1.9, 1);
      const k = fitScale(items, safe.w * 0.88, safe.h * 0.74);
      const pattern = variant < 0.34 ? 'stairs' : variant < 0.67 ? 'alternate' : 'center';
      let y = offY - items.reduce((s, it) => s + it.size * k * 1.12, 0) / 2;
      items.forEach((it, i) => {
        const size = it.size * k;
        y += size * 0.56;
        let x = offX + duetShift;
        let align = 'center';
        if (pattern === 'stairs') {
          align = 'left';
          x = offX + side * (-safe.w * 0.32 + i * safe.w * 0.075);
          if (side < 0) align = 'right';
        } else if (pattern === 'alternate') {
          align = i % 2 === 0 ? 'left' : 'right';
          x = offX + (i % 2 === 0 ? -1 : 1) * safe.w * 0.32 * side;
          if (side < 0) align = align === 'left' ? 'right' : 'left';
        }
        addPiece(it.li, it.start, it.end, { x, y, size, align, role: it.role, rotation: 0 });
        y += size * 0.56;
      });
      break;
    }
    case 'split': {
      const li = Math.max(0, main);
      const { chars, segments } = lines[li];
      let phrases = phrasesOf(chars, segments, 2);
      if (phrases.length > 2) phrases = [{ start: phrases[0].start, end: phrases[Math.ceil(phrases.length / 2) - 1].end }, { start: phrases[Math.ceil(phrases.length / 2)].start, end: phrases[phrases.length - 1].end }];
      const size = fs * 1.18;
      if (phrases.length === 1) {
        addPiece(li, phrases[0].start, phrases[0].end, { x: offX + duetShift, y: offY, size, role: 'hero' });
      } else {
        addPiece(li, phrases[0].start, phrases[0].end, { x: offX - side * safe.w * 0.38, y: offY - safe.h * 0.16, size, align: side > 0 ? 'left' : 'right', role: 'hero' });
        addPiece(li, phrases[1].start, phrases[1].end, { x: offX + side * safe.w * 0.38, y: offY + safe.h * 0.16, size: size * 0.92, align: side > 0 ? 'right' : 'left', role: 'support' });
      }
      break;
    }
    case 'hero': {
      const li = Math.max(0, main);
      const { chars, segments } = lines[li];
      const phrases = phrasesOf(chars, segments, 3);
      const hero = heroOf(li, phrases);
      const heroPhrase = phrases[hero];
      const hTrack = heroTracking ?? tracking ?? 0;
      const heroWidth = setRow(chars, heroPhrase.start, heroPhrase.end, 100, (sz) => font(sz, 'hero'), hTrack).width;
      const rawHeroSize = clamp((safe.w * 0.84 * 100) / Math.max(1, heroWidth), fs * 1.25, Math.min(fs * 2.75 * clamp(heroScaleMul, 0.88, 1.18), safe.h * 0.35, 192));
      const heroSize = Math.min(rawHeroSize, (safe.w * 0.86 * 100) / Math.max(1, heroWidth));
      const heroY = offY - safe.h * 0.04;
      addPiece(li, heroPhrase.start, heroPhrase.end, { x: offX + duetShift, y: heroY, size: heroSize, role: 'hero', tracking: hTrack });
      const rest = phrases.filter((_, i) => i !== hero);
      if (rest.length) {
        const smallSize = Math.max(fs * 0.62, 22 * kSafe);
        const sTrack = tracking !== null ? Math.max(tracking, 0.06) : 0.1;
        const restY = heroY + heroSize * 0.76 + smallSize * 0.42;
        const before = rest.filter((p) => p.start < heroPhrase.start);
        const after = rest.filter((p) => p.start > heroPhrase.start);
        if (before.length) addPiece(li, before[0].start, before[before.length - 1].end, { x: offX + duetShift, y: heroY - heroSize * 0.76 - smallSize * 0.24, size: smallSize, role: 'support', tracking: sTrack });
        if (after.length) addPiece(li, after[0].start, after[after.length - 1].end, { x: offX + duetShift, y: restY, size: smallSize, role: 'support', tracking: sTrack });
      }
      break;
    }
    case 'vertical': {
      // A page of columns, first line on the right, all hanging from one top edge like a scroll.
      const perColumn = 12;
      const columns = [];
      const anyRuby = lines.some((l) => (l.item?.rubies ?? l.rubies ?? []).length > 0);
      lines.forEach((line, li) => {
        const visible = line.chars.map((c, ci) => ({ c, ci })).filter(({ c }) => !SPACE.test(c));
        for (let col = 0; col * perColumn < visible.length; col += 1) columns.push({ li, slice: visible.slice(col * perColumn, (col + 1) * perColumn) });
      });
      const pitch = anyRuby ? 2.18 : 1.88;
      const tallest = Math.max(1, ...columns.map((c) => c.slice.length));
      const size = Math.min(fs * 1.24, (safe.w * 0.76) / Math.max(1, (columns.length - 1) * pitch + 1), (safe.h * 0.88) / (tallest * 1.08));
      const top = offY - (tallest * size * 1.08) / 2;
      let columnX = offX + ((columns.length - 1) * size * pitch) / 2 - side * safe.w * 0.05;
      for (const { li, slice } of columns) {
        const height = slice.length * size * 1.08;
        const piece = { index: pieces.length, x: columnX, y: top + height / 2, w: size, h: height, rotation: 0, size, role: 'support', line: li, glyphs: [] };
        slice.forEach(({ c, ci }, k) => {
          const closing = CLOSING.test(c);
          piece.glyphs.push(glyphs.length);
          glyphs.push({ char: c, ci, line: li, x: columnX + (closing ? size * 0.3 : 0), y: top + (k + 0.5) * size * 1.08 - (closing ? size * 0.3 : 0), size, rotation: WIDE.test(c) ? 0 : Math.PI / 2, role: 'support', piece: piece.index, wordGroup: null });
        });
        pieces.push(piece);
        columnX -= size * pitch;
      }
      break;
    }
    case 'world': {
      // 浮名: paragraph sheet with disciplined safe-width wrapping and gentle stagger (or duet antiphony).
      const seed = Math.round(variant * 1e5);
      const entries = [];
      let y = 0;
      lines.forEach((line, li) => {
        const big = keyword && keyword.line === li;
        const size = Math.min(114, fs * (big ? 1.85 : 1.26 + 0.34 * hash01(seed, li, 3)));
        const rows = wrapBalanced(line.chars, phrasesOf(line.chars, line.segments, 1), size, font, safe.w * 0.74, 0);
        const singer = line.item?.singer ?? 0;
        const x = singer === 1
          ? offX - safe.w * 0.08
          : singer === 2
            ? offX + safe.w * 0.08
            : offX + (li % 2 === 0 ? -1 : 1) * side * safe.w * (0.03 + 0.055 * hash01(seed, li, 4));
        const rotation = 0;
        rows.forEach((r, k) => entries.push({ li, r, x, y: y + k * size * 1.18, size, rotation }));
        y += rows.length * size * 1.18 + size * 0.68;
      });
      const middle = (y - fs) / 2;
      for (const e of entries) addPiece(e.li, e.r.start, e.r.end, { x: e.x, y: offY + e.y - middle, size: e.size, align: 'center', rotation: e.rotation, role: keyword && keyword.line === e.li ? 'hero' : 'support', tracking: 0 });
      break;
    }
    case 'page': {
      // A manuscript stanza: set cleanly inside safeRect, with book-like tracking and duet call-and-response.
      const right = mirror;
      const align = right ? 'right' : 'left';
      const pageTrack = calm ? 0.062 : 0.036;
      const anyRuby = lines.some((l) => (l.item?.rubies ?? l.rubies ?? []).length > 0);
      const interStep = anyRuby ? 2.12 : 1.86;
      const intraStep = anyRuby ? 1.54 : 1.32;
      const wrapAll = (size) => lines.map((line, li) => ({ li, rows: wrapBalanced(line.chars, phrasesOf(line.chars, line.segments, 1), size, font, safe.w * 0.72, pageTrack) }));
      const heightOf = (blocks, size) => blocks.reduce((h, b) => h + (b.rows.length - 1) * size * intraStep, 0) + (blocks.length - 1) * size * interStep;
      let size = fs * 1.14;
      let blocks = wrapAll(size);
      const room = safe.h * 0.84;
      if (heightOf(blocks, size) > room) {
        size = Math.max(fs * 0.58, (size * room) / heightOf(blocks, size));
        blocks = wrapAll(size);
      }
      const hasDuetLines = lines.some((l) => (l.item?.singer ?? 0) > 0);
      const style = hasDuetLines ? 'duet' : pageStyleOf(variant);
      const placeOf = (li) => {
        if (style === 'duet') {
          const s = lines[li].item?.singer ?? 0;
          if (s === 1) return { x: offX - safe.w * 0.4, align: 'left' };
          if (s === 2) return { x: offX + safe.w * 0.4, align: 'right' };
          return { x: offX, align: 'center' };
        }
        if (style === 'zigzag') {
          const r = (li % 2 === 1) !== right;
          return { x: offX + (r ? 1 : -1) * safe.w * 0.4, align: r ? 'right' : 'left' };
        }
        if (style === 'steps') {
          const step = Math.min(safe.w * 0.06, (safe.w * 0.24) / Math.max(1, blocks.length - 1));
          return { x: offX + (right ? 1 : -1) * (safe.w * 0.4 - li * step), align };
        }
        return { x: offX + (right ? 1 : -1) * safe.w * 0.36, align };
      };
      let y = offY - heightOf(blocks, size) / 2;
      blocks.forEach((block) => {
        const { x, align: sideAlign } = placeOf(block.li);
        block.rows.forEach((r, k) => {
          addPiece(block.li, r.start, r.end, { x, y, size, align: sideAlign, tracking: pageTrack });
          if (k < block.rows.length - 1) y += size * intraStep;
        });
        y += size * interStep;
      });
      break;
    }
    case 'center':
    default:
      flowing({ size: fs * 1.26, align: 'center', x: offX + duetShift, y: offY, maxWidth: safe.w * 0.88 });
      break;
  }
  return finalize();
};

/** Layouts that set several lines' words around one main word (after 商籁). */
const WORD_KINDS = ['orbit', 'ribbon', 'column', 'scatter', 'impact', 'tableau', 'stairs', 'split', 'drop', 'rhythm', 'lyric', 'cloud', 'shards', 'couplet'];
/** Word kinds whose pieces move on their own (流光, 云阶, 心象): see shots.mjs. */
const MOVING_KINDS = ['lyric', 'cloud', 'shards'];
const LAYOUTS = ['center', 'centerBig', 'stack', 'split', 'hero', 'type', 'page', 'vertical', 'world', ...WORD_KINDS];
/** Layouts that set a whole paragraph in one shot. */
const PAGES = ['page', 'vertical', 'world'];

/* Per word kind: golden-ratio main word scale, support scale, and base density factor. */
const WORD_SCALES = {
  impact: [2.92, 1.08, 1.16],
  scatter: [2.56, 1.1, 1.04],
  column: [2.44, 1.08, 1.02],
  ribbon: [2.24, 1.1, 1.04],
  orbit: [2.28, 1.06, 1.02],
  tableau: [1.84, 1.04, 0.94],
  stairs: [2.24, 1.06, 1.02],
  split: [2.42, 1.08, 1.02],
  drop: [2.46, 1.08, 1.02],
  rhythm: [2.36, 1.08, 1.02],
  lyric: [1.56, 1.1, 1.18],
  cloud: [1.92, 1.14, 1.08],
  shards: [2.05, 1.18, 1.15],
  couplet: [1.44, 1.04, 1.08],
};

/** A stanza page's style, from its variant: down a margin, lines in turn left and right, or stepped. */
const pageStyleOf = (variant) => ['margin', 'zigzag', 'steps'][Math.floor(variant * 3) % 3];
return { clearMeasureCache, phrasesOf, layoutShot, WORD_KINDS, MOVING_KINDS, LAYOUTS, PAGES, pageStyleOf };
})();

// ---- src/color.mjs
const __color = (() => {
// Colour parsing, mixing and film-palette sanitization, in 0..1 RGB.

const { clamp, lerp } = __motion;

let probe = null;
const cache = new Map();
const probeContext = () => {
  if (!probe && typeof document !== 'undefined') probe = document.createElement('canvas').getContext('2d');
  return probe;
};

const parseColor = (css, fallback = '#ffffff') => {
  const raw = String(css || fallback).trim();
  const hit = cache.get(raw);
  if (hit) return hit;
  let result = null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw);
  if (hex) {
    const digits = hex[1].length === 3 ? hex[1].replace(/./g, (d) => d + d) : hex[1];
    const value = Number.parseInt(digits, 16);
    result = { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255 };
  } else {
    const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(raw);
    if (rgb) result = { r: clamp(Number(rgb[1]) / 255), g: clamp(Number(rgb[2]) / 255), b: clamp(Number(rgb[3]) / 255) };
  }
  if (!result) {
    const context = probeContext();
    if (context) {
      context.fillStyle = '#010203';
      context.fillStyle = raw;
      if (context.fillStyle !== '#010203' || raw.toLowerCase() === '#010203') return parseColor(context.fillStyle, fallback);
    }
    result = raw === fallback ? { r: 1, g: 1, b: 1 } : parseColor(fallback, '#ffffff');
  }
  if (cache.size >= 256) cache.delete(cache.keys().next().value);
  cache.set(raw, result);
  return result;
};

const byte = (v) => Math.round(clamp(v) * 255);
const toNumber = ({ r, g, b }) => (byte(r) << 16) | (byte(g) << 8) | byte(b);
const toCss = (c, alpha = 1) => `rgba(${byte(c.r)}, ${byte(c.g)}, ${byte(c.b)}, ${clamp(alpha)})`;
const toHex = (c) => `#${toNumber(c).toString(16).padStart(6, '0')}`;
const mix = (a, b, t) => ({ r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t) });

const luminance = ({ r, g, b }) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const desaturate = (c, amount) => {
  const grey = luminance(c);
  return mix(c, { r: grey, g: grey, b: grey }, amount);
};

const toHsl = ({ r, g, b }) => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-6) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
};

const fromHsl = ({ h, s, l }) => {
  if (s <= 1e-6) return { r: l, g: l, b: l };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t) => {
    const u = ((t % 1) + 1) % 1;
    if (u < 1 / 6) return p + (q - p) * 6 * u;
    if (u < 1 / 2) return q;
    if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
    return p;
  };
  const hn = (((h % 360) + 360) % 360) / 360;
  return { r: hue(hn + 1 / 3), g: hue(hn), b: hue(hn - 1 / 3) };
};

/**
 * Gently lifts muddy dark browns and tunes saturation/lightness to each scene's filmic gamut
 * (e.g. vivid warm clarity for Hanabi, cool restrained silver-slate for Metaphor, misty blue for Nebbia)
 * without touching storage.
 */
const sanitizePalette = (list, mood = { valence: 0.5, energy: 0.5 }, gamut = null) => {
  const lively = (mood?.energy ?? 0.5) >= 0.72 && (mood?.valence ?? 0.5) >= 0.55;
  const minL = gamut?.minL ?? 0.62;
  const maxL = gamut?.maxL ?? 0.9;
  const maxSat = gamut?.maxSat ?? (lively ? 0.76 : 0.58);
  const minSat = gamut?.minSat ?? 0;
  return (Array.isArray(list) ? list : []).map((css) => {
    const hsl = toHsl(parseColor(css));
    // Muddy dark yellow/brown on dark stages looks like rust stains: lift into clean apricot/ivory.
    if (hsl.l < 0.5 && hsl.h >= 18 && hsl.h <= 65) {
      hsl.l = clamp(hsl.l + 0.24, Math.max(0.64, minL), Math.min(0.86, maxL));
      hsl.s = Math.min(hsl.s, Math.min(0.48, maxSat));
    } else {
      hsl.l = clamp(hsl.l, minL, maxL);
    }
    if (hsl.s > maxSat) hsl.s = maxSat;
    else if (minSat > 0 && hsl.s > 0.05 && hsl.s < minSat) hsl.s = Math.min(minSat, hsl.s + 0.14);
    return toHex(fromHsl(hsl));
  });
};

const WHITE = { r: 1, g: 1, b: 1 };
const BLACK = { r: 0, g: 0, b: 0 };
return { parseColor, toNumber, toCss, toHex, mix, luminance, desaturate, toHsl, sanitizePalette, WHITE, BLACK };
})();

// ---- src/plan.mjs
const __plan = (() => {
// The planner: turns a lyric analysis and a direction (AI or local) into the
// exact schedule the stage plays: one scene per paragraph with its energy,
// ambient element, accent (sparkler / fireworks) and keyword, plus every
// firework shell and sparkler with its time and place. Pure and deterministic:
// the same song, lyric and direction always give the same plan, so previews,
// playback, seeking and export agree.

const { clamp } = __motion;
const { createRandom, hashString, weightedPick } = __random;
const { WIDE, charTimings } = __lyrics;
const { ACCENTS, WEATHERS, SCENES, normalizeMotion } = __direction;
const { CALM, TEMPERAMENTS, isShutterShot, normalizeFastStyle, orderFor, poolsFor, resolveFastEngine, temperamentOf } = __kinetic;
const { EMBLEM_NAMES, QUIET_EMBLEMS, emblemsForMotif } = __emblems;
const { MOVING_KINDS, pageStyleOf } = __layouts;
const { sanitizePalette } = __color;
const { CERTIFIED_TRANS_SPECS, FUSION_POOLS, normalizeFusionStyle, pickFireworkSkyAnchor, planFusionTimeline } = __fusion;
const { SCENE_PROFILES, curateFromDirection, normalizeCurationDepth, resolveParagraphScene } = __curator;
const { analyzeRainAndComfort } = __mood;

/** A line shows this long before its first word, so the eye is there when it is sung. */
const LINE_LEAD = 0.45;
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
const buildPlan = ({ analysis, direction, seed, segment, song, tempo = null, fastStyle = 'auto', fusionStyle = 'auto', curationDepth = 'auto' }) => {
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
const densityOf = (analysis, paragraph) => {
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
const effectiveBpm = (bpm, density, calm = false) => {
  if (!Number.isFinite(bpm) || bpm <= 0) return null;
  if ((calm && bpm >= 120) || (bpm >= 132 && density < 2.6)) return bpm / 2;
  if (!calm && bpm <= 68 && density >= 4.2) return bpm * 2;
  return bpm;
};

/**
 * A paragraph's pace: 'rap' when it is sung very densely, else from the heard tempo (or the density
 * until the tempo is heard): 'fast', 'slow' or 'mid'. A sad song is always taken slowly.
 */
const paceOf = ({ density, bpm, calm }) => {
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
const paragraphAt = (plan, t, ahead = 0) => {
  let found = null;
  for (const paragraph of plan.paragraphs) {
    if (t >= paragraph.show - ahead && t <= paragraph.end) found = paragraph;
    if (paragraph.show - ahead > t) break;
  }
  return found;
};

/** Plain Intl.Segmenter word split, for hosts or tests without `folium.lyrics.segmentWords`. */
const fallbackSegment = (() => {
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
return { LINE_LEAD, buildPlan, densityOf, effectiveBpm, paceOf, paragraphAt, fallbackSegment };
})();

// ---- src/particles.mjs
const __particles = (() => {
// Every particle in 花笺: the ambient elements (dust, rain, snow, petals,
// fireflies, embers, stars), the sparkler (線香花火), firework shells and the
// light that leaves the characters when a line fades.
//
// Nothing here is simulated step by step. Each particle's place is a closed
// formula of the song clock and a per-particle hash, so pausing freezes it,
// seeking jumps to the right picture, and two renders of the same moment
// match. Ambient elements cross-fade through levels; shells and sparklers are
// events with a start time, from the plan (known in advance, so a shell can be
// launched early and burst exactly on the word) or from live onsets.
//
// Two particle containers (behind and in front of the text) share one atlas,
// so all of it is two draw calls.

const { hash01 } = __random;
const { clamp, damp, smoothstep, wrap } = __motion;

const TAU = Math.PI * 2;
const AMBIENTS = ['dust', 'rain', 'snow', 'petals', 'fireflies', 'embers', 'stars'];
const COUNTS = { dust: 64, rain: 150, snow: 110, petals: 40, fireflies: 34, embers: 52, stars: 130 };
const LEVEL_TAU = 1.8;

const SHELLS = {
  peony: { n: 84, radius: 0.2, drag: 3.0, gravity: 0.1, life: 1.75, ghosts: 2, spacing: 0.045, twoTone: true },
  chrysanthemum: { n: 72, radius: 0.22, drag: 2.6, gravity: 0.12, life: 2.1, ghosts: 4, spacing: 0.04 },
  willow: { n: 56, radius: 0.18, drag: 1.5, gravity: 0.36, life: 3.6, ghosts: 7, spacing: 0.065, gold: true },
  ring: { n: 52, radius: 0.17, drag: 2.8, gravity: 0.08, life: 1.6, ghosts: 2, spacing: 0.05, ring: true },
  spark: { n: 26, radius: 0.075, drag: 3.4, gravity: 0.12, life: 0.95, ghosts: 1, spacing: 0.04 },
};
const RISE_SEC = 0.85;

const createLayer = () => {
  const container = new PIXI.ParticleContainer({
    dynamicProperties: { vertex: true, position: true, rotation: true, uvs: true, color: true },
  });
  container.blendMode = 'add';
  return { container, pool: [], used: 0 };
};

const createParticles = (atlas) => {
  const back = createLayer();
  const front = createLayer();
  const levels = Object.fromEntries(AMBIENTS.map((name) => [name, 0]));
  const targets = Object.fromEntries(AMBIENTS.map((name) => [name, 0]));
  let plan = null;
  let tints = [0xffffff];
  let warm = 0xffc27a;
  let hot = 0xfff1d6;
  let rainTint = 0xbfd0e6;
  let budget = 1;
  let cap = 2600;
  let isDaylight = false;
  const runtimeShells = [];
  const glyphBursts = new Map();
  let pulse = 0;

  // Frame-local geometry, set at the top of update().
  let W = 1;
  let H = 1;
  let k = 1;
  let u = 1;

  const put = (layer, texture, x, y, w, h, alpha, tint, rotation = 0) => {
    if (alpha <= 0.004 || layer.used >= cap) return;
    if (x < -w - 40 || x > W + w + 40 || y < -h - 40 || y > H + h + 40) return;
    let particle = layer.pool[layer.used];
    if (!particle) {
      particle = new PIXI.Particle({ texture, anchorX: 0.5, anchorY: 0.5 });
      layer.pool.push(particle);
    }
    particle.texture = texture;
    particle.x = x;
    particle.y = y;
    particle.scaleX = w / texture.frame.width;
    particle.scaleY = h / texture.frame.height;
    particle.rotation = rotation;
    particle.tint = tint;
    particle.alpha = Math.min(1, alpha);
    layer.used += 1;
  };

  const commit = (layer) => {
    const children = layer.container.particleChildren;
    if (children.length === layer.used) return;
    if (children.length < layer.used) {
      for (let i = children.length; i < layer.used; i += 1) children.push(layer.pool[i]);
    } else {
      children.length = layer.used;
    }
    layer.container.update();
  };

  const tintOf = (i) => tints[i % tints.length];

  // ---------------------------------------------------------------- ambient elements

  let bokehRingsAllowed = true;
  let rainWashBoost = 0;
  const countFor = (name, level) => Math.ceil(COUNTS[name] * budget * Math.min(1, level * 1.4));

  const drawDust = (t, level) => {
    const n = countFor('dust', level);
    for (let i = 0; i < n; i += 1) {
      const depth = 0.25 + 0.75 * hash01(i, 1);
      const bokeh = bokehRingsAllowed && hash01(i, 7) < 0.1;
      const vx = (hash01(i, 3) - 0.5) * 14 * k * depth;
      const vy = -(3 + 9 * depth) * k;
      const x = wrap(hash01(i, 2) * W * 1.2 + t * vx + Math.sin(t * (0.07 + 0.1 * hash01(i, 4)) + hash01(i, 5) * TAU) * 36 * k * depth, W * 1.2) - W * 0.1;
      const y = wrap(hash01(i, 6) * H * 1.2 + t * vy, H * 1.2) - H * 0.1;
      const twinkle = 0.62 + 0.38 * Math.sin(t * (0.4 + 0.9 * hash01(i, 8)) + hash01(i, 4) * TAU);
      const size = bokeh ? (26 + 38 * hash01(i, 9)) * k : (3 + 9 * depth * depth) * k;
      const dayScale = isDaylight ? 0.68 : 1;
      const alpha = level * dayScale * (bokeh ? 0.05 + 0.06 * hash01(i, 9) : 0.1 + 0.34 * depth) * twinkle * (1 + pulse * 0.6);
      put(back, bokeh ? atlas.ring : atlas.dot, x, y, size, size, alpha, tintOf(i));
    }
  };

  const drawRain = (t, level) => {
    const n = countFor('rain', level);
    const angle = 0.2;
    const slope = Math.tan(angle);
    const travel = H * 1.3;
    const dayScale = isDaylight ? 0.62 : 1;
    const washMul = 1 + 0.28 * rainWashBoost;
    const washSlide = rainWashBoost * H * 0.042;
    for (let i = 0; i < n; i += 1) {
      const depth = 0.3 + 0.7 * hash01(i, 11);
      const speed = H * (1.05 + 0.9 * depth);
      const y = wrap(hash01(i, 12) + (t * speed + washSlide * (0.6 + 0.6 * depth)) / travel, 1) * travel - H * 0.15;
      const x = hash01(i, 13) * (W + H * 0.5) - H * 0.3 + (y + H * 0.15) * slope;
      const length = (34 + 74 * depth) * k * washMul;
      const width = (3 + 2.5 * depth) * k;
      put(back, atlas.streak, x, y, width, length, level * dayScale * washMul * (0.07 + 0.22 * depth), rainTint, -angle);
    }
  };

  const drawSnow = (t, level) => {
    const n = countFor('snow', level);
    for (let i = 0; i < n; i += 1) {
      const depth = 0.25 + 0.75 * hash01(i, 21);
      const fall = (16 + 46 * depth) * k;
      const y = wrap(hash01(i, 22) * H * 1.2 + t * fall, H * 1.2) - H * 0.1;
      const sway = Math.sin(t * (0.25 + 0.5 * hash01(i, 24)) + hash01(i, 25) * TAU) * (10 + 26 * depth) * k;
      const x = wrap(hash01(i, 23) * W * 1.1 + sway + t * (hash01(i, 26) - 0.5) * 10 * k, W * 1.1) - W * 0.05;
      const size = (4 + 10 * depth) * k;
      put(back, atlas.dot, x, y, size, size, level * (0.22 + 0.5 * depth), 0xf4f7fb);
    }
  };

  const drawPetals = (t, level) => {
    const n = countFor('petals', level);
    for (let i = 0; i < n; i += 1) {
      const depth = 0.3 + 0.7 * hash01(i, 31);
      const fall = (22 + 40 * depth) * k;
      const drift = (14 + 30 * hash01(i, 37)) * k;
      const y = wrap(hash01(i, 32) * H * 1.25 + t * fall, H * 1.25) - H * 0.12;
      const x = wrap(hash01(i, 33) * W * 1.3 + t * drift + Math.sin(t * (0.6 + 0.8 * hash01(i, 34)) + hash01(i, 35) * TAU) * 24 * k, W * 1.3) - W * 0.15;
      const spin = hash01(i, 36) * TAU + t * (0.5 + 1.1 * hash01(i, 38)) * (hash01(i, 39) < 0.5 ? -1 : 1);
      const flip = 0.25 + 0.75 * Math.abs(Math.cos(t * (0.9 + 1.6 * hash01(i, 40)) + hash01(i, 41) * TAU));
      const size = (9 + 9 * depth) * k;
      put(back, atlas.petal, x, y, size * 1.7, size * flip, level * (0.32 + 0.45 * depth), tintOf(i), spin);
    }
  };

  const drawFireflies = (t, level) => {
    const n = countFor('fireflies', level);
    for (let i = 0; i < n; i += 1) {
      const x = W * (0.06 + 0.88 * hash01(i, 51))
        + Math.sin(t * (0.11 + 0.12 * hash01(i, 52)) + hash01(i, 53) * TAU) * W * 0.05
        + Math.sin(t * (0.43 + 0.3 * hash01(i, 54)) + hash01(i, 55) * TAU) * 14 * k;
      const y = H * (0.22 + 0.7 * hash01(i, 56))
        + Math.cos(t * (0.09 + 0.1 * hash01(i, 57)) + hash01(i, 58) * TAU) * H * 0.05
        + Math.cos(t * (0.37 + 0.2 * hash01(i, 59)) + hash01(i, 53) * 3) * 10 * k;
      const blink = smoothstep(0.15, 0.95, Math.sin(t * (0.55 + 0.8 * hash01(i, 60)) + hash01(i, 61) * TAU) * 0.5 + 0.5);
      const alpha = level * blink * (0.55 + 0.45 * hash01(i, 62));
      const halo = (isDaylight ? 20 + 14 * hash01(i, 62) : 26 + 20 * hash01(i, 62)) * k;
      put(back, atlas.dot, x, y, halo, halo, alpha * (isDaylight ? 0.2 : 0.32), warm);
      put(back, atlas.core, x, y, (isDaylight ? 3.6 : 5) * k, (isDaylight ? 3.6 : 5) * k, alpha * (isDaylight ? 0.72 : 1), hot);
    }
  };

  const drawEmbers = (t, level) => {
    const n = countFor('embers', level);
    const travel = H * 1.15;
    for (let i = 0; i < n; i += 1) {
      const depth = 0.3 + 0.7 * hash01(i, 71);
      const rise = (30 + 60 * depth) * k;
      const phase = wrap(hash01(i, 72) + (t * rise) / travel, 1);
      const y = H * 1.05 - phase * travel;
      const x = hash01(i, 73) * W + Math.sin(t * (0.7 + 0.9 * hash01(i, 74)) + hash01(i, 75) * TAU) * (10 + 20 * depth) * k
        + phase * travel * 0.12 * (hash01(i, 76) - 0.35);
      const flicker = 0.55 + 0.45 * Math.sin(t * (7 + 6 * hash01(i, 77)) + hash01(i, 78) * 30);
      const alpha = level * (1 - smoothstep(0.45, 0.95, phase)) * smoothstep(0, 0.06, phase) * flicker * (0.4 + 0.6 * depth);
      const size = (2 + 3 * depth) * k;
      put(back, atlas.dot, x, y, size * 5, size * 5, alpha * 0.28, warm);
      put(back, atlas.core, x, y, size, size, alpha, hot);
    }
  };

  const drawStars = (t, level) => {
    const n = countFor('stars', level);
    for (let i = 0; i < n; i += 1) {
      const x = hash01(i, 81) * W;
      const y = hash01(i, 82) * H * 0.78;
      const twinkle = 0.55 + 0.45 * Math.sin(t * (0.6 + 2.2 * hash01(i, 83)) + hash01(i, 84) * TAU);
      const bright = hash01(i, 85);
      const size = (2.4 + 7 * bright ** 3) * k;
      const alpha = level * (0.15 + 0.7 * hash01(i, 86) ** 2) * twinkle;
      put(back, atlas.dot, x, y, size, size, alpha, 0xf3f1ff);
      if (bright > 0.93) put(back, atlas.flare, x, y, 18 * k, 18 * k, alpha * 0.55, 0xffffff);
    }
    // A shooting star now and then.
    const period = 8.5;
    const cycle = Math.floor(t / period);
    const local = t - cycle * period;
    if (hash01(cycle, 91) < 0.55 && local < 1) {
      const x0 = W * (0.3 + 0.6 * hash01(cycle, 92));
      const y0 = H * (0.05 + 0.25 * hash01(cycle, 93));
      const fade = Math.sin(Math.PI * local);
      for (let j = 0; j < 16; j += 1) {
        const d = local * W * 0.5 - j * 9 * k;
        if (d < 0) break;
        put(back, atlas.core, x0 - d * 0.86, y0 + d * 0.5, (3.4 - j * 0.18) * k, (3.4 - j * 0.18) * k, level * fade * (1 - j / 16), 0xffffff);
      }
    }
  };

  const AMBIENT_DRAW = { dust: drawDust, rain: drawRain, snow: drawSnow, petals: drawPetals, fireflies: drawFireflies, embers: drawEmbers, stars: drawStars };

  // ---------------------------------------------------------------- sparkler (線香花火)

  const drawSparkler = (s, index, t, boost) => {
    const age = t - s.t0;
    const duration = s.t1 - s.t0;
    if (age < 0 || age > duration + 1.4) return;
    const ax = s.x * W;
    const ay = s.y * H;
    const ignite = smoothstep(0, 0.7, age);
    const drop = Math.max(0, age - duration);
    const beadAlpha = 1 - smoothstep(0, 0.9, drop);
    const beadY = ay + 0.5 * 900 * k * drop * drop;
    // The paper twist it hangs from.
    put(front, atlas.streak, ax, ay - 80 * k, 4 * k, 150 * k, 0.22 * ignite * beadAlpha, warm);
    const swell = 1 + 0.12 * Math.sin(t * 23) + 0.25 * boost;
    put(front, atlas.dot, ax, beadY, 46 * k * swell * ignite, 46 * k * swell * ignite, 0.5 * beadAlpha, warm);
    put(front, atlas.core, ax, beadY, 9 * k * ignite, 9 * k * ignite, 0.95 * beadAlpha, hot);

    // Sparks: a fixed cadence, thinned by intensity, so each spark is a function of its index.
    const rate = 90 * budget;
    const maxLife = 0.6;
    const first = Math.max(0, Math.ceil((age - maxLife) * rate));
    const last = Math.floor(Math.min(age, duration) * rate);
    for (let n = first; n <= last; n += 1) {
      const born = n / rate;
      const sparkAge = age - born;
      // Busiest in the middle of the burn (松葉), sparse while it catches and as it dies (散り菊).
      const phase = born / Math.max(0.1, duration);
      const density = (0.25 + 0.75 * Math.sin(Math.PI * clamp(phase * 1.05))) * (0.45 + 0.55 * s.intensity) * smoothstep(0.2, 0.9, born);
      if (hash01(n, index, 1) > Math.min(1, density + boost * 0.4)) continue;
      const life = 0.2 + 0.4 * hash01(n, index, 2);
      if (sparkAge > life) continue;
      const f = sparkAge / life;
      const angle = hash01(n, index, 3) * TAU;
      const speed = (100 + 220 * hash01(n, index, 4)) * k;
      const travel = (speed * (1 - Math.exp(-4 * sparkAge))) / 4;
      const vx = Math.cos(angle) * speed * Math.exp(-4 * sparkAge);
      const vy = Math.sin(angle) * speed * Math.exp(-4 * sparkAge) + 240 * k * sparkAge;
      const x = ax + Math.cos(angle) * travel;
      const y = ay + Math.sin(angle) * travel + 120 * k * sparkAge * sparkAge;
      put(front, atlas.streak, x, y, 3 * k, (5 + 12 * (1 - f)) * k, (1 - f) * 0.9, hot, Math.atan2(vy, vx) - Math.PI / 2);
      // Most sparks fork into three as they slow (the branching that makes 線香花火).
      if (hash01(n, index, 5) < 0.75 && f > 0.4) {
        const splitAge = life * 0.4;
        const splitTravel = (speed * (1 - Math.exp(-4 * splitAge))) / 4;
        const sx = ax + Math.cos(angle) * splitTravel;
        const sy = ay + Math.sin(angle) * splitTravel + 120 * k * splitAge * splitAge;
        const childAge = sparkAge - splitAge;
        for (let c = 0; c < 3; c += 1) {
          const ca = angle + (hash01(n, index, 10 + c) - 0.5) * 2.4;
          const cs = (40 + 70 * hash01(n, index, 20 + c)) * k;
          const cx = sx + Math.cos(ca) * cs * childAge;
          const cy = sy + Math.sin(ca) * cs * childAge + 60 * k * childAge * childAge;
          put(front, atlas.core, cx, cy, 2.6 * k, 2.6 * k, (1 - childAge / (life * 0.6)) * 0.85, hot);
        }
      }
    }
  };

  // ---------------------------------------------------------------- firework shells

  const drawShell = (shell, t) => {
    const spec = SHELLS[shell.type] ?? SHELLS.peony;
    const tau = t - shell.t0;
    const sx = shell.x * W;
    const sy = shell.y * H;
    if (tau < 0) {
      if (!shell.rise || tau < -RISE_SEC) return;
      const p = 1 + tau / RISE_SEC;
      for (let j = 0; j < 7; j += 1) {
        const q = p - j * 0.028;
        if (q < 0) break;
        const ease = 1 - (1 - q) ** 2.2;
        const x = sx + Math.sin(q * 9 + shell.seed) * 2 * k;
        const y = H * 1.04 + (sy - H * 1.04) * ease;
        put(back, atlas.core, x, y, (3.6 - j * 0.35) * k, (3.6 - j * 0.35) * k, 0.9 * (1 - j / 7), hot);
        if (j === 0) put(back, atlas.dot, x, y, 16 * k, 16 * k, 0.3, warm);
      }
      return;
    }
    if (tau > spec.life * 1.2) return;
    const radius = spec.radius * u * shell.scale;
    if (tau < 0.18) {
      const flash = (1 - tau / 0.18) ** 2;
      put(back, atlas.dot, sx, sy, radius * 1.5, radius * 1.5, flash * 0.5, hot);
    }
    const n = Math.max(8, Math.round(spec.n * budget * Math.min(1.2, shell.scale)));
    const c1 = spec.gold ? warm : tintOf(shell.color);
    const c2 = spec.twoTone ? tintOf(shell.color + 1) : c1;
    const tilt = hash01(shell.seed, 7) * Math.PI;
    for (let i = 0; i < n; i += 1) {
      const theta = hash01(shell.seed, i, 1) * TAU;
      let dx;
      let dy;
      let depth;
      if (spec.ring) {
        const cx = Math.cos((i / n) * TAU);
        const cy = Math.sin((i / n) * TAU) * 0.42;
        dx = cx * Math.cos(tilt) - cy * Math.sin(tilt);
        dy = cx * Math.sin(tilt) + cy * Math.cos(tilt);
        depth = 0.5 + 0.5 * Math.sin((i / n) * TAU);
      } else {
        // Points on a sphere seen from the front: denser at the rim, as real shells look.
        const z = hash01(shell.seed, i, 2) * 2 - 1;
        const r = Math.sqrt(1 - z * z);
        dx = Math.cos(theta) * r;
        dy = Math.sin(theta) * r;
        depth = (z + 1) / 2;
      }
      const jitter = 0.9 + 0.1 * hash01(shell.seed, i, 3);
      const life = spec.life * (0.85 + 0.3 * hash01(shell.seed, i, 4));
      const f = tau / life;
      if (f >= 1) continue;
      // Drag-slowed travel plus gravity, computed inline (no per-star closures: this runs for
      // thousands of stars a frame, and garbage here would surface as periodic GC pauses).
      const reach = (radius * jitter) * (1 - Math.exp(-spec.drag * tau));
      const fall = 0.5 * spec.gravity * u;
      const x = sx + dx * reach;
      const y = sy + dy * reach + fall * tau * tau;
      const sparkle = f > 0.5 ? 0.6 + 0.4 * Math.sin(tau * 38 + i * 1.7) : 1;
      const alpha = (1 - smoothstep(0.55, 1, f)) * sparkle * (0.55 + 0.45 * depth);
      const color = f < 0.55 ? c1 : c2;
      const size = (2.2 + 1.8 * (1 - f)) * k * (0.75 + 0.5 * depth);
      put(back, atlas.dot, x, y, size * 4, size * 4, alpha * 0.45, color);
      put(back, atlas.core, x, y, size, size, alpha, f < 0.25 ? hot : color);
      for (let j = 1; j <= spec.ghosts; j += 1) {
        const ghostAge = tau - j * spec.spacing;
        if (ghostAge <= 0) break;
        const ghostReach = (radius * jitter) * (1 - Math.exp(-spec.drag * ghostAge));
        const gx = sx + dx * ghostReach;
        const gy = sy + dy * ghostReach + fall * ghostAge * ghostAge;
        put(back, atlas.core, gx, gy, size * (1 - j * 0.08), size * (1 - j * 0.08), alpha * 0.55 * (1 - j / (spec.ghosts + 1)), color);
      }
    }
  };

  // ---------------------------------------------------------------- light leaving the characters

  // A shared hash helper for the burst loop (set the key, then read slots), so the loop allocates nothing.
  let hashKey = 0;
  let hashM = 0;
  const hashSlot = (slot) => hash01(hashKey, hashM, slot);

  const drawGlyphBurst = (burst, t) => {
    const tau = t - burst.t0;
    if (tau < 0 || tau > 3.2) return;
    for (let j = 0; j < burst.points.length; j += 1) {
      const point = burst.points[j];
      const per = burst.style === 'hanabiTail' ? 2 : burst.style === 'sparks' ? 3 : burst.style === 'embers' ? 2 : hash01(burst.seed, j, 9) < 0.5 ? 2 : 1;
      const key = burst.seed + j * 31;
      for (let m = 0; m < per; m += 1) {
        const h = hashSlot;
        hashKey = key;
        hashM = m;
        if (burst.style === 'hanabiTail') {
          const life = 0.46 + 0.22 * h(1);
          const f = tau / life;
          if (f >= 1) continue;
          const spinDir = burst.spinDir ?? 1;
          const vx0 = spinDir * (70 + 130 * h(2)) * k;
          const vy0 = -(180 + 190 * h(3)) * k;
          const drag = 2.6;
          const reach = (1 - Math.exp(-drag * tau)) / drag;
          const x = point.x + vx0 * reach;
          const y = point.y + vy0 * reach + 52 * k * tau * tau;
          const alpha = ((1 - f) ** 1.15) * (isDaylight ? 0.88 : 0.94);
          const emberTint = isDaylight
            ? (f < 0.4 ? 0xe05d2a : 0xd9822b)
            : (f < 0.34 ? hot : (h(4) < 0.55 ? warm : burst.tint));
          const size = (2.6 + 1.4 * (1 - f)) * k;
          put(front, atlas.dot, x, y, size * 4.2, size * 4.2, alpha * (isDaylight ? 0.24 : 0.34), warm);
          put(front, atlas.core, x, y, size, size, alpha, emberTint);
          for (let gIdx = 1; gIdx <= 2; gIdx += 1) {
            const gTau = tau - gIdx * 0.032;
            if (gTau <= 0) break;
            const gReach = (1 - Math.exp(-drag * gTau)) / drag;
            const gx = point.x + vx0 * gReach;
            const gy = point.y + vy0 * gReach + 52 * k * gTau * gTau;
            put(front, atlas.core, gx, gy, size * (1 - gIdx * 0.22), size * (1 - gIdx * 0.22), alpha * (0.52 - gIdx * 0.16), emberTint);
          }
        } else if (burst.style === 'sparks') {
          const life = 0.55 + 0.45 * h(1);
          const f = tau / life;
          if (f >= 1) continue;
          const angle = h(2) * TAU;
          const speed = (60 + 140 * h(3)) * k;
          const d = (speed * (1 - Math.exp(-3.5 * tau))) / 3.5;
          const x = point.x + Math.cos(angle) * d;
          const y = point.y + Math.sin(angle) * d + 70 * k * tau * tau;
          put(front, atlas.core, x, y, 2.8 * k, 2.8 * k, (1 - f) * 0.9, f < 0.3 ? hot : burst.tint);
        } else if (burst.style === 'embers') {
          const life = 1.4 + 1.0 * h(1);
          const f = tau / life;
          if (f >= 1) continue;
          const x = point.x + (h(2) - 0.5) * 30 * k * tau + Math.sin(tau * (2 + 2 * h(3)) + h(4) * TAU) * 8 * k;
          const y = point.y - (24 + 40 * h(5)) * k * tau;
          const flicker = 0.6 + 0.4 * Math.sin(tau * (9 + 5 * h(6)) + h(7) * 20);
          const alpha = (1 - f) ** 1.2 * flicker;
          put(front, atlas.dot, x, y, 12 * k, 12 * k, alpha * 0.3, warm);
          put(front, atlas.core, x, y, 2.6 * k, 2.6 * k, alpha, hot);
        } else {
          const life = 1.6 + 1.0 * h(1);
          const f = tau / life;
          if (f >= 1) continue;
          const angle = -Math.PI / 2 + (h(2) - 0.5) * 2.2;
          const d = (16 + 30 * h(3)) * k * tau;
          const x = point.x + Math.cos(angle) * d;
          const y = point.y + Math.sin(angle) * d;
          const size = (5 + 6 * h(4)) * k;
          put(front, atlas.dot, x, y, size, size, Math.sin(Math.PI * f) * 0.55, burst.tint);
        }
      }
    }
  };

  // ---------------------------------------------------------------- public

  return {
    back: back.container,
    front: front.container,

    setPlan(nextPlan) {
      plan = nextPlan;
    },

    /** Particle tints: the plan palette mixed with the theme, plus the warm and hot tones of fire. */
    setColors({ palette, warmTint, hotTint, rain }) {
      tints = palette.length ? palette : [0xffffff];
      warm = warmTint;
      hot = hotTint;
      rainTint = rain;
    },

    /** Additive light vanishes on a light background: there particles are painted normally. */
    setDaylight(daylight) {
      isDaylight = Boolean(daylight);
      back.container.blendMode = daylight ? 'normal' : 'add';
      front.container.blendMode = daylight ? 'normal' : 'add';
    },

    setBudget(value) {
      budget = clamp(value, 0.2, 1.6);
      cap = Math.round(2600 * budget);
    },

    /** Target level (0..1) of each ambient element; the rest fade to 0. */
    setAmbient(targetLevels) {
      for (const name of AMBIENTS) targets[name] = clamp(targetLevels[name] ?? 0);
    },

    /** A shell from a live onset (energetic paragraphs only), bursting now. */
    addLiveShell(shell) {
      runtimeShells.push(shell);
      if (runtimeShells.length > 12) runtimeShells.shift();
    },

    /** Light leaving a line's characters at `t0`; the same `id` replaces the earlier one. */
    addGlyphBurst(id, burst) {
      glyphBursts.set(id, burst);
    },

    onSeek() {
      runtimeShells.length = 0;
    },

    setBokehRings(allowed) {
      bokehRingsAllowed = Boolean(allowed);
    },

    setRainWashBoost(value) {
      rainWashBoost = clamp(value, 0, 1);
    },

    /**
     * Draws the frame at song time `t`. `live` is `{ onset, boost }` from the ear;
     * `snap` sets levels at once (previews).
     */
    update(t, dt, { width, height, live, snap }) {
      W = width;
      H = height;
      u = Math.min(W, H);
      k = u / 800;
      back.used = 0;
      front.used = 0;
      pulse = damp(pulse, 0, 0.35, dt);
      if (live?.onset) pulse = Math.max(pulse, live.onset);

      for (const name of AMBIENTS) {
        levels[name] = snap ? targets[name] : damp(levels[name], targets[name], LEVEL_TAU, dt);
        if (levels[name] > 0.01) AMBIENT_DRAW[name](t, levels[name]);
      }
      if (plan) {
        plan.sparklers.forEach((sparkler, index) => drawSparkler(sparkler, index, t, live?.boost ?? 0));
        for (const shell of plan.shells) {
          if (shell.t0 - RISE_SEC > t) break;
          if (t - shell.t0 < 4.5) drawShell(shell, t);
        }
      }
      for (let i = runtimeShells.length - 1; i >= 0; i -= 1) {
        const shell = runtimeShells[i];
        if (t - shell.t0 > 4.5 || t < shell.t0 - 1) runtimeShells.splice(i, 1);
        else drawShell(shell, t);
      }
      for (const [id, burst] of glyphBursts) {
        if (t - burst.t0 > 3.5 || burst.t0 - t > 180) glyphBursts.delete(id);
        else drawGlyphBurst(burst, t);
      }
      commit(back);
      commit(front);
      return back.used + front.used;
    },

    destroy() {
      back.container.destroy({ children: true });
      front.container.destroy({ children: true });
    },
  };
};
return { createParticles };
})();

// ---- src/textures.mjs
const __textures = (() => {
// Everything 花笺 draws is made on canvases here, once, then moved and faded as
// sprites: no per-frame drawing. Glyphs are rendered white and tinted on the
// GPU, so a theme change needs no redraw.


const makeCanvas = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(width));
  canvas.height = Math.max(1, Math.ceil(height));
  return canvas;
};

const sourceOf = (canvas, resolution = 1) => new PIXI.CanvasSource({ resource: canvas, resolution, autoGenerateMipmaps: false });
const sub = (source, x, y, w, h) => new PIXI.Texture({ source, frame: new PIXI.Rectangle(x, y, w, h) });

let sharedProbe = null;
const measureContext = () => {
  sharedProbe ??= makeCanvas(4, 4).getContext('2d');
  return sharedProbe;
};

/**
 * One atlas for every particle shape, so each particle container draws in a
 * single batch. Shapes are white; particles are tinted.
 */
const createParticleAtlas = () => {
  const canvas = makeCanvas(256, 256);
  const c = canvas.getContext('2d');

  // dot: a soft round glow (0,0,64,64)
  let g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.28)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);

  // core: a small bright disc with a short falloff (64,0,32,32)
  g = c.createRadialGradient(80, 16, 0, 80, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.9)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(64, 0, 32, 32);

  // streak: a thin vertical line fading at both ends (96,0,8,96)
  g = c.createLinearGradient(0, 0, 0, 96);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.75)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(99, 0, 2, 96);
  c.fillStyle = 'rgba(255,255,255,0.18)';
  c.fillRect(98, 20, 4, 60);

  // petal: an almond with a soft edge (112,0,48,28)
  c.save();
  c.translate(136, 14);
  g = c.createRadialGradient(-4, -2, 1, 0, 0, 22);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.8)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.beginPath();
  c.moveTo(-22, 0);
  c.quadraticCurveTo(-4, -13, 22, -1);
  c.quadraticCurveTo(-2, 12, -22, 0);
  c.fill();
  c.restore();

  // flare: a four-point glint (160,0,64,64)
  c.save();
  c.translate(192, 32);
  for (const [w, h] of [[30, 1.6], [1.6, 30]]) {
    g = c.createRadialGradient(0, 0, 0, 0, 0, 30);
    g.addColorStop(0, 'rgba(255,255,255,0.95)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(-w, -h, w * 2, h * 2);
  }
  c.restore();

  // ring: a bokeh disc, brighter at its rim (0,64,96,96)
  g = c.createRadialGradient(48, 112, 0, 48, 112, 46);
  g.addColorStop(0, 'rgba(255,255,255,0.22)');
  g.addColorStop(0.82, 'rgba(255,255,255,0.32)');
  g.addColorStop(0.93, 'rgba(255,255,255,0.6)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(0, 64, 96, 96);

  const source = sourceOf(canvas);
  return {
    source,
    dot: sub(source, 0, 0, 64, 64),
    core: sub(source, 64, 0, 32, 32),
    streak: sub(source, 96, 0, 8, 96),
    petal: sub(source, 112, 0, 48, 28),
    flare: sub(source, 160, 0, 64, 64),
    ring: sub(source, 0, 64, 96, 96),
    destroy() {
      source.destroy();
    },
  };
};

/** A radial gradient, white center to transparent: tinted and stretched for the wash and vignette. */
const createRadialTexture = (inner, outer) => {
  const size = 512;
  const canvas = makeCanvas(size, size);
  const c = canvas.getContext('2d');
  const g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, inner);
  g.addColorStop(1, outer);
  c.fillStyle = g;
  c.fillRect(0, 0, size, size);
  // Dither the alpha by a step or two: a soft gradient stretched across a screen otherwise shows bands.
  const image = c.getImageData(0, 0, size, size);
  let seed = 987654321;
  for (let i = 3; i < image.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    image.data[i] = Math.max(0, Math.min(255, image.data[i] + ((seed >>> 24) % 5) - 2));
  }
  c.putImageData(image, 0, 0);
  return new PIXI.Texture({ source: sourceOf(canvas) });
};

/** Film grain: mid-grey noise, tiled and shifted every few frames. */
const createGrainTexture = () => {
  const size = 160;
  const canvas = makeCanvas(size, size);
  const c = canvas.getContext('2d');
  const image = c.createImageData(size, size);
  let seed = 1234567;
  for (let i = 0; i < size * size; i += 1) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    const v = 96 + ((seed >>> 16) & 127);
    image.data[i * 4] = v;
    image.data[i * 4 + 1] = v;
    image.data[i * 4 + 2] = v;
    image.data[i * 4 + 3] = 255;
  }
  c.putImageData(image, 0, 0);
  const source = sourceOf(canvas);
  source.style.addressMode = 'repeat';
  return new PIXI.Texture({ source });
};

/**
 * Pre-baked 128x256 trapezoidal volumetric Tyndall light-blade texture (dithered):
 * expands cleanly from projector batten (v=0) toward stage floor (v=1) with crisp-yet-feathered
 * lateral optical falloff and zero radial sausage waist.
 */
const createLightBladeTexture = () => {
  const w = 128;
  const h = 256;
  const canvas = makeCanvas(w, h);
  const c = canvas.getContext('2d');
  const image = c.createImageData(w, h);
  const data = image.data;
  let seed = 246813579;
  for (let py = 0; py < h; py += 1) {
    const v = py / (h - 1);
    const fanHalf = 0.24 + 0.68 * v;
    const topIn = v < 0.07 ? (v / 0.07) * (v / 0.07) * (3 - 2 * (v / 0.07)) : 1;
    const longFade = Math.pow(Math.max(0, 1 - v), 1.18) * topIn;
    for (let px = 0; px < w; px += 1) {
      const u = (px / (w - 1)) * 2 - 1;
      const nu = Math.abs(u) / fanHalf;
      let lat = 0;
      if (nu < 1) {
        const edge = 1 - nu * nu;
        lat = (Math.exp(-Math.pow(nu / 0.56, 1.48)) * 0.72 + Math.exp(-Math.pow(nu / 0.88, 2.0)) * 0.28) * edge * edge;
      }
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const dither = ((seed >>> 24) % 5) - 2;
      const a = Math.max(0, Math.min(255, Math.round(lat * longFade * 255) + (lat * longFade > 0.006 ? dither : 0)));
      const idx = (py * w + px) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = a;
    }
  }
  c.putImageData(image, 0, 0);
  return new PIXI.Texture({ source: sourceOf(canvas) });
};

/**
 * Pre-baked 192x192 cinema 85mm f/1.4 wet rain-window streetlamp out-of-focus bokeh orb texture:
 * translucent wet interior, gentle optical aberration rim at r~0.74, and wide smooth C2 outer halo.
 */
const createBokehOrbTexture = () => {
  const size = 192;
  const canvas = makeCanvas(size, size);
  const c = canvas.getContext('2d');
  const g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,0.42)');
  g.addColorStop(0.54, 'rgba(255,255,255,0.48)');
  g.addColorStop(0.74, 'rgba(255,255,255,0.74)');
  g.addColorStop(0.87, 'rgba(255,255,255,0.24)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, size, size);
  const image = c.getImageData(0, 0, size, size);
  let seed = 135792468;
  for (let i = 3; i < image.data.length; i += 4) {
    if (image.data[i] > 2) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      image.data[i] = Math.max(0, Math.min(255, image.data[i] + ((seed >>> 24) % 5) - 2));
    }
  }
  c.putImageData(image, 0, 0);
  return new PIXI.Texture({ source: sourceOf(canvas) });
};

/**
 * Pre-baked 256x32 cold-silver / steel-blue cinema optical razor-blade texture (`metaphor` `razorSnap`):
 * C2 needle-tapered horizontal tips (`sin(PI*u)^1.6`, exact 0 at u=0 and u=1) + 2px incandescent core + steel aura.
 */
const createRazorBladeTexture = () => {
  const w = 256;
  const h = 32;
  const canvas = makeCanvas(w, h);
  const c = canvas.getContext('2d');
  const image = c.createImageData(w, h);
  const data = image.data;
  let seed = 314159265;
  for (let py = 0; py < h; py += 1) {
    const v = (py / (h - 1)) * 2 - 1;
    const core = Math.exp(-((v / 0.14) ** 2));
    const aura = 0.34 * Math.exp(-((v / 0.68) ** 2)) * (1 - v * v) * (1 - v * v);
    const vert = Math.min(1, core + aura);
    for (let px = 0; px < w; px += 1) {
      const u = px / (w - 1);
      const horiz = px === 0 || px === w - 1 ? 0 : (Math.sin(Math.PI * u) ** 1.6);
      const raw = vert * horiz;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const dither = raw > 0.01 ? (((seed >>> 24) % 3) - 1) : 0;
      const a = raw <= 0.001 ? 0 : Math.max(0, Math.min(255, Math.round(raw * 255) + dither));
      const idx = (py * w + px) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = a;
    }
  }
  c.putImageData(image, 0, 0);
  return new PIXI.Texture({ source: sourceOf(canvas) });
};

/**
 * Pre-baked 512x256 rain-streaked glass wash curtain texture (`nebbia` `rainWash` v1.5):
 * ultra-low-contrast translucent water film (`alpha 0.08`) + 44 fine 1.0–2.4px meandering crystalline glass rivulet filaments
 * + 20 elongated elliptical droplet bead highlights, wide-feathered across all 4 borders to exact `alpha === 0` (zero barcode stripes!).
 */
const createRainWashTexture = () => {
  const w = 512;
  const h = 256;
  const canvas = makeCanvas(w, h);
  const c = canvas.getContext('2d');
  c.clearRect(0, 0, w, h);
  let seed = 271828183;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // 1. Ultra-low-contrast wide translucent wet water film (`alpha 0.08`)
  const baseGrad = c.createLinearGradient(0, 0, 0, h);
  baseGrad.addColorStop(0, 'rgba(255,255,255,0)');
  baseGrad.addColorStop(0.32, 'rgba(255,255,255,0.065)');
  baseGrad.addColorStop(0.68, 'rgba(255,255,255,0.082)');
  baseGrad.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = baseGrad;
  c.fillRect(0, 0, w, h);

  // 2. 44 fine randomly-spaced 1.0–2.4px crystalline glass water-rivulet filaments with gentle natural trickle meander
  c.lineCap = 'round';
  const filamentCount = 44;
  for (let i = 0; i < filamentCount; i += 1) {
    const jitter = (nextRand() - 0.5) * 1.35;
    const x0 = w * clamp01(0.05 + 0.9 * ((i + 0.5 + jitter) / filamentCount));
    const y0 = h * (0.03 + 0.34 * nextRand());
    const len = h * (0.34 + 0.54 * nextRand());
    const y1 = Math.min(h * 0.96, y0 + len);
    const bend1 = (nextRand() - 0.5) * 4.2;
    const bend2 = bend1 * 0.6 + (nextRand() - 0.5) * 3.4;
    const lw = 0.95 + 1.45 * (nextRand() ** 1.35);
    const peakA = 0.22 + 0.42 * nextRand();

    const g = c.createLinearGradient(x0, y0, x0 + bend2, y1);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.24, `rgba(255,255,255,${(peakA * 0.48).toFixed(3)})`);
    g.addColorStop(0.76, `rgba(255,255,255,${peakA.toFixed(3)})`);
    g.addColorStop(0.92, `rgba(255,255,255,${(peakA * 0.72).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');

    // Delicate wet refraction sheen around filament
    c.strokeStyle = g;
    c.globalAlpha = 0.26;
    c.lineWidth = lw * 2.35;
    c.beginPath();
    c.moveTo(x0, y0);
    c.bezierCurveTo(x0 + bend1, y0 + (y1 - y0) * 0.36, x0 + bend2, y0 + (y1 - y0) * 0.72, x0 + bend2 * 0.85, y1);
    c.stroke();

    // Crisp crystalline 1–2.4px water thread core
    c.globalAlpha = 1;
    c.lineWidth = lw;
    c.beginPath();
    c.moveTo(x0, y0);
    c.bezierCurveTo(x0 + bend1, y0 + (y1 - y0) * 0.36, x0 + bend2, y0 + (y1 - y0) * 0.72, x0 + bend2 * 0.85, y1);
    c.stroke();

    // Occasional terminal water-bead highlight at the lower meniscus of a rivulet
    if (i % 2 === 0 && y1 < h * 0.91) {
      const bx = x0 + bend2 * 0.85;
      const by = y1 - 3.5;
      const rx = 1.2 + 1.05 * nextRand();
      const ry = 3.8 + 4.8 * nextRand();
      const bg = c.createRadialGradient(bx, by, 0, bx, by, ry);
      bg.addColorStop(0, `rgba(255,255,255,${Math.min(0.82, peakA * 1.18).toFixed(3)})`);
      bg.addColorStop(0.55, `rgba(255,255,255,${(peakA * 0.42).toFixed(3)})`);
      bg.addColorStop(1, 'rgba(255,255,255,0)');
      c.save();
      c.translate(bx, by);
      c.scale(rx / ry, 1);
      c.fillStyle = bg;
      c.beginPath();
      c.arc(0, 0, ry, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
  }
  c.globalAlpha = 1;

  // 3. Wide smooth 4-border C2 feathering to exact `alpha === 0` on all 4 outer edges
  const image = c.getImageData(0, 0, w, h);
  const data = image.data;
  for (let py = 0; py < h; py += 1) {
    const v = py / (h - 1);
    const fv = py === 0 || py === h - 1 ? 0 : (Math.sin(Math.PI * v) ** 1.45);
    for (let px = 0; px < w; px += 1) {
      const u = px / (w - 1);
      const fu = px === 0 || px === w - 1 ? 0 : (Math.sin(Math.PI * u) ** 1.45);
      const idx = (py * w + px) * 4;
      const masked = data[idx + 3] * fu * fv;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const dither = masked > 3 ? (((seed >>> 24) % 3) - 1) : 0;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = masked <= 0.4 ? 0 : Math.max(0, Math.min(255, Math.round(masked) + dither));
    }
  }
  c.putImageData(image, 0, 0);
  return new PIXI.Texture({ source: sourceOf(canvas) });
};
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

/* Packs cells of the given widths into rows no wider than maxRow; returns positions and the sheet size. */
const pack = (widths, cellH, maxRow) => {
  const spots = [];
  let x = 0;
  let y = 0;
  let width = 1;
  for (const w of widths) {
    if (x + w > maxRow && x > 0) {
      x = 0;
      y += cellH;
    }
    spots.push({ x, y });
    x += w;
    width = Math.max(width, x);
  }
  return { spots, width, height: y + cellH };
};

/** The glow is drawn at this fraction of the size (times the screen's pixel ratio, up to 1.5) and
 *  enlarged on the GPU. Half size keeps it smooth on high-DPI screens; lower read as smeared. */
const GLOW_RES = 0.5;

/**
 * Glyph atlas for a set of characters: a sharp white copy of each at full resolution, and a glowing
 * copy on a small separate sheet (scale its sprites by 1 / GLOW_RES). `font(px)` gives a CSS font.
 * The glow sheet is drawn by a separate call, `buildGlow()`, so the two can land in different frames.
 * Returns `{ get(char) -> { sharp, glow, width }, sharpSource, buildGlow() -> glowSource, destroy }`.
 */
const createGlyphAtlas = (chars, { font, size, dpr, glow = 0.22 }) => {
  const unique = [...new Set(chars.filter((char) => !/\s/u.test(char)))];
  const probe = measureContext();
  probe.font = font(size);
  const advances = unique.map((char) => probe.measureText(char).width);

  // Sharp sheet: a small pad is enough (no blur).
  const pad = Math.ceil(size * 0.12 + 2);
  const cellH = Math.ceil(size * 1.32 + pad * 2);
  const sharpW = advances.map((a) => Math.ceil(Math.max(a, size * 0.3) + pad * 2));
  const sharp = pack(sharpW, cellH, 2048);
  const sharpCanvas = makeCanvas(sharp.width * dpr, sharp.height * dpr);
  const sharpContext = sharpCanvas.getContext('2d');
  sharpContext.scale(dpr, dpr);
  sharpContext.font = font(size);
  sharpContext.textAlign = 'center';
  sharpContext.textBaseline = 'middle';
  sharpContext.fillStyle = '#ffffff';
  // Large glyphs are slow to rasterize: the sheet is filled a few characters per call.
  let drawn = 0;
  const drawSharp = (count = Infinity) => {
    const end = Math.min(unique.length, drawn + count);
    for (; drawn < end; drawn += 1) {
      sharpContext.fillText(unique[drawn], sharp.spots[drawn].x + sharpW[drawn] / 2, sharp.spots[drawn].y + cellH / 2);
    }
    return drawn >= unique.length;
  };

  const sharpSource = sourceOf(sharpCanvas, dpr);
  const map = new Map(unique.map((char, i) => [char, {
    sharp: sub(sharpSource, sharp.spots[i].x, sharp.spots[i].y, sharpW[i], cellH),
    glow: null,
    width: advances[i],
  }]));
  // Dual-pass film halation sheet at GLOW_RES of the size: tight contour + soft outer aura, capped
  // so 300 px hero glyphs never balloon into muddy powder clouds.
  const gr = Math.min(1.5, dpr);
  const small = size * GLOW_RES;
  const blur = Math.max(1.5, Math.min(22, small * glow));
  const gPad = Math.ceil(blur * 2.45 + 6);
  const gCellH = Math.ceil(small * 1.32 + gPad * 2);
  const glowW = advances.map((a) => Math.ceil(Math.max(a, size * 0.3) * GLOW_RES + gPad * 2));
  const glowSheet = pack(glowW, gCellH, 1400);
  let glowCanvas = null;
  let glowContext = null;
  let glowDrawn = 0;
  let glowSource = null;
  /** Draws up to `count` more glow characters; returns the source once all are drawn, else null. */
  const buildGlow = (count = Infinity) => {
    if (glowSource) return glowSource;
    if (!glowCanvas) {
      glowCanvas = makeCanvas(glowSheet.width * gr, glowSheet.height * gr);
      glowContext = glowCanvas.getContext('2d');
      glowContext.scale(gr, gr);
      glowContext.font = font(small);
      glowContext.textAlign = 'center';
      glowContext.textBaseline = 'middle';
      glowContext.fillStyle = '#ffffff';
      glowContext.shadowColor = '#ffffff';
      glowContext.shadowOffsetX = 0;
      glowContext.shadowOffsetY = 0;
    }
    const end = Math.min(unique.length, glowDrawn + count);
    for (; glowDrawn < end; glowDrawn += 1) {
      const gx = glowSheet.spots[glowDrawn].x + glowW[glowDrawn] / 2;
      const gy = glowSheet.spots[glowDrawn].y + gCellH / 2;
      // Pass 1: soft film halation aura.
      glowContext.globalAlpha = 0.6;
      glowContext.shadowBlur = blur * gr;
      glowContext.fillText(unique[glowDrawn], gx, gy);
      // Pass 2: crisp stroke-hugging core light.
      glowContext.globalAlpha = 0.44;
      glowContext.shadowBlur = blur * 0.32 * gr;
      glowContext.fillText(unique[glowDrawn], gx, gy);
    }
    glowContext.globalAlpha = 1;
    if (glowDrawn < unique.length) return null;
    glowSource = sourceOf(glowCanvas, gr);
    unique.forEach((char, i) => {
      map.get(char).glow = sub(glowSource, glowSheet.spots[i].x, glowSheet.spots[i].y, glowW[i], gCellH);
    });
    return glowSource;
  };
  return {
    get: (char) => map.get(char) ?? null,
    sharpSource,
    drawSharp,
    buildGlow,
    destroy() {
      sharpSource.destroy();
      glowSource?.destroy();
    },
  };
};

/** One line of text as a single texture (labels, ruby furigana, titles), preserving native kerning. */
const createLabelTexture = (text, { font, size, dpr, letterSpacing = 0, vertical = false }) => {
  const probe = measureContext();
  probe.font = font;
  const str = String(text);
  const chars = Array.from(str);
  const pad = Math.ceil(size * 0.28 + 2);
  if (vertical) {
    const pitch = size * 1.06 + letterSpacing;
    const height = Math.max(size, chars.length * pitch);
    const canvas = makeCanvas((size * 1.36 + pad * 2) * dpr, (height + pad * 2) * dpr);
    const c = canvas.getContext('2d');
    c.scale(dpr, dpr);
    c.font = font;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#ffffff';
    const cx = pad + size * 0.68;
    chars.forEach((char, i) => {
      c.fillText(char, cx, pad + (i + 0.5) * pitch);
    });
    return new PIXI.Texture({ source: sourceOf(canvas, dpr) });
  }
  // Prefix difference preserves native pair kerning ("Hold", "To", "Away") while allowing custom tracking.
  let prefix = '';
  let prevW = 0;
  const advances = chars.map((char) => {
    prefix += char;
    const nextW = probe.measureText(prefix).width;
    const adv = Math.max(0, nextW - prevW);
    prevW = nextW;
    return adv;
  });
  const width = advances.reduce((sum, w) => sum + w, 0) + letterSpacing * Math.max(0, chars.length - 1);
  const canvas = makeCanvas((width + pad * 2) * dpr, (size * 1.48 + pad * 2) * dpr);
  const c = canvas.getContext('2d');
  c.scale(dpr, dpr);
  c.font = font;
  c.textBaseline = 'middle';
  c.fillStyle = '#ffffff';
  if (Math.abs(letterSpacing) < 0.05) {
    c.fillText(str, pad, pad + size * 0.74);
  } else {
    let x = pad;
    chars.forEach((char, i) => {
      c.fillText(char, x, pad + size * 0.74);
      x += advances[i] + letterSpacing;
    });
  }
  return new PIXI.Texture({ source: sourceOf(canvas, dpr) });
};
return { createParticleAtlas, createRadialTexture, createGrainTexture, createLightBladeTexture, createBokehOrbTexture, createRazorBladeTexture, createRainWashTexture, GLOW_RES, createGlyphAtlas, createLabelTexture };
})();

// ---- src/shots.mjs
const __shots = (() => {
// Shots: every sung line is a shot with its own layout, motion, camera,
// transition and decorations (the recipe comes from plan.mjs). A shot is built
// shortly before it appears and posed every frame as a pure function of song
// time: characters enter, are sung and leave by the motions in kinetic.mjs,
// the shot's container carries its camera move and transitions, and its
// decorations draw themselves on and off.
//
// Shots overlap during transitions; each has its own container, so a whip,
// a push-through or a dissolve is just two containers moving at once.

const { charTimings, wideShare } = __lyrics;
const { GLOW_RES, createGlyphAtlas, createLabelTexture, createRainWashTexture, createRazorBladeTexture } = __textures;
const { drawEmblem } = __emblems;
const { MOVING_KINDS, PAGES, layoutShot } = __layouts;
const { ENTER, EXIT, SING, blank, computeGlyphOpticalState, computePieceMotion, computeShotCameraPose, fitStagger, glowDensityScaleFor, isShutterShot, isSilkShot, isSnapLockIn, poolsFor, ranks, resetTransform, revealDurationFor, worldEdgeMask } = __kinetic;
const { hash01, hashString } = __random;
const { bump, clamp, easeInCubic, easeInOutCubic, easeOutCubic, easeOutExpo, easeOutQuart, easeSeptic, easeShutter, easeSwing, lerp, progress, shimmerWave, silkOut, smootherstep, smoothstep, softReveal } = __motion;
const { CONTAINER_OWNED_OUTS, DIORAMA_FOCAL, OUT_DURATION_BY_KIND, projectDiorama25D, resolveMetaphorFigureAnchor, sampleFloodCrestAlpha, sampleFloodWaveAlpha } = __fusion;
const { SCENE_PROFILES } = __curator;

// Shots are built this far ahead, one per frame, so a frame never pays for two builds and the
// texture uploads happen in a quiet frame instead of the one where the line appears.
const BUILD_AHEAD = 2.8;
const ATLAS_CACHE = 10;

const whiteSprite = (container) => {
  const sprite = new PIXI.Sprite(PIXI.Texture.WHITE);
  container.addChild(sprite);
  return sprite;
};
const poseBar = (sprite, x, y, w, h, alpha, tint, ax = 0.5, ay = 0.5, rotation = 0) => {
  sprite.visible = alpha > 0.003 && Math.abs(w) > 0.05 && Math.abs(h) > 0.05;
  if (!sprite.visible) return;
  sprite.anchor.set(ax, ay);
  sprite.position.set(x, y);
  sprite.width = w;
  sprite.height = h;
  sprite.rotation = rotation;
  sprite.alpha = Math.min(1, alpha);
  sprite.tint = tint;
};
const centered = (container, texture) => {
  const sprite = new PIXI.Sprite(texture);
  sprite.anchor.set(0.5);
  container.addChild(sprite);
  return sprite;
};
const mixNumber = (a, b, t) => {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const r = ((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * t;
  const g = ((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * t;
  const bl = (a & 255) + ((b & 255) - (a & 255)) * t;
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(bl);
};

const createShots = (env) => {
  const live = new Map();
  const wanted = new Map();
  let plan = null;
  let analysis = null;
  let song = null;
  const tmp = blank();

  const fonts = (fusionScene = null) => env.fonts(fusionScene);
  const fontAt = (weight, fusionScene = null) => (size) => `${weight} ${Math.max(1, size).toFixed(2)}px ${fonts(fusionScene).family}`;
  const safeOf = () => {
    const m = env.metrics();
    return m.safe ?? {
      left: m.W * 0.085,
      right: m.W * 0.915,
      top: m.H * 0.095,
      bottom: m.H * 0.84,
      w: m.W * 0.83,
      h: m.H * 0.745,
      cx: m.W * 0.5,
      cy: m.H * 0.455,
    };
  };

  // ---------------------------------------------------------------- decorations
  // Each returns update(t, s, frame) and draws in the shot's own coordinates (0,0 = stage center).

  /* Peripheral architectural beat pulse: strictly active ONLY in Engine B (`shutter`); 0 in Silk and Calm/Slow. */
  const beatPulseOf = (s, t, frame) => {
    if (!s.isShutter) return 0;
    const livePulse = clamp(frame?.pulse ?? 0, 0, 1.15);
    let cadence = 0;
    for (const w of s.wordInfo) {
      const dt = t - w.at;
      if (dt >= 0 && dt < 0.36) cadence = Math.max(cadence, Math.exp(-dt / 0.12) * 0.45);
    }
    return clamp(Math.max(livePulse, cadence), 0, 1.15);
  };

  /* A guide drawn around the main word: grows in gently, turns subtly, and breathes cleanly on shutter beats. */
  const guide = (s, g, { turn = 0.1, alpha = 0.28 } = {}) => {
    const piece = s.heroPiece;
    const spin = (hash01(hashString(s.shot.id), 53) - 0.5) * turn;
    return (t, _s, frame) => {
      const bp = beatPulseOf(s, t, frame);
      const grow = easeOutExpo(progress(t, s.shot.show + 0.15, 0.9));
      g.alpha = Math.min(0.85, alpha * (1 + 0.52 * bp) * s.presence(t) * grow);
      g.visible = g.alpha > 0.003;
      if (!g.visible) return;
      g.position.set(piece.x, piece.y);
      g.scale.set((0.78 + 0.22 * grow) * (1 + 0.032 * bp));
      g.rotation = piece.rotation + spin * progress(t, s.shot.show, Math.max(1, s.exitEnd - s.shot.show));
    };
  };

  const DECOR = {
    /* Fine watermark emblem behind the main word (viewport-safe anchored on `world` sheets; breath dash on `couplet`). */
    emblem(s, { colors, W, H }) {
      const safe = safeOf();
      const seed = hashString(s.shot.id);
      const radius = Math.min(safe.w, safe.h) * 0.32;
      const g = drawEmblem(s.shot.emblem, new PIXI.Graphics(), radius, seed);
      g.tint = colors.ink;
      s.back.addChild(g);
      const page = s.shot.layout === 'page' || s.shot.layout === 'vertical' || s.shot.layout === 'world';
      const away = (s.shot.mirror ? -1 : 1) * (s.shot.layout === 'vertical' ? -1 : 1);
      const offX = safe.cx - W * 0.5;
      const offY = safe.cy - H * 0.5;
      const piece = page ? { x: offX + away * safe.w * 0.25, y: offY } : s.heroPiece;
      const turn0 = hash01(seed, 52) * Math.PI * 2;
      const spin = (hash01(seed, 51) - 0.5) * (s.shot.calm ? 0.1 : 0.28);
      const swing = s.shot.calm ? 0 : 0.24;
      const sceneMul = SCENE_PROFILES[s.shot.fusionScene]?.emblemAlphaMul ?? 1;
      const base = (colors.daylight ? 0.12 : (s.shot.calm ? 0.11 : 0.15)) * (s.shot.layout === 'couplet' ? 0.52 : 1) * sceneMul;
      const breathBar = s.shot.layout === 'couplet' ? whiteSprite(s.back) : null;
      const isWorld = s.shot.layout === 'world';
      return (t, _s, frame) => {
        const bp = beatPulseOf(s, t, frame);
        const grow = easeOutCubic(progress(t, s.shot.show, s.shot.calm ? 2 : 1.2));
        const life = progress(t, s.shot.show, Math.max(1, s.exitEnd - s.shot.show));
        const pres = s.presence(t);
        g.alpha = base * (1 + 0.55 * bp) * pres * (0.35 + 0.65 * grow);
        g.visible = g.alpha > 0.003;
        if (g.visible) {
          const inv = isWorld ? 1 / Math.max(0.5, s.root.scale.x) : 1;
          const ox = isWorld ? (W / 2 - s.root.position.x) * inv : 0;
          const oy = isWorld ? (H / 2 - s.root.position.y) * inv : 0;
          g.position.set(ox + piece.x * inv, oy + piece.y * inv);
          g.scale.set((0.88 + 0.12 * grow + 0.03 * life) * (1 + 0.028 * bp) * inv);
          g.rotation = turn0 + spin * life + (1 - grow) * swing;
        }
        if (breathBar) {
          const midY = s.lineInfo.length >= 2 ? (s.lineInfo[0].y + s.lineInfo[1].y) * 0.5 : offY;
          poseBar(breathBar, offX, midY, 28 * grow * (1 + 0.35 * bp), 1, (colors.daylight ? 0.22 : 0.28) * (1 + 0.4 * bp) * pres, colors.accentNumber);
        }
      };
    },

    /* Editorial hairline grid + 1px safe-rect inset frame (never cuts across lyrics). */
    mesh(s, { colors, W, H }) {
      const safe = safeOf();
      const left = safe.left - W / 2 + safe.w * 0.015;
      const top = safe.top - H / 2 + safe.h * 0.02;
      const mw = safe.w * 0.97;
      const mh = safe.h * 0.96;
      const g = new PIXI.Graphics();
      for (let k = 1; k <= 5; k += 1) g.moveTo(left + (k / 6) * mw, top).lineTo(left + (k / 6) * mw, top + mh);
      for (let k = 1; k <= 3; k += 1) g.moveTo(left, top + (k / 4) * mh).lineTo(left + mw, top + (k / 4) * mh);
      g.stroke({ color: 0xffffff, width: 1, alpha: colors.daylight ? 0.042 : 0.055 });
      g.rect(left, top, mw, mh).stroke({ color: 0xffffff, width: 1, alpha: colors.daylight ? 0.11 : 0.14 });
      g.tint = colors.ink;
      s.back.addChild(g);
      return (t, _s, frame) => {
        const bp = beatPulseOf(s, t, frame);
        const d = easeOutExpo(progress(t, s.shot.show, 1.2));
        g.alpha = s.presence(t) * (0.45 + 0.55 * d) * (1 + 0.48 * bp);
        g.visible = g.alpha > 0.003;
        g.scale.set(1.02 - 0.02 * d);
      };
    },

    /* A five-line staff below the text bounding box, clearing upward note stems from all glyphs. */
    staff(s, { colors, W, H }) {
      const safe = safeOf();
      const piece = s.heroPiece;
      const textBottom = Math.max(s.bounds?.bottom ?? (piece.y + piece.h * 0.5), piece.y + piece.h * 0.5);
      const safeLimit = safe.bottom - H * 0.5;
      const roomBelow = Math.max(36, safeLimit - textBottom);
      const step = clamp(Math.min(piece.size * 0.088, (roomBelow - 16) / 5.4), 4.8, 9.5);
      const width = Math.min(safe.w * 0.82, Math.max((s.bounds?.w ?? safe.w * 0.56) * 1.06, safe.w * 0.54));
      const cx = safe.cx - W * 0.5;
      const staffY = Math.max(textBottom + step * 3.2 + 14, Math.min(textBottom + step * 3.8 + 18, safeLimit - step * 2.2));
      const g = new PIXI.Graphics();
      for (let k = 0; k < 5; k += 1) g.moveTo(-width / 2, (k - 2) * step).lineTo(width / 2, (k - 2) * step);
      g.stroke({ color: 0xffffff, width: 1, alpha: 0.16 });
      for (let k = 1; k < 4; k += 1) g.moveTo(-width / 2 + (k / 4) * width, -2 * step).lineTo(-width / 2 + (k / 4) * width, 2 * step);
      g.stroke({ color: 0xffffff, width: 1, alpha: 0.1 });
      g.moveTo(-width / 2 + 5, -2 * step).lineTo(-width / 2 + 5, 2 * step).stroke({ color: 0xffffff, width: 2, alpha: 0.25 });
      g.moveTo(width / 2 - 6, -2 * step).lineTo(width / 2 - 6, 2 * step).stroke({ color: 0xffffff, width: 1, alpha: 0.25 });
      g.moveTo(width / 2 - 2, -2 * step).lineTo(width / 2 - 2, 2 * step).stroke({ color: 0xffffff, width: 2.4, alpha: 0.25 });
      g.tint = colors.ink;
      const root = new PIXI.Container();
      root.addChild(g);
      const seed = hashString(s.shot.id);
      const notes = s.wordInfo.map((word, k) => {
        const note = new PIXI.Graphics();
        const line = Math.floor(hash01(seed, k, 71) * 7) - 3;
        const up = line < 0;
        note.ellipse(0, 0, step * 0.52, step * 0.38).fill({ color: 0xffffff });
        note.moveTo(up ? -step * 0.48 : step * 0.48, 0).lineTo(up ? -step * 0.48 : step * 0.48, up ? step * 2.25 : -step * 2.25).stroke({ color: 0xffffff, width: 1.1 });
        note.position.set(-width / 2 + ((k + 0.5) / Math.max(1, s.wordInfo.length)) * width * 0.88 + width * 0.06, (line * step) / 2);
        note.rotation = -0.24;
        note.tint = colors.accentNumber;
        root.addChild(note);
        return { note, at: word.at };
      });
      s.back.addChild(root);
      return (t) => {
        const a = s.presence(t);
        root.visible = a > 0.003;
        if (!root.visible) return;
        root.position.set(cx, staffY);
        g.alpha = a * easeOutExpo(progress(t, s.shot.show, 1));
        for (const { note, at } of notes) {
          const lit = smoothstep(at - 0.08, at + 0.18, t);
          const pop = Math.sin(Math.PI * progress(t, at - 0.04, 0.36));
          note.alpha = a * (0.18 + 0.5 * lit);
          note.scale.set(1 + 0.18 * pop);
        }
      };
    },

    /* Delicate corner micro-marks placed strictly in the negative space outside the text bounding box. */
    squares(s, { colors, W, H }) {
      const safe = safeOf();
      const seed = hashString(s.shot.id);
      const b = s.bounds ?? { left: -120, right: 120, top: -60, bottom: 60 };
      const pad = 28;
      const sLeft = safe.left - W / 2 + 12;
      const sRight = safe.right - W / 2 - 12;
      const sTop = safe.top - H / 2 + 12;
      const sBottom = safe.bottom - H / 2 - 12;
      const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
      const marks = corners.map(([cx, cy], k) => {
        let x = cx < 0
          ? lerp(sLeft, Math.max(sLeft + 8, b.left - pad), 0.25 + 0.6 * hash01(seed, k, 61))
          : lerp(Math.min(sRight - 8, b.right + pad), sRight, 0.15 + 0.6 * hash01(seed, k, 61));
        let y = cy < 0
          ? lerp(sTop, Math.max(sTop + 8, b.top - pad), 0.25 + 0.6 * hash01(seed, k, 62))
          : lerp(Math.min(sBottom - 8, b.bottom + pad), sBottom, 0.15 + 0.6 * hash01(seed, k, 62));
        // Double-guard: if text fills almost to the safe edge on one axis, push the mark into the corner margin.
        if (x > b.left - pad && x < b.right + pad && y > b.top - pad && y < b.bottom + pad) {
          x = cx < 0 ? sLeft + 4 : sRight - 4;
          y = cy < 0 ? sTop + 4 : sBottom - 4;
        }
        return {
          sprite: whiteSprite(s.back),
          x,
          y,
          size: 3.6 + 2.6 * hash01(seed, k, 63),
          rot: k % 2 === 0 ? Math.PI / 4 : 0,
          at: s.shot.show + 0.22 + k * 0.18,
        };
      });
      const baseAlpha = colors.daylight ? 0.18 : 0.22;
      return (t, _s, frame) => {
        const bp = beatPulseOf(s, t, frame);
        for (const m of marks) {
          const w = m.size * (1 + 1.65 * bp);
          const h = lerp(m.size, 1.5, clamp(bp * 0.55));
          poseBar(m.sprite, m.x, m.y, w, h, baseAlpha * (1 + 0.65 * bp) * s.presence(t) * smoothstep(m.at, m.at + 0.6, t), colors.accentNumber, 0.5, 0.5, m.rot);
        }
      };
    },

    /* 云阶's hair lines: strictly placed in outer row margins with >= 82px clearance from EVERY glyph piece (zero piercing!). */
    guides(s, { colors, W }) {
      const safe = safeOf();
      const sLeft = safe.left - W / 2 + 10;
      const sRight = safe.right - W / 2 - 10;
      const rows = [];
      for (const piece of s.pieces) {
        const row = rows.find((r) => Math.abs(r.y - piece.y) < Math.max(r.h, piece.h) * 0.58);
        if (row) row.list.push(piece);
        else rows.push({ y: piece.y, h: piece.h, list: [piece] });
      }
      const marks = [];
      rows.forEach((row, rIdx) => {
        const sorted = [...row.list].sort((a, b) => a.x - b.x);
        const leftSide = rIdx % 2 === 0;
        const anchorPiece = leftSide ? sorted[0] : sorted[sorted.length - 1];
        const gap = Math.max(84, anchorPiece.size * 0.9);
        const x = leftSide ? anchorPiece.x - anchorPiece.w / 2 - gap : anchorPiece.x + anchorPiece.w / 2 + gap;
        if (x < sLeft || x > sRight) return;
        const barH = anchorPiece.h * 0.82;
        const clear = s.pieces.every((other) => {
          if (Math.abs(anchorPiece.y - other.y) > (barH * 0.5 + other.h * 0.5 + 28)) return true;
          return x <= other.x - other.w * 0.5 - 82 || x >= other.x + other.w * 0.5 + 82;
        });
        if (!clear) return;
        marks.push({ piece: anchorPiece, x, barH, bar: whiteSprite(s.back) });
      });
      if (!marks.length) return null;
      const baseAlpha = colors.daylight ? 0.24 : 0.32;
      return (t, _s, frame) => {
        const bp = beatPulseOf(s, t, frame);
        for (const { piece, x, barH, bar } of marks) {
          const grow = easeOutCubic(progress(t, piece.first - 0.2, 0.4));
          poseBar(bar, x, piece.y, 1, barH * grow * (1 + 0.22 * bp), baseAlpha * (1 + 0.45 * bp) * s.presence(t), colors.accentNumber, 0.5, 0.5, piece.rotation);
        }
      };
    },

    /* A ring with a crosshair behind the main word, strictly clamped inside safeRect height. */
    crosshair(s, { colors }) {
      const safe = safeOf();
      const piece = s.heroPiece;
      const r = Math.min(Math.max(piece.w, piece.h) * 0.46, safe.h * 0.35, safe.w * 0.35);
      const g = new PIXI.Graphics();
      g.circle(0, 0, r).stroke({ color: 0xffffff, width: 1.1, alpha: 0.58 });
      g.circle(0, 0, r * 1.07).stroke({ color: 0xffffff, width: 0.8, alpha: 0.24 });
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) g.moveTo(dx * r * 0.86, dy * r * 0.86).lineTo(dx * r * 1.24, dy * r * 1.24);
      g.stroke({ color: 0xffffff, width: 1, alpha: 0.52 });
      g.tint = colors.accentNumber;
      s.back.addChild(g);
      return guide(s, g, { turn: 0.36, alpha: colors.daylight ? 0.22 : 0.28 });
    },

    /* A diamond hairline frame around the main word, clamped so vertices never poke adjacent rows or clip. */
    diamondFrame(s, { colors }) {
      const safe = safeOf();
      const piece = s.heroPiece;
      const side = Math.min(Math.max(piece.w, piece.h) * 0.68, safe.h * 0.48, safe.w * 0.48);
      const g = new PIXI.Graphics();
      g.rect(-side / 2, -side / 2, side, side).stroke({ color: 0xffffff, width: 1.1, alpha: 0.52 });
      g.rect(-side * 0.45, -side * 0.45, side * 0.9, side * 0.9).stroke({ color: 0xffffff, width: 0.8, alpha: 0.22 });
      const wrap = new PIXI.Container();
      g.rotation = Math.PI / 4;
      wrap.addChild(g);
      g.tint = colors.ink;
      s.back.addChild(wrap);
      return guide(s, wrap, { turn: 0.22, alpha: colors.daylight ? 0.22 : 0.28 });
    },

    /* Two delicate arches over and under the main word, clamped inside safeRect. */
    arches(s, { colors }) {
      const safe = safeOf();
      const piece = s.heroPiece;
      const r = Math.min(Math.max(piece.w, piece.h) * 0.45, safe.h * 0.32, safe.w * 0.35);
      const off = Math.min(Math.min(piece.w, piece.h) * 0.56, safe.h * 0.16);
      const g = new PIXI.Graphics();
      g.arc(0, -off, r, Math.PI * 1.08, Math.PI * 1.92).stroke({ color: 0xffffff, width: 1.1, alpha: 0.52 });
      g.arc(0, off, r, Math.PI * 0.08, Math.PI * 0.92).stroke({ color: 0xffffff, width: 1.1, alpha: 0.52 });
      g.arc(0, -off, r * 1.07, Math.PI * 1.16, Math.PI * 1.84).stroke({ color: 0xffffff, width: 0.8, alpha: 0.22 });
      g.tint = colors.ink;
      s.back.addChild(g);
      return guide(s, g, { turn: 0.06, alpha: colors.daylight ? 0.22 : 0.28 });
    },

    underline(s, { colors }) {
      const piece = s.heroPiece;
      const bar = whiteSprite(s.front);
      const first = piece.first;
      const last = piece.last;
      const thickness = clamp(piece.size * 0.022, 1, 2);
      const baseAlpha = colors.daylight ? 0.46 : 0.58;
      return (t, _s, frame) => {
        const bp = beatPulseOf(s, t, frame);
        const sung = easeOutCubic(progress(t, first - 0.06, Math.max(0.28, last - first)));
        const out = easeInCubic(progress(t, s.exitStart, 0.2));
        const bokehFade = 1 - smoothstep(0.1, 0.42, t > s.shot.start ? (s.transBlur ?? 0) : 0);
        const ext = piece.size * 0.24 * bp * sung;
        const cos = Math.cos(piece.rotation);
        const sin = Math.sin(piece.rotation);
        const ux = piece.x - (piece.w / 2 + ext * 0.5) * cos - piece.h * 0.52 * sin;
        const uy = piece.y - (piece.w / 2 + ext * 0.5) * sin + piece.h * 0.52 * cos;
        poseBar(bar, ux, uy, (piece.w * sung + ext) * (1 - out), thickness, Math.min(0.92, baseAlpha * (1 + 0.45 * bp) * s.presence(t) * bokehFade), colors.accentNumber, 0, 0.5, piece.rotation);
      };
    },

    frame(s, { colors, W }) {
      const piece = s.heroPiece;
      // Semantic protection: if heroPiece shares its horizontal row with another word, never slice
      // a vertical box edge through the middle of the sentence — gracefully use an underline instead.
      const sharesRow = s.pieces.some((p) => p !== piece && Math.abs(p.y - piece.y) < Math.max(p.h, piece.h) * 0.62);
      if (sharesRow) return DECOR.underline(s, { colors });

      const safe = safeOf();
      const variant = Math.floor(hash01(hashString(s.shot.id), 41) * 3);
      const pad = Math.min(piece.size * 0.19, 20);
      const maxHalfW = Math.max(
        piece.w * 0.5 + 4,
        Math.min(piece.x - (safe.left - W / 2) - 6, (safe.right - W / 2) - piece.x - 6),
      );
      const w = Math.min(piece.w + pad * 2, maxHalfW * 2);
      const h = piece.h + pad * 0.72;
      const cos = Math.cos(piece.rotation);
      const sin = Math.sin(piece.rotation);
      const at = (dx, dy) => [piece.x + dx * cos - dy * sin, piece.y + dx * sin + dy * cos];
      const baseAlpha = colors.daylight ? 0.22 : 0.28;

      if (variant === 0) {
        // 1px corner hairlines growing subtly from the four corners and extending cleanly on shutter beats.
        const bars = Array.from({ length: 8 }, () => whiteSprite(s.front));
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        return (t, _s, frame) => {
          const bp = beatPulseOf(s, t, frame);
          const draw = easeOutExpo(progress(t, s.shot.show + 0.18, 0.7));
          const arm = Math.min(w, h) * 0.26 * draw * (1 + 0.34 * bp);
          const a = baseAlpha * (1 + 0.52 * bp) * s.presence(t);
          const tint = mixNumber(colors.ink, colors.accentNumber, clamp(bp * 0.65));
          corners.forEach(([sx, sy], c) => {
            const [x, y] = at((sx * w) / 2, (sy * h) / 2);
            poseBar(bars[c * 2], x, y, arm, 1, a, tint, sx < 0 ? 0 : 1, 0.5, piece.rotation);
            poseBar(bars[c * 2 + 1], x, y, 1, arm, a, tint, 0.5, sy < 0 ? 0 : 1, piece.rotation);
          });
        };
      }

      if (variant === 2) {
        // Editorial dual hairlines: two crisp 1px horizontal rules with beat-synced axial extension.
        const topBar = whiteSprite(s.front);
        const botBar = whiteSprite(s.front);
        return (t, _s, frame) => {
          const bp = beatPulseOf(s, t, frame);
          const draw = easeOutExpo(progress(t, s.shot.show + 0.16, 0.75));
          const span = Math.min(w, piece.w * 0.58 * draw * (1 + 0.32 * bp));
          const a = baseAlpha * 0.95 * (1 + 0.52 * bp) * s.presence(t);
          const tint = mixNumber(colors.ink, colors.accentNumber, clamp(bp * 0.65));
          const [tx, ty] = at(0, -h / 2);
          const [bx, by] = at(0, h / 2);
          poseBar(topBar, tx, ty, span, 1, a, tint, 0.5, 0.5, piece.rotation);
          poseBar(botBar, bx, by, span, 1, a, tint, 0.5, 0.5, piece.rotation);
        };
      }

      // Sleek 1px editorial hairline box.
      const edges = [[-w / 2, -h / 2, w / 2, -h / 2], [w / 2, -h / 2, w / 2, h / 2], [w / 2, h / 2, -w / 2, h / 2], [-w / 2, h / 2, -w / 2, -h / 2]];
      const segments = edges.map(([x0, y0, x1, y1], e) => ({ e, x0, y0, x1, y1, bar: whiteSprite(s.front) }));
      return (t, _s, frame) => {
        const bp = beatPulseOf(s, t, frame);
        const a = baseAlpha * 0.88 * (1 + 0.5 * bp) * s.presence(t);
        const tint = mixNumber(colors.ink, colors.accentNumber, clamp(bp * 0.6));
        for (const seg of segments) {
          const reach = clamp(progress(t, s.shot.show + 0.15 + seg.e * 0.11, 0.35));
          const len = Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0) * reach;
          const angle = Math.atan2(seg.y1 - seg.y0, seg.x1 - seg.x0) + piece.rotation;
          const [x, y] = at(seg.x0, seg.y0);
          poseBar(seg.bar, x, y, len, 1, a, tint, 0, 0.5, angle);
        }
      };
    },

    /* Manuscript margin rule (or duet dialogue side-ticks when two singers alternate on a page). */
    margin(s, { colors, W }) {
      const safe = safeOf();
      const size = s.pieces[0].size;
      if (s.hasDuetLines) {
        const ticks = s.lineInfo.map((line) => ({ ...line, bar: whiteSprite(s.front) }));
        return (t) => {
          const a = s.presence(t);
          for (const tick of ticks) {
            if (!tick.singer) continue;
            const rightSide = tick.singer === 2;
            const edgeX = rightSide
              ? Math.min(safe.right - W / 2 - 4, tick.maxX + size * 0.55)
              : Math.max(safe.left - W / 2 + 4, tick.minX - size * 0.55);
            const p = easeOutCubic(progress(t, tick.enterAt, 0.45));
            const now = t < tick.pastAt ? 1 : 1 - 0.6 * smoothstep(tick.pastAt, tick.pastAt + 0.6, t);
            poseBar(tick.bar, edgeX, tick.y, size * 0.36 * p, 1, 0.36 * a * now, rightSide ? (colors.secondaryNumber ?? colors.accentNumber) : colors.accentNumber, rightSide ? 0 : 1, 0.5);
          }
        };
      }
      const right = s.shot.mirror;
      const rawEdge = right
        ? Math.max(...s.pieces.map((p) => p.x + p.w / 2)) + size * 0.72
        : Math.min(...s.pieces.map((p) => p.x - p.w / 2)) - size * 0.72;
      const edge = clamp(rawEdge, safe.left - W / 2 + 6, safe.right - W / 2 - 6);
      const top = Math.min(...s.pieces.map((p) => p.y - p.h / 2)) - size * 0.18;
      const bottom = Math.max(...s.pieces.map((p) => p.y + p.h / 2)) + size * 0.18;
      const rule = whiteSprite(s.front);
      const ticks = s.lineInfo.map((line) => ({ ...line, bar: whiteSprite(s.front) }));
      return (t) => {
        const a = s.presence(t);
        poseBar(rule, edge, top, 1, (bottom - top) * easeOutExpo(progress(t, s.shot.show, 1.8)), 0.24 * a, colors.ink, 0.5, 0);
        for (const tick of ticks) {
          const p = easeOutCubic(progress(t, tick.enterAt, 0.5));
          const now = t < tick.pastAt ? 1 : 1 - 0.6 * smoothstep(tick.pastAt, tick.pastAt + 0.6, t);
          poseBar(tick.bar, edge, tick.y, size * 0.4 * p, 1.1, 0.58 * a * now, colors.accentNumber, right ? 0 : 1, 0.5);
        }
      };
    },

    /* Manuscript paper for a vertical page: column lines and a top and bottom rule, drawn right to left. */
    grid(s, { colors }) {
      const columns = s.pieces;
      const size = columns[0].size;
      const half = size * 0.925;
      const top = Math.min(...columns.map((p) => p.y - p.h / 2)) - size * 0.45;
      const bottom = Math.max(...columns.map((p) => p.y + p.h / 2)) + size * 0.45;
      const xs = [columns[0].x + half, ...columns.map((p) => p.x - half)];
      const lines = xs.map((x, i) => ({ x, i, bar: whiteSprite(s.back) }));
      const edges = [top, bottom].map((y) => ({ y, bar: whiteSprite(s.back) }));
      return (t) => {
        const a = s.presence(t);
        for (const line of lines) poseBar(line.bar, line.x, top, 1, (bottom - top) * easeOutExpo(progress(t, s.shot.show + line.i * 0.08, 1.4)), 0.22 * a, colors.accentNumber, 0.5, 0);
        const across = easeOutExpo(progress(t, s.shot.show + 0.1, 1.6));
        for (const edge of edges) poseBar(edge.bar, xs[0], edge.y, (xs[0] - xs[xs.length - 1]) * across, 1, 0.3 * a, colors.accentNumber, 1, 0.5);
      };
    },

    rule(s, { colors, W, H }) {
      const safe = safeOf();
      const piece = s.mainPiece;
      const b = s.bounds ?? { left: piece.x - piece.w / 2, right: piece.x + piece.w / 2 };
      const right = s.shot.mirror;
      const gap = Math.max(88, piece.size * 0.9);
      const x = right ? b.right + gap : b.left - gap;
      if (x < safe.left - W / 2 + 10 || x > safe.right - W / 2 - 10) return null;
      const clear = s.pieces.every((p) => x <= p.x - p.w * 0.5 - 82 || x >= p.x + p.w * 0.5 + 82);
      if (!clear) return null;
      const bar = whiteSprite(s.front);
      return (t, _s, frame) => {
        const bp = beatPulseOf(s, t, frame);
        const draw = easeOutExpo(progress(t, s.shot.show, 1.2));
        poseBar(bar, x, piece.y + piece.size * 0.7, 1, H * 0.42 * draw * (1 + 0.14 * bp), 0.32 * (1 + 0.45 * bp) * s.presence(t), colors.ink, 0.5, 1);
      };
    },

    /* Montage Shutter (Engine B v2) peripheral 1px vernier beat caliper rails: strictly exclusive to Metaphor! */
    shutterRail(s, { colors, W, H }) {
      if (s.shot.fusionScene !== 'metaphor') return null;
      const safe = safeOf();
      const b = s.bounds ?? { top: -80, bottom: 80 };
      const isWorld = s.shot.layout === 'world';
      const leftX = safe.left - W / 2 + 8;
      const rightX = safe.right - W / 2 - 8;
      const topY = isWorld
        ? safe.top - H / 2 + 10
        : clamp(Math.min(safe.top - H / 2 + 6, b.top - 22), -H / 2 + 22, H / 2 - 28);
      const botY = isWorld
        ? safe.bottom - H / 2 - 10
        : clamp(Math.max(safe.bottom - H / 2 - 6, b.bottom + 22), -H / 2 + 28, H / 2 - 22);
      const baseSpan = clamp(safe.w * 0.088, 56, 96);
      const topRail = whiteSprite(s.back);
      const topSub = whiteSprite(s.back);
      const topTick = whiteSprite(s.back);
      const topNode = whiteSprite(s.back);
      const botRail = whiteSprite(s.back);
      const botSub = whiteSprite(s.back);
      const botTick = whiteSprite(s.back);
      const botNode = whiteSprite(s.back);
      const baseAlpha = colors.daylight ? 0.25 : 0.29;
      const restTint = mixNumber(colors.ink, colors.accentNumber, 0.45);
      const warmPeak = colors.daylight
        ? colors.accentNumber
        : mixNumber(colors.accentNumber, colors.hot ?? 0xfff2da, 0.2);
      return (t, _s, frame) => {
        const bp = beatPulseOf(s, t, frame);
        const pres = s.presence(t);
        const enter = easeShutter(progress(t, s.shot.show + 0.04, 0.32));
        const span = baseSpan * enter * (1 + 1.05 * bp);
        const subSpan = baseSpan * 0.46 * enter * (1 + 0.65 * bp);
        const a = Math.min(0.94, baseAlpha * (1 + 1.72 * bp) * pres);
        const tint = mixNumber(restTint, warmPeak, clamp(bp * 1.15));
        const subTint = mixNumber(colors.ink, warmPeak, clamp(bp * 0.72));
        const inv = isWorld ? 1 / Math.max(0.5, s.root.scale.x) : 1;
        const ox = isWorld ? (W / 2 - s.root.position.x) * inv : 0;
        const oy = isWorld ? (H / 2 - s.root.position.y) * inv : 0;
        const lx = ox + leftX * inv;
        const rx = ox + rightX * inv;
        const ty = oy + topY * inv;
        const by = oy + botY * inv;
        const sp = span * inv;
        const ssp = subSpan * inv;
        const h1 = 1.3 * inv;
        const tickH = 7 * inv;
        const nodeS = (3.2 + 1.8 * bp) * inv;
        poseBar(topRail, lx, ty, sp, h1, a, tint, 0, 0.5);
        poseBar(topSub, lx, ty + 4.5 * inv, ssp, 0.95 * inv, a * (0.58 + 0.2 * bp), subTint, 0, 0.5);
        poseBar(topTick, lx, ty, h1, tickH, Math.min(0.98, a * 1.14), tint, 0.5, 0.5);
        poseBar(topNode, lx + sp, ty, nodeS, nodeS, Math.min(1, a * (0.9 + 0.55 * bp)), warmPeak, 0.5, 0.5, Math.PI / 4);
        poseBar(botRail, rx, by, sp, h1, a, tint, 1, 0.5);
        poseBar(botSub, rx, by - 4.5 * inv, ssp, 0.95 * inv, a * (0.58 + 0.2 * bp), subTint, 1, 0.5);
        poseBar(botTick, rx, by, h1, tickH, Math.min(0.98, a * 1.14), tint, 0.5, 0.5);
        poseBar(botNode, rx - sp, by, nodeS, nodeS, Math.min(1, a * (0.9 + 0.55 * bp)), warmPeak, 0.5, 0.5, Math.PI / 4);
      };
    },

    leak(s, { colors, W, H }) {
      const sprite = centered(s.back, env.radial);
      sprite.blendMode = colors.daylight || colors.transparent ? 'normal' : 'add';
      sprite.tint = colors.warm;
      const side = s.shot.mirror ? -1 : 1;
      return (t) => {
        const p = progress(t, s.shot.show - 0.2, 2.4);
        sprite.visible = p > 0 && p < 1;
        if (!sprite.visible) return;
        sprite.position.set(side * lerp(-W * 0.55, W * 0.55, easeInOutCubic(p)), lerp(-H * 0.1, H * 0.05, p));
        sprite.width = W * 0.9;
        sprite.height = H * 0.9;
        sprite.alpha = (colors.daylight ? 0.12 : 0.22) * bump(p);
      };
    },

    /* Gene 1 (Hanabi v3): tactile 35mm cinema film strip (9 crisp 5.4x9.2px KS rounded perforations + dual guide rails) + opposite 3.8px Morandi dual color-card strip. */
    hanabiStrip(s, { colors, W }) {
      const safe = safeOf();
      const side = s.shot.mirror ? 1 : -1;
      const stripX = side < 0 ? (safe.left - W / 2 + 16) : (safe.right - W / 2 - 16);
      const oppX = -stripX;
      const spanH = Math.min(safe.h * 0.64, 342);
      const cardH = Math.min(safe.h * 0.28, 168);
      const rail = whiteSprite(s.back);
      const outerRail = whiteSprite(s.back);
      const cardTop = whiteSprite(s.back);
      const cardBot = whiteSprite(s.back);
      const sprockets = new PIXI.Graphics();
      for (let idx = 0; idx < 9; idx += 1) {
        const hy = ((idx - 4) / 4.25) * (spanH * 0.45);
        sprockets.roundRect(-2.7, hy - 4.6, 5.4, 9.2, 1.75);
      }
      sprockets.fill({ color: 0xffffff, alpha: 1 });
      sprockets.tint = colors.daylight ? colors.accentNumber : mixNumber(colors.accentNumber, 0xffe4b8, 0.35);
      s.back.addChild(sprockets);
      const tintA = colors.particle(s.shot.paragraph);
      const tintB = colors.particle(s.shot.paragraph + 1);
      const baseA = colors.daylight ? 0.42 : 0.58;
      const isChorus = Boolean(s.shot.climax || s.shot.energy >= 0.68);
      return (t, _s, frame) => {
        const pres = s.presence(t);
        const grow = easeOutExpo(progress(t, s.shot.show + 0.05, 0.55));
        const pulseBreath = isChorus ? clamp(frame?.pulse ?? 0, 0, 1) * 0.14 : 0;
        poseBar(outerRail, stripX - side * 5.2, 0, 1.5, spanH * grow, baseA * 0.72 * pres, tintA);
        poseBar(rail, stripX + side * 6.4, 0, 1.15, spanH * 0.94 * grow, baseA * 0.56 * pres, tintB);
        sprockets.alpha = Math.min(1, (baseA + pulseBreath * 0.5) * pres * grow);
        sprockets.visible = sprockets.alpha > 0.004;
        if (sprockets.visible) {
          sprockets.position.set(stripX + side * 0.6, 0);
          sprockets.scale.set(1, 0.85 + 0.15 * grow);
        }
        // Opposite echoing dual-tone Morandi color-card strip (3.8px tactile width, 0.000px zero displacement, pure alpha breath on chorus).
        const cardAlpha = Math.min(0.95, (baseA * 0.88 + pulseBreath) * pres * grow);
        poseBar(cardTop, oppX, -cardH * 0.25, 3.8, cardH * 0.5 * grow, cardAlpha, tintA);
        poseBar(cardBot, oppX, cardH * 0.28, 3.8, cardH * 0.42 * grow, cardAlpha * 0.9, tintB);
      };
    },

    /* Gene 2 (Lumiere v3): crystalline 4-ray cross-star flare + outward geometric arc + diagonal twin star, with dramatic 1.52x chorus bloom escalation. */
    lumiereStar(s, { colors, W, H }) {
      const safe = safeOf();
      const b = s.bounds ?? { left: -120, right: 120, top: -60, bottom: 60 };
      const side = s.shot.mirror ? -1 : 1;
      const sL = safe.left - W / 2 + 26;
      const sR = safe.right - W / 2 - 26;
      const sT = safe.top - H / 2 + 26;
      const sB = safe.bottom - H / 2 - 28;
      const sx = clamp(side > 0 ? Math.max(b.right + 86, Math.min(b.right + 124, sR)) : Math.min(b.left - 86, Math.max(b.left - 124, sL)), sL, sR);
      const sy = clamp(b.top - 52, sT, sB);
      const subX = clamp(side > 0 ? Math.min(b.left - 76, Math.max(b.left - 108, sL)) : Math.max(b.right + 76, Math.min(b.right + 108, sR)), sL, sR);
      const subY = clamp(b.bottom + 46, sT, sB);
      const isChorus = Boolean(s.shot.climax || s.shot.energy >= 0.54);
      const chorusExpand = isChorus ? 1.54 : 0.96;
      const arcR = clamp(Math.min(safe.w, safe.h) * (isChorus ? 0.125 : 0.088), 28, 72);
      const arc = new PIXI.Graphics();
      arc.arc(0, 0, arcR, side > 0 ? -Math.PI * 0.72 : Math.PI * 0.88, side > 0 ? Math.PI * 0.12 : Math.PI * 1.72)
        .stroke({ color: 0xffffff, width: isChorus ? 1.25 : 0.95, alpha: isChorus ? 0.62 : 0.4 });
      if (isChorus) {
        arc.arc(0, 0, arcR * 0.74, side > 0 ? -Math.PI * 0.52 : Math.PI * 1.08, side > 0 ? -Math.PI * 0.04 : Math.PI * 1.54)
          .stroke({ color: 0xffffff, width: 0.85, alpha: 0.36 });
      }
      arc.tint = colors.accentNumber;
      arc.position.set(sx, sy);
      s.back.addChild(arc);
      const hRay = whiteSprite(s.front);
      const vRay = whiteSprite(s.front);
      const d1 = whiteSprite(s.front);
      const d2 = whiteSprite(s.front);
      const coreDiamond = whiteSprite(s.front);
      const subHRay = whiteSprite(s.front);
      const subVRay = whiteSprite(s.front);
      const halo = centered(s.back, env.radial);
      halo.blendMode = colors.daylight || colors.transparent ? 'normal' : 'add';
      halo.tint = colors.daylight ? mixNumber(colors.accentNumber, 0xfff5dc, 0.45) : (colors.glow ?? colors.accentNumber);
      const starTint = colors.daylight ? colors.accentNumber : mixNumber(colors.accentNumber, 0xffffff, isChorus ? 0.7 : 0.55);
      return (t) => {
        const pres = s.presence(t);
        const grow = smootherstep(progress(t, s.shot.show + 0.08, 0.8));
        const phase = t * 2.6 + s.shot.paragraph * 1.7;
        const twinkle = 0.8 + 0.2 * Math.sin(phase);
        const twinkleOpp = 0.76 + 0.24 * Math.sin(phase + Math.PI);
        const baseStarA = colors.daylight ? (isChorus ? 0.56 : 0.36) : (isChorus ? 0.86 : 0.52);
        const a = baseStarA * pres * grow * twinkle;
        arc.alpha = pres * grow * (colors.daylight ? (isChorus ? 0.5 : 0.32) : (isChorus ? 0.68 : 0.42));
        arc.visible = arc.alpha > 0.003;
        arc.scale.set(0.86 + 0.14 * grow);
        const span = (28 + 16 * grow) * chorusExpand * twinkle;
        const rayW = isChorus ? 1.55 : 1.15;
        poseBar(hRay, sx, sy, span, rayW, a, starTint, 0.5, 0.5, 0);
        poseBar(vRay, sx, sy, rayW, span * 0.94, a, starTint, 0.5, 0.5, 0);
        poseBar(d1, sx, sy, span * (isChorus ? 0.52 : 0.4), 1.0, a * (isChorus ? 0.74 : 0.56), starTint, 0.5, 0.5, Math.PI / 4);
        poseBar(d2, sx, sy, span * (isChorus ? 0.52 : 0.4), 1.0, a * (isChorus ? 0.74 : 0.56), starTint, 0.5, 0.5, -Math.PI / 4);
        poseBar(coreDiamond, sx, sy, isChorus ? 4.4 : 2.8, isChorus ? 4.4 : 2.8, Math.min(1, a * 1.15), colors.daylight ? colors.accentNumber : 0xffffff, 0.5, 0.5, Math.PI / 4);
        // Diagonal echoing secondary star (expanded in chorus, π phase offset).
        const subMul = isChorus ? 0.56 : 0.4;
        const subSpan = span * subMul * (twinkleOpp / Math.max(0.5, twinkle));
        const subA = baseStarA * (isChorus ? 0.8 : 0.68) * pres * grow * twinkleOpp;
        poseBar(subHRay, subX, subY, subSpan, isChorus ? 1.2 : 0.95, subA, starTint, 0.5, 0.5, 0);
        poseBar(subVRay, subX, subY, isChorus ? 1.2 : 0.95, subSpan * 0.94, subA, starTint, 0.5, 0.5, 0);
        halo.visible = a > 0.01 && !colors.daylight;
        if (halo.visible) {
          halo.position.set(sx, sy);
          halo.width = span * (isChorus ? 2.8 : 2.0);
          halo.height = span * (isChorus ? 2.8 : 2.0);
          halo.alpha = a * (isChorus ? 0.42 : 0.24);
        }
      };
    },

    /* Gene 3 (Metaphor v2): enlarged 78–128px precision scientific/celestial/lattice/Feynman draft figures + 1px vernier ticks (>= 44px gap). */
    metaphorFigure(s, { colors, W, H }) {
      const safe = safeOf();
      const isWorld = s.shot.layout === 'world';
      const b = s.bounds ?? { left: -140, right: 140, top: -70, bottom: 70 };
      const kind = s.shot.metaphor?.figure ?? 'orbit';
      const baseRadius = clamp(Math.min(safe.w, safe.h) * 0.215, 78, 128);
      const placedAnchor = resolveMetaphorFigureAnchor({
        bounds: b,
        safe,
        radius: baseRadius,
        mirror: s.shot.mirror,
        isWorld,
        W,
        H,
        minGap: 56,
      });
      const { anchorX, anchorY, radius } = placedAnchor;
      const strokeTint = colors.daylight
        ? mixNumber(colors.ink, colors.accentNumber, 0.3)
        : mixNumber(0xeef3fc, colors.accentNumber, 0.34);
      const strokes = [];
      const addStroke = (drawFn, accent = false) => {
        const g = new PIXI.Graphics();
        drawFn(g);
        g.tint = accent ? mixNumber(strokeTint, colors.accentNumber, 0.42) : strokeTint;
        s.back.addChild(g);
        const born = s.shot.show + 0.02 + Math.floor(strokes.length / 2) * 0.055;
        strokes.push({ g, born });
        return g;
      };
      let orbiter = null;
      if (kind === 'orbit') {
        addStroke((g) => g.circle(0, 0, 3.4).fill({ color: 0xffffff, alpha: 0.78 }), true);
        [0.42, 0.72, 1.0].forEach((k, idx) => {
          addStroke((g) => g.circle(0, 0, radius * k).stroke({ color: 0xffffff, width: 1.15, alpha: 0.48 - idx * 0.07 }));
        });
        addStroke((g) => g.moveTo(0, 0).lineTo(radius * 0.84, -radius * 0.54).stroke({ color: 0xffffff, width: 1.1, alpha: 0.52 }), true);
        orbiter = addStroke((g) => g.circle(0, 0, 2.8).fill({ color: 0xffffff, alpha: 0.88 }), true);
      } else if (kind === 'starmap') {
        const pts = [[-0.78, 0.32], [-0.36, -0.24], [0.06, 0.14], [0.46, -0.44], [0.82, -0.12]];
        pts.forEach(([px, py], idx) => {
          addStroke((g) => {
            g.circle(px * radius, py * radius, idx === 1 ? 3 : 2.2).fill({ color: 0xffffff, alpha: 0.78 });
            if (idx > 0) {
              g.moveTo(pts[idx - 1][0] * radius, pts[idx - 1][1] * radius)
                .lineTo(px * radius, py * radius)
                .stroke({ color: 0xffffff, width: 1.1, alpha: 0.48 });
            }
          }, idx === 1);
        });
        addStroke((g) => g.circle(pts[1][0] * radius, pts[1][1] * radius, 9.5).stroke({ color: 0xffffff, width: 1.1, alpha: 0.55 }), true);
        addStroke((g) => g.arc(0, 0, radius * 1.02, 0.45, 1.42).stroke({ color: 0xffffff, width: 1.05, alpha: 0.42 }));
      } else if (kind === 'lattice') {
        const pitch = radius * 0.48;
        const shear = pitch * 0.36;
        for (let r = -1; r <= 1; r += 1) {
          addStroke((g) => {
            g.moveTo(-pitch + r * shear, r * pitch * 0.78).lineTo(pitch + r * shear, r * pitch * 0.78).stroke({ color: 0xffffff, width: 1.05, alpha: 0.44 });
            for (let c = -1; c <= 1; c += 1) g.circle(c * pitch + r * shear, r * pitch * 0.78, 2.3).fill({ color: 0xffffff, alpha: 0.7 });
          });
        }
        addStroke((g) => {
          g.moveTo(-pitch, 0).lineTo(0, 0).lineTo(shear, -pitch * 0.78).stroke({ color: 0xffffff, width: 1.6, alpha: 0.62 });
        }, true);
      } else {
        // Feynman one-loop propagator diagram: incoming/outgoing fermion legs + virtual fermion loop + sinusoidal photon waves + vertices.
        addStroke((g) => {
          g.moveTo(-radius * 0.88, -radius * 0.54).lineTo(-radius * 0.46, 0).lineTo(-radius * 0.88, radius * 0.54)
            .stroke({ color: 0xffffff, width: 1.15, alpha: 0.54 });
          g.circle(-radius * 0.46, 0, 2.4).fill({ color: 0xffffff, alpha: 0.82 });
        });
        addStroke((g) => {
          g.moveTo(-radius * 0.46, 0);
          for (let k = 1; k <= 10; k += 1) {
            const u = k / 10;
            g.lineTo(lerp(-radius * 0.46, -radius * 0.18, u), Math.sin(u * Math.PI * 3) * radius * 0.1);
          }
          g.moveTo(radius * 0.18, 0);
          for (let k = 1; k <= 10; k += 1) {
            const u = k / 10;
            g.lineTo(lerp(radius * 0.18, radius * 0.46, u), Math.sin(u * Math.PI * 3) * radius * 0.1);
          }
          g.stroke({ color: 0xffffff, width: 1.15, alpha: 0.62 });
          g.circle(0, 0, radius * 0.18).stroke({ color: 0xffffff, width: 1.15, alpha: 0.58 });
        }, true);
        addStroke((g) => {
          g.moveTo(radius * 0.88, -radius * 0.54).lineTo(radius * 0.46, 0).lineTo(radius * 0.88, radius * 0.54)
            .stroke({ color: 0xffffff, width: 1.15, alpha: 0.54 });
          g.circle(radius * 0.46, 0, 2.4).fill({ color: 0xffffff, alpha: 0.82 });
        });
      }
      // Precision 1px scientific vernier & crosshair micro-marks on the outer periphery (pure geometry, zero fake text).
      addStroke((g) => {
        const vx = radius * 0.92;
        const vy = -radius * 0.64;
        g.moveTo(vx - 8, vy).lineTo(vx + 2, vy).lineTo(vx + 2, vy + 10);
        for (let k = 0; k < 4; k += 1) {
          const ty = vy + 16 + k * 4.5;
          g.moveTo(vx + 2, ty).lineTo(vx - (k % 2 === 0 ? 5.5 : 3), ty);
        }
        const cx2 = -radius * 0.9;
        const cy2 = radius * 0.62;
        g.moveTo(cx2 - 5, cy2).lineTo(cx2 + 5, cy2).moveTo(cx2, cy2 - 5).lineTo(cx2, cy2 + 5);
        g.stroke({ color: 0xffffff, width: 1, alpha: 0.48 });
      }, true);
      const baseA = colors.daylight ? 0.58 : 0.68;
      return (t) => {
        const pres = s.presence(t);
        const inv = isWorld ? 1 / Math.max(0.45, s.root.scale.x) : 1;
        const ox = isWorld ? (W / 2 - s.root.position.x) * inv : 0;
        const oy = isWorld ? (H / 2 - s.root.position.y) * inv : 0;
        const cx = ox + anchorX * inv;
        const cy = oy + anchorY * inv;
        for (const item of strokes) {
          const a = baseA * pres * smoothstep(item.born, item.born + 0.16, t);
          item.g.visible = a > 0.004;
          if (!item.g.visible) continue;
          item.g.alpha = a;
          item.g.scale.set(inv);
          if (item.g === orbiter) {
            const ang = t * 0.55 + s.shot.paragraph;
            item.g.position.set(cx + Math.cos(ang) * radius * 0.72 * inv, cy + Math.sin(ang) * radius * 0.72 * inv);
          } else {
            item.g.position.set(cx, cy);
          }
        }
      };
    },

    /* Gene 4 (Diorama 2.5D v3.5): Villeneuve monumental dark-stone architectural colonnade slabs (near z=-120, mid z=+160, far z=+420)
     * mounted on dedicated UNFILTERED mirror container `s.portalRoot` (below `s.filterWrap`, never smeared by BlurFilter!),
     * syncing live `s.root` Z-scale & crane Y-parallax so all 3 piers + cold skylight grazing rims roar outward across F2–F4! */
    dioramaPortal(s, { colors }) {
      const safe = safeOf();
      const b = s.bounds ?? { left: -140, right: 140, top: -60, bottom: 60, w: 280, h: 120 };
      const isChorus = Boolean(s.shot.climax || s.shot.energy >= 0.6 || s.shot.transIn === 'corridorCraneIn');

      // Hard safety exclusion zone around text bounding box (>= 132px horizontal, >= 118px vertical).
      const exclHalfW = Math.max(Math.abs(b.left ?? -150), Math.abs(b.right ?? 150), (b.w ?? 300) * 0.5) + 132;
      const exclHalfH = Math.max(Math.abs(b.top ?? -70), Math.abs(b.bottom ?? 70), (b.h ?? 140) * 0.5) + 118;
      const safeHalfH = Math.max(170, safe.h * 0.5 - 8);

      const portalRoot = new PIXI.Container();
      portalRoot.visible = false;
      s.portalRoot = portalRoot;
      s.disposables.push({ destroy: () => portalRoot.destroy({ children: true }) });

      const stoneDarkTint = colors.daylight
        ? mixNumber(0xc9c0b2, colors.accentNumber, 0.14)
        : mixNumber(0x111a2b, colors.secondaryNumber ?? 0x7c98be, 0.22);
      const stoneMidTint = colors.daylight
        ? mixNumber(0xd5ccbe, colors.accentNumber, 0.18)
        : mixNumber(0x1a2840, colors.secondaryNumber ?? 0x8eb1d9, 0.3);
      const stoneFarTint = colors.daylight
        ? mixNumber(0xe0d7c8, colors.accentNumber, 0.24)
        : mixNumber(0x243652, colors.accentNumber, 0.28);
      const rimTint = colors.daylight
        ? mixNumber(colors.accentNumber, colors.ink, 0.25)
        : mixNumber(0xdbeaff, colors.accentNumber, 0.38);

      // Builds one symmetric Left/Right pair of Villeneuve monumental stone piers on unfiltered `portalRoot`.
      const makeMonolithTier = ({ zLayer, slabW, slabH, stoneTint, massAlpha, rimAlpha, hasEntablature, yParallax }) => {
        const tierRoot = new PIXI.Container();
        portalRoot.addChild(tierRoot);
        const leftPier = new PIXI.Graphics();
        const rightPier = new PIXI.Graphics();
        const drawPier = (g, dir) => {
          // dir = -1 (left pier: inner skylight-lit face at x=0, outer mass extending to -slabW)
          // dir = +1 (right pier: inner skylight-lit face at x=0, outer mass extending to +slabW)
          const xOuter = dir * slabW;
          const xMid = dir * (slabW * 0.42);
          // 1. Primary vertical monumental stone slab mass
          g.rect(Math.min(0, xOuter), -slabH * 0.5, slabW, slabH)
            .fill({ color: 0xffffff, alpha: massAlpha });
          // 2. Inner depth bevel plane catching soft ambient skylight gradient
          g.rect(Math.min(0, xMid), -slabH * 0.47, Math.abs(xMid), slabH * 0.94)
            .fill({ color: 0xffffff, alpha: massAlpha * 0.65 });
          // 3. Upper stepped entablature shoulder extending strictly OUTWARD away from text (never crossing center!)
          if (hasEntablature && -slabH * 0.5 <= -exclHalfH) {
            const capH = Math.min(22, slabH * 0.055);
            g.rect(Math.min(0, dir * (slabW * 1.45)), -slabH * 0.5, slabW * 1.45, capH)
              .fill({ color: 0xffffff, alpha: massAlpha * 0.85 });
          }
          g.tint = stoneTint;
        };
        drawPier(leftPier, -1);
        drawPier(rightPier, 1);

        // Tapered inner grazing skylight rim highlights (3 overlapping soft vertical segments for smooth top/bottom falloff, zero CAD hard corners)
        const leftRimCore = whiteSprite(tierRoot);
        const leftRimSoft = whiteSprite(tierRoot);
        const rightRimCore = whiteSprite(tierRoot);
        const rightRimSoft = whiteSprite(tierRoot);
        tierRoot.addChild(leftPier, rightPier, leftRimSoft, leftRimCore, rightRimSoft, rightRimCore);
        return { zLayer, slabW, slabH, rimAlpha, yParallax, tierRoot, leftPier, rightPier, leftRimCore, leftRimSoft, rightRimCore, rightRimSoft };
      };

      const tiers = [
        // Far horizon monolith piers (z = +420): closest to central skylight while strictly >= exclHalfW
        makeMonolithTier({
          zLayer: 420,
          slabW: 26,
          slabH: safeHalfH * 1.24,
          stoneTint: stoneFarTint,
          massAlpha: colors.daylight ? 0.14 : (isChorus ? 0.24 : 0.13),
          rimAlpha: colors.daylight ? 0.24 : (isChorus ? 0.44 : 0.22),
          hasEntablature: false,
          yParallax: 0.42,
        }),
        // Mid primary architectural piers (z = +160): stately mid-corridor stone columns
        makeMonolithTier({
          zLayer: 160,
          slabW: 38,
          slabH: safeHalfH * 1.54,
          stoneTint: stoneMidTint,
          massAlpha: colors.daylight ? 0.18 : (isChorus ? 0.3 : 0.2),
          rimAlpha: colors.daylight ? 0.3 : (isChorus ? 0.52 : 0.34),
          hasEntablature: true,
          yParallax: 0.28,
        }),
        // Near foreground monolith piers (z = -120): deep dark framing silhouette at outer cinema wings
        makeMonolithTier({
          zLayer: -120,
          slabW: 54,
          slabH: safeHalfH * 1.84,
          stoneTint: stoneDarkTint,
          massAlpha: colors.daylight ? 0.2 : (isChorus ? 0.36 : 0.22),
          rimAlpha: colors.daylight ? 0.16 : (isChorus ? 0.26 : 0.14),
          hasEntablature: true,
          yParallax: 0.12,
        }),
      ];

      // Base reference inner half-widths in corridor space (guaranteed >= exclHalfW after projection!)
      const refFractions = [0.69, 0.81, 0.93];
      const wingParallax = [0.38, 0.78, 1.38];
      const inWingParallax = [0.36, 0.5, 0.66];
      const craneYParallax = [0.72, 0.44, 0.16];
      const shotT0 = s.shot.outAt ?? s.shot.exitStart;

      return (t) => {
        const { W: curW, H: curH } = env.metrics();
        const curSafe = safeOf();
        const curSafeHalfW = Math.max(260, curSafe.w * 0.5 - 6);
        const grow = smootherstep(progress(t, s.shot.show, 0.32));
        const outFade = s.shot.transOut === 'floodOut'
          ? (t >= (s.shot.floodOutAt ?? shotT0) ? 0 : 1)
          : (1 - smootherstep(progress(t, shotT0 + 0.36, 0.2)));
        const pose = s.lastPose;
        const rawRootScale = Math.max(0.28, pose ? pose.scale : s.root.scale.x);
        const camY = pose ? pose.y : s.root.position.y;
        const farFogFade = rawRootScale < 0.6 ? smoothstep(0.28, 0.58, rawRootScale) : 1;
        const masterVis = grow * outFade * farFogFade;
        if (masterVis <= 0.004) {
          portalRoot.visible = false;
          return;
        }
        portalRoot.visible = true;
        portalRoot.position.set(curW * 0.5, curH * 0.5);

        const zDrive = Math.log(rawRootScale);
        const camDy = camY - curH * 0.5;
        const rimBoost = 1 + 0.72 * clamp(Math.abs(zDrive), 0, 1.1);

        tiers.forEach((tr, idx) => {
          // Steady-state (`zDrive === 0`) locks strictly outside `exclHalfW` (+132px text safety exclusion);
          // during 0.34x..3.00x hyperspace & crane transitions, 3 crisp unfiltered tiers roar across the wings & glide in Y!
          const minSafeInner = exclHalfW + idx * 46;
          const baseInner = Math.max(minSafeInner, curSafeHalfW * refFractions[idx]);
          const baseEdgeOk = 1 - smoothstep(curSafeHalfW - 18, curSafeHalfW + 14, baseInner);
          const rawInner = zDrive >= 0
            ? baseInner * Math.exp(zDrive * wingParallax[idx] * 0.68)
            : Math.max(exclHalfW * rawRootScale + 88 + idx * 36, baseInner * Math.exp(zDrive * inWingParallax[idx] * 0.58));
          // Fade out smoothly ONLY after a rushing pier sweeps beyond `W * 0.56` toward the outer screen bezel!
          const flyOutFade = 1 - smoothstep(curW * 0.5, curW * 0.59, rawInner);
          const visA = masterVis * baseEdgeOk * flyOutFade;
          tr.tierRoot.visible = visA > 0.004;
          if (!tr.tierRoot.visible) return;

          const pFactor = zDrive >= 0 ? wingParallax[idx] : inWingParallax[idx];
          const scaleW = clamp(Math.exp(zDrive * pFactor * 0.32), 0.58, 2.25);
          const scaleH = clamp(Math.exp(zDrive * pFactor * 0.24), 0.64, 1.95);
          const yOff = -camDy * craneYParallax[idx];
          tr.tierRoot.position.set(0, yOff);
          tr.tierRoot.alpha = Math.min(1, visA);

          tr.leftPier.position.set(-rawInner, 0);
          tr.leftPier.scale.set(scaleW, scaleH);
          tr.rightPier.position.set(rawInner, 0);
          tr.rightPier.scale.set(scaleW, scaleH);

          const rimH = tr.slabH * scaleH;
          const liveRimA = Math.min(0.95, tr.rimAlpha * rimBoost);
          poseBar(tr.leftRimSoft, -rawInner - 1.2, 0, 4.4, rimH * 0.88, liveRimA * 0.28, rimTint, 0.5, 0.5);
          poseBar(tr.leftRimCore, -rawInner, 0, 1.6, rimH * 0.7, liveRimA, rimTint, 0.5, 0.5);
          poseBar(tr.rightRimSoft, rawInner + 1.2, 0, 4.4, rimH * 0.88, liveRimA * 0.28, rimTint, 0.5, 0.5);
          poseBar(tr.rightRimCore, rawInner, 0, 1.6, rimH * 0.7, liveRimA, rimTint, 0.5, 0.5);
        });
      };
    },

    /* Gene 5 (Nebbia v3): dual-ring 9-puff window breath condensation system (inner 3 core puffs + outer 6 wide puffs;
     * outer clears first from 0.56s inward, inner lingers 0.22s longer to 1.46s while streetlamp bokeh swells 1.38x behind glass!). */
    nebbiaBreath(s, { colors, W, H }) {
      const nb = s.shot.nebbia ?? { leadSec: 0.08, spreadDur: 0.48, holdDur: 0.08, clearDur: 0.9, breathScale: 1 };
      if (s.shot.transOut !== 'warmBreathOut' && !nb.lightBreath) return null;
      const b = s.bounds ?? { left: -140, right: 140, top: -48, bottom: 48, w: 280, h: 96 };
      const cx = ((b.left ?? -120) + (b.right ?? 120)) * 0.5;
      const cy = ((b.top ?? -45) + (b.bottom ?? 45)) * 0.5;
      const breathRoot = new PIXI.Container();
      breathRoot.visible = false;
      s.breathRoot = breathRoot;
      s.disposables.push({ destroy: () => breathRoot.destroy({ children: true }) });

      const coreTint = colors.daylight ? 0xf7f2e8 : 0xf4f8ff;
      const dayCoolMistTint = 0xdbe6f2;
      const outerTint = colors.daylight
        ? 0xe8eef5
        : mixNumber(0xe2eefc, colors.glow ?? 0xffffff, 0.28);
      const puffs = [
        // Inner ring: 3 dense center mist nuclei (0.78W x 0.72H, lingers 0.22s longer)
        { ox: -0.13, oy: 0.04, sx: 0.74, sy: 0.7, delay: 0.015, core: true },
        { ox: 0.01, oy: -0.02, sx: 0.84, sy: 0.76, delay: 0, core: true },
        { ox: 0.14, oy: 0.03, sx: 0.74, sy: 0.68, delay: 0.025, core: true },
        // Outer ring: 6 wide window mist puffs (1.18W x 1.08H, clears first from periphery inward; disabled in OBS transparent mode)
        { ox: -0.33, oy: -0.19, sx: 0.68, sy: 0.62, delay: 0.06, core: false },
        { ox: 0.33, oy: -0.18, sx: 0.68, sy: 0.62, delay: 0.075, core: false },
        { ox: -0.37, oy: 0.04, sx: 0.72, sy: 0.66, delay: 0.09, core: false },
        { ox: 0.37, oy: 0.05, sx: 0.72, sy: 0.66, delay: 0.105, core: false },
        { ox: -0.27, oy: 0.22, sx: 0.66, sy: 0.6, delay: 0.125, core: false },
        { ox: 0.28, oy: 0.21, sx: 0.66, sy: 0.6, delay: 0.145, core: false },
      ].map((cfg, idx) => {
        const sp = centered(breathRoot, env.radial);
        sp.blendMode = 'normal';
        sp.tint = colors.daylight
          ? (idx % 2 === 0 ? dayCoolMistTint : (cfg.core ? coreTint : outerTint))
          : (cfg.core ? coreTint : outerTint);
        return { ...cfg, sp };
      });
      const t0 = s.shot.outAt ?? s.shot.exitStart;
      const leadSec = nb.leadSec ?? 0.08;
      const spreadDur = nb.spreadDur ?? 0.48;
      const breathScale = nb.breathScale ?? 1;
      const outerClearAt = nb.lightBreath ? 0.48 : 0.56;
      const outerClearSpan = nb.lightBreath ? 0.46 : 0.54;
      const innerClearAt = nb.lightBreath ? 0.62 : 0.78;
      const innerClearSpan = nb.lightBreath ? 0.56 : 0.68;
      const totalSpan = innerClearAt + innerClearSpan + 0.04;

      return (t) => {
        const since = t - (t0 - leadSec);
        s.warmBreathEnv = 0;
        if (since <= 0 || since >= totalSpan) {
          breathRoot.visible = false;
          return;
        }
        const spread = smootherstep(clamp(since / spreadDur));
        const outerClear = 1 - smootherstep(clamp((since - outerClearAt) / outerClearSpan));
        const innerClear = 1 - smootherstep(clamp((since - innerClearAt) / innerClearSpan));
        const bokehEnv = breathScale * spread * innerClear;
        s.warmBreathEnv = bokehEnv;
        const isTransparent = Boolean(colors.transparent);
        const coreBaseA = isTransparent ? 0.17 : (colors.daylight ? 0.38 : 0.27);
        const outerBaseA = isTransparent ? 0 : (colors.daylight ? 0.29 : 0.2);
        if (bokehEnv * coreBaseA <= 0.003) {
          breathRoot.visible = false;
          return;
        }
        breathRoot.visible = true;
        const screenCx = isTransparent ? (W / 2 + cx) : (W * 0.5 + cx * 0.35);
        const screenCy = isTransparent ? (H / 2 + cy) : (H * 0.48 + cy * 0.35);
        const spanW = isTransparent
          ? Math.min(W * 0.64, Math.max(320, (b.w ?? 280) * 1.65))
          : W * (nb.lightBreath ? 0.78 : 1.02);
        const spanH = isTransparent
          ? Math.min(H * 0.58, Math.max(190, (b.h ?? 96) * 2.15))
          : H * (nb.lightBreath ? 0.72 : 0.96);

        for (const p of puffs) {
          if (!p.core && isTransparent) {
            p.sp.visible = false;
            continue;
          }
          const localIn = smootherstep(clamp((since - p.delay) / Math.max(0.22, spreadDur * 0.86)));
          const localClear = p.core ? innerClear : outerClear;
          const shrink = p.core ? (0.86 + 0.14 * localClear) : (0.76 + 0.24 * localClear);
          const alpha = (p.core ? coreBaseA : outerBaseA) * breathScale * localIn * localClear;
          p.sp.visible = alpha > 0.003;
          if (!p.sp.visible) continue;
          const floatUp = (p.core ? 8 : 14) * localIn;
          p.sp.position.set(
            screenCx + p.ox * spanW * (0.54 + 0.46 * localIn) * (p.core ? 1 : shrink),
            screenCy + p.oy * spanH * (0.54 + 0.46 * localIn) - floatUp,
          );
          p.sp.width = spanW * p.sx * (0.64 + 0.38 * localIn) * shrink;
          p.sp.height = spanH * p.sy * (0.66 + 0.38 * localIn) * shrink;
          p.sp.alpha = Math.min(isTransparent ? 0.36 : 0.64, alpha);
        }
      };
    },
  };

  // ---------------------------------------------------------------- atlases

  /** When a shot is gone for good: its single-origin container exit (plus warmBreath clearing tail) or final solo fade. */
  const endOf = (shot) => {
    const t0 = shot.outAt ?? shot.exitStart;
    if (shot.transOut === 'warmBreathOut') return t0 + 1.55;
    if (shot.nebbia?.lightBreath) return t0 + 1.35;
    if (CONTAINER_OWNED_OUTS.has(shot.transOut)) return t0 + (OUT_DURATION_BY_KIND[shot.transOut] ?? 0.56) + 0.25;
    return shot.exitStart + (EXIT[shot.exit]?.dur ?? 1) + 0.45;
  };

  /* Glyph atlases by font, size and characters: a returning chorus reuses its glyphs. */
  const atlases = new Map();
  /* A generator: each heavy part (drawing a sheet, uploading it) is its own step. */
  const acquireAtlas = function* (chars, font, size, dpr) {
    const key = `${font(size)}|${dpr}|${[...new Set(chars)].sort().join('')}`;
    let entry = atlases.get(key);
    if (!entry) {
      const atlas = createGlyphAtlas(chars, { font, size, dpr });
      let handedOff = false;
      try {
        // Bigger glyphs, fewer per step.
        const perStep = Math.max(1, Math.round(1100 / Math.max(1, size * dpr)));
        while (!atlas.drawSharp(perStep)) yield;
        yield;
        env.upload(atlas.sharpSource);
        yield;
        let glowSource;
        while (!(glowSource = atlas.buildGlow(perStep))) yield;
        yield;
        env.upload(glowSource);
        yield;
        entry = atlases.get(key) ?? { atlas, refs: 0, key };
        if (entry.atlas === atlas) handedOff = true;
        entry.atlas.key = key;
      } finally {
        if (!handedOff) atlas.destroy();
      }
    }
    atlases.delete(key);
    atlases.set(key, entry); // most recently used last
    entry.refs += 1;
    // Unused atlases beyond the cache size go, oldest first.
    for (const [otherKey, other] of atlases) {
      if (atlases.size <= ATLAS_CACHE) break;
      if (other.refs === 0) {
        other.atlas.destroy();
        atlases.delete(otherKey);
      }
    }
    return entry.atlas;
  };
  const releaseAtlas = (atlas) => {
    const entry = atlases.get(atlas.key);
    if (entry) entry.refs = Math.max(0, entry.refs - 1);
  };
  const clearAtlases = () => {
    for (const entry of atlases.values()) entry.atlas.destroy();
    atlases.clear();
  };

  // ---------------------------------------------------------------- building a shot

  /* Builds a shot step by step (a generator): the scheduler runs a few milliseconds of it per frame.
   * `job` collects what to clean up if the build is abandoned half way. */
  const buildShotSteps = function* (shot, shotIndexInParagraph, job) {
    const metrics = env.metrics();
    const { W, H, fs, dpr } = metrics;
    const colors = env.colors();
    const isShutter = isShutterShot(shot);
    const isSilk = isSilkShot(shot);
    const pools = poolsFor({ temperament: shot.temperament, fastEngine: shot.fastEngine, calm: shot.calm });
    const lines = (shot.items ?? [shot.item]).map((index) => {
      const item = analysis.items[index];
      const chars = Array.from(String(item.line.fullText ?? ''));
      // Where each character starts in UTF-16, to match Folia's keyword colour ranges.
      const offsets = [];
      let offset = 0;
      for (const char of chars) {
        offsets.push(offset);
        offset += char.length;
      }
      return { item, chars, offsets, colorRanges: env.wordColors?.(item.line) ?? null, segments: env.segment(item.line), timings: charTimings(item.line) };
    });
    const mark = globalThis.__HUAJIAN_DEBUG__ ? [['start', performance.now()]] : null;
    const lap = (name) => {
      mark?.push([name, performance.now()]);
      job.label = `after ${name}`;
    };
    // Five-Scene typography personality: respect user/theme font lock, otherwise apply scene SERIF/SANS,
    // verse->chorus weight hierarchy, hero/support contrast, letter-spacing `tracking` & `heroScaleMul`.
    const profile = SCENE_PROFILES[shot.fusionScene] ?? SCENE_PROFILES.lumiere;
    const fontInfo = fonts(shot.fusionScene);
    const chorusLike = Boolean(shot.climax || shot.temperament === 'punchy' || shot.temperament === 'dramatic' || (shot.energy ?? 0.5) >= 0.62);
    const supportWeight = shot.calm
      ? profile.verseWeight
      : (chorusLike ? profile.chorusWeight : profile.verseWeight);
    const heroWeight = shot.layout === 'vertical'
      ? supportWeight
      : Math.max(supportWeight, profile.heroWeight ?? supportWeight);
    const family = shot.layout === 'vertical' ? fontInfo.display : fontInfo.family;
    const font = (size, role = 'support') => `${role === 'hero' ? heroWeight : supportWeight} ${Math.max(1, size).toFixed(2)}px ${family}`;
    const { glyphs: placed, pieces, rubies: placedRubies = [], bounds } = layoutShot({
      lines,
      layout: shot.layout,
      m: metrics,
      font,
      keyword: shot.keyword,
      variant: shot.variant,
      mirror: shot.mirror,
      calm: shot.calm,
      heroScaleMul: profile.heroScaleMul,
      tracking: profile.tracking,
      heroTracking: profile.heroTracking,
    });

    lap('layout');
    yield;
    // Static identity-matrix filter wrapper (`filterWrap`) locks BlurFilter FBO to fixed screen `screenFilterArea` (0.5W x 0.5H),
    // eliminating 3800x1600 FBO explosions and per-frame reallocs when `root` scales to 2.5x–3.0x during `bloomBurst`/`corridorPush`!
    const filterWrap = new PIXI.Container();
    filterWrap.filterArea = screenFilterArea;
    const root = new PIXI.Container();
    filterWrap.addChild(root);
    job.filterWrap = filterWrap;
    job.root = root;
    // Strict layer hierarchy: backlightLayer sits strictly below back, shadowLayer, glowLayer, rgbLayer,
    // sharpLayer and front so Engine A's anamorphicSweep never washes over sharp glyph counters.
    const backlightLayer = new PIXI.Container();
    const back = new PIXI.Container();
    const shadowLayer = new PIXI.Container();
    const glowLayer = new PIXI.Container();
    const rgbLayer = new PIXI.Container();
    const sharpLayer = new PIXI.Container();
    const front = new PIXI.Container();
    const softBlend = colors.daylight || colors.transparent;
    glowLayer.blendMode = softBlend ? 'normal' : 'add';
    rgbLayer.blendMode = softBlend ? 'normal' : 'add';
    root.addChild(backlightLayer, back, shadowLayer, glowLayer, rgbLayer, sharpLayer, front);
    const shadowed = shot.layout === 'type' || colors.transparent || (isSilk && !colors.daylight);

    // Two glyph sheets: when heroWeight !== supportWeight (e.g. Metaphor 800 vs 500), split strictly by `role === 'hero'`
    // so atlas raster weight matches `layoutShot` measurement 1:1 with zero extra atlas allocation!
    const dualWeightSplit = heroWeight !== supportWeight && placed.some((g) => g.role === 'hero');
    const largest = Math.max(fs, ...placed.map((g) => g.size));
    const bigCut = largest * 0.6;
    const isBigGlyph = (g) => (dualWeightSplit ? g.role === 'hero' : g.size > bigCut);
    const bigGroup = placed.filter(isBigGlyph);
    const smallGroup = placed.filter((g) => !isBigGlyph(g));
    const bigSize = Math.min(340, bigGroup.length ? Math.max(fs, ...bigGroup.map((g) => g.size)) : largest);
    const smallSize = Math.min(200, smallGroup.length ? Math.max(fs * 0.5, ...smallGroup.map((g) => g.size)) : fs);
    const bigChars = bigGroup.map((g) => g.char);
    const smallChars = smallGroup.map((g) => g.char);
    const bigFont = (sz) => font(sz, 'hero');
    const smallFont = (sz) => font(sz, dualWeightSplit ? 'support' : 'support');
    const disposables = [];
    job.disposables = disposables;
    const bigAtlas = bigChars.length ? yield* acquireAtlas(bigChars, bigFont, bigSize, dpr) : null;
    if (bigAtlas) disposables.push({ destroy: () => releaseAtlas(bigAtlas) });
    const smallAtlas = smallChars.length ? yield* acquireAtlas(smallChars, smallFont, smallSize, dpr) : null;
    if (smallAtlas) disposables.push({ destroy: () => releaseAtlas(smallAtlas) });
    lap('atlas');

    // Pre-compute raw character timings, piece spans, and whole-word Latin metadata so Latin words
    // enter, breathe, tilt, and leave as cohesive typographic units (never tearing words into fragments).
    const rawTimings = placed.map((g) => {
      const line = lines[g.line];
      return line.timings[g.ci] ?? { start: line.item.start, end: line.item.end, emptyBeat: 0, wordIndex: 0 };
    });
    for (const piece of pieces) {
      const own = piece.glyphs.map((idx) => rawTimings[idx]);
      piece.first = own.length ? Math.min(...own.map((tm) => tm.start)) : shot.start;
      piece.last = own.length ? Math.max(...own.map((tm) => tm.end)) : shot.sungEnd;
    }

    const timingClass = shot.timingClass ?? 'normal';
    const timeScale = timingClass === 'micro' ? 0.55 : timingClass === 'short' ? 0.78 : 1;
    const staggerScale = timingClass === 'micro' ? 0 : timingClass === 'short' ? 0.5 : 1;
    const enterDuration = isShutter
      ? clamp((ENTER[shot.enter]?.dur ?? 0.34) * timeScale, 0.18, 0.38)
      : Math.max(0.48, (ENTER[shot.enter]?.dur ?? 0.78) * timeScale);
    const revealDuration = revealDurationFor(shot, enterDuration, timeScale);
    const isPage = PAGES.includes(shot.layout);

    const byLine = lines.map(() => []);
    placed.forEach((g, i) => byLine[g.line].push(i));
    // Sort strictly by true character index `ci` so out-of-order piece insertion (hero/drop/scatter)
    // never makes trailing support phrases emerge ahead of the opening/hero words.
    for (const list of byLine) list.sort((a, b) => placed[a].ci - placed[b].ci);
    const lineShow = lines.map(({ item }, li) => (
      isPage
        ? Math.max(shot.show + li * 0.16, item.start - Math.max(pools.lead, 0.82))
        : Math.min(Math.max(shot.show, item.start - pools.lead), shot.show + li * 0.24)
    ));
    const rankOf = new Array(placed.length).fill(0);
    const staggerOf = lines.map((line, li) => {
      const order = ranks('forward', byLine[li].length, hashString(shot.id) + li);
      byLine[li].forEach((index, k) => {
        rankOf[index] = order[k];
      });
      const maxRank = Math.max(0, ...order);
      const windowSec = isShutter
        ? Math.max(0.05, line.item.start - lineShow[li] - 0.02)
        : Math.max(enterDuration + 0.14, line.item.start - lineShow[li] + 0.32);
      const fitted = fitStagger(shot.enter, maxRank, pools.stagger * staggerScale, windowSec).stagger;
      // Tight reading-order mist wave: on high-speed axial `razorSnapIn` / `shutterBlackoutIn`, hold near-simultaneous 16ms
      // line cohesion so left/right sub-phrases never tear in brightness or kerning mid-snap.
      const baseSpread = isSnapLockIn(shot.transIn)
        ? 0.016
        : (isShutter ? 0.065 : (shot.calm || shot.temperament === 'gentle') ? 0.13 : 0.09);
      const vocalHeadroom = line.item.start > lineShow[li] + 0.255
        ? (line.item.start - lineShow[li] - 0.253)
        : baseSpread;
      const maxSpread = Math.min(baseSpread, Math.max(0.012, vocalHeadroom));
      return maxRank > 0 ? Math.min(fitted, maxSpread / maxRank) : 0;
    });

    // Build shared whole-word metadata for contiguous Latin words (`g.wordGroup`).
    const wordGroups = new Map();
    placed.forEach((g, i) => {
      if (!g.wordGroup) return;
      let wg = wordGroups.get(g.wordGroup);
      if (!wg) {
        const seedKey = hashString(`${shot.id}:${g.wordGroup}`);
        wg = {
          indices: [],
          first: Infinity,
          last: -Infinity,
          emptyBeat: 0,
          minX: Infinity,
          maxX: -Infinity,
          sumY: 0,
          rank: rankOf[i],
          id: seedKey | 0,
          r1: hash01(seedKey, 11, 1),
          r2: hash01(seedKey, 11, 2),
          r3: hash01(seedKey, 11, 3),
        };
        wordGroups.set(g.wordGroup, wg);
      }
      wg.indices.push(i);
      const tm = rawTimings[i];
      wg.first = Math.min(wg.first, tm.start);
      wg.last = Math.max(wg.last, tm.end);
      wg.emptyBeat = Math.max(wg.emptyBeat, tm.emptyBeat ?? 0);
      wg.minX = Math.min(wg.minX, g.x - g.size * 0.25);
      wg.maxX = Math.max(wg.maxX, g.x + g.size * 0.25);
      wg.sumY += g.y;
      wg.rank = Math.min(wg.rank, rankOf[i]);
    });
    for (const wg of wordGroups.values()) {
      wg.x = (wg.minX + wg.maxX) * 0.5;
      wg.y = wg.sumY / Math.max(1, wg.indices.length);
    }

    // Every multi-line shot recedes completed earlier lines once the next line starts singing.
    const isWorldLayout = shot.layout === 'world';
    const pastAt = lines.map((line, li) => (
      li < lines.length - 1
        ? (isWorldLayout && isShutter
          ? Math.max(line.item.end + 0.04, lines[li + 1].item.start - 0.46)
          : lines[li + 1].item.start - 0.1)
        : Infinity
    ));
    const containerOwnedExit = CONTAINER_OWNED_OUTS.has(shot.transOut);
    const centerExitOrder = containerOwnedExit ? null : ranks('center', placed.length, 0);
    const exitRank = containerOwnedExit
      ? placed.map(() => 0)
      : placed.map((g, i) => (g.wordGroup ? centerExitOrder[wordGroups.get(g.wordGroup).indices[0]] : centerExitOrder[i]));
    const maxExitRank = Math.max(0, ...exitRank);
    const exitSpec = EXIT[shot.exit] ?? EXIT.dissolve;
    const exitDur = containerOwnedExit
      ? (OUT_DURATION_BY_KIND[shot.transOut] ?? 0.48)
      : exitSpec.dur * (timingClass === 'micro' ? 0.48 : timingClass === 'short' ? 0.72 : 1);
    const exitStagger = containerOwnedExit ? 0 : Math.min(0.008, 0.12 / Math.max(1, maxExitRank)) * staggerScale;
    const useRgb = false;
    const useGhost = false;
    let bloomLocalHalo = null;
    if (shot.fusionScene === 'hanabi' && shot.transIn === 'bloomBurstIn') {
      bloomLocalHalo = centered(backlightLayer, env.radial);
      bloomLocalHalo.blendMode = 'normal';
      bloomLocalHalo.tint = 0xffc870;
      bloomLocalHalo.visible = false;
    }
    let anamorphicSweep = null;
    if (isSilk) {
      const halo = centered(backlightLayer, env.radial);
      const core = centered(backlightLayer, env.radial);
      halo.blendMode = softBlend ? 'normal' : 'add';
      core.blendMode = softBlend ? 'normal' : 'add';
      // Warm cinema amber-gold ribbon strictly on backlightLayer (never near-white colors.hot).
      halo.tint = colors.daylight ? colors.accentNumber : mixNumber(colors.warm, colors.accentNumber, 0.52);
      core.tint = colors.daylight ? colors.accentNumber : mixNumber(colors.accentNumber, colors.warm, 0.36);
      halo.visible = false;
      core.visible = false;
      anamorphicSweep = { halo, core };
    }

    const coolInk = colors.coolInk ?? colors.ink;
    const paperInk = colors.paperInk ?? colors.ink;
    const secondaryTint = colors.secondaryNumber ?? coolInk;

    const glyphs = placed.map((g, i) => {
      const line = lines[g.line];
      const big = isBigGlyph(g);
      const atlas = big ? bigAtlas : smallAtlas;
      const entry = atlas.get(g.char);
      const glow = centered(glowLayer, entry.glow);
      const sharp = centered(sharpLayer, entry.sharp);
      const ranged = line.colorRanges?.find((range) => line.offsets[g.ci] >= range.start && line.offsets[g.ci] < range.end);
      const isKeyword = line.colorRanges
        ? Boolean(ranged)
        : Boolean(shot.keyword && g.line === shot.keyword.line && g.ci >= shot.keyword.charIndex && g.ci < shot.keyword.charIndex + shot.keyword.length);
      const piece = pieces[g.piece];
      const timing = rawTimings[i];
      const wordMeta = g.wordGroup ? wordGroups.get(g.wordGroup) : null;
      const singer = line.item?.singer ?? 0;
      const voiceInk = analysis.duet && singer === 2
        ? mixNumber(colors.ink, secondaryTint, colors.daylight ? 0.28 : 0.24)
        : colors.ink;
      const baseTint = ranged ? ranged.color : isKeyword ? colors.accentNumber : voiceInk;
      const isHeroGlyph = Boolean(isKeyword || g.role === 'hero');

      // Keep unsung typography (especially hero/keyword headlines) in clean, luminous moonlit silver-ivory on
      // dark backgrounds so warm orange/ochre accents never turn into muddy brown/charcoal stains before singing.
      const unsungTint = colors.transparent
        ? (colors.daylight ? voiceInk : mixNumber(voiceInk, 0xf6f8ff, isHeroGlyph ? 0.26 : 0.14))
        : colors.daylight
          ? voiceInk
          : mixNumber(voiceInk, 0xf5f8ff, isHeroGlyph ? 0.3 : 0.16);
      const activeTint = isShutter
        ? (isKeyword ? (colors.daylight ? baseTint : mixNumber(baseTint, 0xffffff, 0.18)) : (colors.daylight ? baseTint : mixNumber(baseTint, 0xffffff, 0.26)))
        : (isKeyword ? (colors.daylight ? baseTint : mixNumber(baseTint, 0xfffaf2, 0.16)) : (colors.daylight ? baseTint : mixNumber(baseTint, 0xffffff, 0.14)));
      const afterTint = colors.transparent
        ? baseTint
        : colors.daylight
          ? mixNumber(baseTint, paperInk, isShutter ? 0.24 : 0.14)
          : mixNumber(baseTint, coolInk, isShutter ? 0.3 : 0.18);
      const pastTint = colors.transparent
        ? baseTint
        : colors.daylight
          ? mixNumber(baseTint, paperInk, isWorldLayout && isShutter ? 0.43 : (isShutter ? 0.38 : 0.26))
          : isWorldLayout && isShutter
            ? mixNumber(mixNumber(baseTint, coolInk, 0.52), 0x10141c, 0.07)
            : mixNumber(baseTint, coolInk, isShutter ? 0.46 : 0.34);

      const rawRank = wordMeta ? wordMeta.rank : rankOf[i];
      // Hero / keyword headlines never lag behind trailing support words; opening hero words lead at rank 0.
      const maxHeroDelaySec = isShutter ? 0.03 : 0.045;
      const lineStagger = staggerOf[g.line];
      const effectiveRank = isHeroGlyph && lineStagger > 0
        ? Math.min(rawRank, maxHeroDelaySec / lineStagger)
        : rawRank;
      const sceneGlowTone = shot.fusionScene === 'nebbia'
        ? 0xf4e1c4
        : shot.fusionScene === 'metaphor'
          ? 0xdce8ff
          : shot.fusionScene === 'hanabi'
            ? (colors.warm ?? colors.glow)
            : 0xf4f7ff;
      const starlightGlowTint = colors.daylight
        ? colors.glow
        : mixNumber(colors.glow, sceneGlowTone, shot.fusionScene === 'nebbia' ? 0.38 : (shot.calm ? 0.42 : 0.28));
      const activeGlowTint = isKeyword && !colors.daylight ? mixNumber(colors.glow, baseTint, 0.35) : starlightGlowTint;
      const mistGlowTint = colors.daylight ? colors.glow : mixNumber(colors.ink, 0xf6f8ff, 0.36);
      const sceneGlowMul = profile.glowScaleMul ?? 1;
      const glyph = {
        g,
        sharp,
        glow,
        timing,
        wordMeta,
        isKeyword,
        isHeroGlyph,
        id: wordMeta ? wordMeta.id : ((hashString(shot.id) + i * 7919) | 0),
        r1: wordMeta ? wordMeta.r1 : hash01(hashString(shot.id), i, 1),
        r2: wordMeta ? wordMeta.r2 : hash01(hashString(shot.id), i, 2),
        r3: wordMeta ? wordMeta.r3 : hash01(hashString(shot.id), i, 3),
        cx: ((piece.x - (wordMeta ? wordMeta.x : g.x)) / g.size),
        cy: ((piece.y - (wordMeta ? wordMeta.y : g.y)) / g.size),
        rank: effectiveRank,
        baseTint,
        unsungTint,
        activeTint,
        afterTint,
        pastTint,
        glowTint: activeGlowTint,
        mistGlowTint,
        glowScale: (isSilk ? (isKeyword ? 1.06 : 0.82) : (isKeyword ? 1.12 : 0.84)) * sceneGlowMul,
        densityDamp: glowDensityScaleFor({ layout: shot.layout, lineChars: byLine[g.line].length, pieceChars: piece.glyphs.length }),
        scaleBase: g.size / (big ? bigSize : smallSize),
        pastAt: pastAt[g.line],
      };
      const travelScale = isShutter ? 0.5 : 0.68;
      glyph.offX = (piece.enterX ?? 0) * travelScale;
      glyph.offY = (piece.enterY ?? 0) * travelScale;
      if (shadowed) {
        glyph.shadow = centered(shadowLayer, entry.sharp);
        glyph.shadow.tint = colors.daylight && !colors.transparent ? colors.ink : 0x000000;
      }
      const vocalAt = wordMeta ? wordMeta.first : timing.start;
      const shotT0 = shot.outAt ?? shot.exitStart;
      glyph.enterAt = lineShow[g.line] + effectiveRank * staggerOf[g.line];
      glyph.enterDur = isShutter ? clamp(vocalAt - glyph.enterAt - 0.005, 0.09, enterDuration) : enterDuration;
      glyph.revealDur = revealDuration;
      glyph.exitAt = shotT0 + exitRank[i] * exitStagger;
      glow.tint = glyph.mistGlowTint;
      sharp.tint = unsungTint;
      if (useRgb) {
        glyph.red = centered(rgbLayer, entry.sharp);
        glyph.blue = centered(rgbLayer, entry.sharp);
        glyph.red.tint = 0xff3355;
        glyph.blue.tint = 0x33d0ff;
      }
      if (useGhost) {
        glyph.ghosts = [centered(rgbLayer, entry.sharp), centered(rgbLayer, entry.sharp)];
        for (const ghost of glyph.ghosts) ghost.tint = baseTint;
      }
      glyph.scrambleTextures = null;
      glyph.sharpTexture = entry.sharp;
      return glyph;
    });

    // Furigana ruby annotations (Folia 0.8 `word.syllables[].ruby`), crisp weight 400 with zero blur halo.
    const rubyFont = (px) => `400 ${Math.max(1, px).toFixed(2)}px ${family}`;
    const rubies = placedRubies.map((r) => {
      const tex = createLabelTexture(r.text, {
        font: rubyFont(r.size),
        size: r.size,
        dpr,
        letterSpacing: r.size * 0.04,
        vertical: r.vertical,
      });
      disposables.push(tex);
      env.upload(tex.source);
      const sprite = centered(sharpLayer, tex);
      const line = lines[r.line];
      const singer = line?.item?.singer ?? 0;
      const tint = r.role === 'hero' && shot.keyword && shot.keyword.line === r.line
        ? colors.accentNumber
        : analysis.duet && singer === 2
          ? mixNumber(colors.ink, secondaryTint, colors.daylight ? 0.28 : 0.24)
          : colors.ink;
      sprite.tint = tint;
      const spanGlyphs = glyphs.filter((gl) => gl.g.line === r.line && gl.g.ci >= r.startChar && gl.g.ci < r.endChar);
      const enterAt = spanGlyphs.length ? Math.min(...spanGlyphs.map((gl) => gl.enterAt)) : lineShow[r.line];
      const enterDur = spanGlyphs.length ? Math.max(...spanGlyphs.map((gl) => gl.enterDur)) : enterDuration;
      const revealDur = spanGlyphs.length ? Math.max(...spanGlyphs.map((gl) => gl.revealDur)) : revealDuration;
      const shotT0 = shot.outAt ?? shot.exitStart;
      const exitAt = spanGlyphs.length ? Math.max(...spanGlyphs.map((gl) => gl.exitAt)) : shotT0;
      return { ...r, sprite, tint, enterAt, enterDur, revealDur, exitAt, hostGlyphs: spanGlyphs, pastAt: pastAt[r.line] };
    });

    lap('sprites');
    yield;
    const shotT0 = shot.outAt ?? shot.exitStart;
    const exitEnd = shotT0 + maxExitRank * exitStagger + exitDur;
    const heroPiece = pieces.find((p) => p.role === 'hero') ?? pieces[0];
    const mainPiece = pieces[0];
    let last = { x: 0, y: 0, minX: -60, maxX: 60 };
    const lineInfo = lines.map((line, li) => {
      const own = pieces.filter((p) => p.line === li);
      if (own.length) {
        last = {
          x: own.reduce((sum, p) => sum + p.x, 0) / own.length,
          y: own[0].y,
          minX: Math.min(...own.map((p) => p.x - p.w / 2)),
          maxX: Math.max(...own.map((p) => p.x + p.w / 2)),
        };
      }
      const enterAt = Math.min(Infinity, ...byLine[li].map((index) => glyphs[index].enterAt));
      return { ...last, singer: line.item?.singer ?? 0, at: line.item.start, enterAt: Number.isFinite(enterAt) ? enterAt : lineShow[li], pastAt: pastAt[li] };
    });
    const wordInfo = pieces
      .map((p) => ({ x: p.x, y: p.y, at: p.first }))
      .sort((a, b) => a.at - b.at);
    const s = {
      shot,
      key: shot.id,
      wordInfo,
      bounds,
      hasDuetLines: lines.some((l) => (l.item?.singer ?? 0) > 0),
      filterWrap,
      root,
      backlightLayer,
      back,
      front,
      glyphs,
      rubies,
      pieces,
      heroPiece,
      mainPiece,
      disposables,
      exitStart: shot.exitStart,
      exitEnd,
      exitDur,
      enterDuration,
      revealDuration,
      lineInfo,
      shotIndexInParagraph,
      isShutter,
      isSilk,
      anamorphicSweep,
      bloomLocalHalo,
      warmBreathEnv: 0,
      containerOwnedExit,
      presence: (t) => softReveal(progress(t, shot.show, 0.58))
        * (shot.transOut === 'floodOut'
          ? (t >= (shot.floodOutAt ?? shotT0) ? 0 : 1)
          : (1 - smootherstep(progress(t, shotT0, Math.max(0.18, exitDur * 0.85))))),
      decor: [],
    };
    if (env.settings().ornaments && heroPiece) {
      const ctx = { colors, fs, dpr, W, H };
      // P1-5 & P0-1 & P2-3: Strict mutual exclusion of background watermark rings & closed 90° mesh boxes across all 5 scenes!
      const RING_AND_BOX_DECOR = new Set(['emblem', 'crosshair', 'diamondFrame', 'arches', 'mesh']);
      const kinds = shot.fusionScene === 'diorama'
        ? shot.decor.filter((d) => !RING_AND_BOX_DECOR.has(d) && d !== 'guides' && d !== 'squares' && d !== 'frame')
        : shot.fusionScene === 'nebbia'
          ? shot.decor.filter((d) => !RING_AND_BOX_DECOR.has(d) && d !== 'squares' && d !== 'frame')
          : shot.fusionScene === 'metaphor'
            ? shot.decor.filter((d) => !RING_AND_BOX_DECOR.has(d) && d !== 'frame')
            : shot.decor.filter((d) => !RING_AND_BOX_DECOR.has(d));
      if (shot.transIn === 'leak') kinds.push('leak');
      // Strict engine boundary: shutterRail mounts ONLY in Engine B (`shutter`), never in Silk or Calm/Slow.
      if (isShutter) kinds.push('shutterRail');
      // Five-Scene Fusion signature visual layers (preserving shot.decor[0] backdrop invariant):
      if (shot.fusionScene === 'hanabi') kinds.push('hanabiStrip');
      else if (shot.fusionScene === 'lumiere') kinds.push('lumiereStar');
      else if (shot.fusionScene === 'metaphor') kinds.push('metaphorFigure');
      else if (shot.fusionScene === 'diorama') kinds.push('dioramaPortal');
      if (shot.fusionScene === 'nebbia' && (shot.transOut === 'warmBreathOut' || shot.nebbia?.lightBreath)) kinds.push('nebbiaBreath');
      for (const kind of kinds) {
        const update = DECOR[kind]?.(s, ctx);
        if (update) s.decor.push(update);
        yield;
      }
    }
    // Physical Nebbia breath-mist yielding mounts even if ornaments are toggled off, since it's a lyric transition.
    if (!env.settings().ornaments && shot.fusionScene === 'nebbia' && (shot.transOut === 'warmBreathOut' || shot.nebbia?.lightBreath)) {
      const update = DECOR.nebbiaBreath(s, { colors, fs, dpr, W, H });
      if (update) s.decor.push(update);
    }
    lap('decor');
    if (s.portalRoot) env.layers.text.addChild(s.portalRoot);
    env.layers.text.addChild(filterWrap);
    if (s.breathRoot) env.layers.text.addChild(s.breathRoot);
    registerBursts(s);
    if (mark) (globalThis.__huajianLaps ??= []).push([shot.id, shot.layout, ...mark.slice(1).map(([n, at], i) => `${n} ${(at - mark[i][1]).toFixed(1)}`)]);
    return s;
  };

  /* Where a transition moves the frame along: its angle as a unit vector. */
  const along = (angle) => [Math.cos(angle ?? 0), Math.sin(angle ?? 0)];

  /* The wipe band (after 凝彩): a chevron of solid colour wider than the frame's diagonal sweeps
   * across, covering the old paragraph and uncovering the new one, a thin stripe of a second
   * colour trailing it. */
  let band = null;
  const poseBand = (t) => {
    const wipe = plan.wipes?.find((w) => t > w.t - 0.36 && t < w.t + 0.36);
    if (!wipe) {
      if (band) band.root.visible = false;
      return;
    }
    const { W, H } = env.metrics();
    const colors = env.colors();
    const key = `${W}x${H}`;
    if (!band || band.key !== key) {
      band?.root.destroy({ children: true });
      const diagonal = Math.hypot(W, H);
      const point = diagonal * 0.08;
      const length = diagonal + point * 2;
      const e = -diagonal / 2 - point;
      const n = diagonal / 2;
      const chevron = (from, to) => [from, -n, to, -n, to + point, 0, to, n, from, n, from + point, 0];
      const root = new PIXI.Container();
      const main = new PIXI.Graphics().poly(chevron(e, e + length)).fill({ color: 0xffffff });
      const stripe = new PIXI.Graphics().poly(chevron(e - length * 0.1, e - length * 0.04)).fill({ color: 0xffffff });
      root.addChild(stripe, main);
      env.layers.overlay.addChild(root);
      band = { key, root, main, stripe, length };
    }
    const q = clamp((t - (wipe.t - 0.36)) / 0.72);
    const amount = q < 0.5 ? easeInCubic(q * 2) : 1 + easeOutCubic((q - 0.5) * 2);
    const u = (amount - 1) * band.length * 1.12;
    const [dx, dy] = along(wipe.angle);
    band.root.visible = true;
    band.root.position.set(W / 2 + dx * u, H / 2 + dy * u);
    band.root.rotation = wipe.angle;
    band.main.tint = colors.particle(wipe.tone);
    band.stripe.tint = colors.particle(wipe.tone + 1);
  };

  /* Resident 2-slot pre-warmed low-cost BlurFilter pool (quality: 2, resolution: 0.5) bound to fixed screen `screenFilterArea`:
   * 13.5x lower fill/convolution cost than DPR quality:3, zero FBO growth on 2.5x–3.0x zoom, detached (`filters = null`) on settled frames. */
  const screenFilterArea = new PIXI.Rectangle(0, 0, 1280, 720);
  const syncScreenFilterArea = () => {
    const { W, H } = env.metrics();
    screenFilterArea.x = 0;
    screenFilterArea.y = 0;
    screenFilterArea.width = Math.max(1, W);
    screenFilterArea.height = Math.max(1, H);
  };
  const blurPool = [
    new PIXI.BlurFilter({ strength: 0, quality: 2, resolution: 0.5 }),
    new PIXI.BlurFilter({ strength: 0, quality: 2, resolution: 0.5 }),
  ];
  const blurOwners = [null, null];
  const filterTargetOf = (owner) => owner?.filterWrap ?? owner?.root ?? null;
  const acquireBlurSlot = (owner, strength) => {
    let idx = blurOwners.indexOf(owner);
    if (idx < 0) idx = blurOwners.indexOf(null);
    if (idx < 0) {
      const weakerIdx = (blurOwners[0]?.blurPx ?? Infinity) <= (blurOwners[1]?.blurPx ?? Infinity) ? 0 : 1;
      const prevTarget = filterTargetOf(blurOwners[weakerIdx]);
      if (prevTarget) prevTarget.filters = null;
      idx = weakerIdx;
    }
    blurOwners[idx] = owner;
    const filter = blurPool[idx];
    filter.strength = strength;
    return filter;
  };
  const releaseBlurSlot = (owner) => {
    const idx = blurOwners.indexOf(owner);
    if (idx >= 0) {
      blurOwners[idx] = null;
      blurPool[idx].strength = 0;
    }
    const target = filterTargetOf(owner);
    if (target?.filters) target.filters = null;
    if (owner?.root?.filters) owner.root.filters = null;
  };
  const resetBlurPool = () => {
    for (let i = 0; i < blurPool.length; i += 1) {
      const target = filterTargetOf(blurOwners[i]);
      if (target) target.filters = null;
      blurOwners[i] = null;
      blurPool[i].strength = 0;
    }
  };

  /* Bold Cinema Pre-baked Transition Textures & Resident Overlay Rigs (0 runtime allocation):
   * - `floodTexture` / `floodCrestTexture`: accelerated 0.34s / 0.44s sumi-ink wave with high-contrast silver-indigo wave ridges
   * - `razorTexture`: 256x32 cold-silver / steel-blue razor blade (`metaphor` `razorSnap` & transparent `inkFlood` fallback)
   * - `rainWashTexture`: 256x256 4-border C2 zero-alpha wet rivulet curtain (`nebbia` `rainWash`)
   * - `lumiereSweepRig` (reuses `env.lightBlade`) & `shutterBlackoutRig` (2 WHITE + razor slit) */
  let floodTexture = null;
  let floodCrestTexture = null;
  let razorTexture = null;
  let rainWashTexture = null;
  let floodWave = null;
  let razorRig = null;
  let blackoutRig = null;
  let lumiereSweepRig = null;
  let rainWashRig = null;
  let warmDummies = null;
  const FLOOD_IN_SEC = 0.34;
  const FLOOD_OUT_SEC = 0.44;
  const createOrganicMaskTexture = (samplerFn) => {
    const cw = 384;
    const ch = 320;
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const g = canvas.getContext('2d');
    const img = g.createImageData(cw, ch);
    const data = img.data;
    for (let py = 0; py < ch; py += 1) {
      const v = py / (ch - 1);
      for (let px = 0; px < cw; px += 1) {
        const u = px / (cw - 1);
        const a = Math.round(samplerFn(u, v) * 255);
        const idx = (py * cw + px) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = a;
      }
    }
    g.putImageData(img, 0, 0);
    return PIXI.Texture.from(canvas);
  };
  const ensureTransitionTextures = () => {
    if (!floodTexture) {
      floodTexture = createOrganicMaskTexture(sampleFloodWaveAlpha);
      env.upload(floodTexture.source);
    }
    if (!floodCrestTexture) {
      floodCrestTexture = createOrganicMaskTexture(sampleFloodCrestAlpha);
      env.upload(floodCrestTexture.source);
    }
    if (!razorTexture) {
      razorTexture = createRazorBladeTexture();
      env.upload(razorTexture.source);
    }
    if (!rainWashTexture) {
      rainWashTexture = createRainWashTexture();
      env.upload(rainWashTexture.source);
    }
    if (env.lightBlade?.source) env.upload(env.lightBlade.source);
    if (env.bokehOrb?.source) env.upload(env.bokehOrb.source);
    return floodTexture;
  };

  const poseFlood = (t) => {
    const colors = env.colors();
    // In OBS transparent mode, full-screen opaque ink walls would block the broadcast underneath: degrade safely to crossed razor blades!
    const flood = colors.transparent ? null : plan.floods?.find((f) => t > f.t - FLOOD_IN_SEC && t < f.t + FLOOD_OUT_SEC);
    if (!flood) {
      if (floodWave) floodWave.root.visible = false;
      return;
    }
    const { W, H } = env.metrics();
    const diag = Math.hypot(W, H);
    if (!floodWave) {
      const tex = ensureTransitionTextures();
      const root = new PIXI.Container();
      const fringeLead = centered(root, tex);
      const fringeTrail = centered(root, tex);
      const undertow = centered(root, tex);
      const body = centered(root, tex);
      const crestLead = centered(root, floodCrestTexture);
      const crestTrail = centered(root, floodCrestTexture);
      env.layers.overlay.addChild(root);
      floodWave = { root, fringeLead, fringeTrail, undertow, body, crestLead, crestTrail };
    }
    const { root, fringeLead, fringeTrail, undertow, body, crestLead, crestTrail } = floodWave;
    const isIn = t <= flood.t;
    const u = isIn
      ? (clamp((t - (flood.t - FLOOD_IN_SEC)) / FLOOD_IN_SEC) ** 1.85)
      : 1 + easeOutQuart(clamp((t - flood.t) / FLOOD_OUT_SEC));
    const travel = (u - 1) * diag * 1.54;
    const [dx, dy] = along(flood.angle);
    const coreTint = colors.daylight
      ? mixNumber(0xf0e6d2, colors.particle(flood.tone), 0.18)
      : 0x060b16;
    const undertowTint = colors.daylight
      ? mixNumber(0xe3d4ba, colors.particle(flood.tone), 0.24)
      : 0x0a1324;
    const leadEdgeTint = colors.daylight
      ? mixNumber(0xd6be99, colors.accentNumber, 0.34)
      : 0x3b6db0;
    const trailEdgeTint = colors.daylight
      ? mixNumber(0xdfd0b6, colors.accentNumber, 0.24)
      : 0x2c538a;
    const crestTint = colors.daylight
      ? mixNumber(0xb88446, colors.accentNumber, 0.28)
      : mixNumber(0x88beff, colors.accentNumber, 0.16);

    const spanW = diag * 2.38;
    const spanH = diag * 2.48;
    const drift = Math.sin(t * 2.3) * diag * 0.044;
    root.visible = true;
    root.position.set(W / 2 + dx * travel, H / 2 + dy * travel);
    root.rotation = flood.angle;

    fringeLead.position.set(diag * 0.14, drift);
    fringeLead.width = spanW;
    fringeLead.height = spanH;
    fringeLead.tint = leadEdgeTint;
    fringeLead.alpha = colors.daylight ? 0.58 : 0.62;

    fringeTrail.position.set(-diag * 0.12, -drift * 0.85);
    fringeTrail.width = spanW;
    fringeTrail.height = spanH;
    fringeTrail.tint = trailEdgeTint;
    fringeTrail.alpha = colors.daylight ? 0.5 : 0.52;

    undertow.position.set(diag * 0.055, diag * 0.085 - drift * 0.5);
    undertow.width = spanW * 1.03;
    undertow.height = spanH;
    undertow.tint = undertowTint;
    undertow.alpha = colors.daylight ? 0.9 : 0.97;

    body.position.set(-diag * 0.02, -diag * 0.035);
    body.width = spanW;
    body.height = spanH;
    body.tint = coreTint;
    body.alpha = 0.996;

    const crestBlend = colors.daylight || colors.transparent ? 'normal' : 'add';
    crestLead.blendMode = crestBlend;
    crestLead.position.set(diag * 0.055, drift * 0.62);
    crestLead.width = spanW;
    crestLead.height = spanH;
    crestLead.tint = crestTint;
    crestLead.alpha = colors.daylight ? 0.4 : 0.46;

    crestTrail.blendMode = crestBlend;
    crestTrail.position.set(-diag * 0.055, -drift * 0.62);
    crestTrail.width = spanW;
    crestTrail.height = spanH;
    crestTrail.tint = crestTint;
    crestTrail.alpha = colors.daylight ? 0.32 : 0.36;
  };

  /* Metaphor 3A (`razorSnap`) cold-silver / steel-blue razor blade slash (+ OBS transparent `inkFlood` crossed-blade fallback). */
  const poseRazorBlade = (t) => {
    const colors = env.colors();
    let activeWin = null;
    for (const s of live.values()) {
      const sh = s.shot;
      if (!sh || sh.calm) continue;
      if (sh.transOut === 'razorSnapOut' || sh.transOut === 'opticalSnapOut') {
        const t0 = sh.outAt ?? sh.exitStart;
        if (t > t0 + 0.02 && t < t0 + 0.3) {
          activeWin = { u: progress(t, t0 + 0.02, 0.28), dir: sh.mirror ? -1 : 1, crossed: false };
          break;
        }
      }
    }
    if (!activeWin && colors.transparent && plan.floods?.length) {
      const fl = plan.floods.find((f) => t > f.t - 0.14 && t < f.t + 0.16);
      if (fl) activeWin = { u: progress(t, fl.t - 0.14, 0.3), dir: fl.tone % 2 === 0 ? 1 : -1, crossed: true };
    }
    if (!activeWin) {
      if (razorRig) razorRig.root.visible = false;
      return;
    }
    ensureTransitionTextures();
    if (!razorRig) {
      const root = new PIXI.Container();
      const wake = centered(root, razorTexture);
      const core = centered(root, razorTexture);
      const crossCore = centered(root, razorTexture);
      env.layers.overlay.addChild(root);
      razorRig = { root, wake, core, crossCore };
    }
    const { W } = env.metrics();
    const safe = safeOf();
    const { u, dir, crossed } = activeWin;
    const blend = colors.daylight || colors.transparent ? 'normal' : 'add';
    const maxW = colors.transparent ? safe.w * 0.82 : W * 0.86;
    const wakeW = colors.transparent ? safe.w * 0.88 : W * 0.95;
    const travelSpan = colors.transparent ? safe.w * 0.65 : W * 0.95;
    const cx = W * 0.5 + lerp(-travelSpan * dir, travelSpan * dir, easeInOutCubic(u));
    const rot = dir * -0.045;
    const coreEnv = Math.sin(Math.PI * u) ** 0.85;
    const wakeEnv = Math.sin(Math.PI * u) ** 1.1;

    razorRig.root.visible = true;
    razorRig.core.blendMode = blend;
    razorRig.core.position.set(cx, safe.cy);
    razorRig.core.rotation = rot;
    razorRig.core.width = maxW;
    razorRig.core.height = 4.5;
    razorRig.core.tint = colors.daylight ? 0x1b2a40 : 0xedf6ff;
    razorRig.core.alpha = (colors.daylight ? 0.62 : (colors.transparent ? 0.72 : 0.92)) * coreEnv;

    razorRig.wake.blendMode = blend;
    razorRig.wake.position.set(cx - dir * W * 0.06, safe.cy);
    razorRig.wake.rotation = rot;
    razorRig.wake.width = wakeW;
    razorRig.wake.height = 26;
    razorRig.wake.tint = colors.daylight ? 0x4a6f9c : 0x5fa2ff;
    razorRig.wake.alpha = (colors.daylight ? 0.18 : (colors.transparent ? 0.2 : 0.24)) * wakeEnv;

    razorRig.crossCore.visible = crossed;
    if (crossed) {
      razorRig.crossCore.blendMode = blend;
      razorRig.crossCore.position.set(W - cx, safe.cy + 8);
      razorRig.crossCore.rotation = -rot * 1.3;
      razorRig.crossCore.width = maxW * 0.92;
      razorRig.crossCore.height = 3.8;
      razorRig.crossCore.tint = colors.daylight ? 0x1b2a40 : 0xdceeff;
      razorRig.crossCore.alpha = 0.64 * coreEnv;
    }
  };

  /* Metaphor 3B-II (`shutterBlackout`) 100ms dark shutter breath hold + 1.5px cold-silver horizon mirror slit + 0.09s rapid curtain snap-open! */
  const poseShutterBlackout = (t) => {
    let activeT0 = null;
    for (const bo of plan.blackouts ?? []) {
      if (t > bo.t0 && t < bo.t0 + 0.37) {
        activeT0 = bo.t0;
        break;
      }
    }
    if (activeT0 === null) {
      for (const s of live.values()) {
        const sh = s.shot;
        if (sh?.transOut === 'shutterBlackoutOut') {
          const t0 = sh.outAt ?? sh.exitStart;
          if (t > t0 && t < t0 + 0.37) {
            activeT0 = t0;
            break;
          }
        } else if (sh?.transIn === 'shutterBlackoutIn') {
          const t0 = sh.blackoutAt ?? sh.handoffOriginAt ?? (sh.show - 0.28);
          if (t > t0 && t < t0 + 0.37) {
            activeT0 = t0;
            break;
          }
        }
      }
    }
    if (activeT0 === null) {
      if (blackoutRig) blackoutRig.root.visible = false;
      return;
    }
    ensureTransitionTextures();
    if (!blackoutRig) {
      const root = new PIXI.Container();
      const curtain = whiteSprite(root);
      const slit = centered(root, razorTexture);
      env.layers.overlay.addChild(root);
      blackoutRig = { root, curtain, slit };
    }
    const { W, H } = env.metrics();
    const safe = safeOf();
    const colors = env.colors();
    const dt0 = t - activeT0;
    blackoutRig.root.visible = true;

    // OBS transparent mode strictly forbids full-screen black rectangles (`curtain.alpha = 0`)!
    // In normal/daylight mode, holds full black across `[0.16s, 0.26s]` then snaps open to 0 in just `0.09s` (`to 0.35s`)!
    if (colors.transparent) {
      blackoutRig.curtain.visible = false;
    } else {
      const envA = dt0 <= 0.16
        ? smootherstep(clamp(dt0 / 0.16))
        : dt0 <= 0.26
          ? 1
          : 1 - easeOutQuart(clamp((dt0 - 0.26) / 0.09));
      const peakA = colors.daylight ? 0.72 : 0.94;
      const curtainTint = colors.daylight ? 0x1d2028 : 0x05070c;
      poseBar(blackoutRig.curtain, W * 0.5, H * 0.5, W + 4, H + 4, peakA * envA, curtainTint);
    }

    if (dt0 > 0.155 && dt0 < 0.285) {
      const su = (dt0 - 0.155) / 0.13;
      blackoutRig.slit.visible = true;
      blackoutRig.slit.blendMode = colors.daylight || colors.transparent ? 'normal' : 'add';
      blackoutRig.slit.position.set(W * 0.5, safe.cy);
      blackoutRig.slit.rotation = 0;
      blackoutRig.slit.width = W * 0.74;
      blackoutRig.slit.height = 14;
      blackoutRig.slit.tint = colors.daylight ? 0xe8effa : 0xf0f7ff;
      blackoutRig.slit.alpha = (colors.daylight ? 0.62 : 0.84) * Math.sin(Math.PI * su);
    } else {
      blackoutRig.slit.visible = false;
    }
  };

  /* Lumiere 4A (`beamSweep`) wide 0.58W outer halo + 0.26W bright core volumetric Tyndall light blade aligned across `[t0 - 0.04s, t0 + 0.62s]`. */
  const poseLumiereSweep = (t) => {
    let sweepState = null;
    for (const s of live.values()) {
      const sh = s.shot;
      if (!sh || sh.fusionScene !== 'lumiere') continue;
      if (sh.transOut === 'beamSweepOut' || sh.transOut === 'focusPullOut') {
        const t0 = sh.outAt ?? sh.exitStart;
        if (t > t0 - 0.04 && t < t0 + 0.62) {
          const rawU = progress(t, t0 - 0.04, 0.66);
          sweepState = {
            u: smootherstep(rawU),
            rawU,
            dir: sh.lumiere?.sweepDir ?? (sh.indexInParagraph % 2 === 0 ? 1 : -1),
            chorus: Boolean(sh.climax || (sh.energy ?? 0.5) >= 0.56),
          };
          break;
        }
      }
    }
    if (!sweepState || !env.lightBlade) {
      if (lumiereSweepRig) lumiereSweepRig.root.visible = false;
      return 0;
    }
    if (!lumiereSweepRig) {
      const root = new PIXI.Container();
      const halo = new PIXI.Sprite(env.lightBlade);
      halo.anchor.set(0.5, 0);
      const main = new PIXI.Sprite(env.lightBlade);
      main.anchor.set(0.5, 0);
      const rib = new PIXI.Sprite(env.lightBlade);
      rib.anchor.set(0.5, 0);
      root.addChild(halo, main, rib);
      env.layers.overlay.addChild(root);
      lumiereSweepRig = { root, halo, main, rib };
    }
    const { W, H } = env.metrics();
    const colors = env.colors();
    const diag = Math.hypot(W, H);
    const { u, rawU, dir, chorus } = sweepState;
    const envBell = Math.sin(Math.PI * rawU) ** 0.86;
    const px = W * lerp(0.5 - 0.48 * dir, 0.5 + 0.48 * dir, u);
    const py = -H * 0.08;
    const rot = dir * -0.25;
    const blend = colors.daylight || colors.transparent ? 'normal' : 'add';

    lumiereSweepRig.root.visible = true;
    lumiereSweepRig.halo.blendMode = blend;
    lumiereSweepRig.halo.position.set(px, py);
    lumiereSweepRig.halo.rotation = rot;
    lumiereSweepRig.halo.width = W * 0.58;
    lumiereSweepRig.halo.height = diag * 1.48;
    lumiereSweepRig.halo.tint = colors.daylight
      ? 0xe8c782
      : (chorus ? 0xffdfb0 : 0xcce6ff);
    lumiereSweepRig.halo.alpha = (colors.transparent ? 0.18 : 0.34) * envBell;

    lumiereSweepRig.main.blendMode = blend;
    lumiereSweepRig.main.position.set(px, py);
    lumiereSweepRig.main.rotation = rot;
    lumiereSweepRig.main.width = W * 0.26;
    lumiereSweepRig.main.height = diag * 1.45;
    lumiereSweepRig.main.tint = colors.daylight
      ? 0xfff4d4
      : (chorus ? 0xffecbf : 0xe4f3ff);
    lumiereSweepRig.main.alpha = (colors.transparent ? 0.22 : colors.daylight ? 0.3 : 0.48) * envBell;

    lumiereSweepRig.rib.visible = Boolean(colors.daylight && !colors.transparent);
    if (lumiereSweepRig.rib.visible) {
      lumiereSweepRig.rib.blendMode = 'normal';
      lumiereSweepRig.rib.position.set(px + dir * W * 0.018, py);
      lumiereSweepRig.rib.rotation = rot;
      lumiereSweepRig.rib.width = W * 0.22;
      lumiereSweepRig.rib.height = diag * 1.42;
      lumiereSweepRig.rib.tint = 0xd8a956;
      lumiereSweepRig.rib.alpha = 0.24 * envBell;
    }
    return dir * 0.15 * Math.sin(Math.PI * rawU);
  };

  /* Nebbia 5A (`rainWash`) dual-layer 512x256 crystalline wet rain-streaked glass curtain sliding down at -8° + ambient rain breath (strictly authentic rainy Nebbia only; Dry Nebbia `mistDissolveOut` stays clean bokeh!). */
  const poseRainWash = (t) => {
    let activeWash = null;
    for (const s of live.values()) {
      const sh = s.shot;
      if (!sh || sh.fusionScene !== 'nebbia') continue;
      if (sh.transOut === 'rainWashOut' && sh.weather === 'rain') {
        const t0 = sh.outAt ?? sh.exitStart;
        if (t > t0 - 0.04 && t < t0 + 0.66) {
          activeWash = { t0, bounds: s.bounds };
          break;
        }
      }
    }
    if (!activeWash) {
      if (rainWashRig) rainWashRig.root.visible = false;
      env.particles?.setRainWashBoost?.(0);
      return;
    }
    ensureTransitionTextures();
    if (!rainWashRig) {
      const root = new PIXI.Container();
      const primary = centered(root, rainWashTexture);
      const trail = centered(root, rainWashTexture);
      env.layers.overlay.addChild(root);
      rainWashRig = { root, primary, trail };
    }
    const { W, H } = env.metrics();
    const colors = env.colors();
    const { t0, bounds: b } = activeWash;
    const u1 = progress(t, t0 - 0.04, 0.7);
    const u2 = clamp((t - (t0 + 0.04)) / (0.7 / 1.18));
    env.particles?.setRainWashBoost?.(Math.sin(Math.PI * u1));

    const blend = colors.daylight || colors.transparent ? 'normal' : 'add';
    const tint = colors.daylight ? 0x6c8ead : mixNumber(0x90c6fa, 0xf6d8b4, 0.28);
    const w1 = colors.transparent ? Math.min(W * 0.85, Math.max(360, (b?.w ?? 340) * 1.45)) : W * 0.92;
    const h1 = colors.transparent ? Math.min(H * 0.75, Math.max(220, (b?.h ?? 130) * 2.4)) : H * 0.78;

    rainWashRig.root.visible = true;
    rainWashRig.primary.blendMode = blend;
    rainWashRig.primary.position.set(W * 0.49, H * lerp(0.14, 0.88, smootherstep(u1)));
    rainWashRig.primary.rotation = -0.14;
    rainWashRig.primary.width = w1;
    rainWashRig.primary.height = h1;
    rainWashRig.primary.tint = tint;
    rainWashRig.primary.alpha = (colors.transparent ? 0.15 : colors.daylight ? 0.19 : 0.24) * (Math.sin(Math.PI * u1) ** 0.85);

    rainWashRig.trail.visible = u2 > 0.005 && u2 < 0.995;
    if (rainWashRig.trail.visible) {
      rainWashRig.trail.blendMode = blend;
      rainWashRig.trail.position.set(W * 0.54, H * lerp(0.1, 0.9, smootherstep(u2)));
      rainWashRig.trail.rotation = -0.14;
      rainWashRig.trail.width = w1 * 0.93;
      rainWashRig.trail.height = h1 * 0.87;
      rainWashRig.trail.tint = tint;
      rainWashRig.trail.alpha = (colors.transparent ? 0.1 : colors.daylight ? 0.13 : 0.16) * Math.sin(Math.PI * u2);
    }
  };

  /* The light leaving a line's characters, registered with its exact time and places. */
  const registerBursts = (s) => {
    const isHanabiAscend = s.shot.fusionScene === 'hanabi' && s.shot.transOut === 'ascendFlowOut' && !s.shot.calm;
    const style = isHanabiAscend ? 'hanabiTail'
      : (s.shot.accentWeather === 'fireworks' && s.shot.fusionScene === 'hanabi') ? 'sparks'
        : s.shot.accentWeather === 'sparkler' || s.shot.weather === 'embers' ? 'embers'
          : s.shot.weather === 'none' ? null : 'motes';
    if (!style || s.shot.transOut === 'cutOut') return;
    const { W, H } = env.metrics();
    const colors = env.colors();
    const main = s.glyphs;
    const targetPoints = isHanabiAscend ? 16 : 20;
    const step = Math.max(1, Math.ceil(main.length / targetPoints));
    env.particles.addGlyphBurst(`shot:${s.key}`, {
      t0: isHanabiAscend ? (s.shot.outAt ?? s.exitStart) : (s.exitStart + 0.08),
      points: main.filter((_, i) => i % step === 0).map((glyph) => ({ x: W / 2 + glyph.g.x, y: H / 2 + glyph.g.y })),
      style,
      spinDir: s.shot.handoffSpinDir ?? s.shot.hanabi?.spinDir ?? 1,
      tint: (style === 'sparks' || style === 'hanabiTail') ? colors.particle(s.shot.paragraph) : colors.accentNumber,
      seed: hashString(s.key),
    });
  };

  // ---------------------------------------------------------------- posing

  const motionOut = { rot: 0, scale: 1, dx: 0, dy: 0, alpha: 1 };

  const hideGlyph = (glyph) => {
    glyph.sharp.visible = false;
    glyph.glow.visible = false;
    if (glyph.shadow) glyph.shadow.visible = false;
    if (glyph.red) glyph.red.visible = glyph.blue.visible = false;
    if (glyph.ghosts) glyph.ghosts[0].visible = glyph.ghosts[1].visible = false;
  };

  const placeSprite = (sprite, alpha, x, y, sx, sy, rotation, skew) => {
    sprite.visible = alpha > 0.003;
    if (!sprite.visible) return;
    sprite.position.set(x, y);
    sprite.scale.set(sx, sy);
    sprite.rotation = rotation;
    sprite.skew.x = skew;
    sprite.alpha = Math.min(1, alpha);
  };

  const poseCamera = (s, t, W, H) => {
    const pose = computeShotCameraPose({
      shot: s.shot,
      exitEnd: s.exitEnd,
      lineInfo: s.lineInfo,
      safe: s.shot.camera === 'fly' ? safeOf() : null,
      t,
      W,
      H,
    });
    s.lastPose = pose;
    s.blurPx = pose.blurPx ?? 0;
    s.transBlur = pose.transBlur;
    s.root.position.set(pose.x, pose.y);
    s.root.scale.set(pose.scale);
    s.root.rotation = pose.rotation;
    s.root.alpha = pose.alpha;
    s.root.visible = pose.alpha > 0.003;
    if (s.filterWrap) s.filterWrap.visible = s.root.visible;
  };

  const poseShot = (s, t, frame) => {
    const { W, H } = env.metrics();
    if (t < s.shot.show - 0.05) {
      releaseBlurSlot(s);
      s.root.visible = false;
      if (s.filterWrap) s.filterWrap.visible = false;
      if (s.portalRoot) s.portalRoot.visible = false;
      if (s.breathRoot) s.breathRoot.visible = false;
      s.warmBreathEnv = 0;
      return;
    }
    poseCamera(s, t, W, H);
    if (!s.root.visible) {
      releaseBlurSlot(s);
      for (const update of s.decor) update(t, s, frame);
      return;
    }
    // Resident 2-slot optical Gaussian bokeh (`quality: 2, resolution: 0.5`) mounted on static `s.filterWrap`
    // with fixed `screenFilterArea`, smoothly gated at `blurAmt > 0.08` and detached (`filters = null`) during singing dwell!
    const blurAmt = s.blurPx ?? 0;
    const isDayBeamSweep = env.colors().daylight
      && (s.shot.transOut === 'beamSweepOut' || s.shot.transIn === 'beamSweepIn' || s.shot.transOut === 'focusPullOut' || s.shot.transIn === 'focusPullIn');
    const appliedBlur = isDayBeamSweep ? Math.min(11.8, blurAmt) : blurAmt;
    const filterTarget = s.filterWrap ?? s.root;
    filterTarget.filterArea = screenFilterArea;
    if (appliedBlur > 0.08) {
      const filter = acquireBlurSlot(s, appliedBlur);
      if (filter && (!filterTarget.filters || filterTarget.filters[0] !== filter)) {
        filterTarget.filters = [filter];
      }
    } else {
      releaseBlurSlot(s);
    }
    const { shot, isShutter, isSilk } = s;
    const enterSpec = ENTER[shot.enter] ?? ENTER.rise;
    const exitSpec = EXIT[shot.exit] ?? EXIT.dissolve;
    const sing = SING[shot.sing] ?? SING.glow;
    const colors = env.colors();
    const daylight = colors.daylight;
    const transparent = colors.transparent;
    const motion = frame.motion;
    const g = { t, id: 0, r1: 0, r2: 0, r3: 0, cx: 0, cy: 0, dirX: shot.dir.x, dirY: shot.dir.y };
    const moving = MOVING_KINDS.includes(shot.layout) && !isShutter;
    const isWorld = shot.layout === 'world';
    const safe = isWorld ? safeOf() : null;
    const cosRoot = Math.cos(s.root.rotation);
    const sinRoot = Math.sin(s.root.rotation);
    // Universal top-viewport soft-fade safety mask: widens during high-velocity crane/pinwheel flights (`blurPx > 2.5`),
    // while restoring strict `0.035H..0.115H` head-guillotine protection on steady singing frames (`blurPx === 0`).
    const inFastVertTrans = blurAmt > 2.5;
    const viewportEdgeFade = (localX, localY, glyphSize = 0) => {
      const screenY = s.root.position.y + (localX * sinRoot + localY * cosRoot) * s.root.scale.y;
      const topEdge = screenY - glyphSize * 0.55 * s.root.scale.y;
      const topGuard = inFastVertTrans
        ? smoothstep(0, H * 0.06, topEdge)
        : smoothstep(H * 0.035, H * 0.115, topEdge);
      if (!isWorld) return topGuard;
      return topGuard * worldEdgeMask({ localY, glyphSize, rootY: s.root.position.y, rootScaleY: s.root.scale.y, H, safeTop: safe.top, safeBottom: safe.bottom });
    };
    const timingClass = shot.timingClass ?? 'normal';
    const baseTailChar = shot.calm ? 0.68 : timingClass === 'micro' ? 0.18 : timingClass === 'short' ? 0.3 : 0.48;
    const baseTailUnit = shot.calm ? 0.9 : (timingClass === 'micro' || timingClass === 'short') ? 0.32 : 0.65;
    const exitDur = s.exitDur ?? exitSpec.dur;
    let sweepWeight = 0;
    let sweepX = 0;
    let sweepY = 0;
    let sweepSize = 0;
    let sweepRot = 0;
    let sweepDensitySum = 0;

    for (const glyph of s.glyphs) {
      const o = resetTransform(tmp);
      g.id = glyph.id;
      g.r1 = glyph.r1;
      g.r2 = glyph.r2;
      g.r3 = glyph.r3;
      g.cx = glyph.cx;
      g.cy = glyph.cy;

      const enterP = (t - glyph.enterAt) / (glyph.enterDur ?? s.enterDuration);
      const revealDur = glyph.revealDur ?? s.revealDuration ?? s.enterDuration;
      const revealP = (t - glyph.enterAt) / revealDur;
      if (revealP < 0) {
        hideGlyph(glyph);
        continue;
      }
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

      // Motion displacement uses whole-word timing on Latin words so letters never jump out of baseline;
      // optical halation focus still sweeps smoothly across each syllable/character.
      const wg = glyph.wordMeta;
      const motionStart = wg ? wg.first : glyph.timing.start;
      const motionEnd = wg ? wg.last : glyph.timing.end;
      const sinceMotion = t - motionStart;
      const motionDur = Math.max(0.12, motionEnd - motionStart);
      if (sinceMotion >= 0) sing(sinceMotion, motionDur, o, g);

      if (!s.containerOwnedExit) {
        const exitP = (t - glyph.exitAt) / exitDur;
        if (exitP >= 1) {
          hideGlyph(glyph);
          continue;
        }
        if (exitP > 0) exitSpec.fn(exitP, g, o);
      }

      // 3-state optical envelope: Unsung Readable Base -> Smooth Singing Highlight -> Sung Afterglow / Receded Z-Layer.
      const piece = s.pieces[glyph.g.piece];
      const fStart = isShutter && wg ? wg.first : glyph.timing.start;
      const fEnd = Math.max(fStart + 0.08, isShutter && wg ? wg.last : glyph.timing.end);
      const charDur = Math.max(0.1, fEnd - fStart);
      const pastRecedeFloor = !transparent && !daylight
        ? (isWorld && isShutter ? 0.215 : (isWorld ? 0.27 : isShutter ? 0.3 : 0.38))
        : null;
      const prelimOptical = computeGlyphOpticalState({
        shot,
        isShutter,
        isSilk,
        isHero: glyph.isHeroGlyph,
        daylight,
        transparent,
        fStart,
        fEnd,
        emptyBeat: (isShutter && wg ? wg.emptyBeat : glyph.timing.emptyBeat) ?? 0,
        pieceFirst: piece.first,
        pieceLast: piece.last,
        pastAt: glyph.pastAt,
        pastRecedeFloor,
        baseTailChar,
        baseTailUnit,
        oAlpha: o.alpha,
        oBlur: o.blur,
        transBlur: s.transBlur ?? 0,
        pieceAlpha: 1,
        edgeFade: 1,
        t,
      });
      const { anticipation, charFocus, sungDone, activeFocus, past, finalStateAlpha, blur } = prelimOptical;

      // Shutter mode locks scale strictly at 1.0 during singing (zero baseline shimmer) and recedes past lines in Z;
      // Silk & Slow modes apply smooth whole-word synced focus breath.
      let focusScale = 1;
      if (!isShutter) {
        let scaleFocus = charFocus;
        let scaleDone = sungDone;
        if (wg) {
          const wTail = baseTailChar + 0.25 * Math.min(2, wg.emptyBeat);
          const wIn = smoothstep(wg.first - 0.12, wg.first + Math.max(0.18, Math.min(0.32, motionDur * 0.78)), t);
          const wAfter = t > wg.last ? easeOutCubic(clamp((t - wg.last) / wTail, 0, 1)) : 0;
          scaleFocus = wIn * (1 - wAfter);
          scaleDone = smoothstep(wg.first - 0.04, wg.first + Math.max(0.18, Math.min(0.32, motionDur * 0.85)), t);
        }
        focusScale = lerp(lerp(0.986, 0.994, scaleDone), 0.982, past)
          + (shot.calm ? 0.02 : 0.03) * (0.35 * activeFocus + 0.65 * scaleFocus);
      }
      const zDepthScale = isShutter && past > 0 ? lerp(1, isWorld ? 0.965 : 0.945, past) : 1;

      const size = glyph.g.size;
      const dx = o.dx * size * motion;
      const dy = o.dy * size * motion;
      // Beat energy never pumps glyph scale; typography remains rock-solid.
      const scaleX = (1 + (o.sx - 1) * motion) * focusScale * zDepthScale;
      const scaleY = (1 + (o.sy - 1) * motion) * focusScale * zDepthScale;
      let sx = glyph.scaleBase * scaleX;
      let sy = glyph.scaleBase * scaleY;
      const dRot = o.rot * motion;
      let rotation = glyph.g.rotation + dRot;
      const travel = !lockSnapKerning && enterP < 1
        ? (1 - (isShutter ? easeShutter(clamp(enterP)) : isSilk ? silkOut(clamp(enterP)) : easeOutCubic(clamp(enterP)))) * motion
        : 0;

      let x;
      let y;
      if (wg) {
        // Pivot Latin word letters about their shared word center so kerning and baselines stay locked.
        const relX = (glyph.g.x - wg.x) * (1 + (o.sx - 1) * motion) * focusScale;
        const relY = (glyph.g.y - wg.y) * (1 + (o.sy - 1) * motion) * focusScale;
        const cr = Math.cos(dRot);
        const sr = Math.sin(dRot);
        x = wg.x + (relX * cr - relY * sr) + dx + glyph.offX * travel;
        y = wg.y + (relX * sr + relY * cr) + dy + glyph.offY * travel;
      } else {
        x = glyph.g.x + dx + glyph.offX * travel;
        y = glyph.g.y + dy + glyph.offY * travel;
      }
      if (zDepthScale < 1) {
        // Completed past lines in Montage Shutter recede uniformly toward their phrase center in Z-space.
        x = piece.x + (x - piece.x) * zDepthScale;
        y = piece.y + (y - piece.y) * zDepthScale + (isWorld ? 0 : piece.size * 0.045 * past);
      }

      let pieceAlpha = 1;
      if (moving) {
        const m = computePieceMotion(shot, piece, t, motionOut);
        const c = Math.cos(m.rot * motion);
        const n = Math.sin(m.rot * motion);
        const px = x - piece.x;
        const py = y - piece.y;
        x = piece.x + m.dx * motion + (px * c - py * n) * m.scale;
        y = piece.y + m.dy * motion + (px * n + py * c) * m.scale;
        rotation += m.rot * motion;
        sx *= m.scale;
        sy *= m.scale;
        pieceAlpha = m.alpha;
      }

      const edgeFade = viewportEdgeFade(x, y, size);
      const visibility = o.alpha * pieceAlpha * finalStateAlpha * edgeFade;
      // True optical Gaussian bokeh (`PIXI.BlurFilter`) handles defocus smoothing on s.root;
      // keep letterforms cohesive rather than hiding sharp sprites behind unblurred circles.
      const lensBokeh = smoothstep(0.22, 0.72, s.transBlur ?? 0);
      const glyphBlur = clamp(Math.max(o.blur, blur * 0.2));
      const baseBlurPenalty = isSilk ? 0.3 * glyphBlur * (1 - 0.65 * activeFocus) : 0.3 * glyphBlur;
      const sharpBlurPenalty = lerp(baseBlurPenalty, 0.16, lensBokeh);
      placeSprite(glyph.sharp, visibility * (1 - sharpBlurPenalty), x, y, sx, sy, rotation, o.skew);
      if (glyph.shadow) {
        // Strict low-alpha shadow gate: zero dark drop-shadow at alpha <= 0.35 + quadratic ramp above 0.35,
        // preventing any dark charcoal/muddy shadow contour during early mist emergence.
        const lowAlphaShadowGate = visibility <= 0.35 ? 0 : (o.alpha * o.alpha) * smoothstep(0.35, 0.72, visibility);
        if (lowAlphaShadowGate <= 0.001) {
          glyph.shadow.visible = false;
        } else {
          const crispBacklitOnly = isSilk && shot.layout !== 'type' && !transparent;
          if (crispBacklitOnly) {
            const shadowAlpha = 0.22 * smoothstep(0.12, 0.55, activeFocus) * lowAlphaShadowGate;
            const oy = Math.min(size * 0.018, 1.4);
            placeSprite(glyph.shadow, visibility * (1 - blur) * shadowAlpha, x, y + oy, sx, sy, rotation, o.skew);
          } else {
            const shadowGate = transparent ? 1 : smoothstep(0.2, 0.58, Math.max(sungDone, activeFocus));
            const shadowAlpha = (transparent ? 0.44 : (daylight ? 0.11 : 0.24)) * shadowGate * lowAlphaShadowGate;
            const ox = Math.min(size * 0.032, 4.5);
            const oy = Math.min(size * 0.042, 6);
            placeSprite(glyph.shadow, visibility * (1 - blur) * shadowAlpha, x + ox, y + oy, sx, sy, rotation, o.skew);
          }
        }
      }

      const syllableU = wg ? clamp((t - wg.first) / motionDur) : clamp((t - fStart) / charDur);
      const shimmer = isSilk ? shimmerWave(syllableU) * charFocus : 0;
      const densityDamp = isSilk ? glyph.densityDamp : 1;
      if (s.anamorphicSweep && charFocus > 0.015 && visibility > 0.02) {
        const w = charFocus * (0.45 + 0.55 * charFocus) * (glyph.isKeyword ? 1.24 : 1) * edgeFade;
        sweepWeight += w;
        sweepX += x * w;
        sweepY += y * w;
        sweepSize += size * w;
        sweepRot += rotation * w;
        sweepDensitySum += densityDamp * w;
      }

      // Airy starlight mist aura during early emergence (bell-peaked at 50% reveal, exact 0 at 0% and 100%)
      // plus gentle starlight focal spotlight on the currently sung character/kana.
      const enterMist = revealP > 0 && revealP < 1 ? Math.sin(Math.PI * clamp(revealP)) * (1 - past) : 0;
      let glowAlpha;
      if (transparent) {
        glowAlpha = o.alpha * (((isSilk ? 0.14 : 0.16) * activeFocus + (isSilk ? 0.07 : 0.09) * charFocus + 0.05 * shimmer + 0.045 * enterMist) * glyph.glowScale * densityDamp * (1 - past));
      } else if (daylight) {
        glowAlpha = o.alpha * ((((isSilk ? (0.04 + 0.028 * shimmer + 0.018 * frame.pulse) : 0.05) * charFocus) + 0.025 * enterMist) * glyph.glowScale * densityDamp * (1 - past));
      } else if (isSilk) {
        // Clamped halo gain + 0.48x–0.55x dense-row attenuation keeps CJK counters razor-sharp even on dense Silk rows,
        // while early mist emergence carries a translucent additive starlight veil (never dark or charcoal).
        const mistVeil = 0.055 * enterMist * (0.35 + 0.65 * o.alpha);
        const preGlow = (0.032 * anticipation * (1 - sungDone)) * o.alpha;
        const liveGlow = o.alpha * (0.15 * activeFocus + 0.11 * charFocus + 0.04 * frame.level * activeFocus + 0.08 * frame.pulse * activeFocus + 0.11 * shimmer + o.glow * 0.18 * activeFocus) * glyph.glowScale;
        const afterGlow = o.alpha * 0.02 * sungDone * (1 - activeFocus) * (1 - past);
        const rawGlow = mistVeil * 0.72 + (preGlow + liveGlow + afterGlow + o.alpha * blur * 0.14 * activeFocus) * densityDamp;
        const fastCap = 0.31 * densityDamp;
        glowAlpha = Math.min(fastCap, rawGlow);
      } else {
        const mistVeil = (shot.calm ? 0.068 : isShutter ? 0.052 : 0.062) * enterMist * (0.35 + 0.65 * o.alpha);
        const preGlow = o.alpha * 0.06 * anticipation * (1 - sungDone);
        const liveGlow = o.alpha * (0.22 * activeFocus + 0.2 * charFocus + 0.07 * frame.level * activeFocus + o.glow * 0.4 * activeFocus) * glyph.glowScale;
        const afterGlow = o.alpha * 0.026 * sungDone * (1 - activeFocus) * (1 - past);
        const cap = shot.calm ? 0.42 : 0.5;
        glowAlpha = Math.min(cap, mistVeil + preGlow + liveGlow + afterGlow + o.alpha * blur * 0.22 * activeFocus);
      }
      const shotT0 = shot.outAt ?? shot.exitStart;
      const isHanabiPinwheel = shot.fusionScene === 'hanabi'
        && ((shot.transIn === 'ascendFlowIn' && t < shot.show + 0.54) || (shot.transOut === 'ascendFlowOut' && t > shotT0));
      const isLumiereBleach = (shot.transOut === 'beamSweepOut' || shot.transOut === 'focusPullOut') && t > shotT0;
      const bleachEnv = isLumiereBleach ? Math.sin(Math.PI * progress(t, shotT0, 0.5)) : 0;
      const pinwheelStreak = isHanabiPinwheel && lensBokeh > 0.05 ? lensBokeh : 0;
      glowAlpha = Math.min(
        0.72,
        glowAlpha
          + visibility * lensBokeh * (daylight ? 0.06 : 0.1)
          + visibility * pinwheelStreak * (daylight ? 0.12 : 0.2)
          + visibility * bleachEnv * (daylight ? 0.16 : 0.26),
      ) * edgeFade;
      const focalBreath = !isShutter && !isSilk ? 0.05 * charFocus : 0.02 * charFocus;
      const glowScaleUp = (1 + (isSilk ? 0.06 : 0.08) * blur + 0.14 * lensBokeh + focalBreath) / GLOW_RES;
      const glideWake = isSilk && revealP < 1 ? 0.16 * (1 - softReveal(revealP)) * Math.abs(shot.dir.x || 1) : 0;
      const anamorphicX = isSilk ? (1 + (0.15 * shimmer + 0.06 * frame.pulse * activeFocus + glideWake) * densityDamp) : 1;
      const anamorphicY = (isSilk ? (1 + 0.02 * shimmer * densityDamp) : 1) * (1 + 0.44 * pinwheelStreak);
      let finalGlowTint = mixNumber(glyph.mistGlowTint, glyph.glowTint, clamp(Math.max(activeFocus, sungDone * 0.65)));
      if (pinwheelStreak > 0) {
        finalGlowTint = mixNumber(finalGlowTint, daylight ? 0xdf7b4a : (colors.warm ?? 0xffb86b), 0.48 * pinwheelStreak);
      } else if (bleachEnv > 0) {
        finalGlowTint = mixNumber(finalGlowTint, daylight ? 0xffe6a8 : 0xf4f9ff, 0.55 * bleachEnv);
      }
      glyph.glow.tint = finalGlowTint;
      placeSprite(glyph.glow, glowAlpha, x, y, sx * glowScaleUp * anamorphicX, sy * glowScaleUp * anamorphicY, rotation, o.skew);

      const restTint = mixNumber(glyph.unsungTint, glyph.afterTint, sungDone);
      const stateTint = mixNumber(restTint, glyph.activeTint, activeFocus);
      let tint = mixNumber(stateTint, glyph.pastTint, past);
      if (!daylight && !transparent && revealP < 1) {
        // Keep low-alpha mist emergence pure starlight-ivory (never warm-brown or charcoal against dark washes).
        tint = mixNumber(tint, 0xf8faff, (1 - o.alpha) * 0.55 * (1 - activeFocus));
      }
      if (o.tint > 0) tint = mixNumber(tint, colors.accentNumber, o.tint * activeFocus * (isSilk ? 0.82 : 1));
      if (shimmer > 0.01) {
        const ivoryGold = daylight ? colors.accentNumber : mixNumber(colors.accentNumber, colors.hot, 0.52);
        tint = mixNumber(tint, ivoryGold, (daylight ? 0.22 : 0.34) * shimmer);
      }
      glyph.sharp.tint = tint;

      if (glyph.sharp.texture !== glyph.sharpTexture) {
        glyph.sharp.texture = glyph.sharpTexture;
      }
      if (glyph.ghosts) {
        const trailX = -Math.sign(o.dx || shot.dir.x) * size * 0.48 * o.ghost;
        const trailY = -Math.sign(o.dy || shot.dir.y) * size * 0.48 * o.ghost * (shot.dir.y ? 1 : 0);
        placeSprite(glyph.ghosts[0], visibility * 0.2 * o.ghost, x + trailX, y + trailY, sx, sy, rotation, o.skew);
        placeSprite(glyph.ghosts[1], visibility * 0.09 * o.ghost, x + trailX * 2, y + trailY * 2, sx, sy, rotation, o.skew);
      }
    }

    // Pose furigana rubies synchronously with their parent phrase's soft-mist reveal and smooth syllable warmth (zero halo blur).
    if (s.rubies?.length) {
      for (const r of s.rubies) {
        const enterP = (t - r.enterAt) / (r.enterDur ?? s.enterDuration);
        const revealP = (t - r.enterAt) / (r.revealDur ?? s.revealDuration ?? s.enterDuration);
        const exitP = s.containerOwnedExit ? 0 : (t - r.exitAt) / exitDur;
        if (revealP < 0 || exitP >= 1) {
          r.sprite.visible = false;
          continue;
        }
        const enterFade = revealP < 1 ? softReveal(revealP) : 1;
        const travelEase = enterP < 1 ? (isShutter ? easeShutter(clamp(enterP)) : isSilk ? silkOut(clamp(enterP)) : easeOutCubic(clamp(enterP))) : 1;
        const exitFade = !s.containerOwnedExit && exitP > 0 ? 1 - easeInCubic(clamp(exitP)) : 1;
        const rDur = Math.max(0.1, r.end - r.start);
        const rIn = smoothstep(r.start - (isShutter ? 0.08 : 0.11), r.start + Math.max(isShutter ? 0.14 : 0.18, Math.min(0.28, rDur * 0.72)), t);
        const rAfter = t > r.end ? easeOutCubic(clamp((t - r.end) / baseTailChar, 0, 1)) : 0;
        const rFocus = rIn * (1 - rAfter);
        const rDone = smoothstep(r.start - 0.04, r.start + Math.max(0.18, Math.min(0.3, rDur * 0.85)), t);
        const rPastSpan = isWorld && isShutter ? 0.48 : (isShutter ? 0.54 : 0.68);
        const rPast = t > r.pastAt ? smoothstep(r.pastAt, r.pastAt + rPastSpan, t) : 0;
        const peakA = daylight && !transparent ? (isShutter ? 0.74 : 0.72) : (isShutter ? 0.82 : 0.78);
        const unsungRubyA = daylight && !transparent ? 0.36 : 0.38;
        const baseA = lerp(lerp(unsungRubyA, isShutter ? 0.48 : 0.5, rDone), peakA, rFocus);
        const alpha = enterFade * exitFade * lerp(baseA, isWorld && isShutter ? 0.198 : (isShutter ? 0.24 : 0.28), rPast * (1 - rFocus));

        const piece = s.pieces[r.piece];
        const travel = !s.shot || isSnapLockIn(s.shot.transIn) ? 0 : (enterP < 1 ? (1 - travelEase) * motion : 0);
        let rx = r.x + (piece?.enterX ?? 0) * (isShutter ? 0.5 : 0.68) * travel;
        let ry = r.y + (piece?.enterY ?? 0) * (isShutter ? 0.5 : 0.68) * travel + (1 - enterFade) * r.size * 0.28 * motion;
        let rRot = r.rotation;
        let rScale = isShutter && rPast > 0 ? lerp(1, isWorld ? 0.965 : 0.945, rPast) : 1;
        if (rScale < 1 && piece) {
          rx = piece.x + (rx - piece.x) * rScale;
          ry = piece.y + (ry - piece.y) * rScale + (isWorld ? 0 : piece.size * 0.045 * rPast);
        }
        let pAlpha = 1;
        if (moving && piece) {
          const m = computePieceMotion(shot, piece, t, motionOut);
          const c = Math.cos(m.rot * motion);
          const n = Math.sin(m.rot * motion);
          const px = rx - piece.x;
          const py = ry - piece.y;
          rx = piece.x + m.dx * motion + (px * c - py * n) * m.scale;
          ry = piece.y + m.dy * motion + (px * n + py * c) * m.scale;
          rRot += m.rot * motion;
          rScale *= m.scale;
          pAlpha = m.alpha;
        }
        const hostVis = r.hostGlyphs?.length
          ? Math.max(...r.hostGlyphs.map((gl) => (gl.sharp.visible ? gl.sharp.alpha : 0)))
          : 1;
        if (hostVis <= 0.01) {
          r.sprite.visible = false;
          continue;
        }
        const finalRubyAlpha = Math.min(alpha * pAlpha, hostVis * 0.88) * viewportEdgeFade(rx, ry, r.size);
        placeSprite(r.sprite, finalRubyAlpha, rx, ry, rScale, rScale, rRot, 0);
      }
    }

    if (s.anamorphicSweep) {
      const { halo, core } = s.anamorphicSweep;
      if (sweepWeight > 0.025) {
        const cx = sweepX / sweepWeight;
        const cy = sweepY / sweepWeight;
        const cs = sweepSize / sweepWeight;
        const cr = sweepRot / sweepWeight;
        const avgDensity = sweepDensitySum / sweepWeight;
        const sweepDamp = 0.72 + 0.28 * avgDensity;
        const envA = clamp(Math.sqrt(sweepWeight), 0, 1.05) * s.presence(t) * viewportEdgeFade(cx, cy, cs * 1.1) * sweepDamp;
        const haloBase = transparent ? 0.052 : daylight ? 0.044 : 0.078;
        const coreBase = transparent ? 0.056 : daylight ? 0.042 : 0.092;
        const pulseBoost = 1 + 0.2 * frame.pulse;
        halo.visible = envA * haloBase > 0.003;
        core.visible = envA * coreBase > 0.003;
        if (halo.visible) {
          halo.position.set(cx, cy);
          halo.rotation = cr;
          halo.width = cs * (6.8 + 1.2 * frame.pulse);
          halo.height = cs * 1.16;
          halo.alpha = Math.min(0.135, envA * haloBase * pulseBoost);
        }
        if (core.visible) {
          core.position.set(cx, cy);
          core.rotation = cr;
          core.width = cs * (5.2 + 1.0 * frame.pulse);
          core.height = cs * 0.26;
          core.alpha = Math.min(0.155, envA * coreBase * pulseBoost);
        }
      } else {
        halo.visible = false;
        core.visible = false;
      }
    }

    if (s.bloomLocalHalo) {
      const originT0 = shot.handoffOriginAt ?? (shot.show - 0.12);
      if (transparent && t >= originT0 + 0.02 && t < originT0 + 0.54) {
        const u = progress(t, originT0 + 0.02, 0.52);
        const envB = Math.sin(Math.PI * u) ** 1.55;
        const b = s.bounds ?? { w: 320, h: 140, left: -160, right: 160, top: -70, bottom: 70 };
        s.bloomLocalHalo.visible = envB > 0.01;
        s.bloomLocalHalo.position.set(((b.left ?? -160) + (b.right ?? 160)) * 0.5, ((b.top ?? -70) + (b.bottom ?? 70)) * 0.5);
        s.bloomLocalHalo.width = Math.max(340, (b.w ?? 320) * 1.35) * (0.9 + 0.25 * envB);
        s.bloomLocalHalo.height = Math.max(200, (b.h ?? 140) * 1.65) * (0.9 + 0.25 * envB);
        s.bloomLocalHalo.alpha = 0.22 * envB;
      } else {
        s.bloomLocalHalo.visible = false;
      }
    }

    for (const update of s.decor) update(t, s, frame);
  };

  /* Bold Cinema optical post-FX & cross-layer stage lighting envelopes:
   * - Hard-locks `flash = 0` when `colors.transparent === true` (zero full-screen flash box on OBS!)
   * - Warm apricot-gold sunset exposure wave on `bloomBurst`, 0.15 zoom barrel impact on `razorSnap`/`shutterBlackout`,
   *   0.10 wide-angle warp + skylight pulse on `corridorPush`, and `warmBreathEnv` streetlamp bokeh swell on `nebbia`. */
  const effectsAt = (t, lumiereSweepOffset = 0) => {
    const colors = env.colors();
    const daylight = Boolean(colors.daylight);
    const transparent = Boolean(colors.transparent);
    let flash = 0;
    let flashColor = null;
    const rgb = 0;
    let distort = 0;
    let hanabiBloomEnv = 0;
    let dioramaPushEnv = 0;
    let dioramaCraneEnv = 0;
    let dioramaCraneDir = 1;
    let warmBreathEnv = 0;

    for (const s of live.values()) {
      const { shot } = s;
      if (!shot) continue;
      if (s.warmBreathEnv > warmBreathEnv) warmBreathEnv = s.warmBreathEnv;
      if (shot.calm && shot.fusionScene !== 'lumiere') continue;

      const t0Out = shot.outAt ?? shot.exitStart;

      // 1B. Hanabi `bloomBurst`: calibrated translucent sunset coral-amber exposure wave [1.0, 0.70, 0.36] (`flash <= 0.16`, strict `t >= originT0 + 0.02` zero pre-flash!)
      if (shot.transOut === 'bloomBurstOut' && t >= t0Out + 0.02 && t < t0Out + 0.54) {
        const envB = Math.sin(Math.PI * progress(t, t0Out + 0.02, 0.52)) ** 1.55;
        hanabiBloomEnv = Math.max(hanabiBloomEnv, envB);
        distort = Math.abs(-0.07 * envB) > Math.abs(distort) ? -0.07 * envB : distort;
        const f = (daylight ? 0.095 : 0.16) * envB;
        if (f > flash) {
          flash = f;
          flashColor = daylight ? [0.98, 0.84, 0.62] : [1.0, 0.7, 0.36];
        }
      } else if (shot.transIn === 'bloomBurstIn') {
        const originT0 = shot.handoffOriginAt ?? (shot.show - 0.12);
        if (t >= originT0 + 0.02 && t < originT0 + 0.54) {
          const envB = Math.sin(Math.PI * progress(t, originT0 + 0.02, 0.52)) ** 1.55;
          hanabiBloomEnv = Math.max(hanabiBloomEnv, envB);
          if (Math.abs(distort) < 0.07 * envB) distort = -0.07 * envB;
          const f = (daylight ? 0.095 : 0.16) * envB;
          if (f > flash) {
            flash = f;
            flashColor = daylight ? [0.98, 0.84, 0.62] : [1.0, 0.7, 0.36];
          }
        }
      }

      // 2A & 2B. Diorama `corridorPush` & `corridorCrane`: horizon skylight pulse + 0.10 wide-angle lens warp
      if (shot.transOut === 'corridorPushOut' && t > t0Out && t < t0Out + 0.58) {
        const envD = Math.sin(Math.PI * progress(t, t0Out, 0.58)) ** 1.25;
        dioramaPushEnv = Math.max(dioramaPushEnv, envD);
        const d = 0.1 * Math.sin(Math.PI * progress(t, t0Out, 0.54));
        if (d > distort) distort = d;
      } else if (shot.transOut === 'corridorCraneOut' && t > t0Out && t < t0Out + 0.58) {
        const envC = Math.sin(Math.PI * progress(t, t0Out, 0.58)) ** 1.25;
        if (envC > dioramaCraneEnv) {
          dioramaCraneEnv = envC;
          dioramaCraneDir = shot.handoffCraneDir ?? shot.diorama?.craneDir ?? 1;
        }
        const d = 0.08 * Math.sin(Math.PI * progress(t, t0Out, 0.56));
        if (d > distort) distort = d;
      }

      // 3A & 3B-II. Metaphor `razorSnap` & `shutterBlackout`: 0.15 radial optical zoom compression impact
      if ((shot.transIn === 'razorSnapIn' || shot.transIn === 'opticalSnapIn') && t > shot.show && t < shot.show + 0.36) {
        const dur = s.isShutter ? Math.min(0.36, Math.max(0.09, shot.start - shot.show - 0.005)) : 0.36;
        if (t < shot.show + dur) {
          const d = (daylight ? 0.14 : 0.15) * Math.sin(Math.PI * progress(t, shot.show, dur));
          if (d > distort) distort = d;
        }
      } else if (shot.transIn === 'shutterBlackoutIn' && t > shot.show && t < shot.show + 0.34) {
        const dur = s.isShutter ? Math.min(0.34, Math.max(0.09, shot.start - shot.show - 0.005)) : 0.34;
        if (t < shot.show + dur) {
          const d = 0.15 * Math.sin(Math.PI * progress(t, shot.show, dur));
          if (d > distort) distort = d;
        }
      }

      // 4A & 4B. Lumiere `beamSweep` gentle bleach glow & `lightsOut` stage lamp re-ignition glow
      if ((shot.transOut === 'beamSweepOut' || shot.transOut === 'focusPullOut') && t > t0Out && t < t0Out + 0.58) {
        const envL = Math.sin(Math.PI * progress(t, t0Out, 0.58)) ** 1.6;
        const f = (daylight ? 0.055 : 0.14) * envL;
        if (f > flash) {
          flash = f;
          const isChorus = Boolean(shot.climax || (shot.energy ?? 0.5) >= 0.56);
          flashColor = isChorus ? [1.0, 0.92, 0.78] : [0.92, 0.96, 1.0];
        }
      } else if (shot.transIn === 'lightsOutIn') {
        const loT0 = shot.lightsOutAt ?? (shot.show - 0.36);
        if (t > loT0 + 0.34 && t < loT0 + 0.86) {
          const envRe = Math.sin(Math.PI * progress(t, loT0 + 0.34, 0.52)) ** 1.8;
          const f = (daylight ? 0.06 : 0.16) * envRe;
          if (f > flash) {
            flash = f;
            flashColor = [1.0, 0.91, 0.74];
          }
        }
      }
    }

    if (transparent) flash = 0;
    return {
      flash,
      flashColor,
      rgb,
      distort,
      hanabiBloomEnv,
      dioramaPushEnv,
      dioramaCraneEnv,
      dioramaCraneDir,
      lumiereSweepOffset,
      warmBreathEnv,
    };
  };

  // ---------------------------------------------------------------- title card

  const splitTitleLines = (name, maxChars) => {
    const chars = Array.from(name);
    if (chars.length <= maxChars) return [name];
    const mid = Math.floor(chars.length / 2);
    let best = -1;
    let bestDist = Infinity;
    for (let i = 2; i < chars.length - 2; i += 1) {
      if (/[\s·—\-:：/／,，、]/u.test(chars[i])) {
        const dist = Math.abs(i - mid);
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
        }
      }
    }
    if (best >= 0) {
      const a = chars.slice(0, best).join('').trim();
      const b = chars.slice(best + 1).join('').trim();
      if (a && b) return [a, b];
    }
    return [chars.slice(0, mid).join(''), chars.slice(mid).join('')];
  };

  const formatCreditText = (raw) => {
    const m = /^\s*([^:：]+?)\s*[:：]\s*(.+?)\s*$/u.exec(String(raw ?? ''));
    if (!m) return String(raw ?? '').trim();
    const roleMap = { 作词: '词', 作曲: '曲', 制作人: '制作', Lyrics: 'Lyrics', Lyricist: 'Lyrics', Composer: 'Music', Arrangement: 'Arr.', Arranger: 'Arr.' };
    const role = roleMap[m[1].trim()] ?? m[1].trim();
    const person = m[2].trim().replace(/\s*[/／]\s*/g, ' · ');
    return `${role}  ${person}`;
  };

  const buildTitle = () => {
    const title = plan.title;
    const { fs, dpr } = env.metrics();
    const safe = safeOf();
    const colors = env.colors();
    const root = new PIXI.Container();
    const front = new PIXI.Container();
    root.addChild(front);
    env.layers.text.addChild(root);
    const disposables = [];
    const entries = [];
    const add = (text, size, fontCss, y, delay, alpha, spacing, tint = colors.ink) => {
      if (!text) return 0;
      const texture = createLabelTexture(text, { font: fontCss, size, dpr, letterSpacing: size * spacing });
      disposables.push(texture);
      env.upload(texture.source);
      const sprite = centered(front, texture);
      sprite.tint = tint;
      entries.push({ sprite, y, delay, alpha, size });
      return texture.width;
    };

    const name = String(song?.title ?? '').trim();
    const nameChars = Array.from(name);
    const isWideTitle = wideShare(name) >= 0.4;
    const len = nameChars.length;
    const nameSize = isWideTitle
      ? (len <= 6 ? clamp(fs * 1.18, 42, 76) : len <= 12 ? clamp(fs * 0.96, 36, 62) : clamp(fs * 0.78, 30, 50))
      : (len <= 14 ? clamp(fs * 1.14, 40, 74) : len <= 26 ? clamp(fs * 0.92, 34, 58) : clamp(fs * 0.76, 28, 48));
    const titleTrack = isWideTitle ? (len <= 6 ? 0.2 : len <= 12 ? 0.13 : 0.08) : 0.03;
    const titleWeight = isWideTitle ? 500 : 400;
    const titleFont = `${titleWeight} ${nameSize.toFixed(2)}px ${fonts().display}`;
    const titleRows = splitTitleLines(name, isWideTitle ? 13 : 26);

    const baseTitleY = safe.cy - safe.h * 0.07;
    let titleMaxW = 0;
    titleRows.forEach((rowText, idx) => {
      const ry = baseTitleY + (idx - (titleRows.length - 1) * 0.5) * nameSize * 1.28;
      const w = add(rowText, nameSize, titleFont, ry, idx * 0.08, 0.96, titleTrack);
      titleMaxW = Math.max(titleMaxW, w);
    });
    const titleBottom = baseTitleY + ((titleRows.length - 1) * 0.5) * nameSize * 1.28 + nameSize * 0.45;
    const ruleY = titleBottom + nameSize * 0.46;
    const ruleSpan = clamp(titleMaxW * 0.26, 32, 84);
    const ruleTint = mixNumber(colors.ink, colors.accentNumber, 0.45);

    const artistRaw = String(song?.artist ?? '').trim().replace(/\s*[/／]\s*/g, ' · ');
    const artistSize = clamp(fs * 0.35, 16, 25);
    const artistTrack = wideShare(artistRaw) >= 0.4 ? 0.18 : 0.12;
    add(artistRaw, artistSize, fontAt(400)(artistSize), ruleY + nameSize * 0.48, 0.35, colors.daylight ? 0.68 : 0.74, artistTrack);

    const creditItems = title.credits.slice(0, 4).map((index) => formatCreditText(analysis.items[index]?.text ?? '')).filter(Boolean);
    const creditRows = creditItems.length <= 2
      ? (creditItems.length ? [creditItems.join('   ·   ')] : [])
      : [creditItems.slice(0, 2).join('   ·   '), creditItems.slice(2).join('   ·   ')];
    const creditSize = clamp(fs * 0.26, 13, 17);
    const maxCreditBottom = safe.bottom - 18;
    const creditStartY = Math.min(safe.cy + safe.h * 0.25, maxCreditBottom - Math.max(0, creditRows.length - 1) * creditSize * 1.65);
    const creditTint = colors.coolInk ?? colors.ink;
    creditRows.forEach((rowText, i) => {
      add(rowText, creditSize, fontAt(400)(creditSize), creditStartY + i * creditSize * 1.65, 0.72 + i * 0.14, colors.daylight ? 0.54 : 0.58, 0.08, creditTint);
    });

    const rule = whiteSprite(front);
    const ruleBaseAlpha = colors.daylight ? 0.22 : 0.28;
    const update = (t) => {
      const outro = 1 - smoothstep(title.end - 0.9, title.end, t);
      for (const entry of entries) {
        const p = progress(t, title.show + entry.delay, 1.45);
        const a = smoothstep(title.show + entry.delay, title.show + entry.delay + 0.95, t) * outro;
        entry.sprite.visible = a > 0.003;
        if (!entry.sprite.visible) continue;
        entry.sprite.position.set(safe.cx, entry.y + (1 - easeOutCubic(p)) * 14);
        // Uniform subtle focus settle — never horizontally squashing glyph strokes!
        const s = 1.026 - 0.026 * easeOutExpo(p);
        entry.sprite.scale.set(s, s);
        entry.sprite.alpha = entry.alpha * a;
      }
      const draw = easeOutExpo(progress(t, title.show + 0.22, 1.25));
      poseBar(rule, safe.cx, ruleY, ruleSpan * draw, 1, ruleBaseAlpha * outro * smoothstep(title.show + 0.1, title.show + 0.6, t), ruleTint);
    };
    return { key: 'title', root, disposables, update, exitEnd: title.end + 0.1 };
  };

  const jobs = new Map();
  const failed = new Set();
  const SLICE_MS = 3;
  /* Drops a half-built shot (a seek, a resize): whatever it already made is released. */
  const abandon = (key, job) => {
    job.steps.return?.();
    (job.filterWrap ?? job.root)?.destroy({ children: true });
    for (const item of job.disposables) item.destroy?.(true);
    jobs.delete(key);
  };

  const destroy = (s) => {
    releaseBlurSlot(s);
    (s.filterWrap ?? s.root).destroy({ children: true });
    for (const item of s.disposables) item.destroy?.(true);
  };

  // ---------------------------------------------------------------- public

  return {
    setPlan(nextPlan, nextAnalysis, nextSong, now = -Infinity) {
      // Shots already on screen or imminent within 1.2s keep their recipe (zero mid-playback flash); unshown future ones rebuild.
      for (const [key, s] of live) {
        if (key === 'title') continue;
        if (now + 1.2 < (s.shot?.show ?? s.show)) {
          destroy(s);
          live.delete(key);
        }
      }
      for (const [key, job] of jobs) abandon(key, job);
      failed.clear();
      plan = nextPlan;
      analysis = nextAnalysis;
      song = nextSong;
    },

    rebuild() {
      syncScreenFilterArea();
      for (const s of live.values()) destroy(s);
      live.clear();
      resetBlurPool();
      for (const [key, job] of jobs) abandon(key, job);
      clearAtlases();
      band?.root.destroy({ children: true });
      band = null;
      // Keep resident pre-baked transition textures cached in GPU VRAM across resizes & look rebuilds (zero regeneration spike!).
      floodWave?.root.destroy({ children: true });
      floodWave = null;
      razorRig?.root.destroy({ children: true });
      razorRig = null;
      blackoutRig?.root.destroy({ children: true });
      blackoutRig = null;
      lumiereSweepRig?.root.destroy({ children: true });
      lumiereSweepRig = null;
      rainWashRig?.root.destroy({ children: true });
      rainWashRig = null;
      env.particles?.setRainWashBoost?.(0);
    },

    beginWarmUp() {
      syncScreenFilterArea();
      ensureTransitionTextures();
      const { W, H } = env.metrics();
      // Pre-warm both BlurFilter slots against exact `screenFilterArea` (0, 0, W, H) so PixiJS RenderTexturePool
      // allocates & caches the exact 0.5W x 0.5H FBO bucket once at startup (0.00ms realloc during 3.0x transitions!).
      warmDummies = blurPool.map((filter, idx) => {
        const wrap = new PIXI.Container();
        wrap.filterArea = screenFilterArea;
        const sp = new PIXI.Sprite(PIXI.Texture.WHITE);
        sp.width = Math.max(64, Math.round(W * 0.5));
        sp.height = Math.max(64, Math.round(H * 0.4));
        sp.position.set(idx * 8, 0);
        sp.alpha = 0.004;
        wrap.addChild(sp);
        filter.strength = 4;
        wrap.filters = [filter];
        env.layers.overlay.addChild(wrap);
        return wrap;
      });
    },

    endWarmUp() {
      if (warmDummies) {
        for (const wrap of warmDummies) {
          wrap.filters = null;
          wrap.destroy({ children: true });
        }
        warmDummies = null;
      }
      resetBlurPool();
    },

    onSeek() {
      for (const s of live.values()) if (s.shot) registerBursts(s);
    },

    /** Poses every shot on stage at time t; returns the screen effects they ask for. */
    update(t, frame) {
      if (!plan) return { flash: 0, rgb: 0, distort: 0 };
      syncScreenFilterArea();
      wanted.clear();
      if (plan.title && t >= plan.title.show - BUILD_AHEAD && t <= plan.title.end + 0.2) wanted.set('title', null);
      for (const shot of plan.shots) {
        if (shot.show - BUILD_AHEAD > t) break;
        if (t <= endOf(shot)) wanted.set(shot.id, shot);
      }
      for (const [key, s] of live) {
        if (!wanted.has(key)) {
          destroy(s);
          live.delete(key);
        }
      }
      for (const [key, job] of jobs) {
        if (!wanted.has(key)) abandon(key, job);
      }
      let started = false;
      for (const [key, shot] of wanted) {
        if (live.has(key) || failed.has(key)) continue;
        if (key === 'title') {
          live.set(key, buildTitle());
          continue;
        }
        const due = t >= shot.show - 0.3;
        if (!due && started) continue;
        started = true;
        let job = jobs.get(key);
        if (!job) {
          job = { root: null, disposables: [], spent: 0 };
          job.steps = buildShotSteps(shot, shot.indexInParagraph ?? 0, job);
          jobs.set(key, job);
        }
        const sliceStart = performance.now();
        const until = due ? Infinity : sliceStart + SLICE_MS;
        let step;
        try {
          do {
            const stepAt = globalThis.__HUAJIAN_DEBUG__ ? performance.now() : 0;
            step = job.steps.next();
            if (stepAt && performance.now() - stepAt > 4) (globalThis.__huajianHeavySteps ??= []).push([key, +(performance.now() - stepAt).toFixed(1), job.label ?? ""]);
          } while (!step.done && performance.now() < until);
        } catch (error) {
          // A shot that cannot be built is skipped (its line simply does not appear) rather than
          // leaving a broken job that would fail again every frame.
          abandon(key, job);
          failed.add(key);
          env.onError?.(error);
          continue;
        }
        job.spent += performance.now() - sliceStart;
        if (step.done) {
          jobs.delete(key);
          live.set(key, step.value);
          if (globalThis.__HUAJIAN_DEBUG__) (globalThis.__huajianBuilds ??= []).push([key, +job.spent.toFixed(1), +t.toFixed(2)]);
        }
      }
      for (const s of live.values()) {
        if (s.shot) poseShot(s, t, frame);
        else s.update(t);
      }
      poseBand(t);
      poseFlood(t);
      poseRazorBlade(t);
      poseShutterBlackout(t);
      const lumiereSweepOffset = poseLumiereSweep(t);
      poseRainWash(t);
      return effectsAt(t, lumiereSweepOffset);
    },

    /** What is built and being built, for the diagnostic record. */
    debugState() {
      return { live: [...live.keys()], building: [...jobs.keys()], atlases: atlases.size };
    },

    /** The shot whose words are on screen now (for the director overlay). */
    current(t) {
      let found = null;
      for (const s of live.values()) if (s.shot && t >= s.shot.show && t < s.exitStart) found = s.shot;
      return found;
    },

    /** Live screen-space focal coordinates of the currently sung word/phrase (drives Nebbia dual spots & Lumiere beam). */
    activeTarget(t) {
      let best = null;
      for (const s of live.values()) {
        if (!s.shot || !s.root.visible || t < s.shot.show || t > s.exitStart + 0.8) continue;
        best = s;
      }
      if (!best) return null;
      const { W, H } = env.metrics();
      // Interpolate smoothly along active sung glyphs (`nebbiaSpot.ts` continuous read-head).
      let curIdx = -1;
      for (let i = 0; i < best.glyphs.length; i += 1) {
        const gl = best.glyphs[i];
        if (gl.timing.start <= t && (curIdx < 0 || gl.timing.start >= best.glyphs[curIdx].timing.start)) {
          curIdx = i;
        }
      }
      let lx = best.heroPiece?.x ?? 0;
      let ly = best.heroPiece?.y ?? 0;
      let lr = best.heroPiece?.size ?? 48;
      const active = t >= best.shot.start - 0.15 && t <= best.shot.sungEnd + 0.75;
      if (curIdx >= 0) {
        const cur = best.glyphs[curIdx];
        const next = curIdx + 1 < best.glyphs.length ? best.glyphs[curIdx + 1] : null;
        const u = next
          ? smoothstep(cur.timing.start, Math.max(cur.timing.start + 0.06, next.timing.start), t)
          : 0;
        lx = next ? lerp(cur.g.x, next.g.x, u) : cur.g.x;
        ly = next ? lerp(cur.g.y, next.g.y, u) : cur.g.y;
        lr = next ? lerp(cur.g.size, next.g.size, u) : cur.g.size;
      }
      const rot = best.root.rotation;
      const sc = best.root.scale.x;
      const cr = Math.cos(rot);
      const sr = Math.sin(rot);
      return {
        shot: best.shot,
        active,
        x: clamp(best.root.position.x + (lx * cr - ly * sr) * sc, W * 0.08, W * 0.92),
        y: clamp(best.root.position.y + (lx * sr + ly * cr) * sc, H * 0.1, H * 0.9),
        r: lr * sc,
      };
    },

    /** Per-shot live transition & filter telemetry for 60fps continuity verification and contact-sheet HUDs. */
    telemetryAt(t) {
      const { W, H } = env.metrics();
      const out = [];
      for (const s of live.values()) {
        if (!s.shot) continue;
        const pose = s.lastPose ?? computeShotCameraPose({
          shot: s.shot,
          exitEnd: s.exitEnd,
          lineInfo: s.lineInfo,
          safe: s.shot.camera === 'fly' ? safeOf() : null,
          t,
          W,
          H,
        });
        const visAlpha = s.root.visible ? +(pose.visualAlpha ?? pose.alpha).toFixed(3) : 0;
        out.push({
          id: s.shot.id,
          paragraph: s.shot.paragraph,
          fusionScene: s.shot.fusionScene,
          layout: s.shot.layout,
          camera: s.shot.camera,
          transIn: s.shot.transIn,
          transOut: s.shot.transOut,
          show: s.shot.show,
          start: s.shot.start,
          outAt: s.shot.outAt ?? s.shot.exitStart,
          visible: Boolean(s.root.visible && visAlpha > 0.002),
          x: +s.root.position.x.toFixed(1),
          y: +s.root.position.y.toFixed(1),
          dx: +(s.root.position.x - W / 2).toFixed(1),
          dy: +(s.root.position.y - H / 2).toFixed(1),
          scale: +s.root.scale.x.toFixed(3),
          rotRad: +s.root.rotation.toFixed(4),
          rotDeg: +(s.root.rotation * (180 / Math.PI)).toFixed(2),
          blurPx: +(s.blurPx ?? 0).toFixed(2),
          rootAlpha: +s.root.alpha.toFixed(3),
          alpha: visAlpha,
          hasFilter: Boolean((s.filterWrap ?? s.root).filters && (s.filterWrap ?? s.root).filters.length > 0),
          rootFilterNull: !s.root.filters || s.root.filters.length === 0,
          filterAreaMatch: Boolean(s.filterWrap?.filterArea && s.filterWrap.filterArea.width === W && s.filterWrap.filterArea.height === H),
          portalUnfiltered: s.shot.fusionScene === 'diorama'
            ? Boolean(s.portalRoot && s.portalRoot.parent === env.layers.text && (!s.portalRoot.filters || s.portalRoot.filters.length === 0))
            : null,
          portalVisible: s.portalRoot ? Boolean(s.portalRoot.visible) : null,
        });
      }
      return out;
    },

    destroy() {
      this.endWarmUp();
      this.rebuild();
      for (const f of blurPool) f.destroy();
      floodTexture?.destroy(true);
      floodTexture = null;
      floodCrestTexture?.destroy(true);
      floodCrestTexture = null;
      razorTexture?.destroy(true);
      razorTexture = null;
      rainWashTexture?.destroy(true);
      rainWashTexture = null;
    },
  };
};
return { createShots };
})();

// ---- src/post.mjs
const __post = (() => {
// One full-screen pass over the camera layer: radial chromatic aberration, a
// flash and a touch of barrel distortion. It is switched off whenever all three
// are at rest, so calm passages pay nothing for it.


const vertex = `#version 300 es
in vec2 aPosition;
out vec2 vTextureCoord;
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;
void main(void) {
    vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
    position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
    position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
    gl_Position = vec4(position, 0.0, 1.0);
    vTextureCoord = aPosition * (uOutputFrame.zw * uInputSize.zw);
}
`;

const fragment = `#version 300 es
precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uInputClamp;
uniform float uRgb;
uniform float uFlash;
uniform vec3 uFlashColor;
uniform float uDistort;

vec4 sampleAt(vec2 uv) {
    return texture(uTexture, clamp(uv, uInputClamp.xy, uInputClamp.zw));
}

void main(void) {
    // Screen-space uv (0..1 over the filtered area) and back to texture space.
    vec2 toTexture = uOutputFrame.zw * uInputSize.zw;
    vec2 screen = vTextureCoord / toTexture;
    vec2 d = screen - 0.5;
    float r2 = dot(d, d);
    vec2 warped = 0.5 + d * (1.0 - uDistort * r2);
    vec2 base = warped * toTexture;
    vec2 offset = d * uRgb * toTexture;
    vec4 c = sampleAt(base);
    vec4 red = sampleAt(base + offset);
    vec4 blue = sampleAt(base - offset);
    vec4 color = vec4(red.r, c.g, blue.b, max(c.a, max(red.a, blue.a)));
    // Premultiplied: a flash adds light and opacity together.
    color.rgb += uFlashColor * uFlash;
    color.a = max(color.a, uFlash);
    finalColor = color;
}
`;

const createPost = () => {
  const uniforms = new PIXI.UniformGroup({
    uRgb: { value: 0, type: 'f32' },
    uFlash: { value: 0, type: 'f32' },
    uFlashColor: { value: new Float32Array([1, 1, 1]), type: 'vec3<f32>' },
    uDistort: { value: 0, type: 'f32' },
  });
  const filter = new PIXI.Filter({
    glProgram: PIXI.GlProgram.from({ vertex, fragment, name: 'huajian-post' }),
    resources: { postUniforms: uniforms },
    // PixiJS filters render at resolution 1 by default: on a high-DPI screen every transition and
    // beat would blur the whole text layer for a moment. Render at the screen's own resolution.
    resolution: 'inherit',
    antialias: 'inherit',
  });
  filter.enabled = false;
  const values = uniforms.uniforms;
  return {
    filter,
    uniforms: values,
    /** `rgb` is a fraction of the screen, `flash` 0..1, `distort` about -0.15..0.4; `transparent` hard-locks `uFlash = 0`. */
    set({ rgb = 0, flash = 0, distort = 0, flashColor, transparent = false }) {
      const safeFlash = transparent ? 0 : clampFlash(flash);
      values.uRgb = rgb;
      values.uFlash = safeFlash;
      values.uDistort = distort;
      if (flashColor) values.uFlashColor.set(flashColor);
      filter.enabled = rgb > 0.0004 || safeFlash > 0.004 || Math.abs(distort) > 0.004;
    },
    destroy() {
      filter.destroy();
    },
  };
};

const clampFlash = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
return { createPost };
})();

// ---- src/audio.mjs
const __audio = (() => {
// The live ear: loudness normalized to the song (Folia's getPower has a narrow
// range, so absolute values say little) and onsets from low-end spectral flux.
// The plan already knows the song's shape; this only adds the moment-to-moment
// swell and the hits that a planned schedule cannot know.

const { clamp } = __motion;

const LOW_BIN_START = 1;   // ~21 Hz per bin at the host's FFT size
const LOW_BIN_END = 12;    // up to ~260 Hz: kick and bass
const TRACK_SEC = 1.2;     // how fast the onset threshold follows the music
const MIN_GAP_SEC = 0.22;  // fastest onset cadence
const FLOOR = 0.012;       // flux below this is never an onset

const createEar = () => {
  let previousBins = null;
  let previousLow = 0;
  let mean = 0;
  let variance = 0;
  let lastOnset = -Infinity;
  let peak = 0.3;
  let valley = 0.2;
  let level = 0.5;
  const reading = { level: 0.5, onset: 0, bass: 0, treble: 0, active: false };

  const lowFlux = (audio) => {
    const spectrum = audio.getSpectrum?.();
    if (spectrum && spectrum.length > LOW_BIN_END) {
      const count = LOW_BIN_END - LOW_BIN_START + 1;
      if (!previousBins) previousBins = new Float32Array(count);
      let flux = 0;
      for (let i = 0; i < count; i += 1) {
        const value = spectrum[LOW_BIN_START + i] / 255;
        flux += Math.max(0, value - previousBins[i]);
        previousBins[i] = value;
      }
      return flux / count;
    }
    const bands = audio.getBands();
    const low = 0.7 * bands.bass + 0.3 * bands.lowMid;
    const flux = Math.max(0, low - previousLow);
    previousLow = low;
    return flux;
  };

  return {
    reset() {
      previousBins = null;
      previousLow = 0;
      mean = 0;
      variance = 0;
      lastOnset = -Infinity;
    },

    /** Reads the analyser at song time `time`, `dt` seconds after the previous reading. */
    step(audio, time, dt) {
      reading.onset = 0;
      if (!audio || dt <= 0) return reading;
      const bands = audio.getBands();
      const raw = 0.55 * audio.getPower() + 0.25 * bands.vocal + 0.2 * bands.bass;
      // Song-relative loudness: where `raw` sits between a slow peak and a slow valley.
      peak = Math.max(raw, peak - dt * 0.02, valley + 0.05);
      valley = Math.min(raw, valley + dt * 0.015);
      const target = clamp((raw - valley) / Math.max(0.05, peak - valley));
      level += (target - level) * (1 - Math.exp(-dt / (target > level ? 0.08 : 0.6)));
      reading.level = level;
      reading.bass = bands.bass;
      reading.treble = bands.treble;
      reading.active = raw > 0.01;

      const flux = lowFlux(audio);
      const alpha = 1 - Math.exp(-dt / TRACK_SEC);
      const deviation = Math.sqrt(Math.max(variance, 0));
      const threshold = Math.max(FLOOR, mean + 1.8 * deviation);
      if (flux > threshold && time - lastOnset >= MIN_GAP_SEC) {
        reading.onset = clamp((flux - threshold) / Math.max(1e-3, 3 * deviation + 0.01));
        lastOnset = time;
      }
      mean += alpha * (flux - mean);
      variance += alpha * ((flux - mean) ** 2 - variance);
      return reading;
    },

    /** A neutral reading for previews and hosts without audio. */
    idle() {
      reading.onset = 0;
      reading.level = 0.5;
      reading.active = false;
      return reading;
    },
  };
};
return { createEar };
})();

// ---- src/rhythm.mjs
const __rhythm = (() => {
// Listens to the whole song while it plays and works out its tempo (BPM, with
// the beat grid's phase) and its key (tonic and major/minor). Everything comes
// from the host's public analyser (ctx.audio), so it works for local and online
// songs alike, with no download.
//
// Tempo: the spectral flux of each frame is laid on a 50 Hz grid indexed by
// song time (so seeking and replays add to the same record), then the grid is
// autocorrelated. The estimator follows bpm-style-director's (MIT, LingShiQwQ):
// detrend, compress, autocorrelate, and prefer a faster harmonic only when it
// is nearly as periodic.
// Key: the analyser's bins from ~500 Hz to ~4 kHz are folded into 12 pitch
// classes over the whole song and correlated with the Krumhansl–Kessler key
// profiles. Both are estimates; each comes with a confidence.

const GRID_HZ = 50;
const MAX_CELLS = GRID_HZ * 900;
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const correlate = (a, b) => {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i += 1) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return num / Math.max(1e-12, Math.sqrt(da * db));
};

/** The key a 12-bin chroma vector correlates best with. */
const keyOf = (chroma) => {
  const scores = [];
  for (let tonic = 0; tonic < 12; tonic += 1) {
    const rotated = Array.from({ length: 12 }, (_, pc) => chroma[(pc + tonic) % 12]);
    scores.push({ tonic, mode: 'major', r: correlate(rotated, MAJOR) });
    scores.push({ tonic, mode: 'minor', r: correlate(rotated, MINOR) });
  }
  scores.sort((a, b) => b.r - a.r);
  const [best, second] = scores;
  // The relative key (C major / A minor) shares its notes: a close call between those two
  // still knows the key's notes, it is only the mode that is unsure.
  const relative = (best.mode === 'major' ? (best.tonic + 9) % 12 : (best.tonic + 3) % 12) === second.tonic && best.mode !== second.mode;
  // A flat chroma (noise, drums, no clear notes) still correlates with some key: confidence also
  // needs the pitch classes to stand apart (their coefficient of variation).
  const mean = chroma.reduce((s, v) => s + v, 0) / 12;
  const spread = Math.sqrt(chroma.reduce((s, v) => s + (v - mean) ** 2, 0) / 12) / Math.max(1e-9, mean);
  const tonal = Math.max(0, Math.min(1, (spread - 0.08) / 0.2));
  return {
    key: NAMES[best.tonic],
    mode: best.mode,
    keyConfidence: Math.max(0, Math.min(1, best.r * 1.2)) * tonal,
    modeConfidence: Math.max(0, Math.min(1, (relative ? best.r - second.r : best.r - scores.find((s) => s.mode !== best.mode).r) * 6)) * tonal,
  };
};

/**
 * Tempo from a novelty curve sampled at `rate` Hz (`mask` marks the cells that were heard).
 * Returns `{ bpm, confidence, phase, downbeat }` (phase and downbeat in seconds) or null.
 */
const tempoOf = (novelty, mask, rate) => {
  let first = -1;
  let last = -1;
  let heard = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i]) {
      if (first < 0) first = i;
      last = i;
      heard += 1;
    }
  }
  if (heard < rate * 12) return null;
  // Slice to the active span so early estimates do not scan 4 minutes of trailing zeros.
  const offset = first;
  const n = last - first + 1;
  // Detrend against a ±0.35 s mean and compress big transients.
  const env = new Float64Array(n);
  const radius = Math.ceil(rate * 0.35);
  let window = 0;
  let count = 0;
  for (let i = 0; i < Math.min(n, radius); i += 1) {
    window += novelty[offset + i];
    count += 1;
  }
  for (let i = 0; i < n; i += 1) {
    const add = i + radius;
    const drop = i - radius - 1;
    if (add < n) {
      window += novelty[offset + add];
      count += 1;
    }
    if (drop >= 0) {
      window -= novelty[offset + drop];
      count -= 1;
    }
    env[i] = mask[offset + i] ? Math.sqrt(Math.max(0, novelty[offset + i] - (0.7 * window) / count)) : 0;
  }
  let mean = 0;
  let maxEnv = 0;
  for (let i = 0; i < n; i += 1) {
    if (mask[offset + i]) {
      mean += env[i];
      if (env[i] > maxEnv) maxEnv = env[i];
    }
  }
  mean /= heard;
  let p90 = mean;
  if (maxEnv > 1e-6) {
    const hist = new Uint32Array(64);
    for (let i = 0; i < n; i += 1) {
      if (mask[offset + i]) hist[Math.min(63, Math.floor((env[i] / maxEnv) * 63.999))] += 1;
    }
    const target = Math.ceil(heard * 0.9);
    let acc = 0;
    for (let b = 0; b < 64; b += 1) {
      acc += hist[b];
      if (acc >= target) {
        p90 = ((b + 0.5) / 64) * maxEnv;
        break;
      }
    }
  }
  const crest = mean > 1e-6 ? p90 / mean : 1;
  for (let i = 0; i < n; i += 1) env[i] = mask[offset + i] ? env[i] - mean : 0;
  // A light [1 2 1] blur: a period that is not a whole number of cells splits each pulse
  // between two cells, which otherwise makes twice the period correlate better.
  const raw = Float64Array.from(env);
  for (let i = 1; i < n - 1; i += 1) env[i] = mask[offset + i] ? 0.25 * raw[i - 1] + 0.5 * raw[i] + 0.25 * raw[i + 1] : 0;

  const minLag = Math.floor((60 * rate) / 220);
  const maxLag = Math.ceil((60 * rate) / 45);
  const corr = new Float64Array(maxLag + 2);
  for (let lag = Math.max(2, minLag - 1); lag <= maxLag + 1; lag += 1) {
    let cross = 0;
    let a = 0;
    let b = 0;
    for (let i = lag; i < n; i += 1) {
      if (!mask[offset + i] || !mask[offset + i - lag]) continue;
      cross += env[i] * env[i - lag];
      a += env[i] * env[i];
      b += env[i - lag] * env[i - lag];
    }
    corr[lag] = cross / Math.max(1e-10, Math.sqrt(a * b));
  }
  const peaks = [];
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    if (corr[lag] <= corr[lag - 1] || corr[lag] < corr[lag + 1] || corr[lag] < 0.1) continue;
    const a = corr[lag - 1];
    const b = corr[lag];
    const c = corr[lag + 1];
    const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / (a - 2 * b + c || 1)));
    const bpm = (60 * rate) / (lag + delta);
    if (bpm >= 45 && bpm <= 220) peaks.push({ bpm, lag: lag + delta, strength: b });
  }
  if (!peaks.length) return null;
  peaks.sort((x, y) => y.strength - x.strength);
  const strong = peaks.filter((p) => p.strength >= peaks[0].strength * 0.88 && p.bpm >= 65 && p.bpm <= 200);
  let best = strong.length ? strong.sort((x, y) => y.bpm - x.bpm)[0] : peaks[0];
  // Below 70 BPM, a well-supported double tempo is the beat people tap.
  if (best.bpm < 70) {
    const double = peaks.find((p) => Math.abs(p.bpm / 2 - best.bpm) / best.bpm < 0.04 && p.strength >= best.strength * 0.6);
    if (double) best = double;
  }
  const rival = peaks.find((p) => Math.abs(p.bpm - best.bpm) / best.bpm > 0.08
    && Math.abs(p.bpm * 2 - best.bpm) / best.bpm > 0.08 && Math.abs(p.bpm / 2 - best.bpm) / best.bpm > 0.08);
  const contrast = rival ? Math.max(0, best.strength - rival.strength) : best.strength;
  const confidence = Math.min(1, Math.max(0, best.strength * 0.8 + Math.min(0.2, contrast)));

  // Refine: the period within ±1.5 % whose beat comb lines up best with every accent heard
  // (the magnitude of the accents' Fourier component at that rate). Over a whole song this
  // pins the tempo far finer than one grid cell, and its angle gives the beat phase.
  const accents = [];
  for (let i = 0; i < n; i += 1) if (mask[offset + i] && env[i] > 0) accents.push(offset + i, env[i]);
  let period = best.lag;
  let phaseCells = 0;
  let bestPower = -1;
  for (let step = -50; step <= 50; step += 1) {
    const candidate = best.lag * (1 + step * 0.0003);
    let re = 0;
    let im = 0;
    for (let k = 0; k < accents.length; k += 2) {
      const angle = (2 * Math.PI * accents[k]) / candidate;
      re += accents[k + 1] * Math.cos(angle);
      im += accents[k + 1] * Math.sin(angle);
    }
    const power = re * re + im * im;
    if (power > bestPower) {
      bestPower = power;
      period = candidate;
      phaseCells = ((((Math.atan2(im, re) / (2 * Math.PI)) * candidate) % candidate) + candidate) % candidate;
    }
  }
  const bars = new Float64Array(4);
  // Downbeat: which beat of four carries the most weight.
  for (let i = 0; i < n; i += 1) {
    if (!mask[offset + i] || env[i] <= 0) continue;
    const cellIndex = offset + i;
    const beat = Math.round((cellIndex - phaseCells) / period);
    if (Math.abs(cellIndex - phaseCells - beat * period) < period * 0.15) bars[((beat % 4) + 4) % 4] += env[i];
  }
  const downbeatIndex = bars.indexOf(Math.max(...bars));
  const beatPunch = Math.round(Math.min(1, Math.max(0, confidence * Math.min(1, Math.max(0, (crest - 1.1) / 2.2)))) * 100) / 100;
  return {
    bpm: Math.round(((60 * rate) / period) * 100) / 100,
    confidence: Math.round(confidence * 100) / 100,
    phase: phaseCells / rate,
    downbeat: (phaseCells + downbeatIndex * period) / rate,
    beatPunch,
    alternatives: peaks.slice(0, 4).map((p) => [Math.round(p.bpm * 10) / 10, Math.round(p.strength * 100) / 100]),
  };
};

let deviceRate = null;
const sampleRate = () => {
  if (deviceRate) return deviceRate;
  try {
    const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (typeof Context !== 'function') {
      deviceRate = 44100;
      return deviceRate;
    }
    const context = new Context();
    const rate = Number(context.sampleRate);
    deviceRate = Number.isFinite(rate) && rate > 0 ? rate : 44100;
    try {
      Promise.resolve(context.close?.()).catch(() => {});
    } catch {
      // Closing an unstarted AudioContext can reject under strict autoplay policies.
    }
  } catch {
    deviceRate = 44100;
  }
  return deviceRate;
};

/**
 * One song's listener. `feed` on every played frame; `estimate` whenever a
 * reading is wanted; `snapshot` / `restore` keep what was learned across plays.
 */
const createRhythm = ({ rate = null } = {}) => {
  const LOUD_SECONDS = 900;
  let novelty = new Float32Array(GRID_HZ * 240);
  let mask = new Uint8Array(novelty.length);
  let heardCells = 0;
  let previous = null;
  const chroma = new Float64Array(12);
  let chromaFrames = 0;
  let powerSum = 0;
  let powerFrames = 0;
  let lowSum = 0;
  let midSum = 0;
  let highSum = 0;
  let bandFrames = 0;
  let lowBinEnd = 0;
  let midBinEnd = 0;
  let highBinEnd = 0;
  const loudGrid = new Float32Array(LOUD_SECONDS);
  const loudCount = new Uint16Array(LOUD_SECONDS);
  const savedSummary = { bassRatio: null, trebleRatio: null, beatPunch: null, loudnessSpread: null };
  let pitchBins = null;
  let fluxEnd = 0;
  let linear = new Float64Array(0);
  const frame = new Float64Array(12);

  const grow = (cells) => {
    if (cells <= novelty.length || cells > MAX_CELLS) return cells <= novelty.length;
    const size = Math.min(MAX_CELLS, Math.max(cells, novelty.length * 2));
    const next = new Float32Array(size);
    next.set(novelty);
    novelty = next;
    const nextMask = new Uint8Array(size);
    nextMask.set(mask);
    mask = nextMask;
    return true;
  };

  /* For every note from C5 to B7 (~520 Hz–4 kHz; coarser bins below blur semitones), the one bin
   * nearest its pitch. One bin per note keeps the twelve pitch classes equally sampled, so noise
   * does not lean toward whichever classes own more bins. */
  const mapBins = (length) => {
    const binHz = (rate ?? sampleRate()) / 2 / length;
    pitchBins = [];
    for (let midi = 72; midi <= 107; midi += 1) {
      const bin = Math.round((440 * 2 ** ((midi - 69) / 12)) / binHz);
      if (bin >= 5 && bin < length - 5) pitchBins.push([bin, midi % 12]);
    }
    fluxEnd = Math.min(length, Math.round(5000 / binHz));
    lowBinEnd = Math.max(2, Math.min(length, Math.round(250 / binHz)));
    midBinEnd = Math.max(lowBinEnd + 1, Math.min(length, Math.round(2000 / binHz)));
    highBinEnd = Math.max(midBinEnd + 1, Math.min(length, Math.round(8000 / binHz)));
    linear = new Float64Array(length);
  };

  const computeLoudnessProfile = () => {
    const active = [];
    let maxSec = -1;
    for (let s = 0; s < LOUD_SECONDS; s += 1) {
      if (loudCount[s] > 0) {
        active.push(loudGrid[s]);
        maxSec = s;
      }
    }
    let spread = savedSummary.loudnessSpread;
    if (active.length >= 6) {
      active.sort((a, b) => a - b);
      const p90 = active[Math.min(active.length - 1, Math.floor(active.length * 0.9))];
      const p25 = active[Math.floor(active.length * 0.25)];
      spread = Math.round(Math.max(0, p90 - p25) * 100) / 100;
    }
    const buckets = [];
    if (maxSec >= 0) {
      const count = Math.ceil((maxSec + 1) / 5);
      for (let b = 0; b < count; b += 1) {
        let sum = 0;
        let n = 0;
        for (let k = 0; k < 5; k += 1) {
          const sec = b * 5 + k;
          if (sec < LOUD_SECONDS && loudCount[sec] > 0) {
            sum += loudGrid[sec];
            n += 1;
          }
        }
        buckets.push(n > 0 ? Math.round((sum / n) * 100) / 100 : null);
      }
    }
    return { spread, buckets };
  };

  const bandRatios = () => {
    if (bandFrames > 0) {
      const total = lowSum + midSum + highSum;
      if (total > 1e-6) {
        return {
          bassRatio: Math.round((lowSum / total) * 100) / 100,
          trebleRatio: Math.round((highSum / total) * 100) / 100,
        };
      }
    }
    return {
      bassRatio: savedSummary.bassRatio,
      trebleRatio: savedSummary.trebleRatio,
    };
  };

  return {
    /** One frame at song time `time` (`dt` since the previous played frame; 0 or a jump breaks the line). */
    feed(time, spectrum, power, dt) {
      if (!spectrum || !(dt > 0) || dt > 0.25) {
        previous = null;
        return;
      }
      if (!pitchBins || linear.length !== spectrum.length) mapBins(spectrum.length);
      if (!previous) {
        previous = Float32Array.from(spectrum);
        return;
      }
      // Positive flux of the log magnitudes (the bytes are already in dB), low end weighted up.
      let flux = 0;
      const lowEnd = Math.round(fluxEnd * 0.05);
      for (let i = 1; i < fluxEnd; i += 1) {
        const rise = spectrum[i] - previous[i];
        if (rise > 0) flux += rise * (i < lowEnd ? 1.5 : 1);
        previous[i] = spectrum[i];
      }
      // Per cell, the mean flux of the frames that fell in it: frames and cells do not line up
      // (60 frames a second on a 50 Hz grid), and summing would add a false rhythm of its own.
      const cell = Math.floor(time * GRID_HZ);
      if (cell >= 0 && grow(cell + 1)) {
        if (mask[cell] === 0) heardCells += 1;
        mask[cell] = Math.min(255, mask[cell] + 1);
        novelty[cell] += (flux / 255 - novelty[cell]) / mask[cell];
      }
      // Lightweight 3-band spectral balance & 1 Hz time-indexed loudness grid (<5.4 KB fixed buffers).
      if (power > 0.008 && spectrum.length >= 4) {
        const lEnd = Math.min(spectrum.length, lowBinEnd);
        const mEnd = Math.min(spectrum.length, midBinEnd);
        const hEnd = Math.min(spectrum.length, highBinEnd);
        if (lEnd > 1 && hEnd > mEnd) {
          let lAcc = 0;
          let mAcc = 0;
          let hAcc = 0;
          for (let i = 1; i < lEnd; i += 1) lAcc += spectrum[i];
          for (let i = lEnd; i < mEnd; i += 1) mAcc += spectrum[i];
          for (let i = mEnd; i < hEnd; i += 1) hAcc += spectrum[i];
          lowSum += lAcc / Math.max(1, lEnd - 1);
          midSum += mAcc / Math.max(1, mEnd - lEnd);
          highSum += hAcc / Math.max(1, hEnd - mEnd);
          bandFrames += 1;
        }
      }
      const sec = Math.floor(time);
      if (sec >= 0 && sec < LOUD_SECONDS) {
        loudCount[sec] = Math.min(65535, loudCount[sec] + 1);
        loudGrid[sec] += (power - loudGrid[sec]) / loudCount[sec];
      }
      // Chroma from spectral peaks only: a note's bin counts by how far it stands above the bins
      // 2–4 away on either side (the next ones share its leakage).
      if (pitchBins.length > 0) {
        let total = 0;
        frame.fill(0);
        const first = pitchBins[0][0] - 4;
        const last = pitchBins[pitchBins.length - 1][0] + 4;
        for (let i = Math.max(0, first); i <= Math.min(spectrum.length - 1, last); i += 1) linear[i] = 10 ** (spectrum[i] * 0.02745); // 70 dB over 255 steps
        for (const [bin, pc] of pitchBins) {
          let around = 0;
          for (let k = 2; k <= 4; k += 1) around += linear[bin - k] + linear[bin + k];
          const peak = Math.max(linear[bin], linear[bin - 1] * 0.7, linear[bin + 1] * 0.7);
          const salience = Math.max(0, peak / (around / 6) - 1.3);
          frame[pc] += salience;
          total += salience;
        }
        if (total > 0.5 && power > 0.02) {
          for (let pc = 0; pc < 12; pc += 1) chroma[pc] += frame[pc] / total;
          chromaFrames += 1;
        }
      }
      powerSum += power;
      powerFrames += 1;
    },

    /** Seconds of song heard so far (grid cells with data). */
    get heard() {
      return heardCells / GRID_HZ;
    },

    estimate() {
      const tempo = tempoOf(novelty, mask, GRID_HZ);
      const key = chromaFrames > GRID_HZ * 10 ? keyOf(Array.from(chroma)) : null;
      const { bassRatio, trebleRatio } = bandRatios();
      const { spread, buckets } = computeLoudnessProfile();
      return {
        heard: Math.round(this.heard),
        bpm: tempo?.bpm ?? null,
        confidence: tempo?.confidence ?? 0,
        phase: tempo?.phase ?? null,
        downbeat: tempo?.downbeat ?? null,
        alternatives: tempo?.alternatives ?? [],
        beatPunch: tempo?.beatPunch ?? savedSummary.beatPunch ?? 0,
        key: key?.key ?? null,
        mode: key?.mode ?? null,
        keyConfidence: key?.keyConfidence ?? 0,
        modeConfidence: key?.modeConfidence ?? 0,
        loudness: powerFrames ? Math.round((powerSum / powerFrames) * 100) / 100 : null,
        bassRatio,
        trebleRatio,
        loudnessSpread: spread,
        sectionLoudness: buckets,
      };
    },

    /** What is worth keeping across plays: chroma totals + compact spectral/dynamic summary (<=80 B extra). */
    snapshot() {
      const tempo = heardCells >= GRID_HZ * 12 ? tempoOf(novelty, mask, GRID_HZ) : null;
      const { bassRatio, trebleRatio } = bandRatios();
      const { spread } = computeLoudnessProfile();
      const bp = tempo?.beatPunch ?? savedSummary.beatPunch;
      const snap = {
        chroma: Array.from(chroma, (v) => Math.round(v * 10) / 10),
        chromaFrames,
        powerSum: Math.round(powerSum * 10) / 10,
        powerFrames,
      };
      if (bassRatio !== null) snap.br = bassRatio;
      if (trebleRatio !== null) snap.tr = trebleRatio;
      if (bp !== null && bp !== undefined) snap.bp = bp;
      if (spread !== null) snap.ls = spread;
      return snap;
    },
    restore(saved) {
      if (!saved?.chroma || saved.chroma.length !== 12) return;
      saved.chroma.forEach((v, i) => {
        chroma[i] += v;
      });
      chromaFrames += saved.chromaFrames ?? 0;
      powerSum += saved.powerSum ?? 0;
      powerFrames += saved.powerFrames ?? 0;
      if (Number.isFinite(saved.br ?? saved.bassRatio)) savedSummary.bassRatio = Number(saved.br ?? saved.bassRatio);
      if (Number.isFinite(saved.tr ?? saved.trebleRatio)) savedSummary.trebleRatio = Number(saved.tr ?? saved.trebleRatio);
      if (Number.isFinite(saved.bp ?? saved.beatPunch)) savedSummary.beatPunch = Number(saved.bp ?? saved.beatPunch);
      if (Number.isFinite(saved.ls ?? saved.loudnessSpread)) savedSummary.loudnessSpread = Number(saved.ls ?? saved.loudnessSpread);
    },
  };
};

/** The key as people say it: "C 大调", "A 小调". */
const keyName = (features) => (features?.key ? `${features.key} ${features.mode === 'minor' ? '小调' : '大调'}` : '');
return { keyOf, tempoOf, createRhythm, keyName };
})();

// ---- src/stage.mjs
const __stage = (() => {
// The 花笺 stage: one PixiJS canvas, drawn on the host's frame loop only when
// the song clock moved (or something changed), with a frame-cost governor that
// thins particles before the picture ever stutters.
//
// Layers, back to front: a colour field (soft palette lights), the camera (particles behind, the
// shots, particles in front, all through one post pass), a vignette and grain.

const { buildPlan, fallbackSegment, paragraphAt } = __plan;
const { clearMeasureCache } = __layouts;
const { createParticles } = __particles;
const { createShots } = __shots;
const { createPost } = __post;
const { createEar } = __audio;
const { createRhythm, keyName } = __rhythm;
const { createBokehOrbTexture, createGrainTexture, createLightBladeTexture, createParticleAtlas, createRadialTexture } = __textures;
const { WHITE, desaturate, mix, parseColor, toNumber } = __color;
const { clamp, damp, easeOutQuart, easeSeptic, lerp, progress, smoothDamp, smootherstep, smoothstep } = __motion;
const { hash01, hashString } = __random;
const { STATUS_TEXT } = __director;
const { computeStageCamera, normalizeFastStyle, resolveFastEngine, shotEngineOf, stepDollyBreath } = __kinetic;
const { FUSION_SCENE_NAMES, createNebbiaSpotState, normalizeFusionStyle, pickFireworkSkyAnchor, resolveHanabiBloom, stepNebbiaSpot } = __fusion;
const { SCENE_PROFILES, formatCurationSoul, normalizeCurationDepth } = __curator;

// Song-time math in shaders and long-lived sprites wants full precision.
PIXI.GlProgram.defaultOptions.preferredFragmentPrecision = 'highp';

const SERIF = '"Cormorant Garamond", "Georgia", "Noto Serif SC", "Source Han Serif SC", "Source Han Serif CN", "思源宋体 CN", "思源宋体", "Songti SC", "STZhongsong", "STSong", "LXGW WenKai", "Kaiti SC", "SimSun", serif';
const SANS = '"Inter", "SF Pro Display", "Segoe UI Variable Display", "Helvetica Neue", "PingFang SC", "Noto Sans SC", "Source Han Sans SC", "Source Han Sans CN", "思源黑体 CN", "HarmonyOS Sans SC", "MiSans", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
const SEEK_JUMP_SEC = 0.6;

const numberSetting = (values, key, fallback) => (Number.isFinite(Number(values[key])) ? Number(values[key]) : fallback);

/*
 * Destroys one mount's PixiJS app WITHOUT releasing PixiJS's global resources. `app.destroy(true)`
 * would also empty the global batch pool that every mount shares, destroying batches the other
 * mounts are still drawing with (Folia keeps two mounts alive across a song change, plus the
 * mode picker's preview): their next rebuild then fails ("reading 'clear'", "reading 'geometry'"),
 * and every frame after it fails on the half-reset update queue ("reading 'renderPipeId'").
 */
const destroyApp = (app) => {
  app.destroy({ removeView: true, releaseGlobalResources: false }, { children: true, texture: true });
};

const mountStage = ({ folium, container, ctx, director }) => {
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;';
  container.appendChild(host);
  let disposed = false;
  let cleanup = () => {};

  const start = async () => {
    const live = !ctx.isPreview && !ctx.staticMode && folium.env?.context === 'main';
    const rq = live ? folium.visualizer?.getRenderQuality?.() : null;
    const dprScale = clamp(Number(rq?.scale) || 1, 0.5, 2);
    const app = new PIXI.Application();
    await app.init({
      width: Math.max(1, host.clientWidth),
      height: Math.max(1, host.clientHeight),
      backgroundAlpha: 0,
      antialias: rq?.antialias === 'on',
      preference: 'webgl',
      resolution: clamp(Math.min(window.devicePixelRatio || 1, 2) * dprScale, 0.75, 2.5),
      autoDensity: true,
      autoStart: false,
      sharedTicker: false,
      // Only the dev harness keeps the buffer, so screenshots of a still frame are not blank.
      preserveDrawingBuffer: Boolean(globalThis.__HUAJIAN_DEBUG__),
      ...(globalThis.__HUAJIAN_GC_TEST__ ? { gcMaxUnusedTime: 300, gcFrequency: 150 } : {}),
    });
    if (disposed) {
      destroyApp(app);
      return;
    }
    app.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
    host.appendChild(app.canvas);

    // ------------------------------------------------------------ state

    let W = Math.max(1, host.clientWidth);
    let H = Math.max(1, host.clientHeight);
    const settings = () => ctx.getSettings();
    const quality = () => String(settings().quality ?? 'auto');
    const handle = director.attach({ song: ctx.song, lines: ctx.lines, theme: ctx.getTheme(), duration: ctx.getDuration(), live });
    const seed = hashString(ctx.seed ?? `${ctx.song?.title ?? ''}|${ctx.song?.artist ?? ''}`);
    const segment = (line) => {
      try {
        if (typeof folium.lyrics?.segmentWords === 'function') return folium.lyrics.segmentWords(line);
      } catch {
        // The host's segmenter is optional; Intl.Segmenter is close enough.
      }
      return fallbackSegment(line);
    };

    /*
     * Folia's own keyword colours for a line: the theme's wordColors, matched by the host the way its
     * builtin modes match them. Null when the theme has none (the mod's keyword and accent apply).
     */
    const wordColors = (line) => {
      const list = ctx.getTheme().wordColors;
      if (!Array.isArray(list) || !list.length || typeof folium.lyrics?.buildWordColorRanges !== 'function') return null;
      try {
        return folium.lyrics.buildWordColorRanges(String(line?.fullText ?? ''), list)
          .map((range) => ({ start: range.startOffset, end: range.endOffset, color: toNumber(parseColor(range.color)) }));
      } catch {
        return null;
      }
    };

    let plan = null;
    const atlas = createParticleAtlas();
    const particles = createParticles(atlas);
    const ear = createEar();
    // Tempo and key of the whole song, learned while it plays (and remembered across plays).
    const rhythm = createRhythm();
    let grid = null; // { period, phase, downbeat } in song seconds, once the tempo is trusted
    const useGrid = (features) => {
      grid = features?.bpm && features.confidence >= 0.45 && Number.isFinite(features.phase)
        ? { period: 60 / features.bpm, phase: features.phase, downbeat: features.downbeat ?? features.phase }
        : grid;
    };
    if (live) {
      handle.loadAudio().then((record) => {
        if (disposed || !record) return;
        rhythm.restore(record.s);
        useGrid(record.f);
      });
    }
    let estimating = false;
    let lastEstimate = 0;
    /* Estimates in idle time (a whole song's record takes a few to ~20 ms), every 5 s while playing. */
    const estimateSoon = (songTime = null) => {
      if (estimating || performance.now() - lastEstimate < 5000) return;
      estimating = true;
      const run = () => {
        estimating = false;
        lastEstimate = performance.now();
        if (disposed) return;
        const features = rhythm.estimate();
        useGrid(features);
        handle.setAudio(features, rhythm.snapshot(), songTime ?? lastTime);
      };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1500 });
      else setTimeout(run, 0);
    };
    /* A beat of the grid between the last frame and this one: 1 on a downbeat, 0.65 on the others. */
    const gridBeat = (from, to) => {
      if (!grid || !(to > from) || to - from > 0.25) return 0;
      const k = Math.floor((to - grid.phase) / grid.period);
      if (k <= Math.floor((from - grid.phase) / grid.period)) return 0;
      const bar = Math.round((grid.phase + k * grid.period - grid.downbeat) / grid.period);
      return ((bar % 4) + 4) % 4 === 0 ? 1 : 0.65;
    };

    // ------------------------------------------------------------ layers

    const washTexture = createRadialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)');
    const vignetteTexture = createRadialTexture('rgba(0,0,0,0)', 'rgba(0,0,0,1)');
    const grainTexture = createGrainTexture();
    const lightBladeTexture = createLightBladeTexture();
    const bokehOrbTexture = createBokehOrbTexture();
    // The colour field: three soft lights in the song's palette, wandering slowly.
    const field = [0, 1, 2].map(() => {
      const light = new PIXI.Sprite(washTexture);
      light.anchor.set(0.5);
      return light;
    });
    // Five-Scene Fusion Stage Lighting Layer (strictly between background colour field and camera/textLayer):
    // 1. Lumiere v3: 5 crisp trapezoidal Tyndall light blades flanking golden negative space + airy dawn canopy glow;
    // 2. Nebbia v3: Wong Kar-wai wet rain-window cold cyan (#6eb8ff) x warm tungsten-amber (#ffb86b) out-of-focus bokeh orbs;
    // 3. Hanabi chorus festival screen-bloom wash & Diorama corridor horizon skylight.
    const stageLightLayer = new PIXI.Container();
    const lumiereCanopyGlow = new PIXI.Sprite(washTexture);
    lumiereCanopyGlow.anchor.set(0.5);
    lumiereCanopyGlow.visible = false;
    stageLightLayer.addChild(lumiereCanopyGlow);
    const lumiereCones = [0, 1, 2, 3, 4].map(() => {
      const sp = new PIXI.Sprite(lightBladeTexture);
      sp.anchor.set(0.5, 0);
      sp.visible = false;
      stageLightLayer.addChild(sp);
      return sp;
    });
    const nebbiaBokehs = [0, 1, 2, 3, 4, 5].map((idx) => {
      const sp = new PIXI.Sprite(idx === 0 || idx === 3 ? washTexture : bokehOrbTexture);
      sp.anchor.set(0.5);
      sp.visible = false;
      stageLightLayer.addChild(sp);
      return sp;
    });
    const nebbiaHalo = new PIXI.Sprite(washTexture);
    nebbiaHalo.anchor.set(0.5);
    nebbiaHalo.visible = false;
    stageLightLayer.addChild(nebbiaHalo);
    const hanabiBloomOuter = new PIXI.Sprite(washTexture);
    hanabiBloomOuter.anchor.set(0.5);
    hanabiBloomOuter.visible = false;
    stageLightLayer.addChild(hanabiBloomOuter);
    const hanabiBloomSprite = new PIXI.Sprite(washTexture);
    hanabiBloomSprite.anchor.set(0.5);
    hanabiBloomSprite.visible = false;
    stageLightLayer.addChild(hanabiBloomSprite);
    const dioramaSkylight = new PIXI.Sprite(washTexture);
    dioramaSkylight.anchor.set(0.5);
    dioramaSkylight.visible = false;
    stageLightLayer.addChild(dioramaSkylight);

    const camera = new PIXI.Container();
    const textLayer = new PIXI.Container();
    // The wipe band & ink flood pass over everything.
    const overlayLayer = new PIXI.Container();
    camera.addChild(particles.back, textLayer, particles.front, overlayLayer);
    const post = createPost();
    camera.filters = [post.filter];
    const vignette = new PIXI.Sprite(vignetteTexture);
    vignette.anchor.set(0.5);
    const grain = new PIXI.TilingSprite({ texture: grainTexture, width: W, height: H });
    app.stage.addChild(...field, stageLightLayer, camera, vignette, grain);

    // ------------------------------------------------------------ look: fonts, colors, metrics

    const fonts = (fusionScene = null) => {
      const face = String(settings().typeface ?? 'theme');
      const theme = ctx.getTheme();
      const targetScene = fusionScene ?? plan?.curation?.primaryScene ?? (plan?.calm ? 'nebbia' : 'lumiere');
      const sceneProfile = SCENE_PROFILES[targetScene] ?? SCENE_PROFILES.lumiere;
      const baseWeight = plan?.calm ? 400 : sceneProfile.verseWeight;
      if (face === 'serif') return { family: SERIF, weight: baseWeight, display: SERIF, locked: true };
      if (face === 'sans') return { family: SANS, weight: baseWeight, display: SERIF, locked: true };
      const hasCustomFamily = Boolean(theme?.fontFamily && String(theme.fontFamily).trim());
      if (hasCustomFamily && typeof folium.theme?.resolveFontStack === 'function') {
        const family = folium.theme.resolveFontStack(theme);
        const weight = typeof folium.theme?.resolveFontWeight === 'function'
          ? folium.theme.resolveFontWeight(theme, baseWeight)
          : baseWeight;
        return { family, weight, display: SERIF, locked: true };
      }
      const preferSerif = sceneProfile.fontStyle === 'serif';
      return {
        family: preferSerif ? SERIF : SANS,
        weight: baseWeight,
        display: preferSerif ? SERIF : SANS,
        locked: false,
      };
    };

    let colors = null;
    const computeColors = () => {
      const theme = ctx.getTheme();
      const daylight = Boolean(theme.isDaylight);
      const surface = ctx.getSurface?.() ?? { transparent: false };
      const transparent = Boolean(surface.transparent);
      const ink = parseColor(theme.primaryColor, daylight ? '#1b1b1f' : '#f4f1ea');
      const accent = parseColor(theme.accentColor, daylight ? '#8a5a2b' : '#e8c48a');
      const secondary = parseColor(theme.secondaryColor, daylight ? '#5c554e' : '#b8c3d4');
      const bg = parseColor(theme.backgroundColor, daylight ? '#f3eee6' : '#0b0e14');
      const palette = (plan?.palette ?? ['#ffffff']).map((css) => {
        const c = parseColor(css);
        // Daylight watercolors mix toward paper white (never dark ink, which painted muddy mold spots).
        return daylight ? mix(desaturate(c, 0.12), WHITE, 0.18) : mix(c, accent, 0.18);
      });
      const warm = daylight ? parseColor('#e6be7c') : mix(parseColor('#ffbd6e'), palette[0], 0.2);
      colors = {
        daylight,
        transparent: Boolean(surface.transparent),
        ink: toNumber(ink),
        inkColor: ink,
        accent,
        accentNumber: toNumber(accent),
        secondaryNumber: toNumber(secondary),
        coolInk: toNumber(mix(ink, secondary, 0.36)),
        paperInk: toNumber(mix(ink, bg, 0.42)),
        glow: toNumber(daylight ? mix(accent, WHITE, 0.15) : mix(accent, WHITE, 0.25)),
        palette,
        particle: (k) => toNumber(palette[k % palette.length]),
        warm: toNumber(warm),
        hot: toNumber(daylight ? parseColor('#fffaf0') : parseColor('#fff2da')),
      };
      particles.setColors({
        palette: palette.map(toNumber),
        warmTint: colors.warm,
        hotTint: colors.hot,
        rain: toNumber(daylight ? parseColor('#7e91a8') : mix(parseColor('#c4d3e6'), ink, 0.15)),
      });
      particles.setDaylight(daylight || transparent);
      field.forEach((light, i) => {
        light.visible = !transparent;
        light.tint = toNumber(daylight ? mix(palette[i % palette.length], WHITE, 0.45) : palette[i % palette.length]);
      });
      const softLightBlend = daylight || transparent ? 'normal' : 'add';
      // Lumiere v3 crystalline cyan-ivory (verse) & dawn champagne-gold (chorus) light-blade tints (sunlit paper ivory in daylight, zero grey mud!)
      colors.lumiereVerseTint = daylight
        ? toNumber(parseColor('#fffdf7'))
        : toNumber(parseColor('#cae7ff'));
      colors.lumiereChorusGold = daylight
        ? toNumber(parseColor('#fff4d8'))
        : toNumber(parseColor('#ffe3a8'));
      colors.lumiereChorusIvory = daylight
        ? toNumber(parseColor('#fffaf0'))
        : toNumber(parseColor('#edf6ff'));
      lumiereCanopyGlow.blendMode = softLightBlend;
      lumiereCanopyGlow.tint = daylight
        ? toNumber(parseColor('#fff7e6'))
        : toNumber(parseColor('#9ec5ff'));
      lumiereCones.forEach((sp) => {
        sp.blendMode = softLightBlend;
        sp.tint = colors.lumiereVerseTint;
      });
      // Nebbia v3 Wong Kar-wai wet rain-window optical bokeh: pure wet rain-cyan (#6eb8ff) x warm tungsten-amber (#ffb86b),
      // with deeper daylight contrast so streetlamp orbs remain distinctly visible on warm rice paper (`DAY-4`).
      const wetCyanTint = daylight
        ? toNumber(parseColor('#5695d8'))
        : toNumber(parseColor('#6eb8ff'));
      const wetCyanBright = daylight
        ? toNumber(parseColor('#6daee8'))
        : toNumber(parseColor('#96d1ff'));
      const tungstenAmberTint = daylight
        ? toNumber(parseColor('#d4822e'))
        : toNumber(parseColor('#ffb86b'));
      const tungstenGoldBright = daylight
        ? toNumber(parseColor('#e29944'))
        : toNumber(parseColor('#ffd28e'));
      nebbiaBokehs.forEach((sp, idx) => {
        sp.blendMode = softLightBlend;
        sp.tint = idx === 0 ? wetCyanTint
          : idx === 1 ? wetCyanBright
            : idx === 2 ? wetCyanTint
              : idx === 3 ? tungstenAmberTint
                : idx === 4 ? tungstenGoldBright
                  : tungstenAmberTint;
      });
      nebbiaHalo.blendMode = softLightBlend;
      nebbiaHalo.tint = daylight
        ? toNumber(parseColor('#fff4e2'))
        : toNumber(mix(parseColor('#8bc8ff'), parseColor('#ffc987'), 0.54));
      // Concentric dual-layer sunset bloom for Hanabi: warm coral outer wash + amber-gold inner core.
      hanabiBloomOuter.blendMode = softLightBlend;
      hanabiBloomOuter.tint = toNumber(daylight ? mix(parseColor('#ff8f73'), WHITE, 0.34) : mix(parseColor('#ff886a'), palette[0], 0.38));
      hanabiBloomSprite.blendMode = softLightBlend;
      hanabiBloomSprite.tint = toNumber(daylight ? mix(warm, WHITE, 0.28) : mix(parseColor('#ffd478'), warm, 0.48));
      dioramaSkylight.blendMode = softLightBlend;
      dioramaSkylight.tint = toNumber(daylight ? mix(accent, WHITE, 0.36) : mix(palette[0], mix(accent, WHITE, 0.55), 0.56));
      vignette.visible = !transparent;
      // Warm parchment aging in daylight instead of cement-grey ink mix (zero muddy grey/black corners on paper!).
      vignette.tint = daylight ? toNumber(mix(parseColor('#dfd3c0'), accent, 0.16)) : 0x000000;
      if (overlay) {
        overlay.style.color = daylight ? 'rgba(30,26,22,.76)' : 'rgba(244,247,252,.78)';
        overlay.style.background = daylight ? 'rgba(252,248,240,.78)' : 'rgba(9,13,22,.56)';
        overlay.style.borderColor = daylight ? 'rgba(30,26,22,.11)' : 'rgba(255,255,255,.11)';
        overlay.style.textShadow = daylight ? 'none' : '0 1px 2px rgba(0,0,0,.65)';
      }
    };

    const computeSafeRect = () => {
      const disp = ctx.getDisplay?.() ?? {};
      const harmonyOn = Boolean(disp.showHarmonySubtitle) && Boolean(handle.analysis?.hasHarmony);
      const subMode = disp.subtitleContentMode ?? 'both';
      const subOn = Boolean(disp.showSubtitleTranslation) && !disp.hideTranslationSubtitle && subMode !== 'none'
        && (Boolean(handle.analysis?.hasSubtitles) || Boolean(disp.forceSubtitles));
      const chromeHidden = Boolean(disp.isPlayerChromeHidden);
      const k = Math.min(1, Math.min(W / 960, H / 540));
      const padX = Math.max(W * 0.085, 64 * k);
      const padTop = harmonyOn ? Math.max(H * 0.165, 118 * k) : Math.max(H * 0.095, 64 * k);
      const padBottom = subOn
        ? (chromeHidden ? Math.max(H * 0.235, 172 * k) : Math.max(H * 0.27, 196 * k))
        : (chromeHidden ? Math.max(H * 0.11, 72 * k) : Math.max(H * 0.16, 112 * k));
      const left = padX;
      const right = Math.max(left + 80 * k, W - padX);
      const top = padTop;
      const bottom = Math.max(top + 72 * k, H - padBottom);
      const w = right - left;
      const h = bottom - top;
      const cx = (left + right) * 0.5;
      const cy = (top + bottom) * 0.5 - h * 0.018;
      return { left, right, top, bottom, w, h, cx, cy };
    };

    const metrics = () => {
      const u = Math.min(W, H);
      const scale = numberSetting(settings(), 'fontScale', 1) * (ctx.getDisplay?.().lyricsFontScale ?? 1);
      return { W, H, u, fs: clamp(u * 0.066, 18, 124) * scale, dpr: app.renderer.resolution, safe: computeSafeRect() };
    };

    const scenes = createShots({
      layers: { text: textLayer, overlay: overlayLayer },
      radial: washTexture,
      lightBlade: lightBladeTexture,
      bokehOrb: bokehOrbTexture,
      // Upload a texture now (in the frame that built it) rather than in the frame that first draws it.
      upload: (source) => {
        try {
          app.renderer.texture.initSource(source);
        } catch {
          // Not fatal: the texture uploads on first draw instead.
        }
      },
      particles,
      metrics,
      fonts,
      colors: () => colors,
      settings: () => ({ ornaments: settings().ornaments !== false, motion: numberSetting(settings(), 'motion', 1) * intensityOf() }),
      onError: (error) => onFrameError?.(error),
      segment,
      wordColors,
    });

    const intensityOf = () => ({ calm: 0.8, chaotic: 1.2 }[ctx.getTheme().animationIntensity] ?? 1);
    const fastStyleOf = () => normalizeFastStyle(settings().fastStyle);
    const fusionStyleOf = () => normalizeFusionStyle(settings().fusionStyle);
    const curationDepthOf = () => normalizeCurationDepth(settings().curationDepth);

    // ------------------------------------------------------------ frame state

    let dirty = true;
    let lastTime = null;
    let lastWall = null;
    let energy = 0.4;
    let stageDrift = 1;
    let shutterPulse = 0;
    const breathState = { dollyTarget: 0, dolly: 0, bloomTarget: 0, pulse: 0 };
    const nebbiaSpot = createNebbiaSpotState();
    const dioramaRig = { x: 0, y: 0, vx: 0, vy: 0, scale: 1, vs: 0 };
    let lumiereLevel = 0;
    let nebbiaLevel = 0;
    let lumiereAngle = -0.22;
    let lumierePivotX = 0.36;
    let planFastStyle = fastStyleOf();
    let planFusionStyle = fusionStyleOf();
    let planCurationDepth = curationDepthOf();
    let lastLiveShell = -Infinity;
    let currentShot = null;
    let autoBudget = 1;
    let cost = 2;
    let peak = 0;
    let rendered = 0;
    let frameCount = 0;
    let particleCount = 0;
    let current = null;

    const resetFastBeatState = () => {
      shutterPulse = 0;
      breathState.dollyTarget = 0;
      breathState.dolly = 0;
      breathState.bloomTarget = 0;
      breathState.pulse = 0;
      nebbiaSpot.init = false;
      dioramaRig.vx = 0;
      dioramaRig.vy = 0;
      dioramaRig.vs = 0;
    };

    const applyPlan = ({ rebuildAll = false } = {}) => {
      note(`plan ${handle.entry?.status ?? ''}`);
      const wasCalm = Boolean(plan?.calm);
      const nextFastStyle = fastStyleOf();
      const nextFusionStyle = fusionStyleOf();
      const nextCurationDepth = curationDepthOf();
      plan = buildPlan({
        analysis: handle.analysis,
        direction: handle.direction,
        seed,
        segment,
        song: ctx.song,
        tempo: handle.entry?.audio ?? null,
        fastStyle: nextFastStyle,
        fusionStyle: nextFusionStyle,
        curationDepth: nextCurationDepth,
      });
      planFastStyle = plan.fastStyle;
      planFusionStyle = plan.fusionStyle;
      planCurationDepth = plan.curationDepth;
      const now = lastTime ?? (ctx.staticMode ? Infinity : ctx.lyricTime.get());
      scenes.setPlan(plan, handle.analysis, ctx.song, rebuildAll ? -Infinity : now);
      particles.setPlan(plan);
      computeColors();
      const firstPara = plan.paragraphs[0];
      const initShutter = !plan.calm && firstPara?.fastEngine === 'shutter';
      if (lastTime === null) stageDrift = initShutter ? 0.36 : 1;
      if (rebuildAll) {
        resetFastBeatState();
        const activePara = lastTime !== null ? paragraphAt(plan, lastTime, 1.5) : firstPara;
        stageDrift = !plan.calm && activePara?.fastEngine === 'shutter' ? 0.36 : 1;
        scenes.rebuild();
      } else if (!wasCalm && plan.calm && lastTime !== null) {
        // Entering calm mid-song (e.g. AI confirms a sad song): drop any active fast beat state or shell.
        resetFastBeatState();
        stageDrift = 1;
        particles.onSeek(now);
        scenes.rebuild();
      }
      dirty = true;
    };

    // ------------------------------------------------------------ geometry

    const layout = () => {
      note(`layout ${host.clientWidth}x${host.clientHeight}`);
      W = Math.max(1, host.clientWidth);
      H = Math.max(1, host.clientHeight);
      app.renderer.resize(W, H);
      vignette.position.set(W / 2, H / 2);
      vignette.width = Math.hypot(W, H) * 1.05;
      vignette.height = Math.hypot(W, H) * 1.05 * (H / W) * 1.15;
      grain.width = W;
      grain.height = H;
      camera.pivot.set(W / 2, H / 2);
      camera.filterArea = new PIXI.Rectangle(0, 0, W, H);
      scenes.rebuild();
      dirty = true;
    };

    const staticTime = () => {
      const line = ctx.lines[ctx.staticLineIndex ?? -1] ?? ctx.lines.find((l) => l.fullText?.trim());
      if (!line) return 1;
      return line.startTime + (line.endTime - line.startTime) * 0.62;
    };

    const ambientTargets = (paragraph, level) => {
      const density = numberSetting(settings(), 'particles', 1);
      if (density <= 0) return {};
      const fusion = paragraph?.fusionScene ?? plan?.curation?.primaryScene ?? 'lumiere';
      const name = paragraph?.weather ?? plan.weather;
      const e = paragraph?.energy ?? plan.mood.energy * 0.8;
      const quiet = paragraph?.accent === 'sparkler' ? 0.75 : 1;
      const sceneScale = fusion === 'metaphor' ? 0.68 : 1;
      const amount = clamp((0.42 + 0.45 * e) * (0.85 + 0.3 * level) * quiet * sceneScale * Math.min(1.2, density + 0.1));
      const out = name && name !== 'none' ? { [name]: amount } : {};
      // Nebbia intimacy: ONLY emit window-rain streaks when paragraph weather is genuinely `'rain'` (Dry Nebbia stays crystal-clear motes/stars + streetlamp Bokeh!).
      if (fusion === 'nebbia') {
        if (name === 'snow') {
          out.snow = Math.max(out.snow ?? 0, amount * 0.65);
        } else if (name === 'rain') {
          out.rain = Math.max(out.rain ?? 0, amount * 0.62);
        }
        out.dust = Math.max(out.dust ?? 0, amount * 0.55);
      } else {
        delete out.rain;
        if (fusion === 'metaphor') {
          delete out.petals;
          delete out.fireflies;
          delete out.snow;
        } else if (fusion === 'hanabi' && (paragraph?.kind === 'verse' || paragraph?.kind === 'intro')) {
          out.fireflies = Math.max(out.fireflies ?? 0, amount * 0.46);
          out.dust = Math.max(out.dust ?? 0, amount * 0.5);
        }
      }
      return out;
    };

    /*
     * The host's lyric clock follows the audio element, which advances in uneven steps. Animating
     * straight off it makes motion judder even at a steady frame rate. This clock advances by the
     * wall time of each frame and leans gently (≈0.2 s) toward the host's time; a jump of more than
     * 0.3 s (a seek) is taken at once, and if the host time stops moving (buffering) it holds.
     */
    let clock = null;
    let hostLast = null;
    let hostStill = 0;
    const smoothClock = (host, wallDt, paused) => {
      if (host !== hostLast) hostStill = 0;
      else hostStill += wallDt;
      hostLast = host;
      if (clock === null || paused || wallDt <= 0 || wallDt > 0.25) {
        clock = host;
        return clock;
      }
      // Where the song really is: the host's last value plus the time since it last changed
      // (a stepped clock is exact at the moment it steps). Past 0.35 s without a step the host
      // has stalled (buffering): hold.
      if (hostStill > 0.35) return clock;
      const estimate = host + hostStill;
      const predicted = clock + wallDt;
      const error = estimate - predicted;
      if (Math.abs(error) > 0.3) {
        clock = estimate;
        return clock;
      }
      // Lean toward the estimate over ~0.4 s; never backwards.
      clock = Math.max(clock, predicted + error * Math.min(1, wallDt / 0.4));
      return clock;
    };

    // ------------------------------------------------------------ diagnostics
    // A short trail of what happened, and the first errors of each mount with their stacks, kept in
    // the mod's data file ("diag") so a failure seen in Folia can be read back exactly.
    const trail = [];
    const note = (what) => {
      trail.push(`${(lastTime ?? 0).toFixed(2)} ${what}`);
      if (trail.length > 30) trail.shift();
    };
    let errorsThisMount = 0;
    const onFrameError = (error) => {
      errorsThisMount += 1;
      const message = String(error?.message ?? error);
      if (errorsThisMount <= 3) {
        const record = {
          at: new Date().toISOString(),
          message,
          stack: String(error?.stack ?? '').slice(0, 2400),
          song: ctx.song?.title ?? '',
          t: lastTime,
          dpr: app.renderer.resolution,
          size: [W, H],
          scene: scenes.debugState?.(),
          trail: [...trail],
        };
        folium.log.error('花笺渲染出错（已自动恢复）', { message, first: record.stack.split('\n').slice(0, 3).join(' | ') });
        if (folium.env?.context === 'main') {
          Promise.resolve(folium.storage.get('diag')).then((old) => {
            const list = Array.isArray(old) ? old : [];
            list.push(record);
            return folium.storage.set('diag', list.slice(-8));
          }).catch(() => {});
        }
      }
      // An exception inside a render leaves PixiJS's queue of pending updates half processed;
      // left alone, every later frame fails on it. Force a clean rebuild of the instructions.
      const group = app.stage.renderGroup;
      if (group) {
        group.structureDidChange = true;
        if (group.childrenRenderablesToUpdate) {
          group.childrenRenderablesToUpdate.list.length = 0;
          group.childrenRenderablesToUpdate.index = 0;
        }
      }
      dirty = true;
    };

    const frame = () => {
      try {
        renderFrame();
      } catch (error) {
        onFrameError(error);
      }
    };

    const renderFrame = () => {
      if (disposed || !plan) return;
      if (quality() === 'eco' && (frameCount++ & 1)) return;
      const wall = performance.now();
      const wallDt = lastWall === null ? 0 : (wall - lastWall) / 1000;
      const t = ctx.staticMode ? staticTime() : smoothClock(ctx.lyricTime.get(), wallDt, ctx.isPaused());
      const songDt = lastTime === null ? 0 : t - lastTime;
      const seeked = lastTime !== null && (songDt < -0.05 || Math.abs(songDt - wallDt) > SEEK_JUMP_SEC);
      lastTime = t;
      lastWall = wall;
      if (seeked) {
        note(`seek to ${t.toFixed(2)}`);
        peak = 0;
        cost = 0.8;
        resetFastBeatState();
        particles.onSeek(t);
        scenes.onSeek();
        ear.reset();
      }
      const dt = seeked ? 0 : clamp(songDt, 0, 0.1);
      // Nothing moves while the clock stands still, unless something changed or the user seeked (paused or not).
      if (dt === 0 && !dirty && !seeked) return;

      const begin = performance.now();
      const playing = live && dt > 0 && !ctx.isPaused();
      const reading = playing ? ear.step(ctx.audio, t, dt) : ear.idle();
      if (playing) {
        rhythm.feed(t, ctx.audio.getSpectrum?.() ?? null, ctx.audio.getPower(), dt);
        estimateSoon(t);
      }
      const paragraph = paragraphAt(plan, t, 1.5) ?? (plan.paragraphs.length === 0 ? { weather: plan.weather, energy: plan.mood.energy, burst: 0.5, accent: plan.mood.valence > 0.6 && plan.mood.energy > 0.6 ? 'fireworks' : null } : null);
      current = paragraph;
      const motion = numberSetting(settings(), 'motion', 1) * intensityOf();
      energy = damp(energy, paragraph?.energy ?? plan.mood.energy * 0.8, 1.5, dt);

      // Live hits: on the beat grid once the tempo is known (steady, and on the beat people feel),
      // otherwise on raw onsets. Silence plays no beats. Shells in fireworks paragraphs, a push of
      // the camera in loud ones.
      const beat = grid && reading.active ? gridBeat(t - dt, t) * (0.6 + 0.6 * reading.level) : 0;
      const onset = (grid ? beat : reading.onset) * motion;
      const shellCue = grid ? beat >= 0.6 * motion && gridBeat(t - dt, t) === 1 : onset > 0.35;
      if (onset > 0 && paragraph?.accent === 'fireworks' && paragraph?.fusionScene === 'hanabi' && shellCue && t - lastLiveShell > Math.max(0.45, 1.6 - paragraph.burst)) {
        lastLiveShell = t;
        const r = (slot) => hash01(Math.floor(t * 20), slot, seed);
        const sky = pickFireworkSkyAnchor(r(1), r(2), Math.floor(t * 3));
        particles.addLiveShell({ t0: t, x: sky.x, y: sky.y, type: r(3) < 0.6 ? 'spark' : 'peony', color: Math.floor(r(4) * 8), scale: (0.5 + 0.3 * onset) * sky.scaleMul, rise: false, seed: Math.floor(r(5) * 1e9) });
      }
      // Dual-engine zero-jitter beat routing:
      // - `shutter` (Engine B v2): stage locked (1.000, XY=0), beat drives only outer 1px shutterRail caliper.
      // - `silk` (Engine A v2): critically-damped axial dolly breath (~1.010–1.015x, XY=0) + amber backlight bloom.
      // - `null` (calm / gentle / lyrical slow passages): 100% beat-immune, zero caliper, zero sweep, zero dolly.
      const temperament = paragraph?.temperament ?? 'lyrical';
      let plannedShot = null;
      for (const s of plan.shots) {
        if (t >= s.show && t < s.exitStart) plannedShot = s;
        if (s.show > t) break;
      }
      const activeEngine = plan.calm
        ? null
        : (shotEngineOf(plannedShot) ?? paragraph?.fastEngine ?? resolveFastEngine({ calm: plan.calm, temperament, fastStyle: plan.fastStyle }));

      let framePulse = 0;
      if (activeEngine === 'shutter') {
        const shutterGain = temperament === 'punchy' ? 1 : 0.85;
        if (onset > 0.22) shutterPulse = Math.max(shutterPulse, clamp(onset * shutterGain, 0, 1.15));
        shutterPulse = damp(shutterPulse, 0, 0.16, dt);
        stepDollyBreath(breathState, { onset: 0, beatGain: 0, dt });
        framePulse = shutterPulse;
      } else if (activeEngine === 'silk') {
        const silkGain = temperament === 'punchy' ? 1 : 0.82;
        stepDollyBreath(breathState, { onset, beatGain: silkGain, dt });
        shutterPulse = damp(shutterPulse, 0, 0.16, dt);
        framePulse = breathState.pulse;
      } else {
        stepDollyBreath(breathState, { onset: 0, beatGain: 0, dt });
        shutterPulse = damp(shutterPulse, 0, 0.16, dt);
        framePulse = 0;
      }

      particles.setAmbient(ambientTargets(paragraph, reading.level));
      const showText = ctx.getDisplay?.().showText !== false;
      if (textLayer.visible !== showText) note(`text ${showText ? 'shown' : 'hidden'}`);
      textLayer.visible = showText;
      const effects = scenes.update(t, { level: reading.level, motion, pulse: framePulse });
      currentShot = scenes.current(t);
      const focalTarget = scenes.activeTarget?.(t) ?? null;
      const activeFusion = currentShot?.fusionScene ?? paragraph?.fusionScene ?? (plan.calm ? 'nebbia' : 'lumiere');
      const snapFrame = ctx.staticMode || seeked || dt === 0;

      // Un-freeze shutter stage-level dead-webpage lock: allow gentle 0.36x cinema float & Diorama SmoothDamp continuity
      // while per-character coordinates inside singing dwell remain 100% locked!
      const resolvedEngine = plan.calm ? null : (shotEngineOf(currentShot) ?? activeEngine);
      const targetDrift = resolvedEngine === 'shutter' ? (plan.fastStyle === 'shutter' ? 0.28 : 0.42) : 1;
      stageDrift = snapFrame ? targetDrift : damp(stageDrift, targetDrift, 0.45, dt);
      const dolly = resolvedEngine === 'silk' ? breathState.dolly : (resolvedEngine === 'shutter' ? shutterPulse * 0.006 : 0);
      const baseCam = computeStageCamera({ t, W, H, seed, energy, motion, driftScale: stageDrift, dolly });

      // Diorama 2.5D SmoothDamp axial scale breathing (strictly centered: zero lateral rig sway!):
      let rigScale = 1;
      if (activeFusion === 'diorama' && currentShot?.diorama) {
        const goalS = 1 + 0.014 * energy * motion;
        if (snapFrame) {
          dioramaRig.scale = goalS;
          dioramaRig.vs = 0;
        } else {
          const ss = smoothDamp(dioramaRig.scale, goalS, dioramaRig.vs, 0.42, dt);
          dioramaRig.scale = ss.value;
          dioramaRig.vs = ss.velocity;
        }
        rigScale = dioramaRig.scale;
      } else if (!snapFrame) {
        const ss = smoothDamp(dioramaRig.scale, 1, dioramaRig.vs, 0.42, dt);
        dioramaRig.scale = ss.value;
        dioramaRig.vs = ss.velocity;
        rigScale = dioramaRig.scale;
      }
      dioramaRig.x = 0;
      dioramaRig.y = 0;
      dioramaRig.vx = 0;
      dioramaRig.vy = 0;
      camera.position.set(baseCam.x, baseCam.y);
      camera.scale.set(baseCam.scale * rigScale);

      // ---- Five-Scene Fusion Stage Lighting Update (Lumiere beam & ±54° lightsOut reignite, Nebbia foggy bokeh, Hanabi sunset bloom, Diorama skylight) ----
      let activeLightsOut = null;
      if (activeFusion === 'lumiere') {
        for (const lo of plan.lightsOuts ?? []) {
          const t0 = lo.t0 ?? (lo.t - 0.22);
          if (t >= t0 - 0.02 && t <= t0 + 0.96) {
            activeLightsOut = t0;
            break;
          }
        }
      }
      const transparentReignite = colors.transparent && activeLightsOut !== null && t >= activeLightsOut + 0.34 && t <= activeLightsOut + 0.94;
      const wantLumiere = (!colors.transparent || transparentReignite) && activeFusion === 'lumiere' ? 1 : 0;
      const wantNebbia = !colors.transparent && activeFusion === 'nebbia' ? 1 : 0;
      lumiereLevel = snapFrame || transparentReignite ? wantLumiere : damp(lumiereLevel, wantLumiere, 0.36, dt);
      nebbiaLevel = snapFrame ? wantNebbia : damp(nebbiaLevel, wantNebbia, 0.42, dt);

      let lightsOutVigBoost = 0;
      if (lumiereLevel > 0.004) {
        const spec = currentShot?.lumiere;
        let goalAngle = -0.31 + 0.035 * Math.sin(t * 0.28);
        if (spec && currentShot) {
          const sweepU = smootherstep(clamp((t - currentShot.show) / 0.68));
          const microOffset = clamp((spec.beamFrom + (spec.beamAngle - spec.beamFrom) * sweepU) * 0.14, -0.06, 0.06);
          goalAngle = -0.31 + microOffset;
        }
        lumiereAngle = snapFrame ? goalAngle : damp(lumiereAngle, goalAngle, 0.28, dt);
        lumierePivotX = 0.22;
        const sweepEcho = effects.lumiereSweepOffset ?? 0;

        // Lumiere 4B `lightsOut`: 0.24s pull-switch extinguish to 2% dark-theater hush -> ±54° -> ±14° dual spot grand sweep to 1.48x champagne gold!
        let lightsOutFactor = 1;
        let reigniteActive = false;
        let reigniteSweep = 1;
        let reigniteBoost = 1;
        if (activeLightsOut !== null) {
          const dt0 = t - activeLightsOut;
          if (dt0 >= 0 && dt0 < 0.24) {
            const down = smootherstep(dt0 / 0.24);
            lightsOutFactor = 1 - 0.98 * down;
            lightsOutVigBoost = (colors.daylight ? 0.16 : 0.26) * down;
          } else if (dt0 >= 0.24 && dt0 < 0.34) {
            lightsOutFactor = 0.02;
            lightsOutVigBoost = colors.daylight ? 0.16 : 0.26;
          } else if (dt0 >= 0.34 && dt0 <= 0.94) {
            reigniteActive = true;
            const uRe = progress(t, activeLightsOut + 0.34, 0.6);
            reigniteSweep = easeSeptic(uRe);
            const up = easeOutQuart(progress(t, activeLightsOut + 0.34, 0.18));
            const settle = smootherstep(progress(t, activeLightsOut + 0.52, 0.42));
            lightsOutFactor = 0.02 + 0.98 * up;
            reigniteBoost = lerp(1.48 * up, 1.0, settle);
            lightsOutVigBoost = (colors.daylight ? 0.16 : 0.26) * (1 - up);
          }
        }

        const lumiereVis = lumiereLevel * lightsOutFactor;
        const isLumiereChorus = Boolean(paragraph?.kind === 'chorus' || paragraph?.climax || energy >= 0.54 || reigniteActive);
        const diag = Math.hypot(W, H);
        lumiereCanopyGlow.visible = !colors.transparent && lumiereVis > 0.004;
        if (lumiereCanopyGlow.visible) {
          lumiereCanopyGlow.position.set(W * 0.46, H * 0.12);
          lumiereCanopyGlow.width = W * (isLumiereChorus ? 1.35 : 1.08);
          lumiereCanopyGlow.height = H * (isLumiereChorus ? 0.95 : 0.72);
          lumiereCanopyGlow.tint = colors.daylight
            ? colors.lumiereChorusGold
            : (isLumiereChorus ? colors.lumiereChorusGold : toNumber(parseColor('#7db4ff')));
          lumiereCanopyGlow.alpha = Math.min(0.46, (colors.daylight ? (isLumiereChorus ? 0.22 : 0.14) : (isLumiereChorus ? 0.21 : 0.095)) * lumiereVis * (reigniteActive ? reigniteBoost : 1));
        }

        const BLADES = [
          { x0: -0.02, w: 0.195, len: 1.1, ang: -0.02, vAlpha: 0.22, cAlpha: 0.34, dayA: 0.34, chorusOnly: false, gold: true },
          { x0: 0.085, w: 0.112, len: 1.04, ang: 0.0, vAlpha: 0.25, cAlpha: 0.38, dayA: 0.38, chorusOnly: false, gold: false },
          { x0: 0.165, w: 0.072, len: 0.94, ang: 0.015, vAlpha: 0.04, cAlpha: 0.31, dayA: 0.3, chorusOnly: true, gold: true },
          { x0: 0.725, w: 0.185, len: 1.08, ang: 0.01, vAlpha: 0.2, cAlpha: 0.36, dayA: 0.36, chorusOnly: false, gold: false },
          { x0: 0.84, w: 0.125, len: 1.0, ang: -0.015, vAlpha: 0.03, cAlpha: 0.31, dayA: 0.3, chorusOnly: true, gold: true },
        ];
        lumiereCones.forEach((cone, idx) => {
          const b = BLADES[idx];
          const isMainSpot = idx === 0 || idx === 3;
          if (colors.transparent && (!reigniteActive || !isMainSpot)) {
            cone.visible = false;
            return;
          }
          const baseA = colors.transparent
            ? 0.22 * Math.sin(Math.PI * clamp((t - (activeLightsOut + 0.34)) / 0.6))
            : colors.daylight
              ? (isLumiereChorus ? b.dayA * 1.15 : (b.chorusOnly ? b.dayA * 0.28 : b.dayA * 0.78))
              : (isLumiereChorus ? b.cAlpha : b.vAlpha);
          const shimmer = 0.92 + 0.08 * Math.sin(t * 0.85 + idx * 1.4);
          const spotGain = reigniteActive ? (isMainSpot ? reigniteBoost : reigniteSweep * 0.92) : 1;
          const a = Math.min(colors.transparent ? 0.26 : 0.72, baseA * shimmer * (colors.transparent ? 1 : lumiereVis) * spotGain);
          cone.visible = a > 0.003;
          if (!cone.visible) return;
          if (reigniteActive && isMainSpot) {
            const isLeft = idx === 0;
            const rotStart = isLeft ? -0.95 : 0.95;
            const rotEnd = isLeft ? -0.24 : 0.24;
            const xStart = isLeft ? 0.14 : 0.86;
            const xEnd = b.x0;
            const blendBack = smootherstep(clamp((t - (activeLightsOut + 0.68)) / 0.26));
            const spotRot = lerp(rotStart, rotEnd, reigniteSweep);
            cone.position.set(W * lerp(xStart, xEnd, blendBack), -H * 0.07);
            cone.rotation = lerp(spotRot, lumiereAngle + b.ang + sweepEcho, blendBack);
            cone.width = W * lerp(0.26, b.w, blendBack);
            cone.height = diag * 1.28;
            cone.tint = colors.lumiereChorusGold;
          } else {
            cone.position.set(W * b.x0, -H * 0.07);
            cone.rotation = lumiereAngle + b.ang + sweepEcho;
            cone.width = W * b.w;
            cone.height = diag * b.len;
            cone.tint = colors.daylight
              ? (b.gold ? colors.lumiereChorusGold : colors.lumiereVerseTint)
              : (isLumiereChorus ? (b.gold ? colors.lumiereChorusGold : colors.lumiereChorusIvory) : colors.lumiereVerseTint);
          }
          cone.alpha = a;
        });
      } else {
        lumiereCanopyGlow.visible = false;
        for (const cone of lumiereCones) cone.visible = false;
      }

      stepNebbiaSpot(nebbiaSpot, {
        targetX: focalTarget?.x ?? W * 0.5,
        targetY: focalTarget?.y ?? H * 0.46,
        targetR: focalTarget?.r ?? 52,
        active: Boolean(wantNebbia && focalTarget?.active),
        dt,
        snap: snapFrame,
      });
      // Nebbia v3: Wong Kar-wai wet rain-glass streetlamp bokeh orbs swell 1.38x & brighten +55% through `warmBreath` mist!
      const glassVis = nebbiaLevel * (0.66 + 0.34 * nebbiaSpot.intensity);
      const breathEnv = effects.warmBreathEnv ?? 0;
      if (glassVis > 0.004) {
        const leanX = ((nebbiaSpot.x || W * 0.5) - W * 0.5) * 0.14;
        const leanY = ((nebbiaSpot.y || H * 0.46) - H * 0.46) * 0.12;
        const u = Math.min(W, H);
        const bokehSwell = colors.daylight ? (1 + 0.45 * breathEnv) : (1 + 0.38 * breathEnv);
        const bokehGlowMul = colors.daylight ? (1 + 1.8 * breathEnv) : (1 + 0.55 * breathEnv);
        const BOKEH_LAYOUT = [
          // Left wet rain-cyan refraction wash + 2 overlapping out-of-focus streetlamp bokeh discs
          { bx: 0.17, by: 0.35, rw: 0.44, rh: 0.4, aDark: 0.15, aDay: 0.14, spd: 0.31, ph: 0.4 },
          { bx: 0.135, by: 0.31, rw: 0.21, rh: 0.21, aDark: 0.22, aDay: 0.19, spd: 0.42, ph: 1.7 },
          { bx: 0.225, by: 0.44, rw: 0.13, rh: 0.13, aDark: 0.17, aDay: 0.15, spd: 0.53, ph: 3.1 },
          // Right warm tungsten-amber streetlamp refraction halo + 2 soft-focus golden bokeh discs
          { bx: 0.83, by: 0.61, rw: 0.48, rh: 0.42, aDark: 0.17, aDay: 0.15, spd: 0.28, ph: 2.2 },
          { bx: 0.845, by: 0.57, rw: 0.23, rh: 0.23, aDark: 0.25, aDay: 0.21, spd: 0.39, ph: 4.3 },
          { bx: 0.755, by: 0.67, rw: 0.145, rh: 0.145, aDark: 0.18, aDay: 0.16, spd: 0.48, ph: 5.4 },
        ];
        nebbiaBokehs.forEach((orb, idx) => {
          const cfg = BOKEH_LAYOUT[idx];
          const wx = Math.sin(t * cfg.spd + cfg.ph) * 14;
          const wy = Math.cos(t * (cfg.spd * 0.85) + cfg.ph) * 11;
          const swell = (0.94 + 0.06 * Math.sin(t * 0.7 + cfg.ph)) * bokehSwell;
          orb.visible = true;
          orb.position.set(W * cfg.bx + leanX + wx, H * cfg.by + leanY + wy);
          orb.width = u * cfg.rw * swell;
          orb.height = u * cfg.rh * swell;
          orb.alpha = Math.min(0.82, (colors.daylight ? cfg.aDay : cfg.aDark) * bokehGlowMul * glassVis);
        });
        const focalVis = nebbiaLevel * nebbiaSpot.intensity;
        nebbiaHalo.visible = focalVis > 0.006;
        if (nebbiaHalo.visible) {
          nebbiaHalo.position.set(nebbiaSpot.x, nebbiaSpot.y);
          nebbiaHalo.width = Math.max(190, nebbiaSpot.r * 5.0) * (1 + 0.24 * breathEnv);
          nebbiaHalo.height = Math.max(138, nebbiaSpot.r * 3.4) * (1 + 0.24 * breathEnv);
          nebbiaHalo.alpha = (colors.daylight ? 0.07 : 0.135) * focalVis;
        }
      } else {
        for (const orb of nebbiaBokehs) orb.visible = false;
        nebbiaHalo.visible = false;
      }

      const hanabiBloom = !colors.transparent ? resolveHanabiBloom({ paragraph, plan, pulse: framePulse }) : 0;
      const bloomBurstWave = !colors.transparent ? (effects.hanabiBloomEnv ?? 0) : 0;
      const showHanabiBloom = hanabiBloom > 0.006 || bloomBurstWave > 0.004;
      hanabiBloomOuter.visible = showHanabiBloom;
      hanabiBloomSprite.visible = showHanabiBloom;
      if (showHanabiBloom) {
        const swell = 1 + 0.045 * framePulse;
        hanabiBloomOuter.position.set(W * 0.5, H * 0.42);
        hanabiBloomOuter.width = W * (1.36 + 0.46 * bloomBurstWave) * swell;
        hanabiBloomOuter.height = H * (1.3 + 0.36 * bloomBurstWave) * swell;
        hanabiBloomOuter.alpha = Math.min(0.66, (colors.daylight ? 0.095 * hanabiBloom + 0.14 * bloomBurstWave : 0.22 * hanabiBloom + 0.24 * bloomBurstWave));
        hanabiBloomSprite.position.set(W * 0.5, H * 0.4);
        hanabiBloomSprite.width = W * (0.86 + 0.62 * bloomBurstWave) * swell;
        hanabiBloomSprite.height = H * (0.82 + 0.48 * bloomBurstWave) * swell;
        hanabiBloomSprite.alpha = Math.min(0.6, (colors.daylight ? 0.068 * hanabiBloom + 0.12 * bloomBurstWave : 0.16 * hanabiBloom + 0.2 * bloomBurstWave));
      }
      const showDioramaSky = !colors.transparent && activeFusion === 'diorama';
      dioramaSkylight.visible = showDioramaSky;
      if (showDioramaSky) {
        const isChorus = paragraph?.kind === 'chorus' || paragraph?.climax || energy >= 0.72;
        const skyMul = isChorus ? 1.48 : 0.82;
        const pushEnv = effects.dioramaPushEnv ?? 0;
        const craneEnv = effects.dioramaCraneEnv ?? 0;
        const skyPulse = Math.max(pushEnv, craneEnv * 1.12);
        const craneShiftY = craneEnv * (effects.dioramaCraneDir ?? 1) * H * 0.14;
        dioramaSkylight.position.set(W * 0.5, H * 0.46 - craneShiftY);
        dioramaSkylight.width = W * (isChorus ? 0.56 : 0.44) * (1 + 0.48 * skyPulse);
        dioramaSkylight.height = H * (isChorus ? 0.6 : 0.48) * (1 + 0.42 * skyPulse);
        dioramaSkylight.alpha = Math.min(0.72, (colors.daylight ? 0.085 * skyMul + 0.15 * skyPulse : 0.175 * skyMul + 0.3 * skyPulse));
      }

      const safeFlash = colors.transparent ? 0 : effects.flash;
      post.set({
        rgb: 0,
        flash: safeFlash,
        distort: effects.distort * motion,
        flashColor: effects.flashColor ?? (colors.daylight ? [colors.accent.r, colors.accent.g, colors.accent.b] : [1, 0.94, 0.84]),
        transparent: colors.transparent,
      });
      // Scene-differentiated colour field, Diorama vanishing-point corridor skylight, vignette & film grain.
      const sceneTone = SCENE_PROFILES[activeFusion]?.stageTone ?? SCENE_PROFILES.lumiere.stageTone;
      const bloom = Math.max(resolvedEngine === 'silk' ? breathState.pulse : 0, hanabiBloom * 0.75);
      const baseFieldAlpha = (colors.daylight ? 0.07 : 0.085) + 0.07 * energy + 0.038 * reading.level + 0.042 * bloom;
      const fieldAlpha = baseFieldAlpha * (colors.daylight ? 1 : sceneTone.fieldAlphaMul);
      const fieldSwell = 1 + 0.048 * bloom;
      field.forEach((light, i) => {
        if (i === 0 && activeFusion === 'diorama') {
          // Diorama 2.5D corridor vanishing-point skylight at geometric horizon center.
          light.position.set(W * 0.5, H * 0.48);
          light.width = W * 0.66 * fieldSwell;
          light.height = H * 0.7 * fieldSwell;
          light.alpha = fieldAlpha * 1.18;
          return;
        }
        const phase = (seed % 11) + i * 2.1;
        light.position.set(W * (0.5 + 0.34 * Math.sin(t * 0.021 + phase)), H * (0.48 + 0.26 * Math.cos(t * 0.017 + phase * 1.3)));
        light.width = W * (0.9 + 0.1 * i) * fieldSwell;
        light.height = H * (1.05 + 0.1 * i) * fieldSwell;
        light.alpha = fieldAlpha * (i === 0 ? 1 : 0.75);
      });
      const darkVigBase = sceneTone.vignetteDark ?? (resolvedEngine === 'silk' ? 0.48 : 0.5);
      vignette.alpha = Math.min(0.88, (colors.daylight ? 0.095 : darkVigBase) + (colors.daylight ? 0.012 : 0.042) * bloom + lightsOutVigBoost);
      const grainOn = settings().grain !== false && autoBudget > 0.45 && !colors.transparent;
      grain.visible = grainOn;
      if (grainOn) {
        const tick = Math.floor(t * 24);
        grain.alpha = colors.daylight ? 0.022 : (sceneTone.grainDark ?? 0.045);
        grain.tilePosition.set(hash01(tick, 1) * 160, hash01(tick, 2) * 160);
      }

      // Only Nebbia rainy/snowy windows draw 40-64px out-of-focus bokeh ring discs in dust particles!
      particles.setBokehRings(activeFusion === 'nebbia');
      particleCount = particles.update(t, dt, { width: W, height: H, live: { onset, boost: onset * (paragraph?.burst ?? 0) }, snap: ctx.staticMode || seeked || dt === 0 });
      app.render();
      dirty = false;

      // Governor: the cost of this frame's work (JS + draw submission), averaged.
      // A frame that built a scene (atlases, sprites) is a one-off: capped so it cannot swing the average.
      const spent = performance.now() - begin;
      cost = cost * 0.94 + Math.min(spent, cost * 3 + 2) * 0.06;
      // The worst single frame of the last few seconds: what a stutter would show up as.
      peak = Math.max(spent, peak * Math.exp(-wallDt / 3));
      if (globalThis.__HUAJIAN_DEBUG__) {
        const frames = (globalThis.__huajianFrames ??= []);
        frames.push(+spent.toFixed(2));
        const steps = (globalThis.__huajianSteps ??= []);
        steps.push([+(songDt * 1000).toFixed(1), +(wallDt * 1000).toFixed(1)]);
        if (steps.length > 4000) steps.shift();
        if (spent > 6) (globalThis.__huajianSlow ??= []).push({ ms: +spent.toFixed(1), t: +t.toFixed(2), post: post.filter.enabled, particles: particleCount, built: (globalThis.__huajianBuilds ?? []).filter((b) => Math.abs(b[2] - t) < 0.01).map((b) => b[0]) });
        if (frames.length > 4000) frames.shift();
      }
      rendered += 1;
      if (rendered % 60 === 0 && quality() !== 'high') {
        if (cost > 7 && autoBudget > 0.35) autoBudget *= 0.8;
        else if (cost < 3 && autoBudget < 1) autoBudget = Math.min(1, autoBudget * 1.1);
      }
      const density = numberSetting(settings(), 'particles', 1);
      const qualityScale = quality() === 'eco' ? 0.6 : quality() === 'high' ? 1.25 : 1;
      particles.setBudget(density * qualityScale * autoBudget);
    };

    // ------------------------------------------------------------ director overlay (optional)

    var overlay = document.createElement('div');
    overlay.style.cssText = 'position:absolute;left:16px;bottom:14px;padding:8px 12px;border-radius:10px;background:rgba(9,13,22,.56);border:1px solid rgba(255,255,255,.11);backdrop-filter:blur(6px);font:11.5px/1.55 "SF Pro Text","Segoe UI","PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;color:rgba(244,247,252,.78);text-shadow:0 1px 2px rgba(0,0,0,.65);white-space:pre;pointer-events:none;z-index:12;';
    computeColors();
    host.appendChild(overlay);
    const SCENE_NAMES = { center: '居中', whisper: '低语', stanza: '诗稿', vertical: '竖排', hero: '冲击', collage: '动感' };
    const LAYOUT_NAMES = {
      orbit: '环绕', impact: '冲击', column: '杂志栏', ribbon: '横带', scatter: '散布', tableau: '小诗',
      stairs: '阶梯', split: '对角', drop: '侧栏', rhythm: '交替', lyric: '流光', cloud: '云阶',
      shards: '心象', couplet: '对句', world: '浮名', page: '诗稿页', vertical: '竖排页', type: '凝彩', hero: '巨字',
    };
    const MOTIF_NAMES = { celestial: '星月', botanical: '花木', geometric: '几何', editorial: '取景' };
    const audioLine = (f) => {
      if (!f?.heard) return '节奏与调性：还在听';
      const bpm = f.bpm ? `${Math.round(f.bpm)} BPM（${f.confidence >= 0.45 ? '已对拍' : '不确定'}）` : '节奏还没听出来';
      const key = f.key && f.keyConfidence >= 0.4 ? ` · ${keyName(f)}` : '';
      return `${bpm}${key} · 已听 ${f.heard} 秒`;
    };
    const TEMPERAMENT_NAMES = { gentle: '静', lyrical: '抒', dramatic: '烈', punchy: '燃' };
    const ENGINE_NAMES = { shutter: '快门', silk: '流光' };
    const WEATHER_NAMES = { none: '无', dust: '浮尘', rain: '雨丝', snow: '飘雪', petals: '落花', fireflies: '萤火', embers: '余烬', stars: '星空', sparkler: '线香花火', fireworks: '烟花' };
    const updateOverlay = () => {
      const on = settings().showDirector === true && !ctx.isPreview;
      overlay.style.display = on ? 'block' : 'none';
      if (!on || !plan) return;
      const entry = handle.entry;
      const d = handle.direction;
      const p = current;
      const scene = p?.scene ? SCENE_NAMES[p.scene] : '—';
      const weather = WEATHER_NAMES[p?.weather ?? plan.weather] ?? '';
      const accent = p?.accent ? ` + ${WEATHER_NAMES[p.accent]}` : '';
      const motif = plan.motif && MOTIF_NAMES[plan.motif] ? ` · 意象 ${MOTIF_NAMES[plan.motif]}` : '';
      const shot = currentShot;
      const layoutLabel = shot ? (LAYOUT_NAMES[shot.layout] ?? shot.layout) : '';
      const fusionTag = (shot?.fusionScene ?? p?.fusionScene) && FUSION_SCENE_NAMES[shot?.fusionScene ?? p?.fusionScene]
        ? `【${FUSION_SCENE_NAMES[shot?.fusionScene ?? p?.fusionScene]}】`
        : '';
      const engineTag = shot?.fastEngine && ENGINE_NAMES[shot.fastEngine] ? `[${ENGINE_NAMES[shot.fastEngine]}] ` : '';
      const recipe = shot ? `${fusionTag}${engineTag}${TEMPERAMENT_NAMES[shot.temperament] ?? ''} · ${layoutLabel} · 进 ${shot.enter} · 唱 ${shot.sing} · 退 ${shot.exit} · 镜 ${shot.camera} · 转 ${shot.transIn}` : '';
      const soulBadge = plan.curation ? ` · 灵魂：${formatCurationSoul(plan.curation)}` : '';
      const statusLabel = entry.status === 'cached' && d.v && d.v < 3
        ? `AI 导演（记忆 v${d.v} · 智能定调）`
        : (STATUS_TEXT[entry.status] ?? entry.status);
      overlay.textContent = [
        `花笺 · ${statusLabel}${soulBadge}${d.summary ? ` · ${d.summary}` : ''}`,
        audioLine(entry.audio),
        `明暗 ${d.valence.toFixed(2)}  能量 ${d.energy.toFixed(2)}  冷暖 ${d.warmth.toFixed(2)}${motif}  ·  ${scene} / ${weather}${accent}`,
        recipe,
        `平均 ${cost.toFixed(1)} ms · 峰值 ${peak.toFixed(1)} ms · ${particleCount} 粒子 · 预算 ${(autoBudget * 100).toFixed(0)}%`,
      ].join('\n');
    };

    // ------------------------------------------------------------ wiring

    applyPlan();
    layout();
    // Compile post pass, resident 2-slot BlurFilter shaders & pre-baked inkFlood texture now at startup,
    // so the very first lyric transition pays 0.00ms shader compilation or texture-upload penalty.
    scenes.beginWarmUp?.();
    post.set({ rgb: 0.001 });
    app.render();
    post.set({});
    scenes.endWarmUp?.();
    app.render();
    // The dev harness sets this flag to inspect the stage; Folia never does.
    if (globalThis.__HUAJIAN_DEBUG__) globalThis.__huajian = { app, camera, post, particles, shots: scenes, PIXI, rhythm, handle, getPlan: () => plan };

    const offUpdate = handle.onUpdate(() => applyPlan());
    const wcCache = new WeakMap();
    const wordColorsSig = (list) => {
      if (!Array.isArray(list) || !list.length) return '';
      let sig = wcCache.get(list);
      if (sig === undefined) {
        sig = list.map((item) => `${item?.word ?? ''}:${item?.color ?? ''}`).join(',');
        wcCache.set(list, sig);
      }
      return sig;
    };
    let lookKey = '';
    const keyOfLook = () => {
      const theme = ctx.getTheme();
      const disp = ctx.getDisplay?.() ?? {};
      const safe = computeSafeRect();
      const font = fonts();
      return [
        font.family,
        font.weight,
        theme.primaryColor,
        theme.accentColor,
        theme.secondaryColor,
        theme.isDaylight,
        Boolean(ctx.getSurface?.()?.transparent),
        wordColorsSig(theme.wordColors),
        settings().fontScale,
        settings().typeface,
        settings().ornaments,
        disp.lyricsFontScale,
        Math.round(safe.top),
        Math.round(safe.bottom),
      ].join('|');
    };
    lookKey = keyOfLook();
    const offChange = ctx.onChange(() => {
      handle.updateTheme(ctx.getTheme());
      if (fastStyleOf() !== planFastStyle || fusionStyleOf() !== planFusionStyle || curationDepthOf() !== planCurationDepth) {
        note(`style ${fusionStyleOf()}/${fastStyleOf()}/${curationDepthOf()}`);
        applyPlan({ rebuildAll: true });
        lookKey = keyOfLook();
        return;
      }
      const next = keyOfLook();
      if (next !== lookKey) {
        lookKey = next;
        computeColors();
        note('rebuild');
        scenes.rebuild();
      }
      dirty = true;
    });
    const offResize = ctx.onResize(() => {
      if (host.clientWidth !== W || host.clientHeight !== H) layout();
    });
    const offFrame = ctx.onFrame(frame);
    const offOverlay = ctx.every(500, updateOverlay);
    // Fonts may still be loading on the first frame; redraw the glyphs once they are in.
    document.fonts?.ready?.then(() => {
      if (!disposed) {
        clearMeasureCache();
        note('rebuild');
        scenes.rebuild();
        dirty = true;
      }
    });

    cleanup = () => {
      offUpdate();
      offChange();
      offResize();
      offFrame();
      offOverlay();
      handle.detach();
      scenes.destroy();
      particles.destroy();
      post.destroy();
      atlas.destroy();
      washTexture.destroy(true);
      vignetteTexture.destroy(true);
      grainTexture.destroy(true);
      lightBladeTexture.destroy(true);
      bokehOrbTexture.destroy(true);
      destroyApp(app);
    };
  };

  start().catch((error) => {
    folium.log.error('花笺启动失败', { message: String(error?.message ?? error), stack: String(error?.stack ?? '').slice(0, 600) });
  });

  return () => {
    disposed = true;
    cleanup();
    host.remove();
  };
};
return { mountStage };
})();

// ---- src/evaluate.mjs
const __evaluate = (() => {
const createEvaluator = null;
return { createEvaluator };
})();

// ---- src/client.mjs (entry)
// 花笺 — a lyric animation mode for Folia. Editorial typography (line-art
// emblems, hairlines, poem-draft, vertical and tempo-adapted layouts) and a
// full set of light (rain, snow, petals, fireflies, embers, stars, the
// sparkler, fireworks), staged per paragraph by an AI director that reads each
// song once. The director is optional: without it a local reading directs.
//
// This file wires settings, commands and the visualizer to the director
// (director.mjs) and the stage (stage.mjs).

const { createStore } = __store;
const { createDirector, wireAiControlPlane } = __director;
const { mountStage } = __stage;
const { createEvaluator } = __evaluate;
const { PROVIDERS } = __providers;

const T = (zh, en) => ({ 'zh-CN': zh, en });
const PROVIDER_OPTIONS = Object.entries(PROVIDERS).map(([value, provider]) => ({ value, label: T(provider.label, provider.label) }));

/** Settings > Mods > 花笺: the AI endpoint and the director's behaviour. */
const SECTION_SETTINGS = [
  { key: 'ai', type: 'boolean', group: T('AI 导演', 'AI director'), label: T('启用 AI 导演', 'Use the AI director'),
    description: T('每首歌调用一次 AI 读懂歌词，为每个段落安排版式、氛围和火花；结果会记住，同一首歌不再花钱。关掉则完全用本地规则', 'One call per song; remembered afterwards. Off: local rules only'), defaultValue: true },
  { key: 'prefetch', type: 'boolean', group: T('AI 导演', 'AI director'), label: T('提前分析下一首', 'Prepare the next song'),
    description: T('当前歌放着时，就先分析好队列里的下一首（只支持在线歌曲）', 'Analyse the next queued song in the background'), defaultValue: true },
  { key: 'provider', type: 'select', group: T('接口', 'API'), label: T('服务商', 'Provider'),
    description: T('任何兼容 OpenAI 接口的服务都能用；列表里没有的选“自定义”并填接口地址', 'Any OpenAI-compatible API works'), defaultValue: 'custom', options: PROVIDER_OPTIONS },
  { key: 'baseUrl', type: 'text', group: T('接口', 'API'), label: T('接口地址', 'API base URL'),
    description: T('选了服务商可以留空；填了就以这里为准', 'Leave empty to use the provider preset'), defaultValue: '', placeholder: 'https://api.example.com/v1' },
  { key: 'model', type: 'text', group: T('接口', 'API'), label: T('模型', 'Model'),
    description: T('推荐便宜、快、不带思考的模型。不确定就运行命令“花笺：测试 AI 连接”看可用列表', 'A fast model without reasoning'), defaultValue: '', placeholder: 'deepseek-chat / qwen-plus / gpt-4o-mini …' },
  { key: 'apiKey', type: 'secret', group: T('接口', 'API'), label: T('API 密钥', 'API key'),
    description: T('由 Folia 加密保存，并与当前接口来源安全绑定。本机免密服务（Ollama、LM Studio、localhost）可不填且不会附带旧密钥', 'Stored encrypted by Folia and bound to the confirmed endpoint origin') },
  { key: 'confirmKeyOrigin', type: 'boolean', group: T('接口', 'API'), label: T('确认将当前密钥用于新接口', 'Confirm using current key for new endpoint'),
    description: T('升级首次校验、切换服务商或修改接口地址后，会自动暂停携带未确认密钥的请求以防泄露；请更换新密钥（或先清空再重填），或确认当前密钥可用于该接口时点此开关完成绑定（确认后自动复位）', 'Requests pause until the saved key is confirmed for the current endpoint; replace the key (or clear and re-enter) or toggle this once to bind it'), defaultValue: false },
  { key: 'thinking', type: 'select', group: T('接口', 'API'), label: T('关闭“思考”', 'Turn reasoning off'),
    description: T('这个任务用不上思考，开着会慢很多、贵很多。“自动”按服务商选择关闭方式', 'Not needed here; "auto" picks the switch'), defaultValue: 'auto', options: [
      { value: 'auto', label: T('自动（推荐）', 'Auto (recommended)') },
      { value: 'thinking', label: T('thinking: disabled（DeepSeek、智谱、豆包）', 'thinking: disabled') },
      { value: 'enable_thinking', label: T('enable_thinking: false（通义千问、硅基流动）', 'enable_thinking: false') },
      { value: 'reasoning_effort_none', label: T('reasoning_effort: none（Command Code、OpenAI 新版）', 'reasoning_effort: none') },
      { value: 'reasoning_effort', label: T('reasoning_effort: low（OpenAI、Gemini）', 'reasoning_effort: low') },
      { value: 'none', label: T('不发送（模型本身不思考时）', 'Send nothing') },
    ] },
  { key: 'temperature', type: 'number', group: T('接口', 'API'), label: T('温度', 'Temperature'),
    description: T('越低越稳定，越高越有变化', 'Lower is steadier'), defaultValue: 0.3, min: 0, max: 1, step: 0.05 },
];

/** Under the mode picker: how it looks. */
const VISUAL_SETTINGS = [
  { key: 'fusionStyle', type: 'select', label: T('场景融合流派', 'Scene fusion style'),
    description: T('遵循“一首歌一灵魂”原则，融合花火、绘光、隐喻、镜台、雾笺五大官方视觉体系；默认按节奏与歌词为每首歌精准锁定 1~2 个专精场景', 'One-Song-One-Soul 5-scene engine; Auto curates 1–2 dedicated scenes per song'),
    defaultValue: 'auto', options: [
      { value: 'auto', label: T('智能专精导演（推荐 · 单曲 1~2 场景定调）', 'Smart Auteur Director (Recommended · 1–2 scenes per song)') },
      { value: 'hanabi', label: T('花火（欢快燃曲 · 35mm 胶片与暖金烟花）', 'Hanabi (Joyful · 35mm film & sunset firework bloom)') },
      { value: 'lumiere', label: T('绘光（空灵抒情 · 丁达尔光束与剧场拉焦）', 'Lumiere (Ethereal · Volumetric Tyndall beam & focus pull)') },
      { value: 'metaphor', label: T('隐喻（冷峻摇滚/说唱 · 瑞士海报与玄墨潮）', 'Metaphor (Dramatic · Swiss poster, draft figures & ink flood)') },
      { value: 'diorama', label: T('镜台（2.5D 史诗穿廊 · 三层透视建筑门廊）', 'Diorama (2.5D Corridor · 3-layer Z-perspective portals)') },
      { value: 'nebbia', label: T('雾笺（雨夜伤感 · 双色街灯追词与哈气白雾）', 'Nebbia (Rainy ballad · Dual streetlamp spot & breath mist)') },
    ] },
  { key: 'curationDepth', type: 'select', label: T('单曲纯粹度', 'Song curation depth'),
    description: T('“智能 1~2 场景”随歌曲主副歌张力自动选择单场景纯享或黄金双场景对比；“始终单场景纯享”全曲一镜到底极致统一', 'Auto picks Pure (1) or Gold Duet (1+1); Pure locks 1 scene for the whole song'),
    defaultValue: 'auto', options: [
      { value: 'auto', label: T('智能 1~2 场景（推荐 · 随歌曲张力选纯享或双场对比）', 'Auto 1–2 Scenes (Recommended · Pure or Gold Duet)') },
      { value: 'pure', label: T('始终单场景纯享（全曲一镜到底极致纯度）', 'Always Pure 1 Scene (One-take visual unity)') },
    ] },
  { key: 'fastStyle', type: 'select', label: T('快歌动效', 'Fast-song style'),
    description: T('快歌与高能段落的零抖动镜头引擎；慢歌与抒情段始终保持安静克制', 'Zero-jitter engine for fast passages; ballads always stay calm'),
    defaultValue: 'auto', options: [
      { value: 'auto', label: T('智能双擎（说唱快门 / 旋律流光）', 'Auto dual-engine (Rap shutter / Melody silk)') },
      { value: 'shutter', label: T('快门蒙太奇（刀刻急停 · 印刷海报）', 'Montage Shutter (Crisp snap · Editorial poster)') },
      { value: 'silk', label: T('流光宽银幕（丝绸推镜 · 琥珀追光）', 'Anamorphic Silk (Liquid dolly · Amber backlight)') },
    ] },
  { key: 'motion', type: 'number', label: T('动感', 'Motion'), description: T('字的起伏、镜头呼吸和鼓点反应的幅度', 'How much text and camera move'), defaultValue: 1, min: 0.3, max: 1.6, step: 0.05 },
  { key: 'particles', type: 'number', label: T('粒子密度', 'Particle density'), description: T('雨、雪、光点、火花的多少；0 为不显示', 'How many particles; 0 hides them'), defaultValue: 1, min: 0, max: 1.5, step: 0.05 },
  { key: 'fontScale', type: 'number', label: T('字号', 'Text size'), defaultValue: 1, min: 0.7, max: 1.5, step: 0.05 },
  { key: 'typeface', type: 'select', label: T('字体', 'Typeface'), defaultValue: 'theme', options: [
    { value: 'theme', label: T('跟随主题', 'Theme font') },
    { value: 'serif', label: T('宋体（衬线）', 'Serif') },
    { value: 'sans', label: T('黑体（无衬线）', 'Sans') },
  ] },
  { key: 'ornaments', type: 'boolean', label: T('版式装饰', 'Ornaments'), description: T('线描徽章、网格、五线谱和辅助线', 'Line-art emblems, grids, staves and guides'), defaultValue: true },
  { key: 'grain', type: 'boolean', label: T('胶片颗粒', 'Film grain'), defaultValue: true },
  { key: 'quality', type: 'select', label: T('画质', 'Quality'), description: T('“自动”在电脑吃力时自动减少粒子；“省电”限制在 30 帧', '"Auto" thins particles under load; "Eco" caps at 30 fps'), defaultValue: 'auto', options: [
    { value: 'auto', label: T('自动', 'Auto') },
    { value: 'high', label: T('高', 'High') },
    { value: 'eco', label: T('省电', 'Eco') },
  ] },
  { key: 'showDirector', type: 'boolean', label: T('显示导演信息', 'Show director info'), description: T('在左下角显示 AI 对这首歌的判断、当前版式和性能', 'Shows the reading, the scene and the frame cost'), defaultValue: false },
];

export default async function activate(folium) {
  const hostFolium = folium.host?.folium;
  if ((hostFolium?.major ?? 1) < 2 && (hostFolium?.minor ?? 0) < 7) {
    folium.log.warn('花笺需要 Folium 1.7（Folia 0.7.22 起）才能使用 AI 导演；动画仍可用本地导演运行');
  }

  const section = folium.registries.settingsSections.register({
    id: 'main',
    label: T('花笺', 'Huajian'),
    description: T('AI 导演：选服务商、填模型名和 API 密钥，然后运行命令“花笺：测试 AI 连接”', 'Pick a provider, model and key, then run "Huajian: test AI connection"'),
    settings: SECTION_SETTINGS,
  });
  const config = () => {
    const values = section.settings.get();
    return {
      ai: values.ai !== false,
      prefetch: values.prefetch !== false,
      provider: String(values.provider ?? 'custom'),
      baseUrl: String(values.baseUrl ?? '').trim(),
      model: String(values.model ?? '').trim(),
      thinking: String(values.thinking ?? 'auto'),
      temperature: Number(values.temperature ?? 0.3),
    };
  };

  const store = createStore(folium.storage, folium.log, { readOnly: folium.env?.context !== 'main' });
  const director = createDirector({ folium, store, getConfig: config });

  folium.registries.visualizers.register({
    id: 'stage',
    label: T('花笺', 'Huajian'),
    order: 420,
    settings: VISUAL_SETTINGS,
    mount: (container, ctx) => mountStage({ folium, container, ctx, director }),
  });

  const command = (id, zh, en, run, keywords = []) => folium.registries.commands.register({
    id,
    label: T(zh, en),
    keywords: ['花笺', 'huajian', '歌词动画', ...keywords],
    run,
  });
  const disposeControlPlane = wireAiControlPlane({ folium, section, getConfig: config, director, command });

  // Developer builds only (node dev/build.mjs --dev): the release has no evaluator.
  const evaluator = createEvaluator?.({ folium, store, director }) ?? null;
  if (evaluator) {
    command('evaluate', '花笺（开发）：运行评测集', 'Huajian (dev): run the evaluation set', () => evaluator.evaluate(), ['评测', 'eval']);
    command('evaluate-force', '花笺（开发）：重新问 AI 并运行评测集', 'Huajian (dev): re-ask the AI and evaluate', () => evaluator.evaluate({ force: true }), ['评测', 'eval']);
  }

  return () => disposeControlPlane();
}
