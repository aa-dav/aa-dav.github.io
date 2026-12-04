#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
const outputDir = process.argv[2] ? resolve(process.argv[2]) : null;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 1;
    this.pending = new Map();
    this.events = new Map();
  }
  async open() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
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
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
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
  await client.send('Page.navigate', { url: `http://127.0.0.1/HuaRev/?featureTest=${Date.now()}` });

  const getValue = async (expression) => {
    const result = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const key = async (code, keyValue, vk) => {
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyValue, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await delay(60);
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyValue, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };

  for (let i = 0; i < 100; i++) {
    await delay(200);
    if (await getValue('Boolean(window.__HUAREV__?.ready)')) break;
  }
  check('ready', await getValue('window.__HUAREV__.ready'));
  await getValue("window.__HUAREV__.loadLevelFile('DeepSeek designer 01.json')");

  // 1) Portal culling: drawing from the start room must not draw every room.
  await getValue(`(() => {
    const app = window.__HUAREV__;
    app.setMode('editor3d');
    app.camera.setPose([4.6, 1.62, 5.2], 0.62, -0.03);
  })()`);
  await delay(350);
  // Warm-up render makes sure the GPU query results for this camera pose are
  // available before the instrumented measurement render.
  await getValue(`(() => {
    const app = window.__HUAREV__;
    const root = app.level.findSectorIndexAt(app.camera.position[0], app.camera.position[2]);
    app.renderer.render(app.camera, app.level, root, 0);
  })()`);
  await delay(250);
  const culling = await getValue(`(() => {
    const app = window.__HUAREV__;
    const renderer = app.renderer;
    const log = [];
    const original = renderer.drawSectorMesh.bind(renderer);
    renderer.drawSectorMesh = (index) => {
      log.push(index);
      return original(index);
    };
    const root = app.level.findSectorIndexAt(app.camera.position[0], app.camera.position[2]);
    renderer.render(app.camera, app.level, root, 0);
    renderer.drawSectorMesh = original;
    return {
      stats: app.stats,
      log,
      unique: [...new Set(log)],
      totalSectors: app.level.sectors.length,
      totalPortals: app.level.portals.length,
    };
  })()`);
  check('portal culling reduces sector draws', culling.stats.sectors < culling.totalSectors && culling.stats.culledPortals > 0, culling);
  check('no duplicate sector draws at spawn', culling.unique.length === culling.stats.sectors, culling);

  const queryMotion = await getValue(`(() => {
    const app = window.__HUAREV__;
    const render = () => {
      const root = app.level.findSectorIndexAt(app.camera.position[0], app.camera.position[2]);
      app.renderer.render(app.camera, app.level, root, 0);
      return {
        portalQueries: app.stats.portalQueries,
        draws: app.stats.drawCalls,
        sceneDraws: app.stats.sceneDraws,
      };
    };
    const originalYaw = app.camera.yaw;
    app.camera.yaw += 0.001;
    const smallMove = render();
    app.camera.yaw += 0.02;
    const largeMove = render();
    app.camera.yaw = originalYaw;
    return { smallMove, largeMove };
  })()`);
  check('small camera jitter does not issue query probes', queryMotion.smallMove.portalQueries === 0, queryMotion.smallMove);
  check('significant camera movement refreshes GPU queries', queryMotion.largeMove.portalQueries > 0, queryMotion.largeMove);
  check('query probes do not increase scene draw count', queryMotion.largeMove.sceneDraws === culling.stats.sceneDraws, { culling: culling.stats, queryMotion });

  // Exact camera-on-portal-plane used to create a degenerate near-plane clip
  // and a huge black area. The renderer now applies a tiny render-only bias.
  const planeTest = await getValue(`(() => {
    const app = window.__HUAREV__;
    const L = app.level;
    const cam = app.camera;
    const p = L.portals.find((item) => item.id === 'portal-4-1-7-7');
    if (!p) return { missing: true, darkFraction: 1 };
    const ex = p.x2 - p.x1;
    const ez = p.z2 - p.z1;
    const len = Math.hypot(ex, ez);
    const nx = -ez / len;
    const nz = ex / len;
    const mx = (p.x1 + p.x2) / 2;
    const mz = (p.z1 + p.z2) / 2;
    const saved = {
      x: cam.position[0], y: cam.position[1], z: cam.position[2],
      yaw: cam.yaw, pitch: cam.pitch,
    };
    cam.position[0] = mx;
    cam.position[1] = 1.62;
    cam.position[2] = mz;
    cam.yaw = Math.atan2(nx, -nz);
    cam.pitch = 0;
    const root = L.findSectorIndexAt(cam.position[0], cam.position[2]);
    app.renderer.render(cam, L, root, 0);
    const gl = app.renderer.gl;
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 12 && pixels[i + 1] < 16 && pixels[i + 2] < 18) dark += 1;
    }
    const darkFraction = dark / (w * h);
    cam.position[0] = saved.x;
    cam.position[1] = saved.y;
    cam.position[2] = saved.z;
    cam.yaw = saved.yaw;
    cam.pitch = saved.pitch;
    cam.updateMatrices(gl.drawingBufferWidth / gl.drawingBufferHeight);
    return {
      darkFraction: Number(darkFraction.toFixed(4)),
      conservative: app.renderer.conservativePortalDraw,
      stats: { ...app.renderer.stats },
      restored: Math.abs(cam.position[0] - saved.x) < 1e-6
        && Math.abs(cam.position[2] - saved.z) < 1e-6,
    };
  })()`);
  check('camera exactly on a portal plane renders no black void', planeTest.darkFraction < 0.1, planeTest);
  check('near-portal query refresh draws conservatively', planeTest.conservative === true, planeTest);

  // A portal seen at a grazing angle used to be culled for one frame when the
  // previous GPU result was already stale. A conservative direct-portal pass
  // must make the frame pixel-identical to a forced all-portals render.
  const grazingTest = await getValue(`(() => {
    const app = window.__HUAREV__;
    const L = app.level;
    const cam = app.camera;
    const R = app.renderer;
    const gl = R.gl;
    const p = L.portals.find((item) => item.id === 'portal-4-1-7-7');
    if (!p) return { missing: true, diff: 1 };
    const ex = p.x2 - p.x1;
    const ez = p.z2 - p.z1;
    const len = Math.hypot(ex, ez);
    const nx = -ez / len;
    const nz = ex / len;
    const mx = (p.x1 + p.x2) / 2;
    const mz = (p.z1 + p.z2) / 2;
    const saved = {
      x: cam.position[0], y: cam.position[1], z: cam.position[2],
      yaw: cam.yaw, pitch: cam.pitch,
    };
    cam.position[0] = mx - nx * 1.2;
    cam.position[1] = 1.62;
    cam.position[2] = mz - nz * 1.2;
    cam.yaw = Math.atan2(nx, -nz) + 4.02;
    cam.pitch = 0;
    R.lastQueryPose = null;
    const root = L.findSectorIndexAt(cam.position[0], cam.position[2]);
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const a = new Uint8Array(w * h * 4);
    const b = new Uint8Array(w * h * 4);
    R.render(cam, L, root, 0);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, a);
    const normalStats = { ...R.stats };
    const original = R.renderPortals;
    R.renderPortals = function (...args) {
      this.conservativePortalDraw = true;
      return original.apply(this, args);
    };
    R.render(cam, L, root, 0);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
    R.renderPortals = original;
    let diff = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (Math.abs(a[i] - b[i]) > 16
        || Math.abs(a[i + 1] - b[i + 1]) > 16
        || Math.abs(a[i + 2] - b[i + 2]) > 16) diff += 1;
    }
    cam.position[0] = saved.x;
    cam.position[1] = saved.y;
    cam.position[2] = saved.z;
    cam.yaw = saved.yaw;
    cam.pitch = saved.pitch;
    cam.updateMatrices(gl.drawingBufferWidth / gl.drawingBufferHeight);
    return { diff, normalStats, conservative: R.conservativePortalDraw };
  })()`);
  check('grazing portal is not falsely culled', grazingTest.diff < 20, grazingTest);

  // Standing exactly in the opening and looking along the portal plane used to
  // black out one half: a portal branch from the first root was drawn before
  // the second root. All roots must be rasterized before any recursion.
  const edgeOnTest = await getValue(`(() => {
    const app = window.__HUAREV__;
    const L = app.level;
    const cam = app.camera;
    const R = app.renderer;
    const gl = R.gl;
    const p = L.portals.find((item) => item.id === 'portal-4-1-7-7');
    if (!p) return { missing: true, darkFraction: 1 };
    const ex = p.x2 - p.x1;
    const ez = p.z2 - p.z1;
    const len = Math.hypot(ex, ez);
    const nx = -ez / len;
    const nz = ex / len;
    const mx = (p.x1 + p.x2) / 2;
    const mz = (p.z1 + p.z2) / 2;
    const saved = {
      x: cam.position[0], y: cam.position[1], z: cam.position[2],
      yaw: cam.yaw, pitch: cam.pitch,
    };
    cam.position[0] = mx;
    cam.position[1] = 1.62;
    cam.position[2] = mz;
    cam.yaw = Math.atan2(nx, -nz) + Math.PI / 2;
    cam.pitch = 0;
    R.lastQueryPose = null;
    const root = L.findSectorIndexAt(cam.position[0], cam.position[2]);
    R.render(cam, L, root, 0);
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 12 && pixels[i + 1] < 16 && pixels[i + 2] < 18) dark += 1;
    }
    cam.position[0] = saved.x;
    cam.position[1] = saved.y;
    cam.position[2] = saved.z;
    cam.yaw = saved.yaw;
    cam.pitch = saved.pitch;
    cam.updateMatrices(gl.drawingBufferWidth / gl.drawingBufferHeight);
    return {
      darkFraction: Number((dark / (w * h)).toFixed(4)),
      roots: R.stats.roots,
      sectors: R.stats.sectors,
    };
  })()`);
  check('exact portal edge-on renders both sides', edgeOnTest.darkFraction < 0.05, edgeOnTest);
  if (outputDir) {
    await delay(500);
    mkdirSync(outputDir, { recursive: true });
    const shot = await client.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(outputDir, 'portal-culling.png'), Buffer.from(shot.data, 'base64'));
  }

  // 2) Different upper/lower textures around a portal.
  await getValue(`(() => {
    const app = window.__HUAREV__;
    const level = app.level;
    const start = level.getSectorById('sector-start');
    const hub = level.getSectorById('sector-2');
    hub.floorHeight = 1;
    hub.ceilingHeight = 3;
    const portal = level.portalsBySector[0][0];
    const edge = portal.edgeA;
    start.wallLowerMaterials[edge].texture = 'grass';
    start.wallUpperMaterials[edge].texture = 'concrete';
    level.rebuildTopology();
    app.renderer.buildLevel(level);
    app.camera.setPose([2.5, 1.62, 0], 0, -0.35);
  })()`);
  await delay(250);
  await key('KeyT', 't', 84);
  await delay(250);
  const lowerHit = await getValue(`(() => {
    const app = window.__HUAREV__;
    return app.textureEditor.isOpen() ? {
      surface: app.textureEditor.hit.surface,
      part: app.textureEditor.hit.wallPart,
      texture: app.textureEditor.hit.material.texture,
      label: app.textureEditor.hit.label,
    } : null;
  })()`);
  check('lower door texture is separately targetable', lowerHit?.part === 'lower' && lowerHit.texture === 'grass', lowerHit);
  await key('Escape', 'Escape', 27);
  await delay(200);

  await getValue('window.__HUAREV__.camera.setPose([2.5, 1.62, 0], 0, 0.5)');
  await delay(180);
  await key('KeyT', 't', 84);
  await delay(250);
  const upperHit = await getValue(`(() => {
    const app = window.__HUAREV__;
    return app.textureEditor.isOpen() ? {
      surface: app.textureEditor.hit.surface,
      part: app.textureEditor.hit.wallPart,
      texture: app.textureEditor.hit.material.texture,
      label: app.textureEditor.hit.label,
    } : null;
  })()`);
  check('upper door texture is separately targetable', upperHit?.part === 'upper' && upperHit.texture === 'concrete', upperHit);
  await key('Escape', 'Escape', 27);
  await delay(200);
  if (outputDir) {
    mkdirSync(outputDir, { recursive: true });
    await getValue('window.__HUAREV__.camera.setPose([2.5, 1.62, 0], 0, 0.05)');
    await delay(250);
    const shot = await client.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(outputDir, 'upper-lower.png'), Buffer.from(shot.data, 'base64'));
  }

  // 3) Insert a vertex into the portal line under the mouse.
  await key('NumpadEnter', 'Enter', 13);
  await delay(350);
  await getValue(`(() => {
    const app = window.__HUAREV__;
    app.editor.zoom = 10;
    app.editor.pan.x = 2.5;
    app.editor.pan.z = -4;
    app.editor.setTool('select');
  })()`);
  await delay(180);
  const inspectorTextures = await getValue(`(async () => {
    const app = window.__HUAREV__;
    const choose = async (buttonId, label) => {
      document.getElementById(buttonId).click();
      await new Promise((resolve) => setTimeout(resolve, 40));
      const tile = [...document.querySelectorAll('#texture-picker-grid .texture-picker-tile')]
        .find((item) => item.textContent.includes(label));
      if (!tile) throw new Error('Нет текстуры ' + label);
      tile.click();
      await new Promise((resolve) => setTimeout(resolve, 80));
    };
    await choose('wall-upper-texture-input', 'Деревянные доски');
    await choose('wall-lower-texture-input', 'Ржавое железо');
    const sector = app.level.getSectorById('sector-start');
    return {
      upper: sector.wallUpperMaterials.every((material) => material.texture === 'wood'),
      lower: sector.wallLowerMaterials.every((material) => material.texture === 'rust_metal'),
    };
  })()`);
  check('top-down inspector applies upper/lower door textures', inspectorTextures.upper && inspectorTextures.lower, inspectorTextures);

  const pickerUi = await getValue(`(async () => {
    const app = window.__HUAREV__;
    document.getElementById('floor-texture-input').click();
    await new Promise((resolve) => setTimeout(resolve, 40));
    const normalTiles = document.querySelectorAll('#texture-picker-grid .texture-picker-tile').length;
    const expectedNormalTiles = app.texturePack.manifest.textures.length + 1;
    document.getElementById('texture-tab-panorama').click();
    await new Promise((resolve) => setTimeout(resolve, 40));
    const panoramaTiles = [...document.querySelectorAll('#texture-picker-grid .texture-picker-tile')];
    const previews = panoramaTiles.filter((tile) => tile.querySelector('img')).length;
    const expectedPanoramaTiles = app.panoramaPack.manifest.panoramas.length;
    const disabled = panoramaTiles.every((tile) => tile.disabled);
    document.getElementById('btn-texture-picker-close').click();
    return { normalTiles, expectedNormalTiles, panoramaTiles: panoramaTiles.length, expectedPanoramaTiles, previews, disabled };
  })()`);
  check('texture picker shows normal and panorama tabs', pickerUi.normalTiles === pickerUi.expectedNormalTiles && pickerUi.panoramaTiles === pickerUi.expectedPanoramaTiles && pickerUi.previews === pickerUi.expectedPanoramaTiles, pickerUi);

  const panoramaRendering = await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.sectors[0];
    const savedCeilingTexture = sector.ceilingMaterial.texture;
    sector.panorama = null;
    sector.ceilingMaterial.texture = null;
    app.renderer.buildLevel(app.level);
    const normalWithout = app.renderer.sectorMeshes[0].triangleCount;
    const panoramaWithout = app.renderer.sectorMeshes[0].panoramaTriangles;
    sector.panorama = 'stars_moon';
    app.renderer.buildLevel(app.level);
    const normalWith = app.renderer.sectorMeshes[0].triangleCount;
    const panoramaWith = app.renderer.sectorMeshes[0].panoramaTriangles;
    app.setMode('editor3d');
    app.camera.setPose([0, 1.62, 0], 0.6, 0.35);
    app.renderer.render(app.camera, app.level, 0, 0);
    const stats = { ...app.renderer.stats };
    sector.panorama = null;
    sector.ceilingMaterial.texture = savedCeilingTexture;
    app.renderer.buildLevel(app.level);
    app.setMode('topdown');
    return {
      normalWithout,
      panoramaWithout,
      normalWith,
      panoramaWith,
      panoramas: stats.panoramas,
      cubeTextures: app.renderer.panoramaTextures.size,
      expectedCubeTextures: app.panoramaPack.manifest.panoramas.length,
    };
  })()`);
  check('panorama surfaces use a separate cubemap pass',
    panoramaRendering.panoramas > 0
    && panoramaRendering.cubeTextures === panoramaRendering.expectedCubeTextures
    && panoramaRendering.panoramaWithout === 0
    && panoramaRendering.panoramaWith > 0
    && panoramaRendering.normalWith < panoramaRendering.normalWithout,
    panoramaRendering);

  const waterUi = await getValue(`(async () => {
    const app = window.__HUAREV__;
    app.editor.applyTexture('floor', 'water');
    await new Promise((resolve) => setTimeout(resolve, 120));
    const sector = app.level.sectors[0];
    const defaultAnimated = app.texturePack.get('water').animated;
    app.setMode('editor3d');
    app.camera.setPose([0, 1.62, 0], 0, -1.2);
    app.openTextureEditor();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const checkbox = document.getElementById('texture-animated');
    const checkedByDefault = checkbox.checked;
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterToggle = sector.floorMaterial.animated;
    app.textureEditor.close({ requestLock: false });
    app.editor.applyTexture('floor', 'asphalt');
    app.setMode('topdown');
    return { defaultAnimated, checkedByDefault, afterToggle };
  })()`);
  check('water texture enables the per-material animation flag',
    waterUi.defaultAnimated === true && waterUi.checkedByDefault === true && waterUi.afterToggle === false,
    waterUi);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 631, y: 284, button: 'none', buttons: 0 });
  await delay(120);
  const beforeInsert = await getValue(`(() => {
    const level = window.__HUAREV__.level;
    return {
      start: level.getSectorById('sector-start').polygon.length,
      hub: level.getSectorById('sector-2').polygon.length,
      portals: level.portals.length,
      hover: window.__HUAREV__.editor.hover?.kind || null,
    };
  })()`);
  await key('Insert', 'Insert', 45);
  await delay(350);
  const afterInsert = await getValue(`(() => {
    const level = window.__HUAREV__.level;
    const start = level.getSectorById('sector-start');
    const hub = level.getSectorById('sector-2');
    return {
      start: start.polygon.length,
      hub: hub.polygon.length,
      portals: level.portals.length,
      aligned: start.wallMaterials.length === start.polygon.length
        && start.wallUpperMaterials.length === start.polygon.length
        && start.wallLowerMaterials.length === start.polygon.length,
    };
  })()`);
  check('INS inserts a point into the hovered line', beforeInsert.hover === 'edge' && afterInsert.start === beforeInsert.start + 1 && afterInsert.hub === beforeInsert.hub + 1, { beforeInsert, afterInsert });
  check('material arrays stay aligned after line split', afterInsert.aligned, afterInsert);

  // Drag the inserted point onto the next vertex: the zero-length edge and
  // the duplicate point must disappear automatically.
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 631, y: 284, button: 'none', buttons: 0 });
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 631, y: 284, button: 'left', buttons: 1, clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 684, y: 284, button: 'left', buttons: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 684, y: 284, button: 'left', buttons: 0, clickCount: 1 });
  await delay(350);
  const afterCollapseDrag = await getValue(`(() => {
    const level = window.__HUAREV__.level;
    const start = level.getSectorById('sector-start');
    const hub = level.getSectorById('sector-2');
    return {
      start: start?.polygon.length || 0,
      hub: hub?.polygon.length || 0,
      startAligned: !!start && start.wallMaterials.length === start.polygon.length,
    };
  })()`);
  check('dragging a point onto its neighbour collapses the edge', afterCollapseDrag.start === beforeInsert.start && afterCollapseDrag.hub === beforeInsert.hub, afterCollapseDrag);

  // 4) Coincident points collapse; line-like sectors are removed.
  const cleanup = await getValue(`(() => {
    const app = window.__HUAREV__;
    const level = app.level;
    const square = level.createSector({
      name: 'DUP TEST',
      polygon: [[40, -10], [50, -10], [50, 0], [40, 0]],
      floorHeight: 0,
      ceilingHeight: 4,
      floorTexture: 'wood',
      ceilingTexture: 'concrete',
      wallTexture: 'concrete',
    });
    square.polygon.splice(1, 0, { x: square.polygon[0].x, z: square.polygon[0].z });
    square.wallMaterials.splice(0, 0, { ...square.wallMaterials[0] });
    square.wallUpperMaterials.splice(0, 0, { ...square.wallUpperMaterials[0] });
    square.wallLowerMaterials.splice(0, 0, { ...square.wallLowerMaterials[0] });

    const lineSector = level.createSector({
      name: 'LINE TEST',
      polygon: [[40, 10], [50, 10], [60, 10], [45, 10]],
      floorHeight: 0,
      ceilingHeight: 4,
      floorTexture: 'asphalt',
      ceilingTexture: 'concrete',
      wallTexture: 'brick_red',
    });
    const before = level.sectors.length;
    const result = level.cleanupDegenerateSectors();
    return {
      before,
      after: level.sectors.length,
      squarePoints: square.polygon.length,
      squareAligned: square.wallMaterials.length === square.polygon.length
        && square.wallUpperMaterials.length === square.polygon.length
        && square.wallLowerMaterials.length === square.polygon.length,
      lineRemoved: !level.sectors.includes(lineSector),
      removed: result.removedSectorIds,
    };
  })()`);
  check('coincident adjacent points collapse', cleanup.squarePoints === 4 && cleanup.squareAligned, cleanup);
  check('line-like sector is removed entirely', cleanup.lineRemoved, cleanup);

  // 5) A point inserted into an angled edge is off-grid, but dragging it must
  // snap the grabbed point to absolute grid coordinates again.
  const snapSetup = await getValue(`(() => {
    const app = window.__HUAREV__;
    const level = app.level;
    const test = level.createSector({
      name: 'SNAP TEST',
      polygon: [[100, 100], [112, 107], [108, 120], [96, 112]],
      floorHeight: 0,
      ceilingHeight: 4,
      floorTexture: 'grass',
      ceilingTexture: 'concrete',
      wallTexture: 'concrete',
    });
    app.renderer.buildLevel(level);
    app.editor.setLevel(level);
    app.editor.zoom = 8;
    app.editor.pan.x = 106;
    app.editor.pan.z = 110;
    app.editor.setTool('select');
    return { sectorId: test.id, screen: app.editor.worldToScreen(106, 103.5) };
  })()`);
  await delay(200);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: snapSetup.screen.x, y: snapSetup.screen.y, button: 'none', buttons: 0 });
  await delay(120);
  await key('Insert', 'Insert', 45);
  await delay(250);
  const inserted = await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.getSectorById(${JSON.stringify(snapSetup.sectorId)});
    const point = sector.polygon.find((p) => pointOffGrid(p));
    function pointOffGrid(p) {
      return Math.abs(p.x / 0.25 - Math.round(p.x / 0.25)) > 1e-6
        || Math.abs(p.z / 0.25 - Math.round(p.z / 0.25)) > 1e-6;
    }
    return point ? { x: point.x, z: point.z, screen: app.editor.worldToScreen(point.x, point.z) } : null;
  })()`);
  check('INS on an angled edge creates an off-grid point', Boolean(inserted), inserted);
  if (inserted) {
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: inserted.screen.x, y: inserted.screen.y, button: 'none', buttons: 0 });
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: inserted.screen.x, y: inserted.screen.y, button: 'left', buttons: 1, clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: inserted.screen.x + 13, y: inserted.screen.y + 11, button: 'left', buttons: 1 });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: inserted.screen.x + 13, y: inserted.screen.y + 11, button: 'left', buttons: 0, clickCount: 1 });
    await delay(300);
  }
  const snapped = await getValue(`(() => {
    const app = window.__HUAREV__;
    const sector = app.level.getSectorById(${JSON.stringify(snapSetup.sectorId)});
    const offGrid = sector.polygon.filter((p) => (
      Math.abs(p.x / 0.25 - Math.round(p.x / 0.25)) > 1e-6
      || Math.abs(p.z / 0.25 - Math.round(p.z / 0.25)) > 1e-6
    ));
    return { offGrid: offGrid.map((p) => [p.x, p.z]), points: sector.polygon.length };
  })()`);
  check('dragging re-snaps an inserted point to the grid', snapped.offGrid.length === 0, snapped);

  check('no uncaught exceptions', exceptions.length === 0, exceptions);
  const result = { ok: checks.every((item) => item.ok), checks, culling, queryMotion, planeTest, grazingTest, edgeOnTest, lowerHit, upperHit, inspectorTextures, pickerUi, panoramaRendering, waterUi, beforeInsert, afterInsert, afterCollapseDrag, cleanup, exceptions };
  console.log(JSON.stringify(result, null, 2));
  client.close();
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
