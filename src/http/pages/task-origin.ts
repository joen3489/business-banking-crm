import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';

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

/**
 * "From: Prospect list: Brokers to reach this quarter": where a task came from, when that is
 * recorded. The caller has already loaded the task through the viewer's sight.
 */
export function originLine(db: DatabaseSync, sight: Sight, taskId: string): SafeHtml | '' {
  const origin =
    prospectOrigin(db, sight, taskId) ?? vendorOrigin(db, taskId) ?? stageOrigin(db, sight, taskId);
  return origin
    ? html`<p class="task-origin">From: <a href="${origin.href}">${origin.label}</a></p>`
    : '';
}
