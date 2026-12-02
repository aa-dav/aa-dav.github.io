#!/usr/bin/env node
/**
 * HuaRev procedural cubemap panorama generator.
 *
 * Generates three 512x512-per-face cubemaps (plus equirectangular previews):
 *   - stars_moon  : night sky, stars, moon
 *   - sea_sun     : sea, clouds, yellow sun
 *   - night_tokyo : night skyline inspired by central Tokyo
 *
 * Node.js built-ins only.
 *
 * Usage:
 *   node tools/generate-panoramas.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'data', 'panoramas');
const PREVIEW_DIR = join(OUT_DIR, 'previews');
const SIZE = 512;
const PREVIEW_W = 512;
const PREVIEW_H = 256;
const TAU = Math.PI * 2;

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

function hash3(x, y, z, seed = 0) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2147483647) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function noise3(x, y, z, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  let fx = x - ix;
  let fy = y - iy;
  let fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  fz = fz * fz * (3 - 2 * fz);
  const c000 = hash3(ix, iy, iz, seed);
  const c100 = hash3(ix + 1, iy, iz, seed);
  const c010 = hash3(ix, iy + 1, iz, seed);
  const c110 = hash3(ix + 1, iy + 1, iz, seed);
  const c001 = hash3(ix, iy, iz + 1, seed);
  const c101 = hash3(ix + 1, iy, iz + 1, seed);
  const c011 = hash3(ix, iy + 1, iz + 1, seed);
  const c111 = hash3(ix + 1, iy + 1, iz + 1, seed);
  const x00 = lerp(c000, c100, fx);
  const x10 = lerp(c010, c110, fx);
  const x01 = lerp(c001, c101, fx);
  const x11 = lerp(c011, c111, fx);
  return lerp(lerp(x00, x10, fy), lerp(x01, x11, fy), fz);
}

function fbm3(x, y, z, octaves = 3, seed = 0) {
  let sum = 0;
  let norm = 0;
  let amp = 1;
  for (let o = 0; o < octaves; o++) {
    const p = 2 ** o;
    sum += amp * noise3(x * p, y * p, z * p, seed + o * 137);
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function dirToLonLat(dir) {
  return {
    lon: Math.atan2(dir[0], -dir[2]),
    lat: Math.asin(clamp(dir[1], -1, 1)),
  };
}

function faceDirection(face, u, v) {
  const s = u * 2 - 1;
  const t = v * 2 - 1;
  switch (face) {
    case 'px': return normalize3(1, -t, -s);
    case 'nx': return normalize3(-1, -t, s);
    case 'py': return normalize3(s, 1, t);
    case 'ny': return normalize3(s, -1, -t);
    case 'pz': return normalize3(s, -t, 1);
    case 'nz': return normalize3(-s, -t, -1);
    default: return [0, 0, -1];
  }
}

function previewDirection(u, v) {
  const lon = u * TAU;
  const lat = (0.5 - v) * Math.PI;
  const cosLat = Math.cos(lat);
  return [cosLat * Math.sin(lon), Math.sin(lat), -cosLat * Math.cos(lon)];
}

/* ------------------------------------------------------------------ */
/* Procedural panoramas                                                */
/* ------------------------------------------------------------------ */

function starsMoon(dir) {
  const { lat } = dirToLonLat(dir);
  const up = clamp((dir[1] + 0.25) / 1.25);
  let color = mix([4, 7, 16], [10, 18, 38], up);
  color = mix(color, [22, 30, 64], clamp(0.5 + 0.5 * Math.sin(lat * 3.0)));

  // Faint galactic band.
  const band = Math.exp(-Math.pow((dir[1] * 0.95 - dir[0] * 0.25 + dir[2] * 0.12) * 5.2, 2));
  color[0] += band * 18;
  color[1] += band * 19;
  color[2] += band * 30;

  // Stars on a stable 3D grid. Direction-based hashing keeps cubemap seams
  // invisible (except where a star lands exactly on a face border).
  const sx = Math.floor(dir[0] * 340 + 1000);
  const sy = Math.floor(dir[1] * 340 + 1000);
  const sz = Math.floor(dir[2] * 340 + 1000);
  const star = hash3(sx, sy, sz, 31);
  const starTone = hash3(sy, sz, sx, 77);
  if (star > 0.9965 && dir[1] > -0.15) {
    const power = (star - 0.9965) / 0.0035;
    const brightness = 0.45 + power * 0.9;
    color = mix(color, starTone > 0.8 ? [230, 220, 190] : [210, 225, 255], brightness);
  }
  // A few brighter stars.
  const bright = hash3(Math.floor(dir[0] * 90), Math.floor(dir[1] * 90), Math.floor(dir[2] * 90), 91);
  if (bright > 0.994 && dir[1] > 0) {
    color = mix(color, [255, 248, 220], 0.85);
  }

  // Moon: pale disc with soft halo and low-frequency crater shading.
  const moonDir = normalize3(-0.55, 0.38, -0.74);
  const md = clamp(dir[0] * moonDir[0] + dir[1] * moonDir[1] + dir[2] * moonDir[2], -1, 1);
  const angle = Math.acos(md);
  const moonRadius = 0.095;
  if (angle < moonRadius) {
    const t = clamp(angle / moonRadius);
    const edge = 1 - t ** 8;
    const craters = noise3(dir[0] * 18, dir[1] * 18, dir[2] * 18, 55);
    const shade = 0.78 + craters * 0.18 - (1 - edge) * 0.35;
    color = [238 * shade, 233 * shade, 214 * shade];
  } else if (angle < moonRadius * 2.6) {
    const halo = (1 - (angle - moonRadius) / (moonRadius * 1.6)) ** 3;
    color = mix(color, [80, 96, 140], halo * 0.4);
  }

  return color;
}

function seaSun(dir) {
  const { lon, lat } = dirToLonLat(dir);
  const y = dir[1];
  let color;

  if (y >= 0) {
    const t = clamp(y * 1.8);
    color = mix([238, 175, 102], [89, 154, 208], t);
    color = mix(color, [24, 58, 112], clamp((y - 0.15) * 0.9));

    const cloudField = fbm3(dir[0] * 3.2 + 4, dir[1] * 5.0, dir[2] * 3.2, 4, 401);
    const cloud = clamp((cloudField - 0.55) * 3.4);
    if (cloud > 0) {
      color = mix(color, [242, 238, 224], cloud * 0.8);
    }

    const sunDir = normalize3(0.32, 0.17, -0.93);
    const sd = clamp(dir[0] * sunDir[0] + dir[1] * sunDir[1] + dir[2] * sunDir[2], -1, 1);
    const angle = Math.acos(sd);
    if (angle < 0.055) {
      color = [255, 224, 86];
    } else if (angle < 0.23) {
      const glow = (1 - (angle - 0.055) / 0.175) ** 2;
      color = mix(color, [255, 205, 96], glow * 0.75);
    }
  } else {
    const depth = clamp(-y * 2.2);
    color = mix([42, 116, 143], [5, 26, 48], depth);
    const wave = Math.sin(lon * 26 + y * 48) * 0.5 + 0.5;
    const wave2 = Math.sin(lon * 61 - y * 75) * 0.5 + 0.5;
    color = mix(color, [77, 154, 169], wave * wave2 * 0.22);
    const sunDir = normalize3(0.32, 0.0, -0.93);
    const reflection = Math.exp(-Math.pow((lon - Math.atan2(sunDir[0], -sunDir[2])) * 5.0, 2));
    color = mix(color, [255, 199, 96], reflection * clamp(1 + y * 2.2) * 0.75);
  }

  // Slight haze at the horizon.
  const haze = Math.exp(-Math.pow(lat * 10, 2));
  return mix(color, [228, 204, 154], haze * 0.18);
}

function nightTokyo(dir) {
  const { lon, lat } = dirToLonLat(dir);
  const y = dir[1];
  const lon01 = ((lon + Math.PI) / TAU + 1) % 1;
  let color = mix([7, 9, 25], [20, 18, 48], clamp(y * 1.6));
  color = mix(color, [42, 24, 64], clamp((y - 0.1) * 0.8));

  // Sparse stars above the city.
  const sx = Math.floor(dir[0] * 280 + 1000);
  const sy = Math.floor(dir[1] * 280 + 1000);
  const sz = Math.floor(dir[2] * 280 + 1000);
  if (hash3(sx, sy, sz, 17) > 0.9972 && y > 0.08) {
    color = mix(color, [190, 205, 255], 0.75);
  }

  // Ring of buildings. Each block gets a deterministic silhouette and window
  // grid, with a few neon accents.
  const blockCount = 56;
  const block = Math.floor(lon01 * blockCount);
  const blockT = lon01 * blockCount - block;
  const height = 0.06 + hash3(block, 3, 11, 501) * 0.26;
  if (y > -0.01 && y < height) {
    const sideShade = 0.55 + 0.45 * Math.abs(blockT - 0.5) * 2;
    const base = 12 + hash3(block, 7, 2, 502) * 18;
    color = [base * sideShade, base * 1.04 * sideShade, base * 1.28 * sideShade];
    const winU = blockT * 8;
    const winV = (y / height) * 16;
    const cellU = Math.floor(winU);
    const cellV = Math.floor(winV);
    const lit = hash3(block * 13 + cellU, cellV, 9, 503);
    if (lit > 0.68 && Math.abs(winU - cellU - 0.5) < 0.3 && Math.abs(winV - cellV - 0.5) < 0.26) {
      const warm = lit > 0.86;
      color = warm ? [255, 200, 92] : [116, 212, 226];
      color = color.map((c) => c * (0.55 + (lit - 0.68) * 1.4));
    }
    const sign = hash3(block, 21, 5, 504);
    if (sign > 0.91 && y > height * 0.55 && y < height * 0.7 && Math.abs(blockT - 0.5) < 0.18) {
      color = sign > 0.96 ? [255, 72, 128] : [73, 243, 196];
    }
  } else if (y >= height && y < height + 0.035) {
    // Rooftop aircraft warning light.
    const blink = hash3(block, Math.floor(y * 1000), 4, 505);
    color = blink > 0.55 ? [255, 56, 44] : [30, 8, 12];
  }

  // Ground / street level with reflected neon.
  if (y < 0) {
    const depth = clamp(-y * 2.4);
    color = mix([12, 12, 18], [3, 4, 8], depth);
    const street = Math.abs(Math.sin(lon * 22 + y * 8));
    if (street < 0.12) color = [20, 20, 27];
    const reflection = Math.exp(-Math.pow(lon01 * TAU - 0.5, 2) * 4);
    color = mix(color, [52, 40, 86], reflection * 0.35);
    const lights = Math.max(0, Math.sin(lon * 90 + y * 30)) * 0.0;
    color[0] += lights;
  }

  return color;
}

const PANORAMAS = [
  { id: 'stars_moon', label: 'Звёздное небо с луной', generate: starsMoon },
  { id: 'sea_sun', label: 'Море, облака и солнце', generate: seaSun },
  { id: 'night_tokyo', label: 'Ночной Токио', generate: nightTokyo },
];

const FACES = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];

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
  ihdr[8] = 8;
  ihdr[9] = 6;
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

function writeImage(path, width, height, sample) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = sample(x, y);
      const i = (y * width + x) * 4;
      rgba[i] = clamp255(color[0]);
      rgba[i + 1] = clamp255(color[1]);
      rgba[i + 2] = clamp255(color[2]);
      rgba[i + 3] = 255;
    }
  }
  const png = encodePNG(rgba, width, height);
  writeFileSync(path, png);
  return png.length;
}

/* ------------------------------------------------------------------ */
/* Generation                                                          */
/* ------------------------------------------------------------------ */

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(PREVIEW_DIR, { recursive: true });

const manifest = {
  format: 'huarev-panorama-pack',
  version: 1,
  faceSize: SIZE,
  previewWidth: PREVIEW_W,
  previewHeight: PREVIEW_H,
  generatedBy: 'tools/generate-panoramas.mjs',
  panoramas: [],
};

const started = Date.now();
for (const pano of PANORAMAS) {
  const faces = {};
  for (const face of FACES) {
    const file = `${pano.id}_${face}.png`;
    faces[face] = file;
    const bytes = writeImage(join(OUT_DIR, file), SIZE, SIZE, (x, y) => (
      pano.generate(faceDirection(face, (x + 0.5) / SIZE, (y + 0.5) / SIZE))
    ));
    console.log(`generated ${pano.id.padEnd(12)} ${face.padEnd(2)} ${String(bytes).padStart(8)} bytes`);
  }
  const previewFile = `previews/${pano.id}.png`;
  const previewBytes = writeImage(join(OUT_DIR, previewFile), PREVIEW_W, PREVIEW_H, (x, y) => (
    pano.generate(previewDirection((x + 0.5) / PREVIEW_W, (y + 0.5) / PREVIEW_H))
  ));
  manifest.panoramas.push({
    id: pano.id,
    label: pano.label,
    faces,
    preview: previewFile,
    previewBytes,
  });
  console.log(`generated ${pano.id.padEnd(12)} preview ${String(previewBytes).padStart(8)} bytes`);
}

writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`panorama pack written to ${join(OUT_DIR, 'manifest.json')} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
