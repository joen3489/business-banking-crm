import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { unseenNotices } from '../notices.ts';
import type { Notice } from '../notices.ts';
import { activityPath } from './timeline.ts';
import { pill } from './layout-widgets.ts';
import { tip } from './tip.ts';
import { recencyTag } from './when.ts';

const LIMIT = 10;
const RULE =
  'Notes, calls and meetings a colleague asked you to look at. Each one leaves this list once you open it or the record it is on.';

function item(notice: Notice): SafeHtml {
  return html`<li>
    ${pill('For you', 'info')}
    <span class="attention-text"
      ><a class="attention-title" href="${notice.path}"
        >${notice.sender} mentioned you on ${notice.recordName}</a
      >
      <div class="sub">
        <a href="${activityPath(notice.activityId)}">${notice.title}</a> ·
        ${recencyTag(notice.sentAt)}
      </div></span
    >
  </li>`;
}

/** "For you (n)": the viewer's own unopened notices, newest first. Nobody else's are ever read. */
export function forYouSection(db: DatabaseSync, actor: Actor): SafeHtml | '' {
  const notices = unseenNotices(db, actor);
  if (notices.length === 0) {
    return '';
  }
  const more =
    notices.length > LIMIT
      ? html`<p class="muted">and ${notices.length - LIMIT} more, oldest last.</p>`
      : '';
  return html`<section class="card">
    <h2>${tip(`For you (${notices.length})`, RULE, 'For you')}</h2>
    <div class="card-body">
      <ul class="attention">
        ${notices.slice(0, LIMIT).map(item)}
      </ul>
      ${more}
    </div>
  </section>`;
}
