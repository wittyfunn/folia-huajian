// Shots: every sung line is a shot with its own layout, motion, camera,
// transition and decorations (the recipe comes from plan.mjs). A shot is built
// shortly before it appears and posed every frame as a pure function of song
// time: characters enter, are sung and leave by the motions in kinetic.mjs,
// the shot's container carries its camera move and transitions, and its
// decorations draw themselves on and off.
//
// Shots overlap during transitions; each has its own container, so a whip,
// a push-through or a dissolve is just two containers moving at once.

import * as PIXI from './vendor/pixi.min.mjs';
import { charTimings, wideShare } from './lyrics.mjs';
import { GLOW_RES, createGlyphAtlas, createLabelTexture, createRainWashTexture, createRazorBladeTexture } from './textures.mjs';
import { drawEmblem } from './emblems.mjs';
import { MOVING_KINDS, PAGES, layoutShot } from './layouts.mjs';
import { ENTER, EXIT, SING, blank, computeGlyphOpticalState, computePieceMotion, computeShotCameraPose, fitStagger, glowDensityScaleFor, isShutterShot, isSilkShot, isSnapLockIn, poolsFor, ranks, resetTransform, revealDurationFor, worldEdgeMask } from './kinetic.mjs';
import { hash01, hashString } from './random.mjs';
import { bump, clamp, easeInCubic, easeInOutCubic, easeOutCubic, easeOutExpo, easeOutQuart, easeSeptic, easeShutter, easeSwing, lerp, progress, shimmerWave, silkOut, smootherstep, smoothstep, softReveal } from './motion.mjs';
import { CONTAINER_OWNED_OUTS, DIORAMA_FOCAL, OUT_DURATION_BY_KIND, projectDiorama25D, resolveMetaphorFigureAnchor, sampleFloodCrestAlpha, sampleFloodWaveAlpha } from './fusion.mjs';
import { SCENE_PROFILES } from './curator.mjs';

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

export const createShots = (env) => {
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
