/**
 * Local filesystem adapter for the corpus auditor.
 * Only `.md` files are read; symlinks and non-files are skipped for safety.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AuditError } from './audit.mjs';

export async function readMarkdownCorpus(rootDir, options = {}) {
  if (typeof rootDir !== 'string' || rootDir.trim() === '') {
    throw new AuditError('INVALID_INPUT', 'rootDir must be a non-empty string');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AuditError('INVALID_INPUT', 'options must be an object');
  }
  const maxDepth = options.maxDepth === undefined ? 1 : options.maxDepth;
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0) {
    throw new AuditError('INVALID_OPTION', 'options.maxDepth must be a non-negative integer');
  }
  const maxBytes = options.maxBytes === undefined ? 1_000_000 : options.maxBytes;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new AuditError('INVALID_OPTION', 'options.maxBytes must be a positive integer');
  }

  const root = path.resolve(rootDir);
  let stat;
  try {
    stat = await fs.stat(root);
  } catch (error) {
    throw new AuditError('UNREADABLE_ROOT', `cannot access directory: ${root}`, {
      cause: error.code ?? String(error),
    });
  }
  if (!stat.isDirectory()) {
    throw new AuditError('UNREADABLE_ROOT', `root path is not a directory: ${root}`);
  }

  const documents = [];
  const errors = [];
  const visited = new Set();

  async function walk(dir, depth) {
    const realDir = await fs.realpath(dir);
    if (visited.has(realDir)) return;
    visited.add(realDir);

    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));

    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const fullPath = path.join(dir, entry.name);
      const relativePath = path.relative(root, fullPath).split(path.sep).join('/');

      let entryStat;
      try {
        entryStat = await fs.lstat(fullPath);
      } catch (error) {
        errors.push({ path: relativePath, code: 'STAT_FAILED', message: String(error) });
        continue;
      }
      if (entryStat.isSymbolicLink()) continue;

      if (entryStat.isDirectory()) {
        if (depth < maxDepth) await walk(fullPath, depth + 1);
        continue;
      }
      if (!entryStat.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
      if (entryStat.size > maxBytes) {
        errors.push({
          path: relativePath,
          code: 'CONTENT_TOO_LARGE',
          message: `file exceeds maxBytes (${entryStat.size} > ${maxBytes})`,
        });
        continue;
      }

      try {
        const content = await fs.readFile(fullPath, 'utf8');
        documents.push({ path: relativePath, content });
      } catch (error) {
        errors.push({ path: relativePath, code: 'READ_FAILED', message: String(error) });
      }
    }
  }

  await walk(root, 0);
  return { documents, errors };
}

export async function writeReportFile(filePath, content) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new AuditError('INVALID_INPUT', 'filePath must be a non-empty string');
  }
  if (typeof content !== 'string') {
    throw new AuditError('INVALID_INPUT', 'content must be a string');
  }
  await fs.mkdir(path.dirname(path.resolve(filePath)), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}
