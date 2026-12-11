/** Demo mode's runtime: the sample users, the picker's sign-in, and "Connect Outlook" without Microsoft. */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { SIGN_IN_ACTOR } from '../auth/actor.ts';
import type { Actor, AuthRuntime, Role } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import { MAIL_CONNECT_ACTOR } from '../commands/mail.ts';
import { AppError } from '../errors.ts';
import { mailAad, sealSecret } from '../mail/seal.ts';
import { syncConnection } from '../mail/sync-runner.ts';
import type { SyncDeps } from '../mail/sync-runner.ts';
import { DEMO_ENTRA, DEMO_MAIL_KEY, REFRESH_PREFIX, demoMicrosoft } from './microsoft.ts';
import { DEMO_STAFF_DOMAIN, DEMO_USERS } from './seed-data.ts';
import { demoEnrichmentRuntime } from './enrichment.ts';
import { DEMO_TABLEAU_CONFIG, demoTableau } from './tableau.ts';
import type { DemoUserKey } from './seed-data.ts';

export type DemoPerson = { id: string; name: string; role: Role; email: string };

function oidOf(key: DemoUserKey): string {
  return `demo-oid-${key}`;
}

/** Creates the sample users that do not exist yet, through the audited sign-in command. */
export function ensureDemoUsers(db: DatabaseSync): Map<DemoUserKey, Actor> {
  const found = new Map<DemoUserKey, Actor>();
  for (const demo of DEMO_USERS) {
    let row = db.prepare('SELECT id FROM users WHERE email = ?').get(demo.email) as
      { id: string } | undefined;
    row ??= runCommand(db, SIGN_IN_ACTOR, {
      command: 'user.signIn',
      idempotencyKey: randomUUID(),
      input: {
        entraOid: oidOf(demo.key),
        email: demo.email,
        displayName: demo.name,
        role: demo.role,
      },
    }) as { id: string };
    found.set(demo.key, { id: row.id, name: demo.name, role: demo.role });
  }
  return found;
}

/** The people the sign-in picker lists, in the order they are defined. */
export function demoPeople(db: DatabaseSync): DemoPerson[] {
  const lookup = db.prepare("SELECT id FROM users WHERE email = ? AND status = 'active'");
  return DEMO_USERS.flatMap((demo) => {
    const row = lookup.get(demo.email) as { id: string } | undefined;
    return row ? [{ id: row.id, name: demo.name, role: demo.role, email: demo.email }] : [];
  });
}

/** The auth runtime of demo mode: no Entra, a fake Microsoft, and a fixed key for fake tokens. */
export function demoRuntime(db: DatabaseSync, fetcher?: typeof fetch): AuthRuntime {
  ensureDemoUsers(db);
  return {
    mode: 'demo',
    entra: null,
    fetch: fetcher ?? demoMicrosoft.fetch,
    mailKey: DEMO_MAIL_KEY,
    staffDomains: [DEMO_STAFF_DOMAIN],
    tableau: { config: DEMO_TABLEAU_CONFIG, fetch: demoTableau.fetch },
    enrichment: demoEnrichmentRuntime(),
  };
}

/** What mail sync needs in demo mode: the made-up tenant and the demo fetcher. */
export function demoSyncDeps(auth: AuthRuntime): SyncDeps {
  return {
    entra: DEMO_ENTRA,
    fetch: auth.fetch ?? demoMicrosoft.fetch,
    mailKey: auth.mailKey ?? DEMO_MAIL_KEY,
    staffDomains: auth.staffDomains ?? [DEMO_STAFF_DOMAIN],
    calendar: true,
    send: true,
  };
}

type PersonRow = { email: string; entra_oid: string | null };

/** Connects the signed-in demo user's own mailbox at once and runs one sync, so results show now. */
export async function connectDemoOutlook(
  db: DatabaseSync,
  auth: AuthRuntime,
  actor: Actor,
): Promise<void> {
  const person = db.prepare('SELECT email, entra_oid FROM users WHERE id = ?').get(actor.id) as
    PersonRow | undefined;
  if (!person?.entra_oid) {
    throw new AppError(403, 'Connect your own mailbox');
  }
  const existing = db.prepare('SELECT id FROM mail_connections WHERE user_id = ?').get(actor.id) as
    { id: string } | undefined;
  const id = existing?.id ?? randomUUID();
  const refresh = `${REFRESH_PREFIX}${person.email}`;
  runCommand(db, MAIL_CONNECT_ACTOR, {
    command: 'mail.connect',
    idempotencyKey: randomUUID(),
    input: {
      id,
      userId: actor.id,
      mailbox: person.email,
      entraOid: person.entra_oid,
      sealedRefreshToken: sealSecret(refresh, DEMO_MAIL_KEY, mailAad(actor.id, id)),
    },
  });
  await syncConnection(db, id, demoSyncDeps(auth));
}
