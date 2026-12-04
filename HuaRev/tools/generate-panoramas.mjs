#!/usr/bin/env node
/**
 * HuaRev procedural cubemap panorama generator.
 *
 * Generates six 512x512-per-face cubemaps (plus equirectangular previews):
 *   - stars_moon    : night sky, stars, moon
 *   - sea_sun       : sea, clouds, yellow sun
 *   - night_tokyo   : night skyline inspired by central Tokyo
 *   - storm_city    : daylight storm over a city with highways and towers
 *   - desert_canyon : bright desert sky above layered canyon walls
 *   - ringed_planet : ringed gas giant, blue sun and a distant station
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

const mod = (v, m) => ((v % m) + m) % m;

const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** 1D value noise that wraps seamlessly around the full 360° longitude. */
function circleNoise(lon, freq, octaves = 3, seed = 0) {
  let sum = 0;
  let norm = 0;
  let amp = 1;
  for (let o = 0; o < octaves; o++) {
    const f = freq * 2 ** o;
    sum += amp * noise3(Math.cos(lon) * f + 17.3, Math.sin(lon) * f + 11.7, 0.4, seed + o * 131);
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

/** Tangent frame around a direction, used for planet/station projections. */
function tangentBasis(center) {
  const ref = Math.abs(center[1]) > 0.92 ? [0, 0, 1] : [0, 1, 0];
  let tx = [
    ref[1] * center[2] - ref[2] * center[1],
    ref[2] * center[0] - ref[0] * center[2],
    ref[0] * center[1] - ref[1] * center[0],
  ];
  const tl = Math.hypot(tx[0], tx[1], tx[2]) || 1;
  tx = [tx[0] / tl, tx[1] / tl, tx[2] / tl];
  const ty = [
    center[1] * tx[2] - center[2] * tx[1],
    center[2] * tx[0] - center[0] * tx[2],
    center[0] * tx[1] - center[1] * tx[0],
  ];
  return [tx, ty];
}

/** Gnomonic projection of a direction onto the tangent plane at center. */
function projectTangent(dir, center, basis) {
  const denom = dir[0] * center[0] + dir[1] * center[1] + dir[2] * center[2];
  if (denom <= 0.02) return null;
  return [
    (dir[0] * basis[0][0] + dir[1] * basis[0][1] + dir[2] * basis[0][2]) / denom,
    (dir[0] * basis[1][0] + dir[1] * basis[1][1] + dir[2] * basis[1][2]) / denom,
  ];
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

function stormCity(dir) {
  const { lon } = dirToLonLat(dir);
  const y = dir[1];
  const lon01 = ((lon + Math.PI) / TAU + 1) % 1;
  let color;

  if (y < 0) {
    // Aerial-ish city floor: roads, lane markings, cars and rooftops.
    const d = 14.0 / Math.max(0.012, -y);
    const gx = dir[0] * d;
    const gz = dir[2] * d;
    const block = 22;
    const street = 7;
    const mx = mod(gx, block);
    const mz = mod(gz, block);
    const onStreet = mx < street || mz < street;
    const n = fbm3(gx * 0.18, 0.31, gz * 0.18, 3, 731);

    if (onStreet) {
      let c = 38 + n * 14;
      color = [c * 0.98, c, c * 1.06];
      const wet = fbm3(gx * 0.7, 0.2, gz * 0.7, 2, 732);
      if (wet > 0.64) {
        color = mix(color, [58, 80, 104], smoothstep(0.64, 0.86, wet) * 0.35);
      }

      const along = mx < street ? gz : gx;
      const across = mx < street ? mx : mz;
      const half = street * 0.5;
      if (Math.abs(across - half) < 0.35 && mod(along, 8) < 4.2) {
        color = [206, 196, 136];
      }

      const other = mx < street ? mz : mx;
      if (other < 2.4 && Math.abs(across - half) < 2.2 && mod(across * 2.2, 2) < 1.1) {
        color = [176, 180, 184];
      }

      const cx = Math.floor(gx / 3.4);
      const cz = Math.floor(gz / 3.4);
      if (hash3(cx, cz, 3, 733) > 0.9) {
        const fx = mod(gx, 3.4) / 3.4;
        const fz = mod(gz, 3.4) / 3.4;
        if (fx > 0.28 && fx < 0.72 && fz > 0.2 && fz < 0.8) {
          color = hash3(cx, cz, 8, 734) > 0.5 ? [228, 220, 164] : [206, 62, 50];
        }
      }
    } else {
      // Sidewalks frame the city blocks; roofs sit behind a dark parapet.
      const roof = fbm3(gx * 0.35, 0.5, gz * 0.35, 3, 735);
      const edge = Math.min(mx - street, mz - street);
      if (edge < 1.8) {
        const c = 128 + roof * 18 + n * 8;
        color = [c * 1.01, c, c * 0.96];
      } else {
        const c = 104 + roof * 46 + n * 14;
        color = [c * 1.02, c, c * 0.92];
        if (edge < 2.8) color = [72, 70, 68];

        if (hash3(Math.floor(gx / 5), Math.floor(gz / 5), 2, 736) > 0.82) {
          const fx = mod(gx, 5);
          const fz = mod(gz, 5);
          if (fx > 1.4 && fx < 3.6 && fz > 1.4 && fz < 3.6) {
            color = fx < 1.8 || fz < 1.8 ? [84, 86, 86] : [152, 154, 154];
          }
        }
      }
    }

    const haze = clamp(1 - Math.exp(-d * 0.02));
    color = mix(color, [158, 166, 174], haze * 0.62);
  } else {
    // Storm sky with layered clouds and a distant sheet-lightning glow.
    color = mix([182, 190, 196], [96, 110, 128], clamp(y * 2.0));
    color = mix(color, [42, 50, 66], clamp((y - 0.1) * 1.5));

    const n = fbm3(dir[0] * 3.4 + 2.1, dir[1] * 4.3 + 1.2, dir[2] * 3.4 - 0.8, 5, 741);
    const cloud = smoothstep(0.45, 0.72, n);
    if (cloud > 0) {
      const lit = clamp((n - 0.5) * 3.2);
      color = mix(color, mix([74, 82, 98], [226, 230, 234], lit), cloud * 0.88);
    }
    const base = smoothstep(0.62, 0.4, n);
    if (base > 0) color = mix(color, [46, 52, 66], base * 0.35);

    const flashDir = normalize3(-0.34, 0.3, -0.88);
    const fd = clamp(dir[0] * flashDir[0] + dir[1] * flashDir[1] + dir[2] * flashDir[2], -1, 1);
    const fang = Math.acos(fd);
    if (fang < 0.24) {
      const glow = (1 - fang / 0.24) ** 3;
      color = mix(color, [202, 208, 244], glow * 0.5);
    }
  }

  // Hazy far skyline.
  const farBlocks = 84;
  const fb = Math.floor(lon01 * farBlocks);
  const ft = lon01 * farBlocks - fb;
  const farHeight = 0.05 + hash3(fb, 2, 6, 751) * 0.13;
  if (y >= 0 && y < farHeight + 0.012) {
    const shade = 0.78 + 0.22 * Math.abs(ft - 0.5) * 2;
    const base = 112 + hash3(fb, 5, 4, 752) * 34;
    color = mix([base * 0.92 * shade, base * 0.97 * shade, base * 1.08 * shade], [166, 174, 184], 0.35);
  }

  // Detailed near towers with window grids.
  const nearBlocks = 58;
  const nb = Math.floor(lon01 * nearBlocks);
  const nt = lon01 * nearBlocks - nb;
  const nHeight = 0.06 + hash3(nb, 4, 8, 753) * 0.25;
  if (y >= 0 && y < nHeight) {
    const side = 0.58 + 0.42 * Math.abs(nt - 0.5) * 2;
    const base = 58 + hash3(nb, 8, 2, 754) * 32;
    color = [base * 0.9 * side, base * 0.98 * side, base * 1.12 * side];

    const winU = nt * 9;
    const winV = (y / nHeight) * 26;
    const cu = Math.floor(winU);
    const cv = Math.floor(winV);
    if (Math.abs(winU - cu - 0.5) < 0.3 && Math.abs(winV - cv - 0.5) < 0.28) {
      const glass = hash3(nb * 19 + cu, cv, 6, 755);
      if (glass > 0.78) {
        const warm = glass > 0.9;
        color = warm ? [255, 214, 130] : [138, 208, 226];
        color = color.map((v) => v * (0.7 + (glass - 0.78) * 1.2));
      } else {
        const refl = 52 + hash3(cu, cv, nb, 756) * 26;
        color = [refl * 0.82, refl, refl * 1.2];
      }
    }
    if (y > nHeight - 0.005) color = [186, 192, 198];
  }

  // Rows of low buildings just below the horizon.
  const lowerBlocks = 70;
  const lb = Math.floor(lon01 * lowerBlocks);
  const lt = lon01 * lowerBlocks - lb;
  const lowHeight = 0.05 + hash3(lb, 6, 3, 761) * 0.11;
  if (y < 0 && y > -lowHeight) {
    const depth = clamp(-y / lowHeight);
    const side = 0.6 + 0.4 * Math.abs(lt - 0.5) * 2;
    const base = 54 + hash3(lb, 9, 6, 762) * 26;
    color = [base * 0.92 * side, base * 0.98 * side, base * 1.1 * side];

    const winU = lt * 7;
    const winV = depth * 12;
    const cu = Math.floor(winU);
    const cv = Math.floor(winV);
    if (Math.abs(winU - cu - 0.5) < 0.32 && Math.abs(winV - cv - 0.5) < 0.3) {
      const lit = hash3(lb * 23 + cu, cv, 4, 763);
      if (lit > 0.7) {
        color = lit > 0.85 ? [255, 206, 120] : [120, 200, 220];
      } else {
        color = [46, 66, 84];
      }
    }
    if (depth < 0.06) color = [172, 180, 188];
  }

  return color;
}

function desertCanyon(dir) {
  const { lon } = dirToLonLat(dir);
  const y = dir[1];
  let color;

  if (y >= 0) {
    // Bright desert sky with a hot high sun and thin cirrus.
    color = mix([246, 226, 182], [118, 174, 232], clamp(y * 2.6));
    color = mix(color, [48, 112, 200], clamp((y - 0.3) * 1.4));

    const sunDir = normalize3(-0.28, 0.68, -0.68);
    const sd = clamp(dir[0] * sunDir[0] + dir[1] * sunDir[1] + dir[2] * sunDir[2], -1, 1);
    const ang = Math.acos(sd);
    if (ang < 0.05) {
      color = [255, 250, 226];
    } else if (ang < 0.34) {
      const glow = (1 - (ang - 0.05) / 0.29) ** 2;
      color = mix(color, [255, 238, 196], glow * 0.8);
    }

    const c = fbm3(dir[0] * 4.4 - 1.7, dir[1] * 9.5, dir[2] * 4.4 + 2.2, 4, 801);
    const cirrus = smoothstep(0.55, 0.72, c) * clamp(y * 3.5) * 0.75;
    color = mix(color, [252, 246, 236], cirrus);
  } else {
    // Desert floor: sand, ripples, a dry wash and scattered rocks.
    const d = 10.0 / Math.max(0.012, -y);
    const gx = dir[0] * d;
    const gz = dir[2] * d;
    const n = fbm3(gx * 0.16, 0.33, gz * 0.16, 4, 802);
    const fine = fbm3(gx * 1.6, 0.4, gz * 1.6, 3, 803);
    const ripple = Math.sin(gx * 1.5 + gz * 0.8 + n * 5) * 5;
    let r = 196 + n * 34 + fine * 14 + ripple;
    let g = 154 + n * 28 + fine * 12 + ripple * 0.9;
    let b = 96 + n * 18 + fine * 8 + ripple * 0.6;

    const wash = Math.abs(fbm3(gx * 0.045, 0.6, gz * 0.12, 3, 804) - 0.5);
    if (wash < 0.035) {
      const k = 1 - wash / 0.035;
      r = lerp(r, 180, k * 0.4);
      g = lerp(g, 146, k * 0.4);
      b = lerp(b, 104, k * 0.4);
    }

    const cell = 3.5;
    const cx = Math.floor(gx / cell);
    const cz = Math.floor(gz / cell);
    if (hash3(cx, cz, 7, 805) > 0.91) {
      const fx = mod(gx, cell) - cell * 0.5;
      const fz = mod(gz, cell) - cell * 0.5;
      if (Math.hypot(fx, fz) < 0.7) {
        const tone = 118 + hash3(cx, cz, 2, 806) * 44;
        r = tone * 1.05;
        g = tone * 0.78;
        b = tone * 0.6;
      }
    }

    const shadow = smoothstep(0.55, 0.8, fbm3(gx * 0.02, 0.5, gz * 0.05, 2, 807)) * 0.12;
    r *= 1 - shadow;
    g *= 1 - shadow;
    b *= 1 - shadow;

    const haze = clamp(1 - Math.exp(-d * 0.022));
    color = mix([r, g, b], [232, 210, 176], haze * 0.7);
  }

  // Three overlapping canyon rims give the gorge depth, with wide notches
  // carved by two low-frequency erosion channels.
  const gorge = smoothstep(0.56, 0.82, circleNoise(lon, 0.9, 3, 820));
  const notch = 1 - gorge * 0.62;
  const farHeight = 0.2 + circleNoise(lon, 1.0, 4, 811) * 0.34;
  const midHeight = (0.12 + circleNoise(lon, 1.7, 4, 812) * 0.28) * notch;
  const nearHeight = (0.04 + circleNoise(lon, 2.7, 4, 813) * 0.17) * (1 - gorge * 0.45);
  const lightSide = 0.8 + 0.2 * Math.sin(lon * 3 + 1.3);

  if (y >= 0 && y < farHeight) {
    const t = clamp(y / farHeight);
    const n = fbm3(dir[0] * 7, dir[1] * 12, dir[2] * 7, 4, 814);
    const strata = 0.5 + 0.5 * Math.sin(y * 150 + n * 9);
    const base = 98 + n * 38 + strata * 16;
    let far = [base * 0.94 * lightSide, base * 0.88, base * 1.14];
    // Deep shadowed clefts and sunlit ridgelines.
    const cleft = circleNoise(lon, 18, 3, 821);
    if (cleft < 0.34) far = far.map((c) => c * (0.66 + cleft * 0.7));
    if (t > 0.9) far = mix(far, [218, 200, 184], 0.35);
    far = mix(far, [206, 190, 170], (1 - t) * 0.5);
    color = far;
  }

  if (y >= 0 && y < midHeight) {
    const t = clamp(y / midHeight);
    const n = fbm3(dir[0] * 9, dir[1] * 22, dir[2] * 9, 4, 815);
    const strata = 0.5 + 0.5 * Math.sin(y * 240 + n * 9 + lon * 2);
    const fine = fbm3(dir[0] * 26, dir[1] * 40, dir[2] * 26, 3, 816);
    const tone = (0.52 + strata * 0.34 + fine * 0.24) * lightSide;
    color = [182 * tone, 94 * tone, 60 * tone + 14];
    const gully = circleNoise(lon, 26 + (n > 0.5 ? 9 : 0), 2, 817);
    if (gully < 0.45) color = color.map((c) => c * (0.68 + gully * 0.55));
    // Boulder ledges and overhangs.
    if (n > 0.74) color = color.map((c) => c * 0.78);
    if (t > 0.88) color = mix(color, [236, 178, 116], 0.6);
    if (t < 0.18) color = color.map((c) => c * 0.78);
  }

  if (y >= 0 && y < nearHeight) {
    const t = clamp(y / nearHeight);
    const n = fbm3(dir[0] * 14, dir[1] * 30, dir[2] * 14, 4, 818);
    const strata = 0.5 + 0.5 * Math.sin(y * 330 + n * 10);
    const tone = (0.58 + strata * 0.32 + n * 0.26) * lightSide;
    color = [202 * tone, 110 * tone, 64 * tone + 10];
    if (t > 0.85) color = mix(color, [242, 192, 128], 0.55);
    const gully = circleNoise(lon, 40, 2, 819);
    if (gully < 0.4) color = color.map((c) => c * (0.66 + gully * 0.5));
  }

  return color;
}

const PLANET_DIR = normalize3(-0.52, 0.16, -0.84);
const PLANET_BASIS = tangentBasis(PLANET_DIR);
const STATION_DIR = normalize3(0.3, -0.22, 0.93);
const STATION_BASIS = tangentBasis(STATION_DIR);
const BLUE_SUN_DIR = normalize3(0.74, 0.26, 0.62);
const SUN_BASIS = tangentBasis(BLUE_SUN_DIR);
const RING_TILT = 0.42;

function ringedPlanet(dir) {
  let color = mix([4, 6, 14], [12, 18, 38], clamp(dir[1] * 0.6 + 0.5));

  // Faint blue/violet nebulosity.
  const neb = clamp((fbm3(dir[0] * 1.8 + 1.2, dir[1] * 1.8, dir[2] * 1.8 - 0.7, 4, 901) - 0.52) * 2.4);
  color = mix(color, [42, 30, 74], neb * 0.55);
  const neb2 = smoothstep(0.5, 0.9, fbm3(dir[0] * 3.4, dir[1] * 1.2, dir[2] * 3.4, 3, 902));
  color = mix(color, [24, 48, 82], neb2 * 0.35);

  // Direction-hashed starfield.
  const sx = Math.floor(dir[0] * 360 + 1000);
  const sy = Math.floor(dir[1] * 360 + 1000);
  const sz = Math.floor(dir[2] * 360 + 1000);
  const star = hash3(sx, sy, sz, 903);
  if (star > 0.9965) {
    const power = (star - 0.9965) / 0.0035;
    const tone = hash3(sy, sz, sx, 904);
    const starColor = tone > 0.85 ? [255, 226, 176] : tone > 0.6 ? [210, 224, 255] : [170, 196, 255];
    color = mix(color, starColor, 0.5 + power * 0.5);
  }

  // Distant blue sun with a soft halo and a faint four-point flare.
  const sd = clamp(dir[0] * BLUE_SUN_DIR[0] + dir[1] * BLUE_SUN_DIR[1] + dir[2] * BLUE_SUN_DIR[2], -1, 1);
  const sunAngle = Math.acos(sd);
  if (sunAngle < 0.05) {
    color = [226, 240, 255];
  } else if (sunAngle < 0.24) {
    const glow = (1 - (sunAngle - 0.05) / 0.19) ** 2.4;
    color = mix(color, [104, 168, 255], glow * 0.85);
  }
  const sunTan = projectTangent(dir, BLUE_SUN_DIR, SUN_BASIS);
  if (sunTan) {
    const ax = Math.abs(sunTan[0]);
    const ay = Math.abs(sunTan[1]);
    const rad = Math.hypot(sunTan[0], sunTan[1]);
    if (rad < 0.26) {
      const strength = (1 - rad / 0.26) ** 2;
      if (ax < 0.004 + rad * 0.012 || ay < 0.004 + rad * 0.012) {
        color = mix(color, [156, 198, 255], strength * 0.55);
      }
    }
  }

  // Gas giant with tilted bands, a red spot and a ring system.
  const project = projectTangent(dir, PLANET_DIR, PLANET_BASIS);
  if (project) {
    const px = project[0];
    const py = project[1];
    const pr = 0.38;
    const ca = Math.cos(RING_TILT);
    const sa = Math.sin(RING_TILT);
    const lx = px * ca + py * sa;
    const ly = -px * sa + py * ca;
    const rr = Math.hypot(px, py);

    if (rr < pr) {
      const nx = px / pr;
      const ny = py / pr;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
      const bandNoise = fbm3(lx * 3.2, ly * 3.2, 0.5, 5, 905);
      const band = 0.5 + 0.5 * Math.sin(ly * 26 + bandNoise * 7);
      const fine = fbm3(lx * 12, ly * 12, 0.5, 3, 906);
      const tone = 0.5 + (band - 0.5) * 0.5 + (fine - 0.5) * 0.25;

      let base = mix([134, 96, 70], [218, 188, 146], clamp(band));
      base = mix(base, [244, 226, 194], clamp((tone - 0.55) * 1.6) * 0.65);
      base = mix(base, [110, 78, 60], clamp((0.4 - tone) * 1.8) * 0.55);

      const spot = ((lx - 0.12) / 0.11) ** 2 + ((ly + 0.11) / 0.055) ** 2;
      if (spot < 1) {
        base = mix(base, [186, 86, 62], smoothstep(0, 0.5, 1 - spot) * 0.9);
      }

      const light = normalize3(0.55, 0.4, 0.72);
      const diffuse = clamp(nx * light[0] + ny * light[1] + nz * light[2]);
      const shade = 0.32 + diffuse * 0.78;
      base = base.map((c) => c * shade);
      base = mix(base, [40, 34, 44], smoothstep(0.85, 1, rr / pr) * 0.6);
      if (rr / pr > 0.965) base = mix(base, [116, 158, 238], 0.5);
      color = mix(color, base, smoothstep(1, 0.93, rr / pr));
    }

    const rIn = pr * 1.28;
    const rOut = pr * 2.05;
    const er = Math.hypot(lx, ly / 0.26);
    const ringT = (er - rIn) / (rOut - rIn);
    if (ringT >= 0 && ringT <= 1) {
      let alpha = 0.85;
      if (ringT < 0.05 || ringT > 0.97) alpha *= 0.55;
      if (ringT > 0.4 && ringT < 0.44) alpha *= 0.12;
      if (ringT > 0.67 && ringT < 0.7) alpha *= 0.2;
      const ringNoise = fbm3(lx * 18, ly * 42, ringT * 8, 3, 907);
      const tone = 0.55 + ringNoise * 0.45;
      let ringColor = [212 * tone, 188 * tone, 148 * tone];
      ringColor = mix(ringColor, [120, 100, 82], smoothstep(0.2, 0.9, 1 - ringT) * 0.35);
      if (er < pr * 1.06 && ly > 0) ringColor = ringColor.map((c) => c * 0.3);
      if (rr >= pr || ly < 0) {
        color = mix(color, ringColor, alpha);
      }
    }

    if (rr >= pr && rr < pr * 1.07) {
      const halo = (1 - (rr - pr) / (pr * 0.07)) ** 2;
      color = mix(color, [82, 118, 190], halo * 0.35);
    }
  }

  // Distant futuristic station: truss, solar wings, hub, habitat ring, lights.
  const st = projectTangent(dir, STATION_DIR, STATION_BASIS);
  if (st) {
    const scale = 0.145;
    const u = st[0] / scale;
    const v = st[1] / scale;
    const dist = Math.hypot(u, v);
    if (dist < 1.45) {
      color = mix(color, [44, 70, 120], smoothstep(1.5, 0.9, dist) * 0.18);
      const lit = 0.5 + 0.5 * clamp(u);
      let base = [96 + 76 * lit, 108 + 70 * lit, 124 + 62 * lit];

      if (Math.abs(v) < 0.21 && Math.abs(u) > 0.44 && Math.abs(u) < 1.24) {
        base = [24, 46, 82];
        if (mod(u * 12, 1) < 0.12 || mod(v * 12, 1) < 0.12) base = [70, 96, 132];
        if (Math.abs(Math.abs(u) - 0.48) < 0.02) base = [140, 148, 156];
      }

      if (Math.abs(v) < 0.055 && Math.abs(u) < 1.28) {
        base = [132 + 46 * lit, 138 + 42 * lit, 148 + 38 * lit];
      }
      for (const tx of [-0.9, -0.45, 0.45, 0.9]) {
        if (Math.abs(u - tx) < 0.035 && Math.abs(v) < 0.3) base = [120, 126, 132];
      }

      if (Math.abs(u) < 0.17 && Math.abs(v) < 0.4) {
        const k = 1 - Math.hypot(u / 0.17, v / 0.4);
        base = [140 + 58 * lit, 144 + 52 * lit, 156 + 44 * lit];
        if (k > 0.72) base = [186, 194, 204];
        if (Math.abs(v) < 0.3 && Math.abs(u) < 0.11 && mod(v * 18, 1) < 0.22) {
          base = [255, 212, 128];
        }
      }

      if (Math.abs(Math.hypot(u * 0.92, v) - 0.72) < 0.022) {
        base = [150 + 46 * lit, 152 + 42 * lit, 160 + 36 * lit];
        if (Math.abs(u) < 0.12) base = [90, 96, 106];
      }

      if (Math.abs(u) < 0.014 && v > 0.36 && v < 0.62) base = [168, 174, 182];
      if (Math.hypot(u + 1.24, v) < 0.035) base = [255, 68, 54];
      if (Math.hypot(u - 1.24, v) < 0.035) base = [86, 255, 128];
      if (Math.hypot(u, v - 0.72) < 0.02) base = [255, 220, 120];

      color = mix(color, base, smoothstep(1.45, 1.2, dist));
    }
  }

  return color;
}

const PANORAMAS = [
  { id: 'stars_moon', label: 'Звёздное небо с луной', generate: starsMoon },
  { id: 'sea_sun', label: 'Море, облака и солнце', generate: seaSun },
  { id: 'night_tokyo', label: 'Ночной Токио', generate: nightTokyo },
  { id: 'storm_city', label: 'Дневной город с грозой', generate: stormCity },
  { id: 'desert_canyon', label: 'Пустынный каньон', generate: desertCanyon },
  { id: 'ringed_planet', label: 'Планета с кольцами', generate: ringedPlanet },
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
