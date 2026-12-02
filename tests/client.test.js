import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ringCode = fs.readFileSync(path.resolve(__dirname, '../client/composer-ring.js'), 'utf-8');
const sandbox = {
  globalThis: null,
  window: {},
  module: { exports: {} },
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
};
sandbox.globalThis = sandbox;
vm.runInNewContext(ringCode, sandbox, { filename: 'composer-ring.js' });
const ringLib = sandbox.AgyContextUsageRing || sandbox.module.exports;

test('computeRingState handles 0%, tiny non-zero, warning, critical, and 100% states', () => {
  const zero = ringLib.computeRingState({ usedTokens: 0, limitTokens: 100000 });
  assert.equal(zero.status, 'empty');
  assert.equal(zero.visualRatio, 0);
  assert.match(zero.dashArray, /^0 /);

  const tiny = ringLib.computeRingState({ usedTokens: 100, limitTokens: 1000000 });
  assert.equal(tiny.status, 'normal');
  assert.equal(tiny.visualRatio, 0.03);
  assert.match(tiny.strokeColor, /#f8fafc/);

  const warn = ringLib.computeRingState({ usedTokens: 85000, limitTokens: 100000 });
  assert.equal(warn.status, 'warning');
  assert.equal(warn.strokeColor, '#f59e0b');

  const crit = ringLib.computeRingState({ usedTokens: 97000, limitTokens: 100000 });
  assert.equal(crit.status, 'critical');
  assert.equal(crit.strokeColor, '#ef4444');

  const full = ringLib.computeRingState({ usedTokens: 120000, limitTokens: 100000 });
  assert.equal(full.clampedRatio, 1);
  assert.equal(full.remainingTokens, 0);
});

test('computeBarSegments produces colored segments within 100% width', () => {
  const segs = ringLib.computeBarSegments({
    limitTokens: 200000,
    cacheReadTokens: 100000,
    inputTokens: 40000,
    outputTokens: 500,
  });
  assert.equal(segs.length, 3);
  assert.equal(segs[0].label, '缓存读取');
  assert.equal(segs[1].label, '新输入');
  assert.equal(segs[2].label, '最近输出');
  assert.ok(segs[2].visualPercent >= 1.5);
  const sum = segs.reduce((acc, s) => acc + s.visualPercent, 0);
  assert.ok(sum <= 100.001);
});

test('ring mount, new chats, and conversation switching preserve the matching context', () => {
  const createdNodes = [];
  const styleNodes = [];
  const documentListeners = new Map();

  function makeEl(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      parentElement: null,
      parentNode: null,
      style: {},
      className: '',
      textContent: '',
      _innerHTML: '',
      set innerHTML(v) { this._innerHTML = v; },
      get innerHTML() { return this._innerHTML; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(child) {
        child.parentElement = el;
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      insertBefore(newNode, refNode) {
        newNode.parentElement = el;
        newNode.parentNode = el;
        const idx = el.children.indexOf(refNode);
        if (idx === -1) el.children.push(newNode);
        else el.children.splice(idx, 0, newNode);
        return newNode;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx !== -1) el.children.splice(idx, 1);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      dispatch(type, evt = {}) {
        for (const fn of listeners.get(type) || []) fn(evt);
      },
      contains(target) {
        if (target === el) return true;
        return el.children.some((c) => c.contains && c.contains(target));
      },
      closest() { return null; },
      getBoundingClientRect() {
        return { left: 600, top: 700, right: 624, bottom: 724, width: 24, height: 24 };
      },
      querySelector(sel) {
        if (sel.includes('data-agy-context-ring')) {
          return el.children.find((c) => c.getAttribute('data-agy-context-ring') === 'true') || null;
        }
        return null;
      },
    };
    createdNodes.push(el);
    return el;
  }

  const footer = makeEl('div');
  const turboBtn = makeEl('button');
  turboBtn.textContent = 'Turbo';
  footer.appendChild(turboBtn);
  const newConversationBtn = makeEl('button');
  newConversationBtn.textContent = 'New Conversation';
  const sendBtn = makeEl('button');
  sendBtn.textContent = 'Send';
  const activeConversationBtn = makeEl('button');
  activeConversationBtn.setAttribute('data-conversation-id', 'active-conversation');
  activeConversationBtn.setAttribute('aria-current', 'page');

  const head = makeEl('head');
  const body = makeEl('body');
  body.appendChild(footer);

  const fakeDoc = {
    documentElement: { getAttribute: () => 'dark' },
    head,
    body,
    defaultView: { innerWidth: 1280, innerHeight: 800 },
    getElementById(id) {
      return styleNodes.find((s) => s.id === id) || null;
    },
    createElement(tag) {
      const node = makeEl(tag);
      if (tag === 'style') styleNodes.push(node);
      return node;
    },
    createElementNS(_ns, tag) {
      return makeEl(tag);
    },
    querySelector(sel) {
      if (sel.includes('data-agy-turbo-anchor')) return null;
      return null;
    },
    querySelectorAll() {
      return [activeConversationBtn, newConversationBtn, sendBtn, turboBtn];
    },
    contains(target) { return body.contains(target); },
    addEventListener(type, fn) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const listeners = documentListeners.get(type) || [];
      documentListeners.set(type, listeners.filter((listener) => listener !== fn));
    },
  };

  const anchor = ringLib.findTurboAnchor(fakeDoc);
  assert.ok(anchor);
  assert.equal(anchor.turboElement, turboBtn);

  turboBtn.textContent = '';
  turboBtn.setAttribute('aria-label', 'Agent permissions preset selector, current: Turbo');
  const labeledAnchor = ringLib.findTurboAnchor(fakeDoc);
  assert.ok(labeledAnchor);
  assert.equal(labeledAnchor.turboElement, turboBtn);
  turboBtn.textContent = 'Turbo';

  const ctrl = ringLib.mount({
    document: fakeDoc,
    container: anchor.container,
    beforeElement: anchor.turboElement,
    initialData: {
      modelFamily: 'Gemini 4 Neon',
      usedTokens: 52000,
      limitTokens: 1048576,
      cacheReadTokens: 40000,
      inputTokens: 10000,
      outputTokens: 2000,
    },
  });

  // Ring inserted directly before Turbo button
  assert.equal(footer.children[0], ctrl.element);
  assert.equal(footer.children[1], turboBtn);

  // Hover opens tooltip with segmented bar + Chinese breakdown labels
  ctrl.element.dispatch('mouseenter');
  assert.equal(ctrl.tooltipElement.getAttribute('data-open'), 'true');
  assert.match(ctrl.tooltipElement.innerHTML, /agy-ctx-bar-seg/);
  assert.match(ctrl.tooltipElement.innerHTML, /缓存读取/);
  assert.match(ctrl.tooltipElement.innerHTML, /新输入/);
  assert.match(ctrl.tooltipElement.innerHTML, /最近输出/);

  ctrl.destroy();

  const streams = [];
  sandbox.EventSource = function FakeEventSource(url) {
    this.url = url;
    this.listeners = new Map();
    this.closed = false;
    streams.push(this);
  };
  sandbox.EventSource.prototype.addEventListener = function (type, fn) {
    this.listeners.set(type, fn);
  };
  sandbox.EventSource.prototype.close = function () {
    this.closed = true;
  };
  sandbox.EventSource.prototype.emit = function (type, data) {
    const listener = this.listeners.get(type);
    if (listener) listener({ data: JSON.stringify(data) });
  };

  const oldConversation = {
    conversationId: 'active-conversation',
    usedTokens: 45000,
    limitTokens: 100000,
  };
  const nextConversation = {
    conversationId: 'new-conversation',
    usedTokens: 250,
    limitTokens: 100000,
  };
  const selectedConversation = {
    conversationId: 'selected-conversation',
    usedTokens: 900,
    limitTokens: 100000,
  };
  const auto = ringLib.autoMount({
    document: fakeDoc,
    apiBase: 'http://127.0.0.1:47321',
    initialData: oldConversation,
  });
  assert.match(streams.at(-1).url, /conversationId=active-conversation$/);
  const dispatch = (type, target) => {
    for (const listener of [...(documentListeners.get(type) || [])]) {
      listener({ target, key: 'Enter', shiftKey: false });
    }
  };

  dispatch('click', newConversationBtn);
  assert.equal(auto.getController().getMetrics().usedTokens, 0);
  assert.match(streams.at(-1).url, /conversationId=new$/);

  dispatch('click', sendBtn);
  assert.equal(streams.at(-1).url, 'http://127.0.0.1:47321/api/events');
  streams.at(-1).emit('context', oldConversation);
  assert.equal(auto.getController().getMetrics().usedTokens, 0);

  streams.at(-1).emit('context', nextConversation);
  assert.equal(auto.getController().getMetrics().usedTokens, 250);
  assert.match(streams.at(-1).url, /conversationId=new-conversation$/);

  const oldStream = streams.at(-1);
  const selectedConversationBtn = makeEl('button');
  selectedConversationBtn.setAttribute('data-conversation-id', 'selected-conversation');
  dispatch('click', selectedConversationBtn);
  assert.match(streams.at(-1).url, /conversationId=selected-conversation$/);
  oldStream.emit('context', nextConversation);
  assert.equal(auto.getController().getMetrics().usedTokens, 250);
  streams.at(-1).emit('context', selectedConversation);
  assert.equal(auto.getController().getMetrics().usedTokens, 900);

  auto.destroy();
  delete sandbox.EventSource;
});

test('readFiberConversationState, permission-mode anchors, and in-place Fiber switching work reliably', async () => {
  const styleNodes = [];
  const documentListeners = new Map();

  function makeEl(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      children: [],
      parentElement: null,
      parentNode: null,
      style: {},
      className: '',
      textContent: '',
      _innerHTML: '',
      set innerHTML(v) { this._innerHTML = v; },
      get innerHTML() { return this._innerHTML; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(child) {
        child.parentElement = el;
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      insertBefore(newNode, refNode) {
        newNode.parentElement = el;
        newNode.parentNode = el;
        const idx = el.children.indexOf(refNode);
        if (idx === -1) el.children.push(newNode);
        else el.children.splice(idx, 0, newNode);
        return newNode;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx !== -1) el.children.splice(idx, 1);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      contains(target) {
        if (target === el) return true;
        return el.children.some((c) => c.contains && c.contains(target));
      },
      closest() { return null; },
      getBoundingClientRect() {
        return { left: 600, top: 700, right: 624, bottom: 724, width: 24, height: 24 };
      },
      querySelector(sel) {
        if (sel.includes('data-agy-context-ring')) {
          return el.children.find((c) => c.getAttribute('data-agy-context-ring') === 'true') || null;
        }
        return null;
      },
    };
    return el;
  }

  const footer = makeEl('div');
  const modelTrigger = makeEl('button');
  modelTrigger.setAttribute('data-testid', 'model-selector-trigger');
  modelTrigger.textContent = 'Claude Opus 4.6 (Thinking)';
  const modeBtn = makeEl('button');
  modeBtn.textContent = 'Auto'; // Non-Turbo mode!
  footer.appendChild(modelTrigger);
  footer.appendChild(modeBtn);

  // Build React Fiber tree with alternate check (simulating committed vs work-in-progress Fiber)
  const staleConvProps = { conversationId: 'stale-conv', placement: 'bottom' };
  const liveConvProps = { conversationId: 'fiber-conv-1', placement: 'bottom' };
  const liveModelProps = { selectedModel: { label: 'Claude Opus 4.6 (Thinking)' } };

  const staleRoot = { return: null, stateNode: { current: null } };
  const liveRoot = { return: null, stateNode: { current: null } };
  liveRoot.stateNode.current = liveRoot;
  staleRoot.stateNode.current = liveRoot;

  const liveConvFiber = { memoizedProps: liveConvProps, return: liveRoot };
  const liveModelFiber = { memoizedProps: liveModelProps, return: liveConvFiber };
  const staleConvFiber = { memoizedProps: staleConvProps, return: staleRoot };
  const staleModelFiber = { memoizedProps: liveModelProps, return: staleConvFiber, alternate: liveModelFiber };
  modelTrigger.__reactFiber$test = staleModelFiber;

  const head = makeEl('head');
  const body = makeEl('body');
  body.appendChild(footer);

  const fakeDoc = {
    hidden: false,
    documentElement: { getAttribute: () => 'dark' },
    head,
    body,
    defaultView: { innerWidth: 1280, innerHeight: 800 },
    getElementById(id) {
      return styleNodes.find((s) => s.id === id) || null;
    },
    createElement(tag) {
      const node = makeEl(tag);
      if (tag === 'style') styleNodes.push(node);
      return node;
    },
    createElementNS(_ns, tag) {
      return makeEl(tag);
    },
    querySelector(sel) {
      if (sel.includes('model-selector-trigger')) return modelTrigger;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('data-agy-turbo-anchor')) return [];
      if (sel.includes('button')) return [modelTrigger, modeBtn];
      return [];
    },
    contains(target) { return body.contains(target); },
    addEventListener(type, fn) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const listeners = documentListeners.get(type) || [];
      documentListeners.set(type, listeners.filter((listener) => listener !== fn));
    },
  };

  // Non-Turbo permission mode button is found
  const anchor = ringLib.findTurboAnchor(fakeDoc);
  assert.ok(anchor);
  assert.equal(anchor.turboElement, modeBtn);

  // Fiber reads live alternate tree, not stale tree
  const detected = ringLib.detectActiveConversation(fakeDoc, modeBtn);
  assert.equal(detected.source, 'fiber');
  assert.equal(detected.conversationId, 'fiber-conv-1');
  assert.equal(detected.selectedModel, 'Claude Opus 4.6 (Thinking)');

  const streams = [];
  sandbox.EventSource = function FakeEventSource(url) {
    this.url = url;
    this.listeners = new Map();
    streams.push(this);
  };
  sandbox.EventSource.prototype.addEventListener = function (type, fn) {
    this.listeners.set(type, fn);
  };
  sandbox.EventSource.prototype.close = function () {};

  const auto = ringLib.autoMount({
    document: fakeDoc,
    apiBase: 'http://127.0.0.1:47321',
    syncIntervalMs: 150,
  });

  assert.equal(auto.getDebugState().conversationId, 'fiber-conv-1');
  assert.match(streams.at(-1).url, /conversationId=fiber-conv-1/);
  assert.match(streams.at(-1).url, /fallbackModel=Claude/);

  // Simulate React updating conversationId in-place to undefined (New Chat)
  liveConvProps.conversationId = undefined;
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(auto.getDebugState().conversationId, 'new');
  assert.equal(auto.getController().getMetrics().usedTokens, 0);
  assert.equal(auto.getController().getMetrics().limitTokens, 200000);

  // Simulate switching directly to another existing conversation in-place (must unlock 'new')
  liveConvProps.conversationId = 'fiber-conv-2';
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(auto.getDebugState().conversationId, 'fiber-conv-2');
  assert.match(streams.at(-1).url, /conversationId=fiber-conv-2/);

  auto.destroy();
  delete sandbox.EventSource;
});
