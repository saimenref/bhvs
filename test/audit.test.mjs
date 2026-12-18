import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  AuditError,
  DEFAULT_OPTIONS,
  INDICATOR_WEIGHTS,
  analyzeDocument,
  auditDirectory,
  buildSummary,
  collectMarkdownFiles,
  extractDomains,
  formatReport,
  normalizeForScan,
  parseCliArgs,
  runCli,
  severityOf,
  validateOptions,
  countMatches,
  INVISIBLE_CHAR,
} from '../scripts/audit.mjs';

const CLEAN_DOC = ['# Release notes', '', 'All systems operational.', 'No external links.', ''].join('\n');
const PROMO_DOC = [
  '# Promotional notice',
  '导师带赚 必中 包赔 上岸 首存 返利 导师带赚',
  '信誉平台：H̲F̲3̲3̲6̲.̲C̲C̲ 官网：9̲5̲H̲F̲.̲V̲I̲P̲',
  '点击开户: http://www.𝗛𝗙𝟯𝟯𝟲.𝗰𝗰',
  '[![img](https://i.postimg.cc/rFBwTqYX/666.jpg)](https://postimg.cc/Xpgbc6bQ)',
  '重复行', '重复行', '重复行', '重复行',
].join('\n');

function makeIo() {
  const chunks = { stdout: [], stderr: [] };
  return {
    chunks,
    io: {
      stdout: { write: (text) => chunks.stdout.push(text) },
      stderr: { write: (text) => chunks.stderr.push(text) },
    },
  };
}

test('validateOptions fills defaults and rejects invalid values', () => {
  assert.deepEqual(validateOptions(), DEFAULT_OPTIONS);
  assert.equal(validateOptions({ threshold: 0 }).threshold, 0);
  assert.equal(validateOptions({ threshold: 100 }).threshold, 100);
  assert.equal(validateOptions({ recursive: true }).recursive, true);

  for (const bad of [null, [], 'x', 5]) {
    assert.throws(() => validateOptions(bad), { code: 'INVALID_ARGUMENT' });
  }
  assert.throws(() => validateOptions({ threshld: 50 }), { code: 'UNKNOWN_OPTION' });
  assert.throws(() => validateOptions({ maxBytes: 0 }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => validateOptions({ maxBytes: 1.5 }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => validateOptions({ maxDepth: -1 }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => validateOptions({ threshold: 101 }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => validateOptions({ threshold: -1 }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => validateOptions({ recursive: 'yes' }), { code: 'INVALID_ARGUMENT' });
});

test('normalizeForScan folds obfuscated glyphs and strips invisible marks', () => {
  assert.throws(() => normalizeForScan(42), AuditError);
  assert.equal(normalizeForScan('H̲F̲3̲3̲6̲.̲C̲C̲'), 'HF336.CC');
  assert.equal(normalizeForScan('𝗛𝗙𝟯𝟯𝟲.𝗰𝗰'), 'HF336.cc');
  assert.equal(normalizeForScan('ＡＢＣ\u200B\uFEFF'), 'ABC');
});

test('extractDomains deduplicates, lowercases, and sorts hostnames', () => {
  assert.deepEqual(extractDomains('http://WWW.HF336.cc and 95HF.vip and HF336.CC'), ['95hf.vip', 'hf336.cc']);
  assert.deepEqual(extractDomains('no domains here'), []);
  assert.throws(() => extractDomains(null), AuditError);
});

test('countMatches handles global and non-global patterns without mutation', () => {
  const pattern = /必中/u;
  assert.equal(countMatches('必中必中', pattern), 2);
  assert.equal(pattern.global, false);
  assert.equal(countMatches('abc', /a/g), 1);
  assert.throws(() => countMatches('a', 'a'), AuditError);
});

test('severityOf classifies scores and rejects out-of-range values', () => {
  assert.equal(severityOf(0), 'low');
  assert.equal(severityOf(39), 'low');
  assert.equal(severityOf(40), 'medium');
  assert.equal(severityOf(79), 'medium');
  assert.equal(severityOf(80), 'high');
  assert.equal(severityOf(100), 'high');
  for (const bad of [-1, 101, NaN, Infinity, '50']) {
    assert.throws(() => severityOf(bad), AuditError);
  }
});

test('analyzeDocument validates inputs and guards content size', () => {
  assert.throws(() => analyzeDocument(CLEAN_DOC, ''), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => analyzeDocument(undefined), { code: 'INVALID_ARGUMENT' });
  assert.throws(
    () => analyzeDocument('x'.repeat(100), 'big.md', { maxBytes: 10 }),
    { code: 'FILE_TOO_LARGE' },
  );
});

test('analyzeDocument scores clean documents as low risk', () => {
  const result = analyzeDocument(CLEAN_DOC, 'clean.md');
  assert.equal(result.file, 'clean.md');
  assert.equal(result.riskScore, 0);
  assert.equal(result.severity, 'low');
  assert.equal(result.flagged, false);
  assert.deepEqual(result.indicators, []);
  assert.deepEqual(result.headings, ['Release notes']);
  assert.equal(result.links, 0);
});

test('analyzeDocument detects obfuscated domains and promotional indicators', () => {
  const result = analyzeDocument(PROMO_DOC, 'promo.md');
  assert.ok(result.domains.includes('hf336.cc'));
  assert.ok(result.domains.includes('95hf.vip'));
  const ids = result.indicators.map((item) => item.id);
  assert.ok(ids.includes('obfuscated-urls'));
  assert.ok(ids.includes('promotional-terms'));
  assert.ok(ids.includes('guarantee-claims'));
  assert.ok(ids.includes('external-image-links'));
  assert.ok(ids.includes('duplicate-lines'));
  assert.equal(
    result.riskScore,
    result.indicators.reduce((total, item) => total + item.weight, 0),
  );
  assert.ok(result.riskScore >= 80);
  assert.equal(result.severity, 'high');
  assert.equal(result.flagged, true);
  assert.ok(countMatches(PROMO_DOC, INVISIBLE_CHAR) > 0);
});

test('threshold option controls flagging at the exact boundary', () => {
  const doc = '导师 带赚 必中 包赔 上岸 首存 http://hf336.cc';
  const baseline = analyzeDocument(doc, 'doc.md');
  const atThreshold = analyzeDocument(doc, 'doc.md', { threshold: baseline.riskScore });
  const aboveThreshold = analyzeDocument(doc, 'doc.md', { threshold: baseline.riskScore + 1 });
  assert.equal(atThreshold.riskScore, baseline.riskScore);
  assert.equal(aboveThreshold.riskScore, baseline.riskScore);
  assert.equal(atThreshold.flagged, true);
  assert.equal(aboveThreshold.flagged, false);
});

test('buildSummary aggregates bytes, domains, severity, and indicators', () => {
  const files = [
    analyzeDocument(PROMO_DOC, 'a.md'),
    analyzeDocument(CLEAN_DOC, 'b.md'),
  ];
  const summary = buildSummary(files);
  assert.equal(summary.bySeverity.high, 1);
  assert.equal(summary.bySeverity.low, 1);
  assert.deepEqual(summary.uniqueDomains, ['95hf.vip', 'hf336.cc', 'i.postimg.cc', 'postimg.cc']);
  assert.equal(summary.indicatorCounts['obfuscated-urls'], 1);
  assert.equal(summary.totalBytes, Buffer.byteLength(PROMO_DOC) + Buffer.byteLength(CLEAN_DOC));
  assert.throws(() => buildSummary('not-array'), AuditError);
});

test('formatReport supports text, JSON, top N, and rejects invalid arguments', () => {
  const report = {
    root: '/tmp/fixture',
    scanned: 2,
    flagged: 1,
    errors: [],
    files: [
      analyzeDocument(CLEAN_DOC, 'clean.md'),
      analyzeDocument(PROMO_DOC, 'promo.md'),
    ],
  };
  report.summary = buildSummary(report.files);
  const text = formatReport(report);
  assert.match(text, /Scanned: 2 file\(s\), flagged: 1, errors: 0/);
  assert.match(text, /\[FLAGGED\] promo\.md score=86 severity=high/);
  assert.ok(text.indexOf('promo.md') < text.indexOf('clean.md'), 'highest risk should sort first');

  const topOne = formatReport(report, 'text', { top: 1 });
  assert.match(topOne, /promo\.md/);
  assert.doesNotMatch(topOne, /clean\.md/);

  const json = JSON.parse(formatReport(report, 'json'));
  assert.equal(json.scanned, 2);
  assert.equal(json.files.length, 2);
  assert.equal(INDICATOR_WEIGHTS['obfuscated-urls'], 40);

  assert.throws(() => formatReport(report, 'xml'), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => formatReport(report, 'text', { top: -1 }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => formatReport({}, 'json'), { code: 'INVALID_ARGUMENT' });
});

test('parseCliArgs accepts flags and reports invalid input', () => {
  const args = parseCliArgs(['./docs', '--json', '-r', '--include-hidden', '--max-bytes', '4096', '--max-depth', '3', '--threshold', '20', '--top', '5', '--strict']);
  assert.equal(args.root, './docs');
  assert.equal(args.format, 'json');
  assert.equal(args.recursive, true);
  assert.equal(args.includeHidden, true);
  assert.equal(args.maxBytes, 4096);
  assert.equal(args.maxDepth, 3);
  assert.equal(args.threshold, 20);
  assert.equal(args.top, 5);
  assert.equal(args.strict, true);

  assert.throws(() => parseCliArgs('--json'), AuditError);
  assert.throws(() => parseCliArgs(['--unknown']), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => parseCliArgs(['a', 'b']), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => parseCliArgs(['--threshold', 'oops']), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => parseCliArgs(['--max-bytes']), { code: 'INVALID_ARGUMENT' });
});

test('auditDirectory traverses safely and isolates per-file errors', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bhvs-audit-'));
  t.after(async () => rm(dir, { recursive: true, force: true }));

  await writeFile(path.join(dir, 'clean.md'), CLEAN_DOC, 'utf8');
  await writeFile(path.join(dir, 'readme.txt'), 'ignored', 'utf8');
  await writeFile(path.join(dir, '.hidden.md'), CLEAN_DOC, 'utf8');
  await mkdir(path.join(dir, 'nested', 'deep'), { recursive: true });
  await writeFile(path.join(dir, 'nested', 'promo.md'), PROMO_DOC, 'utf8');
  await writeFile(path.join(dir, 'nested', 'deep', 'huge.md'), 'x'.repeat(50), 'utf8');

  const flat = await auditDirectory(dir);
  assert.equal(flat.scanned, 1);
  assert.equal(flat.flagged, 0);

  const withHidden = await collectMarkdownFiles(dir, { includeHidden: true });
  assert.equal(withHidden.length, 2);

  const recursive = await auditDirectory(dir, { recursive: true, maxBytes: 20, includeHidden: true });
  assert.equal(recursive.scanned, 4);
  assert.equal(recursive.flagged, 1);
  assert.equal(recursive.errors.length, 1);
  assert.equal(recursive.errors[0].code, 'FILE_TOO_LARGE');
  assert.match(recursive.errors[0].file, /huge\.md$/);

  const depthLimited = await auditDirectory(dir, { recursive: true, maxDepth: 1 });
  assert.equal(depthLimited.files.some((f) => f.file.includes('deep')), false);

  await assert.rejects(() => auditDirectory(path.join(dir, 'missing')), { code: 'NOT_FOUND' });
  await assert.rejects(() => auditDirectory(path.join(dir, 'clean.md')), { code: 'NOT_FOUND' });
});

test('runCli handles help, text, JSON, strict mode, and error exit codes', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bhvs-cli-'));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'clean.md'), CLEAN_DOC, 'utf8');
  await writeFile(path.join(dir, 'promo.md'), PROMO_DOC, 'utf8');

  const help = makeIo();
  assert.equal(await runCli(['--help'], help.io), 0);
  assert.match(help.chunks.stdout.join(''), /Usage: node scripts\/audit\.mjs/);

  const text = makeIo();
  assert.equal(await runCli([dir], text.io), 0);
  assert.match(text.chunks.stdout.join(''), /flagged: 1/);

  const json = makeIo();
  assert.equal(await runCli([dir, '--json'], json.io), 0);
  assert.equal(JSON.parse(json.chunks.stdout.join('')).files.length, 2);

  const strict = makeIo();
  assert.equal(await runCli([dir, '--strict'], strict.io), 2);

  const bad = makeIo();
  assert.equal(await runCli([path.join(dir, 'nope')], bad.io), 1);
  assert.match(bad.chunks.stderr.join(''), /audit error \[NOT_FOUND\]/);
});
