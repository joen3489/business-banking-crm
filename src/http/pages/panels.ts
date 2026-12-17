import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import type { SafeHtml } from '../html.ts';
import * as timeline from './timeline.ts';
import { companyChangesPanel, contactChangesPanel, dealChangesPanel } from './record-changes.ts';
import { contactDealsPanel, dealContactsPanel } from './deal-contacts.ts';
import { companyDealsPanel } from './deal-panels.ts';
import { companyMembershipPanel, contactMembershipPanel } from './membership-panel.ts';
import { upcomingMeetingsSection } from './calendar.ts';
import { connectOutlookSection, nextMeetingSection } from './today-meeting.ts';
import { named } from './record-sections.ts';
import type { TodayAudience, TodayView } from './today-scope.ts';
import { keyDatesSection } from './key-dates.ts';
import { companyProspectPanel, referralSourceProspectPanel } from './prospect-panel.ts';
import { prospectingTodaySection, prospectsDueSection } from './prospect-today.ts';
import { companyReferralPanel, dealReferralPanel } from './referral-panels.ts';
import { analystDeskSection } from './today-analyst.ts';
import { closingSoonSection, stuckDealsSection } from './today-attention.ts';
import { teamPipelineSection } from './today-deals.ts';
import { touchSection } from './today-touch.ts';
import { teamKeyDatesSection } from './today-team.ts';
import { renewalsDueSection } from './today-renewals.ts';
import { starredSection } from './today-starred.ts';
import { dealPromisePanel } from './deal-promise-panel.ts';
import { companyReferralsOutPanel, dealReferralOutPanel } from './referrals-out.ts';
import { dealRequestsPanel } from './deal-requests-panel.ts';
import { forYouSection } from './today-notices.ts';
import {
  dueTodaySection,
  figureStripSection,
  overdueSection,
  statTilesSection,
  upcomingSection,
} from './today-sections.ts';
import {
  companyTasksPanel,
  contactTasksPanel,
  dealTasksPanel,
  loanTasksPanel,
  referralSourceTasksPanel,
} from './task-panels.ts';
import { dealSequencePanel, sequencesTodaySection } from './sequence-panels.ts';
import { companyVendorPanel } from './vendor-company-panel.ts';
import { companyEnrichmentPanel } from './enrichment-panel.ts';
import { companyTableauPanel, contactTableauPanel } from './tableau-panel.ts';
import { dealVendorsPanel } from './vendor-deal-panel.ts';
import { vendorOverdueSection } from './vendor-today.ts';
import { companyRelatedPanel } from './related-panel.ts';
import { contactBusinessesPanel } from './other-businesses.ts';
import { contactOutreachPanel } from './contact-outreach.ts';
import { companyLoansPanel, contactLoansPanel, dealLoansPanel } from './loan-panels.ts';
import { companyBasketPanel, dealBasketPanel } from './share-of-basket.ts';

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

const timelineSection = { id: 'timeline', label: 'Timeline', nav: true };
const tasksSection = { id: 'tasks', label: 'Tasks', nav: true };
const dealsSection = { id: 'deals', label: 'Deals', nav: true };
const loansSection = { id: 'loans', label: 'Loans', nav: true };
const requestsSection = {
  id: 'requests',
  label: 'Document requests',
  nav: true,
  fold: 'auto',
} as const;
const filesSection = { id: 'files', label: 'Files', nav: true, fold: 'auto' } as const;
const changesSection = { id: 'changes', label: 'Changes', nav: true, fold: 'auto' } as const;
const outreachSection = { id: 'outreach', label: 'Outreach', fold: 'auto' } as const;
const sequencesSection = { id: 'sequences', label: 'Sequences', fold: 'auto' } as const;
const vendorsSection = { id: 'vendors', label: 'Vendors', fold: 'auto' } as const;
const relatedSection = { id: 'related', label: 'Related companies', fold: 'auto' } as const;
const businessesSection = { id: 'businesses', label: 'Other businesses', fold: 'auto' } as const;
const basketSection = { id: 'basket', label: 'Share of basket', nav: true, fold: 'auto' } as const;
const membershipSection = { id: 'membership', label: 'Membership', fold: 'auto' } as const;
const tableauSection = {
  id: 'tableau',
  label: 'Book of business (Tableau)',
  fold: 'auto',
} as const;
const referralSection = { id: 'referral', label: 'Referral', fold: 'auto' } as const;
const referralsOutSection = { id: 'referrals-out', label: 'Referrals out', fold: 'auto' } as const;
const prospectSection = { id: 'prospect-lists', label: 'Prospect lists', fold: 'auto' } as const;
const lookupSection = { id: 'lookup', label: 'Business profile lookup', fold: 'closed' } as const;

// One entry per line, so slices adding panels in parallel merge cleanly. Entries appear in page order.
export const companyPanels: RecordPanel[] = [
  named(timelineSection, timeline.companyTimelinePanel),
  named(dealsSection, companyDealsPanel),
  named(basketSection, companyBasketPanel),
  named(loansSection, companyLoansPanel),
  named(tasksSection, companyTasksPanel),
  named(relatedSection, companyRelatedPanel),
  named(membershipSection, companyMembershipPanel),
  named(tableauSection, companyTableauPanel),
  named(referralSection, companyReferralPanel),
  named(referralsOutSection, companyReferralsOutPanel),
  named(filesSection, filesPanel),
  named(prospectSection, companyProspectPanel),
  named(vendorsSection, companyVendorPanel),
  named(lookupSection, companyEnrichmentPanel),
  named(changesSection, companyChangesPanel),
];
export const contactPanels: RecordPanel[] = [
  named(tasksSection, contactTasksPanel),
  named(timelineSection, timeline.contactTimelinePanel),
  named(dealsSection, contactDealsPanel),
  named(loansSection, contactLoansPanel),
  named(businessesSection, contactBusinessesPanel),
  contactMembershipPanel,
  contactTableauPanel,
  named(filesSection, filesPanel),
  named(outreachSection, contactOutreachPanel),
  named(changesSection, contactChangesPanel),
];
export const dealPanels: RecordPanel[] = [
  named(basketSection, dealBasketPanel),
  named(tasksSection, dealTasksPanel),
  named(timelineSection, timeline.dealTimelinePanel),
  named({ id: 'people', label: 'People', nav: true }, dealContactsPanel),
  named(loansSection, dealLoansPanel),
  named({ id: 'promise', label: 'Promised relationship' }, dealPromisePanel),
  named(requestsSection, dealRequestsPanel),
  named(filesSection, filesPanel),
  named(sequencesSection, dealSequencePanel),
  dealReferralPanel,
  dealReferralOutPanel,
  named(vendorsSection, dealVendorsPanel),
  named(changesSection, dealChangesPanel),
];
export const loanPanels: RecordPanel[] = [loanTasksPanel, timeline.loanTimelinePanel];
export const referralSourcePanels: RecordPanel[] = [
  named(tasksSection, referralSourceTasksPanel),
  named(timelineSection, timeline.referralSourceTimelinePanel),
  referralSourceProspectPanel,
];

/** Sections of the Today page, drawn for the signed-in user in order. */
export type TodaySection = (
  db: DatabaseSync,
  actor: Actor,
  today: string,
  view?: TodayView,
) => SafeHtml | '';

/**
 * One registered Today section. `name` is the class of its block (`b-<name>`), which the phone
 * style sheet orders by. `for` says who sees it: a person's own work (`mine`), a manager's team
 * (`team`) or an analyst's report desk (`analyst`). On the team view, sections with a `teamRank`
 * come first, lowest rank first. To add a section, add an entry here.
 */
export type TodayEntry = {
  name: string;
  section: TodaySection;
  for: readonly TodayAudience[];
  teamRank?: number;
};

const WORK: readonly TodayAudience[] = ['mine', 'team'];
const EVERYONE: readonly TodayAudience[] = ['mine', 'team', 'analyst'];

export const todaySections: TodayEntry[] = [
  { name: 'tiles', section: statTilesSection, for: WORK, teamRank: 1 },
  { name: 'desk', section: analystDeskSection, for: ['analyst'] },
  { name: 'for-you', section: forYouSection, for: EVERYONE },
  { name: 'next', section: nextMeetingSection, for: WORK },
  { name: 'starred', section: starredSection, for: EVERYONE },
  { name: 'overdue', section: overdueSection, for: EVERYONE },
  { name: 'due', section: dueTodaySection, for: EVERYONE },
  { name: 'prospects', section: prospectsDueSection, for: WORK },
  { name: 'meetings', section: upcomingMeetingsSection, for: WORK },
  { name: 'outlook', section: connectOutlookSection, for: WORK },
  { name: 'stuck', section: stuckDealsSection, for: WORK },
  { name: 'closing', section: closingSoonSection, for: WORK },
  { name: 'touch', section: touchSection, for: WORK, teamRank: 4 },
  { name: 'strip', section: figureStripSection, for: WORK },
  { name: 'upcoming', section: upcomingSection, for: WORK },
  { name: 'key-dates', section: keyDatesSection, for: ['mine'] },
  { name: 'key-dates', section: teamKeyDatesSection, for: ['team'], teamRank: 3 },
  { name: 'renewals', section: renewalsDueSection, for: WORK },
  { name: 'sequences', section: sequencesTodaySection, for: WORK },
  { name: 'prospecting', section: prospectingTodaySection, for: WORK },
  { name: 'vendors', section: vendorOverdueSection, for: WORK },
  { name: 'team-pipeline', section: teamPipelineSection, for: WORK, teamRank: 2 },
];
