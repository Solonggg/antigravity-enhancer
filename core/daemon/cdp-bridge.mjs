/**
 * core/daemon/cdp-bridge.mjs — Local-Only CDP Target Discovery, Host Fingerprint Gate,
 * Swarm Iframe Injection, Open-In Action Dispatch, M2 Cold-Start Relay & Log Hygiene
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  isAllowedOrigin as sharedIsAllowedOrigin,
  readPortFromFile,
  fetchTargetsFromPort,
  isConfirmedDaemonPid,
  isPidAlive,
  findRunningDaemonPids,
  getDaemonPidCandidateDirs,
  terminateDaemonPids
} from '../shared.mjs';
import { ROOT_DIR } from './paths.mjs';
import { createCdpRelaunchController } from './cdp-relaunch.mjs';

const __bridgeDir = path.dirname(fileURLToPath(import.meta.url));
let getLsLogSig = () => '';
let getDbSignature = () => null;
if (fs.existsSync(path.join(__bridgeDir, 'ls-log.mjs'))) {
  try {
    const lsMod = await import('./ls-log.mjs');
    if (typeof lsMod.getLsLogSig === 'function') getLsLogSig = lsMod.getLsLogSig;
  } catch {}
}
if (fs.existsSync(path.join(__bridgeDir, 'sqlite-metrics.mjs'))) {
  try {
    const sqMod = await import('./sqlite-metrics.mjs');
    if (typeof sqMod.getDbSignature === 'function') getDbSignature = sqMod.getDbSignature;
  } catch {}
}

function getTargetOriginKey(urlStr) {
  try {
    const u = new URL(String(urlStr || ''));
    return `${u.protocol}//${u.host}`;
  } catch {
    return String(urlStr || '').slice(0, 64);
  }
}

export const SKIPPED_TARGET_BACKOFF_MS = Object.freeze([4000, 10000, 25000]);
export const SKIPPED_TARGET_MAX_RETRIES = SKIPPED_TARGET_BACKOFF_MS.length;

export function getNextSkippedTargetEntry(prevEntry, { origin, nowMs = Date.now(), timedOut = false } = {}) {
  const sameOrigin = Boolean(prevEntry && prevEntry.origin === origin);
  if (timedOut) {
    const prevTimeouts = sameOrigin ? Number(prevEntry.timeoutCount || 0) : 0;
    const delayMs = prevTimeouts < 3 ? 3000 : 12000;
    return {
      origin,
      atMs: nowMs,
      nextRetryAtMs: nowMs + delayMs,
      attempts: sameOrigin ? Number(prevEntry.attempts || 0) : 0,
      timeoutCount: prevTimeouts + 1,
      exhausted: false
    };
  }
  const attempts = (sameOrigin ? Number(prevEntry.attempts || 0) : 0) + 1;
  if (attempts > SKIPPED_TARGET_MAX_RETRIES) {
    return {
      origin,
      atMs: nowMs,
      nextRetryAtMs: Number.POSITIVE_INFINITY,
      attempts,
      timeoutCount: 0,
      exhausted: true
    };
  }
  return {
    origin,
    atMs: nowMs,
    nextRetryAtMs: nowMs + SKIPPED_TARGET_BACKOFF_MS[attempts - 1],
    attempts,
    timeoutCount: 0,
    exhausted: false
  };
}

export function isSkippedTargetCoolingDown(entry, currentOrigin, nowMs = Date.now()) {
  if (!entry || entry.origin !== currentOrigin) return false;
  if (entry.exhausted) return true;
  return nowMs < Number(entry.nextRetryAtMs || 0);
}

const METRICS_UUID_RE = /^[0-9a-f-]{36}$/i;

export function parseCascadeIdList(raw) {
  const out = [];
  const pushId = (val) => {
    const s = String(val || '').trim();
    if (METRICS_UUID_RE.test(s) && !out.includes(s)) out.push(s);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) pushId(item);
    return out.slice(0, 6);
  }
  const str = String(raw || '').trim();
  if (!str) return out;
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) {
        for (const item of parsed) pushId(item);
        return out.slice(0, 6);
      }
    } catch {}
  }
  for (const part of str.split(/[,\s]+/)) pushId(part);
  return out.slice(0, 6);
}

export function parseMetricsRequestPayload(rawPayload) {
  const str = String(rawPayload ?? '').trim();
  if (str.startsWith('{')) {
    try {
      const obj = JSON.parse(str);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const cids = parseCascadeIdList(obj.cids ?? obj.ids ?? obj.watched ?? '');
        const force = obj.force !== false;
        const bypassCache = Boolean(obj.bypassCache || force);
        const reason = typeof obj.reason === 'string' ? obj.reason.trim().slice(0, 48) : '';
        return { cids, force, bypassCache, reason };
      }
    } catch {}
  }
  return {
    cids: parseCascadeIdList(str),
    force: true,
    bypassCache: true,
    reason: 'route'
  };
}

export function shouldAcceptMetricsDelivery(evalRes) {
  if (!evalRes || evalRes.error || evalRes.result?.exceptionDetails) return false;
  const val = evalRes?.result?.result?.value;
  return Boolean(val && typeof val === 'object' && val.applied === true);
}

const DAEMON_EXTRA_PATTERNS = [
  'theme-patch',
  'antigravity-font-daemon.mjs',
  'antigravity-codex-daemon.mjs',
  'antigravity-enhancer-daemon.mjs'
];
const DAEMON_PID_PREFIXES = ['ag-enhancer-daemon-', 'ag-theme-daemon-', 'ag-codex-daemon-'];

export function acquireDaemonPidLock(cliChannel = null, runOnce = false, onShutdown = null, options = {}) {
  const {
    platform = process.platform,
    pidDir = os.tmpdir(),
    pidDirs = null,
    selfPid = process.pid,
    registerSignals = true,
    findRunningDaemonPidsImpl = findRunningDaemonPids,
    isConfirmedDaemonPidImpl = isConfirmedDaemonPid,
    terminateDaemonPidsImpl = terminateDaemonPids,
    isPidAliveImpl = isPidAlive
  } = options || {};

  if (runOnce) {
    return {
      pidFile: null,
      ownerPid: selfPid,
      isOwner: () => true,
      getOwnerPid: () => selfPid,
      release: () => {}
    };
  }

  const pidKey = cliChannel || 'default';
  const pidFile = path.join(pidDir, `ag-enhancer-daemon-${pidKey}.pid`);
  const scanDirs = Array.isArray(pidDirs)
    ? pidDirs
    : getDaemonPidCandidateDirs({ platform, tmpDir: pidDir });

  try {
    const oldPids = new Set();

    // 1. Collect confirmed daemon PIDs from existing .pid files across candidate temp dirs
    for (const dir of scanDirs) {
      try {
        if (!dir || !fs.existsSync(dir)) continue;
        for (const f of fs.readdirSync(dir)) {
          if (!f.endsWith('.pid')) continue;
          const matchesTargetFile = cliChannel
            ? f === `ag-enhancer-daemon-${pidKey}.pid` ||
              f === `ag-codex-daemon-${pidKey}.pid` ||
              f.startsWith('ag-theme-daemon-')
            : DAEMON_PID_PREFIXES.some((prefix) => f.startsWith(prefix));
          if (!matchesTargetFile) continue;
          const candidatePath = path.join(dir, f);
          const oldPid = parseInt(fs.readFileSync(candidatePath, 'utf8').trim(), 10);
          if (
            Number.isInteger(oldPid) &&
            oldPid > 0 &&
            oldPid !== selfPid &&
            isConfirmedDaemonPidImpl(oldPid, DAEMON_EXTRA_PATTERNS, {
              platform,
              excludePids: [selfPid],
              isAliveImpl: isPidAliveImpl
            })
          ) {
            oldPids.add(oldPid);
          }
        }
      } catch {}
    }

    // 2. Sweep real OS process table to catch orphaned daemons
    if (!cliChannel) {
      try {
        for (const pid of findRunningDaemonPidsImpl({
          platform,
          excludePids: [selfPid],
          extraPatterns: DAEMON_EXTRA_PATTERNS
        })) {
          if (Number.isInteger(pid) && pid > 0 && pid !== selfPid) {
            oldPids.add(pid);
          }
        }
      } catch {}
    }

    if (oldPids.size > 0) {
      const termRes = terminateDaemonPidsImpl([...oldPids], {
        platform,
        excludePids: [selfPid],
        isAliveImpl: isPidAliveImpl
      });
      if (termRes?.stopped?.length > 0) {
        console.log(`[Daemon] Stopped previous daemon instance(s): ${termRes.stopped.join(', ')}`);
      }
      if (termRes?.stillAlive?.length > 0) {
        console.warn(`[Daemon] Previous daemon PID(s) still alive after termination: ${termRes.stillAlive.join(', ')}`);
      }
    }

    fs.mkdirSync(path.dirname(pidFile), { recursive: true });
    fs.writeFileSync(pidFile, String(selfPid), 'utf8');
  } catch {}

  let shutdownRan = false;
  const runShutdown = () => {
    if (!shutdownRan) {
      shutdownRan = true;
      if (typeof onShutdown === 'function') {
        try {
          onShutdown();
        } catch {}
      }
    }
    try {
      if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() === String(selfPid)) {
        fs.unlinkSync(pidFile);
      }
    } catch {}
  };

  if (registerSignals) {
    process.on('exit', runShutdown);
    process.on('SIGINT', () => {
      runShutdown();
      process.exit(0);
    });
    process.on('SIGTERM', () => {
      runShutdown();
      process.exit(0);
    });
  }

  const getOwnerPid = () => {
    try {
      if (!fs.existsSync(pidFile)) return selfPid;
      const parsed = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
      return Number.isInteger(parsed) && parsed > 0 ? parsed : selfPid;
    } catch {
      return selfPid;
    }
  };

  const isOwner = () => {
    const holderPid = getOwnerPid();
    if (holderPid === selfPid) return true;
    if (isPidAliveImpl(holderPid)) return false;
    try {
      fs.writeFileSync(pidFile, String(selfPid), 'utf8');
    } catch {}
    return true;
  };

  return { pidFile, ownerPid: selfPid, isOwner, getOwnerPid, release: runShutdown };
}

export function trimLogFileIfOversized(filePath, maxBytes = 256 * 1024, keepBytes = 64 * 1024) {
  try {
    const st = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.size <= maxBytes) return false;
    const readLen = Math.min(keepBytes, st.size);
    const fd = fs.openSync(filePath, 'r');
    let tail;
    try {
      const buf = Buffer.allocUnsafe(readLen);
      fs.readSync(fd, buf, 0, readLen, st.size - readLen);
      const nlIdx = buf.indexOf(0x0a);
      tail = nlIdx !== -1 && nlIdx + 1 < buf.length ? buf.subarray(nlIdx + 1) : buf;
    } finally {
      fs.closeSync(fd);
    }
    const header = Buffer.from(`[Daemon] Log trimmed at ${new Date().toISOString()} (kept ${tail.length}B)\n`, 'utf8');
    fs.writeFileSync(filePath, Buffer.concat([header, tail]));
    return true;
  } catch {
    return false;
  }
}

export function trimDaemonLogsIfNeeded(runOnce = false) {
  if (runOnce || process.platform !== 'darwin') return;
  trimLogFileIfOversized('/tmp/antigravity-enhancer-daemon.log');
  trimLogFileIfOversized('/tmp/antigravity-enhancer-daemon.err');
}

export function createCdpManager({
  bundleCtrl,
  metricsReader,
  promptSuggester = null,
  openInMod = null,
  updaterMod = null,
  hasSqlite,
  runOnce = false,
  safeMode = false,
  pidLock = null,
  getPidLock = null,
  onSuperseded = null,
  onFastWatch = null,
  onScheduleRestart = null
}) {
  const attachedTargets = new Map();
  const fallbackBackoffUntil = new Map();
  const skippedNonHostTargets = new Map();
  const targetMetaMap = new Map();
  const cdpRelaunchCtrl = createCdpRelaunchController();
  let isSyncing = false;
  let superseded = false;
  let syncTickCount = 0;
  let lastTargetDiscoveryMs = 0;
  let hadAttachedTarget = false;
  let fastWatchUntilMs = 0;
  const TARGET_DISCOVERY_INTERVAL_MS = 12500;
  const FAST_WATCH_INTERVAL_MS = 650;
  const ACTIVE_METRICS_INTERVAL_MS = 1000;
  const NORMAL_SYNC_INTERVAL_MS = 2500;

  function triggerFastWatch(durationMs = 30000) {
    fastWatchUntilMs = Math.max(fastWatchUntilMs, Date.now() + durationMs);
    if (typeof onFastWatch === 'function') {
      try {
        onFastWatch(FAST_WATCH_INTERVAL_MS);
      } catch {}
    }
  }

  function checkLockOwnership() {
    if (superseded) return false;
    const activeLock = typeof getPidLock === 'function' ? getPidLock() : pidLock;
    if (runOnce || !activeLock || typeof activeLock.isOwner !== 'function') return true;
    if (activeLock.isOwner()) return true;
    superseded = true;
    const newerPid = typeof activeLock.getOwnerPid === 'function' ? activeLock.getOwnerPid() : null;
    console.log(
      `[Daemon] Superseded by newer daemon${newerPid ? ` (PID ${newerPid})` : ''}; shutting down cleanly.`
    );
    closeAll();
    if (typeof onSuperseded === 'function') {
      onSuperseded(newerPid);
    } else {
      process.exit(0);
    }
    return false;
  }

  function buildSettingsSnapshot(activeConfig) {
    const openInCfg = activeConfig.openIn || { targets: ['idea', 'finder'], ideaPath: '', copyPath: true, customTargets: [] };
    const pinnedCfg = activeConfig.pinnedPlugins || { displayMode: 'icon-label', items: [] };
    const discoveredUiPlugins = Array.isArray(activeConfig.discoveredUiPlugins) ? activeConfig.discoveredUiPlugins : [];
    const openInDetectors =
      openInMod && typeof openInMod.detectOpenInTargets === 'function'
        ? openInMod.detectOpenInTargets(openInCfg)
        : {};
    return {
      config: {
        enabled: activeConfig.enabled,
        telemetryLayout: activeConfig.telemetryLayout,
        telemetryCacheMode: activeConfig.telemetryCacheMode,
        promptSuggestionModel: activeConfig.promptSuggestionModel,
        modules: Object.assign({}, activeConfig.modules),
        openIn: {
          targets: Array.isArray(openInCfg.targets) ? openInCfg.targets.slice() : ['idea', 'finder'],
          ideaPath: typeof openInCfg.ideaPath === 'string' ? openInCfg.ideaPath : '',
          copyPath: openInCfg.copyPath !== false,
          customTargetsCount: Array.isArray(openInCfg.customTargets) ? openInCfg.customTargets.length : 0
        },
        pinnedPlugins: {
          displayMode: pinnedCfg.displayMode === 'icon' ? 'icon' : 'icon-label',
          items: Array.isArray(pinnedCfg.items) ? pinnedCfg.items.slice() : []
        }
      },
      openInDetectors,
      discoveredUiPlugins
    };
  }

  function attachTarget(target, endpoint) {
    const wsUrl = target.webSocketDebuggerUrl;
    if (!wsUrl) return Promise.resolve(false);
    const isSwarmIframe = target.type === 'iframe' && String(target.url || '').startsWith('plugin://swarm--');

    return new Promise((resolveAttach) => {
      let settled = false;
      const finishAttach = (ok) => {
        if (!settled) {
          settled = true;
          resolveAttach(ok);
        }
      };
      const attachTimeout = setTimeout(() => finishAttach(false), 3000);

      try {
        const ws = new WebSocket(wsUrl);
        let msgId = 1;
        let activeCascadeIds = [];
        const pushedSessions = new Map();
        let evalScriptId = null;
        let hostConfirmed = isSwarmIframe;
        let currentTargetUrl = target.url || '';
        const pendingCallbacks = new Map();
        let metricsSyncInFlight = false;
        let metricsSyncPending = false;
        let metricsSyncPendingForce = false;
        let metricsSyncPendingBypass = false;
        let metricsSyncPendingRefreshWatched = false;

        const hasPendingActiveSession = () => {
          if (isSwarmIframe || !hostConfirmed || activeCascadeIds.length === 0) return false;
          for (const cid of activeCascadeIds) {
            const st = pushedSessions.get(cid);
            if (!st || !st.hash || st.pendingActive) return true;
          }
          return false;
        };

        const send = (method, params = {}) =>
          new Promise((resolve) => {
            if (ws.readyState !== WebSocket.OPEN) return resolve(null);
            const id = msgId++;
            const timer = setTimeout(() => {
              pendingCallbacks.delete(id);
              resolve(null);
            }, 2500);
            pendingCallbacks.set(id, (msg) => {
              clearTimeout(timer);
              resolve(msg);
            });
            ws.send(JSON.stringify({ id, method, params }));
          });

        const buildEffectiveScript = () => bundleCtrl.getState().cachedInjectScript;

        const verifyHostTarget = async () => {
          if (isSwarmIframe) return { isHost: true, timedOut: false };
          const probe = await send('Runtime.evaluate', {
            expression: `(() => {
              const loc = window.location;
              const isHost = Boolean(
                (loc && loc.protocol === 'vscode-file:') ||
                (window.__APP_CONFIG__ && window.__APP_CONFIG__.productName === 'antigravity') ||
                (window.electronNative && (
                  typeof window.electronNative.setTitleBarOverlay === 'function' ||
                  typeof window.electronNative.getZoomLevel === 'function'
                )) ||
                (typeof document !== 'undefined' && document.querySelector &&
                  document.querySelector('link[href*="/jetbox.css"], body[data-agy-theme], body[data-newux-theme], [id="antigravity.agentSidePanelInputBox"]'))
              );
              return isHost;
            })()`,
            returnByValue: true
          });
          if (!probe) return { isHost: false, timedOut: true };
          return { isHost: probe?.result?.result?.value === true, timedOut: false };
        };

        const updateNewDocScript = async () => {
          if (!hostConfirmed) return;
          const { activeConfig } = bundleCtrl.getState();
          if (evalScriptId) {
            await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: evalScriptId });
            evalScriptId = null;
          }
          if (activeConfig.enabled) {
            const addRes = await send('Page.addScriptToEvaluateOnNewDocument', { source: buildEffectiveScript() });
            if (addRes?.result?.identifier) {
              evalScriptId = addRes.result.identifier;
            }
          }
        };

        const inject = async () => {
          if (!hostConfirmed || !checkLockOwnership()) return false;
          const { cachedPatchVersion } = bundleCtrl.getState();
          const res = await send('Runtime.evaluate', {
            expression: buildEffectiveScript(),
            returnByValue: true
          });
          if (res?.error) {
            console.error(`[Daemon] Injection error on ${target.id}:`, res.error.message || res.error);
            return false;
          }
          if (res?.result?.exceptionDetails) {
            console.error(
              `[Daemon] Injection failed on ${target.id}:`,
              res.result.exceptionDetails.exception?.description || res.result.exceptionDetails.text
            );
            return false;
          }
          console.log(
            `[Daemon] Injected (${cachedPatchVersion}) into ${isSwarmIframe ? 'swarm iframe' : 'target'} ${target.id} [${endpoint.channel}]`
          );
          return true;
        };

        const runSyncMetricsOnce = async ({ force = false, bypassCache = false, refreshWatched = false } = {}) => {
          if (isSwarmIframe || !hostConfirmed) return;
          const { activeConfig } = bundleCtrl.getState();
          const needTelemetry = Boolean(
            activeConfig.modules.sessionStatus || activeConfig.modules.usageStats || activeConfig.modules.metrics
          );
          if (!hasSqlite() || !needTelemetry || !activeConfig.enabled) return;

          if (activeCascadeIds.length === 0 || force || refreshWatched) {
            const evalRes = await send('Runtime.evaluate', {
              expression: `(function(){
                if (typeof window.__ag_get_watched_cascade_ids === 'function') {
                  const list = window.__ag_get_watched_cascade_ids();
                  if (Array.isArray(list)) return list;
                }
                const out = [];
                const add = (id) => {
                  const s = String(id || '').trim();
                  if (/^[0-9a-f-]{36}$/i.test(s) && !out.includes(s)) out.push(s);
                };
                if (window.__ag_watched_cascade_id) add(window.__ag_watched_cascade_id);
                const m = window.location.pathname.match(/\\/c\\/([0-9a-f-]{36})/i);
                if (m) {
                  add(m[1]);
                } else if (!document.querySelector('[data-testid="home-greeting"], [data-testid="home-splash-content"]')) {
                  const el = document.querySelector('[data-testid=conversation-row-sidebar][data-selected=true]');
                  if (el) add(el.getAttribute('data-cascade-id'));
                }
                document.querySelectorAll('[data-testid="side-question-tab-conversation"][data-cascade-id]').forEach((el) => {
                  if (!el.querySelector('[data-testid="side-question-tab-empty"]')) {
                    add(el.getAttribute('data-cascade-id'));
                  }
                });
                return out;
              })()`,
              returnByValue: true
            });
            if (evalRes?.result?.result && evalRes.result.result.value !== undefined) {
              const detected = parseCascadeIdList(evalRes.result.result.value);
              activeCascadeIds = detected;
              for (const existingCid of [...pushedSessions.keys()]) {
                if (!activeCascadeIds.includes(existingCid)) {
                  pushedSessions.delete(existingCid);
                }
              }
            }
          }
          if (activeCascadeIds.length === 0) return;

          for (const cid of activeCascadeIds) {
            const prev = pushedSessions.get(cid) || { hash: '', dataSig: '', pendingActive: false, pushedAtMs: 0 };
            const rawSig = getDbSignature(cid, endpoint.conversationsDir) || 'empty';
            const lsSig = prev.pendingActive ? getLsLogSig(endpoint.lsLogFile) : '';
            const ssFlag = activeConfig.modules.sessionStatus ? 1 : 0;
            const usFlag = activeConfig.modules.usageStats ? 1 : 0;
            const sessionKey = `${cid}@${rawSig}|lim:${activeConfig.manualContextLimit || 0}:${activeConfig.fallbackContextLimit || 256000}|ly:${activeConfig.telemetryLayout}:${activeConfig.telemetryCacheMode}|m:${ssFlag}:${usFlag}${lsSig ? `|ls:${lsSig}` : ''}`;
            const shouldBypass = Boolean(bypassCache || force || prev.pendingActive);
            if (!shouldBypass && prev.hash && sessionKey === prev.hash) continue;

            const payload = metricsReader.parseConversationMetrics(cid, endpoint.conversationsDir, {
              lsLogFile: endpoint.lsLogFile,
              lsSig,
              bypassCache: shouldBypass
            });
            if (!payload || payload.transientError) {
              if (force && payload?.cachedPayload) {
                await send('Runtime.evaluate', {
                  expression: `(window.__ag_last_daemon_hb = Date.now(), typeof window.__ag_render_metrics === 'function' ? window.__ag_render_metrics(${JSON.stringify(payload.cachedPayload)}) : { applied: false })`,
                  returnByValue: true
                });
              }
              pushedSessions.set(cid, {
                hash: '',
                dataSig: prev.dataSig || '',
                pendingActive: true,
                pushedAtMs: prev.pushedAtMs || 0
              });
              continue;
            }

            const nextDataSig = String(payload.dataSig || payload.sig || sessionKey);
            const nextPendingActive = Boolean(
              payload.stats &&
                (payload.stats.generatingPending || payload.stats.compactingNow || payload.stats.pendingRetrying)
            );
            if (!force && prev.hash && nextDataSig === prev.dataSig && sessionKey === prev.hash) {
              pushedSessions.set(cid, {
                hash: sessionKey,
                dataSig: nextDataSig,
                pendingActive: nextPendingActive,
                pushedAtMs: prev.pushedAtMs || Date.now()
              });
              continue;
            }

            const renderRes = await send('Runtime.evaluate', {
              expression: `(window.__ag_last_daemon_hb = Date.now(), typeof window.__ag_render_metrics === 'function' ? window.__ag_render_metrics(${JSON.stringify(payload)}) : { applied: false, reason: 'missing_handler' })`,
              returnByValue: true
            });
            if (shouldAcceptMetricsDelivery(renderRes)) {
              pushedSessions.set(cid, {
                hash: sessionKey,
                dataSig: nextDataSig,
                pendingActive: nextPendingActive,
                pushedAtMs: Date.now()
              });
            } else {
              pushedSessions.set(cid, {
                hash: '',
                dataSig: prev.dataSig || '',
                pendingActive: nextPendingActive || prev.pendingActive,
                pushedAtMs: prev.pushedAtMs || 0
              });
            }
          }
        };

        const syncMetricsForSession = async (opts = false) => {
          const normalized =
            typeof opts === 'boolean'
              ? { force: opts, bypassCache: opts, refreshWatched: opts }
              : {
                  force: Boolean(opts?.force),
                  bypassCache: Boolean(opts?.bypassCache || opts?.force),
                  refreshWatched: Boolean(opts?.refreshWatched || opts?.force)
                };
          if (metricsSyncInFlight) {
            metricsSyncPending = true;
            if (normalized.force) metricsSyncPendingForce = true;
            if (normalized.bypassCache) metricsSyncPendingBypass = true;
            if (normalized.refreshWatched) metricsSyncPendingRefreshWatched = true;
            return;
          }
          metricsSyncInFlight = true;
          let curOpts = normalized;
          try {
            while (true) {
              await runSyncMetricsOnce(curOpts);
              if (!metricsSyncPending) break;
              curOpts = {
                force: metricsSyncPendingForce,
                bypassCache: metricsSyncPendingBypass,
                refreshWatched: metricsSyncPendingRefreshWatched
              };
              metricsSyncPending = false;
              metricsSyncPendingForce = false;
              metricsSyncPendingBypass = false;
              metricsSyncPendingRefreshWatched = false;
            }
          } finally {
            metricsSyncInFlight = false;
          }
        };

        const checkAndInject = async () => {
          if (!hostConfirmed || !checkLockOwnership()) return;
          try {
            const { activeConfig, cachedPatchVersion } = bundleCtrl.getState();
            const checkRes = await send('Runtime.evaluate', {
              expression:
                '((window.__ag_last_daemon_hb = Date.now()), window.__ag_refresh_wait_ui && window.__ag_refresh_wait_ui(), ({ ok: window.__ag_patch_version === ' +
                JSON.stringify(cachedPatchVersion) +
                ' && (' +
                JSON.stringify(!activeConfig.enabled) +
                ' || (window.__ag_body_ready === true && !!document.getElementById("ag-enhancer-style"))), watched: typeof window.__ag_get_watched_cascade_ids === "function" ? window.__ag_get_watched_cascade_ids() : null }))',
              returnByValue: true
            });
            const val = checkRes?.result?.result?.value;
            if (!val || val.ok !== true) {
              await inject();
              await syncMetricsForSession({ force: true, bypassCache: true, refreshWatched: true });
              return;
            }
            if (!isSwarmIframe && Array.isArray(val.watched)) {
              const nextIds = parseCascadeIdList(val.watched);
              const changed =
                nextIds.length !== activeCascadeIds.length ||
                nextIds.some((id, idx) => id !== activeCascadeIds[idx]);
              if (changed) {
                activeCascadeIds = nextIds;
                for (const existingCid of [...pushedSessions.keys()]) {
                  if (!activeCascadeIds.includes(existingCid)) {
                    pushedSessions.delete(existingCid);
                  }
                }
                if (activeCascadeIds.length > 0) {
                  await syncMetricsForSession({ force: true, bypassCache: true, refreshWatched: false });
                }
              }
            }
          } catch {}
        };

        let initialAttachDone = false;
        let navDebounceTimer = null;

        ws.addEventListener('open', async () => {
          await send('Page.enable');
          await send('Runtime.enable');

          const { isHost, timedOut } = await verifyHostTarget();
          if (!isHost) {
            const origin = getTargetOriginKey(currentTargetUrl);
            skippedNonHostTargets.set(
              target.id,
              getNextSkippedTargetEntry(skippedNonHostTargets.get(target.id), {
                origin,
                nowMs: Date.now(),
                timedOut
              })
            );
            try {
              ws.close();
            } catch {}
            clearTimeout(attachTimeout);
            finishAttach(false);
            return;
          }
          skippedNonHostTargets.delete(target.id);
          hostConfirmed = true;
          const entryRef = attachedTargets.get(target.id);
          if (entryRef) entryRef.hostConfirmed = true;
          hadAttachedTarget = true;
          fastWatchUntilMs = 0;
          if (!isSwarmIframe && typeof cdpRelaunchCtrl.markCdpAttached === 'function') {
            cdpRelaunchCtrl.markCdpAttached(endpoint.channel);
          }

          console.log(
            `[Daemon] Attached ${isSwarmIframe ? 'swarm iframe' : 'target'}: ${target.id} (${target.title || 'Untitled'}) [${endpoint.channel}]`
          );
          if (!isSwarmIframe) {
            await send('Runtime.addBinding', { name: '__agRequestMetrics' });
            await send('Runtime.addBinding', { name: '__agRequestPromptSuggestion' });
            await send('Runtime.addBinding', { name: '__agGetSettingsState' });
            await send('Runtime.addBinding', { name: '__agUpdateSettings' });
            await send('Runtime.addBinding', { name: '__agOpenInAction' });
            await send('Runtime.addBinding', { name: '__agCheckPluginUpdate' });
            await send('Runtime.addBinding', { name: '__agApplyPluginUpdate' });
          }
          await updateNewDocScript();
          const ok = await inject();
          await syncMetricsForSession(true);
          initialAttachDone = true;
          clearTimeout(attachTimeout);
          finishAttach(ok);
        });

        ws.addEventListener('message', (event) => {
          try {
            const msg = JSON.parse(String(event.data));
            if (msg.id && pendingCallbacks.has(msg.id)) {
              const cb = pendingCallbacks.get(msg.id);
              pendingCallbacks.delete(msg.id);
              cb(msg);
              return;
            }
            if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__agRequestMetrics') {
              const req = parseMetricsRequestPayload(msg.params.payload);
              activeCascadeIds = req.cids;
              for (const existingCid of [...pushedSessions.keys()]) {
                if (!activeCascadeIds.includes(existingCid)) {
                  pushedSessions.delete(existingCid);
                }
              }
              if (activeCascadeIds.length > 0) {
                if (req.force) {
                  for (const cid of activeCascadeIds) {
                    const prev = pushedSessions.get(cid);
                    if (prev) {
                      pushedSessions.set(cid, {
                        hash: '',
                        dataSig: prev.dataSig || '',
                        pendingActive: prev.pendingActive,
                        pushedAtMs: prev.pushedAtMs || 0
                      });
                    }
                  }
                }
                void syncMetricsForSession({
                  force: req.force,
                  bypassCache: req.bypassCache,
                  refreshWatched: false
                });
              }
              return;
            }
            if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__agOpenInAction') {
              const { activeConfig } = bundleCtrl.getState();
              if (
                isSwarmIframe ||
                !hostConfirmed ||
                !openInMod ||
                typeof openInMod.executeOpenAction !== 'function' ||
                !activeConfig.enabled ||
                !activeConfig.modules.openIn
              ) {
                return;
              }
              let payload = null;
              try {
                payload = msg.params.payload ? JSON.parse(String(msg.params.payload)) : null;
              } catch {}
              if (!payload) return;
              void (async () => {
                try {
                  const res = await openInMod.executeOpenAction(payload, activeConfig.openIn);
                  if (!res.ok) {
                    console.warn(`[Daemon] Open-In action failed (${payload.targetId || '?'}):`, res.error);
                  }
                } catch (err) {
                  console.warn('[Daemon] Open-In action error:', err?.message || err);
                }
              })();
              return;
            }
            if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__agRequestPromptSuggestion') {
              const { activeConfig } = bundleCtrl.getState();
              if (
                isSwarmIframe ||
                !hostConfirmed ||
                !promptSuggester ||
                !activeConfig.enabled ||
                !activeConfig.modules.promptSuggestions
              ) {
                return;
              }
              let req = {};
              try {
                req = msg.params.payload ? JSON.parse(String(msg.params.payload)) : {};
              } catch {}
              const reqId = String(req?.reqId || '');
              const fingerprint = String(req?.fingerprint || '').trim();
              const lastUser = String(req?.lastUser || '').trim().slice(-600);
              const lastAssistant = String(req?.lastAssistant || '').trim().slice(-1400);
              void (async () => {
                let out;
                try {
                  const suggestion = await promptSuggester.suggest({ fingerprint, lastUser, lastAssistant });
                  out = { ok: true, suggestion };
                } catch (err) {
                  out = { ok: false, suggestion: '', error: err?.message || String(err || 'prompt suggestion failed') };
                }
                if (ws.readyState === WebSocket.OPEN) {
                  const payloadJson = JSON.stringify(out)
                    .replace(/\u2028/g, '\\u2028')
                    .replace(/\u2029/g, '\\u2029');
                  try {
                    await send('Runtime.evaluate', {
                      expression: `if (typeof window.__ag_on_prompt_suggestion === 'function') { window.__ag_on_prompt_suggestion(${JSON.stringify(reqId)}, ${payloadJson}); }`,
                      returnByValue: false
                    });
                  } catch {}
                }
              })();
              return;
            }
            if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__agGetSettingsState') {
              if (isSwarmIframe || !hostConfirmed) return;
              let req = {};
              try {
                req = msg.params.payload ? JSON.parse(String(msg.params.payload)) : {};
              } catch {}
              const reqId = String(req?.reqId || '');
              const includeModels = req?.includeModels !== false;
              const refreshModels = Boolean(req?.refreshModels);
              const forceReload = Boolean(req?.forceReload);
              void (async () => {
                if (forceReload) {
                  try {
                    bundleCtrl.rebuildBundleIfNeeded(true);
                  } catch {}
                  if (promptSuggester && typeof promptSuggester.syncState === 'function') {
                    try {
                      promptSuggester.syncState({ force: true });
                    } catch {}
                  }
                  for (const entry of attachedTargets.values()) {
                    if (!entry.hostConfirmed) continue;
                    try {
                      if (entry.updateNewDocScript) await entry.updateNewDocScript();
                      if (entry.inject) await entry.inject();
                      if (entry.syncMetricsForSession) await entry.syncMetricsForSession(true);
                    } catch {}
                  }
                }
                const { activeConfig, cachedPatchVersion } = bundleCtrl.getState();
                let modelsInfo = null;
                if (includeModels && promptSuggester && typeof promptSuggester.listModels === 'function') {
                  try {
                    modelsInfo = await promptSuggester.listModels({ force: refreshModels });
                  } catch {}
                }
                const agyStatus =
                  promptSuggester && typeof promptSuggester.getStatus === 'function'
                    ? promptSuggester.getStatus()
                    : { available: false, running: false, starting: false, ready: false, warmed: false, activeModel: '' };
                const snapshot = buildSettingsSnapshot(activeConfig);
                const out = {
                  ok: true,
                  version: cachedPatchVersion,
                  config: snapshot.config,
                  openInDetectors: snapshot.openInDetectors,
                  discoveredUiPlugins: snapshot.discoveredUiPlugins,
                  agyStatus,
                  modelsInfo
                };
                if (ws.readyState === WebSocket.OPEN) {
                  const payloadJson = JSON.stringify(out)
                    .replace(/\u2028/g, '\\u2028')
                    .replace(/\u2029/g, '\\u2029');
                  try {
                    await send('Runtime.evaluate', {
                      expression: `if (typeof window.__ag_on_settings_state === 'function') { window.__ag_on_settings_state(${JSON.stringify(reqId)}, ${payloadJson}); }`,
                      returnByValue: false
                    });
                  } catch {}
                }
              })();
              return;
            }
            if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__agUpdateSettings') {
              if (isSwarmIframe || !hostConfirmed) return;
              let req = {};
              try {
                req = msg.params.payload ? JSON.parse(String(msg.params.payload)) : {};
              } catch {}
              const reqId = String(req?.reqId || '');
              const patch = req?.patch && typeof req.patch === 'object' ? req.patch : {};
              void (async () => {
                const writeRes =
                  typeof bundleCtrl.updateUserConfig === 'function'
                    ? bundleCtrl.updateUserConfig(patch)
                    : { ok: false, error: 'updateUserConfig unavailable' };
                if (writeRes.ok) {
                  if (promptSuggester && typeof promptSuggester.syncState === 'function') {
                    promptSuggester.syncState({ force: Boolean(patch?.modules?.promptSuggestions || patch?.promptSuggestionModel) });
                  }
                  for (const entry of attachedTargets.values()) {
                    if (!entry.hostConfirmed) continue;
                    try {
                      if (entry.updateNewDocScript) await entry.updateNewDocScript();
                      if (entry.inject) await entry.inject();
                      if (entry.syncMetricsForSession) await entry.syncMetricsForSession(true);
                    } catch {}
                  }
                }
                const { activeConfig, cachedPatchVersion } = bundleCtrl.getState();
                const agyStatus =
                  promptSuggester && typeof promptSuggester.getStatus === 'function'
                    ? promptSuggester.getStatus()
                    : { available: false, running: false, starting: false, ready: false, warmed: false, activeModel: '' };
                const snapshot = buildSettingsSnapshot(activeConfig);
                const out = {
                  ok: Boolean(writeRes.ok),
                  error: writeRes.error || '',
                  version: cachedPatchVersion,
                  config: snapshot.config,
                  openInDetectors: snapshot.openInDetectors,
                  discoveredUiPlugins: snapshot.discoveredUiPlugins,
                  agyStatus
                };
                if (ws.readyState === WebSocket.OPEN) {
                  const payloadJson = JSON.stringify(out)
                    .replace(/\u2028/g, '\\u2028')
                    .replace(/\u2029/g, '\\u2029');
                  try {
                    await send('Runtime.evaluate', {
                      expression: `if (typeof window.__ag_on_settings_state === 'function') { window.__ag_on_settings_state(${JSON.stringify(reqId)}, ${payloadJson}); }`,
                      returnByValue: false
                    });
                  } catch {}
                }
              })();
              return;
            }
            if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__agCheckPluginUpdate') {
              if (isSwarmIframe || !hostConfirmed) return;
              let req = {};
              try {
                req = msg.params.payload ? JSON.parse(String(msg.params.payload)) : {};
              } catch {}
              const reqId = String(req?.reqId || '');
              void (async () => {
                let out;
                if (!updaterMod || typeof updaterMod.checkForUpdates !== 'function') {
                  out = { ok: false, error: 'Updater module unavailable' };
                } else {
                  try {
                    const raw = await updaterMod.checkForUpdates({ rootDir: ROOT_DIR });
                    out =
                      typeof updaterMod.stripInternalUpdatePayload === 'function'
                        ? updaterMod.stripInternalUpdatePayload(raw)
                        : raw;
                  } catch (err) {
                    const fmt = typeof updaterMod.formatFetchError === 'function' ? updaterMod.formatFetchError : null;
                    out = { ok: false, error: fmt ? fmt(err, 'Update check failed') : err?.message || String(err || 'Update check failed') };
                  }
                }
                if (ws.readyState === WebSocket.OPEN) {
                  const payloadJson = JSON.stringify(out)
                    .replace(/\u2028/g, '\\u2028')
                    .replace(/\u2029/g, '\\u2029');
                  try {
                    await send('Runtime.evaluate', {
                      expression: `if (typeof window.__ag_on_update_state === 'function') { window.__ag_on_update_state(${JSON.stringify(reqId)}, ${payloadJson}); }`,
                      returnByValue: false
                    });
                  } catch {}
                }
              })();
              return;
            }
            if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__agApplyPluginUpdate') {
              if (isSwarmIframe || !hostConfirmed) return;
              let req = {};
              try {
                req = msg.params.payload ? JSON.parse(String(msg.params.payload)) : {};
              } catch {}
              const reqId = String(req?.reqId || '');
              const force = Boolean(req?.force);
              void (async () => {
                let out;
                if (!updaterMod || typeof updaterMod.applyHotUpdate !== 'function') {
                  out = { ok: false, updated: false, error: 'Updater module unavailable' };
                } else {
                  try {
                    out = await updaterMod.applyHotUpdate({
                      rootDir: ROOT_DIR,
                      force
                    });
                  } catch (err) {
                    const fmt = typeof updaterMod.formatFetchError === 'function' ? updaterMod.formatFetchError : null;
                    out = { ok: false, updated: false, error: fmt ? fmt(err, 'Hot update failed') : err?.message || String(err || 'Hot update failed') };
                  }
                }
                const willRestart = Boolean(out && out.ok && out.updated && typeof onScheduleRestart === 'function');
                if (out && out.ok && out.updated) {
                  out.restarting = willRestart;
                }
                if (ws.readyState === WebSocket.OPEN) {
                  const payloadJson = JSON.stringify(out)
                    .replace(/\u2028/g, '\\u2028')
                    .replace(/\u2029/g, '\\u2029');
                  try {
                    await send('Runtime.evaluate', {
                      expression: `if (typeof window.__ag_on_update_state === 'function') { window.__ag_on_update_state(${JSON.stringify(reqId)}, ${payloadJson}); }`,
                      returnByValue: false
                    });
                  } catch {}
                }
                if (out && out.ok && out.updated) {
                  if (willRestart) {
                    try {
                      onScheduleRestart(out);
                    } catch {}
                  } else {
                    try {
                      bundleCtrl.rebuildBundleIfNeeded(true);
                      for (const entry of attachedTargets.values()) {
                        if (!entry.hostConfirmed) continue;
                        if (entry.updateNewDocScript) await entry.updateNewDocScript();
                        if (entry.inject) await entry.inject();
                        if (entry.syncMetricsForSession) await entry.syncMetricsForSession(true);
                      }
                    } catch {}
                  }
                }
              })();
              return;
            }
            if (!initialAttachDone) return;
            if (msg.method === 'Page.navigatedWithinDocument') {
              if (!isSwarmIframe) {
                if (navDebounceTimer) clearTimeout(navDebounceTimer);
                navDebounceTimer = setTimeout(() => {
                  navDebounceTimer = null;
                  void syncMetricsForSession({ force: true, bypassCache: true, refreshWatched: true });
                }, 120);
              }
              return;
            }
            if (
              msg.method === 'Page.frameNavigated' ||
              msg.method === 'Page.loadEventFired' ||
              msg.method === 'Page.domContentEventFired'
            ) {
              if (!msg.params?.frame || !msg.params.frame.parentId) {
                if (navDebounceTimer) clearTimeout(navDebounceTimer);
                navDebounceTimer = setTimeout(() => {
                  navDebounceTimer = null;
                  checkAndInject();
                }, 120);
              }
            }
          } catch {}
        });

        const closeHandler = () => {
          clearTimeout(attachTimeout);
          if (navDebounceTimer) {
            clearTimeout(navDebounceTimer);
            navDebounceTimer = null;
          }
          for (const [, cb] of pendingCallbacks) cb(null);
          pendingCallbacks.clear();
          const wasAttached = attachedTargets.delete(target.id);
          if (wasAttached && hadAttachedTarget && attachedTargets.size === 0 && !runOnce && !superseded) {
            triggerFastWatch(30000);
          }
          finishAttach(false);
        };
        ws.addEventListener('close', closeHandler);
        ws.addEventListener('error', closeHandler);

        attachedTargets.set(target.id, {
          ws,
          send,
          updateNewDocScript,
          inject,
          checkAndInject,
          syncMetricsForSession,
          hasPendingActiveSession,
          endpoint,
          isSwarmIframe,
          parentId: target.parentId || null,
          hostConfirmed,
          updateTargetUrl: (u) => {
            if (u) currentTargetUrl = u;
          }
        });
      } catch {
        clearTimeout(attachTimeout);
        finishAttach(false);
      }
    });
  }

  async function sync() {
    if (isSyncing) return;
    if (!checkLockOwnership()) return;
    isSyncing = true;
    syncTickCount = (syncTickCount + 1) % 6000;
    try {
      if (syncTickCount % 24 === 1) trimDaemonLogsIfNeeded(runOnce);
      const bundleChanged = bundleCtrl.rebuildBundleIfNeeded();
      if (promptSuggester && typeof promptSuggester.syncState === 'function') {
        promptSuggester.syncState();
      }
      const { activeConfig } = bundleCtrl.getState();
      const shouldHeartbeatCheck = bundleChanged || syncTickCount % 6 === 1;
      const nowMs = Date.now();
      const shouldDiscoverTargets =
        runOnce ||
        bundleChanged ||
        attachedTargets.size === 0 ||
        nowMs - lastTargetDiscoveryMs >= TARGET_DISCOVERY_INTERVAL_MS;

      if (!shouldDiscoverTargets) {
        await Promise.allSettled(
          [...attachedTargets.values()].map(async (entry) => {
            if (!entry.hostConfirmed) return;
            if (shouldHeartbeatCheck && entry.checkAndInject) await entry.checkAndInject();
            if (entry.syncMetricsForSession) await entry.syncMetricsForSession(false);
          })
        );
        return;
      }

      lastTargetDiscoveryMs = nowMs;
      const activeTargetIds = new Set();
      const seenRawTargetIds = new Set();
      const reachableChannels = new Set();
      const pendingPages = [];
      const pendingIframes = [];
      const probedPorts = new Set();

      for (const endpoint of activeConfig.endpoints) {
        const port = readPortFromFile(endpoint.portFile);
        let targets = [];
        if (port && !probedPorts.has(port)) {
          probedPorts.add(port);
          targets = await fetchTargetsFromPort(port);
        }
        if (
          targets.length === 0 &&
          endpoint.channelInstalled !== false &&
          endpoint.fallbackPort &&
          !probedPorts.has(endpoint.fallbackPort) &&
          (runOnce || nowMs >= (fallbackBackoffUntil.get(endpoint.fallbackPort) || 0))
        ) {
          probedPorts.add(endpoint.fallbackPort);
          targets = await fetchTargetsFromPort(endpoint.fallbackPort);
          if (targets.length === 0) {
            fallbackBackoffUntil.set(endpoint.fallbackPort, nowMs + 10000);
          } else {
            fallbackBackoffUntil.delete(endpoint.fallbackPort);
          }
        }
        if (targets.length === 0) continue;
        reachableChannels.add(endpoint.channel);

        for (const t of targets) {
          if (!t?.id) continue;
          seenRawTargetIds.add(t.id);
          targetMetaMap.set(t.id, { type: t.type, parentId: t.parentId || null, channel: endpoint.channel });
          const skipped = skippedNonHostTargets.get(t.id);
          if (
            skipped &&
            (!sharedIsAllowedOrigin(t.url, activeConfig.allowedOrigins) ||
              getTargetOriginKey(t.url) !== skipped.origin)
          ) {
            skippedNonHostTargets.delete(t.id);
          }
        }

        const pages = targets.filter(
          (t) =>
            (t.type === 'page' || (t.type === 'iframe' && String(t.url || '').startsWith('plugin://swarm--'))) &&
            t.webSocketDebuggerUrl &&
            !String(t.url || '').startsWith('devtools://') &&
            sharedIsAllowedOrigin(t.url, activeConfig.allowedOrigins) &&
            !String(t.title || '').includes('Launchpad') &&
            !isSkippedTargetCoolingDown(skippedNonHostTargets.get(t.id), getTargetOriginKey(t.url), nowMs)
        );

        for (const page of pages) {
          activeTargetIds.add(page.id);
          if (page.type === 'iframe') {
            pendingIframes.push({ page, endpoint });
          } else {
            pendingPages.push({ page, endpoint });
          }
        }
      }

      const syncTargetBatch = async (items) => {
        const tasks = [];
        for (const { page, endpoint } of items) {
          if (!attachedTargets.has(page.id)) {
            tasks.push(attachTarget(page, endpoint));
          } else {
            const entry = attachedTargets.get(page.id);
            entry.endpoint = endpoint;
            entry.parentId = page.parentId || entry.parentId || null;
            entry.updateTargetUrl?.(page.url);
            if (entry.hostConfirmed) {
              tasks.push(
                (async () => {
                  if (bundleChanged && entry.updateNewDocScript) {
                    await entry.updateNewDocScript();
                  }
                  if (shouldHeartbeatCheck && entry.checkAndInject) await entry.checkAndInject();
                  if (entry.syncMetricsForSession) await entry.syncMetricsForSession(bundleChanged);
                })()
              );
            }
          }
        }
        if (tasks.length > 0) {
          await Promise.allSettled(tasks);
        }
      };

      await syncTargetBatch(pendingPages);
      await syncTargetBatch(pendingIframes);

      for (const [id, entry] of attachedTargets.entries()) {
        if (!activeTargetIds.has(id)) {
          try {
            entry.ws.close();
          } catch {}
          attachedTargets.delete(id);
        }
      }

      if (pendingPages.length === 0 && attachedTargets.size === 0) {
        const relaunched = cdpRelaunchCtrl.maybeAutoRelaunchColdStartWithoutCdp({
          activeConfig,
          safeMode,
          runOnce,
          rootDir: ROOT_DIR,
          reachableChannels
        });
        if (relaunched) {
          triggerFastWatch(20000);
        }
      }

      if (seenRawTargetIds.size > 0) {
        for (const id of skippedNonHostTargets.keys()) {
          if (!seenRawTargetIds.has(id)) skippedNonHostTargets.delete(id);
        }
        for (const id of targetMetaMap.keys()) {
          if (!seenRawTargetIds.has(id)) targetMetaMap.delete(id);
        }
      } else if (attachedTargets.size === 0) {
        targetMetaMap.clear();
      }
    } finally {
      isSyncing = false;
    }
  }

  function closeAll() {
    if (promptSuggester && typeof promptSuggester.stop === 'function') {
      promptSuggester.stop({ terminateAll: true });
    }
    for (const [, entry] of attachedTargets.entries()) {
      try {
        entry.ws.close();
      } catch {}
    }
    attachedTargets.clear();
  }

  function hasAnyActiveMetricsSession() {
    for (const entry of attachedTargets.values()) {
      if (entry.hostConfirmed && !entry.isSwarmIframe && entry.hasPendingActiveSession?.()) {
        return true;
      }
    }
    return false;
  }

  function getNextSyncDelayMs() {
    if (!runOnce && attachedTargets.size === 0 && Date.now() < fastWatchUntilMs) {
      return FAST_WATCH_INTERVAL_MS;
    }
    if (!runOnce && hasAnyActiveMetricsSession()) {
      return ACTIVE_METRICS_INTERVAL_MS;
    }
    return NORMAL_SYNC_INTERVAL_MS;
  }

  return { sync, closeAll, getNextSyncDelayMs };
}
