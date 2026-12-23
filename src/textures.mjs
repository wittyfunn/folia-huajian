// Everything 花笺 draws is made on canvases here, once, then moved and faded as
// sprites: no per-frame drawing. Glyphs are rendered white and tinted on the
// GPU, so a theme change needs no redraw.

import * as PIXI from './vendor/pixi.min.mjs';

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
export const createParticleAtlas = () => {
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
export const createRadialTexture = (inner, outer) => {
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
export const createGrainTexture = () => {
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
export const createLightBladeTexture = () => {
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
export const createBokehOrbTexture = () => {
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
export const GLOW_RES = 0.5;

/**
 * Glyph atlas for a set of characters: a sharp white copy of each at full resolution, and a glowing
 * copy on a small separate sheet (scale its sprites by 1 / GLOW_RES). `font(px)` gives a CSS font.
 * The glow sheet is drawn by a separate call, `buildGlow()`, so the two can land in different frames.
 * Returns `{ get(char) -> { sharp, glow, width }, sharpSource, buildGlow() -> glowSource, destroy }`.
 */
export const createGlyphAtlas = (chars, { font, size, dpr, glow = 0.22 }) => {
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
  const gPad = Math.ceil(blur * 1.65 + 3);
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
export const createLabelTexture = (text, { font, size, dpr, letterSpacing = 0, vertical = false }) => {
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
