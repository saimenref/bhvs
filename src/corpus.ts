/**
 * Filesystem-oriented corpus loading and scanning.
 *
 * Kept separate from pure analysis so the core pipeline remains deterministic
 * and easy to unit test without disk access.
 */

import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { analyzeDocument, type AnalyzeOptions, type DocumentAnalysis } from './analyzer.ts';
import { DocumentReadError, ValidationError } from './errors.ts';
import { MAX_DOCUMENT_LENGTH, assertNonEmptyString } from './validation.ts';

export interface LoadedDocument {
  readonly id: string;
  readonly content: string;
}

export interface ScanOptions extends AnalyzeOptions {
  /** Maximum number of files to read; guards against accidental huge scans. */
  readonly maxFiles?: number;
  /** Optional recursive directory traversal (default: false). */
  readonly recursive?: boolean;
}

/** Load a UTF-8 Markdown document with size validation. */
export async function loadDocument(
  path: unknown,
  maxLength = MAX_DOCUMENT_LENGTH,
): Promise<LoadedDocument> {
  const requested = assertNonEmptyString(path, 'path', 4096);
  if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > MAX_DOCUMENT_LENGTH) {
    throw new ValidationError('maxLength', 'maxLength must be a positive supported integer');
  }
  const absolute = resolve(requested);
  try {
    const info = await stat(absolute);
    if (!info.isFile()) {
      throw new DocumentReadError(requested, `not a regular file: ${requested}`);
    }
    if (info.size > maxLength * 4) {
      throw new DocumentReadError(requested, 'DOCUMENT_TOO_LARGE');
    }
    const content = await readFile(absolute, 'utf8');
    if (content.length > maxLength) {
      throw new DocumentReadError(requested, 'DOCUMENT_TOO_LARGE');
    }
    return { id: relative(process.cwd(), absolute).split(sep).join('/'), content };
  } catch (error) {
    if (error instanceof DocumentReadError) throw error;
    throw new DocumentReadError(requested, `failed to read ${requested}`, error);
  }
}

/** List Markdown files in a directory, optionally recursively. */
export async function listMarkdownFiles(
  directory: unknown,
  options: { recursive?: boolean; maxFiles?: number } = {},
): Promise<string[]> {
  const root = resolve(assertNonEmptyString(directory, 'directory', 4096));
  const recursive = options.recursive ?? false;
  const maxFiles = options.maxFiles ?? 5000;
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 50_000) {
    throw new ValidationError('maxFiles', 'maxFiles must be an integer between 1 and 50000');
  }

  const results: string[] = [];
  const queue: string[] = [root];
  try {
    while (queue.length > 0 && results.length < maxFiles) {
      const current = queue.shift();
      if (current === undefined) break;
      const entries = await readdir(current, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = join(current, entry.name);
        if (entry.isDirectory() && recursive) {
          queue.push(full);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          results.push(full);
          if (results.length >= maxFiles) break;
        }
      }
    }
  } catch (error) {
    throw new DocumentReadError(root, `failed to list directory ${root}`, error);
  }
  return results;
}

/** Scan every Markdown file in a directory and analyze each one. */
export async function scanDirectory(
  directory: unknown,
  options: ScanOptions = {},
): Promise<DocumentAnalysis[]> {
  const files = await listMarkdownFiles(directory, {
    recursive: options.recursive,
    maxFiles: options.maxFiles,
  });
  const analyses: DocumentAnalysis[] = [];
  for (const file of files) {
    const doc = await loadDocument(file, options.maxLength);
    analyses.push(analyzeDocument(doc, options));
  }
  return analyses;
}
