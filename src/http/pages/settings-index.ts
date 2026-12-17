import type { Actor } from '../../auth/actor.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { settingsLinksFor } from '../nav.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { GLOSSARY } from './terms.ts';

type Note = { what: string; who: string };

const ADMINS = 'Admins.';
const MANAGERS_SEE = 'Managers and admins.';

/** One line on what each Settings page does, and who may use it. A test keeps this list complete. */
export const SETTING_NOTES: Record<string, Note> = {
  '/admin/users': {
    what: 'Staff, their home team and branch, and handing over a leaver’s work. Roles come from Microsoft Entra.',
    who: 'Managers for the people on their line; admins for everyone.',
  },
  '/admin/teams': {
    what: 'The team tree, walls between teams and who sits where.',
    who: ADMINS,
  },
  '/teams': { what: 'The teams on your own line and who is in them.', who: 'Managers.' },
  '/admin/branches': {
    what: 'The branch list used on companies, memberships and staff.',
    who: 'Managers see it; admins add and rename branches.',
  },
  '/admin/access': {
    what: 'Who sees the audit report, CSV downloads, and how long data is kept.',
    who: ADMINS,
  },
  '/admin/access-review': {
    what: 'Everyone with access, their role and last sign-in, signed off by a named reviewer.',
    who: ADMINS,
  },
  '/admin/audit': {
    what: 'Who changed what and when, with exports.',
    who: 'Managers for their own line; admins for everyone.',
  },
  '/admin/pipelines': {
    what: 'Pipelines, their stages, stage chances, stage rules and stage tasks.',
    who: MANAGERS_SEE,
  },
  '/admin/products': {
    what: 'The product catalog deals and loans are recorded against.',
    who: MANAGERS_SEE,
  },
  '/admin/loans': { what: 'How far ahead loan renewals show up.', who: MANAGERS_SEE },
  '/admin/concentration': {
    what: 'Board limits the concentration report measures balances against.',
    who: MANAGERS_SEE,
  },
  '/admin/relationship-tiers': {
    what: 'Relationship tiers and how often each should be contacted.',
    who: ADMINS,
  },
  '/admin/choices': {
    what: 'The options in pickers across the CRM, such as lost reasons.',
    who: ADMINS,
  },
  '/admin/custom-fields': {
    what: 'Extra fields on records, where they show and whether lists can show them.',
    who: ADMINS,
  },
  '/admin/holidays': { what: 'Dates sequences skip when they count business days.', who: ADMINS },
  '/admin/events': { what: 'Rename or archive networking events.', who: ADMINS },
  '/admin/email-templates': { what: 'Shared email templates for the team.', who: MANAGERS_SEE },
  '/admin/call-templates': {
    what: 'The questions a call report asks for each kind of call.',
    who: MANAGERS_SEE,
  },
  '/admin/sequences': { what: 'Shared outreach sequences and their steps.', who: MANAGERS_SEE },
  '/admin/library': { what: 'Where the shared Team Library lives.', who: ADMINS },
  '/admin/imports': {
    what: 'Bring in companies, contacts, deals and loans from CSV.',
    who: ADMINS,
  },
  '/admin/tableau': {
    what: 'Tableau feeds that bring balances and relationship managers in.',
    who: ADMINS,
  },
  '/admin/enrichment': { what: 'Company lookups, their limits and their log.', who: ADMINS },
  '/admin/ask-it': {
    what: 'What IT switches on outside the CRM: mail, files, keys and backups.',
    who: ADMINS,
  },
};

function settingRow(link: { href: string; label: string }): SafeHtml {
  const note = SETTING_NOTES[link.href];
  return html`<li class="setting-line">
    <a href="${link.href}">${link.label}</a>
    <span>${note?.what ?? ''}</span>
    <span class="muted">${note?.who ?? ''}</span>
  </li>`;
}

/**
 * Settings: every settings page this person may open, grouped as the menu groups them, with one
 * line on what it does and who may use it.
 */
export function settingsIndexPage(actor: Actor): SafeHtml {
  const links = settingsLinksFor(actor.role);
  const sections = [...new Set(links.map((link) => link.section))];
  const cards = sections.map((section) =>
    card(
      section,
      html`<ul class="settings-list">
        ${links.filter((link) => link.section === section).map(settingRow)}
      </ul>`,
    ),
  );
  return layout(
    'Settings',
    html`${pageHeader('Settings', 'Every settings page you may open, and who may use each.')}
    ${cards}`,
  );
}

/** Every word the CRM explains, in one alphabetical list. */
export function glossaryPage(): SafeHtml {
  const entries = Object.values(GLOSSARY)
    .map((entry) => ({ word: entry.word, text: entry.text }))
    .sort((first, second) => first.word.localeCompare(second.word));
  return layout(
    'Glossary',
    html`${pageHeader('Glossary', 'What the words and figures in the CRM mean.')}
    ${card(
      'Words',
      html`<dl class="glossary">
        ${entries.map(
          (entry) =>
            html`<dt>${entry.word}</dt>
              <dd>${entry.text}</dd>`,
        )}
      </dl>`,
    )}`,
  );
}
