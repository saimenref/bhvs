/**
 * Corpus audit utility for the markdown document collection.
 *
 * Provides pure, well-validated functions to inspect markdown files for
 * structural anomalies and promotional/obfuscated-link patterns, plus a small
 * CLI for scanning a directory. Zero external dependencies.
 *
 * @module tools/corpus-audit
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Default limits that keep scanning predictable on untrusted input. */
export const DEFAULT_LIMITS = Object.freeze({
  maxContentBytes: 2 * 1024 * 1024,
  maxFiles: 500,
  maxFilenameLength: 512,
});

/** Default promotional vocabulary used for risk scoring. */
export const DEFAULT_KEYWORDS = Object.freeze([
  '导师带赚', '两期必中', '包赔', '包赚', '彩票', '快3', '分分彩',
  '存款', '返利', '返佣', '赔率', '上岸', '开户', '注册送', '极速飞艇',
  '计划群', '幸运预测', '加导师微信', '金牌导师', '信誉平台', '首存',
]);

/** TLDs frequently abused by throwaway promotional landing pages. */
const HIGH_RISK_TLDS = new Set(['cc', 'vip', 'top', 'xyz', 'icu', 'win', 'bet']);

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u00AD]/g;
const MARK_RE = /\p{M}/gu;
const URL_RE = /https?:\/\/[^\s<>"')\]]+|[a-z][a-z0-9+.-]*:\/\/[^\s<>"')\]]+/gi;
const MARKDOWN_LINK_RE = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g;
const HEADING_RE = /^#{1,6}\s+\S/mg;
/** Domain-like tokens, including ones hidden with combining marks. */
const DOMAIN_TOKEN_RE = /[A-Za-z0-9\u0332\u0300-\u036f]{2,}(?:\.[A-Za-z0-9\u0332\u0300-\u036f]{2,})+/g;

/**
 * Normalize obfuscated text (combining marks, full-width characters,
 * mathematical alphanumerics, zero-width characters) into comparable ASCII.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeText(text) {
  if (typeof text !== 'string') {
    throw new TypeError('normalizeText expects a string');
  }
  return text
    .replace(ZERO_WIDTH_RE, '')
    .normalize('NFKC')
    .normalize('NFKD')
    .replace(MARK_RE, '')
    .toLowerCase();
}

/**
 * Validate a single audit input before any processing.
 *
 * @param {unknown} entry
 * @param {number} maxContentBytes
 * @returns {{ filename: string, content: string }}
 */
export function validateEntry(entry, maxContentBytes = DEFAULT_LIMITS.maxContentBytes) {
  if (!entry || typeof entry !== 'object') {
    throw new TypeError('entry must be an object with filename and content');
  }
  const { filename, content } = /** @type {Record<string, unknown>} */ (entry);
  if (typeof filename !== 'string' || filename.trim().length === 0) {
    throw new TypeError('entry.filename must be a non-empty string');
  }
  if (filename.length > DEFAULT_LIMITS.maxFilenameLength) {
    throw new RangeError('entry.filename exceeds maximum length');
  }
  if (typeof content !== 'string') {
    throw new TypeError('entry.content must be a string');
  }
  if (!Number.isSafeInteger(maxContentBytes) || maxContentBytes <= 0) {
    throw new RangeError('maxContentBytes must be a positive safe integer');
  }
  if (Buffer.byteLength(content, 'utf8') > maxContentBytes) {
    throw new RangeError('entry.content exceeds maxContentBytes');
  }
  return { filename, content };
}

/**
 * Extract unique plain URLs and obfuscated domain-like tokens from text.
 *
 * @param {string} text
 * @returns {{ urls: string[], domains: string[], highRiskDomains: string[] }}
 */
export function extractLinks(text) {
  if (typeof text !== 'string') {
    throw new TypeError('extractLinks expects a string');
  }
  const normalized = normalizeText(text);
  const urls = new Set();
  for (const match of normalized.matchAll(URL_RE)) {
    urls.add(match[0].replace(/[.,;:!?]+$/, ''));
  }
  for (const match of normalized.matchAll(MARKDOWN_LINK_RE)) {
    // http(s) URLs are already collected (lowercased) by the URL_RE pass;
    // this pass preserves original case for other explicit URL schemes.
    if (/^[a-z][a-z0-9+.-]*:/i.test(match[1]) && !/^https?:\/\//i.test(match[1])) {
      urls.add(match[1]);
    }
  }

  const domains = new Set();
  for (const token of normalized.matchAll(DOMAIN_TOKEN_RE)) {
    const value = token[0].replace(/[^a-z0-9.]/g, '');
    if (!/^[a-z0-9]{2,}\.[a-z]{2,}$/.test(value)) continue;
    const lastLabel = value.split('.').pop();
    // Skip common file names such as "666.jpg" or "readme.md".
    if (lastLabel === 'jpg' || lastLabel === 'png' || lastLabel === 'jpeg' || lastLabel === 'gif' || lastLabel === 'md') {
      continue;
    }
    domains.add(value);
  }

  for (const url of urls) {
    try {
      const host = new URL(url).hostname;
      if (host) domains.add(host);
    } catch {
      // Malformed URL is reported by the caller as an issue, not thrown here.
    }
  }

  const highRiskDomains = [...domains].filter((domain) => HIGH_RISK_TLDS.has(domain.split('.').pop()));
  return { urls: [...urls], domains: [...domains].sort(), highRiskDomains: [...new Set(highRiskDomains)].sort() };
}

/**
 * Audit a single markdown document.
 *
 * @param {{ filename: string, content: string }} entry
 * @param {{ maxContentBytes?: number, keywords?: readonly string[], includeInfo?: boolean }} [options]
 * @returns {{ filename: string, stats: Record<string, number>, issues: Array<{ code: string, severity: 'error' | 'warning' | 'info', message: string }>, links: { urls: string[], domains: string[], highRiskDomains: string[] }, riskScore: number }}
 */
export function auditDocument(entry, options = {}) {
  const maxContentBytes = options.maxContentBytes ?? DEFAULT_LIMITS.maxContentBytes;
  const keywords = options.keywords ?? DEFAULT_KEYWORDS;
  const includeInfo = options.includeInfo ?? true;

  if (!Array.isArray(keywords) || keywords.some((word) => typeof word !== 'string' || word.length === 0)) {
    throw new TypeError('options.keywords must be an array of non-empty strings');
  }
  if (typeof includeInfo !== 'boolean') {
    throw new TypeError('options.includeInfo must be a boolean');
  }

  const { filename, content } = validateEntry(entry, maxContentBytes);
  const normalized = normalizeText(content);
  const links = extractLinks(content);
  const issues = [];
  const addIssue = (code, severity, message) => {
    if (severity === 'info' && !includeInfo) return;
    issues.push({ code, severity, message });
  };

  const lines = content.split(/\r?\n/);
  const images = content.match(IMAGE_RE) ?? [];
  const headings = content.match(HEADING_RE) ?? [];
  const keywordHits = keywords
    .map((word) => ({ word, count: normalized.split(normalizeText(word)).length - 1 }))
    .filter((hit) => hit.count > 0);

  if (content.trim().length === 0) {
    addIssue('EMPTY_DOCUMENT', 'warning', 'Document has no visible content');
  }
  if (content.includes('\0')) {
    addIssue('NULL_BYTES', 'error', 'Document contains NUL bytes');
  }
  if (lines.length > 1000) {
    addIssue('EXCESSIVE_LINES', 'info', `Document has ${lines.length} lines`);
  }
  if (links.highRiskDomains.length > 0) {
    addIssue('HIGH_RISK_DOMAINS', 'warning', `High-risk TLD domains found: ${links.highRiskDomains.join(', ')}`);
  }
  for (const url of links.urls) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        addIssue('UNEXPECTED_PROTOCOL', 'warning', `Unsupported URL protocol: ${url}`);
      }
    } catch {
      addIssue('MALFORMED_URL', 'warning', `Malformed URL: ${url}`);
    }
  }
  if (keywordHits.length >= 3) {
    addIssue('PROMOTIONAL_VOCABULARY', 'warning', `${keywordHits.length} distinct promotional keywords matched`);
  }
  if (images.length >= 3) {
    addIssue('IMAGE_HEAVY', 'info', `Document embeds ${images.length} images`);
  }
  if (headings.length === 0 && content.trim().length > 0) {
    addIssue('NO_HEADING', 'info', 'Document has no markdown heading');
  }

  const keywordCount = keywordHits.reduce((sum, hit) => sum + hit.count, 0);
  const riskScore =
    links.highRiskDomains.length * 3 +
    keywordHits.length * 2 +
    Math.min(images.length, 5) +
    (issues.some((issue) => issue.severity === 'error') ? 5 : 0);

  return {
    filename,
    stats: {
      bytes: Buffer.byteLength(content, 'utf8'),
      lines: lines.length,
      headings: headings.length,
      images: images.length,
      urls: links.urls.length,
      domains: links.domains.length,
      keywordHits: keywordCount,
      distinctKeywords: keywordHits.length,
    },
    issues,
    links,
    riskScore,
  };
}

/**
 * Audit a collection of documents, isolating per-entry failures.
 *
 * @param {Iterable<{ filename: string, content: string }>} entries
 * @param {{ maxContentBytes?: number, keywords?: readonly string[], includeInfo?: boolean, maxErrors?: number }} [options]
 * @returns {{ documents: ReturnType<typeof auditDocument>[], errors: Array<{ filename: string, message: string }>, summary: { total: number, passed: number, failed: number, warnings: number, highRisk: number } }}
 */
export function auditCorpus(entries, options = {}) {
  if (!entries || typeof entries[Symbol.iterator] !== 'function') {
    throw new TypeError('entries must be an iterable');
  }
  const maxErrors = options.maxErrors ?? 100;
  if (!Number.isSafeInteger(maxErrors) || maxErrors < 0) {
    throw new RangeError('maxErrors must be a non-negative safe integer');
  }

  const documents = [];
  const errors = [];
  let failedCount = 0;
  for (const entry of entries) {
    const name = entry && typeof entry.filename === 'string' ? entry.filename : '<unknown>';
    try {
      documents.push(auditDocument(entry, options));
    } catch (error) {
      failedCount += 1;
      if (errors.length < maxErrors) {
        errors.push({ filename: name, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  const warnings = documents.reduce(
    (count, doc) => count + doc.issues.filter((issue) => issue.severity === 'warning' || issue.severity === 'error').length,
    0,
  );
  return {
    documents,
    errors,
    summary: {
      total: documents.length + failedCount,
      passed: documents.length,
      failed: failedCount,
      warnings,
      highRisk: documents.filter((doc) => doc.riskScore >= 10).length,
    },
  };
}

/**
 * Scan a directory for markdown files and audit them.
 *
 * @param {string} directory
 * @param {{ maxFiles?: number, maxContentBytes?: number, keywords?: readonly string[], includeInfo?: boolean, maxErrors?: number }} [options]
 * @returns {Promise<ReturnType<typeof auditCorpus> & { directory: string, truncated: boolean }>}
 */
export async function scanDirectory(directory, options = {}) {
  if (typeof directory !== 'string' || directory.trim().length === 0) {
    throw new TypeError('directory must be a non-empty string');
  }
  const maxFiles = options.maxFiles ?? DEFAULT_LIMITS.maxFiles;
  if (!Number.isSafeInteger(maxFiles) || maxFiles <= 0) {
    throw new RangeError('maxFiles must be a positive safe integer');
  }
  const maxErrors = options.maxErrors ?? 100;
  if (!Number.isSafeInteger(maxErrors) || maxErrors < 0) {
    throw new RangeError('maxErrors must be a non-negative safe integer');
  }

  const target = resolve(directory);
  const info = await stat(target);
  if (!info.isDirectory()) {
    throw new TypeError(`Not a directory: ${target}`);
  }

  const names = (await readdir(target)).filter((name) => extname(name).toLowerCase() === '.md').sort();
  const truncated = names.length > maxFiles;
  const selected = names.slice(0, maxFiles);
  const entries = [];
  const errors = [];
  let failedCount = 0;

  for (const name of selected) {
    try {
      entries.push({ filename: name, content: await readFile(join(target, name), 'utf8') });
    } catch (error) {
      failedCount += 1;
      if (errors.length < maxErrors) {
        errors.push({ filename: name, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  const report = auditCorpus(entries, { ...options, maxErrors: Math.max(0, maxErrors - errors.length) });
  report.errors.push(...errors);
  report.summary.total += failedCount;
  report.summary.failed += failedCount;
  return { directory: target, truncated, ...report };
}

/**
 * Render a compact text summary of an audit report.
 *
 * @param {ReturnType<typeof auditCorpus> & { directory?: string }} report
 * @returns {string}
 */
export function formatReport(report) {
  const lines = [];
  if (report.directory) lines.push(`Directory: ${report.directory}`);
  const { total, passed, failed, warnings, highRisk } = report.summary;
  lines.push(`Documents: ${total} | Audited: ${passed} | Errors: ${failed} | Warnings: ${warnings} | High risk: ${highRisk}`);
  for (const doc of report.documents) {
    if (doc.riskScore === 0) continue;
    lines.push(`- ${doc.filename}: score=${doc.riskScore}, keywords=${doc.stats.keywordHits}, domains=${doc.links.domains.join(', ') || 'none'}`);
  }
  for (const error of report.errors) {
    lines.push(`! ${error.filename}: ${error.message}`);
  }
  return lines.join('\n');
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const target = process.argv[2] ?? '.';
  scanDirectory(target)
    .then((report) => {
      console.log(formatReport(report));
      if (report.errors.length > 0) process.exitCode = 1;
    })
    .catch((error) => {
      console.error(`Audit failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}
