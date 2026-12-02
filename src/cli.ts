#!/usr/bin/env node
/**
 * CLI entry point for the corpus hygiene toolkit.
 *
 * Usage:
 *   node src/cli.ts scan [directory] [--format json|markdown] [--threshold 0-100] [--recursive] [--max-files N]
 *   node src/cli.ts inspect <file> [--format json|markdown]
 */

import { analyzeDocument } from './analyzer.ts';
import { loadDocument, scanDirectory } from './corpus.ts';
import { ToolkitError } from './errors.ts';
import { summarizeCorpus, toJsonReport, toMarkdownReport } from './report.ts';

interface ParsedArgs {
  readonly command: 'scan' | 'inspect';
  readonly target: string;
  readonly format: 'json' | 'markdown';
  readonly threshold: number;
  readonly recursive: boolean;
  readonly maxFiles?: number;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const [command, ...rest] = argv;
  if (command !== 'scan' && command !== 'inspect') {
    throw new Error('usage: cli.ts <scan|inspect> [target] [--format json|markdown] [--threshold 0-100] [--recursive] [--max-files N]');
  }
  let target = '.';
  let format: 'json' | 'markdown' = 'json';
  let threshold = 50;
  let recursive = false;
  let maxFiles: number | undefined;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--format') {
      const value = rest[++i];
      if (value !== 'json' && value !== 'markdown') {
        throw new Error('--format must be json or markdown');
      }
      format = value;
    } else if (arg === '--threshold') {
      const value = Number(rest[++i]);
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        throw new Error('--threshold must be a number between 0 and 100');
      }
      threshold = value;
    } else if (arg === '--max-files') {
      const value = Number(rest[++i]);
      if (!Number.isInteger(value) || value < 1 || value > 50_000) {
        throw new Error('--max-files must be an integer between 1 and 50000');
      }
      maxFiles = value;
    } else if (arg === '--recursive') {
      recursive = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option: ${arg}`);
    } else if (target === '.' || command === 'inspect') {
      target = arg;
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }
  if (command === 'inspect' && (target === '.' || rest.length === 0)) {
    throw new Error('inspect requires a file path');
  }
  return { command, target, format, threshold, recursive, maxFiles };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  try {
    const args = parseArgs(argv);
    const analyses = args.command === 'inspect'
      ? [analyzeDocument(await loadDocument(args.target))]
      : await scanDirectory(args.target, { recursive: args.recursive, maxFiles: args.maxFiles });
    const summary = summarizeCorpus(analyses, { threshold: args.threshold });
    process.stdout.write(args.format === 'json' ? toJsonReport(summary) : toMarkdownReport(summary));
    return 0;
  } catch (error) {
    const message = error instanceof ToolkitError
      ? `${error.code}: ${error.message}`
      : error instanceof Error
        ? error.message
        : String(error);
    process.stderr.write(`error: ${message}\n`);
    return 1;
  }
}

if (process.argv[1] && /cli\.(ts|mjs|js)$/.test(process.argv[1])) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
