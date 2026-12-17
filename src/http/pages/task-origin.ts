import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, dealPath, eventPath, loanPath } from '../paths.ts';
import { longDate } from './record-layout.ts';

type Origin = { label: string; href: string };

/** The prospect list whose entry this task follows up, when the viewer can see that list. */
function prospectOrigin(db: DatabaseSync, sight: Sight, taskId: string): Origin | undefined {
  const row = db
    .prepare(
      `SELECT pl.id, pl.name FROM prospect_entries e
       JOIN prospect_lists pl ON pl.id = e.list_id AND ${visibleSql(sight, 'prospect_lists', 'pl')}
       WHERE e.follow_up_task_id = ? ORDER BY e.id LIMIT 1`,
    )
    .get(taskId) as { id: string; name: string } | undefined;
  return row
    ? { label: `Prospect list: ${row.name}`, href: `/prospecting/${encodeURIComponent(row.id)}` }
    : undefined;
}

/** A task the vendor review sweep opened carries `vendor_review:<vendor id>:<date>`. */
function vendorOrigin(db: DatabaseSync, taskId: string): Origin | undefined {
  const row = db
    .prepare(
      `SELECT v.company_id FROM tasks t ${SIGHT_CHECKED}
       JOIN vendors v ON t.system_key LIKE 'vendor_review:' || v.id || ':%'
       WHERE t.id = ?`,
    )
    .get(taskId) as { company_id: string } | undefined;
  return row ? { label: 'Vendor review', href: companyPath(row.company_id) } : undefined;
}

/** A stage task carries `stage:<deal id>:<template id>`; it links to the deal it opened on. */
function stageOrigin(db: DatabaseSync, sight: Sight, taskId: string): Origin | undefined {
  const row = db
    .prepare(
      `SELECT d.id AS deal_id, s.name AS stage_name FROM tasks t
       JOIN deals d ON d.id = t.deal_id AND ${visibleSql(sight, 'deals', 'd')}
       JOIN stage_task_templates st ON t.system_key = 'stage:' || d.id || ':' || st.id
       JOIN pipeline_stages s ON s.id = st.stage_id
       WHERE t.id = ?`,
    )
    .get(taskId) as { deal_id: string; stage_name: string } | undefined;
  return row
    ? { label: `The deal entering ${row.stage_name}`, href: dealPath(row.deal_id) }
    : undefined;
}

type OriginRow = {
  event_id: string | null;
  event_name: string | null;
  origin_key_date: string | null;
  loan_id: string | null;
  loan_number: string | null;
  company_id: string | null;
  contact_id: string | null;
};

/** A task made from an event's "Add follow-up", or a meeting logged at an event. */
function eventOrigin(row: OriginRow | undefined): Origin | undefined {
  return row?.event_id
    ? { label: `Event: ${row.event_name}`, href: eventPath(row.event_id) }
    : undefined;
}

const KEY_DATE_WORDS: Record<string, string> = {
  maturity: 'maturity',
  review: 'annual review',
  tickler: 'tickler',
  company_review: 'Relationship review',
  anniversary: 'Membership anniversary',
};

/** The loan when the viewer sees it, else the company, else the contact. */
function keyDateHref(row: OriginRow): string {
  if (row.loan_id) {
    return loanPath(row.loan_id);
  }
  return row.company_id ? companyPath(row.company_id) : contactPath(row.contact_id ?? '');
}

/** A task made from a key date's "Create task": "Key date: Loan DL-1001 maturity, Feb 6, 2027". */
function keyDateOrigin(row: OriginRow | undefined): Origin | undefined {
  const [kind = '', on = ''] = (row?.origin_key_date ?? '').split(':');
  if (!row || !on) {
    return undefined;
  }
  const words = KEY_DATE_WORDS[kind] ?? kind;
  const loan = row.loan_number ? `Loan ${row.loan_number}` : 'Loan';
  const what = row.loan_id ? `${loan} ${words}` : words;
  return { label: `Key date: ${what}, ${longDate(on)}`, href: keyDateHref(row) };
}

/** The event or key date recorded on the task; a loan it names only when the viewer sees it. */
function recordedOrigin(db: DatabaseSync, sight: Sight, taskId: string): Origin | undefined {
  const row = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} t.origin_event_id AS event_id, e.name AS event_name,
              t.origin_key_date, l.id AS loan_id, l.loan_number, t.company_id, t.contact_id
       FROM tasks t
       LEFT JOIN events e ON e.id = t.origin_event_id
       LEFT JOIN loans l ON l.id = t.loan_id AND ${visibleSql(sight, 'loans', 'l')}
       WHERE t.id = ?`,
    )
    .get(taskId) as OriginRow | undefined;
  return eventOrigin(row) ?? keyDateOrigin(row);
}

/**
 * "From: Prospect list: Brokers to reach this quarter": where a task came from, when that is
 * recorded. The caller has already loaded the task through the viewer's sight.
 */
export function originLine(db: DatabaseSync, sight: Sight, taskId: string): SafeHtml | '' {
  const origin =
    prospectOrigin(db, sight, taskId) ??
    vendorOrigin(db, taskId) ??
    stageOrigin(db, sight, taskId) ??
    recordedOrigin(db, sight, taskId);
  return origin
    ? html`<p class="task-origin">From: <a href="${origin.href}">${origin.label}</a></p>`
    : '';
}
