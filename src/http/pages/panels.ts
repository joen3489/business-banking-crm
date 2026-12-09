import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import type { SafeHtml } from '../html.ts';
import * as timeline from './timeline.ts';
import { contactDealsPanel, dealContactsPanel } from './deal-contacts.ts';
import { companyDealsPanel } from './deal-panels.ts';
import { companyMembershipPanel, contactMembershipPanel } from './membership-panel.ts';
import { keyDatesSection } from './key-dates.ts';
import { companyReferralPanel, dealReferralPanel } from './referral-panels.ts';
import { dealsAttentionSection, teamPipelineSection } from './today-deals.ts';
import { myTasksSection, statTilesSection } from './today-sections.ts';
import {
  companyTasksPanel,
  contactTasksPanel,
  dealTasksPanel,
  loanTasksPanel,
} from './task-panels.ts';
import { companyLoansPanel, contactLoansPanel, dealLoansPanel } from './loan-panels.ts';

/**
 * A section on a record page, drawn by the module that owns its data. Record pages draw every
 * panel registered for their type, in order; a later slice adds its panel with one line here.
 */
export type RecordPanel = (db: DatabaseSync, actor: Actor, recordId: string) => SafeHtml | '';

// One entry per line, so slices adding panels in parallel merge cleanly. Timelines go last.
export const companyPanels: RecordPanel[] = [
  companyMembershipPanel,
  companyDealsPanel,
  companyLoansPanel,
  companyReferralPanel,
  timeline.companyTimelinePanel,
];
export const contactPanels: RecordPanel[] = [
  contactDealsPanel,
  contactLoansPanel,
  timeline.contactTimelinePanel,
];
export const dealPanels: RecordPanel[] = [
  dealContactsPanel,
  dealLoansPanel,
  timeline.dealTimelinePanel,
];
  contactMembershipPanel,
  contactLoansPanel,
  timeline.contactTimelinePanel,
];
export const dealPanels: RecordPanel[] = [dealLoansPanel, timeline.dealTimelinePanel];
export const contactPanels: RecordPanel[] = [contactLoansPanel, timeline.contactTimelinePanel];
export const dealPanels: RecordPanel[] = [
  dealLoansPanel,
  dealReferralPanel,
  timeline.dealTimelinePanel,
];
export const loanPanels: RecordPanel[] = [timeline.loanTimelinePanel];
  companyTasksPanel,
  timeline.companyTimelinePanel,
];
export const contactPanels: RecordPanel[] = [
  contactLoansPanel,
  contactTasksPanel,
  timeline.contactTimelinePanel,
];
export const dealPanels: RecordPanel[] = [
  dealLoansPanel,
  dealTasksPanel,
  timeline.dealTimelinePanel,
];
export const loanPanels: RecordPanel[] = [loanTasksPanel, timeline.loanTimelinePanel];

/** Sections of the Today page, drawn for the signed-in user in order. */
export type TodaySection = (db: DatabaseSync, actor: Actor, today: string) => SafeHtml | '';

export const todaySections: TodaySection[] = [
  statTilesSection,
  myTasksSection,
  dealsAttentionSection,
  teamPipelineSection,
  keyDatesSection,
];
