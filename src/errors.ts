/**
 * Typed error hierarchy for the corpus hygiene toolkit.
 *
 * Every error carries a stable machine-readable `code` so callers can handle
 * failures without parsing human-readable messages.
 */

export type ErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_OPTIONS'
  | 'DOCUMENT_TOO_LARGE'
  | 'DOCUMENT_READ_FAILED'
  | 'INVALID_PATTERN'
  | 'ANALYSIS_FAILED';

export class ToolkitError extends Error {
  readonly code: ErrorCode;
  readonly cause?: unknown;

  constructor(code: ErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.cause = cause;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  toJSON(): { name: string; code: ErrorCode; message: string } {
    return { name: this.name, code: this.code, message: this.message };
  }
}

export class ValidationError extends ToolkitError {
  readonly field: string;

  constructor(field: string, message: string, cause?: unknown) {
    super('INVALID_INPUT', message, cause);
    this.field = field;
  }

  override toJSON(): { name: string; code: ErrorCode; field: string; message: string } {
    return { ...super.toJSON(), field: this.field };
  }
}

export class OptionsError extends ToolkitError {
  constructor(message: string, cause?: unknown) {
    super('INVALID_OPTIONS', message, cause);
  }
}

export class DocumentReadError extends ToolkitError {
  readonly path: string;

  constructor(path: string, message: string, cause?: unknown) {
    super('DOCUMENT_READ_FAILED', message, cause);
    this.path = path;
    if (cause instanceof Error && cause.message === 'DOCUMENT_TOO_LARGE') {
      this.code = 'DOCUMENT_TOO_LARGE';
    }
  }
}

export class AnalysisError extends ToolkitError {
  constructor(message: string, cause?: unknown) {
    super('ANALYSIS_FAILED', message, cause);
  }
}
