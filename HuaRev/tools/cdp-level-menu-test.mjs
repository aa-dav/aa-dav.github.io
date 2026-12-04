#!/usr/bin/env node
/**
 * Main level menu regression test.
 *
 * Verifies that the startup menu lists every level from data/levels/index.json,
 * that the list is vertically scrollable, that search filters it, and that
 * clicking each title loads exactly the corresponding level file.
 *
 * Requires Chrome with --remote-debugging-port=9223.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const levelsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'levels');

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

function readLevelIndex() {
  const index = JSON.parse(readFileSync(join(levelsDir, 'index.json'), 'utf8'));
  const files = Array.isArray(index) ? index : index.levels;
  return files.map((item) => {
    const file = typeof item === 'string' ? item : item.file;
    const data = JSON.parse(readFileSync(join(levelsDir, file), 'utf8'));
    return {
      file,
      title: typeof item === 'object' && item.title
        ? item.title
        : file.replace(/\.json$/i, '').trim(),
      name: data.name,
      sectors: data.sectors.length,
    };
  });
}

async function main() {
  const levels = readLevelIndex();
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

  // Serve a synthetic 5000-level index first to prove that the menu does not
  // put every row in the DOM and can scroll to the end of a huge list.
  const fakeTotal = 5000;
  const fakeLevels = Array.from({ length: fakeTotal }, (_, index) => (
    `Synthetic level ${String(index + 1).padStart(4, '0')}.json`
  ));
  await client.send('Fetch.enable', {
    patterns: [{ urlPattern: '*data/levels/index.json*', requestStage: 'Request' }],
  });
  client.on('Fetch.requestPaused', (params) => {
    const body = Buffer.from(JSON.stringify({ format: 'huarev-level-index', version: 1, levels: fakeLevels }))
      .toString('base64');
    client.send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body,
    }).catch(() => {});
  });
  await client.send('Page.navigate', { url: `http://127.0.0.1/HuaRev/?levelMenuTest=${Date.now()}` });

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
  const waitFor = async (expression, timeoutMs = 15000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (await getValue(expression)) return true;
      await delay(100);
    }
    return false;
  };

  check('index contains at least one level', levels.length > 0, levels);
  check('ready', await waitFor('Boolean(window.__HUAREV__?.ready)'));
  check('large index is loaded', await waitFor(
    `document.getElementById('level-menu-count')?.textContent === '${fakeTotal}'`,
    20000,
  ));

  const virtual = await getValue(`(() => {
    const list = document.getElementById('level-menu-list');
    const spacer = list.querySelector('.level-menu-virtual');
    return {
      rendered: document.querySelectorAll('.level-menu-item').length,
      spacerHeight: spacer ? Number.parseFloat(spacer.style.height) : 0,
      total: document.getElementById('level-menu-count').textContent,
    };
  })()`);
  check('large list renders only a window of rows',
    virtual.total === String(fakeTotal)
    && virtual.rendered > 0
    && virtual.rendered < 200
    && virtual.spacerHeight === fakeTotal * 52, virtual);

  await getValue(`(() => {
    const list = document.getElementById('level-menu-list');
    list.scrollTop = list.scrollHeight;
    list.dispatchEvent(new Event('scroll'));
  })()`);
  await delay(300);
  const bottomTitles = await getValue(
    '[...document.querySelectorAll(".level-menu-item-title")].map((item) => item.textContent)',
  );
  check('large list scrolls to the last level',
    bottomTitles.includes(`Synthetic level ${String(fakeTotal).padStart(4, '0')}`), bottomTitles);

  await client.send('Fetch.disable');
  await getValue('window.__HUAREV__.openLevelMenu()');
  check('real index replaces the synthetic one', await waitFor(
    `document.getElementById('level-menu-count')?.textContent === '${levels.length}'`,
    20000,
  ));

  const menu = await getValue(`(() => {
    const list = document.getElementById('level-menu-list');
    return {
      open: document.body.classList.contains('is-menu'),
      visible: getComputedStyle(document.getElementById('level-menu')).display !== 'none',
      overflowY: getComputedStyle(list).overflowY,
      count: document.querySelectorAll('.level-menu-item').length,
      titles: [...document.querySelectorAll('.level-menu-item-title')].map((item) => item.textContent),
      counter: document.getElementById('level-menu-count').textContent,
    };
  })()`);
  check('menu opens on startup', menu.open && menu.visible, menu);
  check('menu list is scrollable', menu.overflowY === 'auto' || menu.overflowY === 'scroll', menu);
  check('menu lists every level', menu.count === levels.length, { menu, levels });
  check('menu uses level file names as titles',
    menu.titles.length === levels.length
    && levels.every((level) => menu.titles.includes(level.title)), { menu, levels });
  check('menu shows the level count', menu.counter === String(levels.length), menu);

  const search = await getValue(`(() => {
    const input = document.getElementById('level-menu-search');
    const title = document.querySelector('.level-menu-item-title').textContent;
    input.value = title;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const filtered = document.querySelectorAll('.level-menu-item').length;
    const counter = document.getElementById('level-menu-count').textContent;
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return { title, filtered, counter };
  })()`);
  check('search filters the level list', search.filtered === 1 && search.counter === `1 / ${levels.length}`, search);

  for (const level of levels) {
    const open = await getValue('document.body.classList.contains(\'is-menu\')');
    if (!open) {
      await getValue('window.__HUAREV__.openLevelMenu()');
      await waitFor(`document.body.classList.contains('is-menu')
        && document.querySelectorAll('.level-menu-item').length === ${levels.length}`);
    }
    const point = await getValue(`(() => {
      const item = [...document.querySelectorAll('.level-menu-item')]
        .find((node) => node.dataset.file === ${JSON.stringify(level.file)});
      if (!item) return null;
      const rect = item.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    check(`menu item is present: ${level.title}`, Boolean(point), point);
    if (!point) continue;
    await click(point.x, point.y);
    const loaded = await waitFor(`!document.body.classList.contains('is-menu')
      && window.__HUAREV__.levelTitle === ${JSON.stringify(level.title)}`, 20000);
    const actual = await getValue(`(() => {
      const app = window.__HUAREV__;
      return {
        menuOpen: document.body.classList.contains('is-menu'),
        title: app.levelTitle,
        url: app.levelUrl,
        name: app.level.name,
        sectors: app.level.sectors.length,
      };
    })()`);
    check(`clicking "${level.title}" loads that level`,
      loaded
      && !actual.menuOpen
      && actual.name === level.name
      && actual.sectors === level.sectors
      && decodeURI(actual.url).endsWith(level.file), { expected: level, actual });
  }

  check('no uncaught exceptions', errors.length === 0, errors);
  const result = { ok: checks.every((item) => item.ok), checks, levels, menu, search, errors };
  console.log(JSON.stringify(result, null, 2));
  client.close();
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
