import './saved-notices.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, dealPath, loanPath, referralSourcePath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import type { RecordPanel } from './panels.ts';
import { emptyRow } from './record-layout.ts';
import { openTasksFor } from './task-data.ts';
import type { TaskTarget } from './task-data.ts';
import { quickAddForm } from './task-forms.ts';
import { TASK_HEADERS as HEADERS, taskRow } from './task-widgets.ts';
import { table } from './widgets.ts';

const PATHS: Record<TaskTarget, (id: string) => string> = {
  companyId: companyPath,
  contactId: contactPath,
  dealId: dealPath,
  loanId: loanPath,
  referralSourceId: referralSourcePath,
};

function panelFor(target: TaskTarget): RecordPanel {
  return (db: DatabaseSync, actor: Actor, recordId: string): SafeHtml => {
    const today = configuredToday();
    const tasks = openTasksFor(db, sightOf(db, actor), target, recordId);
    const priority = tasks.some((task) => task.priority !== 'normal');
    const options = { omit: target, priority, returnTo: PATHS[target](recordId) };
    const rows = tasks.map((task) => taskRow(task, actor, today, options));
    const headers = priority ? HEADERS : HEADERS.filter((header) => header !== 'Priority');
    const add = quickAddForm(target, recordId, `${PATHS[target](recordId)}?saved=task#tasks`);
    if (rows.length === 0) {
      return emptyRow('No open tasks', add);
    }
    const list = table(headers, rows, 'No open tasks.', [], [], { className: 'phone-rows' });
    return card('Open tasks', html`${list} ${add}`);
  };
}

export const companyTasksPanel = panelFor('companyId');
export const contactTasksPanel = panelFor('contactId');
export const dealTasksPanel = panelFor('dealId');
export const loanTasksPanel = panelFor('loanId');
export const referralSourceTasksPanel = panelFor('referralSourceId');
