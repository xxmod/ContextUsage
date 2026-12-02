(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module && typeof module.exports === 'object') {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.AgyContextUsageRing = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this, function (globalRoot) {
  'use strict';

  var STYLE_ID = 'agy-context-usage-ring-styles';
  var RING_ATTR = 'data-agy-context-ring';
  var DEFAULT_API_BASE = 'http://127.0.0.1:47321';

  var BREAKDOWN_META = [
    { key: 'cacheRead', field: 'cacheReadTokens', label: '缓存读取', color: '#38bdf8' },
    { key: 'input', field: 'inputTokens', label: '新输入', color: '#a78bfa' },
    { key: 'output', field: 'outputTokens', label: '最近输出', color: '#fbbf24' },
  ];

  function formatTokens(num) {
    var n = Math.max(0, Number(num) || 0);
    if (n >= 1000000) {
      return (n / 1000000).toFixed(2).replace(/\.?0+$/, '') + 'M';
    }
    if (n >= 1000) {
      return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    }
    return String(Math.round(n));
  }

  function formatExactTokens(num) {
    var n = Math.max(0, Math.round(Number(num) || 0));
    return n.toLocaleString('en-US');
  }

  function formatPercent(percent) {
    var p = Math.max(0, Number(percent) || 0);
    if (p === 0) return '0%';
    if (p < 0.1) return p.toFixed(2) + '%';
    if (p < 10) return p.toFixed(1) + '%';
    return Math.round(p) + '%';
  }

  /**
   * Compute SVG ring geometry and status color from usage metrics.
   * @param {object} metrics
   */
  function computeRingState(metrics) {
    var m = metrics || {};
    var used = Math.max(0, Number(m.usedTokens) || 0);
    var limit = Math.max(1, Number(m.limitTokens) || 1048576);
    var rawRatio = used / limit;
    var clampedRatio = Math.max(0, Math.min(1, rawRatio));
    var visualRatio = 0;

    if (used > 0) {
      visualRatio = clampedRatio < 0.03 ? 0.03 : clampedRatio;
    }

    var status = 'empty';
    var strokeColor = 'var(--agy-ring-track, rgba(148, 163, 184, 0.34))';
    var textColor = 'var(--agy-ring-text-muted, #94a3b8)';

    if (used > 0) {
      if (rawRatio >= 0.95) {
        status = 'critical';
        strokeColor = '#ef4444';
        textColor = '#ef4444';
      } else if (rawRatio >= 0.8) {
        status = 'warning';
        strokeColor = '#f59e0b';
        textColor = '#f59e0b';
      } else {
        status = 'normal';
        strokeColor = 'var(--agy-ring-normal, #f8fafc)';
        textColor = 'var(--agy-ring-normal, #f8fafc)';
      }
    }

    var radius = 6.5;
    var circumference = 2 * Math.PI * radius;
    var dashLength = visualRatio * circumference;
    var dashArray = used > 0 ? dashLength.toFixed(3) + ' ' + circumference.toFixed(3) : '0 ' + circumference.toFixed(3);

    return {
      usedTokens: used,
      limitTokens: limit,
      remainingTokens: Math.max(0, limit - used),
      rawRatio: rawRatio,
      clampedRatio: clampedRatio,
      visualRatio: visualRatio,
      percent: rawRatio * 100,
      status: status,
      strokeColor: strokeColor,
      textColor: textColor,
      radius: radius,
      circumference: circumference,
      dashArray: dashArray,
    };
  }

  /**
   * Compute multi-color bar segments relative to the context limit (0..100%).
   * Ensures non-zero small segments stay minimally visible without exceeding total bar width.
   * @param {object} metrics
   */
  function computeBarSegments(metrics) {
    var m = metrics || {};
    var limit = Math.max(1, Number(m.limitTokens) || 1048576);
    var segments = [];
    var totalPct = 0;

    for (var i = 0; i < BREAKDOWN_META.length; i++) {
      var meta = BREAKDOWN_META[i];
      var tokens = Math.max(0, Number(m[meta.field]) || 0);
      if (tokens === 0 && Array.isArray(m.breakdown)) {
        for (var j = 0; j < m.breakdown.length; j++) {
          if (m.breakdown[j] && m.breakdown[j].key === meta.key) {
            tokens = Math.max(0, Number(m.breakdown[j].tokens) || 0);
            break;
          }
        }
      }
      var pct = Math.min(100, (tokens / limit) * 100);
      var visualPct = tokens > 0 ? Math.max(1.5, pct) : 0;
      totalPct += visualPct;
      segments.push({
        key: meta.key,
        label: meta.label,
        color: meta.color,
        tokens: tokens,
        percentOfLimit: pct,
        visualPercent: visualPct,
      });
    }

    if (totalPct > 100) {
      var scale = 100 / totalPct;
      for (var k = 0; k < segments.length; k++) {
        segments[k].visualPercent = Number((segments[k].visualPercent * scale).toFixed(3));
      }
    }

    return segments;
  }

  function isLightTheme(doc) {
    if (!doc || !doc.documentElement) return false;
    var theme = doc.documentElement.getAttribute('data-theme');
    if (theme === 'light') return true;
    if (theme === 'dark') return false;
    if (doc.body && doc.body.classList && doc.body.classList.contains('vscode-light')) {
      return true;
    }
    return false;
  }

  function injectStyles(doc) {
    if (!doc || !doc.head || doc.getElementById(STYLE_ID)) return;
    var style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      ':root {',
      '  --agy-ring-track: rgba(148, 163, 184, 0.32);',
      '  --agy-ring-normal: #f8fafc;',
      '  --agy-ring-text-muted: #94a3b8;',
      '  --agy-card-bg: #16181f;',
      '  --agy-card-border: rgba(255, 255, 255, 0.12);',
      '  --agy-card-text: #f1f5f9;',
      '  --agy-card-subtext: #94a3b8;',
      '  --agy-bar-bg: rgba(148, 163, 184, 0.16);',
      '}',
      ':root[data-theme="light"], body.vscode-light {',
      '  --agy-ring-track: rgba(100, 116, 139, 0.30);',
      '  --agy-ring-normal: #0f172a;',
      '  --agy-ring-text-muted: #64748b;',
      '  --agy-card-bg: #ffffff;',
      '  --agy-card-border: rgba(15, 23, 42, 0.12);',
      '  --agy-card-text: #0f172a;',
      '  --agy-card-subtext: #64748b;',
      '  --agy-bar-bg: rgba(15, 23, 42, 0.08);',
      '}',
      '.agy-ctx-ring-btn {',
      '  display: inline-flex;',
      '  align-items: center;',
      '  justify-content: center;',
      '  width: 24px;',
      '  height: 24px;',
      '  padding: 0;',
      '  margin: 0 4px 0 0;',
      '  border: none;',
      '  border-radius: 6px;',
      '  background: transparent;',
      '  cursor: pointer;',
      '  position: relative;',
      '  vertical-align: middle;',
      '  transition: background-color 120ms ease, transform 120ms ease;',
      '  flex-shrink: 0;',
      '}',
      '.agy-ctx-ring-btn:hover, .agy-ctx-ring-btn[data-pinned="true"] {',
      '  background: rgba(148, 163, 184, 0.16);',
      '}',
      '.agy-ctx-ring-btn:focus-visible {',
      '  outline: 1.5px solid rgba(56, 189, 248, 0.75);',
      '  outline-offset: 1px;',
      '}',
      '.agy-ctx-ring-svg {',
      '  width: 18px;',
      '  height: 18px;',
      '  display: block;',
      '  overflow: visible;',
      '}',
      '.agy-ctx-ring-progress {',
      '  transition: stroke-dasharray 240ms cubic-bezier(0.22, 1, 0.36, 1), stroke 180ms ease;',
      '}',
      '.agy-ctx-tooltip {',
      '  position: fixed;',
      '  z-index: 2147483647;',
      '  width: 288px;',
      '  padding: 12px 13px;',
      '  border-radius: 10px;',
      '  background: var(--agy-card-bg);',
      '  border: 1px solid var(--agy-card-border);',
      '  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.25);',
      '  color: var(--agy-card-text);',
      '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
      '  font-size: 12px;',
      '  line-height: 1.45;',
      '  pointer-events: auto;',
      '  opacity: 0;',
      '  transform: translateY(4px);',
      '  transition: opacity 130ms ease, transform 130ms ease;',
      '}',
      '.agy-ctx-tooltip[data-open="true"] {',
      '  opacity: 1;',
      '  transform: translateY(0);',
      '}',
      '.agy-ctx-tt-head {',
      '  display: flex;',
      '  align-items: baseline;',
      '  justify-content: space-between;',
      '  gap: 8px;',
      '  margin-bottom: 4px;',
      '}',
      '.agy-ctx-tt-title {',
      '  font-size: 12px;',
      '  font-weight: 600;',
      '  color: var(--agy-card-text);',
      '}',
      '.agy-ctx-tt-pct {',
      '  font-size: 13px;',
      '  font-weight: 700;',
      '  font-variant-numeric: tabular-nums;',
      '}',
      '.agy-ctx-tt-summary {',
      '  display: flex;',
      '  align-items: center;',
      '  justify-content: space-between;',
      '  gap: 8px;',
      '  font-size: 11px;',
      '  color: var(--agy-card-subtext);',
      '  margin-bottom: 9px;',
      '  font-variant-numeric: tabular-nums;',
      '}',
      '.agy-ctx-tt-model {',
      '  overflow: hidden;',
      '  text-overflow: ellipsis;',
      '  white-space: nowrap;',
      '  max-width: 145px;',
      '}',
      '.agy-ctx-bar-track {',
      '  width: 100%;',
      '  height: 7px;',
      '  border-radius: 999px;',
      '  background: var(--agy-bar-bg);',
      '  overflow: hidden;',
      '  display: flex;',
      '  align-items: stretch;',
      '  margin-bottom: 9px;',
      '}',
      '.agy-ctx-bar-seg {',
      '  height: 100%;',
      '  transition: width 220ms cubic-bezier(0.22, 1, 0.36, 1);',
      '}',
      '.agy-ctx-breakdown {',
      '  display: flex;',
      '  flex-direction: column;',
      '  gap: 4px;',
      '}',
      '.agy-ctx-bd-row {',
      '  display: flex;',
      '  align-items: center;',
      '  justify-content: space-between;',
      '  gap: 8px;',
      '  font-size: 11px;',
      '}',
      '.agy-ctx-bd-left {',
      '  display: inline-flex;',
      '  align-items: center;',
      '  gap: 6px;',
      '  color: var(--agy-card-subtext);',
      '}',
      '.agy-ctx-bd-dot {',
      '  width: 7px;',
      '  height: 7px;',
      '  border-radius: 999px;',
      '  flex-shrink: 0;',
      '}',
      '.agy-ctx-bd-val {',
      '  color: var(--agy-card-text);',
      '  font-variant-numeric: tabular-nums;',
      '  font-weight: 500;',
      '}',
      '.agy-ctx-bd-exact {',
      '  color: var(--agy-card-subtext);',
      '  font-weight: 400;',
      '  margin-left: 4px;',
      '}',
      '.agy-ctx-tt-foot {',
      '  margin-top: 8px;',
      '  padding-top: 7px;',
      '  border-top: 1px solid var(--agy-card-border);',
      '  display: flex;',
      '  align-items: center;',
      '  justify-content: space-between;',
      '  font-size: 11px;',
      '  color: var(--agy-card-subtext);',
      '  font-variant-numeric: tabular-nums;',
      '}',
      '.agy-ctx-tt-warn {',
      '  margin-top: 7px;',
      '  padding: 5px 8px;',
      '  border-radius: 6px;',
      '  font-size: 11px;',
      '  line-height: 1.35;',
      '}',
      '.agy-ctx-tt-warn[data-level="warning"] {',
      '  background: rgba(245, 158, 11, 0.14);',
      '  color: #fbbf24;',
      '}',
      '.agy-ctx-tt-warn[data-level="critical"] {',
      '  background: rgba(239, 68, 68, 0.15);',
      '  color: #f87171;',
      '}',
    ].join('\n');
    doc.head.appendChild(style);
  }

  function isVisibleElement(el) {
    if (!el) return false;
    var cur = el;
    while (cur && cur.nodeType !== 9) {
      if (cur.hasAttribute && cur.hasAttribute('hidden')) return false;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
        return false;
      }
      cur = cur.parentElement;
    }
    if (typeof el.getClientRects === 'function') {
      var rects = el.getClientRects();
      if (!rects || rects.length === 0) return false;
    }
    return true;
  }

  /**
   * Locate the Turbo / execution-mode button inside the chat composer footer so we can insert right before it.
   * @param {Document | Element} root
   * @returns {{ container: Element, turboElement: Element } | null}
   */
  function findTurboAnchor(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;

    var explicitList = root.querySelectorAll(
      '[data-agy-turbo-anchor], [data-testid="execution-mode-button"], [data-testid="turbo-button"]'
    );
    for (var eIdx = 0; eIdx < explicitList.length; eIdx++) {
      var explicit = explicitList[eIdx];
      if (explicit && explicit.parentElement && isVisibleElement(explicit)) {
        return { container: explicit.parentElement, turboElement: explicit };
      }
    }

    var modelTrigger = typeof root.querySelector === 'function'
      ? root.querySelector('[data-testid="model-selector-trigger"]')
      : null;

    var candidates = root.querySelectorAll('button, [role="button"]');
    var matches = [];
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (el.hasAttribute && el.hasAttribute(RING_ATTR)) continue;
      if (el.closest && el.closest('[data-agy-preview-controls]')) continue;
      if (!isVisibleElement(el)) continue;
      var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      var label = [
        el.getAttribute && el.getAttribute('aria-label'),
        el.getAttribute && el.getAttribute('title'),
        el.getAttribute && el.getAttribute('data-testid'),
      ].filter(Boolean).join(' ');
      if (/^(?:turbo|auto|review|strict|ask\s+before|always\s+proceed|proceed|sandbox|safe)\b/i.test(text) ||
          /\b(?:turbo|permission|execution|approval)\b/i.test(label)) {
        if (el.parentElement) {
          matches.push(el);
        }
      }
    }

    if (matches.length === 0) return null;
    if (matches.length > 1 && modelTrigger) {
      var ancestor = modelTrigger.parentElement;
      for (var depth = 0; ancestor && depth < 6; depth++, ancestor = ancestor.parentElement) {
        for (var mIdx = 0; mIdx < matches.length; mIdx++) {
          if (ancestor.contains && ancestor.contains(matches[mIdx])) {
            return { container: matches[mIdx].parentElement, turboElement: matches[mIdx] };
          }
        }
      }
    }

    return { container: matches[0].parentElement, turboElement: matches[0] };
  }

  var cachedReactFiberKey = '';

  function getReactFiber(el) {
    if (!el || typeof el !== 'object') return null;
    var raw = cachedReactFiberKey && el[cachedReactFiberKey] ? el[cachedReactFiberKey] : null;
    if (!raw) {
      var keys = Object.keys(el);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (k.indexOf('__reactFiber$') === 0 || k.indexOf('__reactInternalInstance$') === 0) {
          cachedReactFiberKey = k;
          raw = el[k];
          break;
        }
      }
    }
    if (!raw) return null;
    if (raw.alternate) {
      var root = raw;
      var guard = 0;
      while (root.return && guard < 80) {
        root = root.return;
        guard += 1;
      }
      if (root && root.stateNode && root.stateNode.current && root.stateNode.current !== root) {
        return raw.alternate;
      }
    }
    return raw;
  }

  function extractModelLabel(modelVal) {
    if (!modelVal) return '';
    if (typeof modelVal === 'string') return modelVal.trim();
    if (typeof modelVal === 'object') {
      var candidate = modelVal.label || modelVal.displayName || modelVal.name || modelVal.modelId || modelVal.id || '';
      return typeof candidate === 'string' ? candidate.trim() : '';
    }
    return '';
  }

  function normalizeConversationIdValue(val) {
    if (typeof val !== 'string') return '';
    var trimmed = val.trim();
    if (!trimmed || trimmed === 'new') return '';
    return trimmed;
  }

  /**
   * Read active conversationId and selectedModel from Antigravity's React Fiber tree.
   * @param {Document} doc
   * @param {Element | null} [anchorEl]
   */
  function readFiberConversationState(doc, anchorEl) {
    var result = {
      hasConversationContext: false,
      conversationId: '',
      selectedModel: '',
    };
    if (!doc) return result;

    var startNodes = [];
    if (typeof doc.querySelector === 'function') {
      var modelTrigger = doc.querySelector('[data-testid="model-selector-trigger"]');
      if (modelTrigger) startNodes.push(modelTrigger);
    }
    if (anchorEl && startNodes.indexOf(anchorEl) === -1) {
      startNodes.push(anchorEl);
    }
    if (typeof doc.querySelector === 'function') {
      var editor = doc.querySelector('[contenteditable="true"], textarea, [role="textbox"]');
      if (editor && startNodes.indexOf(editor) === -1) startNodes.push(editor);
    }

    var fallbackConvId = '';
    for (var sIdx = 0; sIdx < startNodes.length; sIdx++) {
      var fiber = getReactFiber(startNodes[sIdx]);
      if (!fiber) continue;

      var cur = fiber;
      for (var step = 0; cur && step < 400; step++, cur = cur.return) {
        var props = cur.memoizedProps;
        if (!props || typeof props !== 'object') continue;

        if (('conversationId' in props) && ('placement' in props)) {
          result.hasConversationContext = true;
          var exactId = normalizeConversationIdValue(props.conversationId);
          if (exactId && !result.conversationId) {
            result.conversationId = exactId;
          }
        }

        if (!fallbackConvId) {
          var directCid =
            normalizeConversationIdValue(props.conversationId) ||
            normalizeConversationIdValue(props.cascadeId) ||
            normalizeConversationIdValue(props.activeConversationId) ||
            normalizeConversationIdValue(props.currentConversationId);
          if (directCid) fallbackConvId = directCid;
        }

        if (!result.selectedModel) {
          result.selectedModel =
            extractModelLabel(props.selectedModel) ||
            extractModelLabel(props.currentModelConfig);
        }

        var ctxVal = props.value;
        if (ctxVal && typeof ctxVal === 'object') {
          if (!fallbackConvId) {
            var ctxCid =
              normalizeConversationIdValue(ctxVal.conversationId) ||
              normalizeConversationIdValue(ctxVal.cascadeId) ||
              normalizeConversationIdValue(ctxVal.activeConversationId) ||
              normalizeConversationIdValue(ctxVal.currentConversationId);
            if (ctxCid) fallbackConvId = ctxCid;
          }
          if (!result.selectedModel) {
            result.selectedModel =
              extractModelLabel(ctxVal.selectedModel) ||
              extractModelLabel(ctxVal.currentModelConfig);
          }
        }

        if (result.hasConversationContext && result.conversationId && result.selectedModel) {
          break;
        }
      }

      if (!result.conversationId && fallbackConvId) {
        result.conversationId = fallbackConvId;
      }
      if (result.conversationId && result.selectedModel) break;
    }

    if (!result.selectedModel && typeof doc.querySelector === 'function') {
      var trigger = doc.querySelector('[data-testid="model-selector-trigger"]');
      if (trigger && trigger.textContent) {
        result.selectedModel = trigger.textContent.replace(/\s+/g, ' ').trim();
      }
    }

    return result;
  }

  function readDomConversationId(node) {
    if (!node) return '';
    var attributes = ['data-conversation-id', 'data-chat-id', 'data-thread-id'];
    for (var i = 0; i < attributes.length; i++) {
      var value = node.getAttribute && node.getAttribute(attributes[i]);
      if (value && value.trim() && value.trim() !== 'new') return value.trim();
    }
    var href = node.getAttribute && node.getAttribute('href');
    var match = typeof href === 'string' &&
      /[?&](?:conversationId|conversation_id)=([^&#]+)/i.exec(href);
    if (!match) return '';
    try {
      var decoded = decodeURIComponent(match[1]).trim();
      return decoded && decoded !== 'new' ? decoded : '';
    } catch (e) {
      return '';
    }
  }

  function readUrlConversationId(doc) {
    try {
      var win = (doc && doc.defaultView) || globalRoot;
      var loc = win && win.location;
      if (!loc) return '';
      var parts = [loc.search || '', loc.hash || ''];
      for (var i = 0; i < parts.length; i++) {
        var m = /[?&#](?:conversationId|conversation_id)=([^&#]+)/i.exec(parts[i]);
        if (m && m[1]) {
          var decoded = decodeURIComponent(m[1]).trim();
          if (decoded && decoded !== 'new') return decoded;
        }
      }
    } catch (e) {}
    return '';
  }

  /**
   * Detect active conversation ID and model across React Fiber, DOM attributes, and URL.
   * @param {Document} doc
   * @param {Element | null} [anchorEl]
   */
  function detectActiveConversation(doc, anchorEl) {
    var fiber = readFiberConversationState(doc, anchorEl);
    if (fiber.conversationId) {
      return {
        conversationId: fiber.conversationId,
        selectedModel: fiber.selectedModel,
        source: 'fiber',
      };
    }
    if (fiber.hasConversationContext) {
      return {
        conversationId: 'new',
        selectedModel: fiber.selectedModel,
        source: 'fiber-new',
      };
    }

    if (doc && typeof doc.querySelectorAll === 'function') {
      var candidates = doc.querySelectorAll(
        '[data-conversation-id], [data-chat-id], [data-thread-id]'
      );
      for (var i = 0; i < candidates.length; i++) {
        var node = candidates[i];
        var id = readDomConversationId(node);
        var isActive = node.getAttribute('aria-current') === 'page' ||
          node.getAttribute('aria-selected') === 'true' ||
          node.getAttribute('aria-pressed') === 'true' ||
          node.getAttribute('data-state') === 'active' ||
          node.getAttribute('data-active') === 'true' ||
          /\b(?:active|selected)\b/i.test(String(node.className || ''));
        if (id && isActive) {
          return {
            conversationId: id,
            selectedModel: fiber.selectedModel,
            source: 'dom',
          };
        }
      }
    }

    var urlCid = readUrlConversationId(doc);
    if (urlCid) {
      return {
        conversationId: urlCid,
        selectedModel: fiber.selectedModel,
        source: 'dom',
      };
    }

    return {
      conversationId: '',
      selectedModel: fiber.selectedModel,
      source: 'fallback',
    };
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * Mount the context usage ring before `target` (or inside `container` before `beforeElement`).
   */
  function mount(options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    if (!doc) throw new Error('document is required to mount ContextUsageRing');

    injectStyles(doc);

    var container = opts.container || null;
    var beforeElement = opts.beforeElement || null;

    if (!container && beforeElement && beforeElement.parentElement) {
      container = beforeElement.parentElement;
    }
    if (!container) {
      var anchor = findTurboAnchor(doc);
      if (anchor) {
        container = anchor.container;
        beforeElement = anchor.turboElement;
      }
    }
    if (!container) {
      throw new Error('Could not find Turbo anchor or container element');
    }

    var existing = container.querySelector('[' + RING_ATTR + '="true"]');
    if (existing && existing.__agyContextRingController) {
      if (opts.initialData) existing.__agyContextRingController.update(opts.initialData);
      return existing.__agyContextRingController;
    }

    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'agy-ctx-ring-btn';
    btn.setAttribute(RING_ATTR, 'true');
    btn.setAttribute('aria-label', '上下文使用量');
    btn.setAttribute('data-pinned', 'false');

    var svgNS = 'http://www.w3.org/2000/svg';
    var svg = doc.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 18 18');
    svg.setAttribute('class', 'agy-ctx-ring-svg');
    svg.setAttribute('aria-hidden', 'true');

    var track = doc.createElementNS(svgNS, 'circle');
    track.setAttribute('cx', '9');
    track.setAttribute('cy', '9');
    track.setAttribute('r', '6.5');
    track.setAttribute('fill', 'none');
    track.setAttribute('stroke', 'var(--agy-ring-track, rgba(148, 163, 184, 0.32))');
    track.setAttribute('stroke-width', '2.35');

    var progress = doc.createElementNS(svgNS, 'circle');
    progress.setAttribute('cx', '9');
    progress.setAttribute('cy', '9');
    progress.setAttribute('r', '6.5');
    progress.setAttribute('fill', 'none');
    progress.setAttribute('stroke', 'var(--agy-ring-normal, #f8fafc)');
    progress.setAttribute('stroke-width', '2.35');
    progress.setAttribute('stroke-linecap', 'butt');
    progress.setAttribute('stroke-dasharray', '0 40.841');
    progress.setAttribute('transform', 'rotate(-90 9 9)');
    progress.setAttribute('class', 'agy-ctx-ring-progress');

    svg.appendChild(track);
    svg.appendChild(progress);
    btn.appendChild(svg);

    if (beforeElement && beforeElement.parentElement === container) {
      container.insertBefore(btn, beforeElement);
    } else {
      container.appendChild(btn);
    }

    var tooltip = doc.createElement('div');
    tooltip.className = 'agy-ctx-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    tooltip.setAttribute('data-open', 'false');
    tooltip.style.display = 'none';
    doc.body.appendChild(tooltip);

    var currentMetrics = null;
    var isHoveringBtn = false;
    var isHoveringTooltip = false;
    var isPinned = false;
    var closeTimer = null;

    function positionTooltip() {
      var win = doc.defaultView || globalRoot;
      var rect = btn.getBoundingClientRect();
      var vw = win.innerWidth || 1024;
      var vh = win.innerHeight || 768;
      var ttRect = tooltip.getBoundingClientRect();
      var ttWidth = ttRect.width || 288;
      var ttHeight = ttRect.height || 180;

      var left = rect.left + rect.width / 2 - ttWidth / 2;
      left = Math.max(10, Math.min(vw - ttWidth - 10, left));

      var top = rect.top - ttHeight - 10;
      if (top < 10) {
        top = Math.min(vh - ttHeight - 10, rect.bottom + 10);
      }

      tooltip.style.left = Math.round(left) + 'px';
      tooltip.style.top = Math.round(top) + 'px';
    }

    function renderTooltip(metrics) {
      var ring = computeRingState(metrics);
      var segments = computeBarSegments(metrics);
      var modelName = (metrics && (metrics.modelFamily || metrics.model)) || '当前模型未激活';
      var pctText = formatPercent(ring.percent);
      var pctColor = ring.status === 'normal' && isLightTheme(doc) ? '#0f172a' : ring.textColor;

      var segHtml = segments
        .map(function (seg) {
          if (seg.visualPercent <= 0) return '';
          return (
            '<div class="agy-ctx-bar-seg" style="width:' +
            seg.visualPercent +
            '%;background:' +
            seg.color +
            ';" title="' +
            escapeHtml(seg.label + ': ' + formatExactTokens(seg.tokens) + ' tokens') +
            '"></div>'
          );
        })
        .join('');

      var rowsHtml = segments
        .map(function (seg) {
          return (
            '<div class="agy-ctx-bd-row">' +
            '<span class="agy-ctx-bd-left">' +
            '<span class="agy-ctx-bd-dot" style="background:' + seg.color + '"></span>' +
            '<span>' + escapeHtml(seg.label) + '</span>' +
            '</span>' +
            '<span class="agy-ctx-bd-val">' +
            formatTokens(seg.tokens) +
            '<span class="agy-ctx-bd-exact">(' + formatExactTokens(seg.tokens) + ')</span>' +
            '</span>' +
            '</div>'
          );
        })
        .join('');

      var warnHtml = '';
      if (ring.status === 'critical') {
        warnHtml = '<div class="agy-ctx-tt-warn" data-level="critical">上下文即将占满，建议执行 /compact 压缩或新开对话</div>';
      } else if (ring.status === 'warning') {
        warnHtml = '<div class="agy-ctx-tt-warn" data-level="warning">上下文占用较高，可按需使用 /compact 释放空间</div>';
      }

      tooltip.innerHTML =
        '<div class="agy-ctx-tt-head">' +
        '<span class="agy-ctx-tt-title">上下文使用量</span>' +
        '<span class="agy-ctx-tt-pct" style="color:' + pctColor + '">' + pctText + '</span>' +
        '</div>' +
        '<div class="agy-ctx-tt-summary">' +
        '<span class="agy-ctx-tt-model" title="' + escapeHtml(modelName) + '">' + escapeHtml(modelName) + '</span>' +
        '<span>' + formatTokens(ring.usedTokens) + ' / ' + formatTokens(ring.limitTokens) + '</span>' +
        '</div>' +
        '<div class="agy-ctx-bar-track">' + segHtml + '</div>' +
        '<div class="agy-ctx-breakdown">' + rowsHtml + '</div>' +
        '<div class="agy-ctx-tt-foot">' +
        '<span>剩余可用</span>' +
        '<span>' + formatTokens(ring.remainingTokens) + ' (' + formatExactTokens(ring.remainingTokens) + ')</span>' +
        '</div>' +
        warnHtml;
    }

    function openTooltip() {
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      if (tooltip.style.display === 'none') {
        tooltip.style.display = 'block';
      }
      renderTooltip(currentMetrics || { usedTokens: 0, limitTokens: 1048576 });
      positionTooltip();
      tooltip.setAttribute('data-open', 'true');
    }

    function scheduleClose() {
      if (isPinned) return;
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(function () {
        if (!isHoveringBtn && !isHoveringTooltip && !isPinned) {
          tooltip.setAttribute('data-open', 'false');
          tooltip.style.display = 'none';
        }
      }, 120);
    }

    function update(metrics) {
      currentMetrics = metrics || { usedTokens: 0, limitTokens: 1048576 };
      var ring = computeRingState(currentMetrics);
      progress.setAttribute('stroke-dasharray', ring.dashArray);
      progress.setAttribute('stroke', ring.strokeColor);
      btn.setAttribute('data-status', ring.status);
      btn.setAttribute(
        'aria-label',
        '上下文使用量 ' + formatPercent(ring.percent) + ' (' + formatTokens(ring.usedTokens) + ' / ' + formatTokens(ring.limitTokens) + ')'
      );
      if (tooltip.getAttribute('data-open') === 'true') {
        renderTooltip(currentMetrics);
        positionTooltip();
      }
    }

    function onBtnEnter() {
      isHoveringBtn = true;
      openTooltip();
    }
    function onBtnLeave() {
      isHoveringBtn = false;
      scheduleClose();
    }
    function onTipEnter() {
      isHoveringTooltip = true;
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
    }
    function onTipLeave() {
      isHoveringTooltip = false;
      scheduleClose();
    }
    function onBtnClick(e) {
      e.stopPropagation();
      isPinned = !isPinned;
      btn.setAttribute('data-pinned', isPinned ? 'true' : 'false');
      if (isPinned) {
        openTooltip();
      } else if (!isHoveringBtn && !isHoveringTooltip) {
        scheduleClose();
      }
    }
    function onDocClick(e) {
      if (!isPinned) return;
      if (btn.contains(e.target) || tooltip.contains(e.target)) return;
      isPinned = false;
      btn.setAttribute('data-pinned', 'false');
      scheduleClose();
    }
    function onKeyDown(e) {
      if (e.key === 'Escape' && isPinned) {
        isPinned = false;
        btn.setAttribute('data-pinned', 'false');
        tooltip.setAttribute('data-open', 'false');
        tooltip.style.display = 'none';
      }
    }

    btn.addEventListener('mouseenter', onBtnEnter);
    btn.addEventListener('mouseleave', onBtnLeave);
    btn.addEventListener('focus', onBtnEnter);
    btn.addEventListener('blur', onBtnLeave);
    btn.addEventListener('click', onBtnClick);
    tooltip.addEventListener('mouseenter', onTipEnter);
    tooltip.addEventListener('mouseleave', onTipLeave);
    doc.addEventListener('click', onDocClick);
    doc.addEventListener('keydown', onKeyDown);

    function destroy() {
      if (closeTimer) clearTimeout(closeTimer);
      btn.removeEventListener('mouseenter', onBtnEnter);
      btn.removeEventListener('mouseleave', onBtnLeave);
      btn.removeEventListener('focus', onBtnEnter);
      btn.removeEventListener('blur', onBtnLeave);
      btn.removeEventListener('click', onBtnClick);
      tooltip.removeEventListener('mouseenter', onTipEnter);
      tooltip.removeEventListener('mouseleave', onTipLeave);
      doc.removeEventListener('click', onDocClick);
      doc.removeEventListener('keydown', onKeyDown);
      if (btn.parentNode) btn.parentNode.removeChild(btn);
      if (tooltip.parentNode) tooltip.parentNode.removeChild(tooltip);
    }

    var controller = {
      element: btn,
      tooltipElement: tooltip,
      update: update,
      openTooltip: openTooltip,
      destroy: destroy,
      getMetrics: function () { return currentMetrics; },
    };

    btn.__agyContextRingController = controller;
    update(opts.initialData || { usedTokens: 0, limitTokens: 1048576 });
    return controller;
  }

  /**
   * Automatically find the Turbo button, mount the ring before it, keep it attached across
   * React re-renders, and stream live context metrics from `apiBase` via SSE + polling fallback.
   */
  function autoMount(options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    if (!doc) throw new Error('document is required');

    var apiBase = String(opts.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
    var explicitConversationId = Boolean(opts.conversationId);
    var conversationId = opts.conversationId || '';
    var fallbackModel = opts.fallbackModel || '';
    var sourceMode = conversationId ? 'explicit' : 'fallback';
    var previousConversationId = conversationId;
    var awaitingNewConversation = false;
    var pollIntervalMs = Math.max(1000, Number(opts.pollIntervalMs) || 3000);
    var syncIntervalMs = Math.max(150, Number(opts.syncIntervalMs) || 500);

    var controller = null;
    var latestData = opts.initialData || { usedTokens: 0, limitTokens: 1048576 };
    var es = null;
    var pollTimer = null;
    var reconnectTimer = null;
    var mutationTimer = null;
    var syncTimer = null;
    var pendingSyncTimers = new Set();
    var paused = false;
    var destroyed = false;

    function ensureMounted() {
      if (destroyed) return;
      if (controller && controller.element && doc.contains(controller.element)) {
        return;
      }
      var anchor = findTurboAnchor(doc);
      if (!anchor) return;
      if (controller) {
        try { controller.destroy(); } catch (e) {}
      }
      controller = mount({
        document: doc,
        container: anchor.container,
        beforeElement: anchor.turboElement,
        initialData: latestData,
      });
    }

    function applyData(data, requestedConversationId) {
      if (!data || typeof data !== 'object') return;
      if (requestedConversationId !== undefined && requestedConversationId !== conversationId) {
        return;
      }
      if (awaitingNewConversation) {
        var nextConversationId = typeof data.conversationId === 'string' ? data.conversationId : '';
        if (!nextConversationId || nextConversationId === 'new' ||
            (previousConversationId && nextConversationId === previousConversationId)) {
          return;
        }
        awaitingNewConversation = false;
        conversationId = nextConversationId;
        if (!opts.disableNetwork) connectStream();
      }
      if (data.conversationId && data.conversationId !== 'new') {
        previousConversationId = data.conversationId;
      }
      latestData = data;
      if (!paused && controller) {
        controller.update(latestData);
      }
    }

    function findActionElement(target, pattern) {
      var node = target;
      while (node && node !== doc) {
        var tag = String(node.tagName || '').toLowerCase();
        var role = node.getAttribute && node.getAttribute('role');
        if (tag === 'button' || tag === 'a' || role === 'button') {
          var label = [
            node.textContent,
            node.getAttribute && node.getAttribute('aria-label'),
            node.getAttribute && node.getAttribute('title'),
          ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
          if (pattern.test(label)) return node;
        }
        node = node.parentElement;
      }
      return null;
    }

    function selectConversation(nextConversationId, nextFallbackModel, nextSourceMode) {
      var cidChanged = Boolean(nextConversationId && nextConversationId !== conversationId);
      var modelChanged = nextFallbackModel !== undefined && nextFallbackModel !== fallbackModel;
      if (nextSourceMode) sourceMode = nextSourceMode;
      if (!cidChanged && !modelChanged) return;

      if (cidChanged) {
        conversationId = nextConversationId;
        previousConversationId = nextConversationId;
        awaitingNewConversation = false;
      }
      if (nextFallbackModel !== undefined) {
        fallbackModel = nextFallbackModel || '';
      }
      if (!opts.disableNetwork) connectStream();
    }

    function beginNewConversation(nextFallbackModel, nextSourceMode) {
      if (conversationId !== 'new') {
        previousConversationId = latestData.conversationId || conversationId || previousConversationId;
      }
      awaitingNewConversation = false;
      conversationId = 'new';
      if (nextSourceMode) sourceMode = nextSourceMode;
      if (nextFallbackModel !== undefined) fallbackModel = nextFallbackModel || '';

      var limitTokens = Math.max(1, Number(latestData.limitTokens) || 1048576);
      if (fallbackModel && /claude/i.test(fallbackModel)) {
        limitTokens = 200000;
      } else if (fallbackModel && /gemini/i.test(fallbackModel)) {
        limitTokens = 1048576;
      }

      latestData = {
        conversationId: 'new',
        title: '新对话',
        model: fallbackModel || '',
        modelFamily: fallbackModel || '',
        usedTokens: 0,
        limitTokens: limitTokens,
        remainingTokens: limitTokens,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokensSum: 0,
        status: 'empty',
        source: 'new',
      };
      if (!paused && controller) controller.update(latestData);
      if (!opts.disableNetwork) connectStream();
    }

    function beginNewConversationSubmission() {
      if (conversationId !== 'new') return;
      awaitingNewConversation = true;
      conversationId = '';
      if (!opts.disableNetwork) connectStream();
    }

    function syncActiveConversation() {
      if (destroyed || explicitConversationId) return;
      var anchorEl = controller && controller.element ? controller.element : null;
      var detected = detectActiveConversation(doc, anchorEl);
      var nextModel = detected.selectedModel || '';

      if (detected.source === 'fiber') {
        sourceMode = 'fiber';
        selectConversation(detected.conversationId, nextModel, 'fiber');
        return;
      }

      if (detected.source === 'fiber-new') {
        sourceMode = 'fiber-new';
        if (conversationId !== 'new' || nextModel !== fallbackModel) {
          beginNewConversation(nextModel, 'fiber-new');
        }
        return;
      }

      if (detected.source === 'dom') {
        sourceMode = 'dom';
        if ((conversationId === 'new' || awaitingNewConversation) &&
            detected.conversationId === previousConversationId) {
          return;
        }
        selectConversation(detected.conversationId, nextModel, 'dom');
        return;
      }

      if (nextModel !== fallbackModel) {
        fallbackModel = nextModel;
        if (!opts.disableNetwork && (!latestData.model || conversationId === 'new')) {
          connectStream();
        }
      }
    }

    function scheduleDelayedSync(delayMs) {
      if (destroyed) return;
      var timer = setTimeout(function () {
        pendingSyncTimers.delete(timer);
        if (!destroyed) {
          ensureMounted();
          syncActiveConversation();
        }
      }, delayMs);
      pendingSyncTimers.add(timer);
    }

    function onDocumentClick(event) {
      if (findActionElement(event.target, /\bnew\s+(?:conversation|chat)\b|新建(?:对话|聊天)/i)) {
        beginNewConversation();
        scheduleDelayedSync(150);
        scheduleDelayedSync(450);
        return;
      }
      if (findActionElement(event.target, /\b(?:send|send message|submit)\b|发送(?:消息)?/i)) {
        beginNewConversationSubmission();
        scheduleDelayedSync(150);
        scheduleDelayedSync(450);
        return;
      }
      var node = event.target;
      while (node && node !== doc) {
        var selectedConversationId = readDomConversationId(node);
        if (selectedConversationId) {
          selectConversation(selectedConversationId, undefined, 'dom');
          return;
        }
        node = node.parentElement;
      }
      scheduleDelayedSync(150);
      scheduleDelayedSync(450);
    }

    function isComposerTarget(target) {
      if (!target) return false;
      var tag = String(target.tagName || '').toLowerCase();
      var role = target.getAttribute && target.getAttribute('role');
      var label = [
        target.getAttribute && target.getAttribute('aria-label'),
        target.getAttribute && target.getAttribute('placeholder'),
        target.getAttribute && target.getAttribute('data-placeholder'),
      ].filter(Boolean).join(' ');
      if (tag === 'textarea' || target.isContentEditable === true || role === 'textbox' ||
          /ask anything|message|prompt/i.test(label)) {
        return true;
      }
      if (typeof target.closest === 'function') {
        return Boolean(target.closest('[contenteditable="true"], textarea, [role="textbox"]'));
      }
      return false;
    }

    function onDocumentKeyDown(event) {
      var isSubmitChord = event.key === 'Enter' && (!event.shiftKey || event.ctrlKey || event.metaKey);
      if (isSubmitChord && isComposerTarget(event.target)) {
        beginNewConversationSubmission();
        scheduleDelayedSync(150);
      }
    }

    function onDocumentSubmit(event) {
      if (conversationId !== 'new' || !event.target || typeof event.target.querySelector !== 'function') return;
      if (event.target.querySelector('[contenteditable="true"], textarea, [role="textbox"]')) {
        beginNewConversationSubmission();
        scheduleDelayedSync(150);
      }
    }

    function onVisibilityOrFocus() {
      if (!destroyed && !(doc.hidden === true)) {
        ensureMounted();
        syncActiveConversation();
      }
    }

    function buildQuery() {
      var params = [];
      if (conversationId) params.push('conversationId=' + encodeURIComponent(conversationId));
      if (fallbackModel) params.push('fallbackModel=' + encodeURIComponent(fallbackModel));
      return params.length ? '?' + params.join('&') : '';
    }

    function fetchSnapshot() {
      if (destroyed || paused || typeof fetch !== 'function') return;
      var requestedConversationId = conversationId;
      fetch(apiBase + '/api/context' + buildQuery())
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) { if (data) applyData(data, requestedConversationId); })
        .catch(function () {});
    }

    function startPollingFallback() {
      if (pollTimer || destroyed) return;
      fetchSnapshot();
      pollTimer = setInterval(fetchSnapshot, pollIntervalMs);
    }

    function stopPollingFallback() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function connectStream() {
      if (destroyed || opts.disableNetwork) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (es) {
        try { es.close(); } catch (e) {}
        es = null;
      }
      if (typeof EventSource !== 'function') {
        startPollingFallback();
        return;
      }

      fetchSnapshot();

      try {
        var requestedConversationId = conversationId;
        es = new EventSource(apiBase + '/api/events' + buildQuery());
        es.addEventListener('context', function (evt) {
          stopPollingFallback();
          try {
            applyData(JSON.parse(evt.data), requestedConversationId);
          } catch (e) {}
        });
        es.onerror = function () {
          if (es) {
            try { es.close(); } catch (e) {}
            es = null;
          }
          startPollingFallback();
          if (!reconnectTimer && !destroyed) {
            reconnectTimer = setTimeout(function () {
              reconnectTimer = null;
              connectStream();
            }, 5000);
          }
        };
      } catch (e) {
        startPollingFallback();
      }
    }

    ensureMounted();
    if (!conversationId) {
      var initialDetected = detectActiveConversation(doc, controller && controller.element ? controller.element : null);
      if (initialDetected.selectedModel) fallbackModel = initialDetected.selectedModel;
      if (initialDetected.source === 'fiber' || initialDetected.source === 'dom') {
        conversationId = initialDetected.conversationId;
        previousConversationId = conversationId;
        sourceMode = initialDetected.source;
      } else if (initialDetected.source === 'fiber-new') {
        sourceMode = 'fiber-new';
        beginNewConversation(initialDetected.selectedModel, 'fiber-new');
      }
    }
    doc.addEventListener('click', onDocumentClick, true);
    doc.addEventListener('keydown', onDocumentKeyDown, true);
    doc.addEventListener('submit', onDocumentSubmit, true);
    doc.addEventListener('visibilitychange', onVisibilityOrFocus);

    var win = doc.defaultView || globalRoot;
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('popstate', onVisibilityOrFocus);
      win.addEventListener('hashchange', onVisibilityOrFocus);
      win.addEventListener('focus', onVisibilityOrFocus);
    }

    if (!opts.disableNetwork) {
      connectStream();
    }

    syncTimer = setInterval(function () {
      if (!destroyed && !paused && !(doc.hidden === true)) {
        ensureMounted();
        syncActiveConversation();
      }
    }, syncIntervalMs);

    var observer = null;
    if (typeof MutationObserver === 'function' && doc.body) {
      observer = new MutationObserver(function () {
        if (mutationTimer) return;
        mutationTimer = setTimeout(function () {
          mutationTimer = null;
          ensureMounted();
          syncActiveConversation();
        }, 120);
      });
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-current', 'aria-selected', 'aria-pressed', 'data-state', 'data-active', 'data-conversation-id'],
      });
    }

    return {
      ensureMounted: ensureMounted,
      setConversationId: function (nextCid) {
        explicitConversationId = Boolean(nextCid);
        conversationId = nextCid || '';
        awaitingNewConversation = false;
        sourceMode = nextCid ? 'explicit' : 'fallback';
        if (conversationId && conversationId !== 'new') previousConversationId = conversationId;
        if (!opts.disableNetwork) connectStream();
      },
      setPaused: function (flag) {
        paused = Boolean(flag);
        if (!paused) {
          if (controller) controller.update(latestData);
          if (!opts.disableNetwork) fetchSnapshot();
        }
      },
      updateManual: function (data) {
        if (controller) controller.update(data);
      },
      getController: function () { return controller; },
      getDebugState: function () {
        return {
          conversationId: conversationId,
          fallbackModel: fallbackModel,
          awaitingNewConversation: awaitingNewConversation,
          sourceMode: sourceMode,
          mounted: Boolean(controller && controller.element && doc.contains(controller.element)),
          latestData: latestData,
        };
      },
      destroy: function () {
        destroyed = true;
        doc.removeEventListener('click', onDocumentClick, true);
        doc.removeEventListener('keydown', onDocumentKeyDown, true);
        doc.removeEventListener('submit', onDocumentSubmit, true);
        doc.removeEventListener('visibilitychange', onVisibilityOrFocus);
        if (win && typeof win.removeEventListener === 'function') {
          win.removeEventListener('popstate', onVisibilityOrFocus);
          win.removeEventListener('hashchange', onVisibilityOrFocus);
          win.removeEventListener('focus', onVisibilityOrFocus);
        }
        if (observer) observer.disconnect();
        if (mutationTimer) clearTimeout(mutationTimer);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        if (syncTimer) clearInterval(syncTimer);
        pendingSyncTimers.forEach(function (t) { clearTimeout(t); });
        pendingSyncTimers.clear();
        stopPollingFallback();
        if (es) {
          try { es.close(); } catch (e) {}
          es = null;
        }
        if (controller) {
          controller.destroy();
          controller = null;
        }
      },
    };
  }

  return {
    DEFAULT_API_BASE: DEFAULT_API_BASE,
    BREAKDOWN_META: BREAKDOWN_META,
    formatTokens: formatTokens,
    formatExactTokens: formatExactTokens,
    formatPercent: formatPercent,
    computeRingState: computeRingState,
    computeBarSegments: computeBarSegments,
    findTurboAnchor: findTurboAnchor,
    readFiberConversationState: readFiberConversationState,
    detectActiveConversation: detectActiveConversation,
    mount: mount,
    autoMount: autoMount,
  };
});
