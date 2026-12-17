import { sameSitePath } from '../auth/entra.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { AFTER_PATH, afterBackPath, afterMeetingPage } from './pages/after-meeting.ts';
import './pages/after-notice.ts';
import type { Route, RouteContext } from './router.ts';

const SAVE_SPEC: FieldSpec = {
  activityId: 'text',
  dealId: 'text',
  companyId: 'text',
  notes: 'text',
  outcome: 'text',
  callType: 'text',
  moveStage: 'flag',
  followUpWhen: 'text',
  followUpDate: 'text',
  followUpTitle: 'text',
};

const PERSON_SPEC: FieldSpec = {
  firstName: 'text',
  lastName: 'text',
  title: 'text',
  email: 'text',
  phone: 'text',
  companyRole: 'text',
  dealRole: 'text',
};

/** The "Someone new you met" fields, or null when no name was typed. */
function personOf(form: URLSearchParams): Record<string, unknown> | null {
  const value = (name: string) => (form.get(`person${name}`) ?? '').trim() || null;
  if (!value('FirstName') && !value('LastName')) {
    return null;
  }
  const person: Record<string, unknown> = { confirmDuplicate: form.has('confirmDuplicate') };
  for (const key of Object.keys(PERSON_SPEC)) {
    person[key] = value(`${key.charAt(0).toUpperCase()}${key.slice(1)}`);
  }
  return person;
}

type Saved = { id: string; due: string | null; dealId: string | null; companyId: string };

async function saveAfterMeeting(context: RouteContext) {
  const form = await readForm(context);
  const saved = (await runForm(context, 'meeting.afterSave', SAVE_SPEC, {
    person: personOf(form),
    completeTaskIds: form.getAll('completeTaskId'),
  })) as unknown as Saved;
  const back = afterBackPath(saved);
  const marks = new URLSearchParams({ saved: 'after', receipt: saved.id, back });
  if (saved.due) {
    marks.set('due', saved.due);
  }
  return redirect(`${back}?${marks.toString()}`);
}

/** A same-site path from a form field, or the fallback; never an outside address. */
function localPath(value: string | null): string {
  return sameSitePath(value);
}

async function undoAfterMeeting(context: RouteContext) {
  const form = await readForm(context);
  await runForm(context, 'meeting.afterUndo', {}, { id: context.params.id });
  const back = new URL(localPath(form.get('returnTo')), 'http://local');
  back.searchParams.set('saved', 'undone');
  return redirect(`${back.pathname}${back.search}`);
}

/** "After the meeting": the one-form sheet, its save and its undo. */
export const afterMeetingRoutes: Route[] = [
  {
    method: 'GET',
    pattern: AFTER_PATH,
    access: 'writer',
    handler: (context) => page(afterMeetingPage(context.db, context.actor, context.url)),
  },
  { method: 'POST', pattern: AFTER_PATH, access: 'writer', handler: saveAfterMeeting },
  {
    method: 'POST',
    pattern: `${AFTER_PATH}/:id/undo`,
    access: 'writer',
    handler: undoAfterMeeting,
  },
];
