import { configuredToday } from '../dates.ts';
import { buildDigest } from '../digest/content.ts';
import { sendEnabled } from '../mail/consent.ts';
import { SENDER_MESSAGES, viewerSender } from '../microsoft/send.ts';
import { page, redirect, runForm } from './forms.ts';
import { DIGEST_PATH, digestPage, preferenceOf } from './pages/digest.ts';
import type { DigestStatus } from './pages/digest.ts';
import type { Route, RouteContext } from './router.ts';

const READY: DigestStatus = { demo: false, problem: null, connectLink: false };

/** Whether this person's digest could be sent: sending on, and their own Outlook able to send. */
async function statusOf(context: RouteContext): Promise<DigestStatus> {
  if (context.auth.mode === 'demo') {
    return { demo: true, problem: null, connectLink: false };
  }
  if (!sendEnabled(context.auth)) {
    return {
      demo: false,
      problem: 'Sending email is turned off for the CRM. Ask your administrator to turn it on',
      connectLink: false,
    };
  }
  const sender = await viewerSender(context.db, context.auth, context.actor);
  if (sender.status === 'ok') {
    return READY;
  }
  return { demo: false, problem: SENDER_MESSAGES[sender.status] ?? null, connectLink: true };
}

async function showDigest(context: RouteContext) {
  const { db, actor } = context;
  const digest = buildDigest(db, actor, configuredToday(), new Date());
  return page(digestPage(actor, preferenceOf(db, actor), await statusOf(context), digest));
}

async function saveDigest(context: RouteContext) {
  const spec = { enabled: 'flag', sendHour: 'int', mondaySummary: 'flag' } as const;
  await runForm(context, 'digest.setPreference', spec, { id: context.actor.id });
  return redirect(`${DIGEST_PATH}?saved=log`);
}

export const digestRoutes: Route[] = [
  { method: 'GET', pattern: DIGEST_PATH, access: 'writer', handler: showDigest },
  { method: 'POST', pattern: DIGEST_PATH, access: 'writer', handler: saveDigest },
];
