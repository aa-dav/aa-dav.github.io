#!/usr/bin/env node
/**
 * Full browser smoke test for HuaRev v0.2.
 * Usage: node tools/cdp-smoke-test.mjs [url] [optional-screenshot-dir]
 * Requires a Chrome instance started with --remote-debugging-port=9223.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MINIMAL_LEVEL } from './test-level.mjs';

const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
const targetUrl = process.argv[2] || 'http://127.0.0.1/HuaRev/';
const outputDir = process.argv[3] ? resolve(process.argv[3]) : null;
const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

// The shared fixture stays emitter-free: other tests click around the room
// centre where an emitter would steal the selection. Sound emitters get their
// own copy, loaded only for the dedicated checks below.
const LEVEL_WITH_EMITTER = {
  ...MINIMAL_LEVEL,
  emitters: [
    {
      id: 'emitter-wind',
      name: 'Ветер',
      x: 0,
      y: 1.6,
      z: 0,
      sound: 'wind',
      distance: 20,
      radius: 4,
      volume: 70,
    },
  ],
};

// Enemy checks get their own copy too: the shared fixture is clicked around
// during editor tests, and a spawn marker would steal those clicks.
const LEVEL_WITH_ENEMY = {
  ...MINIMAL_LEVEL,
  enemies: [
    {
      id: 'enemy-test',
      name: 'Тестовый враг',
      type: 'sentry',
      x: -3,
      y: 0,
      z: -3,
      yaw: 0,
      health: 100,
      speed: 2.6,
      damage: 9,
      attackRange: 1.6,
      attackCooldown: 1.1,
      radius: 0.36,
      height: 1.7,
    },
  ],
};

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 1;
    this.pending = new Map();
    this.events = new Map();
  }
  async open() {
    await new Promise((resolveOpen, rejectOpen) => {
      this.ws.addEventListener('open', resolveOpen, { once: true });
      this.ws.addEventListener('error', rejectOpen, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      const listeners = this.events.get(message.method) || [];
      for (const listener of listeners) listener(message.params);
    });
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((resolveSend, rejectSend) => {
      this.pending.set(id, { resolve: resolveSend, reject: rejectSend });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, listener) {
    const listeners = this.events.get(method) || [];
    listeners.push(listener);
    this.events.set(method, listeners);
  }
  close() {
    this.ws.close();
  }
}

const checks = [];
function check(name, ok, details = null) {
  checks.push({ name, ok: Boolean(ok), details });
}

async function main() {
  const targets = await (await fetch(`${endpoint}/json/list`)).json();
  const page = targets.find((target) => target.type === 'page');
  if (!page) throw new Error('No page target');
  const client = new Cdp(page.webSocketDebuggerUrl);
  await client.open();

  const consoleErrors = [];
  const exceptions = [];
  client.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error' || params.type === 'assert') {
      consoleErrors.push(params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
    }
  });
  client.on('Runtime.exceptionThrown', (params) => {
    exceptions.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text || 'exception');
  });

  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Page.navigate', { url: targetUrl });

  const getValue = async (expression) => {
    const result = await client.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  };

  const key = async (code, keyValue, virtualKeyCode, holdMs = 60) => {
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: keyValue, code, windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode,
    });
    await delay(holdMs);
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: keyValue, code, windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode,
    });
  };

  const keyDown = (code, keyValue, virtualKeyCode) => client.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: keyValue, code, windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode,
  });
  const keyUp = (code, keyValue, virtualKeyCode) => client.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: keyValue, code, windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode,
  });

  const click = async (x, y) => {
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await delay(80);
  };

  const screenshot = async (name) => {
    if (!outputDir) return;
    mkdirSync(outputDir, { recursive: true });
    const shot = await client.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(outputDir, `${name}.png`), Buffer.from(shot.data, 'base64'));
  };

  for (let i = 0; i < 120; i++) {
    await delay(200);
    if (await getValue('Boolean(window.__HUAREV__?.ready)')) break;
  }
  const boot = await getValue(`(() => ({
    ready: window.__HUAREV__?.ready,
    status: document.getElementById('boot-status')?.textContent,
    mode: window.__HUAREV__?.mode,
  }))()`);
  check('boot ready', boot.ready, boot);
  if (!boot.ready) {
    console.log(JSON.stringify({ checks, boot, consoleErrors, exceptions }, null, 2));
    process.exitCode = 1;
    return;
  }

  await getValue(`window.__HUAREV__.loadLevelData(${JSON.stringify(MINIMAL_LEVEL)})`);
  await delay(250);

  const initial = await getValue(`(() => {
    const app = window.__HUAREV__;
    return {
      mode: app.mode,
      body: document.body.className,
      sectors: app.level.sectors.length,
      portals: app.level.portals.length,
      playerFeet: Array.from(app.player.feet),
      grounded: app.player.grounded,
      floorMaterial: app.level.sectors[0].floorMaterial,
      wallMaterial: app.level.sectors[0].wallMaterials[0],
    };
  })()`);
  check('starts in game mode', initial.mode === 'game' && initial.body.includes('is-game'), initial);
  check('new material model loaded', initial.floorMaterial.texture === 'asphalt' && initial.wallMaterial.texture === 'brick_red', initial);

  // Game collision: deterministic fixed-step simulation into the east wall.
  const collision = await getValue(`(() => {
    const player = window.__HUAREV__.player;
    player.teleportEye([6, 1.62, 0], Math.PI / 2, 0);
    const input = {
      consumeMouse: () => ({ dx: 0, dy: 0 }),
      isDown: (code) => code === 'KeyW',
      consumePressed: () => false,
    };
    for (let i = 0; i < 240; i++) player.update(1 / 60, input);
    return { feet: Array.from(player.feet), grounded: player.grounded };
  })()`);
  check('wall collision stops player before x=8', collision.feet[0] < 7.75 && collision.feet[0] > 7.2, collision);

  // Jump and gravity (same deterministic simulation).
  const jump = await getValue(`(() => {
    const player = window.__HUAREV__.player;
    player.teleportEye([0, 1.62, 0], 0, 0);
    let space = true;
    const input = {
      consumeMouse: () => ({ dx: 0, dy: 0 }),
      isDown: () => false,
      consumePressed: (code) => {
        if (code !== 'Space' || !space) return false;
        space = false;
        return true;
      },
    };
    for (let i = 0; i < 12; i++) player.update(1 / 60, input);
    const mid = { y: player.feet[1], grounded: player.grounded };
    for (let i = 0; i < 180; i++) player.update(1 / 60, input);
    return { mid, end: { y: player.feet[1], grounded: player.grounded } };
  })()`);
  const jumpMid = jump.mid;
  const jumpEnd = jump.end;
  check('jump leaves ground', jumpMid.y > 0.12 && jumpMid.grounded === false, jumpMid);
  check('gravity returns player to floor', jumpEnd.y < 0.02 && jumpEnd.grounded === true, jumpEnd);

  const soundPackInfo = await getValue(`(() => ({
    loaded: window.__HUAREV__.soundPack?.loaded || 0,
    sounds: window.__HUAREV__.soundPack?.getSounds().map((sound) => sound.id) || [],
  }))()`);
  check('sound pack loaded', soundPackInfo.loaded === 12
    && ['enemy_attack', 'enemy_hurt', 'enemy_death', 'player_hurt', 'player_death']
      .every((id) => soundPackInfo.sounds.includes(id)), soundPackInfo);

  const soundEvents = await getValue(`(() => {
    const app = window.__HUAREV__;
    const player = app.player;
    const sector = app.level.sectors[0];
    const events = [];
    const original = player.onSound;
    const record = (kind, details) => events.push({ kind, water: Boolean(details && details.water) });
    player.onSound = record;
    player.teleportEye([0, 1.62, 0], 0, 0);
    let space = true;
    const jumpInput = {
      consumeMouse: () => ({ dx: 0, dy: 0 }),
      isDown: () => false,
      consumePressed: (code) => {
        if (code !== 'Space' || !space) return false;
        space = false;
        return true;
      },
    };
    for (let i = 0; i < 10; i++) player.update(1 / 60, jumpInput);
    for (let i = 0; i < 200; i++) player.update(1 / 60, jumpInput);
    const walkInput = {
      consumeMouse: () => ({ dx: 0, dy: 0 }),
      isDown: (code) => code === 'KeyW',
      consumePressed: () => false,
    };
    for (let i = 0; i < 200; i++) player.update(1 / 60, walkInput);

    const dryEvents = [...events];
    events.length = 0;
    const previousMaterial = sector.floorMaterial;
    // The water variant is selected by the "water ripple" flag, not by the
    // texture id: asphalt with ripples must sound like water.
    sector.floorMaterial = { ...previousMaterial, animated: true };
    space = true;
    player.teleportEye([0, 1.62, 0], 0, 0);
    for (let i = 0; i < 10; i++) player.update(1 / 60, jumpInput);
    const rippleJump = events.find((event) => event.kind === 'jump') || null;

    events.length = 0;
    // Conversely, a water tile with ripples disabled must sound like solid ground.
    sector.floorMaterial = { ...previousMaterial, texture: 'water', animated: false };
    space = true;
    player.teleportEye([0, 1.62, 0], 0, 0);
    for (let i = 0; i < 10; i++) player.update(1 / 60, jumpInput);
    const stillJump = events.find((event) => event.kind === 'jump') || null;

    // A polyhedron top is solid ground even when the floor underneath ripples.
    sector.floorMaterial = { ...previousMaterial, animated: true };
    const prism = app.level.createPolyhedron(sector.id, 'prism', {
      polygon: [[-2, -2], [2, -2], [2, 2], [-2, 2]],
      bottomHeight: 0,
      topHeight: 1,
      attachFloor: false,
      attachCeiling: false,
    });
    events.length = 0;
    space = false;
    player.teleportEye([0, 1 + player.eyeHeight, 0], 0, 0);
    for (let i = 0; i < 4; i++) player.update(1 / 60, jumpInput);
    space = true;
    for (let i = 0; i < 10; i++) player.update(1 / 60, jumpInput);
    const solidJump = events.find((event) => event.kind === 'jump') || null;
    sector.polyhedra = sector.polyhedra.filter((item) => item !== prism);
    sector.floorMaterial = previousMaterial;
    player.onSound = original;
    return { dryEvents, rippleJump, stillJump, solidJump };
  })()`);
  check('jump and landing sounds emitted', soundEvents.dryEvents.some((event) => event.kind === 'jump')
    && soundEvents.dryEvents.some((event) => event.kind === 'land'), soundEvents.dryEvents);
  check('footsteps emitted while walking', soundEvents.dryEvents.filter((event) => event.kind === 'footstep').length >= 3, soundEvents.dryEvents);
  check('rippling floor uses water variant', soundEvents.rippleJump?.water === true, soundEvents.rippleJump);
  check('water tile without ripples stays dry', soundEvents.stillJump?.water === false, soundEvents.stillJump);
  check('polyhedron top sounds solid above a rippling floor', soundEvents.solidJump?.water === false, soundEvents.solidJump);

  await getValue(`window.__HUAREV__.loadLevelData(${JSON.stringify(LEVEL_WITH_EMITTER)})`);
  await delay(300);
  const emitterInfo = await getValue(`(() => {
    const app = window.__HUAREV__;
    return {
      emitters: app.level.emitters.map((emitter) => ({ id: emitter.id, sound: emitter.sound })),
      voices: app.soundPack?.voices.size || 0,
      exported: JSON.parse(JSON.stringify(app.level.toJSON())).emitters,
    };
  })()`);
  check('emitter parsed from level', emitterInfo.emitters.length === 1
    && emitterInfo.emitters[0].sound === 'wind', emitterInfo);
  check('emitter loop voice created', emitterInfo.voices === 1, emitterInfo);
  check('emitter round-trips through JSON', emitterInfo.exported.length === 1
    && emitterInfo.exported[0].distance === 20 && emitterInfo.exported[0].volume === 70, emitterInfo);

  // F4 -> 3D editor.
  await key('F4', 'F4', 115);
  await delay(500);
  const editorMode = await getValue(`(() => ({
    mode: window.__HUAREV__.mode,
    body: document.body.className,
    editorActive: window.__HUAREV__.editor.active,
  }))()`);
  check('F4 enters 3D editor', editorMode.mode === 'editor3d' && editorMode.body.includes('is-editor3d'), editorMode);

  const emitterGizmo = await getValue(`(() => ({
    showEmitters: window.__HUAREV__.renderer.showEmitters,
    count: window.__HUAREV__.level.emitters.length,
  }))()`);
  check('emitter cube visible in 3D editor', emitterGizmo.showEmitters === true && emitterGizmo.count === 1, emitterGizmo);

  await getValue(`(() => {
    const app = window.__HUAREV__;
    app.camera.setPose([0, 1.6, 3], 0, 0);
    app.refreshTarget();
  })()`);
  const emitterAim = await getValue(`(() => {
    const app = window.__HUAREV__;
    const target = app.target;
    return {
      target: target ? { kind: target.kind, id: target.emitter?.id || null, surface: target.surface || null } : null,
      mode: app.mode,
      camera: Array.from(app.camera.position),
      emitters: app.level.emitters.map((emitter) => [emitter.id, emitter.x, emitter.y, emitter.z]),
    };
  })()`);
  check('crosshair targets the emitter cube', emitterAim.target?.kind === 'emitter'
    && emitterAim.target.id === 'emitter-wind', emitterAim);

  const heightBefore = await getValue('window.__HUAREV__.level.emitters[0].y');
  await key('PageUp', 'PageUp', 33);
  await delay(150);
  const heightAfter = await getValue('window.__HUAREV__.level.emitters[0].y');
  check('PgUp raises the emitter', heightAfter > heightBefore + 0.4, { heightBefore, heightAfter });

  // Back to the emitter-free fixture so the emitter cube cannot intercept the
  // texture/height rays used by the checks below.
  await getValue(`window.__HUAREV__.loadLevelData(${JSON.stringify(MINIMAL_LEVEL)})`);
  await delay(300);

  const profileInfo = await getValue(`(() => {
    const app = window.__HUAREV__;
    const level = app.level;
    const sector = level.sectors[0];
    const before = app.renderer.sectorMeshes[0].triangleCount;
    const solid = level.createPolyhedron(sector.id, 'profile', {
      polygon: [[-2, -2], [2, -2], [2, 2], [-2, 2]],
      section: [[0, 0], [0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
      attachFloor: false,
      attachCeiling: false,
      bottomHeight: 1,
      topHeight: 3,
    });
    app.renderer.buildLevel(level);
    const json = JSON.parse(JSON.stringify(level.toJSON())).sectors[0].polyhedra
      .find((item) => item.id === solid.id);
    const under = app.player.findSupport(0, 0, 0);
    const onTop = app.player.findSupport(0, 0, 3);
    let concaveRejected = false;
    try {
      level.createPolyhedron(sector.id, 'profile', {
        polygon: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
        section: [[0, 0], [1, 0], [0.4, 0.4], [1, 1], [0, 1]],
        bottomHeight: 1,
        topHeight: 2,
      });
    } catch {
      concaveRejected = true;
    }
    app.sectionEditor.openFor(solid);
    const sectionPanel = document.getElementById('section-editor').getAttribute('aria-hidden');
    app.sectionEditor.insertOnEdge(0, { x: 0.25, y: 0 });
    const sectionAfterAdd = solid.section.length;
    const beforeMirror = solid.section.map((point) => ({ ...point }));
    app.sectionEditor.mirror('x');
    const mirrorOk = solid.section.every((point) => beforeMirror.some((source) => (
      Math.abs(1 - source.x - point.x) < 1e-6 && Math.abs(source.y - point.y) < 1e-6
    )));
    const lengthBeforeRotate = solid.section.length;
    app.sectionEditor.rotate(-1);
    const rotatedOk = solid.section.length === lengthBeforeRotate
      && solid.section.every((point) => point.x >= -1e-9 && point.x <= 1 + 1e-9
        && point.y >= -1e-9 && point.y <= 1 + 1e-9);
    const wallCount = solid.wallMaterials.length;
    app.sectionEditor.close();
    const result = {
      type: solid.type,
      vertices: solid.polygon.length,
      derived: [solid.polygon[3].x, solid.polygon[3].z],
      section: solid.section.length,
      sectionAfterAdd,
      wallCount,
      mirrorOk,
      rotatedOk,
      jsonSection: json.section.length,
      jsonType: json.type,
      triangles: app.renderer.sectorMeshes[0].triangleCount - before,
      underCeiling: under?.ceiling ?? null,
      underFloor: under?.floor ?? null,
      topFloor: onTop?.floor ?? null,
      topIsSolid: Boolean(onTop?.solid),
      concaveRejected,
      sectionPanel,
    };
    level.removePolyhedronById(sector.id, solid.id);
    app.renderer.buildLevel(level);

    // A pipe at chest height must block the player even when its ankle-level
    // section is empty (the section starts above the unit-square bottom).
    const raised = level.createPolyhedron(sector.id, 'profile', {
      polygon: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
      section: [[0.5, 0.35], [0.75, 0.5], [0.75, 0.7], [0.5, 0.85], [0.25, 0.7], [0.25, 0.5]],
      attachFloor: false,
      attachCeiling: false,
      bottomHeight: 1.2,
      topHeight: 1.8,
    });
    app.renderer.buildLevel(level);
    const walker = app.player;
    walker.teleportEye([-4, 1.62, 0], Math.PI / 2, 0);
    const walkInput = {
      consumeMouse: () => ({ dx: 0, dy: 0 }),
      isDown: (code) => code === 'KeyW',
      consumePressed: () => false,
    };
    for (let i = 0; i < 200; i++) walker.update(1 / 60, walkInput);
    result.blockedX = walker.feet[0];
    result.blockedFeetY = walker.feet[1];
    level.removePolyhedronById(sector.id, raised.id);

    // A tapered profile: the two ends have independent heights and the top
    // surface therefore slopes along the length.
    const taper = level.createPolyhedron(sector.id, 'profile', {
      polygon: [[-3, 3], [3, 3], [1, 6], [-1, 6]],
      section: [[0, 0], [1, 0], [1, 1], [0, 1]],
      endA: { bottomHeight: 0, topHeight: 1, attachFloor: false, attachCeiling: false },
      endB: { bottomHeight: 2, topHeight: 3, attachFloor: false, attachCeiling: false },
    });
    app.renderer.buildLevel(level);
    const taperJson = JSON.parse(JSON.stringify(level.toJSON())).sectors[0].polyhedra
      .find((item) => item.id === taper.id);
    result.taperLow = app.player.findSupport(0, 3.2, 3)?.floor ?? null;
    result.taperHigh = app.player.findSupport(0, 5.8, 3)?.floor ?? null;
    result.jsonEndA = taperJson.endA;
    result.jsonEndB = taperJson.endB;
    level.removePolyhedronById(sector.id, taper.id);
    app.renderer.buildLevel(level);
    return result;
  })()`);
  check('profile footprint is a convex quadrilateral', profileInfo.type === 'profile'
    && profileInfo.vertices === 4
    && Math.abs(profileInfo.derived[0] + 2) < 1e-6
    && Math.abs(profileInfo.derived[1] - 2) < 1e-6, profileInfo);
  check('profile ends are exported independently', profileInfo.jsonEndA?.topHeight === 0 + 1
    && profileInfo.jsonEndB?.topHeight === 3
    && profileInfo.jsonEndB?.bottomHeight === 2, profileInfo);
  check('tapered profile changes its top along the length', profileInfo.taperHigh !== null
    && profileInfo.taperLow !== null
    && profileInfo.taperHigh - profileInfo.taperLow > 1, profileInfo);
  check('profile section is stored and exported', profileInfo.jsonSection === 5
    && profileInfo.jsonType === 'profile', profileInfo);
  check('profile section editor adds a point', profileInfo.sectionAfterAdd === profileInfo.jsonSection + 1
    && profileInfo.wallCount === profileInfo.sectionAfterAdd, profileInfo);
  check('profile section mirrors across axis', profileInfo.mirrorOk === true, profileInfo);
  check('profile section rotates 90 degrees inside the unit square', profileInfo.rotatedOk === true, profileInfo);
  check('profile builds extra 3D geometry', profileInfo.triangles > 0, profileInfo);
  check('profile works as a ceiling and a walkable top', profileInfo.underCeiling === 1
    && profileInfo.topFloor === 3 && profileInfo.topIsSolid, profileInfo);
  check('profile blocks the player like a solid', profileInfo.blockedX < -0.75
    && profileInfo.blockedFeetY > -0.01, profileInfo);
  check('concave profile section is rejected', profileInfo.concaveRejected === true, profileInfo);
  check('profile section editor opens', profileInfo.sectionPanel === 'false', profileInfo);

  const profileNormals = await getValue(`(async () => {
    const app = window.__HUAREV__;
    const level = app.level;
    const sector = level.sectors[0];
    const geo = await import('./js/geometry.js');
    const shapes = [
      { polygon: [[-2, -2], [2, -2], [2, 2], [-2, 2]], section: [[0.6, 0.6], [0.9, 0.6], [0.9, 0.9], [0.6, 0.9]] },
      { polygon: [[-2, -2], [-2, 2], [2, 2], [2, -2]], section: [[0.6, 0.6], [0.9, 0.6], [0.9, 0.9], [0.6, 0.9]] },
      { polygon: [[-2, -2], [2, -2], [2, 2], [-2, 2]], section: [[0, 0], [0.5, 0], [1, 0], [1, 1], [0, 1]] },
    ];
    let minDot = Infinity;
    let count = 0;
    for (const shape of shapes) {
      const solid = level.createPolyhedron(sector.id, 'profile', {
        polygon: shape.polygon,
        section: shape.section,
        endA: { bottomHeight: 0, topHeight: 2, attachFloor: false, attachCeiling: false },
        endB: { bottomHeight: 0, topHeight: 2, attachFloor: false, attachCeiling: false },
      });
      const ends = level.getProfileEnds(solid, sector);
      const section = solid.section;
      const centre = section.reduce(
        (acc, point) => ({ x: acc.x + point.x / section.length, y: acc.y + point.y / section.length }),
        { x: 0, y: 0 },
      );
      const near = geo.profilePointAt(solid, centre.x, centre.y, ends, 0);
      const far = geo.profilePointAt(solid, centre.x, centre.y, ends, 1);
      const solidCentre = [
        (near[0] + far[0]) / 2,
        (near[1] + far[1]) / 2,
        (near[2] + far[2]) / 2,
      ];
      for (const face of geo.getPolyhedronFaces(level, 0).filter((item) => item.polyhedron === solid)) {
        const faceCentre = face.points.reduce(
          (acc, point) => [
            acc[0] + point[0] / face.points.length,
            acc[1] + point[1] / face.points.length,
            acc[2] + point[2] / face.points.length,
          ],
          [0, 0, 0],
        );
        const dot = face.normal[0] * (faceCentre[0] - solidCentre[0])
          + face.normal[1] * (faceCentre[1] - solidCentre[1])
          + face.normal[2] * (faceCentre[2] - solidCentre[2]);
        minDot = Math.min(minDot, dot);
        count += 1;
      }
      level.removePolyhedronById(sector.id, solid.id);
    }
    app.renderer.buildLevel(level);
    return { minDot, count };
  })()`);
  check('profile faces stay outward for either winding and off-centre sections',
    profileNormals.minDot > -1e-6 && profileNormals.count >= 18, profileNormals);

  const profileHeights = await getValue(`(() => {
    const app = window.__HUAREV__;
    const editor = app.editor;
    const level = app.level;
    const sector = level.sectors[0];
    const solid = level.createPolyhedron(sector.id, 'profile', {
      polygon: [[-2, -2], [2, -2], [2, 2], [-2, 2]],
      section: [[0, 0], [1, 0], [1, 1], [0, 1]],
      endA: { bottomHeight: 0, topHeight: 1, attachFloor: true, attachCeiling: false },
      endB: { bottomHeight: 0, topHeight: 1, attachFloor: false, attachCeiling: false },
    });
    app.renderer.buildLevel(level);
    editor.selectPolyhedron(sector.id, solid.id, false);
    editor.refreshInspector();
    const ends = () => {
      const resolved = level.getProfileEnds(solid, sector);
      return { a: [resolved.a.bottom, resolved.a.top], b: [resolved.b.bottom, resolved.b.top] };
    };
    const setHeight = (id, value) => {
      const input = document.getElementById(id);
      input.value = String(value);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const before = ends();
    setHeight('profile-a-height', 2);
    const afterA = ends();
    setHeight('profile-b-height', 1.5);
    const afterB = ends();
    const fields = {
      aHeight: document.getElementById('profile-a-height').value,
      bHeight: document.getElementById('profile-b-height').value,
    };
    level.removePolyhedronById(sector.id, solid.id);
    editor.clearSelection();
    app.renderer.buildLevel(level);
    return { before, afterA, afterB, fields };
  })()`);
  check('profile end height fields resize each end independently',
    profileHeights.afterA.a[1] === 2
    && profileHeights.afterA.b[1] === 1
    && profileHeights.afterB.b[1] === 1.5
    && profileHeights.fields.aHeight === '2'
    && profileHeights.fields.bHeight === '1.5', profileHeights);

  const profileFace = await getValue(`(() => {
    const app = window.__HUAREV__;
    const level = app.level;
    const sector = level.sectors[0];
    const solid = level.createPolyhedron(sector.id, 'profile', {
      polygon: [[-2, -2], [2, -2], [2, 2], [-2, 2]],
      section: [[0, 0], [1, 0], [1, 1], [0, 1]],
      attachFloor: false,
      attachCeiling: false,
      bottomHeight: 1,
      topHeight: 3,
    });
    app.renderer.buildLevel(level);
    app.setMode('editor3d', { requestPointerLock: false });
    app.camera.setPose([0, 1.6, -5], Math.PI, 0);
    return solid.id;
  })()`);
  await delay(600);
  const profileHit = await getValue(`(() => {
    const target = window.__HUAREV__.target;
    return target ? {
      surface: target.surface,
      faceType: target.faceType,
      label: target.label,
      texture: target.material?.texture || null,
    } : null;
  })()`);
  check('profile end face is raycastable in 3D', profileHit?.surface === 'polyhedron'
    && profileHit.faceType === 'end' && profileHit.label.includes('ТОРЕЦ'), profileHit);
  await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    app.level.removePolyhedronById(sector.id, ${JSON.stringify(profileFace)});
    app.renderer.buildLevel(app.level);
    app.setMode('topdown', { requestPointerLock: false });
  })()`);

  const profileCreated = await getValue(`(() => {
    const app = window.__HUAREV__;
    const editor = app.editor;
    const before = app.level.sectors.reduce((sum, sector) => sum + sector.polyhedra.length, 0);
    document.getElementById('btn-add-profile').click();
    const startedActive = document.getElementById('btn-add-profile').classList.contains('is-active');
    const canvas = document.getElementById('editor-canvas');
    const rect = canvas.getBoundingClientRect();
    for (const [x, z] of [[-3, 3], [3, 3], [3, 7], [-3, 7]]) {
      const screen = editor.worldToScreen(x, z);
      const options = {
        clientX: rect.left + screen.x,
        clientY: rect.top + screen.y,
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
        bubbles: true,
      };
      canvas.dispatchEvent(new PointerEvent('pointerdown', options));
      canvas.dispatchEvent(new PointerEvent('pointerup', options));
    }
    const created = app.level.sectors.flatMap((sector) => sector.polyhedra).find((solid) => solid.type === 'profile');
    return {
      before,
      after: app.level.sectors.reduce((sum, sector) => sum + sector.polyhedra.length, 0),
      tool: editor.tool,
      startedActive,
      finishedActive: document.getElementById('btn-add-profile').classList.contains('is-active'),
      vertices: created?.polygon.length || 0,
      section: created?.section.length || 0,
      derived: created ? [created.polygon[3].x, created.polygon[3].z] : null,
    };
  })()`);
  check('profile tool creates a four-point profile in 2D', profileCreated.after === profileCreated.before + 1
    && profileCreated.vertices === 4
    && profileCreated.section >= 3, profileCreated);
  check('profile button stays highlighted while drawing', profileCreated.startedActive === true
    && profileCreated.finishedActive === false, profileCreated);

  const priority = await getValue(`(() => {
    const app = window.__HUAREV__;
    const editor = app.editor;
    const level = app.level;
    const sector = level.sectors[0];
    const make = (polygon, topHeight) => level.createPolyhedron(sector.id, 'prism', {
      polygon,
      bottomHeight: 0,
      topHeight,
      attachFloor: true,
      attachCeiling: false,
    });
    const first = make([[0, 0], [4, 0], [4, 4], [0, 4]], 2);
    const second = make([[0, 0], [2, 0], [2, 2], [0, 2]], 1);
    const corner = make([[8, 8], [6, 8], [6, 6], [8, 6]], 1);
    app.renderer.buildLevel(level);
    const shared = editor.worldToScreen(0, 0);
    const cornerPoint = editor.worldToScreen(8, 8);
    const candidateAt = (screen) => editor.findPointCandidates(screen.x, screen.y)[0];
    editor.selectPolyhedron(sector.id, first.id, false);
    const whenFirst = candidateAt(shared);
    editor.selectPolyhedron(sector.id, second.id, false);
    const whenSecond = candidateAt(shared);
    editor.selectSector(sector.id, false);
    const whenRoom = candidateAt(cornerPoint);
    const result = {
      firstWins: whenFirst.kind === 'solid' && whenFirst.solidId === first.id,
      secondWins: whenSecond.kind === 'solid' && whenSecond.solidId === second.id,
      roomWins: whenRoom.kind === 'sector',
    };
    for (const solid of [first, second, corner]) level.removePolyhedronById(sector.id, solid.id);
    editor.clearSelection();
    app.renderer.buildLevel(level);
    return result;
  })()`);
  check('selected solid points win capture priority', priority.firstWins && priority.secondWins, priority);
  check('selected room points win capture priority', priority.roomWins === true, priority);

  await getValue(`(() => {
    const app = window.__HUAREV__;
    for (const sector of app.level.sectors) {
      const solid = sector.polyhedra.find((item) => item.type === 'profile');
      if (solid) app.level.removePolyhedronById(sector.id, solid.id);
    }
    app.renderer.buildLevel(app.level);
    app.setMode('editor3d', { requestPointerLock: false });
  })()`);

  // T -> edit the wall under the crosshair.
  await getValue(`(() => window.__HUAREV__.camera.setPose([0, 1.65, 0], Math.PI / 2, 0))()`);
  await delay(200);
  await key('KeyT', 't', 84);
  await delay(350);
  const textureOpen = await getValue(`(() => {
    const app = window.__HUAREV__;
    return {
      open: app.textureEditor.isOpen(),
      body: document.body.className,
      target: app.target ? { surface: app.target.surface, sector: app.target.sectorName, texture: app.target.material.texture } : null,
      panelDisplay: getComputedStyle(document.getElementById('texture-editor')).display,
    };
  })()`);
  check('T opens texture editor on aimed surface', textureOpen.open && textureOpen.panelDisplay === 'flex', textureOpen);
  check('texture target is a wall', textureOpen.target?.surface === 'wall', textureOpen.target);

  await getValue(`(async () => {
    document.getElementById('texture-picker-button').click();
    await new Promise((resolve) => setTimeout(resolve, 40));
    const tile = [...document.querySelectorAll('#texture-picker-grid .texture-picker-tile')]
      .find((item) => item.textContent.includes('Деревянные доски'));
    tile.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const scale = document.getElementById('texture-scale');
    scale.value = '2';
    scale.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await delay(200);
  const textureChanged = await getValue(`(() => {
    const sector = window.__HUAREV__.level.sectors[0];
    return {
      wallTextures: sector.wallMaterials.map((material) => material.texture),
      scales: sector.wallMaterials.map((material) => material.scale),
      animated: document.getElementById('texture-animated').checked,
    };
  })()`);
  check('texture and UV params apply live', textureChanged.wallTextures.some((value) => value === 'wood') && textureChanged.scales.some((value) => value === 2), textureChanged);
  await screenshot('texture-editor');

  await key('Escape', 'Escape', 27);
  await delay(250);
  const textureStillOpen = await getValue('window.__HUAREV__.textureEditor.isOpen()');
  check('Escape closes texture editor', textureStillOpen === false, { textureStillOpen });

  // PgUp on a wall raises the floor by one meter, PgDn on the ceiling lowers it.
  await getValue(`(() => window.__HUAREV__.camera.setPose([0, 1.65, 0], Math.PI / 2, 0))()`);
  await key('PageUp', 'PageUp', 33);
  await delay(300);
  const floorAfter = await getValue('window.__HUAREV__.level.sectors[0].floorHeight');
  check('PageUp raises floor by 0.5 m', Math.abs(floorAfter - 0.5) < 1e-6, { floorAfter });

  await getValue(`(() => window.__HUAREV__.camera.setPose([0, 1.7, 0], Math.PI / 2, 1.2))()`);
  await delay(200);
  await key('PageDown', 'PageDown', 34);
  await delay(300);
  const ceilingAfter = await getValue('window.__HUAREV__.level.sectors[0].ceilingHeight');
  check('PageDown lowers ceiling by 0.5 m', Math.abs(ceilingAfter - 3.5) < 1e-6, { ceilingAfter });

  await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    sector.floorHeight = 0;
    sector.ceilingHeight = 4;
    sector.floorMaterial.texture = 'asphalt';
    sector.ceilingMaterial.texture = 'water';
    for (const material of sector.wallMaterials) { material.texture = 'brick_red'; material.scale = 1; }
    app.level.rebuildTopology();
    app.renderer.buildLevel(app.level);
    app.player.revalidate();
    app.camera.setPose([0, 1.62, 0], Math.PI / 2, 0);
  })()`);

  // T on the floor and ceiling.
  await getValue('window.__HUAREV__.camera.setPose([0, 1.62, 0], 0, -1.2)');
  await delay(180);
  await key('KeyT', 't', 84);
  await delay(250);
  const floorTarget = await getValue('window.__HUAREV__.textureEditor.hit?.surface');
  check('T targets floor', floorTarget === 'floor', { floorTarget });
  await key('Escape', 'Escape', 27);
  await delay(180);

  await getValue('window.__HUAREV__.camera.setPose([0, 1.62, 0], 0, 1.2)');
  await delay(180);
  await key('KeyT', 't', 84);
  await delay(250);
  const ceilingTarget = await getValue('window.__HUAREV__.textureEditor.hit?.surface');
  check('T targets ceiling', ceilingTarget === 'ceiling', { ceilingTarget });
  await key('Escape', 'Escape', 27);
  await delay(180);

  // NumpadEnter -> top-down.
  await key('NumpadEnter', 'Enter', 13);
  await delay(450);
  const topdown = await getValue(`(() => ({
    mode: window.__HUAREV__.mode,
    body: document.body.className,
    editorActive: window.__HUAREV__.editor.active,
    canvasDisplay: getComputedStyle(document.getElementById('editor-canvas')).display,
  }))()`);
  check('NumpadEnter enters top-down plan', topdown.mode === 'topdown' && topdown.canvasDisplay === 'block', topdown);

  // Draw an arbitrary pentagon sharing one edge with the start room.
  await key('KeyR', 'r', 82);
  await delay(120);
  const points = await getValue(`(() => {
    const app = window.__HUAREV__;
    app.editor.zoom = 10;
    app.editor.pan.x = 0;
    app.editor.pan.z = 0;
    return [[8, -8], [24, -8], [24, 8], [16, 4], [8, 8]].map(([x, z]) => app.editor.worldToScreen(x, z));
  })()`);
  for (const point of points) await click(point.x, point.y);
  await key('Enter', 'Enter', 13);
  await delay(500);
  const polygonRoom = await getValue(`(() => {
    const app = window.__HUAREV__;
    const last = app.level.sectors[app.level.sectors.length - 1];
    return {
      sectors: app.level.sectors.length,
      portals: app.level.portals.length,
      vertices: last.polygon.length,
      tool: app.editor.tool,
      selection: app.editor.selection,
    };
  })()`);
  check('arbitrary polygon room created', polygonRoom.sectors === 2 && polygonRoom.vertices === 5, polygonRoom);
  check('shared edge creates portal', polygonRoom.portals === 1, polygonRoom);
  await screenshot('topdown-pentagon');

  // Back to 3D editor.
  await key('NumpadEnter', 'Enter', 13);
  await delay(450);
  const back3d = await getValue('window.__HUAREV__.mode');
  check('NumpadEnter returns to 3D editor', back3d === 'editor3d', { back3d });

  // Portal crossing regression: near/inside the portal plane, both rooms must
  // be promoted to root passes so there is no black half-screen.
  await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[1];
    sector.floorMaterial.texture = 'grass';
    sector.ceilingMaterial.texture = 'concrete';
    for (const material of sector.wallMaterials) material.texture = 'brick_gray';
    app.renderer.buildLevel(app.level);
  })()`);
  await getValue(`(() => window.__HUAREV__.camera.setPose([8.02, 1.65, 0], Math.PI, 0))()`);
  await delay(400);
  const tangentStats = await getValue(`(() => ({
    stats: window.__HUAREV__.stats,
    mode: window.__HUAREV__.mode,
    portals: window.__HUAREV__.level.portals.length,
  }))()`);
  check('portal tangent promotes both rooms to roots', tangentStats.stats.roots === 2 && tangentStats.stats.sectors === 2, tangentStats);
  await screenshot('portal-tangent-fixed');

  await getValue(`(() => window.__HUAREV__.camera.setPose([8.02, 1.65, 0], -Math.PI / 2, 0))()`);
  await delay(400);
  const backStats = await getValue('window.__HUAREV__.stats');
  check('portal back-view renders both sectors', backStats.roots === 2 && backStats.sectors === 2, backStats);
  await screenshot('portal-back-fixed');

  // F4 back to game: the player is dropped to the floor under the editor
  // camera, gravity is active, and editor tools must not be available.
  await key('F4', 'F4', 115);
  await delay(450);
  const gameMode = await getValue(`(() => {
    const app = window.__HUAREV__;
    return {
      mode: app.mode,
      body: document.body.className,
      feet: Array.from(app.player.feet),
      cameraY: app.camera.position[1],
      grounded: app.player.grounded,
      targetVisible: getComputedStyle(document.getElementById('target-info')).display,
    };
  })()`);
  check('F4 returns to game on the floor', gameMode.mode === 'game' && gameMode.grounded === true && Math.abs(gameMode.feet[1]) < 0.01, gameMode);
  check('HUD target tool is hidden in game', gameMode.targetVisible === 'none', gameMode);

  // A player can walk through an open portal into the adjacent sector.
  const portalWalk = await getValue(`(() => {
    const player = window.__HUAREV__.player;
    player.teleportEye([6, 1.62, 0], Math.PI / 2, 0);
    const input = {
      consumeMouse: () => ({ dx: 0, dy: 0 }),
      isDown: (code) => code === 'KeyW',
      consumePressed: () => false,
    };
    for (let i = 0; i < 240; i++) player.update(1 / 60, input);
    return player.feet[0];
  })()`);
  check('game player walks through a portal', portalWalk > 8.5, { portalWalk });

  // Return path from game through the top-down plan and back.
  await key('NumpadEnter', 'Enter', 13);
  await delay(350);
  const planFromGame = await getValue('window.__HUAREV__.mode');
  await key('NumpadEnter', 'Enter', 13);
  await delay(350);
  const gameAgain = await getValue('window.__HUAREV__.mode');
  check('NumpadEnter plan returns to game', planFromGame === 'topdown' && gameAgain === 'game', { planFromGame, gameAgain });
  await screenshot('game-mode');

  // Enemy subsystem: level entity, editor placement/inspector, 3D targeting,
  // chase/attack AI and player melee.
  await getValue(`window.__HUAREV__.loadLevelData(${JSON.stringify(LEVEL_WITH_ENEMY)})`);
  const enemyInfo = await getValue(`(() => {
    const app = window.__HUAREV__;
    return {
      enemies: app.level.enemies.map((enemy) => ({
        id: enemy.id, type: enemy.type, x: enemy.x, y: enemy.y, z: enemy.z,
        health: enemy.health, damage: enemy.damage,
      })),
      exported: JSON.parse(JSON.stringify(app.level.toJSON())).enemies,
      managerEntries: app.enemyManager.entries.length,
      drawEnemies: typeof app.renderer.drawEnemies,
    };
  })()`);
  check('enemy parsed from level', enemyInfo.enemies.length === 1
    && enemyInfo.enemies[0].id === 'enemy-test'
    && enemyInfo.enemies[0].type === 'sentry', enemyInfo);
  check('enemy round-trips through JSON', enemyInfo.exported.length === 1
    && enemyInfo.exported[0].damage === 9
    && enemyInfo.exported[0].radius === 0.36, enemyInfo);
  check('enemy runtime and renderer are wired', enemyInfo.managerEntries === 1
    && enemyInfo.drawEnemies === 'function', enemyInfo);

  await getValue(`window.__HUAREV__.setMode('topdown', { requestPointerLock: false })`);
  await delay(300);
  const enemyPlacement = await getValue(`(() => {
    const app = window.__HUAREV__;
    document.getElementById('tool-enemy').click();
    const canvas = document.getElementById('editor-canvas');
    const rect = canvas.getBoundingClientRect();
    const screen = app.editor.worldToScreen(0, 0);
    const options = {
      clientX: rect.left + screen.x,
      clientY: rect.top + screen.y,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      bubbles: true,
    };
    canvas.dispatchEvent(new PointerEvent('pointerdown', options));
    canvas.dispatchEvent(new PointerEvent('pointerup', options));
    return {
      count: app.level.enemies.length,
      tool: app.editor.tool,
      selected: app.editor.selectedEnemyId,
      panel: getComputedStyle(document.getElementById('enemy-inspector')).display,
      created: app.level.enemies[app.level.enemies.length - 1]?.name || null,
    };
  })()`);
  check('enemy tool places a spawn in the plan', enemyPlacement.count === 2
    && enemyPlacement.tool === 'enemy' && enemyPlacement.selected !== null, enemyPlacement);
  check('enemy inspector opens for the new spawn', enemyPlacement.panel === 'flex'
    && typeof enemyPlacement.created === 'string', enemyPlacement);

  const enemyInspector = await getValue(`(() => {
    const app = window.__HUAREV__;
    const input = document.getElementById('enemy-health-input');
    input.value = '55';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const enemy = app.level.getEnemyById(app.editor.selectedEnemyId);
    document.getElementById('btn-delete-enemy').click();
    return {
      health: enemy?.health,
      countAfterDelete: app.level.enemies.length,
    };
  })()`);
  check('enemy inspector edits stats', enemyInspector.health === 55, enemyInspector);
  check('enemy delete removes the spawn', enemyInspector.countAfterDelete === 1, enemyInspector);

  await getValue(`window.__HUAREV__.setMode('editor3d', { requestPointerLock: false })`);
  await getValue(`(() => {
    const app = window.__HUAREV__;
    app.camera.setPose([-3, 1.6, -1], 0, 0);
    // The frame loop refreshes the crosshair target on a timer; a headless tab
    // may throttle rAF, so refresh synchronously before reading.
    app.refreshTarget();
  })()`);
  const enemyAim = await getValue(`(() => {
    const app = window.__HUAREV__;
    const target = app.target;
    return {
      target: target ? {
        kind: target.kind,
        id: target.enemy?.id || null,
        surface: target.surface || null,
        label: target.label || null,
        distance: target.distance,
      } : null,
      mode: app.mode,
      camera: Array.from(app.camera.position),
      yaw: app.camera.yaw,
      enemies: app.level.enemies.map((enemy) => ({ id: enemy.id, x: enemy.x, y: enemy.y, z: enemy.z })),
    };
  })()`);
  check('crosshair targets an enemy in the 3D editor', enemyAim.target?.kind === 'enemy'
    && enemyAim.target.id === 'enemy-test', enemyAim);
  await screenshot('enemy-editor');

  const enemyChase = await getValue(`(() => {
    const app = window.__HUAREV__;
    app.setMode('game', { requestPointerLock: false });
    app.player.resetHealth();
    app.enemyManager.reset();
    const entry = app.enemyManager.entries[0];
    entry.x = -1;
    entry.z = -3;
    entry.y = 0;
    app.player.teleportEye([1, 1.62, -3], -Math.PI / 2, 0);
    const before = Math.hypot(entry.x - app.player.feet[0], entry.z - app.player.feet[2]);
    for (let i = 0; i < 90; i++) app.enemyManager.update(1 / 60);
    const after = Math.hypot(entry.x - app.player.feet[0], entry.z - app.player.feet[2]);
    return { before, after, health: app.player.health, moved: entry.x !== -1 };
  })()`);
  check('enemy chases the player', enemyChase.after < enemyChase.before - 0.05 && enemyChase.moved, enemyChase);
  check('enemy damages the player in reach', enemyChase.health < 100, enemyChase);

  const enemyAttack = await getValue(`(() => {
    const app = window.__HUAREV__;
    app.player.resetHealth();
    app.enemyManager.reset();
    const entry = app.enemyManager.entries[0];
    entry.x = 1.2;
    entry.z = 0;
    entry.y = 0;
    entry.health = 100;
    entry.dead = false;
    entry.cooldown = 0;
    app.player.teleportEye([0, 1.62, 0], Math.PI / 2, 0);
    app.enemyManager.update(1 / 60);
    return { health: app.player.health, cooldown: entry.cooldown };
  })()`);
  check('enemy attack lowers player health', enemyAttack.health < 100 && enemyAttack.cooldown > 1, enemyAttack);

  const playerMelee = await getValue(`(() => {
    const app = window.__HUAREV__;
    app.player.resetHealth();
    app.enemyManager.reset();
    const entry = app.enemyManager.entries[0];
    entry.x = 1.2;
    entry.z = 0;
    entry.y = 0;
    entry.health = 100;
    entry.dead = false;
    entry.cooldown = 999;
    app.player.teleportEye([0, 1.62, 0], Math.PI / 2, 0);
    const health = [];
    for (let i = 0; i < 3; i++) {
      app.enemyManager.playerAttackCooldown = 0;
      app.playerAttack();
      health.push(entry.health);
    }
    return { health, kills: app.enemyManager.kills, dead: entry.dead };
  })()`);
  check('player melee damages and kills an enemy', playerMelee.health[0] === 62
    && playerMelee.health[1] === 24 && playerMelee.dead === true, playerMelee);
  check('enemy kill counter increments', playerMelee.kills === 1, playerMelee);

  const enemyHud = await getValue(`(() => {
    const app = window.__HUAREV__;
    app.refreshVitals();
    return {
      health: document.getElementById('health-value').textContent,
      status: document.getElementById('enemy-status').textContent,
      overlay: document.getElementById('death-overlay').classList.contains('is-active'),
    };
  })()`);
  check('HUD shows health and enemy status', enemyHud.health === '100'
    && enemyHud.status.includes('УБИТО: 1') && enemyHud.overlay === false, enemyHud);

  const playerDeath = await getValue(`(() => {
    const app = window.__HUAREV__;
    app.player.resetHealth();
    app.player.takeDamage(1000);
    app.refreshVitals();
    return {
      dead: app.player.dead,
      health: app.player.health,
      overlay: document.getElementById('death-overlay').classList.contains('is-active'),
      flash: document.getElementById('damage-flash').classList.contains('is-active'),
      mode: app.mode,
    };
  })()`);
  check('player death stops at zero health', playerDeath.dead === true
    && playerDeath.health === 0, playerDeath);
  check('death overlay appears', playerDeath.overlay === true
    && playerDeath.mode === 'game', playerDeath);
  const respawned = await getValue(`(() => {
    const app = window.__HUAREV__;
    app.respawnPlayer();
    return {
      dead: app.player.dead,
      health: app.player.health,
      kills: app.enemyManager.kills,
    };
  })()`);
  check('respawn restores health and enemies', respawned.dead === false
    && respawned.health === 100 && respawned.kills === 0, respawned);

  // Resize / scrollbar check.
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1000, height: 650, deviceScaleFactor: 1, mobile: false,
  });
  await delay(450);
  const resized = await getValue(`(() => ({
    inner: [innerWidth, innerHeight],
    css: [document.getElementById('game').clientWidth, document.getElementById('game').clientHeight],
    buffer: [document.getElementById('game').width, document.getElementById('game').height],
    scroll: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
  }))()`);
  check('resize keeps canvas full-window without scrollbars', resized.css[0] === resized.inner[0] && resized.css[1] === resized.inner[1] && resized.scroll[0] <= resized.inner[0] && resized.scroll[1] <= resized.inner[1], resized);
  await client.send('Emulation.clearDeviceMetricsOverride');

  check('no console errors', consoleErrors.length === 0, consoleErrors);
  check('no uncaught exceptions', exceptions.length === 0, exceptions);

  const result = {
    ok: checks.every((item) => item.ok),
    checks,
    initial,
    collision,
    jumpMid,
    jumpEnd,
    editorMode,
    textureOpen,
    textureChanged,
    floorTarget,
    ceilingTarget,
    topdown,
    polygonRoom,
    back3d,
    tangentStats,
    backStats,
    gameMode,
    portalWalk,
    planFromGame,
    gameAgain,
    enemyInfo,
    enemyPlacement,
    enemyInspector,
    enemyAim,
    enemyChase,
    enemyAttack,
    playerMelee,
    enemyHud,
    playerDeath,
    respawned,
    resized,
    consoleErrors,
    exceptions,
  };
  console.log(JSON.stringify(result, null, 2));
  client.close();
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
