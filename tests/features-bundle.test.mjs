/**
 * tests/features-bundle.test.mjs — Selective Feature Selection & Bundle Isolation Tests
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  parseFeatureSelection,
  getSparseCheckoutPaths,
  getExcludedCoreRelPaths
} from '../core/installer/features.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('parseFeatureSelection resolves --only and --without flags cleanly', () => {
  const defaultSel = parseFeatureSelection();
  assert.equal(defaultSel.explicit, false);
  assert.deepEqual(defaultSel.selected, {
    i18n: true,
    metrics: true,
    openIn: true,
    pinnedPlugins: true,
    fixes: true,
    suggest: false
  });

  const onlyI18nOpenIn = parseFeatureSelection({ onlyArg: 'i18n,openIn' });
  assert.equal(onlyI18nOpenIn.explicit, true);
  assert.deepEqual(onlyI18nOpenIn.selected, {
    i18n: true,
    metrics: false,
    openIn: true,
    pinnedPlugins: false,
    fixes: false,
    suggest: false
  });
  assert.deepEqual(onlyI18nOpenIn.modulesPatch, {
    i18n: true,
    metrics: false,
    sessionStatus: false,
    usageStats: false,
    openIn: true,
    pinnedPlugins: false,
    deadlockHealer: false,
    zoomShortcuts: false,
    promptSuggestions: false
  });

  const onlySuggest = parseFeatureSelection({ onlyArg: 'i18n,suggest' });
  assert.equal(onlySuggest.selected.suggest, true);
  assert.equal(onlySuggest.modulesPatch.promptSuggestions, true);

  const withoutMetrics = parseFeatureSelection({ withoutArg: 'metrics,fixes' });
  assert.equal(withoutMetrics.explicit, true);
  assert.deepEqual(withoutMetrics.selected, {
    i18n: true,
    metrics: false,
    openIn: true,
    pinnedPlugins: true,
    fixes: false,
    suggest: false
  });

  assert.throws(() => parseFeatureSelection({ onlyArg: 'theme' }), /Unknown feature/);
  assert.throws(() => parseFeatureSelection({ onlyArg: 'nonexistent' }), /Unknown feature/);
});

test('getSparseCheckoutPaths and getExcludedCoreRelPaths partition modules accurately', () => {
  const onlyI18n = parseFeatureSelection({ onlyArg: 'i18n' });
  const paths = getSparseCheckoutPaths(onlyI18n.selected);
  assert.ok(paths.includes('/core/i18n.json'));
  assert.ok(paths.includes('/core/runtime/60-i18n-engine.js'));
  assert.ok(paths.includes('/core/styles/45-settings-ui.css'));
  assert.ok(paths.includes('/core/runtime/75-settings-ui.js'));
  assert.ok(paths.includes('/core/daemon/updater.mjs'));
  assert.ok(!paths.includes('/core/daemon/open-in.mjs'));
  assert.ok(!paths.includes('/core/runtime/50-telemetry-ui.js'));

  const excluded = getExcludedCoreRelPaths(onlyI18n.selected);
  assert.ok(excluded.includes('daemon/open-in.mjs'));
  assert.ok(excluded.includes('runtime/65-open-in.js'));
  assert.ok(excluded.includes('runtime/50-telemetry-ui.js'));
  assert.ok(!excluded.includes('i18n.json'));
});

test('Assembled partial runtime bundles execute without ReferenceError when optional parts are omitted', () => {
  const runtimeDir = path.join(ROOT_DIR, 'core', 'runtime');
  const readPart = (name) => fs.readFileSync(path.join(runtimeDir, name), 'utf8');

  const scenarios = [
    {
      name: 'i18n-only',
      parts: ['00-head.js', '60-i18n-engine.js', '90-tail.js'],
      modules: { i18n: true, metrics: false, openIn: false, promptSuggestions: false, deadlockHealer: false, zoomShortcuts: false }
    },
    {
      name: 'openin-only',
      parts: ['00-head.js', '65-open-in.js', '90-tail.js'],
      modules: { i18n: false, metrics: false, openIn: true, pinnedPlugins: false, promptSuggestions: false, deadlockHealer: false, zoomShortcuts: false }
    },
    {
      name: 'pinned-plugins-only',
      parts: ['00-head.js', '68-pinned-plugins.js', '90-tail.js'],
      modules: { i18n: false, metrics: false, openIn: false, pinnedPlugins: true, promptSuggestions: false, deadlockHealer: false, zoomShortcuts: false }
    },
    {
      name: 'metrics-only',
      parts: ['00-head.js', '30-antigravity-probe.js', '40-status-machine.js', '50-telemetry-ui.js', '90-tail.js'],
      modules: { i18n: false, metrics: true, openIn: false, promptSuggestions: false, deadlockHealer: false, zoomShortcuts: false }
    },
    {
      name: 'suggest-only',
      parts: ['00-head.js', '70-prompt-suggestions.js', '90-tail.js'],
      modules: { i18n: false, metrics: false, openIn: false, promptSuggestions: true, deadlockHealer: false, zoomShortcuts: false }
    },
    {
      name: 'settings-ui',
      parts: ['00-head.js', '75-settings-ui.js', '90-tail.js'],
      modules: { i18n: true, metrics: false, openIn: true, promptSuggestions: false, deadlockHealer: false, zoomShortcuts: false }
    }
  ];

  for (const sc of scenarios) {
    const docAttrs = new Map();
    const headChildren = [];
    const headEl = {
      appendChild(el) {
        el.parentNode = headEl;
        headChildren.push(el);
      }
    };
    const bodyEl = {
      classList: { contains: () => false },
      style: { removeProperty() {} }
    };
    const fakeDocument = {
      head: headEl,
      body: bodyEl,
      hidden: false,
      documentElement: {
        style: { colorScheme: 'light', removeProperty() {} },
        setAttribute: (k, v) => docAttrs.set(k, v),
        getAttribute: (k) => docAttrs.get(k) ?? null,
        removeAttribute: (k) => docAttrs.delete(k)
      },
      getElementById(id) {
        return headChildren.find((el) => el.id === id) || null;
      },
      createElement(tag) {
        const el = {
          tagName: tag.toUpperCase(),
          id: '',
          textContent: '',
          style: {},
          setAttribute() {},
          getAttribute() { return null; },
          removeAttribute() {},
          hasAttribute() { return false; },
          addEventListener() {},
          querySelector: () => null,
          remove() {
            const idx = headChildren.indexOf(el);
            if (idx !== -1) headChildren.splice(idx, 1);
            el.parentNode = null;
          }
        };
        return el;
      },
      getElementsByTagName: (t) => (t === 'head' ? [headEl] : []),
      querySelector: () => null,
      querySelectorAll: () => [],
      createTreeWalker: () => ({ nextNode: () => false }),
      addEventListener() {},
      removeEventListener() {}
    };

    const fakeWindow = {
      location: { pathname: '/', href: 'http://127.0.0.1/', search: '' },
      navigator: { platform: 'MacIntel', onLine: true },
      history: { pushState() {}, replaceState() {} },
      addEventListener() {},
      removeEventListener() {},
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      clearTimeout() {},
      requestAnimationFrame: () => 1
    };
    fakeWindow.top = fakeWindow;
    fakeWindow.window = fakeWindow;
    fakeWindow.document = fakeDocument;
    fakeWindow.localStorage = { getItem: () => null, setItem() {} };
    fakeWindow.Storage = { prototype: fakeWindow.localStorage };
    fakeWindow.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
    fakeWindow.MutationObserver = class {
      observe() {}
      disconnect() {}
    };

    const code = sc.parts.map(readPart).join('\n');
    const boot = {
      version: '0.1.1-test',
      platform: 'darwin',
      enabled: true,
      cssText: '',
      customCss: '',
      i18nDict: sc.modules.i18n ? { Settings: '设置' } : {},
      modules: sc.modules,
      openIn: { targets: [], copyPath: true },
      selectors: {},
      userConfig: { modules: sc.modules },
      customJs: ''
    };
    const sandbox = {
      ...fakeWindow,
      __AG_BOOT_PAYLOAD__: boot
    };
    sandbox.window = sandbox;
    sandbox.top = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(`const __AG_BOOT_PAYLOAD__ = globalThis.__AG_BOOT_PAYLOAD__;\n${code}`, sandbox);
    assert.equal(sandbox.__ag_patch_version, '0.1.1-test', `${sc.name} should finish booting cleanly`);
    const mountedStyle = headChildren.find((el) => el.id === 'ag-enhancer-style');
    assert.ok(mountedStyle && mountedStyle.textContent.length > 0, `${sc.name} should mount #ag-enhancer-style`);
    assert.equal(docAttrs.get('data-ag-preset'), undefined, `${sc.name} must never set theme preset attr`);
    assert.equal(docAttrs.get('data-ag-theme-mode'), undefined, `${sc.name} must never set theme mode attr`);
  }
});

test('core/daemon.mjs loads cleanly in a minimal sparse copy without metrics or openIn files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sparse-test-'));
  try {
    const coreDst = path.join(tmpDir, 'core');
    fs.mkdirSync(path.join(coreDst, 'daemon'), { recursive: true });
    fs.mkdirSync(path.join(coreDst, 'runtime'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'user'), { recursive: true });
    for (const rel of [
      'core/daemon.mjs',
      'core/shared.mjs',
      'core/daemon/paths.mjs',
      'core/daemon/cdp-bridge.mjs',
      'core/daemon/cdp-relaunch.mjs',
      'core/i18n.json',
      'core/runtime/00-head.js',
      'core/runtime/60-i18n-engine.js',
      'core/runtime/90-tail.js',
      'user/config.json'
    ]) {
      fs.copyFileSync(path.join(ROOT_DIR, rel), path.join(tmpDir, rel));
    }
    const { execFileSync } = await import('node:child_process');
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `process.env.AG_DAEMON_LIBRARY = '1'; const m = await import(${JSON.stringify(
          path.join(coreDst, 'daemon.mjs')
        )}); console.log(JSON.stringify({ ok: true, emptyParse: m.parseConversationMetrics('x', '.') }));`
      ],
      { encoding: 'utf8' }
    );
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.emptyParse, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
