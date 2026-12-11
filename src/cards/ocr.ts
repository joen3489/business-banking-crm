import { execFile } from 'node:child_process';

const OCR_TIMEOUT_MS = 20_000;
const OCR_MAX_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_COMMAND = 'tesseract';

export type OcrResult =
  { status: 'ok'; text: string } | { status: 'off' | 'missing' | 'timeout' | 'failed' | 'empty' };

type Env = Record<string, string | undefined>;

export function ocrEnabled(env: Env = process.env): boolean {
  return env.CRM_OCR === '1';
}

export function ocrCommand(env: Env = process.env): string {
  return env.CRM_OCR_COMMAND?.trim() || DEFAULT_COMMAND;
}

type Finished = {
  error: (Error & { code?: string | number; killed?: boolean }) | null;
  out: string;
};

function run(command: string, args: string[], timeoutMs: number, env: Env): Promise<Finished> {
  return new Promise((resolve) => {
    // execFile takes an argument list and starts no shell, so a file name is never interpreted.
    execFile(
      command,
      args,
      { timeout: timeoutMs, maxBuffer: OCR_MAX_OUTPUT_BYTES, encoding: 'utf8', env },
      (error, stdout) => resolve({ error, out: String(stdout ?? '') }),
    );
  });
}

function childEnv(env: Env): Env {
  return { PATH: env.PATH, LANG: env.LANG ?? 'C.UTF-8', OMP_THREAD_LIMIT: '1' };
}

/** Reads the text on a photo with the configured program. Never throws: every failure is a status. */
export async function readCardPhoto(
  imagePath: string,
  env: Env = process.env,
  timeoutMs: number = OCR_TIMEOUT_MS,
): Promise<OcrResult> {
  if (!ocrEnabled(env)) {
    return { status: 'off' };
  }
  const { error, out } = await run(
    ocrCommand(env),
    [imagePath, 'stdout'],
    timeoutMs,
    childEnv(env),
  );
  return outcomeOf(error, out);
}

function outcomeOf(error: Finished['error'], out: string): OcrResult {
  if (error?.code === 'ENOENT' || error?.code === 'EACCES') {
    return { status: 'missing' };
  }
  if (error) {
    return { status: error.killed === true ? 'timeout' : 'failed' };
  }
  const text = out.replaceAll('\r', '').trim();
  return text === '' ? { status: 'empty' } : { status: 'ok', text };
}

/** Why a photo could not be read, in words for the review page; null when it read. */
export function ocrMessage(result: OcrResult): string | null {
  const reason: Record<string, string> = {
    missing: 'The text reader is not installed on the server.',
    timeout: 'The text reader took too long.',
    failed: 'The text reader could not read this photo.',
    empty: 'The text reader found no text on this photo.',
  };
  return reason[result.status] ? `${reason[result.status]} Paste the card text below.` : null;
}

/** A line for the startup log: whether reading is on and the program answers `--version`. */
export async function ocrStartupLine(env: Env = process.env): Promise<string> {
  if (!ocrEnabled(env)) {
    return 'Card photo text reading (CRM_OCR) is off.';
  }
  const command = ocrCommand(env);
  const { error } = await run(command, ['--version'], 5000, childEnv(env));
  return error?.code === 'ENOENT' || error?.code === 'EACCES'
    ? `Card photo text reading is on but "${command}" was not found. Photos will ask for pasted text.`
    : `Card photo text reading is on, using "${command}".`;
}
