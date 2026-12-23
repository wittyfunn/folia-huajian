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

import { WIDE } from './lyrics.mjs';
import { hash01 } from './random.mjs';
import { clamp } from './motion.mjs';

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
export const clearMeasureCache = () => {
  widthCache.clear();
};

/* Phrases of a line: runs between spaces; a long CJK run is cut again at word boundaries. */
export const phrasesOf = (chars, segments, maxPieces = 4) => {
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
export const layoutShot = ({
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
export const WORD_KINDS = ['orbit', 'ribbon', 'column', 'scatter', 'impact', 'tableau', 'stairs', 'split', 'drop', 'rhythm', 'lyric', 'cloud', 'shards', 'couplet'];
/** Word kinds whose pieces move on their own (流光, 云阶, 心象): see shots.mjs. */
export const MOVING_KINDS = ['lyric', 'cloud', 'shards'];
export const LAYOUTS = ['center', 'centerBig', 'stack', 'split', 'hero', 'type', 'page', 'vertical', 'world', ...WORD_KINDS];
/** Layouts that set a whole paragraph in one shot. */
export const PAGES = ['page', 'vertical', 'world'];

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
export const pageStyleOf = (variant) => ['margin', 'zigzag', 'steps'][Math.floor(variant * 3) % 3];
