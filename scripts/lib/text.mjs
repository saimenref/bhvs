/**
 * Text normalization and pattern extraction helpers.
 *
 * Promotional documents frequently disguise domains with Unicode mathematical
 * alphanumerics, fullwidth glyphs, and zero-width/combining marks. Normalizing
 * with NFKC and stripping invisible marks makes detection deterministic.
 *
 * Every indicator pattern used by the analyzer is declared here so the scoring
 * model can be audited by reading a single catalog of regular expressions.
 */

import { AuditError } from './errors.mjs';

/** Invisible / combining marks that can be inserted inside words or URLs. */
export const INVISIBLE_CHARS = /[\u00AD\u0300-\u036F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;
export const INVISIBLE_CHAR = new RegExp(INVISIBLE_CHARS.source, 'u');

/** Mathematical alphanumeric symbols and fullwidth letters/digits. */
export const OBFUSCATED_ALPHABET = /[\u{1D400}-\u{1D7FF}\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]/u;

/** Domain-like hostnames with common (including abuse-prone) TLDs. */
export const DOMAIN_PATTERN = /(?:https?:\/\/)?(?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(?:cc|vip|com|net|org|top|xyz|io|co|cn)\b/gi;

/** Promotional / gambling recruitment vocabulary (Chinese corpus). */
export const PROMOTIONAL_TERMS = Object.freeze([
  '导师', '带赚', '必中', '包赔', '上岸', '首存', '返利', '代理返佣',
  '开户', '注册即', '存款', '赔率', '计划群', '彩票',
]);

/** Explicit guarantee or win-rate claims. */
export const MARKETING_CLAIMS = /必中|包赔|稳赚|轻松上岸|胜率\s*\d+\s*%|存款\d+送/gu;

/** Markdown inline link/image syntax, capturing the destination URL. */
export const MARKDOWN_LINK = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;
export const HEADING = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/gmu;

/** Remote image hosting domains frequently used for spam banners. */
export const IMAGE_HOST = /^https?:\/\/(?:i\.)?postimg\.(?:cc|org)/iu;

/** Fold compatibility characters to ASCII and remove invisible obfuscation marks. */
export function normalizeForScan(content) {
  if (typeof content !== 'string') {
    throw new AuditError('content must be a string', 'INVALID_ARGUMENT');
  }
  return content.normalize('NFKC').replace(INVISIBLE_CHARS, '');
}

/** Count all matches of a regex without mutating the caller's RegExp instance. */
export function countMatches(text, pattern) {
  if (typeof text !== 'string' || !(pattern instanceof RegExp)) {
    throw new AuditError('countMatches requires a string and a RegExp', 'INVALID_ARGUMENT');
  }
  const flags = pattern.global ? pattern.flags : `${pattern.flags}g`;
  return [...text.matchAll(new RegExp(pattern.source, flags))].length;
}

/** Return sorted, de-duplicated hostnames from normalized text. */
export function extractDomains(normalizedText) {
  if (typeof normalizedText !== 'string') {
    throw new AuditError('normalizedText must be a string', 'INVALID_ARGUMENT');
  }
  const domains = new Set();
  for (const match of normalizedText.matchAll(DOMAIN_PATTERN)) {
    const host = match[0].replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase();
    if (host.length > 0) domains.add(host);
  }
  return [...domains].sort((a, b) => a.localeCompare(b, 'en'));
}

/** Count repeated non-empty trimmed lines beyond their first occurrence. */
export function countDuplicateLines(content) {
  if (typeof content !== 'string') {
    throw new AuditError('content must be a string', 'INVALID_ARGUMENT');
  }
  const seen = new Set();
  let duplicates = 0;
  for (const line of content.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    if (seen.has(trimmed)) duplicates += 1;
    else seen.add(trimmed);
  }
  return duplicates;
}

/** Count occurrences of each promotional term and return total hits + distinct terms. */
export function countPromotionalTerms(normalizedText) {
  if (typeof normalizedText !== 'string') {
    throw new AuditError('normalizedText must be a string', 'INVALID_ARGUMENT');
  }
  let hits = 0;
  const matched = [];
  for (const term of PROMOTIONAL_TERMS) {
    const occurrences = normalizedText.split(term).length - 1;
    if (occurrences > 0) {
      hits += occurrences;
      matched.push(term);
    }
  }
  return { hits, distinct: matched.length, matched };
}
