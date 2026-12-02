import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseStepMetadata, parseGenMetadata } from './proto.js';
import { resolveContextLimit } from './models.js';

export const BREAKDOWN_COLORS = Object.freeze({
  cacheRead: '#38bdf8',
  input: '#a78bfa',
  output: '#fbbf24',
});

export function getDefaultAppDataDir() {
  const envDir = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (envDir) return envDir;
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

function getFileStamp(filePath) {
  const st = fs.statSync(filePath);
  return `${st.mtimeMs}:${st.size}`;
}

function getDbStamp(dbPath) {
  const st = fs.statSync(dbPath);
  let walStamp = '0:0';
  const walPath = `${dbPath}-wal`;
  try {
    if (fs.existsSync(walPath)) {
      const wst = fs.statSync(walPath);
      walStamp = `${wst.mtimeMs}:${wst.size}`;
    }
  } catch {
    // Ignore WAL stat race
  }
  return `${st.mtimeMs}:${st.size}|${walStamp}`;
}

function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (!raw || typeof raw !== 'string') return 0;
  let normalized = raw.trim();
  // Normalize SQLite/RFC3339-like strings such as "2026-12-02 05:02:41.0646656+00:00"
  normalized = normalized.replace(
    /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})(?:\.(\d+))?(.*)$/,
    (_m, datePart, timePart, fracPart, tzPart) => {
      const ms = fracPart ? `.${fracPart.slice(0, 3).padEnd(3, '0')}` : '';
      return `${datePart}T${timePart}${ms}${tzPart || ''}`;
    }
  );
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Load conversation index from `conversation_summaries.db`, `conversations/*.db`, and `brain/*`.
 * Excludes subagent child conversations (`parent_conversation_id` non-empty).
 * @param {string} appDataDir
 */
export function loadConversationIndex(appDataDir) {
  const map = new Map();
  const dbPath = path.join(appDataDir, 'conversation_summaries.db');

  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1500 });
      const cols = new Set(
        db.prepare('PRAGMA table_info(conversation_summaries)').all().map((c) => c.name)
      );
      if (cols.has('conversation_id')) {
        const wanted = [
          'conversation_id',
          'title',
          'preview',
          'last_modified_time',
          'parent_conversation_id',
          'workspace_uris',
          'step_count',
          'status',
        ].filter((c) => cols.has(c));

        const rows = db.prepare(`SELECT ${wanted.join(', ')} FROM conversation_summaries`).all();
        for (const row of rows) {
          const cid = row.conversation_id;
          if (!cid) continue;
          const parentId = typeof row.parent_conversation_id === 'string' ? row.parent_conversation_id.trim() : '';
          map.set(cid, {
            conversationId: cid,
            title: (row.title || row.preview || '').trim() || cid.slice(0, 8),
            parentId,
            isChild: Boolean(parentId),
            inSummaries: true,
            stepCount: Number(row.step_count) || 0,
            runStatus: typeof row.status === 'string' ? row.status : '',
            lastModifiedMs: parseTimestampMs(row.last_modified_time),
            workspaceUri: (() => {
              try {
                const parsed = JSON.parse(row.workspace_uris || '[]');
                return Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : '';
              } catch {
                return '';
              }
            })(),
          });
        }
      }
    } catch (err) {
      console.warn(`[reader] Failed to read conversation_summaries.db: ${err.message}`);
    } finally {
      if (db) {
        try {
          db.close();
        } catch {}
      }
    }
  }

  // Merge filesystem entries without letting *.db-wal touch times pollute lastModifiedMs ordering.
  const convDir = path.join(appDataDir, 'conversations');
  if (fs.existsSync(convDir)) {
    try {
      for (const name of fs.readdirSync(convDir)) {
        if (!name.endsWith('.db')) continue;
        const cid = name.slice(0, -3);
        const full = path.join(convDir, name);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {}
        const existing = map.get(cid);
        if (!existing) {
          map.set(cid, {
            conversationId: cid,
            title: cid.slice(0, 8),
            parentId: '',
            isChild: false,
            inSummaries: false,
            stepCount: 0,
            runStatus: '',
            lastModifiedMs: mtime,
            workspaceUri: '',
          });
        }
      }
    } catch {}
  }

  const brainDir = path.join(appDataDir, 'brain');
  if (fs.existsSync(brainDir)) {
    try {
      for (const cid of fs.readdirSync(brainDir)) {
        const trPath = path.join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
        if (!fs.existsSync(trPath)) continue;
        let mtime = 0;
        try {
          mtime = fs.statSync(trPath).mtimeMs;
        } catch {}
        const existing = map.get(cid);
        if (existing) {
          existing.lastModifiedMs = Math.max(existing.lastModifiedMs, mtime);
        } else {
          map.set(cid, {
            conversationId: cid,
            title: cid.slice(0, 8),
            parentId: '',
            isChild: false,
            inSummaries: false,
            stepCount: 0,
            runStatus: '',
            lastModifiedMs: mtime,
            workspaceUri: '',
          });
        }
      }
    } catch {}
  }

  return map;
}

/**
 * Parse a `transcript.jsonl` file and return the latest model step with token usage
 * plus cumulative session totals.
 * @param {string} transcriptPath
 */
export function parseTranscriptContent(content) {
  let latestUsage = null;
  let latestModel = '';
  let totalTokensSum = 0;
  let stepCount = 0;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (typeof obj.model === 'string' && obj.model.trim()) {
      latestModel = obj.model.trim();
    }

    const inputTokens = Number(obj.input_tokens ?? obj.inputTokens ?? 0) || 0;
    const cacheReadTokens = Number(obj.cache_read_tokens ?? obj.cacheReadTokens ?? 0) || 0;
    const outputTokens = Number(obj.output_tokens ?? obj.outputTokens ?? 0) || 0;
    const stepTotal = inputTokens + cacheReadTokens + outputTokens;

    if (stepTotal > 0) {
      stepCount += 1;
      totalTokensSum += stepTotal;
      latestUsage = {
        inputTokens,
        cacheReadTokens,
        outputTokens,
        model: (typeof obj.model === 'string' && obj.model.trim()) || latestModel,
        stepIndex: typeof obj.step_index === 'number' ? obj.step_index : stepCount - 1,
        updatedAt: typeof obj.created_at === 'string' ? obj.created_at : null,
        source: 'transcript',
      };
    }
  }

  return { latestUsage, latestModel, totalTokensSum, stepCount };
}

/**
 * Fallback reader for `conversations/<cid>.db` using read-only SQLite + protobuf decoding.
 * @param {string} dbPath
 */
export function readConversationDbUsage(dbPath) {
  if (!fs.existsSync(dbPath)) return null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1500 });
    const ridToModel = new Map();
    const enumToModel = new Map();

    try {
      const gmRows = db.prepare('SELECT data FROM gen_metadata WHERE data IS NOT NULL').all();
      for (const row of gmRows) {
        for (const item of parseGenMetadata(row.data)) {
          const rawModel = item.displayName || item.rawModelId;
          if (!rawModel) continue;
          if (item.responseId) ridToModel.set(item.responseId, rawModel);
          if (item.modelEnum !== null && item.modelEnum !== undefined) {
            enumToModel.set(item.modelEnum, rawModel);
          }
        }
      }
    } catch {
      // Optional table / empty gen_metadata
    }

    const stepRows = db
      .prepare('SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx ASC')
      .all();

    let latestUsage = null;
    let totalTokensSum = 0;
    let stepCount = 0;

    for (const row of stepRows) {
      const parsed = parseStepMetadata(row.metadata);
      if (!parsed.hasUsage) continue;
      const inputTokens = parsed.inputTokens || 0;
      const cacheReadTokens = parsed.cacheReadTokens || 0;
      const outputTokens = parsed.outputTokens || 0;
      const stepTotal = inputTokens + cacheReadTokens + outputTokens;
      if (stepTotal <= 0) continue;

      stepCount += 1;
      totalTokensSum += stepTotal;

      let rawModel = '';
      if (parsed.responseId && ridToModel.has(parsed.responseId)) {
        rawModel = ridToModel.get(parsed.responseId);
      } else if (parsed.modelEnum !== null && enumToModel.has(parsed.modelEnum)) {
        rawModel = enumToModel.get(parsed.modelEnum);
      } else if (parsed.modelEnum !== null) {
        rawModel = `Unknown (#${parsed.modelEnum})`;
      }

      latestUsage = {
        inputTokens,
        cacheReadTokens,
        outputTokens,
        model: rawModel,
        stepIndex: row.idx,
        updatedAt: parsed.createdAtSec ? new Date(parsed.createdAtSec * 1000).toISOString() : null,
        source: 'sqlite',
      };
    }

    return {
      latestUsage,
      latestModel: latestUsage?.model || '',
      totalTokensSum,
      stepCount,
    };
  } catch (err) {
    console.warn(`[reader] Failed to read ${dbPath}: ${err.message}`);
    return null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {}
    }
  }
}

/**
 * Compute standardized context metrics and color-coded breakdown segments.
 */
export function computeContextMetrics({
  conversationId = null,
  title = '',
  rawModel = '',
  inputTokens = 0,
  cacheReadTokens = 0,
  outputTokens = 0,
  stepIndex = null,
  updatedAt = null,
  source = 'empty',
  totalTokensSum = 0,
  customLimits = {},
} = {}) {
  const cleanInput = Math.max(0, Number(inputTokens) || 0);
  const cleanCacheRead = Math.max(0, Number(cacheReadTokens) || 0);
  const cleanOutput = Math.max(0, Number(outputTokens) || 0);
  const usedTokens = cleanInput + cleanCacheRead + cleanOutput;

  const { family, limitTokens, source: limitSource } = resolveContextLimit(rawModel, customLimits);
  const rawRatio = limitTokens > 0 ? usedTokens / limitTokens : 0;
  const ratio = Math.max(0, Math.min(1, rawRatio));
  const percent = Number((rawRatio * 100).toFixed(2));
  const clampedPercent = Number((ratio * 100).toFixed(2));
  const remainingTokens = Math.max(0, limitTokens - usedTokens);

  let status = 'empty';
  if (usedTokens > 0) {
    if (rawRatio >= 0.95) status = 'critical';
    else if (rawRatio >= 0.8) status = 'warning';
    else status = 'normal';
  }

  const breakdown = [
    {
      key: 'cacheRead',
      label: '缓存读取',
      tokens: cleanCacheRead,
      color: BREAKDOWN_COLORS.cacheRead,
      percentOfLimit: limitTokens > 0 ? Number(((cleanCacheRead / limitTokens) * 100).toFixed(2)) : 0,
      percentOfUsed: usedTokens > 0 ? Number(((cleanCacheRead / usedTokens) * 100).toFixed(2)) : 0,
    },
    {
      key: 'input',
      label: '新输入',
      tokens: cleanInput,
      color: BREAKDOWN_COLORS.input,
      percentOfLimit: limitTokens > 0 ? Number(((cleanInput / limitTokens) * 100).toFixed(2)) : 0,
      percentOfUsed: usedTokens > 0 ? Number(((cleanInput / usedTokens) * 100).toFixed(2)) : 0,
    },
    {
      key: 'output',
      label: '最近输出',
      tokens: cleanOutput,
      color: BREAKDOWN_COLORS.output,
      percentOfLimit: limitTokens > 0 ? Number(((cleanOutput / limitTokens) * 100).toFixed(2)) : 0,
      percentOfUsed: usedTokens > 0 ? Number(((cleanOutput / usedTokens) * 100).toFixed(2)) : 0,
    },
  ];

  return {
    conversationId,
    title,
    model: rawModel || '',
    modelFamily: family,
    usedTokens,
    limitTokens,
    limitSource,
    remainingTokens,
    ratio,
    rawRatio,
    percent,
    clampedPercent,
    status,
    isFull: rawRatio >= 1,
    inputTokens: cleanInput,
    cacheReadTokens: cleanCacheRead,
    outputTokens: cleanOutput,
    totalTokensSum: Math.max(0, Number(totalTokensSum) || 0),
    stepIndex,
    updatedAt,
    source,
    breakdown,
  };
}

/**
 * Cached reader over local Antigravity conversation transcripts and SQLite DBs.
 */
export class ContextUsageReader {
  /**
   * @param {string} [appDataDir]
   */
  constructor(appDataDir = getDefaultAppDataDir()) {
    this.appDataDir = appDataDir;
    this.transcriptCache = new Map();
    this.dbCache = new Map();
  }

  #readTranscriptCached(cid) {
    const trPath = path.join(this.appDataDir, 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(trPath)) return null;
    try {
      const stamp = getFileStamp(trPath);
      const cached = this.transcriptCache.get(cid);
      if (cached && cached.stamp === stamp) {
        return cached.data;
      }
      const content = fs.readFileSync(trPath, 'utf-8');
      const data = parseTranscriptContent(content);
      this.transcriptCache.set(cid, { stamp, data });
      return data;
    } catch {
      return null;
    }
  }

  #readDbCached(cid) {
    const dbPath = path.join(this.appDataDir, 'conversations', `${cid}.db`);
    if (!fs.existsSync(dbPath)) return null;
    try {
      const stamp = getDbStamp(dbPath);
      const cached = this.dbCache.get(cid);
      if (cached && cached.stamp === stamp) {
        return cached.data;
      }
      const data = readConversationDbUsage(dbPath);
      this.dbCache.set(cid, { stamp, data });
      return data;
    } catch {
      return null;
    }
  }

  #getTranscriptMtimeMs(cid) {
    const trPath = path.join(this.appDataDir, 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      return fs.existsSync(trPath) ? fs.statSync(trPath).mtimeMs : 0;
    } catch {
      return 0;
    }
  }

  #getDbMaxMtimeMs(cid) {
    const dbPath = path.join(this.appDataDir, 'conversations', `${cid}.db`);
    let mtime = 0;
    try {
      if (fs.existsSync(dbPath)) mtime = fs.statSync(dbPath).mtimeMs;
      const walPath = `${dbPath}-wal`;
      if (fs.existsSync(walPath)) {
        mtime = Math.max(mtime, fs.statSync(walPath).mtimeMs);
      }
    } catch {}
    return mtime;
  }

  #readRawForConversation(cid) {
    const trData = this.#readTranscriptCached(cid);
    const trUsage = trData?.latestUsage || null;

    let needDb = !trUsage || !trUsage.model;
    if (!needDb) {
      const trMtime = this.#getTranscriptMtimeMs(cid);
      const dbMtime = this.#getDbMaxMtimeMs(cid);
      if (dbMtime > trMtime + 500) {
        needDb = true;
      }
    }

    const dbData = needDb ? this.#readDbCached(cid) : null;
    const dbUsage = dbData?.latestUsage || null;

    if (trUsage && dbUsage) {
      const trStep = Number.isFinite(trUsage.stepIndex) ? trUsage.stepIndex : -1;
      const dbStep = Number.isFinite(dbUsage.stepIndex) ? dbUsage.stepIndex : -1;

      if (dbStep > trStep) {
        return {
          ...dbData,
          latestUsage: {
            ...dbUsage,
            model: dbUsage.model || trUsage.model || trData.latestModel || '',
          },
          latestModel: dbData.latestModel || trData.latestModel || '',
        };
      }

      return {
        ...trData,
        latestUsage: {
          ...trUsage,
          model: trUsage.model || dbUsage.model || dbData.latestModel || '',
        },
        latestModel: trData.latestModel || dbData.latestModel || '',
      };
    }

    if (trUsage) {
      return {
        ...trData,
        latestUsage: {
          ...trUsage,
          model: trUsage.model || dbData?.latestModel || '',
        },
        latestModel: trData.latestModel || dbData?.latestModel || '',
      };
    }

    if (dbUsage) {
      return {
        ...dbData,
        latestUsage: {
          ...dbUsage,
          model: dbUsage.model || trData?.latestModel || '',
        },
        latestModel: dbData.latestModel || trData?.latestModel || '',
      };
    }

    if (trData && trData.latestModel) {
      return trData;
    }
    return dbData || trData || { latestUsage: null, latestModel: '', totalTokensSum: 0, stepCount: 0 };
  }

  /**
   * Read context usage metrics for a given conversation ID (or latest top-level conversation).
   * @param {{ conversationId?: string, model?: string, fallbackModel?: string, customLimits?: Record<string, number> }} [options]
   */
  getContext({ conversationId, model, fallbackModel, customLimits = {} } = {}) {
    if (conversationId === 'new') {
      return computeContextMetrics({
        conversationId: 'new',
        title: '新对话',
        rawModel: model || fallbackModel || '',
        source: 'new',
        customLimits,
      });
    }

    const index = loadConversationIndex(this.appDataDir);
    let targetCid = conversationId?.trim() || '';

    if (!targetCid) {
      const hasSummaries = [...index.values()].some((item) => item.inSummaries);
      const candidates = [...index.values()]
        .filter((item) => !item.isChild && (!hasSummaries || item.inSummaries))
        .sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);
      if (candidates.length > 0) {
        targetCid = candidates[0].conversationId;
      } else {
        const topLevel = [...index.values()]
          .filter((item) => !item.isChild)
          .sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);
        if (topLevel.length > 0) {
          targetCid = topLevel[0].conversationId;
        } else {
          const all = [...index.values()].sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);
          if (all.length > 0) targetCid = all[0].conversationId;
        }
      }
    }

    if (!targetCid) {
      return computeContextMetrics({
        conversationId: null,
        title: '',
        rawModel: model || fallbackModel || '',
        source: 'empty',
        customLimits,
      });
    }

    const meta = index.get(targetCid);
    const rawData = this.#readRawForConversation(targetCid);
    const latest = rawData?.latestUsage;
    const resolvedRawModel = model || latest?.model || rawData?.latestModel || fallbackModel || '';

    if (!latest) {
      return computeContextMetrics({
        conversationId: targetCid,
        title: meta?.title || targetCid.slice(0, 8),
        rawModel: resolvedRawModel,
        source: 'empty',
        customLimits,
      });
    }

    return computeContextMetrics({
      conversationId: targetCid,
      title: meta?.title || targetCid.slice(0, 8),
      rawModel: resolvedRawModel,
      inputTokens: latest.inputTokens,
      cacheReadTokens: latest.cacheReadTokens,
      outputTokens: latest.outputTokens,
      stepIndex: latest.stepIndex,
      updatedAt: latest.updatedAt,
      source: latest.source,
      totalTokensSum: rawData.totalTokensSum,
      customLimits,
    });
  }

  /**
   * List recent top-level conversations with their latest context metrics.
   * @param {{ limit?: number, customLimits?: Record<string, number> }} [options]
   */
  listRecentConversations({ limit = 20, customLimits = {} } = {}) {
    const index = loadConversationIndex(this.appDataDir);
    const hasSummaries = [...index.values()].some((item) => item.inSummaries);
    const topLevel = [...index.values()]
      .filter((item) => !item.isChild && (!hasSummaries || item.inSummaries))
      .sort((a, b) => b.lastModifiedMs - a.lastModifiedMs)
      .slice(0, Math.max(1, limit));

    const discoveredModels = new Set();
    const conversations = topLevel.map((item) => {
      const ctx = this.getContext({ conversationId: item.conversationId, customLimits });
      if (ctx.modelFamily && ctx.modelFamily !== 'Unknown') {
        discoveredModels.add(ctx.modelFamily);
      }
      return {
        ...ctx,
        lastModifiedAt: item.lastModifiedMs ? new Date(item.lastModifiedMs).toISOString() : null,
      };
    });

    return {
      conversations,
      discoveredModels: [...discoveredModels],
    };
  }
}
