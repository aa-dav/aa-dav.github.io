#!/usr/bin/env node
/**
 * Generates the procedural sound pack in data/sounds/.
 *
 * Every sound is synthesised from oscillators and filtered noise, so the repo
 * stays free of binary assets that cannot be regenerated. WAV files are 16-bit
 * mono PCM at 44.1 kHz and the output is deterministic: the same seed always
 * produces the same samples.
 *
 *   node tools/generate-sounds.mjs
 *   node tools/generate-sounds.mjs --preview
 *
 * `--preview` prints the duration, peak and RMS of every generated file.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT_DIR = join(ROOT, 'data', 'sounds');
const SAMPLE_RATE = 44100;
const TAU = Math.PI * 2;

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Simple biquad filter (RBJ cookbook), updated per sample for sweeps. */
class Biquad {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.b0 = 1;
    this.b1 = 0;
    this.b2 = 0;
    this.a1 = 0;
    this.a2 = 0;
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }

  setLowpass(freq, q = 0.7071) {
    const w0 = (TAU * Math.min(freq, this.sampleRate * 0.45)) / this.sampleRate;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cos) / 2) / a0;
    this.b1 = (1 - cos) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    return this;
  }

  setBandpass(freq, q = 1.2) {
    const w0 = (TAU * Math.min(freq, this.sampleRate * 0.45)) / this.sampleRate;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b1 = 0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    return this;
  }

  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
      - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

function makeBuffer(duration) {
  return new Float32Array(Math.max(1, Math.round(duration * SAMPLE_RATE)));
}

function normalize(samples, peak = 0.92) {
  let max = 0;
  for (const value of samples) max = Math.max(max, Math.abs(value));
  if (max < 1e-6) return samples;
  const scale = peak / max;
  for (let i = 0; i < samples.length; i++) samples[i] *= scale;
  return samples;
}

function addBubbles(samples, rng, count, start, spread, amp) {
  for (let bubble = 0; bubble < count; bubble++) {
    const at = start + rng() * spread;
    const freq = 520 + rng() * 1500;
    const life = 0.02 + rng() * 0.05;
    const from = Math.floor(at * SAMPLE_RATE);
    const length = Math.floor(life * SAMPLE_RATE);
    for (let i = 0; i < length; i++) {
      const index = from + i;
      if (index < 0 || index >= samples.length) continue;
      const t = i / SAMPLE_RATE;
      const envelope = Math.exp(-t * (60 + rng() * 20)) * amp;
      samples[index] += Math.sin(TAU * freq * t) * envelope;
    }
  }
}

/** Step on a hard surface: short low thump plus a dusting of high noise. */
function footstepSolid() {
  const rng = mulberry32(0x51a1);
  const duration = 0.17;
  const samples = makeBuffer(duration);
  const low = new Biquad(SAMPLE_RATE).setLowpass(1100, 0.8);
  const click = new Biquad(SAMPLE_RATE).setBandpass(2600, 1.6);
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const noise = rng() * 2 - 1;
    const thump = Math.sin(TAU * (86 - 26 * t) * t) * Math.exp(-t * 34) * 0.8;
    const body = low.process(noise) * Math.exp(-t * 62) * 0.55;
    const tick = click.process(noise) * Math.exp(-t * 240) * 0.5;
    samples[i] = thump + body + tick;
  }
  return normalize(samples, 0.88);
}

/** Step in shallow water: filtered noise with a bubbly tail. */
function footstepWater() {
  const rng = mulberry32(0x22b7);
  const duration = 0.27;
  const samples = makeBuffer(duration);
  const splash = new Biquad(SAMPLE_RATE).setBandpass(1250, 0.9);
  const body = new Biquad(SAMPLE_RATE).setLowpass(700, 0.7);
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const noise = rng() * 2 - 1;
    const sweep = 1150 + 420 * Math.sin(TAU * 5.5 * t);
    splash.setBandpass(sweep, 1.15);
    const wash = splash.process(noise) * Math.exp(-t * 26) * 0.85;
    const thud = body.process(noise) * Math.exp(-t * 40) * 0.35;
    samples[i] = wash + thud;
  }
  addBubbles(samples, rng, 6, 0.02, 0.16, 0.10);
  return normalize(samples, 0.86);
}

/** Jump from solid ground: a short upward whoosh. */
function jump() {
  const rng = mulberry32(0x77c1);
  const duration = 0.22;
  const samples = makeBuffer(duration);
  const air = new Biquad(SAMPLE_RATE).setBandpass(900, 0.8);
  let phase = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 190 + 620 * t;
    phase += (TAU * freq) / SAMPLE_RATE;
    air.setBandpass(700 + 1500 * t, 0.9);
    const attack = Math.min(1, t / 0.012);
    const tone = Math.sin(phase) * Math.exp(-t * 13) * 0.62 * attack;
    const whoosh = air.process(rng() * 2 - 1) * Math.exp(-t * 17) * 0.55;
    samples[i] = tone + whoosh;
  }
  return normalize(samples, 0.82);
}

/** Jump out of water: splash first, then the upward whoosh. */
function jumpWater() {
  const rng = mulberry32(0x318d);
  const duration = 0.38;
  const samples = makeBuffer(duration);
  const splash = new Biquad(SAMPLE_RATE).setBandpass(1000, 0.7);
  const low = new Biquad(SAMPLE_RATE).setLowpass(420, 0.7);
  let phase = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const noise = rng() * 2 - 1;
    splash.setBandpass(900 + 900 * t, 0.85);
    const burst = splash.process(noise) * Math.exp(-t * 10) * 0.75;
    const rumble = low.process(noise) * Math.exp(-t * 16) * 0.35;
    phase += (TAU * (170 + 520 * t)) / SAMPLE_RATE;
    const lift = Math.sin(phase) * Math.exp(-t * 8) * 0.22;
    samples[i] = burst + rumble + lift;
  }
  addBubbles(samples, rng, 10, 0.03, 0.25, 0.12);
  return normalize(samples, 0.9);
}

/** Landing on a hard surface: a heavier version of the footstep. */
function landSolid() {
  const rng = mulberry32(0x6b2e);
  const duration = 0.3;
  const samples = makeBuffer(duration);
  const low = new Biquad(SAMPLE_RATE).setLowpass(520, 0.75);
  const click = new Biquad(SAMPLE_RATE).setBandpass(1700, 1.2);
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const noise = rng() * 2 - 1;
    const thump = Math.sin(TAU * (64 - 18 * t) * t) * Math.exp(-t * 19) * 0.95;
    const body = low.process(noise) * Math.exp(-t * 30) * 0.6;
    const tick = click.process(noise) * Math.exp(-t * 120) * 0.35;
    samples[i] = thump + body + tick;
  }
  return normalize(samples, 0.94);
}

/** Landing in water: a broad splash with bubbles settling afterwards. */
function landWater() {
  const rng = mulberry32(0x4f19);
  const duration = 0.46;
  const samples = makeBuffer(duration);
  const splash = new Biquad(SAMPLE_RATE).setBandpass(750, 0.65);
  const body = new Biquad(SAMPLE_RATE).setLowpass(300, 0.7);
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const noise = rng() * 2 - 1;
    splash.setBandpass(650 + 700 * Math.min(1, t * 3) + 160 * Math.sin(TAU * 4 * t), 0.8);
    const burst = splash.process(noise) * Math.exp(-t * 9) * 0.95;
    const rumble = body.process(noise) * Math.exp(-t * 11) * 0.5;
    const boom = Math.sin(TAU * (58 - 12 * t) * t) * Math.exp(-t * 14) * 0.4;
    samples[i] = burst + rumble + boom;
  }
  addBubbles(samples, rng, 14, 0.04, 0.34, 0.13);
  return normalize(samples, 0.92);
}

/**
 * Howling wind loop. The buffer is generated slightly longer than the loop and
 * the tail is cross-faded into the head, so looping the result is seamless.
 */
function wind() {
  const rng = mulberry32(0x9d3a);
  const loopDuration = 7.5;
  const fade = 0.7;
  const total = loopDuration + fade;
  const raw = makeBuffer(total);
  const gustFilter = new Biquad(SAMPLE_RATE).setBandpass(320, 2.2);
  const whistle = new Biquad(SAMPLE_RATE).setBandpass(820, 5.5);
  let pinkA = 0;
  let pinkB = 0;
  for (let i = 0; i < raw.length; i++) {
    const t = i / SAMPLE_RATE;
    const white = rng() * 2 - 1;
    pinkA = 0.985 * pinkA + 0.015 * white;
    pinkB = 0.94 * pinkB + 0.06 * pinkA;
    const gust = 0.5 + 0.28 * Math.sin(TAU * 0.07 * t + 0.4)
      + 0.18 * Math.sin(TAU * 0.031 * t + 2.1)
      + 0.10 * Math.sin(TAU * 0.153 * t + 0.9);
    const swell = Math.max(0, gust) ** 2;
    gustFilter.setBandpass(240 + 90 * Math.sin(TAU * 0.05 * t + 1.2), 2.4);
    whistle.setBandpass(760 + 260 * Math.sin(TAU * 0.041 * t + 0.2), 6.5);
    const low = gustFilter.process(pinkB) * 0.85;
    const howl = whistle.process(pinkA) * (0.18 + 0.82 * swell) * 0.55;
    raw[i] = low * (0.35 + 0.65 * swell) + howl;
  }

  const samples = makeBuffer(loopDuration);
  const fadeSamples = Math.floor(fade * SAMPLE_RATE);
  const loopSamples = samples.length;
  for (let i = 0; i < loopSamples; i++) samples[i] = raw[i];
  // Fade the head into the extra tail: out[0] ends up equal to the sample that
  // naturally follows out[last], so the wrap point is continuous.
  for (let i = 0; i < fadeSamples; i++) {
    const t = i / fadeSamples;
    samples[i] = raw[i] * t + raw[loopSamples + i] * (1 - t);
  }
  return normalize(samples, 0.82);
}

/**
 * Enemy attack: a short aggressive growl. A detuned pair of falling saw-like
 * tones sits under a band-passed noise snarl so it cuts through footsteps.
 */
function enemyAttack() {
  const rng = mulberry32(0x3a71);
  const duration = 0.34;
  const samples = makeBuffer(duration);
  const snarl = new Biquad(SAMPLE_RATE).setBandpass(620, 1.1);
  const low = new Biquad(SAMPLE_RATE).setLowpass(900, 0.8);
  let phaseA = 0;
  let phaseB = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 168 - 64 * Math.min(1, t * 3.2);
    phaseA += (TAU * freq) / SAMPLE_RATE;
    phaseB += (TAU * freq * 1.012) / SAMPLE_RATE;
    const attack = Math.min(1, t / 0.015);
    const envelope = Math.exp(-t * 7.5) * attack;
    const tone = (Math.sin(phaseA) + 0.55 * Math.sin(phaseB)) * 0.5;
    const rasp = snarl.process(rng() * 2 - 1) * 0.5;
    const body = low.process(rng() * 2 - 1) * 0.2;
    samples[i] = (tone * 0.7 + rasp + body) * envelope;
  }
  return normalize(samples, 0.9);
}

/** Enemy hurt: a brief, high yelp with a noisy edge. */
function enemyHurt() {
  const rng = mulberry32(0x6d2b);
  const duration = 0.24;
  const samples = makeBuffer(duration);
  const edge = new Biquad(SAMPLE_RATE).setBandpass(1500, 1.4);
  let phase = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 520 - 210 * Math.min(1, t * 4);
    phase += (TAU * freq) / SAMPLE_RATE;
    const envelope = Math.exp(-t * 16) * Math.min(1, t / 0.008);
    const tone = Math.sin(phase) * 0.62;
    const hiss = edge.process(rng() * 2 - 1) * 0.45;
    samples[i] = (tone + hiss) * envelope;
  }
  return normalize(samples, 0.86);
}

/** Enemy death: a long falling groan that collapses into low noise. */
function enemyDeath() {
  const rng = mulberry32(0x4c19);
  const duration = 0.72;
  const samples = makeBuffer(duration);
  const rumble = new Biquad(SAMPLE_RATE).setLowpass(420, 0.7);
  let phase = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 230 * Math.exp(-t * 1.9) + 42;
    phase += (TAU * freq) / SAMPLE_RATE;
    const envelope = Math.exp(-t * 3.6) * Math.min(1, t / 0.02);
    const tone = (Math.sin(phase) + 0.4 * Math.sin(phase * 1.5)) * 0.55;
    const dust = rumble.process(rng() * 2 - 1) * 0.35 * Math.exp(-t * 2.2);
    samples[i] = (tone + dust) * envelope;
  }
  return normalize(samples, 0.9);
}

/** Player hurt: a blunt body thud plus a short noise burst. */
function playerHurt() {
  const rng = mulberry32(0x2f83);
  const duration = 0.3;
  const samples = makeBuffer(duration);
  const body = new Biquad(SAMPLE_RATE).setLowpass(380, 0.75);
  const hit = new Biquad(SAMPLE_RATE).setBandpass(1200, 1.0);
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const noise = rng() * 2 - 1;
    const thump = Math.sin(TAU * (78 - 22 * t) * t) * Math.exp(-t * 18) * 0.9;
    const flesh = body.process(noise) * Math.exp(-t * 24) * 0.5;
    const crack = hit.process(noise) * Math.exp(-t * 80) * 0.35;
    samples[i] = thump + flesh + crack;
  }
  return normalize(samples, 0.92);
}

/** Player death: a slow descending tone over a fading rumble. */
function playerDeath() {
  const rng = mulberry32(0x71af);
  const duration = 1.1;
  const samples = makeBuffer(duration);
  const rumble = new Biquad(SAMPLE_RATE).setLowpass(300, 0.7);
  let phase = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 190 * Math.exp(-t * 2.4) + 38;
    phase += (TAU * freq) / SAMPLE_RATE;
    const envelope = Math.exp(-t * 2.6) * Math.min(1, t / 0.03);
    const tone = (Math.sin(phase) + 0.35 * Math.sin(phase * 2.01)) * 0.5;
    const dust = rumble.process(rng() * 2 - 1) * 0.3 * Math.exp(-t * 1.7);
    samples[i] = (tone + dust) * envelope;
  }
  return normalize(samples, 0.9);
}

const SOUNDS = [
  {
    id: 'footstep_solid',
    file: 'footstep_solid.wav',
    label: 'Шаг по твёрдой поверхности',
    loop: false,
    gain: 0.9,
    build: footstepSolid,
  },
  {
    id: 'footstep_water',
    file: 'footstep_water.wav',
    label: 'Шаг по воде',
    loop: false,
    gain: 0.9,
    build: footstepWater,
  },
  {
    id: 'jump',
    file: 'jump.wav',
    label: 'Начало прыжка',
    loop: false,
    gain: 0.85,
    build: jump,
  },
  {
    id: 'jump_water',
    file: 'jump_water.wav',
    label: 'Начало прыжка из воды',
    loop: false,
    gain: 0.9,
    build: jumpWater,
  },
  {
    id: 'land',
    file: 'land.wav',
    label: 'Приземление на твёрдую поверхность',
    loop: false,
    gain: 0.95,
    build: landSolid,
  },
  {
    id: 'land_water',
    file: 'land_water.wav',
    label: 'Приземление в воду',
    loop: false,
    gain: 0.95,
    build: landWater,
  },
  {
    id: 'wind',
    file: 'wind.wav',
    label: 'Завывающий ветер',
    loop: true,
    gain: 0.8,
    build: wind,
  },
  {
    id: 'enemy_attack',
    file: 'enemy_attack.wav',
    label: 'Атака врага',
    loop: false,
    gain: 0.95,
    build: enemyAttack,
  },
  {
    id: 'enemy_hurt',
    file: 'enemy_hurt.wav',
    label: 'Ранение врага',
    loop: false,
    gain: 0.9,
    build: enemyHurt,
  },
  {
    id: 'enemy_death',
    file: 'enemy_death.wav',
    label: 'Смерть врага',
    loop: false,
    gain: 1,
    build: enemyDeath,
  },
  {
    id: 'player_hurt',
    file: 'player_hurt.wav',
    label: 'Ранение игрока',
    loop: false,
    gain: 1,
    build: playerHurt,
  },
  {
    id: 'player_death',
    file: 'player_death.wav',
    label: 'Смерть игрока',
    loop: false,
    gain: 1,
    build: playerDeath,
  },
];

function encodeWav(samples, sampleRate = SAMPLE_RATE) {
  const dataLength = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataLength);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataLength, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataLength, 40);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buffer;
}

function preview(samples) {
  let peak = 0;
  let sum = 0;
  for (const value of samples) {
    peak = Math.max(peak, Math.abs(value));
    sum += value * value;
  }
  return {
    duration: samples.length / SAMPLE_RATE,
    peak,
    rms: Math.sqrt(sum / samples.length),
  };
}

mkdirSync(OUT_DIR, { recursive: true });
const showPreview = process.argv.includes('--preview');
const manifest = {
  format: 'huarev-sound-pack',
  version: 1,
  sampleRate: SAMPLE_RATE,
  generatedBy: 'tools/generate-sounds.mjs',
  sounds: [],
};

for (const sound of SOUNDS) {
  const samples = sound.build();
  const wav = encodeWav(samples);
  writeFileSync(join(OUT_DIR, sound.file), wav);
  manifest.sounds.push({
    id: sound.id,
    file: sound.file,
    label: sound.label,
    loop: sound.loop,
    gain: sound.gain,
  });
  if (showPreview) {
    const stats = preview(samples);
    console.log(
      `${sound.file}: ${stats.duration.toFixed(2)} с, пик ${stats.peak.toFixed(2)}, `
      + `RMS ${stats.rms.toFixed(3)}, ${(wav.length / 1024).toFixed(1)} КиБ`,
    );
  } else {
    console.log(`+ ${sound.file} (${(wav.length / 1024).toFixed(1)} КиБ)`);
  }
}

writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`Записан manifest.json: звуков ${manifest.sounds.length}.`);
