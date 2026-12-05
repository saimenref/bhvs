/**
 * Shared error type, exit-code catalog, and strict option validation
 * for the Markdown hygiene audit toolkit.
 */

/** Exit codes promised by the CLI contract. */
export const EXIT_CODES = Object.freeze({
  OK: 0,
  INVALID_ARGUMENT: 1,
  AUDIT_FAILED: 2,
  RUNTIME_ERROR: 3,
});

export const DEFAULT_OPTIONS = Object.freeze({
  recursive: false,
  maxBytes: 1024 * 1024,
  maxDepth: 8,
  threshold: 60,
  includeHidden: false,
});

export const OPTION_BOUNDS = Object.freeze({
  maxBytes: Object.freeze({ min: 1, max: 100_000_000 }),
  maxDepth: Object.freeze({ min: 0, max: 64 }),
  threshold: Object.freeze({ min: 0, max: 100 }),
  top: Object.freeze({ min: 0, max: 100_000 }),
});

export const VALID_OPTION_KEYS = new Set(Object.keys(DEFAULT_OPTIONS));

export class AuditError extends Error {
  constructor(message, code = 'AUDIT_ERROR', cause) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AuditError';
    this.code = code;
  }
}

export function assertNonEmptyString(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AuditError(`${name} must be a non-empty string`, 'INVALID_ARGUMENT');
  }
  return value;
}

export function assertPositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AuditError(`${name} must be a positive safe integer`, 'INVALID_ARGUMENT');
  }
  return value;
}

export function assertNonNegativeInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AuditError(`${name} must be a non-negative safe integer`, 'INVALID_ARGUMENT');
  }
  return value;
}

export function assertBoolean(value, name) {
  if (typeof value !== 'boolean') {
    throw new AuditError(`${name} must be a boolean`, 'INVALID_ARGUMENT');
  }
  return value;
}

export function assertIntegerInRange(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AuditError(`${name} must be an integer between ${min} and ${max}`, 'INVALID_ARGUMENT');
  }
  return value;
}

export function assertThreshold(value, name = 'threshold') {
  return assertIntegerInRange(
    value,
    name,
    OPTION_BOUNDS.threshold.min,
    OPTION_BOUNDS.threshold.max,
  );
}

/**
 * Parse a CLI integer argument strictly: only plain decimal digits (optionally
 * signed) are accepted, so `1e3`, `0x10`, `1.5`, `Infinity`, and `12abc` are
 * rejected before conversion.
 */
export function parseIntegerArg(raw, flag, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (raw === undefined || raw === null || typeof raw !== 'string') {
    throw new AuditError(`Missing value for ${flag}`, 'INVALID_ARGUMENT');
  }
  if (!/^[+-]?\d+$/u.test(raw.trim())) {
    throw new AuditError(`Invalid value for ${flag}: ${raw}`, 'INVALID_ARGUMENT');
  }
  const value = Number(raw.trim());
  return assertIntegerInRange(value, flag, min, max);
}

/** Validate and fill defaults; rejects unknown keys to catch typos early. */
export function validateOptions(rawOptions = {}) {
  if (rawOptions === null || typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
    throw new AuditError('options must be a plain object', 'INVALID_ARGUMENT');
  }
  for (const key of Object.keys(rawOptions)) {
    if (!VALID_OPTION_KEYS.has(key)) {
      throw new AuditError(`Unknown option: ${key}`, 'UNKNOWN_OPTION');
    }
  }
  const options = { ...DEFAULT_OPTIONS, ...rawOptions };
  assertBoolean(options.recursive, 'recursive');
  assertBoolean(options.includeHidden, 'includeHidden');
  assertIntegerInRange(options.maxBytes, 'maxBytes', OPTION_BOUNDS.maxBytes.min, OPTION_BOUNDS.maxBytes.max);
  assertIntegerInRange(options.maxDepth, 'maxDepth', OPTION_BOUNDS.maxDepth.min, OPTION_BOUNDS.maxDepth.max);
  assertThreshold(options.threshold, 'threshold');
  return options;
}
