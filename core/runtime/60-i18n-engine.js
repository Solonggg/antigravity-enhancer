/**
 * Part 60: DOM Localization Engine (WeakMap-backed safe text & attribute translator)
 */
  // ============================================================================
  // 4. 高性能界面汉化引擎（无原型词典 + WeakMap O(1) 隔离缓存 + 单遍扫描 + 首字符分流）
  // ============================================================================
  if (window.__ag_i18n_observer) {
    try {
      window.__ag_i18n_observer.disconnect();
    } catch (e) {}
    window.__ag_i18n_observer = null;
  }

  const DICT = Object.assign(Object.create(null), boot.i18nDict || {});
  const LOWER_DICT = Object.create(null);
  for (const k in DICT) {
    const v = DICT[k];
    if (typeof v !== 'string' || !v || v === k) continue;
    if (!/\s/.test(k)) continue;
    const low = k.toLowerCase();
    if (LOWER_DICT[low] === undefined) {
      LOWER_DICT[low] = v;
    }
  }
  window.__ag_i18n_dict = DICT;

  let scanBodyFn = null;
  const I18N_OBS_OPTS = {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['title', 'aria-label', 'placeholder']
  };

  if (MODULES.i18n) {
    function splitTopLevelSelectors(selStr) {
      const parts = [];
      let cur = '';
      let bracketDepth = 0;
      let parenDepth = 0;
      let quote = '';
      const s = String(selStr || '');
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quote) {
          cur += ch;
          if (ch === quote && s[i - 1] !== '\\') quote = '';
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          cur += ch;
        } else if (ch === '[') {
          bracketDepth++;
          cur += ch;
        } else if (ch === ']') {
          if (bracketDepth > 0) bracketDepth--;
          cur += ch;
        } else if (ch === '(') {
          parenDepth++;
          cur += ch;
        } else if (ch === ')') {
          if (parenDepth > 0) parenDepth--;
          cur += ch;
        } else if (ch === ',' && bracketDepth === 0 && parenDepth === 0) {
          if (cur.trim()) parts.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      if (cur.trim()) parts.push(cur.trim());
      return parts;
    }

    const CONTAINER_IMMUTABLE_EXCLUDE_SELECTOR =
      'code, pre, kbd, samp, style, script, noscript, [data-markdown-root], [data-testid="user-message-content"], [data-testid="user-input-step"] [data-quotable="true"], [data-testid="user-input-step"] .whitespace-pre-wrap, [data-testid="planner-response-text"], .agy-user-bubble, .monaco-editor, .monaco-diff-editor, .cm-editor, .terminal, .xterm, [aria-label="File Viewer"], [aria-label="文件查看器"], [translate="no"], .notranslate, .google-symbols, .material-symbols-outlined, .material-symbols-rounded, .material-symbols-sharp, .material-icons, #ag-live-metrics-pill, .ag-live-metrics-pill, #ag-live-metrics-tooltip, #ag-turn-metrics-tooltip, .ag-turn-metrics';
    const TEXT_IMMUTABLE_EXCLUDE_SELECTOR = 'textarea, input, ' + CONTAINER_IMMUTABLE_EXCLUDE_SELECTOR;

    const mergedExcludeParts = splitTopLevelSelectors(DEFAULT_EXCLUDE_I18N);
    const userExcludeParts = splitTopLevelSelectors(SELECTORS.excludeI18n);
    for (let i = 0; i < userExcludeParts.length; i++) {
      if (!mergedExcludeParts.includes(userExcludeParts[i])) {
        mergedExcludeParts.push(userExcludeParts[i]);
      }
    }
    const EXCLUDE_SELECTOR = mergedExcludeParts.join(', ');
    const FORM_ATTR_EXCLUDE_SELECTOR = mergedExcludeParts
      .filter((tok) => {
        const low = tok.toLowerCase();
        return low !== 'input' && low !== 'textarea';
      })
      .join(', ');

    const immutableTextExclCache = new WeakMap();
    const immutableContainerExclCache = new WeakMap();

    // 预编译模块级正则常量，消除热路径重复编译与二次匹配
    const RE_HAS_CJK = /[\u4e00-\u9fa5]/;
    const RE_PURE_ALPHA = /^\s*[a-zA-Z]+\s*$/;
    const RE_HAS_ALPHA = /[a-zA-Z]/;
    const RE_REL_TIME = /^(\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs|d|w|mo|y|yr|yrs)\s+ago$/i;
    const REL_UNIT_MAP = {
      s: '秒',
      sec: '秒',
      secs: '秒',
      m: '分钟',
      min: '分钟',
      mins: '分钟',
      h: '小时',
      hr: '小时',
      hrs: '小时',
      d: '天',
      w: '周',
      mo: '个月',
      y: '年',
      yr: '年',
      yrs: '年'
    };
    const UNIT_MAP_SHORT = { s: '秒', m: '分钟', h: '小时', d: '天', w: '周', mo: '个月', y: '年', yr: '年' };
    const NAMED_PERIOD_MAP = { weekly: '每周', daily: '每日', monthly: '每月' };
    const MONTH_SHORT_MAP = {
      jan: 1,
      feb: 2,
      mar: 3,
      apr: 4,
      may: 5,
      jun: 6,
      jul: 7,
      aug: 8,
      sep: 9,
      oct: 10,
      nov: 11,
      dec: 12
    };
    // 客户端 main.js ($Q 权限编辑器) 在 onBlur 中硬编码判断 relatedTarget.getAttribute("aria-label") === "Cancel"
    const SKIP_ARIA_LABEL_VALUES = new Set(['Cancel']);

    const RE_PCT_LEFT = /^(\d+(?:\.\d+)?)%\s*left$/i;
    const RE_WINDOW_LIMIT_COMBINED = /^(\d+)\s*([smhd])\s+limit,\s*resets in\s+(.+)$/i;
    const RE_WINDOW_LIMIT = /^(\d+)\s*([smhd])\s+limit$/i;
    const RE_NAMED_LIMIT_RESETS = /^(Weekly|Daily|Monthly)\s+limit,\s*resets in\s+(.+)$/i;
    const RE_MODEL_NAMED_LIMIT = /^(.+?)\s+(Weekly|Daily|Monthly)\s+limit$/i;
    const RE_RESETS_IN = /^Resets in\s+(.+)$/i;
    const RE_SEARCH_GOOGLE = /^Search Google for "(.+)"$/;
    const RE_UPDATED_AT =
      /^Updated\s+(?:((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}|\d{1,2}月\d{1,2}日),\s*)?((?:上午|下午)?\s*\d{1,2}:\d{2}(?:\s*[AP]M)?)$/;

    const RE_FILES_CHANGED = /^(\d+)\s+files?\s+changed$/i;
    const RE_TOOLS = /^(\d+)\s+tools?$/i;
    const RE_DEMOTED = /^(\d+)\s+demoted$/i;
    const RE_EXCLUDED = /^(\d+)\s+excluded$/i;
    const RE_TOOLS_EXCLUDED = /^(\d+)\s+tools?\s+excluded$/i;
    const RE_ACTIVE_CONVS = /^(\d+)\s+active\s+conversations$/i;
    const RE_UPDATES_COUNT = /^(\d+)\s+updates?$/i;
    const RE_PROJECTS_COUNT = /^(\d+)\s+projects?$/i;
    const RE_CALLS_MB = /^(\d+)\s+calls?\s*·\s*([\d.]+\s*MB)$/i;
    const RE_SEE_ALL = /^See all\s*\((\d+)\)$/i;
    const RE_SHOW_BREAKDOWNS = /^Show\s+(\d+)\s+breakdowns?$/i;
    const RE_SHOW_MORE_SUBAGENTS = /^Show\s+(\d+)\s+more\s+subagents?$/i;
    const RE_SHOW_MORE_GENERIC = /^Show\s+(\d+)\s+more(?:\s+(results?|items?|commands?|options?))?(\.\.\.|…)?$/i;
    const RE_SEE_MORE_COUNT = /^(\+\s*)?See\s+(\d+)\s+more(?:\s+.+)?$/i;
    const RE_SEE_MORE_IN = /^See\s+more\s+in\s+(.+)$/i;
    const RE_MARKED_READ = /^Marked\s+(\d+)\s+conversations?\s+as\s+read$/i;
    const RE_NO_MORE_OLDER = /^No more older messages,\s*showing\s+(\d+)\s+of\s+(\d+)$/i;
    const RE_STEP_OF = /^Step\s+(\d+)\s+of\s+(\d+)$/i;
    const RE_QUESTION_OR_TURN_OF = /^(Question|Turn)\s+(\d+)\s+of\s+(\d+)$/i;
    const RE_TOOLS_ENABLED = /^(\d+)\s+tools?\s+enabled$/i;
    const RE_RUNNING_COUNT = /^(\d+)\s+(subagents\/tasks|subagents?|tasks?)\s+running$/i;
    const RE_SUBAGENTS_BLOCKED = /^(\d+)\s+subagents?\s+blocked$/i;
    const RE_MODEL_UNAVAILABLE_RETRY = /^Model unavailable,\s*retrying(?:\s+in\s+(\d+)s)?(?:\s*\(attempt\s+(\d+)\/(\d+)\))?$/i;
    const RE_WAITING_CMD_UP_TO = /^Waiting for command completion\s*\(up to (\d+) seconds\)$/i;
    const RE_THINKING_PAREN = /^Thinking\s*\((\d+)s\)(?:\.\.\.|…)$/i;
    const RE_STILL_THINKING = /^Still thinking,\s*(\d+)\s+seconds?$/i;
    const RE_WORKING_DOT_S = /^Working\s*·\s*(\d+)s$/i;
    const RE_SEND_ALL_COUNT = /^Send all\s*\((\d+)\)$/i;
    const RE_FOLD_LINES = /^(Unfold|Fold)\s+lines\s+(\d+)-(\d+)$/i;
    const RE_ZOOM_RESET = /^Zoom\s+(\d+)%,\s*reset to fit$/i;
    const RE_NOTHING_ON_PORT = /^Nothing is running on port\s+(\d+)$/i;
    const RE_COUNT_BADGE =
      /^(\d+)\s+(archived conversations?|background tasks?|browser steps?|models?\s+selected|waiting on you|references?|drafts?|plugins?)$/i;
    const RE_LINES_ADDED_REMOVED = /^(\d+)\s+lines?\s+added,\s*(\d+)\s+lines?\s+removed$/i;
    const RE_SHORTCUT_SUFFIX =
      /^(.+?)\s*\(((?:Ctrl|Cmd|Alt|Shift|⌘|⌥|⇧|⌃)\+?[^)]*|Enter|Escape|Esc|Space|Tab|Backspace|Delete|⏎|←|→|↑|↓)\)$/i;
    const RE_PERM_SAVE_RULE =
      /^Yes,\s+save rule for\s+('[\s\S]*'|"[\s\S]*")\s+(in this conversation|globally)$/i;
    const RE_PERM_ALWAYS_ALLOW = /^Yes,\s+and always allow\s+([\s\S]+)$/i;
    const RE_PERM_ALLOW_DL = /^Yes,\s+(allow|always allow)\s+downloads from\s+(.+?)(?:\s+(for this run|in this conversation))?$/i;
    const RE_PERM_ALLOW_CONV = /^Yes,\s+allow\s+(.+?)\s+in this conversation$/i;
    const RE_PERM_ALWAYS_SIMPLE = /^Yes,\s+always allow\s+(.+)$/i;
    const RE_ZIPPING_FOLDER = /^Zipping\s+(.+?)(?:…|\.\.\.)$/i;
    const RE_PERM_DELETE = /^Permanently delete\s+(.*)\s+including\s+(\d+)\s+active\s+conversations\.?$/i;
    const RE_WORKED_FOR_UPDATES = /^Worked for\s+([<0-9smhd\s]+?)\s*·\s*(\d+)\s+updates?$/i;
    const RE_WORKED_FOR = /^Worked for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
    const RE_THOUGHT_FOR = /^Thought for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
    const RE_THINKING_FOR = /^Thinking for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
    const RE_RUNNING_FOR = /^Running\s+for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
    const RE_EPHEMERAL_SUMMARY =
      /^(Explored(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?|Ran\s+(?:\d+\s+)?commands?|Edited(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?)(?:,\s*(explored(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?|ran\s+(?:\d+\s+)?commands?|edited(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?))*$/i;
    const EPHEMERAL_CLAUSE_MAP = {
      explored: '已探索',
      'explored file': '已探索文件',
      'explored files': '已探索文件',
      'explored artifact': '已探索交付工件',
      'explored artifacts': '已探索交付工件',
      'explored file and artifact': '已探索文件与交付工件',
      'explored files and artifact': '已探索文件与交付工件',
      'explored file and artifacts': '已探索文件与交付工件',
      'explored files and artifacts': '已探索文件与交付工件',
      'ran command': '已运行命令',
      'ran commands': '已运行命令',
      edited: '已编辑',
      'edited file': '已编辑文件',
      'edited files': '已编辑文件',
      'edited artifact': '已编辑交付工件',
      'edited artifacts': '已编辑交付工件',
      'edited file and artifact': '已编辑文件与交付工件',
      'edited files and artifact': '已编辑文件与交付工件',
      'edited file and artifacts': '已编辑文件与交付工件',
      'edited files and artifacts': '已编辑文件与交付工件'
    };
    const RE_EPHEMERAL_COUNT_CLAUSE = /^(explored|edited|ran)\s+(\d+)\s+(files?|artifacts?|commands?)$/i;
    function translateEphemeralClause(clause) {
      const low = clause.trim().toLowerCase();
      if (EPHEMERAL_CLAUSE_MAP[low]) return EPHEMERAL_CLAUSE_MAP[low];
      const mCount = low.match(RE_EPHEMERAL_COUNT_CLAUSE);
      if (mCount) {
        const vMap = { explored: '已探索', edited: '已编辑', ran: '已运行' };
        const nMap = {
          file: '个文件',
          files: '个文件',
          artifact: '个交付工件',
          artifacts: '个交付工件',
          command: '条命令',
          commands: '条命令'
        };
        return vMap[mCount[1]] + ' ' + mCount[2] + ' ' + nMap[mCount[3]];
      }
      return clause.trim();
    }
    const RE_EPHEMERAL_ACTIVE = /^(Editing|Reading|Listing|Searching)\s+(.+)$/;
    const EPHEMERAL_VERB_MAP = {
      Editing: '正在编辑',
      Reading: '正在读取',
      Listing: '正在列出',
      Searching: '正在搜索'
    };
    const EPHEMERAL_NOUN_MAP = {
      file: '文件',
      files: '文件',
      artifact: '交付工件',
      artifacts: '交付工件',
      'file and artifact': '文件与交付工件',
      'files and artifact': '文件与交付工件',
      'file and artifacts': '文件与交付工件',
      'files and artifacts': '文件与交付工件'
    };
    const RE_RUNNING_CMD = /^Running\s+(?!commands?\b|processes\b|for\b|\(Dev\b)(.+)$/;
    const RE_DELETED_RECORDINGS = /^Deleted\s+(\d+)\s+recordings?\s*\(([\d.]+\s*MB)\)$/i;
    const RE_DELETE_RECORDINGS_CONFIRM =
      /^This deletes\s+(\d+)\s+call recordings?\s*\(([\d.]+\s*MB)\)\s+from your machine\.\s*You can't undo this\.$/i;
    const RE_USED_LIMIT = /^You have used (some|all|most) of your (weekly|5-hour|five-hour|daily) limit,?\s*it will fully refresh in (.*)\.?$/i;
    const RE_NOT_USED_LIMIT = /^You have not used any of your (weekly|5-hour|five-hour|daily) limit\.?$/i;
    const RE_QUOTA_RESET_SWITCH =
      /^Your quota for (.+?) will reset on (.+?)\.\s*Switch to another available model to continue\.?$/i;
    const RE_QUOTA_REACHED_SWITCH =
      /^Your quota for (.+?) has been reached\.\s*Switch to another available model to continue\.?$/i;
    const RE_QUOTA_NEED_CREDITS =
      /^You need (?:at least (\d+)|more) AI Credits to send messages\.\s*To continue using (.+?) now, purchase more AI Credits\.?\s*/i;
    const RE_QUOTA_BASELINE_REFRESH =
      /^Your plan['’]s baseline quota will refresh on (.+?)\.(?=\s|$)\s*/i;
    const RE_QUOTA_ENABLE_OVERAGES =
      /^To continue using (.+?) now, enable AI Credit overages\.(?=\s|$)\s*/i;
    const RE_QUOTA_UPGRADE_PLAN =
      /^You can upgrade to a (higher )?Google AI (Ultra|Pro) plan to receive (higher|the highest) rate limits\.?$/i;

    function formatQuotaModelZh(rawModel) {
      const m = String(rawModel || '').trim();
      return !m || /^this model$/i.test(m) ? '该模型' : m;
    }

    function translateQuotaExhaustedZh(trimmed) {
      if (!trimmed || (!trimmed.includes('quota') && !trimmed.includes('AI Credit'))) return null;
      const mReset = trimmed.match(RE_QUOTA_RESET_SWITCH);
      if (mReset) {
        const mod = formatQuotaModelZh(mReset[1]);
        return (mod === '该模型' ? '该模型' : mod + ' ') + '的配额将于 ' + mReset[2].trim() + ' 重置。请切换至其他可用模型继续。';
      }
      const mReached = trimmed.match(RE_QUOTA_REACHED_SWITCH);
      if (mReached) {
        const mod = formatQuotaModelZh(mReached[1]);
        return (mod === '该模型' ? '该模型' : mod + ' ') + '的配额已用尽。请切换至其他可用模型继续。';
      }

      let rest = trimmed;
      const parts = [];

      const mCredits = rest.match(RE_QUOTA_NEED_CREDITS);
      if (mCredits) {
        const needPart = mCredits[1] ? '至少 ' + mCredits[1] + ' ' : '更多 ';
        const mod = formatQuotaModelZh(mCredits[2]);
        parts.push(
          '发送消息需要' + needPart + 'AI 点数。如需立即继续使用' + (mod === '该模型' ? '该模型' : ' ' + mod) + '，请购买更多 AI 点数。'
        );
        rest = rest.slice(mCredits[0].length);
      }

      const mRefresh = rest.match(RE_QUOTA_BASELINE_REFRESH);
      if (mRefresh) {
        parts.push('当前方案的基础配额将于 ' + mRefresh[1].trim() + ' 刷新。');
        rest = rest.slice(mRefresh[0].length);
      }

      const mOver = rest.match(RE_QUOTA_ENABLE_OVERAGES);
      if (mOver) {
        const mod = formatQuotaModelZh(mOver[1]);
        parts.push('如需立即继续使用' + (mod === '该模型' ? '该模型' : ' ' + mod) + '，请开启 AI 点数超额抵扣。');
        rest = rest.slice(mOver[0].length);
      }

      if (parts.length === 0) return null;

      rest = rest.trim();
      if (rest) {
        const exactRest = lookupRawDict(rest) ?? (rest.endsWith('.') ? lookupRawDict(rest.slice(0, -1)) : undefined);
        if (typeof exactRest === 'string') {
          parts.push(exactRest.endsWith('。') ? exactRest : exactRest + '。');
        } else {
          const mUp = rest.match(RE_QUOTA_UPGRADE_PLAN);
          if (mUp) {
            const higherPrefix = mUp[1] ? '更高的 ' : '';
            const limitDesc = mUp[3].toLowerCase() === 'the highest' ? '最高速率配额' : '更高的配额速率限制';
            parts.push('您可以升级到' + higherPrefix + 'Google AI ' + mUp[2] + ' 方案以获得' + limitDesc + '。');
          } else {
            parts.push(rest);
          }
        }
      }
      return parts.join('');
    }
    const RE_ARIA_BRANCH = /^Branch, current:\s*(.*)$/i;
    const RE_ARIA_PROJECT = /^Select project(?:, current)?:\s*(.*)$/i;
    const RE_ARIA_LOCATION = /^(?:Where the agent runs, current|Select location(?:, current)?):\s*(.*)$/i;
    const RE_ARIA_VERSION = /^Version\s+([\d.]+(?:\s*·\s*\S+)?)$/i;
    const RE_ARIA_MODEL = /^(?:Select model|Model(?:\s+selector)?)(?:,\s*current)?:\s*(.*)$/i;
    const RE_ARIA_PERM_SEL =
      /^(?:(?:Permission mode|Agent permissions preset)\s+selector(?:,\s*current)?|(?:Permission mode|Agent permissions preset),\s*current):\s*(.*)$/i;
    const RE_ARIA_PERM_FIXED = /^(?:Permission mode|Agent permissions preset):\s*([^,(]+?)(?:\s*(?:,\s*(.+?)|\(([^)]+)\)))?$/i;
    const RE_ARIA_TURN = /^(?:Conversation turn\s+(\d+)\s+by\s+(User|Agent|Assistant)|Turn\s+(\d+)\s+of\s+(\d+))$/i;
    const RE_ARIA_LOAD_OLDER = /^(?:Load\s+(\d+)\s+older\s+turns?.*|Load older messages,\s*showing\s+(\d+)\s+of\s+(\d+))$/i;
    const RE_YOUR_PLAN = /^Your Plan:\s*([^\r\n]{1,80})$/i;
    const RE_AVAILABLE_AI_CREDITS = /^Available AI Credits:\s*([^\r\n]{1,40})$/i;
    const RE_EXITED_CODE_ONLY = /^Exited with code\s+(-?\d+)(\.)?$/i;
    const RE_SUMMARY_EXITED_CODE = /^([^\r\n]{1,220}?)\s*·\s*Exited with code\s+(-?\d+)$/;
    const RE_STARTED_SIDE_QUOTE = /^Started\s+(from|during)\s+[“"](.+)[”"]$/;

    function formatCompactDurationZh(str) {
      const s = String(str || '').trim();
      if (s === '<1m' || s === '< 1m') return '不到 1 分钟';
      return s
        .replace(/(\d+)\s*d\b/gi, '$1 天')
        .replace(/(\d+)\s*h\b/gi, '$1 小时')
        .replace(/(\d+)\s*m\b/gi, '$1 分钟')
        .replace(/(\d+)\s*s\b/gi, '$1 秒')
        .replace(/\s+/g, ' ')
        .trim();
    }

    function formatUpdatedAtZh(datePart, timePart) {
      if (!datePart) return '更新于 ' + timePart.trim();
      const mEnDate = datePart.trim().match(/^([A-Za-z]{3})\s+(\d{1,2})$/);
      if (mEnDate) {
        const mNum = MONTH_SHORT_MAP[mEnDate[1].toLowerCase()];
        if (mNum) {
          return '更新于 ' + mNum + '月' + mEnDate[2] + '日 ' + timePart.trim();
        }
      }
      return '更新于 ' + datePart.trim() + ' ' + timePart.trim();
    }

    function isExcludedElement(el, batchSafeSet) {
      if (!el || el.nodeType !== 1) return true;
      if (el.isContentEditable) return true;
      if (el.tagName === 'OPTION' && typeof el.hasAttribute === 'function' && !el.hasAttribute('value')) return true;
      if (immutableTextExclCache.get(el) === true) return true;
      if (batchSafeSet && batchSafeSet.has(el)) return false;
      if (typeof el.closest === 'function' && el.closest(TEXT_IMMUTABLE_EXCLUDE_SELECTOR)) {
        if (el.isConnected) immutableTextExclCache.set(el, true);
        return true;
      }
      if (typeof el.closest === 'function' && el.closest(EXCLUDE_SELECTOR)) {
        return true;
      }
      if (batchSafeSet) batchSafeSet.add(el);
      return false;
    }

    const SHORT_TEXT_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'MATH']);
    function readBoundedText(el, maxLen = 400, maxVisited = 32, maxDirectChildren = 16) {
      if (!el) return '';
      if (typeof document !== 'undefined' && (el === document.body || el === document.documentElement)) return '';
      if (typeof el.childElementCount === 'number' && el.childElementCount > maxDirectChildren) return '';
      const rootChildren = el.childNodes;
      if (!rootChildren || rootChildren.length === 0) {
        const tc = typeof el.textContent === 'string' ? el.textContent : '';
        return tc.length <= maxLen ? tc : '';
      }
      if (rootChildren.length > maxVisited) return '';
      let acc = '';
      let visited = 0;
      const stack = [];
      for (let i = rootChildren.length - 1; i >= 0; i--) stack.push(rootChildren[i]);
      while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur) continue;
        if (++visited > maxVisited) return '';
        if (cur.nodeType === 3) {
          const v = cur.nodeValue;
          if (v) {
            acc += v;
            if (acc.length > maxLen) return '';
          }
        } else if (cur.nodeType === 1) {
          const t = (cur.tagName || '').toUpperCase();
          if (SHORT_TEXT_SKIP_TAGS.has(t)) continue;
          const ch = cur.childNodes;
          if (ch && ch.length > 0) {
            if (ch.length > maxVisited - visited) return '';
            for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]);
          }
        }
      }
      return acc;
    }

    function isFilePathOrUri(s) {
      if (!s) return false;
      return (
        /^[a-zA-Z]:[\\/]/.test(s) ||
        /^[\\/~].*[\\/]/.test(s) ||
        /[\\/]SKILL\.md/i.test(s) ||
        /[\\/]\.gemini[\\/]/i.test(s) ||
        /^file:\/\//i.test(s)
      );
    }

    function keepSourceEllipsis(source, out) {
      if (typeof out !== 'string' || typeof source !== 'string' || !source.includes('…')) return out;
      if (!source.includes('...')) return out.replace(/\.\.\./g, '…');
      return /…\s*$/.test(source) ? out.replace(/\.\.\.(\s*)$/, '…$1') : out;
    }

    const UNIT_ALIAS_ZH = {
      year: '年',
      years: '年',
      yr: '年',
      yrs: '年',
      month: '个月',
      months: '个月',
      mo: '个月',
      week: '周',
      weeks: '周',
      w: '周',
      wk: '周',
      day: '天',
      days: '天',
      d: '天',
      hour: '小时',
      hours: '小时',
      hr: '小时',
      hrs: '小时',
      h: '小时',
      minute: '分钟',
      minutes: '分钟',
      min: '分钟',
      mins: '分钟',
      m: '分钟',
      second: '秒',
      seconds: '秒',
      sec: '秒',
      secs: '秒',
      s: '秒'
    };

    function formatUsageDurationZh(value) {
      const text = String(value || '').trim();
      if (!text) return null;
      if (/^<\s*1\s*m(?:in(?:ute)?)?$/i.test(text)) return '不到 1 分钟';
      const tokens = /([0-9]+(?:\.[0-9]+)?)\s*(years?|yrs?|months?|mo|weeks?|wk|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/gi;
      const parts = [];
      let end = 0;
      for (const match of text.matchAll(tokens)) {
        const gap = text.slice(end, match.index);
        if (!/^[\s,]*$/.test(gap) && !(end === 0 && gap.trim() === '<')) return null;
        const unitName = UNIT_ALIAS_ZH[match[2].toLowerCase()] || match[2];
        parts.push((end === 0 && gap.trim() === '<' ? '<' : '') + match[1] + ' ' + unitName);
        end = match.index + match[0].length;
      }
      return parts.length && !text.slice(end).trim() ? parts.join(' ') : null;
    }

    const MONTH_FULL_MAP = {
      january: 1,
      jan: 1,
      february: 2,
      feb: 2,
      march: 3,
      mar: 3,
      april: 4,
      apr: 4,
      may: 5,
      june: 6,
      jun: 6,
      july: 7,
      jul: 7,
      august: 8,
      aug: 8,
      september: 9,
      sept: 9,
      sep: 9,
      october: 10,
      oct: 10,
      november: 11,
      nov: 11,
      december: 12,
      dec: 12
    };

    function formatEnglishDateZh(raw) {
      const s = String(raw || '').trim();
      let m = s.match(/^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,\s*(\d{4})$/i);
      if (m) {
        const mon = MONTH_FULL_MAP[m[1].toLowerCase()];
        if (mon) return m[3] + ' 年 ' + mon + ' 月 ' + parseInt(m[2], 10) + ' 日';
      }
      m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?\s+(\d{4})$/i);
      if (m) {
        const mon = MONTH_FULL_MAP[m[2].toLowerCase()];
        if (mon) return m[3] + ' 年 ' + mon + ' 月 ' + parseInt(m[1], 10) + ' 日';
      }
      m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m) return m[1] + ' 年 ' + parseInt(m[2], 10) + ' 月 ' + parseInt(m[3], 10) + ' 日';
      m = s.match(/^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?$/i);
      if (m) {
        const mon = MONTH_FULL_MAP[m[1].toLowerCase()];
        if (mon) return mon + ' 月 ' + parseInt(m[2], 10) + ' 日';
      }
      m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?$/i);
      if (m) {
        const mon = MONTH_FULL_MAP[m[2].toLowerCase()];
        if (mon) return mon + ' 月 ' + parseInt(m[1], 10) + ' 日';
      }
      return s;
    }

    const PLAN_AUDIENCE_MAP = {
      'all users': '所有用户',
      everyone: '所有用户',
      'your current plan': '您当前的方案',
      'your plan': '您的方案',
      'free tier': '免费版',
      'free users': '免费版用户',
      'paid plans': '付费方案',
      'paid users': '付费用户',
      'pro users': 'Pro 用户',
      'pro plan': 'Pro 方案',
      'ultra users': 'Ultra 用户',
      'ultra plan': 'Ultra 方案',
      'plus users': 'Plus 用户',
      'enterprise users': '企业版用户',
      'team users': '团队版用户',
      'early access': '抢先体验用户',
      'google ai pro': 'Google AI Pro',
      'google ai ultra': 'Google AI Ultra',
      'ai pro': 'AI Pro',
      'ai ultra': 'AI Ultra'
    };

    function formatPlanAudienceZh(raw) {
      const s = String(raw || '').trim();
      const low = s.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(PLAN_AUDIENCE_MAP, low)) {
        return PLAN_AUDIENCE_MAP[low];
      }
      if (/\s+and\s+/i.test(s)) {
        return s
          .split(/\s+and\s+/i)
          .map((p) => formatPlanAudienceZh(p))
          .join(' 和 ');
      }
      return s;
    }

    function formatModelAvailabilityZh(model, timing, aud) {
      const isNow = /^now$/i.test(timing);
      return model + (isNow ? ' 现已向 ' : ' 目前已向 ') + formatPlanAudienceZh(aud) + ' 开放';
    }

    const ENTITY_NOUN_ZH = {
      project: '项目',
      projects: '项目',
      workspace: '工作区',
      workspaces: '工作区',
      folder: '文件夹',
      folders: '文件夹',
      rule: '规则',
      rules: '规则',
      workflow: '工作流',
      workflows: '工作流',
      agent: '智能体',
      agents: '智能体',
      subagent: '子智能体',
      subagents: '子智能体',
      group: '分组',
      bundle: '套件',
      bundles: '套件',
      plugin: '插件',
      plugins: '插件',
      skill: '技能',
      skills: '技能',
      server: '服务器',
      servers: '服务器',
      'mcp server': 'MCP 服务器',
      'mcp servers': 'MCP 服务器',
      site: '网站',
      sites: '网站',
      host: '主机',
      hosts: '主机',
      account: '账户',
      secret: '密钥',
      shortcut: '快捷键',
      shortcuts: '快捷键',
      conversation: '会话',
      conversations: '会话',
      'side question': '侧边提问',
      automation: '自动化任务',
      'scheduled task': '定时任务',
      task: '任务',
      tasks: '任务',
      file: '文件',
      files: '文件',
      tab: '标签页',
      window: '窗口',
      panel: '面板',
      terminal: '终端',
      recording: '录音',
      recordings: '录音',
      voice: '声音',
      model: '模型',
      models: '模型',
      environment: '环境',
      artifact: '交付工件',
      plan: '计划',
      comment: '评论',
      preview: '预览',
      browser: '浏览器',
      'virtual machine': '虚拟机',
      cookies: 'Cookie',
      app: '应用',
      apps: '应用',
      command: '命令',
      commands: '命令',
      result: '结果',
      results: '结果',
      item: '项目',
      items: '项目',
      extension: '扩展',
      extensions: '扩展',
      tool: '工具',
      tools: '工具'
    };

    function translateEntityNounZh(word) {
      const k = String(word || '').trim();
      const low = k.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(ENTITY_NOUN_ZH, low)) return ENTITY_NOUN_ZH[low];
      return lookupRawDict(k) || k;
    }

    const ACTION_VERB_ZH = {
      add: '添加',
      cancel: '取消',
      close: '关闭',
      configure: '配置',
      connect: '连接',
      delete: '删除',
      disconnect: '断开连接',
      enable: '启用',
      install: '安装',
      new: '新建',
      open: '打开',
      reconnect: '重新连接',
      remove: '移除',
      restart: '重启',
      stop: '停止',
      toggle: '切换',
      view: '查看'
    };

    const REACTION_LABEL_ZH = {
      'thumbs up': '赞',
      'thumbs down': '踩',
      eyes: '关注',
      heart: '爱心'
    };

    function translateReactionLabelZh(raw) {
      const low = String(raw || '').trim().toLowerCase();
      return Object.prototype.hasOwnProperty.call(REACTION_LABEL_ZH, low) ? REACTION_LABEL_ZH[low] : raw;
    }

    const PERMISSION_PILL_SHORT_ZH = {
      'Request Review': '请求审查',
      Default: '默认',
      Auto: '自动',
      Turbo: '极速',
      Machine: '整机'
    };

    const COORDINATOR_ICON_LABELS_ZH = {
      Robot: '机器人',
      Tree: '树状图',
      Hub: '枢纽',
      Sliders: '滑块',
      'Terminal window': '终端窗口',
      'Command prompt': '命令提示符',
      Code: '代码',
      Sparkles: '闪光',
      Wrench: '扳手',
      Shield: '盾牌',
      Speedometer: '速度表',
      Gauge: '仪表',
      Eye: '眼睛',
      Flask: '烧瓶',
      Radar: '雷达',
      Bot: '机器人',
      Alert: '提醒',
      Diff: '差异',
      Rocket: '火箭',
      Bug: '缺陷',
      Idea: '灵感',
      Bolt: '闪电',
      Package: '软件包',
      Document: '文档'
    };

    const COORDINATOR_COLOR_LABELS_ZH = {
      Blue: '蓝色',
      Purple: '紫色',
      Teal: '青色',
      Green: '绿色',
      Amber: '琥珀色',
      Orange: '橙色',
      Red: '红色',
      Indigo: '靛蓝色'
    };

    const protectedPluginNames = new WeakMap();
    const PLUGIN_UI_CHROME_SET = new Set([
      'install',
      'uninstall',
      'enable',
      'disable',
      'configure',
      'settings',
      'remove',
      'update',
      'details',
      'more',
      'open marketplace',
      'marketplace',
      'plugins',
      'plugin',
      'see more',
      'see less',
      'show more',
      'show less',
      'active',
      'disabled',
      'installed',
      'running',
      'stopped',
      'connected',
      'not connected',
      'sign in',
      'sign out',
      'authentication required',
      'plugin permissions',
      'plugins options',
      'no plugins available',
      'no plugins installed',
      'add',
      'cancel',
      'close',
      'open',
      'refresh',
      'retry',
      'try again',
      'manage',
      'back',
      'delete',
      'edit',
      'search',
      'filter',
      'loading...',
      'show all',
      'see all',
      'side pane ui available',
      'recent events',
      'full logs',
      'host endpoint',
      'uptime',
      'status',
      'type',
      'command',
      'restart',
      'open in side pane',
      'managed by plugin'
    ]);
    const BUILTIN_AUX_TABS = new Set([
      'review',
      'files',
      'terminal',
      'browser',
      'changes',
      'diff',
      'preview',
      'editor',
      'artifacts',
      'problems',
      'output',
      'console',
      'logs',
      'timeline',
      'inspector',
      'search',
      'plan',
      'swarm',
      'overview',
      'board',
      'members',
      'graph',
      'raw',
      'hive',
      'open file',
      'side question',
      'side questions',
      'skills used'
    ]);

    function recordProtectedPluginName(el, name) {
      if (!el || !name) return;
      const clean = String(name).trim().toLowerCase();
      if (!clean) return;
      let set = protectedPluginNames.get(el);
      if (!set) {
        set = new Set();
        protectedPluginNames.set(el, set);
      }
      set.add(clean);
    }

    function isModelMenuElement(el) {
      if (!el || typeof el.closest !== 'function') return false;
      if (
        el.closest(
          '[data-testid="model-selector-panel"], [data-testid="model-selector-item"], [data-testid="model-selector-custom-item"], [data-testid="model-selector-orchestrator"]'
        )
      ) {
        return true;
      }
      const menu = el.closest('[role="menu"]');
      if (!menu || typeof menu.getAttribute !== 'function') return false;
      let label = menu.getAttribute('aria-label') || '';
      if (!label && typeof menu.getAttribute === 'function') {
        const root = typeof menu.getRootNode === 'function' ? menu.getRootNode() : null;
        label = (menu.getAttribute('aria-labelledby') || '')
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((id) => {
            const target =
              (root && typeof root.getElementById === 'function' && root.getElementById(id)) ||
              (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.getElementById(id));
            return target ? (target.getAttribute && target.getAttribute('aria-label')) || target.textContent || '' : '';
          })
          .join(' ');
      }
      return /^(?:Select model|选择模型|模型，当前)/i.test(label.trim());
    }

    function isSlashCommandNameNode(node, valNorm) {
      if (!valNorm || valNorm.includes(' ')) return false;
      if (/^\/[a-zA-Z0-9][a-zA-Z0-9_.:/-]*$/.test(valNorm)) return true;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(valNorm)) return false;
      const prevText = node && node.previousSibling ? String(node.previousSibling.textContent || '').trim() : '';
      if (prevText === '/' || prevText.endsWith('/')) return true;
      const el = node && node.parentElement ? node.parentElement : null;
      if (!el) return false;
      if (el.previousElementSibling && String(el.previousElementSibling.textContent || '').trim().endsWith('/')) {
        return true;
      }
      const item =
        typeof el.closest === 'function'
          ? el.closest('[role="option"], [role="menuitem"], [cmdk-item], [data-testid*="slash"], [data-testid*="command-menu"], [data-testid*="action-menu"]')
          : null;
      if (item && valNorm === valNorm.toLowerCase()) {
        const hasSiblingDesc = Boolean(
          (el.nextElementSibling && String(el.nextElementSibling.textContent || '').trim()) ||
            (el.parentElement &&
              el.parentElement !== item &&
              el.parentElement.nextElementSibling &&
              String(el.parentElement.nextElementSibling.textContent || '').trim())
        );
        const itemText = readBoundedText(item, 240, 24).trim();
        if (hasSiblingDesc || itemText.startsWith('/' + valNorm)) return true;
      }
      return false;
    }

    function isSidebarPluginNameNode(node, valNorm) {
      if (!valNorm || valNorm.length > 48 || /[.!?。！？]$/.test(valNorm)) return false;
      const low = valNorm.toLowerCase();
      if (PLUGIN_UI_CHROME_SET.has(low)) return false;
      const el = node && node.parentElement ? node.parentElement : null;
      if (!el || (typeof document !== 'undefined' && (el === document.body || el === document.documentElement))) {
        return false;
      }
      const tabEl =
        typeof el.closest === 'function'
          ? el.closest('[role="tab"], [data-testid*="plugin-tab"], [data-testid*="sidecar-tab"]')
          : null;
      if (tabEl) {
        const isPluginTab =
          typeof tabEl.matches === 'function' &&
          tabEl.matches('[data-testid*="plugin"], [data-testid*="sidecar"], [data-plugin-id]');
        if (isPluginTab && !BUILTIN_AUX_TABS.has(low)) return true;
      }
      let cur = el;
      for (let depth = 0; cur && depth < 6; depth++, cur = cur.parentElement) {
        const pSet = protectedPluginNames.get(cur);
        if (pSet && pSet.has(low)) return true;
        if (
          typeof cur.matches === 'function' &&
          cur.matches(
            '[data-plugin-id], [data-plugin-name], [data-testid*="sidebar-plugin"], [data-testid*="plugin-sidebar"], [data-testid*="plugin-nav"], [data-testid*="plugin-tab"], [data-testid*="plugin-name"], [data-testid*="plugin-title"]'
          )
        ) {
          return true;
        }
      }
      return false;
    }

    function isUserNameSlot(node) {
      if (!node) return false;
      const prev = node.previousSibling;
      const next = node.nextSibling;
      if (!prev || !next || prev.nodeType !== 3 || next.nodeType !== 3) return false;
      const prevTxt = String(prev.nodeValue || '').trim();
      const nextTxt = String(next.nodeValue || '').trim();
      const prevMatch = prevTxt === 'Agents created by' || prevTxt === '由';
      const nextMatch = nextTxt === 'run in a dedicated' || nextTxt === '创建的智能体运行在专用的';
      return prevMatch && nextMatch;
    }

    function canTranslateElementAttrs(el, batchSafeSet) {
      if (!el || el.nodeType !== 1) return false;
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        if (immutableContainerExclCache.get(el) === true) return false;
        if (el.closest(CONTAINER_IMMUTABLE_EXCLUDE_SELECTOR)) {
          if (el.isConnected) immutableContainerExclCache.set(el, true);
          return false;
        }
        return FORM_ATTR_EXCLUDE_SELECTOR ? !el.closest(FORM_ATTR_EXCLUDE_SELECTOR) : true;
      }
      return !isExcludedElement(el, batchSafeSet);
    }

    function isInHeaderOrBreadcrumb(el) {
      return !!(el && el.closest && el.closest('header, [data-testid="breadcrumb-segment"]'));
    }

    function resolveContextualDictTranslation(trimmed, contextEl, baseVal) {
      if (!contextEl || !contextEl.closest) return baseVal;
      if (trimmed === 'Plan' && baseVal === '计划' && contextEl.closest('[role="dialog"]')) {
        return '方案套餐';
      }
      if (
        Object.prototype.hasOwnProperty.call(PERMISSION_PILL_SHORT_ZH, trimmed) &&
        contextEl.closest('[data-testid="permissions-selector-trigger"]')
      ) {
        return PERMISSION_PILL_SHORT_ZH[trimmed];
      }
      if (trimmed === 'Default') {
        if (contextEl.closest('[data-testid="permissions-default-tag"]')) {
          return '全局默认';
        }
        if (contextEl.closest('[data-testid="permissions-preset-option-default"]')) {
          return '敏感确认 (Default)';
        }
        const permOpt = contextEl.closest('[role="option"], [role="menuitem"]');
        const optTxt = permOpt ? readBoundedText(permOpt, 240, 24) : '';
        if (optTxt.includes('Ask before sensitive operations') || optTxt.includes('执行敏感操作前进行确认')) {
          return '敏感确认 (Default)';
        }
      }
      if (trimmed === 'New') {
        if (isModelMenuElement(contextEl)) return '新';
        if (contextEl.getAttribute && contextEl.getAttribute('data-testid') === 'swarm-unread-divider') {
          return '新消息';
        }
      }
      if (trimmed === 'Unavailable' && isModelMenuElement(contextEl)) {
        return '不可用';
      }
      if (
        trimmed === 'View' &&
        baseVal === '视图' &&
        contextEl.closest('button') &&
        !contextEl.closest('[aria-haspopup], [role="menuitem"], [role="menu"], header')
      ) {
        return '查看';
      }
      if (trimmed === 'Type' && baseVal === '类型') {
        const pTxt = contextEl.parentElement ? readBoundedText(contextEl.parentElement, 240, 24) : '';
        if (/\band select\b|\/plan\b/i.test(pTxt)) return '键入';
      }
      if (trimmed === 'Actions' && baseVal === '操作') {
        const menuContainer = contextEl.closest('[role="menu"], [data-radix-popper-content-wrapper]');
        if (menuContainer && !contextEl.closest('[role="dialog"], [cmdk-list]')) {
          const mTxt = readBoundedText(menuContainer, 360, 32);
          if (mTxt.includes('Mentions') || mTxt.includes('提及引用') || mTxt.includes('Add Context') || mTxt.includes('添加上下文')) {
            return '快捷指令 (/)';
          }
        }
      }
      if (trimmed === 'Machine' && baseVal === '整机') {
        const rowContainer = contextEl.closest('div') && contextEl.closest('div').parentElement;
        if (rowContainer && rowContainer.querySelector && rowContainer.querySelector('[data-testid="new-sidecar-cloud-environment"]')) {
          return '运行主机';
        }
      }
      if (trimmed === 'Blocked' && baseVal === '已阻塞' && !contextEl.closest('[data-testid="conversation-row-sidebar"]')) {
        const aria = contextEl.getAttribute ? contextEl.getAttribute('aria-label') || '' : '';
        if (aria.startsWith('Blocked') || contextEl.closest('[class*="destructive"]')) {
          return '已受限';
        }
      }
      if (trimmed === 'when working') {
        const pTxt = contextEl.parentElement ? readBoundedText(contextEl.parentElement, 240, 24) : '';
        if (pTxt.includes('Global Permissions') || pTxt.includes('全局权限')) return '，适用于';
      }
      if ((trimmed === 'in this project' || trimmed === 'in this workspace') && baseVal === undefined) {
        const pTxt = contextEl.parentElement ? readBoundedText(contextEl.parentElement, 240, 24) : '';
        if (pTxt.includes('Global Permissions') || pTxt.includes('全局权限') || pTxt.includes('when working') || pTxt.includes('适用于')) {
          return trimmed === 'in this project' ? '当前项目' : '当前工作区';
        }
      }
      if (trimmed === 'Restore' && contextEl.parentElement) {
        const pTxt = readBoundedText(contextEl, 160, 16).trim();
        if (/^(?:Restore|恢复)\s+\d+\s+(?:cleared|条已清除)$/i.test(pTxt)) return '恢复 ';
      }
      if (trimmed === 'Searching' && contextEl.closest('[data-testid="agent-remote-session-search-older-banner"]')) {
        return '正在搜索 ';
      }
      if (/^Comments?$/i.test(trimmed) && contextEl.closest('[data-testid="aux-pane-floating-composer-comment-badge"]')) {
        return ' 条评论';
      }
      if (contextEl.getAttribute && contextEl.getAttribute('data-testid') === 'chat-mention-section-header') {
        if (trimmed === 'People') return '人员';
        if (trimmed === 'Agents') return '智能体';
      }
      return baseVal;
    }

    function translateContextualText(raw, trimmed, p) {
      if (!p || p.nodeType !== 1) return null;
      const closest = typeof p.closest === 'function' ? (sel) => p.closest(sel) : () => null;
      const getAttr = typeof p.getAttribute === 'function' ? (k) => p.getAttribute(k) || '' : () => '';
      const hasAttr = typeof p.hasAttribute === 'function' ? (k) => p.hasAttribute(k) : () => false;
      const hasClass = (cls) => Boolean(p.classList && typeof p.classList.contains === 'function' && p.classList.contains(cls));
      const pText = readBoundedText(p, 480, 32);

      // Bare duration & "now" inside conversation rows
      const mBareDur = trimmed.match(/^(\d+)(s|m|h|d|w|mo|yr)$/i);
      if (mBareDur) {
        const uZh = UNIT_MAP_SHORT[mBareDur[2].toLowerCase()] || mBareDur[2];
        return mBareDur[1] + uZh + (closest('[data-testid="conversation-row-sidebar"], [data-testid="conversation-row-history"]') ? '前' : '');
      }
      if (trimmed === 'now' && closest('[data-testid="conversation-row-sidebar"], [data-testid="conversation-row-history"]')) {
        return '刚刚';
      }
      if (/^(?:\d+(?:d|h|m|s)\s+)+\d+(?:d|h|m|s)$/i.test(trimmed)) {
        return formatCompactDurationZh(trimmed);
      }

      // Split "Show " + N + " more..." nodes
      if (
        pText &&
        (/^(?:Show|显示另外)\s+\d+\s+(?:more|个)(?:\.\.\.|…)?$/i.test(pText.trim()) ||
          getAttr('value').startsWith('fastpick-show-more:'))
      ) {
        if (trimmed === 'Show') return '显示另外 ';
        const mMore = trimmed.match(/^more(\.\.\.|…)?$/i);
        if (mMore) return ' 个' + (mMore[1] || '');
      }

      // Split "files changed"
      if (/^files?\s+changed$/i.test(trimmed)) {
        const gp = p.parentElement && p.parentElement !== document.body && p.parentElement !== document.documentElement ? p.parentElement : null;
        const gpText = gp ? readBoundedText(gp, 120, 16) : '';
        if (/^\d+\s*files?\s+changed\b/i.test(pText.trim()) || /^\d+\s*files?\s+changed\b/i.test(gpText.trim())) {
          return (raw.startsWith(' ') ? ' ' : '') + '个文件变更';
        }
      }
      if (/^\d+\s+Comments?$/i.test(trimmed) && closest('[data-testid="aux-pane-floating-composer-comment-badge"]')) {
        return trimmed.replace(/^(\d+)\s+Comments?$/i, '$1 条评论');
      }
      if (/^steps?$/i.test(trimmed)) {
        const gp = p.parentElement && p.parentElement !== document.body && p.parentElement !== document.documentElement ? p.parentElement : null;
        const gpText = gp ? readBoundedText(gp, 80, 12) : '';
        if (/^\d+\s*\/\s*\d+\s*steps?$/i.test(pText.trim()) || /^\d+\s*\/\s*\d+\s*steps?$/i.test(gpText.trim())) {
          return (raw.startsWith(' ') ? ' ' : '') + '步骤';
        }
      }
      if (/^(?:·\s*)?Exited with code$/i.test(trimmed)) {
        const gp = p.parentElement && p.parentElement !== document.body && p.parentElement !== document.documentElement ? p.parentElement : null;
        const gpText = gp ? readBoundedText(gp, 120, 16) : '';
        if (/Exited with code\s+-?\d+/i.test(pText) || /Exited with code\s+-?\d+/i.test(gpText)) {
          return (trimmed.startsWith('·') ? '· ' : '') + '已退出，退出码' + (raw.endsWith(' ') ? ' ' : '');
        }
      }
      if (/^more\s+(lines?|characters?|chars?|bytes?|items?),\s*truncated for display\.?$/i.test(trimmed)) {
        const uLow = trimmed.match(/^more\s+(\w+)/i)[1].toLowerCase();
        const uZh = uLow.startsWith('line') ? '行' : uLow.startsWith('char') ? '个字符' : uLow.startsWith('byte') ? '个字节' : '项';
        return (raw.startsWith(' ') ? ' ' : '') + uZh + '，已截断显示。';
      }

      // v2.36.0 Feeds / Credentials / Hover Card / Search / Sidebar contextual rules
      if (trimmed === 'Feeds' && (closest('[data-testid="feeds-button"]') || p.tagName === 'H1' || closest('[role="tooltip"], [data-testid="settings-search-results"]'))) {
        return '动态';
      }
      if (trimmed === 'Credentials' && (p.tagName === 'H1' || p.tagName === 'H2' || closest('[data-testid="settings-search-results"]'))) {
        return '凭据';
      }
      const hoverCard = closest('div') && closest('div').parentElement;
      const inHoverCard = Boolean(
        hoverCard &&
          hoverCard !== document.body &&
          hoverCard !== document.documentElement &&
          typeof hoverCard.querySelector === 'function' &&
          hoverCard.querySelector('[data-testid="conversation-hover-card-kind"]')
      );
      if (
        trimmed === 'Canceling' &&
        (closest(
          '[data-testid^="floating-composer-status-"], [data-testid="aux-pane-floating-composer-status"], [data-floating-composer-status="true"], [data-testid^="conversation-row-"], [data-testid^="feeds-"], [data-testid="feed"], [data-testid^="feed-"], [role="status"]'
        ) ||
          inHoverCard)
      ) {
        return '正在取消';
      }
      if (
        trimmed === 'Unread' &&
        (closest(
          '[data-testid^="floating-composer-status-"], [data-testid="aux-pane-floating-composer-status"], [data-floating-composer-status="true"], [data-testid^="conversation-row-"], [data-testid^="feeds-"], [data-testid="feed"], [data-testid^="feed-"], nav, aside'
        ) ||
          inHoverCard)
      ) {
        return '未读';
      }
      if (trimmed === 'Stalled' && closest('[data-testid^="conversation-row-"], [data-testid^="sidebar-agent-row-"], nav, aside')) {
        return '已停滞';
      }
      if (trimmed === 'Non-admin' && closest('[data-testid="sidebar-agents-show-item"]')) {
        return '非管理员';
      }
      if (trimmed === 'Enabling...' && (p.tagName === 'BUTTON' || closest('button, [data-testid="mcp-config-confirm"]'))) {
        return '正在启用...';
      }
      if (trimmed === 'Apply' && closest('[data-testid="plugin-theme-apply"]')) {
        return '应用';
      }
      if (trimmed === 'Message' && hasClass('font-medium') && closest('[data-testid="session-message-quote-block"]')) {
        return '消息';
      }
      if (/^React with\s+(.+)$/i.test(trimmed) && closest('[data-testid="session-reaction-details-toggle"]')) {
        return '回应 ' + trimmed.replace(/^React with\s+/i, '');
      }
      if (trimmed === 'Added' && (p.tagName === 'BUTTON' || closest('button'))) {
        return '已添加';
      }
      const attachBadge = closest('[data-testid^="aux-pane-floating-composer"]');
      if (trimmed === 'Attached' && attachBadge && /^\d+\s+Attached$/i.test(readBoundedText(attachBadge, 64, 10).trim())) {
        return ' 项已附加';
      }
      if (/^(.+?)\s+\(You\)$/i.test(trimmed) && closest('[data-session-message-id], [data-testid="session-ref-hover-messages"]')) {
        return trimmed.replace(/\s+\(You\)$/i, '（您）');
      }
      if (closest('[data-testid="credential-modal"], [data-testid^="credential-row-"], [data-testid="delete-credential-modal"], [data-testid="credential-location-select"]')) {
        const credScoped = {
          Type: '类型',
          Key: '键',
          Value: '值',
          Replace: '替换',
          'Env var': '环境变量',
          Query: '查询参数',
          Header: '请求头'
        };
        if (Object.prototype.hasOwnProperty.call(credScoped, trimmed)) return credScoped[trimmed];
        if (closest('[data-testid="delete-credential-modal"]') && trimmed === '?') return '吗？';
      }
      if (
        closest('[data-testid^="feeds-"], [data-testid="feed"], [data-testid^="feed-"]') ||
        (p.parentElement && typeof p.parentElement.querySelector === 'function' && p.parentElement.querySelector('[data-testid="feed-details-expand"]'))
      ) {
        const feedScoped = {
          Deliverable: '交付物',
          'Working...': '正在运行...',
          Earlier: '更早',
          Inspect: '检查',
          Respond: '回复',
          Link: '链接'
        };
        if (Object.prototype.hasOwnProperty.call(feedScoped, trimmed)) return feedScoped[trimmed];
      }
      const prevH3 = p.tagName === 'P' && p.previousElementSibling && p.previousElementSibling.tagName === 'H3'
        ? String(p.previousElementSibling.textContent || '').trim()
        : '';
      const parentPrevH3 =
        p.parentElement &&
        p.parentElement.tagName === 'P' &&
        p.parentElement.previousElementSibling &&
        p.parentElement.previousElementSibling.tagName === 'H3'
          ? String(p.parentElement.previousElementSibling.textContent || '').trim()
          : '';
      if (/^(?:Subagent worker|子代理工作器)$/.test(prevH3) || /^(?:Subagent worker|子代理工作器)$/.test(parentPrevH3)) {
        if (trimmed === 'Worker spawned from') return '工作器派生自 ';
        if (trimmed === 'Worker') return '工作器';
        if (trimmed === 'spawned from') return ' 派生自';
        if (trimmed === '.') return '。';
      }
      if (/^(?:Reset|重置)\s*\(\d+\s+(?:cleared|已清除)\)$/i.test(pText.trim())) {
        if (trimmed === 'Reset (') return '重置 (';
        if (trimmed === 'cleared)') return (raw.startsWith(' ') ? ' ' : '') + '已清除)';
      }
      if (trimmed === 'Show all (' && /^(?:Show all|显示全部)\s*\(\d+\)$/i.test(pText.trim())) return '显示全部 (';
      if (trimmed === 'cleared' && /^(?:Restore|恢复)\s+\d+\s+(?:cleared|条已清除)$/i.test(pText.trim())) return ' 条已清除';
      const testId = getAttr('data-testid');
      if (testId === 'agents-hide-non-admin-btn' && trimmed === 'Hide non-admin (') return '隐藏非管理员 (';
      if (testId === 'agents-show-all-btn') {
        if (trimmed === 'Show all (') return '显示全部 (';
        if (trimmed === 'hidden)') return ' 已隐藏)';
      }
      if (testId === 'settings-search-empty') {
        if (/^No settings match\s*[“"]$/i.test(trimmed)) return '没有匹配“';
        if (raw === '\u201d' || raw === '"') return '”的设置';
      }
      if (testId === 'agent-remote-session-search-empty') {
        if (/^No messages matching\s*[“"]$/i.test(trimmed)) return '没有匹配“';
        if (raw === '\u201d' || raw === '"') return '”的消息';
        if (trimmed === 'in loaded messages.') return '（仅限已加载消息）。';
        if (trimmed === '.') return '。';
      }
      if (closest('[data-testid="agent-remote-session-search-older-banner"]')) {
        if (trimmed === 'loaded') return ' 条已加载的';
        if (trimmed === 'message' || trimmed === 'messages') return '消息';
        if (/^loaded\s+messages?\s*[—–-]\s*older history available$/i.test(trimmed)) return ' 条已加载的消息 — 有更早的历史记录可用';
        if (/^messages?\s*[—–-]\s*older history available$/i.test(trimmed)) return '消息 — 有更早的历史记录可用';
        if (/^[—–-]\s*older history available$/i.test(trimmed)) return ' — 有更早的历史记录可用';
      }

      // v2.38.0 contextual split-JSX & scoped labels (personal skills, Chrome cookies, banked resets, computer control, workspace trust, call ratings)
      if (trimmed === 'A personal skill named' && /already exists\. Replace it with the selected folder\?/i.test(pText)) {
        return '名为 ';
      }
      if (trimmed === 'already exists. Replace it with the selected folder?' && (pText.includes('A personal skill named') || pText.includes('名为 '))) {
        return ' 的个人技能已存在。是否使用所选文件夹将其替换？';
      }
      if (trimmed === "Always isn't offered for" && /reach your messages, files or the web/i.test(pText)) {
        return '无法为 ';
      }
      if (/^:\s*it can reach your messages,\s*files or the web\.?$/i.test(trimmed) && /Always isn't offered for|无法为/.test(pText)) {
        return ' 提供“始终允许”：它可以访问您的消息、文件或网页。';
      }
      if (
        p.parentElement &&
        typeof p.parentElement.querySelector === 'function' &&
        p.parentElement.querySelector('[data-testid="computer-permissions-relaunch-hint"]')
      ) {
        if (trimmed === 'Already turned on') return '已开启 ';
        if (trimmed === '?' && /Already turned on|已开启/.test(pText)) return '？';
      }
      if (pText.includes('chrome://inspect/#remote-debugging')) {
        if (trimmed === 'Chrome blocked cookie access while running. Open') {
          return 'Chrome 在运行时阻止了 Cookie 访问。请在 Chrome 中打开 ';
        }
        if (trimmed === 'in Chrome, turn on remote debugging, then try again.') {
          return '，开启远程调试，然后重试。';
        }
      }
      if (trimmed === 'Import cookies from Chrome (' && /Import cookies from Chrome/i.test(pText)) {
        return '从 Chrome 导入 Cookie (';
      }
      if (trimmed === 'Opened from' && /edits here update the single shared list/i.test(pText)) {
        return '打开自 ';
      }
      if (/^[—–-]\s*edits here update the single shared list\.?$/i.test(trimmed) && /Opened from|打开自/.test(pText)) {
        return ' — 此处的编辑将更新唯一的共享列表。';
      }
      if (trimmed === 'This permanently deletes all of your' && /conversations, projects, scheduled tasks, connected plugins and settings/i.test(pText)) {
        return '这将永久删除您的所有 ';
      }
      if (/^conversations,\s*projects,\s*scheduled tasks,\s*connected plugins and settings,\s*and stops any running$/i.test(trimmed)) {
        return ' 会话、项目、定时任务、已连接插件和设置，并停止所有正在运行的 ';
      }
      if (/^\.\s*It can't be undone\.\s*Data in the desktop app and your Google account are not affected,\s*and you can keep using$/i.test(trimmed)) {
        return '。此操作无法撤销。桌面应用和您的 Google 账户中的数据不受影响，此后您仍可继续使用 ';
      }
      if (trimmed === 'afterwards.' && /Data in the desktop app|桌面应用/.test(pText)) {
        return '。';
      }
      if (closest('[data-testid="banked-reset-confirm-description"]')) {
        if (trimmed === 'This will restore your') return '这将把您的 ';
        if (trimmed === 'back to 100% using your') return ' 恢复至 100%（本次消耗您的 ';
        if (trimmed === 'soonest-expiring banked reset') return '最快过期的储备重置';
        if (trimmed === 'banked reset') return '储备重置';
        if (trimmed === 'Gemini quota reset') return 'Gemini 配额重置';
        if (/^,\s*expires\s+(.+)$/i.test(trimmed)) {
          return trimmed.replace(/^,\s*expires\s+(.+)$/i, (_, d) => '，过期时间：' + d);
        }
        if (trimmed === '). You will have') return '）。操作后您还将剩余 ';
        if (trimmed === 'no banked resets') return '0 次储备重置';
        if (/^\d+\s+banked resets?$/i.test(trimmed)) {
          return trimmed.replace(/^(\d+)\s+banked resets?$/i, '$1 次储备重置');
        }
        if (trimmed === 'remaining afterwards.') return '。';
      }
      if (closest('[data-testid="banked-reset-offer-hint"]')) {
        if (trimmed === 'You have') return '您拥有 ';
        if (trimmed === 'You have a banked reset') return '您拥有一次储备重置';
        if (/^[—–-]\s*use it now to restore 100%\.?$/i.test(trimmed)) return ' — 立即使用以恢复至 100%。';
      }
      if (trimmed === "You're in control — the agent has stopped. Finish in" && /message the agent if you want it to continue/i.test(pText)) {
        return '已由您接管 — 智能体已停止。请在 ';
      }
      if (/^,\s*then message the agent if you want it to continue\.?$/i.test(trimmed) && /agent has stopped|已停止/.test(pText)) {
        return ' 中完成操作，如需智能体继续请向其发送消息。';
      }
      if (trimmed === 'Uploading' && hasClass('truncate') && /^Uploading\s+.+\.\.\.$/i.test(pText.trim())) {
        return '正在上传 ';
      }
      if (hasClass('shrink-0') && hasClass('text-secondary-foreground') && p.parentElement && p.parentElement.classList && p.parentElement.classList.contains('flex')) {
        const d3Map = {
          Action: '操作',
          App: '应用',
          Window: '窗口',
          Element: '元素',
          'Text to type': '输入文本',
          'Text to send': '发送文本',
          To: '接收方',
          Site: '网站'
        };
        if (Object.prototype.hasOwnProperty.call(d3Map, trimmed) && pText.trim() === trimmed + ':') {
          return d3Map[trimmed];
        }
      }
      if (
        trimmed === 'Verified' &&
        hasClass('font-medium') &&
        p.parentElement &&
        typeof p.parentElement.querySelector === 'function' &&
        p.parentElement.querySelector('[data-testid="computer-confirmation-crop"], .shrink-0.text-secondary-foreground')
      ) {
        return '已验证';
      }
      if (trimmed === 'Accurate') {
        const btn = closest('button');
        const btnParentTxt = btn && btn.parentElement ? readBoundedText(btn.parentElement, 300, 24) : '';
        if (/Understood me|Natural voice|Fast replies|Clear answers|准确理解|声音自然|回复迅速/.test(btnParentTxt)) {
          return '准确';
        }
      }
      if (trimmed === 'Always' && closest('[data-testid^="computer-app-policy-select-"], [role="listbox"], [role="option"], select')) {
        const box = closest('[role="listbox"], select');
        const boxTxt = box ? readBoundedText(box, 200, 16) : '';
        if (closest('[data-testid^="computer-app-policy-select-"]') || /Ask|Never|询问|从不/.test(boxTxt)) {
          return '始终';
        }
      }
      if (trimmed === 'Hidden' && p.parentElement && /Email|电子邮件/.test(readBoundedText(p.parentElement, 200, 16))) {
        return '已隐藏';
      }
      if (trimmed === 'Import' && closest('li[data-site]')) {
        return '导入';
      }
      if (trimmed === 'Location' && p.tagName === 'SPAN' && p.nextElementSibling && p.nextElementSibling.getAttribute && p.nextElementSibling.getAttribute('role') === 'combobox') {
        return '位置';
      }
      if (trimmed === 'Queued' && closest('[data-testid="session-delivery-chip"]')) {
        return '已排队';
      }
      if (
        (trimmed === 'Trust' || trimmed === 'Untrust') &&
        closest('[data-testid="folder-trust-btn"], [data-testid="folder-untrust-btn"], [data-testid="workspace-trust-confirm-btn"], [data-testid="workspace-trust-banner-trust-btn"]')
      ) {
        return trimmed === 'Trust' ? '信任' : '取消信任';
      }

      // v2.35.1 split-node & contextual fragments (SSH, permissions guide, voice picker, browser data, Swarm, card deck, etc.)
      if ((trimmed === 'Card' || trimmed === 'of') && (testId === 'card-deck-counter' || closest('[data-testid="card-deck-counter"]'))) {
        return trimmed === 'Card' ? '卡片 ' : ' / ';
      }
      if (pText.includes('For corp passwords (such as') || pText.includes('如需使用公司密码（例如')) {
        if (trimmed === 'For corp passwords (such as') return '如需使用公司密码（例如 ';
        if (trimmed === 'or') return ' 或 ';
        if (trimmed.startsWith('), use an external SSH session')) return trimmed.replace(/^\), use an external SSH session/i, '），请使用外部 SSH 会话');
        if (trimmed.startsWith('. For non-corp passwords')) return '。对于非公司密码或 SSH 密码短语，请允许下一次提示并重新运行命令。';
      }
      if ((trimmed === 'Type' || trimmed === 'and select') && (closest('[data-testid="plan-command-fyi-alert"]') || pText.includes('generate a plan'))) {
        return trimmed === 'Type' ? '输入' : '并选择';
      }
      if (trimmed === 'and' && (pText.includes('Privacy Policy') || pText.includes('Terms of Service') || pText.includes('隐私政策'))) {
        return '以及';
      }
      if (
        trimmed === 'Variables' &&
        (closest('[data-testid="trigger-cel-tokens"], [data-testid="trigger-cel-optional-section"]') || /Target|Fields|Helpers|目标|字段/.test(pText))
      ) {
        return '变量';
      }
      if ((trimmed === 'Use' || raw === 'Use ') && (testId === 'voice-picker-use' || closest('[data-testid="voice-picker-use"]'))) {
        return '使用 ';
      }
      if (closest('[data-testid="voice-picker"]') || (typeof p.querySelector === 'function' && p.querySelector('[data-testid="voice-picker-settings-link"]'))) {
        if (trimmed.startsWith('Powered by Gemini Live')) return '由 Gemini Live 提供技术支持 · ';
        if (trimmed === 'You can change this in') return '您稍后可在 ';
        if (trimmed === 'later.') return ' 中更改。';
      }
      if (trimmed === 'No' && p.tagName === 'SPAN' && p.nextElementSibling && typeof p.nextElementSibling.matches === 'function') {
        if (p.nextElementSibling.matches('textarea[data-testid="ask-question-writein"]')) return '否';
      }
      if (trimmed === 'Missing' && /^computer-permissions-badge-/.test(testId)) return '未授权';
      if (pText.includes('macOS Privacy & Security') || pText.includes('隐私与安全性')) {
        if (trimmed === 'Click') return '点击 ';
        if (trimmed === 'to open macOS Privacy & Security.') return ' 以打开 macOS“隐私与安全性”。';
      }
      if (pText.includes('Type one above') || pText.includes('请在上方直接输入')) {
        if (trimmed === 'No hosts in') return '在 ';
        if (trimmed === 'yet. Type one above.') return ' 中暂未配置主机，请在上方直接输入。';
      }
      if (trimmed === "Couldn't connect to" && closest('[data-testid="ssh-connect-error"]')) return '无法连接到 ';
      if (trimmed === 'Layout' && p.parentElement && typeof p.parentElement.hasAttribute === 'function' && p.parentElement.hasAttribute('data-agy-layout-bar')) {
        return '布局';
      }
      if (hasAttr('data-agy-layout-option') || closest('[data-agy-layout]')) {
        if (trimmed === 'Stage') return '舞台';
        if (trimmed === 'Desktop') return '桌面';
        if (trimmed === 'Grid') return '网格';
      }
      if (trimmed === "Couldn't delete cookies for" && /cookies|Cookie/i.test(pText)) return '无法删除以下网站的 Cookie：';
      if (trimmed === '. Try again.' && (testId === 'browser-site-data-delete-error' || closest('[data-testid="browser-site-data-delete-error"]'))) {
        return '，请重试。';
      }
      if (testId === 'browser-site-data-no-match' || closest('[data-testid="browser-site-data-no-match"]')) {
        if (trimmed === 'No sites match "') return '没有匹配“';
        if (trimmed === '".') return '”的网站。';
      }
      if (trimmed === 'Inspect live bindings or record custom key chords filtered to') {
        return '查看实时按键绑定或录制自定义组合键，当前筛选范围为' + (/\s$/.test(raw) ? ' ' : '');
      }
      if (trimmed === 'commands.' && /Inspect live bindings|实时按键绑定/.test(pText)) {
        return (/^\s/.test(raw) ? ' ' : '') + '命令。';
      }
      if ((trimmed === 'Initialized with' || trimmed === 'Declared by') && p.tagName === 'SPAN' && p.nextElementSibling && p.nextElementSibling.tagName === 'CODE') {
        return trimmed === 'Initialized with' ? '初始化来源' : '声明来源';
      }
      if (trimmed === 'Messages now send immediately. Configure in') return '消息现已改为立即发送。可在';
      if (trimmed === 'In System Settings, click') return '在“系统设置”中，点击 ';
      if (trimmed === 'In System Settings, turn on') return '在“系统设置”中，开启 ';
      if (trimmed === 'Already on? Select') return '已经开启？请选择 ';
      if (getAttr('role') === 'status' && /System Settings|系统设置/.test(pText)) {
        const guide = {
          ". If it isn't in the list, drag it in from the small window next to System Settings.": '。如果列表中没有，请从“系统设置”旁的小窗口将它拖入。',
          ', choose': '，选择',
          ', then turn it on.': '，然后将其开启。',
          ', click': '，点击 ',
          ', then': '，然后',
          'drag it back in from the small window.': '从小窗口将它重新拖入。',
          click: '点击 ',
          'and add it again.': ' 重新添加。'
        };
        if (Object.prototype.hasOwnProperty.call(guide, trimmed)) return guide[trimmed];
      }
      if (
        (trimmed === 'around' || trimmed === 'on') &&
        typeof p.querySelector === 'function' &&
        p.querySelector('.font-semibold') &&
        /^(?:Daily|Weekdays|Weekly|每天|工作日|每周)/.test(pText.trim())
      ) {
        return trimmed === 'around' ? '约' : '';
      }
      if (trimmed === 'settings page.' && /its own permissions|独立权限/.test(pText)) return '设置页面中更改。';
      if (trimmed === 'selected' && closest('[data-testid="running-selection-bar"]')) return ' 项已选中';
      if (trimmed === 'Start Best-of-' && /^Start Best-of-\d+$/i.test(pText.trim())) return '启动 Best-of-';
      if (trimmed === 'Generation Steps (' && /^Generation Steps \(\d+\)$/.test(pText.trim())) return '生成步骤 (';
      if (trimmed === 'Show more (' && /^Show more \(\d+\)$/.test(pText.trim())) return '显示更多 (';
      if (trimmed === 'Show submitted (' && /^Show submitted \(\d+\)$/.test(pText.trim())) return '显示已提交 (';
      if (pText.includes('No MCP servers found for "') || pText.includes('未找到与“')) {
        if (trimmed === 'No MCP servers found for "') return '未找到与“';
        if (trimmed === '"') return '”匹配的 MCP 服务器';
      }
      if (trimmed === 'If that machine is a cloudtop, reach it via') return '如果该机器是 Cloudtop，请通过以下方式访问：';
      if (/messages sent after this turn|本轮之后发送的消息/i.test(pText)) {
        if (trimmed === 'Applies to') return '适用于 ';
        if (/^and messages sent after this turn\.?$/i.test(trimmed)) {
          return ' 及本轮之后发送的消息' + (trimmed.endsWith('.') ? '。' : '');
        }
      }
      if (trimmed === 'Hook' && /^Hook\s+(?:Json|Command|Prompt|Shell|Script|SessionStart|SessionEnd|PreToolUse|PostToolUse|PreInvocation|PostInvocation|UserPromptSubmit|SubagentStop|PreCompact)\b/i.test(pText.trim())) {
        return '钩子';
      }
      if (testId === 'post-onboarding-welcome-tip' || closest('[data-testid="post-onboarding-welcome-tip"]') || pText.includes('to switch to the Gemini app')) {
        if (trimmed === 'Press') return ' 按 ';
        if (trimmed === 'to switch to the Gemini app. Your agents keep working in the background.') {
          return ' 即可切换至 Gemini 应用。您的智能体会在后台继续运行。';
        }
      }
      if (trimmed === 'To switch accounts, sign out in the') return '如需切换账户，请在';
      if ((trimmed === 'settings page' || trimmed === 'settings page.') && /switch accounts|切换账户/.test(pText)) {
        return trimmed.endsWith('.') ? '设置页面。' : '设置页面';
      }
      if (trimmed === 'and sign in again.' && /switch accounts|切换账户/.test(pText)) return '中退出登录并重新登录。';
      if (trimmed === 'There are currently no Build with') return '当前没有可用的 Build with ';
      if (trimmed === 'plugins available.' && /Build with|当前没有可用的/.test(pText)) return ' 插件。';
      if (trimmed === 'Not referenced by any feature (' && pText.includes('Not referenced by any feature')) return '未被任何功能引用 (';
      if (trimmed === 'Only for' && /overrides Global|覆盖全局/.test(pText)) return '仅针对 ';
      if (/to use Voice|访问您的麦克风/.test(pText)) {
        if (trimmed === 'Allow') return '请允许 ';
        if (trimmed === 'to access your microphone in') return ' 在 ';
        if (trimmed === 'to use Voice.') return ' 中访问您的麦克风以使用语音功能。';
      }
      if (p.id === 'replay-label' || closest('#replay-label')) {
        const mOf = trimmed.match(/^of\s+(\d+)(?:\s*·\s*#(\d+)\s+at\s+(.+?)\s*\(\+([^)]+)\))?$/i);
        if (mOf) {
          return ' / ' + mOf[1] + (mOf[2] ? ' · #' + mOf[2] + ' 于 ' + mOf[3] + ' (+' + formatCompactDurationZh(mOf[4]) + ')' : '');
        }
        const mOver = trimmed.match(/^over\s+(.+)$/i);
        if (mOver) return ' · 历时 ' + formatCompactDurationZh(mOver[1]);
      }
      if (hasClass('o2-progt') || closest('.o2-progt')) {
        const mProg = trimmed.match(/^(\d+)\s+of\s+(\d+)$/i);
        if (mProg) return mProg[1] + ' / ' + mProg[2];
        if (/^tasks?\s+done$/i.test(trimmed)) return (raw.startsWith(' ') ? ' ' : '') + '项任务已完成';
      }
      if ((trimmed === 'thread' || trimmed === 'threads') && closest('.hv-sum')) return ' 条工作线';
      if (hasClass('chip-name') && /\s+\(you\)$/i.test(trimmed)) return trimmed.replace(/\s+\(you\)$/i, '（你）');
      if (hasClass('size') && /\d+\s+lines?$/i.test(trimmed)) return trimmed.replace(/(\d+)\s+lines?$/i, '$1 行');

      return null;
    }

    const SWARM_SCOPED_DICT = Object.assign(Object.create(null), {
      Board: '看板',
      Graph: '关系图',
      Raw: '原始数据',
      Reconnecting: '正在重连',
      Replay: '回放',
      Follow: '跟随',
      Latest: '最新',
      Channels: '频道',
      Filters: '筛选',
      Coordinator: '协调器',
      Waiting: '等待中',
      Retired: '已退役',
      Paused: '已暂停',
      'Working...': '工作中...',
      Working: '工作中',
      'Empty.': '暂无内容。',
      '(empty)': '（空）',
      stale: '已过期',
      'system:': '系统：',
      Goal: '目标',
      Team: '团队',
      Threads: '工作线',
      Now: '当前',
      Progress: '进度',
      Tasks: '任务',
      Other: '其他',
      Moving: '推进中',
      Reply: '回复',
      Frames: '画面',
      All: '全部',
      'all channels': '全部频道',
      Remote: '远程',
      updating: '更新中',
      watching: '监听中',
      stopped: '已停止',
      'Needs you': '待你处理',
      'Not started': '未开始',
      Blocked: '受阻',
      Running: '运行中',
      Done: '已完成',
      Open: '打开',
      Active: '活跃',
      Killed: '已终止',
      queued: '排队中',
      running: '运行中',
      blocked: '受阻',
      done: '已完成',
      active: '活跃',
      paused: '已暂停',
      Hive: '蜂巢',
      'Tasks done': '任务已完成',
      'Message just sent': '刚发送消息',
      'Waiting on': '等待中',
      Stuck: '已卡住',
      Resting: '休息中',
      'Latest action': '最新动作',
      Zoom: '缩放'
    });

    function translateSwarmDynamic(trimmed) {
      if (SWARM_SCOPED_DICT[trimmed] !== undefined) return SWARM_SCOPED_DICT[trimmed];
      const mEdge = trimmed.match(/^([^\s→]+)\s*→\s*([^\s:]+):\s*(\d+)\s+direct(?:,\s*(\d+)\s+via @all)?$/i);
      if (mEdge) {
        return mEdge[1] + ' → ' + mEdge[2] + '：' + mEdge[3] + ' 次直接提及' + (mEdge[4] ? '，' + mEdge[4] + ' 次通过 @all' : '');
      }
      const mOut = trimmed.match(/^(\S+)\s+\(not on the roster\)$/i);
      if (mOut) return mOut[1] + '（不在成员名单中）';
      const mBoard = trimmed.match(/^Shared\s+(.+?)\s+board(?:\s+(.*))?$/i);
      if (mBoard) return '共享 ' + mBoard[1] + ' 看板' + (mBoard[2] ? ' ' + mBoard[2] : '');
      const mRunsOn = trimmed.match(/^Runs on\s+(.+)$/i);
      if (mRunsOn) return '运行于 ' + mRunsOn[1];
      const mOpenM = trimmed.match(/^Open\s+(@?[a-z0-9][a-z0-9._-]*)$/);
      if (mOpenM) return '打开 ' + mOpenM[1];
      const mWork = trimmed.match(/^Working for\s+(@\S+)$/i);
      if (mWork) return '正在为 ' + mWork[1] + ' 工作';
      const mWaitM = trimmed.match(/^Waiting on\s+(@\S+)$/i);
      if (mWaitM) return '正在等待 ' + mWaitM[1];
      const mWaitN = trimmed.match(/^Waiting on\s+(\d+)$/i);
      if (mWaitN) return '正在等待 ' + mWaitN[1] + ' 位成员';
      const mWaiters = trimmed.match(/^(\d+)\s+waiting on\s+(@\S+)$/i);
      if (mWaiters) return mWaiters[1] + ' 位正在等待 ' + mWaiters[2];
      const mOfDone = trimmed.match(/^(\d+)\s+of\s+(\d+)\s+(?:tasks?\s+)?done$/i);
      if (mOfDone) return '已完成 ' + mOfDone[1] + ' / ' + mOfDone[2] + ' 项';
      const mBees = trimmed.match(/^(\d+)\s+bees?$/i);
      if (mBees) return mBees[1] + ' 位成员';
      const mPosts = trimmed.match(/^(\d+)\s+posts?$/i);
      if (mPosts) return mPosts[1] + ' 条消息';
      const mChip = trimmed.match(/^(\d+)\s+(stuck|needs?\s+you|in\s+review|active|working|waiting|done|threads?\s+open)$/i);
      if (mChip) {
        const k = mChip[2].toLowerCase().replace(/\s+/g, ' ');
        const mapC = {
          stuck: ' 项卡住',
          'needs you': ' 项待您处理',
          'need you': ' 项待您处理',
          'in review': ' 项审查中',
          active: ' 项活跃',
          working: ' 个工作中',
          waiting: ' 个等待中',
          done: ' 个已完成'
        };
        return mChip[1] + (mapC[k] || ' 条工作线进行中');
      }
      const mTip = trimmed.match(/^(Thinking|Latest action):\s*(.+)$/s);
      if (mTip) return (mTip[1] === 'Thinking' ? '思考中：' : '最新动作：') + mTip[2];
      if (/^seen just now$/i.test(trimmed)) return '刚刚在线';
      const mSeen = trimmed.match(/^last seen\s+(.+)\s+ago$/i);
      if (mSeen) return '最近活跃于 ' + formatCompactDurationZh(mSeen[1]) + ' 前';
      const mAlert = trimmed.match(/^@(\S+)\s+(ran out of quota|looks stuck|hit an error)(?:\s+for\s+(.+?))?(?:\s+—\s+(.+))?$/i);
      if (mAlert) {
        const k = mAlert[2].toLowerCase();
        const msg = k === 'ran out of quota' ? ' 配额已耗尽' : k === 'looks stuck' ? ' 似乎卡住了' : ' 发生错误';
        return '@' + mAlert[1] + msg + (mAlert[3] ? '（已持续 ' + formatCompactDurationZh(mAlert[3]) + '）' : '') + (mAlert[4] ? ' — ' + mAlert[4] : '');
      }
      const mExpPct = trimmed.match(/^Exporting\s+(\d+%)$/i);
      if (mExpPct) return '正在导出 ' + mExpPct[1];
      const mExpF = trimmed.match(/^(Exporting|Rendering)\s+(.+?)(?:\.\.\.|…)$/i);
      if (mExpF) return (/^Exporting/i.test(mExpF[1]) ? '正在导出 ' : '正在渲染 ') + mExpF[2] + '…';
      const mExported = trimmed.match(/^Exported\s+(.+?)\s+\((.+)\)$/i);
      if (mExported) return '已导出 ' + mExported[1] + '（' + (translateSwarmDynamic(mExported[2]) || mExported[2]) + '）';
      const mDl = trimmed.match(/^Download\s+(.+)$/i);
      if (mDl) return '下载 ' + mDl[1];
      const mReplay = trimmed.match(/^(.+?)\s+graph replay$/i);
      if (mReplay) return mReplay[1] + ' 关系图回放';
      const mNoPosts = trimmed.match(/^([^:]+):\s*No posts yet$/i);
      if (mNoPosts) return mNoPosts[1] + '：暂无消息';
      if (trimmed.includes(' · ') || trimmed.includes('\n')) {
        let changed = false;
        const lines = trimmed.split('\n').map((line) => {
          const hit = lookupRawDict(line.trim());
          if (typeof hit === 'string') {
            changed = true;
            return hit;
          }
          if (!line.includes(' · ')) return line;
          return line
            .split(' · ')
            .map((seg) => {
              const s = seg.trim();
              if (s === 'Swarm start') {
                changed = true;
                return '蜂群启动';
              }
              if (/^\d+\s+members?$/i.test(s)) {
                changed = true;
                return s.replace(/^(\d+)\s+members?$/i, '$1 位成员');
              }
              if (/^\d+\s+frames?$/i.test(s)) {
                changed = true;
                return s.replace(/^(\d+)\s+frames?$/i, '$1 帧');
              }
              if (/^\d+\s+steps?$/i.test(s)) {
                changed = true;
                return s.replace(/^(\d+)\s+steps?$/i, '$1 步');
              }
              if (/^\d+\s+unaddressed$/i.test(s)) {
                changed = true;
                return s.replace(/^(\d+)\s+unaddressed$/i, '$1 条未指定对象');
              }
              if (/^\d+\s+unread$/i.test(s)) {
                changed = true;
                return s.replace(/^(\d+)\s+unread$/i, '$1 条未读');
              }
              if (SWARM_SCOPED_DICT[s] !== undefined) {
                changed = true;
                return SWARM_SCOPED_DICT[s];
              }
              if (!s.includes(' · ') && !s.includes('\n')) {
                const sub = translateSwarmDynamic(s);
                if (sub) {
                  changed = true;
                  return sub;
                }
              }
              return seg;
            })
            .join(' · ');
        });
        if (changed) return lines.join('\n');
      }
      return null;
    }

    const EXTRA_DYNAMIC_RULES = [
      // v2.38.0 动态交互模板（储备重置、Chrome Cookie、电脑操控、工作区信任、实时浏览器、远程数据）
      [/^(\d+)\s+banked resets?\s+available$/i, (_, n) => n + ' 次可用储备重置'],
      [/^Use banked reset\s*\((\d+)\s+left\)$/i, (_, n) => '使用储备重置（剩余 ' + n + ' 次）'],
      [/^Always allow\s+(.+?)\s+\(still asks before deleting or sending\)$/i, (_, t) => '始终允许 ' + t + '（删除或发送前仍会询问）'],
      [/^Never allow\s+(.+)$/i, (_, t) => '从不允许 ' + t],
      [/^Permission for\s+(.+)$/i, (_, t) => t + ' 的权限'],
      [/^Changes take effect after restarting\s+(.+?)\.?$/i, (_, app) => '更改将在重启 ' + app + ' 后生效。'],
      [/^Clone from\s+(.+)$/i, (_, t) => '从 ' + t + ' 克隆'],
      [/^Controls permissions for\s+(.+?)\s+conversations\.?$/i, (_, s) => '控制 ' + s + ' 会话的权限。'],
      [/^Delete [Aa]ll\s+(.+?)\s+[Dd]ata(\?)?$/i, (_, t, q) => '删除所有 ' + t + ' 数据' + (q ? '？' : '')],
      [/^Permanently delete your\s+(.+?)\s+conversations,\s*projects,\s*scheduled tasks,\s*connected plugins and settings\.\s*Data in the desktop app and your Google account are not affected\.?$/i, (_, s) => '永久删除您的 ' + s + ' 会话、项目、定时任务、已连接插件和设置。桌面应用和您的 Google 账户中的数据不受影响。'],
      [/^Enter your\s+(.+?)\s+to continue to OAuth sign-in\.?$/i, (_, f) => '请输入您的 ' + f + ' 以继续 OAuth 登录。'],
      [/^Your connection expired\.\s*Enter your\s+(.+?)\s+to reconnect\.?$/i, (_, f) => '您的连接已过期。请输入您的 ' + f + ' 以重新连接。'],
      [/^Enter your\s+(.+?)\s+to connect an account\.?$/i, (_, f) => '请输入您的 ' + f + ' 以连接账户。'],
      [/^Keyboard input for\s+(.+)$/i, (_, t) => t + ' 的键盘输入'],
      [/^Live tab of\s+(.+)$/i, (_, t) => t + ' 的实时标签页'],
      [/^Location:\s*(.+)$/i, (_, loc) => '位置：' + loc],
      [/^Relaunch\s+(.+?)\s+for\s+(.+)$/i, (_, app, t) => '为 ' + t + ' 重新启动 ' + app],
      [/^Sign in to\s+(.+?)\s+\((.+)\)$/i, (_, app, s) => '登录 ' + app + ' (' + s + ')'],
      [/^Trust folders in\s+(.+?)\?$/i, (_, name) => '信任 ' + name + ' 中的文件夹？'],
      [/^Trust\s+(.+)$/i, (_, t) => '信任 ' + t],
      [/^Untrust\s+(.+)$/i, (_, t) => '取消信任 ' + t],
      [/^Upload\s+(.+?)\s+to Remote$/i, (_, name) => '将 ' + name + ' 上传到远程'],
      [/^(.+?)\s+uploaded to Remote$/i, (_, name) => name + ' 已上传到远程'],
      [/^Verified by\s+(.+)$/i, (_, app) => '已由 ' + app + ' 验证'],
      [/^Import cookies from Chrome\s*\((.+)\)$/i, (_, profile) => '从 Chrome 导入 Cookie (' + profile + ')'],

      // v2.37.0 动态交互模板（主题应用、远程自动化、登录重试与链接标题）
      [/^Add & apply\s+(.+)$/i, (_, name) => '添加并应用 ' + name],
      [/^Enable & apply\s+(.+)$/i, (_, name) => '启用并应用 ' + name],
      [/^Edit\s+(.+?)\s+in chat$/i, (_, name) => '在对话中编辑 ' + name],
      [/^Retry loading sign-in for\s+(.+)$/i, (_, name) => '重试加载 ' + name + ' 的登录'],
      [/^Couldn't load\s+(?:(.+?)\s+)?link title$/i, (_, prov) => (prov ? '无法加载 ' + prov + ' 链接标题' : '无法加载链接标题')],
      [/^You don't have access to this\s+(?:(.+?)\s+)?link,\s*so its title couldn't be added\.?$/i, (_, prov) => (prov ? '您无权访问此 ' + prov + ' 链接，因此无法添加其标题。' : '您无权访问此链接，因此无法添加其标题。')],
      [/^Timed out fetching the\s+(?:(.+?)\s+)?link's title\.?$/i, (_, prov) => (prov ? '获取 ' + prov + ' 链接标题超时。' : '获取链接标题超时。')],
      [/^Couldn't fetch the\s+(?:(.+?)\s+)?link's title\.?$/i, (_, prov) => (prov ? '无法获取 ' + prov + ' 链接标题。' : '无法获取链接标题。')],

      // v2.36.0 动态交互模板（回复、搜索匹配、讨论串、表情回应、附件、动态与凭据管理）
      [/^(\d+)\s+repl(?:y|ies)$/i, (_, n) => n + ' 条回复'],
      [/^(\d+\+?)\s+match(?:es)?$/i, (_, n) => n + ' 个匹配项'],
      [/^Scroll to Bottom\s*\((\d+)\s+unread\)$/i, (_, n) => '滚动到底部 (' + n + ' 条未读)'],
      [/^Sort and filter conversations\s*\((\d+)\s+active\)$/i, (_, n) => '排序和筛选会话（' + n + ' 个生效中）'],
      [/^Reply in thread to\s+(.+)$/i, (_, who) => '在讨论串中回复 ' + who],
      [/^Copied link to\s+(.+)$/i, (_, t) => '已复制 ' + t + ' 的链接'],
      [/^Copy link to\s+(.+)$/i, (_, t) => '复制 ' + t + ' 的链接'],
      [/^Open thread:\s*(.+)$/i, (_, title) => '打开讨论串：' + title],
      [/^Open thread\s+(.+)$/i, (_, title) => '打开讨论串 ' + title],
      [/^Thread:\s*(.+)$/i, (_, title) => '讨论串：' + title],
      [/^(Thread|Topic)\s+([A-Za-z0-9_-]{4,})$/i, (_, kind, id) => (/^thread$/i.test(kind) ? '讨论串 ' : '主题 ') + id],
      [/^(.+?)\s+\((\d+)\),\s*click to remove your reaction$/i, (_, r, n) => translateReactionLabelZh(r) + ' (' + n + ')，点击移除您的回应'],
      [/^Remove\s+(.+?)\s+reaction$/i, (_, r) => '移除 ' + translateReactionLabelZh(r) + ' 回应'],
      [/^You reacted with\s+(.+)$/i, (_, r) => '您回应了 ' + translateReactionLabelZh(r)],
      [/^(.+?)\s+reacted with\s+(.+)$/i, (_, who, r) => who + ' 回应了 ' + translateReactionLabelZh(r)],
      [/^Preview\s+(.+)$/i, (m, item) => (/^unavailable\b/i.test(item.trim()) ? m : '预览 ' + item)],
      [/^Adding\.\.\.\s*(.+)$/i, (_, item) => '正在添加 ' + item],
      [/^Added\s+(.+?)\s+and installed\s+(.+?)\.?$/i, (_, a, b) => '已添加 ' + a + ' 并安装 ' + b + '。'],
      [/^Added\s+(.+)$/i, (_, item) => '已添加 ' + item],
      [/^Retry uploading\s+(.+)$/i, (_, item) => '重试上传 ' + item],
      [/^Upload failed for\s+(.+)$/i, (_, item) => item + ' 上传失败'],
      [/^Upload error:\s*(.+)$/i, (_, err) => '上传错误：' + err],
      [/^Attachment error:\s*(.+)$/i, (_, err) => '附件错误：' + err],
      [/^Uploading\s+(.+?)(\.\.\.|…)?$/i, (_, item, ell) => '正在上传 ' + item + (ell || '')],
      [/^View\s+(.+?)\s+full screen$/i, (_, item) => '全屏查看 ' + item],
      [/^Screenshot for\s+(.+)$/i, (_, t) => t + ' 的截图'],
      [/^Details for\s+(.+)$/i, (_, t) => t + ' 的详情'],
      [/^Maximum\s+(\d+)\s+attachments reached$/i, (_, n) => '已达到最大附件数量限制 (' + n + ' 个)'],
      [/^Permission:\s*(.+)$/i, (_, p) => '权限：' + p],
      [/^Looks good on\s+(.+?)\s+[—–-]\s+go ahead and proceed\.?$/i, (_, item) => item + ' 看起来不错 — 请继续执行。'],
      [/^Running\s+[“"](.+?)[”"]\s+now$/i, (_, name) => '正在立即运行“' + name + '”'],
      [/^Run failed:\s*(.+)$/i, (_, err) => '运行失败：' + err],
      [/^Automation error:\s*(.+)$/i, (_, err) => '自动化错误：' + err],
      [/^Environment paused\.\s*Click to resume it and load the\s+(.+?)\.?$/i, (_, t) => '环境已暂停。点击恢复以加载 ' + t + '。'],
      [/^Hid\s+(.+?)\s+from sidebar$/i, (_, name) => '已从侧边栏隐藏 ' + name],
      [/^Show in Sidebar\s*\((\d+)\/(\d+)\)$/i, (_, a, b) => '在侧边栏中显示 (' + a + '/' + b + ')'],
      [/^(.+?)\s+waiting on you$/i, (_, name) => name + ' 等待您处理'],
      [/^(.+?)\s+needing your input$/i, (_, name) => name + ' 需要您的输入'],
      [/^(.+?)\s+[—–-]\s+restore split view$/i, (_, lbl) => {
        const l = lbl.trim();
        const lZh = l === 'Canceling' ? '正在取消' : l === 'Unread' ? '未读' : lookupRawDict(l) || l;
        return lZh + ' — 恢复拆分视图';
      }],
      [/^(\d+)\s+agents?\s+working quietly in the background\.\s*Anything that needs your input will show up here\.?$/i, (_, n) => n + ' 个智能体正在后台静默运行。需要您输入的任何事项都会显示在这里。'],
      [/^(.+?)\s+\(Disabled\)$/i, (_, name) => name + '（已禁用）'],
      [/^(.+?)\s+\(Remote\)$/i, (_, name) => name + '（远程）'],
      [/^(.+?)\s+\(experimental\)$/i, (_, name) => name + '（实验性）'],
      [/^Plugin:\s*(.+)$/i, (_, name) => '插件：' + name],
      [/^Project:\s*(.+)$/i, (_, name) => '项目：' + name],
      [/^Retry loading\s+(.+?)\s+configuration$/i, (_, name) => '重试加载 ' + name + ' 配置'],
      [/^Couldn't load plugin configuration:\s*(.+)$/i, (_, err) => '无法加载插件配置：' + err],
      [/^Configure\s+(.+?),\s*values missing$/i, (_, name) => '配置 ' + name + '（缺少必需值）'],
      [/^Replace environment variable:\s*(.+)$/i, (_, name) => '替换环境变量：' + name],
      [/^Replace secret:\s*(.+)$/i, (_, name) => '替换密钥：' + name],
      [/^Add\s+(environment variable|network secret):\s*(.+)$/i, (_, kind, name) => (/^environment/i.test(kind) ? '添加环境变量：' : '添加网络密钥：') + name],
      [/^(Cookie name|Query param)\s+is required\.$/i, (_, f) => (/^cookie/i.test(f) ? '必须填写 Cookie 名称。' : '必须填写查询参数。')],
      [/^Please fill in all required fields:\s*(.+)$/i, (_, fields) => '请填写所有必填字段：' + fields],
      [/^Failed to save configuration:\s*(.+)$/i, (_, err) => '保存配置失败：' + err],
      [/^Environment variable\s+"(.+?)"\s+is reserved by the system and cannot be used\.\s*Choose a different\s+(key|name)\.?$/i, (_, name, field) => '环境变量“' + name + '”为系统保留名称，无法使用。请选择其他' + (/^key$/i.test(field) ? '键' : '名称') + '。'],
      [/^Environment variable\s+"(.+?)"\s+is already used by\s+(.+?)\s+in this scope\.\s*Choose a different\s+(key|name)\s+or\s+(delete|replace|update)\s+the existing credential\.?$/i, (_, name, owner, field, act) => {
        const ownerZh = owner.replace(/^an Environment Variable/i, '环境变量').replace(/^a Network Secret/i, '网络密钥').replace(/^another credential$/i, '其他凭据');
        const aZh = /^delete$/i.test(act) ? '删除' : /^replace$/i.test(act) ? '替换' : '更新';
        return '环境变量“' + name + '”在此范围内已被 ' + ownerZh + ' 使用。请选择其他' + (/^key$/i.test(field) ? '键' : '名称') + '或' + aZh + '现有凭据。';
      }],
      [/^Compare responses from\s+(\d+)\s+models side-by-side to find the best result\.?$/i, (_, n) => '并排对比 ' + n + ' 个模型的回复，找出最佳结果。'],
      [/^Conflicts with\s+"(.+?)"\s*\(press Enter to replace\)$/i, (_, name) => '与“' + name + '”冲突（按 Enter 替换）'],
      [/^Conflicts with\s+"(.+?)"\s*\((.+?)\)$/i, (_, name, r) => '与“' + name + '”冲突（' + r + '）'],
      [/^Conflicts with\s+"(.+?)"$/i, (_, name) => '与“' + name + '”冲突'],
      [/^Conflict:\s*also assigned to\s+(.+)$/i, (_, name) => '冲突：同时分配给 ' + name],
      [/^(.+?)\s+[—–-]\s+(Inserts|Toggles):\s*(.+)$/, (_, desc, kind, code) => desc + ' — ' + (/^Inserts$/i.test(kind) ? '插入：' : '切换：') + code],
      [/^You have\s+(\d+)\s+conversations? in progress\.\s*Updating will cancel them and you'll need to manually restart them\.?$/i, (_, n) => '您有 ' + n + ' 个正在进行的会话。更新将取消它们，之后您需要手动重新启动。'],
      [/^You have\s+(\d+)\s+conversations? in progress\.\s*Updating will interrupt them,\s*and they will automatically resume once the update completes\.?$/i, (_, n) => '您有 ' + n + ' 个正在进行的会话。更新将暂时中断它们，更新完成后会自动恢复。'],
      [/^Reset\s*\((\d+)\s+cleared\)$/i, (_, n) => '重置 (' + n + ' 已清除)'],
      [/^Show all\s*\((\d+)\)$/i, (_, n) => '显示全部 (' + n + ')'],
      [/^Restore\s+(\d+)\s+cleared$/i, (_, n) => '恢复 ' + n + ' 条已清除'],
      [/^Hide non-admin\s*\((\d+)\)$/i, (_, n) => '隐藏非管理员 (' + n + ')'],
      [/^Show all\s*\((\d+)\s+hidden\)$/i, (_, n) => '显示全部 (' + n + ' 已隐藏)'],
      [/^Forked from\s+(.+)$/i, (_, title) => '分支自 ' + title],
      [/^No settings match\s+[“"](.+?)[”"]$/i, (_, q) => '没有匹配“' + q + '”的设置'],
      [/^No messages matching\s+[“"](.+?)[”"]\s+in loaded messages\.?$/i, (_, q) => '没有匹配“' + q + '”的消息（仅限已加载消息）。'],
      [/^Searching\s+(\d+)\s+loaded messages?\s*[—–-]\s*older history available$/i, (_, n) => '正在搜索 ' + n + ' 条已加载的消息 — 有更早的历史记录可用'],
      [/^(\d+)\s+Attached$/, (_, n) => n + ' 项已附加'],

      // v2.35.1 模型可用性、下架日期预告、配额与工具调用截断/退出码模板
      [/^(.+?)\s+is\s+(currently|now)\s+available\s+(to|on)\s+(.+?)\.\s+(.+?)\s+will no longer be available on your current plan starting on\s+(.+?)(\.)?$/i, (_, model, timing, _p, aud, m2, dateStr, dot) => formatModelAvailabilityZh(model, timing, aud) + '。' + (/^it$/i.test(m2.trim()) ? '它' : m2.trim()) + ' 将自 ' + formatEnglishDateZh(dateStr) + ' 起不再在您当前的方案中提供' + (dot ? '。' : '')],
      [/^(.+?)\s+is\s+(currently|now)\s+available\s+(to|on)\s+(.+?)\.\s+Third-party model access will no longer be available(?:\s+on your current plan)?\s+starting on\s+(.+?)(\.)?$/i, (m, model, timing, _p, aud, dateStr, dot) => formatModelAvailabilityZh(model, timing, aud) + '。第三方模型访问权限将自 ' + formatEnglishDateZh(dateStr) + (/on your current plan/i.test(m) ? ' 起不再在您当前的方案中提供' : ' 起不再提供') + (dot ? '。' : '')],
      [/^(.+?)\s+is\s+(currently|now)\s+available\s+(to|on)\s+(.+?)(\.)?$/i, (_, model, timing, _p, aud, dot) => formatModelAvailabilityZh(model, timing, aud) + (dot ? '。' : '')],
      [/^Third-party model access will no longer be available(?:\s+on your current plan)?\s+starting on\s+(.+?)(\.)?$/i, (m, dateStr, dot) => '第三方模型访问权限将自 ' + formatEnglishDateZh(dateStr) + (/on your current plan/i.test(m) ? ' 起不再在您当前的方案中提供' : ' 起不再提供') + (dot ? '。' : '')],
      [/^(.+?)\s+will no longer be available on your current plan starting on\s+(.+?)(\.)?$/i, (_, model, dateStr, dot) => model + ' 将自 ' + formatEnglishDateZh(dateStr) + ' 起不再在您当前的方案中提供' + (dot ? '。' : '')],
      [/^Use\s+(.+?)\s+for better quality with lower quota usage\.(?:\s*Leaving on\s+(.+?)(\.)?)?$/i, (m, model, dateStr, dot) => {
        const base = '建议使用 ' + model.trim() + '，以更低的配额消耗获得更佳质量。';
        if (!dateStr) return base;
        const dFmt = formatEnglishDateZh(dateStr.replace(/\.$/, ''));
        return base + '将于 ' + dFmt + (/[\u4e00-\u9fff]$/.test(dFmt) ? '' : ' ') + '下线' + (dot || /\.$/.test(m.trim()) ? '。' : '');
      }],
      [/^Use\s+(.+?)\s+for better quality(?:\s+and faster responses)?\.(?:\s*Leaving on\s+(.+?)(\.)?)?$/i, (m, model, dateStr, dot) => {
        const base = '建议使用 ' + model.trim() + (/and faster responses/i.test(m) ? '，兼顾更佳质量与更快响应。' : ' 以获得更佳质量。');
        if (!dateStr) return base;
        const dFmt = formatEnglishDateZh(dateStr.replace(/\.$/, ''));
        return base + '将于 ' + dFmt + (/[\u4e00-\u9fff]$/.test(dFmt) ? '' : ' ') + '下线' + (dot || /\.$/.test(m.trim()) ? '。' : '');
      }],
      [/^Use\s+(.+?)\s+instead\.(?:\s*Leaving on\s+(.+?)(\.)?)?$/i, (m, model, dateStr, dot) => {
        const base = '建议改用 ' + model.trim() + '。';
        if (!dateStr) return base;
        const dFmt = formatEnglishDateZh(dateStr.replace(/\.$/, ''));
        return base + '将于 ' + dFmt + (/[\u4e00-\u9fff]$/.test(dFmt) ? '' : ' ') + '下线' + (dot || /\.$/.test(m.trim()) ? '。' : '');
      }],
      [/^Leaving on\s+([A-Za-z]+\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,\s*\d{4})?|\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\.?(?:\s+\d{4})?|\d{4}-\d{2}-\d{2})(\.)?$/i, (_, dateStr, dot) => {
        const dFmt = formatEnglishDateZh(dateStr);
        return '将于 ' + dFmt + (/[\u4e00-\u9fff]$/.test(dFmt) ? '' : ' ') + '下线' + (dot ? '。' : '');
      }],
      [/^(.+?)\s+is no longer available\.\s+Runs use\s+(.+?)\s+instead\.?$/i, (_, o, n) => o + ' 已不再可用，运行时将改用 ' + n + '。'],
      [/^(.+?)\s+is no longer available\.\s+Runs will fail until you pick another model\.?$/i, (_, o) => o + ' 已不再可用，在您选择其他模型之前运行将会失败。'],
      [/^The original\s+(.+?)\s+model for advanced workflows\.?$/i, (_, model) => '适用于高级工作流的初代 ' + model + ' 模型'],
      [/^Models within this group:\s*(.+)$/i, (_, models) => '此分组包含的模型：' + models],
      [/^You have hit your (weekly|daily|monthly|\d+-hour) limit,\s*it (?:will refresh|refreshes) in (.+?)\.\s*If on a supported paid plan, you can use AI credits in the interim(?:\s*(or upgrade to a higher tier))?\.?$/i, (_, unit, when, upgrade) => {
        const l = unit.toLowerCase();
        const uSc = l === 'weekly' ? '每周额度' : l === 'daily' ? '每日额度' : l === 'monthly' ? '每月额度' : ' ' + l.replace(/-hour$/i, '') + ' 小时';
        return '您已达到' + uSc + '限制，将于 ' + (formatUsageDurationZh(when) || when) + '后刷新。若您使用受支持的付费计划，可在此期间使用 AI 额度' + (upgrade ? '，或升级至更高层级' : '') + '。';
      }],
      [/^You have hit your (weekly|daily|monthly|\d+-hour) limit,\s*(?:so\s+)?the (weekly|daily|monthly|\d+-hour) limit does not currently apply\.\s*Your (?:weekly|daily|monthly|\d+-hour) limit will (?:(fully)\s+)?refresh in (.+?)\.?$/i, (_, hit, other, fully, when) => {
        const lbl = (w) => {
          const l = w.toLowerCase();
          return l === 'weekly' ? '每周额度' : l === 'daily' ? '每日额度' : l === 'monthly' ? '每月额度' : l.replace(/-hour$/i, '') + ' 小时';
        };
        return '您已达到' + lbl(hit) + '限制，' + lbl(other) + '限制目前不适用。您的' + lbl(hit) + '限制将于 ' + (formatUsageDurationZh(when) || when) + '后' + (fully ? '完全刷新' : '刷新') + '。';
      }],
      [/^For paid Pro plans,\s*(.+?)\s+quota is separate\.\s*Higher\s+\1\s+quota\s*\(included as part of the larger\s+(.+?)\s+quota bucket\)\s*is available on Ultra plans\.?$/i, (_, m, b) => '在 Pro 付费方案中，' + m + ' 配额独立计算。Ultra 方案提供更高的 ' + m + ' 配额（包含在更大的 ' + b + ' 配额池中）。'],
      [/^You can upgrade to (?:a|the)\s+(higher\s+)?(.+?)\s+plan to receive (?:(the highest)|higher) rate limits\.?$/i, (_, h, plan, highest) => '您可以升级到' + (h ? '更高级别的 ' : '') + plan + ' 计划以获得' + (highest ? '最高的速率限制。' : '更高的速率限制。')],
      [/^Refreshes in (.+?)\.?$/i, (_, when) => {
        if (/^less than a minute$/i.test(when.trim())) return '不到 1 分钟后刷新';
        if (/^a few seconds$/i.test(when.trim())) return '几秒后刷新';
        const d = formatUsageDurationZh(when);
        return d ? d + '后刷新' : 'Refreshes in ' + when;
      }],
      [/^(\.\.\.\s*)?([\d,]+)\s+more\s+(lines?|characters?|chars?|bytes?|items?),\s*truncated for display\.?$/i, (_, ell, num, unit) => {
        const uLow = unit.toLowerCase();
        const uZh = uLow.startsWith('line') ? '行' : uLow.startsWith('char') ? '个字符' : uLow.startsWith('byte') ? '个字节' : '项';
        return (ell ? '... ' : '') + '还有 ' + num + ' ' + uZh + '，已截断显示。';
      }],
      [/^(\.\.\.\s*)?truncated for display\.?$/i, (_, ell) => (ell ? '... ' : '') + '已截断显示。'],
      [/^(?:(·\s*))?Exit code\s+(-?\d+)$/i, (_, dot, code) => (dot ? '· ' : '') + '退出码 ' + code],
      [/^(?:(·\s*))?Exited with signal\s+([A-Za-z0-9_+-]+)$/i, (_, dot, sig) => (dot ? '· ' : '') + '已因信号 ' + sig + ' 退出'],

      // 问候语、权限询问、插件/MCP/Git/浏览器/账号动态规则
      [/^Hey\s+(.+?),\s+what should we build today\??$/i, (_, name) => (name.trim().toLowerCase() === 'there' ? '嗨，今天我们要构建什么？' : '嗨 ' + name.trim() + '，今天我们要构建什么？')],
      [/^Welcome back,\s*(.+?)\.\s*Where should we pick up\??$/i, (_, name) => '欢迎回来，' + name.trim() + '。我们从哪里继续？'],
      [/^Good to see you,\s*(.+?)\.\s*What's next\??$/i, (_, name) => '很高兴见到您，' + name.trim() + '。接下来做什么？'],
      [/^Hi\s+(.+?),\s+what can we get done today\??$/i, (_, name) => '嗨 ' + name + '，今天有什么我们可以一起完成的？'],
      [/^(.+?),\s+voice\s+(\d+)\s+of\s+(\d+)$/i, (_, name, cur, tot) => name + '，音色 ' + cur + ' / ' + tot],
      [/^Voice\s+speed,\s+([0-9.]+x)$/i, (_, spd) => '语速，' + spd],
      [/^Waiting for (\d+) timers$/i, (_, n) => '正在等待 ' + n + ' 个计时器'],
      [/^Waiting for timer$/i, () => '正在等待计时器'],
      [/^(\d+)\s+tools?\s+·\s+sign in for more$/i, (_, n) => n + ' 个工具 · 登录以获取更多'],
      [/^(Rules|Skills|Mcp Tools):\s*([\d,]+)\s+tokens$/i, (_, k, n) => ({ Rules: '规则', Skills: '技能', 'Mcp Tools': 'MCP 工具' }[k] || k) + '：' + n + ' Token'],
      [/^Exceeded the rules token budget\.\s+Full rule content\s+\(([\d,]+)\s+tokens?\)\s+was replaced with a lightweight file-path pointer in context\.$/i, (_, n) => '已超出规则 Token 预算。完整规则内容 (' + n + ' 个 Token) 已在上下文中替换为轻量级文件路径指针。'],
      [/^All tools in this MCP server\s+\(([\d,]+)\s+tokens?\)\s+exceeded the customization budget and were excluded from context\.$/i, (_, n) => '此 MCP 服务器中的所有工具 (' + n + ' 个 Token) 均已超出自定义项预算，并已从上下文中排除。'],
      [/^(\d+)\s+tools?\s+in this MCP server\s+\(([\d,]+)\s+tokens?\)\s+exceeded the customization budget and were excluded from context\.$/i, (_, c, n) => '此 MCP 服务器中有 ' + c + ' 个工具 (' + n + ' 个 Token) 超出自定义项预算，并已从上下文中排除。'],
      [/^Exceeded the customization token budget\s+\(([\d,]+)\s+tokens?\)\s+and was excluded from context\.$/i, (_, n) => '超出自定义项 Token 预算 (' + n + ' 个 Token)，已从上下文中排除。'],
      [/^(Save rule to always allow|Allow)\s+(.+?)\?$/i, (_, verb, act) => {
        const actMap = {
          'read access to this path': '读取此路径',
          'write access to this path': '写入此路径',
          'read/write access to this path': '读写此路径',
          'reading this url': '读取此网址',
          'executing actions on this url': '在此网址上执行操作',
          'browser downloads from this site': '从此网站进行浏览器下载',
          'running this command': '运行此命令',
          'running this command outside the sandbox': '在沙箱外运行此命令',
          'using this mcp tool': '使用此 MCP 工具',
          'a one-time administrator (uac) elevation': '一次性管理员 (UAC) 提权',
          'access to this resource': '访问此资源',
          'the browser agent to download a file': '浏览器智能体下载文件'
        };
        const t = actMap[act.trim().toLowerCase()] || act.trim();
        const sep = actMap[act.trim().toLowerCase()] ? '' : ' ';
        return (/^Save/i.test(verb) ? '是否保存规则以始终允许' : '是否允许') + sep + t + '？';
      }],
      [/^Conflicts with your configured Ask permission:\s*(.+)$/i, (_, d) => '与您配置的“询问”权限冲突：' + d],
      [/^Requires manual confirmation:\s*(.+)$/i, (_, d) => '需要手动确认：' + d],
      [/^Open the\s+(.+?)\s+plugin$/i, (_, name) => '打开 ' + name + ' 插件'],
      [/^Managed by the\s+(.+?)\s+plugin$/i, (_, name) => '由 ' + name + ' 插件管理'],
      [/^App view for\s+(.+)$/i, (_, name) => name + ' 的应用视图'],
      [/^Open\s+(.+?)\s+skill$/i, (_, name) => '打开 ' + name + ' 技能'],
      [/^Open Subagent:\s*(.+)$/i, (_, name) => '打开子代理：' + name],
      [/^Stream and control\s+(.+?)\s+directly in the side pane\.?$/i, (_, name) => '直接在侧边面板中流式传输与控制 ' + name + '。'],
      [/^Applies to \/btw and messages sent after this turn\.?$/i, () => '适用于 /btw 及本轮之后发送的消息'],
      [/^Applies to messages sent after this turn\.?$/i, () => '适用于本轮之后发送的消息'],
      [/^Add bundle\s+(.+)$/i, (_, name) => '添加套件 ' + name],
      [/^Add\s*\((\d+)\)$/i, (_, n) => '添加 (' + n + ')'],
      [/^(\d+)\s+plugins?,\s*all already installed\.\s+Adding the bundle installs plugins it gains later\.?$/i, (_, n) => n + ' 个插件，均已安装。添加套件后将自动安装后续新增的插件。'],
      [/^(\d+)\s+plugins?\.\s+Adding the bundle installs plugins it gains later\.?$/i, (_, n) => n + ' 个插件。添加套件后将自动安装后续新增的插件。'],
      [/^(\d+)\s+plugins?\.\s+Add bundle installs (it|all of them)\.?$/i, (_, n, t) => n + ' 个插件。添加套件将安装' + (/^it$/i.test(t) ? '该插件。' : '全部插件。')],
      [/^(\d+)\s+plugins?\.\s+Add bundle installs\s+(\d+);\s*the ones you already have stay as they are\.?$/i, (_, n, b) => n + ' 个插件。添加套件将安装其中 ' + b + ' 个；您已安装的插件将保持不变。'],
      [/^Add shortcut for\s+(.+)$/i, (_, cmd) => '为 ' + (lookupRawDict(cmd) || cmd) + ' 添加快捷键'],
      [/^Remove shortcut\s+(.+?)\s+for\s+(.+)$/i, (_, key, cmd) => '移除 ' + (lookupRawDict(cmd) || cmd) + ' 的快捷键 ' + key],
      [/^Shortcut\s+(.+?)\s+for\s+(.+)$/i, (_, key, cmd) => (lookupRawDict(cmd) || cmd) + ' 的快捷键 ' + key],
      [/^Reset\s+(.+?)\s+to default$/i, (_, cmd) => '将 ' + (lookupRawDict(cmd) || cmd) + ' 重置为默认值'],
      [/^Move to Group:\s*(.+)$/i, (_, grp) => '移动到分组：' + grp],
      [/^Move to\s+(.+)$/, (_, dest) => {
        const d = lookupRawDict(dest);
        return '移动到' + (d && /^[\u3400-\u9fff]/.test(d) ? '' : ' ') + (d || dest);
      }],
      [/^Remove from\s+(.+)$/, (_, target) => '从 ' + (lookupRawDict(target) || target) + ' 移除'],
      [/^Remove\s+(.+?)\s+from (Recent|list)$/i, (_, item, w) => (/^Recent/i.test(w) ? '从最近列表中移除 ' : '从列表中移除 ') + item],
      [/^More (?:options|actions) for\s+(.+)$/i, (_, t) => t + ' 的更多操作'],
      [/^Revoke all:\s*(.+)$/, (_, t) => '全部撤销：' + t],
      [/^Revoke:\s*(.+)$/, (_, t) => '撤销：' + t],
      [/^Dismiss:\s*(.+)$/, (_, t) => '忽略：' + t],
      [/^All (.+?) will be revoked\. The plugin will ask before doing this again\.$/, (_, t) => '将撤销全部 ' + t + '。插件在再次执行此操作前会先征求您的同意。'],
      [/^Sign in to\s+(.+?)\s+remotely$/i, (_, t) => '远程登录 ' + t],
      [/^Sign in to\s+(.+)$/i, (_, t) => '登录 ' + t],
      [/^Stop\s+(\d+)\s+selected$/i, (_, n) => '停止所选的 ' + n + ' 项'],
      [/^Stop (\d+) items?\?$/i, (_, n) => '确定要停止 ' + n + ' 个项目吗？'],
      [/^Stop\s+(\d+)\s+agents?\?$/i, (_, n) => '要停止 ' + n + ' 个智能体吗？'],
      [/^Run\s+(.+?)\s+now$/i, (_, item) => '立即运行 ' + item],
      [/^View Diff for\s+(.+)$/i, (_, t) => '查看 ' + t + ' 的差异'],
      [/^View (\d+) help(?: items?)? and (\d+) side questions?$/i, (_, h, s) => '查看 ' + h + ' 条帮助和 ' + s + ' 个侧边提问'],
      [/^View\s+(\d+)\s+help(?:\s+items?)?$/i, (_, n) => '查看 ' + n + ' 条帮助'],
      [/^View\s+(\d+)\s+side questions?$/i, (_, n) => '查看 ' + n + ' 个侧边提问'],
      [/^Go to (page|slide)\s+(\d+)$/i, (_, k, n) => (/^page/i.test(k) ? '跳转到第 ' + n + ' 页' : '跳转到第 ' + n + ' 张幻灯片')],
      [/^Go to turn\s+(\d+)\s+of\s+(\d+)$/i, (_, a, b) => '跳转到第 ' + a + ' / ' + b + ' 轮'],
      [/^Plan,\s*(\d+)\s+of\s+(\d+)\s+steps?\s+done$/i, (_, a, b) => '计划，已完成 ' + a + ' / ' + b + ' 步'],
      [/^Playback speed\s+([0-9.]+x)$/i, (_, spd) => '播放速度 ' + spd],
      [/^(\d+)\s+MCP servers? failed to start$/i, (_, n) => n + ' 个 MCP 服务器启动失败'],
      [/^Added MCP server "(.+?)",\s*but it failed to start:\s*(.+)$/i, (_, name, err) => '已添加 MCP 服务器“' + name + '”，但启动失败：' + err],
      [/^MCP server (.+?) requires authentication:\s*sign in to "(.+?)" in the Accounts section of plugin "(.+?)"$/i, (_, srv, acc, plug) => 'MCP 服务器 ' + srv + ' 需要身份验证：请在“' + plug + '”插件的“账户”部分登录“' + acc + '”'],
      [/^MCP server (.+?) requires authentication$/i, (_, srv) => 'MCP 服务器 ' + srv + ' 需要身份验证'],
      [/^Account this MCP server uses:\s*(.+)$/i, (_, acc) => '此 MCP 服务器使用的账户：' + acc],
      [/^No MCP servers found for\s+"(.+)"$/i, (_, q) => '未找到与“' + q + '”相关的 MCP 服务器'],
      [/^Pushed (\d+) commits? to (.+?)\.?$/i, (_, n, br) => '已推送 ' + n + ' 个提交到 ' + br + '。'],
      [/^Pushed to (.+?)\.?$/i, (_, br) => '已推送到 ' + br + '。'],
      [/^Published (.+?) to origin\.?$/i, (_, ref) => '已发布 ' + ref + ' 至 origin。'],
      [/^Committed to (.+?)\.?$/i, (_, ref) => '已提交到 ' + ref + '。'],
      [/^Amended commit on (.+?)\.?$/i, (_, ref) => '已修订 ' + ref + ' 上的提交。'],
      [/^Checked out in (.+)$/i, (_, loc) => '已在 ' + loc + ' 检出'],
      [/^Work locally on (.+)$/i, (_, repos) => '在本地处理 ' + repos],
      [/^Worktree from (.+)$/i, (_, repos) => '创建 Worktree：' + repos],
      [/^Automatically create a new (.+?) workspace when the conversation starts$/i, (_, vcs) => '会话开始时自动创建新的 ' + vcs + ' 工作区'],
      [/^Using browser(?:\s*·\s*(.+?))?(?:\s*\((\d+)s\))?$/i, (_, act, s) => '正在使用浏览器' + (act ? ' · ' + (lookupRawDict(act) || act) : '') + (s ? ' (' + s + ' 秒)' : '')],
      [/^Showing latest\s+(\d+)\s+browser steps?$/i, (_, n) => '当前显示最近 ' + n + ' 个浏览器步骤'],
      [/^Showing first\s+(\d+)\s+references?$/i, (_, n) => '当前显示前 ' + n + ' 个引用'],
      [/^Delete cookies for\s+(.+)$/i, (_, site) => '删除 ' + site + ' 的 Cookie'],
      [/^Deleted cookies for (.+)$/i, (_, site) => '已删除 ' + site + ' 的 Cookie'],
      [/^(?:Could not clear site data|Couldn't delete cookies|Clearing cookies and site data|Site data cleared) for\s+(.+?)(?:\.\s*Try again\.?)?$/i, (m, site) => {
        const retry = /\.\s*Try again\.?$/i.test(m) ? '，请重试。' : '';
        if (/^Could not clear/i.test(m)) return '无法清除以下网站的网站数据：' + site + retry;
        if (/^Couldn't delete/i.test(m)) return '无法删除以下网站的 Cookie：' + site + retry;
        if (/^Clearing/i.test(m)) return '正在清除以下网站的 Cookie 和网站数据：' + site + retry;
        return '已清除以下网站的网站数据：' + site + retry;
      }],
      [/^No sites match\s+"(.+?)"\.?$/i, (_, q) => '没有匹配“' + q + '”的网站。'],
      [/^(.+?)'s server IP address could not be found\.$/i, (_, h) => '找不到 ' + h + ' 的服务器 IP 地址。'],
      [/^(.+?) refused to connect\.$/i, (_, h) => h + ' 拒绝连接。'],
      [/^(.+?) took too long to respond\.$/i, (_, h) => h + ' 响应时间过长。'],
      [/^(.+?) could not find the requested page\.$/i, (_, h) => h + ' 找不到请求的页面。'],
      [/^(.+?) is currently unable to handle this request\.$/i, (_, h) => h + ' 当前无法处理此请求。'],
      [/^Check if there is a typo in (.+?), or open the page in your external browser\.$/i, (_, h) => '请检查 ' + (/^the address$/i.test(h.trim()) ? '地址' : h.trim()) + ' 是否有拼写错误，或在外部浏览器中打开该页面。'],
      [/^(.+?) needs (.+?) to use your computer\.$/i, (_, app, perms) => {
        if (/^both$/i.test(perms.trim())) return app + ' 需要这两项权限才能控制您的电脑。';
        const pZh = perms.replace(/Accessibility/gi, '“辅助功能”').replace(/Screen Recording/gi, '“屏幕录制”');
        return app + ' 需要' + pZh + '权限才能控制您的电脑。';
      }],
      [/^Relaunch (.+?) to finish Screen Recording\.$/i, (_, app) => '请重新启动 ' + app + ' 以完成“屏幕录制”设置。'],
      [/^(?:(Open|Reopen)\s+)?(Accessibility|Screen Recording) settings$/i, (_, act, pane) => {
        const pZh = /^Accessibility/i.test(pane) ? '辅助功能' : '屏幕录制';
        if (!act) return pZh + '设置';
        return (/^Reopen/i.test(act) ? '重新打开' : '打开') + pZh + '设置';
      }],
      [/^This (.+?) overrides your global permission settings\.$/i, (_, kind) => '此' + translateEntityNounZh(kind) + '会覆盖您的全局权限设置。'],
      [/^You['’]re signing in on\s+(.+?)\.\s*Your sign-in stays on that machine\.?$/i, (_, host) => '您正在 ' + host.trim() + ' 上登录。您的登录状态将保留在该设备上。'],
      [/^Your current account is not eligible for\s+(.+?),\s*because it is not currently available in your\s+(?:location|region|country|area)\.?$/i, (_, app) => '您当前的账户无权使用 ' + app.trim() + '，因为您所在的地区目前暂不支持此服务。'],
      [/^(?:Your current|This)\s+account is not eligible (?:for|to use)\s+(.+?)\.?$/i, (_, app) => '当前账户无权使用 ' + app.trim() + '。'],
      [/^Sorry,\s*this account is ineligible to use\s+(.+?)\.?$/i, (_, app) => '抱歉，当前账户无权使用 ' + app.trim() + '。'],
      [/^(.+?)\s+is not (?:currently\s+)?available in your\s+(?:location|region|country|area)\.?$/i, (_, t) => '您所在的地区目前暂不支持 ' + t.trim() + '。'],
      [/^SSH Config\s*\((.+)\)$/i, (_, cfg) => 'SSH 配置 (' + cfg + ')'],
      [/^Connecting to\s+(.+?)(\.\.\.|…)?$/i, (_, h, ell) => '正在连接到 ' + h + (ell || '')],
      [/^Connected to\s+(.+)$/i, (_, h) => '已连接到 ' + h],
      [/^Couldn't connect to\s+(.+)$/i, (_, h) => '无法连接到 ' + h],
      [/^(\d+)\s+hidden hosts?$/i, (_, n) => n + ' 个已隐藏的主机'],
      [/^Hide\s+(.+?)\s+from this list$/i, (_, h) => '从此列表中隐藏 ' + h],
      [/^Show\s+(.+?)\s+in the list again$/i, (_, h) => '重新在列表中显示 ' + h],
      [/^(\d+)\s+(image|video|audio|file)\s+attachments?$/i, (_, n, k) => {
        const m = { image: '张图片附件', video: '个视频附件', audio: '个音频附件', file: '个文件附件' };
        return n + ' ' + (m[k.toLowerCase()] || '个附件');
      }],
      [/^(\d+)\s+attachments?$/i, (_, n) => n + ' 个附件'],
      [/^(\d+)\s+attachment\(s\)$/i, (_, n) => n + ' 个附件'],
      [/^(\d+)\s*\/\s*(\d+)\s+steps?$/i, (_, a, b) => a + '/' + b + ' 步骤'],
      [/^(\d+)\s+Files?\s+With Changes$/i, (_, n) => n + ' 个文件有更改'],
      [/^(\d+)\s+(questions?|turns?|comments?|subagents?|chunks?|accounts?|rows?)$/i, (_, n, kind) => {
        const m = {
          question: '个问题',
          questions: '个问题',
          turn: '轮',
          turns: '轮',
          comment: '条评论',
          comments: '条评论',
          subagent: '个子智能体',
          subagents: '个子智能体',
          chunk: '个区块',
          chunks: '个区块',
          account: '个账户',
          accounts: '个账户',
          row: '行',
          rows: '行'
        };
        return n + ' ' + (m[kind.toLowerCase()] || kind);
      }],
      [/^\+(\d+)\s+more\s*\(Show all\)$/i, (_, n) => '另外 +' + n + ' 项（显示全部）'],
      [/^\+(\d+)\s+more$/i, (_, n) => '另外 +' + n + ' 项'],
      [/^Daily at\s+(.+)$/i, (_, t) => '每天 ' + t],
      [/^Monthly on the\s+(.+?)\s+at\s+(.+)$/i, (_, d, t) => '每月 ' + d + ' ' + t],
      [/^Every\s+(\d+)\s+(hours?|minutes?)(.*)$/i, (_, n, u, rest) => '每 ' + n + (/^hour/i.test(u) ? ' 小时' : ' 分钟') + (rest || '')],
      [/^(?:(\d+)d\s+)?(?:(\d+)h\s+)?(?:(\d+)m|(\d+)s)\s+left$/i, (_, d, h, min, sec) => {
        const parts = [];
        if (d) parts.push(d + ' 天');
        if (h) parts.push(h + ' 小时');
        if (min) parts.push(min + ' 分钟');
        if (sec) parts.push(sec + ' 秒');
        return '剩余 ' + parts.join(' ');
      }],
      [/^No\s+(plugins|skills|rules|agents|bundles|sites|results|items|servers|commands|hosts|conversations|workflows|shortcuts|apps|files|folders|projects|workspaces|mcp servers|models|extensions|tools)\s+found for(?:\s+"([^"]*)"\s*\.?|\s*:?\s*)$/i, (_, kind, q) => {
        const kZh = translateEntityNounZh(kind);
        return q !== undefined ? '未找到与“' + q + '”匹配的' + kZh : '未找到匹配的' + kZh + '：';
      }],
      [/^No connectors match "(.+)"$/i, (_, q) => '没有匹配“' + q + '”的连接器'],
      [/^No matching languages for "(.+)"$/, (_, q) => '未找到与“' + q + '”匹配的语言'],
      [/^File exceeds the (\d+)MB display limit \((\d+)MB\), so it can't be opened or downloaded here\.$/i, (_, lim, sz) => '文件超过 ' + lim + 'MB 显示上限（' + sz + 'MB），因此无法在此打开或下载。'],
      [/^File exceeds (\d+) bytes \((\d+) bytes\)$/i, (_, lim, sz) => '文件超过 ' + lim + ' 字节（' + sz + ' 字节）'],
      [/^Recording exceeds 15MB limit \((\d+)MB\)$/i, (_, sz) => '录音超过 15MB 上限（' + sz + 'MB）'],
      [/^Total media size exceeds (\d+)MB limit$/i, (_, lim) => '媒体总大小超过 ' + lim + 'MB 上限'],
      [/^(.+?) needs you to sign in before it can be used\.$/i, (_, name) => name + ' 需要您先登录后才能使用。'],
      [/^Review permissions for\s+(.+)$/i, (_, name) => '查看 ' + name + ' 的权限'],
      [/^(?:Auth|Authorization) code for\s+(.+)$/i, (_, name) => name + ' 的授权码'],
      [/^(.+?),\s*(\d+)\s+grants?$/i, (_, name, n) => name + '，' + n + ' 项授权'],
      [/^Set up\s+(.+)$/i, (_, name) => '配置 ' + name],
      [/^On top of those defaults,\s*(.+?)\s+requests the access below\.$/i, (_, name) => '除上述默认权限外，' + name + ' 还请求以下访问权限。'],
      [/^Select model with\s+(.+)$/i, (_, key) => '使用 ' + key + ' 选择模型'],
      [/^System default\s*\((.+)\)$/i, (_, dev) => '系统默认 (' + dev + ')'],
      [/^Not referenced by any feature\s*\((\d+)\)$/i, (_, n) => '未被任何功能引用 (' + n + ')'],
      [/^(Add|Cancel|Close|Configure|Connect|Delete|Disconnect|Enable|Install|New|Open|Reconnect|Remove|Restart|Stop|Toggle|View)\s+(?:the\s+)?([a-zA-Z][a-zA-Z ]{1,30})(\??)$/i, (m, verb, noun, q) => {
        const nLow = noun.trim().toLowerCase();
        if (!Object.prototype.hasOwnProperty.call(ENTITY_NOUN_ZH, nLow)) return m;
        const vZh = ACTION_VERB_ZH[verb.toLowerCase()];
        if (!vZh) return m;
        return vZh + ENTITY_NOUN_ZH[nLow] + (q ? '吗？' : '');
      }]
    ];

    const DYNAMIC_MATCH_CACHE = new Map();
    const MAX_DYNAMIC_MATCH_CACHE = 4000;
    function translateExtraDynamicZh(trimmed) {
      if (DYNAMIC_MATCH_CACHE.has(trimmed)) return DYNAMIC_MATCH_CACHE.get(trimmed);
      let res = null;
      for (let i = 0; i < EXTRA_DYNAMIC_RULES.length; i++) {
        const rule = EXTRA_DYNAMIC_RULES[i];
        if (rule[0].test(trimmed)) {
          const out = trimmed.replace(rule[0], rule[1]);
          if (out !== trimmed) {
            res = out;
            break;
          }
        }
      }
      if (res !== null || trimmed.length <= 180) {
        if (DYNAMIC_MATCH_CACHE.size >= MAX_DYNAMIC_MATCH_CACHE) {
          const firstKey = DYNAMIC_MATCH_CACHE.keys().next().value;
          if (firstKey !== undefined) DYNAMIC_MATCH_CACHE.delete(firstKey);
        }
        DYNAMIC_MATCH_CACHE.set(trimmed, res);
      }
      return res;
    }

    function normalizeLookupQuotes(s) {
      return s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...');
    }

    function lookupRawDict(trimmed) {
      if (Object.prototype.hasOwnProperty.call(DICT, trimmed)) {
        return DICT[trimmed];
      }
      if (trimmed.indexOf(' ') !== -1) {
        const lowHit = LOWER_DICT[trimmed.toLowerCase()];
        if (lowHit !== undefined) return lowHit;
      }
      if (/[‘’“”…]/.test(trimmed)) {
        const normQ = normalizeLookupQuotes(trimmed);
        if (Object.prototype.hasOwnProperty.call(DICT, normQ)) {
          return DICT[normQ];
        }
        if (normQ.indexOf(' ') !== -1) {
          return LOWER_DICT[normQ.toLowerCase()];
        }
      }
      return undefined;
    }

    function translateShortcutSuffixed(trimmed) {
      if (trimmed.indexOf('(') === -1 || !trimmed.endsWith(')')) return null;
      const m = trimmed.match(RE_SHORTCUT_SUFFIX);
      if (!m) return null;
      const pref = m[1].trim();
      const hit = lookupRawDict(pref);
      if (typeof hit === 'string' && hit) {
        return hit + ' (' + m[2] + ')';
      }
      return null;
    }

    function translatePermissionChoiceZh(trimmed) {
      if (!trimmed.startsWith('Yes,') && !trimmed.startsWith('yes,')) return null;
      const mSave = trimmed.match(RE_PERM_SAVE_RULE);
      if (mSave) {
        const isConv = mSave[2].toLowerCase() === 'in this conversation';
        return isConv ? '是，在此会话中为 ' + mSave[1] + ' 保存规则' : '是，全局为 ' + mSave[1] + ' 保存规则';
      }
      const mAlways = trimmed.match(RE_PERM_ALWAYS_ALLOW);
      if (mAlways && !/^in this (?:project|conversation)$/i.test(mAlways[1].trim())) {
        const scoped = mAlways[1].match(/^('[\s\S]*'|"[\s\S]*")\s+in this (project|conversation)$/i);
        const cmd = scoped ? scoped[1] : mAlways[1].trimEnd();
        const scope = scoped && scoped[2] ? scoped[2].toLowerCase() : '';
        if (scope === 'conversation') return '是，且在此会话中始终允许运行 ' + cmd;
        if (scope === 'project') return '是，且在此项目中始终允许运行 ' + cmd;
        return '是，且始终允许运行 ' + cmd;
      }
      const mDl = trimmed.match(RE_PERM_ALLOW_DL);
      if (mDl) {
        const scope = (mDl[3] || '').toLowerCase();
        if (mDl[1].toLowerCase() === 'always allow') return '是，始终允许从 ' + mDl[2] + ' 下载';
        if (scope === 'in this conversation') return '是，在此会话中允许从 ' + mDl[2] + ' 下载';
        return '是，本次运行允许从 ' + mDl[2] + ' 下载';
      }
      const mConv = trimmed.match(RE_PERM_ALLOW_CONV);
      if (mConv) return '是，在此会话中允许 ' + mConv[1];
      const mSimple = trimmed.match(RE_PERM_ALWAYS_SIMPLE);
      if (mSimple) return '是，始终允许 ' + mSimple[1];
      return null;
    }

    function computeTextTranslation(raw, contextEl, textNode) {
      if (!raw) return null;
      const trimmed = raw.trim();
      if (!trimmed) return null;
      if (isFilePathOrUri(trimmed)) return null;
      if (textNode && (isSlashCommandNameNode(textNode, trimmed) || isSidebarPluginNameNode(textNode, trimmed) || isUserNameSlot(textNode))) {
        return null;
      }

      // 1. 无原型静态词典 O(1) 精确匹配（多词附 Sentence/Title Case 大小写回退）+ 上下文消歧（附句尾句号自动回退；函数式 replace 防止 $&/$1 二次展开）
      let replacement = resolveContextualDictTranslation(trimmed, contextEl, lookupRawDict(trimmed));
      if (typeof replacement !== 'string' && trimmed.endsWith('.')) {
        const withoutDot = lookupRawDict(trimmed.slice(0, -1));
        if (typeof withoutDot === 'string') {
          replacement = withoutDot.endsWith('。') ? withoutDot : withoutDot + '。';
        }
      }
      if (typeof replacement === 'string') {
        const outStr = keepSourceEllipsis(raw, replacement);
        if (RE_HAS_CJK.test(outStr) && RE_PURE_ALPHA.test(raw)) {
          return outStr;
        }
        return raw.replace(trimmed, () => outStr);
      }

      // 1.5 上下文碎片化文本（含数字/符号如 "?" "." 等需要上下文判断的节点）
      const ctxBeforeAlpha = translateContextualText(raw, trimmed, contextEl);
      if (typeof ctxBeforeAlpha === 'string') {
        const outCtx = keepSourceEllipsis(raw, ctxBeforeAlpha);
        return raw.replace(trimmed, () => outCtx);
      }

      // 2. 快速短路：不含任何英文字母直接跳过动态正则
      if (!RE_HAS_ALPHA.test(trimmed)) return null;

      // 2.5 Swarm 伴生 iframe 作用域词典与复合状态
      if (IS_SWARM_PLUGIN_FRAME || (contextEl && contextEl.closest && contextEl.closest('[data-testid^="swarm-"]'))) {
        const swarmHit = translateSwarmDynamic(trimmed);
        if (typeof swarmHit === 'string') return raw.replace(trimmed, () => keepSourceEllipsis(raw, swarmHit));
      }

      // 2.6 带快捷键后缀的标签/提示 (e.g. "Settings (Cmd+,)")
      const shortcutHit = translateShortcutSuffixed(trimmed);
      if (typeof shortcutHit === 'string') return raw.replace(trimmed, () => keepSourceEllipsis(raw, shortcutHit));

      // 3. 首字符 O(1) 分流动态正则匹配
      const c0 = trimmed.charCodeAt(0);
      if (c0 >= 48 && c0 <= 57) {
        // 以数字 '0'-'9' 开头
        if (RE_PCT_LEFT.test(trimmed)) return raw.replace(RE_PCT_LEFT, '$1% 剩余');
        const mWinComb = trimmed.match(RE_WINDOW_LIMIT_COMBINED);
        if (mWinComb) {
          const u = UNIT_MAP_SHORT[mWinComb[2].toLowerCase()] || mWinComb[2];
          return raw.replace(trimmed, () => mWinComb[1] + ' ' + u + '限额，' + formatCompactDurationZh(mWinComb[3]) + '后重置');
        }
        const mWin = trimmed.match(RE_WINDOW_LIMIT);
        if (mWin) {
          const u = UNIT_MAP_SHORT[mWin[2].toLowerCase()] || mWin[2];
          return raw.replace(trimmed, () => mWin[1] + ' ' + u + '限额');
        }
        const mRel = trimmed.match(RE_REL_TIME);
        if (mRel) {
          const unit = REL_UNIT_MAP[mRel[2].toLowerCase()] || mRel[2];
          return raw.replace(trimmed, () => mRel[1] + ' ' + unit + '前');
        }
        if (RE_UPDATES_COUNT.test(trimmed)) return raw.replace(RE_UPDATES_COUNT, '$1 条进展');
        if (RE_FILES_CHANGED.test(trimmed)) return raw.replace(RE_FILES_CHANGED, '$1 个文件变更');
        if (RE_TOOLS_ENABLED.test(trimmed)) return raw.replace(RE_TOOLS_ENABLED, '$1 个工具已启用');
        if (RE_TOOLS.test(trimmed)) return raw.replace(RE_TOOLS, '$1 个工具');
        if (RE_DEMOTED.test(trimmed)) return raw.replace(RE_DEMOTED, '$1 项已降级');
        if (RE_EXCLUDED.test(trimmed)) return raw.replace(RE_EXCLUDED, '$1 项已排除');
        if (RE_TOOLS_EXCLUDED.test(trimmed)) return raw.replace(RE_TOOLS_EXCLUDED, '$1 个工具已排除');
        if (RE_ACTIVE_CONVS.test(trimmed)) return raw.replace(RE_ACTIVE_CONVS, '$1 个进行中的会话');
        if (RE_PROJECTS_COUNT.test(trimmed)) return raw.replace(RE_PROJECTS_COUNT, '$1 个项目');
        if (RE_CALLS_MB.test(trimmed)) return raw.replace(RE_CALLS_MB, '$1 次通话 · $2');
        const mRunCnt = trimmed.match(RE_RUNNING_COUNT);
        if (mRunCnt) {
          const k = mRunCnt[2].toLowerCase();
          const noun = k === 'subagents/tasks' ? ' 个子智能体/任务' : k.startsWith('subagent') ? ' 个子智能体' : ' 个任务';
          return raw.replace(trimmed, () => mRunCnt[1] + noun + '运行中');
        }
        if (RE_SUBAGENTS_BLOCKED.test(trimmed)) return raw.replace(RE_SUBAGENTS_BLOCKED, '$1 个子智能体受阻');
        if (RE_LINES_ADDED_REMOVED.test(trimmed)) return raw.replace(RE_LINES_ADDED_REMOVED, '新增 $1 行，删除 $2 行');
        const mBadge = trimmed.match(RE_COUNT_BADGE);
        if (mBadge) {
          const bLow = mBadge[2].toLowerCase();
          if (bLow.startsWith('archived')) return raw.replace(trimmed, () => mBadge[1] + ' 个已归档会话');
          if (bLow.startsWith('background')) return raw.replace(trimmed, () => mBadge[1] + ' 个后台任务');
          if (bLow.startsWith('browser')) return raw.replace(trimmed, () => mBadge[1] + ' 个浏览器步骤');
          if (bLow.startsWith('model')) return raw.replace(trimmed, () => '已选择 ' + mBadge[1] + ' 个模型');
          if (bLow.startsWith('waiting')) return raw.replace(trimmed, () => mBadge[1] + ' 项待您处理');
          if (bLow.startsWith('reference')) return raw.replace(trimmed, () => mBadge[1] + ' 个引用');
          if (bLow.startsWith('draft')) return raw.replace(trimmed, () => mBadge[1] + ' 条草稿');
          if (bLow.startsWith('plugin')) return raw.replace(trimmed, () => mBadge[1] + ' 个插件');
        }
        const extraNumHit = translateExtraDynamicZh(trimmed);
        if (typeof extraNumHit === 'string') {
          return raw.replace(trimmed, () => keepSourceEllipsis(raw, extraNumHit));
        }
        return null;
      }

      const firstUpper = trimmed[0].toUpperCase();
      if (firstUpper === 'S' || firstUpper === '+') {
        if (RE_SEE_ALL.test(trimmed)) return raw.replace(RE_SEE_ALL, '查看全部 ($1)');
        if (RE_SEND_ALL_COUNT.test(trimmed)) return raw.replace(RE_SEND_ALL_COUNT, '全部发送 ($1)');
        if (RE_SHOW_BREAKDOWNS.test(trimmed)) return raw.replace(RE_SHOW_BREAKDOWNS, '展开明细 ($1 项)');
        if (RE_SHOW_MORE_SUBAGENTS.test(trimmed)) return raw.replace(RE_SHOW_MORE_SUBAGENTS, '显示另外 $1 个子代理');
        const mShowMore = trimmed.match(RE_SHOW_MORE_GENERIC);
        if (mShowMore) {
          const kind = (mShowMore[2] || '').toLowerCase();
          const unit = kind.startsWith('result')
            ? '个结果'
            : kind.startsWith('command')
            ? '个命令'
            : kind.startsWith('item')
            ? '个项目'
            : kind.startsWith('option')
            ? '个选项'
            : '个';
          const tail = mShowMore[3] || '';
          return raw.replace(trimmed, () => '显示另外 ' + mShowMore[1] + ' ' + unit + tail);
        }
        const mSeeMore = trimmed.match(RE_SEE_MORE_COUNT);
        if (mSeeMore) return raw.replace(trimmed, () => (mSeeMore[1] ? '+ ' : '') + '展开另外 ' + mSeeMore[2] + ' 项');
        const mSeeIn = trimmed.match(RE_SEE_MORE_IN);
        if (mSeeIn) return raw.replace(trimmed, () => '在 ' + mSeeIn[1] + ' 中展开更多');
        if (RE_STEP_OF.test(trimmed)) return raw.replace(RE_STEP_OF, '第 $1 步，共 $2 步');
        if (RE_STILL_THINKING.test(trimmed)) return raw.replace(RE_STILL_THINKING, '仍在思考，$1 秒');
        if (RE_SEARCH_GOOGLE.test(trimmed)) return raw.replace(RE_SEARCH_GOOGLE, (_, q) => '使用 Google 搜索“' + q + '”');
        if (!isInHeaderOrBreadcrumb(contextEl)) {
          const mSearch = trimmed.match(RE_EPHEMERAL_ACTIVE);
          if (mSearch) {
            const noun = EPHEMERAL_NOUN_MAP[mSearch[2].toLowerCase()];
            const out = noun ? EPHEMERAL_VERB_MAP[mSearch[1]] + noun : EPHEMERAL_VERB_MAP[mSearch[1]] + ' ' + mSearch[2];
            return raw.replace(trimmed, () => out);
          }
        }
      } else if (firstUpper === 'P') {
        if (RE_PERM_DELETE.test(trimmed)) {
          return raw.replace(RE_PERM_DELETE, (_, target, cnt) => '永久删除 ' + target + ' 及 ' + cnt + ' 个进行中的会话。');
        }
      } else if (firstUpper === 'W' || firstUpper === 'M') {
        const mNamed = trimmed.match(RE_NAMED_LIMIT_RESETS);
        if (mNamed) {
          const pZh = NAMED_PERIOD_MAP[mNamed[1].toLowerCase()] || mNamed[1];
          return raw.replace(trimmed, () => pZh + '限额，' + formatCompactDurationZh(mNamed[2]) + '后重置');
        }
        if (firstUpper === 'M') {
          if (RE_MARKED_READ.test(trimmed)) return raw.replace(RE_MARKED_READ, '已将 $1 个会话标记为已读');
          const mUnavail = trimmed.match(RE_MODEL_UNAVAILABLE_RETRY);
          if (mUnavail) {
            const att = mUnavail[2] ? '（第 ' + mUnavail[2] + '/' + mUnavail[3] + ' 次尝试）' : '';
            const out = mUnavail[1]
              ? '模型暂不可用，' + mUnavail[1] + ' 秒后重试' + att
              : '模型暂不可用，正在重试' + att;
            return raw.replace(trimmed, () => out);
          }
        }
        if (firstUpper === 'W') {
          if (RE_WORKED_FOR_UPDATES.test(trimmed)) {
            return raw.replace(RE_WORKED_FOR_UPDATES, (_, dur, cnt) => '已工作 ' + dur.trim() + ' · ' + cnt + ' 条进展');
          }
          if (RE_WORKED_FOR.test(trimmed)) return raw.replace(RE_WORKED_FOR, '已工作 $1');
          if (RE_WORKING_DOT_S.test(trimmed)) return raw.replace(RE_WORKING_DOT_S, '工作中 · $1 秒');
          if (RE_WAITING_CMD_UP_TO.test(trimmed)) return raw.replace(RE_WAITING_CMD_UP_TO, '正在等待命令完成（最多 $1 秒）');
        }
      } else if (firstUpper === 'T' || firstUpper === 'Q') {
        if (RE_THOUGHT_FOR.test(trimmed)) return raw.replace(RE_THOUGHT_FOR, '已思考 $1');
        if (RE_THINKING_FOR.test(trimmed)) return raw.replace(RE_THINKING_FOR, '正在思考 $1');
        if (RE_THINKING_PAREN.test(trimmed)) return raw.replace(RE_THINKING_PAREN, '正在思考 ($1 秒)...');
        const mQt = trimmed.match(RE_QUESTION_OR_TURN_OF);
        if (mQt) {
          const out = /^Question/i.test(mQt[1]) ? '第 ' + mQt[2] + ' / ' + mQt[3] + ' 个问题' : '第 ' + mQt[2] + ' / ' + mQt[3] + ' 轮';
          return raw.replace(trimmed, () => out);
        }
        if (RE_DELETE_RECORDINGS_CONFIRM.test(trimmed)) {
          return raw.replace(
            RE_DELETE_RECORDINGS_CONFIRM,
            '这将从您的设备中删除 $1 条通话录音（$2），此操作无法撤销。'
          );
        }
        const mQuotaT = translateQuotaExhaustedZh(trimmed);
        if (mQuotaT) return raw.replace(trimmed, () => mQuotaT);
      } else if (firstUpper === 'N') {
        if (RE_NO_MORE_OLDER.test(trimmed)) return raw.replace(RE_NO_MORE_OLDER, '没有更多历史消息，当前显示 $1 / $2 条');
        if (RE_NOTHING_ON_PORT.test(trimmed)) return raw.replace(RE_NOTHING_ON_PORT, '端口 $1 上没有正在运行的服务');
      } else if (firstUpper === 'F') {
        const mFold = trimmed.match(RE_FOLD_LINES);
        if (mFold) return raw.replace(trimmed, () => '折叠第 ' + mFold[2] + '-' + mFold[3] + ' 行');
      } else if (firstUpper === 'E' || firstUpper === 'R' || firstUpper === 'L') {
        if (firstUpper === 'R') {
          const mResets = trimmed.match(RE_RESETS_IN);
          if (mResets) {
            const durZh = formatUsageDurationZh(mResets[1]);
            if (durZh) return raw.replace(trimmed, () => durZh + '后重置');
          }
        }
        if (RE_EPHEMERAL_SUMMARY.test(trimmed)) {
          const translatedSummary = trimmed
            .split(/,\s*/)
            .map((part) => translateEphemeralClause(part))
            .join('、');
          return raw.replace(trimmed, () => translatedSummary);
        }
        const inHdr = isInHeaderOrBreadcrumb(contextEl);
        if (!inHdr) {
          const mActive = trimmed.match(RE_EPHEMERAL_ACTIVE);
          if (mActive) {
            const noun = EPHEMERAL_NOUN_MAP[mActive[2].toLowerCase()];
            const out = noun ? EPHEMERAL_VERB_MAP[mActive[1]] + noun : EPHEMERAL_VERB_MAP[mActive[1]] + ' ' + mActive[2];
            return raw.replace(trimmed, () => out);
          }
        }
        if (firstUpper === 'R') {
          if (RE_RUNNING_FOR.test(trimmed)) {
            return raw.replace(RE_RUNNING_FOR, '已运行 $1');
          }
          if (!inHdr && RE_RUNNING_CMD.test(trimmed)) {
            return raw.replace(RE_RUNNING_CMD, (_, cmd) => '正在运行 ' + cmd);
          }
        }
      } else if (firstUpper === 'D') {
        const mNamedD = trimmed.match(RE_NAMED_LIMIT_RESETS);
        if (mNamedD) {
          const pZh = NAMED_PERIOD_MAP[mNamedD[1].toLowerCase()] || mNamedD[1];
          return raw.replace(trimmed, () => pZh + '限额，' + formatCompactDurationZh(mNamedD[2]) + '后重置');
        }
        if (RE_DELETED_RECORDINGS.test(trimmed)) {
          return raw.replace(RE_DELETED_RECORDINGS, '已删除 $1 条录音 ($2)');
        }
      } else if (firstUpper === 'U') {
        const mUnfold = trimmed.match(RE_FOLD_LINES);
        if (mUnfold) return raw.replace(trimmed, () => '展开第 ' + mUnfold[2] + '-' + mUnfold[3] + ' 行');
        const mUpd = trimmed.match(RE_UPDATED_AT);
        if (mUpd) {
          return raw.replace(trimmed, () => formatUpdatedAtZh(mUpd[1], mUpd[2]));
        }
      } else if (firstUpper === 'Z') {
        if (RE_ZOOM_RESET.test(trimmed)) return raw.replace(RE_ZOOM_RESET, '缩放 $1%，重置为适应窗口');
        if (RE_ZIPPING_FOLDER.test(trimmed)) {
          return raw.replace(RE_ZIPPING_FOLDER, (_, folder) => '正在打包 ' + folder + '…');
        }
      } else if (firstUpper === 'Y') {
        const mPermChoice = translatePermissionChoiceZh(trimmed);
        if (mPermChoice) return raw.replace(trimmed, () => mPermChoice);
        const mPlan = trimmed.match(RE_YOUR_PLAN);
        if (mPlan) {
          return raw.replace(trimmed, () => '当前套餐：' + mPlan[1].trim());
        }
        const mUsed = trimmed.match(RE_USED_LIMIT);
        if (mUsed) {
          const degreeMap = { some: '部分', all: '全部', most: '大部分' };
          const typeMap = { weekly: '每周', '5-hour': '5 小时', 'five-hour': '5 小时', daily: '每日' };
          const degree = degreeMap[mUsed[1].toLowerCase()] || mUsed[1];
          const type = typeMap[mUsed[2].toLowerCase()] || mUsed[2];
          const timeStr = mUsed[3]
            .replace(/\.$/, '')
            .replace(/(\d+)\s*days?/gi, '$1 天')
            .replace(/(\d+)\s*hours?/gi, '$1 小时')
            .replace(/(\d+)\s*minutes?/gi, '$1 分钟')
            .replace(/(\d+)\s*seconds?/gi, '$1 秒')
            .replace(/,\s*/g, ' ')
            .trim();
          return '您已消耗' + degree + type + '额度，将在 ' + timeStr + ' 后完全重置。';
        }
        const mNotUsed = trimmed.match(RE_NOT_USED_LIMIT);
        if (mNotUsed) {
          const typeMap = { weekly: '每周', '5-hour': '5 小时', 'five-hour': '5 小时', daily: '每日' };
          const type = typeMap[mNotUsed[1].toLowerCase()] || mNotUsed[1];
          return '您尚未消耗任何' + type + '额度。';
        }
        const mQuotaY = translateQuotaExhaustedZh(trimmed);
        if (mQuotaY) return raw.replace(trimmed, () => mQuotaY);
      } else if (firstUpper === 'A') {
        const mCred = trimmed.match(RE_AVAILABLE_AI_CREDITS);
        if (mCred) {
          return raw.replace(trimmed, () => '可用 AI 积分：' + mCred[1].trim());
        }
      }

      if (firstUpper === 'S' && trimmed.length < 240) {
        const mSideStart = trimmed.match(RE_STARTED_SIDE_QUOTE);
        if (mSideStart) {
          const quote = mSideStart[2].trim();
          const zh = mSideStart[1] === 'during' ? '发起于「' + quote + '」期间' : '发起自「' + quote + '」';
          return raw.replace(trimmed, () => zh);
        }
      }

      if (trimmed.length < 40 && firstUpper === 'E') {
        const mExit = trimmed.match(RE_EXITED_CODE_ONLY);
        if (mExit) {
          return raw.replace(trimmed, () => '退出码 ' + mExit[1] + (mExit[2] ? '。' : ''));
        }
      }
      if (trimmed.length < 240 && trimmed.includes('Exited with code')) {
        const mSumExit = trimmed.match(RE_SUMMARY_EXITED_CODE);
        if (mSumExit) {
          return raw.replace(trimmed, () => mSumExit[1].trim() + ' · 退出码 ' + mSumExit[2]);
        }
      }

      const lastCh = trimmed.charCodeAt(trimmed.length - 1);
      if (lastCh === 116 || lastCh === 84) {
        const mModLim = trimmed.match(RE_MODEL_NAMED_LIMIT);
        if (mModLim) {
          const pZh = NAMED_PERIOD_MAP[mModLim[2].toLowerCase()] || mModLim[2];
          return raw.replace(trimmed, () => mModLim[1].trim() + ' ' + pZh + '限额');
        }
      }

      // 4. v2.35–v2.38 完整动态模板兜底（带 LRU 缓存）
      const extraHit = translateExtraDynamicZh(trimmed);
      if (typeof extraHit === 'string') {
        return raw.replace(trimmed, () => keepSourceEllipsis(raw, extraHit));
      }

      return null;
    }

    function translateTextNode(node) {
      const currentVal = node.nodeValue;
      if (!currentVal) return;

      const rec = origTextMap.get(node);
      if (rec && rec.lastVal === currentVal && rec.ver === PATCH_VERSION) {
        return;
      }
      const origRaw = rec && rec.lastVal === currentVal ? rec.origRaw : currentVal;

      const nextVal = computeTextTranslation(origRaw, node.parentElement, node);
      if (nextVal !== null) {
        origTextMap.set(node, { origRaw, lastVal: nextVal, ver: PATCH_VERSION });
        if (node.nodeValue !== nextVal) {
          node.nodeValue = nextVal;
        }
      } else if (rec && rec.lastVal === currentVal) {
        node.nodeValue = origRaw;
        origTextMap.delete(node);
      }
    }

    function translateSingleAttr(el, attrName, origDataAttr, customResolver) {
      const verProp = '__ag_attr_ver_' + attrName;
      const lastDataAttr = origDataAttr + '-last';
      const cur = el.getAttribute(attrName);
      if (!cur) {
        if (el.hasAttribute(origDataAttr)) el.removeAttribute(origDataAttr);
        if (el.hasAttribute(lastDataAttr)) el.removeAttribute(lastDataAttr);
        delete el[verProp];
        return;
      }
      const savedOrig = el.getAttribute(origDataAttr);
      const savedLast = el.getAttribute(lastDataAttr);
      if (savedOrig !== null && savedLast === cur && el[verProp] === PATCH_VERSION) {
        return;
      }
      const origVal = savedOrig !== null && savedLast === cur ? savedOrig : cur;
      const trimmed = origVal.trim();
      const shouldSkipAttr = attrName === 'aria-label' && SKIP_ARIA_LABEL_VALUES.has(trimmed);
      const nextVal = shouldSkipAttr
        ? null
        : customResolver
        ? customResolver(trimmed, el, attrName)
        : typeof DICT[trimmed] === 'string'
        ? DICT[trimmed]
        : null;
      if (typeof nextVal === 'string') {
        if (savedOrig !== origVal) el.setAttribute(origDataAttr, origVal);
        if (savedLast !== nextVal) el.setAttribute(lastDataAttr, nextVal);
        el[verProp] = PATCH_VERSION;
        if (cur !== nextVal) {
          el.setAttribute(attrName, nextVal);
        }
      } else {
        if (savedOrig !== null && savedLast === cur) {
          el.setAttribute(attrName, savedOrig);
        }
        if (savedOrig !== null) el.removeAttribute(origDataAttr);
        if (savedLast !== null) el.removeAttribute(lastDataAttr);
        el[verProp] = PATCH_VERSION;
      }
    }

    function resolveAttrTranslation(atrim, el, attrName) {
      if (isFilePathOrUri(atrim)) return null;
      if (el && (attrName === 'aria-label' || attrName === 'title')) {
        const plugMatch = atrim.match(/^(?:Open the\s+(.+?)\s+plugin|App view for\s+(.+)|Managed by the\s+(.+?)\s+plugin)$/i);
        if (plugMatch) {
          recordProtectedPluginName(el, plugMatch[1] || plugMatch[2] || plugMatch[3]);
        }
      }
      if (el && attrName === 'aria-label' && typeof el.getAttribute === 'function') {
        const testId = el.getAttribute('data-testid') || '';
        if (el.getAttribute('role') === 'radiogroup') {
          if (atrim === 'Icon') return '图标';
          if (atrim === 'Color') return '颜色';
        } else if (typeof el.hasAttribute === 'function' && el.hasAttribute('data-agy-layout') && atrim === 'Layout') {
          return '布局';
        } else if (testId.startsWith('coordinator-icon-option-') && Object.prototype.hasOwnProperty.call(COORDINATOR_ICON_LABELS_ZH, atrim)) {
          return COORDINATOR_ICON_LABELS_ZH[atrim];
        } else if (testId.startsWith('coordinator-color-option-') && Object.prototype.hasOwnProperty.call(COORDINATOR_COLOR_LABELS_ZH, atrim)) {
          return COORDINATOR_COLOR_LABELS_ZH[atrim];
        } else if (testId === 'chat-composer-attachment-remove' && /^Remove\s+(.+)$/i.test(atrim)) {
          return '移除 ' + atrim.replace(/^Remove\s+/i, '');
        } else if (testId.startsWith('credential-rotate-')) {
          if (/^Configure\s+(.+)$/i.test(atrim)) return '配置 ' + atrim.replace(/^Configure\s+/i, '');
          if (/^Replace\s+(.+)$/i.test(atrim)) return '替换 ' + atrim.replace(/^Replace\s+/i, '');
        } else if (testId.startsWith('credential-delete-') && /^Delete\s+(.+)$/i.test(atrim)) {
          return '删除 ' + atrim.replace(/^Delete\s+/i, '');
        } else if (testId === 'plugin-theme-apply') {
          if (/^Apply\s+(.+)$/i.test(atrim)) return '应用 ' + atrim.replace(/^Apply\s+/i, '');
          if (/^Adding\s+(.+)$/i.test(atrim)) return '正在添加 ' + atrim.replace(/^Adding\s+/i, '');
          if (/^Enabling\s+(.+)$/i.test(atrim)) return '正在启用 ' + atrim.replace(/^Enabling\s+/i, '');
        }
      }
      const directHit = lookupRawDict(atrim);
      if (typeof directHit === 'string') return keepSourceEllipsis(atrim, resolveContextualDictTranslation(atrim, el, directHit));
      const mModel = atrim.match(RE_ARIA_MODEL);
      if (mModel) {
        let mName = mModel[1].trim();
        let noteZh = '';
        const commaIdx = mName.indexOf(', ');
        if (commaIdx > 0) {
          const maybeNote = mName.slice(commaIdx + 2).trim();
          const noteHit = lookupRawDict(maybeNote);
          if (typeof noteHit === 'string' && noteHit) {
            mName = mName.slice(0, commaIdx).trim();
            noteZh = '（' + noteHit + '）';
          }
        }
        if (mName === 'Select model') return '模型，当前：选择模型' + noteZh;
        return '模型，当前：' + mName + noteZh;
      }
      const lookupPerm = (s) => {
        if (s && s.toLowerCase() === 'default') return '敏感确认 (Default)';
        return lookupRawDict(s) || DICT[s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()] || s;
      };
      const mPermSel = atrim.match(RE_ARIA_PERM_SEL);
      if (mPermSel) {
        const pMode = mPermSel[1].trim();
        return '权限模式，当前：' + lookupPerm(pMode);
      }
      const mPermFixed = atrim.match(RE_ARIA_PERM_FIXED);
      if (mPermFixed) {
        const pMode = mPermFixed[1].trim();
        const rawNote = (mPermFixed[2] || mPermFixed[3] || '').trim();
        if (!rawNote) {
          return '权限模式：' + lookupPerm(pMode);
        }
        const mappedNote =
          rawNote.toLowerCase() === 'cannot be changed mid-conversation'
            ? '会话中途无法更改'
            : lookupRawDict(rawNote) || computeTextTranslation(rawNote, el) || rawNote;
        return '权限模式：' + lookupPerm(pMode) + '（' + mappedNote + '）';
      }
      const mTurn = atrim.match(RE_ARIA_TURN);
      if (mTurn) {
        if (mTurn[3] && mTurn[4]) {
          return '第 ' + mTurn[3] + ' / ' + mTurn[4] + ' 轮对话';
        }
        const roleZh = mTurn[2].toLowerCase() === 'user' ? '用户' : '智能体';
        return '第 ' + mTurn[1] + ' 轮对话（' + roleZh + '）';
      }
      const mOlder = atrim.match(RE_ARIA_LOAD_OLDER);
      if (mOlder) {
        if (mOlder[2] && mOlder[3]) {
          return '加载更早的消息（当前显示 ' + mOlder[2] + ' / ' + mOlder[3] + '）';
        }
        return '加载更早的 ' + mOlder[1] + ' 轮对话';
      }
      const mBranch = atrim.match(RE_ARIA_BRANCH);
      if (mBranch) {
        const bName = mBranch[1].trim();
        return '分支，当前：' + (bName === 'Select branch' ? '选择分支' : bName);
      }
      const mProj = atrim.match(RE_ARIA_PROJECT);
      if (mProj) {
        const pName = mProj[1].trim();
        return '选择项目，当前：' + (pName === 'No project' || pName === 'No Project' ? '未关联项目' : pName);
      }
      const mLoc = atrim.match(RE_ARIA_LOCATION);
      if (mLoc) {
        const locName = mLoc[1].trim();
        const mappedLoc =
          locName.toLowerCase() === 'this computer' ? '本机' : locName.toLowerCase() === 'remote' ? '远程' : lookupRawDict(locName) || locName;
        return '智能体运行位置，当前：' + mappedLoc;
      }
      const mVer = atrim.match(RE_ARIA_VERSION);
      if (mVer) {
        return '版本 ' + mVer[1].trim();
      }
      const mModelReason = atrim.match(/^Model:[ \t]*(.+?),\s*(.+)$/i);
      if (mModelReason) {
        const rZh = lookupRawDict(mModelReason[2].trim()) || computeTextTranslation(mModelReason[2].trim(), el);
        if (rZh) return '模型：' + mModelReason[1].trim() + '，' + rZh;
      }
      const computed = computeTextTranslation(atrim, el);
      if (computed !== null) return keepSourceEllipsis(atrim, computed);
      const mShowAttr = atrim.match(/^Show\s+(.+)$/i);
      if (mShowAttr) {
        const target = mShowAttr[1].trim();
        const inSidebarOrPlugin = Boolean(
          el &&
            typeof el.closest === 'function' &&
            el.closest('[data-plugin-id], [data-plugin-name], [data-testid*="plugin"], nav, aside, [role="navigation"], [data-testid*="sidebar"]')
        );
        if (inSidebarOrPlugin && !PLUGIN_UI_CHROME_SET.has(target.toLowerCase())) {
          recordProtectedPluginName(el, target);
          return '显示 ' + target;
        }
        return '显示 ' + (lookupRawDict(target) || target);
      }
      return null;
    }

    function translateElementAttrs(el) {
      if (!el || el.nodeType !== 1) return;
      translateSingleAttr(el, 'title', 'data-ag-orig-title', resolveAttrTranslation);
      translateSingleAttr(el, 'placeholder', 'data-ag-orig-placeholder', resolveAttrTranslation);
      translateSingleAttr(el, 'aria-label', 'data-ag-orig-aria-label', resolveAttrTranslation);
    }

    const observedShadowRoots = new WeakSet();

    function observeRoot(root) {
      if (!root || !window.__ag_i18n_observer || observedShadowRoots.has(root)) return;
      try {
        window.__ag_i18n_observer.observe(root, I18N_OBS_OPTS);
        observedShadowRoots.add(root);
      } catch (e) {}
    }

    const walkerFilter = {
      acceptNode(node) {
        if (node.nodeType === 1) {
          if (node.matches && node.matches(EXCLUDE_SELECTOR)) {
            if (node.isConnected && node.matches(TEXT_IMMUTABLE_EXCLUDE_SELECTOR)) {
              immutableTextExclCache.set(node, true);
            }
            if (
              (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') &&
              canTranslateElementAttrs(node) &&
              (node.hasAttribute('title') || node.hasAttribute('aria-label') || node.hasAttribute('placeholder'))
            ) {
              translateElementAttrs(node);
            }
            return NodeFilter.FILTER_REJECT;
          }
          if (
            node.hasAttribute &&
            (node.hasAttribute('title') || node.hasAttribute('aria-label') || node.hasAttribute('placeholder'))
          ) {
            translateElementAttrs(node);
          }
          if (node.shadowRoot) {
            observeRoot(node.shadowRoot);
            scanAndTranslate(node.shadowRoot);
          }
          return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    };

    function scanAndTranslate(root = document.body) {
      if (!root) return;
      if (root.nodeType === 3) {
        if (root.parentElement && !isExcludedElement(root.parentElement)) {
          translateTextNode(root);
        }
        return;
      }
      if (root.nodeType === 11) {
        if (root.host && isExcludedElement(root.host)) return;
        observeRoot(root);
        const shadowWalker = document.createTreeWalker(
          root,
          NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
          walkerFilter
        );
        while (shadowWalker.nextNode()) {
          translateTextNode(shadowWalker.currentNode);
        }
        return;
      }
      if (root.nodeType !== 1) return;
      if (isExcludedElement(root)) {
        if (
          (root.tagName === 'INPUT' || root.tagName === 'TEXTAREA') &&
          canTranslateElementAttrs(root) &&
          (root.hasAttribute('title') || root.hasAttribute('aria-label') || root.hasAttribute('placeholder'))
        ) {
          translateElementAttrs(root);
        }
        return;
      }

      if (
        root.hasAttribute &&
        (root.hasAttribute('title') || root.hasAttribute('aria-label') || root.hasAttribute('placeholder'))
      ) {
        translateElementAttrs(root);
      }
      if (root.shadowRoot) {
        observeRoot(root.shadowRoot);
        scanAndTranslate(root.shadowRoot);
      }

      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        walkerFilter
      );
      while (walker.nextNode()) {
        translateTextNode(walker.currentNode);
      }
    }

    scanBodyFn = scanAndTranslate;
    if (document.body) {
      scanAndTranslate(document.body);
    }

    const dirtyRoots = new Set();
    let pending = false;
    let fallbackTimer = null;

    function flushTranslations() {
      pending = false;
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (dirtyRoots.size === 0) return;

      if (dirtyRoots.size > 200) {
        dirtyRoots.clear();
        try {
          scanAndTranslate(document.body);
        } catch (e) {}
        return;
      }

      const roots = Array.from(dirtyRoots);
      const rootSet = new Set(roots);
      dirtyRoots.clear();

      for (let i = 0; i < roots.length; i++) {
        const r = roots[i];
        if (!r || (!r.isConnected && r.nodeType !== 11)) continue;
        let covered = false;
        for (let p = r.parentNode; p; p = p.parentNode) {
          if (rootSet.has(p)) {
            covered = true;
            break;
          }
        }
        if (!covered) {
          try {
            scanAndTranslate(r);
          } catch (e) {}
        }
      }
    }

    function scheduleFlush() {
      if (pending) return;
      pending = true;
      requestAnimationFrame(flushTranslations);
      fallbackTimer = setTimeout(flushTranslations, 80);
    }

    window.__ag_i18n_observer = new MutationObserver((mutations) => {
      const batchSafeSet = new Set();
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.type === 'characterData') {
          const t = m.target;
          if (t && t.parentElement && !isExcludedElement(t.parentElement, batchSafeSet)) {
            dirtyRoots.add(t);
          }
        } else if (m.type === 'attributes') {
          const el = m.target;
          if (el && el.nodeType === 1 && canTranslateElementAttrs(el, batchSafeSet)) {
            try {
              translateElementAttrs(el);
            } catch (e) {}
          }
        } else if (m.type === 'childList' && m.addedNodes.length > 0) {
          if (m.target && m.target.nodeType === 1 && isExcludedElement(m.target, batchSafeSet)) {
            continue;
          }
          for (let j = 0; j < m.addedNodes.length; j++) {
            const n = m.addedNodes[j];
            if (n.nodeType === 1 || n.nodeType === 3) {
              dirtyRoots.add(n);
            }
          }
        }
      }
      if (dirtyRoots.size > 0) {
        scheduleFlush();
      }
    });

    if (document.body) {
      observeRoot(document.body);
    }

    window.__ag_on_attach_shadow = (sr) => {
      if (!sr) return;
      observeRoot(sr);
      dirtyRoots.add(sr);
      scheduleFlush();
    };
    if (
      typeof Element !== 'undefined' &&
      Element.prototype &&
      typeof Element.prototype.attachShadow === 'function' &&
      !Element.prototype.attachShadow.__agEnhancerHooked
    ) {
      const origAttachShadow = Element.prototype.attachShadow;
      const hookedAttachShadow = function () {
        const sr = origAttachShadow.apply(this, arguments);
        try {
          if (typeof window.__ag_on_attach_shadow === 'function') {
            window.__ag_on_attach_shadow(sr);
          }
        } catch (e) {}
        return sr;
      };
      hookedAttachShadow.__agEnhancerHooked = true;
      Element.prototype.attachShadow = hookedAttachShadow;
    }

    if (Array.isArray(window.__ag_cleanup_fns)) {
      window.__ag_cleanup_fns.push(() => {
        window.__ag_on_attach_shadow = null;
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        if (window.__ag_i18n_observer) {
          try { window.__ag_i18n_observer.disconnect(); } catch (e) {}
          window.__ag_i18n_observer = null;
        }
      });
    }
  } else if (document.body) {
    window.__ag_on_attach_shadow = null;
    // 若用户在配置中关闭了 i18n 模块，实时将已翻译的文本与属性还原为原始英文
    restoreAllTranslations(document.body);
  }
