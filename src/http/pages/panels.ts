import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import type { SafeHtml } from '../html.ts';
import * as timeline from './timeline.ts';
import { companyChangesPanel, contactChangesPanel, dealChangesPanel } from './record-changes.ts';
import { contactDealsPanel, dealContactsPanel } from './deal-contacts.ts';
import { companyDealsPanel } from './deal-panels.ts';
import { companyMembershipPanel, contactMembershipPanel } from './membership-panel.ts';
import { upcomingMeetingsSection } from './calendar.ts';
import { nextMeetingSection } from './today-meeting.ts';
import type { TodayView } from './today-scope.ts';
import { keyDatesSection } from './key-dates.ts';
import { companyProspectPanel, contactProspectPanel } from './prospect-panel.ts';
import { prospectingTodaySection } from './prospect-today.ts';
import { companyReferralPanel, dealReferralPanel } from './referral-panels.ts';
import { goalsTodaySection } from './goals-today.ts';
import { closingSoonSection, stuckDealsSection } from './today-attention.ts';
import { teamPipelineSection } from './today-deals.ts';
import {
  dueTodaySection,
  overdueSection,
  statTilesSection,
  upcomingSection,
} from './today-sections.ts';
import {
  companyTasksPanel,
  contactTasksPanel,
  dealTasksPanel,
  loanTasksPanel,
} from './task-panels.ts';
import {
  contactSequencePanel,
  dealSequencePanel,
  sequencesTodaySection,
} from './sequence-panels.ts';
import { companyVendorPanel } from './vendor-company-panel.ts';
import { companyEnrichmentPanel } from './enrichment-panel.ts';
import { companyTableauPanel, contactTableauPanel } from './tableau-panel.ts';
import { dealVendorsPanel } from './vendor-deal-panel.ts';
import { vendorOverdueSection } from './vendor-today.ts';
import { companyLoansPanel, contactLoansPanel, dealLoansPanel } from './loan-panels.ts';

/**
 * A section on a record page, drawn by the module that owns its data. Record pages draw every
 * panel registered for their type, in order; a later slice adds its panel with one line here.
 */
export type RecordPanel = (
  db: DatabaseSync,
  actor: Actor,
  recordId: string,
  extras?: PanelExtras,
) => SafeHtml | '';

/** Sections that need a call to Microsoft are drawn before the page, then handed to their panel here. */
export type PanelExtras = {
  files?: SafeHtml;
  email?: SafeHtml;
  sequencesOn?: boolean;
  notice?: SafeHtml;
};

const filesPanel: RecordPanel = (_db, _actor, _id, extras) => extras?.files ?? '';

// One entry per line, so slices adding panels in parallel merge cleanly. Timeline comes first, Changes last.
export const companyPanels: RecordPanel[] = [
  timeline.companyTimelinePanel,
  companyMembershipPanel,
  companyTableauPanel,
  companyEnrichmentPanel,
  companyDealsPanel,
  filesPanel,
  companyLoansPanel,
  companyReferralPanel,
  companyTasksPanel,
  companyProspectPanel,
  companyVendorPanel,
  companyChangesPanel,
];
export const contactPanels: RecordPanel[] = [
  timeline.contactTimelinePanel,
  contactMembershipPanel,
  contactTableauPanel,
  contactDealsPanel,
  filesPanel,
  contactLoansPanel,
  contactTasksPanel,
  contactSequencePanel,
  contactProspectPanel,
  contactChangesPanel,
];
export const dealPanels: RecordPanel[] = [
  timeline.dealTimelinePanel,
  dealContactsPanel,
  filesPanel,
  dealLoansPanel,
  dealTasksPanel,
  dealSequencePanel,
  dealReferralPanel,
  dealVendorsPanel,
  dealChangesPanel,
];
export const loanPanels: RecordPanel[] = [loanTasksPanel, timeline.loanTimelinePanel];

/** Sections of the Today page, drawn for the signed-in user in order. */
export type TodaySection = (
  db: DatabaseSync,
  actor: Actor,
  today: string,
  view?: TodayView,
) => SafeHtml | '';

export const todaySections: TodaySection[] = [
  statTilesSection,
  goalsTodaySection,
  nextMeetingSection,
  overdueSection,
  dueTodaySection,
  upcomingMeetingsSection,
  stuckDealsSection,
  closingSoonSection,
  upcomingSection,
  keyDatesSection,
  sequencesTodaySection,
  prospectingTodaySection,
  vendorOverdueSection,
  teamPipelineSection,
];
