import type { DatabaseSync } from 'node:sqlite';
import { loadAccessSettings } from '../../domain/access-settings.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { retentionCard } from './retention-settings.ts';
import { checkboxField, postForm, textField } from './widgets.ts';

export function accessSettingsPage(db: DatabaseSync, now: string): SafeHtml {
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
      html`<p class="muted">
        Record views (who opened a company, contact, deal or loan) are deleted after this many days.
      </p>`,
      textField(
        'Keep record views for (days, 30 to 3650)',
        'recordViewKeepDays',
        settings.recordViewKeepDays,
        {
          type: 'number',
          max: 4,
          inputmode: 'numeric',
          required: true,
        },
      ),
    ],
    settings.version,
  );
  return layout(
    'Access settings',
    html`${pageHeader('Access settings', 'Audit report, CSV downloads and retention')}
      ${card('Access', form)} ${retentionCard(db, now)}
      <p><a href="/admin/access-review">Access review</a>: who has access, with a sign-off.</p>`,
  );
}
