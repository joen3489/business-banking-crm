import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { requireVisible } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { onOwnCalendar } from '../../commands/after-meeting-target.ts';
import { MEETING_OUTCOMES } from '../../domain/after-meeting.ts';
import { COMPANY_ROLES, DEAL_ROLES } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { activeStages, loadDealDetail } from './deal-data.ts';
import type { DealDetail } from './deal-data.ts';
import { completeBoxes, priorFollowUps } from './follow-up-form.ts';
import { callTypeField, requestedTemplate, templatePicker } from './call-report-form.ts';
import { defaultCallType } from '../../domain/call-types.ts';
import { breadcrumb } from './record-layout.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { linkedRecords } from './timeline-links.ts';
import type { LinkedRecord } from './timeline-links.ts';
import { createAnywayField } from './directory-widgets.ts';
import { whenText } from './timeline.ts';
import {
  checkboxField,
  dateField,
  postForm,
  selectField,
  textAreaField,
  textField,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

export const AFTER_PATH = '/meetings/after';

const FOLLOW_UP_OPTIONS: Option[] = [
  ['tomorrow', 'Tomorrow'],
  ['in_3_days', 'In 3 days'],
  ['next_week', 'Next week'],
  ['custom', 'Pick a date'],
];
const DEFAULT_FOLLOW_UP = 'in_3_days';

type Meeting = { id: string; subject: string | null; occurred_at: string };

type Context = {
  meeting: Meeting | null;
  deal: DealDetail | null;
  companyId: string;
  companyName: string;
  nextStage: string | null;
};

function companyName(db: DatabaseSync, id: string): string {
  const row = db.prepare('SELECT legal_name FROM companies WHERE id = ?').get(id) as
    { legal_name: string } | undefined;
  if (!row) {
    throw new AppError(404, 'Company not found');
  }
  return row.legal_name;
}

/** The meeting must be on the viewer's own calendar (or the viewer an admin); anything else is not found. */
function loadMeeting(db: DatabaseSync, actor: Actor, sight: Sight, id: string): Meeting {
  const row = requireVisible<Meeting & { origin: string; hidden_at: string | null }>(
    db,
    sight,
    'activities',
    id,
    'Meeting',
  );
  if (row.origin !== 'outlook' || row.hidden_at || !onOwnCalendar(db, actor, id)) {
    throw new AppError(404, 'Meeting not found');
  }
  return row;
}

function nextStageName(db: DatabaseSync, deal: DealDetail | null): string | null {
  if (!deal || deal.status !== 'open') {
    return null;
  }
  const open = activeStages(db, deal.pipeline_id).filter((stage) => stage.kind === 'open');
  return open[open.findIndex((stage) => stage.id === deal.stage_id) + 1]?.name ?? null;
}

type Asked = { activity: string | null; deal: string | null; company: string | null };

type Place = { deal: DealDetail | null; companyId: string };

/** The one open deal a meeting is linked to, or the one asked for. */
function loadDeal(db: DatabaseSync, sight: Sight, asked: Asked, links: LinkedRecord[]) {
  const deals = links.filter((link) => link.key === 'dealId');
  const dealId = asked.deal ?? (deals.length === 1 ? deals[0]!.recordId : null);
  const deal = dealId ? loadDealDetail(db, sight, dealId) : undefined;
  if (dealId && !deal) {
    throw new AppError(404, 'Deal not found');
  }
  return deal ?? null;
}

/** The deal and company a sheet is for: the ones asked for, else those the meeting is linked to. */
function loadPlace(db: DatabaseSync, sight: Sight, asked: Asked, meeting: Meeting | null): Place {
  const links = meeting ? linkedRecords(db, sight, [meeting.id]) : [];
  const deal = loadDeal(db, sight, asked, links);
  const linked = links.find((link) => link.key === 'companyId')?.recordId;
  const companyId = deal?.company_id ?? asked.company ?? linked;
  if (!companyId) {
    throw new AppError(400, 'Open this from a meeting, a deal or a company');
  }
  return { deal, companyId };
}

/** What the sheet is about, read through the viewer's sight. A meeting brings its own deal and company. */
function loadContext(db: DatabaseSync, actor: Actor, asked: Asked): Context {
  const sight = sightOf(db, actor);
  const meeting = asked.activity ? loadMeeting(db, actor, sight, asked.activity) : null;
  const { deal, companyId } = loadPlace(db, sight, asked, meeting);
  const name = companyName(db, companyId);
  return { meeting, deal, companyId, companyName: name, nextStage: nextStageName(db, deal) };
}

function hidden(name: string, value: string | null): SafeHtml {
  return value ? html`<input type="hidden" name="${name}" value="${value}" />` : html``;
}

function followUpFields(): SafeHtml {
  return html`<fieldset class="follow-up">
    <legend>Follow-up task</legend>
    ${selectField('Due', 'followUpWhen', FOLLOW_UP_OPTIONS, DEFAULT_FOLLOW_UP, 'No follow-up')}
    ${dateField('Date, if you picked one', 'followUpDate', '')}
    ${textField('Task title (optional)', 'followUpTitle', '', { max: 200 })}
  </fieldset>`;
}

function personFields(hasDeal: boolean): SafeHtml {
  const roles = hasDeal
    ? selectField(
        'Role on the deal',
        'personDealRole',
        vocabOptions(DEAL_ROLES),
        '',
        'From their title',
      )
    : '';
  return html`<details class="add-person" id="new-person">
    <summary>Someone new you met</summary>
    ${textField('First name', 'personFirstName', '', { max: 80, autocomplete: 'off' })}
    ${textField('Last name', 'personLastName', '', { max: 80, autocomplete: 'off' })}
    ${textField('Title', 'personTitle', '', { max: 120, autocomplete: 'off' })}
    ${textField('Email', 'personEmail', '', { max: 200, type: 'email' })}
    ${textField('Phone', 'personPhone', '', { max: 40, type: 'tel' })}
    ${selectField('Role at the company', 'personCompanyRole', vocabOptions(COMPANY_ROLES), '', 'From their title')}
    ${roles} ${createAnywayField(AFTER_PATH)}
  </details>`;
}

/** The deal's open tasks as "Mark done" boxes, or nothing. */
function openTaskFields(db: DatabaseSync, actor: Actor, deal: DealDetail | null): SafeHtml[] {
  const open = deal ? completeBoxes(priorFollowUps(db, actor, deal.id)) : [];
  return open.length
    ? [
        html`<fieldset>
          <legend>Open tasks</legend>
          ${open}
        </fieldset>`,
      ]
    : [];
}

/** Notes (a call report template fills them) and, for a meeting logged here, its call type. */
function noteFields(db: DatabaseSync, actor: Actor, context: Context): SafeHtml[] {
  const template = requestedTemplate(db);
  const notes = textAreaField('Notes', 'notes', template?.body ?? '', 20000, 5);
  // An Outlook meeting keeps its own details.
  if (context.meeting) {
    return [notes];
  }
  const targets = { dealId: context.deal?.id ?? null, companyId: context.companyId };
  return [
    notes,
    callTypeField(template?.call_type ?? defaultCallType(db, sightOf(db, actor), targets)),
  ];
}

function formFields(db: DatabaseSync, actor: Actor, context: Context): SafeHtml[] {
  const { meeting, deal, nextStage } = context;
  const outcomes: Option[] = MEETING_OUTCOMES.map(([key, label]) => [key, label] as const);
  const move = nextStage ? [checkboxField(`Move to ${nextStage}`, 'moveStage', false)] : [];
  return [
    hidden('activityId', meeting?.id ?? null),
    hidden('dealId', deal?.id ?? null),
    hidden('companyId', context.companyId),
    ...noteFields(db, actor, context),
    selectField('How did it go?', 'outcome', outcomes, '', 'Not sure yet'),
    followUpFields(),
    ...move,
    ...openTaskFields(db, actor, deal),
    personFields(deal !== null),
  ];
}

/** Where a save returns to: the deal when there is one, else the company. */
export function afterBackPath(context: { dealId: string | null; companyId: string }): string {
  return context.dealId ? dealPath(context.dealId) : companyPath(context.companyId);
}

/** "After the meeting": one form, one Save, for notes, a follow-up, the next stage and a new person. */
export function afterMeetingPage(db: DatabaseSync, actor: Actor, url: URL): SafeHtml {
  const asked = {
    activity: url.searchParams.get('activity'),
    deal: url.searchParams.get('deal'),
    company: url.searchParams.get('company'),
  };
  const context = loadContext(db, actor, asked);
  const { meeting, deal } = context;
  const subtitle = meeting
    ? html`${meeting.subject ?? 'Meeting'}, ${whenText(meeting.occurred_at)}`
    : (deal?.name ?? context.companyName);
  const form = postForm(AFTER_PATH, 'Save', formFields(db, actor, context));
  return layout(
    'After the meeting',
    html`${breadcrumb('Companies', '/companies', 'After the meeting', {
      label: context.companyName,
      href: companyPath(context.companyId),
    })}
    ${pageHeader('After the meeting', subtitle)}
    ${card(context.companyName, html`${templatePicker(db, null)}${form}`)}`,
  );
}
