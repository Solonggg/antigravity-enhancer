/**
 * core/daemon/pinned-plugins.mjs — Local UI Plugin Discovery, Safe Logo Encoding & Pinned Config Sanitization
 * Zero outbound network calls. Scans Antigravity builtin/user plugin & sidecar manifests for AUX_PANE Web UI views.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { stripUtf8Bom } from '../shared.mjs';

export const VALID_DISPLAY_MODES = Object.freeze(['icon-label', 'icon']);
export const DEFAULT_DISPLAY_MODE = 'icon-label';
export const MAX_PINNED_ITEMS = 16;
export const MAX_ICON_BYTES = 64 * 1024;

// Canonical sidecar ID: "<plugin>/<sidecar>" or standalone "<sidecar>"
export const VALID_SIDECAR_ID_RE = /^[a-zA-Z0-9._-]{1,80}(?:\/[a-zA-Z0-9._-]{1,80})?$/;

const ICON_MIME_BY_EXT = Object.freeze({
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
});

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(stripUtf8Bom(fs.readFileSync(filePath, 'utf8')));
  } catch {
    return fallback;
  }
}

export function isValidSidecarId(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.includes('..')) return false;
  return VALID_SIDECAR_ID_RE.test(s);
}

export function normalizePinnedItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawItems) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!isValidSidecarId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_PINNED_ITEMS) break;
  }
  return out;
}

export function normalizeDisplayMode(raw) {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'icon' || s === 'icon-label') return s;
  return DEFAULT_DISPLAY_MODE;
}

export function normalizePinnedPluginsConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    displayMode: normalizeDisplayMode(src.displayMode),
    items: normalizePinnedItems(src.items)
  };
}

export function sanitizePinnedPluginsPatch(currentRaw, patchRaw) {
  const base = normalizePinnedPluginsConfig(currentRaw);
  if (!patchRaw || typeof patchRaw !== 'object' || Array.isArray(patchRaw)) {
    return base;
  }
  const next = {
    displayMode: base.displayMode,
    items: base.items.slice()
  };
  if (typeof patchRaw.displayMode === 'string') {
    const mode = patchRaw.displayMode.trim().toLowerCase();
    if (VALID_DISPLAY_MODES.includes(mode)) {
      next.displayMode = mode;
    }
  }
  if (Array.isArray(patchRaw.items)) {
    next.items = normalizePinnedItems(patchRaw.items);
  }
  return next;
}

export function loadPluginIconDataUri(baseDir, logoRelPath, { maxBytes = MAX_ICON_BYTES } = {}) {
  if (!baseDir || typeof logoRelPath !== 'string') return '';
  const rel = logoRelPath.trim();
  if (!rel || rel.startsWith('http://') || rel.startsWith('https://') || rel.startsWith('data:')) {
    return '';
  }
  try {
    const rootResolved = path.resolve(baseDir);
    const fullPath = path.resolve(rootResolved, rel);
    const relCheck = path.relative(rootResolved, fullPath);
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      return '';
    }
    const ext = path.extname(fullPath).toLowerCase();
    const mime = ICON_MIME_BY_EXT[ext];
    if (!mime) return '';
    const st = fs.statSync(fullPath, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.size <= 0 || st.size > maxBytes) return '';
    const buf = fs.readFileSync(fullPath);
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

function isAuxPaneEntrypoint(ep) {
  return ep === 1 || ep === 'SIDECAR_UI_ENTRYPOINT_AUX_PANE' || ep === 'AUX_PANE';
}

function extractAuxPaneView(sidecarJson) {
  if (!sidecarJson || typeof sidecarJson !== 'object') return null;
  if (sidecarJson.has_web_ui !== true && sidecarJson.hasWebUi !== true) return null;
  if (sidecarJson.disabled === true) return null;
  const uiCfg = sidecarJson.ui_config || sidecarJson.uiConfig;
  const views = Array.isArray(uiCfg?.views) ? uiCfg.views : [];
  for (const v of views) {
    if (!v || typeof v !== 'object') continue;
    if (isAuxPaneEntrypoint(v.entrypoint)) {
      const rawPath = typeof v.path === 'string' && v.path.trim() ? v.path.trim() : '/';
      return {
        viewPath: rawPath.startsWith('/') ? rawPath : '/' + rawPath,
        viewTitle: typeof v.title === 'string' ? v.title.trim() : '',
        uiDisplayName:
          typeof uiCfg.display_name === 'string'
            ? uiCfg.display_name.trim()
            : typeof uiCfg.displayName === 'string'
            ? uiCfg.displayName.trim()
            : ''
      };
    }
  }
  return null;
}

function readSidecarFoldersForPlugin(pluginDir) {
  const dirs = [];
  const seen = new Set();
  const pushDir = (folderName, fullDir) => {
    if (!folderName || !fullDir) return;
    const key = path.resolve(fullDir);
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push({ folderName, fullDir: key });
  };

  const nestedRoot = path.join(pluginDir, 'sidecars');
  try {
    if (fs.existsSync(nestedRoot) && fs.statSync(nestedRoot).isDirectory()) {
      for (const entry of fs.readdirSync(nestedRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        if (entry.name.startsWith('.')) continue;
        pushDir(entry.name, path.join(nestedRoot, entry.name));
      }
    }
  } catch {}

  const sidecarsJsonPath = path.join(pluginDir, 'sidecars.json');
  const sidecarsRef = readJsonSafe(sidecarsJsonPath, null);
  if (sidecarsRef && typeof sidecarsRef === 'object') {
    const list = Array.isArray(sidecarsRef)
      ? sidecarsRef
      : Array.isArray(sidecarsRef.sidecars)
      ? sidecarsRef.sidecars
      : Object.entries(sidecarsRef).map(([name, val]) =>
          typeof val === 'string' ? { name, path: val } : { name, ...(val && typeof val === 'object' ? val : {}) }
        );
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        const resolved = path.resolve(pluginDir, item.trim());
        pushDir(path.basename(resolved), resolved);
      } else if (item && typeof item === 'object') {
        const rawPath = item.path || item.dir || item.directory || '';
        if (typeof rawPath === 'string' && rawPath.trim()) {
          const resolved = path.resolve(pluginDir, rawPath.trim());
          const folderName =
            typeof item.name === 'string' && item.name.trim() ? item.name.trim() : path.basename(resolved);
          pushDir(folderName, resolved);
        }
      }
    }
  }
  return dirs;
}

export function discoverUiPlugins({ homeDir = os.homedir(), channel = 'auto', roots = null } = {}) {
  const scanRoots = Array.isArray(roots)
    ? roots
    : (() => {
        const out = [
          { kind: 'plugins', dir: path.join(homeDir, '.gemini', 'config', 'plugins'), isBuiltin: false },
          { kind: 'sidecars', dir: path.join(homeDir, '.gemini', 'config', 'sidecars'), isBuiltin: false }
        ];
        if (channel !== 'insiders') {
          out.push({
            kind: 'plugins',
            dir: path.join(homeDir, '.gemini', 'antigravity', 'builtin', 'plugins'),
            isBuiltin: true
          });
        }
        if (channel === 'insiders' || channel === 'auto') {
          out.push({
            kind: 'plugins',
            dir: path.join(homeDir, '.gemini', 'antigravity-insiders', 'builtin', 'plugins'),
            isBuiltin: true
          });
        }
        return out;
      })();

  const byId = new Map();

  for (const root of scanRoots) {
    if (!root || !root.dir) continue;
    let entries;
    try {
      if (!fs.existsSync(root.dir)) continue;
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.')) continue;
      const entryDir = path.join(root.dir, entry.name);

      if (root.kind === 'sidecars') {
        const sidecarJson = readJsonSafe(path.join(entryDir, 'sidecar.json'), null);
        const auxView = extractAuxPaneView(sidecarJson);
        if (!auxView) continue;
        const id = entry.name;
        if (!isValidSidecarId(id) || byId.has(id)) continue;
        const title =
          auxView.viewTitle ||
          auxView.uiDisplayName ||
          (typeof sidecarJson.display_name === 'string' && sidecarJson.display_name.trim()) ||
          (typeof sidecarJson.displayName === 'string' && sidecarJson.displayName.trim()) ||
          id;
        const iconDataUri = loadPluginIconDataUri(entryDir, sidecarJson.logo || sidecarJson.icon || '');
        byId.set(id, {
          id,
          pluginName: id,
          title,
          description: typeof sidecarJson.description === 'string' ? sidecarJson.description.trim() : '',
          viewPath: auxView.viewPath,
          iconDataUri,
          isBuiltin: Boolean(root.isBuiltin)
        });
        continue;
      }

      const pluginJson = readJsonSafe(path.join(entryDir, 'plugin.json'), null) || {};
      const pluginName =
        typeof pluginJson.name === 'string' && pluginJson.name.trim() ? pluginJson.name.trim() : entry.name;
      const pluginDisplayName =
        typeof pluginJson.displayName === 'string' && pluginJson.displayName.trim()
          ? pluginJson.displayName.trim()
          : typeof pluginJson.display_name === 'string' && pluginJson.display_name.trim()
          ? pluginJson.display_name.trim()
          : '';
      const pluginIconDataUri = loadPluginIconDataUri(entryDir, pluginJson.logo || '');
      const sidecarDirs = readSidecarFoldersForPlugin(entryDir);

      for (const sc of sidecarDirs) {
        const sidecarJson = readJsonSafe(path.join(sc.fullDir, 'sidecar.json'), null);
        const auxView = extractAuxPaneView(sidecarJson);
        if (!auxView) continue;
        const id = `${pluginName}/${sc.folderName}`;
        if (!isValidSidecarId(id) || byId.has(id)) continue;
        const title =
          auxView.viewTitle ||
          auxView.uiDisplayName ||
          (typeof sidecarJson.display_name === 'string' && sidecarJson.display_name.trim()) ||
          (typeof sidecarJson.displayName === 'string' && sidecarJson.displayName.trim()) ||
          pluginDisplayName ||
          id;
        const iconDataUri =
          pluginIconDataUri || loadPluginIconDataUri(sc.fullDir, sidecarJson.logo || sidecarJson.icon || '');
        byId.set(id, {
          id,
          pluginName,
          title,
          description:
            (typeof sidecarJson.description === 'string' && sidecarJson.description.trim()) ||
            (typeof pluginJson.description === 'string' && pluginJson.description.trim()) ||
            '',
          viewPath: auxView.viewPath,
          iconDataUri,
          isBuiltin: Boolean(root.isBuiltin)
        });
      }
    }
  }

  return [...byId.values()].sort((a, b) => {
    if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1;
    return a.title.localeCompare(b.title);
  });
}
