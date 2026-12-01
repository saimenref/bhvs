/**
 * Defensive input validation and text normalization helpers.
 *
 * All exported functions are total: they never throw raw TypeError/RangeError
 * for hostile inputs (`null`, `undefined`, numbers, symbols, huge strings).
 * Instead they raise `ValidationError` or `OptionsError` with a stable code.
 */

import { OptionsError, ValidationError } from './errors.ts';

/** Hard upper bound for a single document, in UTF-16 code units. */
export const MAX_DOCUMENT_LENGTH = 2_000_000;
/** Hard upper bound for a single line, in UTF-16 code units. */
export const MAX_LINE_LENGTH = 100_000;

/** Zero-width and format characters frequently used to hide URLs. */
const INVISIBLE_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u061C]/g;
/** Unicode combining marks (diacritics) used to obfuscate domain names. */
const COMBINING_MARKS = /[\u0300-\u036F\u0483-\u0489\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]/g;
/** Mathematical alphanumeric symbols (e.g. 𝟗𝟓𝐇𝐅, 𝗛𝗙𝟯𝟯𝟲), folded by NFKC. */
const MATH_ALPHANUMERIC = /[\u{1D400}-\u{1D7FF}]/gu;

/** Guard against a caller passing a non-object / null as an options bag. */
export function assertPlainObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError(field, `${field} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

/** Require a non-empty string after trimming, with an optional length ceiling. */
export function assertNonEmptyString(
  value: unknown,
  field: string,
  maxLength = MAX_DOCUMENT_LENGTH,
): string {
  if (typeof value !== 'string') {
    throw new ValidationError(field, `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(field, `${field} must not be empty`);
  }
  if (trimmed.length > maxLength) {
    throw new ValidationError(
      field,
      `${field} exceeds maximum length of ${maxLength} characters`,
    );
  }
  return trimmed;
}

/** Validate an optional finite integer within an inclusive range. */
export function assertIntegerInRange(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new OptionsError(`${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/**
 * Canonicalize obfuscated text before pattern matching.
 *
 * Steps: Unicode NFKC normalization, removal of zero-width/format characters,
 * removal of combining marks, and mapping mathematical alphanumeric symbols
 * back to ASCII. Idempotent by construction.
 */
export function normalizeText(input: string): string {
  if (typeof input !== 'string') {
    throw new ValidationError('input', 'input must be a string');
  }
  if (input.length > MAX_DOCUMENT_LENGTH) {
    throw new ValidationError('input', 'input exceeds maximum supported length');
  }
  return input
    .normalize('NFKC')
    .replace(INVISIBLE_CHARS, '')
    .replace(COMBINING_MARKS, '')
    .replace(MATH_ALPHANUMERIC, (char) => {
      const code = char.codePointAt(0);
      if (code === undefined) return char;
      // NFKC already maps most mathematical alphanumerics; leave leftovers intact.
      const mapped = String.fromCodePoint(code).normalize('NFKC');
      return mapped.length === 1 && /[\x21-\x7E]/.test(mapped) ? mapped : char;
    });
}

/** Validate a document payload before analysis. */
export function validateDocument(
  input: unknown,
  options: { maxLength?: number } = {},
): { id: string; content: string } {
  const bag = assertPlainObject(input, 'document');
  if (typeof bag.content !== 'string') {
    throw new ValidationError('document.content', 'document.content must be a string');
  }
  const maxLength = assertIntegerInRange(
    options.maxLength,
    'maxLength',
    1,
    MAX_DOCUMENT_LENGTH,
    MAX_DOCUMENT_LENGTH,
  );
  if (bag.content.length > maxLength) {
    throw new ValidationError(
      'document.content',
      `document.content exceeds maximum length of ${maxLength} characters`,
    );
  }
  const id = bag.id === undefined ? 'untitled' : assertNonEmptyString(bag.id, 'document.id', 512);
  return { id, content: bag.content };
}

/** Split normalized content into bounded lines while preserving line numbers. */
export function splitLines(content: string): string[] {
  if (typeof content !== 'string') {
    throw new ValidationError('content', 'content must be a string');
  }
  const lines = content.split(/\r\n|\n|\r/);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].length > MAX_LINE_LENGTH) {
      throw new ValidationError(
        'content',
        `line ${i + 1} exceeds maximum length of ${MAX_LINE_LENGTH} characters`,
      );
    }
  }
  return lines;
}
