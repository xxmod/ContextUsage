import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GEMINI_DEFAULT_LIMIT,
  CLAUDE_DEFAULT_LIMIT,
  normalizeModelFamily,
  resolveContextLimit,
  loadCustomLimits,
  saveCustomLimits,
  buildLimitsCatalog,
} from '../sidecars/context_usage/src/models.js';

test('normalizeModelFamily maps Gemini and Claude aliases cleanly', () => {
  assert.equal(normalizeModelFamily('gemini-4-neon-high'), 'Gemini 4 Neon');
  assert.equal(normalizeModelFamily('Orchestrator (Neon)'), 'Gemini 4 Neon');
  assert.equal(normalizeModelFamily('gemini-4-carbon-xhigh'), 'Gemini 4 Carbon');
  assert.equal(normalizeModelFamily('claude-opus-4-6-thinking'), 'Claude Opus 4.6');
  assert.equal(normalizeModelFamily('claude-sonnet-5-5'), 'Claude Sonnet 5.5');
  assert.equal(normalizeModelFamily(''), 'Unknown');
});

test('resolveContextLimit applies overrides, built-in table, and keyword fallback', () => {
  const g = resolveContextLimit('gemini-4-neon-high', {});
  assert.equal(g.limitTokens, GEMINI_DEFAULT_LIMIT);
  assert.equal(g.source, 'default');

  const c = resolveContextLimit('claude-opus-4-6-thinking', {});
  assert.equal(c.limitTokens, CLAUDE_DEFAULT_LIMIT);
  assert.equal(c.source, 'default');

  const custom = resolveContextLimit('claude-opus-4-6-thinking', { 'Claude Opus 4.6': 1_000_000 });
  assert.equal(custom.limitTokens, 1_000_000);
  assert.equal(custom.source, 'custom');

  const unknownClaude = resolveContextLimit('claude-custom-experimental', {});
  assert.equal(unknownClaude.limitTokens, CLAUDE_DEFAULT_LIMIT);
  assert.equal(unknownClaude.source, 'fallback');

  const unknownOther = resolveContextLimit('some-new-model', {});
  assert.equal(unknownOther.limitTokens, GEMINI_DEFAULT_LIMIT);
  assert.equal(unknownOther.source, 'fallback');
});

test('saveCustomLimits and loadCustomLimits persist atomically and filter invalid entries', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ctx-models-'));
  try {
    const saved = saveCustomLimits(tmpDir, {
      'Claude Opus 4.6': 512000,
      'Invalid Negative': -10,
      'Invalid Zero': 0,
    });
    assert.deepEqual(saved.overrides, { 'Claude Opus 4.6': 512000 });

    const loaded = loadCustomLimits(tmpDir);
    assert.deepEqual(loaded.overrides, { 'Claude Opus 4.6': 512000 });
    assert.ok(loaded.updatedAt);

    const catalog = buildLimitsCatalog(['gemini-4-neon-high', 'custom-foo'], loaded.overrides);
    const opus = catalog.find((x) => x.family === 'Claude Opus 4.6');
    assert.equal(opus.effectiveLimitTokens, 512000);
    assert.equal(opus.isCustom, true);
    assert.ok(catalog.some((x) => x.family === 'Custom Foo'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
