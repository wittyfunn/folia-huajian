// Line-art emblems drawn as delicate watermark figures behind a shot's main
// word, after the geometric figures of Folia's 商籁 (sonnet): dials, orbits,
// hexagons, a radar, a viewfinder, moon phases, a mandala, a constellation.
// Refined to crisp hairline weights (0.8–1.8 px) so they frame the typography
// without ever competing with it.

import { hash01 } from './random.mjs';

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

export const EMBLEM_NAMES = Object.keys(EMBLEMS);
/** The quiet ones, for a sad song: no sweep, no crosshair. */
export const QUIET_EMBLEMS = ['orbits', 'phases', 'flower', 'dial', 'petals', 'constellation'];
/** Thematic groups so the director can match line-art emblems to the song's imagery. */
export const EMBLEM_MOTIFS = {
  celestial: ['phases', 'constellation', 'planet', 'orbits'],
  botanical: ['petals', 'flower', 'orbits', 'dial'],
  geometric: ['dial', 'diamond', 'hexagon', 'atom'],
  editorial: ['viewfinder', 'radar', 'dial', 'diamond'],
};

/**
 * Candidate emblems for a motif & optional scene-allowed motif whitelist;
 * a calm song (or Nebbia) always stays strictly within QUIET_EMBLEMS.
 */
export const emblemsForMotif = (motif, calm = false, allowedMotifs = null) => {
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
export const drawEmblem = (name, g, r, seed = 1) => {
  (EMBLEMS[name] ?? EMBLEMS.dial)(g, r, seed);
  return g;
};
