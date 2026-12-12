import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { table } from './widgets.ts';

type Ask = { feature: string; gets: string; settings: string[]; extra: string };

/** What an admin asks IT for, one row per feature. Every change needs a restart of the CRM. */
export const ASK_IT: readonly Ask[] = [
  {
    feature: 'Tableau',
    gets: 'Relationship managers and balances from Tableau reports',
    settings: [
      'CRM_TABLEAU=1',
      'CRM_TABLEAU_URL',
      'CRM_TABLEAU_SITE',
      'CRM_TABLEAU_TOKEN_NAME',
      'CRM_TABLEAU_TOKEN_SECRET',
    ],
    extra: 'A read-only Tableau service account with a personal access token.',
  },
  {
    feature: 'Enrichment keys',
    gets: 'Apollo, RelPro and Vertical IQ lookups',
    settings: [
      'CRM_APOLLO=1 and CRM_APOLLO_API_KEY',
      'CRM_RELPRO=1, CRM_RELPRO_API_KEY and CRM_RELPRO_BASE_URL',
      'CRM_VIQ=1, CRM_VIQ_API_KEY and CRM_VIQ_BASE_URL',
    ],
    extra:
      'Optional monthly caps: CRM_APOLLO_MONTHLY_CAP, CRM_RELPRO_MONTHLY_CAP and CRM_VIQ_MONTHLY_CAP.',
  },
  {
    feature: 'Mail logging',
    gets: 'Email with known contacts logged on timelines',
    settings: ['CRM_MAIL_SYNC=1', 'CRM_MAIL_KEY'],
    extra: 'Approve Mail.Read in Entra. Bankers reconnect Outlook afterwards.',
  },
  {
    feature: 'Files',
    gets: 'OneDrive folders on deals and the deal checklist',
    settings: ['CRM_MS_FILES=1', 'CRM_MS_LIBRARY=1 for the team library'],
    extra:
      'Approve Files.ReadWrite (and Sites.Selected for the library) in Entra. Bankers reconnect Outlook.',
  },
  {
    feature: 'Calendar',
    gets: 'Meetings on timelines and on Today',
    settings: ['CRM_MS_CALENDAR=1'],
    extra: 'Approve Calendars.Read in Entra. Bankers reconnect Outlook.',
  },
  {
    feature: 'Send',
    gets: 'The Email button on records, templates and sequences',
    settings: ['CRM_MS_SEND=1'],
    extra: 'Approve Mail.Send in Entra. Bankers reconnect Outlook.',
  },
  {
    feature: 'Backups',
    gets: 'A nightly copy of the database',
    settings: ['CRM_BACKUP_DIR', 'LITESTREAM_BUCKET and its keys, or LITESTREAM_DISABLED=1'],
    extra:
      'A scheduled backup job pointing at a share that is not the CRM disk. Ask for an alert when it fails.',
  },
  {
    feature: 'Restore drill',
    gets: 'Proof once a month that a backup restores',
    settings: ['No setting. IT runs npm run restore-drill'],
    extra: 'Ask IT to send you the result each month.',
  },
];

function askRow(ask: Ask): SafeHtml {
  return html`<tr>
    <td><strong>${ask.feature}</strong></td>
    <td>${ask.gets}</td>
    <td>${ask.settings.map((setting) => html`<div><code>${setting}</code></div>`)}</td>
    <td>${ask.extra}</td>
  </tr>`;
}

/** One page an admin can forward to IT: what to set for each feature, and that it needs a restart. */
export function askItPage(): SafeHtml {
  return layout(
    'Ask IT for',
    html`${pageHeader(
      'Ask IT for',
      'These features are switched on by IT, not in the CRM. Each change needs the CRM restarted.',
    )}
    ${card(
      'Checklist',
      html`<div class="scroll-x">
        ${table(['Feature', 'What bankers get', 'Settings', 'Also needed'], ASK_IT.map(askRow), '')}
      </div>`,
    )}`,
  );
}

/** The Settings home: where an admin starts, with the Ask IT checklist one click away. */
export function settingsHomePage(): SafeHtml {
  return layout(
    'Settings',
    html`${pageHeader('Settings')}
    ${card(
      'Ask IT for',
      html`<p>
          Tableau, enrichment keys, mail, files, calendar, sending, backups and the restore drill
          are set up by IT.
        </p>
        <p><a href="/admin/ask-it">See what to ask IT for</a></p>`,
    )}`,
  );
}
