import { AppError } from '../errors.ts';

const MAX_HEADER_BYTES = 16 * 1024;
const MAX_TEXT_BYTES = 4096;
/** The closing `--` and CRLF after the last delimiter. */
const CLOSING_BYTES = 4;

export type Part = {
  name: string;
  /** Present for a file field. */
  fileName: string | null;
  /** The part's bytes, streamed. Read it to the end before asking for the next part. */
  body: AsyncGenerator<Uint8Array>;
  /** Where the body starts in the request, counted in bytes. */
  bodyOffset: number;
};

function badUpload(): AppError {
  return new AppError(400, 'The upload was not understood.');
}

/** Boundary of a `multipart/form-data` content type, or null. */
export function boundaryOf(contentType: string | undefined): string | null {
  const match = /^multipart\/form-data\s*;.*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(
    contentType ?? '',
  );
  const boundary = match?.[1] ?? match?.[2] ?? '';
  return boundary.length > 0 && boundary.length <= 200 ? boundary : null;
}

function disposition(headers: string): { name: string; fileName: string | null } {
  const line = /^content-disposition:(.*)$/im.exec(headers)?.[1] ?? '';
  const name = /[; ]name="((?:[^"\\]|\\.)*)"/i.exec(line)?.[1];
  const fileName = /[; ]filename="((?:[^"\\]|\\.)*)"/i.exec(line)?.[1];
  if (name === undefined) {
    throw badUpload();
  }
  return { name, fileName: fileName === undefined ? null : fileName.replaceAll(/\\(.)/g, '$1') };
}

/**
 * Reads a `multipart/form-data` request as a stream: a part's body is handed on chunk by chunk and
 * only a delimiter's worth of bytes is held back, so a file is never gathered in memory or on disk.
 */
export class MultipartReader {
  private buffer = Buffer.from('\r\n');
  private pulled = 0;
  private ended = false;
  private active: AsyncGenerator<Uint8Array> | null = null;
  private started = false;
  private readonly delimiter: Buffer;
  private readonly source: AsyncIterator<Uint8Array>;

  constructor(request: AsyncIterable<Uint8Array>, boundary: string) {
    this.delimiter = Buffer.from(`\r\n--${boundary}`);
    this.source = request[Symbol.asyncIterator]();
  }

  /** Bytes of the request beyond the file body: the closing delimiter. */
  get trailerBytes(): number {
    return this.delimiter.length + CLOSING_BYTES;
  }

  private consumed(): number {
    return this.pulled - this.buffer.length;
  }

  private async fill(): Promise<boolean> {
    if (this.ended) {
      return false;
    }
    const next = await this.source.next();
    if (next.done) {
      this.ended = true;
      return false;
    }
    this.pulled += next.value.length;
    this.buffer = Buffer.concat([this.buffer, next.value]);
    return true;
  }

  private take(count: number): Buffer {
    const taken = this.buffer.subarray(0, count);
    this.buffer = this.buffer.subarray(count);
    return taken;
  }

  private async *untilDelimiter(): AsyncGenerator<Uint8Array> {
    for (;;) {
      const index = this.buffer.indexOf(this.delimiter);
      if (index >= 0) {
        if (index > 0) {
          yield this.take(index);
        }
        this.take(this.delimiter.length);
        return;
      }
      const safe = this.buffer.length - (this.delimiter.length - 1);
      if (safe > 0) {
        yield this.take(safe);
      }
      if (!(await this.fill())) {
        throw badUpload();
      }
    }
  }

  private async need(count: number): Promise<void> {
    while (this.buffer.length < count) {
      if (!(await this.fill())) {
        throw badUpload();
      }
    }
  }

  private async readHeaders(): Promise<string> {
    const end = Buffer.from('\r\n\r\n');
    for (;;) {
      const index = this.buffer.indexOf(end);
      if (index >= 0) {
        return this.take(index + end.length).toString('latin1');
      }
      if (this.buffer.length > MAX_HEADER_BYTES || !(await this.fill())) {
        throw badUpload();
      }
    }
  }

  /** The next part, or null after the last one. */
  async next(): Promise<Part | null> {
    if (!this.started) {
      this.started = true;
      this.active = this.untilDelimiter();
    }
    for await (const skipped of this.active ?? []) {
      void skipped;
    }
    await this.need(2);
    const marker = this.take(2).toString('latin1');
    if (marker === '--') {
      return null;
    }
    if (marker !== '\r\n') {
      throw badUpload();
    }
    const headers = await this.readHeaders();
    const { name, fileName } = disposition(headers);
    this.active = this.untilDelimiter();
    return { name, fileName, body: this.active, bodyOffset: this.consumed() };
  }

  /** A small text field's value. */
  async text(part: Part, limit: number = MAX_TEXT_BYTES): Promise<string> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of part.body) {
      total += chunk.length;
      if (total > limit) {
        throw badUpload();
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
