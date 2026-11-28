/**
 * Core analysis pipeline: normalize a document, run detection rules, and
 * produce deterministic, bounded findings with line/column positions.
 */

import { AnalysisError, ValidationError } from './errors.ts';
import { validateRules, type CompiledRule, type RuleSeverity } from './rules.ts';
import { normalizeText, splitLines, validateDocument } from './validation.ts';

export interface AnalysisFinding {
  readonly ruleId: string;
  readonly severity: RuleSeverity;
  readonly line: number;
  readonly column: number;
  readonly match: string;
  readonly normalized: string;
}

export interface DocumentAnalysis {
  readonly id: string;
  readonly lineCount: number;
  readonly characterCount: number;
  readonly normalizedLength: number;
  readonly findings: readonly AnalysisFinding[];
  readonly countsByRule: Readonly<Record<string, number>>;
  readonly countsBySeverity: Readonly<Record<RuleSeverity, number>>;
  /** Deterministic risk score in [0, 100]. */
  readonly score: number;
}

export interface AnalyzeOptions {
  readonly maxLength?: number;
  readonly rules?: readonly unknown[];
  /** Maximum findings retained per document; prevents unbounded memory use. */
  readonly maxFindings?: number;
}

const DEFAULT_MAX_FINDINGS = 500;
const SEVERITY_WEIGHT: Readonly<Record<RuleSeverity, number>> = {
  low: 1,
  medium: 3,
  high: 6,
};

function createSeverityCounts(): Record<RuleSeverity, number> {
  return { low: 0, medium: 0, high: 0 };
}

/**
 * Convert an absolute UTF-16 offset into a 1-based line/column pair.
 * Uses binary search over precomputed line starts for O(log n) lookups.
 */
function offsetToPosition(lineStarts: readonly number[], offset: number): { line: number; column: number } {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (lineStarts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: offset - lineStarts[low] + 1 };
}

function computeLineStarts(lines: readonly string[]): number[] {
  const starts: number[] = [0];
  let offset = 0;
  for (let i = 0; i < lines.length - 1; i += 1) {
    offset += lines[i].length + 1; // '\n' after CRLF/CR normalization
    starts.push(offset);
  }
  return starts;
}

function computeScore(counts: Record<RuleSeverity, number>, rules: readonly CompiledRule[]): number {
  const weights = rules.reduce(
    (acc, rule) => acc + SEVERITY_WEIGHT[rule.severity],
    0,
  );
  if (weights === 0) return 0;
  const raw = counts.low + counts.medium * 3 + counts.high * 6;
  // Smooth saturation so a single repeated token cannot exceed 100 and
  // distinct rule categories still dominate the score.
  const distinct = Object.values(counts).filter((n) => n > 0).length;
  const ratio = raw / (weights * 4);
  const score = Math.round((1 - Math.exp(-ratio)) * 90 + Math.min(distinct, 6) * 1.5);
  return Math.max(0, Math.min(100, score));
}

/** Analyze one untrusted document object. */
export function analyzeDocument(
  input: unknown,
  options: AnalyzeOptions = {},
): DocumentAnalysis {
  const { id, content } = validateDocument(input, { maxLength: options.maxLength });
  let rules: readonly CompiledRule[];
  let maxFindings: number;
  try {
    rules = validateRules(options.rules);
    if (options.maxFindings !== undefined && (
      typeof options.maxFindings !== 'number' ||
      !Number.isInteger(options.maxFindings) ||
      options.maxFindings < 1 ||
      options.maxFindings > 10_000
    )) {
      throw new ValidationError('maxFindings', 'maxFindings must be an integer between 1 and 10000');
    }
    maxFindings = options.maxFindings ?? DEFAULT_MAX_FINDINGS;
    splitLines(content);
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw error;
  }

  try {
    // Normalize line endings first so offsets match computeLineStarts.
    const normalized = normalizeText(content.replace(/\r\n|\r/g, '\n'));
    const lines = splitLines(normalized);
    const lineStarts = computeLineStarts(lines);
    const countsByRule: Record<string, number> = {};
    const countsBySeverity = createSeverityCounts();
    const findings: AnalysisFinding[] = [];
    let truncated = false;

    for (const rule of rules) {
      const regex = new RegExp(rule.regex.source, rule.regex.flags);
      let match: RegExpExecArray | null;
      while ((match = regex.exec(normalized)) !== null) {
        const matched = match[0];
        if (matched.length === 0) {
          regex.lastIndex += 1;
          if (regex.lastIndex > normalized.length) break;
          continue;
        }
        countsByRule[rule.id] = (countsByRule[rule.id] ?? 0) + 1;
        countsBySeverity[rule.severity] += 1;
        if (findings.length < maxFindings) {
          const { line, column } = offsetToPosition(lineStarts, match.index);
          findings.push({
            ruleId: rule.id,
            severity: rule.severity,
            line,
            column,
            match: matched.slice(0, 200),
            normalized: lines[line - 1].trim().slice(0, 200),
          });
        } else {
          truncated = true;
        }
      }
    }

    findings.sort((a, b) =>
      a.line - b.line || a.column - b.column || a.ruleId.localeCompare(b.ruleId),
    );

    return {
      id,
      lineCount: lines.length,
      characterCount: content.length,
      normalizedLength: normalized.length,
      findings,
      countsByRule,
      countsBySeverity,
      score: computeScore(countsBySeverity, rules),
      ...(truncated ? { truncated: true } : {}),
    } as DocumentAnalysis;
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new AnalysisError(`failed to analyze document "${id}"`, error);
  }
}
