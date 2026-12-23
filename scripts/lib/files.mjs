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
  let info;
  try {
    info = await stat(targetPath);
  } catch (error) {
    const code = fsErrorCode(error);
    throw new AuditError(
      code === FILE_ERROR_CODES.NOT_FOUND
        ? `Directory does not exist: ${targetPath}`
        : `Cannot access directory: ${targetPath}`,
      code,
      error,
    );
  }
  if (!info.isDirectory()) {
    throw new AuditError(`Not a directory: ${targetPath}`, FILE_ERROR_CODES.NOT_FOUND);
  }
}

/**
 * Collect Markdown file paths without following symlinks or escaping `root`.
 *
 * Returns `{ files, errors, truncatedByDepth }` — the `files` array is kept for
 * backwards compatibility with callers expecting a plain list, along with
 * `errors` (non-enumerable-style sibling metadata) so guardrail violations are
 * observable. `collectMarkdownFiles` resolves to the array of paths; use
 * `collectMarkdownEntries` for the full structured result.
 */
export async function collectMarkdownEntries(root, options = {}) {
  assertNonEmptyString(root, 'root');
  const opts = validateOptions(options);
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
  const resolvedRoot = path.resolve(root);
  await ensureDirectory(resolvedRoot);

  let realRoot;
  try {
    realRoot = await realpath(resolvedRoot);
  } catch (error) {
    throw new AuditError(`Cannot resolve directory: ${resolvedRoot}`, fsErrorCode(error), error);
  }

  const files = [];
  const errors = [];
  const visited = new Set([realRoot]);
  let depthLimitHit = false;

  async function walk(dir, depth, relDir) {
    if (depth > opts.maxDepth) {
      depthLimitHit = true;
      errors.push(makeError(
        relDir,
        FILE_ERROR_CODES.DEPTH_EXCEEDED,
        `Directory exceeds maxDepth (${opts.maxDepth})`,
      ));
      return;
    }

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      errors.push(makeError(
        relDir || '.',
        fsErrorCode(error),
        `Cannot read directory: ${relDir || '.'}`,
        error,
      ));
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));

    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const fullPath = path.join(dir, entry.name);

      // Re-check with lstat: dirent flags can be stale on some platforms and
      // a race may replace an entry between readdir and lstat.
      let info;
      try {
        info = await lstat(fullPath);
      } catch (error) {
        errors.push(makeError(rel, fsErrorCode(error), `Cannot stat path: ${rel}`, error));
        continue;
      }

      if (info.isSymbolicLink()) continue;
      if (!opts.includeHidden && isHidden(entry.name)) continue;
      if (entry.name === '.git' || entry.name === 'node_modules') continue;

      if (info.isDirectory()) {
        if (ALWAYS_SKIP_DIRS.has(entry.name)) continue;
        if (!opts.recursive) continue;
        if (depth >= opts.maxDepth) {
          depthLimitHit = true;
          errors.push(makeError(
            rel,
            FILE_ERROR_CODES.DEPTH_EXCEEDED,
            `Directory exceeds maxDepth (${opts.maxDepth})`,
          ));
          continue;
        }
        let realChild;
        try {
          realChild = await realpath(fullPath);
        } catch (error) {
          errors.push(makeError(rel, fsErrorCode(error), `Cannot resolve directory: ${rel}`, error));
          continue;
        }
        if (visited.has(realChild)) continue;
        visited.add(realChild);
        await walk(fullPath, depth + 1, rel);
      } else if (info.isFile() && isMarkdown(entry.name)) {
        if (info.size > opts.maxBytes) {
          errors.push(makeError(
            rel,
            FILE_ERROR_CODES.FILE_TOO_LARGE,
            `File exceeds maxBytes (${info.size} > ${opts.maxBytes})`,
          ));
          continue;
        }
        files.push(fullPath);
      }
    }
  }

  await walk(resolvedRoot, 0, '');
  if (files.length >= maxFiles) {
    errors.push(makeError(
      '.',
      FILE_ERROR_CODES.MAX_FILES_EXCEEDED,
      `Collection stopped at maxFiles (${maxFiles})`,
    ));
  }

  return { root: resolvedRoot, files, errors, depthLimitHit, options: opts };
}

/** Collect Markdown files without following symlinks or escaping root. */
export async function collectMarkdownFiles(root, options = {}) {
  const { files } = await collectMarkdownEntries(root, options);
  return files;
}

/** Audit a directory; individual read/size/permission failures become report errors. */
export async function auditDirectory(root, options = {}) {
  assertNonEmptyString(root, 'root');
  const opts = validateOptions(options);
  const collected = await collectMarkdownEntries(root, opts);
  const resolvedRoot = collected.root;
  const results = [];
  const errors = [...collected.errors];

  for (const filePath of collected.files) {
    const rel = relativePath(resolvedRoot, filePath);
    try {
      const info = await stat(filePath);
      if (!info.isFile()) {
        errors.push(makeError(rel, FILE_ERROR_CODES.ACCESS_DENIED, 'Not a regular file'));
        continue;
      }
      if (info.size > opts.maxBytes) {
        errors.push(makeError(
          rel,
          FILE_ERROR_CODES.FILE_TOO_LARGE,
          `File exceeds maxBytes (${info.size} > ${opts.maxBytes})`,
        ));
        continue;
      }
      const raw = await readFile(filePath, 'utf8');
      results.push(analyzeDocument(raw, rel, opts));
    } catch (error) {
      errors.push(makeError(
        rel,
        fsErrorCode(error),
        `Cannot read file: ${rel}`,
        error,
      ));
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
