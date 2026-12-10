import { SIGHT_CHECKED, requireVisible } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { runCommand } from '../commands/index.ts';
import { usableSequence } from '../commands/sequences.ts';
import { configuredToday } from '../dates.ts';
import { AppError } from '../errors.ts';
import { sendEnabled } from '../mail/consent.ts';
import { SENDER_MESSAGES, viewerSender } from '../microsoft/send.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { holidaysPage } from './pages/holidays.ts';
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
    const row = requireVisible<{ sequence_id: string }>(
      context.db,
      sightOf(context.db, context.actor),
      'sequence_enrollments',
      id,
      'Enrollment',
    );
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

type Chosen = { contactIds: string[]; noContact: { companyId: string; name: string }[] };

type PickedEntry = { contact_id: string | null; company_id: string | null; name: string };

function pickedEntries(context: RouteContext, form: URLSearchParams, listId: string) {
  const { db } = context;
  if (form.get('which') === 'filtered') {
    const filters = entryFilters(new URLSearchParams(form.get('filters') ?? ''));
    return listEntries(db, listId, filters, configuredToday(), sightOf(db, context.actor));
  }
  const lookup = db.prepare(
    `SELECT ${SIGHT_CHECKED} e.contact_id, e.company_id, coalesce(c.display_name, co.legal_name) AS name
     FROM prospect_entries e LEFT JOIN contacts c ON c.id = e.contact_id
     LEFT JOIN companies co ON co.id = e.company_id WHERE e.id = ? AND e.list_id = ?`,
  );
  return form.getAll('entryId').flatMap((id) => {
    const row = lookup.get(id, listId) as PickedEntry | undefined;
    return row ? [row] : [];
  });
}

/** The people a posted form names: checked contacts, or a prospect list's selected or filtered entries. */
function chosenContacts(context: RouteContext, form: URLSearchParams): Chosen {
  const contactIds = form.getAll('contactId');
  const listId = form.get('listId');
  if (!listId) {
    return { contactIds, noContact: [] };
  }
  const list = viewableList(context.db, context.actor, listId);
  requireVisible(context.db, sightOf(context.db, context.actor), 'prospect_lists', list.id, 'List');
  const entries = pickedEntries(context, form, list.id);
  const people = entries.flatMap((entry) => (entry.contact_id ? [entry.contact_id] : []));
  const noContact = entries.flatMap((entry) =>
    entry.contact_id || !entry.company_id
      ? []
      : [{ companyId: entry.company_id, name: entry.name }],
  );
  return { contactIds: [...contactIds, ...people], noContact };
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
      noContact: chosen.noContact,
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

function holidayPost(pattern: string, command: string, spec: FieldSpec, withId: boolean): Route {
  return {
    method: 'POST',
    pattern,
    access: 'admin',
    handler: async (context) => {
      await runForm(context, command, spec, withId ? { id: context.params.id } : {});
      return redirect('/admin/holidays');
    },
  };
}

const holidayRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/admin/holidays',
    access: 'admin',
    handler: (context) => page(holidaysPage(context.db, configuredToday())),
  },
  holidayPost('/admin/holidays', 'holiday.add', { date: 'text', name: 'text' }, false),
  holidayPost('/admin/holidays/federal', 'holiday.addFederal', { year: 'int' }, false),
  holidayPost('/admin/holidays/:id/remove', 'holiday.remove', {}, true),
];

export const sequenceRoutes: Route[] = [
  ...holidayRoutes,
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
