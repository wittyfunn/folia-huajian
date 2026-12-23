// Lyric analysis shared by the planner and the stage: which lines are credits or
// pure-music placeholders, which belong to the chorus, duet singer roles, ruby
// annotations, syllable-accurate character timings, and paragraph structure.
//
// Paragraphs follow the rules Folia's own paragraph analysis uses: split where
// the gap between lines is well above the song's usual gap (median × 2.5,
// clamped to 1.25–3.5 s) or where the source's song part changes; a paragraph
// longer than 6 lines or 18 s is split again at its largest gap.

import { clamp } from './motion.mjs';

const CREDIT_PATTERN = /^\s*(作词|作曲|编曲|词|曲|制作人|监制|出品|发行|混音|母带|录音|和声|和音|配唱|吉他|贝斯|鼓|键盘|弦乐|钢琴|企划|统筹|文案|封面|视觉|录音棚|混音室|OP|SP|ISRC|Lyrics?|Lyricist|Composer|Compose[rd]?|Arrange[rd]?|Arrangement|Producer|Produced|Mix(?:ed|ing)?|Master(?:ed|ing)?|Vocal)\s*(by)?\s*[:：]/i;
const NOTICE_PATTERN = /(未经|著作权|版权所有|享有本翻译作品|TME|QQ音乐|网易云音乐|酷狗)/;
const PURE_MUSIC_PATTERN = /^(?:[此本](?:首)?(?:歌曲|曲目|作品|乐曲|曲)?[为是]?)?(?:(?:没有|无)(?:填词|歌词)的)?[纯純]音[乐樂](?:敬?[请請][您你]?欣[赏賞])?$|^instrumental$/i;
const GROUP_AGENT_PATTERN = /^(?:all|both|chorus|group|choir|ensemble|duet|v1000|v2000)$/i;
export const WIDE = /[ᄀ-ᇿ⺀-鿿가-힯豈-﫿︰-﹏＀-￯]/u;
const SPACE = /\s/u;
const LIFT_PUNCT = /[!?！？…]/g;

const MAX_LINES = 6;
const MAX_SPAN_SEC = 18;

/** Per-song key: `source:id`, or `title|artist` when there is no id (Folium's advice). */
export const songKeyOf = (song) => {
  if (!song) return null;
  if (song.id) return `${song.source ?? 'unknown'}:${song.id}`;
  if (song.title) return `t:${song.title}|${song.artist ?? ''}`;
  return null;
};

export const normalizeText = (text) => String(text ?? '').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
export const isCredit = (text) => CREDIT_PATTERN.test(text) || NOTICE_PATTERN.test(text);
export const isPureMusicLine = (text) => PURE_MUSIC_PATTERN.test(normalizeText(text));

/** Share of wide (CJK) characters among the visible ones. */
export const wideShare = (text) => {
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
export const charTimings = (line) => {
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
export const lineRubies = (line) => {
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
export const analyzeLyrics = (lines, { isPureMusicText = null } = {}) => {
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
export const lyricFingerprint = (analysis) => {
  let h = 2166136261 >>> 0;
  for (const item of analysis.sung) {
    for (const char of normalizeText(item.text)) {
      h ^= char.codePointAt(0);
      h = Math.imul(h, 16777619) >>> 0;
    }
  }
  return `${analysis.paragraphs.length}:${h.toString(36)}`;
};
