import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_LIMITS,
  auditCorpus,
  auditDocument,
  extractLinks,
  formatReport,
  normalizeText,
  scanDirectory,
  validateEntry,
} from '../tools/corpus-audit.mjs';

const SAMPLE = [
  '彩票大小单双规律✅ 信誉平台：H̲F̲3̲3̲6̲.̲C̲C̲',
  '官网：9̲5̲H̲F̲.̲V̲I̲P̲ 导师带赚，两期必中',
  '<strong><h1>导师带赚，两期必中: WWW.𝟗𝟓𝐇𝐅.𝐕𝐈𝐏 点击注册即可</h1></strong>',
  '📢✅全网最有实力平台：点击开户:  http://www.𝗛𝗙𝟯𝟯𝟲.𝗰𝗰',
  '📢✅导师精准技巧带赚： 点击注册:  http://www.𝟵𝟲𝗛𝗙.𝗩𝗜𝗣',
  '[![666.jpg](https://i.postimg.cc/rFBwTqYX/666.jpg)](https://postimg.cc/Xpgbc6bQ)',
  '💰️大发金牌导师计划免费技巧，2期必中，轻松上岸💰️',
  '💰️极速快3在线实时稳定计划， 2期必中，轻松上岸💰️',
  '💰️幸运快3导师包赚包赔计划， 2期必中，轻松上岸💰️',
].join('\n');

test('normalizeText removes zero-width, combining marks, fullwidth and math alphanumerics', () => {
  assert.equal(normalizeText('H̲F̲3̲3̲6̲.̲C̲C̲'), 'hf336.cc');
  assert.equal(normalizeText('WWW.𝟗𝟓𝐇𝐅.𝐕𝐈𝐏'), 'www.95hf.vip');
  assert.equal(normalizeText('ＡＢＣ\u200B\uFEFF'), 'abc');
  assert.equal(normalizeText(''), '');
});

test('normalizeText rejects non-strings', () => {
  assert.throws(() => normalizeText(null), TypeError);
  assert.throws(() => normalizeText(42), TypeError);
});

test('validateEntry enforces filename, content and byte limits', () => {
  assert.deepEqual(validateEntry({ filename: 'a.md', content: 'hi' }), { filename: 'a.md', content: 'hi' });
  assert.throws(() => validateEntry(null), TypeError);
  assert.throws(() => validateEntry({ filename: '   ', content: 'hi' }), TypeError);
  assert.throws(() => validateEntry({ filename: 'a.md', content: 123 }), TypeError);
  assert.throws(() => validateEntry({ filename: 'a.md', content: '你好' }, 2), RangeError);
  assert.throws(() => validateEntry({ filename: 'x'.repeat(DEFAULT_LIMITS.maxFilenameLength + 1), content: '' }), RangeError);
  assert.throws(() => validateEntry({ filename: 'a.md', content: '' }, 0), RangeError);
  assert.throws(() => validateEntry({ filename: 'a.md', content: '' }, 1.5), RangeError);
});

test('extractLinks finds obfuscated domains, plain URLs, ignores image extensions', () => {
  const links = extractLinks(SAMPLE);
  assert.ok(links.urls.includes('http://www.hf336.cc'));
  assert.ok(links.urls.includes('http://www.96hf.vip'));
  assert.ok(links.urls.includes('https://i.postimg.cc/rFBwTqYX/666.jpg'));
  assert.ok(links.domains.includes('95hf.vip'));
  assert.ok(links.domains.includes('hf336.cc'));
  assert.ok(links.domains.includes('i.postimg.cc'));
  assert.ok(!links.domains.includes('666.jpg'));
  assert.ok(links.highRiskDomains.includes('95hf.vip'));
  assert.ok(links.highRiskDomains.includes('hf336.cc'));
  assert.deepEqual(links.domains, [...links.domains].sort());
});

test('extractLinks handles malformed URLs without throwing and rejects non-strings', () => {
  const links = extractLinks('http://[bad-host');
  assert.ok(links.urls.length >= 1);
  assert.throws(() => extractLinks(undefined), TypeError);
});

test('auditDocument reports risk signals on a spam-like sample', () => {
  const report = auditDocument({ filename: 'sample.md', content: SAMPLE });
  assert.equal(report.filename, 'sample.md');
  assert.equal(report.stats.images, 3);
  assert.ok(report.stats.keywordHits >= 8);
  assert.ok(report.stats.distinctKeywords >= 5);
  assert.ok(report.riskScore >= 10);
  const codes = report.issues.map((issue) => issue.code);
  assert.ok(codes.includes('HIGH_RISK_DOMAINS'));
  assert.ok(codes.includes('PROMOTIONAL_VOCABULARY'));
  assert.ok(codes.includes('IMAGE_HEAVY'));
  assert.ok(codes.includes('NO_HEADING'));
});

test('auditDocument supports info toggle and custom keywords', () => {
  const doc = { filename: 'clean.md', content: '# Clean\n\nJust documentation.\n' };
  const verbose = auditDocument(doc);
  assert.equal(verbose.riskScore, 0);
  assert.deepEqual(verbose.issues.map((i) => i.code), []);
  assert.ok(auditDocument(doc, { includeInfo: true, keywords: ['documentation'] }).stats.keywordHits === 1);

  const infoDoc = { filename: 'plain.md', content: 'No heading here, just text.' };
  assert.ok(auditDocument(infoDoc, { includeInfo: true }).issues.some((i) => i.code === 'NO_HEADING'));
  assert.ok(!auditDocument(infoDoc, { includeInfo: false }).issues.some((i) => i.code === 'NO_HEADING'));
});

test('auditDocument flags empty content, NUL bytes and malformed URLs', () => {
  const empty = auditDocument({ filename: 'empty.md', content: '   \n  ' });
  assert.ok(empty.issues.some((i) => i.code === 'EMPTY_DOCUMENT'));
  const nul = auditDocument({ filename: 'nul.md', content: 'a\0b' });
  assert.ok(nul.issues.some((i) => i.code === 'NULL_BYTES' && i.severity === 'error'));
  assert.ok(nul.riskScore >= 5);
  const bad = auditDocument({ filename: 'bad.md', content: 'ftp://example.com/file http://[broken' });
  assert.ok(bad.issues.some((i) => i.code === 'UNEXPECTED_PROTOCOL'));
  assert.ok(bad.issues.some((i) => i.code === 'MALFORMED_URL'));
});

test('auditDocument validates options', () => {
  const doc = { filename: 'a.md', content: 'text' };
  assert.throws(() => auditDocument(doc, { keywords: [''] }), TypeError);
  assert.throws(() => auditDocument(doc, { keywords: 'not-an-array' }), TypeError);
  assert.throws(() => auditDocument(doc, { includeInfo: 1 }), TypeError);
  assert.throws(() => auditDocument(doc, { maxContentBytes: -1 }), RangeError);
});

test('auditCorpus isolates invalid entries and computes summary', () => {
  const result = auditCorpus([
    { filename: 'good.md', content: SAMPLE },
    { filename: 'bad.md', content: null },
    { filename: 'clean.md', content: '# Title' },
  ]);
  assert.equal(result.summary.total, 3);
  assert.equal(result.summary.passed, 2);
  assert.equal(result.summary.failed, 1);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].filename, 'bad.md');
  assert.equal(result.summary.highRisk, 1);
  assert.ok(result.summary.warnings >= 1);
});

test('auditCorpus respects maxErrors and validates arguments', () => {
  const result = auditCorpus([{ filename: 'a', content: 1 }, { filename: 'b', content: 2 }], { maxErrors: 1 });
  assert.equal(result.errors.length, 1);
  assert.equal(result.summary.failed, 2);
  assert.throws(() => auditCorpus(null), TypeError);
  assert.throws(() => auditCorpus([], { maxErrors: -1 }), RangeError);
});

test('formatReport renders summary, flagged documents and errors', () => {
  const report = auditCorpus([{ filename: 'a.md', content: SAMPLE }, { filename: 'b.md', content: null }]);
  const text = formatReport({ directory: '/tmp/docs', ...report });
  assert.match(text, /Directory: \/tmp\/docs/);
  assert.match(text, /Documents: 2/);
  assert.match(text, /- a\.md: score=/);
  assert.match(text, /! b\.md:/);
});

test('scanDirectory reads markdown files, sorts them and reports read errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'corpus-audit-'));
  try {
    await writeFile(join(dir, 'b.md'), SAMPLE, 'utf8');
    await writeFile(join(dir, 'a.md'), '# Title\n', 'utf8');
    await writeFile(join(dir, 'notes.txt'), 'ignored', 'utf8');

    const report = await scanDirectory(dir, { includeInfo: false });
    assert.equal(report.summary.total, 2);
    assert.deepEqual(report.documents.map((doc) => doc.filename), ['a.md', 'b.md']);
    assert.equal(report.summary.failed, 0);

    const limited = await scanDirectory(dir, { maxFiles: 1 });
    assert.equal(limited.summary.total, 1);
    assert.equal(limited.documents[0].filename, 'a.md');

    await assert.rejects(() => scanDirectory(join(dir, 'a.md')), TypeError);
    await assert.rejects(() => scanDirectory(join(dir, 'missing')), Error);
    await assert.rejects(() => scanDirectory(''), TypeError);
    await assert.rejects(() => scanDirectory(dir, { maxFiles: 0 }), RangeError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
