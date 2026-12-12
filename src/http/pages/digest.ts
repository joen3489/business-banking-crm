import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SEND_HOURS } from '../../commands/digest.ts';
import { NOTHING_TODAY } from '../../digest/content.ts';
import type { Digest } from '../../digest/content.ts';
import { zoneName } from '../../domain/time-format.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { zoneNote } from './when.ts';
import { checkboxField, postForm, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';

export const DIGEST_PATH = '/me/digest';

/** Why nothing will be sent, in words a banker can act on; `null` when sending is ready. */
export type DigestStatus = { demo: boolean; problem: string | null; connectLink: boolean };

type Preference = { enabled: number; send_hour: number; monday_summary: number; version: number };

export function preferenceOf(db: DatabaseSync, actor: Actor): Preference | undefined {
  return db.prepare('SELECT * FROM digest_preferences WHERE id = ?').get(actor.id) as
    Preference | undefined;
}

function statusLine(status: DigestStatus): SafeHtml {
  if (status.demo) {
    return html`<p class="notice" role="note">Demo: digests are shown here instead of sent.</p>`;
  }
  if (status.problem === null) {
    return html`<p>Your digest is sent from your own Outlook mailbox to your own address.</p>`;
  }
  const link = status.connectLink ? html` <a href="/me/outlook">Outlook connection</a>` : '';
  return html`<p class="error" role="note">${status.problem}. Nothing is sent.${link}</p>`;
}

function hourOptions(): Option[] {
  return SEND_HOURS.map((hour) => [String(hour), `${hour} AM`]);
}

function settingsForm(actor: Actor, saved: Preference | undefined): SafeHtml {
  const leader = actor.role === 'admin' || actor.role === 'manager';
  const fields = [
    checkboxField('Email me this digest every weekday morning', 'enabled', saved?.enabled === 1),
    selectField(
      `Send it at (${zoneName()} time)`,
      'sendHour',
      hourOptions(),
      String(saved?.send_hour ?? 7),
    ),
    ...(leader
      ? [
          checkboxField(
            'Also email me the executive summary on Monday at 7 AM',
            'mondaySummary',
            saved?.monday_summary === 1,
          ),
        ]
      : []),
  ];
  return postForm(DIGEST_PATH, 'Save', fields, saved?.version);
}

function sectionBlock(section: Digest['sections'][number]): SafeHtml {
  const items = section.items.map((item) => html`<li><a href="${item.path}">${item.text}</a></li>`);
  const more = section.more > 0 ? html`<li>and ${section.more} more</li>` : '';
  return html`<h3>${section.title}</h3>
    <ul>
      ${items}${more}
    </ul>`;
}

function previewBody(digest: Digest): SafeHtml {
  if (digest.sections.length === 0) {
    return html`<p>${NOTHING_TODAY}</p>`;
  }
  return html`${digest.sections.map(sectionBlock)}`;
}

/** `/me/digest`: the setting, whether sending is ready, and what the digest holds right now. */
export function digestPage(
  actor: Actor,
  saved: Preference | undefined,
  status: DigestStatus,
  digest: Digest,
): SafeHtml {
  return layout(
    'Daily digest',
    html`${pageHeader('Daily digest', 'An email to you, once a weekday, of what needs you.')}
    ${card('Your setting', html`${statusLine(status)}${settingsForm(actor, saved)}`)}
    ${card('What it would hold now', html`${zoneNote()}${previewBody(digest)}`)}`,
  );
}
