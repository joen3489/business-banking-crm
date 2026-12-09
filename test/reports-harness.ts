import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { BANKER, freshDatabase, run } from './helpers.ts';

export type Harness = { db: DatabaseSync; server: Server; base: string };

export async function start(): Promise<Harness> {
  const db = freshDatabase();
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { db, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** A GET helper signed in as `actor`; returns the status and body text. */
export function reader(harness: Harness, actor: Actor) {
  const headers = { cookie: `crm_session=${createSession(harness.db, actor.id)}` };
  return async (path: string) => {
    const response = await fetch(`${harness.base}${path}`, { headers, redirect: 'manual' });
    return {
      status: response.status,
      text: await response.text(),
      type: response.headers.get('content-type'),
    };
  };
}

/** The rows of a CSV body, split on commas (fixtures contain no quoted commas). */
export function csvLines(text: string): string[][] {
  return text
    .trim()
    .split('\r\n')
    .map((line) => line.split(','));
}

export function makeDeal(db: DatabaseSync, name: string, extra: Record<string, unknown> = {}) {
  return run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, `${name} Co`),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name,
    requestedAmountCents: 100_000,
    ...extra,
  });
}

/** A booked loan inserted directly. */
export function addLoan(
  db: DatabaseSync,
  fields: {
    officerId?: string | null;
    maturityOn?: string | null;
    reviewOn?: string | null;
    balance?: number;
    status?: string;
    dealId?: string | null;
  },
): string {
  const id = randomUUID();
  const now = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO loans (id, borrower_company_id, deal_id, product, original_amount_cents,
       current_balance_cents, status, officer_id, maturity_on, next_review_on, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'term_loan', ?, ?, ?, ?, ?, ?, 'test', ?, ?)`,
  ).run(
    id,
    addCompany(db, `Borrower ${id.slice(0, 6)}`),
    fields.dealId ?? null,
    fields.balance ?? 100_000,
    fields.balance ?? 100_000,
    fields.status ?? 'booked',
    fields.officerId ?? null,
    fields.maturityOn ?? null,
    fields.reviewOn ?? null,
    now,
    now,
  );
  return id;
}
