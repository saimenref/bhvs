#!/usr/bin/env node
/**
 * CLI facade for the Markdown content hygiene audit toolkit.
 *
 * Usage: node scripts/audit.mjs [root] [options]
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AuditError,
  DEFAULT_OPTIONS,
  assertPositiveInteger,
  assertThreshold,
  validateOptions,
} from './lib/errors.mjs';
import {
  analyzeDocument,
  severityOf,
  computeIndicatorWeight,
  INDICATOR_SPECS,
  INDICATOR_WEIGHTS,
  MAX_RISK_SCORE,
  SEVERITY_BANDS,
} from './lib/analyzer.mjs';
import { auditDirectory, collectMarkdownEntries, collectMarkdownFiles } from './lib/files.mjs';
import { buildSummary, formatReport } from './lib/report.mjs';
import {
  DOMAIN_PATTERN,
  HEADING,
  IMAGE_HOST,
  INVISIBLE_CHAR,
  INVISIBLE_CHARS,
  MARKDOWN_LINK,
  MARKETING_CLAIMS,
  OBFUSCATED_ALPHABET,
  PROMOTIONAL_TERMS,
  countMatches,
  extractDomains,
  normalizeForScan,
} from './lib/text.mjs';

export {
  AuditError,
  DEFAULT_OPTIONS,
  INDICATOR_SPECS,
  INDICATOR_WEIGHTS,
  MAX_RISK_SCORE,
  SEVERITY_BANDS,
  computeIndicatorWeight,
  DOMAIN_PATTERN,
  HEADING,
  IMAGE_HOST,
  INVISIBLE_CHAR,
  INVISIBLE_CHARS,
  MARKDOWN_LINK,
  MARKETING_CLAIMS,
  OBFUSCATED_ALPHABET,
  PROMOTIONAL_TERMS,
  analyzeDocument,
  auditDirectory,
  buildSummary,
  collectMarkdownFiles,
  countMatches,
  extractDomains,
  formatReport,
  normalizeForScan,
  severityOf,
  validateOptions,
  collectMarkdownEntries,
};

const HELP_TEXT = [
  'Usage: node scripts/audit.mjs [root] [options]',
  '  --json                 Emit JSON report',
  '  -r, --recursive        Include subdirectories',
  '  --include-hidden       Include dotfiles and dot-directories',
  '  --max-bytes <n>        Maximum bytes per file (default 1048576)',
  '  --max-depth <n>        Maximum recursion depth (default 8)',
  '  --max-files <n>        Maximum files to collect (default 10000)',
  '  --threshold <0-100>    Flagging threshold (default 60)',
  '  --top <n>              Show only top N files in text report',
  '  --strict               Exit with code 2 if any file is flagged or fails to read',
  '  -h, --help             Show this help',
].join('\n') + '\n';

export function parseCliArgs(argv = []) {
  if (!Array.isArray(argv)) {
    throw new AuditError('argv must be an array', 'INVALID_ARGUMENT');
  }
  const args = {
    root: '.',
    format: 'text',
    recursive: false,
    includeHidden: false,
    maxBytes: DEFAULT_OPTIONS.maxBytes,
    maxDepth: DEFAULT_OPTIONS.maxDepth,
    maxFiles: DEFAULT_OPTIONS.maxFiles,
    threshold: DEFAULT_OPTIONS.threshold,
    top: 0,
    strict: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--json') args.format = 'json';
    else if (arg === '--recursive' || arg === '-r') args.recursive = true;
    else if (arg === '--include-hidden') args.includeHidden = true;
    else if (arg === '--strict') args.strict = true;
    else if (arg === '--max-bytes' || arg === '--max-depth' || arg === '--max-files'
      || arg === '--threshold' || arg === '--top') {
      const raw = argv[++i];
      if (raw === undefined || typeof raw !== 'string' || raw.trim() === '') {
        throw new AuditError(`Missing value for ${arg}`, 'INVALID_ARGUMENT');
      }
      const value = Number(raw);
      if (arg === '--max-bytes') args.maxBytes = assertPositiveInteger(value, arg);
      else if (arg === '--max-depth') args.maxDepth = assertPositiveInteger(value, arg);
      else if (arg === '--max-files') args.maxFiles = assertPositiveInteger(value, arg);
      else if (arg === '--top') args.top = assertPositiveInteger(value, arg);
      else args.threshold = assertThreshold(value, arg);
    } else if (arg.startsWith('-')) {
      throw new AuditError(`Unknown flag: ${arg}`, 'INVALID_ARGUMENT');
    } else if (args.root === '.') {
      args.root = arg;
    } else {
      throw new AuditError(`Unexpected positional argument: ${arg}`, 'INVALID_ARGUMENT');
    }
  }
  return args;
}

export async function runCli(
  argv = process.argv.slice(2),
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  try {
    const args = parseCliArgs(argv);
    if (args.help) {
      io.stdout.write(HELP_TEXT);
      return 0;
    }
    const report = await auditDirectory(args.root, {
      recursive: args.recursive,
      includeHidden: args.includeHidden,
      maxBytes: args.maxBytes,
      maxDepth: args.maxDepth,
      maxFiles: args.maxFiles,
      threshold: args.threshold,
    });
    io.stdout.write(formatReport(report, args.format, { top: args.top }));
    if (args.strict && (report.flagged > 0 || report.errors.length > 0)) return 2;
    return 0;
  } catch (error) {
    io.stderr.write(`audit error [${error.code ?? 'UNKNOWN'}]: ${error.message}\n`);
    return 1;
  }
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  process.exitCode = await runCli();
}
