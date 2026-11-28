/**
 * Zero-dependency Markdown corpus risk auditor.
 *
 * The workspace ships a large collection of promotional Markdown documents that
 * use Unicode obfuscation (mathematical alphanumerics, combining marks, zero-width
 * characters) to hide URLs. This module normalizes such text, extracts domains,
 * scores documents against transparent signal rules, and produces deterministic
 * summaries and reports. No network access or external packages are used.
 */

export const VERSION = '1.0.0';

export const DEFAULT_MAX_BYTES = 1_000_000;
export const DEFAULT_MAX_DOCUMENTS = 10_000;
export const DEFAULT_THRESHOLD = 30;
export const HIGH_RISK_SCORE = 60;

export const SEVERITY_LEVELS = Object.freeze({
  CLEAN: 'clean',
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  CRITICAL: 'critical',
});

/** Structured error with a stable machine-readable `code`. */
export class AuditError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'AuditError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const COMBINING_AND_INVISIBLE_RE = /[\p{M}\u00AD\u200B-\u200D\u2060\uFEFF\uFE0F]/gu;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const DOMAIN_CANDIDATE_RE =
  /(?:https?:\/\/)?(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+/gi;

const COMMON_TLDS = new Set([
  'app', 'art', 'bet', 'biz', 'cc', 'cf', 'click', 'club', 'cn', 'co', 'com', 'dev',
  'edu', 'fun', 'gq', 'icu', 'info', 'io', 'life', 'link', 'live', 'me', 'ml', 'net',
  'online', 'org', 'pro', 'pw', 'shop', 'site', 'space', 'store', 'tech', 'tk', 'top',
  'tv', 'vip', 'win', 'work', 'world', 'xyz',
]);

export const SUSPICIOUS_TLDS = new Set([
  'bet', 'cc', 'cf', 'click', 'club', 'gq', 'icu', 'link', 'live', 'ml', 'pw',
  'site', 'tk', 'top', 'vip', 'win', 'xyz',
]);

/** Ordered, transparent signal rules applied to normalized text. */
export const SIGNAL_RULES = Object.freeze([
  Object.freeze({
    id: 'guaranteed-profit',
    label: 'Guaranteed profit / win claims',
    weight: 25,
    pattern: /两期必中|三期必中|必中|包赚|包赔|稳赚|稳赢|胜率\s*\d+\s*%|100\s*%\s*精准|轻松上岸/gi,
  }),
  Object.freeze({
    id: 'mentor-recruitment',
    label: 'Mentor recruitment and guided-plan language',
    weight: 20,
    pattern: /导师|老师一对一|一对一带|带赚|带计划|计划群|回血|上岸|微聊好友|交流群/gi,
  }),
  Object.freeze({
    id: 'lottery-gambling',
    label: 'Lottery / gambling terminology',
    weight: 20,
    pattern: /彩票|快\s*3|大小单双|极速飞艇|飞艇|pc\s*28|加拿大\s*2|投注|倍投|开奖|购彩|黑彩|分分彩|赛车/gi,
  }),
  Object.freeze({
    id: 'deposit-incentive',
    label: 'Deposit bonuses, rebates or account opening',
    weight: 18,
    pattern: /首存|存款\s*\d*\s*送|返利|返佣|充值|送彩金|注册即送|点击开户|点击注册|开户/gi,
  }),
  Object.freeze({
    id: 'payment-solicitation',
    label: 'Direct contact / earning solicitation',
    weight: 15,
    pattern: /加导师微信|加老师微信|导师微信|微信赚钱|日赚\s*\d+|一天赚\s*\d+/gi,
  }),
  Object.freeze({
    id: 'external-link',
    label: 'HTTP(S) hyperlink present',
    weight: 8,
    pattern: /https?:\/\//gi,
  }),
  Object.freeze({
    id: 'external-image',
    label: 'Remote image embed',
    weight: 6,
    pattern: /!\[[^\]]*\]\(https?:\/\/[^)]+\)/gi,
  }),
  Object.freeze({
    id: 'authority-impersonation',
    label: 'Authority / platform endorsement wording',
    weight: 10,
    pattern: /抖音|百度规则|权威发布|官方发布|资质提示|专题公示|信誉平台/gi,
  }),
]);

const DECLARED_TIMESTAMP_RE =
  /更新时间[：:]\s*(\d{4}年\d{2}月\d{2}日\s*\d{2}时\d{2}分\d{2}秒)/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Fold Unicode obfuscation into plain lowercase text.
 *
 * NFKC converts mathematical bold/sans-serif digits and letters (𝟗𝟓𝐇𝐅, 𝗛𝗙𝟯𝟯𝟲)
 * to ASCII; combining marks (H̲F̲3̲3̲6̲) and zero-width fillers (U+FEFF etc.)
 * are then removed before whitespace is canonicalized.
 */
export function normalizeText(text) {
  if (typeof text !== 'string') {
    throw new AuditError('INVALID_INPUT', 'normalizeText expects a string');
  }
  return text
    .normalize('NFKC')
    .replace(COMBINING_AND_INVISIBLE_RE, '')
    .replace(CONTROL_RE, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Extract unique, lowercase hostnames (without `www.`) from plain or obfuscated text. */
export function extractDomains(text) {
  const normalized = normalizeText(text).toLowerCase();
  const found = new Set();

  for (const match of normalized.matchAll(DOMAIN_CANDIDATE_RE)) {
    const raw = match[0];
    const start = match.index;
    if (start > 0 && /[a-z0-9.-]/.test(normalized[start - 1])) continue;

    const hasScheme = /^https?:\/\//.test(raw);
    const host = raw.replace(/^https?:\/\//, '').replace(/^www\./, '');
    if (host.length > 253) continue;

    const labels = host.split('.');
    if (labels.length < 2) continue;
    if (!labels.every((label) =>
      label.length >= 1 && label.length <= 63 && !label.startsWith('-') && !label.endsWith('-'))) {
      continue;
    }

    const tld = labels[labels.length - 1];
    if (!/^[a-z]{2,24}$/.test(tld)) continue;
    if (!hasScheme && !COMMON_TLDS.has(tld)) continue;

    found.add(host);
  }

  return [...found].sort();
}

/** Return weighted signal matches with occurrence counts, in deterministic rule order. */
export function detectSignals(text) {
  const normalized = normalizeText(text);
  const signals = [];

  for (const rule of SIGNAL_RULES) {
    const matches = normalized.match(rule.pattern);
    if (matches && matches.length > 0) {
      signals.push({
        id: rule.id,
        label: rule.label,
        weight: rule.weight,
        count: matches.length,
      });
    }
  }

  const suspiciousCount = extractDomains(normalized)
    .filter((domain) => SUSPICIOUS_TLDS.has(domain.split('.').pop()))
    .length;
  if (suspiciousCount > 0) {
    signals.push({
      id: 'suspicious-domain',
      label: 'High-abuse / short TLD hostname',
      weight: 15,
      count: suspiciousCount,
    });
  }

  return signals;
}

/** Clamp the sum of signal weights to the 0..100 risk score range. */
export function computeScore(signals) {
  if (!Array.isArray(signals)) {
    throw new AuditError('INVALID_INPUT', 'computeScore expects an array of signals');
  }
  const total = signals.reduce((sum, signal) => {
    if (!isPlainObject(signal) || !Number.isFinite(signal.weight) || signal.weight < 0) {
      throw new AuditError('INVALID_INPUT', 'each signal must have a non-negative numeric weight');
    }
    return sum + signal.weight;
  }, 0);
  return Math.min(100, Math.round(total));
}

/** Map a 0..100 score to a severity label. */
export function severityForScore(score) {
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
    throw new AuditError('INVALID_INPUT', 'score must be a finite number between 0 and 100');
  }
  if (score === 0) return SEVERITY_LEVELS.CLEAN;
  if (score < 30) return SEVERITY_LEVELS.LOW;
  if (score < HIGH_RISK_SCORE) return SEVERITY_LEVELS.MEDIUM;
  if (score < 85) return SEVERITY_LEVELS.HIGH;
  return SEVERITY_LEVELS.CRITICAL;
}

function positiveIntOption(options, key, defaultValue) {
  const value = options[key] === undefined ? defaultValue : options[key];
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new AuditError('INVALID_OPTION', `options.${key} must be a positive integer`);
  }
  return value;
}

function normalizeOptions(options) {
  if (!isPlainObject(options)) {
    throw new AuditError('INVALID_INPUT', 'options must be an object');
  }
  const threshold = options.threshold === undefined ? DEFAULT_THRESHOLD : options.threshold;
  if (!Number.isSafeInteger(threshold) || threshold < 0 || threshold > 100) {
    throw new AuditError('INVALID_OPTION', 'options.threshold must be an integer between 0 and 100');
  }
  const includeClean = options.includeClean === undefined ? false : options.includeClean;
  if (typeof includeClean !== 'boolean') {
    throw new AuditError('INVALID_OPTION', 'options.includeClean must be a boolean');
  }
  const now = options.now === undefined ? new Date().toISOString() : options.now;
  if (typeof now !== 'string') {
    throw new AuditError('INVALID_OPTION', 'options.now must be a string');
  }
  return {
    maxBytes: positiveIntOption(options, 'maxBytes', DEFAULT_MAX_BYTES),
    maxDocuments: positiveIntOption(options, 'maxDocuments', DEFAULT_MAX_DOCUMENTS),
    threshold,
    includeClean,
    now,
  };
}

function extractDeclaredTimestamp(normalized) {
  const match = DECLARED_TIMESTAMP_RE.exec(normalized);
  return match ? match[1].replace(/\s+/g, ' ') : null;
}

function decodeContent(content) {
  if (typeof content === 'string') return content;
  if (content instanceof Uint8Array) {
    return Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString('utf8');
  }
  throw new AuditError('INVALID_CONTENT', 'document.content must be a string or Uint8Array');
}

/** Analyze a single `{ path, content }` document, throwing AuditError on invalid input. */
export function analyzeDocument(document, options = {}) {
  const opts = normalizeOptions(options);
  if (!isPlainObject(document)) {
    throw new AuditError('INVALID_INPUT', 'document must be an object with path and content');
  }
  if (typeof document.path !== 'string' || document.path.trim() === '') {
    throw new AuditError('INVALID_PATH', 'document.path must be a non-empty string');
  }

  const text = decodeContent(document.content);
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > opts.maxBytes) {
    throw new AuditError('CONTENT_TOO_LARGE', 'document exceeds maxBytes', {
      bytes,
      maxBytes: opts.maxBytes,
    });
  }

  const normalized = normalizeText(text);
  const signals = detectSignals(normalized);
  const score = computeScore(signals);
  const lines = normalized === '' ? 0 : normalized.split('\n').length;

  return {
    path: document.path.trim(),
    bytes,
    lines,
    score,
    severity: severityForScore(score),
    flagged: score >= opts.threshold,
    domains: extractDomains(normalized),
    signals,
    declaredUpdatedAt: extractDeclaredTimestamp(normalized),
  };
}

/**
 * Analyze an iterable of documents.
 *
 * Per-entry validation failures are collected in `errors` instead of aborting the
 * whole run; invalid arguments and invalid options throw AuditError immediately.
 */
export function auditCorpus(documents, options = {}) {
  const opts = normalizeOptions(options);
  if (documents == null || typeof documents === 'string' ||
      typeof documents[Symbol.iterator] !== 'function') {
    throw new AuditError('INVALID_INPUT', 'documents must be an iterable of document objects');
  }

  const results = [];
  const errors = [];
  let processed = 0;
  let skipped = 0;

  for (const entry of documents) {
    if (processed >= opts.maxDocuments) {
      skipped += 1;
      continue;
    }
    processed += 1;
    const entryPath = isPlainObject(entry) && typeof entry.path === 'string'
      ? entry.path.trim()
      : `<entry-${processed}>`;
    try {
      results.push(analyzeDocument(entry, opts));
    } catch (error) {
      errors.push({
        path: entryPath,
        code: error instanceof AuditError ? error.code : 'UNEXPECTED_ERROR',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path, 'en'));

  const domainSet = new Set();
  let totalBytes = 0;
  let flagged = 0;
  let highRisk = 0;

  for (const result of results) {
    totalBytes += result.bytes;
    if (result.flagged) flagged += 1;
    if (result.score >= HIGH_RISK_SCORE) highRisk += 1;
    for (const domain of result.domains) domainSet.add(domain);
  }

  return {
    generatedAt: opts.now,
    threshold: opts.threshold,
    totals: {
      analyzed: results.length,
      flagged,
      clean: results.length - flagged,
      highRisk,
      errors: errors.length,
      skipped,
      totalBytes,
      uniqueDomains: [...domainSet].sort(),
    },
    documents: results,
    errors,
  };
}

function escapeCell(value) {
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Render a Markdown summary from an `auditCorpus` result. */
export function formatReport(summary, options = {}) {
  if (!isPlainObject(summary) || !isPlainObject(summary.totals) ||
      !Array.isArray(summary.documents) || !Array.isArray(summary.errors)) {
    throw new AuditError('INVALID_INPUT', 'formatReport expects a summary from auditCorpus');
  }
  if (!isPlainObject(options)) {
    throw new AuditError('INVALID_INPUT', 'options must be an object');
  }

  const maxRows = options.maxRows === undefined ? 50 : options.maxRows;
  if (!Number.isSafeInteger(maxRows) || maxRows < 1) {
    throw new AuditError('INVALID_OPTION', 'options.maxRows must be a positive integer');
  }
  const includeClean = options.includeClean === undefined ? false : options.includeClean;
  if (typeof includeClean !== 'boolean') {
    throw new AuditError('INVALID_OPTION', 'options.includeClean must be a boolean');
  }
  const title = options.title === undefined ? '# Markdown Corpus Risk Report' : options.title;
  if (typeof title !== 'string' || title.trim() === '') {
    throw new AuditError('INVALID_OPTION', 'options.title must be a non-empty string');
  }

  const rows = summary.documents.filter((doc) => includeClean || doc.flagged);
  const totals = summary.totals;
  const lines = [
    title,
    '',
    `- Generated: ${escapeCell(summary.generatedAt ?? '')}`,
    `- Flag threshold: ${summary.threshold ?? DEFAULT_THRESHOLD}`,
    `- Analyzed: ${totals.analyzed ?? 0} (flagged: ${totals.flagged ?? 0}, clean: ${totals.clean ?? 0}, high risk: ${totals.highRisk ?? 0})`,
    `- Errors: ${totals.errors ?? 0} | Skipped: ${totals.skipped ?? 0} | Bytes: ${totals.totalBytes ?? 0}`,
    `- Unique domains (${(totals.uniqueDomains ?? []).length}): ${escapeCell((totals.uniqueDomains ?? []).join(', ') || 'none')}`,
    '',
    '| Score | Severity | Path | Domains | Signals | Lines |',
    '| ---: | --- | --- | --- | --- | ---: |',
  ];

  if (rows.length === 0) {
    lines.push('', '_No documents matched the current filter._');
  } else {
    for (const doc of rows.slice(0, maxRows)) {
      lines.push(
        `| ${doc.score} | ${escapeCell(doc.severity)} | ${escapeCell(doc.path)} | ` +
        `${escapeCell((doc.domains ?? []).join(', ') || 'none')} | ` +
        `${escapeCell((doc.signals ?? []).map((signal) => signal.id).join(', ') || 'none')} | ${doc.lines} |`,
      );
    }
    if (rows.length > maxRows) {
      lines.push('', `_Showing first ${maxRows} of ${rows.length} matching documents._`);
    }
  }

  if (summary.errors.length > 0) {
    lines.push('', '## Processing errors', '');
    for (const error of summary.errors) {
      lines.push(`- \`${escapeCell(error.path)}\` [${escapeCell(error.code)}]: ${escapeCell(error.message)}`);
    }
  }

  return lines.join('\n');
}
