import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ContextUsageReader,
  computeContextMetrics,
  parseTranscriptContent,
} from '../sidecars/context_usage/src/reader.js';

function encodeVarint(num) {
  let v = BigInt(num);
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeLengthDelimited(fieldNum, buf) {
  const tag = encodeVarint((fieldNum << 3) | 2);
  const len = encodeVarint(buf.length);
  return Buffer.concat([tag, len, buf]);
}

function encodeVarintField(fieldNum, val) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(val)]);
}

test('parseTranscriptContent reads latest step with token usage', () => {
  const lines = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'hi' }),
    JSON.stringify({
      step_index: 1,
      model: 'gemini-4-neon-high',
      input_tokens: 1000,
      cache_read_tokens: 500,
      output_tokens: 200,
      created_at: '2026-11-28T12:00:00Z',
    }),
    JSON.stringify({
      step_index: 2,
      model: 'gemini-4-neon-high',
      input_tokens: 800,
      cache_read_tokens: 1700,
      output_tokens: 300,
      created_at: '2026-11-28T12:01:00Z',
    }),
  ].join('\n');

  const parsed = parseTranscriptContent(lines);
  assert.equal(parsed.stepCount, 2);
  assert.equal(parsed.totalTokensSum, 4500);
  assert.deepEqual(parsed.latestUsage, {
    inputTokens: 800,
    cacheReadTokens: 1700,
    outputTokens: 300,
    model: 'gemini-4-neon-high',
    stepIndex: 2,
    updatedAt: '2026-11-28T12:01:00Z',
    source: 'transcript',
  });
});

test('computeContextMetrics computes status thresholds and breakdown accurately', () => {
  const empty = computeContextMetrics({ rawModel: 'gemini-4-neon-high' });
  assert.equal(empty.status, 'empty');
  assert.equal(empty.usedTokens, 0);

  const normal = computeContextMetrics({
    rawModel: 'claude-opus-4-6',
    inputTokens: 10000,
    cacheReadTokens: 40000,
    outputTokens: 2000,
  });
  assert.equal(normal.usedTokens, 52000);
  assert.equal(normal.limitTokens, 200000);
  assert.equal(normal.status, 'normal');
  assert.equal(normal.percent, 26);
  assert.equal(normal.breakdown.length, 3);

  const warning = computeContextMetrics({
    rawModel: 'claude-opus-4-6',
    inputTokens: 165000,
  });
  assert.equal(warning.status, 'warning');

  const critical = computeContextMetrics({
    rawModel: 'claude-opus-4-6',
    inputTokens: 195000,
  });
  assert.equal(critical.status, 'critical');
});

test('ContextUsageReader reads transcript, skips child subagents, and falls back to sqlite protobuf', () => {
  const tmpAppDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ctx-reader-'));
  try {
    const sumDb = new DatabaseSync(path.join(tmpAppDir, 'conversation_summaries.db'));
    sumDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        last_modified_time TEXT,
        parent_conversation_id TEXT,
        workspace_uris TEXT
      );
    `);
    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)')
      .run('conv-main', 'Main Chat', '2026-11-28T10:00:00Z', '', '[]');
    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)')
      .run('conv-child', 'Child Subagent', '2026-11-28T12:00:00Z', 'conv-main', '[]');
    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)')
      .run('conv-sqlite', 'SQLite Only Chat', '2026-11-28T09:00:00Z', '', '[]');
    sumDb.close();

    // Main conversation with transcript.jsonl
    const trDir = path.join(tmpAppDir, 'brain', 'conv-main', '.system_generated', 'logs');
    fs.mkdirSync(trDir, { recursive: true });
    fs.writeFileSync(
      path.join(trDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 3,
        model: 'gemini-4-neon-high',
        input_tokens: 12000,
        cache_read_tokens: 30000,
        output_tokens: 1500,
        created_at: '2026-11-28T10:00:00Z',
      }) + '\n',
      'utf-8'
    );

    // Child conversation newer than main, must be excluded from auto-selection
    const childTrDir = path.join(tmpAppDir, 'brain', 'conv-child', '.system_generated', 'logs');
    fs.mkdirSync(childTrDir, { recursive: true });
    fs.writeFileSync(
      path.join(childTrDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 0,
        model: 'gemini-4-neon-high',
        input_tokens: 999999,
      }) + '\n',
      'utf-8'
    );

    // SQLite-only conversation with encoded protobuf
    fs.mkdirSync(path.join(tmpAppDir, 'conversations'), { recursive: true });
    const convDb = new DatabaseSync(path.join(tmpAppDir, 'conversations', 'conv-sqlite.db'));
    convDb.exec(`
      CREATE TABLE gen_metadata (data BLOB);
      CREATE TABLE steps (idx INTEGER, metadata BLOB);
    `);
    const genEntry = Buffer.concat([
      encodeVarintField(3, 42),
      encodeLengthDelimited(21, Buffer.from('Claude Opus 4.6')),
    ]);
    convDb.prepare('INSERT INTO gen_metadata VALUES (?)').run(encodeLengthDelimited(1, genEntry));

    const usageMsg = Buffer.concat([
      encodeVarintField(1, 42),
      encodeVarintField(2, 5000),
      encodeVarintField(3, 1000),
      encodeVarintField(5, 14000),
    ]);
    const stepMeta = Buffer.concat([
      encodeLengthDelimited(1, encodeVarintField(1, 1795860000)),
      encodeLengthDelimited(9, usageMsg),
    ]);
    convDb.prepare('INSERT INTO steps VALUES (?, ?)').run(0, stepMeta);
    convDb.close();
    const olderTime = new Date('2026-11-28T09:00:00Z');
    fs.utimesSync(path.join(tmpAppDir, 'conversations', 'conv-sqlite.db'), olderTime, olderTime);

    const reader = new ContextUsageReader(tmpAppDir);

    // Auto-select picks conv-main (ignoring conv-child)
    const autoCtx = reader.getContext();
    assert.equal(autoCtx.conversationId, 'conv-main');
    assert.equal(autoCtx.usedTokens, 43500);
    assert.equal(autoCtx.source, 'transcript');

    // Explicit SQLite fallback conversation
    const sqliteCtx = reader.getContext({ conversationId: 'conv-sqlite' });
    assert.equal(sqliteCtx.conversationId, 'conv-sqlite');
    assert.equal(sqliteCtx.modelFamily, 'Claude Opus 4.6');
    assert.equal(sqliteCtx.usedTokens, 20000);
    assert.equal(sqliteCtx.limitTokens, 200000);
    assert.equal(sqliteCtx.source, 'sqlite');

    // Explicit new conversation
    const newCtx = reader.getContext({ conversationId: 'new' });
    assert.equal(newCtx.usedTokens, 0);
    assert.equal(newCtx.status, 'empty');
  } finally {
    fs.rmSync(tmpAppDir, { recursive: true, force: true });
  }
});

test('ContextUsageReader prevents WAL/orphan hijacking, backfills missing models, and tracks leading SQLite steps', () => {
  const tmpAppDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ctx-adv-'));
  try {
    const sumDb = new DatabaseSync(path.join(tmpAppDir, 'conversation_summaries.db'));
    sumDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        last_modified_time TEXT,
        parent_conversation_id TEXT,
        workspace_uris TEXT,
        step_count INTEGER,
        status TEXT
      );
    `);
    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('conv-active', 'Active Chat', '2026-12-01 10:00:00.1234567+00:00', '', '[]', 10, 'CASCADE_RUN_STATUS_IDLE');
    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('conv-old-wal', 'Old Chat Touched WAL', '2026-11-14 04:55:05.3680404+00:00', '', '[]', 20, 'CASCADE_RUN_STATUS_IDLE');
    sumDb.close();

    // 1. Create transcript without model field for conv-active + SQLite with model and a newer step
    const activeTrDir = path.join(tmpAppDir, 'brain', 'conv-active', '.system_generated', 'logs');
    fs.mkdirSync(activeTrDir, { recursive: true });
    const activeTrPath = path.join(activeTrDir, 'transcript.jsonl');
    fs.writeFileSync(
      activeTrPath,
      JSON.stringify({
        step_index: 5,
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 500,
        created_at: '2026-12-01T10:00:00Z',
      }) + '\n',
      'utf-8'
    );
    const trTime = new Date('2026-12-01T10:00:00Z');
    fs.utimesSync(activeTrPath, trTime, trTime);

    fs.mkdirSync(path.join(tmpAppDir, 'conversations'), { recursive: true });
    const activeDbPath = path.join(tmpAppDir, 'conversations', 'conv-active.db');
    const activeDb = new DatabaseSync(activeDbPath);
    activeDb.exec(`
      CREATE TABLE gen_metadata (data BLOB);
      CREATE TABLE steps (idx INTEGER, metadata BLOB);
    `);
    const genEntry = Buffer.concat([
      encodeVarintField(3, 1026),
      encodeLengthDelimited(21, Buffer.from('Claude Opus 4.6 (Thinking)')),
    ]);
    activeDb.prepare('INSERT INTO gen_metadata VALUES (?)').run(encodeLengthDelimited(1, genEntry));
    const step5 = Buffer.concat([
      encodeLengthDelimited(1, encodeVarintField(1, 1796119200)),
      encodeLengthDelimited(9, Buffer.concat([
        encodeVarintField(1, 1026),
        encodeVarintField(2, 1000),
        encodeVarintField(3, 500),
        encodeVarintField(5, 9000),
      ])),
    ]);
    activeDb.prepare('INSERT INTO steps VALUES (?, ?)').run(5, step5);
    activeDb.close();
    fs.utimesSync(activeDbPath, trTime, trTime);

    // 2. Old conversation whose .db-wal was touched recently (must NOT hijack auto-selection)
    const oldDbPath = path.join(tmpAppDir, 'conversations', 'conv-old-wal.db');
    const oldDb = new DatabaseSync(oldDbPath);
    oldDb.exec('CREATE TABLE gen_metadata (data BLOB); CREATE TABLE steps (idx INTEGER, metadata BLOB);');
    oldDb.close();
    const oldTime = new Date('2026-11-14T04:55:05Z');
    fs.utimesSync(oldDbPath, oldTime, oldTime);
    fs.writeFileSync(`${oldDbPath}-wal`, 'touched-wal');

    // 3. Orphan DB not in conversation_summaries.db with newer mtime (must NOT hijack auto-selection)
    const orphanDbPath = path.join(tmpAppDir, 'conversations', 'conv-orphan.db');
    const orphanDb = new DatabaseSync(orphanDbPath);
    orphanDb.exec('CREATE TABLE gen_metadata (data BLOB); CREATE TABLE steps (idx INTEGER, metadata BLOB);');
    orphanDb.close();

    const reader = new ContextUsageReader(tmpAppDir);

    // Auto-select picks conv-active and backfills Claude model (200K limit) from SQLite
    const autoCtx = reader.getContext();
    assert.equal(autoCtx.conversationId, 'conv-active');
    assert.equal(autoCtx.modelFamily, 'Claude Opus 4.6');
    assert.equal(autoCtx.limitTokens, 200000);
    assert.equal(autoCtx.usedTokens, 10500);

    // fallbackModel does NOT override real historical model
    const withFallback = reader.getContext({
      conversationId: 'conv-active',
      fallbackModel: 'gemini-4-neon-high',
    });
    assert.equal(withFallback.modelFamily, 'Claude Opus 4.6');
    assert.equal(withFallback.limitTokens, 200000);

    // fallbackModel DOES apply to 'new' conversation
    const newWithFallback = reader.getContext({
      conversationId: 'new',
      fallbackModel: 'Claude Opus 4.6',
    });
    assert.equal(newWithFallback.modelFamily, 'Claude Opus 4.6');
    assert.equal(newWithFallback.limitTokens, 200000);
    assert.equal(newWithFallback.usedTokens, 0);

    // Simulate SQLite advancing to step 6 ahead of transcript.jsonl
    const activeDbUpdate = new DatabaseSync(activeDbPath);
    const step6 = Buffer.concat([
      encodeLengthDelimited(1, encodeVarintField(1, 1796119260)),
      encodeLengthDelimited(9, Buffer.concat([
        encodeVarintField(1, 1026),
        encodeVarintField(2, 2000),
        encodeVarintField(3, 800),
        encodeVarintField(5, 11000),
      ])),
    ]);
    activeDbUpdate.prepare('INSERT INTO steps VALUES (?, ?)').run(6, step6);
    activeDbUpdate.close();
    const newerTime = new Date('2026-12-01T10:05:00Z');
    fs.utimesSync(activeDbPath, newerTime, newerTime);

    const updatedCtx = reader.getContext({ conversationId: 'conv-active' });
    assert.equal(updatedCtx.stepIndex, 6);
    assert.equal(updatedCtx.usedTokens, 13800);
    assert.equal(updatedCtx.source, 'sqlite');
    assert.equal(updatedCtx.modelFamily, 'Claude Opus 4.6');

    // listRecentConversations excludes orphan and orders conv-active before conv-old-wal
    const listed = reader.listRecentConversations({ limit: 10 });
    assert.deepEqual(listed.conversations.map((c) => c.conversationId), ['conv-active', 'conv-old-wal']);
  } finally {
    fs.rmSync(tmpAppDir, { recursive: true, force: true });
  }
});
