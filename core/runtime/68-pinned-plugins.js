/**
 * Part 68: Top-Bar Pinned UI Plugins
 * Mounts user-pinned AUX_PANE UI plugins to the left of [data-testid="titlebar-more-actions"],
 * injects inline Pin/Unpin controls into the native "⋮ → Plugins" submenu, supports Scheme B
 * (flat icon + label) with automatic narrow-window degradation (icon-only → +N overflow),
 * right-click menu, drag-to-reorder, and zero-flash native Aux Pane toggling.
 */
  const AG_PINNED_FALLBACK_ICON_SVG =
    '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6.2 2.8a1.4 1.4 0 1 1 2.8 0h2.4a1 1 0 0 1 1 1v2.4a1.4 1.4 0 1 1 0 2.8v2.4a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V3.8a1 1 0 0 1 1-1h2.4z"/>' +
    '</svg>';

  const AG_PIN_OUTLINE_SVG =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M9.8 2.4l3.8 3.8-1.4 1.4-1.2-.4-2.5 2.5.4 1.8-1.1 1.1-2.4-2.4-2.8 2.8-.6-.6 2.8-2.8-2.4-2.4 1.1-1.1 1.8.4 2.5-2.5-.4-1.2 1.4-1.4z"/>' +
    '</svg>';

  const AG_PIN_FILLED_SVG =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">' +
    '<path d="M9.8 2.2a.7.7 0 0 1 .5.2l3.3 3.3a.7.7 0 0 1 0 1l-1.2 1.2a.7.7 0 0 1-.7.17l-.84-.28-2.06 2.06.34 1.54a.7.7 0 0 1-.19.65l-.95.95a.7.7 0 0 1-1 0L4.8 10.9l-2.3 2.3a.6.6 0 1 1-.85-.85l2.3-2.3-2.1-2.1a.7.7 0 0 1 0-1l.95-.95a.7.7 0 0 1 .65-.19l1.54.34 2.06-2.06-.28-.84a.7.7 0 0 1 .17-.7l1.2-1.2a.7.7 0 0 1 .66-.25z"/>' +
    '</svg>';

  function cleanupPinnedPluginsDom() {
    try {
      if (typeof document === 'undefined') return;
      document.querySelectorAll('.ag-pinned-plugins-bar, .ag-pin-submenu-btn').forEach((el) => {
        if (el && el.parentNode) el.parentNode.removeChild(el);
      });
      for (const id of ['ag-pinned-plugins-tooltip', 'ag-pinned-plugins-ctx', 'ag-pinned-plugins-overflow']) {
        const el = document.getElementById(id);
        if (el && el.parentNode) el.parentNode.removeChild(el);
      }
    } catch {}
  }

  function buildSidecarTabId(sidecarId, viewPath) {
    const cleanId = String(sidecarId || '').trim();
    const rawPath = String(viewPath || '/').trim();
    const cleanPath = rawPath ? (rawPath.startsWith('/') ? rawPath : '/' + rawPath) : '/';
    return 'sidecar__' + cleanId + '__' + cleanPath;
  }

  function togglePinnedId(items, sidecarId) {
    const list = Array.isArray(items) ? items.slice() : [];
    const id = String(sidecarId || '').trim();
    if (!id) return list;
    const idx = list.indexOf(id);
    if (idx >= 0) {
      list.splice(idx, 1);
    } else if (list.length < 16) {
      list.push(id);
    }
    return list;
  }

  function movePinnedIdByDelta(items, sidecarId, delta) {
    const list = Array.isArray(items) ? items.slice() : [];
    const idx = list.indexOf(sidecarId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return list;
    const moved = list.splice(idx, 1)[0];
    list.splice(nextIdx, 0, moved);
    return list;
  }

  function reorderPinnedList(items, fromId, targetId, side) {
    const list = Array.isArray(items) ? items.slice() : [];
    const fromIdx = list.indexOf(fromId);
    const targetIdx = list.indexOf(targetId);
    if (fromIdx < 0 || targetIdx < 0 || fromId === targetId) return list;
    const moved = list.splice(fromIdx, 1)[0];
    let insertIdx = list.indexOf(targetId);
    if (side === 'after') insertIdx += 1;
    list.splice(Math.max(0, Math.min(list.length, insertIdx)), 0, moved);
    return list;
  }

  function estimatePluginLabelButtonWidth(title) {
    const s = String(title || '');
    let px = 0;
    for (let i = 0; i < s.length; i++) {
      px += s.charCodeAt(i) > 127 ? 12.2 : 6.8;
    }
    return Math.min(96, Math.ceil(px)) + 38;
  }

  function computeResponsivePinnedLayout({ items = [], displayMode = 'icon-label', availableWidth = 9999 } = {}) {
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) {
      return { density: displayMode === 'icon' ? 'icon' : 'icon-label', visibleCount: 0, overflowCount: 0 };
    }
    const budget = Number.isFinite(availableWidth) ? Math.max(0, availableWidth) : 9999;
    const gap = 2;
    const sepWidth = 12;

    if (displayMode !== 'icon') {
      let totalLabelW = sepWidth;
      for (let i = 0; i < list.length; i++) {
        const w = Number(list[i] && list[i].measuredLabelWidth) || estimatePluginLabelButtonWidth(list[i] && list[i].title);
        totalLabelW += w + (i > 0 ? gap : 0);
      }
      if (totalLabelW <= budget) {
        return { density: 'icon-label', visibleCount: list.length, overflowCount: 0 };
      }
    }

    const iconW = 28;
    const totalIconW = sepWidth + list.length * iconW + Math.max(0, list.length - 1) * gap;
    if (totalIconW <= budget) {
      return { density: 'icon', visibleCount: list.length, overflowCount: 0 };
    }

    const overflowBtnW = 34;
    const usable = Math.max(0, budget - sepWidth - overflowBtnW - gap);
    const maxVisible = Math.max(0, Math.floor((usable + gap) / (iconW + gap)));
    const visibleCount = Math.min(list.length, maxVisible);
    return {
      density: 'icon',
      visibleCount,
      overflowCount: Math.max(0, list.length - visibleCount)
    };
  }

  function isPluginActiveInState(storeState, cascadeId, sidecarId, viewPath, isV2) {
    if (!storeState || !cascadeId || !sidecarId) return false;
    const v1Pane = storeState.sidePanel && storeState.sidePanel.conversationPanes && storeState.sidePanel.conversationPanes[cascadeId];
    if (!v1Pane || v1Pane.isPaneOpen !== true) return false;
    const targetTabId = buildSidecarTabId(sidecarId, viewPath);
    const activeTabId = isV2
      ? storeState.sidePanelV2 &&
        storeState.sidePanelV2.conversationPanes &&
        storeState.sidePanelV2.conversationPanes[cascadeId] &&
        storeState.sidePanelV2.conversationPanes[cascadeId].activeTabId
      : v1Pane.activeTabId;
    if (!activeTabId) return false;
    if (activeTabId === targetTabId) return true;
    return String(activeTabId).indexOf('sidecar__' + sidecarId + '__') === 0;
  }

  function mergeDiscoveredPlugins(daemonPlugins, liveSidecars) {
    const map = new Map();
    const daemonList = Array.isArray(daemonPlugins) ? daemonPlugins : [];
    for (let i = 0; i < daemonList.length; i++) {
      const p = daemonList[i];
      if (!p || !p.id) continue;
      map.set(p.id, {
        id: String(p.id),
        pluginName: String(p.pluginName || ''),
        title: String(p.title || p.id),
        description: String(p.description || ''),
        viewPath: String(p.viewPath || '/'),
        iconDataUri: String(p.iconDataUri || ''),
        isBuiltin: Boolean(p.isBuiltin),
        baseUrl: '',
        available: false,
        liveFound: false
      });
    }

    const liveList = Array.isArray(liveSidecars) ? liveSidecars : [];
    for (let i = 0; i < liveList.length; i++) {
      const d = liveList[i];
      if (!d || !d.sidecarId) continue;
      const cfg = d.config || {};
      const uiCfg = cfg.uiConfig || cfg.ui_config || null;
      const views = uiCfg && Array.isArray(uiCfg.views) ? uiCfg.views : [];
      let auxView = null;
      for (let j = 0; j < views.length; j++) {
        const v = views[j];
        if (v && (v.entrypoint === 1 || v.entrypoint === 'SIDECAR_UI_ENTRYPOINT_AUX_PANE' || v.entrypoint === 'AUX_PANE')) {
          auxView = v;
          break;
        }
      }
      if (!auxView) continue;
      const id = String(d.sidecarId);
      const existing = map.get(id);
      const rawPath = typeof auxView.path === 'string' && auxView.path.trim() ? auxView.path.trim() : '/';
      const viewPath = rawPath.startsWith('/') ? rawPath : '/' + rawPath;
      const title =
        (typeof auxView.title === 'string' && auxView.title.trim()) ||
        (uiCfg && typeof uiCfg.displayName === 'string' && uiCfg.displayName.trim()) ||
        (typeof cfg.displayName === 'string' && cfg.displayName.trim()) ||
        (existing && existing.title) ||
        id;
      const baseUrl = typeof d.baseUrl === 'string' ? d.baseUrl.trim() : '';
      const userDisabled = d.userConfig && d.userConfig.enabled === false;
      const available = Boolean(baseUrl && !cfg.disabled && !userDisabled);
      map.set(id, {
        id,
        pluginName: (existing && existing.pluginName) || id.split('/')[0] || id,
        title,
        description: String(cfg.description || (existing && existing.description) || ''),
        viewPath,
        iconDataUri: (existing && existing.iconDataUri) || '',
        isBuiltin: Boolean(d.isBundled || (existing && existing.isBuiltin)),
        baseUrl,
        available,
        liveFound: true
      });
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1;
      return a.title.localeCompare(b.title);
    });
  }

  function mountPinnedPlugins() {
    cleanupPinnedPluginsDom();
    if (IS_SWARM_PLUGIN_FRAME || !ENABLED || !MODULES.pinnedPlugins) {
      window.__agPinnedPluginsHelpers = {
        buildSidecarTabId,
        togglePinnedId,
        movePinnedIdByDelta,
        reorderPinnedList,
        computeResponsivePinnedLayout,
        isPluginActiveInState,
        mergeDiscoveredPlugins,
        getDiscoveredUiPlugins: () =>
          mergeDiscoveredPlugins(Array.isArray(boot.discoveredUiPlugins) ? boot.discoveredUiPlugins : [], [])
      };
      return;
    }
    if (typeof document === 'undefined' || !document.body) return;

    (function initPinnedPlugins() {
      let disposed = false;
      const bootPinCfg = boot.pinnedPlugins && typeof boot.pinnedPlugins === 'object' ? boot.pinnedPlugins : {};
      let displayMode = bootPinCfg.displayMode === 'icon' ? 'icon' : 'icon-label';
      let pinnedIds = Array.isArray(bootPinCfg.items) ? bootPinCfg.items.filter((x) => typeof x === 'string' && x.trim()) : [];
      const daemonPlugins = Array.isArray(boot.discoveredUiPlugins) ? boot.discoveredUiPlugins : [];
      const capturedIcons = new Map();
      const capturedMenuItems = new Map();

      let cachedRuntimeServices = { store: null, runtimeConfig: null, extensibility: null };
      let unsubStore = null;
      let unsubExt = null;
      let storeSyncRaf = 0;
      let scanTimer = null;
      let activeCtxMenu = null;
      let activeOverflowMenu = null;
      let activeOverflowTrigger = null;
      let tooltipEl = null;
      let dragState = null;
      let justDraggedUntil = 0;
      const barEntries = new Map(); // toolbarEl -> { barEl, ro, layoutSig, lastAvailW }

      function isZhUi() {
        return MODULES.i18n !== false;
      }

      function getStrings() {
        if (isZhUi()) {
          return {
            pinToTopbar: '固定到顶部栏',
            unpinFromTopbar: '从顶部栏取消固定',
            openPrefix: '打开 ',
            closePrefix: '收起 ',
            moveLeft: '向左移动',
            moveRight: '向右移动',
            unpin: '取消固定',
            overflowHeader: '已收纳的固定插件',
            offlineHint: '（未运行）',
            activeHint: '（点击收起）'
          };
        }
        return {
          pinToTopbar: 'Pin to top bar',
          unpinFromTopbar: 'Unpin from top bar',
          openPrefix: 'Open ',
          closePrefix: 'Close ',
          moveLeft: 'Move Left',
          moveRight: 'Move Right',
          unpin: 'Unpin',
          overflowHeader: 'Pinned Plugins',
          offlineHint: ' (Not running)',
          activeHint: ' (Click to close)'
        };
      }

      function resolveAntigravityContexts(anchorEl) {
        if (cachedRuntimeServices.store && cachedRuntimeServices.extensibility) {
          return cachedRuntimeServices;
        }
        try {
          const candidates = [];
          if (anchorEl) candidates.push(anchorEl);
          const moreBtn = document.querySelector('[data-testid="titlebar-more-actions"]');
          if (moreBtn && !candidates.includes(moreBtn)) candidates.push(moreBtn);
          const rootEl = document.getElementById('root');
          if (rootEl && rootEl.firstElementChild && !candidates.includes(rootEl.firstElementChild)) {
            candidates.push(rootEl.firstElementChild);
          }

          let store = cachedRuntimeServices.store;
          let runtimeConfig = cachedRuntimeServices.runtimeConfig;
          let extensibility = cachedRuntimeServices.extensibility;

          for (let r = 0; r < candidates.length && (!store || !extensibility); r++) {
            const el = candidates[r];
            if (!el) continue;
            const fk = Object.keys(el).find(
              (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
            );
            let cur = fk ? el[fk] : null;
            for (let i = 0; i < 200 && cur && (!store || !extensibility); i++, cur = cur.return) {
              const val = cur.memoizedProps && cur.memoizedProps.value;
              if (!val || typeof val !== 'object') continue;
              if (!store && val.store && typeof val.store.getState === 'function' && typeof val.store.dispatch === 'function') {
                store = val.store;
              }
              if (!runtimeConfig && typeof val.get === 'function' && val.runtimeEnvironment) {
                runtimeConfig = val;
                try {
                  const ext = val.get('extensibility');
                  if (ext && typeof ext === 'object') extensibility = ext;
                } catch {}
              }
            }
          }

          cachedRuntimeServices = { store, runtimeConfig, extensibility };
          ensureSubscriptions();
        } catch {}
        return cachedRuntimeServices;
      }

      function ensureSubscriptions() {
        const { store, extensibility } = cachedRuntimeServices;
        if (store && typeof store.subscribe === 'function' && !unsubStore) {
          try {
            unsubStore = store.subscribe(() => {
              if (disposed || storeSyncRaf) return;
              const sched = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
              storeSyncRaf = sched(() => {
                storeSyncRaf = 0;
                if (!disposed) syncActiveStatesOnAllBars();
              });
            });
          } catch {}
        }
        if (extensibility && extensibility.provider && typeof extensibility.provider.onDidChange === 'function' && !unsubExt) {
          try {
            const sub = extensibility.provider.onDidChange(() => {
              if (!disposed) renderAllBars();
            });
            if (typeof sub === 'function') {
              unsubExt = sub;
            } else if (sub && typeof sub.dispose === 'function') {
              unsubExt = () => sub.dispose();
            }
          } catch {}
        }
      }

      function isAuxPaneV2() {
        try {
          const { runtimeConfig } = resolveAntigravityContexts(null);
          if (runtimeConfig && typeof runtimeConfig.get === 'function') {
            const cfg = runtimeConfig.get('auxPaneComponent');
            if (cfg && typeof cfg.redesignEnabled === 'boolean') return cfg.redesignEnabled;
          }
        } catch {}
        return true;
      }

      function getLiveSidecarList() {
        try {
          const { extensibility } = resolveAntigravityContexts(null);
          if (extensibility && extensibility.provider && typeof extensibility.provider.getState === 'function') {
            const list = extensibility.provider.getState();
            if (Array.isArray(list)) return list;
          }
        } catch {}
        return [];
      }

      function getMergedPlugins() {
        const live = getLiveSidecarList();
        const merged = mergeDiscoveredPlugins(daemonPlugins, live);
        for (let i = 0; i < merged.length; i++) {
          const p = merged[i];
          if (!p.iconDataUri && capturedIcons.has(p.id)) {
            p.iconDataUri = capturedIcons.get(p.id);
          }
        }
        return merged;
      }

      function findPluginMeta(sidecarId) {
        const all = getMergedPlugins();
        for (let i = 0; i < all.length; i++) {
          if (all[i].id === sidecarId) return all[i];
        }
        const captured = capturedMenuItems.get(sidecarId);
        return {
          id: sidecarId,
          pluginName: String(sidecarId).split('/')[0] || sidecarId,
          title: (captured && captured.title) || sidecarId,
          description: '',
          viewPath: '/',
          iconDataUri: capturedIcons.get(sidecarId) || '',
          isBuiltin: false,
          baseUrl: '',
          available: Boolean(captured),
          liveFound: false
        };
      }

      function resolveCascadeIdForToolbar(toolbarEl) {
        try {
          const moreBtn = toolbarEl ? toolbarEl.querySelector('[data-testid="titlebar-more-actions"]') : null;
          if (moreBtn) {
            const fk = Object.keys(moreBtn).find(
              (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
            );
            let f = fk ? moreBtn[fk] : null;
            for (let i = 0; i < 25 && f; i++, f = f.return) {
              const cid = f.memoizedProps && f.memoizedProps.cascadeId;
              if (typeof cid === 'string' && cid.trim()) return cid.trim();
            }
          }
          const { store } = resolveAntigravityContexts(toolbarEl);
          if (store && typeof store.getState === 'function') {
            const st = store.getState();
            const convCid = st && st.conversation && st.conversation.convoState && st.conversation.convoState.cascadeId;
            if (typeof convCid === 'string' && convCid.trim()) return convCid.trim();
          }
          if (typeof window.__ag_watched_cascade_id === 'string' && window.__ag_watched_cascade_id.trim()) {
            return window.__ag_watched_cascade_id.trim();
          }
          const m = String((window.location && window.location.pathname) || '').match(/\/c\/([0-9a-f-]{36})/i);
          if (m && m[1]) return m[1];
        } catch {}
        return '';
      }

      function persistPinnedConfig(nextIds, nextMode) {
        pinnedIds = Array.isArray(nextIds) ? nextIds.slice() : [];
        if (nextMode === 'icon' || nextMode === 'icon-label') displayMode = nextMode;
        if (boot.pinnedPlugins && typeof boot.pinnedPlugins === 'object') {
          boot.pinnedPlugins.items = pinnedIds.slice();
          boot.pinnedPlugins.displayMode = displayMode;
        }
        renderAllBars();
        syncAllSubmenuPinButtons();

        try {
          const updateFn = window.__agUpdateSettings;
          if (typeof updateFn === 'function') {
            const reqId = 'pin-' + Date.now() + '-' + Math.floor(Math.random() * 1e4);
            updateFn(
              JSON.stringify({
                reqId,
                patch: {
                  pinnedPlugins: {
                    displayMode,
                    items: pinnedIds.slice()
                  }
                }
              })
            );
          }
        } catch {}
      }

      function tryFallbackMenuTrigger(sidecarId, toolbarEl) {
        try {
          const moreBtn =
            (toolbarEl && toolbarEl.querySelector('[data-testid="titlebar-more-actions"]')) ||
            document.querySelector('[data-testid="titlebar-more-actions"]');
          if (!moreBtn) return false;
          moreBtn.click();
          setTimeout(() => {
            const subTrigger = document.querySelector('[data-testid="plugins-submenu-trigger"]');
            if (!subTrigger) return;
            subTrigger.dispatchEvent(new MouseEvent('pointerenter', { bubbles: true }));
            subTrigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
            subTrigger.click();
            setTimeout(() => {
              const targetItem = document.querySelector(
                '[data-testid="plugins-submenu-item"][data-sidecar-id="' + sidecarId.replace(/"/g, '\\"') + '"]'
              );
              if (targetItem) targetItem.click();
            }, 90);
          }, 90);
          return true;
        } catch {
          return false;
        }
      }

      function togglePluginAuxPane(sidecarId, toolbarEl) {
        const meta = findPluginMeta(sidecarId);
        const { store, extensibility } = resolveAntigravityContexts(toolbarEl);
        const cascadeId = resolveCascadeIdForToolbar(toolbarEl);

        if (store && typeof store.getState === 'function' && typeof store.dispatch === 'function' && cascadeId) {
          const isV2 = isAuxPaneV2();
          const st = store.getState();
          const panelScope = { kind: 'cascadeId', cascadeId };
          const tabId = buildSidecarTabId(sidecarId, meta.viewPath);

          if (isPluginActiveInState(st, cascadeId, sidecarId, meta.viewPath, isV2)) {
            try {
              store.dispatch({
                type: 'sidePanel/setSidePanelOpen',
                payload: { panelScope, isOpen: false }
              });
              syncActiveStatesOnAllBars();
              return true;
            } catch {}
          }

          if (meta.baseUrl && extensibility && typeof extensibility.resolveSidecarUrl === 'function') {
            try {
              const url = extensibility.resolveSidecarUrl(meta.baseUrl, meta.viewPath);
              if (url) {
                const content = {
                  type: 'sidecarView',
                  sidecarView: {
                    sidecarId,
                    path: meta.viewPath,
                    url,
                    title: meta.title
                  }
                };
                if (isV2) {
                  store.dispatch({
                    type: 'sidePanelV2/setContent',
                    payload: {
                      panelScope,
                      content,
                      tabId,
                      keepOpen: undefined,
                      background: false,
                      deferActivation: false
                    }
                  });
                } else {
                  store.dispatch({
                    type: 'sidePanel/setContent',
                    payload: {
                      panelScope,
                      content,
                      tabId,
                      keepOpen: undefined,
                      background: false
                    }
                  });
                }
                store.dispatch({
                  type: 'sidePanel/setSidePanelOpen',
                  payload: { panelScope, isOpen: true }
                });
                syncActiveStatesOnAllBars();
                return true;
              }
            } catch {}
          }
        }

        return tryFallbackMenuTrigger(sidecarId, toolbarEl);
      }

      function hideTooltip() {
        if (tooltipEl) {
          tooltipEl.setAttribute('data-visible', 'false');
        }
      }

      function showTooltip(anchorBtn, text) {
        if (!anchorBtn || !text || !document.body) return;
        if (!tooltipEl || !tooltipEl.isConnected) {
          tooltipEl = document.getElementById('ag-pinned-plugins-tooltip');
          if (!tooltipEl) {
            tooltipEl = document.createElement('div');
            tooltipEl.id = 'ag-pinned-plugins-tooltip';
            tooltipEl.setAttribute('role', 'tooltip');
            document.body.appendChild(tooltipEl);
          }
        }
        tooltipEl.textContent = text;
        tooltipEl.style.left = '0px';
        tooltipEl.style.top = '0px';
        tooltipEl.setAttribute('data-visible', 'true');
        try {
          const r = anchorBtn.getBoundingClientRect();
          const tr = tooltipEl.getBoundingClientRect();
          const vw = window.innerWidth || 1000;
          const left = Math.max(8, Math.min(vw - tr.width - 8, r.left + r.width / 2 - tr.width / 2));
          const top = Math.max(8, r.bottom + 6);
          tooltipEl.style.left = Math.round(left) + 'px';
          tooltipEl.style.top = Math.round(top) + 'px';
        } catch {}
      }

      function closePopovers() {
        if (activeCtxMenu && activeCtxMenu.parentNode) {
          activeCtxMenu.parentNode.removeChild(activeCtxMenu);
        }
        activeCtxMenu = null;
        if (activeOverflowMenu && activeOverflowMenu.parentNode) {
          activeOverflowMenu.parentNode.removeChild(activeOverflowMenu);
        }
        activeOverflowMenu = null;
        if (activeOverflowTrigger) {
          activeOverflowTrigger.setAttribute('aria-expanded', 'false');
          activeOverflowTrigger = null;
        }
      }

      function renderIconElement(meta) {
        const span = document.createElement('span');
        span.className = 'ag-pinned-btn-ico';
        if (meta && meta.iconDataUri) {
          const img = document.createElement('img');
          img.src = meta.iconDataUri;
          img.alt = '';
          img.draggable = false;
          span.appendChild(img);
        } else {
          span.innerHTML = AG_PINNED_FALLBACK_ICON_SVG;
        }
        return span;
      }

      function openContextMenu(clientX, clientY, sidecarId, toolbarEl) {
        closePopovers();
        hideTooltip();
        if (!document.body) return;

        const s = getStrings();
        const meta = findPluginMeta(sidecarId);
        const idx = pinnedIds.indexOf(sidecarId);
        const { store } = resolveAntigravityContexts(toolbarEl);
        const cid = resolveCascadeIdForToolbar(toolbarEl);
        const isActive = store && cid ? isPluginActiveInState(store.getState(), cid, sidecarId, meta.viewPath, isAuxPaneV2()) : false;

        const menu = document.createElement('div');
        menu.id = 'ag-pinned-plugins-ctx';
        menu.setAttribute('role', 'menu');

        const addItem = (label, onClick, opts = {}) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ag-pinned-menu-item';
          btn.setAttribute('role', 'menuitem');
          btn.textContent = label;
          if (opts.disabled) btn.disabled = true;
          if (opts.danger) btn.setAttribute('data-danger', 'true');
          btn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            closePopovers();
            onClick();
          });
          menu.appendChild(btn);
        };
        const addSep = () => {
          const sep = document.createElement('div');
          sep.className = 'ag-pinned-menu-sep';
          menu.appendChild(sep);
        };

        addItem((isActive ? s.closePrefix : s.openPrefix) + meta.title, () => togglePluginAuxPane(sidecarId, toolbarEl));
        addSep();
        addItem(s.moveLeft, () => persistPinnedConfig(movePinnedIdByDelta(pinnedIds, sidecarId, -1)), {
          disabled: idx <= 0
        });
        addItem(s.moveRight, () => persistPinnedConfig(movePinnedIdByDelta(pinnedIds, sidecarId, 1)), {
          disabled: idx < 0 || idx >= pinnedIds.length - 1
        });
        addSep();
        addItem(s.unpin, () => persistPinnedConfig(togglePinnedId(pinnedIds, sidecarId)), { danger: true });

        menu.style.visibility = 'hidden';
        menu.style.left = '0px';
        menu.style.top = '0px';
        document.body.appendChild(menu);

        try {
          const r = menu.getBoundingClientRect();
          const maxX = Math.max(8, (window.innerWidth || 800) - r.width - 8);
          const maxY = Math.max(8, (window.innerHeight || 600) - r.height - 8);
          menu.style.left = Math.round(Math.min(Math.max(8, clientX), maxX)) + 'px';
          menu.style.top = Math.round(Math.min(Math.max(8, clientY), maxY)) + 'px';
        } catch {}
        menu.style.visibility = 'visible';
        activeCtxMenu = menu;
      }

      function openOverflowMenu(triggerBtn, hiddenMetas, toolbarEl) {
        if (activeOverflowTrigger === triggerBtn && activeOverflowMenu) {
          closePopovers();
          return;
        }
        closePopovers();
        hideTooltip();
        if (!document.body || !hiddenMetas || hiddenMetas.length === 0) return;

        const s = getStrings();
        const { store } = resolveAntigravityContexts(toolbarEl);
        const cid = resolveCascadeIdForToolbar(toolbarEl);
        const isV2 = isAuxPaneV2();

        const pop = document.createElement('div');
        pop.id = 'ag-pinned-plugins-overflow';
        pop.setAttribute('role', 'menu');

        const hdr = document.createElement('div');
        hdr.className = 'ag-pinned-overflow-hdr';
        hdr.textContent = s.overflowHeader;
        pop.appendChild(hdr);

        for (let i = 0; i < hiddenMetas.length; i++) {
          const meta = hiddenMetas[i];
          const isActive =
            store && cid ? isPluginActiveInState(store.getState(), cid, meta.id, meta.viewPath, isV2) : false;
          const itemBtn = document.createElement('button');
          itemBtn.type = 'button';
          itemBtn.className = 'ag-pinned-menu-item';
          itemBtn.setAttribute('role', 'menuitem');

          const ico = document.createElement('span');
          ico.className = 'ag-pinned-menu-ico';
          if (meta.iconDataUri) {
            const img = document.createElement('img');
            img.src = meta.iconDataUri;
            img.alt = '';
            ico.appendChild(img);
          } else {
            ico.innerHTML = AG_PINNED_FALLBACK_ICON_SVG;
          }
          const lbl = document.createElement('span');
          lbl.className = 'ag-pinned-menu-label';
          lbl.textContent = meta.title;
          itemBtn.appendChild(ico);
          itemBtn.appendChild(lbl);
          if (isActive) {
            const dot = document.createElement('span');
            dot.className = 'ag-pinned-active-dot';
            itemBtn.appendChild(dot);
          }
          itemBtn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            closePopovers();
            togglePluginAuxPane(meta.id, toolbarEl);
          });
          itemBtn.addEventListener('contextmenu', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            openContextMenu(ev.clientX, ev.clientY, meta.id, toolbarEl);
          });
          pop.appendChild(itemBtn);
        }

        pop.style.visibility = 'hidden';
        pop.style.left = '0px';
        pop.style.top = '0px';
        document.body.appendChild(pop);

        try {
          const tr = triggerBtn.getBoundingClientRect();
          const pr = pop.getBoundingClientRect();
          const vw = window.innerWidth || 800;
          const left = Math.max(8, Math.min(vw - pr.width - 8, tr.right - pr.width));
          const top = Math.max(8, tr.bottom + 6);
          pop.style.left = Math.round(left) + 'px';
          pop.style.top = Math.round(top) + 'px';
        } catch {}
        pop.style.visibility = 'visible';
        triggerBtn.setAttribute('aria-expanded', 'true');
        activeOverflowMenu = pop;
        activeOverflowTrigger = triggerBtn;
      }

      function clearDropIndicators(barEl) {
        if (!barEl) return;
        barEl.querySelectorAll('.ag-pinned-btn').forEach((b) => {
          b.removeAttribute('data-dragging');
          b.removeAttribute('data-drop-side');
        });
      }

      function attachDragReorder(btn, sidecarId, barEl) {
        btn.addEventListener('pointerdown', (ev) => {
          if (ev.button !== 0 || pinnedIds.length < 2) return;
          dragState = {
            sidecarId,
            barEl,
            btn,
            startX: ev.clientX,
            active: false,
            targetId: null,
            dropSide: 'before'
          };
        });
      }

      function onDocumentPointerMove(ev) {
        if (!dragState) return;
        if (!dragState.active) {
          if (Math.abs(ev.clientX - dragState.startX) < 6) return;
          dragState.active = true;
          hideTooltip();
          closePopovers();
          dragState.btn.setAttribute('data-dragging', 'true');
        }
        const btns = Array.from(dragState.barEl.querySelectorAll('.ag-pinned-btn:not([hidden])'));
        let bestBtn = null;
        let bestSide = 'before';
        for (let i = 0; i < btns.length; i++) {
          const b = btns[i];
          const id = b.getAttribute('data-pinned-id');
          if (id === dragState.sidecarId) continue;
          const r = b.getBoundingClientRect();
          if (ev.clientX >= r.left - 6 && ev.clientX <= r.right + 6) {
            bestBtn = b;
            bestSide = ev.clientX < r.left + r.width / 2 ? 'before' : 'after';
            break;
          }
        }
        btns.forEach((b) => b.removeAttribute('data-drop-side'));
        if (bestBtn) {
          bestBtn.setAttribute('data-drop-side', bestSide);
          dragState.targetId = bestBtn.getAttribute('data-pinned-id');
          dragState.dropSide = bestSide;
        } else {
          dragState.targetId = null;
        }
      }

      function onDocumentPointerUp() {
        if (!dragState) return;
        const st = dragState;
        dragState = null;
        clearDropIndicators(st.barEl);
        if (st.active) {
          justDraggedUntil = Date.now() + 260;
          if (st.targetId && st.targetId !== st.sidecarId) {
            const next = reorderPinnedList(pinnedIds, st.sidecarId, st.targetId, st.dropSide);
            persistPinnedConfig(next);
          }
        }
      }

      function applyResponsiveLayoutForBar(toolbarEl, entry) {
        if (!toolbarEl || !entry || !entry.barEl) return;
        const barEl = entry.barEl;
        const metas = entry.metas || [];
        if (metas.length === 0) {
          barEl.hidden = true;
          return;
        }
        barEl.hidden = false;

        let availableWidth = 9999;
        try {
          const titlebarRow = toolbarEl.parentElement;
          if (titlebarRow && titlebarRow.clientWidth > 0) {
            const rowW = titlebarRow.clientWidth;
            const leftEl = titlebarRow.firstElementChild !== toolbarEl ? titlebarRow.firstElementChild : null;
            const leftNatural = leftEl ? Math.min(leftEl.scrollWidth || 0, Math.max(120, Math.floor(rowW * 0.42))) : 0;
            const nativeRight = 112;
            availableWidth = Math.max(0, rowW - leftNatural - nativeRight - 16);
          }
        } catch {}

        const layout = computeResponsivePinnedLayout({
          items: metas,
          displayMode,
          availableWidth
        });

        barEl.setAttribute('data-density', layout.density);
        const btns = barEl.querySelectorAll('.ag-pinned-btn');
        const hiddenMetas = [];
        for (let i = 0; i < btns.length; i++) {
          const hide = i >= layout.visibleCount;
          btns[i].hidden = hide;
          if (hide && metas[i]) hiddenMetas.push(metas[i]);
        }

        const overflowBtn = barEl.querySelector('.ag-pinned-overflow-btn');
        if (overflowBtn) {
          if (hiddenMetas.length > 0) {
            overflowBtn.hidden = false;
            overflowBtn.textContent = '+' + hiddenMetas.length;
            overflowBtn.__agHiddenMetas = hiddenMetas;
          } else {
            overflowBtn.hidden = true;
            overflowBtn.__agHiddenMetas = [];
            if (activeOverflowTrigger === overflowBtn) closePopovers();
          }
        }
      }

      function renderSingleBar(toolbarEl, entry) {
        const barEl = entry.barEl;
        const metas = pinnedIds.map((id) => findPluginMeta(id));
        entry.metas = metas;

        barEl.innerHTML = '';
        if (metas.length === 0) {
          barEl.hidden = true;
          return;
        }
        barEl.hidden = false;

        const { store } = resolveAntigravityContexts(toolbarEl);
        const cid = resolveCascadeIdForToolbar(toolbarEl);
        const isV2 = isAuxPaneV2();
        const st = store && typeof store.getState === 'function' ? store.getState() : null;
        const s = getStrings();

        for (let i = 0; i < metas.length; i++) {
          const meta = metas[i];
          const active = Boolean(st && cid && isPluginActiveInState(st, cid, meta.id, meta.viewPath, isV2));
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ag-pinned-btn';
          btn.setAttribute('data-pinned-id', meta.id);
          btn.setAttribute('data-active', active ? 'true' : 'false');
          btn.setAttribute('data-available', meta.liveFound && !meta.available ? 'false' : 'true');
          btn.setAttribute('aria-pressed', active ? 'true' : 'false');
          btn.setAttribute('aria-label', meta.title);
          btn.setAttribute('data-no-drag', 'true');

          btn.appendChild(renderIconElement(meta));
          const lbl = document.createElement('span');
          lbl.className = 'ag-pinned-btn-label';
          lbl.textContent = meta.title;
          btn.appendChild(lbl);

          btn.addEventListener('click', (ev) => {
            if (Date.now() < justDraggedUntil) return;
            ev.preventDefault();
            ev.stopPropagation();
            closePopovers();
            hideTooltip();
            togglePluginAuxPane(meta.id, toolbarEl);
          });
          btn.addEventListener('contextmenu', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            openContextMenu(ev.clientX, ev.clientY, meta.id, toolbarEl);
          });
          btn.addEventListener('mouseenter', () => {
            if (dragState && dragState.active) return;
            const curActive = btn.getAttribute('data-active') === 'true';
            const isOffline = btn.getAttribute('data-available') === 'false';
            const showTip = barEl.getAttribute('data-density') === 'icon' || curActive || isOffline || meta.title.length > 10;
            if (!showTip) return;
            const suffix = isOffline ? s.offlineHint : curActive ? s.activeHint : '';
            showTooltip(btn, meta.title + suffix);
          });
          btn.addEventListener('mouseleave', hideTooltip);
          attachDragReorder(btn, meta.id, barEl);
          barEl.appendChild(btn);
        }

        const overflowBtn = document.createElement('button');
        overflowBtn.type = 'button';
        overflowBtn.className = 'ag-pinned-overflow-btn';
        overflowBtn.setAttribute('aria-haspopup', 'menu');
        overflowBtn.setAttribute('aria-expanded', 'false');
        overflowBtn.setAttribute('data-no-drag', 'true');
        overflowBtn.hidden = true;
        overflowBtn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          openOverflowMenu(overflowBtn, overflowBtn.__agHiddenMetas || [], toolbarEl);
        });
        barEl.appendChild(overflowBtn);

        const sep = document.createElement('span');
        sep.className = 'ag-pinned-sep';
        sep.setAttribute('aria-hidden', 'true');
        barEl.appendChild(sep);

        applyResponsiveLayoutForBar(toolbarEl, entry);
      }

      function syncActiveStatesOnAllBars() {
        const { store } = resolveAntigravityContexts(null);
        const st = store && typeof store.getState === 'function' ? store.getState() : null;
        if (!st) return;
        const isV2 = isAuxPaneV2();
        for (const [toolbarEl, entry] of barEntries.entries()) {
          if (!toolbarEl.isConnected || !entry.barEl.isConnected) continue;
          const cid = resolveCascadeIdForToolbar(toolbarEl);
          const btns = entry.barEl.querySelectorAll('.ag-pinned-btn');
          for (let i = 0; i < btns.length; i++) {
            const btn = btns[i];
            const id = btn.getAttribute('data-pinned-id');
            const meta = findPluginMeta(id);
            const active = Boolean(cid && isPluginActiveInState(st, cid, id, meta.viewPath, isV2));
            const val = active ? 'true' : 'false';
            if (btn.getAttribute('data-active') !== val) {
              btn.setAttribute('data-active', val);
              btn.setAttribute('aria-pressed', val);
            }
          }
        }
      }

      function renderAllBars() {
        for (const [toolbarEl, entry] of [...barEntries.entries()]) {
          if (!toolbarEl.isConnected) {
            if (entry.ro) {
              try { entry.ro.disconnect(); } catch {}
            }
            barEntries.delete(toolbarEl);
            continue;
          }
          renderSingleBar(toolbarEl, entry);
        }
      }

      function ensureTopBarsMounted() {
        if (disposed || !document.querySelectorAll) return;
        const toolbars = document.querySelectorAll('[data-testid="pane-titlebar-toolbar"]');
        for (let i = 0; i < toolbars.length; i++) {
          const toolbarEl = toolbars[i];
          const moreBtn = toolbarEl.querySelector('[data-testid="titlebar-more-actions"]');
          if (!moreBtn) continue;

          let entry = barEntries.get(toolbarEl);
          if (entry && entry.barEl && entry.barEl.isConnected && entry.barEl.parentNode === toolbarEl) {
            continue;
          }

          if (entry && entry.ro) {
            try { entry.ro.disconnect(); } catch {}
          }

          const existing = toolbarEl.querySelector('.ag-pinned-plugins-bar');
          if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

          const barEl = document.createElement('div');
          barEl.className = 'ag-pinned-plugins-bar';
          barEl.setAttribute('data-no-drag', 'true');
          barEl.setAttribute('role', 'toolbar');
          barEl.setAttribute('aria-label', isZhUi() ? '已固定插件' : 'Pinned plugins');

          // Insert right before the action-group wrapper containing [data-testid="titlebar-more-actions"]
          let insertBeforeNode = moreBtn;
          while (insertBeforeNode && insertBeforeNode.parentElement !== toolbarEl) {
            insertBeforeNode = insertBeforeNode.parentElement;
          }
          if (insertBeforeNode && insertBeforeNode.parentNode === toolbarEl) {
            toolbarEl.insertBefore(barEl, insertBeforeNode);
          } else {
            toolbarEl.insertBefore(barEl, toolbarEl.firstChild);
          }

          let ro = null;
          if (typeof ResizeObserver === 'function' && toolbarEl.parentElement) {
            try {
              ro = new ResizeObserver(() => {
                if (disposed) return;
                const cur = barEntries.get(toolbarEl);
                if (cur) applyResponsiveLayoutForBar(toolbarEl, cur);
              });
              ro.observe(toolbarEl.parentElement);
            } catch {}
          }

          entry = { barEl, ro, metas: [] };
          barEntries.set(toolbarEl, entry);
          resolveAntigravityContexts(toolbarEl);
          renderSingleBar(toolbarEl, entry);
        }

        // Prune detached toolbars
        for (const [toolbarEl, entry] of [...barEntries.entries()]) {
          if (!toolbarEl.isConnected) {
            if (entry.ro) {
              try { entry.ro.disconnect(); } catch {}
            }
            barEntries.delete(toolbarEl);
          }
        }
      }

      function updateSubmenuPinButtonAppearance(pinBtn, sidecarId) {
        const pinned = pinnedIds.includes(sidecarId);
        const s = getStrings();
        pinBtn.setAttribute('data-pinned', pinned ? 'true' : 'false');
        pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
        pinBtn.setAttribute('aria-label', pinned ? s.unpinFromTopbar : s.pinToTopbar);
        pinBtn.title = pinned ? s.unpinFromTopbar : s.pinToTopbar;
        pinBtn.innerHTML = pinned ? AG_PIN_FILLED_SVG : AG_PIN_OUTLINE_SVG;
      }

      function syncAllSubmenuPinButtons() {
        if (!document.querySelectorAll) return;
        document.querySelectorAll('.ag-pin-submenu-btn[data-ag-pin-id]').forEach((btn) => {
          const id = btn.getAttribute('data-ag-pin-id');
          if (id) updateSubmenuPinButtonAppearance(btn, id);
        });
      }

      function decoratePluginsSubmenuItems() {
        if (disposed || !document.querySelectorAll) return;
        const items = document.querySelectorAll('[data-testid="plugins-submenu-item"][data-sidecar-id]');
        for (let i = 0; i < items.length; i++) {
          const row = items[i];
          const sidecarId = String(row.getAttribute('data-sidecar-id') || '').trim();
          if (!sidecarId) continue;

          // Capture title/icon from live menu item if not yet known
          if (!capturedMenuItems.has(sidecarId)) {
            const labelSpan = row.querySelector('span.truncate');
            const title = (labelSpan && labelSpan.textContent ? labelSpan.textContent.trim() : '') || sidecarId;
            capturedMenuItems.set(sidecarId, { title });
            const img = row.querySelector('img');
            if (img && img.src && !capturedIcons.has(sidecarId)) {
              capturedIcons.set(sidecarId, img.src);
            }
          }

          let pinBtn = row.querySelector('.ag-pin-submenu-btn');
          if (pinBtn) {
            updateSubmenuPinButtonAppearance(pinBtn, sidecarId);
            continue;
          }

          pinBtn = document.createElement('button');
          pinBtn.type = 'button';
          pinBtn.className = 'ag-pin-submenu-btn';
          pinBtn.setAttribute('data-ag-pin-id', sidecarId);
          updateSubmenuPinButtonAppearance(pinBtn, sidecarId);

          const swallow = (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
          };
          pinBtn.addEventListener('pointerdown', swallow, true);
          pinBtn.addEventListener('mousedown', swallow, true);
          pinBtn.addEventListener('pointerup', swallow, true);
          pinBtn.addEventListener('mouseup', swallow, true);
          pinBtn.addEventListener('click', (ev) => {
            swallow(ev);
            persistPinnedConfig(togglePinnedId(pinnedIds, sidecarId));
          });
          pinBtn.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              swallow(ev);
              persistPinnedConfig(togglePinnedId(pinnedIds, sidecarId));
            }
          });

          row.appendChild(pinBtn);
        }
      }

      function scheduleScan() {
        if (disposed || scanTimer) return;
        scanTimer = setTimeout(() => {
          scanTimer = null;
          if (disposed) return;
          ensureTopBarsMounted();
          decoratePluginsSubmenuItems();
        }, 50);
      }

      const observer =
        typeof MutationObserver === 'function'
          ? new MutationObserver((mutations) => {
              if (disposed) return;
              for (let i = 0; i < mutations.length; i++) {
                const added = mutations[i].addedNodes;
                if (!added || added.length === 0) continue;
                for (let j = 0; j < added.length; j++) {
                  const n = added[j];
                  if (!n || n.nodeType !== 1) continue;
                  const tid = n.getAttribute ? n.getAttribute('data-testid') || '' : '';
                  if (
                    tid === 'plugins-submenu-item' ||
                    tid === 'pane-titlebar-toolbar' ||
                    tid === 'titlebar-more-actions' ||
                    (n.querySelector &&
                      n.querySelector(
                        '[data-testid="plugins-submenu-item"], [data-testid="pane-titlebar-toolbar"], [data-testid="titlebar-more-actions"]'
                      ))
                  ) {
                    scheduleScan();
                    return;
                  }
                }
              }
            })
          : null;

      if (observer) {
        try {
          observer.observe(document.body, { childList: true, subtree: true });
        } catch {}
      }

      function onDocumentMouseDown(ev) {
        if (activeCtxMenu && !activeCtxMenu.contains(ev.target)) {
          closePopovers();
        } else if (
          activeOverflowMenu &&
          !activeOverflowMenu.contains(ev.target) &&
          (!activeOverflowTrigger || !activeOverflowTrigger.contains(ev.target))
        ) {
          closePopovers();
        }
      }

      function onDocumentKeyDown(ev) {
        if (ev.key === 'Escape') {
          closePopovers();
          hideTooltip();
        }
      }

      function onWindowBlur() {
        closePopovers();
        hideTooltip();
      }

      document.addEventListener('mousedown', onDocumentMouseDown, true);
      document.addEventListener('keydown', onDocumentKeyDown, true);
      document.addEventListener('pointermove', onDocumentPointerMove, true);
      document.addEventListener('pointerup', onDocumentPointerUp, true);
      window.addEventListener('blur', onWindowBlur);

      window.__agPinnedPluginsHelpers = {
        buildSidecarTabId,
        togglePinnedId,
        movePinnedIdByDelta,
        reorderPinnedList,
        computeResponsivePinnedLayout,
        isPluginActiveInState,
        mergeDiscoveredPlugins,
        getDiscoveredUiPlugins: getMergedPlugins,
        getPinnedIds: () => pinnedIds.slice(),
        getDisplayMode: () => displayMode,
        togglePluginAuxPane
      };

      ensureTopBarsMounted();
      decoratePluginsSubmenuItems();

      if (Array.isArray(window.__ag_cleanup_fns)) {
        window.__ag_cleanup_fns.push(() => {
          disposed = true;
          if (scanTimer) {
            clearTimeout(scanTimer);
            scanTimer = null;
          }
          if (storeSyncRaf && typeof cancelAnimationFrame === 'function') {
            try { cancelAnimationFrame(storeSyncRaf); } catch {}
            storeSyncRaf = 0;
          }
          if (observer) {
            try { observer.disconnect(); } catch {}
          }
          if (typeof unsubStore === 'function') {
            try { unsubStore(); } catch {}
            unsubStore = null;
          }
          if (typeof unsubExt === 'function') {
            try { unsubExt(); } catch {}
            unsubExt = null;
          }
          for (const [, entry] of barEntries.entries()) {
            if (entry && entry.ro) {
              try { entry.ro.disconnect(); } catch {}
            }
          }
          barEntries.clear();
          closePopovers();
          hideTooltip();
          document.removeEventListener('mousedown', onDocumentMouseDown, true);
          document.removeEventListener('keydown', onDocumentKeyDown, true);
          document.removeEventListener('pointermove', onDocumentPointerMove, true);
          document.removeEventListener('pointerup', onDocumentPointerUp, true);
          window.removeEventListener('blur', onWindowBlur);
          cleanupPinnedPluginsDom();
        });
      }
    })();
  }
