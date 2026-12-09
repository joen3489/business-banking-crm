import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/http/app.ts';
import { signConcept } from '../src/intake/concept-signature.ts';

export const SECRET = 'current-secret-0123456789-abcdefghijkl';
export const PREVIOUS = 'previous-secret-0123456789-abcdefghijk';
export const ORIGIN = 'https://concept.example';

export type Started = { port: number; close: () => void };

export async function startApp(
  db: DatabaseSync,
  concept: { secret: string; previousSecret?: string; origin: string } | null = {
    secret: SECRET,
    previousSecret: PREVIOUS,
    origin: ORIGIN,
  },
): Promise<Started> {
  const server: Server = createApp(db, 'local', { concept: concept ?? undefined });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, close: () => server.close() };
}

export function basePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    caseId: 'case-1',
    updatedAt: '2026-12-01T10:00:00.000Z',
    track: 'financing',
    stage: 'new',
    outcome: { status: 'active' },
    contact: { firstName: 'Pat', lastName: 'Baker', email: 'pat@bakery.example' },
    business: { name: 'Baker Bakery LLC' },
    amountCents: 25_000_000,
    summary: 'Needs equipment financing.',
    transcriptExcerpt: 'Member: I need an oven.',
    roomPath: '/room/abc?access=banker',
    memoPath: '/memo/abc?access=banker',
    ...overrides,
  };
}

export type PostOptions = { secret?: string; timestamp?: number; signature?: string };

/** Posts a signed intake body and returns the status and parsed JSON. */
export async function postIntake(
  started: Started,
  body: string | Record<string, unknown>,
  options: PostOptions = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const signature = options.signature ?? signConcept(options.secret ?? SECRET, timestamp, text);
  const response = await fetch(`http://127.0.0.1:${started.port}/api/intake/concept`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-concept-timestamp': timestamp,
      'x-concept-signature': signature,
    },
    body: text,
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

export function dealByCase(db: DatabaseSync, caseId = 'case-1'): Record<string, unknown> {
  return db.prepare('SELECT * FROM deals WHERE concept_case_id = ?').get(caseId) as Record<
    string,
    unknown
  >;
}
