import fs from 'node:fs';
import path from 'node:path';

export const GEMINI_DEFAULT_LIMIT = 1_048_576;
export const CLAUDE_DEFAULT_LIMIT = 200_000;

/**
 * Default context window limits (tokens) per normalized model family.
 */
export const DEFAULT_CONTEXT_LIMITS = Object.freeze({
  'Gemini 4 Carbon': GEMINI_DEFAULT_LIMIT,
  'Gemini 4 Argon': GEMINI_DEFAULT_LIMIT,
  'Gemini 4 Neon': GEMINI_DEFAULT_LIMIT,
  'Gemini 4 Hydrogen': GEMINI_DEFAULT_LIMIT,
  'Gemini 3.8 Flash': GEMINI_DEFAULT_LIMIT,
  'Gemini 3.7 Flash': GEMINI_DEFAULT_LIMIT,
  'Gemini 3.6 Flash': GEMINI_DEFAULT_LIMIT,
  'Gemini 3.5 Flash': GEMINI_DEFAULT_LIMIT,
  'Gemini 3.1 Pro': GEMINI_DEFAULT_LIMIT,
  'Gemini 2.5 Pro': GEMINI_DEFAULT_LIMIT,
  'Gemini 2.5 Flash': GEMINI_DEFAULT_LIMIT,
  'Gemini Flash': GEMINI_DEFAULT_LIMIT,
  'Claude Opus 5.5': CLAUDE_DEFAULT_LIMIT,
  'Claude Sonnet 5.5': CLAUDE_DEFAULT_LIMIT,
  'Claude Opus 4.6': CLAUDE_DEFAULT_LIMIT,
  'Claude Sonnet 4.6': CLAUDE_DEFAULT_LIMIT,
  'Claude Opus 4.5': CLAUDE_DEFAULT_LIMIT,
  'Claude Sonnet 4.5': CLAUDE_DEFAULT_LIMIT,
  'Claude Haiku 4.5': CLAUDE_DEFAULT_LIMIT,
});

export const OFFICIAL_MODEL_ORDER = Object.keys(DEFAULT_CONTEXT_LIMITS);

/**
 * Normalize a raw model ID or display name into its canonical model family.
 * Collapses effort/thinking/orchestrator tags.
 * @param {string | null | undefined} rawName
 * @returns {string}
 */
export function normalizeModelFamily(rawName) {
  if (!rawName || typeof rawName !== 'string') return 'Unknown';
  const trimmed = rawName.trim();
  if (!trimmed) return 'Unknown';

  const lower = trimmed.toLowerCase();

  if (
    lower === 'orchestrator (neon)' ||
    lower === 'gemini-pro-orchestrator-neon' ||
    lower.startsWith('gemini-4-neon') ||
    lower.startsWith('gemini 4 neon')
  ) {
    return 'Gemini 4 Neon';
  }
  if (
    lower === 'orchestrator (argon)' ||
    lower === 'gemini-pro-orchestrator-g1-pro' ||
    lower.startsWith('gemini-4-argon') ||
    lower.startsWith('gemini 4 argon')
  ) {
    return 'Gemini 4 Argon';
  }
  if (lower.startsWith('gemini-4-hydrogen') || lower.startsWith('gemini 4 hydrogen')) {
    return 'Gemini 4 Hydrogen';
  }
  if (lower.startsWith('gemini-4-carbon') || lower.startsWith('gemini 4 carbon')) {
    return 'Gemini 4 Carbon';
  }
  if (lower.startsWith('gemini-3.8-flash') || lower.startsWith('gemini 3.8 flash')) {
    return 'Gemini 3.8 Flash';
  }
  if (
    lower.startsWith('gemini-3p7-flash') ||
    lower.startsWith('gemini-3.7-flash') ||
    lower.startsWith('gemini 3.7 flash')
  ) {
    return 'Gemini 3.7 Flash';
  }
  if (lower.startsWith('gemini-3.6-flash') || lower.startsWith('gemini 3.6 flash')) {
    return 'Gemini 3.6 Flash';
  }
  if (
    lower === 'gemini-3-flash-a' ||
    lower.startsWith('gemini-3.5-flash') ||
    lower.startsWith('gemini 3.5 flash')
  ) {
    return 'Gemini 3.5 Flash';
  }
  if (
    lower === 'gemini-pro-default' ||
    lower.startsWith('gemini-3.1-pro') ||
    lower.startsWith('gemini 3.1 pro')
  ) {
    return 'Gemini 3.1 Pro';
  }
  if (lower.startsWith('gemini-2.5-pro') || lower.startsWith('gemini 2.5 pro')) {
    return 'Gemini 2.5 Pro';
  }
  if (lower.startsWith('gemini-2.5-flash') || lower.startsWith('gemini 2.5 flash')) {
    return 'Gemini 2.5 Flash';
  }
  if (
    lower === 'gemini flash' ||
    lower === 'gemini-flash-worker-agy' ||
    lower === 'gemini-default'
  ) {
    return 'Gemini Flash';
  }

  if (lower.startsWith('claude-opus-5-5') || lower.startsWith('claude-opus-5.5') || lower.startsWith('claude opus 5.5')) {
    return 'Claude Opus 5.5';
  }
  if (lower.startsWith('claude-sonnet-5-5') || lower.startsWith('claude-sonnet-5.5') || lower.startsWith('claude sonnet 5.5')) {
    return 'Claude Sonnet 5.5';
  }
  if (lower.startsWith('claude-opus-4-6') || lower.startsWith('claude-opus-4.6') || lower.startsWith('claude opus 4.6')) {
    return 'Claude Opus 4.6';
  }
  if (lower.startsWith('claude-sonnet-4-6') || lower.startsWith('claude-sonnet-4.6') || lower.startsWith('claude sonnet 4.6')) {
    return 'Claude Sonnet 4.6';
  }
  if (lower.startsWith('claude-opus-4-5') || lower.startsWith('claude-opus-4.5') || lower.startsWith('claude opus 4.5')) {
    return 'Claude Opus 4.5';
  }
  if (lower.startsWith('claude-sonnet-4-5') || lower.startsWith('claude-sonnet-4.5') || lower.startsWith('claude sonnet 4.5')) {
    return 'Claude Sonnet 4.5';
  }
  if (lower.startsWith('claude-haiku-4-5') || lower.startsWith('claude-haiku-4.5') || lower.startsWith('claude haiku 4.5')) {
    return 'Claude Haiku 4.5';
  }

  if (lower.startsWith('unknown')) {
    return trimmed;
  }

  let cleaned = trimmed
    .replace(/\s*\((xhigh|high|medium|low|thinking|orchestrator|preview|trial)\)\s*$/i, '')
    .trim();

  if (/^[a-z0-9._-]+$/i.test(cleaned) && cleaned.includes('-')) {
    cleaned = cleaned
      .replace(/-(xhigh|high|medium|low|thinking|trial|tiered|exp-[a-z0-9]+|preview)$/i, '')
      .replace(/(\d)p(\d)/gi, '$1.$2');

    const claudeMatch = cleaned.match(/^claude-([a-z]+)-(\d+)[-.](\d+)$/i);
    if (claudeMatch) {
      const tier = claudeMatch[1].charAt(0).toUpperCase() + claudeMatch[1].slice(1).toLowerCase();
      return `Claude ${tier} ${claudeMatch[2]}.${claudeMatch[3]}`;
    }

    return cleaned
      .split('-')
      .filter(Boolean)
      .map((part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
      .join(' ');
  }

  return cleaned || 'Unknown';
}

/**
 * Resolve the context limit (tokens) for a raw model name or family.
 * Precedence: custom override (raw or normalized family) -> built-in table -> keyword fallback -> Gemini 1M default.
 * @param {string | null | undefined} rawModel
 * @param {Record<string, number>} [customOverrides]
 * @returns {{ family: string, limitTokens: number, source: 'custom' | 'default' | 'fallback' }}
 */
export function resolveContextLimit(rawModel, customOverrides = {}) {
  const family = normalizeModelFamily(rawModel);

  if (customOverrides && typeof customOverrides === 'object') {
    const direct = rawModel ? customOverrides[rawModel] : undefined;
    if (Number.isFinite(direct) && direct > 0) {
      return { family, limitTokens: Math.round(direct), source: 'custom' };
    }
    const byFamily = customOverrides[family];
    if (Number.isFinite(byFamily) && byFamily > 0) {
      return { family, limitTokens: Math.round(byFamily), source: 'custom' };
    }
  }

  if (Object.prototype.hasOwnProperty.call(DEFAULT_CONTEXT_LIMITS, family)) {
    return {
      family,
      limitTokens: DEFAULT_CONTEXT_LIMITS[family],
      source: 'default',
    };
  }

  const lower = `${rawModel || ''} ${family}`.toLowerCase();
  if (lower.includes('claude')) {
    return { family, limitTokens: CLAUDE_DEFAULT_LIMIT, source: 'fallback' };
  }

  return { family, limitTokens: GEMINI_DEFAULT_LIMIT, source: 'fallback' };
}

/**
 * Load persisted custom context limit overrides from `limits.json`.
 * @param {string} dataDir
 * @returns {{ overrides: Record<string, number>, updatedAt: string | null }}
 */
export function loadCustomLimits(dataDir) {
  if (!dataDir) return { overrides: {}, updatedAt: null };
  const filePath = path.join(dataDir, 'limits.json');
  try {
    if (!fs.existsSync(filePath)) return { overrides: {}, updatedAt: null };
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const src = raw && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides) ? raw.overrides : {};
    const overrides = {};
    for (const [family, value] of Object.entries(src)) {
      const num = Number(value);
      if (family && Number.isFinite(num) && num > 0) {
        overrides[family] = Math.round(num);
      }
    }
    return {
      overrides,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    };
  } catch {
    return { overrides: {}, updatedAt: null };
  }
}

/**
 * Save custom context limit overrides atomically to `limits.json`.
 * @param {string} dataDir
 * @param {Record<string, number>} overrides
 * @returns {{ overrides: Record<string, number>, updatedAt: string }}
 */
export function saveCustomLimits(dataDir, overrides) {
  fs.mkdirSync(dataDir, { recursive: true });
  const cleaned = {};
  for (const [family, value] of Object.entries(overrides || {})) {
    if (!family || typeof family !== 'string') continue;
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) {
      cleaned[family] = Math.round(num);
    }
  }
  const updatedAt = new Date().toISOString();
  const payload = { version: 1, updatedAt, overrides: cleaned };
  const filePath = path.join(dataDir, 'limits.json');
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
  return { overrides: cleaned, updatedAt };
}

/**
 * Build catalog of known + discovered model families with default/custom limits.
 * @param {string[]} [discoveredFamilies]
 * @param {Record<string, number>} [customOverrides]
 */
export function buildLimitsCatalog(discoveredFamilies = [], customOverrides = {}) {
  const allFamilies = new Set([
    ...OFFICIAL_MODEL_ORDER,
    ...discoveredFamilies.filter(Boolean).map((m) => normalizeModelFamily(m)),
    ...Object.keys(customOverrides || {}),
  ]);

  const items = [];
  for (const family of allFamilies) {
    if (!family || family === 'Unknown') continue;
    const defaultResolved = resolveContextLimit(family, {});
    const customValue = customOverrides?.[family];
    const isCustom = Number.isFinite(customValue) && customValue > 0;
    items.push({
      family,
      defaultLimitTokens: defaultResolved.limitTokens,
      effectiveLimitTokens: isCustom ? Math.round(customValue) : defaultResolved.limitTokens,
      isCustom,
      isOfficial: Object.prototype.hasOwnProperty.call(DEFAULT_CONTEXT_LIMITS, family),
    });
  }

  items.sort((a, b) => {
    const ia = OFFICIAL_MODEL_ORDER.indexOf(a.family);
    const ib = OFFICIAL_MODEL_ORDER.indexOf(b.family);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.family.localeCompare(b.family);
  });

  return items;
}
