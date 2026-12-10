import type { DatabaseSync } from 'node:sqlite';
import { loadAccessSettings } from '../../domain/access-settings.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { checkboxField, postForm } from './widgets.ts';

export function accessSettingsPage(db: DatabaseSync): SafeHtml {
  const settings = loadAccessSettings(db);
  const form = postForm(
    '/admin/access',
    'Save',
    [
      checkboxField(
        'Analysts may read the audit report',
        'analystsReadAudit',
        settings.analystsReadAudit,
      ),
      html`<p class="muted">Who may download CSV (admins always may)</p>`,
      checkboxField('Managers', 'csvManager', settings.csvManager),
      checkboxField('Bankers', 'csvBanker', settings.csvBanker),
      checkboxField('Analysts', 'csvAnalyst', settings.csvAnalyst),
    ],
    settings.version,
  );
  return layout(
    'Access settings',
    html`${pageHeader('Access settings', 'Audit report and CSV downloads')} ${card('Access', form)}`,
  );
}
