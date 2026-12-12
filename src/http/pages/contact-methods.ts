import type { DatabaseSync } from 'node:sqlite';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { submittedForm } from '../form-state.ts';
import { contactPath } from '../paths.ts';
import { methodsOfContact } from './directory-data.ts';
import type { MethodRow } from './directory-data.ts';
import { methodLink } from './contact-links.ts';
import { card, pill } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import { postForm, selectField, textField } from './widgets.ts';

function pills(method: MethodRow): SafeHtml {
  return html`${method.is_primary ? pill('Primary', 'good') : ''}${
    method.bounced_at ? pill('Email bounced', 'warn') : ''
  }`;
}

function labelOf(method: MethodRow): SafeHtml | '' {
  return method.label ? html` <span class="sub">${method.label}</span>` : '';
}

/** The emails and phones as plain tap-to-use links: nothing here changes data. */
export function contactMethodsCard(db: DatabaseSync, contactId: string): SafeHtml {
  const methods = methodsOfContact(db, contactId);
  const group = (kind: string, title: string) => {
    const items = methods
      .filter((method) => method.kind === kind)
      .map(
        (method) =>
          html`<li>
            ${methodLink(method.kind, method.value)}${labelOf(method)} ${pills(method)}
          </li>`,
      );
    return items.length
      ? html`<h3>${title}</h3>
          <ul>
            ${items}
          </ul>`
      : '';
  };
  const body = html`${group('email', 'Emails')}${group('phone', 'Phones')}`;
  return card('Emails and phones', methods.length ? body : html`<p class="sub">None yet.</p>`);
}

function editableItem(contactId: string, method: MethodRow): SafeHtml {
  const base = contactPath(contactId, `/methods/${encodeURIComponent(method.id)}`);
  const makePrimary = method.is_primary
    ? ''
    : postForm(`${base}/primary`, 'Make primary', [], method.version);
  const edit = addDetails({
    id: `edit-${method.id}`,
    summary: 'Edit',
    formAction: `${base}/update`,
    body: postForm(
      `${base}/update`,
      'Save',
      [
        textField('Value', 'value', method.value, { required: true, max: 200 }),
        textField('Label', 'label', method.label, { max: 40 }),
      ],
      method.version,
    ),
  });
  const works = method.bounced_at
    ? addDetails({
        id: `works-${method.id}`,
        summary: 'Email works again',
        formAction: `${base}/email-works`,
        body: postForm(
          `${base}/email-works`,
          'Clear the bounce flag',
          [textField('Note', 'note', '', { required: true, max: 200 })],
          method.version,
        ),
      })
    : '';
  const remove = postForm(`${base}/remove`, 'Remove', [], method.version);
  return html`<li>
    ${methodLink(method.kind, method.value)}${labelOf(method)} ${pills(method)} ${makePrimary}
    ${works} ${edit} ${remove}
  </li>`;
}

function addMethodForm(contactId: string): SafeHtml {
  const action = contactPath(contactId, '/methods');
  return addDetails({
    id: 'add-method',
    summary: 'Add an email or phone',
    formAction: action,
    body: postForm(action, 'Add', [
      selectField(
        'Kind',
        'kind',
        [
          ['email', 'Email'],
          ['phone', 'Phone'],
        ],
        'email',
      ),
      textField('Value', 'value', '', { required: true, max: 200 }),
      textField('Label', 'label', '', { max: 40 }),
    ]),
  });
}

/** The forms that change a contact's emails and phones; they live inside "Edit contact". */
export function methodsEditor(db: DatabaseSync, contactId: string): SafeHtml {
  const items = methodsOfContact(db, contactId).map((method) => editableItem(contactId, method));
  return html`<h3>Emails and phones</h3>
    ${
      items.length
        ? html`<ul class="method-edit">
            ${items}
          </ul>`
        : html`<p class="sub">None yet.</p>`
    }
    ${addMethodForm(contactId)}`;
}

/** Whether one of the method forms just failed, so "Edit contact" opens around it. */
export function methodFormFailed(db: DatabaseSync, contactId: string): boolean {
  const base = contactPath(contactId, '/methods');
  const own = [
    '',
    ...methodsOfContact(db, contactId).flatMap((method) =>
      ['primary', 'update', 'remove', 'email-works'].map(
        (verb) => `/${encodeURIComponent(method.id)}/${verb}`,
      ),
    ),
  ];
  return own.some((suffix) => submittedForm(`${base}${suffix}`) !== undefined);
}
