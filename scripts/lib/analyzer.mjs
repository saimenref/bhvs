/**
 * Single-document risk analysis with transparent, weighted indicators.
 *
 * Scoring model (all weights are additive, capped at MAX_RISK_SCORE):
 *
 *   id                    trigger                          weight
 *   ---------------------------------------------------------------------
 *   obfuscated-urls       invisible marks or math/fullwidth  40 (fixed)
 *                         glyphs + at least one domain
 *   promotional-terms     >= 3 distinct promotional terms    min(25, 8 + distinct)
 *   guarantee-claims      >= 1 guarantee/win-rate claim      min(15, 5 * count)
 *   external-image-links  >= 1 remote image-host link        10 (fixed)
 *   duplicate-lines       >= 3 repeated non-empty lines      10 (fixed)
 *
 * Every indicator is evaluated independently on normalized text where
 * possible; `INDICATOR_SPECS` is the single source of truth for thresholds,
 * upper bounds, and human-readable descriptions. Callers can explain a score
 * by reading `result.indicators` and comparing weights with `maxWeight`.
 */

import { AuditError, assertNonEmptyString, validateOptions } from './errors.mjs';
import {
  IMAGE_HOST,
  INVISIBLE_CHAR,
  MARKDOWN_LINK,
  MARKETING_CLAIMS,
  HEADING,
  OBFUSCATED_ALPHABET,
  countDuplicateLines,
  countMatches,
  countPromotionalTerms,
  extractDomains,
  normalizeForScan,
} from './text.mjs';

/** Ordered catalog of weighted risk indicators. */
export const INDICATOR_SPECS = Object.freeze([
  Object.freeze({
    id: 'obfuscated-urls',
    label: 'Obfuscated URL glyphs',
    description: 'Invisible marks or mathematical/fullwidth alphanumerics alongside a detectable domain.',
    maxWeight: 40,
    minCount: 1,
    formula: 'fixed 40 when obfuscation glyphs and a domain are both present',
  }),
  Object.freeze({
    id: 'promotional-terms',
    label: 'Promotional wording',
    description: 'Three or more distinct promotional / gambling recruitment terms.',
    maxWeight: 25,
    minCount: 3,
    formula: 'min(25, 8 + distinct terms)',
  }),
  Object.freeze({
    id: 'guarantee-claims',
    label: 'Guarantee claims',
    description: 'Explicit guaranteed-win, compensation, or win-rate assertions.',
    maxWeight: 15,
    minCount: 1,
    formula: 'min(15, 5 * claim matches)',
  }),
  Object.freeze({
    id: 'external-image-links',
    label: 'External image links',
    description: 'Markdown links pointing at a known remote image host.',
    maxWeight: 10,
    minCount: 1,
    formula: 'fixed 10',
  }),
  Object.freeze({
    id: 'duplicate-lines',
    label: 'Duplicate lines',
    description: 'Three or more repeated non-empty trimmed lines.',
    maxWeight: 10,
    minCount: 3,
    formula: 'fixed 10',
  }),
]);

const SPEC_BY_ID = new Map(INDICATOR_SPECS.map((spec) => [spec.id, spec]));

/** Maximum contribution per indicator, keyed by indicator id. */
export const INDICATOR_WEIGHTS = Object.freeze(
  Object.fromEntries(INDICATOR_SPECS.map((spec) => [spec.id, spec.maxWeight])),
);

export const MAX_RISK_SCORE = 100;

/** Severity bands over the 0..100 risk score scale. */
export const SEVERITY_BANDS = Object.freeze({ low: 0, medium: 40, high: 80 });

/**
 * Compute the weight of one indicator from its evidence.
 *
 * `evidence` accepts `count` (occurrence count), `distinct` (distinct
 * promotional terms, used for the promotional-terms formula), and
 * `hasDomain` (required for obfuscated-urls). Returns 0 when the indicator's
 * trigger is not met, so callers can score all indicators uniformly.
 */
export function computeIndicatorWeight(id, evidence = {}) {
  const spec = SPEC_BY_ID.get(id);
  if (!spec) {
    throw new AuditError(`Unknown indicator: ${id}`, 'INVALID_ARGUMENT');
  }
  const count = evidence.count ?? 0;
  const distinct = evidence.distinct ?? count;
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(distinct) || distinct < 0) {
    throw new AuditError('evidence counts must be non-negative safe integers', 'INVALID_ARGUMENT');
  }
  if (count < spec.minCount) return 0;
  if (id === 'obfuscated-urls') return evidence.hasDomain ? spec.maxWeight : 0;
  if (id === 'promotional-terms') return Math.min(spec.maxWeight, 8 + distinct);
  if (id === 'guarantee-claims') return Math.min(spec.maxWeight, 5 * count);
  return spec.maxWeight;
}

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
