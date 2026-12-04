#!/usr/bin/env node
/**
 * Regression test for stacked top-down selection.
 *
 * Clicking the same spot must cycle through every polyhedron under the cursor
 * (topmost first) and through the room itself. A single polyhedron therefore
 * alternates between the polyhedron and the room.
 *
 * Requires Chrome with --remote-debugging-port=9223.
 */
import { MINIMAL_LEVEL } from './test-level.mjs';

const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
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
  await client.send('Page.navigate', { url: `http://127.0.0.1/HuaRev/?stackSelectionTest=${Date.now()}` });

  const getValue = async (expression) => {
    const result = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const click = async (x, y) => {
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await delay(120);
  };

  for (let i = 0; i < 120; i++) {
    await delay(200);
    if (await getValue('Boolean(window.__HUAREV__?.ready)')) break;
  }
  check('ready', await getValue('window.__HUAREV__.ready'));
  await getValue(`window.__HUAREV__.loadLevelData(${JSON.stringify(MINIMAL_LEVEL)})`);
  await delay(250);

  const setup = await getValue(`(() => {
    const app = window.__HUAREV__;
    app.setMode('topdown');
    const sector = app.level.getSectorById('sector-start');
    sector.polyhedra = [];
    const make = (polygon) => app.level.createPolyhedron(sector.id, 'prism', {
      polygon,
      bottomHeight: 0,
      topHeight: 1,
      attachFloor: true,
    });
    const lower = make([[-4, -4], [4, -4], [4, 4], [-4, 4]]);
    const upper = make([[-2, -2], [2, -2], [2, 2], [-2, 2]]);
    const single = make([[4.5, -2], [7, -2], [7, 2], [4.5, 2]]);
    app.renderer.buildLevel(app.level);
    app.editor.setLevel(app.level);
    app.editor.zoom = 40;
    app.editor.pan.x = 0;
    app.editor.pan.z = 0;
    const point = (x, z) => {
      const screen = app.editor.worldToScreen(x, z);
      const rect = app.editor.canvas.getBoundingClientRect();
      return { x: screen.x + rect.left, y: screen.y + rect.top };
    };
    return {
      stacked: point(0, 0),
      single: point(5.75, 0),
      ids: { lower: lower.id, upper: upper.id, single: single.id },
      order: app.editor.findSelectionStackAt(app.editor.worldToScreen(0, 0).x, app.editor.worldToScreen(0, 0).y).solids.map((hit) => hit.solid.id),
      names: app.level.getSectorById('sector-start').polyhedra.map((solid) => solid.id),
    };
  })()`);
  check('stack is ordered topmost first',
    setup.order.join(',') === `${setup.ids.upper},${setup.ids.lower}`, setup);

  const state = () => getValue(`(() => {
    const editor = window.__HUAREV__.editor;
    return {
      polyhedra: [...editor.selectedPolyhedra],
      sectors: [...editor.selectedSectors],
      vertices: editor.selectedVertices.size,
    };
  })()`);

  await click(setup.stacked.x, setup.stacked.y);
  const first = await state();
  check('first click selects the topmost solid',
    first.polyhedra.join(',') === `sector-start/${setup.ids.upper}` && first.sectors.length === 0, first);

  await click(setup.stacked.x, setup.stacked.y);
  const second = await state();
  check('second click selects the solid underneath',
    second.polyhedra.join(',') === `sector-start/${setup.ids.lower}` && second.sectors.length === 0, second);

  await click(setup.stacked.x, setup.stacked.y);
  const third = await state();
  check('third click selects only the room', third.polyhedra.length === 0 && third.sectors.join(',') === 'sector-start', third);

  await click(setup.stacked.x, setup.stacked.y);
  const fourth = await state();
  check('fourth click wraps to the topmost solid',
    fourth.polyhedra.join(',') === `sector-start/${setup.ids.upper}` && fourth.sectors.length === 0, fourth);

  await click(setup.single.x, setup.single.y);
  const singleFirst = await state();
  check('single solid click selects the solid',
    singleFirst.polyhedra.join(',') === `sector-start/${setup.ids.single}` && singleFirst.sectors.length === 0, singleFirst);

  await click(setup.single.x, setup.single.y);
  const singleSecond = await state();
  check('next click on a single solid selects only the room', singleSecond.polyhedra.length === 0 && singleSecond.sectors.join(',') === 'sector-start', singleSecond);

  await click(setup.single.x, setup.single.y);
  const singleThird = await state();
  check('third click on a single solid restores it',
    singleThird.polyhedra.join(',') === `sector-start/${setup.ids.single}` && singleThird.sectors.length === 0, singleThird);

  check('no uncaught exceptions', errors.length === 0, errors);
  const result = {
    ok: checks.every((item) => item.ok),
    checks,
    setup,
    first,
    second,
    third,
    fourth,
    singleFirst,
    singleSecond,
    singleThird,
    errors,
  };
  console.log(JSON.stringify(result, null, 2));
  client.close();
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
