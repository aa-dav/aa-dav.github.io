#!/usr/bin/env node
/**
 * HuaRev procedural texture pack generator.
 *
 * Generates eight seamless 64x64 RGBA textures and a manifest for the
 * WebGL2 texture array. Node.js built-ins only, no third-party libraries.
 *
 * Usage:
 *   node tools/generate-textures.mjs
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

const TEXTURES = [
  { id: 'brick_red', file: 'brick_red.png', label: 'Красный кирпич', worldScale: 1.6, generate: redBrick },
  { id: 'brick_gray', file: 'brick_gray.png', label: 'Серый кирпич', worldScale: 1.6, generate: grayBrick },
  { id: 'concrete', file: 'concrete.png', label: 'Бетонная стена', worldScale: 2.4, generate: concrete },
  { id: 'rust_metal', file: 'rust_metal.png', label: 'Ржавое железо', worldScale: 2.0, generate: rustMetal },
  { id: 'wood', file: 'wood.png', label: 'Деревянные доски', worldScale: 2.0, generate: woodPlanks },
  { id: 'water', file: 'water.png', label: 'Поверхность воды', worldScale: 3.6, animated: true, generate: water },
  { id: 'grass', file: 'grass.png', label: 'Поверхность травы', worldScale: 2.8, generate: grass },
  { id: 'asphalt', file: 'asphalt.png', label: 'Поверхность асфальта', worldScale: 3.0, generate: asphalt },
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

mkdirSync(OUT_DIR, { recursive: true });

const manifest = {
  format: 'huarev-texture-pack',
  version: 1,
  tileSize: SIZE,
  generatedBy: 'tools/generate-textures.mjs',
  textures: [],
};

for (const texture of TEXTURES) {
  const rgba = makeCanvas(texture.generate);
  const png = encodePNG(rgba, SIZE, SIZE);
  writeFileSync(join(OUT_DIR, texture.file), png);
  manifest.textures.push({
    id: texture.id,
    file: texture.file,
    label: texture.label,
    worldScale: texture.worldScale,
    tileSize: SIZE,
    animated: Boolean(texture.animated),
  });
  console.log(`generated ${texture.id.padEnd(11)} ${texture.file.padEnd(16)} ${png.length} bytes`);
}

writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`manifest written to ${join(OUT_DIR, 'manifest.json')}`);
