import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContextUsageReader, getDefaultAppDataDir } from './reader.js';
import {
  buildLimitsCatalog,
  loadCustomLimits,
  saveCustomLimits,
} from './models.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SIDECAR_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(SIDECAR_DIR, '..', '..');
const PANEL_HTML_PATH = path.join(SIDECAR_DIR, 'public', 'panel.html');
const PREVIEW_HTML_PATH = path.join(SIDECAR_DIR, 'public', 'preview.html');
const COMPOSER_RING_JS_PATH = path.join(REPO_ROOT, 'client', 'composer-ring.js');

export const DEFAULT_DATA_PORT = 47321;

function resolveDataDir(overrideDir) {
  if (overrideDir) return overrideDir;
  const envDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim();
  if (envDir) return envDir;
  return path.join(
    getDefaultAppDataDir(),
    'sidecar_data',
    'agy-context-usage',
    'context_usage',
    'data'
  );
}

function parsePortValue(val) {
  if (Number.isInteger(val) && val >= 0) return val;
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    return parseInt(val.trim(), 10);
  }
  return null;
}

function resolvePrimaryPort(overridePort) {
  const direct = parsePortValue(overridePort);
  if (direct !== null) return direct;

  const envSidecarPort = parsePortValue(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT);
  if (envSidecarPort !== null) return envSidecarPort;

  const portArgIdx = process.argv.indexOf('--port');
  if (portArgIdx !== -1) {
    const cliPort = parsePortValue(process.argv[portArgIdx + 1]);
    if (cliPort !== null) return cliPort;
  }

  const envPort = parsePortValue(process.env.PORT);
  if (envPort !== null) return envPort;

  return DEFAULT_DATA_PORT;
}

function resolveDataPort(overrideDataPort) {
  if (overrideDataPort === null) return null;
  const direct = parsePortValue(overrideDataPort);
  if (direct !== null) return direct;

  const envDataPort = parsePortValue(process.env.CONTEXT_USAGE_DATA_PORT);
  if (envDataPort !== null) return envDataPort;

  return DEFAULT_DATA_PORT;
}

function resolveSidecarToken(overrideToken) {
  if (overrideToken !== undefined) return overrideToken || '';
  return (
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim() ||
    process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN?.trim() ||
    process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN?.trim() ||
    ''
  );
}

function readJsonBody(req, maxBytes = 128 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Payload Too Large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function buildFallbackPreloadJs() {
  return `(() => {
  const params = new URLSearchParams(window.location.search);
  const queryToken = params.get("token") || "";
  window.addEventListener("message", (event) => {
    if (event.data?.type === "theme-change" && event.data.payload?.cssVariables) {
      for (const [key, value] of Object.entries(event.data.payload.cssVariables)) {
        document.documentElement.style.setProperty(key, value);
      }
    }
  });
  window.sidecar = window.sidecar || {};
  if (typeof window.sidecar.fetch !== "function") {
    window.sidecar.fetch = (url, options) => {
      const opts = Object.assign({}, options || {});
      const headers = new Headers(opts.headers || {});
      if (!headers.has("Content-Type") && opts.body !== undefined) {
        headers.set("Content-Type", "application/json");
      }
      if (queryToken && !headers.has("X-Sidecar-Token")) {
        headers.set("X-Sidecar-Token", queryToken);
      }
      opts.headers = headers;
      return fetch(url, opts);
    };
  }
})();\n`;
}

function loadOfficialPreloadJs(appDataDir) {
  const sdkPreloadPath = path.join(appDataDir, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js');
  try {
    if (fs.existsSync(sdkPreloadPath)) {
      const content = fs.readFileSync(sdkPreloadPath, 'utf-8');
      if (content) return content;
    }
  } catch (err) {
    console.warn(`[server] Could not read official preload.js, using fallback: ${err.message}`);
  }
  return null;
}

function injectQueryParamsIntoHtml(html, token, conversationId) {
  if (!token && !conversationId) return html;
  const parts = [];
  if (token) parts.push(`token=${encodeURIComponent(token)}`);
  if (conversationId) parts.push(`conversationId=${encodeURIComponent(conversationId)}`);
  const qs = parts.join('&');
  return html.replace(/\b(href|src)=(["'])(\/[^"'\s>]*)\2/g, (full, attr, quote, urlPath) => {
    if (urlPath.startsWith('//')) return full;
    const hashIdx = urlPath.indexOf('#');
    const basePart = hashIdx === -1 ? urlPath : urlPath.slice(0, hashIdx);
    const hashPart = hashIdx === -1 ? '' : urlPath.slice(hashIdx);
    const sep = basePart.includes('?') ? '&' : '?';
    return `${attr}=${quote}${basePart}${sep}${qs}${hashPart}${quote}`;
  });
}

/**
 * Create and configure the dual-port Context Usage Sidecar & HTTP/SSE data server.
 * @param {{
 *   appDataDir?: string,
 *   dataDir?: string,
 *   token?: string,
 *   host?: string,
 *   port?: number,
 *   dataPort?: number | null,
 *   sseIntervalMs?: number,
 * }} [options]
 */
export function createContextUsageServer(options = {}) {
  const appDataDir = options.appDataDir || getDefaultAppDataDir();
  const dataDir = resolveDataDir(options.dataDir);
  const expectedToken = resolveSidecarToken(options.token);
  const host = options.host || '127.0.0.1';
  const primaryPort = resolvePrimaryPort(options.port);
  const requestedDataPort = resolveDataPort(options.dataPort);
  const sseIntervalMs = Math.max(250, Number(options.sseIntervalMs) || 1000);

  fs.mkdirSync(dataDir, { recursive: true });
  const reader = new ContextUsageReader(appDataDir);
  let cachedPreloadJs = null;

  let boundPrimaryPort = primaryPort;
  let boundDataPort = null;

  /** @type {Set<{ res: http.ServerResponse, conversationId: string, model: string, lastSig: string, pollTimer: NodeJS.Timeout, heartbeatTimer: NodeJS.Timeout }>} */
  const sseClients = new Set();

  function getPreloadJs() {
    if (cachedPreloadJs !== null) return cachedPreloadJs;
    cachedPreloadJs = loadOfficialPreloadJs(appDataDir) ?? buildFallbackPreloadJs();
    return cachedPreloadJs;
  }

  function validateAuth(req, urlObj) {
    if (!expectedToken) return true;
    const headerToken =
      typeof req.headers['x-sidecar-token'] === 'string'
        ? req.headers['x-sidecar-token'].trim()
        : '';
    const queryToken = urlObj.searchParams.get('token')?.trim() || '';
    return headerToken === expectedToken || queryToken === expectedToken;
  }

  function getContextPayload(conversationId, model, fallbackModel) {
    const limits = loadCustomLimits(dataDir);
    return reader.getContext({
      conversationId,
      model,
      fallbackModel,
      customLimits: limits.overrides,
    });
  }

  function makeContextSignature(payload) {
    return JSON.stringify([
      payload.conversationId,
      payload.title,
      payload.model,
      payload.modelFamily,
      payload.usedTokens,
      payload.limitTokens,
      payload.limitSource,
      payload.status,
      payload.inputTokens,
      payload.cacheReadTokens,
      payload.outputTokens,
      payload.stepIndex,
      payload.source,
    ]);
  }

  function pushSseUpdate(client, force = false) {
    if (client.res.writableEnded) return;
    try {
      const payload = getContextPayload(client.conversationId, client.model, client.fallbackModel);
      const sig = makeContextSignature(payload);
      if (!force && sig === client.lastSig) return;
      client.lastSig = sig;
      client.res.write(`event: context\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      // Ignore closed stream race
    }
  }

  function broadcastSseRefresh() {
    for (const client of sseClients) {
      pushSseUpdate(client, true);
    }
  }

  async function requestHandler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sidecar-Token');

    const method = (req.method || 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let urlObj;
    try {
      urlObj = new URL(req.url || '/', `http://${host}:${boundPrimaryPort || 80}`);
    } catch {
      sendJson(res, 400, { error: 'Invalid URL' });
      return;
    }

    const pathname = urlObj.pathname;

    try {
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html' || pathname === '/panel.html')) {
        let html = fs.readFileSync(PANEL_HTML_PATH, 'utf-8');
        const headerToken =
          typeof req.headers['x-sidecar-token'] === 'string'
            ? req.headers['x-sidecar-token'].trim()
            : '';
        const reqToken = urlObj.searchParams.get('token')?.trim() || headerToken;
        const reqConvId = urlObj.searchParams.get('conversationId')?.trim() || '';
        html = injectQueryParamsIntoHtml(html, reqToken, reqConvId);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && (pathname === '/preview' || pathname === '/preview.html')) {
        const html = fs.readFileSync(PREVIEW_HTML_PATH, 'utf-8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && pathname === '/preload.js') {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(getPreloadJs());
        return;
      }

      if (method === 'GET' && pathname === '/client/composer-ring.js') {
        const js = fs.readFileSync(COMPOSER_RING_JS_PATH, 'utf-8');
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(js);
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          pid: process.pid,
          port: boundPrimaryPort,
          dataPort: boundDataPort ?? boundPrimaryPort,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/context') {
        const conversationId = urlObj.searchParams.get('conversationId')?.trim() || undefined;
        const model = urlObj.searchParams.get('model')?.trim() || undefined;
        const fallbackModel = urlObj.searchParams.get('fallbackModel')?.trim() || undefined;
        const payload = getContextPayload(conversationId, model, fallbackModel);
        sendJson(res, 200, payload);
        return;
      }

      if (method === 'GET' && pathname === '/api/conversations') {
        const limitRaw = parseInt(urlObj.searchParams.get('limit') || '20', 10);
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, limitRaw) : 20;
        const limits = loadCustomLimits(dataDir);
        const result = reader.listRecentConversations({
          limit,
          customLimits: limits.overrides,
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/debug') {
        const limits = loadCustomLimits(dataDir);
        const { conversations } = reader.listRecentConversations({
          limit: 5,
          customLimits: limits.overrides,
        });
        sendJson(res, 200, {
          ok: true,
          pid: process.pid,
          port: boundPrimaryPort,
          dataPort: boundDataPort ?? boundPrimaryPort,
          sseClients: sseClients.size,
          topConversations: conversations.map((c) => ({
            conversationId: c.conversationId,
            title: c.title,
            modelFamily: c.modelFamily,
            usedTokens: c.usedTokens,
            limitTokens: c.limitTokens,
            percent: c.percent,
            source: c.source,
            lastModifiedAt: c.lastModifiedAt,
          })),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/events') {
        const conversationId = urlObj.searchParams.get('conversationId')?.trim() || '';
        const model = urlObj.searchParams.get('model')?.trim() || '';
        const fallbackModel = urlObj.searchParams.get('fallbackModel')?.trim() || '';

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(': connected\n\n');

        const client = {
          res,
          conversationId,
          model,
          fallbackModel,
          lastSig: '',
          pollTimer: null,
          heartbeatTimer: null,
        };
        sseClients.add(client);
        pushSseUpdate(client, true);

        client.pollTimer = setInterval(() => {
          pushSseUpdate(client, false);
        }, sseIntervalMs);

        client.heartbeatTimer = setInterval(() => {
          if (!res.writableEnded) {
            res.write(': ping\n\n');
          }
        }, 15000);

        const cleanup = () => {
          clearInterval(client.pollTimer);
          clearInterval(client.heartbeatTimer);
          sseClients.delete(client);
        };
        req.on('close', cleanup);
        res.on('close', cleanup);
        return;
      }

      if (method === 'GET' && pathname === '/api/limits') {
        const limits = loadCustomLimits(dataDir);
        const { discoveredModels } = reader.listRecentConversations({
          limit: 30,
          customLimits: limits.overrides,
        });
        const items = buildLimitsCatalog(discoveredModels, limits.overrides);
        sendJson(res, 200, {
          items,
          overrides: limits.overrides,
          updatedAt: limits.updatedAt,
          hasCustomOverrides: Object.keys(limits.overrides).length > 0,
        });
        return;
      }

      if (pathname === '/api/limits' && (method === 'POST' || method === 'DELETE')) {
        if (!validateAuth(req, urlObj)) {
          sendJson(res, 401, { error: 'Unauthorized' });
          return;
        }

        const current = loadCustomLimits(dataDir);
        let nextOverrides = { ...current.overrides };

        if (method === 'POST') {
          const body = await readJsonBody(req);
          const incoming = body?.overrides;
          if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
            sendJson(res, 400, { error: 'Missing overrides object' });
            return;
          }

          for (const [family, limitVal] of Object.entries(incoming)) {
            if (!family) continue;
            if (limitVal === null) {
              delete nextOverrides[family];
              continue;
            }
            const num = Number(limitVal);
            if (!Number.isFinite(num) || num <= 0) {
              sendJson(res, 400, { error: `Limit must be a positive finite number for ${family}` });
              return;
            }
            nextOverrides[family] = Math.round(num);
          }
        } else {
          const model = urlObj.searchParams.get('model')?.trim();
          if (model) {
            delete nextOverrides[model];
          } else {
            nextOverrides = {};
          }
        }

        const saved = saveCustomLimits(dataDir, nextOverrides);
        const { discoveredModels } = reader.listRecentConversations({
          limit: 30,
          customLimits: saved.overrides,
        });
        broadcastSseRefresh();
        sendJson(res, 200, {
          ok: true,
          updatedAt: saved.updatedAt,
          overrides: saved.overrides,
          items: buildLimitsCatalog(discoveredModels, saved.overrides),
          hasCustomOverrides: Object.keys(saved.overrides).length > 0,
        });
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const status = err?.statusCode || 500;
      console.error(`[server] ${method} ${pathname} error:`, err?.message || err);
      if (!res.headersSent) {
        sendJson(res, status, { error: err?.message || 'Internal Server Error' });
      }
    }
  }

  const primaryServer = http.createServer(requestHandler);
  let dataServer = null;
  const serverInfoPath = path.join(dataDir, 'server_info.json');

  async function listenServer(srv, portToBind) {
    await new Promise((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(portToBind, host, () => {
        srv.removeListener('error', reject);
        resolve();
      });
    });
    const addr = srv.address();
    return typeof addr === 'object' && addr ? addr.port : portToBind;
  }

  async function start() {
    boundPrimaryPort = await listenServer(primaryServer, primaryPort);

    const shouldStartSeparateDataServer =
      requestedDataPort !== null &&
      !(requestedDataPort !== 0 && requestedDataPort === boundPrimaryPort) &&
      !(options.dataPort === 0 && primaryPort === 0);

    if (shouldStartSeparateDataServer) {
      const candidate = http.createServer(requestHandler);
      try {
        boundDataPort = await listenServer(candidate, requestedDataPort);
        dataServer = candidate;
      } catch (err) {
        console.warn(
          `[server] Could not bind fixed data port ${host}:${requestedDataPort} (${err.message}); falling back to primary port ${boundPrimaryPort}.`
        );
        boundDataPort = boundPrimaryPort;
      }
    } else {
      boundDataPort = boundPrimaryPort;
    }

    // Persist host/port/dataPort/pid only; never persist auth tokens.
    try {
      fs.writeFileSync(
        serverInfoPath,
        JSON.stringify(
          { host, port: boundPrimaryPort, dataPort: boundDataPort, pid: process.pid },
          null,
          2
        ),
        'utf-8'
      );
    } catch (err) {
      console.warn(`[server] Could not write server_info.json: ${err.message}`);
    }

    return { host, port: boundPrimaryPort, dataPort: boundDataPort };
  }

  async function closeServer(srv) {
    if (!srv || !srv.listening) return;
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(() => resolve()));
  }

  async function close() {
    for (const client of [...sseClients]) {
      clearInterval(client.pollTimer);
      clearInterval(client.heartbeatTimer);
      try {
        client.res.end();
      } catch {}
    }
    sseClients.clear();

    try {
      fs.rmSync(serverInfoPath, { force: true });
    } catch {}

    await Promise.all([closeServer(dataServer), closeServer(primaryServer)]);
  }

  return {
    primaryServer,
    get dataServer() {
      return dataServer;
    },
    start,
    close,
    dataDir,
    reader,
  };
}
