import type { TemplateRow } from '../../commands/email-templates.ts';
import type { ContactAddress, ComposeContext } from '../email-data.ts';
import type { ComposeState, FileChoice } from '../email-state.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { hasExternalRecipient } from '../../mail/staff-domains.ts';
import { parseAddresses } from '../../mail/recipients.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb } from './record-layout.ts';
import { FieldHtml, postForm, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';

export type ComposeView = {
  context: ComposeContext;
  /** The compose page's own path; the form posts here and the GET buttons reload it. */
  action: string;
  back: { label: string; href: string };
  state: ComposeState;
  templates: TemplateRow[];
  addresses: ContactAddress[];
  files: FileChoice[];
  filesNote: string;
  library: FileChoice[];
  /** The credit union's own email domains: library links open only for people on them. */
  staffDomains: string[];
  /** Cc addresses that are not contacts yet; the page offers to add them. */
  unknownCc: string[];
};

/** A field drawn from the page's own values, so a template or a link can change it on reload. */
function fixed(name: string, label: string, draw: () => SafeHtml): SafeHtml {
  return new FieldHtml(name, label, draw);
}

function addressField(label: string, name: string, value: string, view: ComposeView) {
  const listId = `addresses-${name}`;
  const options = view.addresses.map(
    (entry) => html`<option value="${entry.address}">${entry.name}</option>`,
  );
  return fixed(
    name,
    label,
    () =>
      html`<label
          >${label}
          <input
            name="${name}"
            list="${listId}"
            value="${value}"
            maxlength="2000"
            autocomplete="off"
        /></label>
        <datalist id="${listId}">${options}</datalist>`,
  );
}

function bodyField(value: string) {
  return fixed(
    'body',
    'Message',
    () =>
      html`<label
        >Message
        <textarea class="compose-body" name="body" rows="14" maxlength="20000" required>
${value}</textarea>
      </label>`,
  );
}

function reloadButton(view: ComposeView, find: string, label: string): SafeHtml {
  return html`<button
    type="submit"
    class="small"
    formmethod="get"
    formaction="${view.action}"
    formnovalidate
    name="_find"
    value="${find}"
  >
    ${label}
  </button>`;
}

function templateRow(view: ComposeView): SafeHtml {
  const options: Option[] = view.templates.map(
    (row) => [row.id, row.scope === 'personal' ? `${row.name} (mine)` : row.name] as const,
  );
  return html`<div class="compose-tools">
    ${selectField('Template', 'template', options, view.state.templateId, 'No template')}
    ${reloadButton(view, 'template', 'Apply template')}
  </div>`;
}

function fileRow(view: ComposeView): SafeHtml {
  const none = html``;
  if (view.files.length === 0) {
    return view.filesNote ? html`<p class="muted">${view.filesNote}.</p>` : none;
  }
  const options: Option[] = view.files.map((file) => [file.id, file.label] as const);
  return html`<div class="compose-tools">
      ${selectField('OneDrive file', 'file', options, view.state.fileId, 'Choose a file')}
      ${reloadButton(view, 'file', 'Insert OneDrive link')}
    </div>
    <p class="muted">
      The link opens only for people who already have access to the file in OneDrive.
    </p>
    ${shareRow(view, options)}`;
}

/** Makes a link that only the people in To can open, and puts it in the message. */
function shareRow(view: ComposeView, options: Option[]): SafeHtml {
  return html`<div class="compose-tools">
      ${selectField('Share a file with the recipients', 'shareFile', options, '', 'Choose a file')}
      <button type="submit" class="small" name="_share" value="1" formnovalidate>
        Share with the recipients
      </button>
    </div>
    <p class="muted">
      Only the people in To can open the shared link, and they can only view the file.
    </p>`;
}

function ccContactRow(view: ComposeView): SafeHtml {
  if (view.unknownCc.length === 0) {
    return html``;
  }
  const who = view.unknownCc.join(', ');
  return html`<div class="compose-tools">
    <button type="submit" name="addCcContacts" value="1">Add as contact and send</button>
    <p class="muted">
      ${who} is not a contact yet. This adds them as a contact on the company of this record.
    </p>
  </div>`;
}

function libraryRow(view: ComposeView): SafeHtml {
  if (view.library.length === 0) {
    return html``;
  }
  const { to, cc } = view.state;
  if (hasExternalRecipient(parseAddresses(`${to},${cc}`), view.staffDomains)) {
    return html`<p class="muted">
      Library links are not offered because a recipient is outside the credit union and could not
      open them.
    </p>`;
  }
  const options: Option[] = view.library.map((file) => [file.id, file.label] as const);
  return html`<div class="compose-tools">
      ${selectField('Team library file', 'library', options, view.state.libraryId, 'Choose a file')}
      ${reloadButton(view, 'library', 'Insert library link')}
    </div>
    <p class="muted">A link only: the file is never attached. Only colleagues can open it.</p>`;
}

function warningList(warnings: string[]): SafeHtml {
  if (warnings.length === 0) {
    return html``;
  }
  const items = warnings.map((warning) => html`<li>${warning}</li>`);
  return html`<ul class="compose-warnings" role="status">
    ${items}
  </ul>`;
}

/** The compose page: addresses, template, subject, message, OneDrive link and Send. */
export function composePage(view: ComposeView): SafeHtml {
  const { state, context } = view;
  const fields = [
    templateRow(view),
    addressField('To', 'to', state.to, view),
    addressField('Cc', 'cc', state.cc, view),
    fixed(
      'subject',
      'Subject',
      () =>
        html`<label
          >Subject <input name="subject" value="${state.subject}" maxlength="500" required
        /></label>`,
    ),
    bodyField(state.body),
    fileRow(view),
    libraryRow(view),
    ccContactRow(view),
    warningList(state.warnings),
  ];
  const form = postForm(view.action, 'Send', fields, undefined, { variant: 'primary' });
  const note = html`<p class="muted">
    Sent from your own Outlook mailbox to contacts only, and logged on the timeline. Mail with
    account, routing or Social Security numbers is never sent.
  </p>`;
  return html`<header class="record-header">
      ${breadcrumb(view.back.label, view.back.href, context.label)}
      ${pageHeader('New email', context.label)}
    </header>
    ${card(
      'Compose',
      html`${note}
        <div class="compose">${form}</div>`,
    )}`;
}

/** Why the page cannot send, with a way to fix it. */
export function composeBlocked(view: Pick<ComposeView, 'context' | 'back'>, why: string): SafeHtml {
  return html`<header class="record-header">
      ${breadcrumb(view.back.label, view.back.href, view.context.label)}
      ${pageHeader('New email', view.context.label)}
    </header>
    ${card(
      'Compose',
      html`<p>${why}.</p>
        <p><a href="/me/outlook">Go to your Outlook connection</a></p>`,
    )}`;
}
