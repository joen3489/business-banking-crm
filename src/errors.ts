export class AppError extends Error {
  readonly status: number;
  /** Machine-readable reason, e.g. `stale_version`, for callers that must not parse the message. */
  readonly code: string | undefined;

  /** Per-field validation problems: `text` is the sentence without its leading label. */
  readonly issues: ReadonlyArray<{ path: string; text: string }> | undefined;

  constructor(
    status: number,
    message: string,
    code?: string,
    issues?: ReadonlyArray<{ path: string; text: string }>,
  ) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}
