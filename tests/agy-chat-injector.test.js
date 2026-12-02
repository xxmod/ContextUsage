import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  MAIN_PATCH_START,
  MAIN_PATCH_END,
  PRELOAD_PATCH_START,
  PRELOAD_PATCH_END,
  buildMainPatch,
  buildPreloadPatch,
  parseAsarBuffer,
  patchAsarBuffer,
  patchMainSource,
  patchPreloadSource,
} from '../scripts/agy-chat-injector.mjs';

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function createFixtureAsar() {
  const files = {
    'dist/main.js': Buffer.from('/* existing effort-slider loader */\nstartup();\n'),
    'dist/preload.js': Buffer.from('preload();\n'),
    'dist/unchanged.js': Buffer.from('preserve me\n'),
  };
  const payloadParts = [];
  const tree = { files: {} };
  let offset = 0;

  for (const [filePath, bytes] of Object.entries(files)) {
    const parts = filePath.split('/');
    let node = tree;
    for (const part of parts.slice(0, -1)) {
      node.files[part] ??= { files: {} };
      node = node.files[part];
    }
    node.files[parts.at(-1)] = {
      size: bytes.length,
      offset: String(offset),
      integrity: {
        algorithm: 'SHA256',
        hash: hash(bytes),
        blockSize: 4 * 1024 * 1024,
        blocks: [hash(bytes)],
      },
    };
    payloadParts.push(bytes);
    offset += bytes.length;
  }

  const json = Buffer.from(JSON.stringify(tree), 'utf8');
  const alignedSize = Math.ceil(json.length / 4) * 4;
  const headerSize = alignedSize + 8;
  const header = Buffer.alloc(16 + alignedSize);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(headerSize, 4);
  header.writeUInt32LE(headerSize - 4, 8);
  header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  return Buffer.concat([header, ...payloadParts]);
}

function readMain(buffer) {
  const { root, payload } = parseAsarBuffer(buffer);
  const entry = root.files.dist.files['main.js'];
  return payload.subarray(Number(entry.offset), Number(entry.offset) + entry.size).toString('utf8');
}

function readPreload(buffer) {
  const { root, payload } = parseAsarBuffer(buffer);
  const entry = root.files.dist.files['preload.js'];
  return payload.subarray(Number(entry.offset), Number(entry.offset) + entry.size).toString('utf8');
}

test('patchMainSource preserves other plugins and is idempotent', () => {
  const original = '/* effort-slider loader */\nstart();\n';
  const once = patchMainSource(original);
  const twice = patchMainSource(once);

  assert.equal(twice, once);
  assert.match(once, /effort-slider loader/);
  assert.equal(once.split(MAIN_PATCH_START).length - 1, 1);
  assert.equal(once.split(MAIN_PATCH_END).length - 1, 1);
  assert.match(once, /browser-window-created/);
  assert.match(once, /composer-ring\.js/);
  assert.doesNotThrow(() => new Function(buildMainPatch()));
});

test('preload patch injects the ring client into the renderer main world', () => {
  const original = '/* existing preload */\npreload();\n';
  const once = patchPreloadSource(original);
  const twice = patchPreloadSource(once);

  assert.equal(twice, once);
  assert.match(once, /existing preload/);
  assert.match(once, /webFrame\.executeJavaScript/);
  assert.match(once, /agy-context-usage:load-client/);
  assert.equal(once.split(PRELOAD_PATCH_START).length - 1, 1);
  assert.equal(once.split(PRELOAD_PATCH_END).length - 1, 1);
  assert.doesNotThrow(() => new Function(buildPreloadPatch()));
});

test('ASAR patch adds one verified loader without changing unrelated entries', () => {
  const original = createFixtureAsar();
  const patched = patchAsarBuffer(original);
  assert.equal(patched.changed, true);

  const firstMain = readMain(patched.buffer);
  assert.match(firstMain, /existing effort-slider loader/);
  assert.equal(firstMain.split(MAIN_PATCH_START).length - 1, 1);
  const firstPreload = readPreload(patched.buffer);
  assert.match(firstPreload, /preload\(\)/);
  assert.equal(firstPreload.split(PRELOAD_PATCH_START).length - 1, 1);
  assert.equal(firstPreload.split(PRELOAD_PATCH_END).length - 1, 1);

  const second = patchAsarBuffer(patched.buffer);
  assert.equal(second.changed, false);
  assert.equal(second.buffer, patched.buffer);

  const parsed = parseAsarBuffer(second.buffer);
  const unchangedEntry = parsed.root.files.dist.files['unchanged.js'];
  const unchanged = parsed.payload.subarray(
    Number(unchangedEntry.offset),
    Number(unchangedEntry.offset) + unchangedEntry.size
  );
  assert.equal(unchanged.toString('utf8'), 'preserve me\n');
  assert.equal(unchangedEntry.integrity.hash, hash(unchanged));
});
