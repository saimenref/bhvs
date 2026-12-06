/**
 * Aggregation and rendering of audit results (text and JSON).
 */

import { AuditError, OPTION_BOUNDS, assertIntegerInRange } from './errors.mjs';

/** Aggregate corpus-wide statistics from analyzed documents. */
export function buildSummary(files = []) {
  if (!Array.isArray(files)) {
    throw new AuditError('files must be an array', 'INVALID_ARGUMENT');
  }
  const domains = new Set();
  const indicatorCounts = Object.create(null);
  const bySeverity = { high: 0, medium: 0, low: 0 };
  let totalBytes = 0;

  for (const file of files) {
    totalBytes += file.bytes ?? 0;
    if (file.severity in bySeverity) bySeverity[file.severity] += 1;
    for (const domain of file.domains ?? []) domains.add(domain);
    for (const indicator of file.indicators ?? []) {
      indicatorCounts[indicator.id] = (indicatorCounts[indicator.id] ?? 0) + 1;
    }
  }

  return {
    totalBytes,
    uniqueDomains: [...domains].sort((a, b) => a.localeCompare(b, 'en')),
    bySeverity,
    indicatorCounts,
  };
}

/**
 * Parse a report option bag strictly, rejecting unknown keys and invalid bounds.
 */
export function validateReportOptions(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new AuditError('report options must be a plain object', 'INVALID_ARGUMENT');
  }
  for (const key of Object.keys(options)) {
    if (key !== 'top') {
      throw new AuditError(`Unknown report option: ${key}`, 'UNKNOWN_OPTION');
    }
  }
  const top = options.top ?? 0;
  return {
    top: assertIntegerInRange(
      top,
      'top',
      OPTION_BOUNDS.top.min,
      OPTION_BOUNDS.top.max,
    ),
  };
}

/** Format an audit report; `top` limits text output to the highest-risk files. */
export function formatReport(report, format = 'text', options = {}) {
  if (format !== 'text' && format !== 'json') {
    throw new AuditError('format must be "text" or "json"', 'INVALID_ARGUMENT');
  }
  if (!report || typeof report !== 'object' || !Array.isArray(report.files)) {
    throw new AuditError('report must be an object with a files array', 'INVALID_ARGUMENT');
  }
  const top = options.top ?? 0;
  if (top !== 0) assertPositiveInteger(top, 'top');
  if (format === 'json') return `${JSON.stringify(report, null, 2)}\n`;

  const summary = report.summary ?? buildSummary(report.files);
  const lines = [
    `Root: ${report.root ?? ''}`,
    `Scanned: ${report.scanned ?? report.files.length} file(s), flagged: ${report.flagged ?? 0}, errors: ${report.errors?.length ?? 0}`,
    `Total bytes: ${summary.totalBytes}, unique domains: ${summary.uniqueDomains.length}`,
    `Severity: high=${summary.bySeverity.high} medium=${summary.bySeverity.medium} low=${summary.bySeverity.low}`,
  ];

  const ranked = [...report.files].sort(
    (a, b) => b.riskScore - a.riskScore || a.file.localeCompare(b.file, 'en'),
  );
  const shown = top > 0 ? ranked.slice(0, top) : ranked;
  for (const file of shown) {
    const status = file.flagged ? 'FLAGGED' : 'ok';
    lines.push(`  [${status}] ${file.file} score=${file.riskScore} severity=${file.severity} domains=${file.domains.length}`);
  }
  for (const err of report.errors ?? []) {
    lines.push(`  [ERROR] ${err.file} (${err.code}): ${err.message}`);
  }
  return `${lines.join('\n')}\n`;
}
