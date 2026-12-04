#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
const outputDir = process.argv[2] ? resolve(process.argv[2]) : null;
const delay = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 1;
    this.pending = new Map();
    this.events = new Map();
  }
  async open() {
    await new Promise((resolvePromise, reject) => {
      this.ws.addEventListener('open', resolvePromise, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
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
      for (const listener of this.events.get(message.method) || []) listener(message.params);
    });
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, listener) {
    const listeners = this.events.get(method) || [];
    listeners.push(listener);
    this.events.set(method, listeners);
  }
  close() { this.ws.close(); }
}

const checks = [];
function check(name, ok, details) {
  checks.push({ name, ok: Boolean(ok), details });
}

async function main() {
  const targets = await (await fetch(`${endpoint}/json/list`)).json();
  const page = targets.find((target) => target.type === 'page');
  const client = new Cdp(page.webSocketDebuggerUrl);
  await client.open();
  const exceptions = [];
  client.on('Runtime.exceptionThrown', (params) => {
    exceptions.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
  });
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Network.enable');
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });
  await client.send('Page.navigate', { url: `http://127.0.0.1/HuaRev/?solidsTest=${Date.now()}` });

  const getValue = async (expression) => {
    const result = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };

  for (let i = 0; i < 100; i++) {
    if (await getValue('Boolean(window.__HUAREV__?.ready)')) break;
    await delay(100);
  }
  check('ready', await getValue('Boolean(window.__HUAREV__?.ready)'));
  await getValue("window.__HUAREV__.loadLevelFile('DeepSeek designer 01.json')");

  const created = await getValue(`(async () => {
    const app = window.__HUAREV__;
    app.setMode('topdown');
    app.editor.setLevel(app.level);
    const sector = app.level.sectors[0];
    sector.polyhedra = [];
    app.renderer.buildLevel(app.level);
    const center = app.level.getSectorCenter(sector);
    const contour = sector.polygon.map((point) => ({
      x: center.x + (point.x - center.x) * 0.62,
      z: center.z + (point.z - center.z) * 0.62,
    }));
    let concaveRejected = false;
    try {
      app.level.createPolyhedron(sector.id, 'prism', {
        polygon: [{ x: 1, z: 1 }, { x: 4, z: 1 }, { x: 2, z: 2 }, { x: 4, z: 4 }, { x: 1, z: 4 }],
        bottomHeight: 0,
        topHeight: 1,
        attachFloor: true,
      });
    } catch {
      concaveRejected = true;
    }
    const otherCenter = app.level.getSectorCenter(app.level.sectors[1]);
    app.editor.beginSolidDraw('prism');
    const rejectedOutside = app.editor.addDraftSolidPoint(otherCenter) === false;
    const draftAfterReject = app.editor.draftSolid.length;
    for (const type of ['prism', 'pyramid_up', 'pyramid_down']) {
      app.editor.beginSolidDraw(type);
      for (const point of contour) app.editor.addDraftSolidPoint(point);
      app.editor.finishSolidPolygon();
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    return {
      count: sector.polyhedra.length,
      types: sector.polyhedra.map((solid) => solid.type),
      vertices: sector.polyhedra.map((solid) => solid.polygon.length),
      apexes: sector.polyhedra.filter((solid) => solid.type !== 'prism').map((solid) => ({ x: solid.apex.x, z: solid.apex.z })),
      mesh: app.renderer.sectorMeshes[0].triangleCount,
      panel: document.getElementById('solid-inspector').style.display,
      rejectedOutside,
      draftAfterReject,
      concaveRejected,
    };
  })()`);
  check('creates prism and both pyramid types', created.count === 3
    && created.types.join(',') === 'prism,pyramid_up,pyramid_down'
    && created.vertices.every((count) => count >= 3), created);
  check('solid inspector is shown and geometry is built', created.panel === '' && created.mesh > 0, created);
  check('points outside the selected room are rejected', created.rejectedOutside && created.draftAfterReject === 0, created);
  check('concave polyhedra are rejected', created.concaveRejected, created);

  const topologyEdit = await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    app.editor.setTool('select');
    const totalBefore = sector.polyhedra.reduce((sum, solid) => sum + solid.polygon.length, 0);
    const target = sector.polyhedra[0];
    const a = target.polygon[0];
    const b = target.polygon[1];
    const screen = app.editor.worldToScreen((a.x + b.x) * 0.5, (a.z + b.z) * 0.5);
    app.editor.updateMouse(screen.x, screen.y);
    app.editor.insertPointAtMouse();
    const totalAfterInsert = sector.polyhedra.reduce((sum, solid) => sum + solid.polygon.length, 0);
    target.polygon[1] = { x: target.polygon[0].x, z: target.polygon[0].z };
    const cleanup = app.level.cleanupDegeneratePolyhedra();
    const totalAfterMerge = sector.polyhedra.reduce((sum, solid) => sum + solid.polygon.length, 0);
    app.renderer.buildLevel(app.level);
    return { totalBefore, totalAfterInsert, totalAfterMerge, cleanup, materialsAligned: target.wallMaterials.length === target.polygon.length };
  })()`);
  check('INSERT splits a solid edge and coincident points collapse',
    topologyEdit.totalAfterInsert === topologyEdit.totalBefore + 1
    && topologyEdit.totalAfterMerge === topologyEdit.totalAfterInsert - 1
    && topologyEdit.cleanup.changed
    && topologyEdit.materialsAligned,
    topologyEdit);

  const heights = await getValue(`(async () => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    const prism = sector.polyhedra[0];
    app.editor.selectPolyhedron(sector.id, prism.id);
    sector.floorHeight = 1;
    sector.ceilingHeight = 6;
    app.renderer.buildLevel(app.level);
    app.editor.refreshInspector();
    const set = (id, value) => {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    document.getElementById('solid-attach-floor').checked = false;
    document.getElementById('solid-attach-ceiling').checked = false;
    set('solid-bottom-height', 2);
    set('solid-top-height', 5);
    const free = app.level.getPolyhedronHeights(prism, sector);
    document.getElementById('solid-attach-floor').checked = true;
    document.getElementById('solid-attach-floor').dispatchEvent(new Event('change', { bubbles: true }));
    const floorAttached = app.level.getPolyhedronHeights(prism, sector);
    document.getElementById('solid-attach-ceiling').checked = true;
    document.getElementById('solid-attach-ceiling').dispatchEvent(new Event('change', { bubbles: true }));
    const bothAttached = app.level.getPolyhedronHeights(prism, sector);
    document.getElementById('solid-attach-ceiling').checked = false;
    document.getElementById('solid-attach-ceiling').dispatchEvent(new Event('change', { bubbles: true }));
    const heightInput = document.getElementById('solid-height-input');
    const heightEditable = !heightInput.disabled;
    heightInput.value = '2';
    heightInput.dispatchEvent(new Event('change', { bubbles: true }));
    const byHeight = app.level.getPolyhedronHeights(prism, sector);
    document.getElementById('solid-attach-ceiling').checked = true;
    document.getElementById('solid-attach-ceiling').dispatchEvent(new Event('change', { bubbles: true }));
    const attachedAgain = app.level.getPolyhedronHeights(prism, sector);
    const disabledWhenBoth = heightInput.disabled
      && document.getElementById('solid-bottom-height').disabled
      && document.getElementById('solid-top-height').disabled;
    return { free, floorAttached, bothAttached, heightEditable, byHeight, attachedAgain, disabledWhenBoth };
  })()`);
  check('solid heights respect floor/ceiling attachment', heights.free.bottom === 2
    && heights.free.top === 5
    && heights.floorAttached.bottom === 1
    && heights.bothAttached.top === 6, heights);
  check('solid height field works with one attachment and locks with two',
    heights.heightEditable
    && Math.abs(heights.byHeight.top - 3) < 1e-6
    && heights.disabledWhenBoth, heights);

  const edited = await getValue(`(async () => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    const pyramid = sector.polyhedra.find((solid) => solid.type === 'pyramid_up');
    app.editor.selectPolyhedron(sector.id, pyramid.id);
    const set = (id, value) => {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('solid-apex-x', 1.25);
    set('solid-apex-z', 2.75);
    set('solid-name-input', 'Тестовая пирамида');
    document.getElementById('solid-texture-input').click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const tile = [...document.querySelectorAll('#texture-picker-grid .texture-picker-tile')]
      .find((item) => item.textContent.includes('Деревянные доски'));
    tile?.click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return {
      apex: { ...pyramid.apex },
      name: pyramid.name,
      allWood: pyramid.wallMaterials.every((material) => material.texture === 'wood')
        && pyramid.topMaterial.texture === 'wood'
        && pyramid.bottomMaterial.texture === 'wood',
    };
  })()`);
  check('apex and common solid texturing are editable', edited.apex.x === 1.25
    && edited.apex.z === 2.75
    && edited.name === 'Тестовая пирамида'
    && edited.allWood, edited);

  const faceTexture = await getValue(`(async () => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    const pyramid = sector.polyhedra.find((solid) => solid.type === 'pyramid_up');
    const center = app.level.getSectorCenter(sector);
    app.setMode('editor3d');
    app.camera.setPose([center.x, 1.62, 7.5], 0, -0.15);
    app.openTextureEditor();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const hit = app.textureEditor.hit;
    const before = hit?.material?.texture;
    if (hit) {
      document.getElementById('texture-picker-button').click();
      await new Promise((resolve) => setTimeout(resolve, 40));
      const tile = [...document.querySelectorAll('#texture-picker-grid .texture-picker-tile')]
        .find((item) => item.textContent.includes('Ржавое железо'));
      tile?.click();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const after = hit?.material?.texture;
    app.textureEditor.close({ requestLock: false });
    return {
      hit: hit ? { surface: hit.surface, face: hit.faceType, index: hit.faceIndex, poly: hit.polyhedronId } : null,
      before,
      after,
      pyramid,
    };
  })()`);
  check('T raycasts and retextures one polyhedron face', faceTexture.hit?.surface === 'polyhedron'
    && faceTexture.before !== 'rust_metal'
    && faceTexture.after === 'rust_metal', {
    hit: faceTexture.hit,
    before: faceTexture.before,
    after: faceTexture.after,
  });

  const physics = await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    const prism = sector.polyhedra[0];
    const player = app.player;
    player.feet[0] = (prism.polygon[0].x + prism.polygon[1].x) * 0.5;
    player.feet[1] = 1;
    player.feet[2] = (prism.polygon[0].z + prism.polygon[1].z) * 0.5;
    const blockers = player.collectBlockingSegments(1);
    const edge = prism.polygon[1];
    const resolved = player.resolveWalls(edge.x - 0.05, edge.z, blockers, edge.x + 1, edge.z);
    const distance = Math.abs(resolved.x - edge.x);
    const support = player.findSupport(
      (prism.polygon[0].x + prism.polygon[2].x) * 0.5,
      (prism.polygon[0].z + prism.polygon[2].z) * 0.5,
      app.level.getPolyhedronHeights(prism, sector).top,
    );
    return { distance, top: app.level.getPolyhedronHeights(prism, sector).top, supportFloor: support?.floor ?? null };
  })()`);
  check('prism blocks the player and supports standing on top',
    physics.distance >= 0.31 && Math.abs(physics.supportFloor - physics.top) < 1e-4, physics);

  const cleanup = await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    const before = sector.polyhedra.length;
    sector.polyhedra = [];
    app.editor.clearSelection();
    app.renderer.buildLevel(app.level);
    return { before, after: sector.polyhedra.length, mesh: app.renderer.sectorMeshes[0].triangleCount };
  })()`);
  check('solids can be removed', cleanup.after === 0 && cleanup.before === 3, cleanup);

  const slopeTest = await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    const input = {
      consumeMouse: () => ({ dx: 0, dy: 0 }),
      consumePressed: () => false,
      isDown: (key) => key === 'KeyW',
    };
    const run = (top) => {
      sector.polyhedra = [];
      app.level.createPolyhedron(sector.id, 'pyramid_up', {
        polygon: [{ x: 1, z: 1 }, { x: 4, z: 1 }, { x: 4, z: 4 }, { x: 1, z: 4 }],
        apex: { x: 2.5, z: 2.5 },
        bottomHeight: sector.floorHeight,
        topHeight: sector.floorHeight + top,
        attachFloor: true,
        attachCeiling: false,
      });
      app.renderer.buildLevel(app.level);
      app.player.setLevel(app.level);
      app.player.teleportEye([2.5, sector.floorHeight + 1.62, 5.8], 0, 0);
      let maxFeet = -Infinity;
      for (let i = 0; i < 150; i++) {
        app.player.update(1 / 60, input);
        maxFeet = Math.max(maxFeet, app.player.feet[1]);
      }
      return maxFeet - sector.floorHeight;
    };
    const shallow = run(1);
    const steep = run(3);
    sector.polyhedra = [];
    app.level.createPolyhedron(sector.id, 'pyramid_up', {
      polygon: [{ x: 1, z: 1 }, { x: 4, z: 1 }, { x: 4, z: 4 }, { x: 1, z: 4 }],
      apex: { x: 2.5, z: 2.5 },
      bottomHeight: sector.floorHeight,
      topHeight: sector.floorHeight + 3,
      attachFloor: true,
      attachCeiling: false,
    });
    app.renderer.buildLevel(app.level);
    app.player.setLevel(app.level);
    app.player.feet[0] = 2.5;
    app.player.feet[1] = sector.floorHeight + 1;
    app.player.feet[2] = 3.5;
    app.player.velocity[0] = 0;
    app.player.velocity[1] = 0;
    app.player.velocity[2] = 0;
    app.player.grounded = true;
    const slideStartZ = app.player.feet[2];
    for (let i = 0; i < 100; i++) {
      app.player.update(1 / 60, {
        consumeMouse: () => ({ dx: 0, dy: 0 }),
        consumePressed: () => false,
        isDown: () => false,
      });
    }
    const slideMoved = app.player.feet[2] - slideStartZ;
    sector.polyhedra = [];
    app.renderer.buildLevel(app.level);
    return { shallow, steep, slideMoved };
  })()`);
  check('player climbs shallow pyramids, is blocked by steep ones, and slides off steep slopes',
    slopeTest.shallow > 0.8 && slopeTest.steep < 0.2 && slopeTest.slideMoved > 0.2, slopeTest);

  const heightKeys = await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    sector.polyhedra = [];
    const solid = app.level.createPolyhedron(sector.id, 'prism', {
      polygon: [{ x: 1, z: 1 }, { x: 4, z: 1 }, { x: 4, z: 4 }, { x: 1, z: 4 }],
      bottomHeight: 1,
      topHeight: 2,
      attachFloor: false,
      attachCeiling: false,
    });
    app.renderer.buildLevel(app.level);
    app.setMode('editor3d');
    app.camera.setPose([2.5, 1.5, 6], 0, 0);
    const before = app.level.getPolyhedronHeights(solid, sector);
    app.adjustTargetHeight(0.1, false);
    const freeMove = app.level.getPolyhedronHeights(solid, sector);
    solid.attachFloor = true;
    app.renderer.buildLevel(app.level);
    app.adjustTargetHeight(0.1, false);
    const floorAttached = app.level.getPolyhedronHeights(solid, sector);
    solid.attachCeiling = true;
    app.renderer.buildLevel(app.level);
    const beforeBoth = app.level.getPolyhedronHeights(solid, sector);
    app.adjustTargetHeight(0.1, false);
    const afterBoth = app.level.getPolyhedronHeights(solid, sector);
    sector.polyhedra = [];
    app.renderer.buildLevel(app.level);
    return { before, freeMove, floorAttached, beforeBoth, afterBoth };
  })()`);
  check('PgUp/PgDn move free solids, resize one-sided solids by 0.5 m, and reject two-sided ones',
    Math.abs(heightKeys.freeMove.bottom - heightKeys.before.bottom - 0.5) < 1e-6
    && Math.abs(heightKeys.floorAttached.top - heightKeys.freeMove.top - 0.5) < 1e-6
    && Math.abs(heightKeys.afterBoth.top - heightKeys.beforeBoth.top) < 1e-6,
    heightKeys);

  const result = {
    ok: checks.every((item) => item.ok) && exceptions.length === 0,
    checks,
    created,
    topologyEdit,
    heights,
    edited,
    faceTexture: { hit: faceTexture.hit, before: faceTexture.before, after: faceTexture.after },
    physics,
    cleanup,
    slopeTest,
    heightKeys,
    exceptions,
  };

  if (outputDir) {
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, 'solids-test.json'), JSON.stringify(result, null, 2));
  }
  console.log(JSON.stringify(result, null, 2));
  client.close();
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
