// Colour parsing, mixing and film-palette sanitization, in 0..1 RGB.

import { clamp, lerp } from './motion.mjs';

let probe = null;
const cache = new Map();
const probeContext = () => {
  if (!probe && typeof document !== 'undefined') probe = document.createElement('canvas').getContext('2d');
  return probe;
};

export const parseColor = (css, fallback = '#ffffff') => {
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
export const toNumber = ({ r, g, b }) => (byte(r) << 16) | (byte(g) << 8) | byte(b);
export const toCss = (c, alpha = 1) => `rgba(${byte(c.r)}, ${byte(c.g)}, ${byte(c.b)}, ${clamp(alpha)})`;
export const toHex = (c) => `#${toNumber(c).toString(16).padStart(6, '0')}`;
export const mix = (a, b, t) => ({ r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t) });

export const luminance = ({ r, g, b }) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export const desaturate = (c, amount) => {
  const grey = luminance(c);
  return mix(c, { r: grey, g: grey, b: grey }, amount);
};

export const toHsl = ({ r, g, b }) => {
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
export const sanitizePalette = (list, mood = { valence: 0.5, energy: 0.5 }, gamut = null) => {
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

export const WHITE = { r: 1, g: 1, b: 1 };
export const BLACK = { r: 0, g: 0, b: 0 };
