#!/usr/bin/env node
/**
 * Multi-selection regression test for the top-down editor.
 * Requires Chrome with --remote-debugging-port=9226.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MINIMAL_LEVEL } from './test-level.mjs';

const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
const screenshotDir = process.argv[2] ? resolve(process.argv[2]) : null;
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
  close() {
    this.ws.close();
  }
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
  const errors = [];
  client.on('Runtime.exceptionThrown', (params) => {
    errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
  });
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Network.enable');
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });
  await client.send('Page.navigate', { url: 'http://127.0.0.1/HuaRev/' });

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
  const mouse = async (type, x, y, buttons, modifiers = 0) => {
    await client.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: type === 'mouseMoved' ? 'none' : 'left',
      buttons,
      clickCount: type === 'mousePressed' || type === 'mouseReleased' ? 1 : 0,
      modifiers,
    });
  };
  const drag = async (x1, y1, x2, y2, modifiers = 0) => {
    await mouse('mouseMoved', x1, y1, 0, modifiers);
    await mouse('mousePressed', x1, y1, 1, modifiers);
    await mouse('mouseMoved', x2, y2, 1, modifiers);
    await mouse('mouseReleased', x2, y2, 0, modifiers);
    await delay(220);
  };

  for (let i = 0; i < 120; i++) {
    await delay(200);
    if (await getValue('Boolean(window.__HUAREV__?.ready)')) break;
  }
  check('ready', await getValue('window.__HUAREV__.ready'));
  await getValue(`window.__HUAREV__.loadLevelData(${JSON.stringify(MINIMAL_LEVEL)})`);
  await delay(250);

  await key('NumpadEnter', 'Enter', 13);
  await delay(350);
  await getValue(`(() => {
    const app = window.__HUAREV__;
    const level = app.level;
    level.createSector({
      name: 'EAST',
      polygon: [[8, -8], [24, -8], [24, 8], [8, 8]],
      floorHeight: 0,
      ceilingHeight: 4,
      floorTexture: 'grass',
      ceilingTexture: 'concrete',
      wallTexture: 'brick_gray',
    });
    level.createSector({
      name: 'DETACHED',
      polygon: [[40, -4], [48, -4], [48, 4], [40, 4]],
      floorHeight: 0,
      ceilingHeight: 4,
      floorTexture: 'wood',
      ceilingTexture: 'concrete',
      wallTexture: 'concrete',
    });
    app.renderer.buildLevel(level);
    app.editor.setLevel(level);
    app.editor.zoom = 10;
    app.editor.pan.x = 0;
    app.editor.pan.z = 0;
    app.editor.clearSelection();
    app.editor.refreshInspector();
  })()`);
  await delay(250);

  // Rectangle selection over the east room and the right side of the start room.
  await drag(700, 190, 880, 380);
  const firstSelection = await getValue(`(() => {
    const app = window.__HUAREV__;
    return {
      vertices: app.editor.selectedVertices.size,
      sectors: app.editor.getAffectedSectors().map((sector) => sector.id),
      summary: document.getElementById('inspector-summary')?.textContent,
    };
  })()`);
  check('rectangle selects vertices across sectors', firstSelection.vertices === 6 && firstSelection.sectors.length === 2, firstSelection);

  // Shift-marquee adds the left vertices of the start room.
  await drag(540, 190, 600, 380, 8);
  const addSelection = await getValue(`(() => {
    const app = window.__HUAREV__;
    return {
      vertices: app.editor.selectedVertices.size,
      sectors: app.editor.getAffectedSectors().map((sector) => sector.id),
      summary: document.getElementById('inspector-summary')?.textContent,
    };
  })()`);
  check('Shift + rectangle merges selection', addSelection.vertices === 8 && addSelection.sectors.length === 2, addSelection);

  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true });
    const shot = await client.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(screenshotDir, 'selection.png'), Buffer.from(shot.data, 'base64'));
  }

  // Dragging one selected node moves every selected vertex.
  const beforeDrag = await getValue(`(() => window.__HUAREV__.level.sectors.slice(0, 2).map((sector) => sector.polygon.map((p) => [p.x, p.z])))()`);
  await mouse('mouseMoved', 871, 364, 0);
  await mouse('mousePressed', 871, 364, 1);
  await mouse('mouseMoved', 891, 364, 1);
  await mouse('mouseReleased', 891, 364, 0);
  await delay(300);
  const afterDrag = await getValue(`(() => window.__HUAREV__.level.sectors.slice(0, 2).map((sector) => sector.polygon.map((p) => [p.x, p.z])))()`);
  const flatBefore = beforeDrag.flat();
  const flatAfter = afterDrag.flat();
  const movedCount = flatAfter.filter(([x, z], index) => {
    const before = flatBefore[index];
    return before && (Math.abs(before[0] - x) > 0.1 || Math.abs(before[1] - z) > 0.1);
  }).length;
  check('group drag moves all selected vertices', movedCount >= 8, { movedCount });

  // Properties are applied to every selected sector.
  const propertyResult = await getValue(`(() => {
    const app = window.__HUAREV__;
    const input = document.getElementById('floor-height-input');
    input.value = '2';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return app.editor.getAffectedSectors().map((sector) => ({ id: sector.id, floor: sector.floorHeight }));
  })()`);
  check('sector properties apply to all selected sectors', propertyResult.length === 2 && propertyResult.every((item) => Math.abs(item.floor - 2) < 1e-6), propertyResult);

  // Delete with a selected room point removes the point, not the room.
  await getValue(`(() => {
    const app = window.__HUAREV__;
    app.editor.clearSelection();
    const sector = app.level.sectors[0];
    app.editor.selectPoints([{ sectorId: sector.id, vertexIndex: 0 }], []);
  })()`);
  const beforePointDelete = await getValue(`(() => window.__HUAREV__.level.sectors.slice(0, 2).map((sector) => ({ id: sector.id, count: sector.polygon.length })))()`);
  await getValue('document.activeElement?.blur()');
  await key('Delete', 'Delete', 46);
  await delay(350);
  const afterPointDelete = await getValue(`(() => {
    const app = window.__HUAREV__;
    return {
      sectors: app.level.sectors.map((sector) => sector.id),
      selected: app.editor.selectedVertices.size,
      lengths: app.level.sectors.slice(0, 2).map((sector) => sector.polygon.length),
      status: document.getElementById('editor-status')?.textContent,
    };
  })()`);
  check('Delete removes a selected room point without deleting the room',
    afterPointDelete.sectors.length === 3
    && afterPointDelete.selected === 0
    && afterPointDelete.lengths[0] === beforePointDelete[0].count - 1,
    { beforePointDelete, afterPointDelete });

  // With no selected points, Delete still removes the selected room.
  await getValue(`(() => {
    const app = window.__HUAREV__;
    app.editor.clearSelection();
    app.editor.selectedSectors.add(app.level.sectors[0].id);
  })()`);
  await key('Delete', 'Delete', 46);
  await delay(350);
  const afterDelete = await getValue(`(() => ({
    sectors: window.__HUAREV__.level.sectors.map((sector) => sector.id),
    selected: window.__HUAREV__.editor.selectedVertices.size,
  }))()`);
  check('Delete with no selected points removes the selected room', afterDelete.sectors.length === 2, afterDelete);

  check('no uncaught exceptions', errors.length === 0, errors);
  const result = { ok: checks.every((item) => item.ok), checks, firstSelection, addSelection, movedCount, propertyResult, beforePointDelete, afterPointDelete, afterDelete, errors };
  console.log(JSON.stringify(result, null, 2));
  client.close();
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
