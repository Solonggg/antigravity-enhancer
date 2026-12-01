/**
 * tests/pinned-plugins.test.mjs — Top-Bar Pinned UI Plugins Discovery, Sanitization & Runtime Tests
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DISPLAY_MODE,
  normalizePinnedPluginsConfig,
  sanitizePinnedPluginsPatch,
  loadPluginIconDataUri,
  discoverUiPlugins
} from '../core/daemon/pinned-plugins.mjs';
import { sanitizeConfigPatch } from '../core/daemon/paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('normalizePinnedPluginsConfig and sanitizePinnedPluginsPatch default to icon-label with empty items and filter invalid entries', () => {
  const def = normalizePinnedPluginsConfig(null);
  assert.equal(def.displayMode, DEFAULT_DISPLAY_MODE);
  assert.equal(def.displayMode, 'icon-label');
  assert.deepEqual(def.items, []);

  const patched = sanitizePinnedPluginsPatch(def, {
    displayMode: 'icon',
    items: [
      'teamwork-board/board',
      'swarm/swarm_board',
      'teamwork-board/board',
      '../escape/bad',
      'has space/bad',
      'too/many/slashes',
      '',
      42,
      'standalone-panel'
    ]
  });
  assert.equal(patched.displayMode, 'icon');
  assert.deepEqual(patched.items, ['teamwork-board/board', 'swarm/swarm_board', 'standalone-panel']);

  const ignoredMode = sanitizePinnedPluginsPatch(patched, { displayMode: 'pill-invalid' });
  assert.equal(ignoredMode.displayMode, 'icon');
  assert.deepEqual(ignoredMode.items, patched.items);

  // Also test sanitizeConfigPatch integration in paths.mjs
  const cfgNext = sanitizeConfigPatch(
    { modules: { pinnedPlugins: true }, pinnedPlugins: { displayMode: 'icon-label', items: [] } },
    {
      modules: { pinnedPlugins: false },
      pinnedPlugins: { displayMode: 'icon', items: ['swarm/swarm_board', '../evil'] }
    }
  );
  assert.equal(cfgNext.modules.pinnedPlugins, false);
  assert.deepEqual(cfgNext.pinnedPlugins, { displayMode: 'icon', items: ['swarm/swarm_board'] });
});

test('loadPluginIconDataUri encodes safe local icons and blocks traversal, remote URLs, unsupported types, and oversized files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pin-ico-'));
  try {
    const pluginDir = path.join(tmpDir, 'my-plugin');
    fs.mkdirSync(path.join(pluginDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'assets', 'bad.js'), 'alert(1)', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'assets', 'big.svg'), '<svg>' + 'x'.repeat(2048) + '</svg>', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'outside.svg'), '<svg/>', 'utf8');

    const okUri = loadPluginIconDataUri(pluginDir, 'assets/logo.svg');
    assert.ok(okUri.startsWith('data:image/svg+xml;base64,'));
    assert.equal(loadPluginIconDataUri(pluginDir, '../outside.svg'), '');
    assert.equal(loadPluginIconDataUri(pluginDir, 'https://example.com/a.svg'), '');
    assert.equal(loadPluginIconDataUri(pluginDir, 'assets/bad.js'), '');
    assert.equal(loadPluginIconDataUri(pluginDir, 'assets/big.svg', { maxBytes: 512 }), '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('discoverUiPlugins scans builtin, user, sidecars.json, and standalone sidecars for AUX_PANE Web UI views only', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pin-disc-'));
  try {
    const userPlugins = path.join(tmpDir, 'user-plugins');
    const builtinPlugins = path.join(tmpDir, 'builtin-plugins');
    const standaloneSidecars = path.join(tmpDir, 'sidecars');
    const externalSidecar = path.join(tmpDir, 'external-sc');

    // 1. User plugin with AUX_PANE sidecar + SVG logo
    fs.mkdirSync(path.join(userPlugins, 'teamwork-board', 'assets'), { recursive: true });
    fs.mkdirSync(path.join(userPlugins, 'teamwork-board', 'sidecars', 'board'), { recursive: true });
    fs.writeFileSync(
      path.join(userPlugins, 'teamwork-board', 'plugin.json'),
      JSON.stringify({ name: 'teamwork-board', displayName: 'Teamwork 看板', logo: 'assets/logo.svg' })
    );
    fs.writeFileSync(path.join(userPlugins, 'teamwork-board', 'assets', 'logo.svg'), '<svg/>');
    fs.writeFileSync(
      path.join(userPlugins, 'teamwork-board', 'sidecars', 'board', 'sidecar.json'),
      JSON.stringify({
        has_web_ui: true,
        ui_config: {
          display_name: 'Teamwork 看板',
          views: [{ path: '/', entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE', title: 'Teamwork 看板' }]
        }
      })
    );

    // 2. User plugin with non-UI sidecar (must be ignored)
    fs.mkdirSync(path.join(userPlugins, 'cli-only', 'sidecars', 'worker'), { recursive: true });
    fs.writeFileSync(
      path.join(userPlugins, 'cli-only', 'sidecars', 'worker', 'sidecar.json'),
      JSON.stringify({ has_web_ui: false })
    );

    // 3. Builtin plugin with numeric entrypoint 1 (AUX_PANE)
    fs.mkdirSync(path.join(builtinPlugins, 'swarm', 'sidecars', 'swarm_board'), { recursive: true });
    fs.writeFileSync(path.join(builtinPlugins, 'swarm', 'plugin.json'), JSON.stringify({ name: 'swarm', displayName: 'Swarm' }));
    fs.writeFileSync(
      path.join(builtinPlugins, 'swarm', 'sidecars', 'swarm_board', 'sidecar.json'),
      JSON.stringify({
        has_web_ui: true,
        ui_config: { views: [{ path: 'board.html', entrypoint: 1, title: 'Swarm' }] }
      })
    );

    // 4. Plugin referencing external sidecar via sidecars.json
    fs.mkdirSync(path.join(userPlugins, 'ext-host'), { recursive: true });
    fs.mkdirSync(externalSidecar, { recursive: true });
    fs.writeFileSync(path.join(userPlugins, 'ext-host', 'plugin.json'), JSON.stringify({ name: 'ext-host' }));
    fs.writeFileSync(
      path.join(userPlugins, 'ext-host', 'sidecars.json'),
      JSON.stringify([{ name: 'inspector', path: path.relative(path.join(userPlugins, 'ext-host'), externalSidecar) }])
    );
    fs.writeFileSync(
      path.join(externalSidecar, 'sidecar.json'),
      JSON.stringify({
        has_web_ui: true,
        ui_config: { views: [{ path: '/aux', entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE', title: 'Inspector' }] }
      })
    );

    // 5. Standalone sidecar
    fs.mkdirSync(path.join(standaloneSidecars, 'solo-ui'), { recursive: true });
    fs.writeFileSync(
      path.join(standaloneSidecars, 'solo-ui', 'sidecar.json'),
      JSON.stringify({
        has_web_ui: true,
        display_name: 'Solo Panel',
        ui_config: { views: [{ path: '/', entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE' }] }
      })
    );

    const found = discoverUiPlugins({
      roots: [
        { kind: 'plugins', dir: userPlugins, isBuiltin: false },
        { kind: 'sidecars', dir: standaloneSidecars, isBuiltin: false },
        { kind: 'plugins', dir: builtinPlugins, isBuiltin: true }
      ]
    });

    assert.deepEqual(
      found.map((p) => [p.id, p.title, p.viewPath, p.isBuiltin]),
      [
        ['ext-host/inspector', 'Inspector', '/aux', false],
        ['solo-ui', 'Solo Panel', '/', false],
        ['teamwork-board/board', 'Teamwork 看板', '/', false],
        ['swarm/swarm_board', 'Swarm', '/board.html', true]
      ]
    );
    assert.ok(found.find((p) => p.id === 'teamwork-board/board').iconDataUri.startsWith('data:image/svg+xml;base64,'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('68-pinned-plugins runtime helpers handle responsive degradation, active state, reorder, submenu pin, and Redux toggle', () => {
  const code = ['00-head.js', '68-pinned-plugins.js', '90-tail.js']
    .map((f) => fs.readFileSync(path.join(ROOT_DIR, 'core', 'runtime', f), 'utf8'))
    .join('\n');

  // Mini DOM tree supporting querySelector, insertBefore, appendChild, events, and React fiber
  class MiniEl {
    constructor(tag, attrs = {}) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.id = attrs.id || '';
      this.className = attrs.class || '';
      this.attrs = new Map(Object.entries(attrs));
      this.children = [];
      this.parentNode = null;
      this.parentElement = null;
      this.style = {};
      this.hidden = false;
      this.clientWidth = 900;
      this.scrollWidth = 180;
      this._text = '';
      this._listeners = new Map();
    }
    get isConnected() {
      let p = this;
      while (p.parentNode) p = p.parentNode;
      return p === fakeDoc.body || p === fakeDoc.head;
    }
    get firstChild() {
      return this.children[0] || null;
    }
    get firstElementChild() {
      return this.children[0] || null;
    }
    get textContent() {
      return this._text;
    }
    set textContent(v) {
      this._text = String(v ?? '');
    }
    set innerHTML(v) {
      this._html = String(v ?? '');
      if (this._html === '') this.children = [];
    }
    get innerHTML() {
      return this._html || '';
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
    }
    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    removeAttribute(k) {
      this.attrs.delete(k);
    }
    hasAttribute(k) {
      return this.attrs.has(k);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = ref ? this.children.indexOf(ref) : -1;
      child.parentNode = this;
      child.parentElement = this;
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains(target));
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    }
    dispatchEvent(ev) {
      const list = this._listeners.get(ev.type) || [];
      for (const fn of list) fn(ev);
    }
    click() {
      let stopped = false;
      this.dispatchEvent({
        type: 'click',
        preventDefault() {},
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; }
      });
      if (!stopped && this.parentElement) this.parentElement.click();
    }
    getBoundingClientRect() {
      return { left: 100, right: 200, top: 6, bottom: 34, width: 100, height: 28 };
    }
    matchesSelector(sel) {
      const parts = sel.split(',').map((s) => s.trim());
      return parts.some((part) => {
        if (part.startsWith('.')) {
          const cls = part.slice(1).split('[')[0];
          if (!String(this.className || '').split(/\s+/).includes(cls)) return false;
          const attrMatches = [...part.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
          return attrMatches.every(([, k, v]) => (v === undefined ? this.hasAttribute(k) : this.getAttribute(k) === v));
        }
        if (part.startsWith('#')) return this.id === part.slice(1);
        const attrMatches = [...part.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
        if (attrMatches.length > 0) {
          return attrMatches.every(([, k, v]) => (v === undefined ? this.hasAttribute(k) : this.getAttribute(k) === v));
        }
        return this.tagName.toLowerCase() === part.toLowerCase();
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (c.matchesSelector(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  const fakeDoc = {
    head: null,
    body: null,
    documentElement: {
      style: { removeProperty() {} },
      setAttribute() {},
      getAttribute: () => null,
      removeAttribute() {}
    },
    getElementById(id) {
      return this.body.querySelector('#' + id) || this.head.querySelector('#' + id) || null;
    },
    createElement: (tag) => new MiniEl(tag),
    getElementsByTagName: (t) => (t === 'head' ? [fakeDoc.head] : []),
    querySelector(sel) {
      return this.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return this.body.querySelectorAll(sel);
    },
    addEventListener() {},
    removeEventListener() {}
  };
  fakeDoc.head = new MiniEl('head');
  fakeDoc.body = new MiniEl('body');

  // Build Antigravity-like titlebar + Plugins submenu + Redux store & extensibility context
  const cid = '11111111-2222-3333-4444-555555555555';
  const dispatched = [];
  const storeState = {
    conversation: { convoState: { cascadeId: cid } },
    sidePanel: { conversationPanes: { [cid]: { isPaneOpen: false, activeTabId: 'overview', tabs: [] } } },
    sidePanelV2: { conversationPanes: { [cid]: { tabs: [], activeTabId: null } } }
  };
  const store = {
    getState: () => storeState,
    subscribe: () => () => {},
    dispatch(action) {
      dispatched.push(action);
      if (action.type === 'sidePanelV2/setContent') {
        storeState.sidePanelV2.conversationPanes[cid].activeTabId = action.payload.tabId;
      } else if (action.type === 'sidePanel/setSidePanelOpen') {
        storeState.sidePanel.conversationPanes[cid].isPaneOpen = action.payload.isOpen;
      }
    }
  };
  const extensibility = {
    provider: {
      getState: () => [
        {
          sidecarId: 'teamwork-board/board',
          status: 1,
          baseUrl: 'http://localhost:53655?token=abc',
          isBundled: false,
          config: {
            disabled: false,
            uiConfig: { displayName: 'Teamwork 看板', views: [{ entrypoint: 1, path: '/', title: 'Teamwork 看板' }] }
          },
          userConfig: { enabled: true }
        }
      ],
      onDidChange: () => () => {}
    },
    resolveSidecarUrl: (base, p) => `plugin://teamwork-board--board${p}`
  };
  const runtimeConfig = {
    runtimeEnvironment: { host: 'electron' },
    get: (k) => (k === 'extensibility' ? extensibility : k === 'auxPaneComponent' ? { redesignEnabled: true } : null)
  };

  const titlebarRow = new MiniEl('div');
  const leftTitle = new MiniEl('div');
  const toolbar = new MiniEl('div', { 'data-testid': 'pane-titlebar-toolbar' });
  const actionGroup = new MiniEl('div');
  const moreBtn = new MiniEl('button', { 'data-testid': 'titlebar-more-actions' });
  moreBtn.__reactFiber$test = {
    memoizedProps: { cascadeId: cid },
    return: {
      memoizedProps: { value: { store } },
      return: {
        memoizedProps: { value: runtimeConfig },
        return: null
      }
    }
  };
  actionGroup.appendChild(moreBtn);
  toolbar.appendChild(actionGroup);
  titlebarRow.appendChild(leftTitle);
  titlebarRow.appendChild(toolbar);
  fakeDoc.body.appendChild(titlebarRow);

  // Also mount a simulated native Plugins submenu item
  let submenuRowClicked = 0;
  const submenuItem = new MiniEl('div', {
    'data-testid': 'plugins-submenu-item',
    'data-sidecar-id': 'teamwork-board/board'
  });
  submenuItem.addEventListener('click', () => { submenuRowClicked += 1; });
  fakeDoc.body.appendChild(submenuItem);

  const settingsUpdates = [];
  const sandbox = {
    location: { pathname: `/c/${cid}`, href: `http://127.0.0.1/c/${cid}`, search: '' },
    navigator: { platform: 'MacIntel', onLine: true },
    innerWidth: 1280,
    innerHeight: 800,
    document: fakeDoc,
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    __agUpdateSettings: (raw) => settingsUpdates.push(JSON.parse(raw)),
    __AG_BOOT_PAYLOAD__: {
      version: '0.2.3-test',
      platform: 'darwin',
      enabled: true,
      cssText: '/* test */',
      customCss: '',
      i18nDict: {},
      modules: { i18n: true, metrics: false, openIn: false, pinnedPlugins: true, promptSuggestions: false },
      pinnedPlugins: { displayMode: 'icon-label', items: [] },
      discoveredUiPlugins: [
        { id: 'teamwork-board/board', pluginName: 'teamwork-board', title: 'Teamwork 看板', viewPath: '/', iconDataUri: 'data:image/svg+xml;base64,PHN2Zy8+', isBuiltin: false },
        { id: 'swarm/swarm_board', pluginName: 'swarm', title: 'Swarm', viewPath: '/', iconDataUri: '', isBuiltin: true }
      ],
      selectors: {},
      userConfig: { modules: { pinnedPlugins: true }, pinnedPlugins: { displayMode: 'icon-label', items: [] } },
      customJs: ''
    }
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(`const __AG_BOOT_PAYLOAD__ = globalThis.__AG_BOOT_PAYLOAD__;\n${code}`, sandbox);

  const h = sandbox.__agPinnedPluginsHelpers;
  assert.ok(h, '__agPinnedPluginsHelpers must be exposed');

  const clone = (v) => JSON.parse(JSON.stringify(v));

  // 1. Pure helpers
  assert.equal(h.buildSidecarTabId('teamwork-board/board', '/'), 'sidecar__teamwork-board/board__/');
  assert.deepEqual(clone(h.togglePinnedId([], 'a/b')), ['a/b']);
  assert.deepEqual(clone(h.togglePinnedId(['a/b', 'c/d'], 'a/b')), ['c/d']);
  assert.deepEqual(clone(h.reorderPinnedList(['a', 'b', 'c'], 'c', 'a', 'before')), ['c', 'a', 'b']);
  assert.deepEqual(clone(h.reorderPinnedList(['a', 'b', 'c'], 'a', 'b', 'after')), ['b', 'a', 'c']);

  // Responsive layout degradation: wide -> icon-label, tight -> icon, narrow -> +N overflow
  const demoItems = [{ title: 'Teamwork 看板' }, { title: 'Swarm' }, { title: 'Trace 查看器' }];
  assert.deepEqual(clone(h.computeResponsivePinnedLayout({ items: demoItems, displayMode: 'icon-label', availableWidth: 420 })), {
    density: 'icon-label',
    visibleCount: 3,
    overflowCount: 0
  });
  assert.deepEqual(clone(h.computeResponsivePinnedLayout({ items: demoItems, displayMode: 'icon-label', availableWidth: 140 })), {
    density: 'icon',
    visibleCount: 3,
    overflowCount: 0
  });
  assert.deepEqual(clone(h.computeResponsivePinnedLayout({ items: demoItems, displayMode: 'icon-label', availableWidth: 95 })), {
    density: 'icon',
    visibleCount: 1,
    overflowCount: 2
  });

  // 2. Default empty items -> bar mounted before actionGroup and hidden
  const bar = toolbar.querySelector('.ag-pinned-plugins-bar');
  assert.ok(bar, 'bar should mount inside pane-titlebar-toolbar');
  assert.equal(toolbar.children[0], bar, 'bar should be inserted before titlebar-more-actions group');
  assert.equal(bar.hidden, true, 'empty pinned list should keep bar hidden');

  // 3. Submenu pin button injected; clicking pins plugin without triggering parent menu item click
  const pinBtn = submenuItem.querySelector('.ag-pin-submenu-btn');
  assert.ok(pinBtn, 'native plugins submenu item should receive inline pin button');
  assert.equal(pinBtn.getAttribute('data-pinned'), 'false');
  pinBtn.click();
  assert.equal(submenuRowClicked, 0, 'clicking inline pin button must not bubble click to parent menu item');
  assert.equal(pinBtn.getAttribute('data-pinned'), 'true');
  assert.equal(settingsUpdates.length, 1);
  assert.deepEqual(settingsUpdates[0].patch.pinnedPlugins, {
    displayMode: 'icon-label',
    items: ['teamwork-board/board']
  });
  assert.equal(bar.hidden, false);

  // 4. Clicking pinned top-bar button opens Aux Pane via Redux V2, second click closes it!
  const topBtn = bar.querySelector('.ag-pinned-btn');
  assert.ok(topBtn, 'pinned button should render in topbar');
  assert.equal(topBtn.getAttribute('data-active'), 'false');
  topBtn.click();
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[0].type, 'sidePanelV2/setContent');
  assert.equal(dispatched[0].payload.tabId, 'sidecar__teamwork-board/board__/');
  assert.equal(dispatched[0].payload.content.sidecarView.url, 'plugin://teamwork-board--board/');
  assert.equal(dispatched[1].type, 'sidePanel/setSidePanelOpen');
  assert.equal(dispatched[1].payload.isOpen, true);
  assert.equal(topBtn.getAttribute('data-active'), 'true');

  // Second click toggles closed
  topBtn.click();
  assert.equal(dispatched.length, 3);
  assert.equal(dispatched[2].type, 'sidePanel/setSidePanelOpen');
  assert.equal(dispatched[2].payload.isOpen, false);
  assert.equal(topBtn.getAttribute('data-active'), 'false');
});
