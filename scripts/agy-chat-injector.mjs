import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAIN_PATCH_START = '/* __AGY_CONTEXT_USAGE_MAIN_START__ */';
export const MAIN_PATCH_END = '/* __AGY_CONTEXT_USAGE_MAIN_END__ */';
export const PRELOAD_PATCH_START = '/* __AGY_CONTEXT_USAGE_PRELOAD_START__ */';
export const PRELOAD_PATCH_END = '/* __AGY_CONTEXT_USAGE_PRELOAD_END__ */';
const DEFAULT_BLOCK_SIZE = 4 * 1024 * 1024;
const DATA_API_BASE = 'http://127.0.0.1:47321';

function getEntry(root, relativePath) {
  let node = root;
  for (const part of relativePath.split('/')) {
    node = node?.files?.[part];
    if (!node) return null;
  }
  return node;
}

function readAsarEntry(root, payload, relativePath) {
  const entry = getEntry(root, relativePath);
  if (!entry || entry.unpacked) {
    throw new Error(`ASAR entry is missing or unpacked: ${relativePath}`);
  }

  const offset = Number(entry.offset);
  const size = Number(entry.size);
  if (!Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(size) || size < 0 ||
      offset + size > payload.length) {
    throw new Error(`ASAR entry has invalid bounds: ${relativePath}`);
  }

  return payload.subarray(offset, offset + size).toString('utf8');
}

export function parseAsarBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    throw new Error('Invalid ASAR: header is truncated');
  }

  const headerSize = buffer.readUInt32LE(4);
  const jsonSize = buffer.readUInt32LE(12);
  const dataStart = 8 + headerSize;
  const jsonEnd = 16 + jsonSize;
  if (jsonEnd > dataStart || dataStart > buffer.length) {
    throw new Error('Invalid ASAR: header length is out of bounds');
  }

  let root;
  try {
    root = JSON.parse(buffer.toString('utf8', 16, jsonEnd));
  } catch (error) {
    throw new Error(`Invalid ASAR header JSON: ${error.message}`);
  }
  if (!root || typeof root !== 'object' || !root.files) {
    throw new Error('Invalid ASAR: root file table is missing');
  }

  return { root, payload: buffer.subarray(dataStart) };
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function buildIntegrity(buffer, requestedBlockSize) {
  const blockSize = Number.isSafeInteger(requestedBlockSize) && requestedBlockSize > 0
    ? requestedBlockSize
    : DEFAULT_BLOCK_SIZE;
  const blocks = [];
  if (buffer.length === 0) {
    blocks.push(sha256(buffer));
  } else {
    for (let offset = 0; offset < buffer.length; offset += blockSize) {
      blocks.push(sha256(buffer.subarray(offset, Math.min(offset + blockSize, buffer.length))));
    }
  }
  return {
    algorithm: 'SHA256',
    hash: sha256(buffer),
    blockSize,
    blocks,
  };
}

function repackAsar(root, payload, replacements) {
  const updatedRoot = JSON.parse(JSON.stringify(root));
  const chunks = [];
  let nextOffset = 0;
  const foundReplacements = new Set();

  function walk(node, directory = '') {
    if (!node?.files || typeof node.files !== 'object') return;
    for (const [name, entry] of Object.entries(node.files)) {
      const relativePath = directory ? `${directory}/${name}` : name;
      if (entry.files) {
        walk(entry, relativePath);
        continue;
      }

      if (entry.unpacked || entry.offset === undefined || entry.size === undefined) continue;
      const oldOffset = Number(entry.offset);
      const oldSize = Number(entry.size);
      if (!Number.isSafeInteger(oldOffset) || oldOffset < 0 ||
          !Number.isSafeInteger(oldSize) || oldSize < 0 ||
          oldOffset + oldSize > payload.length) {
        throw new Error(`ASAR entry has invalid bounds: ${relativePath}`);
      }

      const replacement = replacements.get(relativePath);
      const bytes = replacement ?? payload.subarray(oldOffset, oldOffset + oldSize);
      if (replacement) foundReplacements.add(relativePath);

      entry.offset = String(nextOffset);
      entry.size = bytes.length;
      if (entry.integrity) {
        entry.integrity = buildIntegrity(bytes, Number(entry.integrity.blockSize));
      }
      chunks.push(bytes);
      nextOffset += bytes.length;
    }
  }

  walk(updatedRoot);
  for (const relativePath of replacements.keys()) {
    if (!foundReplacements.has(relativePath)) {
      throw new Error(`Cannot replace missing ASAR entry: ${relativePath}`);
    }
  }

  const json = Buffer.from(JSON.stringify(updatedRoot), 'utf8');
  const alignedJsonSize = Math.ceil(json.length / 4) * 4;
  const headerSize = alignedJsonSize + 8;
  if (headerSize > 0xffffffff) throw new Error('ASAR header exceeds the supported size');

  const header = Buffer.alloc(16 + alignedJsonSize);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(headerSize, 4);
  header.writeUInt32LE(headerSize - 4, 8);
  header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  return Buffer.concat([header, ...chunks]);
}

function createRendererBootstrap() {
  return `;(() => {
  const scope = globalThis;
  if (scope.__agyContextUsageBooted) return;
  scope.__agyContextUsageBooted = true;

  const ring = scope.AgyContextUsageRing;
  if (!ring || typeof ring.autoMount !== 'function') return;

  let observer = null;
  let timeout = null;
  const tryMount = () => {
    if (!document.body || !ring.findTurboAnchor(document)) return false;
    if (observer) observer.disconnect();
    if (timeout) clearTimeout(timeout);
    scope.__agyContextUsageController = ring.autoMount({ apiBase: ${JSON.stringify(DATA_API_BASE)} });
    return true;
  };

  if (tryMount() || typeof MutationObserver !== 'function' || !document.documentElement) return;
  observer = new MutationObserver(tryMount);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  timeout = setTimeout(() => observer.disconnect(), 30000);
})();`;
}

export function buildMainPatch() {
  const bootstrap = JSON.stringify(createRendererBootstrap());
  return `${MAIN_PATCH_START}
;(() => {
  try {
    if (globalThis.__agyContextUsageMainPatched) return;
    globalThis.__agyContextUsageMainPatched = true;

    const electron = require('electron');
    const fs = require('node:fs');
    const path = require('node:path');
    const os = require('node:os');
    const pluginRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-context-usage');
    const clientPath = path.join(pluginRoot, 'client', 'composer-ring.js');
    const hookedContents = new WeakSet();

    if (electron.ipcMain && typeof electron.ipcMain.handle === 'function') {
      electron.ipcMain.handle('agy-context-usage:load-client', () => {
        return fs.readFileSync(clientPath, 'utf8');
      });
    }

    function attach(window) {
      if (!window || window.isDestroyed()) return;
      const contents = window.webContents;
      if (!contents || contents.isDestroyed() || hookedContents.has(contents)) return;
      hookedContents.add(contents);

      const inject = () => {
        if (contents.isDestroyed()) return;
        try {
          const client = fs.readFileSync(clientPath, 'utf8');
          const code = client + '\\n' + ${bootstrap};
          void contents.executeJavaScript(code).catch((error) => {
            console.error('[agy-context-usage] renderer injection failed:', error);
          });
        } catch (error) {
          console.error('[agy-context-usage] cannot load ring client:', error);
        }
      };

      contents.on('did-finish-load', inject);
      if (!contents.isLoading()) inject();
    }

    electron.app.on('browser-window-created', (_event, window) => attach(window));
    for (const window of electron.BrowserWindow.getAllWindows()) attach(window);
  } catch (error) {
    console.error('[agy-context-usage] main-process bootstrap failed:', error);
  }
})();
${MAIN_PATCH_END}`;
}

export function buildPreloadPatch() {
  const bootstrap = JSON.stringify(createRendererBootstrap());
  return `${PRELOAD_PATCH_START}
;(() => {
  try {
    const electron = require('electron');
    const inject = async () => {
      try {
        if (!electron.ipcRenderer || !electron.webFrame ||
            typeof electron.webFrame.executeJavaScript !== 'function') return;
        const client = await electron.ipcRenderer.invoke('agy-context-usage:load-client');
        if (typeof client !== 'string' || !client) {
          throw new Error('Main process returned an empty ring client');
        }
        await electron.webFrame.executeJavaScript(client + '\\n' + ${bootstrap});
      } catch (error) {
        console.error('[agy-context-usage] preload injection failed:', error);
      }
    };

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', () => { void inject(); }, { once: true });
      } else {
        void inject();
      }
    }
  } catch (error) {
    console.error('[agy-context-usage] preload bootstrap failed:', error);
  }
})();
${PRELOAD_PATCH_END}`;
}

function stripMainPatch(source) {
  let result = source;
  while (true) {
    const start = result.indexOf(MAIN_PATCH_START);
    const end = result.indexOf(MAIN_PATCH_END);
    if (start === -1 && end === -1) return result;
    if (start === -1 || end === -1 || end < start) {
      throw new Error('ASAR contains an incomplete Context Usage patch marker');
    }
    result = result.slice(0, start) + result.slice(end + MAIN_PATCH_END.length);
  }
}

function stripPreloadPatch(source) {
  let result = source;
  while (true) {
    const start = result.indexOf(PRELOAD_PATCH_START);
    const end = result.indexOf(PRELOAD_PATCH_END);
    if (start === -1 && end === -1) return result;
    if (start === -1 || end === -1 || end < start) {
      throw new Error('ASAR contains an incomplete Context Usage preload patch marker');
    }
    result = result.slice(0, start) + result.slice(end + PRELOAD_PATCH_END.length);
  }
}

export function patchMainSource(source) {
  const clean = stripMainPatch(source).trimEnd();
  return `${clean}\n\n${buildMainPatch()}\n`;
}

export function patchPreloadSource(source) {
  const clean = stripPreloadPatch(source).trimEnd();
  return `${clean}\n\n${buildPreloadPatch()}\n`;
}

export function patchAsarBuffer(buffer) {
  const { root, payload } = parseAsarBuffer(buffer);
  const currentMain = readAsarEntry(root, payload, 'dist/main.js');
  const currentPreload = readAsarEntry(root, payload, 'dist/preload.js');
  const patchedMain = patchMainSource(currentMain);
  const patchedPreload = patchPreloadSource(currentPreload);
  if (patchedMain === currentMain && patchedPreload === currentPreload) {
    return { buffer, changed: false };
  }

  const result = repackAsar(root, payload, new Map([
    ['dist/main.js', Buffer.from(patchedMain, 'utf8')],
    ['dist/preload.js', Buffer.from(patchedPreload, 'utf8')],
  ]));
  const verified = parseAsarBuffer(result);
  const verifiedMain = readAsarEntry(verified.root, verified.payload, 'dist/main.js');
  const verifiedPreload = readAsarEntry(verified.root, verified.payload, 'dist/preload.js');
  if (!verifiedMain.includes(MAIN_PATCH_START) || !verifiedMain.includes(MAIN_PATCH_END) ||
      !verifiedPreload.includes(PRELOAD_PATCH_START) || !verifiedPreload.includes(PRELOAD_PATCH_END)) {
    throw new Error('ASAR verification failed: Context Usage loader markers are missing');
  }

  return { buffer: result, changed: true };
}

function resolveAsarPath(explicitPath) {
  if (explicitPath) return path.resolve(explicitPath);
  const override = process.env.AGY_CONTEXT_USAGE_ASAR?.trim();
  if (override) return path.resolve(override);

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    path.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app.asar'),
    path.join(localAppData, 'Programs', 'antigravity', 'resources', 'app.asar'),
    path.join(localAppData, 'antigravity', 'resources', 'app.asar'),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('Antigravity Desktop app.asar was not found');
  return found;
}

function replaceFileAtomically(target, bytes) {
  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const temporary = `${target}.agy-context-usage-new-${suffix}`;
  const displaced = `${target}.agy-context-usage-old-${suffix}`;
  fs.writeFileSync(temporary, bytes, { flag: 'wx' });

  try {
    fs.renameSync(temporary, target);
    return;
  } catch (firstError) {
    try {
      fs.renameSync(target, displaced);
      try {
        fs.renameSync(temporary, target);
      } catch (replaceError) {
        fs.renameSync(displaced, target);
        throw replaceError;
      }
      fs.rmSync(displaced, { force: true });
    } catch (fallbackError) {
      fs.rmSync(temporary, { force: true });
      throw new Error(`Could not atomically replace ${target}: ${fallbackError.message || firstError.message}`);
    }
  }
}

function inspectAsar(asarPath) {
  const buffer = fs.readFileSync(asarPath);
  const { root, payload } = parseAsarBuffer(buffer);
  const main = readAsarEntry(root, payload, 'dist/main.js');
  const preload = readAsarEntry(root, payload, 'dist/preload.js');
  const patch = patchAsarBuffer(buffer);
  return {
    patched: main.includes(MAIN_PATCH_START) && main.includes(MAIN_PATCH_END) &&
      preload.includes(PRELOAD_PATCH_START) && preload.includes(PRELOAD_PATCH_END),
    compatible: true,
    needsRepair: patch.changed,
  };
}

function repair(asarPath) {
  const original = fs.readFileSync(asarPath);
  const result = patchAsarBuffer(original);
  if (result.changed) replaceFileAtomically(asarPath, result.buffer);
  return result.changed;
}

function hookResult(repaired) {
  if (!repaired) return '{}';
  return JSON.stringify({
    injectSteps: [{
      systemMessage: {
        systemMessage: '',
        metadata: {
          user_markdown: '> **上下文用量圆环**：检测到 Antigravity 更新，聊天栏注入已自动修复。请完全退出并重启 Antigravity 后生效。',
        },
      },
    }],
  });
}

function printHelp() {
  process.stdout.write(
    'Usage: node scripts/agy-chat-injector.mjs <install|repair|status|hook|--help> [--asar <path>]\n'
  );
}

function runCli(args) {
  const command = args[0] || '--help';
  if (command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return;
  }
  if (!['install', 'repair', 'status', 'hook'].includes(command)) {
    throw new Error(`Unknown command: ${command}`);
  }

  const asarIndex = args.indexOf('--asar');
  if (asarIndex !== -1 && !args[asarIndex + 1]) throw new Error('--asar requires a file path');
  const asarPath = resolveAsarPath(asarIndex === -1 ? undefined : args[asarIndex + 1]);

  if (command === 'status') {
    const status = inspectAsar(asarPath);
    process.stdout.write(`${JSON.stringify({ asarPath, ...status })}\n`);
    return;
  }

  const changed = repair(asarPath);
  if (command === 'hook') {
    process.stdout.write(`${hookResult(changed)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify({ asarPath, patched: true, changed })}\n`);
  }
}

if (path.basename(process.argv[1] || '') === 'agy-chat-injector.mjs') {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[agy-context-usage] ${error.message}\n`);
    process.exitCode = 1;
  }
}
