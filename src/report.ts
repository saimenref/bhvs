/**
 * Aggregation and serialization for document analyses.
 */

import type { DocumentAnalysis } from './analyzer.ts';
import { ValidationError } from './errors.ts';
import { assertPlainObject } from './validation.ts';

export interface CorpusSummary {
  readonly documentCount: number;
  readonly totalFindings: number;
  readonly averageScore: number;
  readonly highestScore: number;
  readonly flaggedDocuments: number;
  readonly countsByRule: Readonly<Record<string, number>>;
  readonly documents: readonly DocumentAnalysis[];
}

export interface SummaryOptions {
  /** Score threshold at or above which a document is considered flagged. */
  readonly threshold?: number;
}

/** Summarize a collection of analyses without mutating the input. */
export function summarizeCorpus(
  analyses: readonly DocumentAnalysis[],
  options: SummaryOptions = {},
): CorpusSummary {
  if (!Array.isArray(analyses)) {
    throw new ValidationError('analyses', 'analyses must be an array');
  }
  const bag = assertPlainObject(options, 'options');
  const threshold = bag.threshold ?? 50;
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    throw new ValidationError('threshold', 'threshold must be a finite number between 0 and 100');
  }

  const countsByRule: Record<string, number> = {};
  let totalFindings = 0;
  let totalScore = 0;
  let highestScore = 0;
  let flaggedDocuments = 0;

  for (const analysis of analyses) {
    if (analysis === null || typeof analysis !== 'object' || typeof analysis.score !== 'number') {
      throw new ValidationError('analyses[]', 'each analysis must be a DocumentAnalysis object');
    }
    totalFindings += analysis.findings.length;
    totalScore += analysis.score;
    highestScore = Math.max(highestScore, analysis.score);
    if (analysis.score >= threshold) flaggedDocuments += 1;
    for (const [ruleId, count] of Object.entries(analysis.countsByRule)) {
      countsByRule[ruleId] = (countsByRule[ruleId] ?? 0) + count;
    }
  }

  return {
    documentCount: analyses.length,
    totalFindings,
    averageScore: analyses.length === 0 ? 0 : Math.round((totalScore / analyses.length) * 100) / 100,
    highestScore,
    flaggedDocuments,
    countsByRule,
    documents: analyses,
  };
}

/** Render a compact, machine-readable JSON report. */
export function toJsonReport(summary: CorpusSummary): string {
  return JSON.stringify(summary, null, 2);
}

/** Render a Markdown report suitable for committing alongside the corpus. */
export function toMarkdownReport(summary: CorpusSummary): string {
  const lines: string[] = [
    '# 语料检测报告',
    '',
    `- 文档总数：${summary.documentCount}`,
    `- 命中总数：${summary.totalFindings}`,
    `- 平均风险分：${summary.averageScore}`,
    `- 最高风险分：${summary.highestScore}`,
    `- 高风险文档数：${summary.flaggedDocuments}`,
    '',
    '## 按规则统计',
    '',
    '| 规则 | 命中次数 |',
    '| --- | ---: |',
  ];
  for (const [ruleId, count] of Object.entries(summary.countsByRule).sort((a, b) => b[1] - a[1])) {
    lines.push(`| ${ruleId} | ${count} |`);
  }
  lines.push('', '## 文档明细', '', '| 文档 | 风险分 | 命中数 |', '| --- | ---: | ---: |');
  for (const doc of [...summary.documents].sort((a, b) => b.score - a.score)) {
    lines.push(`| ${doc.id.replace(/\|/g, '\\|')} | ${doc.score} | ${doc.findings.length} |`);
  }
  return `${lines.join('\n')}\n`;
}
