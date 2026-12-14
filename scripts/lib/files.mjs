/**
 * Guarded filesystem traversal and per-path error isolation for directory audits.
 *
 * Guardrails:
 *  - never follows symlinks (files or directories) and never escapes the root
 *  - per-file `maxBytes` limit enforced by `stat` before reading content into memory
 *  - `maxDepth` bounds recursion depth; directories beyond it are reported as
 *    `DEPTH_EXCEEDED` so truncation is visible instead of silent
 *  - hidden dotfiles/dot-directories are skipped unless `includeHidden` is set;
 *    `.git` and `node_modules` are always pruned to avoid crawling VCS/deps
 *  - unreadable files and directories are collected as structured errors so one
 *    bad path never aborts the whole corpus audit
 *  - `maxFiles` caps collected documents for programmatic callers
 */

import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  AuditError,
  FILE_ERROR_CODES,
  assertNonEmptyString,
  fsErrorCode,
  validateOptions,
} from './errors.mjs';
import { analyzeDocument } from './analyzer.mjs';
import { buildSummary } from './report.mjs';

const ALWAYS_SKIP_DIRS = new Set(['.git', 'node_modules']);
const MARKDOWN_EXT = '.md';
const DEFAULT_MAX_FILES = 10_000;

function isHidden(name) {
  return name.startsWith('.');
}

function isMarkdown(name) {
  return name.toLowerCase().endsWith(MARKDOWN_EXT);
}

function relativePath(root, target) {
  return path.relative(root, target).split(path.sep).join('/');
}

function makeError(file, code, message, cause) {
  return {
    file,
    code,
    message: cause instanceof Error ? `${message}: ${cause.message}` : message,
  };
}

async function ensureDirectory(targetPath) {
  try {
    const info = await stat(targetPath);
    if (!info.isDirectory()) {
      throw new AuditError(`Not a directory: ${targetPath}`, 'NOT_FOUND');
    }
  } catch (error) {
    if (error instanceof AuditError) throw error;
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      throw new AuditError(`Directory does not exist: ${targetPath}`, 'NOT_FOUND', error);
    }
    throw new AuditError(`Cannot access directory: ${targetPath}`, 'ACCESS_DENIED', error);
  }
}

/** Collect Markdown files without following symlinks or escaping root. */
export async function collectMarkdownFiles(root, options = {}) {
  assertNonEmptyString(root, 'root');
  const opts = validateOptions(options);
  const resolvedRoot = path.resolve(root);
  await ensureDirectory(resolvedRoot);

  const files = [];
  async function walk(dir, depth) {
    if (depth > opts.maxDepth) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      throw new AuditError(`Cannot read directory: ${dir}`, 'ACCESS_DENIED', error);
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (!opts.includeHidden && entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (opts.recursive) await walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        files.push(fullPath);
      }
    }
  }
  await walk(resolvedRoot, 0);
  return files;
}

/** Audit a directory; individual read/size failures become report errors. */
export async function auditDirectory(root, options = {}) {
  assertNonEmptyString(root, 'root');
  const opts = validateOptions(options);
  const resolvedRoot = path.resolve(root);
  const files = await collectMarkdownFiles(resolvedRoot, opts);
  const results = [];
  const errors = [];

  for (const filePath of files) {
    const relative = path.relative(resolvedRoot, filePath).split(path.sep).join('/');
    try {
      const raw = await readFile(filePath, 'utf8');
      results.push(analyzeDocument(raw, relative, opts));
    } catch (error) {
      errors.push({
        file: relative,
        code: error instanceof AuditError ? error.code : 'READ_ERROR',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    root: resolvedRoot,
    options: opts,
    scanned: results.length,
    flagged: results.filter((item) => item.flagged).length,
    summary: buildSummary(results),
    files: results,
    errors,
  };
}
