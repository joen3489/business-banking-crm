import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { SCOPED } from '../src/auth/scope.ts';
import type { Route } from '../src/http/router.ts';
import type { Reply } from './sight-client.ts';
import type { TeamKey, TeamWork, World } from './sight-world.ts';

/** Whose ids fill a route's parameters: a team's own work, or ids that exist nowhere. */
export type Variant = TeamKey | 'missing';

/** An id no record has, for routes that name directory data the world does not build. */
const NOWHERE = '00000000-0000-4000-8000-0000000000ff';

function pipelineKey(db: DatabaseSync): string {
  return (db.prepare('SELECT key FROM pipelines ORDER BY rowid LIMIT 1').get() as { key: string })
    .key;
}

/** The ids a variant names: a team's own work, or fresh ids that exist nowhere. */
function idsOf(world: World, variant: Variant): TeamWork {
  if (variant !== 'missing') {
    return world.work[variant];
  }
  const entries = Object.keys(world.work.east).map((key) => [key, randomUUID()]);
  return Object.fromEntries(entries) as TeamWork;
}

/** The value for one `:name` in a route pattern, by the literal segment before it. */
function valueFor(world: World, variant: Variant, previous: string, name: string): string {
  const ids = idsOf(world, variant);
  const byPrevious: Record<string, string> = {
    companies: world.companyId,
    contacts: world.contactId,
    deals: ids.deal,
    book: ids.deal,
    loans: ids.loan,
    guarantors: ids.guarantor,
    activities: ids.activity,
    links: ids.activityLink,
    tasks: ids.task,
    prospecting: ids.list,
    entries: ids.entry,
    sequences: ids.sequence,
    enrollments: ids.enrollment,
    steps: ids.step,
    vendors: ids.engagement,
    saved: ids.report,
    boards: pipelineKey(world.db),
    log: 'note',
    static: 'styles.css',
    'custom-values': ids.deal,
  };
  if (name === 'object') {
    return 'deal';
  }
  return byPrevious[previous] ?? (variant === 'missing' ? randomUUID() : NOWHERE);
}

/** The route's path with every `:name` replaced by the id the variant calls for. */
export function fillPath(pattern: string, world: World, variant: Variant): string {
  const segments = pattern.split('/');
  return segments
    .map((segment, index) =>
      segment.startsWith(':')
        ? valueFor(world, variant, segments[index - 1] ?? '', segment.slice(1))
        : segment,
    )
    .join('/');
}

/** Form fields naming the variant's work, so a POST that reaches a handler names a record. */
export function formFields(world: World, variant: Variant): Record<string, string> {
  const ids = idsOf(world, variant);
  return {
    companyId: world.companyId,
    contactId: world.contactId,
    dealId: ids.deal,
    loanId: ids.loan,
    activityId: ids.activity,
    taskId: ids.task,
    listId: ids.list,
    sequenceId: ids.sequence,
    enrollmentId: ids.enrollment,
    object: 'deal',
    recordId: ids.deal,
    version: '1',
    title: `Probe ${randomUUID()}`,
    name: `Probe ${randomUUID()}`,
    subject: 'Probe',
    body: 'Probe',
    note: 'Probe',
    reason: 'Probe',
    kind: 'note',
    status: 'contacted',
    amount: '1000',
  };
}

export function isGet(route: Route): boolean {
  return route.method === 'GET';
}

const TOKEN = /[0-9a-f]{32,}/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** A reply with everything that differs per request (ids, tokens, counters) blanked. */
export function steady(reply: Reply): Reply {
  const blank = (text: string) =>
    text
      .replace(UUID, 'ID')
      .replace(TOKEN, 'TOKEN')
      .replace(/suggest-(\w+)-\d+/g, 'suggest-$1')
      // Log forms prefill the current minute; a crawl that spans a minute must not count that.
      .replace(/(name="occurredAt"[^>]*?value=")\d{4}-\d\d-\d\dT\d\d:\d\d"/g, '$1NOW"');
  return {
    status: reply.status,
    text: blank(reply.text),
    location: reply.location === null ? null : blank(reply.location).replace(/\?.*/, ''),
  };
}

/** Every row of every scoped table, by table and rowid, as JSON. */
export function scopedRows(db: DatabaseSync): Map<string, string> {
  const rows = new Map<string, string>();
  for (const table of Object.keys(SCOPED)) {
    for (const row of db.prepare(`SELECT rowid AS rid_, * FROM ${table}`).all()) {
      rows.set(`${table}:${row.rid_}`, JSON.stringify(row));
    }
  }
  return rows;
}
