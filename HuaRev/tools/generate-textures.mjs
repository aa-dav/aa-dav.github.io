#!/usr/bin/env node
/**
 * HuaRev procedural texture pack generator.
 *
 * Generates 40 seamless 64x64 RGBA textures and a manifest for the
 * WebGL2 texture array. Node.js built-ins only, no third-party libraries.
 *
 * Usage:
 *   node tools/generate-textures.mjs
 *   node tools/generate-textures.mjs --preview out.png
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'data', 'textures');
const SIZE = 64;
const TAU = Math.PI * 2;

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const mod = (n, m) => ((n % m) + m) % m;

function hash2(x, y, seed = 0) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function noise2(x, y, period, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);

  const x0 = mod(ix, period);
  const y0 = mod(iy, period);
  const x1 = mod(ix + 1, period);
  const y1 = mod(iy + 1, period);

  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);

  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
}

function fbm(u, v, basePeriod, octaves, seed = 0, gain = 0.5) {
  let sum = 0;
  let norm = 0;
  let amp = 1;
  for (let o = 0; o < octaves; o++) {
    const p = basePeriod * 2 ** o;
    sum += amp * noise2(u * p, v * p, p, seed + o * 101);
    norm += amp;
    amp *= gain;
  }
  return sum / norm;
}

function flecks(x, y, density, seed, threshold = 0.92) {
  const h = hash2(x, y, seed);
  if (h > 1 - density) return hash2(y, x, seed + 19) > threshold ? 1 : -1;
  return 0;
}

function grain(x, y, seed) {
  return hash2(x, y, seed) - 0.5;
}

function bumpShade(base, amount) {
  return base.map((c) => clamp255(c * amount));
}

const smoothstep = (edge0, edge1, value) => {
  const t = clamp((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

const shade = (color, amount) => [color[0] * amount, color[1] * amount, color[2] * amount];

function inRect(x, y, x0, y0, width, height) {
  return x >= x0 && x < x0 + width && y >= y0 && y < y0 + height;
}

function makeCanvas(fn) {
  const rgba = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const color = fn(x, y);
      const i = (y * SIZE + x) * 4;
      rgba[i] = clamp255(color[0]);
      rgba[i + 1] = clamp255(color[1]);
      rgba[i + 2] = clamp255(color[2]);
      rgba[i + 3] = color[3] === undefined ? 255 : clamp255(color[3]);
    }
  }
  return rgba;
}

/* ------------------------------------------------------------------ */
/* Materials                                                           */
/* ------------------------------------------------------------------ */

function redBrick(x, y) {
  const row = Math.floor(y / 8);
  const offset = (row % 2) * 8;
  const bx = mod(x + offset, 16);
  const by = y % 8;
  const brickId = row * 4 + Math.floor(mod(x + offset, 64) / 16) + row * 3;
  const mortar = by < 2 || bx < 2;

  if (mortar) {
    const n = fbm(x / SIZE, y / SIZE, 8, 3, 31);
    const g = grain(x, y, 3);
    const c = 100 + n * 28 + g * 14;
    return [c * 1.03, c * 0.98, c * 0.91];
  }

  const tone = hash2(brickId, row, 77);
  const grainN = fbm(x / SIZE, y / SIZE, 16, 3, 5);
  const g = grain(x, y, 9);
  let r = 137 + tone * 30 + grainN * 24 + g * 16;
  let gc = 53 + tone * 19 + grainN * 16 + g * 12;
  let b = 41 + tone * 14 + grainN * 12 + g * 10;

  // Handmade bevel: light on the top/left, dark at the bottom.
  if (by === 2 || bx === 2) {
    r += 18;
    gc += 10;
    b += 7;
  }
  if (by === 7 || bx === 15) {
    r *= 0.72;
    gc *= 0.72;
    b *= 0.72;
  }

  // Sparse lime/chip speckles.
  const f = flecks(x, y, 0.035, 12, 0.8);
  if (f > 0) {
    r += 28;
    gc += 26;
    b += 22;
  } else if (f < 0) {
    r -= 25;
    gc -= 18;
    b -= 15;
  }

  return [r, gc, b];
}

function grayBrick(x, y) {
  const row = Math.floor(y / 8);
  const offset = (row % 2) * 8;
  const bx = mod(x + offset, 16);
  const by = y % 8;
  const brickId = row * 5 + Math.floor(mod(x + offset, 64) / 16);
  const mortar = by < 2 || bx < 2;

  if (mortar) {
    const n = fbm(x / SIZE, y / SIZE, 8, 3, 91);
    const c = 82 + n * 30;
    return [c * 0.96, c, c * 0.93];
  }

  const tone = hash2(brickId, row, 42);
  const n = fbm(x / SIZE, y / SIZE, 16, 3, 55);
  const g = grain(x, y, 23);
  let r = 118 + tone * 44 + n * 32 + g * 13;
  let gc = 119 + tone * 43 + n * 32 + g * 13;
  let b = 116 + tone * 40 + n * 30 + g * 12;

  if (by === 2 || bx === 2) {
    r += 20;
    gc += 20;
    b += 20;
  }
  if (by === 7 || bx === 15) {
    r *= 0.72;
    gc *= 0.72;
    b *= 0.72;
  }

  const f = flecks(x, y, 0.025, 60, 0.75);
  if (f > 0) {
    r += 25;
    gc += 25;
    b += 24;
  } else if (f < 0) {
    r -= 30;
    gc -= 30;
    b -= 29;
  }

  return [r, gc, b];
}

function concrete(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const broad = fbm(u, v, 4, 4, 17);
  const fine = fbm(u, v, 24, 3, 18);
  const pores = noise2(u * 40, v * 40, 40, 44);
  let c = 118 + broad * 30 + fine * 17 - 8;
  let r = c * 1.01;
  let g = c;
  let b = c * 0.96;

  // A couple of wandering hairline cracks, wrapped at the edges.
  const crackField = Math.abs(fbm(u, v, 3, 4, 81) - 0.5);
  if (crackField < 0.009) {
    const d = 1 - crackField / 0.009;
    r -= 42 * d;
    g -= 40 * d;
    b -= 36 * d;
  }

  // Form-tie holes and a faint panel seam.
  const seam = Math.abs(mod(x + 8, 32) - 0.5);
  if (seam < 1.1) {
    r *= 0.93;
    g *= 0.93;
    b *= 0.93;
  }
  const holeX = mod(x + 4, 32) - 16;
  const holeY = mod(y + 4, 32) - 16;
  const holeD = Math.hypot(holeX, holeY);
  if (holeD < 1.6) {
    const d = 1 - holeD / 1.6;
    r -= 45 * d;
    g -= 44 * d;
    b -= 41 * d;
  }

  if (pores > 0.82) {
    const d = (pores - 0.82) / 0.18;
    r -= 28 * d;
    g -= 27 * d;
    b -= 25 * d;
  }

  return [r, g, b];
}

function rustMetal(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const rust = fbm(u, v, 5, 4, 201);
  const rustFine = fbm(u, v, 20, 2, 202);
  const grainN = grain(x, y, 203);

  let r = 66 + grainN * 10;
  let g = 67 + grainN * 10;
  let b = 65 + grainN * 9;

  const rustMask = clamp((rust * 0.75 + rustFine * 0.35 - 0.52) * 4.8);
  if (rustMask > 0) {
    const rustColor = [
      119 + rustFine * 65,
      56 + rustFine * 38,
      24 + rustFine * 18,
    ];
    [r, g, b] = mix([r, g, b], rustColor, rustMask);
  }

  // Dark vertical panel seams and edge grime.
  const panel = mod(x + 16, 32);
  if (panel < 1) {
    r *= 0.55;
    g *= 0.55;
    b *= 0.55;
  }
  if (panel === 1) {
    r += 18;
    g += 18;
    b += 16;
  }

  // Rivet heads.
  const rx = mod(x + 8, 32);
  const ry = mod(y + 8, 32);
  const rd = Math.hypot(rx - 6, ry - 6);
  if (rd < 3.0) {
    const d = 1 - rd / 3.0;
    const light = rd < 1.35 ? 1 : -1;
    r += 38 * d * light;
    g += 37 * d * light;
    b += 34 * d * light;
    if (light < 0) {
      r -= 22;
      g -= 22;
      b -= 21;
    }
  }

  // Vertical rust streaks.
  const streak = noise2(u * 12, v * 2, 12, 204);
  if (streak > 0.76) {
    const d = (streak - 0.76) / 0.24;
    r += 38 * d;
    g += 13 * d;
    b += 4 * d;
  }

  return [r, g, b];
}

function woodPlanks(x, y) {
  const plank = Math.floor(y / 16);
  const py = y % 16;
  const u = x / SIZE;
  const v = y / SIZE;
  const boardTone = hash2(plank, 0, 301);

  if (py < 2) {
    const n = fbm(u, v, 8, 2, 302);
    const c = 47 + n * 18;
    return [c * 1.04, c * 0.86, c * 0.58];
  }

  const grainWarp = fbm(u, v, 4, 3, 303 + plank) * 3.2;
  const grainLine = Math.sin((py / 16) * Math.PI * 9 + grainWarp + boardTone * 10);
  const fine = fbm(u, v, 24, 2, 304 + plank) - 0.5;
  const streak = fbm(u, v, 12, 3, 305 + plank) - 0.5;
  const knotField = noise2(u * 8, v * 3, 8, 306 + plank);

  let base = [
    109 + boardTone * 36,
    74 + boardTone * 25,
    43 + boardTone * 15,
  ];

  base[0] += grainLine * 8 + fine * 20 + streak * 12;
  base[1] += grainLine * 5 + fine * 13 + streak * 8;
  base[2] += grainLine * 3 + fine * 8 + streak * 5;

  if (knotField > 0.82) {
    const d = (knotField - 0.82) / 0.18;
    base[0] -= 35 * d;
    base[1] -= 24 * d;
    base[2] -= 14 * d;
  }

  if (py === 2) {
    base[0] += 14;
    base[1] += 10;
    base[2] += 6;
  }
  if (py === 15) {
    base[0] *= 0.74;
    base[1] *= 0.74;
    base[2] *= 0.74;
  }

  // Nails near the board ends.
  const nailY = py < 6 ? 4 : py > 10 ? 12 : -1;
  if (nailY >= 0 && (Math.abs(mod(x + 4, 64) - 6) < 1.2 || Math.abs(mod(x + 4, 64) - 58) < 1.2) && Math.abs(py - nailY) < 1.4) {
    base = [45, 42, 37];
  }

  return base;
}

function water(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 6, 4, 401);
  const n2 = fbm(u, v, 18, 3, 402);

  let wave = 0;
  wave += Math.sin(TAU * (3 * u + 2 * v) + 0.8);
  wave += 0.65 * Math.sin(TAU * (5 * u - 3 * v) + 2.1);
  wave += 0.42 * Math.sin(TAU * (2 * u + 6 * v) + 4.7);
  wave += 0.3 * Math.sin(TAU * (7 * u + 4 * v) + 1.3);
  wave /= 2.37;

  const depth = 0.5 + 0.5 * wave;
  let r = lerp(18, 46, depth) + n * 8;
  let g = lerp(57, 104, depth) + n * 12;
  let b = lerp(83, 129, depth) + n2 * 13;

  // Foamy crests.
  const crest = clamp((wave - 0.48) * 4.2) * (0.35 + n2 * 0.9);
  r += crest * 105;
  g += crest * 116;
  b += crest * 108;

  // Fine caustic sparkle.
  const spark = hash2(x, y, 403);
  if (spark > 0.988) {
    r += 80;
    g += 90;
    b += 85;
  }

  return [r, g, b];
}

function grass(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 4, 501);
  const fine = fbm(u, v, 28, 3, 502);
  const clump = fbm(u, v, 4, 3, 503);

  let r = 35 + n * 25 + fine * 18 + clump * 12;
  let g = 68 + n * 52 + fine * 26 + clump * 19;
  let b = 27 + n * 13 + fine * 12 + clump * 8;

  // Directional blades, still periodic across the tile.
  const blade = Math.sin(TAU * (u * 18 + v * 2) + fbm(u, v, 12, 2, 504) * 7);
  if (blade > 0.72) {
    const d = (blade - 0.72) / 0.28;
    r += 22 * d;
    g += 48 * d;
    b += 12 * d;
  } else if (blade < -0.86) {
    r -= 14;
    g -= 21;
    b -= 8;
  }

  const f = flecks(x, y, 0.035, 505, 0.7);
  if (f > 0) {
    r += 20;
    g += 34;
    b += 10;
  } else if (f < 0) {
    r -= 12;
    g -= 22;
    b -= 8;
  }

  return [r, g, b];
}

function asphalt(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 4, 601);
  const fine = fbm(u, v, 30, 3, 602);
  const g = grain(x, y, 603);

  let c = 39 + n * 18 + fine * 13 + g * 10;
  let r = c * 1.01;
  let gg = c * 1.0;
  let b = c * 0.97;

  // Aggregate stones.
  const stone = hash2(x, y, 604);
  if (stone > 0.955) {
    const d = (stone - 0.955) / 0.045;
    const tone = hash2(y, x, 605);
    r += (20 + tone * 45) * d;
    gg += (19 + tone * 42) * d;
    b += (17 + tone * 38) * d;
  } else if (stone < 0.045) {
    r -= 15;
    gg -= 15;
    b -= 14;
  }

  // Subtle tar repair line.
  const repair = Math.abs(mod(y + 3, 64) - 26);
  if (repair < 1.1) {
    const d = 1 - repair / 1.1;
    r -= 13 * d;
    gg -= 13 * d;
    b -= 12 * d;
  }

  return [r, gg, b];
}

/* ------------------------------------------------------------------ */
/* House walls                                                         */
/* ------------------------------------------------------------------ */

function whiteBrick(x, y) {
  const row = Math.floor(y / 8);
  const offset = (row % 2) * 8;
  const bx = mod(x + offset, 16);
  const by = y % 8;
  const brickId = row * 7 + Math.floor(mod(x + offset, SIZE) / 16);
  const u = x / SIZE;
  const v = y / SIZE;

  if (by < 2 || bx < 2) {
    const n = fbm(u, v, 8, 3, 701);
    const c = 158 + n * 30 + grain(x, y, 702) * 12;
    return [c * 1.01, c * 0.99, c * 0.93];
  }

  const tone = hash2(brickId, row, 703);
  const n = fbm(u, v, 16, 3, 704);
  const g = grain(x, y, 705);
  let r = 202 + tone * 30 + n * 20 + g * 12;
  let gc = 196 + tone * 28 + n * 20 + g * 12;
  let b = 178 + tone * 24 + n * 18 + g * 11;

  if (by === 2 || bx === 2) {
    r += 13;
    gc += 12;
    b += 10;
  }
  if (by === 7 || bx === 15) {
    r *= 0.82;
    gc *= 0.82;
    b *= 0.82;
  }

  const f = flecks(x, y, 0.025, 706, 0.8);
  if (f > 0) {
    r += 18;
    gc += 17;
    b += 15;
  } else if (f < 0) {
    r -= 30;
    gc -= 28;
    b -= 25;
  }

  return [r, gc, b];
}

function plasterWall(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const broad = fbm(u, v, 4, 4, 711);
  const mid = fbm(u, v, 12, 3, 712);
  const fine = fbm(u, v, 28, 2, 713);

  let c = 176 + broad * 28 + mid * 16 + fine * 10;
  let r = c * 1.06;
  let g = c;
  let b = c * 0.86;

  // Damp stains.
  const stain = fbm(u, v, 3, 3, 714);
  if (stain > 0.62) {
    const d = smoothstep(0.62, 0.86, stain);
    r *= 1 - 0.13 * d;
    g *= 1 - 0.14 * d;
    b *= 1 - 0.17 * d;
  }

  // Hairline crack.
  const crack = Math.abs(fbm(u, v, 4, 4, 715) - 0.5);
  if (crack < 0.006) {
    const d = 1 - crack / 0.006;
    r -= 42 * d;
    g -= 41 * d;
    b -= 37 * d;
  }

  const f = flecks(x, y, 0.02, 716, 0.7);
  if (f > 0) {
    r += 14;
    g += 13;
    b += 11;
  } else if (f < 0) {
    r -= 16;
    g -= 15;
    b -= 13;
  }

  return [r, g, b];
}

function woodSiding(x, y) {
  const boardH = 8;
  const board = Math.floor(y / boardH);
  const py = y % boardH;
  const u = x / SIZE;
  const v = y / SIZE;
  const tone = hash2(board, 3, 721);
  const warp = fbm(u, v, 4, 2, 722 + board) * 4;
  const grainLine = Math.sin((py / boardH) * Math.PI * 5 + warp + tone * 8);
  const fine = fbm(u, v, 24, 2, 723 + board) - 0.5;

  let r = 138 + tone * 32 + grainLine * 7 + fine * 16;
  let g = 96 + tone * 23 + grainLine * 5 + fine * 11;
  let b = 58 + tone * 15 + grainLine * 3 + fine * 7;

  if (py === 0) {
    r += 16;
    g += 11;
    b += 7;
  }
  if (py >= boardH - 2) {
    r *= 0.68;
    g *= 0.68;
    b *= 0.68;
  } else if (py === boardH - 3) {
    r *= 0.87;
    g *= 0.87;
    b *= 0.87;
  }

  // Nails at the board ends.
  const nx = mod(x, 32);
  if (py === 4 && (Math.abs(nx - 4) < 1.2 || Math.abs(nx - 28) < 1.2)) {
    r = 62;
    g = 52;
    b = 44;
  }

  return [r, g, b];
}

function panelFacade(x, y) {
  const px = mod(x, 32);
  const py = mod(y, 32);
  const panelId = Math.floor(x / 32) + Math.floor(y / 32) * 2;
  const tone = hash2(panelId, 9, 731);
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 3, 732);
  const g = grain(x, y, 733);

  let c = 118 + tone * 18 + n * 18 + g * 8;
  let r = c * 1.02;
  let gc = c;
  let b = c * 0.95;

  const seam = px < 2 || py < 2;
  if (seam) {
    r *= 0.62;
    gc *= 0.62;
    b *= 0.62;
  } else if (px < 4 || py < 4) {
    r += 12;
    gc += 12;
    b += 11;
  }

  // Grime running down the panels.
  const grime = fbm(u, v, 6, 4, 734);
  if (grime > 0.64) {
    const d = smoothstep(0.64, 0.9, grime);
    r -= 20 * d;
    gc -= 20 * d;
    b -= 18 * d;
  }

  return [r, gc, b];
}

function wallpaperStripe(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 741);
  const g = grain(x, y, 742);
  const sx = mod(x, 16);

  let color = sx < 4 ? [116, 104, 74] : [199, 188, 159];

  // Small damask diamond on the wide stripes.
  const dx = mod(x, 16) - 10;
  const dy = mod(y, 16) - 8;
  if (sx >= 4 && Math.abs(dx) + Math.abs(dy) < 2.4) {
    color = [172, 156, 116];
  }

  color = color.map((c) => c + n * 18 - 6 + g * 8);

  // Paper seams.
  if (mod(x, 32) < 1) color = shade(color, 0.82);
  return color;
}

function wallpaperFloral(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 751);
  let color = [166 + n * 16, 154 + n * 15, 130 + n * 13];

  const gx = mod(x, 32) - 16;
  const gy = mod(y, 32) - 16;

  // Stem below each bloom.
  if (Math.abs(gx) < 1.1 && gy > 2 && gy < 15) {
    color = mix(color, [96, 116, 74], 0.75);
  }

  // Leaves.
  const lx = gx - 8;
  const ly = gy - 10;
  const leaf = ((lx * 0.8 + ly * 0.6) ** 2) / 30 + ((ly * 0.8 - lx * 0.6) ** 2) / 9;
  const lx2 = gx + 8;
  const leaf2 = ((lx2 * 0.8 - ly * 0.6) ** 2) / 30 + ((ly * 0.8 + lx2 * 0.6) ** 2) / 9;
  if (leaf < 1 || leaf2 < 1) color = mix(color, [104, 124, 78], 0.85);

  // Five-petal bloom with a gold center.
  const d = Math.hypot(gx, gy);
  const petal = 5.4 + Math.cos(Math.atan2(gy, gx) * 5) * 1.6;
  if (d < petal) {
    const edge = smoothstep(petal, petal - 2.2, d);
    color = mix(color, [168, 78, 88], 0.55 + edge * 0.35);
  }
  if (d < 2.1) color = mix(color, [214, 178, 96], 0.9);

  const stain = fbm(u, v, 4, 3, 752);
  if (stain > 0.64) color = shade(color, 1 - (stain - 0.64) * 0.28);

  const g = grain(x, y, 753);
  return color.map((c) => c + g * 8);
}

function stoneWall(x, y) {
  const cellW = 32;
  const cellH = 16;
  const row = Math.floor(y / cellH);
  const offset = (row % 2) * (cellW / 2);
  const bx = mod(x + offset, cellW);
  const by = y % cellH;
  const cell = row * 5 + Math.floor(mod(x + offset, SIZE) / cellW);
  const u = x / SIZE;
  const v = y / SIZE;

  if (bx < 2 || by < 2) {
    const n = fbm(u, v, 12, 3, 761);
    const c = 52 + n * 22 + grain(x, y, 762) * 10;
    return [c * 1.02, c, c * 0.94];
  }

  const tone = hash2(cell, row, 763);
  const n = fbm(u, v, 14, 3, 764);
  const g = grain(x, y, 765);
  let r = 104 + tone * 54 + n * 30 + g * 14;
  let gc = 99 + tone * 48 + n * 28 + g * 13;
  let b = 90 + tone * 40 + n * 24 + g * 12;

  if (bx === 2 || by === 2) {
    r += 16;
    gc += 15;
    b += 13;
  }
  if (bx === cellW - 1 || by === cellH - 1) {
    r *= 0.74;
    gc *= 0.74;
    b *= 0.74;
  }

  // Lichen in the joints.
  const moss = fbm(u, v, 6, 3, 766);
  if (moss > 0.68 && (bx < 5 || by < 5)) {
    const d = smoothstep(0.68, 0.9, moss);
    r = lerp(r, 68, d * 0.7);
    gc = lerp(gc, 92, d * 0.7);
    b = lerp(b, 46, d * 0.7);
  }

  const f = flecks(x, y, 0.03, 767, 0.8);
  if (f > 0) {
    r += 22;
    gc += 21;
    b += 19;
  } else if (f < 0) {
    r -= 26;
    gc -= 24;
    b -= 21;
  }

  return [r, gc, b];
}

/* ------------------------------------------------------------------ */
/* Windows and doors                                                   */
/* ------------------------------------------------------------------ */

function windowPane(x, y, lit) {
  const u = x / SIZE;
  const v = y / SIZE;
  const frameOuter = 6;
  const frameInner = 10;
  const x0 = frameOuter;
  const y0 = frameOuter;
  const x1 = SIZE - frameOuter - 1;
  const y1 = SIZE - frameOuter - 1;

  const n = fbm(u, v, 10, 3, lit ? 781 : 771);
  let wall = [124 + n * 22, 118 + n * 21, 106 + n * 19];
  const outsideX = Math.max(0, x0 - x, x - x1);
  const outsideY = Math.max(0, y0 - y, y - y1);
  const distance = Math.max(outsideX, outsideY);

  if (distance > 0) {
    if (distance < 4) wall = shade(wall, 0.78 + distance * 0.05);
    if (lit && distance < 7) {
      const glow = (1 - distance / 7) * 0.5;
      wall = [wall[0] + 52 * glow, wall[1] + 30 * glow, wall[2] + 8 * glow];
    }
    return wall;
  }

  const inFrame = x < frameInner || x > SIZE - frameInner - 1 || y < frameInner || y > SIZE - frameInner - 1;
  if (inFrame) {
    const g = grain(x, y, lit ? 782 : 772);
    let c = lit ? 56 : 68;
    if (x === frameInner || y === frameInner) c += 26;
    if (x === SIZE - frameInner - 1 || y === SIZE - frameInner - 1) c -= 20;
    if (y > SIZE - frameInner - 1) {
      c = lit ? 70 : 82;
      if (y === SIZE - frameInner - 1) c += 20;
    }
    return [c * 1.02 + g * 6, c + g * 6, c * 0.94 + g * 5];
  }

  const glassX = x - frameInner;
  const glassY = y - frameInner;
  const glassW = SIZE - frameInner * 2;
  const g = grain(x, y, lit ? 783 : 773);

  // Mullions split each window into four panes.
  if (x === 31 || x === 32 || y === 31 || y === 32) {
    const c = lit ? 48 : 60;
    return [c, c, c * 0.95];
  }

  if (lit) {
    const edge = Math.min(glassX, glassW - glassX, glassY, glassW - glassY) / 12;
    const glow = clamp(edge);
    let r = lerp(150, 246, glow) + g * 8;
    let gc = lerp(84, 198, glow) + g * 7;
    let b = lerp(30, 108, glow) + g * 6;
    // Curtain folds on the sides.
    const fold = Math.sin((glassX + 2) * 0.55) * 0.5 + 0.5;
    if (glassX < 9 || glassX > glassW - 10) {
      const d = glassX < 9 ? 1 - glassX / 9 : 1 - (glassW - glassX) / 9;
      r = lerp(r, 118, d * (0.3 + fold * 0.45));
      gc = lerp(gc, 58, d * (0.3 + fold * 0.45));
      b = lerp(b, 26, d * (0.3 + fold * 0.45));
    }
    return [r, gc, b];
  }

  // Daylight glass: sky gradient, clouds and a diagonal reflection.
  const t = glassY / glassW;
  let r = lerp(96, 44, t) + g * 7;
  let gc = lerp(138, 66, t) + g * 7;
  let b = lerp(166, 84, t) + g * 7;
  const cloud = fbm(u, v, 6, 3, 774);
  r += cloud * 26;
  gc += cloud * 23;
  b += cloud * 18;

  if (glassY > glassW - 6) {
    const d = (glassY - (glassW - 6)) / 6;
    r *= 1 - 0.25 * d;
    gc *= 1 - 0.22 * d;
    b *= 1 - 0.2 * d;
  }

  const reflect = mod(x + y, 32);
  if (reflect < 3) {
    const d = 1 - reflect / 3;
    r += 70 * d;
    gc += 74 * d;
    b += 70 * d;
  }
  return [r, gc, b];
}

function metalDoor(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 791);
  const g = grain(x, y, 792);

  if (x < 3 || x > 60 || y < 3 || y > 60) {
    let c = 46 + n * 16 + g * 8;
    if (x === 3 || y === 3) c += 22;
    if (x === 60 || y === 60) c -= 20;
    return [c * 1.04, c, c * 0.9];
  }

  let r = 86 + n * 16 + g * 8;
  let gc = 90 + n * 16 + g * 8;
  let b = 93 + n * 15 + g * 7;

  // Recessed panels.
  const panelA = inRect(x, y, 9, 9, 46, 17);
  const panelB = inRect(x, y, 9, 33, 46, 24);
  if (panelA || panelB) {
    r *= 0.86;
    gc *= 0.86;
    b *= 0.86;
    if (x === 9 || y === 9 || y === 33) {
      r += 16;
      gc += 16;
      b += 15;
    }
  }

  // Brushed vertical grain.
  const brush = fbm(u, v, 26, 2, 793) - 0.5;
  r += brush * 10;
  gc += brush * 10;
  b += brush * 9;

  // Rivets along the frame.
  const rivets = [[6, 6], [57, 6], [6, 57], [57, 57], [6, 32], [57, 32]];
  for (const [rx, ry] of rivets) {
    const d = Math.hypot(x - rx, y - ry);
    if (d < 2.4) {
      const k = d < 1.1 ? 1 : -0.7;
      r += 30 * k;
      gc += 30 * k;
      b += 29 * k;
    }
  }

  // Exit sign on the upper panel.
  if (inRect(x, y, 22, 11, 20, 9)) {
    let c = [40, 128, 62];
    if (x === 22 || y === 11) c = [70, 168, 90];
    if ((x > 28 && x < 32 && y > 14 && y < 18) || (x > 33 && x < 37 && y > 13 && y < 17)) {
      c = [226, 238, 228];
    }
    return c;
  }

  // Handle.
  const hd = Math.hypot((x - 52) * 0.9, (y - 33) * 1.4);
  if (hd < 4.6) {
    const k = hd < 2.8 ? 1 : -0.8;
    r += 40 * k;
    gc += 40 * k;
    b += 38 * k;
  }

  // Kick plate.
  if (y > 52 && x > 6 && x < 58) {
    r *= 0.8;
    gc *= 0.8;
    b *= 0.8;
    if (y === 53) {
      r += 18;
      gc += 18;
      b += 17;
    }
  }

  const f = flecks(x, y, 0.02, 794, 0.7);
  if (f > 0) {
    r += 18;
    gc += 18;
    b += 17;
  } else if (f < 0) {
    r -= 22;
    gc -= 22;
    b -= 20;
  }

  return [r, gc, b];
}

/* ------------------------------------------------------------------ */
/* Roofs                                                               */
/* ------------------------------------------------------------------ */

function roofTiles(x, y) {
  const rowH = 8;
  const tileW = 16;
  const row = Math.floor(y / rowH);
  const offset = (row % 2) * (tileW / 2);
  const tx = mod(x + offset, tileW);
  const ty = y % rowH;
  const cell = row * 5 + Math.floor(mod(x + offset, SIZE) / tileW);
  const tone = hash2(cell, row, 901);
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 3, 902);
  const g = grain(x, y, 903);

  let r = 138 + tone * 36 + n * 14 + g * 8;
  let gc = 58 + tone * 24 + n * 10 + g * 7;
  let b = 40 + tone * 16 + n * 8 + g * 6;

  // Barrel-shaped tile: a bright crown and dark shoulders.
  const arc = Math.sin(((tx + 0.5) / tileW) * Math.PI);
  const crown = arc * arc * arc;
  r += crown * 40 - 18;
  gc += crown * 22 - 9;
  b += crown * 14 - 6;

  if (tx === 0) {
    r *= 0.62;
    gc *= 0.62;
    b *= 0.62;
  } else if (tx === 1) {
    r *= 0.82;
    gc *= 0.82;
    b *= 0.82;
  }
  if (ty >= rowH - 2) {
    r *= 0.6;
    gc *= 0.6;
    b *= 0.6;
  }
  if (ty === 1) {
    r += 14;
    gc += 8;
    b += 6;
  }

  // Weathering.
  const weather = fbm(u, v, 4, 3, 904);
  if (weather > 0.66) {
    const d = smoothstep(0.66, 0.9, weather);
    r = lerp(r, 96, d * 0.5);
    gc = lerp(gc, 76, d * 0.5);
    b = lerp(b, 50, d * 0.5);
  }
  return [r, gc, b];
}

function roofShingles(x, y) {
  const rowH = 8;
  const tabW = 16;
  const row = Math.floor(y / rowH);
  const offset = (row % 2) * (tabW / 2);
  const tx = mod(x + offset, tabW);
  const ty = y % rowH;
  const cell = row * 5 + Math.floor(mod(x + offset, SIZE) / tabW);
  const tone = hash2(cell, row, 911);
  const u = x / SIZE;
  const v = y / SIZE;
  const gran = fbm(u, v, 30, 3, 912);
  const g = grain(x, y, 913);

  let c = 72 + tone * 26 + gran * 22 + g * 10;
  let r = c * 1.02;
  let gc = c;
  let b = c * 0.98;

  if (ty < 1) {
    r *= 0.62;
    gc *= 0.62;
    b *= 0.62;
  }
  if (tx < 1) {
    r *= 0.78;
    gc *= 0.78;
    b *= 0.78;
  }
  if (ty === 1) {
    r += 12;
    gc += 12;
    b += 11;
  }
  if (ty === rowH - 1) {
    r *= 0.9;
    gc *= 0.9;
    b *= 0.9;
  }

  if (gran > 0.7) {
    const d = smoothstep(0.7, 0.95, gran);
    r = lerp(r, 96, d * 0.35);
    gc = lerp(gc, 84, d * 0.35);
    b = lerp(b, 68, d * 0.35);
  }
  return [r, gc, b];
}

function roofMetal(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 6, 4, 921);
  const g = grain(x, y, 922);
  const ridge = Math.cos((x / 8) * TAU);
  let r = 92 + ridge * 18 + n * 12 + g * 8;
  let gc = 98 + ridge * 18 + n * 12 + g * 8;
  let b = 102 + ridge * 17 + n * 11 + g * 7;

  if (mod(x, 16) < 1) {
    r *= 0.66;
    gc *= 0.66;
    b *= 0.66;
  }
  if (mod(x, 16) === 1) {
    r += 16;
    gc += 16;
    b += 15;
  }
  if (mod(y, 32) < 1) {
    r *= 0.7;
    gc *= 0.7;
    b *= 0.7;
  }

  // Rust blooms.
  const rust = fbm(u, v, 4, 4, 923);
  if (rust > 0.55) {
    const d = smoothstep(0.55, 0.82, rust);
    r = lerp(r, 122, d);
    gc = lerp(gc, 64, d);
    b = lerp(b, 32, d);
  }
  return [r, gc, b];
}

function roofSlate(x, y) {
  const rowH = 8;
  const slabW = 16;
  const row = Math.floor(y / rowH);
  const offset = (row % 2) * (slabW / 2);
  const sx = mod(x + offset, slabW);
  const sy = y % rowH;
  const cell = row * 5 + Math.floor(mod(x + offset, SIZE) / slabW);
  const tone = hash2(cell, row, 915);
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 20, 3, 916);
  const g = grain(x, y, 917);

  let c = 66 + tone * 22 + n * 20 + g * 9;
  let r = c * 0.94;
  let gc = c * 0.98;
  let b = c * 1.06;

  if (sy < 1) {
    r *= 0.6;
    gc *= 0.6;
    b *= 0.6;
  }
  if (sx < 1) {
    r *= 0.78;
    gc *= 0.78;
    b *= 0.78;
  }
  if (sy === 1) {
    r += 12;
    gc += 12;
    b += 12;
  }
  if (tone > 0.8 && sx < 3 && sy < 3) {
    r *= 0.7;
    gc *= 0.7;
    b *= 0.7;
  }
  return [r, gc, b];
}

/* ------------------------------------------------------------------ */
/* Tech and server surfaces                                            */
/* ------------------------------------------------------------------ */

function circuitBoard(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 3, 931);
  const g = grain(x, y, 932);

  let r = 22 + n * 10 + g * 5;
  let gc = 68 + n * 18 + g * 6;
  let b = 44 + n * 12 + g * 5;

  // Copper traces.
  const traceH = mod(y, 8) === 2;
  const traceV = mod(x, 8) === 5;
  if (traceH || traceV) {
    r = 44 + n * 12;
    gc = 118 + n * 20;
    b = 76 + n * 14;
  }
  if (traceH && traceV) {
    r = 186;
    gc = 154;
    b = 68;
  }

  // Chips with pins.
  const chips = [
    [10, 9, 18, 12],
    [38, 12, 14, 10],
    [8, 38, 12, 16],
    [28, 36, 22, 14],
    [50, 46, 9, 9],
  ];
  for (const [cx, cy, cw, ch] of chips) {
    if (!inRect(x, y, cx, cy, cw, ch)) continue;
    const border = x === cx || y === cy || x === cx + cw - 1 || y === cy + ch - 1;
    if (border) {
      r = 34;
      gc = 36;
      b = 38;
    } else {
      const sheen = 20 + (x - cx) * 0.8 + (y - cy) * 0.5;
      r = 26 + sheen * 0.3;
      gc = 28 + sheen * 0.32;
      b = 32 + sheen * 0.36;
      if (x === cx + 2 && y === cy + 2) {
        r = 200;
        gc = 200;
        b = 190;
      }
    }
    return [r, gc, b];
  }

  // Solder pads.
  if (mod(x, 16) === 0 && mod(y, 16) === 0) {
    r = 188;
    gc = 158;
    b = 72;
  }

  return [r, gc, b];
}

function serverRack(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const unit = Math.floor(y / 16);
  const uy = y % 16;
  const n = fbm(u, v, 14, 3, 941);
  const g = grain(x, y, 942);
  const tone = hash2(unit, 3, 943);

  if (uy < 1) {
    const c = 14 + n * 6;
    return [c, c * 1.1, c * 1.1];
  }
  if (uy === 1) {
    const c = 96 + tone * 20;
    return [c, c * 1.04, c * 1.08];
  }

  let r = 34 + tone * 12 + n * 10 + g * 6;
  let gc = 38 + tone * 12 + n * 10 + g * 6;
  let b = 42 + tone * 11 + n * 9 + g * 5;

  // Drive bays on the left.
  if (x > 3 && x < 14) {
    const bay = Math.floor((uy - 2) / 4);
    const by = (uy - 2) % 4;
    if (by < 3) {
      r = 58 + bay * 4;
      gc = 62 + bay * 4;
      b = 66 + bay * 4;
      if (by === 0) {
        r += 10;
        gc += 10;
        b += 9;
      }
    } else {
      r *= 0.6;
      gc *= 0.6;
      b *= 0.6;
    }
  }

  // Ventilation slots in the middle.
  if (x > 20 && x < 41 && uy > 3) {
    if (uy % 2 === 0) {
      r *= 0.45;
      gc *= 0.45;
      b *= 0.45;
    } else {
      r += 8;
      gc += 8;
      b += 7;
    }
  }

  // Status LEDs on the right.
  const leds = [[45, 4], [49, 4], [53, 4], [45, 8], [49, 8], [53, 8], [45, 12], [49, 12]];
  for (const [lx, ly] of leds) {
    const d = Math.hypot(x - lx, y - (unit * 16 + ly));
    if (d >= 1.6) continue;
    const on = hash2(lx + unit * 7, ly, 944) > 0.35;
    if (!on) {
      r = 26;
      gc = 28;
      b = 30;
    } else {
      const pick = hash2(unit, lx, 945);
      if (pick > 0.6) {
        r = 76;
        gc = 216;
        b = 88;
      } else if (pick > 0.28) {
        r = 232;
        gc = 176;
        b = 52;
      } else {
        r = 218;
        gc = 62;
        b = 48;
      }
    }
  }

  // Handle and screws.
  const hd = Math.hypot(x - 17, y - (unit * 16 + 8));
  if (hd < 1.8) {
    r += 34;
    gc += 34;
    b += 32;
  }
  if ((x === 16 && uy === 3) || (x === 16 && uy === 13)) {
    r = 132;
    gc = 132;
    b = 128;
  }

  return [r, gc, b];
}

function cablePanel(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 951);
  const g = grain(x, y, 952);

  let r = 30 + n * 12 + g * 6;
  let gc = 33 + n * 12 + g * 6;
  let b = 36 + n * 11 + g * 5;

  // Upper patch panel with two rows of ports.
  if (y < 20) {
    r = 62 + n * 14 + g * 7;
    gc = 66 + n * 14 + g * 7;
    b = 70 + n * 13 + g * 6;
    if (y < 1) {
      r = 96;
      gc = 100;
      b = 104;
    }
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 8; i++) {
        const px = 3 + i * 7;
        const py = 4 + row * 8;
        if (x >= px && x < px + 5 && y >= py && y < py + 5) {
          const inner = x > px && x < px + 4 && y > py && y < py + 4;
          r = inner ? 18 : 108;
          gc = inner ? 20 : 110;
          b = inner ? 22 : 112;
          if (inner && x === px + 2) {
            r = 176;
            gc = 148;
            b = 72;
          }
        }
      }
    }
  }

  // Cables hanging from the panel.
  const cableColors = [
    [178, 54, 48], [58, 108, 186], [214, 178, 54], [64, 156, 84],
    [176, 92, 168], [208, 118, 52], [70, 168, 176], [150, 150, 150],
  ];
  if (y >= 20) {
    for (let i = 0; i < 8; i++) {
      const baseX = 5 + i * 7.4;
      const phase = hash2(i, 0, 953) * TAU;
      const cableX = baseX + Math.sin((y - 20) * 0.22 + phase) * 2.2 + (y - 20) * 0.03;
      const dx = Math.abs(x - cableX);
      if (dx < 1.15) {
        const color = cableColors[i];
        const lit = dx < 0.55 ? 1.18 : 0.78;
        r = color[0] * lit;
        gc = color[1] * lit;
        b = color[2] * lit;
      }
    }
    // Cable tie near the bottom.
    if (y > 55 && y < 59) {
      r = Math.min(r, 26);
      gc = Math.min(gc, 26);
      b = Math.min(b, 26);
    }
  }
  return [r, gc, b];
}

function techPanel(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 16, 3, 961);
  const g = grain(x, y, 962);

  let r = 40 + n * 14 + g * 7;
  let gc = 44 + n * 14 + g * 7;
  let b = 48 + n * 13 + g * 6;

  // Bevel frame.
  if (x < 2 || y < 2 || x > 61 || y > 61) {
    const c = x === 2 || y === 2 ? 78 : 24;
    return [c, c * 1.02, c * 1.06];
  }

  // Rows of indicator buttons.
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 6; i++) {
      const bx = 6 + i * 9;
      const by = 6 + row * 9;
      const d = Math.hypot(x - (bx + 2.5), y - (by + 2.5));
      if (d >= 2.6) continue;
      const pick = hash2(i, row, 963);
      if (pick > 0.84) {
        r = 214;
        gc = 58;
        b = 44;
      } else if (pick > 0.62) {
        r = 226;
        gc = 172;
        b = 48;
      } else if (pick > 0.3) {
        r = 72;
        gc = 190;
        b = 96;
      } else {
        r = 34;
        gc = 42;
        b = 44;
      }
      if (d > 1.9) {
        r *= 0.7;
        gc *= 0.7;
        b *= 0.7;
      }
    }
  }

  // Two monitor screens.
  const screens = [[6, 38, 22, 19], [34, 38, 24, 19]];
  for (const [sx, sy, sw, sh] of screens) {
    if (!inRect(x, y, sx, sy, sw, sh)) continue;
    const border = x === sx || y === sy || x === sx + sw - 1 || y === sy + sh - 1;
    if (border) {
      r = 16;
      gc = 20;
      b = 24;
    } else {
      const scan = (y - sy) % 2 === 0 ? 1 : 0.72;
      const data = noise2((x - sx) * 0.5 + 4, (y - sy) * 0.5 + 4, 12, 964);
      r = (18 + data * 26) * scan;
      gc = (64 + data * 66) * scan;
      b = (96 + data * 80) * scan;
    }
    return [r, gc, b];
  }

  return [r, gc, b];
}

/* ------------------------------------------------------------------ */
/* Floors, interiors and fixtures                                      */
/* ------------------------------------------------------------------ */

function woodFloor(x, y) {
  const rowH = 8;
  const row = Math.floor(y / rowH);
  const py = y % rowH;
  const u = x / SIZE;
  const v = y / SIZE;
  const tone = hash2(row, 5, 971);
  const jointOffset = (row * 13) % 32;
  const joint = mod(x + jointOffset, 32) < 1;

  const warp = fbm(u, v, 4, 3, 972) * 3;
  const grainLine = Math.sin((py / rowH) * Math.PI * 7 + warp + tone * 9);
  const fine = fbm(u, v, 24, 2, 973) - 0.5;

  let r = 138 + tone * 30 + grainLine * 7 + fine * 14;
  let gc = 99 + tone * 22 + grainLine * 5 + fine * 10;
  let b = 58 + tone * 14 + grainLine * 3 + fine * 6;

  if (joint) {
    r *= 0.62;
    gc *= 0.62;
    b *= 0.62;
  }
  if (py === 0) {
    r += 14;
    gc += 10;
    b += 6;
  }
  if (py === rowH - 1) {
    r *= 0.8;
    gc *= 0.8;
    b *= 0.8;
  }

  const knot = noise2(u * 10, v * 10, 10, 974);
  if (knot > 0.84) {
    const d = smoothstep(0.84, 0.97, knot);
    r -= 34 * d;
    gc -= 24 * d;
    b -= 14 * d;
  }
  return [r, gc, b];
}

function tileFloor(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 981);
  const g = grain(x, y, 982);
  const cx = Math.floor(x / 16);
  const cy = Math.floor(y / 16);
  const gx = x % 16;
  const gy = y % 16;
  const dark = (cx + cy) % 2 === 0;

  if (gx < 1 || gy < 1) {
    const c = 62 + n * 16 + g * 8;
    return [c * 1.01, c, c * 0.96];
  }

  const c = dark ? 44 + n * 14 + g * 7 : 190 + n * 22 + g * 10;
  let r = c * (dark ? 1.0 : 1.01);
  let gc = c;
  let b = c * (dark ? 1.02 : 0.96);

  if (gx === 1 || gy === 1) {
    r += dark ? 12 : 18;
    gc += dark ? 12 : 18;
    b += dark ? 12 : 17;
  }
  if (gx === 15 || gy === 15) {
    r *= 0.86;
    gc *= 0.86;
    b *= 0.86;
  }

  // Worn scuffs and dirt.
  const dirt = fbm(u, v, 5, 3, 983);
  if (dirt > 0.6) {
    const d = smoothstep(0.6, 0.9, dirt) * (dark ? 0.18 : 0.32);
    r *= 1 - d;
    gc *= 1 - d;
    b *= 1 - d;
  }
  return [r, gc, b];
}

function tileBath(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 16, 3, 991);
  const g = grain(x, y, 992);
  const gx = x % 8;
  const gy = y % 8;
  const cell = Math.floor(x / 8) + Math.floor(y / 8) * 8;
  const tone = hash2(cell, 7, 993);

  if (gx < 1 || gy < 1) {
    const c = 128 + n * 20 + g * 8;
    return [c * 0.98, c, c];
  }

  const accent = tone > 0.9;
  let r = accent ? 96 + n * 18 : 196 + tone * 22 + n * 14;
  let gc = accent ? 158 + n * 20 : 214 + tone * 18 + n * 12;
  let b = accent ? 186 + n * 18 : 212 + tone * 16 + n * 11;

  if (gx === 1 || gy === 1) {
    r += 14;
    gc += 14;
    b += 13;
  }
  if (gx === 7 || gy === 7) {
    r *= 0.88;
    gc *= 0.88;
    b *= 0.88;
  }

  // Mildew in the joints.
  if ((gx === 1 || gy === 1) && fbm(u, v, 4, 3, 994) > 0.7) {
    r *= 0.82;
    gc *= 0.86;
    b *= 0.8;
  }
  return [r, gc, b];
}

function metalPlate(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 20, 3, 1001);
  const streak = fbm(u, v, 6, 4, 1002);
  const g = grain(x, y, 1003);

  const c = 96 + n * 18 + streak * 14 + g * 8;
  let r = c * 1.02;
  let gc = c * 1.03;
  let b = c * 1.06;

  // Diamond tread plate.
  const dx = mod(x, 16) - 8;
  const dy = mod(y, 16) - 8;
  const diamond = Math.abs(dx) / 5.2 + Math.abs(dy) / 2.4;
  if (diamond < 1) {
    if (diamond < 0.72) {
      const lift = dx + dy < 0 ? 1 : -1;
      r += 40 * lift;
      gc += 40 * lift;
      b += 38 * lift;
      if (diamond < 0.2) {
        r += 24;
        gc += 24;
        b += 22;
      }
    } else {
      r *= 0.78;
      gc *= 0.78;
      b *= 0.78;
    }
  }

  // Scratches.
  if (mod(x * 3 + y * 5, 32) < 1) {
    r += 34;
    gc += 33;
    b += 30;
  }
  return [r, gc, b];
}

function grateVent(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 1011);
  const g = grain(x, y, 1012);

  if (x < 3 || x > 60 || y < 3 || y > 60) {
    let c = 52 + n * 16 + g * 8;
    if (x === 3 || y === 3) c += 22;
    if (x === 60 || y === 60) c -= 18;
    return [c * 1.01, c * 1.03, c * 1.04];
  }

  const sy = (y - 4) % 7;
  if (sy < 4) {
    let c = 82 + n * 14 + g * 7;
    if (sy === 0) c += 18;
    if (sy === 3) c -= 20;
    return [c * 1.02, c * 1.03, c * 1.04];
  }
  const dark = 12 + n * 8 + g * 4;
  return [dark, dark * 1.06, dark * 1.05];
}

function hazardStripes(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 4, 1021);
  const g = grain(x, y, 1022);
  const yellow = mod(x + y, 16) < 8;

  let r = yellow ? 198 : 32;
  let gc = yellow ? 162 : 31;
  let b = yellow ? 36 : 28;

  r += n * 22 - 8 + g * 10;
  gc += n * 17 - 6 + g * 9;
  b += n * 8 - 3 + g * 8;

  // Worn paint exposes dull metal.
  const wear = fbm(u, v, 5, 4, 1023);
  if (wear > 0.6) {
    const d = smoothstep(0.6, 0.88, wear);
    r = lerp(r, 96 + g * 14, d * 0.8);
    gc = lerp(gc, 94 + g * 14, d * 0.8);
    b = lerp(b, 90 + g * 12, d * 0.8);
  }
  if (mod(x, 32) < 1) {
    r *= 0.7;
    gc *= 0.7;
    b *= 0.7;
  }
  return [r, gc, b];
}

function lockerMetal(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const door = Math.floor(x / 32);
  const lx = x % 32;
  const n = fbm(u, v, 14, 3, 1031);
  const g = grain(x, y, 1032);
  const tone = hash2(door, 1, 1033);

  if (lx < 2 || lx > 29) {
    let c = 46 + n * 12 + g * 6;
    if (lx === 2) c += 18;
    return [c * 0.96, c * 1.02, c * 1.08];
  }

  let r = 68 + tone * 16 + n * 14 + g * 7;
  let gc = 88 + tone * 16 + n * 14 + g * 7;
  let b = 100 + tone * 15 + n * 13 + g * 6;

  // Vents near the top.
  if (y > 7 && y < 19 && lx > 6 && lx < 26 && y % 3 === 0) {
    r *= 0.52;
    gc *= 0.52;
    b *= 0.52;
  }
  if (lx === 3) {
    r += 14;
    gc += 14;
    b += 13;
  }
  if (lx === 28) {
    r *= 0.82;
    gc *= 0.82;
    b *= 0.82;
  }

  // Handle.
  if (lx > 23 && lx < 27 && y > 30 && y < 40) {
    const edge = lx === 23 || lx === 26 || y === 30 || y === 39;
    r = edge ? 30 : 150;
    gc = edge ? 32 : 150;
    b = edge ? 33 : 146;
    if (!edge && lx === 24) {
      r = 196;
      gc = 196;
      b = 190;
    }
  }
  // Label plate.
  if (lx > 4 && lx < 15 && y > 42 && y < 50) {
    r = 208;
    gc = 206;
    b = 194;
    if (y === 45 || y === 46) {
      r = 60;
      gc = 62;
      b = 62;
    }
  }
  // Kick plate grime.
  if (y > 55) {
    r *= 0.78;
    gc *= 0.78;
    b *= 0.8;
  }
  return [r, gc, b];
}

function cabinetWood(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const door = Math.floor(x / 32);
  const lx = x % 32;
  const n = fbm(u, v, 8, 4, 1041);
  const g = grain(x, y, 1042);
  const warp = fbm(u, v, 4, 2, 1043) * 3;

  let r = 86 + n * 22 + g * 9;
  let gc = 58 + n * 16 + g * 7;
  let b = 34 + n * 10 + g * 5;

  const frame = lx < 4 || lx > 27 || y < 4 || y > 59;
  const inner = lx > 8 && lx < 26 && y > 8 && y < 57;

  if (inner) {
    const grainLine = Math.sin(y * 0.55 + warp + door * 2);
    r += grainLine * 6;
    gc += grainLine * 4;
    b += grainLine * 2;
    if (lx === 9 || y === 9) {
      r += 18;
      gc += 12;
      b += 8;
    }
    if (lx === 25 || y === 56) {
      r *= 0.78;
      gc *= 0.78;
      b *= 0.78;
    }
  } else if (frame) {
    if (lx === 4 || y === 4) {
      r += 20;
      gc += 14;
      b += 9;
    }
    if (lx === 27 || y === 59) {
      r *= 0.72;
      gc *= 0.72;
      b *= 0.72;
    }
  }

  if (lx === 31 || lx === 30) {
    r *= 0.55;
    gc *= 0.55;
    b *= 0.55;
  }

  // Brass knobs.
  for (const kx of [25, 57]) {
    const d = Math.hypot(x - kx, y - 34);
    if (d < 2.6) {
      const lit = d < 1.2;
      r = lit ? 214 : 152;
      gc = lit ? 176 : 112;
      b = lit ? 84 : 46;
    }
  }
  return [r, gc, b];
}

function crateWood(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 4, 1051);
  const g = grain(x, y, 1052);
  const frame = x < 5 || x > 58 || y < 5 || y > 58;
  const plankLine = mod(x, 9) < 1;
  const diagA = Math.abs(x - y) < 2.4;
  const diagB = Math.abs(x + y - 63) < 2.4;

  let r = 146 + n * 24 + g * 9;
  let gc = 110 + n * 18 + g * 7;
  let b = 64 + n * 11 + g * 5;

  if (frame) {
    const line = (x < 5 && mod(y, 14) < 1) || (y < 5 && mod(x, 14) < 1);
    if (line) {
      r *= 0.62;
      gc *= 0.62;
      b *= 0.62;
    }
    if (x === 5 || y === 5) {
      r += 16;
      gc += 12;
      b += 7;
    }
  } else if (diagA || diagB) {
    r = 116 + n * 20 + g * 8;
    gc = 82 + n * 14 + g * 6;
    b = 48 + n * 9 + g * 4;
    if (diagA ? x - y > 0 : x + y > 63) {
      r *= 0.82;
      gc *= 0.82;
      b *= 0.82;
    }
  } else if (plankLine) {
    r *= 0.74;
    gc *= 0.74;
    b *= 0.74;
  }

  // Nails.
  const nails = [[8, 8], [55, 8], [8, 55], [55, 55], [31, 31]];
  for (const [nx, ny] of nails) {
    const d = Math.hypot(x - nx, y - ny);
    if (d < 1.3) {
      const c = d < 0.6 ? 96 : 52;
      r = c;
      gc = c * 0.92;
      b = c * 0.82;
    }
  }
  return [r, gc, b];
}

function officePartition(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 4, 1061);
  const weave = hash2(x, y, 1062) - 0.5;
  const g = grain(x, y, 1063);

  let r = 78 + n * 18 + weave * 8 + g * 5;
  let gc = 92 + n * 18 + weave * 8 + g * 5;
  let b = 88 + n * 16 + weave * 7 + g * 4;

  const sx = x % 32;
  if (sx < 1) {
    r *= 0.62;
    gc *= 0.62;
    b *= 0.62;
  }
  if (sx === 1) {
    r += 16;
    gc += 16;
    b += 15;
  }
  if (sx === 31) {
    r *= 0.84;
    gc *= 0.84;
    b *= 0.84;
  }

  const f = flecks(x, y, 0.03, 1064, 0.6);
  if (f > 0) {
    r += 14;
    gc += 14;
    b += 13;
  } else if (f < 0) {
    r -= 12;
    gc -= 12;
    b -= 11;
  }

  return [r, gc, b];
}

/* ------------------------------------------------------------------ */
/* Ground and water                                                    */
/* ------------------------------------------------------------------ */

function grassDry(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 4, 1071);
  const fine = fbm(u, v, 28, 3, 1072);
  const clump = fbm(u, v, 4, 3, 1073);

  let r = 96 + n * 44 + fine * 24 + clump * 16;
  let gc = 86 + n * 40 + fine * 22 + clump * 14;
  let b = 40 + n * 18 + fine * 10 + clump * 7;

  const blade = Math.sin(TAU * (u * 20 + v * 3) + fbm(u, v, 12, 2, 1074) * 7);
  if (blade > 0.6) {
    const d = (blade - 0.6) / 0.4;
    r += 38 * d;
    gc += 32 * d;
    b += 10 * d;
  } else if (blade < -0.8) {
    r -= 18;
    gc -= 16;
    b -= 7;
  }

  const f = flecks(x, y, 0.04, 1075, 0.7);
  if (f > 0) {
    r += 26;
    gc += 24;
    b += 8;
  } else if (f < 0) {
    r -= 16;
    gc -= 15;
    b -= 6;
  }
  return [r, gc, b];
}

function mossGround(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 7, 4, 1081);
  const fine = fbm(u, v, 26, 3, 1082);
  const patch = fbm(u, v, 3, 4, 1083);

  let r = 30 + n * 26 + fine * 12;
  let gc = 54 + n * 46 + fine * 22;
  let b = 22 + n * 16 + fine * 8;

  if (patch > 0.6) {
    const d = smoothstep(0.6, 0.8, patch);
    r += 14 * d;
    gc += 26 * d;
    b += 8 * d;
  }
  // Damp dark hollows.
  if (patch < 0.34) {
    const d = smoothstep(0.34, 0.2, patch);
    r *= 1 - d * 0.35;
    gc *= 1 - d * 0.28;
    b *= 1 - d * 0.3;
  }

  // Tiny bright spores and pebbles.
  if (hash2(x, y, 1084) > 0.985) {
    r = 126;
    gc = 166;
    b = 74;
  }
  const pebble = fbm(u, v, 18, 2, 1085);
  if (pebble > 0.84) {
    const d = smoothstep(0.84, 0.95, pebble);
    r = lerp(r, 92, d * 0.8);
    gc = lerp(gc, 96, d * 0.8);
    b = lerp(b, 86, d * 0.8);
  }
  return [r, gc, b];
}

function swampWater(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 5, 4, 1091);
  const algae = fbm(u, v, 3, 3, 1093);

  let wave = 0;
  wave += Math.sin(TAU * (2 * u + 1 * v) + 1.2);
  wave += 0.6 * Math.sin(TAU * (4 * u - 2 * v) + 3.4);
  wave += 0.35 * Math.sin(TAU * (1 * u + 5 * v) + 0.4);
  wave /= 1.95;

  const depth = 0.5 + 0.5 * wave;
  let r = lerp(26, 48, depth) + n * 10;
  let gc = lerp(40, 66, depth) + n * 16;
  let b = lerp(22, 32, depth) + n * 8;

  // Algae mats.
  if (algae > 0.52) {
    const d = smoothstep(0.52, 0.8, algae);
    r = lerp(r, 58, d * 0.85);
    gc = lerp(gc, 96, d * 0.85);
    b = lerp(b, 34, d * 0.85);
  }

  // Bubble rings.
  const bx = mod(x, 16) - 8;
  const by = mod(y, 16) - 8;
  const bubble = Math.hypot(bx, by);
  if (bubble > 4.2 && bubble < 5) {
    const d = 1 - Math.abs(bubble - 4.6) / 0.4;
    r += 46 * d;
    gc += 58 * d;
    b += 40 * d;
  }
  return [r, gc, b];
}

function deepWater(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 6, 4, 1101);
  const n2 = fbm(u, v, 18, 3, 1102);

  let wave = 0;
  wave += Math.sin(TAU * (2 * u + 3 * v) + 0.6);
  wave += 0.55 * Math.sin(TAU * (5 * u - 2 * v) + 2.8);
  wave += 0.32 * Math.sin(TAU * (3 * u + 6 * v) + 4.1);
  wave /= 1.87;

  const depth = 0.5 + 0.5 * wave;
  let r = lerp(8, 22, depth) + n * 6;
  let gc = lerp(30, 62, depth) + n * 10;
  let b = lerp(58, 104, depth) + n2 * 14;

  const crest = clamp((wave - 0.58) * 4.5) * (0.3 + n2 * 0.9);
  r += crest * 88;
  gc += crest * 104;
  b += crest * 100;

  const spark = hash2(x, y, 1103);
  if (spark > 0.99) {
    r += 70;
    gc += 80;
    b += 76;
  }
  return [r, gc, b];
}

/* ------------------------------------------------------------------ */
/* Second expansion: nature, city, interiors, props                    */
/* ------------------------------------------------------------------ */

function dirt(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 6, 4, 1201);
  const fine = fbm(u, v, 24, 3, 1202);
  const g = grain(x, y, 1203);
  let r = 74 + n * 30 + fine * 16 + g * 12;
  let gc = 55 + n * 22 + fine * 12 + g * 9;
  let b = 36 + n * 14 + fine * 8 + g * 6;

  const stone = hash2(x, y, 1204);
  if (stone > 0.965) {
    const t = hash2(y, x, 1205);
    r = 90 + t * 50;
    gc = 84 + t * 44;
    b = 72 + t * 36;
  }

  const root = Math.abs(fbm(u, v, 5, 3, 1206) - 0.5);
  if (root < 0.006) {
    r -= 20;
    gc -= 16;
    b -= 10;
  }
  return [r, gc, b];
}

function gravel(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const cell = 8;
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  const fx = (x % cell) / cell;
  const fy = (y % cell) / cell;
  const tone = hash2(cx, cy, 1211);
  const jx = (hash2(cx, cy, 1212) - 0.5) * 0.5;
  const jy = (hash2(cx, cy, 1213) - 0.5) * 0.5;
  const d = Math.hypot(fx - 0.5 - jx, fy - 0.5 - jy);
  const n = fbm(u, v, 20, 3, 1214);
  let c = 70 + tone * 55 + n * 14 + grain(x, y, 1215) * 9;
  if (d > 0.34) c *= 0.72;
  else if (d < 0.18) c += 16;
  return [c * 1.03, c, c * 0.94];
}

function sand(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 4, 1221);
  const ripple = Math.sin(TAU * (v * 8 + u * 2) + fbm(u, v, 6, 2, 1222) * 4);
  const fine = fbm(u, v, 30, 2, 1223);
  const c = 196 + n * 22 + fine * 10 + grain(x, y, 1224) * 8 + ripple * 6;
  return [c * 1.04, c * 0.98, c * 0.84];
}

function snow(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 6, 4, 1231);
  const fine = fbm(u, v, 26, 3, 1232);
  const drift = fbm(u, v, 3, 3, 1233);
  let c = 222 + n * 18 + fine * 8 + drift * 14;
  let r = c;
  let gc = c * 1.01;
  let b = c * 1.06;
  if (drift < 0.34) {
    const d = smoothstep(0.34, 0.2, drift);
    r -= 18 * d;
    gc -= 14 * d;
    b -= 6 * d;
  }
  if (hash2(x, y, 1234) > 0.99) {
    r += 20;
    gc += 20;
    b += 18;
  }
  return [r, gc, b];
}

function ice(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 4, 4, 1241);
  const fine = fbm(u, v, 20, 3, 1242);
  const c = 150 + n * 40 + fine * 16;
  let r = c * 0.78;
  let gc = c * 0.94;
  let b = c * 1.1;
  const crack = Math.abs(fbm(u, v, 5, 4, 1243) - 0.5);
  if (crack < 0.007) {
    const d = 1 - crack / 0.007;
    r += 70 * d;
    gc += 70 * d;
    b += 65 * d;
  }
  const bubble = noise2(u * 24, v * 24, 24, 1244);
  if (bubble > 0.86) {
    const d = smoothstep(0.86, 0.96, bubble);
    r += 30 * d;
    gc += 30 * d;
    b += 28 * d;
  }
  return [r, gc, b];
}

function rock(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 3, 5, 1251);
  const fine = fbm(u, v, 14, 4, 1252);
  const g = grain(x, y, 1253);
  const c = 92 + n * 44 + fine * 24 + g * 12;
  let r = c * 1.02;
  let gc = c * 0.99;
  let b = c * 0.94;
  const band = Math.sin(y * 0.5 + n * 6);
  r += band * 6;
  gc += band * 5;
  b += band * 4;
  const crack = Math.abs(fbm(u, v, 4, 4, 1254) - 0.5);
  if (crack < 0.01) {
    const d = 1 - crack / 0.01;
    r -= 40 * d;
    gc -= 38 * d;
    b -= 34 * d;
  }
  return [r, gc, b];
}

function mossyStone(x, y) {
  const base = rock(x, y);
  const u = x / SIZE;
  const v = y / SIZE;
  const moss = fbm(u, v, 5, 4, 1261);
  if (moss > 0.5) {
    const d = smoothstep(0.5, 0.75, moss) * 0.85;
    return [lerp(base[0], 52, d), lerp(base[1], 88, d), lerp(base[2], 38, d)];
  }
  return base;
}

function fallenLeaves(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 4, 1271);
  let r = 68 + n * 24;
  let gc = 48 + n * 18;
  let b = 28 + n * 10;

  const cell = 8;
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  const lx = (x % cell) - 3.5;
  const ly = (y % cell) - 3.5;
  const ang = hash2(cx, cy, 1272) * TAU;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const ex = lx * ca + ly * sa;
  const ey = -lx * sa + ly * ca;
  const leaf = (ex * ex) / 10 + (ey * ey) / 3;
  if (leaf < 1) {
    const tone = hash2(cx, cy, 1273);
    r = 120 + tone * 80;
    gc = 64 + tone * 50;
    b = 22 + tone * 20;
    if (leaf > 0.7) {
      r *= 0.8;
      gc *= 0.8;
      b *= 0.8;
    }
  }

  const g = grain(x, y, 1274);
  return [r + g * 6, gc + g * 5, b + g * 4];
}

function hedge(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 4, 1281);
  const fine = fbm(u, v, 30, 3, 1282);
  let r = 30 + n * 20 + fine * 10;
  let gc = 58 + n * 34 + fine * 18;
  let b = 24 + n * 12 + fine * 6;

  const cell = 4;
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  const t = hash2(cx, cy, 1283);
  if (t > 0.55) {
    const d = (t - 0.55) / 0.45;
    r += 18 * d;
    gc += 34 * d;
    b += 10 * d;
  } else if (t < 0.18) {
    r *= 0.65;
    gc *= 0.7;
    b *= 0.65;
  }
  if (hash2(x, y, 1284) > 0.992) {
    r = 150;
    gc = 40;
    b = 46;
  }
  return [r, gc, b];
}

function bark(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 6, 4, 1291);
  const ridge = Math.sin(TAU * u * 8 + fbm(u, v, 6, 3, 1292) * 6);
  let r = 72 + n * 24;
  let gc = 52 + n * 18;
  let b = 32 + n * 10;
  if (ridge > 0.65) {
    const d = (ridge - 0.65) / 0.35;
    r += 22 * d;
    gc += 14 * d;
    b += 7 * d;
  } else if (ridge < -0.7) {
    r *= 0.7;
    gc *= 0.7;
    b *= 0.7;
  }
  const knot = noise2(u * 10, v * 4, 10, 1293);
  if (knot > 0.85) {
    const d = smoothstep(0.85, 0.97, knot);
    r -= 30 * d;
    gc -= 22 * d;
    b -= 12 * d;
  }
  return [r, gc, b];
}

function lava(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 4, 4, 1301);
  const fine = fbm(u, v, 16, 3, 1302);
  const crack = Math.abs(fbm(u, v, 3, 4, 1303) - 0.5);
  const heat = clamp(1 - crack / 0.09);
  let r = 28 + n * 14 + fine * 8;
  let gc = 18 + n * 8 + fine * 4;
  let b = 16 + n * 6 + fine * 3;
  if (heat > 0) {
    const h = heat * heat;
    r = lerp(r, 255, h);
    gc = lerp(gc, 140 + fine * 80, h);
    b = lerp(b, 20, h);
  }
  if (crack < 0.012) {
    r = 255;
    gc = 210;
    b = 90;
  }
  return [r, gc, b];
}

function toxicWater(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 5, 4, 1311);
  const fine = fbm(u, v, 18, 3, 1312);
  let wave = Math.sin(TAU * (3 * u + 2 * v));
  wave += 0.6 * Math.sin(TAU * (5 * u - 3 * v) + 2);
  wave += 0.4 * Math.sin(TAU * (2 * u + 6 * v) + 4);
  wave /= 2;
  const depth = 0.5 + 0.5 * wave;
  let r = lerp(48, 92, depth) + n * 14;
  let gc = lerp(78, 150, depth) + n * 24;
  let b = lerp(20, 40, depth) + n * 8;
  const glow = clamp((wave - 0.45) * 3) * (0.4 + fine);
  r += glow * 40;
  gc += glow * 90;
  b += glow * 20;
  const bx = mod(x, 12) - 6;
  const by = mod(y, 12) - 6;
  const bd = Math.hypot(bx, by);
  if (bd > 2.4 && bd < 3.2) {
    const d = 1 - Math.abs(bd - 2.8) / 0.4;
    r += 40 * d;
    gc += 70 * d;
    b += 30 * d;
  }
  return [r, gc, b];
}

function sidewalk(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 1321);
  const g = grain(x, y, 1322);
  const gx = x % 16;
  const gy = y % 16;
  if (gx < 1 || gy < 1) {
    const c = 74 + n * 14 + g * 7;
    return [c, c, c * 0.97];
  }
  const c = 150 + n * 26 + g * 10;
  let r = c * 1.01;
  let gc = c;
  let b = c * 0.96;
  if (gx === 1 || gy === 1) {
    r += 12;
    gc += 12;
    b += 11;
  }
  if (gx === 15 || gy === 15) {
    r *= 0.84;
    gc *= 0.84;
    b *= 0.84;
  }
  const stain = fbm(u, v, 4, 3, 1323);
  if (stain > 0.62) {
    const d = smoothstep(0.62, 0.85, stain);
    r -= 18 * d;
    gc -= 18 * d;
    b -= 16 * d;
  }
  return [r, gc, b];
}

function roadLine(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 4, 1331);
  const g = grain(x, y, 1332);
  let c = 42 + n * 18 + g * 10;
  let r = c * 1.01;
  let gc = c;
  let b = c * 0.97;
  if (hash2(x, y, 1333) > 0.96) {
    r += 30;
    gc += 28;
    b += 24;
  }
  const lineX = Math.abs(x - 32) < 3;
  const dash = Math.floor(y / 16) % 2 === 0;
  if (lineX && dash) {
    const wear = fbm(u, v, 8, 3, 1334);
    if (wear > 0.28) {
      r = 214;
      gc = 206;
      b = 132;
    }
  }
  return [r, gc, b];
}

function manhole(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 4, 1341);
  const g = grain(x, y, 1342);
  let c = 46 + n * 16 + g * 9;
  let r = c * 1.01;
  let gc = c;
  let b = c * 0.97;

  const dx = x - 32;
  const dy = y - 32;
  const d = Math.hypot(dx, dy);
  if (d < 25) {
    let m = 88 + n * 22 + g * 8;
    r = m * 1.02;
    gc = m;
    b = m * 0.96;
    const ring = Math.abs(mod(d + 3, 7) - 3.5);
    if (ring < 0.8) {
      r *= 0.72;
      gc *= 0.72;
      b *= 0.72;
    }
    const ang = Math.atan2(dy, dx);
    if (Math.abs(Math.sin(ang * 12)) > 0.92 && d > 7 && d < 21) {
      r *= 0.8;
      gc *= 0.8;
      b *= 0.8;
    }
    if (d > 21 && d < 24) {
      r = 64;
      gc = 64;
      b = 60;
    }
    if (d > 17 && d < 20) {
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        const bd = Math.hypot(dx - Math.cos(a) * 18, dy - Math.sin(a) * 18);
        if (bd < 1.4) {
          r = 150;
          gc = 148;
          b = 140;
        }
      }
    }
  }
  return [r, gc, b];
}

function corrugated(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 3, 1351);
  const ridge = Math.cos((TAU * x) / 16);
  const c = 92 + ridge * 26 + n * 16 + grain(x, y, 1352) * 8;
  let r = c;
  let gc = c * 1.02;
  let b = c * 1.05;
  if (mod(y, 32) < 1) {
    r *= 0.65;
    gc *= 0.65;
    b *= 0.65;
  }
  if (mod(y, 32) === 1) {
    r += 14;
    gc += 14;
    b += 13;
  }
  const rust = fbm(u, v, 5, 4, 1353);
  if (rust > 0.7) {
    const d = smoothstep(0.7, 0.9, rust);
    r = lerp(r, 118, d * 0.6);
    gc = lerp(gc, 62, d * 0.6);
    b = lerp(b, 32, d * 0.6);
  }
  return [r, gc, b];
}

function pipes(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 1361);
  const g = grain(x, y, 1362);
  let r = 52 + n * 14 + g * 7;
  let gc = 56 + n * 14 + g * 7;
  let b = 58 + n * 13 + g * 6;

  const centers = [10, 32, 52];
  const widths = [7, 10, 6];
  for (let i = 0; i < 3; i++) {
    const dx = Math.abs(x - centers[i]);
    const w = widths[i];
    if (dx < w) {
      const shade = Math.cos((dx / w) * Math.PI * 0.5);
      const tone = 110 + i * 10 + shade * 40 + n * 10;
      r = tone * 1.02;
      gc = tone * 1.03;
      b = tone * 1.06;
      if (x < centers[i] - w * 0.3 && x > centers[i] - w * 0.7) {
        r += 30;
        gc += 30;
        b += 28;
      }
      if (mod(y, 24) < 3) {
        r = lerp(r, 116, 0.5);
        gc = lerp(gc, 64, 0.5);
        b = lerp(b, 32, 0.5);
      }
    }
  }

  if (mod(y, 32) > 0 && mod(y, 32) < 4) {
    if (mod(x, 16) < 12) {
      r = 78;
      gc = 80;
      b = 82;
    }
  }
  return [r, gc, b];
}

function concreteStained(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 5, 4, 1371);
  const fine = fbm(u, v, 22, 3, 1372);
  const g = grain(x, y, 1373);
  const c = 112 + n * 30 + fine * 16 + g * 8;
  let r = c * 1.01;
  let gc = c;
  let b = c * 0.96;

  const streak = fbm(u, v, 14, 3, 1374);
  if (streak > 0.62) {
    const d = smoothstep(0.62, 0.86, streak);
    r -= 24 * d;
    gc -= 26 * d;
    b -= 28 * d;
  }
  const rust = fbm(u, v, 3, 3, 1375);
  if (rust > 0.7) {
    const d = smoothstep(0.7, 0.9, rust);
    r = lerp(r, 116, d * 0.7);
    gc = lerp(gc, 66, d * 0.7);
    b = lerp(b, 38, d * 0.7);
  }
  const crack = Math.abs(fbm(u, v, 4, 4, 1376) - 0.5);
  if (crack < 0.008) {
    const d = 1 - crack / 0.008;
    r -= 36 * d;
    gc -= 34 * d;
    b -= 30 * d;
  }
  return [r, gc, b];
}

function brickFireplace(x, y) {
  const row = Math.floor(y / 8);
  const offset = (row % 2) * 8;
  const bx = mod(x + offset, 16);
  const by = y % 8;
  const brickId = row * 7 + Math.floor(mod(x + offset, SIZE) / 16);
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 1381);
  let r;
  let gc;
  let b;

  if (by < 2 || bx < 2) {
    const c = 56 + n * 20 + grain(x, y, 1382) * 8;
    r = c;
    gc = c * 0.98;
    b = c * 0.94;
  } else {
    const tone = hash2(brickId, row, 1383);
    const g = grain(x, y, 1384);
    r = 92 + tone * 26 + n * 16 + g * 9;
    gc = 58 + tone * 16 + n * 12 + g * 7;
    b = 44 + tone * 10 + n * 9 + g * 5;
    if (by === 2 || bx === 2) {
      r += 14;
      gc += 9;
      b += 6;
    }
    if (by === 7 || bx === 15) {
      r *= 0.72;
      gc *= 0.72;
      b *= 0.72;
    }
  }

  const soot = fbm(u, v, 4, 4, 1385);
  if (soot > 0.55) {
    const d = smoothstep(0.55, 0.85, soot);
    r *= 1 - 0.55 * d;
    gc *= 1 - 0.55 * d;
    b *= 1 - 0.52 * d;
  }
  return [r, gc, b];
}

function ceilingPanel(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 16, 3, 1391);
  const g = grain(x, y, 1392);
  const gx = x % 32;
  const gy = y % 32;
  if (gx < 1 || gy < 1) {
    const c = 118 + n * 14 + g * 6;
    return [c * 0.98, c, c * 1.02];
  }
  const c = 196 + n * 20 + g * 8;
  let r = c * 0.99;
  let gc = c;
  let b = c * 0.97;
  if (hash2(x, y, 1393) > 0.93) {
    r -= 28;
    gc -= 28;
    b -= 27;
  }
  if (gx === 1 || gy === 1) {
    r += 10;
    gc += 10;
    b += 9;
  }
  if (gx === 31 || gy === 31) {
    r *= 0.88;
    gc *= 0.88;
    b *= 0.88;
  }
  return [r, gc, b];
}

function ceilingLight(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 16, 3, 1401);
  const g = grain(x, y, 1402);
  const dx = Math.abs(x - 32) / 26;
  const dy = Math.abs(y - 32) / 16;

  if (dx < 1 && dy < 1) {
    if (dx > 0.82 || dy > 0.72) {
      let c = 92 + n * 14 + g * 6;
      if (dx > 0.95 || dy > 0.9) c = 54;
      return [c, c * 1.02, c * 1.05];
    }
    const glow = 1 - Math.max(dx, dy) * 0.25;
    const c = 238 * glow + n * 10;
    return [c, c * 0.99, c * 0.92];
  }

  const c = 188 + n * 18 + g * 7;
  return [c * 0.99, c, c * 0.97];
}

function fluorescentLight(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 20, 3, 1411);
  const g = grain(x, y, 1412);
  let r = 64 + n * 14 + g * 7;
  let gc = 68 + n * 14 + g * 7;
  let b = 72 + n * 13 + g * 6;

  for (const cy of [20, 44]) {
    const d = Math.abs(y - cy);
    if (d < 5) {
      const shade = Math.cos((d / 5) * Math.PI * 0.5);
      const c = 210 + shade * 40 + n * 8;
      r = c;
      gc = c * 1.01;
      b = c * 0.94;
      if (d > 3.8) {
        r = 150;
        gc = 154;
        b = 156;
      }
    }
  }
  if ((x < 4 || x > 59) && ((y > 14 && y < 26) || (y > 38 && y < 50))) {
    r = 54;
    gc = 56;
    b = 58;
  }
  return [r, gc, b];
}

function carpetOffice(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 6, 4, 1421);
  const fine = fbm(u, v, 30, 3, 1422);
  const weave = (hash2(x, y, 1423) - 0.5) * 10;
  let r = 62 + n * 18 + fine * 10 + weave;
  let gc = 70 + n * 18 + fine * 10 + weave;
  let b = 78 + n * 16 + fine * 9 + weave;
  if (mod(x, 8) === 0 && mod(y, 8) === 0) {
    r -= 6;
    gc -= 6;
    b -= 6;
  }
  return [r, gc, b];
}

function carpetRed(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 4, 1431);
  const fine = fbm(u, v, 26, 3, 1432);
  let r = 96 + n * 26 + fine * 12;
  let gc = 24 + n * 10 + fine * 6;
  let b = 26 + n * 8 + fine * 5;
  const dx = mod(x, 16) - 8;
  const dy = mod(y, 16) - 8;
  const d = Math.abs(dx) + Math.abs(dy);
  if (d < 3.2) {
    r = 142 + n * 20;
    gc = 104 + n * 14;
    b = 54 + n * 10;
  }
  if (d > 6.4 && d < 7.4) {
    r *= 0.78;
    gc *= 0.78;
    b *= 0.78;
  }
  return [r, gc, b];
}

function marble(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 5, 4, 1441);
  const fine = fbm(u, v, 18, 3, 1442);
  const c = 205 + n * 24 + fine * 10;
  let r = c;
  let gc = c * 0.99;
  let b = c * 0.97;
  const vein = Math.abs(fbm(u, v, 3, 5, 1443) - 0.5);
  if (vein < 0.012) {
    const d = 1 - vein / 0.012;
    r -= 90 * d;
    gc -= 92 * d;
    b -= 90 * d;
  }
  if (vein < 0.03) {
    const d = 1 - vein / 0.03;
    r -= 25 * d;
    gc -= 27 * d;
    b -= 26 * d;
  }
  return [r, gc, b];
}

function granite(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 3, 1451);
  const c = 58 + n * 26 + grain(x, y, 1452) * 8;
  let r = c * 1.02;
  let gc = c;
  let b = c * 0.98;
  const speck = hash2(x, y, 1453);
  if (speck > 0.9) {
    const d = (speck - 0.9) / 0.1;
    const tone = hash2(y, x, 1454);
    if (tone > 0.7) {
      r += 70 * d;
      gc += 68 * d;
      b += 64 * d;
    } else if (tone > 0.4) {
      r += 36 * d;
      gc += 16 * d;
      b += 20 * d;
    } else {
      r -= 16 * d;
      gc -= 16 * d;
      b -= 16 * d;
    }
  }
  return [r, gc, b];
}

function parquet(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const cellX = Math.floor(x / 16);
  const cellY = Math.floor(y / 16);
  const horizontal = (cellX + cellY) % 2 === 0;
  const lx = x % 16;
  const ly = y % 16;
  const tone = hash2(cellX, cellY, 1461);
  const warp = fbm(u, v, 4, 2, 1462) * 3;
  const along = horizontal ? lx : ly;
  const grainLine = Math.sin(along * 0.9 + warp + tone * 7);
  const fine = fbm(u, v, 24, 2, 1463) - 0.5;

  let r = 148 + tone * 30 + grainLine * 7 + fine * 14;
  let gc = 104 + tone * 22 + grainLine * 5 + fine * 10;
  let b = 58 + tone * 14 + grainLine * 3 + fine * 6;

  if (lx < 1 || ly < 1) {
    r *= 0.7;
    gc *= 0.7;
    b *= 0.7;
  }
  if (lx === 1 || ly === 1) {
    r += 10;
    gc += 7;
    b += 4;
  }
  return [r, gc, b];
}

function linoleum(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 4, 1471);
  const fine = fbm(u, v, 28, 3, 1472);
  const c = 156 + n * 20 + fine * 10 + grain(x, y, 1473) * 6;
  let r = c * 0.96;
  let gc = c;
  let b = c * 0.9;
  const gx = x % 32;
  const gy = y % 32;
  if (gx < 1 || gy < 1) {
    r *= 0.74;
    gc *= 0.74;
    b *= 0.74;
  }
  if (gx === 1 || gy === 1) {
    r += 10;
    gc += 10;
    b += 9;
  }
  const streak = fbm(u, v, 4, 3, 1474);
  if (streak > 0.64) {
    const d = smoothstep(0.64, 0.9, streak);
    r += 12 * d;
    gc += 10 * d;
    b += 8 * d;
  }
  return [r, gc, b];
}

function wallpaperDamask(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 1481);
  let color = [34 + n * 10, 46 + n * 12, 72 + n * 14];
  const gx = mod(x, 16) - 8;
  const gy = mod(y, 16) - 8;
  const d = Math.hypot(gx, gy);
  const petal = 4.6 + Math.cos(Math.atan2(gy, gx) * 6) * 1.4;
  if (d < petal) color = [142 + n * 20, 116 + n * 18, 58 + n * 14];
  if (d < 1.8) color = [190 + n * 18, 158 + n * 16, 84 + n * 12];
  const ring = Math.abs(gx) + Math.abs(gy);
  if (ring > 8.2 && ring < 9.0) color = [96, 88, 52];
  const g = grain(x, y, 1482);
  return color.map((c) => c + g * 6);
}

function wallpaperPeeling(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 4, 1491);
  let color = [176 + n * 18, 160 + n * 16, 128 + n * 14];
  if (mod(x, 12) < 3) color = [150, 132, 102];

  const tear = fbm(u, v, 4, 4, 1492);
  if (tear > 0.62) {
    const d = smoothstep(0.62, 0.8, tear);
    let pr = 124 + n * 26;
    let pg = 118 + n * 24;
    let pb = 108 + n * 22;
    if (mod(y, 8) < 1 || mod(x + (Math.floor(y / 8) % 2) * 8, 16) < 1) {
      pr *= 0.8;
      pg *= 0.8;
      pb *= 0.8;
    }
    color = [lerp(color[0], pr, d), lerp(color[1], pg, d), lerp(color[2], pb, d)];
    if (tear > 0.6 && tear < 0.635) color = [230, 226, 210];
  }
  if (n > 0.62) {
    const d = smoothstep(0.62, 0.85, n);
    color = color.map((c) => c * (1 - 0.2 * d));
  }
  const g = grain(x, y, 1493);
  return color.map((c) => c + g * 7);
}

function bookshelf(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 1501);
  let r = 92 + n * 22;
  let gc = 64 + n * 16;
  let b = 38 + n * 10;

  const by = y % 32;
  const row = Math.floor(y / 32);
  const shelfBand = by < 4 || by > 27;
  if (shelfBand) {
    r = 70 + n * 14;
    gc = 48 + n * 10;
    b = 28 + n * 6;
  } else if (x >= 3 && x <= 60) {
    const col = Math.floor((x - 3) / 4);
    const bx = (x - 3) % 4;
    const tone = hash2(col, row, 1502);
    const h = 6 + Math.floor(hash2(col, row, 1503) * 18);
    if (by >= 27 - h) {
      const palette = [
        [152, 42, 42], [44, 86, 142], [44, 112, 66], [170, 142, 52],
        [112, 58, 132], [184, 184, 176], [54, 54, 58],
      ];
      const c = palette[Math.floor(tone * palette.length) % palette.length];
      r = c[0] + n * 10;
      gc = c[1] + n * 10;
      b = c[2] + n * 10;
      if (bx === 0) {
        r *= 0.7;
        gc *= 0.7;
        b *= 0.7;
      }
      if (bx === 3) {
        r *= 0.55;
        gc *= 0.55;
        b *= 0.55;
      }
      if (by === 27 - h) {
        r += 20;
        gc += 20;
        b += 18;
      }
    }
  }
  return [r, gc, b];
}

function curtain(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 3, 1511);
  const fold = Math.sin((TAU * x) / 16 + Math.sin(v * 4) * 0.8);
  const shade = 0.55 + 0.45 * (0.5 + 0.5 * fold);
  let r = 120 * shade + n * 18;
  let gc = 18 * shade + n * 6;
  let b = 28 * shade + n * 6;
  if (mod(x, 16) > 7.2 && mod(x, 16) < 8.2) {
    r += 14;
    gc += 8;
    b += 4;
  }
  return [r, gc, b];
}

function doorWood(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 3, 1521);
  if (x < 3 || x > 60 || y < 3 || y > 60) {
    const c = 58 + n * 14;
    return [c * 1.04, c * 0.9, c * 0.72];
  }
  const warp = fbm(u, v, 4, 2, 1522) * 3;
  const grainLine = Math.sin(y * 0.7 + warp);
  let r = 118 + n * 20 + grainLine * 6;
  let gc = 78 + n * 14 + grainLine * 4;
  let b = 46 + n * 9 + grainLine * 3;

  const panelA = inRect(x, y, 8, 8, 48, 20);
  const panelB = inRect(x, y, 8, 34, 48, 20);
  if (panelA || panelB) {
    if (x === 8 || y === 8 || y === 34) {
      r += 20;
      gc += 14;
      b += 8;
    } else if (x === 55 || (panelA && y === 27) || (panelB && y === 53)) {
      r *= 0.74;
      gc *= 0.74;
      b *= 0.74;
    }
  }

  const d = Math.hypot(x - 54, y - 32);
  if (d < 3) {
    r = d < 1.4 ? 220 : 160;
    gc = d < 1.4 ? 176 : 112;
    b = d < 1.4 ? 86 : 52;
  }
  return [r, gc, b];
}

function doorGarage(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 14, 3, 1531);
  const g = grain(x, y, 1532);
  let r = 112 + n * 16 + g * 8;
  let gc = 116 + n * 16 + g * 8;
  let b = 120 + n * 15 + g * 7;

  const sy = y % 8;
  if (sy < 1) {
    r *= 0.6;
    gc *= 0.6;
    b *= 0.6;
  }
  if (sy === 1) {
    r += 16;
    gc += 16;
    b += 15;
  }
  if (sy === 7) {
    r *= 0.86;
    gc *= 0.86;
    b *= 0.86;
  }
  if (x % 32 < 1) {
    r *= 0.7;
    gc *= 0.7;
    b *= 0.7;
  }
  if (inRect(x, y, 28, 44, 9, 7)) {
    r = 42;
    gc = 44;
    b = 46;
    if (y === 45) {
      r = 70;
      gc = 72;
      b = 74;
    }
  }
  if (y > 50) {
    const d = (y - 50) / 14;
    r = lerp(r, 108, d * 0.5);
    gc = lerp(gc, 62, d * 0.5);
    b = lerp(b, 34, d * 0.5);
  }
  return [r, gc, b];
}

function doorElevator(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 20, 3, 1541);
  const g = grain(x, y, 1542);
  const c = 128 + n * 16 + g * 8;
  let r = c;
  let gc = c * 1.02;
  let b = c * 1.06;
  if (x < 2 || x > 61) {
    const sc = 64 + n * 12;
    return [sc, sc * 1.02, sc * 1.05];
  }
  if (x === 31 || x === 32) {
    r *= 0.55;
    gc *= 0.55;
    b *= 0.55;
  }
  const brush = fbm(u, v, 26, 2, 1543) - 0.5;
  r += brush * 7;
  gc += brush * 7;
  b += brush * 6;
  if (inRect(x, y, 24, 6, 16, 7)) {
    r = 16;
    gc = 18;
    b = 20;
    if (x > 26 && x < 37 && (y === 8 || y === 9)) {
      r = 232;
      gc = 126;
      b = 36;
    }
  }
  if (y > 56) {
    r *= 0.82;
    gc *= 0.82;
    b *= 0.84;
  }
  return [r, gc, b];
}

function windowShop(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 3, 1551);
  if (x < 4 || x > 59 || y < 4 || y > 59) {
    const c = 86 + n * 18;
    return [c, c * 0.98, c * 0.94];
  }
  if (x < 8 || x > 55 || y < 8 || y > 55) {
    const c = 42 + n * 10;
    return [c * 1.02, c, c * 0.96];
  }
  const t = (y - 8) / 48;
  let r = lerp(70, 34, t) + n * 10;
  let gc = lerp(104, 54, t) + n * 10;
  let b = lerp(124, 70, t) + n * 10;
  const refl = mod(x + y, 32);
  if (refl < 4) {
    const d = 1 - refl / 4;
    r += 60 * d;
    gc += 62 * d;
    b += 58 * d;
  }
  if (inRect(x, y, 14, 12, 36, 10)) {
    r = 56;
    gc = 128;
    b = 70;
    if (x > 18 && x < 46 && y > 15 && y < 18) {
      r = 226;
      gc = 238;
      b = 228;
    }
  }
  return [r, gc, b];
}

function windowBroken(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 3, 1561);
  if (x < 6 || x > 57 || y < 6 || y > 57) {
    const c = 110 + n * 20;
    return [c * 1.01, c, c * 0.95];
  }
  if (x < 10 || x > 53 || y < 10 || y > 53) {
    const c = 46 + n * 10;
    return [c, c, c * 0.96];
  }
  let r = 18 + n * 10;
  let gc = 20 + n * 10;
  let b = 24 + n * 12;
  const dx = x - 20;
  const dy = y - 24;
  const ang = Math.atan2(dy, dx);
  const rad = Math.hypot(dx, dy);
  if (rad < 3) {
    r = 60;
    gc = 64;
    b = 70;
  }
  if (Math.abs(Math.sin(ang * 7)) > 0.94 && rad > 2 && rad < 46) {
    const edge = 1 - rad / 46;
    r += 70 * edge;
    gc += 74 * edge;
    b += 76 * edge;
  }
  if (rad > 40 && rad < 48 && Math.sin(ang * 13) > 0.5) {
    r += 36;
    gc += 40;
    b += 44;
  }
  return [r, gc, b];
}

function shutterMetal(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 1571);
  const g = grain(x, y, 1572);
  let r = 96 + n * 14 + g * 7;
  let gc = 100 + n * 14 + g * 7;
  let b = 102 + n * 13 + g * 6;
  const sy = y % 6;
  if (sy < 1) {
    r *= 0.55;
    gc *= 0.55;
    b *= 0.55;
  }
  if (sy === 1) {
    r += 18;
    gc += 18;
    b += 17;
  }
  if (sy === 5) {
    r *= 0.85;
    gc *= 0.85;
    b *= 0.85;
  }
  if (x < 2 || x > 61) {
    const c = 56 + n * 10;
    return [c, c * 1.02, c * 1.04];
  }
  const rust = fbm(u, v, 5, 4, 1573);
  if (rust > 0.68) {
    const d = smoothstep(0.68, 0.9, rust);
    r = lerp(r, 112, d * 0.6);
    gc = lerp(gc, 60, d * 0.6);
    b = lerp(b, 32, d * 0.6);
  }
  if (inRect(x, y, 26, 54, 12, 4)) {
    r = 30;
    gc = 32;
    b = 34;
  }
  return [r, gc, b];
}

function screenMonitor(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 16, 3, 1581);
  if (x < 5 || x > 58 || y < 5 || y > 58) {
    const c = 58 + n * 12;
    return [c * 0.98, c, c * 1.04];
  }
  let r = 12 + n * 8;
  let gc = 26 + n * 10;
  let b = 38 + n * 14;
  if (y > 8 && y < 13) {
    r = 24;
    gc = 92;
    b = 120;
  }
  if (inRect(x, y, 10, 16, 18, 7)) {
    r = 60;
    gc = 180;
    b = 220;
  }
  if (inRect(x, y, 34, 30, 20, 16)) {
    r = 30;
    gc = 70;
    b = 90;
    if ((x + y) % 3 === 0) {
      r = 90;
      gc = 170;
      b = 190;
    }
  }
  if (y >= 18 && y < 52 && x > 8 && x < 56) {
    const col = Math.floor((x - 8) / 6);
    if (y === 22 + (col % 4) * 6) {
      r = 70;
      gc = 184;
      b = 150;
    }
  }
  if (y % 2 === 0) {
    r *= 0.8;
    gc *= 0.85;
    b *= 0.85;
  }
  if (x > 52 && x < 57 && y < 20) {
    r += 20;
    gc += 20;
    b += 20;
  }
  return [r, gc, b];
}

function keypad(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 20, 3, 1591);
  const c = 64 + n * 14 + grain(x, y, 1592) * 7;
  let r = c * 0.98;
  let gc = c * 1.02;
  let b = c * 1.06;

  if (x < 3 || x > 60 || y < 3 || y > 60) {
    r *= 0.8;
    gc *= 0.8;
    b *= 0.8;
  }
  if (inRect(x, y, 14, 7, 36, 12)) {
    r = 18;
    gc = 30;
    b = 28;
    if (y > 9 && y < 13 && x > 17 && x < 47) {
      r = 72;
      gc = 200;
      b = 120;
    }
  }
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 3; col++) {
      const bx = 16 + col * 11;
      const by = 24 + row * 9;
      if (inRect(x, y, bx, by, 8, 7)) {
        const edge = x === bx || y === by || x === bx + 7 || y === by + 6;
        if (edge) {
          r = 38;
          gc = 40;
          b = 42;
        } else {
          r = 110;
          gc = 114;
          b = 118;
          if (x === bx + 1 || y === by + 1) {
            r = 150;
            gc = 154;
            b = 156;
          }
        }
        if (x === bx + 2 && y === by + 2 && row === 3 && col === 2) {
          r = 200;
          gc = 60;
          b = 50;
        }
      }
    }
  }
  return [r, gc, b];
}

function solarPanel(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 16, 3, 1601);
  const g = grain(x, y, 1602);
  if (x < 3 || x > 60 || y < 3 || y > 60) {
    const c = 80 + n * 12 + g * 6;
    return [c, c * 1.02, c * 1.05];
  }
  const gx = (x - 3) % 15;
  const gy = (y - 3) % 15;
  const cx = Math.floor((x - 3) / 15);
  const cy = Math.floor((y - 3) / 15);
  if (gx === 0 || gy === 0) {
    const c = 32 + n * 8;
    return [c, c * 1.1, c * 1.25];
  }
  const tone = hash2(cx, cy, 1603);
  let r = 18 + tone * 8 + n * 8;
  let gc = 42 + tone * 12 + n * 12;
  let b = 88 + tone * 20 + n * 18;
  const refl = mod(x + y, 30);
  if (refl < 5) {
    const d = 1 - refl / 5;
    r += 26 * d;
    gc += 34 * d;
    b += 44 * d;
  }
  if (gx === 7 || gx === 8) {
    r = 110;
    gc = 114;
    b = 120;
  }
  return [r, gc, b];
}

function hazardRed(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 8, 4, 1611);
  const g = grain(x, y, 1612);
  const white = mod(x + y, 16) < 8;
  let r = white ? 206 : 166;
  let gc = white ? 202 : 32;
  let b = white ? 190 : 36;
  r += n * 18 - 6 + g * 10;
  gc += n * 16 - 5 + g * 9;
  b += n * 14 - 4 + g * 8;
  const wear = fbm(u, v, 5, 4, 1613);
  if (wear > 0.62) {
    const d = smoothstep(0.62, 0.88, wear);
    r = lerp(r, 90 + g * 10, d * 0.7);
    gc = lerp(gc, 88 + g * 10, d * 0.7);
    b = lerp(b, 84 + g * 8, d * 0.7);
  }
  if (mod(x, 32) < 1) {
    r *= 0.72;
    gc *= 0.72;
    b *= 0.72;
  }
  return [r, gc, b];
}

function biohazard(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 12, 3, 1621);
  const g = grain(x, y, 1622);
  let r = 76 + n * 16 + g * 8;
  let gc = 80 + n * 16 + g * 8;
  let b = 78 + n * 15 + g * 7;

  if (inRect(x, y, 6, 6, 52, 52)) {
    r = 194 + n * 16;
    gc = 168 + n * 14;
    b = 38 + n * 8;
    if (x === 6 || y === 6 || x === 57 || y === 57) {
      r = 40;
      gc = 38;
      b = 30;
    }
    const dx = x - 32;
    const dy = y - 32;
    const d = Math.hypot(dx, dy);
    let mark = d < 5.5;
    if (d > 7 && d < 18) {
      for (let i = 0; i < 3; i++) {
        const a = (i * TAU) / 3 - Math.PI / 2;
        const ox = Math.cos(a) * 11;
        const oy = Math.sin(a) * 11;
        if (Math.hypot(dx - ox, dy - oy) < 8.5) mark = true;
      }
    }
    if (mark) {
      r = 30;
      gc = 28;
      b = 22;
    }
  }
  return [r, gc, b];
}

function poster(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 16, 3, 1631);
  if (x < 4 || x > 59 || y < 4 || y > 59) {
    const c = 96 + n * 16;
    return [c, c * 0.98, c * 0.92];
  }
  let r = lerp(148, 64, y / SIZE) + n * 12;
  let gc = lerp(72, 24, y / SIZE) + n * 10;
  let b = lerp(54, 60, y / SIZE) + n * 10;
  const d = Math.hypot(x - 32, y - 26);
  if (d < 14) {
    r = 214 + n * 10;
    gc = 150 + n * 10;
    b = 48 + n * 10;
  }
  if (d < 7) {
    r = 52;
    gc = 70;
    b = 110;
  }
  if (y > 46 && y < 50 && x > 10 && x < 54) {
    r = 222;
    gc = 214;
    b = 190;
  }
  if (y > 53 && y < 56 && x > 14 && x < 50) {
    r = 170;
    gc = 164;
    b = 148;
  }
  if (y > 54 && x > 50 && (x - 50) + (y - 54) > 10) {
    r = 100;
    gc = 94;
    b = 82;
  }
  return [r, gc, b];
}

function graffiti(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 4, 1641);
  const c = 118 + n * 26 + grain(x, y, 1642) * 9;
  let r = c * 1.01;
  let gc = c;
  let b = c * 0.96;

  const tag1 = Math.abs(y - (26 + Math.sin(x * 0.18) * 6));
  if (tag1 < 3) {
    const glow = 1 - tag1 / 3;
    r = lerp(r, 214, glow * 0.8);
    gc = lerp(gc, 42, glow * 0.8);
    b = lerp(b, 110, glow * 0.8);
  }
  const tag2 = Math.abs(y - (40 + Math.cos(x * 0.15) * 5));
  if (tag2 < 2.5) {
    const glow = 1 - tag2 / 2.5;
    r = lerp(r, 44, glow * 0.8);
    gc = lerp(gc, 160, glow * 0.8);
    b = lerp(b, 190, glow * 0.8);
  }
  if (Math.abs(x - 42) < 2 && y > 10 && y < 36) {
    r = lerp(r, 220, 0.7);
    gc = lerp(gc, 190, 0.7);
    b = lerp(b, 52, 0.7);
  }
  if (x % 17 === 6 && y > 30 && y < 52) {
    r = lerp(r, 40, 0.6);
    gc = lerp(gc, 40, 0.6);
    b = lerp(b, 44, 0.6);
  }
  if (hash2(x, y, 1643) > 0.96) {
    r += 20;
    gc += 16;
    b += 14;
  }
  return [r, gc, b];
}

function vendingMachine(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 16, 3, 1651);
  const g = grain(x, y, 1652);
  let r = 128 + n * 16 + g * 7;
  let gc = 32 + n * 8 + g * 4;
  let b = 38 + n * 8 + g * 4;

  if (x < 2 || x > 61 || y < 2 || y > 61) {
    r = 52;
    gc = 30;
    b = 32;
  }
  if (inRect(x, y, 6, 6, 36, 36)) {
    r = 18;
    gc = 24;
    b = 30;
    for (let row = 0; row < 4; row++) {
      const sy = 10 + row * 8;
      if (y >= sy && y < sy + 6 && x > 8 && x < 40) {
        const col = Math.floor((x - 8) / 4);
        const tone = hash2(col, row, 1653);
        const palette = [
          [210, 70, 60], [60, 140, 210], [220, 190, 50], [70, 170, 80], [190, 90, 190],
        ];
        const c = palette[Math.floor(tone * palette.length) % palette.length];
        r = c[0];
        gc = c[1];
        b = c[2];
        if ((x - 8) % 4 === 0) {
          r *= 0.75;
          gc *= 0.75;
          b *= 0.75;
        }
      }
      if (y === sy + 6 && x > 8 && x < 40) {
        r = 80;
        gc = 84;
        b = 88;
      }
    }
  }
  if (inRect(x, y, 46, 8, 10, 34)) {
    r = 24;
    gc = 26;
    b = 28;
    if (y % 5 === 0 && x > 48 && x < 54) {
      r = 90;
      gc = 200;
      b = 120;
    }
  }
  if (inRect(x, y, 47, 46, 8, 10)) {
    r = 200;
    gc = 200;
    b = 190;
  }
  if (inRect(x, y, 6, 50, 36, 8)) {
    r = 20;
    gc = 20;
    b = 22;
  }
  return [r, gc, b];
}

function arcadeMachine(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 16, 3, 1661);
  let r = 48 + n * 12;
  let gc = 38 + n * 10;
  let b = 66 + n * 14;

  if (y < 12 && x > 4 && x < 59) {
    r = 180 + n * 20;
    gc = 52 + n * 10;
    b = 120 + n * 16;
    if ((x + y) % 8 < 2) {
      r = 240;
      gc = 200;
      b = 80;
    }
  }
  if (inRect(x, y, 8, 15, 44, 26)) {
    const c = 12 + n * 6;
    r = c;
    gc = c * 1.6;
    b = c * 2.2;
    if (y % 2 === 0) {
      r *= 0.8;
      gc *= 0.8;
      b *= 0.8;
    }
    if (inRect(x, y, 12, 20, 14, 6)) {
      r = 60;
      gc = 200;
      b = 90;
    }
    if (inRect(x, y, 32, 28, 12, 8)) {
      r = 210;
      gc = 70;
      b = 60;
    }
  }
  if (y > 44 && y < 54 && x > 6 && x < 57) {
    r = 30;
    gc = 30;
    b = 34;
    if (Math.hypot(x - 20, y - 49) < 4) {
      r = 200;
      gc = 40;
      b = 40;
    }
    for (const bx of [34, 42, 50]) {
      if (Math.hypot(x - bx, y - 49) < 2.5) {
        const palette = [[220, 70, 60], [60, 180, 220], [220, 190, 50]];
        const c = palette[((bx / 8) | 0) % 3];
        r = c[0];
        gc = c[1];
        b = c[2];
      }
    }
  }
  if (y > 55) {
    r = 36 + n * 10;
    gc = 28 + n * 8;
    b = 48 + n * 10;
  }
  return [r, gc, b];
}

function barrelMetal(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 10, 4, 1671);
  const g = grain(x, y, 1672);
  const c = 92 + n * 18 + g * 8;
  let r = c * 1.02;
  let gc = c;
  let b = c * 0.96;

  for (const ry of [8, 30, 52]) {
    const d = Math.abs(y - ry);
    if (d < 2) {
      r += 26 - d * 8;
      gc += 26 - d * 8;
      b += 24 - d * 8;
    }
    if (d >= 2 && d < 3) {
      r *= 0.7;
      gc *= 0.7;
      b *= 0.7;
    }
  }
  if (x < 2) {
    r *= 0.7;
    gc *= 0.7;
    b *= 0.7;
  }
  const rust = fbm(u, v, 4, 4, 1673);
  if (rust > 0.58) {
    const d = smoothstep(0.58, 0.85, rust);
    r = lerp(r, 120, d * 0.75);
    gc = lerp(gc, 64, d * 0.75);
    b = lerp(b, 30, d * 0.75);
  }
  if (y > 38 && y < 46) {
    r = lerp(r, 150, 0.3);
    gc = lerp(gc, 120, 0.3);
    b = lerp(b, 36, 0.3);
  }
  return [r, gc, b];
}

function alienFlesh(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 5, 4, 1681);
  const fine = fbm(u, v, 18, 3, 1682);
  let r = 74 + n * 44 + fine * 16;
  let gc = 32 + n * 30 + fine * 10;
  let b = 62 + n * 34 + fine * 12;

  const vein = Math.abs(fbm(u, v, 4, 4, 1683) - 0.5);
  if (vein < 0.012) {
    const d = 1 - vein / 0.012;
    r = lerp(r, 150, d);
    gc = lerp(gc, 52, d);
    b = lerp(b, 110, d);
  }
  const cell = 8;
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  if (hash2(cx, cy, 1684) > 0.82) {
    const dx = (x % cell) - 4;
    const dy = (y % cell) - 4;
    const d = Math.hypot(dx, dy);
    if (d < 2.6) {
      r = lerp(r, 190, 0.6);
      gc = lerp(gc, 110, 0.6);
      b = lerp(b, 150, 0.6);
      if (d < 1) {
        r = 230;
        gc = 180;
        b = 210;
      }
    }
  }
  if (hash2(x, y, 1685) > 0.985) {
    r *= 0.5;
    gc *= 0.45;
    b *= 0.5;
  }
  return [r, gc, b];
}

function slime(x, y) {
  const u = x / SIZE;
  const v = y / SIZE;
  const n = fbm(u, v, 5, 4, 1691);
  let wave = Math.sin(TAU * (3 * u + 2 * v));
  wave += 0.6 * Math.sin(TAU * (4 * u - 3 * v) + 2);
  wave += 0.4 * Math.sin(TAU * (2 * u + 5 * v) + 4);
  wave /= 2;
  const depth = 0.5 + 0.5 * wave;
  let r = lerp(22, 40, depth) + n * 12;
  let gc = lerp(78, 142, depth) + n * 26;
  let b = lerp(18, 30, depth) + n * 8;

  const bx = mod(x, 16) - 8;
  const by = mod(y, 16) - 8;
  const bd = Math.hypot(bx, by);
  if (bd < 3.4) {
    const d = 1 - bd / 3.4;
    r += 40 * d;
    gc += 60 * d;
    b += 20 * d;
  }
  if (bd > 3.4 && bd < 4.2) {
    r *= 0.7;
    gc *= 0.72;
    b *= 0.7;
  }
  const gloss = Math.sin(TAU * (u * 2 - v * 3) + n * 4);
  if (gloss > 0.86) {
    const d = (gloss - 0.86) / 0.14;
    r += 30 * d;
    gc += 50 * d;
    b += 20 * d;
  }
  return [r, gc, b];
}

const TEXTURES = [
  // Original pack (kept as-is).
  { id: 'brick_red', file: 'brick_red.png', label: 'Красный кирпич', worldScale: 1.6, generate: redBrick },
  { id: 'brick_gray', file: 'brick_gray.png', label: 'Серый кирпич', worldScale: 1.6, generate: grayBrick },
  { id: 'concrete', file: 'concrete.png', label: 'Бетонная стена', worldScale: 2.4, generate: concrete },
  { id: 'rust_metal', file: 'rust_metal.png', label: 'Ржавое железо', worldScale: 2.0, generate: rustMetal },
  { id: 'wood', file: 'wood.png', label: 'Деревянные доски', worldScale: 2.0, generate: woodPlanks },
  { id: 'water', file: 'water.png', label: 'Поверхность воды', worldScale: 3.6, animated: true, generate: water },
  { id: 'grass', file: 'grass.png', label: 'Поверхность травы', worldScale: 2.8, generate: grass },
  { id: 'asphalt', file: 'asphalt.png', label: 'Поверхность асфальта', worldScale: 3.0, generate: asphalt },

  // House walls.
  { id: 'brick_white', file: 'brick_white.png', label: 'Белый кирпич', worldScale: 1.6, generate: whiteBrick },
  { id: 'plaster_wall', file: 'plaster_wall.png', label: 'Штукатурка', worldScale: 2.6, generate: plasterWall },
  { id: 'siding_wood', file: 'siding_wood.png', label: 'Деревянный сайдинг', worldScale: 2.2, generate: woodSiding },
  { id: 'panel_facade', file: 'panel_facade.png', label: 'Панельный фасад', worldScale: 3.2, generate: panelFacade },
  { id: 'wallpaper_stripe', file: 'wallpaper_stripe.png', label: 'Обои в полоску', worldScale: 2.4, generate: wallpaperStripe },
  { id: 'wallpaper_floral', file: 'wallpaper_floral.png', label: 'Обои с цветами', worldScale: 2.4, generate: wallpaperFloral },
  { id: 'stone_wall', file: 'stone_wall.png', label: 'Каменная кладка', worldScale: 2.4, generate: stoneWall },

  // Windows and doors.
  { id: 'window_frame', file: 'window_frame.png', label: 'Окно', worldScale: 3.0, generate: (x, y) => windowPane(x, y, false) },
  { id: 'window_lit', file: 'window_lit.png', label: 'Светящееся окно', worldScale: 3.0, generate: (x, y) => windowPane(x, y, true) },
  { id: 'door_metal', file: 'door_metal.png', label: 'Металлическая дверь', worldScale: 2.2, generate: metalDoor },

  // Roofs.
  { id: 'roof_tile', file: 'roof_tile.png', label: 'Черепичная крыша', worldScale: 2.4, generate: roofTiles },
  { id: 'roof_shingle', file: 'roof_shingle.png', label: 'Крыша из гонта', worldScale: 2.2, generate: roofShingles },
  { id: 'roof_metal', file: 'roof_metal.png', label: 'Железная крыша', worldScale: 2.8, generate: roofMetal },
  { id: 'roof_slate', file: 'roof_slate.png', label: 'Сланцевая крыша', worldScale: 2.2, generate: roofSlate },

  // Tech and server surfaces.
  { id: 'circuit_board', file: 'circuit_board.png', label: 'Плата', worldScale: 1.2, generate: circuitBoard },
  { id: 'server_rack', file: 'server_rack.png', label: 'Серверная стойка', worldScale: 1.6, generate: serverRack },
  { id: 'cable_panel', file: 'cable_panel.png', label: 'Патч-панель', worldScale: 1.4, generate: cablePanel },
  { id: 'tech_panel', file: 'tech_panel.png', label: 'Панель управления', worldScale: 1.8, generate: techPanel },

  // Floors and interiors.
  { id: 'wood_floor', file: 'wood_floor.png', label: 'Дощатый пол', worldScale: 2.6, generate: woodFloor },
  { id: 'tile_floor', file: 'tile_floor.png', label: 'Шахматный пол', worldScale: 2.4, generate: tileFloor },
  { id: 'tile_bath', file: 'tile_bath.png', label: 'Кафельная плитка', worldScale: 2.0, generate: tileBath },
  { id: 'metal_plate', file: 'metal_plate.png', label: 'Рифлёный металл', worldScale: 2.4, generate: metalPlate },
  { id: 'grate_vent', file: 'grate_vent.png', label: 'Вентиляционная решётка', worldScale: 1.6, generate: grateVent },
  { id: 'hazard_stripes', file: 'hazard_stripes.png', label: 'Аварийные полосы', worldScale: 2.0, generate: hazardStripes },
  { id: 'locker_metal', file: 'locker_metal.png', label: 'Металлические шкафчики', worldScale: 2.2, generate: lockerMetal },
  { id: 'cabinet_wood', file: 'cabinet_wood.png', label: 'Деревянный шкаф', worldScale: 2.2, generate: cabinetWood },
  { id: 'crate_wood', file: 'crate_wood.png', label: 'Деревянный ящик', worldScale: 2.0, generate: crateWood },
  { id: 'office_partition', file: 'office_partition.png', label: 'Офисная перегородка', worldScale: 2.4, generate: officePartition },

  // Ground and water.
  { id: 'grass_dry', file: 'grass_dry.png', label: 'Сухая трава', worldScale: 2.8, generate: grassDry },
  { id: 'moss', file: 'moss.png', label: 'Мшистая земля', worldScale: 2.6, generate: mossGround },
  { id: 'water_swamp', file: 'water_swamp.png', label: 'Болотная вода', worldScale: 3.4, animated: true, generate: swampWater },
  { id: 'water_deep', file: 'water_deep.png', label: 'Глубокая вода', worldScale: 3.8, animated: true, generate: deepWater },

  // Nature and terrain.
  { id: 'dirt', file: 'dirt.png', label: 'Земля', worldScale: 2.6, generate: dirt },
  { id: 'gravel', file: 'gravel.png', label: 'Гравий', worldScale: 2.4, generate: gravel },
  { id: 'sand', file: 'sand.png', label: 'Песок', worldScale: 3.0, generate: sand },
  { id: 'snow', file: 'snow.png', label: 'Снег', worldScale: 3.0, generate: snow },
  { id: 'ice', file: 'ice.png', label: 'Лёд', worldScale: 2.8, generate: ice },
  { id: 'rock', file: 'rock.png', label: 'Скала', worldScale: 2.8, generate: rock },
  { id: 'mossy_stone', file: 'mossy_stone.png', label: 'Замшелый камень', worldScale: 2.6, generate: mossyStone },
  { id: 'fallen_leaves', file: 'fallen_leaves.png', label: 'Опавшие листья', worldScale: 2.4, generate: fallenLeaves },
  { id: 'hedge', file: 'hedge.png', label: 'Живая изгородь', worldScale: 2.2, generate: hedge },
  { id: 'bark', file: 'bark.png', label: 'Кора дерева', worldScale: 2.0, generate: bark },
  { id: 'lava', file: 'lava.png', label: 'Лава', worldScale: 3.0, animated: true, generate: lava },
  { id: 'toxic_water', file: 'toxic_water.png', label: 'Токсичная вода', worldScale: 3.4, animated: true, generate: toxicWater },

  // City and outdoor details.
  { id: 'sidewalk', file: 'sidewalk.png', label: 'Тротуарная плитка', worldScale: 2.4, generate: sidewalk },
  { id: 'road_line', file: 'road_line.png', label: 'Дорога с разметкой', worldScale: 3.2, generate: roadLine },
  { id: 'manhole', file: 'manhole.png', label: 'Канализационный люк', worldScale: 2.0, generate: manhole },
  { id: 'corrugated', file: 'corrugated.png', label: 'Профнастил', worldScale: 2.4, generate: corrugated },
  { id: 'pipes', file: 'pipes.png', label: 'Трубы', worldScale: 2.2, generate: pipes },
  { id: 'concrete_stained', file: 'concrete_stained.png', label: 'Загрязнённый бетон', worldScale: 2.6, generate: concreteStained },
  { id: 'brick_fireplace', file: 'brick_fireplace.png', label: 'Печной кирпич', worldScale: 1.8, generate: brickFireplace },
  { id: 'solar_panel', file: 'solar_panel.png', label: 'Солнечная панель', worldScale: 2.2, generate: solarPanel },
  { id: 'hazard_red', file: 'hazard_red.png', label: 'Красно-белые полосы', worldScale: 2.0, generate: hazardRed },
  { id: 'graffiti', file: 'graffiti.png', label: 'Граффити', worldScale: 2.6, generate: graffiti },
  { id: 'poster', file: 'poster.png', label: 'Плакат', worldScale: 1.8, generate: poster },

  // Interior surfaces and fixtures.
  { id: 'ceiling_panel', file: 'ceiling_panel.png', label: 'Потолочная панель', worldScale: 2.2, generate: ceilingPanel },
  { id: 'ceiling_light', file: 'ceiling_light.png', label: 'Потолочный светильник', worldScale: 1.6, generate: ceilingLight },
  { id: 'fluorescent_light', file: 'fluorescent_light.png', label: 'Люминесцентная лампа', worldScale: 1.8, generate: fluorescentLight },
  { id: 'carpet_office', file: 'carpet_office.png', label: 'Офисный ковролин', worldScale: 2.8, generate: carpetOffice },
  { id: 'carpet_red', file: 'carpet_red.png', label: 'Красный ковёр', worldScale: 2.6, generate: carpetRed },
  { id: 'marble', file: 'marble.png', label: 'Мрамор', worldScale: 2.4, generate: marble },
  { id: 'granite', file: 'granite.png', label: 'Гранит', worldScale: 2.2, generate: granite },
  { id: 'parquet', file: 'parquet.png', label: 'Паркет', worldScale: 2.6, generate: parquet },
  { id: 'linoleum', file: 'linoleum.png', label: 'Линолеум', worldScale: 2.8, generate: linoleum },
  { id: 'wallpaper_damask', file: 'wallpaper_damask.png', label: 'Обои с дамаском', worldScale: 2.4, generate: wallpaperDamask },
  { id: 'wallpaper_peeling', file: 'wallpaper_peeling.png', label: 'Оторванные обои', worldScale: 2.4, generate: wallpaperPeeling },
  { id: 'bookshelf', file: 'bookshelf.png', label: 'Книжный шкаф', worldScale: 2.0, generate: bookshelf },
  { id: 'curtain', file: 'curtain.png', label: 'Шторы', worldScale: 2.2, generate: curtain },
  { id: 'door_wood', file: 'door_wood.png', label: 'Деревянная дверь', worldScale: 2.2, generate: doorWood },
  { id: 'door_garage', file: 'door_garage.png', label: 'Гаражные ворота', worldScale: 2.6, generate: doorGarage },
  { id: 'door_elevator', file: 'door_elevator.png', label: 'Дверь лифта', worldScale: 2.2, generate: doorElevator },
  { id: 'window_shop', file: 'window_shop.png', label: 'Витрина', worldScale: 3.0, generate: windowShop },
  { id: 'window_broken', file: 'window_broken.png', label: 'Разбитое окно', worldScale: 3.0, generate: windowBroken },
  { id: 'shutter_metal', file: 'shutter_metal.png', label: 'Металлические жалюзи', worldScale: 2.2, generate: shutterMetal },
  { id: 'screen_monitor', file: 'screen_monitor.png', label: 'Экран монитора', worldScale: 1.4, generate: screenMonitor },
  { id: 'keypad', file: 'keypad.png', label: 'Кодовый замок', worldScale: 1.2, generate: keypad },

  // Props and hazards.
  { id: 'biohazard', file: 'biohazard.png', label: 'Знак биологической опасности', worldScale: 1.6, generate: biohazard },
  { id: 'vending_machine', file: 'vending_machine.png', label: 'Торговый автомат', worldScale: 1.8, generate: vendingMachine },
  { id: 'arcade_machine', file: 'arcade_machine.png', label: 'Аркадный автомат', worldScale: 1.8, generate: arcadeMachine },
  { id: 'barrel_metal', file: 'barrel_metal.png', label: 'Металлическая бочка', worldScale: 1.8, generate: barrelMetal },
  { id: 'alien_flesh', file: 'alien_flesh.png', label: 'Инопланетная плоть', worldScale: 2.0, generate: alienFlesh },
  { id: 'slime', file: 'slime.png', label: 'Слизь', worldScale: 2.2, animated: true, generate: slime },
];

/* ------------------------------------------------------------------ */
/* PNG encoder                                                         */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuffer, data]);
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

function encodePNG(rgba, width, height) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ */

function composePreview(entries) {
  const columns = 8;
  const scale = 3;
  const gap = 4;
  const cell = SIZE * scale;
  const rows = Math.ceil(entries.length / columns);
  const width = columns * cell + (columns + 1) * gap;
  const height = rows * cell + (rows + 1) * gap;
  const sheet = new Uint8Array(width * height * 4);

  for (let i = 0; i < width * height; i++) {
    sheet[i * 4] = 10;
    sheet[i * 4 + 1] = 14;
    sheet[i * 4 + 2] = 12;
    sheet[i * 4 + 3] = 255;
  }

  entries.forEach((entry, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    const ox = gap + col * (cell + gap);
    const oy = gap + row * (cell + gap);
    for (let py = 0; py < cell; py++) {
      for (let px = 0; px < cell; px++) {
        const si = (Math.floor(py / scale) * SIZE + Math.floor(px / scale)) * 4;
        const di = ((oy + py) * width + (ox + px)) * 4;
        sheet[di] = entry.rgba[si];
        sheet[di + 1] = entry.rgba[si + 1];
        sheet[di + 2] = entry.rgba[si + 2];
        sheet[di + 3] = 255;
      }
    }
  });

  return { sheet, width, height };
}

/* ------------------------------------------------------------------ */

mkdirSync(OUT_DIR, { recursive: true });

const manifest = {
  format: 'huarev-texture-pack',
  version: 1,
  tileSize: SIZE,
  generatedBy: 'tools/generate-textures.mjs',
  textures: [],
};

const previewEntries = [];

for (const texture of TEXTURES) {
  const rgba = makeCanvas(texture.generate);
  const png = encodePNG(rgba, SIZE, SIZE);
  writeFileSync(join(OUT_DIR, texture.file), png);
  previewEntries.push({ id: texture.id, rgba });
  manifest.textures.push({
    id: texture.id,
    file: texture.file,
    label: texture.label,
    worldScale: texture.worldScale,
    tileSize: SIZE,
    animated: Boolean(texture.animated),
  });
  console.log(`generated ${texture.id.padEnd(18)} ${texture.file.padEnd(24)} ${png.length} bytes`);
}

writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`manifest written to ${join(OUT_DIR, 'manifest.json')}`);

const previewArg = process.argv.indexOf('--preview');
if (previewArg !== -1) {
  const previewPath = process.argv[previewArg + 1] || join(OUT_DIR, 'preview.png');
  const { sheet, width, height } = composePreview(previewEntries);
  writeFileSync(previewPath, encodePNG(sheet, width, height));
  console.log(`preview written to ${previewPath}`);
}
