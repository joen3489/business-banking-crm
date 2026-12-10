import { runCommand } from '../commands/index.ts';
import { usableSequence } from '../commands/sequences.ts';
import { configuredToday } from '../dates.ts';
import { AppError } from '../errors.ts';
import { sendEnabled } from '../mail/consent.ts';
import { SENDER_MESSAGES, viewerSender } from '../microsoft/send.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { enrollPreviewPage } from './pages/sequence-enroll.ts';
import { entryFilters, listEntries } from './pages/prospect-data.ts';
import { viewableList } from './pages/prospect-list.ts';
import { sequencePage, sequencePath, sequencesPage } from './pages/sequences.ts';
import type { Access, Route, RouteContext } from './router.ts';

const SETTINGS: FieldSpec = {
  name: 'text',
  dailyLimit: 'int',
  windowStart: 'text',
  windowEnd: 'text',
  businessDaysOnly: 'flag',
};
const STEP: FieldSpec = { templateId: 'text', delayBusinessDays: 'int', stopOnReply: 'flag' };

function requireSending(context: RouteContext): void {
  if (!sendEnabled(context.auth)) {
    throw new AppError(404, 'Sending email is not turned on.');
  }
}

function post(pattern: string, handler: Route['handler'], access: Access = 'writer'): Route {
  return { method: 'POST', pattern, access, handler };
}

function sequenceAction(verb: string, command: string, spec: FieldSpec): Route {
  return post(`/sequences/:id/${verb}`, async (context) => {
    const id = context.params.id ?? '';
    await runForm(context, command, spec, { id });
    return redirect(sequencePath(id));
  });
}

function stepAction(verb: string, command: string, spec: FieldSpec): Route {
  return post(`/sequences/:id/steps/:step/${verb}`, async (context) => {
    await runForm(context, command, spec, { id: context.params.step });
    return redirect(sequencePath(context.params.id ?? ''));
  });
}

function enrollmentAction(verb: string, command: string): Route {
  return post(`/sequences/enrollments/:id/${verb}`, async (context) => {
    const id = context.params.id ?? '';
    const row = context.db
      .prepare('SELECT sequence_id FROM sequence_enrollments WHERE id = ?')
      .get(id) as { sequence_id: string } | undefined;
    if (!row) {
      throw new AppError(404, 'Enrollment not found');
    }
    const form = await readForm(context);
    const extra = verb === 'resolve' ? { sent: form.get('sent') === 'true' } : {};
    const reason = form.get('reason');
    runCommand(context.db, context.actor, {
      command,
      idempotencyKey: form.get('idempotencyKey') ?? '',
      input: { id, ...extra, ...(reason ? { reason } : {}) },
      expectedVersion: Number(form.get('expectedVersion')) || undefined,
    });
    return redirect(sequencePath(row.sequence_id));
  });
}

type Chosen = { contactIds: string[]; notes: string[] };

/** The people a posted form names: checked contacts, or a prospect list's selected or filtered entries. */
function chosenContacts(context: RouteContext, form: URLSearchParams): Chosen {
  const contactIds = form.getAll('contactId');
  const listId = form.get('listId');
  if (!listId) {
    return { contactIds, notes: [] };
  }
  const list = viewableList(context.db, context.actor, listId);
  const filtered = form.get('which') === 'filtered';
  const entries = filtered
    ? listEntries(
        context.db,
        list.id,
        entryFilters(new URLSearchParams(form.get('filters') ?? '')),
        configuredToday(),
      )
    : form.getAll('entryId').flatMap((id) => {
        const row = context.db
          .prepare(
            'SELECT contact_id, company_id FROM prospect_entries WHERE id = ? AND list_id = ?',
          )
          .get(id, list.id) as { contact_id: string | null; company_id: string | null } | undefined;
        return row ? [row] : [];
      });
  const people = entries.flatMap((entry) => (entry.contact_id ? [entry.contact_id] : []));
  const companies = entries.length - people.length;
  const notes =
    companies > 0
      ? [
          `${companies} company entries are left out: a sequence goes to a person, so add a contact.`,
        ]
      : [];
  return { contactIds: [...contactIds, ...people], notes };
}

async function previewRoute(context: RouteContext) {
  requireSending(context);
  const form = await readForm(context);
  const sequence = usableSequence(context.db, context.actor, form.get('sequenceId') ?? '');
  const sender = await viewerSender(context.db, context.auth, context.actor);
  const chosen = chosenContacts(context, form);
  return page(
    enrollPreviewPage(context.db, context.actor, {
      sequenceId: sequence.id,
      sequenceName: sequence.name,
      contactIds: chosen.contactIds,
      dealId: form.get('dealId') ?? '',
      companyId: form.get('companyId') ?? '',
      notes: chosen.notes,
      senderProblem:
        sender.status === 'ok'
          ? null
          : (SENDER_MESSAGES[sender.status] ?? 'Sending is not available'),
    }),
  );
}

async function enrollRoute(context: RouteContext) {
  requireSending(context);
  const form = await readForm(context);
  const sequenceId = form.get('sequenceId') ?? '';
  runCommand(context.db, context.actor, {
    command: 'sequence.enroll',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: {
      sequenceId,
      contactIds: form.getAll('contactId'),
      dealId: form.get('dealId'),
      companyId: form.get('companyId'),
    },
  });
  return redirect(sequencePath(sequenceId));
}

function listRoutes(base: string, scope: 'shared' | 'personal', access: Access): Route[] {
  return [
    {
      method: 'GET',
      pattern: base,
      access: scope === 'shared' ? 'manager' : 'staff',
      handler: (context) =>
        page(sequencesPage(context.db, context.actor, scope, context.actor.role !== 'analyst')),
    },
    post(
      base,
      async (context) => {
        const created = await runForm(context, 'sequence.create', SETTINGS, { scope });
        return redirect(sequencePath(created.id));
      },
      access,
    ),
  ];
}

export const sequenceRoutes: Route[] = [
  ...listRoutes('/sequences', 'personal', 'writer'),
  ...listRoutes('/admin/sequences', 'shared', 'manager'),
  post('/sequences/enroll/preview', previewRoute),
  post('/sequences/enroll', enrollRoute),
  {
    method: 'GET',
    pattern: '/sequences/:id',
    handler: (context) => {
      const row = usableSequence(context.db, context.actor, context.params.id ?? '');
      return page(
        sequencePage(context.db, context.actor, row, context.url, sendEnabled(context.auth)),
      );
    },
  },
  sequenceAction('update', 'sequence.update', SETTINGS),
  sequenceAction('archive', 'sequence.archive', {}),
  sequenceAction('restore', 'sequence.restore', {}),
  post('/sequences/:id/steps', async (context) => {
    const id = context.params.id ?? '';
    await runForm(context, 'sequenceStep.add', STEP, { sequenceId: id });
    return redirect(sequencePath(id));
  }),
  stepAction('update', 'sequenceStep.update', STEP),
  stepAction('move', 'sequenceStep.move', { direction: 'text' }),
  stepAction('remove', 'sequenceStep.remove', {}),
  enrollmentAction('stop', 'sequenceEnrollment.stop'),
  enrollmentAction('pause', 'sequenceEnrollment.pause'),
  enrollmentAction('resume', 'sequenceEnrollment.resume'),
  enrollmentAction('resolve', 'sequenceEnrollment.resolve'),
];
