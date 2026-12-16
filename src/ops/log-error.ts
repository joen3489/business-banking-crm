/**
 * What the server log keeps of an error: its name, its message cut to 200 characters, and the first
 * five stack frames. Never the whole object, whose properties can carry a request body or a token.
 */
export function errorSummary(error: unknown): string {
  if (!(error instanceof Error)) {
    return typeof error;
  }
  const frames = (error.stack ?? '')
    .split('\n')
    .filter((line) => line.trimStart().startsWith('at '))
    .slice(0, 5)
    .map((line) => line.trim());
  return [`${error.name}: ${error.message.slice(0, 200)}`, ...frames].join(' | ');
}

/** Logs an error under a label, as `errorSummary` shapes it. */
export function logError(label: string, error: unknown): void {
  console.error(label, errorSummary(error));
}
