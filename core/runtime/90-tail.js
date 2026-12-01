/**
 * Part 90: DOMContentLoaded Finalizer, Extension Context Hook & IIFE Closure
 */
  window.__AG_ENHANCER_CTX__ = {
    version: PATCH_VERSION,
    config: boot.userConfig && typeof boot.userConfig === 'object' ? boot.userConfig : {},
    modules: Object.assign({}, MODULES),
    telemetryLayout: boot.telemetryLayout || 'compact',
    openIn: boot.openIn && typeof boot.openIn === 'object' ? boot.openIn : { targets: [], copyPath: true },
    pinnedPlugins:
      boot.pinnedPlugins && typeof boot.pinnedPlugins === 'object'
        ? boot.pinnedPlugins
        : { displayMode: 'icon-label', items: [] },
    dict: typeof DICT !== 'undefined' ? DICT : {},
    get metrics() {
      return window.__ag_last_metrics || null;
    },
    ensureMetricsPill: typeof ensureMetricsPill === 'function' ? ensureMetricsPill : () => null,
    onCleanup(fn) {
      if (typeof fn === 'function' && Array.isArray(window.__ag_cleanup_fns)) {
        window.__ag_cleanup_fns.push(fn);
      }
    }
  };

  function runUserCustomScript() {
    if (!MODULES.customJs || typeof boot.customJs !== 'string' || !boot.customJs.trim()) return;
    try {
      const fn = new Function('ctx', boot.customJs);
      fn(window.__AG_ENHANCER_CTX__);
    } catch (e) {
      try {
        console.error('[antigravity-enhancer] user/custom.js error:', e);
      } catch (err) {}
    }
  }

  function finishDomMount() {
    if (MODULES.i18n && document.body && typeof scanBodyFn === 'function') {
      scanBodyFn(document.body);
      if (window.__ag_i18n_observer && typeof I18N_OBS_OPTS !== 'undefined') {
        try {
          window.__ag_i18n_observer.observe(document.body, I18N_OBS_OPTS);
        } catch (e) {}
      }
    } else if (document.body) {
      restoreAllTranslations(document.body);
    }
    if (typeof checkRouteAndMountMetrics === 'function') {
      checkRouteAndMountMetrics();
    }
    if (typeof mountOpenIn === 'function') {
      mountOpenIn();
    }
    if (typeof mountPinnedPlugins === 'function') {
      mountPinnedPlugins();
    }
    if (typeof mountPromptSuggestions === 'function') {
      mountPromptSuggestions();
    }
    if (typeof mountEnhancerSettingsUi === 'function') {
      mountEnhancerSettingsUi();
    }
    ensureStylesAtEndOfHead();
  }

  if (!document.body) {
    window.__ag_dcl_handler = () => {
      window.__ag_body_ready = true;
      finishDomMount();
      runUserCustomScript();
    };
    window.addEventListener('DOMContentLoaded', window.__ag_dcl_handler, { once: true });
  } else {
    window.__ag_body_ready = true;
    finishDomMount();
    runUserCustomScript();
  }

  window.__ag_patch_version = PATCH_VERSION;
})(__AG_BOOT_PAYLOAD__);
