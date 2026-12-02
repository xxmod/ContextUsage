import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createContextUsageServer } from '../sidecars/context_usage/src/server.js';

function createFixtureDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ctx-server-'));
  const appDataDir = path.join(root, 'app');
  const dataDir = path.join(root, 'data');
  const trDir = path.join(appDataDir, 'brain', 'conv-1', '.system_generated', 'logs');
  fs.mkdirSync(trDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    path.join(trDir, 'transcript.jsonl'),
    JSON.stringify({
      step_index: 1,
      model: 'claude-opus-4-6',
      input_tokens: 15000,
      cache_read_tokens: 25000,
      output_tokens: 2000,
      created_at: '2026-11-28T12:00:00Z',
    }) + '\n',
    'utf-8'
  );
  return { root, appDataDir, dataDir };
}

test('HTTP/SSE server serves context, limits, preview, client script, and dual ports', async () => {
  const { root, appDataDir, dataDir } = createFixtureDirs();
  const srv = createContextUsageServer({
    appDataDir,
    dataDir,
    token: 'test-secret-token',
    port: 0,
    dataPort: 0,
    sseIntervalMs: 300,
  });

  try {
    const { host, port, dataPort } = await srv.start();
    assert.ok(port > 0);
    assert.ok(dataPort > 0);

    const base = `http://${host}:${port}`;
    const dataBase = `http://${host}:${dataPort}`;

    // Health
    const healthRes = await fetch(`${dataBase}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.port, port);

    // Ensure server_info.json does not contain token
    const infoRaw = fs.readFileSync(path.join(dataDir, 'server_info.json'), 'utf-8');
    assert.equal(infoRaw.includes('test-secret-token'), false);

    // Context
    const ctxRes = await fetch(`${dataBase}/api/context`);
    assert.equal(ctxRes.status, 200);
    const ctx = await ctxRes.json();
    assert.equal(ctx.conversationId, 'conv-1');
    assert.equal(ctx.usedTokens, 42000);
    assert.equal(ctx.limitTokens, 200000);

    // Client JS & Preview & Panel
    const [jsRes, prevRes, panelRes] = await Promise.all([
      fetch(`${dataBase}/client/composer-ring.js`),
      fetch(`${base}/preview`),
      fetch(`${base}/?token=test-secret-token`),
    ]);
    assert.equal(jsRes.status, 200);
    assert.match(await jsRes.text(), /AgyContextUsageRing/);
    assert.equal(prevRes.status, 200);
    assert.match(await prevRes.text(), /composer-ring\.js/);
    assert.equal(panelRes.status, 200);
    assert.match(await panelRes.text(), /test-secret-token/);

    // Limits auth check
    const unauthPost = await fetch(`${base}/api/limits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overrides: { 'Claude Opus 4.6': 500000 } }),
    });
    assert.equal(unauthPost.status, 401);

    const authPost = await fetch(`${base}/api/limits`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': 'test-secret-token',
      },
      body: JSON.stringify({ overrides: { 'Claude Opus 4.6': 500000 } }),
    });
    assert.equal(authPost.status, 200);
    const updatedCtx = await (await fetch(`${dataBase}/api/context`)).json();
    assert.equal(updatedCtx.limitTokens, 500000);

    // SSE first frame
    const abort = new AbortController();
    const sseRes = await fetch(`${dataBase}/api/events`, { signal: abort.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (!buf.includes('event: context')) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
    }
    abort.abort();
    assert.match(buf, /event: context/);
    assert.match(buf, /"usedTokens":42000/);

    // fallbackModel on new conversation + /api/debug
    const newCtxRes = await fetch(`${dataBase}/api/context?conversationId=new&fallbackModel=${encodeURIComponent('Claude Opus 4.6')}`);
    assert.equal(newCtxRes.status, 200);
    const newCtx = await newCtxRes.json();
    assert.equal(newCtx.modelFamily, 'Claude Opus 4.6');
    assert.equal(newCtx.limitTokens, 500000);

    const debugRes = await fetch(`${dataBase}/api/debug`);
    assert.equal(debugRes.status, 200);
    const debugJson = await debugRes.json();
    assert.equal(debugJson.ok, true);
    assert.ok(Array.isArray(debugJson.topConversations));
    assert.equal(JSON.stringify(debugJson).includes('test-secret-token'), false);
  } finally {
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
