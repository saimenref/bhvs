/**
 * Single-document risk analysis with transparent, weighted indicators.
 */

import { AuditError, assertNonEmptyString, validateOptions } from './errors.mjs';
import {
  IMAGE_HOST,
  INVISIBLE_CHAR,
  MARKDOWN_LINK,
  MARKETING_CLAIMS,
  HEADING,
  OBFUSCATED_ALPHABET,
  PROMOTIONAL_TERMS,
  countMatches,
  extractDomains,
  normalizeForScan,
} from './text.mjs';

export const INDICATOR_WEIGHTS = Object.freeze({
  'obfuscated-urls': 40,
  'promotional-terms': 25,
  'guarantee-claims': 15,
  'external-image-links': 10,
  'duplicate-lines': 10,
});

export const MAX_RISK_SCORE = 100;

/** Classify a numeric risk score into a human-readable severity band. */
export function severityOf(score) {
  if (!Number.isFinite(score) || score < 0 || score > MAX_RISK_SCORE) {
    throw new AuditError('score must be a finite number between 0 and 100', 'INVALID_ARGUMENT');
  }
  if (score >= 80) return 'high';
  if (score >= 40) return 'medium';
  return 'low';
}

/**
 * Analyze one Markdown document. Throws AuditError only for invalid arguments
 * or files exceeding maxBytes; file content itself never causes a crash.
 */
export function analyzeDocument(content, filename = 'untitled.md', options = {}) {
  assertNonEmptyString(filename, 'filename');
  const opts = validateOptions(options);
  if (typeof content !== 'string') {
    throw new AuditError('content must be a string', 'INVALID_ARGUMENT');
  }
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > opts.maxBytes) {
    throw new AuditError(`${filename} exceeds maxBytes (${bytes} > ${opts.maxBytes})`, 'FILE_TOO_LARGE');
  }

  const normalized = normalizeForScan(content);
  const lines = content.split(/\r?\n/u);
  const nonEmptyLines = lines.map((line) => line.trim()).filter((line) => line.length > 0);

  const seenLines = new Set();
  let duplicateLines = 0;
  for (const line of nonEmptyLines) {
    if (seenLines.has(line)) duplicateLines += 1;
    else seenLines.add(line);
  }

  const links = [...normalized.matchAll(MARKDOWN_LINK)].map((match) => match[1]);
  const externalImageLinks = links.filter((url) => IMAGE_HOST.test(url)).length;
  const headings = [...content.matchAll(HEADING)].map((match) => match[1].trim());
  const domains = extractDomains(normalized);

  const invisibleCount = countMatches(content, INVISIBLE_CHAR);
  const hasObfuscatedAlphabet = OBFUSCATED_ALPHABET.test(content);
  const hasObfuscatedUrls = (invisibleCount > 0 || hasObfuscatedAlphabet) && domains.length > 0;

  const termHits = PROMOTIONAL_TERMS.reduce(
    (total, term) => total + normalized.split(term).length - 1,
    0,
  );
  const uniqueTerms = PROMOTIONAL_TERMS.filter((term) => normalized.includes(term)).length;
  const claimHits = countMatches(normalized, MARKETING_CLAIMS);

  const indicatorScores = [];
  if (hasObfuscatedUrls) {
    indicatorScores.push({ id: 'obfuscated-urls', count: invisibleCount + Number(hasObfuscatedAlphabet), weight: INDICATOR_WEIGHTS['obfuscated-urls'] });
  }
  if (uniqueTerms >= 3) {
    indicatorScores.push({ id: 'promotional-terms', count: termHits, weight: Math.min(INDICATOR_WEIGHTS['promotional-terms'], 8 + uniqueTerms) });
  }
  if (claimHits > 0) {
    indicatorScores.push({ id: 'guarantee-claims', count: claimHits, weight: Math.min(INDICATOR_WEIGHTS['guarantee-claims'], claimHits * 5) });
  }
  if (externalImageLinks > 0) {
    indicatorScores.push({ id: 'external-image-links', count: externalImageLinks, weight: INDICATOR_WEIGHTS['external-image-links'] });
  }
  if (duplicateLines >= 3) {
    indicatorScores.push({ id: 'duplicate-lines', count: duplicateLines, weight: INDICATOR_WEIGHTS['duplicate-lines'] });
  }

  const riskScore = Math.min(
    MAX_RISK_SCORE,
    indicatorScores.reduce((total, item) => total + item.weight, 0),
  );

  return {
    file: filename,
    bytes,
    lines: lines.length,
    nonEmptyLines: nonEmptyLines.length,
    headings,
    links: links.length,
    domains,
    indicators: indicatorScores,
    riskScore,
    severity: severityOf(riskScore),
    flagged: riskScore >= opts.threshold,
  };
}
